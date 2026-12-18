import React, { useState, useMemo, useEffect, useRef } from 'react';
import { db } from '../../database/db';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import { eventBus, SYSTEM_EVENTS } from '../../services/eventBus';
import {
  formatAuditDiscrepancyTotals,
  type AuditFinding,
  type FinancialAuditReport
} from '../../services/financial/financialAuditEngine';
import {
  resolveAuditEntityDetails,
  type ResolvedAuditEntityDetail
} from '../../services/financial/auditEntityDetails';
import { AuditEntityDetailModal } from '../../components/finance/AuditEntityDetailModal';
import { getCairoTodayKey } from '../../utils/cairoTime';
import { formatDate, formatDateTime, formatNativeCurrency } from '../../utils/formatters';
import { exportToExcel } from '../../utils/excelExport';
import { Card } from '../../components/common/Card';
import { Button } from '../../components/common/Button';
import { Badge } from '../../components/common/Badge';
import { DateRangeFilter } from '../../components/common/DateRangeFilter';
import {
  ShieldAlert,
  ShieldCheck,
  HelpCircle,
  Wallet,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
  Printer,
  RefreshCw
} from 'lucide-react';

export const DeficitAuditTab: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useNotifications();
  const todayStr = getCairoTodayKey();
  const [startDate, setStartDate] = useState(todayStr);
  const [endDate, setEndDate] = useState(todayStr);
  const [walletsRevision, setWalletsRevision] = useState(0);
  const [selectedEntityDetail, setSelectedEntityDetail] = useState<ResolvedAuditEntityDetail | null>(null);

  const handleOpenFindingEntity = (f: AuditFinding) => {
    setSelectedEntityDetail(resolveAuditEntityDetails(f.entityType, f.entityId, user));
  };

  const effectiveStart = startDate || undefined;
  const effectiveEnd = endDate || undefined;

  const [auditReport, setAuditReport] = useState<FinancialAuditReport>(() =>
    db.runLiveFinancialAudit({
      trigger: 'open_finance',
      periodStart: effectiveStart,
      periodEnd: effectiveEnd
    })
  );

  const scopeRef = useRef({ effectiveStart, effectiveEnd });
  scopeRef.current = { effectiveStart, effectiveEnd };
  const didMountPeriodRef = useRef(false);

  // Recompute cleanly ONLY on period filter change (never on initial mount since useState already ran it once)
  useEffect(() => {
    if (!didMountPeriodRef.current) {
      didMountPeriodRef.current = true;
      return;
    }
    const next = db.runLiveFinancialAudit({
      trigger: 'open_finance',
      periodStart: effectiveStart,
      periodEnd: effectiveEnd
    });
    setAuditReport(next);
  }, [effectiveStart, effectiveEnd]);

  // Subscribe to data mutations to recompute in current period scope, and consume AUDIT_UPDATED without triggering another audit call
  useEffect(() => {
    const recomputeOnDataChange = () => {
      setWalletsRevision(v => v + 1);
      const next = db.runLiveFinancialAudit({
        trigger: 'open_finance',
        periodStart: scopeRef.current.effectiveStart,
        periodEnd: scopeRef.current.effectiveEnd
      });
      setAuditReport(next);
    };

    const offVault = eventBus.subscribe(SYSTEM_EVENTS.VAULT_UPDATED, recomputeOnDataChange);
    const offWallet = eventBus.subscribe(SYSTEM_EVENTS.WALLET_MUTATED, recomputeOnDataChange);
    const offTicket = eventBus.subscribe(SYSTEM_EVENTS.TICKET_UPDATED, recomputeOnDataChange);
    const offTx = eventBus.subscribe(SYSTEM_EVENTS.TRANSACTION_RECORDED, recomputeOnDataChange);
    const offExp = eventBus.subscribe(SYSTEM_EVENTS.EXPENSE_ADDED, recomputeOnDataChange);
    const offDebt = eventBus.subscribe(SYSTEM_EVENTS.DEBT_UPDATED, recomputeOnDataChange);
    const offCust = eventBus.subscribe(SYSTEM_EVENTS.CUSTOMER_UPDATED, recomputeOnDataChange);
    const offAudit = eventBus.subscribe(SYSTEM_EVENTS.AUDIT_UPDATED, (incoming?: FinancialAuditReport) => {
      if (!incoming) return;
      const incStart = incoming.periodStart || undefined;
      const incEnd = incoming.periodEnd || undefined;
      if (incStart === scopeRef.current.effectiveStart && incEnd === scopeRef.current.effectiveEnd) {
        setAuditReport(incoming);
      }
    });
    window.addEventListener('storage', recomputeOnDataChange);
    return () => {
      offVault();
      offWallet();
      offTicket();
      offTx();
      offExp();
      offDebt();
      offCust();
      offAudit();
      window.removeEventListener('storage', recomputeOnDataChange);
    };
  }, []);

  const cashWallets = useMemo(() => {
    return db
      .getStoreWallets()
      .filter(w => !w.isSystemWallet && (w.type === 'operating' || w.type === 'treasury' || w.type === 'usdt'));
  }, [walletsRevision]);

  const totalsSummary = useMemo(() => formatAuditDiscrepancyTotals(auditReport), [auditReport]);

  const handleManualAudit = () => {
    const nextReport = db.runLiveFinancialAudit({
      trigger: 'manual',
      periodStart: effectiveStart,
      periodEnd: effectiveEnd
    });
    setAuditReport(nextReport);
    const nextTotals = formatAuditDiscrepancyTotals(nextReport);
    showToast(
      nextReport.status === 'matched' ? 'success' : nextReport.status === 'unverifiable' ? 'info' : 'warning',
      'نتيجة الفحص اليدوي الفوري',
      nextReport.status === 'matched'
        ? 'جميع الفحوصات المستقلة مطابقة دون أي فروق.'
        : nextReport.status === 'unverifiable'
        ? 'تعذر التحقق لغياب مرجع افتتاحي أو إغلاق موثق لهذه الفترة.'
        : `تم اكتشاف ${nextReport.discrepancyCount} فروق بإجمالي مطلق ${nextTotals.inlineText}.`
    );
  };

  const handleExportExcel = () => {
    const totalColsText =
      totalsSummary.inlineText + (totalsSummary.convertedNote ? ` — ${totalsSummary.convertedNote}` : '');
    const summaryRows = [
      {
        'القسم / العملة': 'نتيجة الفحص الكلية',
        'المرجع / وقت الفحص': formatDateTime(auditReport.checkedAt),
        'الافتتاحي الموثق': '',
        'صافي الحركة المعتمد': '',
        'الإغلاق المتوقع': '',
        'الإغلاق الفعلي': '',
        'الفارق': totalColsText,
        'الحالة':
          auditReport.status === 'matched'
            ? `مطابق (${auditReport.checksExecuted.length} فحوصات مستقلة)`
            : auditReport.status === 'unverifiable'
            ? 'تعذر التحقق لغياب مرجع مستقل'
            : `يوجد ${auditReport.discrepancyCount} فروق (${totalColsText})`
      },
      ...totalsSummary.perCurrency.map(c => ({
        'القسم / العملة': `إجمالي الفروق (${c.currency})`,
        'المرجع / وقت الفحص': formatDateTime(auditReport.checkedAt),
        'الافتتاحي الموثق': '',
        'صافي الحركة المعتمد': '',
        'الإغلاق المتوقع': '',
        'الإغلاق الفعلي': '',
        'الفارق': `${c.totalAbsolute} ${c.currency}`,
        'الحالة': 'إجمالي مطلق منفصل حسب العملة'
      })),
      ...auditReport.currencyReconciliations.map(rec => ({
        'القسم / العملة': `مطابقة النقد (${rec.currency})`,
        'المرجع / وقت الفحص': rec.openingSource || rec.closingSource || '-',
        'الافتتاحي الموثق': rec.openingBalance !== null ? rec.openingBalance : 'تعذر التحقق',
        'صافي الحركة المعتمد': rec.approvedNetFlow,
        'الإغلاق المتوقع': rec.expectedClosing !== null ? rec.expectedClosing : 'تعذر التحقق',
        'الإغلاق الفعلي': rec.actualClosing !== null ? rec.actualClosing : 'تعذر التحقق',
        'الفارق': rec.difference !== null ? rec.difference : 'غير متحقق',
        'الحالة':
          rec.status === 'matched'
            ? 'مطابق'
            : rec.status === 'unverifiable'
            ? rec.reason || 'تعذر التحقق'
            : `فرق بقيمة ${rec.difference} ${rec.currency}`
      })),
      ...auditReport.findings.map(f => ({
        'القسم / العملة': `${f.category} (${f.currency})`,
        'المرجع / وقت الفحص': f.referenceNumber || f.entityId,
        'الافتتاحي الموثق': f.title,
        'صافي الحركة المعتمد': f.description,
        'الإغلاق المتوقع': '',
        'الإغلاق الفعلي': '',
        'الفارق': f.amount,
        'الحالة': f.severity === 'critical' ? 'حرج' : 'تنبيه'
      }))
    ];
    exportToExcel(summaryRows, `تقرير_الرقابة_والمطابقة_${effectiveStart || 'all'}`);
  };

  const isDiscrepancy = auditReport.status === 'discrepancy';
  const isUnverifiable = auditReport.status === 'unverifiable';

  return (
    <div className="space-y-4 animate-fade-in text-right text-xs" dir="rtl">
      {/* Header & Period Filters */}
      <div className="p-4 rounded-2xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 shadow-xs">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-rose-500 shrink-0" />
            <h2 className="text-base font-black text-zinc-900 dark:text-zinc-100">
              الرقابة القائمة والمطابقة المالية المستقلة (بدون سماحية أو افتراضات)
            </h2>
            <Badge
              variant={isDiscrepancy ? 'danger' : isUnverifiable ? 'warning' : 'success'}
              size="sm"
            >
              {isDiscrepancy
                ? `يوجد ${auditReport.discrepancyCount} فروق مالية`
                : isUnverifiable
                ? 'تعذر التحقق لبعض العملات'
                : 'سليم بعد الفحص المستقل'}
            </Badge>
          </div>
          <p className="text-zinc-500 text-xs mt-1">
            تحقق مستقل لكل عملة (بدون سعر صرف ثابت 50 وبدون سماحية جنيه)، وفحص كل عملية على حدة ثم الإجمالي ضد السجلات المستقلة.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap w-full lg:w-auto">
          <DateRangeFilter
            startDate={startDate}
            endDate={endDate}
            onStartDateChange={setStartDate}
            onEndDateChange={setEndDate}
            onReset={() => {
              setStartDate(todayStr);
              setEndDate(todayStr);
            }}
            label="فترة التدقيق (توقيت القاهرة)"
          />

          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<RefreshCw className="w-4 h-4 text-orange-500" />}
            onClick={handleManualAudit}
            disabled={!['admin', 'owner', 'accountant'].includes(user?.role || '') && Boolean(user)}
          >
            فحص يدوي الآن
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<FileSpreadsheet className="w-4 h-4 text-emerald-500" />}
            onClick={handleExportExcel}
          >
            تصدير Excel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<Printer className="w-4 h-4 text-zinc-400" />}
            onClick={() => window.print()}
          >
            طباعة
          </Button>
        </div>
      </div>

      {/* Main Audit Verdict Banner (real timestamp, count, totalAbsoluteDiscrepancy) */}
      <div
        className={`p-5 rounded-2xl border transition-all ${
          isDiscrepancy
            ? 'bg-rose-500/10 border-rose-500/30 text-rose-500'
            : isUnverifiable
            ? 'bg-amber-500/10 border-amber-500/30 text-amber-500'
            : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
        }`}
      >
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`p-3 rounded-2xl text-white shrink-0 ${
                isDiscrepancy ? 'bg-rose-500' : isUnverifiable ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
            >
              {isDiscrepancy ? (
                <XCircle className="w-7 h-7" />
              ) : isUnverifiable ? (
                <HelpCircle className="w-7 h-7" />
              ) : (
                <CheckCircle2 className="w-7 h-7" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-lg font-black tracking-tight">
                {isDiscrepancy
                  ? `تم رصد ${auditReport.discrepancyCount} فروق مالية تتطلب مراجعة`
                  : isUnverifiable
                  ? 'تعذر التحقق — لا يوجد مرجع افتتاحي أو إغلاق موثق لهذه الفترة'
                  : 'المطابقة المستقلة مكتملة — لم تُرصد أي فروق'}
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-300 mt-0.5">
                وقت الفحص: <strong className="font-mono">{formatDateTime(auditReport.checkedAt)}</strong> • الفترة:{' '}
                {effectiveStart ? formatDate(effectiveStart) : 'من البداية'}
                {effectiveEnd && effectiveEnd !== effectiveStart ? ` إلى ${formatDate(effectiveEnd)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono">
            <div className="p-2.5 rounded-xl bg-white/70 dark:bg-black/25 border border-black/10 dark:border-white/10">
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block font-sans">عدد الفروق المرصودة:</span>
              <strong className="text-base font-black text-zinc-900 dark:text-white">
                {auditReport.discrepancyCount} ({auditReport.criticalCount} حرج)
              </strong>
            </div>
            <div className="p-2.5 rounded-xl bg-white/70 dark:bg-black/25 border border-black/10 dark:border-white/10">
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 block font-sans">
                مجموع القيم المطلقة للفروق:
              </span>
              <div
                className={`text-base font-black flex flex-wrap items-center gap-1.5 tabular-nums ${
                  auditReport.discrepancyCount > 0 ? 'text-rose-500' : 'text-emerald-500'
                }`}
              >
                {totalsSummary.perCurrency.length === 0 ? (
                  <strong dir="ltr" className="inline-block">
                    {totalsSummary.inlineText}
                  </strong>
                ) : (
                  totalsSummary.perCurrency.map((c, idx) => (
                    <React.Fragment key={c.currency}>
                      {idx > 0 && <span className="font-sans text-xs text-zinc-400">+</span>}
                      <strong dir="ltr" className="inline-block">
                        {c.formatted}
                      </strong>
                    </React.Fragment>
                  ))
                )}
              </div>
              {totalsSummary.convertedNote && (
                <span className="text-[10px] text-zinc-500 dark:text-zinc-300 block font-sans mt-0.5">
                  {totalsSummary.convertedNote}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Independent Per-Currency Reconciliation Cards (EGP, USD separately; NO hardcoded 50) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {auditReport.currencyReconciliations.map(rec => (
          <Card key={rec.currency} className="p-4 bg-white dark:bg-[#18181B] space-y-3">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-gray-100 dark:border-[#27272A]">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-orange-500 shrink-0" />
                <h3 className="font-black text-sm text-zinc-900 dark:text-zinc-100">
                  مطابقة النقد المستقلة — عملة {rec.currency}
                </h3>
              </div>
              <Badge
                variant={
                  rec.status === 'discrepancy'
                    ? 'danger'
                    : rec.status === 'unverifiable'
                    ? 'warning'
                    : 'success'
                }
                size="sm"
              >
                {rec.status === 'discrepancy'
                  ? 'يوجد فرق'
                  : rec.status === 'unverifiable'
                  ? 'تعذر التحقق'
                  : 'مطابق'}
              </Badge>
            </div>

            {rec.status === 'unverifiable' && rec.reason && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-600 dark:text-amber-300 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{rec.reason}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">الافتتاحي الموثق المستقل</span>
                {rec.openingBalance !== null ? (
                  <strong dir="ltr" className="text-sm font-black font-mono inline-block tabular-nums">
                    {formatNativeCurrency(rec.openingBalance, rec.currency)}
                  </strong>
                ) : (
                  <strong className="text-amber-500">تعذر التحقق</strong>
                )}
                {rec.openingSource && (
                  <span className="text-[9.5px] text-zinc-400 block mt-0.5">{rec.openingSource}</span>
                )}
              </div>

              <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">صافي الحركة المعتمدة للفترة</span>
                <strong
                  dir="ltr"
                  className={`text-sm font-black font-mono inline-block tabular-nums ${
                    rec.approvedNetFlow < 0 ? 'text-rose-500' : 'text-emerald-500'
                  }`}
                >
                  {formatNativeCurrency(rec.approvedNetFlow, rec.currency)}
                </strong>
                <span className="text-[9.5px] text-zinc-400 block mt-0.5">
                  وارد: {formatNativeCurrency(rec.inflow, rec.currency)} • صادر: {formatNativeCurrency(rec.outflow, rec.currency)}
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">الإغلاق المتوقع (افتتاحي + حركة)</span>
                {rec.expectedClosing !== null ? (
                  <strong dir="ltr" className="text-sm font-black font-mono inline-block tabular-nums">
                    {formatNativeCurrency(rec.expectedClosing, rec.currency)}
                  </strong>
                ) : (
                  <strong className="text-amber-500">تعذر التحقق</strong>
                )}
              </div>

              <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 block">الإغلاق الفعلي لنفس الفترة</span>
                {rec.actualClosing !== null ? (
                  <strong dir="ltr" className="text-sm font-black font-mono inline-block tabular-nums">
                    {formatNativeCurrency(rec.actualClosing, rec.currency)}
                  </strong>
                ) : (
                  <strong className="text-amber-500">تعذر التحقق</strong>
                )}
                {rec.closingSource && (
                  <span className="text-[9.5px] text-zinc-400 block mt-0.5">{rec.closingSource}</span>
                )}
              </div>
            </div>

            <div className="p-2.5 rounded-xl border border-zinc-200/80 dark:border-zinc-800 flex items-center justify-between">
              <span className="font-bold text-zinc-600 dark:text-zinc-300">
                الفارق الدقيق (فعلي − متوقع):
              </span>
              {rec.difference === null ? (
                <strong className="text-amber-500">تعذر التحقق</strong>
              ) : (
                <strong
                  dir="ltr"
                  className={`text-sm font-black font-mono inline-block tabular-nums ${
                    Math.abs(rec.difference) >= 0.01 ? 'text-rose-500' : 'text-emerald-500'
                  }`}
                >
                  {formatNativeCurrency(rec.difference, rec.currency)}
                </strong>
              )}
            </div>
          </Card>
        ))}
      </div>

      {/* Documented Unified Display Equivalent (only when rate is documented) */}
      {auditReport.unifiedDisplayTotalEGP !== null && auditReport.documentedUsdRate !== null && (
        <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-zinc-500">
            العرض الموحد الاسترشادي بالجنيه (وفق سعر الصرف الموثق {auditReport.documentedUsdRate} ج.م/$ — لا يُستخدم في المطابقة):
          </span>
          <strong dir="ltr" className="font-mono font-black text-zinc-900 dark:text-white inline-block tabular-nums">
            {formatNativeCurrency(auditReport.unifiedDisplayTotalEGP, 'EGP')}
          </strong>
        </div>
      )}

      {/* Itemized Audit Findings Table (per-operation & aggregate) */}
      <Card className="p-4 bg-white dark:bg-[#18181B] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-xs text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
            سجل الفروق والملاحظات العملية ({auditReport.findings.length})
          </h3>
          <span className="text-[11px] text-zinc-400">
            تم تنفيذ {auditReport.checksExecuted.length} محاور رقابية مستقلة (عملية بعملية ثم الإجمالي)
          </span>
        </div>

        {auditReport.findings.length === 0 ? (
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              {isUnverifiable
                ? 'لا توجد أخطاء في السجلات المفحوصة، ولكن يتطلب تأكيد الرصيد الافتتاحي/الإغلاق الموثق لإتمام مطابقة الفترة.'
                : 'جميع السجلات المفحوصة، السحوبات، الأرصدة، والتذاكر مطابقة دون أي فروق.'}
            </span>
          </div>
        ) : (
          <div className="overflow-x-auto w-full rounded-xl border border-gray-200 dark:border-[#27272A]">
            <table className="w-full min-w-[680px] text-right text-xs">
              <thead className="bg-zinc-50 dark:bg-zinc-900 text-zinc-400">
                <tr>
                  <th className="py-2 px-3">الشدة</th>
                  <th className="py-2 px-3">العنوان</th>
                  <th className="py-2 px-3">المرجع / العملية</th>
                  <th className="py-2 px-3">الفرق الموقع</th>
                  <th className="py-2 px-3">القيمة المطلقة</th>
                  <th className="py-2 px-3">التفصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-[#27272A]">
                {auditReport.findings.map(f => (
                  <tr key={f.id} className="hover:bg-gray-50/50 dark:hover:bg-[#27272A]/30">
                    <td className="py-2 px-3 whitespace-nowrap">
                      <Badge variant={f.severity === 'critical' ? 'danger' : 'warning'} size="sm">
                        {f.severity === 'critical' ? 'حرج' : 'تنبيه'}
                      </Badge>
                    </td>
                    <td className="py-2 px-3 font-bold text-zinc-900 dark:text-zinc-100">{f.title}</td>
                    <td className="py-2 px-3 font-mono text-[11px] text-orange-500 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleOpenFindingEntity(f)}
                        className="flex flex-col gap-0.5 text-right cursor-pointer hover:underline focus:outline-none"
                        title={`فتح التفاصيل بالمعرّف الداخلي: ${f.entityId}`}
                      >
                        <span>{f.referenceNumber || f.entityId}</span>
                        {f.referenceNumber && f.referenceNumber !== f.entityId && (
                          <span className="text-[10px] text-zinc-400">ID: {f.entityId}</span>
                        )}
                      </button>
                    </td>
                    <td className="py-2 px-3 font-mono font-bold text-rose-500 whitespace-nowrap" dir="ltr">
                      {formatNativeCurrency(f.amount, f.currency)}
                    </td>
                    <td className="py-2 px-3 font-mono text-zinc-400 whitespace-nowrap" dir="ltr">
                      {formatNativeCurrency(f.absAmount, f.currency)}
                    </td>
                    <td className="py-2 px-3 text-zinc-500 dark:text-zinc-300">{f.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Native-Currency Wallets Breakdown Table (ZERO hardcoded 50 or EGP/USD confusion) */}
      <Card className="p-4 bg-white dark:bg-[#18181B] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-xs text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <Wallet className="w-4 h-4 text-orange-500 shrink-0" />
            أرصدة المحافظ والخزن الفعلية بعملتها الأصلية ({cashWallets.length})
          </h3>
          <span className="text-[11px] text-zinc-400">
            تُعرض كل محفظة بعملتها الفعلية دون تحويل تلقائي بسعر ثابت
          </span>
        </div>

        <div className="overflow-x-auto w-full">
          <table className="w-full min-w-[540px] text-right text-xs">
            <thead>
              <tr className="border-b border-gray-200 dark:border-[#27272A] text-zinc-400">
                <th className="py-2 px-3">اسم المحفظة / الخزينة</th>
                <th className="py-2 px-3">النوع والعملة</th>
                <th className="py-2 px-3">الرصيد الفعلي بعملته</th>
                <th className="py-2 px-3">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-[#27272A]">
              {cashWallets.map(w => (
                <tr key={w.id} className="hover:bg-gray-50/50 dark:hover:bg-[#27272A]/30">
                  <td className="py-2 px-3 font-bold text-zinc-900 dark:text-zinc-100">
                    {w.name}
                  </td>
                  <td className="py-2 px-3 text-zinc-400">
                    {w.type === 'treasury'
                      ? 'خزنة منفصلة'
                      : w.type === 'usdt'
                      ? 'رقمي (USDT)'
                      : 'محفظة استقبال تشغيلية'}{' '}
                    ({w.currency || 'EGP'})
                  </td>
                  <td className="py-2 px-3 font-mono font-bold text-zinc-800 dark:text-zinc-200" dir="ltr">
                    {formatNativeCurrency(w.balance, w.currency || 'EGP')}
                  </td>
                  <td className="py-2 px-3">
                    <Badge variant={w.isFrozen ? 'danger' : 'success'} size="sm">
                      {w.isFrozen ? 'مجمدة' : 'نشطة'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <AuditEntityDetailModal detail={selectedEntityDetail} onClose={() => setSelectedEntityDetail(null)} />
    </div>
  );
};
