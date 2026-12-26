import { formatClockTime12, getOperatingDayLimits } from '../../utils/timeFormat.js';
import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Gamepad2,
  Info,
  X,
} from 'lucide-react';
import { getPublicSetupName, type GameSession } from '@rd-dashboard/shared';
import { extendSessionWithConflictApi, fetchUpcomingBookings } from '../../services/api.ts';
import { checkExtensionAvailability } from '../../utils/availabilityEngine.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import '../../styles/session-flows-stitch.css';

interface ExtendModalProps {
  session: GameSession | null;
  onClose: () => void;
  onSuccess: () => void;
  /** Optional preview overrides so /prototype runs the exact same UI with local state. */
  previewSessions?: GameSession[];
  previewBookings?: any[];
  previewNow?: number;
  onPreviewConfirm?: (addedMinutes: number, newEndIso: string) => void;
}

const EXT_OPTIONS = [
  { label: '5m', subLabel: '+5 min', buttonLabel: '5 Min', heroTag: '5 MIN', minutes: 5 },
  { label: '10m', subLabel: '+10 min', buttonLabel: '10 Min', heroTag: '10 MIN', minutes: 10 },
  { label: '30m', subLabel: '+30 min', buttonLabel: '30 Min', heroTag: '30 MIN', minutes: 30 },
  { label: '1 Hr', subLabel: '+60 min', buttonLabel: '1 Hour', heroTag: '1 HOUR', minutes: 60 },
  { label: '1h 30m', subLabel: '+90 min', buttonLabel: '1 Hr 30m', heroTag: '1H 30M', minutes: 90 },
  { label: '2 Hr', subLabel: '+120 min', buttonLabel: '2 Hours', heroTag: '2 HOURS', minutes: 120 },
  { label: '2h 30m', subLabel: '+150 min', buttonLabel: '2 Hr 30m', heroTag: '2H 30M', minutes: 150 },
  { label: '3 Hr', subLabel: '+180 min', buttonLabel: '3 Hours', heroTag: '3 HOURS', minutes: 180 },
] as const;

const MIN_EXT_MINUTES = EXT_OPTIONS[0].minutes;
const MAX_EXT_MINUTES = EXT_OPTIONS[EXT_OPTIONS.length - 1].minutes;

