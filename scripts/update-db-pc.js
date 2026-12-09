const Database = require('better-sqlite3');
const db = new Database('E:/RD DASHBOARD WEB APP/database/data/rd_dashboard.db');
db.exec("UPDATE stations SET name = 'PRO PC 01' WHERE id = 'pc-01';");
db.exec("UPDATE stations SET name = 'PRO PC 02' WHERE id = 'pc-02';");
const rows = db.prepare("SELECT id, name FROM stations WHERE id IN ('pc-01', 'pc-02', 'pc-03')").all();
console.log('Updated stations:', rows);
db.close();
