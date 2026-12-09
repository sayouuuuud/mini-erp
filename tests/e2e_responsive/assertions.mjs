// Strict real-browser DOM, CSS geometry, table containment, and interaction assertions.

export const VIEWPORTS = [
  { name: 'mobile-375', width: 375, height: 812 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'desktop-1280', width: 1280, height: 800 }
];

export const MOBILE_VIEWPORTS = [
  { name: 'mobile-375', width: 375, height: 812 },
  { name: 'mobile-390', width: 390, height: 844 }
];

export async function inspectLayoutMetrics(page) {
  return page.evaluate(`(() => {
    const innerW = window.innerWidth;
    const innerH = window.innerHeight;
    const docEl = document.documentElement;
    const scrollW = docEl.scrollWidth;
    const clientW = docEl.clientWidth;

    const isVisible = (el) => {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) <= 0.05) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0.5 || r.height <= 0.5) return false;
      // Check if an ancestor hides it via display:none or opacity:0
      let p = el.parentElement;
      while (p && p !== document.body) {
        const ps = window.getComputedStyle(p);
        if (ps.display === 'none' || ps.visibility === 'hidden' || parseFloat(ps.opacity) <= 0.05) return false;
        p = p.parentElement;
      }
      return true;
    };

    const getScrollContainer = (el) => {
      let p = el.parentElement;
      while (p && p !== document.body && p !== document.documentElement) {
        const ps = window.getComputedStyle(p);
        if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
          return p;
        }
        p = p.parentElement;
      }
      return null;
    };

    // 1. Check all visible interactive controls for viewport clipping
    const clippedControls = [];
    const controls = Array.from(document.querySelectorAll('button, a, input, select, textarea, [role="tab"]'));
    for (const el of controls) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      // Ignore elements scrolled completely off vertically
      if (r.bottom < 0 || r.top > innerH + 2000) continue;

      const scroller = getScrollContainer(el);
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        // The scroll container itself must fit inside the viewport
        if (sr.left < -1.5 || sr.right > innerW + 1.5 || scroller.clientWidth > innerW + 1.5) {
          clippedControls.push({
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().slice(0, 40),
            reason: 'scroll-container-overflow',
            left: Math.round(sr.left),
            right: Math.round(sr.right),
            innerW
          });
        }
        continue;
      }

      if (r.left < -1.5 || r.right > innerW + 1.5) {
        clippedControls.push({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().slice(0, 40),
          reason: 'clipped-outside-viewport',
          left: Math.round(r.left),
          right: Math.round(r.right),
          innerW
        });
      }
    }

    // 2. Check every visible <table> for proper overflow-x-auto containment
    const uncontainedTables = [];
    const tables = Array.from(document.querySelectorAll('table'));
    for (const tbl of tables) {
      if (!isVisible(tbl)) continue;
      const tr = tbl.getBoundingClientRect();
      const headers = Array.from(tbl.querySelectorAll('th')).slice(0, 4).map(th => (th.innerText || '').trim()).join(' | ');

      let p = tbl.parentElement;
      let scrollWrapper = null;
      let blockedByOverflowHidden = false;
      while (p && p !== document.body && p !== document.documentElement) {
        const ps = window.getComputedStyle(p);
        if (ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
          scrollWrapper = p;
          break;
        }
        if (ps.overflowX === 'hidden' || ps.overflow === 'hidden') {
          blockedByOverflowHidden = true;
        }
        p = p.parentElement;
      }

      if (!scrollWrapper) {
        if (blockedByOverflowHidden || tr.left < -1.5 || tr.right > innerW + 1.5 || tbl.scrollWidth > (tbl.parentElement?.clientWidth || innerW) + 1.5) {
          uncontainedTables.push({
            headers: headers.slice(0, 80),
            reason: blockedByOverflowHidden ? 'missing-overflow-x-auto-inside-overflow-hidden' : 'missing-overflow-x-auto',
            tableScrollWidth: Math.round(tbl.scrollWidth),
            parentClientWidth: Math.round(tbl.parentElement?.clientWidth || 0),
            tableLeft: Math.round(tr.left),
            tableRight: Math.round(tr.right),
            innerW
          });
        }
      } else {
        const sr = scrollWrapper.getBoundingClientRect();
        if (sr.left < -1.5 || sr.right > innerW + 1.5 || scrollWrapper.clientWidth > innerW + 1.5) {
          uncontainedTables.push({
            headers: headers.slice(0, 80),
            reason: 'scroll-wrapper-exceeds-viewport',
            wrapperLeft: Math.round(sr.left),
            wrapperRight: Math.round(sr.right),
            wrapperClientWidth: Math.round(scrollWrapper.clientWidth),
            innerW
          });
        }
      }
    }

    // 3. Check for fixed/absolute overlays (NotificationCenter, ToastContainer, context menu) overflowing viewport
    const overflowingOverlays = [];
    const fixedEls = Array.from(document.querySelectorAll('[role="alert"], [role="dialog"], header, aside'));
    for (const el of fixedEls) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < -1.5 || r.right > innerW + 1.5) {
        overflowingOverlays.push({
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role') || '',
          left: Math.round(r.left),
          right: Math.round(r.right),
          innerW
        });
      }
    }

    return {
      innerW,
      innerH,
      scrollW,
      clientW,
      overflowPx: Math.max(0, scrollW - innerW),
      clippedControls: clippedControls.slice(0, 8),
      clippedControlsCount: clippedControls.length,
      uncontainedTables: uncontainedTables.slice(0, 8),
      uncontainedTablesCount: uncontainedTables.length,
      overflowingOverlays
    };
  })()`);
}

