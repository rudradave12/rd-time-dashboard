const fs = require('fs');
const dest = process.argv[2];
const b64 = process.argv[3];
fs.writeFileSync(dest, Buffer.from(b64, 'base64').toString('utf8'), 'utf8');
console.log('Wrote ' + dest);