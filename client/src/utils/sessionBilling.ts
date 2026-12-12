import {
  getOperatingMidnightMs,
  type BookingFoodSelection,
  type ConsolidatedSessionFoodLine,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type HistoryRecord,
  type RemovedBookingFoodLine,
  type SessionBillItemSourceType,
  type SessionFoodCatalogItem,
  type SessionFoodCategory,
  type SessionFoodItemType,
  type SessionFoodOrder,
  type SessionFoodOrderLineInput,
} from '@rd-dashboard/shared';

const MAX_FOOD_QUANTITY = 999;
const MAX_GAMEPLAY_INR = 10_000_000;

export class SessionBillingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionBillingValidationError';
  }
}

export function formatSessionPlayedDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${seconds}s`;
}

/**
 * Computes authoritative actual playing duration using the session's real start,
 * active/pause state, final/closing boundary (11:30 PM IST cap), and accumulated
 * pause intervals. Never substitutes scheduled booking duration.
 */
export function calculateAuthoritativePlayedSeconds(
  session: Pick<
    GameSession,
    | 'actualStartTime'
    | 'startTime'
    | 'finalEndTime'
    | 'status'
    | 'isPaused'
    | 'currentPauseStart'
    | 'totalPauseSeconds'
  >,
  nowMs: number = Date.now(),
): number {
  const actualStartIso = session.actualStartTime || session.startTime;
  const actualStartMs = new Date(actualStartIso).getTime();
  if (!Number.isFinite(actualStartMs)) return 0;

  const closingBoundaryMs = getOperatingMidnightMs(actualStartMs);
  let effectiveEndMs: number;

  if (session.finalEndTime) {
    const parsedFinal = new Date(session.finalEndTime).getTime();
    effectiveEndMs = Number.isFinite(parsedFinal)
      ? Math.min(parsedFinal, closingBoundaryMs)
      : Math.min(nowMs, closingBoundaryMs);
  } else if (session.isPaused || session.status === 'paused') {
    const pauseStartMs = session.currentPauseStart ? new Date(session.currentPauseStart).getTime() : nowMs;
    effectiveEndMs = Number.isFinite(pauseStartMs)
      ? Math.min(pauseStartMs, closingBoundaryMs)
      : Math.min(nowMs, closingBoundaryMs);
  } else {
    effectiveEndMs = Math.min(nowMs, closingBoundaryMs);
  }

  const totalWallSeconds = Math.max(0, Math.floor((effectiveEndMs - actualStartMs) / 1000));
  const pausedSeconds = Math.max(0, Math.floor(session.totalPauseSeconds || 0));
  return Math.max(0, totalWallSeconds - pausedSeconds);
}

/**
 * Strictly parses manually entered gameplay amount:
 * - Blank / whitespace -> INVALID (never silently coerced to zero!)
 * - Explicit "0" -> valid (0 INR)
 * - Negative / decimal / non-numeric -> INVALID
 */
export function parseSessionGameplayAmountInput(
  rawInput: string | number | null | undefined,
): { readonly valid: true; readonly amountInr: number } | { readonly valid: false; readonly error: string } {
  if (rawInput === null || rawInput === undefined) {
    return { valid: false, error: 'Game Charge is required. Enter a whole-rupee INR amount (or 0 explicitly).' };
  }

  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || !Number.isInteger(rawInput)) {
      return { valid: false, error: 'Game Charge must be a whole integer INR amount.' };
    }
    if (rawInput < 0) {
      return { valid: false, error: 'Game Charge cannot be negative.' };
    }
    if (rawInput > MAX_GAMEPLAY_INR) {
      return { valid: false, error: `Game Charge cannot exceed ₹${MAX_GAMEPLAY_INR.toLocaleString('en-IN')}.` };
    }
    return { valid: true, amountInr: rawInput };
  }

  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: 'Game Charge is required. Enter an explicit integer INR amount.' };
  }
  if (trimmed.startsWith('-')) {
    return { valid: false, error: 'Game Charge cannot be negative.' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error: 'Enter a valid whole-rupee INR Game Charge (digits only).' };
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_GAMEPLAY_INR) {
    return { valid: false, error: `Game Charge must be between ₹0 and ₹${MAX_GAMEPLAY_INR.toLocaleString('en-IN')}.` };
  }

  return { valid: true, amountInr: parsed };
}

export const parseGameChargeInput = parseSessionGameplayAmountInput;

/**
 * Parses Game Charge for Save Draft (allows leaving Game Charge blank as null,
 * while strictly rejecting decimals, negatives, or non-digits when entered).
 */
export function parseGameChargeDraftInput(
  rawInput: string | number | null | undefined,
): { readonly valid: true; readonly amountInr: number | null } | { readonly valid: false; readonly error: string } {
  if (rawInput === null || rawInput === undefined) {
    return { valid: true, amountInr: null };
  }
  if (typeof rawInput === 'string' && rawInput.trim() === '') {
    return { valid: true, amountInr: null };
  }
  return parseGameChargeInput(rawInput);
}

export function calculateTotalAmountInr(gameChargeInr: number, foodSubtotalInr: number): number {
  const safeGame = Math.max(0, Math.trunc(Number.isSafeInteger(gameChargeInr) ? gameChargeInr : 0));
  const safeFood = Math.max(0, Math.trunc(Number.isSafeInteger(foodSubtotalInr) ? foodSubtotalInr : 0));
  return safeGame + safeFood;
}

export function validateSessionFoodSaveItems(
  rawItems: readonly SessionFoodOrderLineInput[],
  catalog?: readonly SessionFoodCatalogItem[],
): readonly SessionFoodOrderLineInput[] {
  if (!Array.isArray(rawItems)) {
    throw new SessionBillingValidationError('Session food items must be an array.');
  }
  if (catalog !== undefined && catalog.length === 0 && rawItems.length > 0) {
    throw new SessionBillingValidationError('Live session food catalogue is unavailable. Refresh menu and retry.');
  }
  const byId = catalog ? new Map(catalog.map((item) => [item.id.trim().toLowerCase(), item])) : null;
  const deduped = new Map<string, number>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') {
      throw new SessionBillingValidationError('Each food item entry must be an object.');
    }
    const foodItemId = typeof raw.foodItemId === 'string' ? raw.foodItemId.trim().toLowerCase() : '';
    if (!foodItemId) {
      throw new SessionBillingValidationError('Food item ID is required.');
    }
    const entry = byId ? byId.get(foodItemId) : undefined;
    if (byId && !entry) {
      throw new SessionBillingValidationError(`Unknown food catalog item: ${foodItemId}.`);
    }
    if (entry && !entry.isActive) {
      throw new SessionBillingValidationError(`Food item "${entry.name}" is currently inactive.`);
    }
    const itemLabel = entry?.name ?? foodItemId;
    const qty = Number(raw.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_FOOD_QUANTITY) {
      throw new SessionBillingValidationError(
        `Quantity for ${itemLabel} must be a whole integer between 1 and ${MAX_FOOD_QUANTITY}.`,
      );
    }
    const canonicalId = entry?.id ?? foodItemId;
    deduped.set(canonicalId, (deduped.get(canonicalId) ?? 0) + qty);
  }

  return Array.from(deduped.entries()).map(([foodItemId, quantity]) => ({
    foodItemId,
    quantity,
  }));
}

export interface ConsolidateSessionFoodInput {
  readonly sessionId: string;
  readonly bookingId?: string | null;
  readonly bookingGroupId?: string | null;
  readonly bookingFoodAlreadyClaimedByBillNumber?: string | null;
  readonly bookingFoodItems?: readonly (BookingFoodSelection | { itemId?: string; item_id?: string; name?: string; quantity?: unknown })[];
  readonly bookingFoodOverrides?: Readonly<Record<string, number>> | null;
  readonly sessionFoodOrders?: readonly SessionFoodOrder[];
  readonly catalog?: readonly SessionFoodCatalogItem[];
  readonly gameChargeInr?: number | null;
  readonly draftVersion?: number;
  readonly draftUpdatedAtIso?: string | null;
}

function resolveLineSourceType(
  bookingQuantity: number,
  sessionQuantity: number,
): SessionBillItemSourceType {
  if (bookingQuantity > 0 && sessionQuantity > 0) return 'CONSOLIDATED';
  if (bookingQuantity > 0) return 'ADVANCE_BOOKING';
  return 'RUNNING_SESSION';
}

/**
 * Consolidates originating Advanced Booking food (unless already claimed on a
 * sibling session in the same multi-setup group) with live session food orders
 * using stable food item IDs and optional non-destructive draft overrides,
 * never mutating booking history or coercing unconfigured/inactive prices to zero.
 */
export function consolidateSessionFoodItems(
  input: ConsolidateSessionFoodInput,
): ConsolidatedSessionFoodSummary {
  const catalog = input.catalog ?? [];
  const catalogById = new Map<string, SessionFoodCatalogItem>(
    catalog.map((entry) => [entry.id.trim().toLowerCase(), entry]),
  );

  const normalizedOverrides: Record<string, number> = {};
  if (input.bookingFoodOverrides && typeof input.bookingFoodOverrides === 'object') {
    for (const [rawKey, rawVal] of Object.entries(input.bookingFoodOverrides)) {
      const key = rawKey.trim().toLowerCase();
      const val = Number(rawVal);
      if (key && Number.isInteger(val) && val >= 0 && val <= MAX_FOOD_QUANTITY) {
        normalizedOverrides[key] = val;
      }
    }
  }

  interface Bucket {
    foodItemId: string;
    fallbackName: string;
    fallbackCategory: SessionFoodCategory;
    fallbackCategoryLabel: string;
    fallbackCategorySortOrder: number;
    fallbackItemType: SessionFoodItemType;
    originalBookingQuantity: number;
    bookingQuantity: number;
    sessionQuantity: number;
    sourceBookingId: string | null;
    sourceSessionOrderIds: string[];
    invalidQtyError: string | null;
  }

  const buckets = new Map<string, Bucket>();
  const ensureBucket = (
    foodItemId: string,
    fallbackName: string,
    fallbackCategory: SessionFoodCategory = 'uncategorized',
    fallbackCategoryLabel = 'Menu',
    fallbackCategorySortOrder = 999,
    fallbackItemType: SessionFoodItemType = 'FOOD',
  ): Bucket => {
    const existing = buckets.get(foodItemId);
    if (existing) return existing;
    const created: Bucket = {
      foodItemId,
      fallbackName,
      fallbackCategory,
      fallbackCategoryLabel,
      fallbackCategorySortOrder,
      fallbackItemType,
      originalBookingQuantity: 0,
      bookingQuantity: 0,
      sessionQuantity: 0,
      sourceBookingId: null,
      sourceSessionOrderIds: [],
      invalidQtyError: null,
    };
    buckets.set(foodItemId, created);
    return created;
  };

  const claimedBySibling = Boolean(input.bookingFoodAlreadyClaimedByBillNumber);
  if (!claimedBySibling && Array.isArray(input.bookingFoodItems)) {
    for (const rawBookingFood of input.bookingFoodItems) {
      if (!rawBookingFood || typeof rawBookingFood !== 'object') continue;
      const rec = rawBookingFood as Record<string, unknown>;
      const rawId = typeof rec.itemId === 'string'
        ? rec.itemId.trim().toLowerCase()
        : typeof rec.item_id === 'string'
          ? rec.item_id.trim().toLowerCase()
          : '';
      const rawName = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rawId || 'Unknown item';
      if (!rawId) continue;

      const qty = Number(rec.quantity);
      const bucket = ensureBucket(
        rawId,
        rawName,
        typeof rec.categoryId === 'string' && rec.categoryId.trim() ? rec.categoryId.trim() : 'uncategorized',
        typeof rec.categoryName === 'string' && rec.categoryName.trim() ? rec.categoryName.trim() : 'Menu',
        999,
        rec.itemType === 'ADD_ON' ? 'ADD_ON' : 'FOOD',
      );
      if (!Number.isInteger(qty) || qty < 1 || qty > MAX_FOOD_QUANTITY) {
        bucket.invalidQtyError = `Invalid booking food quantity for "${rawName}".`;
        continue;
      }
      bucket.originalBookingQuantity += qty;
      bucket.bookingQuantity += qty;
      bucket.sourceBookingId = input.bookingId ?? null;
    }

    for (const bucket of buckets.values()) {
      if (bucket.originalBookingQuantity > 0 && Object.prototype.hasOwnProperty.call(normalizedOverrides, bucket.foodItemId)) {
        bucket.bookingQuantity = normalizedOverrides[bucket.foodItemId];
      }
    }
  }

  if (Array.isArray(input.sessionFoodOrders)) {
    for (const order of input.sessionFoodOrders) {
      if (!order) continue;
      const foodId = String(order.foodItemId || '').trim().toLowerCase();
      if (!foodId) continue;
      const bucket = ensureBucket(
        foodId,
        order.foodName || foodId,
        order.categoryIdSnapshot || order.category || 'uncategorized',
        order.categoryLabel || order.categoryIdSnapshot || 'Menu',
        999,
        order.itemTypeSnapshot ?? 'FOOD',
      );
      if (!Number.isInteger(order.quantity) || order.quantity < 1 || order.quantity > MAX_FOOD_QUANTITY) {
        bucket.invalidQtyError = `Invalid session food quantity for "${order.foodName || foodId}".`;
        continue;
      }
      bucket.sessionQuantity += order.quantity;
      if (order.id && !bucket.sourceSessionOrderIds.includes(order.id)) {
        bucket.sourceSessionOrderIds.push(order.id);
      }
    }
  }

  const lines: ConsolidatedSessionFoodLine[] = [];
  const removedBookingFoodLines: RemovedBookingFoodLine[] = [];
  const blockingIssues: string[] = [];
  let foodSubtotalInr = 0;

  const sortedBuckets = Array.from(buckets.values()).sort((a, b) => {
    const catA = catalogById.get(a.foodItemId);
    const catB = catalogById.get(b.foodItemId);
    const catSortA = catA?.categorySortOrder ?? a.fallbackCategorySortOrder ?? 999;
    const catSortB = catB?.categorySortOrder ?? b.fallbackCategorySortOrder ?? 999;
    if (catSortA !== catSortB) return catSortA - catSortB;
    if (catA && catB) return catA.sortOrder - catB.sortOrder;
    if (catA) return -1;
    if (catB) return 1;
    return a.fallbackName.localeCompare(b.fallbackName);
  });

  for (const bucket of sortedBuckets) {
    const catalogEntry = catalogById.get(bucket.foodItemId);
    const totalQuantity = bucket.bookingQuantity + bucket.sessionQuantity;
    const foodName = catalogEntry?.name || bucket.fallbackName;
    const categoryId = catalogEntry?.categoryId || catalogEntry?.category || bucket.fallbackCategory;
    const categoryName = catalogEntry?.categoryName || catalogEntry?.categoryLabel || bucket.fallbackCategoryLabel;
    const categorySortOrder = catalogEntry?.categorySortOrder ?? bucket.fallbackCategorySortOrder;
    const itemType: SessionFoodItemType = catalogEntry?.itemType ?? bucket.fallbackItemType;

    if (totalQuantity <= 0 && !bucket.invalidQtyError) {
      if (bucket.originalBookingQuantity > 0) {
        removedBookingFoodLines.push({
          foodItemId: bucket.foodItemId,
          foodName,
          originalBookingQuantity: bucket.originalBookingQuantity,
          categoryId,
          categoryName,
          itemType,
          sourceBookingId: bucket.sourceBookingId,
        });
      }
      continue;
    }

    const isActive = Boolean(catalogEntry?.isActive);
    const rawPrice = catalogEntry?.priceInr ?? null;
    const isPriceConfigured =
      isActive && rawPrice !== null && Number.isInteger(rawPrice) && rawPrice > 0;

    let issueReason: string | null = bucket.invalidQtyError;
    if (!issueReason && !catalogEntry) {
      issueReason = `Unknown food item "${foodName}" (${bucket.foodItemId}) cannot be resolved in approved menu.`;
    } else if (!issueReason && !isActive) {
      issueReason = `Food item "${foodName}" is inactive and cannot be finalized.`;
    } else if (!issueReason && !isPriceConfigured) {
      issueReason = `Price not configured for "${foodName}". Configure price before ending session.`;
    }

    if (issueReason) {
      blockingIssues.push(issueReason);
    }

    const lineTotalInr =
      isPriceConfigured && rawPrice !== null && !bucket.invalidQtyError
        ? rawPrice * totalQuantity
        : null;

    if (lineTotalInr !== null) {
      foodSubtotalInr += lineTotalInr;
    }

    lines.push({
      foodItemId: bucket.foodItemId,
      foodName,
      category: categoryId,
      categoryLabel: categoryName,
      categoryId,
      categoryName,
      categorySortOrder,
      itemType,
      bookingQuantity: bucket.bookingQuantity,
      originalBookingQuantity: bucket.originalBookingQuantity,
      sessionQuantity: bucket.sessionQuantity,
      quantity: totalQuantity,
      unitPriceInr: isPriceConfigured ? rawPrice : null,
      lineTotalInr,
      isActive,
      isPriceConfigured,
      issueReason,
      sourceBookingId: bucket.sourceBookingId,
      sourceSessionOrderIds: bucket.sourceSessionOrderIds,
      sourceType: resolveLineSourceType(bucket.bookingQuantity, bucket.sessionQuantity),
    });
  }

  return {
    sessionId: input.sessionId,
    bookingId: input.bookingId ?? null,
    bookingGroupId: input.bookingGroupId ?? null,
    bookingFoodAlreadyClaimedByBillNumber: input.bookingFoodAlreadyClaimedByBillNumber ?? null,
    lines,
    hasFood: lines.length > 0,
    foodSubtotalInr,
    canFinalize: blockingIssues.length === 0,
    blockingIssues,
    gameChargeInr: input.gameChargeInr ?? null,
    draftVersion: input.draftVersion ?? 0,
    draftUpdatedAtIso: input.draftUpdatedAtIso ?? null,
    bookingFoodOverrides: normalizedOverrides,
    removedBookingFoodLines,
  };
}

export function calculateSessionFinalBillPreview(
  summary: ConsolidatedSessionFoodSummary,
  rawGameplayInput: string | number | null | undefined,
):
  | {
      readonly valid: true;
      readonly gameplayAmountInr: number;
      readonly gameChargeInr: number;
      readonly foodSubtotalInr: number;
      readonly finalTotalInr: number;
    }
  | {
      readonly valid: false;
      readonly error: string;
      readonly foodSubtotalInr: number;
    } {
  if (!summary.canFinalize) {
    return {
      valid: false,
      error: summary.blockingIssues[0] || 'Configure all food item prices before finalizing.',
      foodSubtotalInr: summary.foodSubtotalInr,
    };
  }

  const parsedGameplay = parseSessionGameplayAmountInput(rawGameplayInput);
  if (!parsedGameplay.valid) {
    return {
      valid: false,
      error: parsedGameplay.error,
      foodSubtotalInr: summary.foodSubtotalInr,
    };
  }

  const finalTotalInr = calculateTotalAmountInr(parsedGameplay.amountInr, summary.foodSubtotalInr);
  return {
    valid: true,
    gameplayAmountInr: parsedGameplay.amountInr,
    gameChargeInr: parsedGameplay.amountInr,
    foodSubtotalInr: summary.foodSubtotalInr,
    finalTotalInr,
  };
}

/**
 * Reconstructs a read-compatible GameSession view from an archived HistoryRecord
 * so an auto-closed session with unbilled food can be finalized via EndConfirmModal
 * using its recorded actual play window.
 */
export function historyRecordToBillingSession(record: HistoryRecord): GameSession {
  return {
    id: record.sessionId || record.id,
    stationId: record.stationId,
    stationName: record.stationName,
    stationLabel: record.stationLabel || '',
    setupTypeId: record.setupTypeId,
    setupTitle: record.setupTitle,
    platform: record.platform,
    playerCount: record.playerCount,
    initialPlayerCount: record.initialPlayerCount,
    actualStartTime: record.actualStartTime,
    startTime: record.startTime,
    endTime: record.endTime,
    plannedDurationMinutes: record.plannedDurationMinutes,
    durationMinutes: record.durationMinutes,
    mode: record.mode === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED',
    currentEndTime: record.endTime,
    finalEndTime: record.finalEndTime || record.completedAt,
    isPaused: false,
    currentPauseStart: null,
    totalPauseSeconds: record.totalPauseSeconds,
    status: record.status === 'CANCELLED' ? 'cancelled' : 'completed',
    customerName: record.customerName,
    customerPhone: record.customerPhone ?? undefined,
    startMethod: record.startMethod,
    bookingId: record.bookingId ?? null,
    groupId: record.groupId ?? null,
    extensions: record.extensions || [],
    playerChanges: record.playerChanges || [],
    pauseIntervals: record.pauseIntervals || [],
    transfers: record.transfers,
    tokenNumber: record.tokenNumber,
    tokenDisplay: record.tokenDisplay,
    businessDate: record.businessDate,
    sessionBill: record.sessionBill ?? null,
    pendingFoodBill: record.pendingFoodBill ?? null,
    hasUnbilledFood: record.hasUnbilledFood,
    createdAt: record.actualStartTime || record.startTime,
    updatedAt: record.completedAt,
  };
}
