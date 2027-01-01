import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const DEFAULT_TARGET_URL = 'https://rd-dashboard-web.pages.dev';

function printUsage() {
  console.log(`
RD TIME DASHBOARD — Read-Only Live Browser Auth & Operations Smoke Harness

Required environment variables (never hardcoded or logged):
  RD_SMOKE_EMAIL      Allowlisted Firebase staff/admin email address
  RD_SMOKE_PASSWORD   Matching Firebase password for that account

Optional environment variables:
  RD_SMOKE_URL        Target deployment URL (default: ${DEFAULT_TARGET_URL})
  CHROME_PATH         Explicit path to chrome.exe or msedge.exe
  RD_SMOKE_TIMEOUT_MS Max wait timeout in ms (default: 45000)

Usage (PowerShell):
  $env:RD_SMOKE_EMAIL = '<staff-email>'
  $env:RD_SMOKE_PASSWORD = '<password>'
  node scripts/smoke-live-auth-browser.mjs
`);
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
  throw new Error('Could not locate Chrome or Edge executable. Set CHROME_PATH.');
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

class SmokeCdpClient {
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
            || 'Uncaught exception';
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

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore close errors
    }
  }
}

async function run() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printUsage();
    return;
  }

  const email = (process.env.RD_SMOKE_EMAIL || '').trim();
  const password = process.env.RD_SMOKE_PASSWORD || '';
  const targetUrl = (process.env.RD_SMOKE_URL || DEFAULT_TARGET_URL).trim().replace(/\/+$/, '');
  const timeoutMs = Math.max(10_000, Number(process.env.RD_SMOKE_TIMEOUT_MS || 45_000));

  if (!email || !password) {
    console.error('[BLOCKED] Missing RD_SMOKE_EMAIL or RD_SMOKE_PASSWORD in environment.');
    printUsage();
    process.exit(2);
  }

  const browserExe = findBrowserExecutable();
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-live-smoke-'));
  let browserProc = null;
  let cdp = null;

  try {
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

    let targets = null;
    for (let i = 0; i < 40; i += 1) {
      try {
        targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json`);
        if (Array.isArray(targets) && targets.some((t) => t.type === 'page')) break;
      } catch {
        // wait for browser CDP
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const pageTarget = targets?.find((t) => t.type === 'page');
    assert.ok(pageTarget, 'Failed to attach to headless Chrome/Edge target');

    cdp = new SmokeCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    console.log(`=== LIVE READ-ONLY AUTH SMOKE (${targetUrl}) ===`);
    await cdp.send('Page.navigate', { url: `${targetUrl}/` });

    const loginReady = await cdp.eval(`
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (document.querySelector('input[type="email"]') && document.querySelector('input[type="password"]')) {
          return true;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      return false;
    `);
    assert.equal(loginReady, true, 'Login form did not appear cleanly');
    console.log('  [PASS] Login screen loaded');

    // Fill React-controlled inputs cleanly using CDP callFunctionOn arguments (never interpolates secrets into code or logs)
    const submitted = await cdp.callFn((userEmail, userPass) => {
      const emailEl = document.querySelector('input[type="email"]');
      const passEl = document.querySelector('input[type="password"]');
      const submitBtn = document.querySelector('button[type="submit"]');
      if (!emailEl || !passEl || !submitBtn) return false;
      const setNative = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setNative.call(emailEl, userEmail);
      emailEl.dispatchEvent(new Event('input', { bubbles: true }));
      emailEl.dispatchEvent(new Event('change', { bubbles: true }));
      setNative.call(passEl, userPass);
      passEl.dispatchEvent(new Event('input', { bubbles: true }));
      passEl.dispatchEvent(new Event('change', { bubbles: true }));
      submitBtn.click();
      return true;
    }, email, password);
    assert.equal(submitted, true, 'Could not submit login form');

    const unlocked = await cdp.callFn(async (maxWaitMs) => {
      const deadline = Date.now() + maxWaitMs;
      while (Date.now() < deadline) {
        if (document.querySelector('.layout-root')) {
          return { ok: true };
        }
        const err = document.querySelector('[role="alert"], .auth-error-banner');
        if (err && /denied|failed|error|invalid|unavailable/i.test(err.textContent || '')) {
          return { ok: false, error: (err.textContent || '').trim().slice(0, 200) };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      return { ok: false, error: 'Timed out waiting for authenticated shell (.layout-root)' };
    }, timeoutMs);
    assert.equal(unlocked.ok, true, `Login did not unlock dashboard: ${unlocked.error || ''}`);
    console.log('  [PASS] Authenticated staff dashboard unlocked');

    const routesToInspect = [
      { path: '/pos', marker: '[data-testid="pos-home-view"], .pos-bills-view' },
      { path: '/bookings', marker: '.rd-bookings-page, [data-testid="bookings-view"], .view-container' },
      { path: '/availability', marker: '[data-testid="live-availability-view"], .view-container' },
      { path: '/settings/digital-wallet', marker: '[data-testid="dw-home-view"], [data-testid^="dw-member-card-"]' },
    ];

    for (const route of routesToInspect) {
      const routeOk = await cdp.callFn(async (targetPath, markerSelector, maxWaitMs) => {
        window.history.pushState({}, '', targetPath);
        window.dispatchEvent(new PopStateEvent('popstate'));
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline) {
          if (document.querySelector(markerSelector)) return true;
          await new Promise((r) => setTimeout(r, 150));
        }
        return false;
      }, route.path, route.marker, timeoutMs);
      assert.equal(routeOk, true, `Route did not render cleanly: ${route.path}`);
      console.log(`  [PASS] Read-only route inspection OK: ${route.path}`);
    }

    const rd1Seen = await cdp.eval(`
      return (document.body.innerText || '').includes('RD-000001');
    `);
    assert.equal(rd1Seen, true, 'Expected baseline member card RD-000001 to be readable in Digital Members view');
    console.log('  [PASS] Verified RD-000001 read-only visibility without mutations');

    const signedOut = await cdp.eval(`
      const btn = Array.from(document.querySelectorAll('button')).find((b) =>
        /sign\\s*out/i.test(b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || ''),
      );
      if (!btn) return false;
      btn.click();
      return true;
    `);
    assert.equal(signedOut, true, 'Sign Out button not found');

    const backToLogin = await cdp.eval(`
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (document.querySelector('input[type="email"]')) return true;
        await new Promise((r) => setTimeout(r, 150));
      }
      return false;
    `);
    assert.equal(backToLogin, true, 'Did not return to login screen after Sign Out');
    console.log('  [PASS] Sign Out returned cleanly to login screen');

    assert.equal(cdp.pageErrors.length, 0, `Page errors detected: ${cdp.pageErrors.join('; ')}`);
    assert.equal(cdp.consoleErrors.length, 0, `Console errors detected: ${cdp.consoleErrors.join('; ')}`);
    console.log('\nLive Auth Read-Only Browser Smoke: ALL CHECKS PASSED\n');
  } finally {
    cdp?.close();
    try {
      browserProc?.kill('SIGKILL');
    } catch {
      // ignore
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

run().catch((err) => {
  console.error('[LIVE AUTH SMOKE ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
