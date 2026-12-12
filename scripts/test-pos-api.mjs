import assert from 'node:assert/strict';
import {
  POS_PRICING_RULES,
  POS_PRICING_VERSION,
} from '@rd-dashboard/shared';
import {
  createPosApi,
  PosApiError,
} from '../client/src/services/posApi.ts';
import {
  createInMemoryPosOfflineStore,
  POS_OFFLINE_DB_NAME,
} from '../client/src/services/posOfflineStore.ts';
import {
  createPosRealtimeCoordinator,
  POS_REALTIME_TABLES,
  subscribeToPosBillChanges,
} from '../client/src/hooks/usePosBills.ts';
import {
  deriveReceiptPaymentSummary,
  formatPosBillEscPos,
  formatPosBillHtml,
  formatPosBillReceipt,
} from '../client/src/utils/posReceiptFormatter.ts';
import { toPrinterText } from '../client/src/services/printerService.ts';
import { createPosBillSnapshot } from '../client/src/utils/posPricing.ts';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function makeSampleBill(overrides = {}) {
  const base = createPosBillSnapshot(
    {
      billId: '11111111-1111-4111-8111-111111111111',
      billNumber: 'RD-00001',
      customerName: 'Rohan Mehta',
      customerPhone: '9876543210',
      lines: [
        { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 }, // 440 + 120 = 560
        { setupId: 'PC-01', playerCount: 1, initialHours: 1, extensionCount: 0 }, // 100
      ],
      payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
    },
    '2026-09-15T11:30:00+05:30',
  ).bill;

  return {
    ...base,
    pricingSnapshotAtIso: base.createdAtIso,
    createdBy: 'staff_uid_1',
    updatedBy: 'staff_uid_1',
    ...overrides,
  };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 2 POS API, REALTIME & RECEIPT TESTS');
console.log('====================================================================\n');

await runTest('POS offline store uses isolated DB name rd-dashboard-pos-cache and supports deleteBill purging', async () => {
  assert.equal(POS_OFFLINE_DB_NAME, 'rd-dashboard-pos-cache');
  const storage = createInMemoryPosOfflineStore();
  const b = makeSampleBill();
  await storage.upsertBill(b);
  assert.equal((await storage.readBills()).length, 1);
  await storage.deleteBill(b.id);
  assert.equal((await storage.readBills()).length, 0);
});

await runTest('Atomic createPosBill sends setup lines + payment breakdown & caches server RD-00001 bill', async () => {
  const calls = [];
  const sampleBill = makeSampleBill();
  const storage = createInMemoryPosOfflineStore();

  const api = createPosApi({
    getAuthToken: async () => 'valid_firebase_token',
    isOnline: () => true,
    storage,
    nowIso: () => '2026-09-15T06:00:00.000Z',
    generateMutationId: (prefix) => `${prefix}_atomic_1`,
    invokeRpc: async (fnName, params) => {
      calls.push({ fnName, params });
      return { data: { ok: true, bill: sampleBill }, error: null };
    },
  });

  const res = await api.createPosBill({
    customerName: 'Rohan Mehta',
    customerPhone: '9876543210',
    lines: [
      { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 },
      { setupId: 'PC-01', playerCount: 1, initialHours: 1 },
    ],
    payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
  });

  assert.equal(res.status, 'CONFIRMED');
  assert.equal(res.bill?.billNumber, 'RD-00001');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fnName, 'rd_pos_create_bill');
  assert.equal(calls[0].params.p_mutation_id, 'posmut_atomic_1');
  assert.equal(calls[0].params.p_payload.payment.cashAmountInr, 200);
  assert.equal(calls[0].params.p_payload.payment.upiAmountInr, 460);
});

await runTest('Offline atomic createPosBill, correctPosBill, and deletePosBill are strictly blocked offline', async () => {
  const storage = createInMemoryPosOfflineStore();
  const api = createPosApi({
    getAuthToken: async () => 'staff_token',
    isOnline: () => false,
    storage,
    invokeRpc: async () => {
      throw new Error('Should not hit RPC offline');
    },
  });

  await assert.rejects(
    () => api.createPosBill({
      lines: [{ setupId: 'PC-01', playerCount: 1, initialHours: 1 }],
      payment: { mode: 'FULL_CASH' },
    }),
    (err) => err instanceof PosApiError && err.code === 'OFFLINE_PAYMENT_BLOCKED',
  );

  await assert.rejects(
    () => api.correctPosBill({
      billId: '11111111-1111-4111-8111-111111111111',
      correctionReason: 'Fix hours',
      lines: [{ setupId: 'PC-01', playerCount: 1, initialHours: 1 }],
      cashAmountInr: 100,
      upiAmountInr: 0,
    }),
    (err) => err instanceof PosApiError && err.code === 'OFFLINE_PAYMENT_BLOCKED',
  );

  await assert.rejects(
    () => api.deletePosBill({
      billId: '11111111-1111-4111-8111-111111111111',
      deletionReason: 'Mistake entry',
    }),
    (err) => err instanceof PosApiError && err.code === 'NETWORK_ERROR',
  );
});

