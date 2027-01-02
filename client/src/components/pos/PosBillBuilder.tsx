import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cryptoRandomHex, cryptoRandomPrefixedId } from '../../utils/cryptoRandom.ts';
import { resolvePosWalletSplitCapability } from '../../services/capabilitiesService.ts';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calculator,
  CheckCircle2,
  Clock,
  Coffee,
  Eye,
  Gamepad2,
  Home,
  LayoutGrid,
  Monitor,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
  Tv,
  User,
  Users,
  UtensilsCrossed,
  Wallet,
  WifiOff,
} from 'lucide-react';
import {
  POS_PRICING_RULES,
  POS_SETUPS,
  type BookingRecord,
  type GameSession,
  type PosBill,
  type PosBillCreateInput,
  type PosBillFoodLineInput,
  type PosFoodItem,
  type PosPaymentMode,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetup,
  type PosSetupCategory,
  type TopupWalletMemberInput,
  type WalletMemberPass,
  type WalletTopupMutationResult,
  type WalletTransactionRecord,
} from '@rd-dashboard/shared';
import { calculatePosBillPricing } from '../../utils/posPricing.ts';
import {
  buildPosSelectionSummary,
  getDefaultPosSelectionState,
  resolveNextStageOnContinue,
  resolvePreviousStageOnBack,
  type PosBuilderStage,
} from '../../utils/posSelectionModel.ts';
import {
  buildPosAllProductCategorySections,
  buildPosSidebarCategoriesForProducts,
  DEFAULT_POS_SIDEBAR_CATEGORY,
  getFoodItemsForPosCategory,
  type PosSidebarCategoryId,
} from '../../utils/posCategoryModel.ts';
import {
  buildPosGamingProductCatalog,
  convertGamingProductQuantitiesToBillLines,
  formatPosGamingDurationCompact,
  getPosGamingProductsForCategory,
  getPosGamingVariantTabsForCategory,
  groupPosGamingProductsByPlayerCount,
  resolvePosGamingVariantLabel,
  type PosGamingProductSku,
} from '../../utils/posGamingProducts.ts';
import {
  isTwoHourDurationAllowedForCategory,
  resolveEffectiveDurationOptions,
} from '../../utils/gamingRatesModel.ts';
import {
  recordPosPrintAttempt,
  shouldAutoPrintPosBill,
  type PosPrintJobRecord,
} from '../../utils/posPrintJobStore.ts';
import {
  createPosBill,
  PosApiError,
  retryUnresolvedOperation,
} from '../../services/posApi.ts';
import { topupDigitalWalletMember, fetchDigitalWalletMemberProfile } from '../../services/walletApi.ts';
import {
  hydrateFoodItemsWithMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';
import { computeProjectedWalletSummary } from '../../utils/posMemberWalletModel.ts';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import { PosGamingProductCard } from './PosGamingProductCard.tsx';
import { PosInlineMemberControl } from './PosInlineMemberControl.tsx';
import { PosMemberWalletActivity } from './PosMemberWalletActivity.tsx';
import type { FixedTimeSelectedSetup } from './PosFixedTimeSelector.tsx';
import {
  deriveSplitAfterCashChange,
  deriveSplitAfterUpiChange,
  deriveSplitAfterWalletChange,
  parsePaymentSplitState,
  PosPaymentSplitPanel,
  reconcileSplitStringsOnTotalChange,
} from './PosPaymentSplitPanel.tsx';
import { WalletAmountNumpadModal } from '../wallet/WalletAmountNumpadModal.tsx';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import '../../styles/food-catalogue.css';

function isConfiguredFoodPrice(priceInr: number | null | undefined): priceInr is number {
  return typeof priceInr === 'number' && Number.isSafeInteger(priceInr) && priceInr > 0;
}

function generateDraftMutationId(): string {
  return cryptoRandomPrefixedId('posbill');
}

function PosSidebarCategoryIcon({ id }: { readonly id: PosSidebarCategoryId }) {
  switch (id) {
    case 'all':
      return <LayoutGrid size={18} strokeWidth={2.2} />;
    case '32_ps4':
    case '50_ps4':
      return <Gamepad2 size={18} strokeWidth={2.1} />;
    case '50_ps5':
    case '65_ps5':
      return <Tv size={18} strokeWidth={2.1} />;
    case 'regular_pc':
    case 'pro_pc':
      return <Monitor size={18} strokeWidth={2.1} />;
    case 'food_items':
      return <UtensilsCrossed size={18} strokeWidth={2.1} />;
    case 'milkshakes_beverages':
      return <Coffee size={18} strokeWidth={2.1} />;
  }
}

export interface PosBillBuilderProps {
  readonly pricingMatrix: PosPricingMatrixResponse | null;
  readonly pricingLoading: boolean;
  readonly pricingError: string | null;
  readonly onRetryPricing: () => void;
  readonly onBillCreated: (bill: PosBill) => void;
  readonly onViewBill?: (bill: PosBill) => void;
  readonly onOpenAllBills?: () => void;
  readonly onBackToPosHome?: () => void;
  readonly onUnresolvedCreate: () => void;
  readonly onOpenFoodCounter?: () => void;
  readonly onManageMenu?: () => void;
  readonly onManageRates?: () => void;
  readonly previewMembers?: readonly WalletMemberPass[];
  readonly previewMemberTransactions?: readonly WalletTransactionRecord[];
  readonly walletSplitSupported?: boolean;
  readonly preselectedMember?: WalletMemberPass | null;
  readonly onConsumePreselectedMember?: () => void;
  readonly onTopupMember?: (input: TopupWalletMemberInput) => Promise<WalletTopupMutationResult>;
  readonly onOpenWalletProfile?: (member: WalletMemberPass) => void;
  readonly onCreateBillOverride?: (input: PosBillCreateInput) => Promise<PosBill>;
  readonly onAutoPrintOverride?: (bill: PosBill, isReprint: boolean) => Promise<{ printedDirect: boolean; message: string }>;
  // Optional legacy session props kept for caller compatibility (unused inside POS bill builder)
  readonly sessions?: readonly GameSession[];
  readonly bookings?: readonly BookingRecord[];
  readonly nowMs?: number;
  readonly sessionsLoaded?: boolean;
  readonly onStartSessionOverride?: (payload: {
    readonly setups: readonly FixedTimeSelectedSetup[];
    readonly durationMinutes: number;
    readonly preOrderFoodItems: readonly {
      readonly foodItem: PosFoodItem;
      readonly quantity: number;
    }[];
    readonly customerName: string;
    readonly customerPhone: string;
    readonly memberId: string | null;
    readonly memberCode: string | null;
  }) => Promise<{ tokenDisplay: string; sessionCount: number }>;
  readonly onViewLiveSessions?: () => void;
}

export function buildAuthoritativePricingMaps(matrix: PosPricingMatrixResponse | null): {
  setups: PosSetup[];
  rulesBySetupAndPlayers: Map<string, PosPricingRule>;
  rulesByCategoryAndPlayers: Map<string, PosPricingRule>;
  rulesList: PosPricingRule[];
  foodItems: PosFoodItem[];
} {
  if (!matrix || matrix.rules.length === 0) {
    const fallbackFood = (matrix?.foodItems ?? []).filter(
      (f) => f.isActive !== false && f.categoryIsActive !== false,
    );
    return {
      setups: [],
      rulesBySetupAndPlayers: new Map(),
      rulesByCategoryAndPlayers: new Map(),
      rulesList: [],
      foodItems: fallbackFood,
    };
  }

  const setups: PosSetup[] = matrix.setups.length > 0
    ? matrix.setups
        .filter((s) => s.isActive)
        .map((s) => ({
          id: s.id,
          code: s.setupCode,
          name: s.displayName,
          category: s.category,
          categoryLabel: s.categoryLabel,
          platform: s.platform,
          maxPlayers: s.maxPlayers,
          sortOrder: s.sortOrder,
        }))
    : [...POS_SETUPS];

  const rulesBySetupAndPlayers = new Map<string, PosPricingRule>();
  const rulesByCategoryAndPlayers = new Map<string, PosPricingRule>();
  const allRulesList: PosPricingRule[] = [];
  for (const r of matrix.rules) {
    const allow2h = isTwoHourDurationAllowedForCategory(r.category);
    const durationOptions = resolveEffectiveDurationOptions({
      category: r.category,
      hourlyRateInr: r.hourlyRateInr,
      extensionRate30mInr: r.extensionRateInr,
      twoHourRateInr: allow2h ? r.twoHourRateInr : undefined,
      durationOptions: r.durationOptions,
    });
    const ruleObj: PosPricingRule = {
      id: r.id,
      category: r.category,
      categoryLabel: r.categoryLabel,
      setupId: r.setupId ?? null,
      setupCode: r.setupCode ?? null,
      isActive: r.isActive,
      playerCount: r.playerCount,
      hourlyRateInr: r.hourlyRateInr,
      extensionRate30mInr: r.extensionRateInr,
      ...(allow2h && typeof r.twoHourRateInr === 'number' && r.twoHourRateInr >= 0
        ? { twoHourRateInr: r.twoHourRateInr }
        : {}),
      durationOptions,
      currency: 'INR',
    };
    allRulesList.push(ruleObj);
    if (r.isActive) {
      if (r.setupId) {
        rulesBySetupAndPlayers.set(`${r.setupId}::${r.playerCount}`, ruleObj);
      }
      if (!rulesByCategoryAndPlayers.has(`${r.category}::${r.playerCount}`) || !r.setupId) {
        rulesByCategoryAndPlayers.set(`${r.category}::${r.playerCount}`, ruleObj);
      }
    }
  }

  const foodItems: PosFoodItem[] = (matrix.foodItems ?? []).filter(
    (f) => f.isActive !== false && f.categoryIsActive !== false,
  );

  return {
    setups,
    rulesBySetupAndPlayers,
    rulesByCategoryAndPlayers,
    rulesList: allRulesList,
    foodItems,
  };
}

export function PosBillBuilder({
  pricingMatrix,
  pricingLoading,
  pricingError,
  onRetryPricing,
  onBillCreated,
  onViewBill,
  onOpenAllBills,
  onBackToPosHome,
  onUnresolvedCreate,
  onManageMenu,
  onManageRates,
  previewMembers,
  previewMemberTransactions,
  walletSplitSupported = false,
  preselectedMember,
  onConsumePreselectedMember,
  onTopupMember,
  onCreateBillOverride,
  onAutoPrintOverride,
}: PosBillBuilderProps) {
  const initialDefaults = useMemo(() => getDefaultPosSelectionState(), []);
  const [builderStage, setBuilderStage] = useState<PosBuilderStage>(initialDefaults.stage);
  const [activeCategoryId, setActiveCategoryId] = useState<PosSidebarCategoryId>(
    DEFAULT_POS_SIDEBAR_CATEGORY,
  );
  const [selectedModelsByCategory, setSelectedModelsByCategory] = useState<
    Partial<Record<PosSetupCategory, string>>
  >({
    '65_ps5': '65-A',
    '50_ps5': '50-A',
    '50_ps4': '50-C',
  });

  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [selectedMember, setSelectedMember] = useState<WalletMemberPass | null>(null);
  const [topupModalOpen, setTopupModalOpen] = useState<boolean>(false);
  const [selectedGamingProducts, setSelectedGamingProducts] = useState<Record<string, number>>({});
  const [selectedFoods, setSelectedFoods] = useState<Record<string, number>>({});
  const [mediaVersion, setMediaVersion] = useState<number>(0);

  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('FULL_UPI');
  const [cashAmountStr, setCashAmountStr] = useState<string>('0');
  const [upiAmountStr, setUpiAmountStr] = useState<string>('0');
  const [walletAmountStr, setWalletAmountStr] = useState<string>('0');
  const [referenceNote, setReferenceNote] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdBill, setCreatedBill] = useState<PosBill | null>(null);
  const [settledWalletBalance, setSettledWalletBalance] = useState<{
    readonly memberCode: string;
    readonly previousInr: number;
    readonly appliedInr: number;
    readonly remainingInr: number;
    readonly confirmedFromBackend: boolean;
  } | null>(null);
  const [createdBillPrintJob, setCreatedBillPrintJob] = useState<PosPrintJobRecord | null>(null);
  const [printStatus, setPrintStatus] = useState<{ type: 'ok' | 'pending' | 'error'; text: string } | null>(null);
  const [isPrintingReceipt, setIsPrintingReceipt] = useState<boolean>(false);
  const [unresolvedNotice, setUnresolvedNotice] = useState<{ mutationId: string; message: string } | null>(null);
  const [isRetryingUnresolved, setIsRetryingUnresolved] = useState<boolean>(false);

  const draftMutationIdRef = useRef<string>(generateDraftMutationId());
  const submitLockRef = useRef<boolean>(false);
  const autoPrintedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return subscribeFoodCatalogChanged(() => {
      setMediaVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.scrollTo({ top: 0, behavior: 'auto' });
    const mainEl = document.querySelector('main.layout-content, .layout-main');
    if (mainEl && typeof mainEl.scrollTo === 'function') {
      mainEl.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [builderStage]);

  const {
    setups,
    rulesBySetupAndPlayers,
    rulesByCategoryAndPlayers,
    rulesList,
    foodItems: rawFoodCatalog,
  } = useMemo(() => buildAuthoritativePricingMaps(pricingMatrix), [pricingMatrix]);

  const displaySetups = setups.length > 0 ? setups : POS_SETUPS;
  const displayRules = rulesList.length > 0 ? rulesList : POS_PRICING_RULES;

  const foodCatalog = useMemo(
    () => hydrateFoodItemsWithMedia(rawFoodCatalog),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawFoodCatalog, mediaVersion],
  );

  const gamingProductCatalog = useMemo(
    () => buildPosGamingProductCatalog(displaySetups, displayRules),
    [displaySetups, displayRules],
  );

  const sidebarCategories = useMemo(
    () =>
      buildPosSidebarCategoriesForProducts(
        gamingProductCatalog,
        foodCatalog,
        selectedGamingProducts,
        selectedFoods,
      ),
    [gamingProductCatalog, foodCatalog, selectedGamingProducts, selectedFoods],
  );

  const activeCategoryDef = useMemo(
    () => sidebarCategories.find((c) => c.id === activeCategoryId) ?? sidebarCategories[0],
    [sidebarCategories, activeCategoryId],
  );

  const activeVariantTabs = useMemo(() => {
    if (activeCategoryDef.kind !== 'GAMING' || !activeCategoryDef.setupCategory) return [];
    return getPosGamingVariantTabsForCategory(activeCategoryDef.setupCategory);
  }, [activeCategoryDef]);

  const activeModelId = useMemo(() => {
    if (activeVariantTabs.length === 0 || !activeCategoryDef.setupCategory) return null;
    const saved = selectedModelsByCategory[activeCategoryDef.setupCategory];
    if (saved && activeVariantTabs.some((t) => t.setupId === saved)) {
      return saved;
    }
    return activeVariantTabs[0].setupId;
  }, [activeVariantTabs, activeCategoryDef, selectedModelsByCategory]);

  const modelCartCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (activeVariantTabs.length === 0 || !activeCategoryDef.setupCategory) return counts;
    for (const p of gamingProductCatalog) {
      if (p.category !== activeCategoryDef.setupCategory || !p.modelId) continue;
      const qty = Math.max(0, Math.trunc(selectedGamingProducts[p.sku] ?? 0));
      if (qty > 0) {
        counts[p.modelId] = (counts[p.modelId] ?? 0) + qty;
      }
    }
    return counts;
  }, [activeVariantTabs, activeCategoryDef, gamingProductCatalog, selectedGamingProducts]);

  const activeCategoryGamingProducts = useMemo(() => {
    if (activeCategoryDef.kind !== 'GAMING' || !activeCategoryDef.setupCategory) return [];
    return getPosGamingProductsForCategory(
      gamingProductCatalog,
      activeCategoryDef.setupCategory,
      activeModelId,
    );
  }, [gamingProductCatalog, activeCategoryDef, activeModelId]);

  const activeCategoryFoods = useMemo(
    () => getFoodItemsForPosCategory(foodCatalog, activeCategoryId),
    [foodCatalog, activeCategoryId],
  );

  const allCategorySections = useMemo(
    () => buildPosAllProductCategorySections(gamingProductCatalog, foodCatalog, ''),
    [gamingProductCatalog, foodCatalog],
  );

  const hasAuthoritativePricing =
    !pricingLoading && !pricingError && setups.length > 0 && rulesBySetupAndPlayers.size > 0;

  const pricingCalculation = useMemo(() => {
    if (!hasAuthoritativePricing) return null;
    const lineInputs = convertGamingProductQuantitiesToBillLines(
      selectedGamingProducts,
      gamingProductCatalog,
    );
    const foodEntries = Object.entries(selectedFoods).filter(([, qty]) => qty > 0);
    if (lineInputs.length === 0 && foodEntries.length === 0) return null;

    const perSetupRules: PosPricingRule[] = [];
    for (const lineInput of lineInputs) {
      const rule =
        rulesBySetupAndPlayers.get(`${lineInput.setupId}::${lineInput.playerCount}`)
        ?? (lineInput.category
          ? rulesByCategoryAndPlayers.get(`${lineInput.category}::${lineInput.playerCount}`)
          : undefined);
      if (!rule) {
        return {
          error: `No authoritative server pricing rule found for ${lineInput.category ?? lineInput.setupId} (${lineInput.playerCount}P).`,
          result: null,
        };
      }
      perSetupRules.push(rule);
    }

    const foodInputs: PosBillFoodLineInput[] = foodEntries.map(([foodItemId, quantity]) => ({
      foodItemId,
      quantity,
    }));

    try {
      const distinctRules: PosPricingRule[] = [];
      const seenRuleKeys = new Set<string>();
      for (const r of perSetupRules) {
        const k = `${r.setupId ?? r.category}::${r.playerCount}`;
        if (!seenRuleKeys.has(k)) {
          seenRuleKeys.add(k);
          distinctRules.push(r);
        }
      }
      const result = calculatePosBillPricing(
        lineInputs,
        distinctRules,
        setups,
        foodInputs,
        foodCatalog,
      );
      return { error: null, result };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Unable to compute POS bill totals.',
        result: null,
      };
    }
  }, [
    hasAuthoritativePricing,
    selectedGamingProducts,
    gamingProductCatalog,
    selectedFoods,
    rulesBySetupAndPlayers,
    rulesByCategoryAndPlayers,
    setups,
    foodCatalog,
  ]);

  const calculatedPricing = pricingCalculation?.result ?? null;
  const selectionSummary = useMemo(
    () => buildPosSelectionSummary(calculatedPricing),
    [calculatedPricing],
  );
  const { isAdmin } = useVerifiedAccountRole();
  const allowMemberWalletControls = isAdmin || Boolean(previewMembers);
  const totalBillAmountInr = selectionSummary.totalBillInr;
  const isWalletPaymentEnabled =
    allowMemberWalletControls &&
    resolvePosWalletSplitCapability({
      allowPrototypeWalletSplit: walletSplitSupported,
    });

  useEffect(() => {
    if (!preselectedMember) return;
    setSelectedMember(preselectedMember);
    setCustomerName(preselectedMember.fullName);
    setCustomerPhone(preselectedMember.phone || '');
    // Do not auto-select Wallet + Split on member selection; staff chooses payment mode explicitly.
    onConsumePreselectedMember?.();
  }, [preselectedMember, onConsumePreselectedMember]);

  useEffect(() => {
    if (!previewMembers || !selectedMember) return;
    const latest = previewMembers.find((m) => m.id === selectedMember.id);
    if (latest && (latest.balanceInr !== selectedMember.balanceInr || latest.status !== selectedMember.status)) {
      setSelectedMember(latest);
    }
  }, [previewMembers, selectedMember]);

  useEffect(() => {
    if (!selectionSummary.hasSelection && !createdBill && builderStage !== 'select') {
      setBuilderStage('select');
    }
  }, [selectionSummary.hasSelection, createdBill, builderStage]);

  useEffect(() => {
    const next = reconcileSplitStringsOnTotalChange(
      totalBillAmountInr,
      paymentMode,
      cashAmountStr,
      walletAmountStr,
      selectedMember?.balanceInr,
    );
    setCashAmountStr(next.cashStr);
    setUpiAmountStr(next.upiStr);
    setWalletAmountStr(next.walletStr ?? '0');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalBillAmountInr, paymentMode]);

  const parsedPayment = useMemo(
    () =>
      parsePaymentSplitState(
        totalBillAmountInr,
        paymentMode,
        cashAmountStr,
        upiAmountStr,
        walletAmountStr,
        selectedMember?.balanceInr,
        selectedMember,
      ),
    [totalBillAmountInr, paymentMode, cashAmountStr, upiAmountStr, walletAmountStr, selectedMember],
  );

  const offlineBlocksSelectedPayment =
    isOffline
    && (
      paymentMode === 'FULL_UPI'
      || paymentMode === 'FULL_WALLET'
      || paymentMode === 'PARTIAL_WALLET'
      || parsedPayment.upiAmountInr > 0
      || parsedPayment.walletAmountInr > 0
    );

  const resetDraftLockAndMutationId = () => {
    if (!unresolvedNotice) {
      draftMutationIdRef.current = generateDraftMutationId();
    }
  };

  const setGamingProductQuantity = (product: PosGamingProductSku, nextQuantity: number) => {
    if (!hasAuthoritativePricing && nextQuantity > 0) return;
    setSubmitError(null);
    setCreatedBill(null);
    setCreatedBillPrintJob(null);
    setPrintStatus(null);
    resetDraftLockAndMutationId();
    setSelectedGamingProducts((prev) => {
      if (nextQuantity <= 0) {
        if (!(product.sku in prev)) return prev;
        const copy = { ...prev };
        delete copy[product.sku];
        return copy;
      }
      return {
        ...prev,
        [product.sku]: Math.min(100, Math.trunc(nextQuantity)),
      };
    });
  };

  const handleSelectMember = (member: WalletMemberPass | null) => {
    const prevMember = selectedMember;
    setSelectedMember(member);
    resetDraftLockAndMutationId();
    if (member) {
      if (!customerName.trim() || (prevMember && customerName.trim() === prevMember.fullName)) {
        setCustomerName(member.fullName);
      }
      if ((!customerPhone.trim() || (prevMember && customerPhone.trim() === prevMember.phone)) && member.phone) {
        setCustomerPhone(member.phone);
      }
    } else {
      if (paymentMode === 'FULL_WALLET' || paymentMode === 'PARTIAL_WALLET') {
        setPaymentMode('FULL_UPI');
        setWalletAmountStr('0');
      }
      if (prevMember) {
        if (customerName.trim() === prevMember.fullName) {
          setCustomerName('');
        }
        if (customerPhone.trim() === prevMember.phone) {
          setCustomerPhone('');
        }
      }
    }
  };

  const clearWholeDraft = () => {
    setSelectedGamingProducts({});
    setSelectedFoods({});
    setCustomerName('');
    setCustomerPhone('');
    setSelectedMember(null);
    setSettledWalletBalance(null);
    setPaymentMode('FULL_UPI');
    setCashAmountStr('0');
    setUpiAmountStr('0');
    setWalletAmountStr('0');
    setReferenceNote('');
    setSubmitError(null);
    setCreatedBill(null);
    setCreatedBillPrintJob(null);
    setPrintStatus(null);
    setUnresolvedNotice(null);
    setBuilderStage('select');
    setActiveCategoryId(DEFAULT_POS_SIDEBAR_CATEGORY);
    draftMutationIdRef.current = generateDraftMutationId();
  };

  const setFoodQuantity = (food: PosFoodItem, nextQuantity: number) => {
    if (!isConfiguredFoodPrice(food.priceInr) && nextQuantity > 0) {
      return;
    }
    setSubmitError(null);
    setCreatedBill(null);
    setCreatedBillPrintJob(null);
    setPrintStatus(null);
    resetDraftLockAndMutationId();
    setSelectedFoods((prev) => {
      if (nextQuantity <= 0) {
        if (!(food.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[food.id];
        return copy;
      }
      return {
        ...prev,
        [food.id]: Math.min(100, nextQuantity),
      };
    });
  };

  const handlePaymentModeChange = (nextMode: PosPaymentMode) => {
    if (!isWalletPaymentEnabled && (nextMode === 'FULL_WALLET' || nextMode === 'PARTIAL_WALLET')) {
      return;
    }
    setSubmitError(null);
    resetDraftLockAndMutationId();
    setPaymentMode(nextMode);
    const nextStrings = reconcileSplitStringsOnTotalChange(
      totalBillAmountInr,
      nextMode,
      cashAmountStr,
      walletAmountStr,
      selectedMember?.balanceInr,
    );
    setCashAmountStr(nextStrings.cashStr);
    setUpiAmountStr(nextStrings.upiStr);
    setWalletAmountStr(nextStrings.walletStr ?? '0');
  };

  const handleCashInputChange = (nextCash: string) => {
    setSubmitError(null);
    resetDraftLockAndMutationId();
    const balanced = deriveSplitAfterCashChange(
      totalBillAmountInr,
      nextCash,
      upiAmountStr,
      paymentMode === 'PARTIAL_WALLET' ? walletAmountStr : '0',
    );
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const handleUpiInputChange = (nextUpi: string) => {
    setSubmitError(null);
    resetDraftLockAndMutationId();
    const balanced = deriveSplitAfterUpiChange(
      totalBillAmountInr,
      nextUpi,
      cashAmountStr,
      paymentMode === 'PARTIAL_WALLET' ? walletAmountStr : '0',
    );
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const handleWalletInputChange = (nextWallet: string) => {
    setSubmitError(null);
    resetDraftLockAndMutationId();
    const balanced = deriveSplitAfterWalletChange(
      totalBillAmountInr,
      nextWallet,
      cashAmountStr,
      upiAmountStr,
    );
    setWalletAmountStr(balanced.walletStr ?? nextWallet);
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const canContinueFromStep1 = selectionSummary.canContinue;

  const handleNextStep = () => {
    const next = resolveNextStageOnContinue(builderStage, selectionSummary.canContinue);
    setBuilderStage(next);
  };

  const handleBackToSelection = () => {
    const prev = resolvePreviousStageOnBack(builderStage);
    setBuilderStage(prev);
  };

  const executeReceiptPrint = useCallback(
    async (bill: PosBill, options: { isAutoPrint: boolean; isReprint: boolean }) => {
      const dedupKey = bill.offlineMutationId || bill.id;
      if (options.isAutoPrint) {
        if (
          autoPrintedKeysRef.current.has(dedupKey)
          || !shouldAutoPrintPosBill(bill.id, bill.offlineMutationId)
        ) {
          return;
        }
        autoPrintedKeysRef.current.add(dedupKey);
      }

      setIsPrintingReceipt(true);
      try {
        if (onAutoPrintOverride) {
          const overrideRes = await onAutoPrintOverride(bill, options.isReprint);
          const record = recordPosPrintAttempt({
            billId: bill.id,
            billNumber: bill.billNumber,
            mutationId: bill.offlineMutationId,
            status: 'PRINTED',
            printedDirect: overrideRes.printedDirect,
            isAutoPrint: options.isAutoPrint,
          });
          setCreatedBillPrintJob(record);
          setPrintStatus({ type: 'ok', text: overrideRes.message });
          return;
        }

        const formatted = formatPosBillReceipt(bill, { isReprint: options.isReprint });
        const printedDirect = await printerService.printPosBillTicket(
          formatted.title,
          formatted.html,
          [...formatted.lines],
        );
        const directErr = printerService.getLastError();

        const record = recordPosPrintAttempt({
          billId: bill.id,
          billNumber: bill.billNumber,
          mutationId: bill.offlineMutationId,
          status: 'PRINTED',
          printedDirect,
          isAutoPrint: options.isAutoPrint,
        });
        setCreatedBillPrintJob(record);
        setPrintStatus({
          type: 'ok',
          text: printedDirect
            ? `Bill ${bill.billNumber} saved & printed.`
            : directErr
              ? `${directErr} Opened 58mm print dialog for ${bill.billNumber}.`
              : `Opened 58mm print dialog for ${bill.billNumber}.`,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Printer unavailable.';
        const record = recordPosPrintAttempt({
          billId: bill.id,
          billNumber: bill.billNumber,
          mutationId: bill.offlineMutationId,
          status: 'PRINT_PENDING',
          printedDirect: false,
          isAutoPrint: options.isAutoPrint,
          errorMessage: message,
        });
        setCreatedBillPrintJob(record);
        setPrintStatus({
          type: 'pending',
          text: `Bill Saved — Printing Failed. ${message} Tap Retry Print for ${bill.billNumber} (no duplicate bill will be created).`,
        });
      } finally {
        setIsPrintingReceipt(false);
      }
    },
    [onAutoPrintOverride],
  );

  const canSubmit =
    hasAuthoritativePricing
    && Boolean(calculatedPricing)
    && parsedPayment.isValid
    && !offlineBlocksSelectedPayment
    && !isSubmitting
    && !unresolvedNotice;

  const handleCreateBill = async () => {
    if (submitLockRef.current || !canSubmit || !calculatedPricing || !parsedPayment.isValid) {
      return;
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setPrintStatus(null);

    const requestMutationId = draftMutationIdRef.current;

    try {
      const createPayload: PosBillCreateInput = {
        mutationId: requestMutationId,
        customerName: customerName.trim() || 'Walk-in Customer',
        customerPhone: customerPhone.trim() || null,
        memberId: selectedMember?.id ?? null,
        memberCode: selectedMember?.memberCode ?? null,
        lines: calculatedPricing.lines.map((line) => ({
          setupId: line.setup.id,
          category: line.setup.category,
          productSku: line.productSku ?? undefined,
          playerCount: line.playerCount,
          initialHours: line.initialHours,
          durationMinutes: line.durationMinutes ?? undefined,
          quantity: line.quantity,
          extensionCount: line.extensionCount,
        })),
        foodLines: calculatedPricing.foodLines.map((line) => ({
          foodItemId: line.foodItem.id,
          quantity: line.quantity,
        })),
        payment: {
          mode: parsedPayment.mode,
          cashAmountInr: parsedPayment.cashAmountInr,
          upiAmountInr: parsedPayment.upiAmountInr,
          walletAmountInr: parsedPayment.walletAmountInr,
          referenceNote: referenceNote.trim() || null,
        },
      };

      const submission = onCreateBillOverride
        ? {
            status: 'CONFIRMED' as const,
            mutationId: requestMutationId,
            bill: await onCreateBillOverride(createPayload),
            message: null,
          }
        : await createPosBill(createPayload);

      if (submission.status === 'CONFIRMED' && submission.bill) {
        const savedBill = submission.bill;
        const memberBeforeSave = selectedMember;
        const appliedWallet = savedBill.walletAmountInr ?? parsedPayment.walletAmountInr;
        if (memberBeforeSave && appliedWallet >= 0) {
          const projected = computeProjectedWalletSummary(memberBeforeSave.balanceInr, appliedWallet);
          setSettledWalletBalance({
            memberCode: memberBeforeSave.memberCode,
            previousInr: projected.availableInr,
            appliedInr: projected.appliedInr,
            remainingInr: projected.remainingInr,
            confirmedFromBackend: false,
          });
          if (!previewMembers && !isOffline && appliedWallet > 0) {
            void fetchDigitalWalletMemberProfile(memberBeforeSave.id)
              .then((profile) => {
                setSettledWalletBalance((prev) =>
                  prev && prev.memberCode === memberBeforeSave.memberCode
                    ? {
                        ...prev,
                        remainingInr: Math.max(0, Math.round(profile.member.balanceInr)),
                        confirmedFromBackend: true,
                      }
                    : prev,
                );
              })
              .catch(() => {
                // Keep projected balance if silent refresh fails
              });
          }
        } else {
          setSettledWalletBalance(null);
        }
        setCreatedBill(savedBill);
        setSelectedGamingProducts({});
        setSelectedFoods({});
        setCustomerName('');
        setCustomerPhone('');
        setSelectedMember(null);
        setCashAmountStr('0');
        setUpiAmountStr('0');
        setWalletAmountStr('0');
        setReferenceNote('');
        setUnresolvedNotice(null);
        draftMutationIdRef.current = generateDraftMutationId();
        onBillCreated(savedBill);
        setPrintStatus(null);
        setIsSubmitting(false);
        submitLockRef.current = false;
        // Sequence step 2: print the exact saved Bill ID (never re-runs createPosBill if print fails)
        await executeReceiptPrint(savedBill, { isAutoPrint: false, isReprint: false });
        return;
      } else {
        setUnresolvedNotice({
          mutationId: submission.mutationId,
          message:
            submission.message
            || 'Network interruption while saving payment. Verify All Bills or use safe idempotent retry.',
        });
        onUnresolvedCreate();
      }
    } catch (err) {
      if (err instanceof PosApiError && err.isUnresolved) {
        setUnresolvedNotice({
          mutationId: err.mutationId || requestMutationId,
          message: err.message,
        });
        onUnresolvedCreate();
      }
      setSubmitError(err instanceof Error ? err.message : 'Could not create POS bill.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRetryUnresolved = async () => {
    if (!unresolvedNotice || isRetryingUnresolved) return;
    setIsRetryingUnresolved(true);
    setSubmitError(null);
    try {
      const result = await retryUnresolvedOperation(unresolvedNotice.mutationId);
      setCreatedBill(result.bill);
      setSelectedGamingProducts({});
      setSelectedFoods({});
      setCustomerName('');
      setCustomerPhone('');
      setSelectedMember(null);
      setCashAmountStr('0');
      setUpiAmountStr('0');
      setWalletAmountStr('0');
      setReferenceNote('');
      setUnresolvedNotice(null);
      draftMutationIdRef.current = generateDraftMutationId();
      onBillCreated(result.bill);
      setPrintStatus(null);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Retry could not confirm bill creation yet.');
    } finally {
      setIsRetryingUnresolved(false);
    }
  };

  const step1FooterBar =
    builderStage === 'select' && !createdBill ? (
      <div
        className="rd-pos-sticky-bar rd-pos-v3-footer"
        role="region"
        aria-label="Current selection total and next step"
        data-testid="pos-step1-sticky-footer"
      >
        <div className="rd-pos-v3-footer-inner">
          <div className="rd-pos-v3-footer-metrics">
            <div className="rd-pos-v3-footer-counts">
              <span className="rd-pos-v3-footer-chip tabular-nums" data-testid="pos-footer-setup-count">
                <Gamepad2 size={15} aria-hidden="true" />
                <span>{selectionSummary.selectedSetupCount} Gaming</span>
              </span>
              <span className="rd-pos-v3-footer-chip tabular-nums" data-testid="pos-footer-food-count">
                <UtensilsCrossed size={15} aria-hidden="true" />
                <span>
                  {selectionSummary.totalFoodUnits}{' '}
                  {selectionSummary.totalFoodUnits === 1 ? 'Food Item' : 'Food Items'}
                </span>
              </span>
            </div>

            <div className="rd-pos-v3-footer-subtotals tabular-nums">
              <span>Gaming ₹{selectionSummary.gamingSubtotalInr}</span>
              <span aria-hidden="true">·</span>
              <span>Food ₹{selectionSummary.foodSubtotalInr}</span>
            </div>
          </div>

          <div className="rd-pos-v3-footer-right">
            <div className="rd-pos-v3-footer-total-wrap">
              <span className="rd-pos-v3-footer-total-lbl">BILL TOTAL</span>
              <strong className="rd-pos-v3-footer-total-val tabular-nums" data-testid="pos-footer-total">
                ₹{totalBillAmountInr}
              </strong>
            </div>

            <button
              type="button"
              className="rd-pos-v3-next-btn"
              disabled={!canContinueFromStep1}
              onClick={handleNextStep}
              data-testid="pos-next-step-btn"
            >
              <span>NEXT STEP</span>
              <ArrowRight size={19} strokeWidth={2.6} />
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const step2PaymentFooterBar =
    builderStage === 'payment' || Boolean(createdBill) ? (
      <div
        className="rd-pos-sticky-bar rd-pos-v3-pay-footer"
        role="region"
        aria-label="POS Step 2 actions"
        data-testid="pos-step2-sticky-footer"
      >
        <div className="rd-pos-v3-pay-footer-inner rd-pos-step2-dual-bar">
          <button
            type="button"
            className="rd-pos-home-icon-btn"
            disabled={isSubmitting}
            aria-label="POS Home"
            title="POS Home"
            onClick={onBackToPosHome ?? onOpenAllBills}
            data-testid="pos-step2-home-btn"
          >
            <Home size={19} />
          </button>

          {createdBill ? (
            <button
              type="button"
              className={`rd-pos-save-print-btn ${
                createdBillPrintJob?.status === 'PRINT_PENDING' || createdBillPrintJob?.status === 'PRINT_FAILED'
                  ? 'is-retry'
                  : 'is-reprint'
              }`}
              disabled={isPrintingReceipt}
              onClick={() =>
                void executeReceiptPrint(createdBill, {
                  isAutoPrint: false,
                  isReprint: createdBillPrintJob?.status === 'PRINTED',
                })
              }
              data-testid="pos-step2-retry-print-btn"
            >
              <Printer size={18} />
              <span>
                {isPrintingReceipt
                  ? 'Printing...'
                  : createdBillPrintJob?.status === 'PRINT_PENDING' || createdBillPrintJob?.status === 'PRINT_FAILED'
                    ? 'Retry Print'
                    : 'Reprint Receipt'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="rd-pos-save-print-btn"
              disabled={!canSubmit || isPrintingReceipt}
              onClick={() => void handleCreateBill()}
              data-testid="pos-save-and-print-btn"
            >
              {isSubmitting ? <Save size={18} /> : <Printer size={18} />}
              <span>{isSubmitting ? 'Saving...' : 'Save & Print'}</span>
            </button>
          )}
        </div>
      </div>
    ) : null;

  const renderGamingProductCard = (product: PosGamingProductSku) => {
    const qty = selectedGamingProducts[product.sku] ?? 0;
    return (
      <PosGamingProductCard
        key={product.sku}
        product={product}
        quantity={qty}
        disabled={!hasAuthoritativePricing}
        canIncrement={qty < 100}
        onAdd={() => setGamingProductQuantity(product, 1)}
        onIncrement={() => setGamingProductQuantity(product, qty + 1)}
        onDecrement={() => setGamingProductQuantity(product, qty - 1)}
        onRemove={() => setGamingProductQuantity(product, 0)}
      />
    );
  };

  const renderGamingPlayerGroups = (
    products: readonly PosGamingProductSku[],
    groupTestIdPrefix: string,
    containerTestId?: string,
  ) => {
    const playerGroups = groupPosGamingProductsByPlayerCount(products);
    return (
      <div className="rd-pos-player-sections" data-testid={containerTestId}>
        {playerGroups.map((group) => (
          <section
            key={group.playerCount}
            className="rd-pos-player-section"
            aria-label={group.headingLabel}
            data-testid={`${groupTestIdPrefix}-${group.playerCount}p`}
          >
            <div className="rd-pos-player-section-head">
              <span className="rd-pos-player-section-title">
                <Users size={15} strokeWidth={2.4} aria-hidden="true" />
                <span>{group.headingLabel}</span>
              </span>
              <span className="rd-pos-player-section-line" aria-hidden="true" />
            </div>
            <div className="rd-pos-gaming-prod-list">
              {group.products.map((product) => renderGamingProductCard(product))}
            </div>
          </section>
        ))}
      </div>
    );
  };

  const renderFoodCard = (food: PosFoodItem) => {
    const qty = selectedFoods[food.id] ?? 0;
    const priceOk = isConfiguredFoodPrice(food.priceInr);
    return (
      <FoodProductCard
        key={food.id}
        item={{
          id: food.id,
          name: food.name,
          description: food.description,
          imageUrl: food.imageUrl,
          imagePosition: food.imagePosition,
          imageFit: food.imageFit,
          categoryName: food.categoryName || food.categoryLabel,
          itemType: food.itemType,
          priceInr: priceOk ? food.priceInr : null,
          isActive: food.isActive,
          stockQuantity: food.stockQuantity,
        }}
        quantity={qty}
        surface="dark"
        compactHorizontal
        hideOrdinaryAvailability
        disabled={!hasAuthoritativePricing}
        canIncrement={qty < 100}
        testIdAttr={`pos-food-card-${food.id}`}
        onAdd={() => setFoodQuantity(food, 1)}
        onIncrement={() => setFoodQuantity(food, qty + 1)}
        onDecrement={() => setFoodQuantity(food, qty - 1)}
        onRemove={() => setFoodQuantity(food, 0)}
      />
    );
  };

  return (
    <div
      className="rd-pos-builder-root rd-pos-v3-root has-sticky-footer"
      data-builder-stage={builderStage}
      data-active-category={activeCategoryId}
      data-testid="pos-new-sale-view"
    >
      {/* Focused Counter Top Bar + Strictly 2-Step Indicator */}
      <header className="rd-pos-newsale-topbar rd-pos-v3-topbar">
        <div className="rd-pos-newsale-topbar-left">
          {onBackToPosHome && (
            <button
              type="button"
              className="rd-pos-newsale-back-btn"
              onClick={onBackToPosHome}
              data-testid="pos-newsale-back-btn"
            >
              <ArrowLeft size={16} />
              <span>POS Home</span>
            </button>
          )}
          <div className="rd-pos-newsale-title-group">
            <span className="rd-pos-eyebrow">RD COUNTER POS</span>
            <h1>New Sale</h1>
          </div>
        </div>

        {/* Strictly TWO Steps: 1. Select Items -> 2. Payment */}
        <nav className="rd-pos-v3-stepper" aria-label="POS steps" data-testid="pos-two-step-indicator">
          <button
            type="button"
            className={`rd-pos-v3-step ${builderStage === 'select' && !createdBill ? 'is-current' : 'is-done'}`}
            onClick={() => !createdBill && setBuilderStage('select')}
            aria-current={builderStage === 'select' && !createdBill ? 'step' : undefined}
            data-testid="pos-step-1-btn"
          >
            <span className="rd-pos-v3-step-num">1</span>
            <span>Select Items</span>
          </button>
          <span className="rd-pos-v3-step-sep" aria-hidden="true" />
          <button
            type="button"
            className={`rd-pos-v3-step ${builderStage === 'payment' || Boolean(createdBill) ? 'is-current' : ''}`}
            disabled={!canContinueFromStep1 && !createdBill}
            onClick={() => canContinueFromStep1 && !createdBill && setBuilderStage('payment')}
            aria-current={builderStage === 'payment' || Boolean(createdBill) ? 'step' : undefined}
            data-testid="pos-step-2-btn"
          >
            <span className="rd-pos-v3-step-num">2</span>
            <span>Payment</span>
          </button>
        </nav>

        <div className="rd-pos-newsale-topbar-actions">
          {isOffline && (
            <span className="rd-pos-v3-offline-pill" title="Offline Counter Mode">
              <WifiOff size={13} />
              <span>Offline</span>
            </span>
          )}
          {selectionSummary.hasSelection && !createdBill && (
            <button
              type="button"
              className="rd-pos-newsale-clear-btn"
              onClick={clearWholeDraft}
              data-testid="pos-newsale-clear-btn"
            >
              <Trash2 size={14} />
              <span>Clear</span>
            </button>
          )}
        </div>
      </header>

      {!hasAuthoritativePricing && (
        <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <AlertCircle size={16} />
            <span>
              {pricingLoading
                ? 'Loading authoritative POS pricing matrix...'
                : pricingError || 'Database POS pricing is unavailable. Bill creation is disabled until rates load.'}
            </span>
          </div>
          {!pricingLoading && (
            <button type="button" className="btn btn-secondary compact" onClick={onRetryPricing}>
              <RefreshCw size={13} />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* =================================================================
          STEP 1 — RESTORED SPLIT-PANE CATEGORY & ITEM SELECTOR
         ================================================================= */}
      {builderStage === 'select' && !createdBill && (
        <section
          className="rd-pos-v3-split"
          aria-label="POS category and item selection"
          data-testid="pos-split-selector"
        >
          {/* LEFT PANEL — Locked 8 Categories */}
          <aside
            className="rd-pos-v3-cat-rail"
            aria-label="POS categories"
            role="tablist"
            aria-orientation="vertical"
            data-testid="pos-category-sidebar"
          >
            {sidebarCategories.map((cat) => {
              const isActive = cat.id === activeCategoryId;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`rd-pos-v3-cat-btn ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveCategoryId(cat.id)}
                  data-testid={`pos-cat-${cat.id}`}
                >
                  <span className="rd-pos-v3-cat-ico" aria-hidden="true">
                    <PosSidebarCategoryIcon id={cat.id} />
                  </span>
                  <span className="rd-pos-v3-cat-copy">
                    <span className="rd-pos-v3-cat-label">{cat.label}</span>
                    <span className="rd-pos-v3-cat-meta tabular-nums">
                      {cat.totalItemCount}{' '}
                      {cat.kind === 'ALL'
                        ? 'total'
                        : cat.kind === 'GAMING'
                          ? cat.totalItemCount === 1
                            ? 'option'
                            : 'options'
                          : cat.totalItemCount === 1
                            ? 'item'
                            : 'items'}
                    </span>
                  </span>
                  {cat.selectedCount > 0 && (
                    <span
                      className="rd-pos-v3-cat-selected-badge tabular-nums"
                      aria-label={`${cat.selectedCount} selected in ${cat.label}`}
                    >
                      {cat.selectedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </aside>

          {/* RIGHT PANEL — Dynamic All Catalogue, Gaming Products, or Food/Beverage Items */}
          <div
            className="rd-pos-v3-items-pane"
            role="tabpanel"
            aria-label={activeCategoryDef.label}
            data-testid="pos-items-panel"
          >
            <div className="rd-pos-v3-items-head">
              <div className="rd-pos-v3-items-title-wrap">
                <span className="rd-pos-v3-items-kicker">
                  {activeCategoryDef.kind === 'ALL'
                    ? 'COMPLETE CATALOGUE'
                    : activeCategoryDef.kind === 'GAMING'
                      ? 'GAMING PRODUCTS'
                      : 'LOUNGE MENU'}
                </span>
                <h2 className="rd-pos-v3-items-title">
                  {activeCategoryDef.kind === 'ALL' ? 'All Products & Menu' : activeCategoryDef.label}
                </h2>
              </div>

              <div className="rd-pos-v3-items-actions">
                {(activeCategoryDef.kind === 'GAMING' || activeCategoryDef.kind === 'ALL') && onManageRates && (
                  <button
                    type="button"
                    className="rd-pos-dark-ghost-btn"
                    onClick={onManageRates}
                  >
                    <SlidersHorizontal size={14} />
                    <span>Edit Rates</span>
                  </button>
                )}
                {(activeCategoryDef.kind === 'FOOD' || activeCategoryDef.kind === 'ALL') && onManageMenu && (
                  <button
                    type="button"
                    className="rd-pos-dark-ghost-btn"
                    onClick={onManageMenu}
                  >
                    <SlidersHorizontal size={14} />
                    <span>Manage Menu</span>
                  </button>
                )}
              </div>
            </div>

            {activeCategoryDef.kind === 'ALL' ? (
              <div className="rd-pos-v3-all-wrap" data-testid="pos-all-items-panel">
                {allCategorySections.totalGamingCount === 0 &&
                allCategorySections.foodItems.length === 0 &&
                allCategorySections.beverages.length === 0 ? (
                  <div className="rd-pos-v3-empty-pane">
                    <strong>No products or menu items configured yet</strong>
                    <span>Check Gaming Rates &amp; Setups or Food Menu Management in Settings.</span>
                  </div>
                ) : (
                  <>
                    {/* Section 1: GAMING PRODUCTS */}
                    {allCategorySections.gamingGroups.length > 0 && (
                      <div className="rd-pos-all-section" data-testid="pos-all-section-gaming">
                        <div className="rd-pos-all-section-head">
                          <h3>GAMING PRODUCTS</h3>
                          <span className="tabular-nums">{allCategorySections.totalGamingCount}</span>
                        </div>

                        <div className="rd-pos-all-gaming-groups">
                          {allCategorySections.gamingGroups.map((group) => (
                            <div key={group.categoryId} className="rd-pos-all-subgroup">
                              <div className="rd-pos-all-subgroup-head">
                                <span>{group.label}</span>
                                <small className="tabular-nums">{group.products.length}</small>
                              </div>
                              {group.subgroups.length > 0 ? (
                                <div className="rd-pos-all-model-list">
                                  {group.subgroups.map((sub) => (
                                    <div
                                      key={sub.modelId}
                                      className="rd-pos-all-model-subgroup"
                                      data-testid={`pos-all-model-${sub.modelId}`}
                                    >
                                      <div className="rd-pos-all-model-head">
                                        <span>{sub.label}</span>
                                        <small className="tabular-nums">{sub.products.length}</small>
                                      </div>
                                      {renderGamingPlayerGroups(
                                        sub.products,
                                        `pos-all-player-${sub.modelId}`,
                                      )}
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                renderGamingPlayerGroups(
                                  group.products,
                                  `pos-all-player-${group.categoryId}`,
                                )
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Section 2: FOOD ITEMS */}
                    {allCategorySections.foodItems.length > 0 && (
                      <div className="rd-pos-all-section" data-testid="pos-all-section-food">
                        <div className="rd-pos-all-section-head">
                          <h3>FOOD ITEMS</h3>
                          <span className="tabular-nums">{allCategorySections.foodItems.length}</span>
                        </div>
                        <div className="rd-pos-v3-food-grid">
                          {allCategorySections.foodItems.map((food) => renderFoodCard(food))}
                        </div>
                      </div>
                    )}

                    {/* Section 3: MILKSHAKES & BEVERAGES */}
                    {allCategorySections.beverages.length > 0 && (
                      <div className="rd-pos-all-section" data-testid="pos-all-section-beverages">
                        <div className="rd-pos-all-section-head">
                          <h3>MILKSHAKES &amp; BEVERAGES</h3>
                          <span className="tabular-nums">{allCategorySections.beverages.length}</span>
                        </div>
                        <div className="rd-pos-v3-food-grid">
                          {allCategorySections.beverages.map((food) => renderFoodCard(food))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : activeCategoryDef.kind === 'GAMING' ? (
              <div className="rd-pos-v3-gaming-wrap" data-testid="pos-gaming-products-panel">
                {activeVariantTabs.length > 0 && activeCategoryDef.setupCategory && (
                  <div
                    className="rd-pos-model-tabs"
                    role="tablist"
                    aria-label={`${activeCategoryDef.label} setup models`}
                    data-testid="pos-model-variant-tabs"
                  >
                    {activeVariantTabs.map((tab) => {
                      const isTabActive = tab.setupId === activeModelId;
                      const tabQty = modelCartCounts[tab.setupId] ?? 0;
                      return (
                        <button
                          key={tab.setupId}
                          type="button"
                          role="tab"
                          aria-selected={isTabActive}
                          className={`rd-pos-model-tab ${isTabActive ? 'is-active' : ''}`}
                          onClick={() =>
                            setSelectedModelsByCategory((prev) => ({
                              ...prev,
                              [activeCategoryDef.setupCategory!]: tab.setupId,
                            }))
                          }
                          data-testid={`pos-model-tab-${tab.setupId}`}
                        >
                          <span>{tab.label}</span>
                          {tabQty > 0 && (
                            <span
                              className="rd-pos-model-tab-badge tabular-nums"
                              aria-label={`${tabQty} selected in ${tab.label}`}
                            >
                              {tabQty}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {activeCategoryGamingProducts.length === 0 ? (
                  <div className="rd-pos-v3-empty-pane">
                    <strong>
                      No pricing options configured in{' '}
                      {activeVariantTabs.find((t) => t.setupId === activeModelId)?.label ?? activeCategoryDef.label}
                    </strong>
                    <span>Check Gaming Rates &amp; Setups in Settings to enable pricing rules.</span>
                  </div>
                ) : (
                  renderGamingPlayerGroups(
                    activeCategoryGamingProducts,
                    `pos-player-group-${activeModelId ?? activeCategoryDef.setupCategory ?? 'gaming'}`,
                    'pos-gaming-station-grid',
                  )
                )}
              </div>
            ) : (
              <div className="rd-pos-v3-food-wrap" data-testid="pos-food-items-panel">
                {activeCategoryFoods.length === 0 ? (
                  <div className="rd-pos-v3-empty-pane">
                    <strong>No active items in {activeCategoryDef.label}</strong>
                    <span>Add items in Food Menu Management to show them here.</span>
                  </div>
                ) : (
                  <div className="rd-pos-v3-food-grid">
                    {activeCategoryFoods.map((food) => renderFoodCard(food))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* =================================================================
          STEP 2 — BILL SUMMARY, DIGITAL WALLET MEMBER, PAYMENT & CONFIRMATION
         ================================================================= */}
      {(builderStage === 'payment' || Boolean(createdBill)) && (
        <section
          className="rd-pos-v3-payment-stage"
          aria-label="POS payment and confirmation"
          data-testid="pos-payment-stage"
        >
          {createdBill ? (
            <div className="rd-pos-v3-confirmed-card is-dark" role="status" data-testid="pos-bill-saved-card">
              <div className="rd-pos-v3-confirmed-head">
                <div className="rd-pos-v3-confirmed-badge-row">
                  <CheckCircle2 size={24} color="#22C55E" />
                  <div>
                    <span className="rd-pos-v3-confirmed-eyebrow">
                      {createdBill.syncStatus === 'PENDING_SYNC'
                        ? 'SAVED OFFLINE · PENDING SYNC'
                        : 'BILL CREATED & PAID'}
                    </span>
                    <h2 className="rd-pos-v3-confirmed-id">{createdBill.billNumber}</h2>
                  </div>
                </div>
                <div className="rd-pos-v3-confirmed-total tabular-nums">
                  <span>Total Settled</span>
                  <strong>₹{createdBill.totalAmountInr}</strong>
                </div>
              </div>

              <div className="rd-pos-v3-confirmed-meta-strip">
                <span>{createdBill.customerName || 'Walk-in Customer'}</span>
                {createdBill.memberCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="rd-record-member-badge is-dark-surface">{createdBill.memberCode}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{formatIstReportDate(createdBill.businessDate)}</span>
              </div>

              <div className="rd-pos-summary-section">
                <h3 className="rd-pos-summary-sec-title">Payment Breakdown</h3>
                <div className="rd-pos-breakdown-rows tabular-nums">
                  <div className="rd-pos-breakdown-row">
                    <span>Total Payable</span>
                    <span>₹{createdBill.totalAmountInr}</span>
                  </div>
                  {(createdBill.walletAmountInr ?? 0) > 0 && (
                    <div className="rd-pos-breakdown-row">
                      <span>Wallet Contribution</span>
                      <span>₹{createdBill.walletAmountInr}</span>
                    </div>
                  )}
                  <div className="rd-pos-breakdown-row">
                    <span>Cash Contribution</span>
                    <span>₹{createdBill.cashAmountInr}</span>
                  </div>
                  <div className="rd-pos-breakdown-row">
                    <span>UPI Contribution</span>
                    <span>₹{createdBill.upiAmountInr}</span>
                  </div>
                  <div className="rd-pos-breakdown-row is-total">
                    <span>Remaining Due</span>
                    <strong>₹0</strong>
                  </div>
                </div>
              </div>

              {settledWalletBalance && (
                <div className="rd-pos-wallet-summary-card" data-testid="pos-post-save-wallet-summary">
                  <div className="rd-pos-wallet-summary-head">
                    <span className="rd-pos-wallet-summary-title">
                      <Wallet size={14} aria-hidden="true" />
                      <span>Member Wallet ({settledWalletBalance.memberCode})</span>
                    </span>
                    <span className="rd-pos-wallet-summary-tag">
                      {settledWalletBalance.confirmedFromBackend ? 'Synced' : 'Settled'}
                    </span>
                  </div>
                  <div className="rd-pos-wallet-metrics-grid tabular-nums">
                    <div className="rd-pos-wallet-metric">
                      <span>Before</span>
                      <strong>₹{settledWalletBalance.previousInr.toLocaleString('en-IN')}</strong>
                    </div>
                    <div className="rd-pos-wallet-metric">
                      <span>Applied</span>
                      <strong>₹{settledWalletBalance.appliedInr.toLocaleString('en-IN')}</strong>
                    </div>
                    <div className="rd-pos-wallet-metric is-remaining">
                      <span>Remaining</span>
                      <strong>₹{settledWalletBalance.remainingInr.toLocaleString('en-IN')}</strong>
                    </div>
                  </div>
                </div>
              )}

              <div className="rd-pos-v3-confirmed-badges">
                <span className="rd-pos-status-pill is-paid">Paid</span>
                {createdBill.syncStatus === 'PENDING_SYNC' && (
                  <span className="rd-pos-status-pill is-pending-sync">
                    <Clock size={12} />
                    <span>Pending Sync</span>
                  </span>
                )}
                {createdBillPrintJob?.status === 'PRINTED' && (
                  <span className="rd-pos-status-pill is-printed" data-testid="pos-print-job-status">
                    <Printer size={12} />
                    <span>Receipt Printed</span>
                  </span>
                )}
                {(createdBillPrintJob?.status === 'PRINT_PENDING' || createdBillPrintJob?.status === 'PRINT_FAILED') && (
                  <span className="rd-pos-status-pill is-print-pending" data-testid="pos-print-job-status">
                    <Printer size={12} />
                    <span>Print Pending</span>
                  </span>
                )}
              </div>

              {printStatus && (
                <div
                  className={`rd-pos-v3-print-banner ${
                    printStatus.type === 'pending' || printStatus.type === 'error' ? 'is-warn' : 'is-ok'
                  }`}
                  data-testid="pos-print-status-banner"
                >
                  <Printer size={15} />
                  <span>{printStatus.text}</span>
                </div>
              )}

              <div className="rd-pos-v3-confirmed-actions is-compact">
                <button
                  type="button"
                  className="rd-pos-v3-sec-btn is-dark"
                  onClick={() => onViewBill?.(createdBill)}
                  style={onViewBill ? undefined : { display: 'none' }}
                >
                  <Eye size={15} />
                  <span>View Bill</span>
                </button>

                <button
                  type="button"
                  className="rd-pos-v3-sec-btn is-dark"
                  onClick={clearWholeDraft}
                  data-testid="pos-new-sale-after-save-btn"
                >
                  <Plus size={15} />
                  <span>New Sale</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="rd-pos-v3-payment-card is-dark rd-pos-dark-surface">
              {/* 1. Summary Header (Bill-focused, no redundant member name) */}
              <div className="rd-pos-v3-pay-summary-hero" data-testid="pos-step2-compact-summary">
                <div className="rd-pos-v3-pay-hero-top">
                  <div>
                    <span className="rd-pos-v3-pay-kicker">STEP 2 · PAYMENT SUMMARY</span>
                    <h2 className="rd-pos-v3-pay-heading">Bill Summary</h2>
                    <span className="rd-pos-v3-pay-cust-preview tabular-nums">
                      {selectionSummary.selectedSetupCount} Gaming · {selectionSummary.totalFoodUnits}{' '}
                      {selectionSummary.totalFoodUnits === 1 ? 'Food Item' : 'Food Items'}
                    </span>
                  </div>
                  <div className="rd-pos-pay-total-block">
                    <span className="rd-pos-pay-total-sub">TOTAL PAYABLE</span>
                    <strong className="rd-pos-v3-pay-grand tabular-nums" data-testid="pos-step2-bill-total">
                      ₹{totalBillAmountInr}
                    </strong>
                  </div>
                </div>
              </div>

              {/* 2. Complete Bill Summary: Order Details + Charge Breakdown */}
              <div className="rd-pos-summary-section" data-testid="pos-step2-bill-summary">
                <div className="rd-pos-summary-sec-head">
                  <h3 className="rd-pos-summary-sec-title">Order Details</h3>
                  <button
                    type="button"
                    className="rd-pos-inline-link-btn"
                    onClick={handleBackToSelection}
                    disabled={isSubmitting}
                    data-testid="pos-step2-edit-items-btn"
                  >
                    Edit Items
                  </button>
                </div>

                {calculatedPricing && (calculatedPricing.lines.length > 0 || calculatedPricing.foodLines.length > 0) && (
                  <div className="rd-pos-detail-list">
                    {calculatedPricing.lines.map((line, idx) => {
                      const modelLabel =
                        resolvePosGamingVariantLabel(line.setup.code, line.setup.category)
                        ?? resolvePosGamingVariantLabel(line.setup.id, line.setup.category)
                        ?? line.setup.name;
                      const dur = line.productSku
                        ? formatPosGamingDurationCompact(line.durationMinutes ?? 60)
                        : `${line.initialHours}h${line.extensionCount > 0 ? ` +${line.extensionCount * 30}m` : ''}`;
                      const sourcePrice =
                        typeof line.unitPriceSnapshotInr === 'number'
                          ? line.unitPriceSnapshotInr
                          : line.hourlyRateInr;
                      return (
                        <div key={`${line.productSku ?? line.setup.id}-${idx}`} className="rd-pos-detail-row">
                          <div className="rd-pos-detail-main">
                            <strong>{modelLabel}</strong>
                            <span className="tabular-nums">
                              {dur} · {line.playerCount}P · ₹{sourcePrice}
                              {line.quantity > 1 ? ` × ${line.quantity}` : ''}
                            </span>
                          </div>
                          <strong className="tabular-nums">₹{line.lineTotalInr}</strong>
                        </div>
                      );
                    })}
                    {calculatedPricing.foodLines.map((foodLine) => (
                      <div key={foodLine.foodItem.id} className="rd-pos-detail-row">
                        <div className="rd-pos-detail-main">
                          <strong>{foodLine.foodItem.name}</strong>
                          <span className="tabular-nums">
                            Qty {foodLine.quantity} × ₹{foodLine.foodItem.priceInr ?? 0}
                          </span>
                        </div>
                        <strong className="tabular-nums">₹{foodLine.lineTotalInr}</strong>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rd-pos-breakdown-rows tabular-nums rd-pos-charge-totals">
                  <div className="rd-pos-breakdown-row">
                    <span>Gaming / Setup ({selectionSummary.selectedSetupCount})</span>
                    <span>₹{selectionSummary.gamingSubtotalInr}</span>
                  </div>
                  <div className="rd-pos-breakdown-row">
                    <span>Food &amp; Drinks ({selectionSummary.totalFoodUnits})</span>
                    <span>₹{selectionSummary.foodSubtotalInr}</span>
                  </div>
                  <div className="rd-pos-breakdown-row is-total">
                    <span>Total Payable</span>
                    <strong>₹{totalBillAmountInr}</strong>
                  </div>
                </div>
              </div>

              {/* 3. Digital Wallet Member Search (Admin only) or Walk-in Customer Details */}
              <div className="rd-pos-summary-section rd-pos-step2-member-section" data-testid="pos-step2-member-section">
                <div className="rd-pos-summary-sec-head">
                  <h3 className="rd-pos-summary-sec-title">
                    {allowMemberWalletControls ? 'Member Wallet (Optional)' : 'Walk-in Customer (Optional)'}
                  </h3>
                  {!selectedMember && <span className="rd-pos-summary-sec-hint">Walk-in Cash / UPI billing</span>}
                </div>

                {allowMemberWalletControls && (
                  <PosInlineMemberControl
                    selectedMember={selectedMember}
                    onSelectMember={handleSelectMember}
                    previewMembers={previewMembers}
                    disabled={isSubmitting}
                  />
                )}

                {allowMemberWalletControls && selectedMember ? (() => {
                  const walletSummary = computeProjectedWalletSummary(
                    selectedMember.balanceInr,
                    parsedPayment.walletAmountInr,
                  );
                  const isRestricted =
                    selectedMember.status === 'BLOCKED' || selectedMember.status === 'EXPIRED';
                  return (
                    <>
                      <div
                        className={`rd-pos-wallet-summary-card ${isRestricted ? 'is-restricted' : ''}`}
                        data-testid="pos-step2-wallet-card"
                      >
                        <div className="rd-pos-wallet-summary-head">
                          <span className="rd-pos-wallet-summary-title">
                            <Wallet size={14} aria-hidden="true" />
                            <span>Wallet Summary</span>
                          </span>
                          {isWalletPaymentEnabled && !isRestricted && (
                            <button
                              type="button"
                              className="rd-pos-wallet-topup-chip"
                              onClick={() => setTopupModalOpen(true)}
                              disabled={isSubmitting || isOffline}
                              data-testid="pos-step2-topup-numpad-btn"
                            >
                              <Calculator size={13} />
                              <span>
                                {walletSummary.shortfallInr > 0
                                  ? `Top Up +₹${walletSummary.shortfallInr.toLocaleString('en-IN')}`
                                  : 'Top Up'}
                              </span>
                            </button>
                          )}
                        </div>
                        <div className="rd-pos-wallet-metrics-grid tabular-nums">
                          <div className="rd-pos-wallet-metric">
                            <span>Available</span>
                            <strong>₹{walletSummary.availableInr.toLocaleString('en-IN')}</strong>
                          </div>
                          <div className="rd-pos-wallet-metric">
                            <span>Applied</span>
                            <strong>₹{walletSummary.appliedInr.toLocaleString('en-IN')}</strong>
                          </div>
                          <div
                            className={`rd-pos-wallet-metric ${walletSummary.isSufficient ? 'is-remaining' : 'is-shortfall'}`}
                          >
                            <span>{walletSummary.isSufficient ? 'Remaining' : 'Shortfall'}</span>
                            <strong>
                              ₹
                              {(walletSummary.isSufficient
                                ? walletSummary.remainingInr
                                : walletSummary.shortfallInr
                              ).toLocaleString('en-IN')}
                            </strong>
                          </div>
                        </div>
                        {!isWalletPaymentEnabled && (
                          <p
                            className="rd-pos-wallet-summary-note"
                            data-testid="pos-step2-wallet-live-note"
                            style={{ marginTop: '0.5rem', fontSize: '0.75rem', opacity: 0.8 }}
                          >
                            Wallet bill settlement coming soon — pay via Cash or UPI.
                          </p>
                        )}
                      </div>

                      <PosMemberWalletActivity
                        member={selectedMember}
                        previewTransactions={previewMemberTransactions}
                        maxItems={5}
                      />
                    </>
                  );
                })() : (
                  <div className="rd-pos-customer-grid" aria-label="Walk-in customer contact details">
                    <div className="rd-pos-field">
                      <label htmlFor="pos-pay-customer-name">
                        <User size={12} />
                        <span>Customer Name (Optional)</span>
                      </label>
                      <input
                        id="pos-pay-customer-name"
                        type="text"
                        className="apple-input rd-pos-dark-input"
                        value={customerName}
                        onChange={(e) => {
                          setCustomerName(e.target.value);
                          resetDraftLockAndMutationId();
                        }}
                        placeholder="Walk-in Customer"
                        maxLength={60}
                      />
                    </div>
                    <div className="rd-pos-field">
                      <label htmlFor="pos-pay-customer-phone">
                        <Phone size={12} />
                        <span>Mobile Number (Optional)</span>
                      </label>
                      <input
                        id="pos-pay-customer-phone"
                        type="tel"
                        className="apple-input rd-pos-dark-input"
                        value={customerPhone}
                        onChange={(e) => {
                          setCustomerPhone(e.target.value);
                          resetDraftLockAndMutationId();
                        }}
                        placeholder="10-digit mobile"
                        maxLength={20}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 4. Payment Method & Split Controls */}
              <PosPaymentSplitPanel
                totalAmountInr={totalBillAmountInr}
                mode={paymentMode}
                cashAmountStr={cashAmountStr}
                upiAmountStr={upiAmountStr}
                walletAmountStr={walletAmountStr}
                referenceNote={referenceNote}
                disabled={isSubmitting}
                isOffline={isOffline}
                surface="dark"
                idPrefix="pos-step2"
                walletEnabled={isWalletPaymentEnabled}
                hideHeaderTotal={true}
                hideMemberStrip={Boolean(selectedMember)}
                selectedMember={selectedMember}
                onChangeMode={handlePaymentModeChange}
                onChangeCash={handleCashInputChange}
                onChangeUpi={handleUpiInputChange}
                onChangeWallet={handleWalletInputChange}
                onChangeReferenceNote={setReferenceNote}
                onQuickTopupClick={
                  isWalletPaymentEnabled && selectedMember
                    ? () => setTopupModalOpen(true)
                    : undefined
                }
              />

              {/* 5. Concise Payment Status Breakdown */}
              <div className="rd-pos-summary-section rd-pos-pay-status-card" data-testid="pos-step2-payment-breakdown">
                <div className="rd-pos-summary-sec-head">
                  <h3 className="rd-pos-summary-sec-title">Payment Breakdown</h3>
                  <span
                    className={`rd-pos-pay-status-chip ${
                      parsedPayment.isValid && parsedPayment.outstandingInr === 0 && !offlineBlocksSelectedPayment
                        ? 'is-ready'
                        : 'is-pending'
                    }`}
                    data-testid="pos-step2-payment-status"
                  >
                    {parsedPayment.isValid && parsedPayment.outstandingInr === 0 && !offlineBlocksSelectedPayment
                      ? 'Ready to Save'
                      : parsedPayment.outstandingInr > 0
                        ? `Due ₹${parsedPayment.outstandingInr}`
                        : 'Check Payment'}
                  </span>
                </div>
                <div className="rd-pos-breakdown-rows tabular-nums">
                  <div className="rd-pos-breakdown-row">
                    <span>Total Payable</span>
                    <span>₹{totalBillAmountInr}</span>
                  </div>
                  {parsedPayment.walletAmountInr > 0 && (
                    <div className="rd-pos-breakdown-row">
                      <span>Wallet Contribution</span>
                      <span>₹{parsedPayment.walletAmountInr}</span>
                    </div>
                  )}
                  <div className="rd-pos-breakdown-row">
                    <span>Cash Contribution</span>
                    <span>₹{Math.max(0, parsedPayment.cashAmountInr)}</span>
                  </div>
                  <div className="rd-pos-breakdown-row">
                    <span>UPI Contribution</span>
                    <span>₹{Math.max(0, parsedPayment.upiAmountInr)}</span>
                  </div>
                  <div className="rd-pos-breakdown-row is-total">
                    <span>Remaining Amount Due</span>
                    <strong>₹{parsedPayment.outstandingInr}</strong>
                  </div>
                </div>
              </div>

              {pricingCalculation?.error && (
                <div className="apple-error-banner rd-pos-dark-error" role="alert" style={{ marginBottom: 0 }}>
                  <span>{pricingCalculation.error}</span>
                </div>
              )}

              {submitError && (
                <div className="apple-error-banner rd-pos-dark-error" role="alert" style={{ marginBottom: 0 }}>
                  <span>{submitError}</span>
                </div>
              )}

              {unresolvedNotice && (
                <div className="pos-sync-banner" role="alert">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', width: '100%' }}>
                    <div>
                      <strong>Uncertain Cloud Save ({unresolvedNotice.mutationId})</strong>
                      <div style={{ fontSize: '0.75rem', marginTop: '0.2rem', color: 'rgba(255, 246, 238, 0.78)' }}>
                        {unresolvedNotice.message}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-primary compact"
                        disabled={isRetryingUnresolved}
                        onClick={() => void handleRetryUnresolved()}
                      >
                        <RefreshCw size={13} />
                        <span>{isRetryingUnresolved ? 'Verifying...' : 'Verify & Retry Safely'}</span>
                      </button>
                      {onOpenAllBills && (
                        <button type="button" className="btn btn-secondary compact" onClick={onOpenAllBills}>
                          Verify All Bills
                        </button>
                      )}
                      <button type="button" className="btn btn-secondary compact" onClick={clearWholeDraft}>
                        Discard Draft
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {selectedMember && (
        <WalletAmountNumpadModal
          open={topupModalOpen}
          title="Quick Wallet Top-Up"
          subtitle="Use custom numpad to add funds before settling this POS bill"
          memberLabel={`${selectedMember.fullName} · ${selectedMember.memberCode}`}
          currentBalanceInr={selectedMember.balanceInr}
          initialAmountInr={
            selectedMember.balanceInr < totalBillAmountInr
              ? Math.max(100, Math.ceil((totalBillAmountInr - selectedMember.balanceInr) / 50) * 50)
              : 500
          }
          allowZero={false}
          minAmountInr={1}
          showPaymentMethod={true}
          initialPaymentMethod="CASH"
          submitLabel="Confirm Top-Up"
          onClose={() => setTopupModalOpen(false)}
          onApply={async ({ amountInr, paymentMethod }) => {
            const idempotencyKey = `postopup_${selectedMember.id}_${cryptoRandomHex(6)}`;
            const res = await (onTopupMember
              ? onTopupMember({
                  memberId: selectedMember.id,
                  amountInr,
                  paymentMethod,
                  idempotencyKey,
                  notes: 'POS quick top-up before billing',
                })
              : topupDigitalWalletMember({
                  memberId: selectedMember.id,
                  amountInr,
                  paymentMethod,
                  idempotencyKey,
                  notes: 'POS quick top-up before billing',
                }));
            setSelectedMember(res.member);
            setSubmitError(null);
            resetDraftLockAndMutationId();
            setTopupModalOpen(false);
          }}
        />
      )}

      {step1FooterBar && typeof document !== 'undefined' && document.body
        ? createPortal(step1FooterBar, document.body)
        : step1FooterBar}

      {step2PaymentFooterBar && typeof document !== 'undefined' && document.body
        ? createPortal(step2PaymentFooterBar, document.body)
        : step2PaymentFooterBar}
    </div>
  );
}
