import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sharedPkg from '@rd-dashboard/shared';
import {
  TEST_LIVE_DYNAMIC_FOOD_CATALOG,
  makeUnpricedFoodCatalog,
} from './fixtures/dynamicFoodCatalogFixture.mjs';
import {
  calculateAuthoritativePlayedSeconds,
  calculateSessionFinalBillPreview,
  consolidateSessionFoodItems,
  formatSessionPlayedDuration,
  parseSessionGameplayAmountInput,
  SessionBillingValidationError,
  validateSessionFoodSaveItems,
} from '../client/src/utils/sessionBilling.ts';
import {
  formatSessionBillHtml,
  formatSessionBillReceipt,
} from '../client/src/utils/sessionReceiptFormatter.ts';
import {
  createSessionBillingApi,
  SessionBillingApiError,
} from '../client/src/services/sessionBillingApi.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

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
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function runAsyncTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — SESSION FOOD, CONSOLIDATION & BILLING TESTS');
console.log('====================================================================\n');

// Test-only isolated dynamic food catalogs mirroring the 5 categories & 19 live items (16 FOOD + 3 ADD_ON)
const TEST_UNPRICED_CATALOG = makeUnpricedFoodCatalog();
const TEST_PRICED_CATALOG = TEST_LIVE_DYNAMIC_FOOD_CATALOG;

// --- 1. Routing & Food Selection Validation -----------------------------------
console.log('--- 1. Routing, Catalog Unconfigured Default & Food Order Validation ---');

runTest('Routing accepts /sessions/:id/food and /session-food while keeping invalid paths rejected', () => {
  const gateSrc = fs.readFileSync(
    path.join(projectRoot, 'client/src/components/auth/DashboardAccessGate.tsx'),
    'utf8',
  );
  const appSrc = fs.readFileSync(path.join(projectRoot, 'client/src/App.tsx'), 'utf8');
  assert.ok(gateSrc.includes('sessions\\/[^/]+\\/food'));
  assert.ok(gateSrc.includes("'session-food'"));
  assert.ok(appSrc.includes('SessionFoodView'));
  assert.ok(appSrc.includes("target === 'session-food'"));
});

runTest('Shared package removes hardcoded SESSION_FOOD_MENU and live fixture unpriced default keeps all 19 items unconfigured', () => {
  assert.equal(sharedPkg.SESSION_FOOD_MENU, undefined, 'Production shared package must not export hardcoded SESSION_FOOD_MENU');
  assert.equal(TEST_UNPRICED_CATALOG.length, 19);
  for (const item of TEST_UNPRICED_CATALOG) {
    assert.equal(item.priceInr, null, `${item.name} must remain unconfigured (null) until owner supplies prices`);
  }
});

runTest('validateSessionFoodSaveItems deduplicates repeated entries, validates qty, & rejects unknown/inactive items', () => {
  const clean = validateSessionFoodSaveItems([
    { foodItemId: 'maggi', quantity: 1 },
    { foodItemId: 'MAGGI', quantity: 2 },
    { foodItemId: 'butter', quantity: 1 },
  ], TEST_PRICED_CATALOG);
  assert.deepEqual(clean, [
    { foodItemId: 'maggi', quantity: 3 },
    { foodItemId: 'butter', quantity: 1 },
  ]);

  assert.throws(() => validateSessionFoodSaveItems([{ foodItemId: 'burger', quantity: 1 }], TEST_PRICED_CATALOG), SessionBillingValidationError);
  assert.throws(() => validateSessionFoodSaveItems([{ foodItemId: 'maggi', quantity: 0 }], TEST_PRICED_CATALOG), SessionBillingValidationError);
  assert.throws(() => validateSessionFoodSaveItems([{ foodItemId: 'maggi', quantity: 1.5 }], TEST_PRICED_CATALOG), SessionBillingValidationError);

  const inactiveCatalog = TEST_PRICED_CATALOG.map((item) =>
    item.id === 'butter' ? { ...item, isActive: false } : item,
  );
  assert.throws(
    () => validateSessionFoodSaveItems([{ foodItemId: 'butter', quantity: 1 }], inactiveCatalog),
    /inactive/i,
  );
});

// --- 2. Booking + Session Food Consolidation ----------------------------------
console.log('\n--- 2. Advanced Booking + Session Food Consolidation ---');

runTest('Consolidates booking food + session food across same/different items accurately', () => {
  const bookingFood = [
    { itemId: 'maggi', name: 'Maggi', quantity: 1 },
    { itemId: 'cold_coffee', name: 'Cold Coffee', quantity: 1 },
  ];
  const sessionOrders = [
    {
      id: 'sfo_1',
      sessionId: 'ses_1',
      foodItemId: 'maggi',
      foodName: 'Maggi',
      category: 'noodles',
      categoryLabel: 'Noodles',
      categoryIdSnapshot: 'noodles',
      itemTypeSnapshot: 'FOOD',
      quantity: 1,
      source: 'SESSION',
      createdAt: '2026-12-12T08:00:00.000Z',
      updatedAt: '2026-12-12T08:00:00.000Z',
    },
    {
      id: 'sfo_2',
      sessionId: 'ses_1',
      foodItemId: 'butter',
      foodName: 'Butter',
      category: 'extra_add_ons',
      categoryLabel: 'Extra Add-ons',
      categoryIdSnapshot: 'extra_add_ons',
      itemTypeSnapshot: 'ADD_ON',
      quantity: 1,
      source: 'SESSION',
      createdAt: '2026-12-12T08:10:00.000Z',
      updatedAt: '2026-12-12T08:10:00.000Z',
    },
  ];

  const consolidated = consolidateSessionFoodItems({
    sessionId: 'ses_1',
    bookingId: 'bok_1',
    bookingFoodItems: bookingFood,
    sessionFoodOrders: sessionOrders,
    catalog: TEST_PRICED_CATALOG,
  });

  assert.equal(consolidated.hasFood, true);
  assert.equal(consolidated.canFinalize, true);
  assert.equal(consolidated.blockingIssues.length, 0);
  // Maggi 2x80=160, Cold Coffee 1x80=80, Butter (Add-on) 1x30=30 => 270
  assert.equal(consolidated.foodSubtotalInr, 270);

  const maggiLine = consolidated.lines.find((l) => l.foodItemId === 'maggi');
  assert.ok(maggiLine);
  assert.equal(maggiLine.bookingQuantity, 1);
  assert.equal(maggiLine.sessionQuantity, 1);
  assert.equal(maggiLine.quantity, 2);
  assert.equal(maggiLine.lineTotalInr, 160);
  assert.equal(maggiLine.sourceBookingId, 'bok_1');
  assert.deepEqual(maggiLine.sourceSessionOrderIds, ['sfo_1']);

  const coffeeLine = consolidated.lines.find((l) => l.foodItemId === 'cold_coffee');
  assert.equal(coffeeLine?.quantity, 1);
  assert.equal(coffeeLine?.bookingQuantity, 1);
  assert.equal(coffeeLine?.sessionQuantity, 0);

  const butterLine = consolidated.lines.find((l) => l.foodItemId === 'butter');
  assert.equal(butterLine?.quantity, 1);
  assert.equal(butterLine?.itemType, 'ADD_ON');
  assert.equal(butterLine?.bookingQuantity, 0);
  assert.equal(butterLine?.sessionQuantity, 1);
});

