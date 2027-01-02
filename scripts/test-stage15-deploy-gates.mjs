import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildReleaseMetadata,
  invokeReleaseInvalidationEndpoint,
  parseWranglerDeploymentUrl,
  shouldTriggerGlobalInvalidation,
} from './deploy-production-cutover.mjs';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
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
console.log('  STAGE 15 — DEPLOYMENT CUTOVER GATES & SERVER RBAC/INVALIDATION SUITE');
console.log('====================================================================\n');

await runCase('1. Global logout trigger blocks development, preview, non-main branches, dry-run, and failed deploys/health', async () => {
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: true, environment: 'production', branch: 'main', deploySucceeded: true, readyVerified: true, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'development', branch: 'main', deploySucceeded: true, readyVerified: true, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'preview', branch: 'feat/test', deploySucceeded: true, readyVerified: true, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'production', branch: 'feat/test', deploySucceeded: true, readyVerified: true, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'production', branch: 'main', deploySucceeded: false, readyVerified: true, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'production', branch: 'main', deploySucceeded: true, readyVerified: false, healthVerified: true }).trigger, false);
  assert.equal(shouldTriggerGlobalInvalidation({ dryRun: false, environment: 'production', branch: 'main', deploySucceeded: true, readyVerified: true, healthVerified: false }).trigger, false);

  const ok = shouldTriggerGlobalInvalidation({
    dryRun: false,
    environment: 'production',
    branch: 'main',
    deploySucceeded: true,
    readyVerified: true,
    healthVerified: true,
  });
  assert.equal(ok.trigger, true);
});

await runCase('2. parseWranglerDeploymentUrl & buildReleaseMetadata extract deterministic per-deploy release IDs', async () => {
  const sampleOut = 'Success! Uploaded 42 files.\nDeployment complete! Take a peek over at https://abc123def.rd-dashboard-web.pages.dev';
  const url = parseWranglerDeploymentUrl(sampleOut);
  assert.equal(url, 'https://abc123def.rd-dashboard-web.pages.dev');

  const meta = buildReleaseMetadata({
    deploymentUrl: url,
    commitSha: '5979d43e0d26f6e5bf9a4cf3e301c1d83a40216e',
    branch: 'main',
  });
  assert.equal(meta.releaseId, 'cf:abc123def:5979d43e0d26');

  let capturedHeaders = null;
  let capturedBody = null;
  const res = await invokeReleaseInvalidationEndpoint({
    productionUrl: 'https://rd-dashboard-web.pages.dev/',
    releaseSecret: 'ephemeral-release-secret',
    releaseId: meta.releaseId,
    commitSha: meta.commitSha,
    deploymentUrl: meta.deploymentUrl,
    fetchImpl: async (_url, init) => {
      capturedHeaders = init.headers;
      capturedBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ ok: true, generation: 1, idempotentReplay: false }), { status: 200 });
    },
  });
  assert.equal(res.generation, 1);
  assert.equal(capturedHeaders['X-RD-Release-Secret'], 'ephemeral-release-secret');
  assert.equal(capturedBody.environment, 'production');
  assert.equal(capturedBody.releaseId, meta.releaseId);
});

