import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  calculateSessionFinalBillPreview,
  calculateTotalAmountInr,
  consolidateSessionFoodItems,
  parseGameChargeDraftInput,
  parseGameChargeInput,
} from '../client/src/utils/sessionBilling.ts';
import { createSessionBillingApi } from '../client/src/services/sessionBillingApi.ts';
import {
  formatSessionBillHtml,
  formatSessionBillReceipt,
} from '../client/src/utils/sessionReceiptFormatter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err instanceof Error ? err.stack : err);
    failed++;
  }
}

const TEST_CATALOG = [
  {
    id: 'maggi',
    code: 'MAGGI',
    name: 'Maggi',
    category: 'noodles',
    categoryLabel: 'Noodles',
    categoryId: 'noodles',
    categoryName: 'Noodles',
    categorySortOrder: 1,
    itemType: 'FOOD',
    priceInr: 80,
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'cold_coffee',
    code: 'COLD_COFFEE',
    name: 'Cold Coffee',
    category: 'beverages',
    categoryLabel: 'Beverages',
    categoryId: 'beverages',
    categoryName: 'Beverages',
    categorySortOrder: 2,
    itemType: 'FOOD',
    priceInr: 90,
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 'cheese_addon',
    code: 'CHEESE_ADDON',
    name: 'Extra Cheese',
    category: 'extra_add_ons',
    categoryLabel: 'Extra Add-ons',
    categoryId: 'extra_add_ons',
    categoryName: 'Extra Add-ons',
    categorySortOrder: 3,
    itemType: 'ADD_ON',
    priceInr: 30,
    sortOrder: 1,
    isActive: true,
  },
];

