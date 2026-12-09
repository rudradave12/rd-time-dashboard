import React, { useState, useMemo } from 'react';
import {
  Calendar,
  Zap,
  ArrowLeft,
  Check,
  AlertCircle,
  Plus,
  Minus,
  Printer,
} from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { createBookingApi } from '../../services/api.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import {
  SETUP_CAPACITY_REGISTRY,
  SetupCapacityRule,
  findNextAvailableSlot,
  groupNextAvailableSlots,
  NextAvailableSlotGroup,
  checkSlotAvailability,
  alignToNext5Minutes,
  evaluateStationOperationalState,
} from '../../utils/availabilityEngine.ts';
import {
  formatClockTime12,
  formatDurationHumanFriendly,
  isShopClosed,
} from '../../utils/timeFormat.ts';
import { TimePicker12H, getDefaultOperationalTime } from '../common/TimePicker12H.tsx';
import { printerService } from '../../services/printerService.ts';

export type AdvanceBookingMode = 'ADVANCED' | 'AVAILABILITY';

export interface NewBookingViewProps {
  onNavigate: (view: string, prefill?: any) => void;
  onPrintBooking?: (booking: BookingRecord | BookingRecord[]) => void;
  onBookingCreated?: (booking: BookingRecord) => void;
  initialStationId?: string;
  initialDate?: string;
  initialStartIso?: string;
  initialDuration?: number;
  initialPlayers?: number;
  initialSelectedSetups?: Record<string, number>;
}

const DURATION_PRESETS = [
  { minutes: 60, label: '1 HOUR' },
  { minutes: 120, label: '2 HOURS' },
  { minutes: 180, label: '3 HOURS' },
  { minutes: 240, label: '4 HOURS' },
  { minutes: 300, label: '5 HOURS' },
];

const CATEGORY_TABS: Array<{ id: 'ALL' | '50_ps5' | '65_ps5' | '32_ps4' | 'pc'; label: string }> = [
  { id: 'ALL', label: 'ALL SETUPS' },
  { id: '50_ps5', label: '50" PS5' },
  { id: '65_ps5', label: '65" PS5' },
  { id: '32_ps4', label: '32" PS4' },
  { id: 'pc', label: 'PC GAMING' },
];

