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

const MIGRATION_STACK = [
  '20261226161547_rd_rbac_and_pricing_hardening.sql',
  '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
  '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
  '20261226162157_rd_persistent_device_sessions.sql',
  '20261226162237_rd_pos_wallet_split_receivables.sql',
  '20261226162252_rd_security_definer_search_path_hardening.sql',
  '20261226172557_rd_wallet_manual_debit.sql',
  '20261227120000_rd_device_session_postgrest_enforcement.sql',
  '20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
  '20270101120000_rd_security_gate_hardening.sql',
  '20270101140000_rd_production_security_remediation.sql',
  '20270101160000_rd_rbac_display_and_role_enforcement.sql',
  '20270101180000_rd_conflict_override_and_storage_rbac.sql',
];

function claimWithExtras(uid, { role = 'authenticated', iss = 'https://securetoken.google.com/rd-time-management-web', aud = 'rd-time-management-web', provider = 'password', sessionVer = null, authTime = null, extraClaims = {} } = {}) {
  const jwt = {
    role,
    iss,
    aud,
    ...(uid ? { sub: uid } : {}),
    ...(sessionVer !== null ? { session_ver: String(sessionVer) } : {}),
    ...(authTime !== null ? { auth_time: authTime } : {}),
    firebase: { sign_in_provider: provider },
    ...extraClaims,
  };
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', '${role}', false);
      PERFORM set_config('request.jwt.claims', '${JSON.stringify(jwt).replace(/'/g, "''")}', false);
    END $$;
    SET ROLE authenticated;
  `;
}

await runTestRunner('SECURITY GATE NEGATIVE REGRESSION SUITE (PG17)', async (test) => {
  const db = createIsolatedProdCloneDb('rd_secgate');
  try {
    for (const mig of MIGRATION_STACK) {
      execSqlFile(db, path.join(migrationsDir, mig));
    }

    // Seed one test member, one POS bill with wallet, and one session for target probes (never RD-000001)
    const reg = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Sec Probe","mobileNumber":"9777000111","membershipDurationMonths":1,"openingBalanceInr":500,"openingPaymentMethod":"CASH"}'::jsonb, 'sec-reg-1');`,
      ),
    );
    const memberUuid = reg.member.memberUuid;
    const memberCode = reg.member.memberId;

    const billRes = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet(current_date, 'Sec Probe', '9777000111', 200, 0, 0, 0, 200, '${memberUuid}'::uuid, 'FULL_WALLET', 'sec-pos-1', false, 'Sec test', 0);`,
      ),
    );
    const posBillId = billRes.billId;

    await test('1. Unauthenticated / anon rejected across all staff & internal RPCs, while get_public_display() returns zero PII', async () => {
      const disp = JSON.parse(execSql(db, `${anonSql()} SELECT public.get_public_display();`));
      assert.ok(Array.isArray(disp.sessions) && Array.isArray(disp.upcomingBookings));
      assert.doesNotMatch(JSON.stringify(disp), /9777000111|Sec Probe|RD-/i);

      for (const stmt of [
        `SELECT public.rd_pos_list_bills('{}'::jsonb);`,
        `SELECT public.rd_list_wallet_members(null, null, 20, 0);`,
        `SELECT public.rd_get_wallet_member_profile('${memberCode}');`,
        `SELECT public.rd_lookup_wallet_phone_matches('9777000111');`,
        `SELECT public.rd_food_menu_list_catalog(true);`,
        `SELECT public.rd_get_history_data('{}'::jsonb);`,
        `SELECT public.rd_session_has_unbilled_food('nonexistent-sess');`,
      ]) {
        const res = execSqlAllowError(db, `${anonSql()} ${stmt}`);
        assert.equal(res.ok, false, `anon must fail on ${stmt}`);
        assert.equal(res.sqlstate, '42501', `expected 42501 on ${stmt}, got ${res.sqlstate}`);
      }
      for (const stmt of [
        `SELECT public.rd_staff_dashboard_snapshot();`,
        `SELECT public.rd_backup_status();`,
      ]) {
        const res = execSqlAllowError(db, `${anonSql()} ${stmt}`);
        assert.equal(res.ok, false, `anon must fail on ${stmt}`);
        assert.equal(res.sqlstate, '42501');
      }
      // Valid Firebase JWT for un-allowlisted UID also fails closed (NULL) on snapshot & backup_status
      const unauthSnap = execSql(db, `${claimWithExtras(UNKNOWN_UID)} SELECT public.rd_staff_dashboard_snapshot() IS NULL;`);
      assert.equal(unauthSnap.split('\n').pop().trim(), 't');
      const unauthBk = execSql(db, `${claimWithExtras(UNKNOWN_UID)} SELECT public.rd_backup_status() IS NULL;`);
      assert.equal(unauthBk.split('\n').pop().trim(), 't');
    });

    await test('2. Active STAFF denied (42501) on ALL ADMIN-only RPCs including early food-menu writes & financial/void controls', async () => {
      const adminOnlyCalls = [
        `SELECT public.rd_food_menu_save_category('{"name":"Probe Cat","sortOrder":99}'::jsonb);`,
        `SELECT public.rd_food_menu_save_item('{"name":"Probe Item","categoryId":"noodles","itemType":"FOOD","priceInr":50,"sortOrder":99,"isActive":true}'::jsonb);`,
        `SELECT public.rd_food_menu_archive_category('{"id":"noodles"}'::jsonb);`,
        `SELECT public.rd_food_menu_archive_item('{"id":"missing_id"}'::jsonb);`,
        `SELECT public.rd_pos_delete_bill('{"billId":"${posBillId}","reason":"Staff attempt"}'::jsonb, 'stf-del-1', now());`,
        `SELECT public.rd_pos_get_financials('{}'::jsonb);`,
        `SELECT public.rd_pos_get_financial_reconciliation(current_date, current_date);`,
        `SELECT public.rd_pos_update_pricing_rule('50_ps5', 1, 999, 500);`,
        `SELECT public.rd_pos_upsert_pricing_tier('50_ps5', null, 1, 1, '[]'::jsonb, true);`,
        `SELECT public.rd_pos_delete_pricing_tier('50_ps5', null, 1);`,
        `SELECT public.rd_delete_unbilled_session('missing-sess', 'Staff attempt', null, 'stf-sess-del');`,
        `SELECT public.rd_void_session_bill('00000000-0000-4000-8000-000000000001'::uuid, 'Staff attempt', 'NONE', 0, 0, 'stf-sb-void');`,
        `SELECT public.rd_resolve_member_link_conflict('POS_BILL', '${posBillId}', '${memberCode}', 'Staff attempt');`,
        `SELECT public.rd_apply_mutation('save_display_profile', '{"id":"default","name":"Staff Tamper","selectedStationIds":[],"showUpcoming":false,"layoutMode":"board"}'::jsonb, 'stf-disp-1', now());`,
      ];
      for (const stmt of adminOnlyCalls) {
        const res = execSqlAllowError(db, `${jwtSql(STAFF_UID)} ${stmt}`);
        assert.equal(res.ok, false, `staff must be rejected on ${stmt}`);
        assert.equal(res.sqlstate, '42501', `expected 42501 for staff on ${stmt}, got ${res.sqlstate} (${res.stderr})`);
      }
      const adminDisp = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_apply_mutation('save_display_profile', '{"id":"default","name":"Main Display","selectedStationIds":[],"showUpcoming":true,"layoutMode":"board"}'::jsonb, 'adm-disp-1', now());`,
      );
      assert.equal(adminDisp.ok, true, `admin save_display_profile must succeed: ${adminDisp.stderr}`);
      const canOvr = execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_can_override_session_conflict();`);
      assert.equal(canOvr.split('\n').pop().trim(), 'f');
    });

    await test('3. Forged Firebase UID, foreign iss/aud, inactive user, anonymous provider & client-spoofed role claims rejected', async () => {
      for (const claimSql of [
        claimWithExtras(UNKNOWN_UID),
        claimWithExtras(INACTIVE_UID),
        claimWithExtras(ADMIN_UID, { iss: 'https://securetoken.google.com/evil-project' }),
        claimWithExtras(ADMIN_UID, { aud: 'evil-project' }),
        claimWithExtras(ADMIN_UID, { provider: 'anonymous' }),
        claimWithExtras(null),
      ]) {
        const r = execSqlAllowError(db, `${claimSql} SELECT public.rd_pos_get_financials('{}'::jsonb);`);
        assert.equal(r.ok, false);
        assert.equal(r.sqlstate, '42501');
        const lookup = execSqlAllowError(db, `${claimSql} SELECT public.rd_get_wallet_member_profile('${memberCode}');`);
        assert.equal(lookup.ok, false);
        assert.equal(lookup.sqlstate, '42501');
      }

      // Spoofing app role in JWT metadata must NEVER bypass rd_internal allowlist,
      // and authenticated wrappers + RLS table SELECTs must remain functional for valid staff/admin
      const spoofed = execSql(
        db,
        `${claimWithExtras(STAFF_UID, { extraClaims: { account_role: 'admin', app_role: 'admin' } })} SELECT public.rd_get_current_firebase_role() || '|' || public.is_rd_firebase_staff()::text || '|' || public.is_rd_firebase_admin()::text || '|' || (SELECT count(*) FROM public.pos_bills WHERE id = '${posBillId}'::uuid)::text;`,
      );
      assert.equal(spoofed.split('\n').pop().trim(), 'staff|true|false|1');

      const adminRec = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT (public.rd_pos_get_financial_reconciliation(current_date, current_date) ->> 'billedSalesInr')::bigint;`,
      );
      assert.equal(adminRec.ok, true);
    });

    await test('4. Wrong / revoked / stale device session_ver rejected across PostgREST RPCs', async () => {
      const t0 = Math.floor(Date.now() / 1000) - 20;
      const c1 = JSON.parse(
        execSql(db, `${serviceRoleSql()} SELECT public.rd_backend_check_or_claim_staff_session('${STAFF_UID}', 'sec-sess-11111111', 'sec-dev-1', 'Desk 1', 12);`),
      );
      assert.equal(c1.sessionVersion, 1);

      const c2 = JSON.parse(
        execSql(db, `${serviceRoleSql()} SELECT public.rd_backend_takeover_staff_session('${STAFF_UID}', 'sec-sess-22222222', 'sec-dev-2', 'Desk 2', 'sec-idem-2', 12);`),
      );
      assert.equal(c2.sessionVersion, 2);

      // Stale session_ver=1 and forged session_ver=999 must fail closed
      for (const ver of [1, 999, 'not-a-number']) {
        const res = execSqlAllowError(
          db,
          `${claimWithExtras(STAFF_UID, { sessionVer: ver, authTime: t0 })} SELECT public.rd_get_wallet_member_profile('${memberCode}');`,
        );
        assert.equal(res.ok, false);
        assert.equal(res.sqlstate, '42501');
      }
    });

    await test('5. Unexpected SECURITY DEFINER & private internal functions + direct private table reads fail closed', async () => {
      for (const stmt of [
        `SELECT public.rd_session_has_unbilled_food('any');`,
        `SELECT public.rd_food_catalog_version();`,
        `SELECT public.rd_session_billing_require_staff();`,
        `SELECT public.rd_backend_verify_staff_session('${STAFF_UID}', 'x', 1, 12);`,
        `SELECT public.rd_backend_mark_session_ver_enforced('${STAFF_UID}', true, 0);`,
        `SELECT * FROM public.wallet_members LIMIT 1;`,
        `SELECT * FROM public.member_wallets LIMIT 1;`,
        `SELECT * FROM public.wallet_transactions LIMIT 1;`,
        `SELECT * FROM public.wallet_member_audit LIMIT 1;`,
        `SELECT * FROM public.backup_events LIMIT 1;`,
        `SELECT * FROM public.mutation_receipts LIMIT 1;`,
        `SELECT * FROM rd_internal.firebase_staff_allowlist LIMIT 1;`,
        `SELECT * FROM rd_internal.staff_device_sessions LIMIT 1;`,
      ]) {
        const res = execSqlAllowError(db, `${jwtSql(ADMIN_UID)} ${stmt}`);
        assert.equal(res.ok, false, `Admin client role must be denied on ${stmt}`);
        assert.equal(res.sqlstate, '42501', `Expected 42501 on ${stmt}, got ${res.sqlstate}`);
      }
    });

    await test('6. Duplicate mutation_id & duplicate wallet reversal protections hold under admin void flow', async () => {
      const void1 = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill('{"billId":"${posBillId}","acknowledged":true,"deletionReason":"Sec void test"}'::jsonb, 'sec-void-mut-1', now());`,
        ),
      );
      assert.equal(void1.ok, true);
      assert.equal(void1.deleteMode, 'VOID_REVERSAL');

      // Idempotent replay with same mutation_id returns original result cleanly with only 1 reversal tx
      const replay = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill('{"billId":"${posBillId}","acknowledged":true,"deletionReason":"Sec void test"}'::jsonb, 'sec-void-mut-1', now());`,
        ),
      );
      assert.equal(replay.ok, true);
      assert.equal(replay.deleteMode, 'VOID_REVERSAL');

      // Second distinct mutation_id trying to void/reverse the same bill again must fail
      const dupVoid = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill('{"billId":"${posBillId}","acknowledged":true,"deletionReason":"Second void"}'::jsonb, 'sec-void-mut-2', now());`,
      );
      assert.equal(dupVoid.ok, false);

      const revCount = Number(
        execSql(
          db,
          `RESET ROLE; SELECT count(*) FROM public.wallet_transactions WHERE pos_bill_id = '${posBillId}'::uuid AND transaction_type = 'REVERSAL';`,
        ),
      );
      assert.equal(revCount, 1);
    });

    await test('7. Conflict overrides (overrideConflict / allowConflict) denied (42501) for Staff across session, transfer, booking & group reschedule, allowed for Admin, and rd-member-avatars DELETE restricted on members/*', async () => {
      // Seed clean booking/session fixtures in PostgreSQL without wall-clock flakiness
      const istTomorrow = execSql(db, `SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + 1)::text;`).split('\n').pop();
      const bkgStart = `${istTomorrow}T16:00:00+05:30`;

      // Conflict-free create_booking by Staff succeeds
      const okBkg = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_apply_mutation('create_booking', '{"stationId":"50-ps5-a","playerCount":1,"customerName":"Fair Booking","scheduledStartTime":"${bkgStart}","durationMinutes":60}'::jsonb, 'sec-bkg-ok-1', now());`,
        ),
      );
      assert.equal(okBkg.ok, true);
      const bkgId = okBkg.booking.id;

      // Staff passing overrideConflict:true / allowConflict:true must FAIL CLOSED with 42501 across every path
      const staffOverrideAttempts = [
        `SELECT public.rd_apply_mutation('create_session', '{"stationId":"50-ps5-a","playerCount":1,"mode":"FIXED","plannedDurationMinutes":60,"overrideConflict":true}'::jsonb, 'sec-ovr-cs', now());`,
        `SELECT public.rd_apply_mutation('extend_session', '{"sessionId":"ses-none","addedMinutes":30,"overrideConflict":true}'::jsonb, 'sec-ovr-ext', now());`,
        `SELECT public.rd_apply_mutation('transfer_session', '{"sessionId":"ses-none","targetStationId":"50-ps5-b","overrideConflict":true}'::jsonb, 'sec-ovr-ts', now());`,
        `SELECT public.rd_apply_mutation('transfer_session_group', '{"sessionId":"ses-none","destinations":[{"stationId":"50-ps5-b","playerCount":1}],"overrideConflict":true}'::jsonb, 'sec-ovr-tsg', now());`,
        `SELECT public.rd_apply_mutation('create_booking', '{"stationId":"50-ps5-a","playerCount":1,"customerName":"Override Probe","scheduledStartTime":"${bkgStart}","durationMinutes":60,"allowConflict":true}'::jsonb, 'sec-ovr-cb', now());`,
        `SELECT public.rd_apply_mutation('update_booking', '{"bookingId":"${bkgId}","allowConflict":true}'::jsonb, 'sec-ovr-ub', now());`,
        `SELECT public.rd_apply_mutation('reschedule_booking', '{"bookingId":"${bkgId}","scheduledStartTime":"${bkgStart}","durationMinutes":60,"allowConflict":true}'::jsonb, 'sec-ovr-rb', now());`,
        `SELECT public.rd_apply_mutation('reschedule_booking_group', '{"assignments":[{"bookingId":"${bkgId}","stationId":"50-ps5-b"}],"scheduledStartTime":"${bkgStart}","durationMinutes":60,"overrideConflict":true}'::jsonb, 'sec-ovr-rbg', now());`,
        `SELECT public.rd_apply_mutation('start_booking', '{"bookingId":"${bkgId}","overrideConflict":true}'::jsonb, 'sec-ovr-sb', now());`,
      ];
      for (const stmt of staffOverrideAttempts) {
        const res = execSqlAllowError(db, `${jwtSql(STAFF_UID)} ${stmt}`);
        assert.equal(res.ok, false, `Staff override must fail: ${stmt}`);
        assert.equal(res.sqlstate, '42501', `Expected 42501 for staff override on ${stmt}, got ${res.sqlstate} (${res.stderr})`);
      }

      // Invalid boolean flag string rejected cleanly with 22023
      const badFlagRes = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_apply_mutation('create_booking', '{"stationId":"50-ps5-a","playerCount":1,"scheduledStartTime":"${bkgStart}","durationMinutes":60,"allowConflict":"not-bool"}'::jsonb, 'sec-ovr-badflag', now());`,
      );
      assert.equal(badFlagRes.ok, false);
      assert.equal(badFlagRes.sqlstate, '22023');

      // Direct execute on unlocked sub-dispatchers remains restricted to service_role
      for (const stmt of [
        `SELECT public.rd_start_booking_locked_window('{}'::jsonb, 'sec-dir-sb', now());`,
        `SELECT public.rd_transfer_session_group('{}'::jsonb, 'sec-dir-tsg', now());`,
        `SELECT public.rd_reschedule_booking_group('{}'::jsonb, 'sec-dir-rbg', now());`,
      ]) {
        const dirRes = execSqlAllowError(db, `${jwtSql(ADMIN_UID)} ${stmt}`);
        assert.equal(dirRes.ok, false);
        assert.equal(dirRes.sqlstate, '42501', `Expected 42501 for direct call ${stmt}`);
      }

      // Overlapping booking without allowConflict returns conflict:true for Staff (no bypass)
      const staffConflict = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_apply_mutation('create_booking', '{"stationId":"50-ps5-a","playerCount":1,"customerName":"Overlap Staff","scheduledStartTime":"${bkgStart}","durationMinutes":60}'::jsonb, 'sec-bkg-con-1', now());`,
        ),
      );
      assert.equal(staffConflict.ok, false);
      assert.equal(staffConflict.conflict, true);

      // Admin CAN create an explicitly overridden overlapping booking
      const admOverlap = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_apply_mutation('create_booking', '{"stationId":"50-ps5-a","playerCount":1,"customerName":"Overlap Admin","scheduledStartTime":"${bkgStart}","durationMinutes":60,"allowConflict":true}'::jsonb, 'sec-bkg-adm-1', now());`,
        ),
      );
      assert.equal(admOverlap.ok, true);

      // Storage bucket DELETE policy: staff can delete drafts/*, CANNOT delete members/*; admin CAN delete members/*
      const storagePolicyNames = execSql(
        db,
        `RESET ROLE; SELECT coalesce(string_agg(policyname, ',' ORDER BY policyname), '') FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd = 'DELETE';`,
      ).split('\n').pop();
      assert.equal(storagePolicyNames, 'rd_wallet_avatar_admin_delete,rd_wallet_avatar_staff_draft_delete');

      execSql(
        db,
        `
        RESET ROLE;
        GRANT USAGE ON SCHEMA storage TO authenticated;
        GRANT SELECT, DELETE ON storage.objects TO authenticated;
        DROP POLICY IF EXISTS rd_wallet_avatar_staff_read ON storage.objects;
        CREATE POLICY rd_wallet_avatar_staff_read ON storage.objects FOR SELECT TO authenticated
          USING (bucket_id = 'rd-member-avatars' AND public.is_rd_firebase_staff());
        INSERT INTO storage.buckets (id, name, public)
        VALUES ('rd-member-avatars', 'rd-member-avatars', false)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO storage.objects (bucket_id, name) VALUES
          ('rd-member-avatars', 'drafts/staff1/temp.webp'),
          ('rd-member-avatars', 'members/m1/avatar.webp');
        `,
      );
      const staffDelMemberCount = Number(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} WITH deleted AS (DELETE FROM storage.objects WHERE bucket_id = 'rd-member-avatars' AND name = 'members/m1/avatar.webp' RETURNING 1) SELECT count(*) FROM deleted;`,
        ).split('\n').pop(),
      );
      assert.equal(staffDelMemberCount, 0, 'Staff DELETE on permanent members/* avatar must delete 0 rows via RLS');

      const staffDelDraftCount = Number(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} WITH deleted AS (DELETE FROM storage.objects WHERE bucket_id = 'rd-member-avatars' AND name = 'drafts/staff1/temp.webp' RETURNING 1) SELECT count(*) FROM deleted;`,
        ).split('\n').pop(),
      );
      assert.equal(staffDelDraftCount, 1, 'Staff DELETE on temporary drafts/* avatar cleanup must remain allowed');

      const adminDelMemberCount = Number(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} WITH deleted AS (DELETE FROM storage.objects WHERE bucket_id = 'rd-member-avatars' AND name = 'members/m1/avatar.webp' RETURNING 1) SELECT count(*) FROM deleted;`,
        ).split('\n').pop(),
      );
      assert.equal(adminDelMemberCount, 1, 'Admin DELETE on members/* avatar must be allowed');
    });
  } finally {
    dropIsolatedDb(db);
  }
});
