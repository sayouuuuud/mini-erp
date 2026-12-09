import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { isBulkepinEndpoint, readBulkepin } from "./bulkepin.mjs";
import { isReloadlyEndpoint, readReloadly } from "./reloadly.mjs";

export function detectProvider(endpoint) {
  if (isBulkepinEndpoint(endpoint)) return "bulkepin";
  if (isReloadlyEndpoint(endpoint)) return "reloadly";
  try {
    const url = new URL(endpoint);
    if (["https://epinby.com", "https://www.epinby.com"].includes(url.origin))
      return "epinby";
  } catch {
    /* ignore */
  }
  return "custom";
}

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
])
  blocked.addSubnet(network, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");

export function publicAddress(address) {
  const family = isIP(address);
  return family === 4
    ? !blocked.check(address, "ipv4")
    : family === 6 &&
        globalV6.check(address, "ipv6") &&
        !blocked.check(address, "ipv6");
}
export function fieldAt(value, path) {
  if (!path) return value;
  return path
    .split(".")
    .reduce(
      (item, key) => (item && Object.hasOwn(item, key) ? item[key] : undefined),
      value,
    );
}
export function validateSource(input) {
  const url = new URL(input.endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error("استخدم رابط HTTPS بدون بيانات دخول أو fragment.");
  const name = input.name?.trim() || url.hostname;
  const provider =
    ["bulkepin", "epinby", "reloadly", "custom"].includes(input.provider)
      ? input.provider
      : detectProvider(url.href);
  const authType =
    input.authType ??
    (provider === "reloadly"
      ? "oauth2"
      : provider === "epinby"
        ? "header"
        : "bearer");
  if (name.length > 100) throw new Error("اسم المصدر مطلوب، بحد أقصى 100 حرف.");
  if (!["bearer", "header", "oauth2", "none"].includes(authType))
    throw new Error("طريقة تسجيل الدخول غير مدعومة.");
  const headerName =
    authType === "header"
      ? input.headerName || (provider === "epinby" ? "X-API-KEY" : "")
      : "";
  if (
    authType === "header" &&
    !/^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(headerName)
  )
    throw new Error("اسم ترويسة المفتاح غير صالح.");
  if (
    /^(host|connection|content-length|transfer-encoding|cookie)$/i.test(
      headerName,
    )
  )
    throw new Error("اسم الترويسة محجوز.");
  const mapping = {};
  for (const key of [
    "items",
    "id",
    "name",
    "price",
    "description",
    "image",
    "stock",
    "game",
    "variant",
    "region",
    "serviceType",
    "available",
  ]) {
    const path = input.mapping?.[key] ?? "";
    if (
      typeof path !== "string" ||
      path.length > 200 ||
      path
        .split(".")
        .some((part) =>
          ["__proto__", "constructor", "prototype"].includes(part),
        )
    )
      throw new Error("مسار حقل غير صالح.");
    mapping[key] = path;
  }
  const autoDetect = input.autoDetect !== false;
  if (!autoDetect && (!mapping.id || !mapping.name || !mapping.price))
    throw new Error("حدد مسارات رقم المنتج واسمه وسعره.");
  const syncEnabled = input.syncEnabled === true;
  const intervalSeconds = Number(input.intervalSeconds ?? 300);
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < 60 ||
    intervalSeconds > 86400
  )
    throw new Error("فترة التحديث بين دقيقة ويوم.");
  const selectedIds = input.selectedIds ?? null;
  if (
    selectedIds !== null &&
    (!Array.isArray(selectedIds) ||
      selectedIds.some((id) => typeof id !== "string" || !id.trim()))
  )
    throw new Error("حدد أرقام المنتجات بشكل صحيح.");
  const normalizedSelectedIds =
    selectedIds === null
      ? null
      : [...new Set(selectedIds.map((id) => id.trim()))];
  const pagination = {
    mode: input.pagination?.mode ?? "none",
    parameter:
      input.pagination?.parameter ||
      (input.pagination?.mode === "offset" ? "offset" : "page"),
    sizeParameter: input.pagination?.sizeParameter || "limit",
    pageSize: Number(input.pagination?.pageSize ?? 100),
    start: Number(
      input.pagination?.start ?? (input.pagination?.mode === "offset" ? 0 : 1),
    ),
    maxPages: Number(input.pagination?.maxPages ?? 5000),
    delayMs: Number(input.pagination?.delayMs ?? 1500),
  };
  if (
    !["none", "page", "offset"].includes(pagination.mode) ||
    !/^[A-Za-z_][A-Za-z0-9_\[\]-]{0,63}$/.test(pagination.parameter) ||
    !/^[A-Za-z_][A-Za-z0-9_\[\]-]{0,63}$/.test(pagination.sizeParameter) ||
    pagination.parameter === pagination.sizeParameter ||
    !Number.isInteger(pagination.pageSize) ||
    pagination.pageSize < 1 ||
    pagination.pageSize > 1000 ||
    !Number.isSafeInteger(pagination.start) ||
    pagination.start < 0 ||
    !Number.isInteger(pagination.maxPages) ||
    pagination.maxPages < 1 ||
    pagination.maxPages > 5000 ||
    !Number.isFinite(pagination.delayMs) ||
    pagination.delayMs < 0 ||
    pagination.delayMs > 60000
  ) {
    throw new Error(
      "إعدادات تقسيم الصفحات غير صالحة. حجم الصفحة من 1 إلى 1000، وعدد الصفحات حتى 5000.",
    );
  }
  const currency = String(input.currency || "USD").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency))
    throw new Error("رمز العملة مطلوب، مثل USD.");
  return {
    name,
    provider,
    endpoint: url.href,
    authType,
    headerName,
    mapping,
    currency,
    autoDetect,
    syncEnabled,
    intervalSeconds,
    selectedIds: normalizedSelectedIds,
    pagination,
  };
}
export function detectMapping(payload) {
  const containers = [
    "",
    "items",
    "products",
    "data",
    "results",
    "data.items",
    "data.products",
    "data.results",
    "data.data",
    "result.items",
    "result.products",
  ];
  const candidates = containers.filter((path) =>
    Array.isArray(fieldAt(payload, path)),
  );
  if (candidates.length !== 1)
    throw new Error(
      "لم أستطع تحديد قائمة منتجات واحدة. حدد مسار القائمة يدويًا، أو استخدم موائمًا خاصًا إذا كان الرد بصيغة غير قياسية.",
    );
  const rows = fieldAt(payload, candidates[0]);
  if (!rows.length)
    return { items: candidates[0], id: "id", name: "name", price: "price" };
  const fields = {
    id: ["id", "product_id", "productId", "sku", "code", "category_id"],
    name: ["name", "title", "product_name", "productName"],
    price: [
      "price",
      "price_usd",
      "cost",
      "amount",
      "selling_price",
      "sale_price",
      "price.amount",
      "pricing.price",
    ],
    description: [
      "description",
      "details",
      "note",
      "info",
      "short_description",
    ],
    image: [
      "image",
      "image_url",
      "imageUrl",
      "imageurl",
      "thumbnail",
      "image.src",
      "images.0.src",
      "images.0.url",
    ],
    stock: ["stock", "quantity", "available_quantity", "stock_quantity"],
    game: ["game", "game_name", "gameName", "category.name"],
    variant: [
      "variant",
      "package",
      "package_name",
      "denomination",
      "amount_label",
    ],
    region: ["region", "country", "region_code"],
    serviceType: ["service_type", "serviceType", "delivery_type", "type"],
    available: ["available", "in_stock", "is_active", "isActive"],
  };
  const mapping = { items: candidates[0] };
  for (const [field, paths] of Object.entries(fields)) {
    mapping[field] =
      paths.find((path) =>
        rows
          .slice(0, 10)
          .every(
            (row) =>
              fieldAt(row, path) !== undefined && fieldAt(row, path) !== null,
          ),
      ) || "";
  }
  if (!mapping.id || !mapping.name || !mapping.price)
    throw new Error(
      "لم أستطع تحديد رقم المنتج واسمه وسعره. راجع ربط الحقول أو اختر endpoint يحتوي على الأسعار، وإلا فالمصدر يحتاج موائمًا خاصًا.",
    );
  return mapping;
}
export function normalizeProducts(payload, source) {
  const rows = fieldAt(payload, source.mapping.items);
  if (!Array.isArray(rows))
    throw new Error("مسار قائمة المنتجات لا يشير إلى مصفوفة JSON.");
  return rows.map((row) => {
    const id = fieldAt(row, source.mapping.id);
    const name = fieldAt(row, source.mapping.name);
    const rawPrice = fieldAt(row, source.mapping.price);
    const price =
      typeof rawPrice === "number" ||
      (typeof rawPrice === "string" && rawPrice.trim() !== "")
        ? Number(rawPrice)
        : NaN;
    if (
      !["string", "number"].includes(typeof id) ||
      String(id).trim() === "" ||
      typeof name !== "string" ||
      !name.trim() ||
      !Number.isFinite(price) ||
      price < 0
    )
      throw new Error(
        "أحد المنتجات يحتوي على رقم أو اسم أو سعر غير صالح. راجع ربط الحقول.",
      );
    const product = {
      externalId: String(id),
      name,
      price,
      currency: source.currency,
    };
    for (const key of [
      "description",
      "image",
      "stock",
      "game",
      "variant",
      "region",
      "serviceType",
      "available",
    ]) {
      const value = source.mapping[key]
        ? fieldAt(row, source.mapping[key])
        : undefined;
      if (
        (key === "description" || key === "image") &&
        typeof value === "string"
      )
        product[key] = value;
      if (
        ["game", "variant", "region", "serviceType"].includes(key) &&
        ["string", "number"].includes(typeof value)
      )
        product[key] = String(value);
      if (key === "available" && typeof value === "boolean")
        product.available = value;
      if (
        key === "stock" &&
        typeof value === "number" &&
        Number.isFinite(value)
      )
        product[key] = value;
    }
    return product;
  });
}
export function parseRetryAfter(value, now = Date.now()) {
  if (value === undefined || value === null) return 60;
  const text = String(value).trim();
  if (!text) return 60;
  const seconds = Number(text);
  if (Number.isFinite(seconds) && seconds > 0)
    return Math.min(86400, Math.ceil(seconds));
  const dateMs = Date.parse(text);
  if (Number.isFinite(dateMs)) {
    const diff = Math.ceil((dateMs - now) / 1000);
    if (diff > 0) return Math.min(86400, diff);
  }
  return 60;
}

