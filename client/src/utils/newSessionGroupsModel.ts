import type { PhysicalStationInfo } from '@rd-dashboard/shared';
import type { SetupCapacityRule } from './availabilityEngine.ts';

export type NewSessionCategoryId =
  | '32_ps4'
  | '50_ps4'
  | '50_ps5'
  | '65_ps5'
  | 'pc_reg'
  | 'pc_pro';

export interface NewSessionCategoryDefinition {
  readonly id: NewSessionCategoryId;
  readonly heading: string;
  readonly tabLabel: string;
  readonly platform: 'PS4' | 'PS5' | 'PC';
}

/**
 * Authoritative display order for the 6 New Session setup categories.
 * Keeps 50" PS4 (32-ps4-d / 50 C PS4) strictly separate from 32" PS4,
 * and splits Regular PC (PC-03..PC-08) from Pro PC (PC-01..PC-02).
 */
export const NEW_SESSION_CATEGORY_ORDER: readonly NewSessionCategoryDefinition[] = [
  { id: '32_ps4', heading: '32-inch PS4', tabLabel: '32-inch PS4', platform: 'PS4' },
  { id: '50_ps4', heading: '50-inch PS4', tabLabel: '50-inch PS4', platform: 'PS4' },
  { id: '50_ps5', heading: '50-inch PS5', tabLabel: '50-inch PS5', platform: 'PS5' },
  { id: '65_ps5', heading: '65-inch PS5', tabLabel: '65-inch PS5', platform: 'PS5' },
  { id: 'pc_reg', heading: 'Regular PC', tabLabel: 'Regular PC', platform: 'PC' },
  { id: 'pc_pro', heading: 'Pro PC', tabLabel: 'Pro PC', platform: 'PC' },
];

export const NEW_SESSION_CATEGORY_TABS: readonly { id: 'ALL' | NewSessionCategoryId; label: string }[] = [
  { id: 'ALL', label: 'All 16' },
  ...NEW_SESSION_CATEGORY_ORDER.map((cat) => ({ id: cat.id, label: cat.tabLabel })),
];

export interface NewSessionCategoryGroup {
  readonly categoryId: NewSessionCategoryId;
  readonly heading: string;
  readonly subtitle: string;
  readonly platform: 'PS4' | 'PS5' | 'PC';
  readonly maxPlayers: number;
  readonly setups: readonly SetupCapacityRule[];
}

export interface NewSessionPlayerGroup {
  readonly playerCapacity: number;
  readonly heading: string;
  readonly subtitle: string;
  readonly setups: readonly SetupCapacityRule[];
}

/**
 * Resolves a physical setup to one of the 6 authoritative New Session categories
 * using its live/registry setupTypeId first, with safe fallback to category/tier metadata.
 */
export function resolveNewSessionCategoryId(
  setup: Pick<SetupCapacityRule, 'id' | 'name' | 'category'>,
  stationMeta?: Pick<PhysicalStationInfo, 'setupTypeId' | 'tier' | 'category'>,
): NewSessionCategoryId {
  const cleanId = setup.id.trim().toLowerCase();
  const upperName = setup.name.trim().toUpperCase();

  // Authoritative physical overrides so stale backend setup_type_id values
  // (e.g. legacy tv50_ps5 on 32-ps4-d) can never place 50 C PS4 under 50-inch PS5.
  if (cleanId === '32-ps4-d' || upperName === '50 C PS4' || setup.category === '50_ps4') {
    return '50_ps4';
  }
  if (cleanId === '32-ps4-a' || cleanId === '32-ps4-b' || cleanId === '32-ps4-c' || setup.category === '32_ps4') {
    return '32_ps4';
  }
  if (cleanId === '50-ps5-a' || cleanId === '50-ps5-b' || setup.category === '50_ps5') {
    return '50_ps5';
  }
  if (cleanId === '65-ps5-a' || cleanId === '65-ps5-b' || setup.category === '65_ps5') {
    return '65_ps5';
  }

  const typeId = stationMeta?.setupTypeId;
  if (typeId === 'tv32_ps4') return '32_ps4';
  if (typeId === 'tv50_ps4') return '50_ps4';
  if (typeId === 'tv50_ps5') return '50_ps5';
  if (typeId === 'tv65_ps5') return '65_ps5';
  if (typeId === 'pc_pro') return 'pc_pro';
  if (typeId === 'pc_reg') return 'pc_reg';

  const tier = stationMeta?.tier?.toUpperCase();
  if (tier === 'PRO') return 'pc_pro';
  if (tier === 'REG') return 'pc_reg';

  if (upperName.startsWith('PRO PC')) return 'pc_pro';
  return 'pc_reg';
}

export function formatCategoryGroupSubtitle(maxPlayers: number, setupCount: number): string {
  const safeMax = Math.max(1, Math.trunc(maxPlayers || 1));
  const capacityText = safeMax === 1 ? 'Max 1 player' : `Max ${safeMax} players`;
  const countText = setupCount === 1 ? '1 setup' : `${setupCount} setups`;
  return `${countText} · ${capacityText}${setupCount > 1 ? ' each' : ''}`;
}

/**
 * Distributes physical stations into the 6 clearly separated categories in fixed order.
 * Every setup appears exactly once and empty categories are omitted when filtered.
 */
