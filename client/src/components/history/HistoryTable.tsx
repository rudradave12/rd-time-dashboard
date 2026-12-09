import { useState } from 'react';
import {
  AlertCircle,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Gamepad2,
  Layers,
  Phone,
  Timer,
  Users,
} from 'lucide-react';
import { HistoryGroupItem, HistoryRecord } from '@rd-dashboard/shared';
import { formatClockTime12, formatDurationCompact } from '../../utils/timeFormat.js';

interface HistoryTableProps {
  groups: HistoryGroupItem[];
  records?: HistoryRecord[];
  onSelectRecord?: (record: HistoryRecord) => void;
  onResetFilters?: () => void;
}

function formatTime(iso?: string): string {
  return iso ? formatClockTime12(iso) : '—';
}

function formatDuration(seconds: number): string {
  return formatDurationCompact(Math.round(seconds / 60));
}

export function HistoryTable({ groups, onResetFilters }: HistoryTableProps) {
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const [expandedChildIds, setExpandedChildIds] = useState<Record<string, boolean>>({});

  const toggleGroup = (id: string) => {
    setExpandedGroupIds((previous) => ({ ...previous, [id]: !previous[id] }));
  };

  const toggleChild = (id: string) => {
    setExpandedChildIds((previous) => ({ ...previous, [id]: !previous[id] }));
  };

  if (groups.length === 0) {
    return (
      <section className="history-empty-state" aria-label="No records">
        <div className="history-empty-icon-wrap">
          <AlertCircle size={32} />
        </div>
        <span className="history-empty-eyebrow">ARCHIVE IS QUIET</span>
        <h2 className="history-empty-title">No historical records found</h2>
        <p className="history-empty-desc">
          No finalized sessions or cancelled bookings match the current review period and search filters.
        </p>
        {onResetFilters && (
          <button
            type="button"
            className="btn btn-secondary compact history-empty-reset-btn"
            onClick={onResetFilters}
          >
            Reset filters to Today
          </button>
        )}
      </section>
    );
  }

  return (
    <section className="history-ledger" aria-label="Operational history records">
      {/* Desktop Ledger Table Header */}
      <div className="history-ledger-table-header" aria-hidden="true">
        <span className="col-expand" />
        <span className="col-customer">Customer / Group</span>
        <span className="col-setups">Allocated Setups</span>
        <span className="col-players">Players</span>
        <span className="col-date">Date &amp; Time</span>
        <span className="col-status">Status</span>
        <span className="col-action" />
      </div>

      <div className="history-groups-list">
        {groups.map((group) => {
          const isExpanded = Boolean(expandedGroupIds[group.id]);
          const isCompleted = group.status === 'COMPLETED';

          return (
            <article
              className={`history-group-card ${isExpanded ? 'is-expanded' : ''}`}
              key={group.id}
            >
              {/* Interactive Card Summary */}
              <button
                type="button"
                className="history-group-summary-btn"
                onClick={() => toggleGroup(group.id)}
                aria-expanded={isExpanded}
                aria-controls={'history-group-' + group.id}
              >
                {/* Expand Chevron */}
                <span className="history-group-chevron" aria-hidden="true">
                  {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                </span>

                {/* Customer / Group info */}
                <div className="history-group-customer-info">
                  <div className="history-group-name-wrap">
                    <strong className="history-group-name">{group.groupName}</strong>
                    {group.tokenDisplay && (
                      <span style={{
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        letterSpacing: '0.03em',
                        color: '#38bdf8',
                        background: 'rgba(56, 189, 248, 0.12)',
                        border: '1px solid rgba(56, 189, 248, 0.25)',
                        padding: '1px 5px',
                        borderRadius: '3px',
                      }}>
                        {group.tokenDisplay}
                      </span>
                    )}
                    {group.records.length > 1 && (
                      <span className="history-multi-setup-tag">
                        Multi-setup ({group.records.length})
                      </span>
                    )}
                  </div>
                  <div className="history-group-phone-wrap">
                    <Phone size={11} className="history-phone-icon" />
                    <span>{group.customerPhone || 'No phone recorded'}</span>
                  </div>
                </div>

                {/* Setups count badge */}
                <div className="history-group-stat-chip col-setups">
                  <Layers size={13} />
                  <span>
                    <strong>{group.totalSetups}</strong> {group.totalSetups === 1 ? 'setup' : 'setups'}
                  </span>
                </div>

                {/* Players count badge */}
                <div className="history-group-stat-chip col-players">
                  <Users size={13} />
                  <span>
                    <strong>{group.totalPlayers}</strong> Players
                  </span>
                </div>

                {/* Date */}
                <div className="history-group-date col-date">
                  <Calendar size={13} />
                  <span>{group.date}</span>
                </div>

                {/* Status badge */}
                <div className="history-group-status-wrap col-status">
                  <span className={`history-status-pill ${isCompleted ? 'is-completed' : 'is-cancelled'}`}>
                    {isCompleted ? <CheckCircle2 size={13} /> : <Ban size={13} />}
                    <span>{group.status}</span>
                  </span>
                </div>

                {/* Details hint button */}
                <div className="history-group-toggle-hint col-action">
                  <span>{isExpanded ? 'Hide' : 'Details'}</span>
                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </div>
              </button>

              {/* Mobile Meta Strip (visible only on mobile viewports) */}
              <div className="history-group-mobile-meta">
                <span className="history-meta-pill">
                  <Layers size={12} />
                  <span>{group.totalSetups} {group.totalSetups === 1 ? 'setup' : 'setups'}</span>
                </span>
                <span className="history-meta-pill">
                  <Users size={12} />
                  <span>{group.totalPlayers}P</span>
                </span>
                <span className="history-meta-pill">
                  <Calendar size={12} />
                  <span>{group.date}</span>
                </span>
              </div>

              {/* Expanded Detail Panel */}
              {isExpanded && (
                <div id={'history-group-' + group.id} className="history-group-detail-panel">
                  <div className="history-detail-panel-header">
                    <div className="history-detail-panel-title">
                      <Gamepad2 size={15} />
                      <span>Allocated Gaming Setups ({group.records.length})</span>
                    </div>
                    <small>Select any setup below to inspect operational timeline &amp; audit history</small>
                  </div>

                  <div className="history-child-records-list">
                    {group.records.map((child, index) => {
                      const childExpanded = Boolean(expandedChildIds[child.id]);
                      const childCompleted = child.status === 'COMPLETED';

                      return (
                        <article
                          className={`history-child-card ${childExpanded ? 'is-expanded' : ''}`}
                          key={child.id}
                        >
                          <button
                            type="button"
                            className="history-child-summary-btn"
                            onClick={() => toggleChild(child.id)}
                            aria-expanded={childExpanded}
                            aria-controls={'history-child-' + child.id}
                          >
                            <span className="history-child-index-badge">
                              {String(index + 1).padStart(2, '0')}
                            </span>

                            <div className="history-child-station-info">
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <strong className="history-child-station-name">{child.stationName}</strong>
                                {child.tokenDisplay && (
                                  <span style={{
                                    fontSize: '0.64rem',
                                    fontWeight: 700,
                                    letterSpacing: '0.03em',
                                    color: '#38bdf8',
                                    background: 'rgba(56, 189, 248, 0.12)',
                                    border: '1px solid rgba(56, 189, 248, 0.25)',
                                    padding: '1px 4px',
                                    borderRadius: '3px',
                                  }}>
                                    {child.tokenDisplay}
                                  </span>
                                )}
                              </div>
                              <span className="history-child-platform-tag">
                                {child.setupTitle || child.platform || 'Gaming setup'}
                              </span>
                            </div>

                            <div className="history-child-meta-chip">
                              <Users size={12} />
                              <span>{child.playerCount}P</span>
                            </div>

                            <div className="history-child-meta-chip">
                              <Timer size={12} />
                              <span>
                                {child.mode === 'OPEN_TIMER'
                                  ? 'Open Timer'
                                  : `${child.durationMinutes} min`}
                              </span>
                            </div>

                            <span
                              className={`history-child-status-badge ${childCompleted ? 'is-completed' : 'is-cancelled'}`}
                            >
                              {childCompleted ? <CheckCircle2 size={12} /> : <Ban size={12} />}
                              <span>{child.status}</span>
                            </span>

                            <span className="history-child-expand-link">
                              {childExpanded ? 'Hide' : 'Inspect'}
                              {childExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </span>
                          </button>

                          {/* Child Detailed Operational Inspection */}
                          {childExpanded && (
                            <div id={'history-child-' + child.id} className="history-child-detail-body">
                              <div className="history-record-detail-grid">
                                <div className="history-detail-item">
                                  <dt>Setup / Hardware</dt>
                                  <dd>
                                    <strong>{child.setupTitle || child.stationName}</strong>
                                    <small>{child.platform || 'Gaming Console/PC'}</small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Player Count</dt>
                                  <dd>
                                    <strong>{child.playerCount} Players</strong>
                                    {child.initialPlayerCount !== child.playerCount && (
                                      <small>Started with {child.initialPlayerCount}P</small>
                                    )}
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Booked Start Time</dt>
                                  <dd>
                                    <strong>{formatTime(child.scheduledStartTime)}</strong>
                                    <small>Scheduled on schedule board</small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Actual Start Time</dt>
                                  <dd>
                                    <strong>{formatTime(child.actualStartTime || child.startTime)}</strong>
                                    <small>
                                      {child.startMethod === 'AUTO' ? 'Auto-started by timer' : 'Manual operator start'}
                                    </small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Final End Time</dt>
                                  <dd>
                                    <strong>
                                      {child.status === 'CANCELLED' ? 'Cancelled session' : formatTime(child.finalEndTime || child.endTime)}
                                    </strong>
                                    <small>Timestamp finalized</small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Active Play Duration</dt>
                                  <dd>
                                    <strong>
                                      {formatDuration(child.totalPlayedSeconds || child.durationMinutes * 60)}
                                    </strong>
                                    <small>Net active in-game time</small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Pause Duration</dt>
                                  <dd>
                                    <strong>
                                      {child.totalPauseSeconds > 0
                                        ? `${Math.round(child.totalPauseSeconds / 60)} min`
                                        : 'None'}
                                    </strong>
                                    <small>Operator pause intervals</small>
                                  </dd>
                                </div>

                                <div className="history-detail-item">
                                  <dt>Time Extensions</dt>
                                  <dd>
                                    <strong>
                                      {child.extensions?.length
                                        ? child.extensions.map((ext) => `+${ext.addedMinutes}m`).join(', ')
                                        : 'None'}
                                    </strong>
                                    <small>Overtime or extra playtime</small>
                                  </dd>
                                </div>
                              </div>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
