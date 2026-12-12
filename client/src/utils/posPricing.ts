import {
  POS_EXTENSION_INCREMENT_MINUTES,
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
  POS_SETUPS,
  RD_BILL_ID_PREFIX,
  type PosBill,
  type PosBillCreateInput,
  type PosBillCreateLineInput,
  type PosBillCreateResult,
  type PosBillItem,
  type PosBillPayment,
  type PosBillPaymentInput,
  type PosCategorySubtotal,
  type PosPaymentCalculation,
  type PosPaymentMode,
  type PosPricingRule,
  type PosSetup,
  type PosSetupCategory,
} from '@rd-dashboard/shared';

const CATEGORY_ORDER: readonly PosSetupCategory[] = [
  '32_ps4',
  '50_ps5',
  '50_ps4',
  '65_ps5',
  'pro_pc',
  'regular_pc',
];

const IST_TIME_ZONE = 'Asia/Kolkata';

export class PosPricingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PosPricingValidationError';
  }
}

function assertPositiveRupeeInt(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new PosPricingValidationError(`${fieldName} must be a positive integer INR amount.`);
  }
  return value;
}

function assertNonNegativeRupeeInt(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PosPricingValidationError(`${fieldName} must be a non-negative integer INR amount.`);
  }
  return value;
}

export function getPosIstBusinessDate(timestampMs: number = Date.now()): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(safeMs));
}

export function formatRdBillNumber(sequenceNumber: number): string {
  const seq = assertPositiveRupeeInt(sequenceNumber, 'sequenceNumber');
  const padded = seq < 100_000 ? String(seq).padStart(5, '0') : String(seq);
  return `${RD_BILL_ID_PREFIX}${padded}`;
}

export function getPosSetup(
  setupId: string,
  setups: readonly PosSetup[] = POS_SETUPS,
): PosSetup {
  if (typeof setupId !== 'string' || setupId.trim().length === 0) {
    throw new PosPricingValidationError('setupId is required.');
  }
  const normalizedId = setupId.trim();
  const setup = setups.find((item) => item.id === normalizedId || item.code === normalizedId);
  if (!setup) {
    throw new PosPricingValidationError(`Invalid or unknown POS setup "${setupId}".`);
  }
  return setup;
}

export interface PosPricingRuleMatch {
  readonly setup: PosSetup;
  readonly rule: PosPricingRule;
}

export function getPosPricingRule(
  setupId: string,
  playerCount: number,
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
): PosPricingRuleMatch {
  const setup = getPosSetup(setupId, setups);

  if (!Number.isSafeInteger(playerCount) || playerCount < 1) {
    throw new PosPricingValidationError(
      `Invalid player count (${playerCount}) for setup ${setup.code}. Must be an integer of at least 1.`,
    );
  }
  if (playerCount > setup.maxPlayers) {
    throw new PosPricingValidationError(
      `Player count ${playerCount} exceeds maximum capacity (${setup.maxPlayers}) for ${setup.categoryLabel} (${setup.code}).`,
    );
  }

  const rule = rules.find(
    (candidate) => candidate.category === setup.category && candidate.playerCount === playerCount,
  );
  if (!rule) {
    throw new PosPricingValidationError(
      `No POS pricing rule found for ${setup.categoryLabel} (${setup.code}) with ${playerCount} player(s).`,
    );
  }

  assertPositiveRupeeInt(rule.hourlyRateInr, `hourlyRateInr for ${rule.id}`);
  assertPositiveRupeeInt(rule.extensionRate30mInr, `extensionRate30mInr for ${rule.id}`);

  return { setup, rule };
}

export function calculateInitialCharge(hourlyRateInr: number, initialHours: number): number {
  const rate = assertPositiveRupeeInt(hourlyRateInr, 'hourlyRateInr');
  if (!Number.isSafeInteger(initialHours) || initialHours < 1) {
    throw new PosPricingValidationError('initialHours must be a positive integer of at least 1 hour.');
  }
  const amount = rate * initialHours;
  if (!Number.isSafeInteger(amount)) {
    throw new PosPricingValidationError('Calculated initial charge overflowed integer range.');
  }
  return amount;
}

