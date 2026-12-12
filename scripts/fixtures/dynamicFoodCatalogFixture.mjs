// Test-only isolated food catalog fixture mirroring the live 5 dynamic categories
// and 19 active items (16 FOOD + 3 ADD_ON) for unit & mock-browser QA tests ONLY.
// Production code never imports or falls back to this file.

export const TEST_DYNAMIC_FOOD_CATEGORIES = [
  { id: 'milkshakes_beverages', name: 'Milkshakes & Beverages', sortOrder: 1, isActive: true },
  { id: 'sandwiches', name: 'Sandwiches', sortOrder: 2, isActive: true },
  { id: 'noodles', name: 'Noodles', sortOrder: 3, isActive: true },
  { id: 'snacks_chaat', name: 'Snacks & Chaat', sortOrder: 4, isActive: true },
  { id: 'extra_add_ons', name: 'Extra Add-ons', sortOrder: 5, isActive: true },
];

export const TEST_LIVE_DYNAMIC_FOOD_CATALOG = [
  { id: 'strawberry_shake', code: 'STRAWBERRY-SHAKE', name: 'Strawberry Shake', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 80, sortOrder: 1, isActive: true },
  { id: 'chocolate_shake', code: 'CHOCOLATE-SHAKE', name: 'Chocolate Shake', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 80, sortOrder: 2, isActive: true },
  { id: 'oreo_shake', code: 'OREO-SHAKE', name: 'Oreo Shake', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 80, sortOrder: 3, isActive: true },
  { id: 'cold_coffee', code: 'COLD-COFFEE', name: 'Cold Coffee', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 80, sortOrder: 4, isActive: true },
  { id: 'hot_coffee', code: 'HOT-COFFEE', name: 'Hot Coffee', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 60, sortOrder: 5, isActive: true },
  { id: 'kulhad_tea', code: 'KULHAD-TEA', name: 'Kulhad Tea', category: 'milkshakes_beverages', categoryLabel: 'Milkshakes & Beverages', categoryId: 'milkshakes_beverages', categoryName: 'Milkshakes & Beverages', categorySortOrder: 1, itemType: 'FOOD', priceInr: 50, sortOrder: 6, isActive: true },
  { id: 'cheese_toast', code: 'CHEESE-TOAST', name: 'Cheese Toast', category: 'sandwiches', categoryLabel: 'Sandwiches', categoryId: 'sandwiches', categoryName: 'Sandwiches', categorySortOrder: 2, itemType: 'FOOD', priceInr: 110, sortOrder: 7, isActive: true },
  { id: 'jam_cheese_toast', code: 'JAM-CHEESE-TOAST', name: 'Jam Cheese Toast', category: 'sandwiches', categoryLabel: 'Sandwiches', categoryId: 'sandwiches', categoryName: 'Sandwiches', categorySortOrder: 2, itemType: 'FOOD', priceInr: 140, sortOrder: 8, isActive: true },
  { id: 'chocolate_cheese_toast', code: 'CHOCOLATE-CHEESE-TOAST', name: 'Chocolate Cheese Toast', category: 'sandwiches', categoryLabel: 'Sandwiches', categoryId: 'sandwiches', categoryName: 'Sandwiches', categorySortOrder: 2, itemType: 'FOOD', priceInr: 140, sortOrder: 9, isActive: true },
  { id: 'chilli_cheese_toast', code: 'CHILLI-CHEESE-TOAST', name: 'Chilli Cheese Toast', category: 'sandwiches', categoryLabel: 'Sandwiches', categoryId: 'sandwiches', categoryName: 'Sandwiches', categorySortOrder: 2, itemType: 'FOOD', priceInr: 140, sortOrder: 10, isActive: true },
  { id: 'maggi', code: 'MAGGI', name: 'Maggi', category: 'noodles', categoryLabel: 'Noodles', categoryId: 'noodles', categoryName: 'Noodles', categorySortOrder: 3, itemType: 'FOOD', priceInr: 80, sortOrder: 11, isActive: true },
  { id: 'vegetable_maggi', code: 'VEGETABLE-MAGGI', name: 'Vegetable Maggi', category: 'noodles', categoryLabel: 'Noodles', categoryId: 'noodles', categoryName: 'Noodles', categorySortOrder: 3, itemType: 'FOOD', priceInr: 100, sortOrder: 12, isActive: true },
  { id: 'masala_khichiya', code: 'MASALA-KHICHIYA', name: 'Masala Khichiya', category: 'snacks_chaat', categoryLabel: 'Snacks & Chaat', categoryId: 'snacks_chaat', categoryName: 'Snacks & Chaat', categorySortOrder: 4, itemType: 'FOOD', priceInr: 70, sortOrder: 13, isActive: true },
  { id: 'chinese_bhel', code: 'CHINESE-BHEL', name: 'Chinese Bhel', category: 'snacks_chaat', categoryLabel: 'Snacks & Chaat', categoryId: 'snacks_chaat', categoryName: 'Snacks & Chaat', categorySortOrder: 4, itemType: 'FOOD', priceInr: 100, sortOrder: 14, isActive: true },
  { id: 'tandoori_sweet_corn', code: 'TANDOORI-SWEET-CORN', name: 'Tandoori Sweet Corn', category: 'snacks_chaat', categoryLabel: 'Snacks & Chaat', categoryId: 'snacks_chaat', categoryName: 'Snacks & Chaat', categorySortOrder: 4, itemType: 'FOOD', priceInr: 110, sortOrder: 15, isActive: true },
  { id: 'sweet_corn', code: 'SWEET-CORN', name: 'Sweet Corn', category: 'snacks_chaat', categoryLabel: 'Snacks & Chaat', categoryId: 'snacks_chaat', categoryName: 'Snacks & Chaat', categorySortOrder: 4, itemType: 'FOOD', priceInr: 90, sortOrder: 16, isActive: true },
  { id: 'butter', code: 'BUTTER', name: 'Butter', category: 'extra_add_ons', categoryLabel: 'Extra Add-ons', categoryId: 'extra_add_ons', categoryName: 'Extra Add-ons', categorySortOrder: 5, itemType: 'ADD_ON', priceInr: 30, sortOrder: 17, isActive: true },
  { id: 'crush_cheese', code: 'CRUSH-CHEESE', name: 'Crush Cheese', category: 'extra_add_ons', categoryLabel: 'Extra Add-ons', categoryId: 'extra_add_ons', categoryName: 'Extra Add-ons', categorySortOrder: 5, itemType: 'ADD_ON', priceInr: 30, sortOrder: 18, isActive: true },
  { id: 'melted_cheese', code: 'MELTED-CHEESE', name: 'Melted Cheese', category: 'extra_add_ons', categoryLabel: 'Extra Add-ons', categoryId: 'extra_add_ons', categoryName: 'Extra Add-ons', categorySortOrder: 5, itemType: 'ADD_ON', priceInr: 30, sortOrder: 19, isActive: true },
];

export function makeUnpricedFoodCatalog() {
  return TEST_LIVE_DYNAMIC_FOOD_CATALOG.map((item) => ({
    ...item,
    priceInr: null,
  }));
}

export const TEST_BOOKING_FOOD_CATALOG = TEST_LIVE_DYNAMIC_FOOD_CATALOG.map((item) => ({
  id: item.id,
  name: item.name,
  categoryId: item.categoryId,
  categoryName: item.categoryName,
  categorySortOrder: item.categorySortOrder,
  itemType: item.itemType,
  sortOrder: item.sortOrder,
  priceConfigured: typeof item.priceInr === 'number' && item.priceInr > 0,
}));
