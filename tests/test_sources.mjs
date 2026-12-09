import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import {
  publicAddress,
  validateSource,
  normalizeProducts,
  detectMapping,
  readSource,
} from "../server/connectors.mjs";
import { createSourceStore } from "../server/source-store.mjs";
import { createApp } from "../server/http.mjs";

const source = {
  name: "Supplier",
  endpoint: "https://supplier.example/catalog",
  authType: "bearer",
  currency: "USD",
  mapping: {
    items: "data.rows",
    id: "sku",
    name: "title",
    price: "pricing.cost",
  },
};
test("Epinby base URLs use the documented catalog path and key header", async () => {
  const config = validateSource({ endpoint: "https://epinby.com/api/v1" });
  const result = await readSource(config, "example-key", undefined, {
    preview: true,
    browse: { offset: 2 },
    jsonReader: async (effective, key) => {
      assert.equal(
        effective.endpoint,
        "https://epinby.com/api/v1/products?page=2&per_page=100",
      );
      assert.equal(effective.headerName, "X-API-KEY");
      assert.equal(key, "example-key");
      return {
        success: true,
        data: [{ id: 101, name: "Product", price: "2.35" }],
        meta: { total: 101, current_page: 2, per_page: 100, last_page: 2 },
      };
    },
  });
  assert.equal(result.products[0].price, 2.35);
  assert.equal(result.page.previous, 1);
  assert.equal(result.page.next, null);
});

