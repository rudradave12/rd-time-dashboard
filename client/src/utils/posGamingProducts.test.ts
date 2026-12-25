import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POS_PRICING_RULES,
  POS_SETUPS,
  type PosFoodItem,
  type PosPricingRule,
} from '@rd-dashboard/shared';
import {
  buildPosGamingProductCatalog,
  convertGamingProductQuantitiesToBillLines,
  extractGamingQuantitiesFromBillItems,
  filterPosGamingProductsByQuery,
  formatPosBillGamingItemPricingMeta,
  formatPosBillGamingItemTitle,
  getPosGamingProductsForCategory,
  parsePosGamingProductSkuId,
} from './posGamingProducts.ts';
import { calculatePosBillPricing, createPosBillSnapshot } from './posPricing.ts';
import {
  buildPosAllProductCategorySections,
  buildPosSidebarCategoriesForProducts,
} from './posCategoryModel.ts';
import { buildPosSelectionSummary } from './posSelectionModel.ts';
import { formatPosBillReceipt } from './posReceiptFormatter.ts';
import { getPosBillItemsBreakdown } from './posAllBillsModel.ts';

const SAMPLE_FOODS: readonly PosFoodItem[] = [
  {
    id: 'food-sandwich',
    code: 'SANDWICH',
    name: 'Veg Grilled Sandwich',
    description: 'Crispy cafe sandwich',
    categoryId: 'cat-snacks',
    category: 'snacks',
    categoryName: 'Snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 80,
    isActive: true,
    categoryIsActive: true,
    sortOrder: 1,
    createdAtIso: '2026-12-01T00:00:00.000Z',
    updatedAtIso: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'food-kitkat',
    code: 'KITKAT-SHAKE',
    name: 'KitKat Milkshake',
    description: 'Chilled chocolate shake',
    categoryId: 'cat-drinks',
    category: 'drinks',
    categoryName: 'Milkshakes & Beverages',
    categoryLabel: 'Milkshakes & Beverages',
    itemType: 'BEVERAGE',
    priceInr: 120,
    isActive: true,
    categoryIsActive: true,
    sortOrder: 2,
    createdAtIso: '2026-12-01T00:00:00.000Z',
    updatedAtIso: '2026-12-01T00:00:00.000Z',
  },
];

test('builds complete gaming product catalog with strict 1P enforcement for 32 PS4, Regular PC, and Pro PC', () => {
  const pollutedRules: PosPricingRule[] = [
    ...POS_PRICING_RULES,
    {
      id: 'bad-32-ps4-2p',
      category: '32_ps4',
      categoryLabel: '32-inch PS4',
      playerCount: 2,
      hourlyRateInr: 999,
      extensionRate30mInr: 500,
      currency: 'INR',
    },
    {
      id: 'bad-pro-pc-2p',
      category: 'pro_pc',
      categoryLabel: 'Pro PC',
      playerCount: 2,
      hourlyRateInr: 999,
      extensionRate30mInr: 500,
      currency: 'INR',
    },
  ];

  const catalog = buildPosGamingProductCatalog(POS_SETUPS, pollutedRules);

  const ps432 = getPosGamingProductsForCategory(catalog, '32_ps4');
  assert.equal(ps432.length, 2); // 30m + 1h ONLY (2h removed from TV/consoles)
  assert.ok(ps432.every((p) => p.playerCount === 1 && p.durationMinutes !== 120));

  const regPc = getPosGamingProductsForCategory(catalog, 'regular_pc');
  assert.equal(regPc.length, 3); // 30m + 1h + 2h preserved on PCs
  assert.ok(regPc.every((p) => p.playerCount === 1));

  const proPc = getPosGamingProductsForCategory(catalog, 'pro_pc');
  assert.equal(proPc.length, 3); // 30m + 1h + 2h preserved on PCs
  assert.ok(proPc.every((p) => p.playerCount === 1));

  const ps550ModelA = getPosGamingProductsForCategory(catalog, '50_ps5', '50-A');
  assert.equal(ps550ModelA.length, 4); // 1P (30m, 1h) + 2P (30m, 1h) — NO 2h
  assert.deepEqual(
    ps550ModelA.map((p) => [p.durationMinutes, p.playerCount, p.unitPriceInr]),
    [
      [30, 1, 70],
      [60, 1, 130],
      [30, 2, 120],
      [60, 2, 220],
    ],
  );

  const ps550All = getPosGamingProductsForCategory(catalog, '50_ps5');
  assert.equal(ps550All.length, 8); // 50-A + 50-B (no 2h)

  const ps565ModelA = getPosGamingProductsForCategory(catalog, '65_ps5', '65-A');
  const ps565ModelB = getPosGamingProductsForCategory(catalog, '65_ps5', '65-B');
  assert.equal(ps565ModelA.length, 8); // 1P..4P × 2 durations (30m, 1h) for 65 A PS5
  assert.equal(ps565ModelB.length, 8); // 1P..4P × 2 durations (30m, 1h) for 65 B PS5

  const ps450 = getPosGamingProductsForCategory(catalog, '50_ps4');
  assert.equal(ps450.length, 4); // Only 50 C PS4 (30m, 1h × 1P, 2P)
  assert.ok(ps450.every((p) => p.modelId === '50-C' && p.modelLabel === '50 C PS4' && p.durationMinutes !== 120));
});

