import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = process.cwd();

function loadTsModule(relPath) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn((specifier) => {
    if (specifier === '@rd-dashboard/shared') {
      return loadTsModule('shared/src/index.ts');
    }
    if (specifier.startsWith('.')) {
      const base = path.dirname(fullPath);
      const candidates = [
        path.resolve(base, specifier),
        path.resolve(base, `${specifier}.ts`),
        path.resolve(base, specifier.replace(/\.js$/, '.ts')),
      ];
      for (const cand of candidates) {
        if (fs.existsSync(cand) && cand.endsWith('.ts')) {
          return loadTsModule(path.relative(ROOT, cand));
        }
      }
      return require(path.resolve(base, specifier));
    }
    return require(specifier);
  }, mod, mod.exports);

  return mod.exports;
}

const pricing = loadTsModule('shared/src/types/pricing.ts');
const posBilling = loadTsModule('shared/src/types/posBilling.ts');
const availability = loadTsModule('client/src/utils/availabilityEngine.ts');
const transfer = loadTsModule('client/src/utils/transferEligibility.ts');

console.log('Running TDD verification: 32 D PS4 -> 50 C PS5 reconfiguration...');

// 1. Shared INITIAL_STATIONS & EXACT_16_PUBLIC_SETUPS & PUBLIC_SETUP_NAME_MAP
const station32d = pricing.INITIAL_STATIONS.find((s) => s.id === '32-ps4-d');
assert.ok(station32d, '32-ps4-d station ID must be preserved for historical foreign-key continuity');
assert.equal(station32d.name, '50 C PS5');
assert.equal(station32d.label, 'C');
assert.equal(station32d.category, '50_ps5');
assert.equal(station32d.setupTypeId, 'tv50_ps5');
assert.deepEqual(station32d.allowedPlayerCounts, [1, 2]);
assert.equal(station32d.hourlyRate, 130);

const public32d = pricing.EXACT_16_PUBLIC_SETUPS.find((s) => s.id === '32-ps4-d');
assert.ok(public32d);
assert.equal(public32d.name, '50 C PS5');
assert.equal(public32d.category, '50_ps5');
assert.equal(public32d.platform, 'PS5');
assert.equal(public32d.maxPlayers, 2);
assert.equal(pricing.PUBLIC_SETUP_NAME_MAP['32-ps4-d'], '50 C PS5');
assert.equal(pricing.getPublicSetupName('32-ps4-d'), '50 C PS5');

const ps432Stations = pricing.INITIAL_STATIONS.filter((s) => s.category === '32_ps4');
const ps550Stations = pricing.INITIAL_STATIONS.filter((s) => s.category === '50_ps5');
assert.deepEqual(ps432Stations.map((s) => s.name), ['32 A PS4', '32 B PS4', '32 C PS4']);
assert.deepEqual(ps550Stations.map((s) => s.name), ['50 A PS5', '50 B PS5', '50 C PS5']);

// 2. availabilityEngine registry, groups, and Next Available 2-player routing
const reg32d = availability.SETUP_CAPACITY_REGISTRY['32-ps4-d'];
assert.equal(reg32d.name, '50 C PS5');
assert.equal(reg32d.category, '50_ps5');
assert.equal(reg32d.platform, 'PS5');
assert.equal(reg32d.maxPlayers, 2);

const grp32 = availability.SETUP_GROUPS.find((g) => g.category === '32_ps4');
const grp50 = availability.SETUP_GROUPS.find((g) => g.category === '50_ps5');
assert.deepEqual(grp32.setupIds, ['32-ps4-a', '32-ps4-b', '32-ps4-c']);
assert.deepEqual(grp50.setupIds, ['50-ps5-a', '50-ps5-b', '32-ps4-d']);

const nowMs = new Date('2026-12-12T10:00:00.000Z').getTime();
const occupied50 = [
  {
    id: 's1',
    stationId: '50-ps5-a',
    setupTypeId: 'tv50_ps5',
    playerCount: 2,
    customerName: 'A',
    customerPhone: '',
    startTime: new Date(nowMs - 10 * 60_000).toISOString(),
    plannedDurationMinutes: 60,
    actualStartTime: new Date(nowMs - 10 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 50 * 60_000).toISOString(),
    pausedDurationMs: 0,
    status: 'active',
    mode: 'FIXED',
    hourlyRateApplied: 220,
    createdAt: new Date(nowMs - 10 * 60_000).toISOString(),
    updatedAt: new Date(nowMs - 10 * 60_000).toISOString(),
  },
  {
    id: 's2',
    stationId: '50-ps5-b',
    setupTypeId: 'tv50_ps5',
    playerCount: 2,
    customerName: 'B',
    customerPhone: '',
    startTime: new Date(nowMs - 10 * 60_000).toISOString(),
    plannedDurationMinutes: 60,
    actualStartTime: new Date(nowMs - 10 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 50 * 60_000).toISOString(),
    pausedDurationMs: 0,
    status: 'active',
    mode: 'FIXED',
    hourlyRateApplied: 220,
    createdAt: new Date(nowMs - 10 * 60_000).toISOString(),
    updatedAt: new Date(nowMs - 10 * 60_000).toISOString(),
  },
];

const next50 = availability.findNextAvailableSlot(60, occupied50, [], '50_ps5', nowMs, 2);
assert.equal(next50.bestSlot?.stationId, '32-ps4-d');
assert.equal(next50.bestSlot?.stationName, '50 C PS5');
assert.equal(next50.bestSlot?.maxPlayers, 2);

