import type {
  BookingFoodItemId,
  BookingFoodMenuItem,
  BookingFoodSelection,
  BookingPaymentStatus,
} from '@rd-dashboard/shared';

const MAX_FOOD_QUANTITY = 999;
const MAX_PAYMENT_INR = 10_000_000;

function formatFallbackFoodName(itemId: string): string {
  return itemId
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function getFoodMenuItem(
  itemId: string,
  catalog: readonly BookingFoodMenuItem[] = [],
): BookingFoodMenuItem | undefined {
  const normalized = itemId.trim().toLowerCase();
  if (!normalized) return undefined;
  return catalog.find((item) => item.id.trim().toLowerCase() === normalized);
}

/**
 * Normalizes a persisted/API array of booking food items defensively so legacy
 * and dynamically-added catalog records cleanly preserve item names and quantities
 * without ever attaching food prices.
 */
export function normalizeBookingFoodSelections(
  rawItems: unknown,
  catalog?: readonly BookingFoodMenuItem[],
): BookingFoodSelection[] {
  if (!Array.isArray(rawItems)) return [];
  const catalogById = catalog
    ? new Map(catalog.map((item) => [item.id.trim().toLowerCase(), item]))
    : null;
  const deduped = new Map<BookingFoodItemId, BookingFoodSelection>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const rawId = typeof record.itemId === 'string'
      ? record.itemId.trim().toLowerCase()
      : typeof record.item_id === 'string'
        ? record.item_id.trim().toLowerCase()
        : '';
    if (!rawId) continue;

    const menuEntry = catalogById?.get(rawId);
    const rawQty = record.quantity;
    const qty = typeof rawQty === 'number'
      ? rawQty
      : typeof rawQty === 'string' && /^\d+$/.test(rawQty.trim())
        ? Number(rawQty.trim())
        : NaN;

    if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_FOOD_QUANTITY) continue;

    const rawName = typeof record.name === 'string' && record.name.trim()
      ? record.name.trim()
      : '';
    const displayName = menuEntry?.name || rawName || formatFallbackFoodName(rawId);
    const itemId = menuEntry?.id || rawId;

    const selection: BookingFoodSelection = {
      itemId,
      name: displayName,
      quantity: qty,
      ...(menuEntry?.categoryId ? { categoryId: menuEntry.categoryId } : {}),
      ...(menuEntry?.categoryName ? { categoryName: menuEntry.categoryName } : {}),
      ...(menuEntry?.itemType ? { itemType: menuEntry.itemType } : {}),
    };
    deduped.set(itemId, selection);
  }

  return Array.from(deduped.values());
}

/**
 * Validates submitted food selections strictly before persisting:
 * - Rejects non-array payloads
 * - Rejects unknown menu items when a live catalog is supplied
 * - Rejects duplicates
 * - Rejects zero, negative, decimal, or non-integer quantities
 */
export function validateBookingFoodSelections(
  rawItems: unknown,
  catalog?: readonly BookingFoodMenuItem[],
): { valid: true; items: BookingFoodSelection[] } | { valid: false; error: string } {
  if (rawItems === undefined || rawItems === null) {
    return { valid: true, items: [] };
  }
  if (!Array.isArray(rawItems)) {
    return { valid: false, error: 'Food selection list must be an array.' };
  }

  const catalogById = catalog && catalog.length > 0
    ? new Map(catalog.map((item) => [item.id.trim().toLowerCase(), item]))
    : null;
  const seen = new Set<BookingFoodItemId>();
  const validated: BookingFoodSelection[] = [];

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') {
      return { valid: false, error: 'Each selected food entry must be an object.' };
    }
    const record = raw as Record<string, unknown>;
    const rawId = typeof record.itemId === 'string'
      ? record.itemId.trim().toLowerCase()
      : '';
    if (!rawId) {
      return { valid: false, error: 'Food item ID is required.' };
    }

    const menuEntry = catalogById?.get(rawId);
    if (catalogById && !menuEntry) {
      return {
        valid: false,
        error: `Unknown food catalog item: ${rawId}.`,
      };
    }

    const resolvedId = menuEntry?.id ?? rawId;
    const resolvedName =
      menuEntry?.name
      || (typeof record.name === 'string' && record.name.trim() ? record.name.trim() : '')
      || formatFallbackFoodName(resolvedId);

    if (seen.has(resolvedId)) {
      return {
        valid: false,
        error: `Duplicate food item selected: ${resolvedName}.`,
      };
    }
    seen.add(resolvedId);

    const qty = record.quantity;
    if (typeof qty !== 'number' || !Number.isFinite(qty) || !Number.isInteger(qty)) {
      return {
        valid: false,
        error: `Quantity for ${resolvedName} must be a whole positive integer.`,
      };
    }
    if (qty <= 0 || qty > MAX_FOOD_QUANTITY) {
      return {
        valid: false,
        error: `Quantity for ${resolvedName} must be between 1 and ${MAX_FOOD_QUANTITY}.`,
      };
    }

    validated.push({
      itemId: resolvedId,
      name: resolvedName,
      quantity: qty,
    });
  }

  return { valid: true, items: validated };
}

