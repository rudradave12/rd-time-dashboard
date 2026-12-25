import assert from 'node:assert/strict';
import test from 'node:test';
import type { WalletTransactionRecord } from '@rd-dashboard/shared';
import {
  computeDeductSettlementPreview,
  computeIstGraceEndsAtIso,
  computeMemberTransactionBreakdown,
  computeTwoCalendarMonthGraceMeta,
  createInitialRegistrationDraft,
  deriveEffectiveMemberStatus,
  getDigitalWalletTabTitle,
  validateWalletDeductDraft,
  validateWalletMemberEditDraft,
  validateWalletTopupDraft,
} from './digitalWalletModel.ts';

test('computeIstGraceEndsAtIso & 2-calendar-month expiry -> ARCHIVED boundary', () => {
  // Expired on 2026-01-31T12:00:00+05:30 -> 2 calendar months in IST clamps to 2026-03-31
  const expiresAtIso = '2026-01-31T06:30:00.000Z';
  const graceEndsIso = computeIstGraceEndsAtIso(expiresAtIso);
  assert.ok(graceEndsIso, 'expected valid ISO grace end timestamp');

  const duringGraceMs = new Date('2026-03-15T12:00:00.000Z').getTime();
  const inGrace = computeTwoCalendarMonthGraceMeta(expiresAtIso, 'EXPIRED', duringGraceMs);
  assert.equal(inGrace.isExpired, true);
  assert.equal(inGrace.inGracePeriod, true);
  assert.equal(inGrace.isArchived, false);
  assert.equal(deriveEffectiveMemberStatus('EXPIRED', expiresAtIso, 7, duringGraceMs), 'EXPIRED');

  const afterGraceMs = new Date('2026-04-02T12:00:00.000Z').getTime();
  const pastGrace = computeTwoCalendarMonthGraceMeta(expiresAtIso, 'EXPIRED', afterGraceMs);
  assert.equal(pastGrace.isArchived, true);
  assert.equal(pastGrace.inGracePeriod, false);
  assert.equal(deriveEffectiveMemberStatus('ACTIVE', expiresAtIso, 7, afterGraceMs), 'ARCHIVED');
});

test('validateWalletTopupDraft validates CASH, UPI, and SPLIT Cash+UPI sums strictly', () => {
  const cashOk = validateWalletTopupDraft({
    memberId: 'mem-1',
    amountInr: 1000,
    paymentMethod: 'CASH',
  });
  assert.equal(cashOk.valid, true);
  assert.equal(cashOk.sanitized.cashAmountInr, 1000);
  assert.equal(cashOk.sanitized.upiAmountInr, 0);

  const splitOk = validateWalletTopupDraft({
    memberId: 'mem-1',
    amountInr: 1500,
    paymentMethod: 'SPLIT',
    cashAmountInr: 600,
    upiAmountInr: 900,
  });
  assert.equal(splitOk.valid, true);
  assert.equal(splitOk.sanitized.paymentMethod, 'SPLIT');

  const splitMismatch = validateWalletTopupDraft({
    memberId: 'mem-1',
    amountInr: 1500,
    paymentMethod: 'SPLIT',
    cashAmountInr: 600,
    upiAmountInr: 800,
  });
  assert.equal(splitMismatch.valid, false);

  const splitZeroPortion = validateWalletTopupDraft({
    memberId: 'mem-1',
    amountInr: 1500,
    paymentMethod: 'SPLIT',
    cashAmountInr: 0,
    upiAmountInr: 1500,
  });
  assert.equal(splitZeroPortion.valid, false);
});

test('computeDeductSettlementPreview & validateWalletDeductDraft strictly prevent negative balance', () => {
  const sufficient = computeDeductSettlementPreview(1200, 450);
  assert.equal(sufficient.sufficientBalance, true);
  assert.equal(sufficient.walletDeductInr, 450);
  assert.equal(sufficient.splitCashUpiDueInr, 0);
  assert.equal(sufficient.balanceAfterInr, 750);

  const insufficient = computeDeductSettlementPreview(300, 750);
  assert.equal(insufficient.sufficientBalance, false);
  assert.equal(insufficient.walletDeductInr, 300);
  assert.equal(insufficient.splitCashUpiDueInr, 450);
  assert.equal(insufficient.balanceAfterInr, 0);

  const rejectedOverdraft = validateWalletDeductDraft({
    memberId: 'mem-1',
    amountInr: 750,
    reason: 'POS_BILL',
    currentBalanceInr: 300,
  });
  assert.equal(rejectedOverdraft.valid, false);

  const acceptedExact = validateWalletDeductDraft({
    memberId: 'mem-1',
    amountInr: 300,
    reason: 'FOOD_ORDER',
    currentBalanceInr: 300,
  });
  assert.equal(acceptedExact.valid, true);
  assert.equal(acceptedExact.sanitized.reason, 'FOOD_ORDER');
});

