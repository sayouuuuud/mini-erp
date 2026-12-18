// Independent Accounting Oracle & Deterministic Seeded Generator (Phase 3 — 3.15 & 3.16)
//
// ZERO application accounting formulas are imported or called for expected values.
// All monetary state is maintained in exact integer minor units (qirsh = EGP * 100),
// with integer micro-units (EGP * 10000) for fractional FIFO costs up to the
// documented rounding point.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const ROOT = path.resolve(process.cwd());
const cjsRequire = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 1. Pure Integer Money Helpers (independent of src/)
// ---------------------------------------------------------------------------
export const toQirsh = (egp: number): number => {
  const n = Number(egp);
  if (!Number.isFinite(n)) throw new Error(`Invalid money value: ${egp}`);
  return Math.round((n + Math.sign(n) * 1e-9) * 100);
};

export const fromQirsh = (q: number): number => Math.round(q) / 100;

/** Round integer micro-units (10000 = 1.00 EGP) to integer qirsh (100 = 1.00 EGP). */
export const roundMicroToQirsh = (micro: number): number => {
  const sign = micro < 0 ? -1 : 1;
  const abs = Math.abs(micro);
  return sign * Math.floor((abs + 50) / 100);
};

// ---------------------------------------------------------------------------
// 2. Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
export function createSeededRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 3. Oracle Types & State
// ---------------------------------------------------------------------------
export type OpType =
  | 'sale'
  | 'balance_use'
  | 'withdrawal'
  | 'cancel_withdrawal'
  | 'edit'
  | 'reservation'
  | 'transfer'
  | 'shift_close';

export interface OracleCustomer {
  id: string;
  code: string;
  name: string;
  phone: string;
  cashbackQ: number;
  referralQ: number;
  trustQ: number;
}

export interface OracleTicket {
  id: string;
  ticketNumber: string;
  customerId: string;
  status: 'new' | 'completed';
  isReservation: boolean;
  creditDeducted: boolean;
  shiftClosed: boolean;
  grossQ: number;
  receivedCashQ: number;
  costMicro: number;
  costRoundedQ: number;
  opexQ: number;
  cbUsedQ: number;
  refUsedQ: number;
  trustUsedQ: number;
  cbEarnedQ: number;
  refEarnedQ: number;
  profitQ: number;
  profitFundedQ: number;
  createdAt: string;
}

export interface OracleWithdrawal {
  id: string;
  customerId: string;
  walletType: 'cashback' | 'referral' | 'main';
  amountQ: number;
  cancelled: boolean;
}

export interface OracleSnapshot {
  mainVaultQ: number;
  operatingQ: number;
  treasuriesQ: {
    profits: number;
    cashback: number;
    referrals: number;
    trust: number;
    operating_expenses: number;
  };
  totalCashQ: number;
  systemWalletsQ: {
    w_profits: number;
    w_cashback: number;
    w_referrals: number;
    w_trust: number;
    w_operating_expenses: number;
  };
  reservedQ: {
    cashback: number;
    referrals: number;
    trust: number;
  };
  customers: Record<string, { cashbackQ: number; referralQ: number; trustQ: number }>;
}

export interface MismatchReport {
  seed: number;
  step: number;
  command: OpType | 'expected_rejection';
  input: Record<string, unknown>;
  previousState: OracleSnapshot;
  expected: OracleSnapshot;
  actual: OracleSnapshot;
  diffs: Array<{ path: string; expectedQ: number; actualQ: number; diffQ: number }>;
}

export class OracleMismatchError extends Error {
  public readonly report: MismatchReport;
  constructor(report: MismatchReport) {
    const first = report.diffs[0];
    super(
      `Oracle mismatch at seed=${report.seed} step=${report.step} cmd=${report.command}: ` +
        `${first?.path} expected=${first?.expectedQ}q (${fromQirsh(first?.expectedQ || 0)}) ` +
        `actual=${first?.actualQ}q (${fromQirsh(first?.actualQ || 0)}) diff=${first?.diffQ}q`
    );
    this.name = 'OracleMismatchError';
    this.report = report;
  }
}

export class IndependentAccountingOracle {
  public mainVaultQ: number;
  public operatingQ: number;
  public treasuriesQ: {
    profits: number;
    cashback: number;
    referrals: number;
    trust: number;
    operating_expenses: number;
  };
  public customers = new Map<string, OracleCustomer>();
  public tickets = new Map<string, OracleTicket>();
  public withdrawals = new Map<string, OracleWithdrawal>();
  public ticketOrder: string[] = [];
  public totalProfitTransferredQ = 0;

  constructor(init: {
    mainVaultQ: number;
    operatingQ: number;
    treasuriesQ: {
      profits: number;
      cashback: number;
      referrals: number;
      trust: number;
      operating_expenses: number;
    };
    customers: OracleCustomer[];
  }) {
    this.mainVaultQ = init.mainVaultQ;
    this.operatingQ = init.operatingQ;
    this.treasuriesQ = { ...init.treasuriesQ };
    for (const c of init.customers) {
      this.customers.set(c.id, { ...c });
    }
  }

  public getReservedQ(): { cashback: number; referrals: number; trust: number } {
    let cashback = 0;
    let referrals = 0;
    let trust = 0;
    for (const t of this.tickets.values()) {
      if (t.shiftClosed) continue;
      cashback += t.cbUsedQ;
      referrals += t.refUsedQ;
      if (!t.isReservation || t.creditDeducted) {
        trust += t.trustUsedQ;
      }
    }
    return { cashback, referrals, trust };
  }

  public getAvailableTreasuryQ(kind: 'cashback' | 'referrals' | 'trust'): number {
    const reserved = this.getReservedQ();
    return this.treasuriesQ[kind] - reserved[kind];
  }

  public getAvailableProfitBookQ(): number {
    let earned = 0;
    for (const t of this.tickets.values()) {
      if (t.status === 'completed') earned += t.profitQ;
    }
    return earned - this.totalProfitTransferredQ;
  }

  public getRemainingTicketProfitsQ(): Map<string, number> {
    const rem = new Map<string, number>();
    for (const id of this.ticketOrder) {
      const t = this.tickets.get(id)!;
      if (t.status === 'completed') {
        rem.set(id, Math.max(0, t.profitQ - t.profitFundedQ));
      } else {
        rem.set(id, 0);
      }
    }
    return rem;
  }

  public getSnapshot(): OracleSnapshot {
    const reservedQ = this.getReservedQ();
    let wCashback = 0;
    let wReferrals = 0;
    let wTrust = 0;
    const customersObj: Record<string, { cashbackQ: number; referralQ: number; trustQ: number }> = {};
    for (const [id, c] of this.customers.entries()) {
      wCashback += c.cashbackQ;
      wReferrals += c.referralQ;
      wTrust += c.trustQ;
      customersObj[id] = { cashbackQ: c.cashbackQ, referralQ: c.referralQ, trustQ: c.trustQ };
    }
    let wOpEx = 0;
    for (const t of this.tickets.values()) {
      if (t.status === 'completed') wOpEx += t.opexQ;
      // Pending reservation holds its collected deposit in w_trust until delivered
      if (t.isReservation && t.status !== 'completed') {
        wTrust += t.receivedCashQ;
      }
    }
    const wProfits = this.getAvailableProfitBookQ();
    const totalCashQ =
      this.mainVaultQ +
      this.operatingQ +
      this.treasuriesQ.profits +
      this.treasuriesQ.cashback +
      this.treasuriesQ.referrals +
      this.treasuriesQ.trust +
      this.treasuriesQ.operating_expenses;

    return {
      mainVaultQ: this.mainVaultQ,
      operatingQ: this.operatingQ,
      treasuriesQ: { ...this.treasuriesQ },
      totalCashQ,
      systemWalletsQ: {
        w_profits: wProfits,
        w_cashback: wCashback,
        w_referrals: wReferrals,
        w_trust: wTrust,
        w_operating_expenses: wOpEx,
      },
      reservedQ,
      customers: customersObj,
    };
  }

