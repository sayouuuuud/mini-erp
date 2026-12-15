import { inflateSync } from "node:zlib";
import { parseDocument } from "yaml";
import { extractTemplateParam, supplierLink, supplierTemplateLink } from "./catalog-discovery.mjs";
import { requestPublicJson, requestSourceJson, readSource, validateSource } from "./connectors.mjs";

const limit = 6;
const MAX_DOC_BYTES = 1_500_000;
const ALLOWED_DOC_EXT = /\.(?:json|ya?ml|md|txt|html?|pdf|har)$/i;
const pathWords = /(?:^|\/|[-_])(catalogs?|catalogues?|products?|offers?|packages?|items?|games|categories|category|variants|listings|topups?|giftcards?|vouchers?)(?=$|\/|[-_])/i;
const actionWords = /(?:^|\/|[-_])(orders?|buy|purchase|checkout|balance|withdraw|payments?|pay|transactions?|create|delete|update|redeem|submit|accounts?|users?|cancel|webhooks?|auth|secrets?|profiles?|export|eta|delivery|deposits?|hotels?|bookings?|nickname|checker|statement|subscription|mutations?|usage|changelog|sandbox|otp)(?=$|\/|[-_])/i;
const nonCatalogFolder = /\b(?:orders?|deposits?|sandbox|hotels?|id\s*checker|nickname|account|utilities|webhooks?|auth|authentication|payments?|billing|profile)\b/i;
const allowedHeader = /^(?:x-)?(?:[a-z0-9]+-)*api-?key$/i;
const allowedQueryParam = /^(?:api[_-]?key|apikey|access[_-]?token|token|key)$/i;
const gameParameter = /^(?:game[_-]?id|game[_-]?key|game[_-]?code|category[_-]?id|category[_-]?code|slug)$/i;
const pathGameParameter = /^(?:id|code|slug|game|game[_-]?id|game[_-]?key|game[_-]?code|category[_-]?id|category[_-]?code)$/i;
const productChildParam = /^(?:game|game[_-]?id|game[_-]?code|game[_-]?key|slug|code|category[_-]?id|category[_-]?code)$/i;
const parameterName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const scriptHintWords = /\b(?:endpoint|endpoints|api_?base|baseUrl|base_url|\/products|\/categories|\/games|\/offers|\/catalog)\b/i;

function safeCatalogRoute(value, supplierBase) {
  try {
    const templateParam = extractTemplateParam(value);
    if (templateParam) {
      if (!pathGameParameter.test(templateParam)) return null;
      const href = supplierTemplateLink(value, supplierBase);
      const probeUrl = new URL(href.replace(`{${templateParam}}`, "param"));
      if (!/^\/[a-z0-9/_-]+\/?$/i.test(probeUrl.pathname) || probeUrl.search ||
          actionWords.test(probeUrl.pathname) || !pathWords.test(probeUrl.pathname)) return null;
      const isGameParent = /\/(?:games?|categories|category|titles)\/param(?:\/|$)/i.test(probeUrl.pathname);
      const isProductGameChild = /\/(?:products?|catalogs?|catalogues?)\/param(?:\/|$)/i.test(probeUrl.pathname) &&
        productChildParam.test(templateParam);
      if (!isGameParent && !isProductGameChild) return null;
      return href;
    }
    const href = supplierLink(value, supplierBase);
    const url = new URL(href);
    if (!/^\/[a-z0-9/_-]+\/?$/i.test(url.pathname) || url.search ||
        actionWords.test(url.pathname) || !pathWords.test(url.pathname)) return null;
    return href;
  } catch {
    return null;
  }
}

function normalizeAuth(auth) {
  if (!auth || typeof auth !== "object") return null;
  const headerName = typeof auth.headerName === "string" ? auth.headerName.trim() : "";
  const queryParam = typeof auth.queryParam === "string" ? auth.queryParam.trim() : "";
  const inferredType =
    auth.authType && auth.authType !== "unknown"
      ? auth.authType
      : allowedQueryParam.test(queryParam)
        ? "query"
        : allowedHeader.test(headerName)
          ? "header"
          : "";
  if (inferredType === "header" && allowedHeader.test(headerName))
    return { authType: "header", headerName, queryParam: "" };
  if (inferredType === "query" && allowedQueryParam.test(queryParam))
    return { authType: "query", headerName: "", queryParam };
  if (inferredType === "bearer") return { authType: "bearer", headerName: "", queryParam: "" };
  if (inferredType === "none") return { authType: "none", headerName: "", queryParam: "" };
  return null;
}

function authFromText(text) {
  const xHeader = /\bx-(?:[a-z0-9]+-)*api-key\b/i.exec(text)?.[0];
  if (xHeader) return { authType: "header", headerName: xHeader, queryParam: "" };
  const queryMatch = /[?&](api[_-]?key|apikey|access[_-]?token)=/i.exec(text)?.[1];
  if (queryMatch) return { authType: "query", headerName: "", queryParam: queryMatch };
  const plainHeader = /\bapi-key\b/i.exec(text)?.[0];
  if (plainHeader) return { authType: "header", headerName: plainHeader, queryParam: "" };
  if (/\bBearer\b/i.test(text)) return { authType: "bearer", headerName: "", queryParam: "" };
  return null;
}

function authFromParams(params) {
  const matched = params.find(name => typeof name === "string" && allowedQueryParam.test(name));
  return matched ? { authType: "query", headerName: "", queryParam: matched } : null;
}

