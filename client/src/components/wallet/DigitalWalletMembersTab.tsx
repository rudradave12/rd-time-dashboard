import { ChevronDown, Search, UserPlus, Users, Wallet, X } from 'lucide-react';
import type {
  WalletMemberFilterStatus,
  WalletMemberPass,
  WalletMembersListResponse,
} from '@rd-dashboard/shared';
import { formatWalletAmountWhole } from '../../utils/digitalWalletModel.ts';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberCard } from './MemberCard.tsx';

interface DigitalWalletMembersTabProps {
  readonly data: WalletMembersListResponse;
  readonly totalWalletPoolInr: number;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly hasMore: boolean;
  readonly error: string | null;
  readonly search: string;
  readonly statusFilter: WalletMemberFilterStatus;
  readonly highlightedMemberId?: string | null;
  readonly onSearchChange: (value: string) => void;
  readonly onStatusFilterChange: (status: WalletMemberFilterStatus) => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
  readonly onOpenRegistration: () => void;
  readonly onSelectMember: (member: WalletMemberPass) => void;
  readonly onOpenExpiryForMember: (memberId: string) => void;
}

const FILTER_OPTIONS: ReadonlyArray<{
  readonly id: WalletMemberFilterStatus;
  readonly label: string;
}> = [
  { id: 'ALL', label: 'All Passes' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'EXPIRING_SOON', label: 'Expiring Soon' },
  { id: 'EXPIRED', label: 'Expired' },
  { id: 'BLOCKED', label: 'Blocked' },
  { id: 'ARCHIVED', label: 'Archived' },
];

