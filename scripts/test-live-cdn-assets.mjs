import https from 'node:https';

async function testAssets() {
  const res = await fetch('https://rd-dashboard-web.pages.dev/');
  const html = await res.text();
  console.log('HTML length:', html.length);
  
  // Extract all asset references
  const matches = [...html.matchAll(/(src|href)="([^"]+)"/g)];
  for (const m of matches) {
    const path = m[2];
    if (path.startsWith('/assets/') || path.endsWith('.svg') || path.endsWith('.webmanifest')) {
      const assetUrl = 'https://rd-dashboard-web.pages.dev' + path;
      const aRes = await fetch(assetUrl);
      const buf = await aRes.arrayBuffer();
      console.log(`Asset ${path} -> HTTP ${aRes.status} | Content-Type: ${aRes.headers.get('content-type')} | Bytes: ${buf.byteLength}`);
      if (aRes.status !== 200) {
        throw new Error(`Failed to load asset: ${path} (status ${aRes.status})`);
      }
    }
  }
  console.log('ALL LIVE ASSETS VERIFIED SUCCESSFULLY (200 OK)');
}

testAssets().catch(err => {
  console.error(err);
  process.exit(1);
});
