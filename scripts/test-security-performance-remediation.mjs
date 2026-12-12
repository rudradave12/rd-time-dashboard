import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

if (fs.existsSync(path.join(rootDir, '.env'))) {
  process.loadEnvFile?.(path.join(rootDir, '.env'));
}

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

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.message : String(err)}`);
    failed += 1;
  }
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — SECURITY & PERFORMANCE REMEDIATION TESTS');
console.log('====================================================================\n');

const migPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261212100000_rd_security_and_performance_remediation.sql',
);
const migSql = fs.readFileSync(migPath, 'utf8');

runTest('Migration wraps atomic DDL/DCL inside BEGIN/COMMIT and reloads PostgREST schema', () => {
  assert.match(migSql, /^\s*begin\s*;/im);
  assert.match(migSql, /^\s*commit\s*;/im);
  assert.match(migSql, /notify\s+pgrst\s*,\s*'reload schema'/i);
  assert.doesNotMatch(migSql, /auth\.role\(\)\s*=\s*'authenticated'\s*(?:$|\)|;)/im);
});

runTest('Migration drops exact 3 redundant *_token indexes and retains *_date_token indexes', () => {
  assert.match(migSql, /drop index if exists public\.idx_booking_groups_token;/i);
  assert.match(migSql, /drop index if exists public\.idx_bookings_token;/i);
  assert.match(migSql, /drop index if exists public\.idx_sessions_token;/i);
  assert.doesNotMatch(migSql, /drop index if exists public\.idx_booking_groups_date_token/i);
  assert.doesNotMatch(migSql, /drop index if exists public\.idx_bookings_date_token/i);
  assert.doesNotMatch(migSql, /drop index if exists public\.idx_sessions_date_token/i);
  assert.doesNotMatch(migSql, /drop extension.*pg_net/i);
});

runTest('Migration revokes anon on all staff RPCs & revokes authenticated on internal/cron/edge functions', () => {
  const mustRevokeAnonAndAuth = [
    'rls_auto_enable()',
    'rd_queue_backup_event()',
    'rd_trigger_scheduled_edge_jobs()',
    'rd_auto_start_due_bookings()',
    'rd_auto_start_due_bookings_core()',
    'rd_claim_backup_events(integer)',
    'rd_complete_backup_event(text, boolean, text)',
    'rd_set_backup_sync_state(boolean, boolean, text, boolean)',
    'rd_apply_mutation_core(text, jsonb, text, timestamp with time zone)',
    'rd_edit_session_start_time(jsonb, text, timestamp with time zone)',
    'rd_reschedule_booking_group(jsonb, text, timestamp with time zone)',
    'rd_start_booking_locked_window(jsonb, text, timestamp with time zone)',
    'rd_transfer_session(jsonb, text, timestamp with time zone)',
    'rd_conflict_json(text, text, jsonb, jsonb, integer, text)',
    'rd_record_mutation_result(text, text, text, text, jsonb, jsonb, text, timestamp with time zone)',
    'rd_generate_daily_token(date)',
    'rd_get_or_create_group_token(text, date)',
    'rd_pos_bill_json(uuid)',
    'rd_pos_calculate_validated_lines(jsonb)',
    'rd_pos_next_rd_bill_id()',
    'rd_pos_record_mutation_result(text, text, uuid, text, jsonb, text, timestamp with time zone)',
    'rd_pos_require_staff()',
  ];
  for (const sig of mustRevokeAnonAndAuth) {
    const escaped = sig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`revoke all on function public\\.${escaped} from public, anon, authenticated(?:, service_role)?;`, 'i');
    assert.match(
      migSql,
      pattern,
      `Missing revoke on ${sig}`,
    );
  }
  assert.ok(migSql.includes('grant execute on function public.get_public_display() to anon, authenticated, service_role;'));
});

const rawUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
const baseUrl = rawUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
const pubKey = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();

if (baseUrl && pubKey) {
  async function callAnonRpc(fnName, body = {}) {
    const resp = await fetch(`${baseUrl}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: {
        apikey: pubKey,
        Authorization: `Bearer ${pubKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: resp.status, text, json };
  }

  await runAsyncTest('LIVE anon get_public_display() returns 200 OK with strictly anonymized fields', async () => {
    const res = await callAnonRpc('get_public_display');
    assert.equal(res.status, 200, `Expected 200 on get_public_display, got ${res.status}: ${res.text}`);
    assert.ok(res.json && typeof res.json === 'object', 'Payload must be JSON object');
    assert.ok('sessions' in res.json && 'upcomingBookings' in res.json, 'Must include TV display arrays');
    const serialized = JSON.stringify(res.json);
    assert.doesNotMatch(serialized, /customerPhone|paidAmountInr|paymentStatus|foodItems/i);
  });

  await runAsyncTest('LIVE anon POST /rest/v1/rpc/* denies execution on all staff, POS, internal, and scheduler RPCs', async () => {
    const deniedForAnon = [
      ['rd_apply_mutation', { p_operation: 'unknown_probe', p_payload: {} }],
      ['rd_apply_mutation_core', { p_operation: 'unknown_probe', p_payload: {} }],
      ['rd_auto_end_midnight_sessions', {}],
      ['rd_auto_start_due_bookings', {}],
      ['rd_auto_start_due_bookings_core', {}],
      ['rd_backup_status', {}],
      ['rd_booking_json', { p_booking_id: 'probe' }],
      ['rd_claim_backup_events', { p_limit: 1 }],
      ['rd_complete_backup_event', { p_backup_event_id: 'probe', p_succeeded: false }],
      ['rd_conflict_json', { p_station_id: 'probe', p_type: 'X', p_entity_a: {}, p_entity_b: {}, p_overlap_minutes: 0, p_warning: 'X' }],
      ['rd_edit_session_start_time', { p_payload: {} }],
      ['rd_food_menu_archive_category', { p_payload: {} }],
      ['rd_food_menu_archive_item', { p_payload: {} }],
      ['rd_food_menu_list_catalog', { p_include_inactive: true }],
      ['rd_food_menu_save_category', { p_payload: {} }],
      ['rd_food_menu_save_item', { p_payload: {} }],
      ['rd_generate_daily_token', { p_business_date: '2026-12-12' }],
      ['rd_get_booking_food_catalog', {}],
      ['rd_get_food_menu_access', {}],
      ['rd_get_or_create_group_token', { p_group_id: 'g', p_business_date: '2026-12-12' }],
      ['rd_mark_due_bookings_ready', {}],
      ['rd_pos_bill_json', { p_bill_id: '00000000-0000-0000-0000-000000000000' }],
      ['rd_pos_calculate_validated_lines', { p_lines: [] }],
      ['rd_pos_correct_bill', { p_payload: {} }],
      ['rd_pos_create_bill', { p_payload: {} }],
      ['rd_pos_delete_bill', { p_payload: {} }],
      ['rd_pos_get_bill', { p_bill_id: 'RD-00001' }],
      ['rd_pos_get_financials', { p_filter: {} }],
      ['rd_pos_get_pricing_rules', {}],
      ['rd_pos_list_bills', { p_filter: {} }],
      ['rd_pos_next_rd_bill_id', {}],
      ['rd_record_mutation_result', { p_mutation_id: 'm', p_entity_type: 'E', p_entity_id: 'e', p_operation: 'o', p_payload: {}, p_result: {}, p_actor_uid: 'a', p_client_timestamp: new Date().toISOString() }],
      ['rd_reschedule_booking_group', { p_payload: {} }],
      ['rd_session_json', { p_session_id: 'probe' }],
      ['rd_set_backup_sync_state', { p_configured: false }],
      ['rd_staff_dashboard_snapshot', {}],
      ['rd_start_booking_locked_window', { p_payload: {} }],
      ['rd_transfer_session', { p_payload: {} }],
    ];

    for (const [fn, payload] of deniedForAnon) {
      const res = await callAnonRpc(fn, payload);
      assert.ok(
        res.status === 401 || res.status === 403 || res.status === 404 || res.json?.code === '42501',
        `Expected anon rejection on ${fn}, got HTTP ${res.status}: ${res.text}`,
      );
    }
  });

  await runAsyncTest('LIVE anon GET /rest/v1/* direct table reads return 0 rows on protected operational and POS tables', async () => {
    for (const tbl of ['bookings', 'sessions', 'booking_groups', 'pos_bills', 'pos_bill_payments', 'daily_token_sequences', 'mutation_receipts', 'operational_events']) {
      const resp = await fetch(`${baseUrl}/rest/v1/${tbl}?select=*&limit=1`, {
        headers: { apikey: pubKey, Authorization: `Bearer ${pubKey}` },
      });
      const text = await resp.text();
      if (resp.status === 200) {
        const rows = JSON.parse(text);
        assert.equal(rows.length, 0, `Anon direct SELECT leaked rows from ${tbl}`);
        await runAsyncTest('LIVE PostgREST rejects foreign Firebase-project JWTs and keeps removed admin provisioning endpoints unavailable', async () => {
    const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const foreignJwt = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
      iss: 'https://securetoken.google.com/other-firebase-project',
      aud: 'other-firebase-project',
      sub: 'foreign_user_123',
      role: 'authenticated',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.invalid_signature`;

    for (const fn of ['rd_get_food_menu_access', 'rd_food_menu_list_catalog', 'rd_food_menu_save_item']) {
      const resp = await fetch(`${baseUrl}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: {
          apikey: pubKey,
          Authorization: `Bearer ${foreignJwt}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.ok(
        resp.status === 401 || resp.status === 403,
        `Foreign project JWT must be rejected on ${fn}, got HTTP ${resp.status}`,
      );
    }

    const removedRpcResp = await callAnonRpc('rd_food_menu_upsert_admin', { p_payload: {} });
    assert.ok(
      removedRpcResp.status === 404 || removedRpcResp.status === 401 || removedRpcResp.status === 403,
      `Removed RPC rd_food_menu_upsert_admin must remain unavailable, got ${removedRpcResp.status}`,
    );

    const removedTblResp = await fetch(`${baseUrl}/rest/v1/rd_food_menu_admins?select=*&limit=1`, {
      headers: { apikey: pubKey, Authorization: `Bearer ${pubKey}` },
    });
    assert.equal(removedTblResp.status, 404, `Removed table rd_food_menu_admins must return 404, got ${removedTblResp.status}`);
  });
} else {
        assert.ok(resp.status === 401 || resp.status === 403, `Unexpected status ${resp.status} on ${tbl}`);
      }
    }
  });
  await runAsyncTest('LIVE PostgREST rejects foreign Firebase-project JWTs and keeps removed admin provisioning endpoints unavailable', async () => {
    const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const foreignJwt = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
      iss: 'https://securetoken.google.com/other-firebase-project',
      aud: 'other-firebase-project',
      sub: 'foreign_user_123',
      role: 'authenticated',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.invalid_signature`;

    for (const fn of ['rd_get_food_menu_access', 'rd_food_menu_list_catalog', 'rd_food_menu_save_item']) {
      const resp = await fetch(`${baseUrl}/rest/v1/rpc/${fn}`, {
        method: 'POST',
        headers: {
          apikey: pubKey,
          Authorization: `Bearer ${foreignJwt}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.ok(
        resp.status === 401 || resp.status === 403,
        `Foreign project JWT must be rejected on ${fn}, got HTTP ${resp.status}`,
      );
    }

    const removedRpcResp = await callAnonRpc('rd_food_menu_upsert_admin', { p_payload: {} });
    assert.ok(
      removedRpcResp.status === 404 || removedRpcResp.status === 401 || removedRpcResp.status === 403,
      `Removed RPC rd_food_menu_upsert_admin must remain unavailable, got ${removedRpcResp.status}`,
    );

    const removedTblResp = await fetch(`${baseUrl}/rest/v1/rd_food_menu_admins?select=*&limit=1`, {
      headers: { apikey: pubKey, Authorization: `Bearer ${pubKey}` },
    });
    assert.equal(removedTblResp.status, 404, `Removed table rd_food_menu_admins must return 404, got ${removedTblResp.status}`);
  });
} else {
  console.log('  [SKIP] Live HTTP anon probes skipped (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY missing)');
}

console.log('\n--------------------------------------------------------------------');
console.log(`Security & Performance Remediation Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');
if (failed > 0) process.exit(1);
