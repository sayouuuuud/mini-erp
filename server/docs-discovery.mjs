import { parseDocument } from "yaml";
import { supplierLink } from "./catalog-discovery.mjs";
import { requestPublicJson, requestSourceJson, readSource, validateSource } from "./connectors.mjs";

const limit = 4;
const pathWords = /(?:^|\/|[-_])(catalogs?|products?|offers?|packages?|items?|games|categories|variants|listings|topups?|giftcards?|vouchers?)(?=$|\/|[-_])/i;
const actionWords = /(?:order|buy|purchase|checkout|balance|withdraw|payment|pay|transaction|create|delete|update|redeem|submit|account|user|cancel|webhook|auth|secret)/i;
const allowedHeader = /^(?:x-)?(?:[a-z0-9]+-)*api-?key$/i;
const gameParameter = /^(?:game[_-]?id|game[_-]?key)$/i;
const parameterName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

function safeCatalogRoute(value, supplierBase) {
  try {
    const href = supplierLink(value, supplierBase);
    const url = new URL(href);
    if (!/^\/[a-z0-9/_-]+\/?$/i.test(url.pathname) || url.search ||
        actionWords.test(url.pathname) || !pathWords.test(url.pathname)) return null;
    return href;
  } catch {
    return null;
  }
}

function authFromText(text) {
  const header = /\b(?:x-(?:[a-z0-9]+-)*api-key|api-key)\b/i.exec(text)?.[0];
  return header ? { authType: "header", headerName: header }
    : /\bBearer\b/i.test(text) ? { authType: "bearer", headerName: "" } : null;
}

function specFromText(text) {
  try {
    if (text.trimStart().startsWith("{")) return JSON.parse(text);
    if (/^(?:openapi|swagger):/m.test(text)) {
      const document = parseDocument(text, { schema: "core" });
      if (!document.errors.length) return document.toJS({ maxAliasCount: 0 });
    }
  } catch {
    throw new Error("ملف OpenAPI غير صالح.");
  }
  return null;
}

function docsSchemaLink(text, docsUrl, supplierBase) {
  const raw = /(?:\b(?:spec-url|data-url|url|specUrl)\s*[:=]\s*["'])([^"'\s]+(?:\.json|\.ya?ml|\/(?:openapi|swagger|api-docs)))(?:["'])/i.exec(text)?.[1];
  if (!raw) return null;
  try {
    const link = new URL(raw, docsUrl);
    if (![new URL(docsUrl).origin, new URL(supplierBase).origin].includes(link.origin) ||
        link.protocol !== "https:" || link.username || link.password || link.search || link.hash ||
        link.href === docsUrl) return null;
    return link.href;
  } catch {
    return null;
  }
}

function parseOperations(spec, text, base) {
  const entries = new Map();
  const add = (path, params, auth) => {
    const url = safeCatalogRoute(path, base);
    if (!url || (!entries.has(url) && entries.size >= 64)) return;
    const previous = entries.get(url);
    const names = [...new Set([...(previous?.params || []), ...params])]
      .filter(name => typeof name === "string" && parameterName.test(name));
    const leaf = new URL(url).pathname.split("/").filter(Boolean).at(-1);
    const role = /^(?:games|titles|categories)(?:[-_](?:list|catalog))?$/i.test(leaf) ? "games" : "offers";
    entries.set(url, { url, role, params: names.slice(0, 16), auth: auth ?? previous?.auth });
  };
  if (spec?.paths && typeof spec.paths === "object") {
    const schemes = spec.components?.securitySchemes ?? spec.securityDefinitions ?? {};
    const server = spec.servers?.[0]?.url || spec.basePath || "/";
    const mount = new URL(supplierLink(server, new URL(base).origin)).pathname.replace(/\/$/, "");
    for (const [path, operations] of Object.entries(spec.paths)) {
      const operation = operations?.get;
      if (!operation || typeof operation !== "object" || !path.startsWith("/")) continue;
      const isAbsolutePath = mount && (path === mount || path.startsWith(mount + "/"));
      const auth = (operation.security ?? spec.security ?? []).flatMap(item => Object.keys(item || {}))
        .map(name => schemes[name]).map(scheme => {
          if (scheme?.type === "apiKey" && scheme.in === "header" && allowedHeader.test(scheme.name))
            return { authType: "header", headerName: scheme.name };
          if (scheme?.type === "http" && scheme.scheme?.toLowerCase() === "bearer")
            return { authType: "bearer", headerName: "" };
          return null;
        }).find(Boolean);
      const params = [...(Array.isArray(operations.parameters) ? operations.parameters : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : [])];
      add((isAbsolutePath ? "" : mount) + path, params.map(parameter => {
        if (parameter?.$ref?.startsWith("#/components/parameters/"))
          parameter = spec.components?.parameters?.[parameter.$ref.split("/").at(-1)];
        return parameter?.in === "query" ? parameter.name : undefined;
      }), auth);
    }
  } else {
    const visible = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    const auth = authFromText(visible);
    const advertisedBase = /\b(?:api\s+)?base\s+url\s*:?\s+(https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9/_-]*)?)/i.exec(visible)?.[1];
    let mount = "";
    if (advertisedBase) {
      try { mount = new URL(supplierLink(advertisedBase, base)).pathname.replace(/\/$/, ""); }
      catch { /* An external base cannot be used for authenticated probes. */ }
    }
    const pattern = /\bGET\s+[\x60"' ]*((?:https:\/\/[a-z0-9.-]+(?::\d+)?)?\/[a-z0-9/_-]+)(\?[a-z0-9_=&.%{}-]+)?/gi;
    const matches = [...visible.matchAll(pattern)].slice(0, 150);
    matches.forEach((match, index) => {
      const group = visible.slice(match.index, Math.min(matches[index + 1]?.index ?? visible.length, match.index + 600));
      const names = [...new URLSearchParams(match[2] || "").keys()];
      names.push(...(group.match(/\b(?:game_id|gameId|page|per_page|page_size|limit|offset)\b/g) || []));
      const path = match[1];
      if (visible[match.index + match[0].length] === "{") return;
      const hasMount = mount && (path === mount || path.startsWith(mount + "/"));
      add(path.startsWith("/") && !hasMount ? mount + path : path, names, auth);
    });
  }
  return [...entries.values()];
}

