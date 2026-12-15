import type { PricingBreakdown, PricingCalculationInput, PricingConfig } from '../../types/pricing.types';
import type { GameProduct, GameSection, GameTreeItem } from '../../types/topup.types';
import { computeCentralPricingBreakdown, resolveProductPointsCost } from '../pricing/calculateSellingPricePure';

export type BulkScope =
  | { level: 'catalog' }
  | { level: 'game'; gameId: string }
  | { level: 'section'; gameId: string; sectionId: string }
  | { level: 'group'; gameId: string; sectionId: string; groupId: string };

export interface BulkExcludeItem {
  id: string;
  label: string;
  sublabel?: string;
  kind: 'game' | 'section' | 'group' | 'product';
  productCount: number;
}

export interface BulkCatalogPatch {
  excludedIds: string[];
  applyWallets: boolean;
  primaryWalletId?: string;
  alternativeWalletIds?: string[];
  applyBenefits: boolean;
  cashbackState?: 'unchanged' | 'enable' | 'disable';
  referralState?: 'unchanged' | 'enable' | 'disable';
  applyPricing: boolean;
  profitMarginPercent?: number;
  cashbackPercent?: number;
  partnerCommissionPercent?: number;
  reservePercent?: number;
  developmentPercent?: number;
  fixedCostPerOrder?: number;
  skipManualPricingProducts: boolean;
}

export interface BulkCatalogImpact {
  targetedGamesCount: number;
  targetedProductsCount: number;
  skippedManualPricingCount: number;
  affectedProductsCount: number;
}

export interface BulkCatalogApplyResult {
  nextTree: GameTreeItem[];
  targetedGamesCount: number;
  updatedProductsCount: number;
  skippedManualPricingCount: number;
}

export type BulkPriceCalculator = (input: PricingCalculationInput, config: PricingConfig) => PricingBreakdown;

export function collectDescendantSectionIds(sections: GameSection[], rootSectionId: string): Set<string> {
  const result = new Set<string>([rootSectionId]);
  let added = true;
  while (added) {
    added = false;
    for (const sec of sections) {
      if (sec.parentId && result.has(sec.parentId) && !result.has(sec.id)) {
        result.add(sec.id);
        added = true;
      }
    }
  }
  return result;
}

function isProductManualPricing(prod: Pick<GameProduct, 'autoPricingEnabled' | 'useCustomPricing'>): boolean {
  return prod.autoPricingEnabled === false || Boolean(prod.useCustomPricing);
}

function resolveTargetedProducts(
  tree: GameTreeItem[],
  scope: BulkScope,
  excludedIds: string[]
): Map<string, Set<string>> {
  const excluded = new Set(excludedIds);
  const targetedByGame = new Map<string, Set<string>>();

  if (scope.level === 'catalog') {
    for (const game of tree) {
      if (excluded.has(game.id)) continue;
      targetedByGame.set(game.id, new Set((game.products || []).map(p => p.id)));
    }
    return targetedByGame;
  }

  const game = tree.find(g => g.id === scope.gameId);
  if (!game) return targetedByGame;

  if (scope.level === 'game') {
    const sections = game.sections || [];
    const excludedSections = new Set<string>();
    for (const secId of excluded) {
      for (const descId of collectDescendantSectionIds(sections, secId)) {
        excludedSections.add(descId);
      }
    }
    const ids = new Set<string>();
    for (const p of game.products || []) {
      if (!excludedSections.has(p.sectionId)) {
        ids.add(p.id);
      }
    }
    if (ids.size > 0 || !excluded.size) {
      targetedByGame.set(game.id, ids);
    }
    return targetedByGame;
  }

  if (scope.level === 'section') {
    const sections = game.sections || [];
    const sectionIds = collectDescendantSectionIds(sections, scope.sectionId);
    const ids = new Set<string>();
    for (const p of game.products || []) {
      if (!sectionIds.has(p.sectionId)) continue;
      if (p.groupId && excluded.has(p.groupId)) continue;
      if (!p.groupId && excluded.has(p.id)) continue;
      if (excluded.has(p.id)) continue;
      ids.add(p.id);
    }
    if (ids.size > 0) {
      targetedByGame.set(game.id, ids);
    }
    return targetedByGame;
  }

  // scope.level === 'group'
  const ids = new Set<string>();
  for (const p of game.products || []) {
    if (p.groupId === scope.groupId && !excluded.has(p.id)) {
      ids.add(p.id);
    }
  }
  if (ids.size > 0) {
    targetedByGame.set(game.id, ids);
  }
  return targetedByGame;
}