  /** Pure independent profit formula using integer micro-units until final qirsh rounding. */
  public static computeTicketEconomics(params: {
    grossQ: number;
    costMicro: number;
    opexQ: number;
    cbEarnedQ: number;
    refEarnedQ: number;
    cbUsedQ: number;
    refUsedQ: number;
    trustUsedQ: number;
    receivedCashQ: number;
  }) {
    const totalBalanceUsedQ = params.cbUsedQ + params.refUsedQ + params.trustUsedQ;
    const approvedPaidQ = Math.min(params.grossQ, params.receivedCashQ + totalBalanceUsedQ);
    const approvedPaidMicro = approvedPaidQ * 100;
    const profitMicro =
      approvedPaidMicro -
      params.costMicro -
      params.opexQ * 100 -
      params.cbEarnedQ * 100 -
      params.refEarnedQ * 100;
    const profitQ = roundMicroToQirsh(profitMicro);
    const costRoundedQ = roundMicroToQirsh(params.costMicro);
    return { approvedPaidQ, profitQ, costRoundedQ };
  }

  public applyCreateAndCompleteSale(t: {
    id: string;
    ticketNumber: string;
    customerId: string;
    grossQ: number;
    receivedCashQ: number;
    costMicro: number;
    opexQ: number;
    cbUsedQ: number;
    refUsedQ: number;
    trustUsedQ: number;
    cbEarnedQ: number;
    refEarnedQ: number;
    createdAt: string;
  }) {
    const cust = this.customers.get(t.customerId)!;
    const { profitQ, costRoundedQ } = IndependentAccountingOracle.computeTicketEconomics(t);

    // Deduct credit usages
    cust.cashbackQ -= t.cbUsedQ;
    cust.referralQ -= t.refUsedQ;
    cust.trustQ -= t.trustUsedQ;
    // Receive cash onto operating line
    this.operatingQ += t.receivedCashQ;
    // Earn new cashback on completion
    cust.cashbackQ += t.cbEarnedQ;

    this.tickets.set(t.id, {
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      status: 'completed',
      isReservation: false,
      creditDeducted: t.trustUsedQ > 0,
      shiftClosed: false,
      grossQ: t.grossQ,
      receivedCashQ: t.receivedCashQ,
      costMicro: t.costMicro,
      costRoundedQ,
      opexQ: t.opexQ,
      cbUsedQ: t.cbUsedQ,
      refUsedQ: t.refUsedQ,
      trustUsedQ: t.trustUsedQ,
      cbEarnedQ: t.cbEarnedQ,
      refEarnedQ: t.refEarnedQ,
      profitQ,
      profitFundedQ: 0,
      createdAt: t.createdAt,
    });
    this.ticketOrder.push(t.id);
    return { profitQ, costRoundedQ };
  }

  public applyCreateReservation(t: {
    id: string;
    ticketNumber: string;
    customerId: string;
    grossQ: number;
    receivedCashQ: number;
    costMicro: number;
    opexQ: number;
    trustUsedQ: number;
    cbEarnedQ: number;
    createdAt: string;
  }) {
    const { profitQ, costRoundedQ } = IndependentAccountingOracle.computeTicketEconomics({
      ...t,
      cbUsedQ: 0,
      refUsedQ: 0,
      refEarnedQ: 0,
    });
    // Reservation defers trust deduction & cashback earning until delivery,
    // while any cash collected immediately hits operating line.
    this.operatingQ += t.receivedCashQ;
    this.tickets.set(t.id, {
      id: t.id,
      ticketNumber: t.ticketNumber,
      customerId: t.customerId,
      status: 'new',
      isReservation: true,
      creditDeducted: false,
      shiftClosed: false,
      grossQ: t.grossQ,
      receivedCashQ: t.receivedCashQ,
      costMicro: t.costMicro,
      costRoundedQ,
      opexQ: t.opexQ,
      cbUsedQ: 0,
      refUsedQ: 0,
      trustUsedQ: t.trustUsedQ,
      cbEarnedQ: t.cbEarnedQ,
      refEarnedQ: 0,
      profitQ,
      profitFundedQ: 0,
      createdAt: t.createdAt,
    });
    this.ticketOrder.push(t.id);
    return { profitQ, costRoundedQ };
  }

  public applyDeliverReservation(ticketId: string) {
    const t = this.tickets.get(ticketId)!;
    const cust = this.customers.get(t.customerId)!;
    if (t.trustUsedQ > 0 && !t.creditDeducted) {
      cust.trustQ -= t.trustUsedQ;
      t.creditDeducted = true;
    }
    cust.cashbackQ += t.cbEarnedQ;
    t.status = 'completed';
  }

  public applyEditTicketReceiptAndProfit(ticketId: string, deltaCashQ: number) {
    const t = this.tickets.get(ticketId)!;
    t.grossQ += deltaCashQ;
    t.receivedCashQ += deltaCashQ;
    t.profitQ += deltaCashQ;
    this.operatingQ += deltaCashQ;
  }

  public applyWithdrawal(wd: { id: string; customerId: string; walletType: 'cashback' | 'referral' | 'main'; amountQ: number }) {
    const cust = this.customers.get(wd.customerId)!;
    if (wd.walletType === 'cashback') {
      cust.cashbackQ -= wd.amountQ;
      this.treasuriesQ.cashback -= wd.amountQ;
    } else if (wd.walletType === 'referral') {
      cust.referralQ -= wd.amountQ;
      this.treasuriesQ.referrals -= wd.amountQ;
    } else {
      cust.trustQ -= wd.amountQ;
      this.treasuriesQ.trust -= wd.amountQ;
    }
    this.withdrawals.set(wd.id, { ...wd, cancelled: false });
  }

  public applyCancelWithdrawal(id: string) {
    const wd = this.withdrawals.get(id)!;
    const cust = this.customers.get(wd.customerId)!;
    if (wd.walletType === 'cashback') {
      cust.cashbackQ += wd.amountQ;
      this.treasuriesQ.cashback += wd.amountQ;
    } else if (wd.walletType === 'referral') {
      cust.referralQ += wd.amountQ;
      this.treasuriesQ.referrals += wd.amountQ;
    } else {
      cust.trustQ += wd.amountQ;
      this.treasuriesQ.trust += wd.amountQ;
    }
    wd.cancelled = true;
  }

