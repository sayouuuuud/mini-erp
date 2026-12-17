import { supplierImageUrl } from "./catalog-media.mjs";
import { createHash, randomUUID } from "node:crypto";
import { calculatePrice } from "./generated/pricing.mjs";

const SUPPLIER_UNAVAILABLE_REASON = "لا يوجد عرض حديث ومتاح";
const DEFAULT_GAME_ID = "supplier_unified_catalog";
const DEFAULT_GAME_NAME = "منتجات المنصات";
const DEFAULT_SECTION_ID = "supplier_default_section";
const DEFAULT_SECTION_NAME = "منتجات الموردين";
const SERVICE_LABELS = {
  topups: "شحن الألعاب",
  giftcards: "بطاقات الهدايا",
  giftcard: "بطاقات الهدايا",
  gamekeys: "مفاتيح الألعاب",
  manual: "خدمات",
  "steam-gift": "هدايا Steam",
};

function resolveGroupPlacement(group) {
  if (!group.placement?.gameId) return null;
  if (group.placement.gameId === "__auto_by_game__") {
    const gameLabel = String(
      group.game || group.name?.split(" — ")[0] || DEFAULT_GAME_NAME,
    ).trim();
    const sectionLabel =
      group.categoryName?.trim() || SERVICE_LABELS[group.serviceType || ""] || "باقات الموردين";
    const gameHash = createHash("sha256")
      .update(gameLabel.toLocaleLowerCase("en"))
      .digest("hex")
      .slice(0, 12);
    const secHash = createHash("sha256")
      .update(`${gameLabel.toLocaleLowerCase("en")}:${sectionLabel}`)
      .digest("hex")
      .slice(0, 12);
    return {
      gameId: `supplier_game_${gameHash}`,
      gameName: gameLabel,
      sectionId: `supplier_sec_${secHash}`,
      sectionName: sectionLabel,
    };
  }
  return group.placement;
}

