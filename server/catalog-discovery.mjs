import { createHash } from "node:crypto";
import { fieldAt, isPlainObject } from "./smart-mapper.mjs";

const envelopes = ["", "data", "response", "result", "data.catalog"];
const gameLists = ["games", "categories"];
const detailFields = ["products_url", "links.products", "details_url", "detailsUrl", "links.details"];

function firstField(value, paths) {
  for (const path of paths) {
    const field = fieldAt(value, path);
    if (field != null && field !== "") return { path, value: field };
  }
  return null;
}

export function supplierLink(value, base) {
  if (isPlainObject(value)) value = value.href;
  if (typeof value !== "string" || !value.trim() || value.length > 2048)
    throw new Error("رابط الكتالوج المعلن غير صالح.");
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error("رابط الكتالوج المعلن غير صالح.");
  }
  if (url.protocol !== "https:" || url.origin !== new URL(base).origin ||
      url.username || url.password || url.hash)
    throw new Error("رابط الكتالوج خارج نطاق المورد أو غير صالح.");
  return url.href;
}

const TEMPLATE_PARAM_RE = /\{([A-Za-z_][A-Za-z0-9_-]{0,63})\}/g;

export function extractTemplateParam(value) {
  if (typeof value !== "string") return "";
  const decoded = value.replace(/%7B/gi, "{").replace(/%7D/gi, "}");
  const matches = [...decoded.matchAll(TEMPLATE_PARAM_RE)];
  return matches.length === 1 ? matches[0][1] : "";
}

export function supplierTemplateLink(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048)
    throw new Error("رابط الكتالوج المعلن غير صالح.");
  const trimmed = value.trim();
  const decoded = trimmed.replace(/%7B/gi, "{").replace(/%7D/gi, "}");
  const matches = [...decoded.matchAll(TEMPLATE_PARAM_RE)];
  if (!matches.length) return supplierLink(trimmed, base);
  if (matches.length > 1) throw new Error("رابط الكتالوج يدعم متغيرًا واحدًا فقط في المسار.");
  const param = matches[0][1];
  const probe = decoded.replace(TEMPLATE_PARAM_RE, "__PARAM__");
  const validated = new URL(supplierLink(probe, base));
  if (!validated.pathname.includes("__PARAM__") || validated.search.includes("__PARAM__"))
    throw new Error("رابط الكتالوج المعلن غير صالح.");
  return validated.href.replace("__PARAM__", `{${param}}`);
}

export function gameIdentifier(game, paramName = "") {
  if (!game || typeof game !== "object") return undefined;
  const preferCode = /^(?:code|game[_-]?code|category[_-]?code|slug)$/i.test(paramName || "");
  return preferCode
    ? (game.code ?? game.game_code ?? game.slug ?? game.id ?? game.game_id ?? game.category_id)
    : (game.id ?? game.game_id ?? game.game_code ?? game.category_id ?? game.code ?? game.slug);
}

export function findGameDetails(payload, source) {
  if (source?.gamesEndpoint && !source._readingGameDetail) {
    const templateParam = extractTemplateParam(source.catalogEndpoint || "");
    const paramName = templateParam || source.detailQueryParam || "";
    for (const path of ["data.games", "games", "data.categories", "categories", "data.products", "products", "data.items", "items", "data", "results", ""]) {
      const list = fieldAt(payload, path);
      if (!Array.isArray(list)) continue;
      return { path, list, references: list.map(game => {
        const id = gameIdentifier(game, paramName);
        if (!["string", "number"].includes(typeof id) || !String(id).trim()) return null;
        const cleanId = String(id).trim();
        if (templateParam) {
          const decodedTemplate = String(source.catalogEndpoint).replace(/%7B/gi, "{").replace(/%7D/gi, "}");
          const substituted = decodedTemplate.replace(`{${templateParam}}`, encodeURIComponent(cleanId));
          return { path: templateParam, value: supplierLink(substituted, source.endpoint) };
        }
        const url = new URL(supplierLink(source.catalogEndpoint, source.endpoint));
        url.searchParams.set(source.detailQueryParam, cleanId);
        return { path: source.detailQueryParam, value: url.href };
      }) };
    }
    throw new Error("رابط الألعاب الموثق لم يرجع قائمة ألعاب صالحة.");
  }
  for (const envelope of envelopes) {
    for (const name of gameLists) {
      const path = envelope ? `${envelope}.${name}` : name;
      const list = fieldAt(payload, path);
      if (!Array.isArray(list)) continue;
      const references = list.map(game => firstField(game, detailFields));
      if (references.some(Boolean)) return { path, list, references };
    }
  }
  return null;
}

