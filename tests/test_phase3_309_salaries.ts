import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';

const WORK_DIR = process.cwd();
const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
    transport
  };
}

async function createIsolatedHarness() {
  const mem = createInMemorySupabase();
  (globalThis as any).__p309Transport = mem.transport;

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
    throw new Error('NETWORK_DISABLED_FOR_PHASE3_309');
  };

  const result = await esbuild.build({
    stdin: {
      contents: `
        export { db, STORAGE_KEYS } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { ReportEngine } from './src/services/reporting/reportEngine';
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
            namespace: 'p309-mock'
          }));
          b.onLoad({ filter: /.*/, namespace: 'p309-mock' }, () => ({
            contents: 'export const supabase = globalThis.__p309Transport;'
          }));
        }
      }
    ]
  });

  const modName = path.resolve(WORK_DIR, 'phase3_309.bundle.cjs');
  const mod = new Module(modName);
  mod.filename = modName;
  mod.paths = (Module as any)._nodeModulePaths(WORK_DIR);
  (mod as any)._compile(result.outputFiles[0].text, modName);

  const { db, supabaseStorage, ReportEngine } = mod.exports;
  await supabaseStorage.waitForHydration();
  await supabaseStorage.resetAndHydrate();

  return { db, supabaseStorage, ReportEngine, mem };
}

const OWNER = {
  id: 'u_owner_309',
  name: 'مالك اختبار 3.09',
  fullName: 'مالك اختبار 3.09',
  username: 'owner309',
  role: 'owner' as const
};

function snapshotUnrelatedAccounts(db: any) {
  return {
    storeWallets: db.getStoreWallets().map((w: any) => ({ id: w.id, balance: money(Number(w.balance || 0)) })),
    storeWalletTxCount: db.getStoreWalletTransactions().length,
    treasuries: db.getFinancialTreasuries().map((t: any) => ({ id: t.id, balance: money(Number(t.balance || 0)) })),
    dealerWallets: db.getDealerWallets().map((w: any) => ({ id: w.id, balance: money(Number(w.balance || 0)) })),
    dealerSafe: money(db.getDealerMainVaultSummary().balanceEGP),
    dealerSafeTxIds: db.getDealerSafeTransactions().map((t: any) => t.id),
    dealerSalaries: structuredClone(db.getDealerSalaries()),
    dealerEmployees: structuredClone(db.getDealerEmployees(true)),
    customers: db.getCustomers(true).map((c: any) => ({ id: c.id, balance: money(Number(c.balance || 0)) })),
    customerTxCount: db.getCustomerTransactions().length,
    dealers: db.getDealers(true).map((d: any) => ({ id: d.id, balance: money(Number(d.balance || 0)) })),
    expensesCount: db.getExpenses(true).length,
    debtsCount: db.getDebts(true).length
  };
}

function seedBaseFixtures(db: any, startingVaultEGP = 20000) {
  db.addSafeTransaction(
    'cash_in',
    startingVaultEGP,
    'capital',
    'رأس مال افتتاحي معزول لاختبار 3.09',
    OWNER.fullName,
    'CAP-309-INIT',
    { operationNumber: 'OP-CAP-309', user: OWNER }
  );

  // Employee A: Month 2026-11 (30 days) => 6000 / 30 = 200.00 EGP/day
  const empA = {
    id: 'emp_309_a',
    employeeCode: 'EMP-309-A',
    fullName: 'أحمد علي الاختباري',
    phone: '01099309001',
    department: 'قسم الزبائن',
    jobTitle: 'موظف دعم',
    baseSalary: 6000,
    hireDate: '2026-01-01',
    status: 'active' as const,
    advances: [],
    incentives: [],
    deductions: [],
    createdAt: '2026-01-01T08:00:00.000Z'
  };

  // Employee B: Month 2026-10 (31 days) => 9300 / 31 = 300.00 EGP/day
  const empB = {
    id: 'emp_309_b',
    employeeCode: 'EMP-309-B',
    fullName: 'سارة محمود الاختبارية',
    phone: '01099309002',
    department: 'قسم الزبائن',
    jobTitle: 'مشرفة خدمة عملاء',
    baseSalary: 9300,
    hireDate: '2026-01-01',
    status: 'active' as const,
    advances: [],
    incentives: [],
    deductions: [],
    createdAt: '2026-01-01T08:00:00.000Z'
  };

  db.saveEmployee(empA, OWNER);
  db.saveEmployee(empB, OWNER);

  return { empA, empB };
}

function seedAttendanceDays(
  db: any,
  emp: { id: string; fullName: string; department: string },
  month: string,
  spec: { present?: number[]; late?: number[]; absent?: number[]; paidLeave?: number[]; unpaidLeave?: number[] }
) {
  const pad = (d: number) => String(d).padStart(2, '0');
  for (const d of spec.present || []) {
    db.saveAttendance({
      id: `att_${emp.id}_${month}_${pad(d)}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      date: `${month}-${pad(d)}`,
      checkIn: '09:00',
      checkOut: '17:00',
      workHours: 8,
      status: 'present'
    });
  }
  for (const d of spec.late || []) {
    db.saveAttendance({
      id: `att_${emp.id}_${month}_${pad(d)}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      date: `${month}-${pad(d)}`,
      checkIn: '09:45',
      checkOut: '17:00',
      workHours: 7.25,
      status: 'late'
    });
  }
  for (const d of spec.absent || []) {
    db.saveAttendance({
      id: `att_${emp.id}_${month}_${pad(d)}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      date: `${month}-${pad(d)}`,
      checkIn: '-',
      checkOut: '-',
      workHours: 0,
      status: 'absent'
    });
  }
  for (const d of spec.paidLeave || []) {
    db.saveAttendance({
      id: `att_${emp.id}_${month}_${pad(d)}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      date: `${month}-${pad(d)}`,
      checkIn: '-',
      checkOut: '-',
      workHours: 0,
      status: 'leave',
      leaveType: 'اعتيادية',
      leaveDays: 1
    });
  }
  for (const d of spec.unpaidLeave || []) {
    db.saveAttendance({
      id: `att_${emp.id}_${month}_${pad(d)}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      date: `${month}-${pad(d)}`,
      checkIn: '-',
      checkOut: '-',
      workHours: 0,
      status: 'leave',
      leaveType: 'unpaid',
      leaveDays: 1
    });
  }
}

