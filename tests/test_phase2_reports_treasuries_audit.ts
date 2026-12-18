import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';
import { calculateTicketFinancials } from '../src/services/financial/financialEngine';
import { treasuryWallet } from '../src/services/shiftDistribution';
import { runIndependentFinancialAudit } from '../src/services/financial/financialAuditEngine';
import { formatCurrency, formatNativeCurrency, getDocumentedExchangeRate } from '../src/utils/formatters';
import { createRequire } from 'node:module';
const nodeReq = createRequire(path.resolve(process.cwd(), 'package.json'));
const XLSXReal = nodeReq('xlsx');
import { getCairoPresetDateRange, getCairoTodayKey, isIsoInCairoRange, toCairoDateKey } from '../src/utils/cairoTime';
import * as cairoTimeUtils from '../src/utils/cairoTime';

const WORK_DIR = path.resolve(process.cwd());
const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const cache = new Map<string, any>();
const legacy = new Map<string, string>();
const canonical = (k: string) => (k.startsWith('nzm_jkr_') ? k : `nzm_jkr_${k}`);

(globalThis as any).__auditStorage = {
  getItem: (k: string, d: any) => (cache.has(canonical(k)) ? structuredClone(cache.get(canonical(k))) : d),
  setItem: (k: string, v: any) => {
    cache.set(canonical(k), structuredClone(v));
    return true;
  },
  removeItem: (k: string) => cache.delete(canonical(k)),
  hydrateFromSupabase: async () => {},
  waitForHydration: async () => {},
  isStorageHydrated: () => true,
  clearLegacyLocalStorage: () => {},
  syncFailure: null,
  flush: async () => {},
  runAtomicLocalBatch: <T>(fn: () => T): T => {
    const snap = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
    try {
      return fn();
    } catch (err) {
      cache.clear();
      for (const [k, v] of snap.entries()) cache.set(k, v);
      throw err;
    }
  }
};
(globalThis as any).localStorage = {
  getItem: (k: string) => legacy.get(k) ?? null,
  setItem: (k: string, v: string) => legacy.set(k, String(v)),
  removeItem: (k: string) => legacy.delete(k),
  clear: () => legacy.clear(),
  key: (i: number) => Array.from(legacy.keys())[i] ?? null,
  get length() {
    return legacy.size;
  }
};
(globalThis as any).CustomEvent = class {
  type: string;
  detail: any;
  constructor(type: string, o?: any) {
    this.type = type;
    this.detail = o?.detail;
  }
};
(globalThis as any).Event = class {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
};
(globalThis as any).window = {
  localStorage: (globalThis as any).localStorage,
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {}
};
(globalThis as any).fetch = () => {
  throw new Error('NETWORK_DISABLED_FOR_AUDIT');
};

(globalThis as any).__auditRealXlsx = XLSXReal;

const rawDb = fs.readFileSync(path.join(WORK_DIR, 'src/database/db.ts'), 'utf8');
const buildResult = await esbuild.build({
  stdin: {
    contents:
      "export {db,auditKeys} from './src/database/db';export {initialSettings} from './src/database/seedData';export {initialExchangeRate,initialCustomerModuleSettings} from './src/database/seedTopUp';export {ReportEngine} from './src/services/reporting/reportEngine';export {resolveAuditEntityDetails} from './src/services/financial/auditEntityDetails';",
    resolveDir: WORK_DIR
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent',
  plugins: [
    {
      name: 'offline-transport',
      setup(b) {
        b.onResolve({ filter: /^xlsx$/ }, () => ({ path: 'xlsx-proxy', namespace: 'xlsx-mock' }));
        b.onLoad({ filter: /.*/, namespace: 'xlsx-mock' }, () => ({
          contents:
            'const real = globalThis.__auditRealXlsx; export const utils = real.utils; export const writeFile = (wb, name) => { if (globalThis.__auditOnXlsxWrite) globalThis.__auditOnXlsxWrite(wb, name); else return real.writeFile(wb, name); }; export default { utils, writeFile };'
        }));
        b.onResolve({ filter: /supabaseStorage$/ }, () => ({ path: 'storage', namespace: 'audit' }));
        b.onLoad({ filter: /.*/, namespace: 'audit' }, () => ({
          contents: 'export const supabaseStorage = globalThis.__auditStorage; export const KEY_TO_TABLE_MAP = {};'
        }));
        b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'no-network' }));
        b.onLoad({ filter: /.*/, namespace: 'no-network' }, () => ({
          contents:
            'export const supabase = new Proxy({}, { get() { throw new Error("NETWORK_DISABLED_FOR_AUDIT"); } });'
        }));
        b.onLoad({ filter: /database\/db\.ts$/ }, () => ({
          contents: rawDb.replace('db.initialize();', '') + '\nexport {STORAGE_KEYS as auditKeys};',
          loader: 'ts'
        }));
      }
    }
  ]
});

const mod = new Module(path.resolve(WORK_DIR, 'phase2-audit.bundle.cjs'));
mod.filename = path.resolve(WORK_DIR, 'phase2-audit.bundle.cjs');
mod.paths = (Module as any)._nodeModulePaths(WORK_DIR);
(mod as any)._compile(buildResult.outputFiles[0].text, mod.filename);

const { db, auditKeys: K, initialSettings, initialExchangeRate, initialCustomerModuleSettings, ReportEngine, resolveAuditEntityDetails } = mod.exports;

const ownerActor = { id: 'owner_1', name: 'Owner Test', fullName: 'Owner Test', role: 'admin' };
const put = (name: string, v: any) => cache.set(K[name], structuredClone(v));
const getRaw = (name: string) => structuredClone(cache.get(K[name]) || []);

function resetState() {
  cache.clear();
  legacy.clear();
  for (const k of Object.values(K) as string[]) cache.set(k, []);
  put('SETTINGS', { ...initialSettings, vaultInitialBalance: 0 });
  put('EXCHANGE_RATE', initialExchangeRate);
  put('CUSTOMER_MODULE_SETTINGS', initialCustomerModuleSettings);
  put('MERCHANT_INVOICES', []);
  put('GAMES_TREE', []);
  put('FIRST_SHIPPING_GAMES_TREE', []);
  put('STORE_WALLETS', [
    {
      id: 'op_main',
      name: 'استقبال اختباري',
      type: 'operating',
      currency: 'EGP',
      balance: 0,
      allowWithdrawal: true,
      controlledBy: 'owner',
      numbers: [
        {
          id: 'line_main',
          phoneNumber: '01000000099',
          currentBalance: 0,
          isPrimary: true,
          status: 'active',
          dailyLimit: 500000,
          monthlyLimit: 2000000,
          dailyReceived: 0,
          monthlyReceived: 0,
          totalReceived: 0,
          totalSent: 0
        }
      ],
      createdAt: '2026-12-10T08:00:00Z'
    },
    treasuryWallet('profits'),
    treasuryWallet('cashback'),
    treasuryWallet('referrals'),
    treasuryWallet('trust'),
    treasuryWallet('operating_expenses')
  ]);
}

function seedCustomer(id: string, extra: Record<string, any> = {}) {
  const c = {
    id,
    code: id.toUpperCase(),
    name: `Customer ${id}`,
    phone: '+2010' + String(Math.floor(10000000 + Math.random() * 89999999)),
    profileType: 'regular',
    status: 'active',
    cashbackRate: 1,
    referralCode: `${id.toUpperCase()}_REF`,
    cashbackBalance: 0,
    totalCashbackEarned: 0,
    referralWalletBalance: 0,
    totalReferralCommissionEarned: 0,
    accountBalance: 0,
    balance: 0,
    totalSpent: 0,
    totalOrders: 0,
    createdAt: '2026-12-10T08:00:00Z',
    ...extra
  };
  const all = getRaw('CUSTOMERS');
  all.push(c);
  put('CUSTOMERS', all);
  return c;
}

test('P2-01 & P2-02 & P2-03: Zero cash preserved, no 18%/15%/25% guesses, commercial discounts only, no double deduction, losses stay negative', () => {
  resetState();
  const c1 = seedCustomer('c1');

  // 1) Completed credit-only sale: sale=12, received=0, cost=9, operating=0, profit=3
  // 2) Losing sale: sale=50, received=50, cost=55, operating=5 -> netProfit=-10
  // 3) Incomplete ticket (no costPrice/totalCostAmount, no netProfit) -> MUST NOT fabricate 18% or rev-profit
  // 4) Coupon commercial discount = 8 (must appear in totalDiscounts, whereas cashbackUsed=12 must NOT)
  put('TICKETS', [
    {
      id: 't_zero_cash',
      ticketNumber: 'T-ZERO-1',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 20,
      couponDiscountAmount: 8,
      requiredAmount: 0,
      receivedAmount: 0,
      cashbackUsed: 12,
      referralBalanceUsed: 0,
      accountBalanceUsed: 0,
      totalCostAmount: 9,
      costPrice: 9,
      netProfit: 3,
      totalProfitMargin: 3,
      fixedCostAmount: 0,
      cashbackEarned: 0,
      referralCommissionEarned: 0,
      createdAt: '2026-12-18T10:00:00Z'
    },
    {
      id: 't_loss',
      ticketNumber: 'T-LOSS-2',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 50,
      couponDiscountAmount: 0,
      requiredAmount: 50,
      receivedAmount: 50,
      cashbackUsed: 0,
      referralBalanceUsed: 0,
      accountBalanceUsed: 0,
      totalCostAmount: 55,
      costPrice: 55,
      netProfit: -10,
      totalProfitMargin: -10,
      fixedCostAmount: 5,
      cashbackEarned: 1,
      referralCommissionEarned: 2,
      createdAt: '2026-12-18T11:00:00Z'
    },
    {
      id: 't_incomplete',
      ticketNumber: 'T-INC-3',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 100,
      couponDiscountAmount: 0,
      requiredAmount: 100,
      receivedAmount: 100,
      createdAt: '2026-12-18T12:00:00Z'
    }
  ]);

  // Dealer wholesale sale invoice without explicit cost/profit -> incomplete, zero 15% guess
  put('MERCHANT_INVOICES', [
    {
      id: 'inv_1',
      invoiceNumber: 'INV-1',
      merchantId: 'm1',
      merchantName: 'Merchant 1',
      type: 'sale',
      issueDate: '2026-12-18',
      dueDate: '2026-12-19',
      items: [],
      subtotal: 200,
      discountAmount: 10,
      taxAmount: 0,
      totalAmount: 190,
      paidAmount: 0,
      remainingAmount: 190,
      status: 'unpaid',
      paymentMethod: 'cash',
      createdBy: 'Admin',
      isArchived: false,
      createdAt: '2026-12-18T12:30:00Z',
      updatedAt: '2026-12-18T12:30:00Z'
    }
  ]);

  const m = db.getFinanceMetrics();
  // Sales separated from cash collection & explicit zero preserved:
  // Customer sale = (20-8) + 50 + 100 = 162; cash collected = 0 + 50 + 100 = 150
  assert.equal(m.customerRevenue, 162);
  assert.equal(m.customerCashCollected, 150);
  // Incomplete records NOT estimated at 18% or 15%
  assert.equal(m.hasIncompleteData, true);
  assert.equal(m.missingCostCount, 2); // t_incomplete + inv_1
  assert.equal(m.missingProfitCount, 2);
  assert.equal(m.customerCost, 64); // 9 + 55 only
  assert.equal(m.customerProfit, -7); // 3 + (-10) ONLY (no Math.round(100*0.18)=18 added!)
  assert.equal(m.dealerRevenue, 190);
  assert.equal(m.dealerProfit, 0); // NO 15% estimate!
  assert.equal(m.grossProfit, -7);
  // NO double deduction of cashbackEarned (1) or referralCommissionEarned (2) or fixedCostAmount (5)!
  assert.equal(m.netProfit, -7);
  // Commercial discounts ONLY (coupon 8 + invoice discount 10 = 18), NOT cashbackUsed (12)!
  assert.equal(m.totalDiscounts, 18);
  assert.equal(m.customerBalanceRedemptions, 12);

  // Unified transactions also preserve explicit 0 cash & mark incomplete without guessing
  const unified = db.getUnifiedTransactions();
  const uZero = unified.find((u: any) => u.referenceNumber === 'T-ZERO-1');
  const uInc = unified.find((u: any) => u.referenceNumber === 'T-INC-3');
  const uInv = unified.find((u: any) => u.referenceNumber === 'INV-1');
  assert.equal(uZero.amount, 12);
  assert.equal(uZero.cashCollected, 0);
  assert.equal(uInc.isMetricIncomplete, true);
  assert.equal(uInc.costAmount, undefined);
  assert.equal(uInc.netProfit, undefined);
  assert.equal(uInv.isMetricIncomplete, true);
  assert.equal(uInv.costAmount, undefined);
  assert.equal(uInv.netProfit, undefined);

  // Cash-flow-only department filters must NEVER report cash flow as profit
  const walletMetrics = db.getFinanceMetrics({ department: 'wallets' });
  assert.equal(walletMetrics.grossProfit, 0);
  assert.equal(walletMetrics.netProfit, 0);
  const treasuryMetrics = db.getFinanceMetrics({ department: 'treasury' });
  assert.equal(treasuryMetrics.grossProfit, 0);
  assert.equal(treasuryMetrics.netProfit, 0);
});

