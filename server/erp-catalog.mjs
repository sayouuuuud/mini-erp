import { calculatePrice } from "./generated/pricing.mjs";

const SUPPLIER_UNAVAILABLE_REASON = "لا يوجد عرض حديث ومتاح";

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
  const gameId = "supplier_unified_catalog";
  let game = result.find((item) => item.id === gameId);
  if (!game) {
    game = {
      id: gameId,
      name: "منتجات المنصات",
      code: "SUPPLIERS",
      icon: "Package",
      publisher: "Suppliers",
      sections: [
        {
          id: "supplier_default_section",
          gameId,
          name: "منتجات الموردين",
          productsCount: 0,
          isActive: true,
        },
      ],
      groups: [],
      products: [],
      isActive: true,
    };
    result.push(game);
  }
  game.products ||= [];
  game.sections ||= [];
  if (
    !game.sections.some((section) => section.id === "supplier_default_section")
  )
    game.sections.push({
      id: "supplier_default_section",
      gameId,
      name: "منتجات الموردين",
      productsCount: 0,
      isActive: true,
    });
  const unavailable = (product) => {
    const before = JSON.stringify(product);
    if (!product.supplierUnavailable)
      product.supplierRestoreActive = product.isActive;
    // Older clients may have saved an administrative reason without clearing restore.
    else if (
      product.disabledReason && product.disabledReason !== SUPPLIER_UNAVAILABLE_REASON
    )
      product.supplierRestoreActive = false;
    product.supplierUnavailable = true;
    product.isActive = false;
    if (product.supplierRestoreActive || !product.disabledReason)
      product.disabledReason = SUPPLIER_UNAVAILABLE_REASON;
    if (JSON.stringify(product) !== before) product.updatedAt = now;
  };
  const allGroups = new Map(groups.map((group) => [group.id, group]));
  const byId = new Map(
    game.products.map((product) => [product.supplierCatalogId, product]),
  );
  for (const group of groups) {
    let product = byId.get(group.id);
    if (!product && !group.best) continue;
    if (!product) {
      product = {
        id: "supplier_" + group.id,
        supplierCatalogId: group.id,
        gameId,
        gameName: game.name,
        sectionId: "supplier_default_section",
        sectionName: "منتجات الموردين",
        name: group.name,
        sku: "SUP-" + group.id.slice(0, 16),
        costUSD: 0,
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
      game.products.push(product);
    }
    const before = JSON.stringify(product);
    if (!group.best) {
      unavailable(product);
      continue;
    }
    const best = group.best;
    product.costUSD = best.usdPrice;
    product.supplierSourceId = best.sourceId;
    product.supplierExternalId = best.externalId;
    product.supplierName = best.sourceName;
    product.supplierFetchedAt = best.fetchedAt;
    if (
      product.supplierUnavailable &&
      product.supplierRestoreActive &&
      (!product.disabledReason || product.disabledReason === SUPPLIER_UNAVAILABLE_REASON)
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
          gameId,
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
    if (JSON.stringify(product) !== before) product.updatedAt = now;
  }
  for (const product of game.products)
    if (
      product.supplierCatalogId &&
      !allGroups.has(product.supplierCatalogId)
    ) {
      unavailable(product);
    }
  game.sections.find(
    (section) => section.id === "supplier_default_section",
  ).productsCount = game.products.length;
  return result;
}

export function createErpCatalogWriter({ url, key, catalog, fetcher = fetch }) {
  let running = null;
  let lastError = "";
  let lastSuccess = null;
  let rate = null;
  let requested = false;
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
  async function update() {
    if (!key) throw new Error("مفتاح اتصال الخادم بقاعدة البيانات غير مجهز.");
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = await api(
        "system_kv?select=key,value&key=in.(" + ERP_KEYS.join(",") + ")",
      );
      const values = new Map(rows.map((row) => [row.key, row.value]));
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
      if (
        !groups.length &&
        !tree.some((game) => game.id === "supplier_unified_catalog")
      )
        return;
      const expenses =
        config.fixedCostMode === "auto"
          ? (await api("expenses?select=data")).map((row) => row.data)
          : [];
      const next = buildErpCatalog(tree, groups, config, expenses);
      const nextJson = JSON.stringify(next);
      if (
        nextJson === JSON.stringify(values.get("nzm_jkr_games_tree")) &&
        nextJson === JSON.stringify(values.get("games_tree"))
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
      if (!response.ok)
        throw new Error("تعذر حفظ كتالوج المنصات (" + response.status + ").");
      lastSuccess = new Date().toISOString();
      return;
    }
    throw new Error(
      "الكتالوج بيتعدل حاليًا. هنعيد المحاولة في التحديث التالي.",
    );
  }
  return {
    sync() {
      requested = true;
      if (running) return running;
      running = (async () => {
        do {
          requested = false;
          try {
            await update();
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
