import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import {
  SOCKET_EVENTS,
  type BookingRecord,
  type GameSession,
  type PhysicalStationInfo,
} from '@rd-dashboard/shared';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import {
  fetchAllBookings,
  fetchSetupsList,
  pauseSessionApi,
  resumeSessionApi,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import {
  buildOperationsBoardSnapshot,
  type OperationsBoardMode,
  type OperationsBookingPrefill,
  type OperationsQuickAction,
} from '../../utils/operationsBoardModel.ts';
import type { NewSessionCategoryId } from '../../utils/newSessionGroupsModel.ts';
import { isShopClosed } from '../../utils/timeFormat.ts';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';
import { OperationsStationCard } from '../operations/OperationsStationCard.tsx';
import {
  SetupTimelineDetailView,
  type SetupSessionOverviewAction,
} from '../operations/SetupTimelineDetailView.tsx';
import { ExtendModal } from '../session/ExtendModal.tsx';
import { PlayerChangeModal } from '../session/PlayerChangeModal.tsx';
import { EndConfirmModal, type FinalizedBillOutcome } from '../session/EndConfirmModal.tsx';
import { EditStartTimeModal } from '../session/EditStartTimeModal.tsx';
import { TransferModal } from '../session/TransferModal.tsx';
import { SessionCompletionToast } from '../session/SessionCompletionToast.tsx';
import '../../styles/operations-board-stitch.css';

export interface OperationsBoardPreviewData {
  sessions: GameSession[];
  bookings: BookingRecord[];
  stations?: PhysicalStationInfo[];
  nowMs: number;
  onRefresh?: () => void;
  onTogglePause?: (sessionId: string) => void;
  onSessionAction?: (action: SetupSessionOverviewAction, session: GameSession) => void;
  onPreviewStartSession?: (payload: {
    stationId: string;
    stationName: string;
    playerCount: number;
    customerName: string;
    customerPhone: string;
    durationMinutes: number;
  }) => { session: GameSession; tokenDisplay?: string };
  onPreviewReserveSlot?: (payload: {
    stationId: string;
    stationName: string;
    setupTypeId: string;
    playerCount: number;
    customerName: string;
    customerPhone: string;
    scheduledStartTime: string;
    durationMinutes: number;
  }) => { booking: BookingRecord; tokenDisplay?: string };
}

export interface OperationsBoardViewProps {
  onNavigate?: (view: string, entityOrPrefill?: any) => void;
  onOpenNewSession?: (stationId?: string) => void;
  onOpenNewBooking?: (prefill: OperationsBookingPrefill) => void;
  onSessionChanged?: () => void;
  onSessionBillFinalized?: (outcome: FinalizedBillOutcome) => void;
  onDetailOpenChange?: (isOpen: boolean) => void;
  previewData?: OperationsBoardPreviewData;
}

export function OperationsBoardView({
  onNavigate,
  onOpenNewSession,
  onOpenNewBooking,
  onSessionChanged,
  onSessionBillFinalized,
  onDetailOpenChange,
  previewData,
}: OperationsBoardViewProps = {}) {
  const isPreview = Boolean(previewData);
  const live = useLiveSessions({ enableClockTick: !isPreview, disabled: isPreview });

  const [bookings, setBookings] = useState<BookingRecord[]>(previewData?.bookings ?? []);
  const [stations, setStations] = useState<PhysicalStationInfo[]>(previewData?.stations ?? []);
  const [loadingBoard, setLoadingBoard] = useState<boolean>(!isPreview);
  const [pauseLoading, setPauseLoading] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<'ALL' | NewSessionCategoryId>('ALL');
  const [modeOverride, setModeOverride] = useState<OperationsBoardMode | null>(null);
  const [timelineStationId, setTimelineStationId] = useState<string | null>(null);

  // Operational modals directly accessible from Screen 2 (Setup Details)
  const [extendSession, setExtendSession] = useState<GameSession | null>(null);
  const [playerSession, setPlayerSession] = useState<GameSession | null>(null);
  const [editStartSession, setEditStartSession] = useState<GameSession | null>(null);
  const [transferSession, setTransferSession] = useState<GameSession | null>(null);
  const [endConfirmSession, setEndConfirmSession] = useState<GameSession | null>(null);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);

  const loadBoardData = useCallback(async () => {
    if (previewData) {
      previewData.onRefresh?.();
      return;
    }
    try {
      setLoadingBoard(true);
      const [bookingList, setupList] = await Promise.all([
        fetchAllBookings(),
        fetchSetupsList().catch(() => [] as PhysicalStationInfo[]),
      ]);
      setBookings(bookingList || []);
      if (setupList && setupList.length > 0) {
        setStations(setupList);
      }
    } catch (error) {
      console.error('Failed to load Operations Board data:', error);
    } finally {
      setLoadingBoard(false);
    }
  }, [previewData]);

  useEffect(() => {
    if (previewData) return;

    void loadBoardData();
    const socket = getSocket();
    const handleSync = () => void loadBoardData();
    const events = [
      SOCKET_EVENTS.BOOKINGS_SYNC,
      SOCKET_EVENTS.BOOKING_CREATED,
      SOCKET_EVENTS.BOOKING_UPDATED,
      SOCKET_EVENTS.BOOKING_RESCHEDULED,
      SOCKET_EVENTS.BOOKING_CANCELLED,
      SOCKET_EVENTS.BOOKING_STARTED,
      SOCKET_EVENTS.SESSIONS_SYNC,
      SOCKET_EVENTS.CONNECT,
    ];
    events.forEach((event) => socket.on(event, handleSync));
    return () => {
      events.forEach((event) => socket.off(event, handleSync));
    };
  }, [isPreview, loadBoardData, previewData]);

  const effectiveSessions = previewData ? previewData.sessions : live.sessions;
  const effectiveBookings = previewData ? previewData.bookings : bookings;
  const effectiveStations = previewData ? previewData.stations ?? [] : stations;
  const effectiveNowMs = previewData ? previewData.nowMs : live.now;

  const stationMetaById = useMemo(() => {
    const map: Record<string, PhysicalStationInfo> = {};
    for (const st of effectiveStations) {
      map[st.id] = st;
    }
    return map;
  }, [effectiveStations]);

  const effectiveMode: OperationsBoardMode =
    modeOverride ?? (isShopClosed(effectiveNowMs) ? 'before-open' : 'live');

  const snapshot = useMemo(
    () =>
      buildOperationsBoardSnapshot({
        sessions: effectiveSessions,
        bookings: effectiveBookings,
        stationMetaById,
        nowMs: effectiveNowMs,
        boardMode: effectiveMode,
        activeCategory,
      }),
    [effectiveSessions, effectiveBookings, stationMetaById, effectiveNowMs, effectiveMode, activeCategory],
  );

  const timelineStation = useMemo(
    () =>
      timelineStationId
        ? snapshot.stations.find((s) => s.stationId === timelineStationId) ?? null
        : null,
    [snapshot.stations, timelineStationId],
  );

  // Let layout shell suppress global MobileNavigation while Screen 2's dedicated bottom bar is visible
  useEffect(() => {
    onDetailOpenChange?.(Boolean(timelineStation));
    return () => {
      onDetailOpenChange?.(false);
    };
  }, [onDetailOpenChange, timelineStation]);

  const handleTogglePause = useCallback(
    async (sessionId: string, isCurrentlyPaused: boolean) => {
      if (previewData?.onTogglePause) {
        previewData.onTogglePause(sessionId);
        return;
      }
      setPauseLoading(true);
      setActionError(null);
      try {
        if (isCurrentlyPaused) {
          await resumeSessionApi(sessionId);
        } else {
          await pauseSessionApi(sessionId);
        }
        await live.refreshSessions();
        onSessionChanged?.();
      } catch (err: any) {
        setActionError(err?.message || 'Unable to update session pause state.');
      } finally {
        setPauseLoading(false);
      }
    },
    [live, onSessionChanged, previewData],
  );

  const handleSessionAction = useCallback(
    (action: SetupSessionOverviewAction, session: GameSession) => {
      if (action === 'pause' || action === 'resume') {
        void handleTogglePause(session.id, action === 'resume');
        return;
      }

      if (previewData?.onSessionAction) {
        previewData.onSessionAction(action, session);
        return;
      }

      if (action === 'food') {
        onNavigate?.('session-food', session.id);
        return;
      }
      if (action === 'extend') {
        setExtendSession(session);
        return;
      }
      if (action === 'players') {
        setPlayerSession(session);
        return;
      }
      if (action === 'transfer') {
        setTransferSession(session);
        return;
      }
      if (action === 'edit-time') {
        setEditStartSession(session);
        return;
      }
      if (action === 'end') {
        setEndConfirmSession(session);
      }
    },
    [handleTogglePause, onNavigate, previewData],
  );

  const handleExecuteAction = useCallback(
    (action: OperationsQuickAction) => {
      if (action.kind === 'view-session' && action.sessionId) {
        onNavigate?.('session-detail', action.sessionId);
        return;
      }

      if (action.kind === 'start-session') {
        if (onOpenNewSession) {
          onOpenNewSession(action.stationId);
        } else {
          onNavigate?.('new-session', { stationId: action.stationId });
        }
        return;
      }

      if (action.kind === 'book-slot') {
        if (action.prefill) {
          if (onOpenNewBooking) {
            onOpenNewBooking(action.prefill);
          } else {
            onNavigate?.('new-booking', action.prefill);
          }
        } else if (action.bookingId) {
          onNavigate?.('booking-detail', action.bookingId);
        } else {
          onNavigate?.('new-booking', { stationId: action.stationId });
        }
      }
    },
    [onNavigate, onOpenNewBooking, onOpenNewSession],
  );

  const { summary } = snapshot;
  const isBeforeOpenView = summary.effectiveMode === 'before-open';

  return (
    <>
      {timelineStation ? (
        /* Screen 2: Setup Timeline Details + Transferred Overview Controls + Dedicated Bottom Bar */
        <SetupTimelineDetailView
          station={timelineStation}
          allStations={snapshot.stations}
          isPauseLoading={pauseLoading}
          onBackToBoard={() => setTimelineStationId(null)}
          onNavigateHome={() => {
            setTimelineStationId(null);
            onNavigate?.('dashboard');
          }}
          onSelectStation={(stId) => setTimelineStationId(stId)}
          onExecuteAction={handleExecuteAction}
          onOpenBookingDetail={(bookingId) => onNavigate?.('booking-detail', bookingId)}
          onSessionAction={handleSessionAction}
        />
      ) : (
        /* Screen 1: Operations Board (direct tap opens Setup Details without intermediate short modal) */
        <div className="rd-ops-board" data-testid="operations-board-view">
          <header className="rd-ops-header">
            <div className="rd-ops-topbar">
              <div className="rd-ops-mode-pills" role="tablist" aria-label="Floor status view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isBeforeOpenView}
                  className={`rd-ops-mode-pill ${!isBeforeOpenView ? 'is-active' : ''}`}
                  onClick={() => setModeOverride('live')}
                >
                  Live Now
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isBeforeOpenView}
                  className={`rd-ops-mode-pill ${isBeforeOpenView ? 'is-active' : ''}`}
                  onClick={() => setModeOverride('before-open')}
                >
                  Before Open
                </button>
              </div>

              <div className="rd-ops-top-actions">
                <button
                  type="button"
                  className="rd-ops-circle-btn"
                  aria-label="Refresh operations board"
                  title="Refresh Operations Board"
                  onClick={() => {
                    if (!isPreview) void live.refreshSessions();
                    void loadBoardData();
                  }}
                >
                  <RefreshCw size={17} className={loadingBoard ? 'animate-spin' : ''} />
                </button>
                <button
                  type="button"
                  className="rd-ops-circle-btn is-primary"
                  aria-label="Start new session"
                  title="Start New Session"
                  onClick={() => {
                    if (onOpenNewSession) onOpenNewSession();
                    else onNavigate?.('new-session');
                  }}
                >
                  <Plus size={20} strokeWidth={2.5} />
                </button>
              </div>
            </div>

            {actionError && (
              <div
                role="alert"
                style={{
                  background: '#FFDAD6',
                  color: '#BA1A1A',
                  padding: '8px 12px',
                  borderRadius: 12,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {actionError}
              </div>
            )}

            <div className="rd-ops-hero-grid">
              <div className="rd-ops-hero-left">
                <span className="rd-ops-hero-kicker">
                  {summary.weekdayLabel} · RD Game Zone
                </span>
                <span className="rd-ops-hero-date">{summary.dateNumeric}</span>
                <span className="rd-ops-hero-month">{summary.monthUpper}</span>
              </div>

              <div className="rd-ops-hero-right">
                <div>
                  <div className="rd-ops-stat-line">
                    <span className="rd-ops-stat-num">
                      {String(summary.freeCount).padStart(2, '0')}
                    </span>
                    <span className="rd-ops-stat-badge is-free">Free</span>
                  </div>
                  <span className="rd-ops-stat-sub">
                    {isBeforeOpenView
                      ? 'Opens 10:00 AM'
                      : `Ready now · ${summary.totalCount} Total${
                          summary.maintenanceCount > 0
                            ? ` · ${summary.maintenanceCount} Maint`
                            : ''
                        }`}
                  </span>
                </div>

                <div>
                  <div className="rd-ops-stat-line">
                    <span className="rd-ops-stat-num">
                      {String(summary.liveCount).padStart(2, '0')}
                    </span>
                    <span className="rd-ops-stat-badge is-live">
                      {isBeforeOpenView ? 'Closed' : 'Live'}
                    </span>
                  </div>
                  <span className="rd-ops-stat-sub">
                    {isBeforeOpenView
                      ? `${String(summary.bookedCount).padStart(2, '0')} Booked · Pre-Opening`
                      : `${String(summary.bookedCount).padStart(2, '0')} Booked · ${summary.currentTimeLabel}`}
                  </span>
                </div>
              </div>
            </div>
          </header>

          {/* Rounded-Top White Sheet */}
          <main className="rd-ops-sheet">
            <div className="rd-ops-sheet-head">
              <h1 className="rd-ops-sheet-title">Floor Setups</h1>
              <span className="rd-ops-window-pill">10:00 AM – 11:30 PM</span>
            </div>

            <div
              className="rd-ops-cat-scroll"
              role="tablist"
              aria-label="Filter setups by category"
            >
              {snapshot.categoryTabs.map((tab) => {
                const isActive = activeCategory === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`rd-ops-cat-pill ${isActive ? 'is-active' : 'is-idle'}`}
                    onClick={() => setActiveCategory(tab.id)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="rd-ops-sections">
              {snapshot.groups.map((group) => (
                <section
                  key={group.categoryId}
                  className="rd-ops-section"
                  aria-label={group.heading}
                  data-testid={`ops-group-${group.categoryId}`}
                >
                  <div className="rd-ops-section-head">
                    <h2 className="rd-ops-section-title">{group.heading}</h2>
                    <span className="rd-ops-section-count">{group.countLabel}</span>
                  </div>

                  <div className="rd-ops-cards-grid">
                    {group.stations.map((card) => (
                      <OperationsStationCard
                        key={card.stationId}
                        card={card}
                        onSelect={(stId) => setTimelineStationId(stId)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </main>
        </div>
      )}

      {/* Production Session Overview Action Modals */}
      {!isPreview && (
        <>
          {extendSession && (
            <ExtendModal
              session={extendSession}
              onClose={() => setExtendSession(null)}
              onSuccess={() => {
                void live.refreshSessions();
                void loadBoardData();
                onSessionChanged?.();
                setExtendSession(null);
              }}
            />
          )}

          {playerSession && (
            <PlayerChangeModal
              session={playerSession}
              onClose={() => setPlayerSession(null)}
              onSuccess={() => {
                void live.refreshSessions();
                void loadBoardData();
                onSessionChanged?.();
                setPlayerSession(null);
              }}
            />
          )}

          {editStartSession && (
            <EditStartTimeModal
              session={editStartSession}
              previewNow={effectiveNowMs}
              upcomingBookings={effectiveBookings.filter((b) => b.stationId === editStartSession.stationId)}
              onClose={() => setEditStartSession(null)}
              onSuccess={() => {
                void live.refreshSessions();
                void loadBoardData();
                onSessionChanged?.();
                setEditStartSession(null);
              }}
            />
          )}

          {transferSession && (
            <TransferModal
              session={transferSession}
              onClose={() => setTransferSession(null)}
              onSuccess={() => {
                void live.refreshSessions();
                void loadBoardData();
                onSessionChanged?.();
                setTransferSession(null);
              }}
            />
          )}

          {endConfirmSession && (
            <EndConfirmModal
              session={endConfirmSession}
              now={effectiveNowMs}
              onClose={() => setEndConfirmSession(null)}
              onSuccess={() => {
                void live.refreshSessions();
                void loadBoardData();
                onSessionChanged?.();
                setEndConfirmSession(null);
              }}
              onFinalizedBill={(outcome) => {
                setEndConfirmSession(null);
                if (onSessionBillFinalized) {
                  onSessionBillFinalized(outcome);
                  return;
                }
                setCompletionToast(
                  buildSessionCompletionToast({
                    bill: outcome.bill,
                    printStatus: outcome.printStatus,
                    errorMessage: outcome.errorMessage,
                  }),
                );
              }}
              onOpenFoodItems={(session) => {
                setEndConfirmSession(null);
                onNavigate?.('session-food', session.id);
              }}
            />
          )}

          <SessionCompletionToast
            toast={completionToast}
            onDismiss={() => setCompletionToast(null)}
          />
        </>
      )}
    </>
  );
}
