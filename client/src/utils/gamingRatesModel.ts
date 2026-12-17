import {
  POS_PRICING_RULES,
  type PosPricingMatrixEntry,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetupCategory,
} from '@rd-dashboard/shared';

export interface GamingRateCategoryMeta {
  readonly category: PosSetupCategory;
  readonly title: string;
  readonly shortLabel: string;
  readonly subtitle: string;
  readonly platform: 'PS5' | 'PS4' | 'PC';
  readonly maxPlayers: number;
  readonly playerTiers: readonly number[];
  readonly stationIds: readonly string[];
  readonly stationLabels: readonly string[];
  readonly posSetupIds: readonly string[];
}

export const GAMING_RATE_CATEGORIES: readonly GamingRateCategoryMeta[] = [
  {
    category: '65_ps5',
    title: '65" PS5 Lounge Suites',
    shortLabel: '65" PS5',
    subtitle: 'VIP 65-inch cinema setups · Up to 4 players per console',
    platform: 'PS5',
    maxPlayers: 4,
    playerTiers: [1, 2, 3, 4],
    stationIds: ['65-ps5-a', '65-ps5-b'],
    stationLabels: ['65 A PS5', '65 B PS5'],
    posSetupIds: ['65-A', '65-B'],
  },
  {
    category: '50_ps5',
    title: '50" PS5 Stations',
    shortLabel: '50" PS5',
    subtitle: 'Next-gen 50-inch PS5 stations · Up to 2 players per console',
    platform: 'PS5',
    maxPlayers: 2,
    playerTiers: [1, 2],
    stationIds: ['50-ps5-a', '50-ps5-b'],
    stationLabels: ['50 A PS5', '50 B PS5'],
    posSetupIds: ['50-A', '50-B'],
  },
  {
    category: '50_ps4',
    title: '50" PS4 Station',
    shortLabel: '50" PS4',
    subtitle: 'Dedicated 50-inch PS4 lounge station · Up to 2 players',
    platform: 'PS4',
    maxPlayers: 2,
    playerTiers: [1, 2],
    stationIds: ['32-ps4-d'],
    stationLabels: ['50 C PS4'],
    posSetupIds: ['50-C'],
  },
  {
    category: '32_ps4',
    title: '32" PS4 Stations',
    shortLabel: '32" PS4',
    subtitle: 'Single-player 32-inch PS4 booths · 1 player per console',
    platform: 'PS4',
    maxPlayers: 1,
    playerTiers: [1],
    stationIds: ['32-ps4-a', '32-ps4-b', '32-ps4-c'],
    stationLabels: ['32 A PS4', '32 B PS4', '32 C PS4'],
    posSetupIds: ['32-A', '32-B', '32-C'],
  },
  {
    category: 'pro_pc',
    title: 'Pro PC Rigs',
    shortLabel: 'Pro PC',
    subtitle: 'High-refresh competitive esports rigs · 1 player each',
    platform: 'PC',
    maxPlayers: 1,
    playerTiers: [1],
    stationIds: ['pc-01', 'pc-02'],
    stationLabels: ['PRO PC 01', 'PRO PC 02'],
    posSetupIds: ['Pro-01', 'Pro-02'],
  },
  {
    category: 'regular_pc',
    title: 'Regular PC Rigs',
    shortLabel: 'Regular PC',
    subtitle: 'Standard gaming PC arena rigs · 1 player each',
    platform: 'PC',
    maxPlayers: 1,
    playerTiers: [1],
    stationIds: ['pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08'],
    stationLabels: ['PC 03', 'PC 04', 'PC 05', 'PC 06', 'PC 07', 'PC 08'],
    posSetupIds: ['PC-01', 'PC-02', 'PC-03', 'PC-04', 'PC-05', 'PC-06'],
  },
];

export const GAMING_RATE_MIN_INR = 10;
export const GAMING_RATE_MAX_INR = 25000;

export interface GamingRateRuleRecord extends PosPricingRule {
  readonly updatedAtIso?: string;
}

export interface GamingRateUpdatePatch {
  readonly category: PosSetupCategory;
  readonly playerCount: number;
  readonly hourlyRateInr: number;
  readonly extensionRate30mInr: number;
  readonly updatedAtIso?: string;
}

export interface GamingRateValidationInput {
  readonly hourlyRateStr: string;
  readonly extensionRate30mStr: string;
  readonly previousHourlyRateInr?: number;
  readonly previousExtensionRate30mInr?: number;
}

