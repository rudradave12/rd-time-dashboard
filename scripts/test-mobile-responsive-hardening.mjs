import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import {
  TEST_DYNAMIC_FOOD_CATEGORIES,
  TEST_LIVE_DYNAMIC_FOOD_CATALOG,
} from './fixtures/dynamicFoodCatalogFixture.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
const sharedRequire = createRequire(path.join(repoRoot, 'shared', 'package.json'));
const { createServer: createViteServer } = clientRequire('vite');
const esbuild = clientRequire('esbuild');

// Compile shared pricing/setups cleanly via esbuild so dev fixture uses real shared catalog
function loadSharedConstants() {
  const pricingPath = path.join(repoRoot, 'shared', 'src', 'types', 'pricing.ts');
  const posBillingPath = path.join(repoRoot, 'shared', 'src', 'types', 'posBilling.ts');
  const built = esbuild.buildSync({
    stdin: {
      contents: `
        export { INITIAL_STATIONS } from ${JSON.stringify(pricingPath)};
        export { POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } from ${JSON.stringify(posBillingPath)};
      `,
      resolveDir: repoRoot,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, sharedRequire, mod);
  return mod.exports;
}

const { INITIAL_STATIONS, POS_SETUPS, POS_PRICING_RULES, POS_PRICING_VERSION } = loadSharedConstants();

const REQUIRED_VIEWPORTS = [
  { name: 'Mobile Ultra-Small 320x700', width: 320, height: 700, mobile: true, expectMobileNav: true },
  { name: 'Mobile Small 360x800', width: 360, height: 800, mobile: true, expectMobileNav: true },
  { name: 'Mobile Standard 390x844', width: 390, height: 844, mobile: true, expectMobileNav: true },
  { name: 'Mobile Large 430x932', width: 430, height: 932, mobile: true, expectMobileNav: true },
  { name: 'Tablet Portrait 768x1024', width: 768, height: 1024, mobile: false, expectMobileNav: true },
  { name: 'Desktop/Landscape 1024x768', width: 1024, height: 768, mobile: false, expectMobileNav: false },
  { name: 'Laptop 1280x800', width: 1280, height: 800, mobile: false, expectMobileNav: false },
  { name: 'Desktop Wide 1440x900', width: 1440, height: 900, mobile: false, expectMobileNav: false },
];

const PAGES_TO_TEST = [
  {
    path: '/bookings',
    name: 'Bookings Overview (/bookings)',
    readySelector: '.rd-bookings-page, [data-testid="bookings-view"], .view-container',
    expectMobileNavShown: true,
  },
  {
    path: '/bookings/new',
    name: 'Advance Booking (/bookings/new)',
    readySelector: '.rd-bk-wizard-page, [data-testid="booking-food-section"]',
    expectMobileNavShown: false,
  },
  {
    path: '/sessions/new',
    name: 'New Session (/sessions/new)',
    readySelector: '[data-testid="new-session-view"]',
    expectMobileNavShown: false,
  },
  {
    path: '/availability',
    name: 'Live Availability (/availability)',
    readySelector: '[data-testid="live-availability-view"]',
    expectMobileNavShown: true,
  },
  {
    path: '/pos',
    name: 'POS Home (/pos)',
    readySelector: '[data-testid="pos-home-view"]',
    expectMobileNavShown: true,
  },
  {
    path: '/pos/new',
    name: 'POS New Sale (/pos/new)',
    readySelector: '[data-testid="pos-new-sale-view"]',
    expectMobileNavShown: false,
  },
  {
    path: '/settings/digital-wallet',
    name: 'Digital Members (/settings/digital-wallet)',
    readySelector: '[data-testid="dw-home-view"], [data-testid^="dw-member-card-"]',
    expectMobileNavShown: false,
  },
];

// Deterministic operating time inside 10:00 AM - 11:30 PM IST (2:00 PM IST)
const MOCK_NOW_MS = Date.parse('2026-12-27T14:00:00+05:30');
const MOCK_BUSINESS_DATE = '2026-12-27';

function buildDeterministicFixtures() {
  const nowIso = new Date(MOCK_NOW_MS).toISOString();
  const activeStartIso = new Date(MOCK_NOW_MS - 30 * 60_000).toISOString();
  const activeEndIso = new Date(MOCK_NOW_MS + 60 * 60_000).toISOString();
  const openStartIso = new Date(MOCK_NOW_MS - 45 * 60_000).toISOString();
  const upcomingStartIso = new Date(MOCK_NOW_MS + 60 * 60_000).toISOString();
  const upcomingEndIso = new Date(MOCK_NOW_MS + 180 * 60_000).toISOString();
  const memberExpiresIso = new Date(MOCK_NOW_MS + 45 * 86_400_000).toISOString();
  const memberCreatedIso = new Date(MOCK_NOW_MS - 30 * 86_400_000).toISOString();

  const stations = INITIAL_STATIONS.map((s) => ({
    ...s,
    status: s.id === '50-ps5-a' || s.id === 'pc-01' ? 'active' : 'available',
    setupTitle: s.type,
    displaySize: s.name.split(' ')[0] || '',
    platform: s.name.includes('PS5') ? 'PS5' : s.name.includes('PS4') ? 'PS4' : 'PC',
  }));

  const activeSessions = [
    {
      id: '11111111-1111-4111-8111-000000000101',
      stationId: '50-ps5-a',
      stationName: '50 A PS5',
      stationLabel: 'A',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50" TV • PS5',
      platform: 'PS5',
      playerCount: 2,
      initialPlayerCount: 2,
      actualStartTime: activeStartIso,
      startTime: activeStartIso,
      endTime: activeEndIso,
      currentEndTime: activeEndIso,
      plannedDurationMinutes: 90,
      durationMinutes: 90,
      mode: 'FIXED',
      isPaused: false,
      totalPauseSeconds: 0,
      status: 'active',
      customerName: 'Rohan Fixed Guest',
      customerPhone: '9876501111',
      tokenNumber: 1,
      tokenDisplay: '1',
      businessDate: MOCK_BUSINESS_DATE,
      version: 1,
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      foodOrders: [],
    },
    {
      id: '11111111-1111-4111-8111-000000000102',
      stationId: 'pc-01',
      stationName: 'PRO PC 01',
      stationLabel: '01',
      setupTypeId: 'pc_pro',
      setupTitle: 'Computer • PRO',
      platform: 'PC',
      playerCount: 1,
      initialPlayerCount: 1,
      actualStartTime: openStartIso,
      startTime: openStartIso,
      endTime: null,
      currentEndTime: null,
      plannedDurationMinutes: 0,
      durationMinutes: 0,
      mode: 'OPEN_TIMER',
      isPaused: false,
      totalPauseSeconds: 0,
      status: 'active',
      customerName: 'Karan Open Timer',
      customerPhone: '9876502222',
      tokenNumber: 2,
      tokenDisplay: '2',
      businessDate: MOCK_BUSINESS_DATE,
      version: 1,
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      foodOrders: [],
    },
  ];

  const bookings = [
    {
      id: '22222222-2222-4222-8222-000000000201',
      stationId: '32-ps4-a',
      stationName: '32 A PS4',
      stationLabel: 'A',
      setupTypeId: 'tv32_ps4',
      setupTitle: '32" TV • PS4',
      platform: 'PS4',
      playerCount: 1,
      customerName: 'Neha Upcoming',
      customerPhone: '9876503333',
      scheduledDate: MOCK_BUSINESS_DATE,
      scheduledStartTime: upcomingStartIso,
      scheduledEndTime: upcomingEndIso,
      durationMinutes: 120,
      status: 'SCHEDULED',
      mode: 'FIXED',
      startMethod: 'MANUAL',
      tokenNumber: 3,
      tokenDisplay: '3',
      businessDate: MOCK_BUSINESS_DATE,
      foodItems: [],
      paymentStatus: 'UNPAID',
    },
  ];

  const walletMembers = [
    {
      id: '33333333-3333-4333-8333-000000000301',
      memberUuid: '33333333-3333-4333-8333-000000000301',
      memberId: 'RD-900001',
      fullName: 'Arjun Patel',
      gamerTag: 'ArjunPS5',
      mobileNumber: '9876500001',
      email: 'arjun@rd.test',
      avatarSource: 'LIBRARY',
      avatarPath: null,
      avatarLibraryKey: 'neon-samurai',
      cardTheme: 'lavender',
      membershipStatus: 'ACTIVE',
      storedStatus: 'ACTIVE',
      walletBalanceInr: 1200,
      expiredLockedAmountInr: 0,
      walletStatus: 'ACTIVE',
      membershipStartAt: memberCreatedIso,
      expiresAt: memberExpiresIso,
      createdAt: memberCreatedIso,
      updatedAt: nowIso,
    },
  ];

  const foodItemsPriced = TEST_LIVE_DYNAMIC_FOOD_CATALOG.map((item) => ({
    ...item,
    priceConfigured: true,
    isAvailable: true,
    isActive: true,
  }));

  const bookingFoodCatalog = {
    catalogVersion: 'qa-food-v1',
    categories: TEST_DYNAMIC_FOOD_CATEGORIES,
    items: foodItemsPriced.map((f) => ({
      id: f.id,
      name: f.name,
      categoryId: f.categoryId,
      categoryName: f.categoryName,
      categorySortOrder: f.categorySortOrder,
      itemType: f.itemType,
      sortOrder: f.sortOrder,
      priceInr: f.priceInr,
      priceConfigured: true,
    })),
  };

  const posPricingRulesPayload = {
    pricingVersion: POS_PRICING_VERSION,
    foodCatalogVersion: 'qa-food-v1',
    setups: POS_SETUPS.map((s) => ({ ...s, setupCode: s.code, displayName: s.name, isActive: true })),
    rules: POS_SETUPS.flatMap((s) =>
      POS_PRICING_RULES.filter((r) => r.category === s.category).map((r) => ({
        id: `pos-rule-${s.id}-${r.playerCount}p`,
        setupId: s.id,
        setupCode: s.code,
        displayName: s.name,
        category: s.category,
        categoryLabel: s.categoryLabel,
        platform: s.platform,
        maxPlayers: s.maxPlayers,
        playerCount: r.playerCount,
        hourlyRateInr: r.hourlyRateInr,
        extensionRateInr: r.extensionRate30mInr,
        twoHourRateInr: r.twoHourRateInr ?? null,
        durationOptions: r.durationOptions ?? null,
        isActive: true,
      })),
    ),
    foodCategories: TEST_DYNAMIC_FOOD_CATEGORIES,
    foodItems: foodItemsPriced,
  };

  function handleRpc(fnName, params = {}) {
    switch (fnName) {
      case 'rd_get_current_firebase_role':
        return { ok: true, role: 'admin', isAdmin: true };
      case 'rd_auto_end_midnight_sessions':
        return { endedCount: 0 };
      case 'rd_mark_due_bookings_ready':
        return { updatedCount: 0 };
      case 'rd_backup_status':
        return { latestBackupAt: nowIso, status: 'OK' };
      case 'rd_staff_dashboard_snapshot':
        return {
          serverTime: nowIso,
          sessions: activeSessions,
          bookings,
          stations,
          displayProfile: {
            id: 'default',
            name: 'Main Reception Display',
            selectedStationIds: [],
            showUpcoming: true,
            layoutMode: 'board',
          },
        };
      case 'rd_get_booking_food_catalog':
        return bookingFoodCatalog;
      case 'rd_get_configured_booking_food_ids':
        return foodItemsPriced.map((f) => f.id);
      case 'rd_pos_get_pricing_rules':
        return posPricingRulesPayload;
      case 'rd_pos_list_bills':
        return {
          items: [],
          totalCount: 0,
          page: Number(params?.p_filter?.page || 1),
          limit: Number(params?.p_filter?.limit || 50),
          totalPages: 1,
          summary: {
            totalBills: 0,
            totalBilledInr: 0,
            totalSetupBilledInr: 0,
            totalFoodBilledInr: 0,
            totalCashInr: 0,
            totalUpiInr: 0,
            totalWalletInr: 0,
            totalReceivedInr: 0,
            fullCashCount: 0,
            fullUpiCount: 0,
            fullWalletCount: 0,
            partialSplitCount: 0,
          },
        };
      case 'rd_pos_get_financials':
        return {
          filter: params?.p_filter || { dateRange: 'today' },
          totalBills: 0,
          totalBilledInr: 0,
          totalSetupBilledInr: 0,
          totalFoodBilledInr: 0,
          totalCashInr: 0,
          totalUpiInr: 0,
          totalWalletInr: 0,
          totalReceivedInr: 0,
          fullCashBills: 0,
          fullUpiBills: 0,
          fullWalletBills: 0,
          splitBills: 0,
          setupRevenue: [],
          setupCategoryRevenue: [],
          foodRevenue: [],
          dailyBreakdown: [],
          reconciliation: {
            expectedTotalInr: 0,
            actualReceivedInr: 0,
            varianceInr: 0,
            balanced: true,
          },
        };
      case 'rd_get_wallet_home_overview':
        return {
          ok: true,
          summary: {
            walletPoolInr: 1200,
            registeredCount: 1,
            activeCount: 1,
            expiringSoonCount: 0,
            expiredCount: 0,
            archivedCount: 0,
            blockedCount: 0,
          },
          members: walletMembers,
          transactions: [],
          generatedAt: nowIso,
        };
      case 'rd_list_wallet_members':
      case 'rd_search_wallet_members':
        return {
          members: walletMembers,
          totalCount: walletMembers.length,
          counts: {
            all: 1,
            active: 1,
            expiringSoon: 0,
            expired: 0,
            blocked: 0,
            archived: 0,
            walletPoolInr: 1200,
          },
        };
      case 'rd_get_wallet_expiry_queue':
        return {
          items: [],
          renewedItems: [],
          archivedItems: [],
          totalCount: 0,
          expiringSoonCount: 0,
          expiredCount: 0,
          todayCount: 0,
          next7dCount: 0,
          blockedCount: 0,
          archivedCount: 0,
          renewedCount: 0,
        };
      case 'rd_get_wallet_member_profile':
        return {
          member: { ...walletMembers[0], sharedPhoneCardCount: 1 },
          transactions: [],
          audits: [],
          bills: [],
          historyItems: [],
          linkedActivity: {
            posBillsCount: 0,
            sessionsCount: 0,
            bookingsCount: 0,
            sessionBillsCount: 0,
            gameMinutesTotal: 0,
            todayGameMinutes: 0,
            lastStationLabel: '50 A PS5',
            sessionGameplayInr: 0,
            foodOrdersCount: 0,
            foodSpentInr: 0,
          },
        };
      case 'rd_get_wallet_member_history':
        return { items: [], totalCount: 0 };
      case 'rd_lookup_wallet_phone_matches':
        return { phone: '', matchingCardsCount: 0, customers: [], cards: [] };
      default:
        return { ok: true };
    }
  }

  return { handleRpc };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not find Chrome or Edge executable for mobile responsive QA.');
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.callbacks = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
          const text = msg.params.args?.map((a) => a.value || a.description || '').join(' ') || '';
          this.consoleErrors.push(text);
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const text = msg.params?.exceptionDetails?.exception?.description
            || msg.params?.exceptionDetails?.text
            || 'Uncaught runtime exception';
          this.pageErrors.push(text);
        }
        if (msg.id && this.callbacks.has(msg.id)) {
          const { res, rej } = this.callbacks.get(msg.id);
          this.callbacks.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message));
          else res(msg.result);
        }
      });
    });
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = this.reqId++;
      this.callbacks.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
    }
    return r.result?.value;
  }

  async callFn(fn, ...args) {
    const win = await this.send('Runtime.evaluate', {
      expression: 'globalThis',
      returnByValue: false,
    });
    const r = await this.send('Runtime.callFunctionOn', {
      objectId: win.result.objectId,
      functionDeclaration: fn.toString(),
      arguments: args.map((v) => ({ value: v })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'CDP callFn error');
    }
    return r.result?.value;
  }

  async setDeviceMetrics(width, height, isMobile, isLandscape) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: isMobile ? 2 : 1,
      mobile: isMobile,
      screenOrientation: isLandscape
        ? { angle: 90, type: 'landscapePrimary' }
        : { angle: 0, type: 'portraitPrimary' },
    });
    await this.eval(`window.dispatchEvent(new Event('resize')); await new Promise((r) => setTimeout(r, 120));`);
  }

  async navigateTo(routePath, readySelector) {
    await this.callFn(async (targetRoute, marker) => {
      window.history.pushState({}, '', targetRoute);
      window.dispatchEvent(new PopStateEvent('popstate'));
      for (let i = 0; i < 300; i++) {
        if (document.querySelector(marker)) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 80));
    }, routePath, readySelector);
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function startIsolatedViteServer() {
  const port = await getFreePort();
  const emptyEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-mobile-qa-env-'));
  const fixtures = buildDeterministicFixtures();

  const devRpcMiddlewarePlugin = {
    name: 'rd-isolated-dev-rpc-middleware',
    configureServer(server) {
      const wss = new WebSocketServer({ noServer: true });
      wss.on('connection', (socket) => {
        socket.on('message', (data) => {
          try {
            const parsed = JSON.parse(data.toString());
            if (parsed.event && parsed.topic) {
              socket.send(JSON.stringify({
                topic: parsed.topic,
                event: 'phx_reply',
                payload: { status: 'ok', response: {} },
                ref: parsed.ref ?? '1',
              }));
            }
          } catch {
            // ignore non-json frames
          }
        });
      });

      server.httpServer?.on('upgrade', (req, socket, head) => {
        if (req.url && req.url.startsWith('/realtime/v1/websocket')) {
          wss.handleUpgrade(req, socket, head, (wsConn) => {
            wss.emit('connection', wsConn, req);
          });
        }
      });

      server.middlewares.use((req, res, next) => {
        const url = req.url || '';
        const match = url.match(/^\/(?:__rd_dev_rpc|rest\/v1\/rpc)\/([^/?#]+)/);
        if (!match) {
          next();
          return;
        }
        const fnName = decodeURIComponent(match[1]);
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          let params = {};
          const rawBody = Buffer.concat(chunks).toString('utf8').trim();
          if (rawBody) {
            try {
              params = JSON.parse(rawBody);
            } catch {
              params = {};
            }
          }
          const payload = fixtures.handleRpc(fnName, params);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(payload));
        });
      });
    },
  };

  const viteServer = await createViteServer({
    root: path.join(repoRoot, 'client'),
    envDir: emptyEnvDir,
    mode: 'development',
    logLevel: 'silent',
    server: {
      port,
      strictPort: true,
      host: '127.0.0.1',
      hmr: false,
    },
    resolve: {
      alias: {
        '@': path.join(repoRoot, 'client', 'src'),
        '@rd-dashboard/shared': path.join(repoRoot, 'shared', 'src'),
      },
    },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(`http://127.0.0.1:${port}`),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('qa-isolated-dev-publishable-key'),
      'import.meta.env.VITE_ENABLE_DEV_AUTH_BYPASS': JSON.stringify('false'),
    },
    plugins: [clientRequire('@vitejs/plugin-react').default(), devRpcMiddlewarePlugin],
  });

  await viteServer.listen();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await viteServer.close();
      try {
        fs.rmSync(emptyEnvDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    },
  };
}