await runTest('correctPosBill, deletePosBill, fetchPosBills, fetchPosFinancials map Phase 2 RPC contracts cleanly', async () => {
  const calls = [];
  const sampleBill = makeSampleBill();
  const storage = createInMemoryPosOfflineStore();
  await storage.upsertBill(sampleBill);

  const api = createPosApi({
    getAuthToken: async () => 'valid_firebase_token',
    isOnline: () => true,
    storage,
    nowIso: () => '2026-09-15T06:15:00.000Z',
    generateMutationId: (prefix) => `${prefix}_seq_1`,
    invokeRpc: async (fnName, params) => {
      calls.push({ fnName, params });
      if (fnName === 'rd_pos_get_pricing_rules') {
        return { data: { pricingVersion: POS_PRICING_VERSION, setups: [], rules: [] }, error: null };
      }
      if (fnName === 'rd_pos_correct_bill') {
        return { data: { ok: true, bill: { ...sampleBill, version: 2, cashAmountInr: 300, upiAmountInr: 360 } }, error: null };
      }
      if (fnName === 'rd_pos_delete_bill') {
        return {
          data: {
            ok: true,
            deletedBillId: sampleBill.id,
            billNumber: sampleBill.billNumber,
            deletionAudit: {
              id: 'del-1',
              billNumber: 'RD-00001',
              businessDate: '2026-09-15',
              deletedTotalInr: 660,
              cashAmountInr: 300,
              upiAmountInr: 360,
              deletionReason: 'Test cleanup',
              deletedBy: 'staff_uid_1',
              deletedAtIso: '2026-09-15T06:15:00.000Z',
            },
          },
          error: null,
        };
      }
      if (fnName === 'rd_pos_get_financials') {
        return {
          data: {
            timeZone: 'Asia/Kolkata',
            dateRange: 'today',
            startDate: '2026-09-15',
            endDate: '2026-09-15',
            billCount: 1,
            totalBilledSalesInr: 660,
            totalCashInr: 200,
            totalUpiInr: 460,
            totalReceivedInr: 660,
            paymentBreakdown: {
              fullCashCount: 0,
              fullCashTotalInr: 0,
              fullUpiCount: 0,
              fullUpiTotalInr: 0,
              partialSplitCount: 1,
              partialCashInr: 200,
              partialUpiInr: 460,
              partialTotalInr: 660,
              ledgerCashInr: 200,
              ledgerUpiInr: 460,
            },
            setupRevenue: [],
            categoryRevenue: [],
            dailyBreakdown: [],
          },
          error: null,
        };
      }
      if (fnName === 'rd_pos_list_bills') {
        return {
          data: {
            items: [sampleBill],
            totalCount: 1,
            page: 1,
            limit: 20,
            totalPages: 1,
            summary: {
              totalBills: 1,
              totalBilledInr: 660,
              totalCashInr: 200,
              totalUpiInr: 460,
              totalReceivedInr: 660,
              fullCashCount: 0,
              fullUpiCount: 0,
              partialSplitCount: 1,
            },
          },
          error: null,
        };
      }
      return { data: sampleBill, error: null };
    },
  });

  await api.fetchPosPricingRules();
  const corrected = await api.correctPosBill({
    billId: sampleBill.id,
    expectedVersion: 1,
    correctionReason: 'Updated cash split',
    lines: [
      { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 },
      { setupId: 'PC-01', playerCount: 1, initialHours: 1 },
    ],
    cashAmountInr: 300,
    upiAmountInr: 360,
  });
  assert.equal(corrected.version, 2);

  const fin = await api.fetchPosFinancials({ dateRange: 'today' });
  assert.equal(fin.totalBilledSalesInr, 660);

  await api.fetchPosBills({ dateRange: 'today' });
  await api.fetchPosBillDetails(sampleBill.id);
  const delRes = await api.deletePosBill({
    billId: sampleBill.id,
    expectedVersion: 2,
    deletionReason: 'Test cleanup',
  });
  assert.equal(delRes.ok, true);
  assert.equal(await storage.readBill(sampleBill.id), null, 'Deleted bill must be evicted from offline cache');

  assert.deepEqual(
    calls.map((c) => c.fnName),
    [
      'rd_pos_get_pricing_rules',
      'rd_pos_correct_bill',
      'rd_pos_get_financials',
      'rd_pos_list_bills',
      'rd_pos_get_bill',
      'rd_pos_delete_bill',
    ],
  );
});

