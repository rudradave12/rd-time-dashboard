import { useEffect, useState } from 'react';
import type {
  PosPricingDurationOption,
  PosPricingMatrixResponse,
  PosSetupCategory,
} from '@rd-dashboard/shared';
import {
  addGamingPlayerTier,
  applyGamingRateUpdate,
  deriveLegacyRateFieldsFromDurations,
  editGamingPlayerTier,
  extractGamingRatesFromServerMatrix,
  getDefaultGamingRates,
  isTwoHourDurationAllowedForCategory,
  normalizeDurationOptionsList,
  registerLiveGamingRatesProvider,
  removeGamingDurationOption,
  removeGamingPlayerTier,
  sanitizePersistedGamingRates,
  toggleGamingDurationOptionActive,
  upsertGamingDurationOption,
  type GamingRateRuleRecord,
  type PersistedGamingRatesEnvelope,
} from '../utils/gamingRatesModel.ts';
import { isSupabaseConfigured, supabase } from './supabase.ts';
import { getFirebaseIdToken } from './firebase.ts';

const STORAGE_KEY_V2 = 'rd_gaming_rates_v2';
const LEGACY_STORAGE_KEY_V1 = 'rd_gaming_rates_v1';
const PENDING_SYNC_KEY = 'rd_gaming_rates_pending_v1';

type Listener = (rules: readonly GamingRateRuleRecord[]) => void;

const listeners = new Set<Listener>();
let cachedRules: GamingRateRuleRecord[] | null = null;
let storageListenerBound = false;

function readFromStorage(): GamingRateRuleRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return getDefaultGamingRates();
  }
  try {
    const rawV2 = window.localStorage.getItem(STORAGE_KEY_V2);
    if (rawV2) {
      const parsedV2 = JSON.parse(rawV2);
      return sanitizePersistedGamingRates(parsedV2);
    }

    const rawV1 = window.localStorage.getItem(LEGACY_STORAGE_KEY_V1);
    if (rawV1) {
      const parsedV1 = JSON.parse(rawV1);
      const migrated = sanitizePersistedGamingRates(parsedV1);
      writeToStorage(migrated);
      return migrated;
    }

    return getDefaultGamingRates();
  } catch {
    return getDefaultGamingRates();
  }
}

function writeToStorage(rules: readonly GamingRateRuleRecord[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const envelope: PersistedGamingRatesEnvelope = {
      version: 2,
      rules,
    };
    window.localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(envelope));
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
    if (event.key !== STORAGE_KEY_V2 && event.key !== LEGACY_STORAGE_KEY_V1) return;
    cachedRules = readFromStorage();
    emit(cachedRules);
  });
}

function commitLocalRules(nextRules: readonly GamingRateRuleRecord[]): GamingRateRuleRecord[] {
  const mutable = [...nextRules];
  cachedRules = mutable;
  writeToStorage(mutable);
  emit(mutable);
  return mutable;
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
 * whenever staff edits any setup rate, player tier, or duration option.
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
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly hourlyRateInr?: number;
  readonly extensionRate30mInr?: number;
  readonly twoHourRateInr?: number;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly isActive?: boolean;
}

export interface SaveGamingRateResult {
  readonly rules: readonly GamingRateRuleRecord[];
  readonly syncedToCloud: boolean;
  readonly cloudNotice: string | null;
}