test('P2-04: Referrals scoped by period/department (never lifetime leaks) & Africa/Cairo midnight boundary', () => {
  resetState();
  // Seed lifetime referrals table (should NEVER leak into filtered periods or dealers dept)
  put('REFERRALS', [
    {
      id: 'ref_legacy',
      referrerCustomerId: 'c1',
      referredCustomerName: 'X',
      referredCustomerPhone: '010',
      totalCommissionFromReferral: 9999,
      status: 'active',
      createdAt: '2025-01-01T10:00:00Z'
    }
  ]);
  put('TICKETS', [
    {
      id: 't_dec17_cairo',
      ticketNumber: 'T-CAIRO-1',
      customerId: 'c1',
      customerName: 'C1',
      customerPhone: '+201000000001',
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 100,
      requiredAmount: 100,
      receivedAmount: 100,
      totalCostAmount: 70,
      netProfit: 20,
      referralCommissionEarned: 7,
      // 2026-12-17T22:30:00Z is 2026-12-18 00:30 in Africa/Cairo (UTC+2 in Dec)
      createdAt: '2026-12-17T22:30:00Z'
    },
    {
      id: 't_older',
      ticketNumber: 'T-OLD-2',
      customerId: 'c1',
      customerName: 'C1',
      customerPhone: '+201000000001',
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 100,
      requiredAmount: 100,
      receivedAmount: 100,
      totalCostAmount: 70,
      netProfit: 20,
      referralCommissionEarned: 11,
      createdAt: '2026-12-15T10:00:00Z'
    }
  ]);

  assert.equal(toCairoDateKey('2026-12-17T22:30:00Z'), '2026-12-18');
  assert.equal(isIsoInCairoRange('2026-12-17T22:30:00Z', '2026-12-18', '2026-12-18'), true);
  assert.equal(isIsoInCairoRange('2026-12-17T22:30:00Z', '2026-12-17', '2026-12-17'), false);

  const dec18 = db.getFinanceMetrics({
    department: 'customers',
    datePreset: 'custom',
    customStartDate: '2026-12-18',
    customEndDate: '2026-12-18'
  });
  assert.equal(dec18.totalOperationsCount, 1);
  assert.equal(dec18.totalReferralCommissionPaid, 7); // NOT 9999, NOT 7+11

  const dealersOnly = db.getFinanceMetrics({ department: 'dealers' });
  assert.equal(dealersOnly.totalReferralCommissionPaid, 0);

  // Formatters preserve visible minus sign for EGP and USD
  assert.equal(formatNativeCurrency(-15.5, 'EGP'), '-15.50 ج.م');
  assert.equal(formatNativeCurrency(-12.25, 'USD'), '-$12.25');
  assert.equal(formatCurrency(-100, 'USD'), '-$2.00');
  legacy.clear();
  assert.equal(getDocumentedExchangeRate(), null); // Never silently returns hardcoded 50
});

test('P2-05: Unified Treasury Card Reference Example (23.58 funded / 5.82 reserved / 17.76 available / 0.53 pending / 18.29 liabilities -> post-close 18.29 / 0)', () => {
  resetState();
  const c1 = seedCustomer('c1', { cashbackBalance: 18.29, totalCashbackEarned: 23.58 });
  // Customer ledger opening balance = 23.58
  db.addUnifiedWalletTransaction({
    customerId: c1.id,
    walletType: 'cashback',
    type: 'earned',
    operationName: 'رصد افتتاحي',
    amount: 23.58,
    balanceAfter: 23.58,
    createdAt: '2026-12-18T08:00:00Z'
  });
  // Fund treasury_cashback with 23.58 cleanly via opening deposit
  db.depositStoreWalletFunds('treasury_cashback', 23.58, 'تمويل افتتاحي لخزنة الكاش باك', 'OPEN-CB-1', ownerActor, '', 'opening_balance');

  // Sale of 53: cost=40, fixed=6, cashbackEarned=0.53, cashbackUsed=5.82 -> requiredCash=47.18, netProfit=0.47? wait in PLAN reference example profit=2.53 when op=6, or op=0:
  const tktId = 't_ref_53';
  const calc = calculateTicketFinancials({
    grossSellingPriceEGP: 53,
    cashbackUsed: 5.82,
    receivedCashEGP: 47.18,
    actualFIFOCostEGP: 40,
    operatingExpensesEGP: 6,
    cashbackEarnedEGP: 0.53
  });
  assert.equal(calc.netProfitEGP, 6.47); // 53 - 40 - 6 - 0.53 = 6.47
  db.saveTicket({
    id: tktId,
    ticketNumber: 'JKR-REF-53',
    customerId: c1.id,
    customerName: c1.name,
    customerPhone: c1.phone,
    department: 'customers',
    status: 'new',
    totalProductsAmount: 53,
    requiredAmount: calc.requiredCashEGP,
    receivedAmount: 47.18,
    cashbackUsed: 5.82,
    totalCostAmount: 40,
    costPrice: 40,
    fixedCostAmount: 6,
    cashbackEarned: 0.53,
    netProfit: calc.netProfitEGP,
    totalProfitMargin: calc.netProfitEGP,
    paymentWalletId: 'op_main',
    paymentWallet: 'استقبال اختباري',
    paymentWalletNumberId: 'line_main',
    stockDeducted: true,
    createdAt: '2026-12-18T10:00:00Z'
  } as any);
  db.recordWalletReceivingPayment('op_main', 'line_main', 47.18, 'JKR-REF-53', c1.name, ownerActor, tktId);

  // Customer redeems 5.82 then completeTopUpTicket awards 0.53 => final balance 23.58 - 5.82 + 0.53 = 18.29
  db.addUnifiedWalletTransaction({
    customerId: c1.id,
    walletType: 'cashback',
    type: 'redeemed',
    operationName: 'استخدام كاش باك للتذكرة #JKR-REF-53',
    amount: 5.82,
    balanceAfter: 17.76,
    orderNumber: 'JKR-REF-53',
    ticketId: tktId
  });
  const doneRes = db.completeTopUpTicket(tktId, ownerActor.name);
  assert.equal(doneRes.success, true);

  const beforeCards = db.getUnifiedTreasurySummaries();
  const cbBefore = beforeCards.find((x: any) => x.kind === 'cashback');
  assert.equal(cbBefore.availableForPayout, 17.76);
  assert.equal(cbBefore.funded, 23.58);
  assert.equal(cbBefore.reserved, 5.82);
  assert.equal(cbBefore.pendingNewAccruals, 0.53);
  assert.equal(cbBefore.customerLiabilities, 18.29);
  assert.equal(cbBefore.unexplainedDiff, 0);
  assert.equal(cbBefore.contributingTickets.length, 1);
  assert.equal(cbBefore.contributingTickets[0].ticketNumber, 'JKR-REF-53');

  // Close distributed shift -> treasury_cashback becomes 18.29, reserved = 0
  const plan = db.getShiftDistributionPlan([tktId]);
  const closeRes = db.closeDistributedShift(
    { id: 'shf_ref_53', ticketIds: [tktId], expectedPlan: plan.signature },
    ownerActor
  );
  assert.equal(closeRes.success, true);

  const afterCards = db.getUnifiedTreasurySummaries();
  const cbAfter = afterCards.find((x: any) => x.kind === 'cashback');
  assert.equal(cbAfter.funded, 18.29);
  assert.equal(cbAfter.reserved, 0);
  assert.equal(cbAfter.availableForPayout, 18.29);
  assert.equal(cbAfter.pendingNewAccruals, 0);
  assert.equal(cbAfter.customerLiabilities, 18.29);
  assert.equal(cbAfter.unexplainedDiff, 0);

  // Live audit checks all transfers & liabilities: before physical cash count is entered, status is 'unverifiable' (0 discrepancies),
  // and becomes 'matched' once physical cash in Main Vault is documented.
  const preCountAudit = db.runLiveFinancialAudit({ trigger: 'post_shift_close' });
  assert.equal(preCountAudit.discrepancyCount, 0);
  assert.equal(preCountAudit.status, 'unverifiable');

  db.saveDailyClosure({
    id: 'cl_p2_05',
    date: getCairoTodayKey(),
    closedAt: new Date(Date.now() + 1000).toISOString(),
    closedBy: ownerActor.name,
    openingBalanceEGP: 0,
    closingBalanceEGP: 40,
    countedCashEGP: 40,
    closingSource: 'counted_physical',
    totalIncomeEGP: 40,
    totalExpensesEGP: 0,
    netEGP: 40,
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 0,
    totalTransactionsCount: 1
  });
  const cleanAudit = db.runLiveFinancialAudit({ trigger: 'post_shift_close' });
  assert.equal(cleanAudit.status, 'matched');
  assert.equal(cleanAudit.discrepancyCount, 0);
  assert.equal(cleanAudit.totalAbsoluteDiscrepancy, 0);
});

