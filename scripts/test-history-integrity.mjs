import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  MAX_HISTORY_CHILD_BATCH_SIZE,
  chunkIds,
  computeHistorySummaryFromRecords,
  filterHistoryRecords,
  getBusinessDateForHistoryRecord,
  groupHistoryRecords,
  istDateStartIso,
  matchesHistorySearch,
  paginateHistoryGroups,
  resolveHistoryDateWindowIst,
  sortHistoryRecordsDeterministic,
} from '../client/src/utils/historyData.ts';
import {
  assertSyntheticTestBusinessDate,
  resolveStagingMutationTarget,
} from './test-mutation-safety.mjs';
import { PRODUCTION_SUPABASE_PROJECT_REF } from './verify-staging-isolation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const clientRequire = createRequire(path.join(rootDir, 'client/package.json'));
const viteRequire = createRequire(clientRequire.resolve('vite'));
const esbuild = (() => {
  try {
    return viteRequire('esbuild');
  } catch {
    return clientRequire('esbuild');
  }
})();

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
    failed += 1;
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 3 HISTORY INTEGRITY REGRESSION SUITE');
console.log('====================================================================\n');

function makeHistoryRecord(index, overrides = {}) {
  const token = (index % 900) + 1;
  const padded = String(token).padStart(3, '0');
  const minuteOffset = index % 600;
  const baseMs = Date.parse('2026-12-12T10:00:00+05:30') + minuteOffset * 60_000;
  const startIso = new Date(baseMs).toISOString();
  const endIso = new Date(baseMs + 3_600_000).toISOString();
  return {
    id: `ses_hist_${String(index).padStart(5, '0')}`,
    sessionId: `ses_hist_${String(index).padStart(5, '0')}`,
    bookingId: null,
    groupId: null,
    stationId: index % 2 === 0 ? '50-ps5-a' : 'pc-03',
    stationName: index % 2 === 0 ? '50 A PS5' : 'PC 03',
    stationLabel: index % 2 === 0 ? 'A' : '03',
    setupTypeId: index % 2 === 0 ? 'tv50_ps5' : 'pc_reg',
    setupTitle: index % 2 === 0 ? '50" TV • PS5' : 'PC Arena • Regular',
    platform: index % 2 === 0 ? 'PS5' : 'PC',
    category: index % 2 === 0 ? '50_ps5' : 'pc',
    tier: 'REG',
    customerName: `Guest ${index}`,
    customerPhone: `90000${String(index).padStart(5, '0')}`,
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: startIso,
    startTime: startIso,
    endTime: endIso,
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: index % 5 === 0 ? 'OPEN_TIMER' : 'FIXED',
    finalEndTime: endIso,
    startMethod: 'MANUAL',
    totalPlayedSeconds: 3600,
    totalPauseSeconds: 0,
    tokenNumber: token,
    tokenDisplay: `TOKEN #${padded}`,
    businessDate: '2026-12-12',
    status: 'COMPLETED',
    completedAt: endIso,
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    transfers: [],
    ...overrides,
  };
}

