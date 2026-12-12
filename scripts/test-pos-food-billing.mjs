import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = process.cwd();

function loadTsModule(relPath) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn((specifier) => {
    if (specifier === '@rd-dashboard/shared') {
      return loadTsModule('shared/src/index.ts');
    }
    if (specifier.startsWith('.')) {
      const base = path.dirname(fullPath);
      const candidates = [
        path.resolve(base, specifier),
        path.resolve(base, `${specifier}.ts`),
        path.resolve(base, specifier.replace(/\.js$/, '.ts')),
      ];
      for (const cand of candidates) {
        if (fs.existsSync(cand) && cand.endsWith('.ts')) {
          return loadTsModule(path.relative(ROOT, cand));
        }
      }
      return require(path.resolve(base, specifier));
    }
    return require(specifier);
  }, mod, mod.exports);

  return mod.exports;
}

const posBilling = loadTsModule('shared/src/types/posBilling.ts');
const posPricing = loadTsModule('client/src/utils/posPricing.ts');
const posApiMod = loadTsModule('client/src/services/posApi.ts');

console.log('Running TDD verification: POS Food Menu catalog, billing math, unconfigured price rejection & SQL migration...');

// 1. Catalog verification: 10 exact items, exact 3 categories, and unconfigured priceInr: null in production catalog
assert.ok(Array.isArray(posBilling.POS_FOOD_MENU), 'POS_FOOD_MENU must be exported');
assert.equal(posBilling.POS_FOOD_MENU.length, 10, 'Exactly 10 POS food menu items required');

const expectedByCategory = {
  quick_bites: ['Maggi', 'Chinese Bhel', 'Sweet Corn', 'Kulhad Pizza', 'Pasta', 'Masala Khakhra'],
  beverages: ['Cold Coffee', 'Hot Coffee', 'Milkshakes'],
  desserts: ['Cupcake'],
};

for (const [cat, expectedNames] of Object.entries(expectedByCategory)) {
  const actualNames = posBilling.POS_FOOD_MENU.filter((i) => i.category === cat).map((i) => i.name);
  assert.deepEqual(actualNames, expectedNames, `Food category ${cat} items mismatch`);
}

for (const item of posBilling.POS_FOOD_MENU) {
  assert.equal(item.priceInr, null, `Production default priceInr for ${item.name} MUST be null (never invented)`);
}

// 2. Unconfigured items must fail pure billing calculation & API creation
assert.throws(
  () => {
    posPricing.calculatePosBillPricing(
      [],
      posBilling.POS_PRICING_RULES,
      posBilling.POS_SETUPS,
      [{ foodItemId: 'maggi', quantity: 2 }],
      posBilling.POS_FOOD_MENU,
    );
  },
  (err) => err instanceof Error && /not configured/i.test(err.message),
  'Submitting unconfigured price food item must throw explicit Price not configured error',
);

// 3. Test-only isolated fixture prices verify Food-only, Setup-only, Combined billing + integer math
const TEST_FIXTURE_FOOD_CATALOG = posBilling.POS_FOOD_MENU.map((item) => ({
  ...item,
  priceInr:
    item.id === 'maggi' ? 60 :
    item.id === 'cold_coffee' ? 90 :
    item.id === 'cupcake' ? 40 :
    item.id === 'pasta' ? 120 :
    null,
}));

// Food-only bill (zero setups!)
const foodOnlyPricing = posPricing.calculatePosBillPricing(
  [],
  posBilling.POS_PRICING_RULES,
  posBilling.POS_SETUPS,
  [
    { foodItemId: 'maggi', quantity: 2 },       // 120
    { foodItemId: 'cold_coffee', quantity: 1 }, // 90
  ],
  TEST_FIXTURE_FOOD_CATALOG,
);
assert.equal(foodOnlyPricing.lines.length, 0);
assert.equal(foodOnlyPricing.foodLines.length, 2);
assert.equal(foodOnlyPricing.initialSubtotalInr, 0);
assert.equal(foodOnlyPricing.extensionSubtotalInr, 0);
assert.equal(foodOnlyPricing.setupSubtotalInr, 0);
assert.equal(foodOnlyPricing.foodSubtotalInr, 210);
assert.equal(foodOnlyPricing.totalAmountInr, 210);

