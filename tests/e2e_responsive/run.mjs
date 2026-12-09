// Main CLI entrypoint for mini-erp real-browser responsive E2E suite.
// Usage:
//   node tests/e2e_responsive/run.mjs
//   node tests/e2e_responsive/run.mjs --tier=1
//   node tests/e2e_responsive/run.mjs --url=https://erp.169.58.221.218.sslip.io
import { launchBrave } from './cdp.mjs';
import { startPreviewServer } from './server.mjs';
import { installSupabaseAndApiMock } from './mock_supabase.mjs';
import { runTier1Features, runUnauthenticatedAuthFlowTests } from './suites/tier1_features.mjs';
import { runTier2Boundaries } from './suites/tier2_boundaries.mjs';
import { runTier3Interactions } from './suites/tier3_interactions.mjs';
import { runTier4Workflows } from './suites/tier4_workflows.mjs';
import { ensureAuthenticatedAdmin } from './helpers.mjs';

function parseArgs(argv) {
  const args = { url: null, tier: null, verbose: false };
  for (const a of argv) {
    if (a.startsWith('--url=')) args.url = a.slice('--url='.length).trim();
    else if (a.startsWith('--tier=')) args.tier = Number(a.slice('--tier='.length).trim());
    else if (a === '--verbose' || a === '-v') args.verbose = true;
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let preview = null;
  let browser = null;
  let mock = null;

  const cleanupAll = async () => {
    try {
      mock?.dispose?.();
    } catch {}
    try {
      await browser?.close?.();
    } catch {}
    try {
      await preview?.stop?.();
    } catch {}
    mock = null;
    browser = null;
    preview = null;
  };

  const onSignal = async (sig) => {
    console.error(`\nReceived ${sig}, cleaning up child processes...`);
    await cleanupAll();
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const startedAt = Date.now();
  const allResults = [];

  try {
    const targetUrl = opts.url || (preview = await startPreviewServer()).baseUrl;
    console.log(`🚀 E2E Responsive Suite Target: ${targetUrl} (${opts.url ? 'LIVE SAFE MODE' : 'LOCAL DIST + CDP MOCK'})`);

    browser = await launchBrave();
    const { page } = browser;

    if (opts.url) {
      // Live URL mode: safe unauthenticated SplashScreen + 4-step UserSelection + responsive bounds check
      // Never sends mutations or fake credentials to live Supabase.
      const liveResults = await runUnauthenticatedAuthFlowTests(page, targetUrl, {
        allowAdminSubmit: false
      });
      allResults.push(...liveResults);
    } else {
      mock = await installSupabaseAndApiMock(page);
      const runAll = !opts.tier;

      if (runAll || opts.tier === 1) {
        console.log('\n--- Running Tier 1: Feature Coverage ---');
        allResults.push(...(await runTier1Features(page, mock, targetUrl)));
      } else {
        await ensureAuthenticatedAdmin(page, mock, targetUrl);
      }

      if (runAll || opts.tier === 2) {
        console.log('\n--- Running Tier 2: Boundary & Corner Cases ---');
        allResults.push(...(await runTier2Boundaries(page)));
      }

      if (runAll || opts.tier === 3) {
        console.log('\n--- Running Tier 3: Cross-Feature Interactions ---');
        allResults.push(...(await runTier3Interactions(page, mock, targetUrl)));
      }

      if (runAll || opts.tier === 4) {
        console.log('\n--- Running Tier 4: Real-World Mobile Operator Workflows ---');
        allResults.push(...(await runTier4Workflows(page, mock, targetUrl)));
      }
    }
  } finally {
    await cleanupAll();
  }

  const passedCount = allResults.filter((r) => r.passed).length;
  const failedResults = allResults.filter((r) => !r.passed);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log('\n============================================================');
  console.log(`E2E RESPONSIVE SUMMARY (${elapsedSec}s)`);
  console.log('============================================================');
  for (const r of allResults) {
    const icon = r.passed ? 'PASS' : 'FAIL';
    console.log(`[${icon}] ${r.name}`);
    if (!r.passed || opts.verbose) {
      console.log(`       ${r.details}`);
    }
  }
  console.log('------------------------------------------------------------');
  console.log(`Total: ${allResults.length} | Passed: ${passedCount} | Failed: ${failedResults.length}`);
  console.log('============================================================');

  process.exit(failedResults.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal E2E runner error:', err);
  process.exit(1);
});
