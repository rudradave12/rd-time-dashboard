import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calculateAuthoritativePlayedSeconds,
  historyRecordToBillingSession,
} from '../client/src/utils/sessionBilling.ts';
import {
  createSessionBillingApi,
  createSessionBillingPrinterAdapter,
} from '../client/src/services/sessionBillingApi.ts';
import { formatPosBillReceipt } from '../client/src/utils/posReceiptFormatter.ts';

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
console.log('  RD TIME DASHBOARD — AUDIT REMEDIATION & PRINTER INTEGRATION QA');
console.log('====================================================================\n');

runTest('1. printerService.ts has ZERO diff vs git HEAD (internal printer module untouched)', () => {
  const diff = execSync('git diff HEAD -- client/src/services/printerService.ts', {
    cwd: projectRoot,
    encoding: 'utf8',
  }).trim();
  assert.equal(diff, '', 'printerService.ts must remain unmodified at git HEAD');
});

runTest('2. client/public/_headers allows first-party WebUSB while keeping third-party lock', () => {
  const headers = fs.readFileSync(path.join(projectRoot, 'client/public/_headers'), 'utf8');
  assert.equal(headers.includes('usb=(self)'), true, 'Permissions-Policy should include usb=(self)');
  assert.equal(headers.includes('usb=()'), false, 'Permissions-Policy must not block self WebUSB with usb=()');
});

await runAsyncTest('3. Consumer printer adapter delegates to unmodified printerService interface safely', async () => {
  const makeMockPrinter = (opts) => {
    let htmlOpened = 0;
    let escposCalls = 0;
    return {
      getCalls: () => ({ htmlOpened, escposCalls }),
      iface: {
        getConnectionType: () => opts.type,
        getStatus: () => ({
          isSupported: opts.isSupported ?? true,
          isConnected: opts.reconnectOk ?? true,
          deviceName: opts.deviceName ?? 'KP206B-UB Mock',
          connectionType: opts.type,
        }),
        getLastError: () => opts.lastError,
        reconnect: async () => opts.reconnectOk ?? true,
        printEscPos: async () => {
          escposCalls++;
          return opts.escposOk ?? true;
        },
        printHtml58mm: () => {
          htmlOpened++;
        },
      },
    };
  };

  // A. Direct USB auto-print success -> PRINTED without opening browser dialog
  const usbOk = makeMockPrinter({ type: 'USB', reconnectOk: true, escposOk: true });
  const usbAdapter = createSessionBillingPrinterAdapter(usbOk.iface);
  const autoUsb = await usbAdapter.attemptAutoPrintSessionBill('t', '<p/>', [{ text: 'TEST' }]);
  assert.equal(autoUsb.status, 'PRINTED');
  assert.equal(autoUsb.connectionType, 'USB');
  assert.equal(usbOk.getCalls().htmlOpened, 0);
  assert.equal(usbOk.getCalls().escposCalls, 1);

  // B. Bluetooth reconnect false -> NOT_PRINTED, zero dialog popup
  const btOffline = makeMockPrinter({ type: 'BLUETOOTH', reconnectOk: false, lastError: 'Device sleeping' });
  const btAdapter = createSessionBillingPrinterAdapter(btOffline.iface);
  const autoBt = await btAdapter.attemptAutoPrintSessionBill('t', '<p/>', [{ text: 'TEST' }]);
  assert.equal(autoBt.status, 'NOT_PRINTED');
  assert.equal(autoBt.errorMessage, 'Device sleeping');
  assert.equal(btOffline.getCalls().htmlOpened, 0);
  assert.equal(btOffline.getCalls().escposCalls, 0);

  // C. Direct USB hardware write fails -> PRINT_FAILED
  const usbFail = makeMockPrinter({ type: 'USB', reconnectOk: true, escposOk: false, lastError: 'Paper out' });
  const autoFail = await createSessionBillingPrinterAdapter(usbFail.iface).attemptAutoPrintSessionBill('t', '<p/>', [{ text: 'TEST' }]);
  assert.equal(autoFail.status, 'PRINT_FAILED');
  assert.equal(autoFail.errorMessage, 'Paper out');

  // D. BROWSER auto-print -> NOT_PRINTED and NEVER pops unsolicited browser print dialog
  const browserPrinter = makeMockPrinter({ type: 'BROWSER' });
  const browserAdapter = createSessionBillingPrinterAdapter(browserPrinter.iface);
  const autoBrowser = await browserAdapter.attemptAutoPrintSessionBill('t', '<p/>', [{ text: 'TEST' }]);
  assert.equal(autoBrowser.status, 'NOT_PRINTED');
  assert.equal(browserPrinter.getCalls().htmlOpened, 0);

  // E. BROWSER manual print/reprint -> opens 58mm browser dialog honestly as NOT_PRINTED
  const manualBrowser = await browserAdapter.printSessionBillManual('t', '<p/>', [{ text: 'TEST' }]);
  assert.equal(manualBrowser.status, 'NOT_PRINTED');
  assert.equal(manualBrowser.dialogOpened, true);
  assert.equal(browserPrinter.getCalls().htmlOpened, 1);

  // F. SessionBillingApi works directly with raw unmodified printerService interface too
  const rawPrinterCalls = [];
  const sampleBill = {
    id: '00000000-0000-4000-8000-000000000101',
    billNumber: 'SB-20261212-0099',
    sessionId: 'ses_raw_1',
    bookingId: null,
    bookingGroupId: null,
    bookingFoodClaimed: false,
    businessDate: '2026-12-12',
    tokenNumber: 99,
    tokenDisplay: 'TK-099',
    stationId: '50-ps5-a',
    setupNameSnapshot: '50 A PS5',
    setupTitleSnapshot: '50" TV • PS5',
    platformSnapshot: 'PS5',
    playerCountSnapshot: 2,
    customerNameSnapshot: 'Print Check',
    customerPhoneSnapshot: null,
    actualPlayedSeconds: 3600,
    actualDurationDisplay: '1h',
    totalPauseSecondsSnapshot: 0,
    foodSubtotalInr: 120,
    gameplayAmountInr: 200,
    finalTotalInr: 320,
    currency: 'INR',
    printStatus: 'NOT_PRINTED',
    lastPrintJobId: null,
    printAttempts: 0,
    printedAtIso: null,
    lastPrintError: null,
    createdBy: 'staff_1',
    createdAtIso: '2026-12-12T10:00:00.000Z',
    items: [
      {
        id: 'sbi_1',
        billId: '00000000-0000-4000-8000-000000000101',
        foodItemId: 'maggi',
        foodNameSnapshot: 'Maggi',
        categorySnapshot: 'quick_bites',
        categoryLabelSnapshot: 'Quick Bites',
        unitPriceSnapshotInr: 120,
        bookingQuantity: 0,
        sessionQuantity: 1,
        quantity: 1,
        lineTotalInr: 120,
        sourceBookingId: null,
        sourceSessionOrderIds: ['sfo_1'],
        sortOrder: 1,
      },
    ],
  };

  const api = createSessionBillingApi({
    invokeRpc: async (fnName, params) => {
      rawPrinterCalls.push(fnName);
      if (fnName === 'rd_record_session_bill_print_result') {
        const payload = (params?.p_payload ?? {});
        return {
          data: {
            deduplicated: false,
            printJobId: 'pj_1',
            bill: {
              ...sampleBill,
              printStatus: payload.status,
              printAttempts: 1,
              printedAtIso: '2026-12-12T10:05:00.000Z',
            },
          },
          error: null,
        };
      }
      if (fnName === 'rd_list_unbilled_food_session_ids') {
        return { data: ['ses_unbilled_9'], error: null };
      }
      return { data: null, error: null };
    },
    getAuthToken: async () => 'token',
    isOnline: () => true,
    printer: usbOk.iface,
  });

  const outcome = await api.attemptAutoPrintSessionBill(sampleBill);
  assert.equal(outcome.printStatus, 'PRINTED');
  assert.deepEqual(rawPrinterCalls, ['rd_record_session_bill_print_result']);
  const unbilledIds = await api.fetchUnbilledFoodSessionIds(['ses_unbilled_9']);
  assert.deepEqual(unbilledIds, ['ses_unbilled_9']);
});