test('validateWalletMemberEditDraft sanitizes name, 10-digit phone, gamer tag, and avatar ref', () => {
  const valid = validateWalletMemberEditDraft({
    memberId: 'mem-2',
    fullName: '  Rohan   Verma ',
    phone: '+91 98765-43210',
    gamerUsername: 'RohanPS5',
    email: 'rohan@example.com',
    avatarUrl: '/assets/avatars/xbox_hero.png',
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.sanitized.fullName, 'Rohan Verma');
  assert.equal(valid.sanitized.phone, '919876543210');

  const badPhone = validateWalletMemberEditDraft({
    memberId: 'mem-2',
    fullName: 'Rohan Verma',
    phone: '12345',
  });
  assert.equal(badPhone.valid, false);
});

test('RegistrationDraftState, sub-screen titles, and computeMemberTransactionBreakdown', () => {
  const draft = createInitialRegistrationDraft('/assets/avatars/meta_1.png');
  assert.equal(draft.openingBalanceInr, 0);
  assert.equal(draft.openingPaymentMethod, 'CASH');
  assert.equal(draft.validityMonths, 12);

  assert.equal(getDigitalWalletTabTitle('home', 'add_amount_numpad'), 'Add money');
  assert.equal(getDigitalWalletTabTitle('home', 'deduct_amount_numpad'), 'Deduct money');
  assert.equal(getDigitalWalletTabTitle('registration', 'reg_initial_numpad'), 'Initial Wallet Amount');
  assert.equal(getDigitalWalletTabTitle('members', 'member_bills'), 'Bill history');
  assert.equal(getDigitalWalletTabTitle('members', 'member_transactions'), 'Transactions');

  const sampleTx: readonly WalletTransactionRecord[] = [
    {
      id: 't1',
      memberId: 'm1',
      memberName: 'Test',
      memberCode: 'RD-000001',
      memberAvatarUrl: null,
      direction: 'CREDIT',
      txType: 'TOPUP_CASH',
      txLabel: 'Cash Top-Up',
      status: 'COMPLETED',
      amountInr: 1000,
      balanceAfterInr: 1000,
      referenceType: null,
      referenceId: null,
      referenceLabel: null,
      occurredAtIso: '2026-12-20T10:00:00.000Z',
    },
    {
      id: 't2',
      memberId: 'm1',
      memberName: 'Test',
      memberCode: 'RD-000001',
      memberAvatarUrl: null,
      direction: 'DEBIT',
      txType: 'SESSION_FIXED_DEBIT',
      txLabel: 'PS5 Session',
      status: 'COMPLETED',
      amountInr: 250,
      balanceAfterInr: 750,
      referenceType: 'SESSION',
      referenceId: 's1',
      referenceLabel: null,
      occurredAtIso: '2026-12-20T11:00:00.000Z',
    },
    {
      id: 't3',
      memberId: 'm1',
      memberName: 'Test',
      memberCode: 'RD-000001',
      memberAvatarUrl: null,
      direction: 'DEBIT',
      txType: 'POS_BILL_DEBIT',
      txLabel: 'Cafe Snack',
      status: 'COMPLETED',
      amountInr: 150,
      balanceAfterInr: 600,
      referenceType: 'FOOD_ORDER',
      referenceId: 'f1',
      referenceLabel: null,
      occurredAtIso: '2026-12-20T12:00:00.000Z',
    },
  ];
  const breakdown = computeMemberTransactionBreakdown(sampleTx);
  assert.equal(breakdown.creditsInr, 1000);
  assert.equal(breakdown.debitsInr, 400);
  assert.equal(breakdown.netFlowInr, 600);
  assert.equal(breakdown.categories.length, 5);
  assert.equal(breakdown.categories[0].amountInr, 1000);
  assert.equal(breakdown.categories[3].amountInr, 250);
  assert.equal(breakdown.categories[4].amountInr, 150);
});
