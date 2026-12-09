import http from 'http';
import WebSocket from 'ws';

// Ports and endpoints
const CDP_HTTP = 'http://127.0.0.1:9222';
const APP_URL = 'http://localhost:5173';

const PORTRAIT_VIEWPORTS = [
  { name: 'iPhone SE (320x568)', width: 320, height: 568 },
  { name: 'Android Small (360x800)', width: 360, height: 800 },
  { name: 'iPhone X/XS/11Pro (375x812)', width: 375, height: 812 },
  { name: 'iPhone 12/13/14 (390x844)', width: 390, height: 844 },
  { name: 'Pixel 7 (412x915)', width: 412, height: 915 },
  { name: 'iPhone 14/15 Pro Max (430x932)', width: 430, height: 932 },
  { name: 'Phablet (480x960)', width: 480, height: 960 },
];

const LANDSCAPE_VIEWPORTS = [
  { name: 'Landscape 568x320', width: 568, height: 320 },
  { name: 'Landscape 667x375', width: 667, height: 375 },
  { name: 'Landscape 812x375', width: 812, height: 375 },
  { name: 'Landscape 844x390', width: 844, height: 390 },
  { name: 'Landscape 915x412', width: 915, height: 412 },
  { name: 'Landscape 932x430', width: 932, height: 430 },
];

const DESKTOP_VIEWPORTS = [
  { name: 'Desktop 1024x768', width: 1024, height: 768 },
  { name: 'Desktop 1280x800', width: 1280, height: 800 },
  { name: 'Desktop 1440x900', width: 1440, height: 900 },
];

const PAGES_TO_TEST = [
  { path: '/bookings/new', name: 'New Advance Booking' },
  { path: '/sessions/new', name: 'New Session' },
  { path: '/availability', name: 'Live Availability' },
];

// Helper: fetch JSON from URL
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

