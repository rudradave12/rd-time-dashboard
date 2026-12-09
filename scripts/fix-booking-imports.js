const fs = require('fs');

// 1. Fix BookingModal.tsx
let bm = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/booking/BookingModal.tsx', 'utf8');
bm = bm.replace("import { PhysicalStationInfo, DURATION_OPTIONS } from '@rd-dashboard/shared';", "import { PhysicalStationInfo } from '@rd-dashboard/shared';");
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/booking/BookingModal.tsx', bm, 'utf8');
console.log('Fixed BookingModal.tsx');

// 2. Fix BookingsView.tsx
let bv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');
if (!bv.includes('import { DurationStepper }')) {
  bv = bv.replace("import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';", "import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';\nimport { DurationStepper } from '../booking/DurationStepper.tsx';");
}
bv = bv.replace("  Clock, \n", "");
bv = bv.replace("  Clock,\n", "");
bv = bv.replace(/const DURATION_OPTIONS = \[[\s\S]*?\];\n/, "");
fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', bv, 'utf8');
console.log('Fixed BookingsView.tsx');
