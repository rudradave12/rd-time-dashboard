import React, { useState, useMemo, useEffect } from 'react';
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
import {
  BookingRecord,
  type BookingFoodItemId,
  type BookingFoodMenuItem,
  type BookingFoodSelection,
  type BookingPaymentStatus,
} from '@rd-dashboard/shared';
import {
  createBookingBatchApi,
  fetchBookingFoodCatalog,
  subscribeBookingFoodCatalogChanges,
  type BookingFoodCatalogCategory,
} from '../../services/api.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import { BookingFoodSelector } from '../booking/BookingFoodSelector.tsx';
import { BookingPaymentFields } from '../booking/BookingPaymentFields.tsx';
import {
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  validateBookingFoodSelections,
  validateBookingPaymentInput,
} from '../../utils/bookingEnhancements.ts';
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

  // Advanced Booking Food Selection & Manual Payment Status
  const [foodItems, setFoodItems] = useState<BookingFoodSelection[]>([]);
  const [bookingFoodMenu, setBookingFoodMenu] = useState<Array<BookingFoodMenuItem & { priceConfigured: boolean }>>([]);
  const [bookingFoodCategories, setBookingFoodCategories] = useState<BookingFoodCatalogCategory[]>([]);
  const [configuredFoodIds, setConfiguredFoodIds] = useState<ReadonlySet<BookingFoodItemId>>(
    () => new Set<BookingFoodItemId>(),
  );
  const [loadingFoodAvailability, setLoadingFoodAvailability] = useState<boolean>(true);
  const [foodCatalogError, setFoodCatalogError] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<BookingPaymentStatus | null>(null);
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('');

  const loadBookingFoodMenu = React.useCallback(async () => {
    setLoadingFoodAvailability(true);
    setFoodCatalogError(null);
    try {
      const catalog = await fetchBookingFoodCatalog();
      setBookingFoodCategories(catalog.categories);
      setBookingFoodMenu(catalog.items);
      setConfiguredFoodIds(
        new Set(
          catalog.items
            .filter((item) => item.priceConfigured)
            .map((item) => item.id),
        ),
      );
    } catch (err: any) {
      setBookingFoodCategories([]);
      setBookingFoodMenu([]);
      setConfiguredFoodIds(new Set());
      setFoodCatalogError(err?.message || 'Unable to load food menu.');
    } finally {
      setLoadingFoodAvailability(false);
    }
  }, []);

  useEffect(() => {
    void loadBookingFoodMenu();
    return subscribeBookingFoodCatalogChanges(() => {
      void loadBookingFoodMenu();
    });
  }, [loadBookingFoodMenu]);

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
    foodItems: BookingFoodSelection[];
    paymentStatus?: BookingPaymentStatus;
    paidAmountInr?: number | null;
    rawBooking: BookingRecord;
    rawBookings: BookingRecord[];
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
    setErrorMessage(null);

    if (totalSetupsSelected === 0) {
      setErrorMessage('Please select at least one physical setup.');
      return;
    }

    if (isShopClosed(targetStartMs)) {
      setErrorMessage('Booking time is outside operating hours (10:00 AM – 11:30 PM IST).');
      return;
    }

    let validatedFood: BookingFoodSelection[] = [];
    let validatedPayment: { paymentStatus: BookingPaymentStatus; paidAmountInr: number | null } | null = null;
    if (mode === 'ADVANCED') {
      const foodValidation = validateBookingFoodSelections(foodItems, bookingFoodMenu);
      if (!foodValidation.valid) {
        setErrorMessage(foodValidation.error);
        return;
      }
      const unconfigured = foodValidation.items.find((entry) => !configuredFoodIds.has(entry.itemId));
      if (unconfigured) {
        setErrorMessage(`Cannot select "${unconfigured.name}" because its price has not been configured yet.`);
        return;
      }
      const paymentValidation = validateBookingPaymentInput({
        paymentStatus,
        amountInput: paymentAmountInput,
      });
      if (!paymentValidation.valid) {
        setErrorMessage(paymentValidation.error);
        return;
      }
      validatedFood = foodValidation.items;
      validatedPayment = {
        paymentStatus: paymentValidation.paymentStatus,
        paidAmountInr: paymentValidation.paidAmountInr,
      };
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
        ...(mode === 'ADVANCED' && validatedPayment
          ? {
              foodItems: validatedFood,
              paymentStatus: validatedPayment.paymentStatus,
              paidAmountInr: validatedPayment.paidAmountInr,
            }
          : {}),
      };

      const batch = await createBookingBatchApi(bookingDto as any);
      const result = batch.primary;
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
        foodItems: mode === 'ADVANCED' ? validatedFood : [],
        paymentStatus: mode === 'ADVANCED' ? result.paymentStatus : undefined,
        paidAmountInr: mode === 'ADVANCED' ? result.paidAmountInr : undefined,
        rawBooking: result,
        rawBookings: batch.bookings,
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
    setFoodItems([]);
    setPaymentStatus(null);
    setPaymentAmountInput('');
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
          aria-live="polite"
          className="booking-error-banner"
        >
          <AlertCircle size={20} style={{ flexShrink: 0 }} />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* ─── FORM CONTAINER ─── */}
      <form onSubmit={handleConfirmBooking} className="pos-booking-form">
        {/* ─── STEP 1: CUSTOMER DETAILS ─── */}
        <div className="booking-form-panel booking-customer-panel">
          <div className="booking-step-heading">
            <span className="booking-step-badge">STEP 1</span>
            <span className="booking-step-title">Customer Details</span>
          </div>

          <div className="booking-customer-fields">
            <div>
              <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.35rem' }}>
                Customer Name <span style={{ color: '#d17b76' }}>*</span>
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
            <span className="booking-step-badge">STEP 2</span>
            <span className="booking-step-title">
              {mode === 'ADVANCED' ? 'Scheduled Start Time & Duration' : 'Desired Duration & Category'}
            </span>
          </div>

          {/* Duration Presets (common to both) */}
          <div className="booking-duration-block">
            <label style={{ display: 'block', fontSize: '0.82rem', color: '#94a3b8', marginBottom: '0.5rem' }}>
              Select Duration (1H to 5H)
            </label>
            <div className="booking-duration-options" role="group" aria-label="Booking duration presets">
              {DURATION_PRESETS.map((preset) => (
                <button
                  key={preset.minutes}
                  type="button"
                  onClick={() => setDurationMinutes(preset.minutes)}
                  aria-pressed={durationMinutes === preset.minutes}
                  className={`booking-duration-option ${durationMinutes === preset.minutes ? 'is-selected' : ''}`}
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
                <div className="booking-calculated-window">
                  <div className="booking-calculated-label">CALCULATED TIME WINDOW</div>
                  <div className="booking-calculated-range">
                    {formatClockTime12(advancedStartMs)} → {formatClockTime12(advancedEndMs)}
                  </div>
                  <div className="booking-calculated-sub">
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
                <div className="booking-category-options" role="group" aria-label="Setup category filters">
                  {CATEGORY_TABS.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(cat.id);
                        setSelectedSlotIndex(0);
                      }}
                      aria-pressed={categoryFilter === cat.id}
                      className={`booking-category-option ${categoryFilter === cat.id ? 'is-selected' : ''}`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Spotlight Capacity Card */}
              {activeSlotGroup ? (
                <div className="availability-spotlight-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span
                        className="booking-spotlight-badge"
                        style={{
                          fontSize: '0.75rem',
                          fontWeight: 800,
                          padding: '0.25rem 0.6rem',
                          borderRadius: '6px',
                          letterSpacing: '0.04em',
                        }}
                      >
                        NEXT COMPLETE SLOT (≥ 1H)
                      </span>
                      {activeSlotGroup.isAvailableNow ? (
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#9ebca8' }}>
                          ⚡ AVAILABLE NOW
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#d19a6d' }}>
                          ⏳ {activeSlotGroup.waitFormatted}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleSelectAllInGroup(activeSlotGroup)}
                      className="booking-spotlight-select-all"
                    >
                      + Select All {activeSlotGroup.totalSetups} Setups
                    </button>
                  </div>

                  {/* DIRECT CAPACITY INFORMATION */}
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#ffffff', letterSpacing: '0.01em', marginBottom: '0.35rem' }}>
                    NEXT AVAILABLE · {activeSlotGroup.startTimeFormatted} — {activeSlotGroup.totalSetups} SETUPS, {activeSlotGroup.totalPlayerCapacity} PLAYERS
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', fontSize: '0.88rem' }}>
                    <span>Slot: <strong>{activeSlotGroup.startTimeFormatted} → {activeSlotGroup.endTimeFormatted}</strong></span>
                    <span>•</span>
                    <span>Duration: <strong>{formatDurationHumanFriendly(durationMinutes)}</strong></span>
                    <span>•</span>
                    <span>Available Capacity: <strong>{activeSlotGroup.totalPlayerCapacity} Players total</strong></span>
                  </div>

                  {/* Multiple slot time picker if multiple times exist */}
                  {slotGroups.length > 1 && (
                    <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(190, 207, 219, 0.16)' }}>
                      <span style={{ fontSize: '0.78rem', color: '#aeb8c2', display: 'block', marginBottom: '0.45rem' }}>
                        Other available times for {formatDurationHumanFriendly(durationMinutes)}:
                      </span>
                      <div className="booking-slot-pills-list" role="group" aria-label="Alternative slot start times">
                        {slotGroups.map((g, idx) => (
                          <button
                            key={g.startMs}
                            type="button"
                            onClick={() => {
                              setSelectedSlotIndex(idx);
                              setSelectedSetups({});
                            }}
                            aria-pressed={selectedSlotIndex === idx}
                            className={`booking-slot-pill ${selectedSlotIndex === idx ? 'is-selected' : ''}`}
                          >
                            {g.startTimeFormatted} ({g.totalSetups} setups)
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="booking-empty-availability-box">
                  <AlertCircle size={28} style={{ margin: '0 auto 0.5rem', color: '#d17b76' }} />
                  <div style={{ fontWeight: 700, fontSize: '1rem', color: '#f4f6f8' }}>No Setups Available Today</div>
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
              <span className="booking-step-badge">STEP 3</span>
              <span className="booking-step-title">
                Select Physical Setup(s) & Assign Players
              </span>
            </div>

            <div className="booking-selection-counts">
              Selected: <strong>{totalSetupsSelected} Setups</strong> · <strong>{totalPlayersAllocated} Players</strong>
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
                  >
                    <div>
                      <div className="booking-setup-card-heading" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.35rem' }}>
                        <div>
                          <strong className="booking-setup-name">
                            {setup.name}
                          </strong>
                          <span className="booking-setup-meta">
                            {setup.platform} · Max {setup.maxPlayers}P
                          </span>
                        </div>
                        {isSelected && (
                          <span className="booking-setup-selected">
                            SELECTED
                          </span>
                        )}
                      </div>

                      {/* Status badge */}
                      <div className="booking-setup-status-wrap">
                        <span
                          className={`booking-setup-status ${isAvailable ? 'is-available' : 'is-unavailable'}`}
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
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span>Players:</span>
                        <div className="booking-player-controls" style={{ display: 'flex', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="booking-player-button"
                            disabled={allocatedPlayers <= 1}
                            onClick={(e) => handleAdjustPlayers(setup, -1, e)}
                            aria-label={`Decrease players for ${setup.name}`}
                          >
                            <Minus size={14} />
                          </button>
                          <span className="booking-player-count">
                            {allocatedPlayers}P
                          </span>
                          <button
                            type="button"
                            className="booking-player-button"
                            disabled={allocatedPlayers >= setup.maxPlayers}
                            onClick={(e) => handleAdjustPlayers(setup, 1, e)}
                            aria-label={`Increase players for ${setup.name}`}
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
                      >
                        <div>
                          <div className="booking-setup-card-heading" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.35rem' }}>
                            <div>
                              <strong className="booking-setup-name">
                                {setup.name}
                              </strong>
                              <span className="booking-setup-meta">
                                {setup.platform} · Max {setup.maxPlayers}P
                              </span>
                            </div>
                            {isSelected && (
                              <span className="booking-setup-selected">
                                SELECTED
                              </span>
                            )}
                          </div>

                          <div className="booking-setup-status-wrap">
                            <span className="booking-setup-status is-available">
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
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                            }}
                          >
                            <span>Players:</span>
                            <div className="booking-player-controls" style={{ display: 'flex', alignItems: 'center' }}>
                              <button
                                type="button"
                                className="booking-player-button"
                                disabled={allocatedPlayers <= 1}
                                onClick={(e) => handleAdjustPlayers(setup, -1, e)}
                                aria-label={`Decrease players for ${setup.name}`}
                              >
                                <Minus size={14} />
                              </button>
                              <span className="booking-player-count">
                                {allocatedPlayers}P
                              </span>
                              <button
                                type="button"
                                className="booking-player-button"
                                disabled={allocatedPlayers >= setup.maxPlayers}
                                onClick={(e) => handleAdjustPlayers(setup, 1, e)}
                                aria-label={`Increase players for ${setup.name}`}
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

        {/* ─── STEP 4 (ADVANCED BOOKING ONLY): FOOD SELECTION MENU ─── */}
        {mode === 'ADVANCED' && (
          <div className="booking-form-panel booking-food-panel">
            <div className="booking-step-heading">
              <span className="booking-step-badge">STEP 4</span>
              <span className="booking-step-title">
                Food Selection (Optional · Quantity Only)
              </span>
            </div>

            <BookingFoodSelector
              value={foodItems}
              onChange={setFoodItems}
              disabled={isSubmitting || loadingFoodAvailability}
              menuItems={bookingFoodMenu}
              categories={bookingFoodCategories}
              loading={loadingFoodAvailability}
              catalogError={foodCatalogError}
              onRetryCatalog={() => void loadBookingFoodMenu()}
              enabledItemIds={configuredFoodIds}
            />
          </div>
        )}

        {/* ─── STEP 5 (ADVANCED BOOKING ONLY): MANUAL PAYMENT INFORMATION ─── */}
        {mode === 'ADVANCED' && (
          <div className="booking-form-panel booking-payment-panel">
            <div className="booking-step-heading">
              <span className="booking-step-badge">STEP 5</span>
              <span className="booking-step-title">
                Payment Information
              </span>
            </div>

            <BookingPaymentFields
              paymentStatus={paymentStatus}
              onPaymentStatusChange={setPaymentStatus}
              amountInput={paymentAmountInput}
              onAmountInputChange={setPaymentAmountInput}
              disabled={isSubmitting}
              idPrefix="new-booking"
            />
          </div>
        )}

        {/* ─── MULTI-SETUP SUMMARY & CONFIRMATION ─── */}
        <div
          className={`multi-setup-summary-card ${totalSetupsSelected > 0 ? 'has-selection' : ''}`}
        >
          <div className="booking-summary-top-row">
            <span className="booking-summary-heading">
              Booking Summary
            </span>
            <div className="booking-summary-badges">
              <span className="booking-summary-chip">
                {totalSetupsSelected} {totalSetupsSelected === 1 ? 'Setup' : 'Setups'}
              </span>
              <span className="booking-summary-chip is-players">
                {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'Player' : 'Players'}
              </span>
              <span className="booking-summary-chip">
                {formatDurationHumanFriendly(durationMinutes)}
              </span>
            </div>
          </div>

          {/* Setup Breakdown List */}
          {totalSetupsSelected > 0 ? (
            <div className="booking-summary-breakdown">
              <div className="booking-summary-breakdown-title">
                Assigned Setups & Player Breakdown:
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {selectedEntries.map(([stId, pCount]) => {
                  const s = SETUP_CAPACITY_REGISTRY[stId];
                  return (
                    <div key={stId} className="booking-summary-setup-line">
                      <span>• <strong>{s?.name || stId}</strong> ({s?.platform})</span>
                      <span className="booking-summary-setup-players">{pCount} {pCount === 1 ? 'Player' : 'Players'}</span>
                    </div>
                  );
                })}
              </div>
              <div className="booking-summary-slot-row">
                Scheduled Slot: <strong className="booking-scheduled-slot">{formatClockTime12(targetStartMs)} → {formatClockTime12(targetEndMs)}</strong>
              </div>
              {mode === 'ADVANCED' && (
                <div className="booking-summary-enhancements">
                  <div className="booking-summary-subrow">
                    <span>Food Order:</span>
                    <strong>
                      {foodItems.length > 0
                        ? foodItems.map((item) => `${item.name} × ${item.quantity}`).join(', ')
                        : 'None selected'}
                    </strong>
                  </div>
                  <div className="booking-summary-subrow">
                    <span>Payment Status:</span>
                    <strong>{paymentStatus ? formatBookingPaymentStatusLabel(paymentStatus) : 'Not selected'}</strong>
                  </div>
                  <div className="booking-summary-subrow">
                    <span>Amount Received:</span>
                    <strong>
                      {paymentAmountInput.trim() === ''
                        ? 'Not entered'
                        : formatBookingAmountDisplay(
                            /^\d+$/.test(paymentAmountInput.trim()) ? Number(paymentAmountInput.trim()) : null,
                          )}
                    </strong>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="booking-summary-empty">
              Please select at least one physical setup above to proceed.
            </div>
          )}

          {/* Action button */}
          <button
            type="submit"
            className="booking-confirm-button"
            disabled={isSubmitting || totalSetupsSelected === 0}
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
          className="booking-confirmation-backdrop"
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
          <div className="booking-confirmation-dialog" role="dialog" aria-modal="true" aria-label="Booking Confirmed">
            <div className="booking-confirmation-check">
              <Check size={30} />
            </div>

            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: '0 0 0.5rem', color: '#f4f6f8' }}>
              Booking Confirmed!
            </h2>

            {/* Token Badge */}
            {confirmedBooking.tokenDisplay && (
              <div className="booking-confirmation-token">
                {confirmedBooking.tokenDisplay}
              </div>
            )}

            <div className="booking-confirmation-details">
              <div className="booking-confirmation-row">
                <span>Customer:</span>
                <strong>{confirmedBooking.customerName}</strong>
              </div>
              <div className="booking-confirmation-row">
                <span>Setups:</span>
                <strong className="is-accent">{confirmedBooking.setupSummary}</strong>
              </div>
              <div className="booking-confirmation-row">
                <span>Time:</span>
                <strong>{confirmedBooking.timingDisplay}</strong>
              </div>
              {confirmedBooking.foodItems.length > 0 && (
                <div style={{ marginTop: '0.55rem', paddingTop: '0.55rem', borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: '0.83rem' }}>
                  <div style={{ color: '#94a3b8', marginBottom: '0.25rem' }}>Food Order:</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                    {confirmedBooking.foodItems.map((item) => (
                      <div key={item.itemId} style={{ display: 'flex', justifyContent: 'space-between', color: '#e2e8f0' }}>
                        <span>{item.name}</span>
                        <strong>× {item.quantity}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {confirmedBooking.paymentStatus !== undefined && (
                <div style={{ marginTop: '0.55rem', paddingTop: '0.55rem', borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: '0.84rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>Payment Status:</span>
                    <strong style={{ color: confirmedBooking.paymentStatus === 'PAID' ? '#9ebca8' : '#d19a6d' }}>
                      {formatBookingPaymentStatusLabel(confirmedBooking.paymentStatus)}
                    </strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: '#94a3b8' }}>Amount Received:</span>
                    <strong style={{ color: '#f4f6f8' }}>
                      {formatBookingAmountDisplay(confirmedBooking.paidAmountInr)}
                    </strong>
                  </div>
                </div>
              )}
            </div>

            {/* Print & Navigation buttons */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <button
                type="button"
                onClick={() => printerService.printBookingTicket(confirmedBooking.rawBookings)}
                className="action-btn-primary"
              >
                <Printer size={18} />
                <span>Print Receipt</span>
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <button
                  type="button"
                  onClick={handleResetForAnother}
                  className="action-btn-secondary"
                >
                  + Book Another
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('bookings')}
                  className="action-btn-secondary"
                >
                  View Bookings
                </button>
              </div>

              <button
                type="button"
                onClick={() => onNavigate('dashboard')}
                className="action-btn-outline"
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
