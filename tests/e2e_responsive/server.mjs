// Preview server launcher for built dist/ with reliable port detection and process cleanup.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { findFreePort } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '../..');

export async function startPreviewServer() {
  const port = await findFreePort();
  const viteBin = path.join(PROJECT_ROOT, 'node_modules/.bin/vite');
  const proc = spawn(viteBin, ['preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort'], {
    cwd: PROJECT_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  });

  const logs = [];
  proc.stdout.on('data', (d) => logs.push(String(d)));
  proc.stderr.on('data', (d) => logs.push(String(d)));

  const baseUrl = `http://127.0.0.1:${port}`;

  const stop = async () => {
    try {
      if (proc.exitCode === null && !proc.killed) {
        try {
          process.kill(-proc.pid, 'SIGTERM');
        } catch {
          proc.kill('SIGTERM');
        }
        await new Promise((r) => setTimeout(r, 300));
        if (proc.exitCode === null) {
          try {
            process.kill(-proc.pid, 'SIGKILL');
          } catch {
            proc.kill('SIGKILL');
          }
        }
      }
    } catch {}
  };

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      await stop();
      throw new Error(`vite preview exited early (${proc.exitCode}): ${logs.join('')}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        return { baseUrl, port, stop };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }

  await stop();
  throw new Error(`vite preview did not become ready on ${baseUrl}: ${logs.join('')}`);
}