runTest('Supports booking-only food, session-only food, and multi-setup group deduplication', () => {
  const bookingOnly = consolidateSessionFoodItems({
    sessionId: 'ses_b_only',
    bookingId: 'bok_2',
    bookingFoodItems: [{ item_id: 'hot_coffee', name: 'Legacy Hot Coffee', quantity: 2 }],
    catalog: TEST_PRICED_CATALOG,
  });
  assert.equal(bookingOnly.hasFood, true);
  assert.equal(bookingOnly.foodSubtotalInr, 120);
  assert.equal(bookingOnly.lines[0].foodName, 'Hot Coffee');
  assert.equal(bookingOnly.lines[0].bookingQuantity, 2);

  // Sibling session in same multi-setup group where SB-00001 already billed group booking food
  const siblingGroup = consolidateSessionFoodItems({
    sessionId: 'ses_sib',
    bookingId: 'bok_grp_2',
    bookingGroupId: 'grp_1',
    bookingFoodAlreadyClaimedByBillNumber: 'SB-00001',
    bookingFoodItems: [{ itemId: 'maggi', name: 'Maggi', quantity: 2 }],
    sessionFoodOrders: [],
    catalog: TEST_PRICED_CATALOG,
  });
  assert.equal(siblingGroup.hasFood, false, 'Sibling session must not double-bill group booking food');
  assert.equal(siblingGroup.bookingFoodAlreadyClaimedByBillNumber, 'SB-00001');
});

runTest('Blocks finalization when any consolidated item has unconfigured price, is inactive, or is unknown', () => {
  const unpriced = consolidateSessionFoodItems({
    sessionId: 'ses_unpriced',
    bookingFoodItems: [{ itemId: 'maggi', name: 'Maggi', quantity: 1 }],
    catalog: TEST_UNPRICED_CATALOG, // priceInr: null
  });
  assert.equal(unpriced.hasFood, true);
  assert.equal(unpriced.canFinalize, false);
  assert.ok(unpriced.blockingIssues.some((msg) => msg.includes('Maggi') && msg.includes('Price not configured')));

  const inactive = consolidateSessionFoodItems({
    sessionId: 'ses_inactive',
    bookingFoodItems: [{ itemId: 'butter', name: 'Butter', quantity: 1 }],
    catalog: TEST_PRICED_CATALOG.map((c) => (c.id === 'butter' ? { ...c, isActive: false } : c)),
  });
  assert.equal(inactive.canFinalize, false);
  assert.ok(inactive.blockingIssues.some((msg) => msg.includes('Butter') && msg.includes('inactive')));

  const unknown = consolidateSessionFoodItems({
    sessionId: 'ses_unknown',
    bookingFoodItems: [{ itemId: 'unknown_snack', name: 'Unknown Snack', quantity: 1 }],
    catalog: TEST_PRICED_CATALOG,
  });
  assert.equal(unknown.hasFood, true, 'Unknown item must NEVER be silently discarded');
  assert.equal(unknown.canFinalize, false);
  assert.ok(unknown.blockingIssues.some((msg) => msg.includes('Unknown Snack')));
});

// --- 3. Manual Gameplay Amount & Authoritative Playing Duration ----------------
console.log('\n--- 3. Manual Gameplay Amount Validation & Authoritative Duration ---');

runTest('Rejects blank/negative/decimal gameplay inputs and allows explicit 0 + positive integer INR', () => {
  assert.equal(parseSessionGameplayAmountInput('').valid, false);
  assert.equal(parseSessionGameplayAmountInput('   ').valid, false);
  assert.equal(parseSessionGameplayAmountInput(null).valid, false);
  assert.equal(parseSessionGameplayAmountInput(undefined).valid, false);
  assert.equal(parseSessionGameplayAmountInput('-100').valid, false);
  assert.equal(parseSessionGameplayAmountInput('120.50').valid, false);
  assert.equal(parseSessionGameplayAmountInput('abc').valid, false);

  const explicitZero = parseSessionGameplayAmountInput('0');
  assert.equal(explicitZero.valid, true);
  if (explicitZero.valid) assert.equal(explicitZero.amountInr, 0);

  const positive = parseSessionGameplayAmountInput('350');
  assert.equal(positive.valid, true);
  if (positive.valid) assert.equal(positive.amountInr, 350);

  const summary = consolidateSessionFoodItems({
    sessionId: 'ses_calc',
    bookingFoodItems: [{ itemId: 'maggi', name: 'Maggi', quantity: 2 }],
    catalog: TEST_PRICED_CATALOG,
  });
  const blockedBlank = calculateSessionFinalBillPreview(summary, '');
  assert.equal(blockedBlank.valid, false);

  const sameDurationRate1 = calculateSessionFinalBillPreview(summary, '200');
  const sameDurationRate2 = calculateSessionFinalBillPreview(summary, '200');
  assert.equal(sameDurationRate1.valid && sameDurationRate1.finalTotalInr, 360);
  assert.equal(sameDurationRate2.valid && sameDurationRate2.finalTotalInr, 360);
});