function markPendingCloudSync(pending: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (pending) {
      window.localStorage.setItem(PENDING_SYNC_KEY, '1');
    } else {
      window.localStorage.removeItem(PENDING_SYNC_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function hasPendingCloudSync(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(PENDING_SYNC_KEY) === '1';
  } catch {
    return false;
  }
}

function isMissingRpcOrTransientError(error: unknown): boolean {
  const msg = String(
    typeof error === 'object' && error !== null && 'message' in error
      ? (error as { message?: unknown }).message
      : error || '',
  ).toLowerCase();
  const code = String(
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : '',
  ).toUpperCase();
  return (
    code === 'PGRST202'
    || /function .* does not exist|could not find the function|network|failed to fetch|fetch failed|load failed|timeout|abort/i.test(msg)
  );
}

async function syncUpdatedRuleToCloud(params: {
  category: PosSetupCategory;
  setupId?: string | null;
  playerCount: number;
  hourlyRateInr: number;
  extensionRate30mInr: number;
  twoHourRateInr?: number;
  durationOptions: readonly PosPricingDurationOption[];
  isActive?: boolean;
}): Promise<{ syncedToCloud: boolean; cloudNotice: string | null }> {
  let syncedToCloud = false;
  let cloudNotice: string | null = null;
  if (!isSupabaseConfigured() || typeof navigator === 'undefined' || !navigator.onLine) {
    markPendingCloudSync(true);
    return {
      syncedToCloud: false,
      cloudNotice: 'Saved locally on this counter. Cloud tariff sync will apply when reconnected.',
    };
  }

  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    markPendingCloudSync(true);
    return { syncedToCloud: false, cloudNotice: null };
  }

  const allow2h = isTwoHourDurationAllowedForCategory(params.category);
  try {
    let rpcRes = await supabase.rpc('rd_pos_update_pricing_rule', {
      p_category: params.category,
      p_player_count: params.playerCount,
      p_hourly_rate_inr: params.hourlyRateInr,
      p_extension_rate_inr: params.extensionRate30mInr,
      p_two_hour_rate_inr: allow2h ? (params.twoHourRateInr ?? null) : null,
      p_setup_id: params.setupId ?? null,
      p_is_active: typeof params.isActive === 'boolean' ? params.isActive : null,
      p_duration_options: params.durationOptions,
    });
    if (rpcRes.error && /function .* does not exist|parameter/i.test(rpcRes.error.message || '')) {
      rpcRes = await supabase.rpc('rd_pos_update_pricing_rule', {
        p_category: params.category,
        p_player_count: params.playerCount,
        p_hourly_rate_inr: params.hourlyRateInr,
        p_extension_rate_inr: params.extensionRate30mInr,
        p_two_hour_rate_inr: allow2h ? (params.twoHourRateInr ?? null) : null,
        p_setup_id: params.setupId ?? null,
        p_is_active: typeof params.isActive === 'boolean' ? params.isActive : null,
      });
    }
    if (!rpcRes.error && rpcRes.data) {
      syncedToCloud = true;
      markPendingCloudSync(false);
      const serverRules = extractGamingRatesFromServerMatrix(
        rpcRes.data as PosPricingMatrixResponse,
      );
      commitLocalRules(serverRules);
    } else if (rpcRes.error) {
      if (!isMissingRpcOrTransientError(rpcRes.error)) {
        throw new Error(rpcRes.error.message || 'Server rejected gaming rate update.');
      }
      markPendingCloudSync(true);
      cloudNotice =
        'Saved locally on this counter. Cloud tariff sync will apply once the rate migration is active.';
    }
  } catch (error) {
    if (!isMissingRpcOrTransientError(error)) {
      throw error;
    }
    markPendingCloudSync(true);
    cloudNotice = 'Saved locally on this counter. Cloud tariff sync will apply when reconnected.';
  }
  return { syncedToCloud, cloudNotice };
}

/**
 * Persists an updated gaming rate rule (including dynamic durationOptions and ₹0 rates)
 * to the live store and attempts cloud RPC sync when authenticated.
 */
export async function updateGamingRateRule(
  input: SaveGamingRateInput,
): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const normalizedDurations = Array.isArray(input.durationOptions)
    ? normalizeDurationOptionsList(input.category, input.durationOptions)
    : undefined;
  const allow2h = isTwoHourDurationAllowedForCategory(input.category);

  const prevRules = getLiveGamingRates();
  const nextRules = applyGamingRateUpdate(prevRules, {
    category: input.category,
    setupId: input.setupId,
    playerCount: input.playerCount,
    hourlyRateInr: input.hourlyRateInr,
    extensionRate30mInr: input.extensionRate30mInr,
    twoHourRateInr: allow2h ? input.twoHourRateInr : undefined,
    durationOptions: normalizedDurations,
    isActive: input.isActive,
    updatedAtIso: nowIso,
  });

  commitLocalRules(nextRules);

  const savedRule =
    nextRules.find(
      (r) =>
        r.category === input.category &&
        r.playerCount === input.playerCount &&
        ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
    ) ?? nextRules[0];

  const derived = deriveLegacyRateFieldsFromDurations(
    input.category,
    savedRule?.durationOptions ?? normalizedDurations ?? [],
    {
      hourlyRateInr: savedRule?.hourlyRateInr ?? input.hourlyRateInr ?? 0,
      extensionRate30mInr: savedRule?.extensionRate30mInr ?? input.extensionRate30mInr ?? 0,
      twoHourRateInr: allow2h ? (savedRule?.twoHourRateInr ?? input.twoHourRateInr) : undefined,
    },
  );

  let cloud: { syncedToCloud: boolean; cloudNotice: string | null };
  try {
    cloud = await syncUpdatedRuleToCloud({
      category: input.category,
      setupId: input.setupId,
      playerCount: input.playerCount,
      hourlyRateInr: derived.hourlyRateInr,
      extensionRate30mInr: derived.extensionRate30mInr,
      twoHourRateInr: derived.twoHourRateInr,
      durationOptions: savedRule?.durationOptions ?? normalizedDurations ?? [],
      isActive: input.isActive,
    });
  } catch (error) {
    commitLocalRules(prevRules);
    throw error;
  }

  return {
    rules: getLiveGamingRates(),
    syncedToCloud: cloud.syncedToCloud,
    cloudNotice: cloud.cloudNotice,
  };
}

