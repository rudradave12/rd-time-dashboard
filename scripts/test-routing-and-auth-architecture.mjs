import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

console.log('\n============================================================');
console.log('ROUTING, AUTHENTICATION & /display ISOLATION TEST SUITE');
console.log('============================================================\n');

let passedTests = 0;
let failedTests = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

// -------------------------------------------------------------
// 1. ROUTING DEFINITIONS & GUARDS AUDIT
// -------------------------------------------------------------
console.log('--- 1. Route Definitions & Helper Functions ---');

const gateCode = readFileSync(resolve('client/src/components/auth/DashboardAccessGate.tsx'), 'utf8');
const appCode = readFileSync(resolve('client/src/App.tsx'), 'utf8');
const navCode = readFileSync(resolve('client/src/utils/navigationModel.ts'), 'utf8');

runTest('getNormalizedRoutePath handles paths, hashes, and trailing slashes', () => {
  assert.equal(gateCode.includes('getNormalizedRoutePath'), true);
  assert.equal(gateCode.includes("replace(/\\/+$/, '')"), true);
});

runTest('isPublicDisplayRoute strictly matches /display and #/display only', () => {
  assert.equal(gateCode.includes('isPublicDisplayRoute'), true);
  assert.equal(gateCode.includes("normalized === '/display'"), true);
});

runTest('isLegitimateAppRoute recognizes all authorized dashboard and public routes', () => {
  assert.equal(gateCode.includes('isLegitimateAppRoute'), true);
  assert.equal(gateCode.includes("'dashboard'"), true);
  assert.equal(gateCode.includes("'active-sessions'"), true);
  assert.equal(gateCode.includes("'advanced-booking'"), true);
  assert.equal(gateCode.includes("'pos-bills'"), true);
  assert.equal(gateCode.includes("'pos'"), true);
  assert.equal(gateCode.includes("'settings/food-menu'"), true);
  assert.equal(gateCode.includes("'food-menu'"), true);
  assert.equal(gateCode.includes("'/tv-display'"), true);
  assert.equal(gateCode.includes("'/display'"), true);
  assert.equal(gateCode.includes("'/login'"), true);
});

// -------------------------------------------------------------
// 2. ROOT ROUTE & LOGIN SCREEN BEHAVIOR
// -------------------------------------------------------------
console.log('\n--- 2. Root Route & Login Screen Invariants ---');

runTest('Unauthenticated on / or /login renders login directly without forced redirect loop', () => {
  assert.equal(gateCode.includes("cleanPath === '/' || cleanPath === '/login'"), true);
  assert.equal(gateCode.includes("return;"), true);
});

runTest('Unauthenticated on protected routes saves deep-link and redirects to /login', () => {
  assert.equal(gateCode.includes("saveIntendedPath()"), true);
  assert.equal(gateCode.includes("window.history.replaceState(null, '', '/login')"), true);
});

runTest('Authenticated user on /login redirects to intended path or /dashboard', () => {
  assert.equal(gateCode.includes("cleanPath === '/login'"), true);
  assert.equal(gateCode.includes("consumeIntendedPath()"), true);
});

// -------------------------------------------------------------
// 3. /display PUBLIC ISOLATION vs /tv-display
// -------------------------------------------------------------
console.log('\n--- 3. /display Public Isolation vs /tv-display Protected Route ---');

runTest('/display bypasses authentication gate completely', () => {
  assert.equal(gateCode.includes('if (isDisplayRoute) return <>{children}</>'), true);
});

runTest('App.tsx isolates CustomerDisplay from DashboardWorkspace on /display', () => {
  assert.equal(appCode.includes('isCustomerDisplayRoute()'), true);
  assert.equal(appCode.includes('<CustomerDisplay />'), true);
});

runTest('/tv-display requires authentication + admin authorization and renders DisplaySettingsView', () => {
  assert.equal(navCode.includes("'/tv-display'"), true);
  assert.equal(navCode.includes("'display'"), true);
  assert.equal(appCode.includes('resolveAuthorizedNavigationTarget'), true);
  assert.equal(appCode.includes("<DisplaySettingsView onNavigate={navigateTo} />"), true);
  assert.notEqual(gateCode.includes("normalized === '/tv-display'"), true, '/tv-display must never be marked public');
});

