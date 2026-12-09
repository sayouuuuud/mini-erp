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

function normalizeOffer(kind, category, parentId, offer, ids, key) {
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
    !Number.isFinite(price) ||
    price < 0
  )
    throw new Error("المورد رجع باقة بدون سعر دولار صالح. لم تُحفظ لقطة جزئية.");
  let image;
  try {
    const url = new URL(offer.imageurl || category.imageurl, BASE);
    if ((offer.imageurl || category.imageurl) && url.protocol === "https:")
      image = url.href;
  } catch {
    /* Optional image. */
  }
  const product = {
    externalId,
    parentExternalId: parentId,
    name: `${category.name} — ${offer.name}`,
    price,
    currency: "USD",
    game: category.name,
    variant: offer.name,
    serviceType: kind,
    description:
      offer.description || offer.note_product || category.note || category.info,
    image,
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

async function browseBulkepin(get, allowedKinds, request, key) {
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
    : rows[0];
  if (request.category && !chosen)
    throw new Error(
      "القائمة اتغيرت عند المورد. اختار اللعبة أو المنتج من جديد.",
    );
  const categories = rows.map(({ category, id }) => {
    let image;
    try {
      const url = new URL(category.imageurl, BASE);
      if (category.imageurl && url.protocol === "https:") image = url.href;
    } catch {
      /* Optional image. */
    }
    return {
      id,
      name: category.name,
      ...(image ? { image } : {}),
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
      normalizeOffer(kind, chosen.category, chosen.id, offer, ids, key),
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
  const discovery = await get("catalog");
  if (
    !Array.isArray(discovery.product_kinds) ||
    discovery.product_kinds.some((kind) => !Object.hasOwn(kinds, kind))
  )
    throw new Error("المورد رجع أقسامًا غير معروفة. يلزم تحديث موائم Bulkepin.");
  const requestedKind = new URL(source.endpoint).searchParams.get("kind");
  if (requestedKind && !discovery.product_kinds.includes(requestedKind))
    throw new Error("قسم Bulkepin المطلوب غير موجود.");
  if (preview && browse)
    return browseBulkepin(
      get,
      requestedKind ? [requestedKind] : discovery.product_kinds,
      browse,
      key,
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
  const ids = new Set();
  let previewCategories = 0;
  const finish = () => ({
    products,
    mapping: { items: "", id: "externalId", name: "name", price: "price" },
    adapter: "bulkepin",
    sampled: preview,
  });
  for (const kind of selectedKinds) {
    const kindSelected = selected?.has(kind + ":*") ?? false;
    let offset = 0;
    let complete = false;
    const categoryIds = new Set();
    const maxPages = source.pagination?.maxPages || 5000;
    for (let page = 0; page < maxPages; page++) {
      const data = await get("products", {
        kind,
        limit: preview ? 1 : 100,
        offset,
      });
      if (!Array.isArray(data.items))
        throw new Error("المورد لم يرجع قائمة المنتجات المتوقعة.");
      if (!data.items.length) {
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
        const offers = await get("offers", { kind, id: rawId });
        if (!Array.isArray(offers.offers))
          throw new Error("المورد لم يرجع قائمة الباقات المتوقعة.");
        for (const offer of offers.offers) {
          const product = normalizeOffer(
            kind,
            category,
            parentId,
            offer,
            ids,
            key,
          );
          if (
            selected &&
            !kindSelected &&
            !selected.has(parentId) &&
            !selected.has(product.externalId)
          )
            continue;
          products.push(product);
          if (preview && products.length === 5) return finish();
        }
        if (pending) {
          for (const id of pending)
            if (id === parentId || id.startsWith(parentId + ":"))
              pending.delete(id);
          if (!pending.size) return finish();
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
  return finish();
}