test('P2-06: Transferring 172.47 profit between treasuries conserves realizedProfit and leaves 0 discrepancies', () => {
  resetState();
  const c1 = seedCustomer('c1');
  const tkt = {
    id: 't_prof_300',
    ticketNumber: 'JKR-PROF-1',
    customerId: c1.id,
    customerName: c1.name,
    customerPhone: c1.phone,
    department: 'customers',
    status: 'completed',
    totalProductsAmount: 400,
    requiredAmount: 400,
    receivedAmount: 400,
    totalCostAmount: 100,
    costPrice: 100,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    netProfit: 300,
    totalProfitMargin: 300,
    paymentWalletId: 'op_main',
    paymentWallet: 'استقبال اختباري',
    paymentWalletNumberId: 'line_main',
    createdAt: '2026-12-18T10:00:00Z'
  };
  db.saveTicket(tkt as any);
  db.recordWalletReceivingPayment('op_main', 'line_main', 400, 'JKR-PROF-1', c1.name, ownerActor, tkt.id);
  const plan = db.getShiftDistributionPlan([tkt.id]);
  const closed = db.closeDistributedShift({ id: 'shf_prof_1', ticketIds: [tkt.id], expectedPlan: plan.signature }, ownerActor);
  assert.equal(closed.success, true);

  const before = db.getUnifiedTreasurySummaries().find((c: any) => c.kind === 'profits');
  assert.equal(before.realizedProfit, 300);
  assert.equal(before.withdrawnProfit, 0);
  assert.equal(before.availableForPayout, 300);
  assert.equal(before.unexplainedDiff, 0);

  // Transfer 172.47 to Main Vault
  const xfer = db.transferTreasuryFunds('treasury_profits', 172.47, 'TRF-172-47', ownerActor, 'نقل جزء من الأرباح للرئيسية');
  assert.equal(xfer.success, true);

  const after = db.getUnifiedTreasurySummaries().find((c: any) => c.kind === 'profits');
  assert.equal(after.realizedProfit, 300); // UNCHANGED!
  assert.equal(after.withdrawnProfit, 172.47);
  assert.equal(after.funded, money(300 - 172.47));
  assert.equal(after.availableForPayout, money(300 - 172.47));
  assert.equal(after.unexplainedDiff, 0);

  // Main Vault + Treasury Profits still conserve total EGP and audit stays matched once physical count matches
  assert.equal(db.getVaultBalance(), money(100 + 172.47));
  const preCountAudit = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(preCountAudit.discrepancyCount, 0);
  assert.equal(preCountAudit.status, 'unverifiable');

  db.saveDailyClosure({
    id: 'cl_p2_06',
    date: getCairoTodayKey(),
    closedAt: new Date(Date.now() + 1000).toISOString(),
    closedBy: ownerActor.name,
    openingBalanceEGP: 0,
    closingBalanceEGP: money(100 + 172.47),
    countedCashEGP: money(100 + 172.47),
    closingSource: 'counted_physical',
    totalIncomeEGP: money(100 + 172.47),
    totalExpensesEGP: 0,
    netEGP: money(100 + 172.47),
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 0,
    totalTransactionsCount: 2
  });
  const audit = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(audit.status, 'matched');
  assert.equal(audit.discrepancyCount, 0);
});

test('P2-07 & P2-08: Detects synthetic 5, 10, 15, 20 EGP + 0.05 EGP discrepancies inside >1000 EGP profit shift & two opposite-sign errors (+15 / -15 = 0 net, |30| abs)', () => {
  resetState();
  const c1 = seedCustomer('c1');

  // Create 10 tickets of 120 EGP profit each (total profit = 1200 EGP > 1000 EGP),
  // injecting synthetic errors of 5, 10, 15, 20 EGP (two opposite-sign errors on tkt 6 & 7: +15 and -15!)
  const tickets: any[] = [];
  const storeTxs: any[] = [];
  let walletBal = 0;

  for (let i = 1; i <= 10; i++) {
    const id = `t_hi_${i}`;
    const num = `JKR-HI-${i}`;
    const sale = 200;
    const cost = 80;
    let recordedProfit = 120; // true = 200 - 80 = 120
    if (i === 1) recordedProfit = 125; // +5 synthetic discrepancy
    if (i === 2) recordedProfit = 110; // -10 synthetic discrepancy
    if (i === 3) recordedProfit = 140; // +20 synthetic discrepancy
    if (i === 6) recordedProfit = 135; // +15 synthetic discrepancy
    if (i === 7) recordedProfit = 105; // -15 synthetic discrepancy (with i=6 net sum is 0!)
    if (i === 8) recordedProfit = 120.05; // +0.05 piaster test (NO 1-EGP tolerance!)

    tickets.push({
      id,
      ticketNumber: num,
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: sale,
      requiredAmount: sale,
      receivedAmount: sale,
      totalCostAmount: cost,
      costPrice: cost,
      fixedCostAmount: 0,
      cashbackEarned: 0,
      referralCommissionEarned: 0,
      netProfit: recordedProfit,
      totalProfitMargin: recordedProfit,
      paymentWalletId: 'op_main',
      paymentWallet: 'استقبال اختباري',
      paymentWalletNumberId: 'line_main',
      createdAt: `2026-12-18T10:0${i - 1}:00Z`
    });
    const before = walletBal;
    walletBal = money(walletBal + sale);
    storeTxs.push({
      id: `st_${i}`,
      walletId: 'op_main',
      walletName: 'استقبال اختباري',
      type: 'deposit',
      amount: sale,
      currency: 'EGP',
      balanceBefore: before,
      balanceAfter: walletBal,
      sourceType: 'ticket',
      sourceTicketId: id,
      sourceTicketNumber: num,
      referenceNumber: num,
      createdAt: `2026-12-18T10:0${i - 1}:00Z`,
      description: `تحصيل ${num}`
    });
  }

  // Update operating wallet with matching physical cash 2000 EGP
  const wallets = getRaw('STORE_WALLETS');
  const op = wallets.find((w: any) => w.id === 'op_main');
  op.balance = walletBal;
  op.numbers[0].currentBalance = walletBal;
  put('STORE_WALLETS', wallets);
  put('TICKETS', tickets);
  put('STORE_WALLET_TRANSACTIONS', storeTxs);

  const report = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(report.status, 'discrepancy');

  const absSet = new Set(report.findings.map((f: any) => f.absAmount));
  assert.ok(absSet.has(5), 'Must detect 5 EGP discrepancy inside >1000 profit shift');
  assert.ok(absSet.has(10), 'Must detect 10 EGP discrepancy inside >1000 profit shift');
  assert.ok(absSet.has(15), 'Must detect +/-15 EGP discrepancies even when net sum is 0');
  assert.ok(absSet.has(20), 'Must detect 20 EGP discrepancy inside >1000 profit shift');
  assert.ok(absSet.has(0.05), 'Must detect 0.05 EGP (5 piasters) — ZERO 1-EGP tolerance');

  // Specifically verify both +15 and -15 findings exist individually and sum to |30|!
  const fifteenFindings = report.findings.filter((f: any) => f.absAmount === 15);
  assert.equal(fifteenFindings.length, 2);
  assert.equal(
    money(fifteenFindings.reduce((s: number, f: any) => s + f.amount, 0)),
    0
  );
  assert.equal(
    money(fifteenFindings.reduce((s: number, f: any) => s + f.absAmount, 0)),
    30
  );
  assert.equal(report.totalAbsoluteDiscrepancy, money(5 + 10 + 20 + 15 + 15 + 0.05));
});

test('P2-09 & P2-10 & P2-11: Independent Opening 600 + Net Flow 400 vs Actual Closing 900 => 100 Deficit; Unverifiable without reference; Per-currency USD isolation without hardcoded 50; Save trigger updates report', () => {
  resetState();

  // Case A: Explicit independent opening 600 + approved net flow 400 = expected 1000, actual closing 900 => deficit 100
  const periodDeficitReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      documentedOpeningByCurrency: { EGP: 600 },
      approvedNetFlowByCurrency: { EGP: 400 },
      documentedActualClosingByCurrency: { EGP: 900 }
    }
  );
  assert.equal(periodDeficitReport.status, 'discrepancy');
  const egpPeriod = periodDeficitReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  assert.equal(egpPeriod.openingBalance, 600);
  assert.equal(egpPeriod.approvedNetFlow, 400);
  assert.equal(egpPeriod.expectedClosing, 1000);
  assert.equal(egpPeriod.actualClosing, 900);
  assert.equal(egpPeriod.difference, -100);
  assert.equal(egpPeriod.deficitAmount, 100);

  // Case B: Mid-history bounded period with earlier transactions and NO independent opening snapshot => unverifiable ("تعذر التحقق")
  const unverifiableReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [
        {
          id: 's_prev',
          type: 'cash_in',
          amount: 500,
          balanceAfter: 500,
          category: 'capital',
          description: 'prior day deposit',
          performedBy: 'Admin',
          createdAt: '2026-12-17T10:00:00Z'
        }
      ],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    {
      trigger: 'open_finance',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      now: new Date('2026-12-18T15:00:00Z')
    }
  );
  assert.equal(unverifiableReport.status, 'unverifiable');
  const egpUnv = unverifiableReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  assert.equal(egpUnv.openingBalance, null);
  assert.equal(egpUnv.status, 'unverifiable');
  assert.ok(egpUnv.reason && egpUnv.reason.includes('تعذر التحقق'));

  // Case C: Per-currency USD independence — EGP matched (0 diff), USD has -10 USD deficit; NO hardcoded 50 conversion
  const perCurrencyReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [
        {
          id: 'w_usd',
          name: 'USD Treasury',
          type: 'usdt',
          currency: 'USD',
          balance: 90,
          controlledBy: 'owner',
          allowWithdrawal: true,
          createdAt: '2026-12-18T08:00:00Z',
          updatedAt: '2026-12-18T08:00:00Z'
        }
      ],
      dealerWallets: [],
      storeWalletTransactions: [
        {
          id: 'usd_dep_1',
          walletId: 'w_usd',
          walletName: 'USD Treasury',
          type: 'deposit',
          amount: 100,
          currency: 'USD',
          balanceBefore: 0,
          balanceAfter: 100,
          description: 'USD opening',
          createdAt: '2026-12-18T08:00:00Z'
        }
      ],
      dealerWalletTransactions: [],
      safeTransactions: [],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    { trigger: 'manual' }
  );
  assert.equal(perCurrencyReport.unifiedDisplayTotalEGP, null); // No documented rate => never guesses 50!
  const recEGP = perCurrencyReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  const recUSD = perCurrencyReport.currencyReconciliations.find(r => r.currency === 'USD')!;
  assert.equal(recEGP.status, 'matched');
  assert.equal(recUSD.status, 'discrepancy');
  assert.equal(recUSD.expectedClosing, 100);
  assert.equal(recUSD.actualClosing, 90);
  assert.equal(recUSD.difference, -10);
  assert.equal(recUSD.deficitAmount, 10);

  // Case D: Live audit automatically updates on save mutations without background worker.
  // With Main Vault inflows and NO independent physical count yet, status MUST honestly report 'unverifiable' (0 discrepancies),
  // and only transitions to 'matched' once an independent counted physical closure covers the safe movements.
  resetState();
  const prevAudit = db.getLastFinancialAudit();
  db.addSafeTransaction('cash_in', 500, 'capital', 'إيداع رأس مال', 'Owner Test');
  const afterSaveAudit = db.getLastFinancialAudit();
  assert.ok(afterSaveAudit);
  assert.notEqual(afterSaveAudit, prevAudit);
  assert.equal(afterSaveAudit.trigger, 'save');
  assert.equal(afterSaveAudit.discrepancyCount, 0);
  assert.equal(afterSaveAudit.status, 'unverifiable');

  db.saveDailyClosure({
    id: 'cl_case_d',
    date: getCairoTodayKey(),
    closedAt: new Date(Date.now() + 1000).toISOString(),
    closedBy: 'Owner Test',
    openingBalanceEGP: 0,
    closingBalanceEGP: 500,
    countedCashEGP: 500,
    closingSource: 'counted_physical',
    totalIncomeEGP: 500,
    totalExpensesEGP: 0,
    netEGP: 500,
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 0,
    totalTransactionsCount: 1
  });
  const afterCountedAudit = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(afterCountedAudit.status, 'matched');
  assert.equal(afterCountedAudit.discrepancyCount, 0);
});

