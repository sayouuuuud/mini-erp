import { setTimeout as delay } from "node:timers/promises";
import { supplierImageUrl, gameMedia } from "./catalog-media.mjs";
import { parsePriceValue, parseStockValue } from "./smart-mapper.mjs";

const kinds = { TOPUP: "topups", VOUCHER: "giftcards" };
const gamePrefix = "epinby:game:";
const offerPrefix = "epinby:offer:";
const gamePageSize = 12;
const offerPageSize = 20;

export function isEpinbyEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return ["https://epinby.com", "https://www.epinby.com"].includes(url.origin)
      && !url.username && !url.password && !url.hash
      && /^\/api\/v1(?:\/(?:games|products))?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function idOf(value) {
  return /^[1-9][0-9]{0,15}$/.test(String(value)) ? String(value) : null;
}

function indexGames(rows, base) {
  const games = new Map();
  for (const row of rows) {
    const id = idOf(row.id);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const kind = kinds[row.type];
    if (!id || !name || !kind || games.has(id))
      throw new Error("دليل ألعاب Epinby يحتوي لعبة بمعرّف أو تصنيف غير صالح.");
    const sections = new Map();
    for (const section of row.categories ?? []) {
      const sectionId = idOf(section.id);
      if (!sectionId || typeof section.name !== "string" || !section.name.trim() || sections.has(sectionId))
        throw new Error("دليل Epinby يحتوي قسمًا بمعرّف أو اسم غير صالح.");
      sections.set(sectionId, { name: section.name.trim(), image: supplierImageUrl(section.image, base) });
    }
    const media = gameMedia(row);
    games.set(id, { id, name, kind, sections, image: supplierImageUrl(media.gameImage, base), description: media.gameDescription });
  }
  return games;
}

function normalizeOffer(row, games, base, source) {
  const id = idOf(row.id);
  const gameId = idOf(row.game_id);
  const game = games.get(gameId);
  const serviceType = game?.kind || kinds[row.type];
  const sectionId = idOf(row.category_id);
  const section = game?.sections.get(sectionId);
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const price = parsePriceValue(row.price);
  const currency = String(row.currency ?? source.currency ?? "USD").toUpperCase();
  if (!id || !serviceType || !name || !Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency))
    return null;
  const categoryName = section?.name ?? (typeof row.category === "string" ? row.category.trim() : row.category?.name);
  const gameName = game?.name || (typeof row.game === "string" ? row.game.trim() : "") ||
    categoryName || (serviceType === "giftcards" ? "بطاقات Epinby" : "شحن Epinby");
  const sectionImage = section?.image || supplierImageUrl(row.category?.image, base);
  const stock = parseStockValue(row.stock_count);
  const stockStatus = String(row.stock_status || "").toUpperCase();
  const available = ["INFINITE", "IN_STOCK"].includes(stockStatus)
    ? true : stockStatus === "OUT_OF_STOCK" ? false
      : stockStatus === "FINITE" && stock !== undefined ? stock > 0 : undefined;
  return {
    externalId: offerPrefix + id,
    legacyExternalId: id,
    name,
    price,
    currency,
    game: gameName,
    parentExternalId: gameId ? gamePrefix + gameId : undefined,
    gameImage: game?.image,
    gameDescription: game?.description,
    categoryExternalId: sectionId ? "epinby:section:" + sectionId : undefined,
    categoryName,
    sectionImage,
    image: supplierImageUrl(row.image ?? row.image_url, base) ?? sectionImage,
    description: typeof row.description === "string" ? row.description.slice(0, 2000) : undefined,
    serviceType,
    ...(available !== undefined && { available }),
    ...(stockStatus !== "INFINITE" && stock !== undefined && { stock }),
  };
}

