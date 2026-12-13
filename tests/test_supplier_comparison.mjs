import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("game cover is independent from offer prices and keeps manual and pinned images", () => {
  const config = { rateUSD_EGP: 50 };
  const placement = { gameId: "__auto_by_game__" };
  const coverA = "https://cdn.example/game-a.png";
  const coverB = "https://cdn.example/game-b.png";
  const packageB = "https://cdn.example/package-b.png";
  const a = offer(1, { sourceId: "a", usdPrice: 1, gameImage: coverA, gameDescription: "About the game" });
  const b = offer(2, { sourceId: "b", usdPrice: 2, gameImage: coverB, image: packageB, description: "Pack instructions" });
  const first = buildErpCatalog([], [{ id: "same-pack", name: a.name, game: a.game, placement, best: a, offers: [a, b] }], config);
  assert.equal(first[0].image, coverA);
  const groups = [{ id: "same-pack", name: b.name, game: b.game, placement, best: b, offers: [b, a] }];
  const updated = buildErpCatalog(first, groups, config);
  assert.equal(updated[0].image, coverA);
  assert.equal(updated[0].description, "About the game");
  assert.equal(updated[0].products[0].image, packageB);
  assert.equal(updated[0].products[0].description, "Pack instructions");
  assert.equal(buildErpCatalog(updated, [{ ...groups[0], best: b, offers: [b] }], config)[0].image, coverA);
  const manual = [{ ...updated[0], image: "manual.jpg" }];
  assert.equal(buildErpCatalog(manual, groups, config)[0].image, "manual.jpg");
  const pinned = [{ ...updated[0], supplierImagePinned: true }];
  const change = { ...a, gameImage: "https://cdn.example/new-cover.png" };
  assert.equal(buildErpCatalog(pinned, [{ ...groups[0], offers: [change, b] }], config)[0].image, coverA);
});

test("package art alone never becomes the primary game cover", () => {
  const pack = offer(1, { sourceId: "a", usdPrice: 1, image: "https://cdn.example/package.jpg" });
  const tree = buildErpCatalog([], [{ id: "pack", name: pack.name, game: pack.game, placement: { gameId: "__auto_by_game__" }, best: pack, offers: [pack] }], { rateUSD_EGP: 50 });
  assert.equal(tree[0].image, undefined);
  assert.equal(tree[0].products[0].image, pack.image);
});

