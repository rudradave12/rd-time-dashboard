import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POS_PRICING_RULES, POS_SETUPS } from '../shared/dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const schemaSql = fs.readFileSync(
  path.join(projectRoot, 'supabase', 'migrations', '20261211161500_rd_pos_billing_schema.sql'),
  'utf8',
);
const rpcsSql = fs.readFileSync(
  path.join(projectRoot, 'supabase', 'migrations', '20261211162000_rd_pos_billing_rpcs.sql'),
  'utf8',
);
const foodSql = fs.readFileSync(
  path.join(projectRoot, 'supabase', 'migrations', '20261212120000_rd_pos_food_menu_and_billing.sql'),
  'utf8',
);
const verifySql = fs.readFileSync(
  path.join(projectRoot, 'scripts', 'verify-pos-billing-db.sql'),
  'utf8',
);

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 2 POS SQL & MIGRATION STATIC CHECKS');
console.log('====================================================================\n');

function assertBalancedSql(sql, label) {
  const withoutStrings = sql.replace(/'([^']|'')*'/g, "''");
  const beginCount = (sql.match(/^\s*begin\s*;/gim) || []).length;
  const commitCount = (sql.match(/^\s*commit\s*;/gim) || []).length;
  assert.equal(beginCount, commitCount, `${label}: balanced top-level BEGIN;/COMMIT;`);
  const dollarTags = withoutStrings.match(/\$\$/g) || [];
  assert.equal(dollarTags.length % 2, 0, `${label}: balanced $$ PL/pgSQL dollar-quote delimiters`);
}

runTest('SQL syntax structure: balanced transactions and PL/pgSQL $$ delimiters across POS migrations', () => {
  assertBalancedSql(schemaSql, 'schema migration');
  assertBalancedSql(rpcsSql, 'rpcs migration');
  assertBalancedSql(foodSql, 'food menu migration');
  const verifyBegins = (verifySql.match(/^\s*begin\s*;/gim) || []).length;
  const verifyRollbacks = (verifySql.match(/^\s*rollback\s*;/gim) || []).length;
  assert.equal(verifyBegins, 1);
  assert.equal(verifyRollbacks, 1);
  assert.equal((verifySql.match(/\$\$/g) || []).length % 2, 0);
});

runTest('Retired timer/scheduler migration and files do not exist anymore', () => {
  const retiredPaths = [
    path.join(projectRoot, 'supabase', 'migrations', '20261211163000_rd_pos_midnight_and_scheduler.sql'),
    path.join(projectRoot, 'client', 'src', 'utils', 'posAvailability.ts'),
    path.join(projectRoot, 'client', 'src', 'utils', 'posTiming.ts'),
    path.join(projectRoot, 'client', 'src', 'components', 'pos', 'PosActiveBillCard.tsx'),
  ];
  for (const target of retiredPaths) {
    assert.equal(fs.existsSync(target), false, `Retired file must be removed: ${target}`);
  }
});

runTest('Schema creates independent billing, audit, and sequence objects with zero timer/session/booking columns', () => {
  const expectedTables = [
    'pos_setups',
    'pos_pricing_rules',
    'pos_bills',
    'pos_bill_items',
    'pos_bill_correction_audit',
    'pos_bill_payments',
    'pos_bill_deletion_audit',
    'pos_mutation_receipts',
  ];
  for (const tbl of expectedTables) {
    assert.ok(
      schemaSql.includes(`create table if not exists public.${tbl}`),
      `Missing table definition public.${tbl}`,
    );
  }
  assert.match(schemaSql, /create sequence if not exists public\.pos_rd_bill_seq/);
  assert.match(schemaSql, /bill_number text not null unique check \(bill_number ~ '\^RD-\[0-9\]\{5,\}\$'\)/);

  const forbiddenTimerColumns = [
    'booked_end_time',
    'warning_time',
    'hard_close_time',
    'bonus_duration_minutes',
    'session_id',
    'booking_id',
    'next_available_info',
    'pos_bill_extensions',
    'pos_scheduler_state',
  ];
  for (const col of forbiddenTimerColumns) {
    assert.equal(schemaSql.includes(col), false, `Removed session/timer artifact found in schema: ${col}`);
    assert.equal(rpcsSql.includes(col), false, `Removed session/timer artifact found in RPCs: ${col}`);
  }
});

