import { getFirebaseIdToken } from './firebase.ts';
import { isSupabaseConfigured, supabase } from './supabase.ts';

export const WALLET_AVATAR_BUCKET = 'rd-member-avatars';
export const WALLET_AVATAR_STORAGE_PREFIX = `storage:${WALLET_AVATAR_BUCKET}/`;
export const MAX_WALLET_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB strict bucket limit

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const RAW_OBJECT_PATH_PATTERN =
  /^(members|drafts)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/;

const signedUrlCache = new Map<string, { readonly url: string; readonly expiresAtMs: number }>();

export function isWalletAvatarObjectPath(value?: string | null): boolean {
  const trimmed = String(value || '').trim();
  return !trimmed.includes('..') && RAW_OBJECT_PATH_PATTERN.test(trimmed);
}

export function isWalletAvatarStorageRef(value?: string | null): boolean {
  const trimmed = String(value || '').trim();
  if (!trimmed) return false;
  if (isWalletAvatarObjectPath(trimmed)) return true;
  if (!trimmed.startsWith(WALLET_AVATAR_STORAGE_PREFIX)) return false;
  const objectPath = trimmed.slice(WALLET_AVATAR_STORAGE_PREFIX.length);
  return isWalletAvatarObjectPath(objectPath);
}

export function extractWalletAvatarObjectPath(storageRef: string): string | null {
  const trimmed = String(storageRef || '').trim();
  if (!trimmed || trimmed.includes('..')) return null;
  if (isWalletAvatarObjectPath(trimmed)) return trimmed;
  if (trimmed.startsWith(WALLET_AVATAR_STORAGE_PREFIX)) {
    const objectPath = trimmed.slice(WALLET_AVATAR_STORAGE_PREFIX.length);
    return isWalletAvatarObjectPath(objectPath) ? objectPath : null;
  }
  return null;
}

export interface WalletAvatarFileValidation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly extension: 'jpg' | 'jpeg' | 'png' | 'webp' | null;
}

export function validateWalletAvatarFile(file: File | null | undefined): WalletAvatarFileValidation {
  if (!file) {
    return { valid: false, error: 'Please select an image file.', extension: null };
  }
  const mime = String(file.type || '').trim().toLowerCase();
  const extMatch = String(file.name || '').trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch?.[1] ?? '';

  if (!ALLOWED_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: 'Only JPEG, PNG, and WebP images are supported.',
      extension: null,
    };
  }
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: 'File extension must be .jpg, .jpeg, .png, or .webp.',
      extension: null,
    };
  }
  if (file.size <= 0) {
    return { valid: false, error: 'Selected image file is empty.', extension: null };
  }
  if (file.size > MAX_WALLET_AVATAR_BYTES) {
    return {
      valid: false,
      error: 'Avatar image must be 5 MB or smaller.',
      extension: null,
    };
  }
  return {
    valid: true,
    error: null,
    extension: ext as 'jpg' | 'jpeg' | 'png' | 'webp',
  };
}

/**
 * Center-crops and scales an image/canvas to a crisp 512x512 square WebP/JPEG
 * blob before saving to Supabase Storage so avatars load fast everywhere.
 */
export async function resizeImageToSquareBlob(
  source: HTMLImageElement | HTMLCanvasElement | Blob,
  size = 512,
  preferredMime: 'image/webp' | 'image/jpeg' = 'image/webp',
): Promise<Blob> {
  let loadedImg: HTMLImageElement | null = null;
  let objectUrl: string | null = null;

  try {
    if (source instanceof Blob) {
      objectUrl = URL.createObjectURL(source);
      loadedImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode selected image file.'));
        img.src = objectUrl!;
      });
    } else if (source instanceof HTMLImageElement) {
      loadedImg = source;
    }

    const drawSource = loadedImg ?? (source as HTMLCanvasElement);
    const srcW =
      drawSource instanceof HTMLImageElement ? drawSource.naturalWidth : drawSource.width;
    const srcH =
      drawSource instanceof HTMLImageElement ? drawSource.naturalHeight : drawSource.height;
    if (!srcW || !srcH) {
      throw new Error('Selected image dimensions are invalid.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image processing is unavailable in this browser.');
    }

    const side = Math.min(srcW, srcH);
    const sx = Math.max(0, Math.floor((srcW - side) / 2));
    const sy = Math.max(0, Math.floor((srcH - side) / 2));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawSource, sx, sy, side, side, 0, 0, size, size);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, preferredMime, 0.88),
    );
    if (blob) return blob;

    const fallbackBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.88),
    );
    if (!fallbackBlob) {
      throw new Error('Could not encode processed avatar image.');
    }
    return fallbackBlob;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

