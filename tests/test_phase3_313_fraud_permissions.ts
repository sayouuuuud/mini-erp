import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const WORK_DIR = process.cwd();
const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const ADMIN = { id: 'qa-admin-313', name: 'QA Admin', fullName: 'QA Admin', role: 'admin' };
const OWNER = { id: 'qa-owner-313', name: 'QA Owner', fullName: 'QA Owner', role: 'owner' };
const EMPLOYEE = {
  id: 'qa-emp-313',
  name: 'QA Employee',
  fullName: 'QA Employee',
  role: 'employee',
  permissions: ['view', 'add', 'edit']
};

const WAL = 'jkr_wallets_v2';
const LOT = 'jkr_wallet_lots_v2';
const CONS = 'jkr_wallet_consumptions_v2';
const TX = 'jkr_wallet_transactions_v2';

interface TableRow {
  id: string;
  data: any;
}

function createInMemorySupabase() {
  const tables = new Map<string, TableRow[]>();
  const kv = new Map<string, any>();
  const rpcCalls: any[] = [];

  const transport = {
    from(table: string) {
      return {
        select() {
          let start = 0;
          let end = Infinity;
          let inCol: string | null = null;
          let inVals: Set<string> | null = null;
          const q: any = {
            order() {
              return q;
            },
            range(a: number, b: number) {
              start = a;
              end = b + 1;
              return q;
            },
            in(col: string, vals: string[]) {
              inCol = col;
              inVals = new Set(vals.map(String));
              return q;
            },
            then(ok: any, bad: any) {
              let source: any[] =
                table === 'system_kv'
                  ? [...kv].map(([key, value]) => ({ key, value }))
                  : tables.get(table) || [];
              if (inCol && inVals) {
                source = source.filter(row => inVals!.has(String(row[inCol!])));
              }
              return Promise.resolve({
                data: structuredClone(source.slice(start, end)),
                error: null
              }).then(ok, bad);
            }
          };
          return q;
        }
      };
    },
    channel() {
      return {
        on() {
          return this;
        },
        subscribe() {
          return this;
        }
      };
    },
    removeChannel: async () => {},
    async rpc(_name: string, args: any) {
      rpcCalls.push(structuredClone(args));
      for (const c of args.p_changes || []) {
        if (c.table === 'system_kv') {
          if (c.after === null) kv.delete(c.id);
          else kv.set(c.id, structuredClone(c.after));
          continue;
        }
        const rows = tables.get(c.table) || [];
        const index = rows.findIndex(r => r.id === c.id);
        if (c.after === null) {
          if (index >= 0) rows.splice(index, 1);
        } else if (index >= 0) {
          rows[index] = { id: c.id, data: structuredClone(c.after) };
        } else {
          rows.push({ id: c.id, data: structuredClone(c.after) });
        }
        tables.set(c.table, rows);
      }
      return { data: { committedAt: new Date().toISOString() }, error: null };
    }
  };

  return {
    tables,
    kv,
    rpcCalls,
    transport,
    reset() {
      tables.clear();
      kv.clear();
      rpcCalls.length = 0;
    }
  };
}

