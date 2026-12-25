import { useEffect, useState } from 'react';
import {
  DEFAULT_PRICE_APPLICABILITY,
  sanitizePriceApplicability,
  updatePriceApplicabilityOption,
  type PriceApplicabilityConfig,
  type PriceApplicabilityKey,
} from '../utils/priceApplicabilityModel.ts';

const STORAGE_KEY = 'rd_price_applicability_v1';

type Listener = (config: PriceApplicabilityConfig) => void;

const listeners = new Set<Listener>();
let cachedConfig: PriceApplicabilityConfig | null = null;
let storageBound = false;

function readFromStorage(): PriceApplicabilityConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_PRICE_APPLICABILITY };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRICE_APPLICABILITY };
    return sanitizePriceApplicability(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PRICE_APPLICABILITY };
  }
}

function writeToStorage(config: PriceApplicabilityConfig): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota/privacy restrictions while keeping in-memory state consistent
  }
}

function emit(config: PriceApplicabilityConfig): void {
  for (const listener of listeners) {
    try {
      listener(config);
    } catch {
      // Isolate listener errors
    }
  }
}

function ensureCrossTabSync(): void {
  if (storageBound || typeof window === 'undefined') return;
  storageBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    cachedConfig = readFromStorage();
    emit(cachedConfig);
  });
}

export function getPriceApplicability(): PriceApplicabilityConfig {
  if (!cachedConfig) {
    cachedConfig = readFromStorage();
  }
  return cachedConfig;
}

export function setPriceApplicabilityOption(
  key: PriceApplicabilityKey,
  enabled: boolean,
): PriceApplicabilityConfig {
  const next = updatePriceApplicabilityOption(getPriceApplicability(), key, enabled);
  cachedConfig = next;
  writeToStorage(next);
  emit(next);
  return next;
}

export function resetPriceApplicability(): PriceApplicabilityConfig {
  const next: PriceApplicabilityConfig = {
    ...DEFAULT_PRICE_APPLICABILITY,
    updatedAtIso: new Date().toISOString(),
  };
  cachedConfig = next;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  emit(next);
  return next;
}

export function subscribePriceApplicability(listener: Listener): () => void {
  ensureCrossTabSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePriceApplicability(): PriceApplicabilityConfig {
  const [config, setConfig] = useState<PriceApplicabilityConfig>(() => getPriceApplicability());

  useEffect(() => {
    setConfig(getPriceApplicability());
    return subscribePriceApplicability((next) => setConfig({ ...next }));
  }, []);

  return config;
}