export async function checkElementHitTest(page, selector, description) {
  const res = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { found: false };
    const s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) <= 0.1) {
      return { found: true, visible: false, opacity: s.opacity, display: s.display };
    }
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return { found: true, visible: false, width: r.width, height: r.height };
    const inViewport = r.left >= -1 && r.right <= window.innerWidth + 1 && r.top >= -1 && r.bottom <= window.innerHeight + 1;
    const cx = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 1), window.innerHeight - 1);
    const hit = document.elementFromPoint(cx, cy);
    const clickable = Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)));
    return {
      found: true,
      visible: true,
      inViewport,
      clickable,
      rect: { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) },
      hitTag: hit ? hit.tagName.toLowerCase() : null,
      hitClass: hit ? String(hit.className || '').slice(0, 60) : null
    };
  })()`);

  if (!res.found) return `${description}: element not found (${selector})`;
  if (!res.visible) return `${description}: element not visible (opacity=${res.opacity}, display=${res.display})`;
  if (!res.inViewport) return `${description}: element outside viewport (${JSON.stringify(res.rect)} vs ${page.viewport.width}x${page.viewport.height})`;
  if (!res.clickable) return `${description}: occluded at center by <${res.hitTag} class="${res.hitClass}">`;
  return null;
}

export async function assertResponsiveState(page, label, options = {}) {
  const metrics = await inspectLayoutMetrics(page);
  const failures = [];

  if (metrics.scrollW > metrics.innerW) {
    failures.push(`Horizontal overflow: scrollWidth=${metrics.scrollW} > innerWidth=${metrics.innerW}`);
  }
  if (metrics.clippedControlsCount > 0) {
    failures.push(`Clipped controls (${metrics.clippedControlsCount}): ${JSON.stringify(metrics.clippedControls)}`);
  }
  if (metrics.uncontainedTablesCount > 0) {
    failures.push(`Uncontained tables (${metrics.uncontainedTablesCount}): ${JSON.stringify(metrics.uncontainedTables)}`);
  }
  if (metrics.overflowingOverlays.length > 0) {
    failures.push(`Overflowing overlays: ${JSON.stringify(metrics.overflowingOverlays)}`);
  }
  if (!options.ignorePageErrors && page.pageErrors.length > 0) {
    failures.push(`Uncaught pageerror(s): ${page.pageErrors.join(' | ')}`);
  }

  if (options.hitTestSelectors) {
    for (const item of options.hitTestSelectors) {
      const err = await checkElementHitTest(page, item.selector, item.label || item.selector);
      if (err) failures.push(err);
    }
  }

  return {
    label,
    viewport: `${page.viewport.width}x${page.viewport.height}`,
    passed: failures.length === 0,
    failures,
    metrics
  };
}
