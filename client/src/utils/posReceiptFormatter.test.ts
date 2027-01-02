import test from 'node:test';
import assert from 'node:assert/strict';
import type { PosBill } from '@rd-dashboard/shared';
import {
  formatPosBillEscPos,
  formatPosBillHtml,
  formatPosBillReceipt,
  formatProvisionalSessionSlip,
} from './posReceiptFormatter.ts';

function buildSampleBill(overrides: Partial<PosBill> = {}): PosBill {
  return {
    id: 'pos-bill-900',
    billNumber: 'RD-00900',
    businessDate: '2026-12-15',
    createdAtIso: '2026-12-15T15:40:00+05:30',
    updatedAtIso: '2026-12-15T15:40:00+05:30',
    customerName: 'Rohan Kulkarni',
    customerPhone: '9820112233',
    paymentStatus: 'PAID',
    paymentMode: 'PARTIAL_CASH_UPI',
    categorySubtotals: [],
    initialSubtotalInr: 360,
    extensionSubtotalInr: 120,
    setupSubtotalInr: 480,
    foodSubtotalInr: 410,
    totalAmountInr: 890,
    cashAmountInr: 390,
    upiAmountInr: 500,
    totalReceivedInr: 890,
    correctionCount: 0,
    currency: 'INR',
    pricingVersion: 'v1',
    version: 1,
    createdBy: 'Counter Staff',
    items: [
      {
        id: 'si-1',
        billId: 'pos-bill-900',
        setupId: '50-A',
        setupCodeSnapshot: '50-A',
        setupNameSnapshot: '50-A',
        categorySnapshot: '50_ps5',
        categoryLabelSnapshot: '50-inch PS5 VIP Lounge Console Setup',
        platformSnapshot: 'PS5',
        playerCount: 2,
        initialHours: 2,
        initialDurationMinutes: 120,
        extensionCount: 1,
        extensionDurationMinutes: 30,
        totalDurationMinutes: 150,
        hourlyRateSnapshotInr: 180,
        extensionRate30mSnapshotInr: 120,
        initialAmountInr: 360,
        extensionAmountInr: 120,
        lineTotalInr: 480,
        pricingVersionSnapshot: 'v1',
        createdAtIso: '2026-12-15T15:40:00+05:30',
      },
    ],
    foodItems: [
      {
        id: 'fi-1',
        billId: 'pos-bill-900',
        foodItemId: 'food-long-1',
        foodNameSnapshot: 'Double Loaded Peri Peri Cheese Fries with Jalapeno Dip (Large)',
        categorySnapshot: 'snacks',
        categoryLabelSnapshot: 'Snacks',
        categoryIdSnapshot: 'cat-snacks',
        itemTypeSnapshot: 'FOOD',
        quantity: 2,
        unitPriceSnapshotInr: 175,
        lineTotalInr: 350,
        sortOrder: 1,
        createdAtIso: '2026-12-15T15:40:00+05:30',
      },
      {
        id: 'fi-2',
        billId: 'pos-bill-900',
        foodItemId: 'addon-1',
        foodNameSnapshot: 'Extra Melted Cheddar Cheese Sauce Add-on',
        categorySnapshot: 'addons',
        categoryLabelSnapshot: 'Extra Add-ons',
        categoryIdSnapshot: 'cat-addons',
        itemTypeSnapshot: 'ADD_ON',
        quantity: 2,
        unitPriceSnapshotInr: 30,
        lineTotalInr: 60,
        sortOrder: 2,
        createdAtIso: '2026-12-15T15:40:00+05:30',
      },
    ],
    payments: [],
    ...overrides,
  };
}

test('58mm HTML receipt preserves full long food and setup names without truncation and uses structured pricing rows', () => {
  const bill = buildSampleBill();
  const html = formatPosBillHtml(bill);

  // Full names preserved intact with zero truncation/ellipsis
  assert.ok(html.includes('Double Loaded Peri Peri Cheese Fries with Jalapeno Dip (Large)'));
  assert.ok(html.includes('Extra Melted Cheddar Cheese Sauce Add-on [Add-on]'));
  assert.ok(html.includes('50-A (50-inch PS5 VIP Lounge Console Setup)'));
  assert.ok(!html.includes('...'));

  // Compact header (no logo image by default) and essential sections
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('RD GAME ZONE'));
  assert.ok(html.includes('NO GAMER NO ENTRY'));
  assert.ok(html.includes('POS BILL RECEIPT'));
  assert.ok(html.includes('RD-00900'));
  assert.ok(html.includes('Rohan Kulkarni'));
  assert.ok(html.includes('9820112233'));

  // Structured pricing rows, subtotals, grand total, and payment summary
  assert.ok(html.includes('rcpt-line-name'));
  assert.ok(html.includes('rcpt-line-pricing'));
  assert.ok(html.includes('rcpt-line-amt'));
  assert.ok(html.includes('2 &times; &#8377;175'));
  assert.ok(html.includes('&#8377;350'));
  assert.ok(html.includes('Setup Subtotal'));
  assert.ok(html.includes('Food Subtotal'));
  assert.ok(html.includes('TOTAL BILL'));
  assert.ok(html.includes('&#8377;890'));
  assert.ok(html.includes('PAYMENT SUMMARY'));
  assert.ok(html.includes('CASH + UPI'));
  assert.ok(html.includes('&#8377;390'));
  assert.ok(html.includes('&#8377;500'));
  assert.ok(html.includes('THANK YOU FOR GAMING AT RD!'));
});