export async function requestPublicJson(
  urlString,
  { method = "GET", headers = {}, body, resolver = lookup, signal } = {},
) {
  const url = new URL(urlString);
  if (url.protocol !== "https:")
    throw new Error("استخدم رابط HTTPS عام فقط.");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolver(hostname, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some((item) => !publicAddress(item.address))
  )
    throw new Error("المصدر لازم يكون عنوان إنترنت عام.");
  const target = addresses[0];
  const payloadString =
    body !== undefined && typeof body !== "string"
      ? JSON.stringify(body)
      : body;
  const reqHeaders = {
    Accept: "application/json",
    "User-Agent": "MiniERP/1.0 (catalog integration)",
    ...headers,
  };
  if (payloadString !== undefined) {
    reqHeaders["Content-Length"] = Buffer.byteLength(payloadString);
  }
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers: reqHeaders,
        autoSelectFamily: false,
        family: target.family,
        lookup: (_host, _options, callback) =>
          callback(null, target.address, target.family),
        timeout: 20000,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
          : AbortSignal.timeout(25000),
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          const error = new Error(`المصدر رجّع HTTP ${res.statusCode}.`);
          if (res.statusCode === 401)
            error.message += " المفتاح أو بيانات الدخول غير مقبولة لدى المورد.";
          if (res.statusCode === 403)
            error.message +=
              " المورد رفض صلاحية الوصول لهذا الحساب أو عنوان الخادم.";
          if (res.statusCode === 404)
            error.message +=
              " المورد لا يعرف هذا المسار. استخدم رابط قائمة المنتجات الصحيح.";
          if (
            res.statusCode === 429 ||
            (res.statusCode === 503 && res.headers["retry-after"])
          ) {
            error.retryAfterSeconds = parseRetryAfter(
              res.headers["retry-after"],
            );
          }
          reject(error);
          return;
        }
        let size = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 3 * 1024 * 1024) {
            res.destroy();
            reject(
              new Error(
                "الرد أكبر من الحد المسموح. استخدم تقسيم الصفحات أو البحث.",
              ),
            );
          } else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch {
            reject(
              new Error(
                "المصدر لم يرجع JSON صالح. قد يحتاج هذا المصدر موائمًا خاصًا.",
              ),
            );
          }
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("انتهت مهلة الاتصال بالمصدر.")),
    );
    req.on("error", (err) => {
      if (signal?.aborted) return reject(err);
      if (
        err?.message === "انتهت مهلة الاتصال بالمصدر." ||
        err?.name === "TimeoutError"
      )
        return reject(new Error("انتهت مهلة الاتصال بالمصدر."));
      reject(new Error("تعذر الاتصال بالمصدر."));
    });
    if (payloadString !== undefined) req.write(payloadString);
    req.end();
  });
}

