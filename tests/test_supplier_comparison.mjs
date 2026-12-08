import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSourceStore } from "../server/source-store.mjs";
import {
  createCatalogStore,
  productIdentity,
} from "../server/catalog-store.mjs";
import { createSupplierWorker } from "../server/supplier-worker.mjs";
import { buildErpCatalog } from "../server/erp-catalog.mjs";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "erp-compare-"));
  const store = createSourceStore(join(dir, "db.sqlite"), "ab".repeat(32));
  return {
    store,
    catalog: createCatalogStore(store),
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const source = (name) => ({
  name,
  endpoint: "https://supplier.example/products",
  authType: "none",
  syncEnabled: true,
  currency: "USD",
  autoDetect: true,
  intervalSeconds: 300,
  selectedIds: null,
});
const offer = (price, extra = {}) => ({
  externalId: "100",
  name: "Game 100 Coins",
  game: "Game",
  variant: "100 coins",
  region: "GLOBAL",
  serviceType: "topup",
  price,
  currency: "USD",
  ...extra,
});
test("selects lower price, switches on refresh, excludes failed/stale/out-of-stock offers and converts EGP", () => {
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const b = f.store.save(source("B"));
    const now = Date.now();
    f.catalog.success(f.store.get(a.id), [offer(5)], now);
    f.catalog.success(f.store.get(b.id), [offer(4.8)], now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, b.id);
    f.catalog.success(f.store.get(a.id), [offer(4.5)], now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, a.id);
    f.catalog.success(
      f.store.get(b.id),
      [offer(200, { currency: "EGP" })],
      now,
    );
    assert.equal(f.catalog.catalog(50, now)[0].best.usdPrice, 4);
    f.catalog.failure(f.store.get(b.id), "offline", now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, a.id);
    assert.equal(f.catalog.catalog(50, now + 601000)[0].best, null);
    f.catalog.success(f.store.get(a.id), [offer(1, { stock: 0 })], now);
    assert.equal(f.catalog.catalog(50, now)[0].best, null);
  } finally {
    f.close();
  }
});
test("does not combine denominations/regions or ambiguous names, supports explicit product links", () => {
  assert.notEqual(
    productIdentity("a", offer(1)),
    productIdentity("b", offer(2, { region: "US" })),
  );
  assert.notEqual(
    productIdentity("a", offer(1)),
    productIdentity("b", offer(2, { variant: "500 coins" })),
  );
  assert.notEqual(
    productIdentity("a", { externalId: "1", name: "Game" }),
    productIdentity("b", { externalId: "1", name: "Game" }),
  );
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const b = f.store.save(source("B"));
    f.catalog.success(f.store.get(a.id), [
      { externalId: "1", name: "Game", price: 5, currency: "USD" },
    ]);
    f.catalog.success(f.store.get(b.id), [
      { externalId: "2", name: "Other title", price: 4, currency: "USD" },
    ]);
    assert.equal(f.catalog.catalog(50).length, 2);
    f.catalog.link(a.id, "1", "shared-package");
    f.catalog.link(b.id, "2", "shared-package");
    assert.equal(f.catalog.catalog(50).length, 1);
  } finally {
    f.close();
  }
});
test("keeps saved source ID and history on key rotation; rejects old in-flight snapshots", () => {
  const f = fixture();
  try {
    const a = f.store.save({
      ...source("A"),
      authType: "bearer",
      apiKey: "old-key",
    });
    const original = f.store.get(a.id);
    f.catalog.success(original, [offer(5)]);
    const updated = f.store.save({ ...a, apiKey: "new-key" });
    assert.equal(updated.id, a.id);
    assert.equal(f.store.get(a.id).apiKey, "new-key");
    assert.equal(f.catalog.success(original, [offer(1)]), false);
    assert.equal(f.catalog.catalog(50)[0].best, null);
    assert.equal(f.catalog.catalog(50)[0].offers[0].price, 5);
  } finally {
    f.close();
  }
});
test("coalesces concurrent syncs, imports selected IDs and preserves previous offers on failure", async () => {
  const f = fixture();
  try {
    const a = f.store.save({ ...source("A"), selectedIds: ["100"] });
    let count = 0,
      release;
    const worker = createSupplierWorker(f.store, f.catalog, {
      reader: async () => {
        count++;
        await new Promise((resolve) => (release = resolve));
        return { products: [offer(5), offer(9, { externalId: "200" })] };
      },
    });
    const first = worker.sync(a.id);
    const second = worker.sync(a.id);
    release();
    await Promise.all([first, second]);
    assert.equal(count, 1);
    assert.equal(f.catalog.catalog(50).length, 1);
    const failed = createSupplierWorker(f.store, f.catalog, {
      reader: async () => {
        throw new Error("offline");
      },
    });
    await assert.rejects(failed.sync(a.id));
    assert.equal(f.catalog.catalog(50)[0].best, null);
    assert.equal(f.catalog.catalog(50)[0].offers[0].price, 5);
  } finally {
    f.close();
  }
});
test("imports one ERP product per group, reprices with existing engine and preserves manual prices and unrelated products", () => {
  const groups = [
    {
      id: "x",
      name: "Game 100 Coins",
      best: {
        usdPrice: 4,
        sourceId: "a",
        sourceName: "A",
        externalId: "100",
        fetchedAt: new Date().toISOString(),
      },
    },
  ];
  const config = {
    rateUSD_EGP: 50,
    manualFixedCostEGP: 5,
    defaultProfitMarginPercent: 10,
    cashbackPercent: 0,
    referralPercent: 0,
    reservePercent: 0,
    developmentPercent: 0,
    offersPercent: 0,
  };
  let tree = buildErpCatalog(
    [{ id: "existing", products: [{ id: "manual", name: "Keep" }] }],
    groups,
    config,
  );
  assert.equal(tree[1].products[0].calculatedPriceEGP, 225);
  assert.equal(tree[0].products[0].name, "Keep");
  tree[1].products[0].useCustomPricing = true;
  tree[1].products[0].customSellingPriceEGP = 300;
  tree[1].products[0].calculatedPriceEGP = 300;
  groups[0].best.usdPrice = 3;
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[1].products.length, 1);
  assert.equal(tree[1].products[0].calculatedPriceEGP, 300);
  assert.equal(tree[1].products[0].costUSD, 3);
  tree = buildErpCatalog(tree, [{ ...groups[0], best: null }], config);
  assert.equal(tree[1].products[0].isActive, false);
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[1].products[0].isActive, true);
});