export async function addGamingPlayerTierRule(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly hourlyRateInr?: number;
  readonly extensionRate30mInr?: number;
  readonly twoHourRateInr?: number;
  readonly isActive?: boolean;
}): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const prevRules = getLiveGamingRates();
  const nextRules = addGamingPlayerTier(prevRules, {
    ...input,
    updatedAtIso: nowIso,
  });
  commitLocalRules(nextRules);

  const added = nextRules.find(
    (r) =>
      r.category === input.category &&
      r.playerCount === input.playerCount &&
      ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
  );

  let syncedToCloud = false;
  let cloudNotice: string | null = null;
  try {
    if (added && isSupabaseConfigured() && typeof navigator !== 'undefined' && navigator.onLine) {
      const idToken = await getFirebaseIdToken();
      if (idToken) {
        const rpcRes = await supabase.rpc('rd_pos_upsert_pricing_tier', {
          p_category: input.category,
          p_setup_id: input.setupId ?? null,
          p_previous_player_count: null,
          p_player_count: input.playerCount,
          p_duration_options: added.durationOptions ?? [],
          p_is_active: added.isActive !== false,
        });
        if (!rpcRes.error && rpcRes.data) {
          syncedToCloud = true;
          markPendingCloudSync(false);
          commitLocalRules(extractGamingRatesFromServerMatrix(rpcRes.data as PosPricingMatrixResponse));
        } else if (rpcRes.error) {
          if (!isMissingRpcOrTransientError(rpcRes.error)) {
            throw new Error(rpcRes.error.message || 'Server rejected adding pricing tier.');
          }
          markPendingCloudSync(true);
          cloudNotice =
            'Player tier added locally. Cloud tariff sync will apply once the rate migration is active.';
        }
      }
    }
  } catch (error) {
    if (!isMissingRpcOrTransientError(error)) {
      commitLocalRules(prevRules);
      throw error;
    }
    markPendingCloudSync(true);
    cloudNotice = 'Player tier added locally. Cloud sync will retry when reconnected.';
  }

  return { rules: getLiveGamingRates(), syncedToCloud, cloudNotice };
}

