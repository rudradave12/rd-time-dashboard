import type {
  FoodImageFitMode,
  FoodImageFocalPosition,
  PosFoodItem,
  PosFoodItemType,
} from '@rd-dashboard/shared';

export const FOOD_IMAGE_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;

const FOOD_IMAGE_ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

export const FOOD_IMAGE_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB raw upload limit
export const FOOD_IMAGE_MIN_DIMENSION_PX = 64;
export const FOOD_IMAGE_MAX_DIMENSION_PX = 8000;
export const FOOD_IMAGE_MAX_STORED_DATA_URL_LEN = 380_000;
export const MAX_POS_FOOD_ITEM_QTY = 100;

export interface FoodImageMetaInput {
  readonly name?: string;
  readonly type: string;
  readonly size: number;
}

export interface FoodImageValidationResult {
  readonly valid: boolean;
  readonly inferredMime?: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly error?: string;
}

export interface FoodItemMediaMetadata {
  readonly imageUrl: string | null;
  readonly imagePosition: FoodImageFocalPosition;
  readonly imageFit: FoodImageFitMode;
  readonly description: string | null;
  readonly updatedAtIso: string;
}

export type FoodArtworkCategory =
  | 'beverage'
  | 'sandwich'
  | 'noodles'
  | 'fries'
  | 'combo'
  | 'addon'
  | 'food';

export type FoodCartQuantities = Record<string, number>;

export interface PosFoodCartLine {
  readonly item: PosFoodItem;
  readonly quantity: number;
  readonly unitPriceInr: number;
  readonly lineTotalInr: number;
}

export interface PosFoodCartSummary {
  readonly lines: readonly PosFoodCartLine[];
  readonly distinctItemCount: number;
  readonly totalQuantity: number;
  readonly subtotalInr: number;
  readonly adjustmentInr: number;
  readonly finalTotalInr: number;
  readonly totalAmountInr: number;
  readonly isEmpty: boolean;
}

function inferMimeFromFilename(name?: string): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const lower = String(name || '').trim().toLowerCase();
  if (!lower) return null;
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

/**
 * Checks leading magic bytes of an image buffer to verify it is a genuine JPG, PNG, or WebP file.
 */
export function detectFoodImageMimeFromBytes(
  bytes: Uint8Array,
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (!bytes || bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Validates a selected food image file's MIME type (with extension fallback for mobile pickers)
 * and byte size before decoding.
 */
export function validateFoodImageFile(meta: FoodImageMetaInput): FoodImageValidationResult {
  const rawMime = String(meta.type || '').trim().toLowerCase();
  let normalizedMime: 'image/jpeg' | 'image/png' | 'image/webp' | null = null;

  if (rawMime === 'image/jpeg' || rawMime === 'image/jpg') {
    normalizedMime = 'image/jpeg';
  } else if (rawMime === 'image/png') {
    normalizedMime = 'image/png';
  } else if (rawMime === 'image/webp') {
    normalizedMime = 'image/webp';
  } else if (rawMime === '' || rawMime === 'application/octet-stream') {
    const extMime = inferMimeFromFilename(meta.name);
    if (extMime) {
      normalizedMime = extMime;
    }
  }

  if (!normalizedMime) {
    const extHint = meta.name && !FOOD_IMAGE_ALLOWED_EXTENSIONS.some((ext) => meta.name!.toLowerCase().endsWith(ext))
      ? ` (${meta.name})`
      : '';
    return {
      valid: false,
      error: `Unsupported image format${extHint}. Please upload a JPG, PNG, or WebP photo.`,
    };
  }
  if (!Number.isFinite(meta.size) || meta.size <= 0) {
    return {
      valid: false,
      error: 'The selected image file is empty. Please choose another photo.',
    };
  }
  if (meta.size > FOOD_IMAGE_MAX_FILE_BYTES) {
    return {
      valid: false,
      error: 'Image exceeds the 5 MB upload limit. Please select a smaller photo.',
    };
  }
  return { valid: true, inferredMime: normalizedMime };
}

/**
 * Validates decoded natural pixel dimensions of a food photo.
 */
export function validateFoodImageDimensions(
  width: number,
  height: number,
): FoodImageValidationResult {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { valid: false, error: 'Unable to read image dimensions. Try another file.' };
  }
  if (width < FOOD_IMAGE_MIN_DIMENSION_PX || height < FOOD_IMAGE_MIN_DIMENSION_PX) {
    return {
      valid: false,
      error: `Image is too small (${Math.round(width)}×${Math.round(height)}px). Minimum is ${FOOD_IMAGE_MIN_DIMENSION_PX}×${FOOD_IMAGE_MIN_DIMENSION_PX}px.`,
    };
  }
  if (width > FOOD_IMAGE_MAX_DIMENSION_PX || height > FOOD_IMAGE_MAX_DIMENSION_PX) {
    return {
      valid: false,
      error: `Image dimensions are too large (${Math.round(width)}×${Math.round(height)}px). Maximum is ${FOOD_IMAGE_MAX_DIMENSION_PX}px.`,
    };
  }
  return { valid: true };
}

/**
 * Sanitizes a stored product image reference. Rejects ephemeral `blob:` URLs,
 * `javascript:` URLs, and oversized payloads so saved references stay durable.
 */
export function sanitizePersistentFoodImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^blob:/i.test(trimmed) || /^javascript:/i.test(trimmed)) return null;
  if (/^data:image\/(?:jpeg|jpg|png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed.length <= FOOD_IMAGE_MAX_STORED_DATA_URL_LEN ? trimmed : null;
  }
  if (/^https?:\/\/[^\s]+$/i.test(trimmed) || /^\/[A-Za-z0-9_./-]+$/.test(trimmed)) {
    return trimmed.slice(0, 2048);
  }
  return null;
}

