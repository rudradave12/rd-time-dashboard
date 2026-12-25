import {
  POS_PRICING_RULES,
  buildDefaultDurationOptionsForRule,
  formatStandardDurationLabel,
  isTwoHourDurationAllowedForCategory,
  type PosPricingDurationOption,
  type PosPricingMatrixEntry,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetupCategory,
} from '@rd-dashboard/shared';

export {
  buildDefaultDurationOptionsForRule,
  formatStandardDurationLabel,
  isTwoHourDurationAllowedForCategory,
};

export interface GamingVariantModelMeta {
  readonly setupId: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly stationId: string;
}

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
  readonly variantModels?: readonly GamingVariantModelMeta[];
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
    variantModels: [
      { setupId: '65-A', label: '65 A PS5', shortLabel: '65 A', stationId: '65-ps5-a' },
      { setupId: '65-B', label: '65 B PS5', shortLabel: '65 B', stationId: '65-ps5-b' },
    ],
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
    variantModels: [
      { setupId: '50-A', label: '50 A PS5', shortLabel: '50 A', stationId: '50-ps5-a' },
      { setupId: '50-B', label: '50 B PS5', shortLabel: '50 B', stationId: '50-ps5-b' },
    ],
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
    variantModels: [
      { setupId: '50-C', label: '50 C PS4', shortLabel: '50 C', stationId: '32-ps4-d' },
    ],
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

export const GAMING_RATE_MIN_INR = 0;
export const GAMING_RATE_MAX_INR = 25000;
export const GAMING_DURATION_MAX_MINUTES = 1440;

export interface GamingRateRuleRecord extends PosPricingRule {
  readonly setupId?: string | null;
  readonly setupCode?: string | null;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly isActive?: boolean;
  readonly updatedAtIso?: string;
}

export interface PersistedGamingRatesEnvelope {
  readonly version: 2;
  readonly rules: readonly GamingRateRuleRecord[];
}

export interface GamingRateUpdatePatch {
  readonly category: PosSetupCategory;
  readonly setupId?: string | null;
  readonly playerCount: number;
  readonly hourlyRateInr?: number;
  readonly extensionRate30mInr?: number;
  readonly twoHourRateInr?: number;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly isActive?: boolean;
  readonly updatedAtIso?: string;
}

export interface GamingRateValidationInput {
  readonly hourlyRateStr: string;
  readonly extensionRate30mStr: string;
  readonly twoHourRateStr?: string;
  readonly category?: PosSetupCategory;
  readonly previousHourlyRateInr?: number;
  readonly previousExtensionRate30mInr?: number;
  readonly previousTwoHourRateInr?: number;
}

export interface GamingRateValidationResult {
  readonly valid: boolean;
  readonly hourlyRateInr: number | null;
  readonly extensionRate30mInr: number | null;
  readonly twoHourRateInr: number | null;
  readonly hourlyError: string | null;
  readonly extensionError: string | null;
  readonly twoHourError: string | null;
  readonly summaryError: string | null;
  readonly requiresLargeChangeConfirm: boolean;
  readonly changeSummary: string | null;
}

export interface DurationOptionDraft {
  readonly id: string;
  readonly label: string;
  readonly durationMinutesStr: string;
  readonly priceStr: string;
  readonly isActive: boolean;
  readonly sortOrder?: number;
}

export interface DurationOptionDraftError {
  readonly labelError: string | null;
  readonly minutesError: string | null;
  readonly priceError: string | null;
}

export interface DurationOptionsValidationResult {
  readonly valid: boolean;
  readonly errorsById: Readonly<Record<string, DurationOptionDraftError>>;
  readonly parsedOptions: PosPricingDurationOption[];
  readonly summaryError: string | null;
  readonly requiresLargeChangeConfirm: boolean;
  readonly changeSummary: string | null;
}

export interface PlayerTierValidationResult {
  readonly valid: boolean;
  readonly playerCount: number | null;
  readonly error: string | null;
}

export function getCategoryMeta(category: PosSetupCategory): GamingRateCategoryMeta | undefined {
  return GAMING_RATE_CATEGORIES.find((c) => c.category === category);
}

export function getMaxPlayersForCategory(category: PosSetupCategory): number {
  return getCategoryMeta(category)?.maxPlayers ?? 4;
}

export function createDurationOptionId(durationMinutes: number, customSuffix?: string): string {
  const mins = Math.max(1, Math.trunc(durationMinutes));
  if (!customSuffix) {
    if (mins === 30) return 'dur-30m';
    if (mins === 60) return 'dur-60m';
    if (mins === 120) return 'dur-120m';
  }
  const suffix = customSuffix
    ? `-${customSuffix.replace(/[^a-z0-9]/gi, '').toLowerCase()}`
    : `-${Date.now().toString(36)}`;
  return `dur-${mins}m${suffix}`;
}

export function normalizeDurationOptionsList(
  category: PosSetupCategory,
  options: readonly PosPricingDurationOption[],
): PosPricingDurationOption[] {
  const allowTwoHour = isTwoHourDurationAllowedForCategory(category);
  const seenMinutes = new Set<number>();
  const cleaned: PosPricingDurationOption[] = [];

  const sortedInput = [...options].sort(
    (a, b) => a.durationMinutes - b.durationMinutes || a.sortOrder - b.sortOrder,
  );

  for (const rawOpt of sortedInput) {
    if (!rawOpt || typeof rawOpt !== 'object') continue;
    const mins = Math.trunc(Number(rawOpt.durationMinutes));
    const price = Number(rawOpt.priceInr);
    if (!Number.isSafeInteger(mins) || mins < 1 || mins > GAMING_DURATION_MAX_MINUTES) continue;
    if (!allowTwoHour && mins === 120) continue;
    if (!Number.isSafeInteger(price) || price < GAMING_RATE_MIN_INR || price > GAMING_RATE_MAX_INR * 2) continue;
    if (seenMinutes.has(mins)) continue;
    seenMinutes.add(mins);

    const label = String(rawOpt.label || '').trim() || formatStandardDurationLabel(mins);
    const id = String(rawOpt.id || '').trim() || createDurationOptionId(mins);
    cleaned.push({
      id,
      durationMinutes: mins,
      label,
      priceInr: price,
      isActive: rawOpt.isActive !== false,
      sortOrder: cleaned.length + 1,
    });
  }

  return cleaned;
}

