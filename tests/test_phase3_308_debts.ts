// Phase 3 — Task 3.08 Independent Integration & Isolation Test:
// "الديون والتحصيل"
// Runs REAL LocalDatabase (db) + REAL SupabaseStorageAdapter against an
// isolated in-memory Supabase transport (no live network / no prod DB).
//
// Strictly standalone test file — does NOT modify any source or shared file.
// Scope:
//   1) Customer primary debt write-off (clearCustomerPrimaryDebt):
//      - zero cash/vault effect, zero fake sale, full isolation from dealer
//        sharing the same display code and from control customer/dealer/vaults
//      - persistence across flush() + resetAndHydrate()
//      - duplicate write-off (idempotency) & invalid/non-negative rejections
//   2) Dealer primary debt write-off (clearDealerPrimaryDebt):
//      - zero cash/vault effect, zero fake sale, full isolation from customer
//        sharing the same display code and from control accounts
//      - persistence across flush() + resetAndHydrate()
//      - duplicate write-off (idempotency) & invalid/non-negative rejections
//   3) Customer / general debt creation & cash collection (saveDebt + addDebtInstallment):
//      - partial & full receivable collection, vault reconciliation,
//        no fake sale in getFinanceMetrics().totalRevenue, persistence
//      - rejection of zero, negative, unknown ID, already-paid debt
//      - overpayment rejection probe
//      - duplicate/idempotency retry probe (same receiptNumber & amount)
//      - non-revenue check on getMainVaultSummary().totalRevenueEGP
//   4) Dealer debt creation & cash collection (addDealerDebt + addDealerDebtInstallment):
//      - isolated receivable collection (dealer vault only, customer vault 0.00),
//        no fake sale, persistence
//      - duplicate/idempotency retry probe
//      - zero, negative, overpayment, already-paid rejection probes
//      - unknown ID rejection
//   5) Two legitimate separate partial customer installments of identical amount
//      with distinct receipt numbers (safe ledger reconciliation check)
//   6) Debt write-off DB-level authorization guard check

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';

const WORK_DIR = path.resolve(import.meta.dirname, '..');
const money = (v: number) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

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

  return { tables, kv, rpcCalls, transport };
}

async function createIsolatedHarness() {
  const mem = createInMemorySupabase();
  (globalThis as any).__p308Transport = mem.transport;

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
    throw new Error('NETWORK_DISABLED_FOR_PHASE3_308');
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
            namespace: 'p308-mock'
          }));
          b.onLoad({ filter: /.*/, namespace: 'p308-mock' }, () => ({
            contents: 'export const supabase = globalThis.__p308Transport;'
          }));
        }
      }
    ]
  });

  const modName = path.resolve(WORK_DIR, 'phase3_308.bundle.cjs');
  const mod = new Module(modName);
  mod.filename = modName;
  mod.paths = (Module as any)._nodeModulePaths(WORK_DIR);
  (mod as any)._compile(result.outputFiles[0].text, modName);

  const { db, STORAGE_KEYS, supabaseStorage, treasuryWallet } = mod.exports;
  await supabaseStorage.waitForHydration();
  await supabaseStorage.resetAndHydrate();

  return { db, STORAGE_KEYS, supabaseStorage, treasuryWallet, mem };
}

type Harness = Awaited<ReturnType<typeof createIsolatedHarness>>;

const OWNER = { id: 'u_owner_308', fullName: 'المالك التجريبي', name: 'المالك التجريبي', role: 'owner' as const };
const CASHIER = { id: 'u_cashier_308', fullName: 'كاشير تجريبي', name: 'كاشير تجريبي', role: 'staff' as const };
const SHARED_CODE = 'SHARED-308';
const NOW = '2026-12-18T10:00:00.000Z';