export function calculateExtensionCharge(extensionRate30mInr: number, extensionCount: number): number {
  const rate = assertPositiveRupeeInt(extensionRate30mInr, 'extensionRate30mInr');
  if (!Number.isSafeInteger(extensionCount) || extensionCount < 0) {
    throw new PosPricingValidationError('extensionCount must be a non-negative integer.');
  }
  const amount = rate * extensionCount;
  if (!Number.isSafeInteger(amount)) {
    throw new PosPricingValidationError('Calculated extension charge overflowed integer range.');
  }
  return amount;
}

export interface CalculatedPosLine {
  readonly setup: PosSetup;
  readonly rule: PosPricingRule;
  readonly playerCount: number;
  readonly initialHours: number;
  readonly initialDurationMinutes: number;
  readonly extensionCount: number;
  readonly extensionDurationMinutes: number;
  readonly totalDurationMinutes: number;
  readonly hourlyRateInr: number;
  readonly extensionRate30mInr: number;
  readonly initialAmountInr: number;
  readonly extensionAmountInr: number;
  readonly lineTotalInr: number;
}

export function calculatePosLineCharge(
  line: PosBillCreateLineInput,
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
): CalculatedPosLine {
  const { setup, rule } = getPosPricingRule(line.setupId, line.playerCount, rules, setups);
  const initialHours = line.initialHours;
  const extensionCount = line.extensionCount ?? 0;

  const initialAmountInr = calculateInitialCharge(rule.hourlyRateInr, initialHours);
  const extensionAmountInr = calculateExtensionCharge(rule.extensionRate30mInr, extensionCount);
  const lineTotalInr = initialAmountInr + extensionAmountInr;

  const initialDurationMinutes = initialHours * 60;
  const extensionDurationMinutes = extensionCount * POS_EXTENSION_INCREMENT_MINUTES;
  const totalDurationMinutes = initialDurationMinutes + extensionDurationMinutes;

  return {
    setup,
    rule,
    playerCount: line.playerCount,
    initialHours,
    initialDurationMinutes,
    extensionCount,
    extensionDurationMinutes,
    totalDurationMinutes,
    hourlyRateInr: rule.hourlyRateInr,
    extensionRate30mInr: rule.extensionRate30mInr,
    initialAmountInr,
    extensionAmountInr,
    lineTotalInr,
  };
}

export interface CategorySubtotalSource {
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly playerCount: number;
  readonly initialAmountInr: number;
  readonly extensionAmountInr: number;
  readonly lineTotalInr: number;
}

export function calculateCategorySubtotals(
  lines: readonly CategorySubtotalSource[],
): PosCategorySubtotal[] {
  const grouped = new Map<PosSetupCategory, PosCategorySubtotal>();

  for (const line of lines) {
    assertNonNegativeRupeeInt(line.initialAmountInr, 'line.initialAmountInr');
    assertNonNegativeRupeeInt(line.extensionAmountInr, 'line.extensionAmountInr');
    assertNonNegativeRupeeInt(line.lineTotalInr, 'line.lineTotalInr');
    if (line.initialAmountInr + line.extensionAmountInr !== line.lineTotalInr) {
      throw new PosPricingValidationError('Line total does not equal initialAmountInr + extensionAmountInr.');
    }

    const existing = grouped.get(line.category);
    if (!existing) {
      grouped.set(line.category, {
        category: line.category,
        categoryLabel: line.categoryLabel,
        setupCount: 1,
        totalPlayers: line.playerCount,
        initialAmountInr: line.initialAmountInr,
        extensionAmountInr: line.extensionAmountInr,
        subtotalInr: line.lineTotalInr,
      });
    } else {
      grouped.set(line.category, {
        category: existing.category,
        categoryLabel: existing.categoryLabel,
        setupCount: existing.setupCount + 1,
        totalPlayers: existing.totalPlayers + line.playerCount,
        initialAmountInr: existing.initialAmountInr + line.initialAmountInr,
        extensionAmountInr: existing.extensionAmountInr + line.extensionAmountInr,
        subtotalInr: existing.subtotalInr + line.lineTotalInr,
      });
    }
  }

  return CATEGORY_ORDER
    .map((category) => grouped.get(category))
    .filter((entry): entry is PosCategorySubtotal => entry !== undefined);
}

