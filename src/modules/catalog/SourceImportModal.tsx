import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  FolderPlus,
  FolderTree,
  Globe,
  Layers,
  Package,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";
import { Modal } from "../../components/common/Modal";
import { Button } from "../../components/common/Button";
import { sourceRequest } from "../../services/catalog/sourceApi";
import {
  BULKEPIN_SECTION_NAMES,
  SUPPLIER_REVIEW_REASONS,
  type SupplierReview,
  type ErpTreeGame,
  type PreviewProduct,
  type PreviewResponse,
  type SavedSource,
  type SourceFocusField,
  type SourceStatus,
} from "./sourceTypes";

interface SourceImportModalProps {
  isOpen: boolean;
  source: SavedSource | null;
  rateUSD_EGP?: number | null;
  onClose: () => void;
  onReviewSource?: (focusField?: SourceFocusField) => void;
  onImported: (result: {
    source: SavedSource;
    statuses?: SourceStatus[];
    importedCount: number;
    backgroundSyncStarted?: boolean;
  }) => void;
}

function SupplierArtwork({ image }: { image?: string }) {
  const [failedImage, setFailedImage] = useState<string>();
  return image && /^https:\/\//i.test(image) && failedImage !== image ? (
    <img src={image} alt="" referrerPolicy="no-referrer" loading="lazy"
      onError={() => setFailedImage(image)} className="h-9 w-9 shrink-0 rounded-lg object-cover" />
  ) : (
    <span role="img" aria-label="صورة غير متاحة" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-zinc-100 dark:bg-zinc-800">🎮</span>
  );
}

