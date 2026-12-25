import assert from 'node:assert/strict';
import test from 'node:test';
import type { WalletMemberPass } from '@rd-dashboard/shared';
import {
  filterAndRankWalletMembers,
  formatWalletGamerTagDisplay,
  matchesWalletMemberSearch,
  normalizeWalletGamerTag,
  normalizeWalletPhoneDigits,
} from './walletSearchModel.ts';

function makeMember(
  overrides: Partial<WalletMemberPass> & Pick<WalletMemberPass, 'id' | 'memberCode' | 'fullName'>,
): WalletMemberPass {
  return {
    cardLast4: '0001',
    phone: '9876543210',
    email: null,
    gamerUsername: null,
    avatarUrl: null,
    cardTheme: 'lavender',
    status: 'ACTIVE',
    balanceInr: 500,
    expiresAtIso: '2027-12-31T00:00:00.000Z',
    isActiveWallet: true,
    updatedAtIso: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

test('case-insensitive name, gamer tag, Member ID, and formatted phone matching', () => {
  const rudra = makeMember({
    id: 'uuid-rudra',
    memberCode: 'RD-001025',
    fullName: 'RUDRA DAVE',
    gamerUsername: '@RudraPlays',
    phone: '+91 98765-43210',
  });

  // Name casing variations
  assert.equal(matchesWalletMemberSearch(rudra, 'Rudra dave'), true);
  assert.equal(matchesWalletMemberSearch(rudra, '  RUDRA  '), true);
  assert.equal(matchesWalletMemberSearch(rudra, 'dave'), true);

  // Gamer tag with & without @, uppercase & lowercase, partial
  assert.equal(matchesWalletMemberSearch(rudra, '@rudraplays'), true);
  assert.equal(matchesWalletMemberSearch(rudra, 'rudraplays'), true);
  assert.equal(matchesWalletMemberSearch(rudra, 'RUDRAPLAY'), true);
  assert.equal(matchesWalletMemberSearch(rudra, 'plays'), true);

  // Member ID lowercase / uppercase / prefix
  assert.equal(matchesWalletMemberSearch(rudra, 'rd-001025'), true);
  assert.equal(matchesWalletMemberSearch(rudra, 'RD-001'), true);

  // Phone formatting variations
  assert.equal(matchesWalletMemberSearch(rudra, '9876543210'), true);
  assert.equal(matchesWalletMemberSearch(rudra, '+91 98765 43210'), true);
  assert.equal(matchesWalletMemberSearch(rudra, '98765-43210'), true);

  // Wildcard / special chars do not match unrelated names
  assert.equal(matchesWalletMemberSearch(rudra, '%'), false);
  assert.equal(matchesWalletMemberSearch(rudra, 'nonexistent_gamer'), false);
});

test('multiple cards sharing one phone number are returned individually', () => {
  const card1 = makeMember({
    id: 'uuid-card-1',
    memberCode: 'RD-000101',
    fullName: 'Aarav Patel',
    gamerUsername: 'AaravGG',
    phone: '9999988888',
    sharedPhoneCardCount: 2,
    balanceInr: 1200,
  });
  const card2 = makeMember({
    id: 'uuid-card-2',
    memberCode: 'RD-000102',
    fullName: 'Diya Patel',
    gamerUsername: 'DiyaFPS',
    phone: '+91 99999-88888',
    sharedPhoneCardCount: 2,
    balanceInr: 400,
  });

  const matched = filterAndRankWalletMembers([card1, card2], '9999988888');
  assert.equal(matched.length, 2);
  assert.deepEqual(
    matched.map((m) => m.id),
    ['uuid-card-1', 'uuid-card-2'],
  );

  // Gamer tag search isolates the specific card only (does not match by name)
  const byTag = filterAndRankWalletMembers([card1, card2], '@diyafps');
  assert.deepEqual(
    byTag.map((m) => m.id),
    ['uuid-card-2'],
  );
});

test('normalization helpers strip formatting and @ prefixes cleanly', () => {
  assert.equal(normalizeWalletPhoneDigits('+91 98765-43210'), '9876543210');
  assert.equal(normalizeWalletPhoneDigits('98765 43210'), '9876543210');
  assert.equal(normalizeWalletGamerTag('  @@RudraPlays '), 'rudraplays');
  assert.equal(formatWalletGamerTagDisplay('RudraPlays'), '@RudraPlays');
  assert.equal(formatWalletGamerTagDisplay('@@RudraPlays'), '@RudraPlays');
  assert.equal(formatWalletGamerTagDisplay('   '), null);
});
