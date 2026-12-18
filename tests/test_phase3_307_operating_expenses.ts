import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';

const WORK_DIR = process.cwd();
const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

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
          const q: any = {
            order() {
              return q;
            },
            range(a: number, b: number) {
              start = a;
              end = b + 1;
              return q;
            },
            then(ok: any, bad: any) {
              const source =
                table === 'system_kv'
                  ? [...kv].map(([key, value]) => ({ key, value }))
                  : tables.get(table) || [];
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
  (globalThis as any).__p307Transport = mem.transport;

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
    throw new Error('NETWORK_DISABLED_FOR_PHASE3_307');
  };

  const result = await esbuild.build({
    stdin: {
      contents: `
        export { db, STORAGE_KEYS } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { treasuryWallet } from './src/services/shiftDistribution';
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
        name: 'in-memory-supabase',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({
            path: 'mock-supabase',
            namespace: 'p307-mock'
          }));
          b.onLoad({ filter: /.*/, namespace: 'p307-mock' }, () => ({
            contents: 'export const supabase = globalThis.__p307Transport;'
          }));
        }
      }
    ]
  });

  const modName = path.resolve(WORK_DIR, 'phase3_307.bundle.cjs');
  const mod = new Module(modName);
  mod.filename = modName;
  mod.paths = (Module as any)._nodeModulePaths(WORK_DIR);
  (mod as any)._compile(result.outputFiles[0].text, modName);

  const { db, STORAGE_KEYS, supabaseStorage, treasuryWallet } = mod.exports;
  await supabaseStorage.waitForHydration();
  await supabaseStorage.resetAndHydrate();

  return { db, STORAGE_KEYS, supabaseStorage, treasuryWallet, mem };
}

const OWNER = { id: 'u_owner_307', name: 'المالك التجريبي', role: 'owner' as const };
const SHARED_DISPLAY_NUMBER = 'TKT-307-SHARED';

function getWalletBalance(db: any, walletId: string): number {
  const all = [...db.getStoreWallets(), ...db.getFinancialTreasuries()];
  const w = all.find((x: any) => x.id === walletId);
  return money(Number(w?.balance || 0));
}

function getDealerWalletBalance(db: any, walletId: string): number {
  const w = db.getDealerWallets().find((x: any) => x.id === walletId);
  return money(Number(w?.balance || 0));
}

function getWalletTxs(db: any, walletId: string): any[] {
  return db
    .getStoreWalletTransactions()
    .filter((tx: any) => tx.walletId === walletId);
}

function getOpExSummary(db: any) {
  return db
    .getUnifiedTreasurySummaries()
    .find((c: any) => c.kind === 'operating_expenses');
}

function seedCleanBaseState(h: Awaited<ReturnType<typeof createIsolatedHarness>>) {
  const { db, STORAGE_KEYS, supabaseStorage, treasuryWallet } = h;
  const now = '2026-12-18T10:00:00.000Z';

  // Clean collections so uninvolved accounts start strictly at 0.00
  supabaseStorage.setItem(STORAGE_KEYS.TICKETS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_TICKETS, []);
  supabaseStorage.setItem(STORAGE_KEYS.SETTLEMENTS, []);
  supabaseStorage.setItem(STORAGE_KEYS.EXPENSES, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_EXPENSES, []);
  supabaseStorage.setItem(STORAGE_KEYS.SAFE_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.CASHBACK, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.SHIFT_DEFICITS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEPOSIT_BONDS_FIFO, []);
  supabaseStorage.setItem(STORAGE_KEYS.STORE_WALLET_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, []);

  // Pre-fund treasury_cashback with exact 5.82 to cover customer cashbackUsed
  const cashWallet = {
    id: 'w_cash_op_307',
    name: 'فودافون كاش استقبال 307',
    type: 'operating',
    currency: 'EGP',
    balance: 0,
    isSystemWallet: false,
    allowWithdrawal: true,
    controlledBy: 'owner',
    numbers: [
      {
        id: 'ln_307_1',
        phoneNumber: '01000000307',
        label: 'خط رئيسي',
        currentBalance: 0,
        dailyLimit: 60000,
        monthlyLimit: 200000,
        dailyReceived: 0,
        monthlyReceived: 0,
        dailySent: 0,
        monthlySent: 0,
        isPrimary: true,
        status: 'active'
      }
    ],
    createdAt: now,
    updatedAt: now
  };

  const treasuryCashback = { ...treasuryWallet('cashback'), balance: 5.82, createdAt: now, updatedAt: now };
  const treasuryProfits = { ...treasuryWallet('profits'), balance: 0, createdAt: now, updatedAt: now };
  const treasuryReferrals = { ...treasuryWallet('referrals'), balance: 0, createdAt: now, updatedAt: now };
  const treasuryTrust = { ...treasuryWallet('trust'), balance: 0, createdAt: now, updatedAt: now };
  const treasuryOpEx = { ...treasuryWallet('operating_expenses'), balance: 0, createdAt: now, updatedAt: now };

  supabaseStorage.setItem(STORAGE_KEYS.STORE_WALLETS, [
    cashWallet,
    treasuryCashback,
    treasuryProfits,
    treasuryReferrals,
    treasuryTrust,
    treasuryOpEx
  ]);

  supabaseStorage.setItem(STORAGE_KEYS.STORE_WALLET_TRANSACTIONS, [
    {
      id: 'tx_open_cb_307',
      walletId: 'treasury_cashback',
      walletName: treasuryCashback.name,
      type: 'deposit',
      amount: 5.82,
      currency: 'EGP',
      balanceBefore: 0,
      balanceAfter: 5.82,
      description: 'رصيد افتتاحي لخزنة الكاش باك لتغطية استخدام التذكرة المرجعية',
      sourceType: 'opening_balance',
      referenceNumber: 'OPEN-CB-307',
      createdAt: now
    }
  ]);

  // Customer with exact 5.82 cashback balance
  supabaseStorage.setItem(STORAGE_KEYS.CUSTOMERS, [
    {
      id: 'c_ref_307',
      name: 'عميل مرجعي 307',
      phone: '01111111307',
      code: 'CUST-307',
      accountBalance: 0,
      balance: 0,
      cashbackBalance: 5.82,
      referralWalletBalance: 0,
      totalSpent: 0,
      ticketsCount: 0,
      createdAt: now,
      updatedAt: now
    }
  ]);

  // Dealer for isolation test (shares display number TKT-307-SHARED)
  supabaseStorage.setItem(STORAGE_KEYS.DEALERS, [
    {
      id: 'd_iso_307',
      name: 'تاجر معزول 307',
      phone: '01222222307',
      code: 'DLR-307',
      accountBalance: 0,
      balance: 0,
      cashbackBalance: 0,
      referralWalletBalance: 0,
      totalSpent: 0,
      ticketsCount: 0,
      createdAt: now,
      updatedAt: now
    }
  ]);

  return { now, db };
}

test('3.07 — مخصص التشغيل وصرفه وعزل التجار وإعادة القراءة من التخزين', async () => {
  const h = await createIsolatedHarness();
  const { db, STORAGE_KEYS, supabaseStorage } = h;
  const { now } = seedCleanBaseState(h);

  const SALE = 53.0;
  const COST = 43.9425;
  const OP_EX = 6.0;
  const CB_EARNED = 0.53;
  const CB_USED = 5.82;
  const CASH_COLLECTED = 47.18;
  const NET_PROFIT = 2.53;

  // Helper to assert non-participating accounts are untouched at 0.00
  const assertUninvolvedAccountsZero = (label: string) => {
    assert.equal(getWalletBalance(db, 'w_referrals'), 0, `${label}: w_referrals must stay 0.00`);
    assert.equal(getWalletBalance(db, 'w_trust'), 0, `${label}: w_trust must stay 0.00`);
    assert.equal(getWalletBalance(db, 'treasury_referrals'), 0, `${label}: treasury_referrals must stay 0.00`);
    assert.equal(getWalletBalance(db, 'treasury_trust'), 0, `${label}: treasury_trust must stay 0.00`);
    assert.equal(getWalletTxs(db, 'w_referrals').length, 0, `${label}: no w_referrals txs`);
    assert.equal(getWalletTxs(db, 'w_trust').length, 0, `${label}: no w_trust txs`);
    assert.equal(getWalletTxs(db, 'treasury_referrals').length, 0, `${label}: no treasury_referrals txs`);
    assert.equal(getWalletTxs(db, 'treasury_trust').length, 0, `${label}: no treasury_trust txs`);
    assert.equal(getDealerWalletBalance(db, 'mw_cashback'), 0, `${label}: mw_cashback must stay 0.00`);
    assert.equal(getDealerWalletBalance(db, 'mw_referrals'), 0, `${label}: mw_referrals must stay 0.00`);
    assert.equal(getDealerWalletBalance(db, 'mw_debts'), 0, `${label}: mw_debts must stay 0.00`);
  };

  // =========================================================================
  // STAGE 1: Creation & Cash Collection (before completion)
  // =========================================================================
  const ticketId = 't_ref_307';
  const ticket: any = {
    id: ticketId,
    ticketNumber: SHARED_DISPLAY_NUMBER,
    department: 'customers',
    customerId: 'c_ref_307',
    customerName: 'عميل مرجعي 307',
    customerPhone: '01111111307',
    gameName: 'PUBG Mobile',
    gameProductName: 'باقة مرجعية 307',
    status: 'pending',
    operationMode: 'direct',
    totalProductsAmount: SALE,
    totalCostAmount: COST,
    fixedCostAmount: OP_EX,
    cashbackPercent: 1,
    cashbackEarned: CB_EARNED,
    cashbackUsed: CB_USED,
    referralBalanceUsed: 0,
    accountBalanceUsed: 0,
    requiredAmount: CASH_COLLECTED,
    receivedAmount: CASH_COLLECTED,
    netProfit: NET_PROFIT,
    totalProfitMargin: NET_PROFIT,
    paymentWalletId: 'w_cash_op_307',
    paymentWallet: 'فودافون كاش استقبال 307',
    paymentWalletNumberId: 'ln_307_1',
    paymentReceivedPhone: '01000000307',
    pricingSnapshot: {
      salePriceEGP: SALE,
      baseCostEGP: COST,
      fixedCostEGP: OP_EX,
      cashbackAmountEGP: CB_EARNED,
      netProfitEGP: NET_PROFIT
    },
    items: [
      {
        id: 'item_307_1',
        gameName: 'PUBG Mobile',
        productName: 'باقة مرجعية 307',
        quantity: 1,
        unitPrice: SALE,
        totalPrice: SALE,
        unitCost: COST,
        totalCost: COST,
        playerGameId: '555000307'
      }
    ],
    createdAt: now,
    updatedAt: now
  };

  db.saveTicket(ticket);

  // Redeem customer cashback (5.82) linked to ticketId
  const cust = db.getCustomerById('c_ref_307');
  cust.cashbackBalance = money(cust.cashbackBalance - CB_USED);
  db.saveCustomer(cust);
  db.addUnifiedWalletTransaction({
    customerId: 'c_ref_307',
    walletType: 'cashback',
    type: 'redeemed',
    operationName: `استخدام كاش باك في تذكرة #${SHARED_DISPLAY_NUMBER}`,
    amount: CB_USED,
    balanceAfter: 0,
    orderNumber: SHARED_DISPLAY_NUMBER,
    ticketId
  });

  // Record cash collection (47.18) on operating wallet
  const payRes = db.recordWalletReceivingPayment(
    'w_cash_op_307',
    'ln_307_1',
    CASH_COLLECTED,
    SHARED_DISPLAY_NUMBER,
    'عميل مرجعي 307',
    OWNER,
    { ticketId, isDealer: false, customerPhone: '01111111307', gameName: 'PUBG Mobile' }
  );
  assert.equal(payRes.success, true, 'cash collection must succeed');

  // Verify Stage 1 (pre-completion): OpEx is still 0.00
  assert.equal(getWalletBalance(db, 'w_cash_op_307'), CASH_COLLECTED);
  assert.equal(getWalletBalance(db, 'w_operating_expenses'), 0);
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), 0);
  assert.equal(getOpExSummary(db).allocatedExpenses, 0);
  assert.equal(getOpExSummary(db).pendingNewAccruals, 0);
  assert.equal(getOpExSummary(db).funded, 0);
  assertUninvolvedAccountsZero('stage1_before_hydrate');

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(getWalletBalance(db, 'w_operating_expenses'), 0);
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), 0);
  assertUninvolvedAccountsZero('stage1_after_hydrate');

  // =========================================================================
  // STAGE 2: Completion (completeTopUpTicket) — single 6.00 allocation
  // =========================================================================
  const compRes = db.completeTopUpTicket(ticketId, OWNER);
  assert.equal(compRes.success, true, `completeTopUpTicket failed: ${compRes.message}`);

  const opExDepositsAfterComplete = () =>
    getWalletTxs(db, 'w_operating_expenses').filter(
      (tx: any) => tx.sourceType === 'operating' && tx.type === 'deposit' && tx.sourceTicketId === ticketId
    );

  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX, 'w_operating_expenses should be 6.00 after completion');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), 0, 'treasury_operating_expenses stays 0.00 before shift close');
  assert.equal(opExDepositsAfterComplete().length, 1, 'exactly 1 OpEx deposit entry for ticket');
  assert.equal(money(opExDepositsAfterComplete()[0].amount), OP_EX);

  const summaryS2 = getOpExSummary(db);
  assert.equal(summaryS2.allocatedExpenses, OP_EX);
  assert.equal(summaryS2.pendingNewAccruals, OP_EX);
  assert.equal(summaryS2.funded, 0);
  assert.equal(summaryS2.spentExpenses, 0);
  assert.equal(summaryS2.unexplainedDiff, 0);

  // Duplicate / Retry checks on completion & OpEx posting
  db.recordOperatingExpenseToSystemWallet(
    OP_EX,
    SHARED_DISPLAY_NUMBER,
    'محاولة تسجيل مكرر لمخصص التشغيل',
    { customerName: 'عميل مرجعي 307', gameName: 'PUBG Mobile', ticketId }
  );
  assert.equal(opExDepositsAfterComplete().length, 1, 'duplicate recordOperatingExpenseToSystemWallet must be ignored');
  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX);

  const compRetry = db.completeTopUpTicket(ticketId, OWNER);
  assert.equal(compRetry.success, false, 'completing an already-completed ticket must fail');
  assert.equal(opExDepositsAfterComplete().length, 1, 'retry complete must not duplicate OpEx deposit');
  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX);

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX, 'w_operating_expenses after hydrate');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), 0, 'treasury_operating_expenses after hydrate');
  assert.equal(getOpExSummary(db).unexplainedDiff, 0, 'unexplainedDiff=0 after stage 2 hydrate');
  assertUninvolvedAccountsZero('stage2_after_hydrate');

  // =========================================================================
  // STAGE 3: Shift Distribution (getShiftDistributionPlan + closeDistributedShift)
  // =========================================================================
  const plan = db.getShiftDistributionPlan([ticketId]);
  assert.equal(money(plan.sources.w_cash_op_307), CASH_COLLECTED);
  assert.equal(money(plan.sources.treasury_cashback), CB_USED);
  assert.equal(money(plan.sourceTotal), SALE);
  assert.equal(money(plan.destinations.goods), 43.94);
  assert.equal(money(plan.destinations.profits), NET_PROFIT);
  assert.equal(money(plan.destinations.cashback), CB_EARNED);
  assert.equal(money(plan.destinations.referrals), 0);
  assert.equal(money(plan.destinations.trust), 0);
  assert.equal(money(plan.destinations.operating_expenses), OP_EX);
  assert.equal(money(plan.destinationTotal), SALE);

  const closeRes = db.closeDistributedShift(
    { id: 'shift_307', ticketIds: [ticketId], expectedPlan: plan.signature },
    OWNER
  );
  assert.equal(closeRes.success, true, `closeDistributedShift failed: ${closeRes.message}`);

  // Verify funding once & NOT recorded as a new expense
  assert.equal(getWalletBalance(db, 'w_cash_op_307'), 0, 'operating cash wallet swept to 0.00');
  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX, 'w_operating_expenses stays 6.00');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), OP_EX, 'treasury_operating_expenses funded with 6.00');
  assert.equal(opExDepositsAfterComplete().length, 1, 'shift close must not duplicate w_operating_expenses allocation');
  assert.equal(
    getWalletTxs(db, 'treasury_operating_expenses').filter((tx: any) => tx.type === 'deposit').length,
    1,
    'exactly 1 funding deposit in treasury_operating_expenses'
  );
  assert.equal(db.getExpenses(false).length, 0, 'funding OpEx treasury must NOT create an Expense record');

  const summaryS3 = getOpExSummary(db);
  assert.equal(summaryS3.allocatedExpenses, OP_EX);
  assert.equal(summaryS3.pendingNewAccruals, 0);
  assert.equal(summaryS3.funded, OP_EX);
  assert.equal(summaryS3.spentExpenses, 0);
  assert.equal(summaryS3.unexplainedDiff, 0);

  // Duplicate shift close rejections
  const closeDupId = db.closeDistributedShift(
    { id: 'shift_307', ticketIds: [ticketId], expectedPlan: plan.signature },
    OWNER
  );
  assert.equal(closeDupId.success, false, 'duplicate shift id must be rejected');

  const closeDupTicket = db.closeDistributedShift(
    { id: 'shift_307_retry', ticketIds: [ticketId], expectedPlan: plan.signature },
    OWNER
  );
  assert.equal(closeDupTicket.success, false, 're-closing already settled ticket must be rejected');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), OP_EX);

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(getWalletBalance(db, 'w_operating_expenses'), OP_EX, 'w_operating_expenses after stage 3 hydrate');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), OP_EX, 'treasury_operating_expenses after stage 3 hydrate');
  assert.equal(getOpExSummary(db).unexplainedDiff, 0, 'unexplainedDiff=0 after stage 3 hydrate');
  assert.equal(getWalletBalance(db, 'w_profits'), NET_PROFIT);
  assert.equal(getWalletBalance(db, 'treasury_profits'), NET_PROFIT);
  assertUninvolvedAccountsZero('stage3_after_hydrate');

  // =========================================================================
  // STAGE 4: Disbursement from Operating Expenses Treasury + Rejection + Retry
  // =========================================================================
  const overWithdraw = db.withdrawStoreWalletFunds(
    'treasury_operating_expenses',
    7.0,
    'محاولة صرف أكثر من المتاح',
    'OPEX-OVER-307',
    OWNER,
    '',
    'manual_withdrawal'
  );
  assert.equal(overWithdraw, false, 'withdrawing more than available 6.00 must be rejected');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), OP_EX);

  const overTransfer = db.transferTreasuryFunds(
    'treasury_operating_expenses',
    7.0,
    'OPEX-TRANSFER-OVER-307',
    OWNER
  );
  assert.equal(overTransfer.success, false, 'transferring more than available 6.00 must be rejected');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), OP_EX);

  // Spend 2.50 from the funded 6.00 reserve
  const SPEND = 2.5;
  const EXPECTED_REMAINING = money(OP_EX - SPEND); // 3.50
  const spendOk = db.withdrawStoreWalletFunds(
    'treasury_operating_expenses',
    SPEND,
    'صرف فاتورة سيرفر من مخصص التشغيل',
    'OPEX-SPEND-307',
    OWNER,
    'صرف فعلي من مخصص التشغيل',
    'manual_withdrawal'
  );
  assert.equal(spendOk, true, 'valid disbursement of 2.50 must succeed');

  // Duplicate disbursement retry with same reference must be rejected
  const spendDup = db.withdrawStoreWalletFunds(
    'treasury_operating_expenses',
    SPEND,
    'إعادة إرسال نفس صرف مخصص التشغيل',
    'OPEX-SPEND-307',
    OWNER,
    '',
    'manual_withdrawal'
  );
  assert.equal(spendDup, false, 'duplicate disbursement reference must be rejected');

  // Verify disbursement did NOT double-charge profit or create direct Expense
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), EXPECTED_REMAINING);
  assert.equal(getWalletBalance(db, 'w_profits'), NET_PROFIT, 'profit ledger must NOT change on OpEx disbursement');
  assert.equal(getWalletBalance(db, 'treasury_profits'), NET_PROFIT, 'profit treasury must NOT change on OpEx disbursement');
  assert.equal(db.getExpenses(false).length, 0, 'disbursement from OpEx reserve must not add a duplicate Expense');

  const summaryS4BeforeHydrate = getOpExSummary(db);
  assert.equal(summaryS4BeforeHydrate.allocatedExpenses, OP_EX);
  assert.equal(summaryS4BeforeHydrate.spentExpenses, SPEND);
  assert.equal(summaryS4BeforeHydrate.funded, EXPECTED_REMAINING);
  assert.equal(summaryS4BeforeHydrate.pendingNewAccruals, 0);
  assert.equal(summaryS4BeforeHydrate.unexplainedDiff, 0);

  // Also record actual w_operating_expenses balance for reconciliation reporting
  const wOpExAfterSpendBeforeHydrate = getWalletBalance(db, 'w_operating_expenses');
  const treasuryOpExAfterSpendBeforeHydrate = getWalletBalance(db, 'treasury_operating_expenses');

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  const summaryS4AfterHydrate = getOpExSummary(db);
  assert.equal(summaryS4AfterHydrate.allocatedExpenses, OP_EX);
  assert.equal(summaryS4AfterHydrate.spentExpenses, SPEND);
  assert.equal(summaryS4AfterHydrate.funded, EXPECTED_REMAINING);
  assert.equal(summaryS4AfterHydrate.pendingNewAccruals, 0);
  assert.equal(summaryS4AfterHydrate.unexplainedDiff, 0);
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), EXPECTED_REMAINING);
  assert.equal(getWalletBalance(db, 'w_profits'), NET_PROFIT);
  assert.equal(getWalletBalance(db, 'treasury_profits'), NET_PROFIT);
  assertUninvolvedAccountsZero('stage4_after_hydrate');

  // =========================================================================
  // STAGE 5: Dealer Operating Expense Isolation (same display ticket number)
  // =========================================================================
  const beforeDealer = {
    wOpEx: getWalletBalance(db, 'w_operating_expenses'),
    tOpEx: getWalletBalance(db, 'treasury_operating_expenses'),
    wOpExCount: getWalletTxs(db, 'w_operating_expenses').length,
    tOpExCount: getWalletTxs(db, 'treasury_operating_expenses').length,
    wOpExIds: getWalletTxs(db, 'w_operating_expenses').map((x: any) => x.id),
    tOpExIds: getWalletTxs(db, 'treasury_operating_expenses').map((x: any) => x.id)
  };

  // Save a dealer ticket sharing display number TKT-307-SHARED
  const dealerTicket: any = {
    id: 'd_tkt_307',
    ticketNumber: SHARED_DISPLAY_NUMBER,
    department: 'dealers',
    customerId: 'd_iso_307',
    customerName: 'تاجر معزول 307',
    customerPhone: '01222222307',
    gameName: 'PUBG Mobile',
    gameProductName: 'باقة تاجر 307',
    status: 'pending',
    operationMode: 'direct',
    totalProductsAmount: 100,
    totalCostAmount: 80,
    fixedCostAmount: 10,
    cashbackEarned: 0,
    cashbackUsed: 0,
    requiredAmount: 100,
    receivedAmount: 100,
    netProfit: 10,
    totalProfitMargin: 10,
    createdAt: now,
    updatedAt: now
  };
  db.saveDealerTicket(dealerTicket);

  // Direct adjustment calls marked isDealer: true
  db.recordOperatingExpenseToSystemWallet(15, SHARED_DISPLAY_NUMBER, 'تعديل مخصص تشغيل تاجر +15', {
    customerName: 'تاجر معزول 307',
    isDealer: true,
    isAdjustment: true,
    ticketId: 'd_tkt_307'
  });
  db.debitOperatingExpenseFromSystemWallet(5, SHARED_DISPLAY_NUMBER, 'عكس مخصص تشغيل تاجر -5', {
    customerName: 'تاجر معزول 307',
    isDealer: true,
    ticketId: 'd_tkt_307'
  });

  // Complete dealer ticket with fixedCostAmount: 10
  const dealerComp = db.completeTopUpTicket('d_tkt_307', OWNER);
  assert.equal(dealerComp.success, true, `dealer completeTopUpTicket failed: ${dealerComp.message}`);

  // Customer OpEx wallet and treasury must remain STRICTLY unchanged (delta = 0.00, same tx IDs)
  assert.equal(getWalletBalance(db, 'w_operating_expenses'), beforeDealer.wOpEx, 'dealer opex must not alter w_operating_expenses');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), beforeDealer.tOpEx, 'dealer opex must not alter treasury_operating_expenses');
  assert.equal(getWalletTxs(db, 'w_operating_expenses').length, beforeDealer.wOpExCount, 'no new tx in w_operating_expenses from dealer');
  assert.equal(getWalletTxs(db, 'treasury_operating_expenses').length, beforeDealer.tOpExCount, 'no new tx in treasury_operating_expenses from dealer');
  assert.deepEqual(
    getWalletTxs(db, 'w_operating_expenses').map((x: any) => x.id),
    beforeDealer.wOpExIds
  );
  assert.deepEqual(
    getWalletTxs(db, 'treasury_operating_expenses').map((x: any) => x.id),
    beforeDealer.tOpExIds
  );

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(getWalletBalance(db, 'w_operating_expenses'), beforeDealer.wOpEx, 'dealer isolation after hydrate (w)');
  assert.equal(getWalletBalance(db, 'treasury_operating_expenses'), beforeDealer.tOpEx, 'dealer isolation after hydrate (t)');
  assert.equal(getOpExSummary(db).allocatedExpenses, OP_EX);
  assert.equal(getOpExSummary(db).spentExpenses, SPEND);
  assert.equal(getOpExSummary(db).funded, EXPECTED_REMAINING);
  assert.equal(getOpExSummary(db).unexplainedDiff, 0);
  assertUninvolvedAccountsZero('stage5_after_hydrate');

  // Strict reconciliation check: w_operating_expenses vs treasury_operating_expenses after spending 2.50
  console.log(
    JSON.stringify(
      {
        stage: 'reconciliation_check',
        wOpExAfterSpendBeforeHydrate,
        treasuryOpExAfterSpendBeforeHydrate,
        wOpExAfterSpendAfterHydrate: getWalletBalance(db, 'w_operating_expenses'),
        treasuryOpExAfterSpendAfterHydrate: getWalletBalance(db, 'treasury_operating_expenses'),
        summaryAllocated: summaryS4AfterHydrate.allocatedExpenses,
        summarySpent: summaryS4AfterHydrate.spentExpenses,
        summaryFunded: summaryS4AfterHydrate.funded,
        summaryUnexplainedDiff: summaryS4AfterHydrate.unexplainedDiff,
        wProfits: getWalletBalance(db, 'w_profits'),
        treasuryProfits: getWalletBalance(db, 'treasury_profits'),
        expensesCount: db.getExpenses(false).length
      },
      null,
      2
    )
  );

  // Assert exact reconciliation between ledger wallet (w_operating_expenses) and treasury (treasury_operating_expenses)
  assert.equal(
    getWalletBalance(db, 'w_operating_expenses'),
    getWalletBalance(db, 'treasury_operating_expenses'),
    'مخالفة مطابقة: رصيد سجل التشغيل (w_operating_expenses) يجب أن يطابق رصيد خزنة التشغيل (treasury_operating_expenses) بعد صرف 2.50 من الخزنة'
  );
});