await runTest('Rejects unauthenticated calls with AUTH_REQUIRED and classifies concurrency conflicts (40001)', async () => {
  const apiNoAuth = createPosApi({
    getAuthToken: async () => null,
    isOnline: () => true,
    storage: createInMemoryPosOfflineStore(),
    invokeRpc: async () => ({ data: null, error: null }),
  });
  await assert.rejects(
    () => apiNoAuth.fetchPosBills(),
    (err) => err instanceof PosApiError && err.code === 'AUTH_REQUIRED',
  );

  const apiConflict = createPosApi({
    getAuthToken: async () => 'token',
    isOnline: () => true,
    storage: createInMemoryPosOfflineStore(),
    invokeRpc: async () => ({ data: null, error: { code: '40001', message: 'Concurrency conflict detected' } }),
  });
  await assert.rejects(
    () => apiConflict.correctPosBill({
      billId: '11111111-1111-4111-8111-111111111111',
      expectedVersion: 1,
      correctionReason: 'Retry',
      lines: [{ setupId: 'PC-01', playerCount: 1, initialHours: 1 }],
      cashAmountInr: 100,
      upiAmountInr: 0,
    }),
    (err) => err instanceof PosApiError && err.code === 'CONCURRENCY_CONFLICT',
  );
});

await runTest('subscribeToPosBillChanges subscribes to 7 independent POS tables and routes INSERT/DELETE + food catalog events', () => {
  assert.deepEqual(
    POS_REALTIME_TABLES,
    ['pos_bills', 'pos_bill_items', 'pos_bill_food_items', 'pos_bill_payments', 'pos_bill_correction_audit', 'pos_food_items', 'pos_food_categories'],
  );

  const subscriptions = new Map();
  let cleanedUp = 0;
  const mockChannel = {
    on(_t, filter, cb) {
      subscriptions.set(filter.table, cb);
      return mockChannel;
    },
    subscribe(cb) {
      cb('SUBSCRIBED');
      return mockChannel;
    },
    unsubscribe() {
      cleanedUp++;
    },
  };
  const events = [];
  let foodRefreshes = 0;
  const { cleanup } = subscribeToPosBillChanges(
    { channel: () => mockChannel, removeChannel: () => { cleanedUp++; } },
    {
      onBillAffected: (billId, table, eventType) => events.push({ billId, table, eventType }),
      onFoodCatalogChanged: () => { foodRefreshes += 1; },
      onConnectedOrReconnected: () => {},
    },
  );

  subscriptions.get('pos_bills')({ eventType: 'DELETE', old: { id: 'bill_del_1' } });
  subscriptions.get('pos_bill_payments')({ eventType: 'INSERT', new: { bill_id: 'bill_pay_1' } });
  subscriptions.get('pos_bill_food_items')({ eventType: 'INSERT', new: { bill_id: 'bill_food_1' } });
  subscriptions.get('pos_food_items')({ eventType: 'UPDATE', new: { id: 'maggi' } });
  subscriptions.get('pos_food_categories')({ eventType: 'UPDATE', new: { id: 'noodles' } });
  assert.deepEqual(events, [
    { billId: 'bill_del_1', table: 'pos_bills', eventType: 'DELETE' },
    { billId: 'bill_pay_1', table: 'pos_bill_payments', eventType: 'INSERT' },
    { billId: 'bill_food_1', table: 'pos_bill_food_items', eventType: 'INSERT' },
  ]);
  assert.equal(foodRefreshes, 2);
  cleanup();
  cleanup();
  assert.equal(cleanedUp, 2);
});