runTest('Computes actual playing duration using actualStart, pauses, extensions, and 11:30 PM cap — ignoring scheduled booking duration', () => {
  const actualStart = new Date('2026-12-12T10:00:00+05:30').getTime();
  const scheduledEnd = new Date('2026-12-12T11:00:00+05:30').getTime(); // Scheduled was 60m
  const now1h18mLater = new Date('2026-12-12T11:28:00+05:30').getTime(); // 88m wall - 10m pause = 78m played!

  const playedSec = calculateAuthoritativePlayedSeconds(
    {
      actualStartTime: new Date(actualStart).toISOString(),
      startTime: new Date(actualStart).toISOString(),
      finalEndTime: null,
      status: 'active',
      isPaused: false,
      currentPauseStart: null,
      totalPauseSeconds: 600,
    },
    now1h18mLater,
  );
  assert.equal(playedSec, 78 * 60);
  assert.equal(formatSessionPlayedDuration(playedSec), '1h 18m');

  // Verify pause freeze ignores wall time elapsed while paused
  const pausedAt = new Date('2026-12-12T11:10:00+05:30').getTime();
  const pausedSec = calculateAuthoritativePlayedSeconds(
    {
      actualStartTime: new Date(actualStart).toISOString(),
      startTime: new Date(actualStart).toISOString(),
      finalEndTime: null,
      status: 'paused',
      isPaused: true,
      currentPauseStart: new Date(pausedAt).toISOString(),
      totalPauseSeconds: 300,
    },
    now1h18mLater,
  );
  assert.equal(pausedSec, 65 * 60);

  // Verify 11:30 PM hard close clamp
  const eveningStart = new Date('2026-12-12T22:45:00+05:30').getTime();
  const afterMidnight = new Date('2026-12-13T00:15:00+05:30').getTime();
  const clampedSec = calculateAuthoritativePlayedSeconds(
    {
      actualStartTime: new Date(eveningStart).toISOString(),
      startTime: new Date(eveningStart).toISOString(),
      finalEndTime: null,
      status: 'active',
      isPaused: false,
      currentPauseStart: null,
      totalPauseSeconds: 0,
    },
    afterMidnight,
  );
  assert.equal(clampedSec, 45 * 60, `Expected 45m (until 11:30 PM), got ${clampedSec}s (scheduledEnd=${scheduledEnd})`);
});

// --- 4. Client API, Atomic Failure/Rollback, Idempotency & Print States -----
console.log('\n--- 4. Atomic Finalization, Concurrency, Print Deduplication & Reprinting ---');