export function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return "";
  const chunks = [];
  const rawLatin = buffer.toString("latin1");

  const collectTextOperators = (content) => {
    // Extract parenthesized PDF text literals inside Tj / TJ / ' operators
    const unescapePdf = (str) =>
      str
        .replace(/\\([()\\])/g, "$1")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, " ")
        .replace(/\\[0-7]{1,3}/g, " ");
    const textBlockRe = /\bBT\b[\s\S]{1,30000}?\bET\b/g;
    let block;
    while ((block = textBlockRe.exec(content))) {
      const literalRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let lit;
      const lineParts = [];
      while ((lit = literalRe.exec(block[0]))) {
        const decoded = unescapePdf(lit[1]).replace(/[^\x20-\x7E\n\u0600-\u06FF]/g, " ");
        if (decoded.trim()) lineParts.push(decoded);
      }
      if (lineParts.length) chunks.push(lineParts.join(" "));
    }
  };

  collectTextOperators(rawLatin);

  // Also decompress FlateDecode streams
  let pos = 0;
  let streams = 0;
  while (streams < 120) {
    const startIdx = buffer.indexOf("stream", pos, "latin1");
    if (startIdx === -1) break;
    let dataStart = startIdx + 6;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a) dataStart += 1;
    const endIdx = buffer.indexOf("endstream", dataStart, "latin1");
    if (endIdx === -1) break;
    pos = endIdx + 9;
    streams++;
    const slice = buffer.subarray(dataStart, endIdx);
    if (!slice.length || slice.length > 512_000) continue;
    try {
      const inflated = inflateSync(slice, { maxOutputLength: 1_000_000 }).toString("latin1");
      collectTextOperators(inflated);
      if (chunks.join("\n").length > 200_000) break;
    } catch {
      /* non-zlib or image stream */
    }
  }

  return chunks.join("\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 200_000);
}

function specFromText(text) {
  try {
    if (text.trimStart().startsWith("{")) return JSON.parse(text);
    if (/^(?:openapi|swagger):/m.test(text)) {
      const document = parseDocument(text, { schema: "core" });
      if (!document.errors.length) return document.toJS({ maxAliasCount: 0 });
    }
  } catch {
    throw new Error("ملف التوثيق (JSON/OpenAPI) غير صالح.");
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

function extractScriptBlocks(text) {
  const blocks = [];
  const regex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(text)) && blocks.length < 24) {
    const content = match[1] || "";
    if (!content.trim() || content.length > 200000) continue;
    if (scriptHintWords.test(content)) blocks.push(content);
  }
  return blocks;
}

function enclosingObjectSlice(script, index) {
  let depth = 0;
  let start = Math.max(0, index - 400);
  for (let i = index; i >= start; i--) {
    const ch = script[i];
    if (ch === "}") depth++;
    else if (ch === "{") {
      if (depth === 0) { start = i; break; }
      depth--;
    }
  }
  depth = 0;
  const maxEnd = Math.min(script.length, start + 1800);
  let end = maxEnd;
  for (let i = start; i < maxEnd; i++) {
    const ch = script[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth <= 0) { end = i + 1; break; }
    }
  }
  return script.slice(start, end);
}

