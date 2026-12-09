import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { readSource, validateSource } from "../server/connectors.mjs";
import {
  clearReloadlyTokenCache,
  expandReloadlyProduct,
  isReloadlyEndpoint,
} from "../server/reloadly.mjs";
import { createSourceStore } from "../server/source-store.mjs";
import { createCatalogStore } from "../server/catalog-store.mjs";
import { createSupplierWorker } from "../server/supplier-worker.mjs";
import { buildErpCatalog, createErpCatalogWriter } from "../server/erp-catalog.mjs";
import { createApp } from "../server/http.mjs";

test("Reloadly adapter authenticates via OAuth2, expands fixed denominations with discount/fee, supports browse and selective sync", async () => {
  clearReloadlyTokenCache();
  assert.equal(isReloadlyEndpoint("https://giftcards.reloadly.com"), true);
  assert.equal(isReloadlyEndpoint("https://giftcards-sandbox.reloadly.com/products"), true);
  assert.equal(isReloadlyEndpoint("https://evil.example/products"), false);

  const authCalls = [];
  const getCalls = [];
  const source = validateSource({
    name: "Reloadly Sandbox",
    provider: "reloadly",
    endpoint: "https://giftcards-sandbox.reloadly.com",
    authType: "oauth2",
    currency: "USD",
  });
  const key = JSON.stringify({ clientId: "cid-1", clientSecret: randomUUID() });
  const postReader = async (url, body) => {
    authCalls.push({ url, body });
    return { access_token: "tok-abc", expires_in: 3600 };
  };
  const jsonReader = async (url, headers) => {
    getCalls.push({ url, auth: headers.Authorization, accept: headers.Accept });
    if (url.includes("/products/55")) {
      return {
        productId: 55,
        productName: "Google Play US",
        status: "ACTIVE",
        senderCurrencyCode: "USD",
        recipientCurrencyCode: "USD",
        discountPercentage: 5,
        senderFee: 0.25,
        fixedRecipientDenominations: [10, 25],
        fixedSenderDenominations: [10, 25],
        country: { isoName: "US" },
        logoUrls: ["https://cdn.reloadly.com/gplay.png"],
      };
    }
    return {
      content: [
        {
          productId: 55,
          productName: "Google Play US",
          status: "ACTIVE",
          senderCurrencyCode: "USD",
          recipientCurrencyCode: "USD",
          discountPercentage: 5,
          senderFee: 0.25,
          fixedRecipientDenominations: [10, 25],
          fixedSenderDenominations: [10, 25],
          country: { isoName: "US" },
          logoUrls: ["https://cdn.reloadly.com/gplay.png"],
        },
      ],
      totalPages: 2,
      totalElements: 15,
      last: false,
    };
  };

  const preview = await readSource(source, key, undefined, {
    preview: true,
    browse: { search: "Google", offset: 1 },
    postReader,
    jsonReader,
  });
  assert.equal(preview.adapter, "reloadly");
  assert.equal(authCalls.length, 1);
  assert.equal(authCalls[0].body.audience, "https://giftcards-sandbox.reloadly.com");
  assert.equal(preview.products.length, 2);
  assert.equal(preview.products[0].externalId, "reloadly:55:10");
  assert.equal(preview.products[0].price, 9.75); // 10 * 0.95 + 0.25
  assert.equal(preview.page.next, 2);
  assert.equal(getCalls[0].accept, "application/com.reloadly.giftcards-v1+json");

  // Selective sync reuses cached OAuth token and fetches only product 55
  const synced = await readSource(
    { ...source, selectedIds: ["reloadly:55:10"] },
    key,
    undefined,
    { preview: false, postReader, jsonReader, wait: async () => {} },
  );
  assert.equal(authCalls.length, 1, "reuses cached OAuth token");
  assert.equal(synced.products.length, 1);
  assert.equal(synced.products[0].externalId, "reloadly:55:10");

  // Range denomination fallback works cleanly
  const rangeOffers = expandReloadlyProduct({
    productId: 77,
    productName: "Custom Card",
    senderCurrencyCode: "USD",
    minSenderDenomination: 5,
    maxSenderDenomination: 100,
    status: "ACTIVE",
  });
  assert.equal(rangeOffers.length, 1);
  assert.equal(rangeOffers[0].externalId, "reloadly:77:range");
});

