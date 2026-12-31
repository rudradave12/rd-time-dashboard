import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  Delete,
  Gamepad2,
  IndianRupee,
  Receipt,
  ShieldAlert,
  Smartphone,
  Split,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import type {
  WalletDeductMutationResult,
  WalletDeductReason,
  WalletMemberPass,
  WalletOpeningPaymentMethod,
  WalletTopupMutationResult,
  WalletTopupPaymentMode,
} from '@rd-dashboard/shared';
import {
  WALLET_MANUAL_DEBIT_REASON_PRESETS,
  computeDeductSettlementPreview,
  formatWalletAmountWhole,
  validateWalletDeductDraft,
  validateWalletManualDebitDraft,
  validateWalletTopupDraft,
} from '../../utils/digitalWalletModel.ts';
import {
  createIdleSwipeState,
  endSwipeGesture,
  startSwipeGesture,
  updateSwipeGesture,
  type SwipeGestureState,
} from '../../utils/swipeGesture.ts';
import { MemberAvatar } from './MemberAvatar.tsx';

export type WalletNumpadMode = 'add' | 'deduct' | 'initial';

function createWalletOpIdempotencyKey(prefix: 'topup' | 'deduct', memberUuid: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${memberUuid.slice(0, 8)}_${rand}`;
}

interface WalletDedicatedNumpadScreenProps {
  readonly mode: WalletNumpadMode;
  readonly member?: WalletMemberPass | null;
  readonly initialAmountInr?: number;
  readonly initialPaymentMethod?: WalletTopupPaymentMode;
  readonly submitting?: boolean;
  readonly isPreviewMode?: boolean;
  readonly onClose: () => void;
  readonly onConfirmTopup?: (payload: {
    readonly amountInr: number;
    readonly paymentMethod: WalletTopupPaymentMode;
    readonly paymentReference: string | null;
    readonly idempotencyKey: string;
    readonly notes: string | null;
    readonly cashAmountInr: number;
    readonly upiAmountInr: number;
  }) => Promise<WalletTopupMutationResult | WalletMemberPass | void>;
  readonly onConfirmDeduct?: (payload: {
    readonly amountInr: number;
    readonly reason: WalletDeductReason;
    readonly idempotencyKey: string;
    readonly notes: string | null;
  }) => Promise<WalletMemberPass | void>;
  readonly onConfirmManualDebit?: (payload: {
    readonly amountInr: number;
    readonly reason: string;
    readonly idempotencyKey: string;
    readonly notes: string | null;
  }) => Promise<WalletDeductMutationResult | WalletMemberPass | void>;
  readonly onApplyInitialAmount?: (payload: {
    readonly amountInr: number;
    readonly paymentMethod: WalletOpeningPaymentMethod;
  }) => void;
  readonly onCompleted?: (summary: {
    readonly kind: 'add' | 'deduct';
    readonly message: string;
    readonly member?: WalletMemberPass | null;
    readonly idempotentReplay?: boolean;
  }) => void;
}

const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLEAR', '0', 'BACK'] as const;

const DEDUCT_REASON_META: Record<
  WalletDeductReason,
  { readonly label: string; readonly subtitle: string }
> = {
  SESSION: { label: 'Session', subtitle: 'PlayStation / PC gaming time charge' },
  POS_BILL: { label: 'POS Bill', subtitle: 'Counter POS bill settlement' },
  FOOD_ORDER: { label: 'Food Order', subtitle: 'Cafe snacks & beverages order' },
};

export function WalletDedicatedNumpadScreen({
  mode,
  member = null,
  initialAmountInr = 0,
  initialPaymentMethod = 'CASH',
  submitting = false,
  isPreviewMode = false,
  onClose,
  onConfirmTopup,
  onConfirmDeduct,
  onConfirmManualDebit,
  onApplyInitialAmount,
  onCompleted,
}: WalletDedicatedNumpadScreenProps) {
  const isStandaloneManualDebit = mode === 'deduct' && Boolean(onConfirmManualDebit);
  const safeInitial = Math.max(0, Math.min(50_000, Math.round(initialAmountInr || 0)));
  const [digits, setDigits] = useState<string>(() => (safeInitial > 0 ? String(safeInitial) : ''));
  const [paymentMode, setPaymentMode] = useState<WalletTopupPaymentMode>(() => {
    if (mode === 'initial') {
      return initialPaymentMethod === 'UPI' ? 'UPI' : 'CASH';
    }
    if (mode === 'add' && !isPreviewMode && initialPaymentMethod === 'SPLIT') {
      return 'CASH';
    }
    return initialPaymentMethod;
  });
  const [splitCashText, setSplitCashText] = useState<string>(() =>
    safeInitial > 1 ? String(Math.floor(safeInitial / 2)) : '',
  );
  const [topupNotes, setTopupNotes] = useState<string>('');
  const [upiReference, setUpiReference] = useState<string>('');
  const [deductReason, setDeductReason] = useState<WalletDeductReason>('POS_BILL');
  const [manualDebitReason, setManualDebitReason] = useState<string>(WALLET_MANUAL_DEBIT_REASON_PRESETS[0]);
  const [step, setStep] = useState<'entry' | 'confirm'>('entry');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragRatio, setDragRatio] = useState<number>(0);
  const [dragOffsetPx, setDragOffsetPx] = useState<number>(0);
  const [isSwiping, setIsSwiping] = useState<boolean>(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const splitInputFocusedRef = useRef<boolean>(false);
  const swipeStateRef = useRef<SwipeGestureState>(createIdleSwipeState());
  const submitInFlightRef = useRef<boolean>(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const idempotencyFingerprintRef = useRef<string>('');

  const amountInr = digits ? Number(digits) : 0;
  const currentBalance = Math.max(0, Math.round(member?.balanceInr ?? 0));
  const deductPreview = computeDeductSettlementPreview(currentBalance, amountInr);

  const parsedSplitCash = splitCashText.trim()
    ? Math.max(0, Math.round(Number(splitCashText.replace(/\D/g, '')) || 0))
    : 0;
  const computedSplitUpi = Math.max(0, amountInr - parsedSplitCash);

  const isAmountValidForEntry = (() => {
    if (mode === 'initial') {
      return amountInr >= 0 && amountInr <= 50_000;
    }
    if (mode === 'add') {
      if (amountInr < 1 || amountInr > 50_000) return false;
      if (paymentMode === 'SPLIT') {
        return parsedSplitCash > 0 && computedSplitUpi > 0 && parsedSplitCash + computedSplitUpi === amountInr;
      }
      return true;
    }
    return amountInr >= 1 && amountInr <= 50_000 && deductPreview.sufficientBalance;
  })();

  const appendDigit = useCallback((d: string) => {
    setErrorMsg(null);
    setDigits((prev) => {
      const nextRaw = prev === '0' || prev === '' ? d : `${prev}${d}`;
      const num = Number(nextRaw);
      if (!Number.isFinite(num) || num > 50_000) {
        return prev;
      }
      return nextRaw === '0' ? '' : nextRaw;
    });
  }, []);

  const handleBackspace = useCallback(() => {
    setErrorMsg(null);
    setDigits((prev) => prev.slice(0, -1));
  }, []);

  const handleClear = useCallback(() => {
    setErrorMsg(null);
    setDigits('');
    setSplitCashText('');
  }, []);

  useEffect(() => {
    if (mode === 'add' && paymentMode === 'SPLIT' && amountInr > 1) {
      setSplitCashText((prev) => {
        const cur = Number(prev.replace(/\D/g, '') || 0);
        if (cur > 0 && cur < amountInr) return prev;
        return String(Math.floor(amountInr / 2));
      });
    }
  }, [mode, paymentMode, amountInr]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.overscrollBehavior = prevOverscroll;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (splitInputFocusedRef.current) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (step === 'confirm') {
        if (event.key === 'Escape' && !submitting) {
          event.preventDefault();
          setErrorMsg(null);
          setStep('entry');
        }
        return;
      }
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        appendDigit(event.key);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        handleBackspace();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, submitting, appendDigit, handleBackspace, onClose]);

  const triggerAdvanceFromSwipe = useCallback(() => {
    setErrorMsg(null);
    if (mode === 'initial') {
      if (amountInr < 0 || amountInr > 50_000) {
        setErrorMsg('Opening wallet credit must be a whole amount between ₹0 and ₹50,000.');
        return;
      }
      const method: WalletOpeningPaymentMethod = paymentMode === 'UPI' ? 'UPI' : 'CASH';
      onApplyInitialAmount?.({ amountInr, paymentMethod: method });
      onClose();
      return;
    }

    if (!member) {
      setErrorMsg('Select a valid member card first.');
      return;
    }

    if (mode === 'add') {
      const validation = validateWalletTopupDraft(
        {
          memberId: member.id,
          amountInr,
          paymentMethod: paymentMode,
          cashAmountInr: paymentMode === 'SPLIT' ? parsedSplitCash : paymentMode === 'CASH' ? amountInr : 0,
          upiAmountInr: paymentMode === 'SPLIT' ? computedSplitUpi : paymentMode === 'UPI' ? amountInr : 0,
        },
        { allowSplit: isPreviewMode, requireUpiReference: false },
      );
      if (!validation.valid) {
        setErrorMsg(validation.firstError || 'Review the top-up amount.');
        return;
      }
      setStep('confirm');
      return;
    }

    if (isStandaloneManualDebit) {
      const validation = validateWalletManualDebitDraft({
        memberId: member.id,
        amountInr,
        reason: manualDebitReason,
        currentBalanceInr: currentBalance,
      });
      if (!validation.valid) {
        setErrorMsg(validation.firstError || 'Entered charge exceeds available wallet balance.');
        return;
      }
      setStep('confirm');
      return;
    }

    const validation = validateWalletDeductDraft({
      memberId: member.id,
      amountInr,
      reason: deductReason,
      currentBalanceInr: currentBalance,
    });
    if (!validation.valid) {
      setErrorMsg(validation.firstError || 'Entered charge exceeds available wallet balance.');
      return;
    }
    setStep('confirm');
  }, [
    mode,
    amountInr,
    paymentMode,
    isPreviewMode,
    member,
    parsedSplitCash,
    computedSplitUpi,
    isStandaloneManualDebit,
    manualDebitReason,
    deductReason,
    currentBalance,
    onApplyInitialAmount,
    onClose,
  ]);

  const handleConfirmMutation = async () => {
    if (submitInFlightRef.current || submitting) return;
    setErrorMsg(null);
    if (mode === 'add' && onConfirmTopup) {
      if (!member) {
        setErrorMsg('Select a valid member card first.');
        return;
      }
      const trimmedNotes = topupNotes.trim();
      const trimmedUpiRef = paymentMode === 'UPI' ? upiReference.trim() : '';
      const validation = validateWalletTopupDraft(
        {
          memberId: member.id,
          amountInr,
          paymentMethod: paymentMode,
          paymentReference: trimmedUpiRef || null,
          notes: trimmedNotes || null,
          cashAmountInr: paymentMode === 'SPLIT' ? parsedSplitCash : paymentMode === 'CASH' ? amountInr : 0,
          upiAmountInr: paymentMode === 'SPLIT' ? computedSplitUpi : paymentMode === 'UPI' ? amountInr : 0,
        },
        {
          allowSplit: isPreviewMode,
          requireUpiReference: false,
        },
      );
      if (!validation.valid) {
        setErrorMsg(validation.firstError || 'Review the top-up confirmation details.');
        return;
      }

      const fingerprint = `${member.id}|${amountInr}|${paymentMode}|${trimmedUpiRef}|${trimmedNotes}`;
      if (!idempotencyKeyRef.current || idempotencyFingerprintRef.current !== fingerprint) {
        idempotencyKeyRef.current = createWalletOpIdempotencyKey('topup', member.id);
        idempotencyFingerprintRef.current = fingerprint;
      }

      submitInFlightRef.current = true;
      try {
        const res = await onConfirmTopup({
          amountInr,
          paymentMethod: paymentMode,
          paymentReference: trimmedUpiRef || null,
          idempotencyKey: idempotencyKeyRef.current,
          notes: trimmedNotes || null,
          cashAmountInr:
            paymentMode === 'SPLIT' ? parsedSplitCash : paymentMode === 'CASH' ? amountInr : 0,
          upiAmountInr:
            paymentMode === 'SPLIT' ? computedSplitUpi : paymentMode === 'UPI' ? amountInr : 0,
        });
        const nextMember =
          res && typeof res === 'object' && 'member' in res ? res.member : res || member;
        const replayed = Boolean(
          res && typeof res === 'object' && 'idempotentReplay' in res && res.idempotentReplay,
        );
        const modeLabel =
          paymentMode === 'SPLIT'
            ? `Split (Cash ₹${parsedSplitCash} + UPI ₹${computedSplitUpi})`
            : paymentMode;
        const msg = replayed
          ? `Already recorded: ${formatWalletAmountWhole(amountInr)} (${modeLabel}) — no duplicate credit applied.`
          : `Added ${formatWalletAmountWhole(amountInr)} via ${modeLabel}. New balance: ${formatWalletAmountWhole(nextMember?.balanceInr ?? currentBalance + amountInr)}.`;
        onCompleted?.({ kind: 'add', message: msg, member: nextMember, idempotentReplay: replayed });
        onClose();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Transaction failed. Please try again.');
      } finally {
        submitInFlightRef.current = false;
      }
      return;
    }

    if (mode === 'deduct' && member && (onConfirmManualDebit || onConfirmDeduct)) {
      const trimmedNotes = topupNotes.trim();
      if (isStandaloneManualDebit && onConfirmManualDebit) {
        const cleanReason = manualDebitReason.trim().replace(/\s+/g, ' ');
        const validation = validateWalletManualDebitDraft({
          memberId: member.id,
          amountInr,
          reason: cleanReason,
          notes: trimmedNotes || null,
          currentBalanceInr: currentBalance,
        });
        if (!validation.valid) {
          setErrorMsg(validation.firstError || 'Enter a valid adjustment reason.');
          return;
        }
        const fingerprint = `${member.id}|${amountInr}|MANUAL_ADJUSTMENT|${cleanReason}|${trimmedNotes}`;
        if (!idempotencyKeyRef.current || idempotencyFingerprintRef.current !== fingerprint) {
          idempotencyKeyRef.current = createWalletOpIdempotencyKey('deduct', member.id);
          idempotencyFingerprintRef.current = fingerprint;
        }
        submitInFlightRef.current = true;
        try {
          const res = await onConfirmManualDebit({
            amountInr,
            reason: cleanReason,
            idempotencyKey: idempotencyKeyRef.current,
            notes: trimmedNotes || null,
          });
          const nextMember =
            res && typeof res === 'object' && 'member' in res ? res.member : res || member;
          const replayed = Boolean(
            res && typeof res === 'object' && 'idempotentReplay' in res && res.idempotentReplay,
          );
          const msg = replayed
            ? `Already recorded manual adjustment (${formatWalletAmountWhole(amountInr)}) — no duplicate debit applied.`
            : `Manual debit of ${formatWalletAmountWhole(amountInr)} recorded (${cleanReason}). New balance: ${formatWalletAmountWhole(nextMember?.balanceInr ?? deductPreview.balanceAfterInr)}.`;
          onCompleted?.({ kind: 'deduct', message: msg, member: nextMember, idempotentReplay: replayed });
          onClose();
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Transaction failed. Please try again.');
        } finally {
          submitInFlightRef.current = false;
        }
        return;
      }

      if (onConfirmDeduct) {
        const fingerprint = `${member.id}|${amountInr}|DEDUCT|${deductReason}|${trimmedNotes}`;
        if (!idempotencyKeyRef.current || idempotencyFingerprintRef.current !== fingerprint) {
          idempotencyKeyRef.current = createWalletOpIdempotencyKey('deduct', member.id);
          idempotencyFingerprintRef.current = fingerprint;
        }
        submitInFlightRef.current = true;
        try {
          const resMember = await onConfirmDeduct({
            amountInr,
            reason: deductReason,
            idempotencyKey: idempotencyKeyRef.current,
            notes: trimmedNotes || null,
          });
          const nextMember = resMember || member;
          const msg = `Deducted ${formatWalletAmountWhole(amountInr)} (${DEDUCT_REASON_META[deductReason].label}). New balance: ${formatWalletAmountWhole(nextMember?.balanceInr ?? deductPreview.balanceAfterInr)}.`;
          onCompleted?.({ kind: 'deduct', message: msg, member: nextMember });
          onClose();
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Transaction failed. Please try again.');
        } finally {
          submitInFlightRef.current = false;
        }
      }
    }
  };

  const handleSwipePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!isAmountValidForEntry || submitting) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const maxTravel = Math.max(0, rect.width - 54);
    swipeStateRef.current = startSwipeGesture(e.pointerId, e.clientX, e.clientY, maxTravel);
    setDragRatio(0);
    setDragOffsetPx(0);
    setIsSwiping(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on unsupported browsers
    }
  };

  const handleSwipePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!swipeStateRef.current.active) return;
    const res = updateSwipeGesture(swipeStateRef.current, e.pointerId, e.clientX, e.clientY);
    swipeStateRef.current = res.state;
    if (res.state.cancelledByScroll) {
      setDragRatio(0);
      setDragOffsetPx(0);
      setIsSwiping(false);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      return;
    }
    setDragRatio(res.state.progress);
    setDragOffsetPx(res.state.offsetPx);
  };

  const handleSwipePointerUp = (e: React.PointerEvent<HTMLElement>) => {
    if (!swipeStateRef.current.active) return;
    const res = endSwipeGesture(swipeStateRef.current, e.pointerId);
    swipeStateRef.current = createIdleSwipeState();
    setDragRatio(0);
    setDragOffsetPx(0);
    setIsSwiping(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    if (res.shouldCommit && isAmountValidForEntry && !submitting) {
      triggerAdvanceFromSwipe();
    }
  };

  const handleSwipePointerCancel = () => {
    swipeStateRef.current = createIdleSwipeState();
    setDragRatio(0);
    setDragOffsetPx(0);
    setIsSwiping(false);
  };

  const screenClass =
    mode === 'deduct' ? 'is-deduct' : mode === 'initial' ? 'is-initial' : 'is-add';
  const titleText =
    mode === 'deduct'
      ? 'Deduct money'
      : mode === 'initial'
        ? 'Initial Wallet Amount'
        : 'Add money';

  const heroFormatted = amountInr.toLocaleString('en-IN');
  const projectedBalance =
    mode === 'add'
      ? currentBalance + amountInr
      : mode === 'deduct'
        ? deductPreview.balanceAfterInr
        : amountInr;

  if (step === 'confirm') {
    return (
      <section
        className={`rd-dw-numpad-screen is-confirm ${screenClass}`}
        data-testid="dw-numpad-confirm"
        aria-label={mode === 'deduct' ? 'Confirm Wallet Deduction' : 'Confirm Wallet Top-up'}
      >
        <div className="rd-dw-swipe-topbar rd-dw-swipe-topbar-confirm">
          <button
            type="button"
            className="rd-dw-icon-btn"
            disabled={submitting}
            onClick={() => {
              setErrorMsg(null);
              setStep('entry');
            }}
            aria-label="Edit amount"
          >
            <ArrowLeft size={18} />
          </button>
          <h2 className="rd-dw-swipe-topbar-title" data-testid="dw-numpad-confirm-title">
            {mode === 'deduct' ? 'Confirm Wallet Deduction' : 'Confirm Wallet Top-up'}
          </h2>
          {member ? (
            <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
          ) : (
            <span style={{ width: 32 }} aria-hidden="true" />
          )}
        </div>

        <div className="rd-dw-profile-dark-card rd-dw-numpad-confirm-card">
          <div>
            <p className="rd-dw-detail-label">
              {mode === 'deduct' ? 'Wallet Debit Summary' : 'Wallet Credit Summary'}
            </p>
            <p className="rd-dw-amount-hero-val" style={{ fontSize: 40, margin: '6px 0 0' }}>
              {mode === 'deduct' ? '−' : '+'}₹{heroFormatted}
            </p>
          </div>

          <dl className="rd-dw-details-grid-2x3">
            <div>
              <dt className="rd-dw-detail-label">Member</dt>
              <dd className="rd-dw-detail-val">{member?.fullName || 'Member'}</dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">
                {mode === 'deduct' ? 'Reason' : 'Payment Mode'}
              </dt>
              <dd className="rd-dw-detail-val">
                {mode === 'deduct'
                  ? isStandaloneManualDebit
                    ? 'Manual Adjustment'
                    : DEDUCT_REASON_META[deductReason].label
                  : paymentMode === 'SPLIT'
                    ? `Cash ₹${parsedSplitCash} + UPI ₹${computedSplitUpi}`
                    : paymentMode}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Current Balance</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {formatWalletAmountWhole(currentBalance)}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">New Balance</dt>
              <dd className="rd-dw-detail-val rd-dw-mono" data-testid="dw-numpad-confirm-new-bal">
                {formatWalletAmountWhole(projectedBalance)}
              </dd>
            </div>
          </dl>

          <div style={{ display: 'grid', gap: 10 }}>
            {isStandaloneManualDebit ? (
              <label className="rd-dw-field" style={{ gap: 4 }}>
                <span className="rd-dw-detail-label">Adjustment Reason (Required)</span>
                <input
                  id="dw-numpad-debit-reason"
                  data-testid="dw-numpad-debit-reason"
                  type="text"
                  className="rd-dw-input"
                  value={manualDebitReason}
                  onChange={(e) => {
                    setErrorMsg(null);
                    setManualDebitReason(e.target.value);
                  }}
                  placeholder="Enter reason for manual wallet debit"
                  maxLength={120}
                  disabled={submitting}
                />
              </label>
            ) : null}
            {mode === 'add' && paymentMode === 'UPI' ? (
              <label className="rd-dw-field" style={{ gap: 4 }}>
                <span className="rd-dw-detail-label">UPI Reference (Optional)</span>
                <input
                  id="dw-numpad-upi-ref"
                  data-testid="dw-numpad-upi-ref"
                  type="text"
                  className="rd-dw-input rd-dw-mono"
                  value={upiReference}
                  onChange={(e) => {
                    setErrorMsg(null);
                    setUpiReference(e.target.value);
                  }}
                  placeholder="Optional UTR / UPI txn ref (4+ chars if entered)"
                  maxLength={100}
                  disabled={submitting}
                />
              </label>
            ) : null}

            <label className="rd-dw-field" style={{ gap: 4 }}>
              <span className="rd-dw-detail-label">Note (Optional)</span>
              <input
                id="dw-numpad-topup-note"
                data-testid="dw-numpad-topup-note"
                type="text"
                className="rd-dw-input"
                value={topupNotes}
                onChange={(e) => setTopupNotes(e.target.value)}
                placeholder={
                  mode === 'deduct'
                    ? isStandaloneManualDebit
                      ? 'Optional desk remarks (not a POS/session bill)'
                      : `${DEDUCT_REASON_META[deductReason].label} note`
                    : paymentMode === 'UPI'
                      ? 'Staff-confirmed UPI payment received'
                      : 'Counter cash received'
                }
                maxLength={isStandaloneManualDebit ? 200 : 160}
                disabled={submitting}
              />
            </label>

            {mode === 'add' ? (
              <p className="rd-dw-detail-label" style={{ fontSize: 11, opacity: 0.78 }}>
                {paymentMode === 'UPI'
                  ? 'Leave UPI reference blank if unavailable, or enter at least 4 characters from the payment receipt.'
                  : 'Confirm only after cash payment has actually been received at the counter.'}
              </p>
            ) : null}
          </div>

          {errorMsg ? (
            <div className="rd-dw-modal-feedback is-error" role="alert" data-testid="dw-numpad-confirm-error">
              {errorMsg}
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              className="rd-dw-secondary-btn"
              style={{ flex: 1 }}
              disabled={submitting}
              onClick={() => {
                setErrorMsg(null);
                setStep('entry');
              }}
            >
              Edit Amount
            </button>
            <button
              type="button"
              data-testid="dw-numpad-confirm-submit-btn"
              className="rd-dw-save-btn"
              style={{ flex: 1.5 }}
              disabled={submitting}
              onClick={() => void handleConfirmMutation()}
            >
              {submitting
                ? 'Processing…'
                : mode === 'deduct'
                  ? 'Confirm & Deduct'
                  : 'Confirm & Add Money'}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`rd-dw-numpad-screen ${screenClass}`}
      data-testid={`dw-numpad-screen-${mode}`}
      aria-label={titleText}
    >
      {/* Top Bar */}
      <div className="rd-dw-swipe-topbar">
        <button
          type="button"
          className="rd-dw-icon-btn"
          data-testid="dw-numpad-close-btn"
          onClick={onClose}
          aria-label="Back without saving"
        >
          <ArrowLeft size={18} />
        </button>
        <div style={{ textAlign: 'center', minWidth: 0 }}>
          <h2 className="rd-dw-swipe-topbar-title">{titleText}</h2>
          {member ? (
            <p className="rd-dw-tab-sub rd-dw-mono" style={{ fontSize: 11 }}>
              {member.fullName} · {member.memberCode}
            </p>
          ) : (
            <p className="rd-dw-tab-sub" style={{ fontSize: 11 }}>
              New RD Member Pass
            </p>
          )}
        </div>
        {member ? (
          <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
        ) : (
          <span className="rd-dw-balance-pill-icon is-initial">
            <Wallet size={16} />
          </span>
        )}
      </div>

      {/* Hero INR Amount */}
      <div className="rd-dw-amount-hero">
        <div className="rd-dw-amount-hero-row">
          <span className="rd-dw-amount-hero-inr">₹</span>
          <span
            className="rd-dw-amount-hero-val"
            data-testid="dw-numpad-amount-display"
            aria-live="polite"
          >
            {heroFormatted}
          </span>
        </div>
        <p className="rd-dw-amount-hero-unit">
          {mode === 'initial'
            ? 'OPENING WALLET CREDIT · ₹0 TO ₹50,000'
            : 'INDIAN RUPEES · WHOLE INR'}
        </p>
      </div>

      {/* Balance Projection Pill */}
      <div className="rd-dw-balance-pill" data-testid="dw-numpad-balance-pill">
        <div className="rd-dw-balance-pill-left">
          <span className={`rd-dw-balance-pill-icon ${screenClass}`}>
            <IndianRupee size={14} />
          </span>
          <span>
            {mode === 'initial'
              ? 'Opening Credit'
              : mode === 'deduct'
                ? 'Remaining Balance'
                : 'New Balance'}
          </span>
        </div>
        <strong className="rd-dw-mono" style={{ fontSize: 14, color: '#ffffff' }}>
          {mode === 'initial'
            ? formatWalletAmountWhole(amountInr)
            : `${formatWalletAmountWhole(currentBalance)} → ${formatWalletAmountWhole(projectedBalance)}`}
        </strong>
      </div>

      {/* Mode Selector: Payment Method (Add / Initial) or Deduct Reason (Deduct) */}
      {mode === 'add' ? (
        <div
          className={`rd-dw-mode-tablist ${isPreviewMode ? '' : 'is-2col'}`}
          role="tablist"
          aria-label="Top-Up Payment Mode"
        >
          {(
            (isPreviewMode
              ? [
                  { id: 'CASH', label: 'Cash', icon: <Banknote size={14} /> },
                  { id: 'UPI', label: 'UPI', icon: <Smartphone size={14} /> },
                  { id: 'SPLIT', label: 'Split', icon: <Split size={14} /> },
                ]
              : [
                  { id: 'CASH', label: 'Cash', icon: <Banknote size={14} /> },
                  { id: 'UPI', label: 'UPI', icon: <Smartphone size={14} /> },
                ]) as readonly {
              readonly id: WalletTopupPaymentMode;
              readonly label: string;
              readonly icon: ReactNode;
            }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={paymentMode === item.id}
              data-testid={`dw-numpad-pay-${item.id.toLowerCase()}`}
              className={`rd-dw-mode-tab ${paymentMode === item.id ? 'is-active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setPaymentMode(item.id);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : mode === 'deduct' && isStandaloneManualDebit ? (
        <div
          className="rd-dw-mode-tablist"
          role="tablist"
          aria-label="Manual Adjustment Reason Presets"
        >
          {(
            [
              { value: WALLET_MANUAL_DEBIT_REASON_PRESETS[0], label: 'Adjustment', slug: 'adjustment' },
              { value: WALLET_MANUAL_DEBIT_REASON_PRESETS[1], label: 'Damage Fee', slug: 'damage_fee' },
              { value: WALLET_MANUAL_DEBIT_REASON_PRESETS[2], label: 'Refund Offset', slug: 'refund_offset' },
            ] as const
          ).map((preset) => (
            <button
              key={preset.slug}
              type="button"
              role="tab"
              aria-selected={manualDebitReason === preset.value}
              data-testid={`dw-numpad-reason-preset-${preset.slug}`}
              className={`rd-dw-mode-tab ${manualDebitReason === preset.value ? 'is-active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setManualDebitReason(preset.value);
              }}
            >
              <span>{preset.label}</span>
            </button>
          ))}
        </div>
      ) : mode === 'deduct' ? (
        <div
          className="rd-dw-mode-tablist"
          role="tablist"
          aria-label="Deduction Reason"
        >
          {(
            [
              { id: 'SESSION', label: 'Session', icon: <Gamepad2 size={14} /> },
              { id: 'POS_BILL', label: 'POS Bill', icon: <Receipt size={14} /> },
              { id: 'FOOD_ORDER', label: 'Food Order', icon: <UtensilsCrossed size={14} /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={deductReason === item.id}
              data-testid={`dw-numpad-reason-${item.id.toLowerCase()}`}
              className={`rd-dw-mode-tab ${deductReason === item.id ? 'is-active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setDeductReason(item.id);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <div
          className="rd-dw-mode-tablist is-2col"
          role="tablist"
          aria-label="Opening Payment Method"
        >
          {(
            [
              { id: 'CASH', label: 'Cash', icon: <Banknote size={14} /> },
              { id: 'UPI', label: 'UPI', icon: <Smartphone size={14} /> },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={amountInr > 0 && paymentMode === item.id}
              disabled={amountInr <= 0}
              data-testid={`dw-numpad-pay-${item.id.toLowerCase()}`}
              className={`rd-dw-mode-tab ${amountInr > 0 && paymentMode === item.id ? 'is-active' : ''}`}
              onClick={() => setPaymentMode(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Split Cash + UPI Panel for Add Mode */}
      {mode === 'add' && paymentMode === 'SPLIT' ? (
        <div className="rd-dw-split-card" data-testid="dw-numpad-split-panel">
          <div className="rd-dw-split-field">
            <label htmlFor="dw-numpad-split-cash" className="rd-dw-split-field-label">
              Cash (₹)
            </label>
            <input
              id="dw-numpad-split-cash"
              type="text"
              inputMode="numeric"
              className="rd-dw-split-input"
              value={splitCashText}
              placeholder="0"
              onFocus={() => {
                splitInputFocusedRef.current = true;
              }}
              onBlur={() => {
                splitInputFocusedRef.current = false;
              }}
              onChange={(e) => {
                const onlyDigits = e.target.value.replace(/\D/g, '').slice(0, 6);
                setSplitCashText(onlyDigits);
                setErrorMsg(null);
              }}
            />
          </div>
          <div className="rd-dw-split-field">
            <span className="rd-dw-split-field-label">UPI Remainder (₹)</span>
            <div className="rd-dw-split-readonly" data-testid="dw-numpad-split-upi">
              {formatWalletAmountWhole(computedSplitUpi)}
            </div>
          </div>
        </div>
      ) : null}

      {/* Strict Non-Negative Balance Notice for Deduct Mode */}
      {mode === 'deduct' && amountInr > 0 && !deductPreview.sufficientBalance ? (
        <div className="rd-dw-split-due-notice" role="alert" data-testid="dw-numpad-split-due-notice">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <ShieldAlert size={16} style={{ color: '#ffaa65', flexShrink: 0, marginTop: 2 }} />
            <div style={{ fontSize: 12, color: '#ffffff' }}>
              <strong>Insufficient wallet balance</strong>
              <p style={{ margin: '2px 0 0', color: 'rgba(255,255,255,0.78)' }}>
                Available {formatWalletAmountWhole(deductPreview.balanceInr)} · Remaining{' '}
                <strong className="rd-dw-mono">
                  {formatWalletAmountWhole(deductPreview.splitCashUpiDueInr)}
                </strong>{' '}
                Split Due (Cash/UPI)
              </p>
            </div>
          </div>
          {deductPreview.balanceInr > 0 ? (
            <button
              type="button"
              className="rd-dw-inline-action-btn"
              data-testid="dw-numpad-use-max-btn"
              onClick={() => {
                setDigits(String(deductPreview.balanceInr));
                setErrorMsg(null);
              }}
            >
              Max {formatWalletAmountWhole(deductPreview.balanceInr)}
            </button>
          ) : null}
        </div>
      ) : null}

      {errorMsg ? (
        <div className="rd-dw-modal-feedback is-error" role="alert">
          {errorMsg}
        </div>
      ) : null}

      {/* Airy 3x4 Custom Numeric Keypad (Zero input[type=number]) */}
      <div className="rd-dw-keypad-airy" role="group" aria-label="Amount Numeric Keypad">
        {KEYPAD_KEYS.map((key) => {
          if (key === 'CLEAR') {
            return (
              <button
                key={key}
                type="button"
                className="rd-dw-keypad-airy-btn is-clear"
                data-testid="dw-numpad-key-clear"
                onClick={handleClear}
              >
                Clear
              </button>
            );
          }
          if (key === 'BACK') {
            return (
              <button
                key={key}
                type="button"
                className="rd-dw-keypad-airy-btn"
                data-testid="dw-numpad-key-back"
                aria-label="Backspace digit"
                onClick={handleBackspace}
              >
                <Delete size={20} />
              </button>
            );
          }
          return (
            <button
              key={key}
              type="button"
              className={`rd-dw-keypad-airy-btn ${key === '0' ? 'is-zero' : ''}`}
              data-testid={`dw-numpad-key-${key}`}
              onClick={() => appendDigit(key)}
            >
              {key}
            </button>
          );
        })}
      </div>

      {/* Swipe Track (Real Horizontal Drag Only — No Click Trigger) + Accessible Explicit Button */}
      <div className="rd-dw-swipe-footer">
        <div
          id="swipeTrack"
          ref={trackRef}
          className={`rd-dw-swipe-track ${screenClass} ${!isAmountValidForEntry || submitting ? 'is-disabled' : ''}`}
          data-testid="dw-numpad-swipe-track"
          aria-disabled={!isAmountValidForEntry || submitting}
          aria-label={
            mode === 'initial'
              ? amountInr === 0
                ? 'Swipe right to set ₹0 opening amount'
                : `Swipe right to apply ₹${heroFormatted}`
              : mode === 'deduct'
                ? `Swipe right to deduct ₹${heroFormatted}`
                : `Swipe right to add ₹${heroFormatted}`
          }
          onPointerMove={handleSwipePointerMove}
          onPointerUp={handleSwipePointerUp}
          onPointerCancel={handleSwipePointerCancel}
        >
          <div
            className="rd-dw-swipe-progress"
            style={{
              width: dragRatio > 0.01 ? `${Math.min(100, Math.round(dragRatio * 100) + 12)}%` : '0px',
              opacity: dragRatio > 0.01 ? 1 : 0,
            }}
            aria-hidden="true"
          />
          <div
            className="rd-dw-swipe-thumb"
            data-testid="dw-numpad-swipe-thumb"
            style={{
              transform: `translateX(${Math.round(dragOffsetPx)}px)`,
              transition: isSwiping ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            onPointerDown={handleSwipePointerDown}
            onPointerMove={handleSwipePointerMove}
            onPointerUp={handleSwipePointerUp}
            onPointerCancel={handleSwipePointerCancel}
          >
            <ArrowRight size={18} />
          </div>
          <p className="rd-dw-swipe-label">
            {mode === 'initial'
              ? amountInr === 0
                ? 'Swipe Right to Set ₹0'
                : `Swipe Right to Apply ₹${heroFormatted}`
              : mode === 'deduct'
                ? `Swipe Right to Deduct ₹${heroFormatted}`
                : `Swipe Right to Add ₹${heroFormatted}`}
          </p>
        </div>

        {mode === 'initial' ? (
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              className="rd-dw-secondary-btn"
              data-testid="dw-numpad-cancel-btn"
              style={{ flex: 1 }}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="rd-dw-swipe-alt-btn"
              data-testid="dw-numpad-continue-btn"
              style={{ flex: 1.5 }}
              disabled={!isAmountValidForEntry || submitting}
              onClick={triggerAdvanceFromSwipe}
            >
              {amountInr === 0 ? 'Done (Use ₹0)' : `Done (Apply ₹${heroFormatted})`}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="rd-dw-swipe-alt-btn"
            data-testid="dw-numpad-continue-btn"
            disabled={!isAmountValidForEntry || submitting}
            onClick={triggerAdvanceFromSwipe}
          >
            {mode === 'deduct'
              ? `Review Deduction (₹${heroFormatted})`
              : `Review Top-up (₹${heroFormatted})`}
          </button>
        )}
      </div>
    </section>
  );
}
