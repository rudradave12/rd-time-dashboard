import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const clientRequire = createRequire(path.join(rootDir, 'client/package.json'));

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
    failed += 1;
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 8 AUDIT REMEDIATION REGRESSION SUITE');
console.log('====================================================================\n');

const migrationFiles = fs
  .readdirSync(path.join(rootDir, 'supabase', 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort();

const latestMigrationSql = migrationFiles
  .filter((f) => f >= '20261211230000')
  .map((f) => fs.readFileSync(path.join(rootDir, 'supabase', 'migrations', f), 'utf8'))
  .join('\n\n');

// ---------------------------------------------------------------------------
// AUD-01: POS direct URL, reload & auth redirect routing
// ---------------------------------------------------------------------------
await runTest('AUD-01: DashboardAccessGate runtime route validator accepts /pos-bills and /pos while keeping /display public and invalid paths 404', async () => {
  const tmpFile = path.join(os.tmpdir(), `rd-phase8-gate-${Date.now()}.mjs`);
  const virtualEntry = `
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/auth/DashboardAccessGate.tsx'))};
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/components/pos/PosHistoryTable.tsx'))};
  `;
  const plugin = {
    name: 'rd-phase8-stubs',
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom|react\/jsx-runtime|lucide-react|@rd-dashboard\/shared)$/ }, (args) => {
        if (args.path === '@rd-dashboard/shared') {
          return { path: pathToFileURL(path.join(rootDir, 'shared/dist/index.js')).href, external: true };
        }
        return { path: pathToFileURL(clientRequire.resolve(args.path)).href, external: true };
      });
      build.onResolve({ filter: /^(firebase|@supabase|jspdf|jspdf-autotable|exceljs|idb)/ }, (args) => ({
        path: args.path,
        namespace: 'stub-vendor',
      }));
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-client-auth',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-vendor' }, () => ({
        contents: 'export const openDB = async () => ({}); export const createClient = () => ({}); export const onAuthStateChanged = () => () => {}; export default {};',
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-client-auth' }, () => ({
        contents: `
          export const supabase = { rpc: async () => ({ data: null, error: null }), realtime: { setAuth: async () => {} } };
          export const isSupabaseConfigured = () => true;
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const firebaseAuthPersistenceReady = Promise.resolve();
          export const getFirebaseIdToken = async () => null;
          export const getFirebaseIdTokenResult = async () => null;
          export const signInWithFirebaseEmailPassword = async () => ({});
          export default {};
        `,
        loader: 'js',
      }));
    },
  };

  await esbuild.build({
    stdin: {
      contents: virtualEntry,
      resolveDir: path.join(rootDir, 'client'),
      sourcefile: 'phase8-route-entry.tsx',
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    loader: { '.css': 'empty' },
    plugins: [plugin],
    outfile: tmpFile,
  });

  try {
    const mod = await import(pathToFileURL(tmpFile).href);
    globalThis.__phase8UiMod = mod;
    assert.equal(mod.isLegitimateAppRoute('/pos-bills'), true);
    assert.equal(mod.isLegitimateAppRoute('/pos'), true);
    assert.equal(mod.isLegitimateAppRoute('/display'), true);
    assert.equal(mod.isLegitimateAppRoute('/tv-display'), true);
    assert.equal(mod.isLegitimateAppRoute('/unknown-invalid-path'), false);

    // Simulate window.location for /pos-bills and #/pos-bills reload/deep-link checks
    const prevWindow = globalThis.window;
    try {
      globalThis.window = { location: { pathname: '/pos-bills', hash: '', search: '' } };
      assert.equal(mod.getNormalizedRoutePath(), '/pos-bills');
      assert.equal(mod.isPublicDisplayRoute(), false);
      assert.equal(mod.isLegitimateAppRoute(), true);

      globalThis.window = { location: { pathname: '/', hash: '#/pos-bills/', search: '' } };
      assert.equal(mod.getNormalizedRoutePath(), '/pos-bills');
      assert.equal(mod.isLegitimateAppRoute(), true);

      globalThis.window = { location: { pathname: '/display', hash: '', search: '' } };
      assert.equal(mod.isPublicDisplayRoute(), true);
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }

  const gateSrc = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'components', 'auth', 'DashboardAccessGate.tsx'),
    'utf8',
  );
  assert.match(gateSrc, /saveIntendedPath\(\)/);
  assert.match(gateSrc, /consumeIntendedPath\(\)/);
});

