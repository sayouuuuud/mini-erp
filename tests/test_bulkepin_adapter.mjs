import { test } from "node:test";
import assert from "node:assert/strict";
import { readBulkepin, isBulkepinEndpoint } from "../server/bulkepin.mjs";
import { readSource, validateSource } from "../server/connectors.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSourceStore } from "../server/source-store.mjs";
import { createCatalogStore } from "../server/catalog-store.mjs";
import { createSupplierWorker } from "../server/supplier-worker.mjs";

const source = {
  endpoint: "https://bulkepin.com/api/public/v1",
  authType: "bearer",
  selectedIds: null,
  pagination: { maxPages: 5 },
};
const catalog = { ok: true, product_kinds: ["topups", "giftcards"] };
const category = {
  category_id: "pool",
  name: "Pool",
  imageurl: "/media/pool.png",
  note: "Details",
};
function fixture(overrides = {}) {
  const calls = [];
  const reader = async (s, key) => {
    assert.equal(key, "test-key");
    const u = new URL(s.endpoint);
    const path = u.pathname.split("/").pop();
    calls.push(u);
    if (overrides[path]) return overrides[path](u);
    if (path === "catalog") return catalog;
    if (path === "products") {
      if (u.searchParams.get("kind") === "giftcards")
        return { ok: true, total: 0, items: [] };
      return {
        ok: true,
        total: 2,
        items: [
          u.searchParams.get("offset") === "0"
            ? category
            : { ...category, category_id: "other", name: "Other" },
        ],
      };
    }
    if (path === "offers")
      return {
        ok: true,
        offers: [
          { offer_id: "small", name: "100 coins", price_usd: 2.5 },
          { offer_id: "large", name: "500 coins", price_usd: 7, stock: 0 },
        ],
      };
    throw new Error("HTTP 406: base URL cannot return products");
  };
  return {
    calls,
    reader,
    read: (options) =>
      readBulkepin(source, "test-key", reader, {
        wait: async () => {},
        ...options,
      }),
  };
}

test("recognizes only documented Bulkepin URLs without redirecting credentials elsewhere", () => {
  assert.equal(isBulkepinEndpoint(source.endpoint + "/"), true);
  assert.equal(
    isBulkepinEndpoint(source.endpoint + "/products?kind=topups"),
    true,
  );
  for (const url of [
    "https://bulkepin.com.attacker.test/api/public/v1",
    "http://bulkepin.com/api/public/v1",
    "https://bulkepin.com:8443/api/public/v1",
    "https://other.test/api/public/v1",
  ])
    assert.equal(isBulkepinEndpoint(url), false);
});

test("base URL discovers categories, pages and priced offers with unique product IDs and images", async () => {
  const f = fixture();
  const result = await f.read();
  assert.equal(result.products.length, 4);
  assert.equal(new Set(result.products.map((p) => p.externalId)).size, 4);
  assert.equal(result.products[0].name, "Pool — 100 coins");
  assert.equal(result.products[0].price, 2.5);
  assert.equal(result.products[0].currency, "USD");
  assert.equal(result.products[0].gameImage, "https://bulkepin.com/media/pool.png");
  assert.equal(result.products[0].gameDescription, "Details");
  assert.equal(result.products[0].description, undefined);
  assert.equal(result.products[0].parentExternalId, "topups:pool");
  assert.equal(result.products[1].stock, 0);
  assert.ok(
    f.calls.some((u) => u.searchParams.get("offset") === "1"),
    "uses actual returned page size",
  );
  assert.ok(
    f.calls.every((u) => u.pathname !== "/api/public/v1"),
    "never requests the API root as a product feed",
  );
});

test("preview is bounded and does not request the entire catalog", async () => {
  const f = fixture();
  const result = await f.read({ preview: true });
  assert.equal(result.sampled, true);
  assert.ok(result.products.length > 0 && result.products.length <= 5);
  assert.ok(f.calls.length <= 5);
  assert.equal(
    f.calls.filter((u) => u.pathname.endsWith("/products")).length,
    1,
  );
});

