import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateStagingIsolation,
  extractSupabaseRefFromDbUrl,
  extractSupabaseRefFromHttpUrl,
  PRODUCTION_FIREBASE_PROJECT_ID,
  PRODUCTION_SUPABASE_PROJECT_REF,
} from './verify-staging-isolation.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
    failed += 1;
  }
}

function buildValidStagingEnv(overrides = {}) {
  const ref = overrides.STAGING_SUPABASE_PROJECT_REF ?? 'stagingprojref123456';
  const fb = overrides.STAGING_FIREBASE_PROJECT_ID ?? 'rd-time-dashboard-staging';
  return {
    STAGING_SUPABASE_PROJECT_REF: ref,
    STAGING_SUPABASE_URL: `https://${ref}.supabase.co/rest/v1/`,
    VITE_SUPABASE_URL: `https://${ref}.supabase.co/rest/v1/`,
    STAGING_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_staging_distinct_token',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_staging_distinct_token',
    STAGING_SUPABASE_SECRET_KEY: 'sb_secret_staging_distinct_token',
    STAGING_SUPABASE_DB_URL: `postgresql://postgres.${ref}:SuperSecretStagingPw99@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`,
    STAGING_FIREBASE_PROJECT_ID: fb,
    VITE_FIREBASE_PROJECT_ID: fb,
    STAGING_FIREBASE_API_KEY: 'AIzaSyDistinctStagingApiKeyOnly',
    VITE_FIREBASE_API_KEY: 'AIzaSyDistinctStagingApiKeyOnly',
    STAGING_FIREBASE_AUTH_DOMAIN: `${fb}.firebaseapp.com`,
    VITE_FIREBASE_AUTH_DOMAIN: `${fb}.firebaseapp.com`,
    STAGING_FIREBASE_EXPECTED_ISSUER: `https://securetoken.google.com/${fb}`,
    STAGING_FIREBASE_EXPECTED_AUDIENCE: fb,
    VITE_FIREBASE_STORAGE_BUCKET: `${fb}.firebasestorage.app`,
    VITE_FIREBASE_MESSAGING_SENDER_ID: '998877665544',
    VITE_FIREBASE_APP_ID: '1:998877665544:web:stagingapp001',
    STAGING_EDGE_FUNCTION_BASE_URL: 'disabled',
    STAGING_EDGE_JOB_SECRET: 'staging_only_edge_secret_distinct',
    STAGING_GOOGLE_SHEETS_ENABLED: 'false',
    ...overrides,
  };
}

