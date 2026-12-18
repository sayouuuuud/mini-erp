import { ShiftHistory } from '../../finance/ShiftHistory';
import React, { useMemo, useState, useRef, useEffect } from 'react';
import { db } from '../../../database/db';
import { useAuth } from '../../../context/AuthContext';
import { useNotifications } from '../../../context/NotificationContext';
import { formatNativeCurrency, formatDateTime } from '../../../utils/formatters';
import type { UnifiedTreasuryCardData } from '../../../services/financial/treasurySummary';
import {
  resolveAuditEntityDetails,
  type ResolvedAuditEntityDetail
} from '../../../services/financial/auditEntityDetails';
import { AuditEntityDetailModal } from '../../../components/finance/AuditEntityDetailModal';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Badge } from '../../../components/common/Badge';
import { ArrowLeftRight, AlertTriangle, CheckCircle2, FileText, Landmark } from 'lucide-react';

interface FinancialTreasuriesProps {
  revision: number;
  onChanged: () => void;
  onOpenSystemWalletProfile?: (systemWalletId: string) => void;
}

const SignedMoney: React.FC<{ value: number; className?: string }> = ({ value, className = '' }) => {
  const neg = value < 0;
  return (
    <span
      dir="ltr"
      className={`inline-block font-mono tabular-nums ${neg ? 'text-rose-500' : ''} ${className}`}
    >
      {formatNativeCurrency(value, 'EGP')}
    </span>
  );
};

