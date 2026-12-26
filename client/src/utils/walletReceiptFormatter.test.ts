import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWalletReceiptSummary,
  buildWalletTransactionReceiptHtml,
  escapeReceiptHtml,
} from './walletReceiptFormatter.ts';

test('escapeReceiptHtml neutralizes markup characters', () => {
  assert.equal(
    escapeReceiptHtml('<script>"x"&\'y\'</script>'),
    '&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;',
  );
});

test('buildWalletReceiptSummary formats credit top-up receipt fields in IST', () => {
  const summary = buildWalletReceiptSummary({
    member: {
      memberCode: 'RD-000012',
      fullName: 'Aarav Patel',
      gamerUsername: 'AARAV',
    },
    transaction: {
      id: 'TXN-1001',
      txType: 'TOPUP_UPI',
      txLabel: 'UPI Top-up',
      direction: 'CREDIT',
      amountInr: 500,
      previousBalanceInr: 200,
      balanceAfterInr: 700,
      paymentMethod: 'UPI',
      referenceId: 'UPI44556677',
      referenceLabel: 'Counter top-up',
      status: 'COMPLETED',
      occurredAtIso: '2026-12-25T10:30:00.000Z',
    },
  });

  assert.equal(summary.txTypeLabel, 'UPI Top-up');
  assert.equal(summary.amountFormatted, '+₹500');
  assert.equal(summary.previousBalanceFormatted, '₹200');
  assert.equal(summary.newBalanceFormatted, '₹700');
  assert.equal(summary.paymentReference, 'UPI44556677');
  assert.match(summary.timestampIst, /IST$/);
});

test('buildWalletTransactionReceiptHtml escapes untrusted notes and formats expiry lock cleanly', () => {
  const html = buildWalletTransactionReceiptHtml({
    member: {
      memberCode: 'RD-000099',
      fullName: 'Riya <Admin>',
      gamerUsername: 'RIYA',
    },
    transaction: {
      id: 'TXN-EXP-1',
      txType: 'EXPIRY_FORFEITURE',
      txLabel: 'Expired Balance Locked',
      direction: 'DEBIT',
      amountInr: 350,
      previousBalanceInr: 350,
      balanceAfterInr: 0,
      paymentMethod: 'ADJUSTMENT',
      referenceId: null,
      referenceLabel: '<img src=x onerror=alert(1)>',
      status: 'COMPLETED',
      occurredAtIso: '2026-12-25T12:00:00.000Z',
    },
  });

  assert.ok(html.includes('Expired Balance Locked'));
  assert.ok(html.includes('Riya &lt;Admin&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('RD GAME ZONE'));
  assert.ok(html.includes('−₹350'));
  assert.ok(html.includes('₹0'));
});
