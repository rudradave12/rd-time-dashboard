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
  } finally {
    dropIsolatedDb(db);
  }
});