export function SourceImportModal({
  isOpen,
  source,
  rateUSD_EGP,
  onClose,
  onReviewSource,
  onImported,
}: SourceImportModalProps) {
  const previewRequest = useRef<AbortController | null>(null);
  const [openedGame, setOpenedGame] = useState("");
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [review, setReview] = useState<SupplierReview>();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [pageHistory, setPageHistory] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);

  // Selection states:
  // 1) selective (categories as whole games +/or specific offers)
  // 2) kind (entire current Bulkepin section)
  // 3) all (entire platform catalog)
  const [scopeMode, setScopeMode] = useState<"selective" | "kind" | "all">(
    "selective",
  );
  const [selectedCategories, setSelectedCategories] = useState<
    Map<string, { id: string; name: string }>
  >(() => new Map());
  const [selectedMap, setSelectedMap] = useState<Map<string, PreviewProduct>>(
    () => new Map(),
  );

  // Target ERP tree placement state
  const [erpGames, setErpGames] = useState<ErpTreeGame[]>([]);
  const [placementMode, setPlacementMode] = useState<
    "existing" | "new" | "auto_by_game" | "default"
  >("existing");
  const [placementTouched, setPlacementTouched] = useState(false);
  const [targetGameId, setTargetGameId] = useState("");
  const [targetSectionId, setTargetSectionId] = useState("");
  const [newSectionInExisting, setNewSectionInExisting] = useState("");
  const [customGameName, setCustomGameName] = useState("");
  const [customSectionName, setCustomSectionName] = useState("باقات الموردين");
  const [enableSync, setEnableSync] = useState(true);

  const browse = preview?.browse;
  const directoryPage = pageHistory.at(-1) || "";
  const activeCategoryName = useMemo(() => {
    if (!browse) return "";
    return (
      browse.categories.find((c) => c.id === browse.category)?.name || ""
    );
  }, [browse]);

  async function loadPreview(
    filters: Record<string, string | number | undefined> = {},
    history: string[] = [],
  ) {
    if (!source) return;
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    setLoading(true);
    setReview(undefined);
    setError("");
    try {
      const params = new URLSearchParams(
        Object.entries({ view: "games", ...filters })
          .filter(([, value]) => value !== "" && value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      );
      const data: PreviewResponse = await sourceRequest(
        `/${encodeURIComponent(source.id)}/preview${params.size ? "?" + params : ""}`,
        { method: "POST", signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setPreview(data);
      setReview(data.review);
      setOpenedGame("");
      setPageHistory(history);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "تعذر تحميل منتجات المنصة.");
        setReview((cause as { review?: SupplierReview })?.review);
      }
    } finally {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    if (!isOpen || !["epinby", "g2bulk"].includes(preview?.adapter || "") || !browse || searchInput.trim() === browse.search)
      return;
    const timeout = setTimeout(() => void loadPreview({
      kind: browse.kind, search: searchInput.trim(), offset: 0,
    }), 300);
    return () => clearTimeout(timeout);
  }, [isOpen, preview?.adapter, browse?.kind, browse?.search, searchInput]);

  function cancelPreview() {
    previewRequest.current?.abort();
    previewRequest.current = null;
    setLoading(false);
  }

  useEffect(() => {
    if (!isOpen || !source) return;
    setPreview(null);
    setScopeMode("selective");
    setSelectedCategories(new Map());
    setSelectedMap(new Map());
    setSearchInput("");
    setError("");
    setSuccess("");
    setEnableSync(true);
    setPlacementTouched(false);
    setCustomGameName("");
    setNewSectionInExisting("");
    void loadPreview();
    const treeController = new AbortController();
    sourceRequest("/tree", { signal: treeController.signal })
      .then((data) => {
        if (treeController.signal.aborted) return;
        const games: ErpTreeGame[] = Array.isArray(data?.games)
          ? data.games
          : [];
        setErpGames(games);
        if (games.length > 0) {
          setPlacementMode("existing");
          setTargetGameId(games[0].id);
          setTargetSectionId(games[0].sections[0]?.id || "");
        } else {
          setPlacementMode("auto_by_game");
        }
      })
      .catch(() => {
        if (treeController.signal.aborted) return;
        setErpGames([]);
        setPlacementMode("auto_by_game");
      });
    return () => { treeController.abort(); previewRequest.current?.abort(); };
  }, [isOpen, source?.id]);

  // Suggest smart default placement when user switches to bulk/multi-game import
  useEffect(() => {
    if (placementTouched) return;
    if (
      scopeMode === "all" ||
      scopeMode === "kind" ||
      selectedCategories.size > 0
    ) {
      setPlacementMode("auto_by_game");
    }
  }, [scopeMode, selectedCategories.size, placementTouched]);

  // Auto-suggest custom game name from the currently open category or first selected item
  useEffect(() => {
    if (placementMode === "new" && !customGameName) {
      const firstCat = [...selectedCategories.values()][0];
      const firstSelected = [...selectedMap.values()][0];
      const suggested =
        firstCat?.name ||
        activeCategoryName ||
        firstSelected?.game ||
        source?.name ||
        "";
      if (suggested) setCustomGameName(suggested);
    }
  }, [
    placementMode,
    activeCategoryName,
    selectedCategories,
    selectedMap,
    source?.name,
  ]);

  const currentGame = erpGames.find((g) => g.id === targetGameId);

  function toggleCategory(cat: { id: string; name: string }) {
    setScopeMode("selective");
    setSelectedCategories((prev) => {
      const next = new Map(prev);
      if (next.has(cat.id)) next.delete(cat.id);
      else next.set(cat.id, cat);
      return next;
    });
  }

  function toggleAllVisibleCategories(categories: { id: string; name: string }[]) {
    if (!categories.length) return;
    setScopeMode("selective");
    const allSelected = categories.every((c) =>
      selectedCategories.has(c.id),
    );
    setSelectedCategories((prev) => {
      const next = new Map(prev);
      for (const cat of categories) {
        if (allSelected) next.delete(cat.id);
        else next.set(cat.id, { id: cat.id, name: cat.name });
      }
      return next;
    });
  }

  function toggleOffer(offer: PreviewProduct) {
    setScopeMode("selective");
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(offer.externalId)) next.delete(offer.externalId);
      else next.set(offer.externalId, offer);
      return next;
    });
  }

  function selectAllVisible() {
    if (!visibleProducts.length) return;
    setScopeMode("selective");
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const product of visibleProducts)
        next.set(product.externalId, product);
      return next;
    });
  }

  function unselectVisible() {
    if (!preview?.products.length) return;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      for (const product of visibleProducts) next.delete(product.externalId);
      return next;
    });
  }

  const hasSelection =
    scopeMode === "all" ||
    (scopeMode === "kind" && !!browse?.kind) ||
    selectedCategories.size > 0 ||
    selectedMap.size > 0;

  async function handleImport() {
    if (!source || !hasSelection) return;
    setImporting(true);
    setError("");
    setSuccess("");
    try {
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
      } else if (placementMode === "auto_by_game") {
        placement = { mode: "auto_by_game" };
      } else {
        placement = { mode: "default" };
      }

      const bodyPayload =
        scopeMode === "all"
          ? { importAll: true, placement, enableSync: true }
          : scopeMode === "kind" && browse?.kind
            ? { importKind: browse.kind, placement, enableSync: true }
            : {
                categories: [...selectedCategories.values()],
                offers: [...selectedMap.values()],
                placement,
                enableSync,
              };

      const result = await sourceRequest(
        `/${encodeURIComponent(source.id)}/import`,
        {
          method: "POST",
          body: JSON.stringify(bodyPayload),
        },
      );

      const destLabel =
        placementMode === "existing"
          ? `${currentGame?.name || ""} ← ${newSectionInExisting.trim() || currentGame?.sections.find((s) => s.id === targetSectionId)?.name || ""}`
          : placementMode === "new"
            ? `${customGameName.trim()} ← ${customSectionName.trim() || "باقات الموردين"}`
            : placementMode === "auto_by_game"
              ? "شجرة تلقائية باسم كل لعبة"
              : "منتجات المنصات ← منتجات الموردين";

      if (result.backgroundSyncStarted) {
        setSuccess(
          `بدأ سحب المنتجات في الخلفية وسيتم حفظها في (${destLabel}). ستظهر المنتجات تلقائيًا في شجرة المنتجات فور اكتمال السحب.`,
        );
      } else {
        setSuccess(
          `تم استيراد ${result.importedCount} باقة بنجاح إلى (${destLabel})${
            enableSync ? " وتم تفعيل تحديث الأسعار التلقائي." : "."
          }`,
        );
      }
      setSelectedCategories(new Map());
      setSelectedMap(new Map());
      setScopeMode("selective");
      onImported({
        source: result.source,
        statuses: result.statuses,
        importedCount: result.importedCount,
        backgroundSyncStarted: result.backgroundSyncStarted,
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذر استيراد المحدد.",
      );
    } finally {
      setImporting(false);
    }
  }

  const pageProducts = preview?.products || [];
  const gameKey = (product: PreviewProduct) => product.parentExternalId || (product.game
    ? "game:" + product.game.normalize("NFKC").trim().toLocaleLowerCase("en").replace(/\s+/g, " ")
    : "");
  const visibleProducts = openedGame ? pageProducts.filter(product => gameKey(product) === openedGame) : pageProducts;
  const showOffers = browse ? Boolean(browse.category) : Boolean(openedGame) || pageProducts.some(product => !gameKey(product));
  const activeCategoryChecked =
    !!browse?.category && selectedCategories.has(browse.category);
  const allVisibleCategoriesChecked =
    !!browse?.categories.length &&
    browse.categories.every((c) => selectedCategories.has(c.id));
  const allVisibleSelected =
    visibleProducts.length > 0 &&
    visibleProducts.every((p) => selectedMap.has(p.externalId));

  // Detect unique parent items in flat product lists (e.g. Reloadly products with multiple denominations)
  const visibleParentEntries = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    if (browse) return map;
    for (const p of visibleProducts) {
      const id = gameKey(p);
      if (id && !map.has(id)) {
        map.set(id, {
          id,
          name: p.game || p.name.split(" — ")[0] || p.name,
        });
      }
    }
    return map;
  }, [browse, visibleProducts]);

  const visibleGames = new Map<string, { product: PreviewProduct; count: number }>();
  for (const product of pageProducts) {
    const key = gameKey(product);
    if (!key) continue;
    const existing = visibleGames.get(key);
    if (!existing) {
      visibleGames.set(key, { product, count: 1 });
    } else {
      existing.count++;
      if (!existing.product.gameImage && product.gameImage) {
        existing.product = product;
      }
    }
  }

  const destinationSummary = useMemo(() => {
    const existingNames = new Set(erpGames.map((g) => g.name.trim().toLowerCase()));
    const waitingDetails = review?.examples.length || 0;
    if (placementMode === "existing" && currentGame) {
      return {
        destination: `${currentGame.name} ← ${newSectionInExisting.trim() || currentGame.sections.find((s) => s.id === targetSectionId)?.name || "القسم المختار"}`,
        existingLinks: selectedCategories.size + selectedMap.size || (scopeMode !== "selective" ? 1 : 0),
        newCreates: newSectionInExisting.trim() ? 1 : 0,
        waitingDetails,
      };
    }
    if (placementMode === "new") {
      return {
        destination: `${customGameName.trim() || "شجرة مخصصة"} ← ${customSectionName.trim() || "باقات الموردين"}`,
        existingLinks: 0,
        newCreates: selectedCategories.size + selectedMap.size || (scopeMode !== "selective" ? 1 : 0),
        waitingDetails,
      };
    }
    if (placementMode === "auto_by_game") {
      const selectedGameNames = new Set<string>();
      for (const c of selectedCategories.values()) selectedGameNames.add(c.name.trim().toLowerCase());
      for (const o of selectedMap.values()) if (o.game) selectedGameNames.add(o.game.trim().toLowerCase());
      let matched = 0;
      let created = 0;
      for (const name of selectedGameNames) {
        if (existingNames.has(name)) matched++;
        else created++;
      }
      return {
        destination: "تنظيم تلقائي باسم كل لعبة",
        existingLinks: matched,
        newCreates: created,
        waitingDetails,
      };
    }
    return {
      destination: "منتجات المنصات ← منتجات الموردين",
      existingLinks: existingNames.has("منتجات المنصات") ? 1 : 0,
      newCreates: existingNames.has("منتجات المنصات") ? 0 : 1,
      waitingDetails,
    };
  }, [erpGames, placementMode, currentGame, newSectionInExisting, targetSectionId, customGameName, customSectionName, selectedCategories, selectedMap, scopeMode, review]);

  function reviewActionFor(reason: string): { label: string; field: SourceFocusField } {
    if (reason === "parent_summary") return { label: "أضف رابط التفاصيل", field: "catalogEndpoint" };
    if (reason === "invalid_cost") return { label: "حدد حقل التكلفة", field: "price" };
    if (reason === "missing_name") return { label: "حدد حقل الاسم", field: "name" };
    if (reason === "missing_id") return { label: "حدد حقل المعرّف", field: "id" };
    return { label: "اختر اللعبة / راجع الربط", field: "game" };
  }
  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { cancelPreview(); onClose(); }}
      title={`تصفح واستيراد منتجات: ${source?.name || ""}`}
      subtitle="حدّد ألعابًا كاملة، أو باقات معينة، أو اسحب القسم/المنصة بالكامل — ثم اختر مكان الحفظ في شجرتك."
      maxWidth="5xl"
    >
      <div className="space-y-4">
        {/* Bulk Quick-Import Modes Bar */}
        <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold flex items-center gap-1.5 text-orange-700 dark:text-orange-300">
              <Sparkles className="w-4 h-4" />
              نطاق الاستيراد (اسحب الكل أو حدد ألعابًا أو باقات)
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={importing}
                onClick={() => setScopeMode("selective")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  scopeMode === "selective"
                    ? "bg-orange-500 text-white shadow-xs"
                    : "bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300"
                }`}
              >
                اختيار ألعاب أو باقات محددة
              </button>
              {browse?.kind && browse.kind !== "all" && (
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => setScopeMode("kind")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                    scopeMode === "kind"
                      ? "bg-orange-500 text-white shadow-xs"
                      : "bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300"
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  سحب قسم ({BULKEPIN_SECTION_NAMES[browse.kind] || browse.kind}) بالكامل
                </button>
              )}
              <button
                type="button"
                disabled={importing}
                onClick={() => setScopeMode("all")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 ${
                  scopeMode === "all"
                    ? "bg-orange-500 text-white shadow-xs"
                    : "bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300"
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                سحب كل منتجات وخدمات المنصة مرة واحدة
              </button>
            </div>
          </div>

          {scopeMode !== "selective" && (
            <p className="text-xs text-orange-800 dark:text-orange-200 bg-orange-500/10 rounded-lg px-3 py-2">
              {scopeMode === "all"
                ? "تم اختيار استيراد كل المنتجات والخدمات المتاحة في هذه المنصة بالكامل. اختر مكان الحفظ في الأسفل ثم اضغط زر الاستيراد."
                : `تم اختيار استيراد كل الألعاب والباقات داخل قسم "${BULKEPIN_SECTION_NAMES[browse?.kind || ""] || browse?.kind}". اختر مكان الحفظ في الأسفل ثم اضغط زر الاستيراد.`}
            </p>
          )}
        </div>

        {selectedCategories.size > 0 && scopeMode === "selective" && (
          <section aria-label="الألعاب المحددة" className="sticky top-0 z-10 space-y-2 rounded-xl border bg-white p-2 dark:bg-zinc-900">
            <p className="text-xs font-bold">الألعاب المحددة ({selectedCategories.size})</p>
            <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
              {[...selectedCategories.values()].map(game => (
                <button key={game.id} type="button" onClick={() => toggleCategory(game)}
                  aria-label={"إزالة " + game.name} className="rounded-full bg-orange-500/15 px-2 py-1 text-xs">
                  {game.name} ×
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Top Controls: Bulkepin Kinds + Search */}
        <div className="space-y-3 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3">
          {browse && browse.kinds.length > 1 && (
            <div
              className="flex flex-wrap gap-1.5"
              role="tablist"
              aria-label="أقسام المنصة"
            >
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
                      if (kind === "all" && scopeMode === "kind") setScopeMode("selective");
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
            <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-52">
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

        {preview?.needsPagination && !preview.nextPageToken && !preview.page && (
          <p className="text-sm text-amber-700 dark:text-amber-300" role="status">
            دي معاينة جزئية. راجع إعدادات تقسيم الصفحات قبل المزامنة.
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
            {onReviewSource && <button type="button" className="mr-3 underline" onClick={() => onReviewSource()}>راجع إعدادات المورد</button>}
          </div>
        )}

        {onReviewSource && Boolean(error || review?.examples.length ||
          browse?.categories.some(game => !game.image) || (!browse && pageProducts.length > 0 &&
            pageProducts.every(product => !product.gameImage && !product.image))) && (
          <Button type="button" size="sm" variant="outline" onClick={() => onReviewSource("docsUrl")}>
            حل المشكلة عبر رابط التوثيق (AI)
          </Button>
        )}

        {!!review?.examples.length && (
          <section className="space-y-2 rounded-xl border border-amber-400/60 p-3" aria-label="مراجعة الباقات المستبعدة">
            <p className="text-sm font-bold">باقات تحتاج مراجعة</p>
            <ul className="space-y-2 text-xs">
              {review.examples.map((item, index) => {
                const action = reviewActionFor(item.reason);
                return (
                  <li key={index} className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <SupplierArtwork image={item.image} />
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{[item.game, item.name].filter(Boolean).join(" · ") || "باقة بدون اسم"}</p>
                        {item.price !== undefined && item.reason !== "parent_summary" && (
                          <p>السعر الوارد {item.price} {item.currency}</p>
                        )}
                        <p className="text-amber-700 dark:text-amber-300">
                          {item.reason === "parent_summary"
                            ? "أسعار الباقات غير متاحة — يلزم رابط تفاصيل الباقات"
                            : SUPPLIER_REVIEW_REASONS[item.reason] || "راجع ربط حقول المورد"}
                        </p>
                      </div>
                    </div>
                    {onReviewSource && (
                      <Button type="button" size="sm" variant="outline" onClick={() => onReviewSource(action.field)}>
                        {action.label}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {onReviewSource && <Button type="button" size="sm" variant="outline" onClick={() => onReviewSource()}>تصحيح ربط الحقول</Button>}
          </section>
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

        {loading && (
          <div role="status" className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm text-zinc-500">
            <span>جارٍ جلب بيانات المورد…</span>
            <Button type="button" size="sm" variant="outline" onClick={cancelPreview}>إلغاء التحميل</Button>
          </div>
        )}

        {/* Main Browser Content */}
        {preview && (
          <div
            className={
              "space-y-3"
            }
          >
            {/* Bulkepin Games / Categories Pane with Whole-Game Checkboxes */}
            {browse && (
              <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden flex flex-col max-h-[380px]">
                <div className="px-3 py-2 bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold">
                    الألعاب ({browse.total?.toLocaleString("ar-EG") ?? browse.categories.length})
                  </span>
                  <button
                    type="button"
                    disabled={!browse.categories.length}
                    onClick={() => toggleAllVisibleCategories(browse.categories)}
                    className="text-orange-600 dark:text-orange-400 font-bold hover:underline cursor-pointer disabled:opacity-40"
                  >
                    {allVisibleCategoriesChecked
                      ? "إلغاء كل الظاهر"
                      : "تحديد كل الألعاب الظاهرة"}
                  </button>
                </div>
                <div className="grid flex-1 grid-cols-1 gap-2 overflow-y-auto p-2 sm:grid-cols-2 lg:grid-cols-3">
                  {browse.categories.length === 0 && (
                    <p className="p-4 text-xs text-zinc-500 text-center">
                      لا توجد نتائج مطابقة للبحث.
                    </p>
                  )}
                  {browse.categories.map((cat) => {
                    const active = browse.category === cat.id;
                    const catChecked = selectedCategories.has(cat.id);
                    return (
                      <div
                        key={cat.id}
                        className={`flex min-w-0 items-center gap-2 rounded-lg border border-zinc-200 px-2.5 py-2 text-xs transition-colors dark:border-zinc-800 ${
                          catChecked
                            ? "bg-orange-500/10"
                            : active
                              ? "bg-zinc-100 dark:bg-zinc-800/80"
                              : "hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                        }`}
                      >
                        <input
                          type="checkbox"
                          aria-label={`اختيار لعبة ${cat.name} بالكامل`}
                          checked={catChecked || scopeMode === "all" || scopeMode === "kind"}
                          disabled={scopeMode !== "selective"}
                          onChange={() => toggleCategory(cat)}
                          className="w-4 h-4 accent-orange-500 cursor-pointer shrink-0"
                        />
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() =>
                            void loadPreview({
                              kind: browse.kind,
                              search: browse.search,
                              offset: browse.offset,
                              category: cat.id,
                              pageToken: directoryPage,
                            }, pageHistory)
                          }
                          className={`flex-1 min-w-0 text-right flex items-center gap-2 cursor-pointer ${
                            active
                              ? "text-orange-600 dark:text-orange-400 font-bold"
                              : ""
                          }`}
                        >
                          <SupplierArtwork image={cat.image} />
                          <span className="min-w-0">
                            <span className="block truncate">{cat.name}</span>
                            <span className="block truncate text-[10px] text-zinc-500">
                              {[
                                cat.sectionCount === undefined ? null : cat.sectionCount + " أقسام",
                                cat.offerCount === undefined ? null : "(" + cat.offerCount + " باقة)",
                                cat.serviceType && BULKEPIN_SECTION_NAMES[cat.serviceType],
                              ].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                        </button>
                        {catChecked && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-500 text-white shrink-0">
                            كاملة
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
                {browse.kind && <div className="p-2 bg-zinc-50 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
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
                  <span className="text-zinc-500">
                    {browse.categories.length > 0
                      ? `${browse.offset + 1}–${browse.offset + browse.categories.length}`
                      : "0"}
                  </span>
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
                </div>}
              </div>
            )}

            {!browse && !openedGame && visibleGames.size > 0 && (
              <section className="space-y-2" aria-label="أغلفة الألعاب">
                <Button type="button" size="sm" variant="outline" disabled={scopeMode !== "selective"}
                  onClick={() => toggleAllVisibleCategories([...visibleParentEntries.values()])}>
                  {[...visibleGames.keys()].every(id => selectedCategories.has(id))
                    ? "إلغاء كل الظاهر" : "تحديد كل الألعاب الظاهرة"}
                </Button>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {[...visibleGames].map(([key, { product, count }]) => (
                    <li key={key} className={"rounded-lg border p-2 " + (selectedCategories.has(key)
                      ? "border-orange-500 bg-orange-500/10" : "border-zinc-200 dark:border-zinc-800")}>
                      <button type="button" className="flex w-full min-w-0 items-center gap-2 text-right"
                        onClick={() => setOpenedGame(key)}>
                        <SupplierArtwork image={product.gameImage || product.sectionImage || product.image} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold">{product.game || product.name}</span>
                          <span className="block truncate text-xs text-zinc-500">{count} باقة في الصفحة</span>
                        </span>
                      </button>
                      <label className="mt-2 flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={selectedCategories.has(key) || scopeMode === "all"}
                          disabled={scopeMode !== "selective"} onChange={() => toggleCategory({
                            id: key, name: product.game || product.name,
                          })} />
                        اختيار اللعبة كاملة
                        {selectedCategories.has(key) && <span className="rounded bg-orange-500 px-1 text-white">كاملة</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {!browse && !showOffers && (preview.nextPageToken || pageHistory.length > 0 || preview.page) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline"
                  disabled={loading || (!pageHistory.length && preview.page?.previous == null)}
                  onClick={() => {
                    const history = pageHistory.slice(0, -1);
                    void loadPreview({ search: searchInput.trim(), pageToken: history.at(-1),
                      offset: preview.page?.previous ?? undefined }, history);
                  }}>الصفحة السابقة</Button>
                <Button type="button" size="sm" variant="outline"
                  disabled={loading || (!preview.nextPageToken && preview.page?.next == null)}
                  onClick={() => {
                    const token = preview.nextPageToken;
                    void loadPreview({ search: searchInput.trim(), pageToken: token,
                      offset: preview.page?.next ?? undefined }, token ? [...pageHistory, token] : []);
                  }}>الصفحة التالية</Button>
              </div>
            )}
            {browse && !browse.kind && (preview.nextPageToken || pageHistory.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={loading || pageHistory.length === 0}
                  onClick={() => {
                    const history = pageHistory.slice(0, -1);
                    void loadPreview({ pageToken: history.at(-1) || "", search: browse.search }, history);
                  }}>صفحة الألعاب السابقة</Button>
                <Button type="button" size="sm" variant="outline" disabled={loading || !preview.nextPageToken}
                  onClick={() => {
                    if (preview.nextPageToken) void loadPreview({ pageToken: preview.nextPageToken, search: browse.search }, [...pageHistory, preview.nextPageToken]);
                  }}>صفحة الألعاب التالية</Button>
              </div>
            )}
            {(openedGame || browse?.category) && (
              <Button type="button" size="sm" variant="outline" onClick={() => {
                if (browse) void loadPreview({ kind: browse.kind, search: browse.search, offset: browse.offset, pageToken: directoryPage }, pageHistory);
                else setOpenedGame("");
              }}>رجوع للألعاب</Button>
            )}
            {/* Offers / Packages Table */}
            <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden flex flex-col max-h-[380px]">
              <div className="px-3.5 py-2.5 bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold flex flex-wrap items-center gap-2">
                  <span>
                    {activeCategoryName
                      ? `باقات ${activeCategoryName}`
                      : browse ? "اختار لعبة لعرض باقاتها"
                      : preview.gameCount !== undefined
                        ? `الألعاب في صفحة المورد (${preview.gameCount}) · الباقات المعروضة (${visibleProducts.length})`
                        : `المنتجات المتاحة (${preview.total ?? visibleProducts.length})`}
                  </span>
                  {activeCategoryChecked && (
                    <span className="px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-400 font-bold">
                      اللعبة محددة بالكامل
                    </span>
                  )}
                  {preview.skippedCount && preview.skippedCount > 0 ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium text-[11px]">
                      تم تخطي {preview.skippedCount} منتج ناقص البيانات
                    </span>
                  ) : null}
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
                <div className="flex flex-wrap items-center gap-3">
                  {browse?.category && activeCategoryName && (
                    <button
                      type="button"
                      onClick={() =>
                        toggleCategory({
                          id: browse.category,
                          name: activeCategoryName,
                        })
                      }
                      className="text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                    >
                      {activeCategoryChecked
                        ? "إلغاء تحديد اللعبة كاملة"
                        : "تحديد هذه اللعبة بالكامل"}
                    </button>
                  )}
                  {visibleParentEntries.size > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setScopeMode("selective");
                        setSelectedCategories((prev) => {
                          const next = new Map(prev);
                          const allParentsChecked = [
                            ...visibleParentEntries.keys(),
                          ].every((id) => next.has(id));
                          for (const [id, item] of visibleParentEntries) {
                            if (allParentsChecked) next.delete(id);
                            else next.set(id, item);
                          }
                          return next;
                        });
                      }}
                      className="text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                    >
                      {[...visibleParentEntries.keys()].every((id) =>
                        selectedCategories.has(id),
                      )
                        ? "إلغاء تحديد المنتجات كاملة"
                        : "تحديد منتجات الصفحة كاملة"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!visibleProducts.length || scopeMode !== "selective"}
                    onClick={allVisibleSelected ? unselectVisible : selectAllVisible}
                    className="text-xs font-bold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer disabled:opacity-40"
                  >
                    {allVisibleSelected ? "إلغاء الباقات الظاهرة" : "تحديد الباقات الظاهرة"}
                  </button>
                </div>
              </div>

              {showOffers && <div className="overflow-y-auto overflow-x-auto w-full flex-1">
                {visibleProducts.length === 0 ? (
                  <p className="p-6 text-center text-sm text-zinc-500">
                    لا توجد باقات متاحة للعرض حاليًا.
                  </p>
                ) : (
                  <table className="w-full min-w-[460px] text-right text-xs">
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
                        const coveredByWhole =
                          scopeMode !== "selective" ||
                          activeCategoryChecked ||
                          (!!gameKey(product) && selectedCategories.has(gameKey(product)));
                        const checked =
                          coveredByWhole || selectedMap.has(product.externalId);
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
                            onClick={() => {
                              if (!coveredByWhole) toggleOffer(product);
                            }}
                            className={`transition-colors ${
                              coveredByWhole
                                ? "bg-orange-500/5"
                                : checked
                                  ? "bg-orange-500/10 cursor-pointer"
                                  : "hover:bg-zinc-50 dark:hover:bg-zinc-800/40 cursor-pointer"
                            }`}
                          >
                            <td className="p-2.5 text-center">
                              <input
                                type="checkbox"
                                aria-label={`اختيار ${product.name}`}
                                checked={checked}
                                disabled={coveredByWhole}
                                onChange={() => toggleOffer(product)}
                                onClick={(e) => e.stopPropagation()}
                                className="w-4 h-4 accent-orange-500 cursor-pointer"
                              />
                            </td>
                            <td className="p-2.5">
                              <div className="flex items-center gap-2.5">
                                <SupplierArtwork image={product.image || product.gameImage} />
                                <div className="min-w-0">
                                  <p className="font-bold text-zinc-900 dark:text-zinc-100">
                                    {product.name}
                                  </p>
                                  {product.description && (
                                    <p className="text-[11px] text-zinc-500 truncate max-w-[340px]">
                                      {product.description}
                                    </p>
                                  )}
                                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                                    {product.game &&
                                      product.game !== product.name && (
                                        <span>اللعبة: {product.game}</span>
                                      )}
                                    {product.region && (
                                      <span>المنطقة: {product.region}</span>
                                    )}
                                  </div>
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
              </div>}

              {/* Offers Pagination */}
              {((browse && browse.offerTotal > 20) || (!browse && (preview.nextPageToken || pageHistory.length > 0)) ||
                (!browse &&
                  preview.page &&
                  (preview.page.previous !== null ||
                    preview.page.next !== null))) && (
                <div className="p-2 bg-zinc-50 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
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
                            pageToken: directoryPage,
                          }, pageHistory)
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
                            pageToken: directoryPage,
                          }, pageHistory)
                        }
                      >
                        الباقات التالية
                      </Button>
                    </>
                  ) : preview.nextPageToken || pageHistory.length ? (
                    <>
                      <Button type="button" size="sm" variant="outline"
                        disabled={loading || pageHistory.length === 0}
                        onClick={() => {
                          const earlier = pageHistory.slice(0, -1);
                          void loadPreview({ pageToken: earlier.at(-1) ?? "", search: searchInput.trim() }, earlier);
                        }}>
                        الصفحة السابقة
                      </Button>
                      <span className="text-xs">صفحة {(preview.pagePosition ?? 0) + 1}</span>
                      <Button type="button" size="sm" variant="outline"
                        disabled={loading || !preview.nextPageToken}
                        onClick={() => {
                          if (preview.nextPageToken)
                            void loadPreview({ pageToken: preview.nextPageToken, search: searchInput.trim() }, [...pageHistory, preview.nextPageToken]);
                        }}>
                        الصفحة التالية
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
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-400 font-bold">
                {scopeMode === "all"
                  ? "كل منتجات وخدمات المنصة"
                  : scopeMode === "kind" && browse?.kind
                    ? `قسم كامل: ${BULKEPIN_SECTION_NAMES[browse.kind] || browse.kind}`
                    : `تم تحديد: ${selectedCategories.size} لعبة كاملة · ${selectedMap.size} باقة`}
              </span>
              {(selectedCategories.size > 0 ||
                selectedMap.size > 0 ||
                scopeMode !== "selective") && (
                <button
                  type="button"
                  onClick={() => {
                    setScopeMode("selective");
                    setSelectedCategories(new Map());
                    setSelectedMap(new Map());
                  }}
                  className="text-zinc-500 hover:text-red-500 underline cursor-pointer"
                >
                  مسح التحديد
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <button
              type="button"
              disabled={!erpGames.length}
              onClick={() => {
                setPlacementTouched(true);
                setPlacementMode("existing");
              }}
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
              onClick={() => {
                setPlacementTouched(true);
                setPlacementMode("new");
              }}
              className={`rounded-xl border px-3 py-2 text-xs font-bold text-right flex items-center gap-2 transition-all cursor-pointer ${
                placementMode === "new"
                  ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              <FolderPlus className="w-4 h-4 shrink-0" />
              <span>إنشاء لعبة / شجرة مخصصة</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPlacementTouched(true);
                setPlacementMode("auto_by_game");
              }}
              className={`rounded-xl border px-3 py-2 text-xs font-bold text-right flex items-center gap-2 transition-all cursor-pointer ${
                placementMode === "auto_by_game"
                  ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-300"
                  : "border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>شجرة تلقائية باسم كل لعبة</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPlacementTouched(true);
                setPlacementMode("default");
              }}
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

          {placementMode === "auto_by_game" && (
            <p className="text-xs text-zinc-600 dark:text-zinc-300 bg-white/70 dark:bg-zinc-900/70 rounded-lg px-3 py-2 border border-zinc-200 dark:border-zinc-800">
              سيتم إنشاء لعبة في شجرة المنتجات تلقائيًا باسم كل لعبة مستوردة (مثلاً
              PUBG Mobile، Free Fire...) وتنظيم باقاتها بداخلها.
            </p>
          )}

          {hasSelection && (
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/70 px-3 py-2 text-xs flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-600 dark:text-zinc-300">
              <span><strong>الوجهة:</strong> {destinationSummary.destination}</span>
              <span><strong>سيُربط بموجود:</strong> {destinationSummary.existingLinks}</span>
              <span><strong>سيُضاف جديدًا:</strong> {destinationSummary.newCreates}</span>
              {destinationSummary.waitingDetails > 0 && (
                <span className="text-amber-600 dark:text-amber-400">
                  <strong>بانتظار تفاصيل:</strong> {destinationSummary.waitingDetails}
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={enableSync}
                disabled={scopeMode !== "selective"}
                onChange={(event) => setEnableSync(event.target.checked)}
              />
              تفعيل تحديث الأسعار التلقائي للمنتجات المستوردة في الخلفية
            </label>
            <div className="flex flex-wrap items-center gap-2">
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
                disabled={!hasSelection || importing}
                onClick={() => void handleImport()}
              >
                <Check className="w-4 h-4" />
                {scopeMode === "all"
                  ? "بدء استيراد كل المنصة"
                  : scopeMode === "kind" && browse?.kind
                    ? `استيراد قسم (${BULKEPIN_SECTION_NAMES[browse.kind] || browse.kind}) بالكامل`
                    : `استيراد المحدد الآن (${selectedCategories.size ? `${selectedCategories.size} لعبة` : ""}${selectedCategories.size && selectedMap.size ? " + " : ""}${selectedMap.size ? `${selectedMap.size} باقة` : ""})`}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
