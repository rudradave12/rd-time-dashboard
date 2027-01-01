import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  ArrowLeft,
  ArrowUpDown,
  ChevronsRight,
  Tv,
  Monitor,
  Gamepad2,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  CloudOperationError,
  fetchSetupsList,
  fetchActiveSessions,
  fetchUpcomingBookings,
  transferSessionGroupApi,
  transferBookingApi,
} from '../../services/api.ts';
import {
  evaluateTransferEligibility,
  evaluateMultiSetupTransferOptions,
  type SetupTransferOption,
  type StationSimple,
  type TransferSetupGroupKey,
} from '../../utils/transferEligibility.ts';
import {
  TRANSFER_CATEGORY_GROUPS,
  getSegmentTimingSnapshot,
  getSessionPlayerSlots,
  validateTransferSplitPlan,
  type PreviewTransferExecutionResult,
  type TransferPlanValidationResult,
} from '../../utils/transferSplitEngine.ts';
import { getSessionTiming } from '../../utils/sessionTiming.ts';
import {
  formatClockTime12,
  formatDurationHumanFriendly,
  formatHHMMSS,
  formatMMSS,
} from '../../utils/timeFormat.js';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import '../../styles/transfer-setup-stitch.css';

export interface TransferModalProps {
  session?: GameSession | null;
  booking?: BookingRecord | null;
  onClose: () => void;
  onSuccess: () => void;
  previewSessions?: readonly GameSession[];
  previewStations?: readonly StationSimple[];
  previewBookings?: readonly BookingRecord[];
  previewNow?: number;
  onPreviewTransfer?: (params: {
    plan: TransferPlanValidationResult;
    reason: string;
    markSourceOutOfService: boolean;
  }) => PreviewTransferExecutionResult | void;
}

const TRANSFER_REASONS = [
  'Customer Request',
  'Hardware Problem',
  'Console / Display',
  'Controller Issue',
  'Game Update',
] as const;

function isHardwareReason(value: string): boolean {
  return (
    value === 'Hardware Problem' ||
    value === 'Console / Display' ||
    value === 'Controller Issue'
  );
}

function getCategoryIcon(groupKey: TransferSetupGroupKey, size = 18) {
  if (groupKey === 'pro_pc' || groupKey === 'reg_pc') {
    return <Monitor size={size} />;
  }
  if (groupKey === '32_ps4' || groupKey === '50_ps4') {
    return <Tv size={size} />;
  }
  return <Gamepad2 size={size} />;
}

function formatCompactTimingNote(setup: SetupTransferOption): string {
  if (setup.timingInfo) {
    if (setup.timingInfo === 'Free rest of day') return 'Free today';
    if (setup.timingInfo.startsWith('Next booking ')) {
      return `Booked ${setup.timingInfo.replace('Next booking ', '').split(' → ')[0]}`;
    }
    return setup.timingInfo;
  }
  if (!setup.isEligible && setup.reason) {
    return setup.reason;
  }
  return '';
}

function formatCompactSlots(slots: readonly string[]): string {
  if (slots.length >= 3) {
    return `${slots[0]}–${slots[slots.length - 1]}`;
  }
  return slots.join(', ');
}

