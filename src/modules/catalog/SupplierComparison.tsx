import { GameAliases } from "./GameAliases";
import { useEffect, useState } from "react";
import { Button } from "../../components/common/Button";
import { sourceRequest } from "../../services/catalog/sourceApi";

type Offer = {
  sourceId: string;
  externalId: string;
  sourceName: string;
  name: string;
  price: number;
  currency: string;
  usdPrice: number | null;
  fetchedAt: string;
  eligible: boolean;
  canRecheck?: boolean;
  reason: string;
  matchKey: string;
  platform?: string;
  deliveryType?: string;
  duration?: string;
  plan?: string;
};
type Group = {
  id: string;
  name: string;
  needsReview: boolean;
  region?: string;
  variant?: string;
  best: Offer | null;
  offers: Offer[];
};
function MatchEditor({
  offer,
  onSaved,
}: {
  offer: Offer;
  onSaved: () => void;
}) {
  const [key, setKey] = useState(offer.matchKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setKey(offer.matchKey), [offer.matchKey]);
  async function save() {
    setBusy(true);
    setError("");
    try {
      await sourceRequest("/link", {
        method: "POST",
        body: JSON.stringify({
          sourceId: offer.sourceId,
          externalId: offer.externalId,
          matchKey: key,
        }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر الربط.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <label className="block">
        رمز المنتج الموحد
        <input
          className="block border border-zinc-300 dark:border-zinc-700 rounded p-2 bg-transparent w-full mt-1"
          value={key}
          maxLength={150}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <Button size="sm" variant="outline" loading={busy} onClick={save}>
        حفظ الربط
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function QuoteCheck({ offer }: { offer: Offer }) {
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  if (!offer.canRecheck) return null;
  async function verify() {
    setLoading(true);
    setStatus("");
    try {
      const result = await sourceRequest(
        "/" + encodeURIComponent(offer.sourceId) + "/quote?" + new URLSearchParams({ offer: offer.externalId }),
        { method: "POST" },
      );
      setStatus(result.state === "unavailable" ? "الباقة غير متاحة لدى المورد."
        : result.state === "changed" ? `السعر تغيّر إلى ${result.price} ${result.currency}. راجع التكلفة قبل الشراء.`
        : `السعر مؤكد لدى المورد · ${result.price} ${result.currency}`);
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : "تعذر فحص السعر.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="mt-2 space-y-1">
      <Button type="button" size="sm" variant="outline" loading={loading} onClick={() => void verify()}>فحص السعر قبل الشراء</Button>
      {status && <p role="status" className="text-xs">{status}</p>}
    </div>
  );
}
export function SupplierComparison({ version }: { version: number }) {
  const [statuses, setStatuses] = useState<
    {
      source_id: string;
      sourceName: string;
      syncEnabled?: boolean;
      error: string | null;
      succeeded_at: number | null;
      retry_at?: number | null;
    }[]
  >([]);
  const [erpStatus, setErpStatus] = useState<{
    configured?: boolean;
    lastError?: string;
    lastSuccess?: string;
    rateUSD_EGP?: number | null;
  } | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await sourceRequest(
          "/catalog?" +
            new URLSearchParams({ offset: String(offset), search: query }),
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setGroups(data.groups);
          setTotal(data.total);
          setStatuses(data.statuses || []);
          setErpStatus(data.erp);
          setError("");
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "تعذر تحميل المقارنة.",
          );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, 15000);
        }
      }
    }
    setLoading(true);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [version, offset, query, refresh]);
  return (
    <section className="border-t border-zinc-200 dark:border-zinc-700 pt-5 space-y-4">
      <h3 className="font-bold text-sm">مقارنة عروض المنصات</h3>
      <p className="text-zinc-500">
        المقارنة تعتمد على اللعبة والباقة والمنطقة ونوع الخدمة. لربط عرضين
        يدويًا اكتب نفس الرمز الموحد لهما بعد مراجعة تفاصيلهما.
      </p>
      <GameAliases onChanged={() => setRefresh(value => value + 1)} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setQuery(search);
          setRefresh((value) => value + 1);
        }}
        className="flex flex-wrap gap-2"
      >
        <input
          aria-label="بحث في المنتجات الموحدة"
          className="flex-1 border rounded p-2 bg-transparent min-w-[180px]"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button type="submit" loading={loading}>
          بحث وتحديث
        </Button>
      </form>
      {!!statuses.length && (
        <ul className="space-y-1 text-zinc-500" aria-label="حالة المنصات">
          {statuses.map((status) => (
            <li key={status.source_id} className="space-y-0.5">
              <span>
                <strong>{status.sourceName}</strong> ·{" "}
                {status.syncEnabled === false ? "المزامنة متوقفة" : "مفعّل"}
                {status.succeeded_at
                  ? ` · آخر تحديث ناجح ${new Date(status.succeeded_at).toLocaleString("ar-EG")}`
                  : status.syncEnabled === false
                    ? ""
                    : " · بانتظار التحديث"}
              </span>
              {status.error && (
                <p role="alert" className="text-red-600 dark:text-red-400">
                  {status.error}
                  {status.retry_at
                    ? ` (إعادة المحاولة بعد ${new Date(status.retry_at).toLocaleTimeString("ar-EG")})`
                    : ""}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {erpStatus?.configured === false && (
        <p role="alert" className="text-amber-700 dark:text-amber-400">
          مفتاح اتصال الخادم بقاعدة البيانات غير مجهز — لن تُحفظ تغييرات كتالوج
          البيع تلقائيًا.
        </p>
      )}
      {erpStatus?.lastError && (
        <p role="alert" className="text-red-600 dark:text-red-400">
          خطأ تحديث كتالوج البيع: {erpStatus.lastError}
        </p>
      )}
      {erpStatus?.lastSuccess && (
        <p className="text-zinc-500">
          آخر حفظ بكتالوج البيع{" "}
          {new Date(erpStatus.lastSuccess).toLocaleString("ar-EG")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      {!loading && !total && (
        <p role="status">ستظهر العروض هنا بعد إضافة منصة وتفعيل تحديثها.</p>
      )}
      {groups.map((group) => (
        <article
          key={group.id}
          className="border border-zinc-200 dark:border-zinc-700 rounded-xl p-4 space-y-3"
        >
          <h4 className="font-bold">
            {group.name} {group.variant && `· ${group.variant}`}{" "}
            {group.region && `· ${group.region}`}
          </h4>
          <p>
            {group.best
              ? `المورد المختار: ${group.best.sourceName} · ${group.best.price} ${group.best.currency}${
                  group.best.currency !== "USD" && group.best.usdPrice !== null
                    ? ` ($${group.best.usdPrice.toFixed(4)})`
                    : ""
                } · آخر تحديث ${new Date(group.best.fetchedAt).toLocaleString("ar-EG")}`
              : "لا يوجد عرض حديث ومتاح حاليًا"}
          </p>
          {group.needsReview && (
            <p className="text-amber-700 dark:text-amber-400">
              بيانات المطابقة غير مكتملة. يمكن ربط هذا العرض يدويًا.
            </p>
          )}
          <div className="overflow-x-auto w-full">
            <table className="w-full min-w-[540px] text-right">
              <thead>
                <tr>
                  <th scope="col">المنصة والعرض</th>
                  <th scope="col">التكلفة والتحديث</th>
                  <th scope="col">مطابقة يدوية</th>
                </tr>
              </thead>
              <tbody>
                {group.offers.map((offer) => (
                  <tr
                    className="border-t border-zinc-200 dark:border-zinc-700"
                    key={offer.sourceId + ":" + offer.externalId}
                  >
                    <td className="p-2 align-top">
                      {offer.sourceName}
                      <p>{offer.name}</p>
                      <p className="text-xs text-zinc-500">
                        {[offer.platform, offer.deliveryType, offer.duration, offer.plan].filter(Boolean).join(" · ")}
                      </p>
                      <p className="font-mono">{offer.externalId}</p>
                      {group.best?.sourceId === offer.sourceId &&
                        group.best?.externalId === offer.externalId && (
                          <strong className="text-green-700 dark:text-green-400">
                            العرض المختار
                          </strong>
                        )}
                    </td>
                    <td className="p-2 align-top">
                      {offer.price} {offer.currency}
                      {offer.currency !== "USD" && offer.usdPrice !== null && (
                        <p className="text-zinc-500">
                          ≈ ${offer.usdPrice.toFixed(4)}
                        </p>
                      )}
                      <p>
                        آخر تحديث{" "}
                        {new Date(offer.fetchedAt).toLocaleString("ar-EG")}
                      </p>
                      <QuoteCheck offer={offer} />
                      {!offer.eligible && (
                        <p className="text-amber-700 dark:text-amber-400">
                          {offer.reason}
                        </p>
                      )}
                    </td>
                    <td className="p-2 min-w-44">
                      <MatchEditor
                        offer={offer}
                        onSaved={() => setRefresh((value) => value + 1)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
      ))}
      {!!total && (
        <nav
          aria-label="صفحات مقارنة العروض"
          className="flex flex-wrap gap-3 items-center"
        >
          <Button
            size="sm"
            variant="outline"
            disabled={!offset || loading}
            onClick={() => setOffset((value) => Math.max(0, value - 50))}
          >
            السابق
          </Button>
          <span>
            {offset + 1}–{Math.min(offset + 50, total)} من {total}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={offset + 50 >= total || loading}
            onClick={() => setOffset((value) => value + 50)}
          >
            التالي
          </Button>
        </nav>
      )}
    </section>
  );
}