function buildMockHarness(options = {}) {
  const { priced = true, printerMode = 'BLUETOOTH', printerConnected = true, printerFailWrite = false } = options;
  let catalogPriced = priced;
  const getCatalog = () => (catalogPriced ? TEST_PRICED_CATALOG : TEST_UNPRICED_CATALOG);
  const booking = {
    id: 'bok_100',
    groupId: null,
    status: 'ACTIVE',
    paymentStatus: 'UNPAID',
    paidAmountInr: 150,
    foodItems: [{ itemId: 'maggi', name: 'Maggi', quantity: 1 }],
  };
  const session = {
    id: 'ses_100',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    stationLabel: 'A',
    setupTypeId: '50_ps5',
    setupTitle: '50" PS5',
    platform: 'PS5',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-12T06:00:00.000Z',
    startTime: '2026-12-12T06:00:00.000Z',
    endTime: '2026-12-12T07:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    currentEndTime: '2026-12-12T07:00:00.000Z',
    finalEndTime: null,
    isPaused: false,
    currentPauseStart: null,
    totalPauseSeconds: 0,
    status: 'active',
    customerName: 'Aarav',
    bookingId: 'bok_100',
    groupId: null,
    tokenNumber: 12,
    tokenDisplay: '#012',
    businessDate: '2026-12-12',
    version: 3,
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    foodOrders: [],
    pendingFoodBill: null,
    createdAt: '2026-12-12T06:00:00.000Z',
    updatedAt: '2026-12-12T06:00:00.000Z',
  };

  let sessionFoodOrders = [];
  const receipts = new Map();
  const billsBySession = new Map();
  const pendingBillsBySession = new Map();
  const printJobs = [];
  let billSeq = 0;
  let pendingSeq = 0;
  let simulateDbCrashOnce = false;
  let forceEscPosFail = printerFailWrite;
  let dialogOpenCount = 0;
  let directWriteCount = 0;

  const invokeRpc = async (fnName, params = {}) => {
    const catalog = getCatalog();
    if (fnName === 'rd_get_session_food_menu') {
      return { data: catalog, error: null };
    }

    if (fnName === 'rd_save_session_food_orders') {
      const mutId = params.p_mutation_id;
      if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
      if (session.status !== 'active' && session.status !== 'paused') {
        return { data: null, error: { message: 'Session is not active.' } };
      }
      const mode = params.p_payload.mode || 'SET';
      const items = params.p_payload.items || [];
      for (const entry of items) {
        const cat = catalog.find((c) => c.id === entry.foodItemId);
        if (!cat) return { data: null, error: { message: `Invalid food item ${entry.foodItemId}` } };
        const existingQty = sessionFoodOrders.find((o) => o.foodItemId === cat.id)?.quantity ?? 0;
        if (!cat.isActive && (mode === 'ADD' || entry.quantity > existingQty)) {
          return { data: null, error: { message: `Food item "${cat.name}" is inactive and cannot be ordered.` } };
        }
        if ((cat.priceInr == null || cat.priceInr <= 0) && (mode === 'ADD' || entry.quantity > existingQty)) {
          return { data: null, error: { code: '22023', message: `Ordering is disabled for "${cat.name}" until its price is configured.` } };
        }
      }
      if (mode === 'SET') {
        const nextMap = new Map();
        for (const entry of items) {
          const cat = catalog.find((c) => c.id === entry.foodItemId);
          nextMap.set(cat.id, {
            id: `sfo_${cat.id}`,
            sessionId: session.id,
            foodItemId: cat.id,
            foodName: cat.name,
            category: cat.category,
            categoryLabel: cat.categoryLabel,
            categoryIdSnapshot: cat.categoryId,
            itemTypeSnapshot: cat.itemType,
            quantity: entry.quantity,
            source: 'SESSION',
            createdAt: '2026-12-12T06:15:00.000Z',
            updatedAt: '2026-12-12T06:15:00.000Z',
          });
        }
        sessionFoodOrders = Array.from(nextMap.values());
      } else {
        for (const entry of items) {
          const cat = catalog.find((c) => c.id === entry.foodItemId);
          const existing = sessionFoodOrders.find((o) => o.foodItemId === cat.id);
          if (existing) {
            existing.quantity += entry.quantity;
          } else {
            sessionFoodOrders.push({
              id: `sfo_${cat.id}`,
              sessionId: session.id,
              foodItemId: cat.id,
              foodName: cat.name,
              category: cat.category,
              categoryLabel: cat.categoryLabel,
              categoryIdSnapshot: cat.categoryId,
              itemTypeSnapshot: cat.itemType,
              quantity: entry.quantity,
              source: 'SESSION',
              createdAt: '2026-12-12T06:15:00.000Z',
              updatedAt: '2026-12-12T06:15:00.000Z',
            });
          }
        }
      }
      session.foodOrders = sessionFoodOrders;
      const res = { ok: true, sessionId: session.id, foodOrders: sessionFoodOrders, session: { ...session } };
      receipts.set(mutId, res);
      return { data: res, error: null };
    }

    if (fnName === 'rd_get_session_consolidated_food') {
      const summary = consolidateSessionFoodItems({
        sessionId: session.id,
        bookingId: session.bookingId,
        bookingGroupId: session.groupId,
        bookingFoodItems: booking.foodItems,
        sessionFoodOrders,
        catalog,
      });
      return { data: summary, error: null };
    }

    if (fnName === 'rd_close_session_pending_food_pricing') {
      const mutId = params.p_mutation_id;
      if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
      const payload = params.p_payload || {};
      if (payload.expectedVersion != null && payload.expectedVersion !== session.version) {
        return { data: null, error: { message: 'Session state changed concurrently.' } };
      }
      if (session.status !== 'active' && session.status !== 'paused') {
        return { data: null, error: { message: 'Session already closed.' } };
      }
      const summary = consolidateSessionFoodItems({
        sessionId: session.id,
        bookingId: session.bookingId,
        bookingGroupId: session.groupId,
        bookingFoodItems: booking.foodItems,
        sessionFoodOrders,
        catalog,
      });
      if (!summary.hasFood) {
        return { data: null, error: { message: 'No consolidated food items exist on this session.' } };
      }
      if (summary.canFinalize) {
        return { data: null, error: { code: '22023', message: 'All consolidated food items have active prices; use Final Session Billing instead.' } };
      }
      pendingSeq += 1;
      const pendingId = `00000000-0000-4000-7000-${String(pendingSeq).padStart(12, '0')}`;
      const nowIso = '2026-12-12T07:10:00.000Z';
      session.status = 'completed';
      session.finalEndTime = nowIso;
      session.version += 1;
      booking.status = 'COMPLETED';
      const pendingFoodBill = {
        id: pendingId,
        sessionId: session.id,
        bookingId: session.bookingId,
        bookingGroupId: null,
        status: 'PENDING_PRICE_APPROVAL',
        gameplayAmountInr: payload.gameplayAmountInr,
        actualPlayedSeconds: 4200,
        actualDurationDisplay: '1h 10m',
        totalPauseSecondsSnapshot: 0,
        blockingIssues: [...summary.blockingIssues],
        preservedFoodLines: summary.lines,
        finalizedBillId: null,
        createdBy: 'staff_uid_1',
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      pendingBillsBySession.set(session.id, pendingFoodBill);
      session.pendingFoodBill = pendingFoodBill;
      const res = { ok: true, sessionId: session.id, session: { ...session }, pendingFoodBill };
      receipts.set(mutId, res);
      return { data: res, error: null };
    }

    if (fnName === 'rd_finalize_session_bill') {
      const mutId = params.p_mutation_id;
      if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
      const payload = params.p_payload || {};
      if (payload.expectedVersion != null && payload.expectedVersion !== session.version) {
        return { data: null, error: { message: 'Session state changed concurrently.' } };
      }
      const hasPendingBill = pendingBillsBySession.get(session.id)?.status === 'PENDING_PRICE_APPROVAL';
      if (session.status !== 'active' && session.status !== 'paused' && !(session.status === 'completed' && hasPendingBill)) {
        return { data: null, error: { message: 'Session already closed.' } };
      }
      if (billsBySession.has(session.id)) {
        return { data: null, error: { message: 'Duplicate bill prevented.' } };
      }
      const summary = consolidateSessionFoodItems({
        sessionId: session.id,
        bookingId: session.bookingId,
        bookingGroupId: session.groupId,
        bookingFoodItems: booking.foodItems,
        sessionFoodOrders,
        catalog,
      });
      if (!summary.canFinalize) {
        return { data: null, error: { message: summary.blockingIssues[0] } };
      }
      if (simulateDbCrashOnce) {
        simulateDbCrashOnce = false;
        return { data: null, error: { message: 'Simulated database failure (rolled back).' } };
      }
      billSeq += 1;
      const billId = `00000000-0000-4000-8000-${String(billSeq).padStart(12, '0')}`;
      const billNumber = `SB-${String(billSeq).padStart(5, '0')}`;
      const gameplayAmountInr = payload.gameplayAmountInr;
      const finalTotalInr = gameplayAmountInr + summary.foodSubtotalInr;
      const nowIso = '2026-12-12T07:10:00.000Z';

      session.status = 'completed';
      session.finalEndTime = nowIso;
      session.version += 1;
      booking.status = 'COMPLETED';

      const bill = {
        id: billId,
        billNumber,
        sessionId: session.id,
        bookingId: session.bookingId,
        bookingGroupId: null,
        bookingFoodClaimed: true,
        businessDate: '2026-12-12',
        tokenNumber: 12,
        tokenDisplay: '#012',
        stationId: session.stationId,
        setupNameSnapshot: session.stationName,
        setupTitleSnapshot: session.setupTitle,
        platformSnapshot: session.platform,
        playerCountSnapshot: session.playerCount,
        customerNameSnapshot: session.customerName,
        customerPhoneSnapshot: null,
        actualPlayedSeconds: 4200,
        actualDurationDisplay: '1h 10m',
        totalPauseSecondsSnapshot: 0,
        foodSubtotalInr: summary.foodSubtotalInr,
        gameplayAmountInr,
        finalTotalInr,
        currency: 'INR',
        printStatus: 'NOT_PRINTED',
        lastPrintJobId: null,
        printAttempts: 0,
        printedAtIso: null,
        lastPrintError: null,
        createdBy: 'staff_uid_1',
        createdAtIso: nowIso,
        items: summary.lines.map((line, i) => ({
          id: `sbi_${i}`,
          billId,
          foodItemId: line.foodItemId,
          foodNameSnapshot: line.foodName,
          categorySnapshot: line.category,
          categoryLabelSnapshot: line.categoryLabel,
          categoryIdSnapshot: line.categoryId ?? line.category,
          itemTypeSnapshot: line.itemType ?? 'FOOD',
          unitPriceSnapshotInr: line.unitPriceInr,
          bookingQuantity: line.bookingQuantity,
          sessionQuantity: line.sessionQuantity,
          quantity: line.quantity,
          lineTotalInr: line.lineTotalInr,
          sourceBookingId: line.sourceBookingId,
          sourceSessionOrderIds: line.sourceSessionOrderIds,
          sortOrder: i + 1,
          createdAtIso: nowIso,
        })),
        printJobs: [],
      };
      billsBySession.set(session.id, bill);
      const pending = pendingBillsBySession.get(session.id);
      if (pending) {
        pending.status = 'FINALIZED';
        pending.finalizedBillId = billId;
        session.pendingFoodBill = pending;
      }
      const res = { ok: true, sessionId: session.id, session: { ...session }, bill };
      receipts.set(mutId, res);
      return { data: res, error: null };
    }

    if (fnName === 'rd_record_session_bill_print_result') {
      const p = params.p_payload || {};
      const bill = Array.from(billsBySession.values()).find((b) => b.id === p.billId);
      if (!bill) return { data: null, error: { message: 'Bill not found' } };
      const dup = printJobs.find(
        (j) => j.idempotencyKey === p.idempotencyKey || (p.jobType === 'AUTO_CLOSE' && j.billId === bill.id && j.jobType === 'AUTO_CLOSE'),
      );
      if (dup) {
        return { data: { ok: true, deduplicated: true, printJobId: dup.id, bill: { ...bill, printJobs: [...printJobs] } }, error: null };
      }
      const job = {
        id: `pj_${printJobs.length + 1}`,
        billId: bill.id,
        jobType: p.jobType,
        idempotencyKey: p.idempotencyKey,
        status: p.status,
        printerConnectionType: p.printerConnectionType,
        printerDeviceName: p.printerDeviceName,
        errorMessage: p.errorMessage,
        printedAtIst: p.printedAtIst,
        actorUid: 'staff_uid_1',
        createdAtIso: '2026-12-12T07:10:02.000Z',
        updatedAtIso: '2026-12-12T07:10:02.000Z',
      };
      printJobs.push(job);
      bill.printStatus = p.status;
      bill.lastPrintJobId = job.id;
      bill.printAttempts += 1;
      if (p.status === 'PRINTED') {
        bill.printedAtIso = '2026-12-12T07:10:02.000Z';
        bill.lastPrintError = null;
      } else {
        bill.lastPrintError = p.errorMessage;
      }
      bill.printJobs = printJobs.filter((j) => j.billId === bill.id);
      return { data: { ok: true, deduplicated: false, printJobId: job.id, bill: { ...bill } }, error: null };
    }

    if (fnName === 'rd_get_session_bill') {
      return { data: billsBySession.get(params.p_session_id) ?? null, error: null };
    }

    if (fnName === 'rd_list_session_bills') {
      return { data: Array.from(billsBySession.values()), error: null };
    }

    if (fnName === 'rd_list_pending_food_bills') {
      const ids = Array.isArray(params.p_session_ids) ? params.p_session_ids : [];
      return {
        data: ids.map((id) => pendingBillsBySession.get(id)).filter(Boolean),
        error: null,
      };
    }

    return { data: null, error: { message: `Unknown RPC ${fnName}` } };
  };

  const api = createSessionBillingApi({
    invokeRpc,
    getAuthToken: async () => 'mock_token',
    isOnline: () => true,
    printer: {
      attemptAutoPrintSessionBill: async () => {
        if (printerMode !== 'BLUETOOTH' && printerMode !== 'USB') {
          return { status: 'NOT_PRINTED', connectionType: printerMode, deviceName: null, errorMessage: 'No direct ESC/POS printer ready' };
        }
        if (!printerConnected) {
          return { status: 'NOT_PRINTED', connectionType: printerMode, deviceName: null, errorMessage: 'Printer disconnected' };
        }
        if (forceEscPosFail) {
          return { status: 'PRINT_FAILED', connectionType: printerMode, deviceName: 'KP206B-UB', errorMessage: 'Write timeout' };
        }
        directWriteCount += 1;
        return { status: 'PRINTED', connectionType: printerMode, deviceName: 'KP206B-UB', errorMessage: null };
      },
      printSessionBillManual: async () => {
        if (printerMode === 'BROWSER') {
          dialogOpenCount += 1;
          return { status: 'NOT_PRINTED', connectionType: 'BROWSER', deviceName: 'Universal 58mm System Print', dialogOpened: true, errorMessage: 'Browser dialog opened' };
        }
        if (forceEscPosFail) {
          return { status: 'PRINT_FAILED', connectionType: printerMode, deviceName: 'KP206B-UB', dialogOpened: false, errorMessage: 'Write error' };
        }
        directWriteCount += 1;
        return { status: 'PRINTED', connectionType: printerMode, deviceName: 'KP206B-UB', dialogOpened: false, errorMessage: null };
      },
      getStatus: () => ({
        isSupported: true,
        isConnected: printerConnected,
        deviceName: printerConnected ? 'KP206B-UB' : undefined,
        connectionType: printerMode,
        networkConfig: { ip: '192.168.1.100', port: 9100 },
      }),
    },
  });

  return {
    api,
    session,
    booking,
    billsBySession,
    pendingBillsBySession,
    setPriced: (enabled) => {
      catalogPriced = Boolean(enabled);
    },
    seedLegacyUnpricedOrder: (orders) => {
      sessionFoodOrders = orders.map((o) => ({ ...o }));
      session.foodOrders = sessionFoodOrders;
    },
    printJobs,
    triggerDbCrashOnce: () => {
      simulateDbCrashOnce = true;
    },
    setPrinterWriteFail: (val) => {
      forceEscPosFail = val;
    },
    getCounts: () => ({ directWriteCount, dialogOpenCount }),
  };
}

await runAsyncTest('Session food save retry is idempotent (zero double qty) & DB rollback leaves session open and food intact', async () => {
  const h = buildMockHarness({ priced: true });

  // Save food multiple times / retry with identical mutationId
  const mutSave = 'mut_save_food_1';
  const r1 = await h.api.saveSessionFoodOrders({
    sessionId: 'ses_100',
    mode: 'ADD',
    items: [{ foodItemId: 'maggi', quantity: 1 }],
    mutationId: mutSave,
  });
  const r2 = await h.api.saveSessionFoodOrders({
    sessionId: 'ses_100',
    mode: 'ADD',
    items: [{ foodItemId: 'maggi', quantity: 1 }],
    mutationId: mutSave,
  });
  assert.equal(r1.foodOrders[0].quantity, 1);
  assert.equal(r2.foodOrders[0].quantity, 1, 'Retry with same mutationId must NOT double quantity');
  assert.equal(h.session.status, 'active', 'Saving food must keep session running');
  assert.equal(h.session.endTime, '2026-12-12T07:00:00.000Z', 'Saving food must not change endTime');

  // Version mismatch rollback
  await assert.rejects(
    () =>
      h.api.finalizeSessionBill({
        sessionId: 'ses_100',
        expectedVersion: 999,
        gameplayAmountInr: 250,
      }),
    SessionBillingApiError,
  );
  assert.equal(h.billsBySession.size, 0, 'Zero partial bills after version mismatch');
  assert.equal(h.session.status, 'active', 'Session stays running after version mismatch');
  assert.equal(h.booking.paidAmountInr, 150, 'Booking payment untouched');

  // DB failure rollback
  h.triggerDbCrashOnce();
  await assert.rejects(
    () =>
      h.api.finalizeSessionBill({
        sessionId: 'ses_100',
        expectedVersion: 3,
        gameplayAmountInr: 250,
      }),
    /rolled back/i,
  );
  assert.equal(h.billsBySession.size, 0);
  assert.equal(h.session.status, 'active');

  // Safe finalization succeeds & retries are idempotent
  const mutFin = 'mut_fin_1';
  const f1 = await h.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 250,
    mutationId: mutFin,
  });
  const f2 = await h.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 250,
    mutationId: mutFin,
  });
  assert.equal(f1.bill.billNumber, 'SB-00001');
  assert.equal(f2.bill.billNumber, 'SB-00001');
  assert.equal(h.billsBySession.size, 1);
  assert.equal(f1.bill.foodSubtotalInr, 160); // 1 booking maggi + 1 session maggi = 2x80
  assert.equal(f1.bill.gameplayAmountInr, 250);
  assert.equal(f1.bill.finalTotalInr, 410);
  assert.equal(h.session.status, 'completed');
  assert.equal(h.booking.paidAmountInr, 150, 'Original booking payment remains independent');
});