async function createIsolatedHarness() {
  const mem = createInMemorySupabase();
  (globalThis as any).__p313Transport = mem.transport;

  const legacy = new Map<string, string>();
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
    throw new Error('NETWORK_DISABLED_FOR_PHASE3_313');
  };

  const result = await esbuild.build({
    stdin: {
      contents: `
        export { db, STORAGE_KEYS } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { JKRWalletEngine } from './src/services/financial/jkrWalletEngine';
        export { initialSettings } from './src/database/seedData';
        export { initialExchangeRate, initialCustomerModuleSettings } from './src/database/seedTopUp';
      `,
      resolveDir: WORK_DIR
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'in-memory-supabase-313',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({
            path: 'mock-supabase',
            namespace: 'p313-mock'
          }));
          b.onLoad({ filter: /.*/, namespace: 'p313-mock' }, () => ({
            contents: 'export const supabase = globalThis.__p313Transport;'
          }));
        }
      }
    ]
  });

  const modPath = path.join(WORK_DIR, '.p313-harness.cjs');
  const mod = new Module(modPath);
  mod.filename = modPath;
  (mod as any).paths = (Module as any)._nodeModulePaths(WORK_DIR);
  (mod as any)._compile(result.outputFiles[0].text, modPath);

  const {
    db,
    STORAGE_KEYS: K,
    supabaseStorage,
    JKRWalletEngine,
    initialSettings,
    initialExchangeRate,
    initialCustomerModuleSettings
  } = mod.exports;

  const persist = async () => {
    await supabaseStorage.flush();
    await supabaseStorage.resetAndHydrate();
  };

  const snapshotDbState = (includeAuditLogs = true) => {
    const keys = Object.values(K) as string[];
    const out: Record<string, any> = {};
    for (const k of keys) {
      if (k.includes('wallet_lock')) continue;
      if (!includeAuditLogs && k === K.AUDIT_LOGS) continue;
      out[k] = structuredClone(supabaseStorage.getItem(k, []));
    }
    return JSON.stringify(out);
  };

  const seedBaseline = async () => {
    mem.reset();
    legacy.clear();
    await supabaseStorage.resetAndHydrate();
    for (const key of Object.values(K) as string[]) {
      supabaseStorage.setItem(key, []);
    }
    const nowIso = new Date().toISOString();

    supabaseStorage.setItem(K.SETTINGS, { ...initialSettings, vaultInitialBalance: 0 });
    supabaseStorage.setItem(K.EXCHANGE_RATE, initialExchangeRate);
    supabaseStorage.setItem(K.CUSTOMER_MODULE_SETTINGS, initialCustomerModuleSettings);
    supabaseStorage.setItem(K.USERS, [
      { ...ADMIN, isActive: true, permissions: ['view', 'add', 'edit', 'delete', 'manage_finance', 'manage_users'], createdAt: nowIso },
      { ...OWNER, isActive: true, permissions: ['view', 'add', 'edit', 'delete', 'manage_finance', 'manage_users'], createdAt: nowIso },
      { ...EMPLOYEE, isActive: true, createdAt: nowIso }
    ]);

    // Customers: primary buyer, unrelated control customer, referrer
    supabaseStorage.setItem(K.CUSTOMERS, [
      {
        id: 'c_buyer',
        name: 'عميل شراء اختباري',
        phone: '01000000101',
        status: 'active',
        profileType: 'regular',
        cashbackBalance: 0,
        referralWalletBalance: 0,
        accountBalance: 0,
        balance: 0,
        totalSpent: 0,
        totalOrders: 0,
        createdAt: nowIso
      },
      {
        id: 'c_other',
        name: 'عميل ضابط غير معني',
        phone: '01000000199',
        status: 'active',
        profileType: 'regular',
        cashbackBalance: 75,
        referralWalletBalance: 40,
        accountBalance: 120,
        balance: 120,
        totalSpent: 300,
        totalOrders: 1,
        createdAt: nowIso
      },
      {
        id: 'c_ref',
        name: 'مُحيل اختباري',
        phone: '01000000103',
        status: 'active',
        profileType: 'regular',
        cashbackBalance: 0,
        referralWalletBalance: 35,
        accountBalance: 0,
        balance: 0,
        totalSpent: 0,
        totalOrders: 0,
        createdAt: nowIso
      }
    ]);

    // Dealer control with SAME display ticketNumber as a customer ticket to verify ID isolation
    supabaseStorage.setItem(K.DEALERS, [
      {
        id: 'd_other',
        name: 'تاجر ضابط غير معني',
        phone: '01000000101',
        status: 'active',
        profileType: 'dealer',
        cashbackBalance: 60,
        referralWalletBalance: 20,
        accountBalance: 90,
        balance: 90,
        totalSpent: 400,
        totalOrders: 1,
        createdAt: nowIso
      }
    ]);
    supabaseStorage.setItem(K.DEALER_TICKETS, [
      {
        id: 'dt_other_313',
        ticketNumber: 'TKT-313-FRAUD', // intentionally collides on display number
        department: 'dealers',
        customerId: 'd_other',
        customerName: 'تاجر ضابط غير معني',
        customerPhone: '01000000101',
        status: 'completed',
        stockDeducted: true,
        totalProductsAmount: 400,
        requiredAmount: 400,
        receivedAmount: 400,
        totalCostAmount: 300,
        netProfit: 80,
        fixedCostAmount: 10,
        cashbackEarned: 5,
        referralCommissionEarned: 5,
        createdAt: nowIso
      }
    ]);
    supabaseStorage.setItem(K.DEALER_TRANSACTIONS, [
      {
        id: 'dtx_cb_other',
        customerId: 'd_other',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'كاش باك تاجر ضابط',
        amount: 60,
        balanceAfter: 60,
        createdAt: nowIso
      },
      {
        id: 'dtx_ref_other',
        customerId: 'd_other',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة تاجر ضابط',
        amount: 20,
        balanceAfter: 20,
        createdAt: nowIso
      }
    ]);

    // Store wallets: main receiving wallet + unrelated control wallet
    supabaseStorage.setItem(K.STORE_WALLETS, [
      {
        id: 'cash_main',
        name: 'محفظة الاستقبال الرئيسية',
        type: 'operating',
        currency: 'EGP',
        balance: 6500,
        dailyIncome: 1500,
        monthlyIncome: 1500,
        totalReceived: 6500,
        allowWithdrawal: true,
        numbers: [
          {
            id: 'line_main',
            phoneNumber: '01000000002',
            currentBalance: 6500,
            dailyReceived: 1500,
            monthlyReceived: 1500,
            totalReceived: 6500,
            dailySent: 15,
            monthlySent: 25,
            totalSent: 35,
            operationsCount: 4,
            status: 'active',
            isPrimary: true,
            dailyLimit: 1000000,
            monthlyLimit: 1000000
          }
        ],
        createdAt: nowIso
      },
      {
        id: 'cash_other',
        name: 'محفظة ضابطة غير معنية',
        type: 'operating',
        currency: 'EGP',
        balance: 3000,
        dailyIncome: 400,
        monthlyIncome: 800,
        totalReceived: 1200,
        allowWithdrawal: true,
        numbers: [
          {
            id: 'line_other',
            phoneNumber: '01000000009',
            currentBalance: 3000,
            dailyReceived: 400,
            monthlyReceived: 800,
            totalReceived: 1200,
            dailySent: 0,
            monthlySent: 0,
            totalSent: 0,
            operationsCount: 2,
            status: 'active',
            isPrimary: true,
            dailyLimit: 1000000,
            monthlyLimit: 1000000
          }
        ],
        createdAt: nowIso
      }
    ]);

    // Inventory sub-wallet and FIFO lot
    supabaseStorage.setItem(WAL, [
      {
        id: 'FAZER',
        name: 'FAZER',
        type: 'SUB',
        currency: 'USD',
        pointType: 'Free Fire',
        pointsBalance: 200,
        balanceEGP: 0,
        balanceUSD: 0,
        status: 'ACTIVE',
        isActive: true,
        safetyLimit: -500,
        createdAt: nowIso
      }
    ]);
    supabaseStorage.setItem(LOT, [
      {
        id: 'lot_313',
        walletId: 'FAZER',
        lotNumber: 'lot_313',
        initialQuantity: 200,
        remainingQuantity: 200,
        unitCostEGP: 50,
        unitCostUSD: 1,
        currencyOrPoints: 'POINTS',
        totalCostEGP: 10000,
        totalCostUSD: 200,
        createdAt: nowIso,
        purchaseDate: nowIso
      }
    ]);
    supabaseStorage.setItem(TX, [
      {
        id: 'dep_313',
        walletId: 'FAZER',
        transactionType: 'DEPOSIT',
        quantityIn: 200,
        balanceAfter: 200,
        amountEGP: 10000,
        createdAt: nowIso
      }
    ]);
    supabaseStorage.setItem(CONS, []);

    // Consume stock for legitimate sale (6 pts = 300 EGP) and fraud sale (12 pts = 600 EGP)
    JKRWalletEngine.consumeSubWalletPoints('t_legit_313', 'FAZER', 6, ADMIN);
    JKRWalletEngine.consumeSubWalletPoints('t_fraud_313', 'FAZER', 12, ADMIN);

    const tLegit = {
      id: 't_legit_313',
      ticketNumber: 'TKT-313-LEGIT',
      department: 'customers',
      customerId: 'c_buyer',
      customerName: 'عميل شراء اختباري',
      customerPhone: '01000000101',
      status: 'completed',
      stockDeducted: true,
      totalProductsAmount: 500,
      requiredAmount: 500,
      receivedAmount: 500,
      totalCostAmount: 300,
      costPrice: 300,
      fixedCostAmount: 10,
      cashbackEarned: 20,
      referralCommissionEarned: 10,
      netProfit: 160,
      totalProfitMargin: 160,
      paymentWalletId: 'cash_main',
      paymentWalletNumberId: 'line_main',
      paymentReceivedPhone: '01000000002',
      items: [{ productId: 'p1', productName: 'باقة 1', quantity: 1, consumedWalletId: 'FAZER', consumedPoints: 6 }],
      createdAt: nowIso
    };

    const tFraud = {
      id: 't_fraud_313',
      ticketNumber: 'TKT-313-FRAUD',
      department: 'customers',
      customerId: 'c_buyer',
      customerName: 'عميل شراء اختباري',
      customerPhone: '01000000101',
      status: 'completed',
      stockDeducted: true,
      totalProductsAmount: 1000,
      requiredAmount: 1000,
      receivedAmount: 1000,
      totalCostAmount: 600,
      costPrice: 600,
      fixedCostAmount: 15,
      cashbackEarned: 50,
      referralCommissionEarned: 25,
      netProfit: 310,
      totalProfitMargin: 310,
      paymentWalletId: 'cash_main',
      paymentWalletNumberId: 'line_main',
      paymentReceivedPhone: '01000000002',
      items: [{ productId: 'p2', productName: 'باقة 2', quantity: 1, consumedWalletId: 'FAZER', consumedPoints: 12 }],
      createdAt: nowIso
    };

    supabaseStorage.setItem(K.TICKETS, [tLegit, tFraud]);

    supabaseStorage.setItem(K.STORE_WALLET_TRANSACTIONS, [
      {
        id: 'rcpt_legit_313',
        walletId: 'cash_main',
        walletName: 'محفظة الاستقبال الرئيسية',
        type: 'deposit',
        amount: 500,
        currency: 'EGP',
        balanceBefore: 5000,
        balanceAfter: 5500,
        sourceType: 'ticket',
        sourceTicketId: tLegit.id,
        sourceTicketNumber: tLegit.ticketNumber,
        walletNumberId: 'line_main',
        receivingPhoneNumber: '01000000002',
        createdAt: nowIso
      },
      {
        id: 'rcpt_fraud_313',
        walletId: 'cash_main',
        walletName: 'محفظة الاستقبال الرئيسية',
        type: 'deposit',
        amount: 1000,
        currency: 'EGP',
        balanceBefore: 5500,
        balanceAfter: 6500,
        sourceType: 'ticket',
        sourceTicketId: tFraud.id,
        sourceTicketNumber: tFraud.ticketNumber,
        walletNumberId: 'line_main',
        receivingPhoneNumber: '01000000002',
        createdAt: nowIso
      },
      {
        id: 'rcpt_other_313',
        walletId: 'cash_other',
        walletName: 'محفظة ضابطة غير معنية',
        type: 'deposit',
        amount: 400,
        currency: 'EGP',
        balanceBefore: 2600,
        balanceAfter: 3000,
        sourceType: 'manual',
        walletNumberId: 'line_other',
        receivingPhoneNumber: '01000000009',
        createdAt: nowIso
      }
    ]);

    supabaseStorage.setItem(K.CASHBACK, [
      {
        id: 'cb_other_313',
        customerId: 'c_other',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'كاش باك ضابط غير معني',
        amount: 75,
        balanceAfter: 75,
        createdAt: nowIso
      },
      {
        id: 'ref_other_313',
        customerId: 'c_other',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة إحالة ضابطة',
        amount: 40,
        balanceAfter: 40,
        createdAt: nowIso
      },
      {
        id: 'cb_legit_313',
        customerId: 'c_buyer',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'كاش باك التذكرة السليمة',
        amount: 20,
        balanceAfter: 20,
        orderNumber: tLegit.ticketNumber,
        createdAt: nowIso
      },
      {
        id: 'ref_legit_313',
        customerId: 'c_ref',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة التذكرة السليمة',
        amount: 10,
        balanceAfter: 10,
        orderNumber: tLegit.ticketNumber,
        createdAt: nowIso
      },
      {
        id: 'cb_fraud_313',
        customerId: 'c_buyer',
        walletType: 'cashback',
        type: 'earned',
        operationName: 'كاش باك التذكرة الاحتيالية',
        amount: 50,
        balanceAfter: 70,
        orderNumber: tFraud.ticketNumber,
        createdAt: nowIso
      },
      {
        id: 'ref_fraud_313',
        customerId: 'c_ref',
        walletType: 'referral',
        type: 'commission',
        operationName: 'عمولة التذكرة الاحتيالية',
        amount: 25,
        balanceAfter: 35,
        orderNumber: tFraud.ticketNumber,
        createdAt: nowIso
      }
    ]);

    supabaseStorage.setItem(K.REFERRALS, [
      {
        id: 'rel_313',
        referredCustomerId: 'c_buyer',
        referrerCustomerId: 'c_ref',
        totalCommissionFromReferral: 35,
        totalSpentByReferred: 1500,
        ticketsCountByReferred: 2,
        hasMadeFirstOrder: true
      }
    ]);

    await persist();
    return { tLegit, tFraud };
  };

  const goodsSnapshot = () =>
    JSON.stringify([
      supabaseStorage.getItem(WAL, []),
      supabaseStorage.getItem(LOT, []),
      supabaseStorage.getItem(CONS, []),
      supabaseStorage.getItem(TX, [])
    ]);

  const unrelatedSnapshot = () => {
    const wallets = db.getStoreWallets();
    const otherWallet = wallets.find((w: any) => w.id === 'cash_other');
    const otherWalletTxs = db.getStoreWalletTransactions('cash_other');
    const otherCustomer = db.getCustomers(true).find((c: any) => c.id === 'c_other');
    const otherDealer = db.getDealers(true).find((d: any) => d.id === 'd_other');
    const otherDealerTickets = db.getDealerTickets();
    const otherDealerTxs = supabaseStorage.getItem(K.DEALER_TRANSACTIONS, []);
    return {
      otherWalletBalance: otherWallet?.balance,
      otherLine: otherWallet?.numbers?.[0],
      otherWalletTxIds: otherWalletTxs.map((t: any) => t.id),
      otherCustomerCb: otherCustomer?.cashbackBalance,
      otherCustomerRef: otherCustomer?.referralWalletBalance,
      otherCustomerTrust: otherCustomer?.accountBalance,
      otherDealerCb: otherDealer?.cashbackBalance,
      otherDealerRef: otherDealer?.referralWalletBalance,
      otherDealerTrust: otherDealer?.accountBalance,
      otherDealerTickets,
      otherDealerTxs
    };
  };

  return {
    db,
    K,
    supabaseStorage,
    mem,
    persist,
    seedBaseline,
    snapshotDbState,
    goodsSnapshot,
    unrelatedSnapshot
  };
}

