// Tier 4: Real-World Mobile Operator Workflows on 375x812 and 390x844.
import { MOBILE_VIEWPORTS, assertResponsiveState } from '../assertions.mjs';
import { closeTopModal, ensureAuthenticatedAdmin, navigateToSection, runCheck } from '../helpers.mjs';

export async function runTier4Workflows(page, mock, baseUrl) {
  const results = [];

  // Workflow 1: Dashboard KPI touch actions + Drilldown + search
  await runCheck(results, 'T4.01 Mobile Workflow: Dashboard SmartKpiCard touch visibility & KpiDrillDownModal (375 & 390)', async () => {
    await ensureAuthenticatedAdmin(page, mock, baseUrl);
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      const touchCheck = await page.evaluate(`(() => {
        const pinBtn = document.querySelector('main button[title="تثبيت في الأعلى"], main button[title="إلغاء التثبيت"]');
        if (!pinBtn) return { found: false };
        const s = window.getComputedStyle(pinBtn.parentElement);
        return { found: true, opacity: parseFloat(s.opacity) };
      })()`);
      const dashRep = await assertResponsiveState(page, 'WF1:Dashboard');
      if (!touchCheck.found || touchCheck.opacity < 0.5) {
        dashRep.passed = false;
        dashRep.failures.push(`SmartKpiCard touch action bar invisible on mobile: ${JSON.stringify(touchCheck)}`);
      }
      reports.push(dashRep);

      // Click first KPI card to open KpiDrillDownModal
      await page.evaluate(`document.querySelector('main h3')?.closest('.cursor-pointer')?.click()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF1:KpiDrillDownModal'));
      await closeTopModal(page);
    }
    return reports;
  });

  // Workflow 2: Tickets status switch, TicketDetailsModal, TicketEditModal, PrintInvoiceModal
  await runCheck(results, 'T4.02 Mobile Workflow: Tickets filter -> Details -> Edit -> PrintInvoice (375 & 390)', async () => {
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      await navigateToSection(page, 'tickets');
      reports.push(await assertResponsiveState(page, 'WF2:TicketsList'));

      // Filter by 'تم الشحن'
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('تم الشحن'));
        if (b) b.click();
      })()`);
      await page.settle(150);

      // Open TicketDetailsModal
      await page.evaluate(`document.querySelector('main table tbody tr')?.click()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF2:TicketDetailsModal'));

      // Open TicketEditModal
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => (x.innerText || '').includes('تعديل التذكرة'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF2:TicketEditModal'));
      await closeTopModal(page);

      // Open PrintInvoiceModal
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('button')).find(x => (x.innerText || '').includes('طباعة الفاتورة'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF2:PrintInvoiceModal'));
      await closeTopModal(page);
      await closeTopModal(page);
    }
    return reports;
  });

  // Workflow 3: Customers Note Popover -> Profile -> Customer Finance -> DebtProfileModal
  await runCheck(results, 'T4.03 Mobile Workflow: Customers Note Popover -> Profile -> Customer Finance -> DebtProfile (375 & 390)', async () => {
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      await navigateToSection(page, 'customers');

      // Open Note Filter Popover
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('الملحوظة'));
        if (b) b.click();
      })()`);
      await page.settle(160);
      reports.push(await assertResponsiveState(page, 'WF3:CustomersNotePopover'));
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('الملحوظة'));
        if (b) b.click();
      })()`);
      await page.settle(100);

      // Open Customer Profile
      await page.evaluate(`document.querySelector('main table tbody tr')?.click()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF3:CustomerProfileModal'));
      await closeTopModal(page);

      // Navigate to Customer Finance -> Debts -> DebtProfileModal
      await navigateToSection(page, 'customer_finance');
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('الديون'));
        if (b) b.click();
      })()`);
      await page.settle(180);
      reports.push(await assertResponsiveState(page, 'WF3:CustomerFinanceDebts'));
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('ملف الدين'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF3:DebtProfileModal'));
      await closeTopModal(page);
    }
    return reports;
  });

  // Workflow 4: Catalog Sources + JKR Wallet Details
  await runCheck(results, 'T4.04 Mobile Workflow: Catalog Sources -> Import Modal -> JKR Wallet Details (375 & 390)', async () => {
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      await navigateToSection(page, 'catalog');
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('مصادر المنتجات'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF4:CatalogSources'));

      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').trim().startsWith('💳 المحافظ'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      await page.evaluate(`(() => {
        const s = Array.from(document.querySelectorAll('main strong')).find(x => (x.innerText || '').includes('JKR Central'));
        if (s) s.click();
      })()`);
      await page.settle(200);
      reports.push(await assertResponsiveState(page, 'WF4:JKRWalletDetailsModal'));
      await closeTopModal(page);
    }
    return reports;
  });

  // Workflow 5: Finance & Merchants Mobile Operator Flow
  await runCheck(results, 'T4.05 Mobile Workflow: Finance Payroll & Merchants Invoices + Profile + DealerFinance (375 & 390)', async () => {
    const reports = [];
    for (const vp of MOBILE_VIEWPORTS) {
      await page.setViewport(vp.width, vp.height);
      await navigateToSection(page, 'finance_payroll');
      reports.push(await assertResponsiveState(page, 'WF5:FinancePayroll'));

      await navigateToSection(page, 'merchants');
      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('الفواتير التجارية'));
        if (b) b.click();
      })()`);
      await page.settle(160);
      reports.push(await assertResponsiveState(page, 'WF5:MerchantsInvoices'));

      await page.evaluate(`(() => {
        const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('المالية والخزائن'));
        if (b) b.click();
      })()`);
      await page.settle(160);
      reports.push(await assertResponsiveState(page, 'WF5:DealerFinanceVaults'));
    }
    return reports;
  });

  return results;
}