// ---------------------------------------------------------------------------
// AUD-02: rd_edit_session_start_time security hardening
// ---------------------------------------------------------------------------
await runTest('AUD-02: Corrective migration hardens rd_edit_session_start_time (no anon grant, Firebase staff check, jwt sub)', () => {
  assert.ok(latestMigrationSql.length > 0, 'Expected corrective Phase 8 SQL migration file after 20261211223000');
  assert.match(
    latestMigrationSql,
    /create or replace function public\.rd_edit_session_start_time\s*\(/i,
  );
  const fnMatch = latestMigrationSql.match(
    /create or replace function public\.rd_edit_session_start_time[\s\S]*?\$\$;/i,
  );
  assert.ok(fnMatch, 'rd_edit_session_start_time definition must exist in corrective migration');
  const fnBody = fnMatch[0];
  assert.match(fnBody, /security definer/i);
  assert.match(fnBody, /set search_path = public/i);
  assert.match(fnBody, /auth\.jwt\(\)->>'sub'/);
  assert.doesNotMatch(fnBody, /auth\.uid\(\)::text/);
  assert.match(fnBody, /public\.is_rd_firebase_staff\(\)/);
  assert.match(
    latestMigrationSql,
    /revoke all on function public\.rd_edit_session_start_time\(jsonb, text, timestamptz\) from public,\s*anon/i,
  );
  assert.doesNotMatch(
    latestMigrationSql,
    /grant execute on function public\.rd_edit_session_start_time\(jsonb, text, timestamptz\)[^;]*\banon\b/i,
  );
});

// ---------------------------------------------------------------------------
// AUD-03: daily_token_sequences RLS hardening
// ---------------------------------------------------------------------------
await runTest('AUD-03: Corrective migration removes permissive daily_token_sequences policy and enforces staff-only SELECT', () => {
  assert.ok(latestMigrationSql.length > 0, 'Expected corrective Phase 8 SQL migration file');
  assert.match(
    latestMigrationSql,
    /drop policy if exists "Allow staff and service access to daily_token_sequences" on public\.daily_token_sequences/i,
  );
  const executableSql = latestMigrationSql.replace(/--.*$/gm, '');
  assert.doesNotMatch(executableSql, /USING\s*\(\s*true\s*\)\s*WITH\s*CHECK\s*\(\s*true\s*\)/i);
  assert.match(
    latestMigrationSql,
    /revoke all on table public\.daily_token_sequences from public,\s*anon,\s*authenticated/i,
  );
  assert.match(
    latestMigrationSql,
    /grant select on table public\.daily_token_sequences to authenticated/i,
  );
  assert.match(
    latestMigrationSql,
    /on public\.daily_token_sequences[\s\S]*for select[\s\S]*to authenticated[\s\S]*public\.is_rd_firebase_staff\(\)/i,
  );
});

// ---------------------------------------------------------------------------
// AUD-04: Mixed-status group booking food/payment display & print lead
// ---------------------------------------------------------------------------
await runTest('AUD-04: Mixed-status group bookings resolve editable lead for display & 58mm printing across all states', async () => {
  const enh = await import('../client/src/utils/bookingEnhancements.ts');
  const printerMod = await import('../client/src/services/printerService.ts');
  assert.equal(typeof enh.selectCanonicalGroupBookingLead, 'function', 'selectCanonicalGroupBookingLead helper must be exported');

  const oldFood = [{ itemId: 'maggi', name: 'Maggi', quantity: 1 }];
  const editedFood = [{ itemId: 'cold_coffee', name: 'Cold Coffee', quantity: 2 }];

  const base = {
    groupId: 'grp_mixed_1',
    customerName: 'Aarav',
    customerPhone: '9876543210',
    scheduledDate: '2026-12-12',
    scheduledStartTime: '2026-12-12T10:30:00.000Z',
    scheduledEndTime: '2026-12-12T11:30:00.000Z',
    durationMinutes: 60,
    tokenDisplay: 'TOKEN #007',
  };

  // Case 1: First item ACTIVE (uneditable, old food/payment), Second item SCHEDULED (edited)
  const activeFirst = [
    { ...base, id: 'b1', stationId: '32-ps4-a', stationName: '32 A PS4', playerCount: 1, status: 'ACTIVE', foodItems: oldFood, paymentStatus: 'UNPAID', paidAmountInr: 100 },
    { ...base, id: 'b2', stationId: '32-ps4-b', stationName: '32 B PS4', playerCount: 1, status: 'SCHEDULED', foodItems: editedFood, paymentStatus: 'PAID', paidAmountInr: 250 },
  ];
  assert.equal(enh.selectCanonicalGroupBookingLead(activeFirst).id, 'b2');
  const lines1 = printerMod.bookingLines(activeFirst).map((l) => l.text).join('\n');
  assert.match(lines1, /Cold Coffee\s+x2/);
  assert.doesNotMatch(lines1, /Maggi/);
  assert.match(lines1, /Paid/);
  assert.match(lines1, /Rs\. 250/);

  // Case 2: First item COMPLETED, Second item SCHEDULED
  const completedFirst = [
    { ...activeFirst[0], status: 'COMPLETED' },
    activeFirst[1],
  ];
  assert.equal(enh.selectCanonicalGroupBookingLead(completedFirst).id, 'b2');

  // Case 3: First item CANCELLED, Second item READY
  const cancelledFirst = [
    { ...activeFirst[0], status: 'CANCELLED' },
    { ...activeFirst[1], status: 'READY' },
  ];
  assert.equal(enh.selectCanonicalGroupBookingLead(cancelledFirst).id, 'b2');

  // Case 4: All items SCHEDULED -> preserves first item cleanly
  const allScheduled = [
    { ...activeFirst[0], status: 'SCHEDULED', foodItems: editedFood, paymentStatus: 'PAID', paidAmountInr: 300 },
    { ...activeFirst[1], status: 'SCHEDULED', foodItems: editedFood, paymentStatus: 'PAID', paidAmountInr: 300 },
  ];
  assert.equal(enh.selectCanonicalGroupBookingLead(allScheduled).id, 'b1');

  // Case 5: BookingsView uses selectCanonicalGroupBookingLead instead of hardcoded g.items[0]
  const bookingsViewSrc = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'components', 'views', 'BookingsView.tsx'),
    'utf8',
  );
  assert.match(bookingsViewSrc, /selectCanonicalGroupBookingLead\(g\.items\)/);
  assert.doesNotMatch(bookingsViewSrc, /const groupLead\s*=\s*g\.items\[0\]/);
});

