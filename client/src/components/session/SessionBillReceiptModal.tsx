import { useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Printer, Receipt, AlertTriangle, X } from 'lucide-react';
import type { SessionBill } from '@rd-dashboard/shared';
import { manualPrintSessionBill, type SessionBillPrintOutcome } from '../../services/sessionBillingApi.ts';
import {
  DEFAULT_SESSION_RECEIPT_THEME,
  type SessionReceiptThemeId,
} from '../../utils/sessionReceiptFormatter.ts';
import { useModalScrollLock } from '../../hooks/useModalScrollLock.ts';
import { ReceiptThemePicker } from './ReceiptThemePicker.tsx';
import '../../styles/session-billing.css';
import '../../styles/session-flows-stitch.css';

interface SessionBillReceiptModalProps {
  bill: SessionBill | null;
  mode?: 'POST_CLOSE' | 'HISTORY_VIEW';
  initialNotice?: string | null;
  initialTheme?: SessionReceiptThemeId;
  onClose: () => void;
  onBillUpdated?: (updated: SessionBill) => void;
}

export function formatPrintStatusLabel(status: SessionBill['printStatus']): string {
  if (status === 'PRINTED') return 'PRINTED';
  if (status === 'PRINT_FAILED') return 'PRINT FAILED';
  return 'NOT PRINTED';
}

export function getPrintStatusClass(status: SessionBill['printStatus']): string {
  if (status === 'PRINTED') return 'is-printed';
  if (status === 'PRINT_FAILED') return 'is-print-failed';
  return 'is-not-printed';
}