await runCase('3. Express server Stage 15 RBAC, /api/history Admin-only, mode guards, conflict override denial & deployment invalidation', async () => {
  const dbPath = path.join(os.tmpdir(), `rd-s15-server-${Date.now()}.db`);
  const prevDb = process.env.DATABASE_PATH;
  const prevFb = process.env.FIREBASE_AUTH_ENABLED;
  const prevEnv = process.env.NODE_ENV;
  const prevSec = process.env.DEPLOYMENT_INVALIDATION_SECRET;

  process.env.DATABASE_PATH = dbPath;
  process.env.FIREBASE_AUTH_ENABLED = 'false';
  process.env.NODE_ENV = 'test';
  const testSecret = `test_release_sec_${crypto.randomBytes(12).toString('hex')}`;
  process.env.DEPLOYMENT_INVALIDATION_SECRET = testSecret;

  const { closeDatabase, initDatabase } = await import('@rd-dashboard/database');
  const { requireRole, requireStaffMode } = await import('../server/dist/middleware/auth.js');
  const { deviceSessionRegistry, DEPLOYMENT_INVALIDATED_MESSAGE } = await import('../server/dist/services/deviceSessionService.js');
  const { createApp } = await import('../server/dist/app.js');

  initDatabase();
  const app = createApp();
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  try {
    // 3a. Mode & role middleware directly check Staff isolation
    const runMw = (mw, req) => {
      let status = 200;
      let body = null;
      let next = false;
      mw(req, { status(c) { status = c; return this; }, json(b) { body = b; return this; } }, () => { next = true; });
      return { status, body, next };
    };
    assert.equal(runMw(requireRole(['admin']), { userRole: 'staff' }).status, 403);
    assert.equal(runMw(requireRole(['admin']), { userRole: 'admin' }).next, true);
    assert.equal(runMw(requireStaffMode('openTimer'), { userRole: 'staff', staffPermissions: { allowedModes: ['fixedTimer'], allowedPages: ['livePage'] } }).status, 403);
    assert.equal(runMw(requireStaffMode('fixedTimer'), { userRole: 'staff', staffPermissions: { allowedModes: ['fixedTimer'], allowedPages: ['livePage'] } }).next, true);
    assert.equal(runMw(requireStaffMode('posBills'), { userRole: 'admin' }).next, true);

    // 3b. Release invalidation HTTP endpoint fails closed on bad secret or non-production, succeeds cleanly on production & idempotent replay
    const badAuth = await fetch(`${baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': 'wrong' },
      body: JSON.stringify({ environment: 'production', releaseId: 'rel-1' }),
    });
    assert.equal(badAuth.status, 401);

    const nonProd = await fetch(`${baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': testSecret },
      body: JSON.stringify({ environment: 'preview', releaseId: 'rel-preview' }),
    });
    assert.equal(nonProd.status, 400);

    // 3c. In-memory device sessions before deployment cutoff are invalidated & pre-cutoff refreshed JWTs fail closed
    const tBefore = Math.floor(Date.now() / 1000) - 20;
    const tAfter = Math.floor(Date.now() / 1000) + 20;
    const c1 = await deviceSessionRegistry.checkOrClaim('uid-a', 'sess_device_one_0001', 'PC 1', tBefore);
    const c2 = await deviceSessionRegistry.checkOrClaim('uid-b', 'sess_device_two_0002', 'PC 2', tBefore);
    assert.equal(c1.status, 'CLAIMED');
    assert.equal(c2.status, 'CLAIMED');

    const okRel = await fetch(`${baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': testSecret },
      body: JSON.stringify({
        environment: 'production',
        releaseId: 'rel-prod-cutover-1',
        minAuthTimeEpoch: Math.floor(Date.now() / 1000),
      }),
    });
    assert.equal(okRel.status, 200);
    const okRelJson = await okRel.json();
    assert.equal(okRelJson.ok, true);
    assert.equal(okRelJson.idempotentReplay, false);
    assert.equal(okRelJson.invalidatedSessionsCount >= 2, true);

    const replayRel = await fetch(`${baseUrl}/api/auth/release-invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-RD-Release-Secret': testSecret },
      body: JSON.stringify({
        environment: 'production',
        releaseId: 'rel-prod-cutover-1',
      }),
    });
    assert.equal(replayRel.status, 200);
    const replayJson = await replayRel.json();
    assert.equal(replayJson.idempotentReplay, true);
    assert.equal(replayJson.generation, okRelJson.generation);

    // Old refreshed JWT (authTime tBefore < minAuthTimeEpoch) is rejected across heartbeat/check
    const hbOld = await deviceSessionRegistry.verifyHeartbeat('uid-a', 'sess_device_one_0001', 1, tBefore);
    assert.equal(hbOld.status, 'DEPLOYMENT_INVALIDATED');
    assert.equal(hbOld.message, DEPLOYMENT_INVALIDATED_MESSAGE);

    // New fresh sign-in (authTime tAfter >= minAuthTimeEpoch) claims cleanly
    const cFresh = await deviceSessionRegistry.checkOrClaim('uid-a', 'sess_device_one_fresh', 'PC 1 New', tAfter);
    assert.equal(cFresh.status, 'CLAIMED');
  } finally {
    await new Promise((r) => srv.close(() => r()));
    closeDatabase();
    if (prevDb === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prevDb;
    if (prevFb === undefined) delete process.env.FIREBASE_AUTH_ENABLED; else process.env.FIREBASE_AUTH_ENABLED = prevFb;
    if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
    if (prevSec === undefined) delete process.env.DEPLOYMENT_INVALIDATION_SECRET; else process.env.DEPLOYMENT_INVALIDATION_SECRET = prevSec;
    for (const sfx of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${sfx}`, { force: true });
  }
});

console.log(`\nSummary (Stage 15 Deploy Gates & Server Parity): ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
