import React, { useState, useEffect, useMemo } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  Gamepad2,
  Home,
  Monitor,
  Phone,
  Play,
  Timer,
  Tv,
  User,
  X,
} from 'lucide-react';
import {
  BookingRecord,
  GameSession,
  INITIAL_STATIONS,
  PhysicalStationInfo,
  type WalletMemberPass,
} from '@rd-dashboard/shared';
import { fetchSetupsList, createSessionApi } from '../../services/api.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import {
  SETUP_CAPACITY_REGISTRY,
  SetupCapacityRule,
  evaluateStationOperationalState,
} from '../../utils/availabilityEngine.ts';
import { formatClockTime12, isShopClosed } from '../../utils/timeFormat.ts';
import { SetupTimingInfo } from '../common/PhysicalSetupMultiSelect.tsx';
import { ShopClosedBanner } from '../common/ShopClosedBanner.tsx';
import { NewSessionSetupCard } from '../session/NewSessionSetupCard.tsx';
import {
  NEW_SESSION_CATEGORY_TABS,
  type NewSessionCategoryId,
  groupSetupsByCategory,
  resolveNewSessionCategoryId,
  splitFormattedClockTime,
} from '../../utils/newSessionGroupsModel.ts';
import { SelectedMemberSummary } from '../wallet/SelectedMemberSummary.tsx';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import '../../styles/new-session.css';

export type SessionBookingMode = 'REGULAR' | 'OPEN_TIMER';

export interface NewSessionPreviewData {
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  members?: readonly WalletMemberPass[];
  nowMs?: number;
  onPreviewStart?: (payload: {
    stations: Array<{ stationId: string; playerCount: number }>;
    mode: 'FIXED' | 'OPEN_TIMER';
    plannedDurationMinutes: number;
    customerName: string;
    customerPhone: string;
    memberId?: string | null;
    memberCode?: string | null;
  }) => { tokenDisplay?: string } | void;
}

export interface NewSessionViewProps {
  onNavigate: (view: string) => void;
  preselectedStationId?: string;
  onSessionCreated?: () => void;
  initialMode?: SessionBookingMode;
  previewData?: NewSessionPreviewData;
}

// Strict 1-hour presets (60m to 300m) — unchanged existing options
const DURATION_PRESETS = [
  { minutes: 60, label: '1 HOUR' },
  { minutes: 120, label: '2 HOURS' },
  { minutes: 180, label: '3 HOURS' },
  { minutes: 240, label: '4 HOURS' },
  { minutes: 300, label: '5 HOURS' },
];

