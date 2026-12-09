import { useEffect, useState } from "react";
import { sourceRequest } from "../../services/catalog/sourceApi";
import { SupplierComparison } from "./SupplierComparison";
import { Button } from "../../components/common/Button";

const emptySource = () => ({
  id: "",
  name: "مصدر المنتجات",
  endpoint: "",
  authType: "bearer",
  headerName: "X-API-Key",
  apiKey: "",
  currency: "USD",
  autoDetect: true,
  syncEnabled: false,
  intervalSeconds: 300,
  selectedIds: null as string[] | null,
  pagination: {
    mode: "none",
    parameter: "page",
    sizeParameter: "limit",
    pageSize: 100,
    start: 1,
    maxPages: 5000,
    delayMs: 1500,
  },
  mapping: {
    items: "items",
    id: "id",
    name: "name",
    price: "price",
    description: "",
    image: "",
    stock: "",
    game: "",
    variant: "",
    region: "",
    serviceType: "",
    available: "",
  },
});
type SourceDraft = ReturnType<typeof emptySource>;
type SavedSource = Omit<SourceDraft, "apiKey"> & {
  hasKey: boolean;
  updatedAt: string;
};
type SourceStatus = {
  source_id: string;
  sourceName: string;
  syncEnabled: boolean;
  attempted_at: number | null;
  succeeded_at: number | null;
  error: string | null;
  retry_at: number | null;
};

