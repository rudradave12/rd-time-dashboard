import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';

if (fs.existsSync('.env')) {
  process.loadEnvFile?.('.env');
}

function normalizeSupabaseUrl(value) {
  return String(value || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const SUPABASE_URL = normalizeSupabaseUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
const SUPABASE_KEY = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error('Set SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SECRET_KEY in environment or .env');
}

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
  let regSession = null;
  let openSession = null;
  let bk = null;
  let startResult = null;
  let bkA = null;
  let bkB = null;
  let testGroupId = null;

  try {
    // Clean up test sequences if left from previous runs
    await supabase.from('daily_token_sequences').delete().in('business_date', [testDateA, testDateB]);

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
    const todayStr = new Date().toISOString().slice(0, 10);
    const testBookingMutation = {
      mutation_id: `test_mut_bk_${Date.now()}`,
      operation: 'create_booking',
      payload: {
        stationId: 'pc-05',
        playerCount: 1,
        customerName: 'Advance Rahul',
        customerPhone: '9876543210',
        scheduledStartTime: `${todayStr}T14:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      }
    };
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
        scheduledStartTime: `${todayStr}T14:30:00.000Z`,
        durationMinutes: 60
      }
    };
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
    const { data: startRes, error: startErr } = await supabase.rpc('rd_start_booking_locked_window', {
      p_payload: { bookingId: bk?.id }
    });
    startResult = startRes;
    assert(!startErr && startResult && startResult.session, `Advance booking started into live session ${startErr ? startErr.message : ''}`);
    assert(startResult?.session?.tokenDisplay === bkTokenDisplay,
      `Started session inherits exact booking token: ${startResult?.session?.tokenDisplay} == ${bkTokenDisplay}`);

    // 9. Cancellation Does NOT Reuse Token
    console.log('\n--- 9. Cancellation Does NOT Reuse Token ---');
    // Create booking A, cancel it, then create booking B -> booking B must have strictly higher token
    const { data: bkAData } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'create_booking',
      p_payload: {
        stationId: 'pc-04',
        playerCount: 1,
        customerName: 'Cancel Test A',
        scheduledStartTime: `${todayStr}T15:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      },
      p_mutation_id: `test_mut_bk_a_${Date.now()}`
    });
    bkA = bkAData;
    const tokenA = bkA?.booking?.tokenNumber;

    // Cancel booking A
    await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'cancel_booking',
      p_payload: { bookingId: bkA?.booking?.id },
      p_mutation_id: `test_mut_bk_cancel_${Date.now()}`
    });

    // Create booking B
    const { data: bkBData } = await supabase.rpc('rd_apply_mutation_core', {
      p_operation: 'create_booking',
      p_payload: {
        stationId: 'pc-04',
        playerCount: 1,
        customerName: 'New Test B',
        scheduledStartTime: `${todayStr}T15:00:00.000Z`,
        durationMinutes: 60,
        allowConflict: true
      },
      p_mutation_id: `test_mut_bk_b_${Date.now()}`
    });
    bkB = bkBData;
    const tokenB = bkB?.booking?.tokenNumber;
    assert(tokenB > tokenA, `Token after cancellation is strictly monotonic (Token A: ${tokenA}, Token B: ${tokenB}, never reused)`);

  } catch (error) {
    console.error('Test execution error:', error);
    failed++;
  } finally {
    // Clean up test records
    console.log('\n--- Cleaning up test records ---');
    if (regSession?.id) await supabase.from('sessions').delete().eq('id', regSession.id);
    if (openSession?.id) await supabase.from('sessions').delete().eq('id', openSession.id);
    if (startResult?.session?.id) await supabase.from('sessions').delete().eq('id', startResult.session.id);
    if (bk?.id) await supabase.from('bookings').delete().eq('id', bk.id);
    if (bkA?.booking?.id) await supabase.from('bookings').delete().eq('id', bkA.booking.id);
    if (bkB?.booking?.id) await supabase.from('bookings').delete().eq('id', bkB.booking.id);
    if (testGroupId) await supabase.from('booking_groups').delete().eq('id', testGroupId);
    await supabase.from('daily_token_sequences').delete().in('business_date', [testDateA, testDateB]);

    // Restore stations to available
    await supabase.from('stations').update({ status: 'available' }).in('id', ['pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08']);
  }

  console.log('\n================================================================');
  console.log(`  SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================');

  if (failed > 0) process.exit(1);
}

runTests();
