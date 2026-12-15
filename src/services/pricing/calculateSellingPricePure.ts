import type { PricingBreakdown, PricingConfig } from '../../types/pricing.types';
import type { GameProduct } from '../../types/topup.types';

export interface PurePricingFormulaParams {
  costUSD: number;
  costEGP: number;
  profitMarginPercent: number;
  fixedCostPerOrderEGP: number;
  cashbackPercentEffective: number;
  referralPercentEffective: number;
  reservePercentEffective: number;
  developmentPercentEffective: number;
  offersPercentEffective: number;
  dealerProfitMarginPercent?: number;
  config: PricingConfig;
}

/**
 * Pure selling price resolver:
 * S = [C * (1 + P) + F] / (1 - B)
 * Shared by PricingEngine (UI + server pricing) and BulkCatalogPricing (pure unit-testable engine).
 */
export function computeCentralPricingBreakdown(params: PurePricingFormulaParams): PricingBreakdown {
  const {
    costUSD,
    costEGP,
    profitMarginPercent,
    fixedCostPerOrderEGP,
    cashbackPercentEffective,
    referralPercentEffective,
    reservePercentEffective,
    developmentPercentEffective,
    offersPercentEffective,
    dealerProfitMarginPercent,
    config,
  } = params;

  const cashbackP = cashbackPercentEffective > 0 ? cashbackPercentEffective / 100 : 0;
  const referralP = referralPercentEffective > 0 ? referralPercentEffective / 100 : 0;
  const reserveP = reservePercentEffective > 0 ? reservePercentEffective / 100 : 0;
  const devP = developmentPercentEffective > 0 ? developmentPercentEffective / 100 : 0;
  const offersP = offersPercentEffective > 0 ? offersPercentEffective / 100 : 0;
  const totalBP = cashbackP + referralP + reserveP + devP + offersP;

  const pDecimal = profitMarginPercent / 100;
  const safeTotalBP = Math.min(0.40, Math.max(0, totalBP));
  const numerator = costEGP * (1 + pDecimal) + fixedCostPerOrderEGP;
  const denominator = Math.max(0.60, 1 - safeTotalBP);
  const rawS = numerator / denominator;

  const finalSellingPriceEGP = Math.round(rawS);
  const finalSellingPriceUSD = Math.round((finalSellingPriceEGP / config.rateUSD_EGP) * 100) / 100;

  const targetMarkupEGP = Math.round(costEGP * pDecimal * 100) / 100;
  const cashbackAmountEGP = Math.round(finalSellingPriceEGP * cashbackP * 100) / 100;
  const referralAmountEGP = Math.round(finalSellingPriceEGP * referralP * 100) / 100;
  const reserveAmountEGP = Math.round(finalSellingPriceEGP * reserveP * 100) / 100;
  const developmentAmountEGP = Math.round(finalSellingPriceEGP * devP * 100) / 100;
  const offersAmountEGP = Math.round(finalSellingPriceEGP * offersP * 100) / 100;
  const totalDeductionsEGP = Math.round(
    (cashbackAmountEGP + referralAmountEGP + reserveAmountEGP + developmentAmountEGP + offersAmountEGP) * 100
  ) / 100;

  const netRealizedCompanyProfitEGP = Math.round(
    (finalSellingPriceEGP - costEGP - fixedCostPerOrderEGP - totalDeductionsEGP) * 100
  ) / 100;
  const netProfitMarginPercent =
    finalSellingPriceEGP > 0
      ? Math.round((netRealizedCompanyProfitEGP / finalSellingPriceEGP) * 1000) / 10
      : 0;

  const firstOrderCostPriceEGP = Math.round(costEGP);
  const distributedSum = costEGP + fixedCostPerOrderEGP + totalDeductionsEGP + netRealizedCompanyProfitEGP;
  const isBalancedZeroLeakage = Math.abs(distributedSum - finalSellingPriceEGP) < 1.0;

  const dealerMargin = dealerProfitMarginPercent !== undefined ? dealerProfitMarginPercent : 3.5;
  const dealerPDecimal = dealerMargin / 100;
  const dealerNumerator = costEGP * (1 + dealerPDecimal) + fixedCostPerOrderEGP * 0.5;
  const dealerDenominator = Math.max(0.01, 1 - (cashbackP * 0.5 + referralP * 0.5));
  const dealerPriceEGP = Math.round(dealerNumerator / dealerDenominator);

  return {
    costUSD: Math.round(costUSD * 10000) / 10000,
    costEGP: Math.round(costEGP * 100) / 100,
    usdRateUsed: config.rateUSD_EGP,
    profitMarginPercent,
    targetMarkupEGP,
    fixedCostPerOrderEGP,
    benefitsPercentTotal: Math.round(totalBP * 1000) / 10,
    cashbackPercent: cashbackPercentEffective,
    cashbackAmountEGP,
    referralPercent: referralPercentEffective,
    referralAmountEGP,
    reservePercent: reservePercentEffective,
    reserveAmountEGP,
    developmentPercent: developmentPercentEffective,
    developmentAmountEGP,
    offersPercent: config.offersPercent,
    offersAmountEGP,
    totalDeductionsEGP,
    finalSellingPriceEGP,
    dealerPriceEGP,
    finalSellingPriceUSD,
    firstOrderCostPriceEGP,
    netRealizedCompanyProfitEGP,
    netProfitMarginPercent,
    isBalancedZeroLeakage,
  };
}

/**
 * Resolve effective points required per unit for wallet deduction & availability checks.
 * Auto-syncs from costUSD unless an explicit manual points override is saved.
 */
export function resolveProductPointsCost(
  prod: Pick<GameProduct, 'pointsCostPerUnit' | 'costUSD' | 'pointsCostManualOverride'>
): number {
  if (prod.pointsCostManualOverride) {
    return prod.pointsCostPerUnit && prod.pointsCostPerUnit > 0 ? prod.pointsCostPerUnit : 0;
  }
  if (prod.pointsCostPerUnit && prod.pointsCostPerUnit > 0) {
    return prod.pointsCostPerUnit;
  }
  return prod.costUSD && prod.costUSD > 0 ? prod.costUSD : 0;
}
