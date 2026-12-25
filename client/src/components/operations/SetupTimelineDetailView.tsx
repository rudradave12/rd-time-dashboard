import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClockPlus,
  ArrowLeft,
  ArrowRightLeft,
  CalendarCheck,
  CalendarPlus,
  ChevronRight,
  Clock,
  Gamepad2,
  Home,
  Pause,
  PencilLine,
  Play,
  Square,
  Users,
  Utensils,
  Wrench,
  X,
} from 'lucide-react';
import type { GameSession } from '@rd-dashboard/shared';
import type {
  OperationsQuickAction,
  OperationsSpineNode,
  OperationsStationCardModel,
} from '../../utils/operationsBoardModel.ts';

export type SetupSessionOverviewAction =
  | 'extend'
  | 'pause'
  | 'resume'
  | 'food'
  | 'players'
  | 'transfer'
  | 'edit-time'
  | 'end';

interface SetupTimelineDetailViewProps {
  station: OperationsStationCardModel;
  allStations: OperationsStationCardModel[];
  isPauseLoading?: boolean;
  onBackToBoard: () => void;
  onNavigateHome: () => void;
  onSelectStation: (stationId: string) => void;
  onExecuteAction: (action: OperationsQuickAction) => void;
  onOpenBookingDetail?: (bookingId: string) => void;
  onSessionAction?: (action: SetupSessionOverviewAction, session: GameSession) => void;
}

function getSwitcherDotClass(state: OperationsStationCardModel['state']): string {
  switch (state) {
    case 'live':
      return 'is-live';
    case 'paused':
    case 'overdue':
      return 'is-warn';
    case 'booked':
      return 'is-booked';
    case 'open':
      return 'is-open';
    default:
      return 'is-muted';
  }
}

function renderHeroIcon(state: OperationsStationCardModel['state']) {
  if (state === 'maintenance') return <Wrench size={20} />;
  if (state === 'closed') return <Clock size={20} />;
  if (state === 'booked') return <CalendarCheck size={20} />;
  return <Gamepad2 size={20} />;
}

