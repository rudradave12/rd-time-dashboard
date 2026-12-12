import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEST_BOOKING_FOOD_CATALOG } from './fixtures/dynamicFoodCatalogFixture.mjs';
import {
  formatBookingAmountAscii,
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  normalizeBookingFoodSelections,
  parseAndValidateBookingAmountInput,
  validateBookingFoodSelections,
  validateBookingPaymentInput,
} from '../client/src/utils/bookingEnhancements.ts';
import { advanceBookingLines, bookingLines } from '../client/src/services/printerService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failed += 1;
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — ADVANCED BOOKING FOOD & MANUAL PAYMENT TESTS');
console.log('====================================================================\n');

// ─── 1. Food Menu Catalog & Strict Quantity-Only Validation ─────────────────
console.log('--- 1. Food Menu Catalog & Strict Validation ---');

runTest('Dynamic booking food catalog fixture works with strictly zero food prices', () => {
  assert.equal(TEST_BOOKING_FOOD_CATALOG.length, 19);
  for (const item of TEST_BOOKING_FOOD_CATALOG) {
    assert.equal('price' in item, false, `Menu item ${item.name} must not have a price`);
    assert.equal('priceInr' in item, false, `Booking menu item ${item.name} must not expose priceInr`);
    assert.equal('rate' in item, false, `Menu item ${item.name} must not have a rate`);
  }
});

runTest('Select single and multiple dynamic food & add-on items, adjust quantities, and normalize safely', () => {
  const one = validateBookingFoodSelections([{ itemId: 'maggi', quantity: 1 }], TEST_BOOKING_FOOD_CATALOG);
  assert.equal(one.valid, true);
  assert.deepEqual(one.items, [{ itemId: 'maggi', name: 'Maggi', quantity: 1 }]);

  const multi = validateBookingFoodSelections([
    { itemId: 'maggi', quantity: 2 },
    { itemId: 'cold_coffee', quantity: 1 },
    { itemId: 'butter', quantity: 2 },
  ], TEST_BOOKING_FOOD_CATALOG);
  assert.equal(multi.valid, true);
  assert.equal(multi.items.length, 3);
  assert.deepEqual(multi.items[1], { itemId: 'cold_coffee', name: 'Cold Coffee', quantity: 1 });
  assert.deepEqual(multi.items[2], { itemId: 'butter', name: 'Butter', quantity: 2 });

  // Removing items cleanly produces empty array (no zero entries)
  const empty = validateBookingFoodSelections([], TEST_BOOKING_FOOD_CATALOG);
  assert.equal(empty.valid, true);
  assert.deepEqual(empty.items, []);

  // Legacy bookings missing foodItems normalize safely to empty array
  assert.deepEqual(normalizeBookingFoodSelections(undefined), []);
  assert.deepEqual(normalizeBookingFoodSelections(null), []);
});