test('R1-DEFECT-2: Raw stored Customer & Dealer balance mismatches (+/- cashback, referral, account_balance) survive live audit without mutating profiles', () => {
  resetState();

  const custRaw = {
    id: 'c_r1_parity',
    code: 'CUST-R1',
    name: 'عميل فرق خام',
    phone: '01099990001',
    cashbackBalance: 35, // ledger will be 20 -> +15 positive diff
    totalCashbackEarned: 35,
    totalCashbackUsed: 0,
    referralWalletBalance: 12, // ledger will be 20 -> -8 negative diff
    totalReferralCommissionEarned: 12,
    totalReferralCommissionUsed: 0,
    accountBalance: 25, // ledger will be 10 -> +15 positive diff
    totalAccountBalanceAdded: 25,
    totalAccountBalanceUsed: 0,
    referralCode: 'R1CUST',
    totalPurchases: 0,
    totalTopUps: 0,
    createdAt: '2026-12-18T08:00:00Z'
  };
  const dealerRaw = {
    id: 'd_r1_parity',
    code: 'DLR-R1',
    name: 'تاجر فرق خام',
    phone: '01099990002',
    cashbackBalance: 10, // dealer ledger will be 25 -> -15 negative diff
    totalCashbackEarned: 10,
    totalCashbackUsed: 0,
    referralWalletBalance: 30, // dealer ledger will be 10 -> +20 positive diff
    totalReferralCommissionEarned: 30,
    totalReferralCommissionUsed: 0,
    accountBalance: 0,
    totalAccountBalanceAdded: 0,
    totalAccountBalanceUsed: 0,
    referralCode: 'R1DLR',
    totalPurchases: 0,
    totalTopUps: 0,
    createdAt: '2026-12-18T08:00:00Z'
  };

  put('CUSTOMERS', [custRaw]);
  put('DEALERS', [dealerRaw]);
  put('CASHBACK', [
    {
      id: 'u_cb_20',
      customerId: custRaw.id,
      customerName: custRaw.name,
      walletType: 'cashback',
      type: 'earned',
      amount: 20,
      balanceBefore: 0,
      balanceAfter: 20,
      description: 'كاش باك مستحق 20',
      createdAt: '2026-12-18T09:00:00Z'
    },
    {
      id: 'u_ref_20',
      customerId: custRaw.id,
      customerName: custRaw.name,
      walletType: 'referral',
      type: 'commission',
      amount: 20,
      balanceBefore: 0,
      balanceAfter: 20,
      description: 'عمولة إحالة 20',
      createdAt: '2026-12-18T09:05:00Z'
    },
    {
      id: 'u_acc_10',
      customerId: custRaw.id,
      customerName: custRaw.name,
      walletType: 'account_balance',
      type: 'credit',
      amount: 10,
      balanceBefore: 0,
      balanceAfter: 10,
      description: 'رصيد أمانات 10',
      createdAt: '2026-12-18T09:10:00Z'
    }
  ]);
  put('DEALER_TRANSACTIONS', [
    {
      id: 'du_cb_25',
      customerId: dealerRaw.id,
      customerName: dealerRaw.name,
      walletType: 'cashback',
      type: 'earned',
      amount: 25,
      balanceBefore: 0,
      balanceAfter: 25,
      description: 'كاش باك تاجر 25',
      createdAt: '2026-12-18T09:15:00Z'
    },
    {
      id: 'du_ref_10',
      customerId: dealerRaw.id,
      customerName: dealerRaw.name,
      walletType: 'referral',
      type: 'commission',
      amount: 10,
      balanceBefore: 0,
      balanceAfter: 10,
      description: 'عمولة تاجر 10',
      createdAt: '2026-12-18T09:20:00Z'
    }
  ]);

  const report = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(report.status, 'discrepancy');

  const cbFinding = report.findings.find(f => f.id === 'audit:parity:customer:c_r1_parity:cashback');
  assert.ok(cbFinding, 'Must report customer raw cashback 35 vs ledger 20 (+15)');
  assert.equal(cbFinding!.amount, 15);
  assert.ok(cbFinding!.title.includes(custRaw.name));

  const refFinding = report.findings.find(f => f.id === 'audit:parity:customer:c_r1_parity:referral');
  assert.ok(refFinding, 'Must report customer negative referral 12 vs ledger 20 (-8)');
  assert.equal(refFinding!.amount, -8);

  const accFinding = report.findings.find(f => f.id === 'audit:parity:customer:c_r1_parity:account_balance');
  assert.ok(accFinding, 'Must report customer account_balance 25 vs ledger 10 (+15)');
  assert.equal(accFinding!.amount, 15);

  const dCbFinding = report.findings.find(f => f.id === 'audit:parity:dealer:d_r1_parity:cashback');
  assert.ok(dCbFinding, 'Must report dealer cashback 10 vs ledger 25 (-15)');
  assert.equal(dCbFinding!.amount, -15);

  const dRefFinding = report.findings.find(f => f.id === 'audit:parity:dealer:d_r1_parity:referral');
  assert.ok(dRefFinding, 'Must report dealer referral 30 vs ledger 10 (+20)');
  assert.equal(dRefFinding!.amount, 20);

  // Verify audit did NOT mutate raw stored profiles in storage and reproduces after reload
  const storedCust = getRaw('CUSTOMERS').find((c: any) => c.id === 'c_r1_parity');
  const storedDealer = getRaw('DEALERS').find((d: any) => d.id === 'd_r1_parity');
  assert.equal(storedCust.cashbackBalance, 35);
  assert.equal(storedCust.referralWalletBalance, 12);
  assert.equal(storedDealer.cashbackBalance, 10);
  const reportAgain = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(reportAgain.findings.filter(f => f.category === 'profile_ledger_parity').length, 5);
});

