import React from 'react';
import { ArrowRight, Cpu, Gamepad2, Lock, Monitor, Tv, Wrench } from 'lucide-react';
import type { LiveAvailabilityTicketModel } from '../../utils/liveAvailabilityTicketModel.ts';
import { formatStitchStationName } from '../../utils/liveAvailabilityTicketModel.ts';
import type { NewSessionCategoryId } from '../../utils/newSessionGroupsModel.ts';

interface StationTicketCardProps {
  ticket: LiveAvailabilityTicketModel;
  onAction?: (ticket: LiveAvailabilityTicketModel) => void;
}

function getCategoryStyleKey(categoryId: NewSessionCategoryId): string {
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

function renderStationIcon(ticket: LiveAvailabilityTicketModel) {
  if (ticket.stateKind === 'maintenance') {
    return <Wrench size={20} strokeWidth={2.2} aria-hidden="true" />;
  }
  if (ticket.stateKind === 'closed') {
    return <Lock size={19} strokeWidth={2.2} aria-hidden="true" />;
  }
  if (ticket.categoryId === 'pc_pro') {
    return <Cpu size={20} strokeWidth={2.2} aria-hidden="true" />;
  }
  if (ticket.categoryId === 'pc_reg') {
    return <Monitor size={20} strokeWidth={2.2} aria-hidden="true" />;
  }
  if (ticket.categoryId === '50_ps4') {
    return <Tv size={20} strokeWidth={2.2} aria-hidden="true" />;
  }
  return <Gamepad2 size={20} strokeWidth={2.2} aria-hidden="true" />;
}

function getStatusPillMeta(ticket: LiveAvailabilityTicketModel): {
  label: string;
  toneClass: string;
  showDot: boolean;
} {
  switch (ticket.stateKind) {
    case 'available-free':
    case 'available-booking-valid':
      return { label: 'AVAILABLE', toneClass: 'is-available', showDot: true };
    case 'available-booking-soon':
      return { label: ticket.statusBadge, toneClass: 'is-reserved', showDot: true };
    case 'active-fixed':
      return { label: ticket.statusBadge, toneClass: 'is-active', showDot: true };
    case 'active-open':
      return { label: 'OPEN TIMER', toneClass: 'is-active', showDot: true };
    case 'active-overtime':
      return { label: 'OVERTIME', toneClass: 'is-maint', showDot: false };
    case 'reserved-upcoming':
      return { label: 'RESERVED', toneClass: 'is-reserved', showDot: true };
    case 'maintenance':
      return { label: 'MAINTENANCE', toneClass: 'is-maint', showDot: false };
    case 'closed':
    default:
      return { label: 'CLOSED', toneClass: 'is-closed', showDot: false };
  }
}

export const StationTicketCard: React.FC<StationTicketCardProps> = ({ ticket, onAction }) => {
  const isPc = ticket.platform === 'PC';
  const isProPc = ticket.categoryId === 'pc_pro';
  const isMaint = ticket.stateKind === 'maintenance';
  const isClosed = ticket.stateKind === 'closed';
  const isValidWindow = ticket.stateKind === 'available-booking-valid';
  const isReservedOrSoon =
    ticket.stateKind === 'reserved-upcoming' || ticket.stateKind === 'available-booking-soon';

  const displayName = formatStitchStationName(ticket.stationId, ticket.name);
  const playerLabel = ticket.maxPlayers === 1 ? 'Maximum 1 Player' : `Maximum ${ticket.maxPlayers} Players`;
  const pillMeta = getStatusPillMeta(ticket);

  const iconClass = isMaint
    ? 'is-maint'
    : isClosed
    ? 'is-closed'
    : getCategoryStyleKey(ticket.categoryId);

  const footerVariantClass = isValidWindow
    ? 'is-orange'
    : isMaint
    ? 'is-maint'
    : isClosed
    ? 'is-closed'
    : isReservedOrSoon
    ? 'is-reserved'
    : 'is-white';

  const canAct = Boolean(onAction && ticket.actionKind !== 'none' && !ticket.actionDisabled);

  const renderWidget = () => {
    // STATE B1: Available with valid >= 60m gap before upcoming booking
    if (ticket.stateKind === 'available-booking-valid') {
      const compactGap = ticket.progressRightLabel?.replace(/\s+open$/i, '') || ticket.insetPillValue || '';
      const pct = Math.min(100, Math.max(8, ticket.progressPct ?? 60));

      return (
        <div
          className={`widget-dark-shell widget-glow-available widget-dot-matrix widget-panel ${
            isProPc ? 'is-pro' : ''
          }`}
        >
          <div className="rd-stitch-w-z rd-stitch-split-grid">
            <div className="rd-stitch-col-7">
              <span className="rd-stitch-w-kicker is-green">AVAILABLE PLAY TIME</span>
              <span className="rd-stitch-big-metric tabular-nums">{ticket.compactGapLabel || compactGap}</span>
              <span className="rd-stitch-w-sub">
                Free play until {ticket.insetLeftValue}
              </span>
            </div>
            <div className="rd-stitch-col-5 widget-subpanel rd-stitch-subpanel-box">
              <span className="rd-stitch-w-kicker is-orange" style={{ justifyContent: 'flex-end', display: 'flex' }}>
                NEXT BOOKING
              </span>
              <span className="rd-stitch-subpanel-mono tabular-nums">{ticket.insetRightValue}</span>
              <span className="rd-stitch-w-kicker is-green" style={{ justifyContent: 'flex-end', display: 'flex' }}>
                WALK-IN OK
              </span>
            </div>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timeline-row">
            <span className="rd-stitch-timeline-label">NOW</span>
            <div className="rd-stitch-timeline-track timeline-dots">
              <div className="rd-stitch-timeline-fill glow-bar-available" style={{ width: `${pct}%` }} />
            </div>
            <span className="rd-stitch-timeline-label is-orange">{ticket.insetRightValue}</span>
          </div>
        </div>
      );
    }

    // STATE B2: Available but booking starting soon (< 60m) or closing soon
    if (ticket.stateKind === 'available-booking-soon') {
      return (
        <div className="widget-dark-shell widget-glow-reserved widget-dot-matrix widget-panel">
          <div className="rd-stitch-w-z rd-stitch-w-head-row">
            <span className="rd-stitch-w-kicker is-orange">{ticket.statusBadge}</span>
            <span className="rd-stitch-chip widget-subpanel is-orange">
              {ticket.insetPillValue || 'SHORT GAP'}
            </span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-route-head" style={{ borderBottom: 'none', paddingBottom: 0, marginBottom: ticket.insetNote ? 8 : 0 }}>
            <div>
              <span className="rd-stitch-route-lbl">{ticket.insetLeftLabel}</span>
              <span className="rd-stitch-route-val tabular-nums">{ticket.insetLeftValue}</span>
            </div>
            <div className="rd-stitch-route-mid">
              <span className="rd-stitch-dashed-line" />
              <span className="rd-stitch-chip widget-subpanel is-apricot">
                {ticket.insetPillValue || '—'}
              </span>
              <span className="rd-stitch-dashed-line" />
            </div>
            <div style={{ textAlign: 'right' }}>
              <span className="rd-stitch-route-lbl">{ticket.insetRightLabel}</span>
              <span className="rd-stitch-route-val is-orange tabular-nums">{ticket.insetRightValue}</span>
            </div>
          </div>

          {ticket.insetNote && (
            <span className="rd-stitch-w-z rd-stitch-w-sub">{ticket.insetNote}</span>
          )}
        </div>
      );
    }

    // STATE A: Available with no upcoming booking
    if (ticket.stateKind === 'available-free') {
      return (
        <div
          className={`widget-dark-shell widget-glow-available widget-dot-matrix widget-panel ${
            isProPc ? 'is-pro' : ''
          }`}
        >
          <div className="rd-stitch-w-z rd-stitch-w-head-row">
            <span className={`rd-stitch-w-kicker ${isProPc ? 'is-orange' : 'is-green'}`}>
              <span
                className="live-dot"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  background: '#15803D',
                  display: 'inline-block',
                }}
                aria-hidden="true"
              />
              <span>{isProPc ? 'NOW AVAILABLE · PRO PC' : 'NOW AVAILABLE'}</span>
            </span>
            <span className="rd-stitch-chip widget-subpanel is-green">
              {isProPc ? 'PRO PC' : 'OPEN FLOOR'}
            </span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-w-free-row">
            <p className="rd-stitch-w-headline">FREE TO PLAY</p>
            <span className="rd-stitch-w-sub">READY FOR A NEW SESSION</span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timeline-track is-thin timeline-dots">
            <div className="rd-stitch-timeline-fill glow-bar-available" style={{ width: '100%' }} />
          </div>
        </div>
      );
    }

    // STATE C1: Active Fixed Session
    if (ticket.stateKind === 'active-fixed') {
      const pct = Math.min(100, Math.max(4, ticket.progressPct ?? 50));
      return (
        <div className="widget-dark-shell widget-glow-active widget-dot-matrix widget-panel">
          <div className="rd-stitch-w-z rd-stitch-route-head">
            <div>
              <span className="rd-stitch-route-lbl">START</span>
              <span className="rd-stitch-route-val tabular-nums">{ticket.insetLeftValue}</span>
            </div>
            <ArrowRight size={18} color="#FFAA65" aria-hidden="true" />
            <div style={{ textAlign: 'right' }}>
              <span className="rd-stitch-route-lbl">ENDS AT</span>
              <span className="rd-stitch-route-val is-orange tabular-nums">{ticket.insetRightValue}</span>
            </div>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timer-row mb-12">
            <span className="rd-stitch-w-kicker is-muted">
              <span
                className="live-dot"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  background: '#F16B36',
                  display: 'inline-block',
                }}
                aria-hidden="true"
              />
              <span>{ticket.statusBadge === 'PAUSED' ? 'PAUSED' : 'REMAINING'}</span>
            </span>
            <span className="rd-stitch-timer-digits is-orange tabular-nums">
              {ticket.digitalMain}
              {ticket.digitalSub ? <sup className="rd-stitch-timer-sup">{ticket.digitalSub}</sup> : null}
            </span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timeline-track timeline-dots">
            <div className="rd-stitch-timeline-fill glow-bar-active" style={{ width: `${pct}%` }} />
          </div>

          {ticket.nextBookingBadge && (
            <div className="rd-stitch-w-z rd-stitch-next-bk-strip">{ticket.nextBookingBadge}</div>
          )}
        </div>
      );
    }

    // STATE C2: Active Overtime Grace Period
    if (ticket.stateKind === 'active-overtime') {
      const pct = Math.min(100, Math.max(4, ticket.progressPct ?? 50));
      return (
        <div className="widget-dark-shell widget-glow-maint widget-dot-matrix widget-panel is-maint">
          <div className="rd-stitch-w-z rd-stitch-route-head">
            <div>
              <span className="rd-stitch-route-lbl">ENDED AT</span>
              <span className="rd-stitch-route-val is-red tabular-nums">{ticket.insetLeftValue}</span>
            </div>
            <span className="rd-stitch-chip widget-subpanel is-red">GRACE PERIOD</span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timer-row mb-12">
            <span className="rd-stitch-w-kicker is-red">OVERTIME ELAPSED</span>
            <span className="rd-stitch-timer-digits is-red tabular-nums">{ticket.digitalMain}</span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timeline-track timeline-dots">
            <div className="rd-stitch-timeline-fill glow-bar-overtime" style={{ width: `${pct}%` }} />
          </div>

          {ticket.insetNote && (
            <span className="rd-stitch-w-z rd-stitch-w-sub" style={{ marginTop: 8 }}>
              {ticket.insetNote}
            </span>
          )}
        </div>
      );
    }

    // STATE D: Active Open Timer
    if (ticket.stateKind === 'active-open') {
      return (
        <div className="widget-dark-shell widget-glow-active widget-dot-matrix widget-panel">
          <div className="rd-stitch-w-z rd-stitch-w-head-row">
            <span className="rd-stitch-w-kicker is-orange">
              <span
                className="live-dot"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 9999,
                  background: '#F16B36',
                  display: 'inline-block',
                }}
                aria-hidden="true"
              />
              <span>OPEN TIMER RUNNING</span>
            </span>
            <span className="rd-stitch-chip widget-subpanel is-elev">
              STARTED {ticket.insetLeftValue}
            </span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-timer-row">
            <span className="rd-stitch-w-kicker is-muted">ELAPSED</span>
            <span className="rd-stitch-timer-digits tabular-nums">
              {ticket.digitalMain}
              {ticket.digitalSub ? (
                <sup className="rd-stitch-timer-sup is-orange">{ticket.digitalSub}</sup>
              ) : null}
            </span>
          </div>

          {ticket.nextBookingBadge && (
            <div className="rd-stitch-w-z rd-stitch-next-bk-strip">{ticket.nextBookingBadge}</div>
          )}
        </div>
      );
    }

    // STATE E: Upcoming Reserved Booking Holding Slot
    if (ticket.stateKind === 'reserved-upcoming') {
      return (
        <div className="widget-dark-shell widget-glow-reserved widget-dot-matrix widget-panel">
          <div className="rd-stitch-w-z rd-stitch-w-head-row">
            <span className="rd-stitch-w-kicker is-orange">UPCOMING BOOKING</span>
            <span className="rd-stitch-chip widget-subpanel is-orange">
              {(ticket.insetPillLabel || 'CONFIRMED HOLD').toUpperCase()}
            </span>
          </div>

          <div className="rd-stitch-w-z rd-stitch-route-head" style={{ borderBottom: 'none', paddingBottom: 0, marginBottom: 0 }}>
            <div>
              <span className="rd-stitch-route-lbl">START</span>
              <span className="rd-stitch-route-val tabular-nums">{ticket.insetLeftValue}</span>
            </div>
            <div className="rd-stitch-route-mid">
              <span className="rd-stitch-dashed-line" />
              <span className="rd-stitch-chip widget-subpanel is-apricot">
                {ticket.insetPillValue || 'HOLD'}
              </span>
              <span className="rd-stitch-dashed-line" />
            </div>
            <div style={{ textAlign: 'right' }}>
              <span className="rd-stitch-route-lbl">END</span>
              <span className="rd-stitch-route-val tabular-nums">{ticket.insetRightValue}</span>
            </div>
          </div>
        </div>
      );
    }

    // STATE F: Maintenance / Offline
    if (ticket.stateKind === 'maintenance') {
      return (
        <div className="widget-dark-shell widget-glow-maint widget-dot-matrix widget-panel is-maint">
          <div className="rd-stitch-w-z rd-stitch-w-head-row is-tight">
            <span className="rd-stitch-w-kicker is-red">STATION OFFLINE</span>
            <span className="rd-stitch-chip widget-subpanel is-red">MAINTENANCE</span>
          </div>
          <p className="rd-stitch-w-z rd-stitch-w-headline" style={{ marginBottom: 4 }}>
            UNAVAILABLE
          </p>
          <span className="rd-stitch-w-z rd-stitch-w-sub">
            Temporarily out of service
          </span>
        </div>
      );
    }

    // Lounge Closed
    return (
      <div className="widget-dark-shell widget-dot-matrix widget-panel">
        <div className="rd-stitch-w-z rd-stitch-w-head-row is-tight">
          <span className="rd-stitch-w-kicker is-muted">OUTSIDE HOURS</span>
          <span className="rd-stitch-chip widget-subpanel is-elev">10:00 AM – 11:30 PM</span>
        </div>
        <p className="rd-stitch-w-z rd-stitch-w-headline" style={{ marginBottom: 4 }}>
          LOUNGE CLOSED
        </p>
        <span className="rd-stitch-w-z rd-stitch-w-sub">
          Stations reopen at 10:00 AM IST
        </span>
      </div>
    );
  };

  const renderFooter = () => {
    if (isMaint) {
      return (
        <>
          <span className="rd-stitch-foot-kicker is-red">SERVICE IN PROGRESS</span>
          <span className="rd-stitch-disabled-pill">UNAVAILABLE</span>
        </>
      );
    }

    if (isClosed) {
      return (
        <>
          <span className="rd-stitch-foot-kicker is-muted">LOUNGE CLOSED</span>
          <span className="rd-stitch-disabled-pill is-closed">OPENS 10:00 AM</span>
        </>
      );
    }

    if (isValidWindow) {
      const noBreakTime = (ticket.insetLeftValue || '').replace(/ /g, '\u00a0');
      return (
        <>
          <div className="rd-stitch-foot-copy">
            <span className="rd-stitch-foot-kicker is-on-orange">FREE PLAY WINDOW</span>
            <span className="rd-stitch-foot-main is-on-orange">
              FREE TO PLAY UNTIL {noBreakTime}
            </span>
          </div>
          {canAct && (
            <button
              type="button"
              className="rd-stitch-cta is-white"
              onClick={() => onAction?.(ticket)}
              data-testid={`la-action-${ticket.stationId}`}
            >
              <span>START SESSION →</span>
            </button>
          )}
        </>
      );
    }

    if (ticket.stateKind === 'available-free') {
      return (
        <>
          <div className="rd-stitch-foot-copy">
            <span className="rd-stitch-foot-kicker is-green">AVAILABLE NOW</span>
            <span className="rd-stitch-foot-main">READY FOR WALK-IN</span>
          </div>
          {canAct && (
            <button
              type="button"
              className="rd-stitch-cta is-primary"
              onClick={() => onAction?.(ticket)}
              data-testid={`la-action-${ticket.stationId}`}
            >
              <span>START SESSION →</span>
            </button>
          )}
        </>
      );
    }

    if (ticket.stateKind === 'active-fixed' || ticket.stateKind === 'active-overtime') {
      return (
        <>
          <div className="rd-stitch-foot-copy">
            <span className="rd-stitch-foot-kicker is-muted">
              {ticket.stateKind === 'active-overtime' ? 'AUTO-END GRACE' : 'FIXED SESSION'}
            </span>
            <span className="rd-stitch-foot-main is-strong">
              {ticket.stateKind === 'active-overtime' ? ticket.footerHeadline : 'ACTIVE SESSION'}
            </span>
          </div>
          {canAct && (
            <button
              type="button"
              className="rd-stitch-cta is-charcoal"
              onClick={() => onAction?.(ticket)}
              data-testid={`la-action-${ticket.stationId}`}
            >
              <span>VIEW SESSION →</span>
            </button>
          )}
        </>
      );
    }

    if (ticket.stateKind === 'active-open') {
      return (
        <>
          <div className="rd-stitch-foot-copy">
            <span className="rd-stitch-foot-kicker is-muted">UNBOUNDED</span>
            <span className="rd-stitch-foot-main is-strong">SESSION RUNNING</span>
          </div>
          {canAct && (
            <button
              type="button"
              className="rd-stitch-cta is-charcoal"
              onClick={() => onAction?.(ticket)}
              data-testid={`la-action-${ticket.stationId}`}
            >
              <span>VIEW SESSION →</span>
            </button>
          )}
        </>
      );
    }

    // reserved-upcoming or available-booking-soon
    return (
      <>
        <div className="rd-stitch-foot-copy">
          <span className="rd-stitch-foot-kicker is-amber">
            {ticket.stateKind === 'reserved-upcoming' ? 'RESERVED SLOT' : 'STARTING SOON'}
          </span>
          <span className="rd-stitch-foot-main">
            {ticket.stateKind === 'reserved-upcoming'
              ? 'HOLDING SLOT'
              : `NEXT AT ${ticket.insetLeftValue}`}
          </span>
        </div>
        {canAct ? (
          <button
            type="button"
            className="rd-stitch-cta is-reserved"
            onClick={() => onAction?.(ticket)}
            data-testid={`la-action-${ticket.stationId}`}
          >
            <span>VIEW BOOKING →</span>
          </button>
        ) : (
          <span className="rd-stitch-disabled-pill is-closed">CLOSING SOON</span>
        )}
      </>
    );
  };

  return (
    <article
      className="ticket-card"
      data-station-id={ticket.stationId}
      data-state={ticket.stateKind}
      data-testid={`la-ticket-${ticket.stationId}`}
    >
      <div className={`ticket-upper ${isMaint ? 'is-maint' : ''}`}>
        <header className="rd-stitch-ticket-head">
          <div className="rd-stitch-ticket-identity">
            <div className={`rd-stitch-icon-box ${iconClass}`}>
              {renderStationIcon(ticket)}
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 className={`rd-stitch-station-name ${isPc ? 'is-mono' : ''}`}>
                {displayName}
              </h3>
              <p className="rd-stitch-station-sub">
                {ticket.categoryLabel} · {playerLabel}
              </p>
            </div>
          </div>

          <span className={`rd-stitch-status-pill ${pillMeta.toneClass}`}>
            {pillMeta.showDot && <span className="dot" aria-hidden="true" />}
            <span>{pillMeta.label}</span>
          </span>
        </header>

        {renderWidget()}
      </div>

      <div className="ticket-perforation" aria-hidden="true" />

      <footer className={`ticket-footer ${footerVariantClass}`}>
        {renderFooter()}
      </footer>
    </article>
  );
};
