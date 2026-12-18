// Phase 3 — Task 3.14 Independent Isolation & Audit Test: "ثبات الفاتورة"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter + REAL
// getTicketCustomerBalanceSnapshot + REAL generateTicketInvoiceCanvas +
// REAL ReportEngine.generateReportDocument('ticket_invoice', ...) against an
// isolated in-memory Supabase transport (no live network / no prod DB).
//
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_314_invoice_snapshot.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const ROOT = path.resolve(process.cwd());
const cjsRequire = createRequire(import.meta.url);
const money = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

const BASE_TIME = '2026-12-18T10:00:00.000Z';

// ---------------------------------------------------------------------------
// Minimal Canvas 2D capture spy so generateTicketInvoiceCanvas executes live
// ---------------------------------------------------------------------------
function installCanvasSpy() {
  const capturedTexts: string[] = [];
  const noop = () => {};
  const makeGradient = () => ({ addColorStop: noop });
  const ctx: any = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    save: noop,
    restore: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
    createLinearGradient: makeGradient,
    fillText: (text: string) => {
      capturedTexts.push(String(text));
    },
    measureText: (t: string) => ({ width: String(t).length * 8 }),
  };

  (globalThis as any).Image = class {
    onload: (() => void) | null = null;
    onerror: ((e: any) => void) | null = null;
    complete = true;
    naturalWidth = 100;
    private _src = '';
    set src(v: string) {
      this._src = v;
      if (this.onload) queueMicrotask(() => this.onload && this.onload());
    }
    get src() {
      return this._src;
    }
  };

  (globalThis as any).document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: (type: string) => (type === '2d' ? ctx : null),
          toBlob: (cb: any) => cb(null),
          toDataURL: () => 'data:image/png;base64,',
        };
      }
      return { click: noop };
    },
  };

  return {
    reset: () => {
      capturedTexts.length = 0;
    },
    getTexts: () => [...capturedTexts],
  };
}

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
          updated_at: BASE_TIME,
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
      return { data: { committedAt: BASE_TIME }, error: null };
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_314' } }, error: null }),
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-314-'));
  bundleOutfile = path.join(bundleDir, 'bundle_314.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
        export { getTicketCustomerBalanceSnapshot } from './src/utils/ticketBalanceSnapshot';
        export { generateTicketInvoiceCanvas } from './src/utils/invoiceImageGenerator';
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
        name: 'mock-supabase-314',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p314Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return bundleOutfile;
}

const DEFAULT_REPORT_CONFIG = {
  startDate: '',
  endDate: '',
  reportType: 'detailed',
  showProfits: false,
  showCosts: false,
  showExpenses: false,
  showLogo: true,
  showUserData: true,
  showPageNumbers: true,
  showManagerSignature: true,
  paperSize: 'A5',
};

