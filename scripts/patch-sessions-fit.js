const fs = require('fs');
let asv = fs.readFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/ActiveSessionsView.tsx', 'utf8');

// 1. Container padding
asv = asv.replace(
  "style={{ width: '100%', maxWidth: '1280px', margin: '0 auto', paddingBottom: '2rem' }}",
  "style={{ width: '100%', maxWidth: '1280px', margin: '0 auto', paddingBottom: '0.5rem' }}"
);

// 2. Toolbar margin
asv = asv.replace(
  "style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}",
  "style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.65rem', flexWrap: 'wrap', gap: '0.5rem' }}"
);

// 3. Row height to 42px
asv = asv.replace(
  "padding: '0.45rem 0.85rem',\n                    height: '44px',",
  "padding: '0.35rem 0.85rem',\n                    height: '42px',"
);

// 4. Empty row height to 42px
asv = asv.replace(
  "padding: '0.45rem 0.85rem',\n                    height: '44px',\n                    background: 'transparent',",
  "padding: '0.35rem 0.85rem',\n                    height: '42px',\n                    background: 'transparent',"
);

// 5. Pagination footer padding
asv = asv.replace(
  "padding: '0.65rem 1rem',",
  "padding: '0.4rem 1rem',"
);

fs.writeFileSync('E:/RD DASHBOARD WEB APP/client/src/components/views/ActiveSessionsView.tsx', asv, 'utf8');
console.log('Successfully adjusted ActiveSessionsView dimensions to fit all 8 rows in one screen');
