import { setTimeout as delay } from "node:timers/promises";
import { supplierImageUrl } from "./catalog-media.mjs";
import { parsePriceValue, parseStockValue } from "./smart-mapper.mjs";

const topupPrefix = "g2bulk:topup:";
const cardCatPrefix = "g2bulk:cardcat:";
const cardOfferPrefix = "g2bulk:card:";
const gamePageSize = 12;
const offerPageSize = 20;

export function isG2BulkEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.origin === "https://api.g2bulk.com"
      && !url.username && !url.password && !url.hash
      && /^\/(?:v1(?:\/(?:games|products|category|categories))?)?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function numericId(value) {
  return /^[1-9][0-9]{0,15}$/.test(String(value)) ? String(value) : null;
}

function safeCode(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._-]{1,120}$/.test(text) ? text : null;
}

function indexTopupGames(rows, base) {
  const games = new Map();
  for (const row of rows) {
    const code = safeCode(row?.code ?? row?.game_code);
    const name = typeof row?.name === "string" ? row.name.trim() : "";
    if (!code || !name || games.has(code))
      throw new Error("دليل ألعاب G2Bulk يحتوي لعبة بمعرّف أو اسم غير صالح.");
    const parentId = topupPrefix + encodeURIComponent(code);
    games.set(code, {
      code,
      parentId,
      name,
      kind: "topups",
      image: supplierImageUrl(row.image_url ?? row.image, base),
      description: typeof row.description === "string" && row.description.trim()
        ? row.description.trim().slice(0, 2000)
        : undefined,
    });
  }
  return games;
}

function indexCardCategories(rows, base) {
  const categories = new Map();
  for (const row of rows) {
    const id = numericId(row?.id);
    const name = typeof (row?.title ?? row?.name) === "string" ? String(row.title ?? row.name).trim() : "";
    if (!id || !name || categories.has(id))
      throw new Error("دليل أقسام بطاقات G2Bulk يحتوي قسمًا غير صالح.");
    const countRaw = Number(row.product_count);
    const offerCount = Number.isSafeInteger(countRaw) && countRaw >= 0 ? countRaw : undefined;
    categories.set(id, {
      id,
      parentId: cardCatPrefix + id,
      name,
      kind: "giftcards",
      image: supplierImageUrl(row.image_url ?? row.image, base),
      description: typeof row.description === "string" && row.description.trim()
        ? row.description.trim().slice(0, 2000)
        : undefined,
      offerCount,
    });
  }
  return categories;
}

function normalizeTopupOffer(row, game, gameImage, source) {
  const id = numericId(row?.id);
  const name = typeof row?.name === "string" ? row.name.trim() : "";
  const price = parsePriceValue(row?.amount ?? row?.price);
  const currency = String(row?.currency ?? source.currency ?? "USD").toUpperCase();
  if (!id || !name || !Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency))
    return null;
  return {
    externalId: `${game.parentId}:${id}`,
    parentExternalId: game.parentId,
    name,
    price,
    currency,
    game: game.name,
    gameImage: gameImage || game.image,
    gameDescription: game.description,
    serviceType: "topups",
    available: true,
  };
}

function normalizeCardOffer(row, cat, base, source) {
  const id = numericId(row?.id);
  const name = typeof (row?.title ?? row?.name) === "string" ? String(row.title ?? row.name).trim() : "";
  const price = parsePriceValue(row?.unit_price ?? row?.price);
  const currency = String(row?.currency ?? source.currency ?? "USD").toUpperCase();
  if (!id || !name || !Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency))
    return null;
  const stock = parseStockValue(row?.stock);
  const available = stock === undefined ? true : stock > 0;
  const gameName = cat?.name || (typeof row?.category_title === "string" ? row.category_title.trim() : "") || "بطاقات G2Bulk";
  const image = supplierImageUrl(row?.image_url ?? row?.image, base);
  return {
    externalId: cardOfferPrefix + id,
    legacyExternalId: id,
    parentExternalId: cat?.parentId || (numericId(row?.category_id) ? cardCatPrefix + numericId(row.category_id) : undefined),
    name,
    price,
    currency,
    game: gameName,
    gameImage: cat?.image,
    gameDescription: cat?.description,
    ...(image && { image }),
    description: typeof row?.description === "string" && row.description.trim()
      ? row.description.trim().slice(0, 2000)
      : undefined,
    serviceType: "giftcards",
    available,
    ...(stock !== undefined && { stock }),
  };
}