export async function requestSourceJson(
  source,
  key,
  resolver = lookup,
  signal,
) {
  const url = new URL(source.endpoint);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await resolver(hostname, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some((item) => !publicAddress(item.address))
  )
    throw new Error("المصدر لازم يكون عنوان إنترنت عام.");
  const target = addresses[0];
  const headers = {
    Accept: "application/json",
    "User-Agent": "MiniERP/1.0 (catalog integration)",
  };
  if (source.authType === "bearer") headers.Authorization = `Bearer ${key}`;
  if (source.authType === "header") headers[source.headerName] = key;
  const payload = await new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        headers,
        autoSelectFamily: false,
        family: target.family,
        lookup: (_host, _options, callback) =>
          callback(null, target.address, target.family),
        timeout: 20000,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
          : AbortSignal.timeout(25000),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          const error = new Error(`المصدر رجّع HTTP ${res.statusCode}.`);
          if (res.statusCode === 401)
            error.message += " المفتاح غير مقبول أو منتهي لدى المورد.";
          if (res.statusCode === 403)
            error.message +=
              " المورد رفض صلاحية الوصول لهذا الحساب أو عنوان الخادم.";
          if (res.statusCode === 404)
            error.message +=
              " المورد لا يعرف هذا المسار. استخدم رابط قائمة المنتجات المذكور في توثيقه، مثل /products.";
          if (res.statusCode === 406)
            error.message +=
              " هذا الرابط لا يقبل طلب بيانات المنتجات؛ قد يكون عنوان API أساسيًا وليس قائمة منتجات.";
          if (
            res.statusCode === 429 ||
            (res.statusCode === 503 && res.headers["retry-after"])
          ) {
            error.retryAfterSeconds = parseRetryAfter(
              res.headers["retry-after"],
            );
          }
          reject(error);
          return;
        }
        let size = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) {
            res.destroy();
            reject(
              new Error(
                "الرد أكبر من 2 ميجابايت. استخدم endpoint لصفحة واحدة.",
              ),
            );
          } else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch {
            reject(
              new Error(
                "المصدر لم يرجع JSON صالح. قد يحتاج هذا المصدر موائمًا خاصًا.",
              ),
            );
          }
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("انتهت مهلة الاتصال بالمصدر.")),
    );
    req.on("error", (err) => {
      if (signal?.aborted) return reject(err);
      if (
        err?.message === "انتهت مهلة الاتصال بالمصدر." ||
        err?.name === "TimeoutError"
      )
        return reject(new Error("انتهت مهلة الاتصال بالمصدر."));
      reject(new Error("تعذر الاتصال بالمصدر."));
    });
    req.end();
  });
  return payload;
}

