import {
  POS_EXTENSION_INCREMENT_MINUTES,
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
  POS_SETUPS,
  RD_BILL_ID_PREFIX,
  isTwoHourDurationAllowedForCategory,
  type PosBill,
  type PosBillCreateInput,
  type PosBillCreateLineInput,
  type PosBillCreateResult,
  type PosBillFoodItem,
  type PosBillFoodLineInput,
  type PosBillItem,
  type PosBillPayment,
  type PosBillPaymentInput,
  type PosCategorySubtotal,
  type PosFoodCategorySubtotal,
  type PosFoodItem,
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

  const setupRule = rules.find(
    (candidate) =>
      typeof candidate.setupId === 'string'
      && candidate.setupId.toLowerCase() === setup.id.toLowerCase()
      && candidate.playerCount === playerCount,
  );
  const categoryRule =
    rules.find(
      (candidate) =>
        !candidate.setupId
        && candidate.category === setup.category
        && candidate.playerCount === playerCount,
    )
    ?? rules.find(
      (candidate) => candidate.category === setup.category && candidate.playerCount === playerCount,
    );
  const rule = setupRule ?? categoryRule;
  if (!rule || rule.isActive === false) {
    throw new PosPricingValidationError(
      `No active POS pricing rule found for ${setup.categoryLabel} (${setup.code}) with ${playerCount} player(s).`,
    );
  }

  assertNonNegativeRupeeInt(rule.hourlyRateInr, `hourlyRateInr for ${rule.id}`);
  assertNonNegativeRupeeInt(rule.extensionRate30mInr, `extensionRate30mInr for ${rule.id}`);

  return { setup, rule };
}

export function calculateInitialCharge(hourlyRateInr: number, initialHours: number): number {
  const rate = assertNonNegativeRupeeInt(hourlyRateInr, 'hourlyRateInr');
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
  const rate = assertNonNegativeRupeeInt(extensionRate30mInr, 'extensionRate30mInr');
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
  readonly productSku?: string | null;
  readonly durationMinutes?: number | null;
  readonly quantity: number;
  readonly unitPriceSnapshotInr?: number | null;
}

