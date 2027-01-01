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
console.log('  CI WORKFLOW & CLOUDFLARE PAGES FUNCTIONS BUILD VERIFICATION');
console.log('====================================================================\n');

const workflowPath = path.join(repoRoot, '.github', 'workflows', 'deploy-cloudflare-pages.yml');
const workflowText = fs.readFileSync(workflowPath, 'utf8');

check('1. Workflow has valid YAML indentation (no tabs) and Python yaml.safe_load if available', () => {
  assert.equal(/\t/.test(workflowText), false, 'YAML must not contain tab characters');
  const pyCheck = spawnSync(
    'python',
    ['-c', 'import sys, yaml; yaml.safe_load(open(sys.argv[1], encoding="utf-8"))', workflowPath],
    { encoding: 'utf8' },
  );
  if (pyCheck.status !== 0 && !/No module named 'yaml'/i.test(pyCheck.stderr || '') && pyCheck.error?.code !== 'ENOENT') {
    throw new Error(`YAML parse error: ${pyCheck.stderr || pyCheck.stdout}`);
  }
});

check('2. Workflow separates verify and deploy (needs: verify), pins Node >=24.12.0, and uses npm ci', () => {
  assert.match(workflowText, /^jobs:\s*$/m);
  assert.match(workflowText, /^  verify:\s*$/m);
  assert.match(workflowText, /^  deploy:\s*$[\s\S]*?^    needs:\s*verify\s*$/m);

  const nodeVersions = [...workflowText.matchAll(/node-version:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(nodeVersions.length, 2, 'Expected both verify and deploy jobs to pin node-version');
  for (const ver of nodeVersions) {
    const [maj, min] = ver.split('.').map(Number);
    assert.ok(maj > 24 || (maj === 24 && min >= 12), `Node ${ver} does not satisfy >=24.12.0`);
  }

  assert.match(workflowText, /npm ci --no-audit --no-fund/);
  assert.equal(/\bnpm install\b/.test(workflowText.replace(/#.*$/gm, '')), false, 'Workflow must not use npm install');
});

check('3. Workflow includes lint, TypeScript checks, build, security gate, focused auth tests, and Cloudflare API preflight without leaking secrets', () => {
  assert.match(workflowText, /npm run lint/);
  assert.match(workflowText, /tsc --noEmit -p client\/tsconfig\.node\.json/);
  assert.match(workflowText, /tsc --noEmit -p functions\/tsconfig\.json/);
  assert.match(workflowText, /node scripts\/prepare-ci-db\.mjs/);
  assert.match(workflowText, /node scripts\/security-audit-gate\.mjs/);
  assert.match(workflowText, /node scripts\/test-cloudflare-pages-functions\.mjs/);
  assert.match(workflowText, /firebaseConfigModel\.test\.ts/);
  assert.match(workflowText, /staffRoleService\.test\.ts/);
  assert.match(workflowText, /api\.cloudflare\.com\/client\/v4\/accounts\/.*\/pages\/projects\//);
  assert.match(workflowText, /npx wrangler pages deploy client\/dist[\s\S]*--project-name=rd-dashboard-web[\s\S]*--branch=main[\s\S]*--commit-dirty=false/);
  assert.equal(/echo\s+"\$\{\{?\s*secrets\./i.test(workflowText), false, 'Workflow must never echo secret values');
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
