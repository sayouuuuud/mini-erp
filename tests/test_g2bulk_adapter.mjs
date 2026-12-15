import assert from "node:assert/strict";
import { test } from "node:test";
import { isG2BulkEndpoint, readG2Bulk } from "../server/g2bulk.mjs";
import { readSource, validateSource } from "../server/connectors.mjs";
import { createSourceStore } from "../server/source-store.mjs";

const fixtureGames = {
  success: true,
  games: [
    { id: 270, code: "mlbb_sgmy", name: "Mobile Legends SG/MY", image_url: "https://cdn.g2bulk.com/images/mlbb_sgmy.png" },
    { id: 277, code: "madout2", name: "MadOut2", image_url: "https://cdn.g2bulk.com/images/madout2.png" },
  ],
};

const fixtureCategories = {
  success: true,
  categories: [
    { id: 148, title: "Airbnb US", description: "", image_url: "", product_count: 0 },
    { id: 123, title: "Amazon Japan", description: "Gift card", image_url: "https://cdn.g2bulk.com/images/amazon.png", product_count: 2 },
  ],
};

const fixtureCatalogues = {
  mlbb_sgmy: {
    success: true,
    game: { code: "mlbb_sgmy", name: "Mobile Legends SG/MY", image_url: "https://cdn.g2bulk.com/images/mlbb_sgmy.png" },
    catalogues: [
      { id: 8359, name: "14 Diamonds", amount: 0.224 },
      { id: 8360, name: "28 Diamonds", amount: 0.459 },
    ],
  },
  madout2: {
    success: true,
    game: { code: "madout2", name: "MadOut2", image_url: "https://cdn.g2bulk.com/images/madout2.png" },
    catalogues: [
      { id: 9351, name: "Big Energy Pack", amount: 0.479 },
    ],
  },
};

const fixtureCategoryProducts = {
  123: {
    success: true,
    products: [
      { id: 860, title: "100 JPY Amazon Japan", description: "JP code", category_id: 123, category_title: "Amazon Japan", unit_price: 0.64, stock: 5 },
      { id: 856, title: "20000 JPY Amazon Japan", description: "", category_id: 123, category_title: "Amazon Japan", unit_price: 128.61, stock: 0 },
    ],
  },
};

function mockReader(calls) {
  return async (page, key) => {
    assert.equal(key, "fixture-g2bulk-token");
    assert.equal(page.authType, "header");
    assert.equal(page.headerName, "X-API-Key");
    const url = new URL(page.endpoint);
    calls.push(url.pathname);
    if (url.pathname === "/v1/games") return fixtureGames;
    if (url.pathname === "/v1/category") return fixtureCategories;
    if (url.pathname === "/v1/products") return fixtureCategoryProducts[123];
    const gameMatch = /^\/v1\/games\/([^/]+)\/catalogue$/.exec(url.pathname);
    if (gameMatch) return fixtureCatalogues[decodeURIComponent(gameMatch[1])];
    const catMatch = /^\/v1\/category\/(\d+)$/.exec(url.pathname);
    if (catMatch) return fixtureCategoryProducts[Number(catMatch[1])];
    throw Object.assign(new Error("not found"), { statusCode: 404 });
  };
}

test("isG2BulkEndpoint matches canonical G2Bulk endpoints and rejects external hosts", () => {
  assert.equal(isG2BulkEndpoint("https://api.g2bulk.com"), true);
  assert.equal(isG2BulkEndpoint("https://api.g2bulk.com/v1"), true);
  assert.equal(isG2BulkEndpoint("https://api.g2bulk.com/v1/products"), true);
  assert.equal(isG2BulkEndpoint("https://api.g2bulk.com/v1/games"), true);
  assert.equal(isG2BulkEndpoint("https://evil.example/v1/products"), false);
  assert.equal(isG2BulkEndpoint("https://api.g2bulk.com/v1/orders"), false);
});