function walletBalance(db: any, id: string): number {
  return money(Number(db.getStoreWallets().find((w: any) => w.id === id)?.balance ?? 0));
}

async function renderProblemModal({
  user,
  ticket,
  initialTab,
  dbMock
}: {
  user: any;
  ticket: any;
  initialTab: 'problem' | 'fraud';
  dbMock?: any;
}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.test' });
  const prevWindow = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevNav = (globalThis as any).navigator;
  const prevLs = (globalThis as any).localStorage;
  const prevEv = (globalThis as any).Event;
  const prevCE = (globalThis as any).CustomEvent;
  const prevAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true
  });
  (dom.window as any).scrollTo = () => {};

  const toasts: any[] = [];
  let closed = 0;
  let updated = 0;
  const updateCalls: any[] = [];

  (globalThis as any).__p313FraudUI = {
    user,
    toast: (...args: any[]) => toasts.push(args),
    db: dbMock || {
      getStoreWallets: () => [{ id: 'cash_main', name: 'main', type: 'operating', balance: 5000 }],
      markTicketFraud: async () => ({ success: false, message: 'denied' }),
      updateTicketStatus: (...args: any[]) => {
        updateCalls.push(args);
        return { success: false, message: 'حالة الاحتيال لا تُعدّل' };
      },
      resolveTicketProblem: () => ({ success: false, message: 'denied' })
    }
  };

  const build = await esbuild.build({
    stdin: {
      contents: `
        export { TicketProblemModal } from './src/modules/tickets/TicketProblemModal';
        export { default as React, act } from 'react';
        export { createRoot } from 'react-dom/client';
      `,
      resolveDir: WORK_DIR
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'isolated-fraud-ui-313',
        setup(b) {
          b.onResolve({ filter: /database\/db$/ }, () => ({ path: 'db', namespace: 'mock-313' }));
          b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'auth', namespace: 'mock-313' }));
          b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'notify', namespace: 'mock-313' }));
          b.onLoad({ filter: /.*/, namespace: 'mock-313' }, a => ({
            contents: {
              db: 'export const db = globalThis.__p313FraudUI.db;',
              auth: 'export const useAuth = () => ({ user: globalThis.__p313FraudUI.user });',
              notify: 'export const useNotifications = () => ({ showToast: globalThis.__p313FraudUI.toast });'
            }[a.path]!
          }));
        }
      }
    ]
  });

  const modPath = path.join(WORK_DIR, '.p313-ui.cjs');
  const mod = new Module(modPath);
  mod.filename = modPath;
  (mod as any).paths = (Module as any)._nodeModulePaths(WORK_DIR);
  (mod as any)._compile(build.outputFiles[0].text, modPath);

  const { TicketProblemModal, React: R, act, createRoot } = mod.exports;
  const root = createRoot(dom.window.document.getElementById('root'));

  await act(async () => {
    root.render(
      R.createElement(TicketProblemModal, {
        isOpen: true,
        ticket,
        initialTab,
        onClose: () => closed++,
        onUpdated: () => updated++
      })
    );
  });

  const cleanup = async () => {
    await act(async () => root.unmount());
    dom.window.close();
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDoc,
      localStorage: prevLs,
      Event: prevEv,
      CustomEvent: prevCE,
      IS_REACT_ACT_ENVIRONMENT: prevAct
    });
  };

  return { dom, act, toasts, updateCalls, getClosed: () => closed, getUpdated: () => updated, cleanup };
}

