import { supplierImageUrl, gameMedia } from "./catalog-media.mjs";
import { isValidPurchaseCost } from "./catalog-model.mjs";
import { setTimeout as delay } from "node:timers/promises";

const BASE = "https://bulkepin.com/api/public/v1";
const kinds = {
  topups: "category_id",
  giftcards: "category_id",
  gamekeys: "game_id",
  manual: "manual_service_id",
  "steam-gift": "app_id",
};

export function isBulkepinEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return (
      url.origin === "https://bulkepin.com" &&
      !url.username &&
      !url.password &&
      /^\/api\/public\/v1(?:\/(?:catalog|products))?\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function normalizeOffer(kind, category, parentId, offer, ids, key, source = null) {
  const offerId =
    offer.offer_id ??
    offer.card_id ??
    offer.key_id ??
    offer.product_id ??
    offer.sub_id ??
    offer.id ??
    offer.name;
  if (
    !["string", "number"].includes(typeof offerId) ||
    !String(offerId) ||
    !offer.name
  )
    throw new Error("المورد رجع باقة بدون اسم أو رقم صالح.");
  const region = offer.region ?? category.region;
  const externalId = `${parentId}:${encodeURIComponent(String(offerId))}:${encodeURIComponent(String(region || ""))}`;
  if (ids.has(externalId)) throw new Error("المورد رجع أرقام باقات مكررة.");
  ids.add(externalId);
  const rawPrice = offer.price_usd;
  const price = Number(rawPrice);
  if (
    !["string", "number"].includes(typeof rawPrice) ||
    String(rawPrice).trim() === "" ||
    !isValidPurchaseCost(price, offer, source)
  )
    throw new Error("المورد رجع باقة بدون سعر دولار صالح. لم تُحفظ لقطة جزئية.");
  const image = supplierImageUrl(offer.imageurl, BASE);
  const gameImage = supplierImageUrl(category.imageurl, BASE);
  const { gameDescription } = gameMedia({ ...category, summary: category.note || category.info });
  const product = {
    externalId,
    parentExternalId: parentId,
    name: `${category.name} — ${offer.name}`,
    price,
    ...(price === 0 && { isFree: true }),
    currency: "USD",
    game: category.name,
    variant: offer.name,
    serviceType: kind,
    description:
      offer.description || offer.note_product,
    image,
    gameImage,
    gameDescription,
    fetchedAt: new Date().toISOString(),
  };
  if (region) product.region = String(region);
  if (
    typeof offer.stock === "number" &&
    Number.isFinite(offer.stock) &&
    offer.stock >= 0
  )
    product.stock = offer.stock;
  if (typeof offer.available === "boolean") product.available = offer.available;
  if (key && JSON.stringify(product).includes(key))
    throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
  return product;
}

function categoryId(kind, category) {
  const id = category?.[kinds[kind]] ?? category?.appid ?? category?.id;
  if (
    !["string", "number"].includes(typeof id) ||
    !String(id) ||
    typeof category.name !== "string" ||
    !category.name.trim()
  )
    throw new Error("المورد رجع منتجًا بدون اسم أو رقم صالح.");
  return id;
}

async function browseBulkepin(get, allowedKinds, request, key, source) {
  const kind =
    request.kind ||
    (allowedKinds.includes("topups") ? "topups" : allowedKinds[0]);
  if (!allowedKinds.includes(kind))
    throw new Error("قسم Bulkepin المطلوب غير موجود.");
  const offset = request.offset ?? 0;
  const search = request.search || "";
  const pageSize = 10;
  const page = await get("products", { kind, limit: pageSize, offset, search });
  if (!Array.isArray(page.items))
    throw new Error("المورد لم يرجع قائمة المنتجات المتوقعة.");
  const rows = page.items.slice(0, pageSize).map((category) => {
    const rawId = categoryId(kind, category);
    return {
      category,
      rawId,
      id: `${kind}:${encodeURIComponent(String(rawId))}`,
    };
  });
  const chosen = request.category
    ? rows.find((row) => row.id === request.category)
    : request.gamesFirst ? undefined : rows[0];
  if (request.category && !chosen)
    throw new Error(
      "القائمة اتغيرت عند المورد. اختار اللعبة أو المنتج من جديد.",
    );
  const categories = rows.map(({ category, id }) => {
    const image = supplierImageUrl(category.imageurl, BASE);
    const offerCount = Number(category.offers_count ?? category.products_count ?? category.packages_count);
    return {
      id,
      name: category.name,
      ...(image ? { image } : {}),
      ...(Number.isSafeInteger(offerCount) && offerCount >= 0 ? { offerCount } : {}),
    };
  });
  if (key && JSON.stringify(categories).includes(key))
    throw new Error("رد المصدر يحتوي على بيانات اعتماد.");
  const ids = new Set();
  let products = [];
  if (chosen) {
    const { offers } = await get("offers", { kind, id: chosen.rawId });
    if (!Array.isArray(offers))
      throw new Error("المورد لم يرجع قائمة الباقات المتوقعة.");
    products = offers.map((offer) =>
      normalizeOffer(kind, chosen.category, chosen.id, offer, ids, key, source),
    );
  }
  const offerOffset = request.offerOffset ?? 0;
  const total =
    Number.isSafeInteger(page.total) && page.total >= 0
      ? page.total
      : undefined;
  return {
    adapter: "bulkepin",
    sampled: true,
    products: products.slice(offerOffset, offerOffset + 20),
    browse: {
      kind,
      kinds: allowedKinds,
      categories,
      offset,
      search,
      total,
      nextOffset:
        categories.length &&
        (total === undefined || offset + categories.length < total)
          ? offset + categories.length
          : null,
      category: chosen?.id || "",
      offerOffset,
      offerTotal: products.length,
    },
  };
}

// Bulkepin separates category metadata from priced offers. Never treat its API
// root, or an unpriced category, as a sellable product.
export async function readBulkepin(
  source,
  key,
  reader,
  {
    preview = false,
    browse,
    signal,
    wait = (ms) => delay(ms, undefined, { signal }),
    allowPartial = false,
    discoveryCache,
  } = {},
) {
  let requests = 0;
  async function get(resource, params = {}) {
    signal?.throwIfAborted();
    if (requests++) await wait(Math.max(1200, source.pagination?.delayMs || 0));
    signal?.throwIfAborted();
    const url = new URL(BASE + "/" + resource);
    for (const [name, value] of Object.entries(params))
      url.searchParams.set(name, String(value));
    const body = await reader({ ...source, endpoint: url.href }, key);
    if (!body || body.ok !== true)
      throw new Error(
        "المورد لم يرجع بيانات كتالوج ناجحة. لم تُحفظ بيانات جزئية.",
      );
    return body;
  }
  if (source.selectedIds?.length === 0 && !preview)
    return { products: [], mapping: {}, adapter: "bulkepin" };
  const discovery = discoveryCache?.kinds || await get("catalog");
  if (
    !Array.isArray(discovery.product_kinds) ||
    discovery.product_kinds.some((kind) => !Object.hasOwn(kinds, kind))
  )
    throw new Error("المورد رجع أقسامًا غير معروفة. يلزم تحديث موائم Bulkepin.");
  if (discoveryCache) discoveryCache.kinds = discovery;
  const requestedKind = new URL(source.endpoint).searchParams.get("kind");
  if (requestedKind && !discovery.product_kinds.includes(requestedKind))
    throw new Error("قسم Bulkepin المطلوب غير موجود.");
  if (preview && browse)
    return browseBulkepin(
      get,
      requestedKind ? [requestedKind] : discovery.product_kinds,
      browse,
      key,
      source,
    );
  const selected =
    preview || source.selectedIds === null || source.selectedIds === undefined
      ? null
      : new Set(source.selectedIds);
  const hasKindWildcard =
    selected !== null && [...selected].some((id) => id.endsWith(":*"));
  const pending = selected && !hasKindWildcard ? new Set(selected) : null;
  const selectedKinds = (
    requestedKind ? [requestedKind] : discovery.product_kinds
  ).filter(
    (kind) =>
      !selected ||
      selected.has(kind + ":*") ||
      [...selected].some((id) => id.startsWith(kind + ":")),
  );
  if (!selectedKinds.length && selected?.size)
    throw new Error(
      "استخدم أرقام منتجات Bulkepin الظاهرة في المعاينة، مثل topups:game:offer:.",
    );
  const products = [];
  const failedParents = [];
  const ids = new Set();
  let readCount = 0;
  let previewCategories = 0;
  const finish = () => ({
    products,
    mapping: { items: "", id: "externalId", name: "name", price: "price" },
    adapter: "bulkepin",
    sampled: preview,
    readCount,
    ...(failedParents.length && { failedParents }),
  });
  const catalogCache = discoveryCache && pending?.size ? discoveryCache.selectedGames : null;
  const discoveredGames = [];
  const fetchCategory = async (kind, category, rawId, parentId, kindSelected) => {
    try {
      const offers = await get("offers", { kind, id: rawId });
      if (!Array.isArray(offers.offers))
        throw new Error("المورد لم يرجع قائمة الباقات المتوقعة.");
      readCount += offers.offers.length;
      const batch = offers.offers.map(offer =>
        normalizeOffer(kind, category, parentId, offer, ids, key, source));
      for (const product of batch) {
        if (selected && !kindSelected && !selected.has(parentId) && !selected.has(product.externalId)) continue;
        products.push(product);
        if (preview && products.length === 5) break;
      }
    } catch (error) {
      if (!allowPartial || preview || signal?.aborted || error.retryAfterSeconds ||
          [401, 403, 429].includes(error.statusCode) || /بيانات اعتماد/.test(error.message)) throw error;
      failedParents.push({ id: parentId, name: category.name, reason: "تعذر تحديث أسعار اللعبة أو بيانات باقاتها." });
    }
    discoveredGames.push({ kind, category, rawId, parentId });
  };
  if (catalogCache?.expiresAt > (discoveryCache?.now ?? Date.now())) {
    for (const game of catalogCache.games) {
      await fetchCategory(game.kind, game.category, game.rawId, game.parentId, false);
    }
    return finish();
  }
  const rememberGames = () => {
    if (discoveryCache && pending) discoveryCache.selectedGames = {
      games: discoveredGames, expiresAt: (discoveryCache?.now ?? Date.now()) + 60 * 60 * 1000,
    };
    return finish();
  };
  for (const kind of selectedKinds) {
    const kindSelected = selected?.has(kind + ":*") ?? false;
    let offset = 0;
    let complete = false;
    const categoryIds = new Set();
    let advertisedTotal;
    const maxPages = source.pagination?.maxPages || 5000;
    for (let page = 0; page < maxPages; page++) {
      const data = await get("products", {
        kind,
        limit: preview ? 1 : 100,
        offset,
      });
      if (!Array.isArray(data.items))
        throw new Error("المورد لم يرجع قائمة المنتجات المتوقعة.");
      if (Number.isSafeInteger(data.total) && data.total >= 0) advertisedTotal ??= data.total;
      if (!data.items.length) {
        if (advertisedTotal !== undefined && offset < advertisedTotal)
          throw new Error("انتهت صفحات ألعاب المورد قبل اكتمال العدد المعلن.");
        complete = true;
        break;
      }
      for (const category of data.items) {
        const rawId = categoryId(kind, category);
        const parentId = `${kind}:${encodeURIComponent(String(rawId))}`;
        if (categoryIds.has(parentId))
          throw new Error("المورد كرر منتجات بين الصفحات. لم تُحفظ لقطة جزئية.");
        categoryIds.add(parentId);
        if (
          selected &&
          !kindSelected &&
          ![...selected].some(
            (id) => id === parentId || id.startsWith(parentId + ":"),
          )
        )
          continue;
        await fetchCategory(kind, category, rawId, parentId, kindSelected);
        if (preview && products.length >= 5) return finish();
        if (pending) {
          for (const id of pending)
            if (id === parentId || id.startsWith(parentId + ":"))
              pending.delete(id);
          if (!pending.size) return rememberGames();
        }
        if (preview && ++previewCategories >= 3) return finish();
      }
      offset += data.items.length;
      if (preview && products.length) return finish();
      if (Number.isSafeInteger(data.total) && offset >= data.total) {
        complete = true;
        break;
      }
    }
    if (!complete)
      throw new Error(
        "لم ينته كتالوج المورد ضمن حد الصفحات. اختر منتجات محددة أو ارفع الحد من الإعدادات المتقدمة.",
      );
  }
  return rememberGames();
}

export async function readBulkepinOffer(source, key, offer, reader) {
  const [kind, encodedId, ...extra] = (offer.parentExternalId || "").split(":");
  if (!Object.hasOwn(kinds, kind) || !encodedId || extra.length)
    throw new Error("لا يتوفر فحص مباشر لهذا العرض.");
  const url = new URL(BASE + "/offers");
  url.searchParams.set("kind", kind);
  url.searchParams.set("id", decodeURIComponent(encodedId));
  const data = await reader({ ...source, endpoint: url.href }, key);
  if (data?.ok !== true || !Array.isArray(data.offers))
    throw new Error("تعذر التحقق من الباقة لدى المورد.");
  const ids = new Set();
  const options = data.offers.map(item =>
    normalizeOffer(kind, { name: offer.game || "", region: offer.region },
      offer.parentExternalId, item, ids, key, source));
  return options.find(item => item.externalId === offer.externalId);
}
