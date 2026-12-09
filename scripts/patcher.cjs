const fs = require('fs');
const [, , action, target, b64] = process.argv;
if (action === 'write') {
  fs.writeFileSync(target, Buffer.from(b64, 'base64').toString('utf8'), 'utf8');
  console.log('WROTE: ' + target);
} else if (action === 'readinspect') {
  console.log(fs.readFileSync(target, 'utf8'));
}