await runTest('58mm Billing Receipt contains RD Bill ID, items, Cash/UPI breakdown, reprint marker, zero session timers, and <= 32 cols', () => {
  const sampleBill = makeSampleBill();
  assert.equal(POS_PRICING_RULES.length, 11);

  const orig = formatPosBillReceipt(sampleBill, { isReprint: false });
  assert.match(orig.html, /RD GAME ZONE/);
  assert.match(orig.html, /RD-00001/);
  assert.match(orig.html, /Rohan Mehta/);
  assert.match(orig.html, /50-A/);
  assert.match(orig.html, /CASH \+ UPI/);
  assert.doesNotMatch(orig.html, /Bonus Warning|Hard Close|SESSION TIMINGS/);
  assert.doesNotMatch(orig.html, /\*\*\* REPRINT \*\*\*/);

  const reprint = formatPosBillReceipt(sampleBill, { isReprint: true });
  assert.match(reprint.html, /\*\*\* REPRINT \*\*\*/);
  assert.match(reprint.html, /RD-00001/);

  const summary = deriveReceiptPaymentSummary(sampleBill);
  assert.equal(summary.confirmedCashInr, 200);
  assert.equal(summary.confirmedUpiInr, 460);

  const escLines = formatPosBillEscPos(sampleBill, { isReprint: true });
  for (const line of escLines) {
    const ascii = toPrinterText(line.text);
    const limit = line.large ? 16 : 32;
    assert.ok(ascii.length <= limit, `ESC/POS line exceeded ${limit} cols: ${ascii}`);
    assert.doesNotMatch(ascii, /Bonus Warning|Hard Close/);
  }
});

