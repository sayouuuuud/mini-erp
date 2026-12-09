import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  FolderPlus,
  FolderTree,
  Package,
  RefreshCw,
  Search,
} from "lucide-react";
import { Modal } from "../../components/common/Modal";
import { Button } from "../../components/common/Button";
import { sourceRequest } from "../../services/catalog/sourceApi";
import {
  BULKEPIN_SECTION_NAMES,
  type ErpTreeGame,
  type PreviewProduct,
  type PreviewResponse,
  type SavedSource,
  type SourceStatus,
} from "./sourceTypes";

interface SourceImportModalProps {
  isOpen: boolean;
  source: SavedSource | null;
  rateUSD_EGP?: number | null;
  onClose: () => void;
  onImported: (result: {
    source: SavedSource;
    statuses?: SourceStatus[];
    importedCount: number;
  }) => void;
}

export function SourceImportModal({
  isOpen,
  source,
  rateUSD_EGP,
  onClose,
  onImported,
}: SourceImportModalProps) {
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, PreviewProduct>>(
    () => new Map(),
  );

  // Target ERP tree placement state
  const [erpGames, setErpGames] = useState<ErpTreeGame[]>([]);
  const [placementMode, setPlacementMode] = useState<
    "existing" | "new" | "default"
  >("existing");
  const [targetGameId, setTargetGameId] = useState("");
  const [targetSectionId, setTargetSectionId] = useState("");
  const [newSectionInExisting, setNewSectionInExisting] = useState("");
  const [customGameName, setCustomGameName] = useState("");
  const [customSectionName, setCustomSectionName] = useState("باقات الموردين");
  const [enableSync, setEnableSync] = useState(true);

  const browse = preview?.browse;
  const activeCategoryName = useMemo(() => {
    if (!browse) return "";
    return (
      browse.categories.find((c) => c.id === browse.category)?.name || ""
    );
  }, [browse]);

  async function loadPreview(filters: Record<string, string | number> = {}) {
    if (!source) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams(
        Object.entries(filters)
          .filter(([, value]) => value !== "" && value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      );
      const data: PreviewResponse = await sourceRequest(
        `/${encodeURIComponent(source.id)}/preview${params.size ? "?" + params : ""}`,
        { method: "POST" },
      );
      setPreview(data);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذر تحميل منتجات المنصة.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!isOpen || !source) return;
    setPreview(null);
    setSelectedMap(new Map());
    setSearchInput("");
    setError("");
    setSuccess("");
    setEnableSync(true);
    void loadPreview();
    sourceRequest("/tree")
      .then((data) => {
        const games: ErpTreeGame[] = Array.isArray(data?.games)
          ? data.games
          : [];
        setErpGames(games);
        if (games.length > 0) {
          setPlacementMode("existing");
          setTargetGameId(games[0].id);
          setTargetSectionId(games[0].sections[0]?.id || "");
        } else {
          setPlacementMode("new");
        }
      })
      .catch(() => {
        setErpGames([]);
        setPlacementMode("new");
      });
  }, [isOpen, source?.id]);

  // Auto-suggest custom game name from the currently open category or first selected item
  useEffect(() => {
    if (placementMode === "new" && !customGameName) {
      const firstSelected = [...selectedMap.values()][0];
      const suggested =
        activeCategoryName || firstSelected?.game || source?.name || "";
      if (suggested) setCustomGameName(suggested);
    }
  }, [placementMode, activeCategoryName, selectedMap, source?.name]);

  const currentGame = erpGames.find((g) => g.id === targetGameId);

  function toggleOffer(offer: PreviewProduct) {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(offer.externalId)) next.delete(offer.externalId);
      else next.set(offer.externalId, offer);
      return next;
    });
  }

  function selectAllVisible() {
    if (!preview?.products.length) return;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const product of preview.products)
        next.set(product.externalId, product);
      return next;
    });
  }

  function unselectVisible() {
    if (!preview?.products.length) return;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const product of preview.products) next.delete(product.externalId);
      return next;
    });
  }

  async function handleImport() {
    if (!source || selectedMap.size === 0) return;
    setImporting(true);
    setError("");
    setSuccess("");
    try {
      const selectedOffers = [...selectedMap.values()];
      let placement: Record<string, string>;
      if (placementMode === "existing") {
        if (!targetGameId) {
          setError("اختر اللعبة من شجرتك الحالية أولًا.");
          setImporting(false);
          return;
        }
        const chosenSection = currentGame?.sections.find(
          (s) => s.id === targetSectionId,
        );
        if (!targetSectionId && !newSectionInExisting.trim()) {
          setError("اختر قسمًا أو اكتب اسم قسم جديد داخل اللعبة.");
          setImporting(false);
          return;
        }
        placement = {
          mode: "existing",
          gameId: targetGameId,
          gameName: currentGame?.name || "",
          sectionId: newSectionInExisting.trim() ? "" : targetSectionId,
          sectionName: chosenSection?.name || "",
          newSectionName: newSectionInExisting.trim(),
        };
      } else if (placementMode === "new") {
        if (!customGameName.trim()) {
          setError("اكتب اسم اللعبة / الشجرة المخصصة أولًا.");
          setImporting(false);
          return;
        }
        placement = {
          mode: "new",
          gameName: customGameName.trim(),
          sectionName: customSectionName.trim() || "باقات الموردين",
        };
      } else {
        placement = { mode: "default" };
      }

      const result = await sourceRequest(
        `/${encodeURIComponent(source.id)}/import`,
        {
          method: "POST",
          body: JSON.stringify({
            offers: selectedOffers,
            placement,
            enableSync,
          }),
        },
      );

      const destLabel =
        placementMode === "existing"
          ? `${currentGame?.name || ""} ← ${newSectionInExisting.trim() || currentGame?.sections.find((s) => s.id === targetSectionId)?.name || ""}`
          : placementMode === "new"
            ? `${customGameName.trim()} ← ${customSectionName.trim() || "باقات الموردين"}`
            : "منتجات المنصات ← منتجات الموردين";

      setSuccess(
        `تم استيراد ${result.importedCount} باقة بنجاح إلى (${destLabel})${
          enableSync ? " وتم تفعيل تحديث الأسعار التلقائي." : "."
        }`,
      );
      setSelectedMap(new Map());
      onImported({
        source: result.source,
        statuses: result.statuses,
        importedCount: result.importedCount,
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذر استيراد الباقات المختارة.",
      );
    } finally {
      setImporting(false);
    }
  }

  const visibleProducts = preview?.products || [];
  const allVisibleSelected =
    visibleProducts.length > 0 &&
    visibleProducts.every((p) => selectedMap.has(p.externalId));

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`تصفح واستيراد منتجات: ${source?.name || ""}`}
      subtitle="1. تصفح الألعاب والباقات وحدد ما تريد بعلامة الصح  •  2. اختر مكان الحفظ في شجرة منتجاتك ثم اضغط استيراد."
      maxWidth="5xl"
    >
      <div className="space-y-4">
        {/* Top Controls: Bulkepin Kinds + Search */}
        <div className="space-y-3 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3">
          {browse && browse.kinds.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="أقسام المنصة">
              {browse.kinds.map((kind) => {
                const active = browse.kind === kind;
                return (
                  <button
                    key={kind}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    disabled={loading}
                    onClick={() => {
                      setSearchInput("");
                      void loadPreview({ kind, offset: 0 });
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      active
                        ? "bg-orange-500 text-white shadow-xs"
                        : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:border-orange-400"
                    }`}
                  >
                    {BULKEPIN_SECTION_NAMES[kind] || kind}
                  </button>
                );
              })}
            </div>
          )}

          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void loadPreview(
                browse
                  ? { kind: browse.kind, search: searchInput.trim(), offset: 0 }
                  : { search: searchInput.trim() },
              );
            }}
          >
            <div className="relative flex-1 min-w-52">
              <Search className="w-4 h-4 text-zinc-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="بحث في منتجات المنصة"
                placeholder="ابحث باسم اللعبة أو البطاقة (مثل PUBG، Free Fire، Google Play)..."
                className="w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 pr-9 pl-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/40"
                value={searchInput}
                maxLength={100}
                onChange={(event) => setSearchInput(event.target.value)}
              />
            </div>
            <Button type="submit" size="sm" loading={loading}>
              بحث
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => {
                setSearchInput("");
                void loadPreview(browse ? { kind: browse.kind, offset: 0 } : {});
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              تحديث
            </Button>
          </form>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {success && (
          <div
            role="status"
            className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2 font-medium"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {success}
          </div>
        )}

        {loading && !preview && (
          <div className="py-12 text-center text-sm text-zinc-500">
            جارٍ جلب قائمة المنتجات من المنصة…
          </div>
        )}

        {/* Main Browser Content */}
        {preview && (
          <div
            className={
              browse
                ? "grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-4"
                : "space-y-3"
            }
          >
            {/* Bulkepin Games / Categories Pane */}
            {browse && (
              <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden flex flex-col max-h-[380px]">
                <div className="px-3 py-2 bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-xs">
                  <span className="font-bold">
                    الألعاب ({browse.total?.toLocaleString("ar-EG") ?? browse.categories.length})
                  </span>
                  {browse.categories.length > 0 && (
                    <span className="text-zinc-500">
                      {browse.offset + 1}–{browse.offset + browse.categories.length}
                    </span>
                  )}
                </div>
                <div className="overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800 flex-1">
                  {browse.categories.length === 0 && (
                    <p className="p-4 text-xs text-zinc-500 text-center">
                      لا توجد نتائج مطابقة للبحث.
                    </p>
                  )}
                  {browse.categories.map((cat) => {
                    const active = browse.category === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        disabled={loading}
                        onClick={() =>
                          void loadPreview({
                            kind: browse.kind,
                            search: browse.search,
                            offset: browse.offset,
                            category: cat.id,
                          })
                        }
                        className={`w-full text-right px-3 py-2.5 flex items-center gap-2.5 text-xs transition-colors cursor-pointer ${
                          active
                            ? "bg-orange-500/10 text-orange-600 dark:text-orange-400 font-bold"
                            : "hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                        }`}
                      >
                        {cat.image ? (
                          <img
                            src={cat.image}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-lg object-cover shrink-0"
                          />
                        ) : (
                          <Package className="w-4 h-4 text-zinc-400 shrink-0" />
                        )}
                        <span className="truncate">{cat.name}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="p-2 bg-zinc-50 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loading || browse.offset === 0}
                    onClick={() =>
                      void loadPreview({
                        kind: browse.kind,
                        search: browse.search,
                        offset: Math.max(0, browse.offset - 10),
                      })
                    }
                  >
                    السابق
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loading || browse.nextOffset === null}
                    onClick={() =>
                      browse.nextOffset !== null &&
                      void loadPreview({
                        kind: browse.kind,
                        search: browse.search,
                        offset: browse.nextOffset,
                      })
                    }
                  >
                    التالي
                  </Button>
                </div>
              </div>
            )}

            {/* Offers / Packages Table */}
            <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden flex flex-col max-h-[380px]">
              <div className="px-3.5 py-2.5 bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold flex items-center gap-2">
                  <span>
                    {activeCategoryName
                      ? `باقات: ${activeCategoryName}`
                      : `المنتجات المتاحة (${preview.total ?? visibleProducts.length})`}
                  </span>
                  {browse && browse.offerTotal > 0 && (
                    <span className="text-zinc-500 font-normal">
                      ({browse.offerOffset + 1}–
                      {Math.min(
                        browse.offerOffset + visibleProducts.length,
                        browse.offerTotal,
                      )}{" "}
                      من {browse.offerTotal})
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!visibleProducts.length}
                    onClick={allVisibleSelected ? unselectVisible : selectAllVisible}
                    className="text-xs font-bold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer disabled:opacity-40"
                  >
                    {allVisibleSelected ? "إلغاء تحديد الظاهر" : "تحديد كل الظاهر"}
                  </button>
                </div>
              </div>

              <div className="overflow-y-auto flex-1">
                {visibleProducts.length === 0 ? (
                  <p className="p-6 text-center text-sm text-zinc-500">
                    لا توجد باقات متاحة للعرض حاليًا.
                  </p>
                ) : (
                  <table className="w-full text-right text-xs">
                    <thead className="bg-zinc-50/60 dark:bg-zinc-900/40 text-zinc-500 sticky top-0">
                      <tr>
                        <th className="p-2.5 w-10 text-center">اختيار</th>
                        <th className="p-2.5">الباقة / المنتج</th>
                        <th className="p-2.5">سعر المورد</th>
                        <th className="p-2.5">الحالة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {visibleProducts.map((product) => {
                        const checked = selectedMap.has(product.externalId);
                        const estEgp =
                          product.currency === "USD" &&
                          rateUSD_EGP &&
                          rateUSD_EGP > 0
                            ? Math.round(product.price * rateUSD_EGP * 100) /
                              100
                            : null;
                        return (
                          <tr
                            key={product.externalId}
                            onClick={() => toggleOffer(product)}
                            className={`cursor-pointer transition-colors ${
                              checked
                                ? "bg-orange-500/10"
                                : "hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                            }`}
                          >
                            <td className="p-2.5 text-center">
                              <input
                                type="checkbox"
                                aria-label={`اختيار ${product.name}`}
                                checked={checked}
                                onChange={() => toggleOffer(product)}
                                onClick={(e) => e.stopPropagation()}
                                className="w-4 h-4 accent-orange-500 cursor-pointer"
                              />
                            </td>
                            <td className="p-2.5">
                              <div className="flex items-center gap-2.5">
                                {product.image &&
                                  /^https:\/\//i.test(product.image) && (
                                    <img
                                      src={product.image}
                                      alt=""
                                      referrerPolicy="no-referrer"
                                      className="w-9 h-9 rounded-lg object-cover shrink-0"
                                    />
                                  )}
                                <div className="min-w-0">
                                  <p className="font-bold text-zinc-900 dark:text-zinc-100">
                                    {product.name}
                                  </p>
                                  {product.region && (
                                    <span className="text-[11px] text-zinc-500">
                                      المنطقة: {product.region}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="p-2.5 whitespace-nowrap">
                              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                                {product.price} {product.currency}
                              </span>
                              {estEgp !== null && (
                                <p className="text-[11px] text-zinc-500">
                                  ≈ {estEgp.toLocaleString("ar-EG")} ج.م
                                </p>
                              )}
                            </td>
                            <td className="p-2.5 whitespace-nowrap">
                              {product.available === false ||
                              product.stock === 0 ? (
                                <span className="px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300">
                                  غير متاح
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                                  متاح
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Offers Pagination */}
              {((browse && browse.offerTotal > 20) ||
                (!browse && preview.page && (preview.page.previous !== null || preview.page.next !== null))) && (
                <div className="p-2 bg-zinc-50 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                  {browse ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loading || browse.offerOffset === 0}
                        onClick={() =>
                          void loadPreview({
                            kind: browse.kind,
                            search: browse.search,
                            offset: browse.offset,
                            category: browse.category,
                            offerOffset: Math.max(0, browse.offerOffset - 20),
                          })
                        }
                      >
                        الباقات السابقة
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          loading ||
                          browse.offerOffset + visibleProducts.length >=
                            browse.offerTotal
                        }
                        onClick={() =>
                          void loadPreview({
                            kind: browse.kind,
                            search: browse.search,
                            offset: browse.offset,
                            category: browse.category,
                            offerOffset: browse.offerOffset + 20,
                          })
                        }
                      >
                        الباقات التالية
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loading || preview.page?.previous === null}
                        onClick={() => {
                          const prev = preview.page?.previous;
                          if (prev !== null && prev !== undefined)
                            void loadPreview({
                              offset: prev,
                              search: searchInput.trim(),
                            });
                        }}
                      >
                        الصفحة السابقة
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loading || preview.page?.next === null}
                        onClick={() => {
                          const next = preview.page?.next;
                          if (next !== null && next !== undefined)
                            void loadPreview({
                              offset: next,
                              search: searchInput.trim(),
                            });
                        }}
                      >
                        الصفحة التالية
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Bottom Sticky Panel: Choose Target ERP Tree & Import */}
        <div className="border-t-2 border-orange-500/30 bg-zinc-50 dark:bg-zinc-900/80 rounded-xl p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-sm flex items-center gap-2">
              <FolderTree className="w-4 h-4 text-orange-500" />
              اختر مكان حفظ المنتجات المستوردة في شجرة المنتجات
            </h4>
            <div className="flex items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-400 font-bold">
                تم تحديد {selectedMap.size} باقة
              </span>
              {selectedMap.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedMap(new Map())}
                  className="text-zinc-500 hover:text-red-500 underline cursor-pointer"
                >
                  مسح التحديد
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              disabled={!erpGames.length}
              onClick={() => setPlacementMode("existing")}
              className={`rounded-xl border px-3 py-2 text-xs font-bold text-right flex items-center gap-2 transition-all cursor-pointer disabled:opacity-40 ${
                placementMode === "existing"
                  ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              <FolderTree className="w-4 h-4 shrink-0" />
              <span>داخل لعبة موجودة بشجرتي</span>
            </button>
            <button
              type="button"
              onClick={() => setPlacementMode("new")}
              className={`rounded-xl border px-3 py-2 text-xs font-bold text-right flex items-center gap-2 transition-all cursor-pointer ${
                placementMode === "new"
                  ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              <FolderPlus className="w-4 h-4 shrink-0" />
              <span>إنشاء لعبة / شجرة مخصصة جديدة</span>
            </button>
            <button
              type="button"
              onClick={() => setPlacementMode("default")}
              className={`rounded-xl border px-3 py-2 text-xs font-bold text-right flex items-center gap-2 transition-all cursor-pointer ${
                placementMode === "default"
                  ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              <Package className="w-4 h-4 shrink-0" />
              <span>شجرة منتجات المنصات الموحدة</span>
            </button>
          </div>

          {placementMode === "existing" && erpGames.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs font-medium">
                اللعبة في شجرتك
                <select
                  aria-label="اللعبة في شجرتك"
                  className="block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs mt-1"
                  value={targetGameId}
                  onChange={(event) => {
                    const nextGameId = event.target.value;
                    setTargetGameId(nextGameId);
                    const found = erpGames.find((g) => g.id === nextGameId);
                    setTargetSectionId(found?.sections[0]?.id || "");
                    setNewSectionInExisting("");
                  }}
                >
                  {erpGames.map((game) => (
                    <option key={game.id} value={game.id}>
                      {game.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium">
                القسم الموجود
                <select
                  aria-label="القسم الموجود"
                  className="block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs mt-1"
                  value={targetSectionId}
                  disabled={!!newSectionInExisting.trim()}
                  onChange={(event) => setTargetSectionId(event.target.value)}
                >
                  {(currentGame?.sections || []).map((section) => (
                    <option key={section.id} value={section.id}>
                      {section.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium">
                أو أنشئ قسمًا جديدًا داخل نفس اللعبة (اختياري)
                <input
                  className="block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs mt-1"
                  placeholder="اتركه فارغًا لاستخدام القسم المختار"
                  value={newSectionInExisting}
                  onChange={(event) =>
                    setNewSectionInExisting(event.target.value)
                  }
                />
              </label>
            </div>
          )}

          {placementMode === "new" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs font-medium">
                اسم اللعبة / الشجرة المخصصة
                <input
                  aria-label="اسم اللعبة المخصصة"
                  className="block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs mt-1"
                  placeholder="مثال: بطاقات جوجل بلاي أو PUBG Mobile"
                  value={customGameName}
                  onChange={(event) => setCustomGameName(event.target.value)}
                />
              </label>
              <label className="text-xs font-medium">
                اسم القسم داخلها
                <input
                  aria-label="اسم القسم المخصص"
                  className="block w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-xs mt-1"
                  placeholder="مثال: شحن عالمي"
                  value={customSectionName}
                  onChange={(event) => setCustomSectionName(event.target.value)}
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={enableSync}
                onChange={(event) => setEnableSync(event.target.checked)}
              />
              تفعيل تحديث الأسعار التلقائي للمنتجات المستوردة في الخلفية
            </label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={importing}
                onClick={onClose}
              >
                إغلاق
              </Button>
              <Button
                type="button"
                size="sm"
                loading={importing}
                disabled={selectedMap.size === 0 || importing}
                onClick={() => void handleImport()}
              >
                <Check className="w-4 h-4" />
                استيراد المحدد الآن ({selectedMap.size})
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
