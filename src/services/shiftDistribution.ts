import type { CustomerTicket } from '../types/customer.types';
import type { StoreWallet, StoreWalletTransaction } from '../types/topup.types';
import { isEligibleTicket, money, retainedTicketRatio, ticketContribution } from './systemWalletProjection';
import { remainingTicketProfits } from './profitFunding';

export const TREASURIES = [
  {kind:'profits',id:'treasury_profits',name:'خزنة الأرباح'},
  {kind:'cashback',id:'treasury_cashback',name:'خزنة الكاش باك'},
  {kind:'referrals',id:'treasury_referrals',name:'خزنة الإحالات'},
  {kind:'trust',id:'treasury_trust',name:'خزنة الأمانات'},
  {kind:'operating_expenses',id:'treasury_operating_expenses',name:'خزنة مصاريف التشغيل'}
] as const;
export type TreasuryKind = typeof TREASURIES[number]['kind'];
export type DistributionAmounts = Record<'goods'|'profits'|'cashback'|'referrals'|'trust'|'operating_expenses',number>;
export const TREASURY_LEDGER_MAP = {
  profits: { treasuryId: 'treasury_profits', ledgerWalletId: 'w_profits' },
  cashback: { treasuryId: 'treasury_cashback', ledgerWalletId: 'w_cashback' },
  referrals: { treasuryId: 'treasury_referrals', ledgerWalletId: 'w_referrals' },
  trust: { treasuryId: 'treasury_trust', ledgerWalletId: 'w_trust' },
  operating_expenses: { treasuryId: 'treasury_operating_expenses', ledgerWalletId: 'w_operating_expenses' }
} as const;

export const WITHDRAWAL_WALLET_TO_TREASURY = {
  cashback: 'treasury_cashback',
  referral: 'treasury_referrals',
  main: 'treasury_trust'
} as const;

export const WITHDRAWAL_WALLET_TO_SYSTEM = {
  cashback: 'w_cashback',
  referral: 'w_referrals',
  main: 'w_trust'
} as const;

export interface ShiftDistributionCreditContext {
  customers?: Array<{ id?: string }>;
  unifiedLedger?: Array<{
    id?: string;
    customerId?: string;
    walletType?: string;
    type?: string;
    amount?: number;
    orderNumber?: string;
    ticketId?: string;
    fraudExcluded?: boolean;
  }>;
}

export function isTicketTrustDeducted(t: CustomerTicket): boolean {
  const isReservation = Boolean(t.isReservation || t.operationMode === 'reservation');
  return t.creditDeducted === true || (t.creditDeducted !== false && !isReservation);
}

export function calculateReservedTreasuryBalances(
  tickets: CustomerTicket[]
): Record<'cashback' | 'referrals' | 'trust', number> {
  let cashback = 0;
  let referrals = 0;
  let trust = 0;

  for (const t of tickets) {
    if (t.department === 'dealers' || t.shiftSettlementId || !isEligibleTicket(t)) {
      continue;
    }
    const r = retainedTicketRatio(t);
    cashback = money(cashback + money(Number(t.cashbackUsed || 0) * r));
    referrals = money(referrals + money(Number(t.referralBalanceUsed || 0) * r));

    if (isTicketTrustDeducted(t)) {
      trust = money(trust + money(Number(t.accountBalanceUsed || 0) * r));
    }
  }

  return { cashback, referrals, trust };
}

