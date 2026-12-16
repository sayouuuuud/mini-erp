import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FolderSearch,
  Layers,
  PauseCircle,
  Plus,
  RefreshCw,
  Scale,
  Settings2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { sourceRequest } from "../../services/catalog/sourceApi";
import { SupplierComparison } from "./SupplierComparison";
import { SourceConfigModal } from "./SourceConfigModal";
import { SourceImportModal } from "./SourceImportModal";
import { Button } from "../../components/common/Button";
import {
  PROVIDER_PRESETS,
  detectProviderFromUrl,
  type SavedSource,
  type SourceFocusField,
  type SourceStatus,
  SUPPLIER_REVIEW_REASONS,
} from "./sourceTypes";

export function ProductSourcesTab() {
  const [view, setView] = useState<"platforms" | "comparison">("platforms");
  const [sources, setSources] = useState<SavedSource[]>([]);
  const [statuses, setStatuses] = useState<SourceStatus[]>([]);
  const [erpStatus, setErpStatus] = useState<{
    configured?: boolean;
    lastError?: string;
    lastSuccess?: string | null;
    rateUSD_EGP?: number | null;
  } | null>(null);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  // Modals
  const [configOpen, setConfigOpen] = useState(false);
  const [configFocusField, setConfigFocusField] = useState<SourceFocusField | undefined>();
  const [editingSource, setEditingSource] = useState<SavedSource | null>(null);
  const [importSource, setImportSource] = useState<SavedSource | null>(null);

  async function loadSources() {
    setLoading(true);
    try {
      const data = await sourceRequest("");
      setSources(data.sources || []);
      setStatuses(data.statuses || []);
      setErpStatus(data.erp || null);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر تحميل المنصات.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSources();
  }, []);

  useEffect(() => {
    if (!statuses.some((s) => s.syncing)) return;
    const timer = setTimeout(() => {
      void loadSources();
    }, 5000);
    return () => clearTimeout(timer);
  }, [statuses]);

  async function handleRefreshSource(source: SavedSource) {
    setBusySourceId(source.id);
    setError("");
    setMessage("");
    try {
      const result = await sourceRequest(
        `/${encodeURIComponent(source.id)}/sync?async=1`,
        { method: "POST" },
      );
      if (result.started) {
        if (Array.isArray(result.statuses)) setStatuses(result.statuses);
        setMessage(
          `بدأ تحديث أسعار ${source.name} في الخلفية؛ ستتحدث البطاقة والكتالوج تلقائيًا فور الانتهاء.`,
        );
      } else {
        setMessage(
          result.applied
            ? result.failedParents
              ? `تم تحديث ${result.count} باقة. تعذر تحديث ${result.failedParents} لعبة وبقيت بياناتها السابقة.`
              : `تم تحديث ${result.count} منتج من ${source.name} وتحديث أسعار الكتالوج.`
            : "تغيرت إعدادات المنصة أثناء السحب وسيتم التحديث تلقائيًا.",
        );
        await loadSources();
        setCatalogVersion((v) => v + 1);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر تحديث المنصة.");
    } finally {
      setBusySourceId(null);
    }
  }

  async function handleDeleteSource(source: SavedSource) {
    setBusySourceId(source.id);
    setError("");
    setMessage("");
    try {
      const data = await sourceRequest(`/${encodeURIComponent(source.id)}`, {
        method: "DELETE",
      });
      setSources(data.sources || []);
      setStatuses(data.statuses || []);
      setErpStatus(data.erp || null);
      setConfirmDeleteId(null);
      setMessage(`تم حذف منصة "${source.name}" بنجاح.`);
      setCatalogVersion((v) => v + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر حذف المنصة.");
    } finally {
      setBusySourceId(null);
    }
  }

  function providerLabel(source: SavedSource) {
    const id = source.provider || detectProviderFromUrl(source.endpoint);
    return PROVIDER_PRESETS.find((p) => p.id === id)?.label || "مخصص";
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold text-base flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-orange-500" />
            مصادر المنتجات والربط بالمنصات
          </h3>
          <p className="text-xs text-zinc-500 mt-1">
            اربط منصات الموردين بقوالب جاهزة، تصفح واختر المنتجات في نافذة
            منبثقة منظمة، ودَع السيرفر يحدّث الأسعار ويختار الأرخص تلقائيًا.
          </p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setEditingSource(null);
            setConfigFocusField(undefined);
            setConfigOpen(true);
          }}
        >
          <Plus className="w-4 h-4" />
          إضافة منصة جديدة
        </Button>
      </div>

      {/* Clear 3-Step Visual Guide */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3 flex items-start gap-2.5">
          <span className="w-6 h-6 rounded-full bg-orange-500 text-white text-xs font-bold flex items-center justify-center shrink-0">
            1
          </span>
          <div>
            <p className="text-xs font-bold">أضف المنصة بالقالب الجاهز</p>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              اختر Bulkepin أو Epinby أو Reloadly وأدخل مفتاح الـ API فقط.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3 flex items-start gap-2.5">
          <span className="w-6 h-6 rounded-full bg-orange-500 text-white text-xs font-bold flex items-center justify-center shrink-0">
            2
          </span>
          <div>
            <p className="text-xs font-bold">تصفح واستورد من النافذة المنبثقة</p>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              ابحث في كل الألعاب، علّم على الباقات، واختر شجرتك أو أنشئ شجرة
              مخصصة.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 p-3 flex items-start gap-2.5">
          <span className="w-6 h-6 rounded-full bg-orange-500 text-white text-xs font-bold flex items-center justify-center shrink-0">
            3
          </span>
          <div>
            <p className="text-xs font-bold">تحديث ومقارنة تلقائية</p>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              السيرفر يحدّث التكلفة ويختار أرخص مورد ويحسب سعر البيع تلقائيًا.
            </p>
          </div>
        </div>
      </div>

      {/* Inner View Tabs */}
      <div
        className="flex flex-wrap items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-2.5"
        role="tablist"
        aria-label="عرض مصادر المنتجات"
      >
        <button
          type="button"
          role="tab"
          aria-selected={view === "platforms"}
          onClick={() => setView("platforms")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-all cursor-pointer ${
            view === "platforms"
              ? "bg-orange-500 text-white shadow-xs"
              : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700"
          }`}
        >
          <Layers className="w-4 h-4" />
          المنصات المتصلة ({sources.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "comparison"}
          onClick={() => setView("comparison")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-all cursor-pointer ${
            view === "comparison"
              ? "bg-orange-500 text-white shadow-xs"
              : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700"
          }`}
        >
          <Scale className="w-4 h-4" />
          مقارنة الأسعار والربط اليدوي
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}
      {message && (
        <div
          role="status"
          className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-800 dark:text-emerald-200"
        >
          {message}
        </div>
      )}

      {/* View 1: Platforms Cards */}
      {view === "platforms" && (
        <div className="space-y-4">
          {loading && sources.length === 0 ? (
            <p className="text-sm text-zinc-500 py-8 text-center">
              جارٍ تحميل المنصات المحفوظة…
            </p>
          ) : sources.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-zinc-200 dark:border-zinc-800 p-8 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-orange-500/10 text-orange-500 flex items-center justify-center mx-auto">
                <Layers className="w-6 h-6" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <h4 className="font-bold text-sm">لا توجد منصات مربوطة بعد</h4>
                <p className="text-xs text-zinc-500 leading-relaxed">
                  ابدأ بإضافة منصتك الأولى من القوالب الجاهزة (Bulkepin، Epinby،
                  Reloadly) أو أي رابط API مخصص، ثم تصفح المنتجات واختر ما تريد
                  استيراده مباشرة.
                </p>
              </div>
              <Button
                type="button"
                onClick={() => {
                  setEditingSource(null);
                  setConfigOpen(true);
                }}
              >
                <Plus className="w-4 h-4" />
                إضافة أول منصة الآن
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {sources.map((source) => {
                const status = statuses.find(
                  (item) => item.source_id === source.id,
                );
                const isBusy = busySourceId === source.id;
                const isConfirmingDelete = confirmDeleteId === source.id;
                const hasError = !!status?.error;
                return (
                  <article
                    key={source.id}
                    className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-3.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="font-bold text-sm truncate">
                            {source.name}
                          </h4>
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 font-medium">
                            {providerLabel(source)}
                          </span>
                        </div>
                        <p
                          className="text-[11px] text-zinc-500 mt-1 truncate"
                          dir="ltr"
                        >
                          {source.endpoint}
                        </p>
                      </div>

                      {!source.syncEnabled ? (
                        <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 font-bold shrink-0">
                          <PauseCircle className="w-3.5 h-3.5" />
                          متوقف
                        </span>
                      ) : status?.syncing ? (
                        <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-300 font-bold shrink-0">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          جارٍ السحب...
                        </span>
                      ) : hasError ? (
                        <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 font-bold shrink-0">
                          <AlertCircle className="w-3.5 h-3.5" />
                          خطأ
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          مفعّل
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 p-2.5 text-center text-xs">
                      <div>
                        <p className="text-[11px] text-zinc-500">
                          الباقات المستوردة
                        </p>
                        <p className="font-bold mt-0.5">
                          {status?.offerCount ?? 0}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-zinc-500">
                          دورة التحديث
                        </p>
                        <p className="font-bold mt-0.5">
                          كل {Math.round(source.intervalSeconds / 60)} د
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-zinc-500">
                          آخر تحديث ناجح
                        </p>
                        <p className="font-bold mt-0.5 text-[11px]">
                          {status?.succeeded_at
                            ? new Date(status.succeeded_at).toLocaleTimeString(
                                "ar-EG",
                              )
                            : "لم يبدأ بعد"}
                        </p>
                      </div>
                    </div>

                    {status?.lastRun && (
                      <div className="space-y-1 rounded-lg border border-zinc-200 p-2 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
                        <p>آخر دورة · {status.lastRun.requests} طلب · {Math.round(status.lastRun.durationMs / 1000)} ث</p>
                        <p>مقروء {status.lastRun.read} · محدد {status.lastRun.selected} · مستبعد {status.lastRun.excluded}</p>
                        {status.lastRun.coverCount !== undefined && <p>باقات لها غلاف لعبة متاح {status.lastRun.coverCount}</p>}
                        {Object.entries(status.lastRun.excludedReasons || {}).map(([reason, count]) => (
                          <p key={reason}>{SUPPLIER_REVIEW_REASONS[reason] || "بيانات غير صالحة"} · {count}</p>
                        ))}
                        {!!status.lastRun.failedParents?.length && (
                          <p className="text-amber-700 dark:text-amber-300">
                            تعذر تحديث {status.lastRun.failedParents.length} لعبة. احتفظ النظام ببياناتها السابقة واستبعد أسعارها من المقارنة.
                          </p>
                        )}
                        {status.lastRun.providerRetryUntil && status.lastRun.providerRetryUntil > Date.now() && (
                          <p>المورد طلب التأجيل لحد {new Date(status.lastRun.providerRetryUntil).toLocaleString("ar-EG")}</p>
                        )}
                      </div>
                    )}

                    {status?.error && (
                      <p
                        role="alert"
                        className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 rounded-lg px-2.5 py-2"
                      >
                        {status.error}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setImportSource(source)}
                      >
                        <FolderSearch className="w-3.5 h-3.5" />
                        تصفح واستيراد المنتجات
                      </Button>

                      {source.syncEnabled && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          loading={isBusy}
                          onClick={() => void handleRefreshSource(source)}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          تحديث الأسعار الآن
                        </Button>
                      )}

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingSource(source);
                          setConfigFocusField(undefined);
                          setConfigOpen(true);
                        }}
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        إعدادات / مفتاح
                      </Button>

                      {!isConfirmingDelete ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(source.id)}
                          className="text-red-600 dark:text-red-400 border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          حذف
                        </Button>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            loading={isBusy}
                            onClick={() => void handleDeleteSource(source)}
                            className="bg-red-600 hover:bg-red-700 text-white"
                          >
                            تأكيد الحذف
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            إلغاء
                          </Button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {erpStatus?.lastError && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-700 dark:text-red-300"
            >
              خطأ تحديث كتالوج البيع: {erpStatus.lastError}
            </div>
          )}
        </div>
      )}

      {/* View 2: Price Comparison & Manual Linking */}
      {view === "comparison" && <SupplierComparison version={catalogVersion} />}

      {/* Popup Modal 1: Add / Edit Platform */}
      <SourceConfigModal
        isOpen={configOpen}
        editingSource={editingSource}
        focusField={configFocusField}
        onClose={() => {
          setConfigFocusField(undefined);
          setConfigOpen(false);
        }}
        onSaved={(saved, nextStatuses, openImportAfter) => {
          setSources((current) => [
            saved,
            ...current.filter((item) => item.id !== saved.id),
          ]);
          if (nextStatuses) setStatuses(nextStatuses);
          setCatalogVersion((v) => v + 1);
          if (openImportAfter) {
            setConfigFocusField(undefined);
            setConfigOpen(false);
            setImportSource(saved);
          }
        }}
      />

      {/* Popup Modal 2: Browse & Selective Import */}
      <SourceImportModal
        isOpen={!!importSource}
        source={importSource}
        rateUSD_EGP={erpStatus?.rateUSD_EGP}
        onClose={() => setImportSource(null)}
        onReviewSource={(focusField) => {
          setEditingSource(importSource);
          setConfigFocusField(focusField);
          setImportSource(null);
          setConfigOpen(true);
        }}
        onImported={({
          source,
          statuses: nextStatuses,
          importedCount,
          backgroundSyncStarted,
        }) => {
          setSources((current) => [
            source,
            ...current.filter((item) => item.id !== source.id),
          ]);
          if (nextStatuses) setStatuses(nextStatuses);
          setCatalogVersion((v) => v + 1);
          setMessage(
            backgroundSyncStarted
              ? `بدأ السحب الشامل لمنصة "${source.name}" في الخلفية؛ ستصل الباقات إلى شجرة المنتجات تلقائيًا.`
              : `تم استيراد ${importedCount} باقة من "${source.name}" إلى شجرة المنتجات بنجاح.`,
          );
        }}
      />
    </div>
  );
}