test('3.09.1 — Accrual vs Disbursement isolation (2 employees, 2 months) + flush/resetAndHydrate', async () => {
  const { db, supabaseStorage } = await createIsolatedHarness();
  const { empA, empB } = seedBaseFixtures(db, 20000);

  // Employee B in 2026-10 (31 days, 300/day): 10 present days => 3000.00 EGP (must stay untouched)
  seedAttendanceDays(db, empB, '2026-10', { present: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
  const empBSlipBefore = db.calculateEmployeeMonthlySalary(empB.id, '2026-10');
  assert.equal(empBSlipBefore.totalMonthDays, 31);
  assert.equal(empBSlipBefore.dailyRate, 300);
  assert.equal(empBSlipBefore.earnedBaseSalary, 3000);
  assert.equal(empBSlipBefore.totalSalary, 3000);
  assert.equal(empBSlipBefore.isPaid, false);

  const unrelatedBefore = snapshotUnrelatedAccounts(db);
  const safeTxCountBefore = db.getSafeTransactions().length;

  // Employee A in 2026-11 (30 days, 200/day):
  // 20 present + 1 late + 2 paid leave = 23 eligible days => 4600.00
  // 1 absent + 1 unpaid leave (excluded from eligibleDays)
  // + 500.00 incentive - 300.00 deduction => expected net = 4800.00
  seedAttendanceDays(db, empA, '2026-11', {
    present: Array.from({ length: 20 }, (_, i) => i + 1),
    late: [21],
    absent: [22],
    paidLeave: [23, 24],
    unpaidLeave: [25]
  });
  db.addEmployeeIncentive(empA.id, 500, 'incentive', 'حافز اختبار 3.09', '2026-11', OWNER, 'amount', undefined, '2026-11-26', '10:00');
  db.applyEmployeeDeductionOrBonus(empA.id, 'deduction', 300, 'خصم إداري اختبار 3.09', '2026-11', 'amount', undefined, '2026-11-27', '11:00');

  // --- Phase 1: Accrual (MUST NOT affect vault) ---
  const accrualSlip = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  assert.equal(accrualSlip.totalMonthDays, 30);
  assert.equal(accrualSlip.dailyRate, 200);
  assert.equal(accrualSlip.presentDays, 21);
  assert.equal(accrualSlip.absentDays, 1);
  assert.equal(accrualSlip.paidLeaveDays, 2);
  assert.equal(accrualSlip.unpaidLeaveDays, 1);
  assert.equal(accrualSlip.eligibleDays, 23);
  assert.equal(accrualSlip.earnedBaseSalary, 4600);
  assert.equal(accrualSlip.bonuses, 500);
  assert.equal(accrualSlip.deductions, 300);
  assert.equal(accrualSlip.breakdown?.advancesDeducted, 0);
  assert.equal(accrualSlip.totalSalary, 4800);
  assert.equal(accrualSlip.isPaid, false);
  assert.equal(accrualSlip.status, 'ready');

  assert.equal(money(db.getMainVaultSummary().balanceEGP), 20000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore);

  // Flush & Rehydrate after accrual
  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  const accrualAfterHydrate = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  assert.equal(accrualAfterHydrate.totalSalary, 4800);
  assert.equal(accrualAfterHydrate.isPaid, false);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 20000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore);

  // --- Phase 2: Actual Disbursement ---
  const disbursed = db.disburseEmployeeSalary(accrualAfterHydrate, OWNER);
  assert.equal(disbursed.success, true);
  assert.ok(disbursed.txId);
  assert.equal(disbursed.slip.isPaid, true);
  assert.equal(disbursed.slip.status, 'paid');
  assert.equal(disbursed.slip.vaultTxId, disbursed.txId);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 15200);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 1);

  const salaryTx = db.getSafeTransactions().find((t: any) => t.id === disbursed.txId);
  assert.ok(salaryTx);
  assert.equal(salaryTx.type, 'cash_out');
  assert.equal(salaryTx.category, 'salary');
  assert.equal(money(salaryTx.amount), 4800);
  assert.equal(salaryTx.referenceId, accrualAfterHydrate.id);

  // Employee B & unrelated accounts must be unchanged by 0.00
  const empBAfter = db.calculateEmployeeMonthlySalary(empB.id, '2026-10');
  assert.deepEqual(empBAfter, empBSlipBefore);
  assert.deepEqual(snapshotUnrelatedAccounts(db), unrelatedBefore);

  // Flush & Rehydrate after disbursement
  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(money(db.getMainVaultSummary().balanceEGP), 15200);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 1);
  const persistedSlip = db.getSalaries().find((s: any) => s.employeeId === empA.id && s.month === '2026-11');
  assert.ok(persistedSlip);
  assert.equal(persistedSlip.isPaid, true);
  assert.equal(persistedSlip.totalSalary, 4800);
  assert.equal(persistedSlip.vaultTxId, disbursed.txId);

  // Immutable paid slip returned on recalculation
  const recalcPaid = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  assert.equal(recalcPaid.isPaid, true);
  assert.equal(recalcPaid.totalSalary, 4800);
  assert.equal(recalcPaid.vaultTxId, disbursed.txId);

  // Employee B & unrelated accounts still unchanged after hydrate
  assert.deepEqual(db.calculateEmployeeMonthlySalary(empB.id, '2026-10'), empBSlipBefore);
  assert.deepEqual(snapshotUnrelatedAccounts(db), unrelatedBefore);
});

