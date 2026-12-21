import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const migrationName = '20261221140000_rd_edit_start_backend_validation_and_player_events.sql';
const migrationPath = path.join(migrationDir, migrationName);

assert.ok(fs.existsSync(migrationPath), 'The edit-start hardening migration must exist.');
const migration = fs.readFileSync(migrationPath, 'utf8');
const editStartFunction = migration.match(
  /create or replace function public\\.rd_edit_session_start_time[\\s\\S]*?\\n\\$\\$;/i,
)?.[0];

assert.ok(editStartFunction, 'The migration must replace rd_edit_session_start_time.');

assert.match(editStartFunction, /where id = p_payload->>'sessionId' for update/i, 'The session row must be locked during correction.');
assert.match(editStartFunction, /v_corrected_start\\s*>\\s*v_now/i, 'Future start timestamps must be rejected using server time.');
assert.match(editStartFunction, /expectedVersion/i, 'The RPC must reject stale session versions when supplied.');
assert.match(editStartFunction, /v_session\\.status\\s*<>\\s*'active'/i, 'Only active sessions may be corrected.');
assert.match(editStartFunction, /v_session\\.is_paused/i, 'Paused sessions must be rejected server-side.');
assert.match(editStartFunction, /time '10:00'/i, 'The 10:00 AM operating start boundary must be validated.');
assert.match(editStartFunction, /time '23:30'/i, 'The 11:30 PM operating close boundary must be validated.');
assert.match(
  editStartFunction,
  /make_interval\\(secs\\s*=>\\s*greatest\\(0,\\s*coalesce\\(v_session\\.total_pause_seconds,\\s*0\\)\\)\\)/i,
  'Fixed-session end calculation must retain accumulated pause time.',
);
assert.match(editStartFunction, /v_corrected_end\\s*>\\s*v_close/i, 'Fixed sessions must not be recalculated past closing.');
assert.match(editStartFunction, /v_session\\.booking_id is null/i, 'The regular fixed-session validation must exclude linked bookings.');
assert.match(
  editStartFunction,
  /current_end_time\\s*=\\s*case when v_session\\.booking_id is null then v_corrected_end else v_session\\.current_end_time end/i,
  'Linked booking end timestamps must be preserved without adding booked-window validation.',
);
assert.doesNotMatch(editStartFunction, /v_corrected_start\\s*<\\s*v_booking\\.scheduled_start_time/i);
assert.doesNotMatch(editStartFunction, /v_corrected_start\\s*>=\\s*v_booking\\.scheduled_end_time/i);
assert.doesNotMatch(editStartFunction, /from public\\.bookings\\s+where id = v_session\\.booking_id/i);

const api = fs.readFileSync(path.join(root, 'client/src/services/api.ts'), 'utf8');
assert.match(api, /SESSION_PLAYER_REMOVED/, 'Player reductions must emit the removal event.');
assert.match(api, /lastPlayerChange\\.delta\\s*<\\s*0/i, 'Realtime player event type must follow the recorded delta.');

const playerModal = fs.readFileSync(path.join(root, 'client/src/components/session/PlayerChangeModal.tsx'), 'utf8');
assert.match(playerModal, /tv50_ps4/, '50-inch PS4 must allow its configured two-player capacity.');
assert.doesNotMatch(playerModal, /Currently:|Max:/, 'The player adjustment sheet should not repeat excess session details.');

const sessionDetail = fs.readFileSync(path.join(root, 'client/src/components/views/SessionDetailView.tsx'), 'utf8');
assert.match(sessionDetail, /session\\.playerChanges\\.map/, 'Session Details must display the recorded player-change history.');
assert.match(sessionDetail, /change\\.timestamp/, 'Each player-change history row must expose its event timestamp.');
assert.match(sessionDetail, /change\\.newPlayerCount/, 'Each player-change history row must show the new player count.');

console.log('RD EDIT START + PLAYER CHANGE HARDENING: all assertions passed.');
