// Navigation, authentication, and modal interaction helpers (zero src/ test hooks).
import { assertResponsiveState } from './assertions.mjs';

export const SECTION_LABELS = {
  dashboard: 'الداشبورد الرئيسي',
  customer_dashboard: 'لوحة تحكم الزبائن',
  tickets: 'تذاكر الشحن',
  customers: 'البروفايلات والعملاء',
  catalog: 'المنتجات والمحافظ',
  coupons: 'كوبونات الخصم',
  customer_finance: 'المالية',
  reports: 'تحليل البيانات والذكاء',
  customer_settings: 'إعدادات قسم الزبائن',
  finance_overview: 'المركز المالي الشامل',
  finance_vault: 'الخزينة والسيولة النقدية',
  finance_wallets: 'المحافظ وحسابات البنوك',
  finance_expenses: 'المصروفات والبنود',
  finance_debts: 'الديون والمستحقات',
  finance_commissions: 'الكاش باك والعمولات',
  finance_payroll: 'الرواتب والحضور',
  finance_settlements: 'التسويات والورديات',
  finance_reports: 'التقارير والقوائم المالية',
  settings: 'الإعدادات العامة والرقابة'
};

export const ALL_20_SECTIONS = [
  'dashboard',
  'customer_dashboard',
  'tickets',
  'customers',
  'catalog',
  'coupons',
  'customer_finance',
  'reports',
  'customer_settings',
  'finance_overview',
  'finance_vault',
  'finance_wallets',
  'finance_expenses',
  'finance_debts',
  'finance_commissions',
  'finance_payroll',
  'finance_settlements',
  'finance_reports',
  'merchants',
  'settings'
];

export async function waitPastSplash(page, timeoutMs = 6000) {
  await page.waitFor(
    `() => !document.body.innerText.includes('Preparing Your Workspace') && (
      document.body.innerText.includes('اختر نوع الحساب للمتابعة') ||
      document.body.innerText.includes('الداشبورد الرئيسي') ||
      document.body.innerText.includes('مرحباً بك') ||
      document.body.innerText.includes('تسجيل الخروج')
    )`,
    timeoutMs
  );
  await page.settle(150);
}

export async function ensureAuthenticatedAdmin(page, mock, baseUrl) {
  await page.navigate(baseUrl);
  await page.evaluate(`(() => {
    try { localStorage.clear(); } catch {}
  })()`);
  await mock.seedAuthenticatedSessionInBrowser('admin');
  await page.navigate(baseUrl);
  await page.waitFor(
    `() => document.body.innerText.includes('مرحباً بك') || document.body.innerText.includes('الداشبورد الرئيسي')`,
    12000
  );
  await page.settle(200);
}

export async function openMobileDrawerIfNeeded(page) {
  const state = await page.evaluate(`(() => {
    const isDesktop = window.innerWidth >= 1024;
    const menuBtn = document.querySelector('button[aria-label="فتح القائمة"]');
    const visibleAside = Array.from(document.querySelectorAll('aside')).find(a => {
      const s = window.getComputedStyle(a);
      const r = a.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 10;
    });
    return { isDesktop, hasMenuBtn: Boolean(menuBtn), hasVisibleAside: Boolean(visibleAside) };
  })()`);

  if (state.isDesktop) return { usedDrawer: false, hasMenuBtn: state.hasMenuBtn };
  if (state.hasMenuBtn && !state.hasVisibleAside) {
    await page.clickSelector('button[aria-label="فتح القائمة"]');
    await page.settle(200);
    return { usedDrawer: true, hasMenuBtn: true };
  }
  return { usedDrawer: false, hasMenuBtn: state.hasMenuBtn };
}

