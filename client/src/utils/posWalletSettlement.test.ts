import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLedgerState,
  executeAtomicBillSettlement,
  resolveOutstandingBillDue,
  summarizeReconciliation,
} from './posWalletSettlementModel.ts';

test('1. full wallet settlement deducts balance cleanly and marks bill PAID', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 1000 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-full-wallet-001',
    totalAmountInr: 450,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 450,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.bill.paymentStatus, 'PAID');
  assert.equal(res.bill.amountDueInr, 0);
  assert.equal(res.walletBalanceAfterInr, 550);
  assert.equal(state.walletTxs.length, 1);
});

test('2. wallet + cash split settles atomically and preserves separate tender totals', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 300 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-wallet-cash-002',
    totalAmountInr: 500,
    cashAmountInr: 200,
    upiAmountInr: 0,
    walletAmountInr: 300,
    walletMemberUuid: 'm1',
    paymentMode: 'PARTIAL_WALLET',
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.bill.paymentStatus, 'PAID');
  assert.equal(res.bill.walletPaidInr, 300);
  assert.equal(res.bill.cashPaidInr, 200);
  assert.equal(res.walletBalanceAfterInr, 0);
  const summary = summarizeReconciliation(state);
  assert.equal(summary.totalSalesInr, 500);
  assert.equal(summary.cashCollectedInr, 200);
  assert.equal(summary.walletDebitsAppliedInr, 300);
});

test('3. wallet + upi split settles atomically', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 250 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-wallet-upi-003',
    totalAmountInr: 650,
    cashAmountInr: 0,
    upiAmountInr: 400,
    walletAmountInr: 250,
    walletMemberUuid: 'm1',
    paymentMode: 'PARTIAL_WALLET',
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.bill.upiPaidInr, 400);
  assert.equal(res.bill.walletPaidInr, 250);
  assert.equal(res.walletBalanceAfterInr, 0);
});

test('4. wallet + cash + upi three-way split settles atomically', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 200 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-wallet-cash-upi-004',
    totalAmountInr: 750,
    cashAmountInr: 300,
    upiAmountInr: 250,
    walletAmountInr: 200,
    walletMemberUuid: 'm1',
    paymentMode: 'PARTIAL_WALLET',
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.bill.totalReceivedInr, 750);
  assert.equal(res.bill.amountDueInr, 0);
  assert.equal(state.payments.length, 3);
});

test('5. insufficient wallet balance fails closed without modifying balance and uses approved message', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 180 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-insufficient-005',
    totalAmountInr: 500,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 500,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.code, 'INSUFFICIENT_BALANCE');
  assert.match(res.error, /Wallet balance is insufficient\./);
  assert.match(res.error, /180 available/);
  assert.match(res.error, /320 remaining/);
  assert.equal(state.wallets.get('m1')!.balanceInr, 180);
  assert.equal(state.bills.size, 0);
});

test('6. zero wallet balance rejects debit and allows full cash settlement instead', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 0 }]);
  const bad = executeAtomicBillSettlement(state, {
    mutationId: 'mut-zero-debit-006',
    totalAmountInr: 200,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 200,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  assert.equal(bad.ok, false);

  const ok = executeAtomicBillSettlement(state, {
    mutationId: 'mut-zero-cash-006',
    totalAmountInr: 200,
    cashAmountInr: 200,
    upiAmountInr: 0,
    walletAmountInr: 0,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_CASH',
  });
  assert.equal(ok.ok, true);
  assert.equal(state.wallets.get('m1')!.balanceInr, 0);
});

test('7. exact wallet balance succeeds down to ₹0 without going negative', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 320 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-exact-bal-007',
    totalAmountInr: 320,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 320,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  assert.equal(res.ok, true);
  assert.equal(state.wallets.get('m1')!.balanceInr, 0);
});

test('8. partial payment records PARTIALLY_PAID receivable and subsequent settlement transitions to PAID', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 200 }]);
  const created = executeAtomicBillSettlement(state, {
    mutationId: 'mut-partial-due-008',
    totalAmountInr: 500,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 200,
    walletMemberUuid: 'm1',
    paymentMode: 'PARTIAL_WALLET',
    allowPartialDue: true,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.bill.paymentStatus, 'PARTIALLY_PAID');
  assert.equal(created.bill.amountDueInr, 300);
  assert.equal(summarizeReconciliation(state).outstandingReceivablesInr, 300);

  const settled = resolveOutstandingBillDue(state, {
    billId: created.bill.id,
    mutationId: 'mut-resolve-due-008',
    cashAmountInr: 100,
    upiAmountInr: 200,
    walletAmountInr: 0,
  });
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(settled.bill.paymentStatus, 'PAID');
  assert.equal(settled.bill.amountDueInr, 0);
  assert.equal(summarizeReconciliation(state).outstandingReceivablesInr, 0);
});

