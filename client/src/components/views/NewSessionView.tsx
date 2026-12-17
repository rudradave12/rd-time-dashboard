import React, { useState, useEffect, useMemo } from 'react';
import {
  Zap,
  Timer,
  ArrowLeft,
  Play,
  Check,
  AlertCircle,
  Clock,
  X,
  User,
  Phone,
} from 'lucide-react';
import { PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchSetupsList, createSessionApi } from '../../services/api.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import {
  SETUP_CAPACITY_REGISTRY,
  SetupCapacityRule,
  evaluateStationOperationalState,
} from '../../utils/availabilityEngine.ts';
import { formatClockTime12, isShopClosed } from '../../utils/timeFormat.ts';
import { SetupCard } from '../common/SetupCard.tsx';
import { SetupTimingInfo } from '../common/PhysicalSetupMultiSelect.tsx';
import { ShopClosedBanner } from '../common/ShopClosedBanner.tsx';
import { useLiveGamingRates } from '../../services/gamingRatesStore.ts';
import { resolveLiveHourlyRateInr } from '../../utils/gamingRatesModel.ts';

export type SessionBookingMode = 'REGULAR' | 'OPEN_TIMER';

export interface NewSessionViewProps {
  onNavigate: (view: string) => void;
  preselectedStationId?: string;
  onSessionCreated?: () => void;
  initialMode?: SessionBookingMode;
}

// Strict 1-hour presets (60m to 300m) - no 30m steps, no partial gaps
const DURATION_PRESETS = [
  { minutes: 60, label: '1 HOUR' },
  { minutes: 120, label: '2 HOURS' },
  { minutes: 180, label: '3 HOURS' },
  { minutes: 240, label: '4 HOURS' },
  { minutes: 300, label: '5 HOURS' },
];

const CATEGORY_TABS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All 16' },
  { id: '50_ps5', label: '50" PS5' },
  { id: '50_ps4', label: '50" PS4' },
  { id: '65_ps5', label: '65" PS5' },
  { id: '32_ps4', label: '32" PS4' },
  { id: 'pc', label: 'PC Arena' },
];