test('58mm ESC/POS receipt wraps long item names cleanly across 32-column lines without dropping words', () => {
  const bill = buildSampleBill();
  const lines = formatPosBillEscPos(bill);
  const fullText = lines.map((l) => l.text).join('\n');

  // Every line respects 58mm thermal column widths (32 normal, 16 large)
  for (const line of lines) {
    const maxLen = line.large ? 16 : 32;
    assert.ok(
      line.text.length <= maxLen,
      `Line exceeded ${maxLen} chars (${line.text.length}): "${line.text}"`,
    );
  }

  // Every word of the long food item name appears in full across wrapped lines
  const normalized = lines.map((l) => l.text.trim()).join(' ');
  for (const word of ['Double', 'Loaded', 'Peri', 'Cheese', 'Fries', 'Jalapeno', 'Dip', '(Large)']) {
    assert.ok(normalized.includes(word), `Expected wrapped ESC/POS receipt to contain "${word}"`);
  }

  // Prominent large bold total line and clean footer
  const totalLine = lines.find((l) => l.text.includes('TOTAL Rs.890'));
  assert.ok(totalLine, 'Expected prominent TOTAL Rs.890 line');
  assert.equal(totalLine?.large, true);
  assert.equal(totalLine?.bold, true);
  assert.ok(fullText.includes('THANK YOU FOR GAMING AT RD!'));
});

test('Walk-in Customer is omitted from compact 58mm receipt header metadata', () => {
  const walkInBill = buildSampleBill({
    customerName: 'Walk-in Customer',
    customerPhone: null,
  });
  const receipt = formatPosBillReceipt(walkInBill, { isReprint: true });

  assert.equal(receipt.isReprint, true);
  assert.ok(!receipt.html.includes('Walk-in Customer'));
  const escText = receipt.lines.map((l) => l.text).join('\n');
  assert.ok(!escText.includes('Walk-in Customer'));
});

test('58mm receipt includes Member ID and Wallet Paid when settled via Digital Wallet', () => {
  const walletBill = buildSampleBill({
    memberCode: 'RD-001025',
    paymentMode: 'PARTIAL_WALLET',
    cashAmountInr: 190,
    upiAmountInr: 200,
    walletAmountInr: 500,
  });
  const receipt = formatPosBillReceipt(walletBill);
  assert.ok(receipt.html.includes('RD-001025'));
  assert.ok(receipt.html.includes('Wallet Debited'));
  assert.ok(receipt.html.includes('WALLET + CASH + UPI'));
  const escText = receipt.lines.map((l) => l.text).join('\n');
  assert.ok(escText.includes('Member ID: RD-001025'));
  assert.ok(escText.includes('Wallet Paid:'));
});

test('formatProvisionalSessionSlip outputs SESSION SLIP — NOT FINAL BILL with no payment collected', () => {
  const slip = formatProvisionalSessionSlip({
    customerName: 'Kabir Mehta',
    memberCode: 'RD-000105',
    setups: [
      {
        stationName: '50-A PS5',
        stationCode: '50-PS5-A',
        playerCount: 2,
        durationMinutes: 120,
        estimatedAmountInr: 360,
      },
    ],
    preOrderItems: [
      {
        name: 'Cold Coffee',
        quantity: 2,
        unitPriceInr: 90,
        lineTotalInr: 180,
      },
    ],
    setupSubtotalInr: 360,
    foodSubtotalInr: 180,
    estimatedTotalInr: 540,
  });

  assert.ok(slip.html.includes('SESSION SLIP'));
  assert.ok(slip.html.includes('NOT FINAL BILL'));
  assert.ok(slip.html.includes('NO PAYMENT COLLECTED'));
  assert.ok(slip.html.includes('Cold Coffee'));
  assert.ok(slip.html.includes('Pre-order'));
  assert.ok(!slip.html.includes('PAID (CONFIRMED)'));

  for (const line of slip.lines) {
    const maxLen = line.large ? 16 : 32;
    assert.ok(line.text.length <= maxLen, `Slip line exceeded ${maxLen}: "${line.text}"`);
  }
  const escText = slip.lines.map((l) => l.text).join('\n');
  assert.ok(escText.includes('SESSION SLIP - NOT FINAL BILL'));
  assert.ok(escText.includes('NO PAYMENT COLLECTED'));
});