test('9. duplicate request with identical mutationId replays without double debit', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 1000 }]);
  const first = executeAtomicBillSettlement(state, {
    mutationId: 'mut-idempotent-009',
    totalAmountInr: 300,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 300,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  const second = executeAtomicBillSettlement(state, {
    mutationId: 'mut-idempotent-009',
    totalAmountInr: 300,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 300,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
  });
  assert.equal(first.ok && !first.idempotentReplay, true);
  assert.equal(second.ok && second.idempotentReplay, true);
  assert.equal(state.wallets.get('m1')!.balanceInr, 700);
  assert.equal(state.bills.size, 1);
  assert.equal(state.walletTxs.length, 1);
});

test('10. concurrent settlement attempts cannot overspend wallet balance', async () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 400 }]);
  const [a, b] = await Promise.all([
    Promise.resolve().then(() =>
      executeAtomicBillSettlement(state, {
        mutationId: 'mut-concurrent-a-010',
        totalAmountInr: 300,
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: 300,
        walletMemberUuid: 'm1',
        paymentMode: 'FULL_WALLET',
      }),
    ),
    Promise.resolve().then(() =>
      executeAtomicBillSettlement(state, {
        mutationId: 'mut-concurrent-b-010',
        totalAmountInr: 300,
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: 300,
        walletMemberUuid: 'm1',
        paymentMode: 'FULL_WALLET',
      }),
    ),
  ]);
  const successes = [a, b].filter((r) => r.ok).length;
  const failures = [a, b].filter((r) => !r.ok).length;
  assert.equal(successes, 1);
  assert.equal(failures, 1);
  assert.equal(state.wallets.get('m1')!.balanceInr, 100);
});

test('11. failed transaction rolls back wallet debit, ledger entries, and bill sequence cleanly', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 800 }]);
  const res = executeAtomicBillSettlement(state, {
    mutationId: 'mut-rollback-011',
    totalAmountInr: 500,
    cashAmountInr: 0,
    upiAmountInr: 0,
    walletAmountInr: 500,
    walletMemberUuid: 'm1',
    paymentMode: 'FULL_WALLET',
    simulateFailureAfterDebit: true,
  });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.code, 'TX_ROLLED_BACK');
  assert.equal(state.wallets.get('m1')!.balanceInr, 800);
  assert.equal(state.walletTxs.length, 0);
  assert.equal(state.payments.length, 0);
  assert.equal(state.bills.size, 0);
  assert.equal(state.seq, 1);
});

test('12. historical FULL_CASH and FULL_UPI bills continue cleanly alongside wallet settlements', () => {
  const state = createLedgerState([{ memberUuid: 'm1', status: 'ACTIVE', balanceInr: 500 }]);
  const cash = executeAtomicBillSettlement(state, {
    mutationId: 'mut-hist-cash-012',
    totalAmountInr: 150,
    cashAmountInr: 150,
    upiAmountInr: 0,
    walletAmountInr: 0,
    walletMemberUuid: null,
    paymentMode: 'FULL_CASH',
  });
  const upi = executeAtomicBillSettlement(state, {
    mutationId: 'mut-hist-upi-012',
    totalAmountInr: 250,
    cashAmountInr: 0,
    upiAmountInr: 250,
    walletAmountInr: 0,
    walletMemberUuid: null,
    paymentMode: 'FULL_UPI',
  });
  const split = executeAtomicBillSettlement(state, {
    mutationId: 'mut-hist-split-012',
    totalAmountInr: 400,
    cashAmountInr: 100,
    upiAmountInr: 100,
    walletAmountInr: 200,
    walletMemberUuid: 'm1',
    paymentMode: 'PARTIAL_WALLET',
  });
  assert.equal(cash.ok && upi.ok && split.ok, true);
  const summary = summarizeReconciliation(state);
  assert.equal(summary.totalSalesInr, 800);
  assert.equal(summary.cashCollectedInr, 250);
  assert.equal(summary.upiCollectedInr, 350);
  assert.equal(summary.walletDebitsAppliedInr, 200);
  assert.equal(summary.outstandingReceivablesInr, 0);
});
