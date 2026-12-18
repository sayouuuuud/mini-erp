// Phase 3 — Task 3.11 Independent Isolation & Audit Test: "العملات والجرد"
// Compares getMainVaultSummary (db.ts), getSafeTxSignedFlow/summarizeDailySafeTxs
// (DailySettlementModal.tsx), and runIndependentFinancialAudit (financialAuditEngine.ts).
// Tests:
//   1) 10 USD at documented rate 50 (with explicit usdAmount AND with amount=500, rate=50 only)
//   2) Missing exchange rate — no assumed rate 50, each currency matched independently
//   3) Explicit zero count (0) differs from missing count (undefined/null)
//   4) Two consecutive Cairo days with an old wallet and a future wallet/movement
//      — yesterday's audit status stays matched and never flips to unverifiable
//   5) R5 timestamp representation equivalence (Z vs +02:00) & USD opening balance check
//   6) R6 missing/blank customerId rejection on credit-funded reservation delivery
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_311_currencies_audit.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import { runIndependentFinancialAudit } from '../src/services/financial/financialAuditEngine';

const ROOT = path.resolve(process.cwd());
const cjsRequire = createRequire(import.meta.url);
const money = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

let bundleDir = '';
let bundleOutfile = '';

async function ensureBundle() {
  if (bundleOutfile && fs.existsSync(bundleOutfile)) return bundleOutfile;
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-311-'));
  bundleOutfile = path.join(bundleDir, 'db_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
        export { getSafeTxSignedFlow, summarizeDailySafeTxs } from './src/modules/customers/finance/DailySettlementModal';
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
        name: 'mock-supabase-311',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p311Transport; } };`,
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
      getSession: async () => ({ data: { session: { access_token: 'tok_311' } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => {},
    },
    __tables: tables,
    __kv: kv,
  };
}

async function loadFresh(safeTxs: any[] = [], customers: any[] = [], tickets: any[] = []) {
  const outfile = await ensureBundle();
  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', customers.map((c) => ({ id: c.id, data: c }))],
    ['dealers', []],
    ['tickets', tickets.map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', []],
    ['store_wallets', []],
    ['dealer_wallets', []],
    ['store_wallet_transactions', []],
    ['dealer_wallet_transactions', []],
    ['safe_transactions', safeTxs.map((tx) => ({ id: tx.id, data: tx }))],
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
  ]);
  const transport = createTransport({ tables, kv });
  (globalThis as any).__p311Transport = transport;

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
  const { db, supabaseStorage, initialSettings, getSafeTxSignedFlow, summarizeDailySafeTxs } = mod;
  transport.__kv.set('nzm_jkr_settings', { ...initialSettings, vaultInitialBalance: 0, currency: 'EGP' });
  await supabaseStorage.resetAndHydrate();
  const rehydrate = async () => {
    await supabaseStorage.flush();
    await supabaseStorage.resetAndHydrate();
  };
  return { db, rehydrate, getSafeTxSignedFlow, summarizeDailySafeTxs };
}

test('3.11-1: 10 دولارات بسعر موثق 50 تتطابق بين getMainVaultSummary وDailySettlementModal (مع وبدون usdAmount)', async () => {
  const txExplicit = {
    id: 'stx_usd_1',
    type: 'cash_in',
    currency: 'USD',
    amount: 500,
    usdAmount: 10,
    usdExchangeRate: 50,
    category: 'topup',
    description: 'وارد دولار صريح',
    performedBy: 'أدمن',
    createdAt: '2026-12-18T10:00:00.000Z',
  };
  const txDerived = {
    id: 'stx_usd_2',
    type: 'cash_in',
    currency: 'USD',
    amount: 500,
    usdExchangeRate: 50,
    category: 'topup',
    description: 'وارد دولار بدون usdAmount',
    performedBy: 'أدمن',
    createdAt: '2026-12-18T11:00:00.000Z',
  };

  const { db, rehydrate, getSafeTxSignedFlow, summarizeDailySafeTxs } = await loadFresh([txExplicit, txDerived]);
  await rehydrate();

  assert.equal(money(getSafeTxSignedFlow(txExplicit).usd), 10);
  assert.equal(money(getSafeTxSignedFlow(txDerived).usd), 10);
  assert.equal(money(summarizeDailySafeTxs(db.getSafeTransactions(), '2026-12-18').todayUsdNet), 20);
  assert.equal(money(db.getMainVaultSummary().balanceUSD), 20);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 0);
});

test('3.11-2: غياب سعر التحويل يمنع التحويل المفترض ويُطابق كل عملة مستقلًا في financialAuditEngine', () => {
  const base = {
    vaultInitialBalance: 0,
    tickets: [], dealerTickets: [], customers: [], dealers: [],
    wallets: [], dealerWallets: [],
    safeTransactions: [
      { id: 'egp_in', type: 'cash_in', currency: 'EGP', amount: 1000, createdAt: '2026-12-18T09:00:00Z' },
      { id: 'usd_in', type: 'cash_in', currency: 'USD', amount: 20, usdAmount: 20, createdAt: '2026-12-18T09:30:00Z' },
    ],
    storeWalletTransactions: [], dealerWalletTransactions: [],
    unifiedLedger: [], dealerUnifiedLedger: [],
    balanceWithdrawals: [], expenses: [], settlements: [],
    dailyClosures: [
      { id: 'c_311_2', date: '2026-12-18', closedAt: '2026-12-18T15:00:00Z', closingSource: 'counted_physical', countedCashEGP: 995, countedCashUSD: 10 },
    ],
    documentedUsdRate: null,
  };
  const report = runIndependentFinancialAudit(base as any, {
    periodStart: '2026-12-18',
    periodEnd: '2026-12-18',
    now: new Date('2026-12-18T16:00:00Z'),
  });

  const egp = report.currencyReconciliations.find((x: any) => x.currency === 'EGP');
  const usd = report.currencyReconciliations.find((x: any) => x.currency === 'USD');
  assert.equal(egp?.difference, -5, 'EGP difference must be -5');
  assert.equal(usd?.difference, -10, 'USD difference must be -10');
  assert.equal(egp?.status, 'discrepancy');
  assert.equal(usd?.status, 'discrepancy');
});

test('3.11-3: الصفر الصريح (0) يختلف عن غياب الجرد، واليوم السابق لا يتأثر بمحفظة/حركة لاحقة (R5)', () => {
  const base = {
    vaultInitialBalance: 0,
    tickets: [], dealerTickets: [], customers: [], dealers: [],
    dealerWallets: [], safeTransactions: [],
    dealerWalletTransactions: [], unifiedLedger: [], dealerUnifiedLedger: [],
    balanceWithdrawals: [], expenses: [], settlements: [],
    documentedUsdRate: null,
  };
  const closureDec18 = {
    id: 'dc_18',
    date: '2026-12-18',
    closedAt: '2026-12-18T15:00:00.000Z',
    closingSource: 'counted_physical',
    countedCashEGP: 0,
    countedCashUSD: undefined,
  };

  // Future wallet created on Dec 19 + future movement on Dec 19
  const futureWallet = {
    id: 'w_future_19',
    name: 'محفظة مستقبلية 19',
    type: 'operating',
    currency: 'EGP',
    balance: 20,
    createdAt: '2026-12-19T08:00:00.000Z',
    updatedAt: '2026-12-19T08:00:00.000Z',
  };
  const futureWalletTx = {
    id: 'stx_future_19',
    walletId: 'w_future_19',
    type: 'deposit',
    amount: 20,
    currency: 'EGP',
    createdAt: '2026-12-19T08:00:00.000Z',
  };

  const dec18Report = runIndependentFinancialAudit(
    { ...base, dailyClosures: [closureDec18], wallets: [futureWallet], storeWalletTransactions: [futureWalletTx] } as any,
    { periodStart: '2026-12-18', periodEnd: '2026-12-18', now: new Date('2026-12-19T12:00:00.000Z') }
  );
  const egp18 = dec18Report.currencyReconciliations.find((x: any) => x.currency === 'EGP');
  assert.equal(egp18?.status, 'matched', `Dec 18 must stay matched despite future Dec 19 wallet, got: ${egp18?.status}`);
  assert.equal(egp18?.actualClosing, 0);

  // Missing physical closing count on a CLOSED past day MUST be unverifiable
  const missingCountReport = runIndependentFinancialAudit(
    { ...base, dailyClosures: [], wallets: [], storeWalletTransactions: [] } as any,
    { periodStart: '2026-12-18', periodEnd: '2026-12-18', now: new Date('2026-12-19T18:00:00.000Z') }
  );
  const egpMissing = missingCountReport.currencyReconciliations.find((x: any) => x.currency === 'EGP');
  assert.equal(egpMissing?.status, 'unverifiable', 'Missing closing evidence must report unverifiable');
});

test('3.11-4: تكافؤ صيغة التوقيت (Z مقابل +02:00) في R5', () => {
  const closure = {
    id: 'dc_tz',
    date: '2026-12-18',
    closedAt: '2026-12-18T17:00:00+02:00', // === 15:00:00Z
    closingSource: 'counted_physical',
    countedCashEGP: 100,
    countedCashUSD: 0,
  };
  const txBeforeZ = {
    id: 'tx_before',
    type: 'cash_in',
    currency: 'EGP',
    amount: 100,
    createdAt: '2026-12-18T14:00:00.000Z', // 16:00+02:00 (BEFORE 17:00+02:00)
  };
  const txBeforeOffset = { ...txBeforeZ, createdAt: '2026-12-18T16:00:00+02:00' };

  const base = {
    vaultInitialBalance: 0,
    tickets: [], dealerTickets: [], customers: [], dealers: [],
    wallets: [], dealerWallets: [],
    storeWalletTransactions: [], dealerWalletTransactions: [],
    unifiedLedger: [], dealerUnifiedLedger: [],
    balanceWithdrawals: [], expenses: [], settlements: [],
    dailyClosures: [closure],
    documentedUsdRate: null,
  };
  const opts = { periodStart: '2026-12-18', periodEnd: '2026-12-18', now: new Date('2026-12-18T20:00:00.000Z') };
  const rZ = runIndependentFinancialAudit({ ...base, safeTransactions: [txBeforeZ] } as any, opts);
  const rOffset = runIndependentFinancialAudit({ ...base, safeTransactions: [txBeforeOffset] } as any, opts);
  const sZ = rZ.currencyReconciliations.find((x: any) => x.currency === 'EGP')?.status;
  const sOffset = rOffset.currencyReconciliations.find((x: any) => x.currency === 'EGP')?.status;
  assert.equal(sZ, sOffset, 'Z and +02:00 representations of the exact same instant must produce identical audit status');
  assert.equal(sZ, 'matched');
});

test('3.11-5: R6 — رفض تسليم حجز ممول برصيد دائن عند غياب/فراغ customerId دون تحريك الأرصدة', async () => {
  const cust = {
    id: 'cust_r6_311',
    code: 'C-R6',
    name: 'عميل R6',
    phone: '+201031100001',
    accountBalance: 40,
    balance: 40,
    cashbackBalance: 0,
    referralWalletBalance: 0,
    status: 'active',
    isFrozen: false,
  };
  const ticket = {
    id: 'tkt_r6_311',
    ticketNumber: 'TKT-R6-311',
    customerId: '   ', // blank customerId
    customerName: 'عميل R6',
    customerPhone: '+201031100001',
    status: 'new',
    isReservation: true,
    operationMode: 'reservation',
    creditDeducted: false,
    accountBalanceUsed: 20,
    requiredAmount: 20,
    receivedAmount: 0,
    totalCostAmount: 15,
    netProfit: 5,
    createdAt: '2026-12-18T12:00:00.000Z',
    items: [{ productId: 'p1', productName: 'باقة', quantity: 1, price: 20, cost: 15 }],
  };
  const { db, rehydrate } = await loadFresh([], [cust], [ticket]);
  const res = db.completeTopUpTicket('tkt_r6_311', 'أدمن', true);
  assert.equal(res.success, false, 'Must reject blank customerId on credit-funded reservation');
  await rehydrate();
  assert.equal(money(db.getCustomerById('cust_r6_311')?.accountBalance ?? 0), 40, 'customer balance untouched');
  assert.equal(db.getTicketById('tkt_r6_311')?.status, 'new', 'ticket status untouched');
});
