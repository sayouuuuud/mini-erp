// Tier 3: Cross-Feature Interactions — mobile drawer -> section switch -> modal -> theme toggle -> toast/notification -> desktop preservation.
import { assertResponsiveState } from '../assertions.mjs';
import { closeTopModal, ensureAuthenticatedAdmin, navigateToSection, openMobileDrawerIfNeeded, runCheck } from '../helpers.mjs';

export async function runTier3Interactions(page, mock, baseUrl) {
  const results = [];

  await runCheck(results, 'T3.01 Mobile Drawer -> Switch Section -> Modal -> Theme Toggle -> Notification -> Desktop 1280x800', async () => {
    await ensureAuthenticatedAdmin(page, mock, baseUrl);
    await page.setViewport(375, 812);

    const reports = [];

    // 1. Open mobile drawer (or fail cleanly if hamburger missing) and switch to customers
    const drawerInfo = await openMobileDrawerIfNeeded(page);
    if (!drawerInfo.hasMenuBtn) {
      reports.push({
        label: 'T3:MobileDrawerMissing',
        viewport: '375x812',
        passed: false,
        failures: ['Mobile menu button missing on 375px']
      });
    }
    await navigateToSection(page, 'customers');
    reports.push(await assertResponsiveState(page, 'T3:AfterNavigateCustomers-375'));

    // 2. Open CustomerProfileModal on 375px
    await page.evaluate(`document.querySelector('main table tbody tr')?.click()`);
    await page.settle(220);
    reports.push(await assertResponsiveState(page, 'T3:CustomerProfileModal-375'));
    await closeTopModal(page);

    // 3. Toggle Dark/Light theme via Header button
    await page.clickSelector('header button[aria-label="تبديل السمة"]');
    await page.settle(150);
    const themeAfterFirst = await page.evaluate(`document.documentElement.classList.contains('dark')`);
    reports.push(await assertResponsiveState(page, 'T3:AfterThemeToggle-375'));

    // 4. Open NotificationCenter & verify bounds
    await page.clickSelector('button[title="مركز الإشعارات والتنبيهات"]');
    await page.settle(150);
    reports.push(await assertResponsiveState(page, 'T3:NotificationCenter-375'));
    await page.clickSelector('button[title="مركز الإشعارات والتنبيهات"]');
    await page.settle(120);

    // 5. Switch back to 1280x800 desktop and verify desktop sidebar & layout intact
    await page.setViewport(1280, 800);
    const desktopState = await page.evaluate(`(() => {
      const aside = Array.from(document.querySelectorAll('aside')).find(a => window.getComputedStyle(a).display !== 'none');
      return {
        hasDesktopAside: Boolean(aside),
        asideWidth: aside ? Math.round(aside.getBoundingClientRect().width) : 0,
        themeDark: document.documentElement.classList.contains('dark')
      };
    })()`);
    const desktopReport = await assertResponsiveState(page, 'T3:DesktopPreserved-1280');
    if (!desktopState.hasDesktopAside || desktopState.asideWidth < 70) {
      desktopReport.passed = false;
      desktopReport.failures.push(`Desktop sidebar not visible after returning to 1280x800: ${JSON.stringify(desktopState)}`);
    }
    if (desktopState.themeDark !== themeAfterFirst) {
      desktopReport.passed = false;
      desktopReport.failures.push('Theme state lost when resizing from mobile to desktop');
    }
    reports.push(desktopReport);

    // Restore theme
    await page.clickSelector('header button[aria-label="تبديل السمة"]');
    return reports;
  });

  return results;
}