async function readPage(source, key, resolver = lookup, signal, jsonReader) {
  const payload = await (jsonReader || requestSourceJson)(
    source,
    key,
    resolver,
    signal,
  );
  if (payload?.success === false || payload?.ok === false)
    throw new Error("المورد رجّع رسالة خطأ بدل قائمة المنتجات.");
  const mapping = source.autoDetect ? detectMapping(payload) : source.mapping;
  const products = normalizeProducts(payload, { ...source, mapping }).map(
    (product) => {
      if (product.image) {
        try {
          const image = new URL(product.image, source.endpoint);
          product.image = image.protocol === "https:" ? image.href : undefined;
        } catch {
          product.image = undefined;
        }
      }
      return product;
    },
  );
  if (
    new Set(products.map((product) => product.externalId)).size !==
    products.length
  )
    throw new Error(
      "المصدر يرجع أرقام منتجات مكررة. حدد معرفًا فريدًا لكل باقة.",
    );
  if (key && JSON.stringify(products).includes(key))
    throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
  const total = ["total", "data.total", "meta.total", "pagination.total"]
    .map((path) => fieldAt(payload, path))
    .find((value) => Number.isSafeInteger(value) && value >= 0);
  return {
    products: products.map((product) => ({
      ...product,
      fetchedAt: new Date().toISOString(),
    })),
    mapping,
    total,
    offsetPagination:
      Number.isSafeInteger(payload?.skip) &&
      payload.skip >= 0 &&
      Number.isSafeInteger(payload.limit) &&
      payload.limit > 0 &&
      total !== undefined
        ? { skip: payload.skip, limit: payload.limit }
        : undefined,
  };
}

