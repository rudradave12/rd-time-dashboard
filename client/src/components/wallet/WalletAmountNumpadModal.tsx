import React, { useEffect, useState } from 'react';
import { Banknote, Delete, RotateCcw, Smartphone, Wallet, X } from 'lucide-react';
import type { WalletOpeningPaymentMethod } from '@rd-dashboard/shared';
import {
  WALLET_NUMPAD_ADD_PRESETS,
  WALLET_NUMPAD_MAX_INR,
  applyWalletNumpadKey,
  applyWalletNumpadPresetDelta,
  digitsToNumpadAmount,
  formatNumpadDisplayInr,
  numpadAmountToDigits,
  type WalletNumpadKey,
} from '../../utils/walletNumpadModel.ts';
import '../../styles/digital-wallet-home.css';

export interface WalletAmountNumpadModalProps {
  readonly open: boolean;
  readonly title?: string;
  readonly subtitle?: string;
  readonly memberLabel?: string | null;
  readonly currentBalanceInr?: number | null;
  readonly initialAmountInr: number;
  readonly allowZero?: boolean;
  readonly minAmountInr?: number;
  readonly maxAmountInr?: number;
  readonly showPaymentMethod?: boolean;
  readonly initialPaymentMethod?: WalletOpeningPaymentMethod;
  readonly submitLabel?: string;
  readonly submitting?: boolean;
  readonly onClose: () => void;
  readonly onApply: (payload: {
    readonly amountInr: number;
    readonly paymentMethod: WalletOpeningPaymentMethod;
  }) => Promise<void> | void;
}

const KEYPAD_KEYS: readonly { readonly key: WalletNumpadKey; readonly label: string; readonly ariaLabel: string; readonly kind?: 'digit' | 'secondary' }[] = [
  { key: '1', label: '1', ariaLabel: '1' },
  { key: '2', label: '2', ariaLabel: '2' },
  { key: '3', label: '3', ariaLabel: '3' },
  { key: '4', label: '4', ariaLabel: '4' },
  { key: '5', label: '5', ariaLabel: '5' },
  { key: '6', label: '6', ariaLabel: '6' },
  { key: '7', label: '7', ariaLabel: '7' },
  { key: '8', label: '8', ariaLabel: '8' },
  { key: '9', label: '9', ariaLabel: '9' },
  { key: '00', label: '00', ariaLabel: 'Double zero', kind: 'secondary' },
  { key: '0', label: '0', ariaLabel: '0' },
  { key: 'BACKSPACE', label: '⌫', ariaLabel: 'Backspace', kind: 'secondary' },
];

