import { gameMedia, supplierImageUrl } from "./catalog-media.mjs";
import { isValidPurchaseCost } from "./catalog-model.mjs";
import { setTimeout as delay } from "node:timers/promises";

const AUTH_URL = "https://auth.reloadly.com/oauth/token";
const HOSTS = new Set([
  "https://giftcards.reloadly.com",
  "https://giftcards-sandbox.reloadly.com",
]);
const ACCEPT = "application/com.reloadly.giftcards-v1+json";
const tokenCache = new Map();

export function isReloadlyEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return (
      HOSTS.has(url.origin) &&
      !url.username &&
      !url.password &&
      /^\/?(?:products(?:\/\d+)?)?\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function parseReloadlyCredentials(key) {
  const raw = String(key || "").trim();
  if (!raw)
    throw new Error("أدخل Client ID و Client Secret لحساب Reloadly.");
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.clientId?.trim() && parsed?.clientSecret?.trim()) {
        return {
          clientId: parsed.clientId.trim(),
          clientSecret: parsed.clientSecret.trim(),
        };
      }
    } catch {
      /* Fall through to colon check. */
    }
  }
  const idx = raw.indexOf(":");
  if (idx > 0 && idx < raw.length - 1) {
    return {
      clientId: raw.slice(0, idx).trim(),
      clientSecret: raw.slice(idx + 1).trim(),
    };
  }
  throw new Error("بيانات اعتماد Reloadly تحتاج Client ID و Client Secret.");
}

export function expandReloadlyProduct(item, fetchedAt = new Date().toISOString(), source = null) {
  if (!item || typeof item !== "object" || item.productId === undefined)
    return [];
  const productId = String(item.productId);
  const productName = String(item.productName || "").trim();
  if (!productName) return [];
  const senderCurrency = String(item.senderCurrencyCode || "USD").toUpperCase();
  const recipientCurrency = String(
    item.recipientCurrencyCode || senderCurrency,
  ).toUpperCase();
  const discount = Number(item.discountPercentage || 0);
  const fee = Number(item.senderFee || 0);
  const discountFactor =
    Number.isFinite(discount) && discount > 0 && discount < 100
      ? 1 - discount / 100
      : 1;
  const region =
    item.country?.isoName || (item.global ? "GLOBAL" : "") || "GLOBAL";
  const image = supplierImageUrl(item.logoUrls?.[0]);
  const brandMedia = gameMedia(item.brand);
  const gameImage = supplierImageUrl(brandMedia.gameImage);
  const gameDescription = brandMedia.gameDescription;
  const available = item.status !== "INACTIVE";
  const game = item.brand?.brandName || productName;

  const fixedSender = Array.isArray(item.fixedSenderDenominations)
    ? item.fixedSenderDenominations
    : [];
  const fixedRecipient = Array.isArray(item.fixedRecipientDenominations)
    ? item.fixedRecipientDenominations
    : [];
  const denomMap =
    item.fixedRecipientToSenderDenominationsMap &&
    typeof item.fixedRecipientToSenderDenominationsMap === "object"
      ? item.fixedRecipientToSenderDenominationsMap
      : null;

  const offers = [];
  if (fixedRecipient.length || fixedSender.length) {
    const count = Math.max(fixedRecipient.length, fixedSender.length);
    for (let i = 0; i < count; i++) {
      const rec = fixedRecipient[i];
      const rawSender =
        fixedSender[i] !== undefined
          ? Number(fixedSender[i])
          : denomMap && rec !== undefined
            ? Number(denomMap[String(rec)] ?? denomMap[rec.toFixed?.(2)])
            : Number(rec);
      if (!Number.isFinite(rawSender) || rawSender < 0) continue;
      const cost =
        Math.round((rawSender * discountFactor + (Number.isFinite(fee) ? fee : 0)) * 10000) /
        10000;
      if (!isValidPurchaseCost(cost, item, source)) continue;
      const denomLabel =
        rec !== undefined
          ? `${rec} ${recipientCurrency}`
          : `${rawSender} ${senderCurrency}`;
      offers.push({
        externalId: `reloadly:${productId}:${encodeURIComponent(String(rec ?? rawSender))}`,
        parentExternalId: `reloadly:${productId}`,
        name: `${productName} — ${denomLabel}`,
        price: cost,
        ...(cost === 0 && { isFree: true }),
        currency: senderCurrency,
        game,
        variant: denomLabel,
        region,
        serviceType: "giftcard",
        description:
          item.redeemInstruction?.concise ||
          (discount > 0 ? `يشمل خصم ${discount}%` : undefined),
        image,
        gameImage,
        gameDescription,
        available,
        fetchedAt,
      });
    }
    return offers;
  }

  const minSender = Number(item.minSenderDenomination);
  const maxSender = Number(item.maxSenderDenomination);
  if (Number.isFinite(minSender) && minSender >= 0) {
    const cost =
      Math.round((minSender * discountFactor + (Number.isFinite(fee) ? fee : 0)) * 10000) /
      10000;
    if (!isValidPurchaseCost(cost, item, source)) return offers;
    const rangeLabel = Number.isFinite(maxSender)
      ? `${minSender}–${maxSender} ${senderCurrency}`
      : `${minSender} ${senderCurrency}`;
    offers.push({
      externalId: `reloadly:${productId}:range`,
      parentExternalId: `reloadly:${productId}`,
      name: `${productName} — (${rangeLabel})`,
      price: cost,
      ...(cost === 0 && { isFree: true }),
      currency: senderCurrency,
      game,
      variant: rangeLabel,
      region,
      serviceType: "giftcard",
      description: `فئة متغيرة من ${minSender} إلى ${maxSender || minSender} ${senderCurrency}`,
      image,
      gameImage,
      gameDescription,
      available,
      fetchedAt,
    });
  }
  return offers;
}