// Combined setup + food bill
const combinedPricing = posPricing.calculatePosBillPricing(
  [{ setupId: '50-A', playerCount: 2, initialHours: 1, extensionCount: 1 }], // 220 + 120 = 340
  posBilling.POS_PRICING_RULES,
  posBilling.POS_SETUPS,
  [
    { foodItemId: 'pasta', quantity: 1 },   // 120
    { foodItemId: 'cupcake', quantity: 2 }, // 80
  ],
  TEST_FIXTURE_FOOD_CATALOG,
);
assert.equal(combinedPricing.setupSubtotalInr, 340);
assert.equal(combinedPricing.foodSubtotalInr, 200);
assert.equal(combinedPricing.totalAmountInr, 540);
assert.equal(combinedPricing.foodCategorySubtotals.length, 2);

// Unconfigured item mixed with configured item still rejected
assert.throws(
  () => {
    posPricing.calculatePosBillPricing(
      [{ setupId: 'PC-01', playerCount: 1, initialHours: 1, extensionCount: 0 }],
      posBilling.POS_PRICING_RULES,
      posBilling.POS_SETUPS,
      [{ foodItemId: 'sweet_corn', quantity: 1 }], // still null in fixture
      TEST_FIXTURE_FOOD_CATALOG,
    );
  },
  (err) => err instanceof Error && /not configured/i.test(err.message),
);

// Snapshot creation for food-only bill with FULL_UPI
const foodSnapshot = posPricing.createPosBillSnapshot(
  {
    billId: '11111111-1111-4111-8111-111111111111',
    billNumber: 'RD-00901',
    customerName: 'Cafe Guest',
    lines: [],
    foodLines: [
      { foodItemId: 'maggi', quantity: 2 },
      { foodItemId: 'cupcake', quantity: 1 },
    ],
    payment: { mode: 'FULL_UPI' },
  },
  '2026-12-12T10:30:00Z',
  posBilling.POS_PRICING_RULES,
  posBilling.POS_SETUPS,
  TEST_FIXTURE_FOOD_CATALOG,
);
assert.equal(foodSnapshot.bill.setupSubtotalInr, 0);
assert.equal(foodSnapshot.bill.foodSubtotalInr, 160);
assert.equal(foodSnapshot.bill.totalAmountInr, 160);
assert.equal(foodSnapshot.bill.upiAmountInr, 160);
assert.equal(foodSnapshot.bill.items.length, 0);
assert.equal(foodSnapshot.bill.foodItems?.length, 2);

// Empty bill (neither setup nor food) rejected
assert.throws(() =>
  posPricing.calculatePosBillPricing([], posBilling.POS_PRICING_RULES, posBilling.POS_SETUPS, [], TEST_FIXTURE_FOOD_CATALOG),
);

// Client API rejects unconfigured price food item before hitting RPC
const { createInMemoryPosOfflineStore } = loadTsModule('client/src/services/posOfflineStore.ts');
const storage = createInMemoryPosOfflineStore();
let rpcCalled = false;
const api = posApiMod.createPosApi({
  getAuthToken: async () => 'valid-staff-token',
  invokeRpc: async () => {
    rpcCalled = true;
    return { data: null, error: null };
  },
  isOnline: () => true,
  storage,
});

await assert.rejects(
  () =>
    api.createPosBill({
      customerName: 'Blocked',
      lines: [],
      foodLines: [{ foodItemId: 'maggi', quantity: 1 }],
      payment: { mode: 'FULL_CASH' },
    }),
  (err) => err instanceof Error && /not configured/i.test(err.message),
);
assert.equal(rpcCalled, false, 'Unconfigured food item must fail fast before creating bill');

