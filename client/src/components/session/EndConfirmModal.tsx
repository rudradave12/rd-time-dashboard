import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Printer, RefreshCw, Save, Utensils } from 'lucide-react';
import {
  getPublicSetupName,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type SessionBill,
} from '@rd-dashboard/shared';
import {
  attemptAutoPrintSessionBill,
  closeSessionPendingFoodPricing,
  fetchSessionConsolidatedFood,
  finalizeSessionBill,
  saveSessionBillingDraft,
  type SessionBillPrintOutcome,
} from '../../services/sessionBillingApi.ts';
import {
  calculateAuthoritativePlayedSeconds,
  calculateSessionFinalBillPreview,
  calculateTotalAmountInr,
  formatSessionPlayedDuration,
  parseGameChargeDraftInput,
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
  onOpenFoodItems?: (session: GameSession) => void;
}

export function EndConfirmModal({
  session,
  now = Date.now(),
  onClose,
  onSuccess,
  onFinalizedBill,
  onOpenFoodItems,
}: EndConfirmModalProps) {
  const [isCheckingBilling, setIsCheckingBilling] = useState<boolean>(true);
  const [billingLoadError, setBillingLoadError] = useState<string | null>(null);
  const [foodSummary, setFoodSummary] = useState<ConsolidatedSessionFoodSummary | null>(null);
  const [gameplayInput, setGameplayInput] = useState<string>('');
  const [hasTypedInput, setHasTypedInput] = useState<boolean>(false);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState<boolean>(false);
  const [isSavingDraft, setIsSavingDraft] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingSaveMutation, setPendingSaveMutation] = useState<{ signature: string; mutationId: string } | null>(null);
  const [pendingMutation, setPendingMutation] = useState<{ signature: string; mutationId: string } | null>(null);
  const [fallbackReceiptOutcome, setFallbackReceiptOutcome] = useState<{
    bill: SessionBill;
    errorMessage?: string | null;
  } | null>(null);

  const sessionId = session?.id ?? null;

  const loadConsolidatedBilling = useCallback(async (targetId: string, preserveInput = false) => {
    setIsCheckingBilling(true);
    setBillingLoadError(null);
    try {
      const summary = await fetchSessionConsolidatedFood(targetId);
      setFoodSummary(summary);
      if (!preserveInput && summary.gameChargeInr !== null && summary.gameChargeInr !== undefined) {
        setGameplayInput(String(summary.gameChargeInr));
      }
    } catch (err: any) {
      setBillingLoadError(err?.message || 'Unable to verify session food and billing draft.');
      setFoodSummary(null);
    } finally {
      setIsCheckingBilling(false);
    }
  }, []);

  useEffect(() => {
    const initialCharge =
      session?.pendingFoodBill?.gameplayAmountInr
      ?? session?.billingDraft?.gameChargeInr
      ?? null;
    if (!sessionId) {
      setFoodSummary(null);
      setGameplayInput(initialCharge !== null && initialCharge !== undefined ? String(initialCharge) : '');
      setHasTypedInput(false);
      setHasAttemptedSubmit(false);
      setDraftNotice(null);
      setError(null);
      setBillingLoadError(null);
      setPendingSaveMutation(null);
      setPendingMutation(null);
      setFallbackReceiptOutcome(null);
      return;
    }
    setGameplayInput(initialCharge !== null && initialCharge !== undefined ? String(initialCharge) : '');
    setHasTypedInput(false);
    setHasAttemptedSubmit(false);
    setDraftNotice(null);
    setError(null);
    setPendingSaveMutation(null);
    setPendingMutation(null);
    setFallbackReceiptOutcome(null);
    void loadConsolidatedBilling(sessionId, initialCharge !== null && initialCharge !== undefined);
  }, [sessionId, loadConsolidatedBilling]);

  const parsedDraftCharge = useMemo(
    () => parseGameChargeDraftInput(gameplayInput),
    [gameplayInput],
  );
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
  const isPostCloseRecovery = session.status === 'completed';
  const hasFood = Boolean(foodSummary?.hasFood);
  const billPreview = foodSummary ? calculateSessionFinalBillPreview(foodSummary, gameplayInput) : null;
  const foodSubtotalInr = foodSummary?.foodSubtotalInr ?? 0;
  const liveTotalAmountInr = parsedGameplay.valid
    ? calculateTotalAmountInr(parsedGameplay.amountInr, foodSubtotalInr)
    : calculateTotalAmountInr(0, foodSubtotalInr);

  const formatDigits = (totalSec: number) => {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleSaveDraft = async () => {
    if (isSavingDraft || isSubmitting || isPostCloseRecovery) return;
    setError(null);
    setDraftNotice(null);

    if (!parsedDraftCharge.valid) {
      setError(parsedDraftCharge.error);
      return;
    }

    const signature = `draft:${session.id}:${session.version ?? 0}:${parsedDraftCharge.amountInr ?? 'null'}`;
    const mutationId =
      pendingSaveMutation && pendingSaveMutation.signature === signature
        ? pendingSaveMutation.mutationId
        : `sbd_${session.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (!pendingSaveMutation || pendingSaveMutation.signature !== signature) {
      setPendingSaveMutation({ signature, mutationId });
    }

    setIsSavingDraft(true);
    try {
      const saved = await saveSessionBillingDraft({
        sessionId: session.id,
        expectedVersion: session.version,
        gameChargeInr: parsedDraftCharge.amountInr,
        mutationId,
      });
      setPendingSaveMutation(null);
      setFoodSummary(saved.consolidatedFood);
      setHasTypedInput(false);
      setDraftNotice(
        saved.draft.gameChargeInr !== null
          ? `Saved Game Charge ₹${saved.draft.gameChargeInr}. Session remains running.`
          : 'Cleared draft Game Charge. Session remains running.',
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to save Game Charge draft.');
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handleSaveAndEndSession = async () => {
    if (isSubmitting || isSavingDraft || !foodSummary) return;
    setHasAttemptedSubmit(true);
    setError(null);
    setDraftNotice(null);

    const preview = calculateSessionFinalBillPreview(foodSummary, gameplayInput);
    if (!preview.valid) {
      setError(preview.error);
      return;
    }

    const signature = `${session.id}:${session.version ?? 0}:${preview.gameChargeInr}:${foodSummary.foodSubtotalInr}`;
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
        gameChargeInr: preview.gameChargeInr,
        gameplayAmountInr: preview.gameChargeInr,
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
    if (isSubmitting || isSavingDraft || !foodSummary) return;
    setHasAttemptedSubmit(true);
    setError(null);
    setDraftNotice(null);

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

  const busy = isSubmitting || isSavingDraft;

  return createPortal(
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div
        className="apple-sheet session-final-bill-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ textAlign: 'center', padding: '1rem 1.25rem 0.5rem', flexShrink: 0 }}>
          <div
            style={{
              background: 'rgba(159, 181, 201, 0.14)',
              color: 'var(--accent-cyan)',
              width: '48px',
              height: '48px',
              borderRadius: '50%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '0.65rem',
            }}
          >
            <Utensils size={22} />
          </div>
          <h3 style={{ fontSize: '1.18rem', fontWeight: 800, marginBottom: '0.3rem' }}>
            {isPostCloseRecovery
              ? 'FINALIZE SESSION BILL'
              : 'SESSION BILLING & COMPLETION'}
          </h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem', margin: 0 }}>
            {isPostCloseRecovery
              ? `Session on ${setupDisplayName} closed with unbilled food. Enter Game Charge to issue the final bill.`
              : `Enter Game Charge and review consolidated Food Items for ${setupDisplayName}.`}
          </p>
        </div>

        <div className="apple-sheet-body" style={{ overflowY: 'auto', flex: 1 }}>
          {isCheckingBilling ? (
            <div style={{ padding: '1.25rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.86rem' }}>
              Loading session billing draft and food items...
            </div>
          ) : billingLoadError ? (
            <div style={{ padding: '0.75rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div className="apple-error-banner" role="alert">
                <AlertTriangle size={16} />
                <span>{billingLoadError}</span>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ minHeight: '44px' }}
                onClick={() => void loadConsolidatedBilling(session.id, hasTypedInput)}
              >
                <RefreshCw size={15} />
                <span>Retry Billing Check</span>
              </button>
            </div>
          ) : (
            <div style={{ padding: '0.4rem 1.25rem 0.75rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              {foodSummary?.bookingFoodAlreadyClaimedByBillNumber && (
                <div className="session-food-notice-banner">
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>
                    Group booking food was already finalized on Session Bill{' '}
                    <strong>{foodSummary.bookingFoodAlreadyClaimedByBillNumber}</strong>.
                  </span>
                </div>
              )}

              {/* Session Context Summary */}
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
                  <span className="summary-card-label">Started / Now:</span>
                  <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatTime(session.actualStartTime || session.startTime)} → {formatTime(new Date(now).toISOString())}
                  </span>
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

              {/* A. Game Charge */}
              <div className="session-gameplay-box">
                <label
                  htmlFor="input-session-gameplay-amount"
                  className="session-food-context-label"
                  style={{ color: 'var(--text-primary)' }}
                >
                  Game Charge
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
                    placeholder="Enter Game Charge (INR)"
                    value={gameplayInput}
                    disabled={busy || (isPostCloseRecovery && !foodSummary?.canFinalize)}
                    onChange={(e) => {
                      setGameplayInput(e.target.value);
                      setHasTypedInput(true);
                      setError(null);
                      setDraftNotice(null);
                      setPendingSaveMutation(null);
                      setPendingMutation(null);
                    }}
                  />
                </div>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                  Enter whole-rupee INR Game Charge (0 allowed explicitly). Click Save to store draft without ending.
                </span>
                {(!parsedGameplay.valid && (gameplayInput.trim() !== '' || hasAttemptedSubmit)) && (
                  <span style={{ fontSize: '0.76rem', color: 'var(--accent-red)', fontWeight: 700 }}>
                    {parsedGameplay.error}
                  </span>
                )}
              </div>

              {/* B. Food Items */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', gap: '0.5rem' }}>
                  <div className="session-food-context-label">Food Items</div>
                  {!isPostCloseRecovery && onOpenFoodItems && (
                    <button
                      type="button"
                      className="btn btn-secondary compact"
                      style={{ minHeight: '30px', fontSize: '0.72rem' }}
                      onClick={() => {
                        onClose();
                        onOpenFoodItems(session);
                      }}
                    >
                      <Utensils size={12} />
                      <span>Edit Food Items</span>
                    </button>
                  )}
                </div>
                {hasFood && foodSummary ? (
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
                      {foodSummary.lines.map((line) => (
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
                ) : (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.45rem 0' }}>
                    No food items attached (Game Charge only bill).
                  </div>
                )}
              </div>

              {foodSummary && !foodSummary.canFinalize && (
                <div className="session-food-notice-banner" role="alert">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <div>
                    <strong>Final billing pending price approval: </strong>
                    <span>{foodSummary.blockingIssues.join(' ')} </span>
                    {!isPostCloseRecovery && (
                      <span>
                        Enter Game Charge below to close this setup without losing preserved food items. The final Session Bill can be issued from History once prices are configured.
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* C. Total Amount = Game Charge + Food Subtotal */}
              <div className="session-final-total-card">
                <div className="session-final-total-row">
                  <span>Game Charge</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>
                    {parsedGameplay.valid ? `₹${parsedGameplay.amountInr}` : 'Enter amount'}
                  </strong>
                </div>
                <div className="session-final-total-row">
                  <span>Food Subtotal</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>₹{foodSubtotalInr}</strong>
                </div>
                <div className="session-final-total-row is-grand">
                  <span>Total Amount</span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                    {billPreview?.valid
                      ? `₹${billPreview.finalTotalInr}`
                      : parsedGameplay.valid
                        ? `₹${liveTotalAmountInr}`
                        : '—'}
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                <Printer size={14} />
                <span>
                  {isPostCloseRecovery
                    ? 'Creates an immutable Session Bill (SB-) for this completed session & checks connected thermal printer automatically.'
                    : 'Only Save & End Session finalizes the Session Bill (SB-) & enables receipt printing.'}
                </span>
              </div>
            </div>
          )}

          {draftNotice && (
            <div className="session-food-success-banner" role="status" style={{ margin: '0.65rem 1.25rem' }}>
              <CheckCircle2 size={16} />
              <span>{draftNotice}</span>
            </div>
          )}

          {error && (
            <div className="apple-error-banner" role="alert" style={{ margin: '0.65rem 1.25rem' }}>
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="apple-sheet-actions" style={{ padding: '0.65rem 1.25rem 1.15rem', marginTop: '0.25rem', flexShrink: 0, gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: '1 1 90px', minHeight: '44px' }}
            onClick={onClose}
            disabled={busy}
          >
            CANCEL
          </button>

          {!isCheckingBilling && !billingLoadError && !isPostCloseRecovery && (
            <button
              id="btn-modal-save-draft"
              type="button"
              className="btn btn-action-primary"
              style={{ flex: '1 1 110px', minHeight: '44px' }}
              onClick={handleSaveDraft}
              disabled={busy || !parsedDraftCharge.valid}
            >
              <Save size={15} />
              <span>{isSavingDraft ? 'Saving...' : 'Save'}</span>
            </button>
          )}

          {!isCheckingBilling && !billingLoadError && (
            <button
              id="btn-confirm-end-submit"
              type="button"
              className="btn btn-action-danger"
              style={{ flex: '1.4 1 160px', minHeight: '44px' }}
              onClick={
                isPostCloseRecovery
                  ? handleSaveAndEndSession
                  : foodSummary?.canFinalize === false
                    ? handleClosePendingPrice
                    : handleSaveAndEndSession
              }
              disabled={
                busy ||
                !parsedGameplay.valid ||
                (isPostCloseRecovery && !foodSummary?.canFinalize)
              }
            >
              {isSubmitting
                ? (isPostCloseRecovery ? 'Finalizing...' : 'Finalizing & Ending...')
                : isPostCloseRecovery
                  ? 'CREATE FINAL BILL'
                  : foodSummary && !foodSummary.canFinalize
                    ? 'CLOSE (PENDING PRICE APPROVAL)'
                    : 'Save & End Session'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
