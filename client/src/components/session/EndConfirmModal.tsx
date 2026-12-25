import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Printer,
  RefreshCw,
  Save,
  Utensils,
} from 'lucide-react';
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
import {
  buildPreviewSessionBill,
  DEFAULT_SESSION_RECEIPT_THEME,
  SESSION_RECEIPT_THEMES,
  type SessionReceiptThemeId,
} from '../../utils/sessionReceiptFormatter.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import { ReceiptThemePicker } from './ReceiptThemePicker.tsx';
import '../../styles/session-billing.css';
import '../../styles/session-flows-stitch.css';

export interface FinalizedBillOutcome {
  bill: SessionBill;
  errorMessage?: string | null;
  theme?: SessionReceiptThemeId;
  printStatus?: SessionBill['printStatus'];
}

interface EndConfirmModalProps {
  session: GameSession | null;
  now?: number;
  onClose: () => void;
  onSuccess: () => void;
  onFinalizedBill?: (outcome: FinalizedBillOutcome) => void;
  onOpenFoodItems?: (session: GameSession) => void;
  /** Optional preview hooks so /prototype exercises the exact production component. */
  previewConsolidatedFood?: ConsolidatedSessionFoodSummary;
  onPreviewFinalize?: (input: {
    gameChargeInr: number;
    theme: SessionReceiptThemeId;
  }) => FinalizedBillOutcome;
}