test('R1-DEFECT-3: Main Vault never treats safeTx replay or derived dailyClosure as independent verification, and rejects mid-day shift snapshot before later deposits', () => {
  const baseSafe = [
    {
      id: 'stx_400',
      type: 'cash_in' as const,
      amount: 400,
      balanceAfter: 1000,
      category: 'capital' as const,
      description: 'إيداع 400',
      performedBy: 'Admin',
      createdAt: '2026-12-18T10:00:00Z'
    }
  ];

  // 3A-i: Same-day period with unverified / summary-derived DailyClosureReport (900) => MUST NOT report matched (must be unverifiable)
  const unverifiedClosureReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: baseSafe,
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [
        {
          id: 'dc_summary_only',
          date: '2026-12-18',
          closedAt: '2026-12-18T12:00:00Z',
          closedBy: 'Accountant',
          openingBalanceEGP: 600,
          closingBalanceEGP: 900,
          totalIncomeEGP: 400,
          totalExpensesEGP: 0,
          netEGP: 400,
          openingBalanceUSD: 0,
          closingBalanceUSD: 0,
          avgUsdPurchaseRate: 50,
          totalTransactionsCount: 1
        }
      ],
      vaultInitialBalance: 600,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      now: new Date('2026-12-18T15:00:00Z')
    }
  );
  const egp3Ai = unverifiedClosureReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  assert.equal(unverifiedClosureReport.status, 'unverifiable');
  assert.equal(egp3Ai.status, 'unverifiable');

  // 3A-ii: Same-day period with documented physical count closing = 900 after 600 + 400 => MUST detect -100 deficit
  const countedClosureReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: baseSafe,
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [
        {
          id: 'dc_counted_900',
          date: '2026-12-18',
          closedAt: '2026-12-18T12:00:00Z',
          closedBy: 'Admin',
          openingBalanceEGP: 600,
          closingBalanceEGP: 1000,
          countedCashEGP: 900,
          closingSource: 'counted_physical',
          totalIncomeEGP: 400,
          totalExpensesEGP: 0,
          netEGP: 400,
          openingBalanceUSD: 0,
          closingBalanceUSD: 0,
          avgUsdPurchaseRate: 50,
          totalTransactionsCount: 1
        }
      ],
      vaultInitialBalance: 600,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      now: new Date('2026-12-18T15:00:00Z')
    }
  );
  const egp3Aii = countedClosureReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  assert.equal(countedClosureReport.status, 'discrepancy');
  assert.equal(egp3Aii.expectedClosing, 1000);
  assert.equal(egp3Aii.actualClosing, 900);
  assert.equal(egp3Aii.difference, -100);
  assert.equal(egp3Aii.deficitAmount, 100);

  // 3B: Historical next-day check where shift snapshot (600 at 08:00Z) precedes later deposit (400 at 09:00Z) with NO subsequent end-of-day snapshot
  // MUST return unverifiable (NOT phantom -400 deficit!)
  const middaySnapReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [
        {
          id: 'stx_600_early',
          type: 'cash_in',
          amount: 600,
          balanceAfter: 600,
          category: 'capital',
          description: 'deposit before shift close',
          performedBy: 'Admin',
          createdAt: '2026-12-18T07:00:00Z'
        },
        {
          id: 'stx_400_late',
          type: 'cash_in',
          amount: 400,
          balanceAfter: 1000,
          category: 'capital',
          description: 'deposit after shift close',
          performedBy: 'Admin',
          createdAt: '2026-12-18T09:00:00Z'
        }
      ],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [
        {
          id: 'shf_midday',
          shiftNumber: 'SHF-MID-01',
          employeeId: 'u1',
          employeeName: 'Cashier',
          department: 'customers',
          startTime: '2026-12-18T06:00:00Z',
          endTime: '2026-12-18T08:00:00Z',
          closedAt: '2026-12-18T08:00:00Z',
          createdAt: '2026-12-18T08:00:00Z',
          expectedCash: 0,
          actualCash: 0,
          difference: 0,
          status: 'closed',
          auditSnapshot: {
            financialState: {},
            schemaVersion: 1,
            capturedAt: '2026-12-18T08:00:00Z',
            actor: { id: 'u1', name: 'Cashier' },
            tickets: [],
            walletsBefore: [],
            walletsAfter: [],
            walletTransactions: [],
            safeTransactions: [],
            closingWalletTransactions: [],
            closingSafeTransactions: [],
            expenses: [],
            debts: [],
            withdrawals: [],
            auditLogs: [],
            inventoryBonds: [],
            mainBalanceBefore: 0,
            mainBalanceAfter: 600
          }
        }
      ],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      now: new Date('2026-12-19T10:00:00Z')
    }
  );
  const egp3B = middaySnapReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  assert.equal(middaySnapReport.discrepancyCount, 0, 'Must NOT fabricate phantom -400 deficit from mid-day snapshot');
  assert.equal(egp3B.status, 'unverifiable');
  assert.equal(middaySnapReport.status, 'unverifiable');

  // 3C: Historical snapshot with non-zero vaultInitialBalance (mainBalanceAfter omitting initial) and USD Main Vault activity
  // MUST return unverifiable due to incomplete snapshot scope rather than comparing mismatched bases
  const scopeGuardReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [
        {
          id: 'stx_usd_1',
          type: 'cash_in',
          currency: 'USD',
          amount: 50,
          usdAmount: 50,
          balanceAfter: 50,
          category: 'capital',
          description: 'USD safe deposit',
          performedBy: 'Admin',
          createdAt: '2026-12-18T10:00:00Z'
        }
      ],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [
        {
          id: 'shf_sql_scope',
          shiftNumber: 'SHF-SQL-01',
          employeeId: 'u1',
          employeeName: 'Cashier',
          department: 'customers',
          startTime: '2026-12-18T08:00:00Z',
          endTime: '2026-12-18T18:00:00Z',
          closedAt: '2026-12-18T18:00:00Z',
          createdAt: '2026-12-18T18:00:00Z',
          expectedCash: 0,
          actualCash: 0,
          difference: 0,
          status: 'closed',
          auditSnapshot: {
            financialState: {},
            schemaVersion: 1,
            capturedAt: '2026-12-18T18:00:00Z',
            actor: { id: 'u1', name: 'Cashier' },
            tickets: [],
            walletsBefore: [],
            walletsAfter: [],
            walletTransactions: [],
            safeTransactions: [],
            closingWalletTransactions: [],
            closingSafeTransactions: [],
            expenses: [],
            debts: [],
            withdrawals: [],
            auditLogs: [],
            inventoryBonds: [],
            mainBalanceBefore: 0,
            mainBalanceAfter: 0
          }
        }
      ],
      dailyClosures: [],
      vaultInitialBalance: 500,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      now: new Date('2026-12-19T10:00:00Z')
    }
  );
  const scopeEgp = scopeGuardReport.currencyReconciliations.find(r => r.currency === 'EGP')!;
  const scopeUsd = scopeGuardReport.currencyReconciliations.find(r => r.currency === 'USD')!;
  assert.equal(scopeEgp.status, 'unverifiable');
  assert.equal(scopeUsd.status, 'unverifiable');
  assert.equal(scopeGuardReport.status, 'unverifiable');
  assert.equal(scopeGuardReport.discrepancyCount, 0);
});

test('R1-DEFECT-4: Multi-currency discrepancies (5 EGP & 10 USD) stay strictly separated without documented rate, and show documented-rate conversion metadata when available', () => {
  // 4A: No documented USD rate -> NO combined 15 EGP total; EGP=5 and USD=10 separately
  const noRateReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      documentedOpeningByCurrency: { EGP: 1000, USD: 20 },
      approvedNetFlowByCurrency: { EGP: 0, USD: 0 },
      documentedActualClosingByCurrency: { EGP: 995, USD: 10 }
    }
  );

  assert.equal(noRateReport.status, 'discrepancy');
  assert.equal(noRateReport.discrepancyCount, 2);
  assert.equal(noRateReport.totalAbsoluteDiscrepancy, null, 'Mixed currencies without documented rate must NOT sum into a single scalar');
  assert.equal(noRateReport.convertedDiscrepancyTotalEGP, null);
  const egpTotA = noRateReport.discrepancyTotalsByCurrency.find(c => c.currency === 'EGP')!;
  const usdTotA = noRateReport.discrepancyTotalsByCurrency.find(c => c.currency === 'USD')!;
  assert.equal(egpTotA.totalAbsolute, 5);
  assert.equal(usdTotA.totalAbsolute, 10);

  // 4B: With documented USD rate + source + updatedAt -> currencies remain separate + explicit documented conversion
  const withRateReport = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [],
      vaultInitialBalance: 0,
      documentedUsdRate: 51.5,
      documentedUsdRateSource: 'تحديث إداري موثق (Owner)',
      documentedUsdRateUpdatedAt: '2026-12-18T11:30:00Z'
    } as any,
    {
      trigger: 'manual',
      periodStart: '2026-12-18',
      periodEnd: '2026-12-18',
      documentedOpeningByCurrency: { EGP: 1000, USD: 20 },
      approvedNetFlowByCurrency: { EGP: 0, USD: 0 },
      documentedActualClosingByCurrency: { EGP: 995, USD: 10 }
    }
  );

  assert.equal(withRateReport.discrepancyTotalsByCurrency.find(c => c.currency === 'EGP')!.totalAbsolute, 5);
  assert.equal(withRateReport.discrepancyTotalsByCurrency.find(c => c.currency === 'USD')!.totalAbsolute, 10);
  assert.equal(withRateReport.convertedDiscrepancyTotalEGP, 520); // 5 + 10 * 51.5
  assert.equal(withRateReport.documentedUsdRateSource, 'تحديث إداري موثق (Owner)');
  assert.equal(withRateReport.documentedUsdRateUpdatedAt, '2026-12-18T11:30:00Z');

  // Verify shortage/deficit finding message explicitly includes expected vs actual & currency
  const deficitMsgFinding = noRateReport.findings.find(f => f.currency === 'EGP')!;
  assert.ok(deficitMsgFinding.title.includes('عجز نقدي غير مفسر بعملة EGP'));
  assert.ok(deficitMsgFinding.description.includes('1000') && deficitMsgFinding.description.includes('995'));
});

test('R4-1: DailySettlementModal uses Africa/Cairo date at 22:30Z, 00:00 Cairo exact, offset formats, and blocks stale save across midnight rollover', () => {
  const modalPath = path.join(WORK_DIR, 'src/modules/customers/finance/DailySettlementModal.tsx');
  const code = esbuild.transformSync(fs.readFileSync(modalPath, 'utf8'), { loader: 'tsx', format: 'cjs' }).code;
  const cairoMod = cairoTimeUtils;

  const runModalHarness = (clockIsos: string[], txs: any[], vaultBal = 105) => {
    let idx = 0;
    let submitHandler: any;
    let savedClosure: any = null;
    const toasts: any[] = [];
    const curIso = () => clockIsos[Math.min(idx, clockIsos.length - 1)];

    class MockDate extends Date {
      constructor(...a: any[]) {
        super(...(a.length ? (a as [any]) : [curIso()]));
      }
      static now() {
        return new Date(curIso()).getTime();
      }
    }

    const reactStub = {
      useState: (x: any) => [typeof x === 'function' ? x() : x, () => {}],
      useMemo: (f: any) => f(),
      createElement: (_: any, p: any) => {
        if (p?.onSubmit) submitHandler = p.onSubmit;
        return null;
      }
    };
    const dbStub = {
      getMainVaultSummary: () => ({ balanceEGP: vaultBal, balanceUSD: 0, avgUsdPurchaseRate: 50 }),
      getSafeTransactions: () => txs,
      saveDailyClosure: (rep: any) => {
        savedClosure = rep;
      }
    };
    const mockReq = (name: string) => {
      if (name === 'react') return reactStub;
      if (name.endsWith('cairoTime')) return cairoMod;
      return {
        db: dbStub,
        useAuth: () => ({ user: { id: 'a1', fullName: 'Admin', role: 'admin' } }),
        useNotifications: () => ({ showToast: (...args: any[]) => toasts.push(args) }),
        formatCurrency: String,
        formatDateTime: String
      };
    };

    const M = { exports: {} as any };
    new Function('module', 'require', 'Date', code)(M, mockReq, MockDate);
    M.exports.DailySettlementModal({ isOpen: true, onClose() {} });
    // Advance clock before submit when testing midnight rollover
    if (clockIsos.length > 1) idx = 1;
    submitHandler({ preventDefault() {} });
    return { savedClosure, toasts };
  };

  // Case A: Exact 00:00 Cairo (2026-12-17T22:00:00Z) + offset timestamps (+02:00)
  const boundaryTxs = [
    { id: 't_prev_z', type: 'cash_in', currency: 'EGP', amount: 100, createdAt: '2026-12-17T21:59:59Z' },
    { id: 't_prev_off', type: 'cash_in', currency: 'EGP', amount: 25, createdAt: '2026-12-17T23:59:59+02:00' },
    { id: 't_mid_z', type: 'cash_in', currency: 'EGP', amount: 5, createdAt: '2026-12-17T22:00:00Z' },
    { id: 't_mid_off', type: 'cash_in', currency: 'EGP', amount: 15, createdAt: '2026-12-18T00:00:00+02:00' }
  ];
  const sameDay = runModalHarness(['2026-12-17T22:30:00Z'], boundaryTxs, 145);
  assert.ok(sameDay.savedClosure);
  assert.equal(sameDay.savedClosure.date, '2026-12-18');
  assert.equal(sameDay.savedClosure.totalIncomeEGP, 20); // 5 (00:00Z Cairo) + 15 (+02:00)
  assert.equal(sameDay.savedClosure.openingBalanceEGP, 125); // 145 - 20
  assert.equal(sameDay.savedClosure.totalTransactionsCount, 2);

  // Case B: Midnight rollover guard when modal opened before 22:00Z and submitted after 22:00Z
  const rollover = runModalHarness(['2026-12-17T21:59:00Z', '2026-12-17T22:01:00Z'], boundaryTxs, 145);
  assert.equal(rollover.savedClosure, null, 'Rollover across Cairo midnight MUST abort stale save');
  assert.equal(rollover.toasts[0][0], 'warning');
});

