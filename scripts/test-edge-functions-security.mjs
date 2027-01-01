#!/usr/bin/env node
/**
 * RD TIME DASHBOARD — Local Edge Function Security & Contract Validation
 *
 * Compiles and executes:
 *   - supabase/functions/auto-start-bookings/index.ts
 *   - supabase/functions/google-sheets-backup/index.ts
 * in an isolated Node ESM harness with an ephemeral Deno shim and mock fetch.
 * Verifies:
 *   - constantTimeEquals() timing-safe secret comparison (empty secret fail-closed, length mismatch)
 *   - POST-only enforcement (GET / PUT / DELETE -> 405)
 *   - Unauthorized POST -> 401
 *   - Exact compatibility with pg_cron header `x-rd-job-secret` (`rd_trigger_scheduled_edge_jobs()`)
 *   - Compatibility with `Authorization: Bearer <secret>`
 *   - Zero sensitive secret / private key leakage in responses or console logs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
const esbuild = clientRequire('esbuild');

let passed = 0;
let failed = 0;

async function runCheck(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} -> ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  SUPABASE EDGE FUNCTIONS SECURITY & CRON COMPATIBILITY VALIDATION');
console.log('====================================================================\n');

const autoStartSrc = path.join(repoRoot, 'supabase', 'functions', 'auto-start-bookings', 'index.ts');
const sheetsBackupSrc = path.join(repoRoot, 'supabase', 'functions', 'google-sheets-backup', 'index.ts');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-edge-fn-sec-'));
const origFetch = globalThis.fetch;
const origConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
};

try {
  await runCheck('1. Static security & contract checks on auto-start-bookings & google-sheets-backup', () => {
    for (const [slug, file] of [
      ['auto-start-bookings', autoStartSrc],
      ['google-sheets-backup', sheetsBackupSrc],
    ]) {
      const code = fs.readFileSync(file, 'utf8');
      assert.match(code, /function constantTimeEquals\(a: string, b: string\): boolean/, `${slug} missing constantTimeEquals`);
      assert.match(code, /return constantTimeEquals\(provided, expected\);/, `${slug} must authorize via constantTimeEquals`);
      assert.doesNotMatch(code, /return provided === expected;/, `${slug} still contains unsafe === secret check`);
      assert.match(code, /if \(request\.method !== 'POST'\) return json\(\{ error: 'Method not allowed\.' \}, 405\);/, `${slug} missing POST-only 405 guard`);
      assert.match(code, /if \(!isAuthorizedJob\(request\)\) return json\(\{ error: 'Unauthorized scheduler request\.' \}, 401\);/, `${slug} missing 401 auth guard`);
      assert.doesNotMatch(code, /console\.(log|info|warn|error)\(/, `${slug} must not log request/secret telemetry via console`);
    }
  });

  const sharedEnv = new Map();
  let registeredHandler = null;
  globalThis.Deno = {
    env: {
      get(k) {
        return sharedEnv.get(k);
      },
    },
    serve(handler) {
      registeredHandler = handler;
    },
  };

  async function compileHandler(entryPath, tmpDir, slug) {
    registeredHandler = null;
    const supabaseShimPath = path.join(tmpDir, `${slug}-supabase-shim.mjs`);
    const joseShimPath = path.join(tmpDir, `${slug}-jose-shim.mjs`);
    fs.writeFileSync(
      supabaseShimPath,
      `
export function createClient(url, key) {
  return {
    async rpc(fnName, params = {}) {
      const res = await globalThis.__mockEdgeDbRpc(url, key, fnName, params);
      return res;
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
      };
    },
  };
}
`.trim(),
      'utf8',
    );
    fs.writeFileSync(
      joseShimPath,
      `
export async function importPKCS8() { return { type: 'mock-key' }; }
export class SignJWT {
  setProtectedHeader() { return this; }
  setIssuer() { return this; }
  setAudience() { return this; }
  setIssuedAt() { return this; }
  setExpirationTime() { return this; }
  async sign() { return 'mock.jwt.assertion'; }
}
`.trim(),
      'utf8',
    );

    const outFile = path.join(tmpDir, `${slug}.mjs`);
    await esbuild.build({
      entryPoints: [entryPath],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      plugins: [
        {
          name: 'rd-deno-npm-shims',
          setup(build) {
            build.onResolve({ filter: /^npm:@supabase\/supabase-js/ }, () => ({ path: supabaseShimPath }));
            build.onResolve({ filter: /^npm:jose/ }, () => ({ path: joseShimPath }));
          },
        },
      ],
    });

    await import(pathToFileURL(outFile).href);
    assert.equal(typeof registeredHandler, 'function', `Expected Deno.serve handler for ${slug}`);
    return {
      handler: registeredHandler,
      setEnv(obj) {
        sharedEnv.clear();
        for (const [k, v] of Object.entries(obj)) {
          sharedEnv.set(k, v);
        }
      },
    };
  }

  const autoStartMod = await compileHandler(autoStartSrc, tmpDir, 'auto-start-bookings');
  const sheetsBackupMod = await compileHandler(sheetsBackupSrc, tmpDir, 'google-sheets-backup');

  const testSecret = 'test_edge_job_secret_9f3c2d8a7b6e1044';
  const testServiceRole = 'sb_secret_test_only_do_not_leak_998877';
  const testPrivateKey = '-----BEGIN PRIVATE KEY-----\\nTEST_PRIVATE_KEY_DO_NOT_LEAK\\n-----END PRIVATE KEY-----';

  await runCheck('2. auto-start-bookings rejects GET/PUT with 405 & missing/wrong/length-mismatched secrets with 401 (including empty env secret)', async () => {
    const rpcCalls = [];
    globalThis.__mockEdgeDbRpc = async (_u, _k, fnName) => {
      rpcCalls.push(fnName);
      return { data: { started: 2 }, error: null };
    };

    autoStartMod.setEnv({
      EDGE_JOB_SECRET: '',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: testServiceRole,
    });
    const emptySecretRes = await autoStartMod.handler(new Request('https://fn.test/auto-start-bookings', {
      method: 'POST',
      headers: { 'x-rd-job-secret': '' },
    }));
    assert.equal(emptySecretRes.status, 401);

    autoStartMod.setEnv({
      EDGE_JOB_SECRET: testSecret,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: testServiceRole,
    });
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const r = await autoStartMod.handler(new Request('https://fn.test/auto-start-bookings', { method }));
      assert.equal(r.status, 405, `Expected 405 for ${method}`);
    }
    for (const hdrs of [
      {},
      { 'x-rd-job-secret': testSecret.slice(0, 12) },
      { 'x-rd-job-secret': `${testSecret}x` },
      { authorization: `Bearer wrong-secret` },
    ]) {
      const r = await autoStartMod.handler(new Request('https://fn.test/auto-start-bookings', {
        method: 'POST',
        headers: hdrs,
      }));
      assert.equal(r.status, 401);
    }
    assert.equal(rpcCalls.length, 0);
  });

  await runCheck('3. auto-start-bookings accepts pg_cron x-rd-job-secret header & Bearer header via constantTimeEquals', async () => {
    const rpcCalls = [];
    globalThis.__mockEdgeDbRpc = async (_u, key, fnName) => {
      assert.equal(key, testServiceRole);
      rpcCalls.push(fnName);
      return { data: { started: 1 }, error: null };
    };
    autoStartMod.setEnv({
      EDGE_JOB_SECRET: testSecret,
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: testServiceRole,
    });

    const cronReq = new Request('https://fn.test/auto-start-bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-rd-job-secret': testSecret },
      body: '{}',
    });
    const r1 = await autoStartMod.handler(cronReq);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.ok, true);
    assert.deepEqual(rpcCalls, ['rd_auto_start_due_bookings']);

    const bearerReq = new Request('https://fn.test/auto-start-bookings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${testSecret}` },
    });
    const r2 = await autoStartMod.handler(bearerReq);
    assert.equal(r2.status, 200);
  });

  await runCheck('4. google-sheets-backup enforces 405/401, supports x-rd-job-secret, and omits Sheets errors without leaking secrets or logging telemetry', async () => {
    const capturedLogs = [];
    console.log = (...a) => capturedLogs.push(a.join(' '));
    console.info = (...a) => capturedLogs.push(a.join(' '));
    console.warn = (...a) => capturedLogs.push(a.join(' '));
    console.error = (...a) => capturedLogs.push(a.join(' '));

    try {
      const getRes = await sheetsBackupMod.handler(new Request('https://fn.test/google-sheets-backup', { method: 'GET' }));
      assert.equal(getRes.status, 405);

      sheetsBackupMod.setEnv({
        EDGE_JOB_SECRET: testSecret,
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: testServiceRole,
      });
      const unauthRes = await sheetsBackupMod.handler(new Request('https://fn.test/google-sheets-backup', {
        method: 'POST',
        headers: { 'x-rd-job-secret': 'wrong-secret' },
      }));
      assert.equal(unauthRes.status, 401);

      const rpcHistory = [];
      globalThis.__mockEdgeDbRpc = async (_u, _k, fnName, params) => {
        rpcHistory.push({ fnName, params });
        if (fnName === 'rd_claim_backup_events') {
          return {
            data: [{
              backup_event_id: 'bkp_evt_1',
              entity_id: 'ses_1',
              entity_type: 'SESSION',
              event_type: 'SESSION_STARTED',
              event_at: '2027-01-01T12:00:00Z',
              event_payload: {},
              created_at: '2027-01-01T12:00:00Z',
            }],
            error: null,
          };
        }
        return { data: null, error: null };
      };

      // Simulate missing Google Sheets creds cleanly leaving queue intact
      const noCredsRes = await sheetsBackupMod.handler(new Request('https://fn.test/google-sheets-backup', {
        method: 'POST',
        headers: { 'x-rd-job-secret': testSecret },
      }));
      assert.equal(noCredsRes.status, 200);
      assert.equal((await noCredsRes.json()).configured, false);

      // Simulate Google OAuth failure & verify secret-free 502 error handling + zero console leaks
      sheetsBackupMod.setEnv({
        EDGE_JOB_SECRET: testSecret,
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: testServiceRole,
        GOOGLE_SHEETS_SPREADSHEET_ID: 'sheet-id-test',
        GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL: 'sheets-test@example.iam.gserviceaccount.com',
        GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY: testPrivateKey,
      });
      globalThis.fetch = async () => new Response('invalid_grant', { status: 400 });

      const errRes = await sheetsBackupMod.handler(new Request('https://fn.test/google-sheets-backup', {
        method: 'POST',
        headers: { 'x-rd-job-secret': testSecret },
      }));
      assert.equal(errRes.status, 502);
      const errBody = await errRes.text();
      assert.equal(errBody.includes(testSecret), false);
      assert.equal(errBody.includes(testServiceRole), false);
      assert.equal(errBody.includes('TEST_PRIVATE_KEY_DO_NOT_LEAK'), false);
      assert.equal(capturedLogs.length, 0, `Expected zero console telemetry logs from Edge handler, saw: ${capturedLogs.join('; ')}`);
      assert.ok(rpcHistory.some((r) => r.fnName === 'rd_complete_backup_event' && r.params.p_succeeded === false));
    } finally {
      globalThis.fetch = origFetch;
      console.log = origConsole.log;
      console.info = origConsole.info;
      console.warn = origConsole.warn;
      console.error = origConsole.error;
    }
  });
} finally {
  delete globalThis.Deno;
  delete globalThis.__mockEdgeDbRpc;
  globalThis.fetch = origFetch;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}

console.log('\n--------------------------------------------------------------------');
console.log(`Edge Functions Security & Cron QA: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');
if (failed > 0) process.exit(1);
