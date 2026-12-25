import type { PosBill, PosFoodItem, PosSetup, PosSetupCategory } from '@rd-dashboard/shared';
import { getIstDateIsoFromMs } from './posAllBillsModel.ts';

export type PosSidebarCategoryId =
  | 'all'
  | PosSetupCategory
  | 'food_items'
  | 'milkshakes_beverages';

export type PosSidebarCategoryKind = 'ALL' | 'GAMING' | 'FOOD';

export interface PosSidebarCategoryDef {
  readonly id: PosSidebarCategoryId;
  readonly label: string;
  readonly shortLabel: string;
  readonly kind: PosSidebarCategoryKind;
  readonly setupCategory?: PosSetupCategory;
}

export interface PosSidebarCategorySummary extends PosSidebarCategoryDef {
  readonly totalItemCount: number;
  readonly selectedCount: number;
}

export interface PosAllGamingGroup {
  readonly categoryId: PosSetupCategory;
  readonly label: string;
  readonly setups: readonly PosSetup[];
}

export interface PosAllCategorySections {
  readonly gamingGroups: readonly PosAllGamingGroup[];
  readonly totalGamingCount: number;
  readonly foodItems: readonly PosFoodItem[];
  readonly beverages: readonly PosFoodItem[];
}

/**
 * Locked 9 POS Categories (strictly no invented promotional or duplicate groups).
 * Order matches counter billing ergonomics:
 * 1. All -> 2-7. Consoles & PCs -> 8. Food Items -> 9. Milkshakes & Beverages.
 */
export const LOCKED_POS_CATEGORIES: readonly PosSidebarCategoryDef[] = [
  {
    id: 'all',
    label: 'All',
    shortLabel: 'All',
    kind: 'ALL',
  },
  {
    id: '32_ps4',
    label: '32-inch PS4',
    shortLabel: '32" PS4',
    kind: 'GAMING',
    setupCategory: '32_ps4',
  },
  {
    id: '50_ps4',
    label: '50-inch PS4',
    shortLabel: '50" PS4',
    kind: 'GAMING',
    setupCategory: '50_ps4',
  },
  {
    id: '50_ps5',
    label: '50-inch PS5',
    shortLabel: '50" PS5',
    kind: 'GAMING',
    setupCategory: '50_ps5',
  },
  {
    id: '65_ps5',
    label: '65-inch PS5',
    shortLabel: '65" PS5',
    kind: 'GAMING',
    setupCategory: '65_ps5',
  },
  {
    id: 'regular_pc',
    label: 'Regular PC',
    shortLabel: 'Regular PC',
    kind: 'GAMING',
    setupCategory: 'regular_pc',
  },
  {
    id: 'pro_pc',
    label: 'Pro PC',
    shortLabel: 'Pro PC',
    kind: 'GAMING',
    setupCategory: 'pro_pc',
  },
  {
    id: 'food_items',
    label: 'Food Items',
    shortLabel: 'Food',
    kind: 'FOOD',
  },
  {
    id: 'milkshakes_beverages',
    label: 'Milkshakes & Beverages',
    shortLabel: 'Drinks',
    kind: 'FOOD',
  },
] as const;

export const DEFAULT_POS_SIDEBAR_CATEGORY: PosSidebarCategoryId = 'all';
export const MIN_POS_INITIAL_HOURS = 1;
export const MAX_POS_INITIAL_HOURS = 5;

const BEVERAGE_CATEGORY_KEYWORDS = [
  'beverage',
  'beverages',
  'milkshake',
  'milkshakes',
  'shake',
  'shakes',
  'drink',
  'drinks',
  'coffee',
  'tea',
  'juice',
  'cooler',
  'coolers',
  'mocktail',
  'soda',
  'energy',
];

const BEVERAGE_NAME_KEYWORDS = [
  'milkshake',
  'shake',
  'coffee',
  'cold coffee',
  'iced tea',
  'lemon tea',
  'chai',
  'tea',
  'red bull',
  'redbull',
  'monster',
  'sting',
  'coke',
  'cola',
  'pepsi',
  'sprite',
  'thums up',
  'fanta',
  'mojito',
  'soda',
  'juice',
  'lassi',
  'cooler',
  'smoothie',
  'frappe',
  'water',
  'mineral water',
  'boba',
  'ice tea',
  'cold drink',
  'soft drink',
];

