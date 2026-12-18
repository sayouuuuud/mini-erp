import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { contributionTransactions, isActualWalletMovement } from '../src/services/systemWalletProjection.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const name = 'mini-erp-historical-' + randomUUID();
const image = 'docker.io/library/postgres:15-alpine';
const bootstrap = read('../supabase/bootstrap/001_schema.sql');
const fixture = read('./historical-corrections-fixture.sql');
const script = read('../tools/historical-corrections/wd082955-jkr-2026-9370.sql');
const wdRef = 'hist:withdrawal:customers:WD082955:reclass-v1';
const profitRef = 'hist:ticket:customers:JKR-2026-9370:profit-v1';
const podman = (...args) => execFileSync('podman', ['--remote=false', ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
});
const psqlArgs = (db, apply = false) => ['--remote=false','exec','-i',name,
  'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-v','historical_apply='+apply,'-U','postgres','-d',db];

function psql(db, input, apply = false) {
  return execFileSync('podman', psqlArgs(db, apply), { input, encoding:'utf8',
    stdio:['pipe','pipe','pipe'] }).trim();
}

function asyncApply(db) {
  return new Promise((resolve, reject) => {
    const child = spawn('podman', psqlArgs(db, true), { stdio:['pipe','ignore','pipe'] });
    let error = '';
    child.stderr.on('data', d => { error += d; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(error) : reject(new Error(error)));
    child.stdin.end(script);
  });
}

function cloneFixture(db) {
  psql('postgres', `CREATE DATABASE ${db} TEMPLATE audit_fixture;`);
}

function readState(db) {
  const state = psql(db, `SELECT jsonb_build_object(
    'cash', (SELECT sum(CASE data->>'type' WHEN 'cash_in' THEN 1 ELSE -1 END * (data->>'amount')::numeric) FROM safe_transactions),
    'expenses', (SELECT coalesce(sum((data->>'amount')::numeric),0) FROM safe_transactions WHERE data->>'category'='expense'),
    'safe', (SELECT jsonb_object_agg(id,data) FROM safe_transactions),
    'wallets', (SELECT jsonb_object_agg(id,data) FROM store_wallets),
    'postings', (SELECT jsonb_object_agg(id,data) FROM store_wallet_transactions),
    'ticket', (SELECT data FROM tickets WHERE id='tkt_1797481661665'),
    'others', (SELECT jsonb_object_agg(id,data) FROM tickets WHERE id<>'tkt_1797481661665'),
    'profile', (SELECT jsonb_object_agg(id,data) FROM customers),
    'wd', (SELECT data FROM balance_withdrawals WHERE id='WD082955'),
    'kv', (SELECT jsonb_object_agg(key,value) FROM system_kv),
    'shift', (SELECT jsonb_agg(to_jsonb(shift_settlements) ORDER BY id) FROM shift_settlements),
    'audit', (SELECT coalesce(jsonb_object_agg(id,to_jsonb(audit_logs)),'{}'::jsonb) FROM audit_logs)
  );`);
  return JSON.parse(state);
}

const totalCash = s => Math.round((s.cash + Object.values(s.wallets).reduce((a, w) => a+w.balance, 0))*100);
let running = false;
try {
  podman('run','--pull=never','--rm','--detach','--network=none','--name',name,
    '--tmpfs','/var/lib/postgresql/data','--env','POSTGRES_HOST_AUTH_METHOD=trust',
    '--env','POSTGRES_DB=audit_fixture',image,'postgres','-c','listen_addresses=');
  running = true;
  let ready = false;
  for (let attempt=0; attempt<60; attempt++) {
    try {
      const pid = podman('exec',name,'head','-n','1','/var/lib/postgresql/data/postmaster.pid').trim();
      ready = pid === '1' && psql('audit_fixture','SELECT 1;') === '1';
      if (ready) break;
    } catch {}
    await wait(500);
  }
  assert.ok(ready,'Isolated PostgreSQL did not start');
  psql('audit_fixture',bootstrap+fixture);

  cloneFixture('verified');
  const before = readState('verified');
  psql('verified',script);
  assert.deepEqual(readState('verified'),before);
  console.log('PASS default preview rolls back every change');

  psql('verified',script,true);
  const applied = readState('verified');
  assert.equal(applied.cash,3662.25);
  assert.equal(applied.wallets.treasury_cashback.balance,23.58);
  assert.equal(totalCash(applied),390701);
  assert.equal(totalCash(applied),totalCash(before));
  assert.equal(applied.expenses,0);
  const originalSafe = 'st_1797481082958_st64';
  assert.equal(applied.safe[originalSafe].category,'treasury_transfer');
  assert.equal(applied.safe[originalSafe].amount,before.safe[originalSafe].amount);
  assert.equal(applied.safe[originalSafe].createdAt,before.safe[originalSafe].createdAt);
  assert.equal(applied.safe[wdRef+':main'].amount,15.17);
  assert.equal(applied.postings[wdRef+':treasury'].amount,15.17);
  assert.equal(applied.wd.items[0].treasuryTransactionId,wdRef+':treasury');
  assert.equal(applied.wd.items[0].sourceTreasuryId,'treasury_cashback');
  assert.equal(applied.profile.cust_1797470643498.cashbackBalance,0);
  assert.deepEqual(applied.kv,before.kv);
  assert.deepEqual(applied.profile['fixture-customer'],before.profile['fixture-customer']);
  assert.deepEqual(applied.profile.cust_1797469411107,before.profile.cust_1797469411107);
  assert.deepEqual(applied.shift,before.shift);
  assert.deepEqual(applied.others,before.others);
  for (const [id,w] of Object.entries(before.wallets)) {
    if (id !== 'treasury_cashback') assert.deepEqual(applied.wallets[id],w);
  }
  assert.equal(applied.ticket.netProfit,2.53);
  assert.equal(applied.ticket.totalProfitMargin,2.53);
  assert.equal(applied.ticket.pricingSnapshot.netMarginPercent,4.8);
  assert.equal(applied.ticket.pricingSnapshot.netCompanyProfitEGP,2.53);
  assert.equal(applied.ticket.pricingSnapshot.netProfitEGP,2.53);
  assert.equal(applied.ticket.pricingSnapshot.appliedDiscountEGP,0);
  assert.equal(applied.ticket.pricingSnapshot.distributionSummary.referralLiability,0);
  for (const field of ['receivedAmount','requiredAmount','cashbackUsed','cashbackEarned','totalCostAmount','fixedCostAmount','referralCommissionEarned']) {
    assert.equal(applied.ticket[field],before.ticket[field],field);
  }
  assert.equal(applied.ticket.pricingSnapshot.netCollectedFromCustomerEGP,47.18);
  assert.deepEqual(Object.keys(applied.audit).sort(),[profitRef,wdRef].sort());
  assert.equal(applied.audit[wdRef].data.before.safeCategory,'expense');
  assert.equal(applied.audit[profitRef].data.before.pricingSnapshot.netProfitEGP,-3.82);
  assert.equal(Object.keys(applied.postings).length,Object.keys(before.postings).length+1);
  const wallet = { id:'w_profits', name:'Profits', systemType:'profits', currency:'EGP' };
  const contribution = contributionTransactions(wallet,[applied.ticket,...Object.values(applied.others)]);
  const actual = Object.values(applied.postings).filter(t=>t.walletId===wallet.id && !t.auditOnly && isActualWalletMovement(t));
  assert.equal(contribution.filter(t=>t.sourceTicketId===applied.ticket.id).length,1);
  assert.equal(actual.length,1);
  assert.equal(Math.round((contribution.reduce((s,t)=>s+t.amount,0)-actual[0].amount)*100),253);
  console.log('PASS cash, entitlement, snapshot, projection and closed-shift invariants');

  psql('verified',script,true);
  assert.deepEqual(readState('verified'),applied);
  console.log('PASS committed rerun makes no changes');

  cloneFixture('concurrent');
  const messages = await Promise.all([asyncApply('concurrent'),asyncApply('concurrent')]);
  assert.equal(messages.filter(m=>m.includes('Already applied')).length,1);
  const concurrent = readState('concurrent');
  assert.equal(totalCash(concurrent),390701);
  assert.equal(Object.keys(concurrent.audit).length,2);
  assert.equal(Object.keys(concurrent.safe).length,4);
  console.log('PASS simultaneous runs apply exactly once');

  const rejected = [
    ['drift',"UPDATE store_wallets SET data=jsonb_set(data,'{balance}','39') WHERE id='treasury_cashback';",/WD082955 differs/],
    ['settled',"UPDATE shift_settlements SET data=jsonb_set(data,'{ticketIds}','[\"tkt_1797481661665\"]');",/JKR-2026-9370 differs/],
    ['partial',`INSERT INTO audit_logs(id,data) VALUES ('${wdRef}','{}');`,/markers or postings are incomplete/],
    ['no_snapshot',"UPDATE tickets SET data=data-'pricingSnapshot' WHERE id='tkt_1797481661665';",/JKR-2026-9370 differs/],
    ['late_error',`ALTER TABLE audit_logs ADD CHECK (id <> '${profitRef}');`,/check constraint/],
  ];
  for (const [db,setup,error] of rejected) {
    cloneFixture(db);
    psql(db,setup);
    const unchanged = readState(db);
    assert.throws(()=>psql(db,script,true), err=>error.test(err.stderr || err.message));
    assert.deepEqual(readState(db),unchanged);
    console.log('PASS rejected and rolled back '+db);
  }
} finally {
  if (running) podman('stop','--ignore',name);
}
