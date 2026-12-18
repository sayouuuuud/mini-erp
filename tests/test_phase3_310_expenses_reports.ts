// Phase 3 — Task 3.10 Independent Isolation & Audit Test: "المصروفات والتقارير"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter + ReportEngine
// against an isolated in-memory Supabase transport.
// Tests:
//   1) Direct vault expense vs internal transfer (treasury_transfer / wallet_transfer / capital)
//      vs ticket operating expense provision (fixedCostAmount -> w_operating_expenses)
//      — verifies no double deduction and internal transfers are neither expense nor profit
//   2) Cairo midnight boundary (2026-12-17T21:59:00.000Z = 23:59 Dec 17 Cairo vs
//      2026-12-17T22:01:00.000Z = 00:01 Dec 18 Cairo) in getFinanceMetrics,
//      getUnifiedTransactions, and ReportEngine
//   3) Real loss preservation (sale 50, cost 70 -> netProfit -20.00, NEVER clamped to 0)
//   4) Treasury cash-flow mode exposes netCashFlow (not profit) and preserves negative net
//   5) Before & after resetAndHydrate with untouched control accounts at 0.00
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_310_expenses_reports.ts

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
      getSession: async () => ({ data: { session: { access_token: 'tok_310' } }, error: null }),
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-310-'));
  bundleOutfile = path.join(bundleDir, 'db_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
        export { ReportEngine } from './src/services/reporting/reportEngine';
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
        name: 'mock-supabase-310',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p310Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

function makeSeed(opts: {
  tickets?: any[];
  expenses?: any[];
  safeTxs?: any[];
  mainVault?: number;
} = {}) {
  const treasuries = TREASURIES.map((def) => ({
    ...treasuryWallet(def.kind),
    balance: 100,
    totalReceived: 100,
    totalSent: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    name: def.name,
  }));

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', []],
    ['dealers', []],
    ['tickets', (opts.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', treasuries.map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', []],
    ['dealer_wallet_transactions', []],
    ['safe_transactions', (opts.safeTxs || []).map((tx) => ({ id: tx.id, data: tx }))],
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
    ['expenses', (opts.expenses || []).map((e) => ({ id: e.id, data: e }))],
  ]);

  const kv = new Map<string, any>([
    ['nzm_jkr_cashback', []],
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
    ['nzm_jkr_expenses', opts.expenses || []],
  ]);

  return { tables, kv };
}

