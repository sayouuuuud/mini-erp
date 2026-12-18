import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';
import {
  calculateTicketFinancials,
} from '../src/services/financial/financialEngine';
import {
  TREASURIES,
  TREASURY_LEDGER_MAP,
  buildShiftDistribution,
  calculateReservedTreasuryBalances,
  treasuryWallet,
} from '../src/services/shiftDistribution';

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
  },
};
(globalThis as any).localStorage = {
  getItem: (k: string) => legacy.get(k) ?? null,
  setItem: (k: string, v: string) => legacy.set(k, String(v)),
  removeItem: (k: string) => legacy.delete(k),
  clear: () => legacy.clear(),
  key: (i: number) => Array.from(legacy.keys())[i] ?? null,
  get length() {
    return legacy.size;
  },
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
  removeEventListener: () => {},
};

const rawDb = fs.readFileSync(path.join(WORK_DIR, 'src/database/db.ts'), 'utf8');
const buildResult = await esbuild.build({
  stdin: {
    contents:
      "export {db,auditKeys} from './src/database/db';export {initialSettings} from './src/database/seedData';export {initialExchangeRate,initialCustomerModuleSettings} from './src/database/seedTopUp';",
    resolveDir: WORK_DIR,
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
        b.onResolve({ filter: /supabaseStorage$/ }, () => ({ path: 'storage', namespace: 'audit' }));
        b.onLoad({ filter: /.*/, namespace: 'audit' }, () => ({
          contents: 'export const supabaseStorage=globalThis.__auditStorage;export const KEY_TO_TABLE_MAP={};',
        }));
        b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supabase', namespace: 'no-network' }));
        b.onLoad({ filter: /.*/, namespace: 'no-network' }, () => ({
          contents: 'export const supabase=new Proxy({},{get(){return ()=>{};}});',
        }));
        b.onLoad({ filter: /database\/db\.ts$/ }, () => ({
          contents: rawDb.replace('db.initialize();', '') + '\nexport {STORAGE_KEYS as auditKeys};',
          loader: 'ts',
        }));
      },
    },
  ],
});

const cjsRequire = Module.createRequire(import.meta.url);
const mod: any = new (Module as any)(path.join(WORK_DIR, 'phase1-audit.bundle.cjs'));
mod.filename = path.join(WORK_DIR, 'phase1-audit.bundle.cjs');
mod.paths = (Module as any)._nodeModulePaths(WORK_DIR);
mod.require = cjsRequire;
mod._compile(buildResult.outputFiles[0].text, mod.filename);

const { db, auditKeys: K, initialSettings, initialExchangeRate, initialCustomerModuleSettings } = mod.exports;

const adminUser = { id: 'usr_admin', name: 'Test Admin', fullName: 'Test Admin', role: 'admin' };
const cashierUser = { id: 'usr_cashier', name: 'Test Cashier', fullName: 'Test Cashier', role: 'cashier' };

const put = (keyName: string, val: any) => cache.set(K[keyName], structuredClone(val));
const readRaw = <T = any>(keyName: string): T[] => structuredClone(cache.get(K[keyName]) || []);

function makeCustomer(id: string, phone: string, extra: Record<string, any> = {}) {
  return {
    id,
    code: id.toUpperCase(),
    name: `Test ${id}`,
    phone,
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 1,
    referralCode: `REF_${id.toUpperCase()}`,
    cashbackBalance: 0,
    totalCashbackEarned: 0,
    referralWalletBalance: 0,
    totalReferralCommissionEarned: 0,
    accountBalance: 0,
    balance: 0,
    totalSpent: 0,
    totalOrders: 0,
    isArchived: false,
    createdAt: '2026-12-17T01:00:00.000Z',
    updatedAt: '2026-12-17T01:00:00.000Z',
    ...extra,
  };
}

function resetState(opts?: {
  vaultInitialBalance?: number;
  customers?: any[];
  dealers?: any[];
  treasuries?: Partial<Record<'profits' | 'cashback' | 'referrals' | 'trust' | 'operating_expenses', number>>;
  unifiedTxs?: any[];
  operatingBalance?: number;
  extraWallets?: any[];
}) {
  cache.clear();
  legacy.clear();
  for (const k of Object.values(K) as string[]) {
    cache.set(k, []);
  }
  put('SETTINGS', { ...initialSettings, vaultInitialBalance: opts?.vaultInitialBalance ?? 0 });
  put('EXCHANGE_RATE', initialExchangeRate);
  put('CUSTOMER_MODULE_SETTINGS', initialCustomerModuleSettings);
  put('CUSTOMERS', opts?.customers ?? []);
  put('DEALERS', opts?.dealers ?? []);
  put('CASHBACK', opts?.unifiedTxs ?? []);
  put('GAMES_TREE', []);
  put('FIRST_SHIPPING_GAMES_TREE', []);

  const treasuryWallets = TREASURIES.map((t) => ({
    ...treasuryWallet(t.kind),
    balance: opts?.treasuries?.[t.kind] ?? 0,
  }));
  const opWallet = {
    id: 'op_test_wallet',
    name: 'Test Operating Wallet',
    type: 'operating',
    currency: 'EGP',
    balance: opts?.operatingBalance ?? 0,
    allowWithdrawal: true,
    controlledBy: 'owner',
    numbers: [
      {
        id: 'op_line_1',
        phoneNumber: '01099990001',
        currentBalance: opts?.operatingBalance ?? 0,
        isPrimary: true,
        status: 'active',
        dailyLimit: 1000000,
        monthlyLimit: 1000000,
        dailyReceived: 0,
        monthlyReceived: 0,
        totalReceived: 0,
        totalSent: 0,
      },
    ],
    createdAt: '2026-12-17T01:00:00.000Z',
    updatedAt: '2026-12-17T01:00:00.000Z',
  };
  put('STORE_WALLETS', [opWallet, ...treasuryWallets, ...(opts?.extraWallets ?? [])]);
}

test('Step 1: TREASURY_LEDGER_MAP maps all 5 treasuries cleanly', () => {
  assert.equal(TREASURY_LEDGER_MAP.profits.treasuryId, 'treasury_profits');
  assert.equal(TREASURY_LEDGER_MAP.profits.ledgerWalletId, 'w_profits');
  assert.equal(TREASURY_LEDGER_MAP.cashback.treasuryId, 'treasury_cashback');
  assert.equal(TREASURY_LEDGER_MAP.cashback.ledgerWalletId, 'w_cashback');
  assert.equal(TREASURY_LEDGER_MAP.referrals.treasuryId, 'treasury_referrals');
  assert.equal(TREASURY_LEDGER_MAP.referrals.ledgerWalletId, 'w_referrals');
  assert.equal(TREASURY_LEDGER_MAP.trust.treasuryId, 'treasury_trust');
  assert.equal(TREASURY_LEDGER_MAP.trust.ledgerWalletId, 'w_trust');
  assert.equal(TREASURY_LEDGER_MAP.operating_expenses.treasuryId, 'treasury_operating_expenses');
  assert.equal(TREASURY_LEDGER_MAP.operating_expenses.ledgerWalletId, 'w_operating_expenses');
});

