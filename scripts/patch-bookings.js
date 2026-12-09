const fs = require('fs');
let content = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', 'utf8');

// 1. Add DurationStepper import
if (!content.includes('DurationStepper')) {
  content = content.replace(
    "import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';",
    "import { LateStartConflictModal } from '../booking/LateStartConflictModal.tsx';\nimport { DurationStepper } from '../booking/DurationStepper.tsx';"
  );
}

// 2. Update Table Header to TIME | GROUP / CUSTOMER | SETUP(S) | PLAYERS | STATUS
content = content.replace(
  /gridTemplateColumns: '36px 2fr 1.4fr 80px 1.6fr 110px 40px'/g,
  "gridTemplateColumns: '150px 1.8fr 1.6fr 80px 110px 30px', gap: '0.65rem'"
);

// 3. Replace phone label with optional
content = content.replace(
  'PHONE NUMBER',
  'PHONE NUMBER (OPTIONAL)'
);

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/BookingsView.tsx', content, 'utf8');
console.log('Successfully updated BookingsView.tsx');