export function ExtendModal({
  session,
  onClose,
  onSuccess,
  previewSessions,
  previewBookings,
  previewNow,
  onPreviewConfirm,
}: ExtendModalProps) {
  const isPreview = Boolean(onPreviewConfirm) || previewSessions !== undefined;
  const [addedMinutes, setAddedMinutes] = useState<number>(30);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictWarning, setConflictWarning] = useState<string | null>(null);
  const [upcomingBookings, setUpcomingBookings] = useState<any[]>([]);

  const live = useLiveSessions({ disabled: isPreview });
  const sessions = isPreview ? (previewSessions ?? []) : live.sessions;
  const bookingsToCheck = isPreview ? (previewBookings ?? []) : upcomingBookings;
  const referenceNow = isPreview ? (previewNow ?? Date.now()) : Date.now();

  useModalScrollLock(Boolean(session));

  const currentEndTime = session
    ? new Date(session.currentEndTime || session.endTime || referenceNow)
    : new Date(referenceNow);
  const sessionStart = session
    ? new Date(session.actualStartTime || session.startTime || referenceNow)
    : new Date(referenceNow);
  const { closeMidnight } = getOperatingDayLimits(sessionStart);
  const maxExtendAllowedMinutes = Math.max(
    0,
    Math.floor((closeMidnight.getTime() - currentEndTime.getTime()) / 60000),
  );

  // Fetch upcoming bookings for conflict checking (skipped in preview mode)
  useEffect(() => {
    if (!session || isPreview) return;
    fetchUpcomingBookings()
      .then((list) => setUpcomingBookings(list))
      .catch(() => setUpcomingBookings([]));
  }, [session, isPreview]);

  // Reset error & pick first allowed option whenever session changes
  useEffect(() => {
    if (!session) return;
    setError(null);
    if (addedMinutes > maxExtendAllowedMinutes) {
      const firstAllowed = EXT_OPTIONS.find((o) => o.minutes <= maxExtendAllowedMinutes);
      if (firstAllowed) {
        setAddedMinutes(firstAllowed.minutes);
      }
    }
  }, [session, maxExtendAllowedMinutes, addedMinutes]);

  // Use the centralized availability engine for conflict detection
  const extensionResult = useMemo(() => {
    if (!session || session.mode === 'OPEN_TIMER') return null;
    return checkExtensionAvailability(session, addedMinutes, sessions, bookingsToCheck);
  }, [session, addedMinutes, sessions, bookingsToCheck]);

  useEffect(() => {
    if (!extensionResult) {
      setConflictWarning(null);
      return;
    }
    if (!extensionResult.canExtend && extensionResult.conflicts.length > 0) {
      const desc = extensionResult.conflicts.map((c) => c.description).join('; ');
      setConflictWarning(desc);
    } else {
      setConflictWarning(null);
    }
  }, [extensionResult]);

  if (!session) return null;

  const isOpenTimer = session.mode === 'OPEN_TIMER';
  const setupDisplayName = getPublicSetupName(session.stationId, session.stationName);
  const tokenText = session.tokenDisplay
    ? (session.tokenDisplay.startsWith('#') ? session.tokenDisplay : `#${session.tokenDisplay}`)
    : null;
  const selectedOpt = EXT_OPTIONS.find((opt) => opt.minutes === addedMinutes) ?? EXT_OPTIONS[0];
  const newEnd = new Date(currentEndTime.getTime() + addedMinutes * 60000);
  const maxFromEngine = extensionResult?.maxAdditionalMinutes ?? maxExtendAllowedMinutes;

  const totalCurrentMs = Math.max(1, currentEndTime.getTime() - sessionStart.getTime());
  const elapsedMs = Math.max(0, Math.min(totalCurrentMs, referenceNow - sessionStart.getTime()));
  const totalWithExtMs = Math.max(1, totalCurrentMs + addedMinutes * 60000);
  const elapsedPct = Math.max(4, Math.min(82, Math.round((elapsedMs / totalWithExtMs) * 100)));
  const extPct = Math.max(8, Math.min(100 - elapsedPct, Math.round(((addedMinutes * 60000) / totalWithExtMs) * 100)));
  const remainingMinutes = Math.max(0, Math.ceil((currentEndTime.getTime() - referenceNow) / 60000));
  const remainingLabel = remainingMinutes <= 0
    ? 'Time up'
    : remainingMinutes >= 60
      ? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m left`
      : `${remainingMinutes}m left`;

  const formatTime = (d: Date) => formatClockTime12(d);

  const handleConfirmExtension = async () => {
    if (isSubmitting || isOpenTimer) return;
    if (conflictWarning || (extensionResult && !extensionResult.canExtend)) {
      setError('Extension is blocked due to an upcoming booking conflict.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      if (onPreviewConfirm) {
        onPreviewConfirm(addedMinutes, newEnd.toISOString());
        onSuccess();
        onClose();
        return;
      }
      await extendSessionWithConflictApi(session.id, addedMinutes, false);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to extend session');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDisabled =
    isSubmitting ||
    isOpenTimer ||
    Boolean(conflictWarning) ||
    maxExtendAllowedMinutes < MIN_EXT_MINUTES ||
    addedMinutes > maxExtendAllowedMinutes;

  return createPortal(
    <div
      className="rd-stitch-ext-backdrop"
      data-scroll-lock-overlay="true"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Extend Play Time"
    >
      <div
        className="rd-stitch-ext-container"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Subtle Top Context Bar */}
        <div className="rd-stitch-ext-topbar">
          <div className="rd-stitch-ext-brand-row">
            <div className="rd-stitch-ext-logo" aria-hidden="true">
              <Clock size={16} strokeWidth={2.4} />
            </div>
            <div>
              <span className="rd-stitch-ext-eyebrow">RD TIME · LIVE FLOOR</span>
              <span className="rd-stitch-ext-sub">Fixed Session Extension</span>
            </div>
          </div>
          {tokenText && <span className="rd-stitch-token-pill">{tokenText}</span>}
        </div>

        {/* Obsidian Squircle Extension Card */}
        <section className="rd-stitch-obsidian-shell" data-scrollable="true">
          {/* Vibrant Glossy Orange Hero Card */}
          <div className="rd-stitch-hero-orange">
            <div className="rd-stitch-hero-top">
              <div className="rd-stitch-hero-identity">
                <div className="rd-stitch-hero-icon" aria-hidden="true">
                  <Gamepad2 size={18} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <span className="rd-stitch-hero-station">{setupDisplayName}</span>
                  <span className="rd-stitch-hero-customer">
                    {session.customerName || 'Walk-in Guest'}
                    {tokenText ? ` · ${tokenText}` : ''}
                  </span>
                </div>
              </div>

              <button
                type="button"
                id="btn-close-ext-sheet"
                className="rd-stitch-hero-close"
                onClick={onClose}
                aria-label="Close extension sheet"
                disabled={isSubmitting}
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-stitch-hero-center">
              <span className="rd-stitch-hero-pill">
                {isOpenTimer ? 'Open Timer Session' : 'Extend Play Time'}
              </span>
              <div className="rd-stitch-hero-time" data-testid="ext-hero-new-end">
                {isOpenTimer ? 'NO LIMIT' : formatTime(newEnd)}
              </div>
              <p className="rd-stitch-hero-subtitle">
                {isOpenTimer
                  ? 'OPEN TIMER · STAFF ENDED MANUALLY'
                  : `NEW END TIME · +${selectedOpt.heroTag} ADDED`}
              </p>
            </div>
          </div>

          {/* Overlapping Duration Selector Pills (5m to 3h) */}
          {!isOpenTimer && (
            <div className="rd-stitch-ext-pills-wrap">
              <div
                className="rd-stitch-ext-pills-grid"
                role="radiogroup"
                aria-label="Extension duration"
              >
                {EXT_OPTIONS.map((opt) => {
                  const isBlocked = opt.minutes > maxExtendAllowedMinutes;
                  const wouldConflict = opt.minutes > maxFromEngine;
                  const isSelected = addedMinutes === opt.minutes;
                  return (
                    <button
                      key={opt.minutes}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      id={`btn-ext-${opt.minutes}`}
                      disabled={isBlocked}
                      onClick={() => {
                        setAddedMinutes(opt.minutes);
                        setError(null);
                      }}
                      className={`rd-stitch-ext-pill ${isSelected ? 'is-active' : 'is-idle'} ${wouldConflict && !isBlocked ? 'is-conflict' : ''}`}
                      title={
                        isBlocked
                          ? 'Cannot extend beyond 11:30 PM closing.'
                          : wouldConflict
                            ? 'Conflicts with an upcoming booking'
                            : opt.subLabel
                      }
                    >
                      <span>{opt.label}</span>
                      <span className="rd-stitch-ext-pill-sub">{opt.subLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Inset Glass Session Summary Card */}
          <div className="rd-stitch-inset-glass">
            <div className="rd-stitch-inset-head">
              <span className="rd-stitch-inset-label">Session Summary</span>
              <span className="rd-stitch-inset-mode">
                {isOpenTimer ? 'Open Timer' : 'Fixed Session Only'}
              </span>
            </div>

            <div className="rd-stitch-inset-row">
              <div className="rd-stitch-inset-left">
                <div className="rd-stitch-clock-circle" aria-hidden="true">
                  <Clock size={17} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <span className="rd-stitch-inset-main">
                    {isOpenTimer
                      ? 'Continuous Running Timer'
                      : `Current End · ${formatTime(currentEndTime)}`}
                  </span>
                  <span className="rd-stitch-inset-meta">
                    {isOpenTimer
                      ? 'Extensions apply to Fixed Sessions only'
                      : conflictWarning
                        ? 'Hard-close 11:30 PM · Conflict detected'
                        : 'Hard-close 11:30 PM · No conflict'}
                  </span>
                </div>
              </div>
              {!isOpenTimer && (
                <span className="rd-stitch-inset-rem">{remainingLabel}</span>
              )}
            </div>

            {!isOpenTimer && (
              <div className="rd-stitch-ext-progress" aria-hidden="true">
                <div
                  className="rd-stitch-ext-bar-elapsed"
                  style={{ width: `${elapsedPct}%` }}
                />
                <div
                  className="rd-stitch-ext-bar-added"
                  style={{ width: `${extPct}%` }}
                />
              </div>
            )}
          </div>

          {/* Open Timer restriction notice */}
          {isOpenTimer && (
            <div className="rd-stitch-ext-alert" role="alert">
              <Info size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong>Extension Not Available</strong>
                <span>Open Timer sessions run continuously until staff end them. No time extension is required.</span>
              </div>
            </div>
          )}

          {/* Max Extension Window Indicator */}
          {!isOpenTimer && maxFromEngine > 0 && maxFromEngine < MAX_EXT_MINUTES && !conflictWarning && (
            <div className="rd-stitch-ext-alert">
              <Info size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong>Limited Extension Window</strong>
                <span>
                  Max extension available: {maxFromEngine} min
                  {extensionResult?.nextBooking
                    ? ` — next booking at ${formatClockTime12(extensionResult.nextBooking.scheduledStartTime)}`
                    : ' before 11:30 PM closing'}
                  .
                </span>
              </div>
            </div>
          )}

          {/* Closing cap reached */}
          {!isOpenTimer && maxExtendAllowedMinutes < MIN_EXT_MINUTES && (
            <div className="rd-stitch-ext-alert is-danger" role="alert">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong>Closing Limit Reached</strong>
                <span>This session cannot be extended further: game zone closes at 11:30 PM.</span>
              </div>
            </div>
          )}

          {/* Conflict Warning Box */}
          {conflictWarning && (
            <div className="rd-stitch-ext-alert" role="alert">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong>Extension Unavailable</strong>
                <span>{conflictWarning}</span>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="rd-stitch-ext-alert is-danger" role="alert">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{error}</span>
            </div>
          )}

          {/* Bottom Pill Action Bar */}
          <div className="rd-stitch-ext-actions">
            <button
              type="button"
              id="btn-cancel-ext"
              className="rd-stitch-ext-cancel"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>

            <button
              type="button"
              id="btn-confirm-extend-submit"
              className="rd-stitch-ext-confirm"
              onClick={handleConfirmExtension}
              disabled={confirmDisabled}
            >
              <span>
                {isSubmitting
                  ? 'Extending...'
                  : conflictWarning
                    ? 'Extension Blocked'
                    : isOpenTimer
                      ? 'Not Available'
                      : `Extend +${selectedOpt.buttonLabel}`}
              </span>
              {!isSubmitting && !conflictWarning && !isOpenTimer && (
                <ArrowRight size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}
