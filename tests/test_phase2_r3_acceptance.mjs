// Phase 2 R3 acceptance (isolated). Data is synthetic/in-memory.
// Run: node --import tsx --test tests/test_phase2_r3_acceptance.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const req = createRequire(resolve('package.json'));
const load = (file) => import(pathToFileURL(resolve(file)).href);
const { runIndependentFinancialAudit: audit } = await load('src/services/financial/financialAuditEngine.ts');
const { toCairoDateKey } = await load('src/utils/cairoTime.ts');

const day = '2026-12-18';
const next = '2026-12-19';
const at = (d, h) => `${d}T${h}:00:00Z`;
const options = (d) => ({ periodStart: d, periodEnd: d, now: new Date(at(next, 17)) });
const count = (date, value) => ({ date, closedAt: at(date, 15), closingSource: 'counted_physical', countedCashEGP: value });
const wallet = { id: 'op', type: 'operating', currency: 'EGP', balance: 20 };
const snapshot = {
  vaultInitialBalance: 0,
  safeTransactions: [{ id: 'in', type: 'cash_in', amount: 1000, currency: 'EGP', createdAt: at(day, 10) }],
  wallets: [wallet],
  storeWalletTransactions: [{ id: 'dep', walletId: 'op', amount: 20, type: 'deposit', createdAt: at(day, 11) }],
  dailyClosures: [count(day, 900), count(next, 900)],
  settlements: [{ id: 's', status: 'closed', closedAt: at(day, 14), auditSnapshot: { capturedAt: at(day, 14), mainBalanceAfter: 1000, walletsAfter: [wallet] } }]
};

test('R3-1 Carry physical closing to next opening without repeating a shortage', () => {
  const a = audit(snapshot, options(day)).currencyReconciliations[0];
  const b = audit(snapshot, options(next)).currencyReconciliations[0];
  assert.equal(a.difference, -100);
  assert.equal(b.approvedNetFlow, 0);
  assert.equal(b.openingBalance, a.actualClosing);
  assert.equal(b.difference, 0);
});

test('R3-2 A future USD count must not change yesterday’s status', () => {
  const s = { vaultInitialBalance: 0, dailyClosures: [count(day, 0)] };
  const before = audit(s, options(day));
  const after = audit({ ...s, dailyClosures: [...s.dailyClosures, { ...count(next, 0), countedCashUSD: 10 }] }, options(day));
  assert.equal(before.status, 'matched');
  assert.equal(after.status, before.status);
  assert.deepEqual(after.currencyReconciliations.map((r) => r.currency), ['EGP']);
});

test('R3-3 A future settlement difference must not enter a closed day', () => {
  const s = { vaultInitialBalance: 0, dailyClosures: [count(day, 0)], settlements: [{ id: 'later', status: 'closed', closedAt: at(next, 12), difference: 15 }] };
  const report = audit(s, options(day));
  assert.deepEqual(report.findings.filter((x) => x.entityId === 'later').map((x) => x.code), []);
});

const build = req('esbuild').buildSync({
  stdin: {
    contents: req('node:fs').readFileSync('src/services/reporting/reportEngine.ts', 'utf8')
      .replace("import { db } from '../../database/db';", 'const db = fixtureDb;'),
    loader: 'ts',
    resolveDir: resolve('src/services/reporting')
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent'
});

const ticket = { id: 'A', ticketNumber: 'A', status: 'completed', createdAt: '2026-12-17T22:30:00Z', receivedAmount: 0, requiredAmount: 100, totalProductsAmount: 100, totalCostAmount: 70, netProfit: -70, shortageAmount: 100 };
const mod = { exports: {} };
new Function('module', 'require', 'fixtureDb', build.outputFiles[0].text)(mod, req, { getTickets: () => [ticket], getExpenses: () => [], getCustomers: () => [] });
const report = (key, config = {}) => mod.exports.ReportEngine.generateReportDocument(key, config);

test('R3-4 Printed invoice must preserve zero paid', () => {
  const paid = report('ticket_invoice').kpis.find((k) => k.label.includes('المبلغ المستلم'));
  assert.equal(Number.parseFloat(paid.value), 0);
});

test('R3-5 Shift report preserves explicit zero collection and loss', () => {
  const kpis = report('shift_settlement').kpis;
  assert.equal(Number.parseFloat(kpis[0].value), 0);
  assert.equal(Number.parseFloat(kpis[2].value), -70);
});

test('R3-6 Shift report includes transactions after Cairo midnight', () => {
  assert.equal(toCairoDateKey(ticket.createdAt), day);
  const r = report('shift_settlement', { startDate: day, endDate: day });
  assert.match(r.subtitle, /1$/);
});

test('R3-7 Shift statement keeps 2.53 profit on mixed payment', () => {
  Object.assign(ticket, { requiredAmount: 47.18, receivedAmount: 47.18, totalProductsAmount: 53, cashbackUsed: 5.82, shortageAmount: 0, totalCostAmount: 43.9425, fixedCostAmount: 6, cashbackEarned: 0.53, netProfit: 2.53 });
  const kpis = report('shift_settlement').kpis;
  assert.equal(kpis[0].value, '47.18 ج.م');
  assert.match(kpis[2].value, /^\+?2\.53 ج\.م$/);
});