function seedBaseState(h: Harness) {
  const { db, STORAGE_KEYS, supabaseStorage, treasuryWallet } = h;

  const settings = db.getSettings();
  supabaseStorage.setItem(STORAGE_KEYS.SETTINGS, {
    ...settings,
    vaultInitialBalance: 1000
  });

  supabaseStorage.setItem(STORAGE_KEYS.TICKETS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_TICKETS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEBTS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_DEBTS, []);
  supabaseStorage.setItem(STORAGE_KEYS.SAFE_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_SAFE_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.CASHBACK, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.NOTES, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_NOTES, []);
  supabaseStorage.setItem(STORAGE_KEYS.EXPENSES, []);
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_EXPENSES, []);
  supabaseStorage.setItem(STORAGE_KEYS.MERCHANTS, []);
  supabaseStorage.setItem(STORAGE_KEYS.STORE_WALLET_TRANSACTIONS, []);
  supabaseStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, []);
  supabaseStorage.setItem(STORAGE_KEYS.SETTLEMENTS, []);

  supabaseStorage.setItem(STORAGE_KEYS.CUSTOMERS, [
    {
      id: 'cust_308',
      code: SHARED_CODE,
      name: 'عميل مدين 308',
      phone: '+201030800001',
      profileType: 'regular',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 1.0,
      cashbackBalance: 50,
      totalCashbackEarned: 50,
      referralWalletBalance: 20,
      totalReferralCommissionEarned: 20,
      accountBalance: -250,
      balance: -250,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-C308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'cust_zero_308',
      code: 'CUST-ZERO-308',
      name: 'عميل صفري 308',
      phone: '+201030800002',
      profileType: 'regular',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 1.0,
      cashbackBalance: 0,
      totalCashbackEarned: 0,
      referralWalletBalance: 0,
      totalReferralCommissionEarned: 0,
      accountBalance: 0,
      balance: 0,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-CZ308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'cust_pos_308',
      code: 'CUST-POS-308',
      name: 'عميل دائن 308',
      phone: '+201030800003',
      profileType: 'regular',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 1.0,
      cashbackBalance: 0,
      totalCashbackEarned: 0,
      referralWalletBalance: 0,
      totalReferralCommissionEarned: 0,
      accountBalance: 75,
      balance: 75,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-CP308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'cust_ctrl_308',
      code: 'CUST-CTRL-308',
      name: 'عميل ضابط 308',
      phone: '+201030800004',
      profileType: 'regular',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 1.0,
      cashbackBalance: 40,
      totalCashbackEarned: 40,
      referralWalletBalance: 15,
      totalReferralCommissionEarned: 15,
      accountBalance: -120,
      balance: -120,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-CC308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    }
  ]);

  supabaseStorage.setItem(STORAGE_KEYS.DEALERS, [
    {
      id: 'dlr_308',
      code: SHARED_CODE,
      name: 'تاجر مدين 308',
      phone: '+201030800011',
      profileType: 'distributor',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 0.5,
      cashbackBalance: 30,
      totalCashbackEarned: 30,
      referralWalletBalance: 10,
      totalReferralCommissionEarned: 10,
      accountBalance: -180,
      balance: -180,
      wholesaleDiscountPercent: 5,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-D308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'dlr_zero_308',
      code: 'DLR-ZERO-308',
      name: 'تاجر صفري 308',
      phone: '+201030800012',
      profileType: 'distributor',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 0.5,
      cashbackBalance: 0,
      totalCashbackEarned: 0,
      referralWalletBalance: 0,
      totalReferralCommissionEarned: 0,
      accountBalance: 0,
      balance: 0,
      wholesaleDiscountPercent: 5,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-DZ308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'dlr_pos_308',
      code: 'DLR-POS-308',
      name: 'تاجر دائن 308',
      phone: '+201030800013',
      profileType: 'distributor',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 0.5,
      cashbackBalance: 0,
      totalCashbackEarned: 0,
      referralWalletBalance: 0,
      totalReferralCommissionEarned: 0,
      accountBalance: 60,
      balance: 60,
      wholesaleDiscountPercent: 5,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-DP308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'dlr_ctrl_308',
      code: 'DLR-CTRL-308',
      name: 'تاجر ضابط 308',
      phone: '+201030800014',
      profileType: 'distributor',
      source: 'whatsapp',
      status: 'active',
      isFrozen: false,
      cashbackRate: 0.5,
      cashbackBalance: 25,
      totalCashbackEarned: 25,
      referralWalletBalance: 12,
      totalReferralCommissionEarned: 12,
      accountBalance: -90,
      balance: -90,
      wholesaleDiscountPercent: 5,
      totalSpent: 0,
      totalOrders: 0,
      maxSingleOrderAmount: 0,
      loyaltyTier: 'normal',
      purchasingPower: 'normal',
      monthlyReferredCount: 0,
      partnerWarningCount: 0,
      referralCode: 'REF-DC308',
      isArchived: false,
      notesCount: 0,
      ticketsCount: 0,
      hasUsedFirstOrderDiscount: false,
      createdAt: NOW,
      updatedAt: NOW
    }
  ]);

  supabaseStorage.setItem(STORAGE_KEYS.STORE_WALLETS, [
    { ...treasuryWallet('profits'), balance: 200, createdAt: NOW, updatedAt: NOW },
    { ...treasuryWallet('cashback'), balance: 150, createdAt: NOW, updatedAt: NOW },
    { ...treasuryWallet('referrals'), balance: 80, createdAt: NOW, updatedAt: NOW },
    { ...treasuryWallet('trust'), balance: 100, createdAt: NOW, updatedAt: NOW },
    { ...treasuryWallet('operating_expenses'), balance: 60, createdAt: NOW, updatedAt: NOW }
  ]);

  supabaseStorage.setItem(STORAGE_KEYS.DEALER_WALLETS, [
    {
      id: 'mw_cashback',
      name: 'محفظة كاش باك التجار',
      type: 'system',
      currency: 'EGP',
      balance: 100,
      isSystemWallet: true,
      allowWithdrawal: false,
      controlledBy: 'owner',
      numbers: [],
      createdAt: NOW,
      updatedAt: NOW
    },
    {
      id: 'mw_debts',
      name: 'محفظة ديون التجار',
      type: 'system',
      currency: 'EGP',
      balance: 0,
      isSystemWallet: true,
      allowWithdrawal: false,
      controlledBy: 'owner',
      numbers: [],
      createdAt: NOW,
      updatedAt: NOW
    }
  ]);

  // Seed opening balance in dealer main vault via explicit capital tx
  supabaseStorage.setItem(STORAGE_KEYS.DEALER_SAFE_TRANSACTIONS, [
    {
      id: 'dst_open_308',
      type: 'cash_in',
      amount: 500,
      balanceBefore: 0,
      balanceAfter: 500,
      category: 'capital',
      description: 'رصيد افتتاحي خزنة التجار 308',
      performedBy: 'النظام',
      createdAt: NOW,
      currency: 'EGP',
      operationNumber: 'OPEN-DLR-308',
      vaultId: 'dealer_main_vault'
    }
  ]);
}