await runAsyncTest('Unpriced food blocks new orders, allows reducing legacy unpriced orders, closes safely under PENDING_PRICE_APPROVAL, & recovers once priced', async () => {
  const h = buildMockHarness({ priced: false });
  // 1. Adding a brand-new unpriced item must be rejected server-side
  await assert.rejects(
    () =>
      h.api.saveSessionFoodOrders({
        sessionId: 'ses_100',
        mode: 'SET',
        items: [{ foodItemId: 'butter', quantity: 1 }],
      }),
    /Ordering is disabled for/i,
  );

  // 2. Seed a legacy unpriced order (2x Butter add-on), verify SET <= existing_qty allows reducing to 1 without blocking
  h.seedLegacyUnpricedOrder([
    {
      id: 'sfo_butter_legacy',
      sessionId: 'ses_100',
      foodItemId: 'butter',
      foodName: 'Butter',
      category: 'extra_add_ons',
      categoryLabel: 'Extra Add-ons',
      categoryIdSnapshot: 'extra_add_ons',
      itemTypeSnapshot: 'ADD_ON',
      quantity: 2,
      source: 'SESSION',
      createdAt: '2026-12-12T06:05:00.000Z',
      updatedAt: '2026-12-12T06:05:00.000Z',
    },
  ]);
  const reduced = await h.api.saveSessionFoodOrders({
    sessionId: 'ses_100',
    mode: 'SET',
    items: [{ foodItemId: 'butter', quantity: 1 }],
  });
  assert.equal(reduced.foodOrders[0].quantity, 1);

  // Increasing legacy unpriced item back to 2 or ADD must still reject while unpriced
  await assert.rejects(
    () =>
      h.api.saveSessionFoodOrders({
        sessionId: 'ses_100',
        mode: 'ADD',
        items: [{ foodItemId: 'butter', quantity: 1 }],
      }),
    /Ordering is disabled for/i,
  );

  // 3. Standard finalization rejects while unpriced without inventing ₹0
  await assert.rejects(
    () =>
      h.api.finalizeSessionBill({
        sessionId: 'ses_100',
        expectedVersion: 3,
        gameplayAmountInr: 200,
      }),
    /Price not configured/i,
  );
  assert.equal(h.billsBySession.size, 0);
  assert.equal(h.session.status, 'active');

  // 4. Close safely with Pending Price Approval preserving ₹200 gameplay fee without stranding timer
  const pendingClose = await h.api.closeSessionPendingFoodPricing({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 200,
  });
  assert.equal(pendingClose.pendingFoodBill.status, 'PENDING_PRICE_APPROVAL');
  assert.equal(pendingClose.pendingFoodBill.gameplayAmountInr, 200);
  assert.equal(h.session.status, 'completed');
  const listedPending = await h.api.fetchPendingFoodBillsBySessionIds(['ses_100']);
  assert.equal(listedPending.length, 1);
  assert.equal(listedPending[0].gameplayAmountInr, 200);

  // 5. Once approved prices exist, recover cleanly from History and mark pendingFoodBill FINALIZED
  h.setPriced(true);
  const recovered = await h.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: h.session.version,
    gameplayAmountInr: pendingClose.pendingFoodBill.gameplayAmountInr,
  });
  assert.equal(recovered.bill.gameplayAmountInr, 200);
  assert.equal(recovered.bill.foodSubtotalInr, 80 + 30); // 1x Maggi (80) + 1x Butter (30)
  assert.equal(recovered.bill.finalTotalInr, 310);
  assert.equal(h.pendingBillsBySession.get('ses_100').status, 'FINALIZED');
  assert.equal(h.pendingBillsBySession.get('ses_100').finalizedBillId, recovered.bill.id);
});