export interface GamingRateValidationResult {
  readonly valid: boolean;
  readonly hourlyRateInr: number | null;
  readonly extensionRate30mInr: number | null;
  readonly hourlyError: string | null;
  readonly extensionError: string | null;
  readonly summaryError: string | null;
  readonly requiresLargeChangeConfirm: boolean;
  readonly changeSummary: string | null;
}

export function getDefaultGamingRates(): GamingRateRuleRecord[] {
  return POS_PRICING_RULES.map((rule) => ({ ...rule }));
}

let liveRatesProvider: (() => readonly GamingRateRuleRecord[]) | null = null;

/**
 * Registers the browser store getter so pure calculation helpers (e.g. bookingsModel)
 * automatically pick up live edited rates without depending on browser/Supabase modules.
 */
export function registerLiveGamingRatesProvider(
  provider: () => readonly GamingRateRuleRecord[],
): void {
  liveRatesProvider = provider;
}

export function readCurrentLiveGamingRates(): readonly GamingRateRuleRecord[] {
  if (liveRatesProvider) {
    return liveRatesProvider();
  }
  return getDefaultGamingRates();
}

/**
 * Authoritatively maps any Time Management station ID, POS setup ID, or setupTypeId
 * to one of the 6 RD Game Zone pricing categories.
 */
export function resolveRateCategoryFromStation(
  stationId: string,
  setupTypeId?: string | null,
): PosSetupCategory {
  const rawId = String(stationId || '').trim();
  const id = rawId.toLowerCase();
  const typeId = String(setupTypeId || '').trim().toLowerCase();

  // Explicit setupTypeId takes priority when supplied
  if (typeId === 'tv50_ps4' || typeId === '50_ps4') return '50_ps4';
  if (typeId === 'tv65_ps5' || typeId === '65_ps5') return '65_ps5';
  if (typeId === 'tv50_ps5' || typeId === '50_ps5') return '50_ps5';
  if (typeId === 'tv32_ps4' || typeId === '32_ps4') return '32_ps4';
  if (typeId === 'pc_pro' || typeId === 'pro_pc') return 'pro_pc';
  if (typeId === 'pc_reg' || typeId === 'regular_pc') return 'regular_pc';

  // Exact 50" PS4 mapping (never confused with 32" PS4 or 50" PS5)
  if (id === '32-ps4-d' || id === '50-c' || id === '50_ps4') {
    return '50_ps4';
  }
  if (
    id === '65-ps5-a' ||
    id === '65-ps5-b' ||
    id === '65-a' ||
    id === '65-b' ||
    id === '65_ps5'
  ) {
    return '65_ps5';
  }
  if (
    id === '50-ps5-a' ||
    id === '50-ps5-b' ||
    id === '50-a' ||
    id === '50-b' ||
    id === '50_ps5'
  ) {
    return '50_ps5';
  }
  // POS Regular PC setup IDs use uppercase 'PC-01'..'PC-06' while POS Pro PC uses 'Pro-01'/'Pro-02'
  if (/^PC-0[1-6]$/.test(rawId)) {
    return 'regular_pc';
  }
  if (
    id === 'pc-01' ||
    id === 'pc-02' ||
    id === 'pro-01' ||
    id === 'pro-02' ||
    id === 'pro_pc'
  ) {
    return 'pro_pc';
  }
  if (id.startsWith('pc-') || id === 'regular_pc') {
    return 'regular_pc';
  }
  if (
    id === '32-ps4-a' ||
    id === '32-ps4-b' ||
    id === '32-ps4-c' ||
    id === '32-a' ||
    id === '32-b' ||
    id === '32-c' ||
    id === '32_ps4' ||
    typeId === 'tv32_ps4' ||
    typeId === '32_ps4'
  ) {
    return '32_ps4';
  }

  // Fallback heuristics
  if (id.includes('65')) return '65_ps5';
  if (id.includes('50') && id.includes('ps4')) return '50_ps4';
  if (id.includes('50') || id.includes('ps5')) return '50_ps5';
  if (id.includes('pro')) return 'pro_pc';
  if (id.includes('pc')) return 'regular_pc';
  return '32_ps4';
}