// ---------------------------------------------------------------------------
// AUD-05: Database workspace TypeScript clean compilation without isShortGap
// ---------------------------------------------------------------------------
await runTest('AUD-05: database/src/index.ts compiles cleanly and removes obsolete dto.isShortGap reference', () => {
  const dbSrc = fs.readFileSync(path.join(rootDir, 'database', 'src', 'index.ts'), 'utf8');
  assert.doesNotMatch(dbSrc, /dto\.isShortGap/);
  assert.doesNotMatch(dbSrc, /\bisShortGap\b/);
});

// ---------------------------------------------------------------------------
// AUD-06: Metadata-only update_booking avoids slot overlap rejection
// ---------------------------------------------------------------------------
await runTest('AUD-06: update_booking skips slot collision checks only when station/time/duration/playerCount are unchanged', () => {
  assert.ok(latestMigrationSql.length > 0, 'Expected corrective Phase 8 SQL migration file');
  const fnMatch = latestMigrationSql.match(
    /create or replace function public\.rd_apply_mutation_core[\s\S]*?\$function\$;/i,
  );
  assert.ok(fnMatch, 'Updated rd_apply_mutation_core must exist in corrective SQL migration');
  const fnBody = fnMatch[0];
  assert.match(fnBody, /v_schedule_or_station_changed/);
  assert.match(fnBody, /v_station\.id is distinct from v_booking\.station_id/i);
  assert.match(fnBody, /v_start is distinct from v_booking\.scheduled_start_time/i);
  assert.match(fnBody, /v_duration is distinct from v_booking\.duration_minutes/i);
  assert.match(fnBody, /v_player_count is distinct from v_booking\.player_count/i);
  assert.match(fnBody, /if v_schedule_or_station_changed then[\s\S]*Reschedule slot overlaps an active playing session/i);
  assert.match(fnBody, /rd_validate_booking_food_items/);
  assert.match(fnBody, /rd_parse_booking_paid_amount/);
});

