import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Eye,
  Minus,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  User,
  UtensilsCrossed,
} from 'lucide-react';
import {
  POS_SETUPS,
  type PosBill,
  type PosBillCreateLineInput,
  type PosBillFoodLineInput,
  type PosFoodCategory,
  type PosFoodCategoryRecord,
  type PosFoodItem,
  type PosPaymentMode,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetup,
  type PosSetupCategory,
} from '@rd-dashboard/shared';
import { calculatePosBillPricing } from '../../utils/posPricing.ts';
import {
  createPosBill,
  PosApiError,
  retryUnresolvedOperation,
} from '../../services/posApi.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';
import { formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import {
  deriveSplitAfterCashChange,
  deriveSplitAfterUpiChange,
  parsePaymentSplitState,
  PosPaymentSplitPanel,
  reconcileSplitStringsOnTotalChange,
} from './PosPaymentSplitPanel.tsx';

interface PosCategorySection {
  readonly category: PosSetupCategory;
  readonly label: string;
}

const POS_CATEGORY_SECTIONS: readonly PosCategorySection[] = [
  { category: '32_ps4', label: '32-inch PS4' },
  { category: '50_ps5', label: '50-inch PS5' },
  { category: '50_ps4', label: '50-inch PS4' },
  { category: '65_ps5', label: '65-inch PS5' },
  { category: 'pro_pc', label: 'Pro PC' },
  { category: 'regular_pc', label: 'Regular PC' },
];

function isConfiguredFoodPrice(priceInr: number | null | undefined): priceInr is number {
  return typeof priceInr === 'number' && Number.isSafeInteger(priceInr) && priceInr > 0;
}

interface SelectedLineDraft {
  readonly playerCount: number;
  readonly initialHours: number;
  readonly extensionCount: number;
}

export interface PosBillBuilderProps {
  readonly pricingMatrix: PosPricingMatrixResponse | null;
  readonly pricingLoading: boolean;
  readonly pricingError: string | null;
  readonly onRetryPricing: () => void;
  readonly onBillCreated: (bill: PosBill) => void;
  readonly onViewBill: (bill: PosBill) => void;
  readonly onOpenAllBills: () => void;
  readonly onUnresolvedCreate: () => void;
}

function generateDraftMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `posbill_${crypto.randomUUID()}`;
  }
  return `posbill_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function buildAuthoritativePricingMaps(matrix: PosPricingMatrixResponse | null): {
  setups: PosSetup[];
  rulesBySetupAndPlayers: Map<string, PosPricingRule>;
  foodCategories: PosFoodCategoryRecord[];
  foodItems: PosFoodItem[];
} {
  const resolveCategories = (
    rawCats: readonly PosFoodCategoryRecord[] | undefined,
    items: readonly PosFoodItem[],
  ): PosFoodCategoryRecord[] => {
    if (rawCats && rawCats.length > 0) {
      return [...rawCats]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }
    const map = new Map<string, PosFoodCategoryRecord>();
    for (const item of items) {
      if (item.isActive === false || item.categoryIsActive === false) continue;
      const cid = item.categoryId || item.category;
      if (!cid || map.has(cid)) continue;
      map.set(cid, {
        id: cid,
        name: item.categoryName || item.categoryLabel || cid,
        sortOrder: item.categorySortOrder ?? 0,
        isActive: true,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  };

  if (!matrix || matrix.rules.length === 0) {
    const fallbackFood = (matrix?.foodItems ?? []).filter(
      (f) => f.isActive !== false && f.categoryIsActive !== false,
    );
    return {
      setups: [],
      rulesBySetupAndPlayers: new Map(),
      foodCategories: resolveCategories(matrix?.foodCategories, fallbackFood),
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
    foodCategories: resolveCategories(matrix.foodCategories, foodItems),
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
  onUnresolvedCreate,
}: PosBillBuilderProps) {
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [selectedLines, setSelectedLines] = useState<Record<string, SelectedLineDraft>>({});
  const [selectedFoods, setSelectedFoods] = useState<Record<string, number>>({});
  const [foodCategoryFilter, setFoodCategoryFilter] = useState<'ALL' | PosFoodCategory>('ALL');
  const [foodSearchQuery, setFoodSearchQuery] = useState<string>('');

  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('FULL_UPI');
  const [cashAmountStr, setCashAmountStr] = useState<string>('0');
  const [upiAmountStr, setUpiAmountStr] = useState<string>('0');
  const [referenceNote, setReferenceNote] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdBill, setCreatedBill] = useState<PosBill | null>(null);
  const [printStatus, setPrintStatus] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [isPrintingReceipt, setIsPrintingReceipt] = useState<boolean>(false);
  const [unresolvedNotice, setUnresolvedNotice] = useState<{ mutationId: string; message: string } | null>(null);
  const [isRetryingUnresolved, setIsRetryingUnresolved] = useState<boolean>(false);

  const draftMutationIdRef = useRef<string>(generateDraftMutationId());
  const submitLockRef = useRef<boolean>(false);

  const {
    setups,
    rulesBySetupAndPlayers,
    foodCategories,
    foodItems: foodCatalog,
  } = useMemo(() => buildAuthoritativePricingMaps(pricingMatrix), [pricingMatrix]);

  const regularFoodCatalog = useMemo(
    () => foodCatalog.filter((f) => f.itemType !== 'ADD_ON'),
    [foodCatalog],
  );
  const addOnFoodCatalog = useMemo(
    () => foodCatalog.filter((f) => f.itemType === 'ADD_ON'),
    [foodCatalog],
  );
  const visibleFoodCategories = useMemo(
    () =>
      foodCategories.filter((cat) =>
        foodCatalog.some((f) => (f.categoryId || f.category) === cat.id),
      ),
    [foodCategories, foodCatalog],
  );

  useEffect(() => {
    if (
      foodCategoryFilter !== 'ALL'
      && !visibleFoodCategories.some((cat) => cat.id === foodCategoryFilter)
    ) {
      setFoodCategoryFilter('ALL');
    }
  }, [foodCategoryFilter, visibleFoodCategories]);

  const normalizedFoodQuery = foodSearchQuery.trim().toLowerCase();
  const matchesFoodFilter = (food: PosFoodItem): boolean => {
    const catKey = food.categoryId || food.category;
    if (foodCategoryFilter !== 'ALL' && catKey !== foodCategoryFilter) return false;
    if (!normalizedFoodQuery) return true;
    const hay = `${food.name} ${food.categoryName || food.categoryLabel} ${food.itemType === 'ADD_ON' ? 'add-on addon extra' : 'food'}`.toLowerCase();
    return hay.includes(normalizedFoodQuery);
  };
  const filteredRegularFoods = regularFoodCatalog.filter(matchesFoodFilter);
  const filteredAddOnFoods = addOnFoodCatalog.filter(matchesFoodFilter);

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
        return { error: `No authoritative server pricing rule found for ${setupId} (${draft.playerCount}P).`, result: null };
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
      const result = calculatePosBillPricing(lineInputs, distinctRules, setups, foodInputs, foodCatalog);
      return { error: null, result };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Unable to compute POS bill totals.',
        result: null,
      };
    }
  }, [hasAuthoritativePricing, selectedLines, selectedFoods, rulesBySetupAndPlayers, setups, foodCatalog]);

  const calculatedPricing = pricingCalculation?.result ?? null;
  const totalBillAmountInr = calculatedPricing?.totalAmountInr ?? 0;

  // Keep split amounts balanced smoothly when setups/durations change
  useEffect(() => {
    const next = reconcileSplitStringsOnTotalChange(totalBillAmountInr, paymentMode, cashAmountStr);
    setCashAmountStr(next.cashStr);
    setUpiAmountStr(next.upiStr);
    // Intentionally omit cashAmountStr from deps so typing invalid values isn't overwritten mid-keystroke
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalBillAmountInr, paymentMode]);

  const parsedPayment = useMemo(
    () => parsePaymentSplitState(totalBillAmountInr, paymentMode, cashAmountStr, upiAmountStr),
    [totalBillAmountInr, paymentMode, cashAmountStr, upiAmountStr],
  );

  const resetDraftLockAndMutationId = () => {
    if (!unresolvedNotice) {
      draftMutationIdRef.current = generateDraftMutationId();
    }
  };

  const toggleSetup = (setup: PosSetup) => {
    setSubmitError(null);
    setCreatedBill(null);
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

  const updateLineDraft = (setupId: string, patch: Partial<SelectedLineDraft>) => {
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
    setSubmitError(null);
    setCreatedBill(null);
    setPrintStatus(null);
    setUnresolvedNotice(null);
    draftMutationIdRef.current = generateDraftMutationId();
  };

  const setFoodQuantity = (food: PosFoodItem, nextQuantity: number) => {
    if (!isConfiguredFoodPrice(food.priceInr) && nextQuantity > 0) {
      return;
    }
    setSubmitError(null);
    setCreatedBill(null);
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

  const canSubmit =
    hasAuthoritativePricing
    && Boolean(calculatedPricing)
    && parsedPayment.isValid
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
      const submission = await createPosBill({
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
      });

      if (submission.status === 'CONFIRMED' && submission.bill) {
        setCreatedBill(submission.bill);
        setSelectedLines({});
        setSelectedFoods({});
        setCustomerName('');
        setCustomerPhone('');
        setCashAmountStr('0');
        setUpiAmountStr('0');
        setReferenceNote('');
        setUnresolvedNotice(null);
        draftMutationIdRef.current = generateDraftMutationId();
        onBillCreated(submission.bill);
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
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Retry could not confirm bill creation yet.');
    } finally {
      setIsRetryingUnresolved(false);
    }
  };

  const handlePrintCreatedReceipt = async (bill: PosBill) => {
    if (isPrintingReceipt) return;
    setIsPrintingReceipt(true);
    setPrintStatus(null);
    try {
      const formatted = formatPosBillReceipt(bill, { isReprint: false });
      const printedDirect = await printerService.printPosBillTicket(
        formatted.title,
        formatted.html,
        [...formatted.lines],
      );
      if (printedDirect) {
        setPrintStatus({
          type: 'info',
          text: `Receipt ${bill.billNumber} printed directly to KP206B-UB 58mm printer.`,
        });
      } else {
        const directErr = printerService.getLastError();
        setPrintStatus({
          type: 'info',
          text: directErr
            ? `${directErr} Opened 58mm browser print dialog fallback.`
            : `Opened 58mm browser print dialog for ${bill.billNumber}.`,
        });
      }
    } catch (err) {
      setPrintStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to open receipt printer.',
      });
    } finally {
      setIsPrintingReceipt(false);
    }
  };

  const displayCatalog = setups.length > 0 ? setups : POS_SETUPS;

  return (
    <div className="pos-builder-grid">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {!hasAuthoritativePricing && (
          <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <AlertCircle size={16} />
              <span>
                {pricingLoading
                  ? 'Loading authoritative POS pricing matrix from Supabase...'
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

        <section className="pos-section-card" aria-label="Customer details">
          <div className="pos-section-heading">
            <h2>1. Customer Details (Optional)</h2>
            <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
              Walk-in billing allowed without entry
            </span>
          </div>

          <div className="booking-grid-2">
            <div className="booking-field-group" style={{ marginBottom: 0 }}>
              <label className="booking-field-label" htmlFor="pos-customer-name">
                <User size={12} style={{ display: 'inline', marginRight: '0.3rem' }} />
                Customer Name (Optional)
              </label>
              <input
                id="pos-customer-name"
                type="text"
                className="apple-input"
                value={customerName}
                onChange={(e) => {
                  setCustomerName(e.target.value);
                  resetDraftLockAndMutationId();
                }}
                placeholder="Walk-in Customer (optional)"
                maxLength={60}
              />
            </div>
            <div className="booking-field-group" style={{ marginBottom: 0 }}>
              <label className="booking-field-label" htmlFor="pos-customer-phone">
                <Phone size={12} style={{ display: 'inline', marginRight: '0.3rem' }} />
                Mobile Number (Optional)
              </label>
              <input
                id="pos-customer-phone"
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
        </section>

        <section className="pos-section-card" aria-label="Setup selection">
          <div className="pos-section-heading">
            <h2>2. Select Setups, Players &amp; Billing Hours</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
              <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                {Object.keys(selectedLines).length} setup{Object.keys(selectedLines).length === 1 ? '' : 's'}
                {Object.keys(selectedFoods).length > 0 ? ` · ${Object.values(selectedFoods).reduce((a, b) => a + b, 0)} food item(s)` : ''}
              </span>
              {(Object.keys(selectedLines).length > 0 || Object.keys(selectedFoods).length > 0) && (
                <button type="button" className="btn btn-secondary compact" onClick={clearWholeDraft}>
                  <Trash2 size={13} />
                  <span>Clear Draft</span>
                </button>
              )}
            </div>
          </div>

          {POS_CATEGORY_SECTIONS.map((group) => {
            const groupSetups = displayCatalog.filter((s) => s.category === group.category);
            if (groupSetups.length === 0) return null;

            return (
              <div key={group.category} className="pos-category-group">
                <div className="pos-category-group-header">
                  <span>{group.label}</span>
                  <span>Max {groupSetups[0].maxPlayers}P</span>
                </div>

                <div className="pos-setup-grid">
                  {groupSetups.map((setup) => {
                    const draft = selectedLines[setup.id];
                    const isSelected = Boolean(draft);
                    const playerCount = draft?.playerCount ?? 1;
                    const rule = rulesBySetupAndPlayers.get(`${setup.id}::${playerCount}`);
                    const lineTotalPreview = rule && draft
                      ? rule.hourlyRateInr * draft.initialHours + rule.extensionRate30mInr * draft.extensionCount
                      : null;

                    return (
                      <div
                        key={setup.id}
                        className={`pos-setup-tile ${isSelected ? 'is-selected' : ''}`}
                      >
                        <div className="pos-setup-tile-top">
                          <div>
                            <span className="pos-setup-code">{setup.code}</span>
                            <span className="pos-setup-cap-tag"> · Max {setup.maxPlayers}P</span>
                          </div>
                          <span className="pos-setup-rate">
                            {rule ? `₹${rule.hourlyRateInr}/h` : 'Rate —'}
                          </span>
                        </div>

                        <button
                          type="button"
                          className={`btn compact ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ width: '100%', padding: '0.35rem 0.5rem', fontSize: '0.74rem' }}
                          disabled={!hasAuthoritativePricing}
                          onClick={() => toggleSetup(setup)}
                          aria-pressed={isSelected}
                        >
                          {isSelected ? (
                            <>
                              <Check size={13} />
                              <span>Selected · ₹{lineTotalPreview ?? 0}</span>
                            </>
                          ) : (
                            <>
                              <Plus size={13} />
                              <span>Add Setup</span>
                            </>
                          )}
                        </button>

                        {isSelected && draft && (
                          <div className="pos-line-controls">
                            <div className="pos-control-row">
                              <span>Players</span>
                              <div className="pos-player-pills">
                                {Array.from({ length: setup.maxPlayers }, (_, idx) => idx + 1).map((cnt) => (
                                  <button
                                    key={cnt}
                                    type="button"
                                    className={`pos-mini-pill ${draft.playerCount === cnt ? 'active' : ''}`}
                                    onClick={() => updateLineDraft(setup.id, { playerCount: cnt })}
                                  >
                                    {cnt}P
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="pos-control-row">
                              <span>Initial Hrs</span>
                              <div className="pos-stepper">
                                <button
                                  type="button"
                                  className="pos-stepper-btn"
                                  aria-label={`Decrease initial hours for ${setup.code}`}
                                  disabled={draft.initialHours <= 1}
                                  onClick={() => updateLineDraft(setup.id, { initialHours: Math.max(1, draft.initialHours - 1) })}
                                >
                                  <Minus size={12} />
                                </button>
                                <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '28px', textAlign: 'center' }}>
                                  {draft.initialHours}h
                                </strong>
                                <button
                                  type="button"
                                  className="pos-stepper-btn"
                                  aria-label={`Increase initial hours for ${setup.code}`}
                                  disabled={draft.initialHours >= 24}
                                  onClick={() => updateLineDraft(setup.id, { initialHours: Math.min(24, draft.initialHours + 1) })}
                                >
                                  <Plus size={12} />
                                </button>
                              </div>
                            </div>

                            <div className="pos-control-row">
                              <span>+30m Ext</span>
                              <div className="pos-stepper">
                                <button
                                  type="button"
                                  className="pos-stepper-btn"
                                  aria-label={`Decrease extensions for ${setup.code}`}
                                  disabled={draft.extensionCount <= 0}
                                  onClick={() => updateLineDraft(setup.id, { extensionCount: Math.max(0, draft.extensionCount - 1) })}
                                >
                                  <Minus size={12} />
                                </button>
                                <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '28px', textAlign: 'center' }}>
                                  {draft.extensionCount}×
                                </strong>
                                <button
                                  type="button"
                                  className="pos-stepper-btn"
                                  aria-label={`Increase extensions for ${setup.code}`}
                                  disabled={draft.extensionCount >= 24}
                                  onClick={() => updateLineDraft(setup.id, { extensionCount: Math.min(24, draft.extensionCount + 1) })}
                                >
                                  <Plus size={12} />
                                </button>
                              </div>
                            </div>

                            {rule && (
                              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', paddingTop: '0.15rem' }}>
                                <span>Base ₹{rule.hourlyRateInr * draft.initialHours} · Ext ₹{rule.extensionRate30mInr}/30m</span>
                                <strong style={{ color: 'var(--text-primary)' }}>
                                  {formatDurationHumanFriendly(draft.initialHours * 60 + draft.extensionCount * 30)}
                                </strong>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>

        <section className="pos-section-card" aria-label="Food menu selection">
          <div className="pos-section-heading">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <UtensilsCrossed size={16} color="var(--accent-cyan)" />
              <span>3. Food &amp; Add-ons Menu (Optional)</span>
            </h2>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {pricingLoading
                ? 'Loading live Supabase menu...'
                : `${foodCatalog.length} active item${foodCatalog.length === 1 ? '' : 's'} · Independent from gaming sessions`}
            </span>
          </div>

          {pricingLoading && foodCatalog.length === 0 ? (
            <div className="pos-info-banner" role="status" style={{ marginBottom: 0 }}>
              <span>Loading live food categories, items, and add-ons from Supabase...</span>
            </div>
          ) : pricingError && foodCatalog.length === 0 ? (
            <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
              <span>{pricingError}</span>
              <button type="button" className="btn btn-secondary compact" onClick={onRetryPricing}>
                <RefreshCw size={13} />
                <span>Retry Menu</span>
              </button>
            </div>
          ) : foodCatalog.length === 0 ? (
            <div className="empty-state-box" style={{ padding: '1.2rem' }}>
              <p className="empty-state-description" style={{ marginBottom: 0 }}>
                No active food or add-on items are currently configured in the menu catalogue.
              </p>
            </div>
          ) : (
            <>
              <div className="pos-food-toolbar">
                <div className="pos-food-search-wrap">
                  <Search size={14} className="pos-food-search-icon" />
                  <input
                    type="search"
                    className="apple-input pos-food-search-input"
                    value={foodSearchQuery}
                    onChange={(e) => setFoodSearchQuery(e.target.value)}
                    placeholder="Search food items, categories, or add-ons..."
                    aria-label="Search food items"
                  />
                </div>
                <div className="filter-pill-group" role="tablist" aria-label="Filter food categories">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={foodCategoryFilter === 'ALL'}
                    className={`filter-tab-pill ${foodCategoryFilter === 'ALL' ? 'active' : ''}`}
                    onClick={() => setFoodCategoryFilter('ALL')}
                  >
                    All ({foodCatalog.length})
                  </button>
                  {visibleFoodCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      role="tab"
                      aria-selected={foodCategoryFilter === cat.id}
                      className={`filter-tab-pill ${foodCategoryFilter === cat.id ? 'active' : ''}`}
                      onClick={() => setFoodCategoryFilter(cat.id)}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>

              {filteredRegularFoods.length === 0 && filteredAddOnFoods.length === 0 ? (
                <div className="empty-state-box" style={{ padding: '1.25rem' }}>
                  <p className="empty-state-description" style={{ marginBottom: 0 }}>
                    No food items or add-ons match your current filter.
                  </p>
                </div>
              ) : (
                <>
                  {visibleFoodCategories
                    .filter((cat) => foodCategoryFilter === 'ALL' || foodCategoryFilter === cat.id)
                    .map((cat) => {
                      const secFoods = filteredRegularFoods.filter(
                        (f) => (f.categoryId || f.category) === cat.id,
                      );
                      if (secFoods.length === 0) return null;

                      return (
                        <div key={cat.id} className="pos-category-group">
                          <div className="pos-category-group-header">
                            <span>{cat.name}</span>
                            <span>{secFoods.length} {secFoods.length === 1 ? 'item' : 'items'}</span>
                          </div>

                          <div className="pos-food-grid">
                            {secFoods.map((food) => {
                              const hasPrice = isConfiguredFoodPrice(food.priceInr);
                              const qty = selectedFoods[food.id] ?? 0;
                              const isSelected = hasPrice && qty > 0;
                              const lineTotal = hasPrice && qty > 0 ? food.priceInr! * qty : 0;

                              return (
                                <div
                                  key={food.id}
                                  data-pos-food-id={food.id}
                                  className={`pos-food-card ${isSelected ? 'is-selected' : ''} ${!hasPrice ? 'is-unconfigured' : ''}`}
                                >
                                  <div className="pos-food-card-head">
                                    <div>
                                      <div className="pos-food-name">{food.name}</div>
                                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                        {food.categoryName || food.categoryLabel}
                                      </div>
                                    </div>
                                    {hasPrice ? (
                                      <span className="pos-food-price">₹{food.priceInr}</span>
                                    ) : (
                                      <span className="pos-food-unconfigured-badge">Price not configured</span>
                                    )}
                                  </div>

                                  {!hasPrice ? (
                                    <button
                                      type="button"
                                      className="btn btn-secondary compact"
                                      disabled
                                      aria-disabled="true"
                                      style={{ width: '100%', fontSize: '0.74rem' }}
                                    >
                                      <span>Price not configured</span>
                                    </button>
                                  ) : !isSelected ? (
                                    <button
                                      type="button"
                                      className="btn btn-secondary compact"
                                      disabled={!hasAuthoritativePricing}
                                      onClick={() => setFoodQuantity(food, 1)}
                                      style={{ width: '100%', fontSize: '0.76rem' }}
                                      aria-label={`Add ${food.name}`}
                                    >
                                      <Plus size={13} />
                                      <span>Add Item · ₹{food.priceInr}</span>
                                    </button>
                                  ) : (
                                    <div className="pos-food-card-actions">
                                      <div className="pos-stepper">
                                        <button
                                          type="button"
                                          className="pos-stepper-btn"
                                          aria-label={`Decrease quantity for ${food.name}`}
                                          onClick={() => setFoodQuantity(food, qty - 1)}
                                        >
                                          <Minus size={12} />
                                        </button>
                                        <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '24px', textAlign: 'center' }}>
                                          {qty}
                                        </strong>
                                        <button
                                          type="button"
                                          className="pos-stepper-btn"
                                          aria-label={`Increase quantity for ${food.name}`}
                                          disabled={qty >= 100}
                                          onClick={() => setFoodQuantity(food, qty + 1)}
                                        >
                                          <Plus size={12} />
                                        </button>
                                      </div>
                                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                                          ₹{lineTotal}
                                        </strong>
                                        <button
                                          type="button"
                                          className="btn btn-danger compact"
                                          aria-label={`Remove ${food.name}`}
                                          onClick={() => setFoodQuantity(food, 0)}
                                          style={{ padding: '0.25rem 0.45rem' }}
                                        >
                                          <Trash2 size={12} />
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                  {filteredAddOnFoods.length > 0 && (
                    <div className="pos-category-group pos-addons-group" aria-label="Extra Add-ons">
                      <div className="pos-category-group-header">
                        <span>Optional Extra Add-ons</span>
                        <span>{filteredAddOnFoods.length} add-on{filteredAddOnFoods.length === 1 ? '' : 's'}</span>
                      </div>

                      <div className="pos-food-grid">
                        {filteredAddOnFoods.map((food) => {
                          const hasPrice = isConfiguredFoodPrice(food.priceInr);
                          const qty = selectedFoods[food.id] ?? 0;
                          const isSelected = hasPrice && qty > 0;
                          const lineTotal = hasPrice && qty > 0 ? food.priceInr! * qty : 0;

                          return (
                            <div
                              key={food.id}
                              data-pos-food-id={food.id}
                              className={`pos-food-card is-addon ${isSelected ? 'is-selected' : ''} ${!hasPrice ? 'is-unconfigured' : ''}`}
                            >
                              <div className="pos-food-card-head">
                                <div>
                                  <div className="pos-food-name">
                                    {food.name}{' '}
                                    <span className="pos-addon-badge">Add-on</span>
                                  </div>
                                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                    {food.categoryName || food.categoryLabel}
                                  </div>
                                </div>
                                {hasPrice ? (
                                  <span className="pos-food-price">₹{food.priceInr}</span>
                                ) : (
                                  <span className="pos-food-unconfigured-badge">Price not configured</span>
                                )}
                              </div>

                              {!hasPrice ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary compact"
                                  disabled
                                  aria-disabled="true"
                                  style={{ width: '100%', fontSize: '0.74rem' }}
                                >
                                  <span>Price not configured</span>
                                </button>
                              ) : !isSelected ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary compact"
                                  disabled={!hasAuthoritativePricing}
                                  onClick={() => setFoodQuantity(food, 1)}
                                  style={{ width: '100%', fontSize: '0.76rem' }}
                                  aria-label={`Add ${food.name}`}
                                >
                                  <Plus size={13} />
                                  <span>Add Extra · ₹{food.priceInr}</span>
                                </button>
                              ) : (
                                <div className="pos-food-card-actions">
                                  <div className="pos-stepper">
                                    <button
                                      type="button"
                                      className="pos-stepper-btn"
                                      aria-label={`Decrease quantity for ${food.name}`}
                                      onClick={() => setFoodQuantity(food, qty - 1)}
                                    >
                                      <Minus size={12} />
                                    </button>
                                    <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '24px', textAlign: 'center' }}>
                                      {qty}
                                    </strong>
                                    <button
                                      type="button"
                                      className="pos-stepper-btn"
                                      aria-label={`Increase quantity for ${food.name}`}
                                      disabled={qty >= 100}
                                      onClick={() => setFoodQuantity(food, qty + 1)}
                                    >
                                      <Plus size={12} />
                                    </button>
                                  </div>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                    <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                                      ₹{lineTotal}
                                    </strong>
                                    <button
                                      type="button"
                                      className="btn btn-danger compact"
                                      aria-label={`Remove ${food.name}`}
                                      onClick={() => setFoodQuantity(food, 0)}
                                      style={{ padding: '0.25rem 0.45rem' }}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      <aside className="pos-section-card pos-summary-sticky" aria-label="POS bill summary">
        <div className="pos-section-heading">
          <h2>4. Combined Bill Summary</h2>
          {calculatedPricing && (
            <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '1.2rem', color: 'var(--accent-cyan)' }}>
              ₹{calculatedPricing.totalAmountInr}
            </strong>
          )}
        </div>

        {createdBill && (
          <div className="pos-payment-panel" style={{ borderColor: 'rgba(158, 188, 168, 0.55)' }} role="status">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <strong style={{ color: 'var(--accent-emerald)', fontSize: '0.9rem' }}>
                BILL SAVED · {createdBill.billNumber}
              </strong>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                {formatIstReportDate(createdBill.businessDate)}
              </span>
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Total: <strong>₹{createdBill.totalAmountInr}</strong> · Cash: ₹{createdBill.cashAmountInr} · UPI: ₹{createdBill.upiAmountInr}
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary compact"
                disabled={isPrintingReceipt}
                onClick={() => void handlePrintCreatedReceipt(createdBill)}
              >
                <Printer size={13} />
                <span>{isPrintingReceipt ? 'Printing...' : 'Print Receipt'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => onViewBill(createdBill)}
              >
                <Eye size={13} />
                <span>View Bill</span>
              </button>
              <button type="button" className="btn btn-secondary compact" onClick={onOpenAllBills}>
                All Bills
              </button>
            </div>
            {printStatus && (
              <div
                style={{
                  fontSize: '0.73rem',
                  color: printStatus.type === 'error' ? 'var(--accent-red)' : 'var(--text-secondary)',
                }}
              >
                {printStatus.text}
              </div>
            )}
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

        {!calculatedPricing ? (
          <div className="empty-state-box" style={{ padding: '1.8rem 1rem' }}>
            <p className="empty-state-description" style={{ marginBottom: 0 }}>
              Select one or more gaming setups or configured food items on the left to calculate setup, food, and Cash/UPI totals.
            </p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {calculatedPricing.lines.length > 0 && (
              <div className="pos-itemized-table-wrap">
                <table className="pos-itemized-table" aria-label="Itemized setup summary">
                  <thead>
                    <tr>
                      <th>Setup</th>
                      <th>Pl</th>
                      <th>Hrs</th>
                      <th>Ext</th>
                      <th>Base</th>
                      <th>Ext Amt</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calculatedPricing.lines.map((line) => (
                      <tr key={line.setup.id}>
                        <td>
                          <strong>{line.setup.code}</strong>
                          <span className="pos-itemized-cat-sub">{line.setup.categoryLabel}</span>
                        </td>
                        <td>{line.playerCount}P</td>
                        <td>{line.initialHours}h</td>
                        <td>{line.extensionCount > 0 ? `${line.extensionCount}×30m` : '—'}</td>
                        <td>₹{line.initialAmountInr}</td>
                        <td>₹{line.extensionAmountInr}</td>
                        <td><strong>₹{line.lineTotalInr}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {calculatedPricing.foodLines.length > 0 && (
              <div className="pos-itemized-table-wrap">
                <table className="pos-itemized-table" aria-label="Itemized food summary">
                  <thead>
                    <tr>
                      <th>Food Item</th>
                      <th>Qty</th>
                      <th>Rate</th>
                      <th>Total</th>
                      <th style={{ textAlign: 'right' }}>Remove</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calculatedPricing.foodLines.map((line) => (
                      <tr key={line.foodItem.id}>
                        <td>
                          <strong>
                            {line.foodItem.name}
                            {line.foodItem.itemType === 'ADD_ON' ? ' [Add-on]' : ''}
                          </strong>
                          <span className="pos-itemized-cat-sub">{line.foodItem.categoryName || line.foodItem.categoryLabel}</span>
                        </td>
                        <td>{line.quantity}×</td>
                        <td>₹{line.unitPriceInr}</td>
                        <td><strong>₹{line.lineTotalInr}</strong></td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn btn-danger compact"
                            aria-label={`Remove ${line.foodItem.name} from bill`}
                            onClick={() => setFoodQuantity(line.foodItem, 0)}
                            style={{ padding: '0.2rem 0.45rem' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {calculatedPricing.categorySubtotals.length > 1 && (
              <div className="pos-breakdown-group">
                <div className="pos-breakdown-cat-row">
                  <span>Category Subtotals</span>
                  <span>{calculatedPricing.lines.length} setups</span>
                </div>
                {calculatedPricing.categorySubtotals.map((cat) => (
                  <div key={cat.category} className="pos-breakdown-item-main" style={{ fontSize: '0.76rem' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {cat.categoryLabel} ({cat.setupCount})
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)' }}>₹{cat.subtotalInr}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="booking-summary-card">
              {calculatedPricing.lines.length > 0 && (
                <>
                  <div className="summary-card-row">
                    <span className="summary-card-label">Initial Subtotal</span>
                    <span className="summary-card-value">₹{calculatedPricing.initialSubtotalInr}</span>
                  </div>
                  <div className="summary-card-row">
                    <span className="summary-card-label">Extension Subtotal (+30m)</span>
                    <span className="summary-card-value">₹{calculatedPricing.extensionSubtotalInr}</span>
                  </div>
                  <div className="summary-card-row">
                    <span className="summary-card-label">Setup Subtotal</span>
                    <span className="summary-card-value">₹{calculatedPricing.setupSubtotalInr}</span>
                  </div>
                </>
              )}
              {calculatedPricing.foodLines.length > 0 && (
                <div className="summary-card-row">
                  <span className="summary-card-label">Food Subtotal</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-cyan)' }}>
                    ₹{calculatedPricing.foodSubtotalInr}
                  </span>
                </div>
              )}
              <div className="summary-card-row" style={{ fontSize: '1rem' }}>
                <span className="summary-card-label" style={{ color: 'var(--text-primary)', fontWeight: 800 }}>
                  Total Bill Amount
                </span>
                <span className="summary-card-value" style={{ fontSize: '1.15rem', color: 'var(--accent-cyan)' }}>
                  ₹{calculatedPricing.totalAmountInr}
                </span>
              </div>
            </div>

            <PosPaymentSplitPanel
              totalAmountInr={calculatedPricing.totalAmountInr}
              mode={paymentMode}
              cashAmountStr={cashAmountStr}
              upiAmountStr={upiAmountStr}
              referenceNote={referenceNote}
              disabled={isSubmitting || Boolean(unresolvedNotice)}
              idPrefix="pos-builder"
              onChangeMode={handlePaymentModeChange}
              onChangeCash={handleCashInputChange}
              onChangeUpi={handleUpiInputChange}
              onChangeReferenceNote={(val) => {
                setReferenceNote(val);
                resetDraftLockAndMutationId();
              }}
            />
          </div>
        )}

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

        <button
          type="button"
          className="btn btn-primary"
          style={{ width: '100%' }}
          disabled={!canSubmit}
          onClick={() => void handleCreateBill()}
        >
          {isSubmitting
            ? 'Saving Bill & Payment...'
            : calculatedPricing
              ? `Create Paid Bill (₹${calculatedPricing.totalAmountInr})`
              : 'Select Setup or Food to Create Bill'}
        </button>
      </aside>
    </div>
  );
}