function parseWholeInrField(raw: string, label: string): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: null, error: `${label} is required.` };
  }
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { value: null, error: `${label} must be a valid numeric amount in ₹.` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { value: null, error: `${label} must be a valid number.` };
  }
  if (num <= 0) {
    return { value: null, error: `${label} must be greater than ₹0.` };
  }
  if (!Number.isInteger(num)) {
    return { value: null, error: `${label} must be a whole rupee amount (no decimals).` };
  }
  if (num < GAMING_RATE_MIN_INR) {
    return { value: null, error: `${label} must be at least ₹${GAMING_RATE_MIN_INR}.` };
  }
  if (num > GAMING_RATE_MAX_INR) {
    return { value: null, error: `${label} cannot exceed ₹${GAMING_RATE_MAX_INR.toLocaleString('en-IN')}.` };
  }
  return { value: num, error: null };
}

/**
 * Validates an edited gaming rate form payload.
 * Enforces positive whole-INR rates, bounds checks, and flags major (>25%) tariff shifts for confirmation.
 */
export function validateGamingRateEdit(input: GamingRateValidationInput): GamingRateValidationResult {
  const hourly = parseWholeInrField(input.hourlyRateStr, 'Hourly rate');
  const ext = parseWholeInrField(input.extensionRate30mStr, '30-min extension rate');

  let extensionError = ext.error;
  if (!extensionError && hourly.value !== null && ext.value !== null && ext.value > hourly.value) {
    extensionError = `30-min extension rate (₹${ext.value}) cannot exceed the 1-hour rate (₹${hourly.value}).`;
  }

  const valid = !hourly.error && !extensionError && hourly.value !== null && ext.value !== null;
  const summaryError = hourly.error || extensionError || null;

  let requiresLargeChangeConfirm = false;
  let changeSummary: string | null = null;
  if (valid && hourly.value !== null && ext.value !== null) {
    const prevH = input.previousHourlyRateInr;
    const prevE = input.previousExtensionRate30mInr;
    if (typeof prevH === 'number' && prevH > 0) {
      const pctDelta = Math.abs(hourly.value - prevH) / prevH;
      if (pctDelta >= 0.25) {
        requiresLargeChangeConfirm = true;
      }
      if (hourly.value !== prevH || (typeof prevE === 'number' && ext.value !== prevE)) {
        const parts: string[] = [];
        if (hourly.value !== prevH) parts.push(`Hourly ₹${prevH} → ₹${hourly.value}`);
        if (typeof prevE === 'number' && ext.value !== prevE) parts.push(`30m Ext ₹${prevE} → ₹${ext.value}`);
        changeSummary = parts.join(' · ');
      }
    }
  }

  return {
    valid,
    hourlyRateInr: hourly.value,
    extensionRate30mInr: ext.value,
    hourlyError: hourly.error,
    extensionError,
    summaryError,
    requiresLargeChangeConfirm,
    changeSummary,
  };
}

/**
 * Pure immutable update of a single (category, playerCount) gaming rate rule.
 * Leaves all other categories and rules untouched.
 */
export function applyGamingRateUpdate(
  rules: readonly GamingRateRuleRecord[],
  patch: GamingRateUpdatePatch,
): GamingRateRuleRecord[] {
  const updatedAtIso = patch.updatedAtIso || new Date().toISOString();
  let matched = false;
  const next = rules.map((rule) => {
    if (rule.category === patch.category && rule.playerCount === patch.playerCount) {
      matched = true;
      return {
        ...rule,
        hourlyRateInr: patch.hourlyRateInr,
        extensionRate30mInr: patch.extensionRate30mInr,
        updatedAtIso,
      };
    }
    return rule;
  });

  if (!matched) {
    const meta = GAMING_RATE_CATEGORIES.find((c) => c.category === patch.category);
    next.push({
      id: `pos-rule-${patch.category.replace('_', '-')}-${patch.playerCount}p`,
      category: patch.category,
      categoryLabel: meta?.shortLabel || patch.category,
      playerCount: patch.playerCount,
      hourlyRateInr: patch.hourlyRateInr,
      extensionRate30mInr: patch.extensionRate30mInr,
      currency: 'INR',
      updatedAtIso,
    });
  }

  return next;
}

/**
 * Resolves the live hourly rate (INR) for any station + player count against an authoritative rule list.
 */
