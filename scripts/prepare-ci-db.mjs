import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../database/dist/index.js';

const databasePath = process.env.DATABASE_PATH;
const expectedPath = path.join(os.tmpdir(), 'rd-dashboard-ci-test.db');

if (!databasePath || path.resolve(databasePath) !== expectedPath) {
  throw new Error('Refusing to initialise a CI database outside the dedicated temporary path.');
}

for (const suffix of ['', '-wal', '-shm']) {
  const file = databasePath + suffix;
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

const db = initDatabase({ dbPath: databasePath, seedIfEmpty: true });

try {
  const stationCount = db.prepare('SELECT COUNT(*) AS count FROM stations').get().count;
  const setupCount = db.prepare('SELECT COUNT(*) AS count FROM setup_types').get().count;
  const sessionCols = db.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);

  if (stationCount !== 16 || setupCount < 6) {
    throw new Error(`CI database seed incomplete: ${stationCount} stations, ${setupCount} setup types.`);
  }
  if (!sessionCols.includes('completed_at')) {
    throw new Error('CI database migration incomplete: sessions.completed_at column is missing.');
  }

  console.log(`Initialised isolated CI database with ${stationCount} stations and ${setupCount} setup types.`);
} finally {
  db.close();
}
