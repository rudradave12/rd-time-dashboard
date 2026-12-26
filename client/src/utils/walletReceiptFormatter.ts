import type { WalletMemberPass, WalletTransactionRecord } from '@rd-dashboard/shared';

export interface WalletReceiptInput {
  member: Pick<WalletMemberPass, 'memberCode' | 'fullName' | 'gamerUsername'>;
  transaction: Pick<
    WalletTransactionRecord,
    | 'id'
    | 'txType'
    | 'txLabel'
    | 'direction'
    | 'amountInr'
    | 'previousBalanceInr'
    | 'balanceAfterInr'
    | 'paymentMethod'
    | 'referenceId'
    | 'referenceLabel'
    | 'status'
    | 'occurredAtIso'
  >;
}

export interface WalletReceiptSummary {
  transactionId: string;
  memberCode: string;
  memberName: string;
  txTypeLabel: string;
  direction: 'CREDIT' | 'DEBIT';
  amountFormatted: string;
  previousBalanceFormatted: string | null;
  newBalanceFormatted: string;
  paymentMethodLabel: string;
  paymentReference: string | null;
  statusLabel: string;
  timestampIst: string;
  notes: string | null;
}

const TX_TYPE_LABELS: Record<string, string> = {
  TOPUP_CASH: 'Cash Top-up',
  TOPUP_UPI: 'UPI Top-up',
  TOPUP_SPLIT: 'Split Top-up',
  SESSION_FIXED_DEBIT: 'Fixed Session Deduction',
  SESSION_OPEN_DEBIT: 'Open Session Deduction',
  BOOKING_DEBIT: 'Booking Deduction',
  POS_BILL_DEBIT: 'POS Bill Deduction',
  REFUND_CREDIT: 'Refund Credit',
  ADJUSTMENT_CREDIT: 'Adjustment Credit',
  ADJUSTMENT_DEBIT: 'Adjustment Debit',
  EXPIRY_FORFEITURE: 'Expired Balance Locked',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  SPLIT: 'Split (Cash + UPI)',
  WALLET: 'Wallet',
  ADJUSTMENT: 'System Adjustment',
  SYSTEM: 'System',
};

export function escapeReceiptHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatReceiptInr(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

export function formatReceiptTimestampIst(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || '—';
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date) + ' IST'
  );
}

export function buildWalletReceiptSummary(input: WalletReceiptInput): WalletReceiptSummary {
  const { member, transaction } = input;
  const amount = Math.abs(Math.round(transaction.amountInr || 0));
  const sign = transaction.direction === 'CREDIT' ? '+' : '−';
  const inferredMethod =
    transaction.paymentMethod ||
    (transaction.txType === 'TOPUP_CASH'
      ? 'CASH'
      : transaction.txType === 'TOPUP_UPI'
        ? 'UPI'
        : transaction.txType === 'TOPUP_SPLIT'
          ? 'SPLIT'
          : transaction.txType === 'EXPIRY_FORFEITURE'
            ? 'ADJUSTMENT'
            : 'WALLET');

  return {
    transactionId: transaction.id,
    memberCode: member.memberCode,
    memberName: member.fullName || member.gamerUsername || member.memberCode,
    txTypeLabel: TX_TYPE_LABELS[transaction.txType] || transaction.txLabel || transaction.txType,
    direction: transaction.direction,
    amountFormatted: `${sign}${formatReceiptInr(amount)}`,
    previousBalanceFormatted:
      typeof transaction.previousBalanceInr === 'number' &&
      Number.isFinite(transaction.previousBalanceInr)
        ? formatReceiptInr(transaction.previousBalanceInr)
        : null,
    newBalanceFormatted:
      typeof transaction.balanceAfterInr === 'number' &&
      Number.isFinite(transaction.balanceAfterInr)
        ? formatReceiptInr(transaction.balanceAfterInr)
        : '—',
    paymentMethodLabel: PAYMENT_METHOD_LABELS[inferredMethod] || inferredMethod,
    paymentReference: transaction.referenceId ? transaction.referenceId.trim() : null,
    statusLabel: transaction.status,
    timestampIst: formatReceiptTimestampIst(transaction.occurredAtIso),
    notes: transaction.referenceLabel ? transaction.referenceLabel.trim() : null,
  };
}

/**
 * Generates clean 58mm thermal HTML strictly on explicit user print action.
 * Never triggers window.print automatically.
 */
export function buildWalletTransactionReceiptHtml(input: WalletReceiptInput): string {
  const s = buildWalletReceiptSummary(input);
  const esc = escapeReceiptHtml;

  const row = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:2px 0;color:#333;font-size:11px;">${esc(label)}</td><td style="padding:2px 0;text-align:right;font-size:11px;font-weight:${bold ? '700' : '500'};word-break:break-word;">${esc(value)}</td></tr>`;

  return [
    '<div style="font-family:monospace;color:#000;max-width:210px;margin:0 auto;padding:6px 4px;">',
    '<div style="text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px;">',
    '<div style="font-size:14px;font-weight:700;letter-spacing:0.5px;">RD GAME ZONE</div>',
    '<div style="font-size:10px;">Digital Member Wallet Receipt</div>',
    '</div>',
    '<table style="width:100%;border-collapse:collapse;">',
    row('Txn ID', s.transactionId),
    row('Date', s.timestampIst),
    row('Member', s.memberName),
    row('Member ID', s.memberCode),
    '</table>',
    '<div style="border-top:1px dashed #000;margin:6px 0;"></div>',
    '<table style="width:100%;border-collapse:collapse;">',
    row('Type', s.txTypeLabel),
    row('Method', s.paymentMethodLabel),
    s.paymentReference ? row('Ref', s.paymentReference) : '',
    row('Status', s.statusLabel),
    row('Amount', s.amountFormatted, true),
    s.previousBalanceFormatted ? row('Prev Bal', s.previousBalanceFormatted) : '',
    row('New Bal', s.newBalanceFormatted, true),
    '</table>',
    s.notes
      ? `<div style="border-top:1px dashed #000;margin:6px 0;padding-top:4px;font-size:10px;word-break:break-word;">Note: ${esc(s.notes)}</div>`
      : '',
    '<div style="border-top:1px dashed #000;margin-top:6px;padding-top:6px;text-align:center;font-size:10px;">',
    'Thank you for visiting RD Game Zone',
    '</div>',
    '</div>',
  ].join('');
}
