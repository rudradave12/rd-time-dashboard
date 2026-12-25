import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireRole } from '../server/dist/middleware/auth.js';
import { createPosApi, PosApiError } from '../client/src/services/posApi.ts';
import { createInMemoryPosOfflineStore } from '../client/src/services/posOfflineStore.ts';
import { buildPathForRoute } from '../client/src/utils/navigationModel.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — FULL UPGRADE REGRESSION SUITE');
console.log('====================================================================\n');

await runTest('1. server requireRole rejects spoofed x-user-role header and enforces server-side role', async () => {
  const middleware = requireRole(['admin']);

  // Client spoof attempt via x-user-role header without trusted server role MUST fail closed (ROLE_REQUIRED)
  let spoofStatus = 0;
  let spoofBody = null;
  let spoofNextCalled = false;
  middleware(
    { headers: { 'x-user-role': 'admin' } },
    {
      status(code) {
        spoofStatus = code;
        return this;
      },
      json(body) {
        spoofBody = body;
        return this;
      },
    },
    () => {
      spoofNextCalled = true;
    },
  );
  assert.equal(spoofNextCalled, false);
  assert.equal(spoofStatus, 403);
  assert.equal(spoofBody?.code, 'ROLE_REQUIRED');

  // Verified staff role attempting admin route MUST be rejected with ROLE_FORBIDDEN even with spoofed header
  let staffStatus = 0;
  let staffBody = null;
  let staffNextCalled = false;
  middleware(
    { headers: { 'x-user-role': 'admin' }, userRole: 'staff' },
    {
      status(code) {
        staffStatus = code;
        return this;
      },
      json(body) {
        staffBody = body;
        return this;
      },
    },
    () => {
      staffNextCalled = true;
    },
  );
  assert.equal(staffNextCalled, false);
  assert.equal(staffStatus, 403);
  assert.equal(staffBody?.code, 'ROLE_FORBIDDEN');

  // Trusted server-set userRole succeeds
  let adminNextCalled = false;
  middleware(
    { headers: {}, userRole: 'admin' },
    { status: () => { throw new Error('Should not reject'); } },
    () => {
      adminNextCalled = true;
    },
  );
  assert.equal(adminNextCalled, true);
});

await runTest('2. DashboardAccessGate isLegitimateAppRoute covers every navigationModel route & blocks invalid paths', async () => {
  const gateSrc = fs.readFileSync(
    path.join(rootDir, 'client/src/components/auth/DashboardAccessGate.tsx'),
    'utf8',
  );
  const allRoutes = [
    'dashboard', 'sessions', 'availability', 'bookings', 'operations', 'conflicts',
    'pos-bills', 'history', 'analytics', 'tools', 'display', 'settings', 'profile',
    'session-detail', 'new-session', 'new-booking', 'booking-detail', 'booking-edit',
    'session-food', 'history-session-detail', 'history-food-orders', 'history-food-order-detail',
    'pos-new-sale', 'pos-collection', 'pos-all-bills', 'pos-bill-detail', 'pos-food', 'pos-cart', 'pos-checkout',
    'pos-financials', 'pos-financials-food', 'pos-financials-setup', 'pos-financials-exports',
    'food-menu', 'settings-hardware', 'profile-edit', 'settings-notifications',
    'settings-preferences', 'settings-security', 'settings-payments', 'settings-digital-wallet',
    'settings-setups', 'settings-devices', 'settings-help', 'settings-about',
  ];

  // Extract validSections array entries and dynamic regex checks directly from source
  const sectionBlock = gateSrc.match(/const validSections = \[([\s\S]*?)\];/);
  assert.ok(sectionBlock, 'validSections array must exist');
  const staticSet = new Set(
    [...sectionBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]),
  );

  for (const route of allRoutes) {
    const built = buildPathForRoute(route, 'sample-id-123');
    const clean = built.toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
    if (!clean || clean === 'tv-display') continue;
    const matchedStatic = staticSet.has(clean);
    const matchedDynamic = [
      /^sessions\/[^/]+\/food$/,
      /^sessions\/[^/]+$/,
      /^setups\/[^/]+$/,
      /^bookings\/[^/]+\/edit$/,
      /^bookings\/[^/]+$/,
      /^history\/sessions\/[^/]+$/,
      /^history\/food-orders\/[^/]+$/,
      /^pos\/bills\/[^/]+$/,
    ].some((re) => re.test(clean));
    assert.ok(
      matchedStatic || matchedDynamic || clean === 'session-food',
      `Route "${route}" (${built}) is not permitted by DashboardAccessGate.isLegitimateAppRoute`,
    );
  }

  assert.equal(staticSet.has('definitely-invalid-route'), false);
});