export function normalizeFoodImagePosition(raw: unknown): FoodImageFocalPosition {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'top' || val === 'bottom' || val === 'left' || val === 'right') {
    return val;
  }
  return 'center';
}

export function normalizeFoodImageFit(raw: unknown): FoodImageFitMode {
  return String(raw || '').trim().toLowerCase() === 'contain' ? 'contain' : 'cover';
}

export function resolveFoodObjectPositionCss(position?: FoodImageFocalPosition | null): string {
  switch (position) {
    case 'top':
      return '50% 18%';
    case 'bottom':
      return '50% 82%';
    case 'left':
      return '20% 50%';
    case 'right':
      return '80% 50%';
    default:
      return '50% 50%';
  }
}

/**
 * Classifies any food item or category into a bespoke RD vegetarian food SVG illustration key.
 */
export function resolveFoodArtworkCategory(
  categoryName?: string | null,
  itemName?: string | null,
  itemType?: PosFoodItemType | null,
): FoodArtworkCategory {
  if (itemType === 'ADD_ON') return 'addon';
  const hay = `${categoryName || ''} ${itemName || ''}`.toLowerCase();
  if (/dip|butter|cheese slice|extra|topping|add.?on|sauce|mayo/.test(hay)) return 'addon';
  if (/coffee|tea|drink|beverage|shake|soda|mojito|juice|bull|cola|water|cooler|lassi|milk/.test(hay)) {
    return 'beverage';
  }
  if (/sandwich|toast|panini|sub|wrap|roll|garlic bread/.test(hay)) return 'sandwich';
  if (/maggi|noodle|pasta|ramen|bowl|momos|biryani|rice/.test(hay)) return 'noodles';
  if (/fries|nacho|chips|snack|nugget|puff|samosa|wedges|popcorn|finger/.test(hay)) return 'fries';
  if (/combo|burger|pizza|meal|platter|pack|box/.test(hay)) return 'combo';
  return 'food';
}

/**
 * Checks whether a food item has a valid configured positive integer INR price
 * and is available for ordering.
 */
export function isFoodItemOrderable(item: Pick<PosFoodItem, 'priceInr' | 'isActive' | 'categoryIsActive'>): boolean {
  if (item.isActive === false || item.categoryIsActive === false) return false;
  return typeof item.priceInr === 'number' && Number.isSafeInteger(item.priceInr) && item.priceInr > 0;
}

