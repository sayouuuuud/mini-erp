// Zero-dependency Chrome DevTools Protocol (CDP) driver for headless Brave on Node 22.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const DEFAULT_BRAVE_BIN = process.env.BROWSER_BIN || '/opt/brave.com/brave/brave';

export async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

class CDPConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(new Error(`CDP WebSocket connection failed: ${err?.message || err}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onError);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onError);
    });

    this.ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP error (${entry.method}): ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const fn of handlers) {
            try {
              fn(msg.params || {});
            } catch (err) {
              console.error(`CDP event handler error for ${msg.method}:`, err);
            }
          }
        }
      }
    });

    this.ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`CDP socket closed while waiting for ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open when calling ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout after ${timeoutMs}ms calling ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(eventName, handler) {
    if (!this.listeners.has(eventName)) {
      this.listeners.set(eventName, new Set());
    }
    this.listeners.get(eventName).add(handler);
    return () => this.listeners.get(eventName)?.delete(handler);
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

export class CDPPage {
  constructor(conn, targetId) {
    this.conn = conn;
    this.targetId = targetId;
    this.pageErrors = [];
    this.consoleErrors = [];
    this.viewport = { width: 1280, height: 800 };
    this._unsubs = [];
  }

  async init() {
    await this.conn.send('Page.enable');
    await this.conn.send('Runtime.enable');
    await this.conn.send('DOM.enable');
    await this.conn.send('Network.enable');

    this._unsubs.push(
      this.conn.on('Runtime.exceptionThrown', (params) => {
        const desc =
          params.exceptionDetails?.exception?.description ||
          params.exceptionDetails?.text ||
          'Uncaught page exception';
        this.pageErrors.push(desc);
      })
    );

    this._unsubs.push(
      this.conn.on('Runtime.consoleAPICalled', (params) => {
        if (params.type === 'error') {
          const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
          this.consoleErrors.push(text);
        }
      })
    );
  }

  clearErrors() {
    this.pageErrors.length = 0;
    this.consoleErrors.length = 0;
  }

  async setViewport(width, height) {
    const isMobile = width < 768;
    this.viewport = { width, height };
    await this.conn.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: isMobile,
      screenWidth: width,
      screenHeight: height
    });
    await this.conn.send('Emulation.setTouchEmulationEnabled', {
      enabled: isMobile
    });
    await this.evaluate(`(() => { try { window.scrollTo(0, 0); document.documentElement.scrollLeft = 0; } catch {} })()`);
    await this.settle(120);
  }

  async settle(ms = 120) {
    await this.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ${ms}))))`);
  }

  async navigate(url, waitUntilMs = 15000) {
    const loadPromise = new Promise((resolve) => {
      const off = this.conn.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
      setTimeout(() => {
        off();
        resolve();
      }, waitUntilMs);
    });
    await this.conn.send('Page.navigate', { url });
    await loadPromise;
    await this.settle(150);
  }

  async evaluate(expression) {
    const res = await this.conn.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const errMsg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate exception';
      throw new Error(errMsg);
    }
    return res.result?.value;
  }

  async waitFor(fnString, timeoutMs = 10000, pollMs = 100) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await this.evaluate(`(() => { try { return Boolean((${fnString})()); } catch { return false; } })()`);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms: ${fnString.slice(0, 120)}`);
  }

  async waitForText(text, timeoutMs = 10000) {
    const safe = JSON.stringify(text);
    return this.waitFor(`() => document.body && document.body.innerText.includes(${safe})`, timeoutMs);
  }

  async clickPoint(x, y) {
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y
    });
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    });
    await this.settle(100);
  }

  async rightClickPoint(x, y) {
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y
    });
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'right',
      clickCount: 1
    });
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'right',
      clickCount: 1
    });
    await this.settle(100);
  }

  async clickSelector(selector) {
    const point = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r0 = el.getBoundingClientRect();
      if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!point || point.w === 0 || point.h === 0) {
      throw new Error(`Selector not clickable/visible: ${selector}`);
    }
    await this.clickPoint(point.x, point.y);
  }

  async clickByText(selector, textPart, exact = false) {
    const point = await this.evaluate(`(() => {
      const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const target = els.find(el => {
        const s = window.getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const t = (el.innerText || el.textContent || '').trim();
        return ${exact ? `t === ${JSON.stringify(textPart)}` : `t.includes(${JSON.stringify(textPart)})`};
      });
      if (!target) return null;
      const r0 = target.getBoundingClientRect();
      if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      const r = target.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!point) {
      throw new Error(`Element matching "${selector}" with text "${textPart}" not found`);
    }
    await this.clickPoint(point.x, point.y);
  }

  async fillInput(selector, value) {
    const ok = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const r0 = el.getBoundingClientRect();
      if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      desc?.set?.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`Input not found: ${selector}`);
    await this.settle(60);
  }

  async pressShortcut(key, code, keyCode, modifiers = 0) {
    await this.conn.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      modifiers
    });
    await this.conn.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      modifiers
    });
    await this.settle(120);
  }

  async destroy() {
    for (const u of this._unsubs) u();
    this._unsubs.length = 0;
    this.conn.close();
  }
}

export async function launchBrave(options = {}) {
  const port = await findFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-e2e-brave-'));
  const bin = options.executablePath || DEFAULT_BRAVE_BIN;
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,800',
    'about:blank'
  ];

  const proc = spawn(bin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  });

  const stderrLines = [];
  proc.stderr.on('data', (chunk) => {
    if (stderrLines.length < 40) stderrLines.push(String(chunk));
  });

  const cleanup = async () => {
    try {
      if (proc.exitCode === null && !proc.killed) {
        try {
          process.kill(-proc.pid, 'SIGTERM');
        } catch {
          proc.kill('SIGTERM');
        }
        await new Promise((r) => setTimeout(r, 400));
        if (proc.exitCode === null) {
          try {
            process.kill(-proc.pid, 'SIGKILL');
          } catch {
            proc.kill('SIGKILL');
          }
        }
      }
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };

  let targets;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      await cleanup();
      throw new Error(`Brave exited prematurely with code ${proc.exitCode}: ${stderrLines.join('')}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        targets = await res.json();
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (pageTarget) break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }

  const pageTarget = targets?.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget) {
    await cleanup();
    throw new Error(`Brave CDP target not ready on port ${port}: ${stderrLines.join('')}`);
  }

  const conn = new CDPConnection(pageTarget.webSocketDebuggerUrl);
  await conn.connect();
  const page = new CDPPage(conn, pageTarget.id);
  await page.init();

  return {
    proc,
    port,
    page,
    async close() {
      await page.destroy();
      await cleanup();
    }
  };
}
