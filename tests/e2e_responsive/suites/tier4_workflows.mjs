// Tier 4: Real-World Mobile Operator Workflows on 375x812 and 390x844.
import assert from 'node:assert/strict';
import { MOBILE_VIEWPORTS, assertResponsiveState, checkElementHitTest } from '../assertions.mjs';
import { closeTopModal, ensureAuthenticatedAdmin, navigateToSection, runCheck } from '../helpers.mjs';

export async function runCashierWorkflow(page, mock) {
  const reports = [];
  const widths = [{ width: 320, height: 568 }, ...MOBILE_VIEWPORTS, { width: 430, height: 932 }, { width: 844, height: 390 }];
  const form = '#cashier-ticket-form';
  const submit = 'button[form="cashier-ticket-form"]';
  const payment = '#cashier-received-amount';
  const clickAdd = async () => {
    const button = '#cashier-products button[title="إضافة باقة"]';
    assert.equal(await checkElementHitTest(page, button, 'Add package'), null);
    await page.clickSelector(button);
  };
  const total = async () => page.evaluate(`document.querySelector('${submit}').previousElementSibling.textContent`);
  for (const { width, height } of widths) {
    await page.setViewport(width, height);
    await navigateToSection(page, 'tickets');
    await page.clickByText('main button', 'تذكرة جديدة', true);
    await page.waitFor(`() => Boolean(document.querySelector('${form}'))`);
    try {
      const footerBefore = await page.evaluate(`document.querySelector('${submit}').getBoundingClientRect().bottom`);
      assert.ok(footerBefore <= height && footerBefore >= height - 32, 'checkout action stays at the viewport bottom');
      reports.push(await assertResponsiveState(page, 'Cashier: first open', {
        hitTestSelectors: [{ selector: submit, label: 'Create ticket' }],
      }));

      const phone = '#cashier-phone';
      await page.fillInput(phone, '0101122');
      await page.clickByText('#cashier-customer button', 'محمد أحمد عبد الله المصري');
      assert.equal(await page.evaluate("document.querySelector('#cashier-phone').value"), '+201011223344');

      await page.clickByText(`${form} button`, 'حجز منتج', true);
      await page.waitFor("() => Boolean(document.querySelector('#cashier-reservation-date'))");
      reports.push(await assertResponsiveState(page, 'Cashier: reservation', {
        hitTestSelectors: [{ selector: '#cashier-reservation-date', label: 'Reservation date' }],
      }));
      await page.clickByText(`${form} button`, 'بيع وشحن مباشر', true);
      await page.clickByText('nav[aria-label="أقسام التذكرة"] button', 'الباقات', true);
      assert.equal(await page.evaluate("document.activeElement.id"), 'cashier-products');
      await page.clickSelector('#cashier-products button[aria-label="الباقة"]');
      await page.waitFor("() => Boolean(document.querySelector('#cashier-products button[aria-expanded=true]'))");
      reports.push(await assertResponsiveState(page, 'Cashier: package picker'));
      await page.clickByText('#cashier-products button', '660 شدة ببجي');
      await clickAdd();
      await page.waitFor("() => Boolean(document.querySelector('[data-common-modal] [role=alert]'))");
      assert.match(await page.evaluate("document.querySelector('[data-common-modal] [role=alert]').textContent"), /معرف اللاعب مطلوب/);
      await page.fillInput('#cashier-products input[aria-label="معرّف اللاعب"]', '710321987654');
      await clickAdd();

      const cart = '#cashier-products [aria-label="الباقات المضافة"]';
      await page.waitFor(`() => Boolean(document.querySelector('${cart} li'))`, 2500).catch(async error => {
        const alert = await page.evaluate("document.querySelector('[data-common-modal] [role=alert]')?.textContent");
        throw new Error(`${width}×${height}: ${alert || error.message}`);
      });
      const startingTotal = await total();
      await page.clickSelector(cart + ' button[aria-label^="زيادة كمية"]');
      assert.notEqual(await total(), startingTotal, 'quantity updates the persistent total');
      await page.clickSelector(cart + ' button[aria-label^="تقليل كمية"]');
      assert.equal(await total(), startingTotal, 'reducing quantity restores the total');
      reports.push(await assertResponsiveState(page, 'Cashier: cart', {
        hitTestSelectors: [{ selector: cart + ' button[aria-label^="حذف"]', label: 'Remove package' }],
      }));

      await page.fillInput(payment, '120.5');
      assert.equal(await page.evaluate(`document.querySelector('${payment}').value`), '120.5');
      assert.ok(Math.abs(await page.evaluate(`document.querySelector('${submit}').getBoundingClientRect().bottom`) - footerBefore) < 2,
        'the checkout action stays visible after scrolling to payment');
      reports.push(await assertResponsiveState(page, 'Cashier: payment', {
        hitTestSelectors: [{ selector: payment, label: 'Received amount' }, { selector: submit, label: 'Create ticket' }],
      }));
      if (width === 390) {
        await page.clickSelector(submit);
        await page.waitFor(`() => !document.querySelector('${form}')`);
        assert.ok(mock.getState().tables.tickets.some(ticket => ticket.items?.some(item =>
          String(item.playerGameId) === '710321987654')), 'mock checkout persisted the selected package');
      }
    } finally {
      await closeTopModal(page);
      const confirm = await page.evaluate("document.body.innerText.includes('نعم، إغلاق وإلغاء')");
      if (confirm) await page.clickByText('[role="dialog"] button', 'نعم، إغلاق وإلغاء', true);
    }
  }
  return reports;

}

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

  await runCheck(results, 'Mobile cashier: phone lookup, reservation, packages, totals, and payment', () => runCashierWorkflow(page, mock));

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
