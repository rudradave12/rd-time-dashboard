import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { seedPricingAndStations } from '../database/dist/index.js';

const databasePath = process.env.DATABASE_PATH;
const expectedPath = path.join(os.tmpdir(), 'rd-dashboard-ci-test.db');

if (!databasePath || path.resolve(databasePath) !== expectedPath) {
  throw new Error('Refusing to initialise a CI database outside the dedicated temporary path.');
}

for (const suffix of ['', '-wal', '-shm']) {
  const file = databasePath + suffix;
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.join(scriptDirectory, '..', 'database', 'schema.sql');
const schema = fs.readFileSync(schemaPath, 'utf8');
const db = new Database(databasePath);

try {
  db.pragma('journal_mode = WAL');
  db.exec(schema);
  seedPricingAndStations(db);

  const stationCount = db.prepare('SELECT COUNT(*) AS count FROM stations').get().count;
  const setupCount = db.prepare('SELECT COUNT(*) AS count FROM setup_types').get().count;

  if (stationCount !== 16 || setupCount < 6) {
    throw new Error(`CI database seed incomplete: ${stationCount} stations, ${setupCount} setup types.`);
  }

  console.log(`Initialised isolated CI database with ${stationCount} stations and ${setupCount} setup types.`);
} finally {
  db.close();
}
