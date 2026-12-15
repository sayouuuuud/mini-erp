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

test("JS-rendered inline script docs discover categories/products, game_code, and query api_key auth without probing mutating routes", async () => {
  const apiSource = {
    ...validateSource({
      endpoint: "https://api.supplier.example/api/",
      docsUrl: "https://supplier.example/developer_docs",
      authType: "bearer",
    }),
    apiKey: "fixture-query-auth-secret",
  };
  const html = `
    <!doctype html>
    <html><body>
      <h1>API Documentation</h1>
      <div id="content"></div>
      <script>
        const API_BASE = "https://api.supplier.example/api";
        const apiData = {
          baseUrl: API_BASE,
          points: [
            { method: "GET", endpoint: "/categories", parameters: { api_key: "YOUR_API_KEY" } },
            { method: "GET", endpoint: "/products", parameters: { api_key: "YOUR_API_KEY", game_code: "freefire_global" } },
            { method: "GET", endpoint: "/create_order", parameters: { api_key: "YOUR_API_KEY", product_code: "X" } },
            { method: "GET", endpoint: "/check_order", parameters: { api_key: "YOUR_API_KEY", order_id: "1" } },
            { method: "GET", endpoint: "/profile", parameters: { api_key: "YOUR_API_KEY" } }
          ]
        };
      </script>
    </body></html>
  `;
  const calls = [];
  const logs = [];
  const result = await discoverSupplierDocs(apiSource, {
    getDocument: async () => html,
    getJson: async (page, key) => {
      assert.equal(key, apiSource.apiKey);
      const url = new URL(page.endpoint);
      calls.push([url.pathname + url.search, page.authType, page.queryParam || ""]);
      if (page.authType !== "query" || page.queryParam !== "api_key") {
        return { status: "error", message: "api_key is required" };
      }
      if (url.pathname === "/api/categories") {
        return {
          status: "success",
          categories: [
            {
              game_code: "freefire_global",
              name: "Free Fire Global",
              description: "Instant top-up",
              image_url: "https://cdn.supplier.example/ff.webp",
            },
            {
              game_code: "pubg_global",
              name: "PUBG Global",
              image_url: "https://cdn.supplier.example/pubg.webp",
            },
          ],
        };
      }
      if (url.pathname === "/api/products" && url.searchParams.get("game_code") === "freefire_global") {
        return {
          status: "success",
          game: { game_code: "freefire_global", name: "Free Fire Global" },
          products: [
            { id: 436, product_code: "FF_110", name: "110 Diamonds", sell_price: 0.77, status: "active" },
          ],
        };
      }
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
    log: entry => logs.push(entry),
  });
  assert.equal(result.settings.authType, "query");
  assert.equal(result.settings.queryParam, "api_key");
  assert.equal(result.settings.gamesEndpoint, "https://api.supplier.example/api/categories");
  assert.equal(result.settings.catalogEndpoint, "https://api.supplier.example/api/products");
  assert.equal(result.settings.detailQueryParam, "game_code");
  assert.equal(result.products[0].price, 0.77);
  assert.equal(result.products[0].game, "Free Fire Global");
  assert.equal(result.products[0].gameImage, "https://cdn.supplier.example/ff.webp");
  assert.ok(calls.every(([path]) => !/create_order|check_order|profile/.test(path)));
  assert.ok(!JSON.stringify(logs).includes(apiSource.apiKey));
  assert.ok(logs.some(entry => entry.message.includes("api_key is required")));
});

test("Gemini analyzeDocs fallback recovers non-standard docs while blocking unsafe or off-origin routes", async () => {
  const apiSource = {
    ...validateSource({
      endpoint: "https://api.supplier.example/api/",
      docsUrl: "https://supplier.example/docs",
      authType: "bearer",
    }),
    apiKey: "fixture-ai-docs-secret",
  };
  let aiCalled = false;
  const calls = [];
  const result = await discoverSupplierDocs(apiSource, {
    getDocument: async () => "<html><body><p>Read our catalog using your key.</p></body></html>",
    analyzeDocs: async (excerpt, origin) => {
      aiCalled = true;
      assert.equal(origin, "https://api.supplier.example");
      assert.ok(!excerpt.includes(apiSource.apiKey));
      return {
        baseUrl: "https://api.supplier.example/api",
        gamesPath: "/categories",
        offersPath: "/products",
        detailQueryParam: "game_code",
        authType: "query",
        queryParam: "api_key",
        candidatePaths: [
          { path: "/create_order", role: "offers", params: ["api_key"] },
          { path: "https://evil.example/api/products", role: "offers", params: [] },
        ],
      };
    },
    getJson: async page => {
      const url = new URL(page.endpoint);
      calls.push(url.href);
      if (page.authType !== "query") return { status: "error", message: "api_key required" };
      if (url.pathname === "/api/categories") {
        return { status: "success", categories: [{ game_code: "mlbb", name: "Mobile Legends" }] };
      }
      return { status: "success", products: [{ id: 1, name: "86 Diamonds", sell_price: 1.45 }] };
    },
  });
  assert.equal(aiCalled, true);
  assert.equal(result.settings.authType, "query");
  assert.equal(result.settings.queryParam, "api_key");
  assert.equal(result.settings.gamesEndpoint, "https://api.supplier.example/api/categories");
  assert.equal(result.settings.catalogEndpoint, "https://api.supplier.example/api/products");
  assert.equal(result.settings.detailQueryParam, "game_code");
  assert.ok(calls.every(u => u.startsWith("https://api.supplier.example/") && !u.includes("create_order")));
});

test("OpenAPI path-template game catalogue (/v1/games/{code}/catalogue) pairs with /v1/games and reads catalogues[].amount", async () => {
  const tplSource = {
    ...validateSource({
      endpoint: "https://api.multi.example/v1",
      docsUrl: "https://api.multi.example/docs",
      authType: "bearer",
    }),
    apiKey: "fixture-path-template-key",
  };
  const spec = JSON.stringify({
    openapi: "3.1.0",
    servers: [{ url: "https://api.multi.example" }],
    components: { securitySchemes: { ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" } } },
    security: [{ ApiKeyAuth: [] }],
    paths: {
      "/v1/games": { get: {} },
      "/v1/games/{code}/catalogue": { get: {} },
      "/v1/games/orders/{id}": { get: {} },
      "/v1/products/{id}": { get: {} },
    },
  });
  const calls = [];
  const result = await discoverSupplierDocs(tplSource, {
    getDocument: async url => url.endsWith("/docs")
      ? '<script>Scalar.createApiReference("#app", { url: "/openapi.json" })</script>'
      : spec,
    getJson: async (page) => {
      const url = new URL(page.endpoint);
      calls.push([url.pathname, page.authType, page.headerName]);
      if (page.authType !== "header" || page.headerName !== "X-API-Key")
        throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
      if (url.pathname === "/v1/games") {
        return {
          success: true,
          games: [{ id: 277, code: "madout2", name: "MadOut2", image_url: "https://cdn.multi.example/m.png" }],
        };
      }
      if (url.pathname === "/v1/games/madout2/catalogue") {
        return {
          success: true,
          game: { code: "madout2", name: "MadOut2", image_url: "https://cdn.multi.example/m.png" },
          catalogues: [{ id: 9351, name: "Big Energy Pack", amount: 0.479 }],
        };
      }
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
  });
  assert.equal(result.settings.authType, "header");
  assert.equal(result.settings.headerName, "X-API-Key");
  assert.equal(result.settings.gamesEndpoint, "https://api.multi.example/v1/games");
  assert.equal(result.settings.catalogEndpoint, "https://api.multi.example/v1/games/{code}/catalogue");
  assert.equal(result.settings.detailQueryParam, "code");
  assert.equal(result.products[0].price, 0.479);
  assert.equal(result.products[0].gameImage, "https://cdn.multi.example/m.png");
  assert.ok(calls.every(([p]) => !p.includes("orders")));
});

test("Uploaded Postman Collection v2.1 (without docsUrl) discovers X-Api-Key, /products + /products/{game}, and blocks orders/hotels/nickname", async () => {
  const vaultSource = {
    ...validateSource({
      endpoint: "https://vault.example/api/vsecret/products?page=1",
      authType: "bearer",
    }),
    apiKey: "fixture-vault-key",
  };
  const postmanJson = JSON.stringify({
    info: {
      name: "Vault API",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    auth: {
      type: "apikey",
      apikey: [
        { key: "key", value: "X-Api-Key", type: "string" },
        { key: "value", value: "{{apiKey}}", type: "string" },
        { key: "in", value: "header", type: "string" },
      ],
    },
    variable: [{ key: "baseUrl", value: "https://vault.example/api/vsecret" }],
    item: [
      {
        name: "Account",
        item: [{ name: "Get balance", request: { method: "GET", url: { raw: "{{baseUrl}}/balance" } } }],
      },
      {
        name: "Catalog",
        item: [
          {
            name: "List games",
            request: {
              method: "GET",
              url: {
                raw: "{{baseUrl}}/products?page=1&currency={{catalog_currency}}",
                query: [{ key: "page", value: "1" }, { key: "currency", value: "IDR" }],
              },
            },
          },
          {
            name: "List special games",
            request: {
              method: "GET",
              url: { raw: "{{baseUrl}}/products?catalog_context=spesial&page=1" },
            },
          },
          {
            name: "Get a game's denominations",
            request: {
              method: "GET",
              url: { raw: "{{baseUrl}}/products/{game}?currency={{catalog_currency}}" },
            },
          },
        ],
      },
      {
        name: "Orders",
        item: [{ name: "Create order", request: { method: "POST", url: { raw: "{{baseUrl}}/order" } } }],
      },
      {
        name: "ID Checker",
        item: [{ name: "List supported ID Checker games", request: { method: "GET", url: { raw: "{{baseUrl}}/nickname/games" } } }],
      },
      {
        name: "Hotels",
        item: [{ name: "Discover hotel", request: { method: "GET", url: { raw: "{{baseUrl}}/hotel" } } }],
      },
    ],
  });
  const calls = [];
  const logs = [];
  const result = await discoverSupplierDocs(vaultSource, {
    docFile: { name: "Vault.postman_collection.json", mimeType: "application/json", content: postmanJson, encoding: "utf8" },
    getJson: async page => {
      const u = new URL(page.endpoint);
      calls.push([u.pathname, page.authType, page.headerName]);
      if (page.authType !== "header" || page.headerName !== "X-Api-Key")
        throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
      if (u.pathname === "/api/vsecret/products") {
        return { data: [{ id: 42, slug: "mobile-legends", name: "Mobile Legends", image_url: "https://cdn.vault.example/ml.png" }] };
      }
      if (u.pathname === "/api/vsecret/products/42") {
        return { data: [{ id: 3312, name: "86 Diamonds", price: 1.55 }] };
      }
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
    log: entry => logs.push(entry),
  });
  assert.equal(result.settings.authType, "header");
  assert.equal(result.settings.headerName, "X-Api-Key");
  assert.equal(result.settings.gamesEndpoint, "https://vault.example/api/vsecret/products");
  assert.equal(result.settings.catalogEndpoint, "https://vault.example/api/vsecret/products/{game}");
  assert.equal(result.settings.detailQueryParam, "game");
  assert.equal(result.settings.pagination.mode, "page");
  assert.equal(result.products[0].price, 1.55);
  assert.ok(calls.every(([p]) => !/balance|order|hotel|nickname/.test(p)));
  assert.ok(logs.some(l => l.endpoint === "file:Vault.postman_collection.json"));
});

test("Uploaded PDF and Markdown docs extract routes safely and reject secrets or unsupported extensions", async () => {
  const pdfSource = {
    ...validateSource({ endpoint: "https://pdfdoc.example/api", authType: "bearer" }),
    apiKey: "fixture-pdf-secret",
  };
  const fakePdf = Buffer.from(
    "%PDF-1.4\n1 0 obj << >> stream\nBT (Base URL: https://pdfdoc.example/api) Tj (GET /products?api_key=YOUR_KEY) Tj ET\nendstream\nendobj\n%%EOF",
    "latin1",
  );
  const pdfResult = await discoverSupplierDocs(pdfSource, {
    docFile: { name: "supplier-guide.pdf", mimeType: "application/pdf", content: fakePdf.toString("base64"), encoding: "base64" },
    getJson: async page => {
      if (page.authType !== "query" || page.queryParam !== "api_key")
        return { status: "error", message: "api_key required" };
      return { data: [{ id: "p1", name: "100 UC", price: 1.2 }] };
    },
  });
  assert.equal(pdfResult.settings.authType, "query");
  assert.equal(pdfResult.settings.queryParam, "api_key");
  assert.equal(pdfResult.settings.catalogEndpoint, "https://pdfdoc.example/api/products");

  await assert.rejects(
    discoverSupplierDocs(pdfSource, {
      docFile: { name: "malware.exe", content: "GET /products", encoding: "utf8" },
    }),
    /صيغة الملف غير مدعومة/,
  );

  await assert.rejects(
    discoverSupplierDocs(pdfSource, {
      docFile: { name: "leaked.md", content: "GET /products?api_key=fixture-pdf-secret", encoding: "utf8" },
    }),
    /مفتاح المورد/,
  );
});

test("AI self-diagnosis receives sanitized failed probe feedback, repairs route/auth/currency, and exposes aiSummary", async () => {
  const src = {
    ...validateSource({ endpoint: "https://repair.example/v1", docsUrl: "https://repair.example/docs", authType: "bearer" }),
    apiKey: "fixture-repair-secret",
  };
  let seenFeedback = null;
  const result = await discoverSupplierDocs(src, {
    getDocument: async () => "GET /v1/products",
    analyzeDocs: async (_excerpt, _origin, _signal, feedback) => {
      seenFeedback = feedback;
      return {
        baseUrl: "https://repair.example/v1",
        gamesPath: "/games",
        offersPath: "/games/{code}/catalogue",
        detailQueryParam: "code",
        authType: "header",
        headerName: "X-API-Key",
        currency: "USD",
        summaryAr: "تم اكتشاف مسار الشحن المباشر وتصحيح المصادقة إلى X-API-Key.",
      };
    },
    getJson: async page => {
      const u = new URL(page.endpoint);
      if (u.pathname === "/v1/products") return { status: "error", message: "use /v1/games with X-API-Key" };
      if (page.authType !== "header" || page.headerName !== "X-API-Key")
        throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
      if (u.pathname === "/v1/games") return { games: [{ code: "pubg", name: "PUBG Mobile", image_url: "https://cdn.repair.example/p.png" }] };
      if (u.pathname === "/v1/games/pubg/catalogue") return { catalogues: [{ id: 1, name: "60 UC", amount: 0.92 }] };
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
  });
  assert.ok(Array.isArray(seenFeedback) && seenFeedback.length > 0);
  assert.ok(!JSON.stringify(seenFeedback).includes(src.apiKey));
  assert.equal(result.settings.authType, "header");
  assert.equal(result.settings.headerName, "X-API-Key");
  assert.equal(result.settings.currency, "USD");
  assert.equal(result.settings.gamesEndpoint, "https://repair.example/v1/games");
  assert.equal(result.settings.catalogEndpoint, "https://repair.example/v1/games/{code}/catalogue");
  assert.ok(result.aiSummary.includes("X-API-Key"));
  assert.ok(Array.isArray(result.alternatives) && result.alternatives.some(a => a.catalogEndpoint.endsWith("/v1/products")));
});