test('A. Reference withdrawal (WD082955 shape): debits treasury_cashback, zeroes raw profile, preserves main vault & controls', () => {
  resetState({
    vaultInitialBalance: 3489.78,
    treasuries: {
      profits: 100,
      cashback: 38.75,
      referrals: 50,
      trust: 80,
      operating_expenses: 25,
    },
    customers: [
      makeCustomer('cust_a', '+201000000011', { cashbackBalance: 15.17, totalCashbackEarned: 15.17 }),
      makeCustomer('cust_b', '+201000000012', { cashbackBalance: 23.58, totalCashbackEarned: 23.58 }),
    ],
    dealers: [
      { id: 'dlr_1', code: 'DLR1', name: 'Control Dealer', phone: '+201000000099', accountBalance: 200, balance: 200, cashbackBalance: 40, referralWalletBalance: 30, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
    unifiedTxs: [
      { id: 'u1', customerId: 'cust_a', walletType: 'cashback', type: 'earned', amount: 15.17, operationName: 'earned', balanceAfter: 15.17, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'u2', customerId: 'cust_b', walletType: 'cashback', type: 'earned', amount: 23.58, operationName: 'earned', balanceAfter: 23.58, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
  });

  const wd = {
    id: 'WD-REF-082955',
    partyType: 'customer' as const,
    partyId: 'cust_a',
    partyCode: 'CUST_A',
    partyName: 'Test cust_a',
    partyPhone: '+201000000011',
    paymentMethod: 'كاش',
    totalAmount: 15.17,
    recordedBy: 'Test Admin',
    createdAt: '2026-12-17T02:00:00.000Z',
    status: 'completed' as const,
    items: [
      {
        id: 'item_cb_1',
        walletType: 'cashback' as const,
        walletName: 'محفظة الكاش باك',
        amount: 15.17,
        balanceBefore: 15.17,
        balanceAfter: 0,
      },
    ],
  };

  const res: any = db.recordBalanceWithdrawal(wd, adminUser);
  assert.equal(res?.success, true, `Expected withdrawal success, got ${JSON.stringify(res)}`);

  // 1. Raw persisted customer must be 0 (not stale 15.17)
  const rawCustA = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_a');
  const rawCustB = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_b');
  assert.equal(rawCustA.cashbackBalance, 0);
  assert.equal(rawCustB.cashbackBalance, 23.58);

  // 2. Main vault must remain 3489.78 and zero safe_transactions created
  assert.equal(money(db.getVaultBalance()), 3489.78);
  assert.equal(readRaw('SAFE_TRANSACTIONS').length, 0);

  // 3. Cashback treasury must drop 38.75 -> 23.58, other treasuries unchanged
  const treasuries = Object.fromEntries(db.getFinancialTreasuries().map((t: any) => [t.treasuryKind, money(t.balance)]));
  assert.equal(treasuries.cashback, 23.58);
  assert.equal(treasuries.profits, 100);
  assert.equal(treasuries.referrals, 50);
  assert.equal(treasuries.trust, 80);
  assert.equal(treasuries.operating_expenses, 25);

  // 4. w_cashback ledger tx must show 38.75 -> 23.58 (not 23.58 -> 8.41!)
  const wCbTxs = readRaw('STORE_WALLET_TRANSACTIONS').filter((tx: any) => tx.walletId === 'w_cashback');
  assert.equal(wCbTxs.length, 1);
  assert.equal(money(wCbTxs[0].balanceBefore), 38.75);
  assert.equal(money(wCbTxs[0].balanceAfter), 23.58);

  // 5. System wallet summary + dealer untouched
  const wCb = db.getStoreWallets().find((w: any) => w.id === 'w_cashback');
  assert.equal(money(wCb.balance), 23.58);
  const rawDlr = readRaw('DEALERS').find((d: any) => d.id === 'dlr_1');
  assert.equal(rawDlr.accountBalance, 200);
  assert.equal(rawDlr.cashbackBalance, 40);
});

test('B. Reference sale & settlement (JKR-2026-9370 shape): calculateTicketFinancials + complete + closeDistributedShift', () => {
  const calc = calculateTicketFinancials({
    grossSellingPriceEGP: 53,
    commercialDiscountEGP: 0,
    cashbackUsed: 5.82,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    receivedCashEGP: 47.18,
    actualFIFOCostEGP: 43.9425,
    operatingExpensesEGP: 6,
    cashbackEarnedEGP: 0.53,
    referralCommissionEarnedEGP: 0,
  });
  assert.equal(calc.netSaleEGP, 53);
  assert.equal(calc.requiredCashEGP, 47.18);
  assert.equal(calc.approvedSettlementEGP, 53);
  assert.equal(calc.netProfitEGP, 2.53);

  resetState({
    vaultInitialBalance: 0,
    treasuries: { cashback: 23.58 },
    customers: [makeCustomer('cust_9370', '+201000000070', { cashbackBalance: 5.82, totalCashbackEarned: 5.82 })],
    unifiedTxs: [
      { id: 'u_9370', customerId: 'cust_9370', walletType: 'cashback', type: 'earned', amount: 5.82, operationName: 'earned', balanceAfter: 5.82, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
  });

  // Create ticket (new) with 5.82 cashbackUsed + 47.18 cash received
  const ticket = {
    id: 'tkt_9370',
    ticketNumber: 'JKR-2026-9370',
    department: 'customers',
    customerId: 'cust_9370',
    customerName: 'Test cust_9370',
    customerPhone: '+201000000070',
    ticketType: 'regular',
    operationMode: 'direct',
    status: 'new',
    requiredAmount: calc.requiredCashEGP,
    totalProductsAmount: 53,
    receivedAmount: 47.18,
    totalCostAmount: 43.9425,
    fixedCostAmount: 6,
    cashbackEarned: 0.53,
    cashbackPercent: 1,
    referralCommissionEarned: 0,
    referralPercent: 0,
    cashbackUsed: 5.82,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    couponDiscountAmount: 0,
    overpaymentAmount: 0,
    shortageAmount: 0,
    netProfit: calc.netProfitEGP,
    totalProfitMargin: calc.netProfitEGP,
    stockDeducted: true,
    items: [],
    paymentWalletId: 'op_test_wallet',
    paymentWallet: 'Test Operating Wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T02:00:00.000Z',
  };
  db.saveTicket(ticket);

  // Debit customer 5.82 cashback & record 47.18 cash payment
  const cust = db.getCustomerById('cust_9370');
  cust.cashbackBalance = 0;
  db.saveCustomer(cust);
  db.addUnifiedWalletTransaction({
    customerId: 'cust_9370',
    walletType: 'cashback',
    type: 'redeemed',
    amount: 5.82,
    operationName: 'استخدام كاش باك في سداد تذكرة #JKR-2026-9370',
    balanceAfter: 0,
    orderNumber: 'JKR-2026-9370',
  });
  db.debitCashbackFromSystemWallet(5.82, cust.name, 'JKR-2026-9370', false, { before: 5.82, after: 0 });
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 47.18, 'JKR-2026-9370', cust.name, adminUser);

  // Check reserved before close & treasury untouched
  const reservedBefore = calculateReservedTreasuryBalances(db.getTickets());
  assert.equal(reservedBefore.cashback, 5.82);
  assert.equal(db.getTreasuryAvailability('cashback').available, 17.76);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance), 23.58);

  // Complete ticket -> awards 0.53 cashback (and profit is 2.53)
  const completed = db.completeTopUpTicket('tkt_9370', 'Test Admin');
  assert.equal(completed.success, true);

  // Plan & close distributed shift
  const plan = db.getShiftDistributionPlan(['tkt_9370']);
  assert.equal(plan.destinations.goods, 43.94);
  assert.equal(plan.destinations.profits, 2.53);
  assert.equal(plan.destinations.operating_expenses, 6);
  assert.equal(plan.destinations.cashback, 0.53);
  assert.equal(plan.credits.cashback, 5.82);

  const closeRes = db.closeDistributedShift(
    { id: 'shf_9370', ticketIds: ['tkt_9370'], expectedPlan: plan.signature },
    adminUser
  );
  assert.equal(closeRes.success, true, `Shift close failed: ${closeRes.message}`);

  // After close: reception 0, main vault +43.94, profits +2.53, operating +6, cashback treasury 23.58 - 5.82 + 0.53 = 18.29
  const op = db.getStoreWallets().find((w: any) => w.id === 'op_test_wallet');
  assert.equal(money(op.balance), 0);
  assert.equal(money(db.getVaultBalance()), 43.94);
  const tr = Object.fromEntries(db.getFinancialTreasuries().map((t: any) => [t.treasuryKind, money(t.balance)]));
  assert.equal(tr.profits, 2.53);
  assert.equal(tr.operating_expenses, 6);
  assert.equal(tr.cashback, 18.29);

  // Separate out (5.82) and in (0.53) entries on treasury_cashback
  const cbLedger = readRaw('STORE_WALLET_TRANSACTIONS').filter((tx: any) => tx.walletId === 'treasury_cashback');
  assert.equal(cbLedger.some((tx: any) => tx.type === 'withdrawal' && money(tx.amount) === 5.82), true);
  assert.equal(cbLedger.some((tx: any) => tx.type === 'deposit' && money(tx.amount) === 0.53), true);
  assert.equal(calculateReservedTreasuryBalances(db.getTickets()).cashback, 0);
});

test('C. Mixed withdrawal (20 cashback + 30 referral + 50 main) & single-shot cancellation', () => {
  resetState({
    vaultInitialBalance: 500,
    treasuries: { cashback: 40, referrals: 50, trust: 70 },
    customers: [
      makeCustomer('cust_mix', '+201000000022', {
        cashbackBalance: 20,
        totalCashbackEarned: 20,
        referralWalletBalance: 30,
        totalReferralCommissionEarned: 30,
        accountBalance: 50,
        balance: 50,
      }),
    ],
    unifiedTxs: [
      { id: 'um1', customerId: 'cust_mix', walletType: 'cashback', type: 'earned', amount: 20, operationName: 'earned', balanceAfter: 20, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'um2', customerId: 'cust_mix', walletType: 'referral', type: 'commission', amount: 30, operationName: 'commission', balanceAfter: 30, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
  });

  const wd = {
    id: 'WD-MIX-1',
    partyType: 'customer' as const,
    partyId: 'cust_mix',
    partyCode: 'CUST_MIX',
    partyName: 'Test cust_mix',
    partyPhone: '+201000000022',
    paymentMethod: 'كاش',
    totalAmount: 100,
    recordedBy: 'Test Admin',
    createdAt: '2026-12-17T02:00:00.000Z',
    status: 'completed' as const,
    items: [
      { id: 'i_cb', walletType: 'cashback' as const, walletName: 'الكاش باك', amount: 20, balanceBefore: 20, balanceAfter: 0 },
      { id: 'i_rf', walletType: 'referral' as const, walletName: 'الإحالة', amount: 30, balanceBefore: 30, balanceAfter: 0 },
      { id: 'i_mn', walletType: 'main' as const, walletName: 'الأساسية', amount: 50, balanceBefore: 50, balanceAfter: 0 },
    ],
  };

  const res: any = db.recordBalanceWithdrawal(wd, adminUser);
  assert.equal(res?.success, true, JSON.stringify(res));
  assert.equal(money(db.getVaultBalance()), 500);
  const trAfter = Object.fromEntries(db.getFinancialTreasuries().map((t: any) => [t.treasuryKind, money(t.balance)]));
  assert.deepEqual({ cashback: trAfter.cashback, referrals: trAfter.referrals, trust: trAfter.trust }, { cashback: 20, referrals: 20, trust: 20 });

  const rawCustAfter = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_mix');
  assert.equal(rawCustAfter.cashbackBalance, 0);
  assert.equal(rawCustAfter.referralWalletBalance, 0);
  assert.equal(rawCustAfter.accountBalance, 0);
  assert.equal(rawCustAfter.balance, 0);

  // Cancel once
  const cancelRes: any = db.cancelBalanceWithdrawal('WD-MIX-1', 'اختبار عكس', false, adminUser);
  assert.equal(cancelRes?.success, true, JSON.stringify(cancelRes));
  assert.equal(money(db.getVaultBalance()), 500);
  const trRev = Object.fromEntries(db.getFinancialTreasuries().map((t: any) => [t.treasuryKind, money(t.balance)]));
  assert.deepEqual({ cashback: trRev.cashback, referrals: trRev.referrals, trust: trRev.trust }, { cashback: 40, referrals: 50, trust: 70 });

  const rawCustRev = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_mix');
  assert.equal(rawCustRev.cashbackBalance, 20);
  assert.equal(rawCustRev.referralWalletBalance, 30);
  assert.equal(rawCustRev.accountBalance, 50);

  // Second cancel is idempotent no-op
  const txCountBeforeSecondCancel = readRaw('STORE_WALLET_TRANSACTIONS').length;
  db.cancelBalanceWithdrawal('WD-MIX-1', 'تكرار', false, adminUser);
  assert.equal(readRaw('STORE_WALLET_TRANSACTIONS').length, txCountBeforeSecondCancel);
});

test('D. Validation guards reject non-admin, insufficient treasury/reserved balance, duplicate ID, frozen customer, mismatched sum with zero writes', () => {
  resetState({
    vaultInitialBalance: 200,
    treasuries: { cashback: 20 },
    customers: [
      makeCustomer('cust_ok', '+201000000031', { cashbackBalance: 25, totalCashbackEarned: 25 }),
      makeCustomer('cust_frz', '+201000000032', { cashbackBalance: 15, isFrozen: true }),
    ],
  });
  // Reserve 12 from cashback via active new ticket
  db.saveTicket({
    id: 'tkt_res',
    ticketNumber: 'JKR-2026-RES1',
    department: 'customers',
    customerId: 'cust_ok',
    customerName: 'cust_ok',
    customerPhone: '+201000000031',
    status: 'new',
    cashbackUsed: 12,
    requiredAmount: 0,
    totalProductsAmount: 12,
    receivedAmount: 0,
    items: [],
    createdAt: '2026-12-17T01:30:00.000Z',
  });
  assert.equal(db.getTreasuryAvailability('cashback').available, 8);

  const snapshotBefore = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  const baseWd = {
    id: 'WD-GUARD-1',
    partyType: 'customer' as const,
    partyId: 'cust_ok',
    partyCode: 'CUST_OK',
    partyName: 'Test cust_ok',
    partyPhone: '+201000000031',
    totalAmount: 10,
    recordedBy: 'Test',
    createdAt: '2026-12-17T02:00:00.000Z',
    status: 'completed' as const,
    items: [{ id: 'g1', walletType: 'cashback' as const, walletName: 'CB', amount: 10, balanceBefore: 25, balanceAfter: 15 }],
  };

  // Non-admin rejected
  const rNonAdmin: any = db.recordBalanceWithdrawal(structuredClone(baseWd), cashierUser);
  assert.equal(rNonAdmin?.success, false);
  // Exceeds available (10 > 8 available after 12 reserved)
  const rReserved: any = db.recordBalanceWithdrawal(structuredClone(baseWd), adminUser);
  assert.equal(rReserved?.success, false);
  // Frozen customer rejected
  const rFrozen: any = db.recordBalanceWithdrawal(
    { ...structuredClone(baseWd), id: 'WD-GUARD-FRZ', partyId: 'cust_frz', partyPhone: '+201000000032', totalAmount: 5, items: [{ id: 'g2', walletType: 'cashback', walletName: 'CB', amount: 5, balanceBefore: 15, balanceAfter: 10 }] },
    adminUser
  );
  assert.equal(rFrozen?.success, false);
  // Mismatched totalAmount rejected
  const rMismatch: any = db.recordBalanceWithdrawal({ ...structuredClone(baseWd), totalAmount: 5 }, adminUser);
  assert.equal(rMismatch?.success, false);

  assert.deepEqual(Array.from(cache.entries()), Array.from(snapshotBefore.entries()));
});

test('E. 100-unit sale matrix & edge cases (0 vs undefined receivedCash, commercial discount, shortage, overpayment, loss)', () => {
  const base = {
    grossSellingPriceEGP: 100,
    actualFIFOCostEGP: 70,
    operatingExpensesEGP: 5,
    cashbackEarnedEGP: 2,
    referralCommissionEarnedEGP: 3,
  };

  // 100% cash, partial cashback, referral, trust, mixed, 100% credits -> all profit 20
  assert.equal(calculateTicketFinancials({ ...base, receivedCashEGP: 100 }).netProfitEGP, 20);
  assert.equal(calculateTicketFinancials({ ...base, cashbackUsed: 40, receivedCashEGP: 60 }).netProfitEGP, 20);
  assert.equal(calculateTicketFinancials({ ...base, referralBalanceUsed: 30, receivedCashEGP: 70 }).netProfitEGP, 20);
  assert.equal(calculateTicketFinancials({ ...base, accountBalanceUsed: 50, receivedCashEGP: 50 }).netProfitEGP, 20);
  assert.equal(calculateTicketFinancials({ ...base, cashbackUsed: 20, referralBalanceUsed: 30, accountBalanceUsed: 25, receivedCashEGP: 25 }).netProfitEGP, 20);
  assert.equal(calculateTicketFinancials({ ...base, cashbackUsed: 100, receivedCashEGP: 0 }).netProfitEGP, 20);

  // undefined vs 0 cash when credits < netSale
  const omitCash = calculateTicketFinancials({ ...base, cashbackUsed: 20 });
  assert.equal(omitCash.effectiveReceivedCashEGP, 80);
  assert.equal(omitCash.shortageEGP, 0);
  assert.equal(omitCash.netProfitEGP, 20);

  const zeroCash = calculateTicketFinancials({ ...base, cashbackUsed: 20, receivedCashEGP: 0 });
  assert.equal(zeroCash.effectiveReceivedCashEGP, 0);
  assert.equal(zeroCash.shortageEGP, 80);
  assert.equal(zeroCash.approvedSettlementEGP, 20);

  // Commercial discount reduces netSale & profit
  const disc = calculateTicketFinancials({ ...base, commercialDiscountEGP: 10, cashbackUsed: 20, receivedCashEGP: 70 });
  assert.equal(disc.netSaleEGP, 90);
  assert.equal(disc.requiredCashEGP, 70);
  assert.equal(disc.netProfitEGP, 10);

  // Overpayment keeps settlement capped at netSale, excess in overpaymentEGP
  const over = calculateTicketFinancials({ ...base, cashbackUsed: 20, receivedCashEGP: 95 });
  assert.equal(over.overpaymentEGP, 15);
  assert.equal(over.approvedSettlementEGP, 100);
  assert.equal(over.netProfitEGP, 20);

  // Genuine negative loss preserved
  const loss = calculateTicketFinancials({
    grossSellingPriceEGP: 50,
    actualFIFOCostEGP: 60,
    operatingExpensesEGP: 5,
    receivedCashEGP: 50,
  });
  assert.equal(loss.netProfitEGP, -15);
});

test('F. 500 seeded randomized real operations preserve non-negative treasuries, reservation floor, profile-ledger parity, and exact cash oracle at every step', () => {
  let seed = 20261217;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const custs = Array.from({ length: 5 }, (_, i) =>
    makeCustomer(`cust_s${i}`, `+20100000010${i}`, {
      cashbackBalance: 80,
      totalCashbackEarned: 80,
      referralWalletBalance: 80,
      totalReferralCommissionEarned: 80,
      accountBalance: 80,
      balance: 80,
    })
  );
  const unifiedInit = custs.flatMap((c) => [
    { id: `init_cb_${c.id}`, customerId: c.id, walletType: 'cashback', type: 'earned', amount: 80, operationName: 'seed', balanceAfter: 80, createdAt: '2026-12-17T00:00:00.000Z' },
    { id: `init_rf_${c.id}`, customerId: c.id, walletType: 'referral', type: 'commission', amount: 80, operationName: 'seed', balanceAfter: 80, createdAt: '2026-12-17T00:00:00.000Z' },
  ]);
  resetState({
    vaultInitialBalance: 500,
    treasuries: { cashback: 450, referrals: 450, trust: 450, profits: 100, operating_expenses: 50 },
    customers: custs,
    unifiedTxs: unifiedInit,
  });

  const computePhysicalCash = () => {
    const walletsSum = db.getStoreWallets()
      .filter((w: any) => !w.isSystemWallet)
      .reduce((s: number, w: any) => s + Number(w.balance || 0), 0);
    return money(db.getVaultBalance() + walletsSum);
  };
  let oracleCash = computePhysicalCash();

  const counters = {
    totalOps: 0,
    skipped: 0,
    withdrawalsSucceeded: 0,
    rejectionsVerified: 0,
    cancellationsSucceeded: 0,
    ticketsCompleted: 0,
    shiftsClosed: 0,
  };

  const activeWdIds: string[] = [];

  const createAndCompleteTicket = (step: number, cust: any) => {
    const wantCb = rand() < 0.45 && (cust.cashbackBalance || 0) >= 4 ? 4 : 0;
    const funded = wantCb > 0 && db.validateCreditUsageFunding({
      cashbackUsed: wantCb,
      referralBalanceUsed: 0,
      accountBalanceUsed: 0,
      isReservation: false,
      isDealer: false,
    }).allowed;
    const cbUse = funded ? wantCb : 0;
    const gross = 50;
    const cash = money(gross - cbUse);
    const tktId = `tkt_seed_${step}`;
    const calc = calculateTicketFinancials({
      grossSellingPriceEGP: gross,
      cashbackUsed: cbUse,
      receivedCashEGP: cash,
      actualFIFOCostEGP: 35,
      operatingExpensesEGP: 4,
      cashbackEarnedEGP: 1.5,
    });
    if (cbUse > 0) {
      const freshC = db.getCustomerById(cust.id);
      freshC.cashbackBalance = money(freshC.cashbackBalance - cbUse);
      db.saveCustomer(freshC);
      db.addUnifiedWalletTransaction({
        customerId: cust.id,
        walletType: 'cashback',
        type: 'redeemed',
        amount: cbUse,
        operationName: `seed use #${tktId}`,
        balanceAfter: freshC.cashbackBalance,
        orderNumber: tktId,
      });
    }
    db.saveTicket({
      id: tktId,
      ticketNumber: tktId,
      department: 'customers',
      customerId: cust.id,
      customerName: cust.name,
      customerPhone: cust.phone,
      ticketType: 'regular',
      operationMode: 'direct',
      status: 'new',
      requiredAmount: calc.requiredCashEGP,
      totalProductsAmount: gross,
      receivedAmount: cash,
      totalCostAmount: 35,
      fixedCostAmount: 4,
      cashbackEarned: 1.5,
      cashbackPercent: 3,
      referralCommissionEarned: 0,
      referralPercent: 0,
      cashbackUsed: cbUse,
      referralBalanceUsed: 0,
      accountBalanceUsed: 0,
      netProfit: calc.netProfitEGP,
      totalProfitMargin: calc.netProfitEGP,
      stockDeducted: true,
      items: [],
      paymentWalletId: 'op_test_wallet',
      paymentWallet: 'Test Operating Wallet',
      paymentWalletNumberId: 'op_line_1',
      createdAt: `2026-12-17T02:${String(Math.floor(step / 60)).padStart(2, '0')}:${String(step % 60).padStart(2, '0')}.000Z`,
    });
    if (cash > 0) {
      const rec = db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', cash, tktId, cust.name, adminUser);
      assert.equal(rec.success, true, `Receiving payment failed at step ${step}: ${rec.message}`);
      oracleCash = money(oracleCash + cash);
    }
    const comp = db.completeTopUpTicket(tktId, 'Seed Test');
    assert.equal(comp.success, true, `Ticket completion failed at step ${step}: ${comp.message}`);
    counters.ticketsCompleted += 1;
  };

  for (let step = 0; step < 500; step++) {
    const custList = db.getCustomers();
    const cust = custList[Math.floor(rand() * custList.length)];
    assert.ok(cust, `Step ${step} failed to resolve customer`);

    const roll = rand();
    const pendingIds = db.getTickets().filter((t: any) => t.status === 'completed' && !t.shiftSettlementId).map((t: any) => t.id);

    if (roll < 0.08) {
      // Intentional rejected withdrawal (exceeds customer balance OR non-admin) -> assert zero cache mutation
      const wt = (['cashback', 'referral', 'main'] as const)[Math.floor(rand() * 3)];
      const bal = money(wt === 'cashback' ? (cust.cashbackBalance || 0) : wt === 'referral' ? (cust.referralWalletBalance || 0) : (cust.accountBalance || 0));
      const snap = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
      const badAmt = money(bal + 25);
      const rej: any = db.recordBalanceWithdrawal(
        {
          id: `WD-REJ-${step}`,
          partyType: 'customer',
          partyId: cust.id,
          partyCode: cust.code,
          partyName: cust.name,
          partyPhone: cust.phone,
          totalAmount: badAmt,
          recordedBy: 'Seed Test',
          createdAt: '2026-12-17T02:00:00.000Z',
          status: 'completed',
          items: [{ id: `it_rej_${step}`, walletType: wt, walletName: wt, amount: badAmt, balanceBefore: bal, balanceAfter: money(bal - badAmt) }],
        },
        adminUser
      );
      assert.equal(rej?.success, false, `Expected over-withdrawal to fail at step ${step}`);
      assert.deepEqual(Array.from(cache.entries()), Array.from(snap.entries()), `Rejected withdrawal mutated cache at step ${step}`);
      counters.rejectionsVerified += 1;
      counters.totalOps += 1;
    } else if (roll < 0.36) {
      // Valid withdrawal across wallet types with available balance & treasury liquidity
      const candidates = (['cashback', 'referral', 'main'] as const).map((wt) => {
        const bal = money(wt === 'cashback' ? (cust.cashbackBalance || 0) : wt === 'referral' ? (cust.referralWalletBalance || 0) : (cust.accountBalance || 0));
        const tKind = wt === 'cashback' ? 'cashback' : wt === 'referral' ? 'referrals' : 'trust';
        const avail = db.getTreasuryAvailability(tKind).available;
        return { wt, bal, maxAmt: money(Math.min(bal, avail, 12)) };
      }).filter((c) => c.maxAmt >= 1);

      if (candidates.length > 0) {
        const pick = candidates[Math.floor(rand() * candidates.length)];
        const amt = money(Math.min(pick.maxAmt, 1 + Math.floor(rand() * Math.floor(pick.maxAmt))));
        const id = `WD-SEED-${step}`;
        const r: any = db.recordBalanceWithdrawal(
          {
            id,
            partyType: 'customer',
            partyId: cust.id,
            partyCode: cust.code,
            partyName: cust.name,
            partyPhone: cust.phone,
            totalAmount: amt,
            recordedBy: 'Seed Test',
            createdAt: '2026-12-17T02:00:00.000Z',
            status: 'completed',
            items: [{ id: `it_${step}`, walletType: pick.wt, walletName: pick.wt, amount: amt, balanceBefore: pick.bal, balanceAfter: money(pick.bal - amt) }],
          },
          adminUser
        );
        assert.equal(r?.success, true, `Valid withdrawal ${id} failed at step ${step}: ${r?.message}`);
        activeWdIds.push(id);
        oracleCash = money(oracleCash - amt);
        counters.withdrawalsSucceeded += 1;
        counters.totalOps += 1;
      } else {
        createAndCompleteTicket(step, cust);
        counters.totalOps += 1;
      }
    } else if (roll < 0.52 && activeWdIds.length > 0) {
      // Cancel an active completed withdrawal
      const idx = Math.floor(rand() * activeWdIds.length);
      const pickId = activeWdIds.splice(idx, 1)[0];
      const existingWd = db.getBalanceWithdrawals().find((w: any) => w.id === pickId);
      const cr: any = db.cancelBalanceWithdrawal(pickId, 'seed cancel', false, adminUser);
      assert.equal(cr?.success, true, `Cancellation of ${pickId} failed at step ${step}: ${cr?.message}`);
      oracleCash = money(oracleCash + Number(existingWd.totalAmount));
      counters.cancellationsSucceeded += 1;
      counters.totalOps += 1;
    } else if (roll < 0.72 && pendingIds.length > 0) {
      // Close pending completed shift (zero net cash change)
      const plan = db.getShiftDistributionPlan(pendingIds);
      const closeRes = db.closeDistributedShift({ id: `shf_seed_${step}`, ticketIds: pendingIds, expectedPlan: plan.signature }, adminUser);
      assert.equal(closeRes.success, true, `Shift close failed at step ${step}: ${closeRes.message}`);
      counters.shiftsClosed += 1;
      counters.totalOps += 1;
    } else {
      // Ticket sale + receipt + completion
      createAndCompleteTicket(step, cust);
      counters.totalOps += 1;
    }

    // Per-step invariants across ALL 500 operations
    assert.equal(computePhysicalCash(), oracleCash, `Cash conservation broken at step ${step}: physical=${computePhysicalCash()} vs oracle=${oracleCash}`);
    const reservedNow = calculateReservedTreasuryBalances(db.getTickets());
    for (const t of db.getFinancialTreasuries()) {
      assert.ok(money(t.balance) >= 0, `Treasury ${t.id} went negative at step ${step}: ${t.balance}`);
      if (t.treasuryKind === 'cashback' || t.treasuryKind === 'referrals' || t.treasuryKind === 'trust') {
        assert.ok(money(t.balance) >= money(reservedNow[t.treasuryKind]), `Treasury ${t.id}=${t.balance} breached reserved=${reservedNow[t.treasuryKind]} at step ${step}`);
      }
    }
    const rawCusts = readRaw('CUSTOMERS');
    const computedCusts = db.getCustomers(true);
    for (const c of computedCusts) {
      const rawC = rawCusts.find((x: any) => x.id === c.id);
      assert.equal(money(rawC.cashbackBalance || 0), money(c.cashbackBalance || 0), `Step ${step} raw vs computed cashback mismatch for ${c.id}`);
      assert.equal(money(rawC.referralWalletBalance || 0), money(c.referralWalletBalance || 0), `Step ${step} raw vs computed referral mismatch for ${c.id}`);
      assert.equal(money(rawC.accountBalance || 0), money(c.accountBalance || 0), `Step ${step} raw vs computed main mismatch for ${c.id}`);
    }
  }

  console.log('SEEDED_500_COUNTERS:', JSON.stringify(counters));
  assert.equal(counters.skipped, 0);
  assert.equal(counters.totalOps, 500);
  assert.ok(counters.withdrawalsSucceeded >= 80, `Expected >=80 withdrawals, got ${counters.withdrawalsSucceeded}`);
  assert.ok(counters.cancellationsSucceeded >= 30, `Expected >=30 cancellations, got ${counters.cancellationsSucceeded}`);
  assert.ok(counters.ticketsCompleted >= 100, `Expected >=100 tickets completed, got ${counters.ticketsCompleted}`);
  assert.ok(counters.shiftsClosed >= 30, `Expected >=30 shifts closed, got ${counters.shiftsClosed}`);
});

test('G. Review Defect 1: shift distribution strictly matches designated operating wallet & ticket receipt without sweeping unrelated wallets', () => {
  const unrelatedOp = {
    id: 'op_unrelated',
    name: 'Unrelated Op',
    type: 'operating',
    currency: 'EGP',
    balance: 10,
    allowWithdrawal: true,
    numbers: [{ id: 'op_unr_1', phoneNumber: '01088880001', currentBalance: 10, isPrimary: true, status: 'active' }],
  };
  resetState({
    treasuries: { cashback: 20 },
    operatingBalance: 0,
    customers: [makeCustomer('cust_g', '+201000000061')],
    extraWallets: [unrelatedOp],
  });

  // 1) Completed ticket pointing to op_test_wallet with receivedAmount=4, but NO receipt deposit -> must reject & keep op_unrelated=10
  db.saveTicket({
    id: 'tkt_def1_fail',
    ticketNumber: 'JKR-DEF1-FAIL',
    department: 'customers',
    customerId: 'cust_g',
    customerName: 'Cust G',
    customerPhone: '+201000000061',
    status: 'completed',
    requiredAmount: 4,
    totalProductsAmount: 4,
    receivedAmount: 4,
    totalCostAmount: 3,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    netProfit: 1,
    totalProfitMargin: 1,
    items: [],
    paymentWalletId: 'op_test_wallet',
    paymentWallet: 'Test Operating Wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T03:00:00.000Z',
  });

  assert.throws(() => db.getShiftDistributionPlan(['tkt_def1_fail']));
  const badClose = db.closeDistributedShift({ id: 'shf_def1_fail', ticketIds: ['tkt_def1_fail'] }, adminUser);
  assert.equal(badClose.success, false);
  assert.equal(db.getStoreWallets().find((w: any) => w.id === 'op_unrelated').balance, 10);

  // 2) Ticket with genuine 4 EGP receipt on op_test_wallet closes cleanly and leaves op_unrelated untouched at 10
  db.saveTicket({
    id: 'tkt_def1_ok',
    ticketNumber: 'JKR-DEF1-OK',
    department: 'customers',
    customerId: 'cust_g',
    customerName: 'Cust G',
    customerPhone: '+201000000061',
    status: 'completed',
    requiredAmount: 4,
    totalProductsAmount: 4,
    receivedAmount: 4,
    totalCostAmount: 3,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    netProfit: 1,
    totalProfitMargin: 1,
    items: [],
    paymentWalletId: 'op_test_wallet',
    paymentWallet: 'Test Operating Wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T03:01:00.000Z',
  });
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 4, 'JKR-DEF1-OK', 'Cust G', adminUser);
  const plan = db.getShiftDistributionPlan(['tkt_def1_ok']);
  assert.equal(plan.sources.op_test_wallet, 4);
  assert.equal(plan.sources.op_unrelated, undefined);
  const okClose = db.closeDistributedShift({ id: 'shf_def1_ok', ticketIds: ['tkt_def1_ok'], expectedPlan: plan.signature }, adminUser);
  assert.equal(okClose.success, true, okClose.message);
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'op_test_wallet').balance), 0);
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'op_unrelated').balance), 10);
  assert.equal(money(db.getVaultBalance()), 3);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 1);
});