test("browsing shows different games and opens the chosen game's offers", async () => {
  const other = { ...category, category_id: "other", name: "Other" };
  const f = fixture({
    products: () => ({ ok: true, total: 289, items: [category, other] }),
  });
  const result = await f.read({
    preview: true,
    browse: { category: "topups:other", offset: 10, search: "game" },
  });
  assert.deepEqual(
    result.browse.categories.map((item) => item.name),
    ["Pool", "Other"],
  );
  assert.equal(result.browse.total, 289);
  assert.equal(result.browse.nextOffset, 12);
  assert.equal(result.products[0].name, "Other — 100 coins");
  assert.deepEqual(
    f.calls.map((url) => url.pathname.split("/").pop()),
    ["catalog", "products", "offers"],
  );
  assert.equal(f.calls[1].searchParams.get("search"), "game");
  assert.equal(f.calls[2].searchParams.get("id"), "other");
});

test("the standard source reader routes a minimal URL/key configuration to the adapter", async () => {
  const config = validateSource({ endpoint: source.endpoint });
  assert.equal(config.name, "bulkepin.com");
  assert.equal(config.authType, "bearer");
  const f = fixture();
  const result = await readSource(config, "test-key", undefined, {
    preview: true,
    jsonReader: f.reader,
    wait: async () => {},
  });
  assert.equal(result.adapter, "bulkepin");
  assert.equal(result.products[0].price, 2.5);
});

test("selected category and offer IDs avoid fetching unrelated offers", async () => {
  const f = fixture();
  const full = await f.read();
  f.calls.length = 0;
  const selected = await readBulkepin(
    { ...source, selectedIds: [full.products[0].externalId] },
    "test-key",
    f.reader,
    { wait: async () => {} },
  );
  assert.equal(selected.products.length, 1);
  assert.equal(selected.products[0].externalId, full.products[0].externalId);
  assert.equal(f.calls.filter((u) => u.pathname.endsWith("/offers")).length, 1);
});

