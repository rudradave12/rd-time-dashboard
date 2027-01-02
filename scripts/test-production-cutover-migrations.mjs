#!/usr/bin/env node
/**
 * Focused regression suite for deterministic canonical LF migration hashing
 * and strict cutover manifest enforcement in scripts/production-cutover-migrations.mjs.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  APPROVED_CUTOVER_MIGRATIONS,
  SUPERSEDED_DRAFT_MIGRATIONS,
  normalizeSqlLineEndingsToLf,
  sha256CanonicalSql,
  verifyCutoverArtifacts,
  verifyMigrationSet,
} from './production-cutover-migrations.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const REPO_MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

let passed = 0;

function runCase(name, fn) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function buildIsolatedMigrationSandbox(mode = 'lf') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-cutover-hash-test-'));
  for (const draft of SUPERSEDED_DRAFT_MIGRATIONS) {
    fs.writeFileSync(path.join(tmpDir, draft), `-- superseded marker: ${draft}\n`, 'utf8');
  }
  for (const spec of APPROVED_CUTOVER_MIGRATIONS) {
    const raw = fs.readFileSync(path.join(REPO_MIGRATIONS_DIR, spec.file));
    const lfText = normalizeSqlLineEndingsToLf(raw).toString('utf8');
    const outText = mode === 'crlf' ? lfText.replace(/\n/g, '\r\n') : lfText;
    fs.writeFileSync(path.join(tmpDir, spec.file), Buffer.from(outText, 'utf8'));
  }
  return tmpDir;
}

console.log('====================================================');
console.log('  PRODUCTION CUTOVER MIGRATION VERIFIER REGRESSIONS ');
console.log('====================================================');

const sandboxDirs = [];
try {
  // A. LF input: PASS
  runCase('A. LF canonical SQL inputs pass SHA-256 and strict manifest verification', () => {
    const dir = buildIsolatedMigrationSandbox('lf');
    sandboxDirs.push(dir);
    const verified = verifyMigrationSet({ migrationsDir: dir });
    assert.equal(verified.length, 6);
    for (let i = 0; i < APPROVED_CUTOVER_MIGRATIONS.length; i += 1) {
      assert.equal(verified[i].canonicalSha256, APPROVED_CUTOVER_MIGRATIONS[i].sha256);
    }
    const sampleLf = Buffer.from('SELECT 1;\nSELECT 2;\n', 'utf8');
    assert.equal(sha256CanonicalSql(sampleLf), crypto.createHash('sha256').update(sampleLf).digest('hex'));
  });

  // B. CRLF input containing the same SQL: PASS
  runCase('B. CRLF equivalent SQL inputs produce identical canonical SHA-256 and PASS', () => {
    const dir = buildIsolatedMigrationSandbox('crlf');
    sandboxDirs.push(dir);
    for (const spec of APPROVED_CUTOVER_MIGRATIONS) {
      const diskBytes = fs.readFileSync(path.join(dir, spec.file));
      assert.ok(diskBytes.includes(Buffer.from('\r\n')), `${spec.file} sandbox must contain CRLF bytes`);
      assert.equal(sha256CanonicalSql(diskBytes), spec.sha256);
    }
    const verified = verifyMigrationSet({ migrationsDir: dir });
    assert.equal(verified.length, 6);
  });

  // C. Deliberately modified SQL content: FAIL (both LF and CRLF)
  runCase('C. Deliberately modified SQL content fails hash verification (LF and CRLF)', () => {
    for (const mode of ['lf', 'crlf']) {
      const dir = buildIsolatedMigrationSandbox(mode);
      sandboxDirs.push(dir);
      const target = path.join(dir, APPROVED_CUTOVER_MIGRATIONS[2].file);
      const original = fs.readFileSync(target, 'utf8');
      const nl = mode === 'crlf' ? '\r\n' : '\n';
      fs.writeFileSync(target, `${original}${nl}-- tampered statement${nl}`, 'utf8');
      assert.throws(() => verifyMigrationSet({ migrationsDir: dir }), /SHA-256 mismatch/);
    }
  });

  // D. Missing approved migration: FAIL
  runCase('D. Missing approved migration fails verification', () => {
    const dir = buildIsolatedMigrationSandbox('lf');
    sandboxDirs.push(dir);
    fs.unlinkSync(path.join(dir, APPROVED_CUTOVER_MIGRATIONS[4].file));
    assert.throws(() => verifyMigrationSet({ migrationsDir: dir }), /Missing migration file/);
  });

  // E. Superseded draft included in approved stack or tail: FAIL
  runCase('E. Superseded draft included in approved stack fails verification', () => {
    const dir = buildIsolatedMigrationSandbox('lf');
    sandboxDirs.push(dir);
    const badStack = [
      ...APPROVED_CUTOVER_MIGRATIONS.slice(0, 5),
      {
        order: 6,
        file: SUPERSEDED_DRAFT_MIGRATIONS[0],
        sha256: sha256CanonicalSql(`-- superseded marker: ${SUPERSEDED_DRAFT_MIGRATIONS[0]}\n`),
      },
    ];
    assert.throws(
      () => verifyMigrationSet({ migrationsDir: dir, approvedMigrations: badStack }),
      /Superseded draft/,
    );

    // Also verify an unapproved extra migration after 20261226172557 on disk fails
    fs.writeFileSync(path.join(dir, '20270101999999_unexpected_draft.sql'), 'SELECT 1;\n', 'utf8');
    assert.throws(
      () => verifyMigrationSet({ migrationsDir: dir }),
      /exact 6 validated cutover files/,
    );
  });

  // F. Exact six-migration ordering: PASS & out-of-order FAIL
  runCase('F. Exact six-migration ordering is enforced (ordered PASS, reordered FAIL)', () => {
    const dir = buildIsolatedMigrationSandbox('crlf');
    sandboxDirs.push(dir);
    const reordered = [
      { ...APPROVED_CUTOVER_MIGRATIONS[0], order: 1 },
      { ...APPROVED_CUTOVER_MIGRATIONS[2], order: 2 },
      { ...APPROVED_CUTOVER_MIGRATIONS[1], order: 3 },
      { ...APPROVED_CUTOVER_MIGRATIONS[3], order: 4 },
      { ...APPROVED_CUTOVER_MIGRATIONS[4], order: 5 },
      { ...APPROVED_CUTOVER_MIGRATIONS[5], order: 6 },
    ];
    assert.throws(
      () => verifyMigrationSet({ migrationsDir: dir, approvedMigrations: reordered }),
      /exact 6 validated cutover files/,
    );

    const badOrderNum = APPROVED_CUTOVER_MIGRATIONS.map((m, idx) => ({
      ...m,
      order: idx === 0 ? 2 : idx + 1,
    }));
    assert.throws(
      () => verifyMigrationSet({ migrationsDir: dir, approvedMigrations: badOrderNum }),
      /Migration order mismatch/,
    );

    const repoVerified = verifyCutoverArtifacts();
    assert.equal(repoVerified.status, 'PASS');
    assert.deepEqual(
      repoVerified.approvedCutoverMigrations.map((m) => `${m.order}:${m.file}`),
      [
        '1:20261227120000_rd_device_session_postgrest_enforcement.sql',
        '2:20261227150000_rd_member_activity_ledger_and_void_integrity.sql',
        '3:20270101120000_rd_security_gate_hardening.sql',
        '4:20270101140000_rd_production_security_remediation.sql',
        '5:20270101160000_rd_rbac_display_and_role_enforcement.sql',
        '6:20270101180000_rd_conflict_override_and_storage_rbac.sql',
      ],
    );
  });
} finally {
  for (const dir of sandboxDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

console.log(`\nSUMMARY: ${passed}/6 passed, 0 failed`);