export async function editGamingPlayerTierRule(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly previousPlayerCount: number;
  readonly nextPlayerCount: number;
  readonly durationOptions: readonly PosPricingDurationOption[];
  readonly isActive?: boolean;
}): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const prevRules = getLiveGamingRates();
  const nextRules = editGamingPlayerTier(prevRules, {
    ...input,
    updatedAtIso: nowIso,
  });
  commitLocalRules(nextRules);

  const updated = nextRules.find(
    (r) =>
      r.category === input.category &&
      r.playerCount === input.nextPlayerCount &&
      ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
  );

  let syncedToCloud = false;
  let cloudNotice: string | null = null;
  try {
    if (updated && isSupabaseConfigured() && typeof navigator !== 'undefined' && navigator.onLine) {
      const idToken = await getFirebaseIdToken();
      if (idToken) {
        const rpcRes = await supabase.rpc('rd_pos_upsert_pricing_tier', {
          p_category: input.category,
          p_setup_id: input.setupId ?? null,
          p_previous_player_count: input.previousPlayerCount,
          p_player_count: input.nextPlayerCount,
          p_duration_options: updated.durationOptions ?? [],
          p_is_active: updated.isActive !== false,
        });
        if (!rpcRes.error && rpcRes.data) {
          syncedToCloud = true;
          markPendingCloudSync(false);
          commitLocalRules(extractGamingRatesFromServerMatrix(rpcRes.data as PosPricingMatrixResponse));
        } else if (rpcRes.error) {
          if (!isMissingRpcOrTransientError(rpcRes.error)) {
            throw new Error(rpcRes.error.message || 'Server rejected pricing tier update.');
          }
          const fallback = await syncUpdatedRuleToCloud({
            category: input.category,
            setupId: input.setupId,
            playerCount: input.nextPlayerCount,
            hourlyRateInr: updated.hourlyRateInr,
            extensionRate30mInr: updated.extensionRate30mInr,
            twoHourRateInr: updated.twoHourRateInr,
            durationOptions: updated.durationOptions ?? [],
            isActive: updated.isActive,
          });
          syncedToCloud = fallback.syncedToCloud;
          cloudNotice = fallback.cloudNotice;
        }
      }
    }
  } catch (error) {
    if (!isMissingRpcOrTransientError(error)) {
      commitLocalRules(prevRules);
      throw error;
    }
    markPendingCloudSync(true);
    cloudNotice = 'Updated locally on this counter. Cloud sync will apply when reconnected.';
  }

  return { rules: getLiveGamingRates(), syncedToCloud, cloudNotice };
}

export async function removeGamingPlayerTierRule(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
}): Promise<SaveGamingRateResult> {
  const prevRules = getLiveGamingRates();
  const nextRules = removeGamingPlayerTier(prevRules, input);
  commitLocalRules(nextRules);

  let syncedToCloud = false;
  let cloudNotice: string | null = null;
  try {
    if (isSupabaseConfigured() && typeof navigator !== 'undefined' && navigator.onLine) {
      const idToken = await getFirebaseIdToken();
      if (idToken) {
        const rpcRes = await supabase.rpc('rd_pos_delete_pricing_tier', {
          p_category: input.category,
          p_setup_id: input.setupId ?? null,
          p_player_count: input.playerCount,
        });
        if (!rpcRes.error && rpcRes.data) {
          syncedToCloud = true;
          markPendingCloudSync(false);
          commitLocalRules(extractGamingRatesFromServerMatrix(rpcRes.data as PosPricingMatrixResponse));
        } else if (rpcRes.error) {
          if (!isMissingRpcOrTransientError(rpcRes.error)) {
            throw new Error(rpcRes.error.message || 'Server rejected pricing tier removal.');
          }
          markPendingCloudSync(true);
          cloudNotice =
            'Player tier removed locally. Cloud sync will apply once the rate migration is active.';
        }
      }
    }
  } catch (error) {
    if (!isMissingRpcOrTransientError(error)) {
      commitLocalRules(prevRules);
      throw error;
    }
    markPendingCloudSync(true);
    cloudNotice = 'Player tier removed locally. Cloud sync will apply when reconnected.';
  }

  return { rules: getLiveGamingRates(), syncedToCloud, cloudNotice };
}