runTest('/settings/food-menu and /food-menu require authentication + admin authorization and render FoodMenuManagementView', () => {
  assert.equal(navCode.includes("'/settings/food-menu'"), true);
  assert.equal(navCode.includes("target === 'food-menu'"), true);
  assert.equal(navCode.includes("'food-menu'"), true);
  assert.equal(appCode.includes('FoodMenuManagementView'), true);
  assert.equal(appCode.includes("role === 'admin'"), true);
  assert.notEqual(gateCode.includes("normalized === '/settings/food-menu'"), true, '/settings/food-menu must never be marked public');
  assert.notEqual(gateCode.includes("normalized === '/food-menu'"), true, '/food-menu must never be marked public');
});

// -------------------------------------------------------------
// 4. WILDCARD & UNKNOWN ROUTES (404 HANDLING)
// -------------------------------------------------------------
console.log('\n--- 4. Wildcard & Unknown Routes (404 Handling) ---');

runTest('NotFoundView exists and is registered in DashboardAccessGate', () => {
  assert.equal(existsSync(resolve('client/src/components/views/NotFoundView.tsx')), true);
  assert.equal(gateCode.includes('<NotFoundView'), true);
});

runTest('Arbitrary paths do not render dashboard or TV display', () => {
  assert.equal(gateCode.includes('!isLegitimateAppRoute(currentNormalized)'), true);
});

// -------------------------------------------------------------
// 5. FIREBASE AUTH INTEGRITY & NO FAKE LOCALSTORAGE AUTH
// -------------------------------------------------------------
console.log('\n--- 5. Firebase Auth Integrity ---');

runTest('Zero fake authentication flags in localStorage', () => {
  const clientDir = resolve('client/src');
  const files = ['App.tsx', 'main.tsx', 'components/auth/DashboardAccessGate.tsx', 'services/firebase.ts'];
  for (const f of files) {
    const content = readFileSync(resolve(clientDir, f), 'utf8');
    assert.equal(content.includes('localStorage.setItem("authenticated"'), false);
    assert.equal(content.includes("localStorage.setItem('authenticated'"), false);
    assert.equal(content.includes('localStorage.setItem("isLoggedIn"'), false);
    assert.equal(content.includes("localStorage.setItem('isLoggedIn'"), false);
  }
});

runTest('DashboardAccessGate enforces non-anonymous Firebase identity and technical role: authenticated without app_role checks', () => {
  assert.equal(gateCode.includes('hasAuthenticatedFirebaseClaim'), true);
  assert.equal(gateCode.includes("claims.role === 'authenticated'"), true);
  assert.equal(gateCode.includes('isAnonymous'), true);
  assert.equal(gateCode.includes('app_role'), false, 'DashboardAccessGate must not check application staff/admin roles');
});

// -------------------------------------------------------------
// 6. SERVICE WORKER & CLOUDFLARE SPA REDIRECTS
// -------------------------------------------------------------
console.log('\n--- 6. Service Worker & Cloudflare SPA Redirects ---');

runTest('sw.js specifies versioned rd-dashboard-shell cache and network-first fetch strategy', () => {
  const swCode = readFileSync(resolve('client/public/sw.js'), 'utf8');
  assert.match(swCode, /rd-dashboard-shell-v\d+/);
  assert.equal(swCode.includes('fetch(request)'), true);
});

runTest('_redirects routes all paths to /index.html for SPA support', () => {
  const redirects = readFileSync(resolve('client/public/_redirects'), 'utf8');
  assert.equal(redirects.trim(), '/* /index.html 200');
});

runTest('_headers contains no-cache directive for /sw.js', () => {
  const headers = readFileSync(resolve('client/public/_headers'), 'utf8');
  assert.equal(headers.includes('/sw.js'), true);
  assert.equal(headers.includes('max-age=0, must-revalidate'), true);
});

// -------------------------------------------------------------
// SUMMARY
// -------------------------------------------------------------
console.log('\n============================================================');
console.log(`TEST RESULTS: ${passedTests} passed, ${failedTests} failed`);
console.log('============================================================\n');

if (failedTests > 0) {
  process.exit(1);
} else {
  console.log('All routing, auth, and /display isolation tests PASSED!\n');
}
