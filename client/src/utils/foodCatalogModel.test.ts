import test from 'node:test';
import assert from 'node:assert/strict';
import type { PosFoodItem } from '@rd-dashboard/shared';
import {
  computePosFoodCartSummary,
  decrementFoodCartQuantity,
  detectFoodImageMimeFromBytes,
  formatFoodPriceInr,
  incrementFoodCartQuantity,
  isFoodItemOrderable,
  removeFoodCartItem,
  resolveFoodArtworkCategory,
  sanitizePersistentFoodImageUrl,
  setFoodCartQuantity,
  validateFoodImageDimensions,
  validateFoodImageFile,
} from './foodCatalogModel';

const SAMPLE_CATALOG: PosFoodItem[] = [
  {
    id: 'cold-coffee',
    code: 'COLD-COFFEE',
    name: 'Cold Coffee',
    category: 'cat-beverages',
    categoryLabel: 'Beverages',
    categoryId: 'cat-beverages',
    categoryName: 'Beverages',
    itemType: 'FOOD',
    priceInr: 110,
    sortOrder: 1,
    isActive: true,
    stockQuantity: 25,
  },
  {
    id: 'peri-fries',
    code: 'PERI-FRIES',
    name: 'Peri Peri Fries',
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    itemType: 'FOOD',
    priceInr: 140,
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 'unpriced-item',
    code: 'UNPRICED',
    name: 'Mystery Special',
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    itemType: 'FOOD',
    priceInr: null,
    sortOrder: 3,
    isActive: true,
  },
];

test('validateFoodImageFile enforces JPG/PNG/WebP MIME types, extension fallback, and 5MB size limit', () => {
  assert.equal(validateFoodImageFile({ type: 'image/jpeg', size: 250_000 }).valid, true);
  assert.equal(validateFoodImageFile({ type: 'image/jpg', size: 250_000 }).valid, true);
  assert.equal(validateFoodImageFile({ type: 'image/png', size: 1_200_000 }).valid, true);
  assert.equal(validateFoodImageFile({ type: 'image/webp', size: 500_000 }).valid, true);
  // Empty MIME from some mobile/desktop browsers falls back to filename extension
  const fallbackPng = validateFoodImageFile({ type: '', name: 'cold-coffee.PNG', size: 180_000 });
  assert.equal(fallbackPng.valid, true);
  assert.equal(fallbackPng.inferredMime, 'image/png');
  const fallbackJpg = validateFoodImageFile({ type: 'application/octet-stream', name: 'fries.jpg', size: 180_000 });
  assert.equal(fallbackJpg.valid, true);
  assert.equal(fallbackJpg.inferredMime, 'image/jpeg');
  const fallbackWebp = validateFoodImageFile({ type: '', name: 'sandwich.webp', size: 180_000 });
  assert.equal(fallbackWebp.valid, true);
  assert.equal(fallbackWebp.inferredMime, 'image/webp');

  assert.equal(validateFoodImageFile({ type: 'image/gif', size: 100_000 }).valid, false);
  assert.equal(validateFoodImageFile({ type: 'application/pdf', size: 100_000 }).valid, false);
  assert.equal(validateFoodImageFile({ type: '', name: 'notes.txt', size: 120 }).valid, false);
  assert.equal(validateFoodImageFile({ type: 'image/jpeg', size: 0 }).valid, false);
  assert.equal(validateFoodImageFile({ type: 'image/jpeg', size: 6 * 1024 * 1024 }).valid, false);
});

test('detectFoodImageMimeFromBytes identifies valid JPEG, PNG, and WebP headers and rejects corrupted files', () => {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const jpgHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const webpHeader = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  const textBytes = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x77, 0x6f, 0x72, 0x6c, 0x64, 0x21]);

  assert.equal(detectFoodImageMimeFromBytes(pngHeader), 'image/png');
  assert.equal(detectFoodImageMimeFromBytes(jpgHeader), 'image/jpeg');
  assert.equal(detectFoodImageMimeFromBytes(webpHeader), 'image/webp');
  assert.equal(detectFoodImageMimeFromBytes(textBytes), null);
  assert.equal(detectFoodImageMimeFromBytes(new Uint8Array([0x89, 0x50])), null);
});