test("the generic reader follows advertised skip and limit or rejects a partial feed", async () => {
  const config = validateSource({
    endpoint: "https://supplier.example/products",
    authType: "none",
  });
  const calls = [];
  const jsonReader = async ({ endpoint }) => {
    const skip = Number(new URL(endpoint).searchParams.get("skip") || 0);
    calls.push(skip);
    return {
      products: [{ id: skip + 1, title: "Product", price: 3 }],
      total: 2,
      skip,
      limit: 1,
    };
  };
  const page = await readSource(config, "", undefined, {
    preview: true,
    jsonReader,
  });
  assert.equal(page.page.next, 1);
  const later = await readSource(config, "", undefined, {
    preview: true,
    browse: { offset: 1 },
    jsonReader,
  });
  assert.equal(later.products[0].externalId, "2");
  assert.equal(later.page.previous, 0);
  calls.length = 0;
  const full = await readSource(config, "", undefined, {
    jsonReader,
    wait: async () => {},
  });
  assert.deepEqual(
    full.products.map((product) => product.externalId),
    ["1", "2"],
  );
  assert.equal(calls.at(-1), 1);
  await assert.rejects(
    readSource(config, "", undefined, {
      jsonReader: async () => ({
        products: [{ id: 1, title: "Product", price: 1 }],
        total: 2,
      }),
    }),
    /اضبط تقسيم الصفحات/,
  );
});
test("normalizes nested and root arrays, rejects missing and invalid prices", () => {
  const config = validateSource(source);
  assert.deepEqual(
    normalizeProducts(
      {
        data: { rows: [{ sku: 7, title: "Coins", pricing: { cost: "1.25" } }] },
      },
      config,
    ),
    [{ externalId: "7", name: "Coins", price: 1.25, currency: "USD" }],
  );
  for (const value of [null, "", true, -1, "invalid"])
    assert.throws(() =>
      normalizeProducts(
        {
          data: {
            rows: [{ sku: 7, title: "Coins", pricing: { cost: value } }],
          },
        },
        config,
      ),
    );
  assert.throws(() => normalizeProducts({}, config));
  const root = validateSource({
    ...source,
    mapping: { ...source.mapping, items: "" },
  });
  assert.equal(
    normalizeProducts(
      [{ sku: "x", title: "Item", pricing: { cost: 0 } }],
      root,
    )[0].price,
    0,
  );
});
test("connector rejects private destinations, credentials in URLs and unsafe paths", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "100.64.0.1",
  ])
    assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.throws(() =>
    validateSource({ ...source, endpoint: "http://supplier.example" }),
  );
  assert.throws(() =>
    validateSource({
      ...source,
      endpoint: "https://user:password@supplier.example",
    }),
  );
  assert.throws(() =>
    validateSource({
      ...source,
      mapping: { ...source.mapping, name: "__proto__.key" },
    }),
  );
  await assert.rejects(
    readSource(validateSource(source), "key", async () => [
      { address: "127.0.0.1", family: 4 },
    ]),
    /عنوان إنترنت عام/,
  );
});
test("keys are encrypted, preserved on edit, survive restart and cannot move to a new host", () => {
  const dir = mkdtempSync(join(tmpdir(), "erp-sources-"));
  const file = join(dir, "sources.sqlite");
  const secret = "ab".repeat(32);
  let store = createSourceStore(file, secret);
  try {
    const saved = store.save({ ...source, apiKey: "private-supplier-token" });
    assert.equal(saved.syncEnabled, false);
    assert.equal(saved.apiKey, undefined);
    assert.equal(store.get(saved.id).apiKey, "private-supplier-token");
    store.save({ ...saved, name: "Renamed", apiKey: "" });
    assert.throws(() =>
      store.save({
        ...saved,
        endpoint: "https://other.example/catalog",
        apiKey: "",
      }),
    );
    assert.ok(!JSON.stringify(store.list()).includes("private-supplier-token"));
    store.close();
    assert.ok(
      !readFileSync(file).includes(Buffer.from("private-supplier-token")),
    );
    store = createSourceStore(file, secret);
    assert.equal(store.get(saved.id).apiKey, "private-supplier-token");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("saving a source uses only ERP authentication and performs no supplier request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "erp-http-"));
  const store = createSourceStore(join(dir, "source.sqlite"), "ab".repeat(32));
  const calls = [];
  const app = createApp({
    store,
    supabaseUrl: "https://erp.example",
    supabaseKey: "public-key",
    fetcher: async (url) => {
      calls.push(url);
      return Response.json({ id: "owner", role: "admin", isActive: true });
    },
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    assert.equal((await fetch(base + "/api/sources")).status, 401);
    assert.equal(calls.length, 0);
    const result = await fetch(base + "/api/sources", {
      method: "POST",
      headers: {
        Authorization: "Bearer session",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...source, apiKey: "private-token" }),
    });
    assert.equal(result.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0], "https://erp.example/rest/v1/rpc/erp_current_user");
    assert.ok(!(await result.text()).includes("private-token"));
  } finally {
    await new Promise((resolve) => app.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recognizes common catalog fields and fails clearly for ambiguous data", () => {
  const payload = {
    data: {
      products: [
        {
          product_id: "1",
          title: "Game",
          price_usd: 2.5,
          description: "Details",
          imageurl: "https://example.com/a.jpg",
        },
      ],
    },
  };
  const mapping = detectMapping(payload);
  assert.equal(mapping.items, "data.products");
  assert.equal(mapping.id, "product_id");
  assert.equal(mapping.name, "title");
  assert.equal(mapping.price, "price_usd");
  assert.equal(mapping.image, "imageurl");
  assert.throws(
    () => detectMapping({ items: [{ id: 1, name: "Game" }] }),
    /سعره/,
  );
  assert.throws(
    () =>
      detectMapping({
        items: [{ id: 1, name: "Game", price: 2 }],
        products: [{ id: 2, name: "B", price: 3 }],
      }),
    /قائمة منتجات واحدة/,
  );
});

test("reads all offset pages despite a supplier page-size cap, without skipping IDs", async () => {
  const { collectSourcePages } = await import("../server/connectors.mjs");
  const config = validateSource({
    ...source,
    pagination: { mode: "offset", pageSize: 100, start: 0, delayMs: 0 },
  });
  const calls = [];
  const result = await collectSourcePages(
    config,
    "test",
    async (current) => {
      const offset = Number(
        new URL(current.endpoint).searchParams.get("offset"),
      );
      calls.push(offset);
      return {
        products:
          offset === 0
            ? [{ externalId: "1" }, { externalId: "2" }]
            : offset === 2
              ? [{ externalId: "3" }]
              : [],
        mapping: { items: "items" },
      };
    },
    async () => {},
  );
  assert.deepEqual(calls, [0, 2, 3]);
  assert.deepEqual(
    result.products.map((product) => product.externalId),
    ["1", "2", "3"],
  );
});
test("does not publish partial paginated data after an error, repeated page or page limit", async () => {
  const { collectSourcePages } = await import("../server/connectors.mjs");
  const config = validateSource({
    ...source,
    pagination: { mode: "page", pageSize: 1, maxPages: 2, delayMs: 0 },
  });
  await assert.rejects(
    collectSourcePages(
      config,
      "",
      async () => ({ products: [{ externalId: "same" }] }),
      async () => {},
    ),
    /كرر منتجات/,
  );
  let count = 0;
  await assert.rejects(
    collectSourcePages(
      config,
      "",
      async () => ({ products: [{ externalId: String(++count) }] }),
      async () => {},
    ),
    /لم ينته الكتالوج/,
  );
  count = 0;
  await assert.rejects(
    collectSourcePages(
      config,
      "",
      async () => {
        if (++count > 1) throw new Error("offline");
        return { products: [{ externalId: "one" }] };
      },
      async () => {},
    ),
    /offline/,
  );
});
test("supports empty responses and cancellation of a paginated source", async () => {
  const { collectSourcePages } = await import("../server/connectors.mjs");
  assert.equal(
    normalizeProducts(
      { items: [] },
      { mapping: detectMapping({ items: [] }), currency: "USD" },
    ).length,
    0,
  );
  const controller = new AbortController();
  controller.abort();
  const config = validateSource({ ...source, pagination: { mode: "page" } });
  await assert.rejects(
    collectSourcePages(
      config,
      "",
      async () => {
        throw new Error("unexpected call");
      },
      async () => {},
      controller.signal,
    ),
    { name: "AbortError" },
  );
});

test("parses numeric and HTTP-date Retry-After headers cleanly", async () => {
  const { parseRetryAfter } = await import("../server/connectors.mjs");
  const now = Date.UTC(2026, 11, 8, 18, 0, 0);
  assert.equal(parseRetryAfter("120", now), 120);
  assert.equal(parseRetryAfter("Tue, 08 Dec 2026 18:05:00 GMT", now), 300);
  assert.equal(parseRetryAfter("invalid", now), 60);
  assert.equal(parseRetryAfter(undefined, now), 60);
});

test("enforces admin permissions across all source, catalog, sync, link and preview routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "erp-rbac-"));
  const store = createSourceStore(join(dir, "source.sqlite"), "ab".repeat(32));
  const { createCatalogStore } = await import("../server/catalog-store.mjs");
  const { createSupplierWorker } =
    await import("../server/supplier-worker.mjs");
  const catalog = createCatalogStore(store);
  const worker = createSupplierWorker(store, catalog, {
    reader: async () => ({ products: [] }),
  });
  let actor = { id: "staff", role: "staff", isActive: true };
  const app = createApp({
    store,
    catalog,
    worker,
    erp: {
      status: () => ({
        configured: true,
        lastError: "",
        lastSuccess: null,
        rateUSD_EGP: 50,
      }),
      sync: async () => {},
    },
    supabaseUrl: "https://erp.example",
    supabaseKey: "public-key",
    fetcher: async () => Response.json(actor),
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const authHeaders = {
      Authorization: "Bearer session",
      "Content-Type": "application/json",
    };
    for (const [method, path, body] of [
      ["GET", "/api/sources", undefined],
      ["POST", "/api/sources", JSON.stringify({ ...source, apiKey: "k" })],
      ["GET", "/api/sources/catalog", undefined],
      [
        "POST",
        "/api/sources/link",
        JSON.stringify({ sourceId: "x", externalId: "1", matchKey: "m" }),
      ],
      ["POST", "/api/sources/x/sync", undefined],
      ["POST", "/api/sources/x/preview", undefined],
    ]) {
      assert.equal(
        (await fetch(base + path, { method, body })).status,
        401,
        `unauth ${method} ${path}`,
      );
      assert.equal(
        (await fetch(base + path, { method, headers: authHeaders, body }))
          .status,
        403,
        `non-admin ${method} ${path}`,
      );
    }
    actor = { id: "owner", role: "admin", isActive: false };
    assert.equal(
      (await fetch(base + "/api/sources/catalog", { headers: authHeaders }))
        .status,
      403,
    );
    actor = { id: "owner", role: "admin", isActive: true };
    const saved = await (
      await fetch(base + "/api/sources", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ...source, apiKey: "k" }),
      })
    ).json();
    const list = await (
      await fetch(base + "/api/sources/catalog", { headers: authHeaders })
    ).json();
    assert.equal(list.statuses.length, 1);
    assert.equal(list.statuses[0].source_id, saved.source.id);
    assert.equal(list.statuses[0].sourceName, "Supplier");
    assert.equal(list.statuses[0].syncEnabled, false);
  } finally {
    await new Promise((resolve) => app.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
