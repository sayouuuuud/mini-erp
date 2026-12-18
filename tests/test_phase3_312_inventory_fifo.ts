// Phase 3 — Task 3.12 Independent Isolation & Audit Test: "المخزون وتكلفة البيع"
// Tests JKRWalletEngine FIFO lot consumption (2 lots with different costs),
// multi-item sale, failure of one item (atomic rollback check), idempotency
// on replay, and untouched control wallet isolation before & after rehydrate.
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_312_inventory_fifo.ts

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

let bundleDir = '';
let bundleOutfile = '';

async function ensureBundle() {
  if (bundleOutfile && fs.existsSync(bundleOutfile)) return bundleOutfile;
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-312-'));
  bundleOutfile = path.join(bundleDir, 'db_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
        export { JKRWalletEngine } from './src/services/financial/jkrWalletEngine';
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
        name: 'mock-supabase-312',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p312Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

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
        const dq: any = { eq() { return dq; }, in() { return dq; }, then(r: any) { return Promise.resolve({ data: null, error: null }).then(r); } };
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
        if (c.after === null) { if (idx >= 0) cur.splice(idx, 1); }
        else if (idx >= 0) cur[idx] = { id: c.id, data: structuredClone(c.after) };
        else cur.push({ id: c.id, data: structuredClone(c.after) });
        tables.set(c.table, cur);
      }
      return { data: { committedAt: '2026-12-18T12:00:00.000Z' }, error: null };
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_312' } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => {},
    },
    __tables: tables,
    __kv: kv,
  };
}

