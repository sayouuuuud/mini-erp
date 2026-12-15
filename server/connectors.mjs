import { validateRelations } from "./catalog-relations.mjs";
import { gameMedia, supplierImageUrl } from "./catalog-media.mjs";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { isBulkepinEndpoint, readBulkepin } from "./bulkepin.mjs";
import { catalogLink, describeCatalog, detectPagePagination, extractTemplateParam, findGameDetails, gameIdentifier, nextPage, supplierLink, supplierTemplateLink } from "./catalog-discovery.mjs";
import { isEpinbyEndpoint, readEpinby } from "./epinby.mjs";
import { isG2BulkEndpoint, readG2Bulk } from "./g2bulk.mjs";
import { isReloadlyEndpoint, readReloadly } from "./reloadly.mjs";
import {
  fieldAt,
  detectMapping,
  normalizeProducts,
  normalizeProductsDetailed,
  inspectPayload,
  parsePriceValue,
} from "./smart-mapper.mjs";

export {
  fieldAt,
  detectMapping,
  normalizeProducts,
  normalizeProductsDetailed,
  inspectPayload,
  parsePriceValue,
};

export function detectProvider(endpoint) {
  if (isBulkepinEndpoint(endpoint)) return "bulkepin";
  if (isReloadlyEndpoint(endpoint)) return "reloadly";
  if (isG2BulkEndpoint(endpoint)) return "g2bulk";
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
export function validateSource(input) {
  const url = new URL(input.endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error("استخدم رابط HTTPS بدون بيانات دخول أو fragment.");
  const catalogLinks = {};
  for (const name of ["catalogEndpoint", "gamesEndpoint", "docsUrl"]) {
    const value = input[name];
    if (value == null || value === "") continue;
    if (typeof value !== "string" || value.length > 2048)
      throw new Error("رابط التوثيق أو الكتالوج غير صالح.");
    if (!value.trim()) continue;
    if (name === "docsUrl") {
      const docs = new URL(value.trim());
      if (docs.protocol !== "https:" || docs.username || docs.password || docs.hash)
        throw new Error("استخدم رابط HTTPS عامًا للتوثيق.");
      catalogLinks[name] = docs.href;
    } else if (name === "catalogEndpoint") {
      catalogLinks[name] = supplierTemplateLink(value.trim(), url.href);
    } else {
      catalogLinks[name] = supplierLink(value.trim(), url.href);
    }
  }
  const templateParam = extractTemplateParam(catalogLinks.catalogEndpoint || "");
  const detailQueryParam = input.detailQueryParam || templateParam || "";
  if (detailQueryParam && (typeof detailQueryParam !== "string" ||
      !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(detailQueryParam)))
    throw new Error("اسم معامل تفاصيل اللعبة غير صالح.");
  if ((catalogLinks.gamesEndpoint || detailQueryParam) &&
      (!catalogLinks.gamesEndpoint || !catalogLinks.catalogEndpoint || !detailQueryParam ||
        catalogLinks.gamesEndpoint === catalogLinks.catalogEndpoint))
    throw new Error("حدد رابطين مختلفين للألعاب والباقات ومعامل ربط اللعبة.");
  const name = input.name?.trim() || url.hostname;
  const provider =
    ["bulkepin", "epinby", "g2bulk", "reloadly", "custom"].includes(input.provider)
      ? input.provider
      : detectProvider(url.href);
  const authType =
    input.authType ??
    (provider === "reloadly"
      ? "oauth2"
      : provider === "epinby" || provider === "g2bulk"
        ? "header"
        : "bearer");
  if (name.length > 100) throw new Error("اسم المصدر مطلوب، بحد أقصى 100 حرف.");
  if (!["bearer", "header", "query", "oauth2", "none"].includes(authType))
    throw new Error("طريقة تسجيل الدخول غير مدعومة.");
  const headerName =
    authType === "header"
      ? input.headerName || (provider === "epinby" ? "X-API-KEY" : provider === "g2bulk" ? "X-API-Key" : "")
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
  const queryParam =
    authType === "query"
      ? String(input.queryParam || "api_key").trim()
      : "";
  if (
    authType === "query" &&
    !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(queryParam)
  )
    throw new Error("اسم معامل المفتاح في الرابط غير صالح.");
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
    "platform", "deliveryType", "duration", "plan",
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
  const allowFreeOffers = input.allowFreeOffers === true;
  return {
    name,
    provider,
    endpoint: url.href,
    ...catalogLinks,
    ...(detailQueryParam && { detailQueryParam }),
    authType,
    headerName,
    queryParam,
    mapping,
    relations: validateRelations(input.relations),
    currency,
    autoDetect,
    allowFreeOffers,
    syncEnabled,
    intervalSeconds,
    selectedIds: normalizedSelectedIds,
    pagination,
  };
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

const BLOCKED_REDIRECT_RE = /\/(?:blocked|challenge|captcha|cdn-cgi\/)/i;

function resolveSafeRedirect(location, baseUrl) {
  if (!location || typeof location !== "string") return null;
  if (BLOCKED_REDIRECT_RE.test(location)) {
    const err = new Error(
      "المورد أو جدار الحماية (Cloudflare) حظر عنوان الخادم الحالي وحوّل الطلب إلى صفحة حظر. تواصل مع المورد لإضافة IP الخادم لقائمة السماح.",
    );
    err.blocked = true;
    throw err;
  }
  return supplierLink(location, baseUrl);
}

export async function requestPublicJson(
  urlString,
  { method = "GET", headers = {}, body, resolver = lookup, signal, _redirects = 0,
    format = "json", maxBytes = 3 * 1024 * 1024, maxRedirects = 2 } = {},
) {
  const url = new URL(urlString);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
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
        if ([301, 302, 307, 308].includes(res.statusCode) && method === "GET" && _redirects < maxRedirects) {
          res.resume();
          try {
            const nextUrl = resolveSafeRedirect(res.headers.location, url.href);
            if (nextUrl && nextUrl !== url.href) {
              resolve(requestPublicJson(nextUrl, { method, headers, body, resolver, signal, format, maxBytes, maxRedirects, _redirects: _redirects + 1 }));
              return;
            }
          } catch (err) {
            err.statusCode = res.statusCode;
            reject(err);
            return;
          }
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          const error = new Error(`المصدر رجّع HTTP ${res.statusCode}.`);
          error.statusCode = res.statusCode;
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
          if (size > maxBytes) {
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
            const text = Buffer.concat(chunks).toString();
            resolve(format === "text" ? text : JSON.parse(text));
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
  options = {},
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
  if (source.authType === "query" && key) {
    url.searchParams.set(source.queryParam || "api_key", key);
  }
  if (options?.conditional?.etag) headers["If-None-Match"] = options.conditional.etag;
  if (options?.conditional?.lastModified) headers["If-Modified-Since"] = options.conditional.lastModified;
  const redirects = options._redirects || 0;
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
        if (res.statusCode === 304 && options?.conditional) {
          res.resume();
          resolve({
            _notModified: true,
            etag: res.headers.etag || options.conditional.etag,
            lastModified: res.headers["last-modified"] || options.conditional.lastModified,
          });
          return;
        }
        if ([301, 302, 307, 308].includes(res.statusCode) && redirects < (options.maxRedirects ?? 2)) {
          res.resume();
          try {
            const nextUrl = resolveSafeRedirect(res.headers.location, source.endpoint);
            if (nextUrl && nextUrl !== source.endpoint) {
              resolve(requestSourceJson({ ...source, endpoint: nextUrl }, key, resolver, signal, {
                ...options,
                _redirects: redirects + 1,
              }));
              return;
            }
          } catch (err) {
            err.statusCode = res.statusCode;
            reject(err);
            return;
          }
        }
        if (res.statusCode !== 200) {
          res.resume();
          const error = new Error(`المصدر رجّع HTTP ${res.statusCode}.`);
          error.statusCode = res.statusCode;
          error.blocked = res.headers["cf-mitigated"] === "challenge" || BLOCKED_REDIRECT_RE.test(res.headers.location || "");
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
        if (options?.onCacheHeaders && (res.headers.etag || res.headers["last-modified"])) {
          options.onCacheHeaders({
            etag: res.headers.etag,
            lastModified: res.headers["last-modified"],
          });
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

function safeReview(review, source, key) {
  if (!review) return undefined;
  return {
    ...review,
    examples: review.examples.map(item => ({ ...item, image: supplierImageUrl(item.image, source.endpoint) }))
      .filter(item => !key || !JSON.stringify(item).includes(key)),
  };
}

async function readPage(source, key, resolver, signal, jsonReader, pause, preview = false, aiAssist, browse) {
  signal?.throwIfAborted();
  const payload = await (jsonReader || requestSourceJson)(source, key, resolver, signal);
  signal?.throwIfAborted();
  if (payload?._notModified) {
    return {
      notModified: true,
      products: [],
      skippedCount: 0,
      totalRows: 0,
      etag: payload.etag,
      lastModified: payload.lastModified,
    };
  }
  const envelopeStatus = String(payload?.status ?? "").trim().toLowerCase();
  if (
    payload?.success === false ||
    payload?.ok === false ||
    ["error", "failed", "fail"].includes(envelopeStatus)
  ) {
    const rawMsg =
      typeof payload?.message === "string"
        ? payload.message
        : typeof payload?.error === "string"
          ? payload.error
          : typeof payload?.error?.message === "string"
            ? payload.error.message
            : "";
    const cleanMsg = rawMsg.replace(/[\r\n\t]+/g, " ").trim().slice(0, 140);
    const safeMsg = cleanMsg && (!key || !cleanMsg.includes(key)) ? cleanMsg : "";
    const err = new Error(
      safeMsg
        ? `المورد رجّع رسالة خطأ: ${safeMsg}`
        : "المورد رجّع رسالة خطأ بدل قائمة المنتجات.",
    );
    err.supplierError = true;
    throw err;
  }
  const paging = nextPage(payload, source.endpoint);
  const totals = () => ["total", "data.total", "meta.total", "pagination.total"]
    .map(path => fieldAt(payload, path))
    .find(value => Number.isSafeInteger(value) && value >= 0);
  const details = (source.autoDetect || source.gamesEndpoint) ? findGameDetails(payload, source) : null;
  if (details) {
    if (source._readingGameDetail) throw new Error("رابط تفاصيل اللعبة يرجع قائمة ألعاب أخرى. لم تُحفظ لقطة جزئية.");
    const { list, path, references } = details;
    const gameIds = new Set();
    const resolved = list.map((game, index) => {
      const id = gameIdentifier(game, source.detailQueryParam);
      const name = game?.name ?? game?.title;
      if (!["string", "number"].includes(typeof id) || !String(id).trim() ||
          typeof name !== "string" || !name.trim() || !references[index])
        throw new Error("بعض الألعاب لا تتضمن رابط تفاصيل أو معرّفًا صالحًا. لم تُحفظ لقطة جزئية.");
      const rawId = String(id).trim();
      const externalId = source.gamesEndpoint ? "catalog:game:" + encodeURIComponent(rawId) : rawId;
      if (gameIds.has(externalId)) throw new Error("معرّف اللعبة مكرر في قائمة المورد.");
      gameIds.add(externalId);
      const endpoint = supplierLink(references[index].value, source.endpoint);
      const media = gameMedia(game);
      if (media.gameImage) media.gameImage = supplierImageUrl(media.gameImage, source.endpoint);
      const countRaw = Number(game.offers_count ?? game.packages_count ?? game.products_count ?? game.variants_count);
      const offerCount = Number.isSafeInteger(countRaw) && countRaw >= 0 ? countRaw : undefined;
      return { externalId, rawId, name: name.trim(), endpoint, media, offerCount,
        sections: Array.isArray(game.categories) ? game.categories : [] };
    });
    const products = [];
    let skippedCount = 0;
    let child;
    const failedParents = [];
    const gameOffset = preview ? source._gameOffset ?? 0 : 0;
    const grid = preview && browse?.gamesFirst;
    const query = grid ? (browse.search || "").trim().toLocaleLowerCase() : "";
    const candidates = query ? resolved.filter(game => game.name.toLocaleLowerCase().includes(query)) : resolved;
    const pageSize = grid ? 12 : source._docsProbe ? 1 : 3;
    const pageGames = preview ? candidates.slice(gameOffset, gameOffset + pageSize) : candidates;
    const chosen = grid && browse.category ? pageGames.find(game => game.externalId === browse.category) : null;
    if (grid && browse.category && !chosen)
      throw new Error("اللعبة مش موجودة في الصفحة الحالية. اختارها من قائمة الألعاب.");
    const selection = source.selectedIds;
    const selectGame = (game, id) => id === game.externalId ||
      (source.gamesEndpoint && id === game.rawId) ||
      id.startsWith(encodeURIComponent(game.externalId) + ":") ||
      id === "game:" + game.name.normalize("NFKC").trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
    const seekById = selection?.every(id => id.startsWith("game:") || id.startsWith("catalog:game:") ||
      id.startsWith("catalog%3Agame%3A") || resolved.some(game => selectGame(game, id)));
    const sample = grid ? (chosen ? [chosen] : [])
      : preview ? pageGames : seekById ? resolved.filter(game => selection.some(id => selectGame(game, id))) : resolved;
    const nextGameOffset = preview && gameOffset + pageGames.length < candidates.length
      ? gameOffset + pageGames.length : undefined;
    for (const game of sample) {
      if (pause) await pause(Math.max(1200, source.pagination?.delayMs || 0));
      let detail;
      try {
        detail = await readSource(
          { ...source, endpoint: game.endpoint, _readingGameDetail: true, _readingGameDirectory: false,
            pagination: source.gamesEndpoint ? source.pagination : { ...source.pagination, mode: "none" } },
          key, resolver, { signal, jsonReader, wait: pause, aiAssist, preview: source._docsProbe === true },
        );
        if (source._allowPartial && detail.skippedCount)
          throw new Error("بعض الباقات رجعت ببيانات غير صالحة.");
      } catch (error) {
        if (!source._allowPartial || preview || signal?.aborted || error?.retryAfterSeconds ||
            [401, 403, 429].includes(error?.statusCode) || /بيانات اعتماد/.test(error?.message)) throw error;
        failedParents.push({ id: game.externalId, name: game.name, reason: "تعذر تحديث تفاصيل اللعبة." });
        continue;
      }
      skippedCount += detail.skippedCount || 0;
      child ??= detail.discovery;
      for (const product of detail.products) {
        const section = game.sections.find(section => product.categoryExternalId &&
          String(section.id ?? section.category_id) === product.categoryExternalId);
        const sectionImage = supplierImageUrl(gameMedia(section).gameImage, source.endpoint);
        products.push({
          ...product,
          ...(source.gamesEndpoint && { legacyExternalId: product.externalId, legacyParentExternalId: game.rawId }),
          ...(section && {
            categoryName: section.name || product.categoryName,
            sectionImage: sectionImage ?? product.sectionImage,
            image: product.image ?? sectionImage,
          }),
          externalId: `${encodeURIComponent(game.externalId)}:${encodeURIComponent(product.externalId)}`,
          parentExternalId: game.externalId,
          game: game.name,
          gameImage: game.media.gameImage ?? product.gameImage,
          gameDescription: game.media.gameDescription ?? product.gameDescription,
        });
      }
    }
    const offerOffset = grid ? browse.offerOffset ?? 0 : 0;
    const directory = grid ? {
      kind: "", kinds: [], categories: pageGames.map(game => ({
        id: game.externalId, name: game.name, image: game.media.gameImage,
        ...(game.offerCount !== undefined ? { offerCount: game.offerCount } : {}),
      })),
      offset: gameOffset, search: browse.search || "", category: chosen?.externalId || "",
      nextOffset: null, offerOffset, offerTotal: products.length,
    } : undefined;
    if (key && JSON.stringify([products, directory]).includes(key))
      throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
    const directoryPagination = source.gamesEndpoint ? detectPagePagination(payload, source.endpoint) : null;
    let directoryNext = paging?.url;
    if (!directoryNext && directoryPagination?.currentPage < directoryPagination?.lastPage) {
      const url = new URL(source.endpoint);
      url.searchParams.set(directoryPagination.parameter, String(directoryPagination.currentPage + 1));
      directoryNext = url.href;
    }
    return {
      products: grid ? products.slice(offerOffset, offerOffset + 20) : products,
      skippedCount, totalRows: list.length, gameCount: list.length, browse: directory,
      readCount: products.length + skippedCount,
      ...(failedParents.length && { failedParents }),
      sampled: preview, total: totals(), nextLink: directoryNext, nextGameOffset,
      pageEndpoint: source.endpoint,
      discovery: describeCatalog(source, {
        catalogLinkPath: source._catalogLinkPath,
        parentPath: path, detailPaths: [...new Set(references.map(ref => ref.path))],
        child, paging: paging && { path: paging.path, parameter: paging.parameter },
      }),
    };
  }
  let mapping;
  try {
    mapping = source.autoDetect ? detectMapping(payload) : source.mapping;
  } catch (error) {
    const advertised = source.autoDetect ? catalogLink(payload) : null;
    if (advertised && !source._followedCatalog && !source._readingGameDetail) {
      const endpoint = supplierLink(advertised.value, source.endpoint);
      if (endpoint === source.endpoint) throw new Error("المورد رجّع تكرارًا في رابط الكتالوج.");
      await pause(source.pagination?.delayMs ?? 1500);
      return readPage({ ...source, endpoint, _followedCatalog: true,
        _catalogLinkPath: advertised.path }, key, resolver, signal, jsonReader, pause, preview, aiAssist, browse);
    }
    const hasOfferContainer = ["products", "items", "offers", "packages", "data.products", "data.items", "data.offers", "data.packages"]
      .some((path) => Array.isArray(fieldAt(payload, path)));
    const directoryOnly = !hasOfferContainer && ["categories", "data.categories", "games", "data.games"]
      .map((path) => fieldAt(payload, path))
      .find(
        (list) =>
          Array.isArray(list) &&
          list.length > 0 &&
          list.slice(0, 3).every(
            (row) =>
              row &&
              typeof row === "object" &&
              (typeof row.name === "string" || typeof row.title === "string") &&
              (row.game_code != null ||
                row.game_id != null ||
                row.category_id != null ||
                row.code != null ||
                row.id != null),
          ),
      );
    if (directoryOnly && !source.gamesEndpoint && !source._readingGameDetail) {
      const dirErr = new Error(
        "هذا الرابط يرجّع قائمة ألعاب/تصنيفات بدون سعر للمنتجات. أضف رابط التوثيق لاكتشاف رابط الباقات ومعامل اللعبة تلقائيًا، أو حدّد رابط الألعاب ورابط الباقات في قسم «توثيق المورد ومسارات الكتالوج».",
      );
      dirErr.gamesDirectoryOnly = true;
      throw dirErr;
    }
    if (aiAssist && !signal?.aborted) {
      const message = await aiAssist(source, payload, signal);
      signal?.throwIfAborted();
      if (message) error.message += " " + message;
    }
    const inspected = inspectPayload(payload, "", key);
    if (error && typeof error === "object") {
      error.availableContainers = inspected.availableContainers;
    }
    throw error;
  }
  let detailed;
  try {
    detailed = normalizeProductsDetailed(payload, { ...source, mapping });
  } catch (error) {
    if (error.review) error.review = safeReview(error.review, source, key);
    if (aiAssist && !signal?.aborted) {
      const message = await aiAssist(source, payload, signal);
      signal?.throwIfAborted();
      if (message) error.message += " " + message;
    }
    throw error;
  }
  const products = detailed.products.map((product) => {
    if (product.image) product.image = supplierImageUrl(product.image, source.endpoint);
    if (product.gameImage) product.gameImage = supplierImageUrl(product.gameImage, source.endpoint);
    if (product.sectionImage) product.sectionImage = supplierImageUrl(product.sectionImage, source.endpoint);
    return product;
  });
  if (
    new Set(products.map((product) => product.externalId)).size !==
    products.length
  )
    throw new Error(
      "المصدر يرجع أرقام منتجات مكررة. حدد معرفًا فريدًا لكل باقة.",
    );
  if (key && JSON.stringify(products).includes(key))
    throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
  const inspected = inspectPayload(payload, mapping.items, key);
  const total = totals();
  const pagePagination = detectPagePagination(payload, source.endpoint);
  return {
    products: products.map((product) => ({
      ...product,
      fetchedAt: new Date().toISOString(),
    })),
    mapping,
    skippedCount: detailed.skippedCount,
    excludedReasons: detailed.excludedReasons,
    review: safeReview(detailed.review, source, key),
    provenance: detailed.provenance,
    layers: detailed.layers,
    classifications: detailed.classifications,
    totalRows: mapping.items?.includes("[].")
      ? (fieldAt(payload, mapping.items.split("[].")[0])?.length ?? detailed.totalRows)
      : detailed.totalRows,
    availableFields: inspected.availableFields,
    availableContainers: inspected.availableContainers,
    total,
    nextLink: paging?.url,
    discovery: describeCatalog(source, {
      mapping, catalogLinkPath: source._catalogLinkPath, paging: paging && { path: paging.path, parameter: paging.parameter },
    }),
    offsetPagination:
      Number.isSafeInteger(payload?.skip) &&
      payload.skip >= 0 &&
      Number.isSafeInteger(payload.limit) &&
      payload.limit > 0 &&
      total !== undefined
        ? { skip: payload.skip, limit: payload.limit }
        : undefined,
    pagePagination,
  };
}

export async function collectSourcePages(
  source,
  key,
  pageReader,
  wait = (ms) => delay(ms),
  signal,
  initial,
) {
  const pagination = source.pagination;
  if (!pagination || pagination.mode === "none") return pageReader(source, key);
  const products = [];
  const seen = new Set();
  let position = pagination.start;
  let mapping;
  let discovery;
  let advertisedTotal;
  let skippedCount = 0;
  let totalRows = 0;
  const excludedReasons = {};
  const failedParents = [];
  const provenance = {};
  let readCount = 0;
  for (let page = 0; page < pagination.maxPages; page++) {
    signal?.throwIfAborted();
    const result = page === 0 && initial ? initial : await pageReader(sourcePage(source, position), key);
    if (result.products.length || !mapping) mapping = result.mapping;
    discovery ??= result.discovery;
    advertisedTotal ??= result.total;
    skippedCount += result.skippedCount || 0;
    readCount += result.readCount ?? result.products.length + (result.skippedCount || 0);
    if (result.provenance) Object.assign(provenance, result.provenance);
    if (result.failedParents) failedParents.push(...result.failedParents);
    for (const [reason, count] of Object.entries(result.excludedReasons || {}))
      excludedReasons[reason] = (excludedReasons[reason] || 0) + count;
    totalRows += result.totalRows ?? result.products.length + (result.skippedCount || 0);
    for (const product of result.products) {
      if (seen.has(product.externalId))
        throw new Error(
          "المصدر كرر منتجات بين الصفحات. راجع معاملات الصفحات قبل الاستيراد.",
        );
      seen.add(product.externalId);
      products.push(product);
    }
    if (
      !(result.totalRows ?? result.products.length) ||
      (advertisedTotal !== undefined && totalRows >= advertisedTotal) ||
      (pagination.mode === "page" && result.pagePagination && result.pagePagination.currentPage >= result.pagePagination.lastPage)
    ) {
      if (advertisedTotal !== undefined && totalRows < advertisedTotal)
        throw new Error("المورد أنهى الصفحات قبل اكتمال العدد المعلن. لم تُحفظ لقطة جزئية.");
      return { products, mapping, skippedCount, totalRows, discovery, excludedReasons, failedParents, provenance, readCount };
    }
    position +=
      pagination.mode === "page"
        ? 1
        : (result.totalRows ?? result.products.length + (result.skippedCount || 0));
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
  { signal, preview = false, jsonReader, postReader, wait, browse, continuation, aiAssist, metrics, allowPartial = false, discoveryCache, conditional, onCacheHeaders } = {},
) {
  if (metrics) {
    const count = reader => (...args) => {
      metrics.requests++;
      return reader(...args);
    };
    const reloadly = !source.gamesEndpoint && isReloadlyEndpoint(source.catalogEndpoint || source.endpoint);
    jsonReader = reloadly
      ? count(jsonReader || ((url, headers) => requestPublicJson(url, { headers, resolver, signal })))
      : count(jsonReader || ((page, token) => requestSourceJson(page, token, resolver, signal, {
          conditional: page.endpoint === (source.catalogEndpoint || source.endpoint) && !preview ? conditional : undefined,
          onCacheHeaders: page.endpoint === (source.catalogEndpoint || source.endpoint) && !preview ? onCacheHeaders : undefined,
        })));
    if (reloadly) postReader = count(postReader || ((url, body, headers) =>
      requestPublicJson(url, { method: "POST", body, headers, resolver, signal })));
  }
  const epinbyEndpoint = source.catalogEndpoint || source.endpoint;
  const canonicalEpinbyDirectory = !source.gamesEndpoint ||
    (isEpinbyEndpoint(source.gamesEndpoint) && /\/games\/?$/.test(new URL(source.gamesEndpoint).pathname) &&
      source.detailQueryParam === "game_id");
  if (!source._readingGameDetail && !source._docsProbe && canonicalEpinbyDirectory && isEpinbyEndpoint(epinbyEndpoint)) {
    return readEpinby({ ...source, endpoint: epinbyEndpoint }, key, jsonReader ||
      ((page, token) => requestSourceJson(page, token, resolver, signal)),
    { signal, preview, wait, browse, allowPartial, discoveryCache });
  }
  const g2bulkEndpoint = source.catalogEndpoint || source.endpoint;
  if (!source._readingGameDetail && !source._docsProbe && !source.gamesEndpoint && isG2BulkEndpoint(g2bulkEndpoint)) {
    return readG2Bulk({ ...source, endpoint: g2bulkEndpoint }, key, jsonReader ||
      ((page, token) => requestSourceJson(page, token, resolver, signal)),
    { signal, preview, wait, browse, allowPartial, discoveryCache });
  }
  if (source.gamesEndpoint && !source._readingGameDetail) {
    source = { ...source, endpoint: source.gamesEndpoint, _readingGameDirectory: true };
  } else if (source.catalogEndpoint && !source._readingGameDetail) {
    source = { ...source, endpoint: source.catalogEndpoint, catalogEndpoint: undefined };
  }
  if (!source._readingGameDetail && !source._readingGameDirectory && !source._docsProbe && isBulkepinEndpoint(source.endpoint)) {
    return readBulkepin(
      source,
      key,
      jsonReader ||
        ((page, token) => requestSourceJson(page, token, resolver, signal)),
      { signal, preview, wait, browse, allowPartial, discoveryCache },
    );
  }
  if (!source._readingGameDetail && !source._readingGameDirectory && !source._docsProbe && isReloadlyEndpoint(source.endpoint)) {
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
      allowPartial,
    });
  }
  source = { ...source, _allowPartial: allowPartial };
  const pause = wait || ((ms) => delay(ms, undefined, { signal }));
  const read = (page, token) =>
    readPage(page, token, resolver, signal, jsonReader, pause, preview, aiAssist, browse);
  if (source._readingGameDirectory || !source.pagination || source.pagination.mode === "none") {
    const previewSource = preview && continuation
      ? { ...source, endpoint: supplierLink(continuation.url, source.endpoint), _gameOffset: continuation.gameOffset }
      : source;
    const first = await read(previewSource, key);
    if (first.notModified) return first;
    if (preview && (first.nextLink || first.nextGameOffset !== undefined || continuation)) {
      const position = continuation?.position ?? 0;
      const pageEndpoint = first.pageEndpoint || previewSource.endpoint;
      const nextUrl = first.nextGameOffset !== undefined ? pageEndpoint : first.nextLink;
      const pageKey = (url, offset) => createHash("sha256")
        .update(JSON.stringify([url, offset ?? 0])).digest("base64url").slice(0, 22);
      const trail = [...(continuation?.trail ?? []), pageKey(pageEndpoint, continuation?.gameOffset)];
      if (nextUrl && trail.includes(pageKey(nextUrl, first.nextGameOffset)))
        throw new Error("المورد رجّع تكرارًا في روابط الصفحات.");
      const search = first.browse ? "" : (browse?.search || "").trim().toLocaleLowerCase();
      const products = search ? first.products.filter(product =>
        [product.name, product.game, product.externalId].some(value => value?.toLocaleLowerCase().includes(search))
      ) : first.products;
      return {
        ...first, products, nextLink: undefined, needsPagination: !!nextUrl,
        continuation: nextUrl && position + 1 < (source.pagination?.maxPages ?? 5000)
          ? { url: nextUrl, position: position + 1, trail, gameOffset: first.nextGameOffset } : undefined,
      };
    }
    if (first.nextLink) {
      const origin = new URL(source.endpoint).origin;
      const visited = new Set([new URL(source.endpoint).href]);
      const ids = new Set(first.products.map(p => p.externalId));
      const products = [...first.products];
      let skippedCount = first.skippedCount || 0;
      let totalRows = first.totalRows;
      const excludedReasons = { ...first.excludedReasons };
      const failedParents = [...(first.failedParents || [])];
      let readCount = first.readCount ?? first.products.length + skippedCount;
      let next = first.nextLink;
      const maxPages = Math.min(source.pagination?.maxPages || 5000, 5000);
      for (let page = 1; next; page++) {
        signal?.throwIfAborted();
        if (page >= maxPages) throw new Error("لم ينته الكتالوج ضمن عدد الصفحات المحدد. لم تُحفظ لقطة جزئية.");
        const url = supplierLink(next, origin);
        if (visited.has(url)) throw new Error("المورد رجّع تكرارًا في روابط الصفحات.");
        visited.add(url);
        await pause(source.pagination?.delayMs ?? 1500);
        const result = await read({ ...source, endpoint: url }, key);
        skippedCount += result.skippedCount || 0;
        readCount += result.readCount ?? result.products.length + (result.skippedCount || 0);
        if (result.failedParents) failedParents.push(...result.failedParents);
        for (const [reason, count] of Object.entries(result.excludedReasons || {}))
          excludedReasons[reason] = (excludedReasons[reason] || 0) + count;
        totalRows += result.totalRows;
        for (const product of result.products) {
          if (ids.has(product.externalId)) throw new Error("المصدر كرر منتجات بين الصفحات. لم تُحفظ لقطة جزئية.");
          ids.add(product.externalId);
          products.push(product);
        }
        next = result.nextLink;
      }
      if (first.total !== undefined && totalRows < first.total)
        throw new Error("المورد أنهى الصفحات قبل اكتمال العدد المعلن. لم تُحفظ لقطة جزئية.");
      return { products, mapping: first.mapping, skippedCount, totalRows, discovery: first.discovery, excludedReasons, failedParents, readCount };
    }
    if (first.total === undefined || first.total <= (first.totalRows ?? first.products.length + (first.skippedCount || 0))) {
      const search = preview && !first.browse ? browse?.search?.trim().toLocaleLowerCase() : "";
      return search ? { ...first, products: first.products.filter(product =>
        [product.name, product.game, product.externalId].some(value => value?.toLocaleLowerCase().includes(search))) } : first;
    }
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
      if (!preview)
        return collectSourcePages(source, key, read, pause, signal, first.offsetPagination.skip === 0 ? first : undefined);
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
              first.offsetPagination.skip + first.totalRows < first.total
                ? first.offsetPagination.skip + first.totalRows
                : null,
          },
        };
    } else if (first.pagePagination) {
      source = {
        ...source,
        pagination: {
          maxPages: 5000,
          delayMs: 1500,
          ...source.pagination,
          mode: "page",
          parameter: first.pagePagination.parameter,
          sizeParameter: first.pagePagination.sizeParameter,
          start: 1,
          pageSize: first.pagePagination.perPage,
        },
      };
      if (!preview)
        return collectSourcePages(source, key, read, pause, signal, first.pagePagination.currentPage === 1 ? first : undefined);
      if (!browse?.offset)
        return {
          ...first,
          page: {
            position: first.pagePagination.currentPage,
            previous: first.pagePagination.currentPage > 1 ? first.pagePagination.currentPage - 1 : null,
            next: first.pagePagination.currentPage < first.pagePagination.lastPage ? first.pagePagination.currentPage + 1 : null,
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
    const step = mode === "page" ? 1 : (result.totalRows ?? result.products.length + (result.skippedCount || 0));
    const processed =
      mode === "page"
        ? (position - start) * pageSize + (result.totalRows ?? result.products.length + (result.skippedCount || 0))
        : position + (result.totalRows ?? result.products.length + (result.skippedCount || 0));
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