export async function readG2Bulk(source, key, reader, {
  signal, preview = false, browse, wait = ms => delay(ms, undefined, { signal }),
  allowPartial = false, discoveryCache,
} = {}) {
  const base = "https://api.g2bulk.com/v1/";
  const selected = preview ? null : source.selectedIds;
  if (selected?.length === 0) return { products: [], mapping: {}, adapter: "g2bulk" };

  let requests = 0;
  async function get(resource) {
    signal?.throwIfAborted();
    if (requests++) await wait(Math.max(150, source.pagination?.delayMs || 0));
    signal?.throwIfAborted();
    const url = new URL(resource, base);
    const payload = await reader({
      ...source,
      endpoint: url.href,
      authType: "header",
      headerName: "X-API-Key",
    }, key);
    if (payload?.success !== true)
      throw new Error("G2Bulk لم يرجع استجابة كتالوج صالحة.");
    return payload;
  }

  const now = discoveryCache?.now ?? Date.now();
  const cached = discoveryCache?.g2bulkDirectory;
  let topupGames;
  let cardCategories;
  if (cached?.expiresAt > now) {
    topupGames = cached.topupGames;
    cardCategories = cached.cardCategories;
  } else {
    const gamesPayload = await get("games");
    if (!Array.isArray(gamesPayload.games))
      throw new Error("G2Bulk لم يرجع قائمة ألعاب الشحن المباشر.");
    topupGames = indexTopupGames(gamesPayload.games, base);

    const catsPayload = await get("category");
    if (!Array.isArray(catsPayload.categories))
      throw new Error("G2Bulk لم يرجع قائمة أقسام البطاقات.");
    cardCategories = indexCardCategories(catsPayload.categories, base);

    if (discoveryCache) {
      discoveryCache.g2bulkDirectory = {
        topupGames,
        cardCategories,
        expiresAt: now + 60 * 60 * 1000,
      };
    }
  }

  const allTopups = [...topupGames.values()];
  const visibleCardCats = [...cardCategories.values()].filter(cat => cat.offerCount === undefined || cat.offerCount > 0);
  const allEntries = [...allTopups, ...visibleCardCats];

  let readCount = 0;
  let skippedCount = 0;
  const failedParents = [];

  async function topupOffersFor(game) {
    const payload = await get(`games/${encodeURIComponent(game.code)}/catalogue`);
    if (!Array.isArray(payload.catalogues))
      throw new Error("G2Bulk لم يرجع باقات صالحة للعبة " + game.name + ".");
    const gameImage = supplierImageUrl(payload.game?.image_url ?? payload.game?.image, base) || game.image;
    const ids = new Set();
    const offers = [];
    let invalid = 0;
    readCount += payload.catalogues.length;
    for (const row of payload.catalogues) {
      const id = numericId(row?.id);
      if (id && ids.has(id))
        throw new Error("G2Bulk كرر باقة داخل كتالوج اللعبة.");
      if (id) ids.add(id);
      const offer = normalizeTopupOffer(row, game, gameImage, source);
      if (offer) offers.push(offer);
      else invalid++;
    }
    return { offers, invalid };
  }

  async function cardOffersForCategory(cat) {
    const payload = await get(`category/${encodeURIComponent(cat.id)}`);
    if (!Array.isArray(payload.products))
      throw new Error("G2Bulk لم يرجع منتجات صالحة لقسم " + cat.name + ".");
    const ids = new Set();
    const offers = [];
    let invalid = 0;
    readCount += payload.products.length;
    for (const row of payload.products) {
      const id = numericId(row?.id);
      if (id && ids.has(id))
        throw new Error("G2Bulk كرر منتجًا داخل قسم البطاقات.");
      if (id) ids.add(id);
      const offer = normalizeCardOffer(row, cat, base, source);
      if (offer) offers.push(offer);
      else invalid++;
    }
    return { offers, invalid };
  }

  async function allCardOffers() {
    const payload = await get("products");
    if (!Array.isArray(payload.products))
      throw new Error("G2Bulk لم يرجع قائمة البطاقات.");
    const ids = new Set();
    const offers = [];
    let invalid = 0;
    readCount += payload.products.length;
    for (const row of payload.products) {
      const id = numericId(row?.id);
      if (id && ids.has(id))
        throw new Error("G2Bulk كرر منتجًا في قائمة البطاقات.");
      if (id) ids.add(id);
      const cat = cardCategories.get(numericId(row?.category_id));
      const offer = normalizeCardOffer(row, cat, base, source);
      if (offer) offers.push(offer);
      else invalid++;
    }
    return { offers, invalid };
  }

  const ensureSafe = data => {
    if (key && JSON.stringify(data).includes(key))
      throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
    return data;
  };

  const finish = (items, directory) => ensureSafe({
    products: items,
    mapping: { id: "id", name: "name", price: "amount" },
    adapter: "g2bulk",
    sampled: preview,
    gameCount: allEntries.length,
    readCount,
    skippedCount,
    ...(skippedCount && { excludedReasons: { invalid_offer: skippedCount } }),
    ...(directory && { browse: directory }),
    ...(failedParents.length && { failedParents }),
  });

  if (preview) {
    const kind = browse?.kind || "all";
    const search = browse?.search || "";
    const offset = browse?.offset ?? 0;
    const query = search.trim().toLocaleLowerCase();
    if (!["all", "topups", "giftcards"].includes(kind))
      throw new Error("قسم G2Bulk غير معروف.");
    const matching = allEntries.filter(entry =>
      (kind === "all" || entry.kind === kind) &&
      (entry.name.toLocaleLowerCase().includes(query) ||
        (entry.code && entry.code.toLocaleLowerCase().includes(query))));
    const page = matching.slice(offset, offset + gamePageSize);
    const chosen = browse?.category
      ? page.find(entry => entry.parentId === browse.category)
      : browse?.gamesFirst
        ? undefined
        : page[0];
    if (browse?.category && !chosen)
      throw new Error("اللعبة المختارة ليست في الصفحة الحالية.");
    let offers = [];
    let invalid = 0;
    if (chosen) {
      const res = chosen.kind === "topups"
        ? await topupOffersFor(chosen)
        : await cardOffersForCategory(chosen);
      offers = res.offers;
      invalid = res.invalid;
    }
    skippedCount = invalid;
    const offerOffset = browse?.offerOffset ?? 0;
    return finish(offers.slice(offerOffset, offerOffset + (browse ? offerPageSize : 5)), browse && {
      kind,
      kinds: ["all", "topups", "giftcards"],
      offset,
      search,
      total: matching.length,
      category: chosen ? chosen.parentId : "",
      categories: page.map(entry => ({
        id: entry.parentId,
        name: entry.name,
        image: entry.image,
        ...(entry.offerCount !== undefined && { offerCount: entry.offerCount }),
        serviceType: entry.kind,
      })),
      nextOffset: offset + page.length < matching.length ? offset + page.length : null,
      offerOffset,
      offerTotal: offers.length,
    });
  }

  const products = [];
  const seenExternalIds = new Set();
  const pushOffers = ({ offers, invalid }, filterFn) => {
    skippedCount += invalid;
    for (const offer of offers) {
      if (filterFn && !filterFn(offer)) continue;
      if (seenExternalIds.has(offer.externalId)) continue;
      seenExternalIds.add(offer.externalId);
      products.push(offer);
    }
  };

  const wanted = selected ? new Set(selected) : null;
  const wantAllTopups = !wanted || wanted.has("topups:*");
  const wantAllCards = !wanted || wanted.has("giftcards:*");

  const topupGamesToFetch = new Map();
  const specificTopupOfferIds = new Set();
  const cardCatsToFetch = new Map();
  const specificCardIds = new Set();

  if (wanted) {
    for (const id of wanted) {
      if (id === "topups:*" || id === "giftcards:*") continue;
      if (id.startsWith(topupPrefix)) {
        const rest = id.slice(topupPrefix.length);
        const colon = rest.indexOf(":");
        const encodedCode = colon === -1 ? rest : rest.slice(0, colon);
        let decoded;
        try { decoded = decodeURIComponent(encodedCode); } catch { decoded = encodedCode; }
        const game = topupGames.get(decoded);
        if (game) {
          topupGamesToFetch.set(game.code, game);
          if (colon !== -1) specificTopupOfferIds.add(id);
        } else {
          failedParents.push({ id, reason: "اللعبة المختارة غير موجودة في دليل G2Bulk." });
        }
      } else if (id.startsWith(cardCatPrefix)) {
        const catId = id.slice(cardCatPrefix.length);
        const cat = cardCategories.get(catId);
        if (cat) cardCatsToFetch.set(cat.id, cat);
        else failedParents.push({ id, reason: "قسم البطاقات المختار غير موجود في دليل G2Bulk." });
      } else if (id.startsWith(cardOfferPrefix) || numericId(id)) {
        specificCardIds.add(id);
      }
    }
  }

  const targetTopups = wantAllTopups ? allTopups : [...topupGamesToFetch.values()];
  for (const game of targetTopups) {
    try {
      const res = await topupOffersFor(game);
      if (allowPartial && res.invalid) throw new Error("بعض باقات اللعبة غير صالحة.");
      const keepWholeGame = wantAllTopups || wanted.has(game.parentId);
      pushOffers(res, keepWholeGame ? undefined : offer => specificTopupOfferIds.has(offer.externalId));
    } catch (error) {
      if (!allowPartial || signal?.aborted || error.retryAfterSeconds || [401, 403, 429].includes(error.statusCode))
        throw error;
      failedParents.push({ id: game.parentId, name: game.name, reason: "تعذر تحديث باقات اللعبة." });
    }
  }

  if (wantAllCards || specificCardIds.size > 0) {
    const res = await allCardOffers();
    pushOffers(res, wantAllCards
      ? undefined
      : offer =>
        wanted.has(offer.externalId) ||
        wanted.has(offer.legacyExternalId) ||
        (offer.parentExternalId && wanted.has(offer.parentExternalId)));
  } else {
    for (const cat of cardCatsToFetch.values()) {
      try {
        const res = await cardOffersForCategory(cat);
        if (allowPartial && res.invalid) throw new Error("بعض بطاقات القسم غير صالحة.");
        pushOffers(res);
      } catch (error) {
        if (!allowPartial || signal?.aborted || error.retryAfterSeconds || [401, 403, 429].includes(error.statusCode))
          throw error;
        failedParents.push({ id: cat.parentId, name: cat.name, reason: "تعذر تحديث بطاقات القسم." });
      }
    }
  }

  if (failedParents.length && !allowPartial && !products.length)
    throw new Error("بعض الألعاب المختارة لم تعد متاحة عند G2Bulk.");

  return finish(products);
}