function makeWallet(id: string, name: string, balance: number, status = 'ACTIVE', safetyLimit = 0) {
  return {
    id,
    name,
    type: 'SUB',
    category: 'topup',
    currency: 'EGP',
    balance,
    pointsBalance: balance,
    isActive: status === 'ACTIVE',
    status,
    safetyLimit,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

function makeLot(id: string, walletId: string, qty: number, unitCostEGP: number, createdAt: string) {
  return {
    id,
    lotNumber: id.toUpperCase(),
    walletId,
    initialQuantity: qty,
    remainingQuantity: qty,
    unitCostEGP,
    unitCostUSD: unitCostEGP / 50,
    exchangeRateUsed: 50,
    totalCostEGP: qty * unitCostEGP,
    createdAt,
  };
}

async function loadFresh(opts: {
  wallets: any[];
  lots: any[];
  tickets?: any[];
  customers?: any[];
  referrals?: any[];
  storeWallets?: any[];
  storeWalletTxs?: any[];
  unifiedTxs?: any[];
} ) {
  const outfile = await ensureBundle();
  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', (opts.customers || []).map((c) => ({ id: c.id, data: c }))],
    ['dealers', []],
    ['tickets', (opts.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', (opts.storeWallets || []).map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', (opts.storeWalletTxs || []).map((tx) => ({ id: tx.id, data: tx }))],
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
    ['expenses', []],
  ]);
  const kv = new Map<string, any>([
    ['jkr_wallets_v2', opts.wallets],
    ['jkr_wallet_lots_v2', opts.lots],
    ['jkr_wallet_consumptions_v2', []],
    ['jkr_wallet_transactions_v2', []],
    ['nzm_jkr_cashback', opts.unifiedTxs || []],
    ['nzm_jkr_referrals', opts.referrals || []],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_customer_transactions', []],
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
  ]);
  const transport = createTransport({ tables, kv });
  (globalThis as any).__p312Transport = transport;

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
    type: string; detail: any;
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
  const { db, supabaseStorage, initialSettings, JKRWalletEngine } = mod;
  transport.__kv.set('nzm_jkr_settings', { ...initialSettings, vaultInitialBalance: 1000, currency: 'EGP' });
  await supabaseStorage.resetAndHydrate();
  const rehydrate = async () => {
    await supabaseStorage.flush();
    await supabaseStorage.resetAndHydrate();
  };
  return { db, rehydrate, JKRWalletEngine };
}

test('3.12-1: منتج من دفعتين مختلفتي التكلفة وفق FIFO (10@2.00 + 10@3.50، سحب 14 -> تكلفة 34.00)', async () => {
  const wallets = [
    makeWallet('jw_a', 'محفظة أ 312', 20, 'ACTIVE', 0),
    makeWallet('jw_ctrl', 'محفظة ضابطة 312', 50, 'ACTIVE', 0),
  ];
  const lots = [
    makeLot('lot_a_1', 'jw_a', 10, 2.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_a_2', 'jw_a', 10, 3.50, '2026-12-02T08:00:00.000Z'),
    makeLot('lot_ctrl', 'jw_ctrl', 50, 4.00, '2026-12-01T08:00:00.000Z'),
  ];
  const { JKRWalletEngine, rehydrate } = await loadFresh({ wallets, lots });

  const res = JKRWalletEngine.consumeSubWalletPoints('TKT-312-FIFO', 'jw_a', 14, { name: 'أدمن' }, { ticketNumber: 'TKT-312-FIFO' });
  assert.equal(money(res.totalCostEGP), 34.00, 'FIFO cost must be 10*2.00 + 4*3.50 = 34.00');
  assert.equal(res.consumedLots.length, 2, 'must consume across both lots');
  assert.equal(res.consumedLots[0].lotId, 'lot_a_1');
  assert.equal(res.consumedLots[0].pointsConsumed, 10);
  assert.equal(res.consumedLots[1].lotId, 'lot_a_2');
  assert.equal(res.consumedLots[1].pointsConsumed, 4);

  await rehydrate();
  const wA = JKRWalletEngine.getWalletById('jw_a');
  const wCtrl = JKRWalletEngine.getWalletById('jw_ctrl');
  const lotsA = JKRWalletEngine.getLotsByWallet('jw_a');
  assert.equal(money(wA?.pointsBalance ?? -1), 6, 'wallet A remaining 6 pts after rehydrate');
  assert.equal(lotsA.find((l: any) => l.id === 'lot_a_1')?.remainingQuantity, 0);
  assert.equal(lotsA.find((l: any) => l.id === 'lot_a_2')?.remainingQuantity, 6);
  assert.equal(money(wCtrl?.pointsBalance ?? -1), 50, 'control wallet strictly untouched');
});

test('3.12-2: بيع متعدد البنود يخصم من محفظتين ويطابق إجمالي التكلفة والدفعات، وتكرار الإتمام مرفوض', async () => {
  const wallets = [
    makeWallet('jw_1', 'محفظة 1', 10, 'ACTIVE', 0),
    makeWallet('jw_2', 'محفظة 2', 10, 'ACTIVE', 0),
    makeWallet('jw_ctrl', 'محفظة ضابطة', 30, 'ACTIVE', 0),
  ];
  const lots = [
    makeLot('lot_1', 'jw_1', 10, 5.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_2', 'jw_2', 10, 7.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_ctrl', 'jw_ctrl', 30, 9.00, '2026-12-01T08:00:00.000Z'),
  ];
  const ticket = {
    id: 'tkt_312_multi',
    ticketNumber: 'TKT-312-MULTI',
    customerName: 'عميل 312',
    customerPhone: '+201031200001',
    status: 'new',
    requiredAmount: 100,
    receivedAmount: 100,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    createdAt: '2026-12-18T10:00:00.000Z',
    items: [
      { productId: 'p1', productName: 'بند 1', quantity: 1, price: 40, walletTypeId: 'jw_1', pointsCostPerUnit: 3 },
      { productId: 'p2', productName: 'بند 2', quantity: 1, price: 60, walletTypeId: 'jw_2', pointsCostPerUnit: 4 },
    ],
  };

  const { db, JKRWalletEngine, rehydrate } = await loadFresh({ wallets, lots, tickets: [ticket] });
  const r1 = db.completeTopUpTicket('tkt_312_multi', 'أدمن', true);
  assert.equal(r1.success, true, `Multi-item completion must succeed, got: ${r1.message}`);

  // Replay MUST be rejected without double-consuming stock
  const rDup = db.completeTopUpTicket('tkt_312_multi', 'أدمن', true);
  assert.equal(rDup.success, false, 'Duplicate completion must be rejected');

  await rehydrate();
  assert.equal(money(JKRWalletEngine.getWalletById('jw_1')?.pointsBalance ?? -1), 7, 'wallet 1: 10 - 3 = 7');
  assert.equal(money(JKRWalletEngine.getWalletById('jw_2')?.pointsBalance ?? -1), 6, 'wallet 2: 10 - 4 = 6');
  assert.equal(money(JKRWalletEngine.getWalletById('jw_ctrl')?.pointsBalance ?? -1), 30, 'control wallet untouched');

  const tktAfter = db.getTicketById('tkt_312_multi');
  // Expected cost: 3*5.00 + 4*7.00 = 15 + 28 = 43.00
  assert.equal(money(tktAfter?.totalCostAmount ?? 0), 43.00, 'total FIFO cost must be 43.00');
  assert.equal(money(tktAfter?.netProfit ?? 0), 57.00, 'netProfit must be 100 - 43 = 57.00');
});

test('3.12-3: فشل خصم بند واحد داخل بيع متعدد البنود يجب ألا يترك مخزونًا مخصومًا جزئيًا (rollback)', async () => {
  const wallets = [
    makeWallet('jw_ok', 'محفظة متوفرة', 10, 'ACTIVE', 0),
    makeWallet('jw_low', 'محفظة عاجزة', 2, 'ACTIVE', 0), // only 2 pts, needs 5!
    makeWallet('jw_ctrl', 'محفظة ضابطة', 30, 'ACTIVE', 0),
  ];
  const lots = [
    makeLot('lot_ok', 'jw_ok', 10, 5.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_low', 'jw_low', 2, 7.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_ctrl', 'jw_ctrl', 30, 9.00, '2026-12-01T08:00:00.000Z'),
  ];
  const ticket = {
    id: 'tkt_312_fail',
    ticketNumber: 'TKT-312-FAIL',
    customerName: 'عميل فشل 312',
    customerPhone: '+201031200002',
    status: 'new',
    requiredAmount: 100,
    receivedAmount: 100,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    referralCommissionEarned: 0,
    createdAt: '2026-12-18T11:00:00.000Z',
    items: [
      { productId: 'p1', productName: 'بند سليم', quantity: 1, price: 40, walletTypeId: 'jw_ok', pointsCostPerUnit: 3 },
      { productId: 'p2', productName: 'بند عاجز', quantity: 1, price: 60, walletTypeId: 'jw_low', pointsCostPerUnit: 5 },
    ],
  };

  const { db, JKRWalletEngine, rehydrate } = await loadFresh({ wallets, lots, tickets: [ticket] });
  const r = db.completeTopUpTicket('tkt_312_fail', 'أدمن', true);
  assert.equal(r.success, false, 'Completion must fail when second item lacks inventory');

  await rehydrate();
  assert.equal(money(JKRWalletEngine.getWalletById('jw_ok')?.pointsBalance ?? -1), 10, 'Item 1 wallet MUST NOT be partially deducted on failure!');
  assert.equal(money(JKRWalletEngine.getWalletById('jw_low')?.pointsBalance ?? -1), 2, 'Item 2 wallet unchanged');
  assert.equal(money(JKRWalletEngine.getWalletById('jw_ctrl')?.pointsBalance ?? -1), 30, 'control wallet unchanged');
  assert.equal(db.getTicketById('tkt_312_fail')?.status, 'new', 'ticket status must remain new on failure');
});

test('3.12-4: فشل خصم المخزون في completeTopUpTicket يتراجع عن خصم الرصيد الدائن والكاش باك وعمولة الإحالة بالكامل', async () => {
  const buyer = {
    id: 'cust_buyer_312',
    code: 'C-312-B',
    name: 'مشتري 312',
    phone: '+201031200011',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 5,
    cashbackBalance: 20,
    totalCashbackEarned: 20,
    referralWalletBalance: 0,
    totalReferralCommissionEarned: 0,
    accountBalance: 60,
    balance: 60,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-312-B',
    referredByCode: 'REF-312-R',
    referralLinkedAt: '2026-12-10T00:00:00.000Z',
    isArchived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const referrer = {
    id: 'cust_ref_312',
    code: 'C-312-R',
    name: 'مُحيل 312',
    phone: '+201031200012',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 0,
    totalCashbackEarned: 0,
    referralWalletBalance: 15,
    totalReferralCommissionEarned: 15,
    accountBalance: 0,
    balance: 0,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-312-R',
    isArchived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const referrals = [
    {
      id: 'ref_link_312',
      referrerCustomerId: referrer.id,
      referredCustomerId: buyer.id,
      referredCustomerPhone: buyer.phone,
      totalCommissionFromReferral: 0,
      totalSpentByReferred: 0,
      ticketsCountByReferred: 0,
      hasMadeFirstOrder: false,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  ];
  const unifiedTxs = [
    { id: 'u_open_b_cb', customerId: buyer.id, walletType: 'cashback', type: 'earned', amount: 20, balanceAfter: 20, operationName: 'افتتاحي', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'u_open_r_ref', customerId: referrer.id, walletType: 'referral', type: 'commission', amount: 15, balanceAfter: 15, operationName: 'افتتاحي', createdAt: '2026-12-01T00:00:00.000Z' },
  ];
  const treasuries = TREASURIES.map((def) => ({
    ...treasuryWallet(def.kind),
    balance: 200,
    totalReceived: 200,
    totalSent: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    name: def.name,
  }));
  const wallets = [
    makeWallet('jw_ok', 'محفظة متوفرة', 10, 'ACTIVE', 0),
    makeWallet('jw_low', 'محفظة عاجزة', 2, 'ACTIVE', 0), // needs 5 -> fails!
  ];
  const lots = [
    makeLot('lot_ok', 'jw_ok', 10, 5.00, '2026-12-01T08:00:00.000Z'),
    makeLot('lot_low', 'jw_low', 2, 7.00, '2026-12-01T08:00:00.000Z'),
  ];
  const ticket = {
    id: 'tkt_312_fail_full',
    ticketNumber: 'TKT-312-FAIL-FULL',
    customerId: buyer.id,
    customerName: buyer.name,
    customerPhone: buyer.phone,
    status: 'new',
    requiredAmount: 100,
    totalProductsAmount: 100,
    receivedAmount: 60,
    accountBalanceUsed: 30,
    creditDeducted: false,
    cashbackUsed: 10,
    cashbackEarned: 5,
    referralPercent: 10,
    referralCommissionEarned: 10,
    fixedCostAmount: 0,
    createdAt: '2026-12-18T12:00:00.000Z',
    items: [
      { productId: 'p1', productName: 'بند سليم', quantity: 1, price: 40, walletTypeId: 'jw_ok', pointsCostPerUnit: 3 },
      { productId: 'p2', productName: 'بند عاجز', quantity: 1, price: 60, walletTypeId: 'jw_low', pointsCostPerUnit: 5 },
    ],
  };

  const { db, JKRWalletEngine, rehydrate } = await loadFresh({
    wallets,
    lots,
    tickets: [ticket],
    customers: [buyer, referrer],
    referrals,
    storeWallets: treasuries,
    unifiedTxs,
  });

  const beforeSwTxCount = db.getStoreWalletTransactions().length;
  const beforeUnifiedCount = db.getUnifiedWalletTransactions().length;
  const beforeCustTxCount = db.getCustomerTransactions().length;
  const beforeAuditCount = db.getAuditLogs().length;

  const r = db.completeTopUpTicket('tkt_312_fail_full', 'أدمن', true);
  assert.equal(r.success, false, 'Must fail when second item lacks inventory');

  const checkAllUnchanged = (label: string) => {
    const b = db.getCustomerById(buyer.id);
    const ref = db.getCustomerById(referrer.id);
    const t = db.getTicketById('tkt_312_fail_full');
    const refRec = db.getReferrals().find((x: any) => x.id === 'ref_link_312');

    assert.equal(money(b?.accountBalance ?? -1), 60, `${label}: buyer accountBalance rolled back to 60`);
    assert.equal(money(b?.cashbackBalance ?? -1), 20, `${label}: buyer cashbackBalance rolled back to 20`);
    assert.equal(money(ref?.referralWalletBalance ?? -1), 15, `${label}: referrer referralWalletBalance rolled back to 15`);
    assert.equal(money(ref?.totalReferralCommissionEarned ?? -1), 15, `${label}: referrer totalReferralCommissionEarned rolled back to 15`);
    assert.equal(refRec?.ticketsCountByReferred ?? -1, 0, `${label}: referral record ticketsCountByReferred rolled back to 0`);
    assert.equal(money(refRec?.totalCommissionFromReferral ?? -1), 0, `${label}: referral record commission rolled back to 0`);
    assert.equal(db.getUnifiedWalletTransactions().length, beforeUnifiedCount, `${label}: unified wallet txs count unchanged`);
    assert.equal(db.getStoreWalletTransactions().length, beforeSwTxCount, `${label}: store wallet txs count unchanged`);
    assert.equal(db.getCustomerTransactions().length, beforeCustTxCount, `${label}: customer txs count unchanged`);
    assert.equal(db.getAuditLogs().length, beforeAuditCount, `${label}: audit logs count unchanged`);
    assert.equal(money(JKRWalletEngine.getWalletById('jw_ok')?.pointsBalance ?? -1), 10, `${label}: jw_ok rolled back to 10`);
    assert.equal(money(JKRWalletEngine.getWalletById('jw_low')?.pointsBalance ?? -1), 2, `${label}: jw_low unchanged at 2`);
    assert.equal(t?.status, 'new', `${label}: ticket status remains new`);
    assert.equal(Boolean(t?.stockDeducted), false, `${label}: ticket stockDeducted false`);
    assert.equal(Boolean(t?.creditDeducted), false, `${label}: ticket creditDeducted false`);
  };

  checkAllUnchanged('before-rehydrate');
  await rehydrate();
  checkAllUnchanged('after-rehydrate');
});
