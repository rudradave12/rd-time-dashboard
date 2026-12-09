import { formatClockTime12, formatDurationHuman } from '../../utils/timeFormat.js';
import { X, User, Clock, ArrowRightLeft } from 'lucide-react';
import { HistoryRecord } from '@rd-dashboard/shared';

interface HistoryDetailModalProps {
  record: HistoryRecord | null;
  onClose: () => void;
}

export function HistoryDetailModal({ record, onClose }: HistoryDetailModalProps) {
  if (!record) return null;

  const formatTimeOnly = (isoString?: string | null) => (isoString ? formatClockTime12(isoString) : '—');

  const formatDurationFull = (minutes: number) => {
    return formatDurationHuman(minutes);
  };

  const isOpenTimer = record.mode === 'OPEN_TIMER';

  return (
    <div className="apple-sheet-backdrop" onClick={onClose}>
      <div className="apple-sheet history-detail-sheet" style={{ maxWidth: '540px' }} onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">AUDIT RECORD • #{record.id.slice(-6).toUpperCase()}</span>
            <h2 className="apple-sheet-title">Session Details</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="apple-sheet-body">
          {/* Top Identity Block */}
          <div className="history-detail-identity card">
            <div className="detail-prop-group">
              <span className="detail-prop-label">CUSTOMER</span>
              <div className="detail-prop-value" style={{ fontSize: '1.15rem' }}>
                <User size={16} color="var(--accent-cyan)" />
                <span>{record.customerName}</span>
                <span className="table-players-tag">{record.playerCount} Players</span>
              </div>
            </div>

            <div className="detail-prop-group" style={{ textAlign: 'right' }}>
              <span className="detail-prop-label">STATION</span>
              <div className="detail-prop-value" style={{ justifyContent: 'flex-end' }}>
                <span className="table-station-badge" style={{ fontSize: '0.85rem' }}>
                  {record.stationName}
                </span>
                {record.tier && (
                  <span className={`station-tier-tag ${record.tier === 'PRO' ? 'tier-pro' : 'tier-reg'}`}>
                    {record.tier}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Timing Section */}
          <div className="history-detail-section">
            <span className="detail-section-title">
              <Clock size={14} color="var(--accent-purple)" />
              TIMING & PLAY PERIOD
            </span>

            <div className="detail-grid-2">
              <div>
                <span className="detail-sub-label">MODE</span>
                <div className="detail-sub-value">
                  <span className={`badge ${isOpenTimer ? 'badge-purple' : 'badge-neutral'}`}>
                    {isOpenTimer ? 'OPEN TIMER' : 'FIXED TIMER'}
                  </span>
                </div>
              </div>

              <div>
                <span className="detail-sub-label">DURATION PLAYED</span>
                <div className="detail-sub-value" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  {formatDurationFull(record.durationMinutes)}
                </div>
              </div>
            </div>

            <div className="detail-timeline-box card" style={{ marginTop: '0.75rem' }}>
              {!isOpenTimer && record.scheduledStartTime && (
                <div className="detail-time-row">
                  <span className="detail-sub-label">SCHEDULED</span>
                  <span className="detail-sub-value">
                    {formatTimeOnly(record.scheduledStartTime)} → {formatTimeOnly(record.scheduledEndTime)}
                  </span>
                </div>
              )}

              <div className="detail-time-row">
                <span className="detail-sub-label">{isOpenTimer ? 'STARTED → ENDED' : 'ACTUAL PLAY'}</span>
                <span className="detail-sub-value" style={{ color: 'var(--accent-cyan)' }}>
                  {formatTimeOnly(record.startTime)} → {formatTimeOnly(record.endTime)}
                </span>
              </div>
            </div>
          </div>

          {/* Extensions List (if any) */}
          {record.extensions && record.extensions.length > 0 && (
            <div className="history-detail-section" style={{ marginTop: '1.25rem' }}>
              <span className="detail-section-title">
                <Clock size={14} color="var(--accent-cyan)" />
                SESSION EXTENSIONS
              </span>
              <div className="detail-timeline-box card">
                {record.extensions.map((ext, idx) => (
                  <div key={ext.id || idx} className="detail-time-row">
                    <span>Extension #{idx + 1}</span>
                    <span style={{ color: 'var(--accent-cyan)', fontWeight: 600 }}>+{ext.addedMinutes} Minutes</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Transfers List (if any) */}
          {record.transfers && record.transfers.length > 0 && (
            <div className="history-detail-section" style={{ marginTop: '1.25rem' }}>
              <span className="detail-section-title">
                <ArrowRightLeft size={14} color="var(--accent-cyan)" />
                SETUP TRANSFERS
              </span>
              <div className="detail-timeline-box card">
                {record.transfers.map((tx, idx) => (
                  <div key={tx.id || idx} style={{ padding: '0.45rem 0', borderBottom: idx < record.transfers!.length - 1 ? '1px solid rgba(255,255,255,0.06)' : 'none' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, color: '#fff' }}>
                        {tx.fromStationName} <span style={{ color: 'var(--accent-cyan)' }}>→</span> {tx.toStationName}
                      </span>
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        {tx.transferredAt ? formatClockTime12(tx.transferredAt) : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                      Reason: <strong style={{ color: 'var(--text-muted)' }}>{tx.reason}</strong>
                      {tx.markSourceOutOfService && (
                        <span style={{ color: '#ef4444', marginLeft: '0.5rem', fontWeight: 600 }}>
                          (Source marked Out of Service)
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Status Badge Footer */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.25rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border-subtle)' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Completed at: {new Date(record.completedAt).toLocaleString()}
            </span>
            <span className={`badge ${record.status === 'COMPLETED' ? 'badge-success' : 'badge-neutral'}`}>
              {record.status}
            </span>
          </div>

          {/* Actions */}
          <div className="apple-sheet-actions" style={{ marginTop: '1rem' }}>
            <button className="btn btn-secondary" style={{ width: '100%' }} onClick={onClose}>
              Close Details
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
