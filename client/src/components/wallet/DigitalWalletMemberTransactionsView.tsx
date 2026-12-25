import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Minus,
  Plus,
  Receipt,
  Search,
  X,
} from 'lucide-react';
import type { WalletMemberPass, WalletTransactionRecord } from '@rd-dashboard/shared';
import {
  computeMemberTransactionBreakdown,
  formatWalletAmountWhole,
  formatWalletCurrencyParts,
  getTransactionSignedDisplay,
  getWalletLedgerDisplayLabel,
} from '../../utils/digitalWalletModel.ts';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface DigitalWalletMemberTransactionsViewProps {
  readonly member: WalletMemberPass;
  readonly transactions: readonly WalletTransactionRecord[];
  readonly onOpenAddAmount: () => void;
  readonly onOpenDeductAmount: () => void;
  readonly onOpenBills: () => void;
}

type TxDirectionFilter = 'ALL' | 'CREDIT' | 'DEBIT';

function getIstMonthKey(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'other';
  return dt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: 'short',
    year: '2-digit',
  });
}

export function DigitalWalletMemberTransactionsView({
  member,
  transactions,
  onOpenAddAmount,
  onOpenDeductAmount,
  onOpenBills,
}: DigitalWalletMemberTransactionsViewProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<TxDirectionFilter>('ALL');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');

  const isDisabledForFunds =
    member.status === 'BLOCKED' || member.status === 'EXPIRED' || member.status === 'ARCHIVED';
  const balanceParts = formatWalletCurrencyParts(member.balanceInr);
  const breakdown = useMemo(() => computeMemberTransactionBreakdown(transactions), [transactions]);

  const monthOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const tx of transactions) {
      const m = getIstMonthKey(tx.occurredAtIso);
      if (m !== 'other') seen.add(m);
    }
    return ['ALL', ...Array.from(seen)];
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (directionFilter !== 'ALL' && tx.direction !== directionFilter) return false;
      if (monthFilter !== 'ALL' && getIstMonthKey(tx.occurredAtIso) !== monthFilter) return false;
      if (!q) return true;
      return (
        (tx.txLabel || '').toLowerCase().includes(q) ||
        tx.txType.toLowerCase().includes(q) ||
        (tx.referenceLabel || '').toLowerCase().includes(q) ||
        String(tx.amountInr).includes(q)
      );
    });
  }, [transactions, directionFilter, monthFilter, searchQuery]);

  const maxCategoryAmt = Math.max(
    1,
    ...breakdown.categories.map((category) => category.amountInr),
  );

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Member Wallet Transactions"
      data-testid="dw-member-transactions-view"
    >
      {/* Stitch 9ddcd32e Warm Peach Hero Card + Dark Inset Balance Box */}
      <div className="rd-dw-tx-hero-gradient">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="md" />
            <div>
              <strong style={{ fontSize: 16, display: 'block', color: '#24232b' }}>
                {member.fullName}
              </strong>
              <span className="rd-dw-mono" style={{ fontSize: 12, color: 'rgba(36,35,43,0.72)' }}>
                {member.memberCode}
              </span>
            </div>
          </div>
          <span
            className="rd-dw-mono"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 9999,
              background: 'rgba(36, 35, 43, 0.1)',
              color: '#24232b',
            }}
          >
            {transactions.length} entries
          </span>
        </div>

        <div className="rd-dw-tx-inset-balance">
          <div>
            <p className="rd-dw-detail-label" style={{ color: 'rgba(255,255,255,0.65)' }}>
              Available balance
            </p>
            <p
              className="rd-dw-mono"
              style={{ margin: '4px 0 0', fontSize: 24, fontWeight: 800, color: '#ffffff' }}
              data-testid="dw-tx-hero-balance"
            >
              {balanceParts.fullText}
            </p>
          </div>
          <div style={{ textAlign: 'right' }}>
            <span className="rd-dw-detail-label" style={{ display: 'block', color: 'rgba(255,255,255,0.58)' }}>
              Inflow / Outflow
            </span>
            <span className="rd-dw-mono" style={{ fontSize: 12, color: '#ffaa65' }}>
              +{formatWalletAmountWhole(breakdown.creditsInr)} / −
              {formatWalletAmountWhole(breakdown.debitsInr)}
            </span>
          </div>
        </div>
      </div>

      {/* 3-Column Quick Action Tiles */}
      <div className="rd-dw-tx-actions-3col">
        <button
          type="button"
          className="rd-dw-tx-action-tile"
          disabled={isDisabledForFunds}
          data-testid="dw-tx-quick-deduct-btn"
          onClick={onOpenDeductAmount}
        >
          <span className="rd-dw-balance-pill-icon is-deduct">
            <Minus size={15} />
          </span>
          <strong style={{ fontSize: 13 }}>Deduct Amount</strong>
        </button>

        <button
          type="button"
          className="rd-dw-tx-action-tile"
          disabled={isDisabledForFunds}
          data-testid="dw-tx-quick-add-btn"
          onClick={onOpenAddAmount}
        >
          <span className="rd-dw-balance-pill-icon is-add">
            <Plus size={15} />
          </span>
          <strong style={{ fontSize: 13 }}>Add Money</strong>
        </button>

        <button
          type="button"
          className="rd-dw-tx-action-tile"
          data-testid="dw-tx-quick-bills-btn"
          onClick={onOpenBills}
        >
          <span className="rd-dw-balance-pill-icon is-initial">
            <Receipt size={15} />
          </span>
          <strong style={{ fontSize: 13 }}>View Bills</strong>
        </button>
      </div>

      {/* Wallet Breakdown (5 Proportional Vertical Bars) */}
      <div className="rd-dw-profile-dark-card" data-testid="dw-tx-breakdown-card">
        <div className="rd-dw-section-head">
          <div>
            <h3 className="rd-dw-section-title">Wallet breakdown</h3>
            <p className="rd-dw-tab-sub">
              Total volume {formatWalletAmountWhole(breakdown.totalVolumeInr)}
            </p>
          </div>
        </div>

        <div className="rd-dw-breakdown-bars">
          {breakdown.categories.map((cat) => {
            const heightPct =
              breakdown.totalVolumeInr > 0
                ? Math.max(8, Math.round((cat.amountInr / maxCategoryAmt) * 100))
                : 8;
            return (
              <div key={cat.id} className="rd-dw-breakdown-bar-slot" title={`${cat.label}: ${formatWalletAmountWhole(cat.amountInr)}`}>
                <span className="rd-dw-mono" style={{ fontSize: 10, color: 'rgba(255,255,255,0.68)' }}>
                  {cat.percent}%
                </span>
                <div
                  className="rd-dw-breakdown-fill"
                  style={{
                    height: `${heightPct}%`,
                    backgroundColor: cat.colorHex,
                    opacity: cat.amountInr > 0 ? 0.92 : 0.25,
                  }}
                />
              </div>
            );
          })}
        </div>

        <div className="rd-dw-breakdown-legend">
          {breakdown.categories.map((cat) => (
            <div key={cat.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  backgroundColor: cat.colorHex,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  color: 'rgba(255,255,255,0.78)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {cat.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* All Transactions Header + Search + Month & Type Filters */}
      <div className="rd-dw-profile-dark-card">
        <div className="rd-dw-section-head">
          <h3 className="rd-dw-section-title">All transactions</h3>
          <button
            type="button"
            className="rd-dw-icon-btn"
            style={{ width: 32, height: 32 }}
            aria-label="Toggle transaction search"
            onClick={() => setSearchOpen((prev) => !prev)}
          >
            {searchOpen ? <X size={14} /> : <Search size={14} />}
          </button>
        </div>

        {searchOpen ? (
          <div className="rd-dw-search-wrap">
            <Search size={15} className="rd-dw-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="rd-dw-search-input"
              placeholder="Search by label, payment type, or amount…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        ) : null}

        <div className="rd-dw-filter-row" role="tablist" aria-label="Transaction Type Filter">
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'CREDIT', label: 'Added (+)' },
              { id: 'DEBIT', label: 'Deducted (−)' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={directionFilter === item.id}
              className={`rd-dw-filter-btn ${directionFilter === item.id ? 'is-active' : ''}`}
              onClick={() => setDirectionFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {monthOptions.length > 1 ? (
          <div className="rd-dw-filter-row" role="tablist" aria-label="Month Filter">
            {monthOptions.map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={monthFilter === m}
                className={`rd-dw-filter-btn ${monthFilter === m ? 'is-active' : ''}`}
                onClick={() => setMonthFilter(m)}
              >
                {m === 'ALL' ? 'All Months' : m}
              </button>
            ))}
          </div>
        ) : null}

        {filteredTransactions.length === 0 ? (
          <CompactEmptyState
            title="No wallet transactions available yet."
            description="Completed wallet top-ups and POS / gaming deductions will appear here."
            testId="dw-member-tx-empty"
          />
        ) : (
          <div className="rd-dw-tx-list" data-testid="dw-member-tx-full-list">
            {filteredTransactions.map((tx) => {
              const display = getTransactionSignedDisplay(tx, true);
              return (
                <article key={tx.id} className="rd-dw-tx-row">
                  <div className="rd-dw-tx-left">
                    <span
                      className={`rd-dw-balance-pill-icon ${
                        display.isCredit ? 'is-add' : 'is-deduct'
                      }`}
                    >
                      {display.isCredit ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
                    </span>
                    <div className="rd-dw-tx-copy">
                      <p className="rd-dw-tx-name">{getWalletLedgerDisplayLabel(tx.txType, tx.referenceType)}</p>
                      <p className="rd-dw-tx-sub">{display.subtitle}</p>
                    </div>
                  </div>

                  <div className="rd-dw-tx-right">
                    <span className={`rd-dw-tx-amount ${display.isCredit ? 'is-credit' : ''}`}>
                      {display.amountText}
                    </span>
                    {tx.balanceAfterInr !== null && tx.balanceAfterInr !== undefined ? (
                      <span className="rd-dw-tx-status">
                        Bal {formatWalletAmountWhole(tx.balanceAfterInr)}
                      </span>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
