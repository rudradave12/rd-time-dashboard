import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ShieldAlert, Trash2, X } from 'lucide-react';
import type {
  PosBill,
  PosBillDeleteInput,
  PosBillDeleteResult,
  PosPaymentMode,
} from '@rd-dashboard/shared';
import { deletePosBill } from '../../services/posApi.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';

export interface PosBillDeleteModalProps {
  readonly bill: PosBill | null;
  readonly onClose: () => void;
  readonly onDeleted: (result: PosBillDeleteResult) => void;
  /** Optional executor override for preview/demo workspaces */
  readonly onDeleteOverride?: (input: PosBillDeleteInput) => Promise<PosBillDeleteResult>;
}

function makeDeleteMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `posdel_${crypto.randomUUID()}`;
  }
  return `posdel_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function formatPaymentMethodLabel(mode: PosPaymentMode): string {
  if (mode === 'FULL_CASH') return 'Cash';
  if (mode === 'FULL_UPI') return 'UPI';
  if (mode === 'FULL_WALLET') return 'Wallet';
  if (mode === 'PARTIAL_WALLET') return 'Wallet + Split';
  return 'Cash + UPI';
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function PosBillDeleteModal({
  bill,
  onClose,
  onDeleted,
  onDeleteOverride,
}: PosBillDeleteModalProps) {
  const [acknowledged, setAcknowledged] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const mutationIdRef = useRef<string>(makeDeleteMutationId());
  const submitLockRef = useRef<boolean>(false);

  useEffect(() => {
    setAcknowledged(false);
    setDeleteError(null);
    mutationIdRef.current = makeDeleteMutationId();
  }, [bill]);

  useEffect(() => {
    if (!bill || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDeleting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bill, isDeleting, onClose]);

  if (!bill) return null;

  const isSettledBill =
    bill.paymentStatus === 'PAID'
    && bill.syncStatus !== 'PENDING_SYNC'
    && !bill.id.startsWith('offline_');
  const canConfirmDelete = acknowledged && !isDeleting;

  const handleConfirmDelete = async () => {
    if (submitLockRef.current || !canConfirmDelete) return;
    submitLockRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);

    try {
      const payload: PosBillDeleteInput = {
        billId: bill.id,
        expectedVersion: bill.version,
        acknowledged: true,
        mutationId: mutationIdRef.current,
      };
      const executor = onDeleteOverride ?? deletePosBill;
      const result = await executor(payload);
      onDeleted(result);
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : 'Unable to permanently delete POS bill.',
      );
    } finally {
      submitLockRef.current = false;
      setIsDeleting(false);
    }
  };

  const dialogContent = (
    <div
      className="pos-del-backdrop"
      data-scroll-lock-overlay="true"
      data-testid="pos-bill-delete-modal"
      onClick={() => {
        if (!isDeleting) onClose();
      }}
    >
      <div
        className="pos-del-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-delete-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Charcoal Permanent Action Header */}
        <header className="pos-del-header">
          <div className="pos-del-header-left">
            <div className="pos-del-eyebrow-row">
              <span className="pos-del-eyebrow">
                <ShieldAlert size={12} />
                <span>PERMANENT ACTION</span>
              </span>
              <span className="pos-del-id-chip tabular-nums">{bill.billNumber}</span>
            </div>
            <h2 id="pos-delete-modal-title" className="pos-del-title">
              Permanently Delete POS Bill
            </h2>
          </div>

          <button
            type="button"
            className="pos-del-close-btn"
            disabled={isDeleting}
            onClick={onClose}
            aria-label="Close permanent delete confirmation"
          >
            <X size={18} />
          </button>
        </header>

        <div className="pos-del-body">
          {/* Compact Bill Financial Summary */}
          <section className="pos-del-summary-card" aria-label="Bill summary to delete">
            <div className="pos-del-summary-hero">
              <div>
                <span className="pos-del-summary-kicker">TOTAL BILL AMOUNT</span>
                <strong className="pos-del-summary-total tabular-nums">
                  {formatInr(bill.totalAmountInr)}
                </strong>
              </div>
              <span className={`pos-del-status-pill ${isSettledBill ? 'is-settled' : 'is-unpaid'}`}>
                {isSettledBill ? 'Paid · Settled' : 'Pending Sync'}
              </span>
            </div>

            <div className="pos-del-grid">
              <div className="pos-del-cell">
                <span>POS Bill ID</span>
                <strong className="tabular-nums">{bill.billNumber}</strong>
              </div>
              <div className="pos-del-cell">
                <span>Bill Date</span>
                <strong>{formatIstReportDate(bill.businessDate)}</strong>
              </div>
              <div className="pos-del-cell">
                <span>Customer</span>
                <strong>
                  {bill.customerName || 'Walk-in Customer'}
                  {bill.customerPhone ? ` · ${bill.customerPhone}` : ''}
                </strong>
              </div>
              <div className="pos-del-cell">
                <span>Payment Method</span>
                <strong>{formatPaymentMethodLabel(bill.paymentMode)}</strong>
              </div>
              {(bill.walletAmountInr ?? 0) > 0 && (
                <div className="pos-del-cell">
                  <span>Wallet Debited</span>
                  <strong className="tabular-nums">{formatInr(bill.walletAmountInr ?? 0)}</strong>
                </div>
              )}
              <div className="pos-del-cell">
                <span>Cash Received</span>
                <strong className="tabular-nums">{formatInr(bill.cashAmountInr)}</strong>
              </div>
              <div className="pos-del-cell">
                <span>UPI Received</span>
                <strong className="tabular-nums">{formatInr(bill.upiAmountInr)}</strong>
              </div>
            </div>
          </section>

          {/* Concise Operational Impact Warning */}
          <div className="pos-del-warning-box" role="note">
            <AlertTriangle size={16} className="pos-del-warning-ico" />
            <p>
              {isSettledBill ? (
                <>
                  Removing <strong>{bill.billNumber}</strong> permanently clears it from POS Bills,
                  Today&apos;s Bills, Today&apos;s Collection, and POS Financials (deducting{' '}
                  <strong>{formatInr(bill.totalAmountInr)}</strong>). An immutable audit record is
                  retained for accounting reconciliation and <strong>{bill.billNumber}</strong> will
                  never be reused.
                </>
              ) : (
                <>
                  Deleting <strong>{bill.billNumber}</strong> permanently removes this unsynced bill
                  and cancels any queued sync or print jobs. This action cannot be undone.
                </>
              )}
            </p>
          </div>

          {/* Single Mandatory Unchecked Confirmation Checkbox */}
          <label
            className={`pos-del-ack-box ${acknowledged ? 'is-checked' : ''}`}
            htmlFor="pos-delete-confirm-checkbox"
          >
            <input
              id="pos-delete-confirm-checkbox"
              data-testid="pos-delete-confirm-checkbox"
              type="checkbox"
              checked={acknowledged}
              disabled={isDeleting}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            <span>
              {isSettledBill ? (
                <>
                  I understand that deleting settled bill <strong>{bill.billNumber}</strong> (
                  {formatInr(bill.totalAmountInr)}) permanently removes it from active sales and
                  collections while keeping an accounting audit record, and cannot be undone.
                </>
              ) : (
                <>
                  I confirm permanent deletion of POS bill <strong>{bill.billNumber}</strong> (
                  {formatInr(bill.totalAmountInr)}) and understand it cannot be restored.
                </>
              )}
            </span>
          </label>

          {deleteError && (
            <div className="pos-del-error-banner" role="alert" data-testid="pos-delete-error">
              <AlertTriangle size={15} />
              <span>{deleteError}</span>
            </div>
          )}

          {/* Modal Action Footer */}
          <div className="pos-del-footer">
            <button
              type="button"
              className="pos-del-btn-cancel"
              disabled={isDeleting}
              onClick={onClose}
              data-testid="pos-delete-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="button"
              className="pos-del-btn-confirm"
              disabled={!canConfirmDelete}
              onClick={() => void handleConfirmDelete()}
              data-testid="pos-delete-confirm-btn"
            >
              <Trash2 size={15} />
              <span>
                {isDeleting
                  ? (isSettledBill ? 'Voiding...' : 'Deleting...')
                  : (isSettledBill ? `Void & Reverse ${bill.billNumber}` : `Delete ${bill.billNumber} Permanently`)}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body
    ? createPortal(dialogContent, document.body)
    : dialogContent;
}