export function FinancialTreasuries({
  revision,
  onChanged,
  onOpenSystemWalletProfile
}: FinancialTreasuriesProps) {
  const { user } = useAuth();
  const { showToast } = useNotifications();
  const [liveRevision, setLiveRevision] = useState(0);

  useEffect(() => {
    const refresh = () => setLiveRevision(v => v + 1);
    window.addEventListener('storage', refresh);
    window.addEventListener('store_wallets_updated', refresh);
    window.addEventListener('shift_settled', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('store_wallets_updated', refresh);
      window.removeEventListener('shift_settled', refresh);
    };
  }, []);

  const cards = useMemo<UnifiedTreasuryCardData[]>(
    () => db.getUnifiedTreasurySummaries(),
    [revision, liveRevision]
  );

  const liquidityScope = useMemo(() => {
    const mainVaultEGP = Math.round(db.getMainVaultSummary().balanceEGP * 100) / 100;
    const treasuriesEGP = Math.round(cards.reduce((s, c) => s + c.funded, 0) * 100) / 100;
    const operatingEGP = Math.round(
      db
        .getStoreWallets()
        .filter(w => w.type === 'operating' && !w.isSystemWallet && (w.currency || 'EGP') === 'EGP')
        .reduce((s, w) => s + Number(w.balance || 0), 0) * 100
    ) / 100;
    const combinedEGP = Math.round((mainVaultEGP + treasuriesEGP + operatingEGP) * 100) / 100;
    return { mainVaultEGP, treasuriesEGP, operatingEGP, combinedEGP };
  }, [cards, revision, liveRevision]);

  const [selectedKind, setSelectedKind] = useState<UnifiedTreasuryCardData['kind'] | null>(null);
  const selected = useMemo(
    () => cards.find(c => c.kind === selectedKind) || null,
    [cards, selectedKind]
  );

  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [ticketDetailModal, setTicketDetailModal] = useState<ResolvedAuditEntityDetail | null>(null);
  const lock = useRef(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current || !selected) return;
    lock.current = true;
    setSaving(true);
    try {
      await db.flushFinancialChanges();
      const result = db.transferTreasuryFunds(
        selected.treasuryId,
        Number(amount),
        'TREASURY-' + crypto.randomUUID(),
        { id: user?.id || '', name: user?.fullName || '', role: user?.role || '' },
        notes
      );
      if (!result.success) throw new Error(result.message);
      await db.flushFinancialChanges();
      showToast('success', 'تم التحويل', result.message);
      setAmount('');
      setNotes('');
      onChanged();
      setLiveRevision(v => v + 1);
    } catch (e) {
      showToast('error', 'لم يكتمل التحويل', (e as Error).message);
      onChanged();
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3 min-w-0" dir="rtl" aria-label="الخزن المالية الموحدة">
      <ShiftHistory />

      {/* Explicit Liquidity Scope Summary: Main Vault vs Separate Treasuries vs Operating Reception */}
      <div className="p-3.5 sm:p-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 space-y-2.5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Landmark className="w-4 h-4 text-emerald-500 shrink-0" />
            <h3 className="font-black text-sm text-zinc-900 dark:text-white">
              البطاقات الموحدة للخزن المالية (الخزن الممولة والالتزامات)
            </h3>
          </div>
          <span className="text-[11px] text-zinc-500">
            المتاح للصرف يظهر أولاً بكل بطاقة؛ الإشارات السالبة تظهر واضحة بالكامل
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
          <div className="p-2.5 rounded-xl bg-white/70 dark:bg-zinc-900/60 border border-zinc-200/70 dark:border-zinc-800/70 min-w-0">
            <span className="text-[10px] text-zinc-500 block">رصيد الخزنة الرئيسية وحدها</span>
            <strong className="text-sm text-emerald-600 dark:text-emerald-400">
              <SignedMoney value={liquidityScope.mainVaultEGP} />
            </strong>
          </div>
          <div className="p-2.5 rounded-xl bg-white/70 dark:bg-zinc-900/60 border border-zinc-200/70 dark:border-zinc-800/70 min-w-0">
            <span className="text-[10px] text-zinc-500 block">مجموع الخزن المنفصلة (5)</span>
            <strong className="text-sm text-purple-600 dark:text-purple-400">
              <SignedMoney value={liquidityScope.treasuriesEGP} />
            </strong>
          </div>
          <div className="p-2.5 rounded-xl bg-white/70 dark:bg-zinc-900/60 border border-zinc-200/70 dark:border-zinc-800/70 min-w-0">
            <span className="text-[10px] text-zinc-500 block">محافظ الاستقبال التشغيلية</span>
            <strong className="text-sm text-cyan-600 dark:text-cyan-400">
              <SignedMoney value={liquidityScope.operatingEGP} />
            </strong>
          </div>
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 min-w-0">
            <span className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold block">
              الإجمالي الشامل (الرئيسية + الخزن + الاستقبال)
            </span>
            <strong className="text-sm text-emerald-700 dark:text-emerald-300">
              <SignedMoney value={liquidityScope.combinedEGP} />
            </strong>
          </div>
        </div>
      </div>

      {/* 5 Unified Treasury Cards (RTL, readable from 320px width) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 min-w-0">
        {cards.map(card => {
          const hasDiff = Math.abs(card.unexplainedDiff) >= 0.01;
          return (
            <div
              key={card.treasuryId}
              data-treasury-card={card.kind}
              className={`p-3.5 rounded-2xl border space-y-3 flex flex-col justify-between min-w-0 ${
                hasDiff
                  ? 'border-rose-500/50 bg-rose-500/5'
                  : 'border-purple-500/30 bg-purple-500/5'
              }`}
            >
              <div className="space-y-2.5 min-w-0">
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2 pb-2 border-b border-zinc-200/60 dark:border-zinc-800/80">
                  <h4 className="text-sm font-black text-zinc-900 dark:text-white leading-snug min-w-0 break-words">
                    {card.name}
                  </h4>
                  {hasDiff ? (
                    <Badge variant="danger" size="sm">فرق</Badge>
                  ) : (
                    <Badge variant="success" size="sm">مطابق</Badge>
                  )}
                </div>

                {/* FIRST metric: Available for Payout */}
                <div className="p-2.5 rounded-xl bg-white/80 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800/80">
                  <span className="text-[11px] font-bold text-zinc-500 block">
                    المتاح للصرف
                  </span>
                  <strong
                    data-metric="available-for-payout"
                    className={`text-xl font-black block mt-0.5 ${
                      card.availableForPayout < 0
                        ? 'text-rose-500'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    <SignedMoney value={card.availableForPayout} />
                  </strong>
                </div>

                {/* Detailed Breakdown by Treasury Type */}
                <div className="space-y-1.5 text-[11px]">
                  {card.isLiabilityTreasury && (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">النقد الممول:</span>
                        <strong className="text-zinc-800 dark:text-zinc-200">
                          <SignedMoney value={card.funded} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المحجوز:</span>
                        <strong className="text-amber-500">
                          <SignedMoney value={card.reserved} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المستحقات الجديدة:</span>
                        <strong className="text-cyan-500">
                          <SignedMoney value={card.pendingNewAccruals} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">حقوق العملاء:</span>
                        <strong className="text-purple-500">
                          <SignedMoney value={card.customerLiabilities} />
                        </strong>
                      </div>
                      {card.kind === 'trust' && card.customerShortages > 0 && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-500">مديونيات عملاء سالبة:</span>
                          <strong className="text-rose-400">
                            <SignedMoney value={card.customerShortages} />
                          </strong>
                        </div>
                      )}
                    </>
                  )}

                  {card.isProfitsTreasury && (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المحقق:</span>
                        <strong className="text-emerald-500">
                          <SignedMoney value={card.realizedProfit ?? 0} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المسحوب / المحول:</span>
                        <strong className="text-amber-500">
                          <SignedMoney value={card.withdrawnProfit ?? 0} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">النقد الممول بالخزنة:</span>
                        <strong className="text-zinc-800 dark:text-zinc-200">
                          <SignedMoney value={card.funded} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المستحقات الجديدة (مفتوح):</span>
                        <strong className="text-cyan-500">
                          <SignedMoney value={card.pendingNewAccruals} />
                        </strong>
                      </div>
                    </>
                  )}

                  {card.isOperatingExpensesTreasury && (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المخصص:</span>
                        <strong className="text-emerald-500">
                          <SignedMoney value={card.allocatedExpenses ?? 0} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المصروف:</span>
                        <strong className="text-rose-400">
                          <SignedMoney value={card.spentExpenses ?? 0} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">النقد الممول بالخزنة:</span>
                        <strong className="text-zinc-800 dark:text-zinc-200">
                          <SignedMoney value={card.funded} />
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-zinc-500">المستحقات الجديدة (مفتوح):</span>
                        <strong className="text-cyan-500">
                          <SignedMoney value={card.pendingNewAccruals} />
                        </strong>
                      </div>
                    </>
                  )}

                  {/* Unexplained Diff Row */}
                  <div className="pt-1.5 border-t border-zinc-200/60 dark:border-zinc-800 flex items-center justify-between gap-2">
                    <span className="text-zinc-500 font-bold">الفرق غير المفسر:</span>
                    <strong className={hasDiff ? 'text-rose-500 font-black' : 'text-emerald-500 font-bold'}>
                      <SignedMoney value={card.unexplainedDiff} />
                    </strong>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="pt-2 space-y-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full text-xs cursor-pointer"
                  onClick={() => {
                    setSelectedKind(card.kind);
                    setAmount('');
                    setNotes('');
                  }}
                >
                  <FileText className="w-3.5 h-3.5 ml-1.5 shrink-0" />
                  التفاصيل والتحويل للرئيسية
                </Button>
                {onOpenSystemWalletProfile && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full text-[11px] text-zinc-500 cursor-pointer"
                    onClick={() => onOpenSystemWalletProfile(card.linkedSystemWalletId)}
                  >
                    سجل المحفظة التراكمي ➔
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Unified Treasury Drilldown + Transfer Modal */}
      <Modal
        isOpen={!!selected}
        onClose={() => {
          if (!saving) setSelectedKind(null);
        }}
        title={selected?.name || 'تفاصيل الخزنة'}
        subtitle="بيان التمويل والمحجوز والحركات والتذاكر المسببة مع خيار التحويل للرئيسية"
        maxWidth="4xl"
      >
        {selected && (
          <div className="space-y-4 text-right text-xs" dir="rtl">
            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">المتاح للصرف</span>
                <strong className="text-base text-emerald-500">
                  <SignedMoney value={selected.availableForPayout} />
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">النقد الممول</span>
                <strong className="text-base">
                  <SignedMoney value={selected.funded} />
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">الفرق غير المفسر</span>
                <strong className={`text-base ${Math.abs(selected.unexplainedDiff) >= 0.01 ? 'text-rose-500' : 'text-emerald-500'}`}>
                  <SignedMoney value={selected.unexplainedDiff} />
                </strong>
              </div>
            </div>

            {Math.abs(selected.unexplainedDiff) >= 0.01 ? (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center gap-2 text-rose-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  يوجد فرق غير مفسر بقيمة <SignedMoney value={selected.unexplainedDiff} /> — راجع التذاكر والحركات أدناه قبل التحويل.
                </span>
              </div>
            ) : (
              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-emerald-500">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>أرصدة الخزنة والالتزامات مطابقة تماماً.</span>
              </div>
            )}

            {/* Admin Transfer to Main Vault */}
            {['admin', 'owner'].includes(user?.role || '') && (
              <form onSubmit={submit} className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-3">
                <div className="flex items-center gap-1.5 font-bold text-sm">
                  <ArrowLeftRight className="w-4 h-4 text-orange-500" />
                  <span>تحويل من الخزنة إلى الرئيسية</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="المبلغ المراد تحويله للرئيسية"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={amount}
                    onChange={e => setAmount(e.target.value)}
                    required
                  />
                  <Input
                    label="ملاحظة التحويل"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  disabled={saving || !Number.isFinite(Number(amount)) || Number(amount) <= 0}
                >
                  {saving ? 'جارٍ حفظ التحويل...' : 'تأكيد التحويل للرئيسية'}
                </Button>
              </form>
            )}

            {/* Contributing Open Tickets (linked to exact ticket ID & number) */}
            <div className="space-y-2">
              <h4 className="font-bold text-sm">
                التذاكر المفتوحة المؤثرة على المحجوز والمستحقات الجديدة ({selected.contributingTickets.length})
              </h4>
              {selected.contributingTickets.length === 0 ? (
                <p className="text-zinc-500 p-2 rounded-lg bg-zinc-50 dark:bg-zinc-900">
                  لا توجد تذاكر غير مصفّاة مرتبطة بهذه الخزنة حالياً.
                </p>
              ) : (
                <div className="overflow-x-auto w-full rounded-xl border border-zinc-200 dark:border-zinc-800">
                  <table className="w-full min-w-[460px] text-right text-xs">
                    <thead className="bg-zinc-50 dark:bg-zinc-900 text-zinc-400">
                      <tr>
                        <th className="p-2">رقم التذكرة</th>
                        <th className="p-2">العميل</th>
                        <th className="p-2">المحجوز</th>
                        <th className="p-2">مستحق جديد</th>
                        <th className="p-2">التاريخ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/60 dark:divide-zinc-800">
                      {selected.contributingTickets.map(ct => (
                        <tr key={ct.ticketId}>
                          <td className="p-2 font-mono font-bold text-orange-500">
                            <button
                              type="button"
                              onClick={() => setTicketDetailModal(resolveAuditEntityDetails('ticket', ct.ticketId, user))}
                              className="flex flex-col gap-0.5 text-right cursor-pointer hover:underline focus:outline-none"
                              title={`فتح التذكرة بالمعرّف الداخلي: ${ct.ticketId}`}
                            >
                              <span>#{ct.ticketNumber}</span>
                              <span className="text-[10px] text-zinc-400">ID: {ct.ticketId}</span>
                            </button>
                          </td>
                          <td className="p-2">{ct.customerName}</td>
                          <td className="p-2"><SignedMoney value={ct.reservedAmount} /></td>
                          <td className="p-2"><SignedMoney value={ct.accrualAmount} /></td>
                          <td className="p-2 whitespace-nowrap text-zinc-400">{formatDateTime(ct.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Treasury Ledger Movements (linked by ticket/reference) */}
            <div className="space-y-2">
              <h4 className="font-bold text-sm">
                سجل حركات الخزنة المربوط بالمرجع والتذاكر ({selected.recentMovements.length})
              </h4>
              <div className="overflow-x-auto w-full rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full min-w-[520px] text-right text-xs">
                  <thead className="bg-zinc-50 dark:bg-zinc-900 text-zinc-400">
                    <tr>
                      <th className="p-2">التاريخ</th>
                      <th className="p-2">البيان</th>
                      <th className="p-2">المرجع / التذكرة</th>
                      <th className="p-2">قبل ← بعد</th>
                      <th className="p-2">المبلغ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/60 dark:divide-zinc-800">
                    {selected.recentMovements.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-4 text-center text-zinc-500">
                          لا توجد حركات مسجلة بهذه الخزنة بعد.
                        </td>
                      </tr>
                    ) : (
                      selected.recentMovements.map(r => (
                        <tr key={r.id}>
                          <td className="p-2 whitespace-nowrap text-zinc-400">
                            {formatDateTime(r.createdAt)}
                          </td>
                          <td className="p-2">{r.description}</td>
                          <td className="p-2 font-mono text-[11px] text-zinc-400">
                            {r.sourceTicketId ? (
                              <button
                                type="button"
                                onClick={() => setTicketDetailModal(resolveAuditEntityDetails('ticket', r.sourceTicketId!, user))}
                                className="text-orange-500 hover:underline cursor-pointer font-bold"
                                title={`ID: ${r.sourceTicketId}`}
                              >
                                {r.sourceTicketNumber || r.referenceNumber || r.sourceTicketId}
                              </button>
                            ) : (
                              <span>{r.sourceTicketNumber || r.referenceNumber || '—'}</span>
                            )}
                          </td>
                          <td className="p-2 whitespace-nowrap font-mono text-[11px]" dir="ltr">
                            {r.balanceBefore ?? '—'} → {r.balanceAfter ?? '—'}
                          </td>
                          <td className="p-2 whitespace-nowrap font-bold">
                            <SignedMoney value={r.signedAmount} />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <AuditEntityDetailModal detail={ticketDetailModal} onClose={() => setTicketDetailModal(null)} />
    </section>
  );
}
