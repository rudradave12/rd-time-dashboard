import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  BookingConflictRecord,
  BookingRecord,
  ConflictEntity,
  PhysicalStationInfo,
  SOCKET_EVENTS,
  getPublicSetupName,
} from '@rd-dashboard/shared';
import {
  cancelBookingApi,
  fetchConflictsApi,
  fetchSetupsList,
  fetchSyncConflictLogsApi,
  resolveSyncConflictApi,
  type SyncConflictLogRecord,
} from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { canRoleAccessRoute } from '../../utils/navigationModel.ts';
import { RescheduleModal } from '../booking/RescheduleModal.tsx';
import { NoPermissionView } from './NoPermissionView.tsx';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import '../../styles/conflicts-view.css';

interface ConflictsViewProps {
  onNavigate?: (view: string, focusedId?: string) => void;
  onOpenBookingModal?: () => void;
}

type ConflictFilterTab = 'ALL' | 'DETECTED' | 'AWAITING' | 'RESOLVED' | 'DISMISSED';

type PendingConfirmation =
  | {
      readonly kind: 'CANCEL_BOOKING';
      readonly bookingId: string;
      readonly customerName: string;
    }
  | {
      readonly kind: 'RESOLVE_SYNC_CONFLICT';
      readonly conflictId: string;
      readonly targetStatus: 'RESOLVED' | 'DISMISSED';
      readonly summaryText: string;
    };

function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Unknown time';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Unknown time';
  try {
    return dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return dt.toLocaleString();
  }
}

function formatConflictTypeLabel(type: string): string {
  switch (type) {
    case 'BOOKING_VS_BOOKING':
      return 'Booking Overlap';
    case 'SESSION_VS_BOOKING':
      return 'Active Session vs Booking';
    case 'EXTENSION_VS_BOOKING':
      return 'Extension Conflict';
    case 'LATE_START_VS_BOOKING':
      return 'Late Arrival';
    case 'TRANSFER_VS_BOOKING':
      return 'Transfer Collision';
    default:
      return type.replace(/_/g, ' ');
  }
}

function extractSyncSummary(item: SyncConflictLogRecord): {
  readonly stationLabel: string;
  readonly customerLabel: string;
  readonly opposingLabel: string;
  readonly timeLabel: string;
  readonly reason: string;
} {
  const local = item.localPayload;
  const auth = item.authoritativePayload;
  const stationId =
    (typeof local.stationId === 'string' && local.stationId) ||
    (typeof local.targetStationId === 'string' && local.targetStationId) ||
    (typeof auth.stationId === 'string' && auth.stationId) ||
    '';
  const stationName =
    (typeof auth.stationName === 'string' && auth.stationName) ||
    (stationId ? getPublicSetupName(stationId, stationId) : 'Assigned Setup');

  const localCustomer =
    typeof local.customerName === 'string' && local.customerName.trim()
      ? local.customerName.trim()
      : item.entityType === 'SESSION'
        ? 'Session Request'
        : 'Booking Request';
  const authCustomer =
    typeof auth.customerName === 'string' && auth.customerName.trim()
      ? auth.customerName.trim()
      : 'Existing Reservation';

  const authWindow =
    typeof auth.scheduledStartTime === 'string'
      ? `${formatIstDateTime(auth.scheduledStartTime)}${
          typeof auth.scheduledEndTime === 'string' ? ` → ${formatIstDateTime(auth.scheduledEndTime)}` : ''
        }`
      : formatIstDateTime(item.createdAt);

  return {
    stationLabel: stationName,
    customerLabel: localCustomer,
    opposingLabel: authCustomer,
    timeLabel: authWindow,
    reason:
      item.resolution ||
      `${formatConflictTypeLabel(item.conflictType)} recorded between ${localCustomer} and ${authCustomer}.`,
  };
}

