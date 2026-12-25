#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    failed += 1;
  }
}

const baseMigrationPath = path.join(rootDir, 'supabase', 'migrations', '20261221100000_rd_phase1_edit_start_time.sql');
const hardeningMigrationPath = path.join(rootDir, 'supabase', 'migrations', '20261221120000_rd_phase1_edit_start_time_hardening.sql');
const releaseMigrationPath = path.join(rootDir, 'supabase', 'migrations', '20261221140000_rd_phase1_edit_start_time_release.sql');
const authMigrationPath = path.join(rootDir, 'supabase', 'migrations', '20261221150000_rd_phase1_manager_auth_bootstrap.sql');
const apiPath = path.join(rootDir, 'client', 'src', 'services', 'api.ts');
const modalPath = path.join(rootDir, 'client', 'src', 'components', 'session', 'EditStartTimeModal.tsx');
const activeViewPath = path.join(rootDir, 'client', 'src', 'components', 'views', 'ActiveSessionsView.tsx');
const detailViewPath = path.join(rootDir, 'client', 'src', 'components', 'views', 'SessionDetailView.tsx');
const publicViewPath = path.join(rootDir, 'client', 'src', 'components', 'display', 'CustomerDisplay.tsx');
const liveHookPath = path.join(rootDir, 'client', 'src', 'hooks', 'useLiveSessions.ts');

runTest('Phase 1 base, hardening, release, and manager-auth SQL migrations exist, are additively separated, and pass structural checks', () => {
  assert.ok(fs.existsSync(baseMigrationPath), 'Expected 20261221100000_rd_phase1_edit_start_time.sql');
  assert.ok(fs.existsSync(hardeningMigrationPath), 'Expected 20261221120000_rd_phase1_edit_start_time_hardening.sql');
  assert.ok(fs.existsSync(releaseMigrationPath), 'Expected 20261221140000_rd_phase1_edit_start_time_release.sql');
  assert.ok(fs.existsSync(authMigrationPath), 'Expected 20261221150000_rd_phase1_manager_auth_bootstrap.sql');

  for (const filePath of [baseMigrationPath, hardeningMigrationPath, releaseMigrationPath, authMigrationPath]) {
    const sql = fs.readFileSync(filePath, 'utf8');
    assert.match(sql, /^\s*--[\s\S]*?\bbegin;/i, `Expected opening BEGIN in ${path.basename(filePath)}`);
    assert.match(sql, /\bcommit;\s*$/i, `Expected closing COMMIT in ${path.basename(filePath)}`);
    const dollarDelimiters = sql.match(/\$\$/g) ?? [];
    assert.equal(dollarDelimiters.length % 2, 0, `Balanced $$ delimiters in ${path.basename(filePath)}`);
  }
});