test("background worker uses the adapter and retains selected category offers without any browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bulkepin-worker-"));
  const store = createSourceStore(join(dir, "sources.sqlite"), "ab".repeat(32));
  const f = fixture();
  const catalogStore = createCatalogStore(store);
  const saved = store.save({
    endpoint: source.endpoint,
    apiKey: "test-key",
    syncEnabled: true,
    selectedIds: ["topups:pool"],
  });
  const worker = createSupplierWorker(store, catalogStore, {
    reader: (s, key, resolver, options) =>
      readSource(s, key, resolver, {
        ...options,
        jsonReader: f.reader,
        wait: async () => {},
      }),
  });
  try {
    await worker.tick();
    assert.equal(catalogStore.status()[0].error, null);
    assert.ok(catalogStore.catalog(50).some(group => group.best?.externalId === "topups:pool:small:"));
    assert.equal(
      store.database
        .prepare("SELECT count(*) AS n FROM supplier_offers WHERE source_id=?")
        .get(saved.id).n,
      2,
    );
    assert.equal(
      f.calls.filter((u) => u.pathname.endsWith("/offers")).length,
      1,
    );
  } finally {
    await worker.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("does not return a partial snapshot when offers fail, data repeats, prices are invalid or a request is cancelled", async () => {
  const f = fixture({
    offers: () => {
      throw Object.assign(new Error("Rate limited"), { retryAfterSeconds: 60 });
    },
  });
  await assert.rejects(f.read(), (e) => e.retryAfterSeconds === 60);
  await assert.rejects(
    fixture({
      products: () => ({ ok: true, total: 10, items: [category] }),
    }).read(),
    /كرر/,
  );
  await assert.rejects(
    fixture({
      offers: () => ({
        ok: true,
        offers: [{ offer_id: "bad", name: "Bad", price_usd: null }],
      }),
    }).read(),
    /سعر/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    fixture().read({ signal: controller.signal }),
    (e) => e.name === "AbortError",
  );
  const during = new AbortController();
  await assert.rejects(
    fixture().read({ signal: during.signal, wait: async () => during.abort() }),
    (e) => e.name === "AbortError",
  );
});

test("per-region Steam gift editions remain distinct and an upstream 503 is never an empty list", async () => {
  const f = fixture({
    catalog: () => ({ ok: true, product_kinds: ["steam-gift"] }),
    products: () => ({
      ok: true,
      total: 1,
      items: [{ app_id: 12, name: "Game" }],
    }),
    offers: () => ({
      ok: true,
      offers: [
        { sub_id: 7, name: "Standard", region: "US", price_usd: 3 },
        { sub_id: 7, name: "Standard", region: "EU", price_usd: 4 },
      ],
    }),
  });
  const result = await f.read();
  assert.notEqual(result.products[0].externalId, result.products[1].externalId);
  await assert.rejects(
    fixture({
      offers: () => ({ ok: false, error: "service_unavailable" }),
    }).read(),
    /المورد/,
  );
});

test("game grid loads metadata before requesting offers", async () => {
  const f = fixture();
  const grid = await f.read({ preview: true, browse: { gamesFirst: true } });
  assert.equal(grid.browse.categories[0].name, "Pool");
  assert.equal(grid.browse.category, "");
  assert.deepEqual(grid.products, []);
  assert.ok(f.calls.every(url => !url.pathname.endsWith("/offers")));
  const details = await f.read({ preview: true, browse: { gamesFirst: true, category: "topups:pool" } });
  assert.equal(details.products[0].parentExternalId, "topups:pool");
});

test("selected game refresh shares cached catalog metadata, isolates outages and then recovers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stage6-partial-"));
  const store = createSourceStore(join(dir, "source.sqlite"), "a7".repeat(32));
  let now = Date.now();
  let phase = 0;
  const f = fixture({
    offers: url => {
      const pool = url.searchParams.get("id") === "pool";
      if (pool && phase === 1) throw Object.assign(new Error("upstream failed"), { statusCode: 503 });
      return { ok: true, offers: [{ offer_id: "small", name: "100 coins", price_usd: phase === 0 ? 2 : 3 }] };
    },
  });
  const catalogStore = createCatalogStore(store);
  const worker = createSupplierWorker(store, catalogStore, {
    now: () => now,
    reader: (config, key, resolver, options) =>
      readSource(config, key, resolver, { ...options, wait: async () => {}, jsonReader: f.reader }),
  });
  try {
    const configured = store.save({ ...source, apiKey: "test-key", syncEnabled: true,
      selectedIds: ["topups:pool", "topups:other"] });
    await worker.sync(configured.id);
    const first = catalogStore.getOffer(configured.id, "topups:pool:small:");
    const lastFull = catalogStore.status()[0].succeeded_at;
    f.calls.length = 0;
    now += 30000;
    phase++;
    const partial = await worker.sync(configured.id);
    assert.equal(partial.failedParents, 1);
    assert.equal(catalogStore.getOffer(configured.id, "topups:pool:small:").fetchedAt, first.fetchedAt);
    assert.equal(catalogStore.getOffer(configured.id, "topups:other:small:").price, 3);
    assert.equal(catalogStore.status()[0].succeeded_at, lastFull);
    assert.equal(catalogStore.syncRuns().get(configured.id).requests, 2);
    assert.deepEqual(f.calls.map(url => url.pathname.split("/").pop()), ["offers", "offers"]);
    assert.equal(catalogStore.catalog(50, now).flatMap(group => group.offers).find(item => item.game === "Pool").eligible, false);
    now += 30000;
    phase++;
    await worker.sync(configured.id);
    assert.equal(catalogStore.getOffer(configured.id, "topups:pool:small:")._partialError, undefined);
    assert.equal(catalogStore.syncRuns().get(configured.id).outcome, "success");
  } finally {
    await worker.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