test('card display fields contain duration and player count ONLY with zero repeated setup names', () => {
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);
  const forbiddenSetupNames = [
    ...POS_SETUPS.flatMap((s) => [s.code, s.name]),
    '65 A',
    '65 B',
    '50 A',
    '50 B',
    '50 C',
  ];

  for (const product of catalog) {
    assert.ok(['30 Minutes', '1 Hour', '2 Hours'].includes(product.durationLabel));
    assert.match(product.playerLabel, /^[1-4] Persons?$/);
    for (const setupToken of forbiddenSetupNames) {
      assert.equal(product.durationLabel.includes(setupToken), false);
      assert.equal(product.playerLabel.includes(setupToken), false);
    }
    const parsed = parsePosGamingProductSkuId(product.sku);
    assert.equal(parsed?.category, product.category);
    assert.equal(parsed?.playerCount, product.playerCount);
    assert.equal(parsed?.durationMinutes, product.durationMinutes);
    assert.equal(parsed?.setupId, product.modelId ?? undefined);
  }

  // Backward compatibility: still parses legacy 3-segment SKUs cleanly
  assert.deepEqual(parsePosGamingProductSkuId('50_ps5::2p::60m'), {
    category: '50_ps5',
    playerCount: 2,
    durationMinutes: 60,
  });
});

test('does NOT auto-merge quantities across durations (2 x 30m = 140 != 1h 130; 2 x 1h stays 1h SKU)', () => {
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);

  const twoThirtyMin = convertGamingProductQuantitiesToBillLines(
    { '50_ps5::50-a::1p::30m': 2 },
    catalog,
  );
  const pricing30m = calculatePosBillPricing(twoThirtyMin, POS_PRICING_RULES, POS_SETUPS);
  assert.equal(pricing30m.lines.length, 1);
  assert.equal(pricing30m.lines[0].durationMinutes, 30);
  assert.equal(pricing30m.lines[0].quantity, 2);
  assert.equal(pricing30m.lines[0].unitPriceSnapshotInr, 70);
  assert.equal(pricing30m.lines[0].lineTotalInr, 140);
  assert.equal(pricing30m.totalAmountInr, 140);

  const multiSameCategory = convertGamingProductQuantitiesToBillLines(
    {
      '50_ps5::50-a::1p::30m': 2,
      '50_ps5::50-a::1p::60m': 1,
      '50_ps5::50-a::2p::60m': 2,
    },
    catalog,
  );
  const pricingMulti = calculatePosBillPricing(multiSameCategory, POS_PRICING_RULES, POS_SETUPS);
  assert.equal(pricingMulti.lines.length, 3);
  assert.equal(pricingMulti.setupSubtotalInr, 140 + 130 + 440);

  const summary = buildPosSelectionSummary(pricingMulti);
  assert.equal(summary.selectedSetupCount, 5); // 2 + 1 + 2 quantities
  assert.equal(summary.gamingSubtotalInr, 710);
});