function buildDistinctProdEnv(overrides = {}) {
  return {
    VITE_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co/rest/v1/`,
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_prod_distinct_token',
    SUPABASE_SECRET_KEY: 'sb_secret_prod_distinct_token',
    SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.prodservicerole',
    VITE_FIREBASE_API_KEY: 'AIzaSyProdApiKeyDistinct',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '112233445566',
    VITE_FIREBASE_APP_ID: '1:112233445566:web:prodapp001',
    EDGE_JOB_SECRET: 'prod_edge_secret_distinct',
    GOOGLE_SHEETS_SPREADSHEET_ID: 'prod-sheet-id-001',
    ...overrides,
  };
}

const noTempRef = path.join(rootDir, 'nonexistent-temp-ref');
const noTempPooler = path.join(rootDir, 'nonexistent-temp-pooler');

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 9A STAGING GATE & SQL SAFETY TESTS');
console.log('====================================================================\n');

// ---------------------------------------------------------------------------
// 1. All 10 Required Fail-Closed Isolation Gate Tests (Phase 9A §8)
// ---------------------------------------------------------------------------
runTest('01. Valid staging configuration passes all 12 checks with zero secret leakage', () => {
  const res = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv(),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res.ok, true, `Unexpected failures: ${res.errors.join('; ')}`);
  assert.equal(res.checks.length, 12);
  const serialized = JSON.stringify(res);
  for (const secretFragment of [
    'SuperSecretStagingPw99',
    'sb_secret_staging',
    'sb_publishable_staging',
    'AIzaSyDistinctStagingApiKeyOnly',
    'staging_only_edge_secret_distinct',
    'stagingprojref123456',
  ]) {
    assert.equal(serialized.includes(secretFragment), false, `Secret/unmasked value leaked: ${secretFragment}`);
  }
});

runTest('02. Production Supabase project reference is rejected (fail-closed)', () => {
  const res = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_SUPABASE_PROJECT_REF: PRODUCTION_SUPABASE_PROJECT_REF,
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /production/i.test(e)));
});

runTest('03. Production Firebase project and issuer/audience are rejected', () => {
  const res = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_FIREBASE_PROJECT_ID: PRODUCTION_FIREBASE_PROJECT_ID,
      VITE_FIREBASE_PROJECT_ID: PRODUCTION_FIREBASE_PROJECT_ID,
      STAGING_FIREBASE_AUTH_DOMAIN: `${PRODUCTION_FIREBASE_PROJECT_ID}.firebaseapp.com`,
      VITE_FIREBASE_AUTH_DOMAIN: `${PRODUCTION_FIREBASE_PROJECT_ID}.firebaseapp.com`,
      STAGING_FIREBASE_EXPECTED_ISSUER: `https://securetoken.google.com/${PRODUCTION_FIREBASE_PROJECT_ID}`,
      STAGING_FIREBASE_EXPECTED_AUDIENCE: PRODUCTION_FIREBASE_PROJECT_ID,
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /Firebase/i.test(e)));
});

runTest('04. URL / project-reference mismatch is rejected (STAGING vs VITE vs REF)', () => {
  const res1 = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_SUPABASE_URL: 'https://otherref1234567890.supabase.co',
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res1.ok, false);
  assert.ok(res1.errors.some((e) => /URL/i.test(e)));

  const res2 = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      VITE_SUPABASE_URL: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co/rest/v1/`,
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res2.ok, false);
  assert.ok(res2.errors.some((e) => /production/i.test(e)));
});

runTest('05. Missing or placeholder database URL is rejected', () => {
  const resMissing = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({ STAGING_SUPABASE_DB_URL: '' }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resMissing.ok, false);
  assert.ok(resMissing.errors.some((e) => /database host/i.test(e)));

  const resPlaceholder = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_SUPABASE_DB_URL: 'postgresql://postgres.stagingprojref123456:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres',
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resPlaceholder.ok, false);
  assert.ok(resPlaceholder.errors.some((e) => /placeholder/i.test(e)));
});

runTest('06. Missing Firebase configuration or inconsistent issuer/audience is rejected', () => {
  const res = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_FIREBASE_EXPECTED_ISSUER: 'https://securetoken.google.com/wrong-fb-project',
      STAGING_FIREBASE_API_KEY: '',
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /issuer\/audience/i.test(e)));
  assert.ok(res.errors.some((e) => /Missing or placeholder/i.test(e)));
});

runTest('07. Missing staging keys and missing .env.staging fail closed', () => {
  const resKeys = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_SUPABASE_PUBLISHABLE_KEY: '',
      STAGING_SUPABASE_SECRET_KEY: '',
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resKeys.ok, false);
  assert.ok(resKeys.errors.some((e) => /STAGING_SUPABASE_SECRET_KEY/i.test(e)));

  const resMissingFile = evaluateStagingIsolation({
    stagingEnvPath: path.join(rootDir, '.env.staging.__missing__'),
    prodEnvPath: path.join(rootDir, '.env.example'),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resMissingFile.ok, false);
  assert.ok(resMissingFile.errors.some((e) => /Missing isolated \.env\.staging/i.test(e)));
  assert.equal(resMissingFile.checks.filter((c) => c.status === 'FAIL').length, 11);
});

runTest('08. Production Edge Function URL or enabled Google Sheets in staging is rejected', () => {
  const resProdEdge = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_EDGE_FUNCTION_BASE_URL: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co/functions/v1`,
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resProdEdge.ok, false);
  assert.ok(resProdEdge.errors.some((e) => /Edge Function/i.test(e)));

  const resSheets = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_GOOGLE_SHEETS_ENABLED: 'true',
    }),
    prodEnv: buildDistinctProdEnv(),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(resSheets.ok, false);
  assert.ok(resSheets.errors.some((e) => /STAGING_GOOGLE_SHEETS_ENABLED/i.test(e)));
});

