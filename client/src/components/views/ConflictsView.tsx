import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  BookingConflictRecord,
  BookingRecord,
  ConflictEntity,
  PhysicalStationInfo,
  SOCKET_EVENTS,
} from '@rd-dashboard/shared';
import { cancelBookingApi, fetchConflictsApi, fetchSetupsList } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';

import { RescheduleModal } from '../booking/RescheduleModal.tsx';

interface ConflictsViewProps {
  onNavigate?: (view: string, focusedId?: string) => void;
  onOpenBookingModal?: () => void;
}

function conflictTypeLabel(type: string): { label: string; tone: string } {
  switch (type) {
    case 'BOOKING_VS_BOOKING':
      return { label: 'Booking overlap', tone: 'attention' };
    case 'SESSION_VS_BOOKING':
      return { label: 'Active vs booking', tone: 'critical' };
    case 'EXTENSION_VS_BOOKING':
      return { label: 'Extension conflict', tone: 'critical' };
    case 'LATE_START_VS_BOOKING':
      return { label: 'Late arrival', tone: 'attention' };
    default:
      return { label: type.replace(/_/g, ' '), tone: 'neutral' };
  }
}

export const ConflictsView: React.FC<ConflictsViewProps> = ({ onNavigate, onOpenBookingModal }) => {
  const [conflicts, setConflicts] = useState<BookingConflictRecord[]>([]);
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingRecord | null>(null);
  const [isRescheduleOpen, setIsRescheduleOpen] = useState<boolean>(false);


  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [conflictList, stationList] = await Promise.all([fetchConflictsApi(), fetchSetupsList()]);
      setConflicts(conflictList || []);
      setStations(stationList || []);
    } catch (error) {
      console.error('Failed to load conflicts:', error);
      setConflicts([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const socket = getSocket();
    const handleSync = () => loadData(true);
    const handleConflictsSync = (data: BookingConflictRecord[] | null) => {
      if (Array.isArray(data)) setConflicts(data);
      else loadData(true);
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
  }, []);

  const filtered = (conflicts ?? []).filter((conflict) => typeFilter === 'ALL' || conflict.conflictType === typeFilter);
  const filterOptions = [
    { id: 'ALL', label: 'All conflicts' },
    { id: 'BOOKING_VS_BOOKING', label: 'Booking overlap' },
    { id: 'SESSION_VS_BOOKING', label: 'Active vs booking' },
    { id: 'EXTENSION_VS_BOOKING', label: 'Extension' },
    { id: 'LATE_START_VS_BOOKING', label: 'Late arrival' },
  ];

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
    durationMinutes: Math.max(30, Math.round((new Date(entity.endTime).getTime() - new Date(entity.startTime).getTime()) / 60000)),
    status: entity.status as BookingRecord['status'],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const handleCancel = async (bookingId: string, name: string) => {
    if (!window.confirm('Cancel advance reservation for ' + name + '?')) return;
    try {
      await cancelBookingApi(bookingId);
      if (expandedId === bookingId) setExpandedId(null);
      loadData(true);
    } catch (error: any) {
      alert(error?.message || 'Failed to cancel booking');
    }
  };



  const renderEntityCard = (entity: ConflictEntity, side: string) => {
    const canResolve = entity.type === 'BOOKING' && entity.status !== 'ACTIVE' && entity.status !== 'COMPLETED';
    return (
      <section className="conflict-entity-card">
        <div className="conflict-entity-topline">
          <span className={'conflict-entity-kind ' + (entity.type === 'SESSION' ? 'is-session' : '')}>{entity.type} {side}</span>
          <span className="conflict-entity-status">{entity.status}</span>
        </div>
        <h3>{entity.name}</h3>
        <dl className="conflict-entity-meta">
          <div><dt>Station</dt><dd>{entity.stationName}</dd></div>
          <div><dt>Slot</dt><dd>{entity.timeRange}</dd></div>
          <div><dt>Players</dt><dd>{entity.playerCount}P</dd></div>
        </dl>
        {canResolve && (
          <div className="conflict-entity-actions">
            <button type="button" className="btn btn-secondary compact" onClick={() => {
              setRescheduleTarget(buildRescheduleRecord(entity));
              setIsRescheduleOpen(true);
            }}>Reschedule</button>
            <button type="button" className="btn btn-secondary compact" onClick={() => handleCancel(entity.id, entity.name)}>Cancel</button>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="conflicts-page view-container">
      <section className="conflicts-hero">
        <div className="conflicts-hero-copy">
          <span className="conflicts-eyebrow">LIVE RESOLUTION QUEUE</span>
          <div className="conflicts-title-line">
            <div className="conflicts-title-icon"><AlertTriangle size={21} /></div>
            <h1>Booking conflicts</h1>
            {conflicts.length > 0 && <span className="conflicts-active-badge">{conflicts.length} active</span>}
          </div>
          <p>Review overlapping station slots and resolve the affected booking without losing operational context.</p>
        </div>
        <button
          id="btn-refresh-conflicts"
          type="button"
          className="btn btn-secondary compact"
          onClick={() => loadData(false)}
          disabled={loading}
        >
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
          Refresh
        </button>
      </section>

      <section className="conflicts-summary" aria-label="Conflict overview">
        <div className="conflicts-summary-card">
          <span>Open conflicts</span>
          <strong>{conflicts.length}</strong>
        </div>
        <div className="conflicts-summary-card">
          <span>Station impact</span>
          <strong>{new Set(conflicts.map((conflict) => conflict.stationId)).size}</strong>
        </div>
        <div className="conflicts-summary-card conflicts-summary-note">
          <ShieldCheck size={18} />
          <span>Changes sync immediately to every connected staff screen and display.</span>
        </div>
      </section>

      <div className="conflict-filter-bar" role="tablist" aria-label="Filter booking conflicts">
        {filterOptions.map((option) => {
          const count = option.id === 'ALL'
            ? conflicts.length
            : conflicts.filter((conflict) => conflict.conflictType === option.id).length;
          return (
            <button
              type="button"
              key={option.id}
              role="tab"
              aria-selected={typeFilter === option.id}
              className={'conflict-filter ' + (typeFilter === option.id ? 'is-active' : '')}
              onClick={() => setTypeFilter(option.id)}
            >
              <span>{option.label}</span>
              <strong>{count}</strong>
            </button>
          );
        })}
      </div>

      {loading ? (
        <section className="conflicts-loading">Checking the live schedule…</section>
      ) : filtered.length === 0 ? (
        <section className="conflicts-empty">
          <div className="conflicts-empty-icon"><ShieldCheck size={37} /></div>
          <span className="conflicts-eyebrow">SCHEDULE CLEAR</span>
          <h2>{conflicts.length === 0 ? 'No conflicts detected' : 'Nothing in this filter'}</h2>
          <p>{conflicts.length === 0
            ? 'Active sessions and upcoming reservations have no detected station overlap.'
            : 'Choose another filter to review the remaining live conflicts.'}
          </p>
          {conflicts.length === 0 && onOpenBookingModal && (
            <button type="button" className="btn btn-secondary compact" onClick={onOpenBookingModal}>Create booking</button>
          )}
        </section>
      ) : (
        <section className="conflict-list" aria-label="Live conflict list">
          <div className="conflict-list-header" aria-hidden="true">
            <span>Station</span><span>Conflict</span><span>Concurrent parties</span><span>Time window</span><span>Overlap</span><span />
          </div>
          {filtered.map((conflict) => {
            const isExpanded = expandedId === conflict.id;
            const typeInfo = conflictTypeLabel(conflict.conflictType);
            return (
              <article className={'conflict-card ' + (isExpanded ? 'is-expanded' : '')} key={conflict.id}>
                <button
                  type="button"
                  className="conflict-summary-row"
                  onClick={() => setExpandedId(isExpanded ? null : conflict.id)}
                  aria-expanded={isExpanded}
                  aria-controls={'conflict-resolution-' + conflict.id}
                >
                  <span className="conflict-station-cell">
                    <strong>{conflict.stationName}</strong>
                    <small>Slot overlap</small>
                  </span>
                  <span className={'conflict-type-pill tone-' + typeInfo.tone}>{typeInfo.label}</span>
                  <span className="conflict-parties-cell"><strong>{conflict.entityA.name}</strong><em>vs</em><strong>{conflict.entityB.name}</strong></span>
                  <span className="conflict-time-cell">{conflict.entityA.timeRange}</span>
                  <span className="conflict-overlap-cell"><Clock size={13} />{conflict.overlapMinutes} min</span>
                  <span className="conflict-expand-cell">{isExpanded ? 'Close' : 'Resolve'} {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
                </button>

                {isExpanded && (
                  <div id={'conflict-resolution-' + conflict.id} className="conflict-resolution">
                    <div className="conflict-warning">
                      <AlertTriangle size={17} />
                      <span>{conflict.warning || 'Overlapping time slots detected for this station.'}</span>
                    </div>
                    <div className="conflict-entity-grid">
                      {renderEntityCard(conflict.entityA, 'A')}
                      <div className="conflict-versus">VS</div>
                      {renderEntityCard(conflict.entityB, 'B')}
                    </div>
                    <div className="conflict-resolution-footer">
                      {onNavigate && (
                        <button type="button" className="btn btn-secondary compact" onClick={() => onNavigate('bookings')}>
                          <ExternalLink size={14} /> Go to bookings
                        </button>
                      )}
                      <button type="button" className="btn btn-secondary compact" onClick={() => setExpandedId(null)}>Close</button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}

      <RescheduleModal
        isOpen={isRescheduleOpen}
        onClose={() => { setIsRescheduleOpen(false); setRescheduleTarget(null); }}
        booking={rescheduleTarget}
        stations={stations}
        onSuccess={() => { loadData(true); setIsRescheduleOpen(false); setRescheduleTarget(null); }}
      />


    </div>
  );
};
