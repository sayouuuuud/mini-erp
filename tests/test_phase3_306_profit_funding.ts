// Phase 3 — Task 3.06 Independent Isolation & Audit Test: "الأرباح وتمويل التحويل"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter + remainingTicketProfits
// against an isolated in-memory Supabase transport.
// Tests:
//   1) Transfer 172.47 EGP from treasury_profits to main vault (before & after resetAndHydrate)
//      - Main vault +172.47, treasury_profits -172.47, w_profits -172.47
//      - Total cash unchanged (0.00), historical realized profit unchanged (0.00)
//      - All other treasuries & bystander customer unchanged (0.00, 0 new entries)
//   2) Attempt to fund the same 172.47 EGP a second time from the same tickets
//      (same reference AND new reference when remaining ticket profit is exhausted)
//   3) Two tickets sharing the exact same display ticketNumber with different internal IDs
//      — funding allocates independently by internal ticket.id without colliding
//   4) Rejection cases: zero/negative amount, overdraft, cashier role, ledger deficit
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_306_profit_funding.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import { TREASURIES, treasuryWallet } from '../src/services/shiftDistribution';
import { remainingTicketProfits } from '../src/services/profitFunding';

const ROOT = path.resolve(process.cwd());
const cjsRequire = createRequire(import.meta.url);
const money = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

const ADMIN_USER = { id: 'usr_admin_306', name: 'أدمن 306', fullName: 'أدمن 306', role: 'admin' };
const CASHIER_USER = { id: 'usr_cashier_306', name: 'كاشير 306', fullName: 'كاشير 306', role: 'cashier' };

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
      getSession: async () => ({ data: { session: { access_token: 'tok_306' } }, error: null }),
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-306-'));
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
        name: 'mock-supabase-306',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p306Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

function makeTicket(id: string, ticketNumber: string, netProfit: number, createdAt: string) {
  return {
    id,
    ticketNumber,
    customerId: 'cust_bystander_306',
    customerName: 'عميل ضابط 306',
    customerPhone: '+201030600001',
    status: 'completed',
    requiredAmount: 100 + netProfit,
    receivedAmount: 100 + netProfit,
    totalCostAmount: 100,
    actualCostEGP: 100,
    fixedCostAmount: 0,
    cashbackEarned: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    referralCommissionEarned: 0,
    netProfit,
    totalProfitMargin: netProfit,
    shiftSettlementId: 'shf_open_306',
    createdAt,
    completedAt: createdAt,
    updatedAt: createdAt,
    items: [{ productId: 'p1', productName: 'باقة', quantity: 1, price: 100 + netProfit, cost: 100 }],
  };
}