function createBillingSimulationHarness(options = {}) {
  const { onlineInitially = true } = options;
  let online = onlineInitially;
  let catalog = TEST_CATALOG.map((item) => ({ ...item }));
  let simulateDbFailureNext = false;
  let billCounter = 0;

  const booking = {
    id: 'bok_sim_1',
    groupId: null,
    status: 'ACTIVE',
    foodItems: [
      { itemId: 'maggi', name: 'Maggi', quantity: 2, categoryId: 'noodles', categoryName: 'Noodles', itemType: 'FOOD' },
    ],
  };

  const siblingBooking = {
    id: 'bok_grp_2',
    groupId: 'grp_sim_1',
    status: 'ACTIVE',
    foodItems: [
      { itemId: 'maggi', name: 'Maggi', quantity: 2, categoryId: 'noodles', categoryName: 'Noodles', itemType: 'FOOD' },
    ],
  };

  const sessions = new Map([
    [
      'ses_booking',
      {
        id: 'ses_booking',
        stationId: '50-ps5-a',
        stationName: '50 A PS5',
        stationLabel: 'A',
        setupTypeId: '50_ps5',
        setupTitle: '50" TV • PS5',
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
        customerPhone: '9876543210',
        startMethod: 'MANUAL',
        bookingId: booking.id,
        groupId: null,
        tokenNumber: 15,
        tokenDisplay: '#015',
        businessDate: '2026-12-12',
        version: 1,
        extensions: [],
        playerChanges: [],
        pauseIntervals: [],
        createdAt: '2026-12-12T06:00:00.000Z',
        updatedAt: '2026-12-12T06:00:00.000Z',
      },
    ],
    [
      'ses_walkin_zero',
      {
        id: 'ses_walkin_zero',
        stationId: '32-ps4-a',
        stationName: '32 A PS4',
        stationLabel: 'A',
        setupTypeId: '32_ps4',
        setupTitle: '32" TV • PS4',
        platform: 'PS4',
        playerCount: 1,
        initialPlayerCount: 1,
        actualStartTime: '2026-12-12T06:30:00.000Z',
        startTime: '2026-12-12T06:30:00.000Z',
        endTime: '2026-12-12T07:30:00.000Z',
        plannedDurationMinutes: 60,
        durationMinutes: 60,
        mode: 'FIXED',
        currentEndTime: '2026-12-12T07:30:00.000Z',
        finalEndTime: null,
        isPaused: false,
        currentPauseStart: null,
        totalPauseSeconds: 0,
        status: 'active',
        customerName: 'Walk-in Guest',
        customerPhone: undefined,
        startMethod: 'MANUAL',
        bookingId: null,
        groupId: null,
        tokenNumber: 16,
        tokenDisplay: '#016',
        businessDate: '2026-12-12',
        version: 1,
        extensions: [],
        playerChanges: [],
        pauseIntervals: [],
        createdAt: '2026-12-12T06:30:00.000Z',
        updatedAt: '2026-12-12T06:30:00.000Z',
      },
    ],
  ]);

  const drafts = new Map();
  const sessionFoodOrders = new Map();
  const billsBySession = new Map();
  const receipts = new Map();
  const printJobs = new Map();
  let printerPrintCount = 0;

  const getConsolidated = (sessionId) => {
    const s = sessions.get(sessionId);
    assert.ok(s, `Unknown session ${sessionId}`);
    const draft = drafts.get(sessionId) || null;
    const rawBookingItems = s.bookingId === booking.id ? booking.foodItems : s.bookingId === siblingBooking.id ? siblingBooking.foodItems : [];
    return consolidateSessionFoodItems({
      sessionId,
      bookingId: s.bookingId,
      bookingGroupId: s.groupId,
      bookingFoodItems: rawBookingItems,
      bookingFoodOverrides: draft?.bookingFoodOverrides ?? {},
      sessionFoodOrders: sessionFoodOrders.get(sessionId) ?? [],
      catalog,
      gameChargeInr: draft?.gameChargeInr ?? null,
      draftVersion: draft?.draftVersion ?? 0,
      draftUpdatedAtIso: draft?.updatedAtIso ?? null,
    });
  };

  const makeApi = () =>
    createSessionBillingApi({
      isOnline: () => online,
      getAuthToken: async () => 'firebase_staff_jwt',
      dispatchEvent: () => {},
      printer: {
        getStatus: () => ({ connected: true, connectionType: 'USB', deviceName: 'Thermal 58mm' }),
        attemptAutoPrintSessionBill: async () => {
          printerPrintCount += 1;
          return { status: 'PRINTED', connectionType: 'USB', deviceName: 'Thermal 58mm', errorMessage: null };
        },
        printSessionBillManual: async () => {
          printerPrintCount += 1;
          return { status: 'PRINTED', connectionType: 'USB', deviceName: 'Thermal 58mm', dialogOpened: false, errorMessage: null };
        },
      },
      invokeRpc: async (fnName, params) => {
        if (fnName === 'rd_get_session_food_menu') {
          return { data: catalog, error: null };
        }
        if (fnName === 'rd_get_session_consolidated_food') {
          return { data: getConsolidated(params.p_session_id), error: null };
        }
        if (fnName === 'rd_save_session_billing_draft') {
          const mutId = params.p_mutation_id;
          if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
          const payload = params.p_payload;
          const s = sessions.get(payload.sessionId);
          if (!s) return { data: null, error: { message: 'Session not found.' } };
          if (payload.expectedVersion != null && payload.expectedVersion !== s.version) {
            return { data: null, error: { message: 'Session state changed concurrently.' } };
          }
          if (s.status !== 'active' && s.status !== 'paused') {
            return { data: null, error: { message: `Cannot save billing draft in status ${s.status}.` } };
          }
          if (billsBySession.has(s.id)) {
            return { data: null, error: { message: 'Session already finalized.' } };
          }
          if (simulateDbFailureNext) {
            simulateDbFailureNext = false;
            return { data: null, error: { message: 'Simulated DB error during draft save.' } };
          }

          if (Array.isArray(payload.sessionFoodItems)) {
            const nextOrders = payload.sessionFoodItems.map((it, idx) => {
              const cat = catalog.find((c) => c.id === it.foodItemId);
              if (!cat) throw new Error(`Invalid item ${it.foodItemId}`);
              return {
                id: `sfo_${s.id}_${it.foodItemId}_${idx}`,
                sessionId: s.id,
                foodItemId: cat.id,
                foodName: cat.name,
                category: cat.categoryId,
                categoryLabel: cat.categoryName,
                categoryIdSnapshot: cat.categoryId,
                itemTypeSnapshot: cat.itemType,
                quantity: it.quantity,
                source: 'SESSION',
                createdAt: '2026-12-12T06:40:00.000Z',
                updatedAt: '2026-12-12T06:40:00.000Z',
              };
            });
            sessionFoodOrders.set(s.id, nextOrders);
          }

          const prev = drafts.get(s.id);
          const nextDraft = {
            sessionId: s.id,
            gameChargeInr:
              payload.gameChargeInr !== undefined
                ? payload.gameChargeInr
                : (prev?.gameChargeInr ?? null),
            bookingFoodOverrides:
              payload.bookingFoodOverrides !== undefined
                ? { ...payload.bookingFoodOverrides }
                : { ...(prev?.bookingFoodOverrides ?? {}) },
            draftVersion: (prev?.draftVersion ?? 0) + 1,
            lastMutationId: mutId,
            updatedBy: 'staff_1',
            createdAtIso: prev?.createdAtIso ?? '2026-12-12T06:40:00.000Z',
            updatedAtIso: '2026-12-12T06:41:00.000Z',
          };
          drafts.set(s.id, nextDraft);
          s.billingDraft = nextDraft;

          const res = {
            ok: true,
            sessionId: s.id,
            draft: nextDraft,
            foodOrders: sessionFoodOrders.get(s.id) ?? [],
            consolidatedFood: getConsolidated(s.id),
            session: { ...s },
          };
          receipts.set(mutId, res);
          return { data: res, error: null };
        }
        if (fnName === 'rd_finalize_session_bill') {
          const mutId = params.p_mutation_id;
          if (receipts.has(mutId)) return { data: receipts.get(mutId), error: null };
          const payload = params.p_payload;
          const s = sessions.get(payload.sessionId);
          if (!s) return { data: null, error: { message: 'Session not found.' } };
          if (payload.expectedVersion != null && payload.expectedVersion !== s.version) {
            return { data: null, error: { message: 'Session state changed concurrently.' } };
          }
          if (billsBySession.has(s.id)) {
            return { data: null, error: { message: `A final bill already exists for session ${s.id}.` } };
          }
          if (s.status !== 'active' && s.status !== 'paused') {
            return { data: null, error: { message: `Session ${s.id} cannot be billed in status ${s.status}.` } };
          }
          if (simulateDbFailureNext) {
            simulateDbFailureNext = false;
            return { data: null, error: { message: 'Simulated transaction failure (rolled back).' } };
          }

          // Atomic snapshot creation inside tx
          const prevOrders = [...(sessionFoodOrders.get(s.id) ?? [])];
          const prevDraft = drafts.get(s.id) ? { ...drafts.get(s.id) } : null;
          if (Array.isArray(payload.sessionFoodItems)) {
            const nextOrders = payload.sessionFoodItems.map((it, idx) => {
              const cat = catalog.find((c) => c.id === it.foodItemId);
              return {
                id: `sfo_${s.id}_${it.foodItemId}_${idx}`,
                sessionId: s.id,
                foodItemId: cat.id,
                foodName: cat.name,
                category: cat.categoryId,
                categoryLabel: cat.categoryName,
                categoryIdSnapshot: cat.categoryId,
                itemTypeSnapshot: cat.itemType,
                quantity: it.quantity,
                source: 'SESSION',
                createdAt: '2026-12-12T06:55:00.000Z',
                updatedAt: '2026-12-12T06:55:00.000Z',
              };
            });
            sessionFoodOrders.set(s.id, nextOrders);
          }
          if (payload.bookingFoodOverrides !== undefined || payload.gameChargeInr !== undefined) {
            drafts.set(s.id, {
              sessionId: s.id,
              gameChargeInr: payload.gameChargeInr ?? prevDraft?.gameChargeInr ?? null,
              bookingFoodOverrides: payload.bookingFoodOverrides ?? prevDraft?.bookingFoodOverrides ?? {},
              draftVersion: (prevDraft?.draftVersion ?? 0) + 1,
              lastMutationId: mutId,
              updatedBy: 'staff_1',
              createdAtIso: prevDraft?.createdAtIso ?? '2026-12-12T06:55:00.000Z',
              updatedAtIso: '2026-12-12T06:55:00.000Z',
            });
          }

          const consolidated = getConsolidated(s.id);
          if (!consolidated.canFinalize) {
            // Roll back inline draft changes cleanly
            sessionFoodOrders.set(s.id, prevOrders);
            if (prevDraft) drafts.set(s.id, prevDraft);
            return { data: null, error: { message: consolidated.blockingIssues[0] } };
          }

          const gameCharge = payload.gameChargeInr ?? payload.gameplayAmountInr;
          billCounter += 1;
          const billId = `00000000-0000-4000-8000-${String(billCounter).padStart(12, '0')}`;
          const bill = {
            id: billId,
            billNumber: `SB-${String(billCounter).padStart(5, '0')}`,
            sessionId: s.id,
            bookingId: s.bookingId,
            bookingGroupId: s.groupId,
            bookingFoodClaimed: consolidated.lines.some((l) => l.bookingQuantity > 0),
            businessDate: '2026-12-12',
            tokenNumber: s.tokenNumber,
            tokenDisplay: s.tokenDisplay,
            stationId: s.stationId,
            setupNameSnapshot: s.stationName,
            setupTitleSnapshot: s.setupTitle,
            platformSnapshot: s.platform,
            playerCountSnapshot: s.playerCount,
            customerNameSnapshot: s.customerName,
            customerPhoneSnapshot: s.customerPhone ?? null,
            actualPlayedSeconds: 3600,
            actualDurationDisplay: '1h',
            totalPauseSecondsSnapshot: 0,
            foodSubtotalInr: consolidated.foodSubtotalInr,
            gameplayAmountInr: gameCharge,
            gameChargeInr: gameCharge,
            finalTotalInr: gameCharge + consolidated.foodSubtotalInr,
            currency: 'INR',
            printStatus: 'NOT_PRINTED',
            lastPrintJobId: null,
            printAttempts: 0,
            printedAtIso: null,
            lastPrintError: null,
            createdBy: 'staff_1',
            createdAtIso: '2026-12-12T07:00:00.000Z',
            items: consolidated.lines.map((l, idx) => ({
              id: `sbi_${billCounter}_${idx + 1}`,
              billId,
              foodItemId: l.foodItemId,
              foodNameSnapshot: l.foodName,
              categorySnapshot: l.categoryId,
              categoryLabelSnapshot: l.categoryName,
              categoryIdSnapshot: l.categoryId,
              itemTypeSnapshot: l.itemType,
              unitPriceSnapshotInr: l.unitPriceInr,
              bookingQuantity: l.bookingQuantity,
              sessionQuantity: l.sessionQuantity,
              quantity: l.quantity,
              lineTotalInr: l.lineTotalInr,
              sourceBookingId: l.sourceBookingId,
              sourceSessionOrderIds: l.sourceSessionOrderIds,
              sourceTypeSnapshot: l.sourceType,
              sortOrder: idx + 1,
              createdAtIso: '2026-12-12T07:00:00.000Z',
            })),
            printJobs: [],
          };

          billsBySession.set(s.id, bill);
          s.status = 'completed';
          s.version += 1;
          s.finalEndTime = '2026-12-12T07:00:00.000Z';

          const res = { ok: true, sessionId: s.id, bill, session: { ...s } };
          receipts.set(mutId, res);
          return { data: res, error: null };
        }
        if (fnName === 'rd_record_session_bill_print_result') {
          const p = params.p_payload;
          for (const bill of billsBySession.values()) {
            if (bill.id === p.billId) {
              const jobs = printJobs.get(bill.id) || [];
              if (jobs.some((j) => j.idempotencyKey === p.idempotencyKey)) {
                return { data: { deduplicated: true, printJobId: jobs[0].id, bill }, error: null };
              }
              const job = { id: `pj_${jobs.length + 1}`, billId: bill.id, idempotencyKey: p.idempotencyKey, ...p };
              jobs.push(job);
              printJobs.set(bill.id, jobs);
              bill.printAttempts += 1;
              bill.printStatus = p.status;
              bill.printedAtIso = '2026-12-12T07:00:05.000Z';
              bill.printJobs = [...jobs];
              return { data: { deduplicated: false, printJobId: job.id, bill }, error: null };
            }
          }
          return { data: null, error: { message: 'Bill not found.' } };
        }
        if (fnName === 'rd_get_session_bill') {
          return { data: billsBySession.get(params.p_session_id) || null, error: null };
        }
        throw new Error(`Unexpected RPC ${fnName}`);
      },
    });

  return {
    makeApi,
    booking,
    sessions,
    drafts,
    billsBySession,
    setOnline: (v) => { online = v; },
    failNextDbCall: () => { simulateDbFailureNext = true; },
    updateCatalogItemPrice: (id, nextPrice, nextName) => {
      catalog = catalog.map((c) => (c.id === id ? { ...c, priceInr: nextPrice, name: nextName ?? c.name } : c));
    },
    getPrinterPrintCount: () => printerPrintCount,
  };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — STAGE 7 BILLING DRAFT, ATOMIC END & SECURITY  ');
console.log('====================================================================\n');

await runTest('1. Billing draft: Game Charge validation, Total Amount arithmetic, Save preserves active session & reload', async () => {
  assert.equal(parseGameChargeInput('').valid, false);
  assert.equal(parseGameChargeInput('-5').valid, false);
  assert.equal(parseGameChargeInput('99.5').valid, false);
  assert.equal(parseGameChargeInput('0').valid, true);
  assert.equal(parseGameChargeDraftInput('').valid, true);
  assert.equal(parseGameChargeDraftInput('').amountInr, null);
  assert.equal(calculateTotalAmountInr(300, 190), 490);

  const harness = createBillingSimulationHarness();
  const apiBeforeReload = harness.makeApi();

  // Save draft with Game Charge 250 + Cold Coffee x1 + Cheese Add-on x2 on booking session
  const saved = await apiBeforeReload.saveSessionBillingDraft({
    sessionId: 'ses_booking',
    expectedVersion: 1,
    gameChargeInr: 250,
    sessionFoodItems: [
      { foodItemId: 'cold_coffee', quantity: 1 },
      { foodItemId: 'cheese_addon', quantity: 2 },
    ],
  });

  assert.equal(saved.draft.gameChargeInr, 250);
  assert.equal(harness.sessions.get('ses_booking')?.status, 'active', 'Save MUST keep session active');
  assert.equal(harness.billsBySession.size, 0, 'Save MUST NEVER create a final bill');
  assert.equal(saved.consolidatedFood.foodSubtotalInr, 2 * 80 + 90 + 2 * 30); // 160 + 90 + 60 = 310

  // Simulate reload / logout-login by constructing a fresh API client and fetching summary
  const apiAfterReload = harness.makeApi();
  const reloadedSummary = await apiAfterReload.fetchSessionConsolidatedFood('ses_booking');
  assert.equal(reloadedSummary.gameChargeInr, 250);
  assert.equal(reloadedSummary.foodSubtotalInr, 310);

  // Idempotent repeat Save with same mutationId does not duplicate orders or break
  await apiAfterReload.saveSessionBillingDraft({
    sessionId: 'ses_booking',
    expectedVersion: 1,
    gameChargeInr: 250,
    sessionFoodItems: [
      { foodItemId: 'cold_coffee', quantity: 1 },
      { foodItemId: 'cheese_addon', quantity: 2 },
    ],
    mutationId: saved.draft.lastMutationId,
  });
  assert.equal(harness.drafts.get('ses_booking')?.draftVersion, 1);

  // Network failure during Save fails loudly without losing existing draft
  harness.setOnline(false);
  await assert.rejects(
    () =>
      apiAfterReload.saveSessionBillingDraft({
        sessionId: 'ses_booking',
        gameChargeInr: 400,
      }),
    /internet connection/i,
  );
  harness.setOnline(true);
  const stillSaved = await apiAfterReload.fetchSessionConsolidatedFood('ses_booking');
  assert.equal(stillSaved.gameChargeInr, 250, 'Failed offline Save must not wipe saved draft');
});

await runTest('2. Advance Booking food consolidation, draft overrides without corrupting booking, and zero duplicate lines', async () => {
  const harness = createBillingSimulationHarness();
  const api = harness.makeApi();

  // Combine booking Maggi (2) with session Maggi (1) -> consolidated qty 3, sourceType CONSOLIDATED
  const draft1 = await api.saveSessionBillingDraft({
    sessionId: 'ses_booking',
    gameChargeInr: 200,
    sessionFoodItems: [{ foodItemId: 'maggi', quantity: 1 }],
  });
  const maggiLines = draft1.consolidatedFood.lines.filter((l) => l.foodItemId === 'maggi');
  assert.equal(maggiLines.length, 1, 'Booking + Running session Maggi must consolidate into 1 row without duplicating');
  assert.equal(maggiLines[0].bookingQuantity, 2);
  assert.equal(maggiLines[0].sessionQuantity, 1);
  assert.equal(maggiLines[0].quantity, 3);
  assert.equal(maggiLines[0].sourceType, 'CONSOLIDATED');

  // Remove booking Maggi via draft override (0) -> Booking record remains untouched!
  const draftRemoved = await api.saveSessionBillingDraft({
    sessionId: 'ses_booking',
    gameChargeInr: 200,
    sessionFoodItems: [],
    bookingFoodOverrides: { maggi: 0 },
  });
  assert.equal(draftRemoved.consolidatedFood.lines.length, 0);
  assert.equal(draftRemoved.consolidatedFood.removedBookingFoodLines?.length, 1);
  assert.equal(harness.booking.foodItems[0].quantity, 2, 'Original booking food record must never be corrupted');
});

await runTest('3. Atomic Save & End Session: supports gameplay-only, rollback preserves draft, blocks concurrency, and creates 1 immutable snapshot bill', async () => {
  const harness = createBillingSimulationHarness();
  const api = harness.makeApi();

  // Save initial draft on zero-food session
  await api.saveSessionBillingDraft({
    sessionId: 'ses_walkin_zero',
    expectedVersion: 1,
    gameChargeInr: 180,
  });

  // Simulate DB transaction failure during Save & End Session -> must NOT complete or create bill
  harness.failNextDbCall();
  await assert.rejects(
    () =>
      api.finalizeSessionBill({
        sessionId: 'ses_walkin_zero',
        expectedVersion: 1,
        gameChargeInr: 220,
      }),
    /rolled back/i,
  );
  assert.equal(harness.sessions.get('ses_walkin_zero')?.status, 'active');
  assert.equal(harness.billsBySession.size, 0);
  assert.equal(harness.drafts.get('ses_walkin_zero')?.gameChargeInr, 180, 'Rollback must preserve prior saved draft');

  // Version conflict check rejects stale version
  await assert.rejects(
    () =>
      api.finalizeSessionBill({
        sessionId: 'ses_walkin_zero',
        expectedVersion: 99,
        gameChargeInr: 220,
      }),
    /concurrently/i,
  );

  // Real finalize on zero-food session succeeds atomically
  const [r1, r2] = await Promise.all([
    api.finalizeSessionBill({
      sessionId: 'ses_walkin_zero',
      expectedVersion: 1,
      gameChargeInr: 220,
      mutationId: 'mut_final_zero_1',
    }),
    api.finalizeSessionBill({
      sessionId: 'ses_walkin_zero',
      expectedVersion: 1,
      gameChargeInr: 220,
      mutationId: 'mut_final_zero_1',
    }),
  ]);
  assert.equal(r1.bill.billNumber, 'SB-00001');
  assert.equal(r2.bill.billNumber, 'SB-00001');
  assert.equal(r1.bill.gameplayAmountInr, 220);
  assert.equal(r1.bill.foodSubtotalInr, 0);
  assert.equal(r1.bill.finalTotalInr, 220);
  assert.equal(harness.billsBySession.size, 1);

  // Concurrent second finalize attempt with different mutationId must fail
  await assert.rejects(
    () =>
      api.finalizeSessionBill({
        sessionId: 'ses_walkin_zero',
        gameChargeInr: 220,
        mutationId: 'mut_final_zero_2',
      }),
    /already exists/i,
  );

  // Now finalize ses_booking with Booking Maggi (2 x 80) + Running Cold Coffee (1 x 90) + Game Charge 300 = 550
  const finalizedBooking = await api.finalizeSessionBill({
    sessionId: 'ses_booking',
    expectedVersion: 1,
    gameChargeInr: 300,
    sessionFoodItems: [{ foodItemId: 'cold_coffee', quantity: 1 }],
  });
  assert.equal(finalizedBooking.bill.billNumber, 'SB-00002');
  assert.equal(finalizedBooking.bill.foodSubtotalInr, 250);
  assert.equal(finalizedBooking.bill.finalTotalInr, 550);

  // Historical snapshot protection: later menu price/name change MUST NOT alter SB-00002
  harness.updateCatalogItemPrice('maggi', 150, 'Premium Maggi');
  const storedBill = await api.fetchSessionBill('ses_booking');
  assert.equal(storedBill?.foodSubtotalInr, 250);
  assert.equal(storedBill?.finalTotalInr, 550);
  assert.equal(storedBill?.items.find((i) => i.foodItemId === 'maggi')?.unitPriceSnapshotInr, 80);
  assert.equal(storedBill?.items.find((i) => i.foodItemId === 'maggi')?.foodNameSnapshot, 'Maggi');

  // Combined receipt & manual print deduplication
  await Promise.all([
    api.manualPrintSessionBill(storedBill),
    api.manualPrintSessionBill(storedBill),
  ]);
  assert.equal(harness.getPrinterPrintCount(), 1, 'Concurrent manual print clicks must coalesce cleanly');

  const receipt = formatSessionBillReceipt(storedBill, { isReprint: true });
  const text = receipt.lines.map((l) => l.text).join('\n');
  assert.ok(text.includes('RD GAME ZONE'));
  assert.ok(text.includes('SB-00002'));
  assert.ok(text.includes('Aarav'));
  assert.ok(text.includes('Game Charge:'));
  assert.ok(text.includes('Total Amount:'));
  assert.ok(text.includes('Print Status:'));
  const html = formatSessionBillHtml(storedBill, { isReprint: false });
  assert.ok(html.includes('Game Charge:'));
  assert.ok(html.includes('Total Amount:'));

  // Zero-food calculateSessionFinalBillPreview succeeds cleanly
  const previewZero = calculateSessionFinalBillPreview(
    consolidateSessionFoodItems({ sessionId: 's_z', catalog: TEST_CATALOG }),
    '150',
  );
  assert.equal(previewZero.valid, true);
  if (previewZero.valid) {
    assert.equal(previewZero.finalTotalInr, 150);
  }
});

await runTest('4. Migration 20261212213000 security, least-privilege grants & UI exact sections check', () => {
  const migSql = fs.readFileSync(
    path.join(rootDir, 'supabase', 'migrations', '20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql'),
    'utf8',
  );
  const begins = (migSql.match(/^\s*begin\s*;/gim) || []).length;
  const commits = (migSql.match(/^\s*commit\s*;/gim) || []).length;
  assert.equal(begins, 1);
  assert.equal(commits, 1);
  const noStrings = migSql.replace(/'([^']|'')*'/g, "''");
  assert.equal((noStrings.match(/\$\$/g) || []).length % 2, 0);
  assert.equal((noStrings.match(/\$billing\$/g) || []).length % 2, 0);
  assert.ok(migSql.includes('create table if not exists public.session_billing_drafts'));
  assert.ok(migSql.includes('alter table public.session_billing_drafts enable row level security'));
  assert.doesNotMatch(migSql, /grant[\s\S]*to anon\b/i);
  assert.ok(migSql.includes('revoke all on function public.rd_save_session_billing_draft'));
  assert.ok(migSql.includes('revoke all on function public.rd_session_sync_draft_internal'));
  assert.ok(migSql.includes('rd_session_billing_require_staff()'));

  // Printer internal implementation MUST remain unmodified vs base commit
  const diffPrinter = execSync('git diff 2c2e298 -- client/src/services/printerService.ts', {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(diffPrinter.trim(), '', 'printerService.ts must have ZERO changes');

  const diffTiming = execSync('git diff 2c2e298 -- client/src/utils/sessionTiming.ts', {
    cwd: rootDir,
    encoding: 'utf8',
  });
  assert.equal(diffTiming.trim(), '', 'sessionTiming.ts must have ZERO changes');

  // Verify required UI labels & actions exist cleanly
  const sessionFoodSrc = fs.readFileSync(
    path.join(rootDir, 'client/src/components/views/SessionFoodView.tsx'),
    'utf8',
  );
  const endModalSrc = fs.readFileSync(
    path.join(rootDir, 'client/src/components/session/EndConfirmModal.tsx'),
    'utf8',
  );
  const historyTableSrc = fs.readFileSync(
    path.join(rootDir, 'client/src/components/history/HistoryTable.tsx'),
    'utf8',
  );

  for (const src of [sessionFoodSrc, endModalSrc]) {
    assert.ok(src.includes('Game Charge'), 'Must display Game Charge label');
    assert.ok(src.includes('Food Items'), 'Must display Food Items section');
    assert.ok(src.includes('Total Amount'), 'Must display Total Amount section');
    assert.ok(src.includes('Save &amp; End Session') || src.includes('Save & End Session'));
  }
  assert.ok(historyTableSrc.includes('Legacy / Unbilled Session'), 'History must distinguish unavailable legacy bill cleanly');
});

console.log('\n--------------------------------------------------------------------');
console.log(`Stage 7 Time Management Billing Suite: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) process.exit(1);