export function resolveLiveHourlyRateInr(
  stationId: string,
  playerCount: number,
  rules: readonly GamingRateRuleRecord[],
  setupTypeId?: string | null,
): number {
  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));

  const exact = rules.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  if (exact) return exact.hourlyRateInr;

  const fallbackCategory = rules.find((rule) => rule.category === category);
  if (fallbackCategory) return fallbackCategory.hourlyRateInr;

  const defaultExact = POS_PRICING_RULES.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  return defaultExact?.hourlyRateInr ?? 100;
}

/**
 * Resolves the live 30-minute extension rate (INR) for any station + player count.
 */
export function resolveLiveExtensionRate30mInr(
  stationId: string,
  playerCount: number,
  rules: readonly GamingRateRuleRecord[],
  setupTypeId?: string | null,
): number {
  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));

  const exact = rules.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  if (exact) return exact.extensionRate30mInr;

  const fallbackCategory = rules.find((rule) => rule.category === category);
  if (fallbackCategory) return fallbackCategory.extensionRate30mInr;

  const defaultExact = POS_PRICING_RULES.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  return defaultExact?.extensionRate30mInr ?? 50;
}

/**
 * Extracts normalized category-level rate rules from a backend PosPricingMatrixResponse.
 */
export function extractGamingRatesFromServerMatrix(
  matrix: PosPricingMatrixResponse | null | undefined,
): GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();
  if (!matrix || !Array.isArray(matrix.rules) || matrix.rules.length === 0) {
    return defaults;
  }

  let merged = defaults;
  for (const row of matrix.rules) {
    if (!row || row.isActive === false) continue;
    if (
      typeof row.hourlyRateInr === 'number' &&
      Number.isInteger(row.hourlyRateInr) &&
      row.hourlyRateInr > 0 &&
      typeof row.extensionRateInr === 'number' &&
      Number.isInteger(row.extensionRateInr) &&
      row.extensionRateInr > 0
    ) {
      merged = applyGamingRateUpdate(merged, {
        category: row.category,
        playerCount: row.playerCount,
        hourlyRateInr: row.hourlyRateInr,
        extensionRate30mInr: row.extensionRateInr,
      });
    }
  }
  return merged;
}

/**
 * Applies live edited gaming rates onto a POS pricing matrix snapshot so new POS bills
 * immediately reflect updated tariffs without mutating historical finalized bills.
 */
export function mergeLiveRatesIntoPosMatrix(
  matrix: PosPricingMatrixResponse | null,
  liveRules: readonly GamingRateRuleRecord[],
): PosPricingMatrixResponse | null {
  if (!matrix) return null;
  const byKey = new Map<string, GamingRateRuleRecord>();
  for (const r of liveRules) {
    byKey.set(`${r.category}:${r.playerCount}`, r);
  }

  const nextRules: PosPricingMatrixEntry[] = matrix.rules.map((entry) => {
    const live = byKey.get(`${entry.category}:${entry.playerCount}`);
    if (!live) return entry;
    return {
      ...entry,
      hourlyRateInr: live.hourlyRateInr,
      extensionRateInr: live.extensionRate30mInr,
    };
  });

  return {
    ...matrix,
    rules: nextRules,
  };
}

/**
 * Sanitizes persisted localStorage rate overrides, falling back to safe defaults for missing/corrupted rows.
 */
export function sanitizePersistedGamingRates(raw: unknown): GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();
  if (!Array.isArray(raw)) return defaults;

  let merged = defaults;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const cat = String(rec.category || '') as PosSetupCategory;
    const playerCount = Number(rec.playerCount);
    const hourly = Number(rec.hourlyRateInr);
    const ext = Number(rec.extensionRate30mInr);

    const validCat = GAMING_RATE_CATEGORIES.some((c) => c.category === cat);
    if (
      validCat &&
      Number.isInteger(playerCount) &&
      playerCount >= 1 &&
      playerCount <= 4 &&
      Number.isInteger(hourly) &&
      hourly >= GAMING_RATE_MIN_INR &&
      hourly <= GAMING_RATE_MAX_INR &&
      Number.isInteger(ext) &&
      ext >= GAMING_RATE_MIN_INR &&
      ext <= GAMING_RATE_MAX_INR &&
      ext <= hourly
    ) {
      merged = applyGamingRateUpdate(merged, {
        category: cat,
        playerCount,
        hourlyRateInr: hourly,
        extensionRate30mInr: ext,
        updatedAtIso: typeof rec.updatedAtIso === 'string' ? rec.updatedAtIso : undefined,
      });
    }
  }
  return merged;
}
