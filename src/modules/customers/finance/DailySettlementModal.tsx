import React, { useState, useMemo } from 'react';
import { Modal } from '../../../components/common/Modal';
import { Card } from '../../../components/common/Card';
import { Button } from '../../../components/common/Button';
import { Badge } from '../../../components/common/Badge';
import { Input } from '../../../components/common/Input';
import { db } from '../../../database/db';
import { useAuth } from '../../../context/AuthContext';
import { useNotifications } from '../../../context/NotificationContext';
import { DailyClosureReport, SafeTransaction } from '../../../types/finance.types';
import { formatCurrency } from '../../../utils/formatters';
import { getCairoTodayKey, toCairoDateKey } from '../../../utils/cairoTime';
import {
  CalendarCheck,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Clock,
  Printer,
  FileCheck,
  ShieldCheck,
  AlertCircle
} from 'lucide-react';

interface DailySettlementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSettlementSaved?: () => void;
}

export function getSafeTxSignedFlow(tx: SafeTransaction): { egp: number; usd: number } {
  const cur = (tx.currency || 'EGP').toUpperCase();
  if (tx.type === 'exchange') {
    const rawEgp =
      typeof tx.egpAmount === 'number' && Number.isFinite(tx.egpAmount)
        ? Math.abs(tx.egpAmount)
        : typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount) && typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0
        ? Math.abs(tx.usdAmount) * tx.usdExchangeRate
        : Math.abs(Number(tx.amount ?? 0));
    const rawUsd =
      typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount)
        ? Math.abs(tx.usdAmount)
        : typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0 && Number.isFinite(Number(tx.amount))
        ? Math.abs(Number(tx.amount)) / tx.usdExchangeRate
        : typeof tx.egpAmount === 'number' && Number.isFinite(tx.egpAmount) && typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0
        ? Math.abs(tx.egpAmount) / tx.usdExchangeRate
        : 0;
    return {
      egp: tx.exchangeType === 'sell_usd' ? rawEgp : -rawEgp,
      usd: tx.exchangeType === 'buy_usd' ? rawUsd : -rawUsd
    };
  }

  if (cur === 'USD') {
    const rawUsd =
      typeof tx.usdAmount === 'number' && Number.isFinite(tx.usdAmount)
        ? Math.abs(tx.usdAmount)
        : typeof tx.usdExchangeRate === 'number' && tx.usdExchangeRate > 0 && Number.isFinite(Number(tx.amount))
        ? Math.abs(Number(tx.amount)) / tx.usdExchangeRate
        : Math.abs(Number(tx.amount ?? 0));
    let signedUsd = 0;
    if (tx.type === 'cash_in') signedUsd = rawUsd;
    else if (tx.type === 'cash_out') signedUsd = -rawUsd;
    else if (tx.type === 'settlement') signedUsd = Number(tx.amount ?? 0) >= 0 ? rawUsd : -rawUsd;
    return { egp: 0, usd: signedUsd };
  }

  let signedEgp = 0;
  if (tx.type === 'cash_in') signedEgp = Math.abs(Number(tx.amount ?? 0));
  else if (tx.type === 'cash_out') signedEgp = -Math.abs(Number(tx.amount ?? 0));
  else if (tx.type === 'settlement') signedEgp = Number(tx.amount ?? 0);
  return { egp: signedEgp, usd: 0 };
}

export function summarizeDailySafeTxs(safeTxs: SafeTransaction[], cairoDay: string) {
  const todaysTxs = safeTxs.filter(t => toCairoDateKey(t.createdAt) === cairoDay);
  let todayIncomeEGP = 0;
  let todayExpensesEGP = 0;
  let todayEgpNet = 0;
  let todayUsdNet = 0;
  let todayUsdIn = 0;
  let todayUsdOut = 0;

  for (const t of todaysTxs) {
    const { egp, usd } = getSafeTxSignedFlow(t);
    todayEgpNet += egp;
    todayUsdNet += usd;
    if (t.type !== 'exchange') {
      if (egp > 0) todayIncomeEGP += egp;
      else if (egp < 0) todayExpensesEGP += Math.abs(egp);
      if (usd > 0) todayUsdIn += usd;
      else if (usd < 0) todayUsdOut += Math.abs(usd);
    }
  }

  return {
    todaysTxs,
    todayIncomeEGP,
    todayExpensesEGP,
    todayEgpNet,
    todayUsdNet,
    todayUsdIn,
    todayUsdOut
  };
}

