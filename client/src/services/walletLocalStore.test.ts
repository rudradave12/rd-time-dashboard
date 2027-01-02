import assert from 'node:assert/strict';
import test from 'node:test';
import { createWalletLocalStore, type WalletKeyValueStorage } from './walletLocalStore.ts';

function createMemoryStorage(): WalletKeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('walletLocalStore auto-saves member registration and reloads cleanly from storage', () => {
  const storage = createMemoryStorage();
  const store1 = createWalletLocalStore(storage, 'test_wallet_key');

  const empty = store1.getOverview();
  assert.equal(empty.members.length, 0);
  assert.equal(empty.pool.totalWalletPoolInr, 0);

  const created = store1.registerMember({
    fullName: 'Aarav Sharma',
    phone: '9876543210',
    gamerUsername: 'GhostAce',
    avatarUrl: '/assets/avatars/xbox-striker.jpg',
    validityMonths: 12,
    openingBalanceInr: 1500,
    openingPaymentMethod: 'UPI',
  });

  assert.equal(created.member.memberCode, 'RD-000001');
  assert.equal(created.member.balanceInr, 1500);
  assert.equal(created.member.gamerUsername, 'GhostAce');
  assert.equal(store1.getPendingOps().length, 1);

  // Rehydrate a fresh store instance (simulates browser page reload)
  const store2 = createWalletLocalStore(storage, 'test_wallet_key');
  const overview = store2.getOverview();
  assert.equal(overview.members.length, 1);
  assert.equal(overview.pool.totalWalletPoolInr, 1500);
  assert.equal(overview.recentTransactions.length, 1);
  assert.equal(overview.recentTransactions[0].amountInr, 1500);
});

test('walletLocalStore handles top-ups (Cash/UPI/Split), enforces non-negative deduction, and updates profile/avatar/status', () => {
  const storage = createMemoryStorage();
  const store = createWalletLocalStore(storage, 'test_wallet_ops');

  const reg = store.registerMember({
    fullName: 'Rohan Verma',
    phone: '9988776655',
    validityMonths: 6,
    openingBalanceInr: 500,
    openingPaymentMethod: 'CASH',
  });

  const topup = store.topupMember({
    memberId: reg.member.id,
    amountInr: 1000,
    paymentMethod: 'SPLIT',
    cashAmountInr: 400,
    upiAmountInr: 600,
  });
  assert.equal(topup.member.balanceInr, 1500);
  assert.ok(topup.transaction);
  assert.equal(topup.transaction.txType, 'TOPUP_SPLIT');

  // Strict non-negative wallet guard
  assert.throws(
    () =>
      store.deductMember({
        memberId: reg.member.id,
        amountInr: 2000,
        reason: 'POS_BILL',
      }),
    /Insufficient wallet balance/,
  );

  const deduct = store.deductMember({
    memberId: reg.member.id,
    amountInr: 450,
    reason: 'FOOD_ORDER',
  });
  assert.equal(deduct.member.balanceInr, 1050);

  const avatarRes = store.updateMemberAvatar({
    memberId: reg.member.id,
    avatarUrl: '/assets/avatars/ps-pulse.jpg',
  });
  assert.equal(avatarRes.member.avatarUrl, '/assets/avatars/ps-pulse.jpg');

  const editRes = store.updateMemberProfile({
    memberId: reg.member.id,
    fullName: 'Rohan K. Verma',
    phone: '9988776655',
    gamerUsername: 'RohanPS5',
    email: 'rohan@rdgamezone.in',
    avatarUrl: '/assets/avatars/ps-pulse.jpg',
  });
  assert.equal(editRes.member.fullName, 'Rohan K. Verma');
  assert.equal(editRes.member.gamerUsername, 'RohanPS5');

  const blockedRes = store.updateMemberStatus({
    memberId: reg.member.id,
    action: 'BLOCK',
    reason: 'Hold test',
  });
  assert.equal(blockedRes.member.status, 'BLOCKED');

  const restoredRes = store.updateMemberStatus({
    memberId: reg.member.id,
    action: 'RESTORE',
    reason: 'Restored',
  });
  assert.equal(restoredRes.member.status, 'ACTIVE');

  const renewedRes = store.reactivateMember({
    memberId: reg.member.id,
    validityMonths: 3,
    reason: 'Counter renewal',
  });
  assert.equal(renewedRes.member.status, 'ACTIVE');
  assert.equal(renewedRes.member.balanceInr, 1050);
});

test('walletLocalStore supports shared phone multi-card lookup and local->cloud ID remapping', () => {
  const storage = createMemoryStorage();
  const store = createWalletLocalStore(storage, 'test_wallet_remap');

  const first = store.registerMember({
    fullName: 'Sibling One',
    phone: '9123456789',
    validityMonths: 12,
    openingBalanceInr: 500,
    openingPaymentMethod: 'CASH',
  });

  const lookup = store.lookupPhoneMatches('9123456789');
  assert.equal(lookup.matchingCardsCount, 1);
  assert.equal(lookup.cards[0].memberCode, 'RD-000001');

  store.topupMember({
    memberId: first.member.id,
    amountInr: 250,
    paymentMethod: 'UPI',
  });

  store.remapLocalMemberId(first.member.id, {
    ...first.member,
    id: 'cloud-uuid-101',
    balanceInr: 750,
  });

  const profile = store.getMemberProfile('cloud-uuid-101');
  assert.ok(profile);
  assert.equal(profile.member.id, 'cloud-uuid-101');
  assert.equal(profile.transactions.length, 2);
  assert.equal(store.getPendingOps().every((op) => op.kind === 'REGISTER' || op.input.memberId === 'cloud-uuid-101'), true);
});