runTest('4. POS print/reprint and Session UI workflows wire through printerService & sessionBillingApi', () => {
  const posBuilder = fs.readFileSync(path.join(projectRoot, 'client/src/components/pos/PosBillBuilder.tsx'), 'utf8');
  const posHistory = fs.readFileSync(path.join(projectRoot, 'client/src/components/pos/PosHistoryTable.tsx'), 'utf8');
  const posModal = fs.readFileSync(path.join(projectRoot, 'client/src/components/pos/PosBillDetailModal.tsx'), 'utf8');
  const histTable = fs.readFileSync(path.join(projectRoot, 'client/src/components/history/HistoryTable.tsx'), 'utf8');
  const histModal = fs.readFileSync(path.join(projectRoot, 'client/src/components/history/HistoryDetailModal.tsx'), 'utf8');

  assert.equal(posBuilder.includes('printerService.printPosBillTicket'), true);
  assert.equal(posHistory.includes('printerService.printPosBillTicket'), true);
  assert.equal(posModal.includes('printerService.printPosBillTicket'), true);
  assert.equal(posModal.includes('formatPosBillReceipt(detailBill, { isReprint })'), true);

  assert.equal(histTable.includes('manualPrintSessionBill'), true);
  assert.equal(histTable.includes('CREATE FINAL BILL'), true);
  assert.equal(histModal.includes('manualPrintSessionBill'), true);
  assert.equal(histModal.includes('CREATE FINAL BILL'), true);

  // Confirm dynamic PRINTED AT on POS receipts preserves original date & reprint marker
  const receipt = formatPosBillReceipt(
    {
      id: 'b_1',
      billNumber: 'RD-20261212-0001',
      businessDate: '2026-12-12',
      customerName: 'POS Guest',
      customerPhone: null,
      status: 'PAID',
      setupSubtotalInr: 100,
      foodSubtotalInr: 0,
      totalAmountInr: 100,
      cashAmountInr: 100,
      upiAmountInr: 0,
      receivedAmountInr: 100,
      paymentMode: 'CASH',
      version: 1,
      createdAtIso: '2026-12-12T06:00:00.000Z',
      createdBy: 'staff_1',
      items: [],
      foodItems: [],
      payments: [],
    },
    { isReprint: true, printedAtIso: '2026-12-12T08:45:00.000Z' },
  );
  const combinedText = receipt.lines.map((line) => line.text).join('\n');
  assert.equal(combinedText.includes('*** REPRINT ***'), true);
  assert.equal(combinedText.includes('PRINTED AT:'), true);
  assert.equal(receipt.html.includes('PRINTED AT'), true);
});

