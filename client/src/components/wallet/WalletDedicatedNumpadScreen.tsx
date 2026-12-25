import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  CheckCircle2,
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
  WalletDeductReason,
  WalletMemberPass,
  WalletOpeningPaymentMethod,
  WalletTopupMutationResult,
  WalletTopupPaymentMode,
} from '@rd-dashboard/shared';
import {
  computeDeductSettlementPreview,
  formatWalletAmountWhole,
  formatWalletCurrencyParts,
  validateWalletDeductDraft,
  validateWalletTopupDraft,
} from '../../utils/digitalWalletModel.ts';
import { MemberAvatar } from './MemberAvatar.tsx';

export type WalletNumpadMode = 'add' | 'deduct' | 'initial';

function createTopupIdempotencyKey(memberUuid: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `topup_${memberUuid.slice(0, 8)}_${rand}`;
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
  }) => Promise<WalletMemberPass | void>;
  readonly onApplyInitialAmount?: (payload: {
    readonly amountInr: number;
    readonly paymentMethod: WalletOpeningPaymentMethod;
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
  onApplyInitialAmount,
}: WalletDedicatedNumpadScreenProps) {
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
  const [deductReason, setDeductReason] = useState<WalletDeductReason>('POS_BILL');
  const [step, setStep] = useState<'entry' | 'confirm' | 'receipt'>('entry');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [updatedMember, setUpdatedMember] = useState<WalletMemberPass | null>(null);
  const [receiptResult, setReceiptResult] = useState<WalletTopupMutationResult | null>(null);
  const [dragRatio, setDragRatio] = useState<number>(0);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const splitInputFocusedRef = useRef<boolean>(false);
  const dragActiveRef = useRef<boolean>(false);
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
    if (step !== 'entry') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (splitInputFocusedRef.current) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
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
  }, [step, appendDigit, handleBackspace, onClose]);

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
      const validation = validateWalletTopupDraft(
        {
          memberId: member.id,
          amountInr,
          paymentMethod: paymentMode,
          paymentReference: null,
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

      const fingerprint = `${member.id}|${amountInr}|${paymentMode}|${trimmedNotes}`;
      if (!idempotencyKeyRef.current || idempotencyFingerprintRef.current !== fingerprint) {
        idempotencyKeyRef.current = createTopupIdempotencyKey(member.id);
        idempotencyFingerprintRef.current = fingerprint;
      }

      submitInFlightRef.current = true;
      try {
        const res = await onConfirmTopup({
          amountInr,
          paymentMethod: paymentMode,
          paymentReference: null,
          idempotencyKey: idempotencyKeyRef.current,
          notes: trimmedNotes || null,
          cashAmountInr:
            paymentMode === 'SPLIT' ? parsedSplitCash : paymentMode === 'CASH' ? amountInr : 0,
          upiAmountInr:
            paymentMode === 'SPLIT' ? computedSplitUpi : paymentMode === 'UPI' ? amountInr : 0,
        });
        if (res && typeof res === 'object' && 'member' in res) {
          setReceiptResult(res);
          setUpdatedMember(res.member);
        } else if (res) {
          setUpdatedMember(res);
        }
        setStep('receipt');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Transaction failed. Please try again.');
      } finally {
        submitInFlightRef.current = false;
      }
      return;
    }

    if (mode === 'deduct' && onConfirmDeduct) {
      submitInFlightRef.current = true;
      try {
        const resMember = await onConfirmDeduct({
          amountInr,
          reason: deductReason,
        });
        if (resMember) setUpdatedMember(resMember);
        setStep('receipt');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Transaction failed. Please try again.');
      } finally {
        submitInFlightRef.current = false;
      }
    }
  };

  const handleSwipePointerDown = (clientX: number) => {
    if (!isAmountValidForEntry || submitting) return;
    dragActiveRef.current = true;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const maxTravel = Math.max(1, rect.width - 56);
    const offset = Math.max(0, Math.min(maxTravel, clientX - rect.left - 28));
    setDragRatio(offset / maxTravel);
  };

  const handleSwipePointerMove = (clientX: number) => {
    if (!dragActiveRef.current) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const maxTravel = Math.max(1, rect.width - 56);
    const offset = Math.max(0, Math.min(maxTravel, clientX - rect.left - 28));
    const ratio = offset / maxTravel;
    setDragRatio(ratio);
    if (ratio >= 0.78) {
      dragActiveRef.current = false;
      setDragRatio(0);
      triggerAdvanceFromSwipe();
    }
  };

  const handleSwipePointerUp = () => {
    if (!dragActiveRef.current) return;
    dragActiveRef.current = false;
    setDragRatio(0);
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
  const displayAfter = updatedMember?.balanceInr ?? projectedBalance;

  if (step === 'receipt') {
    const finalCurrency = formatWalletCurrencyParts(displayAfter);
    return (
      <section
        className={`rd-dw-numpad-screen ${screenClass}`}
        data-testid="dw-numpad-receipt"
        aria-label="Transaction Receipt"
      >
        <div className="rd-dw-swipe-topbar">
          <button
            type="button"
            className="rd-dw-icon-btn"
            onClick={onClose}
            aria-label="Back to member profile"
          >
            <ArrowLeft size={18} />
          </button>
          <h2 className="rd-dw-swipe-topbar-title">
            {mode === 'deduct' ? 'Deduction Recorded' : 'Money Added'}
          </h2>
          <span style={{ width: 38 }} aria-hidden="true" />
        </div>

        <div className="rd-dw-profile-dark-card" style={{ margin: 'auto 0', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className={`rd-dw-balance-pill-icon ${screenClass}`}>
              <CheckCircle2 size={18} />
            </span>
            <div>
              <p className="rd-dw-detail-label">
                {mode === 'deduct'
                  ? DEDUCT_REASON_META[deductReason].label
                  : `${receiptResult?.paymentMethod ?? paymentMode} Top-Up`}
              </p>
              <h3 className="rd-dw-section-title" style={{ marginTop: 2 }}>
                {mode === 'deduct' ? '−' : '+'}
                {formatWalletAmountWhole(receiptResult?.amountInr ?? amountInr)}
              </h3>
            </div>
          </div>

          {receiptResult?.idempotentReplay ? (
            <div
              className="rd-dw-modal-feedback"
              role="status"
              data-testid="dw-numpad-replay-notice"
              style={{ fontSize: 12 }}
            >
              Already recorded — returned the original committed transaction without crediting the wallet again.
            </div>
          ) : null}

          <dl className="rd-dw-details-grid-2x3">
            <div>
              <dt className="rd-dw-detail-label">Member</dt>
              <dd className="rd-dw-detail-val">{member?.fullName || 'Member'}</dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Member ID</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">{member?.memberCode || '—'}</dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Previous Balance</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {formatWalletAmountWhole(receiptResult?.previousBalanceInr ?? currentBalance)}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Updated Balance</dt>
              <dd className="rd-dw-detail-val rd-dw-mono" data-testid="dw-numpad-receipt-balance">
                {finalCurrency.fullText}
              </dd>
            </div>
            {receiptResult?.transactionId ? (
              <div>
                <dt className="rd-dw-detail-label">Transaction ID</dt>
                <dd className="rd-dw-detail-val rd-dw-mono" data-testid="dw-numpad-receipt-tx-id">
                  {receiptResult.transactionId}
                </dd>
              </div>
            ) : null}
            {receiptResult?.paymentReference ? (
              <div>
                <dt className="rd-dw-detail-label">UPI Reference</dt>
                <dd className="rd-dw-detail-val rd-dw-mono" data-testid="dw-numpad-receipt-ref">
                  {receiptResult.paymentReference}
                </dd>
              </div>
            ) : null}
          </dl>

          <button
            type="button"
            data-testid="dw-numpad-receipt-done-btn"
            className="rd-dw-save-btn"
            onClick={onClose}
          >
            Back to Member Profile
          </button>
        </div>
      </section>
    );
  }

  if (step === 'confirm') {
    return (
      <section
        className={`rd-dw-numpad-screen ${screenClass}`}
        data-testid="dw-numpad-confirm"
        aria-label="Confirm Amount"
      >
        <div className="rd-dw-swipe-topbar">
          <button
            type="button"
            className="rd-dw-icon-btn"
            onClick={() => {
              setErrorMsg(null);
              setStep('entry');
            }}
            aria-label="Edit amount"
          >
            <ArrowLeft size={18} />
          </button>
          <h2 className="rd-dw-swipe-topbar-title">
            {mode === 'deduct' ? 'Confirm Deduction' : 'Confirm Top-Up'}
          </h2>
          {member ? (
            <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="sm" />
          ) : (
            <span style={{ width: 32 }} aria-hidden="true" />
          )}
        </div>

        <div className="rd-dw-profile-dark-card" style={{ margin: 'auto 0', gap: 16 }}>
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
                  ? DEDUCT_REASON_META[deductReason].label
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

          {mode === 'add' ? (
            <div style={{ display: 'grid', gap: 10 }}>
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
                    paymentMode === 'UPI'
                      ? 'Staff-confirmed UPI payment received'
                      : 'Counter cash received'
                  }
                  maxLength={160}
                  disabled={submitting}
                />
              </label>

              <p className="rd-dw-detail-label" style={{ fontSize: 11, opacity: 0.78 }}>
                {paymentMode === 'UPI'
                  ? 'Staff-confirmed manual UPI top-up. Any real provider reference is recorded automatically when available.'
                  : 'Confirm only after cash payment has actually been received at the counter.'}
              </p>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="rd-dw-modal-feedback is-error" role="alert">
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
              aria-selected={paymentMode === item.id}
              data-testid={`dw-numpad-pay-${item.id.toLowerCase()}`}
              className={`rd-dw-mode-tab ${paymentMode === item.id ? 'is-active' : ''}`}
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

      {/* Stitch Swipe Track (Primary Confirm Action — Supports Swipe, Tap & Enter) */}
      <div className="rd-dw-swipe-footer">
        <div
          id="swipeTrack"
          ref={trackRef}
          className={`rd-dw-swipe-track ${screenClass} ${!isAmountValidForEntry || submitting ? 'is-disabled' : ''}`}
          data-testid="dw-numpad-swipe-track"
          role="button"
          tabIndex={isAmountValidForEntry && !submitting ? 0 : -1}
          aria-disabled={!isAmountValidForEntry || submitting}
          aria-label={
            mode === 'initial'
              ? amountInr === 0
                ? 'Tap or swipe to set ₹0 opening amount'
                : `Tap or swipe to apply ₹${heroFormatted}`
              : mode === 'deduct'
                ? `Tap or swipe to deduct ₹${heroFormatted}`
                : `Tap or swipe to add ₹${heroFormatted}`
          }
          onPointerMove={(e) => handleSwipePointerMove(e.clientX)}
          onPointerUp={handleSwipePointerUp}
          onPointerCancel={handleSwipePointerUp}
          onClick={() => {
            if (isAmountValidForEntry && !submitting) {
              triggerAdvanceFromSwipe();
            }
          }}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && isAmountValidForEntry && !submitting) {
              e.preventDefault();
              triggerAdvanceFromSwipe();
            }
          }}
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
            style={{ transform: `translateX(${Math.round(dragRatio * 180)}px)` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              handleSwipePointerDown(e.clientX);
            }}
          >
            <ArrowRight size={18} />
          </div>
          <p className="rd-dw-swipe-label">
            {mode === 'initial'
              ? amountInr === 0
                ? 'Tap or Swipe to Set ₹0 Opening'
                : `Swipe to Apply ₹${heroFormatted}`
              : mode === 'deduct'
                ? `Swipe to Deduct ₹${heroFormatted}`
                : `Swipe to Add ₹${heroFormatted}`}
          </p>
        </div>
      </div>
    </section>
  );
}