export function resolveEffectiveDurationOptions(
  rule: Pick<
    GamingRateRuleRecord,
    'category' | 'hourlyRateInr' | 'extensionRate30mInr' | 'twoHourRateInr' | 'durationOptions'
  >,
): PosPricingDurationOption[] {
  if (Array.isArray(rule.durationOptions)) {
    return normalizeDurationOptionsList(rule.category, rule.durationOptions);
  }
  return buildDefaultDurationOptionsForRule(rule.category, {
    extensionRate30mInr: rule.extensionRate30mInr,
    hourlyRateInr: rule.hourlyRateInr,
    twoHourRateInr: isTwoHourDurationAllowedForCategory(rule.category)
      ? rule.twoHourRateInr
      : undefined,
  });
}

export function deriveLegacyRateFieldsFromDurations(
  category: PosSetupCategory,
  durationOptions: readonly PosPricingDurationOption[],
  fallback?: {
    hourlyRateInr?: number;
    extensionRate30mInr?: number;
    twoHourRateInr?: number;
  },
): {
  hourlyRateInr: number;
  extensionRate30mInr: number;
  twoHourRateInr: number | undefined;
} {
  const normalized = normalizeDurationOptionsList(category, durationOptions);
  const opt30 = normalized.find((d) => d.durationMinutes === 30);
  const opt60 = normalized.find((d) => d.durationMinutes === 60);
  const opt120 = isTwoHourDurationAllowedForCategory(category)
    ? normalized.find((d) => d.durationMinutes === 120)
    : undefined;

  const firstPositiveOrZero = normalized[0]?.priceInr;
  const hourlyRateInr =
    opt60 !== undefined
      ? opt60.priceInr
      : typeof fallback?.hourlyRateInr === 'number' &&
          Number.isInteger(fallback.hourlyRateInr) &&
          fallback.hourlyRateInr >= 0
        ? fallback.hourlyRateInr
        : (firstPositiveOrZero ?? 0);

  const extensionRate30mInr =
    opt30 !== undefined
      ? opt30.priceInr
      : typeof fallback?.extensionRate30mInr === 'number' &&
          Number.isInteger(fallback.extensionRate30mInr) &&
          fallback.extensionRate30mInr >= 0
        ? fallback.extensionRate30mInr
        : Math.round(hourlyRateInr / 2);

  const twoHourRateInr = isTwoHourDurationAllowedForCategory(category)
    ? opt120 !== undefined
      ? opt120.priceInr
      : typeof fallback?.twoHourRateInr === 'number' &&
          Number.isInteger(fallback.twoHourRateInr) &&
          fallback.twoHourRateInr >= 0
        ? fallback.twoHourRateInr
        : hourlyRateInr * 2
    : undefined;

  return {
    hourlyRateInr,
    extensionRate30mInr,
    twoHourRateInr,
  };
}

export function resolveTwoHourRateInr(
  rule: Pick<PosPricingRule, 'hourlyRateInr' | 'twoHourRateInr' | 'durationOptions'> & {
    readonly category?: PosSetupCategory;
  },
): number {
  const fromDuration = rule.durationOptions?.find((d) => d.durationMinutes === 120);
  if (
    fromDuration &&
    Number.isInteger(fromDuration.priceInr) &&
    fromDuration.priceInr >= 0
  ) {
    return fromDuration.priceInr;
  }
  if (
    typeof rule.twoHourRateInr === 'number' &&
    Number.isInteger(rule.twoHourRateInr) &&
    rule.twoHourRateInr >= 0
  ) {
    return rule.twoHourRateInr;
  }
  return rule.hourlyRateInr * 2;
}

const STATION_TO_CANONICAL_SETUP_ID: Readonly<Record<string, string>> = {
  '65-a': '65-A',
  '65-ps5-a': '65-A',
  '65-b': '65-B',
  '65-ps5-b': '65-B',
  '50-a': '50-A',
  '50-ps5-a': '50-A',
  '50-b': '50-B',
  '50-ps5-b': '50-B',
  '50-c': '50-C',
  '32-ps4-d': '50-C',
  '32-a': '32-A',
  '32-ps4-a': '32-A',
  '32-b': '32-B',
  '32-ps4-b': '32-B',
  '32-c': '32-C',
  '32-ps4-c': '32-C',
  'pro-01': 'Pro-01',
  'pc-01': 'Pro-01',
  'pro-02': 'Pro-02',
  'pc-02': 'Pro-02',
  'pc-03': 'PC-01',
  'pc-04': 'PC-02',
  'pc-05': 'PC-03',
  'pc-06': 'PC-04',
  'pc-07': 'PC-05',
  'pc-08': 'PC-06',
};

export function resolveCanonicalSetupIdFromStation(
  stationId: string | null | undefined,
): string | null {
  const raw = String(stationId || '').trim();
  if (!raw) return null;
  if (/^PC-0[1-6]$/.test(raw)) return raw;
  return STATION_TO_CANONICAL_SETUP_ID[raw.toLowerCase()] ?? null;
}

export function isVariantSetupCategory(category: PosSetupCategory): boolean {
  return category === '50_ps4' || category === '50_ps5' || category === '65_ps5';
}

export function getDefaultGamingRates(): GamingRateRuleRecord[] {
  const records: GamingRateRuleRecord[] = [];
  for (const rule of POS_PRICING_RULES) {
    const meta = getCategoryMeta(rule.category);
    const baseDurations = buildDefaultDurationOptionsForRule(rule.category, {
      extensionRate30mInr: rule.extensionRate30mInr,
      hourlyRateInr: rule.hourlyRateInr,
      twoHourRateInr: isTwoHourDurationAllowedForCategory(rule.category)
        ? rule.twoHourRateInr
        : undefined,
    });
    const baseTwoHour = isTwoHourDurationAllowedForCategory(rule.category)
      ? resolveTwoHourRateInr(rule)
      : undefined;

    if (meta?.variantModels && meta.variantModels.length > 0) {
      for (const variant of meta.variantModels) {
        records.push({
          ...rule,
          id: `pos-rule-${rule.category.replace('_', '-')}-${variant.setupId.toLowerCase()}-${rule.playerCount}p`,
          setupId: variant.setupId,
          setupCode: variant.setupId,
          ...(baseTwoHour !== undefined ? { twoHourRateInr: baseTwoHour } : { twoHourRateInr: undefined }),
          durationOptions: baseDurations.map((d) => ({ ...d })),
          isActive: true,
        });
      }
    } else {
      records.push({
        ...rule,
        setupId: null,
        setupCode: null,
        ...(baseTwoHour !== undefined ? { twoHourRateInr: baseTwoHour } : { twoHourRateInr: undefined }),
        durationOptions: baseDurations.map((d) => ({ ...d })),
        isActive: true,
      });
    }
  }
  return records;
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

  if (typeId === 'tv50_ps4' || typeId === '50_ps4') return '50_ps4';
  if (typeId === 'tv65_ps5' || typeId === '65_ps5') return '65_ps5';
  if (typeId === 'tv50_ps5' || typeId === '50_ps5') return '50_ps5';
  if (typeId === 'tv32_ps4' || typeId === '32_ps4') return '32_ps4';
  if (typeId === 'pc_pro' || typeId === 'pro_pc') return 'pro_pc';
  if (typeId === 'pc_reg' || typeId === 'regular_pc') return 'regular_pc';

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
    id === '32_ps4'
  ) {
    return '32_ps4';
  }

  if (id.includes('65')) return '65_ps5';
  if (id.includes('50') && id.includes('ps4')) return '50_ps4';
  if (id.includes('50') || id.includes('ps5')) return '50_ps5';
  if (id.includes('pro')) return 'pro_pc';
  if (id.includes('pc')) return 'regular_pc';
  return '32_ps4';
}