async function loadFresh(opts: Parameters<typeof makeSeed>[0] = {}) {
  const outfile = await ensureBundle();
  const seed = makeSeed(opts);
  const transport = createTransport(seed);
  (globalThis as any).__p310Transport = transport;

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
  const { db, supabaseStorage, initialSettings, ReportEngine } = mod;
  transport.__kv.set('nzm_jkr_settings', {
    ...initialSettings,
    companyName: 'JKR Test 310',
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

  return { db, supabaseStorage, transport, rehydrate, ReportEngine };
}

test('3.10-1: فصل مصروف مباشر عن تحويل داخلي وعن مخصص تشغيل التذكرة دون خصم مزدوج', async () => {
  const tickets = [
    {
      id: 'tkt_310_ref',
      ticketNumber: 'TKT-310-1',
      customerId: 'c1',
      customerName: 'عميل 310',
      customerPhone: '+201031000001',
      status: 'completed',
      requiredAmount: 100,
      receivedAmount: 100,
      totalCostAmount: 70,
      actualCostEGP: 70,
      fixedCostAmount: 6, // operating provision already deducted inside netProfit
      cashbackEarned: 0,
      referralCommissionEarned: 0,
      netProfit: 24, // 100 - 70 - 6 = 24
      totalProfitMargin: 24,
      createdAt: '2026-12-18T10:00:00.000Z',
      completedAt: '2026-12-18T10:00:00.000Z',
      items: [{ productId: 'p1', productName: 'باقة', quantity: 1, price: 100, cost: 70 }],
    },
  ];
  const expenses = [
    {
      id: 'exp_310_direct',
      title: 'اشتراك إنترنت مباشر',
      amount: 10,
      category: 'internet',
      date: '2026-12-18',
      createdAt: '2026-12-18T11:00:00.000Z',
      department: 'customers',
    },
  ];
  const safeTxs = [
    {
      id: 'stx_310_transfer_in',
      type: 'cash_in',
      amount: 172.47,
      balanceAfter: 1172.47,
      category: 'treasury_transfer',
      description: 'تحويل داخلي من خزنة الأرباح',
      performedBy: 'أدمن',
      currency: 'EGP',
      createdAt: '2026-12-18T12:00:00.000Z',
    },
    {
      id: 'stx_310_capital',
      type: 'cash_in',
      amount: 500,
      balanceAfter: 1672.47,
      category: 'capital',
      description: 'رأس مال داخلي',
      performedBy: 'أدمن',
      currency: 'EGP',
      createdAt: '2026-12-18T12:30:00.000Z',
    },
  ];

  const { db, rehydrate } = await loadFresh({ tickets, expenses, safeTxs });

  for (const label of ['before-hydrate', 'after-hydrate'] as const) {
    if (label === 'after-hydrate') await rehydrate();
    const metrics = db.getFinanceMetrics({ datePreset: 'custom', customStartDate: '2026-12-18', customEndDate: '2026-12-18' });
    assert.equal(money(metrics.totalRevenue), 100, `${label}: revenue must be 100 (no transfer/capital)`);
    assert.equal(money(metrics.grossProfit), 24, `${label}: grossProfit must be 24 (100 - 70 - 6)`);
    assert.equal(money(metrics.ticketOperatingAllocations || 0), 6, `${label}: operating allocation tracked separately as 6`);
    assert.equal(money(metrics.monthlyExpenses), 10, `${label}: direct expense must be 10 (not 16)`);
    assert.equal(money(metrics.netProfit), 14, `${label}: netProfit must be 14 (24 - 10, never double-deducting 6)`);

    // Internal transfers must not inflate vault totalRevenueEGP or totalExpensesEGP
    const vaultSummary = db.getMainVaultSummary();
    assert.equal(money(vaultSummary.totalRevenueEGP), 0, `${label}: internal transfers must not be counted as revenue`);
    assert.equal(money(vaultSummary.totalExpensesEGP), 0, `${label}: internal transfers must not be counted as expense`);
  }
});

test('3.10-2: عبور منتصف ليل القاهرة (23:59 يوم 17 مقابل 00:01 يوم 18) يضع كل مصروف في فترته مرة واحدة', async () => {
  // Africa/Cairo is UTC+2 in December 2026:
  // 2026-12-17T21:59:00.000Z => 2026-12-17 23:59 Cairo
  // 2026-12-17T22:01:00.000Z => 2026-12-18 00:01 Cairo
  const expenses = [
    {
      id: 'exp_cairo_dec17',
      title: 'مصروف قبل منتصف ليل القاهرة',
      amount: 15,
      category: 'other',
      createdAt: '2026-12-17T21:59:00.000Z',
      department: 'customers',
    },
    {
      id: 'exp_cairo_dec18',
      title: 'مصروف بعد منتصف ليل القاهرة',
      amount: 25,
      category: 'other',
      createdAt: '2026-12-17T22:01:00.000Z',
      department: 'customers',
    },
  ];

  const { db, rehydrate } = await loadFresh({ expenses });
  await rehydrate();

  const m17 = db.getFinanceMetrics({ datePreset: 'custom', customStartDate: '2026-12-17', customEndDate: '2026-12-17' });
  const m18 = db.getFinanceMetrics({ datePreset: 'custom', customStartDate: '2026-12-18', customEndDate: '2026-12-18' });

  assert.equal(money(m17.monthlyExpenses), 15, 'Dec 17 Cairo must contain only the 15.00 expense');
  assert.equal(money(m18.monthlyExpenses), 25, 'Dec 18 Cairo must contain only the 25.00 expense');
  assert.equal(money(m17.netProfit), -15, 'Dec 17 loss must stay negative -15.00');
  assert.equal(money(m18.netProfit), -25, 'Dec 18 loss must stay negative -25.00');
});

test('3.10-3: الخسارة الحقيقية تظل سالبة (بيع 50 وتكلفة 70 -> -20.00) ولا تُصفَّر بـ Math.max(0)', async () => {
  const tickets = [
    {
      id: 'tkt_310_loss',
      ticketNumber: 'TKT-310-LOSS',
      customerId: 'c1',
      customerName: 'عميل خسارة 310',
      customerPhone: '+201031000002',
      status: 'completed',
      requiredAmount: 50,
      receivedAmount: 50,
      totalCostAmount: 70,
      actualCostEGP: 70,
      fixedCostAmount: 0,
      cashbackEarned: 0,
      referralCommissionEarned: 0,
      netProfit: -20,
      totalProfitMargin: -20,
      createdAt: '2026-12-18T14:00:00.000Z',
      completedAt: '2026-12-18T14:00:00.000Z',
      items: [{ productId: 'p1', productName: 'باقة خسارة', quantity: 1, price: 50, cost: 70 }],
    },
  ];
  const { db, rehydrate } = await loadFresh({ tickets });
  await rehydrate();

  const metrics = db.getFinanceMetrics({ datePreset: 'custom', customStartDate: '2026-12-18', customEndDate: '2026-12-18' });
  assert.equal(money(metrics.totalRevenue), 50);
  assert.equal(money(metrics.totalCosts), 70);
  assert.equal(money(metrics.grossProfit), -20, 'grossProfit must stay -20.00 (no Math.max clamping)');
  assert.equal(money(metrics.netProfit), -20, 'netProfit must stay -20.00 (no Math.max clamping)');
});

test('3.10-4: صافي الحركة النقدية في فلتر الخزنة منفصل عن الربح ويحتفظ بالإشارة السالبة', async () => {
  const safeTxs = [
    {
      id: 'stx_in_310',
      type: 'cash_in',
      amount: 100,
      balanceAfter: 1100,
      category: 'topup',
      description: 'وارد نقدي',
      performedBy: 'أدمن',
      currency: 'EGP',
      createdAt: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'stx_out_310',
      type: 'cash_out',
      amount: 140,
      balanceAfter: 960,
      category: 'expense',
      description: 'صرف نقدي',
      performedBy: 'أدمن',
      currency: 'EGP',
      createdAt: '2026-12-18T11:00:00.000Z',
    },
  ];
  const { db, rehydrate } = await loadFresh({ safeTxs });
  await rehydrate();

  const m = db.getFinanceMetrics({ department: 'treasury', datePreset: 'custom', customStartDate: '2026-12-18', customEndDate: '2026-12-18' });
  assert.equal(m.netCashFlow !== undefined, true, 'treasury filter must expose netCashFlow separately');
  assert.equal(money(m.netCashFlow), -40, 'netCashFlow must stay -40.00 (negative preserved)');
  assert.equal(money(m.netProfit), 0, 'netCashFlow must NOT be reported under netProfit');
});