test('3.09.2 — Advance (pending vs disbursed), partial/full repayment, and no double deduction', async () => {
  const { db, supabaseStorage } = await createIsolatedHarness();
  const { empA, empB } = seedBaseFixtures(db, 20000);

  seedAttendanceDays(db, empB, '2026-10', { present: [1, 2, 3, 4, 5] });
  const empBSnapshotBefore = structuredClone(db.getEmployeeById(empB.id));
  const empBSlipBefore = db.calculateEmployeeMonthlySalary(empB.id, '2026-10');
  const unrelatedBefore = snapshotUnrelatedAccounts(db);
  const safeTxCountBefore = db.getSafeTransactions().length;

  // Pending advance (must NOT touch vault)
  const pendingAdv = db.addEmployeeAdvance(empA.id, 400, 'سلفة معلقة', false, OWNER, '2026-11-01', '09:00');
  assert.equal(pendingAdv.status, 'pending');
  assert.equal(pendingAdv.repaidAmount, 0);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 20000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore);

  await sleep(5); // avoid Date.now() ID collision between advances

  // Disbursed advance (MUST deduct 1000.00 from vault once)
  const disbursedAdv = db.addEmployeeAdvance(empA.id, 1000, 'سلفة منصرفة', true, OWNER, '2026-11-02', '10:00');
  assert.equal(disbursedAdv.status, 'disbursed');
  assert.equal(disbursedAdv.repaidAmount, 0);
  assert.ok(disbursedAdv.vaultTxId);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 19000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 1);

  // Employee A works 20 days in 2026-11 => earnedBaseSalary = 4000.00
  seedAttendanceDays(db, empA, '2026-11', { present: Array.from({ length: 20 }, (_, i) => i + 1) });
  const slipWithActiveAdvance = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  // Actual code rule in db.ts:6092-6139 does NOT auto-deduct advances inside calculateEmployeeMonthlySalary
  assert.equal(slipWithActiveAdvance.breakdown?.advancesDeducted, 0);
  assert.equal(slipWithActiveAdvance.totalSalary, 4000);

  // Partial repayment (350.00) => remaining 650.00, status still 'disbursed', no safe tx added
  const afterPart = db.addEmployeeAdvanceRepayment(empA.id, disbursedAdv.id, 350, '2026-11-15', 'سداد جزئي', OWNER, '12:00');
  assert.equal(afterPart.repaidAmount, 350);
  assert.equal(afterPart.status, 'disbursed');
  assert.equal(afterPart.repayments?.length, 1);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 19000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 1);

  // Final repayment (650.00) => remaining 0.00, status 'repaid'
  const afterFull = db.addEmployeeAdvanceRepayment(empA.id, disbursedAdv.id, 650, '2026-11-28', 'سداد نهائي', OWNER, '14:00');
  assert.equal(afterFull.repaidAmount, 1000);
  assert.equal(afterFull.status, 'repaid');
  assert.equal(afterFull.repayments?.length, 2);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 19000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 1);

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  const empAAfterHydrate = db.getEmployeeById(empA.id);
  const reloadedAdv = empAAfterHydrate.advances.find((a: any) => a.id === disbursedAdv.id);
  assert.equal(reloadedAdv.status, 'repaid');
  assert.equal(reloadedAdv.repaidAmount, 1000);
  assert.equal(reloadedAdv.repayments.length, 2);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 19000);

  // Disburse salary 4000.00 => vault = 20000 - 1000 (advance) - 4000 (salary) = 15000.00
  const slip = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  const res = db.disburseEmployeeSalary(slip, OWNER);
  assert.equal(res.success, true);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 15000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore + 2);

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  const finalEmpA = db.getEmployeeById(empA.id);
  const finalAdv = finalEmpA.advances.find((a: any) => a.id === disbursedAdv.id);
  assert.equal(finalAdv.repaidAmount, 1000);
  assert.equal(finalAdv.status, 'repaid');
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 15000);
  assert.deepEqual(db.getEmployeeById(empB.id), empBSnapshotBefore);
  assert.deepEqual(db.calculateEmployeeMonthlySalary(empB.id, '2026-10'), empBSlipBefore);
  assert.deepEqual(snapshotUnrelatedAccounts(db), unrelatedBefore);
});

