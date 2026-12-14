const DETAIL_FIELD_KEYS = ["products_url", "details_url", "detailsUrl"];
const FREE_FLAGS = ["is_free", "isFree", "free", "free_offer"];

/**
 * Checks whether a supplier explicitly confirms a zero-priced item as a free offer.
 */
export function isFreeOfferConfirmed(row, source) {
  if (source?.allowFreeOffers !== true || !row || typeof row !== "object") return false;
  return FREE_FLAGS.some((key) => row[key] === true);
}

/**
 * Validates that a parsed purchase cost is strictly positive, or a confirmed free offer.
 */
export function isValidPurchaseCost(price, row, source) {
  if (!Number.isFinite(price) || price < 0) return false;
  if (price === 0) return isFreeOfferConfirmed(row, source);
  return true;
}

/**
 * Detects whether a catalog record carries nested detail endpoint links instead of direct pricing.
 */
export function hasDetailReference(row) {
  if (!row || typeof row !== "object") return false;
  if (DETAIL_FIELD_KEYS.some((key) => typeof row[key] === "string" && row[key].trim() !== "")) {
    return true;
  }
  const links = row.links;
  if (links && typeof links === "object") {
    return ["products", "details"].some((key) => {
      const value = links[key];
      const href = value && typeof value === "object" ? value.href : value;
      return typeof href === "string" && href.trim() !== "";
    });
  }
  return false;
}

/**
 * Classifies an incoming supplier JSON row before offer normalization.
 */
export function classifyCatalogRecord(
  row,
  {
    hasChildren = false,
    hasDetailLink = false,
    isSectionHint = false,
    hasParentContext = false,
    hasGameField = false,
  } = {},
) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { role: "ambiguous", reason: "invalid_row" };
  }
  if (hasChildren || hasDetailLink) {
    return {
      role: isSectionHint ? "section" : "game",
      reason: "parent_summary",
    };
  }
  if (hasParentContext || hasGameField || row.$relationGame || row.game_id != null) {
    return { role: "package" };
  }
  return { role: "standalone_offer" };
}

/**
 * Records source path and origin ("manual" | "imported" | "inferred") without storing secrets or raw payloads.
 */
export function buildFieldProvenance(
  mapping,
  {
    source,
    autoDetectedKeys = new Set(),
    hasRelationGame = false,
    hasRelationSection = false,
    flattened = false,
    regexInferredGame = false,
    regexInferredVariant = false,
    currencySource = "fallback",
    currencyPath = "",
  } = {},
) {
  const defaultOrigin = source?.autoDetect === false ? "manual" : "imported";
  const entry = (key, explicitPath) => {
    const path = explicitPath ?? mapping?.[key];
    if (!path) return undefined;
    if (autoDetectedKeys.has(key)) return { origin: "inferred", path };
    return { origin: defaultOrigin, path };
  };

  const provenance = {
    id: entry("id"),
    name: entry("name"),
    price: entry("price"),
    currency:
      currencySource === "detected"
        ? { origin: "imported", ...(currencyPath && { path: currencyPath }) }
        : { origin: source?.autoDetect === false ? "manual" : "inferred", path: "source.currency" },
  };

  for (const key of [
    "description",
    "image",
    "stock",
    "available",
    "region",
    "serviceType",
    "platform",
    "deliveryType",
    "duration",
    "plan",
  ]) {
    const item = entry(key);
    if (item) provenance[key] = item;
  }

  if (hasRelationGame) {
    provenance.game = { origin: "imported", path: "$relationGame.name" };
    provenance.gameImage = { origin: "imported", path: "$relationGame.image" };
  } else if (regexInferredGame) {
    provenance.game = { origin: "inferred", path: "$title" };
  } else if (flattened && mapping?.game?.startsWith("$parent.")) {
    provenance.game = { origin: "imported", path: mapping.game };
  } else if (entry("game")) {
    provenance.game = entry("game");
  }

  if (regexInferredVariant) {
    provenance.variant = { origin: "inferred", path: "$title" };
  } else if (entry("variant")) {
    provenance.variant = entry("variant");
  }

  if (hasRelationSection) {
    provenance.section = { origin: "imported", path: "$relationSection.name" };
  }

  return Object.fromEntries(Object.entries(provenance).filter(([, value]) => value !== undefined));
}

/**
 * Separates normalized records into four independent catalog layers:
 * 1) games, 2) sections, 3) packages, 4) supplier offers.
 */
export function buildFourLayerModel(products, provenanceById = {}, sourceId = "") {
  const games = new Map();
  const sections = new Map();
  const packages = new Map();
  const offers = [];

  for (const product of products) {
    const prov = provenanceById[product.externalId] || {};
    const gameKey = String(product.parentExternalId || product.game || product.name).trim();
    if (!games.has(gameKey)) {
      games.set(gameKey, {
        key: gameKey,
        id: product.parentExternalId || undefined,
        name: product.game || product.name,
        aliases: [],
        ...(product.gameImage && { image: product.gameImage }),
        ...(product.gameDescription && { description: product.gameDescription }),
        provenance: prov.game || prov.name || { origin: "imported" },
      });
    }

    const sectionName = product.categoryName || product.serviceType || "default";
    const sectionKey = `${gameKey}::${product.categoryExternalId || sectionName}`;
    if (!sections.has(sectionKey)) {
      sections.set(sectionKey, {
        key: sectionKey,
        id: product.categoryExternalId || undefined,
        gameKey,
        name: sectionName,
        ...(product.serviceType && { serviceType: product.serviceType }),
        provenance: prov.section || prov.serviceType || { origin: "inferred" },
      });
    }

    const packageKey = product.externalId;
    if (!packages.has(packageKey)) {
      packages.set(packageKey, {
        key: packageKey,
        gameKey,
        sectionKey,
        name: product.name,
        ...(product.variant && { variant: product.variant }),
        ...(product.region && { region: product.region }),
        ...(product.platform && { platform: product.platform }),
        ...(product.deliveryType && { deliveryType: product.deliveryType }),
        ...(product.duration && { duration: product.duration }),
        ...(product.plan && { plan: product.plan }),
        ...(product.image && { image: product.image }),
        ...(product.description && { description: product.description }),
        provenance: {
          name: prov.name,
          ...(prov.variant && { variant: prov.variant }),
          ...(prov.region && { region: prov.region }),
        },
      });
    }

    offers.push({
      ...(sourceId && { sourceId }),
      supplierOfferId: product.externalId,
      packageKey,
      cost: product.price,
      currency: product.currency,
      ...(product.stock !== undefined && { stock: product.stock }),
      ...(product.available !== undefined && { available: product.available }),
      ...(product.isFree && { isFree: true }),
      ...(product.fetchedAt && { fetchedAt: product.fetchedAt }),
      provenance: {
        cost: prov.price,
        currency: prov.currency,
      },
    });
  }

  return {
    games: [...games.values()],
    sections: [...sections.values()],
    packages: [...packages.values()],
    offers,
  };
}