test('supports search filtering, persistent category badges, and All grouped sections', () => {
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);
  const selectedGaming = { '50_ps5::50-a::1p::30m': 2, 'pro_pc::1p::60m': 1 };
  const selectedFood = { 'food-kitkat': 2 };

  const sidebar = buildPosSidebarCategoriesForProducts(
    catalog,
    SAMPLE_FOODS,
    selectedGaming,
    selectedFood,
  );
  const allCat = sidebar.find((c) => c.id === 'all');
  const ps550Cat = sidebar.find((c) => c.id === '50_ps5');
  const proPcCat = sidebar.find((c) => c.id === 'pro_pc');
  const drinkCat = sidebar.find((c) => c.id === 'milkshakes_beverages');

  assert.equal(allCat?.selectedCount, 5);
  assert.equal(ps550Cat?.selectedCount, 2);
  assert.equal(proPcCat?.selectedCount, 1);
  assert.equal(drinkCat?.selectedCount, 2);

  const ps550ModelA = getPosGamingProductsForCategory(catalog, '50_ps5', '50-A');
  const search2p = filterPosGamingProductsByQuery(ps550ModelA, '2 person');
  assert.equal(search2p.length, 2); // 30m + 1h for 2P
  assert.ok(search2p.every((p) => p.playerCount === 2 && p.modelId === '50-A'));

  const allSections = buildPosAllProductCategorySections(catalog, SAMPLE_FOODS, '1 hour');
  assert.equal(allSections.gamingGroups.length, 6);
  assert.equal(allSections.foodItems.length, 0);
  assert.equal(allSections.beverages.length, 0);
});

test('creates mixed gaming-SKU + food bill snapshot and renders accurate 58mm receipt & breakdowns with exact model names', () => {
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);
  const lines = convertGamingProductQuantitiesToBillLines(
    { '50_ps5::50-a::1p::30m': 2, 'pro_pc::1p::60m': 1 },
    catalog,
  );

  const created = createPosBillSnapshot(
    {
      billNumber: 'RD-00999',
      customerName: 'Arjun',
      lines,
      foodLines: [{ foodItemId: 'food-sandwich', quantity: 2 }],
      payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
    },
    '2026-12-20T09:30:00.000Z',
    POS_PRICING_RULES,
    POS_SETUPS,
    SAMPLE_FOODS,
  );

  assert.equal(created.bill.setupSubtotalInr, 270);
  assert.equal(created.bill.foodSubtotalInr, 160);
  assert.equal(created.bill.totalAmountInr, 430);
  assert.equal(created.bill.cashAmountInr, 200);
  assert.equal(created.bill.upiAmountInr, 230);

  const extracted = extractGamingQuantitiesFromBillItems(created.bill.items, catalog);
  assert.deepEqual(extracted, { '50_ps5::50-a::1p::30m': 2, 'pro_pc::1p::60m': 1 });

  const item0Title = formatPosBillGamingItemTitle(created.bill.items[0]);
  const item0Meta = formatPosBillGamingItemPricingMeta(created.bill.items[0]);
  assert.equal(item0Title, '50 A PS5 · 30 Minutes · 1 Person');
  assert.equal(item0Meta, '2 × ₹70 = ₹140');

  const breakdown = getPosBillItemsBreakdown(created.bill);
  assert.equal(breakdown.setupLineCount, 3);
  assert.equal(breakdown.foodQuantityCount, 2);
  assert.equal(breakdown.totalItemCount, 5);
  assert.ok(breakdown.setupSummary.includes('50 A PS5 · 30m · 1 Person ×2'));

  const receipt = formatPosBillReceipt(created.bill);
  assert.ok(receipt.html.includes('50 A PS5 &middot; 30 Minutes &middot; 1 Person'));
  assert.ok(receipt.html.includes('2 &times; &#8377;70'));
  assert.ok(receipt.lines.some((l) => l.text.includes('50 A PS5 - 30 Minutes')));
  assert.ok(receipt.lines.some((l) => l.text.includes('Veg Grilled Sandwich')));
});

