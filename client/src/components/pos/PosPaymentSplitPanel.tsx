import { AlertTriangle, Banknote, Calculator, QrCode, Split, Wallet, WalletCards, WifiOff } from 'lucide-react';
import type { PosPaymentMode, WalletMemberPass } from '@rd-dashboard/shared';
import {
  calculatePosPaymentSplit,
  validatePosPaymentAmounts,
} from '../../utils/posPricing.ts';

export interface PosPaymentSplitStrings {
  readonly cashStr: string;
  readonly upiStr: string;
  readonly walletStr?: string;
}

export interface ParsedPosPaymentState {
  readonly mode: PosPaymentMode;
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly walletAmountInr: number;
  readonly totalReceivedInr: number;
  readonly outstandingInr: number;
  readonly isValid: boolean;
  readonly error: string | null;
}

export function formatInsufficientWalletBalanceMessage(
  availableInr: number,
  requiredInr: number,
): string {
  const safeAvailable = Math.max(0, Math.round(availableInr));
  const safeRemaining = Math.max(0, Math.round(requiredInr) - safeAvailable);
  return `Wallet balance is insufficient. ₹${safeAvailable.toLocaleString('en-IN')} available; ₹${safeRemaining.toLocaleString('en-IN')} remaining. Collect the balance using Cash or UPI.`;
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
  currentWalletStr: string = '0',
): PosPaymentSplitStrings {
  const walletParsed = Math.max(0, parseStrictRupeeStr(currentWalletStr) ?? 0);
  const remainingTarget = Math.max(0, totalAmountInr - walletParsed);
  const parsed = parseStrictRupeeStr(nextCashStr);
  if (parsed !== null && totalAmountInr >= 0 && parsed >= 0 && parsed <= remainingTarget) {
    return {
      cashStr: nextCashStr,
      upiStr: String(remainingTarget - parsed),
      walletStr: currentWalletStr,
    };
  }
  return {
    cashStr: nextCashStr,
    upiStr: prevUpiStr,
    walletStr: currentWalletStr,
  };
}

export function deriveSplitAfterUpiChange(
  totalAmountInr: number,
  nextUpiStr: string,
  prevCashStr: string,
  currentWalletStr: string = '0',
): PosPaymentSplitStrings {
  const walletParsed = Math.max(0, parseStrictRupeeStr(currentWalletStr) ?? 0);
  const remainingTarget = Math.max(0, totalAmountInr - walletParsed);
  const parsed = parseStrictRupeeStr(nextUpiStr);
  if (parsed !== null && totalAmountInr >= 0 && parsed >= 0 && parsed <= remainingTarget) {
    return {
      cashStr: String(remainingTarget - parsed),
      upiStr: nextUpiStr,
      walletStr: currentWalletStr,
    };
  }
  return {
    cashStr: prevCashStr,
    upiStr: nextUpiStr,
    walletStr: currentWalletStr,
  };
}

export function deriveSplitAfterWalletChange(
  totalAmountInr: number,
  nextWalletStr: string,
  prevCashStr: string,
  prevUpiStr: string,
): PosPaymentSplitStrings {
  const parsedWallet = parseStrictRupeeStr(nextWalletStr);
  if (parsedWallet !== null && totalAmountInr >= 0 && parsedWallet >= 0 && parsedWallet <= totalAmountInr) {
    const remaining = totalAmountInr - parsedWallet;
    const prevCash = Math.max(0, parseStrictRupeeStr(prevCashStr) ?? 0);
    const nextCash = Math.min(prevCash, remaining);
    return {
      walletStr: nextWalletStr,
      cashStr: String(nextCash),
      upiStr: String(remaining - nextCash),
    };
  }
  return {
    walletStr: nextWalletStr,
    cashStr: prevCashStr,
    upiStr: prevUpiStr,
  };
}

