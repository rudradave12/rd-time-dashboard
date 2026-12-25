import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Edit3, Minus, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import {
  POS_PRICING_RULES,
  POS_SETUPS,
  type PosBill,
  type PosBillCreateLineInput,
  type PosBillFoodLineInput,
  type PosPaymentMode,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetupCategory,
} from '@rd-dashboard/shared';
import { calculatePosBillPricing } from '../../utils/posPricing.ts';
import {
  buildPosGamingProductCatalog,
  buildPosGamingProductSkuId,
  formatPosGamingDurationLabel,
  formatPosGamingPlayerLabel,
  isQuantitySkuBillItem,
  resolvePosGamingVariantLabel,
} from '../../utils/posGamingProducts.ts';
import {
  correctPosBill,
  fetchPosBillDetails,
  PosApiError,
} from '../../services/posApi.ts';
import { formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import { buildAuthoritativePricingMaps } from './PosBillBuilder.tsx';
import {
  deriveSplitAfterCashChange,
  deriveSplitAfterUpiChange,
  parsePaymentSplitState,
  PosPaymentSplitPanel,
  reconcileSplitStringsOnTotalChange,
} from './PosPaymentSplitPanel.tsx';

export interface PosBillCorrectionModalProps {
  readonly bill: PosBill | null;
  readonly pricingMatrix: PosPricingMatrixResponse | null;
  readonly onClose: () => void;
  readonly onCorrected: (updatedBill: PosBill) => void;
}

interface EditableLineDraft {
  readonly lineKey: string;
  readonly setupId: string;
  readonly category?: PosSetupCategory;
  readonly productSku?: string | null;
  readonly durationMinutes?: number;
  readonly quantity?: number;
  readonly playerCount: number;
  readonly initialHours: number;
  readonly extensionCount: number;
}

function makeCorrectionMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `poscorr_${crypto.randomUUID()}`;
  }
  return `poscorr_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+₹${delta}`;
  if (delta < 0) return `-₹${Math.abs(delta)}`;
  return '₹0 (no change)';
}