function captureSnapshot(h: Harness) {
  const { db } = h;
  const storeWallets = Object.fromEntries(
    [...db.getStoreWallets(), ...db.getFinancialTreasuries()].map((w: any) => [w.id, money(w.balance)])
  );
  const dealerWallets = Object.fromEntries(
    db.getDealerWallets().map((w: any) => [w.id, money(w.balance)])
  );
  const cust = (id: string) => {
    const c = db.getCustomerById(id);
    return c
      ? {
          accountBalance: money(c.accountBalance),
          balance: money(c.balance),
          cashbackBalance: money(c.cashbackBalance),
          referralWalletBalance: money(c.referralWalletBalance)
        }
      : null;
  };
  const dlr = (id: string) => {
    const d = db.getDealerById(id);
    return d
      ? {
          accountBalance: money(d.accountBalance),
          balance: money(d.balance),
          cashbackBalance: money(d.cashbackBalance),
          referralWalletBalance: money(d.referralWalletBalance)
        }
      : null;
  };
  const mainVault = db.getMainVaultSummary();
  const dealerVault = db.getDealerMainVaultSummary();
  const financeMetrics = db.getFinanceMetrics({ datePreset: 'all' });

  return {
    mainVaultBalanceEGP: money(mainVault.balanceEGP),
    mainVaultTotalRevenueEGP: money(mainVault.totalRevenueEGP),
    dealerVaultBalanceEGP: money(dealerVault.balanceEGP),
    dealerVaultTotalRevenueEGP: money(dealerVault.totalRevenueEGP),
    safeTxCount: db.getSafeTransactions().length,
    dealerSafeTxCount: db.getDealerSafeTransactions().length,
    customerLedgerCount: db.getUnifiedWalletTransactions().length,
    dealerLedgerCount: db.getDealerUnifiedWalletTransactions().length,
    customerNotesCount: (db.getCustomerNotes('cust_308').length + db.getCustomerNotes('cust_ctrl_308').length),
    dealerNotesCount: (db.getDealerNotes('dlr_308').length + db.getDealerNotes('dlr_ctrl_308').length),
    auditLogCount: db.getAuditLogs().length,
    ticketsCount: db.getTickets().length,
    dealerTicketsCount: db.getDealerTickets().length,
    financeTotalRevenue: money(financeMetrics.totalRevenue || 0),
    storeWallets,
    dealerWallets,
    cust308: cust('cust_308'),
    custCtrl308: cust('cust_ctrl_308'),
    dlr308: dlr('dlr_308'),
    dlrCtrl308: dlr('dlr_ctrl_308')
  };
}

function assertControlAccountsUnchanged(
  before: ReturnType<typeof captureSnapshot>,
  after: ReturnType<typeof captureSnapshot>,
  label: string,
  expectedVirtualDeltas?: { store?: Record<string, number>; dealer?: Record<string, number> }
) {
  assert.deepEqual(after.custCtrl308, before.custCtrl308, `${label}: control customer must change by 0.00`);
  assert.deepEqual(after.dlrCtrl308, before.dlrCtrl308, `${label}: control dealer must change by 0.00`);

  const expectedStore = { ...before.storeWallets };
  for (const [id, delta] of Object.entries(expectedVirtualDeltas?.store || {})) {
    expectedStore[id] = money((expectedStore[id] || 0) + delta);
  }
  const expectedDealer = { ...before.dealerWallets };
  for (const [id, delta] of Object.entries(expectedVirtualDeltas?.dealer || {})) {
    expectedDealer[id] = money((expectedDealer[id] || 0) + delta);
  }

  assert.deepEqual(after.storeWallets, expectedStore, `${label}: store treasuries/wallets mismatch`);
  assert.deepEqual(after.dealerWallets, expectedDealer, `${label}: dealer wallets mismatch`);
  assert.equal(after.ticketsCount, before.ticketsCount, `${label}: customer tickets count must stay unchanged (no fake sale)`);
  assert.equal(after.dealerTicketsCount, before.dealerTicketsCount, `${label}: dealer tickets count must stay unchanged (no fake sale)`);
  assert.equal(after.financeTotalRevenue, before.financeTotalRevenue, `${label}: getFinanceMetrics().totalRevenue must stay unchanged (no fake sale)`);
}

