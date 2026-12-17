import { AlertTriangle, Banknote, CreditCard, Split, WifiOff } from 'lucide-react';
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
  readonly totalReceivedInr: number;
  readonly outstandingInr: number;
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
      totalReceivedInr: 0,
      outstandingInr: 0,
      isValid: false,
      error: 'Select at least one setup or food item to calculate payment.',
    };
  }

  if (mode === 'FULL_CASH' || mode === 'FULL_UPI') {
    try {
      const calc = calculatePosPaymentSplit(totalAmountInr, mode);
      const totalReceivedInr = calc.cashAmountInr + calc.upiAmountInr;
      return {
        mode: calc.mode,
        cashAmountInr: calc.cashAmountInr,
        upiAmountInr: calc.upiAmountInr,
        totalReceivedInr,
        outstandingInr: Math.max(0, totalAmountInr - totalReceivedInr),
        isValid: calc.isValid,
        error: null,
      };
    } catch (err) {
      return {
        mode,
        cashAmountInr: 0,
        upiAmountInr: 0,
        totalReceivedInr: 0,
        outstandingInr: totalAmountInr,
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
      upiAmountInr: parsedUpi ?? 0,
      totalReceivedInr: Math.max(0, parsedUpi ?? 0),
      outstandingInr: Math.max(0, totalAmountInr - Math.max(0, parsedUpi ?? 0)),
      isValid: false,
      error: 'Cash amount must be a whole integer INR number.',
    };
  }
  if (parsedUpi === null) {
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: 0,
      totalReceivedInr: Math.max(0, parsedCash),
      outstandingInr: Math.max(0, totalAmountInr - Math.max(0, parsedCash)),
      isValid: false,
      error: 'UPI amount must be a whole integer INR number.',
    };
  }

  const totalReceivedInr = Math.max(0, parsedCash) + Math.max(0, parsedUpi);
  const outstandingInr = Math.max(0, totalAmountInr - totalReceivedInr);
  const check = validatePosPaymentAmounts(totalAmountInr, parsedCash, parsedUpi);
  if (!check.valid) {
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: parsedUpi,
      totalReceivedInr,
      outstandingInr,
      isValid: false,
      error: check.error || 'Cash + UPI must equal the exact bill total.',
    };
  }

  return {
    mode,
    cashAmountInr: parsedCash,
    upiAmountInr: parsedUpi,
    totalReceivedInr,
    outstandingInr: 0,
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
  readonly isOffline?: boolean;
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
  isOffline = false,
  idPrefix = 'pos-builder',
  onChangeMode,
  onChangeCash,
  onChangeUpi,
  onChangeReferenceNote,
}: PosPaymentSplitPanelProps) {
  const parsedState = parsePaymentSplitState(totalAmountInr, mode, cashAmountStr, upiAmountStr);
  const cashVal = Math.max(0, parsedState.cashAmountInr);
  const upiVal = Math.max(0, parsedState.upiAmountInr);
  const offlineBlocksUpi = isOffline && (mode === 'FULL_UPI' || upiVal > 0);

  return (
    <div className="pos-payment-panel rd-pos-pay-panel-v2">
      <div className="rd-pos-pay-panel-head">
        <span className="rd-pos-pay-panel-kicker">PAYMENT METHOD</span>
        <span className="rd-pos-pay-panel-total tabular-nums">Bill Total: ₹{totalAmountInr}</span>
      </div>

      <div className="rd-pos-pay-mode-grid" role="radiogroup" aria-label="Payment method">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'FULL_CASH'}
          disabled={disabled}
          className={`rd-pos-pay-mode-btn ${mode === 'FULL_CASH' ? 'is-active' : ''}`}
          onClick={() => onChangeMode('FULL_CASH')}
          data-testid="pos-pay-mode-cash"
        >
          <Banknote size={16} />
          <span>Full Cash</span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === 'FULL_UPI'}
          disabled={disabled}
          className={`rd-pos-pay-mode-btn ${mode === 'FULL_UPI' ? 'is-active' : ''}`}
          onClick={() => onChangeMode('FULL_UPI')}
          data-testid="pos-pay-mode-upi"
        >
          <CreditCard size={16} />
          <span>Full UPI</span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === 'PARTIAL_CASH_UPI'}
          disabled={disabled}
          className={`rd-pos-pay-mode-btn ${mode === 'PARTIAL_CASH_UPI' ? 'is-active' : ''}`}
          onClick={() => onChangeMode('PARTIAL_CASH_UPI')}
          data-testid="pos-pay-mode-split"
        >
          <Split size={16} />
          <span>Cash + UPI</span>
        </button>
      </div>

      {isOffline && (
        <div
          className={`rd-pos-offline-pay-note ${offlineBlocksUpi ? 'is-warn' : 'is-info'}`}
          role="status"
        >
          {offlineBlocksUpi ? <AlertTriangle size={15} /> : <WifiOff size={15} />}
          <span>
            {offlineBlocksUpi
              ? 'Offline mode: UPI cannot be verified without internet. Switch to Full Cash to save & print now, or reconnect for UPI.'
              : 'Offline mode: Full Cash bill will be saved locally with Pending Sync and synced automatically once back online.'}
          </span>
        </div>
      )}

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

      <div className="rd-pos-pay-breakdown-grid">
        <div className="rd-pos-pay-metric is-cash">
          <span>Cash Received</span>
          <strong className="tabular-nums">₹{cashVal}</strong>
        </div>
        <div className="rd-pos-pay-metric is-upi">
          <span>UPI Received</span>
          <strong className="tabular-nums">₹{upiVal}</strong>
        </div>
        <div className="rd-pos-pay-metric is-total">
          <span>Total Received</span>
          <strong className="tabular-nums">₹{parsedState.totalReceivedInr}</strong>
        </div>
        <div className={`rd-pos-pay-metric ${parsedState.outstandingInr > 0 ? 'is-outstanding' : 'is-settled'}`}>
          <span>Outstanding</span>
          <strong className="tabular-nums">₹{parsedState.outstandingInr}</strong>
        </div>
      </div>

      <div className="booking-field-group" style={{ marginBottom: 0 }}>
        <label className="booking-field-label" htmlFor={`${idPrefix}-pay-note`}>
          Reference Note (Optional)
        </label>
        <input
          id={`${idPrefix}-pay-note`}
          type="text"
          disabled={disabled}
          className="apple-input"
          value={referenceNote}
          onChange={(e) => onChangeReferenceNote(e.target.value)}
          placeholder="UPI reference or counter note"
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
