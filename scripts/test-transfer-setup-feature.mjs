import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initDatabase,
  getDatabase,
  startSessionInDb,
  transferSessionInDb,
  getAllStationsFromDb,
} from '../database/dist/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const testDbPath = path.resolve(__dirname, '../database/data/test_transfer_setup.db');

if (fs.existsSync(testDbPath)) {
  fs.unlinkSync(testDbPath);
}

console.log('--- Starting Transfer Setup Feature Automated Tests ---');
const db = initDatabase({ dbPath: testDbPath });

try {
  // Clear any existing session/booking data for clean test
  db.prepare('DELETE FROM session_transfers').run();
  db.prepare('DELETE FROM session_pause_intervals').run();
  db.prepare('DELETE FROM session_extensions').run();
  db.prepare('DELETE FROM session_player_changes').run();
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM bookings').run();
  db.prepare("UPDATE stations SET status = 'available'").run();

  // 1. Create a 2-Player Fixed Time Session on 50 A PS5 (50-ps5-a)
  console.log('Test 1: Create 2-player fixed session on 50 A PS5');
  const session1 = startSessionInDb({
    stationId: '50-ps5-a',
    playerCount: 2,
    mode: 'FIXED',
    plannedDurationMinutes: 120,
    customerName: 'Aarav Patel',
  });
  assert.equal(session1.stationId, '50-ps5-a');
  assert.equal(session1.playerCount, 2);
  const initialEndTime = session1.currentEndTime;
  const initialStartTime = session1.actualStartTime;
  console.log('✓ Session 1 created successfully on 50-ps5-a');

  // 2. Reject transfer to same station
  console.log('Test 2: Reject transfer to same station');
  assert.throws(
    () => {
      transferSessionInDb(session1.id, '50-ps5-a', 'Same setup test');
    },
    /Target setup cannot be the same as current setup/
  );
  console.log('✓ Rejected transfer to same station');

  // 3. Reject transfer when player count exceeds capacity (2P to 32 A PS4 which is max 1P)
  console.log('Test 3: Reject transfer when player count exceeds target capacity');
  assert.throws(
    () => {
      transferSessionInDb(session1.id, '32-ps4-a', 'Capacity exceeded test');
    },
    /exceeds target setup capacity/
  );
  console.log('✓ Rejected capacity exceeded transfer (2P -> 32" PS4 1P)');

  // 4. Create another session on 65 A PS5 to test collision
  console.log('Test 4: Reject transfer to occupied station');
  const session2 = startSessionInDb({
    stationId: '65-ps5-a',
    playerCount: 1,
    mode: 'FIXED',
    plannedDurationMinutes: 120,
    customerName: 'Kavya Shah',
  });
  assert.throws(
    () => {
      transferSessionInDb(session1.id, '65-ps5-a', 'Collision test');
    },
    /is currently occupied/
  );
  console.log('✓ Rejected transfer to occupied station 65-ps5-a');

  // 5. Successful Transfer from 50-ps5-a to 65-ps5-b (65" PS5, Max 4P)
  console.log('Test 5: Perform valid transfer to 65 B PS5 (65-ps5-b) with hardware problem');
  const transferred = transferSessionInDb(
    session1.id,
    '65-ps5-b',
    'Hardware Problem - HDMI port glitch',
    true // markSourceOutOfService = true
  );

  assert.equal(transferred.stationId, '65-ps5-b');
  assert.equal(transferred.stationName, '65 B PS5');
  assert.equal(transferred.setupTitle, '65" TV • PS5');
  assert.equal(transferred.playerCount, 2);
  // Timer preservation check
  assert.equal(transferred.actualStartTime, initialStartTime, 'Start time must be preserved identically');
  assert.equal(transferred.currentEndTime, initialEndTime, 'End time must be preserved identically');
  assert.equal(transferred.durationMinutes, 120, 'Duration must remain 120 minutes');
  assert.equal(transferred.mode, 'FIXED', 'Mode must remain FIXED');

  // Audit record check
  assert.ok(transferred.transfers && transferred.transfers.length === 1, 'Transfers array must have 1 entry');
  const tRecord = transferred.transfers[0];
  assert.equal(tRecord.fromStationId, '50-ps5-a');
  assert.equal(tRecord.toStationId, '65-ps5-b');
  assert.equal(tRecord.reason, 'Hardware Problem - HDMI port glitch');
  assert.equal(tRecord.markSourceOutOfService, true);
  console.log('✓ Transfer executed and verified with timer and audit preservation');

  // 6. Verify source station was marked Out of Service (maintenance)
  console.log('Test 6: Verify source station status is now maintenance');
  const stations = getAllStationsFromDb();
  const sourceStation = stations.find((s) => s.id === '50-ps5-a');
  assert.equal(sourceStation?.status, 'maintenance', 'Source station must be set to maintenance');
  console.log('✓ Source station 50 A PS5 is in maintenance');

  // 7. Verify transfer to station in maintenance is rejected
  console.log('Test 7: Reject transfer to maintenance station');
  assert.throws(
    () => {
      transferSessionInDb(session2.id, '50-ps5-a', 'Transfer to broken setup');
    },
    /is currently out of service/
  );
  console.log('✓ Rejected transfer to maintenance station 50 A PS5');

  // 8. Open Timer transfer test
  console.log('Test 8: Open Timer transfer test');
  const openSession = startSessionInDb({
    stationId: 'pc-01',
    playerCount: 1,
    mode: 'OPEN_TIMER',
    customerName: 'Devang Joshi',
  });
  assert.equal(openSession.mode, 'OPEN_TIMER');
  const openStart = openSession.actualStartTime;

  const openTransferred = transferSessionInDb(
    openSession.id,
    'pc-02',
    'Customer Requested Change - preferred mechanical keyboard',
    false
  );
  assert.equal(openTransferred.stationId, 'pc-02');
  assert.equal(openTransferred.stationName, 'PRO PC 02');
  assert.equal(openTransferred.mode, 'OPEN_TIMER');
  assert.equal(openTransferred.actualStartTime, openStart);
  assert.ok(openTransferred.transfers && openTransferred.transfers.length === 1);
  console.log('✓ Open Timer transferred seamlessly preserving mode and start time');

  console.log('\n========================================');
  console.log('ALL TRANSFER SETUP FEATURE TESTS PASSED!');
  console.log('========================================');
} finally {
  db.close();
  if (fs.existsSync(testDbPath)) {
    fs.unlinkSync(testDbPath);
  }
}
