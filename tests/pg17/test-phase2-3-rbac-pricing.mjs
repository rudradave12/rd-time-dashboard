import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_UID,
  INACTIVE_UID,
  STAFF_UID,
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

const rawTargetMigration = process.env.RD_APPLY_PHASE23_MIGRATION;
const TARGET_MIGRATION =
  rawTargetMigration === 'none'
    ? ''
    : rawTargetMigration || '20261226161547_rd_rbac_and_pricing_hardening.sql';

await runTestRunner('PHASE 2 & 3 PG17 RBAC & GAMING PRICING TDD SUITE', async (test) => {
  const db = createIsolatedProdCloneDb('rd_p23');
  try {
    if (TARGET_MIGRATION) {
      const mPath = path.join(migrationsDir, TARGET_MIGRATION);
      assert.ok(fs.existsSync(mPath), `Missing migration ${mPath}`);
      execSqlFile(db, mPath);
    }

    // Seed synthetic bill + booking + active session for authorization testing
    const nowRes = JSON.parse(
      execSql(
        db,
        `SELECT jsonb_build_object(
          'nowIso', now(),
          'bizDate', (now() AT TIME ZONE 'Asia/Kolkata')::date::text,
          'simNowIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '15:00') AT TIME ZONE 'Asia/Kolkata',
          'simEditStartIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '14:35') AT TIME ZONE 'Asia/Kolkata',
          'startIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '11:00') AT TIME ZONE 'Asia/Kolkata',
          'sessStartIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '14:30') AT TIME ZONE 'Asia/Kolkata',
          'sessEndIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '15:30') AT TIME ZONE 'Asia/Kolkata',
          'bookStartIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '15:10') AT TIME ZONE 'Asia/Kolkata',
          'bookEndIso', (((now() AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '16:10') AT TIME ZONE 'Asia/Kolkata'
        );`,
      ),
    );
    const seedRes = JSON.parse(
      execSql(
        db,
        `
        ${jwtSql(STAFF_UID)}
        SELECT public.rd_pos_create_bill(
          '{"customerName":"Seed Customer","lines":[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}],"payment":{"mode":"FULL_CASH","cashAmountInr":100,"upiAmountInr":0}}'::jsonb,
          'seed-mut-bill-1',
          now()
        );
        `,
      ),
    );
    const billId = seedRes.bill.id;

    // Seed active session & conflicting upcoming booking for start-time conflict override tests
    execSql(
      db,
      `
      INSERT INTO public.sessions (
        id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
        mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
        status, customer_name, start_method, business_date
      ) VALUES (
        'ses-rbac-test-1', '65-ps5-a', 'tv65_ps5', '65" TV • PS5', 'PS5', null, 1, 1,
        'FIXED', 60,
        '${nowRes.sessStartIso}'::timestamptz, '${nowRes.sessEndIso}'::timestamptz,
        '${nowRes.sessStartIso}'::timestamptz, '${nowRes.sessEndIso}'::timestamptz,
        'active', 'Conflict Runner', 'MANUAL', '${nowRes.bizDate}'::date
      );
      INSERT INTO public.bookings (
        id, station_id, setup_type_id, setup_title, platform, tier, player_count,
        scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
        customer_name, status, business_date
      ) VALUES (
        'bok-rbac-conflict-1', '65-ps5-a', 'tv65_ps5', '65" TV • PS5', 'PS5', null, 1,
        '${nowRes.bizDate}'::date,
        '${nowRes.bookStartIso}'::timestamptz, '${nowRes.bookEndIso}'::timestamptz, 60,
        'Next Guest', 'SCHEDULED', '${nowRes.bizDate}'::date
      );
      `,
    );

    await test('1. rd_pos_require_admin() allows Firebase admin and rejects Firebase staff/anonymous/anon', async () => {
      const adm = execSqlAllowError(db, `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_require_admin();`);
      assert.equal(adm.ok, true, adm.stderr);
      assert.equal(adm.stdout.split('\n').pop().trim(), ADMIN_UID);

      const stf = execSqlAllowError(db, `${jwtSql(STAFF_UID)} SELECT public.rd_pos_require_admin();`);
      assert.equal(stf.ok, false);
      assert.equal(stf.sqlstate, '42501');

      const inact = execSqlAllowError(db, `${jwtSql(INACTIVE_UID)} SELECT public.rd_pos_require_admin();`);
      assert.equal(inact.ok, false);
      assert.equal(inact.sqlstate, '42501');

      const unk = execSqlAllowError(db, `${jwtSql(UNKNOWN_UID)} SELECT public.rd_pos_require_admin();`);
      assert.equal(unk.ok, false);
      assert.equal(unk.sqlstate, '42501');

      const anonRes = execSqlAllowError(db, `${anonSql()} SELECT public.rd_pos_require_admin();`);
      assert.equal(anonRes.ok, false);
      assert.equal(anonRes.sqlstate, '42501');

      const anonymousFb = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID, { provider: 'anonymous' })} SELECT public.rd_pos_require_admin();`,
      );
      assert.equal(anonymousFb.ok, false);
      assert.equal(anonymousFb.sqlstate, '42501');
    });

    await test('2. rd_can_override_session_conflict() & rd_edit_session_start_time overrideConflict use canonical Firebase admin', async () => {
      const admCan = execSqlAllowError(db, `${jwtSql(ADMIN_UID)} SELECT public.rd_can_override_session_conflict();`);
      assert.equal(admCan.ok, true, admCan.stderr);
      assert.equal(admCan.stdout.split('\n').pop().trim(), 't');

      const stfCan = execSqlAllowError(db, `${jwtSql(STAFF_UID)} SELECT public.rd_can_override_session_conflict();`);
      assert.equal(stfCan.ok, true, stfCan.stderr);
      assert.equal(stfCan.stdout.split('\n').pop().trim(), 'f');

      const anonCan = execSqlAllowError(db, `${anonSql()} SELECT public.rd_can_override_session_conflict();`);
      assert.equal(anonCan.ok, false, 'anon must not execute rd_can_override_session_conflict');
      assert.equal(anonCan.sqlstate, '42501');

      // Deterministic simulated IST clock (15:00 IST) for operating-hours conflict override tests
      execSql(
        db,
        `
        CREATE SCHEMA rd_test_clock;
        CREATE FUNCTION rd_test_clock.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$
          SELECT '${nowRes.simNowIso}'::timestamptz
        $$;
        GRANT USAGE ON SCHEMA rd_test_clock TO anon, authenticated, service_role;
        GRANT EXECUTE ON FUNCTION rd_test_clock.now() TO anon, authenticated, service_role;
        ALTER FUNCTION public.rd_edit_session_start_time(jsonb, text, timestamp with time zone)
          SET search_path = rd_test_clock, pg_catalog;
        `,
      );
      try {
        // Staff attempting overrideConflict:true must fail with 42501
        const stfOverride = execSqlAllowError(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_edit_session_start_time(
            jsonb_build_object('sessionId','ses-rbac-test-1','actualStartTime','${nowRes.simEditStartIso}','overrideConflict',true),
            'mut-stf-ov-1',
            '${nowRes.simNowIso}'::timestamptz
          );`,
        );
        assert.equal(stfOverride.ok, false);
        assert.equal(stfOverride.sqlstate, '42501');

        // Admin overriding same-IST-day conflict must succeed cleanly (without triggering future-time guard)
        const admOverride = execSqlAllowError(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_edit_session_start_time(
            jsonb_build_object('sessionId','ses-rbac-test-1','actualStartTime','${nowRes.simEditStartIso}','overrideConflict',true),
            'mut-adm-ov-1',
            '${nowRes.simNowIso}'::timestamptz
          );`,
        );
        assert.equal(admOverride.ok, true, admOverride.stderr);
      } finally {
        execSql(
          db,
          `
          ALTER FUNCTION public.rd_edit_session_start_time(jsonb, text, timestamp with time zone)
            SET search_path TO '';
          DROP SCHEMA IF EXISTS rd_test_clock CASCADE;
          `,
        );
      }
    });

    await test('3. POS financial report & bill correction/deletion enforce admin RBAC; staff retains bill create/list/get', async () => {
      // Staff denied on rd_pos_get_financials, rd_pos_correct_bill, rd_pos_delete_bill
      const finStaff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_get_financials('{"dateRange":"today"}'::jsonb);`,
      );
      assert.equal(finStaff.ok, false);
      assert.equal(finStaff.sqlstate, '42501');

      const corrStaff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_correct_bill(
          jsonb_build_object('billId','${billId}','correctionReason','Typo','customerName','Fixed','lines','[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}]'::jsonb,'cashAmountInr',100,'upiAmountInr',0),
          'mut-corr-stf',
          now()
        );`,
      );
      assert.equal(corrStaff.ok, false);
      assert.equal(corrStaff.sqlstate, '42501');

      const delStaff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_delete_bill(
          jsonb_build_object('billId','${billId}','acknowledged',true,'deletionReason','Staff try'),
          'mut-del-stf',
          now()
        );`,
      );
      assert.equal(delStaff.ok, false);
      assert.equal(delStaff.sqlstate, '42501');

      // Staff still allowed on rd_pos_list_bills and rd_pos_get_bill
      const listStaff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_list_bills('{"dateRange":"today"}'::jsonb);`,
      );
      assert.equal(listStaff.ok, true, listStaff.stderr);
      const getStaff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_get_bill('${billId}');`,
      );
      assert.equal(getStaff.ok, true, getStaff.stderr);

      // Admin allowed on rd_pos_get_financials, rd_pos_correct_bill, rd_pos_delete_bill
      const finAdm = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_get_financials('{"dateRange":"today"}'::jsonb);`,
      );
      assert.equal(finAdm.ok, true, finAdm.stderr);

      const corrAdm = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_correct_bill(
          jsonb_build_object('billId','${billId}','correctionReason','Customer name fix','customerName','Updated Name','lines','[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}]'::jsonb,'cashAmountInr',100,'upiAmountInr',0),
          'mut-corr-adm',
          now()
        );`,
      );
      assert.equal(corrAdm.ok, true, corrAdm.stderr);

      const delAdm = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill(
          jsonb_build_object('billId','${billId}','acknowledged',true,'deletionReason','Admin void test'),
          'mut-del-adm',
          now()
        );`,
      );
      assert.equal(delAdm.ok, true, delAdm.stderr);
    });

    await test('4. Gaming pricing RPCs enforce admin-only RBAC, validate inputs, preserve 30m/60m/120m rules, and audit', async () => {
      // Grants must revoke anon & PUBLIC
      const grantRows = execSql(
        db,
        `SELECT p.proname || '|' || has_function_privilege('anon', p.oid, 'EXECUTE') || '|' || coalesce(array_to_string(p.proconfig, ','), '')
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN ('rd_pos_update_pricing_rule','rd_pos_upsert_pricing_tier','rd_pos_delete_pricing_tier')
         ORDER BY p.proname;`,
      ).split('\n');
      assert.equal(grantRows.length, 3);
      for (const line of grantRows) {
        const [name, anonExec, cfg] = line.split('|');
        assert.equal(anonExec, 'false', `${name} must revoke anon EXECUTE`);
        assert.ok(cfg.includes('search_path=""'), `${name} must pin search_path="" (got ${cfg})`);
      }

      // Staff denied (42501) on update/upsert/delete pricing
      const stfUpd = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 210, 105, null, '50-A', true, null);`,
      );
      assert.equal(stfUpd.ok, false);
      assert.equal(stfUpd.sqlstate, '42501');

      const stfUps = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_upsert_pricing_tier('65_ps5', '65-A', null, 4, '[{"durationMinutes":30,"priceInr":200},{"durationMinutes":60,"priceInr":380}]'::jsonb, true);`,
      );
      assert.equal(stfUps.ok, false);
      assert.equal(stfUps.sqlstate, '42501');

      const stfDel = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_delete_pricing_tier('65_ps5', '65-A', 4);`,
      );
      assert.equal(stfDel.ok, false);
      assert.equal(stfDel.sqlstate, '42501');

      // Admin update succeeds & preserves 60m + 30m rates
      const admUpd = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 220, 110, null, '50-A', true, null);`,
      );
      assert.equal(admUpd.ok, true, admUpd.stderr);
      const updatedRow = execSql(
        db,
        `SELECT hourly_rate_inr || '|' || extension_rate_inr FROM public.pos_pricing_rules WHERE setup_id='50-A' AND player_count=1;`,
      );
      assert.equal(updatedRow, '220|110');

      // Unknown setupId in upsert must raise error instead of silently doing 0 rows
      const badSetup = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_upsert_pricing_tier('50_ps5', 'UNKNOWN-SETUP', null, 1, '[{"durationMinutes":30,"priceInr":100},{"durationMinutes":60,"priceInr":200}]'::jsonb, true);`,
      );
      assert.equal(badSetup.ok, false);

      // Console 2h pricing rejected on 50_ps5 (allowed only on regular_pc / pro_pc)
      const bad2h = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 220, 110, 400, '50-A', true, null);`,
      );
      assert.equal(bad2h.ok, false);

      // PC 2h option works cleanly on regular_pc
      const pcUpd = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_update_pricing_rule('regular_pc', 1, 95, 55, 165, null, true, null);`,
      );
      assert.equal(pcUpd.ok, true, pcUpd.stderr);

      // Upsert + delete temporary tier (e.g. player_count = 3 on 65-A if not present or upsert & delete)
      // Wait 65-A max_players = 4; check if 4p exists, delete & re-upsert cleanly
      const delAdm = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_pricing_tier('65_ps5', '65-A', 4);`,
      );
      assert.equal(delAdm.ok, true, delAdm.stderr);
      const reUps = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_upsert_pricing_tier('65_ps5', '65-A', null, 4, '[{"durationMinutes":30,"priceInr":200},{"durationMinutes":60,"priceInr":380}]'::jsonb, true);`,
      );
      assert.equal(reUps.ok, true, reUps.stderr);

      // Audit table must have logged changes
      const auditCount = Number(execSql(db, `SELECT count(*) FROM public.pos_pricing_rule_audit;`));
      assert.ok(auditCount >= 3, `Expected >= 3 pricing audit rows, got ${auditCount}`);
    });

    await test('5. Triggers & internal/remaining SECURITY DEFINER functions harden search_path="" and revoke anon', async () => {
      const checks = execSql(
        db,
        `SELECT p.proname || '|' || has_function_privilege('anon', p.oid, 'EXECUTE') || '|' || coalesce(array_to_string(p.proconfig, ','), '')
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'rd_pos_require_admin','rd_can_override_session_conflict','rd_edit_session_start_time',
             'rd_pos_delete_bill','rd_pos_correct_bill','rd_pos_get_financials',
             'rd_pos_create_bill','rd_pos_list_bills','rd_pos_get_bill','rd_pos_get_pricing_rules',
             'rd_sessions_track_segment_pause','refresh_station_status','sessions_refresh_station_status','set_updated_at'
           )
         ORDER BY p.proname;`,
      ).split('\n');
      for (const row of checks) {
        const [name, anonExec, cfg] = row.split('|');
        assert.equal(anonExec, 'false', `${name} must revoke anon EXECUTE`);
        assert.ok(cfg.includes('search_path=""'), `${name} must pin search_path="" (got ${cfg})`);
      }
    });
  } finally {
    dropIsolatedDb(db);
  }
});
