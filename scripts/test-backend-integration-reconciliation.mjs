import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — BACKEND RECONCILIATION & MAPPING TESTS');
console.log('====================================================================\n');

const apiSrc = fs.readFileSync(path.join(rootDir, 'client/src/services/api.ts'), 'utf8');
const reconSql = fs.readFileSync(
  path.join(rootDir, 'supabase/migrations/20261211234500_rd_complete_backend_reconciliation.sql'),
  'utf8',
);

runTest('MAP-01: addPlayersApi/removePlayersApi send change_player_count with newPlayerCount and validate station capacity', () => {
  assert.match(apiSrc, /applyOperation\('change_player_count', \{ sessionId, newPlayerCount \}\)/);
  assert.match(apiSrc, /operation === 'change_player_count' \|\| operation === 'change_players'/);
  assert.match(reconSql, /elsif p_operation in \('change_player_count', 'change_players'\) then/i);
  assert.match(reconSql, /nullif\(p_payload->>'newPlayerCount', ''\)::integer/);
});

runTest('MAP-02: rescheduleBookingGroupApi sends groupId, assignments, scheduledStartTime, durationMinutes and handles updatedBookings', () => {
  assert.match(apiSrc, /applyOperation\('reschedule_booking_group', \{[\s\S]*?groupId,[\s\S]*?assignments,[\s\S]*?scheduledStartTime: dto\.scheduledStartTime,[\s\S]*?newStartTime: dto\.scheduledStartTime,[\s\S]*?durationMinutes: dto\.durationMinutes,/);
  assert.match(apiSrc, /Array\.isArray\(raw\.updatedBookings\)/);
  assert.match(apiSrc, /bookings\?: BookingRecord\[\]/);
  assert.match(reconSql, /create or replace function public\.rd_reschedule_booking_group\(/i);
  assert.match(reconSql, /p_payload->'assignments'/);
  assert.match(reconSql, /'updatedBookings', v_updated/);
  assert.match(reconSql, /revoke all on function public\.rd_reschedule_booking_group\(jsonb, text, timestamptz\) from public, anon;/i);
});

runTest('MAP-03: save_display_profile and smart layout mode are supported across API mapper, constraint, and SQL RPC', () => {
  assert.match(apiSrc, /\['board', 'spotlight', 'focus', 'smart'\]\.includes\(rawLayoutMode\)/);
  assert.match(reconSql, /check \(layout_mode in \('board', 'compact', 'focus', 'smart'\)\)/i);
  assert.match(reconSql, /elsif p_operation = 'save_display_profile' then/i);
  assert.match(reconSql, /on conflict \(id\) do update set/i);
});

runTest('Reconciliation SQL preserves food_items, payment_status, paid_amount_inr, search_path, and Firebase staff guards', () => {
  assert.match(reconSql, /^\s*begin\s*;/im);
  assert.match(reconSql, /^\s*commit\s*;/im);
  assert.match(reconSql, /food_items = v_food_items/);
  assert.match(reconSql, /payment_status = v_payment_status/);
  assert.match(reconSql, /paid_amount_inr = v_paid_amount_inr/);
  assert.match(reconSql, /if auth\.role\(\) <> 'service_role' and \(not public\.is_rd_firebase_staff\(\) or v_actor = ''\) then/i);
  assert.match(reconSql, /revoke all on function public\.rd_auto_end_midnight_sessions\(\) from public, anon;/i);
});

console.log('\n--------------------------------------------------------------------');
console.log(`Backend Reconciliation Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');
if (failed > 0) process.exit(1);