test('supports independent 65 A PS5 vs 65 B PS5 prices, simultaneous A+B cart checkout, and inactive rule hiding/rejection', () => {
  const variantRules: PosPricingRule[] = [
    ...POS_PRICING_RULES.filter((r) => r.category !== '65_ps5'),
    { id: 'r-65a-1', category: '65_ps5', categoryLabel: '65-inch PS5', setupId: '65-A', playerCount: 1, hourlyRateInr: 200, extensionRate30mInr: 100, currency: 'INR', isActive: true },
    { id: 'r-65a-2', category: '65_ps5', categoryLabel: '65-inch PS5', setupId: '65-A', playerCount: 2, hourlyRateInr: 250, extensionRate30mInr: 130, currency: 'INR', isActive: true },
    { id: 'r-65b-1', category: '65_ps5', categoryLabel: '65-inch PS5', setupId: '65-B', playerCount: 1, hourlyRateInr: 240, extensionRate30mInr: 120, currency: 'INR', isActive: true },
    { id: 'r-65b-2', category: '65_ps5', categoryLabel: '65-inch PS5', setupId: '65-B', playerCount: 2, hourlyRateInr: 320, extensionRate30mInr: 160, currency: 'INR', isActive: false },
  ];

  const catalog = buildPosGamingProductCatalog(POS_SETUPS, variantRules);
  const ps65a1h2p = catalog.find((p) => p.sku === '65_ps5::65-a::2p::60m');
  const ps65b1h1p = catalog.find((p) => p.sku === '65_ps5::65-b::1p::60m');
  const ps65b2pDisabled = catalog.find((p) => p.sku === '65_ps5::65-b::2p::60m');

  assert.equal(ps65a1h2p?.unitPriceInr, 250);
  assert.equal(ps65b1h1p?.unitPriceInr, 240);
  assert.equal(ps65b2pDisabled, undefined);

  const lines = convertGamingProductQuantitiesToBillLines(
    { '65_ps5::65-a::2p::60m': 1, '65_ps5::65-b::1p::60m': 2 },
    catalog,
  );
  assert.equal(lines.length, 2);

  const created = createPosBillSnapshot(
    {
      billNumber: 'RD-01055',
      customerName: 'Kiran',
      lines,
      payment: { mode: 'FULL_UPI', upiAmountInr: 730, cashAmountInr: 0 },
    },
    '2026-12-20T12:00:00.000Z',
    variantRules,
    POS_SETUPS,
    [],
  );

  assert.equal(created.bill.totalAmountInr, 250 + 2 * 240);
  const titles = created.bill.items.map((item) => formatPosBillGamingItemTitle(item));
  assert.deepEqual(titles, [
    '65 A PS5 · 1 Hour · 2 Persons',
    '65 B PS5 · 1 Hour · 1 Person',
  ]);

  const receipt = formatPosBillReceipt(created.bill);
  assert.ok(receipt.html.includes('65 A PS5 &middot; 1 Hour &middot; 2 Persons'));
  assert.ok(receipt.html.includes('65 B PS5 &middot; 1 Hour &middot; 1 Person'));

  assert.throws(
    () =>
      calculatePosBillPricing(
        [{ setupId: '65-B', category: '65_ps5', playerCount: 2, durationMinutes: 60, initialHours: 1, quantity: 1 }],
        variantRules,
        POS_SETUPS,
      ),
    /no active pos pricing rule/i,
  );
});