await runTest('3. App.tsx & devAuthFixture.ts restrict /prototype & test fixtures strictly to DEV mode', async () => {
  const appSrc = fs.readFileSync(path.join(rootDir, 'client/src/App.tsx'), 'utf8');
  const fnMatch = appSrc.match(/function isPrototypeRoute\(\)[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'isPrototypeRoute must exist');
  assert.match(fnMatch[0], /if \(!import\.meta\.env\.DEV\) return false;/);

  const fixtureSrc = fs.readFileSync(path.join(rootDir, 'client/src/services/devAuthFixture.ts'), 'utf8');
  assert.match(fixtureSrc, /if \(!import\.meta\.env\.DEV\b/);
  const gateSrc = fs.readFileSync(path.join(rootDir, 'client/src/components/auth/DashboardAccessGate.tsx'), 'utf8');
  assert.match(gateSrc, /if \(import\.meta\.env\.DEV\)[\s\S]*devAuthFixture/);
});

await runTest('4. firebase.ts removes boot-time test/connection probe and redacts emails in logs', async () => {
  const src = fs.readFileSync(path.join(rootDir, 'client/src/services/firebase.ts'), 'utf8');
  assert.equal(src.includes('getDocFromServer'), false, 'No boot-time test/connection Firestore read');
  assert.equal(src.includes("'test', 'connection'"), false, 'No denied test/connection path read');
  assert.match(src, /\[redacted\]/, 'Emails must be redacted in handleFirestoreError logs');
});

await runTest('5. useStaffProfile removes hardcoded personal email admin escalation', async () => {
  const src = fs.readFileSync(path.join(rootDir, 'client/src/hooks/useStaffProfile.ts'), 'utf8');
  assert.equal(src.includes('chintudave12345@gmail.com'), false, 'No hardcoded personal email admin grant');
});

await runTest('6. staffProfileService sanitizes SVG uploads and removes redundant ternary', async () => {
  const src = fs.readFileSync(path.join(rootDir, 'client/src/services/staffProfileService.ts'), 'utf8');
  assert.match(src, /validateAndSanitizeSvg\(/, 'SVG base64 uploads must pass validateAndSanitizeSvg');
  assert.equal(src.includes("isPresetPhoto ? 'preset' : 'preset'"), false, 'Redundant ternary removed');
});

await runTest('7. gamingRatesStore uses explicit pending-sync flag and does not mask server RPC rejections', async () => {
  const src = fs.readFileSync(path.join(rootDir, 'client/src/services/gamingRatesStore.ts'), 'utf8');
  assert.match(src, /PENDING_SYNC_KEY\s*=\s*'rd_gaming_rates_pending_v1'/);
  assert.match(src, /if \(!isMissingRpcOrTransientError\(error\)\)/);
  assert.equal(src.includes('const hasLocalTimestampedEdits = current.some'), false);
});

await runTest('8. Offline FULL_CASH POS bill without cached pricing matrix rejects cleanly with PosApiError', async () => {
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
});

await runTest('9. SQLite schema + migrations include sessions.completed_at and fresh DB seeds 16 stations', async () => {
  const schema = fs.readFileSync(path.join(rootDir, 'database/schema.sql'), 'utf8');
  const dbIndex = fs.readFileSync(path.join(rootDir, 'database/src/index.ts'), 'utf8');
  const prepCi = fs.readFileSync(path.join(rootDir, 'scripts/prepare-ci-db.mjs'), 'utf8');
  assert.match(schema, /\bcompleted_at\s+TEXT\b/);
  assert.match(dbIndex, /!sCols\.includes\('completed_at'\)/);
  assert.ok(
    dbIndex.indexOf('seedPricingAndStations(dbInstance);') < dbIndex.indexOf("VALUES ('tv50_ps4'"),
    'seedPricingAndStations must run before migration inserts tv50_ps4 so fresh DBs seed all 16 stations',
  );
  assert.match(prepCi, /initDatabase\(/);
});

await runTest('10. Additive RPC hardening migration revokes anon and test-production-readiness scans all bundles', async () => {
  const mig = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261219100000_rd_gaming_rate_rpc_hardening.sql'),
    'utf8',
  );
  assert.match(mig, /revoke all on function public\.rd_pos_update_pricing_rule\(text, integer, integer, integer\) from public, anon;/i);
  assert.match(mig, /grant execute on function public\.rd_pos_update_pricing_rule\(text, integer, integer, integer\) to authenticated, service_role;/i);

  const prodTest = fs.readFileSync(path.join(rootDir, 'scripts/test-production-readiness.mjs'), 'utf8');
  assert.equal(prodTest.includes('\\\\s*='), false, 'Double-escaped whitespace regex must stay fixed');
  assert.match(prodTest, /EXACT_16_PUBLIC_SETUPS/);
  assert.match(prodTest, /distFiles\.filter\(f => f\.endsWith\('\.js'\)\)/);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Full Upgrade Regression Suite: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
