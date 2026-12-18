import type { Customer, CustomerTicket } from '../../types/customer.types';
import type { ShiftSettlement } from '../../types/finance.types';
import type { StoreWallet, StoreWalletTransaction } from '../../types/topup.types';
import { remainingTicketProfits } from '../profitFunding';
import {
  calculateReservedTreasuryBalances,
  TREASURIES,
  TREASURY_LEDGER_MAP,
  type TreasuryKind
} from '../shiftDistribution';
import {
  isActualWalletMovement,
  isEligibleTicket,
  money,
  retainedTicketRatio,
  ticketContribution
} from '../systemWalletProjection';
import { isStoreWalletTxPositive } from '../../utils/formatters';

export interface TreasuryTicketContributionRef {
  ticketId: string;
  ticketNumber: string;
  customerName: string;
  status: CustomerTicket['status'];
  reservedAmount: number;
  accrualAmount: number;
  createdAt: string;
}

export interface TreasuryMovementRef {
  id: string;
  walletId: string;
  type: StoreWalletTransaction['type'];
  amount: number;
  signedAmount: number;
  balanceBefore?: number;
  balanceAfter?: number;
  description: string;
  referenceNumber?: string;
  sourceTicketId?: string;
  sourceTicketNumber?: string;
  sourceType?: string;
  createdAt: string;
}

export interface UnifiedTreasuryCardData {
  kind: TreasuryKind;
  treasuryId: string;
  linkedSystemWalletId: string;
  name: string;
  isLiabilityTreasury: boolean;
  isProfitsTreasury: boolean;
  isOperatingExpensesTreasury: boolean;
  /** First metric always shown on card */
  availableForPayout: number;
  /** Actual cash sitting inside the separate treasury wallet */
  funded: number;
  /** Credit already deducted/spent in active unsettled tickets (cashback, referrals, deducted trust) */
  reserved: number;
  /** Earned/held accruals in open unsettled tickets waiting for shift close */
  pendingNewAccruals: number;
  /** Authoritative customer balance obligations (liability treasuries only) */
  customerLiabilities: number;
  /** Customer negative balances / debts (reported separately for trust) */
  customerShortages: number;
  /** Profits treasury: total realized profit from eligible completed tickets */
  realizedProfit?: number;
  /** Profits treasury: total withdrawn/transferred profits */
  withdrawnProfit?: number;
  /** Profits treasury: realized - withdrawn (+ settled losses / manual additions) */
  ledgerAvailable?: number;
  /** Operating expenses treasury: total allocated from tickets */
  allocatedExpenses?: number;
  /** Operating expenses treasury: total spent/withdrawn */
  spentExpenses?: number;
  /** Legacy shift allocation portion transferred into Main Vault before distribution_v2 */
  legacyAllocatedAmount: number;
  /** Any unexplained discrepancy in EGP (exact to 0.01) */
  unexplainedDiff: number;
  contributingTickets: TreasuryTicketContributionRef[];
  recentMovements: TreasuryMovementRef[];
}

export interface BuildUnifiedTreasuryCardsInput {
  treasuries: StoreWallet[];
  systemWallets: StoreWallet[];
  tickets: CustomerTicket[];
  customers: Customer[];
  storeWalletTransactions: StoreWalletTransaction[];
  settlements: ShiftSettlement[];
}

function normalizeMovementRef(tx: StoreWalletTransaction): TreasuryMovementRef {
  const positive = isStoreWalletTxPositive(tx);
  const absAmt = money(Math.abs(Number(tx.amount || 0)));
  return {
    id: tx.id,
    walletId: tx.walletId,
    type: tx.type,
    amount: absAmt,
    signedAmount: positive ? absAmt : -absAmt,
    balanceBefore: tx.balanceBefore,
    balanceAfter: tx.balanceAfter,
    description: tx.description,
    referenceNumber: tx.referenceNumber,
    sourceTicketId: tx.sourceTicketId,
    sourceTicketNumber: tx.sourceTicketNumber,
    sourceType: tx.sourceType,
    createdAt: tx.createdAt
  };
}

