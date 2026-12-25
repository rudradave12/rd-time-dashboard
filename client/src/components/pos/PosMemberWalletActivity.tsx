import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
} from 'lucide-react';
import type { WalletMemberPass, WalletTransactionRecord } from '@rd-dashboard/shared';
import { fetchDigitalWalletMemberProfile } from '../../services/walletApi.ts';
import {
  formatWalletTxTimestampIst,
  formatWalletTxTypeLabel,
  selectRecentMemberTransactions,
} from '../../utils/posMemberWalletModel.ts';

export interface PosMemberWalletActivityProps {
  readonly member: WalletMemberPass;
  readonly previewTransactions?: readonly WalletTransactionRecord[];
  readonly maxItems?: number;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function PosMemberWalletActivity({
  member,
  previewTransactions,
  maxItems = 5,
}: PosMemberWalletActivityProps) {
  const [expanded, setExpanded] = useState(false);
  const [transactions, setTransactions] = useState<WalletTransactionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedMemberId, setLoadedMemberId] = useState<string | null>(null);

  const isPreview = Array.isArray(previewTransactions);

  useEffect(() => {
    setExpanded(false);
    setTransactions([]);
    setError(null);
    setLoadedMemberId(null);
  }, [member.id]);

  const loadMemberTransactions = useCallback(async () => {
    if (isPreview) {
      setTransactions(selectRecentMemberTransactions(previewTransactions ?? [], member.id, maxItems));
      setLoadedMemberId(member.id);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const profile = await fetchDigitalWalletMemberProfile(member.id);
      setTransactions(selectRecentMemberTransactions(profile.transactions, member.id, maxItems));
      setLoadedMemberId(member.id);
    } catch (err: unknown) {
      setTransactions([]);
      setLoadedMemberId(member.id);
      setError(
        err instanceof Error
          ? err.message
          : 'Recent transactions are temporarily unavailable.',
      );
    } finally {
      setLoading(false);
    }
  }, [isPreview, previewTransactions, member.id, maxItems]);

  useEffect(() => {
    if (!expanded) return;
    if (isPreview) {
      setTransactions(selectRecentMemberTransactions(previewTransactions ?? [], member.id, maxItems));
      setLoadedMemberId(member.id);
      return;
    }
    if (loadedMemberId !== member.id && !loading) {
      void loadMemberTransactions();
    }
  }, [expanded, isPreview, previewTransactions, member.id, maxItems, loadedMemberId, loading, loadMemberTransactions]);

  const displayItems = isPreview
    ? selectRecentMemberTransactions(previewTransactions ?? [], member.id, maxItems)
    : transactions;

  return (
    <div className="rd-pos-member-tx-wrap" data-testid="pos-member-transactions-section">
      <button
        type="button"
        className="rd-pos-member-tx-toggle"
        aria-expanded={expanded}
        aria-controls={`pos-member-tx-list-${member.id}`}
        onClick={() => setExpanded((prev) => !prev)}
        data-testid="pos-member-transactions-toggle"
      >
        <span className="rd-pos-member-tx-toggle-left">
          <History size={14} aria-hidden="true" />
          <span>Recent Member Transactions</span>
          <small className="rd-pos-member-tx-cap">Last {maxItems}</small>
        </span>
        <span className="rd-pos-member-tx-toggle-right">
          <span>{expanded ? 'Hide' : 'View'}</span>
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </span>
      </button>

      {expanded && (
        <div
          id={`pos-member-tx-list-${member.id}`}
          className="rd-pos-member-tx-body"
          data-testid="pos-member-transactions-body"
        >
          {loading ? (
            <div className="rd-pos-member-tx-state" role="status">
              Loading recent wallet activity…
            </div>
          ) : error ? (
            <div className="rd-pos-member-tx-state is-error" role="alert">
              <span className="rd-pos-member-tx-err-copy">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{error}</span>
              </span>
              <button
                type="button"
                className="rd-pos-inline-retry-btn"
                onClick={() => void loadMemberTransactions()}
                data-testid="pos-member-transactions-retry-btn"
              >
                <RefreshCw size={12} />
                <span>Retry</span>
              </button>
            </div>
          ) : displayItems.length === 0 ? (
            <div className="rd-pos-member-tx-state" data-testid="pos-member-transactions-empty">
              No recent wallet transactions for this card yet.
            </div>
          ) : (
            <div className="rd-pos-member-tx-list">
              {displayItems.map((tx) => {
                const isCredit = tx.direction === 'CREDIT';
                const refText = tx.referenceLabel?.trim() || tx.referenceId?.trim() || null;
                return (
                  <div
                    key={tx.id}
                    className="rd-pos-member-tx-row"
                    data-testid="pos-member-tx-row"
                  >
                    <span
                      className={`rd-pos-member-tx-ico ${isCredit ? 'is-credit' : 'is-debit'}`}
                      aria-hidden="true"
                    >
                      {isCredit ? <ArrowDownLeft size={13} /> : <ArrowUpRight size={13} />}
                    </span>
                    <div className="rd-pos-member-tx-copy">
                      <strong>{formatWalletTxTypeLabel(tx)}</strong>
                      <small className="tabular-nums">
                        {formatWalletTxTimestampIst(tx.occurredAtIso)}
                        {refText ? ` · ${refText}` : ''}
                      </small>
                    </div>
                    <div className="rd-pos-member-tx-right tabular-nums">
                      <strong className={isCredit ? 'is-credit' : 'is-debit'}>
                        {isCredit ? '+' : '-'}
                        {formatInr(tx.amountInr)}
                      </strong>
                      <small>{tx.status}</small>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