export async function readReloadly(
  source,
  key,
  {
    postJson,
    getJson,
    preview = false,
    browse,
    signal,
    wait = (ms) => delay(ms, undefined, { signal }),
    now = Date.now,
    allowPartial = false,
  } = {},
) {
  const baseUrl = new URL(source.endpoint).origin;
  if (!HOSTS.has(baseUrl))
    throw new Error("رابط Reloadly يجب أن يكون الإنتاج أو Sandbox الرسمي.");
  const creds = parseReloadlyCredentials(key);

  const cacheKey = `${baseUrl}:${creds.clientId}:${creds.clientSecret.slice(-6)}`;
  let cached = tokenCache.get(cacheKey);
  if (!cached || now() >= cached.expiresAt) {
    const authData = await postJson(
      AUTH_URL,
      {
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        grant_type: "client_credentials",
        audience: baseUrl,
      },
      { Accept: "application/json", "Content-Type": "application/json" },
    );
    if (!authData?.access_token)
      throw new Error(
        "فشل تسجيل الدخول في Reloadly. تأكد من Client ID و Client Secret واختيار البيئة الصحيحة (إنتاج / تجريبي).",
      );
    const expiresIn = Number(authData.expires_in) || 3600;
    cached = {
      token: authData.access_token,
      expiresAt: now() + Math.max(60, expiresIn - 60) * 1000,
    };
    tokenCache.set(cacheKey, cached);
  }

  const headers = {
    Authorization: `Bearer ${cached.token}`,
    Accept: ACCEPT,
  };

  const fetchedAt = new Date(now()).toISOString();

  if (preview) {
    const pageNum = Math.max(1, Number(browse?.offset ?? 1) || 1);
    const url = new URL(`${baseUrl}/products`);
    url.searchParams.set("page", String(pageNum));
    url.searchParams.set("size", "10");
    if (browse?.search) url.searchParams.set("productName", browse.search);
    const payload = await getJson(url.href, headers);
    const items = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.content)
        ? payload.content
        : [];
    const products = items.flatMap((item) =>
      expandReloadlyProduct(item, fetchedAt, source),
    );
    const totalPages = Number(payload?.totalPages ?? 1);
    const totalElements = Number(payload?.totalElements ?? items.length);
    return {
      adapter: "reloadly",
      sampled: true,
      products,
      total: totalElements,
      mapping: { items: "content", id: "externalId", name: "name", price: "price" },
      page: {
        position: pageNum,
        previous: pageNum > 1 ? pageNum - 1 : null,
        next:
          payload?.last === false || pageNum < totalPages
            ? pageNum + 1
            : null,
      },
    };
  }

  // Full / selective background sync
  if (source.selectedIds !== null && source.selectedIds !== undefined) {
    if (!source.selectedIds.length)
      return { products: [], mapping: {}, adapter: "reloadly" };
    const productIds = new Set();
    for (const id of source.selectedIds) {
      const m = String(id).match(/^reloadly:([^:]+)/);
      if (m) productIds.add(m[1]);
    }
    if (!productIds.size)
      return { products: [], mapping: {}, adapter: "reloadly" };
    const selectedSet = new Set(source.selectedIds);
    const products = [];
    const failedParents = [];
    let count = 0;
    let readCount = 0;
    for (const productId of productIds) {
      signal?.throwIfAborted();
      if (count++) await wait(Math.max(300, source.pagination?.delayMs || 300));
      let batch;
      try {
        const item = await getJson(`${baseUrl}/products/${encodeURIComponent(productId)}`, headers);
        if (String(item?.productId) !== productId)
          throw new Error("المورد لم يرجع بيانات المنتج المطلوب.");
        batch = expandReloadlyProduct(item, fetchedAt, source);
        if (!batch.length) throw new Error("المورد لم يرجع أسعارًا صالحة للمنتج.");
      } catch (error) {
        if (!allowPartial || signal?.aborted || error?.retryAfterSeconds ||
            [401, 403, 429].includes(error?.statusCode)) throw error;
        failedParents.push({ id: `reloadly:${productId}`, name: productId, reason: "تعذر تحديث باقات المنتج." });
        continue;
      }
      readCount += batch.length;
      for (const offer of batch) {
        if (selectedSet.has(offer.externalId) || selectedSet.has(offer.parentExternalId)) products.push(offer);
      }
    }
    return { products, mapping: {}, adapter: "reloadly", readCount, failedParents };
  }

  // Unfiltered sync: paginate through Reloadly catalog safely
  const products = [];
  const maxPages = Math.min(source.pagination?.maxPages || 100, 500);
  for (let page = 1; page <= maxPages; page++) {
    signal?.throwIfAborted();
    if (page > 1) await wait(Math.max(500, source.pagination?.delayMs || 500));
    const url = new URL(`${baseUrl}/products`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("size", "50");
    const payload = await getJson(url.href, headers);
    const items = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.content)
        ? payload.content
        : [];
    for (const item of items) {
      products.push(...expandReloadlyProduct(item, fetchedAt, source));
    }
    const totalPages = Number(payload?.totalPages ?? 1);
    if (!items.length || payload?.last === true || page >= totalPages) break;
  }
  return { products, mapping: {}, adapter: "reloadly" };
}

export function clearReloadlyTokenCache() {
  tokenCache.clear();
}