runTest('Manager auth bootstrap creates private rd_internal schema, RLS, deny-by-default rd_get_food_menu_role, and trusted-operator-only provisioning', () => {
  const sql = fs.readFileSync(authMigrationPath, 'utf8');

  // Private schema & tables (zero public PostgREST exposure; preserves /rest/v1/rd_food_menu_admins 404)
  assert.match(sql, /create schema if not exists rd_internal;/i);
  assert.match(sql, /revoke all on schema rd_internal from public,\s*anon,\s*authenticated;/i);
  assert.match(sql, /create table if not exists rd_internal\.manager_authorizations/i);
  assert.match(sql, /create table if not exists rd_internal\.manager_authorization_audit/i);
  assert.doesNotMatch(sql, /create table if not exists public\.rd_food_menu_admins/i);

  // Forced RLS + deny-all policy + revoked client privileges
  assert.match(sql, /alter table rd_internal\.manager_authorizations enable row level security;/i);
  assert.match(sql, /alter table rd_internal\.manager_authorizations force row level security;/i);
  assert.match(sql, /revoke all on table rd_internal\.manager_authorizations from public,\s*anon,\s*authenticated;/i);
  assert.match(sql, /using \(false\)\s+with check \(false\)/i);

  // Helper function denies anon, anonymous Firebase sign_in_provider, empty sub, and defaults to STAFF
  assert.match(sql, /create or replace function public\.rd_get_food_menu_role\(\)/i);
  assert.match(sql, /v_sign_in_provider = 'anonymous'/i);
  assert.match(sql, /return 'STAFF';/i);
  assert.match(sql, /revoke all on function public\.rd_get_food_menu_role\(\) from public,\s*anon,\s*authenticated,\s*service_role;/i);
  assert.match(sql, /grant execute on function public\.rd_get_food_menu_role\(\) to service_role;/i);

  // Provisioning procedure prevents staff self-grant and restricts execution to service_role / DB admin
  assert.match(sql, /create or replace function public\.rd_provision_manager_role\(/i);
  assert.match(sql, /current_user in \('postgres',\s*'supabase_admin'\)/i);
  assert.match(sql, /Cannot revoke or demote the last active OWNER account/i);
  assert.match(sql, /revoke all on function public\.rd_provision_manager_role\(text,\s*text,\s*boolean,\s*text\) from public,\s*anon,\s*authenticated,\s*service_role;/i);
  assert.match(sql, /grant execute on function public\.rd_provision_manager_role\(text,\s*text,\s*boolean,\s*text\) to service_role;/i);
  assert.match(sql, /notify pgrst,\s*'reload schema';/i);
});

runTest('Release rd_edit_session_start_time SQL enforces anonymous JWT block, canonical sorted station locks, server allowOverride, bigint version, and linked booking sync', () => {
  const sql = fs.readFileSync(releaseMigrationPath, 'utf8');
  const fnMatch = sql.match(/create or replace function public\.rd_edit_session_start_time[\s\S]*?\$\$;/i);
  assert.ok(fnMatch, 'Expected release rd_edit_session_start_time function definition');
  const fnBody = fnMatch[0];

  // Security, anonymous rejection, & idempotency
  assert.match(fnBody, /security definer/i);
  assert.match(fnBody, /set search_path = public/i);
  assert.match(fnBody, /public\.is_rd_firebase_staff\(\)/);
  assert.match(fnBody, /v_sign_in_provider text := coalesce\(auth\.jwt\(\)->'firebase'->>'sign_in_provider', ''\)/i);
  assert.match(fnBody, /v_sign_in_provider = 'anonymous'/i);
  assert.match(fnBody, /from public\.mutation_receipts/i);
  assert.match(fnBody, /'SESSION_START_TIME_EDITED'/);

  // Canonical station -> session locking order + sorted transfer fallback loop
  const stationLockIdx = fnBody.search(/from public\.stations where id = v_station_id for update/i);
  const sessionLockIdx = fnBody.search(/from public\.sessions\s+where id = v_session_id\s+for update/i);
  assert.ok(stationLockIdx >= 0, 'Expected station row lock before overlap check');
  assert.ok(sessionLockIdx > stationLockIdx, 'Expected station lock before session row lock');
  assert.match(fnBody, /order by s_id asc/i);
  assert.match(fnBody, /order by st\.id asc\s+for update/i);

  // Safe bigint expectedVersion + optimistic concurrency errcode
  assert.match(fnBody, /v_expected_version bigint;/);
  assert.match(fnBody, /\(p_payload->>'expectedVersion'\)::bigint/);
  assert.match(fnBody, /errcode = '40001'/);

  // Safe overrideConflict parsing + server-enforced OWNER/ADMIN authorization + allowOverride flag
  assert.match(fnBody, /jsonb_typeof\(p_payload->'overrideConflict'\)/);
  assert.match(fnBody, /Invalid overrideConflict flag\./);
  assert.match(fnBody, /v_can_override_conflict/);
  assert.match(fnBody, /public\.rd_get_food_menu_role\(\) in \('OWNER', 'ADMIN'\)/i);
  assert.match(fnBody, /if v_override_conflict and not v_can_override_conflict/i);
  assert.match(fnBody, /'allowOverride',\s*v_can_override_conflict/i);

  // Paused + inactive guards with explicit errcodes
  assert.match(fnBody, /v_session\.status not in \('active', 'paused'\)/i);
  assert.match(fnBody, /v_session\.is_paused or v_session\.status = 'paused'/i);
  assert.match(fnBody, /Resume this session before correcting its start time\.' using errcode = '22023'/);

  // Safe timestamp parse + future server-clock check + same IST day + 10:00 AM–11:30 PM IST
  assert.match(fnBody, /exception when others then/i);
  assert.match(fnBody, /v_corrected_start > v_now/i);
  assert.match(fnBody, /Asia\/Kolkata/);
  assert.match(fnBody, /v_corrected_day <> v_session_day/i);
  assert.match(fnBody, /time '10:00'/i);
  assert.match(fnBody, /time '23:30'/i);

  // Regular Fixed: positive duration guard, pause seconds preserved, closing check, and conflict check
  assert.match(fnBody, /v_session\.planned_duration_minutes is null or v_session\.planned_duration_minutes <= 0/i);
  assert.match(fnBody, /make_interval\(mins => v_session\.planned_duration_minutes,\s*secs => v_pause_seconds\)/i);
  assert.match(fnBody, /v_corrected_end > v_close/i);
  assert.match(fnBody, /status in \('SCHEDULED', 'READY'\)/i);

  // Advance Booking: locks booking row, updates actual_start_time only, includes rd_booking_json in result
  assert.match(fnBody, /if v_session\.booking_id is not null then[\s\S]*?from public\.bookings where id = v_session\.booking_id for update[\s\S]*?update public\.sessions\s+set actual_start_time = v_corrected_start,\s+version = version \+ 1,\s+updated_at = v_now/i);
  assert.match(fnBody, /'booking',\s*public\.rd_booking_json\(v_session\.booking_id\)/i);
  assert.doesNotMatch(fnBody, /v_corrected_start\s*<\s*v_booking\.scheduled_start_time/i);
  assert.doesNotMatch(fnBody, /v_corrected_start\s*>\s*v_booking\.scheduled_end_time/i);

  // Security grants preserved (service_role only; called via rd_apply_mutation)
  assert.match(
    sql,
    /revoke all on function public\.rd_edit_session_start_time\(jsonb, text, timestamptz\) from public,\s*anon,\s*authenticated/i,
  );
  assert.match(
    sql,
    /grant execute on function public\.rd_edit_session_start_time\(jsonb, text, timestamptz\) to service_role;/i,
  );
  assert.match(sql, /notify pgrst,\s*'reload schema';/i);
});

runTest('Release rd_apply_mutation enforces sorted station row locks before dispatch and rejects anonymous Firebase JWTs', () => {
  const sql = fs.readFileSync(releaseMigrationPath, 'utf8');
  const fnMatch = sql.match(/create or replace function public\.rd_apply_mutation[\s\S]*?\$function\$;/i);
  assert.ok(fnMatch, 'Expected release rd_apply_mutation function definition');
  const fnBody = fnMatch[0];

  assert.match(fnBody, /v_sign_in_provider text := coalesce\(auth\.jwt\(\)->'firebase'->>'sign_in_provider', ''\)/i);
  assert.match(fnBody, /v_sign_in_provider = 'anonymous'/i);
  const stationLockIdx = fnBody.search(/from public\.stations st\s+where st\.id = any\(v_lock_station_ids\)\s+order by st\.id asc\s+for update/i);
  const dispatchEditIdx = fnBody.search(/public\.rd_edit_session_start_time\(/i);
  const dispatchCoreIdx = fnBody.search(/public\.rd_apply_mutation_core\(/i);
  assert.ok(stationLockIdx >= 0, 'Expected sorted station lock in rd_apply_mutation');
  assert.ok(dispatchEditIdx > stationLockIdx, 'Expected sorted station lock before rd_edit_session_start_time dispatch');
  assert.ok(dispatchCoreIdx > stationLockIdx, 'Expected sorted station lock before rd_apply_mutation_core dispatch');
  assert.match(fnBody, /rd_enforce_booking_food_pricing_guard/i);
  assert.match(fnBody, /rd_session_bill\.closure_mode/i);
  assert.match(sql, /revoke all on function public\.rd_apply_mutation\(text, jsonb, text, timestamptz\) from public,\s*anon;/i);
  assert.match(sql, /grant execute on function public\.rd_apply_mutation\(text, jsonb, text, timestamptz\) to authenticated,\s*service_role;/i);
});

runTest('API service prevents offline queuing for edit_session_start_time, passes expectedVersion/overrideConflict, and avoids false conflict flags', () => {
  const apiSrc = fs.readFileSync(apiPath, 'utf8');
  assert.match(apiSrc, /NON_QUEUEABLE_OPERATIONS[\s\S]*?'edit_session_start_time'/);
  assert.match(apiSrc, /export async function editSessionStartTimeApi\([\s\S]*?expectedVersion\?:\s*number[\s\S]*?overrideConflict\?:\s*boolean/);
  assert.match(apiSrc, /if \(NON_QUEUEABLE_OPERATIONS\.has\(operation\)\)/);
  assert.match(apiSrc, /if \(mutation\.operation === 'edit_session_start_time'\)/);
  assert.match(apiSrc, /conflict:\s*booleanValue\(rawResponse\.conflict,\s*Boolean\(result\.conflictData\)\)/);
});

runTest('EditStartTimeModal, ActiveSessionsView, SessionDetailView, CustomerDisplay, and useLiveSessions enforce allowOverride, double-submit guard, openedVersion, and realtime monotonicity', () => {
  const modalSrc = fs.readFileSync(modalPath, 'utf8');
  const activeSrc = fs.readFileSync(activeViewPath, 'utf8');
  const detailSrc = fs.readFileSync(detailViewPath, 'utf8');
  const publicSrc = fs.readFileSync(publicViewPath, 'utf8');
  const hookSrc = fs.readFileSync(liveHookPath, 'utf8');

  assert.match(modalSrc, /savingRef\s*=\s*useRef\(false\)/);
  assert.match(modalSrc, /openedVersion/);
  assert.match(modalSrc, /hasConcurrentUpdate/);
  assert.match(modalSrc, /expectedVersion,/);
  assert.match(modalSrc, /conflictRecord\?\.allowOverride === true/);
  assert.match(modalSrc, /isAtAutoEndThreshold/);
  assert.match(modalSrc, /confirmAutoEnd/);
  assert.match(modalSrc, /upcomingBookings/);
  assert.match(activeSrc, /<EditStartTimeModal[\s\S]*?previewNow=\{now\}/);
  assert.match(detailSrc, /<EditStartTimeModal[\s\S]*?previewNow=\{now\}/);
  assert.match(publicSrc, /isSessionEndedAtMidnight/);
  assert.match(hookSrc, /mergeRealtimeSessionUpdate/);
  assert.match(hookSrc, /SOCKET_EVENTS\.SESSION_UPDATED/);
});

console.log(`\nPhase 1 Edit Start Time checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