export function clampPosInitialHours(hours: number): number {
  if (!Number.isFinite(hours)) return MIN_POS_INITIAL_HOURS;
  return Math.max(MIN_POS_INITIAL_HOURS, Math.min(MAX_POS_INITIAL_HOURS, Math.trunc(hours)));
}

/**
 * Classifies a Food Menu Manager item strictly into either:
 * - 'milkshakes_beverages' (beverages, shakes, coffees, cold drinks, energy drinks)
 * - 'food_items' (all regular food items, snacks, combos, and food add-ons)
 *
 * Add-on items (itemType === 'ADD_ON') always remain in 'food_items' unless explicitly named a drink add-on.
 * Every active food item belongs to EXACTLY one bucket (zero duplicates, zero dropped items).
 */
export function classifyPosFoodBucket(
  item: Pick<PosFoodItem, 'name' | 'category' | 'categoryId' | 'categoryName' | 'categoryLabel' | 'itemType'>,
): 'food_items' | 'milkshakes_beverages' {
  if (item.itemType === 'ADD_ON') {
    return 'food_items';
  }

  const categoryText = `${item.categoryName ?? ''} ${item.categoryLabel ?? ''} ${item.category ?? ''} ${item.categoryId ?? ''}`
    .trim()
    .toLowerCase();

  if (BEVERAGE_CATEGORY_KEYWORDS.some((kw) => categoryText.includes(kw))) {
    return 'milkshakes_beverages';
  }

  const nameText = (item.name ?? '').trim().toLowerCase();
  if (BEVERAGE_NAME_KEYWORDS.some((kw) => nameText.includes(kw))) {
    return 'milkshakes_beverages';
  }

  return 'food_items';
}

export function getSetupsForPosCategory(
  setups: readonly PosSetup[],
  categoryId: PosSidebarCategoryId,
): PosSetup[] {
  const def = LOCKED_POS_CATEGORIES.find((c) => c.id === categoryId);
  if (!def || def.kind !== 'GAMING' || !def.setupCategory) return [];
  return setups
    .filter((s) => s.category === def.setupCategory)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
}

export function getFoodItemsForPosCategory(
  foodItems: readonly PosFoodItem[],
  categoryId: PosSidebarCategoryId,
): PosFoodItem[] {
  if (categoryId !== 'food_items' && categoryId !== 'milkshakes_beverages') return [];
  return foodItems
    .filter((item) => item.isActive !== false && item.categoryIsActive !== false)
    .filter((item) => classifyPosFoodBucket(item) === categoryId)
    .sort((a, b) => {
      // Keep regular food items ahead of add-ons within Food Items
      const aAdd = a.itemType === 'ADD_ON' ? 1 : 0;
      const bAdd = b.itemType === 'ADD_ON' ? 1 : 0;
      if (aAdd !== bAdd) return aAdd - bAdd;
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name);
    });
}

/**
 * Builds the grouped sections for the "All" category with zero duplicate setups or food items.
 * Preserves physical station separation (e.g. 50-C in 50-inch PS4 vs 50-A/50-B in 50-inch PS5).
 */