export function calculatePosLineCharge(
  line: PosBillCreateLineInput,
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
): CalculatedPosLine {
  let resolvedSetupId = typeof line.setupId === 'string' ? line.setupId.trim() : '';
  if (!resolvedSetupId && line.category) {
    const canonical = setups
      .filter((s) => s.category === line.category)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))[0];
    if (canonical) resolvedSetupId = canonical.id;
  }

  const { setup, rule } = getPosPricingRule(resolvedSetupId, line.playerCount, rules, setups);

  const isSkuLine =
    Boolean(line.productSku?.trim())
    || (typeof line.durationMinutes === 'number' && line.durationMinutes > 0)
    || typeof line.quantity === 'number';

  if (isSkuLine) {
    const durationMinutes =
      typeof line.durationMinutes === 'number' && line.durationMinutes > 0
        ? line.durationMinutes
        : line.initialHours > 0
          ? line.initialHours * 60
          : 0;

    if (
      !Number.isSafeInteger(durationMinutes)
      || durationMinutes <= 0
      || durationMinutes > 1440
    ) {
      throw new PosPricingValidationError(
        `Invalid gaming product duration (${durationMinutes} minutes) for ${setup.categoryLabel}.`,
      );
    }

    if (!isTwoHourDurationAllowedForCategory(setup.category) && durationMinutes === 120) {
      throw new PosPricingValidationError(
        `2-hour (120-minute) pricing is disabled for ${setup.categoryLabel} (${setup.code}).`,
      );
    }

    const quantity = line.quantity ?? 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new PosPricingValidationError(
        `Quantity must be a whole number between 1 and 100 for ${setup.categoryLabel}.`,
      );
    }

    let unitPriceInr: number;
    if (Array.isArray(rule.durationOptions)) {
      const matchedOpt = rule.durationOptions.find((d) => d.durationMinutes === durationMinutes);
      if (!matchedOpt || matchedOpt.isActive === false) {
        throw new PosPricingValidationError(
          `Duration option (${durationMinutes} minutes) is inactive or unavailable for ${setup.categoryLabel} (${setup.code}).`,
        );
      }
      unitPriceInr = matchedOpt.priceInr;
    } else {
      const twoHourRateInr =
        typeof rule.twoHourRateInr === 'number' &&
        Number.isSafeInteger(rule.twoHourRateInr) &&
        rule.twoHourRateInr >= 0
          ? rule.twoHourRateInr
          : rule.hourlyRateInr * 2;
      unitPriceInr =
        durationMinutes === 30
          ? rule.extensionRate30mInr
          : durationMinutes === 120
            ? twoHourRateInr
            : durationMinutes % 60 === 0
              ? rule.hourlyRateInr * Math.trunc(durationMinutes / 60)
              : Math.round((rule.hourlyRateInr * durationMinutes) / 60);
    }
    assertNonNegativeRupeeInt(unitPriceInr, 'unitPriceInr');

    const lineTotalInr = unitPriceInr * quantity;
    if (!Number.isSafeInteger(lineTotalInr)) {
      throw new PosPricingValidationError('Calculated gaming product total overflowed integer range.');
    }

    const isVariantCategory =
      setup.category === '50_ps4' || setup.category === '50_ps5' || setup.category === '65_ps5';
    const productSku =
      line.productSku?.trim()
      || (isVariantCategory
        ? `${setup.category}::${setup.id.toLowerCase()}::${line.playerCount}p::${durationMinutes}m`
        : `${setup.category}::${line.playerCount}p::${durationMinutes}m`);

    return {
      setup,
      rule,
      playerCount: line.playerCount,
      initialHours: durationMinutes < 60 ? 0 : Math.trunc(durationMinutes / 60),
      initialDurationMinutes: durationMinutes,
      extensionCount: 0,
      extensionDurationMinutes: 0,
      totalDurationMinutes: durationMinutes * quantity,
      hourlyRateInr: rule.hourlyRateInr,
      extensionRate30mInr: rule.extensionRate30mInr,
      initialAmountInr: lineTotalInr,
      extensionAmountInr: 0,
      lineTotalInr,
      productSku,
      durationMinutes,
      quantity,
      unitPriceSnapshotInr: unitPriceInr,
    };
  }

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
    productSku: null,
    durationMinutes: null,
    quantity: 1,
    unitPriceSnapshotInr: null,
  };
}

export interface CategorySubtotalSource {
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly playerCount: number;
  readonly quantity?: number;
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

