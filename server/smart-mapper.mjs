import { joinCatalogRelations } from "./catalog-relations.mjs";
import { gameMedia } from "./catalog-media.mjs";
import {
  buildFieldProvenance,
  buildFourLayerModel,
  classifyCatalogRecord,
  hasDetailReference,
  isFreeOfferConfirmed,
  isValidPurchaseCost,
} from "./catalog-model.mjs";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const KNOWN_CONTAINERS = new Set([
  "items",
  "products",
  "games",
  "packages",
  "offers",
  "cards",
  "giftcards",
  "gift_cards",
  "catalog",
  "catalogue",
  "catalogues",
  "skus",
  "listings",
  "services",
  "denominations",
  "topups",
  "top_ups",
  "vouchers",
  "pins",
  "keys",
  "goods",
  "merchandise",
  "inventory",
  "entries",
  "records",
  "rows",
  "results",
  "list",
  "data",
  "content",
  "hits",
  "nodes",
  "edges",
  "plans",
  "bundles",
  "variants",
  "tiers",
]);

const WEAK_CONTAINERS = new Set([
  "errors",
  "warnings",
  "links",
  "pages",
  "breadcrumbs",
  "filters",
  "facets",
  "tags",
  "images",
  "screenshots",
  "headers",
  "meta",
  "logs",
  "currencies",
  "countries",
  "regions",
  "languages",
  "banners",
  "sliders",
  "categories",
  "menus",
  "navigation",
  "faqs",
  "reviews",
  "comments",
]);

const ID_SYNONYMS = new Map([
  ["id", 100],
  ["product_id", 98],
  ["item_id", 98],
  ["game_id", 96],
  ["offer_id", 96],
  ["package_id", 96],
  ["card_id", 95],
  ["denomination_id", 94],
  ["service_id", 94],
  ["plan_id", 94],
  ["variant_id", 92],
  ["external_id", 92],
  ["_id", 92],
  ["uuid", 90],
  ["uid", 88],
  ["sku", 88],
  ["product_sku", 88],
  ["code", 84],
  ["product_code", 86],
  ["item_code", 86],
  ["game_code", 85],
  ["pid", 82],
  ["gid", 82],
  ["category_id", 72],
  ["slug", 68],
  ["handle", 64],
  ["ref", 60],
  ["reference", 60],
  ["key", 58],
]);

const NAME_SYNONYMS = new Map([
  ["name", 100],
  ["title", 98],
  ["product_name", 98],
  ["item_name", 98],
  ["game_name", 96],
  ["product_title", 96],
  ["item_title", 96],
  ["game_title", 95],
  ["package_name", 94],
  ["offer_name", 94],
  ["card_name", 94],
  ["service_name", 92],
  ["display_name", 92],
  ["denomination_name", 90],
  ["plan_name", 90],
  ["sku_name", 88],
  ["item", 90],
  ["game", 88],
  ["games", 88],
  ["product", 88],
  ["package", 84],
  ["offer", 82],
  ["label", 80],
  ["caption", 72],
  ["heading", 72],
  ["subject", 68],
  ["brand_name", 64],
]);

const PRICE_SYNONYMS = new Map([
  ["price", 100],
  ["price_usd", 99],
  ["usd_price", 99],
  ["unit_price", 98],
  ["cost_price", 98],
  ["wholesale_price", 98],
  ["buy_price", 97],
  ["reseller_price", 97],
  ["sale_price", 96],
  ["selling_price", 96],
  ["sell_price", 96],
  ["final_price", 96],
  ["cost_usd", 96],
  ["pricing_price", 96],
  ["pricing_usd", 96],
  ["price_amount", 96],
  ["net_price", 95],
  ["cost", 95],
  ["price_value", 94],
  ["price_egp", 94],
  ["egp_price", 94],
  ["current_price", 92],
  ["offer_price", 92],
  ["discount_price", 90],
  ["base_price", 90],
  ["fixed_price", 90],
  ["amount", 88],
  ["usd", 86],
  ["retail_price", 82],
  ["egp", 82],
  ["list_price", 80],
]);

const PRICE_DISQUALIFY = new Set([
  "id",
  "_id",
  "product_id",
  "item_id",
  "game_id",
  "offer_id",
  "package_id",
  "category_id",
  "brand_id",
  "parent_id",
  "user_id",
  "stock",
  "quantity",
  "qty",
  "available_quantity",
  "stock_quantity",
  "inventory",
  "count",
  "total",
  "page",
  "limit",
  "skip",
  "offset",
  "index",
  "order",
  "sort",
  "sort_order",
  "position",
  "priority",
  "rank",
  "rating",
  "stars",
  "reviews",
  "review_count",
  "width",
  "height",
  "size",
  "year",
  "timestamp",
  "created_at",
  "updated_at",
  "discount_percent",
  "discount_percentage",
  "percentage",
  "percent",
  "tax_rate",
  "min_qty",
  "max_qty",
  "min_quantity",
  "max_quantity",
  "version",
  "min_price", "total_price", "from_price", "starting_price", "min_cost", "total_cost", "face_value", "fee", "rate", "value",
]);

const IMAGE_SYNONYMS = new Map([
  ["image", 100],
  ["image_url", 100],
  ["imageurl", 100],
  ["img", 96],
  ["img_url", 96],
  ["imgurl", 96],
  ["thumbnail", 95],
  ["thumb", 92],
  ["thumb_url", 94],
  ["thumbnail_url", 95],
  ["icon", 92],
  ["icon_url", 94],
  ["logo", 92],
  ["logo_url", 94],
  ["logo_urls", 92],
  ["cover", 92],
  ["cover_url", 94],
  ["cover_image", 96],
  ["cover_img", 95],
  ["cover_photo", 95],
  ["photo", 94],
  ["photo_url", 96],
  ["picture", 94],
  ["picture_url", 96],
  ["pic", 90],
  ["pic_url", 92],
  ["banner", 86],
  ["banner_url", 88],
  ["poster", 88],
  ["avatar", 82],
  ["artwork", 86],
  ["featured_image", 96],
  ["main_image", 96],
  ["product_image", 98],
  ["game_image", 96],
  ["images", 92],
  ["media", 80],
  ["src", 84],
]);

const DESCRIPTION_SYNONYMS = new Map([
  ["description", 100],
  ["desc", 96],
  ["short_description", 94],
  ["long_description", 94],
  ["full_description", 94],
  ["product_description", 96],
  ["game_description", 96],
  ["details", 92],
  ["detail", 88],
  ["summary", 92],
  ["about", 90],
  ["info", 86],
  ["note", 82],
  ["notes", 82],
  ["overview", 88],
  ["body", 84],
  ["content", 82],
  ["text", 76],
  ["bio", 78],
  ["excerpt", 84],
  ["blurb", 80],
  ["instructions", 82],
  ["redeem_instructions", 84],
  ["how_to_redeem", 80],
  ["specs", 78],
  ["specification", 78],
  ["subtitle", 72],
]);

