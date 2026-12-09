const fs = require('fs');

// 1. server/src/routes/history.ts
let srv = fs.readFileSync('E:/RD DASHBOARD WEB APP/server/src/routes/history.ts', 'utf8');
srv = srv.replace(
  'limit: req.query.limit ? Number(req.query.limit) : 25,',
  'limit: req.query.limit ? Number(req.query.limit) : 10,'
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/server/src/routes/history.ts', srv, 'utf8');
console.log('Updated server history route limit default to 10');

// 2. client/src/hooks/useHistory.ts
let hook = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/hooks/useHistory.ts', 'utf8');
hook = hook.replace('limit: 25,', 'limit: 10,');
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/hooks/useHistory.ts', hook, 'utf8');
console.log('Updated client useHistory hook limit default to 10');