export interface CalculatedPosBillPricing {
  readonly lines: readonly CalculatedPosLine[];
  readonly categorySubtotals: readonly PosCategorySubtotal[];
  readonly initialSubtotalInr: number;
  readonly extensionSubtotalInr: number;
  readonly totalAmountInr: number;
}

export function calculatePosBillPricing(
  inputs: readonly PosBillCreateLineInput[],
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
): CalculatedPosBillPricing {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new PosPricingValidationError('At least one setup line item is required for a POS bill.');
  }

  const seenSetupIds = new Set<string>();
  const calculatedLines: CalculatedPosLine[] = [];

  for (const input of inputs) {
    const calculated = calculatePosLineCharge(input, rules, setups);
    if (seenSetupIds.has(calculated.setup.id)) {
      throw new PosPricingValidationError(
        `Duplicate setup "${calculated.setup.code}" cannot appear twice in the same POS bill.`,
      );
    }
    seenSetupIds.add(calculated.setup.id);
    calculatedLines.push(calculated);
  }

  const categorySubtotals = calculateCategorySubtotals(
    calculatedLines.map((line) => ({
      category: line.setup.category,
      categoryLabel: line.setup.categoryLabel,
      playerCount: line.playerCount,
      initialAmountInr: line.initialAmountInr,
      extensionAmountInr: line.extensionAmountInr,
      lineTotalInr: line.lineTotalInr,
    })),
  );

  let initialSubtotalInr = 0;
  let extensionSubtotalInr = 0;
  let totalAmountInr = 0;

  for (const line of calculatedLines) {
    initialSubtotalInr += line.initialAmountInr;
    extensionSubtotalInr += line.extensionAmountInr;
    totalAmountInr += line.lineTotalInr;
  }

  return {
    lines: calculatedLines,
    categorySubtotals,
    initialSubtotalInr,
    extensionSubtotalInr,
    totalAmountInr,
  };
}

export function derivePosPaymentMode(
  totalAmountInr: number,
  cashAmountInr: number,
  upiAmountInr: number,
): PosPaymentMode {
  const total = assertPositiveRupeeInt(totalAmountInr, 'totalAmountInr');
  const cash = assertNonNegativeRupeeInt(cashAmountInr, 'cashAmountInr');
  const upi = assertNonNegativeRupeeInt(upiAmountInr, 'upiAmountInr');

  if (cash + upi !== total) {
    throw new PosPricingValidationError(
      `Cash (₹${cash}) + UPI (₹${upi}) must equal the bill total (₹${total}).`,
    );
  }
  if (cash > 0 && upi > 0) return 'PARTIAL_CASH_UPI';
  if (cash > 0) return 'FULL_CASH';
  return 'FULL_UPI';
}

export function resolvePosPaymentInput(
  totalAmountInr: number,
  payment: PosBillPaymentInput,
): PosPaymentCalculation {
  const total = assertPositiveRupeeInt(totalAmountInr, 'totalAmountInr');

  if (payment.cashAmountInr !== undefined || payment.upiAmountInr !== undefined) {
    const cash = assertNonNegativeRupeeInt(payment.cashAmountInr ?? 0, 'cashAmountInr');
    const upi = assertNonNegativeRupeeInt(payment.upiAmountInr ?? 0, 'upiAmountInr');
    if (cash + upi !== total) {
      throw new PosPricingValidationError(
        `Cash (₹${cash}) + UPI (₹${upi}) must strictly equal bill total (₹${total}).`,
      );
    }
    const mode = derivePosPaymentMode(total, cash, upi);
    if (payment.mode && payment.mode !== mode) {
      throw new PosPricingValidationError(
        `Payment mode ${payment.mode} conflicts with Cash ₹${cash} + UPI ₹${upi}.`,
      );
    }
    return {
      mode,
      totalAmountInr: total,
      cashAmountInr: cash,
      upiAmountInr: upi,
      totalReceivedInr: cash + upi,
      received: false,
      isValid: true,
    };
  }

  if (!payment.mode) {
    throw new PosPricingValidationError('A payment method (FULL_CASH, FULL_UPI, or PARTIAL_CASH_UPI) is required.');
  }

  return calculatePosPaymentSplit(total, payment.mode, payment.manualCashAmountInr);
}

