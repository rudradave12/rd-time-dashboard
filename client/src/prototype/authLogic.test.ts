import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOGIN_HELP_TOPICS,
  LOGIN_TROUBLESHOOTING_STEPS,
  WELCOME_SLIDES,
  isValidEmailFormat,
  stepSlideIndex,
  validateLoginCredentials,
} from './authLogic.ts';

/**
 * Isolated test-only mock fixtures & Firebase claim check harness.
 * Never imported into client application bundles or production screens.
 */
interface TestMockStaffRecord {
  readonly email: string;
  readonly password: string;
  readonly displayName: string;
  readonly claims: Record<string, unknown>;
}

const TEST_ONLY_STAFF_FIXTURES: readonly TestMockStaffRecord[] = [
  {
    email: 'lead@rd-test.local',
    password: 'test-only-password-01',
    displayName: 'Shift Lead Fixture',
    claims: { role: 'authenticated' },
  },
  {
    email: 'unclaimed@rd-test.local',
    password: 'test-only-password-02',
    displayName: 'Missing Claim Fixture',
    claims: {},
  },
];

function evaluateTestStaffSignIn(
  email: string,
  password: string
): { ok: boolean; displayName?: string; error?: string } {
  const validation = validateLoginCredentials(email, password);
  if (!validation.valid) {
    return {
      ok: false,
      error: validation.emailError ?? validation.passwordError ?? 'Invalid input.',
    };
  }

  const normalized = email.trim().toLowerCase();
  const record = TEST_ONLY_STAFF_FIXTURES.find(
    (entry) => entry.email.toLowerCase() === normalized
  );
  if (!record || record.password !== password) {
    return { ok: false, error: 'Email or password is incorrect.' };
  }

  if (record.claims.role !== 'authenticated') {
    return {
      ok: false,
      error:
        'This Firebase account is missing the required Supabase authenticated token claim for RD Game Zone Dashboard.',
    };
  }

  return { ok: true, displayName: record.displayName };
}

test('WELCOME_SLIDES contains all 3 onboarding highlights and wraps cleanly', () => {
  assert.equal(WELCOME_SLIDES.length, 3);
  assert.equal(WELCOME_SLIDES[0].title, 'Welcome to RD Time Dashboard');
  assert.equal(stepSlideIndex(0, 1), 1);
  assert.equal(stepSlideIndex(2, 1), 0);
  assert.equal(stepSlideIndex(0, -1), 2);
  assert.equal(stepSlideIndex(0, 1, 0), 0);
});

test('validateLoginCredentials rejects empty or malformed credentials without silent fallbacks', () => {
  const empty = validateLoginCredentials('', '');
  assert.equal(empty.valid, false);
  assert.ok(empty.emailError);
  assert.ok(empty.passwordError);

  const badEmail = validateLoginCredentials('not-an-email', 'valid-pass-123');
  assert.equal(badEmail.valid, false);
  assert.ok(badEmail.emailError);
  assert.equal(badEmail.passwordError, null);

  const shortPwd = validateLoginCredentials('staff@rdgamezone.com', '123');
  assert.equal(shortPwd.valid, false);
  assert.equal(shortPwd.emailError, null);
  assert.ok(shortPwd.passwordError);

  const valid = validateLoginCredentials('staff@rdgamezone.com', 'valid-pass-123');
  assert.equal(valid.valid, true);
  assert.equal(valid.emailError, null);
  assert.equal(valid.passwordError, null);

  assert.equal(isValidEmailFormat('staff@rdgamezone.com'), true);
  assert.equal(isValidEmailFormat('staff@'), false);
});

test('isolated test harness enforces credentials and Supabase authenticated token claim', () => {
  const success = evaluateTestStaffSignIn(
    'lead@rd-test.local',
    'test-only-password-01'
  );
  assert.equal(success.ok, true);
  assert.equal(success.displayName, 'Shift Lead Fixture');

  const wrongPassword = evaluateTestStaffSignIn(
    'lead@rd-test.local',
    'wrong-password'
  );
  assert.equal(wrongPassword.ok, false);
  assert.match(wrongPassword.error ?? '', /incorrect/i);

  const missingClaim = evaluateTestStaffSignIn(
    'unclaimed@rd-test.local',
    'test-only-password-02'
  );
  assert.equal(missingClaim.ok, false);
  assert.match(missingClaim.error ?? '', /token claim/i);
});

test('login help content documents production auth rules without embedding demo credentials', () => {
  assert.equal(LOGIN_HELP_TOPICS.length, 3);
  assert.ok(LOGIN_TROUBLESHOOTING_STEPS.length >= 3);

  const combinedCopy = [
    ...LOGIN_HELP_TOPICS.map((topic) => `${topic.title} ${topic.summary}`),
    ...LOGIN_TROUBLESHOOTING_STEPS,
  ].join(' ');

  assert.doesNotMatch(combinedCopy, /RDshift|RDadmin|RDguest|2486|1904|mia@rdlounge/i);
  assert.match(combinedCopy, /\/display/i);
  assert.match(combinedCopy, /claim/i);
});