test('R4-2: ReportEngine shift settlement matches getFinanceMetrics across mixed/new/canceled, explicit 0 vs missing receipt/cost/profit, partial/full payload, and Excel export', () => {
  resetState();
  const c1 = seedCustomer('r4_rep');
  const day = '2026-12-18';

  // Seed mixed tickets: completed (full), completed (explicit 0 paid & loss), completed (missing cost/profit/receipt), canceled (profit 30), new (profit 40)
  put('TICKETS', [
    {
      id: 't_ok',
      ticketNumber: 'T-OK',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 100,
      requiredAmount: 100,
      receivedAmount: 100,
      totalCostAmount: 70,
      costPrice: 70,
      netProfit: 30,
      cashbackEarned: 0,
      createdAt: `${day}T09:00:00Z`
    },
    {
      id: 't_zero',
      ticketNumber: 'T-ZERO',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 50,
      requiredAmount: 50,
      receivedAmount: 0,
      totalCostAmount: 35,
      costPrice: 35,
      netProfit: -35,
      cashbackEarned: 0,
      createdAt: `${day}T10:00:00Z`
    },
    {
      id: 't_missing',
      ticketNumber: 'T-MISS',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      totalProductsAmount: 100,
      requiredAmount: 100,
      createdAt: `${day}T11:00:00Z`
    },
    {
      id: 't_canceled',
      ticketNumber: 'T-CANC',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'canceled',
      totalProductsAmount: 100,
      requiredAmount: 100,
      receivedAmount: 100,
      totalCostAmount: 70,
      netProfit: 30,
      createdAt: `${day}T12:00:00Z`
    },
    {
      id: 't_new',
      ticketNumber: 'T-NEW',
      customerId: c1.id,
      customerName: c1.name,
      customerPhone: c1.phone,
      department: 'customers',
      status: 'new',
      totalProductsAmount: 120,
      requiredAmount: 120,
      receivedAmount: 120,
      totalCostAmount: 80,
      netProfit: 40,
      createdAt: `${day}T13:00:00Z`
    }
  ]);

  const metrics = db.getFinanceMetrics({ datePreset: 'custom', customStartDate: day, customEndDate: day, department: 'customers' });
  assert.equal(metrics.customerTxCount, 3); // ONLY the 3 completed tickets (excludes canceled & new)
  assert.equal(metrics.customerCashCollected, 100); // 100 + 0 + 0 (missing is NOT 100!)
  assert.equal(metrics.customerProfit, -5); // 30 + (-35) + 0 (missing is NOT +100!)
  assert.equal(metrics.hasIncompleteData, true);

  const mixedDoc = ReportEngine.generateReportDocument('shift_settlement', { startDate: day, endDate: day });
  assert.ok(mixedDoc.subtitle.includes('عدد التذاكر المنجزة: 3'));
  assert.ok(mixedDoc.subtitle.includes('غير مكتمل'));
  assert.equal(parseFloat(mixedDoc.kpis[0].value), metrics.customerCashCollected); // 100
  assert.equal(parseFloat(mixedDoc.kpis[2].value), metrics.customerProfit); // -5
  assert.ok(mixedDoc.kpis[0].value.includes('غير مكتمل'));
  assert.ok(mixedDoc.kpis[2].value.includes('غير مكتمل'));

  // Partial customPayload (revenue only) leaves missing cost/profit flagged rather than inventing 100% profit
  const partialDoc = ReportEngine.generateReportDocument('shift_settlement', { startDate: day, endDate: day }, { revenue: 100 });
  assert.equal(parseFloat(partialDoc.kpis[0].value), 100);
  assert.equal(partialDoc.kpis[0].value.includes('غير مكتمل'), false);
  assert.equal(parseFloat(partialDoc.kpis[2].value), -5);
  assert.ok(partialDoc.kpis[2].value.includes('غير مكتمل'));

  // Canceled-only & New-only statuses yield 0 completed count/collection/profit
  const canceledDoc = ReportEngine.generateReportDocument('shift_settlement', { startDate: day, endDate: day, filterStatus: 'canceled' });
  assert.ok(canceledDoc.subtitle.includes('عدد التذاكر المنجزة: 0'));
  assert.equal(parseFloat(canceledDoc.kpis[0].value), 0);
  assert.equal(parseFloat(canceledDoc.kpis[2].value), 0);

  const newDoc = ReportEngine.generateReportDocument('shift_settlement', { startDate: day, endDate: day, filterStatus: 'new' });
  assert.ok(newDoc.subtitle.includes('عدد التذاكر المنجزة: 0'));
  assert.equal(parseFloat(newDoc.kpis[2].value), 0);

  // Full explicit customPayload overrides without false incomplete flags
  const fullDoc = ReportEngine.generateReportDocument(
    'shift_settlement',
    { startDate: day, endDate: day },
    { tickets: [db.getTickets()[0]], revenue: 100, cost: 70, profit: 30, cashback: 0, referral: 0, operatingExpenses: 0 }
  );
  assert.equal(parseFloat(fullDoc.kpis[0].value), 100);
  assert.equal(parseFloat(fullDoc.kpis[2].value), 30);
  assert.equal(fullDoc.kpis[2].value.includes('غير مكتمل'), false);

  // Verify Excel workbook output matches Table 5 rows & totals cleanly without touching disk
  let writtenWb: any = null;
  (globalThis as any).__auditOnXlsxWrite = (wb: any) => {
    writtenWb = wb;
  };
  try {
    ReportEngine.exportReportToExcel(mixedDoc, { startDate: day, endDate: day } as any);
  } finally {
    delete (globalThis as any).__auditOnXlsxWrite;
  }
  assert.ok(writtenWb && writtenWb.SheetNames.length === 1);
  const sheetAoa: any[][] = XLSXReal.utils.sheet_to_json(writtenWb.Sheets[writtenWb.SheetNames[0]], { header: 1 });
  const totalsRow = sheetAoa[sheetAoa.length - 1];
  assert.ok(String(totalsRow[0]).includes('العدد: 3'));
  assert.ok(String(totalsRow[5]).includes('100'));
  assert.ok(String(totalsRow[6]).includes('-5') && String(totalsRow[6]).includes('غير مكتمل'));
});

