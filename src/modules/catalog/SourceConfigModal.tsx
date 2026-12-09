import { useEffect, useState } from "react";
import { CheckCircle2, Globe, KeyRound, Layers, Sparkles } from "lucide-react";
import { Modal } from "../../components/common/Modal";
import { Button } from "../../components/common/Button";
import { sourceRequest } from "../../services/catalog/sourceApi";
import {
  PROVIDER_PRESETS,
  createEmptyDraft,
  detectProviderFromUrl,
  type ProviderId,
  type SavedSource,
  type SourceDraft,
  type SourceStatus,
} from "./sourceTypes";

interface SourceConfigModalProps {
  isOpen: boolean;
  editingSource: SavedSource | null;
  onClose: () => void;
  onSaved: (
    source: SavedSource,
    statuses?: SourceStatus[],
    openImportAfter?: boolean,
  ) => void;
}

const inputClass =
  "block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm mt-1.5 focus:outline-none focus:ring-2 focus:ring-orange-500/40";

export function SourceConfigModal({
  isOpen,
  editingSource,
  onClose,
  onSaved,
}: SourceConfigModalProps) {
  const [draft, setDraft] = useState<SourceDraft>(() =>
    createEmptyDraft("bulkepin"),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState<{
    source: SavedSource;
    message: string;
    testedOk: boolean;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    setSavedNotice(null);
    if (editingSource) {
      const provider =
        editingSource.provider || detectProviderFromUrl(editingSource.endpoint);
      const isSandbox = editingSource.endpoint.includes("sandbox.reloadly.com");
      const base = createEmptyDraft(provider);
      setDraft({
        ...base,
        ...editingSource,
        provider,
        reloadlyEnv: isSandbox ? "sandbox" : "production",
        pagination: { ...base.pagination, ...editingSource.pagination },
        mapping: { ...base.mapping, ...editingSource.mapping },
        apiKey: "",
        clientId: "",
        clientSecret: "",
      });
    } else {
      setDraft(createEmptyDraft("bulkepin"));
    }
  }, [isOpen, editingSource]);

  function selectPreset(provider: ProviderId) {
    const next = createEmptyDraft(provider);
    setDraft(next);
    setError("");
    setSavedNotice(null);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSavedNotice(null);

    try {
      let apiKeyToSend = draft.apiKey.trim();
      if (draft.provider === "reloadly") {
        const cid = draft.clientId.trim();
        const csec = draft.clientSecret.trim();
        if (cid || csec) {
          if (!cid || !csec) {
            setError("أدخل كلًا من Client ID و Client Secret لحساب Reloadly.");
            setBusy(false);
            return;
          }
          apiKeyToSend = JSON.stringify({ clientId: cid, clientSecret: csec });
        }
      }

      const payload = {
        id: draft.id || undefined,
        provider: draft.provider,
        name:
          draft.name.trim() ||
          PROVIDER_PRESETS.find((p) => p.id === draft.provider)?.label ||
          "منصة منتجات",
        endpoint: draft.endpoint.trim(),
        authType: draft.authType,
        headerName: draft.headerName,
        apiKey: apiKeyToSend,
        currency: draft.currency.trim().toUpperCase() || "USD",
        autoDetect: draft.autoDetect,
        syncEnabled: draft.syncEnabled,
        intervalSeconds: draft.intervalSeconds,
        selectedIds: draft.selectedIds,
        pagination: draft.pagination,
        mapping: draft.mapping,
      };

      const data = await sourceRequest("", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const savedSource: SavedSource = data.source;
      onSaved(savedSource, data.statuses, false);

      // Immediately test connection so the user knows right away whether the key works.
      try {
        await sourceRequest(
          `/${encodeURIComponent(savedSource.id)}/preview`,
          { method: "POST" },
        );
        setSavedNotice({
          source: savedSource,
          testedOk: true,
          message:
            "تم الحفظ والتحقق من الاتصال بنجاح! يمكنك الآن تصفح واختيار المنتجات للاستيراد.",
        });
      } catch (cause) {
        setSavedNotice({
          source: savedSource,
          testedOk: false,
          message: `تم حفظ المنصة، لكن اختبار الاتصال رجّع تنبيهًا: ${cause instanceof Error ? cause.message : "تعذر الاتصال."}`,
        });
      }
      setDraft((prev) => ({
        ...prev,
        id: savedSource.id,
        apiKey: "",
        clientId: "",
        clientSecret: "",
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر حفظ المنصة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={editingSource ? `إعدادات منصة: ${editingSource.name}` : "إضافة منصة منتجات جديدة"}
      subtitle={
        editingSource
          ? "عدّل اسم المنصة أو مفتاح الـ API أو فترة التحديث."
          : "اختر قالب المنصة وأدخل مفتاح الـ API فقط — الباقي مضبوط تلقائيًا."
      }
      maxWidth="2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {!editingSource && (
          <div className="space-y-2">
            <p className="text-xs font-bold text-zinc-500">
              1. اختر نوع المنصة
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {PROVIDER_PRESETS.map((preset) => {
                const active = draft.provider === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busy}
                    onClick={() => selectPreset(preset.id)}
                    className={`text-right rounded-xl border p-3 transition-all cursor-pointer ${
                      active
                        ? "border-orange-500 bg-orange-500/10 ring-1 ring-orange-500/30"
                        : "border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm flex items-center gap-1.5">
                        {preset.id === "custom" ? (
                          <Globe className="w-4 h-4 text-zinc-400" />
                        ) : (
                          <Sparkles className="w-4 h-4 text-orange-500" />
                        )}
                        {preset.label}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                        {preset.badge}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 mt-1.5 leading-relaxed">
                      {preset.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-4 border-t border-zinc-200 dark:border-zinc-800 pt-4">
          <p className="text-xs font-bold text-zinc-500">
            {editingSource ? "بيانات الاتصال والمفتاح" : "2. بيانات الاتصال والمفتاح"}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="text-sm font-medium">
              اسم المنصة (يظهر في لوحتك)
              <input
                className={inputClass}
                required
                maxLength={100}
                placeholder="مثال: Bulkepin الرئيسي"
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>

            {draft.provider === "reloadly" && (
              <label className="text-sm font-medium">
                بيئة Reloadly
                <select
                  className={inputClass}
                  value={draft.reloadlyEnv}
                  onChange={(event) => {
                    const env = event.target.value as "production" | "sandbox";
                    setDraft({
                      ...draft,
                      reloadlyEnv: env,
                      endpoint:
                        env === "sandbox"
                          ? "https://giftcards-sandbox.reloadly.com"
                          : "https://giftcards.reloadly.com",
                    });
                  }}
                >
                  <option value="production">إنتاج حقيقي (Production)</option>
                  <option value="sandbox">بيئة تجريبية (Sandbox)</option>
                </select>
              </label>
            )}

            {draft.provider === "custom" && (
              <label className="text-sm font-medium">
                رابط قائمة المنتجات (GET JSON)
                <input
                  className={inputClass}
                  type="url"
                  dir="ltr"
                  required
                  placeholder="https://supplier.example/api/products"
                  value={draft.endpoint}
                  onChange={(event) =>
                    setDraft({ ...draft, endpoint: event.target.value })
                  }
                />
              </label>
            )}
          </div>

          {draft.provider === "reloadly" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="text-sm font-medium">
                Client ID
                <input
                  className={inputClass}
                  dir="ltr"
                  required={!draft.id}
                  placeholder={
                    draft.id
                      ? "اتركه فارغًا للاحتفاظ بالبيانات المحفوظة"
                      : "أدخل Reloadly Client ID"
                  }
                  value={draft.clientId}
                  onChange={(event) =>
                    setDraft({ ...draft, clientId: event.target.value })
                  }
                />
              </label>
              <label className="text-sm font-medium">
                Client Secret
                <input
                  className={inputClass}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  required={!draft.id}
                  placeholder={
                    draft.id
                      ? "اتركه فارغًا للاحتفاظ بالبيانات المحفوظة"
                      : "أدخل Reloadly Client Secret"
                  }
                  value={draft.clientSecret}
                  onChange={(event) =>
                    setDraft({ ...draft, clientSecret: event.target.value })
                  }
                />
              </label>
            </div>
          ) : (
            draft.authType !== "none" && (
              <label className="block text-sm font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-orange-500" />
                  {draft.provider === "epinby"
                    ? "مفتاح X-API-KEY من حساب Epinby"
                    : "مفتاح API الخاص بالمنصة"}
                </span>
                <input
                  className={inputClass}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  required={!draft.id}
                  value={draft.apiKey}
                  placeholder={
                    draft.id
                      ? "المفتاح محفوظ ومشفّر — اتركه فارغًا للاحتفاظ به أو اكتب مفتاحًا جديدًا لتغييره"
                      : "ألصق مفتاح الـ API هنا"
                  }
                  onChange={(event) =>
                    setDraft({ ...draft, apiKey: event.target.value })
                  }
                />
                <span className="block text-xs text-zinc-500 mt-1">
                  يُحفظ المفتاح مشفرًا على السيرفر فقط ولا يظهر في المتصفح مرة أخرى.
                </span>
              </label>
            )
          )}

          {draft.provider === "custom" && (
            <div className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="text-xs font-medium">
                  طريقة المصادقة
                  <select
                    className={inputClass}
                    value={draft.authType}
                    onChange={(event) =>
                      setDraft({ ...draft, authType: event.target.value })
                    }
                  >
                    <option value="bearer">Bearer Token</option>
                    <option value="header">ترويسة مخصصة (Header)</option>
                    <option value="none">بدون مفتاح (عام)</option>
                  </select>
                </label>
                {draft.authType === "header" && (
                  <label className="text-xs font-medium">
                    اسم الترويسة
                    <input
                      className={inputClass}
                      dir="ltr"
                      required
                      value={draft.headerName}
                      onChange={(event) =>
                        setDraft({ ...draft, headerName: event.target.value })
                      }
                    />
                  </label>
                )}
                <label className="text-xs font-medium">
                  العملة
                  <input
                    className={inputClass}
                    dir="ltr"
                    maxLength={3}
                    required
                    value={draft.currency}
                    onChange={(event) =>
                      setDraft({ ...draft, currency: event.target.value })
                    }
                  />
                </label>
              </div>
              <details className="pt-2">
                <summary className="text-xs font-bold cursor-pointer text-zinc-600 dark:text-zinc-300">
                  إعدادات متقدمة للروابط المخصصة (الصفحات وربط الحقول)
                </summary>
                <div className="space-y-3 mt-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="text-xs">
                      تقسيم الصفحات
                      <select
                        className={inputClass}
                        value={draft.pagination.mode}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            pagination: {
                              ...draft.pagination,
                              mode: event.target.value,
                              parameter:
                                event.target.value === "offset"
                                  ? "offset"
                                  : "page",
                              start: event.target.value === "offset" ? 0 : 1,
                            },
                          })
                        }
                      >
                        <option value="none">صفحة واحدة</option>
                        <option value="page">رقم صفحة (page)</option>
                        <option value="offset">إزاحة (offset)</option>
                      </select>
                    </label>
                    {draft.pagination.mode !== "none" && (
                      <label className="text-xs">
                        حجم الصفحة
                        <input
                          className={inputClass}
                          type="number"
                          min={1}
                          max={1000}
                          value={draft.pagination.pageSize}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              pagination: {
                                ...draft.pagination,
                                pageSize: Number(event.target.value),
                              },
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={draft.autoDetect}
                      onChange={(event) =>
                        setDraft({ ...draft, autoDetect: event.target.checked })
                      }
                    />
                    تعرّف تلقائي على حقول JSON
                  </label>
                  {!draft.autoDetect && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {Object.entries({
                        items: "مسار القائمة",
                        id: "رقم المنتج",
                        name: "الاسم",
                        price: "السعر",
                      }).map(([key, label]) => (
                        <label key={key} className="text-xs">
                          {label}
                          <input
                            className={inputClass}
                            dir="ltr"
                            value={
                              draft.mapping[
                                key as keyof SourceDraft["mapping"]
                              ] || ""
                            }
                            onChange={(event) =>
                              setDraft({
                                ...draft,
                                mapping: {
                                  ...draft.mapping,
                                  [key]: event.target.value,
                                },
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            </div>
          )}

          <div className="rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.syncEnabled}
                  onChange={(event) =>
                    setDraft({ ...draft, syncEnabled: event.target.checked })
                  }
                />
                تفعيل تحديث الأسعار التلقائي في الخلفية
              </label>
              <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                كل
                <input
                  type="number"
                  min={1}
                  max={1440}
                  step={1}
                  required
                  className="w-20 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-center"
                  value={draft.intervalSeconds / 60}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      intervalSeconds: Math.max(
                        60,
                        Math.round(Number(event.target.value) * 60),
                      ),
                    })
                  }
                />
                دقيقة
              </label>
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {savedNotice && (
          <div
            role="status"
            className={`rounded-xl border p-3.5 text-sm space-y-3 ${
              savedNotice.testedOk
                ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200"
                : "border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200"
            }`}
          >
            <p className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {savedNotice.message}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => onSaved(savedNotice.source, undefined, true)}
              >
                <Layers className="w-4 h-4" />
                فتح نافذة تصفح واستيراد المنتجات الآن
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onClose}
              >
                إغلاق
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            إلغاء
          </Button>
          <Button type="submit" loading={busy}>
            {editingSource ? "حفظ التعديلات واختبار الاتصال" : "حفظ واختبار الاتصال"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
