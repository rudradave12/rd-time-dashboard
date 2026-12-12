import { useState } from 'react';
import {
  AlertCircle,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  Gamepad2,
  Layers,
  Phone,
  Printer,
  Receipt,
  Timer,
  Users,
} from 'lucide-react';
import { HistoryGroupItem, HistoryRecord, SessionBill, type GameSession } from '@rd-dashboard/shared';
import { formatClockTime12, formatDurationCompact } from '../../utils/timeFormat.js';
import { manualPrintSessionBill } from '../../services/sessionBillingApi.ts';
import { historyRecordToBillingSession } from '../../utils/sessionBilling.ts';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import {
  formatPrintStatusLabel,
  getPrintStatusClass,
  SessionBillReceiptModal,
} from '../session/SessionBillReceiptModal.tsx';
import '../../styles/session-billing.css';

interface HistoryTableProps {
  groups: HistoryGroupItem[];
  records?: HistoryRecord[];
  onSelectRecord?: (record: HistoryRecord) => void;
  onResetFilters?: () => void;
  onBillUpdated?: () => void;
}

function formatTime(iso?: string): string {
  return iso ? formatClockTime12(iso) : '—';
}

function formatDuration(seconds: number): string {
  return formatDurationCompact(Math.round(seconds / 60));
}

function formatBillCreatedTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function HistoryTable({ groups, onResetFilters, onBillUpdated }: HistoryTableProps) {
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const [expandedChildIds, setExpandedChildIds] = useState<Record<string, boolean>>({});
  const [viewingBill, setViewingBill] = useState<SessionBill | null>(null);
  const [printingBillId, setPrintingBillId] = useState<string | null>(null);
  const [billFeedbackById, setBillFeedbackById] = useState<Record<string, string>>({});
  const [recoverySession, setRecoverySession] = useState<GameSession | null>(null);
  const [recoveryReceiptOutcome, setRecoveryReceiptOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);

  const handleManualPrintFromHistory = async (bill: SessionBill) => {
    if (printingBillId) return;
    setPrintingBillId(bill.id);
    try {
      const isReprint = bill.printStatus === 'PRINTED' || bill.printAttempts > 0;
      const outcome = await manualPrintSessionBill(bill, { isReprint });
      setBillFeedbackById((prev) => ({
        ...prev,
        [bill.id]:
          outcome.printStatus === 'PRINTED'
            ? `Printed directly (${outcome.printedAtDisplay}).`
            : outcome.errorMessage || `Print status: ${formatPrintStatusLabel(outcome.printStatus)}`,
      }));
      onBillUpdated?.();
    } catch (err: any) {
      setBillFeedbackById((prev) => ({
        ...prev,
        [bill.id]: err?.message || 'Failed to print session bill.',
      }));
    } finally {
      setPrintingBillId(null);
    }
  };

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
          const groupBills = group.records
            .map((r) => r.sessionBill)
            .filter((b): b is SessionBill => Boolean(b));
          const unbilledFoodCount = group.records.filter(
            (r) => r.status === 'COMPLETED' && !r.sessionBill && (r.hasUnbilledFood || r.pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL'),
          ).length;
          const singleBill = groupBills.length === 1 ? groupBills[0] : null;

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
                    {singleBill ? (
                      <>
                        <span className="session-source-chip">
                          {singleBill.billNumber} • ₹{singleBill.finalTotalInr}
                        </span>
                        <span className={`session-bill-print-badge ${getPrintStatusClass(singleBill.printStatus)}`}>
                          {formatPrintStatusLabel(singleBill.printStatus)}
                        </span>
                      </>
                    ) : groupBills.length > 1 ? (
                      <span className="session-source-chip">
                        {groupBills.length} Session Bills • ₹{groupBills.reduce((sum, b) => sum + b.finalTotalInr, 0)}
                      </span>
                    ) : isCompleted && unbilledFoodCount === 0 ? (
                      <span className="session-source-chip" style={{ opacity: 0.72 }}>
                        No Finalized Bill
                      </span>
                    ) : null}
                    {unbilledFoodCount > 0 && (
                      <span className="session-bill-print-badge is-print-failed">
                        {unbilledFoodCount > 1 ? `${unbilledFoodCount} UNBILLED FOOD` : 'UNBILLED FOOD'}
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

                            {child.sessionBill ? (
                              <div className="history-child-meta-chip">
                                <Receipt size={12} />
                                <span>
                                  {child.sessionBill.billNumber} • ₹{child.sessionBill.finalTotalInr}
                                </span>
                                <span className={`session-bill-print-badge ${getPrintStatusClass(child.sessionBill.printStatus)}`}>
                                  {formatPrintStatusLabel(child.sessionBill.printStatus)}
                                </span>
                              </div>
                            ) : childCompleted && child.pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL' ? (
                              <span className="session-bill-print-badge is-not-printed">
                                AWAITING PRICE APPROVAL
                              </span>
                            ) : childCompleted && child.hasUnbilledFood ? (
                              <span className="session-bill-print-badge is-print-failed">
                                UNBILLED FOOD
                              </span>
                            ) : childCompleted ? (
                              <span className="session-source-chip" style={{ opacity: 0.72 }}>
                                No Bill Recorded
                              </span>
                            ) : null}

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

                                {child.transfers && child.transfers.length > 0 && (
                                  <div className="history-detail-item">
                                    <dt>Setup Transfers</dt>
                                    <dd>
                                      <strong>
                                        {child.transfers.map((tx) => `${tx.fromStationName} → ${tx.toStationName}`).join(', ')}
                                      </strong>
                                      <small>{child.transfers[child.transfers.length - 1]?.reason || 'Station transfer'}</small>
                                    </dd>
                                  </div>
                                )}
                              </div>

                              {child.sessionBill && (() => {
                                const bill = child.sessionBill;
                                const isReprint = bill.printStatus === 'PRINTED' || bill.printAttempts > 0;
                                const isPrinting = printingBillId === bill.id;
                                const feedback = billFeedbackById[bill.id];

                                return (
                                  <div className="history-session-bill-card" data-history-bill-id={bill.billNumber}>
                                    <div className="history-session-bill-head">
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        <Receipt size={15} color="var(--accent-cyan)" />
                                        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.92rem' }}>
                                          Session Bill: {bill.billNumber}
                                        </strong>
                                        <span className="session-bill-print-badge is-printed">
                                          Finalized
                                        </span>
                                        {(bill.tokenDisplay || child.tokenDisplay) && (
                                          <span className="session-source-chip">
                                            {bill.tokenDisplay || child.tokenDisplay}
                                          </span>
                                        )}
                                        <span className={`session-bill-print-badge ${getPrintStatusClass(bill.printStatus)}`}>
                                          {formatPrintStatusLabel(bill.printStatus)}
                                        </span>
                                      </div>

                                      <div className="history-session-bill-actions">
                                        <button
                                          id={`btn-history-view-bill-${bill.billNumber}`}
                                          type="button"
                                          className="btn btn-secondary compact"
                                          onClick={() => setViewingBill(bill)}
                                        >
                                          <Eye size={13} />
                                          <span>VIEW BILL</span>
                                        </button>
                                        <button
                                          id={`btn-history-print-bill-${bill.billNumber}`}
                                          type="button"
                                          className="btn btn-action-primary compact"
                                          disabled={isPrinting}
                                          onClick={() => void handleManualPrintFromHistory(bill)}
                                        >
                                          <Printer size={13} />
                                          <span>{isPrinting ? 'Printing...' : isReprint ? 'REPRINT BILL' : 'PRINT BILL'}</span>
                                        </button>
                                      </div>
                                    </div>

                                    <div className="history-record-detail-grid">
                                      <div className="history-detail-item">
                                        <dt>Setup Snapshot</dt>
                                        <dd>
                                          <strong>{bill.setupNameSnapshot}</strong>
                                          <small>Duration played: {bill.actualDurationDisplay}</small>
                                        </dd>
                                      </div>
                                      <div className="history-detail-item">
                                        <dt>Original Bill Date &amp; Time</dt>
                                        <dd>
                                          <strong>{formatBillCreatedTimestamp(bill.createdAtIso)}</strong>
                                          <small>Immutable creation timestamp</small>
                                        </dd>
                                      </div>
                                      <div className="history-detail-item">
                                        <dt>Game Charge</dt>
                                        <dd>
                                          <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{bill.gameplayAmountInr}</strong>
                                          <small>Finalized gameplay amount</small>
                                        </dd>
                                      </div>
                                      <div className="history-detail-item">
                                        <dt>Food Subtotal</dt>
                                        <dd>
                                          <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{bill.foodSubtotalInr}</strong>
                                          <small>{bill.items.length} consolidated {bill.items.length === 1 ? 'item' : 'items'}</small>
                                        </dd>
                                      </div>
                                      <div className="history-detail-item">
                                        <dt>Total Amount</dt>
                                        <dd>
                                          <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)', fontSize: '0.98rem' }}>
                                            ₹{bill.finalTotalInr}
                                          </strong>
                                          <small>Status: Finalized ({bill.billNumber})</small>
                                        </dd>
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
                                                <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                                                  {item.foodNameSnapshot}
                                                  {item.itemTypeSnapshot === 'ADD_ON' && (
                                                    <span className="pos-addon-badge" style={{ marginLeft: '0.35rem' }}>
                                                      Add-on
                                                    </span>
                                                  )}
                                                </div>
                                                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                                  {item.categoryLabelSnapshot}
                                                </div>
                                                {(item.bookingQuantity > 0 || item.sessionQuantity > 0) && (
                                                  <span className="session-source-chip">
                                                    {item.bookingQuantity > 0 ? `Booking: ${item.bookingQuantity}` : ''}
                                                    {item.bookingQuantity > 0 && item.sessionQuantity > 0 ? ' + ' : ''}
                                                    {item.sessionQuantity > 0 ? `Session: ${item.sessionQuantity}` : ''}
                                                  </span>
                                                )}
                                              </td>
                                              <td className="num">{item.quantity}</td>
                                              <td className="num">₹{item.unitPriceSnapshotInr}</td>
                                              <td className="num"><strong>₹{item.lineTotalInr}</strong></td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    )}

                                    {(feedback || bill.lastPrintError) && (
                                      <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                                        {feedback || bill.lastPrintError}
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}

                              {!child.sessionBill && childCompleted && (child.hasUnbilledFood || child.pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL') && (
                                <div className="history-session-bill-card">
                                  <div className="history-session-bill-head">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                      <AlertCircle size={15} color="var(--accent-amber)" />
                                      <strong style={{ fontSize: '0.88rem' }}>
                                        {child.pendingFoodBill
                                          ? 'Pending Food Price Approval'
                                          : 'Unbilled Food — Session Auto-Closed'}
                                      </strong>
                                      <span className={`session-bill-print-badge ${child.pendingFoodBill ? 'is-not-printed' : 'is-print-failed'}`}>
                                        {child.pendingFoodBill ? 'AWAITING PRICE APPROVAL' : 'BILL PENDING'}
                                      </span>
                                    </div>
                                    <div className="history-session-bill-actions">
                                      <button
                                        id={`btn-history-create-bill-${child.sessionId || child.id}`}
                                        type="button"
                                        className="btn btn-action-primary compact"
                                        onClick={() => setRecoverySession(historyRecordToBillingSession(child))}
                                      >
                                        <Receipt size={13} />
                                        <span>{child.pendingFoodBill ? 'CHECK PRICES & CREATE BILL' : 'CREATE FINAL BILL'}</span>
                                      </button>
                                    </div>
                                  </div>
                                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                    {child.pendingFoodBill ? (
                                      <>
                                        Recorded Game Charge: <strong>₹{child.pendingFoodBill.gameplayAmountInr}</strong> • Preserved{' '}
                                        {child.pendingFoodBill.preservedFoodLines.length}{' '}
                                        {child.pendingFoodBill.preservedFoodLines.length === 1 ? 'item' : 'items'} awaiting approved food prices before final Session Bill issuance.
                                      </>
                                    ) : (
                                      'Food ordered for this setup was preserved when the timer closed. Enter Game Charge to generate the immutable Session Bill.'
                                    )}
                                  </div>
                                </div>
                              )}

                              {!child.sessionBill && childCompleted && !child.hasUnbilledFood && child.pendingFoodBill?.status !== 'PENDING_PRICE_APPROVAL' && (
                                <div className="history-session-bill-card" style={{ opacity: 0.85 }}>
                                  <div className="history-session-bill-head">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                      <Receipt size={15} color="var(--text-muted)" />
                                      <strong style={{ fontSize: '0.86rem' }}>Legacy / Unbilled Session</strong>
                                      <span className="session-source-chip">Bill Details Unavailable</span>
                                    </div>
                                  </div>
                                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                    Original session duration and timing remain preserved cleanly without a synthetic or zero-value finalized bill.
                                  </div>
                                </div>
                              )}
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
    </section>
  );
}
