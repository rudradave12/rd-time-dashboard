import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

export const PRODUCTION_SUPABASE_PROJECT_REF = 'dlswlqfmxmcbqtdzsfjf';
export const PRODUCTION_FIREBASE_PROJECT_ID = 'rd-time-management-web';

const PLACEHOLDER_RE = /(?:^__|^replace_|^your[-_]|^<.+>$|^changeme$|\[your-password\]|staging-ref-placeholder)/i;

export function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"'))
      || (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function normalizeSupabaseRootUrl(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/functions\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

export function maskIdentifier(value) {
  const clean = String(value || '').trim();
  if (!clean) return '<missing>';
  if (clean.length <= 6) return '***';
  return `${clean.slice(0, 3)}***${clean.slice(-3)}`;
}

export function isPlaceholderValue(value) {
  const clean = String(value || '').trim();
  if (!clean) return false;
  return PLACEHOLDER_RE.test(clean);
}

export function extractSupabaseRefFromHttpUrl(rawUrl) {
  try {
    const normalized = normalizeSupabaseRootUrl(rawUrl);
    if (!normalized) return null;
    const url = new URL(normalized);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const hostMatch = url.hostname.match(/^([a-z0-9]{10,})\.supabase\.co$/i);
    if (hostMatch) return hostMatch[1].toLowerCase();
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return 'local';
    return null;
  } catch {
    return null;
  }
}

export function extractSupabaseRefFromDbUrl(rawDbUrl) {
  try {
    const clean = String(rawDbUrl || '').trim();
    if (!clean) return null;
    const url = new URL(clean);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase();
    const user = decodeURIComponent(url.username || '').toLowerCase();
    const password = decodeURIComponent(url.password || '');

    // Direct Supabase DB host: db.<ref>.supabase.co
    const directMatch = host.match(/^db\.([a-z0-9]{10,})\.supabase\.co$/i);
    if (directMatch) return { host, ref: directMatch[1].toLowerCase(), hasPassword: password.length > 0, password };

    // Supavisor pooler: postgres.<ref>@aws-0-<region>.pooler.supabase.com
    const poolerUserMatch = user.match(/^postgres\.([a-z0-9]{10,})$/i);
    if (poolerUserMatch && host.endsWith('.pooler.supabase.com')) {
      return { host, ref: poolerUserMatch[1].toLowerCase(), hasPassword: password.length > 0, password };
    }

    if (host === '127.0.0.1' || host === 'localhost') {
      return { host, ref: 'local', hasPassword: password.length > 0, password };
    }

    return { host, ref: null, hasPassword: password.length > 0, password };
  } catch {
    return null;
  }
}

function readVal(env, ...keys) {
  for (const key of keys) {
    const val = String(env?.[key] || '').trim();
    if (val) return val;
  }
  return '';
}

export function evaluateStagingIsolation(options = {}) {
  const stagingEnvPath = options.stagingEnvPath ?? path.join(rootDir, '.env.staging');
  const prodEnvPath = options.prodEnvPath ?? path.join(rootDir, '.env');
  const tempRefPath = options.tempRefPath ?? path.join(rootDir, 'supabase', '.temp', 'project-ref');
  const tempPoolerPath = options.tempPoolerPath ?? path.join(rootDir, 'supabase', '.temp', 'pooler-url');
  const edgeIsolationSqlPath = options.edgeIsolationSqlPath
    ?? path.join(rootDir, 'supabase', 'staging', 'staging_02_edge_cron_isolation.sql');

  const stagingEnv = options.stagingEnv ?? parseEnvFile(stagingEnvPath);
  const prodEnv = options.prodEnv ?? parseEnvFile(prodEnvPath);
  const stagingFileExists = options.stagingEnv ? true : fs.existsSync(stagingEnvPath);

  const checks = [];
  const errors = [];

  const pass = (number, name, detail) => checks.push({ number, status: 'PASS', name, detail });
  const fail = (number, name, detail) => {
    checks.push({ number, status: 'FAIL', name, detail });
    errors.push(`${name}: ${detail}`);
  };

  // 1. .env.staging exists
  if (!stagingFileExists) {
    fail(1, 'Staging config file', 'Missing isolated .env.staging file.');
  } else {
    pass(1, 'Staging config file', '.env.staging file located');
  }

  const stagingRef = readVal(stagingEnv, 'STAGING_SUPABASE_PROJECT_REF').toLowerCase();
  const stagingMode = readVal(stagingEnv, 'STAGING_MODE').toLowerCase();
  const stagingUrlMain = normalizeSupabaseRootUrl(readVal(stagingEnv, 'STAGING_SUPABASE_URL'));
  const stagingUrlVite = normalizeSupabaseRootUrl(readVal(stagingEnv, 'VITE_SUPABASE_URL'));
  const stagingUrlLegacy = normalizeSupabaseRootUrl(readVal(stagingEnv, 'SUPABASE_URL'));
  const stagingDbUrl = readVal(stagingEnv, 'STAGING_SUPABASE_DB_URL');

  const stagingPubKey = readVal(stagingEnv, 'STAGING_SUPABASE_PUBLISHABLE_KEY');
  const stagingVitePubKey = readVal(stagingEnv, 'VITE_SUPABASE_PUBLISHABLE_KEY');
  const stagingSecretKey = readVal(
    stagingEnv,
    'STAGING_SUPABASE_SECRET_KEY',
    'SUPABASE_SECRET_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
  );

  const stagingFbProject = readVal(stagingEnv, 'STAGING_FIREBASE_PROJECT_ID');
  const stagingViteFbProject = readVal(stagingEnv, 'VITE_FIREBASE_PROJECT_ID');
  const stagingFbApiKey = readVal(stagingEnv, 'STAGING_FIREBASE_API_KEY');
  const stagingViteFbApiKey = readVal(stagingEnv, 'VITE_FIREBASE_API_KEY');
  const stagingFbAuthDomain = readVal(stagingEnv, 'STAGING_FIREBASE_AUTH_DOMAIN').toLowerCase();
  const stagingViteFbAuthDomain = readVal(stagingEnv, 'VITE_FIREBASE_AUTH_DOMAIN').toLowerCase();
  const stagingFbIssuer = readVal(stagingEnv, 'STAGING_FIREBASE_EXPECTED_ISSUER');
  const stagingFbAudience = readVal(stagingEnv, 'STAGING_FIREBASE_EXPECTED_AUDIENCE');

  const stagingEdgeBaseUrl = readVal(
    stagingEnv,
    'STAGING_EDGE_FUNCTION_BASE_URL',
    'EDGE_FUNCTION_BASE_URL',
  );
  const stagingEdgeSecret = readVal(stagingEnv, 'STAGING_EDGE_JOB_SECRET', 'EDGE_JOB_SECRET');
  const stagingSheetsEnabled = readVal(stagingEnv, 'STAGING_GOOGLE_SHEETS_ENABLED').toLowerCase();
  const stagingSheetsId = readVal(
    stagingEnv,
    'STAGING_GOOGLE_SHEETS_SPREADSHEET_ID',
    'GOOGLE_SHEETS_SPREADSHEET_ID',
  );

  const validCloudRef = /^[a-z0-9]{10,32}$/.test(stagingRef);
  const validLocalRef = stagingMode === 'local' && stagingRef === 'local';

  // 2. Staging Supabase project ref is present
  if (!stagingRef || isPlaceholderValue(stagingRef)) {
    fail(2, 'Staging Supabase project ref present', 'STAGING_SUPABASE_PROJECT_REF is missing or placeholder.');
  } else if (!validCloudRef && !validLocalRef) {
    fail(2, 'Staging Supabase project ref present', 'STAGING_SUPABASE_PROJECT_REF format is invalid.');
  } else {
    pass(2, 'Staging Supabase project ref present', `Ref present (${maskIdentifier(stagingRef)})`);
  }

  // 3. Staging project ref differs from production
  if (!stagingRef) {
    fail(3, 'Staging ref differs from production', 'Cannot verify separation because staging project ref is missing.');
  } else if (
    stagingRef === PRODUCTION_SUPABASE_PROJECT_REF
    || stagingRef.includes(PRODUCTION_SUPABASE_PROJECT_REF)
  ) {
    fail(3, 'Staging ref differs from production', 'STAGING_SUPABASE_PROJECT_REF resolves to production project.');
  } else {
    pass(3, 'Staging ref differs from production', `Isolated ref verified (${maskIdentifier(stagingRef)})`);
  }

  // 4. Staging URL matches intended project ref (both STAGING_SUPABASE_URL and VITE_SUPABASE_URL)
  const effectiveUrl = stagingUrlMain || stagingUrlVite;
  const mainUrlRef = stagingUrlMain ? extractSupabaseRefFromHttpUrl(stagingUrlMain) : null;
  const viteUrlRef = stagingUrlVite ? extractSupabaseRefFromHttpUrl(stagingUrlVite) : null;
  const legacyUrlRef = stagingUrlLegacy ? extractSupabaseRefFromHttpUrl(stagingUrlLegacy) : null;

  if (!stagingUrlMain || !mainUrlRef) {
    fail(4, 'Staging Supabase URL match', 'Valid STAGING_SUPABASE_URL is missing or malformed.');
  } else if (
    mainUrlRef === PRODUCTION_SUPABASE_PROJECT_REF
    || viteUrlRef === PRODUCTION_SUPABASE_PROJECT_REF
    || legacyUrlRef === PRODUCTION_SUPABASE_PROJECT_REF
  ) {
    fail(4, 'Staging Supabase URL match', 'One or more Supabase URLs point to production project.');
  } else if (stagingUrlVite && stagingUrlVite !== stagingUrlMain) {
    fail(4, 'Staging Supabase URL match', 'VITE_SUPABASE_URL does not match STAGING_SUPABASE_URL.');
  } else if (stagingUrlLegacy && stagingUrlLegacy !== stagingUrlMain) {
    fail(4, 'Staging Supabase URL match', 'SUPABASE_URL in staging env does not match STAGING_SUPABASE_URL.');
  } else if (stagingRef && mainUrlRef !== stagingRef) {
    fail(4, 'Staging Supabase URL match', `API URL ref (${maskIdentifier(mainUrlRef)}) does not match STAGING_SUPABASE_PROJECT_REF.`);
  } else {
    pass(4, 'Staging Supabase URL match', `API URL matched to staging ref (${maskIdentifier(mainUrlRef)})`);
  }

  // 5. Staging database host matches intended staging project
  const parsedDb = extractSupabaseRefFromDbUrl(stagingDbUrl);
  if (!stagingDbUrl || !parsedDb || !parsedDb.ref) {
    fail(5, 'Staging database host match', 'Valid STAGING_SUPABASE_DB_URL targeting isolated staging host is required.');
  } else if (
    parsedDb.ref === PRODUCTION_SUPABASE_PROJECT_REF
    || parsedDb.host.includes(PRODUCTION_SUPABASE_PROJECT_REF)
  ) {
    fail(5, 'Staging database host match', 'STAGING_SUPABASE_DB_URL points to production host/ref.');
  } else if (isPlaceholderValue(parsedDb.password) || !parsedDb.hasPassword) {
    fail(5, 'Staging database host match', 'STAGING_SUPABASE_DB_URL is missing a non-placeholder database password.');
  } else if (stagingRef && parsedDb.ref !== stagingRef) {
    fail(5, 'Staging database host match', `DB URL ref (${maskIdentifier(parsedDb.ref)}) does not match STAGING_SUPABASE_PROJECT_REF.`);
  } else {
    const safeHostLabel = parsedDb.ref && parsedDb.ref !== 'local'
      ? parsedDb.host.replace(parsedDb.ref, maskIdentifier(parsedDb.ref))
      : parsedDb.host;
    pass(5, 'Staging database host match', `DB host matched (${safeHostLabel})`);
  }

  // 6. Staging Firebase project ID differs from production
  const effectiveFbProject = stagingFbProject || stagingViteFbProject;
  if (!stagingFbProject || isPlaceholderValue(stagingFbProject)) {
    fail(6, 'Staging Firebase project isolation', 'STAGING_FIREBASE_PROJECT_ID is missing or placeholder.');
  } else if (stagingViteFbProject && stagingViteFbProject !== stagingFbProject) {
    fail(6, 'Staging Firebase project isolation', 'VITE_FIREBASE_PROJECT_ID does not match STAGING_FIREBASE_PROJECT_ID.');
  } else if (
    stagingFbProject === PRODUCTION_FIREBASE_PROJECT_ID
    || stagingFbProject.includes(PRODUCTION_FIREBASE_PROJECT_ID)
    || stagingViteFbProject === PRODUCTION_FIREBASE_PROJECT_ID
  ) {
    fail(6, 'Staging Firebase project isolation', 'Staging Firebase project cannot reuse production Firebase project.');
  } else if (!/^[a-z0-9][a-z0-9-]{4,62}$/.test(stagingFbProject)) {
    fail(6, 'Staging Firebase project isolation', 'STAGING_FIREBASE_PROJECT_ID format is invalid.');
  } else {
    pass(6, 'Staging Firebase project isolation', `Isolated Firebase project (${maskIdentifier(stagingFbProject)})`);
  }

  // 7. Firebase issuer/audience/authDomain are consistent with staging
  const expectedIssuer = effectiveFbProject
    ? `https://securetoken.google.com/${effectiveFbProject}`
    : '';
  const allowedDomains = effectiveFbProject
    ? [`${effectiveFbProject}.firebaseapp.com`, `${effectiveFbProject}.web.app`]
    : [];

  if (!effectiveFbProject || !stagingFbAuthDomain) {
    fail(7, 'Firebase issuer/audience consistency', 'Staging Firebase project ID and authDomain are required.');
  } else if (
    stagingFbAuthDomain.includes(PRODUCTION_FIREBASE_PROJECT_ID)
    || stagingViteFbAuthDomain.includes(PRODUCTION_FIREBASE_PROJECT_ID)
    || (stagingViteFbAuthDomain && stagingViteFbAuthDomain !== stagingFbAuthDomain)
    || !allowedDomains.includes(stagingFbAuthDomain)
  ) {
    fail(7, 'Firebase issuer/audience consistency', 'Firebase authDomain does not strictly match staging Firebase project.');
  } else if (
    !stagingFbIssuer
    || !stagingFbAudience
    || stagingFbIssuer !== expectedIssuer
    || stagingFbAudience !== effectiveFbProject
    || stagingFbIssuer.includes(PRODUCTION_FIREBASE_PROJECT_ID)
    || stagingFbAudience.includes(PRODUCTION_FIREBASE_PROJECT_ID)
  ) {
    fail(
      7,
      'Firebase issuer/audience consistency',
      'STAGING_FIREBASE_EXPECTED_ISSUER and STAGING_FIREBASE_EXPECTED_AUDIENCE must strictly match staging Firebase project.',
    );
  } else {
    pass(7, 'Firebase issuer/audience consistency', `Issuer/audience matched (${maskIdentifier(stagingFbAudience)})`);
  }

  // 8. No production secret is reused
  const prodUrl = normalizeSupabaseRootUrl(readVal(prodEnv, 'SUPABASE_URL', 'VITE_SUPABASE_URL'));
  const prodPubKey = readVal(prodEnv, 'VITE_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_PUBLISHABLE_KEY');
  const prodSecretKey = readVal(prodEnv, 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY');
  const prodServiceRoleKey = readVal(prodEnv, 'SUPABASE_SERVICE_ROLE_KEY');
  const prodFbKey = readVal(prodEnv, 'VITE_FIREBASE_API_KEY', 'STAGING_FIREBASE_API_KEY');
  const prodFbAppId = readVal(prodEnv, 'VITE_FIREBASE_APP_ID');
  const prodFbSenderId = readVal(prodEnv, 'VITE_FIREBASE_MESSAGING_SENDER_ID');
  const prodEdgeSecret = readVal(prodEnv, 'EDGE_JOB_SECRET');
  const prodSheetsId = readVal(prodEnv, 'GOOGLE_SHEETS_SPREADSHEET_ID');
  const prodDbParsed = extractSupabaseRefFromDbUrl(readVal(prodEnv, 'SUPABASE_DB_URL', 'DATABASE_URL'));
  const prodDbPass = readVal(prodEnv, 'SUPABASE_DB_PASSWORD') || prodDbParsed?.password || '';

  const effectivePubKey = stagingPubKey || stagingVitePubKey;
  const effectiveFbApiKey = stagingFbApiKey || stagingViteFbApiKey;
  const stagingAppId = readVal(stagingEnv, 'VITE_FIREBASE_APP_ID');
  const stagingSenderId = readVal(stagingEnv, 'VITE_FIREBASE_MESSAGING_SENDER_ID');

  const secretReused = Boolean(
    (prodUrl && effectiveUrl && effectiveUrl === prodUrl)
    || (prodPubKey && (effectivePubKey === prodPubKey || (stagingVitePubKey && stagingVitePubKey === prodPubKey)))
    || (prodSecretKey && stagingSecretKey && stagingSecretKey === prodSecretKey)
    || (prodServiceRoleKey && stagingSecretKey && stagingSecretKey === prodServiceRoleKey)
    || (prodFbKey && (effectiveFbApiKey === prodFbKey || (stagingViteFbApiKey && stagingViteFbApiKey === prodFbKey)))
    || (prodFbAppId && stagingAppId && stagingAppId === prodFbAppId)
    || (prodFbSenderId && stagingSenderId && stagingSenderId === prodFbSenderId)
    || (prodEdgeSecret && stagingEdgeSecret && stagingEdgeSecret === prodEdgeSecret)
    || (prodSheetsId && stagingSheetsId && stagingSheetsId === prodSheetsId)
    || (prodDbPass && parsedDb?.password && parsedDb.password === prodDbPass),
  );

  if (!stagingFileExists) {
    fail(8, 'Zero production secret reuse', 'Cannot verify secret separation until .env.staging exists.');
  } else if (secretReused) {
    fail(8, 'Zero production secret reuse', 'One or more staging keys, secrets, or IDs match production credentials.');
  } else {
    pass(8, 'Zero production secret reuse', 'No overlap detected between staging configuration and production .env');
  }

  // 9. Staging scripts/config do not resolve to production Supabase project
  const allStagingValues = Object.values(stagingEnv || {}).map((v) => String(v || '').toLowerCase());
  const leaksProdIdentifier = allStagingValues.some(
    (v) => v.includes(PRODUCTION_SUPABASE_PROJECT_REF) || v.includes(PRODUCTION_FIREBASE_PROJECT_ID),
  );
  if (!stagingFileExists) {
    fail(9, 'Staging resolution never hits production', 'Cannot verify staging target resolution until .env.staging exists.');
  } else if (leaksProdIdentifier) {
    fail(9, 'Staging resolution never hits production', 'Staging environment contains a reference to production Supabase or Firebase.');
  } else {
    pass(9, 'Staging resolution never hits production', 'Zero production references across all staging environment keys');
  }

  // 10. Local Supabase CLI link is not treated as staging target
  let localLinkPointsToProd = false;
  if (fs.existsSync(tempRefPath)) {
    const linkedRef = fs.readFileSync(tempRefPath, 'utf8').trim().toLowerCase();
    if (linkedRef === PRODUCTION_SUPABASE_PROJECT_REF) {
      localLinkPointsToProd = true;
    }
  }
  if (fs.existsSync(tempPoolerPath)) {
    const poolerTxt = fs.readFileSync(tempPoolerPath, 'utf8').trim().toLowerCase();
    if (poolerTxt.includes(PRODUCTION_SUPABASE_PROJECT_REF)) {
      localLinkPointsToProd = true;
    }
  }
  if (localLinkPointsToProd) {
    fail(
      10,
      'Local Supabase link isolation',
      'supabase/.temp link files currently reference production; unlink or isolate CLI state before running staging tools.',
    );
  } else {
    pass(10, 'Local Supabase link isolation', 'No production link active in supabase/.temp');
  }

  // 11. Staging edge-job configuration cannot call production
  const otherEdgeUrls = [
    stagingEdgeBaseUrl,
    readVal(stagingEnv, 'STAGING_AUTO_START_FUNCTION_URL'),
    readVal(stagingEnv, 'STAGING_SHEETS_BACKUP_URL'),
  ].filter(Boolean);
  const edgeIsolationSqlExists = fs.existsSync(edgeIsolationSqlPath);

  if (!stagingEdgeBaseUrl || isPlaceholderValue(stagingEdgeBaseUrl)) {
    fail(11, 'Edge Function and cron isolation', 'STAGING_EDGE_FUNCTION_BASE_URL must be set to disabled or an isolated staging URL.');
  } else if (otherEdgeUrls.some((u) => u.toLowerCase().includes(PRODUCTION_SUPABASE_PROJECT_REF))) {
    fail(11, 'Edge Function and cron isolation', 'Staging Edge Function URL points to production host.');
  } else if (stagingEdgeBaseUrl.toLowerCase() !== 'disabled') {
    const edgeRef = extractSupabaseRefFromHttpUrl(stagingEdgeBaseUrl);
    if (!edgeRef || (stagingRef && edgeRef !== stagingRef)) {
      fail(11, 'Edge Function and cron isolation', 'STAGING_EDGE_FUNCTION_BASE_URL must target staging project ref or be disabled.');
    } else if (stagingSheetsEnabled && stagingSheetsEnabled !== 'false') {
      fail(11, 'Edge Function and cron isolation', 'STAGING_GOOGLE_SHEETS_ENABLED must be false on staging.');
    } else if (!edgeIsolationSqlExists) {
      fail(11, 'Edge Function and cron isolation', 'Missing supabase/staging/staging_02_edge_cron_isolation.sql script.');
    } else {
      pass(11, 'Edge Function and cron isolation', `Edge endpoints isolated (${maskIdentifier(edgeRef)})`);
    }
  } else if (stagingSheetsEnabled && stagingSheetsEnabled !== 'false') {
    fail(11, 'Edge Function and cron isolation', 'STAGING_GOOGLE_SHEETS_ENABLED must be false on staging.');
  } else if (!edgeIsolationSqlExists) {
    fail(11, 'Edge Function and cron isolation', 'Missing supabase/staging/staging_02_edge_cron_isolation.sql script.');
  } else {
    pass(11, 'Edge Function and cron isolation', 'Edge HTTP calls disabled and staging cron isolation script verified');
  }

  // 12. Required credentials are present without displaying their values
  const requiredCredentialKeys = [
    ['STAGING_SUPABASE_PROJECT_REF', stagingRef],
    ['STAGING_SUPABASE_URL', stagingUrlMain],
    ['VITE_SUPABASE_URL', stagingUrlVite],
    ['STAGING_SUPABASE_PUBLISHABLE_KEY', stagingPubKey],
    ['VITE_SUPABASE_PUBLISHABLE_KEY', stagingVitePubKey],
    ['STAGING_SUPABASE_SECRET_KEY', stagingSecretKey],
    ['STAGING_SUPABASE_DB_URL', stagingDbUrl],
    ['STAGING_FIREBASE_PROJECT_ID', stagingFbProject],
    ['VITE_FIREBASE_PROJECT_ID', stagingViteFbProject],
    ['STAGING_FIREBASE_API_KEY', stagingFbApiKey],
    ['VITE_FIREBASE_API_KEY', stagingViteFbApiKey],
    ['STAGING_FIREBASE_AUTH_DOMAIN', stagingFbAuthDomain],
    ['VITE_FIREBASE_AUTH_DOMAIN', stagingViteFbAuthDomain],
    ['STAGING_FIREBASE_EXPECTED_ISSUER', stagingFbIssuer],
    ['STAGING_FIREBASE_EXPECTED_AUDIENCE', stagingFbAudience],
  ];

  const missingCreds = requiredCredentialKeys
    .filter(([, val]) => !val || isPlaceholderValue(val))
    .map(([key]) => key);

  const keyMismatches = [];
  if (stagingPubKey && stagingVitePubKey && stagingPubKey !== stagingVitePubKey) {
    keyMismatches.push('PUBLISHABLE_KEY');
  }
  if (stagingFbApiKey && stagingViteFbApiKey && stagingFbApiKey !== stagingViteFbApiKey) {
    keyMismatches.push('FIREBASE_API_KEY');
  }

  if (missingCreds.length > 0) {
    fail(
      12,
      'Required staging credentials present',
      `Missing or placeholder value(s): ${missingCreds.join(', ')}`,
    );
  } else if (keyMismatches.length > 0) {
    fail(
      12,
      'Required staging credentials present',
      `Staging/VITE key mismatch on: ${keyMismatches.join(', ')}`,
    );
  } else {
    pass(
      12,
      'Required staging credentials present',
      `All ${requiredCredentialKeys.length} required staging credentials present and non-placeholder (values redacted)`,
    );
  }

  return {
    ok: errors.length === 0,
    stagingRefMasked: maskIdentifier(stagingRef),
    firebaseRefMasked: maskIdentifier(effectiveFbProject),
    checks,
    errors,
  };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  const result = evaluateStagingIsolation();
  console.log('\n====================================================================');
  console.log('  RD TIME DASHBOARD — STAGING ISOLATION GATE (FAIL-CLOSED)');
  console.log('====================================================================\n');
  for (const check of result.checks) {
    console.log(`  [${check.status}] #${String(check.number).padStart(2, '0')} ${check.name}: ${check.detail}`);
  }
  console.log('\n--------------------------------------------------------------------');
  if (result.ok) {
    console.log(`Staging Isolation Gate PASSED (Supabase=${result.stagingRefMasked}, Firebase=${result.firebaseRefMasked})`);
    process.exit(0);
  } else {
    console.error(`Staging Isolation Gate BLOCKED (${result.errors.length} isolation/prerequisite failure(s))`);
    process.exit(1);
  }
}