export const NewSessionView: React.FC<NewSessionViewProps> = ({
  onNavigate,
  preselectedStationId,
  onSessionCreated,
  initialMode = 'REGULAR',
}) => {
  // The two supported session types can each use one or multiple setups.
  const [mode, setMode] = useState<SessionBookingMode>(initialMode);

  // Live session and booking data with 1-second clock tick
  const { sessions, refreshSessions, now } = useLiveSessions({ enableClockTick: true });
  const { upcomingBookings: bookings, refreshBookings } = useBookings();
  const liveGamingRates = useLiveGamingRates();
  const [, setStations] = useState<PhysicalStationInfo[]>([]);

  // Form State
  const [customerName, setCustomerName] = useState<string>('Customer');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(60);

  // Multi-setup selection state: stationId -> allocated player count
  const [selectedSetups, setSelectedSetups] = useState<Record<string, number>>(() => {
    if (preselectedStationId && SETUP_CAPACITY_REGISTRY[preselectedStationId]) {
      return { [preselectedStationId]: 1 };
    }
    return {};
  });

  // Category filter for the physical setups grid
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');

  // Submission & Conflict State
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [conflictError, setConflictError] = useState<{
    title: string;
    detail: string;
    conflictedStationId?: string;
  } | null>(null);

  // Success summary modal
  const [confirmedSession, setConfirmedSession] = useState<{
    stationNames: string;
    customerName: string;
    totalSetups: number;
    totalPlayers: number;
    tokenDisplay?: string;
    mode: 'REGULAR' | 'OPEN_TIMER';
    durationLabel: string;
    startTimeFormatted: string;
    endTimeFormatted?: string;
  } | null>(null);

  useEffect(() => {
    fetchSetupsList()
      .then((data) => setStations(data))
      .catch((err) => console.error('Failed to load setups:', err));
  }, []);

  useEffect(() => {
    if (preselectedStationId && SETUP_CAPACITY_REGISTRY[preselectedStationId]) {
      setSelectedSetups((prev) => {
        if (!prev[preselectedStationId]) {
          return { ...prev, [preselectedStationId]: 1 };
        }
        return prev;
      });
    }
  }, [preselectedStationId]);

  const handleModeChange = (newMode: SessionBookingMode) => {
    setMode(newMode);
    setConflictError(null);
  };

  // Evaluate operational states of all 16 setups using the authoritative availability engine
  const operationalStates = useMemo(() => {
    const duration = mode === 'OPEN_TIMER' ? 0 : durationMinutes;
    const map: Record<string, ReturnType<typeof evaluateStationOperationalState>> = {};

    for (const setup of Object.values(SETUP_CAPACITY_REGISTRY)) {
      map[setup.id] = evaluateStationOperationalState(
        setup.id,
        now,
        duration,
        sessions,
        bookings,
        undefined,
        now,
        {
          isRequestedOpenTimer: mode === 'OPEN_TIMER',
          bookingMode: mode,
        }
      );
    }
    return map;
  }, [sessions, bookings, mode, durationMinutes, now]);

  // Setup timings map formatted for SetupCard
  const setupTimings = useMemo(() => {
    const result: Record<string, SetupTimingInfo> = {};
    for (const [stId, state] of Object.entries(operationalStates)) {
      result[stId] = {
        statusKind: state.windowStatusKind,
        statusBadgeText: state.windowStatusBadgeText,
        nextAvailableFormatted: state.nextAvailableFormatted,
        durationWindowFormatted: state.durationWindowFormatted,
        occupiedCustomer: state.activeCustomerName,
        remainingOrElapsed: state.windowSecondaryNotice,
        isOpenTimer: state.isOpenTimer,
        isPhysicallyFreeNow: state.isPhysicallyFreeNow,
        isEligibleForRequestedWindow: state.isEligibleForRequestedWindow,
        secondaryNotice: state.windowSecondaryNotice,
        activeEndFormatted: state.activeEndFormatted,
      };
    }
    return result;
  }, [operationalStates]);

  // Determine if setup is physically blocked
  const isSetupBlocked = (setupId: string): boolean => {
    const state = operationalStates[setupId];
    if (!state) return true;
    return !state.isPhysicallyFreeNow || !state.isEligibleForRequestedWindow;
  };

  // Toggle selection of a physical setup
  const handleToggleSelect = (setup: SetupCapacityRule) => {
    setConflictError(null);
    setSelectedSetups((prev) => {
      const next = { ...prev };
      if (next[setup.id]) {
        delete next[setup.id];
      } else {
        if (isSetupBlocked(setup.id)) {
          setConflictError({
            title: 'SETUP NOT AVAILABLE',
            detail: `${setup.name} cannot accommodate the requested ${durationMinutes / 60}H window (${operationalStates[setup.id]?.windowConflictReason || 'already occupied or reserved'}).`,
            conflictedStationId: setup.id,
          });
          return prev;
        }
        next[setup.id] = 1;
      }
      return next;
    });
  };

  // Step player count on a specific selected setup
  const handlePlayerChange = (setup: SetupCapacityRule, delta: number, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setSelectedSetups((prev) => {
      const current = prev[setup.id] || 1;
      const updated = Math.max(1, Math.min(setup.maxPlayers, current + delta));
      return { ...prev, [setup.id]: updated };
    });
  };

  // Deselect a setup from chip list
  const handleDeselectSetup = (stationId: string) => {
    setSelectedSetups((prev) => {
      const next = { ...prev };
      delete next[stationId];
      return next;
    });
  };

  // Clear all selected setups
  const handleClearAllSetups = () => {
    setSelectedSetups({});
    setConflictError(null);
  };

  // Filtered setups based on category tab
  const filteredSetups = useMemo(() => {
    const all = Object.values(SETUP_CAPACITY_REGISTRY);
    if (categoryFilter === 'ALL') return all;
    return all.filter((s) => s.category === categoryFilter);
  }, [categoryFilter]);

  // Aggregated totals
  const selectedEntries = Object.entries(selectedSetups);
  const totalSetupsSelected = selectedEntries.length;
  const totalPlayersAllocated = selectedEntries.reduce((sum, [, p]) => sum + p, 0);
  const liveCombinedHourlyRateInr = selectedEntries.reduce(
    (sum, [stId, pCount]) => sum + resolveLiveHourlyRateInr(stId, pCount, liveGamingRates),
    0,
  );
  const estimatedSessionChargeInr =
    mode === 'OPEN_TIMER'
      ? liveCombinedHourlyRateInr
      : Math.round((liveCombinedHourlyRateInr * durationMinutes) / 60);

  // Compute calculated end time
  const computedEndMs = now + durationMinutes * 60_000;

  // Form submission handler
  const handleStartSession = async () => {
    if (totalSetupsSelected === 0) {
      setConflictError({
        title: 'NO SETUPS SELECTED',
        detail: 'Please select at least one gaming setup before starting.',
      });
      return;
    }

    // Check if any selected setup is blocked
    for (const [stId] of selectedEntries) {
      if (isSetupBlocked(stId)) {
        const setupName = SETUP_CAPACITY_REGISTRY[stId]?.name || stId;
        setConflictError({
          title: 'SETUP NO LONGER AVAILABLE',
          detail: `${setupName} cannot fit the requested duration before an upcoming booking or closing time.`,
          conflictedStationId: stId,
        });
        return;
      }
    }

    setConflictError(null);
    setIsSubmitting(true);

    try {
      const payload = {
        stations: selectedEntries.map(([stId, pCount]) => ({
          stationId: stId,
          playerCount: pCount,
        })),
        mode: mode === 'OPEN_TIMER' ? ('OPEN_TIMER' as const) : ('FIXED' as const),
        plannedDurationMinutes: mode === 'OPEN_TIMER' ? 0 : durationMinutes,
        customerName: customerName.trim() || 'Customer',
        customerPhone: customerPhone.trim(),
      };

      const result = await createSessionApi(payload as any);
      const createdSessions = Array.isArray(result) ? result : [result];
      const firstCreatedSession = createdSessions[0];
      refreshSessions();
      if (onSessionCreated) onSessionCreated();

      const names = selectedEntries
        .map(([stId]) => SETUP_CAPACITY_REGISTRY[stId]?.name || stId)
        .join(', ');

      const tokenDisplay = Array.isArray(result)
        ? result[0]?.tokenDisplay
        : (result as any)?.tokenDisplay;

      setConfirmedSession({
        stationNames: names,
        customerName: customerName.trim() || 'Customer',
        totalSetups: totalSetupsSelected,
        totalPlayers: totalPlayersAllocated,
        tokenDisplay,
        mode,
        durationLabel: mode === 'OPEN_TIMER' ? 'Open Timer (Manual End)' : `${durationMinutes / 60} Hour${durationMinutes > 60 ? 's' : ''}`,
        startTimeFormatted: formatClockTime12(firstCreatedSession?.actualStartTime || firstCreatedSession?.startTime || now),
        endTimeFormatted: mode === 'OPEN_TIMER'
          ? undefined
          : formatClockTime12(firstCreatedSession?.currentEndTime || firstCreatedSession?.endTime || computedEndMs),
      });
    } catch (err: any) {
      setConflictError({
        title: 'START SESSION FAILED',
        detail: err?.message || 'A setup was claimed or experienced a conflict. Please review and try again.',
      });
      refreshSessions();
      refreshBookings();
    } finally {
      setIsSubmitting(false);
    }
  };

  const isClosed = isShopClosed(now);

  return (
    <div
      className="pos-booking-page new-session-view-container"
      data-session-mode={mode}
      style={{ maxWidth: '1280px', margin: '0 auto', padding: '1rem', width: '100%' }}
    >
      {/* ─── TOP BAR & HEADER ─── */}
      <div className="new-session-page-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => onNavigate('dashboard')}
            style={{
              padding: '0.5rem 0.9rem',
              fontSize: '0.82rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              minHeight: '44px',
            }}
            aria-label="Back to Dashboard"
          >
            <ArrowLeft size={16} />
            <span>Dashboard</span>
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 900, color: '#24232B', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Zap size={22} color="#F16B36" aria-hidden="true" />
              <span>New Session</span>
            </h1>
            <span style={{ fontSize: '0.8rem', color: '#58423A', fontWeight: 600 }}>
              Start play right away · Lounge hours 10:00 AM–11:30 PM
            </span>
          </div>
        </div>

        {/* Session type: fixed duration or open timer */}
        <div
          style={{
            display: 'inline-flex',
            background: 'rgba(255, 255, 255, 0.72)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            padding: '4px',
            borderRadius: '16px',
            border: '1px solid rgba(224, 192, 181, 0.75)',
            gap: '4px',
            boxShadow: '0 6px 18px rgba(88, 66, 58, 0.06)',
          }}
          role="group"
          className="new-session-mode-switch"
          aria-label="Session type"
        >
          <button
            type="button"
            aria-pressed={mode === 'REGULAR'}
            className="new-session-mode-option"
            onClick={() => handleModeChange('REGULAR')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '0.55rem 1rem',
              borderRadius: '12px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 800,
              fontSize: '0.82rem',
              background: mode === 'REGULAR' ? 'linear-gradient(135deg, #F16B36, #FFAA65)' : 'transparent',
              color: mode === 'REGULAR' ? '#FFFFFF' : '#58423A',
              boxShadow: mode === 'REGULAR' ? '0 6px 16px rgba(241, 107, 54, 0.28)' : 'none',
              transition: 'all 0.16s ease',
              minHeight: '44px',
            }}
          >
            <Clock size={15} />
            <span>Fixed Duration</span>
            <small style={{ opacity: 0.85 }}>1–5 hr</small>
          </button>

          <button
            type="button"
            aria-pressed={mode === 'OPEN_TIMER'}
            className="new-session-mode-option"
            onClick={() => handleModeChange('OPEN_TIMER')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '0.55rem 1rem',
              borderRadius: '12px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 800,
              fontSize: '0.82rem',
              background: mode === 'OPEN_TIMER' ? 'linear-gradient(135deg, #24232B, #3C3845)' : 'transparent',
              color: mode === 'OPEN_TIMER' ? '#FFFFFF' : '#58423A',
              boxShadow: mode === 'OPEN_TIMER' ? '0 6px 16px rgba(36, 35, 43, 0.24)' : 'none',
              transition: 'all 0.16s ease',
              minHeight: '44px',
            }}
          >
            <Timer size={15} />
            <span>Open Timer</span>
            <small style={{ opacity: 0.85 }}>Manual end</small>
          </button>
        </div>
      </div>

      {/* ─── SHOP CLOSED BANNER ─── */}
      {isClosed && (
        <div style={{ marginBottom: '1rem' }}>
          <ShopClosedBanner />
        </div>
      )}

      {/* ─── CONFLICT / VALIDATION ERROR BANNER ─── */}
      {conflictError && (
        <div
          role="alert"
          style={{
            background: 'rgba(255, 218, 214, 0.82)',
            border: '1px solid rgba(186, 26, 26, 0.35)',
            borderRadius: '16px',
            padding: '0.9rem 1rem',
            marginBottom: '1rem',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem' }}>
            <AlertCircle size={20} color="#BA1A1A" style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <strong style={{ color: '#93000A', fontSize: '0.88rem', display: 'block' }}>
                {conflictError.title}
              </strong>
              <span style={{ color: '#58423A', fontSize: '0.82rem', lineHeight: 1.45 }}>
                {conflictError.detail}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setConflictError(null)}
            style={{
              background: 'none',
              border: 'none',
              color: '#BA1A1A',
              cursor: 'pointer',
              padding: '4px',
              minWidth: '44px',
              minHeight: '44px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            aria-label="Dismiss alert"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {/* ─── MAIN 2-COLUMN POS LAYOUT ─── */}
      <div
        className="pos-layout-container"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))',
          gap: '1rem',
          alignItems: 'start',
        }}
      >
        {/* LEFT COLUMN: CUSTOMER + DURATION + SUMMARY */}
        <div className="pos-left-column" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* SECTION 1: CUSTOMER DETAILS */}
          <div
            className="railway-board-card pos-step-customer"
            style={{ padding: '1.2rem' }}
          >
            <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
              CUSTOMER DETAILS
            </span>
            <h2 style={{ fontSize: '1.08rem', fontWeight: 800, color: '#24232B', margin: '0.2rem 0 0.85rem' }}>
              Guest Information
            </h2>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              <div>
                <label
                  htmlFor="customer-name-input"
                  style={{ display: 'block', fontSize: '0.78rem', color: '#58423A', marginBottom: '5px', fontWeight: 700 }}
                >
                  Customer name
                </label>
                <div style={{ position: 'relative' }}>
                  <User size={15} color="#856A5F" style={{ position: 'absolute', left: '12px', top: '14px' }} />
                  <input
                    id="customer-name-input"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Customer Name"
                    className="input-field"
                    style={{
                      width: '100%',
                      padding: '0.65rem 0.85rem 0.65rem 2.3rem',
                      fontSize: '0.92rem',
                      minHeight: '44px',
                    }}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="customer-phone-input"
                  style={{ display: 'block', fontSize: '0.78rem', color: '#58423A', marginBottom: '5px', fontWeight: 700 }}
                >
                  Phone number (optional)
                </label>
                <div style={{ position: 'relative' }}>
                  <Phone size={15} color="#856A5F" style={{ position: 'absolute', left: '12px', top: '14px' }} />
                  <input
                    id="customer-phone-input"
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Phone number"
                    className="input-field"
                    style={{
                      width: '100%',
                      padding: '0.65rem 0.85rem 0.65rem 2.3rem',
                      fontSize: '0.92rem',
                      minHeight: '44px',
                    }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Fixed-duration sessions only */}
          {mode === 'REGULAR' && (
            <div
              className="railway-board-card pos-step-duration"
              style={{ padding: '1.2rem' }}
            >
              <div className="new-session-duration-meta" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.2rem' }}>
                <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
                  PLAYTIME DURATION
                </span>
                <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#A93800', fontFamily: 'var(--font-mono)' }}>
                  Starts now · {formatClockTime12(now)}
                </span>
              </div>
              <h2 style={{ fontSize: '1.08rem', fontWeight: 800, color: '#24232B', margin: '0.2rem 0 0.85rem' }}>
                Choose Duration
              </h2>

              {/* Strict 1H to 5H Preset Buttons */}
              <div
                className="new-session-duration-options"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))',
                  gap: '0.5rem',
                }}
              >
                {DURATION_PRESETS.map((preset) => {
                  const isSelected = durationMinutes === preset.minutes;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      onClick={() => setDurationMinutes(preset.minutes)}
                      style={{
                        padding: '0.75rem 0.5rem',
                        borderRadius: '14px',
                        border: isSelected ? '2px solid #F16B36' : '1px solid rgba(224, 192, 181, 0.75)',
                        background: isSelected ? 'linear-gradient(135deg, #F16B36, #FFAA65)' : 'rgba(255, 255, 255, 0.72)',
                        color: isSelected ? '#FFFFFF' : '#24232B',
                        fontWeight: 800,
                        fontSize: '0.86rem',
                        cursor: 'pointer',
                        transition: 'all 0.16s ease',
                        minHeight: '48px',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '2px',
                        boxShadow: isSelected ? '0 8px 18px rgba(241, 107, 54, 0.25)' : 'none',
                      }}
                    >
                      <span>{preset.label}</span>
                      <span style={{ fontSize: '0.7rem', color: isSelected ? 'rgba(255,255,255,0.88)' : '#856A5F', fontWeight: 600 }}>
                        {preset.minutes} min
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* End Time Notice */}
              <div style={{ marginTop: '0.85rem', fontSize: '0.8rem', color: '#58423A', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Clock size={14} color="#F16B36" />
                <span>
                  Ends at{' '}
                  <strong style={{ color: '#24232B', fontFamily: 'var(--font-mono)' }}>
                    {formatClockTime12(computedEndMs)}
                  </strong>{' '}
                  ({durationMinutes / 60} Hour{durationMinutes > 60 ? 's' : ''} playtime)
                </span>
              </div>
            </div>
          )}

          {/* OPEN TIMER MODE NOTICE */}
          {mode === 'OPEN_TIMER' && (
            <div
              className="railway-board-card pos-step-duration pos-step-opentimer"
              style={{
                padding: '1.2rem',
                background: 'rgba(254, 243, 199, 0.6)',
                border: '1px solid rgba(180, 83, 9, 0.28)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.35rem' }}>
                <Timer size={18} color="#B45309" />
                <strong style={{ color: '#92400E', fontSize: '0.98rem' }}>Open Timer Mode</strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.84rem', color: '#58423A', lineHeight: 1.5 }}>
                Counts upward starting at <strong style={{ color: '#24232B' }}>00:00:00</strong> with no fixed end time.
                Selected setups remain occupied until staff closes the session.
              </p>
            </div>
          )}

          {/* SECTION 3: SESSION SUMMARY */}
          <div
            className="railway-board-card pos-step-summary"
            style={{
              padding: '1.25rem',
              border: totalSetupsSelected > 0
                ? '1.5px solid rgba(241, 107, 54, 0.55)'
                : undefined,
            }}
          >
            <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
              LIVE SUMMARY
            </span>
            <h2 style={{ fontSize: '1.08rem', fontWeight: 800, color: '#24232B', margin: '0.2rem 0 0.85rem' }}>
              Session Summary
            </h2>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.86rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#58423A' }}>
                <span>Customer:</span>
                <strong style={{ color: '#24232B' }}>{customerName || 'Customer'}</strong>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#58423A' }}>
                <span>Setups selected:</span>
                <strong style={{ color: totalSetupsSelected > 0 ? '#A93800' : '#BA1A1A' }}>
                  {totalSetupsSelected > 0
                    ? `${totalSetupsSelected} Setup${totalSetupsSelected > 1 ? 's' : ''}`
                    : 'None selected'}
                </strong>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#58423A' }}>
                <span>Total Players:</span>
                <strong style={{ color: '#A93800' }}>
                  {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'Player' : 'Players'}
                </strong>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#58423A' }}>
                <span>Mode:</span>
                <strong style={{ color: '#24232B' }}>
                  {mode === 'OPEN_TIMER' ? 'Open Timer' : `Fixed · ${durationMinutes / 60} hr`}
                </strong>
              </div>

              {mode === 'REGULAR' && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#58423A' }}>
                  <span>Timeline:</span>
                  <strong style={{ color: '#24232B', fontFamily: 'var(--font-mono)' }}>
                    {formatClockTime12(now)} → {formatClockTime12(computedEndMs)}
                  </strong>
                </div>
              )}

              {totalSetupsSelected > 0 && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    color: '#58423A',
                    paddingTop: '0.45rem',
                    marginTop: '0.2rem',
                    borderTop: '1px dashed rgba(224, 192, 181, 0.85)',
                  }}
                >
                  <span>{mode === 'OPEN_TIMER' ? 'Live Hourly Tariff:' : 'Estimated Gaming Charge:'}</span>
                  <strong className="tabular-nums" style={{ color: '#A93800', fontSize: '0.96rem' }}>
                    ₹{estimatedSessionChargeInr.toLocaleString('en-IN')}
                    {mode === 'OPEN_TIMER' ? '/hr' : ''}
                  </strong>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: MULTI-SETUP SELECTION GRID */}
        <div className="pos-right-column" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="railway-board-card" style={{ padding: '1.2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.85rem' }}>
              <div>
                <span style={{ fontSize: '0.7rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
                  SETUP SELECTION
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '2px' }}>
                  <h2 style={{ fontSize: '1.08rem', fontWeight: 800, color: '#24232B', margin: 0 }}>
                    Choose Setups
                  </h2>
                  {totalSetupsSelected > 0 && (
                    <span
                      aria-live="polite"
                      style={{
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        padding: '3px 9px',
                        borderRadius: '999px',
                        background: 'rgba(241, 107, 54, 0.14)',
                        color: '#A93800',
                        border: '1px solid rgba(241, 107, 54, 0.35)',
                      }}
                    >
                      {totalSetupsSelected} {totalSetupsSelected === 1 ? 'setup' : 'setups'} · {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'player' : 'players'}
                    </span>
                  )}
                </div>
              </div>

              {totalSetupsSelected > 0 && (
                <button
                  type="button"
                  className="new-session-clear-selection"
                  onClick={handleClearAllSetups}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    color: '#58423A',
                    background: 'rgba(255, 255, 255, 0.72)',
                    border: '1px solid rgba(224, 192, 181, 0.8)',
                    borderRadius: '10px',
                    padding: '5px 10px',
                    cursor: 'pointer',
                    minHeight: '36px',
                  }}
                >
                  <X size={13} />
                  <span>Clear Selection</span>
                </button>
              )}
            </div>

            {/* Selected Setup Mini Chips Bar */}
            {totalSetupsSelected > 0 && (
              <div
                style={{
                  display: 'flex',
                  gap: '0.4rem',
                  flexWrap: 'wrap',
                  marginBottom: '0.85rem',
                  padding: '0.55rem',
                  background: 'rgba(255, 246, 238, 0.8)',
                  borderRadius: '12px',
                  border: '1px solid rgba(241, 107, 54, 0.28)',
                }}
              >
                {selectedEntries.map(([stId, pCount]) => {
                  const setup = SETUP_CAPACITY_REGISTRY[stId];
                  if (!setup) return null;
                  return (
                    <div
                      key={stId}
                      className="new-session-selected-chip"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        background: 'rgba(255, 255, 255, 0.9)',
                        border: '1px solid rgba(241, 107, 54, 0.45)',
                        borderRadius: '10px',
                        padding: '4px 9px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        color: '#24232B',
                      }}
                    >
                      <span>{setup.name}</span>
                      <span style={{ color: '#A93800', fontWeight: 800 }}>({pCount}P)</span>
                      <button
                        type="button"
                        className="new-session-selected-remove"
                        onClick={() => handleDeselectSetup(stId)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#856A5F',
                          cursor: 'pointer',
                          padding: '0 2px',
                          display: 'flex',
                          alignItems: 'center',
                        }}
                        aria-label={`Deselect ${setup.name}`}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <p className="new-session-setup-guidance">
              Select any number of available setups. Tap a selected setup again to remove it.
            </p>

            {/* Category Filter Tabs */}
            <div
              className="new-session-category-tabs"
              style={{
                display: 'flex',
                gap: '0.4rem',
                overflowX: 'auto',
                paddingBottom: '0.5rem',
                marginBottom: '0.85rem',
                scrollbarWidth: 'none',
              }}
            >
              {CATEGORY_TABS.map((tab) => {
                const isActive = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryFilter(tab.id)}
                    style={{
                      padding: '6px 14px',
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      borderRadius: '999px',
                      border: isActive ? '1px solid #F16B36' : '1px solid rgba(224, 192, 181, 0.75)',
                      background: isActive ? 'linear-gradient(135deg, #F16B36, #FFAA65)' : 'rgba(255, 255, 255, 0.7)',
                      color: isActive ? '#FFFFFF' : '#58423A',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      minHeight: '38px',
                      transition: 'all 0.16s ease',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Setups Grid */}
            <div
              className="physical-setups-cards-grid"
              style={{
                display: 'grid',
                gap: '0.85rem',
                minWidth: 0,
              }}
            >
              {filteredSetups.map((setup) => {
                const isSelected = setup.id in selectedSetups;
                const blocked = isSetupBlocked(setup.id);
                const timing = setupTimings[setup.id];
                const assignedPlayers = selectedSetups[setup.id] || 1;

                return (
                  <SetupCard
                    key={setup.id}
                    setup={setup}
                    isSelected={isSelected}
                    playerCount={assignedPlayers}
                    timing={timing}
                    isBlocked={blocked}
                    mode={mode}
                    onToggleSelect={handleToggleSelect}
                    onPlayerChange={handlePlayerChange}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* ─── SHARED SESSION ACTION BAR ─── */}
      {totalSetupsSelected > 0 && (
        <div className="session-create-action-bar" role="region" aria-label="Session summary and start action">
          <div className="session-create-action-info" aria-live="polite">
            <div className="session-create-action-setups">
              <strong style={{ color: '#A93800' }}>
                {totalSetupsSelected} {totalSetupsSelected === 1 ? 'Setup' : 'Setups'}
              </strong>{' '}
              · <span>{totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'Player' : 'Players'}</span>
            </div>
            <div className="session-create-action-meta">
              {mode === 'OPEN_TIMER' ? (
                <span style={{ color: '#B45309', fontWeight: 700 }}>Open timer · End manually</span>
              ) : (
                <span style={{ color: '#58423A', fontWeight: 600 }}>
                  {durationMinutes / 60} hr · Ends {formatClockTime12(computedEndMs)}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="session-create-action-button"
            onClick={handleStartSession}
            disabled={isSubmitting}
            style={{
              background: mode === 'OPEN_TIMER'
                ? 'linear-gradient(135deg, #24232B, #3C3845)'
                : 'linear-gradient(135deg, #F16B36, #FFAA65)',
              color: '#FFFFFF',
            }}
          >
            <Play size={16} fill="currentColor" />
            <span>
              {isSubmitting
                ? 'Starting…'
                : mode === 'OPEN_TIMER'
                ? 'Start Open Timer'
                : totalSetupsSelected > 1 ? `Start on ${totalSetupsSelected} Setups` : 'Start Session'}
            </span>
          </button>
        </div>
      )}

      {/* ─── CONFIRMATION SUCCESS MODAL ─── */}
      {confirmedSession && (
        <div
          className="new-session-confirm-overlay"
          data-scroll-lock-overlay="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-session-confirm-title"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(36, 35, 43, 0.5)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
          }}
        >
          <div
            className="new-session-confirm-card"
            style={{
              background: 'rgba(255, 250, 246, 0.96)',
              border: '1px solid rgba(241, 107, 54, 0.35)',
              borderRadius: '24px',
              padding: '1.75rem',
              maxWidth: '480px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 24px 54px rgba(36, 35, 43, 0.24)',
            }}
          >
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '18px',
                background: 'rgba(220, 252, 231, 0.92)',
                color: '#15803D',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 1rem',
              }}
            >
              <Check size={30} strokeWidth={3} />
            </div>

            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
              SESSION STARTED
            </span>
            <h3 id="new-session-confirm-title" style={{ fontSize: '1.45rem', fontWeight: 900, color: '#24232B', margin: '0.25rem 0 0.5rem' }}>
              {confirmedSession.tokenDisplay || 'Token Issued'}
            </h3>

            <div
              style={{
                background: 'rgba(255, 255, 255, 0.78)',
                border: '1px solid rgba(224, 192, 181, 0.65)',
                borderRadius: '14px',
                padding: '0.9rem',
                margin: '1rem 0 1.25rem',
                textAlign: 'left',
                fontSize: '0.86rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.45rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#58423A' }}>Setups:</span>
                <strong style={{ color: '#24232B', textAlign: 'right', maxWidth: '60%' }}>
                  {confirmedSession.stationNames}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#58423A' }}>Customer:</span>
                <strong style={{ color: '#24232B' }}>{confirmedSession.customerName}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#58423A' }}>Capacity:</span>
                <strong style={{ color: '#A93800' }}>
                  {confirmedSession.totalSetups} Setup{confirmedSession.totalSetups > 1 ? 's' : ''} · {confirmedSession.totalPlayers} Players
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#58423A' }}>Playtime:</span>
                <strong style={{ color: '#24232B' }}>
                  {confirmedSession.durationLabel}
                </strong>
              </div>
              {confirmedSession.endTimeFormatted && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: '#58423A' }}>Ends At:</span>
                  <strong style={{ color: '#24232B', fontFamily: 'var(--font-mono)' }}>{confirmedSession.endTimeFormatted}</strong>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setConfirmedSession(null);
                  onNavigate('sessions');
                }}
                style={{ flex: 1, minHeight: '44px' }}
              >
                Go to Active Play
              </button>

              <button
                type="button"
                className="btn btn-action-primary new-session-start-button"
                onClick={() => {
                  setConfirmedSession(null);
                  setSelectedSetups({});
                  setCustomerName('Customer');
                  setCustomerPhone('');
                }}
                style={{ flex: 1, minHeight: '44px' }}
              >
                New Session
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