test('H. Review Defect 2: validateCreditUsageFunding & closeDistributedShift protect other tickets reserved treasury funds', () => {
  resetState({
    treasuries: { cashback: 10 },
    operatingBalance: 0,
    customers: [
      makeCustomer('cust_d2_a', '+201000000071', { cashbackBalance: 14 }),
      makeCustomer('cust_d2_b', '+201000000072', { cashbackBalance: 20 }),
    ],
    unifiedTxs: [
      { id: 'u_d2_earn', customerId: 'cust_d2_a', walletType: 'cashback', type: 'earned', amount: 20, operationName: 'earned', balanceAfter: 20, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'u_d2_redeem', customerId: 'cust_d2_a', walletType: 'cashback', type: 'redeemed', amount: 6, operationName: 'redeemed', balanceAfter: 14, ticketId: 'tkt_d2_1', orderNumber: 'JKR-D2-1', createdAt: '2026-12-17T02:59:00.000Z' },
    ],
  });

  db.saveTicket({
    id: 'tkt_d2_1',
    ticketNumber: 'JKR-D2-1',
    department: 'customers',
    customerId: 'cust_d2_a',
    customerName: 'A',
    customerPhone: '+201000000071',
    status: 'completed',
    requiredAmount: 4,
    totalProductsAmount: 10,
    receivedAmount: 4,
    totalCostAmount: 8,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    cashbackUsed: 6,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    netProfit: 2,
    totalProfitMargin: 2,
    items: [],
    paymentWalletId: 'op_test_wallet',
    paymentWallet: 'Test Operating Wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T03:00:00.000Z',
  });
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 4, 'tkt_d2_1', 'A', adminUser);

  // Remaining available in treasury_cashback is 10 - 6 = 4 -> requesting 6 fails
  const check6 = db.validateCreditUsageFunding({
    cashbackUsed: 6,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    isReservation: false,
    isDealer: false,
  });
  assert.equal(check6.allowed, false);

  // Add second ticket using 4 cashback (status 'new') -> reserved=4, then drop treasury_cashback to 8 so closing tkt_d2_1 (needs 6) leaves 2 < 4
  db.saveTicket({
    id: 'tkt_d2_2',
    ticketNumber: 'JKR-D2-2',
    department: 'customers',
    customerId: 'cust_d2_b',
    customerName: 'B',
    customerPhone: '+201000000072',
    status: 'new',
    requiredAmount: 0,
    totalProductsAmount: 4,
    receivedAmount: 0,
    totalCostAmount: 3,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    cashbackUsed: 4,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    netProfit: 1,
    totalProfitMargin: 1,
    items: [],
    createdAt: '2026-12-17T03:05:00.000Z',
  });
  const ws = readRaw('STORE_WALLETS');
  ws.find((w: any) => w.id === 'treasury_cashback').balance = 8;
  put('STORE_WALLETS', ws);

  assert.throws(() => db.getShiftDistributionPlan(['tkt_d2_1']));
  const res = db.closeDistributedShift({ id: 'shf_d2_fail', ticketIds: ['tkt_d2_1'] }, adminUser);
  assert.equal(res.success, false);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance), 8);
});

test('I. V3.1 matrix: transferTreasuryFunds (172.47 profits), dealer isolation, and legacy safe withdrawal cancellation', () => {
  // 1) transferTreasuryFunds('treasury_profits', 172.47)
  const wProfits = {
    id: 'w_profits',
    name: 'محفظة الأرباح',
    type: 'system',
    isSystemWallet: true,
    currency: 'EGP',
    balance: 200,
  };
  resetState({
    vaultInitialBalance: 100,
    treasuries: { profits: 200 },
    customers: [makeCustomer('cust_trf', '+201000000081')],
    extraWallets: [wProfits],
  });
  db.saveTicket({
    id: 'tkt_prof_src',
    ticketNumber: 'JKR-PROF-SRC',
    department: 'customers',
    customerId: 'cust_trf',
    customerName: 'Prof',
    customerPhone: '+201000000081',
    status: 'completed',
    shiftSettlementId: 'shf_already',
    requiredAmount: 300,
    totalProductsAmount: 300,
    receivedAmount: 300,
    totalCostAmount: 100,
    fixedCostAmount: 0,
    netProfit: 200,
    totalProfitMargin: 200,
    items: [],
    createdAt: '2026-12-17T01:00:00.000Z',
  });
  const trfRes = db.transferTreasuryFunds('treasury_profits', 172.47, 'TRF-P1', adminUser, 'سحب أرباح');
  assert.equal(trfRes.success, true, trfRes.message);
  assert.equal(money(db.getVaultBalance()), 272.47);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 27.53);
  const wProfitWithdrawal = readRaw('STORE_WALLET_TRANSACTIONS').find((tx: any) => tx.walletId === 'w_profits' && tx.referenceNumber === 'TRF-P1');
  assert.ok(wProfitWithdrawal);
  assert.equal(money(wProfitWithdrawal.amount), 172.47);
  assert.equal(money(wProfitWithdrawal.balanceAfter), 27.53);

  // 2) Dealer isolation: dealer ticket & dealer withdrawal never touch customer treasuries
  resetState({
    vaultInitialBalance: 300,
    treasuries: { cashback: 100, referrals: 100, trust: 100 },
    dealers: [
      {
        id: 'dlr_1',
        code: 'DLR1',
        name: 'Dealer One',
        phone: '+201000000091',
        status: 'active',
        cashbackBalance: 30,
        referralWalletBalance: 20,
        accountBalance: 40,
        balance: 40,
      },
    ],
  });
  put('DEALER_WALLETS', [
    { id: 'mw_cashback', name: 'كاش باك التجار', systemType: 'cashback', balance: 50, currency: 'EGP' },
    { id: 'mw_referrals', name: 'إحالة التجار', systemType: 'referrals', balance: 50, currency: 'EGP' },
  ]);
  put('DEALER_TICKETS', [
    { id: 'dtkt_1', ticketNumber: 'DLR-1', department: 'dealers', status: 'new', cashbackUsed: 15, createdAt: '2026-12-17T02:00:00.000Z' },
  ]);
  assert.equal(calculateReservedTreasuryBalances(db.getTickets()).cashback, 0);
  assert.equal(
    db.validateCreditUsageFunding({
      cashbackUsed: 1000,
      referralBalanceUsed: 0,
      accountBalanceUsed: 0,
      isReservation: false,
      isDealer: true,
    }).allowed,
    true
  );
  db.recordDealerBalanceWithdrawal(
    {
      id: 'WD-DLR-1',
      partyType: 'dealer',
      partyId: 'dlr_1',
      partyCode: 'DLR1',
      partyName: 'Dealer One',
      partyPhone: '+201000000091',
      totalAmount: 30,
      recordedBy: 'Test Admin',
      createdAt: '2026-12-17T03:00:00.000Z',
      status: 'completed',
      items: [{ id: 'di1', walletType: 'main', walletName: 'الأساسية', amount: 30, balanceBefore: 40, balanceAfter: 10 }],
    },
    adminUser
  );
  const custTreasuries = Object.fromEntries(db.getFinancialTreasuries().map((t: any) => [t.treasuryKind, money(t.balance)]));
  assert.deepEqual({ cb: custTreasuries.cashback, rf: custTreasuries.referrals, tr: custTreasuries.trust }, { cb: 100, rf: 100, tr: 100 });

  // 3) Legacy safe-based withdrawal cancellation: 0 or 2 matches rejected, exact 1 match succeeds
  const makeLegacyWd = (id: string, amt: number) => ({
    id,
    partyType: 'customer',
    partyId: 'cust_leg',
    partyCode: 'CLEG',
    partyName: 'Legacy Cust',
    partyPhone: '+201000000099',
    totalAmount: amt,
    recordedBy: 'Legacy',
    createdAt: '2026-12-17T01:00:00.000Z',
    status: 'completed',
    items: [{ id: `li_${id}`, walletType: 'main', walletName: 'الأساسية', amount: amt, balanceBefore: 100, balanceAfter: money(100 - amt) }],
  });
  resetState({
    vaultInitialBalance: 200,
    customers: [makeCustomer('cust_leg', '+201000000099', { accountBalance: 60, balance: 60 })],
  });
  put('BALANCE_WITHDRAWALS', [makeLegacyWd('WD-LEG-0', 25), makeLegacyWd('WD-LEG-2', 25), makeLegacyWd('WD-LEG-1', 40)]);
  put('SAFE_TRANSACTIONS', [
    { id: 's2a', type: 'cash_out', category: 'expense', amount: 25, referenceId: 'WD-LEG-2', description: 'ambiguous a', performedBy: 'Admin', createdAt: '2026-12-17T01:00:00.000Z' },
    { id: 's2b', type: 'cash_out', category: 'expense', amount: 25, referenceId: 'WD-LEG-2', description: 'ambiguous b', performedBy: 'Admin', createdAt: '2026-12-17T01:01:00.000Z' },
    { id: 's1', type: 'cash_out', category: 'expense', amount: 40, referenceId: 'WD-LEG-1', description: 'unique legacy', performedBy: 'Admin', createdAt: '2026-12-17T01:02:00.000Z' },
  ]);
  assert.equal(money(db.getVaultBalance()), 110); // 200 initial - 25 (s2a) - 25 (s2b) - 40 (s1)
  assert.equal(db.cancelBalanceWithdrawal('WD-LEG-0', 'no match', false, adminUser).success, false);
  assert.equal(db.cancelBalanceWithdrawal('WD-LEG-2', 'ambiguous match', false, adminUser).success, false);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_leg').accountBalance, 60);
  assert.equal(money(db.getVaultBalance()), 110);

  const legOk = db.cancelBalanceWithdrawal('WD-LEG-1', 'valid legacy cancel', false, adminUser);
  assert.equal(legOk.success, true, legOk.message);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_leg').accountBalance, 100);
  assert.equal(money(db.getVaultBalance()), 150); // 110 + 40 cash_in from cancelling WD-LEG-1
});