export function reconcileSplitStringsOnTotalChange(
  totalAmountInr: number,
  mode: PosPaymentMode,
  currentCashStr: string,
  currentWalletStr: string = '0',
  memberBalanceInr?: number,
): PosPaymentSplitStrings {
  if (totalAmountInr <= 0) {
    return { cashStr: '0', upiStr: '0', walletStr: '0' };
  }
  if (mode === 'FULL_CASH') {
    return { cashStr: String(totalAmountInr), upiStr: '0', walletStr: '0' };
  }
  if (mode === 'FULL_UPI') {
    return { cashStr: '0', upiStr: String(totalAmountInr), walletStr: '0' };
  }
  if (mode === 'FULL_WALLET') {
    return { cashStr: '0', upiStr: '0', walletStr: String(totalAmountInr) };
  }
  if (mode === 'PARTIAL_WALLET') {
    const parsedWallet = parseStrictRupeeStr(currentWalletStr);
    const maxCap =
      memberBalanceInr !== undefined
        ? Math.max(0, Math.min(totalAmountInr, memberBalanceInr))
        : totalAmountInr;
    const suggestedWallet =
      parsedWallet !== null && parsedWallet > 0 && parsedWallet <= totalAmountInr
        ? parsedWallet
        : maxCap > 0 && maxCap < totalAmountInr
          ? maxCap
          : Math.max(1, Math.min(totalAmountInr, Math.floor(totalAmountInr / 2) || totalAmountInr));
    const remaining = Math.max(0, totalAmountInr - suggestedWallet);
    const parsedCash = parseStrictRupeeStr(currentCashStr);
    const nextCash =
      parsedCash !== null && parsedCash >= 0 && parsedCash <= remaining ? parsedCash : 0;
    return {
      walletStr: String(suggestedWallet),
      cashStr: String(nextCash),
      upiStr: String(remaining - nextCash),
    };
  }
  const parsedCash = parseStrictRupeeStr(currentCashStr);
  if (parsedCash !== null && parsedCash >= 0 && parsedCash <= totalAmountInr) {
    return {
      cashStr: String(parsedCash),
      upiStr: String(totalAmountInr - parsedCash),
      walletStr: '0',
    };
  }
  return { cashStr: '0', upiStr: String(totalAmountInr), walletStr: '0' };
}