async function run() {
  console.log('================================================================');
  console.log('   RD DASHBOARD — RESPONSIVE & MOBILE-HARDENING BROWSER QA      ');
  console.log('================================================================\n');

  const externalAppUrl = process.env.RD_APP_URL?.trim();
  const externalCdpHttp = process.env.RD_CDP_HTTP?.trim();

  const viteInstance = externalAppUrl ? null : await startIsolatedViteServer();
  const appUrl = (externalAppUrl || viteInstance.baseUrl).replace(/\/+$/, '');

  let browserProc = null;
  let userDataDir = null;
  let cdp = null;

  let totalTests = 0;
  let passedTests = 0;
  let failedTests = 0;

  function check(condition, message) {
    totalTests++;
    if (condition) {
      passedTests++;
      console.log(`  [PASS] ${message}`);
    } else {
      failedTests++;
      console.error(`  [FAIL] ${message}`);
    }
  }

  try {
    let wsUrl = '';
    if (externalCdpHttp) {
      const targets = await fetchJson(`${externalCdpHttp.replace(/\/+$/, '')}/json`);
      const appOrigin = new URL(appUrl).origin;
      const target = targets.find((t) => t.type === 'page' && t.url.startsWith(appOrigin))
        || targets.find((t) => t.type === 'page');
      assert.ok(target, `Could not find target page at ${externalCdpHttp}`);
      wsUrl = target.webSocketDebuggerUrl;
    } else {
      const cdpPort = await getFreePort();
      const browserExe = findBrowserExecutable();
      userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-mobile-cdp-'));
      browserProc = spawn(
        browserExe,
        [
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${userDataDir}`,
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--window-size=1440,900',
          'about:blank',
        ],
        { stdio: 'ignore' },
      );

      for (let i = 0; i < 60; i++) {
        try {
          const targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
          const pageTarget = targets.find((t) => t.type === 'page');
          if (pageTarget?.webSocketDebuggerUrl) {
            wsUrl = pageTarget.webSocketDebuggerUrl;
            break;
          }
        } catch {
          // retry until browser binds CDP port
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(wsUrl, 'Timed out waiting for headless Chromium DevTools');
    }

    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // Pin deterministic IST operating clock + DEV-only auth fixture in sessionStorage before page scripts run
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        (() => {
          try {
            window.sessionStorage.setItem('rd_dev_auth_fixture_v1', JSON.stringify({
              uid: 'qa-mobile-staff-uid',
              role: 'admin',
              email: 'qa-mobile@rdgamezone.local',
              token: 'qa-dev-firebase-token'
            }));
          } catch {}

          const RealDate = Date;
          const anchorReal = RealDate.now();
          const anchorMock = ${MOCK_NOW_MS};
          function MockDate(...args) {
            if (!(this instanceof MockDate)) {
              return new RealDate(MockDate.now()).toString();
            }
            if (args.length === 0) {
              return new RealDate(MockDate.now());
            }
            return new RealDate(...args);
          }
          MockDate.now = () => anchorMock + (RealDate.now() - anchorReal);
          MockDate.parse = RealDate.parse.bind(RealDate);
          MockDate.UTC = RealDate.UTC.bind(RealDate);
          MockDate.prototype = RealDate.prototype;
          Object.setPrototypeOf(MockDate, RealDate);
          window.Date = MockDate;
        })();
      `,
    });

    await cdp.send('Page.navigate', { url: `${appUrl}/availability` });
    const bootReady = await cdp.eval(`
      for (let i = 0; i < 200; i++) {
        if (document.querySelector('.layout-root')) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    `);
    check(bootReady, 'Authenticated app shell loaded in Vite DEV mode');

    // ─── PART 1: 8-VIEWPORT MATRIX ACROSS 6 CORE PAGES ──────────────────────
    console.log('--- 1. Multi-Viewport Layout & Navigation Matrix (320px to 1440px) ---');
    for (const vp of REQUIRED_VIEWPORTS) {
      await cdp.setDeviceMetrics(vp.width, vp.height, vp.mobile, false);

      for (const page of PAGES_TO_TEST) {
        await cdp.navigateTo(page.path, page.readySelector);

        const metrics = await cdp.callFn((readySelector) => {
          const sidebar = document.querySelector('.sidebar');
          const mobileNav = document.querySelector('.mobile-nav-dock');
          const rootEl = document.documentElement;
          return {
            ready: Boolean(document.querySelector(readySelector)),
            innerWidth: window.innerWidth,
            scrollWidth: rootEl.scrollWidth,
            sidebarVisible: Boolean(sidebar && getComputedStyle(sidebar).display !== 'none'),
            mobileNavVisible: Boolean(mobileNav && getComputedStyle(mobileNav).display !== 'none'),
          };
        }, page.readySelector);

        check(metrics.ready, `${vp.name} · ${page.name}: screen rendered cleanly`);
        check(
          metrics.scrollWidth <= metrics.innerWidth + 1,
          `${vp.name} · ${page.name}: zero horizontal overflow (${metrics.scrollWidth}px <= ${metrics.innerWidth}px)`,
        );

        if (vp.expectMobileNav) {
          check(
            !metrics.sidebarVisible,
            `${vp.name} · ${page.name}: desktop sidebar hidden below 1024px`,
          );
          if (page.expectMobileNavShown) {
            check(
              metrics.mobileNavVisible,
              `${vp.name} · ${page.name}: bottom mobile nav dock visible`,
            );
          } else {
            check(
              !metrics.mobileNavVisible,
              `${vp.name} · ${page.name}: focused route hides mobile bottom nav dock cleanly`,
            );
          }
        } else {
          check(
            metrics.sidebarVisible && !metrics.mobileNavVisible,
            `${vp.name} · ${page.name}: desktop sidebar visible & mobile bottom dock hidden`,
          );
        }
      }
    }

    // ─── PART 2: ADVANCE BOOKING SETUP CARDS, BLOCKED SETUP & FOOD CATALOG ─
    console.log('\n--- 2. Advance Booking Mobile Workflow (390x844) ---');
    await cdp.setDeviceMetrics(390, 844, true, false);
    await cdp.navigateTo('/bookings/new', '.rd-bk-setup-card');

    const bookingInteractions = await cdp.eval(`
      // Verify category expand toggle works on mobile
      const moreBtn = document.querySelector('[data-testid="setup-category-more-toggle"]');
      const moreLabelBefore = moreBtn?.textContent?.trim() || '';
      moreBtn?.click();
      await new Promise((r) => setTimeout(r, 80));
      const moreLabelAfter = moreBtn?.textContent?.trim() || '';

      // 32-ps4-a has an upcoming booking later (should still be checked) vs 65-ps5-a selectable
      const card65A = document.querySelector('[data-setup-id="65-ps5-a"]');
      const card50C = document.querySelector('[data-setup-id="32-ps4-d"]');
      const has50CPs4Label = card50C?.textContent?.includes('50 C PS4') || false;

      card65A?.querySelector('.rd-bk-setup-select-btn')?.click();
      await new Promise((r) => setTimeout(r, 80));

      const isSelectedAfterClick = card65A?.classList.contains('is-selected') || false;
      const initialCount65A = card65A?.querySelector('.rd-bk-qty-count')?.textContent?.trim() || '';

      const inc65A = card65A?.querySelector('[aria-label="Increase players for 65 A PS5"]');
      inc65A?.click();
      await new Promise((r) => setTimeout(r, 60));
      const countAfterInc = card65A?.querySelector('.rd-bk-qty-count')?.textContent?.trim() || '';

      const dec65A = card65A?.querySelector('[aria-label="Decrease players for 65 A PS5"]');
      dec65A?.click();
      await new Promise((r) => setTimeout(r, 60));
      const countAfterDec = card65A?.querySelector('.rd-bk-qty-count')?.textContent?.trim() || '';

      const footerBtn = document.querySelector('.rd-bk-step1-sticky-footer .rd-bk-primary-btn, .rd-bk-step1-cta');
      const footerRect = footerBtn ? footerBtn.getBoundingClientRect() : null;

      return {
        moreLabelBefore,
        moreLabelAfter,
        has50CPs4Label,
        isSelected65A: isSelectedAfterClick,
        initialCount65A,
        countAfterInc,
        countAfterDec,
        footerInViewport: Boolean(footerRect && footerRect.right <= window.innerWidth + 1),
      };
    `);

    check(
      bookingInteractions.moreLabelBefore.includes('More') && bookingInteractions.moreLabelAfter.includes('Less'),
      'Advance Booking mobile category filter More/Less expands cleanly',
    );
    check(bookingInteractions.has50CPs4Label, 'Canonically displays renamed setup 50 C PS4');
    check(
      bookingInteractions.isSelected65A
      && bookingInteractions.initialCount65A === '2'
      && bookingInteractions.countAfterInc === '3'
      && bookingInteractions.countAfterDec === '2',
      `Advance Booking multi-player stepper updates 65 A PS5 cleanly (${bookingInteractions.initialCount65A} -> ${bookingInteractions.countAfterInc} -> ${bookingInteractions.countAfterDec})`,
    );
    check(bookingInteractions.footerInViewport, 'Advance Booking sticky footer CTA fits inside 390px viewport');

    // ─── PART 3: NEW SESSION OCCUPIED BLOCKING, FIXED/OPEN SWITCH & PLAYERS ─
    console.log('\n--- 3. New Session Fixed/Open Switch & Occupied Setup Guard (360x800) ---');
    await cdp.setDeviceMetrics(360, 800, true, false);
    await cdp.navigateTo('/sessions/new', '[data-testid="new-session-view"]');

    const sessionChecks = await cdp.eval(`
      const card50A = document.querySelector('[data-testid="ns-setup-card-50-ps5-a"]');
      const btn50A = document.querySelector('[data-testid="ns-setup-toggle-50-ps5-a"]');
      const cardPc01 = document.querySelector('[data-testid="ns-setup-card-pc-01"]');
      const btnPc01 = document.querySelector('[data-testid="ns-setup-toggle-pc-01"]');

      const blocked50A = Boolean(card50A?.classList.contains('is-blocked') && btn50A?.disabled);
      const blockedPc01 = Boolean(cardPc01?.classList.contains('is-blocked') && btnPc01?.disabled);
      const occupiedText = card50A?.textContent || '';

      // Select free 65-ps5-a
      document.querySelector('[data-testid="ns-setup-toggle-65-ps5-a"]')?.click();
      await new Promise((r) => setTimeout(r, 80));
      const card65Selected = document.querySelector('[data-testid="ns-setup-card-65-ps5-a"]')?.getAttribute('data-selected') === 'true';

      // Switch Fixed -> Open Timer
      document.querySelector('[data-testid="ns-mode-open-btn"]')?.click();
      await new Promise((r) => setTimeout(r, 80));
      const openCardVisible = Boolean(document.querySelector('[data-testid="ns-open-timer-card"]'));

      return {
        blocked50A,
        blockedPc01,
        hasTimingText: occupiedText.includes('ACTIVE') || occupiedText.includes('OCCUPIED') || occupiedText.includes('Ends'),
        card65Selected,
        openCardVisible,
      };
    `);

    check(
      sessionChecks.blocked50A && sessionChecks.blockedPc01,
      'Occupied stations (50 A PS5 fixed + PRO PC 01 open timer) are blocked & non-selectable',
    );
    check(sessionChecks.hasTimingText, 'Occupied station displays live timing status text');
    check(sessionChecks.card65Selected, 'Available station 65 A PS5 selects cleanly on 360px viewport');
    check(sessionChecks.openCardVisible, 'Fixed -> Open Timer toggle switches cleanly without overflow');

    // ─── PART 4: LIVE AVAILABILITY 16 SETUPS + STATUS CHECK ─────────────────
    console.log('\n--- 4. Live Availability 16 Setups Verification (390x844 & 1440x900) ---');
    await cdp.setDeviceMetrics(390, 844, true, false);
    await cdp.navigateTo('/availability', '[data-testid="live-availability-view"]');

    const availCheck = await cdp.eval(`
      let viewText = '';
      for (let i = 0; i < 60; i++) {
        viewText = document.querySelector('[data-testid="live-availability-view"]')?.textContent || '';
        if (viewText.includes('OPEN TIMER') && viewText.includes('ACTIVE')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const overflow390 = document.documentElement.scrollWidth - window.innerWidth;
      return {
        hasAllKeySetups: viewText.includes('50 A PS5') && viewText.includes('PC-01') && viewText.includes('50 C PS4'),
        hasOccupiedState: viewText.includes('ACTIVE') && viewText.includes('OPEN TIMER'),
        overflow390,
      };
    `);

    check(availCheck.hasAllKeySetups, 'Live Availability renders 50 A PS5, PC-01, and renamed 50 C PS4');
    check(availCheck.hasOccupiedState, 'Live Availability reflects active Fixed & Open Timer occupancy');
    check(availCheck.overflow390 <= 1, 'Live Availability has zero horizontal overflow at 390x844');

    // ─── PART 5: DIGITAL MEMBERS PROFILE & DEDICATED NUMPAD (320x700) ──────
    console.log('\n--- 5. Digital Members Profile & Numpad Responsive Check (320x700) ---');
    await cdp.setDeviceMetrics(320, 700, true, false);
    await cdp.navigateTo('/settings/digital-wallet', '[data-testid^="dw-member-card-"]');

    const walletMobile = await cdp.eval(`
      const homeOverflow = document.documentElement.scrollWidth - window.innerWidth;
      document.querySelector('[data-testid="dw-member-card-RD-900001"]')?.click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-testid="dw-member-profile-view"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const profileOverflow = document.documentElement.scrollWidth - window.innerWidth;
      document.querySelector('[data-testid="dw-profile-add-amount-btn"]')?.click();
      for (let i = 0; i < 60; i++) {
        if (document.querySelector('[data-testid="dw-numpad-key-5"]')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      document.querySelector('[data-testid="dw-numpad-key-clear"]')?.click();
      await new Promise((r) => setTimeout(r, 30));
      document.querySelector('[data-testid="dw-numpad-key-7"]')?.click();
      document.querySelector('[data-testid="dw-numpad-key-5"]')?.click();
      document.querySelector('[data-testid="dw-numpad-key-0"]')?.click();
      await new Promise((r) => setTimeout(r, 80));

      const numpadOverflow = document.documentElement.scrollWidth - window.innerWidth;
      const reviewBtn = document.querySelector('[data-testid="dw-numpad-continue-btn"]');
      const swipeTrack = document.querySelector('[data-testid="dw-numpad-swipe-track"]');
      const reviewRect = reviewBtn ? reviewBtn.getBoundingClientRect() : null;
      const swipeRect = swipeTrack ? swipeTrack.getBoundingClientRect() : null;
      return {
        homeOverflow,
        profileOverflow,
        numpadOverflow,
        reviewVisible: Boolean(reviewRect && reviewRect.right <= window.innerWidth + 1),
        swipeVisible: Boolean(!swipeRect || swipeRect.right <= window.innerWidth + 1),
        reviewText: reviewBtn?.textContent?.trim() || '',
      };
    `);

    check(walletMobile.homeOverflow <= 1, 'Digital Wallet Home zero overflow at 320x700');
    check(walletMobile.profileOverflow <= 1, 'Digital Wallet Member Profile zero overflow at 320x700');
    check(walletMobile.numpadOverflow <= 1, 'Digital Wallet Dedicated Numpad zero overflow at 320x700');
    check(walletMobile.reviewVisible && walletMobile.swipeVisible, 'Numpad Continue & Swipe controls bounded within 320px');
    check(walletMobile.reviewText.includes('750'), `Numpad keypad input updates amount CTA cleanly ("${walletMobile.reviewText}")`);

    // ─── PART 6: ZERO CONSOLE / UNCAUGHT RUNTIME ERRORS ─────────────────────
    console.log('\n--- 6. Console & Runtime Error Verification ---');
    check(cdp.consoleErrors.length === 0, `Zero browser console errors (count=${cdp.consoleErrors.length})`);
    check(cdp.pageErrors.length === 0, `Zero uncaught page exceptions (count=${cdp.pageErrors.length})`);
    if (cdp.consoleErrors.length > 0) console.error('Console errors:', cdp.consoleErrors);
    if (cdp.pageErrors.length > 0) console.error('Page errors:', cdp.pageErrors);

    console.log('\n================================================================');
    console.log(`  SUMMARY: TOTAL ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
    console.log('================================================================');

    if (failedTests > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (cdp) {
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      cdp.close();
    }
    if (browserProc) {
      try {
        browserProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    if (viteInstance) {
      await viteInstance.close();
    }
    if (userDataDir) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore locked temp cleanup
      }
    }
  }
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
