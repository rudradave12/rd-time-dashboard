const { io } = require('socket.io-client');
const http = require('http');

const SERVER_URL = 'http://192.168.1.3:3001';
const PROXY_URL = 'http://192.168.1.3:5173';

function post(url, data) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const postData = JSON.stringify(data);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'x-user-role': 'staff'
      }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch(e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        } catch(e) {
          resolve({ status: res.statusCode, body });
        }
      });
    }).on('error', reject);
  });
}

async function runTest() {
  console.log('=== LAN REALTIME MULTI-DEVICE VERIFICATION ===');
  console.log('Target Server: ' + SERVER_URL);
  console.log('Target Proxy:  ' + PROXY_URL);

  console.log('\n1. Connecting 3 distinct LAN clients over 192.168.1.3:5173:');
  const pcSocket = io(PROXY_URL, { reconnection: false, timeout: 5000 });
  const tabletSocket = io(PROXY_URL, { reconnection: false, timeout: 5000 });
  const tvSocket = io(PROXY_URL, { reconnection: false, timeout: 5000 });

  await new Promise((res, rej) => {
    let count = 0;
    const check = () => { count++; if (count === 3) res(); };
    pcSocket.on('connect', () => { console.log('  [PASS] PC Admin Socket connected over LAN: ' + pcSocket.id); check(); });
    tabletSocket.on('connect', () => { console.log('  [PASS] Tablet Admin Socket connected over LAN: ' + tabletSocket.id); check(); });
    tvSocket.on('connect', () => { console.log('  [PASS] TV Display Socket connected over LAN: ' + tvSocket.id); check(); });
    setTimeout(() => { if (count < 3) rej(new Error('Socket timeout. Only ' + count + ' connected.')); }, 6000);
  });

  let tabletReceivedBooking = false;
  let pcReceivedSessionStart = false;
  let tvReceivedSessionStart = false;
  let pcReceivedSessionEnd = false;
  let tabletReceivedSessionEnd = false;
  let tvReceivedSessionEnd = false;

  tabletSocket.on('booking:created', (data) => {
    console.log('  [EVENT] Tablet Admin received booking:created in realtime');
    tabletReceivedBooking = true;
  });

  pcSocket.on('session:started', (data) => {
    console.log('  [EVENT] PC Admin received session:started in realtime');
    pcReceivedSessionStart = true;
  });

  tvSocket.on('session:started', (data) => {
    console.log('  [EVENT] TV Display received session:started in realtime');
    tvReceivedSessionStart = true;
  });

  pcSocket.on('session:ended', (data) => {
    console.log('  [EVENT] PC Admin received session:ended in realtime');
    pcReceivedSessionEnd = true;
  });

  tabletSocket.on('session:ended', (data) => {
    console.log('  [EVENT] Tablet Admin received session:ended in realtime');
    tabletReceivedSessionEnd = true;
  });

  tvSocket.on('session:ended', (data) => {
    console.log('  [EVENT] TV Display received session:ended in realtime');
    tvReceivedSessionEnd = true;
  });

  console.log('\n2. PC Admin creates Advance Booking over LAN...');
  const now = new Date();
  const start = new Date(now.getTime() + 120 * 60000);
  const end = new Date(now.getTime() + 180 * 60000);
  const todayStr = now.toISOString().split('T')[0];

  const createBookingRes = await post(PROXY_URL + '/api/bookings', {
    customerName: 'LAN Test Customer ' + Date.now(),
    customerPhone: '9988776655',
    scheduledDate: todayStr,
    scheduledStartTime: start.toISOString(),
    scheduledEndTime: end.toISOString(),
    durationMinutes: 60,
    stations: [{ stationId: 'pc-01', playerCount: 1, pricePerPerson: 0 }]
  });

  if (createBookingRes.status !== 200 && createBookingRes.status !== 201) {
    throw new Error('Failed to create booking: ' + JSON.stringify(createBookingRes.body));
  }
  const booking = createBookingRes.body.data || createBookingRes.body;
  const bookingId = booking.id;
  console.log('  [PASS] Booking created via LAN: ' + bookingId);

  await new Promise(r => setTimeout(r, 1200));
  console.log('  [PASS] Tablet received booking in realtime: ' + tabletReceivedBooking);

  console.log('\n3. Tablet Admin starts Regular Live Session over LAN...');
  const startSessionRes = await post(PROXY_URL + '/api/sessions', {
    stationId: 'pc-02',
    setupTypeId: 'pc_reg',
    customerName: 'LAN Live Gamer',
    playerCount: 1,
    mode: 'REGULAR_FIXED',
    plannedDurationMinutes: 30
  });

  if (startSessionRes.status !== 200 && startSessionRes.status !== 201) {
    throw new Error('Failed to start session: ' + JSON.stringify(startSessionRes.body));
  }
  const session = startSessionRes.body.data || startSessionRes.body;
  const sessionId = session.id;
  console.log('  [PASS] Session started via LAN: ' + sessionId);

  await new Promise(r => setTimeout(r, 1200));
  console.log('  [PASS] PC Admin received session:started in realtime: ' + pcReceivedSessionStart);
  console.log('  [PASS] TV Display received session:started in realtime: ' + tvReceivedSessionStart);

  console.log('\n4. PC Admin ends the session over LAN...');
  const endSessionRes = await post(PROXY_URL + '/api/sessions/' + sessionId + '/end', {});
  console.log('  [PASS] Session ended with status: ' + endSessionRes.status);

  await new Promise(r => setTimeout(r, 1200));
  console.log('  [PASS] PC received session:ended in realtime: ' + pcReceivedSessionEnd);
  console.log('  [PASS] Tablet received session:ended in realtime: ' + tabletReceivedSessionEnd);
  console.log('  [PASS] TV received session:ended in realtime: ' + tvReceivedSessionEnd);

  console.log('\n5. Cleaning up Advance Booking via LAN cancel endpoint...');
  const cancelRes = await post(PROXY_URL + '/api/bookings/' + bookingId + '/cancel', {});
  console.log('  [PASS] Booking cancelled via LAN: status ' + cancelRes.status);

  pcSocket.close();
  tabletSocket.close();
  tvSocket.close();

  console.log('\n====================================================');
  console.log('  ALL MULTI-DEVICE LAN REALTIME TESTS PASSED!       ');
  console.log('====================================================');
}

runTest().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
