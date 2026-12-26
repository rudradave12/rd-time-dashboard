import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'rd_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;

export interface DynamicImportStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LoadWithRetryOptions {
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly nowFn?: () => number;
  readonly storage?: DynamicImportStorage | null;
  readonly reloadFn?: (() => void) | null;
  readonly sleepFn?: (ms: number) => Promise<void>;
}

const DYNAMIC_IMPORT_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  /unable to preload css/i,
];

export function isDynamicImportError(error: unknown): boolean {
  if (!error) return false;
  const name = error instanceof Error ? error.name : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String(error);

  if (/chunkloaderror/i.test(name)) {
    return true;
  }

  return DYNAMIC_IMPORT_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDefaultStorage(): DynamicImportStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function getDefaultReload(): (() => void) | null {
  if (typeof window === 'undefined' || !window.location) return null;
  return () => window.location.reload();
}

export function clearDynamicImportReloadMarker(
  storage: DynamicImportStorage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    if ('removeItem' in storage && typeof (storage as Storage).removeItem === 'function') {
      (storage as Storage).removeItem(CHUNK_RELOAD_STORAGE_KEY);
    } else {
      storage.setItem(CHUNK_RELOAD_STORAGE_KEY, '');
    }
  } catch {
    // Ignore storage access failures cleanly
  }
}

/**
 * Loads a dynamic ES module with bounded retries for transient dev-server/network
 * hiccups and a loop-guarded one-shot page reload when a stale bundle chunk fails
 * to resolve. Always surfaces the final error if reload is unavailable or within cooldown.
 */
export async function loadWithRetry<T>(
  importer: () => Promise<T>,
  options: LoadWithRetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
  const nowFn = options.nowFn ?? (() => Date.now());
  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  const reloadFn = options.reloadFn === undefined ? getDefaultReload() : options.reloadFn;
  const sleepFn = options.sleepFn ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const mod = await importer();
      clearDynamicImportReloadMarker(storage);
      return mod;
    } catch (error) {
      lastError = error;
      if (!isDynamicImportError(error) || attempt >= maxRetries) {
        break;
      }
      await sleepFn(retryDelayMs * (attempt + 1));
    }
  }

  if (isDynamicImportError(lastError) && reloadFn) {
    const now = nowFn();
    let lastReloadAt = 0;
    try {
      const raw = storage?.getItem(CHUNK_RELOAD_STORAGE_KEY) || '';
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        lastReloadAt = parsed;
      }
    } catch {
      lastReloadAt = 0;
    }

    if (now - lastReloadAt >= CHUNK_RELOAD_COOLDOWN_MS) {
      try {
        storage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
      } catch {
        // Ignore storage write failures cleanly
      }
      try {
        reloadFn();
      } catch {
        // Fall through and let RouteErrorBoundary present manual Retry/Reload
      }
    }
  }

  throw lastError;
}

export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() => loadWithRetry(importer));
}