function makeSeed(overrides?: { extraUnifiedTxs?: any[]; tickets?: any[]; dealerTickets?: any[] }) {
  const custA = {
    id: 'cust_314_a',
    code: 'CUST-314-A',
    name: 'عميل أ 314',
    phone: '+201031400001',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 2,
    cashbackBalance: 11.06,
    totalCashbackEarned: 11.06,
    referralWalletBalance: 7.5,
    totalReferralCommissionEarned: 7.5,
    accountBalance: 44.18,
    balance: 44.18,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-314-A',
    isArchived: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };

  const custB = {
    id: 'cust_314_b',
    code: 'CUST-314-B',
    name: 'عميل ب 314',
    phone: '+201031400002',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 5,
    cashbackBalance: 200,
    totalCashbackEarned: 200,
    referralWalletBalance: 100,
    totalReferralCommissionEarned: 100,
    accountBalance: 800,
    balance: 800,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-314-B',
    isArchived: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };

  const bystander = {
    id: 'cust_314_bystander',
    code: 'CUST-314-BY',
    name: 'عميل غير معني 314',
    phone: '+201031400009',
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: 33.33,
    totalCashbackEarned: 33.33,
    referralWalletBalance: 22.22,
    totalReferralCommissionEarned: 22.22,
    accountBalance: 150.5,
    balance: 150.5,
    totalSpent: 0,
    totalOrders: 0,
    referralCode: 'REF-314-BY',
    isArchived: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };

  const gamesTree = [
    {
      id: 'game_314',
      name: 'PUBG Mobile',
      code: 'PUBG',
      isActive: true,
      sections: [],
      products: [
        {
          id: 'prod_314_60uc',
          name: 'باقة 60 شدة',
          sku: 'PUBG-60',
          costUSD: 0.9,
          firstOrderCostPriceEGP: 45,
          calculatedPriceEGP: 53,
          manualPriceEGP: 53,
          useManualPrice: true,
          sectionName: 'عام',
          isActive: true,
        },
      ],
    },
  ];

  const treasuryWallets = [
    { id: 'treasury_profits', name: 'خزنة الأرباح', type: 'treasury', systemType: 'profits', currency: 'EGP', balance: 100, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', systemType: 'cashback', currency: 'EGP', balance: 244.39, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', systemType: 'referrals', currency: 'EGP', balance: 129.72, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', systemType: 'trust', currency: 'EGP', balance: 994.68, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'treasury_operating_expenses', name: 'خزنة التشغيل', type: 'treasury', systemType: 'operating_expenses', currency: 'EGP', balance: 45, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
  ];

  const ledgerWallets = [
    { id: 'w_profits', name: 'محفظة الأرباح', type: 'system', systemType: 'profits', currency: 'EGP', balance: 100, totalReceived: 100, totalWithdrawn: 0, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'w_cashback', name: 'محفظة الكاش باك', type: 'system', systemType: 'cashback', currency: 'EGP', balance: 244.39, totalReceived: 244.39, totalWithdrawn: 0, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'w_referrals', name: 'محفظة الإحالات', type: 'system', systemType: 'referrals', currency: 'EGP', balance: 129.72, totalReceived: 129.72, totalWithdrawn: 0, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'w_trust', name: 'محفظة الأمانات', type: 'system', systemType: 'trust', currency: 'EGP', balance: 994.68, totalReceived: 994.68, totalWithdrawn: 0, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
    { id: 'w_operating_expenses', name: 'محفظة مصاريف التشغيل', type: 'system', systemType: 'operating_expenses', currency: 'EGP', balance: 45, totalReceived: 45, totalWithdrawn: 0, isActive: true, createdAt: BASE_TIME, updatedAt: BASE_TIME },
  ];

  const operatingWallet = {
    id: 'op_314_wallet',
    name: 'محفظة الاستقبال 314',
    type: 'operating',
    currency: 'EGP',
    balance: 500,
    allowWithdrawal: true,
    controlledBy: 'owner',
    numbers: [
      {
        id: 'op_line_314',
        phoneNumber: '01099990314',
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
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', [
      { id: custA.id, data: custA },
      { id: custB.id, data: custB },
      { id: bystander.id, data: bystander },
    ]],
    ['dealers', []],
    ['tickets', (overrides?.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', (overrides?.dealerTickets || []).map((t) => ({ id: t.id, data: t }))],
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
    ['referrals', []],
    ['dealer_referrals', []],
    ['shift_deficits', []],
    ['jkr_wallets', []],
    ['jkr_transactions', []],
  ]);

  const openingUnifiedTxs = [
    { id: 'wtx_open_a_cb', customerId: custA.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك أ', amount: 11.06, balanceAfter: 11.06, createdAt: BASE_TIME },
    { id: 'wtx_open_a_ref', customerId: custA.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات أ', amount: 7.5, balanceAfter: 7.5, createdAt: BASE_TIME },
    { id: 'wtx_open_b_cb', customerId: custB.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك ب', amount: 200, balanceAfter: 200, createdAt: BASE_TIME },
    { id: 'wtx_open_b_ref', customerId: custB.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات ب', amount: 100, balanceAfter: 100, createdAt: BASE_TIME },
    { id: 'wtx_open_by_cb', customerId: bystander.id, walletType: 'cashback', type: 'earned', operationName: 'رصيد افتتاحي كاش باك غير معني', amount: 33.33, balanceAfter: 33.33, createdAt: BASE_TIME },
    { id: 'wtx_open_by_ref', customerId: bystander.id, walletType: 'referral', type: 'commission', operationName: 'رصيد افتتاحي إحالات غير معني', amount: 22.22, balanceAfter: 22.22, createdAt: BASE_TIME },
  ];

  const kv = new Map<string, any>([
    ['nzm_jkr_cashback', [...(overrides?.extraUnifiedTxs || []), ...openingUnifiedTxs]],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_customer_transactions', []],
    ['nzm_jkr_balance_withdrawals', []],
    ['nzm_jkr_games_tree', gamesTree],
    ['nzm_jkr_first_shipping_game_tree', []],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 0, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_central_pricing_config_v3', {
      id: 'cfg_314', version: 1, rateUSD_EGP: 50, defaultProfitMarginPercent: 10,
      fixedCostMode: 'manual', manualFixedCostEGP: 0, monthlyBreakEvenTargetOrders: 1500,
      cashbackPercent: 2, referralPercent: 5, reservePercent: 0, developmentPercent: 0, offersPercent: 0,
    }],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  return { tables, kv };
}

async function loadFresh(overrides?: { extraUnifiedTxs?: any[]; tickets?: any[]; dealerTickets?: any[] }) {
  const canvasSpy = installCanvasSpy();
  const outfile = await ensureBundle();
  const seed = makeSeed(overrides);
  const transport = createTransport(seed);
  (globalThis as any).__p314Transport = transport;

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
  const {
    db,
    supabaseStorage,
    initialSettings,
    getTicketCustomerBalanceSnapshot,
    generateTicketInvoiceCanvas,
    ReportEngine,
  } = mod;

  transport.__kv.set('nzm_jkr_settings', { ...initialSettings, vaultInitialBalance: 300 });
  await supabaseStorage.resetAndHydrate();

  const rehydrate = async () => {
    await supabaseStorage.flush();
    await supabaseStorage.resetAndHydrate();
  };

  return {
    db,
    supabaseStorage,
    transport,
    canvasSpy,
    rehydrate,
    getTicketCustomerBalanceSnapshot,
    generateTicketInvoiceCanvas,
    ReportEngine,
  };
}

function buildTicket1(ticketNumber = 'TKT-314-DUP') {
  return {
    id: 'tkt_314_1',
    ticketNumber,
    customerId: 'cust_314_a',
    customerName: 'عميل أ 314',
    customerPhone: '+201031400001',
    gameId: 'game_314',
    gameName: 'PUBG Mobile',
    gameSection: 'عام',
    gameProductName: 'باقة 60 شدة',
    playerGameId: '5123456789',
    items: [
      {
        id: 'item_314_1',
        gameId: 'game_314',
        gameName: 'PUBG Mobile',
        productId: 'prod_314_60uc',
        productName: 'باقة 60 شدة',
        playerGameId: '5123456789',
        quantity: 1,
        unitPrice: 53,
        totalPrice: 53,
        costPrice: 45,
      },
    ],
    totalProductsAmount: 53,
    totalCostAmount: 45,
    requiredAmount: 53,
    receivedAmount: 47.18,
    accountBalanceUsed: 5.82,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    cashbackPercent: 2,
    cashbackEarned: 0,
    shortageAmount: 0,
    overpaymentAmount: 0,
    primaryBalanceSnapshot: 44.18,
    cashbackBalanceSnapshot: 11.06,
    referralBalanceSnapshot: 7.5,
    paymentGateway: 'فودافون كاش',
    paymentWallet: 'op_314_wallet',
    status: 'completed',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    completedAt: BASE_TIME,
  };
}

function buildTicket2Zero() {
  return {
    id: 'tkt_314_2_zero',
    ticketNumber: 'TKT-314-ZERO',
    customerId: 'cust_314_a',
    customerName: 'عميل أ 314',
    customerPhone: '+201031400001',
    gameId: 'game_314',
    gameName: 'PUBG Mobile',
    gameSection: 'عام',
    gameProductName: 'باقة 60 شدة',
    playerGameId: '5123456789',
    items: [
      {
        id: 'item_314_2',
        gameId: 'game_314',
        gameName: 'PUBG Mobile',
        productId: 'prod_314_60uc',
        productName: 'باقة 60 شدة',
        playerGameId: '5123456789',
        quantity: 1,
        unitPrice: 53,
        totalPrice: 53,
        costPrice: 45,
      },
    ],
    totalProductsAmount: 53,
    totalCostAmount: 45,
    requiredAmount: 53,
    receivedAmount: 0,
    accountBalanceUsed: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    cashbackPercent: 0,
    cashbackEarned: 0,
    shortageAmount: 0,
    overpaymentAmount: 0,
    primaryBalanceSnapshot: 44.18,
    cashbackBalanceSnapshot: 11.06,
    referralBalanceSnapshot: 7.5,
    paymentGateway: 'فودافون كاش',
    paymentWallet: 'op_314_wallet',
    status: 'completed',
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    completedAt: BASE_TIME,
  };
}

function buildTicket3Duplicate(ticketNumber = 'TKT-314-DUP') {
  return {
    id: 'tkt_314_3_other',
    ticketNumber,
    customerId: 'cust_314_b',
    customerName: 'عميل ب 314',
    customerPhone: '+201031400002',
    gameId: 'game_314',
    gameName: 'PUBG Mobile',
    gameSection: 'عام',
    gameProductName: 'باقة 325 شدة',
    playerGameId: '9998887776',
    items: [
      {
        id: 'item_314_3',
        gameId: 'game_314',
        gameName: 'PUBG Mobile',
        productId: 'prod_314_325uc',
        productName: 'باقة 325 شدة',
        playerGameId: '9998887776',
        quantity: 1,
        unitPrice: 200,
        totalPrice: 200,
        costPrice: 170,
      },
    ],
    totalProductsAmount: 200,
    totalCostAmount: 170,
    requiredAmount: 200,
    receivedAmount: 200,
    accountBalanceUsed: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    cashbackPercent: 5,
    cashbackEarned: 0,
    shortageAmount: 0,
    overpaymentAmount: 0,
    primaryBalanceSnapshot: 800,
    cashbackBalanceSnapshot: 200,
    referralBalanceSnapshot: 100,
    paymentGateway: 'إنستاباي',
    paymentWallet: 'op_314_wallet',
    status: 'completed',
    createdAt: '2026-12-18T11:00:00.000Z',
    updatedAt: '2026-12-18T11:00:00.000Z',
    completedAt: '2026-12-18T11:00:00.000Z',
  };
}

function mutateWorldAfterSave(db: any, supabaseStorage: any, transport: any) {
  // Real subsequent ledger activity for Customer A: cashback +544.49 -> 555.55, referral +325.83 -> 333.33
  db.addUnifiedWalletTransaction({
    customerId: 'cust_314_a',
    walletType: 'cashback',
    type: 'earned',
    operationName: 'كاش باك عملية لاحقة 314',
    amount: 544.49,
    balanceAfter: 555.55,
    orderNumber: 'TKT-314-LATER',
  });
  db.addUnifiedWalletTransaction({
    customerId: 'cust_314_a',
    walletType: 'referral',
    type: 'commission',
    operationName: 'عمولة إحالة لاحقة 314',
    amount: 325.83,
    balanceAfter: 333.33,
    orderNumber: 'TKT-314-LATER',
  });

  const custA = db.getCustomerById('cust_314_a');
  db.saveCustomer({
    ...custA,
    accountBalance: 999.99,
    balance: 999.99,
    cashbackRate: 15,
  });

  // Change product/package price from 53.00 -> 199.00 (db API + backing KV for fast-catalog transport)
  const mutatedTree = db.getGameTree().map((g: any) => ({
    ...g,
    products: (g.products || []).map((p: any) => ({
      ...p,
      costUSD: 2.5,
      firstOrderCostPriceEGP: 150,
      calculatedPriceEGP: 199,
      manualPriceEGP: 199,
    })),
  }));
  db.setGamesTree(mutatedTree);
  transport.__kv.set('nzm_jkr_games_tree', structuredClone(mutatedTree));

  // Change exchange rate & cashback settings
  const newRate = {
    rateUSD_EGP: 75,
    fixedCostPerOrderEGP: 10,
    monthlyBreakEvenTargetOrders: 500,
  };
  const newPricing = {
    id: 'cfg_314_v2',
    version: 2,
    rateUSD_EGP: 75,
    defaultProfitMarginPercent: 25,
    fixedCostMode: 'manual',
    manualFixedCostEGP: 10,
    monthlyBreakEvenTargetOrders: 500,
    cashbackPercent: 15,
    referralPercent: 20,
    reservePercent: 5,
    developmentPercent: 5,
    offersPercent: 5,
  };
  supabaseStorage.setItem('nzm_jkr_exchange_rate', JSON.stringify(newRate));
  supabaseStorage.setItem('nzm_jkr_central_pricing_config_v3', JSON.stringify(newPricing));
  transport.__kv.set('nzm_jkr_exchange_rate', structuredClone(newRate));
  transport.__kv.set('nzm_jkr_central_pricing_config_v3', structuredClone(newPricing));
}

function readIsolationState(db: any) {
  const bystander = db.getCustomerById('cust_314_bystander');
  const wallets = db.getStoreWallets();
  const wBal = (id: string) => money(wallets.find((w: any) => w.id === id)?.balance ?? 0);
  return {
    bystander: {
      accountBalance: money(bystander?.accountBalance ?? 0),
      balance: money(bystander?.balance ?? 0),
      cashbackBalance: money(bystander?.cashbackBalance ?? 0),
      referralWalletBalance: money(bystander?.referralWalletBalance ?? 0),
      totalSpent: money(bystander?.totalSpent ?? 0),
      totalOrders: bystander?.totalOrders ?? 0,
    },
    wallets: {
      treasury_profits: wBal('treasury_profits'),
      treasury_cashback: wBal('treasury_cashback'),
      treasury_referrals: wBal('treasury_referrals'),
      treasury_trust: wBal('treasury_trust'),
      treasury_operating_expenses: wBal('treasury_operating_expenses'),
      op_314_wallet: wBal('op_314_wallet'),
      vault: money(db.getSettings()?.vaultInitialBalance ?? 0),
    },
    counts: {
      unifiedTxs: db.getUnifiedWalletTransactions().length,
      storeWalletTxs: db.getStoreWalletTransactions().length,
      safeTxs: db.getSafeTransactions ? db.getSafeTransactions().length : 0,
      bystanderTxs: db.getUnifiedWalletTransactions('cust_314_bystander').length,
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Frozen snapshot ticket (53.00 = 47.18 cash + 5.82 balance) + duplicate ID
// ---------------------------------------------------------------------------
test('3.14 [1] Frozen ticket (53.00 = 47.18 cash + 5.82 balance) stays immutable via getTicketCustomerBalanceSnapshot & canvas after mutations and resetAndHydrate', async () => {
  const env = await loadFresh();
  const { db, supabaseStorage, transport, canvasSpy, rehydrate, getTicketCustomerBalanceSnapshot, generateTicketInvoiceCanvas } = env;

  db.saveTicket(buildTicket1('TKT-314-DUP'));
  db.saveTicket(buildTicket2Zero());
  db.saveTicket(buildTicket3Duplicate('TKT-314-DUP'));

  const isoBefore = readIsolationState(db);
  const t1Before = db.getTicketById('tkt_314_1');
  assert.ok(t1Before, 'Ticket 1 must be retrievable by internal id');
  assert.equal(t1Before.customerId, 'cust_314_a');
  assert.equal(t1Before.requiredAmount, 53);
  assert.equal(t1Before.receivedAmount, 47.18);
  assert.equal(t1Before.accountBalanceUsed, 5.82);

  const snapBefore = getTicketCustomerBalanceSnapshot(t1Before);
  assert.deepEqual(snapBefore, { primaryBalance: 44.18, cashbackBalance: 11.06, referralBalance: 7.5 });

  // Mutate customer live balances, product prices, exchange rate & cashback config
  mutateWorldAfterSave(db, supabaseStorage, transport);
  await rehydrate();

  // Prove world mutations persisted across flush + resetAndHydrate
  const mutatedCustA = db.getCustomerById('cust_314_a');
  assert.equal(mutatedCustA.accountBalance, 999.99);
  assert.equal(mutatedCustA.cashbackBalance, 555.55);
  assert.equal(mutatedCustA.referralWalletBalance, 333.33);
  assert.equal(db.getGameTree()[0].products[0].calculatedPriceEGP, 199);

  const t1After = db.getTicketById('tkt_314_1');
  assert.ok(t1After);
  assert.equal(t1After.id, 'tkt_314_1');
  assert.equal(t1After.customerId, 'cust_314_a');
  assert.equal(t1After.customerName, 'عميل أ 314');
  assert.equal(t1After.requiredAmount, 53);
  assert.equal(t1After.receivedAmount, 47.18);
  assert.equal(t1After.accountBalanceUsed, 5.82);
  assert.equal(t1After.items[0].unitPrice, 53);
  assert.equal(t1After.items[0].totalPrice, 53);
  assert.equal(t1After.cashbackPercent, 2);

  // Snapshot remains completely frozen
  const snapAfter = getTicketCustomerBalanceSnapshot(t1After);
  assert.deepEqual(snapAfter, { primaryBalance: 44.18, cashbackBalance: 11.06, referralBalance: 7.5 });

  // Canvas receipt generator stays completely frozen & free of Ticket 3 data
  canvasSpy.reset();
  generateTicketInvoiceCanvas(t1After, db.getCustomerModuleSettings());
  const drawn = canvasSpy.getTexts().join('\n');
  assert.ok(drawn.includes('عميل أ 314'), 'Canvas must show Ticket 1 customer name');
  assert.ok(drawn.includes('47.18'), 'Canvas must show paid cash 47.18');
  assert.ok(drawn.includes('5.82'), 'Canvas must show used account balance 5.82');
  assert.ok(drawn.includes('44.18'), 'Canvas must show frozen primary balance 44.18');
  assert.ok(drawn.includes('11.06'), 'Canvas must show frozen cashback balance 11.06');
  assert.ok(drawn.includes('7.50'), 'Canvas must show frozen referral balance 7.50');
  assert.ok(!drawn.includes('عميل ب 314'), 'Canvas must not leak Ticket 3 customer name');
  assert.ok(!drawn.includes('200.00'), 'Canvas must not leak Ticket 3 amount 200.00');
  assert.ok(!drawn.includes('999.99'), 'Canvas must not leak mutated primary balance 999.99');
  assert.ok(!drawn.includes('555.55'), 'Canvas must not leak mutated cashback balance 555.55');
  assert.ok(!drawn.includes('333.33'), 'Canvas must not leak mutated referral balance 333.33');
  assert.ok(!drawn.includes('199.00'), 'Canvas must not leak mutated product price 199.00');

  // Unrelated / bystander accounts remain 0.00 delta with 0 new ledger entries
  // (Only the 2 explicit Customer A mutation txs were added in mutateWorldAfterSave; reopening adds 0)
  const isoAfter = readIsolationState(db);
  assert.deepEqual(isoAfter.bystander, isoBefore.bystander, 'Bystander customer must have 0.00 delta');
  assert.deepEqual(isoAfter.wallets, isoBefore.wallets, 'Unrelated treasuries/vault/op wallet must have 0.00 delta');
  assert.equal(isoAfter.counts.bystanderTxs, isoBefore.counts.bystanderTxs, 'No extra bystander entries may be created');
  assert.equal(isoAfter.counts.storeWalletTxs, isoBefore.counts.storeWalletTxs, 'No extra store wallet entries may be created');
  assert.equal(isoAfter.counts.safeTxs, isoBefore.counts.safeTxs, 'No extra safe entries may be created');
  assert.equal(isoAfter.counts.unifiedTxs, isoBefore.counts.unifiedTxs + 2, 'Only the 2 explicit later mutation txs may be added');
});

// ---------------------------------------------------------------------------
// 2. Explicit zero collection (receivedAmount: 0) in canvas generator
// ---------------------------------------------------------------------------
test('3.14 [2] Explicit zero collection (receivedAmount: 0) must stay 0.00 in storage AND generateTicketInvoiceCanvas', async () => {
  const env = await loadFresh();
  const { db, supabaseStorage, transport, canvasSpy, rehydrate, generateTicketInvoiceCanvas } = env;

  db.saveTicket(buildTicket2Zero());
  mutateWorldAfterSave(db, supabaseStorage, transport);
  await rehydrate();

  const t2After = db.getTicketById('tkt_314_2_zero');
  assert.ok(t2After);
  assert.equal(t2After.requiredAmount, 53);
  assert.equal(t2After.receivedAmount, 0, 'Stored receivedAmount must remain explicit 0');

  canvasSpy.reset();
  generateTicketInvoiceCanvas(t2After, db.getCustomerModuleSettings());
  const texts = canvasSpy.getTexts();
  // The grand total paid value is drawn right after 'المبلغ الصافي المسدد (Net Total Paid):' and its subtitle
  const labelIdx = texts.findIndex((t) => t.includes('المبلغ الصافي المسدد'));
  assert.ok(labelIdx >= 0, 'Grand total label must be present on canvas');
  const paidText = texts[labelIdx + 2] || '';
  assert.match(
    paidText,
    /^0\.00/,
    `Expected explicit zero paid amount (0.00) on canvas, but got "${paidText}" (invoiceImageGenerator.ts:724 replaces receivedAmount=0 with requiredAmount=${t2After.requiredAmount})`
  );
});

// ---------------------------------------------------------------------------
// 3. ReportEngine.generateReportDocument('ticket_invoice') must use snapshots
// ---------------------------------------------------------------------------
test('3.14 [3] ReportEngine.generateReportDocument("ticket_invoice") must preserve frozen balance snapshots after live balance mutations', async () => {
  const env = await loadFresh();
  const { db, supabaseStorage, transport, rehydrate, ReportEngine } = env;

  db.saveTicket(buildTicket1('TKT-314-DUP'));
  db.saveTicket(buildTicket3Duplicate('TKT-314-DUP'));

  const docBefore = ReportEngine.generateReportDocument(
    'ticket_invoice',
    DEFAULT_REPORT_CONFIG,
    db.getTicketById('tkt_314_1')
  );
  const kpiBefore = Object.fromEntries(docBefore.kpis.map((k: any) => [k.label, k.value]));
  assert.equal(kpiBefore['رصيد الكاش باك بعد المعاملة'], '11.06 ج.م');
  assert.equal(kpiBefore['رصيد المحفظة الأساسية'], '+44.18 ج.م (دائن)');
  assert.equal(kpiBefore['رصيد محفظة الإحالة'], '7.5 ج.م');

  mutateWorldAfterSave(db, supabaseStorage, transport);
  await rehydrate();

  const docAfter = ReportEngine.generateReportDocument(
    'ticket_invoice',
    DEFAULT_REPORT_CONFIG,
    db.getTicketById('tkt_314_1')
  );
  const kpiAfter = Object.fromEntries(docAfter.kpis.map((k: any) => [k.label, k.value]));

  // Identity must remain Ticket 1
  const nameMeta = docAfter.metaDetails.find((m: any) => m.label === 'اسم العميل');
  assert.equal(nameMeta?.value, 'عميل أ 314');

  // Frozen balance KPIs must match before-mutation document exactly
  assert.equal(
    kpiAfter['رصيد الكاش باك بعد المعاملة'],
    kpiBefore['رصيد الكاش باك بعد المعاملة'],
    `Expected frozen cashback KPI "${kpiBefore['رصيد الكاش باك بعد المعاملة']}", got "${kpiAfter['رصيد الكاش باك بعد المعاملة']}"`
  );
  assert.equal(
    kpiAfter['رصيد المحفظة الأساسية'],
    kpiBefore['رصيد المحفظة الأساسية'],
    `Expected frozen primary balance KPI "${kpiBefore['رصيد المحفظة الأساسية']}", got "${kpiAfter['رصيد المحفظة الأساسية']}"`
  );
  assert.equal(
    kpiAfter['رصيد محفظة الإحالة'],
    kpiBefore['رصيد محفظة الإحالة'],
    `Expected frozen referral balance KPI "${kpiBefore['رصيد محفظة الإحالة']}", got "${kpiAfter['رصيد محفظة الإحالة']}"`
  );
});

// ---------------------------------------------------------------------------
// 4. ReportEngine explicit zero receivedAmount preservation
// ---------------------------------------------------------------------------
test('3.14 [4] ReportEngine.generateReportDocument("ticket_invoice") preserves explicit zero receivedAmount', async () => {
  const env = await loadFresh();
  const { db, supabaseStorage, transport, rehydrate, ReportEngine } = env;

  db.saveTicket(buildTicket2Zero());
  mutateWorldAfterSave(db, supabaseStorage, transport);
  await rehydrate();

  const doc = ReportEngine.generateReportDocument(
    'ticket_invoice',
    DEFAULT_REPORT_CONFIG,
    db.getTicketById('tkt_314_2_zero')
  );
  const kpis = Object.fromEntries(doc.kpis.map((k: any) => [k.label, k.value]));
  assert.equal(kpis['المبلغ المطلوب'], '53 ج.م');
  assert.equal(kpis['المبلغ المستلم (المدفوع)'], '0 ج.م');
});

// ---------------------------------------------------------------------------
// 5. Legacy/un-snapshotted ticket collision when two tickets share ticketNumber
// ---------------------------------------------------------------------------
test('3.14 [5] getTicketCustomerBalanceSnapshot must distinguish tickets with the same ticketNumber by internal ticketId', async () => {
  const tLegacyA = {
    ...buildTicket1('TKT-314-COLLIDE'),
    id: 'tkt_314_leg_a',
    primaryBalanceSnapshot: undefined,
    cashbackBalanceSnapshot: undefined,
    referralBalanceSnapshot: undefined,
    createdAt: '2026-12-18T09:00:00.000Z',
    updatedAt: '2026-12-18T09:00:00.000Z',
  };
  const tLegacyB = {
    ...buildTicket1('TKT-314-COLLIDE'),
    id: 'tkt_314_leg_b',
    customerId: 'cust_314_b',
    customerName: 'عميل ب 314',
    customerPhone: '+201031400002',
    requiredAmount: 200,
    receivedAmount: 200,
    accountBalanceUsed: 0,
    primaryBalanceSnapshot: undefined,
    cashbackBalanceSnapshot: undefined,
    referralBalanceSnapshot: undefined,
    createdAt: '2026-12-18T11:00:00.000Z',
    updatedAt: '2026-12-18T11:00:00.000Z',
  };

  // Place tLegacyB's wallet transaction FIRST (matching unshift order), sharing orderNumber === 'TKT-314-COLLIDE'
  const extraUnifiedTxs = [
    {
      id: 'wtx_314_b_cb',
      customerId: 'cust_314_a',
      ticketId: 'tkt_314_leg_b',
      orderNumber: 'TKT-314-COLLIDE',
      walletType: 'cashback',
      type: 'earned',
      operationName: 'كاش باك تذكرة أخرى بنفس رقم العرض',
      amount: 10,
      balanceAfter: 250,
      createdAt: '2026-12-18T11:00:00.000Z',
    },
    {
      id: 'wtx_314_a_cb',
      customerId: 'cust_314_a',
      ticketId: 'tkt_314_leg_a',
      orderNumber: 'TKT-314-COLLIDE',
      walletType: 'cashback',
      type: 'earned',
      operationName: 'كاش باك التذكرة الأصلية',
      amount: 1.06,
      balanceAfter: 11.06,
      createdAt: '2026-12-18T09:00:00.000Z',
    },
  ];

  const env = await loadFresh({ tickets: [tLegacyB, tLegacyA], extraUnifiedTxs });
  const { db, getTicketCustomerBalanceSnapshot } = env;

  const reopenedA = db.getTicketById('tkt_314_leg_a');
  const snapA = getTicketCustomerBalanceSnapshot(reopenedA);
  assert.equal(
    snapA.cashbackBalance,
    11.06,
    `Expected cashback snapshot 11.06 for ticketId=tkt_314_leg_a, got ${snapA.cashbackBalance} (collided by orderNumber='TKT-314-COLLIDE')`
  );
});

// ---------------------------------------------------------------------------
// 6. Saved ticket preserves frozen snapshots; legacy ticket without snapshots
//    or wallet ledger never leaks mutated live balances (returns 0 instead)
// ---------------------------------------------------------------------------
test('3.14 [6] Frozen ticket stays immutable and legacy ticket without snapshot/ledger returns 0 instead of leaking live balance', async () => {
  // (a) Ticket saved through the normal path with frozen balance snapshots
  const tFrozen = {
    ...buildTicket1('TKT-314-FROZEN-CHECK'),
    id: 'tkt_314_frozen_check',
  };
  const envA = await loadFresh({ tickets: [tFrozen] });
  const frozenBefore = envA.getTicketCustomerBalanceSnapshot(envA.db.getTicketById('tkt_314_frozen_check'));
  assert.deepEqual(frozenBefore, { primaryBalance: 44.18, cashbackBalance: 11.06, referralBalance: 7.5 });

  mutateWorldAfterSave(envA.db, envA.supabaseStorage, envA.transport);
  await envA.rehydrate();

  const frozenAfter = envA.getTicketCustomerBalanceSnapshot(envA.db.getTicketById('tkt_314_frozen_check'));
  assert.deepEqual(
    frozenAfter,
    { primaryBalance: 44.18, cashbackBalance: 11.06, referralBalance: 7.5 },
    `Expected frozen ticket snapshot to stay immutable, got ${JSON.stringify(frozenAfter)}`
  );

  // (b) Legacy ticket without saved snapshots and without any matching ledger transaction
  const tNoSnap = {
    ...buildTicket1('TKT-314-NOSNAP'),
    id: 'tkt_314_nosnap',
    accountBalanceUsed: 0,
    cashbackEarned: 0,
    cashbackUsed: 0,
    primaryBalanceSnapshot: undefined,
    cashbackBalanceSnapshot: undefined,
    referralBalanceSnapshot: undefined,
  };
  const envB = await loadFresh({ tickets: [tNoSnap] });
  const legacyBefore = envB.getTicketCustomerBalanceSnapshot(envB.db.getTicketById('tkt_314_nosnap'));
  assert.deepEqual(legacyBefore, { primaryBalance: 0, cashbackBalance: 0, referralBalance: 0 });

  // Mutate live customer balances to 999.99 / 555.55 / 333.33, prices, and cashback rate, then rehydrate
  mutateWorldAfterSave(envB.db, envB.supabaseStorage, envB.transport);
  await envB.rehydrate();

  const legacyAfter = envB.getTicketCustomerBalanceSnapshot(envB.db.getTicketById('tkt_314_nosnap'));
  assert.deepEqual(
    legacyAfter,
    { primaryBalance: 0, cashbackBalance: 0, referralBalance: 0 },
    `Expected legacy ticket without snapshot/ledger to return 0 instead of leaking live balances, got ${JSON.stringify(legacyAfter)}`
  );
  assert.notEqual(legacyAfter.primaryBalance, 999.99);
  assert.notEqual(legacyAfter.cashbackBalance, 555.55);
  assert.notEqual(legacyAfter.referralBalance, 333.33);
});
