import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
import {
  BookingRecord,
  GameSession,
  PhysicalStationInfo,
  SOCKET_EVENTS,
} from '@rd-dashboard/shared';
import {
  fetchActiveSessions,
  fetchSetupsList,
  fetchUpcomingBookings,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { SETUP_CAPACITY_REGISTRY } from '../../utils/availabilityEngine.ts';
import { isShopClosed } from '../../utils/timeFormat.ts';
import {
  type LiveSetupMetricRow,
  type LiveSetupCardInfo,
  evaluateLiveSetupCard,
} from '../../utils/liveSetupCard.ts';
import {
  LIVE_AVAILABILITY_CATEGORY_TABS,
  STITCH_CATEGORY_GROUP_ORDER,
  buildLiveAvailabilityTicket,
  computeLiveAvailabilitySummary,
  formatStitchGroupMeta,
  groupTicketsByCategory,
  type LiveAvailabilityTicketModel,
} from '../../utils/liveAvailabilityTicketModel.ts';
import type { NewSessionCategoryId } from '../../utils/newSessionGroupsModel.ts';
import { FloorOverview } from '../availability/FloorOverview.tsx';
import {
  StationCategoryFilters,
  type StationCategoryFilterOption,
} from '../availability/StationCategoryFilters.tsx';
import { StationTicketCard } from '../availability/StationTicketCard.tsx';
import '../../styles/live-availability-stitch.css';

export {
  type LiveSetupMetricRow,
  type LiveSetupCardInfo,
  evaluateLiveSetupCard,
};

export interface LiveAvailabilityPreviewData {
  sessions: GameSession[];
  bookings: BookingRecord[];
  nowMs: number;
  stations?: PhysicalStationInfo[];
  onRefresh?: () => void;
}

interface LiveAvailabilityViewProps {
  onNavigate?: (view: string, prefill?: any) => void;
  previewData?: LiveAvailabilityPreviewData;
}

function getGroupDotClass(categoryId: NewSessionCategoryId): string {
  switch (categoryId) {
    case '65_ps5':
      return 'is-65-ps5';
    case '50_ps5':
      return 'is-50-ps5';
    case '50_ps4':
      return 'is-50-ps4';
    case '32_ps4':
      return 'is-32-ps4';
    case 'pc_pro':
      return 'is-pc-pro';
    default:
      return 'is-pc-reg';
  }
}

export const LiveAvailabilityView: React.FC<LiveAvailabilityViewProps> = ({
  onNavigate,
  previewData,
}) => {
  const [sessions, setSessions] = useState<GameSession[]>(previewData?.sessions || []);
  const [bookings, setBookings] = useState<BookingRecord[]>(previewData?.bookings || []);
  const [stations, setStations] = useState<PhysicalStationInfo[]>(previewData?.stations || []);
  const [, setLoading] = useState<boolean>(!previewData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeCategory, setActiveCategory] = useState<'ALL' | NewSessionCategoryId>('ALL');
  const [nowMs, setNowMs] = useState<number>(previewData?.nowMs ?? Date.now());

  // Live 1-second clock tick in production (preview receives live ticking nowMs)
  useEffect(() => {
    if (previewData) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [previewData]);

  // Load live data from source of truth (never blocks on optional setups metadata)
  const loadData = useCallback(
    async (isSilent = false) => {
      if (previewData) {
        setRefreshing(true);
        try {
          previewData.onRefresh?.();
        } finally {
          setTimeout(() => setRefreshing(false), 260);
        }
        return;
      }

      if (!isSilent) setLoading(true);
      else setRefreshing(true);

      try {
        const [sessionList, bookingList, setupList] = await Promise.all([
          fetchActiveSessions(),
          fetchUpcomingBookings(),
          fetchSetupsList().catch(() => [] as PhysicalStationInfo[]),
        ]);
        setSessions(sessionList || []);
        setBookings(bookingList || []);
        if (setupList && setupList.length > 0) {
          setStations(setupList);
        }
      } catch (err) {
        console.error('Failed to load availability data:', err);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [previewData],
  );

  // Supabase Realtime synchronization (production only)
  useEffect(() => {
    if (previewData) return;

    void loadData();

    const socket = getSocket();
    const handleSync = () => void loadData(true);

    socket.on(SOCKET_EVENTS.SESSION_STARTED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.CONNECT, handleSync);

    return () => {
      socket.off(SOCKET_EVENTS.SESSION_STARTED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CREATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_UPDATED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.CONNECT, handleSync);
    };
  }, [loadData, previewData]);

  const effectiveSessions = previewData ? previewData.sessions : sessions;
  const effectiveBookings = previewData ? previewData.bookings : bookings;
  const effectiveStations = previewData ? previewData.stations || [] : stations;
  const effectiveNowMs = previewData ? previewData.nowMs : nowMs;

  const stationMetaById = useMemo(() => {
    const map: Record<string, PhysicalStationInfo> = {};
    for (const s of effectiveStations) {
      map[s.id] = s;
    }
    return map;
  }, [effectiveStations]);

  // Evaluate all 16 authoritative physical setups
  const allSetups = useMemo(() => Object.values(SETUP_CAPACITY_REGISTRY), []);

  const tickets = useMemo(() => {
    return allSetups.map((setup) =>
      buildLiveAvailabilityTicket(
        setup.id,
        effectiveSessions,
        effectiveBookings,
        effectiveNowMs,
        stationMetaById[setup.id],
      ),
    );
  }, [allSetups, effectiveSessions, effectiveBookings, effectiveNowMs, stationMetaById]);

  const closed = isShopClosed(effectiveNowMs);
  const summary = useMemo(
    () => computeLiveAvailabilitySummary(tickets, closed),
    [tickets, closed],
  );

  // Authoritative 6 categories ordered for display per approved Stitch layout
  const allGroups = useMemo(() => groupTicketsByCategory(tickets), [tickets]);

  const stitchOrderedGroups = useMemo(() => {
    const byId = new Map(allGroups.map((g) => [g.categoryId, g]));
    return STITCH_CATEGORY_GROUP_ORDER.map((id) => byId.get(id)).filter(
      (g): g is NonNullable<typeof g> => Boolean(g),
    );
  }, [allGroups]);

  const visibleGroups = useMemo(() => {
    if (activeCategory === 'ALL') return stitchOrderedGroups;
    return stitchOrderedGroups.filter((g) => g.categoryId === activeCategory);
  }, [stitchOrderedGroups, activeCategory]);

  // Filter pill order from approved Stitch design: All, 32-inch PS4, 50-inch PS4, 50-inch PS5, 65-inch PS5, Regular PC, Pro PC
  const filterOptions = useMemo<StationCategoryFilterOption[]>(() => {
    return LIVE_AVAILABILITY_CATEGORY_TABS.map((tab) => ({
      id: tab.id,
      label: tab.id === 'ALL' ? 'All' : tab.label,
      count:
        tab.id === 'ALL'
          ? tickets.length
          : allGroups.find((g) => g.categoryId === tab.id)?.totalCount ?? 0,
    }));
  }, [tickets.length, allGroups]);

  // Contextual existing navigation actions only
  const handleTicketAction = useCallback(
    (ticket: LiveAvailabilityTicketModel) => {
      if (!onNavigate) return;
      if (ticket.actionKind === 'start-session') {
        onNavigate('new-session', { stationId: ticket.stationId });
        return;
      }
      if (ticket.actionKind === 'view-session' && ticket.activeSessionId) {
        onNavigate('session-detail', ticket.activeSessionId);
        return;
      }
      if (ticket.actionKind === 'view-booking' && ticket.upcomingBookingId) {
        onNavigate('booking-detail', ticket.upcomingBookingId);
      }
    },
    [onNavigate],
  );

  return (
    <div className="rd-stitch-la" data-testid="live-availability-view">
      {/* Glossy Floor Overview + Occupancy Indicator */}
      <FloorOverview
        summary={summary}
        refreshing={refreshing}
        onRefresh={() => void loadData(true)}
      />

      {summary.isClosed && (
        <div className="rd-stitch-closed-banner" role="status">
          <Lock size={16} aria-hidden="true" />
          <span>Lounge is currently closed. Stations reopen at 10:00 AM IST.</span>
        </div>
      )}

      {/* Horizontal Category Filter Pills */}
      <StationCategoryFilters
        options={filterOptions}
        activeCategory={activeCategory}
        onSelect={setActiveCategory}
      />

      {/* Station Ticket Card Groups (16 Physical Stations) */}
      <div className="rd-stitch-groups" data-testid="la-category-groups">
        {visibleGroups.map((group) => (
          <section
            key={group.categoryId}
            className="rd-stitch-group"
            data-group={group.categoryId}
            data-testid={`la-group-${group.categoryId}`}
            aria-label={`${group.heading} stations`}
          >
            <div className="rd-stitch-group-head">
              <div className="rd-stitch-group-lead">
                <span
                  className={`rd-stitch-group-dot ${getGroupDotClass(group.categoryId)}`}
                  aria-hidden="true"
                />
                <h2 className="rd-stitch-group-title">{group.heading}</h2>
              </div>
              <span className="rd-stitch-group-meta tabular-nums">
                {formatStitchGroupMeta(group.totalCount, group.tickets[0]?.maxPlayers ?? 1)}
              </span>
            </div>

            <div className="rd-stitch-ticket-grid">
              {group.tickets.map((ticket) => (
                <StationTicketCard
                  key={ticket.stationId}
                  ticket={ticket}
                  onAction={onNavigate ? handleTicketAction : undefined}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