export function validateWholeInrField(
  raw: string,
  label: string,
  maxAmount: number = GAMING_RATE_MAX_INR,
): { value: number | null; error: string | null } {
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
  if (num < 0) {
    return { value: null, error: `${label} cannot be negative.` };
  }
  if (!Number.isInteger(num)) {
    return { value: null, error: `${label} must be a whole rupee amount (no decimals).` };
  }
  if (num < GAMING_RATE_MIN_INR) {
    return { value: null, error: `${label} must be at least ₹${GAMING_RATE_MIN_INR}.` };
  }
  if (num > maxAmount) {
    return { value: null, error: `${label} cannot exceed ₹${maxAmount.toLocaleString('en-IN')}.` };
  }
  return { value: num, error: null };
}

export function validateDurationMinutesField(
  raw: string,
  category: PosSetupCategory,
  existingMinutes: readonly number[] = [],
): { value: number | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: null, error: 'Duration (minutes) is required.' };
  }
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { value: null, error: 'Duration must be a whole number of minutes.' };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    return { value: null, error: 'Duration must be greater than 0 minutes.' };
  }
  if (num > GAMING_DURATION_MAX_MINUTES) {
    return { value: null, error: `Duration cannot exceed ${GAMING_DURATION_MAX_MINUTES} minutes.` };
  }
  if (!isTwoHourDurationAllowedForCategory(category) && num === 120) {
    return {
      value: null,
      error: '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.',
    };
  }
  if (existingMinutes.includes(num)) {
    return {
      value: null,
      error: `A ${num}-minute option already exists in this player tier.`,
    };
  }
  return { value: num, error: null };
}

export function validateDurationOptionsDraft(input: {
  readonly category: PosSetupCategory;
  readonly drafts: readonly DurationOptionDraft[];
  readonly previousDurations?: readonly PosPricingDurationOption[];
}): DurationOptionsValidationResult {
  const errorsById: Record<string, DurationOptionDraftError> = {};
  const parsedOptions: PosPricingDurationOption[] = [];
  const seenMinutes: number[] = [];
  let firstError: string | null = null;

  for (let idx = 0; idx < input.drafts.length; idx++) {
    const draft = input.drafts[idx];
    const cleanLabel = draft.label.trim();
    const labelError = cleanLabel.length === 0 ? 'Duration label is required.' : null;
    const minsRes = validateDurationMinutesField(
      draft.durationMinutesStr,
      input.category,
      seenMinutes,
    );
    const maxAmt =
      minsRes.value !== null && minsRes.value > 60
        ? GAMING_RATE_MAX_INR * 2
        : GAMING_RATE_MAX_INR;
    const priceRes = validateWholeInrField(
      draft.priceStr,
      cleanLabel || 'Price',
      maxAmt,
    );

    if (minsRes.value !== null) {
      seenMinutes.push(minsRes.value);
    }

    errorsById[draft.id] = {
      labelError,
      minutesError: minsRes.error,
      priceError: priceRes.error,
    };

    const rowErr = labelError || minsRes.error || priceRes.error;
    if (rowErr && !firstError) {
      firstError = rowErr;
    }

    if (!rowErr && minsRes.value !== null && priceRes.value !== null) {
      parsedOptions.push({
        id: draft.id || createDurationOptionId(minsRes.value),
        durationMinutes: minsRes.value,
        label: cleanLabel,
        priceInr: priceRes.value,
        isActive: draft.isActive,
        sortOrder: idx + 1,
      });
    }
  }

  const valid =
    firstError === null && parsedOptions.length === input.drafts.length;

  let requiresLargeChangeConfirm = false;
  const changeParts: string[] = [];
  if (valid && input.previousDurations && input.previousDurations.length > 0) {
    for (const nextOpt of parsedOptions) {
      const prevOpt = input.previousDurations.find(
        (p) => p.id === nextOpt.id || p.durationMinutes === nextOpt.durationMinutes,
      );
      if (prevOpt && prevOpt.priceInr !== nextOpt.priceInr) {
        if (prevOpt.priceInr > 0 && Math.abs(nextOpt.priceInr - prevOpt.priceInr) / prevOpt.priceInr >= 0.25) {
          requiresLargeChangeConfirm = true;
        }
        changeParts.push(`${nextOpt.label} ₹${prevOpt.priceInr} → ₹${nextOpt.priceInr}`);
      }
    }
  }

  return {
    valid,
    errorsById,
    parsedOptions: normalizeDurationOptionsList(input.category, parsedOptions),
    summaryError: firstError,
    requiresLargeChangeConfirm,
    changeSummary: changeParts.length > 0 ? changeParts.join(' · ') : null,
  };
}

export function validatePlayerTierInput(input: {
  readonly category: PosSetupCategory;
  readonly playerCountStr: string;
  readonly existingPlayerCounts: readonly number[];
  readonly editingPlayerCount?: number;
}): PlayerTierValidationResult {
  const trimmed = input.playerCountStr.trim();
  if (!trimmed) {
    return { valid: false, playerCount: null, error: 'Player count is required.' };
  }
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { valid: false, playerCount: null, error: 'Player count must be a whole number.' };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
    return { valid: false, playerCount: null, error: 'Player count must be at least 1.' };
  }
  const catMeta = getCategoryMeta(input.category);
  const maxPlayers = catMeta?.maxPlayers ?? 4;
  if (num > maxPlayers) {
    return {
      valid: false,
      playerCount: null,
      error: `${catMeta?.shortLabel ?? input.category} supports a maximum of ${maxPlayers} ${maxPlayers === 1 ? 'player' : 'players'} based on hardware capacity.`,
    };
  }
  const duplicate = input.existingPlayerCounts.some(
    (p) => p === num && p !== input.editingPlayerCount,
  );
  if (duplicate) {
    return {
      valid: false,
      playerCount: null,
      error: `${num} ${num === 1 ? 'Player' : 'Players'} tier already exists for this setup.`,
    };
  }
  return { valid: true, playerCount: num, error: null };
}