export function TransferModal({
  session,
  booking,
  onClose,
  onSuccess,
  previewSessions,
  previewStations,
  previewBookings,
  previewNow,
  onPreviewTransfer,
}: TransferModalProps) {
  const target = session || booking || null;
  const isBooking = Boolean(booking && !session);
  const isPreview = Boolean(
    previewSessions || previewStations || previewBookings || onPreviewTransfer,
  );

  useModalScrollLock(Boolean(target));

  const [stations, setStations] = useState<StationSimple[]>(() =>
    previewStations ? [...previewStations] : [],
  );
  const [allSessions, setAllSessions] = useState<GameSession[]>(() =>
    previewSessions ? [...previewSessions] : [],
  );
  const [bookings, setBookings] = useState<BookingRecord[]>(() =>
    previewBookings ? [...previewBookings] : [],
  );
  const [liveNowMs, setLiveNowMs] = useState<number>(() => previewNow ?? Date.now());

  const [activeCategory, setActiveCategory] = useState<'ALL' | TransferSetupGroupKey>('ALL');
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [explicitSlotsByStation, setExplicitSlotsByStation] = useState<Record<string, string[]>>(
    {},
  );
  const [selectedBookingTarget, setSelectedBookingTarget] = useState<SetupTransferOption | null>(
    null,
  );

  const { isAdmin } = useVerifiedAccountRole();
  const [reason, setReason] = useState<string>('Customer Request');
  const [markOutOfService, setMarkOutOfService] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    setActiveCategory('ALL');
    setAllocations({});
    setExplicitSlotsByStation({});
    setSelectedBookingTarget(null);
    setReason('Customer Request');
    setMarkOutOfService(false);
    setIsSubmitting(false);
    setError(null);
    setConflictPrompt(null);
    setSuccessMessage(null);
  }, [session?.id, booking?.id]);

  useEffect(() => {
    if (previewStations) setStations([...previewStations]);
  }, [previewStations]);

  useEffect(() => {
    if (previewSessions) setAllSessions([...previewSessions]);
  }, [previewSessions]);

  useEffect(() => {
    if (previewBookings) setBookings([...previewBookings]);
  }, [previewBookings]);

  useEffect(() => {
    if (!target || isPreview) return;
    let cancelled = false;
    Promise.all([
      fetchSetupsList().catch(() => []),
      fetchActiveSessions().catch(() => []),
      fetchUpcomingBookings().catch(() => []),
    ]).then(([stList, sesList, bkList]) => {
      if (cancelled) return;
      setStations(stList || []);
      setAllSessions(sesList || []);
      setBookings(bkList || []);
    });
    return () => {
      cancelled = true;
    };
  }, [target, isPreview]);

  useEffect(() => {
    if (!target) return;
    if (typeof previewNow === 'number') {
      setLiveNowMs(previewNow);
      return;
    }
    setLiveNowMs(Date.now());
    const id = window.setInterval(() => setLiveNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [target, previewNow]);

  useEffect(() => {
    if (!target) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [target, isSubmitting, onClose]);

  const effectiveNowMs = typeof previewNow === 'number' ? previewNow : liveNowMs;

  const setupOptions = useMemo(() => {
    if (!target) return [];
    if (session) {
      return evaluateMultiSetupTransferOptions(
        session,
        stations,
        allSessions,
        bookings,
        effectiveNowMs,
      );
    }
    return evaluateTransferEligibility(
      target,
      stations,
      allSessions,
      bookings,
      effectiveNowMs,
      { allowSplitCapacity: false },
    );
  }, [target, session, stations, allSessions, bookings, effectiveNowMs]);

  const plan = useMemo(() => {
    if (!session) return null;
    return validateTransferSplitPlan({
      session,
      options: setupOptions,
      allocations,
      explicitSlotsByStation,
      markSourceOutOfService: markOutOfService,
    });
  }, [session, setupOptions, allocations, explicitSlotsByStation, markOutOfService]);

  useEffect(() => {
    if (plan && plan.remainingPlayersOnSource > 0 && markOutOfService) {
      setMarkOutOfService(false);
    }
  }, [plan, markOutOfService]);

  const totalOpenSetups = useMemo(
    () => setupOptions.filter((opt) => opt.isEligible).length,
    [setupOptions],
  );

  const handleReasonChange = (nextReason: string) => {
    setReason(nextReason);
    if (isHardwareReason(nextReason) && (!plan || plan.remainingPlayersOnSource === 0)) {
      setMarkOutOfService(true);
    } else if (!isHardwareReason(nextReason)) {
      setMarkOutOfService(false);
    }
  };

  const handleSetStationAllocation = (stationId: string, requestedCount: number) => {
    if (!session) return;
    setError(null);
    setConflictPrompt(null);

    setAllocations((prev) => {
      const current = prev[stationId] ?? 0;
      const next = { ...prev };
      if (current === requestedCount || requestedCount <= 0) {
        delete next[stationId];
      } else {
        next[stationId] = requestedCount;
      }
      return next;
    });

    setExplicitSlotsByStation((prev) => {
      if (!prev[stationId]) return prev;
      const next = { ...prev };
      delete next[stationId];
      return next;
    });
  };

  const handleClearStation = (stationId: string) => {
    handleSetStationAllocation(stationId, 0);
  };

  const handleAssignSlotToDestination = (targetStationId: string, slot: string) => {
    if (!plan) return;
    const nextExplicit: Record<string, string[]> = {};
    for (const dest of plan.destinations) {
      nextExplicit[dest.stationId] = [...dest.playerSlots];
    }

    const targetList = nextExplicit[targetStationId];
    if (!targetList || targetList.includes(slot)) return;

    let donorStationId: string | null = null;
    for (const dest of plan.destinations) {
      if (dest.stationId !== targetStationId && nextExplicit[dest.stationId].includes(slot)) {
        donorStationId = dest.stationId;
        break;
      }
    }

    const displacedSlot = targetList[targetList.length - 1];
    targetList[targetList.length - 1] = slot;
    if (donorStationId && displacedSlot) {
      const donorList = nextExplicit[donorStationId];
      const idx = donorList.indexOf(slot);
      if (idx >= 0) {
        donorList[idx] = displacedSlot;
      }
    }

    setExplicitSlotsByStation(nextExplicit);
  };

  const handleSubmit = async (overrideConflict = false) => {
    if (!target) return;

    if (isBooking && booking) {
      if (!selectedBookingTarget) return;
      setIsSubmitting(true);
      setError(null);
      setConflictPrompt(null);
      try {
        await transferBookingApi(booking.id, {
          targetStationId: selectedBookingTarget.stationId,
        });
        setSuccessMessage(
          `Booking transferred to ${selectedBookingTarget.stationName} successfully.`,
        );
        window.setTimeout(() => {
          onSuccess();
          onClose();
        }, 450);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Failed to transfer booking.';
        setError(message);
        setIsSubmitting(false);
      }
      return;
    }

    if (!session || !plan || !plan.valid) {
      if (plan && plan.errors.length > 0) {
        setError(plan.errors[0]);
      }
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setConflictPrompt(null);

    try {
      const effectiveOutOfService =
        plan.remainingPlayersOnSource === 0 && markOutOfService;

      if (onPreviewTransfer) {
        const previewRes = onPreviewTransfer({
          plan,
          reason,
          markSourceOutOfService: effectiveOutOfService,
        });
        setSuccessMessage(
          previewRes?.summaryText ||
            `Transferred ${plan.totalMovingPlayers}P successfully.`,
        );
        window.setTimeout(() => {
          onSuccess();
          onClose();
        }, 350);
        return;
      }

      const result = await transferSessionGroupApi({
        sessionId: session.id,
        destinations: plan.destinations.map((dest) => ({
          stationId: dest.stationId,
          playerCount: dest.playerCount,
          playerSlots: [...dest.playerSlots],
        })),
        reason,
        markSourceOutOfService: effectiveOutOfService,
        overrideConflict,
        expectedVersion: session.version,
      });

      const destSummary = plan.destinations
        .map((d) => `${d.stationName} (${d.playerCount}P)`)
        .join(', ');

      setSuccessMessage(
        result.summaryText ||
          (plan.remainingPlayersOnSource > 0
            ? `Moved ${plan.totalMovingPlayers}P to ${destSummary} · ${plan.remainingPlayersOnSource}P stay on ${session.stationName}.`
            : `Transferred to ${destSummary}.`),
      );

      window.setTimeout(() => {
        onSuccess();
        onClose();
      }, 450);
    } catch (err: unknown) {
      if (err instanceof CloudOperationError && err.isConflict) {
        setConflictPrompt(
          err.message ||
            'An upcoming booking exists on a selected setup. Override and transfer anyway?',
        );
        setIsSubmitting(false);
        return;
      }
      const message = err instanceof Error ? err.message : 'Failed to transfer setup.';
      setError(message);
      setIsSubmitting(false);
    }
  };

  if (!target) return null;

  const sourceStationName = target.stationName;
  const sourcePlayerCount = Math.max(1, target.playerCount || 1);
  const sourceCustomerName = target.customerName || (isBooking ? 'Customer' : 'Walk-in Guest');
  const sourceSlots = session
    ? getSessionPlayerSlots(session)
    : Array.from({ length: sourcePlayerCount }, (_, i) => `P${i + 1}`);

  const sessionTiming = session ? getSessionTiming(session, effectiveNowMs) : null;
  const segmentTiming = session ? getSegmentTimingSnapshot(session, effectiveNowMs) : null;

  const durationMinutes = isBooking && booking
    ? booking.durationMinutes
    : sessionTiming && sessionTiming.totalProgressSeconds > 0
    ? Math.max(1, Math.round(sessionTiming.totalProgressSeconds / 60))
    : session?.durationMinutes || 60;

  // Actual RD Game Zone session mode pill (never displays unrelated modes)
  let actualModeLabel = `Fixed Time · ${formatDurationHumanFriendly(durationMinutes)}`;
  let actualModeVariant: 'is-fixed' | 'is-open' | 'is-advance' = 'is-fixed';

  if (isBooking && booking) {
    actualModeLabel = `Advance Booking · ${formatDurationHumanFriendly(booking.durationMinutes)}`;
    actualModeVariant = 'is-advance';
  } else if (session?.bookingId) {
    actualModeLabel = `Advance Booking · ${formatDurationHumanFriendly(durationMinutes)}`;
    actualModeVariant = 'is-advance';
  } else if (sessionTiming?.isOpenTimer) {
    actualModeLabel = 'Open Timer';
    actualModeVariant = 'is-open';
  }

  let badgeLabel = 'Remaining Time';
  let badgeClass = '';
  let xlTimerValue = '00:00:00';
  let barLeftLabel = '';
  let barCenterLabel = '';
  let barRightLabel = '';
  let barFillPercent = 0;

  if (isBooking && booking) {
    badgeLabel = 'Booked Duration';
    xlTimerValue = formatDurationHumanFriendly(booking.durationMinutes);
    barLeftLabel = formatClockTime12(booking.scheduledStartTime);
    barCenterLabel = `${booking.playerCount}P Reserved`;
    barRightLabel = formatClockTime12(booking.scheduledEndTime);
    barFillPercent = 100;
  } else if (session && sessionTiming) {
    const startClock = formatClockTime12(session.actualStartTime || session.startTime);
    const endClock = formatClockTime12(
      sessionTiming.endMs
        ? new Date(sessionTiming.endMs).toISOString()
        : session.currentEndTime || session.endTime || session.startTime,
    );
    const playedPct =
      sessionTiming.totalProgressSeconds > 0
        ? Math.min(
            100,
            Math.max(
              0,
              Math.round(
                (sessionTiming.progressElapsedSeconds / sessionTiming.totalProgressSeconds) * 100,
              ),
            ),
          )
        : 0;

    if (sessionTiming.isOpenTimer) {
      badgeLabel = sessionTiming.isPaused ? 'Paused' : 'Elapsed Time';
      badgeClass = sessionTiming.isPaused ? 'is-paused' : 'is-open';
      xlTimerValue = formatHHMMSS(sessionTiming.elapsedSeconds);
      barLeftLabel = `Started ${startClock}`;
      barCenterLabel = sessionTiming.isPaused ? 'Paused' : 'Running';
      barRightLabel = 'No End Cap';
      barFillPercent = Math.min(92, Math.max(12, Math.round((sessionTiming.elapsedSeconds / 7200) * 100)));
    } else if (sessionTiming.isOverdue) {
      badgeLabel = 'Overtime';
      badgeClass = 'is-overdue';
      xlTimerValue = `+${formatMMSS(sessionTiming.visibleOverdueSeconds)}`;
      barLeftLabel = `Started ${startClock}`;
      barCenterLabel = '100% Played';
      barRightLabel = `Ended ${endClock}`;
      barFillPercent = 100;
    } else {
      badgeLabel = sessionTiming.isPaused ? 'Paused' : 'Remaining Time';
      badgeClass = sessionTiming.isPaused ? 'is-paused' : '';
      xlTimerValue = formatHHMMSS(Math.max(0, sessionTiming.remainingSeconds ?? 0));
      barLeftLabel = `Started ${startClock}`;
      barCenterLabel = `${playedPct}% Played`;
      barRightLabel = `Ends ${endClock}`;
      barFillPercent = Math.min(100, Math.max(4, playedPct));
    }
  }

  const totalMovingPlayers = plan?.totalMovingPlayers ?? 0;
  const remainingPlayersOnSource = plan?.remainingPlayersOnSource ?? sourcePlayerCount;
  const unassignedCount = Math.max(0, sourcePlayerCount - totalMovingPlayers);

  const visibleGroups = TRANSFER_CATEGORY_GROUPS.filter(
    (grp) => activeCategory === 'ALL' || grp.key === activeCategory,
  );

  let primaryCtaLabel = 'Select Target Setup';
  let isPrimaryDisabled = true;

  if (isBooking) {
    if (selectedBookingTarget) {
      primaryCtaLabel = `Transfer → ${selectedBookingTarget.stationName}`;
      isPrimaryDisabled = isSubmitting;
    } else {
      primaryCtaLabel = 'Select Setup to Transfer';
      isPrimaryDisabled = true;
    }
  } else if (plan) {
    if (plan.destinations.length === 0) {
      primaryCtaLabel = 'Select Setup to Transfer';
      isPrimaryDisabled = true;
    } else if (!plan.valid) {
      primaryCtaLabel = 'Fix Selection to Continue';
      isPrimaryDisabled = true;
    } else {
      isPrimaryDisabled = isSubmitting;
      if (plan.scenario === 'SOLO_TRANSFER' || plan.scenario === 'COMPLETE_GROUP_TRANSFER') {
        primaryCtaLabel = `Move All ${plan.totalMovingPlayers}P → ${plan.destinations[0].stationName}`;
      } else if (plan.scenario === 'PARTIAL_GROUP_TRANSFER') {
        primaryCtaLabel = `Move ${plan.totalMovingPlayers}P · Keep ${plan.remainingPlayersOnSource}P Here`;
      } else {
        primaryCtaLabel = `Transfer ${plan.totalMovingPlayers}P (${plan.destinations.length} Setups)`;
      }
    }
  }

  const showSlotReassignment = Boolean(
    session &&
      plan &&
      plan.destinations.length > 0 &&
      sourcePlayerCount > 1 &&
      (plan.destinations.length > 1 || plan.remainingPlayersOnSource > 0),
  );

  const sourceGroupKey: TransferSetupGroupKey =
    setupOptions.find(
      (opt) => opt.stationId === target.stationId || opt.stationName === target.stationName,
    )?.groupKey ?? '65_ps5';

  const isMatched = isBooking
    ? Boolean(selectedBookingTarget)
    : totalMovingPlayers === sourcePlayerCount;

  return createPortal(
    <div
      className="rd-tx-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rd-tx-title"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
      <div className="rd-tx-page" onClick={(e) => e.stopPropagation()}>
        {/* Top Bar */}
        <header className="rd-tx-topbar">
          <div className="rd-tx-topbar-left">
            <button
              type="button"
              className="rd-tx-header-pill rd-tx-back-btn"
              onClick={onClose}
              disabled={isSubmitting}
              aria-label="Go back"
            >
              <ArrowLeft size={17} />
            </button>
            <div style={{ minWidth: 0 }}>
              <span className="rd-tx-eyebrow">RD GAME ZONE</span>
              <h1 id="rd-tx-title" className="rd-tx-title">
                Transfer Setup
              </h1>
            </div>
          </div>

          {target.tokenDisplay && (
            <span className="rd-tx-header-pill rd-tx-token-pill">{target.tokenDisplay}</span>
          )}
        </header>

        <div className="rd-tx-main">
          {/* 1. Actual Session Mode Pill + Glossy Light-Blue/Orange Wave Timer Card */}
          <section aria-label="Session Mode and Timer" className="rd-tx-timer-section">
            <div className={`rd-tx-actual-mode-pill ${actualModeVariant}`}>
              {actualModeLabel}
            </div>

            <div className="rd-tx-wave-card">
              <svg
                viewBox="0 0 360 96"
                className="rd-tx-wave-svg"
                aria-hidden="true"
                preserveAspectRatio="none"
              >
                <defs>
                  <linearGradient id="rdTxWaveGrad1" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.9" />
                    <stop offset="52%" stopColor="#0EA5E9" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#F16B36" stopOpacity="0.92" />
                  </linearGradient>
                  <linearGradient id="rdTxWaveFill1" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#BAE6FD" stopOpacity="0.4" />
                    <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  d="M0,52 C65,12 125,84 190,42 C255,4 308,74 360,34 L360,96 L0,96 Z"
                  fill="url(#rdTxWaveFill1)"
                />
                <path
                  d="M0,52 C65,12 125,84 190,42 C255,4 308,74 360,34"
                  fill="none"
                  stroke="url(#rdTxWaveGrad1)"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                />
                <path
                  d="M0,64 C75,28 135,72 200,50 C262,28 312,64 360,46"
                  fill="none"
                  stroke="#7DD3FC"
                  strokeWidth="1.75"
                  strokeOpacity="0.7"
                  strokeLinecap="round"
                />
                <path
                  d="M0,38 C58,66 132,16 198,34 C264,54 314,20 360,28"
                  fill="none"
                  stroke="#FFAA65"
                  strokeWidth="1.75"
                  strokeOpacity="0.7"
                  strokeLinecap="round"
                />
              </svg>

              <div className="rd-tx-timer-center">
                <div className={`rd-tx-mode-badge ${badgeClass}`}>{badgeLabel}</div>
                <span className="rd-tx-timer-xl">{xlTimerValue}</span>
                {segmentTiming?.hasPriorTransferSegment && (
                  <span className="rd-tx-segment-note">
                    This Setup {formatHHMMSS(segmentTiming.segmentElapsedSeconds)}
                  </span>
                )}
              </div>

              <div className="rd-tx-progress-wrap">
                <div className="rd-tx-progress-labels">
                  <span className="rd-tx-progress-meta">{barLeftLabel}</span>
                  <span className="rd-tx-progress-pct">{barCenterLabel}</span>
                  <span className="rd-tx-progress-meta">{barRightLabel}</span>
                </div>
                <div className="rd-tx-progress-track">
                  <div
                    className="rd-tx-progress-fill"
                    style={{ width: `${Math.max(4, Math.min(100, barFillPercent))}%` }}
                  >
                    <span className="rd-tx-progress-thumb" />
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 2. Glossy Stacked Light-Blue Source -> Swap Circle -> Black Target */}
          <section aria-label="Source to Target Station Bridge" className="rd-tx-bridge-stack">
            <div className="rd-tx-mint-card">
              <div className="rd-tx-mint-left">
                <div className="rd-tx-mint-icon">{getCategoryIcon(sourceGroupKey, 20)}</div>
                <div style={{ minWidth: 0 }}>
                  <span className="rd-tx-card-eyebrow">From Source</span>
                  <span className="rd-tx-mint-title">
                    {sourceStationName} · {sourceCustomerName}
                  </span>
                  <span className="rd-tx-mint-sub">
                    {sessionTiming
                      ? `Elapsed ${formatHHMMSS(sessionTiming.elapsedSeconds)}`
                      : barLeftLabel}
                    {' · '}
                    {formatCompactSlots(sourceSlots)}
                  </span>
                </div>
              </div>
              <div className="rd-tx-bridge-metric">
                <span className="rd-tx-bridge-count">{sourcePlayerCount}P</span>
                <span className="rd-tx-bridge-sub">
                  {!isBooking && totalMovingPlayers > 0 && remainingPlayersOnSource > 0
                    ? `${remainingPlayersOnSource}P Stay`
                    : 'Players'}
                </span>
              </div>
            </div>

            <div className="rd-tx-swap-bridge-row" aria-hidden="true">
              <div className="rd-tx-swap-circle">
                <ArrowUpDown size={18} />
              </div>
            </div>

            <div className="rd-tx-obsidian-card">
              <div className="rd-tx-obsidian-left">
                <div className="rd-tx-obsidian-head">
                  <span className="rd-tx-obsidian-label">To Target</span>
                  <span className="rd-tx-obsidian-summary">
                    {isBooking
                      ? selectedBookingTarget
                        ? '· 1 Selected'
                        : '· None Selected'
                      : plan && plan.destinations.length > 0
                      ? `· ${plan.destinations.length} Selected`
                      : '· Select below'}
                  </span>
                </div>

                {isBooking ? (
                  <div className="rd-tx-target-chips">
                    {selectedBookingTarget ? (
                      <span className="rd-tx-target-chip">
                        <span>
                          {selectedBookingTarget.stationName} · {sourcePlayerCount}P
                        </span>
                        <button
                          type="button"
                          className="rd-tx-target-chip-remove"
                          onClick={() => setSelectedBookingTarget(null)}
                          aria-label={`Remove ${selectedBookingTarget.stationName}`}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ) : (
                      <span className="rd-tx-target-chip">Tap an OPEN setup below</span>
                    )}
                  </div>
                ) : plan && plan.destinations.length > 0 ? (
                  <div className="rd-tx-target-chips">
                    {plan.destinations.map((dest) => (
                      <span key={dest.stationId} className="rd-tx-target-chip">
                        <span>
                          {dest.stationName} · {dest.playerCount}P
                        </span>
                        {showSlotReassignment && (
                          <span className="rd-tx-target-chip-slots">
                            [{dest.playerSlots.join(',')}]
                          </span>
                        )}
                        <button
                          type="button"
                          className="rd-tx-target-chip-remove"
                          onClick={() => handleClearStation(dest.stationId)}
                          aria-label={`Remove ${dest.stationName}`}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="rd-tx-target-chips">
                    <span className="rd-tx-target-chip">
                      {sourcePlayerCount > 1
                        ? `Tap 1P–${sourcePlayerCount}P on open setups`
                        : 'Tap 1P on an open setup'}
                    </span>
                  </div>
                )}
              </div>

              <div className="rd-tx-bridge-metric">
                <span className="rd-tx-obsidian-count">
                  {isBooking
                    ? selectedBookingTarget
                      ? '1/1'
                      : '0/1'
                    : `${totalMovingPlayers}/${sourcePlayerCount}`}
                </span>
                <span className={`rd-tx-obsidian-sub ${isMatched ? 'is-matched' : ''}`}>
                  {isMatched ? 'Matched' : 'Assigned'}
                </span>
              </div>
            </div>
          </section>

          {/* Inline Alerts */}
          {error && (
            <div className="rd-tx-alert is-error" role="alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          )}

          {conflictPrompt && (
            <div className="rd-tx-alert is-warning" role="alert">
              <AlertTriangle size={16} />
              <div>
                <div>{conflictPrompt}</div>
                {isAdmin ? (
                  <button
                    type="button"
                    className="rd-tx-override-btn"
                    onClick={() => handleSubmit(true)}
                    disabled={isSubmitting}
                  >
                    Override Conflict &amp; Transfer Anyway
                  </button>
                ) : (
                  <div style={{ marginTop: '0.35rem', fontSize: '0.78rem', opacity: 0.9 }}>
                    Only Owners or Admins can override a reservation conflict. Pick a non-conflicting setup instead.
                  </div>
                )}
              </div>
            </div>
          )}

          {plan && plan.warnings.length > 0 && !error && !conflictPrompt && (
            <div className="rd-tx-alert is-warning" role="status">
              <ShieldCheck size={16} />
              <span>{plan.warnings[0]}</span>
            </div>
          )}

          {successMessage && (
            <div className="rd-tx-alert is-success" role="status">
              <CheckCircle2 size={16} />
              <span>{successMessage}</span>
            </div>
          )}

          {/* 3. Category-Wise Setup Selections */}
          <section aria-label="Select Target Setup" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div className="rd-tx-section-head">
              <h2 className="rd-tx-section-title">Select Target Setup</h2>
              <span className="rd-tx-badge-open-count">{totalOpenSetups} Open</span>
            </div>

            <div className="rd-tx-cat-bar" role="tablist" aria-label="Filter setups by category">
              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === 'ALL'}
                className={`rd-tx-cat-pill ${activeCategory === 'ALL' ? 'is-active' : 'is-idle'}`}
                onClick={() => setActiveCategory('ALL')}
              >
                All ({setupOptions.length || 16})
              </button>

              {TRANSFER_CATEGORY_GROUPS.map((grp) => (
                <button
                  key={grp.key}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === grp.key}
                  className={`rd-tx-cat-pill ${activeCategory === grp.key ? 'is-active' : 'is-idle'}`}
                  onClick={() => setActiveCategory(grp.key)}
                >
                  {grp.filterLabel}
                </button>
              ))}
            </div>

            <div className="rd-tx-groups">
              {visibleGroups.map((grp) => {
                const items = setupOptions.filter((opt) => opt.groupKey === grp.key);
                if (items.length === 0) return null;
                const openInGroup = items.filter((opt) => opt.isEligible).length;

                return (
                  <section key={grp.key} aria-label={grp.title} className="rd-tx-group">
                    <div className="rd-tx-group-divider">
                      <div>
                        <h3 className="rd-tx-group-title">{grp.title}</h3>
                        <span className="rd-tx-group-sub">Max {items[0].maxPlayers}P</span>
                      </div>
                      <span className="rd-tx-badge-open">{openInGroup} Open</span>
                    </div>

                    <div className="rd-tx-grid">
                      {items.map((setup) => {
                        const allocatedHere = allocations[setup.stationId] ?? 0;
                        const isBookingSelected =
                          isBooking && selectedBookingTarget?.stationId === setup.stationId;
                        const isSelected = allocatedHere > 0 || isBookingSelected;
                        const maxSelectable = Math.min(setup.maxPlayers, sourcePlayerCount);
                        const seatOptions = Array.from(
                          { length: maxSelectable },
                          (_, idx) => idx + 1,
                        );

                        const cardStateClass = isSelected
                          ? 'is-selected'
                          : setup.isEligible
                          ? 'is-open'
                          : 'is-locked';

                        const iconStateClass = isSelected
                          ? 'is-selected'
                          : setup.isEligible
                          ? 'is-open'
                          : 'is-locked';

                        const isSourceCard =
                          setup.status === 'CURRENT' || setup.status === 'CURRENT_SETUP';
                        const badgeClassName = isSelected
                          ? 'is-selected'
                          : setup.isEligible
                          ? 'is-open'
                          : isSourceCard
                          ? 'is-source'
                          : 'is-busy';

                        const badgeText = isSelected
                          ? isBooking
                            ? 'SELECTED'
                            : `${allocatedHere}P SET`
                          : setup.statusLabel;

                        const compactNote = formatCompactTimingNote(setup);

                        return (
                          <div
                            key={setup.stationId}
                            data-testid={`transfer-setup-card-${setup.stationId}`}
                            className={`rd-tx-card ${cardStateClass}`}
                            onClick={() => {
                              if (!setup.isEligible) return;
                              if (isBooking) {
                                setSelectedBookingTarget((prev) =>
                                  prev?.stationId === setup.stationId ? null : setup,
                                );
                                setError(null);
                                return;
                              }
                              if (
                                seatOptions.length === 1 &&
                                (allocatedHere > 0 || unassignedCount >= 1)
                              ) {
                                handleSetStationAllocation(setup.stationId, 1);
                              }
                            }}
                            style={
                              setup.isEligible && (isBooking || seatOptions.length === 1)
                                ? { cursor: 'pointer' }
                                : undefined
                            }
                          >
                            <div>
                              <div className="rd-tx-card-top">
                                <div className={`rd-tx-icon-box ${iconStateClass}`}>
                                  {getCategoryIcon(setup.groupKey, 17)}
                                </div>
                                <span className={`rd-tx-status-pill ${badgeClassName}`}>
                                  {badgeText}
                                </span>
                              </div>

                              <div style={{ marginTop: '8px' }}>
                                <span className="rd-tx-station-name">{setup.stationName}</span>
                                {compactNote && (
                                  <span className="rd-tx-station-note">{compactNote}</span>
                                )}
                              </div>
                            </div>

                            {!isBooking && setup.isEligible && (
                              <div
                                className="rd-tx-count-tray"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {seatOptions.map((count) => {
                                  const maxBudgetForCard = unassignedCount + allocatedHere;
                                  const isActiveCount = allocatedHere === count;
                                  const disabledCount =
                                    !isActiveCount && count > maxBudgetForCard;

                                  return (
                                    <button
                                      key={count}
                                      type="button"
                                      data-testid={`alloc-${setup.stationId}-${count}p`}
                                      className={`rd-tx-alloc-btn ${
                                        isActiveCount ? 'is-active' : 'is-idle'
                                      }`}
                                      disabled={disabledCount || isSubmitting}
                                      title={
                                        disabledCount
                                          ? `Only ${maxBudgetForCard} player slot(s) remaining`
                                          : isActiveCount
                                          ? `Clear ${setup.stationName}`
                                          : `Assign ${count}P to ${setup.stationName}`
                                      }
                                      onClick={() =>
                                        handleSetStationAllocation(setup.stationId, count)
                                      }
                                    >
                                      {count}P
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </section>

          {/* Expandable Player Slot Assignment Strip (Splits / Partial Transfers only) */}
          {showSlotReassignment && plan && (
            <section className="rd-tx-panel-card" aria-label="Player slot assignment">
              <div className="rd-tx-panel-head">
                <span className="rd-tx-panel-label">Player Slots</span>
                <span className="rd-tx-panel-hint">Tap slot to swap</span>
              </div>

              <div className="rd-tx-slot-rows">
                {plan.destinations.map((dest) => (
                  <div key={dest.stationId} className="rd-tx-slot-row">
                    <span className="rd-tx-slot-station">
                      {dest.stationName} ({dest.playerCount}P)
                    </span>
                    <div className="rd-tx-slot-pills">
                      {sourceSlots.map((slot) => {
                        const assignedHere = dest.playerSlots.includes(slot);
                        return (
                          <button
                            key={slot}
                            type="button"
                            className={`rd-tx-slot-pill ${assignedHere ? 'is-assigned' : ''}`}
                            onClick={() => handleAssignSlotToDestination(dest.stationId, slot)}
                            disabled={assignedHere || isSubmitting}
                            title={
                              assignedHere
                                ? `${slot} on ${dest.stationName}`
                                : `Swap ${slot} to ${dest.stationName}`
                            }
                          >
                            {slot}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {plan.remainingPlayersOnSource > 0 && (
                  <div className="rd-tx-slot-row">
                    <span className="rd-tx-slot-station">
                      Staying · {sourceStationName} ({plan.remainingPlayersOnSource}P)
                    </span>
                    <div className="rd-tx-slot-pills">
                      {plan.remainingSourceSlots.map((slot) => (
                        <span key={slot} className="rd-tx-slot-pill is-staying">
                          {slot}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 4. Concise Reason & Maintenance Switch */}
          {!isBooking && (
            <section className="rd-tx-panel-card" aria-label="Transfer Reason">
              <div className="rd-tx-panel-head">
                <span className="rd-tx-panel-label">Transfer Reason</span>
              </div>

              <div className="rd-tx-reason-pills">
                {TRANSFER_REASONS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={`rd-tx-reason-chip ${reason === item ? 'is-active' : 'is-idle'}`}
                    onClick={() => handleReasonChange(item)}
                    disabled={isSubmitting}
                  >
                    {item}
                  </button>
                ))}
              </div>

              <div
                className={`rd-tx-oos-row ${
                  plan && plan.remainingPlayersOnSource > 0 ? 'is-disabled' : ''
                }`}
              >
                <div>
                  <span className="rd-tx-oos-label">Mark {sourceStationName} Out of Service</span>
                  {plan && plan.remainingPlayersOnSource > 0 && (
                    <span className="rd-tx-oos-hint">
                      Disabled while {plan.remainingPlayersOnSource}P remain on setup.
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={markOutOfService}
                  aria-label={`Mark ${sourceStationName} out of service`}
                  className={`rd-tx-switch ${markOutOfService ? 'is-on' : ''}`}
                  disabled={Boolean(plan && plan.remainingPlayersOnSource > 0) || isSubmitting}
                  onClick={() => setMarkOutOfService((prev) => !prev)}
                >
                  <span className="rd-tx-switch-thumb" />
                </button>
              </div>
            </section>
          )}
        </div>

        {/* Floating Glossy Black Bottom Dock */}
        <footer className="rd-tx-dock-wrap">
          <div className="rd-tx-dock-bar">
            <button
              type="button"
              className="rd-tx-dock-cancel"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>

            <button
              type="button"
              data-testid="confirm-transfer-submit-btn"
              className="rd-tx-dock-primary"
              disabled={isPrimaryDisabled}
              onClick={() => handleSubmit(false)}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={16} className="spin" />
                  <span>Transferring...</span>
                </>
              ) : (
                <>
                  <span>{primaryCtaLabel}</span>
                  <ChevronsRight size={17} />
                </>
              )}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
