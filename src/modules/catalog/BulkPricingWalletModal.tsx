import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  Coins,
  Layers,
  Percent,
  Search,
  Sparkles,
  Square,
} from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { Button } from '../../components/common/Button';
import { JKRWallet } from '../../types/jkrWallet.types';
import { GameTreeItem } from '../../types/topup.types';
import { JKRProductWalletPrioritySelect } from './wallets/JKRProductWalletPrioritySelect';
import {
  BulkCatalogPatch,
  BulkScope,
  collectDescendantSectionIds,
  getScopeExclusionItems,
  previewBulkCatalogImpact,
} from '../../services/catalog/bulkCatalogPricing';

interface BulkPricingWalletModalProps {
  isOpen: boolean;
  onClose: () => void;
  scope: BulkScope | null;
  games: GameTreeItem[];
  jkrWallets: JKRWallet[];
  treeLabel: string;
  onApply: (scope: BulkScope, patch: BulkCatalogPatch) => Promise<void> | void;
}

const parseOptionalNumber = (raw: string): number | undefined => {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
};

export const BulkPricingWalletModal: React.FC<BulkPricingWalletModalProps> = ({
  isOpen,
  onClose,
  scope,
  games,
  jkrWallets,
  treeLabel,
  onApply,
}) => {
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [scopeSearch, setScopeSearch] = useState('');
  const [showExclusionList, setShowExclusionList] = useState(false);

  const [applyWallets, setApplyWallets] = useState(false);
  const [primaryWalletId, setPrimaryWalletId] = useState('');
  const [alternativeWalletIds, setAlternativeWalletIds] = useState<string[]>([]);

  const [applyBenefits, setApplyBenefits] = useState(false);
  const [cashbackState, setCashbackState] = useState<'unchanged' | 'enable' | 'disable'>('unchanged');
  const [referralState, setReferralState] = useState<'unchanged' | 'enable' | 'disable'>('unchanged');

  const [applyPricing, setApplyPricing] = useState(false);
  const [profitMarginText, setProfitMarginText] = useState('');
  const [cashbackText, setCashbackText] = useState('');
  const [referralText, setReferralText] = useState('');
  const [reserveText, setReserveText] = useState('');
  const [developmentText, setDevelopmentText] = useState('');
  const [fixedCostText, setFixedCostText] = useState('');
  const [skipManualPricingProducts, setSkipManualPricingProducts] = useState(true);

  const [error, setError] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setExcludedIds(new Set());
    setScopeSearch('');
    setShowExclusionList(false);
    setApplyWallets(false);
    setPrimaryWalletId(jkrWallets.find(w => w.type === 'SUB')?.id || '');
    setAlternativeWalletIds([]);
    setApplyBenefits(false);
    setCashbackState('unchanged');
    setReferralState('unchanged');
    setApplyPricing(false);
    setProfitMarginText('');
    setCashbackText('');
    setReferralText('');
    setReserveText('');
    setDevelopmentText('');
    setFixedCostText('');
    setSkipManualPricingProducts(true);
    setError('');
    setNeedsConfirm(false);
    setIsSubmitting(false);
  }, [isOpen, scope]);

  const scopeHeader = useMemo(() => {
    if (!scope) return { title: '', childLabel: 'عناصر' };
    if (scope.level === 'catalog') {
      return { title: `الكتالوج الكلي — ${treeLabel}`, childLabel: 'لعبة' };
    }
    const game = games.find(g => g.id === scope.gameId);
    if (scope.level === 'game') {
      return { title: `لعبة: ${game?.name || ''}`, childLabel: 'قسم' };
    }
    const sec = game?.sections.find(s => s.id === scope.sectionId);
    if (scope.level === 'section') {
      return { title: `${game?.name || ''} ← قسم: ${sec?.name || ''}`, childLabel: 'مجموعة / منتج' };
    }
    const grp = game?.groups?.find(gr => gr.id === scope.groupId);
    return {
      title: `${game?.name || ''} ← ${sec?.name || ''} ← مجموعة: ${grp?.name || ''}`,
      childLabel: 'منتج',
    };
  }, [scope, games, treeLabel]);

  const exclusionItems = useMemo(() => {
    if (!scope) return [];
    return getScopeExclusionItems(games, scope);
  }, [games, scope]);

  const filteredItems = useMemo(() => {
    const q = scopeSearch.trim().toLowerCase();
    if (!q) return exclusionItems;
    return exclusionItems.filter(
      item =>
        item.label.toLowerCase().includes(q) ||
        (item.sublabel && item.sublabel.toLowerCase().includes(q))
    );
  }, [exclusionItems, scopeSearch]);

  const excludedArray = useMemo(() => Array.from(excludedIds), [excludedIds]);

  const implicitlyExcludedIds = useMemo(() => {
    const implicit = new Set<string>();
    if (!scope || scope.level !== 'game' || excludedIds.size === 0) return implicit;
    const game = games.find(g => g.id === scope.gameId);
    const sections = game?.sections || [];
    for (const secId of excludedIds) {
      for (const descId of collectDescendantSectionIds(sections, secId)) {
        if (descId !== secId) implicit.add(descId);
      }
    }
    return implicit;
  }, [games, scope, excludedIds]);

  const impact = useMemo(() => {
    if (!scope) {
      return {
        targetedGamesCount: 0,
        targetedProductsCount: 0,
        skippedManualPricingCount: 0,
        affectedProductsCount: 0,
      };
    }
    return previewBulkCatalogImpact(games, scope, {
      excludedIds: excludedArray,
      applyWallets,
      applyBenefits,
      applyPricing,
      skipManualPricingProducts,
    });
  }, [games, scope, excludedArray, applyWallets, applyBenefits, applyPricing, skipManualPricingProducts]);

  if (!scope) return null;

  const subWallets = jkrWallets.filter(w => w.type === 'SUB');

  const toggleItem = (id: string) => {
    setNeedsConfirm(false);
    setExcludedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDecimalChange = (setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/,/g, '.');
    if (val === '' || /^\d*\.?\d*$/.test(val)) {
      setNeedsConfirm(false);
      setError('');
      setter(val);
    }
  };

  const buildPatch = (): BulkCatalogPatch => ({
    excludedIds: excludedArray,
    applyWallets,
    primaryWalletId,
    alternativeWalletIds,
    applyBenefits,
    cashbackState,
    referralState,
    applyPricing,
    profitMarginPercent: parseOptionalNumber(profitMarginText),
    cashbackPercent: parseOptionalNumber(cashbackText),
    partnerCommissionPercent: parseOptionalNumber(referralText),
    reservePercent: parseOptionalNumber(reserveText),
    developmentPercent: parseOptionalNumber(developmentText),
    fixedCostPerOrder: parseOptionalNumber(fixedCostText),
    skipManualPricingProducts,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError('');
    if (!applyWallets && !applyBenefits && !applyPricing) {
      setError('فعّل قسمًا واحدًا على الأقل (ربط المحافظ أو مزايا العميل أو نسب التسعير).');
      return;
    }
    if (applyWallets && !primaryWalletId.trim()) {
      setError('اختر المحفظة الأساسية أولاً عند تفعيل قسم ربط المحافظ.');
      return;
    }
    if (
      applyBenefits &&
      cashbackState === 'unchanged' &&
      referralState === 'unchanged' &&
      !applyWallets &&
      !applyPricing
    ) {
      setError('اختر تفعيل أو تعطيل الكاش باك أو الإحالة لتطبيقه.');
      return;
    }
    if (
      applyPricing &&
      [profitMarginText, cashbackText, referralText, reserveText, developmentText, fixedCostText].every(
        t => !t.trim()
      )
    ) {
      setError('أدخل نسبة تسعير أو مصروفًا واحدًا على الأقل في قسم التسعير.');
      return;
    }

    const isBroadScope = impact.targetedGamesCount > 1 || impact.affectedProductsCount > 20;
    if (isBroadScope && !needsConfirm) {
      setNeedsConfirm(true);
      return;
    }

    setIsSubmitting(true);
    try {
      await onApply(scope, buildPatch());
    } catch (err) {
      setNeedsConfirm(false);
      setError(err instanceof Error ? err.message : 'تعذر تطبيق التعديلات الجماعية.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const includedCount = Math.max(0, exclusionItems.length - excludedIds.size);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="⚙️ التعديل الجماعي للتسعير وربط المحافظ"
      subtitle={`${scopeHeader.title} (${treeLabel})`}
      maxWidth="2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-right text-xs">
        {/* Card 1: Scope & Exclusion */}
        <div className="p-3.5 rounded-2xl bg-gray-50 dark:bg-[#141417] border border-gray-200 dark:border-[#27272A] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-orange-500" />
              <div>
                <span className="font-black text-zinc-900 dark:text-zinc-100 block">
                  نطاق التحديد والاستثناء
                </span>
                <span className="text-[11px] text-zinc-500">
                  {excludedIds.size === 0
                    ? `تطبيق على الكل (${exclusionItems.length} ${scopeHeader.childLabel} · ${impact.targetedProductsCount} منتج)`
                    : `محدد: ${includedCount} من ${exclusionItems.length} ${scopeHeader.childLabel} · مستثنى: ${excludedIds.size}`}
                </span>
              </div>
            </div>
            {exclusionItems.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowExclusionList(prev => !prev)}
              >
                {showExclusionList ? 'إخفاء قائمة التحديد/الاستثناء' : 'تحديد / استثناء عناصر'}
              </Button>
            )}
          </div>

          {showExclusionList && exclusionItems.length > 0 && (
            <div className="pt-2 border-t border-gray-200 dark:border-[#27272A] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute right-2.5 top-2.5" />
                  <input
                    type="text"
                    value={scopeSearch}
                    onChange={e => setScopeSearch(e.target.value)}
                    placeholder="ابحث للاستثناء أو التحديد..."
                    className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] pr-8 pl-3 py-1.5 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    icon={<CheckSquare className="w-3.5 h-3.5 text-emerald-500" />}
                    onClick={() => {
                      setNeedsConfirm(false);
                      setExcludedIds(new Set());
                    }}
                  >
                    تحديد الكل
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    icon={<Square className="w-3.5 h-3.5 text-zinc-400" />}
                    onClick={() => {
                      setNeedsConfirm(false);
                      setExcludedIds(new Set(exclusionItems.map(i => i.id)));
                    }}
                  >
                    إلغاء الكل
                  </Button>
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-1">
                {filteredItems.map(item => {
                  const isExcludedByParent = implicitlyExcludedIds.has(item.id);
                  const checked = !excludedIds.has(item.id) && !isExcludedByParent;
                  return (
                    <label
                      key={item.id}
                      className={`flex items-center justify-between gap-2 p-2 rounded-xl border select-none transition-colors ${
                        isExcludedByParent ? 'cursor-not-allowed' : 'cursor-pointer'
                      } ${
                        checked
                          ? 'bg-white dark:bg-[#18181B] border-orange-500/30'
                          : 'bg-gray-100/70 dark:bg-zinc-900/40 border-gray-200 dark:border-zinc-800 opacity-60'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isExcludedByParent}
                          onChange={() => toggleItem(item.id)}
                          className="w-4 h-4 accent-orange-500 shrink-0"
                        />
                        <span className="truncate font-bold text-zinc-900 dark:text-zinc-100">
                          {item.label}
                        </span>
                      </span>
                      <span className="text-[10px] text-zinc-400 shrink-0 font-mono">
                        {isExcludedByParent
                          ? 'مستثنى تبعًا للأب'
                          : `${item.sublabel ? `${item.sublabel} · ` : ''}${item.kind === 'product' ? 'منتج' : `${item.productCount} منتج`}`}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Card 2: Wallet Binding */}
        <div className="p-3.5 rounded-2xl bg-gray-50 dark:bg-[#141417] border border-gray-200 dark:border-[#27272A] space-y-3">
          <label className="flex items-center gap-2 cursor-pointer font-black text-zinc-900 dark:text-zinc-100 select-none">
            <input
              type="checkbox"
              checked={applyWallets}
              onChange={e => {
                setNeedsConfirm(false);
                setApplyWallets(e.target.checked);
              }}
              className="w-4 h-4 accent-orange-500"
            />
            <Coins className="w-4 h-4 text-orange-500" />
            <span>تعديل ربط المحافظ وأولويات الاستهلاك</span>
          </label>

          {applyWallets && (
            <JKRProductWalletPrioritySelect
              subWallets={subWallets}
              primaryWalletId={primaryWalletId}
              onPrimaryWalletChange={id => {
                setNeedsConfirm(false);
                setError('');
                setPrimaryWalletId(id);
                if (id) {
                  setAlternativeWalletIds(prev => prev.filter(altId => altId !== id));
                }
              }}
              alternativeWalletIds={alternativeWalletIds}
              onAlternativeWalletsChange={ids => {
                setNeedsConfirm(false);
                setAlternativeWalletIds(ids);
              }}
              hidePointsInput={true}
            />
          )}
        </div>

        {/* Card 3: Customer Benefits */}
        <div className="p-3.5 rounded-2xl bg-gray-50 dark:bg-[#141417] border border-gray-200 dark:border-[#27272A] space-y-3">
          <label className="flex items-center gap-2 cursor-pointer font-black text-zinc-900 dark:text-zinc-100 select-none">
            <input
              type="checkbox"
              checked={applyBenefits}
              onChange={e => {
                setNeedsConfirm(false);
                setApplyBenefits(e.target.checked);
              }}
              className="w-4 h-4 accent-orange-500"
            />
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>تعديل إعدادات الكاش باك والإحالة</span>
          </label>

          {applyBenefits && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-2.5 rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] space-y-1.5">
                <span className="font-bold text-zinc-800 dark:text-zinc-200 block">
                  الكاش باك للمنتجات المستهدفة
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['unchanged', 'بدون تغيير'],
                    ['enable', '💰 تفعيل'],
                    ['disable', '🚫 تعطيل'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setNeedsConfirm(false);
                        setCashbackState(val);
                      }}
                      className={`py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        cashbackState === val
                          ? 'bg-orange-500 text-white'
                          : 'bg-gray-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] space-y-1.5">
                <span className="font-bold text-zinc-800 dark:text-zinc-200 block">
                  الإحالة للمنتجات المستهدفة
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['unchanged', 'بدون تغيير'],
                    ['enable', '🤝 تفعيل'],
                    ['disable', '🚫 تعطيل'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setNeedsConfirm(false);
                        setReferralState(val);
                      }}
                      className={`py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                        referralState === val
                          ? 'bg-orange-500 text-white'
                          : 'bg-gray-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Card 4: Pricing Margins & Deductions */}
        <div className="p-3.5 rounded-2xl bg-gray-50 dark:bg-[#141417] border border-gray-200 dark:border-[#27272A] space-y-3">
          <label className="flex items-center gap-2 cursor-pointer font-black text-zinc-900 dark:text-zinc-100 select-none">
            <input
              type="checkbox"
              checked={applyPricing}
              onChange={e => {
                setNeedsConfirm(false);
                setApplyPricing(e.target.checked);
              }}
              className="w-4 h-4 accent-orange-500"
            />
            <Percent className="w-4 h-4 text-orange-500" />
            <span>تعديل نسب التسعير المركزي والمصروف الثابت</span>
          </label>

          {applyPricing && (
            <div className="space-y-3">
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-[11px]">
                التكلفة الحالية بالدولار (USD) لكل منتج محمية ولن يتم تعديلها. أي حقل يُترك فارغًا سيحتفظ بقيمته الحالية.
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    هامش الربح (P %)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={profitMarginText}
                      onChange={handleDecimalChange(setProfitMarginText)}
                      placeholder="اتركه فارغًا لعدم التغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">%</span>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    % CashBack
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={cashbackText}
                      onChange={handleDecimalChange(setCashbackText)}
                      placeholder="فارغ = بدون تغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">%</span>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    % Referral
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={referralText}
                      onChange={handleDecimalChange(setReferralText)}
                      placeholder="فارغ = بدون تغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">%</span>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    % Reserve (الاحتياطي)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={reserveText}
                      onChange={handleDecimalChange(setReserveText)}
                      placeholder="فارغ = بدون تغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">%</span>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    % Development (التطوير)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={developmentText}
                      onChange={handleDecimalChange(setDevelopmentText)}
                      placeholder="فارغ = بدون تغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-gray-200 dark:border-[#27272A] p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">%</span>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-orange-500 mb-1">
                    المصروف الثابت للباقة (F جنيه)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={fixedCostText}
                      onChange={handleDecimalChange(setFixedCostText)}
                      placeholder="فارغ = بدون تغيير"
                      className="w-full rounded-xl bg-white dark:bg-[#18181B] border border-orange-500/40 p-2 pl-7 font-mono font-bold text-zinc-900 dark:text-zinc-100 outline-none focus:border-orange-500"
                    />
                    <span className="absolute left-2.5 top-2 text-zinc-400 font-bold pointer-events-none">ج</span>
                  </div>
                </div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] font-bold text-zinc-700 dark:text-zinc-300 pt-1">
                <input
                  type="checkbox"
                  checked={skipManualPricingProducts}
                  onChange={e => {
                    setNeedsConfirm(false);
                    setSkipManualPricingProducts(e.target.checked);
                  }}
                  className="w-4 h-4 accent-orange-500"
                />
                <span>
                  تخطي المنتجات المضبوطة على التسعير اليدوي المخصص (عند تعديل نسب التسعير فقط)
                </span>
              </label>
            </div>
          )}
        </div>

        {/* Impact Summary */}
        <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-orange-600 dark:text-orange-400">
            سيتم تطبيق التعديلات على {impact.targetedGamesCount} لعبة / {impact.affectedProductsCount} منتج
          </span>
          {impact.skippedManualPricingCount > 0 && (
            <span className="text-[11px] text-zinc-500 font-bold">
              (تخطي تسعير {impact.skippedManualPricingCount} منتج يدوي)
            </span>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 font-bold"
          >
            {error}
          </div>
        )}

        {needsConfirm && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-600 dark:text-amber-300 flex items-center gap-2 font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              تأكيد التطبيق الكلي: سيتم تحديث {impact.affectedProductsCount} منتج عبر {impact.targetedGamesCount} لعبة وحفظ الشجرة فورًا. اضغط «تأكيد التطبيق الآن» للمتابعة.
            </span>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-gray-100 dark:border-[#27272A]">
          <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
            إلغاء
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
            disabled={isSubmitting || impact.affectedProductsCount === 0}
          >
            {isSubmitting
              ? 'جاري الحفظ وتأكيد قاعدة البيانات...'
              : needsConfirm
                ? 'تأكيد التطبيق الآن'
                : 'حفظ وتطبيق التعديل الجماعي'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
