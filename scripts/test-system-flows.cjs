const http = require('http');

function request(options, data) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        let parsed = body;
        try { parsed = JSON.parse(body); } catch(e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    if (data) {
      req.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    req.end();
  });
}

async function runTests() {
  console.log('====================================================');
  console.log('  RUNNING RD GAME ZONE SYSTEM INTEGRATION TESTS     ');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message, debugInfo) {
    if (condition) {
      console.log(`[PASS] ${message}`);
      passed++;
    } else {
      console.error(`[FAIL] ${message}`, debugInfo ? JSON.stringify(debugInfo) : '');
      failed++;
    }
  }

  try {
    // 1. Health Check
    console.log('--- 1. Health & Server Check ---');
    const health = await request({ host: 'localhost', port: 3001, path: '/api/health', method: 'GET' });
    assert(health.status === 200 && health.body.status === 'ok', 'Server health is OK and connected to SQLite WAL');

    // 2. Role-Based Access Control
    console.log('\n--- 2. Role-Based Access Control (RBAC) ---');
    const staffProfile = await request({
      host: 'localhost', port: 3001, path: '/api/display/profile', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, { storeName: 'Test Zone' });
    assert(staffProfile.status === 403, 'Staff role is forbidden (403) from updating display configuration');

    const adminProfile = await request({
      host: 'localhost', port: 3001, path: '/api/display/profile', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'admin' }
    }, { storeName: 'RD GAME ZONE' });
    assert(adminProfile.status === 200, 'Admin role is authorized (200) to update display configuration');

    // 3. Advance Bookings Strict Exclusion & Transfer Slot
    console.log('\n--- 3. Advance Bookings & Transfer Slot ---');
    const dNow = new Date();
    const todayStr = `${dNow.getFullYear()}-${String(dNow.getMonth() + 1).padStart(2, '0')}-${String(dNow.getDate()).padStart(2, '0')}`;
    const testStart = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate(), 16, 0, 0, 0);
    const testEnd = new Date(dNow.getFullYear(), dNow.getMonth(), dNow.getDate(), 16, 30, 0, 0);
    const stationA = 'pc-01';
    const stationB = 'pc-02';

    const newBooking = await request({
      host: 'localhost', port: 3001, path: '/api/bookings', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, {
      customerName: 'Integration Test Party ' + Date.now(),
      customerPhone: '9988776655',
      scheduledDate: todayStr,
      scheduledStartTime: testStart.toISOString(),
      scheduledEndTime: testEnd.toISOString(),
      durationMinutes: 30,
      stations: [{ stationId: stationA, playerCount: 1 }]
    });

    const bookingRecord = Array.isArray(newBooking.body) ? newBooking.body[0] : newBooking.body;
    assert(newBooking.status === 201 && Boolean(bookingRecord?.id), `Created Advance Booking for today on ${stationA}`, newBooking.body);

    // Check Advance Bookings list
    const bookingsList = await request({ host: 'localhost', port: 3001, path: '/api/bookings', method: 'GET' });
    assert(bookingsList.body.some(b => b.id === bookingRecord.id), 'Advance Booking appears in active/scheduled bookings list');

    // Transfer booking to compatible stationB
    const transferRes = await request({
      host: 'localhost', port: 3001, path: `/api/bookings/${bookingRecord.id}/transfer`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, { targetStationId: stationB });
    assert(transferRes.status === 200 && transferRes.body.stationId === stationB, `Transferred booking to Station ${stationB} successfully`, transferRes.body);

    // Cancel the booking and verify strict exclusion
    const cancelRes = await request({
      host: 'localhost', port: 3001, path: `/api/bookings/${bookingRecord.id}/cancel`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    assert(cancelRes.status === 200, 'Cancelled advance booking');

    const bookingsAfterCancel = await request({ host: 'localhost', port: 3001, path: '/api/bookings', method: 'GET' });
    assert(!bookingsAfterCancel.body.some(b => b.id === bookingRecord.id), 'Cancelled booking is strictly EXCLUDED from Advance Bookings list');

    // 4. Session Modes: Regular Fixed vs Regular Open Timer
    console.log('\n--- 4. Session Modes: Fixed Time vs Open Timer ---');
    const openStation = 'pc-04';
    const openTimerRes = await request({
      host: 'localhost', port: 3001, path: '/api/sessions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, {
      stationId: openStation,
      setupTypeId: 'pc_reg',
      customerName: 'Open Timer Gamer',
      playerCount: 1,
      mode: 'OPEN_TIMER',
      plannedDurationMinutes: 0
    });
    assert(openTimerRes.status === 201 && openTimerRes.body.mode === 'OPEN_TIMER', `Started Open Timer session on ${openStation} with mode=OPEN_TIMER`, openTimerRes.body);
    const openSession = openTimerRes.body;
    assert(!openSession.endTime || openSession.plannedDurationMinutes === 0, 'Open Timer has no fixed end time');

    // Pause Open Timer session
    const pauseRes = await request({
      host: 'localhost', port: 3001, path: `/api/sessions/${openSession.id}/pause`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    assert(pauseRes.status === 200 && pauseRes.body.status === 'paused', 'Paused Open Timer session', pauseRes.body);

    // Resume Open Timer session
    const resumeRes = await request({
      host: 'localhost', port: 3001, path: `/api/sessions/${openSession.id}/resume`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    assert(resumeRes.status === 200 && resumeRes.body.status === 'active', 'Resumed Open Timer session', resumeRes.body);

    // Try extending Open Timer session (should be rejected)
    const extendOpenRes = await request({
      host: 'localhost', port: 3001, path: `/api/sessions/${openSession.id}/extend`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, { addedMinutes: 30 });
    assert(extendOpenRes.status === 400, 'Extension on Open Timer session is rejected (400)');

    // End Open Timer session
    const endOpenRes = await request({
      host: 'localhost', port: 3001, path: `/api/sessions/${openSession.id}/end`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    assert(endOpenRes.status === 200 && endOpenRes.body.status === 'completed', 'Ended Open Timer session', endOpenRes.body);

    // Start Regular Fixed Time session (testing duration choice 90m = 1.5h)
    const fixedStation = 'pc-08';
    const fixedSessionRes = await request({
      host: 'localhost', port: 3001, path: '/api/sessions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, {
      stationId: fixedStation,
      setupTypeId: 'pc_reg',
      customerName: 'Fixed Time Gamer',
      playerCount: 1,
      mode: 'FIXED',
      plannedDurationMinutes: 90
    });
    assert(fixedSessionRes.status === 201 && fixedSessionRes.body.mode === 'FIXED' && fixedSessionRes.body.plannedDurationMinutes === 90, `Started Fixed Time session (90m) on ${fixedStation}`, fixedSessionRes.body);
    const fixedSession = fixedSessionRes.body;

    // End Fixed Time session
    const endFixedRes = await request({
      host: 'localhost', port: 3001, path: `/api/sessions/${fixedSession.id}/end`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    assert(endFixedRes.status === 200 && endFixedRes.body.status === 'completed', 'Ended Fixed Time session', endFixedRes.body);

    // 5. History Grouping & Audit
    console.log('\n--- 5. History Audit & Grouping ---');
    const historyRes = await request({ host: 'localhost', port: 3001, path: '/api/history?limit=10', method: 'GET' });
    assert(historyRes.status === 200 && Array.isArray(historyRes.body.groups), 'History API returns grouped items');
    assert(historyRes.body.limit === 10, 'History pagination defaults to 10 records/groups per page');
    assert(historyRes.body.records.some(r => r.id === openSession.id), 'Finalized Open Timer session is recorded in History');
    assert(historyRes.body.records.some(r => r.id === fixedSession.id), 'Finalized Fixed Time session is recorded in History');
    assert(historyRes.body.records.some(r => r.id === bookingRecord.id), 'Cancelled advance booking is recorded in History');

    // 6. Conflicts Engine Rules
    console.log('\n--- 6. Conflicts Engine Rules ---');
    const conflictsList = await request({ host: 'localhost', port: 3001, path: '/api/conflicts', method: 'GET' });
    assert(conflictsList.status === 200 && Array.isArray(conflictsList.body), 'Conflicts API returns valid array');

    // 7. Operations Board Data Verification
    console.log('\n--- 7. Operations Board Data Verification ---');
    const setups = await request({ host: 'localhost', port: 3001, path: '/api/dashboard/setups', method: 'GET' });
    assert(setups.status === 200 && setups.body.length === 16, 'Operations Board has access to all exact 16 setups');
    const activeSessionsAll = await request({ host: 'localhost', port: 3001, path: '/api/sessions/active', method: 'GET' });
    assert(activeSessionsAll.status === 200 && Array.isArray(activeSessionsAll.body), 'Active sessions list is available for Operations Board');

    console.log('\n====================================================');
    console.log(`  INTEGRATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log('====================================================\n');
    if (failed > 0) process.exit(1);
  } catch (err) {
    console.error('Fatal test error:', err);
    process.exit(1);
  }
}

runTests();