/**
 * Pure immutable cart mutation: adds 1 unit (0 -> 1, 1 -> 2, ...) up to MAX_POS_FOOD_ITEM_QTY.
 * Keeps order quantity strictly independent from any inventory stock quantity.
 */
export function incrementFoodCartQuantity(
  cart: Readonly<Record<string, number>>,
  itemId: string,
  maxQty: number = MAX_POS_FOOD_ITEM_QTY,
): Record<string, number> {
  const key = itemId.trim().toLowerCase();
  if (!key) return { ...cart };
  const current = Math.max(0, Math.trunc(cart[key] ?? 0));
  const nextQty = Math.min(maxQty, current + 1);
  return {
    ...cart,
    [key]: nextQty,
  };
}

/**
 * Pure immutable cart mutation: decrements 1 unit. Reaching 0 removes the item cleanly.
 */
export function decrementFoodCartQuantity(
  cart: Readonly<Record<string, number>>,
  itemId: string,
): Record<string, number> {
  const key = itemId.trim().toLowerCase();
  if (!key || !(key in cart)) return { ...cart };
  const current = Math.max(0, Math.trunc(cart[key] ?? 0));
  const nextQty = current - 1;
  const copy = { ...cart };
  if (nextQty <= 0) {
    delete copy[key];
  } else {
    copy[key] = nextQty;
  }
  return copy;
}

/**
 * Pure immutable cart mutation: deletes the item completely regardless of current quantity.
 */
export function removeFoodCartItem(
  cart: Readonly<Record<string, number>>,
  itemId: string,
): Record<string, number> {
  const key = itemId.trim().toLowerCase();
  if (!key || !(key in cart)) return { ...cart };
  const copy = { ...cart };
  delete copy[key];
  return copy;
}

/**
 * Pure immutable cart mutation: sets exact integer quantity (<= 0 deletes item).
 */
export function setFoodCartQuantity(
  cart: Readonly<Record<string, number>>,
  itemId: string,
  quantity: number,
  maxQty: number = MAX_POS_FOOD_ITEM_QTY,
): Record<string, number> {
  const key = itemId.trim().toLowerCase();
  if (!key) return { ...cart };
  const normalized = Math.trunc(quantity);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    return removeFoodCartItem(cart, key);
  }
  return {
    ...cart,
    [key]: Math.min(maxQty, normalized),
  };
}

/**
 * Computes authoritative line totals, distinct count, total quantity, and final amount
 * strictly from active priced items in the shared catalogue. Never fabricates totals.
 */
export function computePosFoodCartSummary(
  cart: Readonly<Record<string, number>>,
  catalog: readonly PosFoodItem[],
  adjustmentInr = 0,
): PosFoodCartSummary {
  const byId = new Map<string, PosFoodItem>();
  for (const item of catalog) {
    byId.set(item.id.trim().toLowerCase(), item);
  }

  const lines: PosFoodCartLine[] = [];
  let totalQuantity = 0;
  let subtotalInr = 0;

  for (const [rawId, rawQty] of Object.entries(cart)) {
    const qty = Math.trunc(rawQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const item = byId.get(rawId.trim().toLowerCase());
    if (!item || !isFoodItemOrderable(item)) continue;
    const unitPriceInr = item.priceInr as number;
    const lineTotalInr = unitPriceInr * qty;
    lines.push({
      item,
      quantity: qty,
      unitPriceInr,
      lineTotalInr,
    });
    totalQuantity += qty;
    subtotalInr += lineTotalInr;
  }

  const safeAdjustment = Number.isFinite(adjustmentInr) ? Math.trunc(adjustmentInr) : 0;
  const finalTotalInr = lines.length === 0 ? 0 : Math.max(0, subtotalInr + safeAdjustment);

  return {
    lines,
    distinctItemCount: lines.length,
    totalQuantity,
    subtotalInr,
    adjustmentInr: lines.length === 0 ? 0 : safeAdjustment,
    finalTotalInr,
    totalAmountInr: finalTotalInr,
    isEmpty: lines.length === 0,
  };
}

/**
 * Formats an integer INR currency amount cleanly with Indian grouping.
 */
export function formatFoodPriceInr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}
