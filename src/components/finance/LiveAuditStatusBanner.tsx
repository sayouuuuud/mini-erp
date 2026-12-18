import React, { useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  HelpCircle,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle
} from 'lucide-react';
import {
  formatAuditDiscrepancyTotals,
  type FinancialAuditReport
} from '../../services/financial/financialAuditEngine';
import { formatDateTime, formatNativeCurrency } from '../../utils/formatters';
import { Badge } from '../common/Badge';
import { Button } from '../common/Button';

interface LiveAuditStatusBannerProps {
  report: FinancialAuditReport | null;
  onRunManualAudit?: () => void;
  canRunManualAudit?: boolean;
  compact?: boolean;
  title?: string;
}

export const LiveAuditStatusBanner: React.FC<LiveAuditStatusBannerProps> = ({
  report,
  onRunManualAudit,
  canRunManualAudit = false,
  compact = false,
  title = 'حالة الرقابة المالية والمطابقة الحية'
}) => {
  const [expanded, setExpanded] = useState(false);

  if (!report) {
    return null;
  }

  const isMatched = report.status === 'matched';
  const isUnverifiable = report.status === 'unverifiable';
  const isDiscrepancy = report.status === 'discrepancy';

  const containerStyle = isDiscrepancy
    ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-200'
    : isUnverifiable
    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-200'
    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200';

  const statusLabel = isDiscrepancy
    ? `يوجد ${report.discrepancyCount} فروق تحتاج مراجعة`
    : isUnverifiable
    ? 'تعذر التحقق — ينقص مرجع افتتاح أو إغلاق'
    : `مطابق (${report.checksExecuted.length} فحوصات مستقلة)`;

  const badgeVariant = isDiscrepancy ? 'danger' : isUnverifiable ? 'warning' : 'success';

  return (
    <div
      dir="rtl"
      className={`rounded-2xl border p-3 sm:p-4 text-right transition-all ${containerStyle}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="shrink-0 mt-0.5">
            {isDiscrepancy ? (
              <ShieldAlert className="w-5 h-5 text-rose-500" />
            ) : isUnverifiable ? (
              <HelpCircle className="w-5 h-5 text-amber-500" />
            ) : (
              <ShieldCheck className="w-5 h-5 text-emerald-500" />
            )}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {!compact && (
                <span className="text-xs font-black text-zinc-900 dark:text-white">{title}</span>
              )}
              <Badge variant={badgeVariant} size="sm">
                {statusLabel}
              </Badge>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                آخر فحص: <strong className="font-mono">{formatDateTime(report.checkedAt)}</strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-600 dark:text-zinc-300">
              <span>
                عدد الفروق: <strong className="font-mono">{report.discrepancyCount}</strong>
              </span>
              {(() => {
                const totals = formatAuditDiscrepancyTotals(report);
                return (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>مجموع القيم المطلقة للفروق:</span>
                    {totals.perCurrency.length === 0 ? (
                      <strong dir="ltr" className="inline-block font-mono tabular-nums">
                        {totals.inlineText}
                      </strong>
                    ) : (
                      totals.perCurrency.map((c, idx) => (
                        <React.Fragment key={c.currency}>
                          {idx > 0 && <span className="text-zinc-400">+</span>}
                          <strong dir="ltr" className="inline-block font-mono tabular-nums">
                            {c.formatted}
                          </strong>
                        </React.Fragment>
                      ))
                    )}
                    {totals.convertedNote && (
                      <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                        ({totals.convertedNote})
                      </span>
                    )}
                  </span>
                );
              })()}
              {report.currencyReconciliations.map(rec => (
                <span key={rec.currency} className="inline-flex items-center gap-1">
                  <span>{rec.currency}:</span>
                  {rec.status === 'unverifiable' ? (
                    <strong className="text-amber-500">تعذر التحقق</strong>
                  ) : (
                    <strong
                      dir="ltr"
                      className={`inline-block font-mono tabular-nums ${
                        rec.status === 'discrepancy' ? 'text-rose-500' : 'text-emerald-500'
                      }`}
                    >
                      {rec.difference === 0
                        ? formatNativeCurrency(0, rec.currency)
                        : formatNativeCurrency(rec.difference, rec.currency)}
                    </strong>
                  )}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {report.findings.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setExpanded(prev => !prev)}
              icon={expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              className="text-xs cursor-pointer"
            >
              {expanded ? 'إخفاء الفروق' : `عرض الفروق (${report.findings.length})`}
            </Button>
          )}
          {canRunManualAudit && onRunManualAudit && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onRunManualAudit}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              className="text-xs cursor-pointer"
            >
              فحص يدوي الآن
            </Button>
          )}
        </div>
      </div>

      {isUnverifiable && !isDiscrepancy && (
        <div className="mt-2.5 text-[11px] text-amber-700 dark:text-amber-300 space-y-1">
          {report.currencyReconciliations
            .filter(r => r.status === 'unverifiable' && r.reason)
            .map(r => (
              <div key={r.currency} className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{r.reason}</span>
              </div>
            ))}
        </div>
      )}

      {expanded && report.findings.length > 0 && (
        <div className="mt-3 pt-3 border-t border-black/10 dark:border-white/10 space-y-2 max-h-72 overflow-y-auto">
          {report.findings.map(f => (
            <div
              key={f.id}
              className="p-2.5 rounded-xl bg-white/70 dark:bg-black/30 border border-rose-500/20 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={f.severity === 'critical' ? 'danger' : 'warning'} size="sm">
                    {f.severity === 'critical' ? 'حرج' : 'تنبيه'}
                  </Badge>
                  <strong className="text-zinc-900 dark:text-zinc-100">{f.title}</strong>
                  {f.referenceNumber && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                      #{f.referenceNumber}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-300 break-words">
                  {f.description}
                </p>
              </div>
              <div className="text-left shrink-0 font-mono text-xs space-y-0.5">
                <div className="text-rose-500 font-black" dir="ltr">
                  {formatNativeCurrency(f.amount, f.currency)}
                </div>
                <div className="text-[10px] text-zinc-400" dir="ltr">
                  |{formatNativeCurrency(f.absAmount, f.currency)}|
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {isMatched && compact && (
        <span className="sr-only">تم التحقق المالي المستقل بنجاح</span>
      )}
    </div>
  );
};
