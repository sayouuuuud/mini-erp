// Phase 3 — Task 3.04 Independent Isolation & Audit Test: "الأمانات"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter against an isolated
// in-memory Supabase transport (no live network / no prod DB).
// Tests:
//   1) Trust deposit (credit balance deposit) — never turns into revenue, isolates other accounts
//   2) Cash withdrawal of 50.00 EGP (recordBalanceWithdrawal, main_balance -> treasury_trust)
//      + reversal (cancelBalanceWithdrawal) — verifies only treasury_trust moves and 0.00 on all others
//   3) Independent experiment: using accountBalanceUsed on an invoice (100 sale, 70 cost, 5 opex,
//      2 cashback earned, 3 referral earned -> profit ALWAYS 20.00, never double-deducted)
//      + shift close funding from treasury_trust
//   4) Rejection cases: overdraft, insufficient treasury_trust (incl. another customer's trust &
//      reserved funds), mismatched identity, cashier role, zero/negative amount
//   5) Idempotency / replay guards on withdrawal, cancellation, and ticket completion
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_304_trust.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import { TREASURIES, treasuryWallet } from '../src/services/shiftDistribution';

const ROOT = path.resolve(process.cwd());
const cjsRequire = createRequire(import.meta.url);
const money = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

const ADMIN_USER = { id: 'usr_admin_304', name: 'أدمن 304', fullName: 'أدمن 304', role: 'admin' };
const CASHIER_USER = { id: 'usr_cashier_304', name: 'كاشير 304', fullName: 'كاشير 304', role: 'cashier' };

// ---------------------------------------------------------------------------
// Isolated in-memory Supabase transport (supports flush + resetAndHydrate)
// ---------------------------------------------------------------------------
function createTransport(seed: { tables: Map<string, any[]>; kv: Map<string, any> }) {
  const tables = new Map<string, any[]>();
  for (const [k, v] of seed.tables.entries()) tables.set(k, structuredClone(v));
  const kv = new Map<string, any>();
  for (const [k, v] of seed.kv.entries()) kv.set(k, structuredClone(v));

  const makeQuery = (table: string) => {
    const state = {
      filters: [] as Array<(r: any) => boolean>,
      isSingle: false,
      isMaybeSingle: false,
      start: 0,
      end: undefined as number | undefined,
    };
    const exec = async () => {
      if (table === 'system_kv') {
        let rows = [...kv.entries()].map(([key, value]) => ({
          key,
          value: structuredClone(value),
          updated_at: '2026-12-18T10:00:00.000Z',
        }));
        for (const f of state.filters) rows = rows.filter(f);
        if (state.isSingle || state.isMaybeSingle) return { data: rows[0] || null, error: null };
        return { data: rows.slice(state.start, state.end), error: null };
      }
      let rows = structuredClone(tables.get(table) || []);
      for (const f of state.filters) rows = rows.filter(f);
      if (state.isSingle || state.isMaybeSingle) return { data: rows[0] || null, error: null };
      return { data: rows.slice(state.start, state.end), error: null };
    };
    const q: any = {
      select() { return q; },
      eq(col: string, val: any) { state.filters.push((r) => r[col] === val); return q; },
      in(col: string, vals: any[]) { state.filters.push((r) => vals.includes(r[col])); return q; },
      neq(col: string, val: any) { state.filters.push((r) => r[col] !== val); return q; },
      order() { return q; },
      limit() { return q; },
      range(from: number, to: number) { state.start = from; state.end = to + 1; return q; },
      single() { state.isSingle = true; return exec(); },
      maybeSingle() { state.isMaybeSingle = true; return exec(); },
      upsert: async (payload: any) => {
        const items = Array.isArray(payload) ? payload : [payload];
        if (table === 'system_kv') {
          for (const it of items) kv.set(it.key, structuredClone(it.value));
          return { data: items, error: null };
        }
        const cur = tables.get(table) || [];
        for (const it of items) {
          const idx = cur.findIndex((r) => r.id === it.id);
          if (idx >= 0) cur[idx] = { id: it.id, data: structuredClone(it.data) };
          else cur.push({ id: it.id, data: structuredClone(it.data) });
        }
        tables.set(table, cur);
        return { data: items, error: null };
      },
      delete() {
        const delFilters: Array<(r: any) => boolean> = [];
        const dq: any = {
          eq(col: string, val: any) { delFilters.push((r) => r[col] === val); return dq; },
          in(col: string, vals: any[]) { delFilters.push((r) => vals.includes(r[col])); return dq; },
          then(resolve: any) {
            if (table === 'system_kv') {
              for (const [k, v] of [...kv.entries()]) {
                if (delFilters.every((f) => f({ key: k, value: v }))) kv.delete(k);
              }
            } else {
              const cur = tables.get(table) || [];
              tables.set(table, cur.filter((r) => !delFilters.every((f) => f(r))));
            }
            return Promise.resolve({ data: null, error: null }).then(resolve);
          },
        };
        return dq;
      },
      then(resolve: any, reject: any) { return exec().then(resolve, reject); },
    };
    return q;
  };

  return {
    from: (table: string) => makeQuery(table),
    rpc: async (_fnName: string, args: any) => {
      for (const c of (args && args.p_changes) || []) {
        if (c.table === 'system_kv') {
          if (c.after === null) kv.delete(c.id);
          else kv.set(c.id, structuredClone(c.after));
          continue;
        }
        const cur = tables.get(c.table) || [];
        const idx = cur.findIndex((r) => r.id === c.id);
        if (c.after === null) {
          if (idx >= 0) cur.splice(idx, 1);
        } else if (idx >= 0) {
          cur[idx] = { id: c.id, data: structuredClone(c.after) };
        } else {
          cur.push({ id: c.id, data: structuredClone(c.after) });
        }
        tables.set(c.table, cur);
      }
      return { data: { committedAt: '2026-12-18T12:00:00.000Z' }, error: null };
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_304' } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => {},
    },
    __tables: tables,
    __kv: kv,
  };
}