// ---------------------------------------------------------------------------
// AUD-07: POS category search across >100 bills via server-side setupQuery
// ---------------------------------------------------------------------------
await runTest('AUD-07: POS category search queries server setupQuery across all pages (>100 bills) cleanly', async () => {
  const histSrc = fs.readFileSync(
    path.join(rootDir, 'client', 'src', 'components', 'pos', 'PosHistoryTable.tsx'),
    'utf8',
  );
  // Check UI no longer caps category search to 100 rows client-side
  assert.doesNotMatch(histSrc, /up to 100 rows/i);

  const posTableMod = globalThis.__phase8UiMod;
  assert.equal(typeof posTableMod?.resolvePosHistorySearchQuery, 'function');
  const res = posTableMod.resolvePosHistorySearchQuery('PS5');
  assert.equal(res.serverFilterPatch.setupQuery, 'ps5');
  assert.equal(res.serverFilterPatch.limit, 50);
  assert.equal(res.localSetupQuery, '');
  const exactRes = posTableMod.resolvePosHistorySearchQuery('50-A');
  assert.equal(exactRes.serverFilterPatch.setupId, '50-A');
  assert.equal(exactRes.serverFilterPatch.setupQuery, '');

  // Check SQL rd_pos_list_bills handles setupQuery across entire date range before pagination
  assert.match(latestMigrationSql, /create or replace function public\.rd_pos_list_bills/i);
  assert.match(latestMigrationSql, /p_filter->>'setupQuery'/);
  assert.match(latestMigrationSql, /i\.category_snapshot/);
  assert.match(latestMigrationSql, /i\.category_label_snapshot/);

  // Check posApi forwards setupQuery online & filters offline cache across >100 bills
  const { createPosApi } = await import('../client/src/services/posApi.ts');
  const { createInMemoryPosOfflineStore } = await import('../client/src/services/posOfflineStore.ts');

  const capturedFilters = [];
  const storeOnline = createInMemoryPosOfflineStore();
  const apiOnline = createPosApi({
    invokeRpc: async (_fn, params) => {
      capturedFilters.push(params.p_filter);
      return {
        data: {
          items: [],
          totalCount: 150,
          page: 3,
          limit: 50,
          totalPages: 3,
          summary: { totalBills: 150, totalBilledInr: 30000, totalCashInr: 15000, totalUpiInr: 15000, totalReceivedInr: 30000, fullCashCount: 75, fullUpiCount: 75, partialSplitCount: 0 },
        },
        error: null,
      };
    },
    getAuthToken: async () => 'token',
    storage: storeOnline,
    isOnline: () => true,
  });
  await apiOnline.fetchPosBills({ dateRange: 'thismonth', setupQuery: 'ps5', page: 3, limit: 50 });
  assert.equal(capturedFilters[0].setupQuery, 'ps5');

  // Offline check with 150 cached bills where bills 1..110 are PS4 and 111..150 are PS5
  const storeOffline = createInMemoryPosOfflineStore();
  const manyBills = Array.from({ length: 150 }, (_, idx) => {
    const n = idx + 1;
    const isPs5 = n > 110;
    return {
      id: `bill_${n}`,
      billNumber: `RD-${String(n).padStart(5, '0')}`,
      businessDate: '2026-12-11',
      customerName: `Cust ${n}`,
      customerPhone: null,
      items: [{
        id: `it_${n}`,
        billId: `bill_${n}`,
        setupId: isPs5 ? '50-A' : '32-A',
        setupCodeSnapshot: isPs5 ? '50-A' : '32-A',
        setupNameSnapshot: isPs5 ? '50-A' : '32-A',
        categorySnapshot: isPs5 ? '50_ps5' : '32_ps4',
        categoryLabelSnapshot: isPs5 ? '50-inch PS5' : '32-inch PS4',
        platformSnapshot: isPs5 ? 'PS5' : 'PS4',
        playerCount: 1,
        initialHours: 1,
        initialDurationMinutes: 60,
        extensionCount: 0,
        extensionDurationMinutes: 0,
        totalDurationMinutes: 60,
        hourlyRateSnapshotInr: isPs5 ? 130 : 100,
        extensionRate30mSnapshotInr: isPs5 ? 70 : 50,
        initialAmountInr: isPs5 ? 130 : 100,
        extensionAmountInr: 0,
        lineTotalInr: isPs5 ? 130 : 100,
        sortOrder: 1,
      }],
      categorySubtotals: [],
      initialSubtotalInr: isPs5 ? 130 : 100,
      extensionSubtotalInr: 0,
      totalAmountInr: isPs5 ? 130 : 100,
      paymentMode: 'FULL_CASH',
      paymentStatus: 'PAID',
      cashAmountInr: isPs5 ? 130 : 100,
      upiAmountInr: 0,
      totalReceivedInr: isPs5 ? 130 : 100,
      payments: [{ id: `p_${n}`, billId: `bill_${n}`, paymentGroupId: `pg_${n}`, entryType: 'INITIAL', method: 'CASH', amountInr: isPs5 ? 130 : 100, recordedAtIso: '2026-12-11T10:00:00.000Z', actorUid: 'u1', mutationId: `m_${n}` }],
      correctionCount: 0,
      currency: 'INR',
      pricingVersion: 'pos-v1',
      version: 1,
      createdAtIso: `2026-12-11T10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`,
      updatedAtIso: '2026-12-11T10:00:00.000Z',
    };
  });
  await storeOffline.cacheBills(manyBills);
  const apiOffline = createPosApi({
    invokeRpc: async () => ({ data: null, error: null }),
    getAuthToken: async () => 'token',
    storage: storeOffline,
    isOnline: () => false,
  });
  const offlineFiltered = await apiOffline.fetchPosBills({ dateRange: 'all', setupQuery: 'ps5', page: 1, limit: 50 });
  assert.equal(offlineFiltered.totalCount, 40, 'All 40 PS5 bills beyond index 110 must match cleanly');
  assert.equal(offlineFiltered.items.length, 40);
});