const GAME_SYNONYMS = new Map([
  ["game", 100],
  ["game_name", 100],
  ["game_title", 98],
  ["games", 92],
  ["category_name", 94],
  ["category", 88],
  ["brand_name", 92],
  ["brand", 86],
  ["app_name", 90],
  ["app", 84],
  ["franchise", 88],
  ["platform", 82],
  ["publisher", 78],
  ["group_name", 86],
  ["group", 80],
  ["parent_name", 92],
  ["product_group", 86],
  ["series", 82],
  ["vendor", 74],
]);

const VARIANT_SYNONYMS = new Map([
  ["variant", 100],
  ["package", 96],
  ["package_name", 98],
  ["denomination", 96],
  ["amount_label", 94],
  ["plan", 90],
  ["tier", 88],
  ["option", 86],
  ["edition", 88],
  ["bundle", 86],
  ["value_label", 86],
  ["variant_name", 98],
]);

const REGION_SYNONYMS = new Map([
  ["region", 100],
  ["region_code", 98],
  ["country", 94],
  ["country_code", 96],
  ["iso_code", 90],
  ["zone", 84],
  ["server", 84],
  ["area", 80],
  ["geo", 80],
  ["locale", 76],
]);

const SERVICE_TYPE_SYNONYMS = new Map([
  ["service_type", 100],
  ["delivery_type", 96],
  ["product_type", 94],
  ["fulfillment_type", 92],
  ["category_type", 88],
  ["type", 84],
  ["kind", 82],
  ["format", 76],
]);

const STOCK_SYNONYMS = new Map([
  ["stock", 100],
  ["quantity", 98],
  ["qty", 96],
  ["available_quantity", 98],
  ["stock_quantity", 98],
  ["stock_count", 96],
  ["available_stock", 96],
  ["in_stock_count", 94],
  ["inventory", 90],
  ["remaining", 86],
  ["count", 72],
]);

const AVAILABLE_SYNONYMS = new Map([
  ["available", 100],
  ["in_stock", 98],
  ["instock", 98],
  ["is_active", 94],
  ["is_available", 98],
  ["active", 90],
  ["enabled", 88],
  ["availability", 92],
  ["stock_status", 94],
  ["status", 86],
  ["published", 80],
  ["purchasable", 84],
]);

const TRUE_STATUSES = new Set([
  "true",
  "yes",
  "1",
  "in_stock",
  "instock",
  "in stock",
  "available",
  "active",
  "enabled",
  "online",
  "open",
  "ready",
  "live",
  "published",
]);

const FALSE_STATUSES = new Set([
  "false",
  "no",
  "0",
  "out_of_stock",
  "outofstock",
  "out of stock",
  "unavailable",
  "inactive",
  "disabled",
  "sold_out",
  "soldout",
  "sold out",
  "offline",
  "closed",
  "draft",
  "hidden",
]);

const CURRENCY_STRIP_RE =
  /(?:^|\s)(?:[$€£¥₹₽₺₩₫฿₱₪₴₦₵₿]|USD|EUR|GBP|EGP|SAR|AED|KWD|QAR|BHD|OMR|JOD|TRY|CAD|AUD|USDT|USDC|ج\.م|جم|ر\.س|د\.إ|د\.ك)(?=\s|$)|^[$€£¥₹₽₺₩₫฿₱₪₴₦₵₿]+|[$€£¥₹₽₺₩₫฿₱₪₴₦₵₿]+$/gi;

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeKeyName(key) {
  return String(key || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function fieldAt(value, path) {
  if (!path) return value;
  const parts = path.split(".");
  let current = value;
  for (const key of parts) {
    if (UNSAFE_KEYS.has(key)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(key)) return undefined;
      current = current[Number(key)];
    } else if (typeof current === "object" && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      return undefined;
    }
  }
  return current;
}

export function parsePriceValue(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : NaN;
  }
  if (typeof raw !== "string") return NaN;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) return NaN;
  if (
    trimmed.includes("://") ||
    trimmed.includes("@") ||
    /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(trimmed) ||
    /\d:\d{2}/.test(trimmed)
  ) {
    return NaN;
  }
  let cleaned = trimmed.replace(CURRENCY_STRIP_RE, " ").trim();
  cleaned = cleaned.replace(CURRENCY_STRIP_RE, " ").trim();
  if (!cleaned || cleaned.startsWith("-")) return NaN;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(cleaned)) {
    cleaned = cleaned.replace(/,/g, "");
  } else if (/^\d+,\d{1,2}$/.test(cleaned)) {
    cleaned = cleaned.replace(",", ".");
  }
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : NaN;
}

export function parseStockValue(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isSafeInteger(n) && n >= 0) return n;
    }
  }
  return undefined;
}

export function parseAvailableValue(raw) {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return undefined;
  }
  if (typeof raw === "string") {
    const norm = raw.trim().toLowerCase();
    if (TRUE_STATUSES.has(norm)) return true;
    if (FALSE_STATUSES.has(norm)) return false;
  }
  return undefined;
}

export function looksLikeUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return /^(?:https?:\/\/|\/\/)/i.test(trimmed);
}

