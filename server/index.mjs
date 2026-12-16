import { readSource } from "./connectors.mjs";
import { createCatalogAi } from "./catalog-ai.mjs";
import { createSupplierCovers } from "./supplier-covers.mjs";
import { createSourceStore } from "./source-store.mjs";
import { createApp } from "./http.mjs";
import { createCatalogStore } from "./catalog-store.mjs";
import { createSupplierWorker } from "./supplier-worker.mjs";
import { createErpCatalogWriter } from "./erp-catalog.mjs";
const store = createSourceStore(
  process.env.SOURCE_DATABASE || "./data/sources.sqlite",
  process.env.SOURCE_ENCRYPTION_KEY,
);
const catalog = createCatalogStore(store);
const covers = createSupplierCovers(store.database);
const ai = createCatalogAi(store);
const supplierReader = (source, key, resolver, options) => readSource(source, key, resolver, {
  ...options, aiAssist: (failedSource, payload, signal) => ai.assist(failedSource, payload, signal),
});
const erp = createErpCatalogWriter({
  url: process.env.VITE_SUPABASE_URL,
  key: process.env.SUPABASE_SERVER_KEY,
  catalog,
  covers,
});
const worker = createSupplierWorker(store, catalog, {
  afterSync: () => erp.sync(),
  reader: supplierReader,
  prepareOffers: (products, signal) => covers.prepare(products, signal),
});
const server = createApp({
  store,
  catalog,
  worker,
  erp,
  covers,
  ai,
  sourceReader: supplierReader,
  supabaseUrl: process.env.VITE_SUPABASE_URL,
  supabaseKey: process.env.VITE_SUPABASE_ANON_KEY,
  staticDir: process.env.STATIC_DIR || "dist",
});
server.listen(Number(process.env.PORT || 3001), "0.0.0.0", () => {
  console.log(
    "Supplier catalog server ready. Background synchronization follows each source setting.",
  );
  if (process.env.SUPABASE_SERVER_KEY) void erp.sync();
  worker.start();
});
const timer = setInterval(() => {
  if (store.list().some((source) => source.syncEnabled)) void erp.sync();
}, 300000);
process.on("SIGTERM", async () => {
  clearInterval(timer);
  await worker.stop();
  if (store.list().some((source) => source.syncEnabled)) await erp.sync();
  server.close(() => {
    store.close();
    process.exit(0);
  });
});