test('3.13/1: legitimate sale baseline, reports, ledgers, and zero drift on unrelated accounts across flush + resetAndHydrate', async () => {
  const h = await createIsolatedHarness();
  const { tLegit, tFraud } = await h.seedBaseline();

  const check = (phase: string) => {
    const metrics = h.db.getFinanceMetrics({ department: 'customers', datePreset: 'all' });
    assert.equal(metrics.totalRevenue, 1500);
    assert.equal(metrics.totalCashCollected, 1500);
    assert.equal(metrics.grossProfit, 470);
    assert.equal(metrics.netProfit, 470);
    assert.equal(metrics.totalCashbackPaid, 70);
    // 10 (t_legit) + 25 (t_fraud) + 40 (standalone ref_other_313) = 75
    assert.equal(metrics.totalReferralCommissionPaid, 75);
    assert.equal(metrics.ticketOperatingAllocations, 25);

    const unified = h.db.getUnifiedTransactions({ department: 'customers', datePreset: 'all' });
    const legRow = unified.find((r: any) => r.referenceId === tLegit.id);
    const frRow = unified.find((r: any) => r.referenceId === tFraud.id);
    assert.equal(legRow?.status, 'completed');
    assert.equal(legRow?.amount, 500);
    assert.equal(legRow?.cashCollected, 500);
    assert.equal(legRow?.netProfit, 160);
    assert.equal(frRow?.status, 'completed');
    assert.equal(frRow?.amount, 1000);
    assert.equal(frRow?.netProfit, 310);

    assert.equal(walletBalance(h.db, 'cash_main'), 6500);
    assert.equal(walletBalance(h.db, 'cash_other'), 3000);
    assert.equal(walletBalance(h.db, 'w_profits'), 470);
    assert.equal(walletBalance(h.db, 'w_cashback'), 145); // 75 + 20 + 50
    assert.equal(walletBalance(h.db, 'w_referrals'), 75); // 40 + 10 + 25
    assert.equal(walletBalance(h.db, 'w_operating_expenses'), 25); // 10 + 15
    assert.equal(walletBalance(h.db, 'w_trust'), 120);
    console.log(
      JSON.stringify({
        case: 'baseline_legitimate',
        phase,
        totalRevenue: metrics.totalRevenue,
        totalCashCollected: metrics.totalCashCollected,
        grossProfit: metrics.grossProfit,
        netProfit: metrics.netProfit,
        cashMain: walletBalance(h.db, 'cash_main'),
        cashOther: walletBalance(h.db, 'cash_other'),
        wProfits: walletBalance(h.db, 'w_profits'),
        wCashback: walletBalance(h.db, 'w_cashback'),
        wReferrals: walletBalance(h.db, 'w_referrals'),
        wOpEx: walletBalance(h.db, 'w_operating_expenses'),
        wTrust: walletBalance(h.db, 'w_trust')
      })
    );
  };

  check('before_persist');
  await h.persist();
  check('after_resetAndHydrate');
});