export const NewBookingView: React.FC<NewBookingViewProps> = ({
  onNavigate,
  onBookingCreated,
  initialStationId,
  initialStartIso,
  initialDuration,
  initialSelectedSetups,
}) => {
  // Mode selection: ADVANCED (specific time & date) vs AVAILABILITY (next available slot)
  const [mode, setMode] = useState<AdvanceBookingMode>('ADVANCED');

  // Live session and booking hooks with auto-clock tick
  const { sessions, refreshSessions, now } = useLiveSessions({ enableClockTick: true });
  const { upcomingBookings: bookings, refreshBookings } = useBookings();

  // Customer details
  const [customerName, setCustomerName] = useState<string>('Customer');
  const [customerPhone, setCustomerPhone] = useState<string>('');

  // Duration in minutes (1h to 5h in 30m steps, default 60 min)
  const [durationMinutes, setDurationMinutes] = useState<number>(() => {
    if (initialDuration && initialDuration >= 60 && initialDuration <= 300) {
      return initialDuration;
    }
    return 60;
  });

  // Category filter for Availability Booking
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | '50_ps5' | '65_ps5' | '32_ps4' | 'pc'>('ALL');

  // Setup allocations: stationId -> allocated player count
  const [selectedSetups, setSelectedSetups] = useState<Record<string, number>>(() => {
    if (initialSelectedSetups && Object.keys(initialSelectedSetups).length > 0) {
      return initialSelectedSetups;
    }
    if (initialStationId && SETUP_CAPACITY_REGISTRY[initialStationId]) {
      return { [initialStationId]: 1 };
    }
    return {};
  });

  // Time state for ADVANCED booking (10:00 AM – 11:30 PM IST)
  const [timeState, setTimeState] = useState(() => {
    if (initialStartIso) {
      const d = new Date(initialStartIso);
      const h24 = d.getHours();
      return {
        hour12: h24 % 12 || 12,
        minute: d.getMinutes(),
        amPm: (h24 >= 12 ? 'PM' : 'AM') as 'AM' | 'PM',
        isPastClosing: false,
      };
    }
    return getDefaultOperationalTime();
  });

  // Submitting, Error & Confirmation State
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [confirmedBooking, setConfirmedBooking] = useState<{
    tokenDisplay?: string;
    setupSummary: string;
    timingDisplay: string;
    customerName: string;
    totalPlayers: number;
    rawBooking: BookingRecord;
  } | null>(null);

  // Proposed Start Time for ADVANCED booking
  const advancedStartMs = useMemo(() => {
    const d = new Date(now);
    let h24 = timeState.hour12 % 12;
    if (timeState.amPm === 'PM') h24 += 12;
    d.setHours(h24, timeState.minute, 0, 0);
    return alignToNext5Minutes(d.getTime());
  }, [timeState, now]);

  const advancedEndMs = useMemo(() => {
    return advancedStartMs + durationMinutes * 60_000;
  }, [advancedStartMs, durationMinutes]);

  // Operational states for all 16 setups evaluated at proposed advanced time window
  const advancedSetupStates = useMemo(() => {
    return Object.values(SETUP_CAPACITY_REGISTRY).map((setup) => {
      const state = evaluateStationOperationalState(
        setup.id,
        advancedStartMs,
        durationMinutes,
        sessions,
        bookings,
        undefined,
        now,
        {
          bookingMode: 'ADVANCED',
        }
      );
      return {
        setup,
        state,
        isAvailable: state.isEligibleForRequestedWindow,
      };
    });
  }, [now, sessions, bookings, durationMinutes, advancedStartMs]);

  // Next Available Slot calculation for AVAILABILITY booking
  const nextAvailableSearch = useMemo(() => {
    return findNextAvailableSlot(
      durationMinutes,
      sessions,
      bookings,
      categoryFilter,
      now,
      1
    );
  }, [durationMinutes, sessions, bookings, categoryFilter, now]);

  // All candidates aggregated into unique start-time groups
  const slotGroups = useMemo(() => {
    const candidates = [
      ...(nextAvailableSearch.bestSlot ? [nextAvailableSearch.bestSlot] : []),
      ...nextAvailableSearch.alternatives,
    ];
    return groupNextAvailableSlots(candidates);
  }, [nextAvailableSearch]);

  // Selected group in Availability mode (defaults to earliest/best group)
  const [selectedSlotIndex, setSelectedSlotIndex] = useState<number>(0);
  const activeSlotGroup: NextAvailableSlotGroup | undefined = slotGroups[selectedSlotIndex] || slotGroups[0];

  // Derived setup selections
  const selectedEntries = Object.entries(selectedSetups);
  const totalSetupsSelected = selectedEntries.length;
  const totalPlayersAllocated = selectedEntries.reduce((sum, [, p]) => sum + p, 0);

  // Toggle setup selection
  const handleToggleSetup = (setup: SetupCapacityRule) => {
    setSelectedSetups((prev) => {
      const next = { ...prev };
      if (setup.id in next) {
        delete next[setup.id];
      } else {
        // Default to maxPlayers or 1 based on setup
        next[setup.id] = setup.maxPlayers > 1 ? 2 : 1;
      }
      return next;
    });
  };

  // Adjust allocated player count for a selected setup
  const handleAdjustPlayers = (setup: SetupCapacityRule, delta: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedSetups((prev) => {
      const current = prev[setup.id] || 1;
      const nextCount = Math.max(1, Math.min(setup.maxPlayers, current + delta));
      return { ...prev, [setup.id]: nextCount };
    });
  };

  // Select all available setups at current active slot group
  const handleSelectAllInGroup = (group: NextAvailableSlotGroup) => {
    const next: Record<string, number> = {};
    for (const c of group.candidates) {
      next[c.stationId] = c.maxPlayers > 1 ? 2 : 1;
    }
    setSelectedSetups(next);
  };

  // Target timestamps for the submission
  const targetStartMs = mode === 'ADVANCED' ? advancedStartMs : (activeSlotGroup ? activeSlotGroup.startMs : now);
  const targetEndMs = targetStartMs + durationMinutes * 60_000;

  // Submit booking creation
  const handleConfirmBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (totalSetupsSelected === 0) {
      setErrorMessage('Please select at least one physical setup.');
      return;
    }

    if (isShopClosed(targetStartMs)) {
      setErrorMessage('Booking time is outside operating hours (10:00 AM – 11:30 PM IST).');
      return;
    }

    // Pre-validate slot availability for all selected setups
    for (const [stId, pCount] of selectedEntries) {
      const slot = checkSlotAvailability(stId, targetStartMs, targetEndMs, sessions, bookings, undefined, pCount);
      if (!slot.available) {
        const setupName = SETUP_CAPACITY_REGISTRY[stId]?.name || stId;
        setErrorMessage(`${setupName} is no longer available at the chosen time. Please select another setup or time.`);
        refreshSessions();
        refreshBookings();
        return;
      }
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const stationAllocations = selectedEntries.map(([stationId, playerCount]) => ({
        stationId,
        playerCount,
        stationName: SETUP_CAPACITY_REGISTRY[stationId]?.name || stationId,
      }));

      const bookingDto = {
        customerName: customerName.trim() || 'Customer',
        customerPhone: customerPhone.trim(),
        scheduledStartTime: new Date(targetStartMs).toISOString(),
        durationMinutes,
        stations: stationAllocations,
        allowConflict: false,
      };

      const result = await createBookingApi(bookingDto as any);
      refreshBookings();
      if (onBookingCreated) onBookingCreated(result);

      // Create readable setup summary
      const firstSetupName = SETUP_CAPACITY_REGISTRY[selectedEntries[0][0]]?.name || selectedEntries[0][0];
      const setupSummary = totalSetupsSelected > 1
        ? `${firstSetupName} + ${totalSetupsSelected - 1} more (${totalPlayersAllocated} Players)`
        : `${firstSetupName} (${totalPlayersAllocated} Players)`;

      setConfirmedBooking({
        tokenDisplay: result.tokenDisplay,
        setupSummary,
        timingDisplay: `${formatClockTime12(targetStartMs)} → ${formatClockTime12(targetEndMs)} (${formatDurationHumanFriendly(durationMinutes)})`,
        customerName: customerName.trim() || 'Customer',
        totalPlayers: totalPlayersAllocated,
        rawBooking: result,
      });
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to create booking. Please check availability and try again.');
      refreshSessions();
      refreshBookings();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Reset for another booking
  const handleResetForAnother = () => {
    setConfirmedBooking(null);
    setSelectedSetups({});
    setCustomerName('Customer');
    setCustomerPhone('');
  };

  return (
    <div className={`pos-booking-page ${mode === 'AVAILABILITY' ? 'is-availability-mode' : 'is-advanced-mode'}`}>
      {/* ─── PAGE HEADER & ROUTE SWITCHER ─── */}
      <div className="pos-booking-header">
        <div className="pos-booking-heading-group">
          <button
            type="button"
            onClick={() => onNavigate('bookings')}
            className="action-btn-secondary pos-booking-back"
          >
            <ArrowLeft size={18} />
            <span>Bookings</span>
          </button>
          <div className="pos-booking-title-copy">
            <h1 className="pos-booking-title">
              Advance Bookings
            </h1>
            <p className="pos-booking-subtitle">
              Schedule future bookings or find next available slots across physical setups
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('new-session')}
          className="action-btn-outline pos-booking-walkin-link"
        >
          Walk-In Session Screen →
        </button>
      </div>

      {/* ─── MODE CHOOSER: ADVANCED vs AVAILABILITY ─── */}
      <div className="booking-mode-switcher" role="group" aria-label="Booking mode">
        <button
          type="button"
          onClick={() => {
            setMode('ADVANCED');
            setErrorMessage(null);
          }}
          className={`booking-mode-card booking-mode-card--advanced ${mode === 'ADVANCED' ? 'is-active' : ''}`}
          aria-pressed={mode === 'ADVANCED'}
        >
          <span className="booking-mode-icon">
            <Calendar size={24} />
          </span>
          <span className="booking-mode-copy">
            <span className="booking-mode-title-row">
              <strong className="booking-mode-title">
                1. ADVANCED BOOKING
              </strong>
              {mode === 'ADVANCED' && <Check className="booking-mode-check" size={18} />}
            </span>
            <span className="booking-mode-description">
              Choose a specific start time & date. Multi-setup selection with player allocation per setup.
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMode('AVAILABILITY');
            setErrorMessage(null);
          }}
          className={`booking-mode-card booking-mode-card--availability ${mode === 'AVAILABILITY' ? 'is-active' : ''}`}
          aria-pressed={mode === 'AVAILABILITY'}
        >
          <span className="booking-mode-icon">
            <Zap size={24} />
          </span>
          <span className="booking-mode-copy">
            <span className="booking-mode-title-row">
              <strong className="booking-mode-title">
                2. AVAILABILITY BOOKING
              </strong>
              {mode === 'AVAILABILITY' && <Check className="booking-mode-check" size={18} />}
            </span>
            <span className="booking-mode-description">
              Find the next complete available slot (≥ 1H). Displays capacity directly and supports multi-setup allocation.
            </span>
          </span>
        </button>
      </div>

      {/* ─── ERROR BANNER ─── */}
      {errorMessage && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            padding: '0.85rem 1rem',
            borderRadius: '10px',
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid #ef4444',
            color: '#fca5a5',
            marginBottom: '1.25rem',
            fontSize: '0.9rem',
          }}
        >
          <AlertCircle size={20} color="#ef4444" style={{ flexShrink: 0 }} />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* ─── FORM CONTAINER ─── */}
      <form onSubmit={handleConfirmBooking} className="pos-booking-form">
        {/* ─── STEP 1: CUSTOMER DETAILS ─── */}
        <div className="booking-form-panel booking-customer-panel">
          <div className="booking-step-heading">
                      <span style={{ fontSize: '0.75rem', fontWeight: 800, padding: '0.2rem 0.55rem', borderRadius: '4px', background: '#3b82f6', color: '#fff' }}>
              STEP 1
            </span>
            <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e2e8f0' }}>Customer Details</span>
          </div>

          <div className="booking-customer-fields">
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.35rem' }}>
                Customer Name <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Enter customer name"
                className="input-field"
                style={{ width: '100%', minHeight: '44px', boxSizing: 'border-box' }}
                required
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.35rem' }}>
                Phone Number (Optional)
              </label>
              <input
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="e.g. 9876543210"
                className="input-field"
                style={{ width: '100%', minHeight: '44px', boxSizing: 'border-box' }}
              />
            </div>
          </div>
        </div>

        {/* ─── STEP 2: DURATION & TIME CONFIGURATION ─── */}
        <div className="booking-form-panel booking-time-panel">
          <div className="booking-step-heading">
            <span style={{ fontSize: '0.75rem', fontWeight: 800, padding: '0.2rem 0.55rem', borderRadius: '4px', background: '#3b82f6', color: '#fff' }}>
              STEP 2
            </span>
                      <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e2e8f0' }}>
              {mode === 'ADVANCED' ? 'Scheduled Start Time & Duration' : 'Desired Duration & Category'}
            </span>
          </div>

          {/* Duration Presets (common to both) */}
          <div className="booking-duration-block">
            <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.5rem' }}>
              Select Duration (1H to 5H)
            </label>
            <div className="booking-duration-options">
              {DURATION_PRESETS.map((preset) => (
                <button
                  key={preset.minutes}
                  type="button"
                  onClick={() => setDurationMinutes(preset.minutes)}
                  className={`duration-pill-btn booking-duration-option ${durationMinutes === preset.minutes ? 'is-selected' : ''}`}
                  style={{
                    padding: '0.55rem 0.9rem',
                    borderRadius: '8px',
                    border: durationMinutes === preset.minutes ? '2px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
                    background: durationMinutes === preset.minutes ? 'rgba(56, 189, 248, 0.2)' : 'rgba(30, 41, 59, 0.5)',
                    color: durationMinutes === preset.minutes ? '#38bdf8' : '#cbd5e1',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    minHeight: '44px',
                    minWidth: '58px',
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* MODE 1 SPECIFIC: 12H TimePicker */}
          {mode === 'ADVANCED' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.5rem' }}>
                Start Time (10:00 AM – 11:30 PM IST)
              </label>
              <div className="booking-time-window">
                <TimePicker12H
                  hour12={timeState.hour12}
                  minute={timeState.minute}
                  amPm={timeState.amPm}
                  onChange={(t) => setTimeState({ ...t, isPastClosing: false })}
                />
                <div
                  className="booking-calculated-window"
                  style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '8px',
                    background: 'rgba(30, 41, 59, 0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>CALCULATED TIME WINDOW</div>
                  <div style={{ fontSize: '1rem', fontWeight: 800, color: '#38bdf8', marginTop: '0.2rem' }}>
                    {formatClockTime12(advancedStartMs)} → {formatClockTime12(advancedEndMs)}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                    {formatDurationHumanFriendly(durationMinutes)} duration
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* MODE 2 SPECIFIC: Category Filter & Spotlight Card */}
          {mode === 'AVAILABILITY' && (
            <div>
              {/* Category Filter */}
              <div className="booking-category-filter">
                <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.5rem' }}>
                  Filter by Setup Category
                </label>
                <div className="booking-category-options">
                  {CATEGORY_TABS.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(cat.id);
                        setSelectedSlotIndex(0);
                      }}
                      className={`booking-category-option ${categoryFilter === cat.id ? 'is-selected' : ''}`}
                      style={{
                        padding: '0.5rem 0.85rem',
                        borderRadius: '8px',
                        border: categoryFilter === cat.id ? '2px solid #10b981' : '1px solid rgba(255, 255, 255, 0.1)',
                        background: categoryFilter === cat.id ? 'rgba(16, 185, 129, 0.2)' : 'rgba(30, 41, 59, 0.5)',
                        color: categoryFilter === cat.id ? '#10b981' : '#cbd5e1',
                        fontWeight: 700,
                        fontSize: '0.82rem',
                        cursor: 'pointer',
                        minHeight: '44px',
                      }}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Spotlight Capacity Card */}
              {activeSlotGroup ? (
                <div
                  className="availability-spotlight-card"
                  style={{
                    padding: '1.25rem',
                    borderRadius: '12px',
                    background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.15) 0%, rgba(6, 78, 59, 0.25) 100%)',
                    border: '2px solid #10b981',
                    marginBottom: '1rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span
                        style={{
                          fontSize: '0.75rem',
                          fontWeight: 800,
                          padding: '0.25rem 0.6rem',
                          borderRadius: '6px',
                          background: '#10b981',
                          color: '#064e3b',
                          letterSpacing: '0.04em',
                        }}
                      >
                        NEXT COMPLETE SLOT (≥ 1H)
                      </span>
                      {activeSlotGroup.isAvailableNow ? (
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#34d399' }}>
                          ⚡ AVAILABLE NOW
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#fbbf24' }}>
                          ⏳ {activeSlotGroup.waitFormatted}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleSelectAllInGroup(activeSlotGroup)}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        background: 'rgba(16, 185, 129, 0.25)',
                        border: '1px solid #10b981',
                        color: '#34d399',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      + Select All {activeSlotGroup.totalSetups} Setups
                    </button>
                  </div>

                  {/* DIRECT CAPACITY INFORMATION */}
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#ffffff', letterSpacing: '0.01em', marginBottom: '0.35rem' }}>
                    NEXT AVAILABLE · {activeSlotGroup.startTimeFormatted} — {activeSlotGroup.totalSetups} SETUPS, {activeSlotGroup.totalPlayerCapacity} PLAYERS
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', color: '#a7f3d0', fontSize: '0.88rem' }}>
                    <span>Slot: <strong>{activeSlotGroup.startTimeFormatted} → {activeSlotGroup.endTimeFormatted}</strong></span>
                    <span>•</span>
                    <span>Duration: <strong>{formatDurationHumanFriendly(durationMinutes)}</strong></span>
                    <span>•</span>
                    <span>Available Capacity: <strong>{activeSlotGroup.totalPlayerCapacity} Players total</strong></span>
                  </div>

                  {/* Multiple slot time picker if multiple times exist */}
                  {slotGroups.length > 1 && (
                    <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(16, 185, 129, 0.2)' }}>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'block', marginBottom: '0.4rem' }}>
                        Other available times for {formatDurationHumanFriendly(durationMinutes)}:
                      </span>
                      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        {slotGroups.map((g, idx) => (
                          <button
                            key={g.startMs}
                            type="button"
                            onClick={() => {
                              setSelectedSlotIndex(idx);
                              setSelectedSetups({});
                            }}
                            style={{
                              padding: '0.35rem 0.7rem',
                              borderRadius: '6px',
                              background: selectedSlotIndex === idx ? '#10b981' : 'rgba(15, 23, 42, 0.6)',
                              border: selectedSlotIndex === idx ? '1px solid #34d399' : '1px solid rgba(255, 255, 255, 0.1)',
                              color: selectedSlotIndex === idx ? '#064e3b' : '#cbd5e1',
                              fontSize: '0.8rem',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {g.startTimeFormatted} ({g.totalSetups} setups)
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  style={{
                    padding: '1.5rem',
                    borderRadius: '12px',
                    background: 'rgba(239, 68, 68, 0.1)',
                    border: '1px solid #ef4444',
                    color: '#fca5a5',
                    textAlign: 'center',
                  }}
                >
                  <AlertCircle size={28} color="#ef4444" style={{ margin: '0 auto 0.5rem' }} />
                  <div style={{ fontWeight: 700, fontSize: '1rem' }}>No Setups Available Today</div>
                  <div style={{ fontSize: '0.82rem', marginTop: '0.25rem', color: '#cbd5e1' }}>
                    RD Game Zone operating hours end at 11:30 PM. No complete {formatDurationHumanFriendly(durationMinutes)} window fits before close.
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ─── STEP 3: PHYSICAL SETUP SELECTION WITH PER-SETUP PLAYER ALLOCATION ─── */}
        <div className="booking-form-panel booking-setup-panel">
          <div className="booking-step-heading booking-setup-heading">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ fontSize: '0.75rem', fontWeight: 800, padding: '0.2rem 0.55rem', borderRadius: '4px', background: '#3b82f6', color: '#fff' }}>
                STEP 3
              </span>
              <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e2e8f0' }}>
                Select Physical Setup(s) & Assign Players
              </span>
            </div>

            <div className="booking-selection-counts">
              Selected: <strong style={{ color: '#38bdf8' }}>{totalSetupsSelected} Setups</strong> · <strong style={{ color: '#34d399' }}>{totalPlayersAllocated} Players</strong>
            </div>
          </div>

          {/* ADVANCED MODE: 16 Station Grid */}
          {mode === 'ADVANCED' && (
            <div className="booking-setup-grid booking-setup-grid--advanced">
              {advancedSetupStates.map(({ setup, state, isAvailable }) => {
                const isSelected = setup.id in selectedSetups;
                const allocatedPlayers = selectedSetups[setup.id] || 1;

                return (
                  <div
                    key={setup.id}
                    className={`booking-setup-card booking-setup-card--advanced ${isSelected ? 'is-selected' : ''} ${!isAvailable ? 'is-unavailable' : ''}`}
                    role="button"
                    tabIndex={!isAvailable && !isSelected ? -1 : 0}
                    aria-pressed={isSelected}
                    aria-disabled={!isAvailable && !isSelected}
                    aria-label={`${setup.name}, ${isAvailable ? 'available' : 'unavailable'}${isSelected ? ', selected' : ''}`}
                    onClick={() => {
                      if (!isAvailable && !isSelected) return;
                      handleToggleSetup(setup);
                    }}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      if (!isAvailable && !isSelected) return;
                      handleToggleSetup(setup);
                    }}
                    style={{
                      borderRadius: '10px',
                      padding: '0.85rem',
                      background: isSelected
                        ? 'rgba(56, 189, 248, 0.15)'
                        : !isAvailable
                        ? 'rgba(15, 23, 42, 0.4)'
                        : 'rgba(30, 41, 59, 0.6)',
                      border: isSelected
                        ? '2px solid #38bdf8'
                        : !isAvailable
                        ? '1px solid rgba(255, 255, 255, 0.05)'
                        : '1px solid rgba(255, 255, 255, 0.1)',
                      cursor: !isAvailable && !isSelected ? 'not-allowed' : 'pointer',
                      opacity: !isAvailable && !isSelected ? 0.5 : 1,
                      transition: 'all 0.18s ease',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      minHeight: '110px',
                    }}
                  >
                    <div>
                      <div className="booking-setup-card-heading" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.35rem' }}>
                        <div>
                          <strong className="booking-setup-name" style={{ fontSize: '0.95rem', color: isSelected ? '#38bdf8' : '#fff' }}>
                            {setup.name}
                          </strong>
                          <span className="booking-setup-meta" style={{ display: 'block', fontSize: '0.75rem', color: '#94a3b8' }}>
                            {setup.platform} · Max {setup.maxPlayers}P
                          </span>
                        </div>
                        {isSelected && (
                          <span className="booking-setup-selected" style={{ padding: '0.15rem 0.45rem', borderRadius: '4px', background: '#38bdf8', color: '#0f172a', fontSize: '0.72rem', fontWeight: 800 }}>
                            SELECTED
                          </span>
                        )}
                      </div>

                      {/* Status badge */}
                      <div className="booking-setup-status-wrap" style={{ marginTop: '0.4rem' }}>
                        <span
                          className="booking-setup-status"
                          style={{
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            padding: '0.15rem 0.45rem',
                            borderRadius: '4px',
                            background: isAvailable ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.2)',
                            color: isAvailable ? '#34d399' : '#f87171',
                          }}
                        >
                          {isAvailable ? 'AVAILABLE FOR SLOT' : (state.windowStatusBadgeText || 'UNAVAILABLE')}
                        </span>
                      </div>
                    </div>

                    {/* Per-setup player stepper when selected */}
                    {isSelected && (
                      <div
                        className="booking-player-stepper"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          marginTop: '0.75rem',
                          paddingTop: '0.5rem',
                          borderTop: '1px solid rgba(56, 189, 248, 0.2)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span style={{ fontSize: '0.78rem', color: '#cbd5e1', fontWeight: 600 }}>
                          Players:
                        </span>
                        <div className="booking-player-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          <button
                            type="button"
                            className="booking-player-button"
                            disabled={allocatedPlayers <= 1}
                            onClick={(e) => handleAdjustPlayers(setup, -1, e)}
                            style={{
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid rgba(255, 255, 255, 0.2)',
                              background: '#1e293b',
                              color: '#fff',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: allocatedPlayers <= 1 ? 'not-allowed' : 'pointer',
                              opacity: allocatedPlayers <= 1 ? 0.4 : 1,
                            }}
                          >
                            <Minus size={14} />
                          </button>
                          <span className="booking-player-count" style={{ fontSize: '0.9rem', fontWeight: 800, color: '#38bdf8', minWidth: '24px', textAlign: 'center' }}>
                            {allocatedPlayers}P
                          </span>
                          <button
                            type="button"
                            className="booking-player-button"
                            disabled={allocatedPlayers >= setup.maxPlayers}
                            onClick={(e) => handleAdjustPlayers(setup, 1, e)}
                            style={{
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid rgba(255, 255, 255, 0.2)',
                              background: '#1e293b',
                              color: '#fff',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: allocatedPlayers >= setup.maxPlayers ? 'not-allowed' : 'pointer',
                              opacity: allocatedPlayers >= setup.maxPlayers ? 0.4 : 1,
                            }}
                          >
                            <Plus size={14} />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* AVAILABILITY MODE: Setups at active slot group */}
          {mode === 'AVAILABILITY' && (
            <div>
              {activeSlotGroup && activeSlotGroup.candidates.length > 0 ? (
                <div className="booking-setup-grid booking-setup-grid--availability">
                  {activeSlotGroup.candidates.map((cand) => {
                    const setup = SETUP_CAPACITY_REGISTRY[cand.stationId];
                    if (!setup) return null;
                    const isSelected = setup.id in selectedSetups;
                    const allocatedPlayers = selectedSetups[setup.id] || 1;

                    return (
                      <div
                        key={setup.id}
                        className={`booking-setup-card booking-setup-card--availability ${isSelected ? 'is-selected' : ''}`}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        aria-label={`${setup.name}, available at ${cand.startTimeFormatted}${isSelected ? ', selected' : ''}`}
                        onClick={() => handleToggleSetup(setup)}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key !== 'Enter' && event.key !== ' ') return;
                          event.preventDefault();
                          handleToggleSetup(setup);
                        }}
                        style={{
                          borderRadius: '10px',
                          padding: '0.85rem',
                          background: isSelected
                            ? 'rgba(16, 185, 129, 0.15)'
                            : 'rgba(30, 41, 59, 0.6)',
                          border: isSelected
                            ? '2px solid #10b981'
                            : '1px solid rgba(255, 255, 255, 0.1)',
                          cursor: 'pointer',
                          transition: 'all 0.18s ease',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          minHeight: '110px',
                        }}
                      >
                        <div>
                          <div className="booking-setup-card-heading" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.35rem' }}>
                            <div>
                              <strong className="booking-setup-name" style={{ fontSize: '0.95rem', color: isSelected ? '#10b981' : '#fff' }}>
                                {setup.name}
                              </strong>
                              <span className="booking-setup-meta" style={{ display: 'block', fontSize: '0.75rem', color: '#94a3b8' }}>
                                {setup.platform} · Max {setup.maxPlayers}P
                              </span>
                            </div>
                            {isSelected && (
                              <span className="booking-setup-selected" style={{ padding: '0.15rem 0.45rem', borderRadius: '4px', background: '#10b981', color: '#064e3b', fontSize: '0.72rem', fontWeight: 800 }}>
                                SELECTED
                              </span>
                            )}
                          </div>

                          <div className="booking-setup-status-wrap" style={{ marginTop: '0.4rem' }}>
                            <span
                              className="booking-setup-status"
                              style={{
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                padding: '0.15rem 0.45rem',
                                borderRadius: '4px',
                                background: 'rgba(16, 185, 129, 0.2)',
                                color: '#34d399',
                              }}
                            >
                              READY AT <strong className="booking-slot-start-time">{cand.startTimeFormatted}</strong>
                            </span>
                          </div>
                        </div>

                        {/* Per-setup player stepper when selected */}
                        {isSelected && (
                          <div
                            className="booking-player-stepper"
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              marginTop: '0.75rem',
                              paddingTop: '0.5rem',
                              borderTop: '1px solid rgba(16, 185, 129, 0.2)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                            }}
                          >
                            <span style={{ fontSize: '0.78rem', color: '#cbd5e1', fontWeight: 600 }}>
                              Players:
                            </span>
                            <div className="booking-player-controls" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                              <button
                                type="button"
                                className="booking-player-button"
                                disabled={allocatedPlayers <= 1}
                                onClick={(e) => handleAdjustPlayers(setup, -1, e)}
                                style={{
                                  width: '28px',
                                  height: '28px',
                                  borderRadius: '6px',
                                  border: '1px solid rgba(255, 255, 255, 0.2)',
                                  background: '#1e293b',
                                  color: '#fff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: allocatedPlayers <= 1 ? 'not-allowed' : 'pointer',
                                  opacity: allocatedPlayers <= 1 ? 0.4 : 1,
                                }}
                              >
                                <Minus size={14} />
                              </button>
                              <span className="booking-player-count" style={{ fontSize: '0.9rem', fontWeight: 800, color: '#10b981', minWidth: '24px', textAlign: 'center' }}>
                                {allocatedPlayers}P
                              </span>
                              <button
                                type="button"
                                className="booking-player-button"
                                disabled={allocatedPlayers >= setup.maxPlayers}
                                onClick={(e) => handleAdjustPlayers(setup, 1, e)}
                                style={{
                                  width: '28px',
                                  height: '28px',
                                  borderRadius: '6px',
                                  border: '1px solid rgba(255, 255, 255, 0.2)',
                                  background: '#1e293b',
                                  color: '#fff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: allocatedPlayers >= setup.maxPlayers ? 'not-allowed' : 'pointer',
                                  opacity: allocatedPlayers >= setup.maxPlayers ? 0.4 : 1,
                                }}
                              >
                                <Plus size={14} />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ color: '#94a3b8', fontSize: '0.85rem' }}>
                  No setups available in this category. Try switching the category filter above.
                </div>
              )}
            </div>
          )}
        </div>

        {/* ─── STEP 4: MULTI-SETUP SUMMARY & CONFIRMATION ─── */}
        <div
          className="multi-setup-summary-card"
          style={{
            background: 'rgba(15, 23, 42, 0.85)',
            borderRadius: '12px',
            padding: '1.25rem',
            border: totalSetupsSelected > 0 ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.85rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '1rem', fontWeight: 800, color: '#f8fafc' }}>
              Booking Summary
            </span>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <span style={{ padding: '0.2rem 0.6rem', borderRadius: '6px', background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', fontSize: '0.8rem', fontWeight: 700 }}>
                {totalSetupsSelected} {totalSetupsSelected === 1 ? 'Setup' : 'Setups'}
              </span>
              <span style={{ padding: '0.2rem 0.6rem', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', fontSize: '0.8rem', fontWeight: 700 }}>
                {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'Player' : 'Players'}
              </span>
              <span style={{ padding: '0.2rem 0.6rem', borderRadius: '6px', background: 'rgba(255, 255, 255, 0.1)', color: '#cbd5e1', fontSize: '0.8rem', fontWeight: 700 }}>
                {formatDurationHumanFriendly(durationMinutes)}
              </span>
            </div>
          </div>

          {/* Setup Breakdown List */}
          {totalSetupsSelected > 0 ? (
            <div style={{ marginBottom: '1rem', background: 'rgba(30, 41, 59, 0.5)', borderRadius: '8px', padding: '0.75rem' }}>
              <div style={{ fontSize: '0.78rem', color: '#94a3b8', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Assigned Setups & Player Breakdown:
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {selectedEntries.map(([stId, pCount]) => {
                  const s = SETUP_CAPACITY_REGISTRY[stId];
                  return (
                    <div key={stId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', color: '#e2e8f0' }}>
                      <span>• <strong>{s?.name || stId}</strong> ({s?.platform})</span>
                      <span style={{ color: '#38bdf8', fontWeight: 700 }}>{pCount} {pCount === 1 ? 'Player' : 'Players'}</span>
                    </div>
                  );
                })}
              </div>
              <div style={{ marginTop: '0.65rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255, 255, 255, 0.08)', fontSize: '0.82rem', color: '#94a3b8' }}>
                Scheduled Slot: <strong className="booking-scheduled-slot" style={{ color: '#fff' }}>{formatClockTime12(targetStartMs)} → {formatClockTime12(targetEndMs)}</strong>
              </div>
            </div>
          ) : (
            <div style={{ padding: '0.75rem', borderRadius: '8px', background: 'rgba(255, 255, 255, 0.03)', color: '#94a3b8', fontSize: '0.85rem', marginBottom: '1rem' }}>
              Please select at least one physical setup above to proceed.
            </div>
          )}

          {/* Action button */}
          <button
            type="submit"
            className="booking-confirm-button"
            disabled={isSubmitting || totalSetupsSelected === 0}
            style={{
              width: '100%',
              minHeight: '48px',
              padding: '0.85rem',
              borderRadius: '10px',
              border: 'none',
              background: mode === 'ADVANCED' ? '#38bdf8' : '#10b981',
              color: '#0f172a',
              fontSize: '1rem',
              fontWeight: 800,
              cursor: isSubmitting || totalSetupsSelected === 0 ? 'not-allowed' : 'pointer',
              opacity: isSubmitting || totalSetupsSelected === 0 ? 0.5 : 1,
              transition: 'all 0.2s ease',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
            }}
          >
            {isSubmitting ? (
              <span>Creating Booking...</span>
            ) : mode === 'ADVANCED' ? (
              <>
                <Calendar size={18} />
                <span>CONFIRM ADVANCED BOOKING ({totalSetupsSelected} {totalSetupsSelected === 1 ? 'SETUP' : 'SETUPS'}, {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'PLAYER' : 'PLAYERS'})</span>
              </>
            ) : (
              <>
                <Zap size={18} />
                <span>CONFIRM AVAILABILITY BOOKING ({totalSetupsSelected} {totalSetupsSelected === 1 ? 'SETUP' : 'SETUPS'}, {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'PLAYER' : 'PLAYERS'})</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* ─── CONFIRMATION MODAL ─── */}
      {confirmedBooking && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.8)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
          }}
        >
          <div
            style={{
              background: '#0f172a',
              borderRadius: '16px',
              border: '2px solid #38bdf8',
              padding: '1.75rem',
              maxWidth: '480px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                background: 'rgba(56, 189, 248, 0.2)',
                border: '2px solid #38bdf8',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 1rem',
                color: '#38bdf8',
              }}
            >
              <Check size={32} />
            </div>

            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: '0 0 0.5rem', color: '#fff' }}>
              Booking Confirmed!
            </h2>

            {/* Token Badge */}
            {confirmedBooking.tokenDisplay && (
              <div
                style={{
                  display: 'inline-block',
                  padding: '0.4rem 1.25rem',
                  borderRadius: '8px',
                  background: '#38bdf8',
                  color: '#0f172a',
                  fontWeight: 900,
                  fontSize: '1.25rem',
                  letterSpacing: '0.04em',
                  margin: '0.5rem auto 1.25rem',
                }}
              >
                {confirmedBooking.tokenDisplay}
              </div>
            )}

            <div style={{ background: 'rgba(30, 41, 59, 0.7)', borderRadius: '10px', padding: '1rem', marginBottom: '1.5rem', textAlign: 'left' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                <span style={{ color: '#94a3b8' }}>Customer:</span>
                <strong style={{ color: '#fff' }}>{confirmedBooking.customerName}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                <span style={{ color: '#94a3b8' }}>Setups:</span>
                <strong style={{ color: '#38bdf8' }}>{confirmedBooking.setupSummary}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem', fontSize: '0.85rem' }}>
                <span style={{ color: '#94a3b8' }}>Time:</span>
                <strong style={{ color: '#fff' }}>{confirmedBooking.timingDisplay}</strong>
              </div>
            </div>

            {/* Print & Navigation buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <button
                type="button"
                onClick={() => printerService.printBookingTicket(confirmedBooking.rawBooking)}
                className="action-btn-primary"
                style={{
                  minHeight: '44px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem',
                  background: '#38bdf8',
                  color: '#0f172a',
                  fontWeight: 800,
                }}
              >
                <Printer size={18} />
                <span>Print Receipt</span>
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <button
                  type="button"
                  onClick={handleResetForAnother}
                  className="action-btn-secondary"
                  style={{ minHeight: '44px', fontWeight: 700 }}
                >
                  + Book Another
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('bookings')}
                  className="action-btn-secondary"
                  style={{ minHeight: '44px', fontWeight: 700 }}
                >
                  View Bookings
                </button>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('dashboard')}
                className="action-btn-outline"
                style={{ minHeight: '44px', fontSize: '0.85rem' }}
              >
                Back to Dashboard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
