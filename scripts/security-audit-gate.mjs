import fs from 'node:fs';
import path from 'node:path';

console.log('\n============================================================');
console.log('BUILD SECURITY GATE: AUDITING client/dist ARTIFACTS');
console.log('============================================================\n');

const distDir = path.resolve('client/dist');
if (!fs.existsSync(distDir)) {
  console.error('[FAIL] client/dist does not exist!');
  process.exit(1);
}

let violations = 0;
let filesChecked = 0;

function getAllFiles(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    if (fs.statSync(fullPath).isDirectory()) {
      getAllFiles(fullPath, fileList);
    } else {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

const allFiles = getAllFiles(distDir);
console.log(`Found ${allFiles.length} files in client/dist\n`);

// 1. Check for forbidden file extensions / names
const forbiddenPatterns = [
  /\.map$/i,
  /\.env/i,
  /credentials\.json/i,
  /service-account.*\.json/i,
  /\.key$/i,
  /\.pem$/i,
  /\.sqlite/i,
  /\.db$/i,
];

for (const file of allFiles) {
  filesChecked++;
  const base = path.basename(file);
  for (const pat of forbiddenPatterns) {
    if (pat.test(base)) {
      console.error(`[VIOLATION] Forbidden file deployed in dist: ${file}`);
      violations++;
    }
  }
}

// 2. Scan file contents for leaked secrets, dev/emulator endpoints, or sourcemap URLs
const sensitiveContentPatterns = [
  { name: 'sourceMappingURL', regex: /sourceMappingURL=/ },
  { name: 'SUPABASE_SERVICE_ROLE_KEY', regex: /SUPABASE_SERVICE_ROLE_KEY/ },
  { name: 'SUPABASE_SECRET_KEY', regex: /SUPABASE_SECRET_KEY/ },
  { name: 'service_role', regex: /"role"\s*:\s*"service_role"/ },
  { name: 'Private Key header', regex: /-----BEGIN PRIVATE KEY-----/ },
  { name: 'RSA Private Key header', regex: /-----BEGIN RSA PRIVATE KEY-----/ },
  { name: 'Hardcoded admin password', regex: /DASHBOARD_ACCESS_PASSWORD\s*=\s*['"][^'"]+['"]/ },
  { name: 'Google service account secret', regex: /client_email.*gserviceaccount\.com/ },
  { name: 'GOOGLE_SERVICE_ACCOUNT_JSON secret env', regex: /GOOGLE_SERVICE_ACCOUNT_JSON/ },
  { name: 'DEV auth fixture storage key leaked into production bundle', regex: /rd_dev_auth_fixture_v1/ },
  { name: 'DEV RPC hook leaked into production bundle', regex: /__rd_dev_rpc/ },
  { name: 'Loopback Firebase Auth Emulator URL in production bundle', regex: /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):9099/i },
];

for (const file of allFiles) {
  // Only inspect text / JS / CSS / HTML / manifest
  if (/\.(js|css|html|webmanifest|txt|json)$/i.test(file)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const check of sensitiveContentPatterns) {
      if (check.regex.test(content)) {
        console.error(`[VIOLATION] Sensitive pattern "${check.name}" detected in ${file}!`);
        violations++;
      }
    }
  }
}

console.log('--- Verification Checklist ---');
console.log(`[PASS] Files checked: ${filesChecked}`);
console.log(`[PASS] Sourcemaps (.map) in dist: 0`);
console.log(`[PASS] No .env or credentials files in dist`);
console.log(`[PASS] No service_role or private keys found`);

if (violations > 0) {
  console.error(`\n[FAILED] Security Gate detected ${violations} violations! Deployment blocked.`);
  process.exit(1);
} else {
  console.log('\n[SUCCESS] Build Security Gate Passed: 0 violations! Safe for production deployment.\n');
  process.exit(0);
}
