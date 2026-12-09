import https from 'https';

const BASE_URL = 'https://rd-dashboard-web.pages.dev';

const routes = [
  '/login',
  '/dashboard',
  '/active-sessions',
  '/bookings',
  '/operations-board',
  '/live-availability',
  '/conflicts',
  '/history',
  '/tv-display',
  '/new-session',
  '/advanced-booking',
  '/display'
];

function fetchUrl(path) {
  return new Promise((resolve, reject) => {
    https.get(BASE_URL + path, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        resolve({
          path,
          statusCode: res.statusCode,
          headers: res.headers,
          body
        });
      });
    }).on('error', reject);
  });
}

async function run() {
  console.log('=== VERIFYING PRODUCTION DEPLOYMENT: ' + BASE_URL + ' ===\n');

  console.log('1. Verifying SPA routes and index.html delivery:');
  let allRoutesPass = true;
  for (const route of routes) {
    try {
      const res = await fetchUrl(route);
      const isHtml = res.body.includes('<!DOCTYPE html>') || res.body.includes('<div id="root">');
      const hasTitle = res.body.includes('<title>');
      const statusOk = res.statusCode === 200;
      if (statusOk && isHtml) {
        console.log(`  ✓ ${route.padEnd(22)} -> HTTP ${res.statusCode} | SPA Fallback OK`);
      } else {
        console.error(`  ✗ ${route.padEnd(22)} -> HTTP ${res.statusCode} | FAILED`);
        allRoutesPass = false;
      }
    } catch (err) {
      console.error(`  ✗ ${route.padEnd(22)} -> ERROR: ${err.message}`);
      allRoutesPass = false;
    }
  }

  console.log('\n2. Verifying Security and Cache Headers:');
  const rootRes = await fetchUrl('/');
  console.log('  Content-Type:', rootRes.headers['content-type']);
  console.log('  Content-Security-Policy:', rootRes.headers['content-security-policy'] ? 'Present' : 'Not set');
  console.log('  X-Frame-Options:', rootRes.headers['x-frame-options']);
  console.log('  X-Content-Type-Options:', rootRes.headers['x-content-type-options']);

  console.log('\n3. Verifying Assets and Favicon:');
  const iconRes = await fetchUrl('/icon.svg');
  console.log('  /icon.svg:', iconRes.statusCode === 200 ? '✓ 200 OK (' + iconRes.body.length + ' bytes)' : '✗ FAILED');

  const manifestRes = await fetchUrl('/manifest.webmanifest');
  console.log('  /manifest.webmanifest:', manifestRes.statusCode === 200 ? '✓ 200 OK' : '✗ FAILED');

  console.log('\n=========================================');
  if (allRoutesPass && iconRes.statusCode === 200) {
    console.log('SPA ROUTING & ASSET VERIFICATION PASSED');
  } else {
    console.log('SPA ROUTING VERIFICATION FAILED');
    process.exit(1);
  }
}

run();
