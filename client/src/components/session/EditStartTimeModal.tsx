import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  CirclePlay,
  CircleStop,
  Clock,
  Gamepad2,
  LockKeyhole,
  MoveVertical,
  X,
  Zap,
} from 'lucide-react';
import { getPublicSetupName, type BookingRecord, type GameSession } from '@rd-dashboard/shared';
import { CloudOperationError, editSessionStartTimeApi } from '../../services/api.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import {
  START_TIME_CORRECTION_PRESETS,
  computeEditTimePreview,
  formatDurationCompact,
  getActiveCorrectionPreset,
  indiaParts,
  shiftIsoMinutes,
  to12,
  toIndiaIso,
} from '../../utils/editStartTime.ts';
import { formatClockTime12 } from '../../utils/timeFormat.js';
import '../../styles/edit-time-stitch.css';

export interface EditStartTimeModalProps {
  session: GameSession | null;
  onClose: () => void;
  onSuccess: () => void;
  /** Optional upcoming reservations for proactive overlap warnings. */
  upcomingBookings?: BookingRecord[];
  /** Optional clock override for deterministic live/preview rendering. */
  previewNow?: number;
  /** Optional preview callback so /prototype exercises the exact same UI without hitting backend. */
  onPreviewSave?: (newStartIso: string) => void;
}

const HOURS_LIST = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MINS_LIST = Array.from({ length: 60 }, (_, index) => index);
const AMPM_LIST: Array<'AM' | 'PM'> = ['AM', 'PM'];
const WHEEL_ITEM_HEIGHT = 36;
const WHEEL_CENTER_OFFSET = 54; // (144 - 36) / 2

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

interface WheelColumnProps<T extends string | number> {
  label: string;
  items: readonly T[];
  activeIdx: number;
  formatItem: (value: T) => string;
  onSelectIdx: (nextIdx: number) => void;
  disabled?: boolean;
}

