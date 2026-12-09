import fs from 'fs';
import path from 'path';

const css = fs.readFileSync('client/src/index.css', 'utf8');
const tvCss = fs.readFileSync('client/src/styles/tv-display.css', 'utf8');
const allCss = css + '\n' + tvCss;

const viewsDir = 'client/src/components/views';
const files = fs.readdirSync(viewsDir).filter(f => f.endsWith('.tsx'));

for (const f of files) {
  const file = path.join(viewsDir, f);
  const content = fs.readFileSync(file, 'utf8');
  const re = /className=(?:["']([^"']+)["']|{`([^`]+)`})/g;
  let m;
  const missing = new Set();
  const present = new Set();
  while ((m = re.exec(content)) !== null) {
    const raw = m[1] || m[2] || '';
    const parts = raw.split(/\s+/);
    for (let p of parts) {
      if (!p || p.startsWith('$') || p.includes('?') || p.includes(':') || p.includes('>') || p.includes('=')) continue;
      p = p.trim().replace(/['"`,]/g, '');
      if (!p) continue;
      if (allCss.includes('.' + p)) {
        present.add(p);
      } else {
        missing.add(p);
      }
    }
  }
  if (missing.size > 0) {
    console.log(`=== ${f} === Present: ${present.size}, Missing: ${missing.size}`);
    console.log('  ' + Array.from(missing).sort().join(', '));
  } else {
    console.log(`=== ${f} === OK (${present.size} classes)`);
  }
}
