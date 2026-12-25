import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPosPaymentEntries,
  calculatePosCorrectionReconciliation,
  calculatePosPaymentSplit,
  createPosBillSnapshot,
  derivePosPaymentMode,
  resolvePosPaymentInput,
  validatePosPaymentAmounts,
} from './posPricing';

test('POS payment mode derivation handles Cash, UPI, Split, Full Wallet, and Partial Wallet splits cleanly', () => {
  assert.equal(derivePosPaymentMode(500, 500, 0), 'FULL_CASH');
  assert.equal(derivePosPaymentMode(500, 0, 500), 'FULL_UPI');
  assert.equal(derivePosPaymentMode(500, 200, 300), 'PARTIAL_CASH_UPI');
  assert.equal(derivePosPaymentMode(500, 0, 0, 500), 'FULL_WALLET');
  assert.equal(derivePosPaymentMode(500, 200, 0, 300), 'PARTIAL_WALLET');
  assert.equal(derivePosPaymentMode(500, 100, 150, 250), 'PARTIAL_WALLET');
});

test('calculatePosPaymentSplit and resolvePosPaymentInput support FULL_WALLET and PARTIAL_WALLET', () => {
  const fullWallet = calculatePosPaymentSplit(440, 'FULL_WALLET');
  assert.equal(fullWallet.mode, 'FULL_WALLET');
  assert.equal(fullWallet.walletAmountInr, 440);
  assert.equal(fullWallet.cashAmountInr, 0);
  assert.equal(fullWallet.upiAmountInr, 0);

  const partialWallet = resolvePosPaymentInput(500, {
    mode: 'PARTIAL_WALLET',
    walletAmountInr: 300,
    cashAmountInr: 120,
    upiAmountInr: 80,
  });
  assert.equal(partialWallet.mode, 'PARTIAL_WALLET');
  assert.equal(partialWallet.walletAmountInr, 300);
  assert.equal(partialWallet.cashAmountInr, 120);
  assert.equal(partialWallet.upiAmountInr, 80);
  assert.equal(partialWallet.totalReceivedInr, 500);

  assert.equal(validatePosPaymentAmounts(500, 120, 80, 300).valid, true);
  assert.equal(validatePosPaymentAmounts(500, 120, 80, 250).valid, false);
});

test('buildPosPaymentEntries, reconciliation, and createPosBillSnapshot persist WALLET entries accurately', () => {
  const calc = resolvePosPaymentInput(220, {
    mode: 'PARTIAL_WALLET',
    walletAmountInr: 100,
    cashAmountInr: 0,
    upiAmountInr: 120,
  });
  const entries = buildPosPaymentEntries('b-1', calc, { markAsReceived: true });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].method, 'WALLET');
  assert.equal(entries[0].amountInr, 100);
  assert.equal(entries[1].method, 'UPI');
  assert.equal(entries[1].amountInr, 120);

  const snapshot = createPosBillSnapshot(
    {
      memberId: 'wm-1',
      memberCode: 'RD-001025',
      customerName: 'Aarav',
      lines: [{ setupId: '50-A', playerCount: 2, initialHours: 1, durationMinutes: 60, quantity: 1 }],
      payment: { mode: 'FULL_WALLET', walletAmountInr: 220, cashAmountInr: 0, upiAmountInr: 0 },
    },
    '2026-12-24T10:00:00.000Z',
  );
  assert.equal(snapshot.bill.paymentMode, 'FULL_WALLET');
  assert.equal(snapshot.bill.walletAmountInr, 220);
  assert.equal(snapshot.bill.memberCode, 'RD-001025');

  const recon = calculatePosCorrectionReconciliation({
    billId: 'b-1',
    existingTotalInr: 220,
    existingCashInr: 0,
    existingUpiInr: 0,
    existingWalletInr: 220,
    correctedLines: [{ setupId: '50-A', playerCount: 2, initialHours: 1, durationMinutes: 60, quantity: 1 }],
    correctedCashInr: 20,
    correctedUpiInr: 0,
    correctedWalletInr: 200,
  });
  assert.equal(recon.walletDeltaInr, -20);
  assert.equal(recon.cashDeltaInr, 20);
  assert.equal(recon.correctedPaymentMode, 'PARTIAL_WALLET');
});
