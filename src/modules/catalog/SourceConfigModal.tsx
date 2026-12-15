import { useEffect, useState } from "react";
import {
  CheckCircle2,
  FileUp,
  Globe,
  KeyRound,
  Layers,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Modal } from "../../components/common/Modal";
import { Button } from "../../components/common/Button";
import { sourceRequest } from "../../services/catalog/sourceApi";
import {
  PROVIDER_PRESETS,
  createEmptyDraft,
  detectProviderFromUrl,
  type DiscoveredContainer,
  type DiscoveredField,
  type DiscoveryLog,
  type DocsDiscovery,
  type SourceFocusField,
  type PreviewProduct,
  type PreviewResponse,
  type ProviderId,
  type SavedSource,
  type SourceDraft,
  type SourceMapping,
  type SourceStatus,
} from "./sourceTypes";

const MAPPING_FIELD_LABELS: {
  key: keyof SourceMapping;
  label: string;
  placeholder: string;
  required?: boolean;
}[] = [
  {
    key: "items",
    label: "مسار القائمة في JSON",
    placeholder: "مثال: games أو data.products (اتركه فارغًا للجذر)",
  },
  {
    key: "id",
    label: "رقم المنتج / المعرّف",
    placeholder: "مثال: id أو game_id أو sku",
    required: true,
  },
  {
    key: "name",
    label: "اسم اللعبة / المنتج",
    placeholder: "مثال: name أو games أو item أو title",
    required: true,
  },
  {
    key: "price",
    label: "السعر",
    placeholder: "مثال: price أو cost_usd أو pricing.amount",
    required: true,
  },
  {
    key: "image",
    label: "رابط الصورة",
    placeholder: "مثال: image أو icon أو cover_img أو images.0",
  },
  {
    key: "description",
    label: "الوصف / التفاصيل",
    placeholder: "مثال: description أو desc أو about",
  },
  {
    key: "game",
    label: "اسم اللعبة / التصنيف (اختياري)",
    placeholder: "مثال: game_name أو category.name",
  },
  {
    key: "stock",
    label: "المخزون (اختياري)",
    placeholder: "مثال: stock أو qty",
  },
  {
    key: "available",
    label: "حالة التوفر (اختياري)",
    placeholder: "مثال: available أو status أو in_stock",
  },
  {
    key: "region",
    label: "المنطقة / الدولة (اختياري)",
    placeholder: "مثال: region أو country",
  },
  {
    key: "variant",
    label: "الباقة / الفئة (اختياري)",
    placeholder: "مثال: variant أو package",
  },
];

interface SourceConfigModalProps {
  isOpen: boolean;
  editingSource: SavedSource | null;
  focusField?: SourceFocusField;
  onClose: () => void;
  onSaved: (
    source: SavedSource,
    statuses?: SourceStatus[],
    openImportAfter?: boolean,
  ) => void;
}

const inputClass =
  "block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm mt-1.5 focus:outline-none focus:ring-2 focus:ring-orange-500/40";

const HIDDEN_PRESETS_KEY = "mini_erp_hidden_provider_presets";
const HIDE_ALL_PRESETS_KEY = "mini_erp_hide_all_provider_presets";

function readHiddenPresets(): ProviderId[] {
  try {
    const raw = window.localStorage.getItem(HIDDEN_PRESETS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is ProviderId => typeof id === "string" && id !== "custom")
      : [];
  } catch {
    return [];
  }
}

function readHideAllPresets(): boolean {
  try {
    return window.localStorage.getItem(HIDE_ALL_PRESETS_KEY) === "1";
  } catch {
    return false;
  }
}

