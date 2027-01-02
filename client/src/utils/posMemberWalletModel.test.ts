import assert from 'node:assert/strict';
import test from 'node:test';
import type { WalletTransactionRecord } from '@rd-dashboard/shared';
import {
  computeProjectedWalletSummary,
  formatWalletTxTimestampIst,
  formatWalletTxTypeLabel,
  selectRecentMemberTransactions,
} from './posMemberWalletModel.ts';

function makeTx(
  overrides: Partial<WalletTransactionRecord> & Pick<WalletTransactionRecord, 'id' | 'memberId' | 'occurredAtIso'>,
): WalletTransactionRecord {
  return {
    memberName: 'Aarav',
    memberCode: 'RD-001',
    memberAvatarUrl: null,
    direction: 'CREDIT',
    txType: 'TOPUP_CASH',
    txLabel: 'Cash Top-Up',
    status: 'COMPLETED',
    amountInr: 200,
    balanceAfterInr: 500,
    referenceType: null,
    referenceId: null,
    referenceLabel: null,
    ...overrides,
  };
}

test('computeProjectedWalletSummary computes remaining and shortfall accurately', () => {
  assert.deepEqual(computeProjectedWalletSummary(1000, 350), {
    availableInr: 1000,
    appliedInr: 350,
    remainingInr: 650,
    shortfallInr: 0,
    isSufficient: true,
  });

  assert.deepEqual(computeProjectedWalletSummary(200, 450), {
    availableInr: 200,
    appliedInr: 450,
    remainingInr: 0,
    shortfallInr: 250,
    isSufficient: false,
  });

  assert.deepEqual(computeProjectedWalletSummary(-50, 0), {
    availableInr: 0,
    appliedInr: 0,
    remainingInr: 0,
    shortfallInr: 0,
    isSufficient: true,
  });
});

test('selectRecentMemberTransactions isolates selected member, sorts newest first, and limits count', () => {
  const input: WalletTransactionRecord[] = [
    makeTx({ id: 't1', memberId: 'm1', occurredAtIso: '2026-12-20T10:00:00.000Z' }),
    makeTx({ id: 'other', memberId: 'm2', occurredAtIso: '2026-12-24T12:00:00.000Z' }),
    makeTx({ id: 't2', memberId: 'm1', occurredAtIso: '2026-12-24T10:00:00.000Z' }),
    makeTx({ id: 't3', memberId: 'm1', occurredAtIso: '2026-12-23T10:00:00.000Z' }),
    makeTx({ id: 't4', memberId: 'm1', occurredAtIso: '2026-12-22T10:00:00.000Z' }),
    makeTx({ id: 't5', memberId: 'm1', occurredAtIso: '2026-12-21T10:00:00.000Z' }),
    makeTx({ id: 't6', memberId: 'm1', occurredAtIso: '2026-12-19T10:00:00.000Z' }),
  ];

  const recent = selectRecentMemberTransactions(input, 'm1', 5);
  assert.deepEqual(
    recent.map((tx) => tx.id),
    ['t2', 't3', 't4', 't5', 't1'],
  );
  assert.equal(recent.every((tx) => tx.memberId === 'm1'), true);
});

test('formatWalletTxTimestampIst and formatWalletTxTypeLabel handle valid and fallback values', () => {
  const formatted = formatWalletTxTimestampIst('2026-12-24T10:30:00.000Z');
  assert.match(formatted, /24/);
  assert.match(formatted, /Dec/i);
  assert.equal(formatWalletTxTimestampIst('invalid-date'), '—');

  assert.equal(
    formatWalletTxTypeLabel({ txType: 'POS_BILL_DEBIT', referenceType: null, txLabel: '' }),
    'POS Bill Payment',
  );
  assert.equal(
    formatWalletTxTypeLabel({ txType: 'TOPUP_UPI', referenceType: null, txLabel: 'Wallet Top-Up (UPI)' }),
    'Wallet Top-up',
  );
});