export function getScopeExclusionItems(tree: GameTreeItem[], scope: BulkScope): BulkExcludeItem[] {
  if (scope.level === 'catalog') {
    return tree.map(game => ({
      id: game.id,
      label: game.name,
      sublabel: game.code,
      kind: 'game',
      productCount: (game.products || []).length,
    }));
  }

  const game = tree.find(g => g.id === scope.gameId);
  if (!game) return [];

  if (scope.level === 'game') {
    const sections = game.sections || [];
    return sections.map(sec => {
      const descendants = collectDescendantSectionIds(sections, sec.id);
      const count = (game.products || []).filter(p => descendants.has(p.sectionId)).length;
      const parentName = sec.parentId ? sections.find(s => s.id === sec.parentId)?.name : undefined;
      return {
        id: sec.id,
        label: sec.name,
        sublabel: parentName ? `فرعي من: ${parentName}` : undefined,
        kind: 'section',
        productCount: count,
      };
    });
  }

  if (scope.level === 'section') {
    const sections = game.sections || [];
    const sectionIds = collectDescendantSectionIds(sections, scope.sectionId);
    const groups = (game.groups || []).filter(gr => sectionIds.has(gr.sectionId));
    const groupIds = new Set(groups.map(gr => gr.id));

    const items: BulkExcludeItem[] = groups.map(grp => ({
      id: grp.id,
      label: grp.name,
      sublabel: 'مجموعة',
      kind: 'group',
      productCount: (game.products || []).filter(p => p.groupId === grp.id).length,
    }));

    const directProducts = (game.products || []).filter(
      p => sectionIds.has(p.sectionId) && (!p.groupId || !groupIds.has(p.groupId))
    );
    for (const prod of directProducts) {
      items.push({
        id: prod.id,
        label: prod.name,
        sublabel: groups.length > 0 ? 'منتج مباشر بدون مجموعة' : `${prod.costUSD || 0} $`,
        kind: 'product',
        productCount: 1,
      });
    }
    return items;
  }

  // scope.level === 'group'
  return (game.products || [])
    .filter(p => p.groupId === scope.groupId)
    .map(prod => ({
      id: prod.id,
      label: prod.name,
      sublabel: `${prod.costUSD || 0} $`,
      kind: 'product',
      productCount: 1,
    }));
}

export function previewBulkCatalogImpact(
  tree: GameTreeItem[],
  scope: BulkScope,
  patch: Pick<BulkCatalogPatch, 'excludedIds' | 'applyPricing' | 'applyWallets' | 'applyBenefits' | 'skipManualPricingProducts'>
): BulkCatalogImpact {
  const targetedByGame = resolveTargetedProducts(tree, scope, patch.excludedIds);
  let targetedGamesCount = 0;
  let targetedProductsCount = 0;
  let skippedManualPricingCount = 0;
  let affectedProductsCount = 0;

  for (const game of tree) {
    const set = targetedByGame.get(game.id);
    if (!set) continue;
    targetedGamesCount++;
    for (const prod of game.products || []) {
      if (!set.has(prod.id)) continue;
      targetedProductsCount++;
      const isManual = isProductManualPricing(prod);
      if (patch.applyPricing && patch.skipManualPricingProducts && isManual) {
        skippedManualPricingCount++;
        if (patch.applyWallets || patch.applyBenefits) {
          affectedProductsCount++;
        }
      } else {
        affectedProductsCount++;
      }
    }
  }

  return {
    targetedGamesCount,
    targetedProductsCount,
    skippedManualPricingCount,
    affectedProductsCount,
  };
}

