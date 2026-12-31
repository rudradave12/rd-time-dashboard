import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_UID,
  INACTIVE_UID,
  STAFF_UID,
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

const MIGRATION_STACK = [
  '20261226161547_rd_rbac_and_pricing_hardening.sql',
  '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
  '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
];

const OPTIONAL_20261226_STACK = [
  '20261226162157_rd_persistent_device_sessions.sql',
  '20261226162237_rd_pos_wallet_split_receivables.sql',
  '20261226162252_rd_security_definer_search_path_hardening.sql',
];

await runTestRunner('PHASE 5-7 PG17 LINKING, PROPAGATION, UNIFIED HISTORY & EXPIRY AUDIT SUITE', async (test) => {
  const db = createIsolatedProdCloneDb('rd_p57');
  try {
    // Verify baseline schema fingerprint matches live dlswlqfmxmcbqtdzsfjf snapshot
    const baselineFingerprint = JSON.parse(
      execSql(
        db,
        `SELECT jsonb_build_object(
          'base_tables_count', (SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public', 'rd_internal') AND table_type = 'BASE TABLE'),
          'columns_count', (SELECT count(*) FROM information_schema.columns WHERE table_schema IN ('public', 'rd_internal')),
          'functions_count', (SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'rd_internal')),
          'triggers_count', (SELECT count(*) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'rd_internal') AND NOT t.tgisinternal),
          'policies_count', (SELECT count(*) FROM pg_policies WHERE schemaname IN ('public', 'rd_internal'))
        );`,
      ),
    );
    assert.deepEqual(baselineFingerprint, {
      base_tables_count: 43,
      columns_count: 535,
      functions_count: 121,
      triggers_count: 36,
      policies_count: 32,
    });

    // Verify public.get_public_display() is executable by anon before migrations run (from complete live-prod baseline)
    const preAnonDisp = execSqlAllowError(db, `${anonSql()} SELECT public.get_public_display();`);
    assert.ok(preAnonDisp.ok, `Expected baseline public.get_public_display() executable by anon, got: ${preAnonDisp.output}`);

    // Seed pre-existing live-style RD-000001 record before migrations run
    const preLiveUuid = '4f12a5da-46b1-483b-8d41-e164fac7b92e';
    const preWalletUuid = '4f12a5da-46b1-483b-8d41-000000000001';
    execSql(
      db,
      `
      INSERT INTO public.wallet_members (
        id, member_id, full_name, mobile_number, membership_duration_months,
        membership_start_at, expires_at, membership_status, card_theme,
        registration_idempotency_key, registration_payload_hash, created_by, updated_by
      ) VALUES (
        '${preLiveUuid}'::uuid, 'RD-000001', 'Live Seed Member', '9800000001', 12,
        '2026-12-25T15:53:05+00', '2027-12-25T15:53:05.363227+00', 'ACTIVE', 'lavender',
        'live-seed-rd-000001', 'live-seed-hash', '${STAFF_UID}', '${STAFF_UID}'
      );
      INSERT INTO public.member_wallets (
        id, member_uuid, currency_code, balance_inr, wallet_status, created_by, updated_by
      ) VALUES (
        '${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'INR', 1000, 'ACTIVE', '${STAFF_UID}', '${STAFF_UID}'
      );
      INSERT INTO public.wallet_transactions (
        wallet_id, member_uuid, transaction_type, direction, amount_inr,
        previous_balance_inr, resulting_balance_inr, source_type, payment_method,
        idempotency_key, actor_uid, notes
      ) VALUES
        ('${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'TOP_UP', 'CREDIT', 500, 0, 500, 'MANUAL_TOP_UP', 'CASH', 'live-topup-1', '${STAFF_UID}', 'Live seed topup 1'),
        ('${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'TOP_UP', 'CREDIT', 500, 500, 1000, 'MANUAL_TOP_UP', 'UPI', 'live-topup-2', '${STAFF_UID}', 'Live seed topup 2');
      SELECT setval('public.rd_wallet_member_id_seq', 1, true);
      `,
    );

    for (const file of MIGRATION_STACK) {
      const mPath = path.join(migrationsDir, file);
      assert.ok(fs.existsSync(mPath), `Missing migration ${mPath}`);
      execSqlFile(db, mPath);
    }

    // Fixed IST test clock anchors so scheduler & transfer assertions remain 100% deterministic at any wall-clock hour
    const timeAnchors = JSON.parse(
      execSql(
        db,
        `WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS biz_date)
        SELECT jsonb_build_object(
          'bizDate', d.biz_date::text,
          'outsideNow', ((d.biz_date::timestamp + time '23:45') AT TIME ZONE 'Asia/Kolkata')::text,
          'insideNow', ((d.biz_date::timestamp + time '15:00') AT TIME ZONE 'Asia/Kolkata')::text,
          'startFuture', ((d.biz_date::timestamp + interval '1 day' + time '15:00') AT TIME ZONE 'Asia/Kolkata')::text,
          'endFuture', ((d.biz_date::timestamp + interval '1 day' + time '16:00') AT TIME ZONE 'Asia/Kolkata')::text,
          'dueStart', ((d.biz_date::timestamp + time '14:50') AT TIME ZONE 'Asia/Kolkata')::text,
          'dueEnd', ((d.biz_date::timestamp + time '15:50') AT TIME ZONE 'Asia/Kolkata')::text
        )
        FROM d;`,
      ),
    );

    const regA = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
          '{"fullName":"Vikram Rao","mobileNumber":"9811112222","gamerTag":"VikkiPS5","membershipDurationMonths":3}'::jsonb,
          'p57-reg-a'
        );`,
      ),
    );
    const memberAUuid = regA.member.memberUuid;
    const memberACode = regA.member.memberId;

    const regB = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
          '{"fullName":"Neha Shah","mobileNumber":"9822223333","membershipDurationMonths":1}'::jsonb,
          'p57-reg-b'
        );`,
      ),
    );
    const memberBUuid = regB.member.memberUuid;

    // Verify rd_update_wallet_member_profile succeeds on live GENERATED ALWAYS columns
    const updB = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_profile(
          '${regB.member.memberId}',
          '{"fullName":"Neha Patel","phone":"9822223399","gamerUsername":"@NehaGG"}'::jsonb
        );`,
      ),
    );
    assert.equal(updB.ok, true);
    assert.equal(updB.member.fullName, 'Neha Patel');

    const regBlocked = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
          '{"fullName":"Blocked User","mobileNumber":"9833334444","membershipDurationMonths":1}'::jsonb,
          'p57-reg-blk'
        );`,
      ),
    );
    execSql(
      db,
      `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${regBlocked.member.memberId}', 'BLOCK', 'Test block');`,
    );

    await test('1. Security hardening on linking, history, and expiry audit functions & table', async () => {
      const fnChecks = execSql(
        db,
        `SELECT p.proname || '|' || p.prosecdef || '|' || has_function_privilege('anon', p.oid, 'EXECUTE') || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE') || '|' || coalesce(array_to_string(p.proconfig, ','), '')
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'rd_link_record_wallet_member',
             'rd_get_wallet_member_history',
             'rd_get_wallet_member_profile',
             'rd_pos_bill_json',
             'rd_pos_create_bill',
             'rd_session_json',
             'rd_booking_json',
             'rd_process_due_wallet_expiries',
             'rd_sessions_propagate_wallet_member'
           )
         ORDER BY p.proname;`,
      ).split('\n').filter(Boolean);

      assert.equal(fnChecks.length, 9, `Expected 9 functions, got ${fnChecks.length}`);
      for (const row of fnChecks) {
        const [name, secdef, anonExec, authExec, cfg] = row.split('|');
        assert.equal(anonExec, 'false', `${name} must revoke anon EXECUTE`);
        assert.ok(cfg.includes('search_path=""'), `${name} must pin search_path="" (got ${cfg})`);
        if (name === 'rd_process_due_wallet_expiries' || name === 'rd_sessions_propagate_wallet_member') {
          assert.equal(authExec, 'false', `${name} must revoke authenticated EXECUTE`);
        } else {
          assert.equal(secdef, 'true', `${name} must be SECURITY DEFINER`);
          assert.equal(authExec, 'true', `${name} must allow authenticated EXECUTE`);
        }
      }

      // anon & inactive blocked from rd_link_record_wallet_member / rd_get_wallet_member_history
      const anonLink = execSqlAllowError(db, `${anonSql()} SELECT public.rd_link_record_wallet_member('SESSION', 'missing', '${memberACode}');`);
      assert.equal(anonLink.ok, false);
      assert.equal(anonLink.sqlstate, '42501');

      const inactHist = execSqlAllowError(db, `${jwtSql(INACTIVE_UID)} SELECT public.rd_get_wallet_member_history('${memberACode}', 20, 0);`);
      assert.equal(inactHist.ok, false);
      assert.equal(inactHist.sqlstate, '42501');

      // Direct SELECT on wallet_expiry_job_runs denied to authenticated and anon
      const tblPriv = execSql(
        db,
        `SELECT has_table_privilege('anon', 'public.wallet_expiry_job_runs', 'SELECT') || '|' ||
                has_table_privilege('authenticated', 'public.wallet_expiry_job_runs', 'SELECT') || '|' ||
                c.relrowsecurity || '|' || c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'wallet_expiry_job_runs';`,
      );
      assert.equal(tblPriv, 'false|false|true|true');

      // Public display endpoint intentionally retains anon EXECUTE
      const anonDisp = execSqlAllowError(db, `${anonSql()} SELECT public.get_public_display();`);
      assert.equal(anonDisp.ok, true, anonDisp.stderr);

      // Pre-seeded RD-000001 member preserved intact after full 20261225170000..20261225190000 stack
      const preProf = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('RD-000001');`));
      assert.equal(preProf.member.walletBalanceInr, 1000);
      assert.equal(preProf.member.membershipStatus, 'ACTIVE');
      assert.ok(String(preProf.member.expiresAt).startsWith('2027-12-25'));
      assert.equal(preProf.transactions.length, 2);
      assert.equal(
        execSql(db, `SELECT membership_duration_months FROM public.wallet_members WHERE member_id = 'RD-000001';`),
        '12',
      );
    });

    let billDirectId;
    let billLaterId;
    let billLaterNumber;

    await test('2. POS bills support optional memberId at creation and post-hoc linking without violating guard trigger', async () => {
      const b1 = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill(
            '${JSON.stringify({
              customerName: 'Vikram Rao',
              memberId: memberACode,
              lines: [{ setupId: '32-A', playerCount: 1, initialHours: 1, extensionCount: 0 }],
              payment: { mode: 'FULL_CASH', cashAmountInr: 100, upiAmountInr: 0 },
            }).replace(/'/g, "''")}'::jsonb,
            'p57-bill-direct-1',
            now()
          );`,
        ),
      );
      assert.equal(b1.ok, true);
      assert.equal(b1.bill.memberId, memberAUuid);
      assert.equal(b1.bill.memberCode, memberACode);
      billDirectId = b1.bill.id;

      // Second unlinked bill then linked via billNumber RD-XXXXX
      const b2 = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill(
            '{"customerName":"Late Link","lines":[{"setupId":"50-A","playerCount":2,"initialHours":1,"extensionCount":0}],"payment":{"mode":"FULL_UPI","cashAmountInr":0,"upiAmountInr":220}}'::jsonb,
            'p57-bill-later-1',
            now()
          );`,
        ),
      );
      billLaterId = b2.bill.id;
      billLaterNumber = b2.bill.billNumber;
      assert.equal(b2.bill.memberId, null);

      const linkPos = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('POS_BILL', '${billLaterNumber}', '${memberAUuid}');`,
        ),
      );
      assert.equal(linkPos.ok, true);
      assert.equal(linkPos.recordType, 'POS_BILL');
      assert.equal(linkPos.recordId, billLaterId);
      assert.equal(linkPos.memberId, memberAUuid);
      assert.equal(linkPos.memberCode, memberACode);
      assert.equal(linkPos.alreadyLinked, false);

      // Idempotent same-member link succeeds
      const reLink = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('POS_BILL', '${billLaterId}', '${memberACode}');`,
        ),
      );
      assert.equal(reLink.alreadyLinked, true);

      // Different-member link fails closed with 23505
      const conflictLink = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('POS_BILL', '${billLaterId}', '${memberBUuid}');`,
      );
      assert.equal(conflictLink.ok, false);
      assert.equal(conflictLink.sqlstate, '23505');

      // Blocked member rejected (42501)
      const blkLink = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('POS_BILL', '${billLaterId}', '${regBlocked.member.memberId}');`,
      );
      assert.equal(blkLink.ok, false);
      assert.equal(blkLink.sqlstate, '42501');

      const fetched = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_pos_get_bill('${billLaterNumber}');`));
      assert.equal(fetched.memberId, memberAUuid);
      assert.equal(fetched.memberCode, memberACode);
    });

    await test('3. Booking -> session propagation (manual insert, auto-start, split transfer) & post-hoc sync', async () => {
      // Seed booking 1 linked BEFORE session starts (tests auto-start propagation)
      execSql(
        db,
        `
        INSERT INTO public.bookings (
          id, station_id, setup_type_id, setup_title, platform, tier, player_count,
          scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
          customer_name, status, business_date, food_items, payment_status, paid_amount_inr
        ) VALUES (
          'bok-p57-auto-1', '50-ps5-a', 'tv50_ps5', '50" TV • PS5', 'PS5', null, 2,
          '${timeAnchors.bizDate}'::date,
          '${timeAnchors.dueStart}', '${timeAnchors.dueEnd}', 60,
          'Vikram Rao', 'SCHEDULED', '${timeAnchors.bizDate}'::date,
          '[{"name":"Maggi","quantity":2}]'::jsonb, 'PAID', 280
        ), (
          'bok-p57-stand-1', '50-ps5-b', 'tv50_ps5', '50" TV • PS5', 'PS5', null, 1,
          '${timeAnchors.bizDate}'::date,
          '${timeAnchors.startFuture}', '${timeAnchors.endFuture}', 60,
          'Vikram Rao', 'SCHEDULED', '${timeAnchors.bizDate}'::date,
          '[{"name":"Cold Coffee","quantity":1}]'::jsonb, 'UNPAID', 0
        );
        `,
      );

      // Link both bookings via RPC using memberCode & memberUuid
      const lb1 = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('BOOKING', 'bok-p57-auto-1', '${memberACode}');`));
      assert.equal(lb1.memberId, memberAUuid);
      const lb2 = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('BOOKING', 'bok-p57-stand-1', '${memberAUuid}');`));
      assert.equal(lb2.memberId, memberAUuid);

      const bokJson = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_booking_json('bok-p57-stand-1');`));
      assert.equal(bokJson.memberId, memberAUuid);
      assert.equal(bokJson.memberCode, memberACode);

      // Locked internal helper rd_auto_start_due_bookings_core() remains revoked even from service_role on live parity baseline
      const coreDenied = execSqlAllowError(db, `${serviceRoleSql()} SELECT public.rd_auto_start_due_bookings_core();`);
      assert.equal(coreDenied.ok, false);
      assert.equal(coreDenied.sqlstate, '42501');

      // Deterministic simulated PG17 clock override (search_path rd_test_clock, public, pg_catalog) for Test 3 only
      const clockControlledFunctions = [
        'public.rd_auto_start_due_bookings()',
        'public.rd_auto_end_midnight_sessions()',
        'public.rd_apply_mutation(text, jsonb, text, timestamp with time zone)',
        'public.rd_apply_mutation_core(text, jsonb, text, timestamp with time zone)',
        'public.rd_transfer_session_group(jsonb, text, timestamp with time zone)',
      ];
      execSql(
        db,
        `
        CREATE SCHEMA rd_test_clock;
        CREATE TABLE rd_test_clock.state (simulated_now timestamptz NOT NULL);
        INSERT INTO rd_test_clock.state (simulated_now) VALUES ('${timeAnchors.outsideNow}'::timestamptz);
        CREATE FUNCTION rd_test_clock.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$
          SELECT simulated_now FROM rd_test_clock.state LIMIT 1
        $$;
        GRANT USAGE ON SCHEMA rd_test_clock TO anon, authenticated, service_role;
        GRANT SELECT ON rd_test_clock.state TO anon, authenticated, service_role;
        GRANT EXECUTE ON FUNCTION rd_test_clock.now() TO anon, authenticated, service_role;
        ${clockControlledFunctions
          .map((fn) => `ALTER FUNCTION ${fn} SET search_path = rd_test_clock, public, pg_catalog;`)
          .join('\n        ')}
        `,
      );

      let autoStarted;
      try {
        // 3a. Verify outside-operating-hours guard deterministically at 23:45 IST
        const outsideRes = JSON.parse(execSql(db, `${serviceRoleSql()} SELECT public.rd_auto_start_due_bookings();`));
        assert.equal(outsideRes.notRun, 'outside-operating-hours', `Expected outside-hours skip at 23:45 IST: ${JSON.stringify(outsideRes)}`);
        assert.equal(outsideRes.count, 0);
        const stillScheduled = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_booking_json('bok-p57-auto-1');`));
        assert.equal(stillScheduled.status, 'SCHEDULED');

        // 3b. Advance simulated clock inside operating hours (15:00 IST) -> started session MUST inherit wallet_member_uuid!
        execSql(db, `UPDATE rd_test_clock.state SET simulated_now = '${timeAnchors.insideNow}'::timestamptz;`);
        const autoRes = JSON.parse(execSql(db, `${serviceRoleSql()} SELECT public.rd_auto_start_due_bookings();`));
        autoStarted = (autoRes.started || []).find((x) => x.bookingId === 'bok-p57-auto-1');
        assert.ok(autoStarted, `Expected bok-p57-auto-1 to auto-start: ${JSON.stringify(autoRes)}`);

        const sesAutoJson = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_session_json('${autoStarted.sessionId}');`));
        assert.equal(sesAutoJson.memberId, memberAUuid);
        assert.equal(sesAutoJson.memberCode, memberACode);

        // Direct helper rd_transfer_session_group remains restricted to service_role; clients route through rd_apply_mutation
        const directTransferDenied = execSqlAllowError(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_transfer_session_group('{}'::jsonb, 'p57-split-denied', '${timeAnchors.insideNow}'::timestamptz);`,
        );
        assert.equal(directTransferDenied.ok, false);
        assert.equal(directTransferDenied.sqlstate, '42501');

        // Split session via client gateway rd_apply_mutation('transfer_session_group', ...) -> child session MUST inherit wallet_member_uuid!
        const splitRes = JSON.parse(
          execSql(
            db,
            `${jwtSql(STAFF_UID)} SELECT public.rd_apply_mutation(
              'transfer_session_group',
              '${JSON.stringify({
                sessionId: autoStarted.sessionId,
                reason: 'Split for friend',
                markSourceOutOfService: false,
                overrideConflict: false,
                destinations: [
                  { stationId: '32-ps4-d', playerCount: 1, slots: ['P2'] },
                ],
              }).replace(/'/g, "''")}'::jsonb,
              'p57-split-1',
              '${timeAnchors.insideNow}'::timestamptz
            );`,
          ),
        );
        assert.equal(splitRes.ok, true, JSON.stringify(splitRes));
        const childSessions = splitRes.createdSessions || [];
        assert.equal(childSessions.length, 1);
        assert.equal(childSessions[0].memberId, memberAUuid);
        assert.equal(childSessions[0].memberCode, memberACode);
      } finally {
        execSql(
          db,
          `
          ${clockControlledFunctions
            .map((fn) => `ALTER FUNCTION ${fn} SET search_path TO 'public';`)
            .join('\n          ')}
          DROP SCHEMA IF EXISTS rd_test_clock CASCADE;
          `,
        );
      }

      // Attach food & completed session_bill on autoStarted.sessionId + test post-hoc SESSION link propagation
      const manualSesId = 'ses-p57-manual-link';
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time, final_end_time,
          status, customer_name, start_method, token_number, token_display, business_date
        ) VALUES (
          '${manualSesId}', '32-ps4-b', 'tv32_ps4', '32" TV • PS4', 'PS4', 1, 1,
          'FIXED', 60, now() - interval '70 minutes', now() - interval '10 minutes',
          now() - interval '70 minutes', now() - interval '10 minutes', now() - interval '10 minutes',
          'completed', 'Vikram Rao', 'MANUAL', 77, '#077', '${timeAnchors.bizDate}'::date
        );
        INSERT INTO public.session_food_orders (
          id, session_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
          quantity, source, created_by, updated_by, item_type_snapshot, category_id_snapshot
        ) VALUES (
          'sfo-p57-1', '${manualSesId}', 'maggi', 'Maggi', 'snacks_chaat', 'Snacks & Chaat',
          2, 'SESSION', '${STAFF_UID}', '${STAFF_UID}', 'FOOD', 'snacks_chaat'
        );
        INSERT INTO public.session_bills (
          id, bill_number, session_id, business_date, token_number, token_display,
          station_id, setup_name_snapshot, setup_title_snapshot, platform_snapshot, player_count_snapshot,
          customer_name_snapshot, actual_played_seconds, actual_duration_display,
          food_subtotal_inr, gameplay_amount_inr, final_total_inr, created_by
        ) VALUES (
          '11111111-1111-4111-8111-111111111111'::uuid, 'SB-00901', '${manualSesId}', '${timeAnchors.bizDate}'::date,
          77, '#077', '32-ps4-b', '32-B', '32" TV • PS4', 'PS4', 1,
          'Vikram Rao', 3600, '1h 00m', 120, 100, 220, '${STAFF_UID}'
        );
        `,
      );
      const linkSes = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('SESSION', '${manualSesId}', '${memberACode}');`),
      );
      assert.equal(linkSes.ok, true);
      assert.equal(linkSes.linkedSessionsCount, 1);

      // Post-hoc BOOKING linking also propagates to already-started sessions + split descendants
      execSql(
        db,
        `
        INSERT INTO public.bookings (
          id, station_id, setup_type_id, setup_title, platform, player_count,
          scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
          customer_name, status, session_id, business_date
        ) VALUES (
          'bok-p57-retro', '32-ps4-c', 'tv32_ps4', '32" TV • PS4', 'PS4', 1,
          '${timeAnchors.bizDate}'::date, now() - interval '90 minutes', now() - interval '30 minutes', 60,
          'Vikram Rao', 'SCHEDULED', null, '${timeAnchors.bizDate}'::date
        );
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          status, customer_name, booking_id, start_method, business_date
        ) VALUES (
          'ses-p57-retro-main', '32-ps4-c', 'tv32_ps4', '32" TV • PS4', 'PS4', 1, 1,
          'FIXED', 60, now() - interval '90 minutes', now() - interval '30 minutes',
          now() - interval '90 minutes', now() - interval '30 minutes',
          'completed', 'Vikram Rao', 'bok-p57-retro', 'MANUAL', '${timeAnchors.bizDate}'::date
        ), (
          'ses-p57-retro-split', '65-ps5-a', 'tv65_ps5', '65" TV • PS5', 'PS5', 1, 1,
          'FIXED', 60, now() - interval '85 minutes', now() - interval '30 minutes',
          now() - interval '85 minutes', now() - interval '30 minutes',
          'completed', 'Vikram Rao', null, 'MANUAL', '${timeAnchors.bizDate}'::date
        );
        UPDATE public.bookings SET status = 'COMPLETED', session_id = 'ses-p57-retro-main' WHERE id = 'bok-p57-retro';
        UPDATE public.sessions SET origin_session_id = 'ses-p57-retro-main', parent_session_id = 'ses-p57-retro-main' WHERE id = 'ses-p57-retro-split';
        `,
      );
      const retroLink = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('BOOKING', 'bok-p57-retro', '${memberAUuid}');`),
      );
      assert.equal(retroLink.linkedSessionsCount, 2, `Expected booking + split sessions linked: ${JSON.stringify(retroLink)}`);
    });

    await test('4. rd_get_wallet_member_history & rd_get_wallet_member_profile return unified read-only history & pagination', async () => {
      // Member A currently has:
      // - 2 POS_BILLs (b1 direct, b2 later)
      // - 5 SESSIONs (autoStarted, child split, manualSesId with SB-00901 + sfo, retro-main, retro-split)
      // - 1 unstarted standalone BOOKING (bok-p57-stand-1); started bookings excluded to avoid duplicate row
      const histAll = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_history('${memberACode}', 20, 0);`),
      );
      assert.equal(histAll.ok, true);
      assert.equal(histAll.memberId, memberAUuid);
      assert.equal(histAll.memberCode, memberACode);
      assert.equal(histAll.totalCount, 8, `Expected 8 history rows (2 POS + 5 sessions + 1 unstarted booking), got ${histAll.totalCount}: ${JSON.stringify(histAll.items)}`);
      assert.equal(histAll.hasMore, false);

      const sbItem = histAll.items.find((x) => x.sessionId === 'ses-p57-manual-link');
      assert.ok(sbItem);
      assert.equal(sbItem.recordType, 'SESSION');
      assert.equal(sbItem.billNumber, 'SB-00901');
      assert.equal(sbItem.gameplayAmountInr, 100);
      assert.equal(sbItem.foodSubtotalInr, 120);
      assert.equal(sbItem.totalAmountInr, 220);
      assert.equal(sbItem.foodItemsCount, 2);

      const bokItem = histAll.items.find((x) => x.recordType === 'BOOKING');
      assert.equal(bokItem.recordId, 'bok-p57-stand-1');
      assert.equal(bokItem.foodItemsCount, 1);

      // Pagination check
      const p1 = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_history('${memberACode}', 3, 0);`));
      const p2 = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_history('${memberACode}', 3, 3);`));
      const p3 = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_history('${memberACode}', 3, 6);`));
      assert.equal(p1.hasMore, true);
      assert.equal(p2.hasMore, true);
      assert.equal(p3.hasMore, false);
      assert.equal(p1.items.length + p2.items.length + p3.items.length, 8);

      // Enriched profile check
      const prof = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${memberACode}');`));
      assert.equal(prof.member.walletBalanceInr, 0, 'Unified linking/history must remain read-only wrt wallet balance');
      assert.equal(prof.linkedActivity.posBillsCount, 2);
      assert.equal(prof.linkedActivity.sessionsCount, 5);
      assert.equal(prof.linkedActivity.bookingsCount, 3);
      assert.equal(prof.linkedActivity.sessionBillsCount, 1);
      assert.equal(prof.linkedActivity.sessionGameplayInr, 100);
      assert.equal(prof.linkedActivity.foodOrdersCount, 1);
      assert.equal(prof.linkedActivity.foodSpentInr, 120);
      assert.equal(prof.historyItems.length, 8);
    });

    await test('5. Phase 7 wallet_expiry_job_runs logs service_role & scheduler sweeps without breaking compatibility', async () => {
      // Expire member B via overdue expires_at + opening credit
      const expMember = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
            '{"fullName":"Expiring Member","mobileNumber":"9844445555","membershipDurationMonths":1,"openingBalanceInr":350,"openingPaymentMethod":"CASH"}'::jsonb,
            'p57-reg-exp'
          );`,
        ),
      );
      execSql(
        db,
        `UPDATE public.wallet_members SET expires_at = now() - interval '2 hours' WHERE id = '${expMember.member.memberUuid}'::uuid;`,
      );

      const sweep1 = JSON.parse(
        execSql(db, `${serviceRoleSql()} SELECT public.rd_process_due_wallet_expiries(100);`),
      );
      assert.equal(sweep1.ok, true);
      assert.ok(typeof sweep1.runId === 'string' && sweep1.runId.length > 0);
      assert.equal(sweep1.processedCount, 1);
      assert.equal(sweep1.lockedCount, 1);
      assert.equal(sweep1.totalLockedAmountInr, 350);

      // Scheduler identity (postgres with empty JWT) runs idempotent zero-work sweep and records audit row
      const sweep2 = JSON.parse(
        execSql(db, `SELECT set_config('request.jwt.claims', '', true); SELECT public.rd_process_due_wallet_expiries(50);`),
      );
      assert.equal(sweep2.ok, true);
      assert.equal(sweep2.processedCount, 0);

      const auditRows = JSON.parse(
        execSql(
          db,
          `SELECT jsonb_agg(jsonb_build_object('id', id, 'actor', actor_identity, 'status', status, 'processed', processed_count, 'locked', locked_count, 'amt', total_locked_amount_inr) ORDER BY started_at ASC)
           FROM public.wallet_expiry_job_runs;`,
        ),
      );
      assert.equal(auditRows.length, 2);
      assert.equal(auditRows[0].actor, 'service_role');
      assert.equal(auditRows[0].status, 'SUCCEEDED');
      assert.equal(auditRows[0].processed, 1);
      assert.equal(auditRows[0].amt, 350);
      assert.equal(auditRows[1].actor, 'scheduler:postgres');
      assert.equal(auditRows[1].processed, 0);
    });

    await test('6. Reconciled 20261226162157..20261226162252 apply cleanly on top of 20261226161547..20261226162032 without regressions', async () => {
      for (const f of OPTIONAL_20261226_STACK) {
        const mPath = path.join(migrationsDir, f);
        assert.ok(fs.existsSync(mPath), `Missing migration ${mPath}`);
        execSqlFile(db, mPath);
      }

      // Verify wallet split + existing POS + pricing RBAC + profile history still all work together!
      const top = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_record_topup('${memberAUuid}'::uuid, 500, 'UPI', 'TXN-P57-SPLIT-1', 'Topup before split', 'p57-topup-1');`,
        ),
      );
      assert.equal(top.balanceInr, 500);

      const splitBill = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet('2026-12-26', 'Vikram Rao', '9811112222', 200, 0, 50, 0, 150, '${memberAUuid}'::uuid, 'PARTIAL_WALLET', 'p57-split-bill-1', false, 'Full stack test', 0);`,
        ),
      );
      assert.equal(splitBill.paymentStatus, 'PAID');
      assert.equal(splitBill.walletPaidInr, 150);

      const profAfterSplit = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${memberACode}');`));
      assert.equal(profAfterSplit.member.walletBalanceInr, 350);
      assert.equal(profAfterSplit.linkedActivity.posBillsCount, 3);
      assert.equal(profAfterSplit.historyItems.length, 9);

      // Pricing Admin RBAC still works after 20261226030000
      const stfDenied = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 210, 105, null, '50-A', true, null);`,
      );
      assert.equal(stfDenied.ok, false);
      assert.equal(stfDenied.sqlstate, '42501');

      const admAllowed = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 210, 105, null, '50-A', true, null);`,
      );
      assert.equal(admAllowed.ok, true, admAllowed.stderr);

      // Session takeover backend RPC from 20261226010000 works for service_role
      const sessClaim = JSON.parse(
        execSql(
          db,
          `${serviceRoleSql()} SELECT public.rd_backend_check_or_claim_staff_session('${ADMIN_UID}', 'sess-p57-test-device-001', 'device-p57-001', 'Chrome Win', 12);`,
        ),
      );
      assert.equal(sessClaim.status, 'CLAIMED');
    });
  } finally {
    dropIsolatedDb(db);
  }
});