test('explicit custom twoHourRateInr updates live 2 Hours POS product on Pro PC, and rejects 2h on consoles', () => {
  const customRules: PosPricingRule[] = POS_PRICING_RULES.map((rule) =>
    rule.category === 'pro_pc' && rule.playerCount === 1
      ? { ...rule, twoHourRateInr: 240, durationOptions: undefined }
      : rule,
  );
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, customRules);
  const sku2h = catalog.find((p) => p.sku === 'pro_pc::1p::120m');
  assert.equal(sku2h?.unitPriceInr, 240);

  const lines = convertGamingProductQuantitiesToBillLines({ 'pro_pc::1p::120m': 2 }, catalog);
  const pricing = calculatePosBillPricing(lines, customRules, POS_SETUPS);
  assert.equal(pricing.lines[0].unitPriceSnapshotInr, 240);
  assert.equal(pricing.totalAmountInr, 480);

  assert.throws(
    () =>
      calculatePosBillPricing(
        [{ setupId: '50-A', category: '50_ps5', playerCount: 1, durationMinutes: 120, initialHours: 2, quantity: 1 }],
        POS_PRICING_RULES,
        POS_SETUPS,
      ),
    /disabled for 50-inch PS5/i,
  );
});

test('supports custom durations (90m), ₹0 promotional pricing end-to-end (cart, ₹0 bill, mixed bill, 58mm receipt), and blocks paused durations', () => {
  const dynamicRules: PosPricingRule[] = [
    ...POS_PRICING_RULES.filter((r) => !(r.category === '65_ps5' && r.setupId === '65-A' && r.playerCount === 1)),
    {
      id: 'pos-rule-65-ps5-65-a-1p',
      category: '65_ps5',
      categoryLabel: '65-inch PS5',
      setupId: '65-A',
      playerCount: 1,
      hourlyRateInr: 200,
      extensionRate30mInr: 0,
      isActive: true,
      currency: 'INR',
      durationOptions: [
        { id: 'dur-30m', durationMinutes: 30, label: '30 Minutes', priceInr: 0, isActive: true, sortOrder: 1 },
        { id: 'dur-60m', durationMinutes: 60, label: '1 Hour', priceInr: 200, isActive: true, sortOrder: 2 },
        { id: 'dur-90m', durationMinutes: 90, label: '90 Minutes', priceInr: 290, isActive: true, sortOrder: 3 },
        { id: 'dur-45m', durationMinutes: 45, label: '45 Minutes', priceInr: 150, isActive: false, sortOrder: 4 },
      ],
    },
  ];

  const catalog = buildPosGamingProductCatalog(POS_SETUPS, dynamicRules);
  const free30m = catalog.find((p) => p.sku === '65_ps5::65-a::1p::30m');
  const custom90m = catalog.find((p) => p.sku === '65_ps5::65-a::1p::90m');
  const paused45m = catalog.find((p) => p.sku === '65_ps5::65-a::1p::45m');

  assert.equal(free30m?.unitPriceInr, 0);
  assert.equal(custom90m?.unitPriceInr, 290);
  assert.equal(paused45m, undefined);

  // Pure ₹0 promotional gaming bill
  const freeLines = convertGamingProductQuantitiesToBillLines({ '65_ps5::65-a::1p::30m': 1 }, catalog);
  const freePricing = calculatePosBillPricing(freeLines, dynamicRules, POS_SETUPS);
  assert.equal(freePricing.totalAmountInr, 0);
  const freeSummary = buildPosSelectionSummary(freePricing);
  assert.equal(freeSummary.hasSelection, true);
  assert.equal(freeSummary.totalBillInr, 0);
  assert.equal(freeSummary.canContinue, true);

  const freeBill = createPosBillSnapshot(
    {
      billNumber: 'RD-01100',
      customerName: 'Promo Gamer',
      lines: freeLines,
      payment: { mode: 'FULL_CASH', cashAmountInr: 0, upiAmountInr: 0 },
    },
    '2026-12-20T14:00:00.000Z',
    dynamicRules,
    POS_SETUPS,
    SAMPLE_FOODS,
  );
  assert.equal(freeBill.bill.totalAmountInr, 0);
  assert.equal(freeBill.bill.items[0].unitPriceSnapshotInr, 0);
  assert.equal(formatPosBillGamingItemPricingMeta(freeBill.bill.items[0]), '1 × ₹0 = ₹0');

  const freeReceipt = formatPosBillReceipt(freeBill.bill);
  assert.ok(freeReceipt.html.includes('&#8377;0'));
  assert.ok(freeReceipt.lines.some((l) => l.text.includes('Rs.0')));

  // Mixed ₹0 gaming + ₹80 paid food bill + custom 90m
  const mixedLines = convertGamingProductQuantitiesToBillLines(
    { '65_ps5::65-a::1p::30m': 1, '65_ps5::65-a::1p::90m': 1 },
    catalog,
  );
  const mixedBill = createPosBillSnapshot(
    {
      billNumber: 'RD-01101',
      customerName: 'Dev',
      lines: mixedLines,
      foodLines: [{ foodItemId: 'food-sandwich', quantity: 1 }],
      payment: { mode: 'FULL_UPI', cashAmountInr: 0, upiAmountInr: 370 },
    },
    '2026-12-20T14:15:00.000Z',
    dynamicRules,
    POS_SETUPS,
    SAMPLE_FOODS,
  );
  assert.equal(mixedBill.bill.setupSubtotalInr, 290);
  assert.equal(mixedBill.bill.foodSubtotalInr, 80);
  assert.equal(mixedBill.bill.totalAmountInr, 370);

  // Attempting to bill paused 45m duration throws validation error
  assert.throws(
    () =>
      calculatePosBillPricing(
        [{ setupId: '65-A', category: '65_ps5', playerCount: 1, durationMinutes: 45, initialHours: 0, quantity: 1 }],
        dynamicRules,
        POS_SETUPS,
      ),
    /inactive or unavailable/i,
  );
});

