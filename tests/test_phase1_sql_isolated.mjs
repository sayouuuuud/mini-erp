import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';

const WORK_DIR = path.resolve(process.cwd());
const MIGRATIONS_DIR = path.join(WORK_DIR, 'supabase/migrations');
// Requires local Podman. The test cluster is private to this container.
const CONTAINER = `erp-phase1-${crypto.randomUUID()}`;
const PODMAN = ['--remote=false'];
const PSQL = [...PODMAN, 'exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'erp_test',
  '-v', 'ON_ERROR_STOP=1', '-X', '-qAt'];

function queryCluster(input) {
  return execFileSync('podman', PSQL, { input, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

function psql(sql, { role = 'postgres', authUid = '', sessionId = '' } = {}) {
  const preamble = [
    role === 'authenticated' ? 'SET LOCAL ROLE authenticated;' : '',
    authUid ? `SELECT set_config('erp.test_auth_uid', '${authUid}', true);` : '',
    sessionId ? `SELECT set_config('erp.test_session_id', '${sessionId}', true);` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const fullSql = `BEGIN;\n${preamble}\n${sql}\nCOMMIT;`;
  return queryCluster(fullSql);
}

function psqlAsync(sql, { role = 'authenticated', authUid, sessionId }) {
  return new Promise((resolve, reject) => {
    const fullSql = `BEGIN;\nSET LOCAL ROLE ${role};\nSELECT set_config('erp.test_auth_uid', '${authUid}', true);\nSELECT set_config('erp.test_session_id', '${sessionId}', true);\n${sql}\nCOMMIT;`;
    const child = spawn('podman', PSQL);
    child.on('error', reject);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.write(fullSql);
    child.stdin.end();
  });
}

function expectSqlReject(fn, pattern, label) {
  let failed = false;
  try {
    fn();
  } catch (err) {
    failed = true;
    const msg = `${err?.stderr || ''}\n${err?.message || ''}`;
    if (pattern) {
      assert.match(msg, pattern, `${label}: expected error matching ${pattern}, got: ${msg}`);
    }
  }
  assert.equal(failed, true, `${label}: expected SQL rejection but commit succeeded`);
}

function readTableList() {
  const src = fs.readFileSync(path.join(WORK_DIR, 'src/database/supabaseStorage.ts'), 'utf8');
  const block = src.match(/export const KEY_TO_TABLE_MAP[\s\S]*?\};/)?.[0] || '';
  const names = new Set();
  for (const m of block.matchAll(/:\s*'([a-z0-9_]+)'/g)) {
    names.add(m[1]);
  }
  return Array.from(names);
}

let passed = 0;
function pass(msg) {
  passed += 1;
  console.log(`PASS [SQL-${passed}]: ${msg}`);
}

let started = false;
try {
  execFileSync('podman', [...PODMAN, 'run', '--rm', '--detach', '--network=none',
    '--name', CONTAINER, '--tmpfs', '/var/lib/postgresql/data',
    '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', '--env', 'POSTGRES_DB=erp_test',
    'docker.io/library/postgres:15-alpine', 'postgres', '-c', 'listen_addresses='], { stdio: 'ignore' });
  started = true;
  // Wait for the final server, after the image's bootstrap server has exited.
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      ready = queryCluster('SELECT 1;').trim() === '1';
      if (ready) {
        execFileSync('podman', [...PODMAN, 'exec', CONTAINER, 'test', '-s', '/var/lib/postgresql/data/postmaster.pid'], { stdio: 'ignore' });
        const pid = execFileSync('podman', [...PODMAN, 'exec', CONTAINER, 'head', '-n', '1', '/var/lib/postgresql/data/postmaster.pid'], { encoding: 'utf8' });
        if (pid.trim() === '1') break;
        ready = false;
      }
    } catch {
      ready = false;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert(ready, 'Disposable PostgreSQL did not start');

  // 2. Bootstrap auth/extensions/public tables cleanly
  const tables = readTableList();
  const bootstrapSql = `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions;
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
    CREATE PUBLICATION supabase_realtime;
    CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN END; $$;

    CREATE TABLE auth.users (
      instance_id uuid, id uuid PRIMARY KEY, aud text, role text, email text,
      encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb,
      raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
      confirmation_token text, recovery_token text, email_change_token_new text, email_change text
    );
    CREATE TABLE auth.identities (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, provider_id text,
      identity_data jsonb, provider text, created_at timestamptz, updated_at timestamptz
    );
    CREATE TABLE auth.sessions (
      id uuid PRIMARY KEY, user_id uuid NOT NULL
    );
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('erp.test_auth_uid', true), '')::uuid;
    $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT jsonb_build_object('session_id', nullif(current_setting('erp.test_session_id', true), ''));
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO anon, authenticated, service_role;

    CREATE TABLE public.system_kv (
      key text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ${tables
      .map(
        (t) =>
          `CREATE TABLE public.${t} (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());`
      )
      .join('\n    ')}

    INSERT INTO public.users (id, data) VALUES
      ('usr_admin', '{"id":"usr_admin","username":"qa_admin","password":"qa_password_123","role":"admin","fullName":"QA Admin","isActive":true,"permissions":["view","add","edit","delete","manage_finance"]}'::jsonb),
      ('usr_cashier', '{"id":"usr_cashier","username":"qa_cashier","password":"qa_password_123","role":"user","fullName":"QA Cashier","isActive":true,"permissions":["view","add","edit"]}'::jsonb);
  `;
  psql(bootstrapSql);

  // 3. Apply ALL migrations cleanly (20261117010000 creates erp_replay_action before 20261117001949 patches it)
  const rawMigrations = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const migrationFiles = [];
  for (const f of rawMigrations) {
    if (f === '20261117001949_ticket_history_restore_field_merge.sql') continue;
    migrationFiles.push(f);
    if (f === '20261117010000_shift_history_selective_actions.sql' && rawMigrations.includes('20261117001949_ticket_history_restore_field_merge.sql')) {
      migrationFiles.push('20261117001949_ticket_history_restore_field_merge.sql');
    }
  }
  assert(migrationFiles.includes('20261217180000_balance_withdrawal_treasury_validation.sql'));

  for (const file of migrationFiles) {
    const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    queryCluster(sqlText);
  }
  pass(`Applied all ${migrationFiles.length} migrations cleanly in isolated Postgres 15`);

  // Fetch provisioned auth_uids & create sessions for admin and cashier
  const adminUid = psql("SELECT auth_id::text FROM erp_private.members WHERE user_id='usr_admin';").trim();
  const cashierUid = psql("SELECT auth_id::text FROM erp_private.members WHERE user_id='usr_cashier';").trim();
  const adminSess = crypto.randomUUID();
  const adminSess2 = crypto.randomUUID();
  const cashierSess = crypto.randomUUID();
  psql(`
    INSERT INTO auth.sessions(id, user_id) VALUES
      ('${adminSess}', '${adminUid}'),
      ('${adminSess2}', '${adminUid}'),
      ('${cashierSess}', '${cashierUid}');
  `);

  const adminCtx = { role: 'authenticated', authUid: adminUid, sessionId: adminSess };
  const admin2Ctx = { role: 'authenticated', authUid: adminUid, sessionId: adminSess2 };
  const cashierCtx = { role: 'authenticated', authUid: cashierUid, sessionId: cashierSess };

  const commitSql = (changesObj, opId = crypto.randomUUID()) =>
    `SELECT public.erp_commit_changes('${opId}'::uuid, $p$${JSON.stringify(changesObj)}$p$::jsonb);`;

  // Seed fixtures directly via admin commit_changes: treasury_cashback = 38.75, cust_a = 15.17, cashback KV = [u1:15.17]
  const trCb = { id: 'treasury_cashback', name: 'خزنة الكاش باك', type: 'treasury', treasuryKind: 'cashback', currency: 'EGP', balance: 38.75 };
  const trRf = { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', treasuryKind: 'referrals', currency: 'EGP', balance: 50 };
  const trTr = { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', treasuryKind: 'trust', currency: 'EGP', balance: 50 };
  const trPr = { id: 'treasury_profits', name: 'خزنة الأرباح', type: 'treasury', treasuryKind: 'profits', currency: 'EGP', balance: 100 };
  const trOp = { id: 'treasury_operating_expenses', name: 'خزنة التشغيل', type: 'treasury', treasuryKind: 'operating_expenses', currency: 'EGP', balance: 20 };
  const opExpected = { id: 'op_expected', name: 'Expected Wallet', type: 'operating', currency: 'EGP', balance: 0, numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 0 }] };
  const opUnrelated = { id: 'op_unrelated', name: 'Unrelated Wallet', type: 'operating', currency: 'EGP', balance: 10, numbers: [{ id: 'ln_u', phoneNumber: '0102', currentBalance: 10 }] };
  const custA = { id: 'cust_a', code: 'C-A', name: 'Customer A', phone: '+201000000011', cashbackBalance: 15.17, referralWalletBalance: 0, accountBalance: 0, balance: 0, status: 'active', isFrozen: false };
  const custB = { id: 'cust_b', code: 'C-B', name: 'Customer B', phone: '+201000000012', cashbackBalance: 23.58, referralWalletBalance: 0, accountBalance: 0, balance: 0, status: 'active', isFrozen: false };
  const kvU1 = [
    { id: 'u1', customerId: 'cust_a', walletType: 'cashback', type: 'earned', amount: 15.17, operationName: 'earned', balanceAfter: 15.17, createdAt: '2026-12-17T01:00:00Z' },
    { id: 'u2', customerId: 'cust_b', walletType: 'cashback', type: 'earned', amount: 23.58, operationName: 'earned', balanceAfter: 23.58, createdAt: '2026-12-17T01:00:00Z' },
  ];

  // Note: bootstrap treasury wallets directly in SQL just as release_backup/initial data would,
  // because creating a treasury row via commit_changes requires a recognized operation.
  psql(`
    INSERT INTO public.store_wallets (id, data) VALUES
      ('treasury_cashback', $j$${JSON.stringify(trCb)}$j$::jsonb),
      ('treasury_referrals', $j$${JSON.stringify(trRf)}$j$::jsonb),
      ('treasury_trust', $j$${JSON.stringify(trTr)}$j$::jsonb),
      ('treasury_profits', $j$${JSON.stringify(trPr)}$j$::jsonb),
      ('treasury_operating_expenses', $j$${JSON.stringify(trOp)}$j$::jsonb),
      ('op_expected', $j$${JSON.stringify(opExpected)}$j$::jsonb),
      ('op_unrelated', $j$${JSON.stringify(opUnrelated)}$j$::jsonb);
    INSERT INTO public.customers (id, data) VALUES
      ('cust_a', $j$${JSON.stringify(custA)}$j$::jsonb),
      ('cust_b', $j$${JSON.stringify(custB)}$j$::jsonb);
    INSERT INTO public.system_kv (key, value) VALUES
      ('nzm_jkr_cashback', $j$${JSON.stringify(kvU1)}$j$::jsonb),
      ('nzm_jkr_cust_tx', '[]'::jsonb);
  `);

  const snapshotAllWithdrawalTables = () => psql(`
    SELECT jsonb_build_object(
      'customers', coalesce((SELECT jsonb_agg(t ORDER BY id) FROM public.customers t), '[]'::jsonb),
      'store_wallets', coalesce((SELECT jsonb_agg(t ORDER BY id) FROM public.store_wallets t), '[]'::jsonb),
      'store_wallet_transactions', coalesce((SELECT jsonb_agg(t ORDER BY id) FROM public.store_wallet_transactions t), '[]'::jsonb),
      'balance_withdrawals', coalesce((SELECT jsonb_agg(t ORDER BY id) FROM public.balance_withdrawals t), '[]'::jsonb),
      'safe_transactions', coalesce((SELECT jsonb_agg(t ORDER BY id) FROM public.safe_transactions t), '[]'::jsonb),
      'system_kv', coalesce((SELECT jsonb_agg(t ORDER BY key) FROM public.system_kv t), '[]'::jsonb)
    )::text;
  `).trim();

  // Test 1: Missing customer ledger entry -> REJECTED
  const wdMissingLedger = {
    id: 'WD-SQL-1', partyType: 'customer', partyId: 'cust_a', partyPhone: '+201000000011',
    totalAmount: 15.17, status: 'completed',
    items: [{ id: 'i1', walletType: 'cashback', amount: 15.17, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'wtx_cust_1' }],
  };
  const trCbAfter15 = { ...trCb, balance: 23.58 };
  const custAAfter0 = { ...custA, cashbackBalance: 0 };
  const wtxTrOut = { id: 'wtx_tr_1', walletId: 'treasury_cashback', type: 'withdrawal', amount: 15.17, referenceNumber: 'WD-SQL-1:out:treasury_cashback:i1' };

  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: false, before: null, after: wdMissingLedger },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_1', exists: false, before: null, after: wtxTrOut },
    ]), adminCtx);
  }, /erp_withdrawal_customer_ledger_missing/, 'Withdrawal missing customer ledger');
  pass('Withdrawal without customer ledger entry rejected by SQL RPC');

  // Test 2: Cashier role cannot commit withdrawal -> REJECTED
  const kvWithRedeem = [
    { id: 'wtx_cust_1', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 15.17, orderNumber: 'WD-SQL-1', balanceAfter: 0 },
    ...kvU1,
  ];
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: false, before: null, after: wdMissingLedger },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: kvWithRedeem },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_1', exists: false, before: null, after: wtxTrOut },
    ]), cashierCtx);
  }, /42501|erp_/, 'Cashier withdrawal rejected');
  pass('Non-admin (cashier) withdrawal blocked by SQL RPC');

  // Test 3: Withdrawal touching safe_transactions cash_out -> REJECTED
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: false, before: null, after: wdMissingLedger },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: kvWithRedeem },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_1', exists: false, before: null, after: wtxTrOut },
      { table: 'safe_transactions', id: 'st_bad', exists: false, before: null, after: { id: 'st_bad', type: 'cash_out', amount: 15.17, currency: 'EGP', category: 'expense', referenceId: 'WD-SQL-1' } },
    ]), adminCtx);
  }, /erp_withdrawal_must_not_debit_main_vault|erp_distribution_cash_not_conserved/, 'Main vault debit on withdrawal');
  pass('Withdrawal touching safe_transactions cash_out rejected by SQL RPC');

  // Test 3b: Withdrawal exceeding customer ledger entitlement -> REJECTED
  const wdOverCust = {
    id: 'WD-SQL-OVER', partyType: 'customer', partyId: 'cust_a', partyPhone: '+201000000011',
    totalAmount: 20, status: 'completed',
    items: [{ id: 'i_ov', walletType: 'cashback', amount: 20, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'wtx_cust_ov' }],
  };
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-OVER', exists: false, before: null, after: wdOverCust },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: { ...custA, cashbackBalance: 0 } },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: [{ id: 'wtx_cust_ov', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 20, orderNumber: 'WD-SQL-OVER' }, ...kvU1] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: { ...trCb, balance: 18.75 } },
      { table: 'store_wallet_transactions', id: 'wtx_tr_ov', exists: false, before: null, after: { id: 'wtx_tr_ov', walletId: 'treasury_cashback', type: 'withdrawal', amount: 20, referenceNumber: 'WD-SQL-OVER:out:treasury_cashback:i_ov' } },
    ]), adminCtx);
  }, /erp_withdrawal_customer_insufficient_balance/, 'Withdrawal exceeding customer ledger entitlement');
  pass('Withdrawal exceeding customer ledger entitlement rejected by SQL RPC');

  // R4 Identity SQL guards (missing/empty partyId, mismatched partyPhone, invalid partyType) -> REJECTED with zero DB mutation
  const snapPreIdGuards = snapshotAllWithdrawalTables();
  // Exact R4 SQL-6 repro: partyId='missing-client' with cust_a's phone & full change set
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-MISS', exists: false, before: null, after: { ...wdMissingLedger, id: 'WD-SQL-MISS', partyId: 'missing-client', items: [{ id: 'i_ms', walletType: 'cashback', amount: 15.17, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'wtx_cust_1' }] } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: [{ id: 'wtx_cust_1', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 15.17, orderNumber: 'WD-SQL-MISS', balanceAfter: 0 }, ...kvU1] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_ms', exists: false, before: null, after: { id: 'wtx_tr_ms', walletId: 'treasury_cashback', type: 'withdrawal', amount: 15.17, referenceNumber: 'WD-SQL-MISS:out:treasury_cashback:i_ms' } },
    ]), adminCtx);
  }, /erp_withdrawal_customer_ineligible/, 'Missing client partyId with valid phone rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapPreIdGuards);

  // Empty partyId with valid phone
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-EMPTY', exists: false, before: null, after: { ...wdMissingLedger, id: 'WD-SQL-EMPTY', partyId: '' } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: [{ id: 'wtx_cust_1', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 15.17, orderNumber: 'WD-SQL-EMPTY', balanceAfter: 0 }, ...kvU1] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_emp', exists: false, before: null, after: { id: 'wtx_tr_emp', walletId: 'treasury_cashback', type: 'withdrawal', amount: 15.17, referenceNumber: 'WD-SQL-EMPTY:out:treasury_cashback:i1' } },
    ]), adminCtx);
  }, /erp_withdrawal_customer_ineligible/, 'Empty partyId rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapPreIdGuards);

  // Mismatched partyId (cust_a) and partyPhone (cust_b's phone)
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-PHMIS', exists: false, before: null, after: { ...wdMissingLedger, id: 'WD-SQL-PHMIS', partyId: 'cust_a', partyPhone: '+201000000012' } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: [{ id: 'wtx_cust_1', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 15.17, orderNumber: 'WD-SQL-PHMIS', balanceAfter: 0 }, ...kvU1] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_pm', exists: false, before: null, after: { id: 'wtx_tr_pm', walletId: 'treasury_cashback', type: 'withdrawal', amount: 15.17, referenceNumber: 'WD-SQL-PHMIS:out:treasury_cashback:i1' } },
    ]), adminCtx);
  }, /erp_withdrawal_identity_mismatch/, 'Mismatched partyId and partyPhone rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapPreIdGuards);

  // Invalid partyType ('dealer') submitted to customer balance_withdrawals
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-DLR', exists: false, before: null, after: { ...wdMissingLedger, id: 'WD-SQL-DLR', partyType: 'dealer' } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: [{ id: 'wtx_cust_1', customerId: 'cust_a', walletType: 'cashback', type: 'redeemed', amount: 15.17, orderNumber: 'WD-SQL-DLR', balanceAfter: 0 }, ...kvU1] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
      { table: 'store_wallet_transactions', id: 'wtx_tr_dlr', exists: false, before: null, after: { id: 'wtx_tr_dlr', walletId: 'treasury_cashback', type: 'withdrawal', amount: 15.17, referenceNumber: 'WD-SQL-DLR:out:treasury_cashback:i1' } },
    ]), adminCtx);
  }, /erp_withdrawal_party_type_invalid/, 'Dealer partyType on balance_withdrawals rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapPreIdGuards);

  // Test 4 (SQL-6): Valid withdrawal -> COMMITS (verifying control cust_b, other treasuries, wallets, safe_transactions untouched)
  psql(commitSql([
    { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: false, before: null, after: wdMissingLedger },
    { table: 'customers', id: 'cust_a', exists: true, before: custA, after: custAAfter0 },
    { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvU1, after: kvWithRedeem },
    { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: trCbAfter15 },
    { table: 'store_wallet_transactions', id: 'wtx_tr_1', exists: false, before: null, after: wtxTrOut },
  ]), adminCtx);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_cashback';").trim()), 23.58);
  assert.equal(Number(psql("SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id='cust_a';").trim()), 0);
  assert.equal(Number(psql("SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id='cust_b';").trim()), 23.58);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_referrals';").trim()), 50);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_trust';").trim()), 50);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_profits';").trim()), 100);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_operating_expenses';").trim()), 20);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='op_expected';").trim()), 0);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='op_unrelated';").trim()), 10);
  assert.equal(Number(psql("SELECT count(*) FROM public.safe_transactions;").trim()), 0);
  pass('Valid withdrawal commits atomically (treasury_cashback 38.75 -> 23.58, cust_a -> 0, controls & other treasuries untouched, R4 identity guards verified)');

  // Test 5 (SQL-7): Tampered reversal -> REJECTED; Valid cancellation AFTER cust_a phone change (and new cust_c taking old phone) -> COMMITS cleanly to cust_a
  const kvWithRev = [
    { id: 'wtx_cust_rev', customerId: 'cust_a', walletType: 'cashback', type: 'credit', amount: 15.17, orderNumber: 'WD-SQL-1:rev', balanceAfter: 15.17 },
    ...kvWithRedeem,
  ];
  const wdCancelled = { ...wdMissingLedger, status: 'cancelled', cancellationReason: 'test' };
  const wdTampered = { ...wdCancelled, totalAmount: 20 };
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: true, before: wdMissingLedger, after: wdTampered },
    ]), adminCtx);
  }, /erp_withdrawal_reversal_item_mismatch|erp_distribution_cash_not_conserved/, 'Tampered cancellation rejected');

  const custAChangedPhone = { ...custA, phone: '+201099998888' };
  const custAChanged0 = { ...custAAfter0, phone: '+201099998888' };
  const custCReuseOldPhone = { id: 'cust_c', code: 'C-C', name: 'Customer C', phone: '+201000000011', cashbackBalance: 5, referralWalletBalance: 0, accountBalance: 0, balance: 0, status: 'active', isFrozen: false };
  psql(`
    UPDATE public.customers SET data = $j$${JSON.stringify(custAChanged0)}$j$::jsonb WHERE id = 'cust_a';
    INSERT INTO public.customers (id, data) VALUES ('cust_c', $j$${JSON.stringify(custCReuseOldPhone)}$j$::jsonb);
  `);

  psql(commitSql([
    { table: 'balance_withdrawals', id: 'WD-SQL-1', exists: true, before: wdMissingLedger, after: wdCancelled },
    { table: 'customers', id: 'cust_a', exists: true, before: custAChanged0, after: custAChangedPhone },
    { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvWithRedeem, after: kvWithRev },
    { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCbAfter15, after: trCb },
    { table: 'store_wallet_transactions', id: 'wtx_tr_rev', exists: false, before: null, after: { id: 'wtx_tr_rev', walletId: 'treasury_cashback', type: 'deposit', amount: 15.17, referenceNumber: 'WD-SQL-1:rev:treasury_cashback:i1' } },
  ]), adminCtx);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_cashback';").trim()), 38.75);
  assert.equal(Number(psql("SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id='cust_a';").trim()), 15.17);
  assert.equal(Number(psql("SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id='cust_b';").trim()), 23.58);
  assert.equal(Number(psql("SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id='cust_c';").trim()), 5);

  // Restore cust_a phone & delete temporary cust_c, then test ambiguous historical withdrawal cancellations in SQL
  psql(`
    UPDATE public.customers SET data = $j$${JSON.stringify(custA)}$j$::jsonb WHERE id = 'cust_a';
    DELETE FROM public.customers WHERE id = 'cust_c';
  `);
  const wdHistMiss = { id: 'WD-HIST-MISS', partyType: 'customer', partyId: 'missing-hist-id', partyPhone: '+201000000012', totalAmount: 10, status: 'completed', items: [{ id: 'ihm', walletType: 'cashback', amount: 10, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'u_hm' }] };
  const wdHistLed = { id: 'WD-HIST-LED', partyType: 'customer', partyId: 'cust_a', partyPhone: '+201000000011', totalAmount: 5, status: 'completed', items: [{ id: 'ihl', walletType: 'cashback', amount: 5, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'u_hl_bad' }] };
  const wdHistDlr = { id: 'WD-HIST-DLR', partyType: 'dealer', partyId: 'cust_a', partyPhone: '+201000000011', totalAmount: 5, status: 'completed', items: [{ id: 'ihd', walletType: 'cashback', amount: 5, sourceTreasuryId: 'treasury_cashback', customerTransactionId: 'u_hd' }] };
  const kvWithHistBad = [{ id: 'u_hl_bad', customerId: 'cust_b', walletType: 'cashback', type: 'redeemed', amount: 5, orderNumber: 'WD-HIST-LED', balanceAfter: 18.58 }, ...kvWithRev];
  psql(`
    INSERT INTO public.balance_withdrawals (id, data) VALUES
      ('WD-HIST-MISS', $j$${JSON.stringify(wdHistMiss)}$j$::jsonb),
      ('WD-HIST-LED', $j$${JSON.stringify(wdHistLed)}$j$::jsonb),
      ('WD-HIST-DLR', $j$${JSON.stringify(wdHistDlr)}$j$::jsonb);
    UPDATE public.system_kv SET value = $j$${JSON.stringify(kvWithHistBad)}$j$::jsonb WHERE key = 'nzm_jkr_cashback';
  `);
  const snapHist = snapshotAllWithdrawalTables();
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-HIST-MISS', exists: true, before: wdHistMiss, after: { ...wdHistMiss, status: 'cancelled' } },
      { table: 'customers', id: 'cust_b', exists: true, before: custB, after: { ...custB, cashbackBalance: 33.58 } },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvWithHistBad, after: [{ id: 'wtx_hm_rev', customerId: 'cust_b', walletType: 'cashback', type: 'credit', amount: 10, orderNumber: 'WD-HIST-MISS:rev', balanceAfter: 33.58 }, ...kvWithHistBad] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: { ...trCb, balance: 48.75 } },
      { table: 'store_wallet_transactions', id: 'wtx_hm_tr', exists: false, before: null, after: { id: 'wtx_hm_tr', walletId: 'treasury_cashback', type: 'deposit', amount: 10, referenceNumber: 'WD-HIST-MISS:rev:treasury_cashback:ihm' } },
    ]), adminCtx);
  }, /erp_ambiguous_withdrawal_reversal/, 'Ambiguous historical cancellation (missing partyId) rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapHist);

  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-HIST-LED', exists: true, before: wdHistLed, after: { ...wdHistLed, status: 'cancelled' } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: { ...custA, cashbackBalance: 20.17 } },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvWithHistBad, after: [{ id: 'wtx_hl_rev', customerId: 'cust_a', walletType: 'cashback', type: 'credit', amount: 5, orderNumber: 'WD-HIST-LED:rev', balanceAfter: 20.17 }, ...kvWithHistBad] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: { ...trCb, balance: 43.75 } },
      { table: 'store_wallet_transactions', id: 'wtx_hl_tr', exists: false, before: null, after: { id: 'wtx_hl_tr', walletId: 'treasury_cashback', type: 'deposit', amount: 5, referenceNumber: 'WD-HIST-LED:rev:treasury_cashback:ihl' } },
    ]), adminCtx);
  }, /erp_ambiguous_withdrawal_reversal/, 'Ambiguous historical cancellation (ledger customer mismatch) rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapHist);

  expectSqlReject(() => {
    psql(commitSql([
      { table: 'balance_withdrawals', id: 'WD-HIST-DLR', exists: true, before: wdHistDlr, after: { ...wdHistDlr, status: 'cancelled' } },
      { table: 'customers', id: 'cust_a', exists: true, before: custA, after: { ...custA, cashbackBalance: 20.17 } },
      { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvWithHistBad, after: [{ id: 'wtx_hd_rev', customerId: 'cust_a', walletType: 'cashback', type: 'credit', amount: 5, orderNumber: 'WD-HIST-DLR:rev', balanceAfter: 20.17 }, ...kvWithHistBad] },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb, after: { ...trCb, balance: 43.75 } },
      { table: 'store_wallet_transactions', id: 'wtx_hd_tr', exists: false, before: null, after: { id: 'wtx_hd_tr', walletId: 'treasury_cashback', type: 'deposit', amount: 5, referenceNumber: 'WD-HIST-DLR:rev:treasury_cashback:ihd' } },
    ]), adminCtx);
  }, /erp_withdrawal_party_type_invalid/, 'Historical dealer partyType on balance_withdrawals rejected');
  assert.equal(snapshotAllWithdrawalTables(), snapHist);

  psql(`
    DELETE FROM public.balance_withdrawals WHERE id IN ('WD-HIST-MISS', 'WD-HIST-LED', 'WD-HIST-DLR');
    UPDATE public.system_kv SET value = $j$${JSON.stringify(kvWithRev)}$j$::jsonb WHERE key = 'nzm_jkr_cashback';
  `);
  pass('Tampered/ambiguous historical cancellations rejected & valid phone-changed cancellation commits cleanly');

  // Test 6: Review Defect 1 (unlinked wallet in SQL) & valid distribution leaving unrelated untouched
  // Set treasury_cashback = 10 cleanly for settlement & concurrency tests
  psql("UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '10'::jsonb) WHERE id = 'treasury_cashback';");
  const t0 = {
    id: 'tkt_sql_0', ticketNumber: 'JKR-SQL-0', department: 'customers', status: 'completed',
    receivedAmount: 10, requiredAmount: 10, totalProductsAmount: 10, totalCostAmount: 8, netProfit: 2, totalProfitMargin: 2,
    fixedCostAmount: 0, cashbackEarned: 0, referralCommissionEarned: 0,
    cashbackUsed: 0, referralBalanceUsed: 0, accountBalanceUsed: 0, overpaymentAmount: 0,
    paymentWalletId: 'op_expected', paymentWallet: 'Expected Wallet', paymentWalletNumberId: 'ln_1',
    createdAt: '2026-12-17T02:00:00Z',
  };
  psql(commitSql([{ table: 'tickets', id: 'tkt_sql_0', exists: false, before: null, after: t0 }]), adminCtx);

  // Try closing tkt_sql_0 using op_unrelated=10 (balanced cash delta) without receipt on op_expected -> REJECTED by receipt mismatch
  const badDist = {
    id: 'shf_bad', status: 'closed', settlementMode: 'distribution_v2', ticketIds: ['tkt_sql_0'],
    distribution: { goods: 8, profits: 2, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
    distributionSources: { op_unrelated: 10 },
    distributionReference: 'DIST-shf_bad',
    totalTransferredEGP: 10,
  };
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'tickets', id: 'tkt_sql_0', exists: true, before: t0, after: { ...t0, shiftSettlementId: 'shf_bad' } },
      { table: 'shift_settlements', id: 'shf_bad', exists: false, before: null, after: badDist },
      { table: 'store_wallets', id: 'op_unrelated', exists: true, before: opUnrelated, after: { ...opUnrelated, balance: 0, numbers: [{ id: 'ln_u', phoneNumber: '0102', currentBalance: 0 }] } },
      { table: 'store_wallets', id: 'treasury_profits', exists: true, before: trPr, after: { ...trPr, balance: 102 } },
      { table: 'store_wallet_transactions', id: 'b_out_u', exists: false, before: null, after: { id: 'b_out_u', walletId: 'op_unrelated', type: 'withdrawal', amount: 10, referenceNumber: 'DIST-shf_bad:out:op_unrelated' } },
      { table: 'store_wallet_transactions', id: 'b_in_p', exists: false, before: null, after: { id: 'b_in_p', walletId: 'treasury_profits', type: 'deposit', amount: 2, referenceNumber: 'DIST-shf_bad:in:treasury_profits' } },
      { table: 'safe_transactions', id: 'b_goods', exists: false, before: null, after: { id: 'b_goods', type: 'cash_in', amount: 8, currency: 'EGP', category: 'shift_distribution', referenceId: 'DIST-shf_bad' } },
    ]), adminCtx);
  }, /erp_distribution_receipt_mismatch/, 'Unlinked operating wallet rejected by SQL');
  pass('Review Defect 1 (unlinked operating wallet) rejected in SQL RPC');

  // Test 7: Concurrent 2-session credit reservation check under advisory lock
  // Mark tkt_sql_0 closed so it stays out of pending tickets, then create tkt_sql_1 (cashbackUsed: 6, cash: 4) + receipt of 4 on op_expected!
  const custSqlT1 = { ...custA, id: 'cust_sql_t1', code: 'SQLT1', name: 'Customer SQL T1', phone: '+201000000098', cashbackBalance: 0, referralWalletBalance: 0, accountBalance: 0, balance: 0 };
  const kvSqlT1Redeem = { id: 'u_sql_t1_redeem', customerId: 'cust_sql_t1', walletType: 'cashback', type: 'redeemed', ticketId: 'tkt_sql_1', orderNumber: 'JKR-SQL-1', amount: 6, balanceAfter: 0, createdAt: '2026-12-17T01:59:00Z' };
  psql(`
    UPDATE public.tickets SET data = jsonb_set(data, '{shiftSettlementId}', '"shf_pre"'::jsonb) WHERE id='tkt_sql_0';
    UPDATE public.store_wallets SET data = $j$${JSON.stringify({ id: 'op_expected', name: 'Expected Wallet', type: 'operating', currency: 'EGP', balance: 4, numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 4 }] })}$j$::jsonb WHERE id='op_expected';
    INSERT INTO public.customers (id, data) VALUES ('cust_sql_t1', $j$${JSON.stringify(custSqlT1)}$j$::jsonb);
    UPDATE public.system_kv SET value = value || $j$${JSON.stringify([kvSqlT1Redeem])}$j$::jsonb WHERE key = 'nzm_jkr_cashback';
    INSERT INTO public.store_wallet_transactions (id, data) VALUES ('rcpt_1', '{"id":"rcpt_1","walletId":"op_expected","walletNumberId":"ln_1","type":"deposit","sourceType":"ticket","sourceTicketId":"tkt_sql_1","currency":"EGP","sourceTicketNumber":"JKR-SQL-1","referenceNumber":"JKR-SQL-1","amount":4}'::jsonb);
  `);
  const t1 = {
    id: 'tkt_sql_1', ticketNumber: 'JKR-SQL-1', department: 'customers', customerId: 'cust_sql_t1', status: 'completed',
    receivedAmount: 4, requiredAmount: 4, totalProductsAmount: 10, totalCostAmount: 8, netProfit: 2, totalProfitMargin: 2,
    fixedCostAmount: 0, cashbackEarned: 0, referralCommissionEarned: 0,
    cashbackUsed: 6, referralBalanceUsed: 0, accountBalanceUsed: 0, overpaymentAmount: 0,
    paymentWalletId: 'op_expected', paymentWallet: 'Expected Wallet', paymentWalletNumberId: 'ln_1',
    createdAt: '2026-12-17T02:00:00Z',
  };
  psql(commitSql([{ table: 'tickets', id: 'tkt_sql_1', exists: false, before: null, after: t1 }]), adminCtx);
  const opExpected4 = { id: 'op_expected', name: 'Expected Wallet', type: 'operating', currency: 'EGP', balance: 4, numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 4 }] };
  // Currently tkt_sql_1 uses 6 cashback, treasury_cashback = 10 -> remaining = 4.
  // Two concurrent sessions simultaneously create Ticket A (cashbackUsed: 4 -> OK alone, sum=10) and Ticket B (cashbackUsed: 4 -> sum=14 > 10)!
  //Wait: both want 4 against remaining 4 -> EXACTLY 1 commits and 1 MUST be rejected with erp_treasury_reserved_balance_breach!
  const tktRaceA = { id: 'tkt_race_a', ticketNumber: 'JKR-RACE-A', department: 'customers', status: 'new', cashbackUsed: 4, receivedAmount: 6, requiredAmount: 6 };
  const tktRaceB = { id: 'tkt_race_b', ticketNumber: 'JKR-RACE-B', department: 'customers', status: 'new', cashbackUsed: 4, receivedAmount: 6, requiredAmount: 6 };

  const [resA, resB] = await Promise.all([
    psqlAsync(commitSql([{ table: 'tickets', id: 'tkt_race_a', exists: false, before: null, after: tktRaceA }]), adminCtx),
    psqlAsync(commitSql([{ table: 'tickets', id: 'tkt_race_b', exists: false, before: null, after: tktRaceB }]), admin2Ctx),
  ]);
  const raceSuccesses = [resA, resB].filter((r) => r.code === 0);
  const raceRejects = [resA, resB].filter((r) => r.code !== 0);
  assert.equal(raceSuccesses.length, 1, `Expected exactly 1 concurrent reservation to commit, got A=${JSON.stringify(resA)} B=${JSON.stringify(resB)}`);
  assert.equal(raceRejects.length, 1);
  assert.match(raceRejects[0].stderr, /erp_treasury_reserved_balance_breach/);
  pass('Concurrent 2-session ticket credit reservation serialized: 1 committed, 1 rejected (erp_treasury_reserved_balance_breach)');

  // Test 8: Review Defect 2 in distribution_v2 SQL — closing tkt_sql_1 (uses 6) when winner of race still holds 4 (so cashback=10 covers 6+4=10 OK),
  // vs adding another 1-credit ticket (sum=11 > 10) or testing when remaining < other_reserved!
  // Let's seed treasury_cashback = 9 (temporarily via test UPDATE? No, test closing tkt_sql_1 when winner already has 4 reserved and tkt_sql_1 needs 6 against treasury=8!):
  psql("UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '8'::jsonb) WHERE id = 'treasury_cashback';");
  const trCb8 = { ...trCb, balance: 8 };
  const trCb2 = { ...trCb, balance: 2 };
  const trPr102 = { ...trPr, balance: 102 };
  const distDef2 = {
    id: 'shf_def2', status: 'closed', settlementMode: 'distribution_v2', ticketIds: ['tkt_sql_1'],
    distribution: { goods: 8, profits: 2, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
    distributionSources: { op_expected: 4, treasury_cashback: 6 },
    distributionReference: 'DIST-shf_def2',
    totalTransferredEGP: 10,
  };
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'tickets', id: 'tkt_sql_1', exists: true, before: t1, after: { ...t1, shiftSettlementId: 'shf_def2' } },
      { table: 'shift_settlements', id: 'shf_def2', exists: false, before: null, after: distDef2 },
      { table: 'store_wallets', id: 'op_expected', exists: true, before: opExpected4, after: opExpected },
      { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb8, after: trCb2 },
      { table: 'store_wallets', id: 'treasury_profits', exists: true, before: trPr, after: trPr102 },
      { table: 'store_wallet_transactions', id: 'd_out_1', exists: false, before: null, after: { id: 'd_out_1', walletId: 'op_expected', type: 'withdrawal', amount: 4, referenceNumber: 'DIST-shf_def2:out:op_expected' } },
      { table: 'store_wallet_transactions', id: 'd_out_2', exists: false, before: null, after: { id: 'd_out_2', walletId: 'treasury_cashback', type: 'withdrawal', amount: 6, referenceNumber: 'DIST-shf_def2:out:treasury_cashback' } },
      { table: 'store_wallet_transactions', id: 'd_in_p', exists: false, before: null, after: { id: 'd_in_p', walletId: 'treasury_profits', type: 'deposit', amount: 2, referenceNumber: 'DIST-shf_def2:in:treasury_profits' } },
      { table: 'safe_transactions', id: 'd_goods', exists: false, before: null, after: { id: 'd_goods', type: 'cash_in', amount: 8, currency: 'EGP', category: 'shift_distribution', referenceId: 'DIST-shf_def2' } },
    ]), adminCtx);
  }, /erp_treasury_reserved_balance_breach/, 'Review Defect 2 in SQL distribution_v2');
  pass('Review Defect 2 (shift close breaching other-ticket reservation) rejected in SQL RPC');

  // Test 9: Valid distribution_v2 when treasury_cashback = 10 (10 - 6 = 4 >= other_reserved 4) AND op_unrelated=10 stays untouched!
  psql("UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '10'::jsonb) WHERE id = 'treasury_cashback';");
  const trCb10 = { ...trCb, balance: 10 };
  const trCb4 = { ...trCb, balance: 4 };
  const distOk = {
    id: 'shf_ok', status: 'closed', settlementMode: 'distribution_v2', ticketIds: ['tkt_sql_1'],
    distribution: { goods: 8, profits: 2, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
    distributionSources: { op_expected: 4, treasury_cashback: 6 },
    distributionReference: 'DIST-shf_ok',
    totalTransferredEGP: 10,
  };
  psql(commitSql([
    { table: 'tickets', id: 'tkt_sql_1', exists: true, before: t1, after: { ...t1, shiftSettlementId: 'shf_ok' } },
    { table: 'shift_settlements', id: 'shf_ok', exists: false, before: null, after: distOk },
    { table: 'store_wallets', id: 'op_expected', exists: true, before: opExpected4, after: opExpected },
    { table: 'store_wallets', id: 'treasury_cashback', exists: true, before: trCb10, after: trCb4 },
    { table: 'store_wallets', id: 'treasury_profits', exists: true, before: trPr, after: trPr102 },
    { table: 'store_wallet_transactions', id: 'd_out_1', exists: false, before: null, after: { id: 'd_out_1', walletId: 'op_expected', type: 'withdrawal', amount: 4, referenceNumber: 'DIST-shf_ok:out:op_expected' } },
    { table: 'store_wallet_transactions', id: 'd_out_2', exists: false, before: null, after: { id: 'd_out_2', walletId: 'treasury_cashback', type: 'withdrawal', amount: 6, referenceNumber: 'DIST-shf_ok:out:treasury_cashback' } },
    { table: 'store_wallet_transactions', id: 'd_in_p', exists: false, before: null, after: { id: 'd_in_p', walletId: 'treasury_profits', type: 'deposit', amount: 2, referenceNumber: 'DIST-shf_ok:in:treasury_profits' } },
    { table: 'safe_transactions', id: 'd_goods', exists: false, before: null, after: { id: 'd_goods', type: 'cash_in', amount: 8, currency: 'EGP', category: 'shift_distribution', referenceId: 'DIST-shf_ok' } },
  ]), adminCtx);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='op_unrelated';").trim()), 10);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='treasury_cashback';").trim()), 4);
  pass('Valid distribution_v2 commits while preserving unrelated operating wallet (10) & other reservation (4)');

  // Match receipts by immutable IDs and validate each opening line balance.
  const twoLines = { ...opExpected4, balance: 20, numbers: [
    { id: 'ln_1', phoneNumber: '0101', currentBalance: 10 },
    { id: 'ln_2', phoneNumber: '0102', currentBalance: 10 },
  ] };
  const ticketA = { ...t1, id: 'r2_a', ticketNumber: 'REPEATED', cashbackUsed: 0,
    receivedAmount: 10, requiredAmount: 10 };
  const ticketB = { ...ticketA, id: 'r2_b', paymentWalletNumberId: 'ln_2' };
  const receiptA = { id: 'r2_ra', walletId: twoLines.id, orderNumber: 'REPEATED', walletNumberId: 'ln_1',
    sourceTicketId: ticketA.id, sourceTicketNumber: ticketA.ticketNumber, type: 'deposit',
    sourceType: 'ticket', amount: 10, currency: 'EGP' };
  const receiptB = { ...receiptA, id: 'r2_rb', sourceTicketId: ticketB.id, walletNumberId: 'ln_2' };
  const zeroLines = { ...twoLines, balance: 0, numbers: twoLines.numbers.map(line => ({ ...line, currentBalance: 0 })) };
  const setWallet = wallet => psql(`UPDATE public.store_wallets SET data = $j$${JSON.stringify(wallet)}$j$::jsonb WHERE id = 'op_expected';`);
  const insertFixture = (table, row) => psql(`INSERT INTO public.${table} (id, data) VALUES ('${row.id}', $j$${JSON.stringify(row)}$j$::jsonb);`);
  const walletWithoutMatchingLine = { ...twoLines, balance: 10, numbers: [zeroLines.numbers[0], twoLines.numbers[1]] };
  insertFixture('tickets', ticketA);
  insertFixture('tickets', ticketB);
  insertFixture('store_wallet_transactions', receiptA);

  function closeR2(tickets, opening) {
    const count = tickets.length;
    const ref = 'DIST-shf_r2';
    const profitBefore = { ...trPr102 };
    const row = (table, after, before = null) => ({ table, id: after.id, exists: before !== null, before, after });
    psql(commitSql([
      ...tickets.map(t => row('tickets', { ...t, shiftSettlementId: 'shf_r2' }, t)),
      row('shift_settlements', { ...distOk, id: 'shf_r2', ticketIds: tickets.map(t => t.id),
        distribution: { ...distOk.distribution, goods: 8 * count, profits: 2 * count },
        distributionSources: { op_expected: 10 * count },
        distributionReference: ref, totalTransferredEGP: 10 * count }),
      row('store_wallets', zeroLines, opening),
      row('store_wallets', { ...profitBefore, balance: profitBefore.balance + 2 * count }, profitBefore),
      row('store_wallet_transactions', { id: 'r2_out', walletId: opening.id, type: 'withdrawal',
        amount: 10 * count, referenceNumber: ref + ':out:' + opening.id }),
      row('store_wallet_transactions', { id: 'r2_profit', walletId: profitBefore.id, type: 'deposit',
        amount: 2 * count, referenceNumber: ref + ':in:' + profitBefore.id }),
      row('safe_transactions', { id: 'r2_goods', type: 'cash_in', currency: 'EGP',
        category: 'shift_distribution', amount: 8 * count, referenceId: ref }),
    ]), adminCtx);
  }

  const financialSnapshot = () => psql(`
    SELECT jsonb_agg(data ORDER BY id) FROM public.store_wallets;
    SELECT jsonb_agg(data ORDER BY id) FROM public.store_wallet_transactions;
    SELECT jsonb_agg(data ORDER BY id) FROM public.safe_transactions;
    SELECT jsonb_agg(data ORDER BY id) FROM public.tickets;
  `);
  setWallet(walletWithoutMatchingLine);
  const openingSnapshot = financialSnapshot();
  expectSqlReject(() => closeR2([ticketB], walletWithoutMatchingLine), /erp_distribution_receipt_mismatch/, 'wrong ticket ID with same display number');
  expectSqlReject(() => closeR2([ticketA], walletWithoutMatchingLine), /erp_distribution_opening_line_mismatch/, 'cash assigned to wrong line');
  assert.equal(financialSnapshot(), openingSnapshot);
  pass('Wrong ticket ID and wrong opening line rejected without changes');

  setWallet(twoLines);
  const bothOpening = financialSnapshot();
  expectSqlReject(() => closeR2([ticketA, ticketB], twoLines), /erp_distribution_receipt_mismatch/, 'one receipt cannot pay two tickets');
  assert.equal(financialSnapshot(), bothOpening);
  pass('One receipt cannot be reused across tickets with the same display number');

  insertFixture('store_wallet_transactions', receiptB);
  closeR2([ticketA, ticketB], twoLines);
  assert.deepEqual(JSON.parse(psql("SELECT data->'numbers' FROM public.store_wallets WHERE id='op_expected';")), zeroLines.numbers);
  assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id='op_unrelated';")), 10);
  pass('Two independently linked receipts on two lines close successfully');

  // Finding 1 SQL tests: receipt correction (reduce 100 -> 90, increase 90 -> 110, line move ln_1 -> ln_2) + untagged withdrawal rejection
  const f1Tkt = {
    ...t1,
    id: 'f1_tkt',
    ticketNumber: 'JKR-SQL-F1',
    cashbackUsed: 0,
    receivedAmount: 100,
    requiredAmount: 100,
    totalProductsAmount: 100,
    totalCostAmount: 70,
    netProfit: 30,
    totalProfitMargin: 30,
    paymentWalletId: 'op_expected',
    paymentWalletNumberId: 'ln_1',
    paymentReceivedPhone: '0101',
  };
  const f1Wallet90 = {
    ...opExpected4,
    balance: 90,
    numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 90 }, { id: 'ln_2', phoneNumber: '0102', currentBalance: 0 }],
  };
  const f1ZeroLines = {
    ...opExpected4,
    balance: 0,
    numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 0 }, { id: 'ln_2', phoneNumber: '0102', currentBalance: 0 }],
  };
  insertFixture('tickets', f1Tkt);
  insertFixture('store_wallet_transactions', {
    id: 'f1_dep_100', walletId: 'op_expected', walletNumberId: 'ln_1', receivingPhoneNumber: '0101',
    type: 'deposit', sourceType: 'ticket', sourceTicketId: 'f1_tkt', sourceTicketNumber: 'JKR-SQL-F1',
    referenceNumber: 'JKR-SQL-F1', amount: 100, currency: 'EGP',
  });
  insertFixture('store_wallet_transactions', {
    id: 'f1_corr_wd10', walletId: 'op_expected', walletNumberId: 'ln_1', receivingPhoneNumber: '0101',
    type: 'withdrawal', sourceType: 'ticket', sourceTicketId: 'f1_tkt', sourceTicketNumber: 'JKR-SQL-F1',
    receiptAdjustmentType: 'ticket_receipt_correction', receiptAdjustmentRef: 'RCPT-EDIT:f1_tkt:1',
    referenceNumber: 'RCPT-EDIT:f1_tkt:1', amount: 10, currency: 'EGP',
  });
  const f1Tkt90 = { ...f1Tkt, receivedAmount: 90, netProfit: 20, totalProfitMargin: 20 };
  psql(`UPDATE public.tickets SET data = $j$${JSON.stringify(f1Tkt90)}$j$::jsonb WHERE id = 'f1_tkt';`);
  setWallet(f1Wallet90);

  // Untapped/non-correction withdrawal must NEVER be subtracted in SQL (so trying to pass net 75 fails with receipt mismatch!)
  insertFixture('store_wallet_transactions', {
    id: 'f1_untagged_wd15', walletId: 'op_expected', walletNumberId: 'ln_1', receivingPhoneNumber: '0101',
    type: 'withdrawal', sourceType: 'ticket', sourceTicketId: 'f1_tkt',
    referenceNumber: 'UNTAGGED', amount: 15, currency: 'EGP',
  });
  const prLive = JSON.parse(psql("SELECT data FROM public.store_wallets WHERE id = 'treasury_profits';"));
  const t75 = { ...f1Tkt90, receivedAmount: 75, netProfit: 5, totalProfitMargin: 5 };
  const w75 = { ...f1Wallet90, balance: 75, numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 75 }, { id: 'ln_2', phoneNumber: '0102', currentBalance: 0 }] };
  psql(`UPDATE public.tickets SET data = $j$${JSON.stringify(t75)}$j$::jsonb WHERE id = 'f1_tkt';`);
  setWallet(w75);
  expectSqlReject(() => {
    psql(commitSql([
      { table: 'tickets', id: 'f1_tkt', exists: true, before: t75, after: { ...t75, shiftSettlementId: 'shf_f1_bad' } },
      { table: 'shift_settlements', id: 'shf_f1_bad', exists: false, before: null, after: {
        id: 'shf_f1_bad', status: 'closed', settlementMode: 'distribution_v2', ticketIds: ['f1_tkt'],
        distribution: { goods: 70, profits: 5, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
        distributionSources: { op_expected: 75 }, distributionReference: 'DIST-shf_f1_bad', totalTransferredEGP: 75,
      } },
      { table: 'store_wallets', id: 'op_expected', exists: true, before: w75, after: f1ZeroLines },
      { table: 'store_wallets', id: 'treasury_profits', exists: true, before: prLive, after: { ...prLive, balance: prLive.balance + 5 } },
      { table: 'store_wallet_transactions', id: 'f1_bad_out', exists: false, before: null, after: { id: 'f1_bad_out', walletId: 'op_expected', type: 'withdrawal', amount: 75, referenceNumber: 'DIST-shf_f1_bad:out:op_expected' } },
      { table: 'store_wallet_transactions', id: 'f1_bad_in', exists: false, before: null, after: { id: 'f1_bad_in', walletId: 'treasury_profits', type: 'deposit', amount: 5, referenceNumber: 'DIST-shf_f1_bad:in:treasury_profits' } },
      { table: 'safe_transactions', id: 'f1_bad_g', exists: false, before: null, after: { id: 'f1_bad_g', type: 'cash_in', currency: 'EGP', category: 'shift_distribution', amount: 70, referenceId: 'DIST-shf_f1_bad' } },
    ]), adminCtx);
  }, /erp_distribution_receipt_mismatch/, 'SQL Finding 1 rejects untagged withdrawal pretending to reduce receipt');

  // Remove the bogus untagged row and verify 100 -> 90 (tagged -10) -> 110 (tagged +20) -> line move ln_1 -> ln_2 commits cleanly!
  psql("DELETE FROM public.store_wallet_transactions WHERE id = 'f1_untagged_wd15';");
  insertFixture('store_wallet_transactions', {
    id: 'f1_corr_inc20', walletId: 'op_expected', walletNumberId: 'ln_1', receivingPhoneNumber: '0101',
    type: 'deposit', sourceType: 'ticket', sourceTicketId: 'f1_tkt', sourceTicketNumber: 'JKR-SQL-F1',
    receiptAdjustmentType: 'ticket_receipt_correction', receiptAdjustmentRef: 'RCPT-EDIT:f1_tkt:2',
    referenceNumber: 'RCPT-EDIT:f1_tkt:2', amount: 20, currency: 'EGP',
  });
  insertFixture('store_wallet_transactions', {
    id: 'f1_corr_mv_out', walletId: 'op_expected', walletNumberId: 'ln_1', receivingPhoneNumber: '0101',
    type: 'withdrawal', sourceType: 'ticket', sourceTicketId: 'f1_tkt', sourceTicketNumber: 'JKR-SQL-F1',
    receiptAdjustmentType: 'ticket_receipt_correction', receiptAdjustmentRef: 'RCPT-EDIT:f1_tkt:3',
    referenceNumber: 'RCPT-EDIT:f1_tkt:3:out', amount: 110, currency: 'EGP',
  });
  insertFixture('store_wallet_transactions', {
    id: 'f1_corr_mv_in', walletId: 'op_expected', walletNumberId: 'ln_2', receivingPhoneNumber: '0102',
    type: 'deposit', sourceType: 'ticket', sourceTicketId: 'f1_tkt', sourceTicketNumber: 'JKR-SQL-F1',
    receiptAdjustmentType: 'ticket_receipt_correction', receiptAdjustmentRef: 'RCPT-EDIT:f1_tkt:3',
    referenceNumber: 'RCPT-EDIT:f1_tkt:3:in', amount: 110, currency: 'EGP',
  });
  const f1Tkt110Ln2 = { ...f1Tkt, receivedAmount: 110, requiredAmount: 110, totalProductsAmount: 110, netProfit: 40, totalProfitMargin: 40, paymentWalletNumberId: 'ln_2', paymentReceivedPhone: '0102' };
  const f1Wallet110Ln2 = { ...opExpected4, balance: 110, numbers: [{ id: 'ln_1', phoneNumber: '0101', currentBalance: 0 }, { id: 'ln_2', phoneNumber: '0102', currentBalance: 110 }] };
  psql(`UPDATE public.tickets SET data = $j$${JSON.stringify(f1Tkt110Ln2)}$j$::jsonb WHERE id = 'f1_tkt';`);
  setWallet(f1Wallet110Ln2);
  psql(commitSql([
    { table: 'tickets', id: 'f1_tkt', exists: true, before: f1Tkt110Ln2, after: { ...f1Tkt110Ln2, shiftSettlementId: 'shf_f1_ok' } },
    { table: 'shift_settlements', id: 'shf_f1_ok', exists: false, before: null, after: {
      id: 'shf_f1_ok', status: 'closed', settlementMode: 'distribution_v2', ticketIds: ['f1_tkt'],
      distribution: { goods: 70, profits: 40, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
      distributionSources: { op_expected: 110 }, distributionReference: 'DIST-shf_f1_ok', totalTransferredEGP: 110,
    } },
    { table: 'store_wallets', id: 'op_expected', exists: true, before: f1Wallet110Ln2, after: f1ZeroLines },
    { table: 'store_wallets', id: 'treasury_profits', exists: true, before: prLive, after: { ...prLive, balance: prLive.balance + 40 } },
    { table: 'store_wallet_transactions', id: 'f1_ok_out', exists: false, before: null, after: { id: 'f1_ok_out', walletId: 'op_expected', type: 'withdrawal', amount: 110, referenceNumber: 'DIST-shf_f1_ok:out:op_expected' } },
    { table: 'store_wallet_transactions', id: 'f1_ok_in', exists: false, before: null, after: { id: 'f1_ok_in', walletId: 'treasury_profits', type: 'deposit', amount: 40, referenceNumber: 'DIST-shf_f1_ok:in:treasury_profits' } },
    { table: 'safe_transactions', id: 'f1_ok_g', exists: false, before: null, after: { id: 'f1_ok_g', type: 'cash_in', currency: 'EGP', category: 'shift_distribution', amount: 70, referenceId: 'DIST-shf_f1_ok' } },
  ]), adminCtx);
  pass('SQL Finding 1: tagged reduce/increase/line-move closes cleanly while untagged withdrawal is ignored');

  // Connected PLAN.md reference E2E: Cashier UI (53 / 43.94 / 6 / 0.53 / 2.53) -> Complete -> Reload -> Admin Shift Close + Finding 4 reload
  const upsertFixture = (table, row) => psql(
    `INSERT INTO public.${table} (id, data) VALUES ('${row.id}', $j$${JSON.stringify(row)}$j$::jsonb) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data;`
  );
  const cashierWallet = { ...opExpected, id: 'w_op_1', name: 'Vodafone Op' };
  upsertFixture('store_wallets', cashierWallet);
  upsertFixture('store_wallets', { id: 'treasury_operating_expenses', name: 'خزنة مصاريف التشغيل', type: 'treasury', treasuryKind: 'operating_expenses', currency: 'EGP', balance: 0 });
  upsertFixture('store_wallets', { id: 'treasury_referrals', name: 'خزنة الإحالات', type: 'treasury', treasuryKind: 'referrals', currency: 'EGP', balance: 50 });
  upsertFixture('store_wallets', { id: 'treasury_trust', name: 'خزنة الأمانات', type: 'treasury', treasuryKind: 'trust', currency: 'EGP', balance: 80 });
  upsertFixture('customers', { ...custA, id: 'cashier_e2e', code: 'E2E', name: 'Cashier E2E',
    phone: '01000000055', cashbackBalance: 5.82, cashbackRate: 1, loyaltyTier: 'normal' });
  upsertFixture('customers', { ...custA, id: 'cust_b', code: 'CB_CTRL', name: 'Control Cust B',
    phone: '+201000000012', cashbackBalance: 23.58, loyaltyTier: 'normal' });
  upsertFixture('dealers', { id: 'dlr_ctrl', code: 'DCTRL', name: 'Ctrl Dealer', phone: '+201000009999', status: 'active', accountBalance: 200, balance: 200 });
  upsertFixture('dealer_wallets', { id: 'mw_cashback', name: 'كاش باك التجار', systemType: 'cashback', balance: 40, currency: 'EGP' });
  const earn = { ...kvU1[0], id: 'cashier_earn', customerId: 'cashier_e2e', amount: 5.82, balanceAfter: 5.82 };
  psql(`
    UPDATE public.store_wallets SET data = jsonb_set(data, '{isFrozen}', 'true'::jsonb)
      WHERE data->>'type' = 'operating' AND id <> 'w_op_1';
    UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '23.58'::jsonb) WHERE id = 'treasury_cashback';
    UPDATE public.system_kv SET value = value || $j$${JSON.stringify([earn])}$j$::jsonb
      WHERE key IN ('cashback', 'nzm_jkr_cashback');
  `);
  const testGame = {
    id: 'game_1', name: 'TestGame', cashbackEnabled: true, referralEnabled: false,
    sections: [{ id: 'sec_1', name: 'Sec1' }],
    products: [{
      id: 'prod_1', sectionId: 'sec_1', name: 'Pack 100', availableQuantity: 3,
      sellingPriceEGP: 53, costPriceEGP: 43.94, fixedCostPerOrder: 6, pointsCostPerUnit: 0,
      isCashbackEnabled: true, isReferralEnabled: false,
    }],
  };
  psql(`INSERT INTO public.system_kv (key, value) VALUES ('nzm_jkr_games_tree', $j$${JSON.stringify([testGame])}$j$::jsonb);`);

  const profitsBefore = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim());
  const vaultBefore = Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim());
  const untouchedSql = `
    SELECT jsonb_build_object(
      'referrals', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals'),
      'trust', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust'),
      'op_unrelated_bal', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'op_unrelated'),
      'op_unrelated_line', (SELECT (data->'numbers'->0->>'currentBalance')::numeric FROM public.store_wallets WHERE id = 'op_unrelated'),
      'cust_b_cb', (SELECT (data->>'cashbackBalance')::numeric FROM public.customers WHERE id = 'cust_b'),
      'dealer', (SELECT data FROM public.dealers WHERE id = 'dlr_ctrl'),
      'dealer_wallets', (SELECT jsonb_agg(data ORDER BY id) FROM public.dealer_wallets),
      'dealer_safe', (SELECT jsonb_agg(data ORDER BY id) FROM public.dealer_safe_transactions)
    );
  `;
  const untouchedBefore = psql(untouchedSql);

  const readable = new Set([...tables, 'system_kv']);
  let readSnapshot;
  let activeActorCtx = cashierCtx;
  const sqlTransport = {
    setActor(role) {
      activeActorCtx = role === 'admin' ? adminCtx : cashierCtx;
    },
    from(table) {
      assert(readable.has(table), 'Use only tables initialized for the test');
      return { select() {
        const q = {
          order() { return q; },
          range(start, end) {
            readSnapshot ??= JSON.parse(psql(`SELECT jsonb_object_agg(name, rows) FROM (
              ${[...readable].map(name => {
                const key = name === 'system_kv' ? 'key' : 'id';
                return `SELECT '${name}' name, coalesce(jsonb_agg(t ORDER BY t.${key}), '[]'::jsonb) rows FROM public.${name} t`;
              }).join(' UNION ALL ')}
            ) snapshot;`));
            return Promise.resolve({ data: readSnapshot[table].slice(start, end + 1), error: null });
          },
        };
        return q;
      } };
    },
    auth: { getSession: async () => ({ data: { session: { access_token: 'local-test-session' } } }) },
    channel() { return { on() { return this; }, subscribe() { return this; } }; },
    removeChannel: async () => {},
    async rpc(name, { p_operation_id, p_changes }) {
      assert.equal(name, 'erp_commit_changes');
      try {
        const response = psql(commitSql(p_changes, p_operation_id), activeActorCtx).trim().split('\n').at(-1);
        readSnapshot = undefined;
        return { data: JSON.parse(response), error: null };
      } catch (error) {
        console.error('Local cashier SQL rejected the sale:', error.stderr?.trim() || error.message);
        console.error(p_changes.map(change => [change.table, change.id]));
        throw error;
      }
    },
    async verifyPostClose(saleId, { db, supabaseStorage }) {
      const profitsAfter = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim());
      const vaultAfter = Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim());
      assert.equal(Math.round((profitsAfter - profitsBefore) * 100) / 100, 2.53);
      assert.equal(Math.round((vaultAfter - vaultBefore) * 100) / 100, 43.94);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_operating_expenses';").trim()), 6);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_cashback';").trim()), 18.29);

      const cbTxs = JSON.parse(psql("SELECT jsonb_agg(data ORDER BY id) FROM public.store_wallet_transactions WHERE data->>'walletId' = 'treasury_cashback' AND data->>'referenceNumber' LIKE 'DIST-shf_plan_e2e%';"));
      assert.equal(cbTxs.some(x => x.type === 'withdrawal' && Number(x.amount) === 5.82), true);
      assert.equal(cbTxs.some(x => x.type === 'deposit' && Number(x.amount) === 0.53), true);
      assert.equal(psql(untouchedSql), untouchedBefore, 'All untouched accounts matrix rows must stay 100% identical');

      // Finding 4 SQL reload check: legacy unallocated profit withdrawal missing createdAt fails with auditable reference after reload
      insertFixture('tickets', {
        id: 'f4_open_tkt',
        ticketNumber: 'JKR-F4-OPEN',
        department: 'customers',
        status: 'completed',
        receivedAmount: 20,
        requiredAmount: 20,
        totalProductsAmount: 20,
        totalCostAmount: 10,
        netProfit: 10,
        totalProfitMargin: 10,
        createdAt: '2026-12-17T02:00:00Z',
      });
      insertFixture('store_wallet_transactions', {
        id: 'wd_legacy_sql_nodate',
        walletId: 'w_profits',
        type: 'withdrawal',
        amount: 5,
        sourceType: 'manual_withdrawal',
        referenceNumber: 'SQL-NODATE-WD',
      });
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.throws(() => db.getShiftDistributionPlan(['f4_open_tkt']), /SQL-NODATE-WD/);
      psql("DELETE FROM public.store_wallet_transactions WHERE id = 'wd_legacy_sql_nodate'; DELETE FROM public.tickets WHERE id = 'f4_open_tkt';");
      readSnapshot = undefined;

      // R4 SQL + Reload checks for standalone referral-only (30) and trust-only (50) withdrawals + reversals, and identity rejection
      const custIndep = {
        ...custA,
        id: 'cust_indep',
        code: 'INDEP',
        name: 'Standalone R4 Cust',
        phone: '+201000000888',
        cashbackBalance: 10,
        referralWalletBalance: 30,
        accountBalance: 50,
        balance: 50,
      };
      const indepEarned = [
        { id: 'u_indep_ref', customerId: 'cust_indep', walletType: 'referral', type: 'earned', amount: 30, operationName: 'earned', balanceAfter: 30, createdAt: '2026-12-17T01:00:00Z' },
        { id: 'u_indep_cb', customerId: 'cust_indep', walletType: 'cashback', type: 'earned', amount: 10, operationName: 'earned', balanceAfter: 10, createdAt: '2026-12-17T01:00:00Z' },
      ];
      upsertFixture('customers', custIndep);
      psql(`UPDATE public.system_kv SET value = value || $j$${JSON.stringify(indepEarned)}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      sqlTransport.setActor('admin');

      const r4UntouchedSql = `
        SELECT jsonb_build_object(
          'tr_cb', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_cashback'),
          'tr_pr', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits'),
          'tr_op', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_operating_expenses'),
          'op_unrel', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'op_unrelated'),
          'vault', (SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions),
          'cust_b', (SELECT data FROM public.customers WHERE id = 'cust_b'),
          'dealer', (SELECT data FROM public.dealers WHERE id = 'dlr_ctrl'),
          'dealer_wallets', (SELECT jsonb_agg(data ORDER BY id) FROM public.dealer_wallets),
          'dealer_safe', (SELECT jsonb_agg(data ORDER BY id) FROM public.dealer_safe_transactions)
        )::text;
      `;
      const r4UntouchedBefore = psql(r4UntouchedSql).trim();

      // Service-level invalid identity rejections do not mutate SQL after flush + reload
      const preBadSnap = snapshotAllWithdrawalTables();
      assert.equal(db.recordBalanceWithdrawal({
        id: 'WD-R4-BAD-E2E', partyType: 'customer', partyId: 'missing-client', partyPhone: '+201000000888',
        totalAmount: 50, recordedBy: 'Admin', createdAt: '2026-12-17T02:30:00Z', status: 'completed',
        items: [{ id: 'ibad', walletType: 'main', walletName: 'الأساسية', amount: 50, balanceBefore: 50, balanceAfter: 0 }],
      }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' }).success, false);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(snapshotAllWithdrawalTables(), preBadSnap);

      // 1) Standalone referral-only 30 withdrawal -> save -> reload -> cancel -> save -> reload
      const refBeforeSql = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim());
      const trBeforeForRef = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim());
      const rRefOk = db.recordBalanceWithdrawal({
        id: 'WD-SQL-REF-30', partyType: 'customer', partyId: 'cust_indep', partyCode: 'INDEP', partyName: 'Standalone R4 Cust',
        partyPhone: '+201000000888', paymentMethod: 'كاش', totalAmount: 30, recordedBy: 'Admin', createdAt: '2026-12-17T02:35:00Z', status: 'completed',
        items: [{ id: 'iref30', walletType: 'referral', walletName: 'الإحالة', amount: 30, balanceBefore: 30, balanceAfter: 0 }],
      }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(rRefOk.success, true, rRefOk.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim()), refBeforeSql - 30);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), trBeforeForRef);
      assert.equal(Number(psql("SELECT (data->>'referralWalletBalance')::numeric FROM public.customers WHERE id = 'cust_indep';").trim()), 0);
      assert.equal(db.getCustomerById('cust_indep')?.referralWalletBalance, 0);
      assert.equal(psql(r4UntouchedSql).trim(), r4UntouchedBefore);

      const cRefOk = db.cancelBalanceWithdrawal('WD-SQL-REF-30', 'R4 SQL referral reversal', false, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(cRefOk.success, true, cRefOk.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim()), refBeforeSql);
      assert.equal(Number(psql("SELECT (data->>'referralWalletBalance')::numeric FROM public.customers WHERE id = 'cust_indep';").trim()), 30);
      assert.equal(db.getCustomerById('cust_indep')?.referralWalletBalance, 30);
      assert.equal(psql(r4UntouchedSql).trim(), r4UntouchedBefore);

      // 2) Standalone trust-only 50 withdrawal -> save -> reload -> cancel -> save -> reload
      const trustBeforeSql = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim());
      const rTrustOk = db.recordBalanceWithdrawal({
        id: 'WD-SQL-TR-50', partyType: 'customer', partyId: 'cust_indep', partyCode: 'INDEP', partyName: 'Standalone R4 Cust',
        partyPhone: '+201000000888', paymentMethod: 'كاش', totalAmount: 50, recordedBy: 'Admin', createdAt: '2026-12-17T02:40:00Z', status: 'completed',
        items: [{ id: 'itr50', walletType: 'main', walletName: 'الأساسية', amount: 50, balanceBefore: 50, balanceAfter: 0 }],
      }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(rTrustOk.success, true, rTrustOk.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), trustBeforeSql - 50);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim()), refBeforeSql);
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_indep';").trim()), 0);
      assert.equal(db.getCustomerById('cust_indep')?.accountBalance, 0);
      const trustCustTxs = JSON.parse(psql("SELECT coalesce(value, '[]'::jsonb)::text FROM public.system_kv WHERE key = 'nzm_jkr_cust_tx';"));
      assert.equal(trustCustTxs.some((tx) => tx.customerId === 'cust_indep' && tx.type === 'withdrawal' && tx.referenceId === 'WD-SQL-TR-50' && tx.amount === 50), true);
      assert.equal(psql(r4UntouchedSql).trim(), r4UntouchedBefore);

      const cTrustOk = db.cancelBalanceWithdrawal('WD-SQL-TR-50', 'R4 SQL trust reversal', false, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(cTrustOk.success, true, cTrustOk.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), trustBeforeSql);
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_indep';").trim()), 50);
      assert.equal(db.getCustomerById('cust_indep')?.accountBalance, 50);
      const trustCustTxsRev = JSON.parse(psql("SELECT coalesce(value, '[]'::jsonb)::text FROM public.system_kv WHERE key = 'nzm_jkr_cust_tx';"));
      assert.equal(trustCustTxsRev.some((tx) => tx.customerId === 'cust_indep' && tx.type === 'refund' && tx.referenceId === 'WD-SQL-TR-50:rev' && tx.amount === 50), true);
      assert.equal(psql(r4UntouchedSql).trim(), r4UntouchedBefore);
      pass('Standalone R4 SQL + Reload (referral 30 & trust 50 withdrawals/reversals + identity guard)');

      // R5 SQL + Reload E2E: colliding X1/X1 reservation deliveries, withdrawal before delivery, & RPC forgery guards
      const custR5 = {
        ...custA,
        id: 'cust_r5',
        code: 'R5',
        name: 'R5 Reservation Cust',
        phone: '+201000000901',
        cashbackBalance: 0,
        referralWalletBalance: 0,
        accountBalance: 40,
        balance: 40,
      };
      const custR5Wd = {
        ...custR5,
        id: 'cust_r5_wd',
        code: 'R5WD',
        name: 'R5 Withdrawal Cust',
        phone: '+201000000905',
      };
      const r5Game = {
        id: 'game_r5',
        name: 'R5Game',
        cashbackEnabled: false,
        referralEnabled: false,
        sections: [{ id: 'sec_r5', name: 'SecR5' }],
        products: [{
          id: 'prod_r5', sectionId: 'sec_r5', name: 'PackR5', availableQuantity: 5,
          sellingPriceEGP: 20, costPriceEGP: 15, fixedCostPerOrder: 0, pointsCostPerUnit: 0,
          isCashbackEnabled: false, isReferralEnabled: false,
        }],
      };
      upsertFixture('customers', custR5);
      upsertFixture('customers', custR5Wd);
      psql(`
        UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '100'::jsonb) WHERE id = 'treasury_trust';
        UPDATE public.system_kv SET value = value || $j$${JSON.stringify([r5Game])}$j$::jsonb WHERE key = 'nzm_jkr_games_tree';
      `);
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      sqlTransport.setActor('admin');

      const r5ControlSql = `
        SELECT jsonb_build_object(
          'tr_cb', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_cashback'),
          'tr_rf', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals'),
          'tr_op', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_operating_expenses'),
          'op_unrel', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'op_unrelated'),
          'cust_b', (SELECT data FROM public.customers WHERE id = 'cust_b'),
          'dealer', (SELECT data FROM public.dealers WHERE id = 'dlr_ctrl'),
          'dealer_wallets', (SELECT jsonb_agg(data ORDER BY id) FROM public.dealer_wallets)
        )::text;
      `;
      const r5ControlBefore = psql(r5ControlSql).trim();
      const r5ProfitsBefore = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim());
      const r5VaultBefore = Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim());

      // a) Save colliding X1/X1 reservations -> deferred creditDeducted:false -> flush -> reload
      const makeSqlResTicket = (id, ticketNumber, customerId, phone, createdAt, items = [], stockDeducted = true) => ({
        id,
        ticketNumber,
        department: 'customers',
        customerId,
        customerName: 'R5 Cust',
        customerPhone: phone,
        status: 'new',
        isReservation: true,
        operationMode: 'reservation',
        creditDeducted: false,
        accountBalanceUsed: 20,
        cashbackUsed: 0,
        referralBalanceUsed: 0,
        totalProductsAmount: 20,
        requiredAmount: 0,
        receivedAmount: 0,
        totalCostAmount: 15,
        fixedCostAmount: 0,
        cashbackEarned: 0,
        cashbackPercent: 0,
        referralCommissionEarned: 0,
        netProfit: 5,
        totalProfitMargin: 5,
        profitSynced: true,
        stockDeducted,
        items,
        createdAt,
      });
      db.saveTicket(makeSqlResTicket('r5_t1', 'X1', 'cust_r5', '+201000000901', '2026-12-17T03:00:00Z'));
      db.saveTicket(makeSqlResTicket('r5_t2', 'X1', 'cust_r5', '+201000000901', '2026-12-17T03:01:00Z'));
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(db.getTicketById('r5_t1')?.creditDeducted, false);
      assert.equal(db.getTicketById('r5_t2')?.creditDeducted, false);

      // Deliver r5_t1 then r5_t2 -> flush + reload each time
      const delR5_1 = db.completeTopUpTicket('r5_t1', 'Admin');
      assert.equal(delR5_1.success, true, delR5_1.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_r5';").trim()), 20);
      assert.equal(db.getTicketById('r5_t1')?.creditDeducted, true);

      const delR5_2 = db.completeTopUpTicket('r5_t2', 'Admin');
      assert.equal(delR5_2.success, true, delR5_2.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_r5';").trim()), 0);
      assert.equal(db.getCustomerById('cust_r5')?.accountBalance, 0);
      assert.equal(db.getTicketById('r5_t2')?.creditDeducted, true);

      const kvAfterBothDel = JSON.parse(psql("SELECT coalesce(value, '[]'::jsonb)::text FROM public.system_kv WHERE key = 'nzm_jkr_cashback';"));
      const r5Redeems = kvAfterBothDel.filter((row) => row.customerId === 'cust_r5' && row.walletType === 'account_balance' && row.type === 'redeemed');
      assert.equal(r5Redeems.some((row) => row.ticketId === 'r5_t1' && Number(row.amount) === 20), true);
      assert.equal(r5Redeems.some((row) => row.ticketId === 'r5_t2' && Number(row.amount) === 20), true);

      // Replay completeTopUpTicket fails with zero DB change
      const snapAfterR5Del = snapshotAllWithdrawalTables();
      assert.equal(db.completeTopUpTicket('r5_t1', 'Admin').success, false);
      assert.equal(db.completeTopUpTicket('r5_t2', 'Admin').success, false);
      await db.flushFinancialChanges();
      assert.equal(snapshotAllWithdrawalTables(), snapAfterR5Del);

      // Close shift for r5_t1 & r5_t2 in SQL -> flush -> reload
      const planR5 = db.getShiftDistributionPlan(['r5_t1', 'r5_t2']);
      assert.equal(planR5.credits.trust, 40);
      const closeR5 = db.closeDistributedShift({ id: 'shf_r5_x1x1', ticketIds: ['r5_t1', 'r5_t2'], expectedPlan: planR5.signature }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(closeR5.success, true, closeR5.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), 60);
      assert.equal(Math.round((Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim()) - r5ProfitsBefore) * 100) / 100, 10);
      assert.equal(Math.round((Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim()) - r5VaultBefore) * 100) / 100, 30);
      assert.equal(db.getTicketById('r5_t1')?.shiftSettlementId, 'shf_r5_x1x1');
      assert.equal(db.getTicketById('r5_t2')?.shiftSettlementId, 'shf_r5_x1x1');
      assert.equal(psql(r5ControlSql).trim(), r5ControlBefore);

      // b) Withdrawal before delivery -> re-verification rejects in service + flush/reload AND in direct SQL RPC
      const r5Item = [{ productId: 'prod_r5', productName: 'PackR5', gameId: 'game_r5', gameName: 'R5Game', quantity: 1, unitPrice: 20, totalPrice: 20, costPrice: 15, cashbackAmountEGP: 0 }];
      db.saveTicket(makeSqlResTicket('r5_wd_1', 'R5-W1', 'cust_r5_wd', '+201000000905', '2026-12-17T03:05:00Z', r5Item, false));
      db.saveTicket(makeSqlResTicket('r5_wd_2', 'R5-W2', 'cust_r5_wd', '+201000000905', '2026-12-17T03:06:00Z', r5Item, false));
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();

      const wdBeforeDel = db.recordBalanceWithdrawal({
        id: 'WD-SQL-R5-40', partyType: 'customer', partyId: 'cust_r5_wd', partyCode: 'R5WD', partyName: 'R5 Withdrawal Cust',
        partyPhone: '+201000000905', paymentMethod: 'كاش', totalAmount: 40, recordedBy: 'Admin', createdAt: '2026-12-17T03:07:00Z', status: 'completed',
        items: [{ id: 'ir5_40', walletType: 'main', walletName: 'الأساسية', amount: 40, balanceBefore: 40, balanceAfter: 0 }],
      }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(wdBeforeDel.success, true, wdBeforeDel.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_r5_wd';").trim()), 0);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), 20);

      const snapPreWdDeliver = snapshotAllWithdrawalTables();
      assert.equal(db.completeTopUpTicket('r5_wd_1', 'Admin').success, false);
      assert.equal(db.completeTopUpTicket('r5_wd_2', 'Admin').success, false);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(snapshotAllWithdrawalTables(), snapPreWdDeliver);
      assert.equal(db.getTicketById('r5_wd_1')?.status, 'new');
      assert.equal(db.getTicketById('r5_wd_1')?.creditDeducted, false);
      assert.equal(db.getTicketById('r5_wd_1')?.stockDeducted, false);
      const gamesTreeNow = JSON.parse(psql("SELECT value::text FROM public.system_kv WHERE key = 'nzm_jkr_games_tree';"));
      assert.equal(gamesTreeNow.find((g) => g.id === 'game_r5')?.products?.[0]?.availableQuantity, 5);

      // Direct forged SQL RPC trying to deliver r5_wd_1 and drive cust_r5_wd into -20 -> REJECTED with zero diff
      const tktWd1Sql = JSON.parse(psql("SELECT data::text FROM public.tickets WHERE id = 'r5_wd_1';"));
      const custWdSql = JSON.parse(psql("SELECT data::text FROM public.customers WHERE id = 'cust_r5_wd';"));
      const kvNowSql = JSON.parse(psql("SELECT value::text FROM public.system_kv WHERE key = 'nzm_jkr_cashback';"));
      expectSqlReject(() => {
        psql(commitSql([
          { table: 'tickets', id: 'r5_wd_1', exists: true, before: tktWd1Sql, after: { ...tktWd1Sql, status: 'completed', creditDeducted: true } },
          { table: 'customers', id: 'cust_r5_wd', exists: true, before: custWdSql, after: { ...custWdSql, accountBalance: -20, balance: -20 } },
          { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvNowSql, after: [{ id: 'forged_w1', customerId: 'cust_r5_wd', walletType: 'account_balance', type: 'redeemed', ticketId: 'r5_wd_1', orderNumber: 'R5-W1', amount: 20, balanceAfter: -20 }, ...kvNowSql] },
        ]), adminCtx);
      }, /erp_ticket_credit_insufficient_customer_balance/, 'Direct SQL RPC delivery on depleted balance rejected');
      assert.equal(snapshotAllWithdrawalTables(), snapPreWdDeliver);

      // c) Direct SQL shift-close forgery guard for undeducted trust usage
      const undTicket1 = { ...makeSqlResTicket('r5_sql_und1', 'R5-UND1', 'cust_r5', '+201000000901', '2026-12-17T03:10:00Z'), status: 'completed', creditDeducted: false };
      const undTicket2 = { ...makeSqlResTicket('r5_sql_und2', 'R5-UND2', 'cust_r5', '+201000000901', '2026-12-17T03:11:00Z'), status: 'completed', creditDeducted: true };
      insertFixture('tickets', undTicket1);
      insertFixture('tickets', undTicket2);
      const tryCloseUndeducted = (tRow, shfId) => {
        const prRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_profits';"));
        const trRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_trust';"));
        psql(commitSql([
          { table: 'tickets', id: tRow.id, exists: true, before: tRow, after: { ...tRow, shiftSettlementId: shfId } },
          { table: 'shift_settlements', id: shfId, exists: false, before: null, after: { id: shfId, status: 'closed', settlementMode: 'distribution_v2', ticketIds: [tRow.id], distribution: { goods: 15, profits: 5, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 }, distributionSources: { treasury_trust: 20 }, distributionReference: `DIST-${shfId}`, totalTransferredEGP: 20 } },
          { table: 'store_wallets', id: 'treasury_trust', exists: true, before: trRow, after: { ...trRow, balance: Number(trRow.balance) - 20 } },
          { table: 'store_wallets', id: 'treasury_profits', exists: true, before: prRow, after: { ...prRow, balance: Number(prRow.balance) + 5 } },
          { table: 'store_wallet_transactions', id: `${shfId}_out`, exists: false, before: null, after: { id: `${shfId}_out`, walletId: 'treasury_trust', type: 'withdrawal', amount: 20, referenceNumber: `DIST-${shfId}:out:treasury_trust` } },
          { table: 'store_wallet_transactions', id: `${shfId}_in`, exists: false, before: null, after: { id: `${shfId}_in`, walletId: 'treasury_profits', type: 'deposit', amount: 5, referenceNumber: `DIST-${shfId}:in:treasury_profits` } },
          { table: 'safe_transactions', id: `${shfId}_goods`, exists: false, before: null, after: { id: `${shfId}_goods`, type: 'cash_in', amount: 15, currency: 'EGP', category: 'shift_distribution', referenceId: `DIST-${shfId}` } },
        ]), adminCtx);
      };
      expectSqlReject(() => tryCloseUndeducted(undTicket1, 'shf_und_1'), /erp_shift_undeducted_trust_usage/, 'Shift close with creditDeducted=false rejected in SQL');
      expectSqlReject(() => tryCloseUndeducted(undTicket2, 'shf_und_2'), /erp_shift_undeducted_trust_usage/, 'Shift close missing account_balance redeemed ledger row rejected in SQL');
      psql("DELETE FROM public.tickets WHERE id IN ('r5_sql_und1', 'r5_sql_und2');");
      readSnapshot = undefined;
      pass('R5 SQL + Reload (colliding X1/X1 reservations, withdrawal-before-delivery guard, & shift undeducted-trust guard)');

      // R6 SQL + Reload + Forgery Guards: missing/empty/whitespace/mismatched customerId on credit-funded delivery & shift close + cash-only control
      const custR6 = {
        ...custR5,
        id: 'cust_r6',
        code: 'R6',
        name: 'R6 Identity Cust',
        phone: '+201000000961',
        accountBalance: 40,
        balance: 40,
      };
      const opR6 = {
        id: 'op_r6',
        name: 'R6 Cash Operating',
        type: 'operating',
        currency: 'EGP',
        balance: 0,
        isFrozen: false,
        numbers: [{ id: 'ln_r6', phoneNumber: '01060000961', currentBalance: 0, status: 'active', dailyLimit: 1000000, monthlyLimit: 1000000 }],
      };
      upsertFixture('customers', custR6);
      upsertFixture('store_wallets', opR6);
      psql("UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '100'::jsonb) WHERE id = 'treasury_trust';");
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      sqlTransport.setActor('admin');

      // Stage 1: Service-level delivery with empty, whitespace, padded, and missing customerId + flush + reload -> ZERO mutation
      const r6ResEmpty = makeSqlResTicket('r6_empty', 'R6-EMP', '', '+201000000961', '2026-12-17T03:20:00Z', r5Item, false);
      const r6ResSpace = makeSqlResTicket('r6_space', 'R6-SPC', '   ', '+201000000961', '2026-12-17T03:21:00Z', r5Item, false);
      const r6ResPadded = makeSqlResTicket('r6_padded', 'R6-PAD', ' cust_r6 ', '+201000000961', '2026-12-17T03:22:00Z', r5Item, false);
      const r6ResMissing = makeSqlResTicket('r6_missing', 'R6-MISS', 'cust_r6', '+201000000961', '2026-12-17T03:23:00Z', r5Item, false);
      delete r6ResMissing.customerId;
      db.saveTicket(r6ResEmpty);
      db.saveTicket(r6ResSpace);
      db.saveTicket(r6ResPadded);
      db.saveTicket(r6ResMissing);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();

      const snapR6All = () => JSON.stringify({
        tables: snapshotAllWithdrawalTables(),
        tickets: psql("SELECT coalesce(jsonb_agg(t ORDER BY id), '[]'::jsonb)::text FROM public.tickets t;").trim(),
        games: psql("SELECT value::text FROM public.system_kv WHERE key = 'nzm_jkr_games_tree';").trim(),
      });
      const r6SnapPreService = snapR6All();
      for (const badId of ['r6_empty', 'r6_space', 'r6_padded', 'r6_missing']) {
        assert.equal(db.completeTopUpTicket(badId, 'Admin').success, false, `Expected delivery rejection for ${badId}`);
      }
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(snapR6All(), r6SnapPreService);
      assert.equal(Number(psql("SELECT (data->>'accountBalance')::numeric FROM public.customers WHERE id = 'cust_r6';").trim()), 40);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), 100);

      // Stage 2: Direct SQL RPC delivery forgery attempts (empty, whitespace, padded, absent customerId, & mismatched ledger owner)
      const kvR6Now = JSON.parse(psql("SELECT value::text FROM public.system_kv WHERE key = 'nzm_jkr_cashback';"));
      const custR6Sql = JSON.parse(psql("SELECT data::text FROM public.customers WHERE id = 'cust_r6';"));
      for (const badId of ['r6_empty', 'r6_space', 'r6_padded', 'r6_missing']) {
        const badTkt = JSON.parse(psql(`SELECT data::text FROM public.tickets WHERE id = '${badId}';`));
        expectSqlReject(() => {
          psql(commitSql([
            { table: 'tickets', id: badId, exists: true, before: badTkt, after: { ...badTkt, status: 'completed', creditDeducted: true } },
            { table: 'customers', id: 'cust_r6', exists: true, before: custR6Sql, after: { ...custR6Sql, accountBalance: 20, balance: 20 } },
            { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvR6Now, after: [{ id: `f_${badId}`, customerId: badTkt.customerId ?? '', walletType: 'account_balance', type: 'redeemed', ticketId: badId, orderNumber: badTkt.ticketNumber, amount: 20, balanceAfter: 20 }, ...kvR6Now] },
          ]), adminCtx);
        }, /erp_ticket_credit_customer_id_required/, `Direct SQL RPC rejected ${badId}`);
        assert.equal(snapR6All(), r6SnapPreService);
      }

      // Valid customerId='cust_r6' on ticket, but forged ledger row has empty or wrong owner ('cust_b') -> erp_ticket_credit_ledger_missing
      const r6OwnerTkt = makeSqlResTicket('r6_owner_check', 'R6-OWN', 'cust_r6', '+201000000961', '2026-12-17T03:24:00Z');
      insertFixture('tickets', r6OwnerTkt);
      const snapR6Owner = snapR6All();
      for (const forgedLedgerOwner of ['', 'cust_b']) {
        expectSqlReject(() => {
          psql(commitSql([
            { table: 'tickets', id: 'r6_owner_check', exists: true, before: r6OwnerTkt, after: { ...r6OwnerTkt, status: 'completed', creditDeducted: true } },
            { table: 'customers', id: 'cust_r6', exists: true, before: custR6Sql, after: { ...custR6Sql, accountBalance: 20, balance: 20 } },
            { table: 'system_kv', id: 'nzm_jkr_cashback', exists: true, before: kvR6Now, after: [{ id: 'f_owner_mismatch', customerId: forgedLedgerOwner, walletType: 'account_balance', type: 'redeemed', ticketId: 'r6_owner_check', orderNumber: 'R6-OWN', amount: 20, balanceAfter: 20 }, ...kvR6Now] },
          ]), adminCtx);
        }, /erp_ticket_credit_ledger_missing/, `Forged ledger owner '${forgedLedgerOwner}' rejected`);
        assert.equal(snapR6All(), snapR6Owner);
      }
      psql("DELETE FROM public.tickets WHERE id = 'r6_owner_check';");

      // Stage 3: Pre-existing completed tickets in shift close with missing/empty/whitespace/unknown customerId or wrong ledger owner -> REJECTED
      const r6OldMissing = { ...makeSqlResTicket('r6_old_missing', 'R6-OMISS', 'cust_r6', '+201000000961', '2026-12-17T03:25:00Z'), status: 'completed', creditDeducted: true };
      delete r6OldMissing.customerId;
      const r6OldEmpty = { ...makeSqlResTicket('r6_old_empty', 'R6-OEMP', '', '+201000000961', '2026-12-17T03:26:00Z'), status: 'completed', creditDeducted: true };
      const r6OldSpace = { ...makeSqlResTicket('r6_old_space', 'R6-OSPC', '   ', '+201000000961', '2026-12-17T03:27:00Z'), status: 'completed', creditDeducted: true };
      const r6OldGhost = { ...makeSqlResTicket('r6_old_ghost', 'R6-OGST', 'ghost_r6', '+201000000961', '2026-12-17T03:28:00Z'), status: 'completed', creditDeducted: true };
      const r6OldWrongOwn = { ...makeSqlResTicket('r6_old_wrong_own', 'R6-OWRN', 'cust_r6', '+201000000961', '2026-12-17T03:29:00Z'), status: 'completed', creditDeducted: true };
      const kvWithWrongOwn = [{ id: 'r6_wrong_own_row', customerId: 'cust_b', walletType: 'account_balance', type: 'redeemed', ticketId: 'r6_old_wrong_own', orderNumber: 'R6-OWRN', amount: 20, balanceAfter: 20 }, ...kvR6Now];
      for (const row of [r6OldMissing, r6OldEmpty, r6OldSpace, r6OldGhost, r6OldWrongOwn]) {
        insertFixture('tickets', row);
      }
      psql(`UPDATE public.system_kv SET value = $j$${JSON.stringify(kvWithWrongOwn)}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
      const snapR6Shift = snapR6All();

      expectSqlReject(() => tryCloseUndeducted(r6OldMissing, 'shf_r6_miss'), /erp_shift_trust_customer_id_required/, 'Shift close absent customerId rejected');
      assert.equal(snapR6All(), snapR6Shift);
      expectSqlReject(() => tryCloseUndeducted(r6OldEmpty, 'shf_r6_emp'), /erp_shift_trust_customer_id_required/, 'Shift close empty customerId rejected');
      assert.equal(snapR6All(), snapR6Shift);
      expectSqlReject(() => tryCloseUndeducted(r6OldSpace, 'shf_r6_spc'), /erp_shift_trust_customer_id_required/, 'Shift close whitespace customerId rejected');
      assert.equal(snapR6All(), snapR6Shift);
      expectSqlReject(() => tryCloseUndeducted(r6OldGhost, 'shf_r6_gst'), /erp_shift_trust_customer_missing/, 'Shift close nonexistent customerId rejected');
      assert.equal(snapR6All(), snapR6Shift);
      expectSqlReject(() => tryCloseUndeducted(r6OldWrongOwn, 'shf_r6_wrn'), /erp_shift_undeducted_trust_usage/, 'Shift close mismatched ledger owner rejected');
      assert.equal(snapR6All(), snapR6Shift);

      psql(`
        UPDATE public.tickets SET data = $j$${JSON.stringify([])}$j$::jsonb WHERE false;
        DELETE FROM public.tickets WHERE id IN ('r6_empty', 'r6_space', 'r6_padded', 'r6_missing', 'r6_old_missing', 'r6_old_empty', 'r6_old_space', 'r6_old_ghost', 'r6_old_wrong_own');
        UPDATE public.system_kv SET value = $j$${JSON.stringify(kvR6Now)}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');
      `);

      // Stage 4: Cash-only sale WITHOUT customerId -> deliver -> reload -> close shift -> reload succeeds cleanly
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      const cashProfitsBefore = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim());
      const cashVaultBefore = Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim());
      db.saveTicket({
        id: 'r6_cash_only',
        ticketNumber: 'R6-SQL-CASH',
        department: 'customers',
        customerId: '',
        customerName: 'Walk-in Cash',
        customerPhone: '',
        status: 'new',
        cashbackUsed: 0,
        referralBalanceUsed: 0,
        accountBalanceUsed: 0,
        totalProductsAmount: 20,
        requiredAmount: 20,
        receivedAmount: 20,
        totalCostAmount: 15,
        fixedCostAmount: 0,
        cashbackEarned: 0,
        cashbackPercent: 0,
        referralCommissionEarned: 0,
        netProfit: 5,
        totalProfitMargin: 5,
        profitSynced: true,
        stockDeducted: true,
        items: [],
        paymentWalletId: 'op_r6',
        paymentWallet: 'R6 Cash Operating',
        paymentWalletNumberId: 'ln_r6',
        createdAt: '2026-12-17T03:35:00Z',
      });
      db.recordWalletReceivingPayment('op_r6', 'ln_r6', 20, 'R6-SQL-CASH', 'Walk-in Cash', { id: 'usr_admin', role: 'admin', fullName: 'Admin' }, { ticketId: 'r6_cash_only' });
      const r6CashDel = db.completeTopUpTicket('r6_cash_only', 'Admin');
      assert.equal(r6CashDel.success, true, r6CashDel.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(db.getTicketById('r6_cash_only')?.status, 'completed');

      const r6CashPlan = db.getShiftDistributionPlan(['r6_cash_only']);
      const r6CashClose = db.closeDistributedShift({ id: 'shf_r6_cash_sql', ticketIds: ['r6_cash_only'], expectedPlan: r6CashPlan.signature }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' });
      assert.equal(r6CashClose.success, true, r6CashClose.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'op_r6';").trim()), 0);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), 100);
      assert.equal(Math.round((Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim()) - cashProfitsBefore) * 100) / 100, 5);
      assert.equal(Math.round((Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim()) - cashVaultBefore) * 100) / 100, 15);
      assert.equal(db.getTicketById('r6_cash_only')?.shiftSettlementId, 'shf_r6_cash_sql');
      pass('R6 SQL + Reload (rejects missing/empty/whitespace/mismatched customerId on credit-funded delivery & shift close; allows cash-only sale without customerId)');

      // R7 SQL + Reload + Independent Direct SQL RPC Proof:
      // Covers cashbackUsed, referralBalanceUsed, accountBalanceUsed & mixed payments for pre-existing completed tickets.
      const custR7 = {
        ...custR6,
        id: 'cust_r7',
        code: 'R7',
        name: 'R7 Owner Cust',
        phone: '+201000000971',
        cashbackBalance: 10,
        referralWalletBalance: 10,
        accountBalance: 10,
        balance: 10,
      };
      upsertFixture('customers', custR7);
      psql(`
        UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '18.29'::jsonb) WHERE id = 'treasury_cashback';
        UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '50'::jsonb) WHERE id = 'treasury_referrals';
        UPDATE public.store_wallets SET data = jsonb_set(data, '{balance}', '100'::jsonb) WHERE id = 'treasury_trust';
      `);
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      sqlTransport.setActor('admin');

      const makeR7Ticket = (id, num, cid, extras = {}) => ({
        id,
        ticketNumber: num,
        department: 'customers',
        customerId: cid,
        customerName: 'R7 Cust',
        customerPhone: '+201000000971',
        status: 'completed',
        creditDeducted: true,
        cashbackUsed: 0,
        referralBalanceUsed: 0,
        accountBalanceUsed: 0,
        totalProductsAmount: 1,
        requiredAmount: 0,
        receivedAmount: 0,
        totalCostAmount: 0.75,
        fixedCostAmount: 0,
        cashbackEarned: 0,
        cashbackPercent: 0,
        referralCommissionEarned: 0,
        netProfit: 0.25,
        totalProfitMargin: 0.25,
        profitSynced: true,
        stockDeducted: true,
        items: [],
        createdAt: '2026-12-17T03:40:00Z',
        ...extras,
      });

      // a) Exact R7 reproduction via insertFixture (old completed customer tickets with empty customerId & no ledger proof) -> service & reload reject with zero treasury movement
      const r7OldCb = makeR7Ticket('r7_old_cb', 'R7-OLD-CB', '', { cashbackUsed: 1 });
      const r7OldRf = makeR7Ticket('r7_old_rf', 'R7-OLD-RF', '', { referralBalanceUsed: 1 });
      insertFixture('tickets', r7OldCb);
      insertFixture('tickets', r7OldRf);
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();

      const snapR7Pre = snapR6All();
      assert.throws(() => db.getShiftDistributionPlan(['r7_old_cb']), /معرف عميل صالح/);
      assert.equal(db.closeDistributedShift({ id: 'shf_old_cashback', ticketIds: ['r7_old_cb'], expectedPlan: 'x' }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' }).success, false);
      assert.throws(() => db.getShiftDistributionPlan(['r7_old_rf']), /معرف عميل صالح/);
      assert.equal(db.closeDistributedShift({ id: 'shf_old_referrals', ticketIds: ['r7_old_rf'], expectedPlan: 'x' }, { id: 'usr_admin', role: 'admin', fullName: 'Admin' }).success, false);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(snapR6All(), snapR7Pre);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_cashback';").trim()), 18.29);
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim()), 50);
      assert.equal(db.getTicketById('r7_old_cb')?.shiftSettlementId, undefined);
      assert.equal(db.getTicketById('r7_old_rf')?.shiftSettlementId, undefined);
      psql("DELETE FROM public.tickets WHERE id IN ('r7_old_cb', 'r7_old_rf');");

      // b) Independent Direct SQL RPC helper to close completed tickets using ONLY credit sources (goods + profit = total)
      const tryDirectSqlCreditClose = (tRows, shfId, srcAmounts, totGoods, totProf) => {
        const prRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_profits';"));
        const cbRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_cashback';"));
        const rfRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_referrals';"));
        const trRow = JSON.parse(psql("SELECT data::text FROM public.store_wallets WHERE id = 'treasury_trust';"));
        const changes = [
          ...tRows.map((tRow) => ({ table: 'tickets', id: tRow.id, exists: true, before: tRow, after: { ...tRow, shiftSettlementId: shfId } })),
          {
            table: 'shift_settlements',
            id: shfId,
            exists: false,
            before: null,
            after: {
              id: shfId,
              status: 'closed',
              settlementMode: 'distribution_v2',
              ticketIds: tRows.map((x) => x.id),
              distribution: { goods: totGoods, profits: totProf, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 },
              distributionSources: srcAmounts,
              distributionReference: `DIST-${shfId}`,
              totalTransferredEGP: Math.round((totGoods + totProf) * 100) / 100,
            },
          },
          { table: 'store_wallets', id: 'treasury_profits', exists: true, before: prRow, after: { ...prRow, balance: Math.round((Number(prRow.balance) + totProf) * 100) / 100 } },
          { table: 'store_wallet_transactions', id: `${shfId}_in`, exists: false, before: null, after: { id: `${shfId}_in`, walletId: 'treasury_profits', type: 'deposit', amount: totProf, referenceNumber: `DIST-${shfId}:in:treasury_profits` } },
          { table: 'safe_transactions', id: `${shfId}_goods`, exists: false, before: null, after: { id: `${shfId}_goods`, type: 'cash_in', amount: totGoods, currency: 'EGP', category: 'shift_distribution', referenceId: `DIST-${shfId}` } },
        ];
        const walletBySrc = { treasury_cashback: cbRow, treasury_referrals: rfRow, treasury_trust: trRow };
        for (const [wid, amt] of Object.entries(srcAmounts)) {
          const wRow = walletBySrc[wid];
          changes.push(
            { table: 'store_wallets', id: wid, exists: true, before: wRow, after: { ...wRow, balance: Math.round((Number(wRow.balance) - amt) * 100) / 100 } },
            { table: 'store_wallet_transactions', id: `${shfId}_out_${wid}`, exists: false, before: null, after: { id: `${shfId}_out_${wid}`, walletId: wid, type: 'withdrawal', amount: amt, referenceNumber: `DIST-${shfId}:out:${wid}` } }
          );
        }
        psql(commitSql(changes), adminCtx);
      };

      const kvR7Base = JSON.parse(psql("SELECT value::text FROM public.system_kv WHERE key = 'nzm_jkr_cashback';"));

      // Test every credit source in SQL independently: empty cid, missing cid, valid cid no row, wrong owner, wrong amount, wrong walletType
      const srcMeta = [
        { wtype: 'cashback', field: 'cashbackUsed', tid: 'treasury_cashback', emptyErr: /erp_shift_credit_customer_id_required/, missErr: /erp_shift_credit_customer_missing/, ledgerErr: /erp_shift_credit_ledger_missing/ },
        { wtype: 'referral', field: 'referralBalanceUsed', tid: 'treasury_referrals', emptyErr: /erp_shift_credit_customer_id_required/, missErr: /erp_shift_credit_customer_missing/, ledgerErr: /erp_shift_credit_ledger_missing/ },
        { wtype: 'account_balance', field: 'accountBalanceUsed', tid: 'treasury_trust', emptyErr: /erp_shift_trust_customer_id_required/, missErr: /erp_shift_trust_customer_missing/, ledgerErr: /erp_shift_undeducted_trust_usage/ },
      ];
      for (const sm of srcMeta) {
        const wrongWt = sm.wtype === 'cashback' ? 'referral' : 'cashback';
        const tEmp = makeR7Ticket(`r7s_${sm.wtype}_emp`, `R7S-${sm.wtype}-EMP`, '', { [sm.field]: 1 });
        const tMis = makeR7Ticket(`r7s_${sm.wtype}_mis`, `R7S-${sm.wtype}-MIS`, 'ghost_r7_sql', { [sm.field]: 1 });
        const tNoL = makeR7Ticket(`r7s_${sm.wtype}_nol`, `R7S-${sm.wtype}-NOL`, 'cust_r7', { [sm.field]: 1 });
        const tOwn = makeR7Ticket(`r7s_${sm.wtype}_own`, `R7S-${sm.wtype}-OWN`, 'cust_r7', { [sm.field]: 1 });
        const tAmt = makeR7Ticket(`r7s_${sm.wtype}_amt`, `R7S-${sm.wtype}-AMT`, 'cust_r7', { [sm.field]: 1 });
        const tWtp = makeR7Ticket(`r7s_${sm.wtype}_wtp`, `R7S-${sm.wtype}-WTP`, 'cust_r7', { [sm.field]: 1 });
        for (const r of [tEmp, tMis, tNoL, tOwn, tAmt, tWtp]) insertFixture('tickets', r);
        const badRows = [
          { id: `u_${sm.wtype}_mis`, customerId: 'ghost_r7_sql', walletType: sm.wtype, type: 'redeemed', ticketId: tMis.id, orderNumber: tMis.ticketNumber, amount: 1 },
          { id: `u_${sm.wtype}_own`, customerId: 'cust_b', walletType: sm.wtype, type: 'redeemed', ticketId: tOwn.id, orderNumber: tOwn.ticketNumber, amount: 1 },
          { id: `u_${sm.wtype}_amt`, customerId: 'cust_r7', walletType: sm.wtype, type: 'redeemed', ticketId: tAmt.id, orderNumber: tAmt.ticketNumber, amount: 0.5 },
          { id: `u_${sm.wtype}_wtp`, customerId: 'cust_r7', walletType: wrongWt, type: 'redeemed', ticketId: tWtp.id, orderNumber: tWtp.ticketNumber, amount: 1 },
        ];
        psql(`UPDATE public.system_kv SET value = $j$${JSON.stringify([...badRows, ...kvR7Base])}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
        const snapLoop = snapR6All();

        expectSqlReject(() => tryDirectSqlCreditClose([tEmp], `shf_r7_${sm.wtype}_e`, { [sm.tid]: 1 }, 0.75, 0.25), sm.emptyErr, `${sm.wtype} empty customerId`);
        assert.equal(snapR6All(), snapLoop);
        expectSqlReject(() => tryDirectSqlCreditClose([tMis], `shf_r7_${sm.wtype}_m`, { [sm.tid]: 1 }, 0.75, 0.25), sm.missErr, `${sm.wtype} missing customerId`);
        assert.equal(snapR6All(), snapLoop);
        expectSqlReject(() => tryDirectSqlCreditClose([tNoL], `shf_r7_${sm.wtype}_n`, { [sm.tid]: 1 }, 0.75, 0.25), sm.ledgerErr, `${sm.wtype} missing ledger`);
        assert.equal(snapR6All(), snapLoop);
        expectSqlReject(() => tryDirectSqlCreditClose([tOwn], `shf_r7_${sm.wtype}_o`, { [sm.tid]: 1 }, 0.75, 0.25), sm.ledgerErr, `${sm.wtype} wrong owner`);
        assert.equal(snapR6All(), snapLoop);
        expectSqlReject(() => tryDirectSqlCreditClose([tAmt], `shf_r7_${sm.wtype}_a`, { [sm.tid]: 1 }, 0.75, 0.25), sm.ledgerErr, `${sm.wtype} wrong amount`);
        assert.equal(snapR6All(), snapLoop);
        expectSqlReject(() => tryDirectSqlCreditClose([tWtp], `shf_r7_${sm.wtype}_w`, { [sm.tid]: 1 }, 0.75, 0.25), sm.ledgerErr, `${sm.wtype} wrong walletType`);
        assert.equal(snapR6All(), snapLoop);

        psql(`
          DELETE FROM public.tickets WHERE id LIKE 'r7s_${sm.wtype}_%';
          UPDATE public.system_kv SET value = $j$${JSON.stringify(kvR7Base)}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');
        `);
      }

      // c) Reused movement ID AND ambiguous legacy untagged entry in direct SQL RPC
      const tDupA = makeR7Ticket('r7_dup_a', 'R7-DUP-A', 'cust_r7', { cashbackUsed: 1 });
      const tDupB = makeR7Ticket('r7_dup_b', 'R7-DUP-B', 'cust_r7', { cashbackUsed: 1 });
      const tAmb1 = makeR7Ticket('r7_amb_1', 'R7-AMB-NUM', 'cust_r7', { cashbackUsed: 1 });
      const tAmb2 = makeR7Ticket('r7_amb_2', 'R7-AMB-NUM', 'cust_r7', { cashbackUsed: 1 });
      for (const r of [tDupA, tDupB, tAmb1, tAmb2]) insertFixture('tickets', r);
      const dupAndAmbRows = [
        { id: 'u_sql_dup_id', customerId: 'cust_r7', walletType: 'cashback', type: 'redeemed', ticketId: 'r7_dup_a', orderNumber: 'R7-DUP-A', amount: 1 },
        { id: 'u_sql_dup_id', customerId: 'cust_r7', walletType: 'cashback', type: 'redeemed', ticketId: 'r7_dup_b', orderNumber: 'R7-DUP-B', amount: 1 },
        { id: 'u_sql_amb_leg', customerId: 'cust_r7', walletType: 'cashback', type: 'redeemed', orderNumber: 'R7-AMB-NUM', amount: 1 },
      ];
      psql(`UPDATE public.system_kv SET value = $j$${JSON.stringify([...dupAndAmbRows, ...kvR7Base])}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
      const snapDupAmb = snapR6All();
      expectSqlReject(() => tryDirectSqlCreditClose([tDupA, tDupB], 'shf_r7_dup', { treasury_cashback: 2 }, 1.5, 0.5), /erp_shift_credit_ledger_reused/, 'SQL blocks reused ledger row ID across batch');
      assert.equal(snapR6All(), snapDupAmb);
      expectSqlReject(() => tryDirectSqlCreditClose([tAmb1], 'shf_r7_amb', { treasury_cashback: 1 }, 0.75, 0.25), /erp_shift_credit_ambiguous_legacy/, 'SQL rejects ambiguous untagged legacy row with colliding ticketNumber');
      assert.equal(snapR6All(), snapDupAmb);
      psql(`
        DELETE FROM public.tickets WHERE id IN ('r7_dup_a', 'r7_dup_b', 'r7_amb_1', 'r7_amb_2');
        UPDATE public.system_kv SET value = $j$${JSON.stringify(kvR7Base)}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');
      `);

      // d) Mixed payment (cashback 2 + referral 3 + trust 5 = 10; goods 7, profit 3):
      //    missing referral proof rejects atomically in SQL + service; full proof succeeds + reloads cleanly!
      const tMix = makeR7Ticket('r7_mix_sql', 'R7-MIX-SQL', 'cust_r7', {
        cashbackUsed: 2,
        referralBalanceUsed: 3,
        accountBalanceUsed: 5,
        totalProductsAmount: 10,
        totalCostAmount: 7,
        netProfit: 3,
        totalProfitMargin: 3,
      });
      insertFixture('tickets', tMix);
      const mixProofCbTr = [
        { id: 'u_sql_mix_cb', customerId: 'cust_r7', walletType: 'cashback', type: 'redeemed', ticketId: 'r7_mix_sql', orderNumber: 'R7-MIX-SQL', amount: 2 },
        { id: 'u_sql_mix_tr', customerId: 'cust_r7', walletType: 'account_balance', type: 'redeemed', ticketId: 'r7_mix_sql', orderNumber: 'R7-MIX-SQL', amount: 5 },
      ];
      psql(`UPDATE public.system_kv SET value = $j$${JSON.stringify([...mixProofCbTr, ...kvR7Base])}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
      const snapMixReject = snapR6All();
      expectSqlReject(
        () => tryDirectSqlCreditClose([tMix], 'shf_r7_mix_bad', { treasury_cashback: 2, treasury_referrals: 3, treasury_trust: 5 }, 7, 3),
        /erp_shift_credit_ledger_missing/,
        'Mixed payment missing referral proof rejected in SQL'
      );
      assert.equal(snapR6All(), snapMixReject);

      // Now add referral proof + valid single cashback(1) & referral(1) tickets and close via service + reload!
      const tSingleCbOk = makeR7Ticket('r7_cb_ok', 'R7-CB-OK', 'cust_r7', { cashbackUsed: 1 });
      const tSingleRfOk = makeR7Ticket('r7_rf_ok', 'R7-RF-OK', 'cust_r7', { referralBalanceUsed: 1 });
      insertFixture('tickets', tSingleCbOk);
      insertFixture('tickets', tSingleRfOk);
      const fullProofs = [
        ...mixProofCbTr,
        { id: 'u_sql_mix_rf', customerId: 'cust_r7', walletType: 'referral', type: 'redeemed', ticketId: 'r7_mix_sql', orderNumber: 'R7-MIX-SQL', amount: 3 },
        { id: 'u_sql_cb1_ok', customerId: 'cust_r7', walletType: 'cashback', type: 'redeemed', ticketId: 'r7_cb_ok', orderNumber: 'R7-CB-OK', amount: 1 },
        { id: 'u_sql_rf1_ok', customerId: 'cust_r7', walletType: 'referral', type: 'redeemed', ticketId: 'r7_rf_ok', orderNumber: 'R7-RF-OK', amount: 1 },
      ];
      psql(`UPDATE public.system_kv SET value = $j$${JSON.stringify([...fullProofs, ...kvR7Base])}$j$::jsonb WHERE key IN ('cashback', 'nzm_jkr_cashback');`);
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();

      const r7UntouchedCheckSql = `
        SELECT jsonb_build_object(
          'cust_b', (SELECT data FROM public.customers WHERE id = 'cust_b'),
          'dealer', (SELECT data FROM public.dealers WHERE id = 'dlr_ctrl'),
          'op_unrel', (SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'op_unrelated')
        )::text;
      `;
      const r7UntouchedPre = psql(r7UntouchedCheckSql).trim();
      const r7ProfPre = Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim());
      const r7VaultPre = Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim());

      const r7PlanOk = db.getShiftDistributionPlan(['r7_mix_sql', 'r7_cb_ok', 'r7_rf_ok']);
      const r7CloseOk = db.closeDistributedShift(
        { id: 'shf_r7_all_ok', ticketIds: ['r7_mix_sql', 'r7_cb_ok', 'r7_rf_ok'], expectedPlan: r7PlanOk.signature },
        { id: 'usr_admin', role: 'admin', fullName: 'Admin' }
      );
      assert.equal(r7CloseOk.success, true, r7CloseOk.message);
      await db.flushFinancialChanges();
      readSnapshot = undefined;
      await supabaseStorage.resetAndHydrate();
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_cashback';").trim()), 15.29); // 18.29 - (2 + 1)
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_referrals';").trim()), 46); // 50 - (3 + 1)
      assert.equal(Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_trust';").trim()), 95); // 100 - 5
      assert.equal(Math.round((Number(psql("SELECT (data->>'balance')::numeric FROM public.store_wallets WHERE id = 'treasury_profits';").trim()) - r7ProfPre) * 100) / 100, 3.5);
      assert.equal(Math.round((Number(psql("SELECT coalesce(sum(case when data->>'type' = 'cash_in' then (data->>'amount')::numeric else -(data->>'amount')::numeric end), 0) FROM public.safe_transactions;").trim()) - r7VaultPre) * 100) / 100, 8.5);
      assert.equal(db.getTicketById('r7_mix_sql')?.shiftSettlementId, 'shf_r7_all_ok');
      assert.equal(db.getTicketById('r7_cb_ok')?.shiftSettlementId, 'shf_r7_all_ok');
      assert.equal(db.getTicketById('r7_rf_ok')?.shiftSettlementId, 'shf_r7_all_ok');
      assert.equal(psql(r7UntouchedCheckSql).trim(), r7UntouchedPre);
      pass('R7 SQL + Reload + Direct RPC (per-source identity/ledger proof for cashback, referral, trust, mixed payments, reuse, & legacy ambiguity)');
    },
  };
  const runCashier = createRequire(import.meta.url)('./test_phase1_ui_and_storage.cjs');
  await runCashier(sqlTransport);
  const receipt = JSON.parse(psql(`SELECT data FROM public.store_wallet_transactions
    WHERE data->>'walletId' = 'w_op_1' AND data->>'sourceType' = 'ticket' AND data->>'type' = 'deposit';`));
  assert.equal(receipt.amount, 47.18);
  assert.equal(receipt.walletNumberId, 'ln_1');
  assert.equal(Number(psql("SELECT value#>>'{0,products,0,availableQuantity}' FROM public.system_kv WHERE key = 'nzm_jkr_games_tree';")), 2);
  pass('Connected E2E (Cashier 53/43.94/6/0.53/2.53 -> Complete -> Reload -> Admin Shift Close + Untouched Matrix + Finding 4 Reload) passed');

  console.log(`\nALL ISOLATED SQL MIGRATION & CONCURRENCY TESTS PASSED: ${passed}`);
} finally {
  if (started) {
    execFileSync('podman', [...PODMAN, 'stop', '--ignore', CONTAINER], { stdio: 'ignore' });
  }
}