function WheelColumn<T extends string | number>({
  label,
  items,
  activeIdx,
  formatItem,
  onSelectIdx,
  disabled = false,
}: WheelColumnProps<T>) {
  const dragRef = useRef<{ active: boolean; startY: number; startIdx: number }>({
    active: false,
    startY: 0,
    startIdx: activeIdx,
  });
  const colRef = useRef<HTMLDivElement | null>(null);
  const maxIdx = items.length - 1;

  useEffect(() => {
    const el = colRef.current;
    if (!el || disabled) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const dir = event.deltaY > 0 ? 1 : -1;
      const next = Math.max(0, Math.min(maxIdx, activeIdx + dir));
      if (next !== activeIdx) onSelectIdx(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [activeIdx, disabled, maxIdx, onSelectIdx]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    dragRef.current = { active: true, startY: event.clientY, startIdx: activeIdx };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active || disabled) return;
    const dy = dragRef.current.startY - event.clientY;
    const step = Math.round(dy / 28);
    const next = Math.max(0, Math.min(maxIdx, dragRef.current.startIdx + step));
    if (next !== activeIdx) onSelectIdx(next);
  };

  const handlePointerEnd = () => {
    dragRef.current.active = false;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, activeIdx - 1);
      if (next !== activeIdx) onSelectIdx(next);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = Math.min(maxIdx, activeIdx + 1);
      if (next !== activeIdx) onSelectIdx(next);
    }
  };

  const translateY = WHEEL_CENTER_OFFSET - activeIdx * WHEEL_ITEM_HEIGHT;

  return (
    <div
      ref={colRef}
      className="rd-et-wheel-col"
      role="spinbutton"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled}
      aria-valuemin={0}
      aria-valuemax={maxIdx}
      aria-valuenow={activeIdx}
      aria-valuetext={formatItem(items[activeIdx])}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onKeyDown={handleKeyDown}
    >
      <div
        className="rd-et-wheel-track"
        style={{ transform: `translateY(${translateY}px)` }}
      >
        {items.map((item, idx) => {
          const dist = Math.abs(idx - activeIdx);
          const stateClass =
            dist === 0 ? 'is-active' : dist === 1 ? 'is-near' : 'is-far';
          return (
            <div
              key={String(item)}
              className={`rd-et-wheel-item ${stateClass}`}
              onClick={(event) => {
                event.stopPropagation();
                if (!disabled && idx !== activeIdx) onSelectIdx(idx);
              }}
            >
              {formatItem(item)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function EditStartTimeModal(props: EditStartTimeModalProps) {
  useModalScrollLock(Boolean(props.session));
  if (!props.session) return null;
  return (
    <EditStartTimeModalContent
      key={props.session.id}
      {...props}
      session={props.session}
    />
  );
}

interface EditStartTimeModalContentProps extends EditStartTimeModalProps {
  session: GameSession;
}

function EditStartTimeModalContent({
  session,
  onClose,
  onSuccess,
  upcomingBookings,
  previewNow,
  onPreviewSave,
}: EditStartTimeModalContentProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const authoritativeStartIso = session.actualStartTime || session.startTime;

  const [proposedStartIso, setProposedStartIso] = useState<string>(authoritativeStartIso);
  const [openedVersion] = useState<number | undefined>(session.version);
  const [activeTab, setActiveTab] = useState<'start' | 'end'>('start');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmAutoEnd, setConfirmAutoEnd] = useState(false);
  const [conflictOverrideReady, setConflictOverrideReady] = useState(false);
  const [saveSuccessText, setSaveSuccessText] = useState<string | null>(null);
  const savingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saving, onClose]);

  const nowMs = previewNow ?? Date.now();

  const wheelSelection = useMemo(() => {
    if (!proposedStartIso) return { hourIdx: 0, minIdx: 0, ampmIdx: 0 };
    const parts = indiaParts(proposedStartIso);
    const clock12 = to12(parts.hour);
    return {
      hourIdx: Math.max(0, clock12.hour - 1),
      minIdx: Math.max(0, Math.min(59, parts.minute)),
      ampmIdx: clock12.period === 'PM' ? 1 : 0,
    };
  }, [proposedStartIso]);

  const preview = useMemo(() => {
    if (!proposedStartIso) return null;
    return computeEditTimePreview({
      session,
      proposedStartIso,
      nowMs,
      upcomingBookings,
    });
  }, [session, proposedStartIso, nowMs, upcomingBookings]);

  if (!preview) return null;

  const setupName = getPublicSetupName(session.stationId, session.stationName);
  const activePreset = getActiveCorrectionPreset(preview.currentStartIso, proposedStartIso);
  const hasConcurrentUpdate =
    typeof openedVersion === 'number' &&
    typeof session.version === 'number' &&
    session.version !== openedVersion;
  const expectedVersion = openedVersion ?? session.version;
  const canEdit = !preview.isPaused && !preview.isInactive && !saving && !saveSuccessText;

  const resetConfirmationStates = () => {
    setError(null);
    setConfirmAutoEnd(false);
    setConflictOverrideReady(false);
  };

  const updateFromWheel = (hourIdx: number, minIdx: number, ampmIdx: number) => {
    resetConfirmationStates();
    const nextIso = toIndiaIso(
      preview.currentStartIso,
      HOURS_LIST[hourIdx],
      MINS_LIST[minIdx],
      AMPM_LIST[ampmIdx],
    );
    setProposedStartIso(nextIso);
  };

  const applyPreset = (deltaMinutes: -5 | -10 | -15) => {
    if (!canEdit) return;
    resetConfirmationStates();
    setActiveTab('start');
    setProposedStartIso(shiftIsoMinutes(preview.currentStartIso, deltaMinutes));
  };

  const executeSave = async (overrideConflict: boolean) => {
    if (savingRef.current || saving || saveSuccessText) return;
    if (preview.isInactive) {
      setError('Cannot edit start time of an inactive session.');
      return;
    }
    if (preview.isPaused) {
      setError('Resume this session before correcting its start time.');
      return;
    }
    if (!preview.isValid) {
      setError(preview.validationMessage || 'Please select a valid start time.');
      return;
    }
    if (preview.isAtAutoEndThreshold && !confirmAutoEnd) {
      setConfirmAutoEnd(true);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const nextStartText = formatClockTime12(preview.proposedStartIso);
      const nextEndText = preview.proposedEndIso ? formatClockTime12(preview.proposedEndIso) : 'Open Ended';
      if (onPreviewSave) {
        onPreviewSave(proposedStartIso);
        setSaveSuccessText(`Updated to ${nextStartText} → ${nextEndText}`);
        onSuccess();
        onClose();
        return;
      }
      await editSessionStartTimeApi(session.id, proposedStartIso, {
        expectedVersion,
        overrideConflict,
      });
      setSaveSuccessText(`Updated to ${nextStartText} → ${nextEndText}`);
      onSuccess();
      closeTimerRef.current = window.setTimeout(() => {
        onClose();
      }, 420);
    } catch (reason: unknown) {
      if (reason instanceof CloudOperationError && reason.isConflict) {
        const conflictRecord =
          reason.conflictData && typeof reason.conflictData === 'object'
            ? (reason.conflictData as Record<string, unknown>)
            : null;
        setConflictOverrideReady(conflictRecord?.allowOverride === true);
      }
      const msg = reason instanceof Error ? reason.message : '';
      setError(msg || 'Could not update the session start time.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    await executeSave(false);
  };

  const currentStartText = formatClockTime12(preview.currentStartIso);
  const proposedStartText = formatClockTime12(preview.proposedStartIso);
  const currentEndText = preview.currentEndIso ? formatClockTime12(preview.currentEndIso) : 'Open Ended';
  const proposedEndText = preview.proposedEndIso ? formatClockTime12(preview.proposedEndIso) : 'Open Ended';

  const playedMin = Math.floor(preview.elapsedSeconds / 60);
  const heroMetaText = !preview.isValid
    ? preview.isPaused
      ? 'PAUSED · RESUME TO EDIT START TIME'
      : preview.isInactive
        ? 'SESSION INACTIVE · READ ONLY'
        : 'INVALID START TIME · ADJUST TO CONTINUE'
    : preview.isOpenTimer
      ? `${formatDurationCompact(playedMin)} PLAYED · OPEN ENDED`
      : preview.remainingSeconds !== null && preview.remainingSeconds < 0
        ? `${formatDurationCompact(playedMin)} PLAYED · ${formatDurationCompact(Math.abs(preview.remainingSeconds) / 60)} OVERDUE · ${formatDurationCompact(preview.totalDurationMinutes ?? 0)} TOTAL`
        : `${formatDurationCompact(playedMin)} PLAYED · ${formatDurationCompact((preview.remainingSeconds ?? 0) / 60)} LEFT · ${formatDurationCompact(preview.totalDurationMinutes ?? 0)} TOTAL`;

  const barPct = preview.progressPercent ?? Math.min(100, Math.max(16, Math.round((playedMin / 120) * 100)));
  const barWidthPct = Math.max(16, barPct);
  const progressHeadline = preview.isOpenTimer
    ? `Open · ${formatDurationCompact(playedMin)} played`
    : !preview.isValid
      ? 'Invalid time window'
      : preview.remainingSeconds !== null && preview.remainingSeconds < 0
        ? `100% · ${formatDurationCompact(Math.abs(preview.remainingSeconds) / 60)} overdue`
        : `${barPct}% · ${formatDurationCompact((preview.remainingSeconds ?? 0) / 60)} left`;

  const deltaBadgeText =
    preview.deltaMinutes === 0
      ? `${formatDurationCompact(playedMin)} played`
      : `${preview.deltaMinutes > 0 ? '+' : ''}${preview.deltaMinutes}m start`;

  return createPortal(
    <div
      className="rd-et-backdrop"
      data-scroll-lock-overlay="true"
      onClick={() => {
        if (!saving) onClose();
      }}
      role="presentation"
    >
      <div className="rd-et-container" onClick={(event) => event.stopPropagation()}>
        {/* Top Context Bar */}
        <div className="rd-et-topbar">
          <div className="rd-et-brand-row">
            <div className="rd-et-logo" aria-hidden="true">
              <Clock size={16} strokeWidth={2.4} />
            </div>
            <div>
              <span className="rd-et-eyebrow">RD TIME · TIME CORRECTION</span>
              <span className="rd-et-sub">
                Now {formatClockTime12(new Date(nowMs).toISOString())} · IST (+05:30)
              </span>
            </div>
          </div>
          {session.tokenDisplay && (
            <span className="rd-et-token-pill tabular-nums">{session.tokenDisplay}</span>
          )}
        </div>

        {/* Obsidian Dot-Matrix Squircle Shell */}
        <form
          className="rd-et-shell"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-start-time-title"
          onSubmit={handleSave}
        >
          {/* Glossy Orange Hero Card */}
          <div className="rd-et-hero">
            <div className="rd-et-hero-top">
              <div className="rd-et-hero-identity">
                <div className="rd-et-hero-icon" aria-hidden="true">
                  <Gamepad2 size={18} strokeWidth={2.2} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <span id="edit-start-time-title" className="rd-et-hero-station">
                    {setupName}
                  </span>
                  <span className="rd-et-hero-customer">
                    {session.customerName || 'Walk-in Guest'} · {session.playerCount}{' '}
                    {session.playerCount === 1 ? 'Player' : 'Players'}
                  </span>
                </div>
              </div>

              <button
                type="button"
                className="rd-et-close-btn"
                onClick={onClose}
                disabled={saving}
                aria-label="Close time editor"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-et-hero-center">
              <span className="rd-et-hero-pill">
                {preview.isOpenTimer
                  ? 'Edit Open Start Time'
                  : preview.isAdvance
                    ? 'Advance Booking · Start Only'
                    : 'Edit Session Time'}
              </span>

              <div className="rd-et-hero-window">
                <span className="rd-et-hero-time" data-testid="edit-time-hero-start">
                  {proposedStartText}
                </span>
                <ArrowRight size={18} strokeWidth={2.4} aria-hidden="true" />
                <span className="rd-et-hero-time" data-testid="edit-time-hero-end">
                  {proposedEndText}
                </span>
              </div>
              <p className="rd-et-hero-meta">{heroMetaText}</p>
            </div>
          </div>

          {/* Overlapping Segmented Pills (START TIME / END TIME) */}
          <div className="rd-et-tabs-wrap">
            <div className="rd-et-tabs" role="tablist" aria-label="Time anchor overview">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'start'}
                className={`rd-et-tab ${activeTab === 'start' ? 'is-active' : 'is-idle'}`}
                onClick={() => setActiveTab('start')}
              >
                <CirclePlay size={17} strokeWidth={2.2} aria-hidden="true" />
                <span className="rd-et-tab-text">
                  <span className="rd-et-tab-label">Start Time</span>
                  <span className="rd-et-tab-val">{proposedStartText}</span>
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'end'}
                className={`rd-et-tab ${activeTab === 'end' ? 'is-active' : 'is-idle'}`}
                onClick={() => setActiveTab('end')}
              >
                <CircleStop size={17} strokeWidth={2.2} aria-hidden="true" />
                <span className="rd-et-tab-text">
                  <span className="rd-et-tab-label">
                    {preview.isOpenTimer ? 'Open Timer' : 'Auto End'}
                  </span>
                  <span className="rd-et-tab-val">{proposedEndText}</span>
                </span>
              </button>
            </div>
          </div>

          {/* Current vs Proposed Readout + Quick -5/-10/-15 Correction Presets + Wheel Picker */}
          <div className="rd-et-card">
            <div className="rd-et-compare-strip">
              <div className="rd-et-compare-box">
                <span className="rd-et-compare-k">Current Start</span>
                <span className="rd-et-compare-v">{currentStartText}</span>
              </div>
              <div className={`rd-et-compare-box ${preview.hasChange ? 'is-changed' : ''}`}>
                <span className="rd-et-compare-k">Proposed Start</span>
                <span
                  className={`rd-et-compare-v ${preview.hasChange ? 'is-accent' : ''}`}
                  data-testid="edit-time-proposed-start"
                >
                  {proposedStartText}
                </span>
              </div>
              {!preview.isOpenTimer && (
                <>
                  <div className="rd-et-compare-box">
                    <span className="rd-et-compare-k">Current End</span>
                    <span className="rd-et-compare-v">{currentEndText}</span>
                  </div>
                  <div
                    className={`rd-et-compare-box ${
                      preview.hasChange && !preview.isAdvance ? 'is-changed' : ''
                    }`}
                  >
                    <span className="rd-et-compare-k">
                      {preview.isAdvance ? 'Locked End' : 'Recalculated End'}
                    </span>
                    <span
                      className={`rd-et-compare-v ${
                        preview.hasChange && !preview.isAdvance ? 'is-accent' : ''
                      }`}
                      data-testid="edit-time-proposed-end"
                    >
                      {proposedEndText}
                    </span>
                  </div>
                </>
              )}
            </div>

            {activeTab === 'start' ? (
              <>
                <div className="rd-et-card-head">
                  <div className="rd-et-card-title-row">
                    <MoveVertical size={15} color="#FFAA65" aria-hidden="true" />
                    <span>Swipe Start Time</span>
                  </div>
                  <span className="rd-et-card-hint">Drag / Scroll · IST</span>
                </div>

                {/* Required Quick Time Adjustment Presets: -5 / -10 / -15 MIN */}
                <div
                  className="rd-et-preset-row"
                  role="group"
                  aria-label="Quick start-time corrections"
                >
                  {START_TIME_CORRECTION_PRESETS.map((delta) => {
                    const isActive = activePreset === delta;
                    return (
                      <button
                        key={delta}
                        type="button"
                        className={`rd-et-preset-btn ${isActive ? 'is-active' : ''}`}
                        aria-pressed={isActive}
                        disabled={!canEdit}
                        onClick={() => applyPreset(delta)}
                      >
                        −{Math.abs(delta)} MIN
                      </button>
                    );
                  })}
                </div>

                {/* 3-Column Swipeable Wheel Picker (Hour | Minute | AM/PM) */}
                <div
                  className={`rd-et-wheel-stage ${!canEdit ? 'is-disabled' : ''}`}
                  aria-label="Swipeable start time wheel"
                >
                  <div className="rd-et-wheel-highlight" aria-hidden="true" />

                  <WheelColumn
                    label="Hour"
                    items={HOURS_LIST}
                    activeIdx={wheelSelection.hourIdx}
                    formatItem={(v) => pad2(v)}
                    disabled={!canEdit}
                    onSelectIdx={(idx) =>
                      updateFromWheel(idx, wheelSelection.minIdx, wheelSelection.ampmIdx)
                    }
                  />

                  <WheelColumn
                    label="Minute"
                    items={MINS_LIST}
                    activeIdx={wheelSelection.minIdx}
                    formatItem={(v) => pad2(v)}
                    disabled={!canEdit}
                    onSelectIdx={(idx) =>
                      updateFromWheel(wheelSelection.hourIdx, idx, wheelSelection.ampmIdx)
                    }
                  />

                  <WheelColumn
                    label="AM or PM"
                    items={AMPM_LIST}
                    activeIdx={wheelSelection.ampmIdx}
                    formatItem={(v) => v}
                    disabled={!canEdit}
                    onSelectIdx={(idx) =>
                      updateFromWheel(wheelSelection.hourIdx, wheelSelection.minIdx, idx)
                    }
                  />
                </div>
              </>
            ) : (
              <div className="rd-et-readonly-panel">
                <div className="rd-et-readonly-icon" aria-hidden="true">
                  <LockKeyhole size={18} />
                </div>
                <strong className="rd-et-readonly-value">{proposedEndText}</strong>
                <p className="rd-et-readonly-copy">
                  {preview.isOpenTimer
                    ? 'Open Timer sessions run until ended manually, so no fixed end time applies.'
                    : preview.isAdvance
                      ? 'Advance bookings keep their scheduled end window locked. Only the actual start time can be corrected.'
                      : 'Planned duration stays unchanged. End time recalculates automatically whenever you adjust the start time. Use Extend Session to add duration.'}
                </p>
                <button
                  type="button"
                  className="rd-et-back-to-start"
                  onClick={() => setActiveTab('start')}
                >
                  Edit Start Time
                </button>
              </div>
            )}
          </div>

          {/* Glossy 3D Capsule Progress Bar */}
          <div className="rd-et-card">
            <div className="rd-et-progress-head">
              <div className="rd-et-progress-title-row">
                <Zap
                  size={15}
                  fill="currentColor"
                  color={preview.tone === 'danger' ? '#FFDAD6' : '#FFAA65'}
                  aria-hidden="true"
                />
                <span className="rd-et-progress-title">{progressHeadline}</span>
              </div>
              <span
                className={`rd-et-progress-badge ${
                  preview.tone === 'danger' ? 'is-danger' : ''
                }`}
              >
                {deltaBadgeText}
              </span>
            </div>

            <div className="rd-et-capsule-track">
              <div
                className={`rd-et-capsule-fill ${
                  preview.tone === 'danger' ? 'is-reduce' : 'is-add'
                }`}
                style={{ width: `${barWidthPct}%` }}
              >
                <span className="rd-et-capsule-label">
                  {preview.isOpenTimer ? formatDurationCompact(playedMin) : `${barPct}%`}
                </span>
              </div>
            </div>

            <div className="rd-et-scale-ticks">
              <span>{proposedStartText}</span>
              <span>{preview.isOpenTimer ? 'LIVE' : '50%'}</span>
              <span>{proposedEndText}</span>
            </div>
          </div>

          {/* Paused / Validation / Auto-End Threshold / Conflict / Success Feedback */}
          {hasConcurrentUpdate && !preview.isPaused && !preview.isInactive && !saveSuccessText && (
            <div className="rd-et-alert is-warning" role="status" data-testid="edit-time-concurrent-warning">
              <AlertCircle size={16} />
              <span>This session updated in the background. Reopen the editor before saving if timings changed.</span>
            </div>
          )}

          {preview.isPaused && (
            <div className="rd-et-alert is-warning" role="status">
              <AlertCircle size={16} />
              <span>Resume this session first to preserve pause interval accuracy.</span>
            </div>
          )}

          {!preview.isPaused && !preview.isValid && preview.validationMessage && (
            <div className="rd-et-alert is-error" role="alert">
              <AlertCircle size={16} />
              <span>{preview.validationMessage}</span>
            </div>
          )}

          {!preview.isPaused && preview.isValid && preview.isAtAutoEndThreshold && !saveSuccessText && (
            <div className="rd-et-alert is-warning" role="alert" data-testid="edit-time-auto-end-warning">
              <AlertCircle size={16} />
              <span>
                {preview.autoEndThresholdReason === 'CLOSING_BOUNDARY'
                  ? 'This places the session at or past 11:30 PM IST close and will end it immediately.'
                  : `Adjusted end exceeds the +10m auto-end threshold (${formatClockTime12(preview.autoEndThresholdIso)}). Saving will close this session immediately.`}
                {confirmAutoEnd ? ' Tap Confirm & Save below to proceed.' : ''}
              </span>
            </div>
          )}

          {!preview.isPaused && preview.isValid && preview.conflictingBooking && !error && !saveSuccessText && (
            <div className="rd-et-alert is-warning" role="status" data-testid="edit-time-booking-conflict-warning">
              <AlertCircle size={16} />
              <span>
                Overlaps {preview.conflictingBooking.customerName || 'upcoming'}&apos;s{' '}
                {formatClockTime12(preview.conflictingBooking.scheduledStartTime)} reservation.
              </span>
            </div>
          )}

          {error && preview.isValid && (
            <div className="rd-et-alert is-error" role="alert">
              <AlertCircle size={16} />
              <span>{error}</span>
              {conflictOverrideReady && isAdmin && (
                <button
                  type="button"
                  className="rd-et-alert-action"
                  disabled={saving}
                  onClick={() => void executeSave(true)}
                >
                  Save Anyway
                </button>
              )}
            </div>
          )}

          {saveSuccessText && (
            <div className="rd-et-alert is-success" role="status" data-testid="edit-time-save-feedback">
              <CheckCircle2 size={16} />
              <span>{saveSuccessText}</span>
            </div>
          )}

          {/* Bottom Pill Action Bar */}
          <div className="rd-et-footer">
            <button
              type="button"
              className="rd-et-btn-cancel"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>

            <button
              type="submit"
              className={`rd-et-btn-save ${confirmAutoEnd ? 'is-danger-confirm' : ''}`}
              disabled={saving || preview.isPaused || preview.isInactive || !preview.isValid || Boolean(saveSuccessText)}
            >
              <span>
                {saving
                  ? 'Saving…'
                  : saveSuccessText
                    ? 'Saved'
                    : confirmAutoEnd
                      ? 'Confirm & Save'
                      : 'Save Time'}
              </span>
              {!saving && <Check size={17} strokeWidth={2.5} aria-hidden="true" />}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
