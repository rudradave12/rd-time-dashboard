import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Coffee,
  CreditCard,
  Eye,
  Gamepad2,
  Monitor,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Tv,
  User,
  UtensilsCrossed,
  WifiOff,
} from 'lucide-react';
import {
  POS_SETUPS,
  type PosBill,
  type PosBillCreateInput,
  type PosBillCreateLineInput,
  type PosBillFoodLineInput,
  type PosFoodItem,
  type PosPaymentMode,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetup,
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
  buildPosSidebarCategories,
  DEFAULT_POS_SIDEBAR_CATEGORY,
  getFoodItemsForPosCategory,
  getSetupsForPosCategory,
  type PosSidebarCategoryId,
} from '../../utils/posCategoryModel.ts';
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
import {
  hydrateFoodItemsWithMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import {
  PosSetupSelectCard,
  type PosSetupSelectionDraft,
} from './PosSetupSelectCard.tsx';
import {
  deriveSplitAfterCashChange,
  deriveSplitAfterUpiChange,
  parsePaymentSplitState,
  PosPaymentSplitPanel,
  reconcileSplitStringsOnTotalChange,
} from './PosPaymentSplitPanel.tsx';
import '../../styles/food-catalogue.css';

function isConfiguredFoodPrice(priceInr: number | null | undefined): priceInr is number {
  return typeof priceInr === 'number' && Number.isSafeInteger(priceInr) && priceInr > 0;
}

function generateDraftMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `posbill_${crypto.randomUUID()}`;
  }
  return `posbill_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function PosSidebarCategoryIcon({ id }: { readonly id: PosSidebarCategoryId }) {
  switch (id) {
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
  readonly onViewBill: (bill: PosBill) => void;
  readonly onOpenAllBills: () => void;
  readonly onBackToPosHome?: () => void;
  readonly onUnresolvedCreate: () => void;
  readonly onOpenFoodCounter?: () => void;
  readonly onManageMenu?: () => void;
  readonly onManageRates?: () => void;
  readonly onCreateBillOverride?: (input: PosBillCreateInput) => Promise<PosBill>;
  readonly onAutoPrintOverride?: (bill: PosBill, isReprint: boolean) => Promise<{ printedDirect: boolean; message: string }>;
}

export function buildAuthoritativePricingMaps(matrix: PosPricingMatrixResponse | null): {
  setups: PosSetup[];
  rulesBySetupAndPlayers: Map<string, PosPricingRule>;
  foodItems: PosFoodItem[];
} {
  if (!matrix || matrix.rules.length === 0) {
    const fallbackFood = (matrix?.foodItems ?? []).filter(
      (f) => f.isActive !== false && f.categoryIsActive !== false,
    );
    return {
      setups: [],
      rulesBySetupAndPlayers: new Map(),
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
  for (const r of matrix.rules) {
    if (!r.isActive) continue;
    rulesBySetupAndPlayers.set(`${r.setupId}::${r.playerCount}`, {
      id: r.id,
      category: r.category,
      categoryLabel: r.categoryLabel,
      playerCount: r.playerCount,
      hourlyRateInr: r.hourlyRateInr,
      extensionRate30mInr: r.extensionRateInr,
      currency: 'INR',
    });
  }

  const foodItems: PosFoodItem[] = (matrix.foodItems ?? []).filter(
    (f) => f.isActive !== false && f.categoryIsActive !== false,
  );

  return {
    setups,
    rulesBySetupAndPlayers,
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
  onCreateBillOverride,
  onAutoPrintOverride,
}: PosBillBuilderProps) {
  const initialDefaults = useMemo(() => getDefaultPosSelectionState(), []);
  const [builderStage, setBuilderStage] = useState<PosBuilderStage>(initialDefaults.stage);
  const [activeCategoryId, setActiveCategoryId] = useState<PosSidebarCategoryId>(
    DEFAULT_POS_SIDEBAR_CATEGORY,
  );

  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [selectedLines, setSelectedLines] = useState<Record<string, PosSetupSelectionDraft>>({});
  const [selectedFoods, setSelectedFoods] = useState<Record<string, number>>({});
  const [foodSearchQuery, setFoodSearchQuery] = useState<string>('');
  const [mediaVersion, setMediaVersion] = useState<number>(0);

  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('FULL_UPI');
  const [cashAmountStr, setCashAmountStr] = useState<string>('0');
  const [upiAmountStr, setUpiAmountStr] = useState<string>('0');
  const [referenceNote, setReferenceNote] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdBill, setCreatedBill] = useState<PosBill | null>(null);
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
    foodItems: rawFoodCatalog,
  } = useMemo(() => buildAuthoritativePricingMaps(pricingMatrix), [pricingMatrix]);

  const displaySetups = setups.length > 0 ? setups : POS_SETUPS;

  const foodCatalog = useMemo(
    () => hydrateFoodItemsWithMedia(rawFoodCatalog),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawFoodCatalog, mediaVersion],
  );

  const selectedSetupIdSet = useMemo(
    () => new Set(Object.keys(selectedLines)),
    [selectedLines],
  );

  const sidebarCategories = useMemo(
    () =>
      buildPosSidebarCategories(
        displaySetups,
        foodCatalog,
        selectedSetupIdSet,
        selectedFoods,
      ),
    [displaySetups, foodCatalog, selectedSetupIdSet, selectedFoods],
  );

  const activeCategoryDef = useMemo(
    () => sidebarCategories.find((c) => c.id === activeCategoryId) ?? sidebarCategories[0],
    [sidebarCategories, activeCategoryId],
  );

  const activeCategorySetups = useMemo(
    () => getSetupsForPosCategory(displaySetups, activeCategoryId),
    [displaySetups, activeCategoryId],
  );

  const activeCategoryFoods = useMemo(() => {
    const items = getFoodItemsForPosCategory(foodCatalog, activeCategoryId);
    const q = foodSearchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      `${item.name} ${item.description ?? ''} ${item.categoryName ?? ''}`.toLowerCase().includes(q),
    );
  }, [foodCatalog, activeCategoryId, foodSearchQuery]);

  const hasAuthoritativePricing =
    !pricingLoading && !pricingError && setups.length > 0 && rulesBySetupAndPlayers.size > 0;

  const pricingCalculation = useMemo(() => {
    if (!hasAuthoritativePricing) return null;
    const entries = Object.entries(selectedLines);
    const foodEntries = Object.entries(selectedFoods).filter(([, qty]) => qty > 0);
    if (entries.length === 0 && foodEntries.length === 0) return null;

    const lineInputs: PosBillCreateLineInput[] = [];
    const perSetupRules: PosPricingRule[] = [];

    for (const [setupId, draft] of entries) {
      const rule = rulesBySetupAndPlayers.get(`${setupId}::${draft.playerCount}`);
      if (!rule) {
        return {
          error: `No authoritative server pricing rule found for ${setupId} (${draft.playerCount}P).`,
          result: null,
        };
      }
      perSetupRules.push(rule);
      lineInputs.push({
        setupId,
        playerCount: draft.playerCount,
        initialHours: draft.initialHours,
        extensionCount: draft.extensionCount,
      });
    }

    const foodInputs: PosBillFoodLineInput[] = foodEntries.map(([foodItemId, quantity]) => ({
      foodItemId,
      quantity,
    }));

    try {
      const distinctRules: PosPricingRule[] = [];
      const seenRuleKeys = new Set<string>();
      for (const r of perSetupRules) {
        const k = `${r.category}::${r.playerCount}`;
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
  }, [hasAuthoritativePricing, selectedLines, selectedFoods, rulesBySetupAndPlayers, setups, foodCatalog]);

  const calculatedPricing = pricingCalculation?.result ?? null;
  const selectionSummary = useMemo(
    () => buildPosSelectionSummary(calculatedPricing),
    [calculatedPricing],
  );
  const totalBillAmountInr = selectionSummary.totalBillInr;

  useEffect(() => {
    if (!selectionSummary.hasSelection && !createdBill && builderStage !== 'select') {
      setBuilderStage('select');
    }
  }, [selectionSummary.hasSelection, createdBill, builderStage]);

  useEffect(() => {
    const next = reconcileSplitStringsOnTotalChange(totalBillAmountInr, paymentMode, cashAmountStr);
    setCashAmountStr(next.cashStr);
    setUpiAmountStr(next.upiStr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalBillAmountInr, paymentMode]);

  const parsedPayment = useMemo(
    () => parsePaymentSplitState(totalBillAmountInr, paymentMode, cashAmountStr, upiAmountStr),
    [totalBillAmountInr, paymentMode, cashAmountStr, upiAmountStr],
  );

  const offlineBlocksSelectedPayment =
    isOffline && (paymentMode === 'FULL_UPI' || parsedPayment.upiAmountInr > 0);

  const resetDraftLockAndMutationId = () => {
    if (!unresolvedNotice) {
      draftMutationIdRef.current = generateDraftMutationId();
    }
  };

  const toggleSetup = (setup: PosSetup) => {
    setSubmitError(null);
    setCreatedBill(null);
    setCreatedBillPrintJob(null);
    setPrintStatus(null);
    resetDraftLockAndMutationId();
    setSelectedLines((prev) => {
      if (prev[setup.id]) {
        const next = { ...prev };
        delete next[setup.id];
        return next;
      }
      return {
        ...prev,
        [setup.id]: {
          playerCount: 1,
          initialHours: 1,
          extensionCount: 0,
        },
      };
    });
  };

  const updateLineDraft = (setupId: string, patch: Partial<PosSetupSelectionDraft>) => {
    setSubmitError(null);
    setCreatedBill(null);
    resetDraftLockAndMutationId();
    setSelectedLines((prev) => {
      const existing = prev[setupId];
      if (!existing) return prev;
      return {
        ...prev,
        [setupId]: { ...existing, ...patch },
      };
    });
  };

  const clearWholeDraft = () => {
    setSelectedLines({});
    setSelectedFoods({});
    setCustomerName('');
    setCustomerPhone('');
    setPaymentMode('FULL_UPI');
    setCashAmountStr('0');
    setUpiAmountStr('0');
    setReferenceNote('');
    setFoodSearchQuery('');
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
    setSubmitError(null);
    resetDraftLockAndMutationId();
    setPaymentMode(nextMode);
    const nextStrings = reconcileSplitStringsOnTotalChange(totalBillAmountInr, nextMode, cashAmountStr);
    setCashAmountStr(nextStrings.cashStr);
    setUpiAmountStr(nextStrings.upiStr);
  };

  const handleCashInputChange = (nextCash: string) => {
    setSubmitError(null);
    resetDraftLockAndMutationId();
    const balanced = deriveSplitAfterCashChange(totalBillAmountInr, nextCash, upiAmountStr);
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const handleUpiInputChange = (nextUpi: string) => {
    setSubmitError(null);
    resetDraftLockAndMutationId();
    const balanced = deriveSplitAfterUpiChange(totalBillAmountInr, nextUpi, cashAmountStr);
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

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
            ? `58mm receipt ${bill.billNumber} printed automatically.`
            : directErr
              ? `${directErr} Opened 58mm print dialog for ${bill.billNumber}.`
              : `Opened 58mm print dialog for ${bill.billNumber}.`,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Printer unavailable. Bill saved safely — tap Retry Print.';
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
          text: `Print Pending: ${message}`,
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
        lines: calculatedPricing.lines.map((line) => ({
          setupId: line.setup.id,
          playerCount: line.playerCount,
          initialHours: line.initialHours,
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
        setCreatedBill(savedBill);
        setSelectedLines({});
        setSelectedFoods({});
        setCustomerName('');
        setCustomerPhone('');
        setCashAmountStr('0');
        setUpiAmountStr('0');
        setReferenceNote('');
        setUnresolvedNotice(null);
        draftMutationIdRef.current = generateDraftMutationId();
        onBillCreated(savedBill);
        // Automatic 58mm thermal print immediately after confirmed save (deduplicated per Bill ID / mutation ID)
        void executeReceiptPrint(savedBill, { isAutoPrint: true, isReprint: false });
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
      setSelectedLines({});
      setSelectedFoods({});
      setCustomerName('');
      setCustomerPhone('');
      setCashAmountStr('0');
      setUpiAmountStr('0');
      setReferenceNote('');
      setUnresolvedNotice(null);
      draftMutationIdRef.current = generateDraftMutationId();
      onBillCreated(result.bill);
      void executeReceiptPrint(result.bill, { isAutoPrint: true, isReprint: false });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Retry could not confirm bill creation yet.');
    } finally {
      setIsRetryingUnresolved(false);
    }
  };

  const selectedSetupCodesSummary = useMemo(() => {
    if (!calculatedPricing || calculatedPricing.lines.length === 0) return null;
    return calculatedPricing.lines
      .map((line) => `${line.setup.code} (${line.playerCount}P · ${line.initialHours}h${line.extensionCount > 0 ? `+${line.extensionCount * 30}m` : ''})`)
      .join(' · ');
  }, [calculatedPricing]);

  const step1FooterBar =
    builderStage === 'select' && !createdBill ? (
      <div
        className="rd-pos-sticky-bar rd-pos-v3-footer"
        role="region"
        aria-label="Current bill total and next step"
        data-testid="pos-step1-sticky-footer"
      >
        <div className="rd-pos-v3-footer-inner">
          <div className="rd-pos-v3-footer-metrics">
            <div className="rd-pos-v3-footer-counts">
              <span className="rd-pos-v3-footer-chip tabular-nums" data-testid="pos-footer-setup-count">
                <Gamepad2 size={13} aria-hidden="true" />
                <span>
                  {selectionSummary.selectedSetupCount}{' '}
                  {selectionSummary.selectedSetupCount === 1 ? 'Setup' : 'Setups'}
                </span>
              </span>
              <span className="rd-pos-v3-footer-chip tabular-nums" data-testid="pos-footer-food-count">
                <UtensilsCrossed size={13} aria-hidden="true" />
                <span>
                  {selectionSummary.totalFoodUnits}{' '}
                  {selectionSummary.totalFoodUnits === 1 ? 'Item' : 'Items'}
                </span>
              </span>
            </div>

            <div className="rd-pos-v3-footer-subtotals tabular-nums">
              <span>Game ₹{selectionSummary.gamingSubtotalInr}</span>
              <span aria-hidden="true">·</span>
              <span>Food ₹{selectionSummary.foodSubtotalInr}</span>
            </div>
          </div>

          <div className="rd-pos-v3-footer-right">
            <div className="rd-pos-v3-footer-total-wrap">
              <span className="rd-pos-v3-footer-total-lbl">Total</span>
              <strong className="rd-pos-v3-footer-total-val tabular-nums" data-testid="pos-footer-total">
                ₹{totalBillAmountInr}
              </strong>
            </div>

            <button
              type="button"
              className="rd-pos-v3-next-btn"
              disabled={!selectionSummary.canContinue}
              onClick={handleNextStep}
              data-testid="pos-next-step-btn"
            >
              <span>NEXT STEP</span>
              <ArrowRight size={17} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>
    ) : null;

  return (
    <div
      className={`rd-pos-builder-root rd-pos-v3-root ${builderStage === 'select' && !createdBill ? 'has-sticky-footer' : ''}`}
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

        {/* Strictly TWO Billing Steps: 1. Select Items -> 2. Payment */}
        <nav className="rd-pos-v3-stepper" aria-label="POS billing steps" data-testid="pos-two-step-indicator">
          <button
            type="button"
            className={`rd-pos-v3-step ${builderStage === 'select' ? 'is-current' : 'is-done'}`}
            onClick={() => !createdBill && setBuilderStage('select')}
            aria-current={builderStage === 'select' ? 'step' : undefined}
            data-testid="pos-step-1-btn"
          >
            <span className="rd-pos-v3-step-num">1</span>
            <span>Select Items</span>
          </button>
          <span className="rd-pos-v3-step-sep" aria-hidden="true" />
          <button
            type="button"
            className={`rd-pos-v3-step ${builderStage === 'payment' ? 'is-current' : ''}`}
            disabled={!selectionSummary.canContinue && !createdBill}
            onClick={() => selectionSummary.canContinue && setBuilderStage('payment')}
            aria-current={builderStage === 'payment' ? 'step' : undefined}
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
          STEP 1 — UNIFIED DARK SPLIT-PANE (LEFT CATEGORIES, RIGHT ITEMS)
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
                  onClick={() => {
                    setActiveCategoryId(cat.id);
                    setFoodSearchQuery('');
                  }}
                  data-testid={`pos-cat-${cat.id}`}
                >
                  <span className="rd-pos-v3-cat-ico" aria-hidden="true">
                    <PosSidebarCategoryIcon id={cat.id} />
                  </span>
                  <span className="rd-pos-v3-cat-copy">
                    <span className="rd-pos-v3-cat-label">{cat.label}</span>
                    <span className="rd-pos-v3-cat-meta tabular-nums">
                      {cat.totalItemCount} {cat.kind === 'GAMING' ? (cat.totalItemCount === 1 ? 'station' : 'stations') : (cat.totalItemCount === 1 ? 'item' : 'items')}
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

          {/* RIGHT PANEL — Dynamic Stations or Food/Beverage Items */}
          <div
            className="rd-pos-v3-items-pane"
            role="tabpanel"
            aria-label={activeCategoryDef.label}
            data-testid="pos-items-panel"
          >
            <div className="rd-pos-v3-items-head">
              <div className="rd-pos-v3-items-title-wrap">
                <span className="rd-pos-v3-items-kicker">
                  {activeCategoryDef.kind === 'GAMING' ? 'GAMING STATIONS' : 'LOUNGE MENU'}
                </span>
                <h2 className="rd-pos-v3-items-title">{activeCategoryDef.label}</h2>
              </div>

              <div className="rd-pos-v3-items-actions">
                {activeCategoryDef.kind === 'GAMING' && onManageRates && (
                  <button
                    type="button"
                    className="rd-pos-dark-ghost-btn"
                    onClick={onManageRates}
                  >
                    <SlidersHorizontal size={14} />
                    <span>Edit Rates</span>
                  </button>
                )}
                {activeCategoryDef.kind === 'FOOD' && onManageMenu && (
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

            {activeCategoryDef.kind === 'GAMING' ? (
              <div className="rd-pos-v3-station-grid" data-testid="pos-gaming-station-grid">
                {activeCategorySetups.length === 0 ? (
                  <div className="rd-pos-v3-empty-pane">
                    <strong>No stations configured in {activeCategoryDef.label}</strong>
                    <span>Check Gaming Setup Management in Settings to add or enable stations.</span>
                  </div>
                ) : (
                  activeCategorySetups.map((setup) => {
                    const draft = selectedLines[setup.id];
                    const effectivePlayers = draft ? draft.playerCount : 1;
                    const rule = rulesBySetupAndPlayers.get(`${setup.id}::${effectivePlayers}`);
                    return (
                      <PosSetupSelectCard
                        key={setup.id}
                        setup={setup}
                        draft={draft}
                        rule={rule}
                        disabled={!hasAuthoritativePricing}
                        surface="dark"
                        onToggle={toggleSetup}
                        onUpdateDraft={updateLineDraft}
                      />
                    );
                  })
                )}
              </div>
            ) : (
              <div className="rd-pos-v3-food-wrap" data-testid="pos-food-items-panel">
                <div className="rd-pos-v3-search-wrap">
                  <Search size={15} className="rd-pos-v3-search-ico" aria-hidden="true" />
                  <input
                    type="search"
                    className="rd-pos-v3-search-input"
                    value={foodSearchQuery}
                    onChange={(e) => setFoodSearchQuery(e.target.value)}
                    placeholder={`Search ${activeCategoryDef.label.toLowerCase()}...`}
                    aria-label={`Search ${activeCategoryDef.label}`}
                  />
                </div>

                {activeCategoryFoods.length === 0 ? (
                  <div className="rd-pos-v3-empty-pane">
                    <strong>
                      {foodSearchQuery.trim()
                        ? `No items match "${foodSearchQuery.trim()}"`
                        : `No active items in ${activeCategoryDef.label}`}
                    </strong>
                    <span>
                      {foodSearchQuery.trim()
                        ? 'Try a different keyword or clear the search box.'
                        : 'Add items in Food Menu Management to show them here.'}
                    </span>
                  </div>
                ) : (
                  <div className="rd-pos-v3-food-grid">
                    {activeCategoryFoods.map((food) => {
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
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* =================================================================
          STEP 2 — COMPACT PAYMENT SCREEN + SAVED BILL CONFIRMATION
         ================================================================= */}
      {(builderStage === 'payment' || Boolean(createdBill)) && (
        <section
          className="rd-pos-v3-payment-stage"
          aria-label="POS payment and confirmation"
          data-testid="pos-payment-stage"
        >
          {createdBill ? (
            <div className="rd-pos-v3-confirmed-card" role="status" data-testid="pos-bill-saved-card">
              <div className="rd-pos-v3-confirmed-head">
                <div className="rd-pos-v3-confirmed-badge-row">
                  <CheckCircle2 size={22} color="#22C55E" />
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
                <span aria-hidden="true">·</span>
                <span>{formatIstReportDate(createdBill.businessDate)}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Cash ₹{createdBill.cashAmountInr} · UPI ₹{createdBill.upiAmountInr}
                </span>
              </div>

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

              <div className="rd-pos-v3-confirmed-actions">
                <button
                  type="button"
                  className="rd-pos-orange-cta"
                  disabled={isPrintingReceipt}
                  onClick={() =>
                    void executeReceiptPrint(createdBill, {
                      isAutoPrint: false,
                      isReprint: createdBillPrintJob?.status === 'PRINTED',
                    })
                  }
                  data-testid="pos-reprint-receipt-btn"
                >
                  <Printer size={16} />
                  <span>
                    {isPrintingReceipt
                      ? 'Printing...'
                      : createdBillPrintJob?.status === 'PRINT_PENDING'
                        ? 'Retry Print'
                        : 'Reprint 58mm Receipt'}
                  </span>
                </button>

                <button
                  type="button"
                  className="rd-pos-v3-sec-btn"
                  onClick={() => onViewBill(createdBill)}
                >
                  <Eye size={15} />
                  <span>View Bill</span>
                </button>

                <button
                  type="button"
                  className="rd-pos-v3-sec-btn"
                  onClick={clearWholeDraft}
                  data-testid="pos-new-sale-after-save-btn"
                >
                  <Plus size={15} />
                  <span>New Sale</span>
                </button>

                <button
                  type="button"
                  className="rd-pos-v3-sec-btn"
                  onClick={onBackToPosHome ?? onOpenAllBills}
                  data-testid="pos-return-home-btn"
                >
                  <span>{onBackToPosHome ? 'POS Home' : 'All Bills'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="rd-pos-v3-payment-card">
              {/* Compact Financial Summary Panel (NO long repeated itemized list) */}
              <div className="rd-pos-v3-pay-summary-hero" data-testid="pos-step2-compact-summary">
                <div className="rd-pos-v3-pay-hero-top">
                  <div>
                    <span className="rd-pos-v3-pay-kicker">STEP 2 · COLLECT PAYMENT</span>
                    <h2 className="rd-pos-v3-pay-heading">Bill Total</h2>
                  </div>
                  <strong className="rd-pos-v3-pay-grand tabular-nums" data-testid="pos-step2-bill-total">
                    ₹{totalBillAmountInr}
                  </strong>
                </div>

                <div className="rd-pos-v3-pay-summary-chips">
                  <div className="rd-pos-v3-pay-chip">
                    <span className="rd-pos-v3-pay-chip-lbl">Gaming Setups</span>
                    <strong className="tabular-nums">
                      {selectionSummary.selectedSetupCount} · ₹{selectionSummary.gamingSubtotalInr}
                    </strong>
                  </div>
                  <div className="rd-pos-v3-pay-chip">
                    <span className="rd-pos-v3-pay-chip-lbl">Food &amp; Drinks</span>
                    <strong className="tabular-nums">
                      {selectionSummary.totalFoodUnits} · ₹{selectionSummary.foodSubtotalInr}
                    </strong>
                  </div>
                </div>

                {selectedSetupCodesSummary && (
                  <div className="rd-pos-v3-pay-setup-line">
                    <Gamepad2 size={13} aria-hidden="true" />
                    <span>{selectedSetupCodesSummary}</span>
                  </div>
                )}
              </div>

              {/* Compact Optional Customer Details */}
              <div className="rd-pos-v3-customer-box" aria-label="Customer details">
                <div className="rd-pos-v3-customer-head">
                  <h3>Customer / Walk-in (Optional)</h3>
                  <span>Defaults to Walk-in Customer</span>
                </div>
                <div className="rd-pos-customer-grid">
                  <div className="rd-pos-field">
                    <label htmlFor="pos-pay-customer-name">
                      <User size={12} />
                      <span>Customer Name</span>
                    </label>
                    <input
                      id="pos-pay-customer-name"
                      type="text"
                      className="apple-input"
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
                      <span>Mobile Number</span>
                    </label>
                    <input
                      id="pos-pay-customer-phone"
                      type="tel"
                      className="apple-input"
                      value={customerPhone}
                      onChange={(e) => {
                        setCustomerPhone(e.target.value);
                        resetDraftLockAndMutationId();
                      }}
                      placeholder="Optional 10-digit mobile"
                      maxLength={20}
                    />
                  </div>
                </div>
              </div>

              {/* Payment Mode & Split Breakdown */}
              <PosPaymentSplitPanel
                totalAmountInr={totalBillAmountInr}
                mode={paymentMode}
                cashAmountStr={cashAmountStr}
                upiAmountStr={upiAmountStr}
                referenceNote={referenceNote}
                disabled={isSubmitting}
                isOffline={isOffline}
                idPrefix="pos-step2"
                onChangeMode={handlePaymentModeChange}
                onChangeCash={handleCashInputChange}
                onChangeUpi={handleUpiInputChange}
                onChangeReferenceNote={setReferenceNote}
              />

              {pricingCalculation?.error && (
                <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
                  <span>{pricingCalculation.error}</span>
                </div>
              )}

              {submitError && (
                <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
                  <span>{submitError}</span>
                </div>
              )}

              {unresolvedNotice && (
                <div className="pos-sync-banner" role="alert">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', width: '100%' }}>
                    <div>
                      <strong>Uncertain Cloud Save ({unresolvedNotice.mutationId})</strong>
                      <div style={{ fontSize: '0.75rem', marginTop: '0.2rem', color: 'var(--text-secondary)' }}>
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
                      <button type="button" className="btn btn-secondary compact" onClick={onOpenAllBills}>
                        Verify All Bills
                      </button>
                      <button type="button" className="btn btn-secondary compact" onClick={clearWholeDraft}>
                        Discard Draft
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 2 Action Bar */}
              <div className="rd-pos-v3-pay-actions">
                <button
                  type="button"
                  className="rd-pos-v3-back-btn"
                  disabled={isSubmitting}
                  onClick={handleBackToSelection}
                  data-testid="pos-back-to-selection-btn"
                >
                  <ArrowLeft size={16} />
                  <span>Back to Selection</span>
                </button>

                <button
                  type="button"
                  className="rd-pos-orange-cta rd-pos-v3-confirm-btn"
                  disabled={!canSubmit}
                  onClick={() => void handleCreateBill()}
                  data-testid="pos-confirm-payment-btn"
                >
                  <CreditCard size={17} />
                  <span>
                    {isSubmitting
                      ? 'Saving & Printing...'
                      : isOffline
                        ? `Save Offline Cash & Print · ₹${totalBillAmountInr}`
                        : `Confirm Payment & Print · ₹${totalBillAmountInr}`}
                  </span>
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {step1FooterBar && typeof document !== 'undefined' && document.body
        ? createPortal(step1FooterBar, document.body)
        : step1FooterBar}
    </div>
  );
}