export function looksLikeImageUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  const hasImageExt =
    /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)(?:[?#].*)?$/i.test(trimmed);
  if (looksLikeUrl(trimmed)) {
    if (hasImageExt) return true;
    if (
      /\/(?:image|images|img|logo|logos|icon|icons|thumb|thumbs|thumbnail|media|cover|banner|cdn|assets|uploads|static|pics|photos|avatar|poster)/i.test(
        trimmed,
      )
    ) {
      return true;
    }
    return false;
  }
  return hasImageExt && /^\/?[A-Za-z0-9._~/%-]+$/.test(trimmed);
}

export function extractRows(payload, itemsPath) {
  if (typeof itemsPath !== "string") return null;
  if (itemsPath.endsWith("{}")) {
    const basePath = itemsPath.slice(0, -2);
    const target = fieldAt(payload, basePath);
    if (!isPlainObject(target)) return null;
    const rows = [];
    for (const [k, v] of Object.entries(target)) {
      if (isPlainObject(v)) {
        rows.push({ $key: k, ...v });
      }
    }
    return { rows, flattened: false, objectMap: true };
  }
  if (itemsPath.includes("[].")) {
    const [rootPath, ...childPaths] = itemsPath.split("[].");
    const parents = fieldAt(payload, rootPath);
    if (!Array.isArray(parents) || childPaths.length > 3) return null;
    const rows = [];
    const paths = [rootPath, ...childPaths];
    function visit(list, depth, parent, game) {
      for (const row of list) {
        if (!isPlainObject(row)) {
          rows.push(null);
          continue;
        }
        if (depth === childPaths.length) {
          rows.push({ ...row, $parent: parent, $catalogGame: game });
        } else {
          const children = fieldAt(row, childPaths[depth]);
          const gameContext = paths[depth].split(".").at(-1) === "games" ? row : game;
          if (Array.isArray(children)) visit(children, depth + 1, row, gameContext);
          else rows.push(null);
        }
      }
    }
    visit(parents, 0);
    return { rows, flattened: true, objectMap: false };
  }
  const target = fieldAt(payload, itemsPath);
  if (!Array.isArray(target)) return null;
  return { rows: target, flattened: false, objectMap: false };
}

function collectLeafValues(
  obj,
  prefix,
  depth,
  maxDepth,
  out,
  skipChildArrays = false,
) {
  if (depth > maxDepth || obj === null || obj === undefined) return;
  if (Array.isArray(obj)) {
    if (skipChildArrays || obj.length === 0) return;
    const first = obj[0];
    const indexPath = prefix ? `${prefix}.0` : "0";
    if (first === null || first === undefined) return;
    if (typeof first !== "object") {
      out.push([indexPath, first]);
    } else if (isPlainObject(first) && depth < maxDepth) {
      collectLeafValues(first, indexPath, depth + 1, maxDepth, out, true);
    }
    return;
  }
  if (!isPlainObject(obj)) {
    if (prefix) out.push([prefix, obj]);
    return;
  }
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key) || key === "$catalogGame") continue;
    const val = obj[key];
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (key === "$parent") {
      if (isPlainObject(val) && depth === 0) {
        collectLeafValues(val, "$parent", 1, 3, out, true);
      }
      continue;
    }
    if (val === null || val === undefined) continue;
    if (typeof val !== "object") {
      out.push([nextPath, val]);
    } else if (Array.isArray(val)) {
      if (!skipChildArrays && val.length > 0) {
        collectLeafValues(val, nextPath, depth + 1, maxDepth, out, false);
      }
    } else if (isPlainObject(val) && depth < maxDepth) {
      collectLeafValues(val, nextPath, depth + 1, maxDepth, out, skipChildArrays);
    }
  }
}

function pathNames(path) {
  const parts = path.split(".").filter((p) => p !== "$parent" && !/^\d+$/.test(p));
  const rawLeaf = parts.at(-1) || "";
  const leaf = normalizeKeyName(rawLeaf);
  const full = parts.map(normalizeKeyName).filter(Boolean).join("_");
  const parentPart =
    parts.length >= 2 ? normalizeKeyName(parts[parts.length - 2]) : "";
  const isLocalized =
    parts.length >= 2 && /^(?:en|ar|en_us|ar_eg|default|text|value)$/.test(leaf);
  const effectiveLeaf = isLocalized ? parentPart : leaf;
  return { parts, rawLeaf, leaf, full, parentPart, isLocalized, effectiveLeaf };
}

function synonymScore(map, names) {
  let best = 0;
  for (const candidate of [names.leaf, names.effectiveLeaf, names.full]) {
    if (candidate && map.has(candidate)) {
      best = Math.max(best, map.get(candidate));
    }
  }
  if (best === 0 && names.parts.length >= 2) {
    const joined2 = `${names.parentPart}_${names.leaf}`;
    if (map.has(joined2)) best = Math.max(best, map.get(joined2));
  }
  // Partial token match for compound names like custom_game_title or item_price_usd
  if (best === 0) {
    const tokens = new Set(
      `${names.full}_${names.leaf}`.split("_").filter(Boolean),
    );
    for (const [syn, score] of map.entries()) {
      if (syn.length >= 4 && tokens.has(syn)) {
        best = Math.max(best, Math.round(score * 0.7));
      }
    }
  }
  return best;
}

function profileRows(rows) {
  const sample = rows.filter(isPlainObject).slice(0, 30);
  if (!sample.length) return { sampleCount: 0, profiles: [] };
  const byPath = new Map();

  for (const row of sample) {
    const leaves = [];
    collectLeafValues(row, "", 0, 4, leaves, false);
    const seenInRow = new Set();
    for (const [path, val] of leaves) {
      if (seenInRow.has(path)) continue;
      seenInRow.add(path);
      if (typeof val === "string" && val.trim() === "") continue;
      let p = byPath.get(path);
      if (!p) {
        const names = pathNames(path);
        p = {
          path,
          names,
          isParent: path.startsWith("$parent."),
          isMapKey: path === "$key",
          depth: path.split(".").length,
          present: 0,
          unique: new Set(),
          stringCount: 0,
          numberCount: 0,
          booleanCount: 0,
          intCount: 0,
          decimalCount: 0,
          priceValidCount: 0,
          priceCurrencyCount: 0,
          urlCount: 0,
          imageUrlCount: 0,
          stockValidCount: 0,
          availableValidCount: 0,
          totalLen: 0,
          minLen: Infinity,
          maxLen: 0,
          multiWordCount: 0,
          htmlCount: 0,
          pureNumericStringCount: 0,
          isoDateCount: 0,
          sampleValue: val,
        };
        byPath.set(path, p);
      }
      p.present++;
      const strVal = typeof val === "string" ? val.trim() : String(val);
      p.unique.add(strVal);

      if (typeof val === "boolean") {
        p.booleanCount++;
        p.availableValidCount++;
      } else if (typeof val === "number" && Number.isFinite(val)) {
        p.numberCount++;
        if (Number.isInteger(val)) p.intCount++;
        else p.decimalCount++;
        if (val >= 0) {
          p.priceValidCount++;
          p.stockValidCount++;
        }
        if (val === 0 || val === 1) p.availableValidCount++;
      } else if (typeof val === "string") {
        p.stringCount++;
        p.totalLen += strVal.length;
        if (strVal.length < p.minLen) p.minLen = strVal.length;
        if (strVal.length > p.maxLen) p.maxLen = strVal.length;
        if (/\s+/.test(strVal)) p.multiWordCount++;
        if (/<[a-z][\s\S]*>/i.test(strVal)) p.htmlCount++;
        if (/^\d+(?:\.\d+)?$/.test(strVal)) p.pureNumericStringCount++;
        if (/^\d{4}-\d{2}-\d{2}/.test(strVal)) p.isoDateCount++;
        if (looksLikeUrl(strVal)) p.urlCount++;
        if (looksLikeImageUrl(strVal)) p.imageUrlCount++;
        const parsedPrice = parsePriceValue(strVal);
        if (Number.isFinite(parsedPrice)) {
          p.priceValidCount++;
          if (CURRENCY_STRIP_RE.test(strVal)) p.priceCurrencyCount++;
          CURRENCY_STRIP_RE.lastIndex = 0;
          if (!Number.isInteger(parsedPrice)) p.decimalCount++;
        }
        if (parseStockValue(strVal) !== undefined) p.stockValidCount++;
        if (parseAvailableValue(strVal) !== undefined) p.availableValidCount++;
      }
    }
  }

  const profiles = [...byPath.values()].map((p) => ({
    ...p,
    coverage: p.present / sample.length,
    uniqueRatio: p.present ? p.unique.size / p.present : 0,
    avgLen: p.stringCount ? p.totalLen / p.stringCount : 0,
    priceRatio: p.present ? p.priceValidCount / p.present : 0,
    imageRatio: p.present ? p.imageUrlCount / p.present : 0,
    urlRatio: p.present ? p.urlCount / p.present : 0,
    multiWordRatio: p.stringCount ? p.multiWordCount / p.stringCount : 0,
    availableRatio: p.present ? p.availableValidCount / p.present : 0,
    stockRatio: p.present ? p.stockValidCount / p.present : 0,
  }));

  return { sampleCount: sample.length, profiles };
}

