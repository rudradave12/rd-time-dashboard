const fs = require('fs');
let bv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');
bv = bv.replace('groupedBookings.map((g, idx) => {', 'groupedBookings.map((g) => {');
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', bv, 'utf8');
console.log('Removed unused idx from BookingsView.tsx');
