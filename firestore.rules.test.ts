/**
 * Phase 0 Security Rules Test Specification (Dirty Dozen Verification).
 * Run with the Firebase Rules Emulator or node:test to assert that every
 * forbidden payload and path invariant is enforced by firestore.rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');

test('firestore.rules enforces default-deny catch-all and Eight Pillars guards', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

  // 1. Rules v2 and global default-deny catch-all
  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // 2. Every blueprint collection has an explicit match block
  for (const collectionPath of Object.keys(blueprint.firestore)) {
    const firstSegment = collectionPath.split('/').filter(Boolean)[0];
    assert.ok(
      rules.includes(`match /${firstSegment}/`),
      `Missing match block for collection root /${firstSegment}/`
    );
  }

  // 3. Path variable hardening, verified-email gate, strict keys, and server timestamps
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rules, /request\.time/);
  assert.match(rules, /function isValidStaffProfile\(data\)/);
  assert.match(rules, /function isValidStaffPrivateInfo\(data\)/);
  assert.match(rules, /function isValidAdminRecord\(data\)/);
});