test('3.09.3 — Double disbursement prevention via disburseEmployeeSalary', async () => {
  const { db, supabaseStorage } = await createIsolatedHarness();
  const { empA, empB } = seedBaseFixtures(db, 20000);
  seedAttendanceDays(db, empA, '2026-11', { present: Array.from({ length: 15 }, (_, i) => i + 1) });
  seedAttendanceDays(db, empB, '2026-10', { present: [1, 2, 3] });

  const empBBefore = db.calculateEmployeeMonthlySalary(empB.id, '2026-10');
  const unrelatedBefore = snapshotUnrelatedAccounts(db);

  const slip = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  assert.equal(slip.totalSalary, 3000);

  const first = db.disburseEmployeeSalary(slip, OWNER);
  assert.equal(first.success, true);
  const txCountAfterFirst = db.getSafeTransactions().length;
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 17000);

  // Attempt 2: same slip object
  const second = db.disburseEmployeeSalary(slip, OWNER);
  assert.equal(second.success, false);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 17000);
  assert.equal(db.getSafeTransactions().length, txCountAfterFirst);

  // Attempt 3: fresh slip object with different id but same employeeId + month
  const third = db.disburseEmployeeSalary({ ...slip, id: 'slip_duplicate_attempt' }, OWNER);
  assert.equal(third.success, false);
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 17000);
  assert.equal(db.getSafeTransactions().length, txCountAfterFirst);

  await supabaseStorage.flush();
  await supabaseStorage.resetAndHydrate();

  assert.equal(money(db.getMainVaultSummary().balanceEGP), 17000);
  assert.equal(db.getSafeTransactions().length, txCountAfterFirst);
  assert.deepEqual(db.calculateEmployeeMonthlySalary(empB.id, '2026-10'), empBBefore);
  assert.deepEqual(snapshotUnrelatedAccounts(db), unrelatedBefore);
});

