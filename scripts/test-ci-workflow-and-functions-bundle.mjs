#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} -> ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  MANUAL RELEASE POLICY & CLOUDFLARE PAGES FUNCTIONS BUILD VERIFICATION');
console.log('====================================================================\n');

const workflowsDir = path.join(repoRoot, '.github', 'workflows');
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

check('1. Automated GitHub Actions CI/CD workflows are removed (manual Wrangler deployment policy)', () => {
  if (fs.existsSync(workflowsDir)) {
    const entries = fs.readdirSync(workflowsDir).filter((name) => /\.(ya?ml)$/i.test(name));
    assert.deepEqual(entries, [], `Expected no CI/CD workflow YAML files, found: ${entries.join(', ')}`);
  }
});

check('2. Project metadata and manual build scripts keep safe Node engine & separation of client/dist vs functions/', () => {
  assert.ok(typeof rootPkg.scripts?.lint === 'string' && rootPkg.scripts.lint.length > 0, 'Missing npm run lint script');
  assert.ok(typeof rootPkg.scripts?.build === 'string' && rootPkg.scripts.build.length > 0, 'Missing npm run build script');
  assert.ok(typeof rootPkg.scripts?.test === 'string' && rootPkg.scripts.test.length > 0, 'Missing npm test script');
  const majorNode = Number(process.versions.node.split('.')[0]);
  assert.ok(majorNode >= 20, `Expected Node >= 20, running ${process.versions.node}`);
});

check('3. Required security gate, Pages Functions test suites, and frontend auth unit suites are present', () => {
  const requiredPaths = [
    'scripts/security-audit-gate.mjs',
    'scripts/test-cloudflare-pages-functions.mjs',
    'client/src/services/firebaseConfigModel.test.ts',
    'client/src/services/staffRoleService.test.ts',
    'client/tsconfig.node.json',
    'functions/tsconfig.json',
  ];
  for (const rel of requiredPaths) {
    assert.ok(fs.existsSync(path.join(repoRoot, rel)), `Missing required verification file: ${rel}`);
  }
});

check('4. Root functions/ directory compiles cleanly with wrangler pages functions build and registers all 7 required /api routes', () => {
  const functionsDir = path.join(repoRoot, 'functions');
  const distDir = path.join(repoRoot, 'client', 'dist');
  assert.ok(fs.existsSync(functionsDir), 'Repository root functions/ directory must exist');
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'client/dist/index.html must exist');
  assert.equal(fs.existsSync(path.join(distDir, 'functions')), false, 'functions/ must NOT be placed inside client/dist');

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cf-fn-verify-'));
  try {
    const wranglerCli = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    const routesPath = path.join(tmpOut, '_routes.json');
    const workerOutDir = path.join(tmpOut, 'worker');
    execFileSync(
      process.execPath,
      [
        wranglerCli,
        'pages',
        'functions',
        'build',
        'functions',
        '--build-output-directory=client/dist',
        `--output-routes-path=${routesPath}`,
        `--outdir=${workerOutDir}`,
        '--compatibility-date=2026-09-15',
      ],
      { cwd: repoRoot, stdio: 'pipe' },
    );

    const routes = JSON.parse(fs.readFileSync(routesPath, 'utf8'));
    const include = Array.isArray(routes.include) ? routes.include : [];
    const requiredRoutes = [
      '/api/auth/role',
      '/api/auth/release-invalidate',
      '/api/admin/staff-access',
      '/api/health',
      '/api/ready',
      '/api/auth/session/check',
      '/api/auth/session/takeover',
      '/api/auth/session/heartbeat',
      '/api/auth/session/signout',
    ];
    for (const r of requiredRoutes) {
      assert.ok(include.includes(r), `Missing registered Pages Function route: ${r}`);
    }
    const workerStats = fs.statSync(path.join(workerOutDir, 'index.js'));
    assert.ok(workerStats.size > 1000, 'Compiled Pages Functions worker bundle unexpectedly small');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

console.log(`\nSummary (CI Workflow & Pages Functions Build Verification): ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
