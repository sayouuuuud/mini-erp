// Phase 3 — Task 3.05 Independent Integration & Isolation Test:
// "تحويل الكاش باك"
// Runs REAL CustomerCashbackTransferModal + REAL LocalDatabase (db) + REAL SupabaseStorageAdapter
// against an isolated in-memory Supabase transport in JSDOM (no live network / no prod DB).
// Tests:
//   1) Fixed-value transfer (customer)
//   2) Percentage transfer (50% button, customer)
//   3) Full available balance transfer (100% button, customer)
//   4) Rejection when exceeding available balance or zero/negative (0 entries added)
//   5) Dealer fixed-value transfer (mw_cashback -> dealer accountBalance, isolated from w_cashback/customers)
//   6) Duplicate click / rapid double-submit idempotency (customer)
//   7) Duplicate click / rapid double-submit idempotency (dealer)
//   8) Control accounts verification (0.00 diff, 0 entries) before/after/after resetAndHydrate.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require(process.env.ERP_JSDOM_MODULE || 'jsdom');

const ROOT = path.resolve(import.meta.dirname, '..');
const money = (v: number) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

interface StoreState {
  tables: Map<string, Array<{ id: string; data: any }>>;
  kv: Map<string, any>;
}

function createInitialDbSnapshot(): StoreState {
  const tables = new Map<string, Array<{ id: string; data: any }>>([
    ['users', []],
    ['customers', [
      {
        id: 'cust_305',
        data: {
          id: 'cust_305',
          code: 'CUST-305',
          name: 'عميل التست 305',
          phone: '+201055553051',
          profileType: 'regular',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 1.0,
          cashbackBalance: 100,
          totalCashbackEarned: 100,
          referralWalletBalance: 0,
          totalReferralCommissionEarned: 0,
          accountBalance: 50,
          balance: 50,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-C305',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
      {
        id: 'cust_ctrl_305',
        data: {
          id: 'cust_ctrl_305',
          code: 'CUST-CTRL-305',
          name: 'عميل ضابط 305',
          phone: '+201055553052',
          profileType: 'regular',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 1.0,
          cashbackBalance: 40,
          totalCashbackEarned: 40,
          referralWalletBalance: 15,
          totalReferralCommissionEarned: 15,
          accountBalance: 120,
          balance: 120,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-CCTRL305',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
    ]],
    ['dealers', [
      {
        id: 'dlr_305',
        data: {
          id: 'dlr_305',
          code: 'DLR-305',
          name: 'تاجر التست 305',
          phone: '+201055553053',
          profileType: 'distributor',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 0.5,
          cashbackBalance: 80,
          totalCashbackEarned: 80,
          referralWalletBalance: 0,
          totalReferralCommissionEarned: 0,
          accountBalance: 30,
          balance: 30,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-D305',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
      {
        id: 'dlr_ctrl_305',
        data: {
          id: 'dlr_ctrl_305',
          code: 'DLR-CTRL-305',
          name: 'تاجر ضابط 305',
          phone: '+201055553054',
          profileType: 'distributor',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 0.5,
          cashbackBalance: 60,
          totalCashbackEarned: 60,
          referralWalletBalance: 0,
          totalReferralCommissionEarned: 0,
          accountBalance: 200,
          balance: 200,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-DCTRL305',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
    ]],
    ['tickets', []],
    ['dealer_tickets', []],
    ['store_wallets', [
      {
        id: 'w_cashback',
        data: {
          id: 'w_cashback',
          name: 'محفظة الكاش باك',
          type: 'cashback',
          isSystemWallet: true,
          systemType: 'cashback',
          currency: 'EGP',
          balance: 140,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 140,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'w_trust',
        data: {
          id: 'w_trust',
          name: 'محفظة الأمانات',
          type: 'trust',
          isSystemWallet: true,
          systemType: 'trust',
          currency: 'EGP',
          balance: 170,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 170,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'w_profits',
        data: {
          id: 'w_profits',
          name: 'محفظة الأرباح',
          type: 'profits',
          isSystemWallet: true,
          systemType: 'profits',
          currency: 'EGP',
          balance: 500,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 500,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'w_referrals',
        data: {
          id: 'w_referrals',
          name: 'محفظة الإحالات',
          type: 'referrals',
          isSystemWallet: true,
          systemType: 'referrals',
          currency: 'EGP',
          balance: 15,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 15,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'w_operating',
        data: {
          id: 'w_operating',
          name: 'محفظة التشغيل',
          type: 'operating_expenses',
          isSystemWallet: true,
          systemType: 'operating_expenses',
          currency: 'EGP',
          balance: 75,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 75,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'w_recv_305',
        data: {
          id: 'w_recv_305',
          name: 'خط استقبال ضابط 305',
          type: 'operating',
          currency: 'EGP',
          balance: 300,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 300,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'treasury_main',
        data: { id: 'treasury_main', name: 'الخزنة الرئيسية', type: 'treasury', treasuryKind: 'main', currency: 'EGP', balance: 1000, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_profits',
        data: { id: 'treasury_profits', name: 'خزنة الأرباح', type: 'treasury', treasuryKind: 'profits', currency: 'EGP', balance: 500, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_referrals',
        data: { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', treasuryKind: 'referrals', currency: 'EGP', balance: 15, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_operating_expenses',
        data: { id: 'treasury_operating_expenses', name: 'خزنة التشغيل', type: 'treasury', treasuryKind: 'operating_expenses', currency: 'EGP', balance: 75, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_trust',
        data: { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', treasuryKind: 'trust', currency: 'EGP', balance: 170, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_cashback',
        data: { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', currency: 'EGP', balance: 140, controlledBy: 'owner', allowWithdrawal: true },
      },
    ]],
    ['store_wallet_transactions', []],
    ['dealer_wallets', [
      {
        id: 'mw_cashback',
        data: {
          id: 'mw_cashback',
          name: 'محفظة كاش باك التجار',
          type: 'cashback',
          isSystemWallet: true,
          systemType: 'cashback',
          currency: 'EGP',
          balance: 140,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 140,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
      {
        id: 'mw_trust',
        data: {
          id: 'mw_trust',
          name: 'محفظة أمانات التجار',
          type: 'trust',
          isSystemWallet: true,
          systemType: 'trust',
          currency: 'EGP',
          balance: 230,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 230,
          totalWithdrawn: 0,
          status: 'active',
        },
      },
    ]],
    ['dealer_wallet_transactions', []],
    ['customer_notes', []],
    ['dealer_notes', []],
    ['safe_transactions', []],
    ['dealer_safe_transactions', []],
    ['audit_logs', []],
    ['notifications', []],
    ['coupons', []],
    ['competitions', []],
    ['competition_participants', []],
    ['competition_rewards', []],
    ['competition_draws', []],
  ]);

  const kv = new Map<string, any>([
    ['nzm_jkr_cashback', [
      {
        id: 'utx_cust_305_open',
        customerId: 'cust_305',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'رصيد كاش باك افتتاحي 305',
        amount: 100,
        balanceAfter: 100,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'utx_cust_ctrl_open',
        customerId: 'cust_ctrl_305',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'رصيد كاش باك ضابط 305',
        amount: 40,
        balanceAfter: 40,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'utx_cust_ctrl_ref',
        customerId: 'cust_ctrl_305',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة إحالة ضابطة 305',
        amount: 15,
        balanceAfter: 15,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ]],
    ['nzm_jkr_dealer_tx', [
      {
        id: 'dtx_dlr_305_open',
        customerId: 'dlr_305',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'رصيد كاش باك افتتاحي تاجر 305',
        amount: 80,
        balanceAfter: 80,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'dtx_dlr_ctrl_open',
        customerId: 'dlr_ctrl_305',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'رصيد كاش باك ضابط تاجر 305',
        amount: 60,
        balanceAfter: 60,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ]],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  return { tables, kv };
}

function captureSnapshot(db: any) {
  const getW = (id: string) => db.getStoreWallets().find((w: any) => w.id === id);
  const getDW = (id: string) => db.getDealerWallets().find((w: any) => w.id === id);
  const cust = db.getCustomerById('cust_305');
  const custCtrl = db.getCustomerById('cust_ctrl_305');
  const dlr = db.getDealerById('dlr_305');
  const dlrCtrl = db.getDealerById('dlr_ctrl_305');
  const storeTxs = db.getStoreWalletTransactions();
  const unifiedTxs = db.getItem ? [] : [];
  return {
    cust: cust ? { cashbackBalance: money(cust.cashbackBalance), accountBalance: money(cust.accountBalance), balance: money(cust.balance), totalCashbackEarned: money(cust.totalCashbackEarned) } : null,
    custCtrl: custCtrl ? { cashbackBalance: money(custCtrl.cashbackBalance), accountBalance: money(custCtrl.accountBalance), balance: money(custCtrl.balance), referralWalletBalance: money(custCtrl.referralWalletBalance) } : null,
    dlr: dlr ? { cashbackBalance: money(dlr.cashbackBalance), accountBalance: money(dlr.accountBalance), balance: money(dlr.balance), totalCashbackEarned: money(dlr.totalCashbackEarned) } : null,
    dlrCtrl: dlrCtrl ? { cashbackBalance: money(dlrCtrl.cashbackBalance), accountBalance: money(dlrCtrl.accountBalance), balance: money(dlrCtrl.balance) } : null,
    wallets: {
      w_cashback: money(getW('w_cashback')?.balance ?? 0),
      w_trust: money(getW('w_trust')?.balance ?? 0),
      w_profits: money(getW('w_profits')?.balance ?? 0),
      w_referrals: money(getW('w_referrals')?.balance ?? 0),
      w_operating: money(getW('w_operating')?.balance ?? 0),
      w_recv_305: money(getW('w_recv_305')?.balance ?? 0),
      treasury_main: money(getW('treasury_main')?.balance ?? 0),
      treasury_profits: money(getW('treasury_profits')?.balance ?? 0),
      treasury_referrals: money(getW('treasury_referrals')?.balance ?? 0),
      treasury_operating_expenses: money(getW('treasury_operating_expenses')?.balance ?? 0),
      treasury_trust: money(getW('treasury_trust')?.balance ?? 0),
      treasury_cashback: money(getW('treasury_cashback')?.balance ?? 0),
      mw_cashback: money(getDW('mw_cashback')?.balance ?? 0),
      mw_trust: money(getDW('mw_trust')?.balance ?? 0),
    },
    counts: {
      storeWalletTxs: storeTxs.length,
      dealerWalletTxs: db.getDealerWalletTransactions().length,
      unifiedCustomerTxs: db.getUnifiedWalletTransactions().length,
      unifiedDealerTxs: db.getDealerUnifiedWalletTransactions().length,
      auditLogs: db.getAuditLogs().length,
      customerNotes: db.getCustomerNotes('cust_305').length,
      dealerNotes: db.getDealerNotes('dlr_305').length,
      ctrlCustomerNotes: db.getCustomerNotes('cust_ctrl_305').length,
      ctrlDealerNotes: db.getDealerNotes('dlr_ctrl_305').length,
      safeTxs: db.getSafeTransactions().length,
    },
    storeTxs,
    unifiedCustomerTxs: db.getUnifiedWalletTransactions(),
    unifiedDealerTxs: db.getDealerUnifiedWalletTransactions(),
  };
}

describe('Phase 3.05 — تحويل الكاش باك (CustomerCashbackTransferModal)', () => {
  let tmpDir: string;
  let dom: any;
  let w: any;
  let db: any;
  let supabaseStorage: any;
  let store: StoreState;
  let pageErrors: string[] = [];

  const resetEnv = async () => {
    await supabaseStorage.flush().catch(() => {});
    store = createInitialDbSnapshot();
    w.__toasts = [];
    w.__successCalls = [];
    w.__unmountModal();
    await supabaseStorage.resetAndHydrate();
  };

  const flushAndReload = async () => {
    await supabaseStorage.flush();
    const afterLocal = captureSnapshot(db);
    await supabaseStorage.resetAndHydrate();
    const afterReload = captureSnapshot(db);
    return { afterLocal, afterReload };
  };

  const waitForEl = async (selector: string) => {
    for (let i = 0; i < 100; i++) {
      const el = w.document.querySelector(selector);
      if (el) return el;
      await new Promise(r => setTimeout(r, 10));
    }
    return null;
  };

  const setInput = async (el: any, value: string) => {
    const desc = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
    desc?.set?.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 15));
  };

  const flushUi = async (ms = 40) => {
    await new Promise(r => setTimeout(r, ms));
  };

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-305-cb-'));
    const entry = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { CustomerCashbackTransferModal } from './src/modules/customers/CustomerCashbackTransferModal';
      import { db } from './src/database/db';
      import { supabaseStorage } from './src/database/supabaseStorage';

      window.__erp = { db, supabaseStorage };
      window.__mountModal = (props) => {
        if (!window.__modalRoot) window.__modalRoot = createRoot(document.getElementById('modal-root'));
        window.__modalRoot.render(React.createElement(CustomerCashbackTransferModal, props));
      };
      window.__unmountModal = () => {
        if (window.__modalRoot) {
          window.__modalRoot.unmount();
          window.__modalRoot = null;
        }
      };
    `;

    await esbuild.build({
      stdin: { contents: entry, resolveDir: ROOT, loader: 'tsx' },
      bundle: true,
      jsx: 'automatic',
      platform: 'browser',
      format: 'iife',
      outfile: path.join(tmpDir, 'phase3_305.bundle.js'),
      plugins: [
        {
          name: 'p3-305-boundaries',
          setup(b) {
            b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
            b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'auth', namespace: 'mock' }));
            b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'notify', namespace: 'mock' }));
            b.onResolve({ filter: /context\/HistoryContext$/ }, () => ({ path: 'hist', namespace: 'mock' }));
            b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => {
              if (args.path === 'supa') return { contents: 'export const supabase = window.__p3Transport;', loader: 'js' };
              if (args.path === 'auth') return { contents: 'export const useAuth = () => ({ user: window.__user });', loader: 'js' };
              if (args.path === 'notify') return { contents: 'export const useNotifications = () => ({ showToast: (...a) => window.__toasts.push(a) });', loader: 'js' };
              return { contents: 'export const recordUndoableAction = () => {}; export const useHistory = () => ({});', loader: 'js' };
            });
          },
        },
      ],
    });

    const vcon = new VirtualConsole();
    vcon.on('error', (...a: any[]) => pageErrors.push(a.map(String).join(' ')));
    vcon.on('jsdomError', (e: any) => pageErrors.push(String(e)));

    dom = new JSDOM('<html dir="rtl"><body><div id="modal-root"></div></body></html>', {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      url: 'https://test.invalid',
      virtualConsole: vcon,
    });

    w = dom.window;
    w.structuredClone = globalThis.structuredClone;
    w.scrollTo = () => {};
    w.print = () => {};
    w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
    Object.defineProperty(w, 'crypto', { value: crypto.webcrypto, configurable: true });

    store = createInitialDbSnapshot();
    w.__p3Transport = {
      from(table: string) {
        return {
          select() {
            let start = 0;
            let end = Infinity;
            let filterKeys: string[] | null = null;
            const q: any = {
              order() { return q; },
              range(a: number, b: number) { start = a; end = b + 1; return q; },
              in(_col: string, keys: string[]) { filterKeys = keys; return q; },
              then(ok: any, bad: any) {
                let rows: any[] = table === 'system_kv'
                  ? [...store.kv].map(([key, value]) => ({ key, value, updated_at: '2026-12-18T19:00:00.000Z' }))
                  : (store.tables.get(table) || []);
                if (filterKeys && table === 'system_kv') {
                  rows = rows.filter((r: any) => filterKeys!.includes(r.key));
                }
                return Promise.resolve({ data: structuredClone(rows.slice(start, end)), error: null }).then(ok, bad);
              },
            };
            return q;
          },
          upsert(rows: any[]) {
            for (const r of rows) {
              if (table === 'system_kv') {
                store.kv.set(r.key, structuredClone(r.value));
              } else {
                const list = store.tables.get(table) || [];
                const idx = list.findIndex((x: any) => x.id === r.id);
                if (idx >= 0) list[idx] = { id: r.id, data: structuredClone(r.data) };
                else list.push({ id: r.id, data: structuredClone(r.data) });
                store.tables.set(table, list);
              }
            }
            return Promise.resolve({ error: null });
          },
          delete() {
            return {
              in(_col: string, ids: string[]) {
                const list = store.tables.get(table) || [];
                store.tables.set(table, list.filter((x: any) => !ids.includes(x.id)));
                return Promise.resolve({ error: null });
              },
            };
          },
        };
      },
      channel() { return { on() { return this; }, subscribe() { return this; } }; },
      removeChannel: async () => {},
      auth: {
        getSession: async () => ({ data: { session: { access_token: 'tok_305' } } }),
        signOut: async () => {},
      },
      async rpc(_fnName: string, args: any) {
        for (const c of args.p_changes || []) {
          if (c.table === 'system_kv') {
            if (c.after === null) store.kv.delete(c.id);
            else store.kv.set(c.id, structuredClone(c.after));
            continue;
          }
          const list = store.tables.get(c.table) || [];
          const idx = list.findIndex((r: any) => r.id === c.id);
          if (c.after === null) {
            if (idx >= 0) list.splice(idx, 1);
          } else if (idx >= 0) {
            list[idx] = { id: c.id, data: structuredClone(c.after) };
          } else {
            list.push({ id: c.id, data: structuredClone(c.after) });
          }
          store.tables.set(c.table, list);
        }
        return { data: { committedAt: '2026-12-18T19:45:00.000Z' }, error: null };
      },
    };

    w.__user = {
      id: 'usr_fin_305',
      role: 'admin',
      fullName: 'مسؤول المالية 305',
      username: 'fin_305',
      permissions: ['customers', 'dealers', 'wallets'],
    };
    w.__toasts = [];
    w.__successCalls = [];

    w.eval(fs.readFileSync(path.join(tmpDir, 'phase3_305.bundle.js'), 'utf8'));
    db = w.__erp.db;
    supabaseStorage = w.__erp.supabaseStorage;
  });

  after(() => {
    w?.__unmountModal?.();
    dom?.window?.close?.();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const assertControlAccountsUnchanged = (before: any, after: any, label: string) => {
    assert.deepEqual(after.custCtrl, before.custCtrl, `${label}: control customer must be unchanged`);
    assert.deepEqual(after.dlrCtrl, before.dlrCtrl, `${label}: control dealer must be unchanged`);
    assert.equal(after.wallets.w_profits, before.wallets.w_profits, `${label}: w_profits must be unchanged`);
    assert.equal(after.wallets.w_referrals, before.wallets.w_referrals, `${label}: w_referrals must be unchanged`);
    assert.equal(after.wallets.w_operating, before.wallets.w_operating, `${label}: w_operating must be unchanged`);
    assert.equal(after.wallets.w_recv_305, before.wallets.w_recv_305, `${label}: w_recv_305 must be unchanged`);
    assert.equal(after.wallets.treasury_main, before.wallets.treasury_main, `${label}: treasury_main must be unchanged (no implicit cash withdrawal)`);
    assert.equal(after.wallets.treasury_profits, before.wallets.treasury_profits, `${label}: treasury_profits must be unchanged`);
    assert.equal(after.wallets.treasury_referrals, before.wallets.treasury_referrals, `${label}: treasury_referrals must be unchanged`);
    assert.equal(after.wallets.treasury_operating_expenses, before.wallets.treasury_operating_expenses, `${label}: treasury_operating_expenses must be unchanged`);
    assert.equal(after.wallets.treasury_trust, before.wallets.treasury_trust, `${label}: treasury_trust must be unchanged`);
    assert.equal(after.wallets.treasury_cashback, before.wallets.treasury_cashback, `${label}: treasury_cashback must be unchanged`);
    assert.equal(after.counts.ctrlCustomerNotes, before.counts.ctrlCustomerNotes, `${label}: control customer notes must be 0 delta`);
    assert.equal(after.counts.ctrlDealerNotes, before.counts.ctrlDealerNotes, `${label}: control dealer notes must be 0 delta`);
    assert.equal(after.counts.safeTxs, before.counts.safeTxs, `${label}: safe_transactions must be 0 delta (no cash movement)`);
  };

  it('1) تحويل قيمة محددة للعميل (25.00 ج) مع التحقق قبل الحفظ وبعد resetAndHydrate', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const customer = db.getCustomerById('cust_305');

    w.__mountModal({
      isOpen: true,
      onClose: () => {},
      customer,
      partyType: 'customer',
      onSuccess: (t: string, a: number) => w.__successCalls.push({ t, a }),
    });
    await flushUi();

    const numInput = await waitForEl('input[inputmode="decimal"]');
    assert.ok(numInput, 'Amount input must exist');
    await setInput(numInput, '25');

    const form = w.document.querySelector('form');
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(120);

    const { afterLocal, afterReload } = await flushAndReload();

    for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
      assert.equal(snap.cust!.cashbackBalance, 75, `${label}: cashbackBalance 100 -> 75`);
      assert.equal(snap.cust!.accountBalance, 75, `${label}: accountBalance 50 -> 75`);
      assert.equal(snap.cust!.balance, 75, `${label}: balance 50 -> 75`);
      assert.equal(snap.wallets.w_cashback, 115, `${label}: w_cashback 140 -> 115`);
      assert.equal(snap.wallets.w_trust, 195, `${label}: w_trust 170 -> 195`);
      assert.equal(snap.wallets.mw_cashback, 140, `${label}: mw_cashback untouched`);
      assert.equal(snap.wallets.mw_trust, 230, `${label}: mw_trust untouched`);
      assert.deepEqual(snap.dlr, beforeSnap.dlr, `${label}: participating dealer untouched`);
      assert.equal(snap.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs, 2, `${label}: exactly 2 unified txs (redeemed + earned)`);
      assert.equal(snap.counts.unifiedDealerTxs - beforeSnap.counts.unifiedDealerTxs, 0, `${label}: 0 dealer unified txs`);
      assert.equal(snap.counts.storeWalletTxs - beforeSnap.counts.storeWalletTxs, 1, `${label}: 1 w_cashback audit withdrawal tx`);
      assert.equal(snap.counts.auditLogs - beforeSnap.counts.auditLogs, 1, `${label}: 1 audit log`);
      assert.equal(snap.counts.customerNotes - beforeSnap.counts.customerNotes, 1, `${label}: 1 customer note`);
      assertControlAccountsUnchanged(beforeSnap, snap, label);
    }

    assert.equal(w.__successCalls.length, 1);
    assert.equal(w.__successCalls[0].a, 25);
    assert.match(w.__successCalls[0].t, /^CBT-\d{6}$/);
    const cbtTxs = afterReload.unifiedCustomerTxs.filter((t: any) => t.orderNumber === w.__successCalls[0].t);
    assert.equal(cbtTxs.length, 2);
    assert.ok(cbtTxs.some((t: any) => t.walletType === 'cashback' && t.type === 'redeemed' && money(t.amount) === 25 && money(t.balanceAfter) === 75));
    assert.ok(cbtTxs.some((t: any) => t.walletType === 'account_balance' && t.type === 'earned' && money(t.amount) === 25 && money(t.balanceAfter) === 75));
  });

  it('2) تحويل نسبة من الرصيد المتاح (زر 50% -> 50.00 ج)', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const customer = db.getCustomerById('cust_305');

    w.__mountModal({ isOpen: true, onClose: () => {}, customer, partyType: 'customer' });
    await flushUi();

    const pct50Btn = [...w.document.querySelectorAll('button')].find((b: any) => b.textContent?.trim() === '50%');
    assert.ok(pct50Btn, '50% button must exist');
    pct50Btn.click();
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    assert.equal(Number(numInput.value), 50, '50% button should set input to 50');

    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(120);

    const { afterLocal, afterReload } = await flushAndReload();

    for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
      assert.equal(snap.cust!.cashbackBalance, 50, `${label}: cashbackBalance 100 -> 50`);
      assert.equal(snap.cust!.accountBalance, 100, `${label}: accountBalance 50 -> 100`);
      assert.equal(snap.wallets.w_cashback, 90, `${label}: w_cashback 140 -> 90`);
      assert.equal(snap.wallets.w_trust, 220, `${label}: w_trust 170 -> 220`);
      assert.equal(snap.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs, 2);
      assert.equal(snap.counts.storeWalletTxs - beforeSnap.counts.storeWalletTxs, 1);
      assertControlAccountsUnchanged(beforeSnap, snap, label);
    }
  });

  it('3) تحويل كامل حد الرصيد المتاح (زر الكل 100% -> 100.00 ج)', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const customer = db.getCustomerById('cust_305');

    w.__mountModal({ isOpen: true, onClose: () => {}, customer, partyType: 'customer' });
    await flushUi();

    const pct100Btn = [...w.document.querySelectorAll('button')].find((b: any) => b.textContent?.includes('الكل') || b.textContent?.includes('100%'));
    assert.ok(pct100Btn, `100% button must exist | buttons=${[...w.document.querySelectorAll('button')].map((b: any) => b.textContent?.trim()).join(', ')} | errors=${pageErrors.join('; ')}`);
    pct100Btn.click();
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    assert.equal(Number(numInput.value), 100, '100% button should set input to 100');

    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(120);

    const { afterLocal, afterReload } = await flushAndReload();

    for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
      assert.equal(snap.cust!.cashbackBalance, 0, `${label}: cashbackBalance 100 -> 0`);
      assert.equal(snap.cust!.accountBalance, 150, `${label}: accountBalance 50 -> 150`);
      assert.equal(snap.wallets.w_cashback, 40, `${label}: w_cashback 140 -> 40`);
      assert.equal(snap.wallets.w_trust, 270, `${label}: w_trust 170 -> 270`);
      assert.equal(snap.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs, 2);
      assert.equal(snap.counts.storeWalletTxs - beforeSnap.counts.storeWalletTxs, 1);
      assertControlAccountsUnchanged(beforeSnap, snap, label);
    }
  });

  it('4) رفض تجاوز الرصيد المتاح (100.01) والقيم الصفرية والسالبة دون إضافة أي قيد', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const customer = db.getCustomerById('cust_305');

    w.__mountModal({ isOpen: true, onClose: () => {}, customer, partyType: 'customer' });
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    const form = w.document.querySelector('form');

    for (const invalidVal of ['100.01', '250', '0', '-15']) {
      await setInput(numInput, invalidVal);
      const submitBtn = [...w.document.querySelectorAll('button[type="submit"]')][0];
      assert.equal(submitBtn.disabled, true, `Submit button must be disabled for value=${invalidVal}`);

      // Also dispatch submit directly to test handleConfirmTransfer guard itself
      form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      await flushUi(50);
    }

    const errorToasts = w.__toasts.filter((t: any[]) => t[0] === 'error');
    assert.equal(errorToasts.length, 4, 'Should emit error toast for all 4 rejected submissions');

    const { afterLocal, afterReload } = await flushAndReload();

    for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
      assert.deepEqual(snap.cust, beforeSnap.cust, `${label}: customer balances untouched`);
      assert.deepEqual(snap.dlr, beforeSnap.dlr, `${label}: dealer balances untouched`);
      assert.deepEqual(snap.wallets, beforeSnap.wallets, `${label}: all wallets untouched`);
      assert.deepEqual(snap.counts, beforeSnap.counts, `${label}: zero entries added on rejection`);
    }
  });

  it('5) تحويل قيمة محددة للتاجر (30.00 ج) مع التوجيه إلى mw_cashback وعزل قسم العملاء', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const dealer = db.getDealerById('dlr_305');

    w.__mountModal({
      isOpen: true,
      onClose: () => {},
      dealer,
      partyType: 'dealer',
      onSuccess: (t: string, a: number) => w.__successCalls.push({ t, a }),
    });
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    await setInput(numInput, '30');

    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(120);

    const { afterLocal, afterReload } = await flushAndReload();

    for (const [label, snap] of [['afterLocal', afterLocal], ['afterReload', afterReload]] as const) {
      assert.equal(snap.dlr!.cashbackBalance, 50, `${label}: dealer cashbackBalance 80 -> 50`);
      assert.equal(snap.dlr!.accountBalance, 60, `${label}: dealer accountBalance 30 -> 60`);
      assert.equal(snap.dlr!.balance, 60, `${label}: dealer balance 30 -> 60`);
      assert.equal(snap.wallets.mw_cashback, 110, `${label}: mw_cashback 140 -> 110`);
      assert.equal(snap.wallets.mw_trust, 260, `${label}: mw_trust 230 -> 260`);
      assert.equal(snap.wallets.w_cashback, 140, `${label}: w_cashback untouched`);
      assert.equal(snap.wallets.w_trust, 170, `${label}: w_trust untouched`);
      assert.deepEqual(snap.cust, beforeSnap.cust, `${label}: retail customer untouched`);
      assert.equal(snap.counts.unifiedDealerTxs - beforeSnap.counts.unifiedDealerTxs, 2, `${label}: 2 dealer unified txs`);
      assert.equal(snap.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs, 0, `${label}: 0 customer unified txs`);
      assert.equal(snap.counts.storeWalletTxs - beforeSnap.counts.storeWalletTxs, 1, `${label}: 1 mw_cashback audit withdrawal tx`);
      assert.equal(snap.counts.dealerNotes - beforeSnap.counts.dealerNotes, 1, `${label}: 1 dealer note`);
      assert.equal(snap.counts.customerNotes - beforeSnap.counts.customerNotes, 0, `${label}: 0 customer notes`);
      assertControlAccountsUnchanged(beforeSnap, snap, label);
    }
  });

  it('6) إعادة الضغط / الإرسال المزدوج السريع للعميل (25.00 ج) — يجب منع التكرار والحفاظ على توازن الدفتر', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const customer = db.getCustomerById('cust_305');

    w.__mountModal({
      isOpen: true,
      onClose: () => {},
      customer,
      partyType: 'customer',
      onSuccess: (t: string, a: number) => w.__successCalls.push({ t, a }),
    });
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    await setInput(numInput, '25');

    const form = w.document.querySelector('form');
    // Simulate rapid double-click / double submit before React re-renders the receipt view
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(150);

    const { afterLocal, afterReload } = await flushAndReload();

    assert.equal(
      afterReload.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs,
      2,
      `Duplicate submit must create only 2 unified wallet txs (1 redeemed + 1 earned), actual delta=${afterReload.counts.unifiedCustomerTxs - beforeSnap.counts.unifiedCustomerTxs} | calls=${w.__successCalls.length} | cashback=${afterReload.cust!.cashbackBalance} | accountBalance=${afterReload.cust!.accountBalance}`
    );
    assert.equal(afterReload.cust!.cashbackBalance, 75, 'Customer cashbackBalance must be 75.00 after double-submit of 25.00');
    assert.equal(afterReload.cust!.accountBalance, 75, 'Customer accountBalance must be 75.00 after double-submit of 25.00');
    assert.equal(
      money(afterLocal.cust!.cashbackBalance + afterLocal.cust!.accountBalance),
      money(beforeSnap.cust!.cashbackBalance + beforeSnap.cust!.accountBalance),
      'Total customer rights (cashback + accountBalance) must stay conserved'
    );
  });

  it('7) إعادة الضغط / الإرسال المزدوج السريع للتاجر (30.00 ج) — يجب منع التكرار والحفاظ على توازن الدفتر', async () => {
    await resetEnv();
    const beforeSnap = captureSnapshot(db);
    const dealer = db.getDealerById('dlr_305');

    w.__mountModal({
      isOpen: true,
      onClose: () => {},
      dealer,
      partyType: 'dealer',
      onSuccess: (t: string, a: number) => w.__successCalls.push({ t, a }),
    });
    await flushUi();

    const numInput = w.document.querySelector('input[inputmode="decimal"]');
    await setInput(numInput, '30');

    const form = w.document.querySelector('form');
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(150);

    const { afterReload } = await flushAndReload();

    assert.equal(
      afterReload.counts.unifiedDealerTxs - beforeSnap.counts.unifiedDealerTxs,
      2,
      `Duplicate submit must create only 2 dealer unified wallet txs (1 redeemed + 1 earned), actual delta=${afterReload.counts.unifiedDealerTxs - beforeSnap.counts.unifiedDealerTxs} | calls=${w.__successCalls.length} | cashback=${afterReload.dlr!.cashbackBalance} | accountBalance=${afterReload.dlr!.accountBalance}`
    );
    assert.equal(afterReload.dlr!.cashbackBalance, 50, 'Dealer cashbackBalance must be 50.00 after double-submit of 30.00');
    assert.equal(afterReload.dlr!.accountBalance, 60, 'Dealer accountBalance must be 60.00 after double-submit of 30.00');
  });
});
