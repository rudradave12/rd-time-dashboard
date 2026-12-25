import assert from 'node:assert/strict';
import {
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
  POS_SETUPS,
} from '../shared/dist/index.js';
import {
  PosPricingValidationError,
  buildPosPaymentEntries,
  calculateCategorySubtotals,
  calculateExtensionCharge,
  calculateInitialCharge,
  calculatePosBillPricing,
  calculatePosCorrectionReconciliation,
  calculatePosLineCharge,
  calculatePosPaymentSplit,
  createPosBillSnapshot,
  derivePosPaymentMode,
  formatRdBillNumber,
  getPosIstBusinessDate,
  getPosPricingRule,
  getPosSetup,
  resolvePosPaymentInput,
  validatePosPaymentAmounts,
} from '../client/src/utils/posPricing.ts';

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 2 INDEPENDENT POS BILLING UNIT TESTS');
console.log('====================================================================\n');

// ---------------------------------------------------------------------------
// 1. Setup Catalog, Pricing Matrix & Short RD Bill ID Formatting
// ---------------------------------------------------------------------------
console.log('--- 1. Approved 16 Setups, 25 Rules & RD Bill ID Format ---');

runTest('Authoritative POS catalog contains exact 16 setups across 6 categories', () => {
  assert.equal(POS_SETUPS.length, 16);
  const byCategory = new Map();
  for (const setup of POS_SETUPS) {
    const list = byCategory.get(setup.category) || [];
    list.push(setup.id);
    byCategory.set(setup.category, list);
  }
  assert.deepEqual(byCategory.get('32_ps4'), ['32-A', '32-B', '32-C']);
  assert.deepEqual(byCategory.get('50_ps5'), ['50-A', '50-B']);
  assert.deepEqual(byCategory.get('50_ps4'), ['50-C']);
  assert.deepEqual(byCategory.get('65_ps5'), ['65-A', '65-B']);
  assert.deepEqual(byCategory.get('pro_pc'), ['Pro-01', 'Pro-02']);
  assert.deepEqual(byCategory.get('regular_pc'), ['PC-01', 'PC-02', 'PC-03', 'PC-04', 'PC-05', 'PC-06']);
});

