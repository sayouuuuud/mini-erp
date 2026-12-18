// Phase 3 — Task 3.02 Independent Integration & Isolation Test:
// "أرصدة التاجر والتعديل والتصفية"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter against an isolated
// in-memory Supabase transport (no live network / no prod DB).
// Must be run BEFORE and AFTER fixing root causes per PHASE3.md Rule 4.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SHARED_PHONE = '+201088887777';

function createTransport(seed) {
  const tables = new Map();
  for (const [k, v] of seed.tables.entries()) tables.set(k, structuredClone(v));
  const kv = new Map();
  for (const [k, v] of seed.kv.entries()) kv.set(k, structuredClone(v));

  const makeQuery = (table) => {
    const state = { filters: [], isSingle: false, isMaybeSingle: false, start: 0, end: undefined };
    const exec = async () => {
      if (table === 'system_kv') {
        let rows = [...kv.entries()].map(([key, value]) => ({ key, value: structuredClone(value), updated_at: '2026-12-18T10:00:00.000Z' }));
        for (const f of state.filters) rows = rows.filter(f);
        if (state.isSingle || state.isMaybeSingle) return { data: rows[0] || null, error: null };
        return { data: rows.slice(state.start, state.end), error: null };
      }
      let rows = structuredClone(tables.get(table) || []);
      for (const f of state.filters) rows = rows.filter(f);
      if (state.isSingle || state.isMaybeSingle) return { data: rows[0] || null, error: null };
      return { data: rows.slice(state.start, state.end), error: null };
    };
    const q = {
      select() { return q; },
      eq(col, val) { state.filters.push((r) => r[col] === val); return q; },
      in(col, vals) { state.filters.push((r) => vals.includes(r[col])); return q; },
      neq(col, val) { state.filters.push((r) => r[col] !== val); return q; },
      order() { return q; },
      limit() { return q; },
      range(from, to) { state.start = from; state.end = to + 1; return q; },
      single() { state.isSingle = true; return exec(); },
      maybeSingle() { state.isMaybeSingle = true; return exec(); },
      upsert: async (payload) => {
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
        const delFilters = [];
        const dq = {
          eq(col, val) { delFilters.push((r) => r[col] === val); return dq; },
          in(col, vals) { delFilters.push((r) => vals.includes(r[col])); return dq; },
          then(resolve) {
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
      then(resolve, reject) { return exec().then(resolve, reject); },
    };
    return q;
  };

  return {
    from: (table) => makeQuery(table),
    rpc: async (_fnName, args) => {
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
      return { data: { committedAt: '2026-12-18T11:15:00.000Z' }, error: null };
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_302' } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => {},
    },
    __tables: tables,
    __kv: kv,
  };
}

function makeSeed(overrides = {}) {
  const dealerCb = overrides.dealerCb ?? 50;
  const dealerRef = overrides.dealerRef ?? 40;
  const dealerAcc = overrides.dealerAcc ?? 60;
  const custCb = overrides.custCb ?? 30;
  const custRef = overrides.custRef ?? 20;
  const custAcc = overrides.custAcc ?? 100;
  const now = '2026-12-18T10:00:00.000Z';

  const dealer = {
    id: 'dlr_302',
    code: 'DLR-302',
    name: 'تاجر التست 302',
    phone: SHARED_PHONE,
    profileType: 'dealer',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0.5,
    cashbackBalance: dealerCb,
    totalCashbackEarned: dealerCb,
    referralWalletBalance: dealerRef,
    totalReferralCommissionEarned: dealerRef,
    accountBalance: dealerAcc,
    balance: dealerAcc,
    totalSpent: 0,
    totalOrders: 0,
    maxSingleOrderAmount: 0,
    referralCode: 'REF-D302',
    isArchived: false,
    createdAt: now,
    updatedAt: now,
  };

  const customer = {
    id: 'cust_302',
    code: 'CUST-302',
    name: 'عميل التست 302',
    phone: SHARED_PHONE,
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 1.0,
    cashbackBalance: custCb,
    totalCashbackEarned: custCb,
    referralWalletBalance: custRef,
    totalReferralCommissionEarned: custRef,
    accountBalance: custAcc,
    balance: custAcc,
    totalSpent: 0,
    totalOrders: 0,
    maxSingleOrderAmount: 0,
    loyaltyTier: 'normal',
    purchasingPower: 'normal',
    monthlyReferredCount: 0,
    partnerWarningCount: 0,
    referralCode: 'REF-C302',
    isArchived: false,
    notesCount: 0,
    ticketsCount: 0,
    hasUsedFirstOrderDiscount: false,
    createdAt: now,
    updatedAt: now,
  };

  const storeWallets = [
    { id: 'w_recv_1', name: 'فودافون كاش', type: 'ewallet', currency: 'EGP', balance: 500, isSystemWallet: false, status: 'active', createdAt: now, updatedAt: now },
    { id: 'w_cashback', name: 'محفظة الكاش باك', type: 'trust', systemType: 'cashback', isSystemWallet: true, currency: 'EGP', balance: custCb, status: 'active', createdAt: now, updatedAt: now },
    { id: 'w_referrals', name: 'محفظة الإحالات', type: 'trust', systemType: 'referrals', isSystemWallet: true, currency: 'EGP', balance: custRef, status: 'active', createdAt: now, updatedAt: now },
    { id: 'w_trust', name: 'محفظة الأمانات', type: 'trust', systemType: 'trust', isSystemWallet: true, currency: 'EGP', balance: custAcc, status: 'active', createdAt: now, updatedAt: now },
    { id: 'w_profits', name: 'محفظة الأرباح', type: 'profits', systemType: 'profits', isSystemWallet: true, currency: 'EGP', balance: 0, status: 'active', createdAt: now, updatedAt: now },
    { id: 'w_operating_expenses', name: 'مصاريف تشغيل', type: 'expenses', systemType: 'expenses', isSystemWallet: true, currency: 'EGP', balance: 0, status: 'active', createdAt: now, updatedAt: now },
    { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', isFinancialTreasury: true, isSystemWallet: false, currency: 'EGP', balance: custCb, status: 'active', createdAt: now, updatedAt: now },
    { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', treasuryKind: 'referrals', isFinancialTreasury: true, isSystemWallet: false, currency: 'EGP', balance: custRef, status: 'active', createdAt: now, updatedAt: now },
    { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', treasuryKind: 'trust', isFinancialTreasury: true, isSystemWallet: false, currency: 'EGP', balance: custAcc, status: 'active', createdAt: now, updatedAt: now },
    { id: 'treasury_profits', name: 'خزنة الأرباح', type: 'treasury', treasuryKind: 'profits', isFinancialTreasury: true, isSystemWallet: false, currency: 'EGP', balance: 0, status: 'active', createdAt: now, updatedAt: now },
    { id: 'treasury_expenses', name: 'خزنة المصاريف', type: 'treasury', treasuryKind: 'expenses', isFinancialTreasury: true, isSystemWallet: false, currency: 'EGP', balance: 0, status: 'active', createdAt: now, updatedAt: now },
  ];

  const dealerWallets = [
    { id: 'mw_profits', name: 'محفظة أرباح التجار', type: 'profits', systemType: 'profits', isSystemWallet: true, currency: 'EGP', balance: 0, status: 'active', createdAt: now, updatedAt: now },
    { id: 'mw_cashback', name: 'محفظة كاش باك التجار', type: 'trust', systemType: 'cashback', isSystemWallet: true, currency: 'EGP', balance: dealerCb, status: 'active', createdAt: now, updatedAt: now },
    { id: 'mw_referrals', name: 'محفظة إحالات وعمولات التجار', type: 'trust', systemType: 'referrals', isSystemWallet: true, currency: 'EGP', balance: dealerRef, status: 'active', createdAt: now, updatedAt: now },
    { id: 'mw_debts', name: 'محفظة ديون وأمانات التجار', type: 'trust', systemType: 'trust', isSystemWallet: true, currency: 'EGP', balance: dealerAcc, status: 'active', createdAt: now, updatedAt: now },
  ];

  const dealerTxs = [];
  if (dealerCb > 0) {
    dealerTxs.push({
      id: 'dtx_seed_cb', customerId: 'dlr_302', walletType: 'cashback', type: 'earned',
      operationName: 'رصيد افتتاحي كاش باك تاجر', amount: dealerCb, balanceAfter: dealerCb, createdAt: now,
    });
  }
  if (dealerRef > 0) {
    dealerTxs.push({
      id: 'dtx_seed_ref', customerId: 'dlr_302', walletType: 'referral', type: 'commission',
      operationName: 'رصيد افتتاحي إحالات تاجر', amount: dealerRef, balanceAfter: dealerRef, createdAt: now,
    });
  }

  const custTxs = [];
  if (custCb > 0) {
    custTxs.push({
      id: 'ctx_seed_cb', customerId: 'cust_302', walletType: 'cashback', type: 'earned',
      operationName: 'رصيد افتتاحي كاش باك عميل', amount: custCb, balanceAfter: custCb, createdAt: now,
    });
  }
  if (custRef > 0) {
    custTxs.push({
      id: 'ctx_seed_ref', customerId: 'cust_302', walletType: 'referral', type: 'commission',
      operationName: 'رصيد افتتاحي إحالات عميل', amount: custRef, balanceAfter: custRef, createdAt: now,
    });
  }

  const tables = new Map([
    ['users', []],
    ['customers', [{ id: 'cust_302', data: customer }]],
    ['dealers', [{ id: 'dlr_302', data: dealer }]],
    ['tickets', (overrides.tickets || []).map((t) => ({ id: t.id, data: t }))],
    ['dealer_tickets', (overrides.dealerTickets || []).map((t) => ({ id: t.id, data: t }))],
    ['store_wallets', storeWallets.map((w) => ({ id: w.id, data: w }))],
    ['dealer_wallets', dealerWallets.map((w) => ({ id: w.id, data: w }))],
    ['store_wallet_transactions', (overrides.storeWalletTxs || []).map((t) => ({ id: t.id, data: t }))],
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

  const kv = new Map([
    ['nzm_jkr_cashback', [...custTxs, ...(overrides.extraCustTxs || [])]],
    ['nzm_jkr_dealer_tx', [...dealerTxs, ...(overrides.extraDealerTxs || [])]],
    ['nzm_jkr_games_tree', []],
    ['nzm_jkr_first_shipping_game_tree', []],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 0, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_central_pricing_config_v3', { id: 'cfg', version: 1, rateUSD_EGP: 50, defaultProfitMarginPercent: 10, fixedCostMode: 'manual', manualFixedCostEGP: 0, monthlyBreakEvenTargetOrders: 1500, cashbackPercent: 1, referralPercent: 0, reservePercent: 0, developmentPercent: 0, offersPercent: 0 }],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  return { tables, kv };
}

async function buildBundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-02-'));
  const outfile = path.join(dir, 'db_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    plugins: [
      {
        name: 'mock-supabase',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p302Transport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return { dir, outfile };
}

function loadFresh(outfile, seedOverrides = {}) {
  const seed = makeSeed(seedOverrides);
  const transport = createTransport(seed);
  globalThis.__p302Transport = transport;
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    clear: () => mem.clear(),
  };
  if (typeof globalThis.crypto === 'undefined') globalThis.crypto = crypto.webcrypto;
  delete require.cache[require.resolve(outfile)];
  const mod = require(outfile);
  return { ...mod, transport, mem };
}

function snapshotCustomer(db) {
  const c = db.getCustomerById('cust_302');
  const sw = db.getStoreWallets();
  const findW = (id) => sw.find((w) => w.id === id)?.balance ?? null;
  const txs = db.getItem('nzm_jkr_store_wallet_transactions', []);
  return {
    cb: c.cashbackBalance,
    ref: c.referralWalletBalance,
    acc: c.accountBalance,
    w_cashback: findW('w_cashback'),
    w_referrals: findW('w_referrals'),
    w_trust: findW('w_trust'),
    t_cashback: findW('treasury_cashback'),
    t_referrals: findW('treasury_referrals'),
    t_trust: findW('treasury_trust'),
    w_cb_txs: txs.filter((t) => t.walletId === 'w_cashback').length,
    w_ref_txs: txs.filter((t) => t.walletId === 'w_referrals').length,
    w_trust_txs: txs.filter((t) => t.walletId === 'w_trust').length,
    cust_ledger_len: db.getItem('nzm_jkr_cashback', []).length,
  };
}

function baseTicket(overrides = {}) {
  const now = '2026-12-18T11:00:00.000Z';
  return {
    id: overrides.id || 'tkt_d_1',
    ticketNumber: overrides.ticketNumber || 'DTKT-302-1',
    department: 'dealers',
    customerId: 'dlr_302',
    customerName: 'تاجر التست 302',
    customerPhone: SHARED_PHONE,
    ticketType: 'standard',
    platformSource: 'whatsapp',
    items: [
      {
        productId: 'p1', productName: 'Pack', gameId: 'g1', gameName: 'Game',
        quantity: 1, unitPrice: 20, totalPrice: 20, costPrice: 15, totalCost: 15,
        cashbackAmountEGP: 0, cashbackPercent: 0, playerGameId: '12345',
      },
    ],
    gameName: 'Game',
    gameProductName: 'Pack',
    playerGameId: '12345',
    totalProductsAmount: 20,
    totalCostAmount: 15,
    fixedCostAmount: 0,
    requiredAmount: 0,
    receivedAmount: 0,
    cashbackUsed: 0,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    cashbackEarned: 0,
    cashbackPercent: 0,
    totalProfitMargin: 5,
    netProfit: 5,
    status: 'new',
    stockDeducted: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function main() {
  const { dir, outfile } = await buildBundle();
  let passed = 0;
  let failed = 0;
  const failures = [];

  async function test(name, fn) {
    try {
      await fn();
      console.log(`PASS  ${name}`);
      passed++;
    } catch (err) {
      console.log(`FAIL  ${name}\n      ${err.message}`);
      failed++;
      failures.push({ name, message: err.message });
    }
  }

  try {
    // 3.02-1: Credit-only dealer usage (cashback) -> mw_cashback, overrideBalance, completion + replay, customer isolation
    await test('3.02-1: credit-only dealer cashback usage -> mw_cashback & overrideBalance & isolation', async () => {
      const { db, supabaseStorage } = loadFresh(outfile, { dealerCb: 50, custCb: 30 });
      await supabaseStorage.resetAndHydrate();
      const custBefore = snapshotCustomer(db);

      const tkt = baseTicket({ id: 'tkt_d_cb1', ticketNumber: 'DTKT-CB-1', cashbackUsed: 20, cashbackSynced: true });
      db.addDealerUnifiedWalletTransaction({
        customerId: 'dlr_302', walletType: 'cashback', type: 'redeemed',
        operationName: 'استخدام كاش باك #DTKT-CB-1', amount: 20, balanceAfter: 30,
        orderNumber: 'DTKT-CB-1', ticketId: tkt.id,
      });
      db.debitCashbackFromSystemWallet(20, 'تاجر التست 302', 'DTKT-CB-1', true, { before: 50, after: 30 }, tkt.id);
      db.saveDealerTicket(tkt);

      const swTxs = db.getItem('nzm_jkr_store_wallet_transactions', []);
      const mwCbTxs = swTxs.filter((t) => t.walletId === 'mw_cashback');
      assert.equal(mwCbTxs.length, 1, `expected 1 mw_cashback tx, got ${mwCbTxs.length}`);
      assert.equal(mwCbTxs[0].balanceBefore, 50, `expected mw_cashback balanceBefore=50, got ${mwCbTxs[0].balanceBefore}`);
      assert.equal(mwCbTxs[0].balanceAfter, 30, `expected mw_cashback balanceAfter=30, got ${mwCbTxs[0].balanceAfter}`);

      const res1 = db.completeTopUpTicket(tkt.id, 'tester');
      assert.equal(res1.success, true, `completion failed: ${res1.message}`);
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 30, 'dealer cashback should stay 30 after completion');

      // Replay completion must fail with no extra debit
      const res2 = db.completeTopUpTicket(tkt.id, 'tester');
      assert.equal(res2.success, false, 'replay completion must be rejected');
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 30, 'dealer cashback must stay 30 after replay');

      // Reload check
      await db.flushFinancialChanges();
      await supabaseStorage.resetAndHydrate();
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 30, 'dealer cashback must stay 30 after reload');
      assert.equal(db.getDealerWallets().find((w) => w.id === 'mw_cashback').balance, 30, 'mw_cashback projected balance must be 30');

      assert.deepEqual(snapshotCustomer(db), custBefore, 'customer state must be completely untouched');
    });

    // 3.02-2: Mixed payment dealer sale -> mw_cashback, mw_referrals, mw_debts overrideBalance + completion earned cashback
    await test('3.02-2: mixed payment dealer sale + overrideBalance + earned cashback on completion', async () => {
      const { db, supabaseStorage } = loadFresh(outfile, { dealerCb: 50, dealerRef: 40, dealerAcc: 60 });
      await supabaseStorage.resetAndHydrate();
      const custBefore = snapshotCustomer(db);

      const tkt = baseTicket({
        id: 'tkt_d_mix', ticketNumber: 'DTKT-MIX-1',
        totalProductsAmount: 100, totalCostAmount: 70, requiredAmount: 70, receivedAmount: 70,
        cashbackUsed: 10, referralBalanceUsed: 5, accountBalanceUsed: 15, creditDeducted: true,
        cashbackEarned: 0.5, cashbackPercent: 0.5, cashbackSynced: false,
        totalProfitMargin: 29.5, netProfit: 29.5,
        items: [{
          productId: 'p1', productName: 'Pack100', gameId: 'g1', gameName: 'Game',
          quantity: 1, unitPrice: 100, totalPrice: 100, costPrice: 70, totalCost: 70,
          cashbackAmountEGP: 0.5, cashbackPercent: 0.5, playerGameId: '12345',
        }],
      });

      db.addDealerUnifiedWalletTransaction({ customerId: 'dlr_302', walletType: 'cashback', type: 'redeemed', operationName: 'cb', amount: 10, balanceAfter: 40, orderNumber: tkt.ticketNumber, ticketId: tkt.id });
      db.debitCashbackFromSystemWallet(10, 'تاجر التست 302', tkt.ticketNumber, true, { before: 50, after: 40 }, tkt.id);
      db.addDealerUnifiedWalletTransaction({ customerId: 'dlr_302', walletType: 'referral', type: 'redeemed', operationName: 'ref', amount: 5, balanceAfter: 35, orderNumber: tkt.ticketNumber, ticketId: tkt.id });
      db.debitReferralFromSystemWallet(5, 'تاجر التست 302', 'ref use', true, tkt.ticketNumber, { before: 40, after: 35 }, tkt.id);
      const d = db.getDealerById('dlr_302');
      d.accountBalance = 45; d.balance = 45; db.saveDealer(d);
      db.addDealerUnifiedWalletTransaction({ customerId: 'dlr_302', walletType: 'account_balance', type: 'redeemed', operationName: 'acc', amount: 15, balanceAfter: 45, orderNumber: tkt.ticketNumber, ticketId: tkt.id });
      db.debitTrustFromSystemWallet(15, 'تاجر التست 302', 'acc use', tkt.ticketNumber, true, { before: 60, after: 45 }, tkt.id);
      db.saveDealerTicket(tkt);

      const swTxs = db.getItem('nzm_jkr_store_wallet_transactions', []);
      assert.equal(swTxs.find((t) => t.walletId === 'mw_referrals').balanceBefore, 40, 'mw_referrals balanceBefore must be 40');
      assert.equal(swTxs.find((t) => t.walletId === 'mw_debts').balanceBefore, 60, 'mw_debts balanceBefore must be 60');

      const res = db.completeTopUpTicket(tkt.id, 'tester');
      assert.equal(res.success, true, res.message);
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 40.5, 'dealer cb should be 40 + 0.5 earned = 40.5');
      assert.equal(db.getDealerById('dlr_302').referralWalletBalance, 35, 'dealer ref should be 35');
      assert.equal(db.getDealerById('dlr_302').accountBalance, 45, 'dealer acc should be 45');

      assert.deepEqual(snapshotCustomer(db), custBefore, 'customer state must stay untouched');
    });

    // 3.02-3: Customer ticket edit sharing dealer phone must NOT be classified as dealer
    await test('3.02-3: reconcileTicketEdit respects customer department on shared dealer phone', async () => {
      const custTicket = baseTicket({
        id: 'tkt_c_shared', ticketNumber: 'JKR-SHARED-1', department: 'customers',
        customerId: 'cust_302', customerName: 'عميل التست 302', customerPhone: SHARED_PHONE,
        status: 'completed', cashbackEarned: 1, cashbackSynced: true,
      });
      const { db, supabaseStorage } = loadFresh(outfile, {
        dealerCb: 50, custCb: 30,
        tickets: [custTicket],
        extraCustTxs: [{
          id: 'ctx_shared_1', customerId: 'cust_302', walletType: 'cashback', type: 'earned',
          operationName: 'كاش باك #JKR-SHARED-1', amount: 1, balanceAfter: 31,
          orderNumber: 'JKR-SHARED-1', ticketId: 'tkt_c_shared', createdAt: '2026-12-18T11:00:00.000Z',
        }],
      });
      await supabaseStorage.resetAndHydrate();

      const updated = { ...custTicket, cashbackEarned: 3, netProfit: 3, totalProfitMargin: 3 };
      const rec = db.reconcileTicketEdit(custTicket, updated);
      assert.equal(rec.success, true);

      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 50, 'dealer cb MUST stay 50 when editing customer ticket with shared phone');
      assert.equal(db.getCustomerById('cust_302').cashbackBalance, 33, 'customer cb MUST increase to 33');

      const swTxs = db.getItem('nzm_jkr_store_wallet_transactions', []);
      assert.equal(swTxs.filter((t) => t.walletId === 'mw_cashback').length, 0, 'mw_cashback must receive 0 txs for customer edit');
      assert.equal(swTxs.filter((t) => t.walletId === 'w_cashback').length, 1, 'w_cashback must receive 1 adjustment tx');
    });

    // 3.02-4: Dealer completed ticket cashbackEarned edit (+2 then -1) must post deltas to mw_cashback (not swallowed as duplicate) & replay idempotent
    await test('3.02-4: reconcileTicketEdit dealer cashbackEarned delta (+2 then -1) posts to mw_cashback & replay idempotent', async () => {
      const dTicket = baseTicket({
        id: 'tkt_d_edit_cb', ticketNumber: 'DTKT-EDIT-CB', department: 'dealers',
        status: 'completed', cashbackEarned: 1, cashbackSynced: true,
      });
      const { db, supabaseStorage } = loadFresh(outfile, {
        dealerCb: 50,
        dealerTickets: [dTicket],
        extraDealerTxs: [{
          id: 'dtx_edit_1', customerId: 'dlr_302', walletType: 'cashback', type: 'earned',
          operationName: 'كاش باك #DTKT-EDIT-CB', amount: 1, balanceAfter: 51,
          orderNumber: 'DTKT-EDIT-CB', ticketId: 'tkt_d_edit_cb', createdAt: '2026-12-18T11:00:00.000Z',
        }],
      });
      await supabaseStorage.resetAndHydrate();
      const custBefore = snapshotCustomer(db);
      // Seed initial mw_cashback credit (as would exist on creation/completion)
      db.creditCashbackToSystemWallet(1, 'تاجر التست 302', 'DTKT-EDIT-CB', true, undefined, dTicket.id);
      assert.equal(db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_cashback').length, 1);

      // Edit +2 (1 -> 3)
      const u1 = { ...dTicket, cashbackEarned: 3, netProfit: 3, totalProfitMargin: 3 };
      const r1 = db.reconcileTicketEdit(dTicket, u1);
      assert.equal(r1.success, true);
      db.saveDealerTicket(r1.updatedTicket || u1);
      db.recalculateDealerProfile('dlr_302');

      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 53, 'dealer cb should be 53 after +2 edit');
      const mwAfterUp = db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_cashback');
      assert.equal(mwAfterUp.length, 2, `expected 2 mw_cashback txs after +2 edit (delta must not be dropped as duplicate), got ${mwAfterUp.length}`);
      assert.equal(mwAfterUp[0].amount, 2, `expected +2 delta amount, got ${mwAfterUp[0].amount}`);

      // Replay identical edit u1 -> idempotent
      const r1Replay = db.reconcileTicketEdit(dTicket, u1);
      assert.equal(r1Replay.adjustments.length, 0, 'replay of identical edit must produce 0 adjustments');
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 53);

      // Edit -1 (3 -> 2)
      const savedU1 = db.getDealerTicketById(dTicket.id);
      const u2 = { ...savedU1, cashbackEarned: 2, netProfit: 4, totalProfitMargin: 4 };
      const r2 = db.reconcileTicketEdit(savedU1, u2);
      assert.equal(r2.success, true);
      db.saveDealerTicket(r2.updatedTicket || u2);
      db.recalculateDealerProfile('dlr_302');

      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 52, 'dealer cb should be 52 after -1 edit');
      const mwAfterDown = db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_cashback');
      assert.equal(mwAfterDown.length, 3, `expected 3 mw_cashback txs after -1 edit, got ${mwAfterDown.length}`);
      assert.equal(mwAfterDown[0].amount, 1, `expected 1 debit delta amount, got ${mwAfterDown[0].amount}`);

      assert.deepEqual(snapshotCustomer(db), custBefore, 'customer state must remain untouched');
    });

    // 3.02-5: Reservation hold vs actual debit + insufficient credit rejection + replay
    await test('3.02-5: dealer reservation defers credit debit until completion & rejects insufficient balance', async () => {
      const resTicket = baseTicket({
        id: 'tkt_d_res', ticketNumber: 'DTKT-RES-1',
        isReservation: true, operationMode: 'reservation',
        totalProductsAmount: 30, totalCostAmount: 20, requiredAmount: 0, receivedAmount: 0,
        accountBalanceUsed: 30, creditDeducted: false, reservationTrustHeld: 0,
        totalProfitMargin: 10, netProfit: 10,
      });
      const { db, supabaseStorage } = loadFresh(outfile, { dealerAcc: 10, dealerTickets: [resTicket] });
      await supabaseStorage.resetAndHydrate();
      const custBefore = snapshotCustomer(db);

      // Before completion, balance untouched
      assert.equal(db.getDealerById('dlr_302').accountBalance, 10);

      // Insufficient balance -> rejected
      const failRes = db.completeTopUpTicket(resTicket.id, 'tester', true);
      assert.equal(failRes.success, false, 'completion must fail when dealer accountBalance < accountBalanceUsed');
      assert.equal(db.getDealerById('dlr_302').accountBalance, 10, 'dealer balance must remain 10 after rejected completion');
      assert.equal(db.getDealerTicketById(resTicket.id).status, 'new', 'ticket status must remain new after rejection');

      // Top up dealer balance to 60 -> succeeds
      const d = db.getDealerById('dlr_302');
      d.accountBalance = 60; d.balance = 60; db.saveDealer(d);
      const okRes = db.completeTopUpTicket(resTicket.id, 'tester', true);
      assert.equal(okRes.success, true, `expected completion success, got: ${okRes.message}`);
      assert.equal(db.getDealerById('dlr_302').accountBalance, 30, 'dealer balance should be 60 - 30 = 30');
      assert.equal(db.getDealerTicketById(resTicket.id).creditDeducted, true);

      const mwDebts = db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_debts');
      assert.equal(mwDebts.length, 1, `expected 1 mw_debts debit, got ${mwDebts.length}`);
      assert.equal(mwDebts[0].amount, 30);

      // Replay rejected
      const replay = db.completeTopUpTicket(resTicket.id, 'tester', true);
      assert.equal(replay.success, false);
      assert.equal(db.getDealerById('dlr_302').accountBalance, 30);

      assert.deepEqual(snapshotCustomer(db), custBefore, 'customer state must remain untouched');
    });

    // 3.02-6: Settlement replay idempotency + dealer ticket rejected by customer distributed shift + missing customerId rejected
    await test('3.02-6: settlement replay idempotency, dealer rejected in customer shift close, missing customerId rejected', async () => {
      const dNoId = baseTicket({
        id: 'tkt_d_noid', ticketNumber: 'DTKT-NOID-1',
        customerId: '', cashbackUsed: 10,
      });
      const dDone = baseTicket({
        id: 'tkt_d_done', ticketNumber: 'DTKT-DONE-1', status: 'completed',
      });
      const { db, supabaseStorage } = loadFresh(outfile, { dealerTickets: [dNoId, dDone] });
      await supabaseStorage.resetAndHydrate();
      const custBefore = snapshotCustomer(db);

      // Missing customerId with cashbackUsed > 0 -> rejected
      const rNoId = db.completeTopUpTicket(dNoId.id, 'tester');
      assert.equal(rNoId.success, false, 'dealer ticket using credit without customerId must be rejected');

      // Dealer ticket passed to customer closeDistributedShift -> rejected
      assert.throws(() => db.getShiftDistributionPlan([dDone.id]), 'dealer ticket must not be accepted in customer shift distribution');
      const rShift = db.closeDistributedShift(
        { id: 'shf_try_dealer', ticketIds: [dDone.id], expectedPlan: 'sig' },
        { id: 'u1', name: 'Owner', role: 'owner' }
      );
      assert.equal(rShift.success, false, 'closeDistributedShift must reject dealer ticket');
      assert.equal(db.getSettlements().length, 0);

      // Dealer daily closure replay with same ID -> idempotent
      const report = {
        id: 'dealer_closure_302', date: '2026-12-18', closedAt: '2026-12-18T20:00:00.000Z',
        closedBy: 'owner', openingBalanceEGP: 0, closingBalanceEGP: 100,
        totalIncomeEGP: 100, totalExpensesEGP: 0, netEGP: 100,
        openingBalanceUSD: 0, closingBalanceUSD: 0, avgUsdPurchaseRate: 50, totalTransactionsCount: 1,
      };
      db.saveDealerDailyClosure(report, { id: 'u1', name: 'Owner', role: 'owner' });
      db.saveDealerDailyClosure(report, { id: 'u1', name: 'Owner', role: 'owner' });
      assert.equal(db.getDealerDailyClosures().length, 1, 'replaying dealer daily closure with same id must not duplicate');

      // Dealer daily settlement replay with same ID -> idempotent & isolated from customer settlements
      const dSet = {
        id: 'dset_302', shiftNumber: 'DSHF-1', employeeId: 'u1', employeeName: 'Owner',
        department: 'dealers', startTime: '2026-12-18T00:00:00.000Z', endTime: '2026-12-18T20:00:00.000Z',
        closedAt: '2026-12-18T20:00:00.000Z', closedBy: 'Owner', createdAt: '2026-12-18T20:00:00.000Z',
        status: 'closed', expectedCash: 100, actualCash: 100, difference: 0,
        totalRevenue: 100, totalCost: 70, totalProfit: 30, destination: 'vault', destinationVaultId: 'vault',
        totalTransferredEGP: 100, totalTransferredUSDT: 0, transfers: [],
      };
      db.saveDealerDailySettlement(dSet, { id: 'u1', name: 'Owner', role: 'owner' });
      db.saveDealerDailySettlement(dSet, { id: 'u1', name: 'Owner', role: 'owner' });
      assert.equal(db.getDealerDailySettlements().length, 1);
      assert.equal(db.getSettlements().length, 0);

      assert.deepEqual(snapshotCustomer(db), custBefore, 'customer state must remain untouched');
    });

    // 3.02-7: Duplicate dealer cashbackUsed debit (increase delta via isAdjustment=true) vs duplicate replay (isAdjustment=false)
    await test('3.02-7: debitCashbackFromSystemWallet allows explicit adjustment delta while blocking duplicate initial debit', async () => {
      const { db, supabaseStorage } = loadFresh(outfile, { dealerCb: 50 });
      await supabaseStorage.resetAndHydrate();
      const tkt = baseTicket({ id: 'tkt_d_adj', ticketNumber: 'DTKT-ADJ-1', cashbackUsed: 10 });
      db.saveDealerTicket(tkt);

      db.debitCashbackFromSystemWallet(10, 'تاجر التست 302', 'DTKT-ADJ-1', true, { before: 50, after: 40 }, tkt.id);
      // Duplicate initial debit without adjustment flag -> must be ignored
      db.debitCashbackFromSystemWallet(10, 'تاجر التست 302', 'DTKT-ADJ-1', true, { before: 40, after: 30 }, tkt.id);
      let mw = db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_cashback');
      assert.equal(mw.length, 1, 'duplicate non-adjustment debit must be ignored');

      // Explicit adjustment delta (+5) -> must be recorded
      db.debitCashbackFromSystemWallet(5, 'تاجر التست 302', 'DTKT-ADJ-1', true, { before: 40, after: 35 }, tkt.id, true);
      mw = db.getItem('nzm_jkr_store_wallet_transactions', []).filter((t) => t.walletId === 'mw_cashback');
      assert.equal(mw.length, 2, `explicit adjustment debit must be recorded, got ${mw.length}`);
      assert.equal(mw[0].amount, 5);
      assert.equal(mw[0].balanceBefore, 40);
      assert.equal(mw[0].balanceAfter, 35);
    });

    // 3.02-8: Dealer cashback usage reduction adjustment does NOT inflate totalCashbackEarned or trigger false heal on recalculateDealerProfile
    await test('3.02-8: cashback usage reduction adjustment preserves balance, totalCashbackEarned, and avoids false heal', async () => {
      const dTicket = baseTicket({
        id: 'tkt_d_usage_adj', ticketNumber: 'DTKT-UADJ-1', status: 'completed',
        cashbackUsed: 10, cashbackEarned: 1, cashbackSynced: true,
      });
      const { db, supabaseStorage } = loadFresh(outfile, {
        dealerCb: 50,
        dealerTickets: [dTicket],
        extraDealerTxs: [
          {
            id: 'dtx_uadj_earned', customerId: 'dlr_302', walletType: 'cashback', type: 'earned',
            operationName: 'كاش باك #DTKT-UADJ-1', amount: 1, balanceAfter: 51,
            orderNumber: 'DTKT-UADJ-1', ticketId: dTicket.id, createdAt: '2026-12-18T11:00:00.000Z',
          },
          {
            id: 'dtx_uadj_use', customerId: 'dlr_302', walletType: 'cashback', type: 'redeemed',
            operationName: 'استخدام كاش باك #DTKT-UADJ-1', amount: 10, balanceAfter: 41,
            orderNumber: 'DTKT-UADJ-1', ticketId: dTicket.id, createdAt: '2026-12-18T11:01:00.000Z',
          },
        ],
      });
      await supabaseStorage.resetAndHydrate();
      const totalEarnedBefore = db.getDealerById('dlr_302').totalCashbackEarned; // 50 + 1 = 51

      // Return 4 EGP of used cashback (10 -> 6)
      db.addDealerUnifiedWalletTransaction({
        customerId: 'dlr_302', walletType: 'cashback', type: 'adjustment',
        operationName: 'استرجاع كاش باك مستخدم بعد تعديل تذكرة #DTKT-UADJ-1 (+4 ج)',
        amount: 4, balanceAfter: 45, orderNumber: 'DTKT-UADJ-1', ticketId: dTicket.id,
      });
      db.recalculateDealerProfile('dlr_302');

      const dAfter = db.getDealerById('dlr_302');
      assert.equal(dAfter.cashbackBalance, 45, `expected cb 45, got ${dAfter.cashbackBalance}`);
      assert.equal(dAfter.totalCashbackEarned, 51, `totalCashbackEarned must stay 51 (not inflated by returned usage), got ${dAfter.totalCashbackEarned}`);
      const allDtx = db.getItem('nzm_jkr_dealer_tx', []);
      assert.equal(allDtx.filter((t) => String(t.id).startsWith('dtx_heal_')).length, 0, 'must not create false dtx_heal_* entry');
      void totalEarnedBefore;
    });

    for (const dealer of [false, true]) {
      await test('3.02: legacy edit resolves exact ID despite opposite display collision, dealer=' + dealer, async () => {
        const ticket = baseTicket({
          id: 'legacy-internal', ticketNumber: 'legacy-display', department: undefined,
          customerId: dealer ? 'dlr_302' : 'cust_302', status: 'completed', cashbackSynced: true,
        });
        const other = baseTicket({
          id: 'other', ticketNumber: ticket.id, department: dealer ? 'customers' : 'dealers',
          customerId: dealer ? 'cust_302' : 'dlr_302',
        });
        const { db, supabaseStorage } = loadFresh(outfile, {
          dealerCb: 50, custCb: 30, tickets: [dealer ? other : ticket], dealerTickets: [dealer ? ticket : other],
        });
        await supabaseStorage.resetAndHydrate();
        const edit = { ...ticket, cashbackEarned: 3, netProfit: 2, totalProfitMargin: 2 };
        const result = db.reconcileTicketEdit(ticket, edit);
        assert.equal(result.success, true);
        await db.flushFinancialChanges();
        await supabaseStorage.resetAndHydrate();
        assert.equal(db.getDealerById('dlr_302').cashbackBalance, dealer ? 53 : 50);
        assert.equal(db.getCustomerById('cust_302').cashbackBalance, dealer ? 30 : 33);
        const rows = db.getItem('nzm_jkr_store_wallet_transactions', []);
        assert.deepEqual(rows.filter(t => t.walletId.endsWith('_cashback')).map(t => t.walletId),
          [dealer ? 'mw_cashback' : 'w_cashback']);
        assert.ok(rows.every(t => t.walletId.startsWith(dealer ? 'mw_' : 'w_')));
        assert.equal(db.reconcileTicketEdit(ticket, edit).adjustments.length, 0);
      });
    }

    await test('3.02: ambiguous legacy ID cannot trigger a posting', async () => {
      const ticket = baseTicket({ department: undefined, status: 'completed' });
      const { db, supabaseStorage } = loadFresh(outfile, {
        dealerCb: 50, custCb: 30, tickets: [{ ...ticket, customerId: 'cust_302' }], dealerTickets: [ticket],
      });
      await supabaseStorage.resetAndHydrate();
      const result = db.reconcileTicketEdit(ticket, { ...ticket, cashbackEarned: 3 });
      assert.equal(result.success, false);
      assert.equal(db.getItem('nzm_jkr_store_wallet_transactions', []).length, 0);
      assert.equal(db.getDealerById('dlr_302').cashbackBalance, 50);
      assert.equal(db.getCustomerById('cust_302').cashbackBalance, 30);
    });

    await test('3.02: earned cashback follows corrected reward over repeated edits and reloads', async () => {
      let ticket = baseTicket({ status: 'completed', cashbackSynced: true });
      const { db, supabaseStorage } = loadFresh(outfile, { dealerCb: 50, dealerTickets: [ticket] });
      await supabaseStorage.resetAndHydrate();
      for (const reward of [1, 3, 1, 3, 1]) {
        const edit = { ...ticket, cashbackEarned: reward, netProfit: 5 - reward, totalProfitMargin: 5 - reward };
        assert.equal(db.reconcileTicketEdit(ticket, edit).success, true);
        db.recalculateDealerProfile(ticket.customerId);
        await db.flushFinancialChanges();
        await supabaseStorage.resetAndHydrate();
        const party = db.getDealerById(ticket.customerId);
        assert.equal(party.cashbackBalance, 50 + reward);
        assert.equal(party.totalCashbackEarned, 50 + reward);
        ticket = db.getDealerTicketById(ticket.id);
      }
    });

    await test('3.02: legacy award corrections reduce earned, ordinary debits only reduce available', async () => {
      const ticket = baseTicket({ status: 'completed', cashbackEarned: 1, cashbackSynced: true });
      const row = { customerId: ticket.customerId, walletType: 'cashback', orderNumber: ticket.ticketNumber, createdAt: ticket.createdAt };
      const { db, supabaseStorage } = loadFresh(outfile, {
        dealerCb: 50, dealerTickets: [ticket],
        extraDealerTxs: [
          { ...row, id: 'award', type: 'earned', amount: 3, balanceAfter: 53, operationName: 'مكافأة' },
          { ...row, id: 'old-edit', type: 'debit', amount: 2, balanceAfter: 51,
            operationName: `خصم فارق كاش باك بعد تعديل تذكرة تاجر #${ticket.ticketNumber} (-2 ج)` },
          { ...row, id: 'debit', orderNumber: undefined, type: 'debit', amount: 5, balanceAfter: 46, operationName: 'خصم عادي' },
        ],
      });
      await supabaseStorage.resetAndHydrate();
      db.recalculateDealerProfile(ticket.customerId);
      const dealer = db.getDealerById(ticket.customerId);
      assert.equal(dealer.cashbackBalance, 46);
      assert.equal(dealer.totalCashbackEarned, 51);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
