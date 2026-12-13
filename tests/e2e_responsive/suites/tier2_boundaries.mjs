// Tier 2: Boundary & Corner Cases — all module sub-tabs, modals, drawers, edge context menu, 10+ tabs, long Arabic strings.
import { MOBILE_VIEWPORTS, VIEWPORTS, assertResponsiveState } from '../assertions.mjs';
import { auditAcrossViewports, closeTopModal, navigateToSection, runCheck } from '../helpers.mjs';

async function clickModuleSubTab(page, labelPart) {
  await page.evaluate(`(() => {
    const btns = Array.from(document.querySelectorAll('main button'));
    const target = btns.find(b => {
      const s = window.getComputedStyle(b);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
      const t = (b.innerText || b.textContent || '').trim();
      return t.includes(${JSON.stringify(labelPart)});
    });
    if (!target) throw new Error('Sub-tab button not found: ' + ${JSON.stringify(labelPart)});
    target.scrollIntoView({ block: 'center', inline: 'center' });
    target.click();
  })()`);
  await page.settle(160);
}

export async function runTier2Boundaries(page) {
  const results = [];

  // 1. TicketsModule 9 status tabs
  await runCheck(results, 'T2.01 TicketsModule 9 status sub-tabs across 375/390/1280', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'tickets');
    const tabs = ['الكل', 'جديدة', 'جاري المعالجة', 'تم الشحن', 'في مشكلة', 'احتيال', 'تم الاسترداد', 'الحجوزات المعلقة', 'تمت بالحجز'];
    const reports = [];
    for (const t of tabs) {
      await clickModuleSubTab(page, t);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `TicketsTab:${t}`)));
      await page.setViewport(1280, 800);
    }
    return reports;
  });

  // 2. CustomersList 5 type tabs + AdvancedCustomerFilterDrawer + CustomerFormModal + CustomerProfileModal (7 tabs) + ExpiredBalanceManagementModal
  await runCheck(results, 'T2.02 CustomersList 5 tabs, FilterDrawer, FormModal, ProfileModal (7 tabs), ExpiredModal', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'customers');
    const reports = [];
    for (const t of ['الكل', 'عملاء', 'شركاء', 'محلات', 'مشاهير']) {
      await clickModuleSubTab(page, t);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `CustomersTab:${t}`)));
      await page.setViewport(1280, 800);
    }
    await clickModuleSubTab(page, 'الكل');

    // CustomerFormModal
    await page.clickByText('main button', 'إضافة عميل جديد');
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'CustomerFormModal')));
    await closeTopModal(page);

    // AdvancedCustomerFilterDrawer (and its 6 tabs)
    await page.clickByText('main button', 'فلاتر متاحة');
    await page.settle(200);
    const hasDrawerBtn = await page.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('main button'));
      return Boolean(btns.find(b => (b.innerText || '').includes('فلاتر متقدمة') || (b.innerText || '').includes('الفلاتر المتقدمة')));
    })()`);
    if (hasDrawerBtn) {
      await page.evaluate(`(() => {
        const btns = Array.from(document.querySelectorAll('main button'));
        const b = btns.find(x => (x.innerText || '').includes('فلاتر متقدمة') || (x.innerText || '').includes('الفلاتر المتقدمة'));
        if (b) b.click();
      })()`);
      await page.settle(200);
      reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'AdvancedCustomerFilterDrawer')));
      await closeTopModal(page);
    }

    // ExpiredBalanceManagementModal
    await page.evaluate(`(() => {
      const sp = Array.from(document.querySelectorAll('main span')).find(s => (s.innerText || '').includes('منتهي:'));
      if (sp) sp.click();
    })()`);
    await page.settle(200);
    const expiredOpen = await page.evaluate(`document.body.innerText.includes('إدارة الرصيد المنتهي') || document.body.innerText.includes('رصيد منتهي')`);
    if (expiredOpen) {
      reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'ExpiredBalanceManagementModal')));
      await closeTopModal(page);
    }

    // CustomerProfileModal (7 tabs)
    await page.evaluate(`(() => {
      const tr = document.querySelector('main table tbody tr');
      if (tr) tr.click();
    })()`);
    await page.settle(250);
    for (const pTab of ['1. الداشبورد', '2. تذاكر الشحن', '3. الكوبونات', '4. دفتر المحافظ', '5. شبكة الإحالات', '6. الملاحظات', '7. السحوبات']) {
      await page.evaluate(`(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const t = btns.find(b => (b.innerText || '').includes(${JSON.stringify(pTab)}));
        if (t) { t.scrollIntoView({ inline: 'center' }); t.click(); }
      })()`);
      await page.settle(150);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `CustomerProfileModal:${pTab}`)));
    }
    await closeTopModal(page);
    return reports;
  });

  // 3. CatalogModule 6 tabs + ProductSourcesTab comparison + SourceImportModal + JKRWalletDetailsModal + PricingBreakdownModal
  await runCheck(results, 'T2.03 CatalogModule 6 tabs, ComparisonTable, SourceImportModal & JKRWalletDetailsModal', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'catalog');
    const reports = [];

    // Tab 1: مصادر المنتجات + SourceImportModal + Comparison view
    await clickModuleSubTab(page, 'مصادر المنتجات');
    await page.settle(200);
    await page.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('تصفح واستيراد المنتجات'));
      if (b) b.click();
    })()`);
    await page.settle(250);
    await page.waitForText('اختار لعبة لعرض باقاتها', 6000);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'SourceImportModal:games')));
    await page.clickByText('[role="dialog"] button', 'PUBG Mobile');
    await page.waitForText('PUBG Mobile 660 UC Global', 6000);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'SourceImportModal:offers')));
    await page.clickByText('[role="dialog"] button', 'رجوع للألعاب');
    await page.waitForText('اختار لعبة لعرض باقاتها', 6000);
    await closeTopModal(page);

    // Comparison view inside ProductSourcesTab
    await page.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('main button')).find(x => (x.innerText || '').includes('مقارنة'));
      if (b) b.click();
    })()`);
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'ProductSourcesTab:comparison')));

    // Remaining Catalog tabs
    for (const cTab of ['شجرة المنتجات الأساسية', 'شجرة منتجات أول شحنة', 'تقارير وأداء المنتجات', 'حركات المحافظ']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, cTab);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `CatalogTab:${cTab}`)));
    }

    // JKR Wallets tab & JKRWalletDetailsModal
    await page.setViewport(1280, 800);
    await page.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('main button'));
      const b = btns.find(x => (x.innerText || '').trim().startsWith('💳 المحافظ'));
      if (b) b.click();
    })()`);
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, 'CatalogTab:wallets')));

    await page.setViewport(1280, 800);
    await page.evaluate(`(() => {
      const el = Array.from(document.querySelectorAll('main strong')).find(s => (s.innerText || '').includes('JKR Central'));
      if (el) el.click();
    })()`);
    await page.settle(220);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'JKRWalletDetailsModal')));
    await closeTopModal(page);
    return reports;
  });

  // 4. CustomerFinanceModule 5 tabs + DebtProfileModal
  await runCheck(results, 'T2.04 CustomerFinanceModule 5 tabs & DebtProfileModal (9-col table)', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'customer_finance');
    const reports = [];
    for (const cfTab of ['الخزائن المالية', 'الموظفون', 'المصروفات', 'الديون', 'سحب الأرصدة']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, cfTab);
      reports.push(...(await auditAcrossViewports(page, VIEWPORTS, `CustomerFinance:${cfTab}`)));
    }
    // Open DebtProfileModal from Debts tab
    await page.setViewport(1280, 800);
    await clickModuleSubTab(page, 'الديون');
    await page.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('main button')).find(b => (b.innerText || '').includes('ملف الدين'));
      if (btn) btn.click();
    })()`);
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'DebtProfileModal')));
    await closeTopModal(page);
    return reports;
  });

  // 5. DataAnalyticsModule 7 pages
  await runCheck(results, 'T2.05 DataAnalyticsModule 7 pages (incl. Page4 & Page5 tables)', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'reports');
    const reports = [];
    for (let i = 1; i <= 7; i++) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, `الصفحة ${i}:`);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `AnalyticsPage:${i}`)));
    }
    return reports;
  });

  // 6. CustomerSettingsSubModule 4 tabs & SettingsModule 9 tabs
  await runCheck(results, 'T2.06 CustomerSettings (4 tabs) & SettingsModule (9 tabs)', async () => {
    const reports = [];
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'customer_settings');
    for (const csTab of ['محرك التسعير المركزي', 'حاسبة ومحاكي', 'سجل تدقيق ورقابة التسعير', 'الإعدادات العامة وقوالب الفواتير']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, csTab);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `CustomerSettings:${csTab}`)));
    }

    await page.setViewport(1280, 800);
    await navigateToSection(page, 'settings');
    for (const sTab of ['إعدادات قسم الزبائن', 'بيانات المنشأة العامة', 'مساحة العمل', 'إدارة المستخدمين', 'أمان المدير', 'مصفوفة الصلاحيات', 'سجل المراقبة', 'النسخ الاحتياطي', 'حول النظام']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, sTab);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `SettingsTab:${sTab}`)));
    }
    return reports;
  });

  // 7. FinanceModule 9 tabs + Commissions 4 sub-tabs + Payroll 3 sub-tabs
  await runCheck(results, 'T2.07 FinanceModule 9 tabs, Commissions 4 sub-tabs & Payroll 3 sub-tabs', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'finance_overview');
    const reports = [];
    for (const fTab of ['المركز المالي الشامل', 'الخزينة والسيولة', 'المحافظ وحسابات', 'المصروفات والبنود', 'الديون والمستحقات', 'الكاش باك والعمولات', 'الرواتب والحضور', 'التسويات والورديات', 'التقارير والقوائم']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, fTab);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `FinanceTab:${fTab}`)));
    }
    return reports;
  });

  // 8. MerchantsModule 6 tabs + DealerFinanceModule 5 tabs + MerchantProfileModal + MerchantInvoiceModal
  await runCheck(results, 'T2.08 MerchantsModule 6 tabs, DealerFinance 5 tabs, MerchantProfileModal & MerchantInvoiceModal', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'merchants');
    const reports = [];

    for (const mTab of ['لوحة التجار', 'دليل التجار والحسابات', 'الفواتير التجارية', 'المتابعات والتذكيرات', 'التقارير الشاملة', 'المالية والخزائن']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, mTab);
      reports.push(...(await auditAcrossViewports(page, VIEWPORTS, `MerchantsTab:${mTab}`)));
    }

    // DealerFinance 5 sub-tabs inside Merchants -> finance
    for (const dfTab of ['الخزائن المالية', 'الموظفون', 'المصروفات', 'الديون', 'سحب الأرصدة']) {
      await page.setViewport(1280, 800);
      await clickModuleSubTab(page, dfTab);
      reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, `DealerFinance:${dfTab}`)));
    }

    // Open MerchantProfileModal & MerchantInvoiceModal from list tab
    await page.setViewport(1280, 800);
    await clickModuleSubTab(page, 'دليل التجار والحسابات');
    await page.clickSelector('button[title="عرض البروفايل الكامل"]');
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'MerchantProfileModal')));
    await closeTopModal(page);

    await page.setViewport(1280, 800);
    await page.clickSelector('button[title="إصدار فاتورة"]');
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'MerchantInvoiceModal')));
    await closeTopModal(page);
    return reports;
  });

  // 9. Dashboard Modals: KpiDrillDownModal, KpiCustomizerModal, ReportGeneratorModal -> ReportPreviewModal
  await runCheck(results, 'T2.09 Dashboard Modals (KpiDrillDown, KpiCustomizer, ReportPreviewModal Excel/CSV)', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'dashboard');
    const reports = [];

    // KpiCustomizerModal
    await page.clickByText('main button', 'تخصيص KPI');
    await page.settle(180);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'KpiCustomizerModal')));
    await closeTopModal(page);

    // KpiDrillDownModal
    await page.setViewport(1280, 800);
    await page.evaluate(`(() => {
      const kpi = document.querySelector('main h3');
      if (kpi) kpi.closest('.cursor-pointer')?.click();
    })()`);
    await page.settle(200);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'KpiDrillDownModal')));
    await closeTopModal(page);

    // ReportGeneratorModal -> ReportPreviewModal
    await page.setViewport(1280, 800);
    await page.clickByText('main button', 'تقرير الأداء الشامل');
    await page.settle(180);
    reports.push(...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, 'ReportGeneratorModal')));
    await page.clickByText('button', 'معاينة التقرير');
    await page.settle(250);
    reports.push(
      ...(await auditAcrossViewports(page, VIEWPORTS, 'ReportPreviewModal', async (vp) => {
        if (vp.width < 640) {
          const exportVisible = await page.evaluate(`(() => {
            const btns = Array.from(document.querySelectorAll('button'));
            const excel = btns.find(b => (b.innerText || '').trim() === 'Excel');
            const csv = btns.find(b => (b.innerText || '').trim() === 'CSV');
            const vis = (el) => el && window.getComputedStyle(el).display !== 'none';
            return { excel: vis(excel), csv: vis(csv) };
          })()`);
          if (!exportVisible.excel || !exportVisible.csv) {
            return `Excel/CSV export buttons hidden on mobile ${vp.width}px: ${JSON.stringify(exportVisible)}`;
          }
        }
        return null;
      }))
    );
    await closeTopModal(page);
    return reports;
  });

  // 10. Tickets Modals: TicketDetailsModal, TicketEditModal (8 % buttons), PrintInvoiceModal (RTL A4), ShiftSettlementModal
  await runCheck(results, 'T2.10 Tickets Modals (Details, Edit 8%, PrintInvoice RTL A4, ShiftSettlement)', async () => {
    await page.setViewport(1280, 800);
    await navigateToSection(page, 'tickets');
    const reports = [];

    // Open ShiftSettlementModal
    await page.clickByText('main button', 'تصفية الوردية');
    await page.settle(250);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'ShiftSettlementModal')));
    await closeTopModal(page);

    // Open TicketDetailsModal -> TicketEditModal -> PrintInvoiceModal
    await page.setViewport(1280, 800);
    await page.evaluate(`(() => {
      const tr = document.querySelector('main table tbody tr');
      if (tr) tr.click();
    })()`);
    await page.settle(220);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'TicketDetailsModal')));

    // TicketEditModal
    await page.clickByText('button', 'تعديل التذكرة');
    await page.settle(220);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'TicketEditModal')));
    await closeTopModal(page);

    // PrintInvoiceModal (thermal + A4 RTL check)
    // Editing opens a separate dialog and closes ticket details, so reopen it.
    await page.setViewport(1280, 800);
    await page.evaluate(`document.querySelector('main table tbody tr')?.click()`);
    await page.settle(220);
    await page.clickByText('button', 'طباعة الفاتورة');
    await page.settle(220);
    reports.push(...(await auditAcrossViewports(page, VIEWPORTS, 'PrintInvoiceModal:thermal')));
    await page.clickByText('button', 'Standard A4');
    await page.settle(160);
    reports.push(
      ...(await auditAcrossViewports(page, MOBILE_VIEWPORTS, 'PrintInvoiceModal:A4', async () => {
        const rtlClip = await page.evaluate(`(() => {
          const receipt = document.getElementById('printable-receipt');
          if (!receipt) return null;
          const scroller = receipt.parentElement;
          const scStyle = window.getComputedStyle(scroller);
          // Known RTL overflow bug: justify-center on overflow-x-auto clips start edge when child > container
          return {
            justifyContent: scStyle.justifyContent,
            overflowX: scStyle.overflowX,
            receiptWidth: Math.round(receipt.getBoundingClientRect().width),
            scrollerClientWidth: scroller.clientWidth
          };
        })()`);
        if (rtlClip && rtlClip.receiptWidth > rtlClip.scrollerClientWidth && rtlClip.justifyContent === 'center') {
          return `PrintInvoiceModal A4 container uses justify-center on overflow-x-auto in RTL (clips right start edge): ${JSON.stringify(rtlClip)}`;
        }
        return null;
      }))
    );
    await closeTopModal(page);
    await closeTopModal(page); // close TicketDetailsModal
    return reports;
  });

  // 11. TabsReorderModal + 10+ Open Tabs + TabsBar Edge Context Menu
  await runCheck(results, 'T2.11 TabsReorderModal, 10+ Open Tabs & TabsBar ContextMenu clamping (375px)', async () => {
    await page.setViewport(1280, 800);
    // Open 10 tabs by visiting 10 sections
    for (const sec of ['dashboard', 'customer_dashboard', 'tickets', 'customers', 'catalog', 'coupons', 'customer_finance', 'reports', 'customer_settings', 'finance_overview', 'settings']) {
      await navigateToSection(page, sec);
    }

    // Open TabsReorderModal from Sidebar
    await page.evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('aside button')).find(x => (x.innerText || '').includes('تخصيص وترتيب التبويبات'));
      if (b) b.click();
    })()`);
    await page.settle(200);
    const reports = await auditAcrossViewports(page, VIEWPORTS, 'TabsReorderModal');
    await closeTopModal(page);

    // Check 10+ tabs + edge context menu on 375x812
    await page.setViewport(375, 812);
    reports.push(await assertResponsiveState(page, 'TabsBar:10plus-tabs-375'));

    // Right-click leftmost visible tab near left edge (x ~ 20)
    const tabPoint = await page.evaluate(`(() => {
      const tabContainer = document.querySelector('.h-10 .overflow-x-auto');
      if (!tabContainer) return null;
      const tabs = Array.from(tabContainer.children);
      const last = tabs[tabs.length - 1];
      if (!last) return null;
      last.scrollIntoView({ inline: 'end' });
      const r = last.getBoundingClientRect();
      return { x: Math.max(10, Math.min(365, r.left + 10)), y: r.top + r.height / 2 };
    })()`);
    if (tabPoint) {
      await page.rightClickPoint(tabPoint.x, tabPoint.y);
      await page.settle(150);
      const ctxReport = await assertResponsiveState(page, 'TabsBar:context-menu-375');
      const menuBox = await page.evaluate(`(() => {
        const menu = Array.from(document.querySelectorAll('.fixed.z-50')).find(el => (el.innerText || '').includes('إغلاق كافة التبويبات'));
        if (!menu) return null;
        const r = menu.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), innerW: window.innerWidth };
      })()`);
      if (menuBox && (menuBox.left < 0 || menuBox.right > menuBox.innerW)) {
        ctxReport.passed = false;
        ctxReport.failures.push(`TabsBar context menu clipped outside 375px viewport: ${JSON.stringify(menuBox)}`);
      }
      reports.push(ctxReport);
      await page.clickPoint(10, 400);
    }

    return reports;
  });

  return results;
}
