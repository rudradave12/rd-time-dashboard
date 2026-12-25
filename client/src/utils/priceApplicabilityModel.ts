export type PriceApplicabilityKey =
  | 'fixedTimer'
  | 'openTimer'
  | 'advancedBooking'
  | 'nextAvailable'
  | 'posBills';

export type PriceApplicabilityGroupId = 'time_management' | 'pos_billing';

export interface PriceApplicabilityConfig {
  readonly fixedTimer: boolean;
  readonly openTimer: boolean;
  readonly advancedBooking: boolean;
  readonly nextAvailable: boolean;
  readonly posBills: boolean;
  readonly updatedAtIso?: string;
}

export interface PriceApplicabilityOptionMeta {
  readonly key: PriceApplicabilityKey;
  readonly group: PriceApplicabilityGroupId;
  readonly label: string;
  readonly description: string;
}

export interface PriceApplicabilityGroupMeta {
  readonly id: PriceApplicabilityGroupId;
  readonly title: string;
  readonly description: string;
  readonly optionKeys: readonly PriceApplicabilityKey[];
}

export const DEFAULT_PRICE_APPLICABILITY: PriceApplicabilityConfig = {
  fixedTimer: false,
  openTimer: false,
  advancedBooking: true,
  nextAvailable: true,
  posBills: true,
};

export const PRICE_APPLICABILITY_OPTIONS: readonly PriceApplicabilityOptionMeta[] = [
  {
    key: 'fixedTimer',
    group: 'time_management',
    label: 'Fixed Timer',
    description: 'Show configured tariffs during Fixed Session setup selection.',
  },
  {
    key: 'openTimer',
    group: 'time_management',
    label: 'Open Timer',
    description: 'Show configured hourly tariffs during Open Timer selection.',
  },
  {
    key: 'advancedBooking',
    group: 'time_management',
    label: 'Advanced Booking',
    description: 'Apply and display configured rates when scheduling future bookings.',
  },
  {
    key: 'nextAvailable',
    group: 'time_management',
    label: 'Next Available Mode',
    description: 'Include tariff references inside Next Available slot previews.',
  },
  {
    key: 'posBills',
    group: 'pos_billing',
    label: 'POS Bills',
    description: 'Apply configured gaming prices to counter POS billing menus.',
  },
];

export const PRICE_APPLICABILITY_GROUPS: readonly PriceApplicabilityGroupMeta[] = [
  {
    id: 'time_management',
    title: 'Time Management',
    description: 'Choose which session and booking flows display configured gaming tariffs.',
    optionKeys: ['fixedTimer', 'openTimer', 'advancedBooking', 'nextAvailable'],
  },
  {
    id: 'pos_billing',
    title: 'POS Billing',
    description: 'Control tariff applicability across counter point-of-sale billing.',
    optionKeys: ['posBills'],
  },
];

/**
 * Safely sanitizes persisted applicability config, falling back to exact defaults
 * (Fixed Timer and Open Timer unselected; existing destinations preserved).
 */
export function sanitizePriceApplicability(raw: unknown): PriceApplicabilityConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PRICE_APPLICABILITY };
  }
  const src = raw as Record<string, unknown>;
  const pick = (key: PriceApplicabilityKey): boolean =>
    typeof src[key] === 'boolean' ? (src[key] as boolean) : DEFAULT_PRICE_APPLICABILITY[key];

  return {
    fixedTimer: pick('fixedTimer'),
    openTimer: pick('openTimer'),
    advancedBooking: pick('advancedBooking'),
    nextAvailable: pick('nextAvailable'),
    posBills: pick('posBills'),
    ...(typeof src.updatedAtIso === 'string' && src.updatedAtIso.trim()
      ? { updatedAtIso: src.updatedAtIso }
      : {}),
  };
}

/**
 * Pure immutable toggle/update of a single applicability destination.
 */
export function updatePriceApplicabilityOption(
  current: PriceApplicabilityConfig,
  key: PriceApplicabilityKey,
  enabled: boolean,
  updatedAtIso?: string,
): PriceApplicabilityConfig {
  return {
    ...current,
    [key]: Boolean(enabled),
    updatedAtIso: updatedAtIso || new Date().toISOString(),
  };
}

export function countEnabledPriceApplicability(config: PriceApplicabilityConfig): number {
  return PRICE_APPLICABILITY_OPTIONS.reduce(
    (count, opt) => count + (config[opt.key] ? 1 : 0),
    0,
  );
}
