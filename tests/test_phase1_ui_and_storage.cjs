// Real React DOM (jsdom) + SupabaseStorageAdapter atomic rollback integration tests for Phase 1 Review Defects 3, 4, and 5.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM, VirtualConsole } = require(process.env.ERP_JSDOM_MODULE || 'jsdom');

const ROOT = path.resolve(__dirname, '..');

async function testDefect3AtomicStorageAdapter() {
  const tables = new Map([
    ['customers', [{ id: 'cust_1', data: { id: 'cust_1', code: 'C1', name: 'Cust 1', phone: '+201000000001', cashbackBalance: 20, referralWalletBalance: 0, accountBalance: 0, balance: 0, status: 'active', isFrozen: false } }]],
    ['store_wallets', [{ id: 'treasury_cashback', data: { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', currency: 'EGP', balance: 50 } }]],
    ['customer_notes', []],
    ['tickets', []],
    ['store_wallet_transactions', []],
  ]);
  const kv = new Map([['nzm_jkr_cashback', [{ id: 'u1', customerId: 'cust_1', walletType: 'cashback', type: 'earned', amount: 20 }]]]);
  const rpcCalls = [];

  globalThis.__p1Transport = {
    from(table) {
      return {
        select() {
          let start = 0;
          let end = Infinity;
          const q = {
            order() { return q; },
            range(a, b) { start = a; end = b + 1; return q; },
            then(ok, bad) {
              const rows = table === 'system_kv'
                ? [...kv].map(([key, value]) => ({ key, value }))
                : (tables.get(table) || []);
              return Promise.resolve({ data: structuredClone(rows.slice(start, end)), error: null }).then(ok, bad);
            },
          };
          return q;
        },
      };
    },
    channel() { return { on() { return this; }, subscribe() { return this; } }; },
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok' } } }),
      signOut: async () => {},
    },
    async rpc(fnName, args) {
      rpcCalls.push({ fnName, args: structuredClone(args) });
      for (const c of args.p_changes) {
        if (c.table === 'system_kv') {
          if (c.after === null) kv.delete(c.id);
          else kv.set(c.id, c.after);
          continue;
        }
        const list = tables.get(c.table) || [];
        const idx = list.findIndex((r) => r.id === c.id);
        if (c.after === null) {
          if (idx >= 0) list.splice(idx, 1);
        } else if (idx >= 0) {
          list[idx] = { id: c.id, data: c.after };
        } else {
          list.push({ id: c.id, data: c.after });
        }
        tables.set(c.table, list);
      }
      return { data: { committedAt: new Date().toISOString() }, error: null };
    },
  };

  const build = await esbuild.build({
    stdin: {
      contents: "export {supabaseStorage} from './src/database/supabaseStorage';",
      resolveDir: ROOT,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'mock-supa',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: 'export const supabase = globalThis.__p1Transport;',
          }));
        },
      },
    ],
  });

  const m = new Module(path.resolve('p1-storage-test.cjs'), undefined);
  m.filename = path.resolve('p1-storage-test.cjs');
  m.paths = Module._nodeModulePaths(ROOT);
  m._compile(build.outputFiles[0].text, m.filename);
  const { supabaseStorage } = m.exports;

  while (!supabaseStorage.isStorageHydrated()) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await supabaseStorage.waitForHydration();

  // Enqueue an unrelated pending note write BEFORE the failing atomic ticket batch
  supabaseStorage.setItem('nzm_jkr_notes', [{ id: 'note_unrelated', content: 'keep me' }]);

  assert.throws(() => {
    supabaseStorage.runAtomicLocalBatch(() => {
      const custs = supabaseStorage.getItem('nzm_jkr_customers', []);
      custs[0].cashbackBalance = 10;
      supabaseStorage.setItem('nzm_jkr_customers', custs);

      const txs = supabaseStorage.getItem('nzm_jkr_cashback', []);
      txs.unshift({ id: 'wtx_fail', customerId: 'cust_1', walletType: 'cashback', type: 'redeemed', amount: 10 });
      supabaseStorage.setItem('nzm_jkr_cashback', txs);

      supabaseStorage.setItem('nzm_jkr_tickets', [{ id: 'tkt_fail', ticketNumber: 'JKR-FAIL', cashbackUsed: 10 }]);

      throw new Error('simulated receiving wallet failure');
    });
  }, /simulated receiving wallet failure/);

  // Wait past the 150ms debounce timer
  await new Promise((r) => setTimeout(r, 260));

  // Verify cache rolled back cleanly AND debounce timer committed ONLY the unrelated note!
  assert.equal(supabaseStorage.getItem('nzm_jkr_customers', [])[0].cashbackBalance, 20);
  assert.equal(supabaseStorage.getItem('nzm_jkr_cashback', []).length, 1);
  assert.equal(supabaseStorage.getItem('nzm_jkr_tickets', []).length, 0);

  assert.equal(rpcCalls.length, 1);
  assert.deepEqual(rpcCalls[0].args.p_changes.map((c) => c.table), ['customer_notes']);
  assert.equal(tables.get('customers')[0].data.cashbackBalance, 20);
  assert.equal(tables.get('tickets').length, 0);
  console.log('PASS [Defect 3]: runAtomicLocalBatch rolls back cache & blocks 150ms debounced RPC while preserving unrelated pending writes');
}