function defaultPurePriceCalculator(
  input: PricingCalculationInput,
  config: PricingConfig
): PricingBreakdown {
  let costUSD = input.costUSD || 0;
  let costEGP = 0;
  if (costUSD > 0) {
    costEGP = costUSD * config.rateUSD_EGP;
  } else if (input.costEGP && input.costEGP > 0) {
    costEGP = input.costEGP;
    costUSD = costEGP / config.rateUSD_EGP;
  }

  const profitMarginPercent =
    input.customProfitMarginPercent !== undefined && input.customProfitMarginPercent >= 0
      ? input.customProfitMarginPercent
      : config.defaultProfitMarginPercent;
  const fixedCostPerOrderEGP =
    input.customFixedCostEGP !== undefined && input.customFixedCostEGP >= 0
      ? input.customFixedCostEGP
      : (config.manualFixedCostEGP || 0);

  const gameCbOk = input.overrideGame ? input.overrideGame.cashbackEnabled !== false : true;
  const gameRefOk = input.overrideGame ? input.overrideGame.referralEnabled !== false : true;
  const cbEnabled = gameCbOk && input.isCashbackEnabled !== false;
  const refEnabled = gameRefOk && input.isReferralEnabled !== false;

  const cashbackPercentEffective = cbEnabled
    ? (typeof input.customCashbackPercent === 'number' && input.customCashbackPercent >= 0
        ? input.customCashbackPercent
        : (config.cashbackPercent ?? 0))
    : 0;
  const referralPercentEffective = refEnabled
    ? (typeof input.customReferralPercent === 'number' && input.customReferralPercent >= 0
        ? input.customReferralPercent
        : (config.referralPercent ?? 0))
    : 0;
  const reservePercentEffective =
    typeof input.customReservePercent === 'number' && input.customReservePercent >= 0
      ? input.customReservePercent
      : (config.reservePercent ?? 0);
  const developmentPercentEffective =
    typeof input.customDevelopmentPercent === 'number' && input.customDevelopmentPercent >= 0
      ? input.customDevelopmentPercent
      : (config.developmentPercent ?? 0);
  const offersPercentEffective =
    typeof input.customOffersPercent === 'number' && input.customOffersPercent >= 0
      ? input.customOffersPercent
      : (config.offersPercent ?? 0);

  return computeCentralPricingBreakdown({
    costUSD,
    costEGP,
    profitMarginPercent,
    fixedCostPerOrderEGP,
    cashbackPercentEffective,
    referralPercentEffective,
    reservePercentEffective,
    developmentPercentEffective,
    offersPercentEffective,
    dealerProfitMarginPercent: input.dealerProfitMarginPercent,
    config,
  });
}

function validateNonNegativeFinite(value: number | undefined, label: string) {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`قيمة "${label}" غير صالحة. يجب أن تكون رقمًا غير سالب.`);
  }
}