export async function readEpinby(source, key, reader, {
  signal, preview = false, browse, wait = ms => delay(ms, undefined, { signal }),
  allowPartial = false, discoveryCache,
} = {}) {
  const base = new URL(source.endpoint).origin + "/api/v1/";
  const root = new URL(source.endpoint);
  const filter = root.searchParams.get("game_id");
  if (filter && !idOf(filter)) throw new Error("معرّف لعبة Epinby غير صالح.");
  const selected = preview ? null : source.selectedIds;
  if (selected?.length === 0) return { products: [], mapping: {}, adapter: "epinby" };
  let requests = 0;
  async function get(resource, params) {
    signal?.throwIfAborted();
    if (requests++) await wait(Math.max(150, source.pagination?.delayMs || 0));
    signal?.throwIfAborted();
    const url = new URL(resource, base);
    for (const [name, value] of Object.entries(params ?? {}))
      url.searchParams.set(name, String(value));
    const payload = await reader({
      ...source, endpoint: url.href, authType: "header", headerName: "X-API-KEY",
    }, key);
    if (payload?.success !== true || !Array.isArray(payload.data))
      throw new Error("Epinby لم يرجع قائمة كتالوج صالحة.");
    return payload;
  }

  const now = discoveryCache?.now ?? Date.now();
  const cached = discoveryCache?.epinbyGames;
  const games = cached?.expiresAt > now ? cached.games : indexGames((await get("games")).data, base);
  if (discoveryCache && games !== cached?.games)
    discoveryCache.epinbyGames = { games, expiresAt: now + 60 * 60 * 1000 };
  const products = [];
  const failedParents = [];
  let readCount = 0;
  let skippedCount = 0;
  async function offersFor(game) {
    const ids = new Set();
    const offers = [];
    let invalid = 0;
    let expected;
    let total;
    for (let page = 1; page <= (source.pagination?.maxPages ?? 5000); page++) {
      const payload = await get("products", { ...(game && { game_id: game.id }), page, per_page: 100 });
      const pages = Number(payload.meta?.last_page);
      const advertisedTotal = Number(payload.meta?.total);
      if (!Number.isSafeInteger(pages) || pages < (advertisedTotal === 0 && page === 1 ? 0 : page) ||
          Number(payload.meta?.current_page) !== page || !Number.isSafeInteger(advertisedTotal) || advertisedTotal < 0 ||
          (expected !== undefined && (expected !== pages || total !== advertisedTotal)))
        throw new Error("ترقيم باقات Epinby غير متسق. لم تُحفظ لقطة جزئية.");
      expected = pages;
      total = advertisedTotal;
      readCount += payload.data.length;
      for (const row of payload.data) {
        const id = idOf(row.id);
        if (ids.has(id) || (game && idOf(row.game_id) !== game.id))
          throw new Error("Epinby كرر باقة أو أعاد باقة من لعبة أخرى.");
        if (id) ids.add(id);
        const product = normalizeOffer(row, games, base, source);
        if (product) offers.push(product);
        else invalid++;
      }
      if (page >= pages) {
        if (offers.length + invalid !== total) throw new Error("عدد باقات Epinby أقل أو أكبر من العدد المعلن.");
        return { offers, invalid };
      }
    }
    throw new Error("لم تكتمل صفحات باقات Epinby ضمن الحد المحدد.");
  }

  if (filter && !games.has(filter)) throw new Error("اللعبة المطلوبة غير موجودة في دليل Epinby.");
  const allGames = [...games.values()].filter(game => !filter || game.id === filter);
  const ensureSafe = data => {
    if (key && JSON.stringify(data).includes(key))
      throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
    return data;
  };
  const finish = (items, directory) => ensureSafe({
    products: items, mapping: { id: "id", name: "name", price: "price" },
    adapter: "epinby", sampled: preview, gameCount: games.size, readCount, skippedCount,
    ...(skippedCount && { excludedReasons: { invalid_offer: skippedCount } }),
    ...(directory && { browse: directory }),
    ...(failedParents.length && { failedParents }),
  });
  if (preview) {
    const kind = browse?.kind || "all";
    const search = browse?.search || "";
    const offset = browse?.offset ?? 0;
    const query = search.trim().toLocaleLowerCase();
    if (!["all", "topups", "giftcards"].includes(kind)) throw new Error("قسم Epinby غير معروف.");
    const matching = allGames.filter(game =>
      (kind === "all" || game.kind === kind) && game.name.toLocaleLowerCase().includes(query));
    const page = matching.slice(offset, offset + gamePageSize);
    const chosen = browse?.category ? page.find(game => gamePrefix + game.id === browse.category)
      : browse?.gamesFirst ? undefined : page.find(game => game.sections.size) ?? page[0];
    if (browse?.category && !chosen) throw new Error("اللعبة المختارة ليست في الصفحة الحالية.");
    const { offers, invalid } = chosen ? await offersFor(chosen) : { offers: [], invalid: 0 };
    skippedCount = invalid;
    const offerOffset = browse?.offerOffset ?? 0;
    return finish(offers.slice(offerOffset, offerOffset + (browse ? offerPageSize : 5)), browse && {
      kind, kinds: ["all", "topups", "giftcards"], offset, search, total: matching.length,
      category: chosen ? gamePrefix + chosen.id : "",
      categories: page.map(game => ({
        id: gamePrefix + game.id, name: game.name, image: game.image,
        sectionCount: game.sections.size, serviceType: game.kind,
      })),
      nextOffset: offset + page.length < matching.length ? offset + page.length : null,
      offerOffset, offerTotal: offers.length,
    });
  }

  const onlyGames = selected?.every(id => id.startsWith(gamePrefix));
  const addOffers = ({ offers, invalid }) => {
    products.push(...offers);
    skippedCount += invalid;
  };
  if (onlyGames) {
    for (const selectedId of new Set(selected)) {
      const game = allGames.find(game => gamePrefix + game.id === selectedId);
      if (!game) {
        failedParents.push({ id: selectedId, reason: "اللعبة المختارة غير موجودة في دليل المورد." });
        continue;
      }
      try {
        const result = await offersFor(game);
        if (allowPartial && result.invalid) throw new Error("بعض باقات اللعبة غير صالحة.");
        addOffers(result);
      } catch (error) {
        if (!allowPartial || signal?.aborted || error.retryAfterSeconds || [401, 403, 429].includes(error.statusCode)) throw error;
        failedParents.push({ id: selectedId, name: game.name, reason: "تعذر تحديث باقات اللعبة." });
      }
    }
    if (failedParents.length && !allowPartial) throw new Error("بعض الألعاب المختارة لم تعد متاحة عند المورد.");
  } else {
    const result = await offersFor(filter ? games.get(filter) : undefined);
    addOffers(result);
    if (selected) {
      const wanted = new Set(selected);
      const matched = products.filter(product => wanted.has(product.externalId) ||
        wanted.has(product.legacyExternalId) || wanted.has(product.parentExternalId) || wanted.has(product.serviceType + ":*"));
      return finish(matched);
    }
  }
  return finish(products);
}