function scorePrice(p, flattened) {
  if (p.isMapKey || (flattened && p.isParent)) return -1;
  if (p.booleanCount > 0 || p.urlRatio > 0 || p.isoDateCount > 0) return -1;
  if (p.priceValidCount === 0 || p.priceRatio < 0.6) return -1;
  const leaf = p.names.leaf;
  const full = p.names.full;
  if (
    PRICE_DISQUALIFY.has(leaf) ||
    PRICE_DISQUALIFY.has(full) ||
    leaf.endsWith("_id") ||
    leaf === "id"
  ) {
    return -1;
  }
  const syn = synonymScore(PRICE_SYNONYMS, p.names);
  let score = syn;
  if (p.priceCurrencyCount > 0) score += 35;
  if (p.decimalCount > 0) score += 15;
  if (p.coverage >= 0.8) score += 15;
  else if (p.coverage >= 0.5) score += 5;
  if (p.isParent && flattened) score -= 40;
  // Content-only fallback for unfamiliar field names (e.g. "mabla8")
  if (syn === 0) {
    if (/(diamond|coin|point|quantity|amount_of|credit|balance|stock|count|quantity)/i.test(full)) return -1;
    if (p.priceCurrencyCount > 0) score += 25;
    else return -1;
  }
  score -= (p.depth - 1) * 2;
  return score;
}

function scoreImage(p, flattened) {
  if (p.isMapKey || p.booleanCount > 0 || p.numberCount > 0) return -1;
  if (p.stringCount === 0) return -1;
  const syn = synonymScore(IMAGE_SYNONYMS, p.names);
  if (syn === 0 && p.imageUrlCount === 0) return -1;
  if (syn > 0 && p.urlCount === 0 && p.imageUrlCount === 0) return -1;
  let score = syn;
  if (p.imageUrlCount > 0) score += 60;
  else if (p.urlCount > 0 && syn > 0) score += 30;
  score += Math.round(p.coverage * 15);
  if (p.isParent && flattened) score -= 5;
  score -= (p.depth - 1) * 2;
  return score;
}

function scoreId(p, flattened, used) {
  if (used.has(p.path)) return -1;
  if (p.booleanCount > 0 || p.urlRatio > 0 || p.isoDateCount > 0) return -1;
  if (p.decimalCount > 0 || p.priceCurrencyCount > 0) return -1;
  if (p.stringCount > 0 && p.avgLen > 80) return -1;
  if (p.coverage < 0.6 && synonymScore(ID_SYNONYMS, p.names) === 0) return -1;
  if (p.isMapKey) return 115;
  const syn = synonymScore(ID_SYNONYMS, p.names);
  let score = syn;
  if (p.uniqueRatio === 1) score += 30;
  else if (p.uniqueRatio >= 0.8) score += 10;
  else if (p.present > 1 && p.uniqueRatio < 0.5) score -= 45;
  if (p.coverage === 1) score += 12;
  if (p.isParent && flattened) score -= 35;
  // Unfamiliar identifier name fallback (e.g. "k_ref": "X001")
  if (syn === 0) {
    if (
      p.uniqueRatio === 1 &&
      p.coverage >= 0.9 &&
      p.multiWordRatio === 0 &&
      p.avgLen <= 32 &&
      p.availableRatio < 0.5 &&
      p.names.leaf !== "currency" &&
      p.names.leaf !== "currency_code" &&
      synonymScore(NAME_SYNONYMS, p.names) === 0 &&
      synonymScore(DESCRIPTION_SYNONYMS, p.names) === 0 &&
      synonymScore(PRICE_SYNONYMS, p.names) === 0 &&
      synonymScore(IMAGE_SYNONYMS, p.names) === 0 &&
      synonymScore(GAME_SYNONYMS, p.names) === 0 &&
      synonymScore(VARIANT_SYNONYMS, p.names) === 0 &&
      synonymScore(REGION_SYNONYMS, p.names) === 0 &&
      synonymScore(SERVICE_TYPE_SYNONYMS, p.names) === 0 &&
      synonymScore(STOCK_SYNONYMS, p.names) === 0 &&
      synonymScore(AVAILABLE_SYNONYMS, p.names) === 0
    ) {
      score += 22;
    } else {
      return -1;
    }
  }
  score -= (p.depth - 1) * 2;
  return score;
}

function scoreName(p, flattened, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.stringCount === 0 || p.booleanCount > 0) return -1;
  if (p.urlRatio > 0.2 || p.imageUrlCount > 0 || p.isoDateCount > 0) return -1;
  if (p.pureNumericStringCount === p.stringCount) return -1;
  if (p.priceCurrencyCount > 0) return -1;
  if (p.coverage < 0.5) return -1;
  const syn = synonymScore(NAME_SYNONYMS, p.names);
  let score = syn;
  if (p.avgLen >= 2 && p.avgLen <= 80) score += 20;
  else if (p.avgLen <= 140) score += 8;
  else score -= 35;
  if (p.coverage >= 0.9) score += 15;
  if (p.names.isLocalized && p.names.leaf === "en") score += 4;
  if (p.isParent && flattened) score -= 30;
  if (syn === 0) {
    // Content-based fallback for unfamiliar field names (e.g. "lbl_txt")
    if (
      p.avgLen >= 3 &&
      p.avgLen <= 75 &&
      p.htmlCount === 0 &&
      p.coverage >= 0.8 &&
      synonymScore(DESCRIPTION_SYNONYMS, p.names) === 0 &&
      synonymScore(AVAILABLE_SYNONYMS, p.names) === 0 &&
      synonymScore(REGION_SYNONYMS, p.names) === 0 &&
      p.availableRatio < 0.8
    ) {
      score += 24 + (p.multiWordRatio > 0 ? 10 : 0);
    } else {
      return -1;
    }
  }
  score -= (p.depth - 1) * 2;
  return score;
}

function scoreDescription(p, flattened, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.stringCount === 0 || p.booleanCount > 0) return -1;
  if (p.urlRatio > 0.3 || p.imageUrlCount > 0 || p.isoDateCount > 0) return -1;
  if (p.pureNumericStringCount === p.stringCount) return -1;
  if (p.priceCurrencyCount > 0) return -1;
  const syn = synonymScore(DESCRIPTION_SYNONYMS, p.names);
  let score = syn;
  if (p.avgLen >= 30) score += 25;
  else if (p.avgLen >= 12) score += 10;
  if (p.multiWordRatio >= 0.5) score += 12;
  if (p.htmlCount > 0) score += 10;
  if (p.names.isLocalized && p.names.leaf === "en") score += 4;
  if (p.isParent && flattened) score -= 5;
  if (syn === 0) {
    if (
      p.avgLen >= 28 &&
      p.multiWordRatio >= 0.5 &&
      p.availableRatio < 0.5 &&
      synonymScore(GAME_SYNONYMS, p.names) === 0
    ) {
      score += 22;
    } else {
      return -1;
    }
  }
  score -= (p.depth - 1) * 2;
  return score;
}