export function buildUnifiedTreasuryCards(
  input: BuildUnifiedTreasuryCardsInput
): UnifiedTreasuryCardData[] {
  const customerTickets = (input.tickets || []).filter(t => t.department !== 'dealers');
  const customers = input.customers || [];
  const ledger = input.storeWalletTransactions || [];
  const settlements = input.settlements || [];
  const reservedMap = calculateReservedTreasuryBalances(customerTickets);

  const wProfitsLedger = ledger.filter(t => t.walletId === 'w_profits');
  const remainingProfits = remainingTicketProfits(customerTickets, wProfitsLedger);

  const pendingReservationHeld = money(
    customerTickets
      .filter(
        t =>
          isEligibleTicket(t) &&
          (t.isReservation || t.operationMode === 'reservation') &&
          t.status !== 'completed'
      )
      .reduce(
        (sum, t) =>
          sum +
          money(Number(t.reservationTrustHeld ?? t.receivedAmount ?? 0) * retainedTicketRatio(t)),
        0
      )
  );

  const legacyTotals = settlements.reduce(
    (acc, s) => {
      if (s.legacyAllocation) {
        acc.profits = money(acc.profits + Number(s.legacyAllocation.netProfit || 0));
        acc.cashback = money(acc.cashback + Number(s.legacyAllocation.cashback || 0));
        acc.referrals = money(acc.referrals + Number(s.legacyAllocation.referrals || 0));
        acc.trust = money(acc.trust + Number(s.legacyAllocation.trust || 0));
        acc.operating_expenses = money(
          acc.operating_expenses + Number(s.legacyAllocation.expenses || 0)
        );
      }
      return acc;
    },
    { profits: 0, cashback: 0, referrals: 0, trust: 0, operating_expenses: 0 }
  );

  return TREASURIES.map(({ kind, id: treasuryId, name }) => {
    const linkedSystemWalletId = TREASURY_LEDGER_MAP[kind].ledgerWalletId;
    const treasury = input.treasuries.find(w => w.id === treasuryId || w.treasuryKind === kind);
    const funded = money(Number(treasury?.balance || 0));

    const treasuryMovements = ledger
      .filter(tx => !tx.auditOnly && tx.walletId === treasuryId)
      .sort(
        (a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
          String(b.id || '').localeCompare(String(a.id || ''))
      )
      .map(normalizeMovementRef);

    const legacyAllocatedAmount = legacyTotals[kind] || 0;

    if (kind === 'cashback' || kind === 'referrals' || kind === 'trust') {
      const reserved = reservedMap[kind];
      const availableForPayout = money(funded - reserved);

      let pendingNewAccruals = 0;
      const contributingTickets: TreasuryTicketContributionRef[] = [];

      for (const t of customerTickets) {
        if (t.shiftSettlementId || !isEligibleTicket(t)) continue;
        const ratio = retainedTicketRatio(t);
        let reservedAmt = 0;
        if (kind === 'cashback') {
          reservedAmt = money(Number(t.cashbackUsed || 0) * ratio);
        } else if (kind === 'referrals') {
          reservedAmt = money(Number(t.referralBalanceUsed || 0) * ratio);
        } else if (kind === 'trust') {
          const isRes = Boolean(t.isReservation || t.operationMode === 'reservation');
          const trustDeducted = t.creditDeducted === true || (t.creditDeducted !== false && !isRes);
          reservedAmt = trustDeducted ? money(Number(t.accountBalanceUsed || 0) * ratio) : 0;
        }

        const accrualAmt = money(ticketContribution(t, kind));
        pendingNewAccruals = money(pendingNewAccruals + accrualAmt);

        if (reservedAmt > 0 || accrualAmt !== 0) {
          contributingTickets.push({
            ticketId: t.id,
            ticketNumber: t.ticketNumber,
            customerName: t.customerName,
            status: t.status,
            reservedAmount: reservedAmt,
            accrualAmount: accrualAmt,
            createdAt: t.createdAt
          });
        }
      }

      let customerLiabilities = 0;
      let customerShortages = 0;
      if (kind === 'cashback') {
        customerLiabilities = money(
          customers.reduce((s, c) => s + Number(c.cashbackBalance || 0), 0)
        );
      } else if (kind === 'referrals') {
        customerLiabilities = money(
          customers.reduce((s, c) => s + Number(c.referralWalletBalance || 0), 0)
        );
      } else {
        customerLiabilities = money(
          customers.reduce((s, c) => s + Math.max(0, Number(c.accountBalance || 0)), 0) +
            pendingReservationHeld
        );
        customerShortages = money(
          customers.reduce((s, c) => s + Math.abs(Math.min(0, Number(c.accountBalance || 0))), 0)
        );
      }

      const unexplainedDiff = money(
        availableForPayout + pendingNewAccruals + legacyAllocatedAmount - customerLiabilities
      );

      return {
        kind,
        treasuryId,
        linkedSystemWalletId,
        name,
        isLiabilityTreasury: true,
        isProfitsTreasury: false,
        isOperatingExpensesTreasury: false,
        availableForPayout,
        funded,
        reserved,
        pendingNewAccruals,
        customerLiabilities,
        customerShortages,
        legacyAllocatedAmount,
        unexplainedDiff,
        contributingTickets: contributingTickets.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
        recentMovements: treasuryMovements.slice(0, 30)
      };
    }

    if (kind === 'profits') {
      const completedEligible = customerTickets.filter(
        t => isEligibleTicket(t) && t.status === 'completed'
      );
      const realizedProfit = money(
        completedEligible.reduce((s, t) => s + ticketContribution(t, 'profits'), 0)
      );

      const actualWProfitMovements = wProfitsLedger.filter(
        tx => !tx.auditOnly && !tx.reclassifiedToTreasuryAt && isActualWalletMovement(tx)
      );
      const withdrawnFromWProfits = money(
        actualWProfitMovements
          .filter(tx => !isStoreWalletTxPositive(tx))
          .reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0)
      );
      const settledLoss = money(
        actualWProfitMovements
          .filter(tx => tx.sourceType === 'loss_settlement')
          .reduce((s, tx) => s + Number(tx.amount || 0), 0)
      );
      const incomingNonLoss = money(
        actualWProfitMovements
          .filter(tx => tx.sourceType !== 'loss_settlement' && isStoreWalletTxPositive(tx))
          .reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0)
      );

      // Also include any direct manual withdrawals on treasury_profits that have no matching w_profits row
      const wProfitRefs = new Set(
        actualWProfitMovements
          .filter(tx => !isStoreWalletTxPositive(tx) && tx.referenceNumber)
          .map(tx => String(tx.referenceNumber))
      );
      const directTreasuryOut = money(
        ledger
          .filter(
            tx =>
              !tx.auditOnly &&
              tx.walletId === treasuryId &&
              ['withdrawal', 'transfer_out'].includes(tx.type) &&
              tx.sourceType !== 'transfer' &&
              !(tx.referenceNumber && wProfitRefs.has(String(tx.referenceNumber).replace(/:treasury_profits$/, '')))
          )
          .reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0)
      );

      const withdrawnProfit = money(withdrawnFromWProfits + directTreasuryOut);
      const ledgerAvailable = money(
        realizedProfit + incomingNonLoss + settledLoss - withdrawnProfit
      );

      let pendingNewAccruals = 0;
      const contributingTickets: TreasuryTicketContributionRef[] = [];
      for (const t of completedEligible) {
        if (t.shiftSettlementId) continue;
        const contrib = ticketContribution(t, 'profits');
        const openProfit = contrib < 0 ? contrib : remainingProfits.get(t.id) || 0;
        pendingNewAccruals = money(pendingNewAccruals + openProfit);
        if (openProfit !== 0) {
          contributingTickets.push({
            ticketId: t.id,
            ticketNumber: t.ticketNumber,
            customerName: t.customerName,
            status: t.status,
            reservedAmount: 0,
            accrualAmount: openProfit,
            createdAt: t.createdAt
          });
        }
      }

      const unexplainedDiff = money(
        funded + pendingNewAccruals + legacyAllocatedAmount - ledgerAvailable
      );

      return {
        kind,
        treasuryId,
        linkedSystemWalletId,
        name,
        isLiabilityTreasury: false,
        isProfitsTreasury: true,
        isOperatingExpensesTreasury: false,
        availableForPayout: funded,
        funded,
        reserved: 0,
        pendingNewAccruals,
        customerLiabilities: 0,
        customerShortages: 0,
        realizedProfit,
        withdrawnProfit,
        ledgerAvailable,
        legacyAllocatedAmount,
        unexplainedDiff,
        contributingTickets: contributingTickets.sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        ),
        recentMovements: treasuryMovements.slice(0, 30)
      };
    }

    // operating_expenses
    const completedEligible = customerTickets.filter(
      t => isEligibleTicket(t) && t.status === 'completed'
    );
    const allocatedExpenses = money(
      completedEligible.reduce((s, t) => s + ticketContribution(t, 'operating_expenses'), 0)
    );

    const wOpExActualOut = ledger
      .filter(
        tx =>
          !tx.auditOnly &&
          tx.walletId === 'w_operating_expenses' &&
          !tx.reclassifiedToTreasuryAt &&
          isActualWalletMovement(tx) &&
          !isStoreWalletTxPositive(tx)
      )
      .map(tx => ({
        ref: tx.referenceNumber ? String(tx.referenceNumber) : `w:${tx.id}`,
        amount: Math.abs(Number(tx.amount || 0))
      }));

    const seenOpExRefs = new Set<string>(wOpExActualOut.map(x => x.ref));
    let spentExpenses = money(wOpExActualOut.reduce((s, x) => s + x.amount, 0));

    for (const tx of ledger) {
      if (
        tx.auditOnly ||
        tx.walletId !== treasuryId ||
        tx.reclassifiedToTreasuryAt ||
        !['withdrawal', 'transfer_out'].includes(tx.type)
      ) {
        continue;
      }
      const normalizedRef = tx.referenceNumber
        ? String(tx.referenceNumber).replace(/:treasury_operating_expenses$/, '')
        : `t:${tx.id}`;
      if (seenOpExRefs.has(normalizedRef)) continue;
      seenOpExRefs.add(normalizedRef);
      spentExpenses = money(spentExpenses + Math.abs(Number(tx.amount || 0)));
    }

    let pendingNewAccruals = 0;
    const contributingTickets: TreasuryTicketContributionRef[] = [];
    for (const t of completedEligible) {
      if (t.shiftSettlementId) continue;
      const openOp = money(ticketContribution(t, 'operating_expenses'));
      pendingNewAccruals = money(pendingNewAccruals + openOp);
      if (openOp !== 0) {
        contributingTickets.push({
          ticketId: t.id,
          ticketNumber: t.ticketNumber,
          customerName: t.customerName,
          status: t.status,
          reservedAmount: 0,
          accrualAmount: openOp,
          createdAt: t.createdAt
        });
      }
    }

    const expectedOpExRemaining = money(allocatedExpenses - spentExpenses);
    const unexplainedDiff = money(
      funded + pendingNewAccruals + legacyAllocatedAmount - expectedOpExRemaining
    );

    return {
      kind,
      treasuryId,
      linkedSystemWalletId,
      name,
      isLiabilityTreasury: false,
      isProfitsTreasury: false,
      isOperatingExpensesTreasury: true,
      availableForPayout: funded,
      funded,
      reserved: 0,
      pendingNewAccruals,
      customerLiabilities: 0,
      customerShortages: 0,
      allocatedExpenses,
      spentExpenses,
      legacyAllocatedAmount,
      unexplainedDiff,
      contributingTickets: contributingTickets.sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      ),
      recentMovements: treasuryMovements.slice(0, 30)
    };
  });
}