function sanitizePathSegment(value: string, fallback: string): string {
  const cleaned = String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned || fallback;
}

export interface UploadWalletAvatarResult {
  readonly storageRef: string;
  readonly objectPath: string;
  readonly previewObjectUrl: string;
}

export async function uploadWalletAvatarToStorage(params: {
  readonly blob: Blob;
  readonly memberId?: string | null;
  readonly staffUid?: string | null;
  readonly isPreviewMode?: boolean;
}): Promise<UploadWalletAvatarResult> {
  const mime = String(params.blob.type || 'image/webp').toLowerCase();
  const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp';
  const scopeFolder = params.memberId
    ? `members/${sanitizePathSegment(params.memberId, 'member')}`
    : `drafts/${sanitizePathSegment(params.staffUid || 'staff', 'staff')}`;
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  const objectPath = `${scopeFolder}/avatar_${Date.now()}_${randomSuffix}.${ext}`;
  const storageRef = `${WALLET_AVATAR_STORAGE_PREFIX}${objectPath}`;
  const previewObjectUrl = URL.createObjectURL(params.blob);

  if (params.isPreviewMode) {
    signedUrlCache.set(storageRef, {
      url: previewObjectUrl,
      expiresAtMs: Date.now() + 60 * 60_000,
    });
    return { storageRef, objectPath, previewObjectUrl };
  }

  if (!isSupabaseConfigured()) {
    URL.revokeObjectURL(previewObjectUrl);
    throw new Error('Supabase Storage is not configured in this environment.');
  }

  const token = await getFirebaseIdToken();
  if (!token) {
    URL.revokeObjectURL(previewObjectUrl);
    throw new Error('Staff sign-in is required before uploading a member avatar.');
  }

  const { error } = await supabase.storage
    .from(WALLET_AVATAR_BUCKET)
    .upload(objectPath, params.blob, {
      contentType: mime,
      cacheControl: '3600',
      upsert: true,
    });

  if (error) {
    URL.revokeObjectURL(previewObjectUrl);
    throw new Error(error.message || 'Unable to upload avatar to Supabase Storage.');
  }

  signedUrlCache.set(storageRef, {
    url: previewObjectUrl,
    expiresAtMs: Date.now() + 45 * 60_000,
  });

  return {
    storageRef,
    objectPath,
    previewObjectUrl,
  };
}

export async function resolveWalletAvatarDisplayUrl(
  rawUrl?: string | null,
): Promise<string | null> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;

  const objectPath = extractWalletAvatarObjectPath(trimmed);
  if (!objectPath) {
    if (/^(blob:|data:|javascript:|vbscript:)/i.test(trimmed)) {
      return null;
    }
    return trimmed;
  }

  const cacheKey = `${WALLET_AVATAR_STORAGE_PREFIX}${objectPath}`;
  const cached = signedUrlCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 30_000) {
    return cached.url;
  }

  if (!isSupabaseConfigured()) {
    return null;
  }

  const { data, error } = await supabase.storage
    .from(WALLET_AVATAR_BUCKET)
    .createSignedUrl(objectPath, 3600);

  if (error || !data?.signedUrl) {
    return null;
  }

  signedUrlCache.set(cacheKey, {
    url: data.signedUrl,
    expiresAtMs: Date.now() + 50 * 60_000,
  });
  return data.signedUrl;
}