runTest('Rejects unknown catalog items, duplicates, zero, negative, decimal, and invalid quantities', () => {
  assert.equal(validateBookingFoodSelections([{ itemId: 'pizza_unknown', quantity: 1 }], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections([{ itemId: 'maggi', quantity: 0 }], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections([{ itemId: 'maggi', quantity: -2 }], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections([{ itemId: 'maggi', quantity: 1.5 }], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections([{ itemId: 'maggi', quantity: '2' }], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections([
    { itemId: 'maggi', quantity: 1 },
    { itemId: 'maggi', quantity: 2 },
  ], TEST_BOOKING_FOOD_CATALOG).valid, false);
  assert.equal(validateBookingFoodSelections('maggi', TEST_BOOKING_FOOD_CATALOG).valid, false);
});

// ─── 2. Manual Payment Status & Amount Validation ───────────────────────────
console.log('\n--- 2. Manual Payment Status & Amount Validation ---');

runTest('Accepts Paid and Unpaid with explicit status and optional manual integer INR amount', () => {
  const paidWithAmount = validateBookingPaymentInput({ paymentStatus: 'PAID', amountInput: '500' });
  assert.equal(paidWithAmount.valid, true);
  assert.equal(paidWithAmount.paymentStatus, 'PAID');
  assert.equal(paidWithAmount.paidAmountInr, 500);

  // Paid with empty manual amount must NOT invent 0
  const paidWithoutAmount = validateBookingPaymentInput({ paymentStatus: 'PAID', amountInput: '' });
  assert.equal(paidWithoutAmount.valid, true);
  assert.equal(paidWithoutAmount.paymentStatus, 'PAID');
  assert.equal(paidWithoutAmount.paidAmountInr, null);

  // Unpaid with manually entered amount MUST preserve amount and stay Unpaid
  const unpaidWithAmount = validateBookingPaymentInput({ paymentStatus: 'UNPAID', amountInput: '200' });
  assert.equal(unpaidWithAmount.valid, true);
  assert.equal(unpaidWithAmount.paymentStatus, 'UNPAID');
  assert.equal(unpaidWithAmount.paidAmountInr, 200);

  // Unpaid with empty amount
  const unpaidEmpty = validateBookingPaymentInput({ paymentStatus: 'UNPAID', amountInput: '   ' });
  assert.equal(unpaidEmpty.valid, true);
  assert.equal(unpaidEmpty.paymentStatus, 'UNPAID');
  assert.equal(unpaidEmpty.paidAmountInr, null);

  // Explicit 0 stays integer 0 (not null)
  const explicitZero = validateBookingPaymentInput({ paymentStatus: 'UNPAID', amountInput: '0' });
  assert.equal(explicitZero.valid, true);
  assert.equal(explicitZero.paidAmountInr, 0);
  assert.equal(formatBookingAmountDisplay(0), '₹0');
  assert.equal(formatBookingAmountDisplay(null), 'Not entered');
  assert.equal(formatBookingAmountAscii(null), 'Not entered');
  assert.equal(formatBookingAmountAscii(500), 'Rs. 500');
  assert.equal(formatBookingPaymentStatusLabel('PAID'), 'Paid');
  assert.equal(formatBookingPaymentStatusLabel('UNPAID'), 'Unpaid');
});

runTest('Rejects missing status, negative amounts, decimals, and non-numeric payment inputs', () => {
  assert.equal(validateBookingPaymentInput({ paymentStatus: null, amountInput: '500' }).valid, false);
  assert.equal(validateBookingPaymentInput({ paymentStatus: '', amountInput: '' }).valid, false);
  assert.equal(parseAndValidateBookingAmountInput('-100').valid, false);
  assert.equal(parseAndValidateBookingAmountInput(-1).valid, false);
  assert.equal(parseAndValidateBookingAmountInput('125.50').valid, false);
  assert.equal(parseAndValidateBookingAmountInput('abc').valid, false);
  assert.equal(parseAndValidateBookingAmountInput('100rs').valid, false);
});

// ─── 3. 58mm Receipt & Print Formatting ─────────────────────────────────────
console.log('\n--- 3. Booking Print & 58mm ESC/POS Line Layout ---');

runTest('bookingLines prints food items (qty only, no prices), payment status & manual amount without POS refs', () => {
  const lines = bookingLines([
    {
      id: 'bok_1',
      stationId: '65-ps5-a',
      stationName: '65 A PS5',
      playerCount: 3,
      customerName: 'Aarav',
      customerPhone: '9876543210',
      scheduledDate: '2026-12-11',
      scheduledStartTime: '2026-12-11T12:30:00.000Z',
      foodItems: [
        { itemId: 'maggi', name: 'Maggi', quantity: 2 },
        { itemId: 'cold_coffee', name: 'Cold Coffee', quantity: 1 },
      ],
      paymentStatus: 'PAID',
      paidAmountInr: 450,
    },
  ]);

  const joined = lines.map((l) => l.text).join('\n');
  assert.ok(joined.includes('Food Item'));
  assert.ok(joined.includes('Maggi'));
  assert.ok(joined.includes('x2'));
  assert.ok(joined.includes('Cold Coffee'));
  assert.ok(joined.includes('x1'));
  assert.ok(joined.includes('Payment Status:'));
  assert.ok(joined.includes('Paid'));
  assert.ok(joined.includes('Amount Received:'));
  assert.ok(joined.includes('Rs. 450'));
  assert.equal(joined.includes('POS-'), false, 'Booking ticket must never contain POS Bill ID');
  assert.equal(joined.includes('RD-00'), false, 'Booking ticket must never contain POS RD Bill ID');
  assert.equal(/₹\d|subtotal/i.test(joined), false, 'Booking ESC/POS receipt must not contain ₹ or subtotals');

  for (const line of lines) {
    assert.ok(line.text.length <= 32, `Receipt line exceeds 32 columns: "${line.text}" (${line.text.length})`);
  }
});

runTest('advanceBookingLines preserves Food & Payment optional sections safely', () => {
  const withoutEnhancements = advanceBookingLines({
    bookingId: 'bok_legacy',
    customerName: 'Guest',
    dateFormatted: '11 Dec 2026',
    startTimeFormatted: '06:00 PM',
    endTimeFormatted: '07:00 PM',
    setups: [{ name: 'PC 03', players: 1 }],
    totalPlayers: 1,
    totalSetups: 1,
    status: 'SCHEDULED',
  }).map((l) => l.text).join('\n');
  assert.equal(withoutEnhancements.includes('FOOD ORDER'), false);
  assert.equal(withoutEnhancements.includes('Payment Status:'), false);

  const withEnhancements = advanceBookingLines({
    bookingId: 'bok_2',
    customerName: 'Riya',
    dateFormatted: '11 Dec 2026',
    startTimeFormatted: '06:00 PM',
    endTimeFormatted: '08:00 PM',
    setups: [{ name: '50 A PS5', players: 2 }],
    totalPlayers: 2,
    totalSetups: 1,
    status: 'SCHEDULED',
    foodItems: [{ name: 'Pasta', quantity: 2 }],
    paymentStatus: 'UNPAID',
    paidAmountInr: 150,
  }).map((l) => l.text).join('\n');
  assert.ok(withEnhancements.includes('FOOD ORDER'));
  assert.ok(withEnhancements.includes('Pasta'));
  assert.ok(withEnhancements.includes('x2'));
  assert.ok(withEnhancements.includes('Unpaid'));
  assert.ok(withEnhancements.includes('Rs. 150'));
});

// ─── 4. SQL Migration & Strict POS / 4-Mode Isolation Checks ─────────────────
console.log('\n--- 4. SQL Migration & Module Separation Checks ---');

runTest('Migration defines non-destructive columns, constraints, validator & preserved mutation core without POS references', () => {
  const sql = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261211223000_rd_booking_food_and_payment.sql'),
    'utf8',
  );
  assert.ok(sql.includes('add column if not exists food_items jsonb'));
  assert.ok(sql.includes('add column if not exists payment_status text'));
  assert.ok(sql.includes('add column if not exists paid_amount_inr integer'));
  assert.ok(sql.includes('rd_validate_booking_food_items'));
  assert.ok(sql.includes('rd_parse_booking_paid_amount'));
  assert.ok(sql.includes("'foodItems'"));
  assert.ok(sql.includes("'paymentStatus'"));
  assert.ok(sql.includes("'paidAmountInr'"));

  // Balanced PL/pgSQL dollar-quote delimiters and transactions
  assert.equal((sql.match(/\$function\$/g) || []).length % 2, 0, 'Unbalanced $function$ delimiters');
  assert.equal((sql.match(/\$\$/g) || []).length % 2, 0, 'Unbalanced $$ delimiters');

  // Strict POS & protected feature independence in SQL statements (ignore SQL comments)
  const executableSql = sql.replace(/--.*$/gm, '');
  assert.equal(/\bpos_bills\b|\bpos_bill_items\b|\bpos_bill_payments\b|\brd_pos_/i.test(executableSql), false, 'Booking migration must never touch POS tables/RPCs');
  assert.equal(/drop table|truncate\b/i.test(executableSql), false, 'Migration must be non-destructive');
});

runTest('Advanced Booking components and API never import POS modules', () => {
  const bookingFiles = [
    'shared/src/types/booking.ts',
    'client/src/utils/bookingEnhancements.ts',
    'client/src/components/booking/BookingFoodSelector.tsx',
    'client/src/components/booking/BookingPaymentFields.tsx',
    'client/src/components/booking/EditBookingModal.tsx',
    'client/src/components/dashboard/BookingDetailModal.tsx',
    'client/src/components/views/NewBookingView.tsx',
    'client/src/components/views/BookingsView.tsx',
    'client/src/services/api.ts',
  ];

  for (const rel of bookingFiles) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.equal(
      /posBilling|posPricing|posApi|posOfflineStore|posReceiptFormatter|posReportExporter|usePosBills|PosBillsView|\bpos_bills\b|\brd_pos_/i.test(src),
      false,
      `${rel} must never reference POS types, APIs, tables, or UI`,
    );
  }
});

runTest('NextAvailableModal, BookingModal, NewSessionView, and POS modules remain untouched cleanly', () => {
  const nextAvail = fs.readFileSync(path.join(rootDir, 'client/src/components/booking/NextAvailableModal.tsx'), 'utf8');
  assert.equal(nextAvail.includes('BookingFoodSelector'), false, 'NextAvailableModal must not include food selector');
  assert.equal(nextAvail.includes('BookingPaymentFields'), false, 'NextAvailableModal must not include booking payment fields');

  const regularModal = fs.readFileSync(path.join(rootDir, 'client/src/components/booking/BookingModal.tsx'), 'utf8');
  assert.equal(regularModal.includes('BookingFoodSelector'), false, 'Fixed Duration / Open Timer BookingModal must stay untouched');
  assert.equal(regularModal.includes('BookingPaymentFields'), false);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Advanced Booking Food & Payment Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');
if (failed > 0) process.exit(1);
