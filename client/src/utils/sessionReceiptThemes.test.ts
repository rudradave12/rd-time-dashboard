import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionBill } from '@rd-dashboard/shared';
import {
  buildPreviewSessionBill,
  formatSessionBillReceipt,
  resolveSessionReceiptTheme,
  SESSION_RECEIPT_THEMES,
} from './sessionReceiptFormatter.ts';

const SAMPLE_BILL: SessionBill = {
  id: 'sb-theme-test',
  billNumber: 'SB-10492',
  sessionId: 'sess-104',
  bookingId: null,
  bookingGroupId: null,
  bookingFoodClaimed: false,
  businessDate: '2026-12-21',
  tokenNumber: 104,
  tokenDisplay: 'T-104',
  stationId: '65-ps5-b',
  setupNameSnapshot: '65 B PS5',
  setupTitleSnapshot: '65-inch PS5',
  platformSnapshot: 'PS5',
  playerCountSnapshot: 4,
  customerNameSnapshot: 'Arjun K.',
  customerPhoneSnapshot: '9876543210',
  actualPlayedSeconds: 6720,
  actualDurationDisplay: '1h 52m',
  totalPauseSecondsSnapshot: 480,
  foodSubtotalInr: 510,
  gameplayAmountInr: 400,
  finalTotalInr: 910,
  currency: 'INR',
  printStatus: 'NOT_PRINTED',
  lastPrintJobId: null,
  printAttempts: 0,
  printedAtIso: null,
  lastPrintError: null,
  createdBy: 'counter@rdgamezone.in',
  createdAtIso: '2026-12-21T12:30:00.000Z',
  items: [
    {
      id: 'i-1',
      billId: 'sb-theme-test',
      foodItemId: 'fries',
      foodNameSnapshot: 'Peri-Peri Fries',
      categorySnapshot: 'SNACKS',
      categoryLabelSnapshot: 'Snacks',
      categoryIdSnapshot: 'cat-snacks',
      itemTypeSnapshot: 'FOOD',
      unitPriceSnapshotInr: 120,
      bookingQuantity: 2,
      sessionQuantity: 0,
      quantity: 2,
      lineTotalInr: 240,
      sourceBookingId: null,
      sourceSessionOrderIds: [],
      sortOrder: 1,
      createdAtIso: '2026-12-21T12:00:00.000Z',
    },
    {
      id: 'i-2',
      billId: 'sb-theme-test',
      foodItemId: 'coffee',
      foodNameSnapshot: 'Cold Coffee',
      categorySnapshot: 'BEVERAGES',
      categoryLabelSnapshot: 'Beverages',
      categoryIdSnapshot: 'cat-bev',
      itemTypeSnapshot: 'FOOD',
      unitPriceSnapshotInr: 110,
      bookingQuantity: 0,
      sessionQuantity: 2,
      quantity: 2,
      lineTotalInr: 220,
      sourceBookingId: null,
      sourceSessionOrderIds: [],
      sortOrder: 2,
      createdAtIso: '2026-12-21T12:10:00.000Z',
    },
    {
      id: 'i-3',
      billId: 'sb-theme-test',
      foodItemId: 'grips',
      foodNameSnapshot: 'Controller Grips',
      categorySnapshot: 'SNACKS',
      categoryLabelSnapshot: 'Add-ons',
      categoryIdSnapshot: 'cat-addons',
      itemTypeSnapshot: 'ADD_ON',
      unitPriceSnapshotInr: 50,
      bookingQuantity: 0,
      sessionQuantity: 1,
      quantity: 1,
      lineTotalInr: 50,
      sourceBookingId: null,
      sourceSessionOrderIds: [],
      sortOrder: 3,
      createdAtIso: '2026-12-21T12:15:00.000Z',
    },
  ],
};

test('All four Stitch receipt themes exist, render distinct layouts, keep identical financial totals, and stay within 32-col ESC/POS bounds', () => {
  assert.deepEqual(
    SESSION_RECEIPT_THEMES.map((t) => t.id),
    ['classic', 'clean', 'compact', 'modern'],
  );
  assert.equal(resolveSessionReceiptTheme('invalid-theme'), 'classic');
  assert.equal(resolveSessionReceiptTheme(null), 'classic');

  const htmlSet = new Set<string>();

  for (const meta of SESSION_RECEIPT_THEMES) {
    const receipt = formatSessionBillReceipt(SAMPLE_BILL, {
      theme: meta.id,
      printedAtIso: '2026-12-21T12:30:00.000Z',
    });

    assert.equal(receipt.theme, meta.id);
    assert.match(receipt.html, new RegExp(`rcpt-theme-${meta.id}`));
    assert.match(receipt.html, new RegExp(`data-receipt-theme="${meta.id}"`));
    assert.match(receipt.html, /RD GAME ZONE/);
    assert.match(receipt.html, /NO GAMER NO ENTRY/);
    assert.match(receipt.html, /SB-10492/);
    assert.match(receipt.html, /T-104/);
    assert.match(receipt.html, /65 B PS5/);
    assert.match(receipt.html, /1h 52m/);
    assert.match(receipt.html, /400/);
    assert.match(receipt.html, /510/);
    assert.match(receipt.html, /910/);
    assert.doesNotMatch(receipt.html, /reprint/i);
    assert.doesNotMatch(receipt.title, /reprint/i);

    const escPosText = receipt.lines.map((l) => l.text).join('\n');
    assert.match(escPosText, /Rs\.910/);
    assert.doesNotMatch(escPosText, /reprint/i);

    for (const line of receipt.lines) {
      const limit = line.large ? 16 : 32;
      assert.ok(
        line.text.length <= limit,
        `[${meta.id}] ESC/POS line exceeded ${limit} cols (${line.text.length}): "${line.text}"`,
      );
    }

    htmlSet.add(receipt.html);
  }

  assert.equal(htmlSet.size, 4, 'All four receipt themes must emit distinct HTML structures');
});

test('buildPreviewSessionBill never invents a persisted SB- bill ID and accepts explicit zero game charge', () => {
  const preview = buildPreviewSessionBill({
    sessionId: 'sess-zero',
    stationId: '50-ps5-a',
    setupName: '50 A PS5',
    playerCount: 2,
    customerName: 'Dev',
    tokenDisplay: 'T-020',
    actualPlayedSeconds: 1800,
    actualDurationDisplay: '30m',
    totalPauseSeconds: 0,
    gameplayAmountInr: 0,
    foodSubtotalInr: 120,
    createdAtIso: '2026-12-21T10:00:00.000Z',
    items: [
      {
        foodItemId: 'fries',
        foodName: 'Fries',
        unitPriceInr: 120,
        bookingQuantity: 0,
        sessionQuantity: 1,
        quantity: 1,
        lineTotalInr: 120,
      },
    ],
  });

  assert.equal(preview.billNumber, 'PREVIEW');
  assert.equal(preview.gameplayAmountInr, 0);
  assert.equal(preview.finalTotalInr, 120);

  for (const meta of SESSION_RECEIPT_THEMES) {
    const receipt = formatSessionBillReceipt(preview, { theme: meta.id });
    assert.doesNotMatch(receipt.html, /SB-\d+/);
    assert.match(receipt.html, /120/);
  }
});