/**
 * Validates a gaming rate form payload. Supports ₹0 as a valid configured rate
 * while rejecting empty, negative, non-numeric, decimal, or out-of-bounds values.
 */
export function validateGamingRateEdit(input: GamingRateValidationInput): GamingRateValidationResult {
  const hourly = validateWholeInrField(input.hourlyRateStr, '1-hour rate');
  const ext = validateWholeInrField(input.extensionRate30mStr, '30-min rate');
  const hasTwoHourStr = input.twoHourRateStr !== undefined;
  const twoHourParsed = hasTwoHourStr
    ? validateWholeInrField(input.twoHourRateStr!, '2-hour rate', GAMING_RATE_MAX_INR * 2)
    : {
        value: hourly.value !== null ? hourly.value * 2 : null,
        error: null,
      };

  const extensionError = ext.error;
  const twoHourError = twoHourParsed.error;

  const valid =
    !hourly.error &&
    !extensionError &&
    !twoHourError &&
    hourly.value !== null &&
    ext.value !== null &&
    twoHourParsed.value !== null;
  const summaryError = hourly.error || extensionError || twoHourError || null;

  let requiresLargeChangeConfirm = false;
  let changeSummary: string | null = null;
  if (valid && hourly.value !== null && ext.value !== null && twoHourParsed.value !== null) {
    const prevH = input.previousHourlyRateInr;
    const prevE = input.previousExtensionRate30mInr;
    const prev2h =
      typeof input.previousTwoHourRateInr === 'number'
        ? input.previousTwoHourRateInr
        : typeof prevH === 'number'
          ? prevH * 2
          : undefined;
    if (typeof prevH === 'number' && prevH > 0) {
      const pctDelta = Math.abs(hourly.value - prevH) / prevH;
      const pctDelta2h =
        typeof prev2h === 'number' && prev2h > 0
          ? Math.abs(twoHourParsed.value - prev2h) / prev2h
          : 0;
      if (pctDelta >= 0.25 || pctDelta2h >= 0.25) {
        requiresLargeChangeConfirm = true;
      }
      if (
        hourly.value !== prevH ||
        (typeof prevE === 'number' && ext.value !== prevE) ||
        (typeof prev2h === 'number' && twoHourParsed.value !== prev2h)
      ) {
        const parts: string[] = [];
        if (typeof prevE === 'number' && ext.value !== prevE) parts.push(`30m ₹${prevE} → ₹${ext.value}`);
        if (hourly.value !== prevH) parts.push(`1h ₹${prevH} → ₹${hourly.value}`);
        if (typeof prev2h === 'number' && twoHourParsed.value !== prev2h) {
          parts.push(`2h ₹${prev2h} → ₹${twoHourParsed.value}`);
        }
        changeSummary = parts.join(' · ');
      }
    }
  }

  return {
    valid,
    hourlyRateInr: hourly.value,
    extensionRate30mInr: ext.value,
    twoHourRateInr: twoHourParsed.value,
    hourlyError: hourly.error,
    extensionError,
    twoHourError,
    summaryError,
    requiresLargeChangeConfirm,
    changeSummary,
  };
}

function matchesRuleTarget(
  rule: GamingRateRuleRecord,
  category: PosSetupCategory,
  playerCount: number,
  canonicalSetupId: string | null,
): boolean {
  if (rule.category !== category || rule.playerCount !== playerCount) return false;
  if (canonicalSetupId) {
    const ruleSetup = rule.setupId
      ? (resolveCanonicalSetupIdFromStation(rule.setupId) ?? rule.setupId.trim())
      : null;
    return Boolean(ruleSetup && ruleSetup.toLowerCase() === canonicalSetupId.toLowerCase());
  }
  return !rule.setupId;
}

function sortRateRules(rules: readonly GamingRateRuleRecord[]): GamingRateRuleRecord[] {
  const catOrder = new Map(GAMING_RATE_CATEGORIES.map((c, idx) => [c.category, idx]));
  return [...rules].sort((a, b) => {
    const ca = catOrder.get(a.category) ?? 99;
    const cb = catOrder.get(b.category) ?? 99;
    if (ca !== cb) return ca - cb;
    const sa = a.setupId ?? '';
    const sb = b.setupId ?? '';
    if (sa !== sb) return sa.localeCompare(sb);
    return a.playerCount - b.playerCount;
  });
}

/**
 * Pure immutable update of a gaming rate rule (supports dynamic durationOptions & ₹0).
 * Never creates or retains 120m (2-hour) pricing on TV/console categories.
 */