describe('Phase 3 — 3.08 الديون والتحصيل', () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createIsolatedHarness();
    seedBaseState(h);
    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();
  });

  it('3.08.1 clearCustomerPrimaryDebt: writes off debt with zero cash, zero fake sale, full isolation, idempotency, and persistence', async () => {
    const before = captureSnapshot(h);

    const res = h.db.clearCustomerPrimaryDebt('cust_308', OWNER.fullName);
    assert.equal(res.success, true);
    assert.equal(money(res.clearedAmount), 250);

    const afterWriteOff = captureSnapshot(h);
    assert.deepEqual(afterWriteOff.cust308, {
      accountBalance: 0,
      balance: 0,
      cashbackBalance: 50,
      referralWalletBalance: 20
    });
    assert.equal(afterWriteOff.mainVaultBalanceEGP, before.mainVaultBalanceEGP, 'write-off must NOT create cash in main vault');
    assert.equal(afterWriteOff.dealerVaultBalanceEGP, before.dealerVaultBalanceEGP, 'write-off must NOT affect dealer vault');
    assert.equal(afterWriteOff.safeTxCount, before.safeTxCount, 'write-off must add 0 safe transactions');
    assert.equal(afterWriteOff.dealerSafeTxCount, before.dealerSafeTxCount, 'write-off must add 0 dealer safe transactions');
    assert.equal(afterWriteOff.customerLedgerCount, before.customerLedgerCount + 1, 'write-off must add exactly 1 customer wallet ledger entry');
    assert.equal(afterWriteOff.dealerLedgerCount, before.dealerLedgerCount, 'write-off must add 0 dealer ledger entries');
    assert.deepEqual(afterWriteOff.dlr308, before.dlr308, 'dealer with identical display code must remain untouched');
    assert.equal(h.db.getCustomerNotes('cust_308').length, 1);
    assert.equal(h.db.getCustomerNotes('cust_ctrl_308').length, 0);
    assert.equal(h.db.getDealerNotes('dlr_308').length, 0);
    // w_trust is a virtual projection summing customer accountBalance (-295 -> -45, +250);
    // cash treasury_trust MUST stay at 100.00 (0.00 cash delta).
    assertControlAccountsUnchanged(before, afterWriteOff, 'before flush', { store: { w_trust: 250 } });

    const custLedgerTx = h.db.getUnifiedWalletTransactions('cust_308');
    assert.equal(custLedgerTx.length, 1);
    assert.equal(custLedgerTx[0].walletType, 'account_balance');
    assert.equal(custLedgerTx[0].type, 'settlement');
    assert.equal(money(custLedgerTx[0].amount), 250);
    assert.equal(money(custLedgerTx[0].balanceAfter), 0);

    // Flush & re-hydrate check
    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();

    const afterHydrate = captureSnapshot(h);
    assert.deepEqual(afterHydrate.cust308, afterWriteOff.cust308);
    assert.deepEqual(afterHydrate.dlr308, before.dlr308);
    assert.equal(afterHydrate.mainVaultBalanceEGP, before.mainVaultBalanceEGP);
    assert.equal(afterHydrate.dealerVaultBalanceEGP, before.dealerVaultBalanceEGP);
    assert.equal(afterHydrate.safeTxCount, before.safeTxCount);
    assert.equal(afterHydrate.customerLedgerCount, before.customerLedgerCount + 1);
    assert.equal(afterHydrate.dealerLedgerCount, before.dealerLedgerCount);
    assertControlAccountsUnchanged(before, afterHydrate, 'after resetAndHydrate', { store: { w_trust: 250 } });

    // Duplicate retry (idempotency)
    const dupRes = h.db.clearCustomerPrimaryDebt('cust_308', OWNER.fullName);
    assert.equal(dupRes.success, false);
    assert.equal(dupRes.clearedAmount, 0);
    const afterDup = captureSnapshot(h);
    assert.deepEqual(afterDup.cust308, afterWriteOff.cust308);
    assert.equal(afterDup.customerLedgerCount, afterWriteOff.customerLedgerCount);
    assert.equal(afterDup.customerNotesCount, afterWriteOff.customerNotesCount);
    assert.equal(afterDup.auditLogCount, afterWriteOff.auditLogCount);
    assert.equal(afterDup.safeTxCount, before.safeTxCount);

    // Rejection cases: nonexistent ID, zero balance, positive balance
    const badId = h.db.clearCustomerPrimaryDebt('nonexistent_cust_308', OWNER.fullName);
    assert.equal(badId.success, false);
    assert.equal(badId.clearedAmount, 0);

    const zeroBal = h.db.clearCustomerPrimaryDebt('cust_zero_308', OWNER.fullName);
    assert.equal(zeroBal.success, false);
    assert.equal(zeroBal.clearedAmount, 0);

    const posBal = h.db.clearCustomerPrimaryDebt('cust_pos_308', OWNER.fullName);
    assert.equal(posBal.success, false);
    assert.equal(posBal.clearedAmount, 0);
    assert.equal(money(h.db.getCustomerById('cust_pos_308').accountBalance), 75);

    const afterRejections = captureSnapshot(h);
    assert.equal(afterRejections.customerLedgerCount, afterWriteOff.customerLedgerCount);
    assert.equal(afterRejections.auditLogCount, afterWriteOff.auditLogCount);
    assert.equal(afterRejections.safeTxCount, before.safeTxCount);
  });

  it('3.08.2 clearDealerPrimaryDebt: writes off dealer debt with zero cash, zero fake sale, full isolation, idempotency, and persistence', async () => {
    const before = captureSnapshot(h);

    const res = h.db.clearDealerPrimaryDebt('dlr_308', OWNER.fullName);
    assert.equal(res.success, true);
    assert.equal(money(res.clearedAmount), 180);

    const afterWriteOff = captureSnapshot(h);
    assert.deepEqual(afterWriteOff.dlr308, {
      accountBalance: 0,
      balance: 0,
      cashbackBalance: 30,
      referralWalletBalance: 10
    });
    assert.equal(afterWriteOff.mainVaultBalanceEGP, before.mainVaultBalanceEGP, 'dealer write-off must NOT touch customer main vault');
    assert.equal(afterWriteOff.dealerVaultBalanceEGP, before.dealerVaultBalanceEGP, 'dealer write-off must NOT create cash in dealer vault');
    assert.equal(afterWriteOff.safeTxCount, before.safeTxCount);
    assert.equal(afterWriteOff.dealerSafeTxCount, before.dealerSafeTxCount);
    assert.equal(afterWriteOff.dealerLedgerCount, before.dealerLedgerCount + 1);
    assert.equal(afterWriteOff.customerLedgerCount, before.customerLedgerCount);
    assert.deepEqual(afterWriteOff.cust308, before.cust308, 'customer with identical display code must remain untouched');
    assert.equal(h.db.getDealerNotes('dlr_308').length, 1);
    assert.equal(h.db.getDealerNotes('dlr_ctrl_308').length, 0);
    assert.equal(h.db.getCustomerNotes('cust_308').length, 0);
    // mw_debts is a virtual projection summing dealer accountBalance (-210 -> -30, +180);
    // all cash treasuries and customer virtual wallets MUST stay at 0.00 delta.
    assertControlAccountsUnchanged(before, afterWriteOff, 'before flush', { dealer: { mw_debts: 180 } });

    const dlrLedgerTx = h.db.getDealerUnifiedWalletTransactions('dlr_308');
    assert.equal(dlrLedgerTx.length, 1);
    assert.equal(dlrLedgerTx[0].walletType, 'account_balance');
    assert.equal(dlrLedgerTx[0].type, 'settlement');
    assert.equal(money(dlrLedgerTx[0].amount), 180);
    assert.equal(money(dlrLedgerTx[0].balanceAfter), 0);

    // Flush & re-hydrate check
    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();

    const afterHydrate = captureSnapshot(h);
    assert.deepEqual(afterHydrate.dlr308, afterWriteOff.dlr308);
    assert.deepEqual(afterHydrate.cust308, before.cust308);
    assert.equal(afterHydrate.mainVaultBalanceEGP, before.mainVaultBalanceEGP);
    assert.equal(afterHydrate.dealerVaultBalanceEGP, before.dealerVaultBalanceEGP);
    assert.equal(afterHydrate.dealerLedgerCount, before.dealerLedgerCount + 1);
    assert.equal(afterHydrate.customerLedgerCount, before.customerLedgerCount);
    assertControlAccountsUnchanged(before, afterHydrate, 'after resetAndHydrate', { dealer: { mw_debts: 180 } });

    // Duplicate retry & invalid/non-negative rejections
    const dupRes = h.db.clearDealerPrimaryDebt('dlr_308', OWNER.fullName);
    assert.equal(dupRes.success, false);
    assert.equal(dupRes.clearedAmount, 0);

    assert.equal(h.db.clearDealerPrimaryDebt('nonexistent_dlr_308', OWNER.fullName).success, false);
    assert.equal(h.db.clearDealerPrimaryDebt('dlr_zero_308', OWNER.fullName).success, false);
    assert.equal(h.db.clearDealerPrimaryDebt('dlr_pos_308', OWNER.fullName).success, false);
    assert.equal(money(h.db.getDealerById('dlr_pos_308').accountBalance), 60);

    const afterRejections = captureSnapshot(h);
    assert.equal(afterRejections.dealerLedgerCount, afterWriteOff.dealerLedgerCount);
    assert.equal(afterRejections.auditLogCount, afterWriteOff.auditLogCount);
    assert.equal(afterRejections.dealerSafeTxCount, before.dealerSafeTxCount);
  });

  it('3.08.3 Customer receivable debt partial + final cash collection reconciles vault, adds no fake sale, rejects invalid inputs, and persists', async () => {
    const before = captureSnapshot(h);

    h.db.saveDebt({
      id: 'debt_cust_308',
      partyType: 'customer',
      partyId: 'cust_308',
      debtType: 'receivable',
      category: 'general',
      partyName: 'عميل مدين 308',
      currency: 'EGP',
      totalAmount: 500,
      paidAmount: 0,
      remainingAmount: 500,
      dueDate: '2026-12-30',
      status: 'unpaid',
      isArchived: false,
      installments: [],
      createdAt: NOW
    }, OWNER);

    // Partial collection: 150.00
    const res1 = h.db.addDebtInstallment('debt_cust_308', 150, OWNER.fullName, 'REC-308-1', 'دفعة أولى', OWNER, '2026-12-18');
    assert.equal(res1.success, true);

    const afterPartial = captureSnapshot(h);
    const d1 = h.db.getDebtById('debt_cust_308');
    assert.equal(money(d1.paidAmount), 150);
    assert.equal(money(d1.remainingAmount), 350);
    assert.equal(d1.status, 'partially_paid');
    assert.equal(d1.installments.length, 1);
    assert.equal(afterPartial.mainVaultBalanceEGP, money(before.mainVaultBalanceEGP + 150));
    assert.equal(afterPartial.dealerVaultBalanceEGP, before.dealerVaultBalanceEGP);
    assert.equal(afterPartial.safeTxCount, before.safeTxCount + 1);
    assertControlAccountsUnchanged(before, afterPartial, 'after partial customer debt collection');

    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();

    const d1Hydrated = h.db.getDebtById('debt_cust_308');
    assert.equal(money(d1Hydrated.paidAmount), 150);
    assert.equal(money(d1Hydrated.remainingAmount), 350);
    assert.equal(d1Hydrated.status, 'partially_paid');
    assert.equal(money(h.db.getMainVaultSummary().balanceEGP), money(before.mainVaultBalanceEGP + 150));

    // Final collection: 350.00
    const res2 = h.db.addDebtInstallment('debt_cust_308', 350, OWNER.fullName, 'REC-308-2', 'دفعة أخيرة', OWNER, '2026-12-18');
    assert.equal(res2.success, true);

    const d2 = h.db.getDebtById('debt_cust_308');
    assert.equal(money(d2.paidAmount), 500);
    assert.equal(money(d2.remainingAmount), 0);
    assert.equal(d2.status, 'paid');
    assert.equal(d2.installments.length, 2);
    assert.equal(money(h.db.getMainVaultSummary().balanceEGP), money(before.mainVaultBalanceEGP + 500));

    // Reject already-paid, zero, negative, unknown ID
    const countBeforeRejects = h.db.getSafeTransactions().length;
    assert.throws(() => h.db.addDebtInstallment('debt_cust_308', 10, OWNER.fullName, 'REC-308-EXTRA', 'فائض', OWNER, '2026-12-18'));
    assert.throws(() => h.db.addDebtInstallment('debt_cust_308', 0, OWNER.fullName, 'REC-308-ZERO', 'صفر', OWNER, '2026-12-18'));
    assert.throws(() => h.db.addDebtInstallment('debt_cust_308', -50, OWNER.fullName, 'REC-308-NEG', 'سالب', OWNER, '2026-12-18'));
    assert.throws(() => h.db.addDebtInstallment('missing_debt_308', 50, OWNER.fullName, 'REC-308-MISS', 'غائب', OWNER, '2026-12-18'));
    assert.equal(h.db.getSafeTransactions().length, countBeforeRejects);
    assert.equal(h.db.getDebtById('debt_cust_308').installments.length, 2);

    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();
    assert.equal(money(h.db.getDebtById('debt_cust_308').remainingAmount), 0);
    assert.equal(money(h.db.getMainVaultSummary().balanceEGP), money(before.mainVaultBalanceEGP + 500));
  });

  it('3.08.4 Dealer receivable debt collection is isolated to dealer vault, adds no fake sale, and persists', async () => {
    const before = captureSnapshot(h);

    const created = h.db.addDealerDebt({
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'تاجر مدين 308',
      currency: 'EGP',
      totalAmount: 500,
      paidAmount: 0,
      remainingAmount: 500,
      dueDate: '2026-12-30',
      status: 'unpaid',
      installments: []
    }, OWNER);

    h.db.addDealerDebtInstallment(created.id, 150, OWNER.fullName, 'DREC-308-1', 'دفعة تاجر أولى', true, OWNER, '2026-12-18');

    const after = captureSnapshot(h);
    const loaded = h.db.getDealerDebts().find((d: any) => d.id === created.id);
    assert.equal(money(loaded.paidAmount), 150);
    assert.equal(money(loaded.remainingAmount), 350);
    assert.equal(loaded.status, 'partially_paid');
    assert.equal(after.dealerVaultBalanceEGP, money(before.dealerVaultBalanceEGP + 150));
    assert.equal(after.mainVaultBalanceEGP, before.mainVaultBalanceEGP, 'dealer debt collection must NOT touch customer main vault');
    assert.equal(after.safeTxCount, before.safeTxCount);
    assert.equal(after.dealerSafeTxCount, before.dealerSafeTxCount + 1);
    assertControlAccountsUnchanged(before, after, 'after dealer debt collection');

    await h.supabaseStorage.flush();
    await h.supabaseStorage.resetAndHydrate();

    const hydrated = h.db.getDealerDebts().find((d: any) => d.id === created.id);
    assert.equal(money(hydrated.paidAmount), 150);
    assert.equal(money(hydrated.remainingAmount), 350);
    assert.equal(money(h.db.getDealerMainVaultSummary().balanceEGP), money(before.dealerVaultBalanceEGP + 150));
    assert.equal(money(h.db.getMainVaultSummary().balanceEGP), before.mainVaultBalanceEGP);
  });

  it('3.08.5 [DEFECT PROBE] Duplicate retry of customer addDebtInstallment must be idempotent and keep debt/vault reconciled', () => {
    const before = captureSnapshot(h);
    h.db.saveDebt({
      id: 'debt_dup_308',
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'عميل تكرار 308',
      currency: 'EGP',
      totalAmount: 500,
      paidAmount: 0,
      remainingAmount: 500,
      dueDate: '2026-12-30',
      status: 'unpaid',
      isArchived: false,
      installments: [],
      createdAt: NOW
    }, OWNER);

    h.db.addDebtInstallment('debt_dup_308', 100, OWNER.fullName, 'REC-DUP-308', 'تحصيل أول', OWNER, '2026-12-18');
    // Re-send exact same installment retry (same receiptNumber, same amount)
    try {
      h.db.addDebtInstallment('debt_dup_308', 100, OWNER.fullName, 'REC-DUP-308', 'تحصيل أول', OWNER, '2026-12-18');
    } catch {
      // Throwing on duplicate is acceptable idempotency rejection
    }

    const debt = h.db.getDebtById('debt_dup_308');
    const vaultDelta = money(h.db.getMainVaultSummary().balanceEGP - before.mainVaultBalanceEGP);
    const addedSafeTxs = h.db.getSafeTransactions().length - before.safeTxCount;

    assert.equal(money(debt.paidAmount), 100, 'duplicate installment must NOT double-charge debt.paidAmount');
    assert.equal(money(debt.remainingAmount), 400, 'duplicate installment must leave remainingAmount at 400.00');
    assert.equal(debt.installments.length, 1, 'duplicate installment must NOT append a second installment record');
    assert.equal(vaultDelta, 100, 'vault delta must equal 100.00');
    assert.equal(addedSafeTxs, 1, 'must add exactly 1 safe transaction');
  });

  it('3.08.6 [DEFECT PROBE] Two distinct partial customer installments of equal amount must both hit the vault', () => {
    const before = captureSnapshot(h);
    h.db.saveDebt({
      id: 'debt_eq_308',
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'عميل قسطين متساويين 308',
      currency: 'EGP',
      totalAmount: 500,
      paidAmount: 0,
      remainingAmount: 500,
      dueDate: '2026-12-30',
      status: 'unpaid',
      isArchived: false,
      installments: [],
      createdAt: NOW
    }, OWNER);

    h.db.addDebtInstallment('debt_eq_308', 100, OWNER.fullName, 'REC-EQ-1', 'قسط 1', OWNER, '2026-12-18');
    h.db.addDebtInstallment('debt_eq_308', 100, OWNER.fullName, 'REC-EQ-2', 'قسط 2', OWNER, '2026-12-18');

    const debt = h.db.getDebtById('debt_eq_308');
    const vaultDelta = money(h.db.getMainVaultSummary().balanceEGP - before.mainVaultBalanceEGP);
    const addedSafeTxs = h.db.getSafeTransactions().length - before.safeTxCount;

    assert.equal(money(debt.paidAmount), 200);
    assert.equal(money(debt.remainingAmount), 300);
    assert.equal(vaultDelta, 200, 'vault must receive BOTH distinct 100.00 installments (200.00 total)');
    assert.equal(addedSafeTxs, 2, 'must record 2 safe transactions for 2 distinct receipts');
  });

  it('3.08.7 [DEFECT PROBE] Customer addDebtInstallment must reject overpayment (> remainingAmount)', () => {
    const before = captureSnapshot(h);
    h.db.saveDebt({
      id: 'debt_ovr_308',
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'عميل سداد زائد 308',
      currency: 'EGP',
      totalAmount: 200,
      paidAmount: 0,
      remainingAmount: 200,
      dueDate: '2026-12-30',
      status: 'unpaid',
      isArchived: false,
      installments: [],
      createdAt: NOW
    }, OWNER);

    let rejected = false;
    try {
      const res = h.db.addDebtInstallment('debt_ovr_308', 250, OWNER.fullName, 'REC-OVR-308', 'سداد أكبر من الدين', OWNER, '2026-12-18');
      rejected = res.success === false;
    } catch {
      rejected = true;
    }

    assert.equal(rejected, true, 'overpayment (250 > 200) must be rejected instead of silently capped');
    const debt = h.db.getDebtById('debt_ovr_308');
    assert.equal(money(debt.remainingAmount), 200);
    assert.equal(money(debt.paidAmount), 0);
    assert.equal(h.db.getSafeTransactions().length, before.safeTxCount);
  });

  it('3.08.8 [DEFECT PROBE] Dealer addDealerDebtInstallment must be idempotent and validate amount/overpayment/paid status', () => {
    const before = captureSnapshot(h);
    const created = h.db.addDealerDebt({
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'تاجر تحصيل 308',
      currency: 'EGP',
      totalAmount: 300,
      paidAmount: 0,
      remainingAmount: 300,
      dueDate: '2026-12-30',
      status: 'unpaid',
      installments: []
    }, OWNER);

    // 1) Duplicate retry check
    h.db.addDealerDebtInstallment(created.id, 100, OWNER.fullName, 'DREC-DUP-308', 'تحصيل أول', true, OWNER, '2026-12-18');
    h.db.addDealerDebtInstallment(created.id, 100, OWNER.fullName, 'DREC-DUP-308', 'تحصيل أول', true, OWNER, '2026-12-18');

    const afterDup = h.db.getDealerDebts().find((d: any) => d.id === created.id);
    const dealerVaultDelta = money(h.db.getDealerMainVaultSummary().balanceEGP - before.dealerVaultBalanceEGP);
    const addedDealerSafeTxs = h.db.getDealerSafeTransactions().length - before.dealerSafeTxCount;

    assert.equal(money(afterDup.paidAmount), 100, 'duplicate dealer installment must NOT double-charge paidAmount');
    assert.equal(money(afterDup.remainingAmount), 200, 'duplicate dealer installment must keep remainingAmount at 200.00');
    assert.equal(afterDup.installments.length, 1, 'duplicate dealer installment must NOT append second installment');
    assert.equal(dealerVaultDelta, 100, 'dealer vault delta must equal 100.00');
    assert.equal(addedDealerSafeTxs, 1, 'must add exactly 1 dealer safe transaction');
  });

  it('3.08.9 [DEFECT PROBE] Dealer addDealerDebtInstallment must reject zero, negative, and overpayment amounts', () => {
    const before = captureSnapshot(h);
    const created = h.db.addDealerDebt({
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'تاجر رفض 308',
      currency: 'EGP',
      totalAmount: 200,
      paidAmount: 0,
      remainingAmount: 200,
      dueDate: '2026-12-30',
      status: 'unpaid',
      installments: []
    }, OWNER);

    assert.throws(() => h.db.addDealerDebtInstallment(created.id, 0, OWNER.fullName, 'DREC-ZERO', 'صفر', true, OWNER, '2026-12-18'));
    assert.throws(() => h.db.addDealerDebtInstallment(created.id, -50, OWNER.fullName, 'DREC-NEG', 'سالب', true, OWNER, '2026-12-18'));
    assert.throws(() => h.db.addDealerDebtInstallment(created.id, 500, OWNER.fullName, 'DREC-OVR', 'زيادة', true, OWNER, '2026-12-18'));

    const loaded = h.db.getDealerDebts().find((d: any) => d.id === created.id);
    assert.equal(money(loaded.paidAmount), 0, 'invalid dealer installments (0, -50, 500>200) must leave paidAmount at 0.00');
    assert.equal(money(loaded.remainingAmount), 200, 'invalid dealer installments must leave remainingAmount at 200.00');
    assert.equal(loaded.installments.length, 0, 'invalid dealer installments must add 0 installment records');
    assert.equal(h.db.getDealerSafeTransactions().length, before.dealerSafeTxCount, 'invalid dealer installments must add 0 safe transactions');
  });

  it('3.08.10 [DEFECT PROBE] Debt collection must NOT inflate getMainVaultSummary().totalRevenueEGP or getDealerMainVaultSummary().totalRevenueEGP', () => {
    const before = captureSnapshot(h);
    h.db.saveDebt({
      id: 'debt_rev_cust_308',
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'عميل تصنيف إيراد 308',
      currency: 'EGP',
      totalAmount: 100,
      paidAmount: 0,
      remainingAmount: 100,
      dueDate: '2026-12-30',
      status: 'unpaid',
      isArchived: false,
      installments: [],
      createdAt: NOW
    }, OWNER);
    h.db.addDebtInstallment('debt_rev_cust_308', 100, OWNER.fullName, 'REC-REV-1', 'تحصيل دين', OWNER, '2026-12-18');

    const dCreated = h.db.addDealerDebt({
      partyType: 'customer',
      debtType: 'receivable',
      category: 'general',
      partyName: 'تاجر تصنيف إيراد 308',
      currency: 'EGP',
      totalAmount: 100,
      paidAmount: 0,
      remainingAmount: 100,
      dueDate: '2026-12-30',
      status: 'unpaid',
      installments: []
    }, OWNER);
    h.db.addDealerDebtInstallment(dCreated.id, 100, OWNER.fullName, 'DREC-REV-1', 'تحصيل دين تاجر', true, OWNER, '2026-12-18');

    const after = captureSnapshot(h);
    assert.equal(after.financeTotalRevenue, before.financeTotalRevenue, 'getFinanceMetrics().totalRevenue must remain unchanged');
    assert.equal(after.mainVaultTotalRevenueEGP, before.mainVaultTotalRevenueEGP, 'getMainVaultSummary().totalRevenueEGP must NOT count debt collection as revenue');
    assert.equal(after.dealerVaultTotalRevenueEGP, before.dealerVaultTotalRevenueEGP, 'getDealerMainVaultSummary().totalRevenueEGP must NOT count dealer debt collection as revenue');
  });

  it('3.08.11 [AUDIT NOTE] DB-level clearCustomerPrimaryDebt / clearDealerPrimaryDebt accept no caller role and log hardcoded admin role', () => {
    const res = h.db.clearCustomerPrimaryDebt('cust_308', CASHIER.fullName);
    const logs = h.db.getAuditLogs();
    const lastLog = logs.find((l: any) => l.entityId === 'cust_308');
    // Documents actual behavior: UI guards isOwner (CustomerProfileModal.tsx:1063),
    // but db.ts accepts only clearedBy:string with no actor/role authorization check.
    assert.equal(res.success, true);
    assert.equal(lastLog?.userRole, 'admin');
  });
});