test('3.09.4 — Rejection cases: missing employee and missing advance leave state untouched', async () => {
  const { db } = await createIsolatedHarness();
  const { empA } = seedBaseFixtures(db, 20000);
  const safeTxCountBefore = db.getSafeTransactions().length;
  const unrelatedBefore = snapshotUnrelatedAccounts(db);

  assert.throws(() => {
    db.addEmployeeAdvance('emp_nonexistent', 500, 'سلفة خاطئة', true, OWNER);
  }, /Employee not found/);

  assert.throws(() => {
    db.addEmployeeAdvanceRepayment('emp_nonexistent', 'adv_none', 100, '2026-11-10', 'سداد خاطئ', OWNER);
  }, /Employee not found/);

  assert.throws(() => {
    db.addEmployeeAdvanceRepayment(empA.id, 'adv_nonexistent', 100, '2026-11-10', 'سداد خاطئ', OWNER);
  }, /Advance not found/);

  assert.throws(() => {
    db.calculateEmployeeMonthlySalary('emp_nonexistent', '2026-11');
  }, /not found/);

  assert.equal(money(db.getMainVaultSummary().balanceEGP), 20000);
  assert.equal(db.getSafeTransactions().length, safeTxCountBefore);
  assert.deepEqual(snapshotUnrelatedAccounts(db), unrelatedBefore);
});