export const WalletAmountNumpadModal: React.FC<WalletAmountNumpadModalProps> = ({
  open,
  title = 'Enter Wallet Amount',
  subtitle = 'Whole rupee amount (max ₹50,000)',
  memberLabel = null,
  currentBalanceInr = null,
  initialAmountInr,
  allowZero = false,
  minAmountInr,
  maxAmountInr = WALLET_NUMPAD_MAX_INR,
  showPaymentMethod = true,
  initialPaymentMethod = 'CASH',
  submitLabel = 'Apply Amount',
  submitting = false,
  onClose,
  onApply,
}) => {
  const [digits, setDigits] = useState<string>(() => numpadAmountToDigits(initialAmountInr, maxAmountInr));
  const [paymentMethod, setPaymentMethod] = useState<WalletOpeningPaymentMethod>(initialPaymentMethod);
  const [cappedNotice, setCappedNotice] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDigits(numpadAmountToDigits(initialAmountInr, maxAmountInr));
    setPaymentMethod(initialPaymentMethod);
    setCappedNotice(false);
    setLocalError(null);
  }, [open, initialAmountInr, initialPaymentMethod, maxAmountInr]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!submitting) onClose();
        return;
      }
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        setDigits((prev) => {
          const next = applyWalletNumpadKey(prev, event.key as WalletNumpadKey, maxAmountInr);
          setCappedNotice(next.capped);
          setLocalError(null);
          return next.digits;
        });
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        setDigits((prev) => {
          const next = applyWalletNumpadKey(prev, 'BACKSPACE', maxAmountInr);
          setCappedNotice(false);
          setLocalError(null);
          return next.digits;
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, maxAmountInr, onClose]);

  if (!open) return null;

  const amountInr = digitsToNumpadAmount(digits, maxAmountInr);
  const effectiveMin = typeof minAmountInr === 'number' ? minAmountInr : allowZero ? 0 : 1;
  const isValidAmount = amountInr >= effectiveMin && amountInr <= maxAmountInr;
  const projectedBalance =
    typeof currentBalanceInr === 'number' ? Math.max(0, Math.round(currentBalanceInr)) + amountInr : null;

  const handleKeyPress = (key: WalletNumpadKey) => {
    const next = applyWalletNumpadKey(digits, key, maxAmountInr);
    setDigits(next.digits);
    setCappedNotice(next.capped);
    setLocalError(null);
  };

  const handlePresetAdd = (deltaInr: number) => {
    const next = applyWalletNumpadPresetDelta(digits, deltaInr, maxAmountInr);
    setDigits(next.digits);
    setCappedNotice(next.capped);
    setLocalError(null);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!isValidAmount) {
      setLocalError(
        `Enter an amount between ₹${effectiveMin.toLocaleString('en-IN')} and ₹${maxAmountInr.toLocaleString('en-IN')}.`,
      );
      return;
    }
    setLocalError(null);
    await onApply({ amountInr, paymentMethod });
  };

  return (
    <div
      className="rd-dw-modal-backdrop rd-dw-numpad-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="dw-custom-numpad-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <section className="rd-dw-numpad-sheet">
        <header className="rd-dw-numpad-header">
          <div className="rd-dw-numpad-title-wrap">
            <span className="rd-dw-numpad-icon" aria-hidden="true">
              <Wallet size={17} />
            </span>
            <div>
              <h3>{title}</h3>
              <p>{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            className="rd-dw-modal-close"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close wallet amount numpad"
            data-testid="dw-numpad-close-btn"
          >
            <X size={18} />
          </button>
        </header>

        {memberLabel && (
          <div className="rd-dw-numpad-member-bar">
            <span className="rd-dw-numpad-member-name">{memberLabel}</span>
            {projectedBalance !== null && (
              <span className="rd-dw-numpad-projected tabular-nums">
                Current {formatNumpadDisplayInr(currentBalanceInr || 0)} → After{' '}
                <strong>{formatNumpadDisplayInr(projectedBalance)}</strong>
              </span>
            )}
          </div>
        )}

        <div className="rd-dw-numpad-display" data-testid="dw-numpad-display">
          <span className="rd-dw-numpad-display-caption">ENTERED AMOUNT</span>
          <strong className="rd-dw-numpad-display-value tabular-nums">
            {formatNumpadDisplayInr(amountInr)}
          </strong>
          {cappedNotice && (
            <span className="rd-dw-numpad-cap-note">
              Maximum allowed per entry is {formatNumpadDisplayInr(maxAmountInr)}.
            </span>
          )}
        </div>

        <div className="rd-dw-numpad-presets" role="group" aria-label="Quick add presets">
          {WALLET_NUMPAD_ADD_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="rd-dw-numpad-preset-btn"
              onClick={() => handlePresetAdd(preset.deltaInr)}
              disabled={submitting}
              data-testid={`dw-numpad-preset-${preset.deltaInr}`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {showPaymentMethod && (
          <div className="rd-dw-numpad-method-row" role="radiogroup" aria-label="Payment method">
            <button
              type="button"
              role="radio"
              aria-checked={paymentMethod === 'CASH'}
              className={`rd-dw-numpad-method-btn ${paymentMethod === 'CASH' ? 'is-active' : ''}`}
              onClick={() => setPaymentMethod('CASH')}
              disabled={submitting}
              data-testid="dw-numpad-method-cash"
            >
              <Banknote size={15} />
              <span>Cash Counter</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={paymentMethod === 'UPI'}
              className={`rd-dw-numpad-method-btn ${paymentMethod === 'UPI' ? 'is-active' : ''}`}
              onClick={() => setPaymentMethod('UPI')}
              disabled={submitting}
              data-testid="dw-numpad-method-upi"
            >
              <Smartphone size={15} />
              <span>UPI Scan</span>
            </button>
          </div>
        )}

        <div className="rd-dw-numpad-grid" role="group" aria-label="Rupee numeric keypad">
          {KEYPAD_KEYS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`rd-dw-numpad-key ${item.kind === 'secondary' ? 'is-secondary' : ''}`}
              onClick={() => handleKeyPress(item.key)}
              disabled={submitting}
              aria-label={item.ariaLabel}
              data-testid={`dw-numpad-key-${item.key}`}
            >
              {item.key === 'BACKSPACE' ? <Delete size={19} aria-hidden="true" /> : item.label}
            </button>
          ))}
        </div>

        {localError && (
          <p className="rd-dw-field-error" role="alert">
            {localError}
          </p>
        )}

        <footer className="rd-dw-numpad-footer">
          <button
            type="button"
            className="rd-dw-numpad-clear-btn"
            onClick={() => handleKeyPress('CLEAR')}
            disabled={submitting || amountInr === 0}
            data-testid="dw-numpad-clear-btn"
          >
            <RotateCcw size={15} />
            <span>Clear</span>
          </button>
          <button
            type="button"
            className="rd-dw-numpad-apply-btn"
            onClick={() => void handleSubmit()}
            disabled={submitting || !isValidAmount}
            data-testid="dw-numpad-apply-btn"
          >
            {submitting ? 'Processing…' : `${submitLabel} · ${formatNumpadDisplayInr(amountInr)}`}
          </button>
        </footer>
      </section>
    </div>
  );
};
