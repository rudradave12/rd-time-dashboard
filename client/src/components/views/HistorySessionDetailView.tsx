import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  ChevronRight,
  Clock,
  Eye,
  Gamepad2,
  Printer,
  Receipt,
  UtensilsCrossed,
} from 'lucide-react';
import type { GameSession, HistoryRecord, SessionBill } from '@rd-dashboard/shared';
import { deleteUnbilledSessionApi, fetchHistoryDetail } from '../../services/api.ts';
import { manualPrintSessionBill, voidSessionBill } from '../../services/sessionBillingApi.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { historyRecordToBillingSession } from '../../utils/sessionBilling.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  deriveSessionFinancialSummary,
  extractSessionFoodOrderFromRecord,
  findHistoryRecordById,
  formatBusinessDateHeading,
  formatCurrencyInr,
  getBusinessDateKey,
} from '../../utils/historyModel.ts';
import { formatClockTime12, formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import { FoodOrderThumbnail, SessionStationEmblem } from '../history/HistoryFoodArtwork.tsx';
import { EndConfirmModal } from '../session/EndConfirmModal.tsx';
import {
  formatPrintStatusLabel,
  SessionBillReceiptModal,
} from '../session/SessionBillReceiptModal.tsx';
import '../../styles/session-billing.css';

interface HistorySessionDetailViewProps {
  sessionId: string;
  initialRecord?: HistoryRecord | null;
  previewRecords?: HistoryRecord[];
  onNavigate: (view: FullAppRoute | string, entityId?: string) => void;
}

export function HistorySessionDetailView({
  sessionId,
  initialRecord,
  previewRecords,
  onNavigate,
}: HistorySessionDetailViewProps) {
  const isPreview = Array.isArray(previewRecords);
  const [record, setRecord] = useState<HistoryRecord | null>(() => {
    if (isPreview) {
      return findHistoryRecordById(previewRecords || [], sessionId) || previewRecords?.[0] || null;
    }
    if (initialRecord && (initialRecord.sessionId === sessionId || initialRecord.id === sessionId)) {
      return initialRecord;
    }
    return null;
  });
  const [loading, setLoading] = useState<boolean>(!isPreview && !record);
  const [error, setError] = useState<string | null>(null);
  const [viewingBill, setViewingBill] = useState<SessionBill | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printFeedback, setPrintFeedback] = useState<string | null>(null);
  const [recoverySession, setRecoverySession] = useState<GameSession | null>(null);
  const [recoveryReceiptOutcome, setRecoveryReceiptOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);
  const { isAdmin } = useVerifiedAccountRole();
  const [voidPromptOpen, setVoidPromptOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidingBill, setVoidingBill] = useState(false);
  const [deleteSessionOpen, setDeleteSessionOpen] = useState(false);
  const [deleteSessionReason, setDeleteSessionReason] = useState('');
  const [deletingSession, setDeletingSession] = useState(false);

  const loadRecord = useCallback(async () => {
    if (isPreview) {
      setRecord(findHistoryRecordById(previewRecords || [], sessionId) || previewRecords?.[0] || null);
      setLoading(false);
      setError(null);
      return;
    }
    if (!sessionId) {
      setError('Session reference is missing.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const detail = await fetchHistoryDetail(sessionId);
      setRecord(detail);
    } catch (err: any) {
      setError(err?.message || 'Unable to load this session history record.');
    } finally {
      setLoading(false);
    }
  }, [isPreview, previewRecords, sessionId]);

  useEffect(() => {
    if (isPreview) {
      setRecord(findHistoryRecordById(previewRecords || [], sessionId) || previewRecords?.[0] || null);
      return;
    }
    if (initialRecord && (initialRecord.sessionId === sessionId || initialRecord.id === sessionId)) {
      setRecord(initialRecord);
      setLoading(false);
      return;
    }
    void loadRecord();
  }, [isPreview, previewRecords, sessionId, initialRecord, loadRecord]);

  const handlePrintBill = async (bill: SessionBill) => {
    if (printing || isPreview) {
      if (isPreview) setPrintFeedback('Receipt print is active in the live counter workspace.');
      return;
    }
    setPrinting(true);
    setPrintFeedback(null);
    try {
      const isReprint = bill.printStatus === 'PRINTED' || bill.printAttempts > 0;
      const outcome = await manualPrintSessionBill(bill, { isReprint });
      setPrintFeedback(
        outcome.printStatus === 'PRINTED'
          ? `Printed (${outcome.printedAtDisplay}).`
          : outcome.errorMessage || `Print status: ${formatPrintStatusLabel(outcome.printStatus)}`,
      );
      await loadRecord();
    } catch (err: any) {
      setPrintFeedback(err?.message || 'Failed to print session receipt.');
    } finally {
      setPrinting(false);
    }
  };

  if (loading) {
    return (
      <div className="view-container rd-hist-detail-page">
        <div className="rd-hist-detail-header">
          <button
            type="button"
            className="rd-hist-back-btn"
            onClick={() => onNavigate('history')}
          >
            <ArrowLeft size={16} />
            <span>History</span>
          </button>
        </div>
        <div className="rd-hist-detail-card" aria-busy="true">
          <p className="rd-hist-muted-copy">Loading session details…</p>
        </div>
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="view-container rd-hist-detail-page">
        <div className="rd-hist-detail-header">
          <button
            type="button"
            className="rd-hist-back-btn"
            onClick={() => onNavigate('history')}
          >
            <ArrowLeft size={16} />
            <span>History</span>
          </button>
        </div>
        <section className="rd-hist-detail-card rd-hist-notfound">
          <AlertTriangle size={28} color="#A93800" />
          <h2>Session record unavailable</h2>
          <p>{error || 'We could not locate this completed gaming session in your history archive.'}</p>
          <button type="button" className="btn btn-action-primary" onClick={() => onNavigate('history')}>
            Return to History
          </button>
        </section>
      </div>
    );
  }

  const fin = deriveSessionFinancialSummary(record);
  const foodOrder = extractSessionFoodOrderFromRecord(record);
  const businessDateKey = getBusinessDateKey(record);
  const dateLabel = formatBusinessDateHeading(businessDateKey);
  const actualDurationMinutes = record.totalPlayedSeconds
    ? Math.round(record.totalPlayedSeconds / 60)
    : record.durationMinutes;
  const bill = record.sessionBill;
  const isReprint = bill ? bill.printStatus === 'PRINTED' || bill.printAttempts > 0 : false;

  return (
    <div className="view-container rd-hist-detail-page">
      {/* Top Bar Navigation */}
      <header className="rd-hist-detail-header">
        <button
          type="button"
          className="rd-hist-back-btn"
          onClick={() => onNavigate('history')}
        >
          <ArrowLeft size={16} />
          <span>History</span>
        </button>

        <div className="rd-hist-detail-ref rd-hist-mono">
          {fin.billNumber || record.tokenDisplay || `#${(record.sessionId || record.id).slice(-6).toUpperCase()}`}
        </div>
      </header>

      {/* Primary Session Summary Banner */}
      <section className="rd-hist-detail-hero">
        <div className="rd-hist-detail-hero-left">
          <SessionStationEmblem platform={record.platform} category={record.category} tone="light" />
          <div>
            <div className="rd-hist-detail-kicker">
              <span>{record.setupTitle || record.platform}</span>
              <span aria-hidden="true">·</span>
              <span>{dateLabel}</span>
            </div>
            <h1>{record.stationName}</h1>
            <p className="rd-hist-detail-sub">
              <span>{record.customerName || 'Walk-in Guest'}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{record.playerCount} {record.playerCount === 1 ? 'Player' : 'Players'}</span>
              <span aria-hidden="true">·</span>
              <span className={`rd-hist-status-text is-${fin.paymentTone}`}>{fin.paymentStatusLabel}</span>
            </p>
          </div>
        </div>

        <div className="rd-hist-detail-hero-right">
          <span className="rd-hist-hero-amount-label">Final Session Bill</span>
          <strong className="rd-hist-hero-amount tabular-nums">
            {fin.finalTotalInr !== null ? formatCurrencyInr(fin.finalTotalInr) : '—'}
          </strong>
          {bill && (
            <div className="rd-hist-hero-actions">
              <button
                type="button"
                className="rd-hist-secondary-btn"
                onClick={() => setViewingBill(bill)}
              >
                <Eye size={14} />
                <span>View Receipt</span>
              </button>
              <button
                type="button"
                className="rd-hist-primary-btn"
                disabled={printing}
                onClick={() => void handlePrintBill(bill)}
              >
                <Printer size={14} />
                <span>{printing ? 'Printing…' : isReprint ? 'Reprint Bill' : 'Print Bill'}</span>
              </button>
              {isAdmin && !isPreview && !bill.isVoided && (
                <button
                  type="button"
                  className="rd-hist-secondary-btn"
                  data-testid="hist-void-session-bill-btn"
                  onClick={() => {
                    setPrintFeedback(null);
                    setVoidPromptOpen((prev) => !prev);
                  }}
                >
                  Void Session Bill
                </button>
              )}
              {bill.isVoided && (
                <span className="rd-hist-status-text is-voided" data-testid="hist-session-bill-voided-badge">
                  VOIDED{bill.voidReason ? ` (${bill.voidReason})` : ''}
                </span>
              )}
            </div>
          )}
          {voidPromptOpen && bill && !bill.isVoided && isAdmin && !isPreview && (
            <div className="rd-hist-card" style={{ marginTop: 10 }} data-testid="hist-void-session-bill-panel">
              <p style={{ fontSize: 12, marginBottom: 8 }}>
                Voiding <strong>{bill.billNumber}</strong> preserves the bill audit log and removes it from active revenue.
              </p>
              <input
                type="text"
                className="input"
                placeholder="Reason to void session bill (min 3 chars)"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                data-testid="hist-void-session-bill-reason"
                style={{ width: '100%', marginBottom: 8 }}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="rd-hist-secondary-btn"
                  disabled={voidingBill}
                  onClick={() => {
                    setVoidPromptOpen(false);
                    setVoidReason('');
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="rd-hist-primary-btn"
                  disabled={voidingBill || voidReason.trim().length < 3}
                  data-testid="hist-void-session-bill-confirm"
                  onClick={async () => {
                    setVoidingBill(true);
                    setError(null);
                    try {
                      await voidSessionBill({
                        billId: bill.id,
                        reason: voidReason.trim(),
                      });
                      setVoidPromptOpen(false);
                      setVoidReason('');
                      await loadRecord();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : 'Unable to void session bill.');
                    } finally {
                      setVoidingBill(false);
                    }
                  }}
                >
                  {voidingBill ? 'Voiding…' : `Confirm Void ${bill.billNumber}`}
                </button>
              </div>
            </div>
          )}
          {!bill && record.sessionId && isAdmin && !isPreview && (
            <div className="rd-hist-hero-actions" style={{ marginTop: 8 }}>
              {!deleteSessionOpen ? (
                <button
                  type="button"
                  className="rd-hist-secondary-btn"
                  data-testid="hist-delete-unbilled-session-btn"
                  onClick={() => setDeleteSessionOpen(true)}
                >
                  Delete Unbilled Session
                </button>
              ) : (
                <div className="rd-hist-card" style={{ width: '100%' }} data-testid="hist-delete-unbilled-panel">
                  <input
                    type="text"
                    className="input"
                    placeholder="Reason for deleting unbilled session (min 3 chars)"
                    value={deleteSessionReason}
                    onChange={(e) => setDeleteSessionReason(e.target.value)}
                    data-testid="hist-delete-unbilled-reason"
                    style={{ width: '100%', marginBottom: 8 }}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="rd-hist-secondary-btn"
                      disabled={deletingSession}
                      onClick={() => {
                        setDeleteSessionOpen(false);
                        setDeleteSessionReason('');
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="rd-hist-primary-btn"
                      disabled={deletingSession || deleteSessionReason.trim().length < 3}
                      data-testid="hist-delete-unbilled-confirm"
                      onClick={async () => {
                        if (!record.sessionId) return;
                        setDeletingSession(true);
                        setError(null);
                        try {
                          await deleteUnbilledSessionApi({
                            sessionId: record.sessionId,
                            reason: deleteSessionReason.trim(),
                          });
                          onNavigate('history');
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to delete unbilled session.');
                        } finally {
                          setDeletingSession(false);
                        }
                      }}
                    >
                      {deletingSession ? 'Deleting…' : 'Confirm Delete Session'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {!bill && record.status === 'COMPLETED' && (fin.hasPendingFoodBill || fin.hasUnbilledFood) && !isPreview && (
            <div className="rd-hist-hero-actions">
              <button
                type="button"
                className="rd-hist-primary-btn"
                onClick={() => setRecoverySession(historyRecordToBillingSession(record))}
              >
                <Receipt size={14} />
                <span>{fin.hasPendingFoodBill ? 'Check Prices & Bill' : 'Create Final Bill'}</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {printFeedback && (
        <div className="rd-hist-inline-notice" role="status">
          {printFeedback}
        </div>
      )}

      {/* Structured 2-Column Detail Grid on Desktop, Clean Stacked Flow on Mobile */}
      <div className="rd-hist-detail-grid">
        <div className="rd-hist-detail-col">
          {/* 1. Session Overview */}
          <section className="rd-hist-detail-card" aria-labelledby="sec-session-overview">
            <h2 id="sec-session-overview" className="rd-hist-card-title">
              <Gamepad2 size={16} aria-hidden="true" />
              <span>Session Overview</span>
            </h2>
            <dl className="rd-hist-kv-list">
              <div className="rd-hist-kv-row">
                <dt>Session ID</dt>
                <dd className="rd-hist-mono">{record.sessionId || record.id}</dd>
              </div>
              {record.tokenDisplay && (
                <div className="rd-hist-kv-row">
                  <dt>Token</dt>
                  <dd className="rd-hist-mono">{record.tokenDisplay}</dd>
                </div>
              )}
              <div className="rd-hist-kv-row">
                <dt>Station &amp; Setup</dt>
                <dd>{record.stationName} · {record.setupTitle || record.platform}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Customer</dt>
                <dd>{record.customerName || 'Walk-in Guest'}</dd>
              </div>
              {record.customerPhone && (
                <div className="rd-hist-kv-row">
                  <dt>Phone</dt>
                  <dd className="rd-hist-mono">{record.customerPhone}</dd>
                </div>
              )}
              <div className="rd-hist-kv-row">
                <dt>Players</dt>
                <dd className="tabular-nums">
                  {record.playerCount}
                  {record.initialPlayerCount && record.initialPlayerCount !== record.playerCount
                    ? ` (started with ${record.initialPlayerCount})`
                    : ''}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Session Status</dt>
                <dd>{record.status === 'COMPLETED' ? 'Completed' : 'Cancelled'}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Business Date</dt>
                <dd className="tabular-nums">{businessDateKey}</dd>
              </div>
            </dl>
          </section>

          {/* 2. Timing */}
          <section className="rd-hist-detail-card" aria-labelledby="sec-session-timing">
            <h2 id="sec-session-timing" className="rd-hist-card-title">
              <Clock size={16} aria-hidden="true" />
              <span>Timing</span>
            </h2>
            <dl className="rd-hist-kv-list">
              <div className="rd-hist-kv-row">
                <dt>Actual Start</dt>
                <dd className="tabular-nums">{formatClockTime12(record.actualStartTime || record.startTime)}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>End Time</dt>
                <dd className="tabular-nums">
                  {record.status === 'CANCELLED'
                    ? 'Cancelled before end'
                    : formatClockTime12(record.finalEndTime || record.endTime)}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Total Duration</dt>
                <dd className="tabular-nums">
                  {bill?.actualDurationDisplay || formatDurationHumanFriendly(actualDurationMinutes)}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Timer Mode</dt>
                <dd>{record.mode === 'OPEN_TIMER' ? 'Open Timer' : 'Fixed Timer'}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Pause Duration</dt>
                <dd className="tabular-nums">
                  {fin.pauseMinutesTotal > 0 ? `${fin.pauseMinutesTotal} min` : 'None'}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Extensions</dt>
                <dd className="tabular-nums">
                  {fin.extensionCount > 0
                    ? `${fin.extensionCount} (+${fin.extensionMinutesTotal} min)`
                    : 'None'}
                </dd>
              </div>
            </dl>

            {record.transfers && record.transfers.length > 0 && (
              <div className="rd-hist-subblock">
                <h3>
                  <ArrowRightLeft size={14} aria-hidden="true" />
                  <span>Setup Transfers</span>
                </h3>
                {record.transfers.map((tx, idx) => (
                  <div key={tx.id || idx} className="rd-hist-transfer-row">
                    <span>{tx.fromStationName} → {tx.toStationName}</span>
                    <small>{tx.reason || 'Station changed'}</small>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="rd-hist-detail-col">
          {/* 3. Gaming Charges */}
          <section className="rd-hist-detail-card" aria-labelledby="sec-gaming-charges">
            <h2 id="sec-gaming-charges" className="rd-hist-card-title">
              <Receipt size={16} aria-hidden="true" />
              <span>Gaming Charges</span>
            </h2>
            <dl className="rd-hist-kv-list">
              <div className="rd-hist-kv-row">
                <dt>Gameplay Charge</dt>
                <dd className="rd-hist-mono rd-hist-strong">
                  {fin.baseGamingInr !== null ? formatCurrencyInr(fin.baseGamingInr) : 'Not recorded'}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Included Extensions</dt>
                <dd className="tabular-nums">
                  {fin.extensionMinutesTotal > 0
                    ? `+${fin.extensionMinutesTotal} min included in finalized gameplay`
                    : 'No extensions'}
                </dd>
              </div>
              {bill && (
                <div className="rd-hist-kv-row">
                  <dt>Receipt Print Status</dt>
                  <dd>
                    {bill.printStatus === 'PRINTED'
                      ? 'Printed'
                      : bill.printStatus === 'PRINT_FAILED'
                        ? 'Print Failed'
                        : 'Not Printed'}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {/* 4. Associated Food Orders */}
          <section className="rd-hist-detail-card" aria-labelledby="sec-linked-food">
            <h2 id="sec-linked-food" className="rd-hist-card-title">
              <UtensilsCrossed size={16} aria-hidden="true" />
              <span>Associated Food Orders</span>
            </h2>

            {foodOrder ? (
              <button
                type="button"
                className="rd-hist-linked-order-card"
                onClick={() => onNavigate('history-food-order-detail', foodOrder.orderId)}
              >
                <FoodOrderThumbnail
                  category={foodOrder.primaryCategory}
                  name={foodOrder.items[0]?.name}
                  size="md"
                />
                <div className="rd-hist-linked-order-copy">
                  <strong className="rd-hist-mono">{foodOrder.orderReference}</strong>
                  <span>
                    {foodOrder.itemCount} {foodOrder.itemCount === 1 ? 'item' : 'items'} · {foodOrder.statusLabel}
                  </span>
                  <small>
                    {foodOrder.items
                      .slice(0, 2)
                      .map((item) => `${item.quantity}× ${item.name}`)
                      .join(', ')}
                    {foodOrder.items.length > 2 ? ` +${foodOrder.items.length - 2} more` : ''}
                  </small>
                </div>
                <div className="rd-hist-linked-order-right">
                  <strong className="tabular-nums">
                    {foodOrder.foodSubtotalInr !== null
                      ? formatCurrencyInr(foodOrder.foodSubtotalInr)
                      : 'Pending'}
                  </strong>
                  <ChevronRight size={16} aria-hidden="true" />
                </div>
              </button>
            ) : (
              <p className="rd-hist-muted-copy">
                No food or beverage orders were attached to this gaming session.
              </p>
            )}
          </section>

          {/* 5. Final Billing Summary — Gaming and Session Food visibly separated */}
          <section className="rd-hist-detail-card is-billing-summary" aria-labelledby="sec-final-billing">
            <h2 id="sec-final-billing" className="rd-hist-card-title">
              <Receipt size={16} aria-hidden="true" />
              <span>Final Billing Summary</span>
            </h2>

            <dl className="rd-hist-billing-lines">
              <div className="rd-hist-billing-row">
                <dt>Gaming Charges</dt>
                <dd className="rd-hist-mono">
                  {fin.baseGamingInr !== null ? formatCurrencyInr(fin.baseGamingInr) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Session-Associated Food Charges</dt>
                <dd className="rd-hist-mono">
                  {fin.foodChargesInr !== null ? formatCurrencyInr(fin.foodChargesInr) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row is-total">
                <dt>Final Payable Amount</dt>
                <dd className="rd-hist-mono">
                  {fin.finalTotalInr !== null ? formatCurrencyInr(fin.finalTotalInr) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Amount Settled</dt>
                <dd className="rd-hist-mono">
                  {fin.settledAmountInr !== null ? formatCurrencyInr(fin.settledAmountInr) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Remaining Balance</dt>
                <dd className="rd-hist-mono">
                  {fin.remainingBalanceInr !== null ? formatCurrencyInr(fin.remainingBalanceInr) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Payment Status</dt>
                <dd className={`rd-hist-status-text is-${fin.paymentTone}`}>{fin.paymentStatusLabel}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      {recoverySession && (
        <EndConfirmModal
          session={recoverySession}
          onClose={() => setRecoverySession(null)}
          onSuccess={() => {
            setRecoverySession(null);
            void loadRecord();
          }}
          onFinalizedBill={(outcome) => {
            setRecoveryReceiptOutcome(outcome);
            void loadRecord();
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
          void loadRecord();
        }}
      />
    </div>
  );
}