/**
 * Validates the manual payment amount text field without auto-inventing or
 * auto-coercing Paid/Unpaid status:
 * - Blank/whitespace -> null (empty / not entered)
 * - Strictly non-negative integer INR otherwise (no negatives, decimals, or text)
 */
export function parseAndValidateBookingAmountInput(
  rawInput: string | number | null | undefined,
): { valid: true; amountInr: number | null } | { valid: false; error: string } {
  if (rawInput === null || rawInput === undefined) {
    return { valid: true, amountInr: null };
  }
  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || !Number.isInteger(rawInput)) {
      return { valid: false, error: 'Manual payment amount must be a whole INR integer.' };
    }
    if (rawInput < 0 || rawInput > MAX_PAYMENT_INR) {
      return {
        valid: false,
        error: rawInput < 0
          ? 'Payment amount cannot be negative.'
          : `Payment amount cannot exceed ₹${MAX_PAYMENT_INR.toLocaleString('en-IN')}.`,
      };
    }
    return { valid: true, amountInr: rawInput };
  }

  const trimmed = rawInput.trim();
  if (trimmed === '') {
    return { valid: true, amountInr: null };
  }
  if (trimmed.startsWith('-')) {
    return { valid: false, error: 'Payment amount cannot be negative.' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, error: 'Enter a valid whole-rupee INR amount (digits only).' };
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_PAYMENT_INR) {
    return {
      valid: false,
      error: `Payment amount must be between ₹0 and ₹${MAX_PAYMENT_INR.toLocaleString('en-IN')}.`,
    };
  }

  return { valid: true, amountInr: parsed };
}

/**
 * Validates Advanced Booking payment fields:
 * - Requires an explicit 'PAID' or 'UNPAID' choice
 * - Rejects negative, decimal, or non-numeric amounts
 * - Preserves manually entered amounts untouched regardless of status
 */
export function validateBookingPaymentInput(input: {
  paymentStatus: BookingPaymentStatus | null | undefined | '';
  amountInput: string | number | null | undefined;
}):
  | { valid: true; paymentStatus: BookingPaymentStatus; paidAmountInr: number | null }
  | { valid: false; error: string } {
  if (input.paymentStatus !== 'PAID' && input.paymentStatus !== 'UNPAID') {
    return { valid: false, error: 'Please select payment status (Paid or Unpaid).' };
  }

  const amountValidation = parseAndValidateBookingAmountInput(input.amountInput);
  if (!amountValidation.valid) {
    return amountValidation;
  }

  return {
    valid: true,
    paymentStatus: input.paymentStatus,
    paidAmountInr: amountValidation.amountInr,
  };
}

export function formatBookingPaymentStatusLabel(status?: BookingPaymentStatus | null): 'Paid' | 'Unpaid' {
  return status === 'PAID' ? 'Paid' : 'Unpaid';
}

export function formatBookingAmountDisplay(amountInr?: number | null): string {
  if (amountInr === null || amountInr === undefined || !Number.isFinite(amountInr)) {
    return 'Not entered';
  }
  return `₹${Math.trunc(amountInr).toLocaleString('en-IN')}`;
}

export function formatBookingAmountAscii(amountInr?: number | null): string {
  if (amountInr === null || amountInr === undefined || !Number.isFinite(amountInr)) {
    return 'Not entered';
  }
  return `Rs. ${Math.trunc(amountInr)}`;
}

/**
 * Selects the canonical lead item for displaying/printing a multi-setup group's
 * editable food selection and payment fields: prefers the first movable item
 * (`SCHEDULED` or `READY`), since immutable `ACTIVE`/`COMPLETED`/`CANCELLED`
 * siblings are never overwritten by Edit Details.
 */
export function selectCanonicalGroupBookingLead<T extends { status?: string | null }>(
  items: readonly T[],
): T | undefined {
  if (items.length === 0) return undefined;
  const movableLead = items.find((item) => {
    const status = String(item?.status || '').toUpperCase();
    return status !== 'ACTIVE' && status !== 'COMPLETED' && status !== 'CANCELLED';
  });
  return movableLead ?? items[0];
}