export async function saveGamingDurationOptionRule(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly option: PosPricingDurationOption;
}): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const prevRules = getLiveGamingRates();
  const nextRules = upsertGamingDurationOption(prevRules, {
    ...input,
    updatedAtIso: nowIso,
  });
  commitLocalRules(nextRules);

  const updated = nextRules.find(
    (r) =>
      r.category === input.category &&
      r.playerCount === input.playerCount &&
      ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
  );
  let cloud: { syncedToCloud: boolean; cloudNotice: string | null };
  try {
    cloud = updated
      ? await syncUpdatedRuleToCloud({
          category: input.category,
          setupId: input.setupId,
          playerCount: input.playerCount,
          hourlyRateInr: updated.hourlyRateInr,
          extensionRate30mInr: updated.extensionRate30mInr,
          twoHourRateInr: updated.twoHourRateInr,
          durationOptions: updated.durationOptions ?? [],
          isActive: updated.isActive,
        })
      : { syncedToCloud: false, cloudNotice: null };
  } catch (error) {
    commitLocalRules(prevRules);
    throw error;
  }

  return { rules: getLiveGamingRates(), ...cloud };
}

export async function removeGamingDurationOptionRule(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly durationId: string;
}): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const prevRules = getLiveGamingRates();
  const nextRules = removeGamingDurationOption(prevRules, {
    ...input,
    updatedAtIso: nowIso,
  });
  commitLocalRules(nextRules);

  const updated = nextRules.find(
    (r) =>
      r.category === input.category &&
      r.playerCount === input.playerCount &&
      ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
  );
  let cloud: { syncedToCloud: boolean; cloudNotice: string | null };
  try {
    cloud = updated
      ? await syncUpdatedRuleToCloud({
          category: input.category,
          setupId: input.setupId,
          playerCount: input.playerCount,
          hourlyRateInr: updated.hourlyRateInr,
          extensionRate30mInr: updated.extensionRate30mInr,
          twoHourRateInr: updated.twoHourRateInr,
          durationOptions: updated.durationOptions ?? [],
          isActive: updated.isActive,
        })
      : { syncedToCloud: false, cloudNotice: null };
  } catch (error) {
    commitLocalRules(prevRules);
    throw error;
  }

  return { rules: getLiveGamingRates(), ...cloud };
}

export async function toggleGamingDurationOptionRuleActive(input: {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly durationId: string;
}): Promise<SaveGamingRateResult> {
  const nowIso = new Date().toISOString();
  const prevRules = getLiveGamingRates();
  const nextRules = toggleGamingDurationOptionActive(prevRules, {
    ...input,
    updatedAtIso: nowIso,
  });
  commitLocalRules(nextRules);

  const updated = nextRules.find(
    (r) =>
      r.category === input.category &&
      r.playerCount === input.playerCount &&
      ((r.setupId ?? null) === (input.setupId ?? null) || !input.setupId),
  );
  let cloud: { syncedToCloud: boolean; cloudNotice: string | null };
  try {
    cloud = updated
      ? await syncUpdatedRuleToCloud({
          category: input.category,
          setupId: input.setupId,
          playerCount: input.playerCount,
          hourlyRateInr: updated.hourlyRateInr,
          extensionRate30mInr: updated.extensionRate30mInr,
          twoHourRateInr: updated.twoHourRateInr,
          durationOptions: updated.durationOptions ?? [],
          isActive: updated.isActive,
        })
      : { syncedToCloud: false, cloudNotice: null };
  } catch (error) {
    commitLocalRules(prevRules);
    throw error;
  }

  return { rules: getLiveGamingRates(), ...cloud };
}

/**
 * Merges server POS matrix rates into the live rate store when no local edits override them.
 */
export function syncGamingRatesFromServerMatrix(
  matrix: PosPricingMatrixResponse | null | undefined,
): readonly GamingRateRuleRecord[] {
  if (!matrix || !Array.isArray(matrix.rules) || matrix.rules.length === 0) {
    return getLiveGamingRates();
  }
  const current = getLiveGamingRates();
  if (hasPendingCloudSync()) {
    return current;
  }
  const serverRules = extractGamingRatesFromServerMatrix(matrix);
  commitLocalRules(serverRules);
  return serverRules;
}

export function resetGamingRatesToDefaults(): readonly GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();
  cachedRules = defaults;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(STORAGE_KEY_V2);
      window.localStorage.removeItem(LEGACY_STORAGE_KEY_V1);
      window.localStorage.removeItem(PENDING_SYNC_KEY);
    } catch {
      // ignore
    }
  }
  emit(defaults);
  return defaults;
}
