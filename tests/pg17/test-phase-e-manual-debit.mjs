import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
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
  pgHost,
  pgPort,
  pgUser,
  psqlBin,
  runTestRunner,
} from './lib/pg17-harness.mjs';

const execFileAsync = promisify(execFile);

const APPLIED_STACK = [
  '20261226161547_rd_rbac_and_pricing_hardening.sql',
  '20261226161903_rd_wallet_status_expiry_deduct_and_opening.sql',
  '20261226162032_rd_wallet_record_linking_and_unified_history.sql',
  '20261226162157_rd_persistent_device_sessions.sql',
  '20261226162237_rd_pos_wallet_split_receivables.sql',
  '20261226162252_rd_security_definer_search_path_hardening.sql',
];

function findManualDebitMigrationFile() {
  const match = fs.readdirSync(migrationsDir).find((name) => /_rd_wallet_manual_debit\.sql$/i.test(name));
  if (!match) {
    throw new Error('Could not find *_rd_wallet_manual_debit.sql in supabase/migrations.');
  }
  return path.join(migrationsDir, match);
}

async function execSqlAsync(db, sql) {
  try {
    const { stdout } = await execFileAsync(
      psqlBin,
      ['-h', pgHost, '-p', pgPort, '-U', pgUser, '-d', db, '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql],
      { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } },
    );
    return { ok: true, stdout: stdout.trim() };
  } catch (err) {
    return { ok: false, stderr: String(err?.stderr || err?.message || err) };
  }
}