export const treasuryWallet = (kind: TreasuryKind): StoreWallet => {
  const t=TREASURIES.find(t=>t.kind===kind)!;
  return {id:t.id,name:t.name,type:'treasury',treasuryKind:kind,currency:'EGP',balance:0,controlledBy:'owner',allowWithdrawal:true,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'};
};

export function buildShiftDistribution(
  allTickets: CustomerTicket[],
  ticketIds: string[],
  wallets: StoreWallet[],
  ledger: StoreWalletTransaction[],
  creditContext?: ShiftDistributionCreditContext
) {
  const ids=new Set(ticketIds);
  const tickets=allTickets.filter(t=>ids.has(t.id));
  if(!ids.size || ids.size!==ticketIds.length || tickets.length!==ids.size || tickets.some(t=>t.status!=='completed'||t.shiftSettlementId)) throw new Error('لا توجد تذاكر جديدة صالحة للتصفية أو تمت تسويتها؛ حدّث الشاشة');
  const paid=new Map<string,number>();remainingTicketProfits(allTickets,ledger.filter(t=>t.walletId==='w_profits'),paid);
  const sum=(type:string)=>money(tickets.reduce((s,t)=>s+ticketContribution(t,type),0));
  const previousProfit=money(tickets.reduce((s,t)=>s+(paid.get(t.id)||0),0));
  const destinations:DistributionAmounts={goods:money(tickets.reduce((s,t)=>s+money(Number(t.totalCostAmount||0)*retainedTicketRatio(t)),0)),profits:money(sum('profits')-previousProfit),cashback:sum('cashback'),referrals:sum('referrals'),trust:sum('trust'),operating_expenses:sum('operating_expenses')};
  const ticketNumberCounts = new Map<string, number>();
  for (const t of allTickets) {
    if (t.department !== 'dealers' && t.ticketNumber) {
      ticketNumberCounts.set(t.ticketNumber, (ticketNumberCounts.get(t.ticketNumber) ?? 0) + 1);
    }
  }
  const claimedUnifiedIds = new Set<string>();
  const verifyTicketCreditUsage = (
    t: CustomerTicket,
    cid: string,
    walletType: 'cashback' | 'referral' | 'account_balance',
    fullAmount: number,
    label: string
  ) => {
    if (!creditContext?.unifiedLedger) return;
    const rows = creditContext.unifiedLedger;
    const byId = rows.filter(
      tx => !tx.fraudExcluded && tx.walletType === walletType && tx.type === 'redeemed' && tx.ticketId === t.id
    );
    if (byId.length > 0) {
      if (byId.some(tx => tx.customerId !== cid)) {
        throw new Error(`قيد استخدام ${label} للتذكرة #${t.ticketNumber} (${t.id}) مسجل لمالك مختلف عن صاحب التذكرة؛ تتطلب الحالة مراجعة يدوية`);
      }
      if (byId.some(tx => !tx.id || claimedUnifiedIds.has(tx.id))) {
        throw new Error(`قيد استخدام ${label} للتذكرة #${t.ticketNumber} (${t.id}) مكرر أو مستخدم مسبقًا لتذكرة أخرى`);
      }
      const matchedSum = money(byId.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0));
      if (matchedSum !== money(fullAmount)) {
        throw new Error(`مبلغ قيد استخدام ${label} (${matchedSum} ج.م) لا يطابق قيمة الاستخدام بالتذكرة (${money(fullAmount)} ج.م) للتذكرة #${t.ticketNumber}`);
      }
      for (const tx of byId) {
        claimedUnifiedIds.add(tx.id!);
      }
      return;
    }

    // Legacy fallback (untagged entries without ticketId): strictly requires unique customer ticketNumber & matching owner
    const tNum = typeof t.ticketNumber === 'string' ? t.ticketNumber : '';
    const untaggedByNumber = tNum
      ? rows.filter(
          tx => !tx.fraudExcluded && !tx.ticketId && tx.walletType === walletType && tx.type === 'redeemed' && tx.orderNumber === tNum
        )
      : [];
    if (untaggedByNumber.length > 0 && ticketNumberCounts.get(tNum) !== 1) {
      throw new Error(`روابط استخدام ${label} التاريخية للتذكرة #${t.ticketNumber} (${t.id}) ملتبسة بسبب تكرار رقم التذكرة؛ تتطلب الحالة مراجعة يدوية`);
    }
    if (untaggedByNumber.length === 0) {
      throw new Error(`لا يوجد قيد استخدام ${label} مطابق للتذكرة #${t.ticketNumber} (${t.id})؛ تتطلب الحالة مراجعة يدوية`);
    }
    if (untaggedByNumber.some(tx => tx.customerId !== cid)) {
      throw new Error(`قيد استخدام ${label} للتذكرة #${t.ticketNumber} (${t.id}) مسجل لمالك مختلف عن صاحب التذكرة؛ تتطلب الحالة مراجعة يدوية`);
    }
    if (untaggedByNumber.some(tx => !tx.id || claimedUnifiedIds.has(tx.id))) {
      throw new Error(`قيد استخدام ${label} للتذكرة #${t.ticketNumber} (${t.id}) مكرر أو مستخدم مسبقًا لتذكرة أخرى`);
    }
    const matchedSum = money(untaggedByNumber.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0));
    if (matchedSum !== money(fullAmount)) {
      throw new Error(`مبلغ قيد استخدام ${label} (${matchedSum} ج.م) لا يطابق قيمة الاستخدام بالتذكرة (${money(fullAmount)} ج.م) للتذكرة #${t.ticketNumber}`);
    }
    for (const tx of untaggedByNumber) {
      claimedUnifiedIds.add(tx.id!);
    }
  };

  const credits={cashback:0,referrals:0,trust:0};
  for(const t of tickets){
    const r=retainedTicketRatio(t);
    const fullCb=money(Number(t.cashbackUsed||0));
    const fullRf=money(Number(t.referralBalanceUsed||0));
    const fullTrust=money(Number(t.accountBalanceUsed||0));
    const usedCb=money(fullCb*r);
    const usedRf=money(fullRf*r);
    const usedTrust=money(fullTrust*r);

    if(usedTrust>0 && !isTicketTrustDeducted(t)){
      throw new Error(`لا يمكن اعتماد تمويل رصيد أمانات غير مخصوم للتذكرة #${t.ticketNumber} (${t.id})؛ راجع خصم الرصيد قبل التصفية`);
    }

    if(usedCb>0 || usedRf>0 || usedTrust>0){
      const rawCid = typeof t.customerId === 'string' ? t.customerId : '';
      const trimmedCid = rawCid.trim();
      if(!trimmedCid || rawCid !== trimmedCid){
        throw new Error(`لا يمكن اعتماد تمويل رصيد عميل بدون معرف عميل صالح للتذكرة #${t.ticketNumber} (${t.id})؛ راجع هوية صاحب الرصيد قبل التصفية`);
      }
      if(creditContext?.customers && !creditContext.customers.some(c => c.id === trimmedCid)){
        throw new Error(`لا يمكن اعتماد تمويل رصيد عميل غير موجود (${trimmedCid}) للتذكرة #${t.ticketNumber} (${t.id})؛ تتطلب الحالة مراجعة يدوية`);
      }
      if(usedCb>0) verifyTicketCreditUsage(t, trimmedCid, 'cashback', fullCb, 'الكاش باك');
      if(usedRf>0) verifyTicketCreditUsage(t, trimmedCid, 'referral', fullRf, 'الإحالات');
      if(usedTrust>0) verifyTicketCreditUsage(t, trimmedCid, 'account_balance', fullTrust, 'الأمانات');
    }

    credits.cashback=money(credits.cashback+usedCb);
    credits.referrals=money(credits.referrals+usedRf);
    credits.trust=money(credits.trust+usedTrust);
  }

  // Strictly match each ticket's expected cash receipt to its designated operating wallet, line, and ledger deposit
  const expectedByWallet: Record<string, number> = {};
  const expectedByLine = new Map<string, Map<string, number>>();
  const matchedWalletsMap = new Map<string, StoreWallet>();
  for (const t of tickets) {
    const expectedCash = money(Number(t.receivedAmount ?? t.requiredAmount ?? 0) * retainedTicketRatio(t));
    if (expectedCash <= 0) continue;

    const targetWallet = wallets.find(
      w => !w.isSystemWallet && w.type === 'operating' && (
        (t.paymentWalletId && w.id === t.paymentWalletId) ||
        (!t.paymentWalletId && t.paymentWallet && w.name === t.paymentWallet)
      )
    );
    if (!targetWallet) {
      throw new Error(`محفظة الاستقبال غير موجودة أو غير صالحة للتذكرة #${t.ticketNumber}`);
    }
    if (targetWallet.currency !== 'EGP') {
      throw new Error('توجد أرصدة استقبال بعملة أخرى؛ طابق العملة قبل تصفية الجنيه');
    }

    const matchingReceipts = ledger.filter(tx => {
      if (tx.walletId !== targetWallet.id || tx.currency !== 'EGP') return false;
      const isDeposit = tx.type === 'deposit';
      const isTaggedCorrectionWithdrawal =
        tx.type === 'withdrawal' &&
        tx.sourceType === 'ticket' &&
        Boolean(tx.sourceTicketId) &&
        tx.sourceTicketId === t.id &&
        tx.receiptAdjustmentType === 'ticket_receipt_correction' &&
        Boolean(tx.receiptAdjustmentRef);
      if (!isDeposit && !isTaggedCorrectionWithdrawal) return false;
      if (tx.sourceType && tx.sourceType !== 'ticket') return false;
      if (tx.sourceTicketId) return tx.sourceTicketId === t.id;
      const reference = tx.sourceTicketNumber || tx.referenceNumber;
      return !!reference && reference === t.ticketNumber && ticketNumberCounts.get(reference) === 1;
    });

    const receiptSum = money(
      matchingReceipts.reduce(
        (s, tx) => s + (tx.type === 'withdrawal' ? -Math.abs(Number(tx.amount || 0)) : Math.abs(Number(tx.amount || 0))),
        0
      )
    );
    if (receiptSum <= 0 || receiptSum < expectedCash || (retainedTicketRatio(t) === 1 && receiptSum !== expectedCash)) {
      throw new Error(`لا يوجد إيصال تحصيل مطابق للتذكرة #${t.ticketNumber} على محفظة ${targetWallet.name}`);
    }

    const lines = targetWallet.numbers ?? [];
    if (lines.length) {
      const lineNets = new Map<string, number>();
      for (const receipt of matchingReceipts) {
        const candidates = lines.filter(line =>
          (!receipt.walletNumberId || line.id === receipt.walletNumberId) &&
          (!receipt.receivingPhoneNumber || line.phoneNumber === receipt.receivingPhoneNumber)
        );
        // Legacy receipts may omit the line only if the wallet has just one.
        if (candidates.length !== 1 || !candidates[0].id) {
          throw new Error(`خط تحصيل التذكرة #${t.ticketNumber} غير محدد أو غير مطابق للإيصال`);
        }
        const cid = candidates[0].id;
        const signed = receipt.type === 'withdrawal' ? -Math.abs(Number(receipt.amount || 0)) : Math.abs(Number(receipt.amount || 0));
        lineNets.set(cid, money((lineNets.get(cid) ?? 0) + signed));
      }
      for (const [, net] of lineNets.entries()) {
        if (net < 0) {
          throw new Error(`خط تحصيل التذكرة #${t.ticketNumber} غير مطابق للإيصال`);
        }
      }
      const positiveLines = Array.from(lineNets.entries()).filter(([, net]) => net > 0);
      if (positiveLines.length !== 1 || money(positiveLines[0][1]) !== receiptSum) {
        throw new Error(`خط تحصيل التذكرة #${t.ticketNumber} غير محدد أو غير مطابق للإيصال`);
      }
      const finalLine = lines.find(l => l.id === positiveLines[0][0]);
      if (!finalLine?.id ||
          (t.paymentWalletNumberId && t.paymentWalletNumberId !== finalLine.id) ||
          (t.paymentReceivedPhone && t.paymentReceivedPhone !== finalLine.phoneNumber)) {
        throw new Error(`خط تحصيل التذكرة #${t.ticketNumber} غير مطابق للإيصال`);
      }
      const amounts = expectedByLine.get(targetWallet.id) ?? new Map<string, number>();
      amounts.set(finalLine.id, money((amounts.get(finalLine.id) ?? 0) + expectedCash));
      expectedByLine.set(targetWallet.id, amounts);
    } else if (t.paymentWalletNumberId || matchingReceipts.some(tx => tx.walletNumberId)) {
      throw new Error(`خط تحصيل التذكرة #${t.ticketNumber} غير موجود في المحفظة`);
    }

    expectedByWallet[targetWallet.id] = money((expectedByWallet[targetWallet.id] || 0) + expectedCash);
    matchedWalletsMap.set(targetWallet.id, targetWallet);
  }

  // Subtract prior direct profit withdrawals already deducted from matched operating wallets
  const prepaidFromWallet: Record<string, number> = {};
  for (const tx of ledger) {
    if (tx.walletId !== 'w_profits' || tx.reclassifiedToTreasuryAt) continue;
    if (tx.type !== 'withdrawal' && tx.type !== 'transfer_out') continue;
    if (!tx.profitTicketAllocations || !tx.cashSourceAllocations) continue;
    const totalTicketAlloc = money(Object.values(tx.profitTicketAllocations).reduce((s, v) => s + Number(v || 0), 0));
    const matchedTicketAlloc = money(
      Object.entries(tx.profitTicketAllocations)
        .filter(([tid]) => ids.has(tid))
        .reduce((s, [, v]) => s + Number(v || 0), 0)
    );
    if (matchedTicketAlloc <= 0 || totalTicketAlloc <= 0) continue;
    const shareRatio = matchedTicketAlloc / totalTicketAlloc;
    for (const [wid, amt] of Object.entries(tx.cashSourceAllocations)) {
      if (expectedByWallet[wid] !== undefined) {
        prepaidFromWallet[wid] = money((prepaidFromWallet[wid] || 0) + money(Number(amt || 0) * shareRatio));
      }
    }
  }

  const sources:Record<string,number>={};
  const matchedReception = Array.from(matchedWalletsMap.values());
  for (const w of matchedReception) {
    const expectedNet = money((expectedByWallet[w.id] || 0) - (prepaidFromWallet[w.id] || 0));
    const diff = money(w.balance - expectedNet);
    if (diff !== 0) {
      throw new Error(`فرق غير مخصص بقيمة ${diff} جنيه بين النقد والتذاكر. راجع الأرصدة الافتتاحية والتذاكر غير المكتملة؛ لن يُحسب الفرق كبضاعة أو ربح تلقائيًا`);
    }
    const lines = w.numbers ?? [];
    if (lines.length && (
      new Set(lines.map(line => line.id)).size !== lines.length ||
      money(lines.reduce((total, line) => total + (line.currentBalance || 0), 0)) !== money(w.balance)
    )) {
      throw new Error(`أرصدة خطوط ${w.name} غير متطابقة مع إجمالي المحفظة`);
    }
    const prepaid = prepaidFromWallet[w.id] ?? 0;
    if (prepaid !== 0 && lines.length > 1) {
      throw new Error(`السحب السابق من ${w.name} مسجل على مستوى المحفظة؛ راجع توزيعه على الخطوط قبل التصفية`);
    }
    for (const line of lines) {
      const expected = money((expectedByLine.get(w.id)?.get(line.id) ?? 0) - prepaid);
      if (expected < 0 || money(line.currentBalance || 0) !== expected) {
        throw new Error(`رصيد خط ${line.phoneNumber} في ${w.name} لا يطابق التحصيل المخصص له`);
      }
    }
    if (expectedNet > 0) {
      sources[w.id] = expectedNet;
    }
  }

  for(const [kind,amount] of Object.entries(credits))if(amount>0)sources[TREASURIES.find(t=>t.kind===kind)!.id]=amount;
  for(const [kind,value] of Object.entries(destinations))if(value<0){if(kind!=='profits')throw new Error('مخصص مالي سالب يحتاج مراجعة');const id='treasury_profits';sources[id]=money((sources[id]||0)-value);destinations.profits=0;}

  // Protect funded treasury cash reserved for OTHER unsettled customer tickets
  const otherReserved = calculateReservedTreasuryBalances(allTickets.filter(t => !ids.has(t.id)));
  for (const kind of ['cashback', 'referrals', 'trust'] as const) {
    const meta = TREASURIES.find(t => t.kind === kind)!;
    const w = wallets.find(x => x.id === meta.id);
    const beforeBal = money(w?.balance || 0);
    const usedHere = credits[kind];
    if (usedHere > 0 && beforeBal < usedHere) {
      throw new Error(`رصيد ${w?.name || meta.name} غير كافٍ لتغطية الأرصدة المستخدمة أو الخسارة؛ يلزم تمويلها أولًا`);
    }
    const remainingAfterClose = money(beforeBal - usedHere);
    if ((usedHere > 0 || otherReserved[kind] > 0) && remainingAfterClose < otherReserved[kind]) {
      throw new Error(`رصيد ${w?.name || meta.name} المتبقي (${remainingAfterClose} ج.م) لا يكفي لتغطية المحجوز لتذاكر أخرى (${otherReserved[kind]} ج.م)`);
    }
  }

  for(const [id,amount] of Object.entries(sources)){const w=wallets.find(w=>w.id===id);if(!w||w.balance<amount)throw new Error('رصيد '+(w?.name||TREASURIES.find(t=>t.id===id)?.name||id)+' غير كافٍ لتغطية الأرصدة المستخدمة أو الخسارة؛ يلزم تمويلها أولًا');}
  const sourceTotal=money(Object.values(sources).reduce((s,a)=>s+a,0));
  const destinationTotal=money(Object.values(destinations).reduce((s,a)=>s+a,0));
  const difference=money(sourceTotal-destinationTotal);
  if(difference!==0)throw new Error(`فرق غير مخصص بقيمة ${difference} جنيه بين النقد والتذاكر. راجع الأرصدة الافتتاحية والتذاكر غير المكتملة؛ لن يُحسب الفرق كبضاعة أو ربح تلقائيًا`);
  const revenue=money(tickets.reduce((s,t)=>s+money(Number(t.receivedAmount??t.requiredAmount??0)*retainedTicketRatio(t)),0));
  const signature=JSON.stringify({tickets,sources,destinations,reception:matchedReception.map(w=>({id:w.id,balance:w.balance,numbers:w.numbers})),previousProfit,credits,otherReserved});
  return {ticketIds,sources,destinations,sourceTotal,destinationTotal,revenue,previousProfit,credits,signature};
}
