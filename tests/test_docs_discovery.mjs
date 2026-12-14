import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverSupplierDocs } from "../server/docs-discovery.mjs";
import { validateSource, readSource } from "../server/connectors.mjs";
import { createSourceStore } from "../server/source-store.mjs";
import { createCatalogStore } from "../server/catalog-store.mjs";

const source = {
  ...validateSource({ endpoint: "https://supplier.example/api/v1", docsUrl: "https://docs.example/help" }),
  apiKey: "fixture-private-supplier-key",
};
const products = { data: [{ id: "s1", name: "20 Diamonds", price: 3.2, currency: "USD" }] };

test("OpenAPI probes only documented catalog GET routes, falls back and corrects authentication", async () => {
  const log = [];
  const requests = [];
  const spec = JSON.stringify({
    openapi: "3.1.0", servers: [{ url: "https://supplier.example/api/v1" }],
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-KEY" } } },
    paths: {
      "/products": { get: {} },
      "/orders": { get: {} },
      "/games/checkout": { get: {} },
      "/catalog": { post: {} },
      "/offers": { get: { security: [{ key: [] }] } },
    },
  });
  const result = await discoverSupplierDocs(source, {
    getDocument: async (...args) => {
      assert.equal(args[0], source.docsUrl);
      assert.equal(args.length, 2);
      return spec;
    },
    getJson: async (page, key) => {
      assert.equal(key, source.apiKey);
      requests.push([new URL(page.endpoint).pathname, page.authType]);
      if (page.endpoint.endsWith("/products")) throw Object.assign(new Error(key), { statusCode: 404 });
      if (page.authType !== "header") throw Object.assign(new Error(key), { statusCode: 401 });
      return products;
    },
    log: entry => log.push(entry),
  });
  assert.deepEqual(requests, [["/api/v1/products", "bearer"], ["/api/v1/offers", "bearer"], ["/api/v1/offers", "header"]]);
  assert.equal(result.settings.headerName, "X-API-KEY");
  assert.equal(result.products[0].price, 3.2);
  assert.ok(log.some(entry => entry.status === 404));
  assert.ok(!JSON.stringify(log).includes(source.apiKey));
});

test("HTML with linked YAML validates and persists a two-path catalog without requesting other games", async () => {
  const yaml = [
    "openapi: 3.0.0", "paths:", "  /api/v1/games:", "    get: {}", "  /api/v1/products:",
    "    get:", "      parameters:", "        - in: query", "          name: game_id",
  ].join("\n");
  const gameRows = { data: [{ id: "a", name: "Game A", image: "/a.png" }, { id: "b", name: "Game B" }] };
  const calls = [];
  const getJson = async page => {
    const url = new URL(page.endpoint);
    calls.push(url.pathname + url.search);
    return url.pathname.endsWith("/games") ? gameRows : products;
  };
  const result = await discoverSupplierDocs(source, {
    getDocument: async url => url.endsWith("help") ? '<redoc spec-url="/openapi.yaml"></redoc>' : yaml,
    getJson,
  });
  assert.deepEqual(calls, ["/api/v1/games", "/api/v1/products?game_id=a"]);
  assert.equal(result.products[0].gameImage, "https://supplier.example/a.png");
  const configured = validateSource({ ...source, ...result.settings, selectedIds: ["catalog:game:b"] });
  calls.length = 0;
  const sync = await readSource(configured, source.apiKey, undefined, {
    jsonReader: getJson, wait: async () => {},
  });
  assert.deepEqual(calls, ["/api/v1/games", "/api/v1/products?game_id=b"]);
  assert.equal(sync.products[0].parentExternalId, "catalog:game:b");
  assert.throws(() => validateSource({ ...source, ...result.settings, gamesEndpoint: "https://another.example/games" }));
});

test("diagnostics stop when the provider rate-limits and retain 50 entries per source", async () => {
  const store = createSourceStore(":memory:", "a".repeat(64));
  try {
    const catalog = createCatalogStore(store);
    const log = item => catalog.addDiscoveryLog("test", item);
    let attempts = 0;
    await assert.rejects(discoverSupplierDocs(source, {
      getDocument: async () => "GET /api/v1/products\nGET /api/v1/offers\nGET https://elsewhere.example/products",
      getJson: async () => {
        attempts++;
        throw Object.assign(new Error("rate limit"), { statusCode: 429 });
      }, log,
    }), /توقفت المحاولات/);
    assert.equal(attempts, 1);
    assert.ok(catalog.discoveryLogs("test").some(entry => entry.status === 429));
    for (let index = 0; index < 60; index++) log({ index });
    assert.equal(catalog.discoveryLogs("test").length, 50);
    assert.equal(catalog.discoveryLogs("test")[0].index, 59);
    await assert.rejects(discoverSupplierDocs({ ...source, docsUrl: "http://docs.example/" }), /HTTPS/);
  } finally {
    store.close();
  }
});


test("HTML base URLs resolve shorthand catalog paths and merge parameters from full endpoint examples", async () => {
  const hits = [];
  const result = await discoverSupplierDocs(source, {
    getDocument: async () => `
      <p>Base URL: https://supplier.example/api/v1</p>
      <nav>GET /categories GET /games GET /products</nav>
      <section>GET https://supplier.example/api/v1/games</section>
      <section>GET https://supplier.example/api/v1/products &nbsp; game_id</section>
    `,
    getJson: async page => {
      const url = new URL(page.endpoint);
      hits.push(url.pathname + url.search);
      if (url.pathname.endsWith("/games")) return { data: [{ id: 8, name: "Game" }] };
      return products;
    },
  });
  assert.deepEqual(hits, ["/api/v1/games", "/api/v1/products?game_id=8"]);
  assert.equal(result.settings.catalogEndpoint, "https://supplier.example/api/v1/products");
});