runTest('Verify all 25 setup-player pricing combinations match owner approved matrix', () => {
  const expectedCases = [
    { setupId: '32-A', playerCount: 1, hourly: 100, ext30: 50, cat: '32_ps4' },
    { setupId: '32-B', playerCount: 1, hourly: 100, ext30: 50, cat: '32_ps4' },
    { setupId: '32-C', playerCount: 1, hourly: 100, ext30: 50, cat: '32_ps4' },
    { setupId: '50-A', playerCount: 1, hourly: 130, ext30: 70, cat: '50_ps5' },
    { setupId: '50-A', playerCount: 2, hourly: 220, ext30: 120, cat: '50_ps5' },
    { setupId: '50-B', playerCount: 1, hourly: 130, ext30: 70, cat: '50_ps5' },
    { setupId: '50-B', playerCount: 2, hourly: 220, ext30: 120, cat: '50_ps5' },
    { setupId: '50-C', playerCount: 1, hourly: 120, ext30: 60, cat: '50_ps4' },
    { setupId: '50-C', playerCount: 2, hourly: 200, ext30: 100, cat: '50_ps4' },
    { setupId: '65-A', playerCount: 1, hourly: 200, ext30: 100, cat: '65_ps5' },
    { setupId: '65-A', playerCount: 2, hourly: 250, ext30: 130, cat: '65_ps5' },
    { setupId: '65-A', playerCount: 3, hourly: 300, ext30: 150, cat: '65_ps5' },
    { setupId: '65-A', playerCount: 4, hourly: 400, ext30: 200, cat: '65_ps5' },
    { setupId: '65-B', playerCount: 1, hourly: 200, ext30: 100, cat: '65_ps5' },
    { setupId: '65-B', playerCount: 2, hourly: 250, ext30: 130, cat: '65_ps5' },
    { setupId: '65-B', playerCount: 3, hourly: 300, ext30: 150, cat: '65_ps5' },
    { setupId: '65-B', playerCount: 4, hourly: 400, ext30: 200, cat: '65_ps5' },
    { setupId: 'Pro-01', playerCount: 1, hourly: 130, ext30: 70, cat: 'pro_pc' },
    { setupId: 'Pro-02', playerCount: 1, hourly: 130, ext30: 70, cat: 'pro_pc' },
    { setupId: 'PC-01', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
    { setupId: 'PC-02', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
    { setupId: 'PC-03', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
    { setupId: 'PC-04', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
    { setupId: 'PC-05', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
    { setupId: 'PC-06', playerCount: 1, hourly: 100, ext30: 50, cat: 'regular_pc' },
  ];

  assert.equal(expectedCases.length, 25);
  for (const tc of expectedCases) {
    const { setup, rule } = getPosPricingRule(tc.setupId, tc.playerCount);
    assert.equal(setup.category, tc.cat);
    assert.equal(rule.hourlyRateInr, tc.hourly);
    assert.equal(rule.extensionRate30mInr, tc.ext30);
  }
});

runTest('Does not silently map PC-01 to Pro PC or legacy station IDs, and formats RD-00001 IDs', () => {
  assert.equal(getPosSetup('PC-01').category, 'regular_pc');
  assert.equal(getPosSetup('Pro-01').category, 'pro_pc');
  assert.throws(() => getPosSetup('pc-01'), PosPricingValidationError);
  assert.throws(() => getPosSetup('32-D'), PosPricingValidationError);

  assert.equal(formatRdBillNumber(1), 'RD-00001');
  assert.equal(formatRdBillNumber(42), 'RD-00042');
  assert.equal(formatRdBillNumber(100000), 'RD-100000');
  assert.throws(() => formatRdBillNumber(0), PosPricingValidationError);

  assert.equal(getPosIstBusinessDate(Date.parse('2026-09-15T23:45:00+05:30')), '2026-09-15');
});

// ---------------------------------------------------------------------------
// 2. Pricing Formula, Billing Extensions & Multi-Setup Bill Calculations
// ---------------------------------------------------------------------------
console.log('\n--- 2. Hourly Pricing, 30m Billing Extensions & Multi-Setup Bills ---');

runTest('Hourly pricing & 30-minute billing extensions calculate exact integer INR', () => {
  assert.equal(calculateInitialCharge(100, 1), 100);
  assert.equal(calculateExtensionCharge(70, 2), 140);

  const line = calculatePosLineCharge({
    setupId: '50-A',
    playerCount: 1,
    initialHours: 1,
    extensionCount: 2,
  });
  assert.equal(line.initialAmountInr, 130);
  assert.equal(line.extensionAmountInr, 140);
  assert.equal(line.lineTotalInr, 270);
  assert.equal(line.totalDurationMinutes, 120);
});

runTest('Multi-setup bill with all 6 categories computes subtotals and combined total', () => {
  const billPricing = calculatePosBillPricing([
    { setupId: '32-A', playerCount: 1, initialHours: 2, extensionCount: 1 }, // 200 + 50 = 250
    { setupId: '32-B', playerCount: 1, initialHours: 1, extensionCount: 0 }, // 100
    { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 2 }, // 440 + 240 = 680
    { setupId: '50-C', playerCount: 2, initialHours: 1, extensionCount: 1 }, // 200 + 100 = 300
    { setupId: '65-A', playerCount: 3, initialHours: 2, extensionCount: 1 }, // 600 + 150 = 750
    { setupId: 'Pro-01', playerCount: 1, initialHours: 3, extensionCount: 1 }, // 390 + 70 = 460
    { setupId: 'PC-04', playerCount: 1, initialHours: 2, extensionCount: 2 }, // 200 + 100 = 300
  ]);

  assert.equal(billPricing.initialSubtotalInr, 2130);
  assert.equal(billPricing.extensionSubtotalInr, 710);
  assert.equal(billPricing.totalAmountInr, 2840);
  assert.equal(
    billPricing.categorySubtotals.reduce((acc, c) => acc + c.subtotalInr, 0),
    billPricing.totalAmountInr,
  );
});

runTest('Pricing validation rejects invalid setups, capacities, hours, extensions, and duplicates', () => {
  assert.throws(() => getPosPricingRule('INVALID', 1), PosPricingValidationError);
  assert.throws(() => getPosPricingRule('32-A', 2), PosPricingValidationError);
  assert.throws(() => getPosPricingRule('50-A', 3), PosPricingValidationError);
  assert.throws(() => getPosPricingRule('50-C', 3), PosPricingValidationError);
  assert.throws(() => getPosPricingRule('65-A', 5), PosPricingValidationError);
  assert.throws(() => calculateInitialCharge(100, 0), PosPricingValidationError);
  assert.throws(() => calculateExtensionCharge(50, -1), PosPricingValidationError);
  assert.throws(() => calculatePosBillPricing([]), PosPricingValidationError);
  assert.throws(
    () => calculatePosBillPricing([
      { setupId: '50-A', playerCount: 1, initialHours: 1 },
      { setupId: '50-A', playerCount: 2, initialHours: 1 },
    ]),
    PosPricingValidationError,
  );
  assert.throws(
    () => calculateCategorySubtotals([
      { category: '32_ps4', categoryLabel: '32-inch PS4', playerCount: 1, initialAmountInr: 100, extensionAmountInr: 50, lineTotalInr: 140 },
    ]),
    PosPricingValidationError,
  );
});

runTest('Historical bill snapshot remains immutable if pricing rules change later & carries zero session fields', () => {
  const result = createPosBillSnapshot(
    {
      billId: '11111111-1111-4111-8111-111111111111',
      billNumber: 'RD-00001',
      customerName: 'Aarav',
      lines: [
        { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 }, // 560
      ],
      payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
    },
    '2026-09-15T11:30:00+05:30',
  );

  assert.equal(result.bill.billNumber, 'RD-00001');
  assert.equal(result.bill.totalAmountInr, 560);
  assert.equal(result.bill.cashAmountInr, 200);
  assert.equal(result.bill.upiAmountInr, 360);
  assert.equal(result.bill.totalReceivedInr, 560);
  assert.equal(result.bill.paymentStatus, 'PAID');
  assert.equal(result.bill.pricingVersion, POS_PRICING_VERSION);
  assert.equal('startTimeIso' in result.bill, false);
  assert.equal('hardCloseTimeIso' in result.bill, false);
  assert.equal('bookedEndTimeIso' in result.bill, false);
  assert.equal('bookingId' in result.bill, false);
  assert.equal('sessionId' in result.bill, false);

  const updatedFutureRules = POS_PRICING_RULES.map((rule) =>
    rule.id === 'pos-rule-50-ps5-2p'
      ? { ...rule, hourlyRateInr: 300, extensionRate30mInr: 160 }
      : rule,
  );
  const newQuote = calculatePosBillPricing(
    [{ setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 }],
    updatedFutureRules,
  );
  assert.equal(newQuote.totalAmountInr, 760);
  assert.equal(result.bill.totalAmountInr, 560);
});

// ---------------------------------------------------------------------------
// 3. Payment Calculation, Atomic Split & Staff Correction Reconciliation
// ---------------------------------------------------------------------------
console.log('\n--- 3. Payment Splits & Staff Correction Ledger Reconciliation ---');

runTest('Cash, UPI, and Partial Cash + UPI calculate exact splits and build separate ledger entries', () => {
  const fullCash = calculatePosPaymentSplit(500, 'FULL_CASH');
  assert.equal(fullCash.cashAmountInr, 500);
  assert.equal(fullCash.upiAmountInr, 0);
  assert.equal(buildPosPaymentEntries('b1', fullCash)[0].method, 'CASH');

  const fullUpi = calculatePosPaymentSplit(500, 'FULL_UPI');
  assert.equal(fullUpi.cashAmountInr, 0);
  assert.equal(fullUpi.upiAmountInr, 500);
  assert.equal(buildPosPaymentEntries('b2', fullUpi)[0].method, 'UPI');

  const split = calculatePosPaymentSplit(500, 'PARTIAL_CASH_UPI', 200);
  assert.equal(split.cashAmountInr, 200);
  assert.equal(split.upiAmountInr, 300);
  assert.equal(split.totalReceivedInr, 500);
  const splitEntries = buildPosPaymentEntries('b3', split, { markAsReceived: true });
  assert.equal(splitEntries.length, 2);
  assert.equal(splitEntries[0].method, 'CASH');
  assert.equal(splitEntries[1].method, 'UPI');
});

runTest('Rejects empty bills, negative total/cash/UPI, overpayment, and mismatched payment splits', () => {
  assert.throws(() => calculatePosBillPricing([]), PosPricingValidationError);
  assert.throws(() => calculatePosPaymentSplit(-10, 'FULL_CASH'), PosPricingValidationError);
  assert.throws(() => calculatePosPaymentSplit(0, 'PARTIAL_WALLET', 0, 0), PosPricingValidationError);
  assert.throws(() => calculatePosPaymentSplit(500, 'PARTIAL_CASH_UPI', -10), PosPricingValidationError);
  assert.throws(() => calculatePosPaymentSplit(500, 'PARTIAL_CASH_UPI', 550), PosPricingValidationError);
  assert.throws(() => derivePosPaymentMode(500, 200, 200), PosPricingValidationError);
  assert.throws(
    () => resolvePosPaymentInput(500, { mode: 'FULL_CASH', cashAmountInr: 200, upiAmountInr: 300 }),
    PosPricingValidationError,
  );
  assert.equal(validatePosPaymentAmounts(500, 200, 300).valid, true);
  assert.equal(validatePosPaymentAmounts(500, 200, 250).valid, false);
});

runTest('Correction reconciliation recalculates line prices & produces signed Cash/UPI deltas without discarding history', () => {
  // Original: 50-A 1P 1h = 130 (FULL_CASH 130)
  // Corrected: 50-A 1P 1h + 1x30m ext = 200, paid 50 Cash + 150 UPI
  const corr = calculatePosCorrectionReconciliation({
    billId: '11111111-1111-4111-8111-111111111111',
    existingTotalInr: 130,
    existingCashInr: 130,
    existingUpiInr: 0,
    correctedLines: [{ setupId: '50-A', playerCount: 1, initialHours: 1, extensionCount: 1 }],
    correctedCashInr: 50,
    correctedUpiInr: 150,
    correctionId: 'corr-1',
  });

  assert.equal(corr.correctedPricing.totalAmountInr, 200);
  assert.equal(corr.correctedPaymentMode, 'PARTIAL_CASH_UPI');
  assert.equal(corr.cashDeltaInr, -80);
  assert.equal(corr.upiDeltaInr, 150);
  assert.equal(corr.adjustmentEntries.length, 2);
  assert.equal(corr.adjustmentEntries[0].entryType, 'CORRECTION_ADJUSTMENT');
  assert.equal(corr.adjustmentEntries[0].amountInr, -80);
  assert.equal(corr.adjustmentEntries[1].amountInr, 150);

  // Sum of initial + deltas must match corrected totals cleanly
  assert.equal(130 + corr.cashDeltaInr, 50);
  assert.equal(0 + corr.upiDeltaInr, 150);

  // Reject invalid split on correction
  assert.throws(() => calculatePosCorrectionReconciliation({
    billId: '11111111-1111-4111-8111-111111111111',
    existingTotalInr: 130,
    existingCashInr: 130,
    existingUpiInr: 0,
    correctedLines: [{ setupId: '50-A', playerCount: 1, initialHours: 1, extensionCount: 1 }],
    correctedCashInr: 50,
    correctedUpiInr: 100, // sums to 150 != 200
  }), PosPricingValidationError);
});

console.log('\n--------------------------------------------------------------------');
console.log(`POS Billing Phase 2 Unit Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