export function applyGamingRateUpdate(
  rules: readonly GamingRateRuleRecord[],
  patch: GamingRateUpdatePatch,
): GamingRateRuleRecord[] {
  const updatedAtIso = patch.updatedAtIso || new Date().toISOString();
  const canonicalPatchSetup = patch.setupId
    ? (resolveCanonicalSetupIdFromStation(patch.setupId) ?? patch.setupId.trim())
    : null;
  const allowTwoHour = isTwoHourDurationAllowedForCategory(patch.category);

  let matched = false;
  const next = rules.map((rule) => {
    if (rule.category !== patch.category || rule.playerCount !== patch.playerCount) {
      return rule;
    }
    if (canonicalPatchSetup) {
      const ruleSetup = rule.setupId
        ? (resolveCanonicalSetupIdFromStation(rule.setupId) ?? rule.setupId.trim())
        : null;
      if (!ruleSetup || ruleSetup.toLowerCase() !== canonicalPatchSetup.toLowerCase()) {
        return rule;
      }
    }
    matched = true;

    const existingDurations = resolveEffectiveDurationOptions(rule);
    let nextDurations: PosPricingDurationOption[];
    if (Array.isArray(patch.durationOptions)) {
      nextDurations = normalizeDurationOptionsList(patch.category, patch.durationOptions);
    } else {
      const nextHourly =
        typeof patch.hourlyRateInr === 'number' && Number.isInteger(patch.hourlyRateInr) && patch.hourlyRateInr >= 0
          ? patch.hourlyRateInr
          : rule.hourlyRateInr;
      const nextExt =
        typeof patch.extensionRate30mInr === 'number' && Number.isInteger(patch.extensionRate30mInr) && patch.extensionRate30mInr >= 0
          ? patch.extensionRate30mInr
          : rule.extensionRate30mInr;
      const nextTwoHour = allowTwoHour
        ? typeof patch.twoHourRateInr === 'number' && Number.isInteger(patch.twoHourRateInr) && patch.twoHourRateInr >= 0
          ? patch.twoHourRateInr
          : nextHourly * 2
        : undefined;

      const updatedExisting = existingDurations.map((opt) => {
        if (opt.durationMinutes === 30) return { ...opt, priceInr: nextExt };
        if (opt.durationMinutes === 60) return { ...opt, priceInr: nextHourly };
        if (allowTwoHour && opt.durationMinutes === 120 && nextTwoHour !== undefined) {
          return { ...opt, priceInr: nextTwoHour };
        }
        return opt;
      });
      nextDurations = normalizeDurationOptionsList(patch.category, updatedExisting);
    }

    const derived = deriveLegacyRateFieldsFromDurations(patch.category, nextDurations, {
      hourlyRateInr: patch.hourlyRateInr ?? rule.hourlyRateInr,
      extensionRate30mInr: patch.extensionRate30mInr ?? rule.extensionRate30mInr,
      twoHourRateInr: allowTwoHour ? (patch.twoHourRateInr ?? rule.twoHourRateInr) : undefined,
    });

    return {
      ...rule,
      hourlyRateInr: derived.hourlyRateInr,
      extensionRate30mInr: derived.extensionRate30mInr,
      twoHourRateInr: derived.twoHourRateInr,
      durationOptions: nextDurations,
      isActive: patch.isActive !== undefined ? patch.isActive : (rule.isActive ?? true),
      updatedAtIso,
    };
  });

  if (!matched) {
    const meta = getCategoryMeta(patch.category);
    const setupSuffix = canonicalPatchSetup ? `-${canonicalPatchSetup.toLowerCase()}` : '';
    const defaultHourly = patch.hourlyRateInr ?? 100;
    const defaultExt = patch.extensionRate30mInr ?? Math.round(defaultHourly / 2);
    const initialDurations = Array.isArray(patch.durationOptions)
      ? normalizeDurationOptionsList(patch.category, patch.durationOptions)
      : buildDefaultDurationOptionsForRule(patch.category, {
          extensionRate30mInr: defaultExt,
          hourlyRateInr: defaultHourly,
          twoHourRateInr: allowTwoHour ? patch.twoHourRateInr : undefined,
        });
    const derived = deriveLegacyRateFieldsFromDurations(patch.category, initialDurations, {
      hourlyRateInr: defaultHourly,
      extensionRate30mInr: defaultExt,
      twoHourRateInr: allowTwoHour ? patch.twoHourRateInr : undefined,
    });

    next.push({
      id: `pos-rule-${patch.category.replace('_', '-')}${setupSuffix}-${patch.playerCount}p`,
      category: patch.category,
      categoryLabel: meta?.shortLabel || patch.category,
      setupId: canonicalPatchSetup,
      setupCode: canonicalPatchSetup,
      playerCount: patch.playerCount,
      hourlyRateInr: derived.hourlyRateInr,
      extensionRate30mInr: derived.extensionRate30mInr,
      twoHourRateInr: derived.twoHourRateInr,
      durationOptions: initialDurations,
      currency: 'INR',
      isActive: patch.isActive ?? true,
      updatedAtIso,
    });
  }

  return sortRateRules(next);
}

export function addGamingPlayerTier(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly playerCount: number;
    readonly durationOptions?: readonly PosPricingDurationOption[];
    readonly hourlyRateInr?: number;
    readonly extensionRate30mInr?: number;
    readonly twoHourRateInr?: number;
    readonly isActive?: boolean;
    readonly updatedAtIso?: string;
  },
): GamingRateRuleRecord[] {
  const maxPlayers = getMaxPlayersForCategory(input.category);
  const playerCount = Math.trunc(input.playerCount);
  if (!Number.isInteger(playerCount) || playerCount < 1 || playerCount > maxPlayers) {
    throw new Error(
      `Player count ${playerCount} exceeds hardware capacity (1..${maxPlayers}) for ${input.category}.`,
    );
  }
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;
  const alreadyExists = rules.some((r) =>
    matchesRuleTarget(r, input.category, playerCount, canonicalSetup),
  );
  if (alreadyExists) {
    throw new Error(`${playerCount} Player tier already exists for this setup.`);
  }

  const baseHourly = input.hourlyRateInr ?? 100 * playerCount;
  const baseExt = input.extensionRate30mInr ?? 50 * playerCount;
  const allowTwoHour = isTwoHourDurationAllowedForCategory(input.category);
  const durationOptions = Array.isArray(input.durationOptions)
    ? normalizeDurationOptionsList(input.category, input.durationOptions)
    : buildDefaultDurationOptionsForRule(input.category, {
        extensionRate30mInr: baseExt,
        hourlyRateInr: baseHourly,
        twoHourRateInr: allowTwoHour ? input.twoHourRateInr : undefined,
      });

  return applyGamingRateUpdate(rules, {
    category: input.category,
    setupId: canonicalSetup,
    playerCount,
    hourlyRateInr: baseHourly,
    extensionRate30mInr: baseExt,
    twoHourRateInr: allowTwoHour ? input.twoHourRateInr : undefined,
    durationOptions,
    isActive: input.isActive ?? true,
    updatedAtIso: input.updatedAtIso,
  });
}

export function editGamingPlayerTier(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly previousPlayerCount: number;
    readonly nextPlayerCount: number;
    readonly durationOptions?: readonly PosPricingDurationOption[];
    readonly isActive?: boolean;
    readonly updatedAtIso?: string;
  },
): GamingRateRuleRecord[] {
  const maxPlayers = getMaxPlayersForCategory(input.category);
  const nextPlayers = Math.trunc(input.nextPlayerCount);
  if (!Number.isInteger(nextPlayers) || nextPlayers < 1 || nextPlayers > maxPlayers) {
    throw new Error(
      `Player count ${nextPlayers} exceeds hardware capacity (1..${maxPlayers}) for ${input.category}.`,
    );
  }
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;

  if (nextPlayers !== input.previousPlayerCount) {
    const conflict = rules.some((r) =>
      matchesRuleTarget(r, input.category, nextPlayers, canonicalSetup),
    );
    if (conflict) {
      throw new Error(`${nextPlayers} Player tier already exists for this setup.`);
    }
  }

  const updatedAtIso = input.updatedAtIso || new Date().toISOString();
  const setupSuffix = canonicalSetup ? `-${canonicalSetup.toLowerCase()}` : '';
  const nextRules = rules.map((rule) => {
    if (!matchesRuleTarget(rule, input.category, input.previousPlayerCount, canonicalSetup)) {
      return rule;
    }
    const nextDurations = Array.isArray(input.durationOptions)
      ? normalizeDurationOptionsList(input.category, input.durationOptions)
      : resolveEffectiveDurationOptions(rule);
    const derived = deriveLegacyRateFieldsFromDurations(input.category, nextDurations, rule);
    return {
      ...rule,
      id: `pos-rule-${input.category.replace('_', '-')}${setupSuffix}-${nextPlayers}p`,
      playerCount: nextPlayers,
      hourlyRateInr: derived.hourlyRateInr,
      extensionRate30mInr: derived.extensionRate30mInr,
      twoHourRateInr: derived.twoHourRateInr,
      durationOptions: nextDurations,
      isActive: input.isActive !== undefined ? input.isActive : (rule.isActive ?? true),
      updatedAtIso,
    };
  });

  return sortRateRules(nextRules);
}

