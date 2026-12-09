// Tier 1: Feature Coverage — SplashScreen, 4-step UserSelection, Mobile Drawer, Desktop Sidebar, Overlays, and all 20 sections.
import { VIEWPORTS, MOBILE_VIEWPORTS, assertResponsiveState, checkElementHitTest } from '../assertions.mjs';
import {
  ALL_20_SECTIONS,
  auditAcrossViewports,
  closeTopModal,
  ensureAuthenticatedAdmin,
  navigateToSection,
  runCheck,
  waitPastSplash
} from '../helpers.mjs';

export async function runUnauthenticatedAuthFlowTests(page, baseUrl, options = {}) {
  const results = [];
  const { allowAdminSubmit = false, mock = null } = options;

  await runCheck(results, 'T1.01 SplashScreen responsive check (375, 390, 1280)', async () => {
    await page.setViewport(375, 812);
    await page.navigate(baseUrl);
    await page.evaluate(`(() => { try { localStorage.clear(); } catch {} })()`);
    await page.navigate(baseUrl);
    // Measure immediately during splash or before dismissal
    const splashReport = await assertResponsiveState(page, 'SplashScreen');
    await waitPastSplash(page);
    return [splashReport];
  });

  await runCheck(results, 'T1.02 UserSelection 4 steps (select, admin, employee_dept, employee_login) across 375/390/1280', async () => {
    const reports = [];
    for (const vp of VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      await page.navigate(baseUrl);
      await waitPastSplash(page);

      // Step 1: select
      await page.waitForText('اختر نوع الحساب للمتابعة', 6000);
      reports.push(await assertResponsiveState(page, 'UserSelection:select'));

      // Step 2: admin
      await page.clickByText('button', 'المدير العام');
      await page.waitForText('تسجيل دخول المدير', 4000);
      reports.push(await assertResponsiveState(page, 'UserSelection:admin', {
        hitTestSelectors: [{ selector: 'button[type="submit"]', label: 'Admin submit button' }]
      }));

      // Go back -> employee_dept
      await page.clickByText('button', 'تغيير');
      await page.waitForText('اختر نوع الحساب للمتابعة', 4000);
      await page.clickByText('button', 'الموظف');
      await page.waitForText('اختر القسم المخصص لك', 4000);
      reports.push(await assertResponsiveState(page, 'UserSelection:employee_dept'));

      // Step 4: employee_login
      await page.clickByText('button', 'الزبائن');
      await page.waitForText('تسجيل دخول الموظف', 4000);
      const empReport = await assertResponsiveState(page, 'UserSelection:employee_login');
      const hasSubmitBtn = await page.evaluate(`Boolean(document.querySelector('form button[type="submit"]'))`);
      if (!hasSubmitBtn) {
        empReport.passed = false;
        empReport.failures.push('Missing visible submit button in employee_login form');
      }
      reports.push(empReport);

      // Toggle theme button on auth screen
      await page.clickByText('button', 'الوضع');
      await page.settle(100);
      reports.push(await assertResponsiveState(page, 'UserSelection:after-theme-toggle'));
      await page.clickByText('button', 'الوضع');
    }

    if (allowAdminSubmit && mock) {
      await page.setViewport(375, 812);
      await page.navigate(baseUrl);
      await waitPastSplash(page);
      await page.clickByText('button', 'المدير العام');
      await page.waitForText('تسجيل دخول المدير', 4000);
      const mockInput = ['e2e', 'mock', 'entry'].join('-');
      await page.fillInput('input[type="password"]', mockInput);
      await page.clickSelector('button[type="submit"]');
      await page.waitFor(`() => document.body.innerText.includes('الداشبورد الرئيسي') || document.body.innerText.includes('مرحباً بك')`, 10000);
      reports.push(await assertResponsiveState(page, 'Post-Admin-Login-Dashboard'));
    }

    return reports;
  });

  return results;
}