export function parsePaymentSplitState(
  totalAmountInr: number,
  mode: PosPaymentMode,
  cashAmountStr: string,
  upiAmountStr: string,
  walletAmountStr: string = '0',
  memberWalletBalanceInr?: number,
  selectedMember?: Pick<WalletMemberPass, 'status' | 'memberCode'> | null,
): ParsedPosPaymentState {
  if (!Number.isSafeInteger(totalAmountInr) || totalAmountInr < 0) {
    return {
      mode,
      cashAmountInr: 0,
      upiAmountInr: 0,
      walletAmountInr: 0,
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
        walletAmountInr: 0,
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
        walletAmountInr: 0,
        totalReceivedInr: 0,
        outstandingInr: totalAmountInr,
        isValid: false,
        error: err instanceof Error ? err.message : 'Invalid payment mode.',
      };
    }
  }

  if (mode === 'FULL_WALLET') {
    if (selectedMember === null) {
      return {
        mode,
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: totalAmountInr,
        totalReceivedInr: totalAmountInr,
        outstandingInr: 0,
        isValid: false,
        error: 'Select a Digital Wallet member card first for Wallet settlement.',
      };
    }
    if (selectedMember && (selectedMember.status === 'BLOCKED' || selectedMember.status === 'EXPIRED')) {
      return {
        mode,
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: totalAmountInr,
        totalReceivedInr: totalAmountInr,
        outstandingInr: 0,
        isValid: false,
        error: `Member ${selectedMember.memberCode} is ${selectedMember.status}. Renew or choose another card.`,
      };
    }
    if (memberWalletBalanceInr !== undefined && totalAmountInr > memberWalletBalanceInr) {
      return {
        mode,
        cashAmountInr: 0,
        upiAmountInr: 0,
        walletAmountInr: totalAmountInr,
        totalReceivedInr: totalAmountInr,
        outstandingInr: 0,
        isValid: false,
        error: formatInsufficientWalletBalanceMessage(memberWalletBalanceInr, totalAmountInr),
      };
    }
    return {
      mode: 'FULL_WALLET',
      cashAmountInr: 0,
      upiAmountInr: 0,
      walletAmountInr: totalAmountInr,
      totalReceivedInr: totalAmountInr,
      outstandingInr: 0,
      isValid: true,
      error: null,
    };
  }

  const parsedCash = parseStrictRupeeStr(cashAmountStr);
  const parsedUpi = parseStrictRupeeStr(upiAmountStr);
  const parsedWallet = mode === 'PARTIAL_WALLET' ? parseStrictRupeeStr(walletAmountStr) : 0;

  if (parsedWallet === null) {
    const fallbackSum = Math.max(0, parsedCash ?? 0) + Math.max(0, parsedUpi ?? 0);
    return {
      mode,
      cashAmountInr: parsedCash ?? 0,
      upiAmountInr: parsedUpi ?? 0,
      walletAmountInr: 0,
      totalReceivedInr: fallbackSum,
      outstandingInr: Math.max(0, totalAmountInr - fallbackSum),
      isValid: false,
      error: 'Wallet amount must be a whole integer INR number.',
    };
  }
  if (parsedCash === null) {
    const fallbackSum = Math.max(0, parsedWallet) + Math.max(0, parsedUpi ?? 0);
    return {
      mode,
      cashAmountInr: 0,
      upiAmountInr: parsedUpi ?? 0,
      walletAmountInr: parsedWallet,
      totalReceivedInr: fallbackSum,
      outstandingInr: Math.max(0, totalAmountInr - fallbackSum),
      isValid: false,
      error: 'Cash amount must be a whole integer INR number.',
    };
  }
  if (parsedUpi === null) {
    const fallbackSum = Math.max(0, parsedWallet) + Math.max(0, parsedCash);
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: 0,
      walletAmountInr: parsedWallet,
      totalReceivedInr: fallbackSum,
      outstandingInr: Math.max(0, totalAmountInr - fallbackSum),
      isValid: false,
      error: 'UPI amount must be a whole integer INR number.',
    };
  }

  const totalReceivedInr = Math.max(0, parsedCash) + Math.max(0, parsedUpi) + Math.max(0, parsedWallet);
  const outstandingInr = Math.max(0, totalAmountInr - totalReceivedInr);

  if (mode === 'PARTIAL_WALLET') {
    if (selectedMember === null) {
      return {
        mode,
        cashAmountInr: parsedCash,
        upiAmountInr: parsedUpi,
        walletAmountInr: parsedWallet,
        totalReceivedInr,
        outstandingInr,
        isValid: false,
        error: 'Select a Digital Wallet member card first for Wallet + Split.',
      };
    }
    if (selectedMember && (selectedMember.status === 'BLOCKED' || selectedMember.status === 'EXPIRED')) {
      return {
        mode,
        cashAmountInr: parsedCash,
        upiAmountInr: parsedUpi,
        walletAmountInr: parsedWallet,
        totalReceivedInr,
        outstandingInr,
        isValid: false,
        error: `Member ${selectedMember.memberCode} is ${selectedMember.status}. Renew or choose another card.`,
      };
    }
    if (totalAmountInr > 0 && parsedWallet <= 0) {
      return {
        mode,
        cashAmountInr: parsedCash,
        upiAmountInr: parsedUpi,
        walletAmountInr: parsedWallet,
        totalReceivedInr,
        outstandingInr,
        isValid: false,
        error: 'Wallet portion must be at least ₹1 in Wallet + Split mode.',
      };
    }
    if (memberWalletBalanceInr !== undefined && parsedWallet > memberWalletBalanceInr) {
      return {
        mode,
        cashAmountInr: parsedCash,
        upiAmountInr: parsedUpi,
        walletAmountInr: parsedWallet,
        totalReceivedInr,
        outstandingInr,
        isValid: false,
        error: formatInsufficientWalletBalanceMessage(memberWalletBalanceInr, totalAmountInr),
      };
    }
  }

  const check = validatePosPaymentAmounts(totalAmountInr, parsedCash, parsedUpi, parsedWallet);
  if (!check.valid) {
    return {
      mode,
      cashAmountInr: parsedCash,
      upiAmountInr: parsedUpi,
      walletAmountInr: parsedWallet,
      totalReceivedInr,
      outstandingInr,
      isValid: false,
      error: check.error || 'Payment breakdown must equal the exact bill total.',
    };
  }

  return {
    mode,
    cashAmountInr: parsedCash,
    upiAmountInr: parsedUpi,
    walletAmountInr: parsedWallet,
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
  readonly walletAmountStr?: string;
  readonly referenceNote: string;
  readonly disabled?: boolean;
  readonly isOffline?: boolean;
  readonly surface?: 'light' | 'dark';
  readonly idPrefix?: string;
  readonly walletEnabled?: boolean;
  readonly hideHeaderTotal?: boolean;
  readonly hideMemberStrip?: boolean;
  readonly selectedMember?: WalletMemberPass | null;
  readonly onChangeMode: (mode: PosPaymentMode) => void;
  readonly onChangeCash: (value: string) => void;
  readonly onChangeUpi: (value: string) => void;
  readonly onChangeWallet?: (value: string) => void;
  readonly onChangeReferenceNote: (value: string) => void;
  readonly onQuickTopupClick?: () => void;
}