export function removeGamingPlayerTier(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly playerCount: number;
  },
): GamingRateRuleRecord[] {
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;
  return rules.filter(
    (rule) => !matchesRuleTarget(rule, input.category, input.playerCount, canonicalSetup),
  );
}

export function upsertGamingDurationOption(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly playerCount: number;
    readonly option: PosPricingDurationOption;
    readonly updatedAtIso?: string;
  },
): GamingRateRuleRecord[] {
  if (!isTwoHourDurationAllowedForCategory(input.category) && input.option.durationMinutes === 120) {
    throw new Error('2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.');
  }
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;
  const target = rules.find((r) =>
    matchesRuleTarget(r, input.category, input.playerCount, canonicalSetup),
  );
  if (!target) {
    throw new Error(`Player tier ${input.playerCount}P not found.`);
  }
  const existing = resolveEffectiveDurationOptions(target);
  const filtered = existing.filter(
    (d) => d.id !== input.option.id && d.durationMinutes !== input.option.durationMinutes,
  );
  const nextDurations = normalizeDurationOptionsList(input.category, [
    ...filtered,
    input.option,
  ]);

  return applyGamingRateUpdate(rules, {
    category: input.category,
    setupId: canonicalSetup,
    playerCount: input.playerCount,
    durationOptions: nextDurations,
    updatedAtIso: input.updatedAtIso,
  });
}

export function removeGamingDurationOption(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly playerCount: number;
    readonly durationId: string;
    readonly updatedAtIso?: string;
  },
): GamingRateRuleRecord[] {
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;
  const target = rules.find((r) =>
    matchesRuleTarget(r, input.category, input.playerCount, canonicalSetup),
  );
  if (!target) return [...rules];

  const existing = resolveEffectiveDurationOptions(target);
  const nextDurations = existing
    .filter((d) => d.id !== input.durationId)
    .map((d, idx) => ({ ...d, sortOrder: idx + 1 }));

  return applyGamingRateUpdate(rules, {
    category: input.category,
    setupId: canonicalSetup,
    playerCount: input.playerCount,
    durationOptions: nextDurations,
    updatedAtIso: input.updatedAtIso,
  });
}

export function toggleGamingDurationOptionActive(
  rules: readonly GamingRateRuleRecord[],
  input: {
    readonly category: PosSetupCategory;
    readonly setupId?: string | null;
    readonly playerCount: number;
    readonly durationId: string;
    readonly updatedAtIso?: string;
  },
): GamingRateRuleRecord[] {
  const canonicalSetup = input.setupId
    ? (resolveCanonicalSetupIdFromStation(input.setupId) ?? input.setupId.trim())
    : null;
  const target = rules.find((r) =>
    matchesRuleTarget(r, input.category, input.playerCount, canonicalSetup),
  );
  if (!target) return [...rules];

  const existing = resolveEffectiveDurationOptions(target);
  const nextDurations = existing.map((d) =>
    d.id === input.durationId ? { ...d, isActive: !d.isActive } : d,
  );

  return applyGamingRateUpdate(rules, {
    category: input.category,
    setupId: canonicalSetup,
    playerCount: input.playerCount,
    durationOptions: nextDurations,
    updatedAtIso: input.updatedAtIso,
  });
}

function resolveBestMatchingRateRule(
  stationId: string,
  playerCount: number,
  rules: readonly GamingRateRuleRecord[],
  setupTypeId?: string | null,
): GamingRateRuleRecord | undefined {
  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const canonicalSetupId = resolveCanonicalSetupIdFromStation(stationId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));

  if (canonicalSetupId) {
    const exactSetup = rules.find(
      (rule) =>
        rule.isActive !== false &&
        rule.category === category &&
        rule.playerCount === clampedPlayers &&
        rule.setupId?.toLowerCase() === canonicalSetupId.toLowerCase(),
    );
    if (exactSetup) return exactSetup;
  }

  const exactCategory = rules.find(
    (rule) =>
      rule.isActive !== false &&
      rule.category === category &&
      rule.playerCount === clampedPlayers &&
      (!canonicalSetupId || !rule.setupId),
  );
  if (exactCategory) return exactCategory;

  const anyExactPlayers = rules.find(
    (rule) =>
      rule.isActive !== false &&
      rule.category === category &&
      rule.playerCount === clampedPlayers,
  );
  if (anyExactPlayers) return anyExactPlayers;

  if (canonicalSetupId) {
    const fallbackSetup = rules.find(
      (rule) =>
        rule.isActive !== false &&
        rule.category === category &&
        rule.setupId?.toLowerCase() === canonicalSetupId.toLowerCase(),
    );
    if (fallbackSetup) return fallbackSetup;
  }

  return rules.find((rule) => rule.isActive !== false && rule.category === category);
}

/**
 * Resolves the live hourly rate (INR) for any station + player count against an authoritative rule list.
 * Supports ₹0 explicitly without falling back on falsy checks.
 */
export function resolveLiveHourlyRateInr(
  stationId: string,
  playerCount: number,
  rules: readonly GamingRateRuleRecord[],
  setupTypeId?: string | null,
): number {
  const matched = resolveBestMatchingRateRule(stationId, playerCount, rules, setupTypeId);
  if (matched) {
    const opt60 = matched.durationOptions?.find((d) => d.durationMinutes === 60);
    if (opt60 && Number.isInteger(opt60.priceInr) && opt60.priceInr >= 0) {
      return opt60.priceInr;
    }
    return matched.hourlyRateInr;
  }

  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));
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
  const matched = resolveBestMatchingRateRule(stationId, playerCount, rules, setupTypeId);
  if (matched) {
    const opt30 = matched.durationOptions?.find((d) => d.durationMinutes === 30);
    if (opt30 && Number.isInteger(opt30.priceInr) && opt30.priceInr >= 0) {
      return opt30.priceInr;
    }
    return matched.extensionRate30mInr;
  }

  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));
  const defaultExact = POS_PRICING_RULES.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  return defaultExact?.extensionRate30mInr ?? 50;
}

