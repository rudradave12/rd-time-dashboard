import type {
  FoodImageFitMode,
  FoodImageFocalPosition,
  PosFoodItem,
} from '@rd-dashboard/shared';
import {
  FOOD_IMAGE_MAX_STORED_DATA_URL_LEN,
  detectFoodImageMimeFromBytes,
  normalizeFoodImageFit,
  normalizeFoodImagePosition,
  sanitizePersistentFoodImageUrl,
  validateFoodImageDimensions,
  validateFoodImageFile,
  type FoodItemMediaMetadata,
} from '../utils/foodCatalogModel.ts';
import { notifyFoodCatalogChanged, subscribeFoodCatalogChanged } from '../utils/foodCatalogEvents.ts';

export { notifyFoodCatalogChanged, subscribeFoodCatalogChanged };

const FOOD_MEDIA_STORAGE_KEY = 'rd_food_catalog_media_v1';

type FoodMediaMap = Record<string, FoodItemMediaMetadata>;

function normalizeItemKey(itemId: string): string {
  return String(itemId || '').trim().toLowerCase();
}

function readRawMediaMap(): FoodMediaMap {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(FOOD_MEDIA_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const sanitized: FoodMediaMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const key = normalizeItemKey(k);
      if (!key || !v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      sanitized[key] = {
        imageUrl: sanitizePersistentFoodImageUrl(rec.imageUrl),
        imagePosition: normalizeFoodImagePosition(rec.imagePosition),
        imageFit: normalizeFoodImageFit(rec.imageFit),
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim().slice(0, 180)
            : null,
        updatedAtIso:
          typeof rec.updatedAtIso === 'string' && rec.updatedAtIso
            ? rec.updatedAtIso
            : new Date().toISOString(),
      };
    }
    return sanitized;
  } catch {
    return {};
  }
}

function writeRawMediaMap(map: FoodMediaMap): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FOOD_MEDIA_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Handle storage quota gracefully without crashing
  }
}

export function getFoodItemMedia(itemId: string): FoodItemMediaMetadata | null {
  const key = normalizeItemKey(itemId);
  if (!key) return null;
  const map = readRawMediaMap();
  return map[key] ?? null;
}

export function getAllFoodItemMedia(): Readonly<FoodMediaMap> {
  return readRawMediaMap();
}

export function saveFoodItemMedia(
  itemId: string,
  patch: {
    readonly imageUrl?: string | null;
    readonly imagePosition?: FoodImageFocalPosition;
    readonly imageFit?: FoodImageFitMode;
    readonly description?: string | null;
  },
  broadcast = true,
): FoodItemMediaMetadata | null {
  const key = normalizeItemKey(itemId);
  if (!key) return null;
  const map = readRawMediaMap();
  const prev = map[key];

  const nextImageUrl =
    patch.imageUrl !== undefined
      ? sanitizePersistentFoodImageUrl(patch.imageUrl)
      : prev?.imageUrl ?? null;
  const nextPosition =
    patch.imagePosition !== undefined
      ? normalizeFoodImagePosition(patch.imagePosition)
      : prev?.imagePosition ?? 'center';
  const nextFit =
    patch.imageFit !== undefined
      ? normalizeFoodImageFit(patch.imageFit)
      : prev?.imageFit ?? 'cover';
  const nextDesc =
    patch.description !== undefined
      ? typeof patch.description === 'string' && patch.description.trim()
        ? patch.description.trim().slice(0, 180)
        : null
      : prev?.description ?? null;

  const entry: FoodItemMediaMetadata = {
    imageUrl: nextImageUrl,
    imagePosition: nextPosition,
    imageFit: nextFit,
    description: nextDesc,
    updatedAtIso: new Date().toISOString(),
  };

  if (!entry.imageUrl && !entry.description && entry.imagePosition === 'center' && entry.imageFit === 'cover') {
    delete map[key];
  } else {
    map[key] = entry;
  }

  writeRawMediaMap(map);
  if (broadcast) {
    notifyFoodCatalogChanged({ source: 'admin' });
  }
  return map[key] ?? null;
}

/**
 * Hydrates any food item record with persisted image/focal/description metadata,
 * giving priority to authoritative backend fields if present, and falling back to
 * the shared media store so Food Menu Manager edits propagate immediately across
 * POS Food Catalogue, Advanced Booking, and Session Food.
 */
export function hydrateFoodItemWithMedia<
  T extends {
    readonly id: string;
    readonly imageUrl?: string | null;
    readonly imagePosition?: FoodImageFocalPosition;
    readonly imageFit?: FoodImageFitMode;
    readonly description?: string | null;
  },
>(item: T, mediaMap?: Readonly<FoodMediaMap>): T {
  const map = mediaMap ?? readRawMediaMap();
  const key = normalizeItemKey(item.id);
  const stored = map[key];
  const backendImg = sanitizePersistentFoodImageUrl(item.imageUrl);
  const resolvedImageUrl = backendImg ?? stored?.imageUrl ?? null;
  const resolvedPosition = item.imagePosition
    ? normalizeFoodImagePosition(item.imagePosition)
    : stored?.imagePosition ?? 'center';
  const resolvedFit = item.imageFit
    ? normalizeFoodImageFit(item.imageFit)
    : stored?.imageFit ?? 'cover';
  const resolvedDesc =
    typeof item.description === 'string' && item.description.trim()
      ? item.description.trim()
      : stored?.description ?? null;

  return {
    ...item,
    imageUrl: resolvedImageUrl,
    imagePosition: resolvedPosition,
    imageFit: resolvedFit,
    description: resolvedDesc,
  };
}