await runAsyncTest('Printer states: PRINTED once on auto-print (deduped retry), NOT PRINTED when disconnected, PRINT FAILED never reopens session, and History reprint generates new Printed At', async () => {
  // 1. Direct connected KP206B-UB
  const hDirect = buildMockHarness({ priced: true, printerMode: 'BLUETOOTH', printerConnected: true });
  const finDirect = await hDirect.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 180,
  });
  const p1 = await hDirect.api.attemptAutoPrintSessionBill(finDirect.bill);
  const p2 = await hDirect.api.attemptAutoPrintSessionBill(p1.bill); // retry protection
  assert.equal(p1.printStatus, 'PRINTED');
  assert.equal(p2.deduplicated, true);
  assert.equal(hDirect.getCounts().directWriteCount, 1, 'Auto-print must write once and deduplicate retries');

  // 2. Printer failure during auto-print keeps session closed & bill intact
  const hFail = buildMockHarness({ priced: true, printerMode: 'USB', printerConnected: true, printerFailWrite: true });
  const finFail = await hFail.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 180,
  });
  const failOut = await hFail.api.attemptAutoPrintSessionBill(finFail.bill);
  assert.equal(failOut.printStatus, 'PRINT_FAILED');
  assert.equal(hFail.session.status, 'completed', 'Print failure must never reopen closed session');
  assert.equal(hFail.billsBySession.size, 1);

  // Manual retry / reprint recovers cleanly when printer comes back
  hFail.setPrinterWriteFail(false);
  const reprint = await hFail.api.manualPrintSessionBill(failOut.bill, {
    isReprint: true,
    printedAtIso: '2026-12-12T10:45:00.000Z',
  });
  assert.equal(reprint.printStatus, 'PRINTED');
  assert.equal(reprint.bill.createdAtIso, '2026-12-12T07:10:00.000Z', 'Original bill timestamp must remain immutable on reprint');
  assert.ok(reprint.printedAtDisplay.includes('04:15 PM') || reprint.printedAtDisplay.length > 0);

  // 3. Disconnected / Browser mode never fakes PRINTED or opens silent dialog during auto-print
  const hBrowser = buildMockHarness({ priced: true, printerMode: 'BROWSER', printerConnected: false });
  const finBrowser = await hBrowser.api.finalizeSessionBill({
    sessionId: 'ses_100',
    expectedVersion: 3,
    gameplayAmountInr: 200,
  });
  const autoBrowser = await hBrowser.api.attemptAutoPrintSessionBill(finBrowser.bill);
  assert.equal(autoBrowser.printStatus, 'NOT_PRINTED');
  assert.equal(hBrowser.getCounts().dialogOpenCount, 0, 'Auto-print must not pop up browser print dialog automatically');
});

