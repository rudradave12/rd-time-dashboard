import {
  POS_PRICING_RULES,
  POS_SETUPS,
  buildDefaultDurationOptionsForRule,
  isTwoHourDurationAllowedForCategory,
  type PosBillCreateLineInput,
  type PosBillItem,
  type PosPlatform,
  type PosPricingRule,
  type PosSetup,
  type PosSetupCategory,
} from '@rd-dashboard/shared';

export type PosGamingDurationMinutes = number;

export const POS_GAMING_DURATIONS: readonly PosGamingDurationMinutes[] = [30, 60, 120];

const GAMING_CATEGORY_META: ReadonlyArray<{
  readonly category: PosSetupCategory;
  readonly label: string;
  readonly shortLabel: string;
  readonly order: number;
}> = [
  { category: '32_ps4', label: '32-inch PS4', shortLabel: '32" PS4', order: 1 },
  { category: '50_ps4', label: '50-inch PS4', shortLabel: '50" PS4', order: 2 },
  { category: '50_ps5', label: '50-inch PS5', shortLabel: '50" PS5', order: 3 },
  { category: '65_ps5', label: '65-inch PS5', shortLabel: '65" PS5', order: 4 },
  { category: 'regular_pc', label: 'Regular PC', shortLabel: 'Regular PC', order: 5 },
  { category: 'pro_pc', label: 'Pro PC', shortLabel: 'Pro PC', order: 6 },
];

export interface PosGamingVariantDef {
  readonly setupId: string;
  readonly label: string;
  readonly shortLabel: string;
}

export const POS_GAMING_VARIANT_MODELS: Readonly<Partial<Record<PosSetupCategory, readonly PosGamingVariantDef[]>>> = {
  '50_ps4': [
    { setupId: '50-C', label: '50 C PS4', shortLabel: '50 C PS4' },
  ],
  '50_ps5': [
    { setupId: '50-A', label: '50 A PS5', shortLabel: '50 A PS5' },
    { setupId: '50-B', label: '50 B PS5', shortLabel: '50 B PS5' },
  ],
  '65_ps5': [
    { setupId: '65-A', label: '65 A PS5', shortLabel: '65 A PS5' },
    { setupId: '65-B', label: '65 B PS5', shortLabel: '65 B PS5' },
  ],
};

const ALL_VARIANT_DEFS_BY_ID: ReadonlyMap<string, PosGamingVariantDef> = new Map(
  Object.values(POS_GAMING_VARIANT_MODELS)
    .flat()
    .filter((v): v is PosGamingVariantDef => Boolean(v))
    .map((v) => [v.setupId.toLowerCase(), v]),
);

const VARIANT_STATION_ALIAS_TO_SETUP_ID: Readonly<Record<string, string>> = {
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
};

export function getPosGamingVariantTabsForCategory(
  category: PosSetupCategory,
): readonly PosGamingVariantDef[] {
  return POS_GAMING_VARIANT_MODELS[category] ?? [];
}

export function resolvePosGamingVariantLabel(
  setupIdOrCode: string | null | undefined,
  category?: PosSetupCategory | null,
): string | null {
  const clean = typeof setupIdOrCode === 'string' ? setupIdOrCode.trim().toLowerCase() : '';
  if (!clean) return null;
  const canonicalId = VARIANT_STATION_ALIAS_TO_SETUP_ID[clean] ?? setupIdOrCode!.trim();
  const hit = ALL_VARIANT_DEFS_BY_ID.get(canonicalId.toLowerCase());
  if (hit) {
    if (!category || (POS_GAMING_VARIANT_MODELS[category] ?? []).some((v) => v.setupId === hit.setupId)) {
      return hit.label;
    }
  }
  return null;
}