export function applyBulkCatalogPatch(
  tree: GameTreeItem[],
  scope: BulkScope,
  patch: BulkCatalogPatch,
  pricingConfig: PricingConfig,
  calculatePrice: BulkPriceCalculator = defaultPurePriceCalculator
): BulkCatalogApplyResult {
  if (!patch.applyWallets && !patch.applyBenefits && !patch.applyPricing) {
    throw new Error('اختر قسمًا واحدًا على الأقل لتطبيق التعديلات.');
  }

  if (patch.applyPricing) {
    validateNonNegativeFinite(patch.profitMarginPercent, 'هامش الربح (P %)');
    validateNonNegativeFinite(patch.cashbackPercent, '% CashBack');
    validateNonNegativeFinite(patch.partnerCommissionPercent, '% Referral');
    validateNonNegativeFinite(patch.reservePercent, '% Reserve');
    validateNonNegativeFinite(patch.developmentPercent, '% Development');
    validateNonNegativeFinite(patch.fixedCostPerOrder, 'المصروف الثابت (F)');
  }

  const targetedByGame = resolveTargetedProducts(tree, scope, patch.excludedIds);
  const now = new Date().toISOString();

  // Pre-validate deduction ratios atomically before mutating anything.
  const invalidDeductionNames: string[] = [];
  if (patch.applyPricing) {
    for (const game of tree) {
      const targetIds = targetedByGame.get(game.id);
      if (!targetIds) continue;
      for (const prod of game.products || []) {
        if (!targetIds.has(prod.id)) continue;
        if (patch.skipManualPricingProducts && isProductManualPricing(prod)) continue;
        const cbPct = patch.cashbackPercent ?? prod.cashbackPercent ?? pricingConfig.cashbackPercent ?? 0;
        const refPct = patch.partnerCommissionPercent ?? prod.partnerCommissionPercent ?? pricingConfig.referralPercent ?? 0;
        const resPct = patch.reservePercent ?? prod.reservePercent ?? pricingConfig.reservePercent ?? 0;
        const devPct = patch.developmentPercent ?? prod.developmentPercent ?? pricingConfig.developmentPercent ?? 0;
        const offersPct = pricingConfig.offersPercent ?? 0;
        if (cbPct + refPct + resPct + devPct + offersPct >= 80) {
          invalidDeductionNames.push(prod.name);
        }
      }
    }
  }
  if (invalidDeductionNames.length > 0) {
    const sample = invalidDeductionNames.slice(0, 3).join('، ');
    throw new Error(
      `إجمالي نسب الاستقطاعات (B%) وصل أو تجاوز 80% في (${invalidDeductionNames.length}) منتج مثل: ${sample}. لم يتم حفظ أي تعديل.`
    );
  }

  const cleanPrimaryWalletId = patch.primaryWalletId?.trim() || '';
  const cleanAlternativeIds = (patch.alternativeWalletIds || []).filter(
    id => id && id !== cleanPrimaryWalletId
  );

  let targetedGamesCount = 0;
  let updatedProductsCount = 0;
  let skippedManualPricingCount = 0;

  const nextTree: GameTreeItem[] = tree.map(origGame => {
    const targetIds = targetedByGame.get(origGame.id);
    if (!targetIds) return origGame;

    targetedGamesCount++;
    const allGameProducts = origGame.products || [];
    const excluded = new Set(patch.excludedIds);
    const fullGameTargeted =
      scope.level === 'catalog' ||
      (scope.level === 'game' && (origGame.sections || []).every(s => !excluded.has(s.id)) && excluded.size === 0);

    let nextGameCashback = origGame.cashbackEnabled;
    let nextGameReferral = origGame.referralEnabled;
    let preserveUntargetedCashbackDisabled = false;
    let preserveUntargetedReferralDisabled = false;

    if (patch.applyBenefits) {
      if (patch.cashbackState === 'enable') {
        if (fullGameTargeted) {
          nextGameCashback = true;
        } else if (origGame.cashbackEnabled === false) {
          nextGameCashback = true;
          preserveUntargetedCashbackDisabled = true;
        }
      } else if (patch.cashbackState === 'disable' && fullGameTargeted) {
        nextGameCashback = false;
      }

      if (patch.referralState === 'enable') {
        if (fullGameTargeted) {
          nextGameReferral = true;
        } else if (origGame.referralEnabled === false) {
          nextGameReferral = true;
          preserveUntargetedReferralDisabled = true;
        }
      } else if (patch.referralState === 'disable' && fullGameTargeted) {
        nextGameReferral = false;
      }
    }

    const nextProducts = allGameProducts.map(origProd => {
      if (!targetIds.has(origProd.id)) {
        if (!preserveUntargetedCashbackDisabled && !preserveUntargetedReferralDisabled) {
          return origProd;
        }
        return {
          ...origProd,
          ...(preserveUntargetedCashbackDisabled ? { isCashbackEnabled: false } : {}),
          ...(preserveUntargetedReferralDisabled ? { isReferralEnabled: false } : {}),
        };
      }

      // CRITICAL INVARIANT: never touch costUSD in bulk edits.
      const preservedCostUSD = origProd.costUSD;
      let nextProd: GameProduct = { ...origProd, costUSD: preservedCostUSD };
      let touched = false;

      if (patch.applyWallets) {
        touched = true;
        const walletSources = [
          ...(cleanPrimaryWalletId ? [{ walletId: cleanPrimaryWalletId, priority: 1 }] : []),
          ...cleanAlternativeIds.map((id, idx) => ({ walletId: id, priority: idx + 2 })),
        ];
        nextProd.primaryWalletId = cleanPrimaryWalletId || undefined;
        nextProd.walletTypeId = cleanPrimaryWalletId || 'default';
        nextProd.alternativeWalletIds = cleanAlternativeIds;
        nextProd.walletSources = walletSources;
        nextProd.alternativeWallets = cleanAlternativeIds.map((id, idx) => ({
          walletId: id,
          priority: idx + 2,
        }));
        // Auto-sync pointsCostPerUnit from preservedCostUSD when not manually overridden
        if (!nextProd.pointsCostManualOverride && preservedCostUSD > 0) {
          nextProd.pointsCostPerUnit = preservedCostUSD;
        } else {
          nextProd.pointsCostPerUnit = resolveProductPointsCost(nextProd);
        }
      }

      if (patch.applyBenefits) {
        if (patch.cashbackState === 'enable') {
          nextProd.isCashbackEnabled = true;
          touched = true;
        } else if (patch.cashbackState === 'disable') {
          nextProd.isCashbackEnabled = false;
          touched = true;
        }
        if (patch.referralState === 'enable') {
          nextProd.isReferralEnabled = true;
          touched = true;
        } else if (patch.referralState === 'disable') {
          nextProd.isReferralEnabled = false;
          touched = true;
        }
      }

      const isManual = isProductManualPricing(origProd);
      const shouldApplyPricing = patch.applyPricing && (!patch.skipManualPricingProducts || !isManual);
      if (patch.applyPricing && patch.skipManualPricingProducts && isManual) {
        skippedManualPricingCount++;
      }

      if (shouldApplyPricing) {
        touched = true;
        nextProd.autoPricingEnabled = true;
        nextProd.useCustomPricing = false;
        nextProd.customSellingPriceEGP = undefined;

        if (patch.profitMarginPercent !== undefined) {
          nextProd.profitMarginPercent = patch.profitMarginPercent;
          nextProd.companyNetMarginPercent = patch.profitMarginPercent;
        }
        if (patch.cashbackPercent !== undefined) {
          nextProd.cashbackPercent = patch.cashbackPercent;
        }
        if (patch.partnerCommissionPercent !== undefined) {
          nextProd.partnerCommissionPercent = patch.partnerCommissionPercent;
        }
        if (patch.reservePercent !== undefined) {
          nextProd.reservePercent = patch.reservePercent;
        }
        if (patch.developmentPercent !== undefined) {
          nextProd.developmentPercent = patch.developmentPercent;
        }
        if (patch.fixedCostPerOrder !== undefined) {
          nextProd.fixedCostPerOrder = patch.fixedCostPerOrder;
        }
        if (!nextProd.pointsCostManualOverride && preservedCostUSD > 0) {
          nextProd.pointsCostPerUnit = preservedCostUSD;
        }
      }

      // Recompute selling price if pricing changed OR benefits changed on an auto-priced product
      const shouldRecalculate =
        shouldApplyPricing ||
        (patch.applyBenefits &&
          (patch.cashbackState !== 'unchanged' || patch.referralState !== 'unchanged') &&
          !isProductManualPricing(nextProd));

      if (shouldRecalculate) {
        const breakdown = calculatePrice(
          {
            costUSD: preservedCostUSD > 0 ? preservedCostUSD : undefined,
            costEGP:
              preservedCostUSD > 0
                ? undefined
                : (nextProd.costPriceEGP && nextProd.costPriceEGP > 0 ? nextProd.costPriceEGP : undefined),
            gameId: origGame.id,
            productId: nextProd.id,
            customProfitMarginPercent: nextProd.profitMarginPercent,
            customCashbackPercent: nextProd.cashbackPercent,
            customReferralPercent: nextProd.partnerCommissionPercent,
            customReservePercent: nextProd.reservePercent,
            customDevelopmentPercent: nextProd.developmentPercent,
            customFixedCostEGP: nextProd.fixedCostPerOrder,
            isCashbackEnabled: nextProd.isCashbackEnabled,
            isReferralEnabled: nextProd.isReferralEnabled,
            dealerProfitMarginPercent: nextProd.dealerProfitMarginPercent,
            overrideGame: {
              cashbackEnabled: nextGameCashback,
              referralEnabled: nextGameReferral,
            },
          },
          pricingConfig
        );

        nextProd.calculatedPriceEGP = breakdown.finalSellingPriceEGP;
        nextProd.costPriceEGP = breakdown.costEGP > 0 ? breakdown.costEGP : nextProd.costPriceEGP;
        nextProd.firstOrderCostPriceEGP = breakdown.firstOrderCostPriceEGP;
        nextProd.dealerPriceEGP =
          nextProd.dealerCustomSellingPriceEGP && nextProd.dealerCustomSellingPriceEGP > 0
            ? nextProd.dealerCustomSellingPriceEGP
            : breakdown.dealerPriceEGP;
        nextProd.lastPricingRecalculationAt = now;
      }

      if (touched) {
        nextProd.updatedAt = now;
        updatedProductsCount++;
      }
      return nextProd;
    });

    return {
      ...origGame,
      ...(nextGameCashback !== undefined ? { cashbackEnabled: nextGameCashback } : {}),
      ...(nextGameReferral !== undefined ? { referralEnabled: nextGameReferral } : {}),
      products: nextProducts,
    };
  });

  return {
    nextTree,
    targetedGamesCount,
    updatedProductsCount,
    skippedManualPricingCount,
  };
}
