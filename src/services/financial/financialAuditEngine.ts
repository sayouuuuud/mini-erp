import type { Customer, CustomerTicket, UnifiedWalletTransaction } from '../../types/customer.types';
import type {
  BalanceWithdrawal,
  DailyClosureReport,
  Expense,
  SafeTransaction,
  ShiftSettlement
} from '../../types/finance.types';
import type { StoreWallet, StoreWalletTransaction } from '../../types/topup.types';
import { isIsoInCairoRange, toCairoDateKey, getCairoTodayKey } from '../../utils/cairoTime';
import { formatDateTime, formatNativeCurrency, isStoreWalletTxPositive } from '../../utils/formatters';
import { calculateTicketFinancials } from './financialEngine';
import { isTicketTrustDeducted, WITHDRAWAL_WALLET_TO_TREASURY } from '../shiftDistribution';
import { isEligibleTicket, money, unifiedWalletDelta } from '../systemWalletProjection';
import { buildUnifiedTreasuryCards } from './treasurySummary';

export type AuditTriggerSource =
  | 'save'
  | 'open_finance'
  | 'pre_shift_close'
  | 'post_shift_close'
  | 'manual';

export interface AuditFinding {
  id: string;
  code: string;
  severity: 'critical' | 'warning';
  category:
    | 'cash_reconciliation'
    | 'ticket_accounting'
    | 'withdrawal_integrity'
    | 'profile_ledger_parity'
    | 'treasury_funding'
    | 'duplicate_posting'
    | 'balance_continuity'
    | 'shift_settlement'
    | 'department_isolation';
  currency: string;
  /** Signed discrepancy: negative for shortage/missing, positive for overstatement/surplus */
  amount: number;
  /** Absolute discrepancy magnitude (used so opposite-sign errors never cancel out) */
  absAmount: number;
  title: string;
  description: string;
  entityType: 'ticket' | 'withdrawal' | 'customer' | 'dealer' | 'treasury' | 'wallet' | 'settlement' | 'vault';
  entityId: string;
  referenceNumber?: string;
  createdAt?: string;
  routeHint?: string;
}

export interface CurrencyReconciliationResult {
  currency: string;
  status: 'matched' | 'discrepancy' | 'unverifiable';
  openingBalance: number | null;
  openingSource: string;
  approvedNetFlow: number;
  expectedClosing: number | null;
  actualClosing: number | null;
  closingSource: string;
  /** actualClosing - expectedClosing (exact to 0.01; NO tolerance) */
  difference: number | null;
  deficitAmount: number;
  surplusAmount: number;
  reason?: string;
  inflow: number;
  outflow: number;
}

export interface CurrencyDiscrepancyTotal {
  currency: string;
  /** Sum of Math.abs(f.amount) for this currency only (NEVER mixed across currencies) */
  totalAbsolute: number;
  signedTotal: number;
  findingCount: number;
  criticalCount: number;
  warningCount: number;
}

export interface FinancialAuditReport {
  checkedAt: string;
  trigger: AuditTriggerSource;
  periodStart?: string;
  periodEnd?: string;
  status: 'matched' | 'discrepancy' | 'unverifiable';
  discrepancyCount: number;
  criticalCount: number;
  warningCount: number;
  /** Non-null ONLY when findings are zero or strictly single-currency EGP (null when mixed currencies exist without conversion) */
  totalAbsoluteDiscrepancy: number | null;
  /** Exact per-currency absolute & signed discrepancy totals (never merges EGP and USD into one currency) */
  discrepancyTotalsByCurrency: CurrencyDiscrepancyTotal[];
  totalAbsoluteByCurrency: Record<string, number>;
  currencyReconciliations: CurrencyReconciliationResult[];
  documentedUsdRate: number | null;
  documentedUsdRateSource: string | null;
  documentedUsdRateUpdatedAt: string | null;
  /** Informational EGP conversion ONLY when a documented USD/EGP rate is explicitly available */
  convertedDiscrepancyTotalEGP: number | null;
  unifiedDisplayTotalEGP: number | null;
  findings: AuditFinding[];
  checksExecuted: string[];
}

export type AuditPartyProfile = Pick<
  Customer,
  'id' | 'name' | 'code' | 'phone' | 'cashbackBalance' | 'referralWalletBalance' | 'accountBalance'
>;

export interface FinancialAuditSnapshot {
  tickets: CustomerTicket[];
  dealerTickets: CustomerTicket[];
  customers: Customer[];
  dealers: AuditPartyProfile[];
  wallets: StoreWallet[];
  dealerWallets: StoreWallet[];
  storeWalletTransactions: StoreWalletTransaction[];
  dealerWalletTransactions: StoreWalletTransaction[];
  safeTransactions: SafeTransaction[];
  unifiedLedger: UnifiedWalletTransaction[];
  dealerUnifiedLedger: UnifiedWalletTransaction[];
  balanceWithdrawals: BalanceWithdrawal[];
  expenses: Expense[];
  settlements: ShiftSettlement[];
  dailyClosures: DailyClosureReport[];
  vaultInitialBalance: number | null;
  documentedUsdRate: number | null;
  documentedUsdRateSource?: string | null;
  documentedUsdRateUpdatedAt?: string | null;
}

export interface RunIndependentAuditOptions {
  trigger?: AuditTriggerSource;
  periodStart?: string;
  periodEnd?: string;
  now?: Date;
  /** When true, publish SYSTEM_EVENTS.AUDIT_UPDATED from db.ts (NEVER set inside render/useMemo) */
  publish?: boolean;
  /** Independent documented opening balance per currency (optional override for targeted checks/tests) */
  documentedOpeningByCurrency?: Record<string, number>;
  /** Independent documented actual closing balance per currency (optional override for targeted checks/tests) */
  documentedActualClosingByCurrency?: Record<string, number>;
  /** Explicit approved net cash flow per currency for period check (optional override) */
  approvedNetFlowByCurrency?: Record<string, number>;
}

const EPSILON_DIFF = 0.01;

function safeDeltaEGPFromSafeTx(tx: SafeTransaction): number {
  if (tx.type === 'exchange') {
    const egpAmt =
      typeof tx.egpAmount === 'number' && Number.isFinite(tx.egpAmount)
        ? Math.abs(tx.egpAmount)
        : typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount) && typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0
        ? Math.abs(tx.usdAmount) * tx.usdExchangeRate
        : Math.abs(Number(tx.amount ?? 0));
    return tx.exchangeType === 'sell_usd' ? egpAmt : -egpAmt;
  }
  if ((tx.currency || 'EGP').toUpperCase() === 'USD') return 0;
  if (tx.type === 'cash_in') return Math.abs(Number(tx.amount || 0));
  if (tx.type === 'cash_out') return -Math.abs(Number(tx.amount || 0));
  if (tx.type === 'settlement') return Number(tx.amount || 0);
  return 0;
}

function safeDeltaUSDFromSafeTx(tx: SafeTransaction): number {
  if (tx.type === 'exchange') {
    const usdAmt =
      typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount)
        ? Math.abs(tx.usdAmount)
        : typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0
        ? Math.abs(Number(tx.amount || 0)) / tx.usdExchangeRate
        : 0;
    return tx.exchangeType === 'buy_usd' ? usdAmt : -usdAmt;
  }
  if ((tx.currency || 'EGP').toUpperCase() !== 'USD') return 0;
  const usdAmt =
    typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount)
      ? Math.abs(tx.usdAmount)
      : typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0
      ? Math.abs(Number(tx.amount || 0)) / tx.usdExchangeRate
      : Math.abs(Number(tx.amount || 0));
  if (tx.type === 'cash_in') return usdAmt;
  if (tx.type === 'cash_out') return -usdAmt;
  if (tx.type === 'settlement') return Number(tx.amount || 0) >= 0 ? usdAmt : -usdAmt;
  return 0;
}

function parseEpochMs(value?: string | null): number | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Compares two instants strictly by epoch milliseconds.
 * Returns null if either timestamp is missing/invalid so missing timestamps never pass silently.
 */
function isIsoStrictlyAfter(candidateIso?: string | null, refIso?: string | null): boolean | null {
  const candidateMs = parseEpochMs(candidateIso);
  const refMs = parseEpochMs(refIso);
  if (candidateMs === null || refMs === null) return null;
  return candidateMs > refMs;
}

function getCashWallets(wallets: StoreWallet[]): StoreWallet[] {
  return wallets.filter(
    w => !w.isSystemWallet && (w.type === 'operating' || w.type === 'treasury' || w.type === 'usdt')
  );
}

function getShiftSnapshotTimestamp(s: ShiftSettlement): string {
  return String(s.auditSnapshot?.capturedAt || s.closedAt || s.endTime || s.createdAt || '');
}

function computeSnapshotCurrencyTotal(
  snap: NonNullable<ShiftSettlement['auditSnapshot']>,
  currency: string
): number {
  const walletSum = (snap.walletsAfter || [])
    .filter((w: any) => !w.isSystemWallet && String(w.currency || 'EGP').toUpperCase() === currency)
    .reduce((s: number, w: any) => s + Number(w.balance || 0), 0);
  const mainPart =
    currency === 'EGP'
      ? Number(snap.mainBalanceAfter || 0)
      : currency === 'USD'
      ? Number((snap as any).mainBalanceAfterUSD || 0)
      : 0;
  return money(mainPart + walletSum);
}

function coversWalletBalances(
  rows: NonNullable<ShiftSettlement['auditSnapshot']>['walletsAfter'] | undefined,
  currency: string,
  required: Set<string>
): boolean {
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    if (row.isSystemWallet || String(row.currency || 'EGP').toUpperCase() !== currency) continue;
    if (!row.id || seen.has(row.id) || !Number.isFinite(row.balance)) return false;
    seen.add(row.id);
  }
  return [...required].every(id => seen.has(id));
}