test('R2: receipt ownership uses ticket IDs even if display numbers collide', () => {
  const a = {
    id: 'ticket-a', ticketNumber: 'JKR-DUP', status: 'completed',
    paymentWalletId: 'op', receivedAmount: 10, totalCostAmount: 8, netProfit: 2,
    createdAt: '2026-12-17T00:00:00Z',
  } as Parameters<typeof buildShiftDistribution>[0][number];
  const b = { ...a, id: 'ticket-b' };
  const wallet = { id: 'op', name: 'Operating', type: 'operating', currency: 'EGP', balance: 10 } as Parameters<typeof buildShiftDistribution>[2][number];
  const receipt = {
    id: 'receipt-a', walletId: wallet.id, type: 'deposit', currency: 'EGP', amount: 10,
    sourceType: 'ticket', sourceTicketId: a.id, sourceTicketNumber: a.ticketNumber,
  } as Parameters<typeof buildShiftDistribution>[3][number];
  const bothWallet = { ...wallet, balance: 20 };
  const receiptB = { ...receipt, id: 'receipt-b', sourceTicketId: b.id };
  assert.throws(() => buildShiftDistribution([a, b], [b.id], [wallet], [receipt]), /إيصال/);
  assert.throws(() => buildShiftDistribution([a, b], [a.id, b.id], [bothWallet], [receipt]), /إيصال/);
  assert.deepEqual(buildShiftDistribution([a, b], [a.id, b.id], [bothWallet], [receipt, receiptB]).sources, { op: 20 });
  const legacy = { ...receipt, sourceTicketId: undefined };
  assert.deepEqual(buildShiftDistribution([a], [a.id], [wallet], [legacy]).sources, { op: 10 });
  assert.throws(() => buildShiftDistribution([a, { ...b, shiftSettlementId: 'closed' }], [a.id], [wallet], [legacy]), /إيصال/);
  assert.throws(() => buildShiftDistribution(
    [{ ...a, ticketNumber: '' }], [a.id], [wallet], [{ ...legacy, sourceTicketNumber: undefined }]),
    /إيصال/
  );

  const twoLines = {
    ...bothWallet, numbers: [
      { id: 'line-a', phoneNumber: '0101', currentBalance: 10 },
      { id: 'line-b', phoneNumber: '0102', currentBalance: 10 },
    ],
  } as typeof wallet;
  const onA = { ...a, paymentWalletNumberId: 'line-a' };
  const onB = { ...b, paymentWalletNumberId: 'line-b' };
  const receiptOnA = { ...receipt, walletNumberId: 'line-a' };
  const receiptOnB = { ...receiptB, receivingPhoneNumber: '0102' };
  const wrongLines = { ...twoLines, balance: 10, numbers: twoLines.numbers!.map(line => ({
    ...line, currentBalance: line.id === 'line-b' ? 10 : 0,
  })) };
  const before = structuredClone(wrongLines);
  assert.throws(() => buildShiftDistribution([onA], [a.id], [wrongLines], [receiptOnA]), /رصيد خط/);
  assert.deepEqual(wrongLines, before);
  assert.throws(() => buildShiftDistribution([onA], [a.id], [wrongLines], [receipt]), /خط تحصيل/);
  assert.deepEqual(buildShiftDistribution([onA, onB], [a.id, b.id], [twoLines], [
    { ...receiptOnA, amount: 6 }, { ...receiptOnA, id: 'receipt-a-2', amount: 4 }, receiptOnB,
  ]).sources, { op: 20 });
});

test('J. Finding 1: receipt correction (reduce, increase, line-move, replay, non-correction guard) keeps shift close consistent', () => {
  const op2Lines = {
    id: 'op_f1',
    name: 'Op F1',
    type: 'operating',
    currency: 'EGP',
    balance: 100,
    allowWithdrawal: true,
    numbers: [
      { id: 'ln_1', phoneNumber: '01010000001', currentBalance: 100, isPrimary: true, status: 'active' },
      { id: 'ln_2', phoneNumber: '01010000002', currentBalance: 0, isPrimary: false, status: 'active' },
    ],
  };
  resetState({
    vaultInitialBalance: 0,
    treasuries: { profits: 0, cashback: 10 },
    customers: [makeCustomer('cust_j', '+201000000201')],
    extraWallets: [op2Lines],
  });
  // Drop default op_test_wallet so only op_f1 exists for this test
  put('STORE_WALLETS', readRaw('STORE_WALLETS').filter((w: any) => w.id !== 'op_test_wallet'));

  const baseTicket = {
    id: 'tkt_f1_1',
    ticketNumber: 'JKR-F1-1',
    department: 'customers',
    customerId: 'cust_j',
    customerName: 'Cust J',
    customerPhone: '+201000000201',
    status: 'completed',
    requiredAmount: 100,
    totalProductsAmount: 100,
    receivedAmount: 100,
    totalCostAmount: 70,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    netProfit: 30,
    totalProfitMargin: 30,
    profitSynced: true,
    stockDeducted: true,
    items: [],
    paymentWalletId: 'op_f1',
    paymentWallet: 'Op F1',
    paymentWalletNumberId: 'ln_1',
    paymentReceivedPhone: '01010000001',
    createdAt: '2026-12-17T02:00:00.000Z',
  };
  db.saveTicket(baseTicket);
  put('STORE_WALLET_TRANSACTIONS', [
    {
      id: 'dep_f1_init',
      walletId: 'op_f1',
      walletName: 'Op F1',
      walletNumberId: 'ln_1',
      receivingPhoneNumber: '01010000001',
      type: 'deposit',
      amount: 100,
      currency: 'EGP',
      sourceType: 'ticket',
      sourceTicketId: 'tkt_f1_1',
      sourceTicketNumber: 'JKR-F1-1',
      referenceNumber: 'JKR-F1-1',
      createdAt: '2026-12-17T02:00:00.000Z',
    },
  ]);

  assert.equal(db.getShiftDistributionPlan(['tkt_f1_1']).sources.op_f1, 100);

  // 1) Reduce receivedAmount 100 -> 90 (netProfit 30 -> 20)
  const afterReduce = {
    ...structuredClone(baseTicket),
    receivedAmount: 90,
    shortageAmount: 10,
    netProfit: 20,
    totalProfitMargin: 20,
    historyLog: [{ id: 'hist_f1_reduce', action: 'reduce' }],
  };
  assert.equal(db.reconcileTicketEdit(structuredClone(baseTicket), structuredClone(afterReduce), adminUser).success, true);
  const wAfterReduce = readRaw('STORE_WALLETS').find((w: any) => w.id === 'op_f1');
  assert.equal(wAfterReduce.balance, 90);
  assert.equal(wAfterReduce.numbers.find((n: any) => n.id === 'ln_1').currentBalance, 90);
  const reduceCorrTx = readRaw('STORE_WALLET_TRANSACTIONS').find(
    (tx: any) => tx.walletId === 'op_f1' && tx.receiptAdjustmentType === 'ticket_receipt_correction'
  );
  assert.ok(reduceCorrTx);
  assert.equal(reduceCorrTx.sourceTicketId, 'tkt_f1_1');
  assert.equal(reduceCorrTx.walletNumberId, 'ln_1');
  assert.ok(reduceCorrTx.receiptAdjustmentRef);
  const plan90 = db.getShiftDistributionPlan(['tkt_f1_1']);
  assert.equal(plan90.sources.op_f1, 90);
  assert.deepEqual(plan90.destinations, { goods: 70, profits: 20, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 });

  // 2) Increase receivedAmount 90 -> 110 (requiredAmount 110, netProfit 20 -> 40)
  const prev90 = db.getTicketById('tkt_f1_1');
  const afterIncrease = {
    ...structuredClone(prev90),
    requiredAmount: 110,
    totalProductsAmount: 110,
    receivedAmount: 110,
    shortageAmount: 0,
    overpaymentAmount: 0,
    netProfit: 40,
    totalProfitMargin: 40,
    historyLog: [{ id: 'hist_f1_inc', action: 'inc' }],
  };
  assert.equal(db.reconcileTicketEdit(structuredClone(prev90), structuredClone(afterIncrease), adminUser).success, true);
  assert.equal(readRaw('STORE_WALLETS').find((w: any) => w.id === 'op_f1').balance, 110);
  assert.equal(db.getShiftDistributionPlan(['tkt_f1_1']).sources.op_f1, 110);

  // 3) Move receipt between lines on the same operating wallet (ln_1 -> ln_2)
  const prev110 = db.getTicketById('tkt_f1_1');
  const afterLineMove = {
    ...structuredClone(prev110),
    paymentWalletNumberId: 'ln_2',
    paymentReceivedPhone: '01010000002',
    historyLog: [{ id: 'hist_f1_move', action: 'move' }],
  };
  assert.equal(db.reconcileTicketEdit(structuredClone(prev110), structuredClone(afterLineMove), adminUser).success, true);
  const wAfterMove = readRaw('STORE_WALLETS').find((w: any) => w.id === 'op_f1');
  assert.equal(wAfterMove.balance, 110);
  assert.equal(wAfterMove.numbers.find((n: any) => n.id === 'ln_1').currentBalance, 0);
  assert.equal(wAfterMove.numbers.find((n: any) => n.id === 'ln_2').currentBalance, 110);

  // 4) Replay identical reconcileTicketEdit twice -> zero duplicate entries
  const txSnapBeforeReplay = readRaw('STORE_WALLET_TRANSACTIONS');
  const walletsSnapBeforeReplay = readRaw('STORE_WALLETS');
  db.reconcileTicketEdit(structuredClone(prev110), structuredClone(afterLineMove), adminUser);
  assert.deepEqual(readRaw('STORE_WALLET_TRANSACTIONS'), txSnapBeforeReplay);
  assert.deepEqual(readRaw('STORE_WALLETS'), walletsSnapBeforeReplay);

  // 5) Non-correction withdrawal must NEVER be subtracted by shiftDistribution
  const badTxs = [
    ...readRaw('STORE_WALLET_TRANSACTIONS'),
    {
      id: 'bad_manual_wd',
      walletId: 'op_f1',
      walletName: 'Op F1',
      walletNumberId: 'ln_2',
      type: 'withdrawal',
      amount: 15,
      currency: 'EGP',
      sourceType: 'manual_withdrawal',
      sourceTicketId: 'tkt_f1_1',
      createdAt: '2026-12-17T03:00:00.000Z',
    },
  ];
  assert.equal(
    buildShiftDistribution([db.getTicketById('tkt_f1_1')], ['tkt_f1_1'], readRaw('STORE_WALLETS'), badTxs).sources.op_f1,
    110
  );
  // Untagged ticket withdrawal must NOT reduce receipt either -> subtracting it would drop receipt below 110, so leaving at 110 keeps opening check working; verify untagged withdrawal isn't subtracted even when ticket expected=95!
  const untaggedWd = {
    id: 'bad_untagged_wd',
    walletId: 'op_f1',
    walletName: 'Op F1',
    walletNumberId: 'ln_2',
    type: 'withdrawal',
    amount: 15,
    currency: 'EGP',
    sourceType: 'ticket',
    sourceTicketId: 'tkt_f1_1',
    createdAt: '2026-12-17T03:00:00.000Z',
  };
  assert.throws(
    () => buildShiftDistribution(
      [{ ...db.getTicketById('tkt_f1_1'), receivedAmount: 95, overpaymentAmount: 0, netProfit: 25 }],
      ['tkt_f1_1'],
      readRaw('STORE_WALLETS'),
      [...readRaw('STORE_WALLET_TRANSACTIONS'), untaggedWd]
    ),
    /لا يوجد إيصال تحصيل مطابق/
  );

  // Clean close after line move succeeds & zeroes both lines
  const closePlan = db.getShiftDistributionPlan(['tkt_f1_1']);
  const closeRes = db.closeDistributedShift({ id: 'shf_f1_ok', ticketIds: ['tkt_f1_1'], expectedPlan: closePlan.signature }, adminUser);
  assert.equal(closeRes.success, true, closeRes.message);
  const wClosed = readRaw('STORE_WALLETS').find((w: any) => w.id === 'op_f1');
  assert.equal(wClosed.balance, 0);
  assert.equal(wClosed.numbers.every((n: any) => n.currentBalance === 0), true);
});

test('K. Finding 2: dealer ticket operating-expense edits leave all customer wallets and raw ledgers untouched', () => {
  resetState({
    vaultInitialBalance: 100,
    treasuries: { operating_expenses: 25, profits: 50 },
    customers: [makeCustomer('cust_ctrl', '+201000000301', { accountBalance: 20 })],
    dealers: [{ id: 'dlr_f2', code: 'DF2', name: 'Dealer F2', phone: '+201000000399', status: 'active', accountBalance: 100, balance: 100 }],
  });
  const dealerTkt = {
    id: 'dtkt_f2',
    ticketNumber: 'DLR-F2-1',
    department: 'dealers',
    customerId: 'dlr_f2',
    customerName: 'Dealer F2',
    customerPhone: '+201000000399',
    status: 'completed',
    requiredAmount: 50,
    totalProductsAmount: 50,
    receivedAmount: 50,
    totalCostAmount: 30,
    fixedCostAmount: 0,
    netProfit: 20,
    totalProfitMargin: 20,
    profitSynced: true,
    stockDeducted: true,
    items: [],
    paymentWalletId: 'op_test_wallet',
    createdAt: '2026-12-17T02:00:00.000Z',
  };
  db.saveDealerTicket(dealerTkt);

  const custWalletsBefore = readRaw('STORE_WALLETS');
  const custTxsBefore = readRaw('STORE_WALLET_TRANSACTIONS');
  const custsBefore = readRaw('CUSTOMERS');

  const d6 = { ...structuredClone(dealerTkt), fixedCostAmount: 6, historyLog: [{ id: 'h_d1' }] };
  assert.equal(db.reconcileTicketEdit(structuredClone(dealerTkt), structuredClone(d6), adminUser).success, true);
  assert.deepEqual(readRaw('STORE_WALLETS'), custWalletsBefore);
  assert.deepEqual(readRaw('STORE_WALLET_TRANSACTIONS'), custTxsBefore);
  assert.deepEqual(readRaw('CUSTOMERS'), custsBefore);

  const prevD6 = db.getDealerTicketById('dtkt_f2');
  const d2 = { ...structuredClone(prevD6), fixedCostAmount: 2, historyLog: [{ id: 'h_d2' }] };
  assert.equal(db.reconcileTicketEdit(structuredClone(prevD6), structuredClone(d2), adminUser).success, true);
  assert.deepEqual(readRaw('STORE_WALLETS'), custWalletsBefore);
  assert.deepEqual(readRaw('STORE_WALLET_TRANSACTIONS'), custTxsBefore);
  assert.deepEqual(readRaw('CUSTOMERS'), custsBefore);
});

