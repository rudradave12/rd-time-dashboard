const http = require('http');

function request(options, data) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null, headers: res.headers });
        } catch {
          resolve({ status: res.statusCode, body, headers: res.headers });
        }
      });
    });
    req.on('error', reject);
    if (data) req.write(JSON.stringify(data));
    req.end();
  });
}

function assert(condition, message, extra) {
  if (!condition) {
    console.error(`[FAIL] ${message}`, extra ? extra : '');
    process.exit(1);
  }
  console.log(`[PASS] ${message}`);
}

async function run() {
  const shared = await import('file:///E:/RD DASHBOARD WEB APP/shared/dist/index.js');
  const { 
    formatDurationHuman, 
    formatDurationCompact, 
    formatClockTime12, 
    STANDARD_BOOKING_SLOTS, 
    SHOP_OPERATING_HOURS, 
    getOperatingDayLimits, 
    validateBookingOperatingHours 
  } = shared;

  console.log('====================================================');
  console.log('  TESTING HUMAN DURATION FORMATTERS');
  console.log('====================================================');

  assert(formatDurationHuman(30) === '30 MIN', '30m -> 30 MIN');
  assert(formatDurationHuman(60) === '1 HOUR', '60m -> 1 HOUR');
  assert(formatDurationHuman(90) === '1 HOUR 30 MIN', '90m -> 1 HOUR 30 MIN');
  assert(formatDurationHuman(99) === '1 HOUR 39 MIN', '99m -> 1 HOUR 39 MIN');
  assert(formatDurationHuman(100) === '1 HOUR 40 MIN', '100m -> 1 HOUR 40 MIN');
  assert(formatDurationHuman(120) === '2 HOURS', '120m -> 2 HOURS');
  assert(formatDurationHuman(150) === '2 HOURS 30 MIN', '150m -> 2 HOURS 30 MIN');
  assert(formatDurationHuman(180) === '3 HOURS', '180m -> 3 HOURS');
  assert(formatDurationHuman(210) === '3 HOURS 30 MIN', '210m -> 3 HOURS 30 MIN');
  assert(formatDurationHuman(240) === '4 HOURS', '240m -> 4 HOURS');
  assert(formatDurationHuman(270) === '4 HOURS 30 MIN', '270m -> 4 HOURS 30 MIN');
  assert(formatDurationHuman(300) === '5 HOURS', '300m -> 5 HOURS');
  assert(formatDurationHuman(600) === '10 HOURS', '600m -> 10 HOURS');

  console.log('\n--- Compact Duration Formatter ---');
  assert(formatDurationCompact(30) === '30 MIN', '30m compact -> 30 MIN');
  assert(formatDurationCompact(60) === '1 H', '60m compact -> 1 H');
  assert(formatDurationCompact(90) === '1 H 30 MIN', '90m compact -> 1 H 30 MIN');
  assert(formatDurationCompact(99) === '1 H 39 MIN', '99m compact -> 1 H 39 MIN');
  assert(formatDurationCompact(100) === '1 H 40 MIN', '100m compact -> 1 H 40 MIN');
  assert(formatDurationCompact(120) === '2 H', '120m compact -> 2 H');
  assert(formatDurationCompact(150) === '2 H 30 MIN', '150m compact -> 2 H 30 MIN');
  assert(formatDurationCompact(180) === '3 H', '180m compact -> 3 H');
  assert(formatDurationCompact(210) === '3 H 30 MIN', '210m compact -> 3 H 30 MIN');
  assert(formatDurationCompact(240) === '4 H', '240m compact -> 4 H');

  console.log('\n====================================================');
  console.log('  TESTING 30-MINUTE STANDARD SLOTS (10:00 AM - 11:30 PM)');
  console.log('====================================================');
  assert(STANDARD_BOOKING_SLOTS.length === 28, 'Exactly 28 30-minute booking slots defined');
  assert(STANDARD_BOOKING_SLOTS[0].label === '10:00 AM', 'First slot is 10:00 AM');
  assert(STANDARD_BOOKING_SLOTS[STANDARD_BOOKING_SLOTS.length - 1].label === '11:30 PM', 'Last slot is 11:30 PM');
  assert(!STANDARD_BOOKING_SLOTS.some(s => s.label.includes('12:00 AM') || s.label.includes('12:30 AM') || s.label.includes('01:00 AM')), 'No post-midnight or closing boundary slots as start options');

  console.log('\n====================================================');
  console.log('  TESTING OPERATING HOURS & MIDNIGHT LIMIT LOGIC');
  console.log('====================================================');
  const d = new Date(2026, 8, 10);
  const y = d.getFullYear();
  const m = d.getMonth();
  const dt = d.getDate();

  // TEST 1: 06:00 PM + 2 HOURS -> 08:00 PM (VALID)
  const t1Start = new Date(y, m, dt, 18, 0, 0, 0);
  const t1Res = validateBookingOperatingHours(t1Start, 120);
  assert(t1Res.valid === true, 'TEST 1: 06:00 PM + 2 HOURS (120 MIN) -> VALID');

  // TEST 3: 10:00 PM + 2 HOURS -> 12:00 AM (VALID, exact midnight allowed)
  const t3Start = new Date(y, m, dt, 22, 0, 0, 0);
  const t3Res = validateBookingOperatingHours(t3Start, 120);
  assert(t3Res.valid === true, 'TEST 3: 10:00 PM + 2 HOURS -> 12:00 AM (VALID)');

  // TEST 4: 10:00 PM + 2 HOURS 30 MIN -> 12:30 AM (INVALID, block cross midnight)
  const t4Res = validateBookingOperatingHours(t3Start, 150);
  assert(t4Res.valid === false, 'TEST 4: 10:00 PM + 2 HOURS 30 MIN -> 12:30 AM (INVALID, BLOCKED)');

  // TEST 5: 11:30 PM + 30 MIN -> 12:00 AM (VALID, exact midnight allowed)
  const t5Start = new Date(y, m, dt, 23, 30, 0, 0);
  const t5Res = validateBookingOperatingHours(t5Start, 30);
  assert(t5Res.valid === true, 'TEST 5: 11:30 PM + 30 MIN -> 12:00 AM (VALID)');

  // TEST 6: 11:30 PM + 1 HOUR -> 12:30 AM (INVALID, block cross midnight)
  const t6Res = validateBookingOperatingHours(t5Start, 60);
  assert(t6Res.valid === false, 'TEST 6: 11:30 PM + 1 HOUR -> 12:30 AM (INVALID, BLOCKED)');

  // TEST 7: 09:00 PM + 3 HOURS -> 12:00 AM (VALID, exact midnight allowed)
  const t7Start = new Date(y, m, dt, 21, 0, 0, 0);
  const t7Res = validateBookingOperatingHours(t7Start, 180);
  assert(t7Res.valid === true, 'TEST 7: 09:00 PM + 3 HOURS -> 12:00 AM (VALID)');

  // TEST 8: 09:00 PM + 3 HOURS 30 MIN -> 12:30 AM (INVALID, block cross midnight)
  const t8Res = validateBookingOperatingHours(t7Start, 210);
  assert(t8Res.valid === false, 'TEST 8: 09:00 PM + 3 HOURS 30 MIN -> 12:30 AM (INVALID, BLOCKED)');

  // Early start before 10:00 AM
  const tEarly = new Date(y, m, dt, 9, 30, 0, 0);
  const tEarlyRes = validateBookingOperatingHours(tEarly, 30);
  assert(tEarlyRes.valid === false, 'Start before 10:00 AM (09:30 AM) -> INVALID');

  // Start after midnight
  const tLate = new Date(y, m, dt + 1, 0, 30, 0, 0);
  const tLateRes = validateBookingOperatingHours(tLate, 30);
  assert(tLateRes.valid === false, 'Start after 12:00 AM Midnight (12:30 AM) -> INVALID');

  // Dynamic maxAllowedMinutes checks
  const t8pm = new Date(y, m, dt, 20, 0, 0, 0);
  const t8pmRes = validateBookingOperatingHours(t8pm, 30);
  assert(t8pmRes.maxAllowedMinutes === 240, '08:00 PM has exactly 4 HOURS (240 MIN) remaining until midnight');

  const t9pm = new Date(y, m, dt, 21, 0, 0, 0);
  const t9pmRes = validateBookingOperatingHours(t9pm, 30);
  assert(t9pmRes.maxAllowedMinutes === 180, '09:00 PM has exactly 3 HOURS (180 MIN) remaining until midnight');

  const t1130pm = new Date(y, m, dt, 23, 30, 0, 0);
  const t1130pmRes = validateBookingOperatingHours(t1130pm, 30);
  assert(t1130pmRes.maxAllowedMinutes === 30, '11:30 PM has exactly 30 MIN remaining until midnight');

  console.log('\n====================================================');
  console.log('  TESTING BACKEND API ENFORCEMENT OF MIDNIGHT LIMIT');
  console.log('====================================================');

  const now = new Date();
  const futureDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  const futY = futureDay.getFullYear();
  const futM = futureDay.getMonth();
  const futD = futureDay.getDate();
  const futStr = `${futY}-${String(futM + 1).padStart(2, '0')}-${String(futD).padStart(2, '0')}`;

  // 1. Try to create Advance Booking for 11:30 PM for 1 HOUR (Cross midnight -> Should fail 400)
  const invalidStart = new Date(futY, futM, futD, 23, 30, 0, 0);
  const invalidEnd = new Date(futY, futM, futD + 1, 0, 30, 0, 0);
  const invalidBookingRes = await request({
    host: 'localhost', port: 3001, path: '/api/bookings', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
  }, {
    customerName: 'Midnight Test User',
    customerPhone: '9876543210',
    scheduledDate: futStr,
    scheduledStartTime: invalidStart.toISOString(),
    scheduledEndTime: invalidEnd.toISOString(),
    durationMinutes: 60,
    stations: [{ stationId: 'pc-05', playerCount: 1 }]
  });
  assert(invalidBookingRes.status === 400, 'Backend rejects 11:30 PM + 1 HOUR booking with 400', invalidBookingRes.body);

  // 2. Try to create Advance Booking for 11:30 PM for 30 MIN (Exact midnight -> Should succeed 201)
  const validStart = new Date(futY, futM, futD, 23, 30, 0, 0);
  const validEnd = new Date(futY, futM, futD + 1, 0, 0, 0, 0);
  const validBookingRes = await request({
    host: 'localhost', port: 3001, path: '/api/bookings', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
  }, {
    customerName: 'Midnight Valid User',
    customerPhone: '9876543210',
    scheduledDate: futStr,
    scheduledStartTime: validStart.toISOString(),
    scheduledEndTime: validEnd.toISOString(),
    durationMinutes: 30,
    stations: [{ stationId: 'pc-05', playerCount: 1 }]
  });
  assert(validBookingRes.status === 201, 'Backend allows 11:30 PM + 30 MIN booking ending exactly at 12:00 AM Midnight', validBookingRes.body);

  const createdBooking = Array.isArray(validBookingRes.body) ? validBookingRes.body[0] : validBookingRes.body;
  if (createdBooking && createdBooking.id) {
    // 3. Try to reschedule this booking to 11:00 PM for 2 HOURS (11:00 PM + 2h = 01:00 AM -> Should fail)
    const badRescheduleStart = new Date(futY, futM, futD, 23, 0, 0, 0);
    const badRescheduleRes = await request({
      host: 'localhost', port: 3001, path: `/api/bookings/${createdBooking.id}/reschedule`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    }, {
      newStartTime: badRescheduleStart.toISOString(),
      durationMinutes: 120
    });
    assert(badRescheduleRes.status === 400, 'Backend rejects rescheduling beyond 12:00 AM Midnight', badRescheduleRes.body);

    // Clean up test booking
    await request({
      host: 'localhost', port: 3001, path: `/api/bookings/${createdBooking.id}/cancel`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
    });
    console.log('[PASS] Cleaned up valid midnight test booking');
  }

  console.log('\n====================================================');
  console.log('  ALL FINAL CORRECTION TESTS PASSED SUCCESSFULLY!  ');
  console.log('====================================================');
}

run().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
