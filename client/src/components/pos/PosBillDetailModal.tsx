import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Edit3, Eye, Printer, Receipt, Trash2, User, X } from 'lucide-react';
import type { PosBill } from '@rd-dashboard/shared';
import { fetchPosBillDetails } from '../../services/posApi.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { buildDownloadablePosReceiptDocument } from '../../utils/posAllBillsModel.ts';
import {
  formatPosBillGamingItemPricingMeta,
  formatPosBillGamingItemTitle,
  isQuantitySkuBillItem,
} from '../../utils/posGamingProducts.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';
import { formatDurationHumanFriendly } from '../../utils/timeFormat.ts';

export interface PosBillDetailModalProps {
  readonly bill: PosBill | null;
  readonly isFreshCreation?: boolean;
  readonly onClose: () => void;
  readonly onCorrectBill?: (bill: PosBill) => void;
  readonly onDeleteBill?: (bill: PosBill) => void;
}

function formatDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function readSnapshotInt(snapshot: Readonly<Record<string, unknown>>, key: string): number {
  const raw = snapshot[key];
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function PosBillDetailModal({
  bill,
  isFreshCreation = false,
  onClose,
  onCorrectBill,
  onDeleteBill,
}: PosBillDetailModalProps) {
  const [detailBill, setDetailBill] = useState<PosBill | null>(bill);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [showReceiptPreview, setShowReceiptPreview] = useState(false);

  const formattedReceipt = useMemo(
    () => (detailBill ? formatPosBillReceipt(detailBill, { isReprint: false }) : null),
    [detailBill],
  );

  useEffect(() => {
    setDetailBill(bill);
    setDetailError(null);
    setPrintMessage(null);
    if (!bill) return;

    let cancelled = false;
    setLoadingDetail(true);
    void fetchPosBillDetails(bill.id)
      .then((fresh) => {
        if (!cancelled) {
          setDetailBill(fresh);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(err instanceof Error ? err.message : 'Showing cached bill snapshot.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [bill]);

  useEffect(() => {
    if (!bill || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bill, onClose]);

  if (!bill || !detailBill) return null;

  const handlePrint = async (isReprint: boolean) => {
    if (isPrinting) return;
    setIsPrinting(true);
    setDetailError(null);
    setPrintMessage(null);
    try {
      const formatted = formatPosBillReceipt(detailBill, { isReprint });
      const printedDirect = await printerService.printPosBillTicket(
        formatted.title,
        formatted.html,
        [...formatted.lines],
      );
      if (printedDirect) {
        setPrintMessage(
          isReprint
            ? `Reprint (${detailBill.billNumber}) sent to KP206B-UB 58mm printer.`
            : `Original receipt (${detailBill.billNumber}) sent to KP206B-UB 58mm printer.`,
        );
      } else {
        const directErr = printerService.getLastError();
        setPrintMessage(
          directErr
            ? `${directErr} Opened 58mm browser print dialog fallback.`
            : `Opened 58mm browser print dialog for ${detailBill.billNumber}.`,
        );
      }
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Failed to print receipt.');
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownload = () => {
    if (!detailBill || !formattedReceipt) return;
    try {
      const htmlDoc = buildDownloadablePosReceiptDocument(detailBill, formattedReceipt.html);
      const blob = new Blob([htmlDoc], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `RD-Game-Zone-${detailBill.billNumber}.html`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setPrintMessage(`Downloaded 58mm receipt for ${detailBill.billNumber}.`);
    } catch {
      setDetailError('Unable to download receipt file on this browser.');
    }
  };

  const dialogContent = (
    <div className="apple-sheet-backdrop" data-scroll-lock-overlay="true" onClick={onClose}>
      <div
        className="apple-sheet"
        style={{ maxWidth: '700px' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-detail-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">
              RD BILL ID · {detailBill.billNumber} · v{detailBill.version}
            </span>
            <h2
              id="pos-detail-modal-title"
              className="apple-sheet-title"
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}
            >
              <Receipt size={18} color="var(--accent-cyan)" />
              <span>POS Bill Details</span>
            </h2>
          </div>
          <button type="button" className="apple-close-btn" onClick={onClose} aria-label="Close bill details">
            <X size={18} />
          </button>
        </div>

        <div className="apple-sheet-body" style={{ gap: '1rem' }}>
          {loadingDetail && (
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              Refreshing authoritative ledger from database...
            </div>
          )}

          {detailError && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
              <span>{detailError}</span>
            </div>
          )}

          {printMessage && (
            <div className="pos-info-banner" role="status" style={{ marginBottom: 0 }}>
              <span>{printMessage}</span>
            </div>
          )}

          <div className="booking-summary-card">
            <div className="summary-card-row">
              <span className="summary-card-label">RD Bill ID / Business Date</span>
              <span className="summary-card-value">
                {detailBill.billNumber} · {formatIstReportDate(detailBill.businessDate)}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Customer</span>
              <span className="summary-card-value">
                <User size={13} style={{ display: 'inline', marginRight: '0.35rem' }} />
                {detailBill.customerName}
                {detailBill.customerPhone ? ` (${detailBill.customerPhone})` : ''}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Created (IST) / Staff</span>
              <span className="summary-card-value">
                {formatDateTimeIst(detailBill.createdAtIso)}
                {detailBill.createdBy ? ` · ${detailBill.createdBy}` : ''}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Setup / Food Breakdown</span>
              <span className="summary-card-value">
                Setup ₹{detailBill.setupSubtotalInr ?? (detailBill.initialSubtotalInr + detailBill.extensionSubtotalInr)}
                {' · '}
                Food ₹{detailBill.foodSubtotalInr ?? 0}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Payment Breakdown ({detailBill.paymentMode})</span>
              <span className="summary-card-value">
                Cash ₹{detailBill.cashAmountInr} · UPI ₹{detailBill.upiAmountInr} · Recv ₹{detailBill.totalReceivedInr}
              </span>
            </div>
            <div className="summary-card-row">
              <span className="summary-card-label">Total Bill Amount</span>
              <span className="summary-card-value" style={{ color: 'var(--accent-cyan)', fontSize: '1.1rem' }}>
                ₹{detailBill.totalAmountInr}
              </span>
            </div>
          </div>

          {detailBill.items.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <span className="booking-field-label">
                {detailBill.items.some(isQuantitySkuBillItem)
                  ? 'Gaming Products Snapshots'
                  : 'Setup Line Pricing Snapshots'}
              </span>
              {detailBill.items.map((item) => {
                const isSku = isQuantitySkuBillItem(item);
                return (
                  <div key={item.id} className="pos-breakdown-group">
                    <div className="pos-breakdown-cat-row">
                      <span>
                        {isSku
                          ? formatPosBillGamingItemTitle(item)
                          : `${item.setupNameSnapshot} · ${item.categoryLabelSnapshot} (${item.playerCount}P)`}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>₹{item.lineTotalInr}</span>
                    </div>
                    <div className="pos-breakdown-item-sub">
                      {isSku ? (
                        <>
                          <span>{formatPosBillGamingItemPricingMeta(item)}</span>
                          <span>Qty: {item.quantity ?? 1}</span>
                        </>
                      ) : (
                        <>
                          <span>
                            Base: {item.initialHours}h ({formatDurationHumanFriendly(item.initialDurationMinutes)}) @ ₹{item.hourlyRateSnapshotInr}/hr = ₹{item.initialAmountInr}
                          </span>
                          <span>
                            Ext: {item.extensionCount}×30m (@ ₹{item.extensionRate30mSnapshotInr}/30m) = ₹{item.extensionAmountInr}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {(detailBill.foodItems?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <span className="booking-field-label">Food &amp; Add-ons Snapshots</span>
              {detailBill.foodItems!.map((food) => (
                <div key={food.id} className="pos-breakdown-group">
                  <div className="pos-breakdown-cat-row">
                    <span>
                      {food.foodNameSnapshot}
                      {food.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}
                      {' · '}
                      {food.categoryLabelSnapshot}
                    </span>
                    <span style={{ fontFamily: 'var(--font-mono)' }}>₹{food.lineTotalInr}</span>
                  </div>
                  <div className="pos-breakdown-item-sub">
                    <span>{food.quantity}× @ ₹{food.unitPriceSnapshotInr} each</span>
                    <span>Line Total: ₹{food.lineTotalInr}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <span className="booking-field-label">
              Payment Ledger ({detailBill.paymentMode} · Cash ₹{detailBill.cashAmountInr} / UPI ₹{detailBill.upiAmountInr})
            </span>
            {detailBill.payments.map((pay) => (
              <div key={pay.id} className="pos-ledger-row">
                <div>
                  <strong>{pay.method}</strong> ({pay.entryType}) · {formatDateTimeIst(pay.createdAtIso)}
                  {pay.actorUid ? <span style={{ color: 'var(--text-muted)' }}> · {pay.actorUid}</span> : null}
                  {pay.referenceNote ? <span style={{ color: 'var(--text-muted)' }}> ({pay.referenceNote})</span> : null}
                </div>
                <strong style={{ fontFamily: 'var(--font-mono)', color: pay.method === 'CASH' ? 'var(--accent-emerald)' : 'var(--accent-cyan)' }}>
                  {pay.amountInr >= 0 ? `₹${pay.amountInr}` : `-₹${Math.abs(pay.amountInr)}`}
                </strong>
              </div>
            ))}
          </div>

          {detailBill.corrections && detailBill.corrections.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <span className="booking-field-label">
                Staff Correction Audit History ({detailBill.corrections.length})
              </span>
              {detailBill.corrections.map((corr) => (
                <div key={corr.id} className="pos-ledger-row" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '0.2rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong>{corr.correctionReason}</strong>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      {formatDateTimeIst(corr.correctedAtIso)} · {corr.correctedBy}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.73rem', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                    Before: ₹{readSnapshotInt(corr.beforeSnapshot, 'totalAmountInr')}
                    {' '}(Cash ₹{readSnapshotInt(corr.beforeSnapshot, 'cashAmountInr')} / UPI ₹{readSnapshotInt(corr.beforeSnapshot, 'upiAmountInr')})
                    {' '}→ After: ₹{readSnapshotInt(corr.afterSnapshot, 'totalAmountInr')}
                    {' '}(Cash ₹{readSnapshotInt(corr.afterSnapshot, 'cashAmountInr')} / UPI ₹{readSnapshotInt(corr.afterSnapshot, 'upiAmountInr')})
                  </div>
                </div>
              ))}
            </div>
          )}

          {showReceiptPreview && formattedReceipt && (
            <div className="pos-bd-receipt-paper-wrap" style={{ borderRadius: '16px' }}>
              <div
                className="thermal-preview-paper pos-receipt-preview-paper"
                data-testid="pos-modal-receipt-paper"
                dangerouslySetInnerHTML={{ __html: formattedReceipt.html }}
              />
            </div>
          )}

          <div className="apple-sheet-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              {onCorrectBill && (
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={() => onCorrectBill(detailBill)}
                >
                  <Edit3 size={14} />
                  <span>Correct Bill</span>
                </button>
              )}
              {onDeleteBill && (
                <button
                  type="button"
                  className="btn btn-danger compact"
                  onClick={() => onDeleteBill(detailBill)}
                >
                  <Trash2 size={14} />
                  <span>Delete Permanently</span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => setShowReceiptPreview((prev) => !prev)}
              >
                <Eye size={14} />
                <span>{showReceiptPreview ? 'Hide Receipt' : '58mm Preview'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={handleDownload}
              >
                <Download size={14} />
                <span>Download</span>
              </button>
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Close
              </button>
              {isFreshCreation && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handlePrint(false)}
                  disabled={isPrinting}
                >
                  <Printer size={15} />
                  <span>{isPrinting ? 'Printing...' : 'Print Original'}</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handlePrint(true)}
                disabled={isPrinting}
              >
                <Printer size={15} />
                <span>{isPrinting ? 'Printing...' : 'Print Receipt'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body
    ? createPortal(dialogContent, document.body)
    : dialogContent;
}
