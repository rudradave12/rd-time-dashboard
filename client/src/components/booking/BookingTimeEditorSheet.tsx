import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  X,
} from 'lucide-react';
import {
  formatClockTime12,
  type BookingRecord,
  type GameSession,
} from '@rd-dashboard/shared';
import {
  HOUR_WHEEL_VALUES,
  MINUTE_WHEEL_VALUES,
  evaluateManualBookingSchedule,
  formatBookingDurationReadable,
  from12HourIstParts,
  getOperatingBoundsIstFromConfig,
  resolveEndTimeAfterStartChange,
  snapMinuteTo5Increment,
  to12HourIstParts,
  type EditableTimeField,
  type TimePeriod,
} from '../../utils/bookingTimeEditorModel.ts';
import { SHORT_GAP_MIN_MINUTES } from '../../utils/availabilityEngine.ts';

export interface BookingTimeEditorSheetProps {
  open: boolean;
  initialField: EditableTimeField;
  todayDateStr: string;
  dateLabel: string;
  currentStartMs: number;
  currentEndMs: number;
  currentDurationMinutes: number;
  selectedSetups: Record<string, number>;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs?: number;
  ignoreBookingId?: string;
  onCancel: () => void;
  onApply: (result: { startMs: number; endMs: number; durationMinutes: number }) => void;
}

const WHEEL_ITEM_HEIGHT = 46;

interface SwipeWheelColumnProps<T extends number | string> {
  label: string;
  items: readonly T[];
  value: T;
  formatItem: (item: T) => string;
  onChange: (next: T) => void;
  testId: string;
  align?: 'left' | 'right';
}

function SwipeWheelColumn<T extends number | string>({
  label,
  items,
  value,
  formatItem,
  onChange,
  testId,
  align = 'left',
}: SwipeWheelColumnProps<T>) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const pointerStateRef = useRef<{ active: boolean; startY: number; startScrollTop: number }>({
    active: false,
    startY: 0,
    startScrollTop: 0,
  });

  const activeIndex = useMemo(() => {
    const idx = items.indexOf(value);
    return idx >= 0 ? idx : 0;
  }, [items, value]);

  const didMountScrollRef = useRef<boolean>(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const targetTop = activeIndex * WHEEL_ITEM_HEIGHT;
    if (!didMountScrollRef.current) {
      didMountScrollRef.current = true;
      el.scrollTop = targetTop;
      return;
    }
    if (Math.abs(el.scrollTop - targetTop) > 2) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
  }, [activeIndex]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
    };
  }, []);

  const stepBy = useCallback(
    (delta: number) => {
      const nextIdx = (activeIndex + delta + items.length) % items.length;
      onChange(items[nextIdx]);
    },
    [activeIndex, items, onChange],
  );

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
    }
    settleTimerRef.current = window.setTimeout(() => {
      const idx = Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT);
      const clamped = Math.max(0, Math.min(items.length - 1, idx));
      if (items[clamped] !== value) {
        onChange(items[clamped]);
      }
      const snappedTop = clamped * WHEEL_ITEM_HEIGHT;
      if (Math.abs(el.scrollTop - snappedTop) > 1) {
        el.scrollTo({ top: snappedTop, behavior: 'smooth' });
      }
    }, 85);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || e.pointerType === 'touch') return;
    pointerStateRef.current = {
      active: true,
      startY: e.clientY,
      startScrollTop: el.scrollTop,
    };
    el.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || !pointerStateRef.current.active) return;
    const dy = e.clientY - pointerStateRef.current.startY;
    el.scrollTop = pointerStateRef.current.startScrollTop - dy;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || !pointerStateRef.current.active) return;
    pointerStateRef.current.active = false;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    handleScroll();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepBy(-1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepBy(1);
    }
  };

  return (
    <div className={`rd-te-wheel-col is-${align}`} data-testid={testId}>
      <span className="rd-te-wheel-label">{label}</span>
      <button
        type="button"
        className="rd-te-step-btn"
        onClick={() => stepBy(-1)}
        aria-label={`Previous ${label.toLowerCase()}`}
        data-testid={`${testId}-dec`}
      >
        <ChevronUp size={15} />
      </button>

      <div
        className="rd-te-wheel-viewport"
        tabIndex={0}
        role="spinbutton"
        aria-label={label}
        aria-valuetext={formatItem(value)}
        onKeyDown={handleKeyDown}
      >
        <div className="rd-te-wheel-band" aria-hidden="true" />
        <div
          ref={scrollRef}
          className="rd-te-wheel-scroller"
          onScroll={handleScroll}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div className="rd-te-wheel-spacer" aria-hidden="true" />
          <div className="rd-te-wheel-spacer" aria-hidden="true" />
          {items.map((item, idx) => {
            const dist = idx - activeIndex;
            const absDist = Math.abs(dist);
            const stateClass =
              absDist === 0 ? 'is-active' : absDist === 1 ? 'is-neighbor' : 'is-far';
            // Subtle curved arc horizontal offset inspired by Reference 1
            const arcDirection = align === 'left' ? -1 : 1;
            const arcShiftX = absDist === 0 ? 0 : arcDirection * (absDist === 1 ? 6 : 16);
            return (
              <button
                key={String(item)}
                type="button"
                tabIndex={-1}
                className={`rd-te-wheel-item ${stateClass}`}
                style={{ transform: `translate3d(${arcShiftX}px, 0, 0)` }}
                onClick={() => onChange(item)}
                aria-selected={absDist === 0}
              >
                {formatItem(item)}
              </button>
            );
          })}
          <div className="rd-te-wheel-spacer" aria-hidden="true" />
          <div className="rd-te-wheel-spacer" aria-hidden="true" />
        </div>
      </div>

      <button
        type="button"
        className="rd-te-step-btn"
        onClick={() => stepBy(1)}
        aria-label={`Next ${label.toLowerCase()}`}
        data-testid={`${testId}-inc`}
      >
        <ChevronDown size={15} />
      </button>
    </div>
  );
}

