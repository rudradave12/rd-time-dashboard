import { useState, useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Plus,
} from 'lucide-react';
import {
  BookingRecord,
  DashboardSummary,
  GameSession,
  PosFinancialsReport,
  SOCKET_EVENTS,
} from '@rd-dashboard/shared';
import { SummaryCards } from '../dashboard/SummaryCards.tsx';
import { DashboardLiveOperations } from '../dashboard/DashboardLiveOperations.tsx';
import { DashboardUpcomingPreview } from '../dashboard/DashboardUpcomingPreview.tsx';
import { useDashboardSummary } from '../../hooks/useDashboardSummary.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import { fetchConflictsApi } from '../../services/api.ts';
import { fetchPosFinancials } from '../../services/posApi.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { getSocket } from '../../services/socket.ts';
import type { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { canRoleAccessRoute, type FullAppRoute } from '../../utils/navigationModel.ts';
import { isShopClosed } from '../../utils/timeFormat.ts';
import {
  computeFloorAvailabilitySummary,
  countHomeSessionFilters,
  extractGreetingFirstName,
  formatInrCompact,
  getTimeOfDayGreeting,
} from '../../utils/dashboardModel.ts';
import { CircularProgressRing } from '../common/RdIllustrations.tsx';

interface DashboardViewProps {
  systemStatus: SystemStatusState;
  onNavigate: (view: FullAppRoute, entityId?: string) => void;
  onOpenBooking?: (stationId?: string) => void;
  previewUser?: PreviewUserSeed;
  /** Optional preview overrides so /prototype renders the exact production DashboardView */
  previewData?: {
    summary: DashboardSummary;
    sessions: GameSession[];
    bookings: BookingRecord[];
    financials: PosFinancialsReport | null;
    conflictsCount?: number;
    now?: number;
  };
}

export function DashboardView({ onNavigate, previewData, previewUser }: DashboardViewProps) {
  const isPreview = Boolean(previewData);
  const { role, isAdmin, permissions } = useVerifiedAccountRole();
  const canViewFinancials = isPreview || isAdmin;
  const canViewConflicts = isPreview || isAdmin;
  const canStartNewSession = isPreview || canRoleAccessRoute(role, 'new-session', permissions);
  const canViewSessions = isPreview || canRoleAccessRoute(role, 'sessions', permissions);
  const canViewLiveFloor = isPreview || canRoleAccessRoute(role, 'availability', permissions);
  const canOperateBookings = isPreview || canRoleAccessRoute(role, 'bookings', permissions);
  const canCreateBooking = isPreview || canRoleAccessRoute(role, 'new-booking', permissions);
  const { profile } = useStaffProfile(previewUser);
  const liveSummary = useDashboardSummary({ disabled: isPreview });
  const liveSessions = useLiveSessions({ enableClockTick: !isPreview, disabled: isPreview });
  const liveBookings = useBookings({ disabled: isPreview || !canOperateBookings });

  const summary = previewData ? previewData.summary : liveSummary.summary;
  const sessions = previewData ? previewData.sessions : liveSessions.sessions;
  const now = previewData ? (previewData.now ?? Date.now()) : liveSessions.now;
  const upcomingBookings = previewData ? previewData.bookings : liveBookings.upcomingBookings;

  const [conflictsCount, setConflictsCount] = useState<number>(previewData?.conflictsCount ?? 0);
  const [todayFinancials, setTodayFinancials] = useState<PosFinancialsReport | null>(
    previewData ? previewData.financials : null,
  );

  useEffect(() => {
    if (isPreview) return;
    let active = true;

    const loadConflicts = async () => {
      if (!canViewConflicts) {
        if (active) setConflictsCount(0);
        return;
      }
      try {
        const list = await fetchConflictsApi();
        if (active) setConflictsCount(list.length);
      } catch {
        // Keep current count on transient failure
      }
    };

    const loadFinancials = async () => {
      if (!canViewFinancials) {
        if (active) setTodayFinancials(null);
        return;
      }
      try {
        const report = await fetchPosFinancials({ dateRange: 'today' });
        if (active) setTodayFinancials(report);
      } catch {
        if (active) setTodayFinancials(null);
      }
    };

    if (canViewConflicts) {
      void loadConflicts();
    } else {
      setConflictsCount(0);
    }
    if (canViewFinancials) {
      void loadFinancials();
    } else {
      setTodayFinancials(null);
    }

    const socket = getSocket();
    const handleConflictsSync = (list: unknown) => {
      if (!canViewConflicts) return;
      if (Array.isArray(list)) {
        setConflictsCount(list.length);
      } else {
        void loadConflicts();
      }
    };

    if (canViewConflicts) {
      socket.on(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
      socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, loadConflicts);
      socket.on(SOCKET_EVENTS.SESSIONS_SYNC, loadConflicts);
    }
    if (canViewFinancials) {
      socket.on(SOCKET_EVENTS.SESSION_ENDED, loadFinancials);
    }

    return () => {
      active = false;
      if (canViewConflicts) {
        socket.off(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
        socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, loadConflicts);
        socket.off(SOCKET_EVENTS.SESSIONS_SYNC, loadConflicts);
      }
      if (canViewFinancials) {
        socket.off(SOCKET_EVENTS.SESSION_ENDED, loadFinancials);
      }
    };
  }, [isPreview, canViewFinancials, canViewConflicts]);

  const shopClosed = isShopClosed(now) && !isPreview;
  const greetingPrefix = useMemo(() => getTimeOfDayGreeting(now), [now]);
  const staffFirstName = useMemo(
    () => extractGreetingFirstName(profile.displayName),
    [profile.displayName],
  );

  const todayDateLabel = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }).format(new Date(now));
    } catch {
      return 'Today';
    }
  }, [now]);

  const filterCounts = useMemo(() => countHomeSessionFilters(sessions, now), [sessions, now]);
  const floorSummary = useMemo(
    () =>
      computeFloorAvailabilitySummary(
        sessions,
        summary.totalSetupsCount || 16,
        summary.availableSetupsCount,
      ),
    [sessions, summary.totalSetupsCount, summary.availableSetupsCount],
  );

  return (
    <div className="dashboard-content rd-hd-page">
      {/* 1. Compact Overview Section (Greeting + Date + 2-3 Essential Operational KPIs) */}
      <section className="rd-hd-overview" aria-label="Home overview">
        <div className="rd-hd-overview-head">
          <div className="rd-hd-greeting-copy">
            <h1 className="rd-hd-greeting-title">
              {greetingPrefix}, {staffFirstName}
            </h1>
            <p className="rd-hd-greeting-sub">
              {todayDateLabel} · {shopClosed ? 'Lounge closed · Opens 10:00 AM' : 'RD Game Zone · Open until 11:30 PM'}
            </p>
          </div>

          {!shopClosed && canStartNewSession && (
            <button
              id="btn-home-new-session"
              type="button"
              className="rd-hd-overview-cta"
              onClick={() => onNavigate('new-session')}
            >
              <Plus size={16} strokeWidth={2.5} />
              <span>New Session</span>
            </button>
          )}
        </div>

        <SummaryCards
          summary={summary}
          attentionCount={filterCounts.attention}
          conflictsCount={canViewConflicts ? conflictsCount : 0}
          onNavigate={(view) => onNavigate(view)}
          canNavigateSessions={canViewSessions}
          canNavigateAvailability={canViewLiveFloor}
        />
      </section>

      {/* Conditional Conflict Strip (Admin only when real booking conflicts exist) */}
      {canViewConflicts && conflictsCount > 0 && (
        <button
          type="button"
          className="rd-hd-conflict-strip"
          onClick={() => onNavigate('conflicts')}
        >
          <span className="rd-hd-conflict-icon" aria-hidden="true">
            <AlertTriangle size={17} />
          </span>
          <span className="rd-hd-conflict-text">
            <strong>
              {conflictsCount} booking {conflictsCount === 1 ? 'conflict' : 'conflicts'}
            </strong>{' '}
            need resolution
          </span>
          <ArrowRight size={15} className="rd-hd-conflict-arrow" aria-hidden="true" />
        </button>
      )}

      {/* 2. Primary Workspace: Live Operations First, Secondary Floor & Bookings Alongside/Below */}
      <div className="rd-hd-main-grid">
        {/* Highest Priority: Active Running Sessions with Large Readable Timers */}
        <div className="rd-hd-primary-col">
          <DashboardLiveOperations
            sessions={sessions}
            now={now}
            loading={!isPreview && liveSessions.loading}
            error={!isPreview ? liveSessions.error : null}
            onRetry={!isPreview ? () => void liveSessions.refreshSessions() : undefined}
            onNavigateToSessions={(sessionId) => {
              if (!canViewSessions) return;
              if (sessionId) {
                onNavigate('session-detail', sessionId);
              } else {
                onNavigate('sessions');
              }
            }}
            onStartSession={canStartNewSession ? () => onNavigate('new-session') : undefined}
          />
        </div>

        {/* Secondary Column: Compact Setup Availability, Conditional Bookings & Subtle Analytics Link */}
        <div className="rd-hd-secondary-col">
          {/* Gaming Setup Availability */}
          <section className="rd-hd-panel" aria-labelledby="rd-hd-avail-heading">
            <div className="rd-hd-section-head">
              <div>
                <h2 id="rd-hd-avail-heading" className="rd-hd-section-title">
                  Gaming Setup Availability
                </h2>
                <p className="rd-hd-section-sub tabular-nums">
                  {floorSummary.occupied} occupied · {floorSummary.available} available of{' '}
                  {floorSummary.total}
                </p>
              </div>
              {canViewLiveFloor && (
                <button
                  type="button"
                  className="rd-hd-text-link"
                  onClick={() => onNavigate('availability')}
                >
                  <span>Open Floor</span>
                  <ArrowRight size={15} />
                </button>
              )}
            </div>

            <div className="rd-hd-avail-card">
              <div className="rd-hd-avail-ring-col">
                <CircularProgressRing
                  percent={floorSummary.utilizationPct}
                  size={78}
                  strokeWidth={7}
                  color={floorSummary.utilizationPct >= 85 ? '#BA1A1A' : '#F16B36'}
                  centerTop={`${floorSummary.utilizationPct}%`}
                  centerBottom={`${floorSummary.occupied}/${floorSummary.total}`}
                />
              </div>

              <div className="rd-hd-zone-list">
                {floorSummary.zones.map((zone) => (
                  <div key={zone.id} className="rd-hd-zone-row">
                    <div className="rd-hd-zone-head">
                      <span className="rd-hd-zone-name">{zone.label}</span>
                      <span className="rd-hd-zone-ratio tabular-nums">
                        <strong>{zone.active}</strong>/{zone.total} · {zone.available} free
                      </span>
                    </div>
                    <div className="rd-hd-zone-track" aria-hidden="true">
                      <span
                        className="rd-hd-zone-fill"
                        style={{ width: `${zone.utilizationPct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Upcoming Bookings (compact preview or No Permission strip for locked Staff) */}
          {canOperateBookings ? (
            <DashboardUpcomingPreview
              bookings={upcomingBookings}
              onNavigateToBookings={() => onNavigate('bookings')}
              onNewBooking={canCreateBooking ? () => onNavigate('new-booking') : undefined}
            />
          ) : (
            <section className="rd-hd-panel" data-testid="dashboard-bookings-no-permission">
              <div className="rd-hd-section-head">
                <div>
                  <h2 className="rd-hd-section-title">Upcoming Bookings</h2>
                  <p className="rd-hd-section-sub">No Permission</p>
                </div>
              </div>
            </section>
          )}

          {/* Compact Subtle Revenue Link (Admin only — detailed analytics stays in Business Analytics & POS) */}
          {canViewFinancials && todayFinancials && todayFinancials.billCount > 0 && (
            <button
              type="button"
              className="rd-hd-revenue-strip"
              onClick={() => onNavigate('analytics')}
              aria-label={`Today's billed total ${formatInrCompact(todayFinancials.totalBilledSalesInr)} across ${todayFinancials.billCount} bills. Open Business Analytics`}
            >
              <span className="rd-hd-rev-strip-icon" aria-hidden="true">
                <BarChart3 size={17} />
              </span>
              <div className="rd-hd-rev-strip-copy">
                <span className="rd-hd-rev-strip-label">Today&apos;s Counter</span>
                <strong className="rd-hd-rev-strip-val tabular-nums">
                  {formatInrCompact(todayFinancials.totalBilledSalesInr)}
                  <small>
                    {' '}
                    · {todayFinancials.billCount} {todayFinancials.billCount === 1 ? 'bill' : 'bills'}
                  </small>
                </strong>
              </div>
              <span className="rd-hd-rev-strip-link">
                <span>Analytics</span>
                <ArrowRight size={14} />
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