test('3.13/2: flagged fraud removes revenue/profit/rewards/cash/limits, retains stock & ledgers, leaves unrelated accounts at 0.00 delta across flush + resetAndHydrate', async () => {
  const h = await createIsolatedHarness();
  const { tLegit, tFraud } = await h.seedBaseline();

  const goodsBefore = h.goodsSnapshot();
  const unrelatedBefore = h.unrelatedSnapshot();
  const auditCountBefore = h.db.getAuditLogs().length;

  const res = await h.db.markTicketFraud(tFraud.id, 'إيصال مزيف اختبار 3.13', 'الشركة', undefined, ADMIN);
  assert.equal(res.success, true);

  const verify = (phase: string) => {
    const savedFraud = h.db.getTicketById(tFraud.id);
    const savedLegit = h.db.getTicketById(tLegit.id);
    assert.equal(savedFraud.status, 'fraud');
    assert.equal(savedFraud.stockDeducted, true);
    assert.equal(savedFraud.fraudDetails.cashReversed, 1000);
    assert.equal(savedFraud.fraudDetails.accountingVersion, 1);
    assert.equal(savedLegit.status, 'completed');

    // Delivered goods, FIFO lots, and consumptions remain identical
    assert.equal(h.goodsSnapshot(), goodsBefore);

    // Receiving wallet & line reversed by exactly 1000; sent counters unchanged
    const mainWallet = h.db.getStoreWallets().find((w: any) => w.id === 'cash_main');
    const mainLine = mainWallet.numbers[0];
    assert.equal(mainWallet.balance, 5500);
    assert.equal(mainLine.currentBalance, 5500);
    assert.equal(mainLine.dailyReceived, 500);
    assert.equal(mainLine.monthlyReceived, 500);
    assert.equal(mainLine.totalReceived, 5500);
    assert.equal(mainLine.dailySent, 15);
    assert.equal(mainLine.monthlySent, 25);
    assert.equal(mainLine.totalSent, 35);
    assert.equal(mainLine.operationsCount, 3);

    // Original receipt stays untouched, reversal entry is appended
    const mainTxs = h.db.getStoreWalletTransactions('cash_main');
    assert.ok(mainTxs.some((t: any) => t.id === 'rcpt_fraud_313' && t.amount === 1000 && t.type === 'deposit'));
    assert.ok(mainTxs.some((t: any) => t.id === `fraud:${tFraud.id}:receipt:rcpt_fraud_313` && t.sourceType === 'fraud' && t.amount === 1000));

    // Fraud rewards retained with fraudExcluded flag; legit rewards untouched
    const ledger = h.supabaseStorage.getItem(h.K.CASHBACK, []);
    assert.equal(ledger.find((r: any) => r.id === 'cb_fraud_313').fraudExcluded, true);
    assert.equal(ledger.find((r: any) => r.id === 'ref_fraud_313').fraudExcluded, true);
    assert.ok(!ledger.find((r: any) => r.id === 'cb_legit_313').fraudExcluded);
    assert.ok(!ledger.find((r: any) => r.id === 'ref_legit_313').fraudExcluded);

    // System wallets keep legit + unrelated only
    assert.equal(walletBalance(h.db, 'w_profits'), 160);
    assert.equal(walletBalance(h.db, 'w_cashback'), 95);
    assert.equal(walletBalance(h.db, 'w_referrals'), 50);
    assert.equal(walletBalance(h.db, 'w_operating_expenses'), 10);
    assert.equal(walletBalance(h.db, 'w_trust'), 120);

    // Audit-only entry kept in w_profits view with zero balance impact
    const profView = h.db.getSystemWalletViewTransactions('w_profits');
    assert.ok(profView.some((tx: any) => tx.auditOnly && tx.fraudExcluded && tx.amount === 310 && tx.balanceBefore === tx.balanceAfter));

    // Finance metrics exclude fraudulent sale completely
    const metrics = h.db.getFinanceMetrics({ department: 'customers', datePreset: 'all' });
    assert.equal(metrics.totalRevenue, 500);
    assert.equal(metrics.totalCashCollected, 500);
    assert.equal(metrics.grossProfit, 160);
    assert.equal(metrics.netProfit, 160);
    assert.equal(metrics.totalCashbackPaid, 20);
    // 10 (t_legit) + 40 (standalone ref_other_313) = 50; fraud 25 excluded
    assert.equal(metrics.totalReferralCommissionPaid, 50);
    assert.equal(metrics.ticketOperatingAllocations, 10);

    // Unified transactions list marks fraud with 0 collection and negative goods cost
    const unified = h.db.getUnifiedTransactions({ department: 'customers', datePreset: 'all' });
    const frRow = unified.find((r: any) => r.referenceId === tFraud.id);
    assert.equal(frRow?.status, 'fraud');
    assert.equal(frRow?.amount, 0);
    assert.equal(frRow?.cashCollected, 0);
    assert.equal(frRow?.netProfit, -600);

    // Customer & referrer & referral summary adjusted accurately
    const buyer = h.db.getCustomers(true).find((c: any) => c.id === 'c_buyer');
    const ref = h.db.getCustomers(true).find((c: any) => c.id === 'c_ref');
    assert.equal(buyer.cashbackBalance, 20);
    assert.equal(ref.referralWalletBalance, 10);
    const rel = h.supabaseStorage.getItem(h.K.REFERRALS, [])[0];
    assert.equal(rel.totalCommissionFromReferral, 10);
    assert.equal(rel.totalSpentByReferred, 500);
    assert.equal(rel.ticketsCountByReferred, 1);

    // Audit log recorded the fraud marking
    assert.ok(h.db.getAuditLogs().length > auditCountBefore);
    assert.ok(
      h.db.getAuditLogs().some(
        (l: any) =>
          l.entityId === tFraud.id &&
          String(l.entityType || '').includes('احتيال') &&
          String(l.details || '').includes('احتيال')
      )
    );

    // Unrelated accounts (including dealer ticket sharing display number 'TKT-313-FRAUD') unchanged by 0.00
    assert.deepEqual(h.unrelatedSnapshot(), unrelatedBefore);

    console.log(
      JSON.stringify({
        case: 'after_fraud',
        phase,
        totalRevenue: metrics.totalRevenue,
        totalCashCollected: metrics.totalCashCollected,
        grossProfit: metrics.grossProfit,
        netProfit: metrics.netProfit,
        cashMain: mainWallet.balance,
        lineDailyReceived: mainLine.dailyReceived,
        lineMonthlyReceived: mainLine.monthlyReceived,
        lineTotalReceived: mainLine.totalReceived,
        lineOperationsCount: mainLine.operationsCount,
        cashOther: walletBalance(h.db, 'cash_other'),
        wProfits: walletBalance(h.db, 'w_profits'),
        wCashback: walletBalance(h.db, 'w_cashback'),
        wReferrals: walletBalance(h.db, 'w_referrals'),
        wOpEx: walletBalance(h.db, 'w_operating_expenses'),
        wTrust: walletBalance(h.db, 'w_trust'),
        walletsDepositsVolume: metrics.walletsDepositsVolume
      })
    );
  };

  verify('before_persist');
  await h.persist();
  verify('after_resetAndHydrate');

  // Repeated and simultaneous fraud calls cannot double-deduct or alter state
  const stateAfterFraud = h.snapshotDbState();
  const concurrent = await Promise.all([
    h.db.markTicketFraud(tFraud.id, 'مكرر 1', 'الشركة', undefined, ADMIN),
    h.db.markTicketFraud(tFraud.id, 'مكرر 2', 'الشركة', undefined, ADMIN)
  ]);
  assert.equal(concurrent.filter(r => r.success).length, 0);
  assert.equal((await h.db.markTicketFraud(tFraud.id, 'مكرر 3', 'الشركة', undefined, ADMIN)).success, false);
  await h.persist();
  assert.equal(h.snapshotDbState(), stateAfterFraud);
});