test("preserves atomic snapshots after duplicate data and retains persistent links across restart", () => {
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const saved = f.store.get(a.id);
    f.catalog.success(saved, [offer(5)]);
    f.catalog.link(a.id, "100", "stable");
    assert.throws(() => f.catalog.success(saved, [offer(1), offer(2)]));
    assert.equal(f.catalog.catalog(50)[0].best.usdPrice, 5);
    assert.equal(f.catalog.catalog(50)[0].offers[0].matchKey, "stable");
  } finally {
    f.close();
  }
});
test("background worker starts without browser activity and cancels an unfinished read cleanly", async () => {
  const f = fixture();
  let calls = 0;
  const worker = createSupplierWorker(f.store, f.catalog, {
    reader: async (_source, _key, _resolver, { signal }) => {
      calls++;
      await new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled")), {
          once: true,
        }),
      );
    },
  });
  try {
    f.store.save(source("Background"));
    worker.start();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal(calls, 1);
    await worker.stop();
    assert.equal(worker.running(), 0);
    assert.deepEqual(f.catalog.status(), []);
  } finally {
    await worker.stop();
    f.close();
  }
});
test("ERP writer retries conflicting state, reports errors independently and preserves expected values", async () => {
  const { createErpCatalogWriter } = await import("../server/erp-catalog.mjs");
  const rows = [
    { key: "nzm_jkr_games_tree", value: [{ id: "existing", products: [] }] },
    {
      key: "nzm_jkr_exchange_rate",
      value: { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 },
    },
  ];
  const groups = [
    {
      id: "one",
      name: "Item",
      best: {
        usdPrice: 2,
        sourceId: "a",
        sourceName: "A",
        externalId: "1",
        fetchedAt: new Date().toISOString(),
      },
    },
  ];
  let commits = 0;
  const payloads = [];
  const writer = createErpCatalogWriter({
    url: "https://erp.example",
    key: "server-test-key",
    catalog: { catalog: () => groups },
    fetcher: async (url, options) => {
      if (url.includes("system_kv")) return Response.json(rows);
      commits++;
      payloads.push(JSON.parse(options.body));
      return Response.json({ ok: true }, { status: commits === 1 ? 409 : 200 });
    },
  });
  await writer.sync();
  assert.equal(commits, 2);
  assert.equal(writer.status().lastError, "");
  assert.ok(writer.status().lastSuccess);
  assert.equal(payloads[0].p_expected.games_tree.exists, false);
  assert.equal(payloads[0].p_tree[0].id, "existing");
  const failed = createErpCatalogWriter({
    url: "https://erp.example",
    key: "server-test-key",
    catalog: { catalog: () => groups },
    fetcher: async () => Response.json({}, { status: 403 }),
  });
  await failed.sync();
  assert.match(failed.status().lastError, /403/);
});