test('L. Finding 3: colliding display ticketNumbers post independently per internal ticketId and stay idempotent on replay', () => {
  resetState({
    vaultInitialBalance: 0,
    treasuries: { cashback: 50, profits: 50, operating_expenses: 50 },
    customers: [
      makeCustomer('cust_l1', '+201000000401', { cashbackBalance: 10 }),
      makeCustomer('cust_l2', '+201000000402', { cashbackBalance: 10 }),
    ],
  });
  const sharedNum = 'JKR-2026-5555';
  const t1 = { id: 'tkt_col_1', ticketNumber: sharedNum, customerId: 'cust_l1', customerName: 'L1', status: 'new' };
  const t2 = { id: 'tkt_col_2', ticketNumber: sharedNum, customerId: 'cust_l2', customerName: 'L2', status: 'new' };
  db.saveTicket(t1 as any);
  db.saveTicket(t2 as any);

  for (const t of [t1, t2]) {
    // Post twice for each distinct ticketId sharing ticketNumber
    for (let replay = 0; replay < 2; replay++) {
      db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 100, sharedNum, t.customerName, adminUser, { ticketId: t.id });
      db.recordProfitOrLossToSystemWallet(30, sharedNum, { customerName: t.customerName, ticketId: t.id });
      db.debitCashbackFromSystemWallet(5, t.customerName, sharedNum, false, undefined, t.id);
      db.creditCashbackToSystemWallet(1, t.customerName, sharedNum, false, undefined, t.id);
      db.recordOperatingExpenseToSystemWallet(4, sharedNum, 'تشغيل', { customerName: t.customerName, ticketId: t.id });
    }
  }

  const txs = readRaw('STORE_WALLET_TRANSACTIONS');
  const depositsOp = txs.filter((tx: any) => tx.walletId === 'op_test_wallet' && tx.type === 'deposit');
  const profitPosts = txs.filter((tx: any) => tx.walletId === 'w_profits' && tx.sourceType === 'ticket');
  const cbUsed = txs.filter((tx: any) => tx.walletId === 'w_cashback' && tx.type === 'withdrawal');
  const cbEarned = txs.filter((tx: any) => tx.walletId === 'w_cashback' && tx.type === 'cashback');
  const opExp = txs.filter((tx: any) => tx.walletId === 'w_operating_expenses' && tx.sourceType === 'operating');

  assert.equal(depositsOp.length, 2);
  assert.deepEqual(new Set(depositsOp.map((x: any) => x.sourceTicketId)), new Set(['tkt_col_1', 'tkt_col_2']));
  assert.equal(profitPosts.length, 2);
  assert.deepEqual(new Set(profitPosts.map((x: any) => x.sourceTicketId)), new Set(['tkt_col_1', 'tkt_col_2']));
  assert.equal(cbUsed.length, 2);
  assert.deepEqual(new Set(cbUsed.map((x: any) => x.sourceTicketId)), new Set(['tkt_col_1', 'tkt_col_2']));
  assert.equal(cbEarned.length, 2);
  assert.deepEqual(new Set(cbEarned.map((x: any) => x.sourceTicketId)), new Set(['tkt_col_1', 'tkt_col_2']));
  assert.equal(opExp.length, 2);
  assert.deepEqual(new Set(opExp.map((x: any) => x.sourceTicketId)), new Set(['tkt_col_1', 'tkt_col_2']));
});

test('M. Finding 4: profitFunding ignores non-affecting rows missing createdAt and raises auditable errors for undated affecting records', () => {
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 100,
    customers: [makeCustomer('cust_m', '+201000000501')],
  });
  db.saveTicket({
    id: 'tkt_m_ok',
    ticketNumber: 'JKR-M-OK',
    department: 'customers',
    customerId: 'cust_m',
    customerName: 'Cust M',
    status: 'completed',
    receivedAmount: 100,
    requiredAmount: 100,
    totalProductsAmount: 100,
    totalCostAmount: 70,
    netProfit: 30,
    totalProfitMargin: 30,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    paymentWalletId: 'op_test_wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T02:00:00.000Z',
  });
  // Unrelated 'new' ticket without createdAt (like concurrency race winner)
  const ticketsNow = readRaw('TICKETS');
  ticketsNow.push({
    id: 'tkt_no_date_new',
    ticketNumber: 'JKR-NODATE-NEW',
    department: 'customers',
    status: 'new',
    receivedAmount: 6,
    requiredAmount: 6,
  });
  put('TICKETS', ticketsNow);
  put('STORE_WALLET_TRANSACTIONS', [
    {
      id: 'dep_m_1',
      walletId: 'op_test_wallet',
      walletNumberId: 'op_line_1',
      type: 'deposit',
      amount: 100,
      currency: 'EGP',
      sourceType: 'ticket',
      sourceTicketId: 'tkt_m_ok',
      createdAt: '2026-12-17T02:00:00.000Z',
    },
  ]);

  // Must NOT throw TypeError on localeCompare
  const planOk = db.getShiftDistributionPlan(['tkt_m_ok']);
  assert.equal(planOk.destinations.profits, 30);

  // Legacy unallocated profit withdrawal missing createdAt -> clear auditable error naming ref
  put('STORE_WALLET_TRANSACTIONS', [
    ...readRaw('STORE_WALLET_TRANSACTIONS'),
    {
      id: 'wd_legacy_nodate',
      walletId: 'w_profits',
      type: 'withdrawal',
      amount: 10,
      sourceType: 'manual_withdrawal',
      referenceNumber: 'REF-NODATE-WD',
    },
  ]);
  assert.throws(() => db.getShiftDistributionPlan(['tkt_m_ok']), /REF-NODATE-WD/);

  // Valid legacy withdrawal + affecting completed profitable ticket missing createdAt -> error naming both refs
  put('STORE_WALLET_TRANSACTIONS', [
    readRaw('STORE_WALLET_TRANSACTIONS')[0],
    {
      id: 'wd_legacy_dated',
      walletId: 'w_profits',
      type: 'withdrawal',
      amount: 10,
      sourceType: 'manual_withdrawal',
      referenceNumber: 'REF-DATED-WD',
      createdAt: '2026-12-17T01:00:00.000Z',
    },
  ]);
  const tktList = readRaw('TICKETS').map((t: any) => (t.id === 'tkt_m_ok' ? { ...t, createdAt: undefined } : t));
  put('TICKETS', tktList);
  assert.throws(() => db.getShiftDistributionPlan(['tkt_m_ok']), /JKR-M-OK/);
});

test('N. Finding 5: completeTopUpTicket preserves frozen zero cashback and re-balances netProfit when legacy completion calculates cashback', () => {
  const games = [
    {
      id: 'g_cb',
      name: 'CBGame',
      cashbackEnabled: true,
      referralEnabled: false,
      sections: [{ id: 's_1', name: 'Sec' }],
      products: [{ id: 'p_cb', name: 'P53', sectionId: 's_1', sellingPriceEGP: 53, costPriceEGP: 40, isCashbackEnabled: true }],
    },
  ];
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { profits: 0, cashback: 0 },
    customers: [makeCustomer('cust_n', '+201000000601', { cashbackRate: 1 })],
  });
  put('GAMES_TREE', games);

  // 1) Frozen cashbackEarned = 0 created under previous disabled config -> MUST stay 0 & netProfit 13
  const tFrozenZero = {
    id: 'tkt_n_zero',
    ticketNumber: 'JKR-N-ZERO',
    department: 'customers',
    customerId: 'cust_n',
    customerName: 'Cust N',
    customerPhone: '+201000000601',
    status: 'new',
    requiredAmount: 53,
    totalProductsAmount: 53,
    receivedAmount: 53,
    totalCostAmount: 40,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    cashbackPercent: 0,
    referralCommissionEarned: 0,
    netProfit: 13,
    totalProfitMargin: 13,
    profitSynced: true,
    stockDeducted: true,
    items: [{ productId: 'p_cb', productName: 'P53', quantity: 1, unitPrice: 53, totalPrice: 53, cashbackAmountEGP: 0 }],
    paymentWalletId: 'op_test_wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T02:00:00.000Z',
  };
  db.saveTicket(tFrozenZero as any);
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 53, 'JKR-N-ZERO', 'Cust N', adminUser, { ticketId: 'tkt_n_zero' });
  assert.equal(db.completeTopUpTicket('tkt_n_zero', 'Cashier').success, true);
  const doneZero = db.getTicketById('tkt_n_zero');
  assert.equal(doneZero.cashbackEarned, 0);
  assert.equal(doneZero.netProfit, 13);

  // 2) Legacy ticket without cashbackEarned -> computes 0.53 and re-balances netProfit 13 -> 12.47 so shift balances
  const tLegacy = {
    id: 'tkt_n_leg',
    ticketNumber: 'JKR-N-LEG',
    department: 'customers',
    customerId: 'cust_n',
    customerName: 'Cust N',
    customerPhone: '+201000000601',
    status: 'new',
    requiredAmount: 53,
    totalProductsAmount: 53,
    receivedAmount: 53,
    totalCostAmount: 40,
    fixedCostAmount: 0,
    referralCommissionEarned: 0,
    netProfit: 13,
    totalProfitMargin: 13,
    pricingSnapshot: { netProfitEGP: 13, netCompanyProfitEGP: 13, cashbackAmountEGP: 0 },
    profitSynced: true,
    stockDeducted: true,
    items: [{ productId: 'p_cb', productName: 'P53', quantity: 1, unitPrice: 53, totalPrice: 53 }],
    paymentWalletId: 'op_test_wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T02:01:00.000Z',
  };
  db.saveTicket(tLegacy as any);
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 53, 'JKR-N-LEG', 'Cust N', adminUser, { ticketId: 'tkt_n_leg' });
  assert.equal(db.completeTopUpTicket('tkt_n_leg', 'Cashier').success, true);
  const doneLeg = db.getTicketById('tkt_n_leg');
  assert.equal(doneLeg.cashbackEarned, 0.53);
  assert.equal(doneLeg.netProfit, 12.47);
  assert.equal(doneLeg.pricingSnapshot?.netProfitEGP, 12.47);
  assert.equal(doneLeg.pricingSnapshot?.cashbackAmountEGP, 0.53);

  const planBoth = db.getShiftDistributionPlan(['tkt_n_zero', 'tkt_n_leg']);
  assert.deepEqual(planBoth.destinations, {
    goods: 80,
    profits: 25.47,
    cashback: 0.53,
    referrals: 0,
    trust: 0,
    operating_expenses: 0,
  });
});