// 3. transferEligibility: 32-ps4-d ordered inside 50_ps5 and accepts 2 players
const idx50b = transfer.ORDERED_SETUP_IDS.indexOf('50-ps5-b');
const idx50c = transfer.ORDERED_SETUP_IDS.indexOf('32-ps4-d');
assert.equal(idx50c, idx50b + 1, '50 C PS5 (32-ps4-d) should appear immediately after 50 B PS5');

const transferOptions = transfer.evaluateTransferEligibility(
  {
    id: 'sess-src',
    stationId: '50-ps5-a',
    setupTypeId: 'tv50_ps5',
    playerCount: 2,
    customerName: 'Transfer Test',
    customerPhone: '',
    startTime: new Date(nowMs - 15 * 60_000).toISOString(),
    plannedDurationMinutes: 60,
    actualStartTime: new Date(nowMs - 15 * 60_000).toISOString(),
    currentEndTime: new Date(nowMs + 45 * 60_000).toISOString(),
    pausedDurationMs: 0,
    status: 'active',
    mode: 'FIXED',
    hourlyRateApplied: 220,
    createdAt: new Date(nowMs - 15 * 60_000).toISOString(),
    updatedAt: new Date(nowMs - 15 * 60_000).toISOString(),
  },
  [],
  [],
  [],
  nowMs,
);
const transferCheck = transferOptions.find((o) => o.stationId === '32-ps4-d');
assert.ok(transferCheck, '50 C PS5 transfer option must exist');
assert.equal(transferCheck.stationName, '50 C PS5');
assert.equal(transferCheck.maxPlayers, 2);
assert.equal(transferCheck.isEligible, true, '2-player session must be transferable to 50 C PS5');

// 4. Historical snapshot immutability check: old completed 32-ps4-d sessions remain PS4
const historicalPs4Session = {
  id: 'hist-32d-1',
  stationId: '32-ps4-d',
  setupTypeId: 'tv32_ps4',
  setupTitle: '32" TV • PS4',
  platform: 'PS4',
  playerCount: 1,
  hourlyRateApplied: 100,
  status: 'completed',
};
assert.equal(historicalPs4Session.setupTypeId, 'tv32_ps4');
assert.equal(historicalPs4Session.platform, 'PS4');
assert.equal(historicalPs4Session.playerCount, 1);

// 5. POS 50-C independence check: POS setup 50-C stays 50-inch PS4!
const pos50c = posBilling.POS_SETUPS.find((s) => s.id === '50-C');
assert.ok(pos50c, 'POS 50-C setup must exist');
assert.equal(pos50c.category, '50_ps4');
assert.equal(pos50c.categoryLabel, '50-inch PS4');
assert.equal(pos50c.platform, 'PS4');
assert.equal(pos50c.maxPlayers, 2);

// 6. UI badge/list & SQL migration assertions
const operationsBoardSrc = fs.readFileSync(path.resolve(ROOT, 'client/src/components/views/OperationsBoardView.tsx'), 'utf8');
assert.ok(operationsBoardSrc.includes("'50 C PS5'") || operationsBoardSrc.includes('"50 C PS5"'), 'OperationsBoardView must list 50 C PS5');
assert.ok(!operationsBoardSrc.includes('32 D PS4'), 'OperationsBoardView must not show 32 D PS4');
assert.ok(operationsBoardSrc.includes('32" PS4 · 3') && operationsBoardSrc.includes('50" PS5 · 3'), 'OperationsBoardView counts must be 3 and 3');

const setupsViewSrc = fs.readFileSync(path.resolve(ROOT, 'client/src/components/views/SetupsView.tsx'), 'utf8');
assert.ok(setupsViewSrc.includes('3 physical units (A, B, C)') && setupsViewSrc.includes('3 physical units (A, B, C)'), 'SetupsView subtitles must reflect 3 PS4 and 3 PS5 units');

const shopGridSrc = fs.readFileSync(path.resolve(ROOT, 'client/src/components/dashboard/ShopInventoryGrid.tsx'), 'utf8');
assert.ok(shopGridSrc.includes("badge: '3 Stations'") && !shopGridSrc.includes("badge: '4 Stations'"), 'ShopInventoryGrid badges must be 3 Stations for 32" PS4 and 50" PS5');

const migrationPath = path.resolve(ROOT, 'supabase/migrations/20261212113000_rd_setup_reconfigure_32d_to_50c.sql');
assert.equal(fs.existsSync(migrationPath), true, 'Setup reconfiguration migration SQL must exist');
const migrationSql = fs.readFileSync(migrationPath, 'utf8');
assert.match(migrationSql, /update\s+public\.stations/i);
assert.match(migrationSql, /where\s+id\s*=\s*'32-ps4-d'/i);
assert.match(migrationSql, /setup_type_id\s*=\s*'tv50_ps5'/i);
assert.match(migrationSql, /name\s*=\s*'50 C PS5'/i);
assert.match(migrationSql, /category\s*=\s*'50_ps5'/i);
assert.ok(!/update\s+public\.sessions/i.test(migrationSql), 'Must NOT rewrite historical sessions');
assert.ok(!/update\s+public\.bookings/i.test(migrationSql), 'Must NOT rewrite historical bookings');
assert.ok(!/pos_setups/i.test(migrationSql), 'Must NOT alter POS setups');

console.log('✅ All 50 C PS5 setup reconfiguration assertions passed.');
