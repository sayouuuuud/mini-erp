import type { CustomerTicket } from '../types/customer.types';
import type { StoreWalletTransaction } from '../types/topup.types';
import { isActualWalletMovement, money, ticketContribution } from './systemWalletProjection';

function parseValidTimestamp(value?: string): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// Ticket earnings describe the cash; they are not another cash account. Track
// which earnings have already funded a payment, including payments before close.
export function remainingTicketProfits(tickets: CustomerTicket[], movements: StoreWalletTransaction[], paid = new Map<string, number>()) {
  const remaining = new Map(tickets.map(t => [t.id, Math.max(0, ticketContribution(t, 'profits'))]));
  const activeMovements = movements.filter(
    tx => !tx.reclassifiedToTreasuryAt && isActualWalletMovement(tx) && ['withdrawal', 'transfer_out'].includes(tx.type) && money(tx.amount) > 0
  );

  for (const tx of activeMovements) {
    if (!tx.profitTicketAllocations) continue;
    for (const [id, amount] of Object.entries(tx.profitTicketAllocations)) {
      paid.set(id, money((paid.get(id) || 0) + amount));
      remaining.set(id, money(Math.max(0, (remaining.get(id) || 0) - amount)));
    }
  }

  const legacyMovements = activeMovements.filter(tx => !tx.profitTicketAllocations);
  if (legacyMovements.length === 0) {
    return remaining;
  }

  for (const tx of legacyMovements) {
    if (parseValidTimestamp(tx.createdAt) === null) {
      throw new Error(
        `تعذر إثبات أسبقية سحب الأرباح القديم (${tx.referenceNumber || tx.id}) لغياب تاريخ صالح للحركة؛ راجع السجل قبل التصفية`
      );
    }
  }
  const orderedLegacy = [...legacyMovements].sort(
    (a, b) => parseValidTimestamp(a.createdAt)! - parseValidTimestamp(b.createdAt)! || String(a.id || '').localeCompare(String(b.id || ''))
  );

  // Non-affecting tickets (remaining profit <= 0) never need timestamps to prove chronology.
  const affectingTickets = tickets.filter(t => (remaining.get(t.id) || 0) > 0);
  for (const t of affectingTickets) {
    if (parseValidTimestamp(t.createdAt) === null) {
      throw new Error(
        `تعذر إثبات أسبقية سحب الأرباح القديم (${orderedLegacy[0].referenceNumber || orderedLegacy[0].id}) لغياب تاريخ صالح للتذكرة (${t.ticketNumber || t.id})؛ راجع السجل قبل التصفية`
      );
    }
  }
  const orderedAffecting = [...affectingTickets].sort(
    (a, b) => parseValidTimestamp(a.createdAt)! - parseValidTimestamp(b.createdAt)! || String(a.id || '').localeCompare(String(b.id || ''))
  );

  for (const tx of orderedLegacy) {
    const txTs = parseValidTimestamp(tx.createdAt)!;
    // Legacy payments have no ticket allocation. Apply them chronologically;
    // future tickets cannot fund a past payment.
    let unpaid = money(tx.amount);
    for (const t of orderedAffecting) {
      const ticketTs = parseValidTimestamp(t.createdAt)!;
      if (ticketTs > txTs || unpaid <= 0) continue;
      const take = Math.min(remaining.get(t.id) || 0, unpaid);
      if (take <= 0) continue;
      paid.set(t.id, money((paid.get(t.id) || 0) + take));
      remaining.set(t.id, money((remaining.get(t.id) || 0) - take));
      unpaid = money(unpaid - take);
    }
  }
  return remaining;
}