runTest('09. Production secret reuse across keys is rejected without printing secrets', () => {
  const prodSecret = 'sb_secret_prod_reused_sentinel';
  const res = evaluateStagingIsolation({
    stagingEnv: buildValidStagingEnv({
      STAGING_SUPABASE_SECRET_KEY: prodSecret,
    }),
    prodEnv: buildDistinctProdEnv({
      SUPABASE_SECRET_KEY: prodSecret,
    }),
    tempRefPath: noTempRef,
    tempPoolerPath: noTempPooler,
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /Zero production secret reuse/i.test(e)));
  assert.equal(JSON.stringify(res).includes(prodSecret), false);
});

runTest('10. Local Supabase CLI link pointing to production triggers fail-closed rejection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-staging-link-test-'));
  try {
    const tmpRef = path.join(tmpDir, 'project-ref');
    const tmpPooler = path.join(tmpDir, 'pooler-url');
    fs.writeFileSync(tmpRef, `${PRODUCTION_SUPABASE_PROJECT_REF}\n`, 'utf8');
    fs.writeFileSync(tmpPooler, `postgresql://postgres.${PRODUCTION_SUPABASE_PROJECT_REF}@aws-0.pooler.supabase.com:5432/postgres`, 'utf8');

    const res = evaluateStagingIsolation({
      stagingEnv: buildValidStagingEnv(),
      prodEnv: buildDistinctProdEnv(),
      tempRefPath: tmpRef,
      tempPoolerPath: tmpPooler,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => /Local Supabase link/i.test(e)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('11. URL parsers extract refs cleanly across direct, pooler, and normalized endpoints', () => {
  assert.equal(extractSupabaseRefFromHttpUrl('https://abcdefghijklmnopqrst.supabase.co/rest/v1/'), 'abcdefghijklmnopqrst');
  assert.equal(extractSupabaseRefFromHttpUrl('https://abcdefghijklmnopqrst.supabase.co/functions/v1'), 'abcdefghijklmnopqrst');
  assert.equal(extractSupabaseRefFromDbUrl('postgresql://postgres:pw@db.abcdefghijklmnopqrst.supabase.co:5432/postgres')?.ref, 'abcdefghijklmnopqrst');
  assert.equal(extractSupabaseRefFromDbUrl('postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')?.ref, 'abcdefghijklmnopqrst');
});

// ---------------------------------------------------------------------------
// 2. Gitignore, Migration Chain, and Staging Override SQL Safety
// ---------------------------------------------------------------------------
runTest('12. .gitignore protects .env.staging while tracking .env.staging.example without secrets', () => {
  const gitignore = fs.readFileSync(path.join(rootDir, '.gitignore'), 'utf8');
  assert.match(gitignore, /^\.env\.\*$/m);
  assert.match(gitignore, /^!\.env\.staging\.example$/m);

  const exampleEnv = fs.readFileSync(path.join(rootDir, '.env.staging.example'), 'utf8');
  assert.match(exampleEnv, /^STAGING_FIREBASE_EXPECTED_ISSUER=/m);
  assert.match(exampleEnv, /^STAGING_FIREBASE_EXPECTED_AUDIENCE=/m);
  assert.match(exampleEnv, /^STAGING_EDGE_FUNCTION_BASE_URL=disabled$/m);
  assert.match(exampleEnv, /^STAGING_GOOGLE_SHEETS_ENABLED=false$/m);
  assert.equal(/sb_secret_|-----BEGIN PRIVATE KEY-----|AIzaSy/.test(exampleEnv), false);
});

runTest('13. All 27 migrations follow chronological order with balanced SQL and safe SECURITY DEFINER search_path', () => {
  const migDir = path.join(rootDir, 'supabase', 'migrations');
  const files = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files.length, 27, `Expected 27 local migrations, found ${files.length}`);

  const timestamps = files.map((f) => f.split('_')[0]);
  assert.deepEqual(timestamps, [...timestamps].sort(), 'Migrations must be ordered by timestamp prefix');

  const createdTables = new Set();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
    const exec = sql.replace(/--.*$/gm, '');
    const begins = (exec.match(/^\s*begin\s*;/gim) || []).length;
    const commits = (exec.match(/^\s*commit\s*;/gim) || []).length;
    assert.equal(begins, commits, `${file}: mismatched BEGIN;/COMMIT;`);
    const noStrings = exec.replace(/'([^']|'')*'/g, "''");
    assert.equal((noStrings.match(/\$\$/g) || []).length % 2, 0, `${file}: unbalanced $$`);
    assert.equal((noStrings.match(/\$function\$/g) || []).length % 2, 0, `${file}: unbalanced $function$`);

    const fnHeaders = exec.match(/create\s+(?:or\s+replace\s+)?function\s+[\s\S]*?(?=\bas\b\s+\$)/gi) || [];
    for (const hdr of fnHeaders) {
      if (/security\s+definer/i.test(hdr)) {
        assert.match(hdr, /set\s+search_path/i, `${file}: SECURITY DEFINER missing SET search_path`);
      }
    }
    for (const m of exec.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z0-9_]+)/gi)) {
      createdTables.add(m[1].toLowerCase());
    }
  }

  for (const required of [
    'setup_types', 'stations', 'booking_groups', 'bookings', 'sessions',
    'operational_events', 'backup_sync_state', 'session_transfers', 'daily_token_sequences',
    'pos_setups', 'pos_pricing_rules', 'pos_bills', 'pos_bill_items',
    'pos_bill_correction_audit', 'pos_bill_payments', 'pos_bill_deletion_audit', 'pos_mutation_receipts',
  ]) {
    assert.ok(createdTables.has(required), `Required table missing: ${required}`);
  }
});