export function hydrateFoodItemsWithMedia<
  T extends {
    readonly id: string;
    readonly imageUrl?: string | null;
    readonly imagePosition?: FoodImageFocalPosition;
    readonly imageFit?: FoodImageFitMode;
    readonly description?: string | null;
  },
>(items: readonly T[]): T[] {
  const mediaMap = readRawMediaMap();
  return items.map((item) => hydrateFoodItemWithMedia(item, mediaMap));
}

export function hydratePosFoodItems(items: readonly PosFoodItem[]): PosFoodItem[] {
  return hydrateFoodItemsWithMedia(items);
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function decodeImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(new Error('Image file appears corrupted or cannot be decoded. Try a fresh JPG, PNG, or WebP photo.'));
      image.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Unable to read image data from the selected file.'));
      }
    };
    reader.onerror = () =>
      reject(new Error('Your browser could not access the selected photo. Please re-select a local JPG, PNG, or WebP file.'));
    reader.readAsDataURL(blob);
  });
}

async function decodeImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(new Error('Image file appears corrupted or cannot be decoded. Try a fresh JPG, PNG, or WebP photo.'));
    image.src = dataUrl;
  });
}

/**
 * Processes an uploaded JPG/PNG/WebP image file into a clean, resized, persistent
 * base64 data URL (never a temporary `blob:` URL), enforcing format, magic-byte,
 * size, and dimension validation. Uses arrayBuffer() first to avoid mobile WebView
 * FileReader handle invalidation errors.
 */
export async function processUploadedFoodImageFile(file: File): Promise<{
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}> {
  const metaCheck = validateFoodImageFile({
    name: file.name,
    type: file.type,
    size: file.size,
  });
  if (!metaCheck.valid) {
    throw new Error(metaCheck.error || 'Invalid food image file.');
  }

  let safeBlob: Blob | null = null;
  let fallbackRawDataUrl: string | null = null;

  // Strategy 1: Snapshot raw bytes immediately via arrayBuffer() (reliable on mobile Chrome/Android/iOS)
  if (typeof file.arrayBuffer === 'function') {
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length === 0) {
        throw new Error('The selected image file is empty. Please choose another photo.');
      }
      const detectedMime = detectFoodImageMimeFromBytes(bytes);
      if (!detectedMime) {
        throw new Error(
          'This file is not a valid JPG, PNG, or WebP image. Please upload a real photo file.',
        );
      }
      safeBlob = new Blob([bytes], { type: detectedMime });
      fallbackRawDataUrl = `data:${detectedMime};base64,${bytesToBase64(bytes)}`;
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes('not a valid JPG') || err.message.includes('file is empty'))
      ) {
        throw err;
      }
      // Fall through to Strategy 2 if browser refused arrayBuffer()
    }
  }

  // Strategy 2: Fallback via FileReader if arrayBuffer() was unavailable
  let decodedSource: HTMLImageElement | ImageBitmap;
  let naturalWidth = 0;
  let naturalHeight = 0;

  if (safeBlob) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(safeBlob);
        decodedSource = bitmap;
        naturalWidth = bitmap.width;
        naturalHeight = bitmap.height;
      } catch {
        const img = await decodeImageFromBlob(safeBlob);
        decodedSource = img;
        naturalWidth = img.naturalWidth;
        naturalHeight = img.naturalHeight;
      }
    } else {
      const img = await decodeImageFromBlob(safeBlob);
      decodedSource = img;
      naturalWidth = img.naturalWidth;
      naturalHeight = img.naturalHeight;
    }
  } else {
    fallbackRawDataUrl = await readBlobAsDataUrl(file);
    const img = await decodeImageFromDataUrl(fallbackRawDataUrl);
    decodedSource = img;
    naturalWidth = img.naturalWidth;
    naturalHeight = img.naturalHeight;
  }

  try {
    const dimCheck = validateFoodImageDimensions(naturalWidth, naturalHeight);
    if (!dimCheck.valid) {
      throw new Error(dimCheck.error || 'Invalid image dimensions.');
    }

    const maxTargetEdge = 640;
    const scale = Math.min(1, maxTargetEdge / Math.max(naturalWidth, naturalHeight));
    const outWidth = Math.max(1, Math.round(naturalWidth * scale));
    const outHeight = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const safeRaw = sanitizePersistentFoodImageUrl(fallbackRawDataUrl);
      if (!safeRaw) {
        throw new Error('Unable to optimize uploaded image. Try a smaller photo.');
      }
      return { dataUrl: safeRaw, width: naturalWidth, height: naturalHeight };
    }

    // Fill soft warm cream background for transparent PNGs so JPEG/WebP looks crisp
    ctx.fillStyle = '#FFF6EE';
    ctx.fillRect(0, 0, outWidth, outHeight);
    ctx.drawImage(decodedSource, 0, 0, outWidth, outHeight);

    let encoded = canvas.toDataURL('image/webp', 0.84);
    if (!encoded.startsWith('data:image/webp') || encoded.length > FOOD_IMAGE_MAX_STORED_DATA_URL_LEN) {
      encoded = canvas.toDataURL('image/jpeg', 0.82);
    }
    if (encoded.length > FOOD_IMAGE_MAX_STORED_DATA_URL_LEN) {
      encoded = canvas.toDataURL('image/jpeg', 0.65);
    }

    const sanitized = sanitizePersistentFoodImageUrl(encoded);
    if (!sanitized) {
      throw new Error('Image is too large after compression. Please choose a smaller image.');
    }

    return {
      dataUrl: sanitized,
      width: outWidth,
      height: outHeight,
    };
  } finally {
    if ('close' in decodedSource && typeof decodedSource.close === 'function') {
      decodedSource.close();
    }
  }
}
