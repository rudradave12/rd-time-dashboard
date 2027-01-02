import test from 'node:test';
import assert from 'node:assert/strict';
import type { PosBill, SessionBill } from '@rd-dashboard/shared';
import { formatSessionBillReceipt } from './sessionReceiptFormatter.ts';
import { formatPosBillReceipt } from './posReceiptFormatter.ts';
import {
  advanceBookingLines,
  bookingLines,
  groupSessionLines,
} from '../services/printerService.ts';

const SAMPLE_SESSION_BILL: SessionBill = {
  id: 'sb-1',
  billNumber: 'SB-20261213-001',
  sessionId: 'ps-101',
  bookingId: null,
  bookingGroupId: null,
  bookingFoodClaimed: false,
  businessDate: '2026-12-13',
  tokenNumber: 21,
  tokenDisplay: 'T-021',
  stationId: 'ps5-50-a',
  setupNameSnapshot: '50 A PS5',
  setupTitleSnapshot: '50" PS5',
  platformSnapshot: 'PS5',
  playerCountSnapshot: 2,
  customerNameSnapshot: 'Aarav Sharma',
  customerPhoneSnapshot: '9876543210',
  actualPlayedSeconds: 5400,
  actualDurationDisplay: '1 hr 30 min',
  totalPauseSecondsSnapshot: 0,
  foodSubtotalInr: 290,
  gameplayAmountInr: 450,
  finalTotalInr: 740,
  currency: 'INR',
  printStatus: 'PRINTED',
  lastPrintJobId: 'pj-1',
  printAttempts: 1,
  printedAtIso: '2026-12-13T09:00:00.000Z',
  lastPrintError: null,
  createdBy: 'counter@rdgamezone.in',
  createdAtIso: '2026-12-13T09:00:00.000Z',
  items: [
    {
      id: 'item-1',
      billId: 'sb-1',
      foodItemId: 'f-1',
      foodNameSnapshot: 'Cold Coffee',
      categorySnapshot: 'BEVERAGES',
      categoryLabelSnapshot: 'Beverages',
      categoryIdSnapshot: 'cat-bev',
      itemTypeSnapshot: 'FOOD',
      unitPriceSnapshotInr: 90,
      bookingQuantity: 0,
      sessionQuantity: 2,
      quantity: 2,
      lineTotalInr: 180,
      sourceBookingId: null,
      sourceSessionOrderIds: ['ord-1'],
      sortOrder: 1,
      createdAtIso: '2026-12-13T08:00:00.000Z',
    },
    {
      id: 'item-2',
      billId: 'sb-1',
      foodItemId: 'f-2',
      foodNameSnapshot: 'Loaded Peri-Peri Cheese Masala Fries Extra Large',
      categorySnapshot: 'SNACKS',
      categoryLabelSnapshot: 'Snacks',
      categoryIdSnapshot: 'cat-snk',
      itemTypeSnapshot: 'ADD_ON',
      unitPriceSnapshotInr: 110,
      bookingQuantity: 0,
      sessionQuantity: 1,
      quantity: 1,
      lineTotalInr: 110,
      sourceBookingId: null,
      sourceSessionOrderIds: ['ord-1'],
      sortOrder: 2,
      createdAtIso: '2026-12-13T08:00:00.000Z',
    },
  ],
};

const SAMPLE_POS_BILL: PosBill = {
  id: 'pos-1',
  billNumber: 'RD-20261213-004',
  businessDate: '2026-12-13',
  customerName: 'Rohan Mehta',
  customerPhone: '9988776655',
  items: [],
  foodItems: [
    {
      id: 'pf-1',
      billId: 'pos-1',
      foodItemId: 'f-1',
      foodNameSnapshot: 'Cold Coffee',
      categorySnapshot: 'BEVERAGES',
      categoryLabelSnapshot: 'Beverages',
      categoryIdSnapshot: 'cat-bev',
      itemTypeSnapshot: 'FOOD',
      quantity: 2,
      unitPriceSnapshotInr: 90,
      lineTotalInr: 180,
      sortOrder: 1,
      createdAtIso: '2026-12-13T09:15:00.000Z',
    },
  ],
  categorySubtotals: [],
  setupSubtotalInr: 0,
  foodSubtotalInr: 180,
  initialSubtotalInr: 0,
  extensionSubtotalInr: 0,
  totalAmountInr: 180,
  paymentStatus: 'PAID',
  paymentMode: 'FULL_UPI',
  cashAmountInr: 0,
  upiAmountInr: 180,
  totalReceivedInr: 180,
  payments: [],
  correctionCount: 0,
  currency: 'INR',
  pricingVersion: 'v1',
  version: 1,
  createdBy: 'counter@rdgamezone.in',
  createdAtIso: '2026-12-13T09:15:00.000Z',
  updatedAtIso: '2026-12-13T09:15:00.000Z',
};

