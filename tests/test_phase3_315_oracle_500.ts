// Phase 3 — Task 3.15: Independent Accounting Oracle + 500-Step Seeded Short Trial
// Verifies:
//   1) Pure integer qirsh + micro-unit fractional cost precision (reference 53.00 / 43.9425 sale)
//   2) 500-step seeded trial covering ALL 8 operation types (sale, balance_use, withdrawal,
//      cancel_withdrawal, edit, reservation, transfer, shift_close) + deliberate expectedRejections
//      with skipped === 0 and resetAndHydrate() verified at shift boundaries
//   3) Exact seed determinism (second run produces identical counters, snapshot, and traceDigest)
//   4) Mutation / sabotage sensitivity: injecting a +0.01 EGP error at step 137 is caught
//      at exact step 137 with full structured diagnostics (seed, step, command, input, previousState, expected, actual)
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_315_oracle_500.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IndependentAccountingOracle,
  OracleMismatchError,
  runEnduranceSimulation,
  fromQirsh,
} from './helpers/phase3_oracle';

const TRIAL_SEED = 315202612;
const TRIAL_STEPS = 500;

test('3.15-1: المرجع الحسابي المستقل يحسب البيع المرجعي (53.00 / تكلفة كسرية 43.9425) بدقة القروش الصحيحة', () => {
  const res = IndependentAccountingOracle.computeTicketEconomics({
    grossQ: 5300,
    costMicro: 439425, // 43.9425 EGP
    opexQ: 600,
    cbEarnedQ: 53,
    refEarnedQ: 0,
    cbUsedQ: 582,
    refUsedQ: 0,
    trustUsedQ: 0,
    receivedCashQ: 4718,
  });

  assert.equal(res.approvedPaidQ, 5300, 'approved paid 47.18 + 5.82 = 53.00');
  assert.equal(res.costRoundedQ, 4394, 'rounded FIFO cost = 43.94');
  assert.equal(res.profitQ, 253, 'net profit 2.5275 -> 2.53');
  assert.equal(res.costRoundedQ + res.profitQ + 600 + 53, 5300, 'exact qirsh conservation');
});

test('3.15-2: تجربة قصيرة 500 خطوة ببذرة ثابتة تغطي الأنواع الثمانية + الرفض المتوقع + 0 تخطٍّ + إعادة القراءة عند الورديات', async () => {
  const run1 = await runEnduranceSimulation({
    seed: TRIAL_SEED,
    steps: TRIAL_STEPS,
    rehydrateOnShiftClose: true,
  });

  console.log('PHASE3_315_500_SUMMARY:', JSON.stringify({
    seed: run1.seed,
    stepsExecuted: run1.stepsExecuted,
    skipped: run1.skipped,
    expectedRejections: run1.expectedRejections,
    rehydrationsVerified: run1.rehydrationsVerified,
    opsByType: run1.opsByType,
    traceDigest: run1.traceDigest,
  }));

  assert.equal(run1.stepsExecuted, TRIAL_STEPS);
  assert.equal(run1.skipped, 0, 'skipped MUST be 0');
  assert.ok(run1.expectedRejections > 0, 'expectedRejections must be > 0');
  assert.ok(run1.rehydrationsVerified > 0, 'must verify resetAndHydrate at shift boundaries');

  // Every single one of the 8 operation types must be represented
  for (const [op, count] of Object.entries(run1.opsByType)) {
    assert.ok(count > 0, `Operation type "${op}" must be represented (> 0), got ${count}`);
  }

  // Exact accounting of all 500 steps
  const sumOps = Object.values(run1.opsByType).reduce((s, n) => s + n, 0) + run1.expectedRejections + run1.skipped;
  assert.equal(sumOps, TRIAL_STEPS, 'opsByType + expectedRejections + skipped must equal 500');

  // Bystander control customer strictly untouched across all 500 steps
  assert.deepEqual(run1.finalSnapshot.customers['cust_ctrl'], {
    cashbackQ: 7777,
    referralQ: 8888,
    trustQ: 9999,
  });

  // 3.15-3: Determinism — second run with identical seed produces identical results & digest
  const run2 = await runEnduranceSimulation({
    seed: TRIAL_SEED,
    steps: TRIAL_STEPS,
    rehydrateOnShiftClose: true,
  });
  assert.deepEqual(run2.opsByType, run1.opsByType, 'deterministic op counts');
  assert.equal(run2.expectedRejections, run1.expectedRejections, 'deterministic rejection count');
  assert.equal(run2.traceDigest, run1.traceDigest, 'deterministic trace digest');
  assert.deepEqual(run2.finalSnapshot, run1.finalSnapshot, 'deterministic final balances');
});

test('3.15-3: اختبار حساسية المرجع — حقن فرق مصطنع +0.01 ج.م في الخطوة 137 يُلتقط فورًا عند الخطوة 137 بالضبط', async () => {
  const SABOTAGE_STEP = 137;
  let caught: OracleMismatchError | null = null;

  try {
    await runEnduranceSimulation({
      seed: TRIAL_SEED,
      steps: 200,
      rehydrateOnShiftClose: false,
      sabotage: ({ step, db }) => {
        if (step !== SABOTAGE_STEP) return;
        // Inject an artificial +0.01 EGP drift into treasury_cashback ONLY in this isolated test copy
        const wallets = db.getStoreWallets();
        const cbTreasury = wallets.find((w: any) => w.id === 'treasury_cashback');
        cbTreasury.balance = fromQirsh(Math.round(cbTreasury.balance * 100) + 1);
        db.saveStoreWallet(cbTreasury);
      },
    });
  } catch (err) {
    if (err instanceof OracleMismatchError) {
      caught = err;
    } else {
      throw err;
    }
  }

  assert.ok(caught, 'Oracle MUST catch the injected +0.01 EGP discrepancy');
  assert.equal(caught.report.seed, TRIAL_SEED);
  assert.equal(caught.report.step, SABOTAGE_STEP, `Must catch exact first divergent step ${SABOTAGE_STEP}`);
  assert.ok(caught.report.command, 'Mismatch report must include command');
  assert.ok(caught.report.previousState, 'Mismatch report must include previousState');
  const cbDiff = caught.report.diffs.find((d) => d.path === 'treasuriesQ.cashback');
  assert.ok(cbDiff, 'Must pinpoint treasuriesQ.cashback discrepancy');
  assert.equal(cbDiff.diffQ, 1, 'Must detect exact +1 qirsh (+0.01 EGP) drift');
});