test('O. R4 identity guard: rejects missing/invalid partyId, mismatched partyPhone, invalid partyType, ambiguous historical records; allows cancel after phone change', () => {
  const dealerCtrl = {
    id: 'dlr_1',
    code: 'DLR1',
    name: 'Control Dealer',
    phone: '+201000000099',
    status: 'active',
    accountBalance: 200,
    balance: 200,
    cashbackBalance: 40,
    referralWalletBalance: 30,
    createdAt: '2026-12-17T01:00:00.000Z',
  };
  const baseSetup = () => {
    resetState({
      vaultInitialBalance: 3489.78,
      treasuries: { cashback: 38.75, referrals: 50, trust: 100, profits: 100, operating_expenses: 25 },
      customers: [
        makeCustomer('cust_a', '+201000000011', {
          cashbackBalance: 15.17,
          totalCashbackEarned: 15.17,
          accountBalance: 50,
          balance: 50,
        }),
        makeCustomer('cust_b', '+201000000012', {
          cashbackBalance: 23.58,
          totalCashbackEarned: 23.58,
          accountBalance: 40,
          balance: 40,
        }),
      ],
      dealers: [dealerCtrl],
      unifiedTxs: [
        { id: 'u_o1', customerId: 'cust_a', walletType: 'cashback', type: 'earned', amount: 15.17, operationName: 'earned', balanceAfter: 15.17, createdAt: '2026-12-17T01:00:00.000Z' },
        { id: 'u_o2', customerId: 'cust_b', walletType: 'cashback', type: 'earned', amount: 23.58, operationName: 'earned', balanceAfter: 23.58, createdAt: '2026-12-17T01:00:00.000Z' },
      ],
    });
  };
  baseSetup();

  const snapshotCache = () => new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  const assertNoChange = (fn: () => { success: boolean; message: string }) => {
    const snap = snapshotCache();
    const res = fn();
    assert.equal(res.success, false, `Expected failure, got ${JSON.stringify(res)}`);
    assert.deepEqual(Array.from(cache.entries()), Array.from(snap.entries()));
    return res;
  };

  // 1a. Missing/empty partyId with matching phone -> REJECTED with zero writes
  assertNoChange(() =>
    db.recordBalanceWithdrawal(
      {
        id: 'WD-O-EMPTY-ID',
        partyType: 'customer',
        partyId: '',
        partyCode: 'CUST_A',
        partyName: 'Test cust_a',
        partyPhone: '+201000000011',
        paymentMethod: 'كاش',
        totalAmount: 15.17,
        recordedBy: 'Test Admin',
        createdAt: '2026-12-17T02:00:00.000Z',
        status: 'completed',
        items: [{ id: 'i_e', walletType: 'cashback', walletName: 'الكاش باك', amount: 15.17, balanceBefore: 15.17, balanceAfter: 0 }],
      },
      adminUser
    )
  );

  // 1b. Exact R4 service repro: missing partyId ('missing-client') + matching phone on 50 trust withdrawal -> REJECTED
  assertNoChange(() =>
    db.recordBalanceWithdrawal(
      {
        id: 'WD-O-MISSING-ID',
        partyType: 'customer',
        partyId: 'missing-client',
        partyCode: 'CUST_A',
        partyName: 'Test cust_a',
        partyPhone: '+201000000011',
        paymentMethod: 'كاش',
        totalAmount: 50,
        recordedBy: 'Test Admin',
        createdAt: '2026-12-17T02:00:00.000Z',
        status: 'completed',
        items: [{ id: 'i_m', walletType: 'main', walletName: 'الأساسية', amount: 50, balanceBefore: 50, balanceAfter: 0 }],
      },
      adminUser
    )
  );

  // 1c. Mismatched partyId (cust_a) and partyPhone (cust_b's phone) -> REJECTED
  assertNoChange(() =>
    db.recordBalanceWithdrawal(
      {
        id: 'WD-O-PHONE-MISMATCH',
        partyType: 'customer',
        partyId: 'cust_a',
        partyCode: 'CUST_A',
        partyName: 'Test cust_a',
        partyPhone: '+201000000012',
        paymentMethod: 'كاش',
        totalAmount: 15.17,
        recordedBy: 'Test Admin',
        createdAt: '2026-12-17T02:00:00.000Z',
        status: 'completed',
        items: [{ id: 'i_p', walletType: 'cashback', walletName: 'الكاش باك', amount: 15.17, balanceBefore: 15.17, balanceAfter: 0 }],
      },
      adminUser
    )
  );

  // 1d. Invalid partyType ('dealer') passed directly to customer withdrawal -> REJECTED
  assertNoChange(() =>
    db.recordBalanceWithdrawal(
      {
        id: 'WD-O-DEALER-TYPE',
        partyType: 'dealer',
        partyId: 'cust_a',
        partyCode: 'CUST_A',
        partyName: 'Test cust_a',
        partyPhone: '+201000000011',
        paymentMethod: 'كاش',
        totalAmount: 15.17,
        recordedBy: 'Test Admin',
        createdAt: '2026-12-17T02:00:00.000Z',
        status: 'completed',
        items: [{ id: 'i_d', walletType: 'cashback', walletName: 'الكاش باك', amount: 15.17, balanceBefore: 15.17, balanceAfter: 0 }],
      },
      adminUser
    )
  );

  // 2. Valid control withdrawal commits cleanly
  const validRes: any = db.recordBalanceWithdrawal(
    {
      id: 'WD-O-VALID',
      partyType: 'customer',
      partyId: 'cust_a',
      partyCode: 'CUST_A',
      partyName: 'Test cust_a',
      partyPhone: '+201000000011',
      paymentMethod: 'كاش',
      totalAmount: 15.17,
      recordedBy: 'Test Admin',
      createdAt: '2026-12-17T02:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_ok', walletType: 'cashback', walletName: 'الكاش باك', amount: 15.17, balanceBefore: 15.17, balanceAfter: 0 }],
    },
    adminUser
  );
  assert.equal(validRes.success, true, validRes.message);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_a').cashbackBalance, 0);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_b').cashbackBalance, 23.58);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance), 23.58);

  // 3. Phone change before cancellation: cust_a changes phone and cust_c takes old phone (+201000000011).
  // Reversal MUST credit cust_a (original partyId), never cust_c!
  const customersNow = readRaw('CUSTOMERS');
  const custANow = customersNow.find((c: any) => c.id === 'cust_a');
  custANow.phone = '+201099998888';
  customersNow.push(
    makeCustomer('cust_c', '+201000000011', {
      cashbackBalance: 5,
      totalCashbackEarned: 5,
    })
  );
  put('CUSTOMERS', customersNow);
  const cbNow = readRaw('CASHBACK');
  cbNow.push({ id: 'u_oc', customerId: 'cust_c', walletType: 'cashback', type: 'earned', amount: 5, operationName: 'earned', balanceAfter: 5, createdAt: '2026-12-17T01:30:00.000Z' });
  put('CASHBACK', cbNow);

  const cancelAfterPhoneRes = db.cancelBalanceWithdrawal('WD-O-VALID', 'إلغاء بعد تغير رقم الهاتف', false, adminUser);
  assert.equal(cancelAfterPhoneRes.success, true, cancelAfterPhoneRes.message);
  const custAfterCancel = readRaw('CUSTOMERS');
  assert.equal(custAfterCancel.find((c: any) => c.id === 'cust_a').cashbackBalance, 15.17);
  assert.equal(custAfterCancel.find((c: any) => c.id === 'cust_b').cashbackBalance, 23.58);
  assert.equal(custAfterCancel.find((c: any) => c.id === 'cust_c').cashbackBalance, 5);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance), 38.75);
  assert.equal(readRaw('CASHBACK').some((tx: any) => tx.customerId === 'cust_c' && tx.orderNumber === 'WD-O-VALID:rev'), false);

  // 4. Ambiguous historical cancellations rejected with zero writes (no phone redirect)
  baseSetup();
  // 4a. Completed historical record with missing customer ID and valid phone of cust_b
  put('BALANCE_WITHDRAWALS', [
    {
      id: 'WD-O-HIST-MISSING',
      partyType: 'customer',
      partyId: 'missing-hist-id',
      partyCode: 'CUST_B',
      partyName: 'Unknown',
      partyPhone: '+201000000012',
      paymentMethod: 'كاش',
      totalAmount: 10,
      recordedBy: 'Legacy',
      createdAt: '2026-12-17T01:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_hm', walletType: 'cashback', walletName: 'الكاش باك', amount: 10, balanceBefore: 23.58, balanceAfter: 13.58, sourceTreasuryId: 'treasury_cashback' }],
    },
    // 4b. Historical record with partyId cust_a but CASHBACK redeemed row points to cust_b
    {
      id: 'WD-O-HIST-LEDGER',
      partyType: 'customer',
      partyId: 'cust_a',
      partyCode: 'CUST_A',
      partyName: 'Test cust_a',
      partyPhone: '+201000000011',
      paymentMethod: 'كاش',
      totalAmount: 5,
      recordedBy: 'Legacy',
      createdAt: '2026-12-17T01:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_hl', walletType: 'cashback', walletName: 'الكاش باك', amount: 5, balanceBefore: 15.17, balanceAfter: 10.17, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'u_hist_bad' }],
    },
    // 4c. Record stored in BALANCE_WITHDRAWALS with invalid partyType='dealer'
    {
      id: 'WD-O-HIST-DEALER',
      partyType: 'dealer',
      partyId: 'cust_a',
      partyCode: 'CUST_A',
      partyName: 'Test cust_a',
      partyPhone: '+201000000011',
      paymentMethod: 'كاش',
      totalAmount: 5,
      recordedBy: 'Legacy',
      createdAt: '2026-12-17T01:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_hd', walletType: 'cashback', walletName: 'الكاش باك', amount: 5, balanceBefore: 15.17, balanceAfter: 10.17, sourceTreasuryId: 'treasury_cashback' }],
    },
  ]);
  put('CASHBACK', [
    ...readRaw('CASHBACK'),
    { id: 'u_hist_bad', customerId: 'cust_b', walletType: 'cashback', type: 'redeemed', amount: 5, operationName: 'legacy', balanceAfter: 18.58, orderNumber: 'WD-O-HIST-LEDGER', createdAt: '2026-12-17T01:00:00.000Z' },
  ]);

  assertNoChange(() => db.cancelBalanceWithdrawal('WD-O-HIST-MISSING', 'ambiguous missing id', false, adminUser));
  assertNoChange(() => db.cancelBalanceWithdrawal('WD-O-HIST-LEDGER', 'ambiguous ledger mismatch', false, adminUser));
  assertNoChange(() => db.cancelBalanceWithdrawal('WD-O-HIST-DEALER', 'invalid party type', false, adminUser));
});

test('P. R4 PLAN.md matrix: standalone referral-only 30 and trust-only 50 withdrawals + reversals preserve all untouched accounts & ledgers', () => {
  const dealerCtrl = {
    id: 'dlr_ctrl_p',
    code: 'DLP',
    name: 'Control Dealer P',
    phone: '+201000009999',
    status: 'active',
    accountBalance: 200,
    balance: 200,
    cashbackBalance: 40,
    referralWalletBalance: 30,
    createdAt: '2026-12-17T01:00:00.000Z',
  };
  const dealerWalletsCtrl = [
    { id: 'mw_cashback', name: 'كاش باك التجار', systemType: 'cashback', balance: 40, currency: 'EGP' },
    { id: 'mw_referrals', name: 'إحالات التجار', systemType: 'referrals', balance: 30, currency: 'EGP' },
  ];

  // 1) Standalone referral-only withdrawal 30 + reversal
  resetState({
    vaultInitialBalance: 3489.78,
    operatingBalance: 75,
    treasuries: { cashback: 38.75, referrals: 50, trust: 80, profits: 100, operating_expenses: 25 },
    customers: [
      makeCustomer('cust_r', '+201000000701', {
        referralWalletBalance: 30,
        totalReferralCommissionEarned: 30,
        cashbackBalance: 10,
        totalCashbackEarned: 10,
        accountBalance: 20,
        balance: 20,
      }),
      makeCustomer('cust_ctrl', '+201000000702', {
        referralWalletBalance: 15,
        totalReferralCommissionEarned: 15,
        cashbackBalance: 23.58,
        totalCashbackEarned: 23.58,
        accountBalance: 40,
        balance: 40,
      }),
    ],
    dealers: [dealerCtrl],
    unifiedTxs: [
      { id: 'ur_1', customerId: 'cust_r', walletType: 'referral', type: 'earned', amount: 30, operationName: 'earned', balanceAfter: 30, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'ur_2', customerId: 'cust_ctrl', walletType: 'referral', type: 'earned', amount: 15, operationName: 'earned', balanceAfter: 15, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'uc_1', customerId: 'cust_r', walletType: 'cashback', type: 'earned', amount: 10, operationName: 'earned', balanceAfter: 10, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'uc_2', customerId: 'cust_ctrl', walletType: 'cashback', type: 'earned', amount: 23.58, operationName: 'earned', balanceAfter: 23.58, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
  });
  put('DEALER_WALLETS', dealerWalletsCtrl);
  db.getStoreWallets(); // Trigger initial metadata normalization once before taking baseline snapshot

  const physicalCashTotal = () => {
    const tSum = db.getFinancialTreasuries().reduce((s: number, t: any) => s + Number(t.balance || 0), 0);
    const opBal = Number(readRaw('STORE_WALLETS').find((w: any) => w.id === 'op_test_wallet')?.balance || 0);
    return money(db.getVaultBalance() + tSum + opBal);
  };
  const getUntouchedRefSnapshot = () => ({
    vault: money(db.getVaultBalance()),
    trCb: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance),
    trTrust: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance),
    trProfits: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance),
    trOpEx: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'operating_expenses').balance),
    opWallet: db.getStoreWallets().find((w: any) => w.id === 'op_test_wallet'),
    custRNonRef: { cb: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_r').cashbackBalance, main: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_r').accountBalance },
    custCtrl: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_ctrl'),
    dealers: readRaw('DEALERS'),
    dealerWallets: readRaw('DEALER_WALLETS'),
    safeTxs: readRaw('SAFE_TRANSACTIONS'),
    custTxs: readRaw('CUSTOMER_TRANSACTIONS'),
    unrelatedWalletTxs: readRaw('STORE_WALLET_TRANSACTIONS').filter((tx: any) => !['treasury_referrals', 'w_referrals'].includes(tx.walletId)),
  });

  const cashBeforeRef = physicalCashTotal();
  const refUntouchedBefore = getUntouchedRefSnapshot();
  const refWdRes: any = db.recordBalanceWithdrawal(
    {
      id: 'WD-P-REF-30',
      partyType: 'customer',
      partyId: 'cust_r',
      partyCode: 'CUST_R',
      partyName: 'Test cust_r',
      partyPhone: '+201000000701',
      paymentMethod: 'كاش',
      totalAmount: 30,
      recordedBy: 'Test Admin',
      createdAt: '2026-12-17T02:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_ref30', walletType: 'referral', walletName: 'الإحالة', amount: 30, balanceBefore: 30, balanceAfter: 0 }],
    },
    adminUser
  );
  assert.equal(refWdRes.success, true, refWdRes.message);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'referrals').balance), 20);
  // w_referrals projects total customer referral liability: cust_r (30->0) + cust_ctrl (15) = 15
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'w_referrals').balance), 15);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_r').referralWalletBalance, 0);
  assert.equal(money(physicalCashTotal() - cashBeforeRef), -30);
  assert.deepEqual(getUntouchedRefSnapshot(), refUntouchedBefore);

  // Reverse referral 30 and check idempotency on repeat
  const refCancelRes = db.cancelBalanceWithdrawal('WD-P-REF-30', 'عكس سحب إحالة 30', false, adminUser);
  assert.equal(refCancelRes.success, true, refCancelRes.message);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'referrals').balance), 50);
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'w_referrals').balance), 45);
  assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_r').referralWalletBalance, 30);
  assert.equal(physicalCashTotal(), cashBeforeRef);
  assert.deepEqual(getUntouchedRefSnapshot(), refUntouchedBefore);
  const txLenAfterRefRev = readRaw('STORE_WALLET_TRANSACTIONS').length;
  assert.equal(db.cancelBalanceWithdrawal('WD-P-REF-30', 'تكرار', false, adminUser).success, false);
  assert.equal(readRaw('STORE_WALLET_TRANSACTIONS').length, txLenAfterRefRev);

  // 2) Standalone trust-only (main) withdrawal 50 + reversal
  resetState({
    vaultInitialBalance: 3489.78,
    operatingBalance: 75,
    treasuries: { cashback: 38.75, referrals: 50, trust: 80, profits: 100, operating_expenses: 25 },
    customers: [
      makeCustomer('cust_t', '+201000000703', {
        accountBalance: 50,
        balance: 50,
        cashbackBalance: 10,
        totalCashbackEarned: 10,
        referralWalletBalance: 15,
        totalReferralCommissionEarned: 15,
      }),
      makeCustomer('cust_ctrl', '+201000000702', {
        referralWalletBalance: 15,
        totalReferralCommissionEarned: 15,
        cashbackBalance: 23.58,
        totalCashbackEarned: 23.58,
        accountBalance: 40,
        balance: 40,
      }),
    ],
    dealers: [dealerCtrl],
    unifiedTxs: [
      { id: 'ut_c1', customerId: 'cust_t', walletType: 'cashback', type: 'earned', amount: 10, operationName: 'earned', balanceAfter: 10, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'ut_r1', customerId: 'cust_t', walletType: 'referral', type: 'earned', amount: 15, operationName: 'earned', balanceAfter: 15, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'uc_t2', customerId: 'cust_ctrl', walletType: 'cashback', type: 'earned', amount: 23.58, operationName: 'earned', balanceAfter: 23.58, createdAt: '2026-12-17T01:00:00.000Z' },
      { id: 'ur_t2', customerId: 'cust_ctrl', walletType: 'referral', type: 'earned', amount: 15, operationName: 'earned', balanceAfter: 15, createdAt: '2026-12-17T01:00:00.000Z' },
    ],
  });
  put('DEALER_WALLETS', dealerWalletsCtrl);
  db.getStoreWallets(); // Trigger initial metadata normalization once before taking baseline snapshot

  const getUntouchedTrustSnapshot = () => ({
    vault: money(db.getVaultBalance()),
    trCb: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance),
    trRef: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'referrals').balance),
    trProfits: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance),
    trOpEx: money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'operating_expenses').balance),
    opWallet: db.getStoreWallets().find((w: any) => w.id === 'op_test_wallet'),
    custTNonMain: { cb: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_t').cashbackBalance, ref: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_t').referralWalletBalance },
    custCtrl: readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_ctrl'),
    dealers: readRaw('DEALERS'),
    dealerWallets: readRaw('DEALER_WALLETS'),
    safeTxs: readRaw('SAFE_TRANSACTIONS'),
    cashbackKv: readRaw('CASHBACK'),
    unrelatedWalletTxs: readRaw('STORE_WALLET_TRANSACTIONS').filter((tx: any) => !['treasury_trust', 'w_trust'].includes(tx.walletId)),
  });

  const cashBeforeTrust = physicalCashTotal();
  const trustUntouchedBefore = getUntouchedTrustSnapshot();
  const trustWdRes: any = db.recordBalanceWithdrawal(
    {
      id: 'WD-P-TRUST-50',
      partyType: 'customer',
      partyId: 'cust_t',
      partyCode: 'CUST_T',
      partyName: 'Test cust_t',
      partyPhone: '+201000000703',
      paymentMethod: 'كاش',
      totalAmount: 50,
      recordedBy: 'Test Admin',
      createdAt: '2026-12-17T02:00:00.000Z',
      status: 'completed',
      items: [{ id: 'i_tr50', walletType: 'main', walletName: 'الأساسية', amount: 50, balanceBefore: 50, balanceAfter: 0 }],
    },
    adminUser
  );
  assert.equal(trustWdRes.success, true, trustWdRes.message);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 30);
  // w_trust projects total customer trust liability: cust_t (50->0) + cust_ctrl (40) = 40
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'w_trust').balance), 40);
  const custTAfterWd = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_t');
  assert.equal(custTAfterWd.accountBalance, 0);
  assert.equal(custTAfterWd.balance, 0);
  assert.equal(readRaw('CUSTOMER_TRANSACTIONS').some((tx: any) => tx.customerId === 'cust_t' && tx.type === 'withdrawal' && tx.referenceId === 'WD-P-TRUST-50' && tx.amount === 50), true);
  assert.equal(money(physicalCashTotal() - cashBeforeTrust), -50);
  assert.deepEqual(getUntouchedTrustSnapshot(), trustUntouchedBefore);

  // Reverse trust 50 and verify idempotency on repeat
  const trustCancelRes = db.cancelBalanceWithdrawal('WD-P-TRUST-50', 'عكس سحب أمانة 50', false, adminUser);
  assert.equal(trustCancelRes.success, true, trustCancelRes.message);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 80);
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'w_trust').balance), 90);
  const custTAfterRev = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_t');
  assert.equal(custTAfterRev.accountBalance, 50);
  assert.equal(custTAfterRev.balance, 50);
  assert.equal(readRaw('CUSTOMER_TRANSACTIONS').some((tx: any) => tx.customerId === 'cust_t' && tx.type === 'refund' && tx.referenceId === 'WD-P-TRUST-50:rev' && tx.amount === 50), true);
  assert.equal(physicalCashTotal(), cashBeforeTrust);
  assert.deepEqual(getUntouchedTrustSnapshot(), trustUntouchedBefore);
  const txLenAfterTrustRev = readRaw('STORE_WALLET_TRANSACTIONS').length;
  assert.equal(db.cancelBalanceWithdrawal('WD-P-TRUST-50', 'تكرار', false, adminUser).success, false);
  assert.equal(readRaw('STORE_WALLET_TRANSACTIONS').length, txLenAfterTrustRev);
});