export const NewSessionView: React.FC<NewSessionViewProps> = ({
  onNavigate,
  preselectedStationId,
  onSessionCreated,
  initialMode = 'REGULAR',
  previewData,
}) => {
  const { isAdmin, hasModePermission } = useVerifiedAccountRole();
  const isPreviewMode = Boolean(previewData);
  const canFixedMode = isPreviewMode || isAdmin || hasModePermission('fixedTimer');
  const canOpenMode = isPreviewMode || isAdmin || hasModePermission('openTimer');
  const canAttachMember = isPreviewMode || isAdmin;
  const resolvedInitialMode: SessionBookingMode =
    initialMode === 'OPEN_TIMER'
      ? (canOpenMode ? 'OPEN_TIMER' : 'REGULAR')
      : (canFixedMode ? 'REGULAR' : canOpenMode ? 'OPEN_TIMER' : 'REGULAR');

  const [mode, setMode] = useState<SessionBookingMode>(resolvedInitialMode);

  useEffect(() => {
    if (mode === 'REGULAR' && !canFixedMode && canOpenMode) {
      setMode('OPEN_TIMER');
    } else if (mode === 'OPEN_TIMER' && !canOpenMode && canFixedMode) {
      setMode('REGULAR');
    }
  }, [mode, canFixedMode, canOpenMode]);

  // Live session and booking data with 1-second clock tick
  const liveSessionsHook = useLiveSessions({
    enableClockTick: true,
    disabled: Boolean(previewData),
  });
  const liveBookingsHook = useBookings({ disabled: Boolean(previewData) });
  const sessions = previewData ? (previewData.sessions as GameSession[]) : liveSessionsHook.sessions;
  const bookings = previewData ? (previewData.bookings as BookingRecord[]) : liveBookingsHook.upcomingBookings;
  const now = previewData?.nowMs ?? liveSessionsHook.now;
  const refreshSessions = previewData ? () => {} : liveSessionsHook.refreshSessions;
  const refreshBookings = previewData ? () => {} : liveBookingsHook.refreshBookings;
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);

  // Form state
  const [customerName, setCustomerName] = useState<string>('Customer');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [selectedMember, setSelectedMember] = useState<WalletMemberPass | null>(null);
  const [durationMinutes, setDurationMinutes] = useState<number>(60);

  // Bottom-sheet presentation state for Fixed Session duration selector
  const [timeSheetOpen, setTimeSheetOpen] = useState<boolean>(false);
  const [draftDurationMinutes, setDraftDurationMinutes] = useState<number>(60);

  // Multi-setup selection state: stationId -> allocated player count
  const [selectedSetups, setSelectedSetups] = useState<Record<string, number>>(() => {
    if (preselectedStationId && SETUP_CAPACITY_REGISTRY[preselectedStationId]) {
      return { [preselectedStationId]: 1 };
    }
    return {};
  });

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | NewSessionCategoryId>('ALL');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [conflictError, setConflictError] = useState<{
    title: string;
    detail: string;
    conflictedStationId?: string;
  } | null>(null);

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
    if (previewData) return;
    fetchSetupsList()
      .then((data) => setStations(data))
      .catch((err) => console.error('Failed to load setups:', err));
  }, [previewData]);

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

  useEffect(() => {
    if (!timeSheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setTimeSheetOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [timeSheetOpen]);

  const handleModeChange = (newMode: SessionBookingMode) => {
    setMode(newMode);
    setConflictError(null);
    if (newMode === 'OPEN_TIMER') {
      setTimeSheetOpen(false);
    }
  };

  const handleSelectMember = (member: WalletMemberPass | null) => {
    const prevMember = selectedMember;
    setSelectedMember(member);
    if (member) {
      if (!customerName.trim() || customerName.trim() === 'Customer' || (prevMember && customerName.trim() === prevMember.fullName)) {
        setCustomerName(member.fullName);
      }
      if ((!customerPhone.trim() || (prevMember && customerPhone.trim() === prevMember.phone)) && member.phone) {
        setCustomerPhone(member.phone);
      }
    } else if (prevMember) {
      if (customerName.trim() === prevMember.fullName) {
        setCustomerName('Customer');
      }
      if (customerPhone.trim() === prevMember.phone) {
        setCustomerPhone('');
      }
    }
  };

  // Authoritative availability engine evaluation (unchanged)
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
        },
      );
    }
    return map;
  }, [sessions, bookings, mode, durationMinutes, now]);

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

  const isSetupBlocked = (setupId: string): boolean => {
    const state = operationalStates[setupId];
    if (!state) return true;
    return !state.isPhysicallyFreeNow || !state.isEligibleForRequestedWindow;
  };

  const handleToggleSelect = (setup: SetupCapacityRule) => {
    setConflictError(null);
    setSelectedSetups((prev) => {
      const next = { ...prev };
      if (next[setup.id]) {
        delete next[setup.id];
      } else {
        if (isSetupBlocked(setup.id)) {
          setConflictError({
            title: 'Setup not available',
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

  const handleSelectPlayerCount = (setup: SetupCapacityRule, nextCount: number) => {
    const clamped = Math.max(1, Math.min(setup.maxPlayers, Math.trunc(nextCount)));
    setSelectedSetups((prev) => {
      if (!(setup.id in prev)) return prev;
      return { ...prev, [setup.id]: clamped };
    });
  };

  const handleDeselectSetup = (stationId: string) => {
    setSelectedSetups((prev) => {
      const next = { ...prev };
      delete next[stationId];
      return next;
    });
  };

  const handleClearAllSetups = () => {
    setSelectedSetups({});
    setConflictError(null);
  };

  const stationMetaById = useMemo<Record<string, PhysicalStationInfo>>(() => {
    const map: Record<string, PhysicalStationInfo> = {};
    for (const station of INITIAL_STATIONS) {
      map[station.id] = station;
    }
    for (const station of stations) {
      if (!station?.id) continue;
      map[station.id] = { ...map[station.id], ...station };
    }
    return map;
  }, [stations]);

  const filteredSetups = useMemo(() => {
    const all = Object.values(SETUP_CAPACITY_REGISTRY);
    if (categoryFilter === 'ALL') return all;
    return all.filter((s) => resolveNewSessionCategoryId(s, stationMetaById[s.id]) === categoryFilter);
  }, [categoryFilter, stationMetaById]);

  const categoryGroups = useMemo(
    () => groupSetupsByCategory(filteredSetups, stationMetaById),
    [filteredSetups, stationMetaById],
  );

  const selectedEntries = Object.entries(selectedSetups);
  const totalSetupsSelected = selectedEntries.length;
  const totalPlayersAllocated = selectedEntries.reduce((sum, [, p]) => sum + p, 0);

  const computedEndMs = now + durationMinutes * 60_000;
  const draftEndMs = now + draftDurationMinutes * 60_000;
  const startParts = splitFormattedClockTime(formatClockTime12(now));
  const endParts = splitFormattedClockTime(formatClockTime12(computedEndMs));
  const progressPercent = Math.min(100, Math.round((durationMinutes / 300) * 100));

  const openTimeSheet = () => {
    setDraftDurationMinutes(durationMinutes);
    setTimeSheetOpen(true);
  };

  const confirmTimeSheet = () => {
    setDurationMinutes(draftDurationMinutes);
    setTimeSheetOpen(false);
    setConflictError(null);
  };

  // Existing session creation handler (unchanged logic & payload)
  const handleStartSession = async () => {
    if (totalSetupsSelected === 0) {
      setConflictError({
        title: 'No setups selected',
        detail: 'Please select at least one gaming setup before starting.',
      });
      return;
    }

    for (const [stId] of selectedEntries) {
      if (isSetupBlocked(stId)) {
        const setupName = SETUP_CAPACITY_REGISTRY[stId]?.name || stId;
        setConflictError({
          title: 'Setup no longer available',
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
        memberId: selectedMember?.id ?? null,
        memberCode: selectedMember?.memberCode ?? null,
      };

      let result: any;
      if (previewData?.onPreviewStart) {
        const tokenBuf = new Uint32Array(1);
        globalThis.crypto.getRandomValues(tokenBuf);
        result = previewData.onPreviewStart(payload) || {
          tokenDisplay: `RD-${100 + (tokenBuf[0] % 900)}`,
        };
      } else {
        result = await createSessionApi(payload as any);
      }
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
        durationLabel:
          mode === 'OPEN_TIMER'
            ? 'Open Timer (Manual End)'
            : `${durationMinutes / 60} Hour${durationMinutes > 60 ? 's' : ''}`,
        startTimeFormatted: formatClockTime12(
          firstCreatedSession?.actualStartTime || firstCreatedSession?.startTime || now,
        ),
        endTimeFormatted:
          mode === 'OPEN_TIMER'
            ? undefined
            : formatClockTime12(
                firstCreatedSession?.currentEndTime ||
                  firstCreatedSession?.endTime ||
                  computedEndMs,
              ),
      });
    } catch (err: any) {
      setConflictError({
        title: 'Start session failed',
        detail:
          err?.message ||
          'A setup was claimed or experienced a conflict. Please review and try again.',
      });
      refreshSessions();
      refreshBookings();
    } finally {
      setIsSubmitting(false);
    }
  };

  const isClosed = isShopClosed(now);
  const startButtonLabel = isSubmitting
    ? 'Starting…'
    : mode === 'OPEN_TIMER'
      ? 'Start Open Timer'
      : totalSetupsSelected > 1
        ? `Start on ${totalSetupsSelected} Setups`
        : 'Start Session';

  return (
    <div
      className="rd-ns-page"
      data-session-mode={mode}
      data-testid="new-session-view"
    >
      {/* ─── HEADER & MODE SWITCHER ─── */}
      <section className="rd-ns-hero-head" aria-label="Session mode">
        <div className="rd-ns-hero-top">
          <div className="rd-ns-hero-copy">
            <span className="rd-ns-eyebrow">
              {mode === 'OPEN_TIMER' ? 'Open Timer Mode' : 'Fixed Session Mode'}
            </span>
            <h1 className="rd-ns-title">
              {mode === 'OPEN_TIMER' ? 'Start Open Timer' : 'Fixed Session'}
            </h1>
            <p className="rd-ns-subtitle">
              {mode === 'OPEN_TIMER'
                ? 'Starts right away and counts upward until staff ends the session.'
                : 'Choose available setups, set your duration, and start immediately.'}
            </p>
          </div>
        </div>

        <div
          className="rd-ns-mode-switch"
          role="group"
          aria-label="Choose session mode"
          data-testid="ns-mode-switch"
        >
          <button
            type="button"
            className={`rd-ns-mode-btn ${mode === 'REGULAR' ? 'is-active-fixed' : ''}`}
            aria-pressed={mode === 'REGULAR'}
            disabled={!canFixedMode}
            onClick={() => canFixedMode && handleModeChange('REGULAR')}
            data-testid="ns-mode-fixed-btn"
          >
            <Clock size={16} aria-hidden="true" />
            <span>Fixed Session</span>
          </button>

          <button
            type="button"
            className={`rd-ns-mode-btn ${mode === 'OPEN_TIMER' ? 'is-active' : ''}`}
            aria-pressed={mode === 'OPEN_TIMER'}
            disabled={!canOpenMode}
            onClick={() => canOpenMode && handleModeChange('OPEN_TIMER')}
            data-testid="ns-mode-open-btn"
          >
            <Timer size={16} aria-hidden="true" />
            <span>Open Timer</span>
          </button>
        </div>
      </section>

      {/* ─── SHOP CLOSED BANNER ─── */}
      {isClosed && <ShopClosedBanner />}

      {/* ─── CONFLICT / VALIDATION ERROR BANNER ─── */}
      {conflictError && (
        <div className="rd-ns-alert" role="alert" data-testid="ns-conflict-alert">
          <div className="rd-ns-alert-lead">
            <AlertCircle size={19} aria-hidden="true" />
            <div>
              <strong>{conflictError.title}</strong>
              <span>{conflictError.detail}</span>
            </div>
          </div>
          <button
            type="button"
            className="rd-ns-alert-close"
            onClick={() => setConflictError(null)}
            aria-label="Dismiss alert"
          >
            <X size={17} />
          </button>
        </div>
      )}

      {/* ─── POSITION 2: SESSION TIME (FIXED) / OPEN TIMER START ─── */}
      {mode === 'REGULAR' ? (
        <section className="rd-ns-surface" aria-label="Session schedule">
          <div className="rd-ns-section-head">
            <h2>Session Time</h2>
            <span className="rd-ns-section-meta tabular-nums">
              {durationMinutes / 60} {durationMinutes === 60 ? 'hour' : 'hours'}
            </span>
          </div>

          <div className="rd-ns-time-stack-wrap">
            <div className="rd-ns-time-stack">
              {/* Start Time Card */}
              <button
                type="button"
                className="rd-ns-time-card"
                onClick={openTimeSheet}
                data-testid="ns-start-time-card"
                aria-label={`Start time ${startParts.timePart} ${startParts.periodPart}, starts immediately. Tap to review duration.`}
              >
                <div className="rd-ns-time-card-left">
                  <span className="rd-ns-time-label">Start Time</span>
                  <div className="rd-ns-time-value tabular-nums">
                    <span className="rd-ns-time-digits">{startParts.timePart}</span>
                    <span className="rd-ns-time-meridiem">{startParts.periodPart}</span>
                  </div>
                </div>
                <div className="rd-ns-time-right">
                  <span className="rd-ns-time-hint">Starts now</span>
                  <span className="rd-ns-time-hint">Today · IST</span>
                </div>
              </button>

              <span className="rd-ns-time-connector" aria-hidden="true">
                <ArrowDown size={15} strokeWidth={2.7} />
              </span>

              {/* End Time Card */}
              <button
                type="button"
                className="rd-ns-time-card is-end"
                onClick={openTimeSheet}
                data-testid="ns-end-time-card"
                aria-label={`End time ${endParts.timePart} ${endParts.periodPart}. Tap to change duration.`}
              >
                <div className="rd-ns-time-card-left">
                  <span className="rd-ns-time-label">End Time</span>
                  <div className="rd-ns-time-value tabular-nums">
                    <span className="rd-ns-time-digits">{endParts.timePart}</span>
                    <span className="rd-ns-time-meridiem">{endParts.periodPart}</span>
                  </div>
                </div>
                <div className="rd-ns-time-right">
                  <span className="rd-ns-time-edit-cta">
                    <span>Duration</span>
                    <ChevronDown size={14} />
                  </span>
                  <span className="rd-ns-time-hint tabular-nums">{durationMinutes} min</span>
                </div>
              </button>
            </div>

            {/* Horizontal Timeline Progress Indicator */}
            <div className="rd-ns-timeline-bar" data-testid="ns-duration-summary">
              <div className="rd-ns-timeline-labels tabular-nums">
                <span>{formatClockTime12(now)}</span>
                <span className="rd-ns-timeline-duration">
                  {durationMinutes / 60} Hr Fixed
                </span>
                <span>{formatClockTime12(computedEndMs)}</span>
              </div>
              <div
                className="rd-ns-timeline-track"
                role="progressbar"
                aria-label="Selected session duration scale"
                aria-valuenow={durationMinutes}
                aria-valuemin={60}
                aria-valuemax={300}
              >
                <div
                  className="rd-ns-timeline-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          </div>
        </section>
      ) : (
        /* OPEN TIMER: Immediate-Start Status Card (No End Time Picker) */
        <section className="rd-ns-open-card" aria-label="Open timer start status" data-testid="ns-open-timer-card">
          <div className="rd-ns-open-top">
            <span className="rd-ns-open-kicker">
              <Timer size={15} />
              <span>Start Now · Manual End</span>
            </span>
            <span className="rd-ns-open-clock tabular-nums">00:00:00</span>
          </div>

          <div className="rd-ns-open-now">
            <div className="rd-ns-time-value tabular-nums">
              <span className="rd-ns-time-digits">{startParts.timePart}</span>
              <span className="rd-ns-time-meridiem">{startParts.periodPart}</span>
            </div>
            <span className="rd-ns-time-hint">Today · IST</span>
          </div>

          <p className="rd-ns-open-desc">
            No fixed end time required. Timer counts upward from start until staff manually ends the session.
          </p>
        </section>
      )}

      {/* ─── POSITION 3: MAIN CONTENT GRID (DESKTOP 2-COL / MOBILE STACK) ─── */}
      <div className="rd-ns-grid">
        {/* SETUP SELECTION — ORANGE PLAYER GROUPS + DARK CHARCOAL CARDS */}
        <section className="rd-ns-setups-col" aria-label="Gaming setup selection">
          <div className="rd-ns-surface">
            <div className="rd-ns-section-head">
              <div>
                <h2>Choose Setups</h2>
                <span className="rd-ns-section-meta tabular-nums">
                  {filteredSetups.length} {filteredSetups.length === 1 ? 'station' : 'stations'} · Grouped by category
                </span>
              </div>

              {totalSetupsSelected > 0 && (
                <button
                  type="button"
                  className="rd-ns-clear-btn"
                  onClick={handleClearAllSetups}
                  data-testid="ns-clear-selection-btn"
                >
                  <X size={13} />
                  <span>Clear ({totalSetupsSelected})</span>
                </button>
              )}
            </div>

            <div className="rd-ns-cat-strip" role="tablist" aria-label="Filter stations by category">
              {NEW_SESSION_CATEGORY_TABS.map((tab) => {
                const isActive = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`rd-ns-cat-btn ${isActive ? 'is-active' : ''}`}
                    onClick={() => setCategoryFilter(tab.id)}
                    data-testid={`ns-cat-${tab.id}`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {categoryGroups.length === 0 ? (
              <div className="rd-ns-empty-group">
                No setups found in this category.
              </div>
            ) : (
              <div className="rd-ns-groups-list" data-testid="ns-category-groups">
                {categoryGroups.map((group) => {
                  const availableInGroup = group.setups.filter((s) => !isSetupBlocked(s.id)).length;
                  const hasSelectedInGroup = group.setups.some((s) => s.id in selectedSetups);

                  return (
                    <section
                      key={group.categoryId}
                      className={`rd-ns-player-group ${hasSelectedInGroup ? 'has-selection' : ''}`}
                      data-testid={`ns-category-group-${group.categoryId}`}
                      data-category-id={group.categoryId}
                      aria-label={`${group.heading} setups`}
                    >
                      <div className="rd-ns-group-head">
                        <div className="rd-ns-group-lead">
                          <span className="rd-ns-group-icon" aria-hidden="true">
                            {group.platform === 'PC' ? (
                              <Monitor size={16} strokeWidth={2.3} />
                            ) : group.platform === 'PS5' ? (
                              <Gamepad2 size={16} strokeWidth={2.3} />
                            ) : (
                              <Tv size={16} strokeWidth={2.3} />
                            )}
                          </span>
                          <div className="rd-ns-group-title-wrap">
                            <h3 className="rd-ns-group-title">{group.heading}</h3>
                            <span className="rd-ns-group-sub">{group.subtitle}</span>
                          </div>
                        </div>

                        <span className="rd-ns-group-avail tabular-nums">
                          {availableInGroup}/{group.setups.length} free
                        </span>
                      </div>

                      <div className="rd-ns-group-cards">
                        {group.setups.map((setup) => {
                          const isSelected = setup.id in selectedSetups;
                          const blocked = isSetupBlocked(setup.id);
                          const assignedPlayers = selectedSetups[setup.id] || 1;
                          return (
                            <NewSessionSetupCard
                              key={setup.id}
                              setup={setup}
                              isSelected={isSelected}
                              playerCount={assignedPlayers}
                              allowedPlayerCounts={stationMetaById[setup.id]?.allowedPlayerCounts}
                              timing={setupTimings[setup.id]}
                              isBlocked={blocked}
                              onToggleSelect={handleToggleSelect}
                              onSelectPlayerCount={handleSelectPlayerCount}
                            />
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* GUEST INFO + SELECTED SUMMARY */}
        <div className="rd-ns-details-col">

          {/* Compact Selected Setup Summary (Dark Charcoal, ZERO prices) */}
          <section
            className="rd-ns-summary-card"
            aria-label="Selected setups summary"
            data-testid="ns-selected-summary"
          >
            <div className="rd-ns-summary-head">
              <h2 className="rd-ns-summary-title">Selected Summary</h2>
              <span className="rd-ns-summary-mode">
                {mode === 'OPEN_TIMER'
                  ? 'Open Timer'
                  : `Fixed · ${durationMinutes / 60} hr`}
              </span>
            </div>

            <div className="rd-ns-summary-stats">
              <div className="rd-ns-summary-stat">
                <span>Setups</span>
                <strong className="tabular-nums">{totalSetupsSelected}</strong>
              </div>
              <div className="rd-ns-summary-stat">
                <span>Persons</span>
                <strong className="tabular-nums">{totalPlayersAllocated}</strong>
              </div>
            </div>

            {selectedEntries.length > 0 ? (
              <div className="rd-ns-summary-setups">
                {selectedEntries.map(([stId, pCount]) => {
                  const setup = SETUP_CAPACITY_REGISTRY[stId];
                  if (!setup) return null;
                  return (
                    <span key={stId} className="rd-ns-summary-tag">
                      <span>
                        {setup.name} · {pCount}P
                      </span>
                      <button
                        type="button"
                        className="rd-ns-summary-tag-remove"
                        onClick={() => handleDeselectSetup(stId)}
                        aria-label={`Remove ${setup.name}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="rd-ns-summary-empty">
                Select one or more available setups from the categories above.
              </p>
            )}
          </section>

          {/* Compact Guest Details */}
          <section className="rd-ns-surface" aria-label="Guest information">
            <div className="rd-ns-section-head">
              <h2>Guest Details</h2>
              <span className="rd-ns-section-meta">Optional phone</span>
            </div>

            {canAttachMember && (
              <SelectedMemberSummary
                selectedMember={selectedMember}
                onSelectMember={handleSelectMember}
                previewMembers={previewData?.members}
                surface="light"
              />
            )}

            <div className="rd-ns-guest-fields">
              <div className="rd-ns-field">
                <label htmlFor="customer-name-input">Customer name</label>
                <div className="rd-ns-input-wrap">
                  <User size={15} className="rd-ns-input-ico" aria-hidden="true" />
                  <input
                    id="customer-name-input"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Customer Name"
                    className="rd-ns-input"
                  />
                </div>
              </div>

              <div className="rd-ns-field">
                <label htmlFor="customer-phone-input">Phone number</label>
                <div className="rd-ns-input-wrap">
                  <Phone size={15} className="rd-ns-input-ico" aria-hidden="true" />
                  <input
                    id="customer-phone-input"
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="Phone number"
                    className="rd-ns-input tabular-nums"
                  />
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* ─── FIXED COMPACT BOTTOM ACTION AREA (HOME + START CTA) ─── */}
      <div
        className="rd-ns-bottom-dock"
        role="region"
        aria-label="Session actions"
        data-testid="ns-bottom-dock"
      >
        <div className="rd-ns-bottom-inner">
          <button
            type="button"
            className="rd-ns-home-btn"
            onClick={() => onNavigate('dashboard')}
            aria-label="Go to Dashboard"
            data-testid="ns-home-btn"
          >
            <Home size={20} strokeWidth={2.2} />
          </button>

          <button
            type="button"
            className={`rd-ns-start-btn ${totalSetupsSelected === 0 ? 'is-empty' : ''}`}
            onClick={handleStartSession}
            disabled={isSubmitting}
            data-testid="ns-start-btn"
          >
            <Play size={16} fill="currentColor" aria-hidden="true" />
            <span>{startButtonLabel}</span>
          </button>
        </div>
      </div>

      {/* ─── DURATION BOTTOM SHEET (FIXED SESSION ONLY) ─── */}
      {mode === 'REGULAR' && timeSheetOpen && (
        <div
          className="rd-ns-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rd-ns-sheet-title"
          data-testid="ns-duration-sheet"
          onClick={() => setTimeSheetOpen(false)}
        >
          <div className="rd-ns-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="rd-ns-sheet-handle" aria-hidden="true" />

            <div className="rd-ns-sheet-head">
              <div>
                <h2 id="rd-ns-sheet-title">Select Duration</h2>
                <p>Starts immediately at the current IST clock time.</p>
              </div>
              <button
                type="button"
                className="rd-ns-sheet-close"
                onClick={() => setTimeSheetOpen(false)}
                aria-label="Close duration picker"
              >
                <X size={18} />
              </button>
            </div>

            <div className="rd-ns-sheet-preview">
              <div className="rd-ns-sheet-preview-col">
                <span>Start</span>
                <strong className="tabular-nums">{formatClockTime12(now)}</strong>
              </div>
              <ArrowRight size={18} color="#FFAA65" aria-hidden="true" />
              <div className="rd-ns-sheet-preview-col" style={{ alignItems: 'flex-end' }}>
                <span>End</span>
                <strong className="tabular-nums">{formatClockTime12(draftEndMs)}</strong>
              </div>
            </div>

            <div className="rd-ns-sheet-options" role="radiogroup" aria-label="Playtime duration">
              {DURATION_PRESETS.map((preset) => {
                const isSelected = draftDurationMinutes === preset.minutes;
                const optionEnd = formatClockTime12(now + preset.minutes * 60_000);
                return (
                  <button
                    key={preset.minutes}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`rd-ns-sheet-option ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setDraftDurationMinutes(preset.minutes)}
                    data-testid={`ns-duration-option-${preset.minutes}`}
                  >
                    <div className="rd-ns-sheet-option-left">
                      <strong>{preset.label}</strong>
                      <span className="tabular-nums">{preset.minutes} minutes</span>
                    </div>
                    <div className="rd-ns-sheet-option-right tabular-nums">
                      <span>Ends {optionEnd}</span>
                      {isSelected && <Check size={16} strokeWidth={2.8} />}
                    </div>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="rd-ns-sheet-confirm"
              onClick={confirmTimeSheet}
              data-testid="ns-duration-confirm-btn"
            >
              Confirm {draftDurationMinutes / 60} {draftDurationMinutes === 60 ? 'Hour' : 'Hours'}
            </button>
          </div>
        </div>
      )}

      {/* ─── CONFIRMATION SUCCESS MODAL (PRESERVED) ─── */}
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
            background: 'rgba(28, 27, 34, 0.56)',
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
              background: '#FFFBF7',
              border: '1px solid rgba(241, 107, 54, 0.35)',
              borderRadius: '24px',
              padding: '1.65rem',
              maxWidth: '460px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 24px 54px rgba(28, 27, 34, 0.28)',
            }}
          >
            <div
              style={{
                width: '54px',
                height: '54px',
                borderRadius: '18px',
                background: '#DCFCE7',
                color: '#15803D',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 0.9rem',
              }}
            >
              <Check size={28} strokeWidth={3} />
            </div>

            <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#A93800', letterSpacing: '0.08em' }}>
              SESSION STARTED
            </span>
            <h3
              id="new-session-confirm-title"
              style={{
                fontFamily: "'Mulish', system-ui, sans-serif",
                fontSize: '1.45rem',
                fontWeight: 900,
                color: '#24232B',
                margin: '0.25rem 0 0.5rem',
              }}
            >
              {confirmedSession.tokenDisplay || 'Token Issued'}
            </h3>

            <div
              style={{
                background: '#1C1B22',
                borderRadius: '16px',
                padding: '0.95rem 1rem',
                margin: '1rem 0 1.25rem',
                textAlign: 'left',
                fontSize: '0.85rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.5rem',
                color: '#FFFBF7',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span style={{ color: '#B8B0A8' }}>Setups</span>
                <strong style={{ textAlign: 'right' }}>{confirmedSession.stationNames}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span style={{ color: '#B8B0A8' }}>Customer</span>
                <strong>{confirmedSession.customerName}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span style={{ color: '#B8B0A8' }}>Capacity</span>
                <strong style={{ color: '#FFAA65' }} className="tabular-nums">
                  {confirmedSession.totalSetups}{' '}
                  {confirmedSession.totalSetups === 1 ? 'Setup' : 'Setups'} ·{' '}
                  {confirmedSession.totalPlayers}{' '}
                  {confirmedSession.totalPlayers === 1 ? 'Player' : 'Players'}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span style={{ color: '#B8B0A8' }}>Playtime</span>
                <strong>{confirmedSession.durationLabel}</strong>
              </div>
              {confirmedSession.endTimeFormatted && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <span style={{ color: '#B8B0A8' }}>Ends At</span>
                  <strong style={{ fontFamily: "'Source Code Pro', monospace" }} className="tabular-nums">
                    {confirmedSession.endTimeFormatted}
                  </strong>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.65rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setConfirmedSession(null);
                  onNavigate('sessions');
                }}
                style={{ flex: 1, minHeight: '46px' }}
              >
                Go to Active Play
              </button>

              <button
                type="button"
                className="btn btn-action-primary"
                onClick={() => {
                  setConfirmedSession(null);
                  setSelectedSetups({});
                  setCustomerName('Customer');
                  setCustomerPhone('');
                  setSelectedMember(null);
                }}
                style={{ flex: 1, minHeight: '46px', background: '#F16B36', color: '#FFFFFF', border: 'none' }}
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