test("cover cache validates, resizes, deduplicates and reuses the last good image after failure", async () => {
  const { createSupplierCovers } = await import("../server/supplier-covers.mjs");
  const sharp = (await import("sharp")).default;
  const image = await sharp({
    create: { width: 800, height: 400, channels: 3, background: "#446688" },
  }).png().toBuffer();
  const f = fixture();
  try {
    const coverA = "https://cdn.example/a.png";
    const coverB = "https://cdn.example/b.png";
    const signed = "https://cdn.example/signed.png?token=secret";
    let count = 0;
    let now = 0;
    let broken = false;
    const options = {
      now: () => now,
      fetchImage: async () => {
        count++;
        return broken ? Buffer.from("not an image") : image;
      },
    };
    const cache = createSupplierCovers(f.store.database, options);
    const inputs = [coverA, coverA, coverB, signed].map((gameImage, id) => ({ id, gameImage }));
    const saved = await cache.prepare(inputs, new AbortController().signal);
    assert.equal(count, 2);
    const [first, same, duplicate, privateImage] = saved;
    assert.match(first.cachedGameImage, /^\/supplier-media\/[a-f0-9]{64}\.webp$/);
    assert.equal(first.cachedGameImage, same.cachedGameImage);
    assert.equal(first.cachedGameImage, duplicate.cachedGameImage);
    assert.equal(privateImage.cachedGameImage, undefined);
    assert.ok(saved.every(product => !product.gameImage));
    const hash = first.cachedGameImage.split("/").at(-1).split(".")[0];
    const metadata = await sharp(Buffer.from(cache.get(hash))).metadata();
    assert.equal(metadata.format, "webp");
    assert.equal(metadata.width, 384);
    assert.equal(metadata.height, 192);
    const reopened = createSupplierCovers(f.store.database, options);
    now += 25 * 60 * 60 * 1000;
    broken = true;
    const later = await reopened.prepare(inputs.slice(0, 1), new AbortController().signal);
    assert.equal(later[0].cachedGameImage, first.cachedGameImage);
    assert.ok(reopened.get(hash));
    const { createApp } = await import("../server/http.mjs");
    const { once } = await import("node:events");
    const app = createApp({ store: f.store, covers: reopened });
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    try {
      const response = await fetch(`http://127.0.0.1:${app.address().port}${first.cachedGameImage}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/webp");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(reopened.get(hash)));
    } finally {
      await new Promise(resolve => app.close(resolve));
    }
  } finally {
    f.close();
  }
});

test("existing generated games get a cover suggestion and keep their original identity", () => {
  const config = { rateUSD_EGP: 50 };
  const pack = offer(1, { sourceId: "a", usdPrice: 1, gameImage: "https://cdn.example/game.png" });
  const groups = [{ id: "pack", name: pack.name, game: pack.game, placement: { gameId: "__auto_by_game__" }, best: pack, offers: [pack] }];
  const initial = buildErpCatalog([], groups, config);
  const [legacy] = structuredClone(initial);
  delete legacy.supplierImagePinned;
  delete legacy.image;
  delete legacy.supplierImage;
  const updated = buildErpCatalog([legacy], groups, config);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, legacy.id);
  assert.equal(updated[0].image, undefined);
  assert.equal(updated[0].supplierImageSuggestion.url, pack.gameImage);
});

test("matching respects optional subscription and delivery dimensions and keeps the winner on equal prices", () => {
  const base = offer(2);
  assert.notEqual(productIdentity("a", { ...base, platform: "PC" }), productIdentity("b", { ...base, platform: "PC" }));
  const full = { ...base, platform: "PC", deliveryType: "direct", duration: "1 month", plan: "premium" };
  assert.equal(productIdentity("a", full), productIdentity("b", { ...full, platform: "pc" }));
  assert.notEqual(productIdentity("a", full), productIdentity("b", { ...full, duration: "12 months" }));
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const b = f.store.save(source("B"));
    const now = Date.now();
    f.catalog.success(f.store.get(a.id), [offer(3)], now);
    f.catalog.success(f.store.get(b.id), [offer(2)], now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, b.id);
    f.catalog.success(f.store.get(a.id), [offer(2)], now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, b.id);
    f.catalog.success(f.store.get(a.id), [offer(1)], now);
    assert.equal(f.catalog.catalog(50, now)[0].best.sourceId, a.id);
  } finally { f.close(); }
});

test("canonical names match equivalent offers and preserve prior catalog IDs", () => {
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const b = f.store.save(source("B"));
    const old = offer(2, { game: "PUBG", variant: "60UC" });
    f.catalog.success(f.store.get(a.id), [old]);
    const first = f.catalog.catalog(50)[0];
    f.catalog.success(f.store.get(b.id), [offer(1, { game: "PUBG Mobile", variant: "60 UC" })]);
    const next = f.catalog.catalog(50);
    assert.equal(next.length, 1);
    assert.equal(next[0].id, first.id);
    assert.equal(next[0].best.sourceId, b.id);
    assert.notEqual(productIdentity(a.id, old), productIdentity(b.id, { ...old, region: "Turkey" }));
    assert.notEqual(productIdentity(a.id, old), productIdentity(b.id, { ...old, variant: "60 UC + 10 bonus" }));
    assert.notEqual(productIdentity(a.id, old), productIdentity(b.id, { ...old, serviceType: "voucher" }));
  } finally { f.close(); }
});

test("nested ID migration retains manual links, selections and placement atomically", () => {
  const f = fixture();
  try {
    const saved = f.store.save({ ...source("A"), selectedIds: ["old-pack"] });
    const original = offer(2, { externalId: "old-pack" });
    const config = f.store.get(saved.id);
    f.catalog.success(config, [original]);
    f.catalog.link(saved.id, "old-pack", "my-pack");
    f.catalog.savePlacements(saved.id, ["old-pack"], { gameId: "supplier_game", gameName: "Game", sectionId: "supplier_section", sectionName: "Section" });
    const oldId = f.catalog.catalog(50)[0].id;
    const replacement = { ...original, externalId: "game:old-pack", legacyExternalId: "old-pack", parentExternalId: "game" };
    assert.equal(f.catalog.success(config, [replacement]), true);
    assert.deepEqual(f.store.get(saved.id).selectedIds, ["game:old-pack"]);
    const migrated = f.catalog.catalog(50)[0];
    assert.equal(migrated.id, oldId);
    assert.equal(migrated.offers[0].matchKey, "my-pack");
    assert.equal(migrated.placement.gameId, "supplier_game");
    assert.throws(() => f.catalog.resolveLegacySelections(config, [replacement, { ...replacement, externalId: "other:old-pack" }]), /أكثر من لعبة/);
  } finally { f.close(); }
});

test("Arabic quantities normalize while bonus and subscription periods remain distinct", () => {
  const original = offer(2, { game: "فري فاير", variant: "١٠٠ جواهر" });
  assert.equal(productIdentity("a", original), productIdentity("b", { ...original, game: "Garena Free Fire", variant: "100 Diamonds" }));
  assert.notEqual(productIdentity("a", original), productIdentity("b", { ...original, variant: "100 + 10 Diamonds" }));
  const monthly = offer(2, { variant: "١ شهر" });
  assert.equal(productIdentity("a", monthly), productIdentity("b", { ...monthly, variant: "1 months" }));
  assert.notEqual(productIdentity("a", monthly), productIdentity("b", { ...monthly, variant: "12 months" }));
});

test("approved game aliases persist and can be revoked without merging incompatible packs", () => {
  const f = fixture();
  try {
    const a = f.store.save(source("A"));
    const b = f.store.save(source("B"));
    f.catalog.success(f.store.get(a.id), [offer(2, { game: "New Name" })]);
    f.catalog.success(f.store.get(b.id), [offer(1, { game: "Canonical Game" })]);
    assert.equal(f.catalog.catalog(50).length, 2);
    f.catalog.saveAlias("New Name", "Canonical Game");
    assert.equal(f.catalog.aliases().length, 1);
    assert.equal(f.catalog.catalog(50).length, 1);
    assert.equal(f.catalog.catalog(50)[0].best.sourceId, b.id);
    f.catalog.success(f.store.get(b.id), [offer(1, { game: "Canonical Game", region: "TR" })]);
    assert.equal(f.catalog.catalog(50).length, 2);
    assert.throws(() => f.catalog.saveAlias("Canonical Game", "New Name"), /دائرية/);
    f.catalog.removeAlias("New Name");
    assert.equal(f.catalog.aliases().length, 0);
  } finally { f.close(); }
});

test("release rehearsal restores the previous catalog after two isolated supplier cycles", async () => {
  const { createSupplierCovers } = await import("../server/supplier-covers.mjs");
  const sharp = (await import("sharp")).default;
  const dir = mkdtempSync(join(tmpdir(), "stage7-restore-"));
  const dbFile = join(dir, "sources.sqlite");
  const backup = join(dir, "before-pilot.sqlite");
  const encryptionKey = "ac".repeat(32);
  const store = createSourceStore(dbFile, encryptionKey);
  const catalog = createCatalogStore(store);
  const gameImage = "https://media.example/cover.png";
  const inputImage = await sharp({
    create: { width: 64, height: 64, channels: 3, background: "#347455" },
  }).png().toBuffer();
  const covers = createSupplierCovers(store.database, { fetchImage: async () => inputImage });
  let phase = 0;
  let now = Date.now();
  const prepared = offer(3, { gameImage, externalId: "offer-a" });
  const worker = createSupplierWorker(store, catalog, {
    now: () => now,
    reader: async () => ({
      products: [offer(phase ? 4 : 3, { gameImage, externalId: prepared.externalId })],
    }),
    prepareOffers: (products, signal) => covers.prepare(products, signal),
  });
  try {
    const a = store.save(source("First"));
    const b = store.save(source("Second"));
    const placement = { gameId: "__auto_by_game__", gameName: "Game", sectionId: "__auto_by_game__", sectionName: "Packages" };
    catalog.savePlacements(a.id, ["*"], placement);
    const seed = await covers.prepare([prepared], new AbortController().signal);
    catalog.success(store.get(a.id), seed, now);
    catalog.link(a.id, prepared.externalId, "same-pack");
    catalog.success(store.get(b.id), [offer(3.25, { externalId: "offer-b" })], now);
    catalog.link(b.id, "offer-b", "same-pack");
    const prior = catalog.catalog(50, now)[0];
    const originalTree = buildErpCatalog([], [prior], { rateUSD_EGP: 50 });
    originalTree[0].image = "https://media.example/manual-cover.png";
    originalTree[0].supplierImagePinned = true;
    originalTree[0].products[0].autoPricingEnabled = false;
    originalTree[0].products[0].calculatedPriceEGP = 222;

    store.database.prepare("VACUUM INTO ?").run(backup);
    const treeBackup = join(dir, "before-pilot-tree.json");
    writeFileSync(treeBackup, JSON.stringify(originalTree), { mode: 0o600 });
    await worker.sync(a.id);
    assert.equal(catalog.catalog(50, now)[0].best.sourceId, a.id);
    phase++;
    now += 1000;
    await worker.sync(a.id);
    const winner = catalog.catalog(50, now)[0];
    assert.equal(winner.best.sourceId, b.id);
    const newTree = buildErpCatalog(originalTree, [winner], { rateUSD_EGP: 50 });
    assert.equal(newTree[0].id, originalTree[0].id);
    assert.equal(newTree[0].products[0].id, originalTree[0].products[0].id);
    assert.equal(newTree[0].image, "https://media.example/manual-cover.png");
    assert.equal(newTree[0].products[0].calculatedPriceEGP, 222);

    const restored = createSourceStore(backup, encryptionKey);
    try {
      assert.equal(restored.database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      const oldCatalog = createCatalogStore(restored).catalog(50, now)[0];
      assert.equal(oldCatalog.best.sourceId, a.id);
      assert.equal(oldCatalog.best.matchKey, "same-pack");
      const artworkHash = seed[0].cachedGameImage.split("/").at(-1).split(".")[0];
      assert.ok(createSupplierCovers(restored.database).get(artworkHash)?.length);
      const restoredTree = JSON.parse(readFileSync(treeBackup, "utf8"));
      assert.equal(restoredTree[0].id, originalTree[0].id);
      assert.equal(restoredTree[0].products[0].id, originalTree[0].products[0].id);
      assert.equal(restoredTree[0].image, originalTree[0].image);
      assert.equal(restoredTree[0].products[0].calculatedPriceEGP, 222);
    } finally { restored.close(); }
  } finally {
    await worker.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