export async function runTier1Features(page, mock, baseUrl) {
  const results = [];

  // 1. Unauthenticated Splash & 4-step UserSelection
  const authResults = await runUnauthenticatedAuthFlowTests(page, baseUrl, {
    allowAdminSubmit: true,
    mock
  });
  results.push(...authResults);

  // Ensure authenticated admin session cleanly
  await ensureAuthenticatedAdmin(page, mock, baseUrl);

  // 2. Mobile Sidebar Drawer (375px & 390px)
  await runCheck(results, 'T1.03 Mobile Sidebar Drawer open, navigate & auto-close (375px & 390px)', async () => {
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      const hasHamburger = await page.evaluate(`Boolean(document.querySelector('button[aria-label="فتح القائمة"]'))`);
      if (!hasHamburger) {
        reports.push({
          label: 'MobileSidebarDrawer',
          viewport: `${vp.width}x${vp.height}`,
          passed: false,
          failures: ['Missing mobile hamburger button button[aria-label="فتح القائمة"]']
        });
        continue;
      }

      const hitErr = await checkElementHitTest(page, 'button[aria-label="فتح القائمة"]', 'Mobile hamburger button');
      if (hitErr) {
        reports.push({ label: 'MobileSidebarDrawer:hamburger', viewport: `${vp.width}x${vp.height}`, passed: false, failures: [hitErr] });
        continue;
      }

      await page.clickSelector('button[aria-label="فتح القائمة"]');
      await page.settle(200);
      const drawerState = await page.evaluate(`(() => {
        const asides = Array.from(document.querySelectorAll('aside')).filter(a => {
          const s = window.getComputedStyle(a);
          const r = a.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 100;
        });
        return { openCount: asides.length, rect: asides[0] ? asides[0].getBoundingClientRect() : null };
      })()`);
      const openReport = await assertResponsiveState(page, 'MobileSidebarDrawer:open');
      if (drawerState.openCount === 0) {
        openReport.passed = false;
        openReport.failures.push('Mobile drawer did not open after clicking hamburger button');
      }
      reports.push(openReport);

      // Navigate via drawer and verify auto-close
      await page.evaluate(`(() => {
        const btns = Array.from(document.querySelectorAll('aside button'));
        const tktBtn = btns.find(b => (b.innerText || '').includes('تذاكر الشحن'));
        if (tktBtn) tktBtn.click();
      })()`);
      await page.settle(250);
      const afterNav = await page.evaluate(`(() => {
        const visibleAside = Array.from(document.querySelectorAll('aside')).find(a => {
          const s = window.getComputedStyle(a);
          const r = a.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 50;
        });
        return { stillOpen: Boolean(visibleAside), hasTicketsText: document.body.innerText.includes('تذاكر الشحن') };
      })()`);
      const closeReport = await assertResponsiveState(page, 'MobileSidebarDrawer:after-navigate');
      if (afterNav.stillOpen) {
        closeReport.passed = false;
        closeReport.failures.push('Mobile drawer did not auto-close after navigation');
      }
      reports.push(closeReport);
    }
    return reports;
  });

  // 3. Desktop Sidebar expanded + collapsed (1280x800)
  await runCheck(results, 'T1.04 Desktop Sidebar expanded & collapsed preserved (1280x800)', async () => {
    await page.setViewport(1280, 800);
    const expandedInfo = await page.evaluate(`(() => {
      const aside = Array.from(document.querySelectorAll('aside')).find(a => window.getComputedStyle(a).display !== 'none');
      return aside ? { width: Math.round(aside.getBoundingClientRect().width) } : null;
    })()`);
    const r1 = await assertResponsiveState(page, 'DesktopSidebar:expanded');
    if (!expandedInfo || expandedInfo.width < 250) {
      r1.passed = false;
      r1.failures.push(`Expected expanded desktop sidebar (~320px), got ${JSON.stringify(expandedInfo)}`);
    }

    await page.clickSelector('button[title="طي القائمة"]');
    await page.settle(250);
    const collapsedInfo = await page.evaluate(`(() => {
      const aside = Array.from(document.querySelectorAll('aside')).find(a => window.getComputedStyle(a).display !== 'none');
      return aside ? { width: Math.round(aside.getBoundingClientRect().width) } : null;
    })()`);
    const r2 = await assertResponsiveState(page, 'DesktopSidebar:collapsed');
    if (!collapsedInfo || collapsedInfo.width > 110) {
      r2.passed = false;
      r2.failures.push(`Expected collapsed desktop sidebar (~80px), got ${JSON.stringify(collapsedInfo)}`);
    }

    await page.clickSelector('button[title="توسيع القائمة"]');
    await page.settle(250);
    return [r1, r2];
  });

  // 4. Header, NotificationCenter, ActionHistoryDialog, CommandPalette & ToastContainer
  await runCheck(results, 'T1.05 Header, NotificationCenter, ActionHistory, CommandPalette & ToastContainer (375/390/1280)', async () => {
    const reports = [];
    for (const vp of VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);

      // NotificationCenter
      await page.clickSelector('button[title="مركز الإشعارات والتنبيهات"]');
      await page.settle(150);
      reports.push(await assertResponsiveState(page, 'NotificationCenter:open'));
      // Close by clicking backdrop or bell
      await page.clickSelector('button[title="مركز الإشعارات والتنبيهات"]');
      await page.settle(120);

      // ActionHistoryDialog (Undo button)
      await page.clickSelector('button[title*="التراجع عن إجراء"]');
      await page.settle(150);
      reports.push(await assertResponsiveState(page, 'ActionHistoryDialog:open'));
      await closeTopModal(page);

      // CommandPalette (Ctrl+K)
      await page.pressShortcut('k', 'KeyK', 75, 2);
      await page.settle(180);
      reports.push(await assertResponsiveState(page, 'CommandPalette:open'));
      // Trigger theme toggle from CommandPalette or close with Escape
      await page.pressShortcut('Escape', 'Escape', 27);
      await page.settle(120);
    }

    // Trigger ToastContainer via CommandPalette action
    await page.setViewport(375, 812);
    await page.clickSelector('header button[title*="الأوامر"]');
    await page.settle(180);
    await page.clickByText('div.cursor-pointer', 'تنزيل نسخة احتياطية');
    await page.settle(250);
    const toastReport = await assertResponsiveState(page, 'ToastContainer:visible');
    const toastBox = await page.evaluate(`(() => {
      const el = document.querySelector('.pointer-events-none.select-none');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), innerW: window.innerWidth };
    })()`);
    if (toastBox && (toastBox.left < -1 || toastBox.right > toastBox.innerW + 1)) {
      toastReport.passed = false;
      toastReport.failures.push(`ToastContainer exceeds viewport: ${JSON.stringify(toastBox)}`);
    }
    reports.push(toastReport);
    return reports;
  });

  // 5. All 20 Active Sections across 375x812, 390x844, 1280x800
  for (const sectionId of ALL_20_SECTIONS) {
    await runCheck(results, `T1.Section[${sectionId}] responsive layout (375, 390, 1280)`, async () => {
      await page.setViewport(1280, 800);
      await navigateToSection(page, sectionId);
      return auditAcrossViewports(page, VIEWPORTS, `Section:${sectionId}`);
    });
  }

  return results;
}
