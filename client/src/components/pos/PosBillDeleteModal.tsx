import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { PosBill, PosBillDeleteResult } from '@rd-dashboard/shared';
import { deletePosBill } from '../../services/posApi.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';

export interface PosBillDeleteModalProps {
  readonly bill: PosBill | null;
  readonly onClose: () => void;
  readonly onDeleted: (result: PosBillDeleteResult) => void;
}

function makeDeleteMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `posdel_${crypto.randomUUID()}`;
  }
  return `posdel_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function PosBillDeleteModal({
  bill,
  onClose,
  onDeleted,
}: PosBillDeleteModalProps) {
  const [deletionReason, setDeletionReason] = useState<string>('');
  const [confirmedPermanent, setConfirmedPermanent] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const mutationIdRef = useRef<string>(makeDeleteMutationId());
  const submitLockRef = useRef<boolean>(false);

  useEffect(() => {
    setDeletionReason('');
    setConfirmedPermanent(false);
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

  const reasonTrimmed = deletionReason.trim();
  const canConfirmDelete =
    confirmedPermanent
    && reasonTrimmed.length >= 2
    && !isDeleting;

  const handleConfirmDelete = async () => {
    if (submitLockRef.current || !canConfirmDelete) return;
    submitLockRef.current = true;
    setIsDeleting(true);
    setDeleteError(null);

    try {
      const result = await deletePosBill({
        billId: bill.id,
        expectedVersion: bill.version,
        deletionReason: reasonTrimmed,
        mutationId: mutationIdRef.current,
      });
      onDeleted(result);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to permanently delete bill.');
    } finally {
      submitLockRef.current = false;
      setIsDeleting(false);
    }
  };

  const dialogContent = (
    <div
      className="apple-sheet-backdrop"
      data-scroll-lock-overlay="true"
      onClick={() => { if (!isDeleting) onClose(); }}
    >
      <div
        className="apple-sheet"
        style={{ maxWidth: '540px' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-delete-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow" style={{ color: 'var(--accent-red)' }}>
              PERMANENT ACTION · {bill.billNumber}
            </span>
            <h2
              id="pos-delete-modal-title"
              className="apple-sheet-title"
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <AlertTriangle size={18} color="var(--accent-red)" />
              <span>Permanently Delete POS Bill</span>
            </h2>
          </div>
          <button
            type="button"
            className="apple-close-btn"
            disabled={isDeleting}
            onClick={onClose}
            aria-label="Close permanent delete modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ gap: '1rem' }}>
          <div className="apple-error-banner" style={{ marginBottom: 0, alignItems: 'flex-start' }}>
            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
            <span>
              Permanent deletion removes <strong>{bill.billNumber}</strong> from All Bills history, deducts{' '}
              <strong>₹{bill.totalAmountInr}</strong> from Financials, and deletes its payment entries permanently.
              There is no restore feature or recycle bin. Only a minimal audit entry is retained for accountability, and ID{' '}
              <strong>{bill.billNumber}</strong> will never be reused.
            </span>
          </div>

          <div className="booking-summary-card">
            <div className="summary-card-row">
              <span className="summary-card-label">RD Bill ID</span>
              <span className="summary-card-value">{bill.billNumber}</span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Bill Date</span>
              <span className="summary-card-value">{formatIstReportDate(bill.businessDate)}</span>
            </div>
            {bill.customerName && (
              <div className="summary-card-row">
                <span className="summary-card-label">Customer</span>
                <span className="summary-card-value">
                  {bill.customerName}
                  {bill.customerPhone ? ` (${bill.customerPhone})` : ''}
                </span>
              </div>
            )}
            <div className="summary-card-row">
              <span className="summary-card-label">Total Bill Amount</span>
              <span className="summary-card-value" style={{ color: 'var(--accent-red)' }}>
                ₹{bill.totalAmountInr}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Cash / UPI Received</span>
              <span className="summary-card-value">
                Cash ₹{bill.cashAmountInr} · UPI ₹{bill.upiAmountInr}
              </span>
            </div>
          </div>

          <div className="booking-field-group" style={{ marginBottom: 0 }}>
            <label className="booking-field-label" htmlFor="pos-delete-reason">
              Deletion Reason (Required)
            </label>
            <input
              id="pos-delete-reason"
              type="text"
              className="apple-input"
              value={deletionReason}
              onChange={(e) => setDeletionReason(e.target.value)}
              placeholder="e.g., Duplicate bill entered by mistake"
              maxLength={200}
            />
          </div>

          <label className="pos-delete-confirm-box" htmlFor="pos-delete-confirm-checkbox">
            <input
              id="pos-delete-confirm-checkbox"
              type="checkbox"
              checked={confirmedPermanent}
              onChange={(e) => setConfirmedPermanent(e.target.checked)}
            />
            <span>
              I confirm permanently deleting bill <strong>{bill.billNumber}</strong> (₹{bill.totalAmountInr}) and understand it cannot be restored.
            </span>
          </label>

          {deleteError && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
              <span>{deleteError}</span>
            </div>
          )}

          <div className="apple-sheet-actions">
            <button type="button" className="btn btn-secondary" disabled={isDeleting} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!canConfirmDelete}
              onClick={() => void handleConfirmDelete()}
            >
              <Trash2 size={14} />
              <span>{isDeleting ? 'Deleting Permanently...' : `Delete ${bill.billNumber} Permanently`}</span>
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