test("interactive import places products in existing or custom ERP tree, preserves earlier imports, and DELETE removes source cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "erp-import-"));
  const store = createSourceStore(join(dir, "sources.sqlite"), "ab".repeat(32));
  const catalog = createCatalogStore(store);
  const worker = createSupplierWorker(store, catalog, {
    reader: async () => ({ products: [] }),
  });

  let storedTree = [
    {
      id: "game_pubg",
      name: "PUBG Mobile",
      sections: [
        { id: "sec_global", gameId: "game_pubg", name: "شحن عالمي", productsCount: 1, isActive: true },
      ],
      products: [
        { id: "manual_1", gameId: "game_pubg", sectionId: "sec_global", name: "Manual Keep", isActive: true },
      ],
      isActive: true,
    },
  ];
  let atomicCommits = 0;

  const erp = createErpCatalogWriter({
    url: "https://erp.example",
    key: "server-key",
    catalog,
    fetcher: async (url, options) => {
      if (url.includes("system_kv?select=")) {
        return Response.json([
          { key: "games_tree", value: storedTree },
          { key: "nzm_jkr_games_tree", value: storedTree },
          { key: "nzm_jkr_exchange_rate", value: { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 } },
          {
            key: "nzm_jkr_central_pricing_config_v3",
            value: {
              rateUSD_EGP: 50,
              manualFixedCostEGP: 5,
              defaultProfitMarginPercent: 10,
              cashbackPercent: 0,
              referralPercent: 0,
              reservePercent: 0,
              developmentPercent: 0,
              offersPercent: 0,
            },
          },
        ]);
      }
      if (url.includes("rpc/erp_supplier_catalog_commit")) {
        // Simulate v1 RPC rejecting changes outside supplier_unified_catalog
        return new Response(
          JSON.stringify({ message: "unrelated_catalog_changes_denied" }),
          { status: 400 },
        );
      }
      if (url.includes("rpc/erp_atomic_commit")) {
        atomicCommits++;
        const payload = JSON.parse(options.body);
        storedTree = payload.p_changes[0].after;
        return Response.json({ ok: true });
      }
      return Response.json({ ok: true });
    },
  });

  const app = createApp({
    store,
    catalog,
    worker,
    erp,
    supabaseUrl: "https://erp.example",
    supabaseKey: "public-key",
    fetcher: async () => Response.json({ id: "owner", role: "admin", isActive: true }),
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const base = `http://127.0.0.1:${app.address().port}`;
  const headers = {
    Authorization: "Bearer admin-jwt",
    "Content-Type": "application/json",
  };

  try {
    // 1. Check GET /api/sources/tree returns existing ERP tree
    const treeRes = await (await fetch(`${base}/api/sources/tree`, { headers })).json();
    assert.equal(treeRes.games.length, 1);
    assert.equal(treeRes.games[0].id, "game_pubg");

    // 2. Save Bulkepin source
    const saved = await (
      await fetch(`${base}/api/sources`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bulkepin",
          provider: "bulkepin",
          endpoint: "https://bulkepin.com/api/public/v1",
          authType: "bearer",
          apiKey: "secret-key",
          currency: "USD",
        }),
      })
    ).json();
    const id = saved.source.id;

    // 3. Import 1 offer into EXISTING game_pubg / sec_global
    const imp1 = await (
      await fetch(`${base}/api/sources/${id}/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          offers: [
            {
              externalId: "topups:pubg:60uc:",
              parentExternalId: "topups:pubg",
              name: "PUBG — 60 UC",
              price: 1,
              currency: "USD",
              game: "PUBG Mobile",
              variant: "60 UC",
              region: "GLOBAL",
              serviceType: "topups",
            },
          ],
          placement: {
            mode: "existing",
            gameId: "game_pubg",
            gameName: "PUBG Mobile",
            sectionId: "sec_global",
            sectionName: "شحن عالمي",
          },
          enableSync: true,
        }),
      })
    ).json();
    assert.equal(imp1.ok, true);
    assert.equal(imp1.importedCount, 1);
    assert.equal(atomicCommits, 1);
    const pubgGame = storedTree.find((g) => g.id === "game_pubg");
    assert.equal(pubgGame.products.length, 2, "preserves manual product + adds imported supplier product");
    assert.equal(pubgGame.products[0].id, "manual_1");
    assert.equal(pubgGame.products[1].calculatedPriceEGP, 60); // 1 * 50 * 1.1 + 5

    // 4. Import a second offer into a NEW CUSTOM game/tree
    const imp2 = await (
      await fetch(`${base}/api/sources/${id}/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          offers: [
            {
              externalId: "giftcards:gplay:10:",
              parentExternalId: "giftcards:gplay",
              name: "Google Play — $10",
              price: 9.5,
              currency: "USD",
              game: "Google Play",
              variant: "$10",
              region: "US",
              serviceType: "giftcards",
            },
          ],
          placement: {
            mode: "new",
            gameName: "بطاقات جوجل المخصصة",
            sectionName: "فئة أمريكية",
          },
          enableSync: true,
        }),
      })
    ).json();
    assert.equal(imp2.ok, true);
    const customGame = storedTree.find((g) => g.name === "بطاقات جوجل المخصصة");
    assert.ok(customGame, "created custom game in ERP tree");
    assert.ok(customGame.id.startsWith("supplier_game_"));
    assert.equal(customGame.products.length, 1);
    // First imported product in game_pubg must still be active!
    assert.equal(storedTree.find((g) => g.id === "game_pubg").products[1].isActive, true);

    // 5. DELETE /api/sources/:id deletes source and disables its ERP products cleanly
    const del = await (
      await fetch(`${base}/api/sources/${id}`, { method: "DELETE", headers })
    ).json();
    assert.equal(del.ok, true);
    assert.equal(del.sources.length, 0);
    assert.equal(storedTree.find((g) => g.id === "game_pubg").products[1].isActive, false);
    assert.equal(storedTree.find((g) => g.id === "game_pubg").products[0].isActive, true);
  } finally {
    await new Promise((resolve) => app.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildErpCatalog handles moving a product to a custom section without touching manual products", () => {
  const tree = [
    {
      id: "g1",
      name: "Existing Game",
      sections: [{ id: "s1", gameId: "g1", name: "Main", productsCount: 1, isActive: true }],
      products: [{ id: "m1", gameId: "g1", sectionId: "s1", name: "Manual", isActive: true }],
      isActive: true,
    },
  ];
  const groups = [
    {
      id: "grp1",
      name: "Supplier Pack",
      placement: {
        gameId: "g1",
        gameName: "Existing Game",
        sectionId: "supplier_sec_1",
        sectionName: "قسم موردين",
      },
      best: {
        usdPrice: 2,
        sourceId: "src1",
        sourceName: "Bulkepin",
        externalId: "e1",
        fetchedAt: new Date().toISOString(),
      },
    },
  ];
  const next = buildErpCatalog(tree, groups, {
    rateUSD_EGP: 50,
    manualFixedCostEGP: 5,
    defaultProfitMarginPercent: 10,
    cashbackPercent: 0,
    referralPercent: 0,
    reservePercent: 0,
    developmentPercent: 0,
    offersPercent: 0,
  });
  assert.equal(next.length, 1);
  assert.equal(next[0].sections.length, 2);
  assert.equal(next[0].sections[1].id, "supplier_sec_1");
  assert.equal(next[0].sections[1].productsCount, 1);
  assert.equal(next[0].products.length, 2);
  assert.equal(next[0].products[0].id, "m1");
  assert.equal(next[0].products[1].calculatedPriceEGP, 115);
});

