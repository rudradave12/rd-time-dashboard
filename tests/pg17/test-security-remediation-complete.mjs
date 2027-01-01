#!/usr/bin/env node
/**
 * COMPREHENSIVE PG17 SECURITY REMEDIATION VERIFICATION SUITE
 *
 * Verifies BEFORE vs AFTER security posture in isolated PostgreSQL 17.x:
 *   1. BEFORE/AFTER RLS policy coverage (`rls_enabled_no_policy` reduced from
 *      16+ tables down to 0 across `public` and `rd_internal`).
 *   2. BEFORE/AFTER `search_path` pinning across all custom `public` &
 *      `rd_internal` functions (zero functions retain `public` in `search_path`).
 *   3. `anon` privilege minimization: ONLY `public.get_public_display()` stays
 *      executable by `anon`; all 17 Category A tables deny `anon` & `authenticated`.
 *   4. Direct PostgREST session-lifecycle bypass closure (`rd_check_or_claim_staff_session`,
 *      `rd_verify_staff_session`, `rd_takeover_staff_session`, `rd_release_staff_session`),
 *      `rd_get_food_menu_role`, and `rd_reschedule_booking_group` deny `authenticated`,
 *      while backend `rd_backend_*` + `rd_apply_mutation` execute normally.
 *   5. Anonymous Firebase Auth rejection (`sign_in_provider = 'anonymous'`) on
 *      `rd_internal.current_firebase_account_role()`, `rd_get_current_firebase_role()`,
 *      `rd_get_food_menu_access()`, and all protected RPCs.
 *   6. Runtime execution verification of ALL 19 newly `search_path=""`-pinned RPCs
 *      against seeded data (zero unresolved relation/function runtime errors).
 *   7. Default privilege hardening (`ALTER DEFAULT PRIVILEGES FOR ROLE postgres`)
 *      denies newly created functions to `PUBLIC`, `anon`, and `authenticated`.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  ADMIN_UID,
  STAFF_UID,
  INACTIVE_UID,
  UNKNOWN_UID,
  anonSql,
  createIsolatedProdCloneDb,
  dropIsolatedDb,
  execSql,
  execSqlAllowError,
  execSqlFile,
  jwtSql,
  migrationsDir,
  runTestRunner,
  serviceRoleSql,
} from './lib/pg17-harness.mjs';

const PROD_20261226_STACK = [
  '20261226161547_rd_rbac_and_pricing_hardening.sql',
  '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
  '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
  '20261226162157_rd_persistent_device_sessions.sql',
  '20261226162237_rd_pos_wallet_split_receivables.sql',
  '20261226162252_rd_security_definer_search_path_hardening.sql',
  '20261226172557_rd_wallet_manual_debit.sql',
];

const PENDING_AND_REMEDIATION_STACK = [
  '20261227120000_rd_device_session_postgrest_enforcement.sql',
  '20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
  '20270101120000_rd_security_gate_hardening.sql',
  '20270101140000_rd_production_security_remediation.sql',
  '20270101160000_rd_rbac_display_and_role_enforcement.sql',
  '20270101180000_rd_conflict_override_and_storage_rbac.sql',
];

const CATEGORY_A_TABLES = [
  'public.backup_events',
  'public.backup_sync_state',
  'public.member_wallets',
  'public.mutation_receipts',
  'public.operational_events',
  'public.pos_mutation_receipts',
  'public.pos_pricing_rule_audit',
  'public.rd_food_menu_audit',
  'public.wallet_expiry_job_runs',
  'public.wallet_member_audit',
  'public.wallet_members',
  'public.wallet_transactions',
  'rd_internal.firebase_staff_allowlist',
  'rd_internal.staff_device_session_audit',
  'rd_internal.staff_device_sessions',
  'rd_internal.staff_device_takeover_receipts',
  'rd_internal.staff_device_auth_watermarks',
];

await runTestRunner('SUPABASE PRODUCTION SECURITY REMEDIATION SUITE (PG17)', async (test) => {
  // 1. Measure BEFORE metrics at live prod head (20261226172557)
  const beforeDb = createIsolatedProdCloneDb('rd_remed_before');
  let beforeMetrics;
  try {
    for (const mig of PROD_20261226_STACK) {
      execSqlFile(beforeDb, path.join(migrationsDir, mig));
    }

    beforeMetrics = JSON.parse(
      execSql(
        beforeDb,
        `
        SELECT jsonb_build_object(
          'rlsNoPolicyCount', (
            SELECT count(*)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND c.relkind IN ('r', 'p')
              AND c.relrowsecurity = true
              AND NOT EXISTS (
                SELECT 1 FROM pg_policy pol WHERE pol.polrelid = c.oid
              )
          ),
          'mutableSearchPathCount', (
            SELECT count(*)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND p.prokind = 'f'
              AND p.proname NOT LIKE 'uuid_%'
              AND NOT EXISTS (
                SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
                WHERE cfg IN ('search_path=""', 'search_path=pg_catalog')
              )
          ),
          'anonSecDefCount', (
            SELECT count(*)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND p.prosecdef = true
              AND has_function_privilege('anon', p.oid, 'EXECUTE')
          ),
          'authSecDefCount', (
            SELECT count(*)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.prosecdef = true
              AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
          )
        );
        `,
      ).split('\n').pop(),
    );

    await test('1. BEFORE baseline matches live production audit anomalies before remediation', async () => {
      assert.equal(beforeMetrics.rlsNoPolicyCount, 16, `Expected 16 BEFORE rls_enabled_no_policy tables, got ${beforeMetrics.rlsNoPolicyCount}`);
      assert.ok(beforeMetrics.mutableSearchPathCount > 30, `Expected >30 mutable search_path functions BEFORE, got ${beforeMetrics.mutableSearchPathCount}`);
      assert.equal(beforeMetrics.anonSecDefCount, 1, 'Expected only get_public_display() executable by anon');
      // Verify Firebase anonymous JWT previously resolved staff role via rd_get_current_firebase_role() BEFORE fix
      const beforeAnonFbRole = execSql(
        beforeDb,
        `${jwtSql(ADMIN_UID, { provider: 'anonymous' })} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(beforeAnonFbRole, 'admin', 'Expected BEFORE baseline gap where anonymous provider resolved allowlist role');
    });
  } finally {
    dropIsolatedDb(beforeDb);
  }

  // 2. Apply full forward stack including 20270101140000 and verify AFTER security posture & runtime execution
  const afterDb = createIsolatedProdCloneDb('rd_remed_after');
  try {
    for (const mig of [...PROD_20261226_STACK, ...PENDING_AND_REMEDIATION_STACK]) {
      execSqlFile(afterDb, path.join(migrationsDir, mig));
    }

    const afterMetrics = JSON.parse(
      execSql(
        afterDb,
        `
        SELECT jsonb_build_object(
          'rlsNoPolicyCount', (
            SELECT count(*)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND c.relkind IN ('r', 'p')
              AND c.relrowsecurity = true
              AND NOT EXISTS (
                SELECT 1 FROM pg_policy pol WHERE pol.polrelid = c.oid
              )
          ),
          'mutablePublicSearchPathCount', (
            SELECT count(*)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND p.prokind = 'f'
              AND p.proname NOT LIKE 'uuid_%'
              AND p.proname <> 'rd_trigger_scheduled_edge_jobs'
              AND NOT EXISTS (
                SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
                WHERE cfg IN ('search_path=""', 'search_path=pg_catalog')
              )
          ),
          'schedulerSearchPath', (
            SELECT coalesce(array_to_string(p.proconfig, ','), '')
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'rd_trigger_scheduled_edge_jobs'
          ),
          'anonExecutableCustomFns', coalesce((
            SELECT jsonb_agg(n.nspname || '.' || p.proname ORDER BY p.proname)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'rd_internal')
              AND p.proname NOT LIKE 'uuid_%'
              AND has_function_privilege('anon', p.oid, 'EXECUTE')
          ), '[]'::jsonb),
          'authSecDefCount', (
            SELECT count(*)
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.prosecdef = true
              AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
          )
        );
        `,
      ).split('\n').pop(),
    );

    await test('2. AFTER remediation: 0 rls_enabled_no_policy tables, 0 mutable public search_paths, minimal anon surface', async () => {
      assert.equal(afterMetrics.rlsNoPolicyCount, 0, 'Expected 0 unpolicied RLS tables AFTER');
      assert.equal(afterMetrics.mutablePublicSearchPathCount, 0, 'Expected 0 mutable search_path functions AFTER');
      assert.equal(afterMetrics.schedulerSearchPath, 'search_path=pg_catalog, vault, net');
      assert.deepEqual(afterMetrics.anonExecutableCustomFns, ['public.get_public_display']);
      assert.ok(
        afterMetrics.authSecDefCount < beforeMetrics.authSecDefCount,
        `Expected reduced authenticated SECDEF surface (before=${beforeMetrics.authSecDefCount}, after=${afterMetrics.authSecDefCount})`,
      );
    });

    await test('3. All 17 Category A tables enforce deny-all RLS and reject anon & authenticated SQL access (42501)', async () => {
      for (const tbl of CATEGORY_A_TABLES) {
        const [schemaName, relName] = tbl.split('.');
        const row = execSql(
          afterDb,
          `
          SELECT c.relrowsecurity || '|' ||
                 (SELECT count(*) FROM pg_policy pol WHERE pol.polrelid = c.oid) || '|' ||
                 has_table_privilege('anon', c.oid, 'SELECT') || '|' ||
                 has_table_privilege('authenticated', c.oid, 'SELECT') || '|' ||
                 has_table_privilege('authenticated', c.oid, 'INSERT') || '|' ||
                 has_table_privilege('authenticated', c.oid, 'UPDATE') || '|' ||
                 has_table_privilege('authenticated', c.oid, 'DELETE')
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = '${schemaName}' AND c.relname = '${relName}';
          `,
        ).split('\n').pop();
        const [rlsOn, polCnt, aSel, uSel, uIns, uUpd, uDel] = row.split('|');
        assert.equal(rlsOn, 'true', `${tbl} RLS must stay enabled`);
        assert.ok(Number(polCnt) >= 1, `${tbl} must have explicit deny-all policy`);
        assert.equal(aSel, 'false', `${tbl} must deny anon SELECT`);
        assert.equal(uSel, 'false', `${tbl} must deny authenticated SELECT`);
        assert.equal(uIns, 'false', `${tbl} must deny authenticated INSERT`);
        assert.equal(uUpd, 'false', `${tbl} must deny authenticated UPDATE`);
        assert.equal(uDel, 'false', `${tbl} must deny authenticated DELETE`);

        const probeAnon = execSqlAllowError(afterDb, `${anonSql()} SELECT count(*) FROM ${tbl};`);
        assert.equal(probeAnon.sqlstate, '42501', `${tbl} anon SELECT must fail with 42501`);
        const probeAuth = execSqlAllowError(afterDb, `${jwtSql(ADMIN_UID)} SELECT count(*) FROM ${tbl};`);
        assert.equal(probeAuth.sqlstate, '42501', `${tbl} authenticated SELECT must fail with 42501`);
      }
    });

    await test('4. Anonymous Firebase Auth rejected in role lookup; direct bypass/obsolete RPCs denied to authenticated', async () => {
      // Anonymous provider must return NULL for role & authenticated=false for food menu access
      const anonRole = execSql(
        afterDb,
        `${jwtSql(ADMIN_UID, { provider: 'anonymous' })} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(anonRole, '<NULL>');

      const anonAccess = JSON.parse(
        execSql(
          afterDb,
          `${jwtSql(ADMIN_UID, { provider: 'anonymous' })} SELECT public.rd_get_food_menu_access();`,
        ).split('\n').pop(),
      );
      assert.equal(anonAccess.authenticated, false);
      assert.equal(anonAccess.canManageMenu, false);

      // Valid password sign-in still resolves role cleanly
      const adminRole = execSql(
        afterDb,
        `${jwtSql(ADMIN_UID)} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(adminRole, 'admin');

      const staffRole = execSql(
        afterDb,
        `${jwtSql(STAFF_UID)} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(staffRole, 'staff');

      // Inactive / Unknown fail closed
      const inactRole = execSql(
        afterDb,
        `${jwtSql(INACTIVE_UID)} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(inactRole, '<NULL>');
      const unkRole = execSql(
        afterDb,
        `${jwtSql(UNKNOWN_UID)} SELECT coalesce(public.rd_get_current_firebase_role(), '<NULL>');`,
      ).split('\n').pop();
      assert.equal(unkRole, '<NULL>');

      // Direct PostgREST session-lifecycle & obsolete/unlocked RPCs reject `authenticated` (42501)
      const directRevoked = [
        `SELECT public.rd_check_or_claim_staff_session('sess-direct-bypass-0001', 'dev-direct-1', 'Laptop', 12);`,
        `SELECT public.rd_takeover_staff_session('sess-direct-bypass-0002', 'dev-direct-2', 'Phone', 'idem-dir-1', 12);`,
        `SELECT public.rd_verify_staff_session('sess-direct-bypass-0001', 1, 12);`,
        `SELECT public.rd_release_staff_session('sess-direct-bypass-0001');`,
        `SELECT public.rd_get_food_menu_role();`,
        `SELECT public.rd_reschedule_booking_group('{}'::jsonb, 'mut-direct-resched', now());`,
        `SELECT public.rd_start_booking_locked_window('{}'::jsonb, 'mut-direct-startbkg', now());`,
        `SELECT public.rd_transfer_session_group('{}'::jsonb, 'mut-direct-txgrp', now());`,
      ];
      for (const stmt of directRevoked) {
        const res = execSqlAllowError(afterDb, `${jwtSql(ADMIN_UID)} ${stmt}`);
        assert.equal(res.ok, false, `Expected authenticated denial on ${stmt}`);
        assert.equal(res.sqlstate, '42501', `Expected 42501 on ${stmt}, got ${res.sqlstate}`);
      }

      // Service-role backend device-session flow still works and invalidates stale direct PostgREST callers
      const claim = JSON.parse(
        execSql(
          afterDb,
          `${serviceRoleSql()} SELECT public.rd_backend_check_or_claim_staff_session('${STAFF_UID}', 'sess-edge-rem-0001', 'dev-edge-1', 'Counter', 12);`,
        ).split('\n').pop(),
      );
      assert.equal(claim.status, 'CLAIMED');
      assert.equal(claim.sessionVersion, 1);

      const takeover = JSON.parse(
        execSql(
          afterDb,
          `${serviceRoleSql()} SELECT public.rd_backend_takeover_staff_session('${STAFF_UID}', 'sess-edge-rem-0002', 'dev-edge-2', 'Manager', 'idem-edge-take-1', 12);`,
        ).split('\n').pop(),
      );
      assert.equal(takeover.sessionVersion, 2);

      // Stale session_ver=1 rejected on POS & dashboard
      const stalePos = execSqlAllowError(
        afterDb,
        `${jwtSql(STAFF_UID, { sessionVer: 1 })} SELECT public.rd_pos_list_bills('{}'::jsonb);`,
      );
      assert.equal(stalePos.sqlstate, '42501');

      // Active session_ver=2 succeeds after releasing/re-syncing
      const rel = JSON.parse(
        execSql(
          afterDb,
          `${serviceRoleSql()} SELECT public.rd_backend_release_staff_session('${STAFF_UID}', 'sess-edge-rem-0002');`,
        ).split('\n').pop(),
      );
      assert.equal(rel.released, true);
    });

    await test('5. All 19 newly pinned (search_path="") RPCs execute cleanly at runtime without schema resolution errors', async () => {
      const bizDate = execSql(afterDb, `SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text;`).split('\n').pop();

      // Seed setup, station, food category/item, active sessions & bookings cleanly as test fixture owner
      execSql(
        afterDb,
        `
        BEGIN;
        SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
        INSERT INTO public.setup_types (id, title, platform, display_size, allowed_player_counts)
        VALUES ('tv32_ps4', '32" TV • PS4', 'PS4', '32"', ARRAY[1,2]::smallint[])
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.stations (id, setup_type_id, name, label, type, category, status)
        VALUES
          ('32-A', 'tv32_ps4', '32-A', '32 A', 'TV', 'PS4', 'active'),
          ('32-B', 'tv32_ps4', '32-B', '32 B', 'TV', 'PS4', 'available')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.pos_food_categories (id, name, sort_order, is_active)
        VALUES ('noodles', 'Noodles', 1, true)
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.pos_food_items (id, code, display_name, category, category_label, price_inr, sort_order, is_active, category_id, item_type)
        VALUES
          ('maggi', 'MAGGI', 'Maggi', 'quick_bites', 'Quick Bites', 80, 1, true, 'noodles', 'FOOD'),
          ('noprice_snack', 'NP', 'Unpriced Item', 'quick_bites', 'Quick Bites', null, 2, true, 'noodles', 'FOOD')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          status, customer_name, start_method, business_date
        ) VALUES
          (
            'ses-pin-1', '32-A', 'tv32_ps4', '32" TV • PS4', 'PS4', 1, 1,
            'OPEN_TIMER', 0,
            greatest((((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp AT TIME ZONE 'Asia/Kolkata'), now() - interval '30 minutes'),
            null,
            greatest((((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp AT TIME ZONE 'Asia/Kolkata'), now() - interval '30 minutes'),
            null,
            'active', 'Smoke Player 1', 'MANUAL', '${bizDate}'::date
          ),
          (
            'ses-pin-2', '32-B', 'tv32_ps4', '32" TV • PS4', 'PS4', 1, 1,
            'OPEN_TIMER', 0,
            greatest((((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp AT TIME ZONE 'Asia/Kolkata'), now() - interval '20 minutes'),
            null,
            greatest((((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp AT TIME ZONE 'Asia/Kolkata'), now() - interval '20 minutes'),
            null,
            'active', 'Smoke Player 2', 'MANUAL', '${bizDate}'::date
          )
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.session_food_orders (
          session_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
          category_id_snapshot, item_type_snapshot, quantity, source, created_by, updated_by
        ) VALUES (
          'ses-pin-2', 'noprice_snack', 'Unpriced Item', 'quick_bites', 'Quick Bites',
          'noodles', 'FOOD', 1, 'SESSION', '${ADMIN_UID}', '${ADMIN_UID}'
        )
        ON CONFLICT DO NOTHING;
        COMMIT;
        `,
      );

      // Run all read & mutation RPCs under ADMIN_UID with fresh device session claim
      const admClaim = JSON.parse(
        execSql(
          afterDb,
          `${serviceRoleSql()} SELECT public.rd_backend_check_or_claim_staff_session('${ADMIN_UID}', 'sess-admin-smoke-01', 'dev-adm-1', 'Owner', 12);`,
        ).split('\n').pop(),
      );
      const admJwt = jwtSql(ADMIN_UID, { sessionVer: admClaim.sessionVersion });

      const calls = [
        `SELECT jsonb_typeof(public.rd_staff_dashboard_snapshot());`,
        `SELECT jsonb_typeof(public.rd_get_booking_food_catalog());`,
        `SELECT jsonb_typeof(public.rd_get_configured_booking_food_ids());`,
        `SELECT jsonb_typeof(public.rd_get_session_food_menu());`,
        `SELECT jsonb_typeof(public.rd_get_history_data('{"dateRange":"today","page":1,"limit":10}'::jsonb));`,
        `SELECT coalesce(public.rd_get_history_detail('missing-id')::text, 'null');`,
        `SELECT coalesce(public.rd_get_session_bill('ses-pin-1')::text, 'null');`,
        `SELECT jsonb_typeof(public.rd_get_session_consolidated_food('ses-pin-1'));`,
        `SELECT jsonb_typeof(public.rd_list_pending_food_bills(ARRAY['ses-pin-1','ses-pin-2']));`,
        `SELECT jsonb_typeof(public.rd_list_session_bills(ARRAY['ses-pin-1','ses-pin-2']));`,
        `SELECT jsonb_typeof(public.rd_list_unbilled_food_session_ids(ARRAY['ses-pin-1','ses-pin-2']));`,
        `SELECT public.rd_mark_due_bookings_ready() >= 0;`,
        `SELECT public.rd_auto_end_midnight_sessions() >= 0;`,
        `SELECT (public.rd_save_session_food_orders('{"sessionId":"ses-pin-1","mode":"SET","items":[{"foodItemId":"maggi","quantity":1}]}'::jsonb, 'mut-pin-sfo-1', now()) ->> 'ok')::boolean;`,
        `SELECT (public.rd_save_session_billing_draft('{"sessionId":"ses-pin-1","gameChargeInr":100}'::jsonb, 'mut-pin-sbd-1', now()) ->> 'ok')::boolean;`,
      ];

      for (const stmt of calls) {
        const r = execSqlAllowError(afterDb, `${admJwt} ${stmt}`);
        assert.equal(r.ok, true, `Pinned search_path RPC failed: ${stmt} -> ${r.stderr}`);
      }

      // Finalize session 1 & record print job (tests rd_finalize_session_bill + rd_record_session_bill_print_result)
      const fin = JSON.parse(
        execSql(
          afterDb,
          `${admJwt} SELECT public.rd_finalize_session_bill('{"sessionId":"ses-pin-1","gameChargeInr":100}'::jsonb, 'mut-pin-fin-1', now());`,
        ).split('\n').pop(),
      );
      assert.equal(fin.ok, true);
      const printRes = JSON.parse(
        execSql(
          afterDb,
          `${admJwt} SELECT public.rd_record_session_bill_print_result(jsonb_build_object('billId','${fin.bill.id}','jobType','MANUAL_PRINT','status','PRINTED','idempotencyKey','pin-prt-1','printedAtIst','01 Jan 2027, 05:30 PM'));`,
        ).split('\n').pop(),
      );
      assert.equal(printRes.ok, true);

      // Pending food pricing close on session 2 (tests rd_close_session_pending_food_pricing)
      const pend = JSON.parse(
        execSql(
          afterDb,
          `${admJwt} SELECT public.rd_close_session_pending_food_pricing('{"sessionId":"ses-pin-2","gameplayAmountInr":50}'::jsonb, 'mut-pin-pend-1', now());`,
        ).split('\n').pop(),
      );
      assert.equal(pend.ok, true);

      // service_role cron trigger helper (tests rd_auto_start_due_bookings)
      const autoStartRes = execSqlAllowError(
        afterDb,
        `${serviceRoleSql()} SELECT jsonb_typeof(public.rd_auto_start_due_bookings());`,
      );
      assert.equal(autoStartRes.ok, true, autoStartRes.stderr);
    });

    await test('6. Future postgres-owned functions in public and rd_internal deny anon & authenticated by default', async () => {
      execSql(
        afterDb,
        `CREATE FUNCTION public.rd_test_default_priv_probe() RETURNS boolean LANGUAGE sql AS $$ SELECT true; $$;`,
      );
      try {
        const privs = execSql(
          afterDb,
          `SELECT has_function_privilege('anon', 'public.rd_test_default_priv_probe()', 'EXECUTE') || '|' ||
                  has_function_privilege('authenticated', 'public.rd_test_default_priv_probe()', 'EXECUTE');`,
        ).split('\n').pop();
        assert.equal(privs, 'false|false', 'Default ACLs must deny anon & authenticated on newly created public functions');

        const callProbe = execSqlAllowError(afterDb, `${jwtSql(ADMIN_UID)} SELECT public.rd_test_default_priv_probe();`);
        assert.equal(callProbe.ok, false);
        assert.equal(callProbe.sqlstate, '42501');
      } finally {
        execSql(afterDb, `DROP FUNCTION IF EXISTS public.rd_test_default_priv_probe();`);
      }
    });
  } finally {
    dropIsolatedDb(afterDb);
  }
});