export function buildPosAllCategorySections(
  setups: readonly PosSetup[],
  foodItems: readonly PosFoodItem[],
  searchQuery: string = '',
): PosAllCategorySections {
  const q = searchQuery.trim().toLowerCase();
  const seenSetupIds = new Set<string>();
  const gamingGroups: PosAllGamingGroup[] = [];
  let totalGamingCount = 0;

  for (const def of LOCKED_POS_CATEGORIES) {
    if (def.kind !== 'GAMING' || !def.setupCategory) continue;
    const catSetups = getSetupsForPosCategory(setups, def.id).filter((setup) => {
      if (seenSetupIds.has(setup.id)) return false;
      if (
        q &&
        !`${setup.code} ${setup.name} ${setup.categoryLabel} ${def.label} ${setup.platform}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      seenSetupIds.add(setup.id);
      return true;
    });
    if (catSetups.length > 0) {
      gamingGroups.push({
        categoryId: def.setupCategory,
        label: def.label,
        setups: catSetups,
      });
      totalGamingCount += catSetups.length;
    }
  }

  const filterFoodByQuery = (items: readonly PosFoodItem[]): PosFoodItem[] => {
    if (!q) return [...items];
    return items.filter((item) =>
      `${item.name} ${item.description ?? ''} ${item.categoryName ?? ''} ${item.categoryLabel ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  };

  const regularFood = filterFoodByQuery(getFoodItemsForPosCategory(foodItems, 'food_items'));
  const beverages = filterFoodByQuery(getFoodItemsForPosCategory(foodItems, 'milkshakes_beverages'));

  return {
    gamingGroups,
    totalGamingCount,
    foodItems: regularFood,
    beverages,
  };
}

export function buildPosSidebarCategories(
  setups: readonly PosSetup[],
  foodItems: readonly PosFoodItem[],
  selectedSetupIds: ReadonlySet<string>,
  selectedFoodQuantities: Readonly<Record<string, number>>,
): PosSidebarCategorySummary[] {
  const activeFoods = foodItems.filter(
    (item) => item.isActive !== false && item.categoryIsActive !== false,
  );
  const totalSelectedSetups = setups.reduce(
    (sum, s) => sum + (selectedSetupIds.has(s.id) ? 1 : 0),
    0,
  );
  const totalSelectedFoods = activeFoods.reduce(
    (sum, item) => sum + Math.max(0, Math.trunc(selectedFoodQuantities[item.id] ?? 0)),
    0,
  );

  return LOCKED_POS_CATEGORIES.map((def) => {
    if (def.kind === 'ALL') {
      return {
        ...def,
        totalItemCount: setups.length + activeFoods.length,
        selectedCount: totalSelectedSetups + totalSelectedFoods,
      };
    }

    if (def.kind === 'GAMING' && def.setupCategory) {
      const catSetups = setups.filter((s) => s.category === def.setupCategory);
      const selectedCount = catSetups.reduce(
        (sum, s) => sum + (selectedSetupIds.has(s.id) ? 1 : 0),
        0,
      );
      return {
        ...def,
        totalItemCount: catSetups.length,
        selectedCount,
      };
    }

    const catFoods = activeFoods.filter((item) => classifyPosFoodBucket(item) === def.id);
    const selectedCount = catFoods.reduce(
      (sum, item) => sum + Math.max(0, Math.trunc(selectedFoodQuantities[item.id] ?? 0)),
      0,
    );
    return {
      ...def,
      totalItemCount: catFoods.length,
      selectedCount,
    };
  });
}

export interface GamingProductSkuSummaryLike {
  readonly sku: string;
  readonly category: PosSetupCategory;
  readonly modelId?: string | null;
  readonly modelLabel?: string | null;
  readonly searchKeywords?: string;
}

export interface PosAllGamingModelSubgroup<T extends GamingProductSkuSummaryLike = GamingProductSkuSummaryLike> {
  readonly modelId: string;
  readonly label: string;
  readonly products: readonly T[];
}

export interface PosAllGamingProductGroup<T extends GamingProductSkuSummaryLike = GamingProductSkuSummaryLike> {
  readonly categoryId: PosSetupCategory;
  readonly label: string;
  readonly products: readonly T[];
  readonly subgroups: readonly PosAllGamingModelSubgroup<T>[];
}

export interface PosAllProductCategorySections<T extends GamingProductSkuSummaryLike = GamingProductSkuSummaryLike> {
  readonly gamingGroups: readonly PosAllGamingProductGroup<T>[];
  readonly totalGamingCount: number;
  readonly foodItems: readonly PosFoodItem[];
  readonly beverages: readonly PosFoodItem[];
}

export function buildPosAllProductCategorySections<T extends GamingProductSkuSummaryLike>(
  gamingProducts: readonly T[],
  foodItems: readonly PosFoodItem[],
  searchQuery: string = '',
): PosAllProductCategorySections<T> {
  const q = searchQuery.trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const gamingGroups: PosAllGamingProductGroup<T>[] = [];
  let totalGamingCount = 0;

  for (const def of LOCKED_POS_CATEGORIES) {
    if (def.kind !== 'GAMING' || !def.setupCategory) continue;
    const catProducts = gamingProducts.filter((product) => {
      if (product.category !== def.setupCategory) return false;
      if (tokens.length === 0) return true;
      const haystack = `${product.searchKeywords ?? ''} ${product.modelLabel ?? ''} ${product.modelId ?? ''} ${def.label} ${product.sku}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
    if (catProducts.length > 0) {
      const subgroupMap = new Map<string, { label: string; products: T[] }>();
      for (const product of catProducts) {
        if (!product.modelId || !product.modelLabel) continue;
        const existing = subgroupMap.get(product.modelId);
        if (existing) {
          existing.products.push(product);
        } else {
          subgroupMap.set(product.modelId, {
            label: product.modelLabel,
            products: [product],
          });
        }
      }
      const subgroups: PosAllGamingModelSubgroup<T>[] = Array.from(subgroupMap.entries()).map(
        ([modelId, entry]) => ({
          modelId,
          label: entry.label,
          products: entry.products,
        }),
      );
      gamingGroups.push({
        categoryId: def.setupCategory,
        label: def.label,
        products: catProducts,
        subgroups,
      });
      totalGamingCount += catProducts.length;
    }
  }

  const filterFoodByQuery = (items: readonly PosFoodItem[]): PosFoodItem[] => {
    if (tokens.length === 0) return [...items];
    return items.filter((item) => {
      const haystack = `${item.name} ${item.description ?? ''} ${item.categoryName ?? ''} ${item.categoryLabel ?? ''}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  };

  const regularFood = filterFoodByQuery(getFoodItemsForPosCategory(foodItems, 'food_items'));
  const beverages = filterFoodByQuery(getFoodItemsForPosCategory(foodItems, 'milkshakes_beverages'));

  return {
    gamingGroups,
    totalGamingCount,
    foodItems: regularFood,
    beverages,
  };
}

export function buildPosSidebarCategoriesForProducts(
  gamingProducts: readonly GamingProductSkuSummaryLike[],
  foodItems: readonly PosFoodItem[],
  selectedGamingQuantities: Readonly<Record<string, number>>,
  selectedFoodQuantities: Readonly<Record<string, number>>,
): PosSidebarCategorySummary[] {
  const activeFoods = foodItems.filter(
    (item) => item.isActive !== false && item.categoryIsActive !== false,
  );
  const totalSelectedGaming = gamingProducts.reduce(
    (sum, p) => sum + Math.max(0, Math.trunc(selectedGamingQuantities[p.sku] ?? 0)),
    0,
  );
  const totalSelectedFoods = activeFoods.reduce(
    (sum, item) => sum + Math.max(0, Math.trunc(selectedFoodQuantities[item.id] ?? 0)),
    0,
  );

  return LOCKED_POS_CATEGORIES.map((def) => {
    if (def.kind === 'ALL') {
      return {
        ...def,
        totalItemCount: gamingProducts.length + activeFoods.length,
        selectedCount: totalSelectedGaming + totalSelectedFoods,
      };
    }

    if (def.kind === 'GAMING' && def.setupCategory) {
      const catProducts = gamingProducts.filter((p) => p.category === def.setupCategory);
      const selectedCount = catProducts.reduce(
        (sum, p) => sum + Math.max(0, Math.trunc(selectedGamingQuantities[p.sku] ?? 0)),
        0,
      );
      return {
        ...def,
        totalItemCount: catProducts.length,
        selectedCount,
      };
    }

    const catFoods = activeFoods.filter((item) => classifyPosFoodBucket(item) === def.id);
    const selectedCount = catFoods.reduce(
      (sum, item) => sum + Math.max(0, Math.trunc(selectedFoodQuantities[item.id] ?? 0)),
      0,
    );
    return {
      ...def,
      totalItemCount: catFoods.length,
      selectedCount,
    };
  });
}

/**
 * Strictly filters POS bills to the current India business date (IST, YYYY-MM-DD),
 * ordered newest first. Historical bills remain accessible via Settings -> POS Bills.
 */
export function filterTodayIstBills(
  bills: readonly PosBill[],
  todayIstIso: string = getIstDateIsoFromMs(),
): PosBill[] {
  const seen = new Set<string>();
  const todayOnly: PosBill[] = [];

  for (const bill of bills) {
    if (seen.has(bill.id)) continue;
    const billDate = bill.businessDate
      ? bill.businessDate
      : (() => {
          const ms = Date.parse(bill.createdAtIso);
          return Number.isFinite(ms) ? getIstDateIsoFromMs(ms) : '';
        })();
    if (billDate !== todayIstIso) continue;
    seen.add(bill.id);
    todayOnly.push(bill);
  }

  return todayOnly.sort(
    (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime(),
  );
}