// CDP Client Wrapper
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.reqId = 1;
    this.callbacks = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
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
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || 'Eval error');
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
    await this.eval(`window.dispatchEvent(new Event('resize'))`);
    await new Promise((r) => setTimeout(r, 250));
  }

  async navigateTo(path) {
    await this.eval(`(() => {
      window.history.pushState({}, '', '${path}');
      window.dispatchEvent(new PopStateEvent('popstate'));
    })()`);
    await new Promise((r) => setTimeout(r, 350));
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function run() {
  console.log('================================================================');
  console.log('   RD DASHBOARD — MOBILE-ONLY UI/UX REBUILD & HARDENING QA      ');
  console.log('================================================================\n');

  // 1. Get targets from Chrome CDP
  const targets = await fetchJson(`${CDP_HTTP}/json`);
  const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes(':5173'));
  if (!pageTarget) {
    throw new Error('Could not find active RD Dashboard page on localhost:5173 in Chrome CDP');
  }

  const client = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');

  let totalTests = 0;
  let passedTests = 0;
  let failedTests = 0;

  function assert(condition, message) {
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
    // ─── PART 1: MOBILE PORTRAIT TESTING ────────────────────────────────────
    console.log('--- 1. Mobile Portrait Viewport Testing (320px to 480px) ---');
    for (const vp of PORTRAIT_VIEWPORTS) {
      await client.setDeviceMetrics(vp.width, vp.height, true, false);

      for (const page of PAGES_TO_TEST) {
        await client.navigateTo(page.path);

        const metrics = await client.eval(`(() => {
          const nav = document.querySelector('.mobile-nav');
          const trigger = document.querySelector('.mobile-physical-setup-selector');
          const deskGrid = document.querySelector('.physical-setups-cards-grid');
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            scrollWidth: document.documentElement.scrollWidth,
            hasHorizScroll: document.documentElement.scrollWidth > window.innerWidth,
            hasMobileNav: !!nav && getComputedStyle(nav).display !== 'none',
            hasTriggerCard: !!trigger,
            hasDesktopGrid: !!deskGrid,
          };
        })()`);

        assert(
          !metrics.hasHorizScroll,
          `${vp.name} on ${page.name}: Zero horizontal scroll (${metrics.scrollWidth}px <= ${metrics.innerWidth}px)`
        );

        assert(
          metrics.hasMobileNav,
          `${vp.name} on ${page.name}: Mobile navigation visible`
        );

        if (page.path === '/bookings/new' || page.path === '/sessions/new' || page.path === '/availability') {
          assert(
            metrics.hasTriggerCard && !metrics.hasDesktopGrid,
            `${vp.name} on ${page.name}: Compact mobile setup trigger rendered (inline 16-cards hidden)`
          );
        }
      }
    }

    // ─── PART 2: FAST-TAP WORKFLOW & TOUCH TARGET AUDIT (>= 44x44px) ────────
    console.log('\n--- 2. Fast-Tap Direct Allocation Workflow & Touch Targets ---');
    await client.setDeviceMetrics(390, 844, true, false);
    await client.navigateTo('/bookings/new');

    // Check Steppers on main form
    const formSteppers = await client.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('.stepper-btn'));
      return btns.map(b => {
        const r = b.getBoundingClientRect();
        return { width: r.width, height: r.height };
      });
    })()`);

    for (let i = 0; i < formSteppers.length; i++) {
      const s = formSteppers[i];
      assert(
        s.width >= 44 && s.height >= 44,
        `Form stepper button #${i + 1} meets 44x44px target (${s.width}x${s.height}px)`
      );
    }

    // Open Bottom Sheet
    await client.eval(`document.querySelector('.mobile-open-sheet-cta')?.click()`);
    await new Promise((r) => setTimeout(r, 300));

    // A. Check that NO [Select] button exists anywhere on mobile setup rows
    const selectBtnCheck = await client.eval(`(() => {
      const oldSelectBtns = Array.from(document.querySelectorAll('.mobile-setup-select-btn'));
      const anySelectTextBtn = Array.from(document.querySelectorAll('.mobile-setup-row button'))
        .filter(b => b.textContent.trim().toLowerCase() === 'select');
      return {
        oldSelectCount: oldSelectBtns.length,
        selectTextCount: anySelectTextBtn.length,
      };
    })()`);

    assert(
      selectBtnCheck.oldSelectCount === 0 && selectBtnCheck.selectTextCount === 0,
      'Completely removed individual [Select] buttons from mobile setup rows'
    );

    // B. Check that all available unselected rows render the +1 button with >= 44x44px target
    const addBtnsAudit = await client.eval(`(() => {
      const addBtns = Array.from(document.querySelectorAll('.mobile-setup-add-btn'));
      const allMeetSize = addBtns.length > 0 && addBtns.every(b => {
        const r = b.getBoundingClientRect();
        return r.width >= 44 && r.height >= 44;
      });
      return { count: addBtns.length, allMeetSize };
    })()`);

    assert(
      addBtnsAudit.count > 0 && addBtnsAudit.allMeetSize,
      `All ${addBtnsAudit.count} available setup rows provide direct +1 button meeting >= 44x44px touch target`
    );

    // C. Reset to clean selection state via Clear All
    await client.eval(`document.querySelector('.clear-btn')?.click()`);
    await new Promise((r) => setTimeout(r, 250));

    // Verify occupied setup rule: Occupied setups (e.g. 50 A) show BUSY/OCCUPIED tag with NO allocation button
    const occupiedCheck = await client.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.mobile-setup-row.is-occupied'));
      if (rows.length === 0) return { count: 0, ok: true };
      const ok = rows.every(r => {
        const hasAdd = !!r.querySelector('.mobile-setup-add-btn');
        const hasStepper = !!r.querySelector('.mobile-setup-stepper-wrap');
        const busyTag = r.querySelector('.mobile-setup-busy-tag');
        return !hasAdd && !hasStepper && !!busyTag;
      });
      return { count: rows.length, ok };
    })()`);
    assert(
      occupiedCheck.ok && occupiedCheck.count > 0,
      `Occupied setups (${occupiedCheck.count}) show BUSY tag with no allocation button or stepper`
    );

    // Test clicking an occupied row does NOT select it
    const clickOccupied = await client.eval(`(() => {
      const row = document.querySelector('.mobile-setup-row.is-occupied');
      if (!row) return true;
      row.click();
      return !row.classList.contains('is-selected');
    })()`);
    assert(clickOccupied, 'Clicking occupied setup row does not select it');

    // D. FAST-TAP WORKFLOW STEP-BY-STEP ACCEPTANCE TEST
    // 1. Tap 32 A (+1) -> Allocates 1P
    const tap32A = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 A'));
      if (!row) return { success: false, reason: 'Row 32 A not found' };
      const addBtn = row.querySelector('.mobile-setup-add-btn');
      if (!addBtn) return { success: false, reason: 'Add button not found on 32 A' };
      addBtn.click();
      return { success: true };
    })()`);
    assert(tap32A.success, 'Tapped +1 on 32 A');
    await new Promise((r) => setTimeout(r, 200));

    // Verify 32 A is selected with 1P and has NO plus button (1P setup rule)
    const check32A = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 A'));
      const isSelected = row?.classList.contains('is-selected');
      const count = row?.querySelector('.mobile-stepper-count')?.textContent.trim();
      const hasMinus = !!row?.querySelector('.mobile-stepper-btn.minus-btn');
      const hasPlus = !!row?.querySelector('.mobile-stepper-btn.plus-btn');
      const isSingle = !!row?.querySelector('.mobile-setup-stepper-wrap.is-single');
      return { isSelected, count, hasMinus, hasPlus, isSingle };
    })()`);
    assert(check32A.isSelected && check32A.count === '1P', '32 A directly allocated 1P and marked SELECTED');
    assert(check32A.hasMinus && !check32A.hasPlus && check32A.isSingle, '32 A (1P setup) renders [-] 1P with NO plus button');

    // 2. Tap 32 B (+1) -> Allocates 1P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 B'));
      row?.querySelector('.mobile-setup-add-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // 3. Multi-Player Setup Fast-Tap & Max Capacity Clamping (65 A PS5, Max 4P)
    // Tap +1 -> 1P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 A'));
      row?.querySelector('.mobile-setup-add-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // Tap + -> 2P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 A'));
      row?.querySelector('.mobile-stepper-btn.plus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // Tap + -> 3P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 A'));
      row?.querySelector('.mobile-stepper-btn.plus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // Tap + -> 4P (max capacity)
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 A'));
      row?.querySelector('.mobile-stepper-btn.plus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // Verify 65 A reached 4P and plus button is disabled
    const check65A = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 A'));
      const count = row?.querySelector('.mobile-stepper-count')?.textContent.trim();
      const plusBtn = row?.querySelector('.mobile-stepper-btn.plus-btn');
      const isDisabled = plusBtn?.disabled;
      return { count, isDisabled };
    })()`);
    assert(check65A.count === '4P' && check65A.isDisabled, '65 A increments to max capacity 4P where + button is disabled');

    // 4. Tap +1 on 65 B PS5 -> 1P, then tap + to make 2P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      row?.querySelector('.mobile-setup-add-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      row?.querySelector('.mobile-stepper-btn.plus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // Assert total summary = 4 setups • 8 players (32 A: 1P, 32 B: 1P, 65 A: 4P, 65 B: 2P)
    const statsCheck = await client.eval(`(() => {
      const headerSub = document.querySelector('.mobile-sheet-subtitle')?.textContent.trim();
      const footerStats = document.querySelector('.mobile-sheet-footer-stats')?.textContent.trim();
      return { headerSub, footerStats };
    })()`);
    assert(
      statsCheck.headerSub?.includes('4 selected') && statsCheck.headerSub?.includes('8 players'),
      `Sheet header stats correctly reflect: "${statsCheck.headerSub}"`
    );
    assert(
      statsCheck.footerStats?.includes('4 setups') && statsCheck.footerStats?.includes('8 players'),
      `Sticky sheet footer stats correctly reflect: "${statsCheck.footerStats}"`
    );

    // 5. Automatic Deselect: Tap [-] on 32 A at 1P
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 A'));
      row?.querySelector('.mobile-stepper-btn.minus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    const checkDeselect32A = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 A'));
      const isSelected = row?.classList.contains('is-selected');
      const hasAddBtn = !!row?.querySelector('.mobile-setup-add-btn');
      return { isSelected, hasAddBtn };
    })()`);
    assert(
      !checkDeselect32A.isSelected && checkDeselect32A.hasAddBtn,
      'Tapping [-] at 1P on 32 A automatically deselects and reverts row to +1 button'
    );

    // 6. Automatic Deselect on multi-player setup: Tap [-] on 65 B twice (2P -> 1P -> 0P/Deselect)
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      row?.querySelector('.mobile-stepper-btn.minus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    const check65B1P = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      return row?.querySelector('.mobile-stepper-count')?.textContent.trim();
    })()`);
    assert(check65B1P === '1P', 'Tapping [-] on 65 B decrements from 2P to 1P');

    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      row?.querySelector('.mobile-stepper-btn.minus-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    const check65BDeselected = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('65 B'));
      const isSelected = row?.classList.contains('is-selected');
      const hasAddBtn = !!row?.querySelector('.mobile-setup-add-btn');
      return { isSelected, hasAddBtn };
    })()`);
    assert(
      !check65BDeselected.isSelected && check65BDeselected.hasAddBtn,
      'Tapping [-] at 1P on 65 B automatically deselects and reverts row to +1 button'
    );

    // Verify summary updated to 2 setups • 5 players (32 B [1P] + 65 A [4P])
    const updatedStats = await client.eval(`(() => {
      return document.querySelector('.mobile-sheet-footer-stats')?.textContent.trim();
    })()`);
    assert(
      updatedStats?.includes('2 setups') && updatedStats?.includes('5 players'),
      `Summary updated instantly after automatic deselection: "${updatedStats}"`
    );

    // 7. Direct Row Container Tap: Clicking anywhere on unselected available row selects it
    await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 C'));
      row?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    const checkRowTap = await client.eval(`(() => {
      const row = Array.from(document.querySelectorAll('.mobile-setup-row'))
        .find(r => r.querySelector('.mobile-setup-name')?.textContent.includes('32 C'));
      return {
        isSelected: row?.classList.contains('is-selected'),
        count: row?.querySelector('.mobile-stepper-count')?.textContent.trim()
      };
    })()`);
    assert(
      checkRowTap.isSelected && checkRowTap.count === '1P',
      'Tapping available row body directly allocates 1P and marks setup SELECTED'
    );

    // Check Done button height and close sheet
    const doneBtnHeight = await client.eval(`(() => {
      return document.querySelector('.mobile-sheet-done-btn')?.getBoundingClientRect().height || 0;
    })()`);
    assert(doneBtnHeight >= 44, `Sheet Done button meets >= 44px touch height (${doneBtnHeight}px)`);

    await client.eval(`document.querySelector('.mobile-sheet-done-btn')?.click()`);
    await new Promise((r) => setTimeout(r, 250));

    // Verify trigger card on page now shows preview chips for the selected setups (32 B, 65 A, 32 C)
    const previewChips = await client.eval(`(() => {
      const chips = Array.from(document.querySelectorAll('.mobile-setup-preview-chip'));
      return chips.map(c => ({
        name: c.querySelector('.chip-name')?.textContent.trim(),
        badge: c.querySelector('.chip-badge')?.textContent.trim()
      }));
    })()`);
    assert(
      previewChips.length === 3 &&
      previewChips.some(c => c.name?.includes('32 B')) &&
      previewChips.some(c => c.name?.includes('65 A')) &&
      previewChips.some(c => c.name?.includes('32 C')),
      `Trigger card displays preview chips matching selection (${previewChips.map(c => `${c.name} ${c.badge}`).join(', ')})`
    );

    // ─── PART 3: MOBILE LANDSCAPE TESTING ───────────────────────────────────
    console.log('\n--- 3. Mobile Landscape Layout Testing (568px to 932px) ---');
    for (const vp of LANDSCAPE_VIEWPORTS) {
      await client.setDeviceMetrics(vp.width, vp.height, true, true);
      await client.navigateTo('/bookings/new');

      const lsMetrics = await client.eval(`(() => {
        const form = document.querySelector('.single-page-booking-form');
        const style = form ? getComputedStyle(form) : null;
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          hasHorizScroll: document.documentElement.scrollWidth > window.innerWidth,
          is2ColGrid: style && style.display === 'grid' && style.gridTemplateColumns.split(' ').length === 2,
        };
      })()`);

      assert(
        !lsMetrics.hasHorizScroll,
        `${vp.name}: Zero horizontal scroll in landscape (${lsMetrics.scrollWidth}px <= ${lsMetrics.innerWidth}px)`
      );

      assert(
        lsMetrics.is2ColGrid,
        `${vp.name}: 2-column dedicated landscape layout active`
      );
    }

    // ─── PART 4: DESKTOP INTEGRITY REGRESSION CHECK (>= 768px) ──────────────
    console.log('\n--- 4. Desktop Layout Non-Regression Check (>= 768px) ---');
    for (const vp of DESKTOP_VIEWPORTS) {
      await client.setDeviceMetrics(vp.width, vp.height, false, false);
      await client.navigateTo('/bookings/new');

      const dtMetrics = await client.eval(`(() => {
        const grid = document.querySelector('.physical-setups-cards-grid');
        const trigger = document.querySelector('.mobile-physical-setup-selector');
        const nav = document.querySelector('.mobile-nav');
        const sidebar = document.querySelector('.sidebar');
        return {
          hasDesktopGrid: !!grid,
          hasMobileTrigger: !!trigger,
          mobileNavHidden: !nav || getComputedStyle(nav).display === 'none',
          sidebarVisible: !!sidebar && getComputedStyle(sidebar).display !== 'none',
        };
      })()`);

      assert(
        dtMetrics.hasDesktopGrid && !dtMetrics.hasMobileTrigger,
        `${vp.name}: Desktop multi-column grid preserved; mobile trigger hidden`
      );

      assert(
        dtMetrics.mobileNavHidden && dtMetrics.sidebarVisible,
        `${vp.name}: Desktop sidebar active; bottom navigation hidden`
      );
    }

    console.log('\n================================================================');
    console.log(`  SUMMARY: TOTAL ${totalTests} | PASSED: ${passedTests} | FAILED: ${failedTests}`);
    console.log('================================================================');

    if (failedTests > 0) {
      process.exit(1);
    }
  } finally {
    // Reset emulation back to desktop
    await client.send('Emulation.clearDeviceMetricsOverride');
    client.close();
  }
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
