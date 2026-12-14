import assert from "node:assert/strict";
import { test } from "node:test";
import { readSource, validateSource } from "../server/connectors.mjs";
import { isEpinbyEndpoint } from "../server/epinby.mjs";
import { matchesSelectedId } from "../server/catalog-store.mjs";
import { buildErpCatalog } from "../server/erp-catalog.mjs";

const source = validateSource({ endpoint: "https://epinby.com/api/v1", selectedIds: null });
const rows = Array.from({ length: 151 }, (_, index) => {
  const id = index + 1;
  return {
    id, name: "Game " + id, type: id <= 100 ? "TOPUP" : "VOUCHER", image: "/storage/games/" + id + ".jpg",
    categories: [{ id: id * 10, name: "Section " + id, image: "/storage/categories/" + id + ".webp" }],
  };
});
const item = (id, gameId, price = "1.500") => ({
  id, game_id: gameId, category_id: gameId * 10, name: "Offer " + id, price, currency: "USD",
  stock_status: id % 2 ? "INFINITE" : "OUT_OF_STOCK", stock_count: 0,
});
function fixture({ failure, invalid = false } = {}) {
  const calls = [];
  const jsonReader = async (request, key) => {
    assert.equal(request.authType, "header");
    assert.equal(request.headerName, "X-API-KEY");
    assert.equal(key, "test-fixture-token");
    const url = new URL(request.endpoint);
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith("/games")) return { success: true, data: rows };
    const game = Number(url.searchParams.get("game_id"));
    const page = Number(url.searchParams.get("page"));
    if (game === failure) throw Object.assign(new Error("unavailable"), { statusCode: 500 });
    if (!game) return { success: true, data: [item(1001, 1), item(12001, 120),
      { ...item(17001, 0), category: "Standalone Vouchers", type: "VOUCHER", stock_status: "FINITE", stock_count: 4 }],
      meta: { current_page: page, last_page: 1, total: 3 } };
    const total = game === 1 ? 2 : 1;
    return { success: true, data: [item(game * 100 + page, game, invalid ? "wrong" : "1.500")],
      meta: { current_page: page, last_page: total, total } };
  };
  return { calls, run: (overrides = {}, options = {}) => readSource({ ...source, ...overrides },
    "test-fixture-token", undefined, { jsonReader, wait: async () => {}, ...options }) };
}

test("Epinby game cards include covers, sections, kind filtering and local paging", async () => {
  const { calls, run } = fixture();
  const discoveryCache = { now: 0 };
  const grid = await run({}, { preview: true, browse: { gamesFirst: true }, discoveryCache });
  assert.equal(grid.browse.total, 151);
  assert.equal(grid.browse.categories.length, 12);
  assert.equal(grid.browse.categories[0].image, "https://epinby.com/storage/games/1.jpg");
  assert.equal(grid.browse.categories[0].sectionCount, 1);
  assert.equal(grid.browse.nextOffset, 12);
  const vouchers = await run({}, { preview: true, browse: { gamesFirst: true, kind: "giftcards" }, discoveryCache });
  assert.equal(vouchers.browse.total, 51);
  assert.equal(vouchers.browse.categories[0].id, "epinby:game:101");
  const search = await run({}, { preview: true, browse: { gamesFirst: true, search: "Game 151" }, discoveryCache });
  assert.equal(search.browse.total, 1);
  assert.deepEqual(calls, ["/api/v1/games"]);
  const detail = await run({}, { preview: true,
    browse: { gamesFirst: true, category: "epinby:game:1" }, discoveryCache });
  assert.equal(detail.products.length, 2);
  assert.equal(detail.products[0].parentExternalId, "epinby:game:1");
  assert.equal(detail.products[0].gameImage, "https://epinby.com/storage/games/1.jpg");
  assert.equal(detail.products[0].sectionImage, "https://epinby.com/storage/categories/1.webp");
  assert.equal(detail.products[0].available, true);
  assert.equal(detail.products[0].stock, undefined);
  assert.equal(detail.products[1].available, false);
  assert.ok(calls.slice(1).every(call => call.includes("game_id=1")));
  assert.equal(isEpinbyEndpoint("https://www.epinby.com/api/v1/products"), true);
  assert.equal(isEpinbyEndpoint("https://not-epinby.example/api/v1/products"), false);
});

test("selected games are fetched independently and an incomplete parent is isolated", async () => {
  const { calls, run } = fixture({ failure: 2 });
  const result = await run({ selectedIds: ["epinby:game:1", "epinby:game:2", "epinby:game:3"] }, { allowPartial: true });
  assert.deepEqual(result.products.map(row => row.externalId), ["epinby:offer:101", "epinby:offer:102", "epinby:offer:301"]);
  assert.equal(result.failedParents[0].id, "epinby:game:2");
  assert.ok(calls.slice(1).every(call => call.includes("game_id=")));
  const section = await fixture().run({ selectedIds: ["giftcards:*"] });
  assert.deepEqual(section.products.map(row => row.game), ["Game 120", "Standalone Vouchers"]);
  assert.equal(section.products[1].stock, 4);
  assert.equal(section.products[1].available, true);
  const invalid = await fixture({ invalid: true }).run({ selectedIds: ["epinby:game:1"] }, { allowPartial: true });
  assert.equal(invalid.products.length, 0);
  assert.equal(invalid.failedParents.length, 1);
  assert.equal(matchesSelectedId(["game:full title"], { game: " Ｆull   Title", externalId: "pack" }), true);
});

test("each imported game has its own cover and real sections preserve manual images", async () => {
  const { run } = fixture();
  const { products } = await run({ selectedIds: ["epinby:game:1", "epinby:game:3"] });
  products[1].categoryName = "Section A";
  products[1].sectionImage = "https://epinby.com/a.webp";
  const groups = products.map(product => ({
    ...product, id: product.externalId,
    placement: { gameId: "__auto_by_game__" },
    best: { ...product, sourceId: "epinby", usdPrice: product.price },
  }));
  const config = { rateUSD_EGP: 50 };
  const result = buildErpCatalog([], groups, config);
  const tree = result.tree ?? result;
  const first = tree.find(game => game.name === "Game 1");
  assert.equal(first.image, "https://epinby.com/storage/games/1.jpg");
  assert.deepEqual(first.sections.map(section => section.name), ["Section 1", "Section A"]);
  assert.equal(first.sections[1].image, "https://epinby.com/a.webp");
  first.sections[1].image = "https://manual.example/pinned.webp";
  const moved = buildErpCatalog(tree, groups, config);
  assert.equal((moved.tree ?? moved).find(game => game.id === first.id).sections[1].image, first.sections[1].image);
  assert.equal(tree.find(game => game.name === "Game 3").products.length, 1);
});


test("confirming the documented Epinby routes keeps the adapter and stable offer IDs", async () => {
  const { run, calls } = fixture();
  const config = validateSource({
    ...source,
    gamesEndpoint: "/api/v1/games",
    catalogEndpoint: "/api/v1/products",
    detailQueryParam: "game_id",
    selectedIds: ["epinby:game:1"],
  });
  const result = await run(config);
  assert.equal(result.adapter, "epinby");
  assert.equal(result.products[0].externalId, "epinby:offer:101");
  assert.ok(calls.slice(1).every(call => call.includes("game_id=1")));
});