export function groupSetupsByCategory(
  setups: readonly SetupCapacityRule[],
  stationMetaById?: Readonly<Record<string, PhysicalStationInfo | undefined>>,
): NewSessionCategoryGroup[] {
  const buckets = new Map<NewSessionCategoryId, SetupCapacityRule[]>();
  const seenIds = new Set<string>();

  for (const setup of setups) {
    if (!setup || seenIds.has(setup.id)) continue;
    seenIds.add(setup.id);

    const categoryId = resolveNewSessionCategoryId(setup, stationMetaById?.[setup.id]);
    const existing = buckets.get(categoryId);
    if (existing) {
      existing.push(setup);
    } else {
      buckets.set(categoryId, [setup]);
    }
  }

  const groups: NewSessionCategoryGroup[] = [];
  for (const def of NEW_SESSION_CATEGORY_ORDER) {
    const items = buckets.get(def.id);
    if (!items || items.length === 0) continue;
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const maxPlayers = Math.max(...items.map((item) => Math.max(1, Math.trunc(item.maxPlayers || 1))));
    groups.push({
      categoryId: def.id,
      heading: def.heading,
      subtitle: formatCategoryGroupSubtitle(maxPlayers, items.length),
      platform: def.platform,
      maxPlayers,
      setups: items,
    });
  }

  return groups;
}

/**
 * Resolves supported player counts for a setup directly from station `allowedPlayerCounts`
 * when available, falling back to `1..maxPlayers`.
 */
export function resolveAllowedPlayerOptions(
  maxPlayers: number,
  allowedPlayerCounts?: readonly number[],
): number[] {
  if (Array.isArray(allowedPlayerCounts) && allowedPlayerCounts.length > 0) {
    const cleaned = Array.from(
      new Set(
        allowedPlayerCounts
          .map((count) => Math.trunc(count))
          .filter((count) => Number.isFinite(count) && count >= 1 && count <= Math.max(1, Math.trunc(maxPlayers || 1))),
      ),
    ).sort((a, b) => a - b);
    if (cleaned.length > 0) return cleaned;
  }
  return getSupportedPlayerOptions(maxPlayers);
}

export function formatPlayerGroupHeading(playerCount: number): string {
  const safeCount = Math.max(1, Math.trunc(playerCount));
  return safeCount === 1 ? '1 PERSON' : `${safeCount} PERSONS`;
}

export function formatPlayerGroupSubtitle(playerCount: number): string {
  const safeCount = Math.max(1, Math.trunc(playerCount));
  return safeCount === 1
    ? 'Single-player setups · 1P capacity'
    : `Multi-player setups · 1 to ${safeCount}P capacity`;
}

/**
 * Dynamically groups physical stations by their actual hardware maxPlayers capacity
 * (sorted ascending). Never hardcodes player tiers or produces empty groups.
 */
export function groupSetupsByPlayerCapacity(
  setups: readonly SetupCapacityRule[],
): NewSessionPlayerGroup[] {
  const buckets = new Map<number, SetupCapacityRule[]>();

  for (const setup of setups) {
    if (!setup || !Number.isFinite(setup.maxPlayers)) continue;
    const cap = Math.max(1, Math.trunc(setup.maxPlayers));
    const existing = buckets.get(cap);
    if (existing) {
      existing.push(setup);
    } else {
      buckets.set(cap, [setup]);
    }
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .map(([playerCapacity, groupSetups]) => ({
      playerCapacity,
      heading: formatPlayerGroupHeading(playerCapacity),
      subtitle: formatPlayerGroupSubtitle(playerCapacity),
      setups: groupSetups,
    }));
}

/**
 * Formats a compact uppercase station code (for Source Code Pro badge display)
 * directly from the physical station's real name.
 */
export function formatStationShortCode(setup: Pick<SetupCapacityRule, 'id' | 'name'>): string {
  const name = setup.name.trim().toUpperCase();
  if (name.startsWith('PRO PC ')) {
    return `PRO-${name.slice('PRO PC '.length).trim()}`;
  }
  if (name.startsWith('PC ')) {
    return `PC-${name.slice('PC '.length).trim()}`;
  }
  const tokens = name.split(/\s+/);
  if (tokens.length >= 2) {
    return `${tokens[0]}-${tokens[1]}`;
  }
  return setup.id.toUpperCase();
}

/**
 * Splits a formatted 12-hour clock string like "09:45 AM" into
 * prominent numeric time ("09:45") and meridiem ("AM") for crisp visual hierarchy.
 */
export function splitFormattedClockTime(formatted: string): {
  timePart: string;
  periodPart: string;
} {
  const trimmed = String(formatted || '').trim();
  const match = trimmed.match(/^(.+?)\s+(AM|PM)$/i);
  if (!match) {
    return { timePart: trimmed, periodPart: '' };
  }
  return {
    timePart: match[1].trim(),
    periodPart: match[2].toUpperCase(),
  };
}

/**
 * Computes supported player count options (1..maxPlayers) strictly honoring
 * the station's real hardware capacity.
 */
export function getSupportedPlayerOptions(maxPlayers: number): number[] {
  const safeMax = Math.max(1, Math.trunc(maxPlayers || 1));
  return Array.from({ length: safeMax }, (_, idx) => idx + 1);
}
