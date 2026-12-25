import type { WalletTransactionRecord } from '@rd-dashboard/shared';
import { getWalletLedgerDisplayLabel } from './digitalWalletModel.ts';

export interface ProjectedWalletSummary {
  readonly availableInr: number;
  readonly appliedInr: number;
  readonly remainingInr: number;
  readonly shortfallInr: number;
  readonly isSufficient: boolean;
}

/**
 * Computes the projected wallet state before authoritative backend settlement.
 */
export function computeProjectedWalletSummary(
  availableBalanceInr: number,
  walletAppliedInr: number,
): ProjectedWalletSummary {
  const availableInr = Math.max(0, Math.round(Number.isFinite(availableBalanceInr) ? availableBalanceInr : 0));
  const appliedInr = Math.max(0, Math.round(Number.isFinite(walletAppliedInr) ? walletAppliedInr : 0));
  const remainingInr = Math.max(0, availableInr - appliedInr);
  const shortfallInr = Math.max(0, appliedInr - availableInr);

  return {
    availableInr,
    appliedInr,
    remainingInr,
    shortfallInr,
    isSufficient: shortfallInr === 0,
  };
}

/**
 * Filters strictly to the selected member's wallet ledger transactions, sorts newest-first,
 * and caps the count so the POS Step 2 bill summary stays compact and dominant.
 */
export function selectRecentMemberTransactions(
  transactions: readonly WalletTransactionRecord[],
  memberId: string,
  limit: number = 5,
): WalletTransactionRecord[] {
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(limit)));
  return transactions
    .filter((tx) => tx.memberId === memberId)
    .slice()
    .sort((a, b) => {
      const aMs = Date.parse(a.occurredAtIso);
      const bMs = Date.parse(b.occurredAtIso);
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    })
    .slice(0, safeLimit);
}

/**
 * Formats an ISO timestamp into a compact IST date/time string for POS wallet activity rows.
 */
export function formatWalletTxTimestampIst(isoString: string): string {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function formatWalletTxTypeLabel(
  tx: Pick<WalletTransactionRecord, 'txType' | 'txLabel' | 'referenceType'>,
): string {
  const canonical = getWalletLedgerDisplayLabel(tx.txType, tx.referenceType);
  if (canonical !== 'Wallet Entry') return canonical;
  const trimmed = tx.txLabel?.trim();
  return trimmed || 'Wallet Activity';
}