function scoreGame(p, flattened, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.stringCount === 0 || p.booleanCount > 0) return -1;
  if (p.urlRatio > 0.2 || p.imageUrlCount > 0 || p.isoDateCount > 0) return -1;
  if (p.pureNumericStringCount === p.stringCount) return -1;
  if (p.avgLen > 90) return -1;
  if (flattened && p.isParent && synonymScore(NAME_SYNONYMS, p.names) >= 80) {
    return 130;
  }
  const syn = synonymScore(GAME_SYNONYMS, p.names);
  if (syn === 0) return -1;
  return syn + Math.round(p.coverage * 10) - (p.depth - 1) * 2;
}

function scoreSimpleStringField(p, synonyms, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.booleanCount > 0 || p.urlRatio > 0.2 || p.imageUrlCount > 0) return -1;
  if (p.stringCount === 0 && p.numberCount === 0) return -1;
  const syn = synonymScore(synonyms, p.names);
  if (syn === 0) return -1;
  return syn + Math.round(p.coverage * 10) - (p.depth - 1) * 2;
}

function scoreStock(p, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.booleanCount > 0 || p.decimalCount > 0 || p.stockValidCount === 0)
    return -1;
  if (p.stockRatio < 0.5) return -1;
  const syn = synonymScore(STOCK_SYNONYMS, p.names);
  if (syn === 0) return -1;
  return syn + Math.round(p.coverage * 10) - (p.depth - 1) * 2;
}

function scoreAvailable(p, used) {
  if (used.has(p.path) || p.isMapKey) return -1;
  if (p.availableValidCount === 0 || p.availableRatio < 0.5) return -1;
  const syn = synonymScore(AVAILABLE_SYNONYMS, p.names);
  if (syn === 0) return -1;
  return syn + (p.booleanCount > 0 ? 15 : 5) - (p.depth - 1) * 2;
}