/**
 * Pure payment split calculator.
 * Intentionally defaults `received: false` until confirmed/persisted by the server RPC.
 */
export function calculatePosPaymentSplit(
  totalAmountInr: number,
  mode: PosPaymentMode,
  manualCashAmountInr?: number,
): PosPaymentCalculation {
  const total = assertPositiveRupeeInt(totalAmountInr, 'totalAmountInr');

  if (mode === 'FULL_CASH') {
    if (manualCashAmountInr !== undefined && manualCashAmountInr !== total) {
      throw new PosPricingValidationError(
        `For FULL_CASH payment, cash amount must equal total (${total}).`,
      );
    }
    return {
      mode: 'FULL_CASH',
      totalAmountInr: total,
      cashAmountInr: total,
      upiAmountInr: 0,
      totalReceivedInr: total,
      received: false,
      isValid: true,
    };
  }

  if (mode === 'FULL_UPI') {
    if (manualCashAmountInr !== undefined && manualCashAmountInr !== 0) {
      throw new PosPricingValidationError(
        'For FULL_UPI payment, cash amount must be 0.',
      );
    }
    return {
      mode: 'FULL_UPI',
      totalAmountInr: total,
      cashAmountInr: 0,
      upiAmountInr: total,
      totalReceivedInr: total,
      received: false,
      isValid: true,
    };
  }

  if (mode === 'PARTIAL_CASH_UPI') {
    if (manualCashAmountInr === undefined) {
      throw new PosPricingValidationError(
        'manualCashAmountInr is required for PARTIAL_CASH_UPI payment.',
      );
    }
    const cash = assertNonNegativeRupeeInt(manualCashAmountInr, 'cashAmountInr');
    if (cash > total) {
      throw new PosPricingValidationError(
        `Cash received (${cash}) cannot exceed bill total (${total}).`,
      );
    }
    const upi = total - cash;
    assertNonNegativeRupeeInt(upi, 'upiAmountInr');

    return {
      mode: 'PARTIAL_CASH_UPI',
      totalAmountInr: total,
      cashAmountInr: cash,
      upiAmountInr: upi,
      totalReceivedInr: cash + upi,
      received: false,
      isValid: cash + upi === total,
    };
  }

  throw new PosPricingValidationError(`Unsupported POS payment mode: ${String(mode)}.`);
}

export interface PaymentValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

export function validatePosPaymentAmounts(
  totalAmountInr: number,
  cashAmountInr: number,
  upiAmountInr: number,
): PaymentValidationResult {
  if (!Number.isSafeInteger(totalAmountInr) || totalAmountInr <= 0) {
    return { valid: false, error: 'Bill total must be a positive integer.' };
  }
  if (!Number.isSafeInteger(cashAmountInr) || cashAmountInr < 0) {
    return { valid: false, error: 'Cash amount cannot be negative or non-integer.' };
  }
  if (!Number.isSafeInteger(upiAmountInr) || upiAmountInr < 0) {
    return { valid: false, error: 'UPI amount cannot be negative or non-integer.' };
  }
  if (cashAmountInr > totalAmountInr) {
    return { valid: false, error: 'Cash amount cannot exceed bill total.' };
  }
  if (cashAmountInr + upiAmountInr !== totalAmountInr) {
    return { valid: false, error: 'Cash + UPI must equal the exact bill total.' };
  }
  return { valid: true };
}

export interface BuildPosPaymentEntriesOptions {
  readonly markAsReceived?: boolean;
  readonly referenceNote?: string | null;
  readonly createdAtIso?: string;
}

