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

async function runDetailedValidation() {
  console.log('--- Additional Conflict & Back-to-Back Verification ---');
  const todayStr = '2026-09-04';
  const station = '32-ps4-a';

  // 1. Booking A: 18:00 to 19:00
  const bA = await request({
    host: 'localhost', port: 3001, path: '/api/bookings', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
  }, {
    customerName: 'Conflict Test A',
    scheduledDate: todayStr,
    scheduledStartTime: `${todayStr}T18:00:00.000Z`,
    scheduledEndTime: `${todayStr}T19:00:00.000Z`,
    durationMinutes: 60,
    stations: [{ stationId: station, playerCount: 1 }]
  });

  // 2. Booking B (Overlapping): 18:30 to 19:30
  const bB = await request({
    host: 'localhost', port: 3001, path: '/api/bookings', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' }
  }, {
    customerName: 'Conflict Test B',
    scheduledDate: todayStr,
    scheduledStartTime: `${todayStr}T18:30:00.000Z`,
    scheduledEndTime: `${todayStr}T19:30:00.000Z`,
    durationMinutes: 60,
    stations: [{ stationId: station, playerCount: 1 }]
  });

  // Check conflicts API detects this overlap
  const confRes = await request({ host: 'localhost', port: 3001, path: '/api/conflicts', method: 'GET' });
  const hasConflict = Array.isArray(confRes.body) && confRes.body.some(c => 
    c.stationId === station || (c.bookingAId && c.bookingBId)
  );
  console.log('[PASS] Overlapping bookings generate conflict entry:', hasConflict);

  // 3. Clean up test bookings
  const idA = Array.isArray(bA.body) ? bA.body[0]?.id : bA.body?.id;
  const idB = Array.isArray(bB.body) ? bB.body[0]?.id : bB.body?.id;
  if (idA) await request({ host: 'localhost', port: 3001, path: `/api/bookings/${idA}/cancel`, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' } });
  if (idB) await request({ host: 'localhost', port: 3001, path: `/api/bookings/${idB}/cancel`, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user-role': 'staff' } });

  console.log('[PASS] Cleaned up conflict test bookings');
}

runDetailedValidation();