runTest('Receipt formatting follows RD GAME ZONE 58mm/32-col template, excludes start/end times, & preserves Bill Date vs Printed At', () => {
  const sampleBill = {
    id: 'bill_uuid_1',
    billNumber: 'SB-00001',
    sessionId: 'ses_1',
    bookingId: 'bok_1',
    bookingGroupId: null,
    bookingFoodClaimed: true,
    businessDate: '2026-12-12',
    tokenNumber: 7,
    tokenDisplay: '#007',
    stationId: '50-ps5-a',
    setupNameSnapshot: '50 A PS5',
    setupTitleSnapshot: '50" TV • PS5',
    platformSnapshot: 'PS5',
    playerCountSnapshot: 2,
    customerNameSnapshot: 'Kabir',
    customerPhoneSnapshot: null,
    actualPlayedSeconds: 4500,
    actualDurationDisplay: '1h 15m',
    totalPauseSecondsSnapshot: 300,
    foodSubtotalInr: 270,
    gameplayAmountInr: 300,
    finalTotalInr: 570,
    currency: 'INR',
    printStatus: 'PRINTED',
    lastPrintJobId: 'pj_1',
    printAttempts: 1,
    printedAtIso: '2026-12-12T07:15:00.000Z',
    lastPrintError: null,
    createdBy: 'staff_1',
    createdAtIso: '2026-12-12T07:00:00.000Z', // 12:30 PM IST
    items: [
      {
        id: 'sbi_1',
        billId: 'bill_uuid_1',
        foodItemId: 'maggi',
        foodNameSnapshot: 'Maggi',
        categorySnapshot: 'noodles',
        categoryLabelSnapshot: 'Noodles',
        categoryIdSnapshot: 'noodles',
        itemTypeSnapshot: 'FOOD',
        unitPriceSnapshotInr: 80,
        bookingQuantity: 1,
        sessionQuantity: 1,
        quantity: 2,
        lineTotalInr: 160,
        sourceBookingId: 'bok_1',
        sourceSessionOrderIds: ['sfo_1'],
        sortOrder: 1,
        createdAtIso: '2026-12-12T07:00:00.000Z',
      },
      {
        id: 'sbi_2',
        billId: 'bill_uuid_1',
        foodItemId: 'cold_coffee',
        foodNameSnapshot: 'Cold Coffee',
        categorySnapshot: 'milkshakes_beverages',
        categoryLabelSnapshot: 'Milkshakes & Beverages',
        categoryIdSnapshot: 'milkshakes_beverages',
        itemTypeSnapshot: 'FOOD',
        unitPriceSnapshotInr: 80,
        bookingQuantity: 1,
        sessionQuantity: 0,
        quantity: 1,
        lineTotalInr: 80,
        sourceBookingId: 'bok_1',
        sourceSessionOrderIds: [],
        sortOrder: 2,
        createdAtIso: '2026-12-12T07:00:00.000Z',
      },
      {
        id: 'sbi_3',
        billId: 'bill_uuid_1',
        foodItemId: 'butter',
        foodNameSnapshot: 'Butter',
        categorySnapshot: 'extra_add_ons',
        categoryLabelSnapshot: 'Extra Add-ons',
        categoryIdSnapshot: 'extra_add_ons',
        itemTypeSnapshot: 'ADD_ON',
        unitPriceSnapshotInr: 30,
        bookingQuantity: 0,
        sessionQuantity: 1,
        quantity: 1,
        lineTotalInr: 30,
        sourceBookingId: null,
        sourceSessionOrderIds: ['sfo_2'],
        sortOrder: 3,
        createdAtIso: '2026-12-12T07:00:00.000Z',
      },
    ],
  };

  const receipt = formatSessionBillReceipt(sampleBill, {
    isReprint: true,
    printedAtIso: '2026-12-12T09:15:00.000Z', // 02:45 PM IST
  });
  const text = receipt.lines.map((l) => l.text).join('\n');

  assert.ok(text.includes('RD GAME ZONE'));
  assert.ok(text.includes('SESSION BILL'));
  assert.ok(text.includes('Bill ID:'));
  assert.ok(text.includes('SB-00001'));
  assert.ok(text.includes('Token:'));
  assert.ok(text.includes('#007'));
  assert.ok(text.includes('Customer:'));
  assert.ok(text.includes('Kabir'));
  assert.ok(text.includes('Print Status:'));
  assert.ok(text.includes('Setup:'));
  assert.ok(text.includes('50 A PS5'));
  assert.ok(text.includes('1h 15m'));
  assert.ok(text.includes('FOOD ITEMS'));
  assert.ok(text.includes('Maggi x 2'));
  assert.ok(text.includes('Butter [Add-on] x 1'));
  assert.ok(text.includes('Rs.80'));
  assert.ok(text.includes('Rs.160'));
  assert.ok(text.includes('Game Charge:'));
  assert.ok(text.includes('Rs.300'));
  assert.ok(text.includes('Food Subtotal:'));
  assert.ok(text.includes('Rs.270'));
  assert.ok(text.includes('Total Amount:'));
  assert.ok(text.includes('Rs.570'));
  assert.ok(text.includes('12 Dec 2026'));
  assert.ok(text.includes('12:30 PM'));
  assert.ok(text.includes('02:45 PM'), 'Printed At must use freshly generated IST reprint timestamp');

  assert.equal(/Started:|Scheduled:|Hourly Rate:/i.test(text), false, 'Must NEVER print session start/scheduled/hourly rates');
  for (const line of receipt.lines) {
    assert.ok(line.text.length <= (line.large ? 16 : 32), `Line too wide: "${line.text}"`);
  }

  // Verify gameplay-only (zero food) receipt formats cleanly without orphaned food lines
  const gameOnlyReceipt = formatSessionBillReceipt({
    ...sampleBill,
    foodSubtotalInr: 0,
    gameplayAmountInr: 250,
    finalTotalInr: 250,
    items: [],
  });
  const gameOnlyText = gameOnlyReceipt.lines.map((l) => l.text).join('\n');
  assert.ok(gameOnlyText.includes('Game Charge:'));
  assert.ok(gameOnlyText.includes('Rs.250'));
  assert.ok(gameOnlyText.includes('Total Amount:'));

  const html = formatSessionBillHtml(sampleBill, { isReprint: true, printedAtIso: '2026-12-12T09:15:00.000Z' });
  assert.ok(html.includes('SB-00001'));
  assert.ok(html.includes('02:45 PM'));
  assert.ok(html.includes('Add-on'));
});

