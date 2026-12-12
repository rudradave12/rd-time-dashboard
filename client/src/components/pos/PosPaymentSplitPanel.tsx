import { Banknote, CreditCard, Split } from 'lucide-react';
import type { PosPaymentMode } from '@rd-dashboard/shared';
import {
  calculatePosPaymentSplit,
  validatePosPaymentAmounts,
} from '../../utils/posPricing.ts';

export interface PosPaymentSplitStrings {
  readonly cashStr: string;
  readonly upiStr: string;
}

export interface ParsedPosPaymentState {
  readonly mode: PosPaymentMode;
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly isValid: boolean;
  readonly error: string | null;
}

function parseStrictRupeeStr(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function deriveSplitAfterCashChange(
  totalAmountInr: number,
  nextCashStr: string,
  prevUpiStr: string,
): PosPaymentSplitStrings {
  const parsed = parseStrictRupeeStr(nextCashStr);
  if (parsed !== null && totalAmountInr > 0 && parsed >= 0 && parsed <= totalAmountInr) {
    return {
      cashStr: nextCashStr,
      upiStr: String(totalAmountInr - parsed),
    };
  }
  return {
    cashStr: nextCashStr,
    upiStr: prevUpiStr,
  };
}

export function deriveSplitAfterUpiChange(
  totalAmountInr: number,
  nextUpiStr: string,
  prevCashStr: string,
): PosPaymentSplitStrings {
  const parsed = parseStrictRupeeStr(nextUpiStr);
  if (parsed !== null && totalAmountInr > 0 && parsed >= 0 && parsed <= totalAmountInr) {
    return {
      cashStr: String(totalAmountInr - parsed),
      upiStr: nextUpiStr,
    };
  }
  return {
    cashStr: prevCashStr,
    upiStr: nextUpiStr,
  };
}

export function reconcileSplitStringsOnTotalChange(
  totalAmountInr: number,
  mode: PosPaymentMode,
  currentCashStr: string,
): PosPaymentSplitStrings {
  if (totalAmountInr <= 0) {
    return { cashStr: '0', upiStr: '0' };
  }
  if (mode === 'FULL_CASH') {
    return { cashStr: String(totalAmountInr), upiStr: '0' };
  }
  if (mode === 'FULL_UPI') {
    return { cashStr: '0', upiStr: String(totalAmountInr) };
  }
  const parsedCash = parseStrictRupeeStr(currentCashStr);
  if (parsedCash !== null && parsedCash >= 0 && parsedCash <= totalAmountInr) {
    return {
      cashStr: String(parsedCash),
      upiStr: String(totalAmountInr - parsedCash),
    };
  }
  return { cashStr: '0', upiStr: String(totalAmountInr) };
}

export function parsePaymentSplitState(
  totalAmountInr: number,
  mode: PosPaymentMode,
  cashAmountStr: string,
  upiAmountStr: string,
): ParsedPosPaymentState {
  if (!Number.isSafeInteger(totalAmountInr) || totalAmountInr <= 0) {
    return {
      mode,
      cashAmountInr: 0,
      upiAmountInr: 0,
      isValid: false,
      error: 'Select at least one setup to calculate payment.',
    };
  }

  if (mode === 'FULL_CASH' || mode === 'FULL_UPI') {
    try {
      const calc = calculatePosPaymentSplit(totalAmountInr, mode);
      return {
        mode: calc.mode,
        cashAmountInr: calc.cashAmountInr,
        upiAmountInr: calc.upiAmountInr,
        isValid: calc.isValid,
        error: null,
      };
    } catch (err) {
      return {
        mode,
        cashAmountInr: 0,
        upiAmountInr: 0,
        isValid: false,
        error: err instanceof Error ? err.message : 'Invalid payment mode.',
      };
    }
  }

  const parsedCash = parseStrictRupeeStr(cashAmountStr);
  const parsedUpi = parseStrictRupeeStr(upiAmountStr);
  if (parsedCash === null) {
    return {
      mode,
      cashAmountInr: 0,
      upiAmountInr: 0,
      isValid: false,
      error: 'Cash amount must be a whole integer INR number.',
    };
  }
  if (parsedUpi === null) {
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: 0,
      isValid: false,
      error: 'UPI amount must be a whole integer INR number.',
    };
  }

  const check = validatePosPaymentAmounts(totalAmountInr, parsedCash, parsedUpi);
  if (!check.valid) {
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: parsedUpi,
      isValid: false,
      error: check.error || 'Cash + UPI must equal the exact bill total.',
    };
  }

  return {
    mode,
    cashAmountInr: parsedCash,
    upiAmountInr: parsedUpi,
    isValid: true,
    error: null,
  };
}