function validateShiftSnapshotScope(
  s: ShiftSettlement,
  cur: string,
  vaultInitialBalance: number | null,
  safeTxs: SafeTransaction[],
  neededWalletIds: Set<string>
): { valid: true; total: number } | { valid: false; reason: string } {
  const snap = s.auditSnapshot;
  if (!snap) {
    return { valid: false, reason: 'لا توجد لقطة وردية موثقة' };
  }
  if (!coversWalletBalances(snap.walletsAfter, cur, neededWalletIds)) {
    return { valid: false, reason: 'تعذر التحقق: لقطة الوردية لا تثبت أرصدة كل المحافظ في الفترة' };
  }
  const snapTime = getShiftSnapshotTimestamp(s);
  if (cur === 'EGP') {
    const needsInitialProof = !Number.isFinite(vaultInitialBalance) || Math.abs(Number(vaultInitialBalance)) >= EPSILON_DIFF;
    const includesInitial =
      (snap as any).mainBalanceIncludesInitial === true ||
      (snap.financialState && (snap.financialState as any).vaultInitialBalance !== undefined);
    if (needsInitialProof && !includesInitial) {
      return {
        valid: false,
        reason: `تعذر التحقق: لقطة الوردية (${s.shiftNumber}) لا توثق الرصيد الافتتاحي للخزنة الرئيسية داخل mainBalanceAfter`
      };
    }
  } else if (cur === 'USD') {
    const snapMs = parseEpochMs(snapTime);
    const hasUsdSafeUpToSnap = safeTxs.some(tx => {
      if (safeDeltaUSDFromSafeTx(tx) === 0) return false;
      const txMs = parseEpochMs(tx.createdAt);
      if (txMs === null || snapMs === null) return true;
      return txMs <= snapMs;
    });
    if (hasUsdSafeUpToSnap && (snap as any).mainBalanceAfterUSD === undefined) {
      return {
        valid: false,
        reason: `تعذر التحقق: لقطة الوردية (${s.shiftNumber}) لا توثق رصيد الدولار للخزنة الرئيسية بشكل مستقل`
      };
    }
  }
  return { valid: true, total: computeSnapshotCurrencyTotal(snap, cur) };
}

function getClosureCountedMainVault(closure: DailyClosureReport, cur: string): number | null {
  if (closure.closingSource !== 'counted_physical') return null;
  if (cur === 'EGP') {
    const raw = closure.countedCashEGP;
    return typeof raw === 'number' && Number.isFinite(raw) ? money(raw) : null;
  }
  if (cur === 'USD') {
    const raw = closure.countedCashUSD;
    return typeof raw === 'number' && Number.isFinite(raw) ? money(raw) : null;
  }
  return null;
}

export interface FormattedAuditDiscrepancySummary {
  perCurrency: Array<{ currency: string; totalAbsolute: number; formatted: string }>;
  inlineText: string;
  convertedNote: string | null;
}

/**
 * Formats per-currency discrepancy totals cleanly without ever merging distinct currencies into one scalar,
 * showing EGP conversion metadata ONLY when a documented USD/EGP rate exists.
 */
export function formatAuditDiscrepancyTotals(report: FinancialAuditReport): FormattedAuditDiscrepancySummary {
  const list =
    report.discrepancyTotalsByCurrency && report.discrepancyTotalsByCurrency.length > 0
      ? report.discrepancyTotalsByCurrency
      : report.totalAbsoluteDiscrepancy !== null &&
        report.totalAbsoluteDiscrepancy !== undefined &&
        report.totalAbsoluteDiscrepancy > 0
      ? [{ currency: 'EGP', totalAbsolute: report.totalAbsoluteDiscrepancy }]
      : [];

  if (list.length === 0) {
    return {
      perCurrency: [],
      inlineText: formatNativeCurrency(0, 'EGP'),
      convertedNote: null
    };
  }

  const perCurrency = list.map(entry => ({
    currency: entry.currency,
    totalAbsolute: entry.totalAbsolute,
    formatted: formatNativeCurrency(entry.totalAbsolute, entry.currency)
  }));

  const hasNonEgp = perCurrency.some(c => c.currency !== 'EGP');
  let convertedNote: string | null = null;
  if (
    hasNonEgp &&
    report.convertedDiscrepancyTotalEGP !== null &&
    report.convertedDiscrepancyTotalEGP !== undefined &&
    report.documentedUsdRate !== null &&
    report.documentedUsdRate > 0
  ) {
    const rateMeta = [
      `1$ = ${report.documentedUsdRate} ج.م`,
      report.documentedUsdRateSource || 'سعر موثق',
      report.documentedUsdRateUpdatedAt ? formatDateTime(report.documentedUsdRateUpdatedAt) : null
    ]
      .filter(Boolean)
      .join(' • ');
    convertedNote = `المكافئ بسعر الصرف الموثق (${rateMeta}): ${formatNativeCurrency(
      report.convertedDiscrepancyTotalEGP,
      'EGP'
    )}`;
  }

  return {
    perCurrency,
    inlineText: perCurrency.map(c => c.formatted).join(' + '),
    convertedNote
  };
}