function formatPausedCompact(seconds: number): string {
  const mins = Math.floor(Math.max(0, seconds) / 60);
  if (mins <= 0) return '';
  if (mins < 60) return `${String(mins).padStart(2, '0')}m paused`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${m}m paused`;
}

export function EndConfirmModal({
  session,
  now = Date.now(),
  onClose,
  onSuccess,
  onFinalizedBill,
  onOpenFoodItems,
  previewConsolidatedFood,
  onPreviewFinalize,
}: EndConfirmModalProps) {
  const isPreview = previewConsolidatedFood !== undefined || Boolean(onPreviewFinalize);
  const [isCheckingBilling, setIsCheckingBilling] = useState<boolean>(!isPreview);
  const [billingLoadError, setBillingLoadError] = useState<string | null>(null);
  const [foodSummary, setFoodSummary] = useState<ConsolidatedSessionFoodSummary | null>(
    previewConsolidatedFood ?? null,
  );
  const [gameplayInput, setGameplayInput] = useState<string>('');
  const [selectedTheme, setSelectedTheme] = useState<SessionReceiptThemeId>(
    DEFAULT_SESSION_RECEIPT_THEME,
  );
  const [hasTypedInput, setHasTypedInput] = useState<boolean>(false);
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState<boolean>(false);
  const [isSavingDraft, setIsSavingDraft] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingSaveMutation, setPendingSaveMutation] = useState<{
    signature: string;
    mutationId: string;
  } | null>(null);
  const [pendingMutation, setPendingMutation] = useState<{
    signature: string;
    mutationId: string;
  } | null>(null);

  useModalScrollLock(Boolean(session));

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
      ?? previewConsolidatedFood?.gameChargeInr
      ?? null;
    if (!sessionId) {
      setFoodSummary(null);
      setGameplayInput('');
      setHasTypedInput(false);
      setHasAttemptedSubmit(false);
      setDraftNotice(null);
      setError(null);
      setBillingLoadError(null);
      setPendingSaveMutation(null);
      setPendingMutation(null);
      return;
    }
    setGameplayInput(
      initialCharge !== null && initialCharge !== undefined ? String(initialCharge) : '',
    );
    setHasTypedInput(false);
    setHasAttemptedSubmit(false);
    setDraftNotice(null);
    setError(null);
    setBillingLoadError(null);
    setPendingSaveMutation(null);
    setPendingMutation(null);
    setSelectedTheme(DEFAULT_SESSION_RECEIPT_THEME);

    if (isPreview) {
      setFoodSummary(previewConsolidatedFood ?? null);
      setIsCheckingBilling(false);
      return;
    }

    void loadConsolidatedBilling(sessionId, initialCharge !== null && initialCharge !== undefined);
    // Reset only when opening/switching a session — never on parent timer ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const parsedDraftCharge = useMemo(
    () => parseGameChargeDraftInput(gameplayInput),
    [gameplayInput],
  );
  const parsedGameplay = useMemo(
    () => parseSessionGameplayAmountInput(gameplayInput),
    [gameplayInput],
  );

  const setupDisplayName = session ? getPublicSetupName(session.stationId, session.stationName) : '';
  const netPlayedSec = session ? calculateAuthoritativePlayedSeconds(session, now) : 0;
  const playedDisplayHuman = formatSessionPlayedDuration(netPlayedSec);
  const foodSubtotalInr = foodSummary?.foodSubtotalInr ?? 0;

  const previewBill = useMemo(() => {
    if (!session) return null;
    return buildPreviewSessionBill({
      sessionId: session.id,
      stationId: session.stationId,
      setupName: setupDisplayName,
      setupTitle: session.setupTitle,
      platform: session.platform,
      playerCount: session.playerCount,
      customerName: session.customerName,
      customerPhone: session.customerPhone,
      tokenDisplay: session.tokenDisplay,
      actualPlayedSeconds: netPlayedSec,
      actualDurationDisplay: playedDisplayHuman,
      totalPauseSeconds: session.totalPauseSeconds || 0,
      gameplayAmountInr: parsedGameplay.valid ? parsedGameplay.amountInr : 0,
      foodSubtotalInr,
      createdAtIso: new Date(now).toISOString(),
      items: (foodSummary?.lines ?? []).map((line) => ({
        foodItemId: line.foodItemId,
        foodName: line.foodName,
        categoryLabel: line.categoryName,
        itemType: line.itemType,
        unitPriceInr: line.unitPriceInr ?? 0,
        bookingQuantity: line.bookingQuantity,
        sessionQuantity: line.sessionQuantity,
        quantity: line.quantity,
        lineTotalInr: line.lineTotalInr ?? 0,
      })),
    });
  }, [session, setupDisplayName, netPlayedSec, playedDisplayHuman, parsedGameplay, foodSubtotalInr, foodSummary, now]);

  if (!session) return null;

  const isPostCloseRecovery = session.status === 'completed';
  const hasFood = Boolean(foodSummary?.hasFood && foodSummary.lines.length > 0);
  const billPreviewCalc = foodSummary ? calculateSessionFinalBillPreview(foodSummary, gameplayInput) : null;
  const liveTotalAmountInr = parsedGameplay.valid
    ? calculateTotalAmountInr(parsedGameplay.amountInr, foodSubtotalInr)
    : calculateTotalAmountInr(0, foodSubtotalInr);
  const tokenText = session.tokenDisplay
    ? (session.tokenDisplay.startsWith('#') ? session.tokenDisplay : `#${session.tokenDisplay}`)
    : null;
  const pausedCompact = formatPausedCompact(session.totalPauseSeconds || 0);
  const selectedThemeMeta =
    SESSION_RECEIPT_THEMES.find((t) => t.id === selectedTheme) ?? SESSION_RECEIPT_THEMES[0];

  const handleSaveDraft = async () => {
    if (isSavingDraft || isSubmitting || isPostCloseRecovery) return;
    setError(null);
    setDraftNotice(null);

    if (!parsedDraftCharge.valid) {
      setError(parsedDraftCharge.error);
      return;
    }

    if (isPreview) {
      setHasTypedInput(false);
      setDraftNotice(
        parsedDraftCharge.amountInr !== null
          ? `Saved draft Game Charge ₹${parsedDraftCharge.amountInr}. Session remains running.`
          : 'Cleared draft Game Charge. Session remains running.',
      );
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

    if (onPreviewFinalize) {
      setIsSubmitting(true);
      try {
        const outcome = onPreviewFinalize({
          gameChargeInr: preview.gameChargeInr,
          theme: selectedTheme,
        });
        onFinalizedBill?.(outcome);
        onSuccess();
        onClose();
      } finally {
        setIsSubmitting(false);
      }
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
        printOutcome = await attemptAutoPrintSessionBill(finalized.bill, {
          theme: selectedTheme,
        });
      } catch {
        printOutcome = null;
      }

      const finalBill = printOutcome?.bill ?? finalized.bill;
      const notice =
        printOutcome && printOutcome.printStatus !== 'PRINTED'
          ? printOutcome.errorMessage
          : null;

      onFinalizedBill?.({
        bill: finalBill,
        errorMessage: notice,
        theme: selectedTheme,
        printStatus: printOutcome?.printStatus ?? finalBill.printStatus,
      });
      onSuccess();
      onClose();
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
  const showInputInvalid =
    !parsedGameplay.valid && (gameplayInput.trim() !== '' || hasAttemptedSubmit);
  const startClock = formatClockTime12(session.actualStartTime || session.startTime);
  const endClock = formatClockTime12(new Date(now).toISOString());

  return createPortal(
    <div
      className="rd-stitch-bill-screen"
      data-scroll-lock-overlay="true"
      role="dialog"
      aria-modal="true"
      aria-label="Session Billing and Completion"
    >
      {/* A. DEDICATED STICKY HEADER */}
      <header className="rd-stitch-bill-header">
        <div className="rd-stitch-bill-header-inner">
          <div className="rd-stitch-bill-head-left">
            <button
              type="button"
              id="btn-bill-header-back"
              className="rd-stitch-bill-back-btn"
              onClick={onClose}
              disabled={busy}
              aria-label="Back to active session"
            >
              <ArrowLeft size={18} />
            </button>
            <div style={{ minWidth: 0 }}>
              <span className="rd-stitch-bill-eyebrow">RD TIME · CHECKOUT</span>
              <h1 className="rd-stitch-bill-title">
                {isPostCloseRecovery ? 'Finalize Session Bill' : 'Session Billing & Completion'}
              </h1>
            </div>
          </div>

          {tokenText && <span className="rd-stitch-bill-token">{tokenText}</span>}
        </div>
      </header>

      {/* MAIN SCROLLABLE BILLING REVIEW */}
      <main className="rd-stitch-bill-scroll" data-scrollable="true">
        <div className="rd-stitch-bill-main-inner">
          {/* B. SESSION INFORMATION CARD (Dark Charcoal Dot-Matrix Widget) */}
          <section className="rd-stitch-bill-dark" aria-label="Session Information">
            <div className="rd-stitch-bill-dark-head">
              <div style={{ minWidth: 0 }}>
                <span className="rd-stitch-bill-dark-kicker">
                  {isPostCloseRecovery ? 'Completed Session Recovery' : 'Active Session Review'}
                </span>
                <h2 className="rd-stitch-bill-dark-station">{setupDisplayName}</h2>
                <p className="rd-stitch-bill-dark-sub">
                  {session.setupTitle || session.platform || 'Gaming Setup'} · {session.playerCount} Players · Customer: {session.customerName || 'Walk-in Guest'}
                </p>
              </div>
              {tokenText && <span className="rd-stitch-bill-dark-badge">{tokenText}</span>}
            </div>

            <div className="rd-stitch-bill-dark-grid">
              <div className="rd-stitch-bill-subpanel">
                <span className="rd-stitch-bill-sublabel">Start → End</span>
                <span className="rd-stitch-bill-subval">
                  {startClock} → {endClock}
                </span>
              </div>
              <div className="rd-stitch-bill-subpanel">
                <span className="rd-stitch-bill-sublabel">Actual Play</span>
                <span className="rd-stitch-bill-subval is-warm">
                  {playedDisplayHuman}
                  {pausedCompact ? ` (${pausedCompact})` : ''}
                </span>
              </div>
            </div>
          </section>

          {isCheckingBilling ? (
            <section className="rd-stitch-bill-card" style={{ textAlign: 'center', color: '#58423A', fontSize: '13.5px' }}>
              Loading session billing draft and consolidated food items...
            </section>
          ) : billingLoadError ? (
            <section className="rd-stitch-bill-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="rd-stitch-notice is-danger" role="alert">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                <span>{billingLoadError}</span>
              </div>
              <button
                type="button"
                className="rd-stitch-bill-cancel-btn"
                style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                onClick={() => void loadConsolidatedBilling(session.id, hasTypedInput)}
              >
                <RefreshCw size={15} />
                <span>Retry Billing Check</span>
              </button>
            </section>
          ) : (
            <>
              {foodSummary?.bookingFoodAlreadyClaimedByBillNumber && (
                <div className="rd-stitch-notice" role="status">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>
                    Group booking food was already finalized on Session Bill{' '}
                    <strong>{foodSummary.bookingFoodAlreadyClaimedByBillNumber}</strong>.
                  </span>
                </div>
              )}

              {/* C. CONSOLIDATED FOOD & ADD-ONS */}
              <section className="rd-stitch-bill-card" aria-label="Consolidated Food and Add-ons">
                <div className="rd-stitch-bill-card-head">
                  <div>
                    <h2 className="rd-stitch-bill-card-title">Food &amp; Add-Ons</h2>
                    <p className="rd-stitch-bill-card-sub">Consolidated booking &amp; session items</p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {!isPostCloseRecovery && onOpenFoodItems && (
                      <button
                        type="button"
                        className="rd-stitch-edit-food-btn"
                        onClick={() => {
                          onClose();
                          onOpenFoodItems(session);
                        }}
                      >
                        <Utensils size={12} />
                        <span>Edit</span>
                      </button>
                    )}
                    <span className="rd-stitch-bill-chip">
                      {foodSummary?.lines.length ?? 0} {(foodSummary?.lines.length ?? 0) === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                </div>

                {hasFood && foodSummary ? (
                  <div className="rd-stitch-bill-food-list">
                    {foodSummary.lines.map((line) => {
                      const isAddOn = line.itemType === 'ADD_ON';
                      const isBookingOnly = line.bookingQuantity > 0 && line.sessionQuantity === 0;
                      const sourceLabel = isAddOn
                        ? 'Add-On'
                        : isBookingOnly
                          ? 'Booking Food'
                          : line.bookingQuantity > 0
                            ? 'Booking + Session'
                            : 'Session Food';
                      const metaClass = isAddOn
                        ? 'is-addon'
                        : isBookingOnly
                          ? ''
                          : 'is-session';
                      return (
                        <div key={line.foodItemId} className="rd-stitch-bill-food-row">
                          <div style={{ minWidth: 0 }}>
                            <span className="rd-stitch-bill-food-name">{line.foodName}</span>
                            <span className={`rd-stitch-bill-food-meta ${metaClass}`}>
                              {sourceLabel} · {line.quantity} × {line.isPriceConfigured && line.unitPriceInr !== null ? `₹${line.unitPriceInr}` : 'Price pending'}
                            </span>
                          </div>
                          <span className="rd-stitch-bill-food-price">
                            {line.lineTotalInr !== null ? `₹${line.lineTotalInr}` : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rd-stitch-bill-empty-food">
                    No food items attached (Game Charge only bill).
                  </div>
                )}

                <div className="rd-stitch-bill-subtotal-row">
                  <span className="rd-stitch-bill-subtotal-label">Food Subtotal</span>
                  <span className="rd-stitch-bill-subtotal-val">₹{foodSubtotalInr}</span>
                </div>
              </section>

              {foodSummary && !foodSummary.canFinalize && (
                <div className="rd-stitch-notice" role="alert">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <div>
                    <strong>Final billing pending price approval: </strong>
                    <span>{foodSummary.blockingIssues.join(' ')}</span>
                  </div>
                </div>
              )}

              {/* D. GAME CHARGE INPUT */}
              <section className="rd-stitch-bill-card" aria-label="Game Charge">
                <div className="rd-stitch-charge-head">
                  <label htmlFor="input-session-gameplay-amount" className="rd-stitch-charge-label">
                    Game Charge (₹)
                  </label>
                  <span className="rd-stitch-charge-hint">₹0 allowed</span>
                </div>

                <div className={`rd-stitch-charge-field ${showInputInvalid ? 'is-invalid' : ''}`}>
                  <span className="rd-stitch-charge-rupee" aria-hidden="true">₹</span>
                  <input
                    id="input-session-gameplay-amount"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    className="rd-stitch-charge-input"
                    placeholder="Enter whole INR (e.g. 0 or 400)"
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

                {showInputInvalid && (
                  <p className="rd-stitch-charge-error" role="alert">
                    {parsedGameplay.error}
                  </p>
                )}

                {!isPostCloseRecovery && (
                  <div className="rd-stitch-charge-footer">
                    <span style={{ fontSize: '11.5px', color: '#58423A', lineHeight: 1.3 }}>
                      Whole-rupee INR · Draft keeps timer running
                    </span>
                    <button
                      id="btn-modal-save-draft"
                      type="button"
                      className="rd-stitch-draft-btn"
                      style={{ flexShrink: 0 }}
                      onClick={handleSaveDraft}
                      disabled={busy || !parsedDraftCharge.valid}
                    >
                      <Save size={13} />
                      <span>{isSavingDraft ? 'Saving...' : 'Save Draft'}</span>
                    </button>
                  </div>
                )}
              </section>

              {/* E. BILL SUMMARY CARD */}
              <section className="rd-stitch-bill-card is-solid" aria-label="Bill Summary">
                <h2
                  className="rd-stitch-bill-card-sub"
                  style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '8px' }}
                >
                  Bill Summary
                </h2>
                <div className="rd-stitch-sum-row">
                  <span>Game Charge</span>
                  <span className="rd-stitch-sum-val" data-testid="summary-game-charge">
                    {parsedGameplay.valid ? `₹${parsedGameplay.amountInr}` : 'Enter amount'}
                  </span>
                </div>
                <div className="rd-stitch-sum-row">
                  <span>Food Subtotal</span>
                  <span className="rd-stitch-sum-val" data-testid="summary-food-subtotal">
                    ₹{foodSubtotalInr}
                  </span>
                </div>
                <div className="rd-stitch-sum-grand">
                  <span className="rd-stitch-sum-grand-label">Total Amount</span>
                  <span className="rd-stitch-sum-grand-val" data-testid="summary-grand-total">
                    {billPreviewCalc?.valid
                      ? `₹${billPreviewCalc.finalTotalInr}`
                      : parsedGameplay.valid
                        ? `₹${liveTotalAmountInr}`
                        : '—'}
                  </span>
                </div>
              </section>

              {/* F. RECEIPT PREVIEW & 4 PRINT THEMES */}
              {previewBill && (
                <section className="rd-stitch-bill-card" aria-label="Receipt Preview">
                  <div className="rd-stitch-bill-card-head">
                    <div>
                      <h2 className="rd-stitch-bill-card-title is-upper">Receipt Preview</h2>
                      <p className="rd-stitch-bill-card-sub">
                        58mm thermal paper · {selectedThemeMeta.label}
                      </p>
                    </div>
                    <span className="rd-stitch-bill-chip">{selectedThemeMeta.paperTag}</span>
                  </div>

                  <ReceiptThemePicker
                    bill={previewBill}
                    selectedTheme={selectedTheme}
                    onSelectTheme={setSelectedTheme}
                    includeLogo={true}
                  />
                </section>
              )}

              {draftNotice && (
                <div className="rd-stitch-notice is-success" role="status">
                  <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>{draftNotice}</span>
                </div>
              )}

              {error && (
                <div className="rd-stitch-notice is-danger" role="alert">
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      {/* G. FIXED / STICKY DEDICATED BOTTOM ACTION BAR (2 buttons: Cancel + Print & Save) */}
      <footer className="rd-stitch-bill-footer">
        <div className="rd-stitch-bill-footer-inner">
          <button
            type="button"
            id="btn-cancel-bill"
            className="rd-stitch-bill-cancel-btn"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>

          {!isCheckingBilling && !billingLoadError && (
            <button
              id="btn-confirm-end-submit"
              type="button"
              className="rd-stitch-bill-primary-btn"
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
              <Printer size={16} aria-hidden="true" />
              <span>
                {isSubmitting
                  ? (isPostCloseRecovery ? 'Finalizing...' : 'Saving & Printing...')
                  : isPostCloseRecovery
                    ? 'Create Final Bill'
                    : foodSummary && !foodSummary.canFinalize
                      ? 'Close (Pending Price)'
                      : 'Print & Save'}
              </span>
            </button>
          )}
        </div>
      </footer>
    </div>,
    document.body,
  );
}