test('groupPosGamingProductsByPlayerCount groups duration rows cleanly by ascending player count per model and PC', async () => {
  const { groupPosGamingProductsByPlayerCount } = await import('./posGamingProducts');
  const catalog = buildPosGamingProductCatalog(POS_SETUPS, POS_PRICING_RULES);

  // 65 A PS5: 4 player groups (1 PERSON..4 PERSONS), each having 30m + 1h only
  const ps65aProducts = getPosGamingProductsForCategory(catalog, '65_ps5', '65-A');
  const ps65aGroups = groupPosGamingProductsByPlayerCount(ps65aProducts);
  assert.deepEqual(
    ps65aGroups.map((g) => g.headingLabel),
    ['1 PERSON', '2 PERSONS', '3 PERSONS', '4 PERSONS'],
  );
  for (const g of ps65aGroups) {
    assert.deepEqual(
      g.products.map((p) => p.durationLabel),
      ['30 Minutes', '1 Hour'],
    );
  }

  // Pro PC: 1 PERSON with 30m, 1h, and 2h preserved in ascending duration order
  const proPcProducts = getPosGamingProductsForCategory(catalog, 'pro_pc');
  const proPcGroups = groupPosGamingProductsByPlayerCount(proPcProducts);
  assert.equal(proPcGroups.length, 1);
  assert.equal(proPcGroups[0].headingLabel, '1 PERSON');
  assert.deepEqual(
    proPcGroups[0].products.map((p) => p.durationLabel),
    ['30 Minutes', '1 Hour', '2 Hours'],
  );
});

