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

export function findGameDetails(payload) {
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
  const link = firstField(payload, ["links.next", "pagination.next_url", "next_url", "data.links.next"]);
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