test('Q. R5 reservation delivery identity: colliding display numbers X1/X1 deduct both tickets by internal ticketId, guard replay & ambiguous legacy rows, refuse undeducted shift funding', () => {
  const runCase = (displayNums: [string, string]) => {
    resetState({
      vaultInitialBalance: 0,
      operatingBalance: 0,
      treasuries: { trust: 100, profits: 0, cashback: 0, referrals: 0, operating_expenses: 0 },
      customers: [
        makeCustomer('cust_q', '+201000000901', { accountBalance: 40, balance: 40 }),
        makeCustomer('cust_q_ctrl', '+201000000902', { accountBalance: 25, balance: 25 }),
      ],
    });
    const makeResTicket = (id: string, ticketNumber: string, createdAt: string) => ({
      id,
      ticketNumber,
      department: 'customers',
      customerId: 'cust_q',
      customerName: 'Test cust_q',
      customerPhone: '+201000000901',
      status: 'new',
      isReservation: true,
      operationMode: 'reservation',
      creditDeducted: false,
      accountBalanceUsed: 20,
      cashbackUsed: 0,
      referralBalanceUsed: 0,
      totalProductsAmount: 20,
      requiredAmount: 0,
      receivedAmount: 0,
      totalCostAmount: 15,
      fixedCostAmount: 0,
      cashbackEarned: 0,
      cashbackPercent: 0,
      referralCommissionEarned: 0,
      netProfit: 5,
      totalProfitMargin: 5,
      profitSynced: true,
      stockDeducted: true,
      items: [],
      createdAt,
    });
    db.saveTicket(makeResTicket('t1', displayNums[0], '2026-12-17T02:00:00.000Z') as any);
    db.saveTicket(makeResTicket('t2', displayNums[1], '2026-12-17T02:01:00.000Z') as any);

    // Deferred at creation -> zero trust reserved before delivery
    assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 0);

    const r1 = db.completeTopUpTicket('t1', 'Admin');
    assert.equal(r1.success, true, r1.message);
    assert.equal(db.getCustomerById('cust_q')?.accountBalance, 20);
    assert.equal(db.getTicketById('t1')?.creditDeducted, true);
    assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 20);

    const r2 = db.completeTopUpTicket('t2', 'Admin');
    assert.equal(r2.success, true, r2.message);
    const custAfterBoth = readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_q');
    assert.equal(custAfterBoth.accountBalance, 0);
    assert.equal(custAfterBoth.balance, 0);
    assert.equal(readRaw('CUSTOMERS').find((c: any) => c.id === 'cust_q_ctrl').accountBalance, 25);
    assert.equal(db.getTicketById('t1')?.creditDeducted, true);
    assert.equal(db.getTicketById('t2')?.creditDeducted, true);
    assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 40);

    const redeemedRows = readRaw('CASHBACK').filter((x: any) => x.customerId === 'cust_q' && x.walletType === 'account_balance' && x.type === 'redeemed');
    assert.equal(redeemedRows.length, 2);
    assert.equal(redeemedRows.some((x: any) => x.ticketId === 't1' && x.amount === 20), true);
    assert.equal(redeemedRows.some((x: any) => x.ticketId === 't2' && x.amount === 20), true);

    // Replay completeTopUpTicket fails without extra ledger or balance mutation
    const ledgerLenBeforeReplay = readRaw('CASHBACK').length;
    assert.equal(db.completeTopUpTicket('t1', 'Admin').success, false);
    assert.equal(db.completeTopUpTicket('t2', 'Admin').success, false);
    assert.equal(readRaw('CASHBACK').length, ledgerLenBeforeReplay);

    const plan = db.getShiftDistributionPlan(['t1', 't2']);
    assert.equal(plan.credits.trust, 40);
    assert.equal(plan.destinations.goods, 30);
    assert.equal(plan.destinations.profits, 10);
    const closeRes = db.closeDistributedShift({ id: `shf_q_${displayNums.join('_')}`, ticketIds: ['t1', 't2'], expectedPlan: plan.signature }, adminUser);
    assert.equal(closeRes.success, true, closeRes.message);
    assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 60);
    assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 10);
    assert.equal(money(db.getVaultBalance()), 30);
    assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 0);
  };

  runCase(['X1', 'X2']);
  runCase(['X1', 'X1']);

  // Ambiguous legacy untagged redeemed entry (no ticketId) when two colliding tickets exist -> REJECTED with zero writes
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 100 },
    customers: [makeCustomer('cust_q_amb', '+201000000903', { accountBalance: 20, balance: 20 })],
    unifiedTxs: [
      { id: 'u_leg_x1', customerId: 'cust_q_amb', walletType: 'account_balance', type: 'redeemed', amount: 20, operationName: 'legacy', balanceAfter: 20, orderNumber: 'X1', createdAt: '2026-12-17T01:30:00.000Z' },
    ],
  });
  const baseAmb = {
    department: 'customers', customerId: 'cust_q_amb', customerName: 'Amb', customerPhone: '+201000000903',
    ticketNumber: 'X1', status: 'new', isReservation: true, operationMode: 'reservation', creditDeducted: false,
    accountBalanceUsed: 20, totalProductsAmount: 20, requiredAmount: 0, receivedAmount: 0, totalCostAmount: 15,
    cashbackEarned: 0, netProfit: 5, totalProfitMargin: 5, profitSynced: true, stockDeducted: true, items: [],
    createdAt: '2026-12-17T02:00:00.000Z',
  };
  db.saveTicket({ ...baseAmb, id: 't_amb_1' } as any);
  db.saveTicket({ ...baseAmb, id: 't_amb_2' } as any);
  const snapAmb = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  const ambRes = db.completeTopUpTicket('t_amb_2', 'Admin');
  assert.equal(ambRes.success, false);
  assert.deepEqual(Array.from(cache.entries()), Array.from(snapAmb.entries()));

  // Shift funding guard refuses completed ticket with accountBalanceUsed > 0 and creditDeducted === false
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 100 },
    customers: [makeCustomer('cust_q_und', '+201000000904', { accountBalance: 20, balance: 20 })],
  });
  db.saveTicket({
    id: 't_undeducted',
    ticketNumber: 'X-UNDEDUCTED',
    department: 'customers',
    customerId: 'cust_q_und',
    customerName: 'Und',
    customerPhone: '+201000000904',
    status: 'completed',
    isReservation: true,
    operationMode: 'reservation',
    creditDeducted: false,
    accountBalanceUsed: 20,
    totalProductsAmount: 20,
    requiredAmount: 0,
    receivedAmount: 0,
    totalCostAmount: 15,
    netProfit: 5,
    totalProfitMargin: 5,
    createdAt: '2026-12-17T02:00:00.000Z',
  } as any);
  assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 0);
  assert.throws(() => db.getShiftDistributionPlan(['t_undeducted']), /غير مخصوم/);
});

test('R. R5 withdrawal before delivery: re-checks customer entitlement and treasury funding at delivery; rejects without mutating ticket, stock, balances, or ledgers', () => {
  const games = [
    {
      id: 'g_r5',
      name: 'R5Game',
      cashbackEnabled: false,
      referralEnabled: false,
      sections: [{ id: 'sec_r5', name: 'SecR5' }],
      products: [
        {
          id: 'prod_r5',
          sectionId: 'sec_r5',
          name: 'Pack20',
          availableQuantity: 5,
          sellingPriceEGP: 20,
          costPriceEGP: 15,
          fixedCostPerOrder: 0,
          isCashbackEnabled: false,
          isReferralEnabled: false,
        },
      ],
    },
  ];
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 100, profits: 0, cashback: 0, referrals: 0, operating_expenses: 0 },
    customers: [makeCustomer('cust_r5', '+201000000905', { accountBalance: 40, balance: 40 })],
  });
  put('GAMES_TREE', games);

  const makePendingRes = (id: string, ticketNumber: string, createdAt: string) => ({
    id,
    ticketNumber,
    department: 'customers',
    customerId: 'cust_r5',
    customerName: 'Test cust_r5',
    customerPhone: '+201000000905',
    status: 'new',
    isReservation: true,
    operationMode: 'reservation',
    creditDeducted: false,
    accountBalanceUsed: 20,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    totalProductsAmount: 20,
    requiredAmount: 0,
    receivedAmount: 0,
    totalCostAmount: 15,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    cashbackPercent: 0,
    referralCommissionEarned: 0,
    netProfit: 5,
    totalProfitMargin: 5,
    profitSynced: true,
    stockDeducted: false,
    items: [
      {
        productId: 'prod_r5',
        productName: 'Pack20',
        gameId: 'g_r5',
        gameName: 'R5Game',
        quantity: 1,
        unitPrice: 20,
        totalPrice: 20,
        costPrice: 15,
        cashbackAmountEGP: 0,
      },
    ],
    createdAt,
  });
  db.saveTicket(makePendingRes('t_r1', 'R5-X1', '2026-12-17T02:00:00.000Z') as any);
  db.saveTicket(makePendingRes('t_r2', 'R5-X2', '2026-12-17T02:01:00.000Z') as any);

  // Deferral policy preserved at reservation creation
  assert.equal(calculateReservedTreasuryBalances(db.getTickets()).trust, 0);

  // Withdraw all 40 before delivery -> allowed while reservations are deferred
  const wdRes = db.recordBalanceWithdrawal(
    {
      id: 'WD-R5-40',
      partyType: 'customer',
      partyId: 'cust_r5',
      partyCode: 'CUST_R5',
      partyName: 'Test cust_r5',
      partyPhone: '+201000000905',
      paymentMethod: 'كاش',
      totalAmount: 40,
      recordedBy: 'Admin',
      createdAt: '2026-12-17T02:05:00.000Z',
      status: 'completed',
      items: [{ id: 'i_r40', walletType: 'main', walletName: 'الأساسية', amount: 40, balanceBefore: 40, balanceAfter: 0 }],
    },
    adminUser
  );
  assert.equal(wdRes.success, true, wdRes.message);
  assert.equal(db.getCustomerById('cust_r5')?.accountBalance, 0);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 60);

  // Delivery MUST fail for both t_r1 and t_r2 with zero mutations across tickets, stock, customers, or ledgers
  const snapBeforeDeliver = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  const del1 = db.completeTopUpTicket('t_r1', 'Admin');
  assert.equal(del1.success, false);
  assert.deepEqual(Array.from(cache.entries()), Array.from(snapBeforeDeliver.entries()));

  const del2 = db.completeTopUpTicket('t_r2', 'Admin');
  assert.equal(del2.success, false);
  assert.deepEqual(Array.from(cache.entries()), Array.from(snapBeforeDeliver.entries()));
  assert.equal(db.getTicketById('t_r1')?.status, 'new');
  assert.equal(db.getTicketById('t_r1')?.stockDeducted, false);
  assert.equal(db.getTicketById('t_r1')?.creditDeducted, false);
  assert.equal(readRaw('GAMES_TREE')[0].products[0].availableQuantity, 5);
  assert.equal(db.getCustomerById('cust_r5')?.accountBalance, 0);

  // Treasury trust shortage at delivery (customer has 40, treasury_trust only has 15) -> REJECTED with zero mutation
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 15 },
    customers: [makeCustomer('cust_r5_lowtr', '+201000000906', { accountBalance: 40, balance: 40 })],
  });
  put('GAMES_TREE', games);
  db.saveTicket({
    ...makePendingRes('t_low_tr', 'R5-LOWTR', '2026-12-17T02:00:00.000Z'),
    customerId: 'cust_r5_lowtr',
    customerPhone: '+201000000906',
  } as any);
  const snapLowTr = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  const lowTrRes = db.completeTopUpTicket('t_low_tr', 'Admin');
  assert.equal(lowTrRes.success, false);
  assert.deepEqual(Array.from(cache.entries()), Array.from(snapLowTr.entries()));
});