async function getDocs(url, signal) {
  return requestPublicJson(url, {
    format: "text", maxBytes: 1500000, maxRedirects: 1,
    headers: { Accept: "application/json, application/yaml, text/html, text/plain, text/markdown" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
}

function paginationFrom(params) {
  const parameter = params.includes("page") ? "page" : params.includes("offset") ? "offset" : "";
  if (!parameter) return { mode: "none" };
  const sizeParameter = ["per_page", "page_size", "limit", "size"].find(name => params.includes(name)) || "limit";
  return {
    mode: parameter === "page" ? "page" : "offset", parameter, sizeParameter,
    pageSize: 20, start: parameter === "page" ? 1 : 0, maxPages: 5000, delayMs: 1500,
  };
}

export async function discoverSupplierDocs(source, {
  signal, getDocument = getDocs, getJson = (page, key, requestSignal) =>
    requestSourceJson(page, key, undefined, requestSignal, { maxRedirects: 0 }),
  rank, suggestMapping, log = () => {},
} = {}) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000);
  const docsUrl = new URL(validateSource(source).docsUrl || "");
  if (source.apiKey && [docsUrl.href, decodeURIComponent(docsUrl.href)].some(value => value.includes(source.apiKey)))
    throw new Error("رابط التوثيق لا يجب أن يحتوي على مفتاح المورد.");
  const record = (step, endpoint, status, outcome, resolution, message) => {
    let pathname = new URL(endpoint).pathname;
    if (source.apiKey && pathname.includes(source.apiKey)) pathname = "/";
    if (source.apiKey && message.includes(source.apiKey)) message = "تم تسجيل نتيجة المحاولة.";
    log({ timestamp: new Date().toISOString(), step, endpoint: pathname, status, outcome, resolution, message });
  };
  let operations;
  try {
    let text = await getDocument(docsUrl.href, signal);
    const embedded = docsSchemaLink(text, docsUrl.href, source.endpoint);
    if (embedded && (!source.apiKey || !embedded.includes(source.apiKey))) {
      record("docs", docsUrl.href, 200, "success", "openapi", "تم العثور على ملف OpenAPI مرتبط.");
      text = await getDocument(embedded, signal);
    }
    operations = parseOperations(specFromText(text), text, source.endpoint)
      .filter(operation => !source.apiKey || !JSON.stringify(operation).includes(source.apiKey));
    record("docs", embedded || docsUrl.href, 200, "success", "get_only", "تم استخراج مسارات قراءة الكتالوج من التوثيق.");
  } catch (error) {
    record("docs", docsUrl.href, error.statusCode, "failed", "", "تعذر قراءة ملف التوثيق العام.");
    throw new Error("تعذر قراءة ملف التوثيق. راجع الرابط وإمكانية الوصول العام.");
  }
  const games = operations.filter(row => row.role === "games").sort((a, b) =>
    Number(/\/games\/?$/i.test(b.url)) - Number(/\/games\/?$/i.test(a.url)));
  const offers = operations.filter(row => row.role === "offers").sort((a, b) =>
    Number(/\/products\/?$/i.test(b.url)) - Number(/\/products\/?$/i.test(a.url)));
  if (!offers.length) throw new Error("لم يعرض التوثيق مسار GET موثقًا لقائمة الباقات.");
  if (rank) {
    try {
      const order = await rank(offers.map(({ url, params }) => ({ path: new URL(url).pathname, params })), signal);
      const positions = new Map(order.map((path, index) => [path, index]));
      offers.sort((a, b) => (positions.get(new URL(a.url).pathname) ?? 999) - (positions.get(new URL(b.url).pathname) ?? 999));
    } catch {
      record("ai", docsUrl.href, undefined, "skipped", "local", "استُخدم ترتيب المسارات المحلي.");
    }
  }
  let attempts = 0;
  const cache = new Map();
  for (const offer of offers.slice(0, limit)) {
    const detailQueryParam = offer.params.find(name => gameParameter.test(name));
    const gameEndpoint = detailQueryParam ? games[0]?.url : undefined;
    const authOptions = [{ authType: source.authType, headerName: source.headerName }];
    if (offer.auth && (offer.auth.authType !== source.authType ||
      offer.auth.headerName.toLowerCase() !== (source.headerName || "").toLowerCase())) authOptions.push(offer.auth);
    for (const auth of authOptions) {
      if (attempts >= limit) break;
      const settings = {
        ...auth, docsUrl: docsUrl.href, catalogEndpoint: offer.url, gamesEndpoint: gameEndpoint || "",
        detailQueryParam: gameEndpoint ? detailQueryParam : "", pagination: paginationFrom(offer.params),
      };
      let lastPayload;
      let lastPage;
      let mappingUsed = false;
      async function reader(page, key) {
        signal.throwIfAborted();
        const url = new URL(supplierLink(page.endpoint, source.endpoint));
        const endpoint = url.origin + url.pathname;
        if (endpoint !== offer.url && endpoint !== gameEndpoint)
          throw new Error("مسار غير موثق ضمن تجربة المورد.");
        const cacheKey = JSON.stringify([url.href, page.authType, page.headerName]);
        lastPage = page;
        lastPayload = cache.get(cacheKey);
        if (lastPayload !== undefined) return lastPayload;
        if (attempts >= limit) throw new Error("انتهت محاولات اكتشاف المسارات.");
        attempts++;
        try {
          lastPayload = await getJson(page, key, signal);
          cache.set(cacheKey, lastPayload);
          record("probe", url.href, 200, "success", auth.authType,
            auth.authType === "header" ? "وصل رد الكتالوج باستخدام ترويسة " + auth.headerName + "."
              : auth.authType === "bearer" ? "وصل رد الكتالوج باستخدام مصادقة Bearer." : "وصل رد الكتالوج العام.");
          return lastPayload;
        } catch (error) {
          record("probe", url.href, error.statusCode, "failed",
            error.blocked || [403, 429].includes(error.statusCode) ? "stop" : "retry",
            "تعذر قراءة المسار بالإعداد الحالي.");
          throw error;
        }
      }
      try {
        let candidate = { ...source, ...validateSource({ ...source, ...settings }),
          gamesEndpoint: settings.gamesEndpoint, detailQueryParam: settings.detailQueryParam,
          _docsProbe: true };
        const preview = () => readSource(candidate, source.apiKey, undefined, {
          preview: true, jsonReader: reader, signal, wait: async () => {},
        });
        let response;
        try {
          response = await preview();
        } catch (error) {
          if (!suggestMapping || !lastPayload || error.statusCode || error.blocked) throw error;
          const suggestion = await suggestMapping(lastPage, lastPayload, signal);
          if (!suggestion?.mapping) throw error;
          candidate = { ...candidate, autoDetect: false, mapping: suggestion.mapping, relations: suggestion.relations };
          mappingUsed = true;
          response = await preview();
        }
        if (!response.products.length || response.skippedCount)
          throw new Error("المسار لا يحتوي باقات بأسعار موثوقة.");
        record("validation", offer.url, 200, "success", "ready_to_save", "نجحت معاينة باقات بتكلفة صالحة.");
        return {
          settings: { ...settings, ...(mappingUsed && {
            autoDetect: false, mapping: candidate.mapping, relations: candidate.relations ?? [],
          }) },
          products: response.products.slice(0, 4),
          attempts,
        };
      } catch (error) {
        signal.throwIfAborted();
        if (error.blocked || [403, 429].includes(error.statusCode)) {
          throw new Error("المورد حظر الطلبات أو طلب إبطاءها. توقفت المحاولات.");
        }
        record("validation", offer.url, error.statusCode, "failed", "next_documented_option",
          "لم تثبت صلاحية المسار لقراءة الباقات والأسعار.");
      }
    }
  }
  throw new Error("المسارات الموثقة لم ترجع باقات بأسعار صالحة. راجع سجل التشخيص.");
}