let bundleDir = '';
let bundleOutfile = '';

async function ensureBundle() {
  if (bundleOutfile && fs.existsSync(bundleOutfile)) return bundleOutfile;
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-304-'));
  bundleOutfile = path.join(bundleDir, 'db_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundleOutfile,
    logLevel: 'silent',
    plugins: [
      {
        name: 'mock-supabase-304',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p304Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

function makeSeed(opts: {
  custTrust?: number;
  bystanderTrust?: number;
  withReferrer?: boolean;
  treasuryTrust?: number;
  treasuryCashback?: number;
  treasuryReferrals?: number;
  treasuryProfits?: number;
  treasuryOpEx?: number;
  mainVault?: number;
  recvBalance?: number;
  tickets?: any[];
  customerTxs?: any[];
  storeWalletTxs?: any[];
} = {}) {
  const custTrust = opts.custTrust ?? 120;
  const bystanderTrust = opts.bystanderTrust ?? 90;
  const treasuryTrust = opts.treasuryTrust ?? (custTrust + bystanderTrust);
  const treasuryCashback = opts.treasuryCashback ?? 100;
  const treasuryReferrals = opts.treasuryReferrals ?? 80;
  const treasuryProfits = opts.treasuryProfits ?? 200;
  const treasuryOpEx = opts.treasuryOpEx ?? 60;
  const mainVault = opts.mainVault ?? 1000;
  const recvBalance = opts.recvBalance ?? 0;

  const cust = {
    id: 'cust_trust_304',
    code: 'CUST-304-A',
    name: 'عميل أمانات 304',
    phone: '+201030400001',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 15,
    totalCashbackEarned: 15,
    referralWalletBalance: 25,
    totalReferralCommissionEarned: 25,
    accountBalance: custTrust,
    balance: custTrust,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-304-A',
    referredByCode: opts.withReferrer ? 'REF-304-R' : undefined,
    isArchived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const bystander = {
    id: 'cust_bystander_304',
    code: 'CUST-304-B',
    name: 'عميل ضابط 304',
    phone: '+201030400002',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 35,
    totalCashbackEarned: 35,
    referralWalletBalance: 40,
    totalReferralCommissionEarned: 40,
    accountBalance: bystanderTrust,
    balance: bystanderTrust,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-304-B',
    isArchived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const referrer = {
    id: 'cust_referrer_304',
    code: 'CUST-304-R',
    name: 'مُحيل 304',
    phone: '+201030400003',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 0,
    totalCashbackEarned: 0,
    referralWalletBalance: 0,
    totalReferralCommissionEarned: 0,
    accountBalance: 0,
    balance: 0,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-304-R',
    isArchived: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const recvWallet = {
    id: 'w_recv_304',
    name: 'فودافون كاش استقبال 304',
    type: 'operating',
    provider: 'vodafone_cash',
    currency: 'EGP',
    balance: recvBalance,
    totalReceived: recvBalance,
    totalSent: 0,
    status: 'active',
    numbers: [
      {
        id: 'ln_304_1',
        phoneNumber: '01030499999',
        ownerName: 'خط استقبال 304',
        currentBalance: recvBalance,
        dailyLimit: 200000,
        monthlyLimit: 2000000,
        dailyReceived: recvBalance,
        monthlyReceived: recvBalance,
        totalReceived: recvBalance,
        dailySent: 0,
        monthlySent: 0,
        totalSent: 0,
        status: 'active',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const treasuryBalances: Record<string, number> = {
    profits: treasuryProfits,
    cashback: treasuryCashback,
    referrals: treasuryReferrals,
    trust: treasuryTrust,
    operating_expenses: treasuryOpEx,
  };
  const treasuries = TREASURIES.map((def) => {
    const balance = treasuryBalances[def.kind];
    return {
      ...treasuryWallet(def.kind),
      balance,
      totalReceived: balance,
      totalSent: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      name: def.name,
    };
  });

  const storeWalletTxs = [
    ...(opts.storeWalletTxs || []),
    ...treasuries.map((t) => ({
      id: `stx_open_${t.id}`,
      walletId: t.id,
      walletName: t.name,
      type: 'deposit',
      amount: t.balance,
      currency: 'EGP',
      balanceBefore: 0,
      balanceAfter: t.balance,
      description: 'رصيد افتتاحي معزول',
      sourceType: 'manual_adjustment',
      referenceNumber: `OPEN-${t.id}`,
      createdAt: '2026-12-01T00:00:00.000Z',
    })),
  ];

  // Unified ledger entries matching initial cashback/referral balances so recalculation stays exact
  const unifiedTxs = [
    {
      id: 'utx_open_a_cb',
      customerId: cust.id,
      walletType: 'cashback',
      type: 'earned',
      amount: cust.cashbackBalance,
      balanceAfter: cust.cashbackBalance,
      operationName: 'رصيد كاش باك افتتاحي',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'utx_open_a_ref',
      customerId: cust.id,
      walletType: 'referral',
      type: 'earned',
      amount: cust.referralWalletBalance,
      balanceAfter: cust.referralWalletBalance,
      operationName: 'رصيد إحالة افتتاحي',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'utx_open_b_cb',
      customerId: bystander.id,
      walletType: 'cashback',
      type: 'earned',
      amount: bystander.cashbackBalance,
      balanceAfter: bystander.cashbackBalance,
      operationName: 'رصيد كاش باك افتتاحي',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'utx_open_b_ref',
      customerId: bystander.id,
      walletType: 'referral',
      type: 'earned',
      amount: bystander.referralWalletBalance,
      balanceAfter: bystander.referralWalletBalance,
      operationName: 'رصيد إحالة افتتاحي',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', [
      { id: cust.id, data: cust },
      { id: bystander.id, data: bystander },
      ...(opts.withReferrer ? [{ id: referrer.id, data: referrer }] : []),
    ]],
    ['dealers', []],
    ['tickets', (opts.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', [recvWallet, ...treasuries].map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', storeWalletTxs.map((tx) => ({ id: tx.id, data: tx }))],
    ['dealer_wallet_transactions', []],
    ['safe_transactions', []],
    ['dealer_safe_transactions', []],
    ['settlements', []],
    ['dealer_settlements', []],
    ['dealer_daily_closures', []],
    ['audit_logs', []],
    ['referrals', []],
    ['dealer_referrals', []],
    ['shift_deficits', []],
    ['jkr_wallets', []],
    ['jkr_transactions', []],
    ['expenses', []],
  ]);

  const kv = new Map<string, any>([
    ['nzm_jkr_cashback', unifiedTxs],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_customer_transactions', opts.customerTxs || []],
    ['nzm_jkr_balance_withdrawals', []],
    ['nzm_jkr_games_tree', []],
    ['nzm_jkr_first_shipping_game_tree', []],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 0, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_central_pricing_config_v3', {
      id: 'cfg', version: 1, rateUSD_EGP: 50, defaultProfitMarginPercent: 10,
      fixedCostMode: 'manual', manualFixedCostEGP: 0, monthlyBreakEvenTargetOrders: 1500,
      cashbackPercent: 0, referralPercent: 0, reservePercent: 0, developmentPercent: 0, offersPercent: 0,
    }],
    ['nzm_jkr_receipt_counters', {}],
    ['nzm_jkr_expenses', []],
  ]);

  return { tables, kv };
}

async function loadFresh(opts: Parameters<typeof makeSeed>[0] = {}) {
  const outfile = await ensureBundle();
  const seed = makeSeed(opts);
  const transport = createTransport(seed);
  (globalThis as any).__p304Transport = transport;

  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, String(v)),
    removeItem: (k: string) => mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: any;
    constructor(type: string, o?: any) { this.type = type; this.detail = o?.detail; }
  };
  (globalThis as any).Event = class {
    type: string;
    constructor(type: string) { this.type = type; }
  };
  (globalThis as any).window = {
    localStorage: (globalThis as any).localStorage,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  delete cjsRequire.cache[cjsRequire.resolve(outfile)];
  const mod = cjsRequire(outfile);
  const { db, supabaseStorage, initialSettings } = mod;
  transport.__kv.set('nzm_jkr_settings', {
    ...initialSettings,
    companyName: 'JKR Test 304',
    currency: 'EGP',
    vaultInitialBalance: opts.mainVault ?? 1000,
    cashbackRate: 0,
    referralCommissionPercent: 0,
  });
  await supabaseStorage.resetAndHydrate();

  const rehydrate = async () => {
    await supabaseStorage.flush();
    await supabaseStorage.resetAndHydrate();
  };

  return { db, supabaseStorage, transport, rehydrate };
}

function snapshot(db: any) {
  const wallets = db.getStoreWallets();
  const getW = (id: string) => money(wallets.find((w: any) => w.id === id)?.balance ?? 0);
  const vault = money(db.getMainVaultSummary().balanceEGP);
  const operating = getW('w_recv_304');
  const treasuries = {
    profits: getW('treasury_profits'),
    cashback: getW('treasury_cashback'),
    referrals: getW('treasury_referrals'),
    trust: getW('treasury_trust'),
    operating_expenses: getW('treasury_operating_expenses'),
  };
  const totalCash = money(
    vault +
      operating +
      treasuries.profits +
      treasuries.cashback +
      treasuries.referrals +
      treasuries.trust +
      treasuries.operating_expenses
  );
  const cust = db.getCustomerById('cust_trust_304');
  const by = db.getCustomerById('cust_bystander_304');
  const custTxs = db.getCustomerTransactions ? db.getCustomerTransactions() : [];
  const unified = db.getUnifiedWalletTransactions ? db.getUnifiedWalletTransactions() : [];
  const swTxs = db.getStoreWalletTransactions ? db.getStoreWalletTransactions() : [];
  const safeTxs = db.getSafeTransactions ? db.getSafeTransactions() : [];

  return {
    vault,
    operating,
    treasuries,
    wTrust: getW('w_trust'),
    wProfits: getW('w_profits'),
    wCashback: getW('w_cashback'),
    wReferrals: getW('w_referrals'),
    wOpEx: getW('w_operating_expenses'),
    totalCash,
    cust: {
      account: money(cust?.accountBalance ?? cust?.balance ?? 0),
      cashback: money(cust?.cashbackBalance ?? 0),
      referral: money(cust?.referralWalletBalance ?? 0),
      txCount: custTxs.filter((t: any) => t.customerId === 'cust_trust_304').length,
      unifiedCount: unified.filter((t: any) => t.customerId === 'cust_trust_304').length,
    },
    bystander: {
      account: money(by?.accountBalance ?? by?.balance ?? 0),
      cashback: money(by?.cashbackBalance ?? 0),
      referral: money(by?.referralWalletBalance ?? 0),
      txCount: custTxs.filter((t: any) => t.customerId === 'cust_bystander_304').length,
      unifiedCount: unified.filter((t: any) => t.customerId === 'cust_bystander_304').length,
    },
    storeWalletTxCount: swTxs.length,
    safeTxCount: safeTxs.length,
    expensesCount: (db.getExpenses ? db.getExpenses(false) : []).length,
    withdrawalsCount: (db.getBalanceWithdrawals ? db.getBalanceWithdrawals() : []).length,
    totalRevenue: money(db.getFinanceMetrics('all', 'all', 'customers').totalRevenue ?? 0),
  };
}

// ===========================================================================
// 1. Trust Deposit -> Withdrawal of 50.00 -> Reversal (isolated & zero revenue)
// ===========================================================================
test('3.04-1: إيداع أمانة ثم سحب 50.00 وعكسه — خزنة الأمانات فقط تتأثر ولا يتحول الحق إلى إيراد', async () => {
  const { db, rehydrate } = await loadFresh({
    custTrust: 20,
    bystanderTrust: 90,
    treasuryTrust: 110,
  });

  const beforeDeposit = snapshot(db);

  // (أ) إيداع أمانة 80.00 للعميل (حق دائن، وليس إيراد بيع)
  db.addCustomerTransaction(
    'cust_trust_304',
    'deposit',
    80,
    'إيداع أمانة مسبقة لشحن قادم',
    ADMIN_USER.fullName,
    'DEP-TRUST-304'
  );
  // تمويل خزنة الأمانات بنفس الإيداع النقدي 80.00
  const trustWallets = db.getStoreWallets();
  const tr = trustWallets.find((w: any) => w.id === 'treasury_trust');
  tr.balance = money(tr.balance + 80);
  tr.totalReceived = money((tr.totalReceived || 0) + 80);
  db.saveStoreWallet(tr);
  db.addStoreWalletTransaction({
    walletId: 'treasury_trust',
    walletName: tr.name,
    type: 'deposit',
    amount: 80,
    currency: 'EGP',
    balanceBefore: 110,
    balanceAfter: 190,
    description: 'تمويل خزنة الأمانات بإيداع العميل',
    referenceNumber: 'DEP-TRUST-304',
    sourceType: 'manual_adjustment',
    performedBy: ADMIN_USER,
  });

  await rehydrate();
  const afterDeposit = snapshot(db);
    // Verify 3.04-1: deposit 80 adds to customer accountBalance and main vault (never revenue)
  assert.equal(money(afterDeposit.cust.account - beforeDeposit.cust.account), 80, 'cust account +80.00');
  assert.equal(money(afterDeposit.treasuries.trust - beforeDeposit.treasuries.trust), 80, 'treasury_trust +80.00');
  assert.equal(afterDeposit.totalRevenue, 0, 'trust deposit MUST NOT become sales revenue');
  assert.equal(money(afterDeposit.bystander.account - beforeDeposit.bystander.account), 0, 'bystander untouched');
  assert.equal(afterDeposit.bystander.txCount, 0, 'bystander 0 new txs');

  // (ب) سحب 50.00 من الأمانات عبر recordBalanceWithdrawal
  const wdId = 'WD-TRUST-304-50';
  const wdRes = db.recordBalanceWithdrawal(
    {
      id: wdId,
      partyId: 'cust_trust_304',
      partyName: 'عميل أمانات 304',
      partyPhone: '+201030400001',
      partyType: 'customer',
      totalAmount: 50,
      items: [{ walletType: 'main', amount: 50 }],
      status: 'completed',
      notes: 'سحب أمانة 50 جنيه',
      createdAt: '2026-12-18T11:00:00.000Z',
    },
    ADMIN_USER
  );
  assert.equal(wdRes.success, true, `Withdrawal should succeed, got: ${wdRes.message}`);
  const afterWdLocal = snapshot(db);

  // Duplicate withdrawal with same id MUST be rejected
  const wdDup = db.recordBalanceWithdrawal(
    {
      id: wdId,
      partyId: 'cust_trust_304',
      partyName: 'عميل أمانات 304',
      partyPhone: '+201030400001',
      partyType: 'customer',
      totalAmount: 50,
      items: [{ walletType: 'main', amount: 50 }],
      status: 'completed',
      notes: 'تكرار السحب',
      createdAt: '2026-12-18T11:00:00.000Z',
    },
    ADMIN_USER
  );
  assert.equal(wdDup.success, false, 'Duplicate withdrawal ID must be rejected');

  await rehydrate();
  const afterWdReload = snapshot(db);

  for (const [label, snap] of [['afterWdLocal', afterWdLocal], ['afterWdReload', afterWdReload]] as const) {
    assert.equal(money(snap.treasuries.trust - afterDeposit.treasuries.trust), -50, `${label}: treasury_trust -50.00`);
    assert.equal(money(snap.cust.account - afterDeposit.cust.account), -50, `${label}: cust.account -50.00`);
    assert.equal(money(snap.totalCash - afterDeposit.totalCash), -50, `${label}: totalCash -50.00`);
    assert.equal(money(snap.vault - afterDeposit.vault), 0, `${label}: main vault 0.00`);
    assert.equal(money(snap.operating - afterDeposit.operating), 0, `${label}: operating 0.00`);
    assert.equal(money(snap.treasuries.profits - afterDeposit.treasuries.profits), 0, `${label}: profits 0.00`);
    assert.equal(money(snap.treasuries.cashback - afterDeposit.treasuries.cashback), 0, `${label}: cashback 0.00`);
    assert.equal(money(snap.treasuries.referrals - afterDeposit.treasuries.referrals), 0, `${label}: referrals 0.00`);
    assert.equal(money(snap.treasuries.operating_expenses - afterDeposit.treasuries.operating_expenses), 0, `${label}: opex 0.00`);
    assert.equal(money(snap.bystander.account - afterDeposit.bystander.account), 0, `${label}: bystander 0.00`);
    assert.equal(snap.bystander.txCount, 0, `${label}: bystander 0 txs`);
    assert.equal(snap.expensesCount, 0, `${label}: no expense created`);
    assert.equal(snap.totalRevenue, 0, `${label}: no revenue created`);
  }

  // (ج) عكس السحب عبر cancelBalanceWithdrawal + منع تكرار العكس
  const cancelRes = db.cancelBalanceWithdrawal(wdId, 'إلغاء سحب الأمانة', false, ADMIN_USER);
  assert.equal(cancelRes.success, true, `Cancel withdrawal should succeed, got: ${cancelRes.message}`);
  const afterCancelLocal = snapshot(db);

  const cancelDup = db.cancelBalanceWithdrawal(wdId, 'تكرار الإلغاء', false, ADMIN_USER);
  assert.equal(cancelDup.success, false, 'Duplicate cancellation must be rejected');

  await rehydrate();
  const afterCancelReload = snapshot(db);

  for (const [label, snap] of [['afterCancelLocal', afterCancelLocal], ['afterCancelReload', afterCancelReload]] as const) {
    assert.equal(money(snap.treasuries.trust - afterDeposit.treasuries.trust), 0, `${label}: treasury_trust restored to +0.00 net`);
    assert.equal(money(snap.cust.account - afterDeposit.cust.account), 0, `${label}: cust.account restored to +0.00 net`);
    assert.equal(money(snap.totalCash - afterDeposit.totalCash), 0, `${label}: totalCash restored`);
    assert.equal(money(snap.vault - afterDeposit.vault), 0, `${label}: main vault 0.00`);
    assert.equal(money(snap.treasuries.profits - afterDeposit.treasuries.profits), 0, `${label}: profits 0.00`);
    assert.equal(money(snap.treasuries.cashback - afterDeposit.treasuries.cashback), 0, `${label}: cashback 0.00`);
    assert.equal(money(snap.treasuries.referrals - afterDeposit.treasuries.referrals), 0, `${label}: referrals 0.00`);
    assert.equal(money(snap.treasuries.operating_expenses - afterDeposit.treasuries.operating_expenses), 0, `${label}: opex 0.00`);
    assert.equal(money(snap.bystander.account - afterDeposit.bystander.account), 0, `${label}: bystander 0.00`);
    assert.equal(snap.bystander.txCount, 0, `${label}: bystander 0 txs`);
    assert.equal(snap.totalRevenue, 0, `${label}: revenue remains 0.00`);
  }
});

// ===========================================================================
// 2. Using accountBalanceUsed on an invoice never lowers profit twice
// ===========================================================================
test('3.04-2: استخدام الرصيد الدائن (accountBalanceUsed) في فاتورة لا يخفض الربح مرتين ويموّل من الأمانات عند الإغلاق', async () => {
  // Reference 100-unit sale:
  // sale 100, FIFO cost 70, operating 5, cashbackEarned 2, referral 3 -> profit MUST BE 20.00
  // whether paid 100 cash OR 60 cash + 40 accountBalanceUsed.
  const ticket = {
    id: 'tkt_trust_use_304',
    ticketNumber: 'TKT-304-TRUST-USE',
    customerId: 'cust_trust_304',
    customerName: 'عميل أمانات 304',
    customerPhone: '+201030400001',
    status: 'new',
    requiredAmount: 100,
    receivedAmount: 60,
    accountBalanceUsed: 40,
    creditDeducted: false,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    cashbackEarned: 2,
    referralPercent: 3,
    referralCommissionEarned: 3,
    fixedCostAmount: 5,
    totalCostAmount: 70,
    actualCostEGP: 70,
    netProfit: 20,
    paymentWalletId: 'w_recv_304',
    receivingWalletId: 'w_recv_304',
    receivingLineId: 'ln_304_1',
    receivingPhone: '01030499999',
    createdAt: '2026-12-18T11:30:00.000Z',
    items: [{ productId: 'p1', productName: 'باقة شحن 100', quantity: 1, price: 100, cost: 70 }],
  };

  const { db, rehydrate } = await loadFresh({
    custTrust: 120,
    bystanderTrust: 90,
    withReferrer: true,
    treasuryTrust: 210,
    treasuryCashback: 100,
    treasuryReferrals: 80,
    treasuryProfits: 200,
    treasuryOpEx: 60,
    mainVault: 1000,
    recvBalance: 60,
    tickets: [ticket],
    storeWalletTxs: [
      {
        id: 'stx_recv_tkt_trust_use_304',
        walletId: 'w_recv_304',
        walletName: 'فودافون كاش استقبال 304',
        walletNumberId: 'ln_304_1',
        walletPhoneNumber: '01030499999',
        type: 'deposit',
        amount: 60,
        currency: 'EGP',
        balanceBefore: 0,
        balanceAfter: 60,
        description: 'تحصيل نقدي لتذكرة TKT-304-TRUST-USE',
        referenceNumber: 'TKT-304-TRUST-USE',
        sourceTicketId: 'tkt_trust_use_304',
        sourceTicketNumber: 'TKT-304-TRUST-USE',
        sourceType: 'ticket',
        createdAt: '2026-12-18T11:30:00.000Z',
      },
    ],
  });

  const before = snapshot(db);
  const res1 = db.completeTopUpTicket('tkt_trust_use_304', ADMIN_USER.fullName, true);
  assert.equal(res1.success, true, `Complete ticket should succeed, got: ${res1.message}`);

  // Replay completion MUST fail with no extra deduction
  const resDup = db.completeTopUpTicket('tkt_trust_use_304', ADMIN_USER.fullName, true);
  assert.equal(resDup.success, false, 'Duplicate ticket completion must be rejected');

  await rehydrate();
  const afterComplete = snapshot(db);
  const completedTkt = db.getTicketById('tkt_trust_use_304');

  // Profit must remain 20.00 (NOT reduced by accountBalanceUsed=40)
  assert.equal(money(completedTkt.netProfit), 20, 'netProfit must stay 20.00 (accountBalanceUsed is payment, not expense)');
  assert.equal(money(afterComplete.cust.account - before.cust.account), -40, 'cust.account -40.00 once');
  assert.equal(money(afterComplete.treasuries.trust - before.treasuries.trust), 0, 'treasury_trust untouched before shift close');
  assert.equal(money(afterComplete.bystander.account - before.bystander.account), 0, 'bystander untouched');
  assert.equal(afterComplete.bystander.txCount, 0, 'bystander 0 new txs');

  // Shift distribution plan & close
  const plan = db.getShiftDistributionPlan([completedTkt.id]);
  assert.equal(money(plan.destinations.profits), 20, 'plan profit must be 20.00');
  assert.equal(money(plan.credits.trust), 40, 'plan trust credit funding must be 40.00');
  assert.equal(money(plan.destinations.operating_expenses), 5, 'plan operating must be 5.00');
  assert.equal(money(plan.destinations.cashback), 2, 'plan cashbackEarned must be 2.00');
  assert.equal(money(plan.destinations.referrals), 3, 'plan referralEarned must be 3.00');

  const closeRes = db.closeDistributedShift(
    { id: 'shf_trust_304', ticketIds: [completedTkt.id], expectedPlan: plan.signature, notes: 'تصفية استخدام أمانات 304' },
    ADMIN_USER
  );
  assert.equal(closeRes.success, true, `Shift close must succeed, got: ${closeRes.message}`);

  // Replay close MUST fail
  const closeDup = db.closeDistributedShift(
    { id: 'shf_trust_304_dup', ticketIds: [completedTkt.id], expectedPlan: plan.signature, notes: 'تكرار التصفية' },
    ADMIN_USER
  );
  assert.equal(closeDup.success, false, 'Duplicate shift close must be rejected');

  await rehydrate();
  const afterClose = snapshot(db);

  // Conservation of cash on shift close:
  // Sources: operating 60 + trust 40 = 100
  // Targets: main vault +70, profits +20, opex +5, cashback +2, referrals +3 = 100
  assert.equal(money(afterClose.totalCash - before.totalCash), 0, 'totalCash conserved across shift close');
  assert.equal(money(afterClose.operating - before.operating), -60, 'operating line swept -60.00');
  assert.equal(money(afterClose.treasuries.trust - before.treasuries.trust), -40, 'treasury_trust funded -40.00 once');
  assert.equal(money(afterClose.vault - before.vault), 70, 'main vault +70.00 cost recovery');
  assert.equal(money(afterClose.treasuries.profits - before.treasuries.profits), 20, 'treasury_profits +20.00');
  assert.equal(money(afterClose.treasuries.operating_expenses - before.treasuries.operating_expenses), 5, 'treasury_opex +5.00');
  assert.equal(money(afterClose.treasuries.cashback - before.treasuries.cashback), 2, 'treasury_cashback +2.00');
  assert.equal(money(afterClose.treasuries.referrals - before.treasuries.referrals), 3, 'treasury_referrals +3.00');
  assert.equal(money(afterClose.bystander.account - before.bystander.account), 0, 'bystander untouched after close');
});

// ===========================================================================
// 3. Rejections: overdraft, insufficient treasury_trust, wrong identity, cashier, zero/negative
// ===========================================================================
test('3.04-3: رفض السحب (تجاوز الرصيد، عجز خزنة الأمانات، هوية خاطئة، صلاحية كاشير، مبلغ صفري/سالب) دون أي أثر', async () => {
  const { db, rehydrate } = await loadFresh({
    custTrust: 120,
    bystanderTrust: 90,
    treasuryTrust: 40, // deliberately less than 50 and less than custTrust
  });

  const before = snapshot(db);

  const attempt = (label: string, payload: any, actor: any) => {
    const res = db.recordBalanceWithdrawal(payload, actor);
    assert.equal(res.success, false, `${label}: must be rejected`);
  };

  // Non-admin cashier
  attempt('cashier role', {
    id: 'WD-REJ-ROLE',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400001',
    partyType: 'customer',
    totalAmount: 10,
    items: [{ walletType: 'main', amount: 10 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, CASHIER_USER);

  // Overdraft > customer trust balance
  attempt('overdraft > customer balance', {
    id: 'WD-REJ-OVER',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400001',
    partyType: 'customer',
    totalAmount: 150,
    items: [{ walletType: 'main', amount: 150 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, ADMIN_USER);

  // Insufficient treasury_trust (customer has 120, treasury_trust only has 40)
  attempt('insufficient treasury_trust', {
    id: 'WD-REJ-TREAS',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400001',
    partyType: 'customer',
    totalAmount: 50,
    items: [{ walletType: 'main', amount: 50 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, ADMIN_USER);

  // Mismatched phone vs partyId
  attempt('mismatched phone', {
    id: 'WD-REJ-ID',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400002', // belongs to bystander
    partyType: 'customer',
    totalAmount: 10,
    items: [{ walletType: 'main', amount: 10 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, ADMIN_USER);

  // Zero and negative amounts
  attempt('zero amount', {
    id: 'WD-REJ-ZERO',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400001',
    partyType: 'customer',
    totalAmount: 0,
    items: [{ walletType: 'main', amount: 0 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, ADMIN_USER);

  attempt('negative amount', {
    id: 'WD-REJ-NEG',
    partyId: 'cust_trust_304',
    partyName: 'عميل أمانات 304',
    partyPhone: '+201030400001',
    partyType: 'customer',
    totalAmount: -20,
    items: [{ walletType: 'main', amount: -20 }],
    status: 'completed',
    createdAt: '2026-12-18T12:00:00.000Z',
  }, ADMIN_USER);

  await rehydrate();
  const after = snapshot(db);
  assert.deepEqual(after, before, 'Rejected withdrawals must produce zero change across all accounts and ledgers');
});
