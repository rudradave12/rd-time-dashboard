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

const migrationPath = path.join(rootDir, 'supabase', 'migrations', '20261221160000_rd_phase2_player_count_hardening.sql');
const apiPath = path.join(rootDir, 'client', 'src', 'services', 'api.ts');
const modalPath = path.join(rootDir, 'client', 'src', 'components', 'session', 'PlayerChangeModal.tsx');
const cssPath = path.join(rootDir, 'client', 'src', 'styles', 'player-adjustment-stitch.css');
const previewPath = path.join(rootDir, 'client', 'src', 'prototype', 'screens', 'LiveWorkspacePreview.tsx');

runTest('Player count hardening migration exists with balanced SQL blocks and strict security grants', () => {
  assert.ok(fs.existsSync(migrationPath), 'Expected 20261221160000_rd_phase2_player_count_hardening.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /^\s*--[\s\S]*?\bbegin;/i, 'Expected opening BEGIN');
  assert.match(sql, /\bcommit;\s*$/i, 'Expected closing COMMIT');
  const dollarDelimiters = sql.match(/\$\$|\$function\$/g) ?? [];
  assert.equal(dollarDelimiters.length % 2, 0, 'Expected balanced dollar-quote delimiters');

  assert.match(
    sql,
    /revoke all on function public\.rd_change_session_player_count\(jsonb,\s*text,\s*timestamptz\) from public,\s*anon,\s*authenticated,\s*service_role;/i,
  );
  assert.match(
    sql,
    /grant execute on function public\.rd_change_session_player_count\(jsonb,\s*text,\s*timestamptz\) to service_role;/i,
  );
  assert.match(sql, /revoke all on function public\.rd_apply_mutation\(text,\s*jsonb,\s*text,\s*timestamptz\) from public,\s*anon;/i);
  assert.match(sql, /grant execute on function public\.rd_apply_mutation\(text,\s*jsonb,\s*text,\s*timestamptz\) to authenticated,\s*service_role;/i);
  assert.match(sql, /notify pgrst,\s*'reload schema';/i);
});

runTest('rd_change_session_player_count enforces staff JWT, sorted locks, expectedVersion, active/paused status, capacity, and audit log', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const fnMatch = sql.match(/create or replace function public\.rd_change_session_player_count[\s\S]*?\$\$;/i);
  assert.ok(fnMatch, 'Expected rd_change_session_player_count function body');
  const fnBody = fnMatch[0];

  assert.match(fnBody, /security definer/i);
  assert.match(fnBody, /set search_path = public/i);
  assert.match(fnBody, /public\.is_rd_firebase_staff\(\)/);
  assert.match(fnBody, /v_sign_in_provider = 'anonymous'/i);

  const stationLockIdx = fnBody.search(/from public\.stations where id = v_station_id for update/i);
  const sessionLockIdx = fnBody.search(/from public\.sessions\s+where id = v_session_id\s+for update/i);
  assert.ok(stationLockIdx >= 0 && sessionLockIdx > stationLockIdx, 'Expected station -> session canonical lock order');

  assert.match(fnBody, /v_session\.status not in \('active', 'paused'\)/i);
  assert.match(fnBody, /v_expected_version bigint;/);
  assert.match(fnBody, /errcode = '40001'/);
  assert.match(fnBody, /coalesce\(v_station\.setup_type_id,\s*v_session\.setup_type_id\)/i);
  assert.match(fnBody, /v_new_count = any\(v_setup\.allowed_player_counts\)/i);
  assert.match(fnBody, /insert into public\.session_player_changes/i);
  assert.match(fnBody, /'PLAYER_COUNT_CHANGED'/);

  // Confirm rd_apply_mutation preserves Phase 1 edit_session_start_time AND dispatches change_player_count
  const mutMatch = sql.match(/create or replace function public\.rd_apply_mutation[\s\S]*?\$function\$;/i);
  assert.ok(mutMatch, 'Expected updated rd_apply_mutation');
  const mutBody = mutMatch[0];
  assert.match(mutBody, /if p_operation = 'edit_session_start_time' then[\s\S]*?public\.rd_edit_session_start_time\(/i);
  assert.match(mutBody, /if p_operation in \('change_player_count', 'change_players'\) then[\s\S]*?public\.rd_change_session_player_count\(/i);
});

runTest('API service reaches change_player_count in optimisticOperation and provides updateSessionPlayerCountApi with expectedVersion', () => {
  const apiSrc = fs.readFileSync(apiPath, 'utf8');
  assert.match(
    apiSrc,
    /operation\.includes\('session'\)\s*\|\|\s*operation === 'change_player_count'\s*\|\|\s*operation === 'change_players'/,
  );
  assert.match(apiSrc, /export async function updateSessionPlayerCountApi\(/);
  assert.match(apiSrc, /payload\.expectedVersion\s*=\s*options\.expectedVersion/);
  assert.match(apiSrc, /tv50_ps4/);
  assert.match(apiSrc, /32-ps4-d/);
});

runTest('PlayerChangeModal & LiveWorkspacePreview integrate Stitch Add/Remove Players controls, baseline red-state, and concurrency guards', () => {
  const modalSrc = fs.readFileSync(modalPath, 'utf8');
  const cssSrc = fs.readFileSync(cssPath, 'utf8');
  const previewSrc = fs.readFileSync(previewPath, 'utf8');

  assert.match(modalSrc, /useModalScrollLock/);
  assert.match(modalSrc, /savingRef\s*=\s*useRef\(false\)/);
  assert.match(modalSrc, /openedVersion/);
  assert.match(modalSrc, /hasConcurrentUpdate/);
  assert.match(modalSrc, /expectedVersion,/);
  assert.match(modalSrc, /resolveSessionPlayerBounds/);
  assert.match(modalSrc, /computePlayerCapacityMetrics/);
  assert.match(modalSrc, /isReducedBelowBaseline/);
  assert.match(modalSrc, /data-testid="player-adjustment-capsule-fill"/);
  assert.match(modalSrc, /onPreviewSave/);

  assert.match(cssSrc, /\.rd-pm-shell/);
  assert.match(cssSrc, /\.rd-pm-hero/);
  assert.match(cssSrc, /\.rd-pm-seat\.is-occupied/);
  assert.match(cssSrc, /\.rd-pm-capsule-fill\.is-reduce/);

  assert.match(previewSrc, /import \{ PlayerChangeModal \} from/);
  assert.match(previewSrc, /else if \(action === 'players'\)/);
  assert.match(previewSrc, /<PlayerChangeModal/);
});

console.log(`\nPhase 2 Player Adjustment checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
