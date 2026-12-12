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
  let timer;
  let stopping = false;
  function cancel(id) {
    const controller = controllers.get(id);
    if (controller) controller.abort();
  }
  async function sync(id) {
    const source = store.get(id);
    if (!source?.syncEnabled) throw new Error("فعّل المزامنة للمصدر أولًا.");
    if (running.has(id)) {
      if (runningRevision.get(id) === source.revision) return running.get(id);
      cancel(id);
      await running.get(id).catch(() => {});
    }
    const controller = new AbortController();
    controllers.set(id, controller);
    runningRevision.set(id, source.revision);
    const operation = (async () => {
      try {
        const { products, skippedCount = 0, discovery } = await reader(source, source.apiKey, undefined, {
          signal: controller.signal,
        });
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
        const applied = catalog.success(source, prepared, now());
        if (applied) {
          store.recordDiscovery?.(source, discovery);
          await afterSync();
        }
        return { count: selected.length, applied };
      } catch (error) {
        if (stopping || controller.signal.aborted) throw error;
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
