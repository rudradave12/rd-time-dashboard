import { useEffect, useState } from 'react';
import { ArrowUpRight, History, Search, SearchX, UserPlus, X } from 'lucide-react';
import type {
  WalletMemberFilterStatus,
  WalletMemberPass,
  WalletMembersListResponse,
  WalletSearchFilterPreset,
} from '@rd-dashboard/shared';
import {
  applySearchPresetFilter,
  formatMaskedMemberCard,
  formatMemberExpiry,
  formatWalletAmountWhole,
  loadRecentWalletSearches,
  recordRecentWalletSearch,
  validateWalletSearchQuery,
} from '../../utils/digitalWalletModel.ts';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';
import { MemberStatusBadge } from './MemberStatusBadge.tsx';

interface DigitalWalletSearchTabProps {
  readonly searchResults: WalletMembersListResponse;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onSearch: (params: {
    search?: string;
    status?: WalletMemberFilterStatus;
  }) => Promise<WalletMembersListResponse | null>;
  readonly onSelectMember: (member: WalletMemberPass) => void;
  readonly onOpenRegistration: () => void;
}

const PRESET_CHIPS: ReadonlyArray<{
  readonly id: WalletSearchFilterPreset;
  readonly label: string;
}> = [
  { id: 'ALL', label: 'All' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'EXPIRING_SOON', label: 'Expiring' },
  { id: 'HIGH_BALANCE', label: 'High Balance' },
];