export function SourceConfigModal({
  isOpen,
  editingSource,
  focusField,
  onClose,
  onSaved,
}: SourceConfigModalProps) {
  const [draft, setDraft] = useState<SourceDraft>(() =>
    createEmptyDraft("bulkepin"),
  );
  const [busy, setBusy] = useState(false);
  const [aiPreview, setAiPreview] = useState<{ name: string; game?: string; categoryName?: string; price: number; currency: string }[]>([]);
  const [aiAliases, setAiAliases] = useState<{ alias: string; canonical: string; reason?: string; approved?: boolean }[]>([]);

  const [error, setError] = useState("");
  const [docsProposal, setDocsProposal] = useState<DocsDiscovery>();
  const [docsLogs, setDocsLogs] = useState<DiscoveryLog[]>([]);
  const [docsBusy, setDocsBusy] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [uploadedDoc, setUploadedDoc] = useState<{
    name: string;
    mimeType: string;
    content: string;
    encoding: "utf8" | "base64";
    size: number;
  } | null>(null);
  const [pastedDoc, setPastedDoc] = useState("");
  const [showPasteDoc, setShowPasteDoc] = useState(false);
  const [hiddenPresets, setHiddenPresets] = useState<ProviderId[]>(() => readHiddenPresets());
  const [hideAllPresets, setHideAllPresets] = useState<boolean>(() => readHideAllPresets());
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [discoveredFields, setDiscoveredFields] = useState<DiscoveredField[]>(
    [],
  );
  const [discoveredContainers, setDiscoveredContainers] = useState<
    DiscoveredContainer[]
  >([]);
  const [savedNotice, setSavedNotice] = useState<{
    source: SavedSource;
    message: string;
    testedOk: boolean;
    detectedMapping?: SourceMapping;
    sampleProduct?: PreviewProduct;
    detectedCount?: number;
    skippedCount?: number;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setAiPreview([]);
    setDocsProposal(undefined);
    setDocsLogs([]);
    setAiAliases([]);
    setError("");
    setSavedNotice(null);
    setDocsOpen(focusField === "docsUrl");
    setUploadedDoc(null);
    setPastedDoc("");
    setShowPasteDoc(false);
    setAdvancedOpen(Boolean(focusField));
    setDiscoveredFields([]);
    setDiscoveredContainers([]);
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
        autoDetect: focusField && focusField !== "catalogEndpoint" && focusField !== "docsUrl" ? false : editingSource.autoDetect,
        apiKey: "",
        clientId: "",
        clientSecret: "",
      });
    } else {
      const nextHidden = readHiddenPresets();
      const nextHideAll = readHideAllPresets();
      setHiddenPresets(nextHidden);
      setHideAllPresets(nextHideAll);
      const firstVisible = nextHideAll
        ? "custom"
        : (PROVIDER_PRESETS.find((p) => !nextHidden.includes(p.id))?.id ?? "custom");
      setDraft(createEmptyDraft(firstVisible));
    }
    if (focusField) {
      const timer = setTimeout(() => {
        const el = document.querySelector<HTMLElement>(`[data-focus-field="${focusField}"]`);
        el?.focus();
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [isOpen, editingSource, focusField]);

  function persistHideAllPresets(next: boolean) {
    setHideAllPresets(next);
    try {
      window.localStorage.setItem(HIDE_ALL_PRESETS_KEY, next ? "1" : "0");
    } catch { /* ignore */ }
    if (next) {
      selectPreset("custom");
    }
  }

  function hidePreset(id: ProviderId) {
    if (id === "custom") return;
    const next = [...new Set([...hiddenPresets, id])];
    setHiddenPresets(next);
    try {
      window.localStorage.setItem(HIDDEN_PRESETS_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
    if (draft.provider === id) {
      const fallback = PROVIDER_PRESETS.find((p) => !next.includes(p.id))?.id ?? "custom";
      selectPreset(fallback);
    }
  }

  function restoreHiddenPresets() {
    setHiddenPresets([]);
    setHideAllPresets(false);
    try {
      window.localStorage.removeItem(HIDDEN_PRESETS_KEY);
      window.localStorage.setItem(HIDE_ALL_PRESETS_KEY, "0");
    } catch { /* ignore */ }
  }

  function selectPreset(provider: ProviderId) {
    setAiPreview([]);
    const next = createEmptyDraft(provider);
    setDraft(next);
    setError("");
    setSavedNotice(null);
  }

  function buildDocsPayload(docsUrlOverride?: string) {
    if (uploadedDoc) {
      return {
        docFile: {
          name: uploadedDoc.name,
          mimeType: uploadedDoc.mimeType,
          content: uploadedDoc.content,
          encoding: uploadedDoc.encoding,
        },
      };
    }
    if (pastedDoc.trim()) {
      const trimmed = pastedDoc.trim();
      const name = trimmed.startsWith("{")
        ? "pasted-docs.json"
        : /^(?:openapi|swagger):/m.test(trimmed)
          ? "pasted-docs.yaml"
          : "pasted-docs.txt";
      return {
        docFile: {
          name,
          mimeType: "text/plain",
          content: trimmed,
          encoding: "utf8" as const,
        },
      };
    }
    const url = (docsUrlOverride ?? draft.docsUrl)?.trim();
    return url ? { docsUrl: url } : null;
  }

  async function handleDocFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1_500_000) {
      setError("حجم ملف التوثيق يتجاوز 1.5 ميجابايت.");
      return;
    }
    setError("");
    setDocsProposal(undefined);
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (isPdf) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const comma = result.indexOf(",");
          resolve(comma === -1 ? result : result.slice(comma + 1));
        };
        reader.onerror = () => reject(new Error("تعذر قراءة ملف PDF."));
        reader.readAsDataURL(file);
      });
      setUploadedDoc({
        name: file.name,
        mimeType: "application/pdf",
        content: base64,
        encoding: "base64",
        size: file.size,
      });
    } else {
      const text = await file.text();
      setUploadedDoc({
        name: file.name,
        mimeType: file.type || "text/plain",
        content: text,
        encoding: "utf8",
        size: file.size,
      });
    }
    setPastedDoc("");
    setShowPasteDoc(false);
    setDocsOpen(true);
  }

  async function testConnection(savedSource: SavedSource) {
    try {
      const previewData: PreviewResponse = await sourceRequest(
        `/${encodeURIComponent(savedSource.id)}/preview`,
        { method: "POST" },
      );
      if (Array.isArray(previewData?.availableFields)) {
        setDiscoveredFields(previewData.availableFields);
      }
      if (Array.isArray(previewData?.availableContainers)) {
        setDiscoveredContainers(previewData.availableContainers);
      }
      const hasDetectedMapping =
        !previewData?.adapter &&
        previewData?.mapping &&
        Object.keys(previewData.mapping).length > 0;
      setSavedNotice({
        source: savedSource,
        testedOk: true,
        message:
          "نجح اختبار الاتصال. يمكنك فتح المعاينة واختيار الباقات.",
        detectedMapping: hasDetectedMapping ? previewData.mapping : undefined,
        sampleProduct: previewData?.products?.[0],
        detectedCount: previewData?.count,
        skippedCount: previewData?.skippedCount || 0,
      });
    } catch (cause) {
      const docsPayload = buildDocsPayload(savedSource.docsUrl);
      if (docsPayload && !savedSource.gamesEndpoint) {
        try {
          const proposal: DocsDiscovery = await sourceRequest(
            `/${encodeURIComponent(savedSource.id)}/discover-docs`,
            { method: "POST", body: JSON.stringify(docsPayload) },
          );
          setDocsLogs(proposal.logs || []);
          const mergedSettings = {
            ...savedSource,
            ...proposal.settings,
            pagination: {
              ...savedSource.pagination,
              ...(proposal.settings.pagination || {}),
            },
            apiKey: "",
            expectedRevision: proposal.revision,
          };
          const adopted = await sourceRequest("", {
            method: "POST",
            body: JSON.stringify(mergedSettings),
          });
          const fixedSource: SavedSource = adopted.source;
          setDraft((prev) => ({
            ...prev,
            ...fixedSource,
            pagination: { ...prev.pagination, ...fixedSource.pagination },
            mapping: { ...prev.mapping, ...fixedSource.mapping },
            apiKey: "",
            clientId: "",
            clientSecret: "",
          }));
          setDocsProposal(undefined);
          onSaved(fixedSource, adopted.statuses, false);
          setSavedNotice({
            source: fixedSource,
            testedOk: true,
            message:
              "تم تحليل التوثيق واكتشاف المسارات والمصادقة الصحيحة تلقائيًا — نجح الاتصال!",
            sampleProduct: proposal.products?.[0],
          });
          return;
        } catch (docsCause) {
          setDocsLogs((docsCause as { logs?: DiscoveryLog[] })?.logs ?? []);
        }
      }
      setSavedNotice({
        source: savedSource,
        testedOk: false,
        message: `تعذر اختبار الاتصال. ${cause instanceof Error ? cause.message : "تعذر الاتصال."}`,
      });
    }
  }

  async function inspectDocs() {
    const docsPayload = buildDocsPayload();
    if (!draft.id || !docsPayload) return;
    setDocsBusy(true);
    setDocsProposal(undefined);
    setError("");
    try {
      const proposal: DocsDiscovery = await sourceRequest("/" + encodeURIComponent(draft.id) + "/discover-docs", {
        method: "POST", body: JSON.stringify(docsPayload),
      });
      setDocsProposal(proposal);
      setDocsLogs(proposal.logs);
      setDocsOpen(true);
      setDraft((prev) => ({
        ...prev,
        ...proposal.settings,
        pagination: {
          ...prev.pagination,
          ...(proposal.settings.pagination || {}),
        },
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر تحليل التوثيق.");
      setDocsLogs((cause as { logs?: DiscoveryLog[] })?.logs ?? []);
    } finally {
      setDocsBusy(false);
    }
  }

  async function adoptDocs() {
    if (!docsProposal) return;
    setDocsBusy(true);
    setError("");
    try {
      const applied = {
        ...draft,
        ...docsProposal.settings,
        pagination: {
          ...draft.pagination,
          ...(docsProposal.settings.pagination || {}),
        },
      };
      const data = await sourceRequest("", {
        method: "POST",
        body: JSON.stringify({ ...applied, expectedRevision: docsProposal.revision }),
      });
      setDraft({ ...applied, apiKey: "" });
      setDocsProposal(undefined);
      setSavedNotice({ source: data.source, testedOk: true, message: "تم اعتماد مسارات الكتالوج المختبرة." });
      onSaved(data.source, data.statuses, false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر اعتماد المسارات.");
    } finally {
      setDocsBusy(false);
    }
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
        catalogEndpoint: draft.catalogEndpoint?.trim(),
        docsUrl: draft.docsUrl?.trim(),
        gamesEndpoint: draft.gamesEndpoint?.trim(),
        detailQueryParam: draft.detailQueryParam?.trim(),
        authType: draft.authType,
        headerName: draft.headerName,
        queryParam: draft.authType === "query" ? (draft.queryParam?.trim() || "api_key") : "",
        apiKey: apiKeyToSend,
        currency: draft.currency.trim().toUpperCase() || "USD",
        autoDetect: draft.autoDetect,
        syncEnabled: draft.syncEnabled,
        intervalSeconds: draft.intervalSeconds,
        selectedIds: draft.selectedIds,
        pagination: draft.pagination,
        mapping: draft.mapping,
        relations: draft.relations || [],
      };

      const data = await sourceRequest("", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const savedSource: SavedSource = data.source;
      onSaved(savedSource, data.statuses, false);

      const submitter = (event.nativeEvent as SubmitEvent).submitter;
      if (submitter?.getAttribute("value") === "save") {
        setSavedNotice({ source: savedSource, testedOk: false, message: "تم حفظ إعدادات المورد." });
      } else {
        await testConnection(savedSource);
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
          hideAllPresets ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 dark:border-zinc-800 px-3 py-2 text-xs text-zinc-500">
              <span>الوضع المباشر مفعّل (منصة مخصصة بدون قوالب جاهزة)</span>
              <button
                type="button"
                className="text-orange-600 dark:text-orange-400 font-medium hover:underline cursor-pointer"
                onClick={() => persistHideAllPresets(false)}
              >
                إظهار القوالب الجاهزة
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-zinc-500">
                  1. اختر نوع المنصة
                </p>
                <div className="flex items-center gap-3 text-[11px]">
                  {hiddenPresets.length > 0 && (
                    <button
                      type="button"
                      className="text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                      onClick={() => restoreHiddenPresets()}
                    >
                      استعادة القوالب المخفية ({hiddenPresets.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:underline cursor-pointer"
                    onClick={() => persistHideAllPresets(true)}
                  >
                    إخفاء القوالب الجاهزة
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {PROVIDER_PRESETS.filter((preset) => !hiddenPresets.includes(preset.id)).map((preset) => {
                  const active = draft.provider === preset.id;
                  return (
                    <div key={preset.id} className="relative group">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => selectPreset(preset.id)}
                        className={`w-full text-right rounded-xl border p-3 transition-all cursor-pointer ${
                          active
                            ? "border-orange-500 bg-orange-500/10 ring-1 ring-orange-500/30"
                            : "border-zinc-200 dark:border-zinc-800 hover:border-zinc-400 dark:hover:border-zinc-600"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 pl-5">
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
                      {preset.id !== "custom" && (
                        <button
                          type="button"
                          title={`إخفاء قالب ${preset.label}`}
                          aria-label={`إخفاء قالب ${preset.label}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            hidePreset(preset.id);
                          }}
                          className="absolute top-2 left-2 rounded-md p-1 text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )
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
                    : draft.provider === "g2bulk"
                      ? "مفتاح X-API-Key من حساب G2Bulk"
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
                    onChange={(event) => {
                      const nextAuth = event.target.value;
                      setDraft({
                        ...draft,
                        authType: nextAuth,
                        ...(nextAuth === "query" && !draft.queryParam ? { queryParam: "api_key" } : {}),
                      });
                    }}
                  >
                    <option value="bearer">Bearer Token</option>
                    <option value="header">ترويسة (Header)</option>
                    <option value="query">معامل رابط (api_key)</option>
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
                {draft.authType === "query" && (
                  <label className="text-xs font-medium">
                    اسم معامل المفتاح
                    <input
                      className={inputClass}
                      dir="ltr"
                      required
                      placeholder="api_key"
                      value={draft.queryParam || ""}
                      onChange={(event) =>
                        setDraft({ ...draft, queryParam: event.target.value })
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
              <details
                className="pt-2"
                open={advancedOpen || !draft.autoDetect}
                onToggle={(event) =>
                  setAdvancedOpen((event.target as HTMLDetailsElement).open)
                }
              >
                <summary className="text-xs font-bold cursor-pointer text-zinc-600 dark:text-zinc-300">
                  إعدادات متقدمة للروابط المخصصة (الصفحات وربط الحقول)
                </summary>
                <div className="space-y-3 mt-3">
                  {editingSource && (
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError("");
                        try {
                          const { proposal } = await sourceRequest("/" + encodeURIComponent(editingSource.id) + "/ai", { method: "POST" });
                          setAiPreview(proposal.preview || []);
                          setAiAliases(proposal.suggestedAliases || []);
                          setDraft(previous => ({ ...previous, autoDetect: false,
                            mapping: { ...previous.mapping, ...proposal.mapping }, relations: proposal.relations || [] }));
                          setAdvancedOpen(true);
                        } catch (cause) {
                          setError(cause instanceof Error ? cause.message : "تعذر تحليل المورد");
                        } finally { setBusy(false); }
                      }}>
                      اقتراح ربط الحقول باستخدام Gemini — راجع الحقول ثم احفظ
                    </Button>
                  )}

                  {!!aiPreview.length && (
                    <div className="space-y-1 rounded border p-2 text-xs" aria-label="معاينة اقتراح Gemini">
                      <p className="font-bold">عينة للتحقق قبل اعتماد الاقتراح</p>
                      {aiPreview.map((product, index) => (
                        <p key={index} className="break-words">
                          {[product.game, product.categoryName, product.name].filter(Boolean).join(" · ")}
                          {" — "}{product.price} {product.currency}
                        </p>
                      ))}
                    </div>
                  )}
                  {!!draft.relations?.length && (
                    <div className="space-y-2 rounded border p-2 text-xs">
                      <p className="font-bold">راجع علاقات الألعاب والأقسام قبل الحفظ</p>
                      {draft.relations.map((relation, index) => (
                        <div key={index} className="break-words">
                          <span>{relation.role === "game" ? "اللعبة" : "القسم"} · {relation.parentItems} · {relation.parentId} ← {relation.foreignKey}</span>
                          <button type="button" className="mr-2 text-rose-500" onClick={() => setDraft({
                            ...draft, relations: draft.relations?.filter((_, position) => position !== index),
                          })}>إزالة العلاقة</button>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!aiAliases.length && (
                    <div className="space-y-1.5 rounded border p-2 text-xs" aria-label="مرادفات مقترحة من Gemini">
                      <p className="font-bold">مرادفات مقترحة للمراجعة (تُعتمد يدويًا فقط)</p>
                      {aiAliases.map((item, idx) => (
                        <div key={item.alias + ":" + item.canonical} className="flex flex-wrap items-center justify-between gap-2">
                          <span>{item.alias} ← {item.canonical}{item.reason ? ` (${item.reason})` : ""}</span>
                          {item.approved ? (
                            <span className="text-emerald-600 font-bold">تم الاعتماد</span>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setError("");
                                try {
                                  await sourceRequest("/aliases", {
                                    method: "POST",
                                    body: JSON.stringify({ alias: item.alias, canonical: item.canonical }),
                                  });
                                  setAiAliases(prev => prev.map((entry, pos) => pos === idx ? { ...entry, approved: true } : entry));
                                } catch (cause) {
                                  setError(cause instanceof Error ? cause.message : "تعذر اعتماد المرادف.");
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              اعتماد المرادف
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <label className="block text-xs">
                    رابط الكتالوج الموثق لدى المورد (اختياري)
                    <input
                      data-focus-field="catalogEndpoint"
                      className={inputClass}
                      value={draft.catalogEndpoint || ""}
                      maxLength={2048}
                      onChange={(event) => setDraft({ ...draft, catalogEndpoint: event.target.value })}
                    />
                  </label>
                  {editingSource?.discovery?.previous?.mapping && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const previous = editingSource.discovery?.previous?.mapping;
                        if (previous) setDraft({
                          ...draft, autoDetect: false, mapping: { ...draft.mapping, ...previous },
                        });
                      }}
                    >
                      استخدام ربط الحقول السابق
                    </Button>
                  )}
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
                    تعرّف تلقائي ذكي على حقول JSON (مُوصى به)
                  </label>
                  {!draft.autoDetect && (
                    <div className="space-y-2.5">
                      {discoveredFields.length > 0 && (
                        <p className="text-[11px] text-zinc-500">
                          اختر من قائمة الحقول المكتشفة من الـ API أو اكتب المسار يدويًا.
                        </p>
                      )}
                      <datalist id="source-discovered-containers">
                        {discoveredContainers.map((c) => (
                          <option
                            key={c.path || "__root__"}
                            value={c.path}
                            label={`${c.path || "(الجذر)"} — ${c.rowCount} عنصر`}
                          />
                        ))}
                      </datalist>
                      <datalist id="source-discovered-fields">
                        {discoveredFields.map((f) => (
                          <option
                            key={f.path}
                            value={f.path}
                            label={f.sample ? `${f.path} (${f.sample})` : f.path}
                          />
                        ))}
                      </datalist>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {MAPPING_FIELD_LABELS.map((field) => (
                          <label key={field.key} className="text-xs">
                            <span>
                              {field.label}
                              {field.required && (
                                <span className="text-red-500 mr-0.5">*</span>
                              )}
                            </span>
                            <input
                              data-focus-field={field.key}
                              className={inputClass}
                              dir="ltr"
                              list={
                                field.key === "items"
                                  ? "source-discovered-containers"
                                  : "source-discovered-fields"
                              }
                              placeholder={field.placeholder}
                              value={draft.mapping[field.key] || ""}
                              onChange={(event) =>
                                setDraft({
                                  ...draft,
                                  mapping: {
                                    ...draft.mapping,
                                    [field.key]: event.target.value,
                                  },
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </details>
            </div>
          )}

          <details open={docsOpen}
            onToggle={(event) => setDocsOpen((event.target as HTMLDetailsElement).open)}
            className="space-y-3 rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
            <summary className="cursor-pointer text-sm font-bold">توثيق المورد ومسارات الكتالوج</summary>
            <label className="block text-xs">
              رابط التوثيق (اختياري لاكتشاف المسار الصحيح تلقائيًا)
              <input data-focus-field="docsUrl" type="url" dir="ltr" maxLength={2048} className={inputClass}
                value={draft.docsUrl || ""} onChange={event => {
                  setDraft({ ...draft, docsUrl: event.target.value });
                  setDocsProposal(undefined);
                }} />
            </label>
            <div className="space-y-2 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer text-orange-600 dark:text-orange-400 hover:underline">
                  <FileUp className="w-4 h-4 shrink-0" />
                  <span>رفع ملف توثيق (Postman / OpenAPI / JSON / YAML / PDF / HTML / MD / TXT / HAR)</span>
                  <input
                    type="file"
                    aria-label="رفع ملف توثيق المورد"
                    accept=".json,.yaml,.yml,.md,.txt,.html,.htm,.pdf,.har"
                    className="sr-only"
                    onChange={(event) => void handleDocFileChange(event)}
                  />
                </label>
                <button
                  type="button"
                  className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 underline cursor-pointer"
                  onClick={() => setShowPasteDoc((prev) => !prev)}
                >
                  {showPasteDoc ? "إخفاء اللصق المباشر" : "أو الصق نص/JSON التوثيق مباشرة"}
                </button>
              </div>
              {uploadedDoc && (
                <div className="flex items-center justify-between gap-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 text-xs">
                  <span dir="ltr" className="truncate font-mono text-emerald-700 dark:text-emerald-300">
                    {uploadedDoc.name} ({Math.max(1, Math.round(uploadedDoc.size / 1024))} KB)
                  </span>
                  <button
                    type="button"
                    aria-label="إزالة ملف التوثيق"
                    className="text-zinc-500 hover:text-red-500 cursor-pointer"
                    onClick={() => {
                      setUploadedDoc(null);
                      setDocsProposal(undefined);
                    }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {showPasteDoc && (
                <textarea
                  dir="ltr"
                  rows={4}
                  placeholder='الصق محتوى Postman Collection JSON أو OpenAPI YAML أو نص التوثيق هنا...'
                  className={inputClass + " font-mono text-xs"}
                  value={pastedDoc}
                  onChange={(event) => {
                    setPastedDoc(event.target.value);
                    if (event.target.value.trim()) setUploadedDoc(null);
                    setDocsProposal(undefined);
                  }}
                />
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" loading={docsBusy}
                disabled={busy || !draft.id || !(draft.docsUrl?.trim() || uploadedDoc || pastedDoc.trim())}
                onClick={() => void inspectDocs()}>
                تحليل التوثيق واكتشاف المسارات (AI)
              </Button>
              {draft.id && <Button type="button" size="sm" variant="outline" disabled={docsBusy}
                onClick={async () => {
                  try {
                    const data = await sourceRequest("/" + encodeURIComponent(draft.id) + "/logs");
                    setDocsLogs(data.logs);
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : "تعذر تحميل سجل التشخيص.");
                  }
                }}>عرض سجل التشخيص</Button>}
            </div>
            {!draft.id && <p className="text-xs text-zinc-500">احفظ إعدادات المصدر أولًا لتجربة المسارات بالمفتاح المحفوظ.</p>}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs">
                رابط قائمة الألعاب
                <input dir="ltr" maxLength={2048} className={inputClass} value={draft.gamesEndpoint || ""}
                  onChange={event => setDraft({ ...draft, gamesEndpoint: event.target.value })} />
              </label>
              <label className="text-xs">
                معامل ربط الباقات باللعبة
                <input dir="ltr" maxLength={64} placeholder="game_id" className={inputClass} value={draft.detailQueryParam || ""}
                  onChange={event => setDraft({ ...draft, detailQueryParam: event.target.value })} />
              </label>
              {(draft.provider !== "custom" || !advancedOpen) && <label className="text-xs sm:col-span-2">
                رابط قائمة الباقات
                <input dir="ltr" maxLength={2048} className={inputClass} value={draft.catalogEndpoint || ""}
                  onChange={event => setDraft({ ...draft, catalogEndpoint: event.target.value })} />
              </label>}
            </div>
            {docsProposal && (
              <section className="space-y-2 rounded-lg border p-2.5 text-xs" aria-label="معاينة المسارات المكتشفة">
                {docsProposal.aiSummary && (
                  <p className="rounded-md bg-orange-500/10 border border-orange-500/20 px-2 py-1.5 text-orange-700 dark:text-orange-300">
                    {docsProposal.aiSummary}
                  </p>
                )}
                {[docsProposal.settings.gamesEndpoint, docsProposal.settings.catalogEndpoint].filter(Boolean).map(endpoint => (
                  <p key={endpoint} dir="ltr" className="break-all text-left">{endpoint}</p>
                ))}
                <p className="text-[11px] text-zinc-500">
                  المصادقة:{" "}
                  {docsProposal.settings.authType === "query"
                    ? `معامل رابط (${docsProposal.settings.queryParam || "api_key"})`
                    : docsProposal.settings.authType === "header"
                      ? `ترويسة (${docsProposal.settings.headerName || "X-API-KEY"})`
                      : docsProposal.settings.authType === "none"
                        ? "عام بدون مفتاح"
                        : "Bearer Token"}
                  {docsProposal.settings.detailQueryParam
                    ? ` · معامل اللعبة: ${docsProposal.settings.detailQueryParam}`
                    : ""}
                  {docsProposal.settings.currency
                    ? ` · العملة: ${docsProposal.settings.currency}`
                    : ""}
                </p>
                {!!docsProposal.alternatives?.length && (
                  <div className="space-y-1 pt-1">
                    <p className="text-[11px] font-medium text-zinc-500">مسارات كتالوج أخرى مكتشفة في التوثيق:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {docsProposal.alternatives.map((alt) => (
                        <button
                          key={alt.catalogEndpoint}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              gamesEndpoint: alt.gamesEndpoint,
                              catalogEndpoint: alt.catalogEndpoint,
                              detailQueryParam: alt.detailQueryParam,
                            }))
                          }
                          className="rounded-md border border-zinc-300 dark:border-zinc-700 px-2 py-1 text-[11px] hover:border-orange-500 cursor-pointer"
                        >
                          {alt.label}: <code dir="ltr">{alt.catalogEndpoint.replace(/^https:\/\/[^/]+/, "")}</code>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {docsProposal.products.map(product => (
                  <div key={product.externalId} className="flex items-center gap-2">
                    {(product.image || product.gameImage) && <img src={product.image || product.gameImage} alt=""
                      referrerPolicy="no-referrer" className="h-8 w-8 rounded object-cover" />}
                    <span>{product.name} · {product.price} {product.currency}</span>
                  </div>
                ))}
                <Button type="button" size="sm" loading={docsBusy} disabled={busy} onClick={() => void adoptDocs()}>
                  اعتماد وحفظ المسارات المكتشفة
                </Button>
              </section>
            )}
            {docsLogs.length > 0 && (
              <section className="space-y-2 rounded-lg border p-2 text-xs" aria-label="سجل التشخيص والتصحيح التلقائي">
                <p className="font-bold">سجل التشخيص والتصحيح التلقائي</p>
                <ul className="max-h-40 space-y-1 overflow-y-auto">
                  {docsLogs.map((entry, index) => (
                    <li key={entry.timestamp + index} className="break-all">
                      <time>{new Date(entry.timestamp).toLocaleString("ar-EG")}</time>{" · "}
                      <code dir="ltr">{entry.endpoint}</code>{entry.status ? " · HTTP " + entry.status : ""}{" · "}{entry.message}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </details>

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
              <p className="text-xs text-zinc-500">
                {draft.pagination.mode !== "none"
                  ? "يوصى بـ 15–30 دقيقة عند تفعيل تقسيم الصفحات لتفادي حدود طلبات المورد، مع احترام Retry-After تلقائيًا."
                  : `الفترة المقترحة لهذا القالب: كل ${Math.round((PROVIDER_PRESETS.find((p) => p.id === draft.provider)?.recommendedIntervalSeconds ?? 300) / 60)} دقيقة، مع متابعة مدة آخر دورة من بطاقة المورد.`}
              </p>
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
            {savedNotice.testedOk && savedNotice.detectedMapping && (
              <div className="rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-emerald-200 dark:border-emerald-900 p-3 space-y-2.5 text-xs text-zinc-700 dark:text-zinc-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="w-3.5 h-3.5" />
                    نتيجة التعرّف التلقائي على حقول JSON
                  </span>
                  {typeof savedNotice.detectedCount === "number" && (
                    <span className="text-[11px] text-zinc-500">
                      تمت قراءة {savedNotice.detectedCount} منتج سليم
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {MAPPING_FIELD_LABELS.filter(
                    (field) =>
                      field.key === "items" ||
                      Boolean(savedNotice.detectedMapping?.[field.key]),
                  ).map((field) => {
                    const value = savedNotice.detectedMapping?.[field.key];
                    return (
                      <span
                        key={field.key}
                        className="inline-flex items-center gap-1 rounded-md bg-zinc-100 dark:bg-zinc-800 px-2 py-1 text-[11px]"
                      >
                        <span className="text-zinc-500">{field.label}:</span>
                        <code className="font-mono font-bold text-orange-600 dark:text-orange-400">
                          {value || "(جذر JSON)"}
                        </code>
                      </span>
                    );
                  })}
                </div>
                {savedNotice.sampleProduct && (
                  <div className="flex items-center gap-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950/60 p-2 border border-zinc-200/70 dark:border-zinc-800">
                    {savedNotice.sampleProduct.image &&
                      /^https:\/\//i.test(savedNotice.sampleProduct.image) && (
                        <img
                          src={savedNotice.sampleProduct.image}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="w-9 h-9 rounded-lg object-cover shrink-0"
                        />
                      )}
                    <div className="min-w-0 flex-1">
                      <p className="font-bold truncate">
                        {savedNotice.sampleProduct.name}
                      </p>
                      {savedNotice.sampleProduct.description && (
                        <p className="text-[11px] text-zinc-500 truncate">
                          {savedNotice.sampleProduct.description}
                        </p>
                      )}
                    </div>
                    <span className="font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                      {savedNotice.sampleProduct.price}{" "}
                      {savedNotice.sampleProduct.currency}
                    </span>
                  </div>
                )}
                {savedNotice.skippedCount && savedNotice.skippedCount > 0 ? (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-md px-2 py-1.5">
                    تنبيه: تم تخطي {savedNotice.skippedCount} منتج ناقص البيانات
                    من المعاينة بسبب بيانات ناقصة. لن تُحفظ المزامنة حتى تصحيح البيانات للحفاظ على آخر لقطة سليمة.
                  </p>
                ) : null}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {savedNotice.testedOk ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onSaved(savedNotice.source, undefined, true)}
                >
                  <Layers className="w-4 h-4" />
                  فتح نافذة تصفح واستيراد المنتجات الآن
                </Button>
              ) : (draft.docsUrl?.trim() || uploadedDoc || pastedDoc.trim()) ? (
                <Button
                  type="button"
                  size="sm"
                  loading={docsBusy}
                  onClick={() => {
                    setDocsOpen(true);
                    void inspectDocs();
                  }}
                >
                  <Sparkles className="w-4 h-4" />
                  اكتشاف وتصحيح المسارات من التوثيق تلقائيًا
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDocsOpen(true);
                    setTimeout(() => {
                      document
                        .querySelector<HTMLElement>('[data-focus-field="docsUrl"]')
                        ?.focus();
                    }, 40);
                  }}
                >
                  <Sparkles className="w-4 h-4" />
                  إضافة رابط التوثيق لاكتشاف المسارات تلقائيًا
                </Button>
              )}
              {savedNotice.testedOk &&
                savedNotice.detectedMapping &&
                draft.provider === "custom" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        autoDetect: false,
                        mapping: {
                          ...prev.mapping,
                          ...savedNotice.detectedMapping,
                        },
                      }));
                      setAdvancedOpen(true);
                    }}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    تعديل ربط الحقول يدويًا
                  </Button>
                )}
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
          <Button type="submit" value="save" variant="outline" disabled={busy}>حفظ الإعدادات</Button>
          {(savedNotice?.source || editingSource) && (
            <Button type="button" variant="outline" disabled={busy} onClick={async () => {
              const saved = savedNotice?.source || editingSource;
              if (!saved) return;
              setBusy(true);
              try { await testConnection(saved); }
              finally { setBusy(false); }
            }}>اختبار الاتصال المحفوظ</Button>
          )}
          <Button type="submit" loading={busy}>
            {editingSource ? "حفظ التعديلات واختبار الاتصال" : "حفظ واختبار الاتصال"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
