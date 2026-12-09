const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.resolve(__dirname, '../database/data/rd_dashboard.db');
console.log('Connecting to SQLite at:', dbPath);

const db = new Database(dbPath);
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
console.log('Tables in SQLite:', tables);

const meta = db.prepare('SELECT * FROM system_metadata').all();
console.log('System Metadata Seed:', meta);

db.close();
console.log('Database verification passed successfully!');
