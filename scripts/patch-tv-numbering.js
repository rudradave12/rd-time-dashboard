const fs = require('fs');
let cd = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/display/CustomerDisplay.tsx', 'utf8');
cd = cd.replace(
  'const rowNum = pagedSessions.length + emptyIdx + 1;',
  'const rowNum = currentPage * SESSIONS_PER_PAGE + pagedSessions.length + emptyIdx + 1;'
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/display/CustomerDisplay.tsx', cd, 'utf8');
console.log('Patched CustomerDisplay.tsx empty row sequence numbering');