/**
 * Resolves the live 2-hour rate (INR) for PC setups (or hourly * 2 fallback).
 */
export function resolveLiveTwoHourRateInr(
  stationId: string,
  playerCount: number,
  rules: readonly GamingRateRuleRecord[],
  setupTypeId?: string | null,
): number {
  const matched = resolveBestMatchingRateRule(stationId, playerCount, rules, setupTypeId);
  if (matched) return resolveTwoHourRateInr(matched);

  const category = resolveRateCategoryFromStation(stationId, setupTypeId);
  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));
  const defaultExact = POS_PRICING_RULES.find(
    (rule) => rule.category === category && rule.playerCount === clampedPlayers,
  );
  return defaultExact ? resolveTwoHourRateInr(defaultExact) : 200;
}

/**
 * Extracts normalized per-setup and category-level rate rules from a backend PosPricingMatrixResponse.
 * Supports ₹0 rates, dynamic durationOptions, and enforces no 2-hour options on TV/console setups.
 */
export function extractGamingRatesFromServerMatrix(
  matrix: PosPricingMatrixResponse | null | undefined,
): GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();
  if (!matrix || !Array.isArray(matrix.rules) || matrix.rules.length === 0) {
    return defaults;
  }

  // Group server rules by canonical target key so explicit deletions or server tiers are honored
  const extractedMap = new Map<string, GamingRateRuleRecord>();
  for (const row of matrix.rules) {
    if (!row) continue;
    const validHourly =
      typeof row.hourlyRateInr === 'number' &&
      Number.isInteger(row.hourlyRateInr) &&
      row.hourlyRateInr >= GAMING_RATE_MIN_INR;
    const validExt =
      typeof row.extensionRateInr === 'number' &&
      Number.isInteger(row.extensionRateInr) &&
      row.extensionRateInr >= GAMING_RATE_MIN_INR;
    if (!validHourly || !validExt) continue;

    const allowTwoHour = isTwoHourDurationAllowedForCategory(row.category);
    const maxPlayers = getMaxPlayersForCategory(row.category);
    if (!Number.isInteger(row.playerCount) || row.playerCount < 1 || row.playerCount > maxPlayers) {
      continue;
    }

    const rowSetupId = isVariantSetupCategory(row.category)
      ? (resolveCanonicalSetupIdFromStation(row.setupId || row.setupCode || '') ??
        (row.setupId || row.setupCode || null))
      : null;

    const key = `${row.category}::${rowSetupId ?? 'cat'}::${row.playerCount}`;
    if (extractedMap.has(key)) continue;

    const durationOptions = Array.isArray(row.durationOptions)
      ? normalizeDurationOptionsList(row.category, row.durationOptions)
      : buildDefaultDurationOptionsForRule(row.category, {
          extensionRate30mInr: row.extensionRateInr,
          hourlyRateInr: row.hourlyRateInr,
          twoHourRateInr: allowTwoHour ? row.twoHourRateInr : undefined,
        });

    const derived = deriveLegacyRateFieldsFromDurations(row.category, durationOptions, {
      hourlyRateInr: row.hourlyRateInr,
      extensionRate30mInr: row.extensionRateInr,
      twoHourRateInr: allowTwoHour ? row.twoHourRateInr : undefined,
    });
    const meta = getCategoryMeta(row.category);
    const setupSuffix = rowSetupId ? `-${rowSetupId.toLowerCase()}` : '';

    extractedMap.set(key, {
      id: `pos-rule-${row.category.replace('_', '-')}${setupSuffix}-${row.playerCount}p`,
      category: row.category,
      categoryLabel: meta?.shortLabel || row.categoryLabel || row.category,
      setupId: rowSetupId,
      setupCode: rowSetupId,
      playerCount: row.playerCount,
      hourlyRateInr: derived.hourlyRateInr,
      extensionRate30mInr: derived.extensionRate30mInr,
      twoHourRateInr: derived.twoHourRateInr,
      durationOptions,
      currency: 'INR',
      isActive: row.isActive !== false,
    });
  }

  return extractedMap.size > 0 ? sortRateRules(Array.from(extractedMap.values())) : defaults;
}

/**
 * Applies live edited gaming rates onto a POS pricing matrix snapshot so new POS bills
 * immediately reflect added/edited/removed tiers, dynamic duration options, ₹0 prices,
 * and active states without mutating historical finalized bills.
 */
export function mergeLiveRatesIntoPosMatrix(
  matrix: PosPricingMatrixResponse | null,
  liveRules: readonly GamingRateRuleRecord[],
): PosPricingMatrixResponse | null {
  if (!matrix) return null;

  const setups = matrix.setups ?? [];
  if (setups.length === 0) {
    // Minimal matrix shapes (e.g. partial test fixtures) without setups list: match existing rows directly
    const bySetupAndPlayers = new Map<string, GamingRateRuleRecord>();
    const byCatAndPlayers = new Map<string, GamingRateRuleRecord>();
    for (const r of liveRules) {
      if (r.setupId) {
        bySetupAndPlayers.set(`${r.setupId.toLowerCase()}:${r.playerCount}`, r);
      }
      if (!byCatAndPlayers.has(`${r.category}:${r.playerCount}`) || !r.setupId) {
        byCatAndPlayers.set(`${r.category}:${r.playerCount}`, r);
      }
    }

    const nextRules: PosPricingMatrixEntry[] = matrix.rules
      .map<PosPricingMatrixEntry | null>((entry) => {
        const entrySetupId =
          resolveCanonicalSetupIdFromStation(entry.setupId || entry.setupCode || '') ??
          entry.setupId?.trim();
        const live =
          (entrySetupId
            ? bySetupAndPlayers.get(`${entrySetupId.toLowerCase()}:${entry.playerCount}`)
            : undefined) ?? byCatAndPlayers.get(`${entry.category}:${entry.playerCount}`);
        if (!live) return null;
        const durationOptions = resolveEffectiveDurationOptions(live);
        return {
          ...entry,
          hourlyRateInr: live.hourlyRateInr,
          extensionRateInr: live.extensionRate30mInr,
          ...(isTwoHourDurationAllowedForCategory(entry.category)
            ? { twoHourRateInr: resolveTwoHourRateInr(live) }
            : { twoHourRateInr: undefined }),
          durationOptions,
          isActive: live.isActive !== undefined ? live.isActive : entry.isActive,
        };
      })
      .filter((entry): entry is PosPricingMatrixEntry => entry !== null);

    return {
      ...matrix,
      rules: nextRules,
    };
  }

  // Full setups catalog present: project exact active + inactive liveRules per physical setup so added/removed tiers sync cleanly!
  const nextRules: PosPricingMatrixEntry[] = [];
  for (const setup of setups) {
    if (!setup.isActive) continue;
    const canonicalSetupId = resolveCanonicalSetupIdFromStation(setup.id) ?? setup.id;
    const setupSpecificRules = liveRules.filter(
      (r) =>
        r.category === setup.category &&
        r.setupId &&
        r.setupId.toLowerCase() === canonicalSetupId.toLowerCase(),
    );
    const categoryRules = liveRules.filter(
      (r) => r.category === setup.category && !r.setupId,
    );
    const effectiveRules = setupSpecificRules.length > 0 ? setupSpecificRules : categoryRules;

    const seenPlayers = new Set<number>();
    for (const live of effectiveRules) {
      if (live.playerCount < 1 || live.playerCount > setup.maxPlayers) continue;
      if (seenPlayers.has(live.playerCount)) continue;
      seenPlayers.add(live.playerCount);

      const durationOptions = resolveEffectiveDurationOptions(live);
      nextRules.push({
        id: `${setup.id}-${live.playerCount}p`,
        setupId: setup.id,
        setupCode: setup.setupCode,
        displayName: setup.displayName,
        category: setup.category,
        categoryLabel: setup.categoryLabel,
        platform: setup.platform,
        maxPlayers: setup.maxPlayers,
        playerCount: live.playerCount,
        hourlyRateInr: live.hourlyRateInr,
        extensionRateInr: live.extensionRate30mInr,
        ...(isTwoHourDurationAllowedForCategory(setup.category)
          ? { twoHourRateInr: resolveTwoHourRateInr(live) }
          : {}),
        durationOptions,
        isActive: live.isActive !== false,
      });
    }
  }

  return {
    ...matrix,
    rules: nextRules,
  };
}