test("supports importing whole games (categories), whole service kinds, and full catalog with auto_by_game placement", async () => {
  const dir = mkdtempSync(join(tmpdir(), "erp-bulk-import-"));
  const store = createSourceStore(join(dir, "sources.sqlite"), "ab".repeat(32));
  const catalog = createCatalogStore(store);

  const mockCatalog = [
    {
      externalId: "topups:pubg:60:",
      parentExternalId: "topups:pubg",
      name: "PUBG Mobile — 60 UC",
      price: 1,
      currency: "USD",
      game: "PUBG Mobile",
      variant: "60 UC",
      region: "GLOBAL",
      serviceType: "topups",
    },
    {
      externalId: "topups:pubg:325:",
      parentExternalId: "topups:pubg",
      name: "PUBG Mobile — 325 UC",
      price: 4.8,
      currency: "USD",
      game: "PUBG Mobile",
      variant: "325 UC",
      region: "GLOBAL",
      serviceType: "topups",
    },
    {
      externalId: "topups:freefire:100:",
      parentExternalId: "topups:freefire",
      name: "Free Fire — 100 Diamonds",
      price: 0.9,
      currency: "USD",
      game: "Free Fire",
      variant: "100 Diamonds",
      region: "GLOBAL",
      serviceType: "topups",
    },
    {
      externalId: "giftcards:itunes:10:",
      parentExternalId: "giftcards:itunes",
      name: "iTunes US — $10",
      price: 9.7,
      currency: "USD",
      game: "iTunes US",
      variant: "$10",
      region: "US",
      serviceType: "giftcards",
    },
  ];

  const worker = createSupplierWorker(store, catalog, {
    reader: async (src) => {
      const selected = src.selectedIds;
      const filtered =
        selected === null
          ? mockCatalog
          : mockCatalog.filter(
              (p) =>
                selected.includes(p.externalId) ||
                selected.includes(p.parentExternalId) ||
                selected.includes(`${p.serviceType}:*`),
            );
      return { products: filtered };
    },
  });

  let storedTree = [];
  const erp = createErpCatalogWriter({
    url: "https://erp.example",
    key: "server-key",
    catalog,
    fetcher: async (url, options) => {
      if (url.includes("system_kv?select=")) {
        return Response.json([
          { key: "games_tree", value: storedTree },
          { key: "nzm_jkr_games_tree", value: storedTree },
          { key: "nzm_jkr_exchange_rate", value: { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 } },
          {
            key: "nzm_jkr_central_pricing_config_v3",
            value: {
              rateUSD_EGP: 50,
              manualFixedCostEGP: 5,
              defaultProfitMarginPercent: 10,
              cashbackPercent: 0,
              referralPercent: 0,
              reservePercent: 0,
              developmentPercent: 0,
              offersPercent: 0,
            },
          },
        ]);
      }
      if (url.includes("rpc/erp_supplier_catalog_commit")) {
        return new Response(JSON.stringify({ message: "unrelated_catalog_changes_denied" }), {
          status: 400,
        });
      }
      if (url.includes("rpc/erp_atomic_commit")) {
        storedTree = JSON.parse(options.body).p_changes[0].after;
        return Response.json({ ok: true });
      }
      return Response.json({ ok: true });
    },
  });

  const app = createApp({
    store,
    catalog,
    worker,
    erp,
    supabaseUrl: "https://erp.example",
    supabaseKey: "public-key",
    fetcher: async () => Response.json({ id: "owner", role: "admin", isActive: true }),
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const base = `http://127.0.0.1:${app.address().port}`;
  const headers = {
    Authorization: "Bearer admin-jwt",
    "Content-Type": "application/json",
  };

  try {
    const saved = await (
      await fetch(`${base}/api/sources`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Bulkepin",
          provider: "bulkepin",
          endpoint: "https://bulkepin.com/api/public/v1",
          authType: "bearer",
          apiKey: "secret-key",
          currency: "USD",
        }),
      })
    ).json();
    const id = saved.source.id;

    // 1. Import whole game (PUBG Mobile) using categories[] and auto_by_game placement
    const catImp = await (
      await fetch(`${base}/api/sources/${id}/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          categories: [{ id: "topups:pubg", name: "PUBG Mobile" }],
          placement: { mode: "auto_by_game" },
        }),
      })
    ).json();
    assert.equal(catImp.ok, true);
    assert.equal(catImp.importedCount, 2, "imports both PUBG offers automatically");
    const pubgTree = storedTree.find((g) => g.name === "PUBG Mobile");
    assert.ok(pubgTree, "created PUBG Mobile game automatically");
    assert.equal(pubgTree.products.length, 2);

    // 2. Import whole kind ("giftcards")
    const kindImp = await (
      await fetch(`${base}/api/sources/${id}/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          importKind: "giftcards",
          placement: { mode: "auto_by_game" },
        }),
      })
    ).json();
    assert.equal(kindImp.ok, true);
    assert.equal(kindImp.importedCount, 3, "now includes PUBG (2) + iTunes (1)");
    assert.ok(storedTree.find((g) => g.name === "iTunes US"), "created iTunes US game");

    // 3. Import ALL services/products once (importAll: true)
    const allImp = await (
      await fetch(`${base}/api/sources/${id}/import`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          importAll: true,
          placement: { mode: "auto_by_game" },
        }),
      })
    ).json();
    assert.equal(allImp.ok, true);
    assert.equal(allImp.importedCount, 4, "imports all 4 products across all kinds");
    assert.equal(allImp.source.selectedIds, null, "selectedIds becomes null for full catalog");
    assert.ok(storedTree.find((g) => g.name === "Free Fire"), "created Free Fire game");
  } finally {
    await worker.stop();
    await new Promise((resolve) => app.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