async function testDefects4And5RealDOM(sqlTransport) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-ui-'));
  const entry = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { TicketEditModal } from './src/modules/tickets/TicketEditModal';
    import { TicketsModule } from './src/modules/tickets/TicketsModule';

    window.__mountEditModal = (props) => {
      if (!window.__editRoot) window.__editRoot = createRoot(document.getElementById('edit-root'));
      window.__editRoot.render(React.createElement(TicketEditModal, props));
    };
    window.__unmountEditModal = () => { if (window.__editRoot) { window.__editRoot.unmount(); window.__editRoot = null; } };

    window.__mountTickets = () => {
      if (!window.__tktRoot) window.__tktRoot = createRoot(document.getElementById('tkt-root'));
      window.__tktRoot.render(React.createElement(TicketsModule, { department: 'customers' }));
    };
    window.__unmountTickets = () => { if (window.__tktRoot) { window.__tktRoot.unmount(); window.__tktRoot = null; } };
  `;

  await esbuild.build({
    stdin: { contents: entry, resolveDir: ROOT, loader: 'tsx' },
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    format: 'iife',
    outfile: path.join(dir, 'ui.bundle.js'),
    plugins: [
      {
        name: 'ui-boundaries',
        setup(b) {
          b.onResolve({ filter: /database\/db$/ }, () => ({ path: 'db', namespace: 'mock' }));
          b.onResolve({ filter: /context\/AuthContext$/ }, () => ({ path: 'auth', namespace: 'mock' }));
          b.onResolve({ filter: /context\/NotificationContext$/ }, () => ({ path: 'notify', namespace: 'mock' }));
          b.onResolve({ filter: /context\/HistoryContext$/ }, () => ({ path: 'hist', namespace: 'mock' }));
          b.onResolve({ filter: /financial\/jkrWalletEngine$/ }, () => ({ path: 'jkr', namespace: 'mock' }));
          b.onResolve({ filter: /pricing\/pricingEngine$/ }, () => ({ path: 'pricing', namespace: 'mock' }));
          b.onResolve({ filter: /utils\/invoiceImageGenerator$/ }, () => ({ path: 'inv', namespace: 'mock' }));

          b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => {
            if (args.path === 'db') {
              return {
                contents: 'export const db = new Proxy({}, { get: (_, k) => (...a) => { if (typeof window.__db[k] !== "function") throw new Error("Missing mock db." + String(k)); return window.__db[k](...a); } });',
                loader: 'js',
              };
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
            if (args.path === 'jkr') {
              return {
                contents: `export const JKRWalletEngine = {
                  getWallets: () => [],
                  getWalletById: () => null,
                  getWalletEffectivePointCost: () => ({ totalCostEGP: 40, totalCostUSD: 1, effectiveExchangeRate: 40 }),
                  evaluateProductWalletAvailability: () => ({ isAvailable: true, selectedWallet: { id: 'jw1', name: 'JKR', pointsBalance: 9999 } }),
                };`,
                loader: 'js',
              };
            }
            if (args.path === 'pricing') {
              return {
                contents: `export const PricingEngine = {
                  getPricingConfig: () => ({ version: 1, rateUSD_EGP: 40, defaultProfitMarginPercent: 10, fixedCostMode: 'manual', manualFixedCostEGP: 5, cashbackPercent: 0, referralPercent: 0, reservePercent: 0, developmentPercent: 0, offersPercent: 0 }),
                  getEffectiveProductPrice: (p) => p?.sellingPriceEGP || p?.price || 100,
                  validateAndRefreshTicketItem: (it) => ({ item: it, priceChanged: false }),
                  calculateSellingPrice: () => ({ finalSellingPriceEGP: 100, fixedCostPerOrderEGP: 5, cashbackAmountEGP: 0, referralAmountEGP: 0, reserveAmountEGP: 0, developmentAmountEGP: 0, offersAmountEGP: 0, targetMarkupEGP: 25, netRealizedCompanyProfitEGP: 25 }),
                };`,
                loader: 'js',
              };
            }
            return { contents: 'export const copyTicketInvoiceToClipboard = async () => true; export const downloadTicketInvoiceImage = async () => true;', loader: 'js' };
          });
        },
      },
    ],
  });

  const vcon = new VirtualConsole();
  vcon.on('error', (...a) => console.error('JSDOM err:', ...a));
  vcon.on('jsdomError', (e) => console.error('JSDOM error:', e));
  const dom = new JSDOM('<html dir="rtl"><body><div id="edit-root"></div><div id="tkt-root"></div></body></html>', {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://test.invalid',
    virtualConsole: vcon,
  });
  const w = dom.window;
  w.structuredClone = globalThis.structuredClone;
  w.scrollTo = () => {};
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });

  const wait = async (fn, errMsg = 'DOM state timeout') => {
    for (let i = 0; i < 200; i++) {
      const val = fn();
      if (val) return val;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(errMsg);
  };

  const setInput = async (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 25));
  };

  try {
    const gamesTree = [
      {
        id: 'game_1',
        name: 'TestGame',
        cashbackEnabled: false,
        referralEnabled: false,
        sections: [{ id: 'sec_1', name: 'Sec1' }],
        products: [
          { id: 'prod_1', name: 'Pack 100', sectionId: 'sec_1', sellingPriceEGP: 100, costPriceEGP: 70, fixedCostPerOrder: 0, pointsCostPerUnit: 0, isCashbackEnabled: false, isReferralEnabled: false },
          { id: 'prod_a', name: 'Pack A', sectionId: 'sec_1', sellingPriceEGP: 60, costPriceEGP: 40, fixedCostPerOrder: 5, pointsCostPerUnit: 0, isCashbackEnabled: false, isReferralEnabled: false },
          { id: 'prod_b', name: 'Pack B', sectionId: 'sec_1', sellingPriceEGP: 40, costPriceEGP: 30, fixedCostPerOrder: 0, pointsCostPerUnit: 0, isCashbackEnabled: false, isReferralEnabled: false },
        ],
      },
    ];

    let state = {};
    const resetMockDb = () => {
      state = {
        tickets: [],
        customers: [
          { id: 'c_zero', code: 'C0', name: 'Zero Test Customer', phone: '01000000055', cashbackBalance: 100, referralWalletBalance: 0, accountBalance: 0, balance: 0, status: 'active', isFrozen: false, loyaltyTier: 'normal' },
        ],
        wallets: [
          { id: 'w_op_1', name: 'Vodafone Op', type: 'operating', currency: 'EGP', balance: 0, numbers: [{ id: 'n_1', phoneNumber: '01011111111', currentBalance: 0, isPrimary: true, status: 'active', dailyLimit: 500000, monthlyLimit: 500000 }] },
          { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', currency: 'EGP', balance: 150 },
        ],
        receivingCalls: [],
        reconcileCalls: [],
        savedTickets: [],
        forceReceivingFail: false,
        forceStockFail: false,
        stock: 5,
        points: 50,
        walletEntries: [],
        flushes: 0,
      };
    };
    resetMockDb();

    w.__user = { id: 'usr_admin', role: 'admin', fullName: 'QA Admin', username: 'qa_admin' };
    w.__toasts = [];
    w.__db = {
      getCustomers: () => state.customers,
      getCustomerById: (id) => state.customers.find((c) => c.id === id),
      saveCustomer: (c) => { const idx = state.customers.findIndex((x) => x.id === c.id); if (idx >= 0) state.customers[idx] = structuredClone(c); else state.customers.push(structuredClone(c)); },
      getDealers: () => [],
      getDealerById: () => undefined,
      saveDealer: () => {},
      getTicketById: (id) => state.tickets.find((t) => t.id === id),
      getTickets: () => state.tickets,
      getDealerTicketById: () => undefined,
      getDealerTickets: () => [],
      getCustomerModuleSettings: () => ({}),
      hasPhoneNumberUsedFirstShipping: () => false,
      isPhoneTaken: () => false,
      validateCoupon: () => ({ isValid: false }),
      incrementCouponUsage: () => {},
      updateTicketStatus: () => {},
      addCustomerNote: () => {},
      addDealerNote: () => {},
      addDealerUnifiedWalletTransaction: () => ({ id: 'dutx_1' }),
      saveStoreWallet: () => {},
      deleteStoreWallet: () => {},
      deleteTicket: () => {},
      deleteDealerTicket: () => {},
      restoreTicket: () => {},
      rateTicket: () => {},
      completeTopUpTicket: () => ({ success: true }),
      saveTicket: (t) => { state.savedTickets.push(structuredClone(t)); const i = state.tickets.findIndex((x) => x.id === t.id); if (i >= 0) state.tickets[i] = t; else state.tickets.push(t); },
      saveDealerTicket: () => {},
      getGames: () => gamesTree,
      getGameTree: () => gamesTree,
      getFirstShippingGameTree: () => [],
      getStoreWallets: () => state.wallets,
      getFinancialTreasuries: () => state.wallets.filter((wl) => wl.type === 'treasury'),
      getTreasuryAvailability: () => ({ funded: 150, reserved: 0, available: 150 }),
      getDealerWallets: () => [],
      getSettlements: () => [],
      getCoupons: () => [],
      hasValidReferrer: () => false,
      checkPlayerGameIdOwnership: () => ({ isAllowed: true }),
      checkProductAvailability: () => ({ isAvailable: true }),
      validateWalletNumberLimits: () => ({ allowed: true }),
      validateCreditUsageFunding: () => ({ allowed: true }),
      runAtomicAction: (fn) => {
        const snap = structuredClone(state);
        try {
          return fn();
        } catch (err) {
          state = snap;
          throw err;
        }
      },
      consumeTicketProductStock: (ticket) => {
        if (!state.forceStockFail) return true;
        assert.equal(ticket.items.length, 2, 'Exercise failure on a multi-item sale');
        // First item is consumed before the second fails.
        state.stock -= 1;
        state.points -= 10;
        return false;
      },
      debitCashbackFromSystemWallet: () => { state.walletEntries.push('cashback debit'); },
      creditCashbackToSystemWallet: () => {},
      debitReferralFromSystemWallet: () => {},
      creditReferralToSystemWallet: () => {},
      debitTrustFromSystemWallet: () => {},
      creditTrustToSystemWallet: () => {},
      recordProfitOrLossToSystemWallet: () => {},
      recordOperatingExpenseToSystemWallet: () => {},
      addUnifiedWalletTransaction: () => ({ id: 'utx_1' }),
      recordWalletReceivingPayment: (...a) => {
        state.receivingCalls.push(a);
        if (state.forceReceivingFail) return { success: false, message: 'محفظة الاستقبال غير متاحة' };
        return { success: true };
      },
      flushFinancialChanges: async () => { state.flushes++; },
      logAction: () => {},
      getExchangeRate: () => 50,
      getExpenses: () => [],
      getDepositBondsFIFO: () => [],
      addSafeTransaction: () => {},
      reconcileTicketEdit: (oldT, newT) => { state.reconcileCalls.push({ oldT, newT }); return { updatedTicket: newT, adjustments: [] }; },
      recalculateCustomerProfile: () => {},
      recalculateDealerProfile: () => {},
      getItem: (_, d) => d,
      setItem: () => true,
      subscribe: () => () => {},
    };

    w.eval(fs.readFileSync(path.join(dir, 'ui.bundle.js'), 'utf8'));

    // --- PART A: TicketEditModal Defect 5 Tests ---
    const twoItemTicket = {
      id: 'tkt_2items',
      ticketNumber: 'JKR-2026-2222',
      department: 'customers',
      customerId: 'c_zero',
      customerName: 'Zero Test Customer',
      customerPhone: '01000000055',
      platformSource: 'whatsapp',
      gameName: 'TestGame',
      gameSection: 'Sec1',
      gameProductName: 'Pack 100 (+1 باقات)',
      playerGameId: 'P1',
      items: [
        { id: 'it1', gameId: 'game_1', gameName: 'TestGame', sectionId: 'sec_1', sectionName: 'Sec1', productId: 'prod_a', productName: 'Pack A', playerGameId: 'P1', quantity: 1, unitPrice: 60, totalPrice: 60, costPrice: 40, fixedCostEGP: 5, cashbackAmountEGP: 0, referralAmountEGP: 0 },
        { id: 'it2', gameId: 'game_1', gameName: 'TestGame', sectionId: 'sec_1', sectionName: 'Sec1', productId: 'prod_b', productName: 'Pack B', playerGameId: 'P2', quantity: 1, unitPrice: 40, totalPrice: 40, costPrice: 30, fixedCostEGP: 0, cashbackAmountEGP: 0, referralAmountEGP: 0 },
      ],
      requiredAmount: 100,
      totalProductsAmount: 100,
      totalCostAmount: 70,
      fixedCostAmount: 5,
      cashbackEarned: 0,
      referralCommissionEarned: 0,
      receivedAmount: 100,
      overpaymentAmount: 0,
      shortageAmount: 0,
      netProfit: 25,
      totalProfitMargin: 25,
      stockDeducted: true,
      paymentWalletId: 'w_op_1',
      paymentWallet: 'Vodafone Op',
      status: 'completed',
      createdAt: '2026-12-17T02:00:00Z',
    };

    let updatedFromEdit = [];
    w.__mountEditModal({
      isOpen: true,
      onClose: () => {},
      ticket: structuredClone(twoItemTicket),
      department: 'customers',
      onTicketUpdated: (u) => updatedFromEdit.push(u),
    });

    const findReceivedInput = () => {
      const lbl = [...w.document.querySelectorAll('form label')].find((l) => l.textContent.includes('المبلغ المستلم'));
      return lbl?.parentElement?.querySelector('input');
    };
    const receivedInp = await wait(() => {
      const inp = findReceivedInput();
      return inp && Number(inp.value) === 100 ? inp : null;
    }, 'Expected receivedAmount=100 input in TicketEditModal');
    const editForm = w.document.querySelector('form');
    // Confirm initial live profit displays 25.00 ج (100 - 70 - 5)
    await wait(() => editForm.textContent.includes('25.00 ج'), 'Expected initial netProfit 25.00 in preview');

    // Change ONLY receivedAmount to 80
    await setInput(receivedInp, '80');
    await wait(() => editForm.textContent.includes('5.00 ج'), 'Expected live preview netProfit to update immediately to 5.00 ج');

    editForm.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => updatedFromEdit.length === 1);
    const savedEdit = updatedFromEdit[0];
    assert.equal(savedEdit.items.length, 2, 'Both ticket items must be preserved after editing receivedAmount');
    assert.equal(savedEdit.receivedAmount, 80);
    assert.equal(savedEdit.shortageAmount, 20);
    assert.equal(savedEdit.netProfit, 5);
    assert.equal(savedEdit.stockDeducted, true);

    // Non-financial notes edit on stockDeducted=false ticket must preserve stockDeducted=false & original netProfit
    updatedFromEdit = [];
    w.__mountEditModal({
      isOpen: true,
      onClose: () => {},
      ticket: { ...structuredClone(twoItemTicket), id: 'tkt_unstocked', ticketNumber: 'JKR-UNSTOCK', stockDeducted: false, netProfit: 17.5, totalProfitMargin: 17.5 },
      department: 'customers',
      onTicketUpdated: (u) => updatedFromEdit.push(u),
    });
    await wait(() => w.document.querySelector('form textarea'));
    await setInput(w.document.querySelector('form textarea'), 'ملاحظة بدون تعديل مالي');
    w.document.querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await wait(() => updatedFromEdit.length === 1);
    assert.equal(updatedFromEdit[0].stockDeducted, false, 'Non-financial edit must keep stockDeducted=false');
    assert.equal(updatedFromEdit[0].items.length, 2);
    assert.equal(updatedFromEdit[0].netProfit, 17.5, 'Non-financial edit must keep original netProfit');
    w.__unmountEditModal();
    console.log('PASS [Defect 5]: TicketEditModal updates preview on receivedAmount change, preserves multi-item carts, and keeps stockDeducted unchanged');

    // --- PART B: TicketsModule Real UI Tests for Defect 4 (explicit 0 & 100% credit) + Defect 3 (rollback) ---
    resetMockDb();
    w.__toasts.length = 0;
    w.__mountTickets();
    let newBtn = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find((b) => b.textContent.includes('تذكرة جديدة')));
    newBtn.click();

    const phoneInp = await wait(() => w.document.querySelector('#cashier-phone'));
    await setInput(phoneInp, '01000000055');
    // Select player ID and click + إضافة باقة
    const playerIdInp = [...w.document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('ID في اللعبة'));
    assert(playerIdInp, 'Expected player ID input in cashier form');
    await setInput(playerIdInp, '99887766');
    const addPkgBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة'));
    assert(addPkgBtn, 'Expected إضافة باقة button');
    addPkgBtn.click();

    const recAmtInp = await wait(() => w.document.querySelector('#cashier-received-amount'));
    // Test explicit '0' entered for receivedAmount on 100 EGP sale (cost 70, op 0)
    await setInput(recAmtInp, '0');
    const submitBtn = [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة'));
    assert(submitBtn, 'Expected إنشاء التذكرة submit button');
    submitBtn.click();

    try {
      await wait(() => state.savedTickets.length >= 1, 'Timeout waiting for Defect 4a savedTicket');
    } catch (e) {
      throw new Error(e.message + ' | toasts=' + JSON.stringify(w.__toasts));
    }
    const tZero = state.savedTickets.at(-1);
    assert.equal(tZero.receivedAmount, 0, 'Explicit 0 must save as 0 (not undefined->100)');
    assert.equal(tZero.shortageAmount, 100, 'Explicit 0 must record full 100 shortage');
    assert.equal(tZero.netProfit, -70, 'Explicit 0 received on cost 70 -> -70 netProfit');
    assert.equal(state.receivingCalls.length, 0, 'Explicit 0 cash must NOT call recordWalletReceivingPayment');
    console.log('PASS [Defect 4a]: Real cashier UI saves explicit 0 receivedAmount with 100 shortage, -70 profit, and zero cash receipt');

    // Wait & close success modal so the cashier modal resets cleanly
    const closeSuccess1 = await wait(() => [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'إغلاق'));
    closeSuccess1.click();
    await wait(() => !w.document.querySelector('#cashier-phone'));

    // Test 100% credit payment + rollback on receiving failure
    resetMockDb();
    w.__toasts.length = 0;
    newBtn.click();
    await wait(() => w.document.querySelector('#cashier-phone') && [...w.document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('ID في اللعبة')));
    await setInput(w.document.querySelector('#cashier-phone'), '01000000055');
    await setInput([...w.document.querySelectorAll('input')].find((i) => i.placeholder && i.placeholder.includes('ID في اللعبة')), '55443322');
    [...w.document.querySelectorAll('button')].find((b) => b.textContent.includes('إضافة باقة')).click();
    await wait(() => [...w.document.querySelectorAll('label')].find((l) => l.textContent.includes('رصيد الكاش باك')));
    // Check cashback checkbox
    const cbCheckbox = [...w.document.querySelectorAll('input[type="checkbox"]')].find((cb) => cb.closest('label')?.textContent?.includes('رصيد الكاش باك'));
    assert(cbCheckbox, 'Expected cashback usage checkbox');
    cbCheckbox.click();
    await new Promise((r) => setTimeout(r, 30));

    // Leave received blank -> 100% credit covered -> requiredCash = 0, receivedAmount = 0, netProfit = 30
    [...w.document.querySelectorAll('button')].find((b) => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة')).click();
    try {
      await wait(() => state.savedTickets.length >= 1, 'Timeout waiting for Defect 4b savedTicket');
    } catch (e) {
      throw new Error(e.message + ' | toasts=' + JSON.stringify(w.__toasts));
    }
    const tCredit = state.savedTickets.at(-1);
    assert.equal(tCredit.cashbackUsed, 100);
    assert.equal(tCredit.receivedAmount, 0);
    assert.equal(tCredit.shortageAmount, 0);
    assert.equal(tCredit.netProfit, 30);
    assert.equal(state.receivingCalls.length, 0, '100% credit payment must NOT create cash receipt');
    console.log('PASS [Defect 4b]: Real cashier UI 100% credit payment computes netProfit=30 with zero cash receipt');

    // Wait & close success modal before Defect 3-UI
    const closeSuccess2 = await wait(() => [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'إغلاق'));
    closeSuccess2.click();
    await wait(() => !w.document.querySelector('#cashier-phone'));

    for (const scenario of ['receiving', 'stock']) {
      resetMockDb();
      w.__toasts.length = 0;
      state.customers[0].cashbackBalance = 20;
      state.forceReceivingFail = scenario === 'receiving';
      state.forceStockFail = scenario === 'stock';
      newBtn.click();
      await wait(() => w.document.querySelector('#cashier-phone') && w.document.querySelector('input[aria-label="معرّف اللاعب"]'));
      await setInput(w.document.querySelector('#cashier-phone'), '01000000055');
      const playerInput = w.document.querySelector('input[aria-label="معرّف اللاعب"]');
      const addPack = () => [...w.document.querySelectorAll('button')].find(b => b.textContent.includes('إضافة باقة')).click();
      await setInput(playerInput, '11223344');
      addPack();
      if (scenario === 'stock') {
        await setInput(playerInput, '11223345');
        addPack();
      }
      const cb = await wait(() => [...w.document.querySelectorAll('input[type="checkbox"]')].find(c => c.closest('label')?.textContent?.includes('رصيد الكاش باك')));
      cb.click();
      await new Promise(r => setTimeout(r, 30));
      const before = structuredClone(state);
      [...w.document.querySelectorAll('button')].find(b => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة')).click();
      const expected = scenario === 'stock' ? 'تعذر خصم المخزون' : 'محفظة الاستقبال غير متاحة';
      await wait(() => w.document.body.textContent.includes(expected) ||
        w.__toasts.some(args => args.join(' ').includes(expected)), `Expected cashier feedback on ${scenario} failure`);
      assert.deepEqual(state, before, 'Failed sale must leave all balances, inventory and ledger unchanged');
      w.__unmountTickets();
      w.__mountTickets();
      await wait(() => [...w.document.querySelectorAll('#tkt-root button')].some(b => b.textContent.includes('تذكرة جديدة')));
      newBtn = [...w.document.querySelectorAll('#tkt-root button')].find(b => b.textContent.includes('تذكرة جديدة'));
      console.log(`PASS: Real cashier rolls back the full sale on ${scenario} failure`);
    }

    w.__unmountTickets();
    resetMockDb();
    const completed = { ...tZero, status: 'completed', completedAt: new Date().toISOString() };
    state.tickets = [
      completed,
      { ...completed, id: 'r2_cash', ticketNumber: 'R2-CASH', receivedAmount: 47.18 },
      { ...completed, id: 'r2_legacy', ticketNumber: 'R2-LEGACY', receivedAmount: undefined, requiredAmount: 20 },
    ];
    w.__mountTickets();
    const incoming = await wait(() => {
      const el = w.document.querySelector('[title="إجمالي الوارد المحصل بالوردية"] span:last-child');
      return /67[.,]18/.test(el?.textContent) ? el : null;
    }, 'Expected loaded shift cash totals');
    const filterCard = [...w.document.querySelectorAll('span')].find(el => el.textContent === 'إيراد الوردية المفلتر');
    assert.match(incoming.textContent, /67[.,]18/);
    assert.match(filterCard.parentElement.parentElement.querySelector('strong').textContent, /67[.,]18/);
    w.__unmountTickets();
    console.log('PASS: Both shift totals include actual and legacy cash while preserving explicit zero');

    if (sqlTransport) {
      const { db, supabaseStorage } = await loadSqlBackedDatabase(sqlTransport);
      const actualMethods = new Set([
        'getCustomers', 'getCustomerById', 'getStoreWallets', 'getFinancialTreasuries',
        'getTickets', 'getDealerTickets', 'getSettlements', 'getGameTree', 'getGames',
        'getFirstShippingGameTree', 'getCustomerModuleSettings', 'getVaultBalance',
        'saveTicket', 'saveCustomer', 'runAtomicAction', 'recordWalletReceivingPayment',
        'flushFinancialChanges', 'consumeTicketProductStock', 'getTreasuryAvailability',
        'validateCreditUsageFunding', 'addUnifiedWalletTransaction', 'addStoreWalletTransaction',
        'addSafeTransaction', 'debitCashbackFromSystemWallet', 'creditCashbackToSystemWallet',
        'recordProfitOrLossToSystemWallet', 'recordOperatingExpenseToSystemWallet',
        'completeTopUpTicket', 'getShiftDistributionPlan', 'closeDistributedShift',
      ]);
      w.__db = new Proxy(w.__db, {
        get(mock, key) { return actualMethods.has(key) ? (...args) => db[key](...args) : mock[key]; },
      });
      w.__user = { id: 'usr_cashier', role: 'cashier', fullName: 'Cashier E2E', username: 'cashier_e2e' };
      w.__toasts.length = 0;
      sqlTransport.setActor?.('cashier');
      w.__mountTickets();
      const create = await wait(() => [...w.document.querySelectorAll('#tkt-root button')].find(b => b.textContent.includes('تذكرة جديدة')));
      create.click();
      await setInput(await wait(() => w.document.querySelector('#cashier-phone')), '01000000055');
      await setInput(await wait(() => w.document.querySelector('input[aria-label="معرّف اللاعب"]')), '77889900');
      [...w.document.querySelectorAll('button')].find(b => b.textContent.includes('إضافة باقة')).click();
      const cb = await wait(() => [...w.document.querySelectorAll('input[type="checkbox"]')].find(c => c.closest('label')?.textContent?.includes('رصيد الكاش باك')));
      cb.click();
      await setInput(await wait(() => w.document.querySelector('#cashier-received-amount')), '47.18');
      [...w.document.querySelectorAll('button')].find(b => b.type === 'submit' && b.textContent.includes('إنشاء التذكرة')).click();
      await wait(() => !w.document.querySelector('#cashier-phone'), 'Cashier did not confirm the mixed sale');
      await supabaseStorage.flush();
      await supabaseStorage.resetAndHydrate();

      const sale = db.getTickets().find(t => t.customerId === 'cashier_e2e');
      assert(sale, 'Persisted sale must reload from PostgreSQL');
      assert.equal(sale.receivedAmount, 47.18);
      assert.equal(sale.cashbackUsed, 5.82);
      assert.equal(sale.fixedCostAmount, 6);
      assert.equal(sale.cashbackEarned, 0.53);
      assert.equal(sale.netProfit, 2.53);
      assert.equal(sale.stockDeducted, true);
      assert.equal(db.getCustomerById('cashier_e2e')?.cashbackBalance, 0);
      const walletAfterCreate = db.getStoreWallets().find(wl => wl.id === sale.paymentWalletId);
      assert.equal(walletAfterCreate?.balance, 47.18);
      assert.equal(walletAfterCreate?.numbers?.[0]?.currentBalance, 47.18);

      // Stage 2 (Cashier): completeTopUpTicket + PostgreSQL reload
      const compRes = db.completeTopUpTicket(sale.id, 'Cashier E2E');
      assert.equal(compRes.success, true, compRes.message);
      await supabaseStorage.flush();
      await supabaseStorage.resetAndHydrate();

      const completedSale = db.getTickets().find(t => t.id === sale.id);
      assert.equal(completedSale?.status, 'completed');
      assert.equal(completedSale?.fixedCostAmount, 6);
      assert.equal(completedSale?.cashbackEarned, 0.53);
      assert.equal(completedSale?.netProfit, 2.53);
      assert.equal(db.getCustomerById('cashier_e2e')?.cashbackBalance, 0.53);

      // Stage 3 (Admin): getShiftDistributionPlan (including Finding 4 non-affecting undated new ticket tolerance) + closeDistributedShift + reload
      sqlTransport.setActor?.('admin');
      const plan = db.getShiftDistributionPlan([sale.id]);
      assert.deepEqual(plan.destinations, {
        goods: 43.94,
        profits: 2.53,
        cashback: 0.53,
        referrals: 0,
        trust: 0,
        operating_expenses: 6,
      });
      assert.deepEqual(plan.credits, { cashback: 5.82, referrals: 0, trust: 0 });
      const closeRes = db.closeDistributedShift(
        { id: 'shf_plan_e2e', ticketIds: [sale.id], expectedPlan: plan.signature },
        { id: 'usr_admin', name: 'QA Admin', role: 'admin' }
      );
      assert.equal(closeRes.success, true, closeRes.message);
      await supabaseStorage.flush();
      await supabaseStorage.resetAndHydrate();

      const closedSale = db.getTickets().find(t => t.id === sale.id);
      assert.equal(closedSale?.shiftSettlementId, 'shf_plan_e2e');
      assert.equal(db.getCustomerById('cashier_e2e')?.cashbackBalance, 0.53);
      const walletAfterClose = db.getStoreWallets().find(wl => wl.id === closedSale.paymentWalletId);
      assert.equal(walletAfterClose?.balance, 0);
      assert.equal(walletAfterClose?.numbers?.[0]?.currentBalance, 0);
      w.__unmountTickets();

      if (typeof sqlTransport.verifyPostClose === 'function') {
        await sqlTransport.verifyPostClose(sale.id, { db, supabaseStorage });
      }
    }
  } finally {
    w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function loadSqlBackedDatabase(transport) {
  globalThis.__p1Transport = transport;
  const build = await esbuild.build({
    stdin: { contents: "export {db} from './src/database/db'; export {supabaseStorage} from './src/database/supabaseStorage';", resolveDir: ROOT },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
    plugins: [{
      name: 'isolated-sql-transport',
      setup(b) {
        b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'test' }));
        b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const supabase = globalThis.__p1Transport;' }));
        b.onLoad({ filter: /database\/db\.ts$/ }, ({ path: file }) => ({
          // SQL fixtures replace app startup and seed data.
          contents: fs.readFileSync(file, 'utf8').replace('db.initialize();', ''),
          loader: 'ts',
        }));
      },
    }],
  });
  const m = new Module(path.join(ROOT, 'phase1-cashier-test.cjs'));
  m.paths = Module._nodeModulePaths(ROOT);
  m._compile(build.outputFiles[0].text, path.join(ROOT, 'phase1-cashier-test.cjs'));
  await m.exports.supabaseStorage.hydrateFromSupabase();
  return m.exports;
}

module.exports = testDefects4And5RealDOM;

if (require.main === module) {
  (async () => {
    await testDefect3AtomicStorageAdapter();
    await testDefects4And5RealDOM();
    console.log('ALL PHASE 1 UI & STORAGE TESTS PASSED');
  })().catch(err => { console.error(err); process.exitCode = 1; });
}