export const BookingTimeEditorSheet: React.FC<BookingTimeEditorSheetProps> = ({
  open,
  initialField,
  todayDateStr,
  dateLabel,
  currentStartMs,
  currentEndMs,
  currentDurationMinutes,
  selectedSetups,
  sessions,
  bookings,
  nowMs,
  ignoreBookingId,
  onCancel,
  onApply,
}) => {
  const [activeField, setActiveField] = useState<EditableTimeField>(initialField);
  const [draftStartMs, setDraftStartMs] = useState<number>(currentStartMs);
  const [draftEndMs, setDraftEndMs] = useState<number>(currentEndMs);
  const [draftDurationMinutes, setDraftDurationMinutes] = useState<number>(currentDurationMinutes);
  const [lastEditedField, setLastEditedField] = useState<EditableTimeField>(initialField);

  const selectedCount = useMemo(() => Object.keys(selectedSetups).length, [selectedSetups]);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setActiveField(initialField);
    setLastEditedField(initialField);
    const bounds = getOperatingBoundsIstFromConfig(nowMs ?? Date.now());
    const startParts = to12HourIstParts(currentStartMs);
    const isCustomShortGap = currentDurationMinutes < 60 || currentDurationMinutes % 30 !== 0;
    let snappedStart = from12HourIstParts(
      todayDateStr,
      startParts.hour12,
      isCustomShortGap ? startParts.minute : snapMinuteTo5Increment(startParts.minute),
      startParts.period,
    );
    const referenceNow = nowMs ?? Date.now();
    if (snappedStart < referenceNow) {
      snappedStart += 5 * 60 * 1000;
    }
    const endParts = to12HourIstParts(currentEndMs);
    const snappedEnd =
      snappedStart > currentStartMs
        ? resolveEndTimeAfterStartChange({
            newStartMs: snappedStart,
            currentDurationMinutes,
            closeMs: bounds.closeMs,
            allowShortGap: isCustomShortGap,
          })
        : {
            endMs: from12HourIstParts(
              todayDateStr,
              endParts.hour12,
              isCustomShortGap ? endParts.minute : snapMinuteTo5Increment(endParts.minute),
              endParts.period,
            ),
            durationMinutes: currentDurationMinutes,
          };

    setDraftStartMs(snappedStart);
    setDraftEndMs(snappedEnd.endMs);
    setDraftDurationMinutes(snappedEnd.durationMinutes);
  }, [open, initialField, todayDateStr, currentStartMs, currentEndMs, currentDurationMinutes, nowMs]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onCancel]);

  const activeMs = activeField === 'START' ? draftStartMs : draftEndMs;
  const activeParts = useMemo(() => {
    const parts = to12HourIstParts(activeMs);
    return {
      hour12: parts.hour12,
      minute: parts.minute,
      period: parts.period,
    };
  }, [activeMs]);

  const evaluation = useMemo(
    () =>
      evaluateManualBookingSchedule({
        editedField: lastEditedField,
        startMs: draftStartMs,
        endMs: draftEndMs,
        durationMinutes: draftDurationMinutes,
        selectedSetups,
        sessions,
        bookings,
        nowMs,
        ignoreBookingId,
      }),
    [
      lastEditedField,
      draftStartMs,
      draftEndMs,
      draftDurationMinutes,
      selectedSetups,
      sessions,
      bookings,
      nowMs,
      ignoreBookingId,
    ],
  );

  const shortGapConstraint = evaluation.shortGapConstraint;
  const shortGapEndMinute = useMemo(() => {
    if (!shortGapConstraint?.hasUpcomingBooking) return null;
    return to12HourIstParts(shortGapConstraint.latestPermittedEndMs).minute;
  }, [shortGapConstraint]);

  const minuteWheelItems = useMemo(() => {
    const set = new Set<number>(MINUTE_WHEEL_VALUES);
    set.add(activeParts.minute);
    if (activeField === 'END' && shortGapEndMinute !== null) {
      set.add(shortGapEndMinute);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [activeParts.minute, activeField, shortGapEndMinute]);

  const updateActiveTime = useCallback(
    (patch: Partial<{ hour12: number; minute: number; period: TimePeriod }>) => {
      const nextHour = patch.hour12 ?? activeParts.hour12;
      const nextMinute = patch.minute ?? activeParts.minute;
      const nextPeriod = patch.period ?? activeParts.period;
      const nextMs = from12HourIstParts(todayDateStr, nextHour, nextMinute, nextPeriod);
      const bounds = getOperatingBoundsIstFromConfig(nowMs ?? Date.now());

      if (activeField === 'START') {
        setLastEditedField('START');
        const allowCustom =
          Boolean(shortGapConstraint?.isShortGapEligible) &&
          (draftDurationMinutes < 60 || draftDurationMinutes % 30 !== 0);
        const resolved = resolveEndTimeAfterStartChange({
          newStartMs: nextMs,
          currentDurationMinutes: draftDurationMinutes,
          closeMs: bounds.closeMs,
          allowShortGap: allowCustom,
        });
        setDraftStartMs(nextMs);
        setDraftEndMs(resolved.endMs);
        setDraftDurationMinutes(resolved.durationMinutes);
      } else {
        setLastEditedField('END');
        setDraftEndMs(nextMs);
        const diff = Math.round((nextMs - draftStartMs) / 60_000);
        if (diff > 0) {
          setDraftDurationMinutes(diff);
        }
      }
    },
    [
      activeField,
      activeParts,
      draftDurationMinutes,
      draftStartMs,
      nowMs,
      shortGapConstraint?.isShortGapEligible,
      todayDateStr,
    ],
  );

  const adjustEndByMinutes = useCallback(
    (deltaMinutes: number) => {
      setActiveField('END');
      setLastEditedField('END');
      const nextEnd = draftEndMs + deltaMinutes * 60_000;
      setDraftEndMs(nextEnd);
      const diff = Math.round((nextEnd - draftStartMs) / 60_000);
      if (diff > 0) {
        setDraftDurationMinutes(diff);
      }
    },
    [draftEndMs, draftStartMs],
  );

  const handleUseShortGapBoundary = () => {
    if (
      !shortGapConstraint?.hasUpcomingBooking ||
      shortGapConstraint.maxDurationMinutes < SHORT_GAP_MIN_MINUTES
    ) {
      return;
    }
    setActiveField('END');
    setLastEditedField('END');
    setDraftEndMs(
      Math.min(
        shortGapConstraint.latestPermittedEndMs,
        draftStartMs + shortGapConstraint.maxDurationMinutes * 60_000,
      ),
    );
    setDraftDurationMinutes(shortGapConstraint.maxDurationMinutes);
  };

  const handleUseNextAvailable = () => {
    if (!evaluation.nextAvailable.valid) return;
    setLastEditedField('START');
    setDraftStartMs(evaluation.nextAvailable.startMs);
    setDraftEndMs(evaluation.nextAvailable.endMs);
    setDraftDurationMinutes(
      Math.round((evaluation.nextAvailable.endMs - evaluation.nextAvailable.startMs) / 60_000),
    );
  };

  const handleSnapSuggestedEnd = () => {
    if (!evaluation.suggestedValidEndMs || !evaluation.suggestedValidDurationMinutes) return;
    setLastEditedField('END');
    setDraftEndMs(evaluation.suggestedValidEndMs);
    setDraftDurationMinutes(evaluation.suggestedValidDurationMinutes);
  };

  const handleApply = () => {
    if (!evaluation.valid) return;
    onApply({
      startMs: evaluation.startMs,
      endMs: evaluation.endMs,
      durationMinutes: evaluation.durationMinutes,
    });
  };

  if (!open) return null;

  return (
    <div
      className="rd-te-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rd-te-sheet-title"
      data-testid="booking-time-editor-sheet"
      onClick={onCancel}
    >
      <div className="rd-te-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="rd-te-handle" aria-hidden="true" />

        {/* Sheet Header */}
        <div className="rd-te-header">
          <div className="rd-te-header-copy">
            <span className="rd-te-eyebrow">
              <Clock size={12} />
              <span>{dateLabel} · IST</span>
            </span>
            <h2 id="rd-te-sheet-title" className="rd-te-title">
              {activeField === 'START' ? 'Select Start Time' : 'Select End Time'}
            </h2>
          </div>
          <button
            type="button"
            className="rd-te-close-btn"
            onClick={onCancel}
            aria-label="Close time picker"
          >
            <X size={18} />
          </button>
        </div>

        {/* Start Time / End Time Segmented Selector */}
        <div className="rd-te-tabs" role="tablist" aria-label="Choose Start or End time">
          <button
            type="button"
            role="tab"
            aria-selected={activeField === 'START'}
            className={`rd-te-tab ${activeField === 'START' ? 'is-active' : ''}`}
            data-testid="time-editor-tab-start"
            onClick={() => setActiveField('START')}
          >
            <span className="rd-te-tab-label">Start Time</span>
            <strong className="rd-te-tab-value tabular-nums">{formatClockTime12(draftStartMs)}</strong>
          </button>

          <span className="rd-te-tabs-arrow" aria-hidden="true">
            <ArrowRight size={15} />
          </span>

          <button
            type="button"
            role="tab"
            aria-selected={activeField === 'END'}
            className={`rd-te-tab ${activeField === 'END' ? 'is-active' : ''}`}
            data-testid="time-editor-tab-end"
            onClick={() => setActiveField('END')}
          >
            <span className="rd-te-tab-label">End Time</span>
            <strong className="rd-te-tab-value tabular-nums">{formatClockTime12(draftEndMs)}</strong>
          </button>
        </div>

        {/* Curved Warm-Cream Scrolling Dial Inspired by Reference 1 */}
        <div
          className="rd-te-drum"
          aria-label={`Scroll to adjust ${activeField === 'START' ? 'Start' : 'End'} Time`}
        >
          <div className="rd-te-arc rd-te-arc-left" aria-hidden="true" />
          <div className="rd-te-arc rd-te-arc-right" aria-hidden="true" />
          <div className="rd-te-center-jewel" aria-hidden="true" />

          <SwipeWheelColumn
            label="Hour"
            items={HOUR_WHEEL_VALUES}
            value={activeParts.hour12}
            formatItem={(h) => String(h).padStart(2, '0')}
            onChange={(hour12) => updateActiveTime({ hour12 })}
            testId="time-editor-wheel-hour"
            align="left"
          />

          <div className="rd-te-colon" aria-hidden="true">
            :
          </div>

          <SwipeWheelColumn
            label="Min"
            items={minuteWheelItems}
            value={activeParts.minute}
            formatItem={(m) => String(m).padStart(2, '0')}
            onChange={(minute) => updateActiveTime({ minute })}
            testId="time-editor-wheel-minute"
            align="right"
          />

          <div className="rd-te-period-col" data-testid="time-editor-period">
            <span className="rd-te-wheel-label">AM / PM</span>
            <div className="rd-te-period-stack" role="radiogroup" aria-label="AM or PM">
              {(['AM', 'PM'] as const).map((period) => (
                <button
                  key={period}
                  type="button"
                  role="radio"
                  aria-checked={activeParts.period === period}
                  className={`rd-te-period-btn ${activeParts.period === period ? 'is-active' : ''}`}
                  data-testid={`time-editor-period-${period.toLowerCase()}`}
                  onClick={() => updateActiveTime({ period })}
                >
                  {period}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 5-Minute Preparation Buffer Helper (shown whenever an upcoming confirmed booking constrains the slot) */}
        {shortGapConstraint?.hasUpcomingBooking && (
          <div className="rd-te-gap-bar" data-testid="time-editor-prep-gap-bar">
            <div className="rd-te-gap-copy">
              <strong>
                5m prep gap before {shortGapConstraint.nextBookingStartLabel}
                {shortGapConstraint.earliestBookingStationName
                  ? ` (${shortGapConstraint.earliestBookingStationName})`
                  : ''}
              </strong>
              <span>
                Latest valid end: <b className="tabular-nums">{shortGapConstraint.latestPermittedEndLabel}</b>
              </span>
            </div>
            <div className="rd-te-gap-actions">
              {activeField === 'END' && (
                <>
                  <button
                    type="button"
                    className="rd-te-gap-nudge-btn"
                    onClick={() => adjustEndByMinutes(-1)}
                    aria-label="Subtract 1 minute from end time"
                    data-testid="time-editor-end-minus-1m"
                  >
                    −1m
                  </button>
                  <button
                    type="button"
                    className="rd-te-gap-nudge-btn"
                    onClick={() => adjustEndByMinutes(1)}
                    aria-label="Add 1 minute to end time"
                    data-testid="time-editor-end-plus-1m"
                  >
                    +1m
                  </button>
                </>
              )}
              {shortGapConstraint.maxDurationMinutes >= SHORT_GAP_MIN_MINUTES &&
                draftEndMs !== shortGapConstraint.latestPermittedEndMs &&
                !(
                  !evaluation.valid &&
                  evaluation.suggestedValidEndMs === shortGapConstraint.latestPermittedEndMs
                ) && (
                  <button
                    type="button"
                    className="rd-te-gap-fill-btn"
                    onClick={handleUseShortGapBoundary}
                    data-testid="time-editor-fill-gap-end"
                  >
                    Fill until {shortGapConstraint.latestPermittedEndLabel}
                  </button>
                )}
            </div>
          </div>
        )}

        {/* Live Validation & Calculated Duration Status */}
        <div
          className={`rd-te-status ${evaluation.valid ? 'is-valid' : 'is-error'}`}
          role={evaluation.valid ? 'status' : 'alert'}
          data-testid="time-editor-validation"
        >
          {evaluation.valid ? (
            <div className="rd-te-status-row">
              <CheckCircle2 size={16} className="rd-te-status-icon" />
              <div className="rd-te-status-copy">
                <strong className="tabular-nums">
                  {evaluation.startTimeLabel} → {evaluation.endTimeLabel} · {evaluation.durationLabel}
                </strong>
                <span>
                  {selectedCount > 0
                    ? `Available for all ${selectedCount} selected ${selectedCount === 1 ? 'setup' : 'setups'}.`
                    : 'Valid duration within operating hours (10:00 AM – 11:30 PM IST).'}
                </span>
              </div>
            </div>
          ) : (
            <div className="rd-te-status-stack">
              <div className="rd-te-status-row">
                <AlertTriangle size={16} className="rd-te-status-icon" />
                <div className="rd-te-status-copy">
                  <strong>Invalid Time Range</strong>
                  <span>{evaluation.reason}</span>
                </div>
              </div>

              {evaluation.suggestedValidEndMs && evaluation.suggestedValidDurationMinutes ? (
                <button
                  type="button"
                  className="rd-te-suggest-btn"
                  onClick={handleSnapSuggestedEnd}
                  data-testid="time-editor-snap-valid-end"
                >
                  <Clock size={14} />
                  <span>
                    Adjust End to {formatClockTime12(evaluation.suggestedValidEndMs)} (
                    {formatBookingDurationReadable(evaluation.suggestedValidDurationMinutes)})
                  </span>
                </button>
              ) : evaluation.nextAvailable.valid ? (
                <button
                  type="button"
                  className="rd-te-suggest-btn"
                  onClick={handleUseNextAvailable}
                  data-testid="time-editor-use-next-available"
                >
                  <Clock size={14} />
                  <span>
                    Next Available: {evaluation.nextAvailable.startTimeLabel} –{' '}
                    {evaluation.nextAvailable.endTimeLabel}
                  </span>
                </button>
              ) : (
                <p className="rd-te-no-slot-msg">
                  No valid booking time is available today for all selected setups.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Sheet Footer: Cancel & High-Contrast Apply */}
        <div className="rd-te-footer">
          <button
            type="button"
            className="rd-te-btn-cancel"
            onClick={onCancel}
            data-testid="time-editor-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="rd-te-btn-apply"
            onClick={handleApply}
            disabled={!evaluation.valid}
            data-testid="time-editor-apply"
          >
            Done · Apply Time
          </button>
        </div>
      </div>
    </div>
  );
};