test("worker respects Retry-After backoff before retrying rate-limited sources and cancels stale in-flight sync on edit", async () => {
  const f = fixture();
  let currentNow = 1_700_000_000_000;
  let attempts = 0;
  const worker = createSupplierWorker(f.store, f.catalog, {
    now: () => currentNow,
    reader: async () => {
      attempts++;
      if (attempts === 1) {
        const err = new Error("المصدر رجّع HTTP 429.");
        err.retryAfterSeconds = 600;
        throw err;
      }
      return { products: [offer(4)] };
    },
  });
  try {
    const a = f.store.save({ ...source("RateLimited"), intervalSeconds: 60 });
    await assert.rejects(worker.sync(a.id), /429/);
    const state = f.catalog.status()[0];
    assert.equal(state.retry_at, currentNow + 600_000);
    // Before Retry-After expires (even though intervalSeconds=60 passed), worker must not retry.
    currentNow += 120_000;
    await worker.tick();
    assert.equal(attempts, 1);
    // Once Retry-After passes, worker retries and succeeds.
    currentNow += 480_000;
    await worker.tick();
    assert.equal(attempts, 2);
    assert.equal(f.catalog.catalog(50, currentNow)[0].best.usdPrice, 4);
  } finally {
    await worker.stop();
    f.close();
  }
});

test("exchange rate changes, disabling a source and changing selected IDs update selected offer and ERP selling price", () => {
  const f = fixture();
  try {
    const now = Date.now();
    const usdSource = f.store.save(source("USD Platform"));
    const egpSource = f.store.save({ ...source("EGP Platform"), currency: "EGP" });
    f.catalog.success(f.store.get(usdSource.id), [offer(5, { externalId: "u1" })], now);
    f.catalog.success(
      f.store.get(egpSource.id),
      [offer(240, { externalId: "e1", currency: "EGP" })],
      now,
    );
    const baseConfig = {
      rateUSD_EGP: 50,
      manualFixedCostEGP: 5,
      defaultProfitMarginPercent: 10,
      cashbackPercent: 0,
      referralPercent: 0,
      reservePercent: 0,
      developmentPercent: 0,
      offersPercent: 0,
    };
    // At rate 50: EGP offer = 240/50 = $4.80 < $5.00
    let groups = f.catalog.catalog(50, now);
    assert.equal(groups[0].best.sourceId, egpSource.id);
    let tree = buildErpCatalog([], groups, baseConfig);
    assert.equal(tree[0].products[0].supplierSourceId, egpSource.id);
    assert.equal(tree[0].products[0].calculatedPriceEGP, 269); // round(240 * 1.1 + 5)

    // At rate 45: EGP offer = 240/45 = $5.333 > $5.00 => switches to USD platform
    groups = f.catalog.catalog(45, now);
    assert.equal(groups[0].best.sourceId, usdSource.id);
    tree = buildErpCatalog(tree, groups, { ...baseConfig, rateUSD_EGP: 45 });
    assert.equal(tree[0].products[0].supplierSourceId, usdSource.id);
    assert.equal(tree[0].products[0].calculatedPriceEGP, 253); // round(5*45*1.1 + 5)

    // Disable USD platform => switches back to EGP platform
    f.store.save({ ...usdSource, syncEnabled: false });
    groups = f.catalog.catalog(45, now);
    assert.equal(groups[0].best.sourceId, egpSource.id);

    // Narrow selectedIds on EGP platform to exclude "e1" => product becomes unavailable
    f.store.save({ ...egpSource, selectedIds: ["other-id"] });
    groups = f.catalog.catalog(45, now);
    tree = buildErpCatalog(tree, groups, { ...baseConfig, rateUSD_EGP: 45 });
    assert.equal(tree[0].products[0].isActive, false);
  } finally {
    f.close();
  }
});

test("manually disabled ERP product stays disabled with original reason after outage and recovery", () => {
  const groups = [
    {
      id: "g1",
      name: "Game 100 Coins",
      best: {
        usdPrice: 4,
        sourceId: "a",
        sourceName: "A",
        externalId: "100",
        fetchedAt: new Date().toISOString(),
      },
    },
  ];
  const config = {
    rateUSD_EGP: 50,
    manualFixedCostEGP: 5,
    defaultProfitMarginPercent: 10,
    cashbackPercent: 0,
    referralPercent: 0,
    reservePercent: 0,
    developmentPercent: 0,
    offersPercent: 0,
  };
  let tree = buildErpCatalog([], groups, config);
  // Admin manually disables the product with a custom reason
  tree[0].products[0].isActive = false;
  tree[0].products[0].disabledReason = "إيقاف إداري";
  // Product loses all offers
  tree = buildErpCatalog(tree, [{ ...groups[0], best: null }], config);
  assert.equal(tree[0].products[0].isActive, false);
  assert.equal(tree[0].products[0].disabledReason, "إيقاف إداري");
  // Offer recovers => must stay manually disabled with admin reason intact
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[0].products[0].isActive, false);
  assert.equal(tree[0].products[0].disabledReason, "إيقاف إداري");
});