await runTest('Phase 3 RD Bill ID lookup, not-found eviction, pricing cache invalidation, and stale window pruning', async () => {
  const bill1 = makeSampleBill();
  const bill2 = { ...makeSampleBill(), id: '22222222-2222-4222-8222-222222222222', billNumber: 'RD-00002' };
  const storage = createInMemoryPosOfflineStore();
  await storage.upsertBill(bill1);
  await storage.upsertBill(bill2);

  let returnPricingV2 = false;
  let serverBills = [bill1];
  const calls = [];

  const api = createPosApi({
    getAuthToken: async () => 'valid_firebase_token',
    isOnline: () => true,
    storage,
    nowIso: () => '2026-09-15T12:00:00.000Z',
    invokeRpc: async (fnName, params) => {
      calls.push({ fnName, params });
      if (fnName === 'rd_pos_get_bill') {
        const lookup = String(params?.p_bill_id || '');
        if (lookup === 'RD-00001' || lookup === bill1.id) {
          return { data: bill1, error: null };
        }
        return { data: null, error: { message: `POS bill ${lookup} not found.` } };
      }
      if (fnName === 'rd_pos_list_bills') {
        return {
          data: {
            items: serverBills,
            totalCount: serverBills.length,
            page: 1,
            limit: 50,
            totalPages: 1,
          },
          error: null,
        };
      }
      if (fnName === 'rd_pos_get_pricing_rules') {
        return {
          data: {
            pricingVersion: returnPricingV2 ? '2026-pos-v2' : POS_PRICING_VERSION,
            setups: [],
            rules: [],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  });

  // Lookup by RD Bill ID normalizes uppercase and caches cleanly
  const fetchedByNum = await api.fetchPosBillByNumber('rd-00001');
  assert.equal(fetchedByNum.id, bill1.id);
  assert.equal(calls[0].params.p_bill_id, 'RD-00001');

  await assert.rejects(
    () => api.fetchPosBillByNumber('INVALID-99'),
    (err) => err instanceof PosApiError && err.code === 'VALIDATION_ERROR',
  );

  // Deleted/not-found bill on server is evicted from local cache immediately
  await assert.rejects(
    () => api.fetchPosBillDetails('RD-00002'),
    (err) => err instanceof PosApiError && err.code === 'NOT_FOUND',
  );
  assert.equal(await storage.readBillByNumber('RD-00002'), null);

  // Re-insert deleted bill2 locally as stale cache, then list full today window -> must prune bill2
  await storage.upsertBill(bill2);
  assert.equal((await storage.readBills()).length, 2);
  await api.fetchPosBills({ dateRange: 'today', page: 1, limit: 50 });
  const remaining = await storage.readBills();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].billNumber, 'RD-00001');

  // Pricing cache invalidation on version upgrade
  await api.fetchPosPricingRules();
  returnPricingV2 = true;
  const v2 = await api.fetchPosPricingRules();
  assert.equal(v2.pricingVersion, '2026-pos-v2');
  assert.equal((await storage.readPricingMatrix())?.pricingVersion, '2026-pos-v2');
});

await runTest('Uncertain network create never auto-replays offline, and explicit retry preserves exact mutationId', async () => {
  const storage = createInMemoryPosOfflineStore();
  const sampleBill = makeSampleBill();
  let failNetwork = true;
  const submittedMutationIds = [];

  const api = createPosApi({
    getAuthToken: async () => 'valid_firebase_token',
    isOnline: () => true,
    storage,
    nowIso: () => '2026-09-15T12:10:00.000Z',
    generateMutationId: (prefix) => `${prefix}_fixed_999`,
    invokeRpc: async (_fnName, params) => {
      submittedMutationIds.push(params.p_mutation_id);
      if (failNetwork) {
        return { data: null, error: { message: 'Failed to fetch: network timeout' } };
      }
      return { data: { ok: true, bill: sampleBill }, error: null };
    },
  });

  const firstAttempt = await api.createPosBill({
    customerName: 'Rohan Mehta',
    lines: [{ setupId: 'PC-01', playerCount: 1, initialHours: 1 }],
    payment: { mode: 'FULL_CASH' },
  });
  assert.equal(firstAttempt.status, 'UNRESOLVED');
  assert.equal(firstAttempt.mutationId, 'posmut_fixed_999');

  // Reconcile must NOT blindly replay financial payment ops automatically
  const recon = await api.reconcilePendingPosOperations();
  assert.equal(recon.syncStatus, 'UNRESOLVED_PENDING');
  assert.equal(submittedMutationIds.length, 1);

  // Explicit operator retry must use the exact original mutationId and remove pending op on confirm
  failNetwork = false;
  const retryRes = await api.retryUnresolvedOperation('posmut_fixed_999');
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.bill.billNumber, 'RD-00001');
  assert.deepEqual(submittedMutationIds, ['posmut_fixed_999', 'posmut_fixed_999']);
  assert.equal((await api.getPendingPosOperations()).length, 0);
});

await runTest('Realtime coordinator deduplicates burst events & prevents fetching already-deleted cascade bills', async () => {
  const storage = createInMemoryPosOfflineStore();
  const sampleBill = makeSampleBill();
  await storage.upsertBill(sampleBill);
  let currentBills = [sampleBill];
  let fetchCount = 0;
  let refreshCount = 0;

  const coord = createPosRealtimeCoordinator({
    fetchBillDetails: async () => {
      fetchCount++;
      return { ...sampleBill, version: 2 };
    },
    storage,
    onBillsUpdate: (updater) => {
      currentBills = updater(currentBills);
    },
    onScheduleListRefresh: () => {
      refreshCount++;
    },
    nowMs: () => 1_700_000_000_000,
  });

  // Burst UPDATEs on same table within 250ms deduplicate cleanly
  await Promise.all([
    coord.handleBillEvent(sampleBill.id, 'pos_bills', 'UPDATE'),
    coord.handleBillEvent(sampleBill.id, 'pos_bills', 'UPDATE'),
  ]);
  assert.equal(fetchCount, 1);

  // Parent DELETE evicts bill immediately and cascade child DELETEs do NOT trigger fetchBillDetails
  await coord.handleBillEvent(sampleBill.id, 'pos_bills', 'DELETE');
  await coord.handleBillEvent(sampleBill.id, 'pos_bill_items', 'DELETE');
  await coord.handleBillEvent(sampleBill.id, 'pos_bill_payments', 'DELETE');
  assert.equal(fetchCount, 1, 'Cascade DELETE events on child tables must never refetch deleted bill');
  assert.equal(currentBills.length, 0);
  assert.equal(await storage.readBill(sampleBill.id), null);
  assert.ok(refreshCount >= 2);
});

await runTest('Receipt formatting omits default Walk-in placeholder, prints optional logo, subtotal, total received, & wraps <= 32 cols', () => {
  const sampleBill = makeSampleBill({
    customerName: 'Walk-in Customer',
    customerPhone: null,
    lines: undefined,
  });
  const receipt = formatPosBillReceipt(sampleBill, { isReprint: true, includeLogo: true });
  assert.match(receipt.html, /\/icon\.svg/);
  assert.match(receipt.html, /Subtotal:/);
  assert.match(receipt.html, /Total Received:/);
  assert.doesNotMatch(receipt.html, /Walk-in Customer/);
  assert.doesNotMatch(receipt.html, /Mobile:/);
  assert.match(receipt.html, /\*\*\* REPRINT \*\*\*/);

  for (const line of receipt.lines) {
    const ascii = toPrinterText(line.text);
    assert.doesNotMatch(ascii, /Walk-in Customer/);
    const limit = line.large ? 16 : 32;
    assert.ok(ascii.length <= limit, `ESC/POS line exceeded ${limit} cols: ${ascii}`);
  }

  // XSS neutralization in HTML 58mm receipt output
  const xssBill = makeSampleBill({ customerName: '<script>alert(1)</script><img src=x onerror=alert(2)>' });
  const xssReceipt = formatPosBillReceipt(xssBill, { isReprint: false });
  assert.doesNotMatch(xssReceipt.html, /<script>/i);
  assert.doesNotMatch(xssReceipt.html, /<img src=x/i);
  assert.match(xssReceipt.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

await runTest('Receipt prints separate Bill Date and current IST PRINTED AT timestamp on print and reprints without mutating bill', async () => {
  // Older bill created 15 Sep 2026, 08:30 AM IST (tests September 3-letter canonical month fit at 32 cols)
  const sepBill = makeSampleBill({
    id: '33333333-3333-4333-8333-333333333333',
    billNumber: 'RD-00009',
    businessDate: '2026-09-15',
    createdAtIso: '2026-09-15T03:00:00.000Z', // 15 Sep 2026, 08:30 AM IST
    updatedAtIso: '2026-09-15T03:00:00.000Z',
  });

  const firstPrint = formatPosBillReceipt(sepBill, {
    isReprint: false,
    printedAtIso: '2026-12-12T03:45:00.000Z', // 12 Dec 2026, 09:15 AM IST
  });
  assert.match(firstPrint.html, /Bill Date:<\/span><span>15 Sep 2026, 08:30 AM/);
  assert.match(firstPrint.html, /PRINTED AT:<\/strong><strong>12 Dec 2026, 09:15 AM/);

  const secondReprint = formatPosBillReceipt(sepBill, {
    isReprint: true,
    printedAtIso: '2026-12-12T17:15:00.000Z', // 12 Dec 2026, 10:45 PM IST
  });
  assert.match(secondReprint.html, /Bill Date:<\/span><span>15 Sep 2026, 08:30 AM/);
  assert.match(secondReprint.html, /PRINTED AT:<\/strong><strong>12 Dec 2026, 10:45 PM/);
  assert.notEqual(firstPrint.printedAtIso, secondReprint.printedAtIso);
  assert.equal(sepBill.createdAtIso, '2026-09-15T03:00:00.000Z');

  // Verify live clock generation when printedAtIso is omitted (no cached timestamp)
  const livePrint1 = formatPosBillReceipt(sepBill, { isReprint: true });
  await new Promise((r) => setTimeout(r, 15));
  const livePrint2 = formatPosBillReceipt(sepBill, { isReprint: true });
  assert.notEqual(livePrint1.printedAtIso, livePrint2.printedAtIso);
  assert.match(livePrint1.printedAtDisplay, /^\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} (AM|PM)$/);

  // Verify 32-column ESC/POS alignment & zero mid-timestamp AM/PM wrap on both September and December dates
  const escLines = formatPosBillEscPos(sepBill, {
    isReprint: true,
    printedAtIso: '2026-12-12T17:15:00.000Z',
  });
  const texts = escLines.map((l) => toPrinterText(l.text));
  assert.ok(texts.some((t) => t === 'Bill Date: 15 Sep 2026, 08:30 AM'), `Expected single-line Bill Date, got: ${texts.join(' | ')}`);
  assert.ok(texts.some((t) => t === 'PRINTED AT: 12 Dec 2026 10:45 PM'), `Expected single-line PRINTED AT, got: ${texts.join(' | ')}`);
  assert.equal(texts.includes('AM') || texts.includes('PM'), false);
  for (const l of escLines) {
    const limit = l.large ? 16 : 32;
    assert.ok(toPrinterText(l.text).length <= limit, `ESC/POS line exceeded ${limit} cols: ${l.text}`);
  }
});

console.log('\n--------------------------------------------------------------------');
console.log(`POS Billing Phase 3 API/Offline/Realtime/Receipt Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