runTest('Exact 1:1 parity between approved pricing catalog (16 setups, 25 setup-player rules) and SQL seeds', () => {
  for (const setup of POS_SETUPS) {
    const setupPattern = new RegExp(
      `\\(\\s*'${setup.id}'\\s*,\\s*'${setup.code}'\\s*,\\s*'${setup.name}'\\s*,\\s*'${setup.category}'\\s*,\\s*'${setup.categoryLabel}'\\s*,\\s*'${setup.platform}'\\s*,\\s*${setup.maxPlayers}\\s*,`,
    );
    assert.match(schemaSql, setupPattern, `Missing or mismatched pos_setups seed for ${setup.id}`);
  }

  let ruleCount = 0;
  for (const setup of POS_SETUPS) {
    const catRules = POS_PRICING_RULES.filter((r) => r.category === setup.category);
    for (const rule of catRules) {
      ruleCount++;
      const rulePattern = new RegExp(
        `\\(\\s*'pos-rule-${setup.id}-${rule.playerCount}p'\\s*,\\s*'${setup.id}'\\s*,\\s*${rule.playerCount}\\s*,\\s*${rule.hourlyRateInr}\\s*,\\s*${rule.extensionRate30mInr}\\s*\\)`,
      );
      assert.match(
        schemaSql,
        rulePattern,
        `Missing or mismatched pos_pricing_rules seed for ${setup.id} ${rule.playerCount}P`,
      );
    }
  }
  assert.equal(ruleCount, 25);
});

runTest('Security & RLS: zero anon grants, RLS enabled everywhere, Firebase staff check, controlled triggers', () => {
  assert.match(schemaSql, /from public, anon, authenticated;/);
  assert.doesNotMatch(schemaSql, /grant[\s\S]*to anon\b/i);
  assert.doesNotMatch(rpcsSql, /grant[\s\S]*to anon\b/i);
  assert.match(schemaSql, /is_rd_firebase_staff\(\)/);
  assert.match(rpcsSql, /public\.is_rd_firebase_staff\(\)/);
  assert.match(schemaSql, /pos_bills_guard[\s\S]*before update or delete/);
  assert.match(schemaSql, /pos_bill_payments_immutable[\s\S]*before update or delete/);
  assert.match(schemaSql, /pos_bill_correction_audit_immutable[\s\S]*before update or delete/);
  assert.match(schemaSql, /pos_bill_deletion_audit_immutable[\s\S]*before update or delete/);
});

runTest('All required independent POS RPCs exist with SECURITY DEFINER, SET search_path = public, locks & payload hash check', () => {
  const requiredRpcs = [
    'rd_pos_get_pricing_rules',
    'rd_pos_create_bill',
    'rd_pos_correct_bill',
    'rd_pos_delete_bill',
    'rd_pos_list_bills',
    'rd_pos_get_bill',
    'rd_pos_get_financials',
  ];
  for (const fn of requiredRpcs) {
    const fnRegex = new RegExp(
      `create or replace function public\\.${fn}\\([\\s\\S]*?security definer\\s+set search_path = public`,
    );
    assert.match(rpcsSql, fnRegex, `Function public.${fn} missing SECURITY DEFINER + SET search_path = public`);
  }
  assert.match(rpcsSql, /rd_pos_next_rd_bill_id\(\)/);
  assert.match(rpcsSql, /nextval\('public\.pos_rd_bill_seq'\)/);
  assert.match(rpcsSql, /pg_advisory_xact_lock/);
  assert.match(rpcsSql, /v_existing_hash <> v_payload_hash/);
  assert.match(rpcsSql, /from public\.pos_bills[\s\S]*for update;/);
  assert.match(rpcsSql, /where b\.bill_number = upper\(v_input\)/);
  assert.match(rpcsSql, /public\.rd_pos_bill_json\(v_bill\.id\) - 'corrections'/);
  assert.match(rpcsSql, /v_start_date > v_end_date/);
});