/**
 * Generates separate Cash and UPI ledger entries from a validated payment calculation.
 */
export function buildPosPaymentEntries(
  billId: string,
  payment: PosPaymentCalculation,
  options?: BuildPosPaymentEntriesOptions,
): PosBillPayment[] {
  const validation = validatePosPaymentAmounts(
    payment.totalAmountInr,
    payment.cashAmountInr,
    payment.upiAmountInr,
  );
  if (!validation.valid) {
    throw new PosPricingValidationError(validation.error || 'Invalid POS payment split.');
  }

  const received = Boolean(options?.markAsReceived);
  const createdAtIso = options?.createdAtIso ?? new Date().toISOString();
  const referenceNote = options?.referenceNote ?? null;

  const entries: PosBillPayment[] = [];
  if (payment.cashAmountInr > 0) {
    entries.push({
      id: `${billId}-pay-cash`,
      billId,
      entryType: 'INITIAL',
      method: 'CASH',
      amountInr: payment.cashAmountInr,
      received,
      referenceNote,
      createdAtIso,
    });
  }
  if (payment.upiAmountInr > 0) {
    entries.push({
      id: `${billId}-pay-upi`,
      billId,
      entryType: 'INITIAL',
      method: 'UPI',
      amountInr: payment.upiAmountInr,
      received,
      referenceNote,
      createdAtIso,
    });
  }

  return entries;
}

export interface PosCorrectionReconciliation {
  readonly previousTotalInr: number;
  readonly correctedPricing: CalculatedPosBillPricing;
  readonly previousCashInr: number;
  readonly previousUpiInr: number;
  readonly correctedCashInr: number;
  readonly correctedUpiInr: number;
  readonly cashDeltaInr: number;
  readonly upiDeltaInr: number;
  readonly correctedPaymentMode: PosPaymentMode;
  readonly adjustmentEntries: readonly PosBillPayment[];
}

/**
 * Pure correction calculation & ledger reconciliation engine.
 * Computes authoritative corrected line totals, validates that corrected Cash + UPI
 * equals corrected total, and produces signed adjustment entries without discarding old rows.
 */
export function calculatePosCorrectionReconciliation(params: {
  readonly billId: string;
  readonly existingTotalInr: number;
  readonly existingCashInr: number;
  readonly existingUpiInr: number;
  readonly correctedLines: readonly PosBillCreateLineInput[];
  readonly correctedCashInr: number;
  readonly correctedUpiInr: number;
  readonly correctionId?: string;
  readonly referenceNote?: string | null;
  readonly createdAtIso?: string;
  readonly rules?: readonly PosPricingRule[];
  readonly setups?: readonly PosSetup[];
}): PosCorrectionReconciliation {
  const {
    billId,
    existingTotalInr,
    existingCashInr,
    existingUpiInr,
    correctedLines,
    correctedCashInr,
    correctedUpiInr,
    correctionId = null,
    referenceNote = null,
    createdAtIso = new Date().toISOString(),
    rules = POS_PRICING_RULES,
    setups = POS_SETUPS,
  } = params;

  const correctedPricing = calculatePosBillPricing(correctedLines, rules, setups);
  const correctedPaymentMode = derivePosPaymentMode(
    correctedPricing.totalAmountInr,
    correctedCashInr,
    correctedUpiInr,
  );

  const cashDeltaInr = correctedCashInr - existingCashInr;
  const upiDeltaInr = correctedUpiInr - existingUpiInr;

  const adjustmentEntries: PosBillPayment[] = [];
  if (cashDeltaInr !== 0) {
    adjustmentEntries.push({
      id: `${billId}-adj-cash`,
      billId,
      entryType: 'CORRECTION_ADJUSTMENT',
      method: 'CASH',
      amountInr: cashDeltaInr,
      received: true,
      correctionId,
      referenceNote,
      createdAtIso,
    });
  }
  if (upiDeltaInr !== 0) {
    adjustmentEntries.push({
      id: `${billId}-adj-upi`,
      billId,
      entryType: 'CORRECTION_ADJUSTMENT',
      method: 'UPI',
      amountInr: upiDeltaInr,
      received: true,
      correctionId,
      referenceNote,
      createdAtIso,
    });
  }

  return {
    previousTotalInr: existingTotalInr,
    correctedPricing,
    previousCashInr: existingCashInr,
    previousUpiInr: existingUpiInr,
    correctedCashInr,
    correctedUpiInr,
    cashDeltaInr,
    upiDeltaInr,
    correctedPaymentMode,
    adjustmentEntries,
  };
}