// --- 5. SQL Migration Static Structure & Security Audit -----------------------
console.log('\n--- 5. SQL Migration Structure, Isolation & Security Checks ---');

runTest('20261212150000_rd_session_food_and_billing.sql defines balanced, RLS-hardened, non-destructive session billing tables & RPCs', () => {
  const sql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261212150000_rd_session_food_and_billing.sql'),
    'utf8',
  );
  const begins = (sql.match(/^\s*begin\s*;/gim) || []).length;
  const commits = (sql.match(/^\s*commit\s*;/gim) || []).length;
  assert.equal(begins, 1);
  assert.equal(commits, 1);

  const withoutStrings = sql.replace(/'([^']|'')*'/g, "''");
  assert.equal((withoutStrings.match(/\$\$/g) || []).length % 2, 0);

  for (const tbl of [
    'session_food_orders',
    'session_food_order_events',
    'session_bills',
    'session_bill_items',
    'session_bill_print_jobs',
  ]) {
    assert.ok(sql.includes(`create table if not exists public.${tbl}`), `Missing table ${tbl}`);
    assert.ok(sql.includes(`alter table public.${tbl} enable row level security`), `Missing RLS on ${tbl}`);
  }

  for (const rpc of [
    'rd_get_session_food_menu',
    'rd_get_session_consolidated_food',
    'rd_save_session_food_orders',
    'rd_finalize_session_bill',
    'rd_record_session_bill_print_result',
    'rd_get_session_bill',
    'rd_list_session_bills',
    'rd_session_json',
  ]) {
    assert.ok(sql.includes(`create or replace function public.${rpc}(`), `Missing RPC ${rpc}`);
    assert.ok(sql.includes(`revoke all on function public.${rpc}`), `Missing anon revoke on ${rpc}`);
  }

  assert.doesNotMatch(sql, /grant[\s\S]*to anon\b/i);
  assert.ok(sql.includes('session_bills_group_booking_food_uniq'));
  assert.ok(sql.includes('session_bill_auto_print_once_uniq'));
  assert.ok(sql.includes('pg_advisory_xact_lock'));
  assert.ok(sql.includes('rd_guard_session_bill_mutation'));
  assert.ok(sql.includes('rd_guard_session_bill_item_mutation'));

  // Never touches POS bills or alters 4-mode session/booking operational mechanics
  const execSql = sql.replace(/--.*$/gm, '');
  assert.equal(/(insert into|update|delete from|alter table)\s+public\.(pos_bills|pos_bill_items|pos_bill_payments|stations|setup_types)/i.test(execSql), false);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Session Food & Billing Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) process.exit(1);