test('3.13/3: unauthorized users rejected and fraud record protected across standard mutation paths before & after resetAndHydrate', async () => {
  const h = await createIsolatedHarness();
  const { tLegit, tFraud } = await h.seedBaseline();

  // Unauthorized attempts on clean ticket
  const beforeClean = h.snapshotDbState();
  assert.equal((await h.db.markTicketFraud(tFraud.id, 'بدون مستخدم', 'الشركة')).success, false);
  assert.equal((await h.db.markTicketFraud(tFraud.id, 'موظف', 'الشركة', undefined, EMPLOYEE)).success, false);
  await h.persist();
  assert.equal(h.snapshotDbState(), beforeClean);

  // Employee without delete cannot delete clean ticket
  assert.equal(h.db.deleteTicket(tLegit.id, EMPLOYEE), false);
  assert.ok(h.db.getTicketById(tLegit.id));

  // Admin marks tFraud as fraud, persist & rehydrate
  assert.equal((await h.db.markTicketFraud(tFraud.id, 'إيصال مزيف', 'الشركة', undefined, ADMIN)).success, true);
  await h.persist();

  const lockedState = h.snapshotDbState(false);
  const auditCountBefore = h.db.getAuditLogs().length;
  const fraudTicket = h.db.getTicketById(tFraud.id);

  // Standard guarded mutation paths MUST reject changes to fraud ticket
  assert.equal(h.db.refundTicket(tFraud.id, 'cash_main', 'refund', ADMIN).success, false);
  assert.equal(h.db.completeTopUpTicket(tFraud.id, 'QA Admin').success, false);
  assert.equal(h.db.updateTicketStatus(tFraud.id, 'completed', ADMIN).success, false);
  assert.equal(h.db.updateTicketStatus(tFraud.id, 'canceled', ADMIN).success, false);
  assert.equal(h.db.updateTicketStatus(tFraud.id, 'problem', EMPLOYEE).success, false);
  assert.equal(h.db.updateTicketStatus(tFraud.id, 'refunded', ADMIN).success, false);
  assert.equal(h.db.updateTicketStatus(tLegit.id, 'fraud', ADMIN).success, false);
  assert.equal(h.db.reconcileTicketEdit(fraudTicket, { ...fraudTicket, status: 'completed', receivedAmount: 0 }, ADMIN).success, false);
  assert.equal(h.db.deleteTicket(tFraud.id, ADMIN), false);
  assert.equal(h.db.deleteTicket(tFraud.id, EMPLOYEE), false);

  await h.persist();
  assert.equal(h.snapshotDbState(false), lockedState);
  // Employee delete denial legitimately appends an audit log entry
  assert.ok(h.db.getAuditLogs().length >= auditCountBefore);
});