export function DigitalWalletMembersTab({
  data,
  totalWalletPoolInr,
  loading,
  loadingMore,
  hasMore,
  search,
  statusFilter,
  highlightedMemberId,
  onSearchChange,
  onStatusFilterChange,
  onLoadMore,
  onOpenRegistration,
  onSelectMember,
  onOpenExpiryForMember,
}: DigitalWalletMembersTabProps) {
  const countFor = (filterId: WalletMemberFilterStatus): number => {
    switch (filterId) {
      case 'ACTIVE':
        return data.counts.active;
      case 'EXPIRING_SOON':
        return data.counts.expiringSoon;
      case 'EXPIRED':
        return data.counts.expired;
      case 'BLOCKED':
        return data.counts.blocked;
      case 'ARCHIVED':
        return data.counts.archived ?? 0;
      case 'ALL':
      default:
        return data.counts.all;
    }
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Registered Members"
      data-testid="dw-members-tab"
    >
      {/* Top Action Row */}
      <div className="rd-dw-section-head">
        <div>
          <h2 className="rd-dw-section-title">Registered Members</h2>
          <p className="rd-dw-tab-sub">
            RD GAME ZONE · {data.counts.all} registered passes
          </p>
        </div>

        <button
          type="button"
          id="dw-members-register-btn"
          className="rd-dw-primary-btn rd-dw-primary-btn-orange"
          onClick={onOpenRegistration}
        >
          <UserPlus size={15} />
          <span>Add member</span>
        </button>
      </div>

      {/* Stitch 3-Column Stats Strip (Total | Active | Wallet Pool) */}
      <div className="rd-dw-members-stats-3col" data-testid="dw-members-stats-strip">
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Total</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono">{data.counts.all}</strong>
            <Users size={15} className="rd-dw-warm-arrow" />
          </div>
        </div>
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Active</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono is-mint">{data.counts.active}</strong>
            <span className="rd-dw-mint-dot" aria-hidden="true" />
          </div>
        </div>
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Wallet Pool</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono">
              {formatWalletAmountWhole(totalWalletPoolInr)}
            </strong>
            <Wallet size={15} className="rd-dw-brand-arrow" />
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="rd-dw-search-wrap">
        <Search size={16} className="rd-dw-search-icon" aria-hidden="true" />
        <input
          id="dw-members-search"
          type="text"
          inputMode="search"
          className="rd-dw-search-input"
          placeholder="Search by name, RD ID, mobile, or gamer tag…"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          aria-label="Filter registered members"
        />
        {search ? (
          <button
            type="button"
            className="rd-dw-search-clear"
            aria-label="Clear member search"
            onClick={() => onSearchChange('')}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>

      {/* Status Filter Pills */}
      <div className="rd-dw-filter-row" role="tablist" aria-label="Filter members by status">
        {FILTER_OPTIONS.map((opt) => {
          const active = statusFilter === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`dw-filter-${opt.id.toLowerCase()}`}
              className={`rd-dw-filter-btn ${active ? 'is-active' : ''}`}
              onClick={() => onStatusFilterChange(opt.id)}
            >
              <span>{opt.label}</span>
              <span className="rd-dw-filter-count">{countFor(opt.id)}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="rd-dw-members-grid" aria-busy="true">
          <div className="rd-dw-skeleton-card rd-dw-skeleton-card-wide" />
          <div className="rd-dw-skeleton-card rd-dw-skeleton-card-wide" />
        </div>
      ) : data.members.length === 0 ? (
        <CompactEmptyState
          title={
            search.trim() || statusFilter !== 'ALL'
              ? 'No matching members found'
              : 'No registered members yet.'
          }
          description={
            search.trim() || statusFilter !== 'ALL'
              ? 'Try clearing your search query or switching status filter.'
              : 'Create your first RD GAME ZONE membership to issue an RD-000001 pass and INR wallet.'
          }
          actionLabel={search.trim() || statusFilter !== 'ALL' ? 'Clear Filters' : 'Add Member'}
          onAction={() => {
            if (search.trim() || statusFilter !== 'ALL') {
              onSearchChange('');
              onStatusFilterChange('ALL');
            } else {
              onOpenRegistration();
            }
          }}
          testId="dw-members-directory-empty"
        />
      ) : (
        <>
          <div className="rd-dw-members-grid" data-testid="dw-members-grid">
            {data.members.map((member) => {
              const isHighlighted = highlightedMemberId === member.id;
              const needsRenewal =
                member.status === 'EXPIRING_SOON' || member.status === 'EXPIRED';

              return (
                <article
                  key={member.id}
                  className={`rd-dw-member-tile ${isHighlighted ? 'is-highlighted' : ''}`}
                  data-testid={`dw-directory-member-${member.memberCode}`}
                >
                  <MemberCard
                    member={member}
                    variant="directory"
                    onClick={() => onSelectMember(member)}
                    testId={`dw-directory-card-${member.memberCode}`}
                  />

                  <div className="rd-dw-member-meta-foot">
                    <div className="rd-dw-member-meta-lines">
                      <span className="rd-dw-member-meta-line">
                        ID <strong className="rd-dw-mono">{member.memberCode}</strong>
                        {member.phone ? ` · ${member.phone}` : ''}
                      </span>
                      {(member.sharedPhoneCardCount ?? 1) > 1 ? (
                        <span className="rd-dw-shared-phone-badge">
                          {member.sharedPhoneCardCount} cards on phone
                        </span>
                      ) : null}
                    </div>

                    <div className="rd-dw-member-tile-actions">
                      {needsRenewal ? (
                        <button
                          type="button"
                          className="rd-dw-inline-action-btn"
                          onClick={() => onOpenExpiryForMember(member.id)}
                        >
                          Renew
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="rd-dw-inline-link-btn"
                        onClick={() => onSelectMember(member)}
                      >
                        Profile
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {hasMore ? (
            <div className="rd-dw-load-more-wrap">
              <button
                type="button"
                className="rd-dw-load-more-btn"
                data-testid="dw-members-load-more"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                <span>{loadingMore ? 'Loading more…' : 'Load more'}</span>
                <ChevronDown size={15} />
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