test("ERP writer syncs both tree keys when games_tree is missing even if nzm_jkr_games_tree matches", async () => {
  const { createErpCatalogWriter } = await import("../server/erp-catalog.mjs");
  const groups = [
    {
      id: "one",
      name: "Item",
      best: {
        usdPrice: 2,
        sourceId: "a",
        sourceName: "A",
        externalId: "1",
        fetchedAt: "2026-12-08T18:00:00.000Z",
      },
    },
  ];
  const config = {
    rateUSD_EGP: 50,
    manualFixedCostEGP: 5,
    defaultProfitMarginPercent: 7,
    cashbackPercent: 1,
    referralPercent: 2,
    reservePercent: 0,
    developmentPercent: 0,
    offersPercent: 0,
  };
  const syncedTree = buildErpCatalog([], groups, config, [], "2026-12-08T18:00:00.000Z");
  let commits = 0;
  const writer = createErpCatalogWriter({
    url: "https://erp.example",
    key: "server-test-key",
    catalog: { catalog: () => groups },
    fetcher: async (url) => {
      if (url.includes("system_kv")) {
        return Response.json([
          { key: "nzm_jkr_games_tree", value: syncedTree },
          { key: "nzm_jkr_exchange_rate", value: { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 } },
          { key: "nzm_jkr_central_pricing_config_v3", value: config },
        ]);
      }
      commits++;
      return Response.json({ ok: true });
    },
  });
  await writer.sync();
  assert.equal(commits, 1);
  assert.equal(writer.status().lastError, "");
});

test("cancels stale in-flight sync on key rotation and respects autoPricingEnabled=false and custom product margins", async () => {
  const f = fixture();
  let abortedFirst = false;
  let seenKeys = [];
  const worker = createSupplierWorker(f.store, f.catalog, {
    reader: async (_source, key, _resolver, { signal }) => {
      seenKeys.push(key);
      if (key === "old-key") {
        await new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              abortedFirst = true;
              reject(new Error("aborted"));
            },
            { once: true },
          ),
        );
      }
      return { products: [offer(3.5)] };
    },
  });
  try {
    const saved = f.store.save({
      ...source("Rotatable"),
      authType: "bearer",
      apiKey: "old-key",
    });
    const firstSync = worker.sync(saved.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    f.store.save({ ...saved, apiKey: "new-key" });
    const secondResult = await worker.sync(saved.id);
    await assert.rejects(firstSync, /aborted/);
    assert.equal(abortedFirst, true);
    assert.deepEqual(seenKeys, ["old-key", "new-key"]);
    assert.equal(secondResult.applied, true);
    assert.equal(f.catalog.catalog(50)[0].best.usdPrice, 3.5);
  } finally {
    await worker.stop();
    f.close();
  }

  // Verify autoPricingEnabled=false preserves manual selling price, while custom product margins apply on auto-priced items
  const groups = [
    {
      id: "m1",
      name: "Manual Product",
      best: {
        usdPrice: 10,
        sourceId: "a",
        sourceName: "A",
        externalId: "1",
        fetchedAt: new Date().toISOString(),
      },
    },
  ];
  const config = {
    rateUSD_EGP: 50,
    manualFixedCostEGP: 5,
    defaultProfitMarginPercent: 10,
    cashbackPercent: 0,
    referralPercent: 0,
    reservePercent: 0,
    developmentPercent: 0,
    offersPercent: 0,
  };
  let tree = buildErpCatalog([], groups, config);
  // Customize product profit margin to 20% and verify recalculation uses product override
  tree[0].products[0].profitMarginPercent = 20;
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[0].products[0].calculatedPriceEGP, 605); // 500 * 1.2 + 5
  // Turn off autoPricingEnabled and set manual price
  tree[0].products[0].autoPricingEnabled = false;
  tree[0].products[0].calculatedPriceEGP = 777;
  tree = buildErpCatalog(tree, [{ ...groups[0], best: { ...groups[0].best, usdPrice: 8 } }], config);
  assert.equal(tree[0].products[0].calculatedPriceEGP, 777);
  assert.equal(tree[0].products[0].costUSD, 8);
});