export const ConflictsView: React.FC<ConflictsViewProps> = ({
  onNavigate,
  onOpenBookingModal,
}) => {
  const { role, isAdmin, permissions } = useVerifiedAccountRole();
  const canManageBookings = isAdmin || canRoleAccessRoute(role, 'bookings', permissions);

  const [conflicts, setConflicts] = useState<BookingConflictRecord[]>([]);
  const [syncLogs, setSyncLogs] = useState<SyncConflictLogRecord[]>([]);
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    readonly type: 'success' | 'error';
    readonly message: string;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<ConflictFilterTab>('ALL');
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingRecord | null>(null);
  const [isRescheduleOpen, setIsRescheduleOpen] = useState<boolean>(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [resolutionNoteInput, setResolutionNoteInput] = useState<string>('');
  const [confirmBusy, setConfirmBusy] = useState<boolean>(false);

  useModalScrollLock(Boolean(pendingConfirm));

  const loadData = useCallback(async (silent = false) => {
    if (!isAdmin) {
      setConflicts([]);
      setSyncLogs([]);
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const [conflictList, stationList, historyLogs] = await Promise.all([
        fetchConflictsApi(),
        fetchSetupsList(),
        fetchSyncConflictLogsApi().catch(() => [] as SyncConflictLogRecord[]),
      ]);
      setConflicts(conflictList || []);
      setStations(stationList || []);
      setSyncLogs(historyLogs || []);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'Failed to load conflicts from schedule state.',
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadData(false);
    const socket = getSocket();
    const handleSync = () => void loadData(true);
    const handleConflictsSync = (data: BookingConflictRecord[] | null) => {
      if (Array.isArray(data)) {
        setConflicts(data);
        void fetchSyncConflictLogsApi()
          .then((logs) => setSyncLogs(logs))
          .catch(() => undefined);
      } else {
        void loadData(true);
      }
    };

    socket.on(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
    socket.on(SOCKET_EVENTS.BOOKING_RESCHEDULED, handleSync);
    socket.on(SOCKET_EVENTS.CONNECT, handleSync);

    return () => {
      socket.off(SOCKET_EVENTS.CONFLICTS_SYNC, handleConflictsSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleSync);
      socket.off(SOCKET_EVENTS.BOOKING_RESCHEDULED, handleSync);
      socket.off(SOCKET_EVENTS.CONNECT, handleSync);
    };
  }, [loadData]);

  const awaitingLogs = useMemo(
    () => syncLogs.filter((item) => item.status === 'OPEN'),
    [syncLogs],
  );
  const resolvedLogs = useMemo(
    () => syncLogs.filter((item) => item.status === 'RESOLVED'),
    [syncLogs],
  );
  const dismissedLogs = useMemo(
    () => syncLogs.filter((item) => item.status === 'DISMISSED'),
    [syncLogs],
  );

  const visibleLiveConflicts = useMemo(() => {
    if (activeTab === 'ALL' || activeTab === 'DETECTED') return conflicts;
    return [];
  }, [activeTab, conflicts]);

  const visibleSyncLogs = useMemo(() => {
    switch (activeTab) {
      case 'DETECTED':
        return [];
      case 'AWAITING':
        return awaitingLogs;
      case 'RESOLVED':
        return resolvedLogs;
      case 'DISMISSED':
        return dismissedLogs;
      case 'ALL':
      default:
        return syncLogs;
    }
  }, [activeTab, syncLogs, awaitingLogs, resolvedLogs, dismissedLogs]);

  const buildRescheduleRecord = (entity: ConflictEntity): BookingRecord => ({
    id: entity.id,
    stationId: entity.stationId,
    stationName: entity.stationName,
    stationLabel: entity.stationName,
    setupTypeId: '',
    setupTitle: '',
    platform: '',
    playerCount: entity.playerCount,
    customerName: entity.name,
    customerPhone: entity.phone,
    scheduledDate: entity.startTime.split('T')[0],
    scheduledStartTime: entity.startTime,
    scheduledEndTime: entity.endTime,
    durationMinutes: Math.max(
      30,
      Math.round((new Date(entity.endTime).getTime() - new Date(entity.startTime).getTime()) / 60000),
    ),
    status: entity.status as BookingRecord['status'],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const handleConfirmAction = async () => {
    if (!pendingConfirm || confirmBusy) return;
    setConfirmBusy(true);
    setActionBanner(null);
    try {
      if (pendingConfirm.kind === 'CANCEL_BOOKING') {
        await cancelBookingApi(pendingConfirm.bookingId);
        setActionBanner({
          type: 'success',
          message: `Cancelled booking for ${pendingConfirm.customerName}. Schedule updated cleanly.`,
        });
      } else {
        if (!isAdmin) {
          throw new Error('Only Administrators can resolve or dismiss conflict history records.');
        }
        await resolveSyncConflictApi({
          conflictId: pendingConfirm.conflictId,
          status: pendingConfirm.targetStatus,
          resolution: resolutionNoteInput.trim() || undefined,
        });
        setActionBanner({
          type: 'success',
          message:
            pendingConfirm.targetStatus === 'DISMISSED'
              ? 'Conflict log marked Dismissed.'
              : 'Conflict log marked Resolved.',
        });
      }
      setPendingConfirm(null);
      setResolutionNoteInput('');
      await loadData(true);
    } catch (error) {
      setActionBanner({
        type: 'error',
        message: error instanceof Error ? error.message : 'Unable to apply conflict action.',
      });
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const renderPartyBox = (entity: ConflictEntity, partyLabel: string) => {
    const canModifyBooking =
      canManageBookings &&
      entity.type === 'BOOKING' &&
      entity.status !== 'ACTIVE' &&
      entity.status !== 'COMPLETED' &&
      entity.status !== 'CANCELLED';

    return (
      <div className="rd-cf-party-box">
        <div className="rd-cf-party-head">
          <span className="rd-cf-party-tag">
            {entity.type === 'SESSION' ? 'Active Session' : 'Booking'} · {partyLabel}
          </span>
          <span className="rd-cf-party-status">{entity.status}</span>
        </div>
        <h3 className="rd-cf-party-name">{entity.name}</h3>
        <div className="rd-cf-party-meta tabular-nums">
          <span>
            <CalendarClock size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
            {entity.timeRange}
          </span>
          <span>
            <Users size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
            {entity.playerCount}P
          </span>
        </div>
        {canModifyBooking && (
          <div className="rd-cf-party-actions">
            <button
              type="button"
              className="rd-cf-btn is-primary"
              onClick={() => {
                setRescheduleTarget(buildRescheduleRecord(entity));
                setIsRescheduleOpen(true);
              }}
              data-testid={`conflict-reschedule-${entity.id}`}
            >
              Reschedule Booking
            </button>
            <button
              type="button"
              className="rd-cf-btn is-danger"
              onClick={() =>
                setPendingConfirm({
                  kind: 'CANCEL_BOOKING',
                  bookingId: entity.id,
                  customerName: entity.name,
                })
              }
              data-testid={`conflict-cancel-${entity.id}`}
            >
              Cancel Booking
            </button>
          </div>
        )}
      </div>
    );
  };

  if (!isAdmin) {
    return (
      <NoPermissionView
        areaTitle="Conflict Management"
        reason="Only verified Administrators can view or resolve scheduling conflicts."
        onNavigate={(view) => onNavigate?.(view)}
      />
    );
  }

  const impactedStations = new Set(conflicts.map((c) => c.stationId)).size;

  return (
    <div className="rd-cf-page view-container" data-testid="conflicts-management-view">
      <header className="rd-cf-hero">
        <div>
          <span className="rd-cf-eyebrow">Schedule Protection &amp; Audit Queue</span>
          <div className="rd-cf-title-row">
            <h1 className="rd-cf-title">Conflict Management</h1>
            {conflicts.length > 0 && (
              <span className="rd-cf-hero-pill" data-testid="conflicts-active-badge">
                <AlertTriangle size={14} />
                <span>{conflicts.length} Live Overlap</span>
              </span>
            )}
          </div>
          <p className="rd-cf-subtitle">
            Inspect active setup overlaps, review flagged booking/session collisions, and resolve
            scheduling issues without overriding protected Admin rules.
          </p>
        </div>

        <button
          id="btn-refresh-conflicts"
          type="button"
          className="rd-cf-refresh-btn"
          onClick={() => void loadData(false)}
          disabled={loading}
        >
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          <span>{loading ? 'Checking…' : 'Refresh'}</span>
        </button>
      </header>

      <section className="rd-cf-kpi-grid" aria-label="Conflict Status Summary">
        <div className={`rd-cf-kpi-card ${conflicts.length > 0 ? 'is-danger' : 'is-ok'}`}>
          <span className="rd-cf-kpi-label">Detected Live</span>
          <strong className="rd-cf-kpi-val tabular-nums">{conflicts.length}</strong>
          <span className="rd-cf-kpi-sub">
            {impactedStations} {impactedStations === 1 ? 'station' : 'stations'} impacted now
          </span>
        </div>
        <div className={`rd-cf-kpi-card ${awaitingLogs.length > 0 ? 'is-warning' : ''}`}>
          <span className="rd-cf-kpi-label">Awaiting Resolution</span>
          <strong className="rd-cf-kpi-val tabular-nums">{awaitingLogs.length}</strong>
          <span className="rd-cf-kpi-sub">Open conflict log entries</span>
        </div>
        <div className="rd-cf-kpi-card is-ok">
          <span className="rd-cf-kpi-label">Resolved</span>
          <strong className="rd-cf-kpi-val tabular-nums">{resolvedLogs.length}</strong>
          <span className="rd-cf-kpi-sub">Cleared by schedule action</span>
        </div>
        <div className="rd-cf-kpi-card">
          <span className="rd-cf-kpi-label">Rejected / Dismissed</span>
          <strong className="rd-cf-kpi-val tabular-nums">{dismissedLogs.length}</strong>
          <span className="rd-cf-kpi-sub">Reviewed &amp; dismissed records</span>
        </div>
      </section>

      {loadError && (
        <div className="rd-cf-banner is-error" role="alert" data-testid="conflicts-load-error">
          <span>{loadError}</span>
          <button
            type="button"
            className="rd-cf-btn"
            onClick={() => void loadData(false)}
          >
            Retry
          </button>
        </div>
      )}

      {actionBanner && (
        <div
          className={`rd-cf-banner ${actionBanner.type === 'error' ? 'is-error' : 'is-success'}`}
          role={actionBanner.type === 'error' ? 'alert' : 'status'}
          data-testid="conflicts-action-banner"
        >
          <span>{actionBanner.message}</span>
          <button
            type="button"
            className="rd-cf-btn"
            onClick={() => setActionBanner(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="rd-cf-tabs" role="tablist" aria-label="Conflict status filter">
        {(
          [
            { id: 'ALL', label: 'All Activity', count: conflicts.length + syncLogs.length },
            { id: 'DETECTED', label: 'Detected Now', count: conflicts.length },
            { id: 'AWAITING', label: 'Awaiting Resolution', count: awaitingLogs.length },
            { id: 'RESOLVED', label: 'Resolved', count: resolvedLogs.length },
            { id: 'DISMISSED', label: 'Dismissed', count: dismissedLogs.length },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`rd-cf-tab ${activeTab === tab.id ? 'is-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
            data-testid={`conflict-tab-${tab.id}`}
          >
            <span>{tab.label}</span>
            <span className="rd-cf-tab-count tabular-nums">{tab.count}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rd-cf-skeleton-stack" aria-label="Loading conflicts">
          <div className="rd-cf-skeleton-card" />
          <div className="rd-cf-skeleton-card" />
        </div>
      ) : visibleLiveConflicts.length === 0 && visibleSyncLogs.length === 0 ? (
        <section className="rd-cf-empty" data-testid="conflicts-empty-state">
          <div className="rd-cf-empty-icon" aria-hidden="true">
            <ShieldCheck size={28} />
          </div>
          <h2>
            {activeTab === 'ALL'
              ? 'No active conflicts or flagged logs'
              : `No ${activeTab.toLowerCase()} conflict records`}
          </h2>
          <p>
            Active running sessions and upcoming reservations are cleanly aligned across all stations.
          </p>
          {canManageBookings && onOpenBookingModal && (
            <button
              type="button"
              className="rd-cf-btn is-primary"
              onClick={onOpenBookingModal}
            >
              Create New Session / Booking
            </button>
          )}
        </section>
      ) : (
        <>
          {visibleLiveConflicts.length > 0 && (
            <section aria-label="Active Overlapping Schedules">
              <div className="rd-cf-section-head">
                <h2 className="rd-cf-section-title">Detected Live Overlaps</h2>
              </div>
              <div className="rd-cf-card-list" style={{ marginTop: '0.6rem' }}>
                {visibleLiveConflicts.map((conflict) => (
                  <article
                    key={conflict.id}
                    className="rd-cf-card state-detected"
                    data-testid={`live-conflict-card-${conflict.id}`}
                  >
                    <div className="rd-cf-card-head">
                      <div className="rd-cf-card-title-group">
                        <div className="rd-cf-badges">
                          <span className="rd-cf-state-pill is-detected">
                            <AlertTriangle size={12} />
                            <span>Conflict Detected</span>
                          </span>
                          <span className="rd-cf-kind-pill">
                            {formatConflictTypeLabel(conflict.conflictType)}
                          </span>
                          {conflict.conflictType === 'SESSION_VS_BOOKING' && (
                            <span className="rd-cf-admin-badge">
                              <ShieldAlert size={11} />
                              <span>Priority Review</span>
                            </span>
                          )}
                        </div>
                        <h3 className="rd-cf-station-title">
                          {getPublicSetupName(conflict.stationId, conflict.stationName)}
                        </h3>
                        <p className="rd-cf-reason">
                          {conflict.warning || 'Two schedule entries overlap on the same setup window.'}
                        </p>
                      </div>

                      <div className="rd-cf-meta-strip">
                        <span className="rd-cf-overlap-badge tabular-nums">
                          <Clock size={13} />
                          <span>{conflict.overlapMinutes} min overlap</span>
                        </span>
                      </div>
                    </div>

                    <div className="rd-cf-parties-grid">
                      {renderPartyBox(conflict.entityA, 'Party A')}
                      {renderPartyBox(conflict.entityB, 'Party B')}
                    </div>

                    <div className="rd-cf-card-footer">
                      <span className="rd-cf-party-status">
                        {canManageBookings
                          ? 'Use Reschedule or Cancel above to clear the overlap cleanly.'
                          : 'Booking modifications require Advanced Booking or Admin access.'}
                      </span>
                      <div className="rd-cf-party-actions">
                        {canManageBookings && onNavigate && (
                          <button
                            type="button"
                            className="rd-cf-btn"
                            onClick={() => onNavigate('bookings')}
                          >
                            <ExternalLink size={13} />
                            <span>Open Bookings</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {visibleSyncLogs.length > 0 && (
            <section aria-label="Conflict Event History">
              <div className="rd-cf-section-head">
                <h2 className="rd-cf-section-title">
                  <History size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                  Flagged Conflict Queue &amp; Resolution History
                </h2>
              </div>
              <div className="rd-cf-card-list" style={{ marginTop: '0.6rem' }}>
                {visibleSyncLogs.map((item) => {
                  const summary = extractSyncSummary(item);
                  const stateClass =
                    item.status === 'RESOLVED'
                      ? 'state-resolved'
                      : item.status === 'DISMISSED'
                        ? 'state-dismissed'
                        : 'state-awaiting';
                  const pillClass =
                    item.status === 'RESOLVED'
                      ? 'is-resolved'
                      : item.status === 'DISMISSED'
                        ? 'is-dismissed'
                        : 'is-awaiting';
                  const stateLabel =
                    item.status === 'RESOLVED'
                      ? 'Resolved'
                      : item.status === 'DISMISSED'
                        ? 'Rejected / Dismissed'
                        : 'Awaiting Resolution';

                  return (
                    <article
                      key={item.id}
                      className={`rd-cf-card ${stateClass}`}
                      data-testid={`sync-conflict-card-${item.id}`}
                    >
                      <div className="rd-cf-card-head">
                        <div className="rd-cf-card-title-group">
                          <div className="rd-cf-badges">
                            <span className={`rd-cf-state-pill ${pillClass}`}>
                              {item.status === 'RESOLVED' ? (
                                <CheckCircle2 size={12} />
                              ) : item.status === 'DISMISSED' ? (
                                <XCircle size={12} />
                              ) : (
                                <AlertTriangle size={12} />
                              )}
                              <span>{stateLabel}</span>
                            </span>
                            <span className="rd-cf-kind-pill">
                              {formatConflictTypeLabel(item.conflictType)}
                            </span>
                            {!isAdmin && item.status === 'OPEN' && (
                              <span className="rd-cf-admin-badge">Admin Override / Attention</span>
                            )}
                          </div>
                          <h3 className="rd-cf-station-title">
                            {summary.stationLabel} — {summary.customerLabel} vs {summary.opposingLabel}
                          </h3>
                          <p className="rd-cf-reason">{summary.reason}</p>
                        </div>

                        <div className="rd-cf-party-status tabular-nums">
                          Recorded {formatIstDateTime(item.createdAt)}
                        </div>
                      </div>

                      <div className="rd-cf-card-footer">
                        <span className="rd-cf-party-status tabular-nums">
                          Slot: {summary.timeLabel}
                          {item.resolvedAt ? ` · Closed ${formatIstDateTime(item.resolvedAt)}` : ''}
                        </span>

                        {item.status === 'OPEN' && isAdmin && (
                          <div className="rd-cf-party-actions">
                            <button
                              type="button"
                              className="rd-cf-btn is-resolve"
                              onClick={() => {
                                setResolutionNoteInput('');
                                setPendingConfirm({
                                  kind: 'RESOLVE_SYNC_CONFLICT',
                                  conflictId: item.id,
                                  targetStatus: 'RESOLVED',
                                  summaryText: `${summary.stationLabel} (${summary.customerLabel} vs ${summary.opposingLabel})`,
                                });
                              }}
                              data-testid={`sync-resolve-btn-${item.id}`}
                            >
                              <CheckCircle2 size={14} />
                              <span>Mark Resolved</span>
                            </button>
                            <button
                              type="button"
                              className="rd-cf-btn is-danger"
                              onClick={() => {
                                setResolutionNoteInput('');
                                setPendingConfirm({
                                  kind: 'RESOLVE_SYNC_CONFLICT',
                                  conflictId: item.id,
                                  targetStatus: 'DISMISSED',
                                  summaryText: `${summary.stationLabel} (${summary.customerLabel} vs ${summary.opposingLabel})`,
                                });
                              }}
                              data-testid={`sync-dismiss-btn-${item.id}`}
                            >
                              <XCircle size={14} />
                              <span>Dismiss</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* Accessible Confirmation Dialog (replaces window.confirm/alert cleanly) */}
      {pendingConfirm &&
        createPortal(
          <div
            className="rd-cf-modal-backdrop"
            role="presentation"
            onClick={() => !confirmBusy && setPendingConfirm(null)}
          >
            <div
              className="rd-cf-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Confirm Conflict Action"
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0, fontFamily: 'var(--rd-font-display)', fontSize: '1.1rem', fontWeight: 900 }}>
                  {pendingConfirm.kind === 'CANCEL_BOOKING'
                    ? 'Cancel Overlapping Booking?'
                    : pendingConfirm.targetStatus === 'DISMISSED'
                      ? 'Dismiss Flagged Conflict?'
                      : 'Mark Conflict Resolved?'}
                </h3>
                <button
                  type="button"
                  className="rd-cf-btn"
                  disabled={confirmBusy}
                  onClick={() => setPendingConfirm(null)}
                  aria-label="Close confirmation"
                >
                  <X size={15} />
                </button>
              </div>

              <p className="rd-cf-reason">
                {pendingConfirm.kind === 'CANCEL_BOOKING'
                  ? `Are you sure you want to cancel the advance reservation for ${pendingConfirm.customerName}?`
                  : `Record status as ${pendingConfirm.targetStatus} for: ${pendingConfirm.summaryText}`}
              </p>

              {pendingConfirm.kind === 'RESOLVE_SYNC_CONFLICT' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <label htmlFor="rd-cf-note-input" style={{ fontSize: '0.8rem', fontWeight: 800 }}>
                    Resolution Note (Optional)
                  </label>
                  <input
                    id="rd-cf-note-input"
                    type="text"
                    value={resolutionNoteInput}
                    onChange={(e) => setResolutionNoteInput(e.target.value)}
                    placeholder="e.g., Customer moved to alternative station"
                    maxLength={240}
                    style={{
                      minHeight: 40,
                      borderRadius: 12,
                      border: '1px solid rgba(36,35,43,0.16)',
                      padding: '0.45rem 0.75rem',
                    }}
                  />
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem' }}>
                <button
                  type="button"
                  className="rd-cf-btn"
                  disabled={confirmBusy}
                  onClick={() => setPendingConfirm(null)}
                >
                  Keep Open
                </button>
                <button
                  type="button"
                  className={`rd-cf-btn ${
                    pendingConfirm.kind === 'CANCEL_BOOKING' ||
                    (pendingConfirm.kind === 'RESOLVE_SYNC_CONFLICT' &&
                      pendingConfirm.targetStatus === 'DISMISSED')
                      ? 'is-danger'
                      : 'is-resolve'
                  }`}
                  disabled={confirmBusy}
                  onClick={() => void handleConfirmAction()}
                  data-testid="conflicts-confirm-action-btn"
                >
                  {confirmBusy
                    ? 'Applying…'
                    : pendingConfirm.kind === 'CANCEL_BOOKING'
                      ? 'Confirm Cancel Booking'
                      : pendingConfirm.targetStatus === 'DISMISSED'
                        ? 'Confirm Dismiss'
                        : 'Confirm Resolve'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      <RescheduleModal
        isOpen={isRescheduleOpen}
        onClose={() => {
          setIsRescheduleOpen(false);
          setRescheduleTarget(null);
        }}
        booking={rescheduleTarget}
        stations={stations}
        onSuccess={() => {
          void loadData(true);
          setIsRescheduleOpen(false);
          setRescheduleTarget(null);
        }}
      />
    </div>
  );
};