export interface PosPaymentSplitPanelProps {
  readonly totalAmountInr: number;
  readonly mode: PosPaymentMode;
  readonly cashAmountStr: string;
  readonly upiAmountStr: string;
  readonly referenceNote: string;
  readonly disabled?: boolean;
  readonly idPrefix?: string;
  readonly onChangeMode: (mode: PosPaymentMode) => void;
  readonly onChangeCash: (value: string) => void;
  readonly onChangeUpi: (value: string) => void;
  readonly onChangeReferenceNote: (value: string) => void;
}

export function PosPaymentSplitPanel({
  totalAmountInr,
  mode,
  cashAmountStr,
  upiAmountStr,
  referenceNote,
  disabled = false,
  idPrefix = 'pos-builder',
  onChangeMode,
  onChangeCash,
  onChangeUpi,
  onChangeReferenceNote,
}: PosPaymentSplitPanelProps) {
  const parsedState = parsePaymentSplitState(totalAmountInr, mode, cashAmountStr, upiAmountStr);

  return (
    <div className="pos-payment-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', gap: '0.5rem', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 800, color: 'var(--text-secondary)', letterSpacing: '0.06em' }}>
          PAYMENT METHOD (PAID AT BILLING)
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, color: 'var(--text-primary)' }}>
          Total: ₹{totalAmountInr}
        </span>
      </div>

      <div className="pos-payment-mode-tabs" role="radiogroup" aria-label="Payment method">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'FULL_UPI'}
          disabled={disabled}
          className={`btn compact ${mode === 'FULL_UPI' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => onChangeMode('FULL_UPI')}
        >
          <CreditCard size={14} />
          <span>Full UPI</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'FULL_CASH'}
          disabled={disabled}
          className={`btn compact ${mode === 'FULL_CASH' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => onChangeMode('FULL_CASH')}
        >
          <Banknote size={14} />
          <span>Full Cash</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'PARTIAL_CASH_UPI'}
          disabled={disabled}
          className={`btn compact ${mode === 'PARTIAL_CASH_UPI' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => onChangeMode('PARTIAL_CASH_UPI')}
        >
          <Split size={14} />
          <span>Cash + UPI</span>
        </button>
      </div>

      {mode === 'PARTIAL_CASH_UPI' && (
        <div className="booking-grid-2">
          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor={`${idPrefix}-cash-input`}>
              Cash Received (INR)
            </label>
            <input
              id={`${idPrefix}-cash-input`}
              type="number"
              min={0}
              max={totalAmountInr}
              step={1}
              disabled={disabled}
              className="apple-input"
              value={cashAmountStr}
              onChange={(e) => onChangeCash(e.target.value)}
              placeholder="0"
            />
          </div>
          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor={`${idPrefix}-upi-input`}>
              UPI Received (INR)
            </label>
            <input
              id={`${idPrefix}-upi-input`}
              type="number"
              min={0}
              max={totalAmountInr}
              step={1}
              disabled={disabled}
              className="apple-input"
              value={upiAmountStr}
              onChange={(e) => onChangeUpi(e.target.value)}
              placeholder={String(totalAmountInr)}
            />
          </div>
        </div>
      )}

      <div className="pos-payment-split-preview">
        <div>
          <span style={{ display: 'block', fontSize: '0.67rem', color: 'var(--text-muted)' }}>CASH COLLECTED</span>
          <strong style={{ color: 'var(--accent-emerald)' }}>
            ₹{parsedState.isValid ? parsedState.cashAmountInr : Math.max(0, parsedState.cashAmountInr)}
          </strong>
        </div>
        <div>
          <span style={{ display: 'block', fontSize: '0.67rem', color: 'var(--text-muted)' }}>UPI COLLECTED</span>
          <strong style={{ color: 'var(--accent-cyan)' }}>
            ₹{parsedState.isValid ? parsedState.upiAmountInr : Math.max(0, parsedState.upiAmountInr)}
          </strong>
        </div>
      </div>

      <div className="booking-field-group" style={{ marginBottom: 0 }}>
        <label className="booking-field-label" htmlFor={`${idPrefix}-pay-note`}>
          Payment Reference Note (Optional)
        </label>
        <input
          id={`${idPrefix}-pay-note`}
          type="text"
          disabled={disabled}
          className="apple-input"
          value={referenceNote}
          onChange={(e) => onChangeReferenceNote(e.target.value)}
          placeholder="UPI txn reference or counter note"
          maxLength={80}
        />
      </div>

      {!parsedState.isValid && totalAmountInr > 0 && parsedState.error && (
        <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
          <span>{parsedState.error}</span>
        </div>
      )}
    </div>
  );
}