export async function collectSourcePages(
  source,
  key,
  pageReader,
  wait = (ms) => delay(ms),
  signal,
) {
  const pagination = source.pagination;
  if (!pagination || pagination.mode === "none") return pageReader(source, key);
  const products = [];
  const seen = new Set();
  let position = pagination.start;
  let mapping;
  for (let page = 0; page < pagination.maxPages; page++) {
    signal?.throwIfAborted();
    const result = await pageReader(sourcePage(source, position), key);
    if (result.products.length || !mapping) mapping = result.mapping;
    for (const product of result.products) {
      if (seen.has(product.externalId))
        throw new Error(
          "المصدر كرر منتجات بين الصفحات. راجع معاملات الصفحات قبل الاستيراد.",
        );
      seen.add(product.externalId);
      products.push(product);
    }
    if (
      !result.products.length ||
      (result.total !== undefined && products.length >= result.total)
    )
      return { products, mapping };
    position += pagination.mode === "page" ? 1 : result.products.length;
    if (page + 1 < pagination.maxPages) await wait(pagination.delayMs);
  }
  throw new Error(
    "لم ينته الكتالوج ضمن عدد الصفحات المحدد. لم تُحفظ لقطة جزئية.",
  );
}

function sourcePage(source, position) {
  if (!source.pagination || source.pagination.mode === "none") return source;
  const endpoint = new URL(source.endpoint);
  endpoint.searchParams.set(source.pagination.parameter, String(position));
  endpoint.searchParams.set(
    source.pagination.sizeParameter,
    String(source.pagination.pageSize),
  );
  return { ...source, endpoint: endpoint.href };
}

