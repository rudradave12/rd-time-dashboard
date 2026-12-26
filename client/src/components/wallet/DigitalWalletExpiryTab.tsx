import { useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  RefreshCw,
  Search,
  ShieldAlert,
  Timer,
  X,
} from 'lucide-react';
import type {
  ReactivateWalletMemberInput,
  WalletExpiryQueueResponse,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletValidityMonths,
} from '@rd-dashboard/shared';
import {
  WALLET_VALIDITY_OPTIONS,
  computeTwoCalendarMonthGraceMeta,
  formatMemberExpiryFull,
  formatMemberExpiryShort,
  formatWalletAmountWhole,
  getIstExpiryTimelineMeta,
} from '../../utils/digitalWalletModel.ts';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

type ExpiryFilterMode = 'all' | 'expiring' | 'expired' | 'archived' | 'renewed';

interface DigitalWalletExpiryTabProps {
  readonly queue: WalletExpiryQueueResponse;
  readonly blockedMembers?: readonly WalletMemberPass[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly reactivatingMemberId: string | null;
  readonly focusedMemberId?: string | null;
  readonly onRetry: () => void;
  readonly onSelectMember: (member: WalletMemberPass) => void;
  readonly onReactivate: (input: ReactivateWalletMemberInput) => Promise<WalletMemberMutationResult>;
}

function getLiveIstClockHeader(): { readonly dateLabel: string; readonly timeLabel: string } {
  const now = new Date();
  const dateLabel = now.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timeLabel = now.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return { dateLabel, timeLabel };
}

export function DigitalWalletExpiryTab({
  queue,
  blockedMembers = [],
  loading,
  reactivatingMemberId,
  focusedMemberId,
  onSelectMember,
  onReactivate,
}: DigitalWalletExpiryTabProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<ExpiryFilterMode>('all');
  const [durationsByMember, setDurationsByMember] = useState<Record<string, WalletValidityMonths>>(
    {},
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [reactivationBanner, setReactivationBanner] = useState<string | null>(null);

  const getSelectedMonths = (memberId: string): WalletValidityMonths =>
    durationsByMember[memberId] ?? 3;

  const handleReactivate = async (memberId: string) => {
    setActionError(null);
    setReactivationBanner(null);
    const validityMonths = getSelectedMonths(memberId);
    try {
      const res = await onReactivate({
        memberId,
        validityMonths,
        reason: `Staff counter renewal (+${validityMonths} months)`,
      });
      setReactivationBanner(
        `${res.member.fullName} (${res.member.memberCode}) renewed through ${formatMemberExpiryFull(res.member.expiresAtIso)}. Expired balances are not restored on renewal. Current spendable balance: ${formatWalletAmountWhole(res.member.balanceInr)}.`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to renew membership.');
    }
  };

  const liveClock = getLiveIstClockHeader();
  const cleanSearch = searchQuery.trim().toLowerCase();

  const renewedItems = queue.renewedItems ?? [];
  const archivedItems = queue.archivedItems ?? [];
  const archivedCount = queue.archivedCount ?? archivedItems.length;
  const blockedCount = queue.blockedCount ?? 0;

  const matchesSearch = (item: WalletMemberPass) => {
    if (!cleanSearch) return true;
    return (
      item.fullName.toLowerCase().includes(cleanSearch) ||
      item.memberCode.toLowerCase().includes(cleanSearch) ||
      (item.phone || '').toLowerCase().includes(cleanSearch)
    );
  };

  const expiringList = queue.items.filter((m) => m.status === 'EXPIRING_SOON' && matchesSearch(m));
  const expiredList = queue.items.filter((m) => m.status === 'EXPIRED' && matchesSearch(m));
  const archivedList = archivedItems.filter(matchesSearch);
  const renewedList = renewedItems.filter(matchesSearch);

  const renderMemberTimelineRow = (member: WalletMemberPass) => {
    const timeline = getIstExpiryTimelineMeta(member);
    const graceMeta = computeTwoCalendarMonthGraceMeta(
      member.expiresAtIso,
      member.storedStatus ?? member.status,
    );
    const selectedMonths = getSelectedMonths(member.id);
    const isReactivating = reactivatingMemberId === member.id;
    const isFocused = focusedMemberId === member.id;
    const isBlocked = member.status === 'BLOCKED';
    const canRenew = !isBlocked;

    return (
      <article
        key={member.id}
        className="rd-dw-timeline-row"
        data-testid={`dw-expiry-card-${member.memberCode}`}
      >
        <div className="rd-dw-timeline-gutter">
          <span className={`rd-dw-timeline-date rd-dw-mono is-${timeline.tone}`}>
            {timeline.shortDate}
          </span>
          <span className="rd-dw-timeline-delta">{timeline.deltaLabel}</span>
        </div>

        <div
          className={`rd-dw-timeline-card is-${timeline.tone} ${isFocused ? 'is-highlighted' : ''}`}
        >
          <div className="rd-dw-timeline-card-head">
            <button
              type="button"
              className="rd-dw-timeline-id-btn"
              onClick={() => onSelectMember(member)}
            >
              <span className="rd-dw-mono">{member.memberCode}</span>
              <ArrowUpRight size={13} />
            </button>

            <div className="rd-dw-timeline-head-right">
              {graceMeta.isExpired && member.status !== 'ARCHIVED' ? (
                <span className="rd-dw-grace-chip">
                  {graceMeta.isArchived ? 'Archived' : `${graceMeta.graceDaysLeft}d grace`}
                </span>
              ) : null}
              <span className={`rd-dw-timeline-pill is-${timeline.tone}`}>
                {member.status === 'ARCHIVED' ? 'Archived' : timeline.statusPillText}
              </span>
              <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="xs" />
            </div>
          </div>

          <div className="rd-dw-timeline-card-mid">
            <button
              type="button"
              className="rd-dw-timeline-name-btn"
              onClick={() => onSelectMember(member)}
            >
              <strong>{member.fullName}</strong>
              <span>
                Bal {formatWalletAmountWhole(member.balanceInr)} · Exp{' '}
                {formatMemberExpiryShort(member.expiresAtIso)}
              </span>
            </button>
          </div>

          <div className="rd-dw-timeline-progress">
            <div className="rd-dw-timeline-progress-track">
              <div
                className={`rd-dw-timeline-progress-fill is-${timeline.tone}`}
                style={{ width: `${timeline.progressPercent}%` }}
              />
            </div>
            <span className="rd-dw-mono rd-dw-timeline-pct">
              {timeline.dayDelta <= 0 ? '0d left' : `${timeline.progressPercent}%`}
            </span>
          </div>

          {canRenew ? (
            <div className="rd-dw-expiry-controls">
              <div className="rd-dw-validity-pills rd-dw-validity-pills-compact">
                {WALLET_VALIDITY_OPTIONS.map((months) => (
                  <button
                    key={months}
                    type="button"
                    className={`rd-dw-validity-btn ${selectedMonths === months ? 'is-active' : ''}`}
                    onClick={() =>
                      setDurationsByMember((prev) => ({
                        ...prev,
                        [member.id]: months,
                      }))
                    }
                    disabled={isReactivating}
                  >
                    +{months}m
                  </button>
                ))}
              </div>

              <button
                type="button"
                data-testid={`dw-reactivate-btn-${member.memberCode}`}
                className="rd-dw-reactivate-btn"
                disabled={isReactivating}
                onClick={() => void handleReactivate(member.id)}
              >
                <RefreshCw size={14} className={isReactivating ? 'rd-dw-spin' : undefined} />
                <span>{isReactivating ? 'Renewing…' : 'Renew'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Membership Expiry Timeline"
      data-testid="dw-expiry-tab"
    >
      {/* Stitch Header Badge Row */}
      <div className="rd-dw-section-head">
        <div>
          <h2 className="rd-dw-section-title">Membership Expiry</h2>
          <p className="rd-dw-tab-sub">RD GAME ZONE · 2-Month IST Grace &amp; Archive</p>
        </div>
        <div className="rd-dw-due-badge" data-testid="dw-expiry-due-badge">
          <span className="rd-dw-due-dot" aria-hidden="true" />
          <span className="rd-dw-mono">{queue.totalCount} DUE</span>
        </div>
      </div>

      {/* ID & Name Search */}
      <div className="rd-dw-search-wrap">
        <Search size={16} className="rd-dw-search-icon" aria-hidden="true" />
        <input
          id="dw-expiry-search"
          type="text"
          inputMode="search"
          className="rd-dw-search-input"
          placeholder="Search Unique ID (RD-000001) or Name…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search expiring memberships"
        />
        {searchQuery ? (
          <button
            type="button"
            className="rd-dw-search-clear"
            aria-label="Clear expiry search"
            onClick={() => setSearchQuery('')}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>

      {/* Filter Chips (All | Expiring Soon | Expired | Archived | Renewed) */}
      <div className="rd-dw-filter-row" role="tablist" aria-label="Expiry Status Filter">
        {(
          [
            { id: 'all', label: `All (${queue.totalCount})` },
            { id: 'expiring', label: `Expiring Soon (${queue.expiringSoonCount})` },
            { id: 'expired', label: `Expired (${queue.expiredCount})` },
            { id: 'archived', label: `Archived (${archivedCount})` },
            { id: 'renewed', label: `Renewed (${queue.renewedCount ?? renewedItems.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filterMode === tab.id}
            data-testid={`dw-expiry-filter-${tab.id}`}
            className={`rd-dw-filter-btn ${filterMode === tab.id ? 'is-active' : ''}`}
            onClick={() => setFilterMode(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Compact Expiry Stats Strip (Today | Next 7d | Expired) */}
      <div className="rd-dw-members-stats-3col" data-testid="dw-expiry-stats-strip">
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Today</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono is-warm">
              {String(queue.todayCount ?? 0).padStart(2, '0')}
            </strong>
            <Timer size={15} className="rd-dw-warm-arrow" />
          </div>
        </div>
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Next 7d</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono">
              {String(queue.next7dCount ?? 0).padStart(2, '0')}
            </strong>
            <CalendarClock size={15} className="rd-dw-brand-arrow" />
          </div>
        </div>
        <div className="rd-dw-stat-card-dark">
          <span className="rd-dw-stat-card-label">Expired</span>
          <div className="rd-dw-stat-card-row">
            <strong className="rd-dw-stat-card-val rd-dw-mono is-danger">
              {String(queue.expiredCount ?? 0).padStart(2, '0')}
            </strong>
            <ShieldAlert size={15} className="rd-dw-danger-icon" />
          </div>
        </div>
      </div>

      {/* Stitch Live Date Header */}
      <div className="rd-dw-expiry-date-bar">
        <span>{liveClock.dateLabel}</span>
        <span className="rd-dw-mono rd-dw-warm-arrow">LIVE · {liveClock.timeLabel} IST</span>
      </div>

      {reactivationBanner ? (
        <div
          className="rd-dw-modal-feedback is-success rd-dw-feedback-flex"
          role="status"
          data-testid="dw-expiry-success"
        >
          <CheckCircle2 size={16} />
          <span>{reactivationBanner}</span>
        </div>
      ) : null}

      {actionError ? (
        <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-expiry-action-error">
          {actionError}
        </div>
      ) : null}

      {/* Always render section blocks independently of empty lists */}
      {loading ? (
        <div className="rd-dw-tx-list" aria-busy="true">
          <div className="rd-dw-skeleton-row" />
          <div className="rd-dw-skeleton-row" />
        </div>
      ) : (
        <>
          {/* Expiring Soon Section */}
          {(filterMode === 'all' || filterMode === 'expiring') ? (
            <div className="rd-dw-expiry-section-block" data-testid="dw-expiry-expiring-section">
              <div className="rd-dw-expiry-section-heading">
                <span>Expiring Soon</span>
                <span className="rd-dw-mono">{expiringList.length}</span>
              </div>
              {expiringList.length === 0 ? (
                <CompactEmptyState
                  icon={<CalendarClock size={20} />}
                  title="No memberships expiring soon."
                  description="Passes entering the 7-day renewal window appear here."
                  testId="dw-expiry-expiring-empty"
                />
              ) : (
                <div className="rd-dw-timeline-list" data-testid="dw-expiry-list">
                  {expiringList.map(renderMemberTimelineRow)}
                </div>
              )}
            </div>
          ) : null}

          {/* Expired Section (2-Month IST Grace Window) */}
          {(filterMode === 'all' || filterMode === 'expired') ? (
            <div className="rd-dw-expiry-section-block" data-testid="dw-expiry-expired-section">
              <div className="rd-dw-expiry-section-heading">
                <span>Expired (2-Month Grace Window)</span>
                <span className="rd-dw-mono">{expiredList.length}</span>
              </div>
              {expiredList.length === 0 ? (
                <CompactEmptyState
                  icon={<Timer size={20} />}
                  title="No expired memberships."
                  description="Expired passes still within the 2-calendar-month grace window appear here."
                  testId="dw-expiry-expired-empty"
                />
              ) : (
                <div className="rd-dw-timeline-list">{expiredList.map(renderMemberTimelineRow)}</div>
              )}
            </div>
          ) : null}

          {/* Archived Section */}
          {(filterMode === 'archived' || (filterMode === 'all' && archivedList.length > 0)) ? (
            <div className="rd-dw-expiry-section-block" data-testid="dw-expiry-archived-section">
              <div className="rd-dw-expiry-section-heading">
                <span>Archived (Post 2-Month Grace)</span>
                <span className="rd-dw-mono">{archivedList.length}</span>
              </div>
              {archivedList.length === 0 ? (
                <CompactEmptyState
                  icon={<Archive size={20} />}
                  title="No archived memberships."
                  description="Passes automatically transition to Archived after 2 calendar months past expiry."
                  testId="dw-expiry-archived-empty"
                />
              ) : (
                <div className="rd-dw-timeline-list">
                  {archivedList.map(renderMemberTimelineRow)}
                </div>
              )}
            </div>
          ) : null}

          {/* Renewed Section */}
          {filterMode === 'renewed' ? (
            <div className="rd-dw-expiry-section-block" data-testid="dw-expiry-renewed-section">
              <div className="rd-dw-expiry-section-heading">
                <span>Recently Renewed</span>
                <span className="rd-dw-mono">{renewedList.length}</span>
              </div>
              {renewedList.length === 0 ? (
                <CompactEmptyState
                  icon={<CheckCircle2 size={20} />}
                  title="No recently renewed passes."
                  description="Passes renewed in the past 14 days appear here."
                  testId="dw-expiry-renewed-empty"
                />
              ) : (
                <div className="rd-dw-timeline-list">
                  {renewedList.map(renderMemberTimelineRow)}
                </div>
              )}
            </div>
          ) : null}
        </>
      )}

      {/* Blocked Accounts Handled Separately */}
      {blockedCount > 0 || blockedMembers.length > 0 ? (
        <div className="rd-dw-blocked-section" data-testid="dw-expiry-blocked-section">
          <div className="rd-dw-blocked-banner">
            <ShieldAlert size={16} />
            <span>
              {Math.max(blockedCount, blockedMembers.length)} blocked account(s) are held separately
              and excluded from renewal until unblocked.
            </span>
          </div>
        </div>
      ) : null}
    </section>
  );
}
