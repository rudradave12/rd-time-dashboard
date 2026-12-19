import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(rootDir, 'client', 'src');

function collectTestFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

const files = collectTestFiles(srcDir).sort();
if (files.length === 0) {
  console.error('No TypeScript unit test files (*.test.ts) found under client/src.');
  process.exit(1);
}

console.log(`Running ${files.length} TypeScript unit test files via tsx --test...`);
const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const result = fs.existsSync(tsxCli)
  ? spawnSync(process.execPath, [tsxCli, '--test', ...files], {
      cwd: rootDir,
      stdio: 'inherit',
    })
  : spawnSync('npx', ['--no-install', 'tsx', '--test', ...files], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

process.exit(result.status ?? 1);