export async function clickSidebarItemByLabel(page, labelText, exact = false) {
  // Ensure sidebar groups are expanded if needed
  const clicked = await page.evaluate(`(() => {
    const asides = Array.from(document.querySelectorAll('aside')).filter(a => {
      const s = window.getComputedStyle(a);
      return s.display !== 'none' && s.visibility !== 'hidden';
    });
    for (const aside of asides) {
      const btns = Array.from(aside.querySelectorAll('button'));
      const target = btns.find(b => {
        const t = (b.innerText || b.getAttribute('title') || '').trim();
        return ${exact ? `t === ${JSON.stringify(labelText)}` : `t.includes(${JSON.stringify(labelText)})`};
      });
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'center' });
        target.click();
        return true;
      }
    }
    return false;
  })()`);
  if (!clicked) {
    throw new Error(`Sidebar navigation button not found: "${labelText}"`);
  }
  await page.settle(220);
}

export async function navigateToSection(page, sectionId) {
  if (sectionId === 'merchants') {
    await openMobileDrawerIfNeeded(page);
    await clickSidebarItemByLabel(page, SECTION_LABELS.dashboard);
    await page.waitFor(`() => document.body.innerText.includes('التجار والموردين')`, 5000);
    await page.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll('div, button'));
      const target = cards.find(el => {
        const t = (el.innerText || '');
        return t.includes('التجار والموردين') && t.includes('15 عامل تقييم') && el.className.includes('cursor-pointer');
      });
      if (target) {
        target.scrollIntoView({ block: 'center' });
        target.click();
      }
    })()`);
    await page.waitFor(`() => document.body.innerText.includes('قسم التجار والموردين والوكلاء')`, 5000);
    await page.settle(200);
    return;
  }

  const label = SECTION_LABELS[sectionId];
  if (!label) throw new Error(`Unknown sectionId: ${sectionId}`);
  await openMobileDrawerIfNeeded(page);
  await clickSidebarItemByLabel(page, label, sectionId === 'customer_finance');
  await page.settle(220);
}

export async function closeTopModal(page) {
  const closed = await page.evaluate(`(() => {
    const closeBtns = Array.from(document.querySelectorAll('button[title="إغلاق"], button[title="إغلاق المعاينة"], button[aria-label="إغلاق"]'));
    const visibleBtn = closeBtns.reverse().find(b => {
      const s = window.getComputedStyle(b);
      return s.display !== 'none' && s.visibility !== 'hidden';
    });
    if (visibleBtn) {
      visibleBtn.click();
      return true;
    }
    const xBtns = Array.from(document.querySelectorAll('button')).filter(b => {
      const t = (b.innerText || '').trim();
      const s = window.getComputedStyle(b);
      return (t === '✕' || t === 'إغلاق') && s.display !== 'none';
    });
    if (xBtns.length > 0) {
      xBtns[xBtns.length - 1].click();
      return true;
    }
    return false;
  })()`);
  if (!closed) {
    await page.pressShortcut('Escape', 'Escape', 27);
  }
  await page.settle(180);
}

export async function runCheck(results, name, fn) {
  try {
    const outcome = await fn();
    if (Array.isArray(outcome)) {
      const failed = outcome.filter((r) => !r.passed);
      if (failed.length === 0) {
        results.push({ name, passed: true, details: `${outcome.length} viewport/state checks passed` });
      } else {
        results.push({
          name,
          passed: false,
          details: failed.map((f) => `[${f.viewport} ${f.label}] ${f.failures.join('; ')}`).join(' || ')
        });
      }
    } else if (outcome && typeof outcome === 'object' && 'passed' in outcome) {
      results.push({
        name,
        passed: outcome.passed,
        details: outcome.passed ? outcome.details || 'OK' : outcome.failures?.join('; ') || outcome.details || 'Failed'
      });
    } else {
      results.push({ name, passed: true, details: 'OK' });
    }
  } catch (err) {
    results.push({ name, passed: false, details: err?.message || String(err) });
  }
}

export async function auditAcrossViewports(page, viewports, label, extraCheckFn) {
  const reports = [];
  for (const vp of viewports) {
    await page.setViewport(vp.width, vp.height);
    const res = await assertResponsiveState(page, label);
    if (extraCheckFn) {
      const extraErr = await extraCheckFn(vp);
      if (extraErr) {
        res.passed = false;
        res.failures.push(extraErr);
      }
    }
    reports.push(res);
  }
  return reports;
}