export const DailySettlementModal: React.FC<DailySettlementModalProps> = ({
  isOpen,
  onClose,
  onSettlementSaved
}) => {
  const { user } = useAuth();
  const { showToast } = useNotifications();

  const [notes, setNotes] = useState('');
  const [actualCashEGP, setActualCashEGP] = useState<string>('');
  const [actualCashUSD, setActualCashUSD] = useState<string>('');

  const initialCairoDay = getCairoTodayKey(new Date());
  const [openedCairoDay, setOpenedCairoDay] = useState<string>(initialCairoDay);
  const today = openedCairoDay || initialCairoDay;
  const summary = useMemo(() => db.getMainVaultSummary(), [isOpen, today]);
  const safeTxs = useMemo(() => db.getSafeTransactions(), [isOpen, today]);

  const {
    todaysTxs,
    todayIncomeEGP,
    todayExpensesEGP,
    todayEgpNet,
    todayUsdNet
  } = useMemo(() => summarizeDailySafeTxs(safeTxs, today), [safeTxs, today]);
  const previewOpeningEGP = summary.balanceEGP - todayEgpNet;
  const previewOpeningUSD = summary.balanceUSD - todayUsdNet;

  const handleSaveSettlement = (e: React.FormEvent) => {
    e.preventDefault();

    const submitToday = getCairoTodayKey(new Date());
    if (submitToday !== today) {
      setOpenedCairoDay(submitToday);
      showToast(
        'warning',
        'تغيّر اليوم بتوقيت القاهرة (منتصف الليل)',
        `تم تحديث يوم الإقفال من ${today} إلى ${submitToday}؛ راجع المعاينة وأعد تأكيد الحفظ.`
      );
      return;
    }

    const freshSummary = db.getMainVaultSummary();
    const freshStats = summarizeDailySafeTxs(db.getSafeTransactions(), submitToday);

    const parsedEgp = actualCashEGP.trim() !== '' ? Number(actualCashEGP) : NaN;
    const parsedUsd = actualCashUSD.trim() !== '' ? Number(actualCashUSD) : NaN;
    const hasCountedEgp = Number.isFinite(parsedEgp);
    const hasCountedUsd = Number.isFinite(parsedUsd);
    const isCountedPhysical = hasCountedEgp || hasCountedUsd;

    const noteParts: string[] = [];
    if (notes.trim()) noteParts.push(notes.trim());
    if (hasCountedEgp) noteParts.push(`النقد الفعلي المدخل (ج.م): ${parsedEgp}`);
    if (hasCountedUsd) noteParts.push(`النقد الفعلي المدخل ($): ${parsedUsd}`);

    const report: DailyClosureReport = {
      id: `closure_${Date.now()}`,
      date: submitToday,
      closedAt: new Date().toISOString(),
      closedBy: user?.fullName || user?.username || 'مسؤول الحسابات',
      openingBalanceEGP: freshSummary.balanceEGP - freshStats.todayEgpNet,
      closingBalanceEGP: freshSummary.balanceEGP,
      totalIncomeEGP: freshStats.todayIncomeEGP,
      totalExpensesEGP: freshStats.todayExpensesEGP,
      netEGP: freshStats.todayIncomeEGP - freshStats.todayExpensesEGP,
      openingBalanceUSD: freshSummary.balanceUSD - freshStats.todayUsdNet,
      closingBalanceUSD: freshSummary.balanceUSD,
      closingSource: isCountedPhysical ? 'counted_physical' : 'derived_summary',
      ...(hasCountedEgp ? { countedCashEGP: parsedEgp } : {}),
      ...(hasCountedUsd ? { countedCashUSD: parsedUsd } : {}),
      avgUsdPurchaseRate: freshSummary.avgUsdPurchaseRate,
      totalTransactionsCount: freshStats.todaysTxs.length,
      notes: noteParts.length > 0 ? noteParts.join(' | ') : undefined
    };

    db.saveDailyClosure(report, user);
    showToast('success', 'تم الإغلاق بنجاح', `تم اعتماد التسوية وحفظ تقرير الإغلاق اليومي لتاريخ ${submitToday}`);
    if (onSettlementSaved) onSettlementSaved();
    onClose();
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="📑 التسوية اليومية وإغلاق الخزينة (24 ساعة)"
      maxWidth="2xl"
    >
      <form onSubmit={handleSaveSettlement} className="space-y-4 text-right">
        {/* Header Alert */}
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3.5 flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-bold text-emerald-700 dark:text-emerald-400">
              تقرير التسوية اليومية والإقفال المحاسبي
            </p>
            <p className="text-zinc-600 dark:text-zinc-400">
              يتم هنا مطابقة الرصيد الدفتري المسجل بالنظام مع النقدية الفعلية بالخزينة لليوم: {today}
            </p>
          </div>
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Card className="p-3 bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800">
            <span className="text-[11px] text-zinc-500 block">إيرادات اليوم (جنيه)</span>
            <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400 block mt-1">
              +{formatCurrency(todayIncomeEGP)}
            </span>
          </Card>

          <Card className="p-3 bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800">
            <span className="text-[11px] text-zinc-500 block">مصروفات اليوم (جنيه)</span>
            <span className="text-sm font-bold text-rose-600 dark:text-rose-400 block mt-1">
              -{formatCurrency(todayExpensesEGP)}
            </span>
          </Card>

          <Card className="p-3 bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800">
            <span className="text-[11px] text-zinc-500 block">صافي حركة اليوم</span>
            <span
              className={`text-sm font-bold block mt-1 ${
                todayIncomeEGP - todayExpensesEGP >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatCurrency(todayIncomeEGP - todayExpensesEGP)}
            </span>
          </Card>

          <Card className="p-3 bg-zinc-50 dark:bg-[#18181b] border-zinc-200 dark:border-zinc-800">
            <span className="text-[11px] text-zinc-500 block">حركات اليوم</span>
            <span className="text-sm font-bold text-blue-600 dark:text-blue-400 block mt-1">
              {todaysTxs.length} حركة
            </span>
          </Card>
        </div>

        {/* Closing Balances */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Card className="p-4 bg-gradient-to-br from-emerald-500/10 to-transparent border-emerald-500/25">
            <span className="text-xs text-zinc-500 block">الرصيد الدفتري الحالي (جنيه مصري)</span>
            <span className="text-xl font-black text-emerald-600 dark:text-emerald-400 block mt-1">
              {formatCurrency(summary.balanceEGP)}
            </span>
            <span className="text-[11px] text-zinc-500 block mt-1">
              افتتاح اليوم: {formatCurrency(previewOpeningEGP)} • صافي اليوم: {formatCurrency(todayEgpNet)}
            </span>
            <div className="mt-3">
              <label className="text-[11px] font-bold text-zinc-700 dark:text-zinc-300 block mb-1">
                النقد الفعلي بالخزينة (ج.م) لمطابقة العجز/الزيادة:
              </label>
              <Input
                type="number"
                step="0.01"
                placeholder={summary.balanceEGP.toString()}
                value={actualCashEGP}
                onChange={e => setActualCashEGP(e.target.value)}
              />
            </div>
          </Card>

          <Card className="p-4 bg-gradient-to-br from-blue-500/10 to-transparent border-blue-500/25">
            <span className="text-xs text-zinc-500 block">الرصيد الدفتري الحالي (دولار أمريكي)</span>
            <span className="text-xl font-black text-blue-600 dark:text-blue-400 block mt-1">
              ${summary.balanceUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
            <span className="text-[11px] text-zinc-500 block mt-1">
              افتتاح اليوم: ${previewOpeningUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} • صافي اليوم: {todayUsdNet >= 0 ? '+' : '-'}${Math.abs(todayUsdNet).toLocaleString('en-US', { minimumFractionDigits: 2 })} • متوسط الشراء: {summary.avgUsdPurchaseRate.toFixed(2)} ج.م / $
            </span>
            <div className="mt-3">
              <label className="text-[11px] font-bold text-zinc-700 dark:text-zinc-300 block mb-1">
                النقد الفعلي بالدولار ($):
              </label>
              <Input
                type="number"
                step="0.01"
                placeholder={summary.balanceUSD.toString()}
                value={actualCashUSD}
                onChange={e => setActualCashUSD(e.target.value)}
              />
            </div>
          </Card>
        </div>

        {/* Notes */}
        <div>
          <label className="text-xs font-bold text-zinc-700 dark:text-zinc-300 block mb-1">
            ملاحظات الإقفال والتسوية:
          </label>
          <textarea
            className="w-full text-xs p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#18181b] text-zinc-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
            rows={3}
            placeholder="أدخل أي ملاحظات حول تسوية الوردية أو مطابقة الجرد..."
            value={notes}
            onChange={e => setNotes(e.target.value)}
          />
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<Printer className="w-4 h-4" />}
            onClick={handlePrint}
          >
            طباعة مسودة التقرير
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={onClose}>
              إلغاء
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              icon={<CalendarCheck className="w-4 h-4" />}
              className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
            >
              اعتماد وإغلاق الوردية
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