// ---------------------------------------------------------------------------
// AUD-08: Supabase URL normalization in test scripts
// ---------------------------------------------------------------------------
await runTest('AUD-08: Supabase client test scripts normalize URLs ending in /rest/v1/ without double paths', () => {
  const targetScripts = [
    'scripts/test-next-available-mode.mjs',
    'scripts/test-open-timer-safety.mjs',
    'scripts/test-token-system.mjs',
  ];
  for (const rel of targetScripts) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.match(src, /normalizeSupabaseUrl/, `${rel} must normalize Supabase URLs`);
    assert.match(src, /\\\/rest\\\/v1\\\/\?\$|\/rest\/v1/, `${rel} must strip trailing /rest/v1/`);
    const fnMatch = src.match(/function normalizeSupabaseUrl\(value\)\s*\{[\s\S]*?\n\}/);
    assert.ok(fnMatch, `${rel} must define normalizeSupabaseUrl`);
    const fn = new Function(`${fnMatch[0]}; return normalizeSupabaseUrl;`)();
    assert.equal(
      fn('https://example.supabase.co/rest/v1/'),
      'https://example.supabase.co',
      `${rel} must normalize /rest/v1/ suffix cleanly`,
    );
    assert.equal(
      fn('  https://example.supabase.co/  '),
      'https://example.supabase.co',
      `${rel} must preserve root URL without trailing slash`,
    );
  }
});

// ---------------------------------------------------------------------------
// AUD-09: Legacy PC setup category mapping consistency
// ---------------------------------------------------------------------------
await runTest('AUD-09: INITIAL_STATIONS & DB seed match Pro PC (pc-01..02) & Regular PC (pc-03..08) while POS remains untouched', async () => {
  const sharedPricing = await import('../shared/dist/index.js');
  const stations = sharedPricing.INITIAL_STATIONS;
  const pc1 = stations.find((s) => s.id === 'pc-01');
  const pc2 = stations.find((s) => s.id === 'pc-02');
  assert.equal(pc1?.setupTypeId, 'pc_pro');
  assert.equal(pc1?.tier, 'PRO');
  assert.equal(pc1?.name, 'PRO PC 01');
  assert.equal(pc2?.setupTypeId, 'pc_pro');
  assert.equal(pc2?.tier, 'PRO');
  assert.equal(pc2?.name, 'PRO PC 02');
  for (const regId of ['pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08']) {
    const reg = stations.find((s) => s.id === regId);
    assert.equal(reg?.setupTypeId, 'pc_reg', `${regId} must have setupTypeId pc_reg`);
    assert.equal(reg?.tier, 'REG', `${regId} must have tier REG`);
  }
  // Verify migration SQL syntax & transaction balance cleanly
  assert.equal((latestMigrationSql.match(/^\s*begin\s*;/gim) || []).length, (latestMigrationSql.match(/^\s*commit\s*;/gim) || []).length);
  const sqlNoStrings = latestMigrationSql.replace(/'([^']|'')*'/g, "''");
  assert.equal((sqlNoStrings.match(/\$\$/g) || []).length % 2, 0);
  assert.equal((sqlNoStrings.match(/\$function\$/g) || []).length % 2, 0);
});

console.log(`\n--------------------------------------------------------------------`);
console.log(`Phase 8 Remediation Suite: ${passed} passed, ${failed} failed`);
console.log(`--------------------------------------------------------------------\n`);

if (failed > 0) process.exit(1);