test('validateFoodImageDimensions rejects tiny or oversized images', () => {
  assert.equal(validateFoodImageDimensions(640, 480).valid, true);
  assert.equal(validateFoodImageDimensions(32, 32).valid, false);
  assert.equal(validateFoodImageDimensions(9000, 1200).valid, false);
});

test('sanitizePersistentFoodImageUrl rejects ephemeral blob URLs and accepts durable data/https URLs', () => {
  assert.equal(sanitizePersistentFoodImageUrl('blob:http://localhost:3000/abc-123'), null);
  assert.equal(sanitizePersistentFoodImageUrl('javascript:alert(1)'), null);
  assert.equal(
    sanitizePersistentFoodImageUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='),
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
  );
  assert.equal(
    sanitizePersistentFoodImageUrl('https://cdn.rdgamezone.in/food/fries.webp'),
    'https://cdn.rdgamezone.in/food/fries.webp',
  );
});

test('resolveFoodArtworkCategory maps vegetarian lounge categories to appropriate SVG families', () => {
  assert.equal(resolveFoodArtworkCategory('Beverages', 'Cold Coffee', 'FOOD'), 'beverage');
  assert.equal(resolveFoodArtworkCategory('Snacks', 'Grilled Club Sandwich', 'FOOD'), 'sandwich');
  assert.equal(resolveFoodArtworkCategory('Snacks', 'Cheese Maggi', 'FOOD'), 'noodles');
  assert.equal(resolveFoodArtworkCategory('Snacks', 'Peri Peri Fries', 'FOOD'), 'fries');
  assert.equal(resolveFoodArtworkCategory('Combos', 'Gamer Burger Combo', 'FOOD'), 'combo');
  assert.equal(resolveFoodArtworkCategory('Add-ons', 'Cheesy Dip', 'ADD_ON'), 'addon');
  assert.equal(resolveFoodArtworkCategory('Specials', 'House Plate', 'FOOD'), 'food');
});

test('touch cart transitions handle Add -> Increment -> Decrement -> Delete cleanly and independently from stock', () => {
  let cart: Record<string, number> = {};
  cart = incrementFoodCartQuantity(cart, 'cold-coffee');
  assert.equal(cart['cold-coffee'], 1);

  cart = incrementFoodCartQuantity(cart, 'cold-coffee');
  assert.equal(cart['cold-coffee'], 2);

  cart = incrementFoodCartQuantity(cart, 'peri-fries');
  assert.equal(cart['peri-fries'], 1);

  const summary = computePosFoodCartSummary(cart, SAMPLE_CATALOG);
  assert.equal(summary.isEmpty, false);
  assert.equal(summary.distinctItemCount, 2);
  assert.equal(summary.totalQuantity, 3);
  assert.equal(summary.subtotalInr, 360);
  assert.equal(summary.finalTotalInr, 360);

  // Decrementing 1 -> removes item cleanly
  cart = decrementFoodCartQuantity(cart, 'peri-fries');
  assert.equal('peri-fries' in cart, false);

  // Explicit delete removes item regardless of qty
  cart = removeFoodCartItem(cart, 'cold-coffee');
  assert.deepEqual(cart, {});

  const emptySummary = computePosFoodCartSummary(cart, SAMPLE_CATALOG);
  assert.equal(emptySummary.isEmpty, true);
  assert.equal(emptySummary.totalQuantity, 0);
  assert.equal(emptySummary.finalTotalInr, 0);
});

test('computePosFoodCartSummary ignores unpriced items and formats INR cleanly', () => {
  assert.equal(isFoodItemOrderable(SAMPLE_CATALOG[0]), true);
  assert.equal(isFoodItemOrderable(SAMPLE_CATALOG[2]), false);

  const cart = setFoodCartQuantity({}, 'unpriced-item', 3);
  const summary = computePosFoodCartSummary(cart, SAMPLE_CATALOG);
  assert.equal(summary.isEmpty, true);
  assert.equal(summary.finalTotalInr, 0);
  assert.equal(formatFoodPriceInr(1250), '₹1,250');
});
