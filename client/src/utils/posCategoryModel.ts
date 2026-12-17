import type { PosBill, PosFoodItem, PosSetup, PosSetupCategory } from '@rd-dashboard/shared';
import { getIstDateIsoFromMs } from './posAllBillsModel.ts';

export type PosSidebarCategoryId =
  | PosSetupCategory
  | 'food_items'
  | 'milkshakes_beverages';

export type PosSidebarCategoryKind = 'GAMING' | 'FOOD';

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

/**
 * Locked 8 POS Categories (strictly no invented promotional or duplicate groups).
 * Order matches counter billing ergonomics: Consoles -> PCs -> Food Items -> Milkshakes & Beverages.
 */
export const LOCKED_POS_CATEGORIES: readonly PosSidebarCategoryDef[] = [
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

export const DEFAULT_POS_SIDEBAR_CATEGORY: PosSidebarCategoryId = '32_ps4';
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

export function buildPosSidebarCategories(
  setups: readonly PosSetup[],
  foodItems: readonly PosFoodItem[],
  selectedSetupIds: ReadonlySet<string>,
  selectedFoodQuantities: Readonly<Record<string, number>>,
): PosSidebarCategorySummary[] {
  const activeFoods = foodItems.filter(
    (item) => item.isActive !== false && item.categoryIsActive !== false,
  );

  return LOCKED_POS_CATEGORIES.map((def) => {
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
