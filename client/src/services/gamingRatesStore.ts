import { useEffect, useState } from 'react';
import type { PosPricingMatrixResponse, PosSetupCategory } from '@rd-dashboard/shared';
import {
  applyGamingRateUpdate,
  extractGamingRatesFromServerMatrix,
  getDefaultGamingRates,
  registerLiveGamingRatesProvider,
  sanitizePersistedGamingRates,
  type GamingRateRuleRecord,
} from '../utils/gamingRatesModel.ts';
import { isSupabaseConfigured, supabase } from './supabase.ts';
import { getFirebaseIdToken } from './firebase.ts';

const STORAGE_KEY = 'rd_gaming_rates_v1';

type Listener = (rules: readonly GamingRateRuleRecord[]) => void;

const listeners = new Set<Listener>();
let cachedRules: GamingRateRuleRecord[] | null = null;
let storageListenerBound = false;

function readFromStorage(): GamingRateRuleRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return getDefaultGamingRates();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return getDefaultGamingRates();
    const parsed = JSON.parse(raw);
    return sanitizePersistedGamingRates(parsed);
  } catch {
    return getDefaultGamingRates();
  }
}

function writeToStorage(rules: readonly GamingRateRuleRecord[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // Ignore quota/private-mode storage errors while keeping in-memory state live
  }
}

function emit(rules: readonly GamingRateRuleRecord[]): void {
  for (const listener of listeners) {
    try {
      listener(rules);
    } catch {
      // Isolate subscriber errors
    }
  }
}

function ensureCrossTabSync(): void {
  if (storageListenerBound || typeof window === 'undefined') return;
  storageListenerBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    cachedRules = readFromStorage();
    emit(cachedRules);
  });
}

/**
 * Returns the single authoritative live gaming rate list used across
 * Gaming Setup Management, New Session, Advanced Booking, and POS Billing.
 */
export function getLiveGamingRates(): readonly GamingRateRuleRecord[] {
  if (!cachedRules) {
    cachedRules = readFromStorage();
  }
  return cachedRules;
}

registerLiveGamingRatesProvider(getLiveGamingRates);

/**
 * Subscribes to any live gaming rate change (local or cross-tab).
 */
export function subscribeGamingRatesChanged(listener: Listener): () => void {
  ensureCrossTabSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * React hook returning the live gaming rate rules and re-rendering automatically
 * whenever staff edits any setup rate.
 */
export function useLiveGamingRates(): readonly GamingRateRuleRecord[] {
  const [rules, setRules] = useState<readonly GamingRateRuleRecord[]>(() => getLiveGamingRates());

  useEffect(() => {
    setRules(getLiveGamingRates());
    return subscribeGamingRatesChanged((next) => {
      setRules([...next]);
    });
  }, []);

  return rules;
}

export interface SaveGamingRateInput {
  readonly category: PosSetupCategory;
  readonly playerCount: number;
  readonly hourlyRateInr: number;
  readonly extensionRate30mInr: number;
}

export interface SaveGamingRateResult {
  readonly rules: readonly GamingRateRuleRecord[];
  readonly syncedToCloud: boolean;
  readonly cloudNotice: string | null;
}

/**
 * Persists an updated gaming rate rule to the live store and attempts cloud RPC sync
 * via rd_pos_update_pricing_rule when authenticated. Never mutates historical bills.
 */
export async function updateGamingRateRule(
  input: SaveGamingRateInput,
): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const nextRules = applyGamingRateUpdate(getLiveGamingRates(), {
    category: input.category,
    playerCount: input.playerCount,
    hourlyRateInr: input.hourlyRateInr,
    extensionRate30mInr: input.extensionRate30mInr,
    updatedAtIso: nowIso,
  });

  cachedRules = nextRules;
  writeToStorage(nextRules);
  emit(nextRules);

  // Attempt authoritative Supabase RPC persistence when configured and staff is signed in
  let syncedToCloud = false;
  let cloudNotice: string | null = null;
  try {
    if (isSupabaseConfigured() && typeof navigator !== 'undefined' && navigator.onLine) {
      const idToken = await getFirebaseIdToken();
      if (idToken) {
        const { data, error } = await supabase.rpc('rd_pos_update_pricing_rule', {
          p_category: input.category,
          p_player_count: input.playerCount,
          p_hourly_rate_inr: input.hourlyRateInr,
          p_extension_rate_inr: input.extensionRate30mInr,
        });
        if (!error && data) {
          syncedToCloud = true;
          const serverRules = extractGamingRatesFromServerMatrix(data as PosPricingMatrixResponse);
          cachedRules = serverRules;
          writeToStorage(serverRules);
          emit(serverRules);
        } else if (error) {
          cloudNotice = 'Saved locally on this counter. Cloud tariff sync will apply once the rate migration is active.';
        }
      }
    }
  } catch {
    cloudNotice = 'Saved locally on this counter. Cloud tariff sync will apply when reconnected.';
  }

  return {
    rules: cachedRules,
    syncedToCloud,
    cloudNotice,
  };
}

/**
 * Merges server POS matrix rates into the live rate store when no local edits override them,
 * or refreshes from authoritative backend updates.
 */
export function syncGamingRatesFromServerMatrix(
  matrix: PosPricingMatrixResponse | null | undefined,
): readonly GamingRateRuleRecord[] {
  if (!matrix || !Array.isArray(matrix.rules) || matrix.rules.length === 0) {
    return getLiveGamingRates();
  }
  // If user has explicit localStorage rates with updatedAtIso timestamps, preserve local edits;
  // otherwise adopt server matrix values cleanly.
  const current = getLiveGamingRates();
  const hasLocalTimestampedEdits = current.some((r) => Boolean(r.updatedAtIso));
  if (hasLocalTimestampedEdits) {
    return current;
  }
  const serverRules = extractGamingRatesFromServerMatrix(matrix);
  cachedRules = serverRules;
  writeToStorage(serverRules);
  emit(serverRules);
  return serverRules;
}

export function resetGamingRatesToDefaults(): readonly GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();
  cachedRules = defaults;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  emit(defaults);
  return defaults;
}
