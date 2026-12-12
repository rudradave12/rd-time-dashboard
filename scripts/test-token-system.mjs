import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { assertSyntheticTestBusinessDate, resolveStagingMutationTarget } from './test-mutation-safety.mjs';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

function normalizeSupabaseUrl(value) {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const { supabaseUrl, supabaseKey: SUPABASE_KEY } = resolveStagingMutationTarget();
const SUPABASE_URL = normalizeSupabaseUrl(supabaseUrl);

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false },
});

async function runTests() {
  console.log('================================================================');
  console.log('   RD DASHBOARD — TASK 2 DAILY TOKEN NUMBER SYSTEM VERIFICATION ');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  const testDateA = '2099-01-01';
  const testDateB = '2099-01-02';
  assertSyntheticTestBusinessDate(testDateA);
  assertSyntheticTestBusinessDate(testDateB);
  let regSession = null;
  let openSession = null;
  let bk = null;
  let startResult = null;
  let bkA = null;
  let bkB = null;
  let testGroupId = null;
  const createdMutationIds = [];

  try {
    // Clean up test sequences if left from previous runs
    await supabase.from('daily_token_sequences').delete().in('business_date', [testDateA, testDateB, '2099-01-03']);

    // 1. Sequence Generation on New Business Date
    console.log('--- 1. Daily Token Sequence & Formatting ---');
    const { data: res1, error: e1 } = await supabase.rpc('rd_generate_daily_token', { p_business_date: testDateA });
    const t1 = res1?.[0];
    assert(!e1 && t1?.token_num === 1, 'First token on date starts at 1');
    assert(t1?.token_disp === 'TOKEN #001', `First token formatted as TOKEN #001 (got ${t1?.token_disp})`);

    const { data: res2, error: e2 } = await supabase.rpc('rd_generate_daily_token', { p_business_date: testDateA });
    const t2 = res2?.[0];
    assert(!e2 && t2?.token_num === 2, 'Second token increments to 2');
    assert(t2?.token_disp === 'TOKEN #002', `Second token formatted as TOKEN #002 (got ${t2?.token_disp})`);

    // 2. Business Date Reset
    console.log('\n--- 2. Business Date Automatic Reset ---');
    const { data: resB1, error: eB1 } = await supabase.rpc('rd_generate_daily_token', { p_business_date: testDateB });
    const tB1 = resB1?.[0];
    assert(!eB1 && tB1?.token_num === 1, 'Next business day starts fresh at 1');
    assert(tB1?.token_disp === 'TOKEN #001', 'Next business day displays TOKEN #001');

    // Sequence for testDateA should continue from 3
    const { data: res3, error: e3 } = await supabase.rpc('rd_generate_daily_token', { p_business_date: testDateA });
    const t3 = res3?.[0];
    assert(!e3 && t3?.token_num === 3, 'Original business day sequence preserved at 3');
    assert(t3?.token_disp === 'TOKEN #003', 'Original business day displays TOKEN #003');

    // 3. Database-Safe Concurrency Test (Simultaneous parallel requests)
    console.log('\n--- 3. Concurrency & Race-Condition Protection ---');
    const parallelCalls = 10;
    const promises = Array.from({ length: parallelCalls }).map(() =>
      supabase.rpc('rd_generate_daily_token', { p_business_date: testDateA })
    );
    const results = await Promise.all(promises);
    const numbers = results.map(r => r.data?.[0]?.token_num);
    const uniqueNumbers = new Set(numbers);
    assert(uniqueNumbers.size === parallelCalls, `All ${parallelCalls} parallel token requests produced unique numbers (no collisions)`);
    const sorted = [...numbers].sort((a, b) => a - b);
    assert(sorted[0] === 4 && sorted[sorted.length - 1] === 13, `Numbers are strictly sequential from 4 to 13 (got ${sorted[0]} to ${sorted[sorted.length - 1]})`);

    // 4. Multi-Setup Booking Group Sharing Single Token
    console.log('\n--- 4. Multi-Setup Booking Group Token Sharing ---');
    testGroupId = `test_grp_${Date.now()}`;
    // Simulate 3 setups for the same booking group (e.g., Rahul on PS5 50 A, PS5 65 B, PC 03)
    const { data: resG1 } = await supabase.rpc('rd_get_or_create_group_token', {
      p_group_id: testGroupId,
      p_business_date: testDateA
    });
    const gToken1 = resG1?.[0];
    const { data: resG2 } = await supabase.rpc('rd_get_or_create_group_token', {
      p_group_id: testGroupId,
      p_business_date: testDateA
    });
    const gToken2 = resG2?.[0];
    const { data: resG3 } = await supabase.rpc('rd_get_or_create_group_token', {
      p_group_id: testGroupId,
      p_business_date: testDateA
    });
    const gToken3 = resG3?.[0];

    assert(gToken1?.token_num != null && gToken1?.token_num === gToken2?.token_num && gToken2?.token_num === gToken3?.token_num,
      `All 3 setups in group share the exact same token number (${gToken1?.token_num})`);
    assert(gToken1?.token_disp != null && gToken1?.token_disp === gToken2?.token_disp && gToken2?.token_disp === gToken3?.token_disp,
      `All 3 setups in group share the exact same token display (${gToken1?.token_disp})`);

    // Verify group token was persisted in booking_groups
    const { data: groupRow } = await supabase.from('booking_groups').select('*').eq('id', testGroupId).single();
    assert(groupRow && groupRow.token_number === gToken1.token_num, 'Token persisted on booking_groups row');

    // 5. Regular Session Token Generation
    console.log('\n--- 5. Regular Walk-in Session Token Generation ---');
    const testSessionMutation = {
      mutation_id: `test_mut_reg_${Date.now()}`,
      operation: 'create_session',
      payload: {
        stationId: 'pc-06',
        playerCount: 1,
        mode: 'FIXED',
        plannedDurationMinutes: 60,
        customerName: 'Test Token Walkin'
      }
    };
    createdMutationIds.push(testSessionMutation.mutation_id);
    const { data: regResult, error: regErr } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: testSessionMutation.operation,
      p_payload: testSessionMutation.payload,
      p_mutation_id: testSessionMutation.mutation_id,
      p_client_timestamp: new Date().toISOString()
    });
    assert(!regErr && regResult && regResult.session, `Regular session created via authoritative mutation ${regErr ? regErr.message : ''}`);
    regSession = regResult?.session;
    assert(regSession?.tokenNumber != null && regSession?.tokenDisplay != null,
      `Regular session has token assigned: ${regSession?.tokenDisplay} (#${regSession?.tokenNumber})`);
    const regSessionToken = regSession?.tokenDisplay;

    // 6. Open Timer Token Generation
    console.log('\n--- 6. Open Timer Token Generation ---');
    const testOpenTimerMutation = {
      mutation_id: `test_mut_open_${Date.now()}`,
      operation: 'create_session',
      payload: {
        stationId: 'pc-07',
        playerCount: 1,
        mode: 'OPEN_TIMER',
        plannedDurationMinutes: 0,
        customerName: 'Test Open Timer'
      }
    };
    createdMutationIds.push(testOpenTimerMutation.mutation_id);
    const { data: openResult, error: openErr } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: testOpenTimerMutation.operation,
      p_payload: testOpenTimerMutation.payload,
      p_mutation_id: testOpenTimerMutation.mutation_id,
      p_client_timestamp: new Date().toISOString()
    });
    assert(!openErr && openResult && openResult.session, `Open Timer session created ${openErr ? openErr.message : ''}`);
    openSession = openResult?.session;
    assert(openSession?.tokenNumber != null && openSession?.tokenDisplay != null,
      `Open Timer session has token assigned: ${openSession?.tokenDisplay} (#${openSession?.tokenNumber})`);

    // 7. Transfer Setup Preserves Token
    console.log('\n--- 7. Transfer Setup Preserves Token ---');
    const testTransferMutation = {
      mutation_id: `test_mut_xfer_${Date.now()}`,
      operation: 'transfer_session',
      payload: {
        sessionId: regSession?.id,
        targetStationId: 'pc-08',
        reason: 'Staff Adjustment'
      }
    };
    createdMutationIds.push(testTransferMutation.mutation_id);
    const { data: xferResult, error: xferErr } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: testTransferMutation.operation,
      p_payload: testTransferMutation.payload,
      p_mutation_id: testTransferMutation.mutation_id,
      p_client_timestamp: new Date().toISOString()
    });
    assert(!xferErr && xferResult && xferResult.session, 'Session transferred');
    assert(xferResult?.session?.tokenDisplay === regSessionToken,
      `Transferred session preserved original token: ${xferResult?.session?.tokenDisplay} == ${regSessionToken}`);

    // 8. Advanced Booking Creation & Auto-Start Token Preservation
    console.log('\n--- 8. Advanced Booking Creation & Auto-Start Token Preservation ---');
    const futureTestDate = '2099-01-03';
    assertSyntheticTestBusinessDate(futureTestDate);
    const testBookingMutation = {
      mutation_id: `test_mut_bk_${Date.now()}`,
      operation: 'create_booking',
      payload: {
        stationId: 'pc-05',
        playerCount: 1,
        customerName: 'Advance Rahul',
        customerPhone: '9876543210',
        scheduledStartTime: `${futureTestDate}T14:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      }
    };
    createdMutationIds.push(testBookingMutation.mutation_id);
    const { data: bkResult, error: bkErr } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: testBookingMutation.operation,
      p_payload: testBookingMutation.payload,
      p_mutation_id: testBookingMutation.mutation_id,
      p_client_timestamp: new Date().toISOString()
    });
    assert(!bkErr && bkResult && bkResult.booking, `Advance booking created ${bkErr ? bkErr.message : ''}`);
    bk = bkResult?.booking;
    assert(bk?.tokenNumber != null && bk?.tokenDisplay != null,
      `Advance booking has token assigned: ${bk?.tokenDisplay} (#${bk?.tokenNumber})`);
    const bkTokenDisplay = bk?.tokenDisplay;

    // Reschedule / edit booking must preserve token
    const testRescheduleMutation = {
      mutation_id: `test_mut_resched_${Date.now()}`,
      operation: 'update_booking',
      payload: {
        bookingId: bk?.id,
        scheduledStartTime: `${futureTestDate}T14:30:00.000Z`,
        durationMinutes: 60
      }
    };
    createdMutationIds.push(testRescheduleMutation.mutation_id);
    const { data: reschedResult, error: reschedErr } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: testRescheduleMutation.operation,
      p_payload: testRescheduleMutation.payload,
      p_mutation_id: testRescheduleMutation.mutation_id,
      p_client_timestamp: new Date().toISOString()
    });
    assert(!reschedErr && reschedResult && reschedResult.booking, 'Booking rescheduled');
    assert(reschedResult?.booking?.tokenDisplay === bkTokenDisplay,
      `Rescheduled booking preserved original token: ${reschedResult?.booking?.tokenDisplay} == ${bkTokenDisplay}`);

    // Auto-start booking via rd_start_booking_locked_window
    const startBookingMutId = `test_mut_start_bk_${Date.now()}`;
    createdMutationIds.push(startBookingMutId);
    const { data: startRes, error: startErr } = await supabase.rpc('rd_start_booking_locked_window', {
      p_payload: { bookingId: bk?.id },
      p_mutation_id: startBookingMutId,
    });
    startResult = startRes;
    assert(!startErr && startResult && startResult.session, `Advance booking started into live session ${startErr ? startErr.message : ''}`);
    assert(startResult?.session?.tokenDisplay === bkTokenDisplay,
      `Started session inherits exact booking token: ${startResult?.session?.tokenDisplay} == ${bkTokenDisplay}`);

    // 9. Cancellation Does NOT Reuse Token
    console.log('\n--- 9. Cancellation Does NOT Reuse Token ---');
    // Create booking A, cancel it, then create booking B -> booking B must have strictly higher token
    const bkAMutId = `test_mut_bk_a_${Date.now()}`;
    createdMutationIds.push(bkAMutId);
    const { data: bkAData } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'create_booking',
      p_payload: {
        stationId: 'pc-04',
        playerCount: 1,
        customerName: 'Cancel Test A',
        scheduledStartTime: `${futureTestDate}T15:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      },
      p_mutation_id: bkAMutId
    });
    bkA = bkAData;
    const tokenA = bkA?.booking?.tokenNumber;

    // Cancel booking A
    const bkCancelMutId = `test_mut_bk_cancel_${Date.now()}`;
    createdMutationIds.push(bkCancelMutId);
    await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'cancel_booking',
      p_payload: { bookingId: bkA?.booking?.id },
      p_mutation_id: bkCancelMutId
    });

    // Create booking B
    const bkBMutId = `test_mut_bk_b_${Date.now()}`;
    createdMutationIds.push(bkBMutId);
    const { data: bkBData } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'create_booking',
      p_payload: {
        stationId: 'pc-04',
        playerCount: 1,
        customerName: 'New Test B',
        scheduledStartTime: `${futureTestDate}T15:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      },
      p_mutation_id: bkBMutId
    });
    bkB = bkBData;
    const tokenB = bkB?.booking?.tokenNumber;
    assert(tokenB > tokenA, `Token after cancellation is strictly monotonic (Token A: ${tokenA}, Token B: ${tokenB}, never reused)`);

  } catch (error) {
    console.error('Test execution error:', error);
    failed++;
  } finally {
    // Clean up test records in isolated staging/local database only
    console.log('\n--- Cleaning up test records ---');
    const delSessionIds = [regSession?.id, openSession?.id, startResult?.session?.id].filter(Boolean);
    const delBookingIds = [bk?.id, bkA?.booking?.id, bkB?.booking?.id].filter(Boolean);
    if (delSessionIds.length) {
      await supabase.from('operational_events').delete().in('entity_id', delSessionIds);
      await supabase.from('mutation_receipts').delete().in('entity_id', delSessionIds);
      await supabase.from('sessions').delete().in('id', delSessionIds);
    }
    if (delBookingIds.length) {
      await supabase.from('operational_events').delete().in('entity_id', delBookingIds);
      await supabase.from('mutation_receipts').delete().in('entity_id', delBookingIds);
      await supabase.from('bookings').delete().in('id', delBookingIds);
    }
    if (createdMutationIds.length) {
      await supabase.from('operational_events').delete().in('mutation_id', createdMutationIds);
      await supabase.from('mutation_receipts').delete().in('mutation_id', createdMutationIds);
    }
    if (testGroupId) await supabase.from('booking_groups').delete().eq('id', testGroupId);
    await supabase.from('daily_token_sequences').delete().in('business_date', [testDateA, testDateB, '2099-01-03']);

    // Restore stations to available
    await supabase.from('stations').update({ status: 'available' }).in('id', ['pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08']);
  }

  console.log('\n================================================================');
  console.log(`  SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  if (failed > 0) process.exit(1);
}

runTests();