function makeSeed(opts: {
  treasuryProfits?: number;
  tickets?: any[];
  extraStoreWalletTxs?: any[];
} = {}) {
  const tickets = opts.tickets ?? [
    makeTicket('tkt_p306_1', 'TKT-306-001', 100.00, '2026-12-18T08:00:00.000Z'),
    makeTicket('tkt_p306_2', 'TKT-306-002', 72.47, '2026-12-18T09:00:00.000Z'),
  ];
  const ticketProfitSum = money(tickets.reduce((s, t) => s + money(t.netProfit || 0), 0));
  const treasuryProfits = opts.treasuryProfits ?? ticketProfitSum;

  const cust = {
    id: 'cust_bystander_306',
    code: 'CUST-306-B',
    name: 'عميل ضابط 306',
    phone: '+201030600001',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 25,
    totalCashbackEarned: 25,
    referralWalletBalance: 40,
    totalReferralCommissionEarned: 40,
    accountBalance: 80,
    balance: 80,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-306-B',
    isArchived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const treasuryBalances: Record<string, number> = {
    profits: treasuryProfits,
    cashback: 100,
    referrals: 90,
    trust: 120,
    operating_expenses: 50,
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

  const recvWallet = {
    id: 'w_recv_306',
    name: 'خط استقبال 306',
    type: 'operating',
    provider: 'vodafone_cash',
    currency: 'EGP',
    balance: 50,
    totalReceived: 50,
    totalSent: 0,
    status: 'active',
    numbers: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const swTxs = [
    ...(opts.extraStoreWalletTxs || []),
    ...treasuries.map((t) => ({
      id: `stx_open_${t.id}`,
      walletId: t.id,
      walletName: t.name,
      type: 'deposit',
      amount: t.balance,
      currency: 'EGP',
      balanceBefore: 0,
      balanceAfter: t.balance,
      description: 'رصيد افتتاحي',
      sourceType: 'manual_adjustment',
      referenceNumber: `OPEN-${t.id}`,
      createdAt: '2026-12-01T00:00:00.000Z',
    })),
  ];

  const unifiedTxs = [
    { id: 'u_cb', customerId: cust.id, walletType: 'cashback', type: 'earned', amount: 25, balanceAfter: 25, operationName: 'افتتاحي', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'u_ref', customerId: cust.id, walletType: 'referral', type: 'earned', amount: 40, balanceAfter: 40, operationName: 'افتتاحي', createdAt: '2026-12-01T00:00:00.000Z' },
  ];

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', [{ id: cust.id, data: cust }]],
    ['dealers', []],
    ['tickets', tickets.map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', [recvWallet, ...treasuries].map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', swTxs.map((tx) => ({ id: tx.id, data: tx }))],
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
    ['nzm_jkr_expenses', []],
  ]);

  return { tables, kv };
}

async function loadFresh(opts: Parameters<typeof makeSeed>[0] = {}) {
  const outfile = await ensureBundle();
  const seed = makeSeed(opts);
  const transport = createTransport(seed);
  (globalThis as any).__p306Transport = transport;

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
  const { db, supabaseStorage, initialSettings } = mod;
  transport.__kv.set('nzm_jkr_settings', {
    ...initialSettings,
    companyName: 'JKR Test 306',
    currency: 'EGP',
    vaultInitialBalance: 500,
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
  const operating = getW('w_recv_306');
  const treasuries = {
    profits: getW('treasury_profits'),
    cashback: getW('treasury_cashback'),
    referrals: getW('treasury_referrals'),
    trust: getW('treasury_trust'),
    operating_expenses: getW('treasury_operating_expenses'),
  };
  const totalCash = money(
    vault + operating + treasuries.profits + treasuries.cashback + treasuries.referrals + treasuries.trust + treasuries.operating_expenses
  );
  const cust = db.getCustomerById('cust_bystander_306');
  const metrics = db.getFinanceMetrics({});
  const swTxs = db.getStoreWalletTransactions();
  return {
    vault,
    operating,
    treasuries,
    wProfits: getW('w_profits'),
    totalCash,
    realizedProfit: money(metrics.netProfit ?? 0),
    cust: {
      account: money(cust?.accountBalance ?? 0),
      cashback: money(cust?.cashbackBalance ?? 0),
      referral: money(cust?.referralWalletBalance ?? 0),
    },
    swTxCount: swTxs.length,
    safeTxCount: db.getSafeTransactions().length,
  };
}

test('3.06-1: تحويل 172.47 من treasury_profits للرئيسية يحفظ إجمالي النقد والربح المحقق ويمنع تكرار التمويل', async () => {
  const { db, rehydrate } = await loadFresh();
  const before = snapshot(db);

  const res = db.transferTreasuryFunds('treasury_profits', 172.47, 'TRF-306-17247', ADMIN_USER, 'تحويل أرباح 172.47');
  assert.equal(res.success, true, `Expected transfer success, got: ${res.message}`);
  const afterLocal = snapshot(db);

  // Replay with SAME reference must fail
  const dupSameRef = db.transferTreasuryFunds('treasury_profits', 172.47, 'TRF-306-17247', ADMIN_USER, 'تكرار بنفس المرجع');
  assert.equal(dupSameRef.success, false, 'Replay with same reference must be rejected');

  // Replay with NEW reference must fail (0 remaining profit & 0 balance)
  const dupNewRef = db.transferTreasuryFunds('treasury_profits', 172.47, 'TRF-306-SECOND', ADMIN_USER, 'تكرار بمرجع جديد');
  assert.equal(dupNewRef.success, false, 'Second funding of 172.47 must be rejected');

  await rehydrate();
  const afterReload = snapshot(db);

  for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
    assert.equal(money(snap.vault - before.vault), 172.47, `${label}: main vault +172.47`);
    assert.equal(money(snap.treasuries.profits - before.treasuries.profits), -172.47, `${label}: treasury_profits -172.47`);
    assert.equal(money(snap.wProfits - before.wProfits), -172.47, `${label}: w_profits -172.47`);
    assert.equal(money(snap.totalCash - before.totalCash), 0, `${label}: totalCash unchanged`);
    assert.equal(money(snap.realizedProfit - before.realizedProfit), 0, `${label}: historical realized profit unchanged`);
    assert.equal(money(snap.operating - before.operating), 0, `${label}: operating unchanged`);
    assert.equal(money(snap.treasuries.cashback - before.treasuries.cashback), 0, `${label}: cashback unchanged`);
    assert.equal(money(snap.treasuries.referrals - before.treasuries.referrals), 0, `${label}: referrals unchanged`);
    assert.equal(money(snap.treasuries.trust - before.treasuries.trust), 0, `${label}: trust unchanged`);
    assert.equal(money(snap.treasuries.operating_expenses - before.treasuries.operating_expenses), 0, `${label}: opex unchanged`);
    assert.deepEqual(snap.cust, before.cust, `${label}: bystander customer untouched`);
  }

  // remainingTicketProfits must show 0.00 left for both funded tickets
  const profitLedger = db.getStoreWalletTransactions().filter((t: any) => t.walletId === 'w_profits');
  const paid = new Map<string, number>();
  const remaining = remainingTicketProfits(db.getTickets(), profitLedger, paid);
  assert.equal(money(paid.get('tkt_p306_1') || 0), 100.00);
  assert.equal(money(paid.get('tkt_p306_2') || 0), 72.47);
  assert.equal(money(remaining.get('tkt_p306_1') || 0), 0);
  assert.equal(money(remaining.get('tkt_p306_2') || 0), 0);
});

test('3.06-2: تذكرتان بنفس رقم العرض (COLLIDE-306) تتتبّعان تمويل الأرباح بالمعرّف الداخلي id منفصلتين', async () => {
  const { db, rehydrate } = await loadFresh({
    tickets: [
      makeTicket('tkt_col_a', 'COLLIDE-306', 100.00, '2026-12-18T08:00:00.000Z'),
      makeTicket('tkt_col_b', 'COLLIDE-306', 100.00, '2026-12-18T09:00:00.000Z'),
    ],
    treasuryProfits: 200.00,
  });

  const res = db.transferTreasuryFunds('treasury_profits', 120.00, 'TRF-306-COL', ADMIN_USER, 'تمويل جزئي لتذكرتين بنفس الرقم');
  assert.equal(res.success, true, res.message);

  await rehydrate();
  const profitLedger = db.getStoreWalletTransactions().filter((t: any) => t.walletId === 'w_profits');
  const paid = new Map<string, number>();
  const remaining = remainingTicketProfits(db.getTickets(), profitLedger, paid);

  assert.equal(money(paid.get('tkt_col_a') || 0), 100.00, 'tkt_col_a fully consumed');
  assert.equal(money(remaining.get('tkt_col_a') || 0), 0.00);
  assert.equal(money(paid.get('tkt_col_b') || 0), 20.00, 'tkt_col_b partially consumed');
  assert.equal(money(remaining.get('tkt_col_b') || 0), 80.00, 'tkt_col_b retains 80.00');
});

test('3.06-3: حالات الرفض (صلاحية كاشير، مبلغ صفري/سالب، تجاوز المتاح، عجز الدفتر، نقص تغطية التذاكر)', async () => {
  const { db, rehydrate } = await loadFresh({
    tickets: [makeTicket('tkt_only_100', 'TKT-306-100', 100.00, '2026-12-18T08:00:00.000Z')],
    treasuryProfits: 250.00, // deliberately larger than ticket profit 100
  });
  const before = snapshot(db);

  assert.equal(db.transferTreasuryFunds('treasury_profits', 50, 'R-CASHIER', CASHIER_USER).success, false);
  assert.equal(db.transferTreasuryFunds('treasury_profits', 0, 'R-ZERO', ADMIN_USER).success, false);
  assert.equal(db.transferTreasuryFunds('treasury_profits', -10, 'R-NEG', ADMIN_USER).success, false);
  assert.equal(db.transferTreasuryFunds('treasury_profits', 300, 'R-OVER', ADMIN_USER).success, false);
  // Ledger w_profits only has 100.00 (derived from ticket) while treasury_profits has 250.00 -> must reject 172.47
  assert.equal(db.transferTreasuryFunds('treasury_profits', 172.47, 'R-DEFICIT', ADMIN_USER).success, false);

  await rehydrate();
  const after = snapshot(db);
  assert.deepEqual(after, before, 'Rejected transfers must produce zero change');
});