export const SetupTimelineDetailView: React.FC<SetupTimelineDetailViewProps> = ({
  station,
  allStations,
  isPauseLoading = false,
  onBackToBoard,
  onNavigateHome,
  onSelectStation,
  onExecuteAction,
  onOpenBookingDetail,
  onSessionAction,
}) => {
  const tl = station.timelineScreen;
  const activeSession = station.activeSession;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [slotPickerOpen, setSlotPickerOpen] = useState(false);
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    let node: HTMLElement | null = rootRef.current?.parentElement ?? null;
    while (node) {
      if (node.scrollHeight > node.clientHeight + 2 && node.scrollTop > 0) {
        node.scrollTop = 0;
      }
      node = node.parentElement;
    }
  }, [station.stationId]);

  const activeBookableSlot = useMemo(() => {
    if (tl.bookableSlots.length === 0) return null;
    return tl.bookableSlots.find((s) => s.id === selectedSlotId) ?? tl.bookableSlots[0];
  }, [tl.bookableSlots, selectedSlotId]);

  const openBookSlot = () => {
    if (tl.bookableSlots.length === 1 && tl.bookableSlots[0]?.prefill) {
      onExecuteAction({
        kind: 'book-slot',
        label: 'Book Slot',
        stationId: station.stationId,
        prefill: tl.bookableSlots[0].prefill,
      });
      return;
    }
    if (tl.bookableSlots.length > 0) {
      setSelectedSlotId(tl.bookableSlots[0]?.id || '');
      setSlotPickerOpen(true);
    }
  };

  const handleNodeClick = (node: OperationsSpineNode) => {
    if ((node.state === 'free' || node.state === 'now' || node.state === 'gap-short') && node.prefill) {
      onExecuteAction({
        kind: 'book-slot',
        label: 'Book Slot',
        stationId: station.stationId,
        prefill: node.prefill,
      });
      return;
    }
    if (node.state === 'now' && node.sessionId) {
      onExecuteAction({
        kind: 'view-session',
        label: 'Manage Session',
        stationId: station.stationId,
        sessionId: node.sessionId,
      });
      return;
    }
    if (node.state === 'booked' && node.bookingId && onOpenBookingDetail) {
      onOpenBookingDetail(node.bookingId);
    }
  };

  const heroToneClass =
    tl.heroTone === 'maintenance'
      ? 'is-maintenance'
      : tl.heroTone === 'closed'
        ? 'is-closed'
        : tl.heroTone === 'overdue'
          ? 'is-overdue'
          : '';

  return (
    <div ref={rootRef} className="rd-ops-detail" data-testid="ops-timeline-detail">
      {/* Top Bar with Prominent Back Button */}
      <header className="rd-ops-detail-header">
        <button
          type="button"
          id="ops-detail-back-btn"
          className="rd-ops-detail-back-btn"
          onClick={onBackToBoard}
          aria-label="Back to Operations Board"
        >
          <ArrowLeft size={16} strokeWidth={2.4} />
          <span>Back</span>
        </button>

        <div className="rd-ops-detail-title-wrap">
          <span className="rd-ops-detail-kicker">{tl.headerKicker}</span>
          <h1 id="ops-detail-station-name" className="rd-ops-detail-title">
            {tl.stationDisplayName}
          </h1>
          <span className="rd-ops-detail-spec">{tl.stationSpec}</span>
        </div>

        <div
          className="rd-ops-detail-count-pill tabular-nums"
          aria-label={`${allStations.length} setups`}
          title={`${allStations.length} Floor Setups`}
        >
          {allStations.length} Setups
        </div>
      </header>

      {/* Station Switcher Tabs across all 16 physical setups */}
      <div
        className="rd-ops-station-switcher"
        role="tablist"
        aria-label="Switch setup timeline"
      >
        {allStations.map((st) => {
          const isCurrent = st.stationId === station.stationId;
          return (
            <button
              key={st.stationId}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`rd-ops-switcher-pill ${isCurrent ? 'is-active' : ''}`}
              onClick={() => {
                setSlotPickerOpen(false);
                onSelectStation(st.stationId);
              }}
            >
              <span
                className={`rd-ops-switcher-dot ${getSwitcherDotClass(st.state)}`}
                aria-hidden="true"
              />
              <span>{st.shortPillLabel}</span>
            </button>
          );
        })}
      </div>

      {/* Samsung One UI Signature Blue Status Card */}
      <section
        aria-label="Current Setup Status and Timer"
        className={`rd-ops-hero-blue-pill ${heroToneClass}`}
      >
        <div className="rd-ops-hero-blue-left">
          <div className="rd-ops-hero-avatar" aria-hidden="true">
            {renderHeroIcon(tl.heroTone)}
          </div>
          <div className="rd-ops-hero-text">
            <span className="rd-ops-hero-title">{tl.heroTitle}</span>
            <span className="rd-ops-hero-sub">{tl.heroSub}</span>
          </div>
        </div>

        <div className="rd-ops-hero-right">
          <span
            className={`rd-ops-hero-timer ${
              tl.heroTone === 'overdue'
                ? 'is-overdue'
                : tl.heroTone === 'paused'
                  ? 'is-paused'
                  : ''
            }`}
          >
            {tl.heroTimerValue}
          </span>
          <span className="rd-ops-hero-timer-lbl">{tl.heroTimerLabel}</span>
        </div>
      </section>

      {/* 3 Samsung One UI Summary Cards */}
      <section aria-label="Setup Day Summary" className="rd-ops-kpi-row">
        <div className="rd-ops-dark-capsule">
          <span className="rd-ops-kpi-lbl">Next Free</span>
          <span className="rd-ops-kpi-val is-blue">{tl.statNextGap}</span>
        </div>
        <div className="rd-ops-dark-capsule">
          <span className="rd-ops-kpi-lbl">Free Today</span>
          <span className="rd-ops-kpi-val is-emerald">{tl.statFreeLeft}</span>
        </div>
        <div className="rd-ops-dark-capsule">
          <span className="rd-ops-kpi-lbl">Bookings</span>
          <span className="rd-ops-kpi-val is-indigo">{tl.statBookings}</span>
        </div>
      </section>

      {/* Active Session Controls Grid (rendered when live session is running) */}
      {tl.hasLiveSession && activeSession && onSessionAction && (
        <section
          aria-label="Session Controls"
          className="rd-ops-action-rail"
          data-testid="ops-detail-session-controls"
        >
          <div className="rd-ops-action-rail-grid">
            <button
              type="button"
              id="ops-btn-extend"
              className="rd-ops-action-btn"
              disabled={!tl.canExtend}
              onClick={() => onSessionAction('extend', activeSession)}
              title={
                tl.isOpenTimer
                  ? 'Open Timer sessions run until manually stopped'
                  : 'Extend Session Time'
              }
            >
              <AlarmClockPlus size={18} />
              <span>Extend</span>
            </button>

            <button
              type="button"
              id="ops-btn-pause"
              className={`rd-ops-action-btn is-pause-hero ${tl.isPaused ? 'is-resuming' : ''}`}
              disabled={isPauseLoading}
              onClick={() => onSessionAction(tl.isPaused ? 'resume' : 'pause', activeSession)}
              aria-label={tl.isPaused ? 'Resume session timer' : 'Pause session timer'}
            >
              {tl.isPaused ? <Play size={18} strokeWidth={2.5} /> : <Pause size={18} strokeWidth={2.5} />}
              <span>{tl.isPaused ? 'Resume' : 'Pause'}</span>
            </button>

            <button
              type="button"
              id="ops-btn-food"
              className="rd-ops-action-btn"
              onClick={() => onSessionAction('food', activeSession)}
              title="Food Orders & Bill"
            >
              <Utensils size={18} />
              <span>Food</span>
              {tl.foodCount > 0 && (
                <span className="rd-ops-action-badge tabular-nums" aria-label={`${tl.foodCount} food items`}>
                  {tl.foodCount}
                </span>
              )}
            </button>

            <button
              type="button"
              id="ops-btn-players"
              className="rd-ops-action-btn"
              onClick={() => onSessionAction('players', activeSession)}
              title={`Change Players (${tl.playerCount ?? activeSession.playerCount}P)`}
            >
              <Users size={18} />
              <span>Players</span>
            </button>

            <button
              type="button"
              id="ops-btn-transfer"
              className="rd-ops-action-btn"
              onClick={() => onSessionAction('transfer', activeSession)}
              title="Transfer Setup"
            >
              <ArrowRightLeft size={18} />
              <span>Transfer</span>
            </button>

            <button
              type="button"
              id="ops-btn-edit-time"
              className="rd-ops-action-btn"
              onClick={() => onSessionAction('edit-time', activeSession)}
              title="Edit Start Time"
            >
              <PencilLine size={18} />
              <span>Edit Time</span>
            </button>
          </div>
        </section>
      )}

      {/* Contextual Idle Body Actions (Walk-in Start + Upcoming Booking Link outside bottom bar) */}
      {!tl.hasLiveSession && (tl.canStartSession || (tl.nextBookingId && onOpenBookingDetail)) && (
        <div className="rd-ops-idle-actions">
          {tl.canStartSession && (
            <button
              type="button"
              id="ops-body-start-btn"
              className="rd-ops-idle-start-btn"
              onClick={() =>
                onExecuteAction({
                  kind: 'start-session',
                  label: 'Start Session',
                  stationId: station.stationId,
                })
              }
            >
              <Play size={15} fill="currentColor" />
              <span>Start Walk-In Session</span>
            </button>
          )}

          {tl.nextBookingId && onOpenBookingDetail && (
            <button
              type="button"
              className="rd-ops-upcoming-chip"
              onClick={() => onOpenBookingDetail(tl.nextBookingId!)}
            >
              <span className="rd-ops-upcoming-chip-left">
                <CalendarCheck size={16} />
                <span>Next Booking Scheduled</span>
              </span>
              <span className="rd-ops-upcoming-chip-cta">
                View <ChevronRight size={14} style={{ display: 'inline', verticalAlign: '-2px' }} />
              </span>
            </button>
          )}
        </div>
      )}

      {/* Expanded Full-Day Timeline (Shop Opens 10:00 AM -> Shop Closes 11:30 PM) */}
      <section aria-label="Full Day Setup Schedule" className="rd-ops-spine-card">
        <div className="rd-ops-spine-head">
          <div>
            <h2 className="rd-ops-spine-title">Full-Day Timeline</h2>
            <span className="rd-ops-spine-subtitle">From 10:00 AM to 11:30 PM</span>
          </div>
          <span className="rd-ops-spine-badge">{tl.windowBadge}</span>
        </div>

        <div className="rd-ops-legend">
          <span className="rd-ops-legend-item">
            <span className="rd-ops-legend-dot is-now" />
            Now
          </span>
          <span className="rd-ops-legend-item">
            <span className="rd-ops-legend-dot is-free" />
            Open
          </span>
          <span className="rd-ops-legend-item">
            <span className="rd-ops-legend-dot is-booked" />
            Booked
          </span>
          <span className="rd-ops-legend-item">
            <span className="rd-ops-legend-dot is-gap" />
            5m Break / Short
          </span>
          <span className="rd-ops-legend-item">
            <span className="rd-ops-legend-dot is-past" />
            Earlier
          </span>
        </div>

        <div className="rd-ops-spine-list">
          {tl.spineNodes.map((node, index) => {
            const isFirst = index === 0;
            const isLast = index === tl.spineNodes.length - 1;
            const isClickable =
              Boolean(
                (node.state === 'free' || node.state === 'gap-short') && node.prefill,
              ) ||
              Boolean(node.state === 'now' && (node.sessionId || node.prefill)) ||
              Boolean(node.state === 'booked' && node.bookingId && onOpenBookingDetail);

            return (
              <div key={node.id} className="rd-ops-spine-row">
                <div className="rd-ops-spine-left">
                  <span className={`rd-ops-spine-time state-${node.state}`}>{node.time}</span>
                  <span className="rd-ops-spine-dur">{node.dur}</span>
                </div>

                <div className="rd-ops-spine-track" aria-hidden="true">
                  <div
                    className={`rd-ops-spine-bar state-${node.state} ${isFirst ? 'is-hidden' : ''}`}
                  />
                  <div className="rd-ops-spine-node-mid">
                    <div className={`rd-ops-spine-hair state-${node.state}`} />
                    <div className={`rd-ops-spine-dot state-${node.state}`} />
                    <div className={`rd-ops-spine-hair state-${node.state}`} />
                  </div>
                  <div
                    className={`rd-ops-spine-bar state-${node.state} ${isLast ? 'is-hidden' : ''}`}
                  />
                </div>

                <div className="rd-ops-spine-right">
                  {isClickable ? (
                    <button
                      type="button"
                      className={`rd-ops-node-card state-${node.state} is-clickable`}
                      onClick={() => handleNodeClick(node)}
                    >
                      <div className="rd-ops-node-head">
                        <span className={`rd-ops-node-title state-${node.state}`}>
                          {node.title}
                        </span>
                        {node.badge && (
                          <span className={`rd-ops-node-badge state-${node.state}`}>
                            {node.badge}
                          </span>
                        )}
                      </div>
                      <span className="rd-ops-node-sub">{node.sub}</span>
                    </button>
                  ) : (
                    <div className={`rd-ops-node-card state-${node.state}`}>
                      <div className="rd-ops-node-head">
                        <span className={`rd-ops-node-title state-${node.state}`}>
                          {node.title}
                        </span>
                        {node.badge && (
                          <span className={`rd-ops-node-badge state-${node.state}`}>
                            {node.badge}
                          </span>
                        )}
                      </div>
                      <span className="rd-ops-node-sub">{node.sub}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Fixed Bottom Navigation Bar (Home + Book Slot + End when Live) */}
      <nav
        aria-label="Setup Details Bottom Navigation"
        className="rd-ops-bottom-dock"
        data-testid="ops-detail-bottom-nav"
      >
        <button
          type="button"
          id="ops-dock-home-btn"
          className="rd-ops-dock-home-btn"
          onClick={onNavigateHome}
          aria-label="Home"
          title="Home Dashboard"
        >
          <Home size={18} />
          <span>Home</span>
        </button>

        {tl.canBookSlot && (
          <button
            type="button"
            id="ops-dock-book-btn"
            className={
              tl.hasLiveSession
                ? 'rd-ops-dock-book-btn'
                : 'rd-ops-dock-book-btn is-primary'
            }
            onClick={openBookSlot}
            title="Book Open Slot"
          >
            <CalendarPlus size={16} />
            <span>{tl.hasLiveSession ? 'Book' : 'Book Slot'}</span>
          </button>
        )}

        {tl.hasLiveSession && activeSession && onSessionAction && (
          <button
            type="button"
            id="ops-dock-end-btn"
            className="rd-ops-dock-end-btn"
            onClick={() => onSessionAction('end', activeSession)}
            aria-label="End Session"
            title="End Session & Finalize Bill"
          >
            <Square size={14} fill="currentColor" strokeWidth={2.2} />
            <span>End Session</span>
          </button>
        )}
      </nav>

      {/* Quick Open Slot Selector Modal */}
      {slotPickerOpen && activeBookableSlot && (
        <div
          className="rd-ops-modal-backdrop"
          data-scroll-lock-overlay="true"
          onClick={() => setSlotPickerOpen(false)}
        >
          <div
            className="rd-ops-slot-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ops-slot-picker-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <span className="rd-ops-slot-modal-kicker">Book Open Slot</span>
                <h2 id="ops-slot-picker-title" className="rd-ops-slot-modal-title">
                  {tl.stationDisplayName}
                </h2>
                <span className="rd-ops-slot-modal-spec">{tl.stationSpec}</span>
              </div>
              <button
                type="button"
                className="rd-ops-slot-close-btn"
                onClick={() => setSlotPickerOpen(false)}
                aria-label="Close slot picker"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="rd-ops-slot-modal-label">Select an available time window</span>
              <div className="rd-ops-slot-grid">
                {tl.bookableSlots.map((slot) => {
                  const selected = slot.id === activeBookableSlot.id;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      className={`rd-ops-slot-opt ${selected ? 'is-selected' : ''}`}
                      onClick={() => setSelectedSlotId(slot.id)}
                    >
                      {slot.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              className="rd-ops-btn-cta"
              style={{ width: '100%' }}
              onClick={() => {
                setSlotPickerOpen(false);
                onExecuteAction({
                  kind: 'book-slot',
                  label: 'Book Slot',
                  stationId: station.stationId,
                  prefill: activeBookableSlot.prefill,
                });
              }}
            >
              <CalendarPlus size={16} />
              <span>Continue to Booking</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