    const qty = Math.max(1, Math.trunc(line.quantity ?? 1));
    const existing = grouped.get(line.category);
    if (!existing) {
      grouped.set(line.category, {
        category: line.category,
        categoryLabel: line.categoryLabel,
        setupCount: qty,
        totalPlayers: line.playerCount * qty,
        initialAmountInr: line.initialAmountInr,
        extensionAmountInr: line.extensionAmountInr,
        subtotalInr: line.lineTotalInr,
      });
    } else {
      grouped.set(line.category, {
        category: existing.category,
        categoryLabel: existing.categoryLabel,
        setupCount: existing.setupCount + qty,
        totalPlayers: existing.totalPlayers + line.playerCount * qty,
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

export interface CalculatedPosFoodLine {
  readonly foodItem: PosFoodItem;
  readonly quantity: number;
  readonly unitPriceInr: number;
  readonly lineTotalInr: number;
}

export function getPosFoodItem(
  foodItemId: string,
  foodCatalog: readonly PosFoodItem[] = [],
): PosFoodItem {
  if (!foodCatalog || foodCatalog.length === 0) {
    throw new PosPricingValidationError(
      'Live POS food catalogue is unavailable or still loading. Wait for the menu to load before billing food items.',
    );
  }
  const normalized = foodItemId.trim().toLowerCase();
  const item = foodCatalog.find(
    (f) => f.id.toLowerCase() === normalized || f.code.toLowerCase() === normalized,
  );
  if (!item) {
    throw new PosPricingValidationError(`Unknown POS food item: "${foodItemId}".`);
  }
  if (item.isActive === false || item.categoryIsActive === false) {
    throw new PosPricingValidationError(`POS food item "${item.name}" is inactive.`);
  }
  return item;
}

export function calculatePosFoodLineCharge(
  input: PosBillFoodLineInput,
  foodCatalog: readonly PosFoodItem[] = [],
): CalculatedPosFoodLine {
  const foodItem = getPosFoodItem(input.foodItemId, foodCatalog);
  if (foodItem.priceInr === null || !Number.isSafeInteger(foodItem.priceInr) || foodItem.priceInr <= 0) {
    throw new PosPricingValidationError(`Price not configured for "${foodItem.name}".`);
  }
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 100) {
    throw new PosPricingValidationError(
      `Quantity must be a whole number between 1 and 100 for "${foodItem.name}".`,
    );
  }

  return {
    foodItem,
    quantity: input.quantity,
    unitPriceInr: foodItem.priceInr,
    lineTotalInr: foodItem.priceInr * input.quantity,
  };
}

export function calculateFoodCategorySubtotals(
  lines: readonly CalculatedPosFoodLine[],
): PosFoodCategorySubtotal[] {
  const grouped = new Map<string, PosFoodCategorySubtotal>();

  for (const line of lines) {
    const categoryId = line.foodItem.categoryId || line.foodItem.category;
    const categoryLabel =
      line.foodItem.categoryName
      || line.foodItem.categoryLabel
      || categoryId;
    const categorySortOrder = line.foodItem.categorySortOrder ?? 999;
    const existing = grouped.get(categoryId);
    if (!existing) {
      grouped.set(categoryId, {
        categoryId,
        category: categoryId,
        categoryLabel,
        categorySortOrder,
        itemCount: 1,
        totalQuantity: line.quantity,
        subtotalInr: line.lineTotalInr,
      });
    } else {
      grouped.set(categoryId, {
        categoryId,
        category: categoryId,
        categoryLabel,
        categorySortOrder: Math.min(existing.categorySortOrder ?? 999, categorySortOrder),
        itemCount: existing.itemCount + 1,
        totalQuantity: existing.totalQuantity + line.quantity,
        subtotalInr: existing.subtotalInr + line.lineTotalInr,
      });
    }
  }

  return Array.from(grouped.values()).sort(
    (a, b) =>
      (a.categorySortOrder ?? 999) - (b.categorySortOrder ?? 999)
      || a.categoryLabel.localeCompare(b.categoryLabel),
  );
}

export interface CalculatedPosBillPricing {
  readonly lines: readonly CalculatedPosLine[];
  readonly foodLines: readonly CalculatedPosFoodLine[];
  readonly categorySubtotals: readonly PosCategorySubtotal[];
  readonly foodCategorySubtotals: readonly PosFoodCategorySubtotal[];
  readonly initialSubtotalInr: number;
  readonly extensionSubtotalInr: number;
  readonly setupSubtotalInr: number;
  readonly foodSubtotalInr: number;
  readonly totalAmountInr: number;
}

export function calculatePosBillPricing(
  inputs: readonly PosBillCreateLineInput[] = [],
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
  foodInputs: readonly PosBillFoodLineInput[] = [],
  foodCatalog: readonly PosFoodItem[] = [],
): CalculatedPosBillPricing {
  const safeSetupInputs = Array.isArray(inputs) ? inputs : [];
  const safeFoodInputs = Array.isArray(foodInputs) ? foodInputs : [];

  if (safeSetupInputs.length === 0 && safeFoodInputs.length === 0) {
    throw new PosPricingValidationError('At least one setup or food item is required for a POS bill.');
  }

  const seenLineKeys = new Set<string>();
  const calculatedLines: CalculatedPosLine[] = [];

  for (const input of safeSetupInputs) {
    const calculated = calculatePosLineCharge(input, rules, setups);
    const dedupeKey = calculated.productSku
      ? `sku:${calculated.productSku}`
      : `setup:${calculated.setup.id}`;
    if (seenLineKeys.has(dedupeKey)) {
      throw new PosPricingValidationError(
        calculated.productSku
          ? `Duplicate gaming product "${calculated.productSku}" cannot appear twice in the same POS bill.`
          : `Duplicate setup "${calculated.setup.code}" cannot appear twice in the same POS bill.`,
      );
    }
    seenLineKeys.add(dedupeKey);
    calculatedLines.push(calculated);
  }

  const seenFoodIds = new Set<string>();
  const calculatedFoodLines: CalculatedPosFoodLine[] = [];
  for (const foodInput of safeFoodInputs) {
    const calculatedFood = calculatePosFoodLineCharge(foodInput, foodCatalog);
    if (seenFoodIds.has(calculatedFood.foodItem.id)) {
      throw new PosPricingValidationError(
        `Duplicate food item "${calculatedFood.foodItem.name}" cannot appear twice in the same POS bill.`,
      );
    }
    seenFoodIds.add(calculatedFood.foodItem.id);
    calculatedFoodLines.push(calculatedFood);
  }

  const categorySubtotals = calculateCategorySubtotals(
    calculatedLines.map((line) => ({
      category: line.setup.category,
      categoryLabel: line.setup.categoryLabel,
      playerCount: line.playerCount,
      quantity: line.quantity,
      initialAmountInr: line.initialAmountInr,
      extensionAmountInr: line.extensionAmountInr,
      lineTotalInr: line.lineTotalInr,
    })),
  );

  const foodCategorySubtotals = calculateFoodCategorySubtotals(calculatedFoodLines);

  let initialSubtotalInr = 0;
  let extensionSubtotalInr = 0;
  let foodSubtotalInr = 0;

  for (const line of calculatedLines) {
    initialSubtotalInr += line.initialAmountInr;
    extensionSubtotalInr += line.extensionAmountInr;
  }

  for (const foodLine of calculatedFoodLines) {
    foodSubtotalInr += foodLine.lineTotalInr;
  }

  const setupSubtotalInr = initialSubtotalInr + extensionSubtotalInr;
  const totalAmountInr = setupSubtotalInr + foodSubtotalInr;

  return {
    lines: calculatedLines,
    foodLines: calculatedFoodLines,
    categorySubtotals,
    foodCategorySubtotals,
    initialSubtotalInr,
    extensionSubtotalInr,
    setupSubtotalInr,
    foodSubtotalInr,
    totalAmountInr,
  };
}

export function derivePosPaymentMode(
  totalAmountInr: number,
  cashAmountInr: number,
  upiAmountInr: number,
  walletAmountInr: number = 0,
): PosPaymentMode {
  const total = assertNonNegativeRupeeInt(totalAmountInr, 'totalAmountInr');
  const cash = assertNonNegativeRupeeInt(cashAmountInr, 'cashAmountInr');
  const upi = assertNonNegativeRupeeInt(upiAmountInr, 'upiAmountInr');
  const wallet = assertNonNegativeRupeeInt(walletAmountInr, 'walletAmountInr');

  if (cash + upi + wallet !== total) {
    throw new PosPricingValidationError(
      `Cash (₹${cash}) + UPI (₹${upi}) + Wallet (₹${wallet}) must equal the bill total (₹${total}).`,
    );
  }
  if (wallet > 0 && cash === 0 && upi === 0) return 'FULL_WALLET';
  if (wallet > 0) return 'PARTIAL_WALLET';
  if (cash > 0 && upi > 0) return 'PARTIAL_CASH_UPI';
  if (cash > 0) return 'FULL_CASH';
  return 'FULL_UPI';
}

export function resolvePosPaymentInput(
  totalAmountInr: number,
  payment: PosBillPaymentInput,
): PosPaymentCalculation {
  const total = assertNonNegativeRupeeInt(totalAmountInr, 'totalAmountInr');

  if (
    payment.cashAmountInr !== undefined
    || payment.upiAmountInr !== undefined
    || payment.walletAmountInr !== undefined
  ) {
    const cash = assertNonNegativeRupeeInt(payment.cashAmountInr ?? 0, 'cashAmountInr');
    const upi = assertNonNegativeRupeeInt(payment.upiAmountInr ?? 0, 'upiAmountInr');
    const wallet = assertNonNegativeRupeeInt(payment.walletAmountInr ?? 0, 'walletAmountInr');
    if (cash + upi + wallet !== total) {
      throw new PosPricingValidationError(
        `Cash (₹${cash}) + UPI (₹${upi}) + Wallet (₹${wallet}) must strictly equal bill total (₹${total}).`,
      );
    }
    const mode =
      total === 0 && payment.mode && payment.mode !== 'PARTIAL_CASH_UPI' && payment.mode !== 'PARTIAL_WALLET'
        ? payment.mode
        : derivePosPaymentMode(total, cash, upi, wallet);
    if (total > 0 && payment.mode && payment.mode !== mode) {
      throw new PosPricingValidationError(
        `Payment mode ${payment.mode} conflicts with Cash ₹${cash} + UPI ₹${upi} + Wallet ₹${wallet}.`,
      );
    }
    return {
      mode,
      totalAmountInr: total,
      cashAmountInr: cash,
      upiAmountInr: upi,
      walletAmountInr: wallet,
      totalReceivedInr: cash + upi + wallet,
      received: false,
      isValid: true,
    };
  }

  if (!payment.mode) {
    throw new PosPricingValidationError(
      'A payment method (FULL_CASH, FULL_UPI, PARTIAL_CASH_UPI, FULL_WALLET, or PARTIAL_WALLET) is required.',
    );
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
  manualWalletAmountInr?: number,
): PosPaymentCalculation {
  const total = assertNonNegativeRupeeInt(totalAmountInr, 'totalAmountInr');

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
      walletAmountInr: 0,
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
      walletAmountInr: 0,
      totalReceivedInr: total,
      received: false,
      isValid: true,
    };
  }

  if (mode === 'FULL_WALLET') {
    return {
      mode: 'FULL_WALLET',
      totalAmountInr: total,
      cashAmountInr: 0,
      upiAmountInr: 0,
      walletAmountInr: total,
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
      walletAmountInr: 0,
      totalReceivedInr: cash + upi,
      received: false,
      isValid: cash + upi === total,
    };
  }

  if (mode === 'PARTIAL_WALLET') {
    const wallet = assertNonNegativeRupeeInt(manualWalletAmountInr ?? 0, 'walletAmountInr');
    const cash = assertNonNegativeRupeeInt(manualCashAmountInr ?? 0, 'cashAmountInr');
    if (wallet <= 0 || wallet >= total) {
      throw new PosPricingValidationError(
        `For PARTIAL_WALLET payment, wallet amount (${wallet}) must be between ₹1 and ₹${Math.max(0, total - 1)}.`,
      );
    }
    if (wallet + cash > total) {
      throw new PosPricingValidationError(
        `Wallet (₹${wallet}) + Cash (₹${cash}) cannot exceed bill total (₹${total}).`,
      );
    }
    const upi = total - wallet - cash;
    assertNonNegativeRupeeInt(upi, 'upiAmountInr');
    return {
      mode: 'PARTIAL_WALLET',
      totalAmountInr: total,
      cashAmountInr: cash,
      upiAmountInr: upi,
      walletAmountInr: wallet,
      totalReceivedInr: cash + upi + wallet,
      received: false,
      isValid: cash + upi + wallet === total,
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
  walletAmountInr: number = 0,
): PaymentValidationResult {
  if (!Number.isSafeInteger(totalAmountInr) || totalAmountInr < 0) {
    return { valid: false, error: 'Bill total cannot be negative or non-integer.' };
  }
  if (!Number.isSafeInteger(cashAmountInr) || cashAmountInr < 0) {
    return { valid: false, error: 'Cash amount cannot be negative or non-integer.' };
  }
  if (!Number.isSafeInteger(upiAmountInr) || upiAmountInr < 0) {
    return { valid: false, error: 'UPI amount cannot be negative or non-integer.' };
  }
  if (!Number.isSafeInteger(walletAmountInr) || walletAmountInr < 0) {
    return { valid: false, error: 'Wallet amount cannot be negative or non-integer.' };
  }
  if (cashAmountInr > totalAmountInr || walletAmountInr > totalAmountInr) {
    return { valid: false, error: 'Payment portion cannot exceed bill total.' };
  }
  if (cashAmountInr + upiAmountInr + walletAmountInr !== totalAmountInr) {
    return {
      valid: false,
      error:
        walletAmountInr > 0
          ? 'Wallet + Cash + UPI must equal the exact bill total.'
          : 'Cash + UPI must equal the exact bill total.',
    };
  }
  return { valid: true };
}

export interface BuildPosPaymentEntriesOptions {
  readonly markAsReceived?: boolean;
  readonly referenceNote?: string | null;
  readonly createdAtIso?: string;
}

/**
 * Generates separate Cash, UPI, and Wallet ledger entries from a validated payment calculation.
 */
export function buildPosPaymentEntries(
  billId: string,
  payment: PosPaymentCalculation,
  options?: BuildPosPaymentEntriesOptions,
): PosBillPayment[] {
  const walletAmountInr = payment.walletAmountInr ?? 0;
  const validation = validatePosPaymentAmounts(
    payment.totalAmountInr,
    payment.cashAmountInr,
    payment.upiAmountInr,
    walletAmountInr,
  );
  if (!validation.valid) {
    throw new PosPricingValidationError(validation.error || 'Invalid POS payment split.');
  }

  const received = Boolean(options?.markAsReceived);
  const createdAtIso = options?.createdAtIso ?? new Date().toISOString();
  const referenceNote = options?.referenceNote ?? null;

  const entries: PosBillPayment[] = [];
  if (walletAmountInr > 0) {
    entries.push({
      id: `${billId}-pay-wallet`,
      billId,
      entryType: 'INITIAL',
      method: 'WALLET',
      amountInr: walletAmountInr,
      received,
      referenceNote,
      createdAtIso,
    });
  }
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
  readonly previousWalletInr: number;
  readonly correctedCashInr: number;
  readonly correctedUpiInr: number;
  readonly correctedWalletInr: number;
  readonly cashDeltaInr: number;
  readonly upiDeltaInr: number;
  readonly walletDeltaInr: number;
  readonly correctedPaymentMode: PosPaymentMode;
  readonly adjustmentEntries: readonly PosBillPayment[];
}

/**
 * Pure correction calculation & ledger reconciliation engine.
 * Computes authoritative corrected line totals, validates that corrected Cash + UPI + Wallet
 * equals corrected total, and produces signed adjustment entries without discarding old rows.
 */
export function calculatePosCorrectionReconciliation(params: {
  readonly billId: string;
  readonly existingTotalInr: number;
  readonly existingCashInr: number;
  readonly existingUpiInr: number;
  readonly existingWalletInr?: number;
  readonly correctedLines: readonly PosBillCreateLineInput[];
  readonly correctedFoodLines?: readonly PosBillFoodLineInput[];
  readonly correctedCashInr: number;
  readonly correctedUpiInr: number;
  readonly correctedWalletInr?: number;
  readonly correctionId?: string;
  readonly referenceNote?: string | null;
  readonly createdAtIso?: string;
  readonly rules?: readonly PosPricingRule[];
  readonly setups?: readonly PosSetup[];
  readonly foodCatalog?: readonly PosFoodItem[];
}): PosCorrectionReconciliation {
  const {
    billId,
    existingTotalInr,
    existingCashInr,
    existingUpiInr,
    existingWalletInr = 0,
    correctedLines,
    correctedFoodLines = [],
    correctedCashInr,
    correctedUpiInr,
    correctedWalletInr = 0,
    correctionId = null,
    referenceNote = null,
    createdAtIso = new Date().toISOString(),
    rules = POS_PRICING_RULES,
    setups = POS_SETUPS,
    foodCatalog = [],
  } = params;

  const correctedPricing = calculatePosBillPricing(
    correctedLines,
    rules,
    setups,
    correctedFoodLines,
    foodCatalog,
  );
  const correctedPaymentMode = derivePosPaymentMode(
    correctedPricing.totalAmountInr,
    correctedCashInr,
    correctedUpiInr,
    correctedWalletInr,
  );

  const cashDeltaInr = correctedCashInr - existingCashInr;
  const upiDeltaInr = correctedUpiInr - existingUpiInr;
  const walletDeltaInr = correctedWalletInr - existingWalletInr;

  const adjustmentEntries: PosBillPayment[] = [];
  if (walletDeltaInr !== 0) {
    adjustmentEntries.push({
      id: `${billId}-adj-wallet`,
      billId,
      entryType: 'CORRECTION_ADJUSTMENT',
      method: 'WALLET',
      amountInr: walletDeltaInr,
      received: true,
      correctionId,
      referenceNote,
      createdAtIso,
    });
  }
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
    previousWalletInr: existingWalletInr,
    correctedCashInr,
    correctedUpiInr,
    correctedWalletInr,
    cashDeltaInr,
    upiDeltaInr,
    walletDeltaInr,
    correctedPaymentMode,
    adjustmentEntries,
  };
}

/**
 * Pure builder combining POS pricing and atomic Cash/UPI/Wallet payment split
 * into an immutable-snapshot PosBill structure with zero session/timer fields.
 */
export function createPosBillSnapshot(
  input: PosBillCreateInput,
  nowIsoOrMs: string | number = Date.now(),
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
  setups: readonly PosSetup[] = POS_SETUPS,
  foodCatalog: readonly PosFoodItem[] = [],
): PosBillCreateResult {
  const nowMs = typeof nowIsoOrMs === 'number'
    ? (Number.isFinite(nowIsoOrMs) ? nowIsoOrMs : Date.now())
    : Date.parse(nowIsoOrMs);
  if (!Number.isFinite(nowMs)) {
    throw new PosPricingValidationError('nowIsoOrMs must be a valid timestamp.');
  }

  const createdAtIso = new Date(nowMs).toISOString();
  const businessDate = getPosIstBusinessDate(nowMs);
  const pricing = calculatePosBillPricing(
    input.lines ?? [],
    rules,
    setups,
    input.foodLines ?? [],
    foodCatalog,
  );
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
    productSku: line.productSku ?? null,
    durationMinutes: line.durationMinutes ?? null,
    quantity: line.quantity,
    unitPriceSnapshotInr: line.unitPriceSnapshotInr ?? null,
    pricingRuleIdSnapshot: line.rule.id,
    pricingVersionSnapshot: POS_PRICING_VERSION,
    createdAtIso,
  }));