test('3.13/4a [DEFECT]: db.resolveTicketProblem allows employee caller without authorization check and logs role as admin', async () => {
  const h = await createIsolatedHarness();
  const { tLegit } = await h.seedBaseline();

  const beforeUnauth = h.snapshotDbState(false);
  const unauthRes = h.db.resolveTicketProblem(
    tLegit.id,
    {
      problemReason: 'wrong_product',
      decision: 'closed',
      costBearer: 'الشركة',
      notes: 'محاولة غير مصرح بها من موظف'
    },
    EMPLOYEE
  );
  await h.persist();
  const latestLog = h.db.getAuditLogs()[0];
  console.log(
    JSON.stringify({
      defect: 'resolveTicketProblem_missing_auth',
      callerRole: EMPLOYEE.role,
      actualSuccess: unauthRes.success,
      actualMessage: unauthRes.message,
      loggedRole: latestLog?.userRole || latestLog?.role
    })
  );
  assert.equal(
    unauthRes.success,
    false,
    `Expected resolveTicketProblem to reject employee caller, but got success=true (logged role=${latestLog?.userRole || latestLog?.role})`
  );
  assert.equal(h.snapshotDbState(false), beforeUnauth, 'Unauthorized resolveTicketProblem must not mutate storage');
});

test('3.13/4b [DEFECT]: db.resolveTicketProblem overwrites fraud ticket status and withdraws real cash from operating wallet', async () => {
  const h = await createIsolatedHarness();
  const { tFraud } = await h.seedBaseline();

  assert.equal((await h.db.markTicketFraud(tFraud.id, 'إيصال مزيف', 'الشركة', undefined, ADMIN)).success, true);
  await h.persist();
  const beforeBypass = h.snapshotDbState(false);
  const walletBefore = walletBalance(h.db, 'cash_main');

  const bypassRes = h.db.resolveTicketProblem(
    tFraud.id,
    {
      problemReason: 'wrong_account_or_amount',
      decision: 'refund',
      costBearer: 'الشركة',
      refundWalletId: 'cash_main',
      refundAmount: 1000,
      notes: 'محاولة استرداد تذكرة احتيال عبر حل المشكلة'
    },
    ADMIN
  );
  await h.persist();
  const statusAfter = h.db.getTicketById(tFraud.id)?.status;
  const walletAfter = walletBalance(h.db, 'cash_main');
  const rawWalletAfter = (h.supabaseStorage.getItem(h.K.STORE_WALLETS, []) as any[]).find(w => w.id === 'cash_main');
  const fakeRefundTx = h.db.getStoreWalletTransactions('cash_main').find((t: any) => t.sourceType === 'refund' && t.referenceNumber === tFraud.ticketNumber);
  console.log(
    JSON.stringify({
      defect: 'resolveTicketProblem_bypasses_fraud_guard',
      actualSuccess: bypassRes.success,
      ticketStatusBefore: 'fraud',
      ticketStatusAfter: statusAfter,
      cashMainBefore: walletBefore,
      cashMainAfter: walletAfter,
      rawCashMainBalance: rawWalletAfter?.balance,
      lineCurrentBalance: rawWalletAfter?.numbers?.[0]?.currentBalance,
      fakeRefundTx: fakeRefundTx
        ? { id: fakeRefundTx.id, type: fakeRefundTx.type, amount: fakeRefundTx.amount, balanceBefore: fakeRefundTx.balanceBefore, balanceAfter: fakeRefundTx.balanceAfter }
        : null,
      delta: money(walletAfter - walletBefore)
    })
  );
  assert.equal(
    bypassRes.success,
    false,
    `Expected resolveTicketProblem to reject fraud ticket, but got success=true and status=${statusAfter}, cash_main ${walletBefore} -> ${walletAfter}`
  );
  assert.equal(statusAfter, 'fraud', 'Fraud ticket status must stay fraud after flush + resetAndHydrate');
  assert.equal(walletAfter, walletBefore, 'Operating wallet cash must not drop on fraud ticket');
  assert.equal(h.snapshotDbState(false), beforeBypass, 'Fraud ticket bypass must not mutate storage');
});