test('Session bill receipt includes RD GAME ZONE branding, NO GAMER NO ENTRY, structured sections, and zero REPRINT text', () => {
  const original = formatSessionBillReceipt(SAMPLE_SESSION_BILL, {
    isReprint: false,
    printedAtIso: '2026-12-13T09:05:00.000Z',
  });
  const reprinted = formatSessionBillReceipt(SAMPLE_SESSION_BILL, {
    isReprint: true,
    printedAtIso: '2026-12-13T09:05:00.000Z',
  });

  // Branding & required sections in HTML
  assert.match(original.html, /\/logo-256\.png/);
  assert.match(original.html, /RD GAME ZONE/);
  assert.match(original.html, /NO GAMER NO ENTRY/);
  assert.match(original.html, /SESSION BILL/);
  assert.match(original.html, /SB-20261213-001/);
  assert.match(original.html, /T-021/);
  assert.match(original.html, /SESSION DETAILS/);
  assert.match(original.html, /Aarav Sharma/);
  assert.match(original.html, /50 A PS5 \(2P\)/);
  assert.match(original.html, /1 hr 30 min/);
  assert.match(original.html, /FOOD &amp; ADD-ONS/);
  assert.match(original.html, /Cold Coffee/);
  assert.match(original.html, /BILLING SUMMARY/);
  assert.match(original.html, /Game Charges/);
  assert.match(original.html, /Food Subtotal/);
  assert.match(original.html, /TOTAL AMOUNT/);
  assert.match(original.html, /740/);

  // Zero REPRINT wording anywhere in original OR reprinted receipt content
  for (const receipt of [original, reprinted]) {
    assert.doesNotMatch(receipt.html, /reprint/i);
    assert.doesNotMatch(receipt.title, /reprint/i);
    const escPosText = receipt.lines.map((l) => l.text).join('\n');
    assert.doesNotMatch(escPosText, /reprint/i);
    assert.match(escPosText, /RD GAME ZONE/);
    assert.match(escPosText, /NO GAMER NO ENTRY/);
    assert.match(escPosText, /SESSION BILL/);

    // Strict 58mm ESC/POS column bounds (32 normal, 16 large)
    for (const line of receipt.lines) {
      const limit = line.large ? 16 : 32;
      assert.ok(
        line.text.length <= limit,
        `ESC/POS line exceeded ${limit} cols (${line.text.length}): "${line.text}"`,
      );
    }
  }

  // Reprinted session bill content is identical to original bill content
  assert.equal(reprinted.html, original.html);
  assert.equal(reprinted.title, original.title);
  assert.deepEqual(reprinted.lines, original.lines);
});

test('Session bill receipt renders Adjustment row only when applicable without altering calculations', () => {
  const withoutAdj = formatSessionBillReceipt(SAMPLE_SESSION_BILL);
  assert.doesNotMatch(withoutAdj.html, /Adjustment/);

  const withAdj = formatSessionBillReceipt({
    ...SAMPLE_SESSION_BILL,
    finalTotalInr: 700,
  });
  assert.match(withAdj.html, /Adjustment/);
  assert.match(withAdj.html, /-&#8377;40/);
  assert.match(withAdj.lines.map((l) => l.text).join('\n'), /Adjustment:.*-Rs\.40/);
});

test('POS bill receipt keeps standalone POS layout while applying RD branding and removing REPRINT markers', () => {
  const original = formatPosBillReceipt(SAMPLE_POS_BILL, {
    isReprint: false,
    printedAtIso: '2026-12-13T09:20:00.000Z',
  });
  const reprinted = formatPosBillReceipt(SAMPLE_POS_BILL, {
    isReprint: true,
    printedAtIso: '2026-12-13T09:20:00.000Z',
  });

  assert.match(original.html, /RD GAME ZONE/);
  assert.match(original.html, /NO GAMER NO ENTRY/);
  assert.match(original.html, /POS BILL RECEIPT/);
  assert.doesNotMatch(original.html, /SESSION BILL/);
  assert.doesNotMatch(reprinted.html, /reprint/i);
  assert.doesNotMatch(reprinted.title, /reprint/i);
  assert.doesNotMatch(reprinted.lines.map((l) => l.text).join('\n'), /reprint/i);
  assert.equal(reprinted.html, original.html);
  assert.deepEqual(reprinted.lines, original.lines);

  for (const line of original.lines) {
    const limit = line.large ? 16 : 32;
    assert.ok(line.text.length <= limit, `POS ESC/POS line exceeded ${limit}: "${line.text}"`);
  }
});

test('Other RD Game Zone 58mm print templates include RD GAME ZONE and NO GAMER NO ENTRY branding', () => {
  const groupText = groupSessionLines({
    customerName: 'Dev',
    mode: 'REGULAR',
    durationMinutes: 60,
    setups: [{ name: '50 A PS5', players: 2 }],
    totalPlayers: 2,
  })
    .map((l) => l.text)
    .join('\n');
  assert.match(groupText, /RD GAME ZONE/);
  assert.match(groupText, /NO GAMER NO ENTRY/);

  const advText = advanceBookingLines({
    bookingId: 'BK-1',
    customerName: 'Dev',
    dateFormatted: '13 Dec 2026',
    startTimeFormatted: '04:00 PM',
    endTimeFormatted: '05:00 PM',
    setups: [{ name: '50 A PS5', players: 2 }],
    totalPlayers: 2,
    totalSetups: 1,
    status: 'SCHEDULED',
  })
    .map((l) => l.text)
    .join('\n');
  assert.match(advText, /RD GAME ZONE/);
  assert.match(advText, /NO GAMER NO ENTRY/);

  const bookingText = bookingLines([
    {
      customerName: 'Dev',
      scheduledDate: '2026-12-13',
      stationName: '50 A PS5',
      scheduledStartTime: '16:00',
      playerCount: 2,
    },
  ])
    .map((l) => l.text)
    .join('\n');
  assert.match(bookingText, /RD GAME ZONE/);
  assert.match(bookingText, /NO GAMER NO ENTRY/);
});
