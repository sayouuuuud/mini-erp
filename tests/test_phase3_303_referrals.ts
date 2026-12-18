// Phase 3 — Task 3.03 Independent Isolation & Audit Test: "الإحالات"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter against an isolated
// in-memory Supabase transport (no live network / no prod DB).
// Tests:
//   1) Referral commission award (referral earned) + duplicate completion guard
//   2) Referral balance usage on invoice (referralBalanceUsed) + duplicate guard
//   3) Cash withdrawal of 30.00 EGP (recordBalanceWithdrawal) + duplicate guard
//   4) Reversal of withdrawal (cancelBalanceWithdrawal) + duplicate guard
//   5) Rejection cases (overdraft, insufficient treasury_referrals, mismatched phone, non-admin)
//   6) Non-participating bystander beneficiary isolation (non-zero balances, 0.00 delta, 0 new entries)
//   7) Cairo timezone period isolation via getFinanceMetrics (commission outside period excluded)
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_303_referrals.ts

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

const ADMIN_USER = { id: 'usr_admin_303', name: 'أدمن 303', fullName: 'أدمن 303', role: 'admin' };
const CASHIER_USER = { id: 'usr_cashier_303', name: 'كاشير 303', fullName: 'كاشير 303', role: 'cashier' };

// ---------------------------------------------------------------------------
// Isolated in-memory Supabase transport (supports flush + resetAndHydrate)
// ---------------------------------------------------------------------------
function createTransport(seed: { tables: Map<string, any[]>; kv: Map<string, any> }) {
  const tables = new Map<string, any[]>();
  for (const [k, v] of seed.tables.entries()) tables.set(k, structuredClone(v));
  const kv = new Map<string, any>();
  for (const [k, v] of seed.kv.entries()) kv.set(k, structuredClone(v));

  const makeQuery = (table: string) => {
    const state = { filters: [] as Array<(r: any) => boolean>, isSingle: false, isMaybeSingle: false, start: 0, end: undefined as number | undefined };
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
      getSession: async () => ({ data: { session: { access_token: 'tok_303' } }, error: null }),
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-303-'));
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
        name: 'mock-supabase-303',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p303Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

interface SeedOptions {
  referrerRef?: number;
  buyerRef?: number;
  bystanderRef?: number;
  treasuryReferrals?: number;
  tickets?: any[];
  extraUnifiedTxs?: any[];
  referrals?: any[];
}

function makeSeed(opts: SeedOptions = {}) {
  const seedDate = '2026-12-10T10:00:00.000Z';
  const referrerRef = opts.referrerRef ?? 50;
  const buyerRef = opts.buyerRef ?? 15;
  const bystanderRef = opts.bystanderRef ?? 75;
  const treasuryReferrals = opts.treasuryReferrals ?? money(referrerRef + buyerRef + bystanderRef);

  const referrer = {
    id: 'cust_referrer_303',
    code: 'CUST-REF-303',
    name: 'المستفيد المشارك 303',
    phone: '+201030300001',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 25,
    totalCashbackEarned: 25,
    referralWalletBalance: referrerRef,
    totalReferralCommissionEarned: referrerRef,
    accountBalance: 80,
    balance: 80,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'CODE-REF-303',
    isArchived: false,
    createdAt: seedDate,
    updatedAt: seedDate,
  };

  const buyer = {
    id: 'cust_buyer_303',
    code: 'CUST-BUY-303',
    name: 'العميل المحال 303',
    phone: '+201030300002',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 10,
    totalCashbackEarned: 10,
    referralWalletBalance: buyerRef,
    totalReferralCommissionEarned: buyerRef,
    accountBalance: 40,
    balance: 40,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'CODE-BUY-303',
    referredByCode: 'CODE-REF-303',
    referrerId: 'cust_referrer_303',
    referralLinkedAt: seedDate,
    isArchived: false,
    createdAt: seedDate,
    updatedAt: seedDate,
  };

  const soloCustomer = {
    id: 'cust_solo_303',
    code: 'CUST-SOLO-303',
    name: 'عميل مستخدم للإحالة فقط 303',
    phone: '+201030300004',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 12,
    totalCashbackEarned: 12,
    referralWalletBalance: 50,
    totalReferralCommissionEarned: 50,
    accountBalance: 30,
    balance: 30,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'CODE-SOLO-303',
    isArchived: false,
    createdAt: seedDate,
    updatedAt: seedDate,
  };

  const bystander = {
    id: 'cust_bystander_303',
    code: 'CUST-BY-303',
    name: 'مستفيد غير مشارك 303',
    phone: '+201030300003',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 35,
    totalCashbackEarned: 35,
    referralWalletBalance: bystanderRef,
    totalReferralCommissionEarned: bystanderRef,
    accountBalance: 120,
    balance: 120,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'CODE-BY-303',
    isArchived: false,
    createdAt: seedDate,
    updatedAt: seedDate,
  };

  const openingUnifiedTxs: any[] = [
    { id: 'u_open_ref_1', customerId: referrer.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات', amount: referrerRef, balanceAfter: referrerRef, createdAt: seedDate },
    { id: 'u_open_ref_2', customerId: buyer.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات', amount: buyerRef, balanceAfter: buyerRef, createdAt: seedDate },
    { id: 'u_open_ref_3', customerId: bystander.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات', amount: bystanderRef, balanceAfter: bystanderRef, createdAt: seedDate },
    { id: 'u_open_ref_4', customerId: soloCustomer.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات', amount: 50, balanceAfter: 50, createdAt: seedDate },
    { id: 'u_open_cb_1', customerId: referrer.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك', amount: 25, balanceAfter: 25, createdAt: seedDate },
    { id: 'u_open_cb_2', customerId: buyer.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك', amount: 10, balanceAfter: 10, createdAt: seedDate },
    { id: 'u_open_cb_3', customerId: bystander.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك', amount: 35, balanceAfter: 35, createdAt: seedDate },
    { id: 'u_open_cb_4', customerId: soloCustomer.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك', amount: 12, balanceAfter: 12, createdAt: seedDate },
  ];

  const treasuryBalances: Record<string, number> = {
    profits: 100,
    cashback: 82,
    referrals: treasuryReferrals,
    trust: 270,
    operating_expenses: 45,
  };

  const treasuryWallets = TREASURIES.map((t) => ({
    ...treasuryWallet(t.kind),
    balance: treasuryBalances[t.kind] ?? 0,
  }));

  const ledgerWallets = [
    { id: 'w_profits', name: 'محفظة الأرباح', type: 'system', systemType: 'profits', currency: 'EGP', balance: 100, totalReceived: 100, totalWithdrawn: 0, isActive: true, createdAt: seedDate, updatedAt: seedDate },
    { id: 'w_cashback', name: 'محفظة الكاش باك', type: 'system', systemType: 'cashback', currency: 'EGP', balance: 82, totalReceived: 82, totalWithdrawn: 0, isActive: true, createdAt: seedDate, updatedAt: seedDate },
    { id: 'w_referrals', name: 'محفظة الإحالات', type: 'system', systemType: 'referrals', currency: 'EGP', balance: money(referrerRef + buyerRef + bystanderRef + 50), totalReceived: money(referrerRef + buyerRef + bystanderRef + 50), totalWithdrawn: 0, isActive: true, createdAt: seedDate, updatedAt: seedDate },
    { id: 'w_trust', name: 'محفظة الأمانات', type: 'system', systemType: 'trust', currency: 'EGP', balance: 270, totalReceived: 270, totalWithdrawn: 0, isActive: true, createdAt: seedDate, updatedAt: seedDate },
    { id: 'w_operating_expenses', name: 'محفظة مصاريف التشغيل', type: 'system', systemType: 'operating_expenses', currency: 'EGP', balance: 45, totalReceived: 45, totalWithdrawn: 0, isActive: true, createdAt: seedDate, updatedAt: seedDate },
  ];

  const operatingWallet = {
    id: 'op_test_wallet',
    name: 'محفظة الاستقبال والتشغيل',
    type: 'operating',
    currency: 'EGP',
    balance: 500,
    allowWithdrawal: true,
    controlledBy: 'owner',
    numbers: [
      {
        id: 'op_line_1',
        phoneNumber: '01099990001',
        currentBalance: 500,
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
    createdAt: seedDate,
    updatedAt: seedDate,
  };

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', [
      { id: referrer.id, data: referrer },
      { id: buyer.id, data: buyer },
      { id: soloCustomer.id, data: soloCustomer },
      { id: bystander.id, data: bystander },
    ]],
    ['dealers', []],
    ['tickets', (opts.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', [operatingWallet, ...treasuryWallets, ...ledgerWallets].map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', []],
    ['dealer_wallet_transactions', []],
    ['safe_transactions', []],
    ['dealer_safe_transactions', []],
    ['settlements', []],
    ['dealer_settlements', []],
    ['dealer_daily_closures', []],
    ['audit_logs', []],
    ['referrals', (opts.referrals || []).map((r) => ({ id: r.id, data: r }))],
    ['dealer_referrals', []],
    ['shift_deficits', []],
    ['jkr_wallets', []],
    ['jkr_transactions', []],
  ]);

  const kv = new Map<string, any>([
    ['nzm_jkr_cashback', [...openingUnifiedTxs, ...(opts.extraUnifiedTxs || [])]],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_customer_transactions', []],
    ['nzm_jkr_balance_withdrawals', []],
    ['nzm_jkr_games_tree', []],
    ['nzm_jkr_first_shipping_game_tree', []],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 0, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_central_pricing_config_v3', {
      id: 'cfg', version: 1, rateUSD_EGP: 50, defaultProfitMarginPercent: 10,
      fixedCostMode: 'manual', manualFixedCostEGP: 0, monthlyBreakEvenTargetOrders: 1500,
      cashbackPercent: 0, referralPercent: 10, reservePercent: 0, developmentPercent: 0, offersPercent: 0,
    }],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  return { tables, kv };
}

async function loadFresh(seedOpts: SeedOptions = {}) {
  const outfile = await ensureBundle();
  const seed = makeSeed(seedOpts);
  const transport = createTransport(seed);
  (globalThis as any).__p303Transport = transport;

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

  // Ensure settings with non-zero main vault balance exist in KV before hydration
  transport.__kv.set('nzm_jkr_settings', { ...initialSettings, vaultInitialBalance: 300 });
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
  const getCust = (id: string) => db.getCustomerById(id);
  const unified = db.getUnifiedWalletTransactions();
  const swTxs = db.getStoreWalletTransactions();
  const vault = money(db.getMainVaultSummary ? db.getMainVaultSummary().balanceEGP : (db.getSettings()?.vaultInitialBalance ?? 0));

  const treasuries = {
    referrals: getW('treasury_referrals'),
    profits: getW('treasury_profits'),
    cashback: getW('treasury_cashback'),
    trust: getW('treasury_trust'),
    operating_expenses: getW('treasury_operating_expenses'),
  };
  const operating = getW('op_test_wallet');
  const totalCash = money(
    vault +
    operating +
    treasuries.referrals +
    treasuries.profits +
    treasuries.cashback +
    treasuries.trust +
    treasuries.operating_expenses
  );

  const ref = getCust('cust_referrer_303');
  const buyer = getCust('cust_buyer_303');
  const solo = getCust('cust_solo_303');
  const by = getCust('cust_bystander_303');

  return {
    vault,
    operating,
    treasuries,
    ledgerReferrals: getW('w_referrals'),
    totalCash,
    referrer: {
      referral: money(ref?.referralWalletBalance ?? 0),
      cashback: money(ref?.cashbackBalance ?? 0),
      account: money(ref?.accountBalance ?? 0),
      earned: money(ref?.totalReferralCommissionEarned ?? 0),
      txCount: unified.filter((t: any) => t.customerId === 'cust_referrer_303').length,
    },
    buyer: {
      referral: money(buyer?.referralWalletBalance ?? 0),
      cashback: money(buyer?.cashbackBalance ?? 0),
      account: money(buyer?.accountBalance ?? 0),
      txCount: unified.filter((t: any) => t.customerId === 'cust_buyer_303').length,
    },
    solo: {
      referral: money(solo?.referralWalletBalance ?? 0),
      cashback: money(solo?.cashbackBalance ?? 0),
      account: money(solo?.accountBalance ?? 0),
      txCount: unified.filter((t: any) => t.customerId === 'cust_solo_303').length,
    },
    bystander: {
      referral: money(by?.referralWalletBalance ?? 0),
      cashback: money(by?.cashbackBalance ?? 0),
      account: money(by?.accountBalance ?? 0),
      txCount: unified.filter((t: any) => t.customerId === 'cust_bystander_303').length,
    },
    storeWalletTxCount: swTxs.length,
    unifiedTxCount: unified.length,
    withdrawalsCount: db.getBalanceWithdrawals ? db.getBalanceWithdrawals().length : 0,
  };
}

// ===========================================================================
// 1. Referral Earned (commission award) + duplicate completion guard
// ===========================================================================
test('3.03-1: منح عمولة الإحالة (referral earned) مع عزل المستفيد غير المشارك ومنع التكرار', async () => {
  const { db, rehydrate } = await loadFresh({
    tickets: [
      {
        id: 'tkt_ref_earn_1',
        ticketNumber: 'TKT-303-EARN-1',
        customerId: 'cust_buyer_303',
        customerName: 'العميل المحال 303',
        customerPhone: '+201030300002',
        status: 'pending',
        requiredAmount: 200,
        receivedAmount: 200,
        cashbackUsed: 0,
        referralBalanceUsed: 0,
        accountBalanceUsed: 0,
        referralPercent: 10,
        referralCommissionEarned: 20,
        createdAt: '2026-12-18T10:00:00.000Z',
        items: [{ productId: 'p1', productName: 'باقة شحن', quantity: 1, price: 200, cost: 160 }],
      },
    ],
  });

  const before = snapshot(db);
  const res1 = db.completeTopUpTicket('tkt_ref_earn_1', ADMIN_USER.fullName, true);
  assert.equal(res1.success, true, `Expected completion success, got: ${res1.message}`);
  const after = snapshot(db);

  // Duplicate completion must be rejected without awarding commission again
  const resDup = db.completeTopUpTicket('tkt_ref_earn_1', ADMIN_USER.fullName, true);
  assert.equal(resDup.success, false, 'Duplicate completion must be rejected');

  await rehydrate();
  const afterHydrate = snapshot(db);

  for (const [label, snap] of [['before-hydrate', after], ['after-hydrate', afterHydrate]] as const) {
    assert.equal(money(snap.referrer.referral - before.referrer.referral), 20, `${label}: referrer referralWalletBalance +20.00`);
    assert.equal(money(snap.referrer.earned - before.referrer.earned), 20, `${label}: referrer totalReferralCommissionEarned +20.00`);
    assert.equal(money(snap.ledgerReferrals - before.ledgerReferrals), 20, `${label}: w_referrals +20.00`);
    assert.equal(snap.referrer.txCount - before.referrer.txCount, 1, `${label}: exactly 1 new tx for referrer`);

    // Earning commission must not move cash out of treasuries
    assert.equal(money(snap.treasuries.referrals - before.treasuries.referrals), 0, `${label}: treasury_referrals unchanged on earn`);
    assert.equal(money(snap.treasuries.profits - before.treasuries.profits), 0, `${label}: treasury_profits unchanged`);
    assert.equal(money(snap.treasuries.cashback - before.treasuries.cashback), 0, `${label}: treasury_cashback unchanged`);
    assert.equal(money(snap.treasuries.trust - before.treasuries.trust), 0, `${label}: treasury_trust unchanged`);
    assert.equal(money(snap.treasuries.operating_expenses - before.treasuries.operating_expenses), 0, `${label}: treasury_operating_expenses unchanged`);
    assert.equal(money(snap.operating - before.operating), 0, `${label}: operating wallet unchanged`);

    // Bystander strictly untouched
    assert.equal(money(snap.bystander.referral - before.bystander.referral), 0, `${label}: bystander referral unchanged`);
    assert.equal(money(snap.bystander.cashback - before.bystander.cashback), 0, `${label}: bystander cashback unchanged`);
    assert.equal(money(snap.bystander.account - before.bystander.account), 0, `${label}: bystander account unchanged`);
    assert.equal(snap.bystander.txCount - before.bystander.txCount, 0, `${label}: bystander gets 0 new txs`);
  }
});

// ===========================================================================
// 2. Referral Balance Used on Invoice (separate from earning)
// ===========================================================================
test('3.03-2: استخدام رصيد الإحالة في فاتورة (referralBalanceUsed) بشكل منفصل عن المنح ومنع التكرار', async () => {
  const { db, rehydrate } = await loadFresh({
    tickets: [
      {
        id: 'tkt_ref_use_1',
        ticketNumber: 'TKT-303-USE-1',
        customerId: 'cust_solo_303',
        customerName: 'عميل مستخدم للإحالة فقط 303',
        customerPhone: '+201030300004',
        status: 'pending',
        requiredAmount: 100,
        receivedAmount: 85,
        cashbackUsed: 0,
        referralBalanceUsed: 15,
        accountBalanceUsed: 0,
        createdAt: '2026-12-18T11:00:00.000Z',
        items: [{ productId: 'p2', productName: 'باقة شحن', quantity: 1, price: 100, cost: 80 }],
      },
    ],
  });

  const before = snapshot(db);
  const res1 = db.completeTopUpTicket('tkt_ref_use_1', ADMIN_USER.fullName, true);
  assert.equal(res1.success, true, `Expected completion success, got: ${res1.message}`);
  const after = snapshot(db);

  // Duplicate completion must not deduct twice
  const resDup = db.completeTopUpTicket('tkt_ref_use_1', ADMIN_USER.fullName, true);
  assert.equal(resDup.success, false, 'Duplicate completion must be rejected');

  await rehydrate();
  const afterHydrate = snapshot(db);

  for (const [label, snap] of [['before-hydrate', after], ['after-hydrate', afterHydrate]] as const) {
    assert.equal(money(snap.solo.referral - before.solo.referral), -15, `${label}: solo referralWalletBalance -15.00`);
    assert.equal(snap.solo.txCount - before.solo.txCount, 1, `${label}: exactly 1 redeemed tx for solo`);
    assert.equal(money(snap.referrer.referral - before.referrer.referral), 0, `${label}: referrer untouched`);
    assert.equal(money(snap.bystander.referral - before.bystander.referral), 0, `${label}: bystander untouched`);
    assert.equal(snap.bystander.txCount - before.bystander.txCount, 0, `${label}: bystander 0 new txs`);
  }
});

// ===========================================================================
// 3. Withdrawal of 30.00 EGP + Duplicate Guard + Reversal + Duplicate Reversal Guard
// ===========================================================================
test('3.03-3: سحب 30.00 جنيه من الإحالات وعكسه مع ثبات بقية الخزن والمستفيد الآخر وإعادة القراءة', async () => {
  const { db, rehydrate } = await loadFresh({
    referrerRef: 50,
    buyerRef: 15,
    bystanderRef: 75,
    treasuryReferrals: 190, // 50 + 15 + 75 + 50 (solo)
  });

  const before = snapshot(db);

  const wd = {
    id: 'WD-303-REF-30',
    partyType: 'customer' as const,
    partyId: 'cust_referrer_303',
    partyCode: 'CUST-REF-303',
    partyName: 'المستفيد المشارك 303',
    partyPhone: '+201030300001',
    items: [
      { id: 'wdi_303_1', walletType: 'referral' as const, walletName: 'محفظة الإحالات', amount: 30 },
    ],
    totalAmount: 30,
    paymentMethod: 'cash',
    recordedBy: ADMIN_USER.fullName,
    notes: 'اختبار سحب 30 جنيه إحالات 3.03',
    status: 'completed' as const,
    createdAt: '2026-12-18T12:00:00.000Z',
  };

  // --- Execute withdrawal ---
  const wdRes = db.recordBalanceWithdrawal(wd, ADMIN_USER);
  assert.equal(wdRes.success, true, `Withdrawal failed: ${wdRes.message}`);
  const afterWd = snapshot(db);

  // --- Duplicate withdrawal must be rejected ---
  const wdDupRes = db.recordBalanceWithdrawal(structuredClone(wd), ADMIN_USER);
  assert.equal(wdDupRes.success, false, 'Duplicate withdrawal id must be rejected');

  await rehydrate();
  const afterWdHydrate = snapshot(db);

  for (const [label, snap] of [['wd-before-hydrate', afterWd], ['wd-after-hydrate', afterWdHydrate]] as const) {
    assert.equal(money(snap.treasuries.referrals - before.treasuries.referrals), -30, `${label}: treasury_referrals -30.00`);
    assert.equal(money(snap.referrer.referral - before.referrer.referral), -30, `${label}: referrer referralWalletBalance -30.00`);
    assert.equal(money(snap.ledgerReferrals - before.ledgerReferrals), -30, `${label}: w_referrals -30.00`);
    assert.equal(money(snap.totalCash - before.totalCash), -30, `${label}: totalCash -30.00`);

    // All other treasuries/vault/wallets strictly 0.00
    assert.equal(money(snap.vault - before.vault), 0, `${label}: main vault 0.00`);
    assert.equal(money(snap.operating - before.operating), 0, `${label}: operating wallet 0.00`);
    assert.equal(money(snap.treasuries.profits - before.treasuries.profits), 0, `${label}: treasury_profits 0.00`);
    assert.equal(money(snap.treasuries.cashback - before.treasuries.cashback), 0, `${label}: treasury_cashback 0.00`);
    assert.equal(money(snap.treasuries.trust - before.treasuries.trust), 0, `${label}: treasury_trust 0.00`);
    assert.equal(money(snap.treasuries.operating_expenses - before.treasuries.operating_expenses), 0, `${label}: treasury_operating_expenses 0.00`);

    // Other balances of referrer & bystander strictly 0.00
    assert.equal(money(snap.referrer.cashback - before.referrer.cashback), 0, `${label}: referrer cashback 0.00`);
    assert.equal(money(snap.referrer.account - before.referrer.account), 0, `${label}: referrer account 0.00`);
    assert.equal(money(snap.bystander.referral - before.bystander.referral), 0, `${label}: bystander referral 0.00`);
    assert.equal(money(snap.bystander.cashback - before.bystander.cashback), 0, `${label}: bystander cashback 0.00`);
    assert.equal(money(snap.bystander.account - before.bystander.account), 0, `${label}: bystander account 0.00`);
    assert.equal(snap.bystander.txCount - before.bystander.txCount, 0, `${label}: bystander 0 new txs`);
  }

  // --- Reverse withdrawal ---
  const revRes = db.cancelBalanceWithdrawal(wd.id, 'اختبار عكس سحب الإحالات 3.03', false, ADMIN_USER);
  assert.equal(revRes.success, true, `Reversal failed: ${revRes.message}`);
  const afterRev = snapshot(db);

  // --- Duplicate reversal must be rejected ---
  const revDupRes = db.cancelBalanceWithdrawal(wd.id, 'تكرار عكس سحب الإحالات', false, ADMIN_USER);
  assert.equal(revDupRes.success, false, 'Duplicate reversal must be rejected');

  await rehydrate();
  const afterRevHydrate = snapshot(db);

  for (const [label, snap] of [['rev-before-hydrate', afterRev], ['rev-after-hydrate', afterRevHydrate]] as const) {
    assert.equal(money(snap.treasuries.referrals - afterWdHydrate.treasuries.referrals), 30, `${label}: treasury_referrals +30.00 from withdrawal`);
    assert.equal(money(snap.referrer.referral - afterWdHydrate.referrer.referral), 30, `${label}: referrer referralWalletBalance +30.00 from withdrawal`);
    assert.equal(money(snap.ledgerReferrals - afterWdHydrate.ledgerReferrals), 30, `${label}: w_referrals +30.00 from withdrawal`);
    assert.equal(money(snap.totalCash - afterWdHydrate.totalCash), 30, `${label}: totalCash +30.00 from withdrawal`);

    // Net delta vs initial state = 0.00 everywhere
    assert.equal(money(snap.treasuries.referrals - before.treasuries.referrals), 0, `${label}: net treasury_referrals 0.00`);
    assert.equal(money(snap.referrer.referral - before.referrer.referral), 0, `${label}: net referrer referral 0.00`);
    assert.equal(money(snap.totalCash - before.totalCash), 0, `${label}: net totalCash 0.00`);
    assert.equal(money(snap.vault - before.vault), 0, `${label}: net vault 0.00`);
    assert.equal(money(snap.operating - before.operating), 0, `${label}: net operating 0.00`);
    assert.equal(money(snap.treasuries.profits - before.treasuries.profits), 0, `${label}: net profits 0.00`);
    assert.equal(money(snap.treasuries.cashback - before.treasuries.cashback), 0, `${label}: net cashback 0.00`);
    assert.equal(money(snap.treasuries.trust - before.treasuries.trust), 0, `${label}: net trust 0.00`);
    assert.equal(money(snap.treasuries.operating_expenses - before.treasuries.operating_expenses), 0, `${label}: net operating_expenses 0.00`);
    assert.equal(money(snap.bystander.referral - before.bystander.referral), 0, `${label}: bystander referral 0.00`);
    assert.equal(snap.bystander.txCount - before.bystander.txCount, 0, `${label}: bystander 0 new txs`);
  }
});

// ===========================================================================
// 4. Rejection Cases (no partial mutation, no new ledger rows)
// ===========================================================================
test('3.03-4: حالات الرفض (تجاوز الرصيد، عجز خزنة الإحالات، هوية خاطئة، صلاحية كاشير)', async () => {
  // 4a) Overdraft, mismatched phone, non-admin
  const { db } = await loadFresh({ referrerRef: 50, treasuryReferrals: 190 });
  const before = snapshot(db);

  const baseWd = {
    id: 'WD-303-REJ',
    partyType: 'customer' as const,
    partyId: 'cust_referrer_303',
    partyCode: 'CUST-REF-303',
    partyName: 'المستفيد المشارك 303',
    partyPhone: '+201030300001',
    items: [{ id: 'wdi_r', walletType: 'referral' as const, walletName: 'محفظة الإحالات', amount: 30 }],
    totalAmount: 30,
    paymentMethod: 'cash',
    recordedBy: ADMIN_USER.fullName,
    status: 'completed' as const,
    createdAt: '2026-12-18T12:30:00.000Z',
  };

  const rOverdraft = db.recordBalanceWithdrawal(
    { ...structuredClone(baseWd), id: 'WD-303-REJ-OVER', items: [{ id: 'wdi_o', walletType: 'referral', walletName: 'محفظة الإحالات', amount: 60 }], totalAmount: 60 },
    ADMIN_USER
  );
  assert.equal(rOverdraft.success, false, 'Overdraft > available referral balance must fail');

  const rBadPhone = db.recordBalanceWithdrawal(
    { ...structuredClone(baseWd), id: 'WD-303-REJ-PHONE', partyPhone: '+201099999999' },
    ADMIN_USER
  );
  assert.equal(rBadPhone.success, false, 'Mismatched customer phone must fail');

  const rCashier = db.recordBalanceWithdrawal(
    { ...structuredClone(baseWd), id: 'WD-303-REJ-ROLE' },
    CASHIER_USER
  );
  assert.equal(rCashier.success, false, 'Non-admin role must fail');

  const after = snapshot(db);
  assert.deepEqual(after, before, 'No balance or ledger row may change after rejected withdrawals');

  // 4b) Insufficient treasury_referrals funding
  const { db: dbLowTreasury } = await loadFresh({ referrerRef: 50, treasuryReferrals: 20 });
  const beforeLow = snapshot(dbLowTreasury);

  const rLowTreasury = dbLowTreasury.recordBalanceWithdrawal(
    { ...structuredClone(baseWd), id: 'WD-303-REJ-TREASURY' },
    ADMIN_USER
  );
  assert.equal(rLowTreasury.success, false, 'Withdrawal exceeding treasury_referrals available cash must fail');

  const afterLow = snapshot(dbLowTreasury);
  assert.deepEqual(afterLow, beforeLow, 'No balance or ledger row may change when treasury_referrals is underfunded');
});

// ===========================================================================
// 5. Cairo Timezone Period Isolation in getFinanceMetrics
// ===========================================================================
test('3.03-5: عزل عمولات الإحالة خارج الفترة بتوقيت القاهرة في getFinanceMetrics', async () => {
  // Africa/Cairo is UTC+2 in December 2026:
  //   2026-12-17T21:59:59.000Z => 2026-12-17 23:59:59 Cairo (OUTSIDE 2026-12-18)
  //   2026-12-18T12:00:00.000Z => 2026-12-18 14:00:00 Cairo (INSIDE  2026-12-18)
  //   2026-12-18T22:00:01.000Z => 2026-12-19 00:00:01 Cairo (OUTSIDE 2026-12-18)
  const { db, rehydrate } = await loadFresh({
    extraUnifiedTxs: [
      {
        id: 'u_ref_before_midnight',
        customerId: 'cust_referrer_303',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة قبل منتصف ليل القاهرة',
        amount: 45,
        balanceAfter: 95,
        createdAt: '2026-12-17T21:59:59.000Z',
      },
      {
        id: 'u_ref_inside_day',
        customerId: 'cust_referrer_303',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة داخل يوم 18 ديسمبر القاهرة',
        amount: 20,
        balanceAfter: 115,
        createdAt: '2026-12-18T12:00:00.000Z',
      },
      {
        id: 'u_ref_after_midnight',
        customerId: 'cust_referrer_303',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة بعد منتصف ليل القاهرة',
        amount: 35,
        balanceAfter: 150,
        createdAt: '2026-12-18T22:00:01.000Z',
      },
    ],
  });

  const filter = {
    datePreset: 'custom' as const,
    customStartDate: '2026-12-18',
    customEndDate: '2026-12-18',
    department: 'customers' as const,
  };

  const metricsBefore = db.getFinanceMetrics(filter);
  await rehydrate();
  const metricsAfter = db.getFinanceMetrics(filter);

  assert.equal(
    money(metricsBefore.totalReferralCommissionPaid),
    20,
    `Expected only 20.00 inside 2026-12-18 Cairo (before hydrate), got ${metricsBefore.totalReferralCommissionPaid}`
  );
  assert.equal(
    money(metricsAfter.totalReferralCommissionPaid),
    20,
    `Expected only 20.00 inside 2026-12-18 Cairo (after hydrate), got ${metricsAfter.totalReferralCommissionPaid}`
  );
});