test('S. R6 credit owner identity: rejects missing/empty/whitespace customerId on credit-funded reservation delivery & shift close without mutating ticket/stock/balances; allows cash-only sale without customerId', () => {
  const games = [
    {
      id: 'g_r6',
      name: 'R6Game',
      cashbackEnabled: false,
      referralEnabled: false,
      sections: [{ id: 'sec_r6', name: 'SecR6' }],
      products: [
        {
          id: 'prod_r6',
          sectionId: 'sec_r6',
          name: 'PackR6',
          availableQuantity: 5,
          sellingPriceEGP: 20,
          costPriceEGP: 15,
          fixedCostPerOrder: 0,
          isCashbackEnabled: false,
          isReferralEnabled: false,
        },
      ],
    },
  ];

  const badCustomerIds: Array<{ label: string; cid: any }> = [
    { label: 'undefined', cid: undefined },
    { label: 'empty', cid: '' },
    { label: 'whitespace', cid: '   ' },
    { label: 'padded', cid: ' cust_r6 ' },
    { label: 'missing', cid: 'missing_r6_id' },
  ];

  for (const { label, cid } of badCustomerIds) {
    resetState({
      vaultInitialBalance: 0,
      operatingBalance: 0,
      treasuries: { trust: 100, profits: 0, cashback: 0, referrals: 0, operating_expenses: 0 },
      customers: [makeCustomer('cust_r6', '+201000000961', { accountBalance: 40, balance: 40 })],
    });
    put('GAMES_TREE', games);
    const tId = `t_r6_bad_${label}`;
    const ticket: any = {
      id: tId,
      ticketNumber: `R6-BAD-${label}`,
      department: 'customers',
      customerName: 'R6 Phone Only',
      customerPhone: '+201000000961',
      status: 'new',
      isReservation: true,
      operationMode: 'reservation',
      creditDeducted: false,
      accountBalanceUsed: 20,
      cashbackUsed: 0,
      referralBalanceUsed: 0,
      totalProductsAmount: 20,
      requiredAmount: 0,
      receivedAmount: 0,
      totalCostAmount: 15,
      fixedCostAmount: 0,
      cashbackEarned: 0,
      cashbackPercent: 0,
      referralCommissionEarned: 0,
      netProfit: 5,
      totalProfitMargin: 5,
      profitSynced: true,
      stockDeducted: false,
      items: [
        {
          productId: 'prod_r6',
          productName: 'PackR6',
          gameId: 'g_r6',
          gameName: 'R6Game',
          quantity: 1,
          unitPrice: 20,
          totalPrice: 20,
          costPrice: 15,
          cashbackAmountEGP: 0,
        },
      ],
      createdAt: '2026-12-17T02:00:00.000Z',
    };
    if (cid !== undefined) ticket.customerId = cid;
    db.saveTicket(ticket);

    const snap = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
    const res = db.completeTopUpTicket(tId, 'Admin');
    assert.equal(res.success, false, `Expected failure for customerId=${label}, got ${JSON.stringify(res)}`);
    assert.deepEqual(Array.from(cache.entries()), Array.from(snap.entries()));
    assert.equal(db.getTicketById(tId)?.status, 'new');
    assert.equal(db.getTicketById(tId)?.creditDeducted, false);
    assert.equal(db.getTicketById(tId)?.stockDeducted, false);
    assert.equal(readRaw('GAMES_TREE')[0].products[0].availableQuantity, 5);
    assert.equal(db.getCustomerById('cust_r6')?.accountBalance, 40);
    assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 100);
  }

  // Legacy/unlinked completed ticket using accountBalanceUsed without valid customerId -> rejected at shift close
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 100, profits: 0 },
    customers: [makeCustomer('cust_r6', '+201000000961', { accountBalance: 40, balance: 40 })],
  });
  db.saveTicket({
    id: 't_r6_legacy_empty',
    ticketNumber: 'R6-LEG-EMP',
    department: 'customers',
    customerId: '',
    customerName: 'Legacy Empty',
    customerPhone: '+201000000961',
    status: 'completed',
    creditDeducted: true,
    accountBalanceUsed: 20,
    totalProductsAmount: 20,
    requiredAmount: 0,
    receivedAmount: 0,
    totalCostAmount: 15,
    netProfit: 5,
    totalProfitMargin: 5,
    createdAt: '2026-12-17T02:00:00.000Z',
  } as any);
  db.saveTicket({
    id: 't_r6_legacy_space',
    ticketNumber: 'R6-LEG-SPC',
    department: 'customers',
    customerId: '   ',
    customerName: 'Legacy Space',
    customerPhone: '+201000000961',
    status: 'completed',
    creditDeducted: true,
    accountBalanceUsed: 20,
    totalProductsAmount: 20,
    requiredAmount: 0,
    receivedAmount: 0,
    totalCostAmount: 15,
    netProfit: 5,
    totalProfitMargin: 5,
    createdAt: '2026-12-17T02:01:00.000Z',
  } as any);
  assert.throws(() => db.getShiftDistributionPlan(['t_r6_legacy_empty']), /معرف عميل صالح/);
  assert.throws(() => db.getShiftDistributionPlan(['t_r6_legacy_space']), /معرف عميل صالح/);

  // Cash-only sale without customerId -> completes and closes shift cleanly
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { trust: 100, profits: 0, cashback: 0, referrals: 0, operating_expenses: 0 },
  });
  db.saveTicket({
    id: 't_r6_cash_only',
    ticketNumber: 'R6-CASH-ONLY',
    department: 'customers',
    customerId: '',
    customerName: 'Walk-in Cash Customer',
    customerPhone: '',
    status: 'new',
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    totalProductsAmount: 20,
    requiredAmount: 20,
    receivedAmount: 20,
    totalCostAmount: 15,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    cashbackPercent: 0,
    referralCommissionEarned: 0,
    netProfit: 5,
    totalProfitMargin: 5,
    profitSynced: true,
    stockDeducted: true,
    items: [],
    paymentWalletId: 'op_test_wallet',
    paymentWallet: 'Test Operating Wallet',
    paymentWalletNumberId: 'op_line_1',
    createdAt: '2026-12-17T02:10:00.000Z',
  } as any);
  db.recordWalletReceivingPayment('op_test_wallet', 'op_line_1', 20, 'R6-CASH-ONLY', 'Walk-in Cash Customer', adminUser, { ticketId: 't_r6_cash_only' });
  const cashComp = db.completeTopUpTicket('t_r6_cash_only', 'Admin');
  assert.equal(cashComp.success, true, cashComp.message);
  const cashPlan = db.getShiftDistributionPlan(['t_r6_cash_only']);
  assert.equal(cashPlan.credits.trust, 0);
  const cashClose = db.closeDistributedShift({ id: 'shf_r6_cash', ticketIds: ['t_r6_cash_only'], expectedPlan: cashPlan.signature }, adminUser);
  assert.equal(cashClose.success, true, cashClose.message);
  assert.equal(money(db.getVaultBalance()), 15);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 5);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 100);
  assert.equal(money(db.getStoreWallets().find((w: any) => w.id === 'op_test_wallet').balance), 0);
});

test('T. R7 credit shift close proof: rejects unlinked/unproven pre-completed tickets across cashback, referral, trust, and mixed payments; blocks ledger reuse and ambiguous legacy rows; preserves cash-only sales', () => {
  type CreditKind = 'cashback' | 'referral' | 'account_balance';
  const fieldForKind: Record<CreditKind, 'cashbackUsed' | 'referralBalanceUsed' | 'accountBalanceUsed'> = {
    cashback: 'cashbackUsed',
    referral: 'referralBalanceUsed',
    account_balance: 'accountBalanceUsed',
  };
  const treasuryForKind: Record<CreditKind, 'cashback' | 'referrals' | 'trust'> = {
    cashback: 'cashback',
    referral: 'referrals',
    account_balance: 'trust',
  };

  const makePreCompleted = (id: string, num: string, cid: any, extras: Record<string, any> = {}) => ({
    id,
    ticketNumber: num,
    department: 'customers',
    customerId: cid,
    customerName: 'Test R7',
    customerPhone: '+201000000971',
    status: 'completed',
    creditDeducted: true,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    totalProductsAmount: 1,
    requiredAmount: 0,
    receivedAmount: 0,
    totalCostAmount: 0.75,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    cashbackPercent: 0,
    referralCommissionEarned: 0,
    netProfit: 0.25,
    totalProfitMargin: 0.25,
    profitSynced: true,
    stockDeducted: true,
    items: [],
    createdAt: '2026-12-17T03:00:00.000Z',
    ...extras,
  });

  // 1) Exact matrix for EACH credit source: empty/missing customerId, valid customer without ledger row,
  //    wrong owner ledger row, wrong amount ledger row, wrong walletType row, & valid proven row.
  for (const kind of ['cashback', 'referral', 'account_balance'] as CreditKind[]) {
    const field = fieldForKind[kind];
    const tKind = treasuryForKind[kind];
    const wrongKind: CreditKind = kind === 'cashback' ? 'referral' : 'cashback';

    const assertRejectedZeroWrite = (label: string, ticket: any, unifiedTxs: any[]) => {
      resetState({
        vaultInitialBalance: 0,
        operatingBalance: 0,
        treasuries: { cashback: 18.29, referrals: 50, trust: 100, profits: 0, operating_expenses: 0 },
        customers: [
          makeCustomer('cust_r7', '+201000000971', { cashbackBalance: 10, referralWalletBalance: 10, accountBalance: 10, balance: 10 }),
          makeCustomer('cust_r7_other', '+201000000972', { cashbackBalance: 10, referralWalletBalance: 10, accountBalance: 10, balance: 10 }),
        ],
        unifiedTxs,
      });
      db.saveTicket(ticket);
      const snap = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
      assert.throws(() => db.getShiftDistributionPlan([ticket.id]), undefined, `${kind}/${label}: expected getShiftDistributionPlan to throw`);
      const closeRes = db.closeDistributedShift({ id: `shf_${kind}_${label}`, ticketIds: [ticket.id], expectedPlan: 'x' }, adminUser);
      assert.equal(closeRes.success, false, `${kind}/${label}: closeDistributedShift must fail`);
      assert.deepEqual(Array.from(cache.entries()), Array.from(snap.entries()));
    };

    assertRejectedZeroWrite('empty_cid', makePreCompleted(`t_${kind}_emp`, `R7-${kind}-EMP`, '', { [field]: 1 }), []);
    assertRejectedZeroWrite('missing_cid', makePreCompleted(`t_${kind}_mis`, `R7-${kind}-MIS`, 'ghost_r7', { [field]: 1 }), [
      { id: `u_${kind}_mis`, customerId: 'ghost_r7', walletType: kind, type: 'redeemed', amount: 1, ticketId: `t_${kind}_mis`, orderNumber: `R7-${kind}-MIS`, operationName: 'redeemed', balanceAfter: 0, createdAt: '2026-12-17T02:55:00Z' },
    ]);
    assertRejectedZeroWrite('no_ledger', makePreCompleted(`t_${kind}_nol`, `R7-${kind}-NOL`, 'cust_r7', { [field]: 1 }), []);
    assertRejectedZeroWrite('wrong_owner', makePreCompleted(`t_${kind}_own`, `R7-${kind}-OWN`, 'cust_r7', { [field]: 1 }), [
      { id: `u_${kind}_own`, customerId: 'cust_r7_other', walletType: kind, type: 'redeemed', amount: 1, ticketId: `t_${kind}_own`, orderNumber: `R7-${kind}-OWN`, operationName: 'redeemed', balanceAfter: 9, createdAt: '2026-12-17T02:55:00Z' },
    ]);
    assertRejectedZeroWrite('wrong_amount', makePreCompleted(`t_${kind}_amt`, `R7-${kind}-AMT`, 'cust_r7', { [field]: 1 }), [
      { id: `u_${kind}_amt`, customerId: 'cust_r7', walletType: kind, type: 'redeemed', amount: 0.5, ticketId: `t_${kind}_amt`, orderNumber: `R7-${kind}-AMT`, operationName: 'redeemed', balanceAfter: 9.5, createdAt: '2026-12-17T02:55:00Z' },
    ]);
    assertRejectedZeroWrite('wrong_walletType', makePreCompleted(`t_${kind}_wtp`, `R7-${kind}-WTP`, 'cust_r7', { [field]: 1 }), [
      { id: `u_${kind}_wtp`, customerId: 'cust_r7', walletType: wrongKind, type: 'redeemed', amount: 1, ticketId: `t_${kind}_wtp`, orderNumber: `R7-${kind}-WTP`, operationName: 'redeemed', balanceAfter: 9, createdAt: '2026-12-17T02:55:00Z' },
    ]);

    // Valid proven single-source close
    resetState({
      vaultInitialBalance: 0,
      operatingBalance: 0,
      treasuries: { cashback: 18.29, referrals: 50, trust: 100, profits: 0, operating_expenses: 0 },
      customers: [makeCustomer('cust_r7', '+201000000971', { cashbackBalance: 10, referralWalletBalance: 10, accountBalance: 10, balance: 10 })],
      unifiedTxs: [
        { id: `u_${kind}_ok`, customerId: 'cust_r7', walletType: kind, type: 'redeemed', amount: 1, ticketId: `t_${kind}_ok`, orderNumber: `R7-${kind}-OK`, operationName: 'redeemed', balanceAfter: 9, createdAt: '2026-12-17T02:55:00Z' },
      ],
    });
    db.saveTicket(makePreCompleted(`t_${kind}_ok`, `R7-${kind}-OK`, 'cust_r7', { [field]: 1 }));
    const planOk = db.getShiftDistributionPlan([`t_${kind}_ok`]);
    const closeOk = db.closeDistributedShift({ id: `shf_${kind}_ok`, ticketIds: [`t_${kind}_ok`], expectedPlan: planOk.signature }, adminUser);
    assert.equal(closeOk.success, true, closeOk.message);
    const expectedAfter = kind === 'cashback' ? 17.29 : kind === 'referral' ? 49 : 99;
    assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === tKind).balance), expectedAfter);
    assert.equal(money(db.getVaultBalance()), 0.75);
    assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 0.25);
  }

  // 2) Reject reused movement ID AND ambiguous legacy untagged rows with colliding ticketNumber
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { cashback: 20, referrals: 20, trust: 20, profits: 0 },
    customers: [makeCustomer('cust_r7_rep', '+201000000973', { cashbackBalance: 10 })],
    unifiedTxs: [
      { id: 'u_shared_dup', customerId: 'cust_r7_rep', walletType: 'cashback', type: 'redeemed', amount: 1, ticketId: 't_rep_a', orderNumber: 'DUP-R7', operationName: 'redeemed', balanceAfter: 9, createdAt: '2026-12-17T02:50:00Z' },
      { id: 'u_shared_dup', customerId: 'cust_r7_rep', walletType: 'cashback', type: 'redeemed', amount: 1, ticketId: 't_rep_b', orderNumber: 'DUP-R7-B', operationName: 'redeemed', balanceAfter: 8, createdAt: '2026-12-17T02:51:00Z' },
    ],
  });
  db.saveTicket(makePreCompleted('t_rep_a', 'DUP-R7', 'cust_r7_rep', { cashbackUsed: 1 }));
  db.saveTicket(makePreCompleted('t_rep_b', 'DUP-R7-B', 'cust_r7_rep', { cashbackUsed: 1 }));
  assert.throws(() => db.getShiftDistributionPlan(['t_rep_a', 't_rep_b']), /مستخدم مسبقًا|مكرر/);

  // Ambiguous legacy untagged entry matching colliding ticketNumber -> rejected
  resetState({
    vaultInitialBalance: 0,
    operatingBalance: 0,
    treasuries: { cashback: 20 },
    customers: [makeCustomer('cust_r7_leg', '+201000000974', { cashbackBalance: 10 })],
    unifiedTxs: [
      { id: 'u_leg_untagged', customerId: 'cust_r7_leg', walletType: 'cashback', type: 'redeemed', amount: 1, orderNumber: 'LEG-COLLIDE', operationName: 'legacy', balanceAfter: 9, createdAt: '2026-12-17T02:50:00Z' },
    ],
  });
  db.saveTicket(makePreCompleted('t_leg_1', 'LEG-COLLIDE', 'cust_r7_leg', { cashbackUsed: 1 }));
  db.saveTicket(makePreCompleted('t_leg_2', 'LEG-COLLIDE', 'cust_r7_leg', { cashbackUsed: 1 }));
  assert.throws(() => db.getShiftDistributionPlan(['t_leg_1']), /ملتبسة/);

  // 3) Mixed payment (cashback 2 + referral 3 + trust 5 = 10; cost 7, profit 3):
  //    missing proof for ONE source -> rejects atomically; all 3 proven -> closes cleanly
  const makeMixedSetup = (includeRefProof: boolean) => {
    const unifiedTxs = [
      { id: 'u_mix_cb', customerId: 'cust_mix7', walletType: 'cashback', type: 'redeemed', amount: 2, ticketId: 't_mix_7', orderNumber: 'R7-MIX', operationName: 'cb', balanceAfter: 8, createdAt: '2026-12-17T02:50:00Z' },
      { id: 'u_mix_tr', customerId: 'cust_mix7', walletType: 'account_balance', type: 'redeemed', amount: 5, ticketId: 't_mix_7', orderNumber: 'R7-MIX', operationName: 'tr', balanceAfter: 5, createdAt: '2026-12-17T02:52:00Z' },
    ];
    if (includeRefProof) {
      unifiedTxs.push({ id: 'u_mix_rf', customerId: 'cust_mix7', walletType: 'referral', type: 'redeemed', amount: 3, ticketId: 't_mix_7', orderNumber: 'R7-MIX', operationName: 'rf', balanceAfter: 7, createdAt: '2026-12-17T02:51:00Z' });
    }
    resetState({
      vaultInitialBalance: 0,
      operatingBalance: 0,
      treasuries: { cashback: 20, referrals: 30, trust: 40, profits: 0 },
      customers: [makeCustomer('cust_mix7', '+201000000975', { cashbackBalance: 8, referralWalletBalance: 7, accountBalance: 5, balance: 5 })],
      unifiedTxs,
    });
    db.saveTicket(makePreCompleted('t_mix_7', 'R7-MIX', 'cust_mix7', {
      cashbackUsed: 2,
      referralBalanceUsed: 3,
      accountBalanceUsed: 5,
      totalProductsAmount: 10,
      totalCostAmount: 7,
      netProfit: 3,
      totalProfitMargin: 3,
    }));
  };

  makeMixedSetup(false);
  const snapMixBad = new Map(Array.from(cache.entries()).map(([k, v]) => [k, structuredClone(v)]));
  assert.throws(() => db.getShiftDistributionPlan(['t_mix_7']), /الإحالات/);
  assert.equal(db.closeDistributedShift({ id: 'shf_mix_bad', ticketIds: ['t_mix_7'], expectedPlan: 'x' }, adminUser).success, false);
  assert.deepEqual(Array.from(cache.entries()), Array.from(snapMixBad.entries()));

  makeMixedSetup(true);
  const mixPlan = db.getShiftDistributionPlan(['t_mix_7']);
  const mixClose = db.closeDistributedShift({ id: 'shf_mix_ok', ticketIds: ['t_mix_7'], expectedPlan: mixPlan.signature }, adminUser);
  assert.equal(mixClose.success, true, mixClose.message);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'cashback').balance), 18);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'referrals').balance), 27);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'trust').balance), 35);
  assert.equal(money(db.getFinancialTreasuries().find((t: any) => t.treasuryKind === 'profits').balance), 3);
  assert.equal(money(db.getVaultBalance()), 7);
});