function parseRuleRecord(item: unknown): GamingRateRuleRecord | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as Record<string, unknown>;
  const cat = String(rec.category || '') as PosSetupCategory;
  const catMeta = getCategoryMeta(cat);
  if (!catMeta) return null;

  const playerCount = Number(rec.playerCount);
  if (!Number.isInteger(playerCount) || playerCount < 1 || playerCount > catMeta.maxPlayers) {
    return null;
  }

  const hourly = Number(rec.hourlyRateInr);
  const ext = Number(rec.extensionRate30mInr);
  if (
    !Number.isInteger(hourly) ||
    hourly < GAMING_RATE_MIN_INR ||
    hourly > GAMING_RATE_MAX_INR ||
    !Number.isInteger(ext) ||
    ext < GAMING_RATE_MIN_INR ||
    ext > GAMING_RATE_MAX_INR
  ) {
    return null;
  }

  const allowTwoHour = isTwoHourDurationAllowedForCategory(cat);
  const rawTwoHour =
    allowTwoHour && rec.twoHourRateInr !== undefined
      ? Number(rec.twoHourRateInr)
      : undefined;
  const validTwoHour =
    allowTwoHour &&
    typeof rawTwoHour === 'number' &&
    Number.isInteger(rawTwoHour) &&
    rawTwoHour >= GAMING_RATE_MIN_INR &&
    rawTwoHour <= GAMING_RATE_MAX_INR * 2
      ? rawTwoHour
      : allowTwoHour
        ? hourly * 2
        : undefined;

  const rawSetupId =
    typeof rec.setupId === 'string' && rec.setupId.trim() ? rec.setupId.trim() : null;
  const resolvedSetupId =
    isVariantSetupCategory(cat) && rawSetupId
      ? (resolveCanonicalSetupIdFromStation(rawSetupId) ?? rawSetupId)
      : null;

  const parsedDurations = Array.isArray(rec.durationOptions)
    ? normalizeDurationOptionsList(cat, rec.durationOptions as PosPricingDurationOption[])
    : buildDefaultDurationOptionsForRule(cat, {
        extensionRate30mInr: ext,
        hourlyRateInr: hourly,
        twoHourRateInr: validTwoHour,
      });

  const derived = deriveLegacyRateFieldsFromDurations(cat, parsedDurations, {
    hourlyRateInr: hourly,
    extensionRate30mInr: ext,
    twoHourRateInr: validTwoHour,
  });

  const setupSuffix = resolvedSetupId ? `-${resolvedSetupId.toLowerCase()}` : '';
  return {
    id: `pos-rule-${cat.replace('_', '-')}${setupSuffix}-${playerCount}p`,
    category: cat,
    categoryLabel: catMeta.shortLabel,
    setupId: resolvedSetupId,
    setupCode: resolvedSetupId,
    playerCount,
    hourlyRateInr: derived.hourlyRateInr,
    extensionRate30mInr: derived.extensionRate30mInr,
    twoHourRateInr: derived.twoHourRateInr,
    durationOptions: parsedDurations,
    currency: 'INR',
    isActive: typeof rec.isActive === 'boolean' ? rec.isActive : true,
    updatedAtIso: typeof rec.updatedAtIso === 'string' ? rec.updatedAtIso : undefined,
  };
}

/**
 * Sanitizes persisted localStorage rate state (both v2 envelope preserving explicit deletions
 * and legacy v1 arrays), removing any stale 2-hour TV/console options and preserving ₹0 rates.
 */
export function sanitizePersistedGamingRates(raw: unknown): GamingRateRuleRecord[] {
  const defaults = getDefaultGamingRates();

  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as { version?: unknown }).version === 2 &&
    Array.isArray((raw as { rules?: unknown }).rules)
  ) {
    const rawRules = (raw as { rules: unknown[] }).rules;
    const validRules: GamingRateRuleRecord[] = [];
    const seen = new Set<string>();
    for (const item of rawRules) {
      const parsed = parseRuleRecord(item);
      if (!parsed) continue;
      const key = `${parsed.category}::${parsed.setupId ?? 'cat'}::${parsed.playerCount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      validRules.push(parsed);
    }
    return sortRateRules(validRules);
  }

  if (!Array.isArray(raw)) return defaults;

  let merged = defaults;
  for (const item of raw) {
    const parsed = parseRuleRecord(item);
    if (!parsed) continue;
    merged = applyGamingRateUpdate(merged, {
      category: parsed.category,
      setupId: parsed.setupId,
      playerCount: parsed.playerCount,
      hourlyRateInr: parsed.hourlyRateInr,
      extensionRate30mInr: parsed.extensionRate30mInr,
      twoHourRateInr: parsed.twoHourRateInr,
      durationOptions: parsed.durationOptions,
      isActive: parsed.isActive,
      updatedAtIso: parsed.updatedAtIso,
    });
  }
  return merged;
}
