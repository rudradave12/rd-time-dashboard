const fs = require('fs');
let bv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');
bv = bv.replace(
  "import { RescheduleModal } from '../booking/RescheduleModal';",
  "import { RescheduleModal } from '../booking/RescheduleModal';\nimport { DurationStepper } from '../booking/DurationStepper';"
);
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', bv, 'utf8');
console.log('Added DurationStepper import cleanly');