function formatBillCreatedIst(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function SessionBillReceiptModal({
  bill,
  mode = 'HISTORY_VIEW',
  initialNotice = null,
  initialTheme = DEFAULT_SESSION_RECEIPT_THEME,
  onClose,
  onBillUpdated,
}: SessionBillReceiptModalProps) {
  const [currentBill, setCurrentBill] = useState<SessionBill | null>(bill);
  const [selectedTheme, setSelectedTheme] = useState<SessionReceiptThemeId>(initialTheme);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printOutcome, setPrintOutcome] = useState<SessionBillPrintOutcome | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeBill = currentBill && bill && currentBill.id === bill.id ? currentBill : bill;
  useModalScrollLock(Boolean(activeBill));

  if (!activeBill) return null;

  const isReprintAction = activeBill.printStatus === 'PRINTED' || activeBill.printAttempts > 0;
  const actionLabel = isReprintAction ? 'REPRINT BILL' : 'PRINT BILL';

  const handleManualPrint = async () => {
    if (isPrinting) return;
    setIsPrinting(true);
    setActionError(null);
    try {
      const outcome = await manualPrintSessionBill(activeBill, {
        isReprint: isReprintAction,
        theme: selectedTheme,
      });
      setCurrentBill(outcome.bill);
      setPrintOutcome(outcome);
      onBillUpdated?.(outcome.bill);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to print session bill.');
    } finally {
      setIsPrinting(false);
    }
  };

  return createPortal(
    <div
      className="apple-sheet-backdrop"
      style={{ zIndex: 9500 }}
      data-scroll-lock-overlay="true"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Session bill ${activeBill.billNumber}`}
    >
      <div
        className="apple-sheet session-final-bill-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header" style={{ flexShrink: 0 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span className="apple-sheet-eyebrow">
                {mode === 'POST_CLOSE' ? 'SESSION CLOSED & BILLED' : 'SESSION BILL ARCHIVE'}
              </span>
              <span className={`session-bill-print-badge ${getPrintStatusClass(activeBill.printStatus)}`}>
                {formatPrintStatusLabel(activeBill.printStatus)}
              </span>
            </div>
            <h2 className="apple-sheet-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Receipt size={18} />
              <span>{activeBill.billNumber}</span>
              {activeBill.tokenDisplay && (
                <span className="session-source-chip">{activeBill.tokenDisplay}</span>
              )}
            </h2>
          </div>
          <button type="button" className="apple-close-btn modal-close-btn" onClick={onClose} aria-label="Close session bill">
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" data-scrollable="true" style={{ overflowY: 'auto', flex: 1 }}>
          {initialNotice && (
            <div className="session-food-notice-banner" style={{ marginBottom: '0.85rem' }}>
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{initialNotice}</span>
            </div>
          )}

          {printOutcome && (
            <div
              className={printOutcome.printStatus === 'PRINTED' ? 'session-food-success-banner' : 'session-food-notice-banner'}
              style={{ marginBottom: '0.85rem' }}
            >
              {printOutcome.printStatus === 'PRINTED' ? <CheckCircle2 size={16} /> : <Printer size={16} />}
              <span>
                {printOutcome.printStatus === 'PRINTED'
                  ? `Printed directly on ${printOutcome.deviceName || 'thermal printer'} (${printOutcome.printedAtDisplay}).`
                  : printOutcome.errorMessage || `Print status: ${formatPrintStatusLabel(printOutcome.printStatus)}`}
              </span>
            </div>
          )}

          {activeBill.lastPrintError && !printOutcome && (
            <div className="session-food-notice-banner" style={{ marginBottom: '0.85rem' }}>
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{activeBill.lastPrintError}</span>
            </div>
          )}

          {actionError && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: '0.85rem' }}>
              <span>{actionError}</span>
            </div>
          )}

          <div className="booking-summary-card" style={{ marginBottom: '0.9rem' }}>
            <div className="summary-card-row">
              <span className="summary-card-label">Bill ID</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>{activeBill.billNumber}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Setup</span>
              <span className="summary-card-value">{activeBill.setupNameSnapshot}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Customer</span>
              <span className="summary-card-value">{activeBill.customerNameSnapshot}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Actual Playing Duration</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>{activeBill.actualDurationDisplay}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Bill Date &amp; Time</span>
              <span className="summary-card-value">{formatBillCreatedIst(activeBill.createdAtIso)}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Game Charge</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>₹{activeBill.gameplayAmountInr}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Food Subtotal</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)' }}>₹{activeBill.foodSubtotalInr}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label" style={{ fontWeight: 800, color: 'var(--text-primary)' }}>Total Amount</span>
              <span className="summary-card-value" style={{ fontFamily: 'var(--font-mono)', fontSize: '1.05rem', color: 'var(--accent-emerald)' }}>
                ₹{activeBill.finalTotalInr}
              </span>
            </div>
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <div className="session-food-context-label" style={{ marginBottom: '0.45rem' }}>
              Food Items
            </div>
            {activeBill.items.length === 0 ? (
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: '0.35rem 0' }}>
                No food items ordered (Game Charge only).
              </div>
            ) : (
              <table className="session-final-food-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Qty</th>
                    <th className="num">Rate</th>
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {activeBill.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div>
                          {item.foodNameSnapshot}
                          {item.itemTypeSnapshot === 'ADD_ON' && (
                            <span className="pos-addon-badge" style={{ marginLeft: '0.35rem' }}>Add-on</span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {item.categoryLabelSnapshot}
                        </div>
                        {(item.bookingQuantity > 0 || item.sessionQuantity > 0) && (
                          <span className="session-source-chip">
                            {item.bookingQuantity > 0 ? `Booking: ${item.bookingQuantity}` : ''}
                            {item.bookingQuantity > 0 && item.sessionQuantity > 0 ? ' + ' : ''}
                            {item.sessionQuantity > 0 ? `Session: ${item.sessionQuantity}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="num">{item.quantity}</td>
                      <td className="num">₹{item.unitPriceSnapshotInr}</td>
                      <td className="num"><strong>₹{item.lineTotalInr}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div>
            <div className="session-food-context-label" style={{ marginBottom: '0.55rem' }}>
              58mm Receipt Theme &amp; Preview
            </div>
            <ReceiptThemePicker
              bill={activeBill}
              selectedTheme={selectedTheme}
              onSelectTheme={setSelectedTheme}
              includeLogo={true}
            />
          </div>
        </div>

        <div className="apple-sheet-actions" style={{ padding: '0.85rem 1.25rem 1.1rem', flexShrink: 0, gap: '0.6rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, minHeight: '44px' }}
            onClick={onClose}
          >
            {mode === 'POST_CLOSE' ? 'Done' : 'Close'}
          </button>
          <button
            id="btn-session-bill-manual-print"
            type="button"
            className="btn btn-action-primary"
            style={{ flex: 1, minHeight: '44px' }}
            onClick={handleManualPrint}
            disabled={isPrinting}
          >
            <Printer size={16} />
            <span>{isPrinting ? 'Printing...' : actionLabel}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
