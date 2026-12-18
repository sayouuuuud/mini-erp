// Phase 3 — Task 3.01 Independent Integration & Isolation Test:
// "بيع التاجر وعزل حسابات الزبائن"
// Runs REAL TicketsModule + REAL LocalDatabase (db) + REAL SupabaseStorageAdapter
// + REAL PricingEngine + REAL FinancialEngine + REAL Dealer/ProfileStatisticsService
// against an isolated in-memory Supabase transport in JSDOM (no live network / no prod DB).
// Must be run BEFORE and AFTER fixing root causes per PHASE3.md Rule 4.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const { JSDOM, VirtualConsole } = require(process.env.ERP_JSDOM_MODULE || 'jsdom');

const ROOT = path.resolve(__dirname, '..');
const SHARED_PHONE = '+201099998888';
const INPUT_PHONE = '01099998888';

function createInitialDbSnapshot(options = {}) {
  const { includePreRetailTicket = false, initialDealerCb = 0, initialDealerAcc = 0 } = options;
  const tables = new Map([
    ['users', []],
    ['customers', [
      {
        id: 'cust_301',
        data: {
          id: 'cust_301',
          code: 'CUST-301',
          name: 'عميل التست 301',
          phone: SHARED_PHONE,
          profileType: 'regular',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 1.0,
          cashbackBalance: 15,
          totalCashbackEarned: 15,
          referralWalletBalance: 0,
          totalReferralCommissionEarned: 0,
          accountBalance: 50,
          balance: 50,
          totalSpent: includePreRetailTicket ? 200 : 0,
          totalOrders: includePreRetailTicket ? 1 : 0,
          maxSingleOrderAmount: includePreRetailTicket ? 200 : 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-C301',
          isArchived: false,
          notesCount: 0,
          ticketsCount: includePreRetailTicket ? 1 : 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
      {
        id: 'cust_ctrl_301',
        data: {
          id: 'cust_ctrl_301',
          code: 'CUST-CTRL',
          name: 'عميل ضابط',
          phone: '+201033334444',
          profileType: 'regular',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 1.0,
          cashbackBalance: 25,
          totalCashbackEarned: 25,
          referralWalletBalance: 10,
          totalReferralCommissionEarned: 10,
          accountBalance: 120,
          balance: 120,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-CCTRL',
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
        id: 'dlr_301',
        data: {
          id: 'dlr_301',
          code: 'DLR-301',
          name: 'تاجر التست 301',
          phone: SHARED_PHONE,
          profileType: 'distributor',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 0.5,
          cashbackBalance: initialDealerCb,
          totalCashbackEarned: initialDealerCb,
          referralWalletBalance: 0,
          totalReferralCommissionEarned: 0,
          accountBalance: initialDealerAcc,
          balance: initialDealerAcc,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-D301',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
      {
        id: 'dlr_ctrl_301',
        data: {
          id: 'dlr_ctrl_301',
          code: 'DLR-CTRL',
          name: 'تاجر ضابط',
          phone: '+201011112222',
          profileType: 'distributor',
          source: 'whatsapp',
          status: 'active',
          isFrozen: false,
          cashbackRate: 0.5,
          cashbackBalance: 40,
          totalCashbackEarned: 40,
          referralWalletBalance: 30,
          totalReferralCommissionEarned: 30,
          accountBalance: 200,
          balance: 200,
          totalSpent: 0,
          totalOrders: 0,
          maxSingleOrderAmount: 0,
          loyaltyTier: 'normal',
          purchasingPower: 'normal',
          monthlyReferredCount: 0,
          partnerWarningCount: 0,
          referralCode: 'REF-DCTRL',
          isArchived: false,
          notesCount: 0,
          ticketsCount: 0,
          hasUsedFirstOrderDiscount: false,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      },
    ]],
    ['tickets', includePreRetailTicket ? [
      {
        id: 'tkt_cust_pre_301',
        data: {
          id: 'tkt_cust_pre_301',
          ticketNumber: 'JKR-2026-3001',
          department: 'customers',
          customerId: 'cust_301',
          customerName: 'عميل التست 301',
          customerPhone: SHARED_PHONE,
          ticketType: 'regular',
          platformSource: 'whatsapp',
          gameName: 'Game 301',
          gameSection: 'Section 301',
          gameProductName: 'Pack 100',
          playerGameId: 'PRE-PLR',
          requiredAmount: 200,
          totalProductsAmount: 200,
          totalCostAmount: 140,
          fixedCostAmount: 10,
          cashbackEarned: 2,
          referralCommissionEarned: 0,
          receivedAmount: 200,
          overpaymentAmount: 0,
          shortageAmount: 0,
          netProfit: 48,
          totalProfitMargin: 48,
          status: 'completed',
          createdAt: '2026-12-10T10:00:00.000Z',
          updatedAt: '2026-12-10T10:05:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z',
        },
      },
    ] : []],
    ['dealer_tickets', []],
    ['store_wallets', [
      {
        id: 'w_op_301',
        data: {
          id: 'w_op_301',
          name: 'فودافون كاش تشغيل 301',
          type: 'operating',
          currency: 'EGP',
          balance: 100,
          dailyIncome: 0,
          monthlyIncome: 0,
          totalReceived: 100,
          monthlyLimit: 500000,
          dailyLimit: 200000,
          accountNumber: '01055550001',
          lastDailyResetDate: '2026-12-18',
          lastMonthlyResetMonth: '2026-12',
          numbers: [
            {
              id: 'line_301',
              phoneNumber: '01055550001',
              accountHolderName: 'خط استقبال 301',
              currentBalance: 100,
              dailyReceived: 0,
              monthlyReceived: 0,
              totalReceived: 100,
              dailyLimit: 200000,
              monthlyLimit: 500000,
              operationsCount: 0,
              isPrimary: true,
              status: 'active',
            },
          ],
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      },
      {
        id: 'treasury_profits',
        data: { id: 'treasury_profits', name: 'خزنة الأرباح', type: 'treasury', treasuryKind: 'profits', currency: 'EGP', balance: 50, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_cashback',
        data: { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', currency: 'EGP', balance: 100, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_referrals',
        data: { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', treasuryKind: 'referrals', currency: 'EGP', balance: 60, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_trust',
        data: { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', treasuryKind: 'trust', currency: 'EGP', balance: 170, controlledBy: 'owner', allowWithdrawal: true },
      },
      {
        id: 'treasury_operating_expenses',
        data: { id: 'treasury_operating_expenses', name: 'خزنة التشغيل', type: 'treasury', treasuryKind: 'operating_expenses', currency: 'EGP', balance: 20, controlledBy: 'owner', allowWithdrawal: true },
      },
    ]],
    ['store_wallet_transactions', []],
    ['dealer_wallets', []],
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

  const cashbackRows = includePreRetailTicket
    ? [
        {
          id: 'utx_pre_open',
          customerId: 'cust_301',
          walletType: 'cashback',
          type: 'credit',
          operationName: 'رصيد سابق',
          amount: 13,
          balanceAfter: 13,
          createdAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'utx_pre_3001',
          customerId: 'cust_301',
          walletType: 'cashback',
          type: 'earned',
          operationName: 'كاش باك تذكرة #JKR-2026-3001',
          amount: 2,
          balanceAfter: 15,
          orderNumber: 'JKR-2026-3001',
          ticketId: 'tkt_cust_pre_301',
          createdAt: '2026-12-10T10:05:00.000Z',
        },
      ]
    : [
        {
          id: 'utx_pre_open',
          customerId: 'cust_301',
          walletType: 'cashback',
          type: 'credit',
          operationName: 'رصيد سابق',
          amount: 15,
          balanceAfter: 15,
          createdAt: '2026-12-01T10:00:00.000Z',
        },
      ];

  const kv = new Map([
    [
      'nzm_jkr_games_tree',
      [
        {
          id: 'game_301',
          name: 'Game 301',
          isActive: true,
          cashbackEnabled: true,
          referralEnabled: false,
          sections: [{ id: 'sec_301', name: 'Section 301' }],
          groups: [],
          products: [
            {
              id: 'prod_301',
              name: 'Pack 100',
              gameId: 'game_301',
              gameName: 'Game 301',
              sectionId: 'sec_301',
              isActive: true,
              autoPricingEnabled: false,
              useCustomPricing: true,
              customSellingPriceEGP: 100,
              dealerCustomSellingPriceEGP: 100,
              dealerPriceEGP: 100,
              calculatedPriceEGP: 100,
              sellingPriceEGP: 100,
              costPriceEGP: 70,
              fixedCostPerOrder: 5,
              pointsCostPerUnit: 0,
              isCashbackEnabled: true,
              isReferralEnabled: false,
            },
          ],
        },
      ],
    ],
    ['nzm_jkr_first_shipping_game_tree', []],
    [
      'nzm_jkr_central_pricing_config_v3',
      {
        id: 'cfg_pricing_v3',
        version: 1,
        rateUSD_EGP: 50,
        defaultProfitMarginPercent: 10,
        fixedCostMode: 'manual',
        manualFixedCostEGP: 5,
        monthlyBreakEvenTargetOrders: 1500,
        cashbackPercent: 1,
        referralPercent: 0,
        reservePercent: 0,
        developmentPercent: 0,
        offersPercent: 0,
      },
    ],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_cashback', cashbackRows],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  return { tables, kv };
}

async function runTests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-01-ui-'));
  const entry = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { TicketsModule } from './src/modules/tickets/TicketsModule';
    import { db } from './src/database/db';
    import { supabaseStorage } from './src/database/supabaseStorage';

    window.__erp = { db, supabaseStorage };
    window.__mountTickets = (department) => {
      if (!window.__tktRoot) window.__tktRoot = createRoot(document.getElementById('tkt-root'));
      window.__tktRoot.render(React.createElement(TicketsModule, { department }));
    };
    window.__unmountTickets = () => {
      if (window.__tktRoot) {
        window.__tktRoot.unmount();
        window.__tktRoot = null;
      }
    };
  `;

  await esbuild.build({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'tsx' },
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    format: 'iife',
    outfile: path.join(dir, 'phase3_01.bundle.js'),
    plugins: [
      {
        name: 'p3-boundaries',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'auth', namespace: 'mock' }));
          b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'notify', namespace: 'mock' }));
          b.onResolve({ filter: /context\/HistoryContext$/ }, () => ({ path: 'hist', namespace: 'mock' }));
          b.onResolve({ filter: /utils\/invoiceImageGenerator$/ }, () => ({ path: 'inv', namespace: 'mock' }));

          b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => {
            if (args.path === 'supa') {
              return { contents: 'export const supabase = window.__p3Transport;', loader: 'js' };
            }
            if (args.path === 'auth') {
              return { contents: 'export const useAuth = () => ({ user: window.__user });', loader: 'js' };
            }
            if (args.path === 'notify') {
              return { contents: 'export const useNotifications = () => ({ showToast: (...a) => window.__toasts.push(a) });', loader: 'js' };
            }
            if (args.path === 'hist') {
              return { contents: 'export const recordUndoableAction = () => {}; export const useHistory = () => ({});', loader: 'js' };
            }
            return { contents: 'export const copyTicketInvoiceToClipboard = async () => true; export const downloadTicketInvoiceImage = async () => true;', loader: 'js' };
          });
        },
      },
    ],
  });

  const vcon = new VirtualConsole();
  const pageErrors = [];
  vcon.on('error', (...a) => pageErrors.push(a.map(String).join(' ')));
  vcon.on('jsdomError', (e) => pageErrors.push(String(e)));

  const dom = new JSDOM('<html dir="rtl"><body><div id="tkt-root"></div></body></html>', {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://test.invalid',
    virtualConsole: vcon,
  });

  const w = dom.window;
  w.structuredClone = globalThis.structuredClone;
  w.scrollTo = () => {};
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(w, 'crypto', { value: crypto.webcrypto, configurable: true });

  let store = createInitialDbSnapshot();
  let rpcCalls = [];
  let failNextRpc = false;

  w.__p3Transport = {
    from(table) {
      return {
        select() {
          let start = 0;
          let end = Infinity;
          let filterKeys = null;
          const q = {
            order() { return q; },
            range(a, b) { start = a; end = b + 1; return q; },
            in(_col, keys) { filterKeys = keys; return q; },
            then(ok, bad) {
              let rows = table === 'system_kv'
                ? [...store.kv].map(([key, value]) => ({ key, value, updated_at: '2026-12-18T10:00:00.000Z' }))
                : (store.tables.get(table) || []);
              if (filterKeys && table === 'system_kv') {
                rows = rows.filter((r) => filterKeys.includes(r.key));
              }
              return Promise.resolve({ data: structuredClone(rows.slice(start, end)), error: null }).then(ok, bad);
            },
          };
          return q;
        },
        upsert(rows) {
          for (const r of rows) {
            if (table === 'system_kv') {
              store.kv.set(r.key, structuredClone(r.value));
            } else {
              const list = store.tables.get(table) || [];
              const idx = list.findIndex((x) => x.id === r.id);
              if (idx >= 0) list[idx] = { id: r.id, data: structuredClone(r.data) };
              else list.push({ id: r.id, data: structuredClone(r.data) });
              store.tables.set(table, list);
            }
          }
          return Promise.resolve({ error: null });
        },
        delete() {
          return {
            in(_col, ids) {
              const list = store.tables.get(table) || [];
              store.tables.set(table, list.filter((x) => !ids.includes(x.id)));
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
    channel() { return { on() { return this; }, subscribe() { return this; } }; },
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_301' } } }),
      signOut: async () => {},
    },
    async rpc(fnName, args) {
      rpcCalls.push({ fnName, args: structuredClone(args) });
      if (failNextRpc) {
        failNextRpc = false;
        return { data: null, error: { code: '500', message: 'simulated_commit_failure' } };
      }
      for (const c of args.p_changes || []) {
        if (c.table === 'system_kv') {
          if (c.after === null) store.kv.delete(c.id);
          else store.kv.set(c.id, structuredClone(c.after));
          continue;
        }
        const list = store.tables.get(c.table) || [];
        const idx = list.findIndex((r) => r.id === c.id);
        if (c.after === null) {
          if (idx >= 0) list.splice(idx, 1);
        } else if (idx >= 0) {
          list[idx] = { id: c.id, data: structuredClone(c.after) };
        } else {
          list.push({ id: c.id, data: structuredClone(c.after) });
        }
        store.tables.set(c.table, list);
      }
      return { data: { committedAt: '2026-12-18T10:15:00.000Z' }, error: null };
    },
  };

  // Cashier role (NOT admin)
  w.__user = {
    id: 'usr_cashier_301',
    role: 'employee',
    fullName: 'كاشير اختبار 301',
    username: 'cashier_301',
    permissions: ['tickets'],
  };
  w.__toasts = [];

  w.eval(fs.readFileSync(path.join(dir, 'phase3_01.bundle.js'), 'utf8'));
  const { db, supabaseStorage } = w.__erp;

  const wait = async (fn, errMsg = 'DOM state timeout') => {
    for (let i = 0; i < 250; i++) {
      const val = fn();
      if (val) return val;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`${errMsg} | toasts=${JSON.stringify(w.__toasts)} | pageErrors=${JSON.stringify(pageErrors)}`);
  };

  const setInput = async (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 25));
  };

  async function resetEnv(opts = {}) {
    w.__unmountTickets();
    w.__toasts.length = 0;
    failNextRpc = false;
    rpcCalls.length = 0;
    store = createInitialDbSnapshot(opts);
    await supabaseStorage.resetAndHydrate();
    supabaseStorage.clearSyncFailure();
  }

  const readTableData = (name) => (store.tables.get(name) || []).map((r) => structuredClone(r.data));

  let failed = 0;
  const cases = [];
  async function runCase(name, fn) {
    try {
      await fn();
      cases.push({ name, ok: true });
      console.log(`PASS: ${name}`);
    } catch (err) {
      failed += 1;
      cases.push({ name, ok: false, error: err?.stack || err?.message || String(err) });
      console.error(`FAIL: ${name}\n${err?.stack || err?.message || String(err)}`);
    }
  }

  try {
    await supabaseStorage.waitForHydration();

    // =========================================================================
    // CASE 1: Dealer Cash Sale (department="dealers") + Reload + Customer Isolation
    // =========================================================================
    await runCase('3.01-1 Cashier dealer cash sale routes strictly to dealer tables & isolates customer profile/ledger', async () => {
      await resetEnv({ includePreRetailTicket: true });
      const snapCustomers = structuredClone(readTableData('customers'));
      const snapRetailTickets = structuredClone(readTableData('tickets'));
      const snapRetailCashbackKv = structuredClone(store.kv.get('nzm_jkr_cashback'));
      const snapTreasuries = structuredClone(readTableData('store_wallets').filter((wl) => wl.type === 'treasury'));
      const snapCtrlDealer = structuredClone(readTableData('dealers').find((d) => d.id === 'dlr_ctrl_301'));

      w.__mountTickets('dealers');
      const newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
      newBtn.click();

      const phoneInp = await wait(() => w.document.querySelector('#cashier-phone'));
      await setInput(phoneInp, INPUT_PHONE);

      // Verify matched profile shown in cashier UI is strictly the Dealer, NOT customer
      await wait(() => {
        const grp = w.document.querySelector('#cashier-customer');
        return grp && grp.textContent.includes('تاجر التست 301') ? grp : null;
      }, 'Expected matched profile in #cashier-customer to show تاجر التست 301 (not customer)');

      const playerIdInp = [...w.document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('ID في اللعبة'));
      assert(playerIdInp, 'Expected player ID input');
      await setInput(playerIdInp, 'PLR-DLR-301');

      const addPkgBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة'));
      assert(addPkgBtn, 'Expected إضافة باقة button');
      addPkgBtn.click();

      const recInp = await wait(() => w.document.querySelector('#cashier-received-amount'));
      await setInput(recInp, '100');

      const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
      assert(submitBtn, 'Expected إنشاء التذكرة button');
      submitBtn.click();

      await wait(() => readTableData('dealer_tickets').length === 1, 'Expected dealer_tickets to commit 1 ticket');
      await db.flushFinancialChanges();

      const verifyAfterReloadOrSave = (phaseLabel) => {
        const dlrTickets = db.getDealerTickets();
        assert.equal(dlrTickets.length, 1, `[${phaseLabel}] Expected 1 dealer ticket`);
        const t = dlrTickets[0];
        assert.equal(t.department, 'dealers', `[${phaseLabel}] department`);
        assert.equal(t.customerId, 'dlr_301', `[${phaseLabel}] customerId must be dlr_301`);
        assert.equal(t.customerName, 'تاجر التست 301', `[${phaseLabel}] customerName`);
        assert.equal(t.receivedAmount, 100, `[${phaseLabel}] receivedAmount`);
        assert.equal(t.totalProductsAmount, 100, `[${phaseLabel}] totalProductsAmount`);
        assert.equal(t.totalCostAmount, 70, `[${phaseLabel}] totalCostAmount`);
        assert.equal(t.fixedCostAmount, 5, `[${phaseLabel}] fixedCostAmount`);
        assert.equal(t.cashbackEarned, 0.5, `[${phaseLabel}] cashbackEarned (0.5%)`);
        assert.equal(t.netProfit, 24.5, `[${phaseLabel}] netProfit = 100 - 70 - 5 - 0.5`);

        const wallets = db.getStoreWallets();
        const opW = wallets.find((wl) => wl.id === 'w_op_301');
        assert.equal(opW.balance, 200, `[${phaseLabel}] operating wallet must increase 100 -> 200`);
        assert.equal(opW.numbers[0].currentBalance, 200, `[${phaseLabel}] line_301 balance must be 200`);

        const rawSysTx = db.getStoreWalletTransactions();
        const opDeposits = rawSysTx.filter((tx) => tx.walletId === 'w_op_301' && tx.type === 'deposit');
        assert.equal(opDeposits.length, 1, `[${phaseLabel}] Expected 1 receiving deposit`);
        assert.equal(opDeposits[0].sourceTicketId, t.id, `[${phaseLabel}] Deposit sourceTicketId mismatch`);
        assert.equal(opDeposits[0].amount, 100, `[${phaseLabel}] Deposit amount`);

        const mwProfits = rawSysTx.filter((tx) => tx.walletId === 'mw_profits' && tx.sourceTicketId === t.id);
        const mwCb = rawSysTx.filter((tx) => tx.walletId === 'mw_cashback' && tx.sourceTicketId === t.id);
        assert.equal(mwProfits.length, 1, `[${phaseLabel}] Expected 1 mw_profits entry`);
        assert.equal(mwProfits[0].amount, 24.5, `[${phaseLabel}] mw_profits amount`);
        assert.equal(mwCb.length, 1, `[${phaseLabel}] Expected 1 mw_cashback entry`);
        assert.equal(mwCb[0].amount, 0.5, `[${phaseLabel}] mw_cashback amount`);

        // Retail customer isolation checks
        const retailSysTx = rawSysTx.filter((tx) => ['w_profits', 'w_cashback', 'w_referrals', 'w_trust', 'w_operating_expenses'].includes(tx.walletId));
        assert.equal(retailSysTx.length, 0, `[${phaseLabel}] Zero retail system ledger entries allowed on dealer sale`);

        assert.deepEqual(readTableData('customers'), snapCustomers, `[${phaseLabel}] customers table mutated`);
        assert.deepEqual(readTableData('tickets'), snapRetailTickets, `[${phaseLabel}] retail tickets mutated`);
        assert.deepEqual(store.kv.get('nzm_jkr_cashback'), snapRetailCashbackKv, `[${phaseLabel}] nzm_jkr_cashback mutated`);
        assert.deepEqual(
          readTableData('store_wallets').filter((wl) => wl.type === 'treasury'),
          snapTreasuries,
          `[${phaseLabel}] treasuries mutated`
        );

        // Ensure dealer profile did NOT absorb cust_301's pre-seeded retail completed ticket!
        const rawDlr301 = readTableData('dealers').find((d) => d.id === 'dlr_301');
        assert.equal(rawDlr301.totalOrders, 0, `[${phaseLabel}] dlr_301 must not count cust_301 completed ticket`);
        assert.equal(rawDlr301.totalSpent, 0, `[${phaseLabel}] dlr_301 totalSpent must stay 0`);
        assert.equal(rawDlr301.cashbackBalance, 0, `[${phaseLabel}] dlr_301 cashbackBalance must stay 0`);
        assert.equal((store.kv.get('nzm_jkr_dealer_tx') || []).length, 0, `[${phaseLabel}] nzm_jkr_dealer_tx must not auto-heal customer ticket`);
        assert.deepEqual(readTableData('dealers').find((d) => d.id === 'dlr_ctrl_301'), snapCtrlDealer, `[${phaseLabel}] dlr_ctrl_301 mutated`);
      };

      verifyAfterReloadOrSave('after-save');
      await supabaseStorage.resetAndHydrate();
      verifyAfterReloadOrSave('after-reload');
    });

    // =========================================================================
    // CASE 2A & 2B: Collection Failure & Server Commit Failure leave zero partial state
    // =========================================================================
    await runCase('3.01-2A Cashier dealer sale rolls back cleanly if receiving wallet collection fails', async () => {
      await resetEnv();
      const origRecord = db.recordWalletReceivingPayment.bind(db);
      const snapTables = structuredClone(Array.from(store.tables.entries()));
      const snapKv = structuredClone(Array.from(store.kv.entries()));

      w.__mountTickets('dealers');
      const newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
      newBtn.click();
      await setInput(await wait(() => w.document.querySelector('#cashier-phone')), INPUT_PHONE);
      await wait(() => w.document.querySelector('#cashier-customer')?.textContent?.includes('تاجر التست 301'));
      await setInput([...w.document.querySelectorAll('input')].find((i) => i.placeholder?.includes('ID في اللعبة')), 'PLR-FAIL-A');
      [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة')).click();
      await setInput(await wait(() => w.document.querySelector('#cashier-received-amount')), '100');

      db.recordWalletReceivingPayment = () => ({ success: false, message: 'فشل تحصيل محفظة الاستقبال المحاكى' });
      try {
        rpcCalls.length = 0;
        const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
        submitBtn.click();

        await wait(() => w.document.body.textContent.includes('فشل تحصيل محفظة الاستقبال المحاكى') || w.__toasts.some((t) => t[0] === 'error'));
        await new Promise((r) => setTimeout(r, 250));
        await supabaseStorage.resetAndHydrate();

        assert.equal(rpcCalls.length, 0, 'No RPC commit may fire after atomic rollback');
        assert.deepEqual(Array.from(store.tables.entries()), snapTables, 'All tables must match initial state');
        assert.deepEqual(Array.from(store.kv.entries()), snapKv, 'All KV keys must match initial state');
      } finally {
        db.recordWalletReceivingPayment = origRecord;
      }
    });

    await runCase('3.01-2B Cashier dealer sale reverts via resetAndHydrate when server commit fails', async () => {
      await resetEnv();
      const snapTables = structuredClone(Array.from(store.tables.entries()));
      const snapKv = structuredClone(Array.from(store.kv.entries()));

      w.__mountTickets('dealers');
      const newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
      newBtn.click();
      await setInput(await wait(() => w.document.querySelector('#cashier-phone')), INPUT_PHONE);
      await wait(() => w.document.querySelector('#cashier-customer')?.textContent?.includes('تاجر التست 301'));
      await setInput([...w.document.querySelectorAll('input')].find((i) => i.placeholder?.includes('ID في اللعبة')), 'PLR-FAIL-B');
      [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة')).click();
      await setInput(await wait(() => w.document.querySelector('#cashier-received-amount')), '100');

      failNextRpc = true;
      const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
      submitBtn.click();

      await wait(() => w.document.body.textContent.includes('لم يكتمل حفظ التذكرة') || w.__toasts.some((t) => t[0] === 'error' && String(t[1]).includes('لم يكتمل')));
      assert(!w.__toasts.some((t) => t[0] === 'success' && String(t[1]).includes('تم إنشاء التذكرة')), 'Must NOT emit ticket-created success toast on failed commit');
      assert.equal(readTableData('dealer_tickets').length, 0, 'dealer_tickets must stay empty');
      assert.deepEqual(Array.from(store.tables.entries()), snapTables, 'All tables must revert cleanly');
      assert.deepEqual(Array.from(store.kv.entries()), snapKv, 'All KV keys must revert cleanly');
      assert.equal(db.getDealerTickets().length, 0, 'In-memory db after resetAndHydrate must have 0 dealer tickets');
    });

    // =========================================================================
    // CASE 3: Reverse Direction — Retail Customer Sale (department="customers")
    // =========================================================================
    await runCase('3.01-3 Reverse direction: Cashier customer sale isolates dealers even when phone collides', async () => {
      await resetEnv({ initialDealerCb: 30, initialDealerAcc: 75 });
      const snapDealers = structuredClone(readTableData('dealers'));
      const snapDealerTickets = structuredClone(readTableData('dealer_tickets'));
      const snapDealerWallets = structuredClone(readTableData('dealer_wallets'));
      const snapDealerWalletTx = structuredClone(readTableData('dealer_wallet_transactions'));
      const snapDealerTxKv = structuredClone(store.kv.get('nzm_jkr_dealer_tx'));

      w.__mountTickets('customers');
      const newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
      newBtn.click();

      await setInput(await wait(() => w.document.querySelector('#cashier-phone')), INPUT_PHONE);

      // Must match CUSTOMER 'عميل التست 301', NOT Dealer 'تاجر التست 301'!
      await wait(() => {
        const grp = w.document.querySelector('#cashier-customer');
        return grp && grp.textContent.includes('عميل التست 301') && !grp.textContent.includes('تاجر التست 301') ? grp : null;
      }, 'Expected matched profile in customer department to be عميل التست 301, NOT تاجر التست 301');

      await setInput([...w.document.querySelectorAll('input')].find((i) => i.placeholder?.includes('ID في اللعبة')), 'PLR-CUST-301');
      [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة')).click();
      await setInput(await wait(() => w.document.querySelector('#cashier-received-amount')), '100');

      const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
      submitBtn.click();

      await wait(() => readTableData('tickets').length === 1, 'Expected 1 retail ticket committed');
      await db.flushFinancialChanges();

      const assertRetailAfter = (phaseLabel) => {
        const retailTickets = db.getTickets();
        assert.equal(retailTickets.length, 1, `[${phaseLabel}] Expected 1 customer ticket`);
        const t = retailTickets[0];
        assert.equal(t.department, 'customers', `[${phaseLabel}] department`);
        assert.equal(t.customerId, 'cust_301', `[${phaseLabel}] customerId`);
        assert.equal(t.customerName, 'عميل التست 301', `[${phaseLabel}] customerName`);
        assert.equal(t.receivedAmount, 100, `[${phaseLabel}] receivedAmount`);
        assert.equal(t.cashbackEarned, 1, `[${phaseLabel}] cashbackEarned (1%)`);
        assert.equal(t.netProfit, 24, `[${phaseLabel}] netProfit = 100 - 70 - 5 - 1`);

        const sysTx = db.getStoreWalletTransactions();
        assert.equal(sysTx.filter((x) => x.walletId === 'w_op_301' && x.type === 'deposit' && x.sourceTicketId === t.id).length, 1);
        assert.equal(sysTx.filter((x) => x.walletId === 'w_profits' && x.sourceTicketId === t.id).length, 1);
        assert.equal(sysTx.filter((x) => x.walletId === 'w_cashback' && x.sourceTicketId === t.id).length, 1);
        assert.equal(sysTx.filter((x) => x.walletId === 'w_operating_expenses' && x.sourceTicketId === t.id).length, 1);
        assert.equal(sysTx.filter((x) => String(x.walletId || '').startsWith('mw_')).length, 0, `[${phaseLabel}] Zero dealer system tx allowed`);

        assert.deepEqual(readTableData('dealers'), snapDealers, `[${phaseLabel}] dealers mutated`);
        assert.deepEqual(readTableData('dealer_tickets'), snapDealerTickets, `[${phaseLabel}] dealer_tickets mutated`);
        assert.deepEqual(readTableData('dealer_wallets'), snapDealerWallets, `[${phaseLabel}] dealer_wallets mutated`);
        assert.deepEqual(readTableData('dealer_wallet_transactions'), snapDealerWalletTx, `[${phaseLabel}] dealer_wallet_transactions mutated`);
        assert.deepEqual(store.kv.get('nzm_jkr_dealer_tx'), snapDealerTxKv, `[${phaseLabel}] nzm_jkr_dealer_tx mutated`);
      };

      assertRetailAfter('after-save');
      await supabaseStorage.resetAndHydrate();
      assertRetailAfter('after-reload');
    });

    // =========================================================================
    // CASE 4: Direct db invariants (read-side purity, recalculateAllDealerProfiles, ID precedence, replay/display-number collision)
    // =========================================================================
    await runCase('3.01-4 db read purity, recalculateAllDealerProfiles isolation, internal ID precedence, and same-number replay guard', async () => {
      await resetEnv({ includePreRetailTicket: true });

      // 4a. getDealerTickets must NOT mutate stored tickets when reading unreferred ticket
      store.tables.get('dealer_tickets').push({
        id: 'dtkt_read_pure',
        data: {
          id: 'dtkt_read_pure',
          ticketNumber: 'DLR-PURE-1',
          department: 'dealers',
          customerId: 'dlr_301',
          customerName: 'تاجر التست 301',
          customerPhone: SHARED_PHONE,
          status: 'new',
          referralCommissionEarned: 5,
          netProfit: 20,
          totalProfitMargin: 20,
          createdAt: '2026-12-18T08:00:00.000Z',
        },
      });
      await supabaseStorage.resetAndHydrate();
      rpcCalls.length = 0;
      const beforeRead = structuredClone(readTableData('dealer_tickets'));
      db.getDealerTickets();
      await db.flushFinancialChanges();
      assert.equal(rpcCalls.length, 0, 'getDealerTickets must perform zero writes/RPC commits');
      assert.deepEqual(readTableData('dealer_tickets'), beforeRead, 'getDealerTickets must not mutate stored dealer_tickets');

      // 4b. recalculateAllDealerProfiles must count ONLY dealer tickets, not customer completed tickets
      db.recalculateAllDealerProfiles();
      await db.flushFinancialChanges();
      const dlrAfterRecalcAll = db.getDealerById('dlr_301');
      assert.equal(dlrAfterRecalcAll.totalOrders, 0, 'recalculateAllDealerProfiles must not count cust_301 completed ticket');
      assert.equal(dlrAfterRecalcAll.totalSpent, 0, 'recalculateAllDealerProfiles must keep dlr_301 totalSpent=0');

      // 4c. getDealerTicketById must prefer internal id over colliding display ticketNumber
      store.tables.set('dealer_tickets', [
        {
          id: 'dt_first',
          data: { id: 'dt_first', ticketNumber: 'DT-MATCH', department: 'dealers', customerId: 'dlr_301', customerName: 'first', status: 'new', createdAt: '2026-12-18T09:00:00.000Z' },
        },
        {
          id: 'DT-MATCH',
          data: { id: 'DT-MATCH', ticketNumber: 'DT-OTHER', department: 'dealers', customerId: 'dlr_301', customerName: 'exact-id', status: 'new', createdAt: '2026-12-18T09:01:00.000Z' },
        },
      ]);
      await supabaseStorage.resetAndHydrate();
      assert.equal(db.getDealerTicketById('DT-MATCH')?.customerName, 'exact-id', 'getDealerTicketById must resolve exact internal id first');

      // 4d. Same display number across dealer & customer + replay idempotency on receiving wallet
      await resetEnv();
      const r1 = db.recordWalletReceivingPayment('w_op_301', 'line_301', 100, 'JKR-2026-3010', 'تاجر التست 301', undefined, { ticketId: 'tkt_dlr_same', isDealer: true });
      const r1Replay = db.recordWalletReceivingPayment('w_op_301', 'line_301', 100, 'JKR-2026-3010', 'تاجر التست 301', undefined, { ticketId: 'tkt_dlr_same', isDealer: true });
      const r2 = db.recordWalletReceivingPayment('w_op_301', 'line_301', 80, 'JKR-2026-3010', 'عميل التست 301', undefined, { ticketId: 'tkt_cust_same', isDealer: false });
      assert.equal(r1.success, true);
      assert.equal(r1Replay.success, true);
      assert.equal(r2.success, true);
      await db.flushFinancialChanges();

      const opAfter = db.getStoreWallets().find((w) => w.id === 'w_op_301');
      assert.equal(opAfter.balance, 280, '100 initial + 100 dealer (once) + 80 customer (once) = 280');
      const deposits = db.getStoreWalletTransactions().filter((tx) => tx.walletId === 'w_op_301' && tx.type === 'deposit');
      assert.equal(deposits.length, 2, 'Expected 2 distinct deposit entries by sourceTicketId');
      assert(deposits.some((d) => d.sourceTicketId === 'tkt_dlr_same' && d.amount === 100));
      assert(deposits.some((d) => d.sourceTicketId === 'tkt_cust_same' && d.amount === 80));
    });

    // =========================================================================
    // CASE 5: Unregistered phone auto-creation in department="dealers" creates Dealer, not Customer
    // =========================================================================
    await runCase('3.01-5 Unregistered phone in department="dealers" auto-creates Dealer and leaves customers untouched', async () => {
      await resetEnv();
      const snapCustomers = structuredClone(readTableData('customers'));
      const snapRetailTickets = structuredClone(readTableData('tickets'));

      w.__mountTickets('dealers');
      const newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
      newBtn.click();

      await setInput(await wait(() => w.document.querySelector('#cashier-phone')), '01077776666');
      await setInput([...w.document.querySelectorAll('input')].find((i) => i.placeholder?.includes('ID في اللعبة')), 'PLR-NEW-DLR');
      [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة')).click();
      await setInput(await wait(() => w.document.querySelector('#cashier-received-amount')), '100');

      const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
      submitBtn.click();

      await wait(() => readTableData('dealer_tickets').length === 1, 'Expected auto-dealer ticket saved');
      await db.flushFinancialChanges();
      await supabaseStorage.resetAndHydrate();

      const dealers = db.getDealers(true);
      assert.equal(dealers.length, 3, 'Expected 1 newly auto-created dealer alongside 2 seeded dealers');
      const createdDealer = dealers.find((d) => d.phone.includes('1077776666'));
      assert(createdDealer, 'Auto-created party must exist in dealers table');
      assert(createdDealer.id.startsWith('dlr_'), `Expected dealer ID prefix dlr_, got ${createdDealer.id}`);
      assert.equal(db.getDealerTickets()[0].customerId, createdDealer.id);
      assert.deepEqual(readTableData('customers'), snapCustomers, 'Zero new customers may be created from dealers cashier');
      assert.deepEqual(readTableData('tickets'), snapRetailTickets, 'Zero retail tickets may be created');
    });

    assert.equal(failed, 0, `${failed} case(s) failed`);
    console.log(`ALL 3.01 DEALER SALE ISOLATION TESTS PASSED: ${cases.length}/${cases.length}`);
  } finally {
    w.__unmountTickets();
    dom.window.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
