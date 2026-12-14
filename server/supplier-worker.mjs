import { readSource } from "./connectors.mjs";
import { matchesSelectedId } from "./catalog-store.mjs";
export function createSupplierWorker(
  store,
  catalog,
  { reader = readSource, afterSync = async () => {}, now = Date.now, prepareOffers } = {},
) {
  const running = new Map();
  const runningRevision = new Map();
  const controllers = new Map();
  const discoveryCache = new Map();
  const httpCache = new Map();
  const throttledUntil = new Map();
  let timer;
  let stopping = false;
  function cancel(id) {
    const controller = controllers.get(id);
    if (controller) controller.abort();
  }
  async function sync(id) {
    let source = store.get(id);
    while (running.has(id)) {
      if (source?.syncEnabled && runningRevision.get(id) === source.revision) return running.get(id);
      cancel(id);
      await running.get(id).catch(() => {});
      source = store.get(id);
    }
    if (!source?.syncEnabled) throw new Error("فعّل المزامنة للمصدر أولًا.");
    const savedRun = catalog.syncRuns?.().get(id);
    if (now() < Math.max(throttledUntil.get(id) || 0, savedRun?.providerRetryUntil || 0))
      throw new Error("المورد طلب تأجيل الطلبات. موعد المحاولة ظاهر في حالة المورد.");
    const startedAt = now();
    const metrics = { requests: 0, read: 0, selected: 0, excluded: 0 };
    let metadata = discoveryCache.get(id);
    if (!metadata || metadata.revision !== source.revision || metadata.expiresAt <= startedAt) {
      metadata = { revision: source.revision, expiresAt: startedAt + 12 * 60 * 60 * 1000 };
      discoveryCache.set(id, metadata);
    }
    metadata.now = startedAt;
    const record = data => catalog.recordRun?.(source, {
      ...metrics, ...data, startedAt, durationMs: Math.max(0, now() - startedAt),
    });
    const controller = new AbortController();
    controllers.set(id, controller);
    runningRevision.set(id, source.revision);
    const operation = (async () => {
      try {
        const cachedHttp = httpCache.get(id);
        const conditional = cachedHttp?.revision === source.revision ? cachedHttp : undefined;
        const result = await reader(source, source.apiKey, undefined, {
          signal: controller.signal,
          metrics,
          allowPartial: true,
          discoveryCache: metadata,
          conditional,
          onCacheHeaders: (headers) => {
            httpCache.set(id, { revision: source.revision, ...headers });
          },
        });
        if (result.notModified) {
          controller.signal.throwIfAborted();
          const applied = catalog.touch?.(source, now()) ?? false;
          if (applied) {
            record({ outcome: "success", cached: true });
            await afterSync();
          }
          return { count: catalog.offerCounts?.().get(id) || 0, applied, failedParents: 0, notModified: true };
        }
        const { products, skippedCount = 0, discovery, failedParents = [], readCount, excludedReasons, provenance } = result;
        metrics.read = readCount ?? products.length + skippedCount;
        metrics.excluded = skippedCount;
        metrics.excludedReasons = excludedReasons;
        if (failedParents.length && !products.length)
          throw new Error("تعذر قراءة الألعاب المحددة. تم الاحتفاظ بآخر لقطة سليمة.");
        if (skippedCount > 0) {
          throw new Error(`لم تُحفظ المزامنة لأن المورد رجّع ${skippedCount} منتج ناقص أو غير صالح. راجع المعاينة وربط الحقول؛ تم الاحتفاظ بآخر لقطة سليمة.`);
        }
        controller.signal.throwIfAborted();
        const resolved = catalog.resolveLegacySelections?.(source, products) || products;
        const selected = resolved.filter((product) =>
          matchesSelectedId(source.selectedIds, product),
        );
        const prepared = prepareOffers ? await prepareOffers(selected, controller.signal) : selected;
        controller.signal.throwIfAborted();
        metrics.selected = prepared.length;
        metrics.coverCount = prepared.filter(product => product.cachedGameImage || product.gameImage).length;
        const applied = catalog.success(source, prepared, now(), { failedParents, provenance });
        if (applied) {
          record({ outcome: failedParents.length ? "partial" : "success", failedParents });
          store.recordDiscovery?.(source, discovery);
          await afterSync();
        }
        return { count: selected.length, applied, failedParents: failedParents.length };
      } catch (error) {
        if (stopping || controller.signal.aborted) throw error;
        if (error.review) {
          metrics.read = error.review.totalRows ?? metrics.read;
          metrics.excluded = error.review.skippedCount ?? metrics.excluded;
          metrics.excludedReasons = error.review.excludedReasons;
        }
        const wait = error.retryAfterSeconds || (error.statusCode === 429 ? source.intervalSeconds : 0);
        const providerRetryUntil = wait ? now() + wait * 1000 : undefined;
        if (providerRetryUntil) throttledUntil.set(id, providerRetryUntil);
        record({ outcome: "failed", providerRetryUntil });
        catalog.failure(
          source,
          error instanceof Error ? error.message : "تعذر تحديث المصدر",
          now(),
          error.retryAfterSeconds || 0,
        );
        await afterSync();
        throw error;
      }
    })();
    running.set(id, operation);
    try {
      return await operation;
    } finally {
      if (running.get(id) === operation) {
        running.delete(id);
        runningRevision.delete(id);
        controllers.delete(id);
      }
    }
  }
  async function runDue() {
    const states = new Map(
      catalog.status().map((state) => [state.source_id, state]),
    );
    for (const source of store.list()) {
      if (stopping) break;
      const state = states.get(source.id);
      if (
        source.syncEnabled &&
        now() >= (throttledUntil.get(source.id) || 0) &&
        !running.has(source.id) &&
        (state?.revision !== source.revision ||
          ((!state?.retry_at || now() >= state.retry_at) &&
            (!state?.attempted_at ||
              now() - state.attempted_at >= source.intervalSeconds * 1000)))
      ) {
        try {
          await sync(source.id);
        } catch {
          /* Error state is persisted and shown to the administrator. */
        }
      }
    }
  }
  async function tick() {
    await runDue();
    if (!stopping) timer = setTimeout(tick, 10000);
  }
  return {
    sync,
    cancel,
    tick: runDue,
    start() {
      if (!timer && !stopping) {
        timer = setTimeout(tick, 1000);
      }
    },
    async stop() {
      stopping = true;
      clearTimeout(timer);
      for (const controller of controllers.values()) controller.abort();
      await Promise.allSettled(running.values());
    },
    running: () => running.size,
    isRunning: (id) => running.has(id),
  };
}