runTest('14. Staging-only SQL overrides live outside migrations/, reject unreplaced/prod targets, and sever Edge calls', () => {
  const stagingDir = path.join(rootDir, 'supabase', 'staging');
  const fbSql = fs.readFileSync(path.join(stagingDir, 'staging_01_firebase_staff_override.sql'), 'utf8');
  const edgeSql = fs.readFileSync(path.join(stagingDir, 'staging_02_edge_cron_isolation.sql'), 'utf8');

  assert.match(fbSql, /create or replace function public\.is_rd_firebase_staff\(\)/i);
  assert.match(fbSql, /set search_path = ''/i);
  assert.match(fbSql, /__STAGING_FIREBASE_PROJECT_ID__/);
  assert.match(fbSql, /raise exception 'STAGING GUARD/i);
  assert.match(fbSql, /nullif\(auth\.jwt\(\)->>'sub', ''\) is not null/i);

  assert.match(edgeSql, /create or replace function public\.rd_trigger_scheduled_edge_jobs\(\)/i);
  assert.match(edgeSql, /set search_path = 'public'/i);
  assert.match(edgeSql, /perform public\.rd_auto_start_due_bookings\(\);/i);
  assert.equal(/https?:\/\//i.test(edgeSql), false, 'Edge isolation script must contain zero external HTTP URLs');
  assert.match(edgeSql, /cron\.unschedule/i);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Phase 9A Staging Gate & SQL Safety Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');
if (failed > 0) process.exit(1);