// 4. SQL migration static contract verification (null prices in seed, RLS, immutable triggers, constraints, grants)
const foodMigrationPath = path.resolve(ROOT, 'supabase/migrations/20261212120000_rd_pos_food_menu_and_billing.sql');
assert.equal(fs.existsSync(foodMigrationPath), true, 'POS food menu SQL migration must exist');
const sql = fs.readFileSync(foodMigrationPath, 'utf8');
assert.match(sql, /create\s+table\s+if\s+not\s+exists\s+public\.pos_food_items/i);
assert.match(sql, /create\s+table\s+if\s+not\s+exists\s+public\.pos_bill_food_items/i);
assert.match(sql, /price_inr\s+integer\s+null\s+check\s*\(\s*price_inr\s+is\s+null\s+or\s+price_inr\s*>\s*0\s*\)/i);
for (const name of ['Maggi', 'Chinese Bhel', 'Sweet Corn', 'Kulhad Pizza', 'Pasta', 'Masala Khakhra', 'Cold Coffee', 'Hot Coffee', 'Milkshakes', 'Cupcake']) {
  assert.ok(sql.includes(`'${name}'`), `Seed SQL must contain ${name}`);
}
assert.ok(!/values[\s\S]*'Maggi'[\s\S]*\b[1-9][0-9]*\b,\s*1\)/i.test(sql), 'Seed SQL must NOT invent nonzero prices');
assert.match(sql, /is_rd_firebase_staff\(\)/i);
assert.match(sql, /rd_pos_calculate_validated_food_lines/i);
assert.match(sql, /Price not configured/i);
assert.match(sql, /pos_bill_food_items_guard/i);
assert.match(sql, /revoke\s+all\s+on\s+function\s+public\.rd_pos_calculate_validated_food_lines\(jsonb\)\s+from\s+public,\s*anon,\s*authenticated/i);

// 5. Receipt formatter verification (food-only & combined bills, <= 32 cols, no fake setups on food-only)
const posReceipt = loadTsModule('client/src/utils/posReceiptFormatter.ts');
const combinedSnapshot = posPricing.createPosBillSnapshot(
  {
    billId: '22222222-2222-4222-8222-222222222222',
    billNumber: 'RD-00902',
    customerName: 'Aarav',
    lines: [{ setupId: '50-A', playerCount: 2, initialHours: 1, extensionCount: 0 }], // 220
    foodLines: [{ foodItemId: 'maggi', quantity: 2 }], // 120
    payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 100 }, // 100 cash + 240 upi
  },
  '2026-12-12T10:45:00Z',
  posBilling.POS_PRICING_RULES,
  posBilling.POS_SETUPS,
  TEST_FIXTURE_FOOD_CATALOG,
);

const foodOnlyTicket = posReceipt.formatPosBillReceipt(foodSnapshot.bill, {
  isReprint: false,
  printedAtIso: '2026-12-12T11:00:00Z',
});
assert.ok(foodOnlyTicket.html.includes('Maggi'), 'Food-only HTML receipt must print Maggi');
assert.ok(foodOnlyTicket.html.includes('Food Subtotal'), 'Food-only HTML receipt must print Food Subtotal');
assert.ok(!foodOnlyTicket.html.includes('SETUPS &amp; BILL DETAILS'), 'Food-only receipt must omit gaming setups block');
assert.ok(foodOnlyTicket.lines.every((l) => l.text.length <= 32), 'Food-only ESC/POS lines must wrap <= 32 cols');
const foodOnlyEscPosText = foodOnlyTicket.lines.map((l) => l.text).join('\n');
assert.match(foodOnlyEscPosText, /Maggi/i);
assert.match(foodOnlyEscPosText, /2x\s*Rs\.60|2\s*x\s*60/i);
assert.match(foodOnlyEscPosText, /FOOD\s+SUBTOTAL.*Rs\.160/i);
assert.doesNotMatch(foodOnlyEscPosText, /SETUP.*DURATION|TIME OVER|BONUS/i);

const combinedTicket = posReceipt.formatPosBillReceipt(combinedSnapshot.bill, {
  isReprint: true,
  printedAtIso: '2026-12-12T11:05:00Z',
});
const combinedEscPosText = combinedTicket.lines.map((l) => l.text).join('\n');
assert.match(combinedEscPosText, /\*\*\* REPRINT \*\*\*/);
assert.match(combinedEscPosText, /SETUP SUBTOTAL.*Rs\.220/i);
assert.match(combinedEscPosText, /FOOD SUBTOTAL.*Rs\.120/i);
assert.match(combinedEscPosText, /TOTAL BILL.*Rs\.340/i);
assert.ok(combinedTicket.lines.every((l) => l.text.length <= 32), 'Combined ESC/POS lines must wrap <= 32 cols');