test('3.09.5 — [DEFECT CHECK] payDealerSalarySlip must prevent duplicate disbursement from dealer safe', async () => {
  const { db } = await createIsolatedHarness();

  db.saveDealerEmployee({
    id: 'd_emp_309_a',
    employeeCode: 'D-EMP-309',
    fullName: 'موظف تجار اختبار 3.09',
    phone: '01199309001',
    department: 'قسم التجار',
    jobTitle: 'محاسب تجار',
    baseSalary: 5000,
    hireDate: '2026-01-01',
    status: 'active',
    createdAt: '2026-01-01T08:00:00.000Z'
  }, OWNER);

  const slip = {
    id: 'd_slip_309_2026_11',
    employeeId: 'd_emp_309_a',
    employeeName: 'موظف تجار اختبار 3.09',
    department: 'قسم التجار',
    month: '2026-11',
    baseSalary: 5000,
    bonuses: 0,
    deductions: 0,
    totalSalary: 2500,
    isPaid: false
  };
  db.saveDealerSalarySlip(slip);

  const dealerVaultBefore = money(db.getDealerMainVaultSummary().balanceEGP);
  const dealerTxCountBefore = db.getDealerSafeTransactions().length;

  db.payDealerSalarySlip(slip.id, 'نقدية من خزنة التجار', OWNER.fullName);
  db.payDealerSalarySlip(slip.id, 'نقدية من خزنة التجار', OWNER.fullName);

  const dealerVaultAfter = money(db.getDealerMainVaultSummary().balanceEGP);
  const dealerTxCountAfter = db.getDealerSafeTransactions().length;

  assert.equal(
    dealerTxCountAfter - dealerTxCountBefore,
    1,
    `Expected exactly 1 dealer_safe_transaction, got ${dealerTxCountAfter - dealerTxCountBefore}`
  );
  assert.equal(
    money(dealerVaultBefore - dealerVaultAfter),
    2500,
    `Expected dealer vault deduction 2500.00, got ${money(dealerVaultBefore - dealerVaultAfter)}`
  );
});

test('3.09.6 — [DEFECT CHECK] paySalarySlip must not double-credit linked customer balance', async () => {
  const { db } = await createIsolatedHarness();
  seedBaseFixtures(db, 20000);

  db.saveCustomer({
    id: 'cust_309_linked',
    code: 'C-309',
    name: 'أحمد علي الاختباري',
    phone: '01099309001',
    balance: 100,
    cashbackBalance: 0,
    referralBalance: 0,
    totalSpent: 0,
    totalOrders: 0,
    loyaltyTier: 'normal',
    purchasingPower: 'normal',
    status: 'active',
    createdAt: '2026-01-01T08:00:00.000Z'
  });

  const slip = {
    id: 'slip_309_linked_2026_11',
    employeeId: 'emp_309_a',
    employeeName: 'أحمد علي الاختباري',
    department: 'قسم الزبائن',
    month: '2026-11',
    baseSalary: 6000,
    bonuses: 0,
    deductions: 0,
    totalSalary: 1200,
    isPaid: false
  };
  db.saveSalary(slip);

  db.paySalarySlip(slip.id, 'نقدية من الخزنة', OWNER.fullName);
  db.paySalarySlip(slip.id, 'نقدية من الخزنة', OWNER.fullName);

  const cust = db.getCustomerById('cust_309_linked');
  const custTxs = db.getCustomerTransactions('cust_309_linked').filter((t: any) => t.referenceId === slip.id);

  assert.equal(custTxs.length, 1, `Expected 1 customer transaction for ${slip.id}, got ${custTxs.length}`);
  assert.equal(money(cust.balance), 1300, `Expected customer balance 1300.00, got ${money(cust.balance)}`);
});