export function PosPaymentSplitPanel({
  totalAmountInr,
  mode,
  cashAmountStr,
  upiAmountStr,
  walletAmountStr = '0',
  referenceNote,
  disabled = false,
  isOffline = false,
  surface = 'light',
  idPrefix = 'pos-builder',
  walletEnabled = false,
  hideHeaderTotal = false,
  hideMemberStrip = false,
  selectedMember,
  onChangeMode,
  onChangeCash,
  onChangeUpi,
  onChangeWallet,
  onChangeReferenceNote,
  onQuickTopupClick,
}: PosPaymentSplitPanelProps) {
  const memberBalance = selectedMember ? selectedMember.balanceInr : undefined;
  const parsedState = parsePaymentSplitState(
    totalAmountInr,
    mode,
    cashAmountStr,
    upiAmountStr,
    walletAmountStr,
    memberBalance,
    walletEnabled ? selectedMember ?? null : undefined,
  );
  const cashVal = Math.max(0, parsedState.cashAmountInr);
  const upiVal = Math.max(0, parsedState.upiAmountInr);
  const walletVal = Math.max(0, parsedState.walletAmountInr);
  const isWalletMode = mode === 'FULL_WALLET' || mode === 'PARTIAL_WALLET';
  const isMemberWalletBlocked = Boolean(
    selectedMember && (selectedMember.status === 'BLOCKED' || selectedMember.status === 'EXPIRED'),
  );
  const offlineBlocksUpi = isOffline && (mode === 'FULL_UPI' || upiVal > 0);
  const offlineBlocksWallet = isOffline && (isWalletMode || walletVal > 0);
  const isDark = surface === 'dark';
  const showReferenceNote =
    !isDark || mode === 'FULL_UPI' || mode === 'PARTIAL_CASH_UPI' || mode === 'PARTIAL_WALLET';
  const shortfallInr =
    selectedMember && walletVal > selectedMember.balanceInr
      ? walletVal - selectedMember.balanceInr
      : 0;

  return (
    <div className={`pos-payment-panel rd-pos-pay-panel-v2 ${isDark ? 'is-dark rd-pos-dark-surface' : ''}`}>
      <div className="rd-pos-pay-panel-head">
        <span className="rd-pos-pay-panel-kicker">SELECT PAYMENT METHOD</span>
        {!hideHeaderTotal && (
          <span className="rd-pos-pay-panel-total tabular-nums">Payable: ₹{totalAmountInr}</span>
        )}
      </div>

      <div
        className="rd-pos-pay-mode-grid has-wallet"
        role="radiogroup"
        aria-label="Payment method"
      >
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'FULL_CASH'}
          disabled={disabled}
          className={`rd-pos-pay-mode-btn ${mode === 'FULL_CASH' ? 'is-active' : ''}`}
          onClick={() => onChangeMode('FULL_CASH')}
          data-testid="pos-pay-mode-cash"
        >
          <span className="rd-pos-pay-mode-ico" aria-hidden="true">
            <Banknote size={19} />
          </span>
          <span className="rd-pos-pay-mode-copy">
            <strong>Cash</strong>
            {isDark && <small>Counter cash</small>}
          </span>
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
          <span className="rd-pos-pay-mode-ico" aria-hidden="true">
            <QrCode size={19} />
          </span>
          <span className="rd-pos-pay-mode-copy">
            <strong>UPI</strong>
            {isDark && <small>Instant QR / UPI</small>}
          </span>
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
          <span className="rd-pos-pay-mode-ico" aria-hidden="true">
            <Split size={19} />
          </span>
          <span className="rd-pos-pay-mode-copy">
            <strong>Cash + UPI</strong>
            {isDark && <small>Split payment</small>}
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === 'PARTIAL_WALLET'}
          disabled={disabled || !walletEnabled || isMemberWalletBlocked}
          aria-disabled={disabled || !walletEnabled || isMemberWalletBlocked}
          title={
            !walletEnabled
              ? 'Wallet + Split bill settlement activates after the atomic POS wallet migration is applied.'
              : isMemberWalletBlocked && selectedMember
                ? `Pass is ${selectedMember.status.toLowerCase()}.`
                : 'Pay part with Wallet and the balance with Cash or UPI.'
          }
          className={`rd-pos-pay-mode-btn is-wallet ${mode === 'PARTIAL_WALLET' ? 'is-active' : ''}`}
          onClick={() => {
            if (!walletEnabled || isMemberWalletBlocked) return;
            onChangeMode('PARTIAL_WALLET');
          }}
          data-testid="pos-pay-mode-partial-wallet"
        >
          <span className="rd-pos-pay-mode-ico" aria-hidden="true">
            <WalletCards size={19} />
          </span>
          <span className="rd-pos-pay-mode-copy">
            <strong>Wallet + Split</strong>
            {isDark && (
              <small>
                {!walletEnabled
                  ? 'Unavailable yet'
                  : isMemberWalletBlocked && selectedMember
                    ? `Pass ${selectedMember.status.toLowerCase()}`
                    : selectedMember
                      ? `Bal ₹${selectedMember.balanceInr.toLocaleString('en-IN')}`
                      : 'Wallet + Cash / UPI'}
              </small>
            )}
          </span>
        </button>
      </div>

      {isOffline && (
        <div
          className={`rd-pos-offline-pay-note ${offlineBlocksUpi || offlineBlocksWallet ? 'is-warn' : 'is-info'}`}
          role="status"
        >
          {offlineBlocksUpi || offlineBlocksWallet ? <AlertTriangle size={15} /> : <WifiOff size={15} />}
          <span>
            {offlineBlocksWallet
              ? 'Offline mode: Digital Wallet debits require an active internet connection so card balance stays authoritative.'
              : offlineBlocksUpi
                ? 'Offline mode: UPI cannot be verified without internet. Switch to Cash to save & print now, or reconnect for UPI.'
                : 'Offline mode: Cash bill will be saved locally with Pending Sync and synced automatically once back online.'}
          </span>
        </div>
      )}

      {!hideMemberStrip && walletEnabled && selectedMember && (isWalletMode || onQuickTopupClick) && (
        <div className="rd-pos-wallet-member-strip" data-testid="pos-pay-wallet-strip">
          <div className="rd-pos-wallet-member-info">
            <Wallet size={15} />
            <span>
              <strong>{selectedMember.memberCode}</strong> · {selectedMember.fullName} · Available{' '}
              <strong className="tabular-nums">
                ₹{selectedMember.balanceInr.toLocaleString('en-IN')}
              </strong>
            </span>
          </div>
          {onQuickTopupClick && (
            <button
              type="button"
              className="rd-pos-wallet-topup-chip"
              onClick={onQuickTopupClick}
              disabled={disabled || isOffline}
              data-testid="pos-pay-topup-numpad-btn"
            >
              <Calculator size={13} />
              <span>
                {shortfallInr > 0
                  ? `Top Up +₹${shortfallInr.toLocaleString('en-IN')} (Numpad)`
                  : 'Top Up via Numpad'}
              </span>
            </button>
          )}
        </div>
      )}

      {(mode === 'PARTIAL_CASH_UPI' || mode === 'PARTIAL_WALLET') && (
        <div
          className={`rd-pos-pay-split-inputs ${mode === 'PARTIAL_WALLET' ? 'is-3col' : 'booking-grid-2'}`}
          data-testid="pos-split-inputs"
        >
          {mode === 'PARTIAL_WALLET' && (
            <div className="booking-field-group" style={{ marginBottom: 0 }}>
              <label className="booking-field-label" htmlFor={`${idPrefix}-wallet-input`}>
                Wallet Debit (₹)
              </label>
              <input
                id={`${idPrefix}-wallet-input`}
                type="number"
                min={0}
                max={totalAmountInr}
                step={1}
                disabled={disabled}
                className={`apple-input ${isDark ? 'rd-pos-dark-input' : ''}`}
                value={walletAmountStr}
                onChange={(e) => onChangeWallet?.(e.target.value)}
                placeholder="0"
                data-testid="pos-split-wallet-input"
              />
            </div>
          )}
          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor={`${idPrefix}-cash-input`}>
              Cash Amount (₹)
            </label>
            <input
              id={`${idPrefix}-cash-input`}
              type="number"
              min={0}
              max={totalAmountInr}
              step={1}
              disabled={disabled}
              className={`apple-input ${isDark ? 'rd-pos-dark-input' : ''}`}
              value={cashAmountStr}
              onChange={(e) => onChangeCash(e.target.value)}
              placeholder="0"
            />
          </div>
          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor={`${idPrefix}-upi-input`}>
              UPI Amount (₹)
            </label>
            <input
              id={`${idPrefix}-upi-input`}
              type="number"
              min={0}
              max={totalAmountInr}
              step={1}
              disabled={disabled}
              className={`apple-input ${isDark ? 'rd-pos-dark-input' : ''}`}
              value={upiAmountStr}
              onChange={(e) => onChangeUpi(e.target.value)}
              placeholder={String(totalAmountInr)}
            />
          </div>
        </div>
      )}

      <div className={`rd-pos-pay-breakdown-grid ${walletEnabled || walletVal > 0 ? 'has-wallet' : ''}`}>
        {(walletEnabled || walletVal > 0) && (
          <div className="rd-pos-pay-metric is-wallet">
            <span>Wallet</span>
            <strong className="tabular-nums">₹{walletVal}</strong>
          </div>
        )}
        <div className="rd-pos-pay-metric is-cash">
          <span>Cash</span>
          <strong className="tabular-nums">₹{cashVal}</strong>
        </div>
        <div className="rd-pos-pay-metric is-upi">
          <span>UPI</span>
          <strong className="tabular-nums">₹{upiVal}</strong>
        </div>
        <div className="rd-pos-pay-metric is-total">
          <span>Received</span>
          <strong className="tabular-nums">₹{parsedState.totalReceivedInr}</strong>
        </div>
        <div
          className={`rd-pos-pay-metric ${parsedState.outstandingInr > 0 ? 'is-outstanding' : 'is-settled'}`}
          data-testid="pos-pay-outstanding-tile"
        >
          <span>{parsedState.outstandingInr > 0 ? 'Remaining' : 'Balance'}</span>
          <strong className="tabular-nums">₹{parsedState.outstandingInr}</strong>
        </div>
      </div>

      {showReferenceNote && (
        <div className="booking-field-group" style={{ marginBottom: 0 }}>
          <label className="booking-field-label" htmlFor={`${idPrefix}-pay-note`}>
            Counter Note (Optional)
          </label>
          <input
            id={`${idPrefix}-pay-note`}
            type="text"
            disabled={disabled}
            className={`apple-input ${isDark ? 'rd-pos-dark-input' : ''}`}
            value={referenceNote}
            onChange={(e) => onChangeReferenceNote(e.target.value)}
            placeholder="Optional counter note"
            maxLength={80}
          />
        </div>
      )}

      {!parsedState.isValid && totalAmountInr >= 0 && parsedState.error && (
        <div className="apple-error-banner rd-pos-dark-error" role="alert" style={{ marginBottom: 0 }}>
          <span>{parsedState.error}</span>
        </div>
      )}
    </div>
  );
}


