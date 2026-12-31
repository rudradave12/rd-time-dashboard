import assert from 'node:assert/strict';
import path from 'node:path';
import {
  ADMIN_UID,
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

const APPLIED_20261226_STACK = [
  '20261226161547_rd_rbac_and_pricing_hardening.sql',
  '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
  '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
  '20261226162157_rd_persistent_device_sessions.sql',
  '20261226162237_rd_pos_wallet_split_receivables.sql',
  '20261226162252_rd_security_definer_search_path_hardening.sql',
  '20261226172557_rd_wallet_manual_debit.sql',
];

const ENFORCEMENT_MIGRATION = '20261227120000_rd_device_session_postgrest_enforcement.sql';

function jwtWithClaims(uid, { pgRole = 'authenticated', sessionVer = null, authTime = null } = {}) {
  const claims = {
    role: pgRole,
    iss: 'https://securetoken.google.com/rd-time-management-web',
    aud: 'rd-time-management-web',
    sub: uid,
    firebase: { sign_in_provider: 'password' },
    ...(sessionVer !== null ? { session_ver: String(sessionVer) } : {}),
    ...(authTime !== null ? { auth_time: Number(authTime) } : {}),
  };
  return `
    DO $$ BEGIN
      PERFORM set_config('request.jwt.claim.role', '${pgRole}', false);
      PERFORM set_config('request.jwt.claims', '${JSON.stringify(claims).replace(/'/g, "''")}', false);
    END $$;
    SET ROLE ${pgRole};
  `;
}

await runTestRunner('TASK D.2 (POSTGREST STALE SESSION) & TASK F (POPULATED PUBLIC DISPLAY PRIVACY)', async (test) => {
  // 1. Reproduce baseline PostgREST bypass on exact current 81-migration stack (BEFORE 20261227120000)
  const baselineDb = createIsolatedProdCloneDb('rd_d2_pre');
  try {
    for (const mig of APPLIED_20261226_STACK) {
      execSqlFile(baselineDb, path.join(migrationsDir, mig));
    }

    await test('0. Baseline (pre-20261227120000) reproduces stale-session direct PostgREST bypass after takeover', async () => {
      const claim1 = JSON.parse(
        execSql(baselineDb, `${jwtWithClaims(STAFF_UID, { authTime: 1700000100 })} SELECT public.rd_check_or_claim_staff_session('sess-baseline-d1-0001', 'dev-b-d1', 'Device 1', 12);`),
      );
      assert.equal(claim1.sessionVersion, 1);

      const takeover2 = JSON.parse(
        execSql(baselineDb, `${jwtWithClaims(STAFF_UID, { authTime: 1700000200 })} SELECT public.rd_takeover_staff_session('sess-baseline-d2-0002', 'dev-b-d2', 'Device 2', 'idem-b-2', 12);`),
      );
      assert.equal(takeover2.sessionVersion, 2);

      // Replaying stale session_ver=1 directly against PostgREST RPCs SUCCEEDS before the hardening migration
      const staleSnap = execSqlAllowError(
        baselineDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: 1700000100 })} SELECT public.rd_staff_dashboard_snapshot() IS NOT NULL AS authorized;`,
      );
      assert.equal(staleSnap.ok, true);
      assert.equal(staleSnap.stdout.split('\n').pop().trim(), 't');

      const staleBill = execSqlAllowError(
        baselineDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: 1700000100 })} SELECT (public.rd_pos_create_bill('{"customerName":"Stale Bypass","lines":[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}],"payment":{"mode":"FULL_CASH","cashAmountInr":100,"upiAmountInr":0}}'::jsonb, 'stale-pre-1', now()) -> 'ok')::text;`,
      );
      assert.equal(staleBill.ok, true);
    });
  } finally {
    dropIsolatedDb(baselineDb);
  }

  // 2. Apply 20261227120000 and verify direct PostgREST enforcement + populated get_public_display() privacy
  const hardenedDb = createIsolatedProdCloneDb('rd_d2_post');
  try {
    for (const mig of APPLIED_20261226_STACK) {
      execSqlFile(hardenedDb, path.join(migrationsDir, mig));
    }
    execSqlFile(hardenedDb, path.join(migrationsDir, ENFORCEMENT_MIGRATION));

    await test('1. Active device session succeeds directly against PostgREST, and superseded session_ver=1 is rejected across POS, Wallet & Dashboard RPCs', async () => {
      const tDev1Auth = Math.floor(Date.now() / 1000) - 30;
      const claim1 = JSON.parse(
        execSql(hardenedDb, `${serviceRoleSql()} SELECT public.rd_backend_check_or_claim_staff_session('${STAFF_UID}', 'sess-post-d1-00001', 'dev-p-d1', 'Counter PC', 12);`),
      );
      assert.equal(claim1.sessionVersion, 1);

      // Device 1 with active session_ver=1 can inspect dashboard & create POS bill
      const okSnap = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_staff_dashboard_snapshot() IS NOT NULL AS authorized;`,
      );
      assert.equal(okSnap.ok, true);
      assert.equal(okSnap.stdout.split('\n').pop().trim(), 't');

      // Device 2 takes over cleanly -> session_version = 2
      const takeover2 = JSON.parse(
        execSql(hardenedDb, `${serviceRoleSql()} SELECT public.rd_backend_takeover_staff_session('${STAFF_UID}', 'sess-post-d2-00002', 'dev-p-d2', 'Manager Phone', 'idem-p-2', 12);`),
      );
      assert.equal(takeover2.sessionVersion, 2);

      // Direct PostgREST replay from superseded Device 1 (session_ver=1) MUST FAIL across ALL sensitive RPCs
      const staleSnap = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_staff_dashboard_snapshot() IS NOT NULL AS authorized;`,
      );
      assert.equal(staleSnap.ok, true);
      assert.equal(staleSnap.stdout.split('\n').pop().trim(), 'f', 'Snapshot must fail closed (NULL -> authorized=false)');

      const stalePosCreate = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_pos_create_bill('{"customerName":"Stale","lines":[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}],"payment":{"mode":"FULL_CASH","cashAmountInr":100,"upiAmountInr":0}}'::jsonb, 'stale-post-1', now());`,
      );
      assert.equal(stalePosCreate.ok, false);
      assert.equal(stalePosCreate.sqlstate, '42501');

      const stalePosList = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_pos_list_bills('{}'::jsonb);`,
      );
      assert.equal(stalePosList.ok, false);
      assert.equal(stalePosList.sqlstate, '42501');

      const staleWalletReg = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_register_wallet_member('{"fullName":"Blocked","mobileNumber":"9111111111"}'::jsonb, 'stale-reg-1');`,
      );
      assert.equal(staleWalletReg.ok, false);
      assert.equal(staleWalletReg.sqlstate, '42501');

      const staleMutation = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 1, authTime: tDev1Auth })} SELECT public.rd_apply_mutation('NO_OP_TEST', '{}'::jsonb, 'stale-mut-1', now());`,
      );
      assert.equal(staleMutation.ok, false);
      assert.equal(staleMutation.sqlstate, '42501');

      // Active Device 2 (session_ver=2, fresh auth_time) succeeds cleanly
      const tDev2Auth = Math.floor(Date.now() / 1000) + 5;
      const activeCreate = JSON.parse(
        execSql(
          hardenedDb,
          `${jwtWithClaims(STAFF_UID, { sessionVer: 2, authTime: tDev2Auth })} SELECT public.rd_pos_create_bill('{"customerName":"Active Device 2","lines":[{"setupId":"32-A","playerCount":1,"initialHours":1,"extensionCount":0}],"payment":{"mode":"FULL_CASH","cashAmountInr":100,"upiAmountInr":0}}'::jsonb, 'active-post-2', now());`,
        ),
      );
      assert.equal(activeCreate.ok, true);
    });

    await test('2. Pre-takeover token omitting session_ver, downgrade attack after enforcement mark, & post-signout replay are rejected while fresh sign-in step-1 role check succeeds', async () => {
      const tOldPreTakeover = Math.floor(Date.now() / 1000) - 600;
      const tFreshPostTakeover = Math.floor(Date.now() / 1000) + 10;

      // Token omitting session_ver whose auth_time predates superseded_at is blocked from data RPCs
      const omitVerStalePos = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { authTime: tOldPreTakeover })} SELECT public.rd_pos_list_bills('{}'::jsonb);`,
      );
      assert.equal(omitVerStalePos.ok, false);
      assert.equal(omitVerStalePos.sqlstate, '42501');

      // Step-1 role lookup (`rd_get_current_firebase_role`) still resolves staff role on fresh device before `/session/check`
      const roleRes = execSql(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { authTime: tFreshPostTakeover })} SELECT public.rd_get_current_firebase_role();`,
      );
      assert.equal(roleRes.split('\n').pop().trim(), 'staff');

      // Ratchet explicit custom-claim enforcement and verify downgrade (no session_ver even with fresh auth_time) is rejected
      execSql(hardenedDb, `${serviceRoleSql()} SELECT public.rd_backend_mark_session_ver_enforced('${STAFF_UID}', true, null);`);
      const downgradeNoVer = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { authTime: tFreshPostTakeover })} SELECT public.rd_pos_list_bills('{}'::jsonb);`,
      );
      assert.equal(downgradeNoVer.ok, false);
      assert.equal(downgradeNoVer.sqlstate, '42501');

      // Sign-out releases session row and raises min_auth_time_epoch watermark
      const released = JSON.parse(
        execSql(hardenedDb, `${serviceRoleSql()} SELECT public.rd_backend_release_staff_session('${STAFF_UID}', 'sess-post-d2-00002');`),
      );
      assert.equal(released.released, true);

      // Replaying previously valid v2 token after sign-out fails even after row deletion
      const replayAfterSignout = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(STAFF_UID, { sessionVer: 2, authTime: tOldPreTakeover })} SELECT public.rd_pos_list_bills('{}'::jsonb);`,
      );
      assert.equal(replayAfterSignout.ok, false);
      assert.equal(replayAfterSignout.sqlstate, '42501');

      // Admin without persistent session row (pre-claim / synthetic unit suite mode) still works seamlessly
      const adminSnap = execSqlAllowError(
        hardenedDb,
        `${jwtWithClaims(ADMIN_UID)} SELECT public.rd_staff_dashboard_snapshot() IS NOT NULL AS authorized;`,
      );
      assert.equal(adminSnap.ok, true);
      assert.equal(adminSnap.stdout.split('\n').pop().trim(), 't');
    });

    await test('3. Task F: Populated public.get_public_display() strips all PII, wallet, food & billing secrets while anon detail RPCs stay denied', async () => {
      const bizDate = execSql(hardenedDb, `SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text;`).split('\n').pop().trim();
      const startIso = `${bizDate}T14:00:00+05:30`;
      const endIso = `${bizDate}T16:00:00+05:30`;
      const bookStartIso = `${bizDate}T18:00:00+05:30`;
      const bookEndIso = `${bizDate}T19:30:00+05:30`;

      // Seed member wallet + active sessions (fixed, open-timer, paused) + single/group bookings + food + POS bill
      const regMember = JSON.parse(
        execSql(
          hardenedDb,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Secret Player Name 99","mobileNumber":"9988776655","gamerTag":"SecretTag99","email":"vip-gamer@example.test","membershipDurationMonths":6,"openingBalanceInr":1550,"openingPaymentMethod":"UPI"}'::jsonb, 'taskf-mem-1');`,
        ),
      );
      const memberUuid = regMember.member.memberUuid || regMember.member.id;
      const memberCode = regMember.member.memberId;
      assert.ok(memberUuid, 'Expected registered member UUID');
      assert.ok(memberCode, 'Expected registered member code');

      execSql(
        hardenedDb,
        `
        BEGIN;
        SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
        INSERT INTO public.setup_types (id, title, platform, display_size, allowed_player_counts) VALUES
          ('tv50_ps5', '50" TV • PS5', 'PS5', '50"', ARRAY[1,2]::smallint[]),
          ('pc_pro', 'Computer • PRO', 'PC', 'PC', ARRAY[1]::smallint[]),
          ('tv50_ps4', '50" TV • PS4', 'PS4', '50"', ARRAY[1,2]::smallint[]),
          ('tv65_ps5', '65" TV • PS5', 'PS5', '65"', ARRAY[1,2,3,4]::smallint[]),
          ('tv32_ps4', '32" TV • PS4', 'PS4', '32"', ARRAY[1,2]::smallint[])
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.stations (id, setup_type_id, name, label, type, category, tier, status) VALUES
          ('50-ps5-a', 'tv50_ps5', '50-ps5-a', '50 A PS5', 'TV', 'PS5', null, 'active'),
          ('pc-01', 'pc_pro', 'pc-01', 'PRO PC 01', 'PC', 'PC', 'PRO', 'active'),
          ('32-ps4-d', 'tv50_ps4', '32-ps4-d', '50 C PS4', 'TV', 'PS4', null, 'active'),
          ('65-ps5-a', 'tv65_ps5', '65-ps5-a', '65 A PS5', 'TV', 'PS5', null, 'available'),
          ('32-ps4-a', 'tv32_ps4', '32-ps4-a', '32 A PS4', 'TV', 'PS4', null, 'available')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.pos_food_categories (id, name, sort_order, is_active) VALUES
          ('noodles', 'Noodles', 1, true)
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.pos_food_items (
          id, code, display_name, category, category_label, price_inr, sort_order, is_active, category_id, item_type
        ) VALUES (
          'maggi', 'MAGGI', 'Maggi', 'quick_bites', 'Quick Bites', 80, 1, true, 'noodles', 'FOOD'
        )
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.booking_groups (id, name, customer_name, customer_phone, business_date) VALUES
          ('grp-pub-01', 'Secret Active Group', 'Secret Player Name 99', '9988776655', '${bizDate}'::date),
          ('grp-pub-book-01', 'Secret Squad', 'Secret Booking VIP', '9998887776', '${bizDate}'::date);

        INSERT INTO public.bookings (
          id, group_id, group_name, station_id, setup_type_id, setup_title, platform, tier, player_count,
          scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
          customer_name, customer_phone, status, business_date, food_items, payment_status, paid_amount_inr
        ) VALUES
          (
            'bok-pub-linked-01', 'grp-pub-01', 'Secret Active Group', '50-ps5-a', 'tv50_ps5', '50" TV • PS5', 'PS5', null, 2,
            '${bizDate}'::date, '${startIso}'::timestamptz, '${endIso}'::timestamptz, 120,
            'Secret Player Name 99', '9988776655', 'ACTIVE', '${bizDate}'::date,
            '[{"id":"maggi","name":"Maggi","quantity":2}]'::jsonb, 'PAID', 320
          ),
          (
            'bok-pub-sched-01', 'grp-pub-book-01', 'Secret Squad', '65-ps5-a', 'tv65_ps5', '65" TV • PS5', 'PS5', null, 4,
            '${bizDate}'::date, '${bookStartIso}'::timestamptz, '${bookEndIso}'::timestamptz, 90,
            'Secret Booking VIP', '9998887776', 'SCHEDULED', '${bizDate}'::date,
            '[{"id":"maggi","name":"Maggi","quantity":2}]'::jsonb, 'PAID', 500
          ),
          (
            'bok-pub-ready-02', null, null, '32-ps4-a', 'tv32_ps4', '32" TV • PS4', 'PS4', null, 1,
            '${bizDate}'::date, '${bookStartIso}'::timestamptz, '${bookEndIso}'::timestamptz, 60,
            'Another Secret Guest', '9000011111', 'READY', '${bizDate}'::date,
            '[]'::jsonb, 'UNPAID', 0
          );

        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          status, is_paused, customer_name, customer_phone, booking_id, group_id, start_method, business_date
        ) VALUES
          (
            'sess-pub-fixed-01', '50-ps5-a', 'tv50_ps5', '50" TV • PS5', 'PS5', null, 2, 2,
            'FIXED', 120, '${startIso}'::timestamptz, '${endIso}'::timestamptz, '${startIso}'::timestamptz, '${endIso}'::timestamptz,
            'active', false, 'Secret Player Name 99', '9988776655', 'bok-pub-linked-01', 'grp-pub-01', 'MANUAL', '${bizDate}'::date
          ),
          (
            'sess-pub-open-02', 'pc-01', 'pc_pro', 'Computer • PRO', 'PC', 'PRO', 1, 1,
            'OPEN_TIMER', 0, '${startIso}'::timestamptz, null, '${startIso}'::timestamptz, null,
            'active', false, 'Hidden Open Guest', '9876543219', null, null, 'MANUAL', '${bizDate}'::date
          ),
          (
            'sess-pub-paused-03', '32-ps4-d', 'tv50_ps4', '50" TV • PS4', 'PS4', null, 2, 2,
            'FIXED', 60, '${startIso}'::timestamptz, '${endIso}'::timestamptz, '${startIso}'::timestamptz, '${endIso}'::timestamptz,
            'paused', true, 'Hidden Paused Guest', '9123456789', null, null, 'AUTO', '${bizDate}'::date
          );

        INSERT INTO public.session_food_orders (
          session_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
          category_id_snapshot, item_type_snapshot, quantity, source, created_by, updated_by
        ) VALUES (
          'sess-pub-fixed-01', 'maggi', 'Maggi', 'quick_bites', 'Quick Bites',
          'noodles', 'FOOD', 2, 'SESSION', '${ADMIN_UID}', '${ADMIN_UID}'
        );
        COMMIT;
        `,
      );

      // Call get_public_display() strictly as anonymous role (`anon`)
      const rawDisplay = execSql(hardenedDb, `${anonSql()} SELECT public.get_public_display();`);
      const displayJson = JSON.parse(rawDisplay.split('\n').pop());
      const serialized = JSON.stringify(displayJson);

      assert.ok(displayJson && typeof displayJson === 'object');
      assert.equal(displayJson.sessions.length, 3, 'Expected all 3 populated active/paused sessions');
      assert.equal(displayJson.upcomingBookings.length, 2, 'Expected both SCHEDULED and READY bookings');
      assert.ok(displayJson.sessions.every((s) => s.customerName === 'Customer'), 'All session customerName must be masked to "Customer"');
      assert.ok(displayJson.upcomingBookings.every((b) => b.customerName === 'Booking'), 'All booking customerName must be masked to "Booking"');

      // Ensure NO PII, wallet identifiers, food items, bill totals, or staff UIDs exist anywhere in output
      const forbiddenLiterals = [
        'Secret Player Name 99',
        'Hidden Open Guest',
        'Hidden Paused Guest',
        'Secret Booking VIP',
        'Another Secret Guest',
        'Secret Squad',
        'Secret Active Group',
        '9988776655',
        '9876543219',
        '9123456789',
        '9998887776',
        '9000011111',
        'vip-gamer@example.test',
        memberCode,
        memberUuid,
        '1550',
        'Maggi',
        ADMIN_UID,
        STAFF_UID,
      ];
      for (const token of forbiddenLiterals) {
        assert.equal(serialized.includes(token), false, `Forbidden PII/secret token leaked into get_public_display(): ${token}`);
      }

      const forbiddenKeys = new Set([
        'customerPhone',
        'email',
        'memberId',
        'memberCode',
        'walletBalanceInr',
        'paidAmountInr',
        'paymentStatus',
        'foodItems',
        'foodOrders',
        'totalAmountInr',
        'groupName',
        'createdBy',
        'updatedBy',
      ]);
      const checkKeys = (node) => {
        if (Array.isArray(node)) {
          node.forEach(checkKeys);
        } else if (node && typeof node === 'object') {
          for (const [k, v] of Object.entries(node)) {
            assert.equal(forbiddenKeys.has(k), false, `Forbidden key present in public display JSON: ${k}`);
            checkKeys(v);
          }
        }
      };
      checkKeys(displayJson);

      // Verify IDs emitted for UI rendering cannot be leveraged by `anon` to read underlying records
      const leakedSessionId = displayJson.sessions[0].id;
      const leakedBookingId = displayJson.upcomingBookings[0].id;
      assert.equal(
        execSqlAllowError(hardenedDb, `${anonSql()} SELECT public.rd_session_json('${leakedSessionId}');`).sqlstate,
        '42501',
      );
      assert.equal(
        execSqlAllowError(hardenedDb, `${anonSql()} SELECT public.rd_booking_json('${leakedBookingId}');`).sqlstate,
        '42501',
      );
      assert.equal(
        execSqlAllowError(hardenedDb, `${anonSql()} SELECT * FROM public.sessions LIMIT 1;`).sqlstate,
        '42501',
      );
      assert.equal(
        execSqlAllowError(hardenedDb, `${anonSql()} SELECT * FROM public.bookings LIMIT 1;`).sqlstate,
        '42501',
      );
      assert.equal(
        execSqlAllowError(hardenedDb, `${anonSql()} SELECT * FROM public.wallet_members LIMIT 1;`).sqlstate,
        '42501',
      );
    });
  } finally {
    dropIsolatedDb(hardenedDb);
  }
});