export function DigitalWalletSearchTab({
  searchResults,
  loading,
  error,
  onSearch,
  onSelectMember,
  onOpenRegistration,
}: DigitalWalletSearchTabProps) {
  const [query, setQuery] = useState('');
  const [preset, setPreset] = useState<WalletSearchFilterPreset>('ALL');
  const [recentLookups, setRecentLookups] = useState<string[]>(() =>
    loadRecentWalletSearches(),
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [hasSearchedOnce, setHasSearchedOnce] = useState(false);

  const backendStatusFilter: WalletMemberFilterStatus =
    preset === 'ACTIVE' ? 'ACTIVE' : 'ALL';

  useEffect(() => {
    const check = validateWalletSearchQuery(query);
    if (!check.valid) {
      setValidationError(check.error);
      return;
    }
    setValidationError(null);

    const timer = window.setTimeout(() => {
      setHasSearchedOnce(true);
      void onSearch({
        search: check.query,
        status: backendStatusFilter,
      }).then(() => {
        if (check.query.length >= 2) {
          setRecentLookups(recordRecentWalletSearch(check.query));
        }
      });
    }, 220);

    return () => {
      window.clearTimeout(timer);
    };
  }, [query, backendStatusFilter, onSearch]);

  const displayedMembers = applySearchPresetFilter(searchResults.members, preset);
  const trimmedQuery = query.trim();

  const handleOpenMember = (member: WalletMemberPass) => {
    if (trimmedQuery.length >= 2) {
      setRecentLookups(recordRecentWalletSearch(trimmedQuery));
    }
    onSelectMember(member);
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Search Members"
      data-testid="dw-search-tab"
    >
      {/* Top Search Toolbar */}
      <div className="rd-dw-search-bar-row">
        <div className="rd-dw-search-wrap rd-dw-search-wrap-flex">
          <Search size={17} className="rd-dw-search-icon" aria-hidden="true" />
          <input
            id="dw-dedicated-search-input"
            data-testid="dw-search-input"
            type="text"
            inputMode="search"
            className="rd-dw-search-input"
            placeholder="Search Member ID, name, mobile or gamer username"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={72}
            aria-label="Search Digital Wallet members"
          />
          {query ? (
            <button
              type="button"
              className="rd-dw-search-clear"
              aria-label="Clear search query"
              onClick={() => setQuery('')}
            >
              <X size={14} />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          className="rd-dw-icon-btn rd-dw-icon-btn-orange"
          aria-label="Register new member"
          title="Add Member"
          onClick={onOpenRegistration}
        >
          <UserPlus size={18} />
        </button>
      </div>

      {/* Quick Filter Chips */}
      <div className="rd-dw-filter-row" role="tablist" aria-label="Search quick filters">
        {PRESET_CHIPS.map((chip) => {
          const active = preset === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`dw-search-preset-${chip.id.toLowerCase()}`}
              className={`rd-dw-filter-btn ${active ? 'is-active' : ''}`}
              onClick={() => setPreset(chip.id)}
            >
              <span>{chip.label}</span>
            </button>
          );
        })}
      </div>

      {/* Recent Lookups */}
      {recentLookups.length > 0 ? (
        <div className="rd-dw-recent-lookups">
          <div className="rd-dw-recent-head">
            <span className="rd-dw-recent-label">Recent Lookups</span>
            <span className="rd-dw-recent-count rd-dw-mono">
              {displayedMembers.length}{' '}
              {displayedMembers.length === 1 ? 'member' : 'members'}
            </span>
          </div>
          <div className="rd-dw-filter-row">
            {recentLookups.map((term) => (
              <button
                key={term}
                type="button"
                className="rd-dw-recent-chip"
                onClick={() => setQuery(term)}
              >
                <History size={12} />
                <span>{term}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="rd-dw-recent-head">
          <span className="rd-dw-recent-label">
            {trimmedQuery ? `Results for "${trimmedQuery}"` : 'Directory Lookup'}
          </span>
          <span className="rd-dw-recent-count rd-dw-mono">
            {displayedMembers.length} {displayedMembers.length === 1 ? 'member' : 'members'}
          </span>
        </div>
      )}

      {validationError ? (
        <div
          className="rd-dw-modal-feedback is-error"
          role="alert"
          data-testid="dw-search-invalid"
        >
          {validationError}
        </div>
      ) : null}

      {loading ? (
        <div className="rd-dw-tx-list" aria-busy="true" data-testid="dw-search-loading">
          <div className="rd-dw-skeleton-row" />
          <div className="rd-dw-skeleton-row" />
          <div className="rd-dw-skeleton-row" />
        </div>
      ) : validationError ? null : error ? (
        <div
          className="rd-dw-inline-error"
          role="alert"
          data-testid="dw-search-error"
        >
          <span>{error}</span>
          <button
            type="button"
            className="rd-dw-retry-btn"
            onClick={() => {
              void onSearch({
                search: trimmedQuery || undefined,
                status: backendStatusFilter,
              });
            }}
            data-testid="dw-search-retry-btn"
          >
            Retry
          </button>
        </div>
      ) : displayedMembers.length === 0 ? (
        <CompactEmptyState
          icon={<SearchX size={24} />}
          title={
            trimmedQuery || preset !== 'ALL' || hasSearchedOnce
              ? 'No matching members found.'
              : 'Search RD GAME ZONE Members'
          }
          description={
            trimmedQuery || preset !== 'ALL'
              ? 'Try another Member ID, name, mobile number, or gamer username.'
              : 'Search by Member ID, full name, mobile number, or gamer username.'
          }
          actionLabel={trimmedQuery || preset !== 'ALL' ? 'Clear Filters' : 'Register Member'}
          onAction={() => {
            if (trimmedQuery || preset !== 'ALL') {
              setQuery('');
              setPreset('ALL');
            } else {
              onOpenRegistration();
            }
          }}
          testId="dw-search-empty"
        />
      ) : (
        <div className="rd-dw-search-results" data-testid="dw-search-results">
          {displayedMembers.map((member) => (
            <button
              key={member.id}
              type="button"
              className="rd-dw-search-row"
              data-testid={`dw-search-result-${member.memberCode}`}
              onClick={() => handleOpenMember(member)}
            >
              <div className="rd-dw-search-row-left">
                <MemberAvatar
                  name={member.fullName}
                  avatarUrl={member.avatarUrl}
                  size="md"
                  className={
                    member.status === 'ACTIVE' ? 'is-ring-warm' : 'is-ring-subtle'
                  }
                />
                <div className="rd-dw-search-row-copy">
                  <div className="rd-dw-search-row-title">
                    <span className="rd-dw-search-row-name">{member.fullName}</span>
                    <MemberStatusBadge status={member.status} />
                    {(member.sharedPhoneCardCount ?? 1) > 1 ? (
                      <span className="rd-dw-shared-phone-badge">
                        {member.sharedPhoneCardCount} cards on phone
                      </span>
                    ) : null}
                  </div>
                  <p className="rd-dw-search-row-sub rd-dw-mono">
                    {member.gamerUsername ? `@${member.gamerUsername} · ` : ''}
                    {formatMaskedMemberCard(member.cardLast4, member.memberCode)} · Exp{' '}
                    {formatMemberExpiry(member.expiresAtIso)}
                  </p>
                </div>
              </div>

              <div className="rd-dw-search-row-right">
                <span className="rd-dw-search-row-bal rd-dw-mono">
                  {formatWalletAmountWhole(member.balanceInr)}
                </span>
                <ArrowUpRight size={15} className="rd-dw-warm-arrow" />
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