// Helper: bundle client/src/services/api.ts with controllable in-memory IDB + Supabase stub
async function buildTestApiHarness() {
  const tmpFile = path.join(os.tmpdir(), `rd-history-api-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  const virtualEntry = `
    export * from ${JSON.stringify(path.join(rootDir, 'client/src/services/api.ts'))};
    export { upsertHistoryRecords, readRecords, cacheRecords, clearOfflineCache } from ${JSON.stringify(path.join(rootDir, 'client/src/services/offlineStore.ts'))};
  `;

  const plugin = {
    name: 'rd-history-harness-stubs',
    setup(build) {
      build.onResolve({ filter: /^(react|react-dom|lucide-react|@rd-dashboard\/shared)$/ }, (args) => {
        if (args.path === '@rd-dashboard/shared') {
          return { path: pathToFileURL(path.join(rootDir, 'shared/dist/index.js')).href, external: true };
        }
        return { path: pathToFileURL(clientRequire.resolve(args.path)).href, external: true };
      });
      build.onResolve({ filter: /^(firebase|@supabase|idb)/ }, (args) => ({
        path: args.path,
        namespace: 'stub-vendor',
      }));
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-client',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-vendor' }, () => ({
        contents: `
          const stores = globalThis.__rdTestIdb || (globalThis.__rdTestIdb = {
            setups: new Map(), bookings: new Map(), sessions: new Map(), conflicts: new Map(),
            history: new Map(), display: new Map(), metadata: new Map(), mutation_queue: new Map(),
          });
          export const openDB = async () => ({
            transaction(name) {
              const map = stores[name] || (stores[name] = new Map());
              return {
                store: {
                  clear: async () => map.clear(),
                  put: async (val, key) => map.set(String(key ?? val.id), structuredClone(val)),
                },
                done: Promise.resolve(),
              };
            },
            getAll: async (name) => Array.from((stores[name] || new Map()).values()).map((v) => structuredClone(v)),
            get: async (name, key) => {
              const v = (stores[name] || new Map()).get(String(key));
              return v ? structuredClone(v) : undefined;
            },
            put: async (name, val, key) => {
              const map = stores[name] || (stores[name] = new Map());
              map.set(String(key ?? val.id), structuredClone(val));
            },
            delete: async (name, key) => (stores[name] || new Map()).delete(String(key)),
            getAllFromIndex: async (name) => Array.from((stores[name] || new Map()).values()),
          });
          export const createClient = () => ({});
          export const onAuthStateChanged = () => () => {};
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-client' }, () => ({
        contents: `
          export const supabase = globalThis.__rdTestSupabase || (globalThis.__rdTestSupabase = {
            rpc: async () => ({ data: null, error: null }),
            from: () => ({}),
            realtime: { setAuth: async () => {} },
          });
          export const firebaseAuth = { onIdTokenChanged: () => () => {} };
          export const getFirebaseIdToken = async () => 'fake-firebase-token';
          export function isSupabaseConfigured() { return true; }
          export function normalizeSupabaseUrl(u) { return u; }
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
      sourcefile: 'history-test-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: tmpFile,
    plugins: [plugin],
    define: {
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://staging-example.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      }),
    },
  });

  const mod = await import(pathToFileURL(tmpFile).href);
  return { mod, tmpFile };
}

function makeMockPostgrestTableQuery(rowsSupplier, callsLog) {
  return (table) => {
    const state = { table, filters: {}, inFilter: null, orFilter: null, orderBy: [], range: [0, 999] };
    const builder = {
      select() { return builder; },
      eq(col, val) { state.filters[col] = val; return builder; },
      in(col, vals) { state.inFilter = { col, vals: [...vals] }; return builder; },
      or(expr) { state.orFilter = expr; return builder; },
      gte(col, val) { state.filters[`gte:${col}`] = val; return builder; },
      lt(col, val) { state.filters[`lt:${col}`] = val; return builder; },
      order(col, opts) { state.orderBy.push({ col, opts }); return builder; },
      range(from, to) { state.range = [from, to]; return builder; },
      maybeSingle() {
        callsLog.push({ ...state });
        const result = rowsSupplier(state);
        return Promise.resolve({ data: result.error ? null : (result.data?.[0] ?? null), error: result.error || null });
      },
      then(resolve, reject) {
        callsLog.push({ ...state });
        return Promise.resolve(rowsSupplier(state)).then(resolve, reject);
      },
    };
    return builder;
  };
}

// Initialize browser-like navigator online by default in Node
if (typeof globalThis.navigator === 'undefined') {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    configurable: true,
  });
}

// ---------------------------------------------------------------------------
// Test 1, 4, 5, 6: > 1,000 and > 2,000 records, grouped pagination & KPI accuracy
// ---------------------------------------------------------------------------
await runTest('1,4,5,6. Scales above 1,000 and 2,000 records, paginates complete groups without splitting multi-setup groups, and computes exact summary KPIs across all pages', async () => {
  const dataset = [];
  // 2,400 individual sessions -> includes multi-setup groups (3 setups per group for first 600, single for rest = 2,000 groups!)
  for (let i = 0; i < 600; i += 1) {
    const groupIdx = Math.floor(i / 3);
    dataset.push(
      makeHistoryRecord(i, {
        groupId: `grp_${String(groupIdx).padStart(4, '0')}`,
        status: groupIdx % 10 === 0 ? 'CANCELLED' : 'COMPLETED',
      }),
    );
  }
  for (let i = 600; i < 2400; i += 1) {
    dataset.push(
      makeHistoryRecord(i, {
        status: i % 12 === 0 ? 'CANCELLED' : 'COMPLETED',
      }),
    );
  }
  // Expected: 200 multi-setup groups (600 records) + 1800 singles = 2,000 groups, 2,400 records!
  const nowMs = Date.parse('2026-12-12T20:00:00+05:30');
  const filtered = filterHistoryRecords(dataset, { dateRange: 'today' }, nowMs);
  assert.equal(filtered.length, 2400, 'All 2,400 today records survive IST filter beyond 1,000 & 2,000');

  const page1 = paginateHistoryGroups(filtered, { dateRange: 'today', page: 1, limit: 10 });
  const page125 = paginateHistoryGroups(filtered, { dateRange: 'today', page: 125, limit: 10 });
  const lastPage = paginateHistoryGroups(filtered, { dateRange: 'today', page: 200, limit: 10 });

  assert.equal(page1.total, 2000);
  assert.equal(page1.totalPages, 200);
  assert.equal(page1.groups.length, 10);
  assert.equal(page125.groups.length, 10);
  assert.equal(lastPage.groups.length, 10);
  assert.equal(page1.summary.totalSessions, 2400, 'Summary reflects full filtered dataset, not current page');
  assert.equal(page1.summary.completedCount + page1.summary.cancelledCount, 2400);
  assert.deepEqual(page125.summary, page1.summary, 'Summary stays invariant across pages');

  // Ensure every multi-setup group kept all 3 setups together across ALL 200 pages
  const seenGroupIds = new Set();
  for (let p = 1; p <= page1.totalPages; p += 1) {
    const res = paginateHistoryGroups(filtered, { dateRange: 'today', page: p, limit: 10 });
    for (const grp of res.groups) {
      assert.equal(seenGroupIds.has(grp.id), false, `Group ${grp.id} must never be split across page ${p}`);
      seenGroupIds.add(grp.id);
      if (grp.groupId) {
        assert.equal(grp.records.length, 3, `Multi-setup group ${grp.groupId} retains all 3 records`);
        assert.equal(grp.totalSetups, 3);
      }
    }
  }
  assert.equal(seenGroupIds.size, 2000);
});

// ---------------------------------------------------------------------------
// Test 2 & 3: Today, previous business dates & Asia/Kolkata midnight boundary
// ---------------------------------------------------------------------------
await runTest('2,3. Filters today/yesterday/last7days/thismonth/custom strictly using Asia/Kolkata midnight (18:30Z) boundaries', async () => {
  const nowIst = Date.parse('2026-12-12T14:00:00+05:30');
  // 2026-12-11 23:59:59 IST == 2026-12-11T18:29:59Z
  // 2026-12-12 00:00:01 IST == 2026-12-11T18:30:01Z
  const boundaryPrev = makeHistoryRecord(1, {
    id: 'ses_prev_ist',
    completedAt: '2026-12-11T18:29:59.000Z',
    finalEndTime: '2026-12-11T18:29:59.000Z',
    actualStartTime: '2026-12-11T17:29:59.000Z',
    businessDate: '2026-12-11',
  });
  const boundaryCurr = makeHistoryRecord(2, {
    id: 'ses_curr_ist',
    completedAt: '2026-12-11T18:30:01.000Z',
    finalEndTime: '2026-12-11T18:30:01.000Z',
    actualStartTime: '2026-12-11T18:30:00.000Z',
    businessDate: '2026-12-12',
  });
  const older7d = makeHistoryRecord(3, {
    id: 'ses_7d_in',
    completedAt: '2026-12-06T12:00:00+05:30',
    finalEndTime: '2026-12-06T12:00:00+05:30',
    businessDate: '2026-12-06',
  });
  const earlierMonth = makeHistoryRecord(4, {
    id: 'ses_month_only',
    completedAt: '2026-12-01T15:00:00+05:30',
    finalEndTime: '2026-12-01T15:00:00+05:30',
    businessDate: '2026-12-01',
  });

  const all = [boundaryPrev, boundaryCurr, older7d, earlierMonth];
  assert.deepEqual(filterHistoryRecords(all, { dateRange: 'today' }, nowIst).map((r) => r.id), ['ses_curr_ist']);
  assert.deepEqual(filterHistoryRecords(all, { dateRange: 'yesterday' }, nowIst).map((r) => r.id), ['ses_prev_ist']);
  assert.deepEqual(filterHistoryRecords(all, { dateRange: 'last7days' }, nowIst).map((r) => r.id), ['ses_curr_ist', 'ses_prev_ist', 'ses_7d_in']);
  assert.equal(filterHistoryRecords(all, { dateRange: 'thismonth' }, nowIst).length, 4);
  assert.deepEqual(
    filterHistoryRecords(all, { dateRange: 'custom', startDate: '2026-12-01', endDate: '2026-12-06' }, nowIst).map((r) => r.id),
    ['ses_7d_in', 'ses_month_only'],
  );

  const winToday = resolveHistoryDateWindowIst({ dateRange: 'today' }, nowIst);
  assert.equal(winToday.startDate, '2026-12-12');
  assert.equal(winToday.startIso, istDateStartIso('2026-12-12'));
  assert.equal(winToday.startIso, '2026-12-11T18:30:00.000Z');
  assert.equal(winToday.endExclusiveIso, '2026-12-12T18:30:00.000Z');
  assert.equal(getBusinessDateForHistoryRecord(boundaryPrev), '2026-12-11');
  assert.equal(getBusinessDateForHistoryRecord(boundaryCurr), '2026-12-12');
});

// ---------------------------------------------------------------------------
// Test 7, 8, 10, 11: api.ts fallback >2000 rows, <=100 child chunking, error propagation,
//                    session_transfers hydration, IDB partial cache protection & coalescing
// ---------------------------------------------------------------------------
const harness = await buildTestApiHarness();
try {
  await runTest('7,8. Fallback History loader paginates >2,000 sessions, chunks child queries <=100 IDs, hydrates session_transfers, and fails loudly on child query errors', async () => {
    const { fetchHistoryBundle, fetchHistoryList, fetchHistorySummary } = harness.mod;
    globalThis.__rdTestIdb.history.clear();

    // Verify chunkIds helper invariant first
    const ids550 = Array.from({ length: 550 }, (_, i) => `ses_${i}`);
    const batches = chunkIds(ids550);
    assert.equal(batches.length, 6);
    for (const batch of batches) {
      assert.ok(batch.length <= MAX_HISTORY_CHILD_BATCH_SIZE, 'No chunk exceeds 100 IDs');
    }

    // Build 2,100 raw session rows on 2026-12-12 (exceeds 1,000 & 2,000 PostgREST caps!)
    const dbSessions = Array.from({ length: 2100 }, (_, idx) => {
      const id = `ses_${String(idx).padStart(4, '0')}`;
      const ts = new Date(Date.parse('2026-12-12T10:00:00+05:30') + idx * 1000).toISOString();
      return {
        id,
        station_id: '50-ps5-a',
        setup_type_id: 'tv50_ps5',
        setup_title: '50" TV • PS5',
        platform: 'PS5',
        tier: 'REG',
        player_count: 2,
        initial_player_count: 2,
        actual_start_time: ts,
        start_time: ts,
        end_time: ts,
        planned_duration_minutes: 60,
        mode: 'FIXED',
        final_end_time: ts,
        completed_at: ts,
        is_paused: false,
        total_pause_seconds: 0,
        status: 'completed',
        customer_name: `Cust ${idx}`,
        customer_phone: '9999900000',
        start_method: 'MANUAL',
        token_number: idx + 1,
        token_display: `TOKEN #${String(idx + 1).padStart(3, '0')}`,
        business_date: '2026-12-12',
        created_at: ts,
        updated_at: ts,
      };
    });

    const dbTransfers = [
      {
        id: 'st_transfer_2099',
        session_id: 'ses_2099',
        from_station_id: 'pc-04',
        from_station_name: 'PC 04',
        to_station_id: 'pc-03',
        to_station_name: 'PC 03',
        reason: 'Hardware Swap',
        mark_source_out_of_service: false,
        transferred_at: dbSessions[2099].completed_at,
        created_at: dbSessions[2099].completed_at,
      },
    ];

    const queryLog = [];
    let simulateChildError = false;
    let historyRpcCallCount = 0;

    globalThis.__rdTestSupabase.rpc = async (fnName) => {
      if (fnName === 'rd_get_history_data') {
        historyRpcCallCount += 1;
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.rd_get_history_data' } };
      }
      if (fnName === 'rd_staff_dashboard_snapshot') {
        return {
          data: {
            serverTime: new Date().toISOString(),
            sessions: [],
            bookings: [],
            stations: [
              { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'TV', category: '50_ps5', tier: 'REG', status: 'available', setupTitle: '50" TV • PS5', platform: 'PS5', allowedPlayerCounts: [1, 2] },
            ],
            displayProfile: { id: 'default', name: 'Main Reception Display', selectedStationIds: [], showUpcoming: false, layoutMode: 'board' },
          },
          error: null,
        };
      }
      if (fnName === 'rd_list_session_bills' || fnName === 'rd_list_unbilled_food_session_ids' || fnName === 'rd_list_pending_food_bills') {
        return { data: [], error: null };
      }
      return { data: null, error: null };
    };

    globalThis.__rdTestSupabase.from = makeMockPostgrestTableQuery((state) => {
      const [from, to] = state.range;
      if (state.table === 'sessions') {
        const sorted = [...dbSessions].sort((a, b) => b.completed_at.localeCompare(a.completed_at) || b.id.localeCompare(a.id));
        return { data: sorted.slice(from, to + 1), error: null };
      }
      if (state.table === 'bookings') return { data: [], error: null };
      if (state.table === 'stations') {
        return {
          data: [{ id: '50-ps5-a', setup_type_id: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'TV', category: '50_ps5', tier: 'REG', status: 'available' }],
          error: null,
        };
      }
      if (state.table === 'setup_types') {
        return { data: [{ id: 'tv50_ps5', title: '50" TV • PS5', display_size: '50"', platform: 'PS5', allowed_player_counts: [1, 2] }], error: null };
      }
      if (simulateChildError && state.table === 'session_extensions') {
        return { data: null, error: { message: 'Injected child failure' } };
      }
      if (state.table === 'session_transfers') {
        const set = new Set(state.inFilter?.vals || []);
        return { data: dbTransfers.filter((t) => set.has(t.session_id)).slice(from, to + 1), error: null };
      }
      return { data: [], error: null };
    }, queryLog);

    const customParams = { dateRange: 'custom', startDate: '2026-12-12', endDate: '2026-12-12', page: 1, limit: 10 };
    const [bundleRes, listRes, summaryRes] = await Promise.all([
      fetchHistoryBundle(customParams),
      fetchHistoryList(customParams),
      fetchHistorySummary(customParams),
    ]);

    assert.equal(bundleRes.total, 2100, 'All 2,100 sessions loaded across PostgREST range pagination');
    assert.equal(bundleRes.totalPages, 210);
    assert.equal(bundleRes.groups.length, 10);
    assert.equal(summaryRes.totalSessions, 2100);
    assert.equal(listRes.total, 2100);
    assert.equal(bundleRes.groups[0].records[0].transfers.length, 1, 'Newest record carries hydrated session_transfers');
    assert.equal(bundleRes.groups[0].records[0].transfers[0].fromStationName, 'PC 04');
    assert.equal(bundleRes.groups[0].records[0].transfers[0].toStationName, 'PC 03');

    // Confirm 3 concurrent identical History API calls coalesced into 1 RPC attempt
    assert.equal(historyRpcCallCount, 1, '3 concurrent History calls coalesced into a single backend fetch');

    // Verify ALL `.in('session_id', ...)` queries used <= 100 IDs per batch (2,100 -> 21 chunks * 4 tables)
    const childCalls = queryLog.filter((q) => ['session_extensions', 'session_player_changes', 'session_pause_intervals', 'session_transfers'].includes(q.table));
    assert.equal(childCalls.length, 21 * 4, '2,100 session IDs must split into 21 chunks of <=100 per child table');
    for (const c of childCalls) {
      assert.ok(c.inFilter && c.inFilter.vals.length <= 100, `Child query ${c.table} exceeded 100 IDs: ${c.inFilter?.vals.length}`);
    }

    // Verify child query error fails loudly instead of silently returning partial History
    simulateChildError = true;
    await assert.rejects(
      () => fetchHistoryBundle({ ...customParams, page: 2 }),
      /Injected child failure/,
    );
  });

  await runTest('10. IndexedDB upsertHistoryRecords preserves prior business-date cache across scoped fetches and serves accurate offline filtering', async () => {
    const { fetchHistoryBundle, upsertHistoryRecords, readRecords } = harness.mod;
    globalThis.__rdTestIdb.history.clear();

    // Seed yesterday's record in IndexedDB
    const yesterdayRec = makeHistoryRecord(99, {
      id: 'ses_yesterday_keep',
      completedAt: '2026-12-11T16:00:00+05:30',
      finalEndTime: '2026-12-11T16:00:00+05:30',
      businessDate: '2026-12-11',
      customerName: 'Yesterday Gamer',
    });
    await upsertHistoryRecords([yesterdayRec]);

    // Mock online RPC returning only 1 record for 2026-12-12
    const todayRec = makeHistoryRecord(100, {
      id: 'ses_today_new',
      completedAt: '2026-12-12T19:00:00+05:30',
      finalEndTime: '2026-12-12T19:00:00+05:30',
      businessDate: '2026-12-12',
      customerName: 'Today Gamer',
    });
    globalThis.__rdTestSupabase.rpc = async (fnName) => {
      if (fnName === 'rd_get_history_data') {
        return {
          data: {
            groups: [{
              id: todayRec.id,
              groupName: todayRec.customerName,
              date: '2026-12-12',
              totalSetups: 1,
              totalPlayers: 2,
              status: 'COMPLETED',
              completedAt: todayRec.completedAt,
              records: [todayRec],
            }],
            records: [todayRec],
            total: 1,
            page: 1,
            limit: 10,
            totalPages: 1,
            summary: { totalSessions: 1, completedCount: 1, cancelledCount: 0 },
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    const onlineRes = await fetchHistoryBundle({ dateRange: 'custom', startDate: '2026-12-12', endDate: '2026-12-12' });
    assert.equal(onlineRes.total, 1);

    const allCached = await readRecords('history');
    const cachedIds = allCached.map((r) => r.id).sort();
    assert.deepEqual(cachedIds, ['ses_today_new', 'ses_yesterday_keep'], 'Fetching today MUST NOT clear yesterday from IndexedDB history store');

    // Now simulate offline and verify yesterday record is still queryable offline
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try {
      const offlineYesterday = await fetchHistoryBundle({ dateRange: 'custom', startDate: '2026-12-11', endDate: '2026-12-11' });
      assert.equal(offlineYesterday.total, 1);
      assert.equal(offlineYesterday.groups[0].records[0].id, 'ses_yesterday_keep');
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
    }
  });
} finally {
  fs.rmSync(harness.tmpFile, { force: true });
}

// ---------------------------------------------------------------------------
// Test 9: Search across customer name, phone, token number/display & group
// ---------------------------------------------------------------------------
await runTest('9. History search matches customer name, phone digits, token numbers (#052, 052, 52, TOKEN #052), and group ID/name', () => {
  const sample = makeHistoryRecord(1, {
    customerName: 'Aarav Mehta',
    customerPhone: '9825012345',
    tokenNumber: 52,
    tokenDisplay: 'TOKEN #052',
    groupId: 'grp_tournament_7',
  });
  assert.equal(matchesHistorySearch(sample, 'aarav'), true);
  assert.equal(matchesHistorySearch(sample, '98250'), true);
  assert.equal(matchesHistorySearch(sample, '052'), true);
  assert.equal(matchesHistorySearch(sample, '#052'), true);
  assert.equal(matchesHistorySearch(sample, 'TOKEN #052'), true);
  assert.equal(matchesHistorySearch(sample, '52'), true);
  assert.equal(matchesHistorySearch(sample, 'tournament_7'), true);
  assert.equal(matchesHistorySearch(sample, 'Squad Alpha', 'Squad Alpha'), true);
  assert.equal(matchesHistorySearch(sample, 'nonexistent'), false);

  // Verify SQL RPC applies the same multi-field search predicate
  const migSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261212203000_rd_history_integrity_and_auto_end_events.sql'),
    'utf8',
  );
  assert.match(migSql, /coalesce\(r\.customer_phone, ''\) ilike v_search_pattern/i);
  assert.match(migSql, /coalesce\(r\.token_display, ''\) ilike v_search_pattern/i);
  assert.match(migSql, /lpad\(r\.token_number::text, 3, '0'\)/i);
  assert.match(migSql, /coalesce\(r\.group_name_candidate, ''\) ilike v_search_pattern/i);
});

// ---------------------------------------------------------------------------
// Test 11: Realtime update debounce & stale response cancellation in useHistory.ts + HistoryTable transfers
// ---------------------------------------------------------------------------
await runTest('11. useHistory.ts coalesces realtime bursts, cancels stale responses via requestGenRef, and avoids double loads', () => {
  const hookSrc = fs.readFileSync(path.join(rootDir, 'client/src/hooks/useHistory.ts'), 'utf8');
  assert.match(hookSrc, /fetchHistoryBundle\(params\)/);
  assert.doesNotMatch(hookSrc, /Promise\.all\(\[\s*fetchHistoryList/);
  assert.match(hookSrc, /requestGenRef/);
  assert.match(hookSrc, /realtimeTimerRef/);
  assert.match(hookSrc, /window\.setTimeout\(/);

  const histTableSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/history/HistoryTable.tsx'), 'utf8');
  assert.match(histTableSrc, /child\.transfers\s*&&\s*child\.transfers\.length\s*>\s*0/);
});

// ---------------------------------------------------------------------------
// Test 12 & 13: Auto-end SESSION_ENDED idempotency & concurrent end_session deduplication SQL
// ---------------------------------------------------------------------------
await runTest('12,13. Migration enforces deterministic idempotent SESSION_ENDED event in rd_auto_end_midnight_sessions and deduplicates concurrent end_session receipts', () => {
  const migSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261212203000_rd_history_integrity_and_auto_end_events.sql'),
    'utf8',
  );
  assert.match(migSql, /^\s*begin\s*;/im);
  assert.match(migSql, /^\s*commit\s*;/im);
  assert.match(migSql, /create unique index if not exists idx_operational_events_unique_session_ended/i);
  assert.match(migSql, /v_auto_mut_id := 'mut_autoend_' \|\| v_session\.id;/);
  assert.match(migSql, /v_auto_evt_id := 'evt_autoend_' \|\| v_session\.id;/);
  assert.match(migSql, /'SESSION_ENDED'[\s\S]*?on conflict do nothing;/i);
  assert.match(migSql, /if v_session\.status in \('completed', 'cancelled'\) then[\s\S]*?return jsonb_build_object\([\s\S]*?'alreadyCompleted',\s*true/i);
  assert.match(migSql, /v_session\.version <> \(p_payload->>'expectedVersion'\)::integer/);
  assert.match(migSql, /grant execute on function public\.rd_get_history_data\(jsonb\) to authenticated, service_role;/i);
  assert.match(migSql, /revoke all on function public\.rd_apply_mutation_core\(text, jsonb, text, timestamptz\) from public, anon, authenticated;/i);
  assert.match(migSql, /grant execute on function public\.rd_apply_mutation_core\(text, jsonb, text, timestamptz\) to service_role;/i);
  assert.doesNotMatch(migSql, /grant[\s\S]*to anon\b/i);
  // Ensure existing operational records are never deleted or renumbered
  assert.doesNotMatch(migSql, /\bdelete\s+from\s+public\.(sessions|bookings|operational_events|mutation_receipts|daily_token_sequences)\b/i);
});

// ---------------------------------------------------------------------------
// Test 14: Production project rejection by mutation test scripts
// ---------------------------------------------------------------------------
await runTest('14. Mutation test scripts reject production Supabase project ref by default and block live today business dates', () => {
  assert.throws(
    () => resolveStagingMutationTarget({
      SUPABASE_URL: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
      SUPABASE_SECRET_KEY: 'sb_secret_fake',
    }),
    /strictly blocked|Refusing to execute/i,
  );
  assert.throws(
    () => resolveStagingMutationTarget({}),
    /Refusing to execute/i,
  );
  const isolated = resolveStagingMutationTarget({
    STAGING_SUPABASE_URL: 'https://stagingref12345.supabase.co',
    STAGING_SUPABASE_SECRET_KEY: 'sb_secret_staging',
  });
  assert.equal(isolated.targetRef, 'stagingref12345');

  const todayIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  assert.throws(() => assertSyntheticTestBusinessDate(todayIst), /Refused|live Asia\/Kolkata business date/i);
  assert.doesNotThrow(() => assertSyntheticTestBusinessDate('2099-01-01'));

  // Spawn test-token-system.mjs directly against current environment -> MUST fail closed rejecting production
  const proc = spawnSync(process.execPath, [path.join(rootDir, 'scripts/test-token-system.mjs')], {
    cwd: rootDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      STAGING_SUPABASE_URL: '',
      STAGING_SUPABASE_SECRET_KEY: '',
    },
  });
  assert.notEqual(proc.status, 0, 'test-token-system.mjs must exit non-zero when pointed at production');
  assert.match(proc.stderr + proc.stdout, new RegExp(PRODUCTION_SUPABASE_PROJECT_REF));
});

// ---------------------------------------------------------------------------
// Test 15: Protected timing, printer & billing integrity untouched
// ---------------------------------------------------------------------------
await runTest('15. Protected sessionTiming.ts and printerService.ts files have zero modifications vs git HEAD', () => {
  const hasGitHead = fs.existsSync(path.join(rootDir, '.git'))
    && spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: rootDir, encoding: 'utf8' }).status === 0;
  for (const relPath of ['client/src/utils/sessionTiming.ts', 'client/src/services/printerService.ts']) {
    const absPath = path.join(rootDir, relPath);
    assert.equal(fs.existsSync(absPath), true, `${relPath} must exist`);
    if (hasGitHead) {
      const diff = execSync(`git diff HEAD -- "${relPath}"`, { cwd: rootDir, encoding: 'utf8' }).trim();
      assert.equal(diff, '', `${relPath} must remain completely unmodified`);
    }
  }
});

// Tie-breaker determinism verification
await runTest('Deterministic tie-breaker sorts equal timestamps by ID descending', () => {
  const a = makeHistoryRecord(1, { id: 'ses_aaa', completedAt: '2026-12-12T10:00:00.000Z' });
  const b = makeHistoryRecord(2, { id: 'ses_zzz', completedAt: '2026-12-12T10:00:00.000Z' });
  const sorted = sortHistoryRecordsDeterministic([a, b]);
  assert.deepEqual(sorted.map((r) => r.id), ['ses_zzz', 'ses_aaa']);
});

console.log('\n--------------------------------------------------------------------');
console.log(`History Integrity Regression Suite: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