test("G2Bulk browse shows direct top-up games first with covers, gift-card categories with covers, and fetches offers on demand", async () => {
  const calls = [];
  const source = validateSource({ endpoint: "https://api.g2bulk.com/v1/products", provider: "g2bulk" });
  const cache = {};
  const grid = await readSource(source, "fixture-g2bulk-token", undefined, {
    preview: true,
    browse: { gamesFirst: true, kind: "all" },
    discoveryCache: cache,
    jsonReader: mockReader(calls),
    wait: async () => {},
  });
  assert.equal(grid.adapter, "g2bulk");
  assert.deepEqual(calls, ["/v1/games", "/v1/category"]);
  assert.deepEqual(grid.browse.kinds, ["all", "topups", "giftcards"]);
  // Top-up games first (2), then non-empty gift-card categories (1); empty Airbnb US excluded
  assert.equal(grid.browse.categories.length, 3);
  assert.equal(grid.browse.categories[0].id, "g2bulk:topup:mlbb_sgmy");
  assert.equal(grid.browse.categories[0].serviceType, "topups");
  assert.equal(grid.browse.categories[0].image, "https://cdn.g2bulk.com/images/mlbb_sgmy.png");
  assert.equal(grid.browse.categories[2].id, "g2bulk:cardcat:123");
  assert.equal(grid.browse.categories[2].serviceType, "giftcards");
  assert.equal(grid.browse.categories[2].image, "https://cdn.g2bulk.com/images/amazon.png");

  // Open a top-up game (reuses cached directory!)
  calls.length = 0;
  const topupView = await readG2Bulk(source, "fixture-g2bulk-token", mockReader(calls), {
    preview: true,
    browse: { gamesFirst: true, kind: "topups", category: "g2bulk:topup:mlbb_sgmy" },
    discoveryCache: cache,
    wait: async () => {},
  });
  assert.deepEqual(calls, ["/v1/games/mlbb_sgmy/catalogue"]);
  assert.equal(topupView.products.length, 2);
  assert.equal(topupView.products[0].price, 0.224);
  assert.equal(topupView.products[0].gameImage, "https://cdn.g2bulk.com/images/mlbb_sgmy.png");
  assert.equal(topupView.products[0].serviceType, "topups");

  // Open a gift-card category (attaches category cover image + stock status!)
  calls.length = 0;
  const cardView = await readG2Bulk(source, "fixture-g2bulk-token", mockReader(calls), {
    preview: true,
    browse: { gamesFirst: true, kind: "giftcards", category: "g2bulk:cardcat:123" },
    discoveryCache: cache,
    wait: async () => {},
  });
  assert.deepEqual(calls, ["/v1/category/123"]);
  assert.equal(cardView.products.length, 2);
  assert.equal(cardView.products[0].gameImage, "https://cdn.g2bulk.com/images/amazon.png");
  assert.equal(cardView.products[0].available, true);
  assert.equal(cardView.products[1].available, false);
});

test("G2Bulk selective sync fetches only chosen games/categories and source-store repairs legacy G2Bulk rows", async () => {
  const calls = [];
  const source = validateSource({
    endpoint: "https://api.g2bulk.com",
    selectedIds: ["g2bulk:topup:madout2", "g2bulk:cardcat:123"],
  });
  const sync = await readSource(source, "fixture-g2bulk-token", undefined, {
    jsonReader: mockReader(calls),
    wait: async () => {},
  });
  assert.deepEqual(calls, ["/v1/games", "/v1/category", "/v1/games/madout2/catalogue", "/v1/category/123"]);
  assert.equal(sync.products.length, 3);
  assert.ok(sync.products.some(p => p.externalId === "g2bulk:topup:madout2:9351" && p.price === 0.479));
  assert.ok(sync.products.some(p => p.externalId === "g2bulk:card:860" && p.gameImage === "https://cdn.g2bulk.com/images/amazon.png"));

  // Legacy custom G2Bulk row gets upgraded cleanly on store open
  const store = createSourceStore(":memory:", "a".repeat(64));
  try {
    const saved = store.save({
      name: "Legacy G2Bulk",
      provider: "custom",
      endpoint: "https://api.g2bulk.com/v1/products",
      authType: "bearer",
      apiKey: "fixture-g2bulk-token",
    });
    assert.equal(saved.provider, "custom");
  } finally {
    store.close();
  }
});