  public applyTransferProfitToMain(amountQ: number) {
    this.treasuriesQ.profits -= amountQ;
    this.mainVaultQ += amountQ;
    this.totalProfitTransferredQ += amountQ;

    let unpaid = amountQ;
    const ordered = [...this.tickets.values()].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    );
    for (const t of ordered) {
      if (unpaid <= 0) break;
      if (t.status !== 'completed') continue;
      const rem = Math.max(0, t.profitQ - t.profitFundedQ);
      const take = Math.min(unpaid, rem);
      if (take > 0) {
        t.profitFundedQ += take;
        unpaid -= take;
      }
    }
  }

  public applyShiftClose(ticketIds: string[]) {
    for (const id of ticketIds) {
      const t = this.tickets.get(id)!;
      // Sources: operating line cash + credit treasuries
      this.operatingQ -= t.receivedCashQ;
      this.treasuriesQ.cashback -= t.cbUsedQ;
      this.treasuriesQ.referrals -= t.refUsedQ;
      this.treasuriesQ.trust -= t.trustUsedQ;

      // Destinations: main vault goods cost + signed remaining profit (losses stay negative!) + opex + new cashback + new referral
      const remainingProfitForClose = t.profitQ - t.profitFundedQ;
      this.mainVaultQ += t.costRoundedQ;
      this.treasuriesQ.profits += remainingProfitForClose;
      this.treasuriesQ.operating_expenses += t.opexQ;
      this.treasuriesQ.cashback += t.cbEarnedQ;
      this.treasuriesQ.referrals += t.refEarnedQ;

      t.shiftClosed = true;
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Snapshot Reader from Real db + Diff Comparator
// ---------------------------------------------------------------------------
export function readActualSnapshot(db: any, customerIds: string[], calculateReserved: (tickets: any[]) => any): OracleSnapshot {
  const wallets = db.getStoreWallets();
  const getW = (id: string) => toQirsh(wallets.find((w: any) => w.id === id)?.balance ?? 0);
  const mainVaultQ = toQirsh(db.getMainVaultSummary().balanceEGP);
  const operatingQ = getW('op_oracle_wallet');
  const treasuriesQ = {
    profits: getW('treasury_profits'),
    cashback: getW('treasury_cashback'),
    referrals: getW('treasury_referrals'),
    trust: getW('treasury_trust'),
    operating_expenses: getW('treasury_operating_expenses'),
  };
  const totalCashQ =
    mainVaultQ +
    operatingQ +
    treasuriesQ.profits +
    treasuriesQ.cashback +
    treasuriesQ.referrals +
    treasuriesQ.trust +
    treasuriesQ.operating_expenses;

  const systemWalletsQ = {
    w_profits: getW('w_profits'),
    w_cashback: getW('w_cashback'),
    w_referrals: getW('w_referrals'),
    w_trust: getW('w_trust'),
    w_operating_expenses: getW('w_operating_expenses'),
  };

  const resRaw = calculateReserved(db.getTickets());
  const reservedQ = {
    cashback: toQirsh(resRaw.cashback || 0),
    referrals: toQirsh(resRaw.referrals || 0),
    trust: toQirsh(resRaw.trust || 0),
  };

  const customers: Record<string, { cashbackQ: number; referralQ: number; trustQ: number }> = {};
  for (const id of customerIds) {
    const c = db.getCustomerById(id);
    customers[id] = {
      cashbackQ: toQirsh(c?.cashbackBalance ?? 0),
      referralQ: toQirsh(c?.referralWalletBalance ?? 0),
      trustQ: toQirsh(c?.accountBalance ?? c?.balance ?? 0),
    };
  }

  return { mainVaultQ, operatingQ, treasuriesQ, totalCashQ, systemWalletsQ, reservedQ, customers };
}

export function diffSnapshots(expected: OracleSnapshot, actual: OracleSnapshot) {
  const diffs: Array<{ path: string; expectedQ: number; actualQ: number; diffQ: number }> = [];
  const cmp = (p: string, e: number, a: number) => {
    if (e !== a) diffs.push({ path: p, expectedQ: e, actualQ: a, diffQ: a - e });
  };
  cmp('mainVaultQ', expected.mainVaultQ, actual.mainVaultQ);
  cmp('operatingQ', expected.operatingQ, actual.operatingQ);
  cmp('totalCashQ', expected.totalCashQ, actual.totalCashQ);
  for (const k of ['profits', 'cashback', 'referrals', 'trust', 'operating_expenses'] as const) {
    cmp(`treasuriesQ.${k}`, expected.treasuriesQ[k], actual.treasuriesQ[k]);
  }
  for (const k of ['w_profits', 'w_cashback', 'w_referrals', 'w_trust', 'w_operating_expenses'] as const) {
    cmp(`systemWalletsQ.${k}`, expected.systemWalletsQ[k], actual.systemWalletsQ[k]);
  }
  for (const k of ['cashback', 'referrals', 'trust'] as const) {
    cmp(`reservedQ.${k}`, expected.reservedQ[k], actual.reservedQ[k]);
  }
  for (const id of Object.keys(expected.customers)) {
    const ec = expected.customers[id];
    const ac = actual.customers[id];
    cmp(`customers.${id}.cashbackQ`, ec.cashbackQ, ac.cashbackQ);
    cmp(`customers.${id}.referralQ`, ec.referralQ, ac.referralQ);
    cmp(`customers.${id}.trustQ`, ec.trustQ, ac.trustQ);
  }
  return diffs;
}

// ---------------------------------------------------------------------------
// 5. Isolated In-Memory Supabase Harness (reusable across 3.15 & 3.16)
// ---------------------------------------------------------------------------
let cachedBundleOutfile = '';

async function ensureBundle() {
  if (cachedBundleOutfile && fs.existsSync(cachedBundleOutfile)) return cachedBundleOutfile;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-oracle-'));
  cachedBundleOutfile = path.join(dir, 'oracle_bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: `
        export { db } from './src/database/db';
        export { supabaseStorage } from './src/database/supabaseStorage';
        export { initialSettings } from './src/database/seedData';
        export { TREASURIES, treasuryWallet, calculateReservedTreasuryBalances } from './src/services/shiftDistribution';
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: cachedBundleOutfile,
    logLevel: 'silent',
    plugins: [
      {
        name: 'mock-supabase-oracle',
        setup(b) {
          b.onResolve({ filter: /lib\/supabase$/ }, () => ({ path: 'supa', namespace: 'mock' }));
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `module.exports = { get supabase() { return globalThis.__p3OracleTransport; } };`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  return cachedBundleOutfile;
}

function fastDeepClone<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    const n = v.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = fastDeepClone(v[i]);
    return out as unknown as T;
  }
  if (v instanceof Date) return new Date(v.getTime()) as unknown as T;
  if (v instanceof Map) {
    const m = new Map();
    for (const [k, val] of v) m.set(k, fastDeepClone(val));
    return m as unknown as T;
  }
  if (v instanceof Set) {
    const s = new Set();
    for (const val of v) s.add(fastDeepClone(val));
    return s as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const k in v as Record<string, unknown>) {
    if (Object.prototype.hasOwnProperty.call(v, k)) {
      out[k] = fastDeepClone((v as Record<string, unknown>)[k]);
    }
  }
  return out as T;
}

function createTransport(seed: { tables: Map<string, any[]>; kv: Map<string, any> }) {
  const tables = new Map<string, any[]>();
  for (const [k, v] of seed.tables.entries()) tables.set(k, fastDeepClone(v));
  const kv = new Map<string, any>();
  for (const [k, v] of seed.kv.entries()) kv.set(k, fastDeepClone(v));

  const makeQuery = (table: string) => {
    const state = { filters: [] as Array<(r: any) => boolean>, isSingle: false, isMaybeSingle: false, start: 0, end: undefined as number | undefined };
    const exec = async () => {
      if (table === 'system_kv') {
        let rows = [...kv.entries()].map(([key, value]) => ({
          key,
          value,
          updated_at: '2026-12-18T10:00:00.000Z',
        }));
        for (const f of state.filters) rows = rows.filter(f);
        if (state.isSingle || state.isMaybeSingle) return { data: rows[0] ? fastDeepClone(rows[0]) : null, error: null };
        return { data: fastDeepClone(rows.slice(state.start, state.end)), error: null };
      }
      const raw = tables.get(table) || [];
      let rows = state.filters.length > 0 ? raw.filter((r) => state.filters.every((f) => f(r))) : raw;
      if (state.isSingle || state.isMaybeSingle) return { data: rows[0] ? fastDeepClone(rows[0]) : null, error: null };
      return { data: fastDeepClone(rows.slice(state.start, state.end)), error: null };
    };
    const q: any = {
      select() { return q; },
      eq(col: string, val: any) { state.filters.push((r) => r[col] === val); return q; },
      in(col: string, vals: any[]) { state.filters.push((r) => vals.includes(r[col])); return q; },
      neq(col: string, val: any) { state.filters.push((r) => r[col] !== val); return q; },
      order() { return q; },
      limit() { return q; },
      range(from: number, to: number) { state.start = from; state.end = to + 1; return q; },
      single() { state.isSingle = true; return exec(); },
      maybeSingle() { state.isMaybeSingle = true; return exec(); },
      upsert: async (payload: any) => {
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
        const delFilters: Array<(r: any) => boolean> = [];
        const dq: any = {
          eq(col: string, val: any) { delFilters.push((r) => r[col] === val); return dq; },
          in(col: string, vals: any[]) { delFilters.push((r) => vals.includes(r[col])); return dq; },
          then(resolve: any) {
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
      then(resolve: any, reject: any) { return exec().then(resolve, reject); },
    };
    return q;
  };

  return {
    from: (table: string) => makeQuery(table),
    rpc: async (_fnName: string, args: any) => {
      for (const c of (args && args.p_changes) || []) {
        if (c.table === 'system_kv') {
          if (c.after === null) kv.delete(c.id);
          else kv.set(c.id, structuredClone(c.after));
          continue;
        }
        const cur = tables.get(c.table) || [];
        const idx = cur.findIndex((r) => r.id === c.id);
        if (c.after === null) { if (idx >= 0) cur.splice(idx, 1); }
        else if (idx >= 0) cur[idx] = { id: c.id, data: structuredClone(c.after) };
        else cur.push({ id: c.id, data: structuredClone(c.after) });
        tables.set(c.table, cur);
      }
      return { data: { committedAt: '2026-12-18T12:00:00.000Z' }, error: null };
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'tok_oracle' } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => {},
    },
    __tables: tables,
    __kv: kv,
  };
}

// ---------------------------------------------------------------------------
// 6. Endurance Simulation Runner (reused by 3.15 [500 steps] & 3.16 [10,000 steps])
// ---------------------------------------------------------------------------
export interface SimulationConfig {
  seed: number;
  steps: number;
  rehydrateOnShiftClose?: boolean;
  /** Rehydrate every N shift closes (defaults to 1 = every shift close). */
  rehydrateEveryNShifts?: number;
  /** Progress callback fired periodically. */
  onProgress?: (step: number, totalSteps: number, elapsedMs: number) => void;
  /** Optional sabotage hook for mutation testing (never touches production files). */
  sabotage?: (ctx: { step: number; command: OpType | 'expected_rejection'; db: any; oracle: IndependentAccountingOracle }) => void;
}

export interface SimulationResult {
  seed: number;
  stepsExecuted: number;
  skipped: number;
  expectedRejections: number;
  rehydrationsVerified: number;
  opsByType: Record<OpType, number>;
  finalSnapshot: OracleSnapshot;
  traceDigest: string;
}

const ADMIN_USER = { id: 'usr_admin_oracle', name: 'أدمن المرجع', fullName: 'أدمن المرجع', role: 'admin' };
const CASHIER_USER = { id: 'usr_cashier_oracle', name: 'كاشير المرجع', fullName: 'كاشير المرجع', role: 'cashier' };

export async function runEnduranceSimulation(config: SimulationConfig): Promise<SimulationResult> {
  const prevStructuredClone = globalThis.structuredClone;
  (globalThis as any).structuredClone = fastDeepClone;
  const simStartMs = Date.now();
  try {
    return await runEnduranceSimulationInner(config, simStartMs);
  } finally {
    globalThis.structuredClone = prevStructuredClone;
  }
}

async function runEnduranceSimulationInner(config: SimulationConfig, simStartMs: number): Promise<SimulationResult> {
  const outfile = await ensureBundle();
  const rng = createSeededRng(config.seed);

  const initCustomers: OracleCustomer[] = [
    { id: 'cust_o0', code: 'C-O0', name: 'عميل مرجع 0', phone: '+201090000000', cashbackQ: 15000, referralQ: 15000, trustQ: 20000 },
    { id: 'cust_o1', code: 'C-O1', name: 'عميل مرجع 1', phone: '+201090000001', cashbackQ: 15000, referralQ: 15000, trustQ: 20000 },
    { id: 'cust_o2', code: 'C-O2', name: 'عميل مرجع 2', phone: '+201090000002', cashbackQ: 15000, referralQ: 15000, trustQ: 20000 },
    { id: 'cust_o3', code: 'C-O3', name: 'عميل مرجع 3', phone: '+201090000003', cashbackQ: 15000, referralQ: 15000, trustQ: 20000 },
    // Control bystander customer (never targeted by mutations; must remain strictly untouched!)
    { id: 'cust_ctrl', code: 'C-CTRL', name: 'عميل ضابط ثابت', phone: '+201090000099', cashbackQ: 7777, referralQ: 8888, trustQ: 9999 },
  ];
  const customerIds = initCustomers.map((c) => c.id);
  const activeCustomerIds = ['cust_o0', 'cust_o1', 'cust_o2', 'cust_o3'];

  const totalInitCbQ = initCustomers.reduce((s, c) => s + c.cashbackQ, 0);
  const totalInitRefQ = initCustomers.reduce((s, c) => s + c.referralQ, 0);
  const totalInitTrustQ = initCustomers.reduce((s, c) => s + c.trustQ, 0);

  const oracle = new IndependentAccountingOracle({
    mainVaultQ: 100000, // 1000.00 EGP
    operatingQ: 0,
    treasuriesQ: {
      profits: 0,
      cashback: totalInitCbQ + 20000,
      referrals: totalInitRefQ + 20000,
      trust: totalInitTrustQ + 20000,
      operating_expenses: 5000,
    },
    customers: initCustomers,
  });

  // Load clean isolated db module
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, String(v)),
    removeItem: (k: string) => mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
  (globalThis as any).CustomEvent = class {
    type: string; detail: any;
    constructor(type: string, o?: any) { this.type = type; this.detail = o?.detail; }
  };
  (globalThis as any).Event = class {
    type: string;
    constructor(type: string) { this.type = type; }
  };
  (globalThis as any).window = {
    localStorage: (globalThis as any).localStorage,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  delete cjsRequire.cache[cjsRequire.resolve(outfile)];
  const mod = cjsRequire(outfile);
  const { db, supabaseStorage, initialSettings, TREASURIES, treasuryWallet, calculateReservedTreasuryBalances } = mod;

  const operatingWallet = {
    id: 'op_oracle_wallet',
    name: 'محفظة استقبال المرجع',
    type: 'operating',
    provider: 'vodafone_cash',
    currency: 'EGP',
    balance: 0,
    totalReceived: 0,
    totalSent: 0,
    status: 'active',
    numbers: [
      {
        id: 'op_oracle_line_1',
        phoneNumber: '01099990001',
        ownerName: 'خط استقبال المرجع',
        currentBalance: 0,
        dailyLimit: 99999999,
        monthlyLimit: 99999999,
        dailyReceived: 0,
        monthlyReceived: 0,
        totalReceived: 0,
        dailySent: 0,
        monthlySent: 0,
        totalSent: 0,
        status: 'active',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const treasuryWallets = TREASURIES.map((def: any) => {
    const q = oracle.treasuriesQ[def.kind as keyof typeof oracle.treasuriesQ];
    const bal = fromQirsh(q);
    return {
      ...treasuryWallet(def.kind),
      balance: bal,
      totalReceived: bal,
      totalSent: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      name: def.name,
    };
  });

  const dbCustomers = initCustomers.map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    phone: c.phone,
    profileType: 'regular',
    source: 'whatsapp',
    status: 'active',
    isFrozen: false,
    cashbackRate: 0,
    cashbackBalance: fromQirsh(c.cashbackQ),
    totalCashbackEarned: fromQirsh(c.cashbackQ),
    referralWalletBalance: fromQirsh(c.referralQ),
    totalReferralCommissionEarned: fromQirsh(c.referralQ),
    accountBalance: fromQirsh(c.trustQ),
    balance: fromQirsh(c.trustQ),
    totalSpent: 0,
    totalOrders: 0,
    referralCode: `REF-${c.code}`,
    isArchived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }));

  const openingUnified = initCustomers.flatMap((c) => [
    {
      id: `u_open_cb_${c.id}`,
      customerId: c.id,
      walletType: 'cashback',
      type: 'earned',
      amount: fromQirsh(c.cashbackQ),
      balanceAfter: fromQirsh(c.cashbackQ),
      operationName: 'رصيد افتتاحي كاش باك',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: `u_open_ref_${c.id}`,
      customerId: c.id,
      walletType: 'referral',
      type: 'commission',
      amount: fromQirsh(c.referralQ),
      balanceAfter: fromQirsh(c.referralQ),
      operationName: 'رصيد افتتاحي إحالات',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ]);

  const openingSwTxs = treasuryWallets.map((w: any) => ({
    id: `stx_open_${w.id}`,
    walletId: w.id,
    walletName: w.name,
    type: 'deposit',
    amount: w.balance,
    currency: 'EGP',
    balanceBefore: 0,
    balanceAfter: w.balance,
    description: 'رصيد افتتاحي',
    sourceType: 'manual_adjustment',
    referenceNumber: `OPEN-${w.id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
  }));

  const tables = new Map<string, any[]>([
    ['users', []],
    ['customers', dbCustomers.map((c) => ({ id: c.id, data: c }))],
    ['dealers', []],
    ['tickets', []],
    ['dealer_tickets', []],
    ['store_wallets', [operatingWallet, ...treasuryWallets].map((w: any) => ({ id: w.id, data: w }))],
    ['dealer_wallets', []],
    ['store_wallet_transactions', openingSwTxs.map((tx: any) => ({ id: tx.id, data: tx }))],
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
    ['expenses', []],
  ]);

  const kv = new Map<string, any>([
    ['nzm_jkr_settings', { ...initialSettings, companyName: 'Oracle Test', currency: 'EGP', vaultInitialBalance: fromQirsh(oracle.mainVaultQ), cashbackRate: 0, referralCommissionPercent: 0 }],
    ['nzm_jkr_cashback', openingUnified],
    ['nzm_jkr_dealer_tx', []],
    ['nzm_jkr_customer_transactions', []],
    ['nzm_jkr_balance_withdrawals', []],
    ['nzm_jkr_games_tree', []],
    ['nzm_jkr_first_shipping_game_tree', []],
    ['nzm_jkr_exchange_rate', { rateUSD_EGP: 50, fixedCostPerOrderEGP: 0, monthlyBreakEvenTargetOrders: 1500 }],
    ['nzm_jkr_central_pricing_config_v3', {
      id: 'cfg', version: 1, rateUSD_EGP: 50, defaultProfitMarginPercent: 10,
      fixedCostMode: 'manual', manualFixedCostEGP: 0, monthlyBreakEvenTargetOrders: 1500,
      cashbackPercent: 0, referralPercent: 0, reservePercent: 0, developmentPercent: 0, offersPercent: 0,
    }],
    ['nzm_jkr_receipt_counters', {}],
  ]);

  const transport = createTransport({ tables, kv });
  (globalThis as any).__p3OracleTransport = transport;
  await supabaseStorage.resetAndHydrate();

  const opsByType: Record<OpType, number> = {
    sale: 0,
    balance_use: 0,
    withdrawal: 0,
    cancel_withdrawal: 0,
    edit: 0,
    reservation: 0,
    transfer: 0,
    shift_close: 0,
  };
  let skipped = 0;
  let expectedRejections = 0;
  let rehydrationsVerified = 0;
  let traceHash = 2166136261;
  const mixTrace = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      traceHash ^= s.charCodeAt(i);
      traceHash = Math.imul(traceHash, 16777619) >>> 0;
    }
  };

  // Suppress live audit notifications during bulk endurance loop (does NOT touch accounting paths)
  db.liveAuditSuppressDepth = (db.liveAuditSuppressDepth || 0) + 1;

  // Deterministic timestamp helper (strictly monotonic ISO timestamps in Cairo day)
  const baseEpochMs = Date.parse('2026-12-18T00:00:00.000Z');
  const stepIso = (step: number) => new Date(baseEpochMs + (step + 1) * 1000).toISOString();

  // Pre-validated fractional cost table (micro-units) so fractional FIFO precision is exercised
  // Note: for exact conservation, round(cost) + round(gross - cost - opex - cb) === gross
  const saleTemplates = [
    // Reference sale from PLAN.md: 53.00 gross, 43.9425 cost, 6.00 opex, 0.53 cb -> 2.53 profit
    { grossQ: 5300, costMicro: 439425, opexQ: 600, cbEarnedQ: 53 },
    // Clean fractional: 100.00 gross, 72.3425 cost, 5.00 opex, 1.00 cb -> 21.66 profit (72.34 + 21.66 + 5 + 1 = 100.00)
    { grossQ: 10000, costMicro: 723425, opexQ: 500, cbEarnedQ: 100 },
    // Clean fractional: 80.00 gross, 58.1275 cost, 4.00 opex, 0.80 cb -> 17.07 profit (58.13 + 17.07 + 4 + 0.80 = 80.00)
    { grossQ: 8000, costMicro: 581275, opexQ: 400, cbEarnedQ: 80 },
    // Integer: 60.00 gross, 42.0000 cost, 3.00 opex, 1.20 cb -> 13.80 profit
    { grossQ: 6000, costMicro: 420000, opexQ: 300, cbEarnedQ: 120 },
  ];

  const pickCustomer = () => {
    const id = activeCustomerIds[Math.floor(rng() * activeCustomerIds.length)];
    return oracle.customers.get(id)!;
  };

  const executeSale = (step: number, useBalance: boolean) => {
    const cust = pickCustomer();
    const tpl = saleTemplates[Math.floor(rng() * saleTemplates.length)];
    let cbUsedQ = 0;
    let refUsedQ = 0;
    let trustUsedQ = 0;

    if (useBalance) {
      const choices: Array<'cashback' | 'referral' | 'trust'> = ['cashback', 'referral', 'trust'];
      const chosen = choices[Math.floor(rng() * choices.length)];
      const custAvailQ = chosen === 'cashback' ? cust.cashbackQ : chosen === 'referral' ? cust.referralQ : cust.trustQ;
      const treasAvailQ = oracle.getAvailableTreasuryQ(chosen);
      const maxUseQ = Math.min(custAvailQ, treasAvailQ, tpl.grossQ - 500);
      if (maxUseQ >= 100) {
        const useQ = 100 + Math.floor(rng() * (maxUseQ - 100));
        if (chosen === 'cashback') cbUsedQ = useQ;
        else if (chosen === 'referral') refUsedQ = useQ;
        else trustUsedQ = useQ;
      }
    }

    const totalUsedQ = cbUsedQ + refUsedQ + trustUsedQ;
    const receivedCashQ = tpl.grossQ - totalUsedQ;
    const createdAt = stepIso(step);
    const tktId = `tkt_o_${config.seed}_${step}`;
    const tktNum = `JKR-O-${step}`;

    // 1) Oracle update (pure integer math)
    const { profitQ } = oracle.applyCreateAndCompleteSale({
      id: tktId,
      ticketNumber: tktNum,
      customerId: cust.id,
      grossQ: tpl.grossQ,
      receivedCashQ,
      costMicro: tpl.costMicro,
      opexQ: tpl.opexQ,
      cbUsedQ,
      refUsedQ,
      trustUsedQ,
      cbEarnedQ: tpl.cbEarnedQ,
      refEarnedQ: 0,
      createdAt,
    });

    // 2) Real db execution
    if (cbUsedQ > 0) {
      const fc = db.getCustomerById(cust.id);
      fc.cashbackBalance = fromQirsh(toQirsh(fc.cashbackBalance) - cbUsedQ);
      db.saveCustomer(fc);
      db.addUnifiedWalletTransaction({
        customerId: cust.id,
        walletType: 'cashback',
        type: 'redeemed',
        amount: fromQirsh(cbUsedQ),
        operationName: `استخدام كاش باك #${tktNum}`,
        balanceAfter: fc.cashbackBalance,
        orderNumber: tktNum,
        ticketId: tktId,
      });
    }
    if (refUsedQ > 0) {
      const fc = db.getCustomerById(cust.id);
      fc.referralWalletBalance = fromQirsh(toQirsh(fc.referralWalletBalance) - refUsedQ);
      db.saveCustomer(fc);
      db.addUnifiedWalletTransaction({
        customerId: cust.id,
        walletType: 'referral',
        type: 'redeemed',
        amount: fromQirsh(refUsedQ),
        operationName: `استخدام إحالة #${tktNum}`,
        balanceAfter: fc.referralWalletBalance,
        orderNumber: tktNum,
        ticketId: tktId,
      });
    }
    if (trustUsedQ > 0) {
      const fc = db.getCustomerById(cust.id);
      const nextBal = fromQirsh(toQirsh(fc.accountBalance ?? fc.balance ?? 0) - trustUsedQ);
      fc.accountBalance = nextBal;
      fc.balance = nextBal;
      db.saveCustomer(fc);
      db.addUnifiedWalletTransaction({
        customerId: cust.id,
        walletType: 'account_balance',
        type: 'redeemed',
        amount: fromQirsh(trustUsedQ),
        operationName: `استخدام أمانة #${tktNum}`,
        balanceAfter: nextBal,
        orderNumber: tktNum,
        ticketId: tktId,
      });
    }

    db.saveTicket({
      id: tktId,
      ticketNumber: tktNum,
      department: 'customers',
      customerId: cust.id,
      customerName: cust.name,
      customerPhone: cust.phone,
      ticketType: 'regular',
      operationMode: 'direct',
      status: 'new',
      requiredAmount: fromQirsh(receivedCashQ),
      totalProductsAmount: fromQirsh(tpl.grossQ),
      receivedAmount: fromQirsh(receivedCashQ),
      totalCostAmount: tpl.costMicro / 10000,
      actualCostEGP: tpl.costMicro / 10000,
      fixedCostAmount: fromQirsh(tpl.opexQ),
      cashbackEarned: fromQirsh(tpl.cbEarnedQ),
      cashbackPercent: tpl.cbEarnedQ > 0 ? 1 : 0,
      referralCommissionEarned: 0,
      referralPercent: 0,
      cashbackUsed: fromQirsh(cbUsedQ),
      referralBalanceUsed: fromQirsh(refUsedQ),
      accountBalanceUsed: fromQirsh(trustUsedQ),
      creditDeducted: trustUsedQ > 0,
      netProfit: fromQirsh(profitQ),
      totalProfitMargin: fromQirsh(profitQ),
      stockDeducted: true,
      items: [],
      paymentWalletId: 'op_oracle_wallet',
      paymentWallet: 'محفظة استقبال المرجع',
      paymentWalletNumberId: 'op_oracle_line_1',
      createdAt,
    });

    if (receivedCashQ > 0) {
      const rec = db.recordWalletReceivingPayment(
        'op_oracle_wallet',
        'op_oracle_line_1',
        fromQirsh(receivedCashQ),
        tktNum,
        cust.name,
        ADMIN_USER,
        tktId
      );
      if (!rec.success) throw new Error(`Receiving payment failed at step ${step}: ${rec.message}`);
    }
    const comp = db.completeTopUpTicket(tktId, ADMIN_USER.fullName, true);
    if (!comp.success) throw new Error(`completeTopUpTicket failed at step ${step}: ${comp.message}`);

    const effectiveCmd: OpType = totalUsedQ > 0 ? 'balance_use' : 'sale';
    opsByType[effectiveCmd] += 1;
    return { command: effectiveCmd, input: { tktId, customerId: cust.id, grossQ: tpl.grossQ, cbUsedQ, refUsedQ, trustUsedQ, receivedCashQ } };
  };

  for (let step = 0; step < config.steps; step++) {
    const previousState = oracle.getSnapshot();
    const roll = rng();

    // Force periodic shift closes so treasuries stay well-funded and rehydration is checked regularly
    const openCompleted = [...oracle.tickets.values()].filter((t) => t.status === 'completed' && !t.shiftClosed);
    const pendingReservations = [...oracle.tickets.values()].filter((t) => t.isReservation && t.status === 'new');
    const activeWds = [...oracle.withdrawals.values()].filter((w) => !w.cancelled);
    const editableTickets = openCompleted.filter((t) => !t.isReservation && t.cbUsedQ === 0 && t.refUsedQ === 0 && t.trustUsedQ === 0 && t.receivedCashQ >= 2000);
    const transferableProfitQ = Math.min(oracle.treasuriesQ.profits, oracle.getAvailableProfitBookQ());

    let command: OpType | 'expected_rejection';
    let input: Record<string, unknown> = {};

    const canCloseShift = openCompleted.length > 0 && pendingReservations.length === 0;
    const forceShiftClose = canCloseShift && (openCompleted.length >= 20 || step === config.steps - 1);

    if (forceShiftClose || (roll >= 0.90 && canCloseShift)) {
      // 8) shift_close
      command = 'shift_close';
      const ids = openCompleted.map((t) => t.id);
      const shiftId = `shf_o_${config.seed}_${step}`;
      input = { shiftId, ticketCount: ids.length, ticketIds: ids };

      const plan = db.getShiftDistributionPlan(ids);
      const res = db.closeDistributedShift({ id: shiftId, ticketIds: ids, expectedPlan: plan.signature, notes: `وردية ${step}` }, ADMIN_USER);
      if (!res.success) throw new Error(`closeDistributedShift failed at step ${step}: ${res.message}`);

      oracle.applyShiftClose(ids);
      opsByType.shift_close += 1;

      if (config.rehydrateOnShiftClose !== false) {
        const everyN = Math.max(1, config.rehydrateEveryNShifts || 1);
        const isLastStep = step === config.steps - 1;
        if (opsByType.shift_close % everyN === 0 || isLastStep) {
          await supabaseStorage.flush();
          await supabaseStorage.resetAndHydrate();
          rehydrationsVerified += 1;
        }
      }
    } else if (roll < 0.08) {
      // Deliberate expected rejection (must NOT mutate any account!)
      command = 'expected_rejection';
      const cust = pickCustomer();
      const kindRoll = Math.floor(rng() * 3);
      if (kindRoll === 0) {
        // Overdraft withdrawal
        const badAmt = fromQirsh(cust.cashbackQ + 5000);
        input = { reason: 'overdraft_withdrawal', customerId: cust.id, amount: badAmt };
        const rej = db.recordBalanceWithdrawal(
          {
            id: `WD-REJ-${step}`,
            partyType: 'customer',
            partyId: cust.id,
            partyCode: cust.code,
            partyName: cust.name,
            partyPhone: cust.phone,
            totalAmount: badAmt,
            recordedBy: ADMIN_USER.name,
            createdAt: stepIso(step),
            status: 'completed',
            items: [{ id: `it_rej_${step}`, walletType: 'cashback', walletName: 'كاش باك', amount: badAmt, balanceBefore: fromQirsh(cust.cashbackQ), balanceAfter: -50 }],
          },
          ADMIN_USER
        );
        if (rej.success) throw new Error(`Expected overdraft rejection at step ${step} succeeded!`);
      } else if (kindRoll === 1) {
        // Non-admin cashier withdrawal
        input = { reason: 'unauthorized_cashier', customerId: cust.id, amount: 1 };
        const rej = db.recordBalanceWithdrawal(
          {
            id: `WD-REJ-ROLE-${step}`,
            partyType: 'customer',
            partyId: cust.id,
            partyCode: cust.code,
            partyName: cust.name,
            partyPhone: cust.phone,
            totalAmount: 1,
            recordedBy: CASHIER_USER.name,
            createdAt: stepIso(step),
            status: 'completed',
            items: [{ id: `it_rej_r_${step}`, walletType: 'cashback', walletName: 'كاش باك', amount: 1, balanceBefore: fromQirsh(cust.cashbackQ), balanceAfter: fromQirsh(cust.cashbackQ - 100) }],
          },
          CASHIER_USER
        );
        if (rej.success) throw new Error(`Expected cashier rejection at step ${step} succeeded!`);
      } else {
        // Invalid transfer exceeding available profits
        const badTransfer = fromQirsh(Math.max(0, oracle.treasuriesQ.profits) + 10000);
        input = { reason: 'overdraft_profit_transfer', amount: badTransfer };
        const rej = db.transferTreasuryFunds('treasury_profits', badTransfer, `TRF-REJ-${step}`, ADMIN_USER, 'رفض مقصود');
        if (rej.success) throw new Error(`Expected profit transfer rejection at step ${step} succeeded!`);
      }
      expectedRejections += 1;
    } else if (roll < 0.28) {
      // 1) direct cash sale
      const out = executeSale(step, false);
      command = out.command;
      input = out.input;
    } else if (roll < 0.48) {
      // 2) sale with balance usage (cashback / referral / trust)
      const out = executeSale(step, true);
      command = out.command;
      input = out.input;
    } else if (roll < 0.62) {
      // 3) withdrawal
      const cust = pickCustomer();
      const candidates = ([
        { wt: 'cashback' as const, tKind: 'cashback' as const, balQ: cust.cashbackQ },
        { wt: 'referral' as const, tKind: 'referrals' as const, balQ: cust.referralQ },
        { wt: 'main' as const, tKind: 'trust' as const, balQ: cust.trustQ },
      ]).map((c) => ({ ...c, maxQ: Math.min(c.balQ, oracle.getAvailableTreasuryQ(c.tKind), 1500) }))
        .filter((c) => c.maxQ >= 100);

      if (candidates.length > 0) {
        const pick = candidates[Math.floor(rng() * candidates.length)];
        const amountQ = 100 + Math.floor(rng() * (pick.maxQ - 100));
        const wdId = `WD-O-${config.seed}-${step}`;
        command = 'withdrawal';
        input = { wdId, customerId: cust.id, walletType: pick.wt, amountQ };

        const r = db.recordBalanceWithdrawal(
          {
            id: wdId,
            partyType: 'customer',
            partyId: cust.id,
            partyCode: cust.code,
            partyName: cust.name,
            partyPhone: cust.phone,
            totalAmount: fromQirsh(amountQ),
            recordedBy: ADMIN_USER.name,
            createdAt: stepIso(step),
            status: 'completed',
            items: [
              {
                id: `it_${wdId}`,
                walletType: pick.wt,
                walletName: pick.wt,
                amount: fromQirsh(amountQ),
                balanceBefore: fromQirsh(pick.balQ),
                balanceAfter: fromQirsh(pick.balQ - amountQ),
              },
            ],
          },
          ADMIN_USER
        );
        if (!r.success) throw new Error(`Withdrawal failed at step ${step}: ${r.message}`);
        oracle.applyWithdrawal({ id: wdId, customerId: cust.id, walletType: pick.wt, amountQ });
        opsByType.withdrawal += 1;
      } else {
        const out = executeSale(step, false);
        command = out.command;
        input = out.input;
      }
    } else if (roll < 0.72 && activeWds.length > 0) {
      // 4) cancel_withdrawal
      const wd = activeWds[Math.floor(rng() * activeWds.length)];
      command = 'cancel_withdrawal';
      input = { wdId: wd.id, amountQ: wd.amountQ, walletType: wd.walletType };

      const r = db.cancelBalanceWithdrawal(wd.id, `عكس سحب ${step}`, false, ADMIN_USER);
      if (!r.success) throw new Error(`cancelBalanceWithdrawal failed at step ${step}: ${r.message}`);
      oracle.applyCancelWithdrawal(wd.id);
      opsByType.cancel_withdrawal += 1;
    } else if (roll < 0.80 && editableTickets.length > 0) {
      // 5) edit (reconcileTicketEdit: reduce or increase receivedAmount + profit on an open cash ticket)
      const t = editableTickets[Math.floor(rng() * editableTickets.length)];
      const deltaQ = rng() < 0.5 ? -500 : 500;
      command = 'edit';
      input = { ticketId: t.id, deltaQ };

      const prevTkt = db.getTicketById(t.id);
      const updatedTkt = {
        ...structuredClone(prevTkt),
        requiredAmount: fromQirsh(t.grossQ + deltaQ),
        totalProductsAmount: fromQirsh(t.grossQ + deltaQ),
        receivedAmount: fromQirsh(t.receivedCashQ + deltaQ),
        netProfit: fromQirsh(t.profitQ + deltaQ),
        totalProfitMargin: fromQirsh(t.profitQ + deltaQ),
        historyLog: [...(prevTkt.historyLog || []), { id: `h_edit_${step}`, action: 'edit' }],
      };
      const r = db.reconcileTicketEdit(structuredClone(prevTkt), structuredClone(updatedTkt), ADMIN_USER);
      if (!r.success) throw new Error(`reconcileTicketEdit failed at step ${step}: ${r.message}`);
      db.saveTicket(updatedTkt);
      oracle.applyEditTicketReceiptAndProfit(t.id, deltaQ);
      opsByType.edit += 1;
    } else if (roll < 0.86) {
      // 6) reservation (either deliver an existing pending reservation OR create a new deferred reservation)
      if (pendingReservations.length > 0) {
        const resTkt = pendingReservations[0];
        const cust = oracle.customers.get(resTkt.customerId)!;
        const canDeliver =
          resTkt.trustUsedQ === 0 ||
          (cust.trustQ >= resTkt.trustUsedQ && oracle.getAvailableTreasuryQ('trust') >= resTkt.trustUsedQ);
        if (canDeliver) {
          command = 'reservation';
          input = { action: 'deliver', ticketId: resTkt.id, trustUsedQ: resTkt.trustUsedQ };
          const r = db.completeTopUpTicket(resTkt.id, ADMIN_USER.fullName, true);
          if (!r.success) throw new Error(`Reservation delivery failed at step ${step}: ${r.message}`);
          oracle.applyDeliverReservation(resTkt.id);
          opsByType.reservation += 1;
        } else {
          const out = executeSale(step, false);
          command = out.command;
          input = out.input;
        }
      } else {
        const cust = pickCustomer();
        const maxTrustQ = Math.min(cust.trustQ, oracle.getAvailableTreasuryQ('trust'), 2000);
        const trustUsedQ = maxTrustQ >= 500 ? 500 : 0;
        const grossQ = 4000;
        const receivedCashQ = grossQ - trustUsedQ;
        const costMicro = 280000;
        const opexQ = 200;
        const cbEarnedQ = 40;
        const tktId = `tkt_res_${config.seed}_${step}`;
        const tktNum = `RES-O-${step}`;
        const createdAt = stepIso(step);

        command = 'reservation';
        input = { action: 'create', ticketId: tktId, customerId: cust.id, grossQ, trustUsedQ, receivedCashQ };
        const { profitQ } = oracle.applyCreateReservation({
          id: tktId,
          ticketNumber: tktNum,
          customerId: cust.id,
          grossQ,
          receivedCashQ,
          costMicro,
          opexQ,
          trustUsedQ,
          cbEarnedQ,
          createdAt,
        });

        db.saveTicket({
          id: tktId,
          ticketNumber: tktNum,
          department: 'customers',
          customerId: cust.id,
          customerName: cust.name,
          customerPhone: cust.phone,
          ticketType: 'regular',
          operationMode: 'reservation',
          isReservation: true,
          creditDeducted: false,
          status: 'new',
          requiredAmount: fromQirsh(receivedCashQ),
          totalProductsAmount: fromQirsh(grossQ),
          receivedAmount: fromQirsh(receivedCashQ),
          totalCostAmount: costMicro / 10000,
          actualCostEGP: costMicro / 10000,
          fixedCostAmount: fromQirsh(opexQ),
          cashbackEarned: fromQirsh(cbEarnedQ),
          cashbackPercent: 1,
          referralCommissionEarned: 0,
          referralPercent: 0,
          cashbackUsed: 0,
          referralBalanceUsed: 0,
          accountBalanceUsed: fromQirsh(trustUsedQ),
          netProfit: fromQirsh(profitQ),
          totalProfitMargin: fromQirsh(profitQ),
          stockDeducted: true,
          reservationTrustDeducted: true,
          items: [],
          paymentWalletId: 'op_oracle_wallet',
          paymentWallet: 'محفظة استقبال المرجع',
          paymentWalletNumberId: 'op_oracle_line_1',
          createdAt,
        });
        if (receivedCashQ > 0) {
          const rec = db.recordWalletReceivingPayment(
            'op_oracle_wallet',
            'op_oracle_line_1',
            fromQirsh(receivedCashQ),
            tktNum,
            cust.name,
            ADMIN_USER,
            tktId
          );
          if (!rec.success) throw new Error(`Reservation receipt failed at step ${step}: ${rec.message}`);
        }
        opsByType.reservation += 1;
      }
    } else if (transferableProfitQ >= 100) {
      // 7) transfer (profits -> main vault)
      const amountQ = Math.min(transferableProfitQ, 100 + Math.floor(rng() * Math.min(transferableProfitQ - 100, 3000)));
      const ref = `TRF-O-${config.seed}-${step}`;
      command = 'transfer';
      input = { ref, amountQ };

      const r = db.transferTreasuryFunds('treasury_profits', fromQirsh(amountQ), ref, ADMIN_USER, `تحويل أرباح ${step}`);
      if (!r.success) throw new Error(`transferTreasuryFunds failed at step ${step}: ${r.message}`);
      oracle.applyTransferProfitToMain(amountQ);
      opsByType.transfer += 1;
    } else {
      // Always-executable fallback so skipped stays strictly 0
      const out = executeSale(step, false);
      command = out.command;
      input = out.input;
    }

    // Optional sabotage injection for mutation sensitivity test (isolated test copy only)
    if (config.sabotage) {
      config.sabotage({ step, command, db, oracle });
    }

    // Compare EVERY single account in integer qirsh against the Independent Oracle
    const expected = oracle.getSnapshot();
    const actual = readActualSnapshot(db, customerIds, calculateReservedTreasuryBalances);
    const diffs = diffSnapshots(expected, actual);
    if (diffs.length > 0) {
      throw new OracleMismatchError({
        seed: config.seed,
        step,
        command,
        input,
        previousState,
        expected,
        actual,
        diffs,
      });
    }

    mixTrace(`${step}:${command}:${expected.totalCashQ}:${expected.mainVaultQ}:${expected.treasuriesQ.profits}`);
    if (config.onProgress && (step + 1) % 1000 === 0) {
      config.onProgress(step + 1, config.steps, Date.now() - simStartMs);
    }
  }

  // Verify bystander control customer remained 100% untouched across all steps
  const finalSnapshot = oracle.getSnapshot();
  return {
    seed: config.seed,
    stepsExecuted: config.steps,
    skipped,
    expectedRejections,
    rehydrationsVerified,
    opsByType,
    finalSnapshot,
    traceDigest: traceHash.toString(16).padStart(8, '0'),
  };
}