// 6. Export verification with food bills (food excluded from setupRevenue, reconciled with category/daily/cash/upi)
const exporter = loadTsModule('client/src/utils/posReportExporter.ts');
const foodFinFixture = {
  timeZone: 'Asia/Kolkata',
  dateRange: 'custom',
  startDate: '2026-12-12',
  endDate: '2026-12-12',
  billCount: 2,
  totalBilledSalesInr: 500, // 220 setup + 280 food
  totalSetupSalesInr: 220,
  totalFoodSalesInr: 280,
  totalCashInr: 100,
  totalUpiInr: 400,
  totalReceivedInr: 500,
  paymentBreakdown: {
    fullCashCount: 0,
    fullCashTotalInr: 0,
    fullUpiCount: 1,
    fullUpiTotalInr: 160,
    partialSplitCount: 1,
    partialCashInr: 100,
    partialUpiInr: 240,
    partialTotalInr: 340,
    ledgerCashInr: 100,
    ledgerUpiInr: 400,
  },
  setupRevenue: [
    {
      setupId: '50-A',
      setupCode: '50-A',
      setupName: '50-A',
      category: '50_ps5',
      categoryLabel: '50-inch PS5',
      billCount: 1,
      totalPlayers: 2,
      totalHours: 1,
      totalExtensions: 0,
      initialRevenueInr: 220,
      extensionRevenueInr: 0,
      totalRevenueInr: 220,
    },
  ],
  foodRevenue: [
    { foodItemId: 'maggi', foodName: 'Maggi', category: 'quick_bites', categoryLabel: 'Quick Bites', billCount: 2, totalQuantity: 4, totalRevenueInr: 240 },
    { foodItemId: 'cupcake', foodName: 'Cupcake', category: 'desserts', categoryLabel: 'Desserts', billCount: 1, totalQuantity: 1, totalRevenueInr: 40 },
  ],
  categoryRevenue: [
    { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 1, totalRevenueInr: 220 },
    { category: 'quick_bites', categoryLabel: 'Quick Bites', billCount: 2, totalRevenueInr: 240 },
    { category: 'desserts', categoryLabel: 'Desserts', billCount: 1, totalRevenueInr: 40 },
  ],
  dailyBreakdown: [
    { businessDate: '2026-12-12', billCount: 2, totalBilledSalesInr: 500, totalSetupSalesInr: 220, totalFoodSalesInr: 280, totalCashInr: 100, totalUpiInr: 400, totalReceivedInr: 500 },
  ],
};

const foodCsv = exporter.exportPosFinancialsToCsv({
  financials: foodFinFixture,
  bills: [foodSnapshot.bill, combinedSnapshot.bill],
  csvType: 'bill_details',
  includeBom: false,
});
assert.match(foodCsv.content, /Food Items/);
assert.match(foodCsv.content, /Maggi x2/);

const foodSetupCsv = exporter.exportPosFinancialsToCsv({
  financials: foodFinFixture,
  csvType: 'setup_revenue',
  includeBom: false,
});
assert.ok(!foodSetupCsv.content.includes('Maggi'), 'Food must never appear in Setup-wise Revenue CSV');
const setupCsvRowTotal = Number(foodSetupCsv.content.trim().split(/\r?\n/)[1].split(',')[10]);
assert.equal(setupCsvRowTotal, 220, 'Setup CSV total must equal totalSetupSalesInr (220), not totalBilledSalesInr (500)');

const foodXlsx = await exporter.exportPosFinancialsToExcel({
  financials: foodFinFixture,
  bills: [foodSnapshot.bill, combinedSnapshot.bill],
  generatedAtIso: '2026-12-12T12:00:00Z',
});
assert.ok(foodXlsx.bytes.byteLength > 4000);

const foodPdf = await exporter.exportPosFinancialsToPdf({
  financials: foodFinFixture,
  bills: [foodSnapshot.bill, combinedSnapshot.bill],
  generatedAtIso: '2026-12-12T12:00:00Z',
});
assert.match(new TextDecoder().decode(foodPdf.bytes.slice(0, 8)), /^%PDF-1\./);

console.log('✅ All POS Food Menu TDD foundation, receipt, and export checks passed.');
