import { formatClockTime12, formatDurationHuman } from '../../utils/timeFormat.js';
import { useState } from 'react';
import { X, User, Clock, ArrowRightLeft, Receipt, Printer, Eye, AlertTriangle } from 'lucide-react';
import { HistoryRecord, type GameSession, type SessionBill } from '@rd-dashboard/shared';
import { manualPrintSessionBill } from '../../services/sessionBillingApi.ts';
import { historyRecordToBillingSession } from '../../utils/sessionBilling.ts';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import {
  formatPrintStatusLabel,
  getPrintStatusClass,
  SessionBillReceiptModal,
} from '../session/SessionBillReceiptModal.tsx';
import '../../styles/session-billing.css';

interface HistoryDetailModalProps {
  record: HistoryRecord | null;
  onClose: () => void;
  onBillUpdated?: () => void;
}

export function HistoryDetailModal({ record, onClose, onBillUpdated }: HistoryDetailModalProps) {
  const [viewingBill, setViewingBill] = useState<SessionBill | null>(null);
  const [printing, setPrinting] = useState(false);
  const [recoverySession, setRecoverySession] = useState<GameSession | null>(null);
  const [recoveryReceiptOutcome, setRecoveryReceiptOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);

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

          {/* Finalized Session Bill or Legacy / Recovery Notice */}
          {record.sessionBill && (() => {
            const bill = record.sessionBill;
            const isReprint = bill.printStatus === 'PRINTED' || bill.printAttempts > 0;
            return (
              <div className="history-session-bill-card">
                <div className="history-session-bill-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <Receipt size={15} color="var(--accent-cyan)" />
                    <strong style={{ fontFamily: 'var(--font-mono)' }}>{bill.billNumber}</strong>
                    <span className="session-bill-print-badge is-printed">Finalized</span>
                    <span className={`session-bill-print-badge ${getPrintStatusClass(bill.printStatus)}`}>
                      {formatPrintStatusLabel(bill.printStatus)}
                    </span>
                  </div>
                  <div className="history-session-bill-actions">
                    <button
                      type="button"
                      className="btn btn-secondary compact"
                      onClick={() => setViewingBill(bill)}
                    >
                      <Eye size={13} />
                      <span>VIEW BILL</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-action-primary compact"
                      disabled={printing}
                      onClick={async () => {
                        setPrinting(true);
                        try {
                          await manualPrintSessionBill(bill, { isReprint });
                          onBillUpdated?.();
                        } finally {
                          setPrinting(false);
                        }
                      }}
                    >
                      <Printer size={13} />
                      <span>{printing ? 'Printing...' : isReprint ? 'REPRINT BILL' : 'PRINT BILL'}</span>
                    </button>
                  </div>
                </div>

                <div className="session-final-total-card" style={{ padding: '0.65rem 0.75rem' }}>
                  <div className="session-final-total-row">
                    <span>Game Charge</span>
                    <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{bill.gameplayAmountInr}</strong>
                  </div>
                  <div className="session-final-total-row">
                    <span>Food Subtotal</span>
                    <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{bill.foodSubtotalInr}</strong>
                  </div>
                  <div className="session-final-total-row is-grand">
                    <span>Total Amount</span>
                    <strong style={{ color: 'var(--accent-emerald)', fontFamily: 'var(--font-mono)' }}>₹{bill.finalTotalInr}</strong>
                  </div>
                </div>

                {bill.items.length > 0 && (
                  <table className="session-final-food-table">
                    <thead>
                      <tr>
                        <th>Food Items</th>
                        <th className="num">Qty</th>
                        <th className="num">Price</th>
                        <th className="num">Line Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bill.items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <div>
                              {item.foodNameSnapshot}
                              {item.itemTypeSnapshot === 'ADD_ON' && (
                                <span className="pos-addon-badge" style={{ marginLeft: '0.35rem' }}>Add-on</span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              {item.categoryLabelSnapshot}
                            </div>
                          </td>
                          <td className="num">{item.quantity}</td>
                          <td className="num">₹{item.unitPriceSnapshotInr}</td>
                          <td className="num"><strong>₹{item.lineTotalInr}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })()}

          {!record.sessionBill && record.status === 'COMPLETED' && (record.hasUnbilledFood || record.pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL') && (
            <div className="history-session-bill-card">
              <div className="history-session-bill-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <AlertTriangle size={15} color="var(--accent-amber)" />
                  <strong>
                    {record.pendingFoodBill ? 'Awaiting Food Price Approval' : 'Unbilled Food — Bill Pending'}
                  </strong>
                </div>
                <div className="history-session-bill-actions">
                  <button
                    type="button"
                    className="btn btn-action-primary compact"
                    onClick={() => setRecoverySession(historyRecordToBillingSession(record))}
                  >
                    <Receipt size={13} />
                    <span>{record.pendingFoodBill ? 'CHECK PRICES & CREATE BILL' : 'CREATE FINAL BILL'}</span>
                  </button>
                </div>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                {record.pendingFoodBill
                  ? `Preserved Game Charge ₹${record.pendingFoodBill.gameplayAmountInr} and original food orders. Issue the immutable Session Bill once approved prices are set.`
                  : 'This session closed automatically with unbilled consolidated food. Enter Game Charge to issue the Session Bill.'}
              </div>
            </div>
          )}

          {!record.sessionBill && record.status === 'COMPLETED' && !record.hasUnbilledFood && record.pendingFoodBill?.status !== 'PENDING_PRICE_APPROVAL' && (
            <div className="history-session-bill-card" style={{ opacity: 0.85 }}>
              <div className="history-session-bill-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <Receipt size={15} color="var(--text-muted)" />
                  <strong>Legacy / Unbilled Session</strong>
                  <span className="session-source-chip">Bill Details Unavailable</span>
                </div>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Completed without a finalized session bill record. Session history is preserved accurately with no invented total.
              </div>
            </div>
          )}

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

      {recoverySession && (
        <EndConfirmModal
          session={recoverySession}
          onClose={() => setRecoverySession(null)}
          onSuccess={() => {
            setRecoverySession(null);
            onBillUpdated?.();
          }}
          onFinalizedBill={(outcome) => {
            setRecoveryReceiptOutcome(outcome);
            onBillUpdated?.();
          }}
        />
      )}

      <SessionBillReceiptModal
        bill={viewingBill || recoveryReceiptOutcome?.bill || null}
        mode={recoveryReceiptOutcome ? 'POST_CLOSE' : 'HISTORY_VIEW'}
        initialNotice={recoveryReceiptOutcome?.errorMessage}
        onClose={() => {
          setViewingBill(null);
          setRecoveryReceiptOutcome(null);
        }}
        onBillUpdated={(updated) => {
          if (recoveryReceiptOutcome) {
            setRecoveryReceiptOutcome({ ...recoveryReceiptOutcome, bill: updated });
          } else {
            setViewingBill(updated);
          }
          onBillUpdated?.();
        }}
      />
    </div>
  );
}
