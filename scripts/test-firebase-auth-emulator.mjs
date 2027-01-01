import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const PROJECT_ID = 'rd-time-management-web';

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

function loadEdgeVerifier() {
  const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
  const esbuild = clientRequire('esbuild');
  const built = esbuild.buildSync({
    entryPoints: [path.join(repoRoot, 'functions', '_lib', 'edgeSession.ts')],
    bundle: true,
    platform: 'neutral',
    mainFields: ['module', 'main'],
    format: 'cjs',
    write: false,
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, clientRequire, mod);
  return mod.exports;
}

function decodeJwtParts(token) {
  const [headerB64, payloadB64, sigB64] = String(token || '').split('.');
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  return { header, payload, signatureSegment: sigB64 || '' };
}

async function runEmulatorChecks() {
  const emuHostPort = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.ok(emuHostPort, 'FIREBASE_AUTH_EMULATOR_HOST must be set inside emulator runner');
  const emuOrigin = `http://${emuHostPort}`;

  const clientRequire = createRequire(path.join(repoRoot, 'client', 'package.json'));
  const serverRequire = createRequire(path.join(repoRoot, 'server', 'package.json'));

  const { initializeApp: initClientApp, deleteApp: deleteClientApp } = clientRequire('firebase/app');
  const {
    getAuth: getClientAuth,
    connectAuthEmulator,
    signInWithEmailAndPassword,
    signOut,
  } = clientRequire('firebase/auth');

  const { initializeApp: initAdminApp, deleteApp: deleteAdminApp } = serverRequire('firebase-admin/app');
  const { getAuth: getAdminAuth } = serverRequire('firebase-admin/auth');

  console.log('\n=== TASK E: FIREBASE AUTH EMULATOR VERIFICATION ===');
  console.log(`  Emulator origin : ${emuOrigin}`);
  console.log(`  Firebase Project: ${PROJECT_ID}`);

  const adminApp = initAdminApp({ projectId: PROJECT_ID }, 'emu-admin-app');
  const adminAuth = getAdminAuth(adminApp);

  const clientApp = initClientApp(
    {
      apiKey: 'fake-emulator-api-key',
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    'emu-client-app',
  );
  const clientAuth = getClientAuth(clientApp);
  connectAuthEmulator(clientAuth, emuOrigin, { disableWarnings: true });

  let passed = 0;
  let failed = 0;
  async function step(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed += 1;
      const details = err && typeof err === 'object'
        ? JSON.stringify({ code: err.code, message: err.message, customData: err.customData, cause: err.cause ? String(err.cause) : undefined })
        : String(err);
      console.error(`  [FAIL] ${name}: ${details}`);
    }
  }

  try {
    const staffEmail = 'emu-staff@rdgamezone.test';
    const staffPass = 'EmulatorOnlyPass!9182';
    const unclaimedEmail = 'emu-unclaimed@rdgamezone.test';
    const unclaimedPass = 'EmulatorOnlyPass!4433';

    const staffRec = await adminAuth.createUser({
      email: staffEmail,
      password: staffPass,
      displayName: 'Emulator Staff',
      emailVerified: true,
    });
    await adminAuth.setCustomUserClaims(staffRec.uid, {
      role: 'authenticated',
      session_ver: '1',
    });

    const unclaimedRec = await adminAuth.createUser({
      email: unclaimedEmail,
      password: unclaimedPass,
      displayName: 'Unclaimed User',
      emailVerified: true,
    });

    let emuIdToken = '';

    await step('1. Real firebase@13.5.1 SDK rejects invalid password against Auth Emulator', async () => {
      await assert.rejects(
        () => signInWithEmailAndPassword(clientAuth, staffEmail, 'WrongPassword!000'),
        (err) => err && typeof err.code === 'string' && /auth\/(invalid-credential|wrong-password)/.test(err.code),
      );
    });

    await step('2. Valid staff signInWithEmailAndPassword issues real ID token verified by firebase-admin@14.7.0', async () => {
      const cred = await signInWithEmailAndPassword(clientAuth, staffEmail, staffPass);
      assert.equal(cred.user.uid, staffRec.uid);
      assert.equal(cred.user.isAnonymous, false);

      emuIdToken = await cred.user.getIdToken(true);
      const tokenRes = await cred.user.getIdTokenResult(true);
      const decoded = decodeJwtParts(emuIdToken);
      const adminDecoded = await adminAuth.verifyIdToken(emuIdToken, true);

      assert.equal(decoded.header.alg, 'none', 'Emulator JWT expected to use alg=none');
      assert.equal(decoded.payload.iss, `https://securetoken.google.com/${PROJECT_ID}`);
      assert.equal(decoded.payload.aud, PROJECT_ID);
      assert.equal(adminDecoded.uid, staffRec.uid);
      assert.equal(tokenRes.claims.role, 'authenticated');
      assert.equal(tokenRes.claims.session_ver, '1');
      assert.equal(decoded.payload.firebase?.sign_in_provider, 'password');
      assert.equal(typeof decoded.payload.auth_time, 'number');
    });

    await step('3. Custom-claim rotation (session_ver 1 -> 2) & token revocation via firebase-admin work end-to-end', async () => {
      await adminAuth.setCustomUserClaims(staffRec.uid, {
        role: 'authenticated',
        session_ver: '2',
      });

      const user = clientAuth.currentUser;
      assert.ok(user, 'Expected signed-in Firebase user');
      const refreshedToken = await user.getIdToken(true);
      const refreshedRes = await user.getIdTokenResult(true);
      assert.notEqual(refreshedToken, emuIdToken);
      assert.equal(refreshedRes.claims.role, 'authenticated');
      assert.equal(refreshedRes.claims.session_ver, '2');

      const preRevokeToken = refreshedToken;
      // Firebase tokensValidAfterTime has 1-second resolution; advance past the token's `iat` second deterministically
      await new Promise((resolve) => setTimeout(resolve, 1150));
      await adminAuth.revokeRefreshTokens(staffRec.uid);
      await assert.rejects(
        () => adminAuth.verifyIdToken(preRevokeToken, true),
        (err) => err && (err.code === 'auth/id-token-revoked' || /revoked/i.test(String(err.message))),
      );
      emuIdToken = preRevokeToken;
    });

    await step('4. Production Edge verifier fail-closes on unsigned Firebase Auth Emulator JWT', async () => {
      const { verifyFirebaseJwtEdge } = loadEdgeVerifier();
      const verifyResult = await verifyFirebaseJwtEdge(
        emuIdToken,
        PROJECT_ID,
        `${emuOrigin}/nonexistent-jwks`,
      );
      assert.equal(verifyResult.ok, false, 'Edge RS256 verifier must NEVER accept unsigned emulator tokens');
    });

    await step('5. User without role=authenticated custom claim fails DashboardAccessGate claim check & signOut clears session', async () => {
      await signOut(clientAuth);
      assert.equal(clientAuth.currentUser, null);

      const unclaimedApp = initClientApp(
        {
          apiKey: 'fake-emulator-api-key',
          authDomain: `${PROJECT_ID}.firebaseapp.com`,
          projectId: PROJECT_ID,
        },
        'emu-unclaimed-client-app',
      );
      const unclaimedAuth = getClientAuth(unclaimedApp);
      connectAuthEmulator(unclaimedAuth, emuOrigin, { disableWarnings: true });

      try {
        let cred;
        try {
          cred = await signInWithEmailAndPassword(unclaimedAuth, unclaimedEmail, unclaimedPass);
        } catch (err) {
          if (err && typeof err === 'object' && err.code === 'auth/network-request-failed') {
            await new Promise((r) => setTimeout(r, 150));
            cred = await signInWithEmailAndPassword(unclaimedAuth, unclaimedEmail, unclaimedPass);
          } else {
            throw err;
          }
        }
        assert.equal(cred.user.uid, unclaimedRec.uid);
        const tokenResult = await cred.user.getIdTokenResult(true);
        assert.notEqual(tokenResult.claims.role, 'authenticated', 'Unclaimed user must not possess role=authenticated');

        await signOut(unclaimedAuth);
        assert.equal(unclaimedAuth.currentUser, null);
      } finally {
        await deleteClientApp(unclaimedApp).catch(() => undefined);
      }
    });
  } finally {
    await signOut(clientAuth).catch(() => undefined);
    await deleteClientApp(clientApp).catch(() => undefined);
    await deleteAdminApp(adminApp).catch(() => undefined);
  }

  console.log(`\nSummary (Firebase Auth Emulator Verification): ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

async function main() {
  if (process.argv.includes('--inside-emulator') && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    await runEmulatorChecks();
    return;
  }

  const authPort = await getFreePort();
  const hubPort = await getFreePort();
  const loggingPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-fb-emu-'));
  const fbConfigPath = path.join(tmpDir, 'firebase.json');

  fs.writeFileSync(
    fbConfigPath,
    JSON.stringify({
      emulators: {
        auth: { host: '127.0.0.1', port: authPort },
        hub: { host: '127.0.0.1', port: hubPort },
        logging: { host: '127.0.0.1', port: loggingPort },
      },
    }),
  );

  try {
    const entryShimPath = path.join(tmpDir, 'run-emu.mjs');
    fs.writeFileSync(
      entryShimPath,
      `process.argv.push('--inside-emulator');\nawait import(${JSON.stringify(pathToFileURL(__filename).href)});\n`,
    );
    const isWin = process.platform === 'win32';
    const cmdShimPath = path.join(tmpDir, isWin ? 'run-emu.cmd' : 'run-emu.sh');
    fs.writeFileSync(
      cmdShimPath,
      isWin ? `@echo off\r\n"${process.execPath}" "${entryShimPath}"\r\n` : `#!/bin/sh\n"${process.execPath}" "${entryShimPath}"\n`,
      { mode: 0o755 },
    );
    const cmd = isWin ? 'cmd.exe' : 'firebase';
    const args = isWin
      ? ['/d', '/c', 'firebase', 'emulators:exec', '--only', 'auth', '--project', PROJECT_ID, 'run-emu.cmd']
      : ['emulators:exec', '--only', 'auth', '--project', PROJECT_ID, './run-emu.sh'];

    const res = spawnSync(cmd, args, {
      cwd: tmpDir,
      env: process.env,
      stdio: 'inherit',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      process.exit(res.status ?? 1);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[FIREBASE AUTH EMULATOR TEST ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
