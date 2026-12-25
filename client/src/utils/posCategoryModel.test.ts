import test from 'node:test';
import assert from 'node:assert/strict';
import { POS_PRICING_RULES, POS_SETUPS, type PosBill, type PosFoodItem } from '@rd-dashboard/shared';
import {
  buildPosAllCategorySections,
  buildPosAllProductCategorySections,
  buildPosSidebarCategories,
  clampPosInitialHours,
  classifyPosFoodBucket,
  DEFAULT_POS_SIDEBAR_CATEGORY,
  filterTodayIstBills,
  getFoodItemsForPosCategory,
  getSetupsForPosCategory,
  LOCKED_POS_CATEGORIES,
} from './posCategoryModel.ts';
import { buildPosGamingProductCatalog } from './posGamingProducts.ts';

const SAMPLE_MENU: PosFoodItem[] = [
  {
    id: 'khichiya',
    code: 'SNK-01',
    name: 'Masala Khichiya',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 70,
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'fries',
    code: 'SNK-02',
    name: 'Peri Peri Fries',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 140,
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 'dip',
    code: 'ADD-01',
    name: 'Cheesy Dip',
    categoryId: 'cat-addons',
    categoryName: 'Add-ons',
    categorySortOrder: 4,
    categoryIsActive: true,
    category: 'cat-addons',
    categoryLabel: 'Add-ons',
    itemType: 'ADD_ON',
    priceInr: 35,
    sortOrder: 3,
    isActive: true,
  },
  {
    id: 'cold-coffee',
    code: 'BEV-01',
    name: 'Cold Coffee',
    categoryId: 'cat-beverages',
    categoryName: 'Beverages',
    categorySortOrder: 2,
    categoryIsActive: true,
    category: 'cat-beverages',
    categoryLabel: 'Beverages',
    itemType: 'FOOD',
    priceInr: 110,
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'strawberry-shake',
    code: 'BEV-02',
    name: 'Strawberry Milkshake',
    categoryId: 'cat-specials',
    categoryName: 'Lounge Specials',
    categorySortOrder: 3,
    categoryIsActive: true,
    category: 'cat-specials',
    categoryLabel: 'Lounge Specials',
    itemType: 'FOOD',
    priceInr: 130,
    sortOrder: 2,
    isActive: true,
  },
];

test('LOCKED_POS_CATEGORIES contains strictly the 9 approved categories starting with All', () => {
  assert.equal(DEFAULT_POS_SIDEBAR_CATEGORY, 'all');
  assert.deepEqual(
    LOCKED_POS_CATEGORIES.map((c) => c.label),
    [
      'All',
      '32-inch PS4',
      '50-inch PS4',
      '50-inch PS5',
      '65-inch PS5',
      'Regular PC',
      'Pro PC',
      'Food Items',
      'Milkshakes & Beverages',
    ],
  );
  assert.equal(LOCKED_POS_CATEGORIES.length, 9);
});

test('gaming categories enforce exact physical hardware separation', () => {
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, '32_ps4').map((s) => s.id),
    ['32-A', '32-B', '32-C'],
  );
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, '50_ps4').map((s) => s.id),
    ['50-C'],
  );
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, '50_ps5').map((s) => s.id),
    ['50-A', '50-B'],
  );
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, '65_ps5').map((s) => s.id),
    ['65-A', '65-B'],
  );
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, 'regular_pc').map((s) => s.id),
    ['PC-01', 'PC-02', 'PC-03', 'PC-04', 'PC-05', 'PC-06'],
  );
  assert.deepEqual(
    getSetupsForPosCategory(POS_SETUPS, 'pro_pc').map((s) => s.id),
    ['Pro-01', 'Pro-02'],
  );
});

test('food items and milkshakes/beverages partition cleanly with zero overlap', () => {
  assert.equal(classifyPosFoodBucket(SAMPLE_MENU[0]), 'food_items');
  assert.equal(classifyPosFoodBucket(SAMPLE_MENU[2]), 'food_items');
  assert.equal(classifyPosFoodBucket(SAMPLE_MENU[3]), 'milkshakes_beverages');
  assert.equal(classifyPosFoodBucket(SAMPLE_MENU[4]), 'milkshakes_beverages');

  const foodList = getFoodItemsForPosCategory(SAMPLE_MENU, 'food_items');
  const drinkList = getFoodItemsForPosCategory(SAMPLE_MENU, 'milkshakes_beverages');

  assert.deepEqual(foodList.map((i) => i.id), ['khichiya', 'fries', 'dip']);
  assert.deepEqual(drinkList.map((i) => i.id), ['cold-coffee', 'strawberry-shake']);
});

test('buildPosSidebarCategories computes All and category total/selected counts accurately', () => {
  const sidebar = buildPosSidebarCategories(
    POS_SETUPS,
    SAMPLE_MENU,
    new Set(['50-A', '50-C']),
    { khichiya: 2, 'strawberry-shake': 3 },
  );

  const byId = new Map(sidebar.map((c) => [c.id, c]));
  assert.equal(byId.get('all')?.totalItemCount, POS_SETUPS.length + SAMPLE_MENU.length);
  assert.equal(byId.get('all')?.selectedCount, 7);
  assert.equal(byId.get('50_ps4')?.totalItemCount, 1);
  assert.equal(byId.get('50_ps4')?.selectedCount, 1);
  assert.equal(byId.get('50_ps5')?.totalItemCount, 2);
  assert.equal(byId.get('50_ps5')?.selectedCount, 1);
  assert.equal(byId.get('food_items')?.totalItemCount, 3);
  assert.equal(byId.get('food_items')?.selectedCount, 2);
  assert.equal(byId.get('milkshakes_beverages')?.totalItemCount, 2);
  assert.equal(byId.get('milkshakes_beverages')?.selectedCount, 3);
});