test('3.13/5a [UI-PERMISSION PARITY]: employee opening completed ticket cannot see fraud tab or submit button', async () => {
  const cleanTicket = {
    id: 'ui_clean',
    ticketNumber: 'UI-313-CLEAN',
    status: 'completed',
    totalCostAmount: 300,
    receivedAmount: 500,
    customerName: 'QA',
    customerPhone: '01000000101'
  };
  const empClean = await renderProblemModal({ user: EMPLOYEE, ticket: { ...cleanTicket }, initialTab: 'fraud' });
  try {
    const text = empClean.dom.window.document.body.textContent || '';
    assert.ok(!text.includes('تسجيل الاحتيال وإلغاء التحصيل والمكافآت'), 'Employee must not see fraud submit action');
    assert.ok(!text.includes('حالة "الاحتيال" (المسؤول / المالك فقط)'), 'Employee must not see fraud tab switcher');
  } finally {
    await empClean.cleanup();
  }
});

test('3.13/5b [DEFECT UI]: employee opening fraud ticket in TicketProblemModal renders blank body', async () => {
  const fraudTicket = {
    id: 'ui_fraud',
    ticketNumber: 'UI-313-FRAUD',
    status: 'fraud',
    totalCostAmount: 300,
    receivedAmount: 500,
    customerName: 'QA',
    customerPhone: '01000000101',
    fraudDetails: { reason: 'إيصال مزيف', costBearer: 'الشركة', markedBy: 'QA Admin' }
  };
  const empFraud = await renderProblemModal({ user: EMPLOYEE, ticket: { ...fraudTicket }, initialTab: 'problem' });
  try {
    const text = empFraud.dom.window.document.body.textContent || '';
    assert.ok(!text.includes('تسجيل الاحتيال وإلغاء التحصيل والمكافآت'));
    const hasUsefulBody =
      text.includes('احتيال') &&
      (text.includes('مقفل') || text.includes('المسؤول') || text.includes('لا يوجد تحصيل') || text.includes('مسجلة'));
    assert.ok(
      hasUsefulBody,
      `Employee opening fraud ticket in TicketProblemModal gets blank/uninformative modal body: ${JSON.stringify(text)}`
    );
  } finally {
    await empFraud.cleanup();
  }
});

test('3.13/5c [DEFECT UI-DB PARITY]: role=owner is allowed in db.markTicketFraud but blocked in TicketProblemModal UI', async () => {
  const cleanTicket = {
    id: 'ui_clean_owner',
    ticketNumber: 'UI-313-OWNER',
    status: 'completed',
    totalCostAmount: 300,
    receivedAmount: 500,
    customerName: 'QA',
    customerPhone: '01000000101'
  };
  const ownerUi = await renderProblemModal({ user: OWNER, ticket: { ...cleanTicket }, initialTab: 'fraud' });
  try {
    const text = ownerUi.dom.window.document.body.textContent || '';
    assert.ok(
      text.includes('تسجيل الاحتيال وإلغاء التحصيل والمكافآت'),
      'UI role check (user?.role === "admin") does not match db.markTicketFraud (["admin", "owner"])'
    );
  } finally {
    await ownerUi.cleanup();
  }
});

test('3.13/5d [DEFECT UI]: admin submitting problem report on fraud ticket mutates ticket prop locally and shows confirmation toast despite db rejection', async () => {
  const ticketRef = {
    id: 'ui_fraud_adm',
    ticketNumber: 'UI-313-FRAUD-ADM',
    status: 'fraud',
    totalCostAmount: 300,
    receivedAmount: 500,
    customerName: 'QA',
    customerPhone: '01000000101',
    fraudDetails: { reason: 'إيصال مزيف', costBearer: 'الشركة', markedBy: 'QA Admin' }
  };
  const adminFraud = await renderProblemModal({ user: ADMIN, ticket: ticketRef, initialTab: 'fraud' });
  try {
    const buttons = [...adminFraud.dom.window.document.querySelectorAll('button')];
    const problemTabBtn = buttons.find(b => (b.textContent || '').includes('حالة "في مشكلة"'));
    assert.ok(problemTabBtn, 'Problem tab button exists for admin');
    await adminFraud.act(async () => {
      problemTabBtn!.dispatchEvent(new adminFraud.dom.window.MouseEvent('click', { bubbles: true }));
    });
    const textarea = adminFraud.dom.window.document.querySelector('textarea') as HTMLTextAreaElement | null;
    assert.ok(textarea, 'Problem textarea rendered');
    await adminFraud.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(adminFraud.dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'محاولة تسجيل مشكلة على تذكرة احتيال');
      textarea.dispatchEvent(new adminFraud.dom.window.Event('input', { bubbles: true }));
      textarea.dispatchEvent(new adminFraud.dom.window.Event('change', { bubbles: true }));
    });
    const form = adminFraud.dom.window.document.querySelector('form')!;
    await adminFraud.act(async () => {
      form.dispatchEvent(new adminFraud.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.equal(ticketRef.status, 'fraud', 'handleReportProblem must not mutate ticket.status prop when db.updateTicketStatus rejects');
    assert.equal(adminFraud.getClosed(), 0, 'Modal must not close on rejected updateTicketStatus');
    assert.ok(
      !adminFraud.toasts.some(t => t[0] === 'warning' || t[0] === 'success'),
      `Modal showed false confirmation toast on rejected updateTicketStatus: ${JSON.stringify(adminFraud.toasts)}`
    );
  } finally {
    await adminFraud.cleanup();
  }
});