runTest('Isolation: POS migrations never touch sessions, bookings, stations, pricing_rules, or legacy 4-mode RPCs', () => {
  const forbiddenTargets = [
    /(alter|drop|insert into|update|delete from)\s+public\.(stations|setup_types|sessions|bookings|booking_groups|session_extensions)/i,
    /create or replace function public\.(rd_apply_mutation|rd_auto_end_midnight_sessions|get_public_display|rd_staff_dashboard_snapshot)/i,
    /rd_auto_start_due_bookings|auto-start-bookings/i,
  ];
  for (const pattern of forbiddenTargets) {
    assert.doesNotMatch(schemaSql, pattern, `schema migration touches protected object: ${pattern}`);
    assert.doesNotMatch(rpcsSql, pattern, `rpcs migration touches protected object: ${pattern}`);
    assert.doesNotMatch(foodSql, pattern, `food migration touches protected object: ${pattern}`);
  }
  for (const name of ['Maggi', 'Chinese Bhel', 'Sweet Corn', 'Cold Coffee', 'Hot Coffee']) {
    assert.ok(foodSql.includes(`'${name}'`), `historical food migration seed missing ${name}`);
  }
  assert.doesNotMatch(foodSql, /grant[\s\S]*to anon\b/i);
  const dynamicCatalogSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql'),
    'utf8',
  );
  assertBalancedSql(dynamicCatalogSql, 'dynamic catalog + admin guard migration');
  assert.doesNotMatch(dynamicCatalogSql, /grant[\s\S]*to anon\b/i);

  const rbacHardeningSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261225094642_rd_production_database_rbac_hardening_20261225.sql'),
    'utf8',
  );
  assertBalancedSql(rbacHardeningSql, '20261225094642 remote hardening mirror');
  assert.doesNotMatch(rbacHardeningSql, /grant[\s\S]*to anon\b/i);
  assert.match(rbacHardeningSql, /rd_internal\.require_rd_admin\(/i);
  assert.match(rbacHardeningSql, /rd_food_menu_admin_write_guard/i);
  assert.match(rbacHardeningSql, /alter function public\.get_public_display\(\)\s+set search_path to ''/i);

  const catalogSearchPathSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql'),
    'utf8',
  );
  assertBalancedSql(catalogSearchPathSql, '20261225102703 remote catalog search_path mirror');
  assert.match(catalogSearchPathSql, /alter function public\.rd_food_menu_list_catalog\(boolean\)\s+set search_path = ''/i);
  assert.doesNotMatch(catalogSearchPathSql, /grant[\s\S]*to anon\b/i);

  const persistentSessionSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261226010000_rd_persistent_device_sessions.sql'),
    'utf8',
  );
  assertBalancedSql(persistentSessionSql, '20261226010000_rd_persistent_device_sessions.sql');
  assert.doesNotMatch(persistentSessionSql, /grant[\s\S]*to anon\b/i);
  assert.doesNotMatch(persistentSessionSql, /\bauth\.role\s*\(\)/i, 'Deprecated auth.role() must not remain in 20261226010000');
  assert.match(persistentSessionSql, /auth\.jwt\(\)\s*->>\s*'role'/i);
  assert.match(
    persistentSessionSql,
    /create table if not exists rd_internal\.staff_device_takeover_receipts/i,
    '20261226010000 must define durable staff_device_takeover_receipts ledger table',
  );
  assert.match(
    persistentSessionSql,
    /alter table rd_internal\.staff_device_takeover_receipts force row level security;/i,
    '20261226010000 must force RLS on takeover receipts table',
  );
  const advisoryLocks01 = persistentSessionSql.match(/pg_catalog\.pg_advisory_xact_lock\(/g) || [];
  assert.equal(
    advisoryLocks01.length,
    8,
    `20261226010000 must serialize all 8 session RPCs with per-UID advisory locks (found ${advisoryLocks01.length})`,
  );
  assert.match(
    persistentSessionSql,
    /rd_backend_release_staff_session[\s\S]*rd_internal\.firebase_staff_allowlist[\s\S]*42501/i,
    'rd_backend_release_staff_session must enforce active firebase_staff_allowlist membership',
  );
  assert.match(
    persistentSessionSql,
    /when ctx\.claim_ver is null then false/i,
    'current_device_session_version_valid() must fail closed when session_ver claim is null',
  );

  const walletSplitSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261226020000_rd_pos_wallet_split_receivables.sql'),
    'utf8',
  );
  assertBalancedSql(walletSplitSql, '20261226020000_rd_pos_wallet_split_receivables.sql');
  assert.doesNotMatch(walletSplitSql, /grant[\s\S]*to anon\b/i);
  assert.match(walletSplitSql, /v_member\.expires_at\s*<=\s*(?:v_now|(?:pg_catalog\.)?now\(\))/i, '20261226020000 must block expired memberships');
  assert.match(walletSplitSql, /pg_advisory_xact_lock/i, '20261226020000 must acquire mutation advisory lock');
  // Live schema alignment checks: must NOT reference nonexistent columns
  assert.doesNotMatch(walletSplitSql, /\btx_type\b/i, '20261226020000 must use transaction_type, not nonexistent tx_type');
  assert.doesNotMatch(walletSplitSql, /\bbalance_after_inr\b/i, '20261226020000 must use resulting_balance_inr, not balance_after_inr');
  assert.doesNotMatch(walletSplitSql, /\baction_type\b/i, '20261226020000 must use event_type on wallet_member_audit, not action_type');
  assert.doesNotMatch(walletSplitSql, /\bmetadata\b/i, '20261226020000 must use before_state/after_state on wallet_member_audit, not metadata');
  assert.doesNotMatch(walletSplitSql, /\band\s+status\s*=\s*'COMPLETED'/i, '20261226020000 must not reference nonexistent wallet_transactions.status');
  assert.match(walletSplitSql, /\btransaction_type\b/i);
  assert.match(walletSplitSql, /\bresulting_balance_inr\b/i);
  assert.match(walletSplitSql, /\bsource_type\b/i);
  assert.match(walletSplitSql, /\bsource_id\b/i);
  assert.match(walletSplitSql, /\bevent_type\b/i);
  assert.match(walletSplitSql, /\bbefore_state\b/i);
  assert.match(walletSplitSql, /\bafter_state\b/i);
  assert.match(
    walletSplitSql,
    /wallet_transactions_unique_pos_bill_debit_idx[\s\S]*transaction_type\s*=\s*'BILL_DEBIT'\s*and\s*source_type\s*=\s*'POS_BILL'/i,
    'Unique POS debit index must scope to transaction_type = BILL_DEBIT and source_type = POS_BILL',
  );
  const guardGucOnMatches = walletSplitSql.match(/set_config\(\s*'rd_pos\.allow_correction_update'\s*,\s*'on'/gi) || [];
  const guardGucOffMatches = walletSplitSql.match(/set_config\(\s*'rd_pos\.allow_correction_update'\s*,\s*'off'/gi) || [];
  assert.ok(guardGucOnMatches.length >= 2, '20261226020000 must enable rd_pos.allow_correction_update around backfill and resolve UPDATEs');
  assert.ok(guardGucOffMatches.length >= 2, '20261226020000 must reset rd_pos.allow_correction_update after backfill and resolve UPDATEs');
  assert.match(
    walletSplitSql,
    /rd_pos_get_financial_reconciliation[\s\S]*rd_internal\.require_rd_admin\(\)/i,
    'rd_pos_get_financial_reconciliation must enforce rd_internal.require_rd_admin()',
  );

  const secDefHardeningSql = fs.readFileSync(
    path.join(projectRoot, 'supabase', 'migrations', '20261226030000_rd_security_definer_search_path_hardening.sql'),
    'utf8',
  );
  assertBalancedSql(secDefHardeningSql, '20261226030000_rd_security_definer_search_path_hardening.sql');
  assert.doesNotMatch(secDefHardeningSql, /grant[\s\S]*to anon\b/i);
  assert.match(secDefHardeningSql, /public\.rd_pos_create_bill\(jsonb,\s*text,\s*timestamptz\)/i);
  assert.doesNotMatch(secDefHardeningSql, /'public\.rd_pos_create_bill\(jsonb,\s*text\)'/i);
  assert.match(secDefHardeningSql, /public\.rd_topup_wallet_member_split\(text,\s*integer,\s*text,\s*integer,\s*integer,\s*text,\s*text\)/i);
  assert.doesNotMatch(secDefHardeningSql, /rd_topup_wallet_member_split\(text,\s*integer,\s*text,\s*integer,\s*text,\s*text,\s*text,\s*text\)/i);
  assert.match(secDefHardeningSql, /public\.rd_deduct_wallet_member\(text,\s*integer,\s*text,\s*integer,\s*text,\s*text\)/i);
  assert.doesNotMatch(secDefHardeningSql, /rd_deduct_wallet_member\(text,\s*integer,\s*text,\s*text,\s*text,\s*text,\s*text\)/i);
  assert.match(secDefHardeningSql, /public\.rd_search_wallet_members\(text,\s*text,\s*integer,\s*integer\)/i);
});

console.log('\n--------------------------------------------------------------------');
console.log(`POS Database & Migration Static Checks: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
