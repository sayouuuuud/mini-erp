const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

function runStaticChecks() {
  const custFinance = fs.readFileSync(path.join(ROOT, 'src/modules/customers/finance/CustomerFinanceModule.tsx'), 'utf8');
  const vaultsTab = fs.readFileSync(path.join(ROOT, 'src/modules/customers/finance/CustomerFinanceVaultsTab.tsx'), 'utf8');
  const deficitTab = fs.readFileSync(path.join(ROOT, 'src/modules/reports/DeficitAuditTab.tsx'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/database/db.ts'), 'utf8');

  // 1. No static hardcoded "100% matched" strings in UI
  assert.equal(custFinance.includes('النظام المحاسبي الدقيق 100%'), false, 'CustomerFinanceModule must not show static 100% badge');
  assert.equal(custFinance.includes('بيانات محاسبية مطابقة 100%'), false, 'CustomerFinanceModule must not show static 100% subtitle');
  assert.equal(vaultsTab.includes('الخزنة المركزية 100%'), false, 'CustomerFinanceVaultsTab must not show static 100% badge');
  assert.equal(deficitTab.includes('مطابق 100% (لا يوجد عجز)'), false, 'DeficitAuditTab must not emit static 100% match claim');

  // 2. No hardcoded * 50 USD conversion or 1-EGP tolerance in DeficitAuditTab
  assert.equal(/\*\s*50\b/.test(deficitTab), false, 'DeficitAuditTab must not hardcode * 50 USD rate');
  assert.equal(deficitTab.includes('Tolerance 1 EGP') || /difference\s*<\s*-1\b/.test(deficitTab), false, 'DeficitAuditTab must have zero 1-EGP tolerance');

  // 3. No free-text description parsing in CustomerFinanceVaultsTab filters/metrics
  assert.equal(vaultsTab.includes("description?.includes('تحويل')"), false, 'VaultsTab must classify by type/category, not description text');
  assert.equal(vaultsTab.includes("description?.includes('تصفية')"), false, 'VaultsTab must classify by type/category, not description text');
  assert.equal(vaultsTab.includes("description?.includes('تصفية وردية')"), false, 'VaultsTab must classify by type/category, not description text');

  // 4. No 18%/15%/25% profit heuristics inside getFinanceMetrics or getUnifiedTransactions
  const metricsBlockStart = dbSrc.indexOf('public getFinanceMetrics(');
  const unifiedEnd = dbSrc.indexOf('// Backup and Restore');
  const financeSection = dbSrc.slice(metricsBlockStart, unifiedEnd);
  assert.ok(metricsBlockStart > 0 && unifiedEnd > metricsBlockStart);
  assert.equal(/\*\s*0\.18\b|\*\s*0\.15\b|\*\s*0\.25\b|\*\s*0\.85\b/.test(financeSection), false, 'getFinanceMetrics & getUnifiedTransactions must have zero hardcoded percentage profit/cost heuristics');
}

async function runDomRenderChecks() {
  const dom = new JSDOM('<!doctype html><html dir="rtl"><body><div id="root"></div></body></html>', {
    url: 'https://erp.local/'
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.Event = dom.window.Event;
  globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = id => clearTimeout(id);

  const mockSummary = {
    mainVaultEGP: 3474.61,
    balanceEGP: 3474.61,
    balanceUSD: 0,
    totalUsdPurchased: 0,
    totalUsdCostEGP: 0,
    avgUsdPurchaseRate: 0,
    totalRevenueEGP: 0,
    totalExpensesEGP: 0,
    netBalanceEGP: 3474.61,
    lastUpdated: '2026-12-18T12:00:00Z'
  };

  const mockCards = [
    {
      kind: 'cashback',
      treasuryId: 'treasury_cashback',
      linkedSystemWalletId: 'w_cashback',
      name: 'خزنة الكاش باك',
      isLiabilityTreasury: true,
      isProfitsTreasury: false,
      isOperatingExpensesTreasury: false,
      availableForPayout: -12.5, // Negative value MUST keep visible '-' sign and appear first!
      funded: 10,
      reserved: 22.5,
      pendingNewAccruals: 0.53,
      customerLiabilities: 18.29,
      customerShortages: 0,
      legacyAllocatedAmount: 0,
      unexplainedDiff: -30.26,
      contributingTickets: [],
      recentMovements: []
    },
    {
      kind: 'profits',
      treasuryId: 'treasury_profits',
      linkedSystemWalletId: 'w_profits',
      name: 'خزنة الأرباح',
      isLiabilityTreasury: false,
      isProfitsTreasury: true,
      isOperatingExpensesTreasury: false,
      availableForPayout: 127.53,
      funded: 127.53,
      reserved: 0,
      pendingNewAccruals: 0,
      customerLiabilities: 0,
      customerShortages: 0,
      realizedProfit: 300,
      withdrawnProfit: 172.47,
      ledgerAvailable: 127.53,
      legacyAllocatedAmount: 0,
      unexplainedDiff: 0,
      contributingTickets: [],
      recentMovements: []
    }
  ];

  const mockAuditReport = {
    checkedAt: '2026-12-18T12:30:00Z',
    trigger: 'open_finance',
    status: 'discrepancy',
    discrepancyCount: 1,
    criticalCount: 1,
    warningCount: 0,
    totalAbsoluteDiscrepancy: 100,
    currencyReconciliations: [
      {
        currency: 'EGP',
        status: 'discrepancy',
        openingBalance: 600,
        openingSource: 'مرجع افتتاحي',
        approvedNetFlow: 400,
        expectedClosing: 1000,
        actualClosing: 900,
        closingSource: 'الإغلاق الفعلي',
        difference: -100,
        deficitAmount: 100,
        surplusAmount: 0,
        inflow: 400,
        outflow: 0
      },
      {
        currency: 'USD',
        status: 'unverifiable',
        openingBalance: null,
        openingSource: '',
        approvedNetFlow: 0,
        expectedClosing: null,
        actualClosing: 50,
        closingSource: 'الحالي',
        difference: null,
        deficitAmount: 0,
        surplusAmount: 0,
        reason: 'تعذر التحقق: لا يوجد رصيد افتتاحي موثق مستقل لعملة USD',
        inflow: 0,
        outflow: 0
      }
    ],
    documentedUsdRate: null,
    unifiedDisplayTotalEGP: null,
    findings: [
      {
        id: 'f1',
        code: 'cash_reconciliation_mismatch',
        severity: 'critical',
        category: 'cash_reconciliation',
        currency: 'EGP',
        amount: -100,
        absAmount: 100,
        title: 'عجز نقدي غير مفسر بعملة EGP',
        description: 'متوقع 1000 والفعلي 900',
        entityType: 'vault',
        entityId: 'cash_EGP',
        referenceNumber: '2026-12-18'
      }
    ],
    checksExecuted: ['period_cash_reconciliation']
  };

  globalThis.__p2Mocks = {
    db: {
      getMainVaultSummary: () => mockSummary,
      getUnifiedTreasurySummaries: () => mockCards,
      getStoreWallets: () => [
        { id: 'op1', name: 'Vodafone Cash', type: 'operating', currency: 'EGP', balance: 300, isSystemWallet: false },
        { id: 'w_usd', name: 'USDT', type: 'usdt', currency: 'USD', balance: 50, isSystemWallet: false }
      ],
      getShiftSettlements: () => [],
      getFinancialTreasuries: () => [],
      runLiveFinancialAudit: () => mockAuditReport,
      flushFinancialChanges: async () => {},
      transferTreasuryFunds: () => ({ success: true, message: 'ok' })
    },
    user: { id: 'admin1', fullName: 'Admin', role: 'admin' },
    showToast: () => {}
  };

  const build = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { FinancialTreasuries } from './src/modules/customers/finance/FinancialTreasuries';
        import { DeficitAuditTab } from './src/modules/reports/DeficitAuditTab';
        export function renderAll() {
          const treasuriesHtml = renderToStaticMarkup(React.createElement(FinancialTreasuries, { revision: 0, onChanged: () => {} }));
          const auditHtml = renderToStaticMarkup(React.createElement(DeficitAuditTab));
          return { treasuriesHtml, auditHtml };
        }
      `,
      resolveDir: ROOT
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'p2-ui-mocks',
        setup(b) {
          b.onResolve({ filter: /database\/db$/ }, () => ({ path: 'mock-db', namespace: 'p2' }));
          b.onLoad({ filter: /.*/, namespace: 'p2' }, (args) => {
            if (args.path === 'mock-db') return { contents: 'export const db = globalThis.__p2Mocks.db;' };
            return { contents: '' };
          });
          b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'mock-auth', namespace: 'p2-auth' }));
          b.onLoad({ filter: /.*/, namespace: 'p2-auth' }, () => ({
            contents: 'export const useAuth = () => ({ user: globalThis.__p2Mocks.user });'
          }));
          b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'mock-notif', namespace: 'p2-notif' }));
          b.onLoad({ filter: /.*/, namespace: 'p2-notif' }, () => ({
            contents: 'export const useNotifications = () => ({ showToast: globalThis.__p2Mocks.showToast });'
          }));
        }
      }
    ]
  });

  const mod = new Module(path.resolve(ROOT, 'p2-ui-test.bundle.cjs'));
  mod.filename = path.resolve(ROOT, 'p2-ui-test.bundle.cjs');
  mod.paths = Module._nodeModulePaths(ROOT);
  mod._compile(build.outputFiles[0].text, mod.filename);

  const { treasuriesHtml, auditHtml } = mod.exports.renderAll();

  // Verify RTL, 320px safety (grid-cols-1 + min-w-0), "المتاح للصرف" first, visible negative sign, and profits/scope separation
  assert.ok(treasuriesHtml.includes('dir="rtl"'));
  assert.ok(treasuriesHtml.includes('grid-cols-1'));
  assert.ok(treasuriesHtml.includes('المتاح للصرف'));
  assert.ok(treasuriesHtml.includes('-12.50 ج.م'), 'Negative availableForPayout must preserve minus sign');
  assert.ok(treasuriesHtml.includes('-30.26 ج.م'), 'Negative unexplainedDiff must preserve minus sign');
  assert.ok(treasuriesHtml.includes('3,474.61 ج.م'), 'Main vault balance displayed distinctly');
  assert.ok(treasuriesHtml.includes('172.47 ج.م'), 'Withdrawn profit displayed cleanly');

  const cbIdx = treasuriesHtml.indexOf('data-treasury-card="cashback"');
  assert.ok(cbIdx >= 0);
  const cbCardSlice = treasuriesHtml.slice(cbIdx, cbIdx + 1800);
  assert.ok(cbCardSlice.indexOf('المتاح للصرف') < cbCardSlice.indexOf('النقد الممول'), 'المتاح للصرف must appear BEFORE النقد الممول');

  // Verify DeficitAuditTab renders per-currency independent status, unverifiable reason, exact deficit -100, and native USD
  assert.ok(auditHtml.includes('dir="rtl"'));
  assert.ok(auditHtml.includes('-100.00 ج.م'), 'Exact -100 EGP deficit shown');
  assert.ok(auditHtml.includes('تعذر التحقق'), 'Unverifiable USD currency shows تعذر التحقق');
  assert.ok(auditHtml.includes('$50.00'), 'Native USD wallet balance formatted natively without /50 or *50 distortion');
}

async function runInteractiveR1RegressionChecks() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const dom = new JSDOM('<!doctype html><html dir="rtl"><body><div id="interactive-root"></div></body></html>', {
    url: 'https://erp.local/'
  });
  dom.window.scrollTo = () => {};
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.Event = dom.window.Event;
  globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = id => clearTimeout(id);

  let auditCallCount = 0;
  let lastAuditArgs = null;

  // Mixed-currency report (EGP -5 + USD -10 without documented rate)
  const makeMixedReport = (opts = {}) => ({
    checkedAt: '2026-12-18T14:00:00Z',
    trigger: opts.trigger || 'open_finance',
    periodStart: opts.periodStart,
    periodEnd: opts.periodEnd,
    status: 'discrepancy',
    discrepancyCount: 2,
    criticalCount: 2,
    warningCount: 0,
    totalAbsoluteDiscrepancy: null,
    discrepancyTotalsByCurrency: [
      { currency: 'EGP', totalAbsolute: 5, signedTotal: -5, findingCount: 1, criticalCount: 1, warningCount: 0 },
      { currency: 'USD', totalAbsolute: 10, signedTotal: -10, findingCount: 1, criticalCount: 1, warningCount: 0 }
    ],
    convertedDiscrepancyTotalEGP: null,
    currencyReconciliations: [
      {
        currency: 'EGP',
        status: 'discrepancy',
        openingBalance: 1000,
        openingSource: 'مرجع',
        approvedNetFlow: 0,
        expectedClosing: 1000,
        actualClosing: 995,
        closingSource: 'جرد',
        difference: -5,
        deficitAmount: 5,
        surplusAmount: 0,
        inflow: 0,
        outflow: 0
      },
      {
        currency: 'USD',
        status: 'discrepancy',
        openingBalance: 20,
        openingSource: 'مرجع',
        approvedNetFlow: 0,
        expectedClosing: 20,
        actualClosing: 10,
        closingSource: 'جرد',
        difference: -10,
        deficitAmount: 10,
        surplusAmount: 0,
        inflow: 0,
        outflow: 0
      }
    ],
    documentedUsdRate: null,
    documentedUsdRateSource: null,
    documentedUsdRateUpdatedAt: null,
    unifiedDisplayTotalEGP: null,
    findings: [
      {
        id: 'f_egp_5',
        code: 'cash_reconciliation_mismatch',
        severity: 'critical',
        category: 'cash_reconciliation',
        currency: 'EGP',
        amount: -5,
        absAmount: 5,
        title: 'عجز EGP 5',
        description: 'فرق 5 جنيه',
        entityType: 'vault',
        entityId: 'cash_EGP'
      },
      {
        id: 'f_usd_10',
        code: 'cash_reconciliation_mismatch',
        severity: 'critical',
        category: 'cash_reconciliation',
        currency: 'USD',
        amount: -10,
        absAmount: 10,
        title: 'عجز USD 10',
        description: 'فرق 10 دولار',
        entityType: 'vault',
        entityId: 'cash_USD'
      }
    ],
    checksExecuted: ['period_cash_reconciliation']
  });

  const build = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { act } from 'react';
        import { FinancialTreasuries } from './src/modules/customers/finance/FinancialTreasuries';
        import { DeficitAuditTab } from './src/modules/reports/DeficitAuditTab';
        import { FinanceReports } from './src/modules/finance/FinanceReports';
        import { CustomerFinanceModule } from './src/modules/customers/finance/CustomerFinanceModule';
        import { eventBus, SYSTEM_EVENTS } from './src/services/eventBus';
        export { React, createRoot, act, FinancialTreasuries, DeficitAuditTab, FinanceReports, CustomerFinanceModule, eventBus, SYSTEM_EVENTS };
      `,
      resolveDir: ROOT
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'r1-interactive-mocks',
        setup(b) {
          b.onResolve({ filter: /database\/db$/ }, () => ({ path: 'mock-db', namespace: 'r1' }));
          b.onLoad({ filter: /.*/, namespace: 'r1' }, () => ({
            contents: `
              export const db = new Proxy({
                getStoreWallets: () => [],
                getDealerWallets: () => [],
                getTickets: () => globalThis.__r1Tickets || [],
                getDealerTickets: () => [],
                getBalanceWithdrawals: () => [],
                getDealerBalanceWithdrawals: () => [],
                getSettlements: () => [],
                getDealerDailySettlements: () => [],
                getFinanceMetrics: () => ({ vaultBalance: 0, totalDebt: 0, totalReceivables: 0, todayExpenses: 0, totalExpenses: 0 }),
                getUnifiedTransactions: () => [],
                getSafeTransactions: () => [],
                getExpenses: () => [],
                getDebts: () => [],
                getShiftSettlements: () => [],
                getCustomers: () => [],
                getDealers: () => [],
                getCustomerBalancesSummary: () => ({ totalAccountBalance: 0, totalCashbackBalance: 0, totalReferralBalance: 0 }),
                getSystemWalletSummary: () => ({ balance: 0 }),
                getFinancialTreasuries: () => [],
                getUnifiedTreasurySummaries: () => globalThis.__r1TreasuryCards || [],
                getDailyClosures: () => [],
                getMainVaultSummary: () => ({ balanceEGP: 0, balanceUSD: 0, avgUsdPurchaseRate: 50, lastUpdated: '2026-12-18T12:00:00Z' }),
                getExchangeRate: () => ({ rateUSD_EGP: 50, fixedCostPerOrderEGP: 5, monthlyBreakEvenTargetOrders: 1500, updatedAt: '', updatedBy: '' }),
                runLiveFinancialAudit: (opts) => globalThis.__r1AuditHandler(opts)
              }, {
                get(target, prop) {
                  if (prop in target) return target[prop];
                  return () => [];
                }
              });
            `
          }));
          b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'mock-auth', namespace: 'r1-auth' }));
          b.onLoad({ filter: /.*/, namespace: 'r1-auth' }, () => ({
            contents: 'export const useAuth = () => ({ user: globalThis.__r1User || { id: "admin1", fullName: "Admin", role: "admin" } });'
          }));
          b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'mock-notif', namespace: 'r1-notif' }));
          b.onLoad({ filter: /.*/, namespace: 'r1-notif' }, () => ({
            contents: 'export const useNotifications = () => ({ showToast: (...a) => globalThis.__r1Toasts.push(a) });'
          }));
          b.onResolve({ filter: /utils\/excelExport$/ }, () => ({ path: 'mock-xlsx', namespace: 'r1-xlsx' }));
          b.onLoad({ filter: /.*/, namespace: 'r1-xlsx' }, () => ({
            contents: 'export const exportToExcel = (rows, filename) => { globalThis.__r1ExcelExports.push({ rows, filename }); };'
          }));
          b.onResolve({ filter: /CustomerFinance(Vaults|Employees|Expenses|Debts|Withdrawals)Tab$/ }, (args) => ({
            path: args.path,
            namespace: 'r1-tab'
          }));
          b.onLoad({ filter: /.*/, namespace: 'r1-tab' }, () => ({
            contents: 'export const CustomerFinanceVaultsTab = () => null; export const CustomerFinanceEmployeesTab = () => null; export const CustomerFinanceExpensesTab = () => null; export const CustomerFinanceDebtsTab = () => null; export const CustomerFinanceWithdrawalsTab = () => null;'
          }));
        }
      }
    ]
  });

  const mod = new Module(path.resolve(ROOT, 'p2-r1-interactive.bundle.cjs'));
  mod.filename = path.resolve(ROOT, 'p2-r1-interactive.bundle.cjs');
  mod.paths = Module._nodeModulePaths(ROOT);
  mod._compile(build.outputFiles[0].text, mod.filename);

  const { React, createRoot, act, FinancialTreasuries, DeficitAuditTab, FinanceReports, CustomerFinanceModule, eventBus, SYSTEM_EVENTS } = mod.exports;

  globalThis.__r1User = { id: 'admin1', fullName: 'Admin', role: 'admin' };
  globalThis.__r1Tickets = [
    { id: 'tkt_dup_a', ticketNumber: 'DUP-100', department: 'customers', status: 'completed', customerName: 'أحمد الأول', requiredAmount: 100, receivedAmount: 100, netProfit: 10, createdAt: '2026-12-18T10:00:00Z' },
    { id: 'tkt_dup_b', ticketNumber: 'DUP-100', department: 'customers', status: 'completed', customerName: 'باسم الثاني', requiredAmount: 200, receivedAmount: 200, netProfit: 20, createdAt: '2026-12-18T11:00:00Z' }
  ];
  globalThis.__r1TreasuryCards = [];
  globalThis.__r1Toasts = [];
  globalThis.__r1ExcelExports = [];
  // Mimic buggy db side-effect publishing AUDIT_UPDATED inside runLiveFinancialAudit to ensure components don't loop even if publisher fires!
  globalThis.__r1AuditHandler = (opts) => {
    auditCallCount += 1;
    lastAuditArgs = opts || {};
    const rep = makeMixedReport(opts);
    eventBus.publish(SYSTEM_EVENTS.AUDIT_UPDATED, rep);
    return rep;
  };

  // Test 1: DeficitAuditTab mount -> VAULT_UPDATED -> Manual audit -> Out-of-scope AUDIT_UPDATED -> Matching AUDIT_UPDATED -> Period change -> Unmount
  const container = document.getElementById('interactive-root');
  const root = createRoot(container);

  await act(async () => {
    root.render(React.createElement(DeficitAuditTab));
  });
  assert.equal(auditCallCount, 1, 'DeficitAuditTab initial mount must invoke audit once');

  // Verify mixed-currency totals are shown separately (5.00 ج.م and $10.00, NEVER 15.00 ج.م)
  assert.ok(container.textContent.includes('5.00 ج.م'), 'Mixed total must display 5.00 EGP separately');
  assert.ok(container.textContent.includes('$10.00'), 'Mixed total must display $10.00 separately');
  assert.equal(container.textContent.includes('15.00 ج.م'), false, 'Mixed currencies must NEVER be summed as 15.00 EGP');

  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.VAULT_UPDATED, {});
  });
  assert.equal(auditCallCount, 2, 'One VAULT_UPDATED must trigger exactly 1 recomputation (no re-render loop!)');

  // Click manual audit button
  const manualBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('فحص يدوي الآن'));
  assert.ok(manualBtn, 'Manual audit button must exist');
  await act(async () => {
    manualBtn.click();
  });
  assert.equal(auditCallCount, 3, 'Manual click must trigger exactly 1 audit call');
  assert.equal(lastAuditArgs.trigger, 'manual');

  // Incoming AUDIT_UPDATED from another screen with different period (all-time) must NOT wipe period scope or re-call audit
  const periodBefore = lastAuditArgs.periodStart;
  const triggerBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('فترة التدقيق'));
  assert.ok(triggerBtn, 'DateRangeFilter trigger button must exist');
  const labelBefore = triggerBtn.textContent;

  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.AUDIT_UPDATED, makeMixedReport({ periodStart: undefined, periodEnd: undefined, trigger: 'open_finance' }));
  });
  assert.equal(auditCallCount, 3, 'External AUDIT_UPDATED must NEVER re-invoke runLiveFinancialAudit');
  assert.equal(triggerBtn.textContent, labelBefore, 'Active period selector label must remain intact');
  assert.equal(container.textContent.includes('من البداية'), false, 'Period label must NOT switch to all-time on out-of-scope AUDIT_UPDATED');

  // Matching-scope AUDIT_UPDATED updates banner/card cleanly WITHOUT re-invoking runLiveFinancialAudit
  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.AUDIT_UPDATED, {
      ...makeMixedReport({ periodStart: periodBefore, periodEnd: lastAuditArgs.periodEnd, trigger: 'save' }),
      documentedUsdRate: 51.5,
      documentedUsdRateSource: 'سعر إداري موثق',
      documentedUsdRateUpdatedAt: '2026-12-18T11:30:00Z',
      convertedDiscrepancyTotalEGP: 520
    });
  });
  assert.equal(auditCallCount, 3, 'Matching AUDIT_UPDATED must consume report directly without calling runLiveFinancialAudit');
  assert.ok(container.textContent.includes('520.00 ج.م') && container.textContent.includes('سعر إداري موثق'), 'Documented rate conversion and source must render when provided');

  // Change period via DateRangeFilter UI preset ("أمس")
  await act(async () => {
    triggerBtn.click();
  });
  const yesterdayBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.trim() === 'أمس');
  assert.ok(yesterdayBtn, 'Yesterday preset button must exist in opened popover');
  await act(async () => {
    yesterdayBtn.click();
  });
  assert.equal(auditCallCount, 4, 'Period change must trigger 1 recomputation');
  assert.notEqual(lastAuditArgs.periodStart, periodBefore, 'Period start must update on preset click');

  // Verify Excel export keeps per-currency rows separated (no mixed scalar 15)
  const exportBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('تصدير Excel'));
  assert.ok(exportBtn, 'Export Excel button must exist');
  await act(async () => {
    exportBtn.click();
  });
  assert.equal(globalThis.__r1ExcelExports.length, 1);
  const exportedRows = globalThis.__r1ExcelExports[0].rows;
  const overallRow = exportedRows[0];
  assert.equal(String(overallRow['الفارق']).includes('15'), false, 'Exported overall diff must NOT contain mixed scalar 15');
  assert.ok(exportedRows.some(r => r['القسم / العملة'] === 'إجمالي الفروق (EGP)' && String(r['الفارق']).includes('5')));
  assert.ok(exportedRows.some(r => r['القسم / العملة'] === 'إجمالي الفروق (USD)' && String(r['الفارق']).includes('10')));

  await act(async () => {
    root.unmount();
  });
  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.VAULT_UPDATED, {});
    eventBus.publish(SYSTEM_EVENTS.AUDIT_UPDATED, makeMixedReport());
  });
  assert.equal(auditCallCount, 4, 'After unmount, events must trigger 0 audit calls');

  // Test 2: CustomerFinanceModule interactive mount -> VAULT_UPDATED -> Manual audit -> Unmount
  auditCallCount = 0;
  const custRoot = createRoot(container);
  await act(async () => {
    custRoot.render(React.createElement(CustomerFinanceModule));
  });
  const countAfterMount = auditCallCount;
  assert.equal(countAfterMount, 1, 'CustomerFinanceModule mount must invoke audit once');

  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.VAULT_UPDATED, {});
  });
  assert.equal(auditCallCount, 2, 'CustomerFinanceModule VAULT_UPDATED must recompute once without infinite loop');

  const custManualBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('فحص يدوي الآن'));
  assert.ok(custManualBtn, 'CustomerFinanceModule manual audit button must exist');
  await act(async () => {
    custManualBtn.click();
  });
  assert.equal(auditCallCount, 3, 'CustomerFinanceModule manual audit click must run once without double invocation');

  globalThis.__r1AuditHandler = (opts) => {
    auditCallCount += 1;
    return { ...makeMixedReport(opts), status: 'unverifiable', discrepancyCount: 0 };
  };
  globalThis.__r1Toasts = [];
  await act(async () => { custManualBtn.click(); });
  assert.match(globalThis.__r1Toasts.at(-1)[2], /تعذر التحقق/);
  assert.match(globalThis.__r1Toasts.at(-1)[2], /0/);
  auditCallCount -= 1;

  await act(async () => {
    custRoot.unmount();
  });
  await act(async () => {
    eventBus.publish(SYSTEM_EVENTS.VAULT_UPDATED, {});
  });
  assert.equal(auditCallCount, 3, 'CustomerFinanceModule unmount must cleanly unsubscribe listeners');

  // Test 3: R4 Manual Entity Detail Opener in DeficitAuditTab & FinancialTreasuries (identical display ref -> unique ID + permission guard + missing entity)
  globalThis.__r1AuditHandler = (opts) => ({
    ...makeMixedReport(opts),
    findings: [
      { id: 'fd_a', code: 'x', severity: 'critical', category: 'ticket_accounting', currency: 'EGP', amount: -10, absAmount: 10, title: 'فرق تذكرة أولى', description: 'وصف', entityType: 'ticket', entityId: 'tkt_dup_a', referenceNumber: 'DUP-100' },
      { id: 'fd_b', code: 'x', severity: 'critical', category: 'ticket_accounting', currency: 'EGP', amount: -20, absAmount: 20, title: 'فرق تذكرة ثانية', description: 'وصف', entityType: 'ticket', entityId: 'tkt_dup_b', referenceNumber: 'DUP-100' },
      { id: 'fd_missing', code: 'x', severity: 'warning', category: 'ticket_accounting', currency: 'EGP', amount: -5, absAmount: 5, title: 'كيان محذوف', description: 'وصف', entityType: 'ticket', entityId: 'tkt_ghost_404', referenceNumber: 'DUP-100' }
    ]
  });
  const detailRoot = createRoot(container);
  await act(async () => {
    detailRoot.render(React.createElement(DeficitAuditTab));
  });
  const dupBtns = Array.from(container.querySelectorAll('button')).filter(b => b.textContent.includes('ID: tkt_dup_'));
  assert.equal(dupBtns.length, 2, 'DeficitAuditTab must render clickable internal-ID buttons for duplicate display refs');
  await act(async () => { dupBtns[1].click(); });
  assert.ok(document.body.textContent.includes('باسم الثاني') && document.body.textContent.includes('tkt_dup_b'), 'Clicking second duplicate ref MUST open exact second ticket tkt_dup_b');
  assert.equal(document.body.textContent.includes('أحمد الأول'), false);

  const missingBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('tkt_ghost_404'));
  await act(async () => { missingBtn.click(); });
  assert.ok(document.body.textContent.includes('التذكرة غير متاحة'), 'Missing entity must open clean unavailable notice');

  // Permission denial check for unprivileged role
  globalThis.__r1User = { id: 'cash1', fullName: 'Cashier', role: 'cashier' };
  await act(async () => { detailRoot.render(React.createElement(DeficitAuditTab)); });
  const cashierBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('tkt_dup_a'));
  await act(async () => { cashierBtn.click(); });
  assert.ok(document.body.textContent.includes('صلاحية غير كافية'), 'Unprivileged cashier role must be blocked from inspecting entity details');
  globalThis.__r1User = { id: 'admin1', fullName: 'Admin', role: 'admin' };
  await act(async () => { detailRoot.unmount(); });

  // FinancialTreasuries clickable contributingTicket button by exact ticketId
  globalThis.__r1TreasuryCards = [
    {
      kind: 'cashback',
      treasuryId: 'treasury_cashback',
      linkedSystemWalletId: 'w_cashback',
      name: 'خزنة الكاش باك',
      isLiabilityTreasury: true,
      isProfitsTreasury: false,
      isOperatingExpensesTreasury: false,
      availableForPayout: 10,
      funded: 20,
      reserved: 10,
      pendingNewAccruals: 0,
      customerLiabilities: 10,
      customerShortages: 0,
      legacyAllocatedAmount: 0,
      unexplainedDiff: 0,
      contributingTickets: [
        { ticketId: 'tkt_dup_a', ticketNumber: 'DUP-100', customerName: 'أحمد الأول', reservedAmount: 5, accrualAmount: 0, createdAt: '2026-12-18T10:00:00Z' },
        { ticketId: 'tkt_dup_b', ticketNumber: 'DUP-100', customerName: 'باسم الثاني', reservedAmount: 5, accrualAmount: 0, createdAt: '2026-12-18T11:00:00Z' }
      ],
      recentMovements: []
    }
  ];
  const trRoot = createRoot(container);
  await act(async () => {
    trRoot.render(React.createElement(FinancialTreasuries, { revision: 0, onChanged: () => {} }));
  });
  const cardBtn = Array.from(document.body.querySelectorAll('[data-treasury-card="cashback"] button')).find(b => b.textContent.includes('تفاصيل'));
  if (cardBtn) {
    await act(async () => { cardBtn.click(); });
  } else {
    const cardEl = document.body.querySelector('[data-treasury-card="cashback"]');
    await act(async () => { cardEl.click(); });
  }
  const ctBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent.includes('ID: tkt_dup_b'));
  assert.ok(ctBtn, 'FinancialTreasuries contributingTickets must render clickable internal-ID button');
  await act(async () => { ctBtn.click(); });
  assert.ok(document.body.textContent.includes('باسم الثاني'), 'Clicking FinancialTreasuries ticket ref opens exact tkt_dup_b');
  await act(async () => { trRoot.unmount(); });

  // FinanceReports Excel export unit check (USD filter exports under 'القيمة (USD ($))', NEVER 'ج.م')
  globalThis.__r1ExcelExports = [];
  const repRoot = createRoot(container);
  await act(async () => {
    repRoot.render(React.createElement(FinanceReports, {
      metrics: {
        totalRevenue: 10,
        totalCashCollected: 10,
        totalCosts: 0,
        grossProfit: 0,
        netProfit: 0,
        netCashFlow: 10,
        displayCurrency: 'USD',
        cashFlowByCurrency: { EGP: { inflow: 0, outflow: 0, net: 0 }, USD: { inflow: 10, outflow: 0, net: 10 } },
        vaultBalance: 0,
        totalDebtsReceivable: 0,
        totalDebtsPayable: 0,
        totalCashbackPaid: 0,
        totalReferralCommissionPaid: 0,
        monthlyExpenses: 0
      },
      filter: { datePreset: 'all', department: 'treasury', currency: 'USD', transactionType: 'all' }
    }));
  });
  const expIncBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent.includes('تصدير') || b.textContent.includes('Excel'));
  assert.ok(expIncBtn, 'FinanceReports export button must exist');
  await act(async () => { expIncBtn.click(); });
  assert.equal(globalThis.__r1ExcelExports.length, 1);
  const firstExportRow = globalThis.__r1ExcelExports[0].rows[0];
  assert.ok('القيمة (USD ($))' in firstExportRow, 'USD treasury Excel export must label value column USD ($)');
  assert.equal('القيمة (ج.م)' in firstExportRow, false, 'USD treasury Excel export must NEVER mislabel USD column as EGP');
  await act(async () => { repRoot.unmount(); });

  dom.window.close();
}

(async () => {
  runStaticChecks();
  await runDomRenderChecks();
  await runInteractiveR1RegressionChecks();
  console.log('PASS: Phase 2 static, UI render & R1 interactive invariants verified');
  process.exit(0);
})();