export interface PosGamingProductSku {
  readonly sku: string;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly shortCategoryLabel: string;
  readonly canonicalSetupId: string;
  readonly modelId: string | null;
  readonly modelLabel: string | null;
  readonly platform: PosPlatform;
  readonly playerCount: number;
  readonly durationMinutes: PosGamingDurationMinutes;
  readonly durationLabel: string;
  readonly playerLabel: string;
  readonly unitPriceInr: number;
  readonly sortOrder: number;
  readonly searchKeywords: string;
}

export interface ParsedPosGamingProductSku {
  readonly category: PosSetupCategory;
  readonly setupId?: string;
  readonly playerCount: number;
  readonly durationMinutes: number;
}

export function formatPosGamingDurationLabel(minutes: number): string {
  const safe = Math.max(1, Math.trunc(minutes));
  if (safe === 30) return '30 Minutes';
  if (safe === 60) return '1 Hour';
  if (safe % 60 === 0) {
    const hrs = safe / 60;
    return hrs === 1 ? '1 Hour' : `${hrs} Hours`;
  }
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins} Minutes`;
}

export function formatPosGamingDurationCompact(minutes: number): string {
  const safe = Math.max(1, Math.trunc(minutes));
  if (safe === 30) return '30m';
  if (safe % 60 === 0) return `${safe / 60}h`;
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export function formatPosGamingPlayerLabel(playerCount: number): string {
  const safe = Math.max(1, Math.trunc(playerCount));
  return safe === 1 ? '1 Person' : `${safe} Persons`;
}

export function buildPosGamingProductSkuId(
  category: PosSetupCategory,
  playerCount: number,
  durationMinutes: number,
  setupId?: string | null,
): string {
  const variants = POS_GAMING_VARIANT_MODELS[category];
  if (variants && variants.length > 0 && setupId) {
    const normalizedId = setupId.trim().toLowerCase();
    const matched = variants.find((v) => v.setupId.toLowerCase() === normalizedId);
    const segment = matched ? matched.setupId.toLowerCase() : normalizedId;
    if (segment) {
      return `${category}::${segment}::${Math.trunc(playerCount)}p::${Math.trunc(durationMinutes)}m`;
    }
  }
  return `${category}::${Math.trunc(playerCount)}p::${Math.trunc(durationMinutes)}m`;
}

export function parsePosGamingProductSkuId(sku: string | null | undefined): ParsedPosGamingProductSku | null {
  if (typeof sku !== 'string') return null;
  const trimmed = sku.trim();
  const validCategories: readonly PosSetupCategory[] = [
    '32_ps4',
    '50_ps4',
    '50_ps5',
    '65_ps5',
    'regular_pc',
    'pro_pc',
  ];

  const match4 = /^([a-z0-9_]+)::([a-z0-9_-]+)::([1-9][0-9]*)p::([1-9][0-9]*)m$/i.exec(trimmed);
  if (match4) {
    const category = match4[1].toLowerCase() as PosSetupCategory;
    if (!validCategories.includes(category)) return null;
    const rawSetup = match4[2].toLowerCase();
    const canonicalVariant = ALL_VARIANT_DEFS_BY_ID.get(rawSetup);
    const setupId = canonicalVariant ? canonicalVariant.setupId : match4[2].toUpperCase();
    const playerCount = Number.parseInt(match4[3], 10);
    const durationMinutes = Number.parseInt(match4[4], 10);
    if (!Number.isSafeInteger(playerCount) || !Number.isSafeInteger(durationMinutes)) return null;
    return { category, setupId, playerCount, durationMinutes };
  }

  const match3 = /^([a-z0-9_]+)::([1-9][0-9]*)p::([1-9][0-9]*)m$/i.exec(trimmed);
  if (!match3) return null;
  const category = match3[1].toLowerCase() as PosSetupCategory;
  if (!validCategories.includes(category)) return null;
  const playerCount = Number.parseInt(match3[2], 10);
  const durationMinutes = Number.parseInt(match3[3], 10);
  if (!Number.isSafeInteger(playerCount) || !Number.isSafeInteger(durationMinutes)) return null;
  return { category, playerCount, durationMinutes };
}

/**
 * Resolves the canonical active hardware setup ID for a gaming category.
 * Used cleanly under the hood to satisfy relational `pos_bill_items.setup_id` FK
 * without requiring staff to toggle physical console/PC IDs inside POS cards.
 */
export function resolveCanonicalSetupForCategory(
  category: PosSetupCategory,
  setups: readonly PosSetup[] = POS_SETUPS,
): PosSetup | null {
  const matching = setups
    .filter((s) => s.category === category)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  return matching[0] ?? null;
}

/**
 * Builds the authoritative text-only orderable gaming product catalog from live
 * setups and pricing rules.
 *
 * Rules enforced:
 * - Variant-scoped parent categories (`50_ps4`, `50_ps5`, `65_ps5`) generate separate
 *   model-specific product menus (`50-C`, `50-A`, `50-B`, `65-A`, `65-B`) without ever
 *   inventing `50 A PS4` or `50 B PS4` or duplicating physical setup rows.
 * - Only combinations supported by active setup capacity & active pricing rules exist.
 * - Never invents 2P for 32_ps4, regular_pc, or pro_pc.
 * - Prices strictly come from configured pricing rules (`extensionRate30mInr`, `hourlyRateInr`, `twoHourRateInr`).
 */
export function buildPosGamingProductCatalog(
  setups: readonly PosSetup[] = POS_SETUPS,
  rules: readonly PosPricingRule[] = POS_PRICING_RULES,
): PosGamingProductSku[] {
  const products: PosGamingProductSku[] = [];
  let sortCounter = 1;

  for (const meta of GAMING_CATEGORY_META) {
    const categorySetups = setups
      .filter((s) => s.category === meta.category)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
    if (categorySetups.length === 0) continue;

    const variantDefs = POS_GAMING_VARIANT_MODELS[meta.category];

    const pushModelProducts = (
      targetSetup: PosSetup,
      modelId: string | null,
      modelLabel: string | null,
    ) => {
      const maxPlayers = targetSetup.maxPlayers;
      const categoryLabel = targetSetup.categoryLabel || meta.label;
      const rulesByPlayers = new Map<number, PosPricingRule>();

      // First prefer setup-specific rules (explicit setupId match, active or inactive)
      if (modelId) {
        for (const rule of rules) {
          if (rule.category !== meta.category) continue;
          if (!rule.setupId || rule.setupId.toLowerCase() !== modelId.toLowerCase()) continue;
          if (!Number.isSafeInteger(rule.playerCount) || rule.playerCount < 1 || rule.playerCount > maxPlayers) {
            continue;
          }
          if (!rulesByPlayers.has(rule.playerCount)) {
            rulesByPlayers.set(rule.playerCount, rule);
          }
        }
      }

      // Fallback to category-level rules only for player counts with no setup-specific rule
      for (const rule of rules) {
        if (rule.category !== meta.category) continue;
        if (rule.setupId && modelId && rule.setupId.toLowerCase() !== modelId.toLowerCase()) continue;
        if (!Number.isSafeInteger(rule.playerCount) || rule.playerCount < 1 || rule.playerCount > maxPlayers) {
          continue;
        }
        if (!rulesByPlayers.has(rule.playerCount)) {
          rulesByPlayers.set(rule.playerCount, rule);
        }
      }

      const sortedPlayerCounts = Array.from(rulesByPlayers.keys()).sort((a, b) => a - b);
      for (const playerCount of sortedPlayerCounts) {
        const rule = rulesByPlayers.get(playerCount)!;
        if (rule.isActive === false) continue;

        const playerLabel = formatPosGamingPlayerLabel(playerCount);
        const allowTwoHour = isTwoHourDurationAllowedForCategory(meta.category);
        const activeDurationOptions = (
          Array.isArray(rule.durationOptions)
            ? rule.durationOptions
            : buildDefaultDurationOptionsForRule(meta.category, {
                extensionRate30mInr: rule.extensionRate30mInr,
                hourlyRateInr: rule.hourlyRateInr,
                twoHourRateInr: allowTwoHour ? rule.twoHourRateInr : undefined,
              })
        )
          .filter(
            (opt) =>
              opt.isActive !== false &&
              Number.isSafeInteger(opt.durationMinutes) &&
              opt.durationMinutes > 0 &&
              (allowTwoHour || opt.durationMinutes !== 120),
          )
          .sort((a, b) => a.durationMinutes - b.durationMinutes || a.sortOrder - b.sortOrder);

        for (const durOpt of activeDurationOptions) {
          const durationMinutes = durOpt.durationMinutes;
          const unitPriceInr = durOpt.priceInr;

          if (!Number.isSafeInteger(unitPriceInr) || unitPriceInr < 0) continue;

          const durationLabel = durOpt.label.trim() || formatPosGamingDurationLabel(durationMinutes);
          const sku = buildPosGamingProductSkuId(meta.category, playerCount, durationMinutes, modelId);
          const compactDur = formatPosGamingDurationCompact(durationMinutes);
          const searchKeywords = [
            categoryLabel,
            meta.shortLabel,
            modelLabel ?? '',
            modelId ?? '',
            targetSetup.code,
            targetSetup.platform,
            durationLabel,
            compactDur,
            `${durationMinutes} min`,
            `${durationMinutes} minutes`,
            playerLabel,
            `${playerCount}p`,
            `${playerCount} player`,
            `${playerCount} players`,
            String(unitPriceInr),
            `₹${unitPriceInr}`,
            unitPriceInr === 0 ? 'free complimentary' : '',
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

          products.push({
            sku,
            category: meta.category,
            categoryLabel,
            shortCategoryLabel: meta.shortLabel,
            canonicalSetupId: targetSetup.id,
            modelId,
            modelLabel,
            platform: targetSetup.platform,
            playerCount,
            durationMinutes,
            durationLabel,
            playerLabel,
            unitPriceInr,
            sortOrder: sortCounter++,
            searchKeywords,
          });
        }
      }
    };

    if (variantDefs && variantDefs.length > 0) {
      for (const variant of variantDefs) {
        const variantSetup = categorySetups.find(
          (s) => s.id.toLowerCase() === variant.setupId.toLowerCase()
            || s.code.toLowerCase() === variant.setupId.toLowerCase(),
        );
        if (!variantSetup) continue;
        pushModelProducts(variantSetup, variant.setupId, variant.label);
      }
    } else {
      pushModelProducts(categorySetups[0], null, null);
    }
  }

  return products;
}

export function getPosGamingProductsForCategory(
  products: readonly PosGamingProductSku[],
  category: PosSetupCategory,
  setupId?: string | null,
): PosGamingProductSku[] {
  const cleanSetup = typeof setupId === 'string' && setupId.trim().length > 0
    ? setupId.trim().toLowerCase()
    : null;
  return products
    .filter((p) => {
      if (p.category !== category) return false;
      if (cleanSetup && p.modelId) {
        return p.modelId.toLowerCase() === cleanSetup;
      }
      return true;
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export interface PosGamingPlayerGroup<T extends Pick<PosGamingProductSku, 'playerCount' | 'playerLabel'> = PosGamingProductSku> {
  readonly playerCount: number;
  readonly playerLabel: string;
  readonly headingLabel: string;
  readonly products: readonly T[];
}

export function formatPosGamingPlayerHeading(playerCount: number): string {
  return formatPosGamingPlayerLabel(playerCount).toUpperCase();
}

export function groupPosGamingProductsByPlayerCount<
  T extends Pick<PosGamingProductSku, 'playerCount' | 'playerLabel'>,
>(products: readonly T[]): PosGamingPlayerGroup<T>[] {
  const byPlayerCount = new Map<number, T[]>();

  for (const product of products) {
    const safePlayer = Math.max(1, Math.trunc(product.playerCount));
    const list = byPlayerCount.get(safePlayer);
    if (list) {
      list.push(product);
    } else {
      byPlayerCount.set(safePlayer, [product]);
    }
  }

  return Array.from(byPlayerCount.entries())
    .sort(([a], [b]) => a - b)
    .map(([playerCount, groupProducts]) => ({
      playerCount,
      playerLabel: formatPosGamingPlayerLabel(playerCount),
      headingLabel: formatPosGamingPlayerHeading(playerCount),
      products: groupProducts,
    }));
}

export function filterPosGamingProductsByQuery(
  products: readonly PosGamingProductSku[],
  searchQuery: string,
): PosGamingProductSku[] {
  const clean = searchQuery.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return [...products];

  const phraseMatches = products.filter((p) => {
    const orderedFields = [
      p.modelLabel ?? '',
      p.modelId ?? '',
      p.categoryLabel,
      p.shortCategoryLabel,
      p.platform,
      p.durationLabel,
      formatPosGamingDurationCompact(p.durationMinutes),
      p.playerLabel,
      `${p.playerCount}p`,
      `₹${p.unitPriceInr}`,
    ]
      .filter(Boolean)
      .join(' | ')
      .toLowerCase();
    return orderedFields.includes(clean);
  });

  if (phraseMatches.length > 0) {
    return phraseMatches;
  }

  const tokens = clean.split(' ').filter(Boolean);
  return products.filter((p) => tokens.every((token) => p.searchKeywords.includes(token)));
}

export function convertGamingProductQuantitiesToBillLines(
  selectedQuantities: Readonly<Record<string, number>>,
  products: readonly PosGamingProductSku[],
): PosBillCreateLineInput[] {
  const lines: PosBillCreateLineInput[] = [];
  for (const product of products) {
    const rawQty = selectedQuantities[product.sku] ?? 0;
    const quantity = Number.isFinite(rawQty) ? Math.trunc(rawQty) : 0;
    if (quantity <= 0) continue;
    lines.push({
      setupId: product.canonicalSetupId,
      category: product.category,
      productSku: product.sku,
      playerCount: product.playerCount,
      initialHours: product.durationMinutes < 60 ? 0 : Math.trunc(product.durationMinutes / 60),
      durationMinutes: product.durationMinutes,
      quantity,
      extensionCount: 0,
    });
  }
  return lines;
}

/**
 * Reconstructs quantity-based SKU selection map from existing bill items
 * (used when editing/correcting saved SKU bills).
 */
export function extractGamingQuantitiesFromBillItems(
  items: readonly PosBillItem[],
  products: readonly PosGamingProductSku[],
): Record<string, number> {
  const result: Record<string, number> = {};
  const validSkus = new Set(products.map((p) => p.sku));

  for (const item of items) {
    const qty = Math.max(1, Math.trunc(item.quantity ?? 1));
    if (item.productSku && validSkus.has(item.productSku)) {
      result[item.productSku] = (result[item.productSku] ?? 0) + qty;
      continue;
    }
    const inferredDur = item.durationMinutes ?? item.initialDurationMinutes;
    const variantCandidate = buildPosGamingProductSkuId(
      item.categorySnapshot,
      item.playerCount,
      inferredDur,
      item.setupId,
    );
    if (validSkus.has(variantCandidate) && item.extensionCount === 0) {
      result[variantCandidate] = (result[variantCandidate] ?? 0) + qty;
      continue;
    }
    const legacyCandidate = buildPosGamingProductSkuId(
      item.categorySnapshot,
      item.playerCount,
      inferredDur,
    );
    if (validSkus.has(legacyCandidate) && item.extensionCount === 0) {
      result[legacyCandidate] = (result[legacyCandidate] ?? 0) + qty;
    }
  }

  return result;
}

export function isQuantitySkuBillItem(
  item: Pick<PosBillItem, 'productSku' | 'durationMinutes' | 'quantity'>,
): boolean {
  return Boolean(item.productSku) || (item.durationMinutes != null && item.durationMinutes > 0);
}

/**
 * Resolves the authoritative display label for a bill line item, returning the exact
 * model variant name (e.g. `65 A PS5`, `65 B PS5`, `50 A PS5`, `50 B PS5`, `50 C PS4`)
 * for variant setups so A & B are never collapsed on bills or receipts.
 */
export function resolvePosBillItemDisplayLabel(
  item: Pick<
    PosBillItem,
    'productSku' | 'setupId' | 'setupCodeSnapshot' | 'categorySnapshot' | 'categoryLabelSnapshot'
  >,
): string {
  const parsed = parsePosGamingProductSkuId(item.productSku);
  if (parsed?.setupId) {
    const fromSku = resolvePosGamingVariantLabel(parsed.setupId, parsed.category);
    if (fromSku) return fromSku;
  }
  const fromSetup =
    resolvePosGamingVariantLabel(item.setupCodeSnapshot, item.categorySnapshot)
    ?? resolvePosGamingVariantLabel(item.setupId, item.categorySnapshot);
  if (fromSetup) return fromSetup;
  return item.categoryLabelSnapshot;
}

/**
 * Formats a bill's gaming item cleanly for summaries, cards, modals, and receipts.
 * Supports both new quantity-based SKU items and historical setup-instance bills.
 */
export function formatPosBillGamingItemTitle(
  item: Pick<
    PosBillItem,
    | 'productSku'
    | 'durationMinutes'
    | 'quantity'
    | 'setupId'
    | 'setupCodeSnapshot'
    | 'categorySnapshot'
    | 'categoryLabelSnapshot'
    | 'setupNameSnapshot'
    | 'playerCount'
    | 'initialHours'
    | 'extensionCount'
  >,
): string {
  if (isQuantitySkuBillItem(item)) {
    const durMins = item.durationMinutes ?? 60;
    const displayName = resolvePosBillItemDisplayLabel(item);
    return `${displayName} · ${formatPosGamingDurationLabel(durMins)} · ${formatPosGamingPlayerLabel(item.playerCount)}`;
  }
  const ext = item.extensionCount > 0 ? `+${item.extensionCount * 30}m` : '';
  return `${item.setupNameSnapshot} (${item.categoryLabelSnapshot}) · ${item.playerCount}P · ${item.initialHours}h${ext}`;
}

export function formatPosBillGamingItemPricingMeta(
  item: Pick<
    PosBillItem,
    | 'productSku'
    | 'durationMinutes'
    | 'quantity'
    | 'unitPriceSnapshotInr'
    | 'initialDurationMinutes'
    | 'hourlyRateSnapshotInr'
    | 'initialAmountInr'
    | 'extensionCount'
    | 'extensionRate30mSnapshotInr'
    | 'extensionAmountInr'
    | 'lineTotalInr'
  >,
): string {
  if (isQuantitySkuBillItem(item)) {
    const qty = Math.max(1, Math.trunc(item.quantity ?? 1));
    const unitPrice =
      typeof item.unitPriceSnapshotInr === 'number' &&
      Number.isInteger(item.unitPriceSnapshotInr) &&
      item.unitPriceSnapshotInr >= 0
        ? item.unitPriceSnapshotInr
        : Math.round(item.lineTotalInr / qty);
    return `${qty} × ₹${unitPrice} = ₹${item.lineTotalInr}`;
  }
  const baseText = `${formatPosGamingDurationCompact(item.initialDurationMinutes)} @ ₹${item.hourlyRateSnapshotInr}/hr`;
  if (item.extensionCount > 0) {
    return `${baseText} + ${item.extensionCount}×30m Ext = ₹${item.lineTotalInr}`;
  }
  return `${baseText} = ₹${item.lineTotalInr}`;
}