test('buildPosAllCategorySections groups all gaming setups, food items, and beverages with zero duplication and supports search', () => {
  const sections = buildPosAllCategorySections(POS_SETUPS, SAMPLE_MENU, '');
  assert.equal(sections.gamingGroups.length, 6);
  const allSetupIds = sections.gamingGroups.flatMap((g) => g.setups.map((s) => s.id));
  assert.equal(new Set(allSetupIds).size, POS_SETUPS.length);
  assert.equal(allSetupIds.length, POS_SETUPS.length);
  assert.deepEqual(
    sections.gamingGroups.find((g) => g.categoryId === '50_ps4')?.setups.map((s) => s.id),
    ['50-C'],
  );
  assert.deepEqual(
    sections.gamingGroups.find((g) => g.categoryId === '50_ps5')?.setups.map((s) => s.id),
    ['50-A', '50-B'],
  );
  assert.deepEqual(sections.foodItems.map((i) => i.id), ['khichiya', 'fries', 'dip']);
  assert.deepEqual(sections.beverages.map((i) => i.id), ['cold-coffee', 'strawberry-shake']);
  assert.equal(sections.totalGamingCount, POS_SETUPS.length);

  const searchMilk = buildPosAllCategorySections(POS_SETUPS, SAMPLE_MENU, 'strawberry');
  assert.equal(searchMilk.gamingGroups.length, 0);
  assert.equal(searchMilk.totalGamingCount, 0);
  assert.equal(searchMilk.foodItems.length, 0);
  assert.deepEqual(searchMilk.beverages.map((i) => i.id), ['strawberry-shake']);
});

test('clampPosInitialHours enforces permitted 1-5 hour bounds', () => {
  assert.equal(clampPosInitialHours(0), 1);
  assert.equal(clampPosInitialHours(1), 1);
  assert.equal(clampPosInitialHours(3), 3);
  assert.equal(clampPosInitialHours(5), 5);
  assert.equal(clampPosInitialHours(8), 5);
});

test('filterTodayIstBills keeps only current IST business date bills ordered newest first', () => {
  const mkBill = (id: string, businessDate: string, createdAtIso: string): PosBill => ({
    id,
    billNumber: `RD-${id}`,
    businessDate,
    customerName: 'Guest',
    customerPhone: null,
    items: [],
    foodItems: [],
    categorySubtotals: [],
    initialSubtotalInr: 100,
    extensionSubtotalInr: 0,
    setupSubtotalInr: 100,
    foodSubtotalInr: 0,
    totalAmountInr: 100,
    paymentMode: 'FULL_CASH',
    paymentStatus: 'PAID',
    cashAmountInr: 100,
    upiAmountInr: 0,
    totalReceivedInr: 100,
    payments: [],
    correctionCount: 0,
    currency: 'INR',
    pricingVersion: 'v1',
    version: 1,
    createdAtIso,
    updatedAtIso: createdAtIso,
  });

  const bills = [
    mkBill('00101', '2026-12-15', '2026-12-15T10:00:00+05:30'),
    mkBill('00100', '2026-12-14', '2026-12-14T22:00:00+05:30'),
    mkBill('00102', '2026-12-15', '2026-12-15T14:30:00+05:30'),
  ];

  const today = filterTodayIstBills(bills, '2026-12-15');
  assert.deepEqual(
    today.map((b) => b.id),
    ['00102', '00101'],
  );
});

test('buildPosAllProductCategorySections builds distinct model subgroups for variant categories and matches model search queries', () => {
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);
  const sections = buildPosAllProductCategorySections(catalog, SAMPLE_MENU, '');
  const group65 = sections.gamingGroups.find((g) => g.categoryId === '65_ps5');
  const group50Ps5 = sections.gamingGroups.find((g) => g.categoryId === '50_ps5');
  const group50Ps4 = sections.gamingGroups.find((g) => g.categoryId === '50_ps4');
  const group32 = sections.gamingGroups.find((g) => g.categoryId === '32_ps4');

  assert.deepEqual(group65?.subgroups.map((s) => s.modelId), ['65-A', '65-B']);
  assert.deepEqual(group50Ps5?.subgroups.map((s) => s.modelId), ['50-A', '50-B']);
  assert.deepEqual(group50Ps4?.subgroups.map((s) => s.modelId), ['50-C']);
  assert.equal(group32?.subgroups.length, 0);

  const search65B = buildPosAllProductCategorySections(catalog, SAMPLE_MENU, '65 b');
  assert.equal(search65B.gamingGroups.length, 1);
  assert.deepEqual(
    search65B.gamingGroups[0].subgroups.map((s) => s.label),
    ['65 B PS5'],
  );
});
