import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Printer, RefreshCw, Utensils } from 'lucide-react';
import {
  getPublicSetupName,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type SessionBill,
} from '@rd-dashboard/shared';
import { endSessionApi } from '../../services/api.ts';
import {
  attemptAutoPrintSessionBill,
  closeSessionPendingFoodPricing,
  fetchSessionConsolidatedFood,
  finalizeSessionBill,
  type SessionBillPrintOutcome,
} from '../../services/sessionBillingApi.ts';
import {
  calculateAuthoritativePlayedSeconds,
  calculateSessionFinalBillPreview,
  formatSessionPlayedDuration,
  parseSessionGameplayAmountInput,
} from '../../utils/sessionBilling.ts';
import { SessionBillReceiptModal } from './SessionBillReceiptModal.tsx';
import '../../styles/session-billing.css';

interface EndConfirmModalProps {
  session: GameSession | null;
  now?: number;
  onClose: () => void;
  onSuccess: () => void;
  onFinalizedBill?: (outcome: { bill: SessionBill; errorMessage?: string | null }) => void;
}

export function EndConfirmModal({
  session,
  now = Date.now(),
  onClose,
  onSuccess,
  onFinalizedBill,
}: EndConfirmModalProps) {
  const [isCheckingFood, setIsCheckingFood] = useState<boolean>(true);
  const [foodLoadError, setFoodLoadError] = useState<string | null>(null);
  const [foodSummary, setFoodSummary] = useState<ConsolidatedSessionFoodSummary | null>(null);
  const [gameplayInput, setGameplayInput] = useState<string>('');
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingMutation, setPendingMutation] = useState<{ signature: string; mutationId: string } | null>(null);
  const [fallbackReceiptOutcome, setFallbackReceiptOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);

  const sessionId = session?.id ?? null;

  const loadConsolidatedFood = useCallback(async (targetId: string) => {
    setIsCheckingFood(true);
    setFoodLoadError(null);
    try {
      const summary = await fetchSessionConsolidatedFood(targetId);
      setFoodSummary(summary);
    } catch (err: any) {
      setFoodLoadError(err?.message || 'Unable to verify session and booking food orders.');
      setFoodSummary(null);
    } finally {
      setIsCheckingFood(false);
    }
  }, []);

  useEffect(() => {
    if (!sessionId) {
      setFoodSummary(null);
      setGameplayInput(
      session?.pendingFoodBill
        ? String(session.pendingFoodBill.gameplayAmountInr)
        : '',
    );
      setHasAttemptedSubmit(false);
      setError(null);
      setFoodLoadError(null);
      setPendingMutation(null);
      setFallbackReceiptOutcome(null);
      return;
    }
    setGameplayInput(
      session?.pendingFoodBill
        ? String(session.pendingFoodBill.gameplayAmountInr)
        : '',
    );
    setHasAttemptedSubmit(false);
    setError(null);
    setPendingMutation(null);
    setFallbackReceiptOutcome(null);
    void loadConsolidatedFood(sessionId);
  }, [sessionId, loadConsolidatedFood]);

  const parsedGameplay = useMemo(
    () => parseSessionGameplayAmountInput(gameplayInput),
    [gameplayInput],
  );

  if (fallbackReceiptOutcome) {
    return (
      <SessionBillReceiptModal
        bill={fallbackReceiptOutcome.bill}
        mode="POST_CLOSE"
        initialNotice={fallbackReceiptOutcome.errorMessage}
        onClose={() => {
          setFallbackReceiptOutcome(null);
          onSuccess();
          onClose();
        }}
      />
    );
  }

  if (!session) return null;

  const setupDisplayName = getPublicSetupName(session.stationId, session.stationName);
  const netPlayedSec = calculateAuthoritativePlayedSeconds(session, now);
  const playedDisplayHuman = formatSessionPlayedDuration(netPlayedSec);

  const formatDigits = (totalSec: number) => {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleStandardEnd = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await endSessionApi(session.id);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to end session');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFinalizeWithFood = async () => {
    if (isSubmitting || !foodSummary) return;
    setHasAttemptedSubmit(true);
    setError(null);

    const preview = calculateSessionFinalBillPreview(foodSummary, gameplayInput);
    if (!preview.valid) {
      setError(preview.error);
      return;
    }

    const signature = `${session.id}:${session.version ?? 0}:${preview.gameplayAmountInr}:${foodSummary.foodSubtotalInr}`;
    const mutationId =
      pendingMutation && pendingMutation.signature === signature
        ? pendingMutation.mutationId
        : `sbf_${session.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (!pendingMutation || pendingMutation.signature !== signature) {
      setPendingMutation({ signature, mutationId });
    }

    setIsSubmitting(true);
    try {
      const finalized = await finalizeSessionBill({
        sessionId: session.id,
        expectedVersion: session.version,
        gameplayAmountInr: preview.gameplayAmountInr,
        mutationId,
      });

      setPendingMutation(null);

      let printOutcome: SessionBillPrintOutcome | null = null;
      try {
        printOutcome = await attemptAutoPrintSessionBill(finalized.bill);
      } catch {
        printOutcome = null;
      }

      const finalBill = printOutcome?.bill ?? finalized.bill;
      const notice =
        printOutcome && printOutcome.printStatus !== 'PRINTED'
          ? printOutcome.errorMessage
          : null;

      if (onFinalizedBill) {
        onFinalizedBill({ bill: finalBill, errorMessage: notice });
        onSuccess();
        onClose();
      } else {
        setFallbackReceiptOutcome({ bill: finalBill, errorMessage: notice });
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to finalize bill and end session.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClosePendingPrice = async () => {
    if (isSubmitting || !foodSummary) return;
    setHasAttemptedSubmit(true);
    setError(null);

    if (!parsedGameplay.valid) {
      setError(parsedGameplay.error);
      return;
    }

    const signature = `pending:${session.id}:${session.version ?? 0}:${parsedGameplay.amountInr}`;
    const mutationId =
      pendingMutation && pendingMutation.signature === signature
        ? pendingMutation.mutationId
        : `sbpend_${session.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (!pendingMutation || pendingMutation.signature !== signature) {
      setPendingMutation({ signature, mutationId });
    }

    setIsSubmitting(true);
    try {
      await closeSessionPendingFoodPricing({
        sessionId: session.id,
        expectedVersion: session.version,
        gameplayAmountInr: parsedGameplay.amountInr,
        mutationId,
      });
      setPendingMutation(null);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to close session into pending price approval state.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasFood = Boolean(foodSummary?.hasFood);
  const isPostCloseRecovery = session.status === 'completed';
  const billPreview = foodSummary && hasFood ? calculateSessionFinalBillPreview(foodSummary, gameplayInput) : null;

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div
        className={`apple-sheet ${hasFood ? 'session-final-bill-sheet' : ''}`}
        style={hasFood ? undefined : { maxWidth: '440px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ textAlign: 'center', padding: '1rem 1.25rem 0.5rem', flexShrink: 0 }}>
          <div
            style={{
              background: hasFood ? 'rgba(159, 181, 201, 0.14)' : 'rgba(209, 123, 118, 0.15)',
              color: hasFood ? 'var(--accent-cyan)' : 'var(--accent-rose)',
              width: '48px',
              height: '48px',
              borderRadius: '50%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '0.65rem',
            }}
          >
            {hasFood ? <Utensils size={22} /> : <AlertTriangle size={24} />}
          </div>
          <h3 style={{ fontSize: '1.18rem', fontWeight: 800, marginBottom: '0.3rem' }}>
            {isPostCloseRecovery && hasFood
              ? 'FINALIZE SESSION BILL'
              : hasFood
                ? 'END SESSION & FINAL BILL'
                : 'END SESSION?'}
          </h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', margin: 0 }}>
            {isPostCloseRecovery && hasFood
              ? `Session on ${setupDisplayName} closed automatically with unbilled food. Enter gameplay amount to issue the final bill.`
              : hasFood
                ? `Review consolidated food, enter gameplay amount, and close ${setupDisplayName}.`
                : `Free up ${setupDisplayName} for upcoming bookings.`}
          </p>
        </div>

        <div className="apple-sheet-body" style={{ overflowY: 'auto', flex: 1 }}>
          {isCheckingFood ? (
            <div style={{ padding: '1.25rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.86rem' }}>
              Checking booking and session food items...
            </div>
          ) : foodLoadError ? (
            <div style={{ padding: '0.75rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div className="apple-error-banner" role="alert">
                <AlertTriangle size={16} />
                <span>{foodLoadError}</span>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: '44px' }}
                onClick={() => void loadConsolidatedFood(session.id)}
              >
                <RefreshCw size={15} />
                <span>Retry Food Check</span>
              </button>
            </div>
          ) : !hasFood ? (
            <>
              {foodSummary?.bookingFoodAlreadyClaimedByBillNumber && (
                <div className="session-food-notice-banner" style={{ margin: '0.4rem 1.25rem 0.65rem' }}>
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>
                    Group booking food was already finalized on Session Bill{' '}
                    <strong>{foodSummary.bookingFoodAlreadyClaimedByBillNumber}</strong>.
                  </span>
                </div>
              )}

              {/* Preserved Original Operational Session Summary (Zero Food Case) */}
              <div className="booking-summary-card" style={{ margin: '0.5rem 1.25rem' }}>
                <div className="summary-card-row">
                  <span className="summary-card-label">Customer / Group:</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="summary-card-value">{session.customerName}</span>
                    {session.tokenDisplay && (
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          letterSpacing: '0.04em',
                          color: '#38bdf8',
                          background: 'rgba(56, 189, 248, 0.12)',
                          border: '1px solid rgba(56, 189, 248, 0.25)',
                          padding: '1px 6px',
                          borderRadius: '4px',
                        }}
                      >
                        {session.tokenDisplay}
                      </span>
                    )}
                  </div>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Station:</span>
                  <span className="summary-card-value">{setupDisplayName}</span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Players:</span>
                  <span className="summary-card-value">{session.playerCount} Players</span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Started:</span>
                  <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatTime(session.actualStartTime || session.startTime)}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Current Time:</span>
                  <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatTime(new Date(now).toISOString())}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Active Time Played:</span>
                  <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                    {formatDigits(netPlayedSec)}
                  </span>
                </div>
                {session.totalPauseSeconds > 0 && (
                  <div className="summary-card-row">
                    <span className="summary-card-label">Total Paused Time:</span>
                    <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-amber)' }}>
                      {formatDigits(session.totalPauseSeconds)}
                    </span>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ padding: '0.4rem 1.25rem 0.75rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              {/* Session Details */}
              <div className="booking-summary-card">
                <div className="summary-card-row">
                  <span className="summary-card-label">Token / Setup:</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {session.tokenDisplay && <span className="session-source-chip">{session.tokenDisplay}</span>}
                    <span className="summary-card-value">{setupDisplayName} ({session.playerCount}P)</span>
                  </div>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Customer:</span>
                  <span className="summary-card-value">{session.customerName || 'Walk-in Guest'}</span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Actual Playing Duration:</span>
                  <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                    {playedDisplayHuman} ({formatDigits(netPlayedSec)})
                  </span>
                </div>
                {session.totalPauseSeconds > 0 && (
                  <div className="summary-card-row">
                    <span className="summary-card-label">Paused Deducted:</span>
                    <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-amber)' }}>
                      {formatDigits(session.totalPauseSeconds)}
                    </span>
                  </div>
                )}
              </div>

              {/* Consolidated Food Table */}
              <div>
                <div className="session-food-context-label" style={{ marginBottom: '0.35rem' }}>
                  Consolidated Food Order
                </div>
                <table className="session-final-food-table">
                  <thead>
                    <tr>
                      <th>Food Item</th>
                      <th className="num">Qty</th>
                      <th className="num">Price</th>
                      <th className="num">Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {foodSummary!.lines.map((line) => (
                      <tr key={line.foodItemId}>
                        <td>
                          <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                            {line.foodName}
                            {line.itemType === 'ADD_ON' && (
                              <span className="pos-addon-badge" style={{ marginLeft: '0.35rem' }}>Add-on</span>
                            )}
                          </div>
                          {line.categoryName && (
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              {line.categoryName}
                            </div>
                          )}
                          {(line.bookingQuantity > 0 || line.sessionQuantity > 0) && (
                            <span className="session-source-chip">
                              {line.bookingQuantity > 0 ? `Booking: ${line.bookingQuantity}` : ''}
                              {line.bookingQuantity > 0 && line.sessionQuantity > 0 ? ' + ' : ''}
                              {line.sessionQuantity > 0 ? `Session: ${line.sessionQuantity}` : ''}
                            </span>
                          )}
                        </td>
                        <td className="num">{line.quantity}</td>
                        <td className="num">
                          {line.isPriceConfigured && line.unitPriceInr !== null ? (
                            `₹${line.unitPriceInr}`
                          ) : (
                            <span className="session-food-price-pending">Price not configured</span>
                          )}
                        </td>
                        <td className="num">
                          {line.lineTotalInr !== null ? <strong>₹{line.lineTotalInr}</strong> : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {!foodSummary!.canFinalize && (
                <div className="session-food-notice-banner" role="alert">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <div>
                    <strong>Final billing pending price approval: </strong>
                    <span>{foodSummary!.blockingIssues.join(' ')} </span>
                    {!isPostCloseRecovery && (
                      <span>
                        Enter the gameplay amount below to close this setup without losing preserved food items. The final Session Bill can be issued from History once prices are configured.
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Manual Gameplay Amount Input */}
              <div className="session-gameplay-box">
                <label
                  htmlFor="input-session-gameplay-amount"
                  className="session-food-context-label"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Manual Gameplay Amount (₹ INR) *
                </label>
                <div className="session-gameplay-input-wrap">
                  <span>₹</span>
                  <input
                    id="input-session-gameplay-amount"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    className="session-gameplay-input"
                    placeholder="Enter gameplay amount"
                    value={gameplayInput}
                    disabled={isSubmitting || (isPostCloseRecovery && !foodSummary!.canFinalize)}
                    onChange={(e) => {
                      setGameplayInput(e.target.value);
                      setError(null);
                      setPendingMutation(null);
                    }}
                  />
                </div>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                  Duration is for reference only and never auto-calculates gameplay rate. Enter 0 explicitly if zero gameplay charge applies.
                </span>
                {(!parsedGameplay.valid && (gameplayInput.trim() !== '' || hasAttemptedSubmit)) && (
                  <span style={{ fontSize: '0.76rem', color: 'var(--accent-red)', fontWeight: 700 }}>
                    {parsedGameplay.error}
                  </span>
                )}
              </div>

              {/* Totals Preview */}
              <div className="session-final-total-card">
                <div className="session-final-total-row">
                  <span>Food Subtotal</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{foodSummary!.foodSubtotalInr}</strong>
                </div>
                <div className="session-final-total-row">
                  <span>Gameplay Amount</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>
                    {parsedGameplay.valid ? `₹${parsedGameplay.amountInr}` : 'Enter amount'}
                  </strong>
                </div>
                <div className="session-final-total-row is-grand">
                  <span>FINAL TOTAL</span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                    {billPreview?.valid ? `₹${billPreview.finalTotalInr}` : '—'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                <Printer size={14} />
                <span>
                  {isPostCloseRecovery
                    ? 'Creates an immutable Session Bill (SB-) for this completed session & checks connected thermal printer automatically.'
                    : 'Creates an immutable Session Bill (SB-) & checks connected thermal printer automatically on close.'}
                </span>
              </div>
            </div>
          )}

          {error && (
            <div className="apple-error-banner" role="alert" style={{ margin: '0.65rem 1.25rem' }}>
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="apple-sheet-actions" style={{ padding: '0.65rem 1.25rem 1.15rem', marginTop: '0.25rem', flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, minHeight: '44px' }}
            onClick={onClose}
            disabled={isSubmitting}
          >
            CANCEL
          </button>
          {!isCheckingFood && !foodLoadError && (!isPostCloseRecovery || hasFood) && (
            <button
              id="btn-confirm-end-submit"
              type="button"
              className="btn btn-action-danger"
              style={{ flex: 1, minHeight: '44px' }}
              onClick={
                hasFood
                  ? (foodSummary?.canFinalize ? handleFinalizeWithFood : handleClosePendingPrice)
                  : handleStandardEnd
              }
              disabled={
                isSubmitting ||
                (hasFood && (!parsedGameplay.valid || (isPostCloseRecovery && !foodSummary?.canFinalize)))
              }
            >
              {isSubmitting
                ? (isPostCloseRecovery ? 'Finalizing...' : 'Ending...')
                : isPostCloseRecovery
                  ? 'CREATE FINAL BILL'
                  : hasFood && !foodSummary?.canFinalize
                    ? 'CLOSE (PENDING PRICE APPROVAL)'
                    : 'END SESSION'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