export function ProductSourcesTab() {
  const [sources, setSources] = useState<SavedSource[]>([]);
  const [statuses, setStatuses] = useState<SourceStatus[]>([]);
  const [selectedText, setSelectedText] = useState("");
  const [draft, setDraft] = useState<SourceDraft>(emptySource);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    count: number;
    products: {
      externalId: string;
      name: string;
      price: number;
      currency: string;
      description?: string;
      image?: string;
    }[];
    mapping: SourceDraft["mapping"];
    sampled?: boolean;
    adapter?: string;
  } | null>(null);
  const inputClass =
    "block w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2 mt-2";

  useEffect(() => {
    let active = true;
    sourceRequest("")
      .then((data) => {
        if (active) {
          setSources(data.sources || []);
          setStatuses(data.statuses || []);
        }
      })
      .catch((cause) => {
        if (active) setError(cause.message);
      });
    return () => {
      active = false;
    };
  }, []);

  function edit(source: SavedSource) {
    setDraft({
      ...emptySource(),
      ...source,
      pagination: { ...emptySource().pagination, ...source.pagination },
      apiKey: "",
    });
    setSelectedText(source.selectedIds?.join("\n") || "");
    setError("");
    setMessage("");
    setPreview(null);
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    setPreview(null);
    try {
      const data = await sourceRequest("", {
        method: "POST",
        body: JSON.stringify({
          ...draft,
          name:
            draft.name === emptySource().name
              ? new URL(draft.endpoint).hostname
              : draft.name,
          id: draft.id || undefined,
        }),
      });
      setSources((current) => [
        data.source,
        ...current.filter((source) => source.id !== data.source.id),
      ]);
      if (data.statuses) setStatuses(data.statuses);
      edit(data.source);
      setMessage(
        data.source.syncEnabled
          ? "تم الحفظ وتفعيل التحديث الخلفي."
          : "تم الحفظ وإيقاف تحديث هذا المصدر.",
      );
      setCatalogVersion((value) => value + 1);
      try {
        const sample = await sourceRequest(
          `/${encodeURIComponent(data.source.id)}/preview`,
          { method: "POST" },
        );
        setPreview(sample);
        setMessage(
          data.source.syncEnabled
            ? "الاتصال ناجح. التحديث التلقائي مفعّل على السيرفر."
            : "الاتصال ناجح. هذه معاينة فقط؛ فعّل التحديث التلقائي عندما تريد إضافة المنتجات.",
        );
      } catch (cause) {
        setError(
          `تم حفظ المصدر، لكن اختبار الاتصال لم ينجح: ${cause instanceof Error ? cause.message : "تعذر الاتصال."}`,
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر حفظ المصدر.");
    } finally {
      setBusy(false);
    }
  }
  async function testSavedSource() {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      setPreview(
        await sourceRequest(`/${encodeURIComponent(draft.id)}/preview`, {
          method: "POST",
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذرت معاينة المصدر.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshSource() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await sourceRequest(
        `/${encodeURIComponent(draft.id)}/sync`,
        { method: "POST" },
      );
      setMessage(
        result.applied
          ? `تم تحديث ${result.count} منتج.`
          : "تغيرت إعدادات المصدر أثناء السحب. ستتم إعادة التحديث.",
      );
      const data = await sourceRequest("");
      setSources(data.sources || []);
      setStatuses(data.statuses || []);
      setCatalogVersion((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر التحديث.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between gap-3 items-center">
        <div>
          <h3 className="font-bold text-sm">مصادر المنتجات</h3>
          <p className="text-zinc-500 mt-1">
            أضف المنصات وفعّل تحديثها، وقارن العروض المطابقة لاختيار أقل تكلفة
            متاحة.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setDraft(emptySource());
            setSelectedText("");
            setPreview(null);
            setError("");
            setMessage("");
          }}
        >
          مصدر جديد
        </Button>
      </div>
      {sources.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="المصادر المحفوظة">
          {sources.map((source) => {
            const status = statuses.find(
              (item) => item.source_id === source.id,
            );
            const stateLabel = !source.syncEnabled
              ? "متوقف"
              : status?.error
                ? "خطأ"
                : "مفعّل";
            return (
              <Button
                key={source.id}
                disabled={busy}
                variant={draft.id === source.id ? "primary" : "outline"}
                size="sm"
                onClick={() => edit(source)}
              >
                {source.name} ({stateLabel})
              </Button>
            );
          })}
        </div>
      )}
      <form onSubmit={save} className="space-y-5">
        <fieldset
          disabled={busy}
          className="grid grid-cols-1 sm:grid-cols-2 gap-4"
        >
          <label>
            رابط المنصة أو المنتجات
            <input
              className={inputClass}
              type="url"
              dir="ltr"
              required
              placeholder="https://bulkepin.com/api/public/v1"
              value={draft.endpoint}
              onChange={(event) =>
                setDraft({ ...draft, endpoint: event.target.value })
              }
            />
          </label>
          {draft.authType !== "none" && (
            <label>
              مفتاح API
              <input
                className={inputClass}
                type="password"
                dir="ltr"
                autoComplete="new-password"
                value={draft.apiKey}
                placeholder={
                  draft.id
                    ? "المفتاح محفوظ — اتركه فارغًا للاحتفاظ به أو أدخل مفتاحًا جديدًا لتغييره"
                    : ""
                }
                onChange={(event) =>
                  setDraft({ ...draft, apiKey: event.target.value })
                }
              />
              <span className="block mt-1 text-zinc-500">
                تغيير رابط المصدر يحتاج إدخال المفتاح مجددًا.
              </span>
            </label>
          )}
        </fieldset>
        <p className="text-zinc-500 text-sm">
          أضف الرابط والمفتاح، ثم احفظ لاختبار الاتصال وعرض عينة. رابط Bulkepin
          الأساسي مدعوم تلقائيًا.
        </p>
        <details className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-3">
          <summary className="cursor-pointer font-bold">
            المنتجات والتحديث التلقائي — {draft.syncEnabled ? "مفعّل" : "متوقف"}
          </summary>
          <fieldset
            disabled={busy}
            className="space-y-3 border-t border-zinc-200 dark:border-zinc-700 pt-4"
          >
            <legend className="font-bold">التحديث والاستيراد</legend>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.syncEnabled}
                onChange={(event) =>
                  setDraft({ ...draft, syncEnabled: event.target.checked })
                }
              />
              تفعيل التحديث الخلفي وإضافة المنتجات للكتالوج
            </label>
            <label>
              فترة التحديث بالدقائق
              <input
                className={inputClass}
                type="number"
                min={1}
                max={1440}
                step={1}
                required
                value={draft.intervalSeconds / 60}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    intervalSeconds: Math.round(
                      Number(event.target.value) * 60,
                    ),
                  })
                }
              />
            </label>
            <label>
              المنتجات المطلوبة
              <select
                className={inputClass}
                value={draft.selectedIds === null ? "all" : "selected"}
                onChange={(event) => {
                  if (event.target.value === "all") {
                    setDraft({ ...draft, selectedIds: null });
                  } else {
                    setDraft({
                      ...draft,
                      selectedIds: selectedText
                        .split(/[\n,]/)
                        .map((value) => value.trim())
                        .filter(Boolean),
                    });
                  }
                }}
              >
                <option value="all">كل منتجات المصدر</option>
                <option value="selected">منتجات محددة</option>
              </select>
            </label>
            {draft.selectedIds !== null && (
              <label>
                أرقام المنتجات، رقم في كل سطر
                <textarea
                  className={inputClass}
                  dir="ltr"
                  rows={4}
                  value={selectedText}
                  onChange={(event) => {
                    setSelectedText(event.target.value);
                    setDraft({
                      ...draft,
                      selectedIds: event.target.value
                        .split(/[\n,]/)
                        .map((value) => value.trim())
                        .filter(Boolean),
                    });
                  }}
                />
              </label>
            )}
          </fieldset>
        </details>
        <details className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-3">
          <summary className="cursor-pointer font-bold">
            إعدادات متقدمة (اختياري)
          </summary>
          <fieldset
            disabled={busy}
            className="grid grid-cols-1 sm:grid-cols-2 gap-4"
          >
            <label>
              اسم المصدر
              <input
                className={inputClass}
                required
                maxLength={100}
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            <label>
              طريقة تسجيل الدخول
              <select
                className={inputClass}
                value={draft.authType}
                onChange={(event) =>
                  setDraft({ ...draft, authType: event.target.value })
                }
              >
                <option value="bearer">Bearer token</option>
                <option value="header">API key في ترويسة</option>
                <option value="none">مصدر عام</option>
              </select>
            </label>
            {draft.authType === "header" && (
              <label>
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
            <label>
              عملة السعر
              <input
                className={inputClass}
                dir="ltr"
                required
                maxLength={3}
                value={draft.currency}
                onChange={(event) =>
                  setDraft({ ...draft, currency: event.target.value })
                }
              />
            </label>
          </fieldset>
          <details className="border border-zinc-200 dark:border-zinc-700 rounded-lg p-3">
            <summary className="font-bold cursor-pointer">
              إعدادات الصفحات للمصادر التي تقسّم الكتالوج
            </summary>
            <fieldset
              disabled={busy}
              className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3"
            >
              <label>
                طريقة الصفحات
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
                          event.target.value === "offset" ? "offset" : "page",
                        start: event.target.value === "offset" ? 0 : 1,
                      },
                    })
                  }
                >
                  <option value="none">الرد يحتوي على الكتالوج كاملًا</option>
                  <option value="page">رقم صفحة</option>
                  <option value="offset">إزاحة المنتجات</option>
                </select>
              </label>
              {draft.pagination.mode !== "none" && (
                <>
                  <label>
                    اسم معامل الصفحة
                    <input
                      className={inputClass}
                      required
                      value={draft.pagination.parameter}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          pagination: {
                            ...draft.pagination,
                            parameter: event.target.value,
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    اسم معامل حجم الصفحة
                    <input
                      className={inputClass}
                      required
                      value={draft.pagination.sizeParameter}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          pagination: {
                            ...draft.pagination,
                            sizeParameter: event.target.value,
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    عدد المنتجات بالصفحة
                    <input
                      className={inputClass}
                      required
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
                  <label>
                    بداية الصفحات أو الإزاحة
                    <input
                      className={inputClass}
                      required
                      type="number"
                      min={0}
                      value={draft.pagination.start}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          pagination: {
                            ...draft.pagination,
                            start: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    أقصى عدد صفحات للدورة
                    <input
                      className={inputClass}
                      required
                      type="number"
                      min={1}
                      max={5000}
                      value={draft.pagination.maxPages}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          pagination: {
                            ...draft.pagination,
                            maxPages: Number(event.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    الفاصل بين طلبات الصفحات بالثواني
                    <input
                      className={inputClass}
                      required
                      type="number"
                      min={0}
                      max={60}
                      step={0.1}
                      value={draft.pagination.delayMs / 1000}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          pagination: {
                            ...draft.pagination,
                            delayMs: Math.round(
                              Number(event.target.value) * 1000,
                            ),
                          },
                        })
                      }
                    />
                  </label>
                </>
              )}
            </fieldset>
          </details>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.autoDetect}
              onChange={(event) =>
                setDraft({ ...draft, autoDetect: event.target.checked })
              }
            />
            تعرّف تلقائي على حقول المنتجات
          </label>
          {!draft.autoDetect && (
            <fieldset
              disabled={busy}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
            >
              <legend className="font-bold mb-2">ربط حقول الرد</legend>
              <p className="sm:col-span-2 lg:col-span-3 text-zinc-500">
                استخدم مسارات مثل data.products وprice.amount. لو الرد مصفوفة
                مباشرة، اترك مسار القائمة فارغًا.
              </p>
              {Object.entries({
                items: "مسار قائمة المنتجات",
                id: "رقم المنتج",
                name: "اسم المنتج",
                price: "سعر المورد",
                description: "الوصف — اختياري",
                image: "الصورة — اختياري",
                stock: "المخزون — اختياري",
                game: "اللعبة",
                variant: "الباقة أو الفئة",
                region: "المنطقة",
                serviceType: "نوع الخدمة",
                available: "التوفر (true / false)",
              }).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    className={inputClass}
                    dir="ltr"
                    required={["id", "name", "price"].includes(key)}
                    value={
                      draft.mapping[key as keyof SourceDraft["mapping"]] ?? ""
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
            </fieldset>
          )}
        </details>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" loading={busy}>
            حفظ واختبار الاتصال
          </Button>
          {draft.id && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={testSavedSource}
            >
              معاينة بيانات المصدر
            </Button>
          )}
          {draft.id && draft.syncEnabled && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={refreshSource}
            >
              تحديث المصدر الآن
            </Button>
          )}
        </div>
      </form>
      {error && (
        <div role="alert" className="text-red-600 dark:text-red-400 space-y-1">
          <p>{error}</p>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {preview && (
        <div className="overflow-x-auto">
          <p role="status" className="mb-3">
            {preview.sampled
              ? "معاينة محدودة من المصدر — لم يُستورد الكتالوج."
              : `رد الصفحة يحتوي على ${preview.count} منتج. عرض أول خمسة.`}
          </p>
          <table className="w-full text-right">
            <thead>
              <tr>
                <th scope="col">الصورة</th>
                <th scope="col">رقم المنتج</th>
                <th scope="col">الاسم والوصف</th>
                <th scope="col">سعر المورد</th>
              </tr>
            </thead>
            <tbody>
              {preview.products.map((product, index) => (
                <tr key={`${product.externalId}-${index}`}>
                  <td className="py-2">
                    {product.image && /^https:\/\//i.test(product.image) && (
                      <img
                        src={product.image}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 object-cover rounded"
                      />
                    )}
                  </td>
                  <td>{product.externalId}</td>
                  <td>
                    {product.name}
                    {product.description && (
                      <p className="text-zinc-500">{product.description}</p>
                    )}
                  </td>
                  <td>
                    {product.price} {product.currency}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SupplierComparison version={catalogVersion} />
    </div>
  );
}