export function runIndependentFinancialAudit(
  snapshot: FinancialAuditSnapshot,
  options: RunIndependentAuditOptions = {}
): FinancialAuditReport {
  const trigger: AuditTriggerSource = options.trigger || 'manual';
  const now = options.now || new Date();
  const checkedAt = now.toISOString();
  const todayKey = getCairoTodayKey(now);

  const periodStart = options.periodStart && options.periodStart !== '1970-01-01' ? options.periodStart : undefined;
  const periodEnd = options.periodEnd && options.periodEnd !== '2099-12-31' ? options.periodEnd : undefined;

  const tickets = snapshot.tickets || [];
  const dealerTickets = snapshot.dealerTickets || [];
  const customers = snapshot.customers || [];
  const dealers = snapshot.dealers || [];
  const wallets = snapshot.wallets || [];
  const dealerWallets = snapshot.dealerWallets || [];
  const storeWalletTxs = snapshot.storeWalletTransactions || [];
  const dealerWalletTxs = snapshot.dealerWalletTransactions || [];
  const safeTxs = snapshot.safeTransactions || [];
  const unifiedLedger = snapshot.unifiedLedger || [];
  const dealerUnifiedLedger = snapshot.dealerUnifiedLedger || [];
  const withdrawals = snapshot.balanceWithdrawals || [];
  const settlements = snapshot.settlements || [];
  const dailyClosures = snapshot.dailyClosures || [];

  const findings: AuditFinding[] = [];
  const checksExecuted: string[] = [];
  const addFinding = (f: AuditFinding) => {
    findings.push({
      ...f,
      amount: money(f.amount),
      absAmount: money(Math.abs(f.absAmount))
    });
  };

  // =========================================================================
  // 1. INDEPENDENT PER-CURRENCY PERIOD CASH RECONCILIATION
  // =========================================================================
  checksExecuted.push('period_cash_reconciliation');
  const cashWallets = getCashWallets(wallets);
  const walletCurrencyMap = new Map<string, string>(
    wallets.map(w => [w.id, String(w.currency || 'EGP').toUpperCase()])
  );
  const cashWalletIdSet = new Set(cashWallets.map(w => w.id));

  const currenciesSet = new Set<string>(['EGP']);
  const isUpToPeriodEnd = (iso?: string | null): boolean => {
    if (!periodEnd) return true;
    const d = toCairoDateKey(iso);
    return d === null ? false : d <= periodEnd;
  };
  const walletActiveByPeriodEnd = new Set<string>();
  for (const wtx of storeWalletTxs) {
    if (wtx.auditOnly || !cashWalletIdSet.has(wtx.walletId)) continue;
    if (!isUpToPeriodEnd(wtx.createdAt)) continue;
    walletActiveByPeriodEnd.add(wtx.walletId);
    const wCur = String(wtx.currency || walletCurrencyMap.get(wtx.walletId) || 'EGP').toUpperCase();
    currenciesSet.add(wCur);
  }
  for (const w of cashWallets) {
    if (!w.currency) continue;
    const curCode = String(w.currency).toUpperCase();
    if (!periodEnd) {
      currenciesSet.add(curCode);
      continue;
    }
    // Exclude future wallets created strictly after periodEnd with zero movements up to periodEnd
    const createdDay = toCairoDateKey(w.createdAt);
    const createdOnOrBefore = createdDay === null || createdDay <= periodEnd;
    if (createdOnOrBefore || walletActiveByPeriodEnd.has(w.id)) {
      currenciesSet.add(curCode);
    }
  }
  for (const tx of safeTxs) {
    if (!isUpToPeriodEnd(tx.createdAt)) continue;
    if (tx.currency) currenciesSet.add(String(tx.currency).toUpperCase());
    if (tx.type === 'exchange') currenciesSet.add('USD');
  }
  for (const closure of dailyClosures) {
    if (closure.closingSource === 'counted_physical') {
      if (periodEnd && closure.date > periodEnd) continue;
      if (typeof closure.countedCashEGP === 'number' && Number.isFinite(closure.countedCashEGP)) currenciesSet.add('EGP');
      if (typeof closure.countedCashUSD === 'number' && Number.isFinite(closure.countedCashUSD)) currenciesSet.add('USD');
    }
  }
  for (const cur of Object.keys(options.documentedOpeningByCurrency || {})) {
    currenciesSet.add(cur.toUpperCase());
  }
  for (const cur of Object.keys(options.documentedActualClosingByCurrency || {})) {
    currenciesSet.add(cur.toUpperCase());
  }

  const settlementsWithSnapSorted = [...settlements]
    .filter(s => s.auditSnapshot && ['closed', 'verified'].includes(s.status))
    .sort((a, b) => {
      const aMs = parseEpochMs(getShiftSnapshotTimestamp(a)) ?? 0;
      const bMs = parseEpochMs(getShiftSnapshotTimestamp(b)) ?? 0;
      if (aMs !== bMs) return aMs - bMs;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  const closuresSorted = [...dailyClosures].sort((a, b) => {
    const dayCmp = String(a.date || '').localeCompare(String(b.date || ''));
    if (dayCmp !== 0) return dayCmp;
    const aMs = parseEpochMs(a.closedAt) ?? 0;
    const bMs = parseEpochMs(b.closedAt) ?? 0;
    if (aMs !== bMs) return aMs - bMs;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const currencyReconciliations: CurrencyReconciliationResult[] = [];

  for (const cur of Array.from(currenciesSet)) {
    // 1A. Approved inflows / outflows inside [periodStart, periodEnd] for this currency
    let inflow = 0;
    let outflow = 0;

    if (options.approvedNetFlowByCurrency && options.approvedNetFlowByCurrency[cur] !== undefined) {
      const explicitFlow = money(Number(options.approvedNetFlowByCurrency[cur]));
      if (explicitFlow >= 0) inflow = explicitFlow;
      else outflow = Math.abs(explicitFlow);
    } else {
      for (const tx of safeTxs) {
        if (!isIsoInCairoRange(tx.createdAt, periodStart, periodEnd)) continue;
        const delta = cur === 'EGP' ? safeDeltaEGPFromSafeTx(tx) : cur === 'USD' ? safeDeltaUSDFromSafeTx(tx) : 0;
        if (delta > 0) inflow = money(inflow + delta);
        else if (delta < 0) outflow = money(outflow + Math.abs(delta));
      }
      for (const wtx of storeWalletTxs) {
        if (wtx.auditOnly || !cashWalletIdSet.has(wtx.walletId)) continue;
        const wCur = String(wtx.currency || walletCurrencyMap.get(wtx.walletId) || 'EGP').toUpperCase();
        if (wCur !== cur) continue;
        if (!isIsoInCairoRange(wtx.createdAt, periodStart, periodEnd)) continue;
        const amt = Math.abs(Number(wtx.amount || 0));
        if (isStoreWalletTxPositive(wtx)) inflow = money(inflow + amt);
        else outflow = money(outflow + amt);
      }
    }

    const approvedNetFlow = money(inflow - outflow);

    const safeDeltaForCur = (tx: SafeTransaction) =>
      cur === 'EGP' ? safeDeltaEGPFromSafeTx(tx) : cur === 'USD' ? safeDeltaUSDFromSafeTx(tx) : 0;
    const walletMatchesCur = (tx: StoreWalletTransaction) =>
      !tx.auditOnly &&
      cashWalletIdSet.has(tx.walletId) &&
      String(tx.currency || walletCurrencyMap.get(tx.walletId) || 'EGP').toUpperCase() === cur;

    // Use the wallet's lifetime and dated ledger evidence, never its live balance.
    const getNeededWalletIdsUpToDay = (boundaryDay: string, strictBefore: boolean): Set<string> => {
      const ids = new Set<string>();
      for (const w of cashWallets) {
        if (String(w.currency || 'EGP').toUpperCase() !== cur) continue;
        const created = toCairoDateKey(w.createdAt);
        if (created === null || (strictBefore ? created < boundaryDay : created <= boundaryDay)) ids.add(w.id);
      }
      for (const tx of storeWalletTxs) {
        if (!walletMatchesCur(tx)) continue;
        const txDay = toCairoDateKey(tx.createdAt);
        if (txDay === null || (strictBefore ? txDay < boundaryDay : txDay <= boundaryDay)) {
          ids.add(tx.walletId);
        }
      }
      return ids;
    };

    const hasMissingOrAfterMovement = <T extends { createdAt?: string }>(
      rows: T[],
      refIso: string
    ): { hasAfter: boolean; hasInvalidTimestamp: boolean } => {
      let hasAfter = false;
      let hasInvalidTimestamp = parseEpochMs(refIso) === null;
      for (const row of rows) {
        const cmp = isIsoStrictlyAfter(row.createdAt, refIso);
        if (cmp === null) hasInvalidTimestamp = true;
        else if (cmp === true) hasAfter = true;
      }
      return { hasAfter, hasInvalidTimestamp };
    };

    // 1B. Independent opening balance (NEVER computed as actual - flow!)
    let openingBalance: number | null = null;
    let openingSource = '';
    let openingReason: string | undefined;

    const useGenesisOpening = () => {
      const seed = cur === 'EGP' ? snapshot.vaultInitialBalance : 0;
      if (typeof seed !== 'number' || !Number.isFinite(seed)) {
        openingReason = 'تعذر التحقق: الرصيد الافتتاحي للخزنة الرئيسية غير موثق';
        return;
      }
      openingBalance = money(seed);
      openingSource = cur === 'EGP' ? 'الرصيد الافتتاحي الموثق بالإعدادات' : 'افتتاح بداية السجل (0.00)';
    };
    const documentedOpening = options.documentedOpeningByCurrency?.[cur];
    if (typeof documentedOpening === 'number' && Number.isFinite(documentedOpening)) {
      openingBalance = money(documentedOpening);
      openingSource = 'مرجع افتتاحي موثق';
    } else if (periodStart) {
      const hasEarlierSafe = safeTxs.some(tx => {
        if (safeDeltaForCur(tx) === 0) return false;
        const d = toCairoDateKey(tx.createdAt);
        return d === null || d < periodStart;
      });
      const hasEarlierWallet = storeWalletTxs.some(tx => {
        if (!walletMatchesCur(tx)) return false;
        const d = toCairoDateKey(tx.createdAt);
        return d === null || d < periodStart;
      });

      const prevClosure = [...closuresSorted].reverse().find(c => c.date < periodStart);
      const countedPrev = prevClosure ? getClosureCountedMainVault(prevClosure, cur) : null;
      const prevShift = [...settlementsWithSnapSorted]
        .reverse()
        .find(s => {
          const day = toCairoDateKey(s.closedAt || s.endTime || s.createdAt);
          return day !== null && day < periodStart;
        });
      const prevShiftDay = prevShift ? toCairoDateKey(prevShift.closedAt || prevShift.endTime || prevShift.createdAt) : null;

      // Prefer a counted physical daily closure (authoritative cash count) over a shift snapshot.
      // This avoids re-carrying a previously unresolved shift difference into the next day.
      if (prevClosure && countedPrev !== null) {
        const prePeriodSafeTxs = safeTxs.filter(tx => {
          if (safeDeltaForCur(tx) === 0) return false;
          const d = toCairoDateKey(tx.createdAt);
          return d === null || d < periodStart;
        });
        const safeCheck = hasMissingOrAfterMovement(prePeriodSafeTxs, prevClosure.closedAt);
        const neededOpeningWalletIds = getNeededWalletIdsUpToDay(periodStart, true);

        if (safeCheck.hasInvalidTimestamp) {
          openingReason = `تعذر التحقق: توقيت مفقود أو غير صالح لحركة نقدية أو لجرد ${prevClosure.date}`;
        } else if (safeCheck.hasAfter) {
          openingReason = `تعذر التحقق: توجد حركات نقدية بعد جرد ${prevClosure.date} وقبل بداية الفترة (${periodStart})`;
        } else if (neededOpeningWalletIds.size === 0 && !hasEarlierWallet) {
          openingBalance = countedPrev;
          openingSource = `جرد إغلاق الخزنة الموثق ليوم ${prevClosure.date}`;
        } else {
          // Wallets exist: require a same-day (or covering) shift snapshot for wallet balances at/after the closure.
          const sameDayShift = prevShift && prevShiftDay === prevClosure.date ? prevShift : undefined;
          const snapshotWallets = sameDayShift?.auditSnapshot?.walletsAfter;
          const prePeriodWalletTxs = storeWalletTxs.filter(tx => {
            if (!walletMatchesCur(tx)) return false;
            const d = toCairoDateKey(tx.createdAt);
            return d === null || d < periodStart;
          });
          const walletCheck = hasMissingOrAfterMovement(
            prePeriodWalletTxs, sameDayShift ? getShiftSnapshotTimestamp(sameDayShift) : ''
          );
          if (!snapshotWallets || walletCheck.hasAfter || walletCheck.hasInvalidTimestamp || !coversWalletBalances(snapshotWallets, cur, neededOpeningWalletIds)) {
            openingReason = `تعذر التحقق: يوجد جرد خزنة ليوم ${prevClosure.date} لكن لا توجد لقطة محافظ موثقة تغطي بداية الفترة (${periodStart})`;
          } else {
            const walletTotal = snapshotWallets.filter((w: any) => !w.isSystemWallet && String(w.currency || 'EGP').toUpperCase() === cur).reduce((sum: number, w: any) => sum + Number(w.balance || 0), 0);
            openingBalance = money(countedPrev + walletTotal);
            openingSource = `جرد الخزنة ولقطة المحافظ ليوم ${prevClosure.date}`;
          }
        }
      } else if (prevShift?.auditSnapshot) {
        const prevSnapTime = getShiftSnapshotTimestamp(prevShift);
        const preSafe = safeTxs.filter(tx => safeDeltaForCur(tx) !== 0 && ((toCairoDateKey(tx.createdAt) || '') === '' || toCairoDateKey(tx.createdAt)! < periodStart));
        const preWallets = storeWalletTxs.filter(tx => walletMatchesCur(tx) && ((toCairoDateKey(tx.createdAt) || '') === '' || toCairoDateKey(tx.createdAt)! < periodStart));
        const safeCheck = hasMissingOrAfterMovement(preSafe, prevSnapTime);
        const walletCheck = hasMissingOrAfterMovement(preWallets, prevSnapTime);
        const snapValidation = validateShiftSnapshotScope(prevShift, cur, snapshot.vaultInitialBalance, safeTxs, getNeededWalletIdsUpToDay(periodStart, true));
        if (safeCheck.hasInvalidTimestamp || walletCheck.hasInvalidTimestamp) {
          openingReason = `تعذر التحقق: توقيت مفقود أو غير صالح بين آخر وردية (${prevShift.shiftNumber}) وبداية الفترة (${periodStart})`;
        } else if (safeCheck.hasAfter || walletCheck.hasAfter) {
          openingReason = `تعذر التحقق: توجد حركات غير مغطاة بلقطة موثقة بين آخر وردية (${prevShift.shiftNumber}) وبداية الفترة (${periodStart})`;
        } else if (!snapValidation.valid) {
          openingReason = snapValidation.reason;
        } else {
          openingBalance = snapValidation.total;
          openingSource = `لقطة إغلاق الوردية السابقة (${prevShift.shiftNumber})`;
        }
      } else if (!hasEarlierSafe && !hasEarlierWallet) {
        // A later transaction cannot certify an old wallet's opening. For legacy
        // wallets without a creation date, only consider activity in this period.
        const inPeriod = new Set(storeWalletTxs.filter(tx =>
          walletMatchesCur(tx) && isIsoInCairoRange(tx.createdAt, periodStart, periodEnd)
        ).map(tx => tx.walletId));
        const unledgeredWalletSeed = cashWallets.some(w => {
          if (String(w.currency || 'EGP').toUpperCase() !== cur) return false;
          const created = toCairoDateKey(w.createdAt);
          return created === null ? !inPeriod.has(w.id) : created < periodStart;
        });
        if (!unledgeredWalletSeed) {
          useGenesisOpening();
        } else {
          openingReason = `تعذر التحقق: لا يوجد رصيد افتتاحي موثق مستقل لبداية الفترة (${periodStart})`;
        }
      } else {
        openingReason = `تعذر التحقق: لا يوجد رصيد افتتاحي موثق مستقل لعملة ${cur} قبل ${periodStart}`;
      }
    } else {
      useGenesisOpening();
    }

    // 1C. Independent actual closing balance (NEVER reconstructed by replaying safeTxs!)
    let actualClosing: number | null = null;
    let closingSource = '';
    let closingReason: string | undefined;

    const relevantSafeTxs = safeTxs.filter(tx => safeDeltaForCur(tx) !== 0);
    const hasMainVaultScope =
      (cur === 'EGP' && Math.abs(Number(snapshot.vaultInitialBalance || 0)) >= EPSILON_DIFF) ||
      relevantSafeTxs.length > 0 ||
      dailyClosures.some(c => getClosureCountedMainVault(c, cur) !== null);
    const walletsActual = money(
      cashWallets
        .filter(w => String(w.currency || 'EGP').toUpperCase() === cur)
        .reduce((s, w) => s + Number(w.balance || 0), 0)
    );

    if (
      options.documentedActualClosingByCurrency &&
      options.documentedActualClosingByCurrency[cur] !== undefined
    ) {
      actualClosing = money(Number(options.documentedActualClosingByCurrency[cur]));
      closingSource = 'إغلاق فعلي موثق';
    } else if (!periodEnd || periodEnd >= todayKey) {
      if (!hasMainVaultScope) {
        // Wallets-only scope: StoreWallet.balance is independently persisted separately from storeWalletTransactions
        actualClosing = walletsActual;
        closingSource = `الأرصدة الفعلية للمحافظ (${cur})`;
      } else {
        // Main Vault cash requires an independent physical count covering all movements up to periodEnd/now
        const targetDay = periodEnd || todayKey;
        const latestDayClosure = [...closuresSorted].reverse().find(c => c.date === targetDay)
          || (!periodEnd ? [...closuresSorted].reverse().find(c => c.closingSource === 'counted_physical') : undefined);
        const scopedSafeTxs = relevantSafeTxs.filter(tx => {
          if (!periodEnd) return true;
          const d = toCairoDateKey(tx.createdAt);
          return d === null || d <= periodEnd;
        });
        if (!latestDayClosure) {
          closingReason = `تعذر التحقق: لا يوجد جرد فعلي مستقل مسجل للخزنة الرئيسية لعملة ${cur}`;
        } else if (latestDayClosure.closingSource !== 'counted_physical') {
          closingReason = `تعذر التحقق: إغلاق اليوم (${latestDayClosure.date}) مشتق من الملخص الدفتري وليس جردًا فعليًا مستقلًا موثقًا`;
        } else {
          const countedVault = getClosureCountedMainVault(latestDayClosure, cur);
          const safeCheck = hasMissingOrAfterMovement(scopedSafeTxs, latestDayClosure.closedAt);
          if (countedVault === null) {
            closingReason = `تعذر التحقق: الجرد الفعلي المسجل ليوم ${latestDayClosure.date} لا يتضمن رصيد عملة ${cur}`;
          } else if (safeCheck.hasInvalidTimestamp) {
            closingReason = `تعذر التحقق: توقيت مفقود أو غير صالح لحركة في الخزنة الرئيسية أو لإغلاق اليوم (${latestDayClosure.date})`;
          } else if (safeCheck.hasAfter) {
            closingReason = `تعذر التحقق: توجد حركات لاحقة في الخزنة الرئيسية بعد آخر جرد فعلي مسجل (${latestDayClosure.date})`;
          } else {
            actualClosing = money(countedVault + walletsActual);
            closingSource =
              walletsActual !== 0
                ? `جرد الخزينة الموثق (${latestDayClosure.date}) + أرصدة المحافظ (${cur})`
                : `جرد الخزينة الموثق (${latestDayClosure.date})`;
          }
        }
      }
    } else {
      // Historical period (periodEnd < todayKey): must have a valid end-of-period independent count or shift snapshot
      // covering ALL transactions & wallets existent/active through periodEnd with compatible currency/initial-balance scope.
      const endClosure = [...closuresSorted].reverse().find(c => c.date === periodEnd);
      const neededClosingWalletIds = getNeededWalletIdsUpToDay(periodEnd, false);

      const endShift = [...settlementsWithSnapSorted]
        .reverse()
        .find(s => toCairoDateKey(getShiftSnapshotTimestamp(s)) === periodEnd);

      const countedHistoricalVault = endClosure ? getClosureCountedMainVault(endClosure, cur) : null;
      if (endClosure && countedHistoricalVault !== null) {
        const endDaySafeTxs = relevantSafeTxs.filter(tx => {
          const d = toCairoDateKey(tx.createdAt);
          return d === null || d === periodEnd;
        });
        const safeCheck = hasMissingOrAfterMovement(endDaySafeTxs, endClosure.closedAt);
        if (safeCheck.hasInvalidTimestamp) {
          closingReason = `تعذر التحقق: توقيت مفقود أو غير صالح لحركة في ${periodEnd} أو لإغلاق اليوم (${endClosure.date})`;
        } else if (safeCheck.hasAfter) {
          closingReason = `تعذر التحقق: توجد حركات لاحقة في ${periodEnd} بعد توقيت الإغلاق اليومي (${endClosure.closedAt})`;
        } else if (neededClosingWalletIds.size > 0) {
          const snapTime = endShift ? getShiftSnapshotTimestamp(endShift) : '';
          const endDayWalletTxs = storeWalletTxs.filter(tx => {
            if (!walletMatchesCur(tx)) return false;
            const d = toCairoDateKey(tx.createdAt);
            return d === null || d === periodEnd;
          });
          const walletCheck = snapTime
            ? hasMissingOrAfterMovement(endDayWalletTxs, snapTime)
            : { hasAfter: true, hasInvalidTimestamp: true };
          const snapshotWallets = endShift?.auditSnapshot?.walletsAfter;
          if (!snapTime || !snapshotWallets || walletCheck.hasAfter || walletCheck.hasInvalidTimestamp || !coversWalletBalances(snapshotWallets, cur, neededClosingWalletIds)) {
            closingReason = `تعذر التحقق: لا توجد لقطة موثقة تغطي أرصدة المحافظ حتى نهاية ${periodEnd}`;
          } else {
            const walletTotal = snapshotWallets.filter((w: any) => !w.isSystemWallet && String(w.currency || 'EGP').toUpperCase() === cur).reduce((sum: number, w: any) => sum + Number(w.balance || 0), 0);
            actualClosing = money(countedHistoricalVault + walletTotal);
            closingSource = `جرد الخزينة ولقطة المحافظ ليوم ${endClosure.date}`;
          }
        } else {
          actualClosing = countedHistoricalVault;
          closingSource = `جرد الخزينة الموثق ليوم ${endClosure.date}`;
        }
      } else if (endShift?.auditSnapshot) {
        const endSnapTime = getShiftSnapshotTimestamp(endShift);
        const endDaySafeTxs = relevantSafeTxs.filter(tx => {
          const d = toCairoDateKey(tx.createdAt);
          return d === null || d === periodEnd;
        });
        const endDayWalletTxs = storeWalletTxs.filter(tx => {
          if (!walletMatchesCur(tx)) return false;
          const d = toCairoDateKey(tx.createdAt);
          return d === null || d === periodEnd;
        });
        const safeCheck = hasMissingOrAfterMovement(endDaySafeTxs, endSnapTime);
        const walletCheck = hasMissingOrAfterMovement(endDayWalletTxs, endSnapTime);
        const snapCheck = validateShiftSnapshotScope(endShift, cur, snapshot.vaultInitialBalance, safeTxs, neededClosingWalletIds);
        if (safeCheck.hasInvalidTimestamp || walletCheck.hasInvalidTimestamp) {
          closingReason = `تعذر التحقق: توقيت مفقود أو غير صالح في نهاية الفترة (${periodEnd}) أو في لقطة الوردية (${endShift.shiftNumber})`;
        } else if (safeCheck.hasAfter || walletCheck.hasAfter) {
          closingReason = `تعذر التحقق: توجد حركات لاحقة في نهاية الفترة (${periodEnd}) بعد لقطة الوردية (${endShift.shiftNumber}) — لقطة منتصف اليوم لا تكفي لإثبات الإغلاق`;
        } else if (!snapCheck.valid) {
          closingReason = snapCheck.reason;
        } else {
          actualClosing = snapCheck.total;
          closingSource = `لقطة إغلاق الوردية (${endShift.shiftNumber})`;
        }
      } else if (endClosure && endClosure.closingSource !== 'counted_physical') {
        closingReason = `تعذر التحقق: إغلاق ${periodEnd} مشتق دفتريًا وليس جردًا فعليًا مستقلًا`;
      } else {
        closingReason = `تعذر التحقق: لا توجد لقطة إغلاق فعلي موثقة لعملة ${cur} في نهاية الفترة (${periodEnd})`;
      }
    }

    if (openingBalance === null || actualClosing === null) {
      currencyReconciliations.push({
        currency: cur,
        status: 'unverifiable',
        openingBalance,
        openingSource,
        approvedNetFlow,
        expectedClosing: openingBalance !== null ? money(openingBalance + approvedNetFlow) : null,
        actualClosing,
        closingSource,
        difference: null,
        deficitAmount: 0,
        surplusAmount: 0,
        reason: openingReason || closingReason || 'تعذر التحقق من أرصدة الفترة',
        inflow,
        outflow
      });
    } else {
      const expectedClosing = money(openingBalance + approvedNetFlow);
      const difference = money(actualClosing - expectedClosing);
      const hasDiff = Math.abs(difference) >= EPSILON_DIFF;
      const deficitAmount = difference < 0 && hasDiff ? money(Math.abs(difference)) : 0;
      const surplusAmount = difference > 0 && hasDiff ? money(difference) : 0;

      if (hasDiff) {
        addFinding({
          id: `audit:cash:${cur}:${periodStart || 'all'}:${periodEnd || 'now'}`,
          code: 'cash_reconciliation_mismatch',
          severity: 'critical',
          category: 'cash_reconciliation',
          currency: cur,
          amount: difference,
          absAmount: Math.abs(difference),
          title:
            difference < 0
              ? `عجز نقدي غير مفسر بعملة ${cur}`
              : `فائض / زيادة غير مفسرة بعملة ${cur}`,
          description: `الرصيد المتوقع (${expectedClosing} ${cur} = افتتاحي ${openingBalance} + صافي حركة ${approvedNetFlow}) لا يطابق الرصيد الفعلي (${actualClosing} ${cur}) بفارق ${difference} ${cur}`,
          entityType: 'vault',
          entityId: `cash_${cur}`,
          referenceNumber: `${periodStart || 'genesis'}..${periodEnd || todayKey}`,
          routeHint: 'finance_vault'
        });
      }

      currencyReconciliations.push({
        currency: cur,
        status: hasDiff ? 'discrepancy' : 'matched',
        openingBalance,
        openingSource,
        approvedNetFlow,
        expectedClosing,
        actualClosing,
        closingSource,
        difference,
        deficitAmount,
        surplusAmount,
        inflow,
        outflow
      });
    }
  }

  // Informational unified display total ONLY using explicitly documented USD rate (never hardcoded 50)
  let unifiedDisplayTotalEGP: number | null = null;
  if (snapshot.documentedUsdRate !== null && snapshot.documentedUsdRate > 0) {
    const egpRec = currencyReconciliations.find(r => r.currency === 'EGP');
    const usdRec = currencyReconciliations.find(r => r.currency === 'USD');
    if (egpRec && egpRec.actualClosing !== null) {
      const usdActual = usdRec?.actualClosing ?? 0;
      unifiedDisplayTotalEGP = money(egpRec.actualClosing + usdActual * snapshot.documentedUsdRate);
    }
  }

  // =========================================================================
  // 2. PER-OPERATION TICKET PAYMENT, RECEIPT LEDGER & PROFIT AUDIT
  // =========================================================================
  checksExecuted.push('ticket_payment_and_profit');
  const retailNumberCounts = new Map<string, number>();
  for (const t of tickets) {
    if (t.department !== 'dealers' && t.ticketNumber) {
      retailNumberCounts.set(t.ticketNumber, (retailNumberCounts.get(t.ticketNumber) || 0) + 1);
    }
  }

  for (const t of tickets) {
    if (!isIsoInCairoRange(t.createdAt, periodStart, periodEnd)) continue;
    if (!isEligibleTicket(t) || t.status !== 'completed') continue;

    const grossSale = money(
      t.totalProductsAmount !== undefined && t.totalProductsAmount !== null
        ? Number(t.totalProductsAmount)
        : Number(t.requiredAmount || 0) +
          Number(t.cashbackUsed || 0) +
          Number(t.referralBalanceUsed || 0) +
          Number(t.accountBalanceUsed || 0) +
          Number(t.couponDiscountAmount || 0)
    );
    const hasExplicitCost =
      (t.totalCostAmount !== undefined && t.totalCostAmount !== null && Number.isFinite(Number(t.totalCostAmount))) ||
      (t.costPrice !== undefined && t.costPrice !== null && Number.isFinite(Number(t.costPrice)));
    const actualCost = money(Number(t.totalCostAmount ?? t.costPrice ?? 0));
    const fixedCost = money(Number(t.fixedCostAmount ?? t.pricingSnapshot?.fixedCostEGP ?? 0));
    const cbEarned = money(Number(t.cashbackEarned ?? 0));
    const refEarned = money(Number(t.referralCommissionEarned ?? 0));

    const calc = calculateTicketFinancials({
      grossSellingPriceEGP: grossSale,
      commercialDiscountEGP: Number(t.couponDiscountAmount || 0),
      cashbackUsed: Number(t.cashbackUsed || 0),
      referralBalanceUsed: Number(t.referralBalanceUsed || 0),
      accountBalanceUsed: Number(t.accountBalanceUsed || 0),
      receivedCashEGP: t.receivedAmount !== undefined ? t.receivedAmount : 0,
      actualFIFOCostEGP: actualCost,
      operatingExpensesEGP: fixedCost,
      cashbackEarnedEGP: cbEarned,
      referralCommissionEarnedEGP: refEarned
    });

    if (hasExplicitCost && t.netProfit !== undefined && t.netProfit !== null) {
      const recordedProfit = money(Number(t.netProfit));
      const profitDelta = money(recordedProfit - calc.netProfitEGP);
      if (Math.abs(profitDelta) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:tkt_profit:${t.id}`,
          code: 'ticket_profit_mismatch',
          severity: 'critical',
          category: 'ticket_accounting',
          currency: 'EGP',
          amount: profitDelta,
          absAmount: Math.abs(profitDelta),
          title: `فرق في معادلة ربح التذكرة #${t.ticketNumber || t.id}`,
          description: `الربح المسجل (${recordedProfit} ج.م) يختلف عن الربح المحسوب من مكونات التذكرة (${calc.netProfitEGP} ج.م) بفارق ${profitDelta} ج.م`,
          entityType: 'ticket',
          entityId: t.id,
          referenceNumber: t.ticketNumber,
          createdAt: t.createdAt,
          routeHint: 'tickets'
        });
      }
    }

    if (t.overpaymentAmount !== undefined && t.overpaymentAmount !== null) {
      const recordedOver = money(Number(t.overpaymentAmount));
      const overDelta = money(recordedOver - calc.overpaymentEGP);
      if (Math.abs(overDelta) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:tkt_overpay:${t.id}`,
          code: 'ticket_overpayment_mismatch',
          severity: 'critical',
          category: 'ticket_accounting',
          currency: 'EGP',
          amount: overDelta,
          absAmount: Math.abs(overDelta),
          title: `فرق في فائض الدفع (الأمانة) للتذكرة #${t.ticketNumber || t.id}`,
          description: `الفائض المسجل (${recordedOver} ج.م) لا يطابق المحسوب (${calc.overpaymentEGP} ج.م)`,
          entityType: 'ticket',
          entityId: t.id,
          referenceNumber: t.ticketNumber,
          createdAt: t.createdAt,
          routeHint: 'tickets'
        });
      }
    }

    // Verify receipt ledger matching for unsettled completed cash tickets
    const receivedCash = money(Number(t.receivedAmount ?? 0));
    if (receivedCash > 0 && t.paymentWalletId && !t.shiftSettlementId) {
      const matchingReceipts = storeWalletTxs.filter(tx => {
        if (tx.auditOnly || tx.walletId !== t.paymentWalletId || tx.type !== 'deposit') return false;
        const taggedToThis = tx.sourceTicketId === t.id;
        const legacyUniqueNumber =
          !tx.sourceTicketId &&
          t.ticketNumber &&
          retailNumberCounts.get(t.ticketNumber) === 1 &&
          (tx.sourceTicketNumber === t.ticketNumber || tx.referenceNumber === t.ticketNumber);
        const matchesTicketReceipt =
          taggedToThis || (tx.sourceType === 'ticket' && legacyUniqueNumber);
        const matchesEditCorrection =
          tx.receiptAdjustmentType === 'ticket_receipt_correction' &&
          (tx.sourceTicketId === t.id ||
            (typeof tx.referenceNumber === 'string' && tx.referenceNumber.includes(`:${t.id}:`)));
        return matchesTicketReceipt || matchesEditCorrection;
      });
      const receiptOutCorrections = storeWalletTxs.filter(
        tx =>
          !tx.auditOnly &&
          tx.walletId === t.paymentWalletId &&
          tx.type === 'withdrawal' &&
          tx.receiptAdjustmentType === 'ticket_receipt_correction' &&
          (tx.sourceTicketId === t.id ||
            (typeof tx.referenceNumber === 'string' && tx.referenceNumber.includes(`:${t.id}:`)))
      );
      const ledgerNetCash = money(
        matchingReceipts.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0) -
          receiptOutCorrections.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0)
      );
      const cashDelta = money(ledgerNetCash - receivedCash);
      if (Math.abs(cashDelta) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:tkt_receipt:${t.id}`,
          code: 'ticket_receipt_ledger_mismatch',
          severity: 'critical',
          category: 'ticket_accounting',
          currency: 'EGP',
          amount: cashDelta,
          absAmount: Math.abs(cashDelta),
          title: `عدم تطابق تحصيل التذكرة #${t.ticketNumber || t.id} مع سجل محفظة الاستقبال`,
          description: `صافي التحصيل بسجل المحفظة (${ledgerNetCash} ج.م) يختلف عن المبلغ المستلم بالتذكرة (${receivedCash} ج.م)`,
          entityType: 'ticket',
          entityId: t.id,
          referenceNumber: t.ticketNumber,
          createdAt: t.createdAt,
          routeHint: 'tickets'
        });
      }
    }

    // Verify customer credit usage identity & ledger proof
    const trustDeducted = isTicketTrustDeducted(t);
    const creditSources: Array<{
      walletType: 'cashback' | 'referral' | 'account_balance';
      used: number;
      label: string;
    }> = [
      { walletType: 'cashback', used: money(Number(t.cashbackUsed || 0)), label: 'الكاش باك' },
      { walletType: 'referral', used: money(Number(t.referralBalanceUsed || 0)), label: 'الإحالات' },
      {
        walletType: 'account_balance',
        used: trustDeducted ? money(Number(t.accountBalanceUsed || 0)) : 0,
        label: 'الأمانات'
      }
    ];

    const anyCreditUsed = creditSources.some(s => s.used > 0);
    if (anyCreditUsed) {
      const cid = typeof t.customerId === 'string' ? t.customerId.trim() : '';
      const cust = cid ? customers.find(c => c.id === cid) : undefined;
      const totalUsed = money(creditSources.reduce((s, c) => s + c.used, 0));
      if (!cid || !cust) {
        addFinding({
          id: `audit:tkt_credit_cust:${t.id}`,
          code: 'ticket_credit_missing_customer',
          severity: 'critical',
          category: 'ticket_accounting',
          currency: 'EGP',
          amount: -totalUsed,
          absAmount: totalUsed,
          title: `استخدام رصيد عميل بدون هوية صالحة في التذكرة #${t.ticketNumber || t.id}`,
          description: `تم استخدام أرصدة بقيمة ${totalUsed} ج.م دون ربط التذكرة بمعرف عميل موجود`,
          entityType: 'ticket',
          entityId: t.id,
          referenceNumber: t.ticketNumber,
          createdAt: t.createdAt,
          routeHint: 'tickets'
        });
      } else {
        for (const src of creditSources) {
          if (src.used <= 0) continue;
          const byTicket = unifiedLedger.filter(
            u => !u.fraudExcluded && u.walletType === src.walletType && u.type === 'redeemed' && u.ticketId === t.id
          );
          const matchedRows =
            byTicket.length > 0
              ? byTicket
              : t.ticketNumber && retailNumberCounts.get(t.ticketNumber) === 1
              ? unifiedLedger.filter(
                  u =>
                    !u.fraudExcluded &&
                    !u.ticketId &&
                    u.walletType === src.walletType &&
                    u.type === 'redeemed' &&
                    u.orderNumber === t.ticketNumber
                )
              : [];
          const ledgerUsed = money(
            matchedRows
              .filter(u => u.customerId === cid)
              .reduce((s, u) => s + Math.abs(Number(u.amount || 0)), 0)
          );
          const wrongOwnerUsed = money(
            matchedRows
              .filter(u => u.customerId !== cid)
              .reduce((s, u) => s + Math.abs(Number(u.amount || 0)), 0)
          );
          const delta = money(ledgerUsed - src.used);
          if (wrongOwnerUsed > 0 || Math.abs(delta) >= EPSILON_DIFF) {
            addFinding({
              id: `audit:tkt_credit_ledger:${t.id}:${src.walletType}`,
              code: 'ticket_credit_ledger_mismatch',
              severity: 'critical',
              category: 'ticket_accounting',
              currency: 'EGP',
              amount: wrongOwnerUsed > 0 ? -wrongOwnerUsed : delta,
              absAmount: wrongOwnerUsed > 0 ? wrongOwnerUsed : Math.abs(delta),
              title: `عدم تطابق قيد استهلاك ${src.label} للتذكرة #${t.ticketNumber || t.id}`,
              description:
                wrongOwnerUsed > 0
                  ? `قيد استهلاك ${src.label} مسجل لمالك مختلف عن صاحب التذكرة`
                  : `قيد استهلاك ${src.label} (${ledgerUsed} ج.م) لا يطابق قيمة الاستخدام بالتذكرة (${src.used} ج.م)`,
              entityType: 'ticket',
              entityId: t.id,
              referenceNumber: t.ticketNumber,
              createdAt: t.createdAt,
              routeHint: 'tickets'
            });
          }
        }
      }
    }
  }

  // Dealer tickets component & profit equation audit
  for (const dt of dealerTickets) {
    if (!isIsoInCairoRange(dt.createdAt, periodStart, periodEnd)) continue;
    if (!isEligibleTicket(dt) || dt.status !== 'completed') continue;
    const hasExplicitCost =
      (dt.totalCostAmount !== undefined && dt.totalCostAmount !== null && Number.isFinite(Number(dt.totalCostAmount))) ||
      (dt.costPrice !== undefined && dt.costPrice !== null && Number.isFinite(Number(dt.costPrice)));
    if (!hasExplicitCost || dt.netProfit === undefined || dt.netProfit === null) continue;
    const grossSale = money(
      dt.totalProductsAmount !== undefined && dt.totalProductsAmount !== null
        ? Number(dt.totalProductsAmount)
        : Number(dt.requiredAmount || 0)
    );
    const calc = calculateTicketFinancials({
      grossSellingPriceEGP: grossSale,
      commercialDiscountEGP: Number(dt.couponDiscountAmount || 0),
      cashbackUsed: Number(dt.cashbackUsed || 0),
      referralBalanceUsed: Number(dt.referralBalanceUsed || 0),
      accountBalanceUsed: Number(dt.accountBalanceUsed || 0),
      receivedCashEGP: dt.receivedAmount !== undefined ? dt.receivedAmount : 0,
      actualFIFOCostEGP: money(Number(dt.totalCostAmount ?? dt.costPrice ?? 0)),
      operatingExpensesEGP: money(Number(dt.fixedCostAmount ?? dt.pricingSnapshot?.fixedCostEGP ?? 0)),
      cashbackEarnedEGP: money(Number(dt.cashbackEarned ?? 0)),
      referralCommissionEarnedEGP: money(Number(dt.referralCommissionEarned ?? 0))
    });
    const delta = money(Number(dt.netProfit) - calc.netProfitEGP);
    if (Math.abs(delta) >= EPSILON_DIFF) {
      addFinding({
        id: `audit:dlr_profit:${dt.id}`,
        code: 'dealer_ticket_profit_mismatch',
        severity: 'critical',
        category: 'ticket_accounting',
        currency: 'EGP',
        amount: delta,
        absAmount: Math.abs(delta),
        title: `فرق في ربح تذكرة التاجر #${dt.ticketNumber || dt.id}`,
        description: `الربح المسجل (${dt.netProfit} ج.م) يختلف عن المحسوب (${calc.netProfitEGP} ج.م)`,
        entityType: 'ticket',
        entityId: dt.id,
        referenceNumber: dt.ticketNumber,
        createdAt: dt.createdAt,
        routeHint: 'dealers'
      });
    }
  }

  // =========================================================================
  // 3. BALANCE WITHDRAWAL SOURCE & BEFORE/AFTER AUDIT
  // =========================================================================
  checksExecuted.push('withdrawal_source_and_balance');
  for (const w of withdrawals) {
    if (!isIsoInCairoRange(w.createdAt, periodStart, periodEnd)) continue;
    const isDealer = w.partyType === 'dealer';
    const party = isDealer
      ? dealers.find(d => d.id === w.partyId)
      : customers.find(c => c.id === w.partyId);

    if (!party) {
      addFinding({
        id: `audit:wd_party:${w.id}`,
        code: 'withdrawal_invalid_party',
        severity: 'critical',
        category: 'withdrawal_integrity',
        currency: 'EGP',
        amount: -Number(w.totalAmount || 0),
        absAmount: Number(w.totalAmount || 0),
        title: `سحب رصيد بدون طرف صالح #${w.id}`,
        description: `عملية السحب (${w.id}) تشير إلى ${isDealer ? 'تاجر' : 'عميل'} غير موجود (${w.partyId})`,
        entityType: 'withdrawal',
        entityId: w.id,
        referenceNumber: w.id,
        createdAt: w.createdAt,
        routeHint: 'withdrawals'
      });
    }

    const itemsSum = money((w.items || []).reduce((s, it) => s + Number(it.amount || 0), 0));
    const headerDelta = money(itemsSum - Number(w.totalAmount || 0));
    if (Math.abs(headerDelta) >= EPSILON_DIFF) {
      addFinding({
        id: `audit:wd_sum:${w.id}`,
        code: 'withdrawal_total_mismatch',
        severity: 'critical',
        category: 'withdrawal_integrity',
        currency: 'EGP',
        amount: headerDelta,
        absAmount: Math.abs(headerDelta),
        title: `عدم تطابق مجموع بنود السحب #${w.id}`,
        description: `مجموع البنود (${itemsSum} ج.م) لا يساوي إجمالي المستند (${w.totalAmount} ج.م)`,
        entityType: 'withdrawal',
        entityId: w.id,
        referenceNumber: w.id,
        createdAt: w.createdAt,
        routeHint: 'withdrawals'
      });
    }

    for (const item of w.items || []) {
      const expectedAfter = money(Number(item.balanceBefore || 0) - Number(item.amount || 0));
      const balDelta = money(Number(item.balanceAfter || 0) - expectedAfter);
      if (Math.abs(balDelta) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:wd_item_bal:${w.id}:${item.id}`,
          code: 'withdrawal_balance_math_mismatch',
          severity: 'critical',
          category: 'withdrawal_integrity',
          currency: 'EGP',
          amount: balDelta,
          absAmount: Math.abs(balDelta),
          title: `فرق قبل/بعد السحب #${w.id} (${item.walletName})`,
          description: `الرصيد قبل (${item.balanceBefore}) - المسحوب (${item.amount}) يجب أن يساوي ${expectedAfter} وليس ${item.balanceAfter}`,
          entityType: 'withdrawal',
          entityId: w.id,
          referenceNumber: w.id,
          createdAt: w.createdAt,
          routeHint: 'withdrawals'
        });
      }

      if (!isDealer) {
        const expectedTreasury = WITHDRAWAL_WALLET_TO_TREASURY[item.walletType];
        if (item.legacySafeWithdrawal || item.sourceTreasuryId !== expectedTreasury) {
          addFinding({
            id: `audit:wd_src:${w.id}:${item.id}`,
            code: 'withdrawal_wrong_source_treasury',
            severity: 'critical',
            category: 'withdrawal_integrity',
            currency: 'EGP',
            amount: -Number(item.amount || 0),
            absAmount: Number(item.amount || 0),
            title: `مصدر صرف خاطئ في السحب #${w.id}`,
            description: `تم الصرف من (${item.sourceTreasuryId || 'غير محدد'}) بدل الخزنة المختصة (${expectedTreasury})`,
            entityType: 'withdrawal',
            entityId: w.id,
            referenceNumber: w.id,
            createdAt: w.createdAt,
            routeHint: 'withdrawals'
          });
        } else if (item.treasuryTransactionId) {
          const tTx = storeWalletTxs.find(tx => tx.id === item.treasuryTransactionId);
          if (!tTx || tTx.walletId !== expectedTreasury || Math.abs(money(Number(tTx.amount) - Number(item.amount))) >= EPSILON_DIFF) {
            addFinding({
              id: `audit:wd_tr_tx:${w.id}:${item.id}`,
              code: 'withdrawal_treasury_ledger_missing',
              severity: 'critical',
              category: 'withdrawal_integrity',
              currency: 'EGP',
              amount: -Number(item.amount || 0),
              absAmount: Number(item.amount || 0),
              title: `نقص أو عدم تطابق قيد الخزنة للسحب #${w.id}`,
              description: `قيد الخزنة (${item.treasuryTransactionId}) مفقود أو لا يطابق مبلغ السحب (${item.amount} ج.م)`,
              entityType: 'withdrawal',
              entityId: w.id,
              referenceNumber: w.id,
              createdAt: w.createdAt,
              routeHint: 'withdrawals'
            });
          }
        }
      }
    }
  }

  // =========================================================================
  // 4. PROFILE BALANCE VS INDEPENDENT LEDGER REPLAY PARITY
  // =========================================================================
  checksExecuted.push('customer_profile_vs_ledger');
  const checkLedgerParity = (
    profiles: AuditPartyProfile[],
    ledgerRows: UnifiedWalletTransaction[],
    entityType: 'customer' | 'dealer'
  ) => {
    const ledgerByParty = new Map<
      string,
      { cashback: number; referral: number; account_balance: number; hasCb: boolean; hasRef: boolean; hasMain: boolean }
    >();
    for (const row of ledgerRows) {
      if (row.fraudExcluded || !row.customerId) continue;
      const entry = ledgerByParty.get(row.customerId) || {
        cashback: 0,
        referral: 0,
        account_balance: 0,
        hasCb: false,
        hasRef: false,
        hasMain: false
      };
      const delta = unifiedWalletDelta(row);
      if (row.walletType === 'cashback') {
        entry.cashback = money(entry.cashback + delta);
        entry.hasCb = true;
      } else if (row.walletType === 'referral') {
        entry.referral = money(entry.referral + delta);
        entry.hasRef = true;
      } else if (row.walletType === 'account_balance') {
        entry.account_balance = money(entry.account_balance + delta);
        entry.hasMain = true;
      }
      ledgerByParty.set(row.customerId, entry);
    }

    for (const p of profiles) {
      const l = ledgerByParty.get(p.id);
      const checks: Array<{
        key: 'cashback' | 'referral' | 'account_balance';
        label: string;
        profileVal: number;
        ledgerVal: number;
        hasLedger: boolean;
      }> = [
        {
          key: 'cashback',
          label: 'الكاش باك',
          profileVal: money(Number(p.cashbackBalance || 0)),
          ledgerVal: l ? l.cashback : 0,
          hasLedger: Boolean(l?.hasCb)
        },
        {
          key: 'referral',
          label: 'الإحالات',
          profileVal: money(Number(p.referralWalletBalance || 0)),
          ledgerVal: l ? l.referral : 0,
          hasLedger: Boolean(l?.hasRef)
        },
        {
          key: 'account_balance',
          label: 'الرصيد الأساسي',
          profileVal: money(Number(p.accountBalance || 0)),
          ledgerVal: l ? l.account_balance : 0,
          hasLedger: Boolean(l?.hasMain)
        }
      ];
      for (const chk of checks) {
        if (!chk.hasLedger && chk.profileVal === 0) continue;
        const diff = money(chk.profileVal - chk.ledgerVal);
        if (Math.abs(diff) >= EPSILON_DIFF) {
          addFinding({
            id: `audit:parity:${entityType}:${p.id}:${chk.key}`,
            code: 'profile_ledger_mismatch',
            severity: 'critical',
            category: 'profile_ledger_parity',
            currency: 'EGP',
            amount: diff,
            absAmount: Math.abs(diff),
            title: `عدم تطابق ملف ${p.name} (${chk.label}) مع سجل الحركات`,
            description: `الرصيد بالملف (${chk.profileVal} ج.م) يختلف عن صافي السجل (${chk.ledgerVal} ج.م) بفارق ${diff} ج.م`,
            entityType,
            entityId: p.id,
            referenceNumber: p.code || p.phone,
            routeHint: entityType === 'customer' ? 'customers' : 'dealers'
          });
        }
      }
    }
  };
  checkLedgerParity(customers, unifiedLedger, 'customer');
  checkLedgerParity(dealers, dealerUnifiedLedger, 'dealer');

  // =========================================================================
  // 5. TREASURY LIABILITY FUNDING & PROFIT CONSERVATION AUDIT
  // =========================================================================
  checksExecuted.push('treasury_liability_funding');
  const separateTreasuries = wallets.filter(w => w.type === 'treasury');
  const systemWallets = wallets.filter(w => w.isSystemWallet);
  const treasuryCards = buildUnifiedTreasuryCards({
    treasuries: separateTreasuries,
    systemWallets,
    tickets,
    customers,
    storeWalletTransactions: storeWalletTxs,
    settlements
  });
  for (const card of treasuryCards) {
    if (Math.abs(card.unexplainedDiff) >= EPSILON_DIFF) {
      addFinding({
        id: `audit:treasury_diff:${card.treasuryId}`,
        code: 'treasury_unexplained_diff',
        severity: 'critical',
        category: 'treasury_funding',
        currency: 'EGP',
        amount: card.unexplainedDiff,
        absAmount: Math.abs(card.unexplainedDiff),
        title: `فرق تمويل غير مفسر في ${card.name}`,
        description: `الرصيد الممول والمتاح لا يطابق الحقوق/الالتزامات أو المخصصات بفارق ${card.unexplainedDiff} ج.م`,
        entityType: 'treasury',
        entityId: card.treasuryId,
        routeHint: 'customer_finance'
      });
    }
  }

  // Verify profit transfer movements between treasury_profits and vault_main conserve cash
  for (const tx of storeWalletTxs) {
    if (tx.auditOnly || tx.walletId !== 'treasury_profits') continue;
    if (tx.sourceType === 'transfer' && tx.type === 'withdrawal' && tx.referenceNumber) {
      const baseRef = String(tx.referenceNumber).replace(/:treasury_profits$/, '');
      const matchingSafeIn = safeTxs.find(
        s => s.category === 'treasury_transfer' && (s.referenceId === baseRef || s.operationNumber === baseRef)
      );
      if (!matchingSafeIn || Math.abs(money(Number(matchingSafeIn.amount) - Number(tx.amount))) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:profit_xfer:${tx.id}`,
          code: 'treasury_transfer_unmatched',
          severity: 'critical',
          category: 'treasury_funding',
          currency: 'EGP',
          amount: -Number(tx.amount || 0),
          absAmount: Number(tx.amount || 0),
          title: `تحويل ربح غير متوازن من خزنة الأرباح للرئيسية (${baseRef})`,
          description: `تم خصم ${tx.amount} ج.م من خزنة الأرباح دون قيد مقابل متساوٍ في الخزنة الرئيسية`,
          entityType: 'treasury',
          entityId: 'treasury_profits',
          referenceNumber: baseRef,
          createdAt: tx.createdAt,
          routeHint: 'customer_finance'
        });
      }
    }
  }

  // =========================================================================
  // 6. DUPLICATE POSTINGS AUDIT
  // =========================================================================
  checksExecuted.push('duplicate_system_posting');
  const seenTicketWalletPosts = new Map<string, StoreWalletTransaction>();
  for (const tx of storeWalletTxs) {
    if (tx.auditOnly || !tx.sourceTicketId || tx.receiptAdjustmentType === 'ticket_receipt_correction') continue;
    if (tx.sourceType === 'ticket' || tx.sourceType === 'refund') {
      const k = `${tx.walletId}::${tx.sourceTicketId}::${tx.sourceType}::${tx.type}`;
      const prev = seenTicketWalletPosts.get(k);
      if (prev) {
        addFinding({
          id: `audit:dup_wtx:${tx.id}`,
          code: 'duplicate_wallet_posting',
          severity: 'critical',
          category: 'duplicate_posting',
          currency: String(tx.currency || 'EGP'),
          amount: Number(tx.amount || 0),
          absAmount: Math.abs(Number(tx.amount || 0)),
          title: `ترحيل مكرر لحركة محفظة (${tx.walletName || tx.walletId})`,
          description: `تكرار قيد ${tx.sourceType}/${tx.type} للتذكرة ${tx.sourceTicketNumber || tx.sourceTicketId}`,
          entityType: 'wallet',
          entityId: tx.walletId,
          referenceNumber: tx.referenceNumber || tx.sourceTicketNumber,
          createdAt: tx.createdAt,
          routeHint: 'customer_finance'
        });
      } else {
        seenTicketWalletPosts.set(k, tx);
      }
    }
  }

  // =========================================================================
  // 7. WALLET MULTI-LINE & CONTINUITY INTEGRITY AUDIT
  // =========================================================================
  checksExecuted.push('ledger_balance_continuity');
  for (const w of wallets) {
    if (!w.isSystemWallet && w.numbers && w.numbers.length > 0) {
      const lineSum = money(w.numbers.reduce((s, n) => s + Number(n.currentBalance || 0), 0));
      const diff = money(Number(w.balance || 0) - lineSum);
      if (Math.abs(diff) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:wallet_lines:${w.id}`,
          code: 'wallet_lines_balance_mismatch',
          severity: 'critical',
          category: 'balance_continuity',
          currency: String(w.currency || 'EGP'),
          amount: diff,
          absAmount: Math.abs(diff),
          title: `عدم تطابق رصيد محفظة ${w.name} مع مجموع خطوطها`,
          description: `رصيد المحفظة (${w.balance}) يختلف عن مجموع أرصدة الخطوط (${lineSum}) بفارق ${diff}`,
          entityType: 'wallet',
          entityId: w.id,
          createdAt: w.updatedAt,
          routeHint: 'wallets'
        });
      }
    }
  }

  // =========================================================================
  // 8. SHIFT SETTLEMENT BALANCE AUDIT
  // =========================================================================
  checksExecuted.push('shift_settlement_balance');
  for (const s of settlements) {
    const settlementDay = toCairoDateKey(s.closedAt || s.endTime || s.createdAt);
    const inPeriod = settlementDay
      ? (!periodStart || settlementDay >= periodStart) && (!periodEnd || settlementDay <= periodEnd)
      : isIsoInCairoRange(s.closedAt || s.endTime || s.createdAt, periodStart, periodEnd);
    if (!inPeriod) continue;

    if (s.settlementMode === 'distribution_v2' && s.distributionSources && s.distribution) {
      const srcSum = money(Object.values(s.distributionSources).reduce((a, b) => a + Number(b || 0), 0));
      const dstSum = money(Object.values(s.distribution).reduce((a, b) => a + Number(b || 0), 0));
      const diff = money(dstSum - srcSum);
      if (Math.abs(diff) >= EPSILON_DIFF) {
        addFinding({
          id: `audit:shift_dist:${s.id}`,
          code: 'shift_distribution_imbalance',
          severity: 'critical',
          category: 'shift_settlement',
          currency: 'EGP',
          amount: diff,
          absAmount: Math.abs(diff),
          title: `عدم توازن تصفية الوردية ${s.shiftNumber}`,
          description: `مجموع الموزع (${dstSum} ج.م) لا يساوي المسحوب من المصادر (${srcSum} ج.م)`,
          entityType: 'settlement',
          entityId: s.id,
          referenceNumber: s.shiftNumber,
          createdAt: s.closedAt || s.createdAt,
          routeHint: 'settlements'
        });
      }
    }

    const diff = money(Number(s.difference || 0));
    const hasDiff = Math.abs(diff) >= EPSILON_DIFF;
    if (!hasDiff) continue;

    const deficitItems = s.deficits || [];
    const hasResolvedDeficits =
      deficitItems.length > 0 &&
      deficitItems.every(
        d =>
          d.status === 'resolved_deducted' ||
          d.status === 'resolved_store_loss' ||
          d.status === 'resolved_adjusted'
      );
    const resolvedDeficitTotal = money(
      deficitItems
        .filter(
          d =>
            d.status === 'resolved_deducted' ||
            d.status === 'resolved_store_loss' ||
            d.status === 'resolved_adjusted'
        )
        .reduce((sum, d) => sum + Number(d.deficitAmount || 0), 0)
    );
    const varianceCoveredByResolvedDeficits =
      diff < 0 && hasResolvedDeficits && Math.abs(Math.abs(diff) - resolvedDeficitTotal) < EPSILON_DIFF;

    if (varianceCoveredByResolvedDeficits && s.status === 'verified') {
      continue;
    }

    const performer = s.closedBy || s.employeeName;

    if (s.status === 'open') {
      addFinding({
        id: `audit:shift_diff:${s.id}`,
        code: 'settlement_open_difference',
        severity: 'warning',
        category: 'shift_settlement',
        currency: 'EGP',
        amount: diff,
        absAmount: Math.abs(diff),
        title: `تسوية وردية مفتوحة بفرق ${formatNativeCurrency(diff, 'EGP')}`,
        description: `الوردية ${s.shiftNumber} لا تزال مفتوحة بفارق غير مصفّر (${formatNativeCurrency(diff, 'EGP')})`,
        entityType: 'settlement',
        entityId: s.id,
        referenceNumber: s.shiftNumber,
        createdAt: s.closedAt || s.createdAt,
        routeHint: 'finance_settlements'
      });
    } else if ((s.status === 'closed' || s.status === 'verified') && !performer) {
      addFinding({
        id: `audit:shift_diff:${s.id}`,
        code: 'settlement_difference_unverified',
        severity: 'critical',
        category: 'shift_settlement',
        currency: 'EGP',
        amount: diff,
        absAmount: Math.abs(diff),
        title: `فرق وردية مغلق بدون موثّق أو اعتماد`,
        description: `الوردية ${s.shiftNumber} تحمل فرق ${formatNativeCurrency(diff, 'EGP')} دون توثيق القائم بالإغلاق أو المعتمد`,
        entityType: 'settlement',
        entityId: s.id,
        referenceNumber: s.shiftNumber,
        createdAt: s.closedAt || s.createdAt,
        routeHint: 'finance_settlements'
      });
    } else {
      addFinding({
        id: `audit:shift_diff:${s.id}`,
        code: 'shift_reported_difference',
        severity: Math.abs(diff) >= 50 || s.status === 'shortage' ? 'critical' : 'warning',
        category: 'shift_settlement',
        currency: 'EGP',
        amount: diff,
        absAmount: Math.abs(diff),
        title: `فرق وردية مُبلَّغ (${s.status === 'verified' ? 'معتمد بفرق' : 'غير مسوّى بالعجز/العهدة'})`,
        description: `الوردية ${s.shiftNumber} (${performer}): فرق بقيمة ${formatNativeCurrency(diff, 'EGP')} غير مغطى بسند تسوية عجز معتمد`,
        entityType: 'settlement',
        entityId: s.id,
        referenceNumber: s.shiftNumber,
        createdAt: s.closedAt || s.createdAt,
        routeHint: 'finance_settlements'
      });
    }
  }

  // =========================================================================
  // 9. DEPARTMENT ISOLATION AUDIT
  // =========================================================================
  checksExecuted.push('department_isolation');
  for (const dt of dealerTickets) {
    const dtUnified = dealerUnifiedLedger.filter(u => u.ticketId === dt.id);
    void dtUnified;
    // Retail ledger must NEVER contain dealer ticket references
    const leakedRetail = unifiedLedger.find(u => u.ticketId === dt.id);
    if (leakedRetail) {
      addFinding({
        id: `audit:iso:dlr_in_cust_ledger:${dt.id}`,
        code: 'department_cross_contamination',
        severity: 'critical',
        category: 'department_isolation',
        currency: 'EGP',
        amount: Math.abs(Number(leakedRetail.amount || 0)),
        absAmount: Math.abs(Number(leakedRetail.amount || 0)),
        title: `تداخل أقسام: قيد تاجر داخل سجل الزبائن`,
        description: `حركة التذكرة #${dt.ticketNumber || dt.id} الخاصة بالتجار ظهرت في سجل الزبائن`,
        entityType: 'ticket',
        entityId: dt.id,
        referenceNumber: dt.ticketNumber,
        createdAt: dt.createdAt,
        routeHint: 'dealers'
      });
    }
  }
  const dealerWalletIds = new Set(dealerWallets.map(w => w.id));
  for (const dtx of dealerWalletTxs) {
    if (dtx.walletId && dtx.walletId.startsWith('treasury_') && !dealerWalletIds.has(dtx.walletId)) {
      addFinding({
        id: `audit:iso:dlr_tx_in_cust_treasury:${dtx.id}`,
        code: 'department_cross_contamination',
        severity: 'critical',
        category: 'department_isolation',
        currency: 'EGP',
        amount: Math.abs(Number(dtx.amount || 0)),
        absAmount: Math.abs(Number(dtx.amount || 0)),
        title: `تداخل أقسام: حركة تجار تستهدف خزنة زبائن`,
        description: `حركة التاجر ${dtx.id} تشير إلى ${dtx.walletId}`,
        entityType: 'wallet',
        entityId: dtx.walletId,
        referenceNumber: dtx.referenceNumber,
        createdAt: dtx.createdAt,
        routeHint: 'dealers'
      });
    }
  }

  // Final status aggregation (opposite-sign errors NEVER cancel because absAmount is summed;
  // different currencies NEVER merge into a single currency-less figure!)
  const criticalCount = findings.filter(f => f.severity === 'critical').length;
  const warningCount = findings.filter(f => f.severity === 'warning').length;
  const discrepancyCount = findings.length;

  const totalsMap = new Map<string, CurrencyDiscrepancyTotal>();
  for (const f of findings) {
    const fCur = String(f.currency || 'EGP').toUpperCase();
    const curEntry = totalsMap.get(fCur) || {
      currency: fCur,
      totalAbsolute: 0,
      signedTotal: 0,
      findingCount: 0,
      criticalCount: 0,
      warningCount: 0
    };
    curEntry.totalAbsolute = money(curEntry.totalAbsolute + f.absAmount);
    curEntry.signedTotal = money(curEntry.signedTotal + f.amount);
    curEntry.findingCount += 1;
    if (f.severity === 'critical') curEntry.criticalCount += 1;
    else curEntry.warningCount += 1;
    totalsMap.set(fCur, curEntry);
  }
  const discrepancyTotalsByCurrency = Array.from(totalsMap.values());
  const totalAbsoluteByCurrency: Record<string, number> = {};
  for (const entry of discrepancyTotalsByCurrency) {
    totalAbsoluteByCurrency[entry.currency] = entry.totalAbsolute;
  }

  // Only provide single scalar totalAbsoluteDiscrepancy when zero discrepancies or EGP-only discrepancies exist;
  // mixed currencies MUST remain separated unless explicitly converted via documentedUsdRate.
  const nonEgpTotals = discrepancyTotalsByCurrency.filter(c => c.currency !== 'EGP');
  const totalAbsoluteDiscrepancy: number | null =
    findings.length === 0
      ? 0
      : nonEgpTotals.length === 0
      ? money(totalAbsoluteByCurrency.EGP || 0)
      : null;

  const documentedUsdRate =
    snapshot.documentedUsdRate !== null && Number.isFinite(snapshot.documentedUsdRate) && snapshot.documentedUsdRate > 0
      ? snapshot.documentedUsdRate
      : null;
  const documentedUsdRateSource = documentedUsdRate !== null ? snapshot.documentedUsdRateSource || null : null;
  const documentedUsdRateUpdatedAt = documentedUsdRate !== null ? snapshot.documentedUsdRateUpdatedAt || null : null;

  const unsupportedCurrencies = discrepancyTotalsByCurrency.filter(c => c.currency !== 'EGP' && c.currency !== 'USD');
  let convertedDiscrepancyTotalEGP: number | null = null;
  if (documentedUsdRate !== null && unsupportedCurrencies.length === 0 && discrepancyTotalsByCurrency.length > 0) {
    convertedDiscrepancyTotalEGP = money(
      (totalAbsoluteByCurrency.EGP || 0) + (totalAbsoluteByCurrency.USD || 0) * documentedUsdRate
    );
  }

  const hasUnverifiableCurrency = currencyReconciliations.some(r => r.status === 'unverifiable');

  const status: FinancialAuditReport['status'] =
    discrepancyCount > 0 ? 'discrepancy' : hasUnverifiableCurrency ? 'unverifiable' : 'matched';

  return {
    checkedAt,
    trigger,
    periodStart,
    periodEnd,
    status,
    discrepancyCount,
    criticalCount,
    warningCount,
    totalAbsoluteDiscrepancy,
    discrepancyTotalsByCurrency,
    totalAbsoluteByCurrency,
    currencyReconciliations,
    documentedUsdRate,
    documentedUsdRateSource,
    documentedUsdRateUpdatedAt,
    convertedDiscrepancyTotalEGP,
    unifiedDisplayTotalEGP,
    findings,
    checksExecuted
  };
}