function extractJsParamNames(objSlice) {
  const names = [];
  const objBlock = /\b(?:parameters|params|query|queryParams)\s*:\s*\{([\s\S]*?)\}/i.exec(objSlice)?.[1];
  if (objBlock) {
    const keyRe = /(?:^|[,{\s])["']?([A-Za-z_][A-Za-z0-9_-]{0,63})["']?\s*:/g;
    let m;
    while ((m = keyRe.exec(objBlock))) names.push(m[1]);
  }
  const arrBlock = /\b(?:parameters|params|query|queryParams)\s*:\s*\[([\s\S]*?)\]/i.exec(objSlice)?.[1];
  if (arrBlock) {
    const nameRe = /\bname\s*:\s*["']([A-Za-z_][A-Za-z0-9_-]{0,63})["']/g;
    let m;
    while ((m = nameRe.exec(arrBlock))) names.push(m[1]);
    if (!names.length) {
      const strRe = /["']([A-Za-z_][A-Za-z0-9_-]{0,63})["']/g;
      while ((m = strRe.exec(arrBlock))) names.push(m[1]);
    }
  }
  return names;
}

function resolveMount(candidateBase, supplierBase) {
  if (!candidateBase) return "";
  try {
    return new URL(supplierLink(candidateBase, supplierBase)).pathname.replace(/\/$/, "");
  } catch {
    return "";
  }
}

function applyMount(path, mount) {
  if (!path || !path.startsWith("/") || !mount) return path;
  const hasMount = path === mount || path.startsWith(mount + "/");
  return hasMount ? path : mount + path;
}

function createOperationCollector(base) {
  const entries = new Map();
  const add = (path, params = [], auth = null, explicitRole = null) => {
    const url = safeCatalogRoute(path, base);
    if (!url || (!entries.has(url) && entries.size >= 64)) return;
    const previous = entries.get(url);
    const names = [...new Set([...(previous?.params || []), ...params])]
      .filter(name => typeof name === "string" && parameterName.test(name));
    const templateParam = extractTemplateParam(url);
    const parsedUrl = new URL(templateParam ? url.replace(`{${templateParam}}`, "param") : url);
    const leaf = parsedUrl.pathname.split("/").filter(Boolean).at(-1);
    const inferredRole = templateParam
      ? "offers"
      : /^(?:games|titles|categories|category)(?:[-_](?:list|catalog))?$/i.test(leaf) ? "games" : "offers";
    const role = explicitRole === "games" || explicitRole === "offers"
      ? explicitRole
      : (previous?.role ?? inferredRole);
    const resolvedAuth = normalizeAuth(auth) ?? authFromParams(names) ?? previous?.auth ?? null;
    entries.set(url, { url, role, params: names.slice(0, 16), auth: resolvedAuth, templateParam: templateParam || previous?.templateParam || "" });
  };
  return { entries, add };
}

function postmanAuth(authObj, headers = []) {
  if (authObj && typeof authObj === "object") {
    const type = String(authObj.type || "").toLowerCase();
    if (type === "bearer") return { authType: "bearer", headerName: "", queryParam: "" };
    if (type === "noauth") return { authType: "none", headerName: "", queryParam: "" };
    if (type === "apikey") {
      const list = Array.isArray(authObj.apikey) ? authObj.apikey : [];
      const getVal = (k) => {
        if (Array.isArray(authObj.apikey)) {
          return list.find(entry => entry?.key === k)?.value;
        }
        return authObj.apikey?.[k];
      };
      const keyName = String(getVal("key") || "").trim();
      const loc = String(getVal("in") || "header").toLowerCase();
      if (loc === "query" && allowedQueryParam.test(keyName))
        return { authType: "query", headerName: "", queryParam: keyName };
      if (loc !== "query" && allowedHeader.test(keyName))
        return { authType: "header", headerName: keyName, queryParam: "" };
    }
  }
  if (Array.isArray(headers)) {
    for (const h of headers) {
      const key = String(h?.key || "").trim();
      if (allowedHeader.test(key)) return { authType: "header", headerName: key, queryParam: "" };
      if (/^authorization$/i.test(key) && /bearer/i.test(String(h?.value || "")))
        return { authType: "bearer", headerName: "", queryParam: "" };
    }
  }
  return null;
}

function parsePostmanCollection(spec, base, add) {
  const vars = new Map();
  for (const v of Array.isArray(spec.variable) ? spec.variable : []) {
    if (v && typeof v.key === "string" && typeof v.value === "string") {
      vars.set(v.key.trim(), v.value.trim());
    }
  }
  const descBase = /\b(?:api\s+)?base\s+url\s*:?\s+(https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9/_-]*)?)/i
    .exec(String(spec.info?.description || ""))?.[1];
  const varBase = vars.get("baseUrl") || vars.get("base_url") || vars.get("BASE_URL") || vars.get("host") || descBase || "";
  const mount = resolveMount(varBase, base);
  const rootAuth = postmanAuth(spec.auth) || authFromText(String(spec.info?.description || ""));

  const walk = (items, inheritedAuth, depth = 0) => {
    if (!Array.isArray(items) || depth > 8) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const itemName = String(item.name || "");
      const folderAuth = postmanAuth(item.auth) || inheritedAuth;
      if (Array.isArray(item.item)) {
        if (nonCatalogFolder.test(itemName)) continue;
        walk(item.item, folderAuth, depth + 1);
        continue;
      }
      const req = item.request;
      if (!req || typeof req !== "object") continue;
      if (String(req.method || "GET").toUpperCase() !== "GET") continue;
      const reqAuth = postmanAuth(req.auth, req.header) || folderAuth;
      const urlObj = typeof req.url === "string" ? { raw: req.url } : (req.url || {});
      let raw = typeof urlObj.raw === "string" ? urlObj.raw.trim() : "";
      if (!raw && Array.isArray(urlObj.path)) {
        raw = "/" + urlObj.path.join("/");
      }
      if (!raw) continue;
      // Skip special/filtered sub-catalog variants (e.g. catalog_context=spesial)
      if (/[?&]catalog_context=/i.test(raw)) continue;

      // Substitute {{var}} placeholders
      raw = raw.replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (_m, name) => {
        const val = vars.get(name);
        if (val && /^https?:\/\//i.test(val)) return val.replace(/\/$/, "");
        if (pathGameParameter.test(name)) return `{${name}}`;
        return val || "";
      });
      // Convert Postman colon path params /:game -> /{game}
      raw = raw.replace(/\/:([A-Za-z_][A-Za-z0-9_-]{0,63})(?=\/|\?|$)/g, "/{$1}");

      const qIdx = raw.indexOf("?");
      const pathPart = qIdx === -1 ? raw : raw.slice(0, qIdx);
      const queryPart = qIdx === -1 ? "" : raw.slice(qIdx + 1);
      const paramNames = [...new URLSearchParams(queryPart).keys()];
      for (const q of Array.isArray(urlObj.query) ? urlObj.query : []) {
        if (q && !q.disabled && typeof q.key === "string") paramNames.push(q.key.trim());
      }
      const resolvedPath = pathPart.startsWith("https://")
        ? pathPart
        : applyMount(pathPart.startsWith("/") ? pathPart : "/" + pathPart, mount);
      add(resolvedPath, paramNames, authFromParams(paramNames) || reqAuth);
    }
  };
  walk(spec.item, rootAuth, 0);
}

function parseHarOrInsomnia(spec, base, add) {
  // HAR 1.2 format
  if (Array.isArray(spec?.log?.entries)) {
    for (const entry of spec.log.entries.slice(0, 200)) {
      const req = entry?.request;
      if (!req || String(req.method || "").toUpperCase() !== "GET" || typeof req.url !== "string") continue;
      try {
        const u = new URL(req.url);
        const paramNames = [...u.searchParams.keys()];
        const hdrAuth = postmanAuth(null, (req.headers || []).map(h => ({ key: h.name, value: h.value })));
        add(u.origin + u.pathname, paramNames, authFromParams(paramNames) || hdrAuth);
      } catch { /* ignore invalid entry */ }
    }
    return true;
  }
  // Insomnia v4 export
  if (spec?._type === "export" && Array.isArray(spec.resources)) {
    const vars = new Map();
    for (const r of spec.resources) {
      if (r?._type === "environment" && r.data && typeof r.data === "object") {
        for (const [k, v] of Object.entries(r.data)) {
          if (typeof v === "string") vars.set(k, v);
        }
      }
    }
    const baseVar = vars.get("base_url") || vars.get("baseUrl") || "";
    const mount = resolveMount(baseVar, base);
    for (const r of spec.resources) {
      if (r?._type !== "request" || String(r.method || "GET").toUpperCase() !== "GET" || typeof r.url !== "string") continue;
      let raw = r.url.replace(/\{\{\s*_?\.?([A-Za-z0-9_-]+)\s*\}\}/g, (_m, name) => {
        const val = vars.get(name);
        if (val && /^https?:\/\//i.test(val)) return val.replace(/\/$/, "");
        if (pathGameParameter.test(name)) return `{${name}}`;
        return val || "";
      });
      const qIdx = raw.indexOf("?");
      const pathPart = qIdx === -1 ? raw : raw.slice(0, qIdx);
      const queryPart = qIdx === -1 ? "" : raw.slice(qIdx + 1);
      const paramNames = [...new URLSearchParams(queryPart).keys()];
      for (const p of Array.isArray(r.parameters) ? r.parameters : []) {
        if (p && !p.disabled && typeof p.name === "string") paramNames.push(p.name);
      }
      const hdrAuth = postmanAuth(null, (r.headers || []).map(h => ({ key: h.name, value: h.value })));
      const auth = r.authentication?.type === "bearer"
        ? { authType: "bearer", headerName: "", queryParam: "" }
        : hdrAuth;
      const resolvedPath = pathPart.startsWith("https://")
        ? pathPart
        : applyMount(pathPart.startsWith("/") ? pathPart : "/" + pathPart, mount);
      add(resolvedPath, paramNames, authFromParams(paramNames) || auth);
    }
    return true;
  }
  return false;
}

function parseScriptOperations(scripts, base, add, fallbackAuth) {
  for (const script of scripts) {
    const baseMatch =
      /(?:const|let|var)\s+[A-Za-z0-9_]*BASE[A-Za-z0-9_]*\s*=\s*["'`](https:\/\/[^"'`\s]+)["'`]/i.exec(script)?.[1] ||
      /\b(?:baseUrl|base_url|apiBase|api_base|apiUrl|api_url)\s*[:=]\s*["'`](https:\/\/[^"'`\s]+)["'`]/i.exec(script)?.[1];
    const mount = resolveMount(baseMatch, base);
    const scriptAuth = authFromText(script) || fallbackAuth;

    const fieldRe = /\b(?:endpoint|path|route|url)\s*:\s*["'`]((?:https:\/\/[a-z0-9.-]+(?::\d+)?)?\/[a-z0-9/_{}-]+)(\?[a-z0-9_=&.%{}-]+)?["'`]/gi;
    const fieldMatches = [...script.matchAll(fieldRe)].slice(0, 150);
    for (const match of fieldMatches) {
      const slice = enclosingObjectSlice(script, match.index);
      const method = /\bmethod\s*:\s*["'`]([A-Za-z]+)["'`]/i.exec(slice)?.[1];
      if (method && method.toUpperCase() !== "GET") continue;
      const names = [...new URLSearchParams(match[2] || "").keys(), ...extractJsParamNames(slice)];
      const entryAuth = authFromParams(names) || authFromText(slice) || scriptAuth;
      add(applyMount(match[1], mount), names, entryAuth);
    }

    const getRe = /\bGET\s+[\x60"' ]*((?:https:\/\/[a-z0-9.-]+(?::\d+)?)?\/[a-z0-9/_{}-]+)(\?[a-z0-9_=&.%{}-]+)?/gi;
    const getMatches = [...script.matchAll(getRe)].slice(0, 150);
    for (const match of getMatches) {
      const names = [...new URLSearchParams(match[2] || "").keys()];
      const entryAuth = authFromParams(names) || scriptAuth;
      add(applyMount(match[1], mount), names, entryAuth);
    }
  }
}

function parseOperations(spec, text, base) {
  const { entries, add } = createOperationCollector(base);
  if (spec?.paths && typeof spec.paths === "object") {
    const schemes = spec.components?.securitySchemes ?? spec.securityDefinitions ?? {};
    const server = spec.servers?.[0]?.url || spec.basePath || "/";
    const mount = resolveMount(server, new URL(base).origin);
    for (const [path, operations] of Object.entries(spec.paths)) {
      const operation = operations?.get;
      if (!operation || typeof operation !== "object" || !path.startsWith("/")) continue;
      const auth = (operation.security ?? spec.security ?? []).flatMap(item => Object.keys(item || {}))
        .map(name => schemes[name]).map(scheme => {
          if (scheme?.type === "apiKey" && scheme.in === "header" && allowedHeader.test(scheme.name))
            return { authType: "header", headerName: scheme.name, queryParam: "" };
          if (scheme?.type === "apiKey" && scheme.in === "query" && allowedQueryParam.test(scheme.name))
            return { authType: "query", headerName: "", queryParam: scheme.name };
          if (scheme?.type === "http" && scheme.scheme?.toLowerCase() === "bearer")
            return { authType: "bearer", headerName: "", queryParam: "" };
          return null;
        }).find(Boolean);
      const params = [...(Array.isArray(operations.parameters) ? operations.parameters : []),
        ...(Array.isArray(operation.parameters) ? operation.parameters : [])];
      const paramNames = params.map(parameter => {
        if (parameter?.$ref?.startsWith("#/components/parameters/"))
          parameter = spec.components?.parameters?.[parameter.$ref.split("/").at(-1)];
        return parameter?.in === "query" ? parameter.name : undefined;
      });
      add(applyMount(path, mount), paramNames, auth || authFromParams(paramNames));
    }
  } else if (spec && typeof spec === "object" && Array.isArray(spec.item)) {
    parsePostmanCollection(spec, base, add);
  } else if (spec && typeof spec === "object" && parseHarOrInsomnia(spec, base, add)) {
    /* parsed HAR or Insomnia export */
  } else {
    const visible = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    const auth = authFromText(visible);
    const advertisedBase = /\b(?:api\s+)?base\s+url\s*:?\s+(https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9/_-]*)?)/i.exec(visible)?.[1];
    const mount = resolveMount(advertisedBase, base);
    const pattern = /\bGET\s+[\x60"' ]*((?:https:\/\/[a-z0-9.-]+(?::\d+)?)?\/[a-z0-9/_{}-]+)(\?[a-z0-9_=&.%{}-]+)?/gi;
    const matches = [...visible.matchAll(pattern)].slice(0, 150);
    matches.forEach((match, index) => {
      const group = visible.slice(match.index, Math.min(matches[index + 1]?.index ?? visible.length, match.index + 600));
      const names = [...new URLSearchParams(match[2] || "").keys()];
      names.push(...(group.match(/\b(?:game_id|gameId|game_code|gameCode|category_id|category_code|api_key|apikey|page|per_page|page_size|limit|offset)\b/g) || []));
      const path = match[1];
      if (visible[match.index + match[0].length] === "{") return;
      add(applyMount(path, mount), names, authFromParams(names) || auth);
    });
    const scripts = extractScriptBlocks(text);
    if (scripts.length) parseScriptOperations(scripts, base, add, auth);
  }
  return [...entries.values()];
}

function buildDocExcerptForAi(text, apiKey) {
  const visible = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 8000);
  const scripts = extractScriptBlocks(text).join("\n").slice(0, 7500);
  let combined = scripts ? `${visible}\n\n--- INLINE API SCRIPT ---\n${scripts}` : visible;
  if (apiKey && combined.includes(apiKey)) combined = combined.split(apiKey).join("[REDACTED]");
  return combined.slice(0, 15500);
}

function operationsFromAi(aiResult, base, apiKey) {
  if (!aiResult || typeof aiResult !== "object") return [];
  const { entries, add } = createOperationCollector(base);
  const mount = resolveMount(aiResult.baseUrl, base);
  const aiAuth = normalizeAuth({
    authType: aiResult.authType,
    headerName: aiResult.headerName,
    queryParam: aiResult.queryParam,
  });
  const sharedParams = [
    aiResult.detailQueryParam,
    aiResult.paginationParam,
    aiResult.pageSizeParam,
  ].filter(name => typeof name === "string" && parameterName.test(name));
  if (typeof aiResult.gamesPath === "string" && aiResult.gamesPath.trim()) {
    add(applyMount(aiResult.gamesPath.trim(), mount), [], aiAuth, "games");
  }
  if (typeof aiResult.offersPath === "string" && aiResult.offersPath.trim()) {
    add(applyMount(aiResult.offersPath.trim(), mount), sharedParams, aiAuth, "offers");
  }
  if (Array.isArray(aiResult.candidatePaths)) {
    for (const item of aiResult.candidatePaths.slice(0, 12)) {
      if (!item || typeof item.path !== "string") continue;
      const params = Array.isArray(item.params) ? item.params : [];
      const role = item.role === "games" || item.role === "offers" ? item.role : null;
      add(applyMount(item.path.trim(), mount), params, aiAuth, role);
    }
  }
  return [...entries.values()].filter(op => !apiKey || !JSON.stringify(op).includes(apiKey));
}

function mergeOperations(primary, secondary) {
  const merged = new Map();
  for (const op of [...primary, ...secondary]) {
    const prev = merged.get(op.url);
    if (!prev) {
      merged.set(op.url, { ...op, params: [...(op.params || [])] });
    } else {
      merged.set(op.url, {
        ...prev,
        role: prev.role || op.role,
        templateParam: prev.templateParam || op.templateParam || "",
        params: [...new Set([...(prev.params || []), ...(op.params || [])])].slice(0, 16),
        auth: prev.auth || op.auth,
      });
    }
  }
  return [...merged.values()];
}

async function getDocs(url, signal) {
  return requestPublicJson(url, {
    format: "text", maxBytes: MAX_DOC_BYTES, maxRedirects: 1,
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

function decodeUploadedDoc(docFile, apiKey) {
  if (!docFile || typeof docFile !== "object")
    throw new Error("ملف التوثيق غير صالح.");
  const rawName = String(docFile.name || "documentation.txt").replace(/^.*[\\/]/, "").trim();
  const safeName = rawName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "documentation.txt";
  if (!ALLOWED_DOC_EXT.test(safeName))
    throw new Error("صيغة الملف غير مدعومة. الصيغ المدعومة: JSON, YAML, Postman, PDF, HTML, MD, TXT, HAR.");
  if (typeof docFile.content !== "string" || !docFile.content.length)
    throw new Error("ملف التوثيق فارغ.");
  const isBase64 = docFile.encoding === "base64";
  const isPdf = /\.pdf$/i.test(safeName) || String(docFile.mimeType || "").toLowerCase() === "application/pdf";
  const buffer = isBase64 ? Buffer.from(docFile.content, "base64") : Buffer.from(docFile.content, "utf8");
  if (!buffer.length || buffer.length > MAX_DOC_BYTES)
    throw new Error("حجم ملف التوثيق يتجاوز الحد المسموح (1.5 ميجابايت).");
  if (isPdf) {
    const extracted = extractPdfText(buffer);
    if (apiKey && extracted.includes(apiKey))
      throw new Error("ملف التوثيق لا يجب أن يحتوي على مفتاح المورد.");
    return {
      label: "file:" + safeName,
      text: extracted,
      pdfBase64: isBase64 ? docFile.content : buffer.toString("base64"),
    };
  }
  const text = buffer.toString("utf8");
  if (apiKey && text.includes(apiKey))
    throw new Error("ملف التوثيق لا يجب أن يحتوي على مفتاح المورد.");
  return { label: "file:" + safeName, text, pdfBase64: "" };
}

export async function discoverSupplierDocs(source, {
  signal, docFile, getDocument = getDocs, getJson = (page, key, requestSignal) =>
    requestSourceJson(page, key, undefined, requestSignal, { maxRedirects: 0 }),
  rank, analyzeDocs, suggestMapping, log = () => {},
} = {}) {
  signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000);
  const validated = validateSource(source);
  const docsUrl = !docFile ? new URL(validated.docsUrl || "") : (validated.docsUrl ? new URL(validated.docsUrl) : null);
  if (docsUrl && source.apiKey && [docsUrl.href, decodeURIComponent(docsUrl.href)].some(value => value.includes(source.apiKey)))
    throw new Error("رابط التوثيق لا يجب أن يحتوي على مفتاح المورد.");

  const record = (step, endpoint, status, outcome, resolution, message) => {
    let label = String(endpoint || "/");
    if (!label.startsWith("file:")) {
      try { label = new URL(label).pathname; } catch { label = "/"; }
    }
    if (source.apiKey && label.includes(source.apiKey)) label = "/";
    if (source.apiKey && message.includes(source.apiKey)) message = "تم تسجيل نتيجة المحاولة.";
    log({ timestamp: new Date().toISOString(), step, endpoint: label, status, outcome, resolution, message });
  };

  let operations = [];
  let rawText = "";
  let pdfBase64 = "";
  const docSourceLabel = docFile ? ("file:" + String(docFile.name || "doc").replace(/^.*[\\/]/, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120)) : docsUrl.href;

  if (docFile) {
    try {
      const decoded = decodeUploadedDoc(docFile, source.apiKey);
      rawText = decoded.text;
      pdfBase64 = decoded.pdfBase64;
      operations = parseOperations(rawText ? specFromText(rawText) : null, rawText, source.endpoint)
        .filter(operation => !source.apiKey || !JSON.stringify(operation).includes(source.apiKey));
      record("docs", decoded.label, 200, "success", "uploaded_file", "تمت قراءة ملف التوثيق المرفوع واستخراج مسارات الكتالوج.");
    } catch (error) {
      record("docs", docSourceLabel, 400, "failed", "", error.message || "تعذر قراءة ملف التوثيق المرفوع.");
      throw new Error(error.message || "تعذر قراءة ملف التوثيق المرفوع.");
    }
  } else {
    try {
      let text = await getDocument(docsUrl.href, signal);
      const embedded = docsSchemaLink(text, docsUrl.href, source.endpoint);
      if (embedded && (!source.apiKey || !embedded.includes(source.apiKey))) {
        record("docs", docsUrl.href, 200, "success", "openapi", "تم العثور على ملف OpenAPI مرتبط.");
        text = await getDocument(embedded, signal);
      }
      rawText = text;
      operations = parseOperations(specFromText(text), text, source.endpoint)
        .filter(operation => !source.apiKey || !JSON.stringify(operation).includes(source.apiKey));
      record("docs", embedded || docsUrl.href, 200, "success", "get_only", "تم استخراج مسارات قراءة الكتالوج من التوثيق.");
    } catch (error) {
      record("docs", docsUrl.href, error.statusCode, "failed", "", "تعذر قراءة ملف التوثيق العام.");
      throw new Error("تعذر قراءة ملف التوثيق. راجع الرابط وإمكانية الوصول العام.");
    }
  }

  let aiDocsUsed = false;
  let aiSummary = "";
  let aiCurrency = "";
  const probeFeedback = [];
  async function enrichWithAiDocs(feedback) {
    if (aiDocsUsed || !analyzeDocs || (!rawText && !pdfBase64)) return false;
    aiDocsUsed = true;
    try {
      const excerpt = rawText ? buildDocExcerptForAi(rawText, source.apiKey) : "";
      const aiPayload = pdfBase64 ? { text: excerpt, pdfBase64 } : excerpt;
      const aiResult = await analyzeDocs(aiPayload, new URL(source.endpoint).origin, signal, feedback);
      if (typeof aiResult?.summaryAr === "string" && aiResult.summaryAr.trim()) {
        const cleanSummary = aiResult.summaryAr.replace(/[\r\n\t]+/g, " ").trim().slice(0, 240);
        if (!source.apiKey || !cleanSummary.includes(source.apiKey)) aiSummary = cleanSummary;
      }
      if (typeof aiResult?.currency === "string" && /^[A-Z]{3}$/.test(aiResult.currency.trim().toUpperCase())) {
        aiCurrency = aiResult.currency.trim().toUpperCase();
      }
      const aiOps = operationsFromAi(aiResult, source.endpoint, source.apiKey);
      if (aiOps.length) {
        operations = mergeOperations(operations, aiOps);
        record("ai", docSourceLabel, 200, "success", "gemini_docs", aiSummary || "قرأ Gemini التوثيق واستخرج مسارات الكتالوج والمصادقة.");
        return true;
      }
      record("ai", docSourceLabel, undefined, "skipped", "no_safe_routes", aiSummary || "لم يستخرج Gemini مسارات GET آمنة إضافية من التوثيق.");
      return false;
    } catch {
      record("ai", docSourceLabel, undefined, "skipped", "local", "تعذر تحليل التوثيق عبر Gemini، استُخدم الفحص المحلي.");
      return false;
    }
  }

  const splitAndSort = () => {
    const games = operations.filter(row => row.role === "games").sort((a, b) =>
      Number(/\/games\/?$/i.test(b.url)) - Number(/\/games\/?$/i.test(a.url)));
    const hasChildTemplate = (url) =>
      operations.some(op => op.templateParam && op.url.startsWith(url.replace(/\/$/, "") + "/"));
    const offers = operations.filter(row => row.role === "offers").sort((a, b) => {
      // Prioritize path-template detail routes that have a matching parent route (e.g. /products/{game} + /products)
      const aPairedTpl = Number(Boolean(a.templateParam) && operations.some(op => !op.templateParam && a.url.startsWith(op.url.replace(/\/$/, "") + "/")));
      const bPairedTpl = Number(Boolean(b.templateParam) && operations.some(op => !op.templateParam && b.url.startsWith(op.url.replace(/\/$/, "") + "/")));
      if (bPairedTpl !== aPairedTpl) return bPairedTpl - aPairedTpl;
      // Demote a route if it is actually the parent directory of a child template route
      const aIsParent = Number(hasChildTemplate(a.url));
      const bIsParent = Number(hasChildTemplate(b.url));
      if (aIsParent !== bIsParent) return aIsParent - bIsParent;
      return Number(/\/products\/?$/i.test(b.url)) - Number(/\/products\/?$/i.test(a.url));
    });
    return { games, offers };
  };

  let { games, offers } = splitAndSort();
  if ((!offers.length || (pdfBase64 && rawText.length < 300)) && analyzeDocs) {
    await enrichWithAiDocs();
    ({ games, offers } = splitAndSort());
  }
  if (!offers.length) {
    throw new Error(aiSummary ? `لم يعرض التوثيق مسار GET موثقًا لقائمة الباقات. ${aiSummary}` : "لم يعرض التوثيق مسار GET موثقًا لقائمة الباقات.");
  }
  if (rank && offers.length >= 2) {
    try {
      const order = await rank(offers.map(({ url, params }) => ({ path: new URL(url).pathname, params })), signal);
      const positions = new Map(order.map((path, index) => [path, index]));
      offers.sort((a, b) => (positions.get(new URL(a.url).pathname) ?? 999) - (positions.get(new URL(b.url).pathname) ?? 999));
    } catch {
      record("ai", docSourceLabel, undefined, "skipped", "local", "استُخدم ترتيب المسارات المحلي.");
    }
  }

  let attempts = 0;
  const cache = new Map();
  const triedConfigs = new Set();

  async function probeCandidates(candidateOffers, candidateGames, maxAttempts) {
    for (const offer of candidateOffers.slice(0, maxAttempts)) {
      const detailQueryParam = offer.templateParam || offer.params.find(name => gameParameter.test(name));
      const matchedParent = detailQueryParam
        ? (offer.templateParam
            ? operations.find(op => !op.templateParam && offer.url.startsWith(op.url.replace(/\/$/, "") + "/"))
            : undefined) || candidateGames[0]
        : undefined;
      const gameEndpoint = matchedParent?.url;
      const offerTemplateRegex = offer.templateParam
        ? new RegExp(
            "^" +
              offer.url
                .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                .replace(`\\{${offer.templateParam}\\}`, "[^/]+") +
              "$",
          )
        : null;
      const currentAuth = {
        authType: source.authType,
        headerName: source.headerName || "",
        queryParam: source.queryParam || "",
      };
      const authOptions = [currentAuth];
      const docAuth = offer.auth || matchedParent?.auth || candidateGames[0]?.auth;
      if (docAuth && (
        docAuth.authType !== currentAuth.authType ||
        (docAuth.headerName || "").toLowerCase() !== currentAuth.headerName.toLowerCase() ||
        (docAuth.queryParam || "").toLowerCase() !== currentAuth.queryParam.toLowerCase()
      )) {
        authOptions.push({
          authType: docAuth.authType,
          headerName: docAuth.headerName || "",
          queryParam: docAuth.queryParam || "",
        });
      }
      for (const auth of authOptions) {
        if (attempts >= maxAttempts) break;
        const configKey = JSON.stringify([offer.url, gameEndpoint || "", detailQueryParam || "", auth.authType, auth.headerName, auth.queryParam]);
        if (triedConfigs.has(configKey)) continue;
        triedConfigs.add(configKey);
        const settings = {
          ...auth,
          ...(docsUrl ? { docsUrl: docsUrl.href } : {}),
          catalogEndpoint: offer.url,
          gamesEndpoint: gameEndpoint || "",
          detailQueryParam: gameEndpoint ? detailQueryParam : "",
          pagination: paginationFrom(matchedParent ? [...(matchedParent.params || []), ...offer.params] : offer.params),
        };
        let lastPayload;
        let lastPage;
        let mappingUsed = false;
        async function reader(page, key) {
          signal.throwIfAborted();
          const url = new URL(supplierLink(page.endpoint, source.endpoint));
          const endpoint = url.origin + url.pathname;
          const matchesOffer = offerTemplateRegex ? offerTemplateRegex.test(endpoint) : endpoint === offer.url;
          if (!matchesOffer && endpoint !== gameEndpoint)
            throw new Error("مسار غير موثق ضمن تجربة المورد.");
          const cacheKey = JSON.stringify([url.href, page.authType, page.headerName || "", page.queryParam || ""]);
          lastPage = page;
          lastPayload = cache.get(cacheKey);
          if (lastPayload !== undefined) return lastPayload;
          if (attempts >= maxAttempts) throw new Error("انتهت محاولات اكتشاف المسارات.");
          attempts++;
          try {
            lastPayload = await getJson(page, key, signal);
            cache.set(cacheKey, lastPayload);
            record("probe", url.href, 200, "success", auth.authType,
              auth.authType === "header" ? "وصل رد الكتالوج باستخدام ترويسة " + auth.headerName + "."
                : auth.authType === "query" ? "وصل رد الكتالوج باستخدام معامل الرابط " + auth.queryParam + "."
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
          let candidate = {
            ...source,
            ...validateSource({ ...source, ...settings }),
            gamesEndpoint: settings.gamesEndpoint,
            detailQueryParam: settings.detailQueryParam,
            _docsProbe: true,
          };
          const preview = () => readSource(candidate, source.apiKey, undefined, {
            preview: true, jsonReader: reader, signal, wait: async () => {},
          });
          let response;
          try {
            response = await preview();
          } catch (error) {
            if (!suggestMapping || !lastPayload || error.statusCode || error.blocked || error.supplierError) throw error;
            const suggestion = await suggestMapping(lastPage, lastPayload, signal);
            if (!suggestion?.mapping) throw error;
            candidate = { ...candidate, autoDetect: false, mapping: suggestion.mapping, relations: suggestion.relations };
            mappingUsed = true;
            response = await preview();
          }
          if (!response.products.length || response.skippedCount)
            throw new Error("المسار لا يحتوي باقات بأسعار موثوقة.");
          record("validation", offer.url, 200, "success", "ready_to_save", "نجحت معاينة باقات بتكلفة صالحة.");
          const alternatives = candidateOffers
            .filter(other => other.url !== offer.url)
            .slice(0, 4)
            .map(other => {
              const otherParam = other.templateParam || other.params.find(name => gameParameter.test(name)) || "";
              const otherParent = otherParam
                ? ((other.templateParam
                    ? operations.find(op => !op.templateParam && other.url.startsWith(op.url.replace(/\/$/, "") + "/"))
                    : undefined) || candidateGames[0])
                : undefined;
              return {
                label: other.templateParam || otherParam ? "شحن مباشر / ألعاب" : "قائمة منتجات / بطاقات",
                gamesEndpoint: otherParent?.url || "",
                catalogEndpoint: other.url,
                detailQueryParam: otherParent ? otherParam : "",
              };
            });
          return {
            settings: {
              ...settings,
              ...(aiCurrency && { currency: aiCurrency }),
              ...(mappingUsed && {
                autoDetect: false, mapping: candidate.mapping, relations: candidate.relations ?? [],
              }),
            },
            products: response.products.slice(0, 4),
            attempts,
            ...(aiSummary && { aiSummary }),
            ...(alternatives.length && { alternatives }),
          };
        } catch (error) {
          signal.throwIfAborted();
          if (error.blocked || [403, 429].includes(error.statusCode)) {
            throw new Error("المورد حظر الطلبات أو طلب إبطاءها. توقفت المحاولات.");
          }
          const rawErr = typeof error?.message === "string" ? error.message.slice(0, 140) : "";
          const safeErr = rawErr && (!source.apiKey || !rawErr.includes(source.apiKey)) ? rawErr : "";
          const responseKeys = lastPayload && typeof lastPayload === "object" && !Array.isArray(lastPayload)
            ? Object.keys(lastPayload).filter(k => /^[A-Za-z0-9_-]{1,40}$/.test(k)).slice(0, 10)
            : undefined;
          probeFeedback.push({
            endpoint: (() => { try { return new URL(offer.url).pathname; } catch { return "/"; } })(),
            status: error.statusCode,
            authType: auth.authType,
            error: safeErr,
            ...(responseKeys?.length && { responseKeys }),
          });
          record("validation", offer.url, error.statusCode, "failed", "next_documented_option",
            error.supplierError && error.message
              ? error.message
              : "لم تثبت صلاحية المسار لقراءة الباقات والأسعار.");
        }
      }
    }
    return null;
  }

  const primaryResult = await probeCandidates(offers, games, limit);
  if (primaryResult) return primaryResult;

  if (!aiDocsUsed && analyzeDocs) {
    const added = await enrichWithAiDocs(probeFeedback);
    if (added) {
      ({ games, offers } = splitAndSort());
      const aiResult = await probeCandidates(offers, games, limit + 2);
      if (aiResult) return aiResult;
    }
  }

  const all401 = probeFeedback.length > 0 && probeFeedback.every(f => f.status === 401);
  if (all401) {
    throw new Error(
      aiSummary
        ? `المورد رفض المصادقة (HTTP 401). ${aiSummary}`
        : "المورد رفض المصادقة (HTTP 401). تأكد من صحة مفتاح الـ API وتفعيل IP السيرفر في قائمة السماح (IP Whitelist) لدى المورد.",
    );
  }
  throw new Error(
    aiSummary
      ? `المسارات الموثقة لم ترجع باقات بأسعار صالحة. ${aiSummary}`
      : "المسارات الموثقة لم ترجع باقات بأسعار صالحة. راجع سجل التشخيص.",
  );
}