await runTestRunner('PHASE E PG17 STANDALONE MANUAL WALLET DEBIT SUITE', async (test) => {
  const db = createIsolatedProdCloneDb('rd_pe');
  try {
    for (const mig of APPLIED_STACK) {
      execSqlFile(db, path.join(migrationsDir, mig));
    }
    const manualDebitMig = findManualDebitMigrationFile();
    execSqlFile(db, manualDebitMig);

    // Register isolated test members cleanly inside the disposable clone DB
    const regActive = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Active Gamer","mobileNumber":"9000000001","membershipDurationMonths":3,"openingBalanceInr":1000,"openingPaymentMethod":"CASH"}'::jsonb, 'pe-reg-1');`,
      ),
    );
    const activeCode = regActive.member.memberId;
    const activeUuid = regActive.member.id;

    const regFrozen = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Blocked Gamer","mobileNumber":"9000000002","membershipDurationMonths":3,"openingBalanceInr":600,"openingPaymentMethod":"UPI"}'::jsonb, 'pe-reg-2');`,
      ),
    );
    const blockedCode = regFrozen.member.memberId;
    execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${blockedCode}', 'BLOCK', 'Hold');`);

    const regExp = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Expired Gamer","mobileNumber":"9000000003","membershipDurationMonths":3,"openingBalanceInr":400,"openingPaymentMethod":"CASH"}'::jsonb, 'pe-reg-3');`,
      ),
    );
    const expiredCode = regExp.member.memberId;
    execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${expiredCode}', 'EXPIRE', 'Expired now');`);

    const regArch = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Archived Gamer","mobileNumber":"9000000004","membershipDurationMonths":3,"openingBalanceInr":250,"openingPaymentMethod":"CASH"}'::jsonb, 'pe-reg-4');`,
      ),
    );
    const archivedCode = regArch.member.memberId;
    execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${archivedCode}', 'ARCHIVE', 'Archived check');`);

    const regWalletState = JSON.parse(
      execSql(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"WalletState Gamer","mobileNumber":"9000000005","membershipDurationMonths":3,"openingBalanceInr":350,"openingPaymentMethod":"UPI"}'::jsonb, 'pe-reg-5');`,
      ),
    );
    const walletStateCode = regWalletState.member.memberId;
    const walletStateUuid = regWalletState.member.id;

    await test('1. Security metadata, single overload, search_path="" & anon/unauth rejection', async () => {
      const meta = JSON.parse(
        execSql(
          db,
          `SELECT jsonb_build_object(
            'cnt', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'rd_wallet_manual_debit'),
            'secdef', p.prosecdef,
            'config', p.proconfig,
            'anon_exec', pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'),
            'auth_exec', pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
          ) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'rd_wallet_manual_debit';`,
        ),
      );
      assert.equal(meta.cnt, 1);
      assert.equal(meta.secdef, true);
      assert.deepEqual(meta.config, ['search_path=""']);
      assert.equal(meta.anon_exec, false);
      assert.equal(meta.auth_exec, true);

      const anonCall = execSqlAllowError(
        db,
        `${anonSql()} SELECT public.rd_wallet_manual_debit('${activeCode}', 50, 'Anon test', 'idem-anon-1', null);`,
      );
      assert.equal(anonCall.ok, false);
      assert.equal(anonCall.sqlstate, '42501');

      const unknownCall = execSqlAllowError(
        db,
        `${jwtSql(UNKNOWN_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 50, 'Unknown user', 'idem-unk-1', null);`,
      );
      assert.equal(unknownCall.ok, false);
      assert.equal(unknownCall.sqlstate, '42501');

      const inactiveCall = execSqlAllowError(
        db,
        `${jwtSql(INACTIVE_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 50, 'Inactive user', 'idem-inact-1', null);`,
      );
      assert.equal(inactiveCall.ok, false);
      assert.equal(inactiveCall.sqlstate, '42501');
    });

    await test('2. Phase 1D Acceptance (₹1,000->₹100->₹900 + replay) & Staff/Admin audit without POS/session bills', async () => {
      const countsBefore = JSON.parse(
        execSql(
          db,
          `SELECT jsonb_build_object(
            'pos_bills', (SELECT count(*) FROM public.pos_bills),
            'session_bills', (SELECT count(*) FROM public.session_bills),
            'pos_payments', (SELECT count(*) FROM public.pos_bill_payments)
          );`,
        ),
      );

      // Exact Phase 1D acceptance check: ₹1,000 -> ₹100 -> ₹900 + immediate idempotent replay
      const regAccept = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Accept Gamer","mobileNumber":"9000000099","membershipDurationMonths":3,"openingBalanceInr":1000,"openingPaymentMethod":"CASH"}'::jsonb, 'pe-reg-accept-1');`,
        ),
      );
      const acceptUuid = regAccept.member.id;
      const acceptCode = regAccept.member.memberId;

      const d100 = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${acceptCode}', 100, 'Acceptance ₹100 manual debit', 'idem-accept-100', null);`,
        ),
      );
      assert.equal(d100.ok, true);
      assert.equal(d100.replayed, false);
      assert.equal(d100.member.walletBalanceInr, 900);
      assert.equal(d100.transaction.transactionType, 'MANUAL_ADJUSTMENT');
      assert.equal(d100.transaction.direction, 'DEBIT');
      assert.equal(d100.transaction.paymentMethod, 'ADJUSTMENT');
      assert.equal(d100.transaction.previousBalanceInr, 1000);
      assert.equal(d100.transaction.resultingBalanceInr, 900);

      const acceptAuditCount1 = Number(
        execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${acceptUuid}' AND event_type = 'WALLET_DEDUCTION';`),
      );
      const acceptTxCount1 = Number(
        execSql(db, `SELECT count(*) FROM public.wallet_transactions WHERE member_uuid = '${acceptUuid}' AND transaction_type = 'MANUAL_ADJUSTMENT';`),
      );
      assert.equal(acceptAuditCount1, 1);
      assert.equal(acceptTxCount1, 1);

      // Repeat exact request with same idempotency key
      const d100Replay = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${acceptCode}', 100, 'Acceptance ₹100 manual debit', 'idem-accept-100', null);`,
        ),
      );
      assert.equal(d100Replay.ok, true);
      assert.equal(d100Replay.replayed, true);
      assert.equal(d100Replay.member.walletBalanceInr, 900);
      assert.equal(
        Number(execSql(db, `SELECT count(*) FROM public.wallet_transactions WHERE member_uuid = '${acceptUuid}' AND transaction_type = 'MANUAL_ADJUSTMENT';`)),
        1,
      );
      assert.equal(
        Number(execSql(db, `SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${acceptUuid}' AND event_type = 'WALLET_DEDUCTION';`)),
        1,
      );

      const staffRes = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 250, 'Counter cash refund adjustment', 'idem-md-staff-1', 'Approved by desk');`,
        ),
      );
      assert.equal(staffRes.ok, true);
      assert.equal(staffRes.replayed, false);
      assert.equal(staffRes.member.walletBalanceInr, 750);
      assert.equal(staffRes.transaction.transactionType, 'MANUAL_ADJUSTMENT');
      assert.equal(staffRes.transaction.txType, 'ADJUSTMENT_DEBIT');
      assert.equal(staffRes.transaction.direction, 'DEBIT');
      assert.equal(staffRes.transaction.paymentMethod, 'ADJUSTMENT');
      assert.equal(staffRes.transaction.sourceType, 'MANUAL_ADJUSTMENT');
      assert.equal(staffRes.transaction.sourceId, null);
      assert.equal(staffRes.transaction.previousBalanceInr, 1000);
      assert.equal(staffRes.transaction.resultingBalanceInr, 750);

      const adminRes = JSON.parse(
        execSql(
          db,
          `${jwtSql(ADMIN_UID)} SELECT public.rd_wallet_manual_debit('${activeUuid}', 50, 'Damage fee correction', 'idem-md-admin-1', null);`,
        ),
      );
      assert.equal(adminRes.member.walletBalanceInr, 700);

      const countsAfter = JSON.parse(
        execSql(
          db,
          `SELECT jsonb_build_object(
            'pos_bills', (SELECT count(*) FROM public.pos_bills),
            'session_bills', (SELECT count(*) FROM public.session_bills),
            'pos_payments', (SELECT count(*) FROM public.pos_bill_payments),
            'audits', (SELECT count(*) FROM public.wallet_member_audit WHERE member_uuid = '${activeUuid}' AND event_type = 'WALLET_DEDUCTION')
          );`,
        ),
      );
      assert.equal(countsAfter.pos_bills, countsBefore.pos_bills);
      assert.equal(countsAfter.session_bills, countsBefore.session_bills);
      assert.equal(countsAfter.pos_payments, countsBefore.pos_payments);
      assert.equal(countsAfter.audits, 2);
    });

    await test('3. Validation, lifecycle blocks (EXPIRED/BLOCKED/FROZEN/CLOSED) & insufficient balance rejections', async () => {
      const badReason = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 50, '  ', 'idem-bad-1', null);`,
      );
      assert.equal(badReason.sqlstate, '22023');

      const badAmt = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 0, 'Zero invalid', 'idem-bad-2', null);`,
      );
      assert.equal(badAmt.sqlstate, '22023');

      const badIdem = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 10, 'Missing idem', '', null);`,
      );
      assert.equal(badIdem.sqlstate, '22023');

      const shortReason = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 10, 'ab', 'idem-bad-r-short', null);`,
      );
      assert.equal(shortReason.sqlstate, '22023');

      const longReason = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 10, '${'R'.repeat(121)}', 'idem-bad-r-long', null);`,
      );
      assert.equal(longReason.sqlstate, '22023');

      const overMaxAmt = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 50001, 'Over 50k limit', 'idem-bad-maxamt', null);`,
      );
      assert.equal(overMaxAmt.sqlstate, '22023');

      const longNotes = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 10, 'Valid reason', 'idem-bad-notes-201', '${'N'.repeat(201)}');`,
      );
      assert.equal(longNotes.sqlstate, '22023');

      // 6 lifecycle actions on isolated test member: BLOCK -> RESTORE -> REPLACE_CARD -> DEACTIVATE -> ARCHIVE
      const regLife = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_register_wallet_member('{"fullName":"Lifecycle Six","mobileNumber":"9000000077","membershipDurationMonths":3,"openingBalanceInr":200,"openingPaymentMethod":"CASH"}'::jsonb, 'pe-reg-life6');`,
        ),
      );
      const lifeCode = regLife.member.memberId;
      const bRes = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${lifeCode}', 'BLOCK', 'Test block');`));
      assert.equal(bRes.member.membershipStatus, 'BLOCKED');
      assert.equal(bRes.member.walletBalanceInr, 200);
      const rRes = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${lifeCode}', 'RESTORE', 'Test restore');`));
      assert.equal(rRes.member.membershipStatus, 'ACTIVE');
      assert.equal(rRes.member.walletBalanceInr, 200);
      const repRes = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${lifeCode}', 'REPLACE_CARD', 'Theme refresh');`));
      assert.equal(repRes.member.memberId, lifeCode);
      assert.equal(repRes.member.walletBalanceInr, 200);
      const deactRes = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${lifeCode}', 'DEACTIVATE', 'Staff deactivation');`));
      assert.equal(deactRes.member.membershipStatus, 'EXPIRED');
      assert.equal(deactRes.member.walletBalanceInr, 0);
      assert.equal(deactRes.member.expiredLockedAmountInr, 200);
      const archRes = JSON.parse(execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_update_wallet_member_status('${lifeCode}', 'ARCHIVE', 'Test archive');`));
      assert.equal(archRes.member.membershipStatus, 'ARCHIVED');

      const insuff = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 9999, 'Too large', 'idem-insuff-1', null);`,
      );
      assert.equal(insuff.sqlstate, '22023');

      const blkCall = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${blockedCode}', 50, 'Blocked check', 'idem-blk-1', null);`,
      );
      assert.equal(blkCall.sqlstate, '42501');

      const expCall = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${expiredCode}', 50, 'Expired check', 'idem-exp-1', null);`,
      );
      assert.equal(expCall.sqlstate, '42501');

      const archCall = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${archivedCode}', 50, 'Archived check', 'idem-arch-1', null);`,
      );
      assert.equal(archCall.sqlstate, '42501');

      execSql(db, `UPDATE public.member_wallets SET wallet_status = 'FROZEN' WHERE member_uuid = '${walletStateUuid}';`);
      const frozenWalletCall = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${walletStateCode}', 50, 'Frozen wallet check', 'idem-frz-1', null);`,
      );
      assert.equal(frozenWalletCall.sqlstate, '42501');

      execSql(db, `UPDATE public.member_wallets SET wallet_status = 'CLOSED' WHERE member_uuid = '${walletStateUuid}';`);
      const closedWalletCall = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${walletStateCode}', 50, 'Closed wallet check', 'idem-cls-1', null);`,
      );
      assert.equal(closedWalletCall.sqlstate, '42501');

      const profAfter = JSON.parse(
        execSql(db, `${jwtSql(STAFF_UID)} SELECT public.rd_get_wallet_member_profile('${activeCode}');`),
      );
      const manualTx = (profAfter.transactions || []).find((t) => t.transactionType === 'MANUAL_ADJUSTMENT');
      assert.ok(manualTx, 'Expected MANUAL_ADJUSTMENT entry inside rd_get_wallet_member_profile');
      assert.equal(manualTx.paymentMethod, 'ADJUSTMENT');
      assert.equal(manualTx.direction, 'DEBIT');
    });

    await test('4. Idempotency replay & key-reuse conflict (23505) + parallel race concurrency safety', async () => {
      const replay = JSON.parse(
        execSql(
          db,
          `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 250, 'Counter cash refund adjustment', 'idem-md-staff-1', 'Approved by desk');`,
        ),
      );
      assert.equal(replay.replayed, true);
      assert.equal(replay.member.walletBalanceInr, 700);

      const reuseConflict = execSqlAllowError(
        db,
        `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 100, 'Different payload', 'idem-md-staff-1', null);`,
      );
      assert.equal(reuseConflict.ok, false);
      assert.equal(reuseConflict.sqlstate, '23505');

      // Remaining balance = ₹700. Fire 4 parallel 300 INR debits -> 2 must succeed (final 100), 2 fail cleanly
      const raceCalls = await Promise.all(
        [1, 2, 3, 4].map((i) =>
          execSqlAsync(
            db,
            `${jwtSql(STAFF_UID)} SELECT public.rd_wallet_manual_debit('${activeCode}', 300, 'Parallel manual race', 'idem-race-${i}', null);`,
          ),
        ),
      );
      const successes = raceCalls.filter((r) => r.ok);
      const failures = raceCalls.filter((r) => !r.ok);
      assert.equal(successes.length, 2, `Expected 2 successes from ₹700 balance, got ${successes.length}`);
      assert.equal(failures.length, 2, `Expected 2 insufficient failures, got ${failures.length}`);

      const finalBal = Number(execSql(db, `SELECT balance_inr FROM public.member_wallets WHERE member_uuid = '${activeUuid}';`));
      assert.equal(finalBal, 100);
    });
  } finally {
    dropIsolatedDb(db);
  }
});