export function PosBillCorrectionModal({
  bill,
  pricingMatrix,
  onClose,
  onCorrected,
}: PosBillCorrectionModalProps) {
  const [sourceBill, setSourceBill] = useState<PosBill | null>(bill);
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [lines, setLines] = useState<EditableLineDraft[]>([]);
  const [foodLines, setFoodLines] = useState<PosBillFoodLineInput[]>([]);
  const [addSetupId, setAddSetupId] = useState<string>('');
  const [addSkuId, setAddSkuId] = useState<string>('');
  const [addFoodId, setAddFoodId] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('FULL_UPI');
  const [cashAmountStr, setCashAmountStr] = useState<string>('0');
  const [upiAmountStr, setUpiAmountStr] = useState<string>('0');
  const [referenceNote, setReferenceNote] = useState<string>('');
  const [correctionReason, setCorrectionReason] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isReloadingLatest, setIsReloadingLatest] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hasConcurrencyConflict, setHasConcurrencyConflict] = useState<boolean>(false);

  const mutationIdRef = useRef<string>(makeCorrectionMutationId());
  const submitLockRef = useRef<boolean>(false);

  const seedFormFromBill = (target: PosBill) => {
    setSourceBill(target);
    setCustomerName(target.customerName === 'Walk-in Customer' ? '' : target.customerName);
    setCustomerPhone(target.customerPhone ?? '');
    setLines(
      target.items.map((item) => {
        if (isQuantitySkuBillItem(item)) {
          const durMins = item.durationMinutes ?? (item.initialHours > 0 ? item.initialHours * 60 : 60);
          const sku = item.productSku || buildPosGamingProductSkuId(item.categorySnapshot, item.playerCount, durMins);
          return {
            lineKey: `sku:${sku}`,
            setupId: item.setupId,
            category: item.categorySnapshot,
            productSku: sku,
            durationMinutes: durMins,
            quantity: Math.max(1, Math.trunc(item.quantity ?? 1)),
            playerCount: item.playerCount,
            initialHours: durMins === 30 ? 0 : Math.trunc(durMins / 60),
            extensionCount: 0,
          };
        }
        return {
          lineKey: `setup:${item.setupId}`,
          setupId: item.setupId,
          productSku: null,
          playerCount: item.playerCount,
          initialHours: item.initialHours,
          extensionCount: item.extensionCount,
        };
      }),
    );
    setFoodLines(
      (target.foodItems ?? []).map((food) => ({
        foodItemId: food.foodItemId,
        quantity: food.quantity,
      })),
    );
    setPaymentMode(target.paymentMode);
    setCashAmountStr(String(target.cashAmountInr));
    setUpiAmountStr(String(target.upiAmountInr));
    setReferenceNote('');
    setCorrectionReason('');
    setSubmitError(null);
    setHasConcurrencyConflict(false);
    mutationIdRef.current = makeCorrectionMutationId();
  };

  useEffect(() => {
    if (!bill) {
      setSourceBill(null);
      return;
    }
    seedFormFromBill(bill);
  }, [bill]);

  useEffect(() => {
    if (!bill || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bill, isSubmitting, onClose]);

  const { setups, rulesBySetupAndPlayers, rulesList, foodItems } = useMemo(
    () => buildAuthoritativePricingMaps(pricingMatrix),
    [pricingMatrix],
  );
  const catalog = setups.length > 0 ? setups : POS_SETUPS;
  const foodCatalog = foodItems;
  const gamingProductCatalog = useMemo(
    () => buildPosGamingProductCatalog(catalog, rulesList.length > 0 ? rulesList : POS_PRICING_RULES),
    [catalog, rulesList],
  );

  const isLegacyBill = useMemo(
    () => lines.some((l) => !l.productSku) && !sourceBill?.items.some(isQuantitySkuBillItem),
    [lines, sourceBill],
  );

  const availableToAdd = useMemo(
    () => catalog.filter((s) => !lines.some((line) => !line.productSku && line.setupId === s.id)),
    [catalog, lines],
  );

  const availableSkusToAdd = useMemo(
    () => gamingProductCatalog.filter((p) => !lines.some((line) => line.productSku === p.sku)),
    [gamingProductCatalog, lines],
  );

  const availableFoodToAdd = useMemo(
    () =>
      foodCatalog.filter(
        (f) =>
          typeof f.priceInr === 'number'
          && Number.isSafeInteger(f.priceInr)
          && f.priceInr > 0
          && !foodLines.some((fl) => fl.foodItemId === f.id),
      ),
    [foodCatalog, foodLines],
  );

  useEffect(() => {
    if (availableToAdd.length > 0 && !availableToAdd.some((s) => s.id === addSetupId)) {
      setAddSetupId(availableToAdd[0].id);
    } else if (availableToAdd.length === 0) {
      setAddSetupId('');
    }
  }, [availableToAdd, addSetupId]);

  useEffect(() => {
    if (availableSkusToAdd.length > 0 && !availableSkusToAdd.some((p) => p.sku === addSkuId)) {
      setAddSkuId(availableSkusToAdd[0].sku);
    } else if (availableSkusToAdd.length === 0) {
      setAddSkuId('');
    }
  }, [availableSkusToAdd, addSkuId]);

  useEffect(() => {
    if (availableFoodToAdd.length > 0 && !availableFoodToAdd.some((f) => f.id === addFoodId)) {
      setAddFoodId(availableFoodToAdd[0].id);
    } else if (availableFoodToAdd.length === 0) {
      setAddFoodId('');
    }
  }, [availableFoodToAdd, addFoodId]);

  const correctedCalculation = useMemo(() => {
    if (lines.length === 0 && foodLines.length === 0) {
      return { error: 'At least one gaming product or food item must remain on the bill.', result: null };
    }
    if (rulesBySetupAndPlayers.size === 0) {
      return { error: 'Authoritative POS pricing rules are not loaded. Reload pricing before correcting.', result: null };
    }

    const inputs: PosBillCreateLineInput[] = [];
    const rules: PosPricingRule[] = [];
    const seen = new Set<string>();

    for (const line of lines) {
      const rule = rulesBySetupAndPlayers.get(`${line.setupId}::${line.playerCount}`);
      if (!rule) {
        return { error: `No active pricing rule for ${line.setupId} (${line.playerCount}P).`, result: null };
      }
      const key = `${rule.setupId ?? rule.category}::${rule.playerCount}`;
      if (!seen.has(key)) {
        seen.add(key);
        rules.push(rule);
      }
      inputs.push({
        setupId: line.setupId,
        category: line.category,
        productSku: line.productSku ?? undefined,
        playerCount: line.playerCount,
        initialHours: line.initialHours,
        durationMinutes: line.durationMinutes,
        quantity: line.quantity,
        extensionCount: line.extensionCount,
      });
    }

    try {
      const result = calculatePosBillPricing(inputs, rules, catalog, foodLines, foodCatalog);
      return { error: null, result };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Unable to recalculate bill totals.', result: null };
    }
  }, [lines, foodLines, rulesBySetupAndPlayers, catalog, foodCatalog]);

  const correctedPricing = correctedCalculation.result;
  const correctedTotalInr = correctedPricing?.totalAmountInr ?? 0;

  // Adjust split when line items / total changes
  const previousTotalRef = useRef<number>(bill?.totalAmountInr ?? 0);
  useEffect(() => {
    if (correctedTotalInr > 0 && correctedTotalInr !== previousTotalRef.current) {
      const next = reconcileSplitStringsOnTotalChange(correctedTotalInr, paymentMode, cashAmountStr);
      setCashAmountStr(next.cashStr);
      setUpiAmountStr(next.upiStr);
    }
    previousTotalRef.current = correctedTotalInr;
    // Intentionally omit cashAmountStr to preserve typing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [correctedTotalInr, paymentMode]);

  const parsedPayment = useMemo(
    () => parsePaymentSplitState(correctedTotalInr, paymentMode, cashAmountStr, upiAmountStr),
    [correctedTotalInr, paymentMode, cashAmountStr, upiAmountStr],
  );

  if (!bill || !sourceBill) return null;

  const updateLine = (lineKey: string, patch: Partial<EditableLineDraft>) => {
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setLines((prev) =>
      prev.map((l) => (l.lineKey === lineKey ? { ...l, ...patch } : l)),
    );
  };

  const removeLine = (lineKey: string) => {
    if (lines.length + foodLines.length <= 1) return;
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setLines((prev) => prev.filter((l) => l.lineKey !== lineKey));
  };

  const addSelectedSetup = () => {
    if (!addSetupId) return;
    const key = `setup:${addSetupId}`;
    if (lines.some((l) => l.lineKey === key)) return;
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setLines((prev) => [
      ...prev,
      { lineKey: key, setupId: addSetupId, productSku: null, playerCount: 1, initialHours: 1, extensionCount: 0 },
    ]);
  };

  const addSelectedGamingSku = () => {
    if (!addSkuId) return;
    const prod = gamingProductCatalog.find((p) => p.sku === addSkuId);
    if (!prod) return;
    const key = `sku:${prod.sku}`;
    if (lines.some((l) => l.lineKey === key)) return;
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setLines((prev) => [
      ...prev,
      {
        lineKey: key,
        setupId: prod.canonicalSetupId,
        category: prod.category,
        productSku: prod.sku,
        durationMinutes: prod.durationMinutes,
        quantity: 1,
        playerCount: prod.playerCount,
        initialHours: prod.durationMinutes === 30 ? 0 : Math.trunc(prod.durationMinutes / 60),
        extensionCount: 0,
      },
    ]);
  };

  const addSelectedFood = () => {
    if (!addFoodId) return;
    if (foodLines.some((f) => f.foodItemId === addFoodId)) return;
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setFoodLines((prev) => [...prev, { foodItemId: addFoodId, quantity: 1 }]);
  };

  const updateFoodQuantity = (foodItemId: string, nextQty: number) => {
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    if (nextQty <= 0) {
      if (lines.length + foodLines.length <= 1) return;
      setFoodLines((prev) => prev.filter((f) => f.foodItemId !== foodItemId));
      return;
    }
    setFoodLines((prev) =>
      prev.map((f) => (f.foodItemId === foodItemId ? { ...f, quantity: Math.min(100, nextQty) } : f)),
    );
  };

  const handleModeChange = (nextMode: PosPaymentMode) => {
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    setPaymentMode(nextMode);
    const next = reconcileSplitStringsOnTotalChange(correctedTotalInr, nextMode, cashAmountStr);
    setCashAmountStr(next.cashStr);
    setUpiAmountStr(next.upiStr);
  };

  const handleCashChange = (nextCash: string) => {
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    const balanced = deriveSplitAfterCashChange(correctedTotalInr, nextCash, upiAmountStr);
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const handleUpiChange = (nextUpi: string) => {
    setSubmitError(null);
    mutationIdRef.current = makeCorrectionMutationId();
    const balanced = deriveSplitAfterUpiChange(correctedTotalInr, nextUpi, cashAmountStr);
    setCashAmountStr(balanced.cashStr);
    setUpiAmountStr(balanced.upiStr);
  };

  const handleReloadLatest = async () => {
    if (isReloadingLatest) return;
    setIsReloadingLatest(true);
    try {
      const fresh = await fetchPosBillDetails(sourceBill.id);
      seedFormFromBill(fresh);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to reload latest server bill.');
    } finally {
      setIsReloadingLatest(false);
    }
  };

  const reasonTrimmed = correctionReason.trim();
  const canSave =
    Boolean(correctedPricing)
    && parsedPayment.isValid
    && reasonTrimmed.length >= 2
    && !isSubmitting
    && !hasConcurrencyConflict;

  const handleSaveCorrection = async () => {
    if (submitLockRef.current || !canSave || !correctedPricing) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setHasConcurrencyConflict(false);

    try {
      const updated = await correctPosBill({
        billId: sourceBill.id,
        expectedVersion: sourceBill.version,
        correctionReason: reasonTrimmed,
        customerName: customerName.trim() || 'Walk-in Customer',
        customerPhone: customerPhone.trim() || null,
        lines: lines.map((l) => ({
          setupId: l.setupId,
          category: l.category,
          productSku: l.productSku ?? undefined,
          playerCount: l.playerCount,
          initialHours: l.initialHours,
          durationMinutes: l.durationMinutes,
          quantity: l.quantity,
          extensionCount: l.extensionCount,
        })),
        foodLines: foodLines.map((f) => ({
          foodItemId: f.foodItemId,
          quantity: f.quantity,
        })),
        cashAmountInr: parsedPayment.cashAmountInr,
        upiAmountInr: parsedPayment.upiAmountInr,
        referenceNote: referenceNote.trim() || null,
        mutationId: mutationIdRef.current,
      });

      onCorrected(updated);
    } catch (err) {
      if (err instanceof PosApiError && err.code === 'CONCURRENCY_CONFLICT') {
        setHasConcurrencyConflict(true);
        setSubmitError(
          'Another staff member modified this bill since you opened it. Reload the latest version to avoid overwriting their changes.',
        );
      } else {
        setSubmitError(err instanceof Error ? err.message : 'Failed to save bill correction.');
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const billDiffInr = correctedTotalInr - sourceBill.totalAmountInr;
  const cashDiffInr = (parsedPayment.isValid ? parsedPayment.cashAmountInr : 0) - sourceBill.cashAmountInr;
  const upiDiffInr = (parsedPayment.isValid ? parsedPayment.upiAmountInr : 0) - sourceBill.upiAmountInr;

  const dialogContent = (
    <div
      className="apple-sheet-backdrop"
      data-scroll-lock-overlay="true"
      onClick={() => { if (!isSubmitting) onClose(); }}
    >
      <div
        className="apple-sheet"
        style={{ maxWidth: '720px' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-correct-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">
              CORRECT BILL · {sourceBill.billNumber} · v{sourceBill.version}
            </span>
            <h2
              id="pos-correct-modal-title"
              className="apple-sheet-title"
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <Edit3 size={18} color="var(--accent-cyan)" />
              <span>Edit Bill &amp; Reconcile Payments</span>
            </h2>
          </div>
          <button
            type="button"
            className="apple-close-btn"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Close bill correction modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ gap: '1rem' }}>
          {hasConcurrencyConflict && (
            <div className="pos-sync-banner" role="alert">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                  <AlertTriangle size={16} color="var(--accent-amber)" />
                  <strong>Stale Bill Version Detected (v{sourceBill.version})</strong>
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                  Reload the latest server snapshot before applying corrections so another staff member&rsquo;s changes are preserved.
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-primary compact"
                    disabled={isReloadingLatest}
                    onClick={() => void handleReloadLatest()}
                  >
                    <RefreshCw size={13} />
                    <span>{isReloadingLatest ? 'Reloading...' : 'Reload Latest Bill'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="booking-grid-2">
            <div className="booking-field-group" style={{ marginBottom: 0 }}>
              <label className="booking-field-label" htmlFor="pos-correct-customer-name">
                Customer Name (Optional)
              </label>
              <input
                id="pos-correct-customer-name"
                type="text"
                className="apple-input"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Walk-in Customer (optional)"
                maxLength={60}
              />
            </div>
            <div className="booking-field-group" style={{ marginBottom: 0 }}>
              <label className="booking-field-label" htmlFor="pos-correct-customer-phone">
                Mobile Number (Optional)
              </label>
              <input
                id="pos-correct-customer-phone"
                type="tel"
                className="apple-input"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="Optional mobile"
                maxLength={20}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span className="booking-field-label">
                {isLegacyBill ? `Setups & Durations (${lines.length})` : `Gaming Products (${lines.length})`}
              </span>
              {isLegacyBill ? (
                availableToAdd.length > 0 && (
                  <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                      className="filter-select"
                      aria-label="Add setup to correction"
                      value={addSetupId}
                      onChange={(e) => setAddSetupId(e.target.value)}
                      style={{ padding: '0.35rem 0.65rem', fontSize: '0.78rem' }}
                    >
                      {availableToAdd.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code} ({s.categoryLabel}, max {s.maxPlayers}P)
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn btn-secondary compact" onClick={addSelectedSetup}>
                      <Plus size={13} />
                      <span>Add Setup</span>
                    </button>
                  </div>
                )
              ) : (
                availableSkusToAdd.length > 0 && (
                  <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                      className="filter-select"
                      aria-label="Add gaming product to correction"
                      value={addSkuId}
                      onChange={(e) => setAddSkuId(e.target.value)}
                      style={{ padding: '0.35rem 0.65rem', fontSize: '0.78rem' }}
                    >
                      {availableSkusToAdd.map((p) => (
                        <option key={p.sku} value={p.sku}>
                          {p.modelLabel ?? p.categoryLabel} · {p.durationLabel} · {p.playerLabel} (₹{p.unitPriceInr})
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn btn-secondary compact" onClick={addSelectedGamingSku}>
                      <Plus size={13} />
                      <span>Add Gaming</span>
                    </button>
                  </div>
                )
              )}
            </div>

            {lines.map((line) => {
              const setupInfo = catalog.find((s) => s.id === line.setupId);
              if (!setupInfo) return null;
              const rule = rulesBySetupAndPlayers.get(`${line.setupId}::${line.playerCount}`);

              if (line.productSku) {
                const durMins = line.durationMinutes ?? 60;
                const qty = Math.max(1, Math.trunc(line.quantity ?? 1));
                const matchedDurationOpt = rule?.durationOptions?.find(
                  (d) => d.durationMinutes === durMins && d.isActive !== false,
                );
                const twoHourPrice =
                  rule && typeof rule.twoHourRateInr === 'number' && rule.twoHourRateInr >= 0
                    ? rule.twoHourRateInr
                    : rule
                      ? rule.hourlyRateInr * 2
                      : 0;
                const unitPrice = matchedDurationOpt
                  ? matchedDurationOpt.priceInr
                  : rule
                    ? durMins === 30
                      ? rule.extensionRate30mInr
                      : durMins === 120
                        ? twoHourPrice
                        : rule.hourlyRateInr * Math.trunc(durMins / 60)
                    : 0;
                const lineTotal = unitPrice * qty;
                const displayCategory =
                  resolvePosGamingVariantLabel(setupInfo.code, setupInfo.category)
                  ?? resolvePosGamingVariantLabel(setupInfo.id, setupInfo.category)
                  ?? setupInfo.categoryLabel;
                const label = `${displayCategory} · ${formatPosGamingDurationLabel(durMins)} · ${formatPosGamingPlayerLabel(line.playerCount)}`;

                return (
                  <div key={line.lineKey} className="pos-breakdown-group">
                    <div className="pos-breakdown-cat-row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span>
                        {label} (@ ₹{unitPrice})
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                        <div className="pos-stepper">
                          <button
                            type="button"
                            className="pos-stepper-btn"
                            disabled={qty <= 1}
                            onClick={() => updateLine(line.lineKey, { quantity: Math.max(1, qty - 1) })}
                          >
                            <Minus size={12} />
                          </button>
                          <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '24px', textAlign: 'center' }}>
                            {qty}
                          </strong>
                          <button
                            type="button"
                            className="pos-stepper-btn"
                            disabled={qty >= 100}
                            onClick={() => updateLine(line.lineKey, { quantity: Math.min(100, qty + 1) })}
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                          ₹{lineTotal}
                        </span>
                        {lines.length + foodLines.length > 1 && (
                          <button
                            type="button"
                            className="btn btn-danger compact"
                            onClick={() => removeLine(line.lineKey)}
                            aria-label={`Remove ${label} from correction`}
                            style={{ padding: '0.2rem 0.45rem' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }

              const lineTotal = rule
                ? rule.hourlyRateInr * line.initialHours + rule.extensionRate30mInr * line.extensionCount
                : 0;

              return (
                <div key={line.lineKey} className="pos-breakdown-group">
                  <div className="pos-breakdown-cat-row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span>
                      {setupInfo.code} · {setupInfo.categoryLabel} ({formatDurationHumanFriendly(line.initialHours * 60 + line.extensionCount * 30)})
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                        ₹{lineTotal}
                      </span>
                      {lines.length + foodLines.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-danger compact"
                          onClick={() => removeLine(line.lineKey)}
                          aria-label={`Remove ${setupInfo.code} from correction`}
                          style={{ padding: '0.2rem 0.45rem' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="pos-correction-line-controls">
                    <div className="pos-control-row">
                      <span>Players</span>
                      <div className="pos-player-pills">
                        {Array.from({ length: setupInfo.maxPlayers }, (_, idx) => idx + 1).map((cnt) => (
                          <button
                            key={cnt}
                            type="button"
                            className={`pos-mini-pill ${line.playerCount === cnt ? 'active' : ''}`}
                            onClick={() => updateLine(line.lineKey, { playerCount: cnt })}
                          >
                            {cnt}P
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="pos-control-row">
                      <span>Hours</span>
                      <div className="pos-stepper">
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={line.initialHours <= 1}
                          onClick={() => updateLine(line.lineKey, { initialHours: Math.max(1, line.initialHours - 1) })}
                        >
                          <Minus size={12} />
                        </button>
                        <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '28px', textAlign: 'center' }}>
                          {line.initialHours}h
                        </strong>
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={line.initialHours >= 24}
                          onClick={() => updateLine(line.lineKey, { initialHours: Math.min(24, line.initialHours + 1) })}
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
                          disabled={line.extensionCount <= 0}
                          onClick={() => updateLine(line.lineKey, { extensionCount: Math.max(0, line.extensionCount - 1) })}
                        >
                          <Minus size={12} />
                        </button>
                        <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '28px', textAlign: 'center' }}>
                          {line.extensionCount}×
                        </strong>
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={line.extensionCount >= 24}
                          onClick={() => updateLine(line.lineKey, { extensionCount: Math.min(24, line.extensionCount + 1) })}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span className="booking-field-label">Food &amp; Add-ons ({foodLines.length})</span>
              {availableFoodToAdd.length > 0 && (
                <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <select
                    className="filter-select"
                    aria-label="Add food item to correction"
                    value={addFoodId}
                    onChange={(e) => setAddFoodId(e.target.value)}
                    style={{ padding: '0.35rem 0.65rem', fontSize: '0.78rem' }}
                  >
                    {availableFoodToAdd.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}{f.itemType === 'ADD_ON' ? ' [Add-on]' : ''} ({f.categoryName || f.categoryLabel} · ₹{f.priceInr})
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-secondary compact" onClick={addSelectedFood}>
                    <Plus size={13} />
                    <span>Add Food</span>
                  </button>
                </div>
              )}
            </div>

            {foodLines.map((fl) => {
              const info = foodCatalog.find((f) => f.id === fl.foodItemId);
              const snap = sourceBill.foodItems?.find((sf) => sf.foodItemId === fl.foodItemId);
              const unitPrice = info?.priceInr ?? snap?.unitPriceSnapshotInr ?? 0;
              const foodName = info?.name ?? snap?.foodNameSnapshot ?? fl.foodItemId;
              const catLabel = info?.categoryName ?? info?.categoryLabel ?? snap?.categoryLabelSnapshot ?? 'Menu';
              const isAddOn = (info?.itemType ?? snap?.itemTypeSnapshot) === 'ADD_ON';
              return (
                <div key={fl.foodItemId} className="pos-breakdown-group">
                  <div className="pos-breakdown-cat-row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span>
                      {foodName}{isAddOn ? ' [Add-on]' : ''} · {catLabel} (@ ₹{unitPrice})
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                      <div className="pos-stepper">
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={fl.quantity <= 1}
                          onClick={() => updateFoodQuantity(fl.foodItemId, fl.quantity - 1)}
                        >
                          <Minus size={12} />
                        </button>
                        <strong style={{ fontFamily: 'var(--font-mono)', minWidth: '24px', textAlign: 'center' }}>
                          {fl.quantity}
                        </strong>
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={fl.quantity >= 100}
                          onClick={() => updateFoodQuantity(fl.foodItemId, fl.quantity + 1)}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                        ₹{unitPrice * fl.quantity}
                      </span>
                      {lines.length + foodLines.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-danger compact"
                          onClick={() => updateFoodQuantity(fl.foodItemId, 0)}
                          aria-label={`Remove ${foodName} from correction`}
                          style={{ padding: '0.2rem 0.45rem' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <PosPaymentSplitPanel
            totalAmountInr={correctedTotalInr}
            mode={paymentMode}
            cashAmountStr={cashAmountStr}
            upiAmountStr={upiAmountStr}
            referenceNote={referenceNote}
            disabled={isSubmitting}
            idPrefix="pos-correct"
            onChangeMode={handleModeChange}
            onChangeCash={handleCashChange}
            onChangeUpi={handleUpiChange}
            onChangeReferenceNote={setReferenceNote}
          />

          <div className="booking-summary-card" aria-label="Before and after comparison">
            <div className="summary-card-row">
              <span className="summary-card-label">Original Bill Total (Cash / UPI)</span>
              <span className="summary-card-value">
                ₹{sourceBill.totalAmountInr} (₹{sourceBill.cashAmountInr} / ₹{sourceBill.upiAmountInr})
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Corrected Bill Total (Cash / UPI)</span>
              <span className="summary-card-value" style={{ color: 'var(--accent-cyan)' }}>
                ₹{correctedTotalInr} (₹{parsedPayment.isValid ? parsedPayment.cashAmountInr : 0} / ₹{parsedPayment.isValid ? parsedPayment.upiAmountInr : 0})
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Difference (Total / Cash Delta / UPI Delta)</span>
              <span className="summary-card-value">
                {formatSignedDelta(billDiffInr)} · Cash {formatSignedDelta(cashDiffInr)} · UPI {formatSignedDelta(upiDiffInr)}
              </span>
            </div>
          </div>

          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor="pos-correction-reason">
              Correction Reason (Required)
            </label>
            <textarea
              id="pos-correction-reason"
              className="apple-input"
              rows={2}
              value={correctionReason}
              onChange={(e) => setCorrectionReason(e.target.value)}
              placeholder="e.g., Added +30m extension on 50-A or switched Cash/UPI split"
              maxLength={240}
            />
          </div>

          {correctedCalculation.error && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
              <span>{correctedCalculation.error}</span>
            </div>
          )}

          {submitError && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
              <span>{submitError}</span>
            </div>
          )}

          <div className="apple-sheet-actions">
            <button type="button" className="btn btn-secondary" disabled={isSubmitting} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canSave}
              onClick={() => void handleSaveCorrection()}
            >
              {isSubmitting ? 'Saving Correction...' : `Save Correction (₹${correctedTotalInr})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body
    ? createPortal(dialogContent, document.body)
    : dialogContent;
}