test('R4-3: Audit currency scope keeps closed prior days immune to future USD cash/exchange/wallets, demands proof inside period, and audits real ShiftSettlement save+reload', () => {
  const day = '2026-12-18';
  const next = '2026-12-19';
  const baseCount = { date: day, closedAt: `${day}T15:00:00Z`, closingSource: 'counted_physical' as const, countedCashEGP: 0 };

  // Future exchange & future-created USD wallet on 2026-12-19 MUST NOT alter matched 2026-12-18
  const futureRes = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [
        {
          id: 'w_future_usd',
          name: 'محفظة دولارية مستقبلية',
          type: 'usdt',
          currency: 'USD',
          balance: 25,
          allowWithdrawal: true,
          controlledBy: 'owner',
          createdAt: `${next}T08:00:00Z`,
          updatedAt: `${next}T08:00:00Z`
        }
      ],
      dealerWallets: [],
      storeWalletTransactions: [
        {
          id: 'wtx_fut',
          walletId: 'w_future_usd',
          walletName: 'محفظة دولارية مستقبلية',
          type: 'deposit',
          amount: 25,
          currency: 'USD',
          balanceBefore: 0,
          balanceAfter: 25,
          description: 'future deposit',
          createdAt: `${next}T09:00:00Z`
        }
      ],
      dealerWalletTransactions: [],
      safeTransactions: [
        {
          id: 'ex_fut',
          type: 'exchange',
          exchangeType: 'buy_usd',
          amount: 500,
          egpAmount: 500,
          usdAmount: 10,
          usdExchangeRate: 50,
          balanceAfter: 0,
          category: 'currency_exchange',
          description: 'future exchange',
          performedBy: 'Admin',
          createdAt: `${next}T10:00:00Z`
        }
      ],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [baseCount],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(futureRes.status, 'matched');
  assert.deepEqual(futureRes.currencyReconciliations.map(r => r.currency), ['EGP']);

  // In-period USD movement INSIDE 2026-12-18 MUST require USD evidence (-> unverifiable without USD count)
  const inPeriodUsd = runIndependentFinancialAudit(
    {
      tickets: [],
      dealerTickets: [],
      customers: [],
      dealers: [],
      wallets: [],
      dealerWallets: [],
      storeWalletTransactions: [],
      dealerWalletTransactions: [],
      safeTransactions: [
        {
          id: 'usd_in_day',
          type: 'cash_in',
          currency: 'USD',
          amount: 10,
          usdAmount: 10,
          balanceAfter: 10,
          category: 'capital',
          description: 'in-period USD cash_in',
          performedBy: 'Admin',
          createdAt: `${day}T11:00:00Z`
        }
      ],
      unifiedLedger: [],
      dealerUnifiedLedger: [],
      balanceWithdrawals: [],
      expenses: [],
      settlements: [],
      dailyClosures: [baseCount],
      vaultInitialBalance: 0,
      documentedUsdRate: null
    },
    { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(inPeriodUsd.status, 'unverifiable');
  assert.deepEqual(inPeriodUsd.currencyReconciliations.map(r => r.currency).sort(), ['EGP', 'USD']);

  // Real ShiftSettlement save + verify + unresolved variance finding + reload parity
  resetState();
  db.saveDailyClosure({
    id: 'cl_r4_shf',
    date: getCairoTodayKey(),
    closedAt: new Date().toISOString(),
    closedBy: ownerActor.name,
    openingBalanceEGP: 0,
    closingBalanceEGP: 0,
    countedCashEGP: 0,
    closingSource: 'counted_physical',
    totalIncomeEGP: 0,
    totalExpensesEGP: 0,
    netEGP: 0,
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 50,
    totalTransactionsCount: 0
  });
  db.saveSettlement({
    id: 'shf_real_var',
    shiftNumber: 'SHF-REAL-75',
    employeeId: 'u_cash',
    employeeName: 'كاشير 1',
    department: 'قسم العملاء',
    startTime: new Date().toISOString(),
    endTime: new Date().toISOString(),
    expectedCash: 500,
    actualCash: 425,
    difference: -75,
    status: 'shortage',
    closedBy: ownerActor.name,
    closedAt: new Date().toISOString(),
    createdAt: new Date().toISOString()
  });
  const storedBeforeReload = db.getSettlements().find(s => s.id === 'shf_real_var');
  assert.ok(storedBeforeReload);
  const shfAudit = db.runLiveFinancialAudit({ trigger: 'manual' });
  const shfFinding = shfAudit.findings.find(f => f.entityId === 'shf_real_var');
  assert.ok(shfFinding && shfFinding.severity === 'critical' && shfFinding.amount === -75);

  // Verify settlement + attach resolved deficit => cleared cleanly upon reload
  db.verifyShiftSettlement('shf_real_var', ownerActor.name);
  const allShf = getRaw('SETTLEMENTS');
  const idx = allShf.findIndex((s: any) => s.id === 'shf_real_var');
  allShf[idx].deficits = [
    {
      id: 'def_75',
      walletId: 'op_main',
      walletName: 'استقبال',
      deficitAmount: 75,
      reportedAt: new Date().toISOString(),
      status: 'resolved_deducted',
      resolvedAt: new Date().toISOString(),
      resolvedBy: ownerActor.name
    }
  ];
  put('SETTLEMENTS', allShf);
  const clearedAudit = db.runLiveFinancialAudit({ trigger: 'manual' });
  assert.equal(clearedAudit.findings.some(f => f.entityId === 'shf_real_var'), false);
});

test('R4-4: USD outflow consistency across storage formats (amount=10 vs 500), mixed EGP+USD isolation, and absent exchange rate protection', () => {
  for (const amount of [10, 500]) {
    resetState();
    put('SAFE_TRANSACTIONS', [
      { id: 'usd_out', type: 'cash_out', currency: 'USD', amount, usdAmount: 10, usdExchangeRate: 50, createdAt: '2026-12-18T10:00:00Z' }
    ]);
    assert.equal(db.getMainVaultSummary().balanceUSD, -10);
    const usdMetrics = db.getFinanceMetrics({ department: 'treasury', currency: 'USD' });
    assert.equal(usdMetrics.displayCurrency, 'USD');
    assert.equal(usdMetrics.netCashFlow, -10);
    assert.equal(usdMetrics.totalCosts, 10);
  }

  // Mixed EGP (+100) and USD (+10 WITHOUT exchange rate) under currency='all':
  // MUST NOT add 100+10=110 or guess 50 -> keeps EGP 100, USD 10 separated, and sets incomplete note
  resetState();
  put('SAFE_TRANSACTIONS', [
    { id: 'egp_100', type: 'cash_in', currency: 'EGP', amount: 100, createdAt: '2026-12-18T09:00:00Z' },
    { id: 'usd_no_rate', type: 'cash_in', currency: 'USD', amount: 10, usdAmount: 10, createdAt: '2026-12-18T09:30:00Z' }
  ]);
  const mixedMetrics = db.getFinanceMetrics({ department: 'treasury', currency: 'all' });
  assert.equal(mixedMetrics.netCashFlow, 100);
  assert.equal(mixedMetrics.cashFlowByCurrency!.EGP.net, 100);
  assert.equal(mixedMetrics.cashFlowByCurrency!.USD.net, 10);
  assert.equal(mixedMetrics.hasIncompleteData, true);
  assert.ok(mixedMetrics.incompleteRecordsNote && mixedMetrics.incompleteRecordsNote.includes('USD'));
});

test('R4-5: resolveAuditEntityDetails enforces role permissions, resolves colliding display numbers strictly by internal ID, and reports missing entities cleanly', () => {
  resetState();
  const c1 = seedCustomer('c_dup');
  put('TICKETS', [
    {
      id: 't_dup_1',
      ticketNumber: 'DUP-2026',
      customerId: c1.id,
      customerName: 'عميل أول',
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      requiredAmount: 111,
      receivedAmount: 111,
      netProfit: 11,
      createdAt: '2026-12-18T10:00:00Z'
    },
    {
      id: 't_dup_2',
      ticketNumber: 'DUP-2026',
      customerId: c1.id,
      customerName: 'عميل ثانٍ',
      customerPhone: c1.phone,
      department: 'customers',
      status: 'completed',
      requiredAmount: 222,
      receivedAmount: 222,
      netProfit: 22,
      createdAt: '2026-12-18T11:00:00Z'
    }
  ]);

  const forbidden = resolveAuditEntityDetails('ticket', 't_dup_1', { role: 'cashier' });
  assert.equal(forbidden.status, 'forbidden');
  assert.equal(forbidden.fields.length, 0);

  const first = resolveAuditEntityDetails('ticket', 't_dup_1', ownerActor);
  assert.equal(first.status, 'ok');
  assert.equal(first.entityId, 't_dup_1');
  assert.ok(first.fields.some(f => f.label === 'العميل / التاجر' && f.value === 'عميل أول'));
  assert.ok(first.fields.some(f => f.value.includes('111')));

  const second = resolveAuditEntityDetails('ticket', 't_dup_2', ownerActor);
  assert.equal(second.status, 'ok');
  assert.equal(second.entityId, 't_dup_2');
  assert.ok(second.fields.some(f => f.label === 'العميل / التاجر' && f.value === 'عميل ثانٍ'));
  assert.ok(second.fields.some(f => f.value.includes('222')));

  const missing = resolveAuditEntityDetails('ticket', 't_deleted_or_missing', ownerActor);
  assert.equal(missing.status, 'not_found');
});

test('R5-1: Epoch ms comparison handles equal instants (+02:00 vs Z), fractional seconds, and rejects missing/invalid timestamps', () => {
  const day = '2026-12-18';
  const next = '2026-12-19';
  const closureAt15Z = {
    id: 'cl_r5_tz',
    date: day,
    closedAt: '2026-12-18T17:00:00+02:00', // equals 15:00:00Z!
    closedBy: 'Admin',
    openingBalanceEGP: 0,
    closingBalanceEGP: 100,
    countedCashEGP: 100,
    closingSource: 'counted_physical' as const,
    totalIncomeEGP: 100,
    totalExpensesEGP: 0,
    netEGP: 100,
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 50,
    totalTransactionsCount: 1
  };
  const emptyBase = {
    tickets: [],
    dealerTickets: [],
    customers: [],
    dealers: [],
    wallets: [],
    dealerWallets: [],
    storeWalletTransactions: [],
    dealerWalletTransactions: [],
    unifiedLedger: [],
    dealerUnifiedLedger: [],
    balanceWithdrawals: [],
    expenses: [],
    settlements: [],
    dailyClosures: [closureAt15Z],
    vaultInitialBalance: 0,
    documentedUsdRate: null
  };
  const opts = { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) };

  // Equal instant (15:00:00Z == 17:00:00+02:00) MUST match
  const eqRes = runIndependentFinancialAudit(
    {
      ...emptyBase,
      safeTransactions: [{ id: 'eq', type: 'cash_in', currency: 'EGP', amount: 100, balanceAfter: 100, category: 'capital', description: 'eq', performedBy: 'A', createdAt: '2026-12-18T15:00:00Z' }]
    },
    opts
  );
  assert.equal(eqRes.status, 'matched');

  // Fractional millisecond strictly AFTER (15:00:00.500Z > 17:00:00+02:00) MUST become unverifiable
  const fracAfter = runIndependentFinancialAudit(
    {
      ...emptyBase,
      safeTransactions: [{ id: 'frac', type: 'cash_in', currency: 'EGP', amount: 100, balanceAfter: 100, category: 'capital', description: 'frac', performedBy: 'A', createdAt: '2026-12-18T15:00:00.500Z' }]
    },
    opts
  );
  assert.equal(fracAfter.status, 'unverifiable');

  // Preceding 16:00+02:00 (=14:00Z < 15:00Z) MUST match; Following 16:00Z (=18:00+02:00 > 15:00Z) MUST be unverifiable
  const prevOffset = runIndependentFinancialAudit(
    {
      ...emptyBase,
      safeTransactions: [{ id: 'pre', type: 'cash_in', currency: 'EGP', amount: 100, balanceAfter: 100, category: 'capital', description: 'pre', performedBy: 'A', createdAt: '2026-12-18T16:00:00+02:00' }]
    },
    opts
  );
  assert.equal(prevOffset.status, 'matched');

  const lateUtc = runIndependentFinancialAudit(
    {
      ...emptyBase,
      safeTransactions: [{ id: 'late', type: 'cash_in', currency: 'EGP', amount: 100, balanceAfter: 100, category: 'capital', description: 'late', performedBy: 'A', createdAt: '2026-12-18T16:00:00Z' }]
    },
    opts
  );
  assert.equal(lateUtc.status, 'unverifiable');

  // Missing / unparseable createdAt on an affecting movement MUST NOT return matched
  const missingTs = runIndependentFinancialAudit(
    {
      ...emptyBase,
      safeTransactions: [{ id: 'bad_ts', type: 'cash_in', currency: 'EGP', amount: 100, balanceAfter: 100, category: 'capital', description: 'bad', performedBy: 'A', createdAt: '' }]
    },
    { periodStart: '2026-12-17', periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(missingTs.status, 'unverifiable');
});

test('R5-2: DailySettlementModal getSafeTxSignedFlow & save cover cash_in, cash_out, exchange, settlement, explicit 0, with/without rate, and reload parity', () => {
  resetState();
  const modalPath = path.join(WORK_DIR, 'src/modules/customers/finance/DailySettlementModal.tsx');
  const code = esbuild.transformSync(fs.readFileSync(modalPath, 'utf8'), { loader: 'tsx', format: 'cjs' }).code;
  const reactStub = {
    useState: (x: any) => [typeof x === 'function' ? x() : x, () => {}],
    useMemo: (f: any) => f(),
    createElement: () => null
  };
  const mockReq = (name: string) => {
    if (name === 'react') return reactStub;
    if (name.endsWith('cairoTime')) return cairoTimeUtils;
    return {
      db,
      useAuth: () => ({ user: ownerActor }),
      useNotifications: () => ({ showToast: () => {} }),
      formatCurrency: String,
      formatDateTime: String
    };
  };
  const M = { exports: {} as any };
  new Function('module', 'require', code)(M, mockReq);
  const { getSafeTxSignedFlow, summarizeDailySafeTxs } = M.exports;

  // Explicit 0 usdAmount MUST NOT fall back to amount/rate
  assert.deepEqual(getSafeTxSignedFlow({ type: 'cash_in', currency: 'USD', amount: 500, usdAmount: 0, usdExchangeRate: 50 }), { egp: 0, usd: 0 });
  // cash_in without usdAmount with documented rate 50 -> 500/50 = +10 USD
  assert.deepEqual(getSafeTxSignedFlow({ type: 'cash_in', currency: 'USD', amount: 500, usdExchangeRate: 50 }), { egp: 0, usd: 10 });
  // cash_out without usdAmount with documented rate 50 -> -10 USD
  assert.deepEqual(getSafeTxSignedFlow({ type: 'cash_out', currency: 'USD', amount: 500, usdExchangeRate: 50 }), { egp: 0, usd: -10 });
  // cash_in USD without usdAmount & without rate -> raw amount 10
  assert.deepEqual(getSafeTxSignedFlow({ type: 'cash_in', currency: 'USD', amount: 10 }), { egp: 0, usd: 10 });
  // exchange buy_usd with documented rate only -> -500 EGP, +10 USD
  assert.deepEqual(getSafeTxSignedFlow({ type: 'exchange', exchangeType: 'buy_usd', amount: 500, usdExchangeRate: 50 }), { egp: -500, usd: 10 });
  // exchange sell_usd with explicit egpAmount=0 preserved & usdAmount=5 -> +0 EGP, -5 USD
  assert.deepEqual(getSafeTxSignedFlow({ type: 'exchange', exchangeType: 'sell_usd', amount: 250, egpAmount: 0, usdAmount: 5 }), { egp: 0, usd: -5 });
  // settlement USD negative with documented rate -> -4 USD
  assert.deepEqual(getSafeTxSignedFlow({ type: 'settlement', currency: 'USD', amount: -200, usdExchangeRate: 50 }), { egp: 0, usd: -4 });

  // End-to-end saveDailyClosure + reload persistence check
  const todayKey = getCairoTodayKey();
  const sampleTxs = [
    { id: 'tx_u_in', type: 'cash_in', currency: 'USD', amount: 500, usdExchangeRate: 50, createdAt: `${todayKey}T09:00:00Z` },
    { id: 'tx_u_out', type: 'cash_out', currency: 'USD', amount: 100, usdExchangeRate: 50, createdAt: `${todayKey}T10:00:00Z` }
  ];
  const stats = summarizeDailySafeTxs(sampleTxs, todayKey);
  assert.equal(stats.todayUsdNet, 8); // 10 - 2
  db.saveDailyClosure({
    id: 'cl_r5_reload',
    date: todayKey,
    closedAt: `${todayKey}T15:00:00Z`,
    closedBy: ownerActor.name,
    openingBalanceEGP: 0,
    closingBalanceEGP: 0,
    countedCashEGP: 0,
    openingBalanceUSD: 10 - stats.todayUsdNet,
    closingBalanceUSD: 10,
    countedCashUSD: 10,
    closingSource: 'counted_physical',
    totalIncomeEGP: 0,
    totalExpensesEGP: 0,
    netEGP: 0,
    avgUsdPurchaseRate: 50,
    totalTransactionsCount: 2
  });
  const reloaded = db.getDailyClosures().find((c: any) => c.id === 'cl_r5_reload');
  assert.ok(reloaded && reloaded.openingBalanceUSD === 2 && reloaded.closingBalanceUSD === 10 && reloaded.countedCashUSD === 10);
});

test('R5-3: Future EGP wallet ignores closed prior day while old/undated non-zero wallets still demand snapshot evidence', () => {
  const prev = '2026-12-17';
  const day = '2026-12-18';
  const next = '2026-12-19';
  const countDay = (date: string, val: number) => ({
    id: `cl_${date}`,
    date,
    closedAt: `${date}T15:00:00Z`,
    closedBy: 'Admin',
    openingBalanceEGP: 0,
    closingBalanceEGP: val,
    countedCashEGP: val,
    closingSource: 'counted_physical' as const,
    totalIncomeEGP: 0,
    totalExpensesEGP: 0,
    netEGP: 0,
    openingBalanceUSD: 0,
    closingBalanceUSD: 0,
    avgUsdPurchaseRate: 50,
    totalTransactionsCount: 0
  });
  const baseSnap = {
    tickets: [],
    dealerTickets: [],
    customers: [],
    dealers: [],
    dealerWallets: [],
    dealerWalletTransactions: [],
    safeTransactions: [],
    unifiedLedger: [],
    dealerUnifiedLedger: [],
    balanceWithdrawals: [],
    expenses: [],
    settlements: [],
    vaultInitialBalance: 0,
    documentedUsdRate: null
  };

  // Future-created EGP wallet (created 2026-12-19) MUST NOT break matched closure on 2026-12-18 (nor opening check when auditing 2026-12-18 from 2026-12-17!)
  const futureWalletAudit = runIndependentFinancialAudit(
    {
      ...baseSnap,
      wallets: [{ id: 'w_fut', name: 'Future Wallet', type: 'operating', currency: 'EGP', balance: 20, allowWithdrawal: true, controlledBy: 'owner', createdAt: `${next}T10:00:00Z`, updatedAt: `${next}T10:00:00Z` }],
      storeWalletTransactions: [{ id: 'dep_fut', walletId: 'w_fut', walletName: 'Future Wallet', type: 'deposit', currency: 'EGP', amount: 20, balanceBefore: 0, balanceAfter: 20, description: 'fut', createdAt: `${next}T10:00:00Z` }],
      dailyClosures: [countDay(prev, 0), countDay(day, 0)]
    },
    { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(futureWalletAudit.status, 'matched');

  // Old EGP wallet created BEFORE closing (2026-12-10) without walletsAfter snapshot MUST remain unverifiable
  const oldWalletNoSnap = runIndependentFinancialAudit(
    {
      ...baseSnap,
      wallets: [{ id: 'w_old', name: 'Old Wallet', type: 'operating', currency: 'EGP', balance: 20, allowWithdrawal: true, controlledBy: 'owner', createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z' }],
      storeWalletTransactions: [],
      dailyClosures: [countDay(day, 0)]
    },
    { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(oldWalletNoSnap.status, 'unverifiable');

  // Undated EGP wallet (createdAt missing) MUST NOT be assumed future -> remains unverifiable without walletsAfter snapshot
  const undatedWalletNoSnap = runIndependentFinancialAudit(
    {
      ...baseSnap,
      wallets: [{ id: 'w_undated', name: 'Undated Wallet', type: 'operating', currency: 'EGP', balance: 20, allowWithdrawal: true, controlledBy: 'owner' } as any],
      storeWalletTransactions: [],
      dailyClosures: [countDay(day, 0)]
    },
    { periodStart: day, periodEnd: day, now: new Date(`${next}T17:00:00Z`) }
  );
  assert.equal(undatedWalletNoSnap.status, 'unverifiable');
});

const r6Day = '2026-12-18';
const r6Time = (date: string) => date + 'T12:00:00Z';
const r6Options = { periodStart: r6Day, periodEnd: r6Day, now: new Date(r6Time('2026-12-20')) };
const r6Count = (date = r6Day) => ({
  date, closedAt: r6Time(date), closingSource: 'counted_physical', countedCashEGP: 0
});
const r6Wallet = { id: 'old', name: 'Old', type: 'operating', currency: 'EGP', createdAt: r6Time('2026-12-16') };
const r6Shift = (date: string, balance: number) => ({
  id: date, closedAt: r6Time(date), status: 'closed',
  auditSnapshot: { capturedAt: r6Time(date), mainBalanceAfter: 0, walletsAfter: [{ ...r6Wallet, balance }] }
});

function r6Read() {
  return db.runLiveFinancialAudit(r6Options).currencyReconciliations.find((x: { currency: string }) => x.currency === 'EGP');
}
function r6Reset() {
  resetState();
  put('STORE_WALLETS', []);
  put('DAILY_CLOSURES', [r6Count()]);
}
for (const type of ['deposit', 'withdrawal']) {
  test('R6: later ' + type + ' cannot change a historical day with an older wallet', () => {
    r6Reset();
    const balanceBefore = type === 'deposit' ? 0 : 20;
    const balanceAfter = 20 - balanceBefore;
    put('STORE_WALLETS', [{ ...r6Wallet, balance: balanceBefore }]);
    const before = r6Read();
    assert.equal(before.status, 'unverifiable');
    put('STORE_WALLETS', [{ ...r6Wallet, balance: balanceAfter }]);
    put('STORE_WALLET_TRANSACTIONS', [{
      id: 'later', type, amount: 20, currency: 'EGP', walletId: r6Wallet.id,
      balanceBefore, balanceAfter, createdAt: r6Time('2026-12-19')
    }]);
    assert.deepEqual(r6Read(), before);

    const prev = '2026-12-17';
    put('DAILY_CLOSURES', [r6Count(prev), r6Count()]);
    put('SETTLEMENTS', [r6Shift(prev, balanceBefore), r6Shift(r6Day, balanceBefore)]);
    const documented = r6Read();
    assert.equal(documented.status, 'matched');
    assert.equal(documented.openingBalance, balanceBefore);
    assert.equal(documented.actualClosing, balanceBefore);
    const invalid = r6Shift(r6Day, balanceBefore);
    invalid.auditSnapshot.walletsAfter[0].balance = NaN;
    put('SETTLEMENTS', [r6Shift(prev, balanceBefore), invalid]);
    assert.equal(r6Read().actualClosing, null);
    put('SETTLEMENTS', [r6Shift(prev, balanceBefore), r6Shift(r6Day, balanceBefore)]);
    // Rehydrate the persisted records and repeat with just the shift snapshots.
    const saved = ['STORE_WALLETS','STORE_WALLET_TRANSACTIONS','SETTLEMENTS'].map(k => [k, getRaw(k)] as const);
    resetState();
    for (const [key, records] of saved) put(key, records);
    assert.equal(r6Read().status, 'matched');
    const incomplete = r6Shift(r6Day, balanceBefore);
    incomplete.auditSnapshot.walletsAfter = [];
    put('SETTLEMENTS', [r6Shift(prev, balanceBefore), incomplete]);
    assert.equal(r6Read().status, 'unverifiable');
  });
}

test('R6: even with no movement a count needs a valid timestamp, including prior count', () => {
  r6Reset();
  assert.equal(r6Read().status, 'matched');
  for (const closedAt of [undefined, '', 'invalid']) {
    put('DAILY_CLOSURES', [{ ...r6Count(), closedAt }]);
    assert.equal(r6Read().actualClosing, null);
    put('DAILY_CLOSURES', [{ ...r6Count('2026-12-17'), closedAt }, r6Count()]);
    assert.equal(r6Read().openingBalance, null);
  }
});

test('R6: live settings distinguish absent EGP opening from recorded zero and independent counts', () => {
  r6Reset();
  for (const settings of [{}, { vaultInitialBalance: null }, { vaultInitialBalance: NaN }]) {
    put('SETTINGS', settings);
    const result = r6Read();
    assert.equal(result.status, 'unverifiable');
    assert.equal(result.openingBalance, null);
    assert.equal(result.difference, null);
  }
  put('SETTINGS', { vaultInitialBalance: 0 });
  assert.equal(r6Read().status, 'matched');
  put('SETTINGS', {});
  put('DAILY_CLOSURES', [r6Count('2026-12-17'), r6Count()]);
  assert.equal(r6Read().status, 'matched');
});