/**
 * Pure builder combining POS pricing and atomic Cash/UPI payment split
 * into an immutable-snapshot PosBill structure with zero session/timer fields.
 */
export function createPosBillSnapshot(
  input: PosBillCreateInput,
  nowIsoOrMs: string | number = Date.now(),
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
): PosBillCreateResult {
  const nowMs = typeof nowIsoOrMs === 'number'
    ? (Number.isFinite(nowIsoOrMs) ? nowIsoOrMs : Date.now())
    : Date.parse(nowIsoOrMs);
  if (!Number.isFinite(nowMs)) {
    throw new PosPricingValidationError('nowIsoOrMs must be a valid timestamp.');
  }

  const createdAtIso = new Date(nowMs).toISOString();
  const businessDate = getPosIstBusinessDate(nowMs);
  const pricing = calculatePosBillPricing(input.lines, rules, setups);
  const paymentCalculation = resolvePosPaymentInput(pricing.totalAmountInr, input.payment);

  const billId = input.billId?.trim() || '00000000-0000-4000-8000-000000000001';
  const billNumber = input.billNumber?.trim() || formatRdBillNumber(1);

  const items: PosBillItem[] = pricing.lines.map((line, index) => ({
    id: `${billId}-item-${index + 1}`,
    billId,
    setupId: line.setup.id,
    setupCodeSnapshot: line.setup.code,
    setupNameSnapshot: line.setup.name,
    categorySnapshot: line.setup.category,
    categoryLabelSnapshot: line.setup.categoryLabel,
    platformSnapshot: line.setup.platform,
    playerCount: line.playerCount,
    initialHours: line.initialHours,
    initialDurationMinutes: line.initialDurationMinutes,
    extensionCount: line.extensionCount,
    extensionDurationMinutes: line.extensionDurationMinutes,
    totalDurationMinutes: line.totalDurationMinutes,
    hourlyRateSnapshotInr: line.hourlyRateInr,
    extensionRate30mSnapshotInr: line.extensionRate30mInr,
    initialAmountInr: line.initialAmountInr,
    extensionAmountInr: line.extensionAmountInr,
    lineTotalInr: line.lineTotalInr,
    pricingRuleIdSnapshot: line.rule.id,
    pricingVersionSnapshot: POS_PRICING_VERSION,
    createdAtIso,
  }));

  const payments = buildPosPaymentEntries(billId, paymentCalculation, {
    markAsReceived: true,
    referenceNote: input.payment.referenceNote ?? null,
    createdAtIso,
  });

  const bill: PosBill = {
    id: billId,
    billNumber,
    businessDate,
    customerName: input.customerName?.trim() || 'Walk-in Customer',
    customerPhone: input.customerPhone?.trim() || null,
    items,
    categorySubtotals: pricing.categorySubtotals,
    initialSubtotalInr: pricing.initialSubtotalInr,
    extensionSubtotalInr: pricing.extensionSubtotalInr,
    totalAmountInr: pricing.totalAmountInr,
    paymentMode: paymentCalculation.mode,
    paymentStatus: 'PAID',
    cashAmountInr: paymentCalculation.cashAmountInr,
    upiAmountInr: paymentCalculation.upiAmountInr,
    totalReceivedInr: paymentCalculation.totalReceivedInr,
    payments,
    correctionCount: 0,
    currency: 'INR',
    pricingSnapshotAtIso: createdAtIso,
    pricingVersion: POS_PRICING_VERSION,
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
  };

  return {
    bill,
    paymentCalculation,
  };
}
