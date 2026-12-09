const fs = require('fs');
let code = fs.readFileSync('database/src/index.ts', 'utf8');

code = code.replace(
  "status: r.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',\n      completedAt:",
  "status: r.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',\n      startMethod: (r.start_method as any) || 'MANUAL',\n      scheduledStartTime: r.booking_id ? r.start_time : undefined,\n      completedAt:"
);

fs.writeFileSync('database/src/index.ts', code, 'utf8');
console.log('Added startMethod to session history mapping');
