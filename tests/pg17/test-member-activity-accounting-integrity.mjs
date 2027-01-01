import assert from 'node:assert/strict';
import fs from 'node:fs';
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
} from './lib/pg17-harness.mjs';

const FULL_MIGRATION_STACK = [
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

function esc(s) {
  return String(s).replace(/'/g, "''");
}

await runTestRunner('DIGITAL MEMBERS ACTIVITY LEDGER & ACCOUNTING INTEGRITY (PG17)', async (test) => {
  const db = createIsolatedProdCloneDb('rd_mact');
  try {
    // Seed pre-existing RD-000001 baseline record cleanly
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
        ('${preWalletUuid}'::uuid, '${preLiveUuid}'::uuid, 'TOP_UP', 'CREDIT', 1000, 0, 1000, 'MANUAL_TOP_UP', 'UPI', 'live-topup-mact', '${STAFF_UID}', 'Live seed');
      SELECT setval('public.rd_wallet_member_id_seq', 1, true);
      `,
    );

    await test('1. Full forward migration replay including 20261227150000 + security & RBAC invariants', async () => {
      for (const f of FULL_MIGRATION_STACK) {
        const mPath = path.join(migrationsDir, f);
        assert.ok(fs.existsSync(mPath), `Missing migration ${mPath}`);
        execSqlFile(db, mPath);
      }

      // New RPC security metadata & anon/staff restrictions
      const secRows = execSql(
        db,
        `SELECT p.proname || '|' || p.prosecdef || '|' || has_function_privilege('anon', p.oid, 'EXECUTE') || '|' || coalesce(array_to_string(p.proconfig, ','), '')
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
             'rd_delete_unbilled_session',
             'rd_void_session_bill',
             'rd_resolve_member_link_conflict',
             'rd_cancel_booking_v2',
             'rd_internal_member_merged_play_seconds',
             'rd_internal_session_time_metrics'
           )
         ORDER BY p.proname;`,
      ).split('\n').filter(Boolean);
      assert.equal(secRows.length, 6, `Expected 6 new functions, got ${secRows.length}`);
      for (const row of secRows) {
        const [name, secdef, anonExec, cfg] = row.split('|');
        assert.equal(anonExec, 'false', `${name} must deny anon EXECUTE`);
        assert.ok(cfg.includes('search_path=""'), `${name} must set search_path="" (got ${cfg})`);
        if (!name.startsWith('rd_internal_')) {
          assert.equal(secdef, 'true', `${name} must be SECURITY DEFINER`);
        }
      }

      // Anon denied & staff denied on admin-only lifecycle RPCs
      const anonDel = execSqlAllowError(db, `${anonSql()} SELECT public.rd_delete_unbilled_session('ses-none', 'test');`);
      assert.equal(anonDel.ok, false);
      assert.equal(anonDel.sqlstate, '42501');

      const staffDel = execSqlAllowError(db, `${jwtSql(STAFF_UID)} SELECT public.rd_delete_unbilled_session('ses-none', 'test');`);
      assert.equal(staffDel.ok, false);
      assert.equal(staffDel.sqlstate, '42501');

      const staffVoid = execSqlAllowError(db, `${jwtSql(STAFF_UID)} SELECT public.rd_void_session_bill(gen_random_uuid(), 'void reason');`);
      assert.equal(staffVoid.ok, false);
      assert.equal(staffVoid.sqlstate, '42501');

      const staffConflict = execSqlAllowError(db, `${jwtSql(STAFF_UID)} SELECT public.rd_resolve_member_link_conflict('SESSION', 'x', 'RD-000001', 'fix');`);
      assert.equal(staffConflict.ok, false);
      assert.equal(staffConflict.sqlstate, '42501');
    });

    // Deterministic IST business date window anchored around now(), safe at 00:00..02:00 IST (post-midnight)
    const timeCfg = JSON.parse(
      execSql(
        db,
        `WITH b AS (
           SELECT
             now() AS n,
             (now() AT TIME ZONE 'Asia/Kolkata')::date AS biz,
             ((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS today0
         ),
         a AS (
           SELECT
             b.n,
             b.biz,
             greatest(b.today0, b.n - interval '35 minutes') AS t0,
             CASE
               WHEN (b.n - b.today0) >= interval '35 minutes' THEN 600
               WHEN (b.n - b.today0) >= interval '15 minutes' THEN 300
               ELSE 0
             END AS earlyPauseSec,
             CASE
               WHEN ((b.n - interval '90 minutes') AT TIME ZONE 'Asia/Kolkata')::date = b.biz THEN (b.n - interval '90 minutes')
               ELSE (((b.biz - 1)::timestamp + time '14:00') AT TIME ZONE 'Asia/Kolkata')
             END AS open0,
             greatest(b.today0, b.n - interval '30 minutes') AS bk0,
             greatest(b.today0, b.n - interval '15 minutes') AS cl0,
             greatest(b.today0, b.n - interval '10 minutes') AS unl0
           FROM b
         )
         SELECT jsonb_build_object(
           'bizDate', a.biz::text,
           'pastBizDate', (a.biz - 1)::text,
           't0', a.t0::text,
           'earlyPauseSec', a.earlyPauseSec,
           'earlyMinSec', greatest(0, floor(extract(epoch from (a.n - a.t0)))::int - a.earlyPauseSec - 10),
           'earlyMaxSec', greatest(0, floor(extract(epoch from (a.n - a.t0)))::int - a.earlyPauseSec + 30),
           'tPStart', (a.t0 + interval '2 minutes')::text,
           'tPEnd', (a.t0 + interval '2 minutes' + make_interval(secs => a.earlyPauseSec))::text,
           'splitStart', (a.open0 + interval '45 minutes')::text,
           'splitEnd', (a.open0 + interval '55 minutes')::text,
           'openStart', a.open0::text,
           'openEnd', (a.open0 + interval '45 minutes')::text,
           'openPauseStart', (a.open0 + interval '15 minutes')::text,
           'openPauseEnd', (a.open0 + interval '25 minutes')::text,
           'bkActiveStart', a.bk0::text,
           'clStart', a.cl0::text,
           'clSegStart', greatest(a.cl0, a.n - interval '5 minutes')::text,
           'unlStart', a.unl0::text,
           'nightStart', ((a.biz - 1)::timestamp + time '22:00') AT TIME ZONE 'Asia/Kolkata',
           'bkFutStart', ((a.biz + 1)::timestamp + time '16:00') AT TIME ZONE 'Asia/Kolkata',
           'bkFutEnd', ((a.biz + 1)::timestamp + time '17:00') AT TIME ZONE 'Asia/Kolkata'
         ) FROM a;`,
      ),
    );

    const regA = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
          '{"fullName":"Arjun Mehta","mobileNumber":"9877001122","gamerTag":"ArjunPro","membershipDurationMonths":6,"openingBalanceInr":2000,"openingPaymentMethod":"CASH"}'::jsonb,
          'mact-reg-a'
        );`,
      ),
    );
    const mAUuid = regA.member.memberUuid;
    const mACode = regA.member.memberId;
    assert.equal(regA.member.walletBalanceInr, 2000);

    const regB = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member(
          '{"fullName":"Riya Verma","mobileNumber":"9877003344","gamerTag":"RiyaG","membershipDurationMonths":3,"openingBalanceInr":1000,"openingPaymentMethod":"UPI"}'::jsonb,
          'mact-reg-b'
        );`,
      ),
    );
    const mBUuid = regB.member.memberUuid;
    const mBCode = regB.member.memberId;

    await test('2. Top-up + POS split bill + Member Details split fields & void-reversal idempotency', async () => {
      const top = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_record_topup(
            '${mAUuid}'::uuid, 500, 'UPI', 'TXN-MACT-500', 'Desk topup', 'mact-top-1'
          );`,
        ),
      );
      assert.equal(top.balanceInr, 2500);

      // Create unpaid draft POS bill (unlinked, 0 received) -> must HARD DELETE
      const unpaidPosId = execSql(
        db,
        `INSERT INTO public.pos_bills (
           bill_number, business_date, customer_name, initial_subtotal_inr, extension_subtotal_inr,
           food_subtotal_inr, total_amount_inr, cash_paid_total_inr, upi_paid_total_inr,
           wallet_paid_total_inr, total_received_inr, amount_due_inr, payment_mode, payment_status,
           created_by, updated_by
         ) VALUES (
           'RD-99901', '${timeCfg.bizDate}'::date, 'Draft Walkin', 150, 0,
           0, 150, 0, 0, 0, 0, 150, 'FULL_CASH', 'UNPAID',
           '${STAFF_UID}', '${STAFF_UID}'
         ) RETURNING id::text;`,
      );
      const unpaidDel = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill(
            '{"billId":"${unpaidPosId}","acknowledged":true,"deletionReason":"Wrong unpaid draft"}'::jsonb,
            'mact-del-unpaid',
            now()
          );`,
        ),
      );
      assert.equal(unpaidDel.deleteMode, 'HARD_DELETE');
      assert.equal(
        execSql(db, `SELECT count(*) FROM public.pos_bills WHERE id = '${unpaidPosId}'::uuid;`),
        '0',
      );

      // Create wallet + Cash + UPI split POS bill with food items for Member A
      // Total: initial 200 + food 190 (maggi x1 @80 + chinese_bhel x1 @110) = 390 -> Wallet 250, Cash 100, UPI 40
      const posSplit = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_pos_create_bill_with_wallet(
            '${timeCfg.bizDate}'::date, 'Arjun Mehta', '9877001122', 200, 0, 100, 40, 250,
            '${mAUuid}'::uuid, 'PARTIAL_WALLET', 'mact-pos-split-1', false, 'Desk split test', 190
          );`,
        ),
      );
      assert.ok(posSplit.billId);
      assert.ok(posSplit.billNumber);
      const posBillId = posSplit.billId;
      execSql(
        db,
        `INSERT INTO public.pos_bill_items (
           bill_id, setup_id, setup_code_snapshot, setup_name_snapshot, category_snapshot, category_label_snapshot,
           platform_snapshot, player_count, initial_hours, initial_duration_minutes, extension_count, extended_minutes,
           total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr, base_amount_inr, extension_amount_inr, line_total_inr, sort_order
         ) VALUES (
           '${posBillId}'::uuid, '32-A', '32-A', '32 A', '32_ps4', '32 PS4',
           'PS4', 1, 2, 120, 0, 0, 120, 100, 50, 200, 0, 200, 0
         );
         INSERT INTO public.pos_bill_food_items (
           bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
           category_id_snapshot, item_type_snapshot, unit_price_snapshot_inr, quantity, line_total_inr, sort_order
         ) VALUES
           ('${posBillId}'::uuid, 'maggi', 'Maggi', 'noodles', 'Noodles', 'noodles', 'FOOD', 80, 1, 80, 0),
           ('${posBillId}'::uuid, 'chinese_bhel', 'Chinese Bhel', 'snacks_chaat', 'Snacks & Chaat', 'snacks_chaat', 'FOOD', 110, 1, 110, 1);`,
      );

      // Wallet balance: 2500 - 250 = 2250
      const profBeforeVoid = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mACode}');`),
      );
      assert.equal(profBeforeVoid.member.walletBalanceInr, 2250);
      assert.equal(profBeforeVoid.bills.length, 1);
      assert.equal(profBeforeVoid.bills[0].walletAmountInr, 250);
      assert.equal(profBeforeVoid.bills[0].cashAmountInr, 100);
      assert.equal(profBeforeVoid.bills[0].upiAmountInr, 40);
      assert.equal(profBeforeVoid.linkedActivity.posBilledRevenueInr, 390);
      assert.equal(profBeforeVoid.linkedActivity.posFoodBilledInr, 190);
      assert.equal(profBeforeVoid.linkedActivity.billedFoodUnitsTotal, 2);

      // Physical DELETE directly blocked even inside service_role / trigger without HARD_DELETE criteria
      const directDel = execSqlAllowError(db, `DELETE FROM public.pos_bills WHERE id = '${posBillId}'::uuid;`);
      assert.equal(directDel.ok, false);
      assert.equal(directDel.sqlstate, '42501');

      // Now Admin voids the wallet-split bill -> MUST soft-void (VOID_REVERSAL), credit Wallet +250, record Cash 100 + UPI 40 refund
      const voidRes = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill(
            '{"billId":"${posBillId}","acknowledged":true,"deletionReason":"Customer switched to table session"}'::jsonb,
            'mact-void-pos-1',
            now()
          );`,
        ),
      );
      assert.equal(voidRes.ok, true);
      assert.equal(voidRes.deleteMode, 'VOID_REVERSAL');
      assert.equal(voidRes.refundWalletInr, 250);
      assert.equal(voidRes.refundCashInr, 100);
      assert.equal(voidRes.refundUpiInr, 40);
      assert.ok(voidRes.walletReversalTransactionId);

      // Wallet balance restored to 2500!
      const profAfterVoid = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mACode}');`),
      );
      assert.equal(profAfterVoid.member.walletBalanceInr, 2500);
      assert.equal(profAfterVoid.bills.length, 0);
      assert.equal(profAfterVoid.linkedActivity.posBillsCount, 0);
      assert.equal(profAfterVoid.linkedActivity.posBilledRevenueInr, 0);
      assert.equal(profAfterVoid.linkedActivity.billedFoodAmountInr, 0);
      assert.equal(profAfterVoid.linkedActivity.voidedPosBillsCount, 1);
      assert.equal(profAfterVoid.voidedBills.length, 1);
      assert.equal(profAfterVoid.voidedBills[0].billNumber, posSplit.billNumber);
      assert.equal(profAfterVoid.voidedBills[0].refundWalletInr, 250);
      assert.equal(profAfterVoid.voidedBills[0].refundCashInr, 100);

      // Duplicate retry with a NEW mutationId must NOT duplicate reversal (must fail 23505)
      const dupVoid = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_delete_bill(
          '{"billId":"${posBillId}","acknowledged":true,"deletionReason":"Second retry"}'::jsonb,
          'mact-void-pos-dup',
          now()
        );`,
      );
      assert.equal(dupVoid.ok, false);
      assert.equal(dupVoid.sqlstate, '23505');

      // Voided bill excluded from active POS list & POS financials, and cannot be corrected
      const posList = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_pos_list_bills('{"dateRange":"all"}'::jsonb);`),
      );
      assert.equal(posList.items.some((b) => b.id === posBillId), false);
      const posFin = JSON.parse(
        execSql(db, `${jwtSql(ADMIN_UID)} SELECT public.rd_pos_get_financials('{"dateRange":"all"}'::jsonb);`),
      );
      assert.equal(posFin.totalBilledSalesInr, 0);
    });

    await test('3. Actual vs Planned vs Pause durations, Open Timer, Midnight 23:30 IST cap & split transfer overlap dedup', async () => {
      // Seed Session 1: FIXED 60m planned, started 90m ago, ended 55m ago (35m span) with 10m pause => actual 25m (1500s)
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, customer_phone,
          start_method, business_date, token_number, token_display, wallet_member_uuid
        ) VALUES (
          'ses-mact-early', '32-ps4-a', 'tv32_ps4', '32 A PS4', 'PS4', 1, 1,
          'FIXED', 60, '${timeCfg.t0}'::timestamptz, ('${timeCfg.t0}'::timestamptz + interval '60 minutes'),
          '${timeCfg.t0}'::timestamptz, ('${timeCfg.t0}'::timestamptz + interval '60 minutes'),
          false, ${timeCfg.earlyPauseSec}, 'active', 'Arjun Mehta', '9877001122',
          'MANUAL', '${timeCfg.bizDate}'::date, 101, '#101', '${mAUuid}'::uuid
        );
        ${
          timeCfg.earlyPauseSec > 0
            ? `INSERT INTO public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds)
               VALUES ('pause-mact-1', 'ses-mact-early', '${timeCfg.tPStart}'::timestamptz, '${timeCfg.tPEnd}'::timestamptz, ${timeCfg.earlyPauseSec});`
            : ''
        }
        `,
      );

      // Finalize Session 1 bill directly while active (closes cleanly & snapshots ~1500s actualPlayedSeconds, game ₹150 + maggi ₹80 = ₹230)
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_save_session_food_orders(
          '{"sessionId":"ses-mact-early","mode":"SET","items":[{"foodItemId":"maggi","quantity":1}]}'::jsonb,
          'mact-sfo-1',
          now()
        );`,
      );
      const sbRes = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_finalize_session_bill(
            '{"sessionId":"ses-mact-early","gameplayAmountInr":150}'::jsonb,
            'mact-sb-1',
            now()
          );`,
        ),
      );
      assert.equal(sbRes.ok, true);
      assert.ok(
        sbRes.bill.actualPlayedSeconds >= timeCfg.earlyMinSec && sbRes.bill.actualPlayedSeconds <= timeCfg.earlyMaxSec,
        `Expected ${timeCfg.earlyMinSec}..${timeCfg.earlyMaxSec}s actualPlayedSeconds, got ${sbRes.bill.actualPlayedSeconds}`,
      );
      assert.equal(sbRes.bill.foodSubtotalInr, 80);
      assert.equal(sbRes.bill.finalTotalInr, 230);

      // Seed Session 3 first so split child ses-mact-split can FK-reference ses-mact-open: OPEN_TIMER started 90m ago, ended 45m ago with 10m pause => 35m (2100s) active
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time, final_end_time,
          completed_at, is_paused, total_pause_seconds, status, customer_name,
          start_method, business_date, token_number, token_display, wallet_member_uuid
        ) VALUES (
          'ses-mact-open', '50-ps5-b', 'tv50_ps5', '50 B PS5', 'PS5', 1, 1,
          'OPEN_TIMER', 0, '${timeCfg.openStart}'::timestamptz, '${timeCfg.openEnd}'::timestamptz,
          '${timeCfg.openStart}'::timestamptz, null, '${timeCfg.openEnd}'::timestamptz,
          '${timeCfg.openEnd}'::timestamptz,
          false, 600, 'completed', 'Arjun Mehta',
          'MANUAL', '${timeCfg.bizDate}'::date, 103, '#103', '${mAUuid}'::uuid
        );
        INSERT INTO public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds)
        VALUES ('pause-mact-open', 'ses-mact-open', '${timeCfg.openPauseStart}'::timestamptz, '${timeCfg.openPauseEnd}'::timestamptz, 600);
        `,
      );

      // Seed Session 2: split transfer child referencing ses-mact-open (shares pre-split start time, own segment [splitStart, splitEnd) = 10m = 600s)
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time, final_end_time,
          completed_at, is_paused, total_pause_seconds, status, customer_name, customer_phone,
          start_method, business_date, token_number, token_display, wallet_member_uuid,
          origin_session_id, parent_session_id, segment_start_time
        ) VALUES (
          'ses-mact-split', '50-ps5-a', 'tv50_ps5', '50 A PS5', 'PS5', 2, 2,
          'FIXED', 60, '${timeCfg.openStart}'::timestamptz, '${timeCfg.splitEnd}'::timestamptz,
          '${timeCfg.openStart}'::timestamptz, '${timeCfg.splitEnd}'::timestamptz,
          '${timeCfg.splitEnd}'::timestamptz, '${timeCfg.splitEnd}'::timestamptz,
          false, 0, 'completed', 'Arjun Mehta', '9877001122',
          'MANUAL', '${timeCfg.bizDate}'::date, 102, '#102', '${mAUuid}'::uuid,
          'ses-mact-open', 'ses-mact-open', '${timeCfg.splitStart}'::timestamptz
        );
        `,
      );

      // Exact wall-clock merged total across non-overlapping segments = 2100 (open) + 600 (split segment only!) + sbRes.bill.actualPlayedSeconds
      const expectedTotalSecs = 2100 + 600 + sbRes.bill.actualPlayedSeconds;
      const profDur = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mACode}');`),
      );
      assert.ok(
        Math.abs(profDur.linkedActivity.actualPlaySecondsTotal - expectedTotalSecs) <= 1,
        `Expected overlap-free ~${expectedTotalSecs}s, got ${profDur.linkedActivity.actualPlaySecondsTotal}`,
      );
      assert.equal(profDur.linkedActivity.gameMinutesTotal, Math.round(profDur.linkedActivity.actualPlaySecondsTotal / 60));
      assert.equal(profDur.linkedActivity.plannedGameMinutesTotal, 120);

      // Check history item of split child reports segmentPlayedSeconds = 600 (10m), NOT full pre-split elapsed (55m)!
      const histDur = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_history('${mACode}', 20, 0, 'SESSION', 'all');`),
      );
      const splitHist = histDur.items.find((x) => x.sessionId === 'ses-mact-split');
      assert.ok(splitHist);
      assert.equal(splitHist.activityKind, 'SPLIT_TRANSFER_SEGMENT');
      assert.equal(splitHist.segmentPlayedSeconds, 600);

      // Also test operating close cap (23:30 IST): active session started yesterday 22:00 IST on Member B
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display, wallet_member_uuid
        ) VALUES (
          'ses-mact-cap', '65-ps5-a', 'tv65_ps5', '65 A PS5', 'PS5', 1, 1,
          'OPEN_TIMER', 0, '${timeCfg.nightStart}'::timestamptz, null, '${timeCfg.nightStart}'::timestamptz, null,
          false, 0, 'active', 'Riya Verma', 'MANUAL', '${timeCfg.pastBizDate}'::date, 201, '#201', '${mBUuid}'::uuid
        );
        `,
      );
      const profB = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mBCode}');`),
      );
      // Capped at 22:00 -> 23:30 IST = 90m = 5400s total, and 0s on today's IST date!
      assert.equal(profB.linkedActivity.actualPlaySecondsTotal, 5400);
      assert.equal(profB.linkedActivity.todayActualPlaySeconds, 0);
    });

    await test('4. Booking food + session food events + anti-double-counting + pending-price isolation + session bill void', async () => {
      // Seed Booking with group + food (maggi x2) + Cash advance ₹200 for Member B
      execSql(
        db,
        `
        INSERT INTO public.booking_groups (id, name, customer_name, customer_phone)
        VALUES ('grp-mact-1', 'Riya Party', 'Riya Verma', '9877003344');

        INSERT INTO public.bookings (
          id, group_id, station_id, setup_type_id, setup_title, platform, player_count,
          customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time,
          duration_minutes, status, business_date, token_number, token_display,
          food_items, payment_status, paid_amount_inr, wallet_member_uuid
        ) VALUES (
          'bk-mact-1', 'grp-mact-1', '32-ps4-d', 'tv50_ps4', '50 C PS4', 'PS4', 2,
          'Riya Verma', '9877003344', 'FIXED', '${timeCfg.bizDate}'::date,
          '${timeCfg.bkFutStart}'::timestamptz, '${timeCfg.bkFutEnd}'::timestamptz,
          60, 'READY', '${timeCfg.bizDate}'::date, 202, '#202',
          '[{"itemId":"maggi","name":"Maggi","quantity":2}]'::jsonb, 'PAID', 200, '${mBUuid}'::uuid
        );
        `,
      );

      // Before session starts: standalone booking food (maggi x2 @ ₹80 = ₹160) MUST appear under pendingFoodAmountInr, 0 in billed!
      const profBkOnly = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mBCode}');`),
      );
      assert.equal(profBkOnly.linkedActivity.billedFoodAmountInr, 0);
      assert.equal(profBkOnly.linkedActivity.pendingFoodAmountInr, 160);
      assert.equal(profBkOnly.linkedActivity.pendingFoodUnitsTotal, 2);

      // Convert booking to session + mutate food orders (SET butter x1, ADD maggi x1 -> foodOrderEvents log CREATED & ADDED)
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, customer_phone, booking_id, group_id,
          start_method, business_date, token_number, token_display, wallet_member_uuid
        ) VALUES (
          'ses-mact-bk1', '32-ps4-d', 'tv50_ps4', '50 C PS4', 'PS4', 2, 2,
          'FIXED', 60, '${timeCfg.bkActiveStart}'::timestamptz, ('${timeCfg.bkActiveStart}'::timestamptz + interval '60 minutes'), '${timeCfg.bkActiveStart}'::timestamptz, ('${timeCfg.bkActiveStart}'::timestamptz + interval '60 minutes'),
          false, 0, 'active', 'Riya Verma', '9877003344', 'bk-mact-1', 'grp-mact-1',
          'MANUAL', '${timeCfg.bizDate}'::date, 202, '#202', '${mBUuid}'::uuid
        );
        UPDATE public.bookings SET status = 'ACTIVE', session_id = 'ses-mact-bk1' WHERE id = 'bk-mact-1';
        `,
      );
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_save_session_food_orders(
          '{"sessionId":"ses-mact-bk1","mode":"SET","items":[{"foodItemId":"butter","quantity":1}]}'::jsonb,
          'mact-bk-sfo-1',
          now()
        );
        ${jwtSql(STAFF_UID)} SELECT public.rd_save_session_food_orders(
          '{"sessionId":"ses-mact-bk1","mode":"ADD","items":[{"foodItemId":"maggi","quantity":1}]}'::jsonb,
          'mact-bk-sfo-2',
          now()
        );`,
      );

      // Before finalization: pending food is Maggi(2+1=3 * 80=240) + Butter(1 * 30=30) = 270 (4 units), STILL 0 in billed!
      const profBkUnbilled = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mBCode}');`),
      );
      assert.equal(profBkUnbilled.linkedActivity.billedFoodAmountInr, 0);
      assert.equal(profBkUnbilled.linkedActivity.pendingFoodAmountInr, 270);
      assert.equal(profBkUnbilled.linkedActivity.pendingFoodUnitsTotal, 4);
      assert.equal(profBkUnbilled.foodOrderEvents.length, 2);
      assert.ok(profBkUnbilled.foodOrderEvents.some((e) => e.actionKind === 'CREATED'));
      assert.ok(profBkUnbilled.foodOrderEvents.some((e) => e.actionKind === 'ADDED'));
      // History should NOT duplicate booking row separately once converted to session!
      assert.equal(
        profBkUnbilled.historyItems.filter((h) => h.bookingId === 'bk-mact-1').length,
        1,
      );

      // Finalize ses-mact-bk1 -> moves 270 from pendingFoodAmountInr into billedFoodAmountInr (no double-count!)
      const bkSb = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_finalize_session_bill(
            '{"sessionId":"ses-mact-bk1","gameplayAmountInr":250}'::jsonb,
            'mact-bk-sb-final',
            now()
          );`,
        ),
      );
      assert.equal(bkSb.ok, true);
      assert.equal(bkSb.bill.foodSubtotalInr, 270);
      assert.equal(bkSb.bill.finalTotalInr, 520);

      // Mutate live catalog price AFTER finalizing bill (as service_role inside txn) -> Member Details MUST keep ₹80 & ₹30 snapshots!
      execSql(
        db,
        `BEGIN;
         SET LOCAL request.jwt.claims = '{"role":"service_role"}';
         UPDATE public.pos_food_items SET price_inr = 999 WHERE id = 'maggi';
         UPDATE public.pos_food_items SET is_active = false WHERE id = 'butter';
         COMMIT;`,
      );

      const profAfterFinal = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mBCode}');`),
      );
      assert.equal(profAfterFinal.linkedActivity.billedFoodAmountInr, 270);
      assert.equal(profAfterFinal.linkedActivity.pendingFoodAmountInr, 0);
      assert.equal(profAfterFinal.linkedActivity.billedFoodUnitsTotal, 4);
      assert.equal(profAfterFinal.linkedActivity.sessionBilledRevenueInr, 520);
      // Restore catalog price cleanly
      execSql(
        db,
        `BEGIN;
         SET LOCAL request.jwt.claims = '{"role":"service_role"}';
         UPDATE public.pos_food_items SET price_inr = 80 WHERE id = 'maggi';
         UPDATE public.pos_food_items SET is_active = true WHERE id = 'butter';
         COMMIT;`,
      );

      // Admin voids session bill -> revenue clears from active totals & group food claimability releases cleanly!
      const sbVoid = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_void_session_bill(
            '${bkSb.bill.id}'::uuid,
            'Customer billed on wrong table',
            'CASH',
            200,
            0,
            'mact-sb-void-1'
          );`,
        ),
      );
      assert.equal(sbVoid.ok, true);
      assert.equal(sbVoid.bill.isVoided, true);

      const profAfterSbVoid = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mBCode}');`),
      );
      assert.equal(profAfterSbVoid.linkedActivity.sessionBilledRevenueInr, 0);
      assert.equal(profAfterSbVoid.linkedActivity.billedFoodAmountInr, 0);
      assert.equal(profAfterSbVoid.linkedActivity.voidedSessionBillsCount, 1);
      assert.equal(profAfterSbVoid.voidedBills.length, 1);
      assert.equal(profAfterSbVoid.voidedBills[0].billNumber, bkSb.bill.billNumber);
    });

    await test('5. Link conflicts, no-duplicate RECORD_LINKED, admin link resolution, unbilled delete & cancel refund', async () => {
      // Seed linked parent session on Member A and unlinked split child
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display, wallet_member_uuid
        ) VALUES (
          'ses-mact-cluster-p', '32-ps4-b', 'tv32_ps4', '32 B PS4', 'PS4', 1, 1,
          'FIXED', 60, '${timeCfg.clStart}'::timestamptz, ('${timeCfg.clStart}'::timestamptz + interval '60 minutes'), '${timeCfg.clStart}'::timestamptz, ('${timeCfg.clStart}'::timestamptz + interval '60 minutes'),
          false, 0, 'active', 'Arjun Mehta', 'MANUAL', '${timeCfg.bizDate}'::date, 108, '#108', '${mAUuid}'::uuid
        );
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display,
          origin_session_id, parent_session_id, segment_start_time
        ) VALUES (
          'ses-mact-cluster-c', '65-ps5-a', 'tv65_ps5', '65 A PS5', 'PS5', 1, 1,
          'FIXED', 60, '${timeCfg.clStart}'::timestamptz, ('${timeCfg.clStart}'::timestamptz + interval '60 minutes'), '${timeCfg.clStart}'::timestamptz, ('${timeCfg.clStart}'::timestamptz + interval '60 minutes'),
          false, 0, 'active', 'Arjun Mehta', 'MANUAL', '${timeCfg.bizDate}'::date, 108, '#108',
          'ses-mact-cluster-p', 'ses-mact-cluster-p', '${timeCfg.clSegStart}'::timestamptz
        );
        `,
      );

      // Linking unlinked child to Member B MUST FAIL because cluster belongs to Member A!
      const crossLink = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('SESSION', 'ses-mact-cluster-c', '${mBCode}');`,
      );
      assert.equal(crossLink.ok, false);
      assert.equal(crossLink.sqlstate, '23505');

      // Linking previously unlinked session to Member A succeeds and creates 1 RECORD_LINKED audit; repeating emits 0 extra audits!
      execSql(
        db,
        `
        INSERT INTO public.sessions (
          id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, total_pause_seconds, status, customer_name, start_method, business_date, token_number, token_display
        ) VALUES (
          'ses-mact-unlinked', '32-ps4-c', 'tv32_ps4', '32 C PS4', 'PS4', 1, 1,
          'FIXED', 60, '${timeCfg.unlStart}'::timestamptz, ('${timeCfg.unlStart}'::timestamptz + interval '60 minutes'), '${timeCfg.unlStart}'::timestamptz, ('${timeCfg.unlStart}'::timestamptz + interval '60 minutes'),
          false, 0, 'active', 'Arjun Mehta', 'MANUAL', '${timeCfg.bizDate}'::date, 109, '#109'
        );
        `,
      );
      const beforeAuditCount = Number(
        execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${mAUuid}'::uuid AND event_type = 'RECORD_LINKED';`),
      );
      const l1 = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('SESSION', 'ses-mact-unlinked', '${mACode}');`),
      );
      assert.equal(l1.ok, true);
      const l2 = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_link_record_wallet_member('SESSION', 'ses-mact-unlinked', '${mACode}');`),
      );
      assert.equal(l2.ok, true);
      const afterAuditCount = Number(
        execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${mAUuid}'::uuid AND event_type = 'RECORD_LINKED';`),
      );
      assert.equal(afterAuditCount, beforeAuditCount + 1, 'Idempotent re-link must not duplicate RECORD_LINKED audit');

      // Admin resolves cluster conflict reassigning unbilled cluster to Member B
      const resConf = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_resolve_member_link_conflict('SESSION', 'ses-mact-cluster-p', '${mBCode}', 'Wrong member selected at start');`,
        ),
      );
      assert.equal(resConf.ok, true);
      assert.equal(
        execSql(db, `SELECT wallet_member_uuid::text FROM public.sessions WHERE id = 'ses-mact-cluster-c';`),
        mBUuid,
      );

      // Admin deleting billed session MUST FAIL (42501); deleting unbilled cluster child MUST SUCCEED
      const delBilled = execSqlAllowError(
        db,
        `${jwtSql(ADMIN_UID)} SELECT public.rd_delete_unbilled_session('ses-mact-early', 'Cannot delete billed');`,
      );
      assert.equal(delBilled.ok, false);
      assert.equal(delBilled.sqlstate, '42501');

      const delUnbilled = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_delete_unbilled_session('ses-mact-cluster-c', 'Created duplicate setup by mistake');`,
        ),
      );
      assert.equal(delUnbilled.ok, true);
      assert.equal(execSql(db, `SELECT count(*) FROM public.sessions WHERE id = 'ses-mact-cluster-c';`), '0');
      assert.equal(execSql(db, `SELECT count(*) FROM public.session_deletion_audit WHERE session_id = 'ses-mact-cluster-c';`), '1');

      // Booking cancel with advance refund metadata
      execSql(
        db,
        `
        INSERT INTO public.bookings (
          id, station_id, setup_type_id, setup_title, platform, player_count,
          customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time,
          duration_minutes, status, business_date, token_number, token_display,
          payment_status, paid_amount_inr, wallet_member_uuid
        ) VALUES (
          'bk-mact-cancel', '32-ps4-a', 'tv32_ps4', '32 A PS4', 'PS4', 1,
          'Riya Verma', '9877003344', 'FIXED', '${timeCfg.bizDate}'::date,
          '${timeCfg.bkFutStart}'::timestamptz, '${timeCfg.bkFutEnd}'::timestamptz,
          60, 'SCHEDULED', '${timeCfg.bizDate}'::date, 209, '#209',
          'PAID', 150, '${mBUuid}'::uuid
        );
        `,
      );
      const cancelRes = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_apply_mutation(
            'cancel_booking',
            '{"bookingId":"bk-mact-cancel","cancellationReason":"Customer postponed","advanceRefundStatus":"REFUNDED_CASH","refundedCashInr":150}'::jsonb,
            'mact-bk-cancel-1',
            now()
          );`,
        ),
      );
      assert.equal(cancelRes.ok, true);
      assert.equal(cancelRes.booking.status, 'CANCELLED');
      assert.equal(cancelRes.booking.advanceRefundStatus, 'REFUNDED_CASH');
      assert.equal(cancelRes.booking.refundedCashInr, 150);

      // Independent SQL Accounting Balance Check for Member A & RD-000001
      const reconRows = JSON.parse(
        execSql(
          db,
          `SELECT jsonb_agg(jsonb_build_object(
            'memberId', m.member_id,
            'walletBal', w.balance_inr,
            'ledgerNet', coalesce((
              SELECT sum(CASE WHEN wt.direction = 'CREDIT' THEN wt.amount_inr ELSE -wt.amount_inr END)
              FROM public.wallet_transactions wt WHERE wt.member_uuid = m.id
            ), 0),
            'activeSbTotal', coalesce((
              SELECT sum(sb.final_total_inr) FROM public.session_bills sb
              JOIN public.sessions s ON s.id = sb.session_id
              WHERE sb.is_voided = false AND s.wallet_member_uuid = m.id
            ), 0),
            'activePosTotal', coalesce((
              SELECT sum(pb.total_amount_inr) FROM public.pos_bills pb
              WHERE pb.is_voided = false AND pb.wallet_member_uuid = m.id
            ), 0)
          )) FROM public.wallet_members m JOIN public.member_wallets w ON w.member_uuid = m.id;`,
        ),
      );
      for (const row of reconRows) {
        assert.equal(Number(row.walletBal), Number(row.ledgerNet), `Wallet ledger mismatch on ${row.memberId}`);
      }
      const rowA = reconRows.find((r) => r.memberId === mACode);
      const finalProfA = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${mACode}');`),
      );
      assert.equal(finalProfA.linkedActivity.totalBilledRevenueInr, Number(rowA.activeSbTotal) + Number(rowA.activePosTotal));

      // RD-000001 untouched & unchanged
      const preProf = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('RD-000001');`),
      );
      assert.equal(preProf.member.walletBalanceInr, 1000);
      assert.equal(preProf.member.membershipStatus, 'ACTIVE');
    });
  } finally {
    dropIsolatedDb(db);
  }
});
