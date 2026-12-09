import React, { useMemo } from 'react';
import { Calendar, Clock, Check, Infinity as InfinityIcon } from 'lucide-react';
import { 
  STANDARD_BOOKING_SLOTS, 
  formatClockTime12, 
  formatSlot12, 
  formatDurationHuman, 
  getOperatingDayLimits 
} from '@rd-dashboard/shared';
import { DurationStepper } from './DurationStepper.tsx';

export interface MultiSlotTimePickerProps {
  mode: 'FIXED' | 'OPEN_TIMER';
  // Selected start time ISO or date
  startIso: string;
  // Selected duration in minutes (for FIXED mode)
  durationMinutes: number;
  // Callback when start time and/or duration changes
  onChange: (newStartIso: string, newDurationMinutes: number) => void;
  // Accent color for styling
  accentColor?: string;
  // Target date (defaults to today)
  targetDate?: Date;
}

export const MultiSlotTimePicker: React.FC<MultiSlotTimePickerProps> = ({
  mode,
  startIso,
  durationMinutes,
  onChange,
  accentColor = 'var(--accent-purple)',
  targetDate = new Date()
}) => {
  const isFixed = mode === 'FIXED';

  // Base day for slots
  const baseDate = useMemo(() => {
    if (startIso) {
      const d = new Date(startIso);
      if (!isNaN(d.getTime())) return d;
    }
    return targetDate;
  }, [startIso, targetDate]);

  const { closeMidnight } = useMemo(() => getOperatingDayLimits(baseDate), [baseDate]);

  // Generate the 28 actual slot dates for baseDate
  const slots = useMemo(() => {
    const y = baseDate.getFullYear();
    const m = baseDate.getMonth();
    const d = baseDate.getDate();

    return STANDARD_BOOKING_SLOTS.map((slot, index) => {
      const slotStart = new Date(y, m, d, slot.hour, slot.minute, 0, 0);
      const slotEnd = new Date(slotStart.getTime() + 30 * 60000);
      return {
        index,
        label: slot.label,
        start: slotStart,
        end: slotEnd,
        startMs: slotStart.getTime(),
        endMs: slotEnd.getTime(),
        startIso: slotStart.toISOString(),
      };
    });
  }, [baseDate]);

  // Current selected start slot index
  const currentStartMs = useMemo(() => {
    if (!startIso) return slots[0]?.startMs || Date.now();
    const t = new Date(startIso).getTime();
    return isNaN(t) ? slots[0]?.startMs || Date.now() : t;
  }, [startIso, slots]);

  const selectedStartIndex = useMemo(() => {
    const found = slots.findIndex(s => Math.abs(s.startMs - currentStartMs) < 60000);
    return found >= 0 ? found : 0;
  }, [slots, currentStartMs]);

  // Calculate current end time
  const currentEndMs = useMemo(() => {
    if (!isFixed) return null;
    return currentStartMs + durationMinutes * 60000;
  }, [isFixed, currentStartMs, durationMinutes]);

  // Selected slots count for Fixed mode (duration / 30)
  const selectedSlotsCount = useMemo(() => {
    if (!isFixed) return 1;
    return Math.max(1, Math.round(durationMinutes / 30));
  }, [isFixed, durationMinutes]);

  const selectedEndIndex = useMemo(() => {
    if (!isFixed) return selectedStartIndex;
    return Math.min(slots.length - 1, selectedStartIndex + selectedSlotsCount - 1);
  }, [isFixed, selectedStartIndex, selectedSlotsCount, slots.length]);

  // Maximum allowed duration for the currently selected start slot before 11:30 PM closing (max 5 hours / 300 min)
  const maxAllowedDurationForStart = useMemo(() => {
    const startSlot = slots[selectedStartIndex];
    if (!startSlot) return 60;
    const diffMin = Math.floor((closeMidnight.getTime() - startSlot.startMs) / 60000);
    return Math.max(60, Math.min(300, diffMin));
  }, [slots, selectedStartIndex, closeMidnight]);

  // Handle slot click
  const handleSlotClick = (index: number) => {
    const clickedSlot = slots[index];
    if (!clickedSlot) return;

    if (!isFixed) {
      // OPEN TIMER: clicking simply sets the start slot
      onChange(clickedSlot.startIso, 0);
      return;
    }

    // FIXED TIME:
    // If clicking before current start, move start there and preserve or adjust duration
    if (index < selectedStartIndex) {
      const maxForNewStart = Math.min(300, Math.floor((closeMidnight.getTime() - clickedSlot.startMs) / 60000));
      const adjustedDuration = Math.min(durationMinutes, maxForNewStart);
      onChange(clickedSlot.startIso, Math.max(60, adjustedDuration));
      return;
    }

    // If clicking the current start slot, reset to 60 min (minimum 1 hour)
    if (index === selectedStartIndex) {
      onChange(clickedSlot.startIso, 60);
      return;
    }

    // If clicking after start slot: staff is selecting a range from selectedStartIndex to index!
    const slotSpan = index - selectedStartIndex + 1;
    let calculatedDuration = slotSpan * 30;
    if (calculatedDuration < 60) calculatedDuration = 60;
    if (calculatedDuration > 300) calculatedDuration = 300;
    const maxForStart = Math.min(300, Math.floor((closeMidnight.getTime() - slots[selectedStartIndex].startMs) / 60000));

    if (calculatedDuration <= maxForStart) {
      onChange(slots[selectedStartIndex].startIso, calculatedDuration);
    } else {
      // Cap at max possible before 11:30 PM closing
      onChange(slots[selectedStartIndex].startIso, Math.max(60, Math.min(300, maxForStart)));
    }
  };

  // Handle duration stepper delta
  const handleDurationChange = (newDuration: number) => {
    const safeDuration = Math.min(newDuration, maxAllowedDurationForStart);
    onChange(slots[selectedStartIndex]?.startIso || startIso, safeDuration);
  };

  return (
    <div className="multi-slot-picker" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {/* 1. Operating Hours Header (TODAY 10:00 AM → 11:30 PM) */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0.5rem 0.75rem',
        background: 'rgba(255, 255, 255, 0.03)',
        borderRadius: '6px',
        border: '1px solid var(--border-subtle)',
        fontSize: '0.75rem'
      }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
          <Calendar size={13} color={accentColor} />
          OPERATING HOURS
        </span>
        <strong style={{ color: 'var(--text-primary)', letterSpacing: '0.04em' }}>
          10:00 AM → 11:30 PM
        </strong>
      </div>

      {/* 2. Slot Selection Grid (10:00 AM to 11:00 PM) */}
      <div>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '0.4rem',
        }}>
          <span className="booking-field-label" style={{ margin: 0 }}>
            {isFixed ? 'SELECT START SLOT OR MULTI-SLOT RANGE' : 'SELECT START SLOT'}
          </span>
          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
            {isFixed ? 'Tap start slot, then tap end slot to select range' : 'Tap slot to set start time'}
          </span>
        </div>

        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))',
          gap: '0.35rem',
          maxHeight: '190px',
          overflowY: 'auto',
          padding: '0.25rem',
          background: 'rgba(0, 0, 0, 0.25)',
          borderRadius: '8px',
          border: '1px solid var(--border-subtle)',
        }}>
          {slots.map((slot) => {
            const isStart = slot.index === selectedStartIndex;
            const isInRange = isFixed && slot.index >= selectedStartIndex && slot.index <= selectedEndIndex;
            const isEnd = isFixed && slot.index === selectedEndIndex;

            // Check if slot is disabled:
            // For Fixed: if staff already chose duration, can this slot fit before midnight?
            const remainingToMidnightMin = Math.floor((closeMidnight.getTime() - slot.startMs) / 60000);
            const isImpossibleForCurrentDuration = isFixed && (remainingToMidnightMin < durationMinutes);

            // Active styling
            let borderStyle = '1px solid var(--border-subtle)';
            let bgStyle = 'var(--bg-card)';
            let textStyle = 'var(--text-secondary)';

            if (isStart || isEnd) {
              borderStyle = `2px solid ${accentColor}`;
              bgStyle = accentColor === '#fff' ? 'rgba(255, 255, 255, 0.2)' : 'rgba(169, 176, 199, 0.25)';
              textStyle = '#fff';
            } else if (isInRange) {
              borderStyle = `1px solid ${accentColor}`;
              bgStyle = accentColor === '#fff' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(169, 176, 199, 0.12)';
              textStyle = 'var(--text-primary)';
            }

            return (
              <button
                key={slot.startIso}
                type="button"
                id={`btn-slot-${slot.index}`}
                disabled={isImpossibleForCurrentDuration && !isInRange}
                onClick={() => handleSlotClick(slot.index)}
                style={{
                  padding: '0.45rem 0.25rem',
                  borderRadius: '6px',
                  border: borderStyle,
                  background: bgStyle,
                  color: textStyle,
                  fontSize: '0.75rem',
                  fontWeight: isStart || isEnd ? 800 : isInRange ? 700 : 600,
                  cursor: isImpossibleForCurrentDuration && !isInRange ? 'not-allowed' : 'pointer',
                  opacity: isImpossibleForCurrentDuration && !isInRange ? 0.35 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.2rem',
                  transition: 'all 0.15s ease',
                }}
                title={
                  isImpossibleForCurrentDuration && !isInRange
                    ? `Cannot fit ${formatDurationHuman(durationMinutes)} before 11:30 PM closing`
                    : slot.label
                }
              >
                {isInRange && <Check size={10} color={accentColor} />}
                <span>{slot.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Duration Selector (Fixed Mode Only) */}
      {isFixed ? (
        <div style={{ marginTop: '0.25rem' }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.35rem'
          }}>
            <span className="booking-field-label" style={{ margin: 0 }}>
              DURATION (UP TO {formatDurationHuman(maxAllowedDurationForStart)})
            </span>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
              30m increments · Max 11:30 PM closing
            </span>
          </div>

          <DurationStepper
            value={durationMinutes}
            onChange={handleDurationChange}
            maxAllowedMinutes={maxAllowedDurationForStart}
            accentColor={accentColor}
          />
        </div>
      ) : (
        <div style={{
          background: 'rgba(255, 255, 255, 0.04)',
          border: '1px solid rgba(255, 255, 255, 0.15)',
          borderRadius: '8px',
          padding: '0.85rem 1rem',
          fontSize: '0.8rem',
          color: '#fff',
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
        }}>
          <InfinityIcon size={20} color="#fff" style={{ flexShrink: 0 }} />
          <span>
            <strong>Open Timer Mode:</strong> Starts at <strong>{formatClockTime12(currentStartMs)}</strong>. No fixed duration or end time (End: —, Remaining: —). Runs on a 6-hour visual reference.
          </span>
        </div>
      )}

      {/* 4. Large Result Display (Section 7, 8, 9, 10, 11) */}
      <div style={{
        background: 'rgba(0, 0, 0, 0.4)',
        border: `1px solid ${accentColor}`,
        borderRadius: '8px',
        padding: '0.75rem 1rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.25rem',
      }}>
        <div style={{
          fontSize: '0.68rem',
          fontWeight: 800,
          color: 'var(--text-muted)',
          letterSpacing: '0.06em',
          textTransform: 'uppercase'
        }}>
          {isFixed ? 'Selected Time & Duration' : 'Selected Start Time'}
        </div>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Clock size={16} color={accentColor} />
            <strong style={{ fontSize: '1rem', color: '#fff', letterSpacing: '0.02em' }}>
              {isFixed
                ? formatSlot12(currentStartMs, currentEndMs)
                : `${formatClockTime12(currentStartMs)} (Open)`}
            </strong>
          </div>

          <span style={{
            background: accentColor === '#fff' ? 'rgba(255, 255, 255, 0.18)' : 'rgba(169, 176, 199, 0.22)',
            color: accentColor === '#fff' ? '#fff' : accentColor,
            fontWeight: 800,
            fontSize: '0.85rem',
            padding: '0.25rem 0.65rem',
            borderRadius: '6px',
            border: `1px solid ${accentColor}`,
            letterSpacing: '0.02em'
          }}>
            {isFixed ? formatDurationHuman(durationMinutes) : 'OPEN TIMER · END: —'}
          </span>
        </div>
      </div>
    </div>
  );
};