function pickBest(profiles, scorer) {
  let best = null;
  let bestScore = -1;
  for (const p of profiles) {
    const score = scorer(p);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best ? { path: best.path, score: bestScore, profile: best } : null;
}

function detectFieldsOnRows(rows, { flattened = false } = {}) {
  const { sampleCount, profiles } = profileRows(rows);
  if (!sampleCount) {
    return {
      mapping: {
        id: "id",
        name: "name",
        price: "price",
        description: "",
        image: "",
        stock: "",
        game: "",
        variant: "",
        region: "",
        serviceType: "",
        available: "",
      },
      score: 0,
      profiles: [],
    };
  }

  const used = new Set();
  const mapping = {
    id: "",
    name: "",
    price: "",
    description: "",
    image: "",
    stock: "",
    game: "",
    variant: "",
    region: "",
    serviceType: "",
    available: "",
  };

  let totalScore = 0;

  const pricePick = pickBest(profiles, (p) => scorePrice(p, flattened));
  if (pricePick) {
    mapping.price = pricePick.path;
    used.add(pricePick.path);
    totalScore += 50 + Math.min(20, Math.round(pricePick.score / 8));
  }

  const imagePick = pickBest(profiles, (p) => scoreImage(p, flattened));
  if (imagePick) {
    mapping.image = imagePick.path;
    used.add(imagePick.path);
    totalScore += 12;
  }

  const idPick = pickBest(profiles, (p) => scoreId(p, flattened, used));
  if (idPick) {
    mapping.id = idPick.path;
    used.add(idPick.path);
    totalScore += 25;
  }

  const namePick = pickBest(profiles, (p) => scoreName(p, flattened, used));
  if (namePick) {
    mapping.name = namePick.path;
    used.add(namePick.path);
    totalScore += 35;
  }

  // Fallback: if no explicit id field existed, allow unique name field as id
  if (!mapping.id && namePick && namePick.profile.uniqueRatio === 1) {
    mapping.id = namePick.path;
    totalScore += 10;
  }

  const descPick = pickBest(profiles, (p) =>
    scoreDescription(p, flattened, used),
  );
  if (descPick) {
    mapping.description = descPick.path;
    used.add(descPick.path);
    totalScore += 10;
  }

  const gamePick = pickBest(profiles, (p) => scoreGame(p, flattened, used));
  if (gamePick) {
    mapping.game = gamePick.path;
    used.add(gamePick.path);
    totalScore += 6;
  }

  const variantPick = pickBest(profiles, (p) =>
    scoreSimpleStringField(p, VARIANT_SYNONYMS, used),
  );
  if (variantPick) {
    mapping.variant = variantPick.path;
    used.add(variantPick.path);
    totalScore += 4;
  }

  const regionPick = pickBest(profiles, (p) =>
    scoreSimpleStringField(p, REGION_SYNONYMS, used),
  );
  if (regionPick) {
    mapping.region = regionPick.path;
    used.add(regionPick.path);
    totalScore += 4;
  }

  const servicePick = pickBest(profiles, (p) =>
    scoreSimpleStringField(p, SERVICE_TYPE_SYNONYMS, used),
  );
  if (servicePick) {
    mapping.serviceType = servicePick.path;
    used.add(servicePick.path);
    totalScore += 4;
  }

  const stockPick = pickBest(profiles, (p) => scoreStock(p, used));
  if (stockPick) {
    mapping.stock = stockPick.path;
    used.add(stockPick.path);
    totalScore += 4;
  }

  const availablePick = pickBest(profiles, (p) => scoreAvailable(p, used));
  if (availablePick) {
    mapping.available = availablePick.path;
    used.add(availablePick.path);
    totalScore += 4;
  }

  return { mapping, score: totalScore, profiles };
}

function containerKeyScore(path) {
  if (path === "") return 12;
  const clean = path.replace(/\[\]\./g, ".").replace(/\{\}$/, "");
  const parts = clean.split(".").map(normalizeKeyName).filter(Boolean);
  const last = parts.at(-1) || "";
  let bonus = 0;
  if (KNOWN_CONTAINERS.has(last)) bonus += 15;
  if (WEAK_CONTAINERS.has(last)) bonus -= 40;
  bonus -= (parts.length - 1) * 2;
  return bonus;
}

function discoverContainers(payload) {
  const candidates = [];
  const seenPaths = new Set();

  function addCandidate(path, rows, { flattened = false, objectMap = false } = {}) {
    if (seenPaths.has(path)) return;
    seenPaths.add(path);
    const objectRows = rows.filter(isPlainObject);
    if (rows.length > 0 && objectRows.length === 0) return;
    const isEmpty = rows.length === 0;
    const keyBonus = containerKeyScore(path);
    if (isEmpty && path !== "" && !KNOWN_CONTAINERS.has(normalizeKeyName(path.split(".").at(-1)))) {
      return;
    }
    const eligibleRows = objectRows.filter(row => !hasChildProducts(row));
    const parts = path.split(".");
    const listName = parts.pop();
    const isParentList = !flattened && ["games", "categories"].includes(listName) &&
      isPlainObject(fieldAt(payload, parts.join("."))) &&
      ["products", "packages", "offers"].some(name => {
        const list = fieldAt(payload, [...parts, name].join("."));
        const key = listName === "games" ? "game_id" : "category_id";
        return Array.isArray(list) && list.some(row => isPlainObject(row) && row[key] != null);
      });
    if (!isEmpty && (!eligibleRows.length || isParentList)) return;
    const detected = detectFieldsOnRows(eligibleRows, { flattened });
    const hasCore =
      Boolean(detected.mapping.price) &&
      Boolean(detected.mapping.name) &&
      Boolean(detected.mapping.id);
    let score = detected.score + keyBonus;
    if (!isEmpty) score += 10;
    if (hasCore) score += 40;
    if (objectMap) score -= 5;
    candidates.push({
      path,
      isEmpty,
      flattened,
      objectMap,
      hasCore,
      score,
      rowCount: objectRows.length,
      mapping: { items: path, ...detected.mapping },
      profiles: detected.profiles,
    });
  }

  function scanNested(rows, parentPath, depth) {
    if (depth === 3) return;
    const samples = rows.filter(isPlainObject);
    const indexes = new Set(Array.from({ length: Math.min(samples.length, 12) }, (_, index) =>
      Math.floor(index * (samples.length - 1) / Math.max(1, Math.min(samples.length, 12) - 1))));
    const keys = new Set();
    for (const index of indexes) {
      for (const [key, child] of Object.entries(samples[index])) {
        if (!UNSAFE_KEYS.has(key) && /^[^.[\]{}]+$/.test(key) && Array.isArray(child) && child.some(isPlainObject))
          keys.add(key);
      }
    }
    for (const key of [...keys].slice(0, 12)) {
      const path = `${parentPath}[].${key}`;
      const extracted = extractRows(payload, path);
      if (!extracted?.rows.length) continue;
      addCandidate(path, extracted.rows, { flattened: true });
      scanNested(extracted.rows, path, depth + 1);
    }
  }

  function scan(node, path, depth) {
    if (depth > 5 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      addCandidate(path, node);
      scanNested(node, path, 0);
      return;
    }
    if (!isPlainObject(node)) return;

    const entries = Object.entries(node).filter(([k]) => !UNSAFE_KEYS.has(k));
    // Check if this plain object itself is a keyed map of product objects
    if (entries.length >= 1) {
      const objValues = entries.filter(([, v]) => isPlainObject(v));
      const allValuesAreObjects = objValues.length === entries.length;
      if (allValuesAreObjects && objValues.every(([, v]) => !Object.values(v).some(Array.isArray))) {
        const sampleKeys = objValues
          .slice(0, 5)
          .map(([, v]) => Object.keys(v).sort().join(","));
        const mostlyHomogeneous =
          new Set(sampleKeys).size <= Math.ceil(sampleKeys.length / 2) ||
          objValues.every(([, v]) => Object.keys(v).length >= 2);
        if (mostlyHomogeneous) {
          const mapPath = `${path}{}`;
          const extracted = extractRows(payload, mapPath);
          if (extracted && extracted.rows.length > 0) {
            addCandidate(mapPath, extracted.rows, { objectMap: true });
          }
        }
      }
    }

    for (const [key, value] of entries) {
      const nextPath = path ? `${path}.${key}` : key;
      if (Array.isArray(value) || isPlainObject(value)) {
        scan(value, nextPath, depth + 1);
      }
    }
  }

  scan(payload, "", 0);
  return candidates;
}

export function detectMapping(payload) {
  const candidates = discoverContainers(payload);
  if (!candidates.length) {
    throw new Error(
      "لم أستطع تحديد قائمة منتجات واحدة. حدد مسار القائمة يدويًا، أو استخدم موائمًا خاصًا إذا كان الرد بصيغة غير قياسية.",
    );
  }

  const nonEmpty = candidates.filter((c) => !c.isEmpty);
  if (!nonEmpty.length) {
    if (candidates.length === 1) {
      return {
        items: candidates[0].path,
        id: "id",
        name: "name",
        price: "price",
      };
    }
    throw new Error(
      "لم أستطع تحديد قائمة منتجات واحدة. حدد مسار القائمة يدويًا، أو استخدم موائمًا خاصًا إذا كان الرد بصيغة غير قياسية.",
    );
  }

  nonEmpty.sort((a, b) => b.score - a.score);
  const top = nonEmpty[0];
  const second = nonEmpty[1];

  // Check genuine ambiguity: two unrelated strong catalog arrays with virtually equal scores
  if (second) {
    const related =
      top.path.startsWith(`${second.path}[].`) ||
      second.path.startsWith(`${top.path}[].`) ||
      top.path === `${second.path}{}` ||
      second.path === `${top.path}{}`;
    if (!related && top.hasCore && second.hasCore && top.score - second.score < 10) {
      throw new Error(
        "لم أستطع تحديد قائمة منتجات واحدة. حدد مسار القائمة يدويًا، أو استخدم موائمًا خاصًا إذا كان الرد بصيغة غير قياسية.",
      );
    }
  }

  if (!top.mapping.id || !top.mapping.name || !top.mapping.price) {
    throw new Error(
      "لم أستطع تحديد رقم المنتج واسمه وسعره. راجع ربط الحقول أو اختر endpoint يحتوي على الأسعار، وإلا فالمصدر يحتاج موائمًا خاصًا.",
    );
  }

  return top.mapping;
}

function detectCurrencyMeta(row, price, fallback) {
  const codes = new Set();
  let path = "";
  for (const [candidatePath, value] of [
    ["currency", row.currency],
    ["currency_code", row.currency_code],
    ["pricing.currency", row.pricing?.currency],
  ]) {
    if (typeof value === "string" && /^[A-Za-z]{3}$/.test(value.trim())) {
      codes.add(value.trim().toUpperCase());
      if (!path) path = candidatePath;
    }
  }
  if (typeof price === "string") {
    for (const code of price.match(/\b(?:USD|EGP|EUR|GBP|SAR|AED|TRY|INR|CAD|AUD)\b/gi) || []) codes.add(code.toUpperCase());
    if (price.includes("€")) codes.add("EUR");
    if (price.includes("£")) codes.add("GBP");
    if (price.includes("ج.م")) codes.add("EGP");
    if (codes.size && !path) path = "$price";
  }
  if (codes.size > 1) throw new Error("عملة السعر تتعارض مع عملة المنتج. راجع بيانات المصدر.");
  if (codes.size === 1) {
    return { currency: [...codes][0], source: "detected", path };
  }
  return { currency: fallback, source: "fallback", path: "" };
}

// Category totals and starting prices are not purchase costs.
function hasChildProducts(row) {
  const countKeys = ["variants_count", "variant_count", "packages_count", "package_count", "products_count", "children_count", "offers_count", "denom_count", "denominations_count", "items_count"];
  const flagKeys = ["has_variants", "has_packages", "has_children", "has_products"];
  const listKeys = ["variants", "packages", "products", "children", "offers", "denominations", "games", "sections", "categories"];
  return countKeys.some(k => Number(row[k]) > 0) ||
    flagKeys.some(k => row[k] === true || row[k] === 1 || row[k] === "true") ||
    listKeys.some(k => Array.isArray(row[k]) && row[k].length > 0) ||
    hasDetailReference(row);
}

export function normalizeProductsDetailed(payload, source) {
  const extracted = extractRows(payload, source.mapping.items);
  if (!extracted) {
    throw new Error("مسار قائمة المنتجات لا يشير إلى مصفوفة JSON.");
  }
  const { flattened } = extracted;
  const rows = joinCatalogRelations(payload, extracted.rows, source.relations, { extractRows, fieldAt });
  if (!rows.length) {
    return {
      products: [],
      skippedCount: 0,
      totalRows: 0,
      layers: buildFourLayerModel([], {}, source?.id),
      provenance: {},
      classifications: { game: 0, section: 0, package: 0, standalone_offer: 0, ambiguous: 0 },
    };
  }

  let gameById = null;
  if (source.autoDetect && !flattened && !source.mapping.items.endsWith("{}")) {
    const parts = source.mapping.items.split(".");
    parts.pop();
    const container = fieldAt(payload, parts.join("."));
    const games = isPlainObject(container) && Array.isArray(container.games) ? container.games : null;
    if (games && rows.some(row => isPlainObject(row) && row.game_id != null)) {
      gameById = new Map();
      for (const game of games) {
        if (!isPlainObject(game)) continue;
        const id = game.id ?? game.game_id;
        if (id == null) continue;
        const key = String(id);
        if (gameById.has(key)) throw new Error("معرّف اللعبة مكرر في قائمة المورد.");
        gameById.set(key, game);
      }
    }
  }
  const products = [];
  const provenance = {};
  const classifications = { game: 0, section: 0, package: 0, standalone_offer: 0, ambiguous: 0 };
  const rowMappings = new Map();
  let skippedCount = 0;
  const excludedReasons = {};
  const examples = [];
  function skip(reason, row, role = "ambiguous") {
    classifications[role] = (classifications[role] || 0) + 1;
    skippedCount++;
    excludedReasons[reason] = (excludedReasons[reason] || 0) + 1;
    if (examples.length >= 5 || !isPlainObject(row)) return;
    const name = fieldAt(row, source.mapping.name);
    const game = fieldAt(row, source.mapping.game) || row.$catalogGame?.name || row.$parent?.name;
    const image = fieldAt(row, source.mapping.image) || gameMedia(row.$catalogGame || row.$parent).gameImage;
    const price = parsePriceValue(fieldAt(row, source.mapping.price));
    examples.push({
      reason, name: typeof name === "string" ? name.slice(0, 140) : undefined,
      game: typeof game === "string" ? game.slice(0, 140) : undefined,
      image: typeof image === "string" ? image : undefined,
      price: Number.isFinite(price) ? price : undefined,
      currency: source.currency,
    });
  }

  for (const row of rows) {
    if (!isPlainObject(row)) {
      skip("invalid_row", row, "ambiguous");
      continue;
    }
    const isParentRecord = hasChildProducts(row);
    if (isParentRecord) {
      const parentClass = classifyCatalogRecord(row, {
        hasChildren: true,
        hasDetailLink: hasDetailReference(row),
        isSectionHint: Array.isArray(row.games),
      });
      skip(parentClass.reason || "parent_summary", row, parentClass.role);
      continue;
    }
    const mapping = { ...source.mapping };
    const priceLeaf = normalizeKeyName(mapping.price?.split(".").at(-1) || "");
    if (PRICE_DISQUALIFY.has(priceLeaf) || mapping.price?.startsWith("$parent.") || mapping.id?.startsWith("$parent.")) {
      skip("invalid_cost", row, "ambiguous");
      continue;
    }
    const autoDetectedKeys = new Set();
    if (source.autoDetect) {
      // Resolve missing or renamed fields only when automatic detection is enabled.
      const leaves = [];
      collectLeafValues(row, "", 0, 5, leaves);
      const signature = leaves.map(([path]) => path).sort().join("\0");
      let local = rowMappings.get(signature);
      if (!local) {
        local = detectFieldsOnRows([row], { flattened }).mapping;
        if (rowMappings.size < 100) rowMappings.set(signature, local);
      }
      for (const key of ["id", "name", "image", "description", "game", "variant", "region", "stock", "available"]) {
        const current = fieldAt(row, mapping[key]);
        if (!mapping[key] || current === undefined || current === null || current === "") {
          if (local[key]) {
            mapping[key] = local[key];
            autoDetectedKeys.add(key);
          }
        }
      }
    }
    let id = fieldAt(row, mapping.id);
    const rawName = fieldAt(row, mapping.name);
    const rawPrice = fieldAt(row, mapping.price);
    const price = parsePriceValue(rawPrice);
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const validCost = isValidPurchaseCost(price, row, source);

    if (
      !["string", "number"].includes(typeof id) ||
      String(id).trim() === "" ||
      !name ||
      !validCost
    ) {
      skip(!name ? "missing_name" : !validCost ? "invalid_cost" : "missing_id", row, "ambiguous");
      continue;
    }

    let externalId = String(id).trim();
    let parentExternalId;
    if (flattened && row.$parent) {
      const parent = row.$catalogGame || row.$parent;
      const parentId = parent.id ?? parent.game_id ?? parent.slug ?? parent.code;
      if (parentId == null || !String(parentId).trim())
        throw new Error("باقة متداخلة بدون معرّف لعبة ثابت. راجع ربط المصدر.");
      parentExternalId = String(parentId).trim();
      externalId = `${encodeURIComponent(parentExternalId)}:${encodeURIComponent(externalId)}`;
    }

    const currencyMeta = detectCurrencyMeta(row, rawPrice, source.currency);
    const product = {
      externalId,
      name,
      price,
      currency: currencyMeta.currency,
      ...(price === 0 && isFreeOfferConfirmed(row, source) && { isFree: true }),
      ...(parentExternalId && { parentExternalId }),
      ...(flattened && externalId !== String(id).trim() && { legacyExternalId: String(id).trim() }),
    };

    for (const key of [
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
      let value = mapping[key] ? fieldAt(row, mapping[key]) : undefined;
      if (mapping[key]?.startsWith("$parent.")) {
        if (["stock", "available"].includes(key)) continue;
        if (key === "image") value = gameMedia(row).gameImage;
        if (key === "description") value = gameMedia(row).gameDescription;
      }
      if (key === "image" && ["game_image", "game_logo"].includes(normalizeKeyName(mapping[key]?.split(".").at(-1) || ""))) {
        value = row.image ?? row.image_url ?? row.imageUrl;
      }
      if (value === undefined || value === null) continue;
      if (key === "description" && typeof value === "string" && value.trim()) {
        product.description = value.trim();
      } else if (key === "image" && typeof value === "string" && value.trim()) {
        product.image = value.trim();
      } else if (
        ["game", "variant", "region", "serviceType", "platform", "deliveryType", "duration", "plan"].includes(key) &&
        ["string", "number"].includes(typeof value) &&
        String(value).trim()
      ) {
        product[key] = String(value).trim();
      } else if (key === "available") {
        const parsed = parseAvailableValue(value);
        if (parsed !== undefined) product.available = parsed;
      } else if (key === "stock") {
        const parsed = parseStockValue(value);
        if (parsed !== undefined) product.stock = parsed;
      }
    }

    if (flattened) Object.assign(product, gameMedia(row.$catalogGame || row.$parent));
    if (flattened && row.$catalogGame && typeof row.$catalogGame.name === "string" &&
        (!product.game || mapping.game?.startsWith("$parent."))) {
      product.game = row.$catalogGame.name.trim();
    } else if (flattened && !product.game && typeof row.$parent?.name === "string") {
      product.game = row.$parent.name.trim();
    }
    if (gameById && row.game_id != null) {
      const parent = gameById.get(String(row.game_id));
      if (!parent || typeof parent.name !== "string" || !parent.name.trim())
        throw new Error("تعذر ربط الباقة باللعبة في قائمة المورد.");
      Object.assign(product, gameMedia(parent));
      product.game = parent.name.trim();
      product.parentExternalId = String(parent.id ?? parent.game_id);
      if (parent.category_id != null) product.categoryExternalId = String(parent.category_id);
    }
    let regexInferredGame = false;
    let regexInferredVariant = false;
    if (source.autoDetect && !product.game) {
      const match = /^(.*?)\s+(?:[—–-]\s*)?(\d[\d,.]*\s+(?:UC|VP|CP|diamonds?|robux|months?|days?))$/i.exec(name);
      if (match && match[1].trim()) {
        product.game = match[1].replace(/\s+[—–-]$/, "").trim();
        regexInferredGame = true;
        if (!product.variant) {
          product.variant = match[2];
          regexInferredVariant = true;
        }
      }
    }
    if (!product.parentExternalId &&
        ["string", "number"].includes(typeof row.game_id) && String(row.game_id).trim()) {
      product.parentExternalId = String(row.game_id).trim();
    }
    if (["string", "number"].includes(typeof row.category_id))
      product.categoryExternalId ??= String(row.category_id);
    if (typeof row.category === "string" && row.category.trim())
      product.categoryName ??= row.category.trim();
    if (isPlainObject(row.category)) {
      if (!product.categoryName && typeof row.category.name === "string")
        product.categoryName = row.category.name.trim();
      if (row.category.id != null) product.categoryExternalId ??= String(row.category.id);
      product.sectionImage = gameMedia(row.category).gameImage;
    }
    if (row.$relationGame) {
      product.game = row.$relationGame.name;
      product.parentExternalId = row.$relationGame.id;
      Object.assign(product, gameMedia(row.$relationGame));
    }
    if (row.$relationSection) {
      product.categoryName = row.$relationSection.name;
      product.categoryExternalId = row.$relationSection.id;
      product.sectionImage = gameMedia(row.$relationSection).gameImage ?? product.sectionImage;
    }
    if (source.autoDetect) {
      for (const [key, aliases] of Object.entries({
        platform: ["platform", "platform_name"],
        deliveryType: ["deliveryType", "delivery_type", "delivery_method"],
        duration: ["duration", "subscription_duration"],
        plan: ["plan", "subscription_plan"],
      })) {
        for (const alias of aliases) {
          if (["string", "number"].includes(typeof row[alias]) && String(row[alias]).trim()) {
            product[key] = String(row[alias]).trim();
            break;
          }
        }
      }
    }
    if (product.game && !product.gameImage) {
      const image = row.game_image ?? row.gameImage ?? row.game_logo ??
        (row.image_role === "game_cover" ? product.image : undefined);
      if (row.image_role === "game_cover" && image === product.image) delete product.image;
      if (typeof image === "string" && image.trim()) product.gameImage = image.trim();
    }
    const recordClass = classifyCatalogRecord(row, {
      hasParentContext: Boolean(parentExternalId || row.$relationGame || gameById),
      hasGameField: Boolean(product.game),
    });
    classifications[recordClass.role] = (classifications[recordClass.role] || 0) + 1;
    provenance[externalId] = buildFieldProvenance(mapping, {
      source,
      autoDetectedKeys,
      hasRelationGame: Boolean(row.$relationGame),
      hasRelationSection: Boolean(row.$relationSection),
      flattened,
      regexInferredGame,
      regexInferredVariant,
      currencySource: currencyMeta.source,
      currencyPath: currencyMeta.path,
    });
    products.push(product);
  }

  if (rows.length > 0 && products.length === 0) {
    const error = new Error("أحد المنتجات يحتوي على رقم أو اسم أو سعر غير صالح. راجع ربط الحقول.");
    error.review = { examples, excludedReasons, skippedCount, totalRows: rows.length, classifications };
    throw error;
  }

  const layers = buildFourLayerModel(products, provenance, source?.id);
  return {
    products,
    skippedCount,
    totalRows: rows.length,
    layers,
    provenance,
    classifications,
    ...(skippedCount && { excludedReasons, review: { examples, classifications } }),
  };
}

export function normalizeProducts(payload, source) {
  return normalizeProductsDetailed(payload, source).products;
}

export function inspectPayload(payload, itemsPath = "", secretToRedact = "") {
  const containers = discoverContainers(payload)
    .sort((a, b) => b.score - a.score)
    .slice(0, 15)
    .map((c) => ({
      path: c.path,
      rowCount: c.rowCount,
      hasCore: c.hasCore,
    }));

  const extracted = extractRows(payload, itemsPath);
  const rows = extracted?.rows || [];
  const { profiles } = profileRows(rows);
  const availableFields = profiles.slice(0, 60).map((p) => {
    let sample =
      p.sampleValue === undefined || p.sampleValue === null
        ? ""
        : String(p.sampleValue).replace(/\s+/g, " ").trim();
    if (secretToRedact && sample.includes(secretToRedact)) {
      sample = "[redacted]";
    }
    if (sample.length > 80) sample = `${sample.slice(0, 77)}...`;
    return { path: p.path, sample };
  });

  return { availableContainers: containers, availableFields };
}