runTest('5. Finding 02: Post-close recovery preserves recorded auto-close duration & auto-end flag', () => {
  const autoClosedRecord = {
    id: 'ses_auto_1',
    sessionId: 'ses_auto_1',
    bookingId: null,
    groupId: null,
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    stationLabel: 'A',
    setupTypeId: 'tv50_ps5',
    setupTitle: '50" TV • PS5',
    platform: 'PS5',
    category: '50_ps5',
    tier: null,
    customerName: 'Overtime Guest',
    customerPhone: '9999999999',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-12T07:00:00.000Z',
    startTime: '2026-12-12T07:00:00.000Z',
    endTime: '2026-12-12T08:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    finalEndTime: '2026-12-12T08:10:00.000Z',
    startMethod: 'MANUAL',
    totalPlayedSeconds: 4200,
    totalPauseSeconds: 300,
    status: 'COMPLETED',
    completedAt: '2026-12-12T08:10:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    hasUnbilledFood: true,
    sessionBill: null,
  };

  const session = historyRecordToBillingSession(autoClosedRecord);
  assert.equal(session.status, 'completed');
  assert.equal(session.finalEndTime, '2026-12-12T08:10:00.000Z');
  // Even if billing recovery runs 3 hours later, duration uses finalEndTime (1h 10m - 5m pause = 65m = 3900s)
  const laterNow = new Date('2026-12-12T11:30:00.000Z').getTime();
  assert.equal(calculateAuthoritativePlayedSeconds(session, laterNow), 3900);

  const liveHook = fs.readFileSync(path.join(projectRoot, 'client/src/hooks/useLiveSessions.ts'), 'utf8');
  assert.equal(liveHook.includes('allowUnbilledFoodAutoClose: true'), true);
});

runTest('6. SQL hardening migration 20261212160000 enforces Findings 02, 05 & 08 cleanly', () => {
  const sqlPath = path.join(
    projectRoot,
    'supabase/migrations/20261212160000_rd_audit_remediation_and_hardening.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /begin;/i);
  assert.match(sql, /commit;/i);
  assert.match(sql, /revoke all on table public\.session_transfers from public, anon, authenticated;/i);
  assert.match(sql, /grant select on table public\.session_transfers to authenticated;/i);
  assert.match(sql, /create trigger trg_guard_unbilled_food_session_close/i);
  assert.match(sql, /rd_session_has_unbilled_food/i);
  assert.match(sql, /rd_list_unbilled_food_session_ids/i);
  assert.match(sql, /'active', 'paused', 'completed'/i);
  assert.match(sql, /v_effective_now := least\(v_now, v_close_boundary\)/i);
  assert.match(sql, /v_exp_ver_text !~ '\^\[0-9\]\+\$'/);
  assert.match(sql, /v_bill_id_text !~\* '\^\[0-9a-f\]\{8\}-/);
  assert.match(sql, /Idempotency conflict: mutation ID/i);
  assert.match(sql, /coalesce\(v_existing_rec\.payload, '\{\}'::jsonb\) is distinct from p_payload/i);
  assert.match(sql, /create table if not exists public\.session_pending_food_bills/i);
  assert.match(sql, /'PENDING_PRICE_CLOSE'/i);
  assert.match(sql, /create or replace function public\.rd_close_session_pending_food_pricing/i);
  assert.match(sql, /create or replace function public\.rd_list_pending_food_bills/i);
  assert.match(sql, /create or replace function public\.rd_get_configured_booking_food_ids/i);
  assert.match(sql, /create or replace function public\.rd_enforce_booking_food_pricing_guard/i);
  assert.match(sql, /Ordering is disabled for/i);
  assert.equal((sql.match(/create or replace function public\.rd_auto_end_midnight_sessions/gi) || []).length, 1);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Audit Remediation & Printer QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) process.exit(1);
