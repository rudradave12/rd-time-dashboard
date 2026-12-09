const fs = require('fs');
const Database = require('better-sqlite3');

// 1. Update shared/src/types/pricing.ts
let pricingTs = fs.readFileSync('E:/RD DASHBOARD WEB APP/shared/src/types/pricing.ts', 'utf8');
pricingTs = pricingTs.replace("'pc-01': 'PC 01',", "'pc-01': 'PRO PC 01',");
pricingTs = pricingTs.replace("'pc-02': 'PC 02',", "'pc-02': 'PRO PC 02',");
fs.writeFileSync('E:/RD DASHBOARD WEB APP/shared/src/types/pricing.ts', pricingTs, 'utf8');
console.log('Updated shared/src/types/pricing.ts');

// 2. Update database/src/index.ts
let dbTs = fs.readFileSync('E:/RD DASHBOARD WEB APP/database/src/index.ts', 'utf8');
dbTs = dbTs.replace("name: 'PC 01'", "name: 'PRO PC 01'");
dbTs = dbTs.replace("name: 'PC 02'", "name: 'PRO PC 02'");
dbTs = dbTs.replace("'pc-01': 'PC 01'", "'pc-01': 'PRO PC 01'");
dbTs = dbTs.replace("'pc-02': 'PC 02'", "'pc-02': 'PRO PC 02'");
fs.writeFileSync('E:/RD DASHBOARD WEB APP/database/src/index.ts', dbTs, 'utf8');
console.log('Updated database/src/index.ts');

// 3. Update SQLite database data
try {
  const db = new Database('E:/RD DASHBOARD WEB APP/database/data/rd_dashboard.db');
  db.exec("UPDATE stations SET name = 'PRO PC 01' WHERE id = 'pc-01';");
  db.exec("UPDATE stations SET name = 'PRO PC 02' WHERE id = 'pc-02';");
  db.exec("UPDATE bookings SET station_name = 'PRO PC 01' WHERE station_id = 'pc-01';");
  db.exec("UPDATE bookings SET station_name = 'PRO PC 02' WHERE station_id = 'pc-02';");
  db.exec("UPDATE sessions SET station_name = 'PRO PC 01' WHERE station_id = 'pc-01';");
  db.exec("UPDATE sessions SET station_name = 'PRO PC 02' WHERE station_id = 'pc-02';");
  db.exec("UPDATE history_records SET station_name = 'PRO PC 01' WHERE station_id = 'pc-01';");
  db.exec("UPDATE history_records SET station_name = 'PRO PC 02' WHERE station_id = 'pc-02';");
  db.close();
  console.log('Updated SQLite database tables for PRO PC 01 and PRO PC 02');
} catch (e) {
  console.error('Error updating SQLite:', e.message);
}