export async function readSource(
  source,
  key,
  resolver = lookup,
  { signal, preview = false, jsonReader, postReader, wait, browse } = {},
) {
  if (isBulkepinEndpoint(source.endpoint)) {
    return readBulkepin(
      source,
      key,
      jsonReader ||
        ((page, token) => requestSourceJson(page, token, resolver, signal)),
      { signal, preview, wait, browse },
    );
  }
  if (isReloadlyEndpoint(source.endpoint)) {
    return readReloadly(source, key, {
      postJson:
        postReader ||
        ((url, body, headers) =>
          requestPublicJson(url, {
            method: "POST",
            body,
            headers,
            resolver,
            signal,
          })),
      getJson:
        jsonReader ||
        ((url, headers) =>
          requestPublicJson(url, {
            method: "GET",
            headers,
            resolver,
            signal,
          })),
      preview,
      browse,
      signal,
      wait,
    });
  }
  const endpoint = new URL(source.endpoint);
  if (
    ["https://epinby.com", "https://www.epinby.com"].includes(
      endpoint.origin,
    ) &&
    /^\/api\/v1(?:\/products)?\/?$/.test(endpoint.pathname)
  ) {
    endpoint.pathname = "/api/v1/products";
    source = {
      ...source,
      endpoint: endpoint.href,
      authType: "header",
      headerName: "X-API-KEY",
      pagination: {
        ...source.pagination,
        mode: "page",
        parameter: "page",
        sizeParameter: "per_page",
        pageSize: 100,
        start: 1,
      },
    };
  }
  const read = (page, token) =>
    readPage(page, token, resolver, signal, jsonReader);
  const pause = wait || ((ms) => delay(ms, undefined, { signal }));
  if (!source.pagination || source.pagination.mode === "none") {
    const first = await read(source, key);
    if (first.total === undefined || first.total <= first.products.length)
      return first;
    if (first.offsetPagination) {
      source = {
        ...source,
        pagination: {
          maxPages: 5000,
          delayMs: 1500,
          ...source.pagination,
          mode: "offset",
          parameter: "skip",
          sizeParameter: "limit",
          start: 0,
          pageSize: Math.min(first.offsetPagination.limit, 100),
        },
      };
      if (!preview) return collectSourcePages(source, key, read, pause, signal);
      if (!browse?.offset)
        return {
          ...first,
          page: {
            position: first.offsetPagination.skip,
            previous:
              first.offsetPagination.skip > 0
                ? Math.max(
                    0,
                    first.offsetPagination.skip - first.offsetPagination.limit,
                  )
                : null,
            next:
              first.offsetPagination.skip + first.products.length < first.total
                ? first.offsetPagination.skip + first.products.length
                : null,
          },
        };
    } else {
      if (preview) return { ...first, needsPagination: true };
      throw new Error(
        "المورد رجّع جزءًا من المنتجات. اضبط تقسيم الصفحات قبل المزامنة.",
      );
    }
  }
  if (preview) {
    const { start, mode, pageSize } = source.pagination;
    const position = browse?.offset ?? start;
    const result = await read(sourcePage(source, position), key);
    const search = (browse?.search || "").trim().toLocaleLowerCase();
    const filteredProducts = search
      ? result.products.filter(
          (product) =>
            product.name.toLocaleLowerCase().includes(search) ||
            product.externalId.toLocaleLowerCase().includes(search) ||
            (product.game || "").toLocaleLowerCase().includes(search),
        )
      : result.products;
    const step = mode === "page" ? 1 : result.products.length;
    const processed =
      mode === "page"
        ? (position - start) * pageSize + result.products.length
        : position + result.products.length;
    return {
      ...result,
      products: filteredProducts,
      page: {
        position,
        previous:
          position > start
            ? Math.max(start, position - (mode === "page" ? 1 : pageSize))
            : null,
        next:
          result.products.length &&
          (result.total === undefined || processed < result.total)
            ? position + step
            : null,
      },
    };
  }
  return collectSourcePages(source, key, read, pause, signal);
}
