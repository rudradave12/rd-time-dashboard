import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  ArrowRightLeft,
  Tv,
  Monitor,
  Gamepad2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Users,
  ChevronRight,
  ArrowLeft,
  Loader2,
} from 'lucide-react';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  fetchSetupsList,
  fetchActiveSessions,
  fetchUpcomingBookings,
  transferSessionApi,
  transferBookingApi,
} from '../../services/api.ts';
import {
  evaluateTransferEligibility,
  SetupTransferOption,
  StationSimple,
} from '../../utils/transferEligibility.ts';
import { formatClockTime12, formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import { SETUP_CAPACITY_REGISTRY } from '../../utils/availabilityEngine.ts';

interface TransferModalProps {
  session?: GameSession | null;
  booking?: BookingRecord | null;
  onClose: () => void;
  onSuccess: () => void;
}

const TRANSFER_REASONS = [
  'Customer Requested Change',
  'Hardware Problem',
  'Console / Display Issue',
  'Audio / Controller Issue',
  'Game Availability / Update',
  'Other Staff Adjustment',
] as const;

export function TransferModal({ session, booking, onClose, onSuccess }: TransferModalProps) {
  const target = session || booking;
  const isBooking = Boolean(booking);

  const [stations, setStations] = useState<StationSimple[]>([]);
  const [allSessions, setAllSessions] = useState<GameSession[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<SetupTransferOption | null>(null);
  const [reason, setReason] = useState<string>('Customer Requested Change');
  const [markOutOfService, setMarkOutOfService] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Load latest stations, sessions, and bookings
  useEffect(() => {
    if (!target) return;
    Promise.all([
      fetchSetupsList().catch(() => []),
      fetchActiveSessions().catch(() => []),
      fetchUpcomingBookings().catch(() => []),
    ]).then(([stList, sesList, bkList]) => {
      setStations(stList || []);
      setAllSessions(sesList || []);
      setBookings(bkList || []);
    });
  }, [target]);

  // Evaluate all 16 setups
  const setupOptions = useMemo(() => {
    if (!target) return [];
    return evaluateTransferEligibility(
      target,
      stations,
      allSessions,
      bookings,
      Date.now()
    );
  }, [target, stations, allSessions, bookings]);

  // Group setups by category for structured scanning
  const groupedSetups = useMemo(() => {
    return {
      ps4_32: setupOptions.filter((s) => s.category === '32_ps4'),
      ps5_50: setupOptions.filter((s) => s.category === '50_ps5'),
      ps5_65: setupOptions.filter((s) => s.category === '65_ps5'),
      pc: setupOptions.filter((s) => s.category === 'pc'),
    };
  }, [setupOptions]);

  // Auto-toggle markOutOfService when reason relates to hardware
  const handleReasonChange = (newReason: string) => {
    setReason(newReason);
    if (
      newReason === 'Hardware Problem' ||
      newReason === 'Console / Display Issue' ||
      newReason === 'Audio / Controller Issue'
    ) {
      setMarkOutOfService(true);
    } else {
      setMarkOutOfService(false);
    }
  };

  const handleConfirmTransfer = async () => {
    if (!target || !selectedTarget) return;
    setIsSubmitting(true);
    setError(null);

    try {
      if (booking) {
        await transferBookingApi(booking.id, {
          targetStationId: selectedTarget.stationId,
        });
        setSuccessMessage(
          `Booking transferred to ${selectedTarget.stationName} successfully.`
        );
      } else if (session) {
        await transferSessionApi(
          session.id,
          selectedTarget.stationId,
          reason,
          markOutOfService,
          false
        );
        setSuccessMessage(
          `Session transferred to ${selectedTarget.stationName} successfully.`
        );
      }

      setTimeout(() => {
        onSuccess();
        onClose();
      }, 700);
    } catch (err: any) {
      setError(err?.message || 'Failed to transfer setup.');
      setIsSubmitting(false);
    }
  };

  if (!target) return null;

  const sourceStationName = target.stationName;
  const sourcePlayerCount = target.playerCount || 1;
  const sourceCustomerName = target.customerName || (isBooking ? 'Customer' : 'Walk-in');
  const sourcePlatform = isBooking
    ? (SETUP_CAPACITY_REGISTRY[booking!.stationId]?.platform || 'PC')
    : session!.platform;

  let timeRemainingStr = '';
  let slotDisplayStr = '';
  let isFixed = true;

  if (isBooking && booking) {
    slotDisplayStr = `${formatClockTime12(booking.scheduledStartTime)} → ${formatClockTime12(booking.scheduledEndTime)}`;
    timeRemainingStr = `${slotDisplayStr} (${formatDurationHumanFriendly(booking.durationMinutes)})`;
  } else if (session) {
    isFixed = session.mode === 'FIXED';
    const nowMs = Date.now();
    if (isFixed && session.currentEndTime) {
      const endMs = new Date(session.currentEndTime).getTime();
      const remainingMins = Math.max(0, Math.round((endMs - nowMs) / 60000));
      timeRemainingStr = `${remainingMins} min remaining`;
    } else {
      const startMs = new Date(session.actualStartTime || session.startTime).getTime();
      const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
      timeRemainingStr = `Running: ${formatDurationHumanFriendly(Math.floor(elapsedSec / 60))}`;
    }
  }

  const getStatusBadgeStyle = (status: SetupTransferOption['status']) => {
    switch (status) {
      case 'AVAILABLE':
        return {
          bg: 'rgba(74, 222, 128, 0.14)',
          color: '#4ade80',
          border: '1px solid rgba(74, 222, 128, 0.35)',
        };
      case 'CURRENT':
      case 'CURRENT_SETUP':
        return {
          bg: 'rgba(148, 163, 184, 0.12)',
          color: 'var(--text-muted)',
          border: '1px solid rgba(148, 163, 184, 0.25)',
        };
      case 'ACTIVE':
        return {
          bg: 'rgba(56, 189, 248, 0.14)',
          color: '#38bdf8',
          border: '1px solid rgba(56, 189, 248, 0.35)',
        };
      case 'TIME_OVER':
        return {
          bg: 'rgba(239, 68, 68, 0.14)',
          color: '#f87171',
          border: '1px solid rgba(239, 68, 68, 0.35)',
        };
      case 'OPEN_TIMER':
        return {
          bg: 'rgba(192, 132, 252, 0.14)',
          color: '#c084fc',
          border: '1px solid rgba(192, 132, 252, 0.35)',
        };
      case 'BOOKED':
        return {
          bg: 'rgba(251, 146, 60, 0.14)',
          color: '#fb923c',
          border: '1px solid rgba(251, 146, 60, 0.35)',
        };
      case 'CAPACITY_EXCEEDED':
        return {
          bg: 'rgba(244, 63, 94, 0.12)',
          color: '#f43f5e',
          border: '1px solid rgba(244, 63, 94, 0.3)',
        };
      case 'UNAVAILABLE':
      case 'OUT_OF_SERVICE':
      default:
        return {
          bg: 'rgba(239, 68, 68, 0.12)',
          color: '#ef4444',
          border: '1px solid rgba(239, 68, 68, 0.3)',
        };
    }
  };

  const getPlatformIcon = (platform: 'PS4' | 'PS5' | 'PC') => {
    if (platform === 'PC') return <Monitor size={14} />;
    return <Gamepad2 size={14} />;
  };

  return createPortal(
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div
        className="apple-sheet transfer-setup-sheet"
        style={{
          maxWidth: '840px',
          width: '95vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: '16px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="apple-sheet-header"
          style={{
            padding: '1rem 1.25rem',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-secondary)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                background: 'rgba(56, 189, 248, 0.14)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent-cyan)',
              }}
            >
              <ArrowRightLeft size={19} />
            </div>
            <div>
              <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--accent-cyan)', letterSpacing: '0.08em' }}>
                {isBooking ? 'ADVANCED BOOKING CONTROL' : 'ACTIVE SESSION CONTROL'}
              </div>
              <h2 className="apple-sheet-title" style={{ fontSize: '1.25rem', margin: 0, fontWeight: 800 }}>
                {isBooking ? 'Transfer Booking Setup' : 'Transfer Setup'}
              </h2>
            </div>
          </div>

          <button type="button" className="apple-close-btn" onClick={onClose} aria-label="Close transfer modal">
            <X size={18} />
          </button>
        </div>

        {/* Current Session / Booking Summary Bar */}
        <div
          style={{
            padding: '0.75rem 1.25rem',
            background: 'rgba(15, 23, 42, 0.75)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 700 }}>CURRENT SETUP:</span>
              <span
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  borderRadius: '6px',
                  padding: '0.2rem 0.55rem',
                  fontWeight: 800,
                  fontSize: '0.82rem',
                  color: '#fff',
                }}
              >
                {sourceStationName}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <Users size={13} color="var(--accent-cyan)" />
              <strong style={{ fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                {sourcePlayerCount} Player{sourcePlayerCount > 1 ? 's' : ''}
              </strong>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Customer:</span>
              <strong style={{ fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                {sourceCustomerName}
              </strong>
            </div>

            {target?.tokenDisplay && (
              <span style={{
                fontSize: '0.7rem',
                fontWeight: 700,
                color: '#38bdf8',
                background: 'rgba(56, 189, 248, 0.12)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                padding: '1px 6px',
                borderRadius: '4px',
                letterSpacing: '0.03em',
              }}>
                {target.tokenDisplay}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <span
              className={`badge ${isBooking ? 'badge-info' : isFixed ? 'badge-neutral' : 'badge-purple'}`}
              style={{ fontSize: '0.7rem', fontWeight: 800 }}
            >
              {isBooking ? 'SCHEDULED' : isFixed ? 'FIXED TIMER' : 'OPEN TIMER'}
            </span>
            <div
              style={{
                background: 'rgba(56, 189, 248, 0.1)',
                color: 'var(--accent-cyan)',
                borderRadius: '6px',
                padding: '0.2rem 0.6rem',
                fontFamily: 'monospace',
                fontWeight: 800,
                fontSize: '0.8rem',
              }}
            >
              {timeRemainingStr}
            </div>
          </div>
        </div>

        {/* Modal Body */}
        <div
          className="apple-sheet-body"
          style={{
            padding: '1rem 1.25rem',
            overflowY: 'auto',
            flex: '1 1 auto',
          }}
        >
          {error && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: '8px',
                padding: '0.65rem 0.9rem',
                color: '#ef4444',
                fontSize: '0.82rem',
                fontWeight: 700,
                marginBottom: '1rem',
              }}
            >
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                background: 'rgba(74, 222, 128, 0.15)',
                border: '1px solid rgba(74, 222, 128, 0.35)',
                borderRadius: '8px',
                padding: '0.65rem 0.9rem',
                color: '#4ade80',
                fontSize: '0.85rem',
                fontWeight: 700,
                marginBottom: '1rem',
              }}
            >
              <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
              <span>{successMessage}</span>
            </div>
          )}

          {/* VIEW A: Confirmation Screen when target is selected */}
          {selectedTarget ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', padding: '0.5rem 0' }}>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => { setSelectedTarget(null); setError(null); }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  alignSelf: 'flex-start',
                  fontSize: '0.78rem',
                }}
              >
                <ArrowLeft size={14} />
                <span>Choose a different setup</span>
              </button>

              {/* Transfer Path Card */}
              <div
                style={{
                  background: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7) 0%, rgba(15, 23, 42, 0.9) 100%)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '12px',
                  padding: '1.25rem',
                }}
              >
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.05em', marginBottom: '0.75rem' }}>
                  CONFIRM SETUP TRANSFER
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '1.25rem', flexWrap: 'wrap', padding: '0.5rem 0' }}>
                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      borderRadius: '10px',
                      padding: '0.85rem 1.25rem',
                      textAlign: 'center',
                      minWidth: '150px',
                    }}
                  >
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700 }}>CURRENT SETUP</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#fff', margin: '0.2rem 0' }}>
                      {sourceStationName}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--accent-cyan)' }}>
                      {sourcePlatform} • {sourcePlayerCount}P
                    </div>
                  </div>

                  <div
                    style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '50%',
                      background: 'rgba(56, 189, 248, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--accent-cyan)',
                      flexShrink: 0,
                    }}
                  >
                    <ArrowRightLeft size={20} />
                  </div>

                  <div
                    style={{
                      background: 'rgba(74, 222, 128, 0.1)',
                      border: '1px solid rgba(74, 222, 128, 0.35)',
                      borderRadius: '10px',
                      padding: '0.85rem 1.25rem',
                      textAlign: 'center',
                      minWidth: '150px',
                    }}
                  >
                    <div style={{ fontSize: '0.7rem', color: '#4ade80', fontWeight: 700 }}>TARGET SETUP</div>
                    <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#4ade80', margin: '0.2rem 0' }}>
                      {selectedTarget.stationName}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                      {selectedTarget.platform} • Max {selectedTarget.maxPlayers}P
                    </div>
                  </div>
                </div>

                {/* Important Continuity Guarantee Note */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    background: 'rgba(56, 189, 248, 0.08)',
                    border: '1px solid rgba(56, 189, 248, 0.2)',
                    borderRadius: '8px',
                    padding: '0.65rem 0.85rem',
                    marginTop: '1rem',
                    fontSize: '0.78rem',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Clock size={15} style={{ flexShrink: 0, color: 'var(--accent-cyan)' }} />
                  <span>
                    {isBooking ? (
                      <>The reservation moves to <strong style={{ color: '#fff' }}>{selectedTarget.stationName}</strong> for the full scheduled duration: <strong style={{ color: '#fff' }}>{slotDisplayStr}</strong>.</>
                    ) : (
                      <>The session timer is <strong style={{ color: '#fff' }}>never reset</strong>. {timeRemainingStr} continues uninterrupted on the new station.</>
                    )}
                  </span>
                </div>
              </div>

              {/* Transfer Form Controls */}
              <div
                style={{
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '12px',
                  padding: '1.25rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                }}
              >
                <div>
                  <label
                    htmlFor="transfer-reason-select"
                    style={{
                      display: 'block',
                      fontSize: '0.75rem',
                      fontWeight: 800,
                      color: 'var(--text-muted)',
                      letterSpacing: '0.06em',
                      marginBottom: '0.45rem',
                    }}
                  >
                    REASON FOR TRANSFER
                  </label>
                  <select
                    id="transfer-reason-select"
                    className="select-input"
                    value={reason}
                    onChange={(e) => handleReasonChange(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.65rem 0.85rem',
                      background: 'rgba(15, 23, 42, 0.8)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '8px',
                      color: 'var(--text-primary)',
                      fontSize: '0.88rem',
                      fontWeight: 600,
                    }}
                  >
                    {TRANSFER_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Maintenance Checkbox */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.65rem',
                    background: markOutOfService ? 'rgba(239, 68, 68, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                    border: markOutOfService ? '1px solid rgba(239, 68, 68, 0.3)' : '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '0.75rem 0.85rem',
                    transition: 'all 0.2s ease',
                  }}
                >
                  <input
                    type="checkbox"
                    id="mark-source-oos"
                    checked={markOutOfService}
                    onChange={(e) => setMarkOutOfService(e.target.checked)}
                    style={{
                      marginTop: '0.15rem',
                      width: '16px',
                      height: '16px',
                      accentColor: '#ef4444',
                      cursor: 'pointer',
                    }}
                  />
                  <label
                    htmlFor="mark-source-oos"
                    style={{ fontSize: '0.82rem', color: 'var(--text-primary)', cursor: 'pointer', lineHeight: 1.4 }}
                  >
                    <strong style={{ color: markOutOfService ? '#ef4444' : 'var(--text-primary)', display: 'block' }}>
                      Mark {sourceStationName} Out of Service (Maintenance)
                    </strong>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                      Prevents any new bookings or sessions on {sourceStationName} until staff marks it available again.
                    </span>
                  </label>
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => { setSelectedTarget(null); setError(null); }}
                  disabled={isSubmitting}
                  style={{ flex: '1 1 35%', minHeight: '44px' }}
                >
                  Cancel
                </button>

                <button
                  type="button"
                  className="btn btn-action-primary"
                  onClick={handleConfirmTransfer}
                  disabled={isSubmitting}
                  style={{
                    flex: '1 1 65%',
                    minHeight: '44px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.45rem',
                  }}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 size={16} className="spin" />
                      <span>Transferring...</span>
                    </>
                  ) : (
                    <>
                      <ArrowRightLeft size={16} />
                      <span>Confirm Transfer → {selectedTarget.stationName}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            /* VIEW B: 16 Setup Cards Grid */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                Select an eligible target setup from all 16 physical stations below. Only setups with sufficient player capacity and zero schedule collision can be selected.
              </div>

              {/* Zone 1: 32" PS4 */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.6rem' }}>
                  <Tv size={15} color="var(--accent-cyan)" />
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
                    32" PS4 CONSOLES (MAX 1 PLAYER)
                  </span>
                </div>
                <div className="transfer-setup-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.65rem' }}>
                  {groupedSetups.ps4_32.map((setup) => renderSetupCard(setup))}
                </div>
              </div>

              {/* Zone 2: 50" PS5 */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.6rem' }}>
                  <Gamepad2 size={15} color="#38bdf8" />
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
                    50" PS5 COUCH CONSOLES (MAX 2 PLAYERS)
                  </span>
                </div>
                <div className="transfer-setup-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.65rem' }}>
                  {groupedSetups.ps5_50.map((setup) => renderSetupCard(setup))}
                </div>
              </div>

              {/* Zone 3: 65" PS5 */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.6rem' }}>
                  <Gamepad2 size={15} color="#c084fc" />
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
                    65" PS5 SQUAD ARENA (MAX 4 PLAYERS)
                  </span>
                </div>
                <div className="transfer-setup-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.65rem' }}>
                  {groupedSetups.ps5_65.map((setup) => renderSetupCard(setup))}
                </div>
              </div>

              {/* Zone 4: PC Arena */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.6rem' }}>
                  <Monitor size={15} color="#fb923c" />
                  <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em' }}>
                    PC GAMING ARENA (MAX 1 PLAYER)
                  </span>
                </div>
                <div className="transfer-setup-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.65rem' }}>
                  {groupedSetups.pc.map((setup) => renderSetupCard(setup))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );

  function renderSetupCard(setup: SetupTransferOption) {
    const badgeStyle = getStatusBadgeStyle(setup.status);
    const isCurrent = setup.status === 'CURRENT' || setup.status === 'CURRENT_SETUP';
    const isAvailable = setup.status === 'AVAILABLE';

    return (
      <div
        key={setup.stationId}
        className={`transfer-setup-card ${isAvailable ? 'is-available' : 'is-disabled'}`}
        onClick={() => {
          if (isAvailable) {
            setSelectedTarget(setup);
            setError(null);
          }
        }}
        style={{
          background: isAvailable
            ? 'rgba(30, 41, 59, 0.75)'
            : isCurrent
            ? 'rgba(15, 23, 42, 0.55)'
            : 'rgba(15, 23, 42, 0.4)',
          border: isAvailable
            ? '1px solid rgba(74, 222, 128, 0.4)'
            : isCurrent
            ? '1px solid rgba(255, 255, 255, 0.12)'
            : '1px solid rgba(255, 255, 255, 0.08)',
          borderRadius: '10px',
          padding: '0.75rem 0.85rem',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          cursor: isAvailable ? 'pointer' : 'not-allowed',
          opacity: isAvailable ? 1 : isCurrent ? 0.8 : 0.65,
          transition: 'all 0.15s ease',
          minHeight: '130px',
          boxShadow: isAvailable ? '0 2px 10px rgba(0,0,0,0.25)' : 'none',
          boxSizing: 'border-box',
          gap: '0.45rem',
        }}
      >
        <div>
          {/* 1. Card Top: Platform and Max Capacity */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.7rem',
                fontWeight: 700,
                color: 'var(--text-muted)',
              }}
            >
              {getPlatformIcon(setup.platform)}
              {setup.platform}
            </span>

            <span
              style={{
                fontSize: '0.66rem',
                fontWeight: 800,
                color: 'var(--text-secondary)',
                background: 'rgba(255, 255, 255, 0.08)',
                borderRadius: '4px',
                padding: '0.12rem 0.4rem',
              }}
            >
              Max {setup.maxPlayers}P
            </span>
          </div>

          {/* 2. Setup Name */}
          <div
            style={{
              fontSize: '0.95rem',
              fontWeight: 800,
              color: isAvailable ? '#fff' : isCurrent ? 'var(--text-muted)' : 'var(--text-secondary)',
              lineHeight: 1.25,
            }}
          >
            {setup.stationName}
          </div>
        </div>

        {/* 3. Status Badge & Action Indicator */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: '0.72rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
                padding: '0.22rem 0.55rem',
                borderRadius: '4px',
                background: badgeStyle.bg,
                color: badgeStyle.color,
                border: badgeStyle.border,
                display: 'inline-block',
                whiteSpace: 'nowrap',
              }}
            >
              {setup.statusLabel}
            </span>

            {isAvailable && (
              <span
                style={{
                  fontSize: '0.75rem',
                  fontWeight: 800,
                  color: '#4ade80',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.15rem',
                }}
              >
                Transfer <ChevronRight size={13} />
              </span>
            )}
          </div>

          {/* 4. Structured Timing Information */}
          {setup.timingInfo && (
            <div
              style={{
                fontSize: '0.78rem',
                fontWeight: 700,
                color: isAvailable ? '#38bdf8' : 'var(--text-secondary)',
                marginTop: '0.4rem',
                lineHeight: 1.35,
                wordBreak: 'normal',
                overflowWrap: 'break-word',
              }}
            >
              {setup.timingInfo}
            </div>
          )}

          {/* 5. Additional helper reason if distinct from timingInfo */}
          {setup.reason && setup.reason !== setup.timingInfo && (
            <div
              style={{
                fontSize: '0.72rem',
                color: 'var(--text-muted)',
                marginTop: '0.2rem',
                lineHeight: 1.3,
                wordBreak: 'normal',
                overflowWrap: 'break-word',
              }}
            >
              {setup.reason}
            </div>
          )}
        </div>
      </div>
    );
  }
}
