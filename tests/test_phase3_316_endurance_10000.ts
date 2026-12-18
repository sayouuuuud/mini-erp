// Phase 3 — Task 3.16: 10,000-Step Seeded Endurance & Final Acceptance Test
// Single continuous unbroken run of 10,000 isolated operations verified step-by-step
// against IndependentAccountingOracle (exact integer qirsh + micro-unit fractional costs)
// with flush() + resetAndHydrate() verified at shift close boundaries.
//
// Run from mini-erp root:
//   TZ=Africa/Cairo node --import tsx --test tests/test_phase3_316_endurance_10000.ts

import test from 'node:test';
import assert from 'node:assert/strict';
import { runEnduranceSimulation } from './helpers/phase3_oracle';

const ENDURANCE_SEED = 316202612;
const ENDURANCE_STEPS = 10_000;

test('3.16 — اختبار تحمّل 10,000 عملية متصلة ببذرة مستقلة مع مطابقة المرجع وإعادة القراءة عند حدود الورديات', async () => {
  const startedAt = Date.now();

  const res = await runEnduranceSimulation({
    seed: ENDURANCE_SEED,
    steps: ENDURANCE_STEPS,
    rehydrateOnShiftClose: true,
    rehydrateEveryNShifts: 10,
    onProgress: (step, total, elapsedMs) => {
      console.log(`PHASE3_316_PROGRESS: ${step}/${total} (${(elapsedMs / 1000).toFixed(1)}s)`);
    },
  });

  const durationMs = Date.now() - startedAt;

  console.log(
    'PHASE3_316_10000_SUMMARY:',
    JSON.stringify({
      seed: res.seed,
      stepsExecuted: res.stepsExecuted,
      skipped: res.skipped,
      expectedRejections: res.expectedRejections,
      rehydrationsVerified: res.rehydrationsVerified,
      opsByType: res.opsByType,
      traceDigest: res.traceDigest,
      durationMs,
    })
  );

  assert.equal(res.stepsExecuted, ENDURANCE_STEPS, 'Must execute all 10,000 steps in one unbroken run');
  assert.equal(res.skipped, 0, 'skipped MUST be 0');
  assert.ok(res.expectedRejections > 0, 'expectedRejections must be > 0');
  assert.ok(res.rehydrationsVerified > 0, 'Must verify resetAndHydrate at shift boundaries');

  // Every single one of the 8 operation types must be represented (> 0)
  for (const [op, count] of Object.entries(res.opsByType)) {
    assert.ok(count > 0, `Operation type "${op}" must be represented (> 0), got ${count}`);
  }

  // Exact conservation of step count
  const totalCounted =
    Object.values(res.opsByType).reduce((sum, n) => sum + n, 0) +
    res.expectedRejections +
    res.skipped;
  assert.equal(totalCounted, ENDURANCE_STEPS, 'opsByType + expectedRejections + skipped must equal 10,000');

  // Non-participating bystander customer strictly untouched across all 10,000 steps
  assert.deepEqual(res.finalSnapshot.customers['cust_ctrl'], {
    cashbackQ: 7777,
    referralQ: 8888,
    trustQ: 9999,
  });
});