test('3.09.7a — [DEFECT CHECK] disburseEmployeeSalary must reject disbursement exceeding vault balance', async () => {
  const { db } = await createIsolatedHarness();
  const { empA } = seedBaseFixtures(db, 500);

  const slipOver = {
    id: 'slip_309_over_vault',
    employeeId: empA.id,
    employeeName: empA.fullName,
    department: empA.department,
    month: '2026-11',
    baseSalary: 6000,
    bonuses: 0,
    deductions: 0,
    totalSalary: 2000,
    isPaid: false
  };

  const overRes = db.disburseEmployeeSalary(slipOver, OWNER);
  assert.equal(overRes.success, false, 'Disbursing 2000.00 from a 500.00 vault must be rejected');
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 500, 'Vault must not go negative');
});

test('3.09.7b — [DEFECT CHECK] addEmployeeAdvance must reject zero or negative amount', async () => {
  const { db } = await createIsolatedHarness();
  const { empA } = seedBaseFixtures(db, 500);

  assert.throws(
    () => db.addEmployeeAdvance(empA.id, 0, 'سلفة صفرية', true, OWNER),
    'Zero advance amount must be rejected'
  );
  assert.throws(
    () => db.addEmployeeAdvance(empA.id, -100, 'سلفة سالبة', true, OWNER),
    'Negative advance amount must be rejected'
  );
  assert.equal(money(db.getMainVaultSummary().balanceEGP), 500);
});

test('3.09.8 — [DEFECT CHECK] Multi-day paid leave recorded via recordAttendanceLeave must not double-count days', async () => {
  const { db } = await createIsolatedHarness();
  const { empA } = seedBaseFixtures(db, 20000);

  db.recordAttendanceLeave(empA.id, '2026-11-10', '2026-11-11', 2, 'سنوية', 'إجازة اختبار', OWNER, '09:00');
  const slip = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');

  assert.equal(slip.paidLeaveDays, 2, `Expected 2 paid leave days, got ${slip.paidLeaveDays}`);
  assert.equal(slip.earnedBaseSalary, 400, `Expected earnedBaseSalary 400.00 (2 * 200), got ${slip.earnedBaseSalary}`);
});

test('3.09.9 — [DEFECT CHECK] ReportEngine single-employee payroll must match calculateEmployeeMonthlySalary on advance deduction', async () => {
  const { db, ReportEngine } = await createIsolatedHarness();
  const { empA } = seedBaseFixtures(db, 20000);

  db.addEmployeeAdvance(empA.id, 1000, 'سلفة اختبار تطابق التقرير', true, OWNER, '2026-11-02', '10:00');
  seedAttendanceDays(db, empA, '2026-11', { present: Array.from({ length: 30 }, (_, i) => i + 1) });
  const empAReloaded = db.getEmployeeById(empA.id);

  const calcSlip = db.calculateEmployeeMonthlySalary(empA.id, '2026-11');
  const doc = ReportEngine.generateReportDocument(
    'payroll',
    {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      reportType: 'detailed',
      showProfits: true,
      showCosts: true,
      showExpenses: true,
      showLogo: true,
      showUserData: true,
      showPageNumbers: true,
      showManagerSignature: true,
      paperSize: 'A4',
      orientation: 'portrait',
      filterEmployeeId: empA.id
    },
    { employee: empAReloaded, month: '2026-11', isSingleEmployee: true },
    OWNER.fullName
  );

  const advanceKpi = doc.kpis.find((k: any) => k.label.includes('قسط السلفة'));
  const netKpi = doc.kpis.find((k: any) => k.label.includes('صافي الراتب'));
  assert.equal(
    advanceKpi?.value,
    `-${(calcSlip.breakdown?.advancesDeducted || 0).toLocaleString()} ج.م`,
    `ReportEngine advance deduction (${advanceKpi?.value}) disagrees with calculateEmployeeMonthlySalary (${calcSlip.breakdown?.advancesDeducted || 0})`
  );
  assert.equal(
    netKpi?.value,
    `${calcSlip.totalSalary.toLocaleString()} ج.م`,
    `ReportEngine net salary (${netKpi?.value}) disagrees with calculateEmployeeMonthlySalary (${calcSlip.totalSalary})`
  );
});