function gameLabel(name) {
  return String(name || "").normalize("NFKC").trim().toLocaleLowerCase("en").replace(/\s+/g, " ");
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] !== undefined) out[k] = canonicalValue(value[k]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

function applyGameMedia(game, offers) {
  const candidates = [...offers.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  const current = game.supplierImage;
  const managed = !game.image || current?.url === game.image || (!current && game.supplierImagePinned === false);
  const available = candidates.filter(candidate => candidate.image);
  const cover = current
    ? available.find(candidate => candidate.sourceId === current.sourceId)
    : available[0];
  if (!game.image && game.supplierImagePinned === undefined && cover) {
    if (
      game.supplierImageSuggestion?.sourceId !== cover.sourceId ||
      game.supplierImageSuggestion?.url !== cover.image
    ) {
      game.supplierImageSuggestion = { sourceId: cover.sourceId, url: cover.image };
    }
  } else if (!game.supplierImagePinned && managed && cover) {
    if (game.image !== cover.image) game.image = cover.image;
    if (
      game.supplierImage?.sourceId !== cover.sourceId ||
      game.supplierImage?.url !== cover.image
    ) {
      game.supplierImage = { sourceId: cover.sourceId, url: cover.image };
    }
    if ("supplierImageSuggestion" in game) delete game.supplierImageSuggestion;
  } else if (game.image || game.supplierImagePinned) {
    if ("supplierImageSuggestion" in game) delete game.supplierImageSuggestion;
  }
  if (!game.description) {
    const description = candidates.find(candidate => candidate.description)?.description;
    if (description) game.description = description;
  }
}

export function collectTreeMediaHashes(tree) {
  const hashes = new Set();
  const extract = value => {
    const match = /^\/supplier-media\/([a-f0-9]{64})\.webp$/.exec(value || "");
    if (match) hashes.add(match[1]);
  };
  for (const game of Array.isArray(tree) ? tree : []) {
    extract(game?.image);
    extract(game?.supplierImage?.url);
    extract(game?.supplierImageSuggestion?.url);
    for (const section of game?.sections || []) extract(section.image);
    for (const product of game?.products || []) {
      extract(product?.image);
    }
  }
  return hashes;
}

export const ERP_KEYS = [
  "games_tree",
  "nzm_jkr_games_tree",
  "exchange_rate",
  "nzm_jkr_exchange_rate",
  "central_pricing_config_v3",
  "nzm_jkr_central_pricing_config_v3",
];
export function buildErpCatalog(
  tree,
  groups,
  config,
  expenses = [],
  now = new Date().toISOString(),
) {
  const result = structuredClone(tree);
  const ensureGameAndSection = (placement) => {
    const requestedGameId = placement?.gameId || DEFAULT_GAME_ID;
    const requestedGameName = placement?.gameName?.trim() || DEFAULT_GAME_NAME;
    const requestedSectionId = placement?.sectionId || DEFAULT_SECTION_ID;
    const requestedSectionName =
      placement?.sectionName?.trim() || DEFAULT_SECTION_NAME;

    let game = result.find((item) => item.id === requestedGameId);
    if (!game) {
      const targetId = requestedGameId.startsWith("supplier_")
        ? requestedGameId
        : DEFAULT_GAME_ID;
      game = result.find((item) => item.id === targetId);
      if (!game) {
        game = {
          id: targetId,
          name:
            targetId === DEFAULT_GAME_ID ? DEFAULT_GAME_NAME : requestedGameName,
          code:
            targetId === DEFAULT_GAME_ID
              ? "SUPPLIERS"
              : "SUP-" + targetId.slice(-6).toUpperCase(),
          icon: "Package",
          supplierImagePinned: false,
          publisher: "Suppliers",
          sections: [],
          groups: [],
          products: [],
          isActive: true,
        };
        result.push(game);
      }
    }
    game.products ||= [];
    game.sections ||= [];
    let section = game.sections.find((s) => s.id === requestedSectionId);
    if (!section) {
      const secId =
        requestedSectionId.startsWith("supplier_") ||
        game.id === DEFAULT_GAME_ID
          ? requestedSectionId
          : game.sections[0]?.id || DEFAULT_SECTION_ID;
      section = game.sections.find((s) => s.id === secId);
      if (!section) {
        section = {
          id: secId,
          gameId: game.id,
          name: requestedSectionName,
          productsCount: 0,
          isActive: true,
        };
        game.sections.push(section);
      }
    }
    return { game, section };
  };

  const resolvedPlacements = new Map(
    groups.map((group) => [group.id, resolveGroupPlacement(group)]),
  );

  // Backwards compatibility: keep default game present when groups have no custom placement.
  const hasDefaultTargets =
    groups.some((g) => !resolvedPlacements.get(g.id)?.gameId) ||
    result.some((item) => item.id === DEFAULT_GAME_ID);
  if (hasDefaultTargets) ensureGameAndSection(null);

  const unavailable = (product) => {
    const before = JSON.stringify(product);
    if (!product.supplierUnavailable)
      product.supplierRestoreActive = product.isActive;
    // Older clients may have saved an administrative reason without clearing restore.
    else if (
      product.disabledReason &&
      product.disabledReason !== SUPPLIER_UNAVAILABLE_REASON
    )
      product.supplierRestoreActive = false;
    product.supplierUnavailable = true;
    product.isActive = false;
    if (product.supplierRestoreActive || !product.disabledReason)
      product.disabledReason = SUPPLIER_UNAVAILABLE_REASON;
    if (JSON.stringify(product) !== before) product.updatedAt = now;
  };

  const allGroups = new Map(groups.map((group) => [group.id, group]));
  const byId = new Map();
  for (const game of result) {
    for (const product of game.products || []) {
      if (product.supplierCatalogId)
        byId.set(product.supplierCatalogId, { game, product });
    }
  }

  const touchedGames = new Set();
  const gameMediaByTarget = new Map();
  for (const group of groups) {
    let entry = byId.get(group.id);
    if (!entry && !group.best) continue;
    const resolved = resolvedPlacements.get(group.id);
    const target = entry
      ? resolved?.gameId
        ? ensureGameAndSection(resolved)
        : {
            game: entry.game,
            section:
              (entry.game.sections || []).find(
                (s) => s.id === entry.product.sectionId,
              ) || ensureGameAndSection(null).section,
          }
      : ensureGameAndSection(resolved);

    if (target.game.id !== DEFAULT_GAME_ID && gameLabel(group.game) === gameLabel(target.game.name)) {
      const media = gameMediaByTarget.get(target.game) || new Map();
      for (const offer of group.offers || (group.best ? [group.best] : [])) {
        if (offer.sourceId && offer.mediaCurrent !== false && gameLabel(offer.game) === gameLabel(target.game.name)) {
          const old = media.get(offer.sourceId);
          const image = /^\/supplier-media\/[a-f0-9]{64}\.webp$/.test(offer.cachedGameImage || "")
            ? offer.cachedGameImage : supplierImageUrl(offer.gameImage);
          if (image || offer.gameDescription) media.set(offer.sourceId, {
            sourceId: offer.sourceId,
            image: old?.image ?? image,
            description: old?.description ?? offer.gameDescription,
          });
        }
      }
      gameMediaByTarget.set(target.game, media);
    }
    let product;
    if (!entry) {
      product = {
        id: "supplier_" + group.id,
        supplierCatalogId: group.id,
        gameId: target.game.id,
        gameName: target.game.name,
        sectionId: target.section.id,
        sectionName: target.section.name,
        name: group.name,
        sku: "SUP-" + group.id.slice(0, 16),
        costUSD: 0,
        pointsCostPerUnit: 0,
        fixedCostPerOrder: config.manualFixedCostEGP ?? 5,
        profitMarginPercent: config.defaultProfitMarginPercent ?? 7,
        partnerCommissionPercent: config.referralPercent ?? 2,
        cashbackPercent: config.cashbackPercent ?? 1,
        calculatedPriceEGP: 0,
        firstOrderCostPriceEGP: 0,
        walletTypeId: "",
        autoPricingEnabled: true,
        isActive: true,
        createdAt: now,
      };
      target.game.products.push(product);
      byId.set(group.id, { game: target.game, product });
    } else {
      product = entry.product;
      if (entry.game.id !== target.game.id) {
        entry.game.products = (entry.game.products || []).filter(
          (p) => p !== product,
        );
        touchedGames.add(entry.game);
        target.game.products.push(product);
        entry.game = target.game;
      }
      if (resolved?.gameId) {
        product.gameId = target.game.id;
        product.gameName = target.game.name;
        product.sectionId = target.section.id;
        product.sectionName = target.section.name;
      }
    }
    touchedGames.add(target.game);

    const before = JSON.stringify(product);
    if (!group.best) {
      unavailable(product);
      continue;
    }
    const best = group.best;
    if (group.placement?.gameId === "__auto_by_game__" &&
        (!target.section.image || target.section.image === target.section.supplierImage)) {
      const artwork = [best, ...(group.offers || [])].find(offer =>
        offer.mediaCurrent !== false && gameLabel(offer.categoryName) === gameLabel(target.section.name) &&
        (offer.cachedSectionImage || offer.sectionImage));
      const sectionImage = /^\/supplier-media\/[a-f0-9]{64}\.webp$/.test(artwork?.cachedSectionImage || "")
        ? artwork.cachedSectionImage : supplierImageUrl(artwork?.sectionImage);
      if (sectionImage) {
        target.section.image = sectionImage;
        target.section.supplierImage = sectionImage;
      }
    }
    product.costUSD = best.usdPrice;
    if (!product.pointsCostManualOverride) {
      product.pointsCostPerUnit = best.usdPrice;
    }
    product.supplierSourceId = best.sourceId;
    product.supplierExternalId = best.externalId;
    product.supplierName = best.sourceName;
    if (
      product.supplierUnavailable &&
      product.supplierRestoreActive &&
      (!product.disabledReason ||
        product.disabledReason === SUPPLIER_UNAVAILABLE_REASON)
    )
      product.isActive = true;
    product.supplierUnavailable = false;
    delete product.supplierRestoreActive;
    if (product.disabledReason === SUPPLIER_UNAVAILABLE_REASON)
      delete product.disabledReason;
    product.description = best.description ?? product.description;
    product.image = best.image ?? product.image;
    product.availableQuantity = best.stock ?? null;
    if (product.autoPricingEnabled !== false && !product.useCustomPricing) {
      const price = calculatePrice(
        {
          costUSD: best.usdPrice,
          gameId: target.game.id,
          productId: product.id,
          customProfitMarginPercent: product.profitMarginPercent,
          customFixedCostEGP: product.fixedCostPerOrder,
          customReservePercent: product.reservePercent,
          customDevelopmentPercent: product.developmentPercent,
          customCashbackPercent: product.cashbackPercent,
          customReferralPercent: product.partnerCommissionPercent,
          isCashbackEnabled: product.isCashbackEnabled,
          isReferralEnabled: product.isReferralEnabled,
          dealerProfitMarginPercent: product.dealerProfitMarginPercent,
        },
        config,
        result,
        expenses,
      );
      product.calculatedPriceEGP = price.finalSellingPriceEGP;
      product.dealerPriceEGP =
        product.dealerCustomSellingPriceEGP > 0
          ? product.dealerCustomSellingPriceEGP
          : price.dealerPriceEGP;
      product.firstOrderCostPriceEGP = price.firstOrderCostPriceEGP;
      product.costPriceEGP = price.costEGP;
    }
    const meaningfulChanged = JSON.stringify(product) !== before;
    if (meaningfulChanged || !product.supplierFetchedAt) {
      product.supplierFetchedAt = best.fetchedAt;
    }
    if (meaningfulChanged) product.updatedAt = now;
  }

  for (const [game, media] of gameMediaByTarget) applyGameMedia(game, media);

  for (const game of result) {
    for (const product of game.products || []) {
      if (
        product.supplierCatalogId &&
        !allGroups.has(product.supplierCatalogId)
      ) {
        unavailable(product);
        touchedGames.add(game);
      }
    }
  }

  for (const game of touchedGames) {
    for (const section of game.sections || []) {
      section.productsCount = (game.products || []).filter(
        (p) => p.sectionId === section.id,
      ).length;
    }
  }
  const defaultGame = result.find((item) => item.id === DEFAULT_GAME_ID);
  const defaultSection = defaultGame?.sections?.find(
    (section) => section.id === DEFAULT_SECTION_ID,
  );
  if (defaultSection && !touchedGames.has(defaultGame)) {
    defaultSection.productsCount = (defaultGame.products || []).filter(
      (p) => p.sectionId === DEFAULT_SECTION_ID,
    ).length;
  }
  return result;
}

const ADMIN_TREE_MIRRORS = {
  nzm_jkr_games_tree: "games_tree",
  nzm_jkr_first_shipping_game_tree: "first_shipping_game_tree",
};

export function applyCatalogGameDiff(currentTree, diff) {
  if (!diff || typeof diff !== "object") {
    throw new Error("بيانات تحديث الكتالوج غير صالحة.");
  }
  if (diff.mode === "full") {
    return Array.isArray(diff.fullTree) ? structuredClone(diff.fullTree) : [];
  }

  const byId = new Map();
  for (const game of Array.isArray(currentTree) ? currentTree : []) {
    if (game?.id) byId.set(game.id, structuredClone(game));
  }
  for (const deletedId of Array.isArray(diff.deletedGameIds) ? diff.deletedGameIds : []) {
    byId.delete(deletedId);
  }
  for (const game of Array.isArray(diff.upsertedGames) ? diff.upsertedGames : []) {
    if (game?.id) byId.set(game.id, structuredClone(game));
  }

  const ordered = [];
  const hasOrder = Array.isArray(diff.gameOrder) && diff.gameOrder.length > 0;
  if (hasOrder) {
    for (const id of diff.gameOrder) {
      const game = byId.get(id);
      if (game) {
        ordered.push(game);
        byId.delete(id);
      }
    }
  }
  for (const remaining of byId.values()) {
    ordered.push(remaining);
  }
  if (hasOrder) {
    ordered.forEach((game, idx) => {
      game.orderIndex = idx;
    });
  }
  return ordered;
}

export function createErpCatalogWriter({ url, key, catalog, covers, fetcher = fetch }) {
  let running = null;
  let lastError = "";
  let lastSuccess = null;
  let rate = null;
  let requested = false;
  let exclusiveChain = Promise.resolve();
  const treeCache = new Map();
  const runExclusive = (fn) => {
    const next = exclusiveChain.then(fn, fn);
    exclusiveChain = next.then(() => {}, () => {});
    return next;
  };
  async function api(path, options = {}) {
    const response = await fetcher(url + "/rest/v1/" + path, {
      ...options,
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(
        "تعذر تحديث كتالوج البيع في قاعدة البيانات (" + response.status + ").",
      );
    return response.status === 204 ? null : response.json();
  }
  let pendingAuthorization = "";
  async function update(authorization = "") {
    if (!key) throw new Error("مفتاح اتصال الخادم بقاعدة البيانات غير مجهز.");
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = await api(
        "system_kv?select=key,value,updated_at&key=in.(" + ERP_KEYS.join(",") + ")",
      );
      const values = new Map(rows.map((row) => [row.key, row.value]));
      const updatedAts = new Map(rows.map((row) => [row.key, row.updated_at || null]));
      const tree =
        values.get("nzm_jkr_games_tree") ?? values.get("games_tree") ?? [];
      const exchange =
        values.get("nzm_jkr_exchange_rate") ??
        values.get("exchange_rate") ??
        {};
      const pricingConfig =
        values.get("nzm_jkr_central_pricing_config_v3") ??
        values.get("central_pricing_config_v3") ??
        {};
      const config = {
        ...pricingConfig,
        rateUSD_EGP: exchange.rateUSD_EGP ?? pricingConfig.rateUSD_EGP,
      };
      if (exchange.fixedCostPerOrderEGP !== undefined)
        config.manualFixedCostEGP = exchange.fixedCostPerOrderEGP;
      rate = Number(config.rateUSD_EGP);
      if (!Number.isFinite(rate) || rate <= 0)
        throw new Error("اضبط سعر الصرف في النظام قبل استيراد المنتجات.");
      const groups = catalog.catalog(rate);
      const hasAnySupplierProduct = tree.some(
        (game) =>
          game.id === DEFAULT_GAME_ID ||
          (game.products || []).some((p) => p.supplierCatalogId),
      );
      if (!groups.length && !hasAnySupplierProduct) return;
      const expenses =
        config.fixedCostMode === "auto"
          ? (await api("expenses?select=data")).map((row) => row.data)
          : [];
      const next = buildErpCatalog(tree, groups, config, expenses);
      if (covers?.pruneUnused) {
        const keep = collectTreeMediaHashes(next);
        for (const h of catalog.referencedCoverHashes?.() || []) keep.add(h);
        covers.pruneUnused(keep);
      }
      const nextCanon = canonicalJson(next);
      if (
        values.has("nzm_jkr_games_tree") &&
        values.has("games_tree") &&
        nextCanon === canonicalJson(values.get("nzm_jkr_games_tree")) &&
        nextCanon === canonicalJson(values.get("games_tree"))
      ) {
        lastSuccess = new Date().toISOString();
        return;
      }
      const expected = Object.fromEntries(
        ERP_KEYS.map((name) => [
          name,
          { exists: values.has(name), value: values.get(name) ?? null },
        ]),
      );
      const response = await fetcher(
        url + "/rest/v1/rpc/erp_supplier_catalog_commit",
        {
          method: "POST",
          headers: {
            apikey: key,
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ p_expected: expected, p_tree: next }),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (response.status === 409) continue;
      if (response.status === 400) {
        const text = await response.text().catch(() => "");
        if (
          text.includes("unrelated_catalog_changes_denied") ||
          text.includes("invalid_supplier_catalog_group")
        ) {
          // Database still has v1 RPC restricted to supplier_unified_catalog while user
          // placed imported products in an existing or custom game. Commit atomically via
          // erp_atomic_commit if admin session JWT is available, otherwise upsert both keys.
          if (authorization) {
            const atomic = await fetcher(
              url + "/rest/v1/rpc/erp_atomic_commit",
              {
                method: "POST",
                headers: {
                  apikey: key,
                  Authorization: authorization,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  p_operation_id: randomUUID(),
                  p_changes: [
                    {
                      table: "system_kv",
                      id: "games_tree",
                      exists: values.has("games_tree"),
                      before: values.get("games_tree") ?? null,
                      after: next,
                    },
                    {
                      table: "system_kv",
                      id: "nzm_jkr_games_tree",
                      exists: values.has("nzm_jkr_games_tree"),
                      before: values.get("nzm_jkr_games_tree") ?? null,
                      after: next,
                    },
                  ],
                }),
                signal: AbortSignal.timeout(30000),
              },
            );
            if (atomic.status === 409) continue;
            if (atomic.ok) {
              treeCache.delete("nzm_jkr_games_tree");
              lastSuccess = new Date().toISOString();
              return;
            }
          }
          const nowIso = new Date().toISOString();
          const expectedUpdatedAt = updatedAts.get("nzm_jkr_games_tree");
          if (expectedUpdatedAt) {
            // Optimistic CAS on nzm_jkr_games_tree.updated_at so a concurrent admin edit
            // is NEVER blindly overwritten by a stale background supplier sync.
            const casRes = await fetcher(
              url +
                "/rest/v1/system_kv?key=eq.nzm_jkr_games_tree&updated_at=eq." +
                encodeURIComponent(expectedUpdatedAt),
              {
                method: "PATCH",
                headers: {
                  apikey: key,
                  Authorization: "Bearer " + key,
                  "Content-Type": "application/json",
                  Prefer: "return=representation",
                },
                body: JSON.stringify({ value: next, updated_at: nowIso }),
                signal: AbortSignal.timeout(30000),
              },
            );
            if (!casRes.ok)
              throw new Error(
                "تعذر حفظ كتالوج المنصات (" + casRes.status + ").",
              );
            const patched = await casRes.json().catch(() => null);
            if (!Array.isArray(patched) || patched.length === 0) {
              treeCache.delete("nzm_jkr_games_tree");
              // Concurrent write won — retry with fresh tree so user edits are preserved.
              continue;
            }
            const mirrorRes = await fetcher(
              url + "/rest/v1/system_kv?on_conflict=key",
              {
                method: "POST",
                headers: {
                  apikey: key,
                  Authorization: "Bearer " + key,
                  "Content-Type": "application/json",
                  Prefer: "resolution=merge-duplicates",
                },
                body: JSON.stringify([
                  { key: "games_tree", value: next, updated_at: nowIso },
                ]),
                signal: AbortSignal.timeout(30000),
              },
            );
            if (!mirrorRes.ok)
              throw new Error(
                "تعذر حفظ كتالوج المنصات (" + mirrorRes.status + ").",
              );
            treeCache.set("nzm_jkr_games_tree", {
              tree: next,
              updatedAt: patched[0]?.updated_at || nowIso,
            });
            lastSuccess = new Date().toISOString();
            return;
          }
          const upsert = await fetcher(
            url + "/rest/v1/system_kv?on_conflict=key",
            {
              method: "POST",
              headers: {
                apikey: key,
                Authorization: "Bearer " + key,
                "Content-Type": "application/json",
                Prefer: "resolution=merge-duplicates",
              },
              body: JSON.stringify([
                { key: "games_tree", value: next, updated_at: nowIso },
                { key: "nzm_jkr_games_tree", value: next, updated_at: nowIso },
              ]),
              signal: AbortSignal.timeout(30000),
            },
          );
          if (!upsert.ok)
            throw new Error(
              "تعذر حفظ كتالوج المنصات (" + upsert.status + ").",
            );
          treeCache.delete("nzm_jkr_games_tree");
          lastSuccess = new Date().toISOString();
          return;
        }
        throw new Error("تعذر حفظ كتالوج المنصات (" + response.status + ").");
      }
      if (!response.ok)
        throw new Error("تعذر حفظ كتالوج المنصات (" + response.status + ").");
      treeCache.delete("nzm_jkr_games_tree");
      lastSuccess = new Date().toISOString();
      return;
    }
    throw new Error(
      "الكتالوج بيتعدل حاليًا. هنعيد المحاولة في التحديث التالي.",
    );
  }
  async function commitAdminCatalog(payload) {
    if (!key) throw new Error("مفتاح اتصال الخادم بقاعدة البيانات غير مجهز.");
    const treeKey = payload?.treeKey;
    const mirrorKey = ADMIN_TREE_MIRRORS[treeKey];
    if (!mirrorKey) {
      throw new Error("مفتاح شجرة الكتالوج غير مدعوم.");
    }
    return runExclusive(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const metaRows = await api(
          "system_kv?select=key,updated_at&key=in.(" + treeKey + "," + mirrorKey + ")",
        );
        const metaByKey = new Map(metaRows.map((row) => [row.key, row.updated_at || null]));
        const remoteUpdatedAt = metaByKey.get(treeKey) || null;
        const mirrorExists = metaByKey.has(mirrorKey);

        let currentTree = null;
        let expectedUpdatedAt = remoteUpdatedAt;
        const cached = treeCache.get(treeKey);
        if (cached && remoteUpdatedAt && cached.updatedAt === remoteUpdatedAt) {
          currentTree = cached.tree;
        } else {
          const valRows = await api(
            "system_kv?select=key,value,updated_at&key=in.(" + treeKey + "," + mirrorKey + ")",
          );
          const valByKey = new Map(valRows.map((row) => [row.key, row]));
          const primaryRow = valByKey.get(treeKey);
          const mirrorRow = valByKey.get(mirrorKey);
          currentTree = primaryRow?.value ?? mirrorRow?.value ?? [];
          expectedUpdatedAt = primaryRow?.updated_at || null;
          if (!Array.isArray(currentTree)) currentTree = [];
        }

        const nextTree = applyCatalogGameDiff(currentTree, payload);
        if (
          expectedUpdatedAt &&
          mirrorExists &&
          canonicalJson(nextTree) === canonicalJson(currentTree)
        ) {
          treeCache.set(treeKey, { tree: currentTree, updatedAt: expectedUpdatedAt });
          return {
            ok: true,
            updatedAt: expectedUpdatedAt,
            unchanged: true,
            gamesCount: nextTree.length,
          };
        }

        const nowIso = new Date().toISOString();
        let savedUpdatedAt = nowIso;
        if (expectedUpdatedAt) {
          const casRes = await fetcher(
            url +
              "/rest/v1/system_kv?key=eq." +
              encodeURIComponent(treeKey) +
              "&updated_at=eq." +
              encodeURIComponent(expectedUpdatedAt),
            {
              method: "PATCH",
              headers: {
                apikey: key,
                Authorization: "Bearer " + key,
                "Content-Type": "application/json",
                Prefer: "return=representation",
              },
              body: JSON.stringify({ value: nextTree, updated_at: nowIso }),
              signal: AbortSignal.timeout(30000),
            },
          );
          if (!casRes.ok) {
            throw new Error("تعذر حفظ تعديلات الكتالوج (" + casRes.status + ").");
          }
          const patched = await casRes.json().catch(() => null);
          if (!Array.isArray(patched) || patched.length === 0) {
            treeCache.delete(treeKey);
            continue;
          }
          savedUpdatedAt = patched[0]?.updated_at || nowIso;
        } else {
          const insertRes = await fetcher(
            url + "/rest/v1/system_kv?on_conflict=key",
            {
              method: "POST",
              headers: {
                apikey: key,
                Authorization: "Bearer " + key,
                "Content-Type": "application/json",
                Prefer: "resolution=merge-duplicates,return=representation",
              },
              body: JSON.stringify([
                { key: treeKey, value: nextTree, updated_at: nowIso },
              ]),
              signal: AbortSignal.timeout(30000),
            },
          );
          if (!insertRes.ok) {
            throw new Error("تعذر حفظ تعديلات الكتالوج (" + insertRes.status + ").");
          }
          const inserted = await insertRes.json().catch(() => null);
          savedUpdatedAt = inserted?.[0]?.updated_at || nowIso;
        }

        const mirrorRes = await fetcher(
          url + "/rest/v1/system_kv?on_conflict=key",
          {
            method: "POST",
            headers: {
              apikey: key,
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
              Prefer: "resolution=merge-duplicates",
            },
            body: JSON.stringify([
              { key: mirrorKey, value: nextTree, updated_at: savedUpdatedAt },
            ]),
            signal: AbortSignal.timeout(30000),
          },
        );
        if (!mirrorRes.ok) {
          throw new Error("تعذر حفظ نسخة الكتالوج (" + mirrorRes.status + ").");
        }

        treeCache.set(treeKey, { tree: nextTree, updatedAt: savedUpdatedAt });
        return {
          ok: true,
          updatedAt: savedUpdatedAt,
          unchanged: false,
          gamesCount: nextTree.length,
        };
      }
      throw new Error("الكتالوج بيتعدل من جلسة تانية حاليًا. أعد المحاولة بعد ثوانٍ.");
    });
  }
  return {
    async getTree() {
      if (!key) return [];
      const rows = await api(
        "system_kv?select=key,value&key=in.(games_tree,nzm_jkr_games_tree)",
      );
      const values = new Map(rows.map((row) => [row.key, row.value]));
      const tree =
        values.get("nzm_jkr_games_tree") ?? values.get("games_tree") ?? [];
      if (!Array.isArray(tree)) return [];
      return tree.map((game) => ({
        id: game.id,
        name: game.name,
        sections: (game.sections || []).map((section) => ({
          id: section.id,
          name: section.name,
        })),
      }));
    },
    commitAdminCatalog,
    sync(options = {}) {
      if (options?.authorization) pendingAuthorization = options.authorization;
      requested = true;
      if (running) return running;
      running = (async () => {
        do {
          requested = false;
          const auth = pendingAuthorization;
          pendingAuthorization = "";
          try {
            await runExclusive(() => update(auth));
            lastError = "";
          } catch (error) {
            lastError = error.message;
          }
        } while (requested);
      })().finally(() => {
        running = null;
      });
      return running;
    },
    status: () => ({
      configured: !!key,
      lastError,
      lastSuccess,
      rateUSD_EGP: rate,
    }),
  };
}