  const foodItems: PosBillFoodItem[] = pricing.foodLines.map((line, index) => ({
    id: `${billId}-food-${index + 1}`,
    billId,
    foodItemId: line.foodItem.id,
    foodNameSnapshot: line.foodItem.name,
    categorySnapshot: line.foodItem.categoryId || line.foodItem.category,
    categoryLabelSnapshot: line.foodItem.categoryName || line.foodItem.categoryLabel,
    categoryIdSnapshot: line.foodItem.categoryId || line.foodItem.category,
    itemTypeSnapshot: line.foodItem.itemType ?? 'FOOD',
    unitPriceSnapshotInr: line.unitPriceInr,
    quantity: line.quantity,
    lineTotalInr: line.lineTotalInr,
    sortOrder: index + 1,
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
    memberId: input.memberId?.trim() || null,
    memberCode: input.memberCode?.trim() || null,
    items,
    foodItems,
    categorySubtotals: pricing.categorySubtotals,
    foodCategorySubtotals: pricing.foodCategorySubtotals,
    initialSubtotalInr: pricing.initialSubtotalInr,
    extensionSubtotalInr: pricing.extensionSubtotalInr,
    setupSubtotalInr: pricing.setupSubtotalInr,
    foodSubtotalInr: pricing.foodSubtotalInr,
    totalAmountInr: pricing.totalAmountInr,
    paymentMode: paymentCalculation.mode,
    paymentStatus: 'PAID',
    cashAmountInr: paymentCalculation.cashAmountInr,
    upiAmountInr: paymentCalculation.upiAmountInr,
    walletAmountInr: paymentCalculation.walletAmountInr ?? 0,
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