export function catalogLink(payload) {
  return firstField(payload, envelopes.flatMap(base =>
    ["links.catalog", "links.products", "catalog_url", "products_url"].map(path =>
      base ? `${base}.${path}` : path)));
}

export function nextPage(payload, endpoint) {
  const link = firstField(payload, [
    "links.next", "pagination.next_url", "next_url", "data.links.next",
    "next_page_url", "data.next_page_url", "meta.next_page_url", "links.next_page_url",
  ]);
  if (link) return { url: supplierLink(link.value, endpoint), path: link.path };
  const cursor = firstField(payload, ["pagination.next_cursor", "next_cursor", "nextCursor", "meta.next_cursor",
    "data.next_cursor", "pageInfo.endCursor", "data.pageInfo.endCursor"]);
  const more = firstField(payload, ["has_more", "pagination.has_more", "meta.has_more", "pageInfo.hasNextPage", "data.pageInfo.hasNextPage"]);
  if (more?.value === false) return null;
  if (!cursor) {
    if (more?.value === true)
      throw new Error("المورد أعلن عن صفحات إضافية بدون رابط أو مؤشر. لم تُحفظ لقطة جزئية.");
    return null;
  }
  if (!["string", "number"].includes(typeof cursor.value) || String(cursor.value).length > 1024)
    throw new Error("مؤشر الصفحة التالية غير صالح.");
  const parameter = firstField(payload, ["pagination.cursor_parameter", "cursor_parameter"])?.value ??
    (cursor.path.endsWith("endCursor") ? "after" : "cursor");
  if (typeof parameter !== "string" || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(parameter))
    throw new Error("اسم معامل مؤشر الصفحات غير صالح.");
  const url = new URL(endpoint);
  url.searchParams.set(parameter, String(cursor.value));
  return { url: url.href, path: cursor.path, parameter };
}

export function detectPagePagination(payload, endpoint) {
  const currentField = firstField(payload, [
    "current_page", "meta.current_page", "pagination.current_page", "data.current_page", "page",
  ]);
  const lastField = firstField(payload, [
    "last_page", "meta.last_page", "pagination.last_page", "data.last_page",
    "total_pages", "totalPages", "meta.total_pages", "pagination.total_pages",
  ]);
  const perPageField = firstField(payload, [
    "per_page", "meta.per_page", "pagination.per_page", "data.per_page", "page_size", "pageSize",
  ]);
  const totalField = firstField(payload, ["total", "data.total", "meta.total", "pagination.total"]);
  const currentPage = Number(currentField?.value);
  if (!Number.isSafeInteger(currentPage) || currentPage < 1) return null;
  const lastPage = Number(lastField?.value);
  const perPage = Number(perPageField?.value);
  const total = Number(totalField?.value);
  const computedLast = Number.isSafeInteger(lastPage) && lastPage >= currentPage
    ? lastPage
    : Number.isSafeInteger(perPage) && perPage > 0 && Number.isSafeInteger(total) && total > 0
      ? Math.ceil(total / perPage)
      : NaN;
  if (!Number.isSafeInteger(computedLast) || computedLast <= 1) return null;
  let param = "page";
  try {
    const u = new URL(endpoint);
    if (u.searchParams.has("page")) param = "page";
  } catch { /* keep default */ }
  return {
    currentPage,
    lastPage: computedLast,
    perPage: Number.isSafeInteger(perPage) && perPage > 0 ? Math.min(perPage, 1000) : 100,
    parameter: param,
    sizeParameter: perPageField ? perPageField.path.split(".").at(-1) : "limit",
  };
}

export function describeCatalog(source, { mapping, parentPath, detailPaths, child, paging, catalogLinkPath }) {
  const shape = {
    adapter: "json",
    ...(catalogLinkPath && { catalogLinkPath }),
    currency: source.currency || "USD",
    ...(source.relations?.length && { relations: source.relations }),
    ...(parentPath !== undefined && { parentPath, detailPaths }),
    ...(mapping && { mapping }),
    ...(child && { child }),
    ...(paging && { paging }),
    ...(source.pagination?.mode && source.pagination.mode !== "none" && {
      manualPagination: source.pagination,
    }),
  };
  return {
    version: 1,
    fingerprint: createHash("sha256").update(JSON.stringify(shape)).digest("hex"),
    ...shape,
  };
}
