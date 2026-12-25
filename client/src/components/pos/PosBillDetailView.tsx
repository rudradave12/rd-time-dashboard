import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  Gamepad2,
  Printer,
  ReceiptText,
  Smartphone,
  Split,
  Trash2,
  User,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import type { PosBill } from '@rd-dashboard/shared';
import { fetchPosBillDetails } from '../../services/posApi.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import {
  buildDownloadablePosReceiptDocument,
  classifyPosBillPaymentMode,
  formatFullIstDate,
  formatPosBillCustomerDisplay,
  formatPosBillDateTimeIst,
  formatPosDurationMinutes,
  formatPosPaymentModeLabel,
  formatPosPaymentStatusLabel,
  getPosBillItemsBreakdown,
} from '../../utils/posAllBillsModel.ts';
import {
  formatPosBillGamingItemPricingMeta,
  formatPosBillGamingItemTitle,
  isQuantitySkuBillItem,
} from '../../utils/posGamingProducts.ts';
import '../../styles/pos-bills.css';

export interface PosBillDetailViewProps {
  readonly billId: string;
  readonly initialBill?: PosBill | null;
  readonly onBack: () => void;
  readonly onCorrectBill?: (bill: PosBill) => void;
  readonly onDeleteBill?: (bill: PosBill) => void;
  /** Optional print handler override for preview/testing without altering production printing. */
  readonly onPrintBill?: (bill: PosBill) => Promise<string | void> | string | void;
  readonly onOpenWalletProfile?: (memberIdOrCode: string) => void;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function PosBillDetailView({
  billId,
  initialBill,
  onBack,
  onCorrectBill,
  onDeleteBill,
  onPrintBill,
  onOpenWalletProfile,
}: PosBillDetailViewProps) {
  const [bill, setBill] = useState<PosBill | null>(initialBill ?? null);
  const [loading, setLoading] = useState<boolean>(!initialBill);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [printing, setPrinting] = useState<boolean>(false);
  const [receiptOpen, setReceiptOpen] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialBill && initialBill.id === billId) {
      setBill(initialBill);
      setLoading(false);
      setLoadError(null);
    }
  }, [initialBill, billId]);

  useEffect(() => {
    if (!billId) {
      setLoading(false);
      setLoadError('Missing POS bill reference.');
      return;
    }

    // If initialBill is provided from preview mode (id starts with preview-), avoid calling network API
    if (initialBill && initialBill.id === billId && billId.startsWith('preview-')) {
      setBill(initialBill);
      setLoading(false);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    const loadDetail = async () => {
      if (!initialBill || initialBill.id !== billId) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const fresh = await fetchPosBillDetails(billId);
        if (!cancelled) {
          setBill(fresh);
        }
      } catch (err) {
        if (!cancelled && (!initialBill || initialBill.id !== billId)) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load POS bill details.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [billId, initialBill]);

  const formattedReceipt = useMemo(
    () => (bill ? formatPosBillReceipt(bill, { isReprint: false }) : null),
    [bill],
  );

  useEffect(() => {
    if (!receiptOpen || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setReceiptOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [receiptOpen]);

  const handleReprint = async () => {
    if (!bill || printing) return;
    setPrinting(true);
    setFeedback(null);
    try {
      if (onPrintBill) {
        const msg = await onPrintBill(bill);
        setFeedback({
          type: 'success',
          text: msg || `58mm thermal receipt prepared for ${bill.billNumber}.`,
        });
        return;
      }

      const freshReceipt = formatPosBillReceipt(bill, { isReprint: false });
      const printedDirect = await printerService.printPosBillTicket(
        freshReceipt.title,
        freshReceipt.html,
        [...freshReceipt.lines],
      );
      if (printedDirect) {
        setFeedback({
          type: 'success',
          text: `Printed 58mm thermal receipt for ${bill.billNumber}.`,
        });
      } else {
        const directErr = printerService.getLastError();
        setFeedback({
          type: 'success',
          text: directErr
            ? `${directErr} Opened 58mm print dialog for ${bill.billNumber}.`
            : `Opened 58mm print dialog for ${bill.billNumber}.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to print thermal receipt.',
      });
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadReceipt = () => {
    if (!bill || !formattedReceipt) return;
    try {
      const htmlDoc = buildDownloadablePosReceiptDocument(bill, formattedReceipt.html);
      const blob = new Blob([htmlDoc], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `RD-Game-Zone-${bill.billNumber}.html`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({
        type: 'success',
        text: `Downloaded 58mm receipt file for ${bill.billNumber}.`,
      });
    } catch {
      setFeedback({
        type: 'error',
        text: 'Unable to download receipt file on this browser.',
      });
    }
  };

  if (loading) {
    return (
      <div className="pos-bd-page" data-testid="pos-bill-detail-page">
        <div className="pos-bd-topbar">
          <button type="button" className="pos-bd-back-btn" onClick={onBack}>
            <ArrowLeft size={16} />
            <span>Back to All Bills</span>
          </button>
        </div>
        <div className="pos-ab-empty-card" role="status">
          <div className="pos-ab-empty-title">Loading bill details…</div>
          <p className="pos-ab-empty-sub">Fetching itemised setups, food items, and payment ledger.</p>
        </div>
      </div>
    );
  }

  if (loadError || !bill) {
    return (
      <div className="pos-bd-page" data-testid="pos-bill-detail-page">
        <div className="pos-bd-topbar">
          <button type="button" className="pos-bd-back-btn" onClick={onBack}>
            <ArrowLeft size={16} />
            <span>Back to All Bills</span>
          </button>
        </div>
        <div className="pos-ab-empty-card" role="alert">
          <div className="pos-ab-empty-title">Bill not available</div>
          <p className="pos-ab-empty-sub">{loadError || 'This standalone POS bill could not be found.'}</p>
          <button type="button" className="btn btn-primary compact" onClick={onBack}>
            Return to All Bills
          </button>
        </div>
      </div>
    );
  }

  const mode = classifyPosBillPaymentMode(bill);
  const itemsInfo = getPosBillItemsBreakdown(bill);
  const customerDisplay = formatPosBillCustomerDisplay(bill);
  const foodItems = bill.foodItems ?? [];
  const setupSubtotal = bill.setupSubtotalInr ?? bill.items.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const foodSubtotal = bill.foodSubtotalInr ?? foodItems.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const walletAmt = Math.max(0, Math.round(bill.walletAmountInr ?? 0));
  const totalReceived = bill.totalReceivedInr ?? (bill.cashAmountInr + bill.upiAmountInr + walletAmt);
  const outstanding = Math.max(0, bill.totalAmountInr - totalReceived);
  const cashPct = totalReceived > 0 ? Math.round((bill.cashAmountInr / totalReceived) * 100) : 0;
  const walletPct = totalReceived > 0 ? Math.round((walletAmt / totalReceived) * 100) : 0;
  const upiPct = totalReceived > 0 ? Math.max(0, 100 - cashPct - walletPct) : 0;
  const modeTone =
    mode === 'FULL_CASH'
      ? 'is-cash'
      : mode === 'FULL_UPI'
        ? 'is-upi'
        : mode === 'FULL_WALLET'
          ? 'is-wallet'
          : 'is-split';

  return (
    <div className="pos-bd-page" data-testid="pos-bill-detail-page">
      {/* Top Bar */}
      <header className="pos-bd-topbar">
        <button type="button" className="pos-bd-back-btn" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>Back to All Bills</span>
        </button>

        <div className="pos-bd-topbar-meta">
          <span className="pos-bd-origin-badge">Standalone POS</span>
          <span className="pos-ab-status-badge is-paid">
            <CheckCircle2 size={12} />
            <span>{formatPosPaymentStatusLabel(bill.paymentStatus)}</span>
          </span>
        </div>
      </header>

      {/* Charcoal Hero Summary Card */}
      <section className="pos-bd-hero" aria-label="POS bill summary">
        <div className="pos-bd-hero-head">
          <div>
            <span className="pos-ab-hero-kicker">POS BILL DETAILS</span>
            <h1 className="pos-bd-bill-id">{bill.billNumber}</h1>
            <p className="pos-bd-bill-date">
              <Clock size={13} />
              <span>{formatPosBillDateTimeIst(bill.createdAtIso)}</span>
              {bill.correctionCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="pos-bd-version-note">
                    v{bill.version} ({bill.correctionCount} edit{bill.correctionCount === 1 ? '' : 's'})
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="pos-bd-hero-total-box">
            <span className="pos-bd-hero-total-label">Final Bill Amount</span>
            <strong className="pos-bd-hero-total-value" data-testid="pos-bd-final-amount">
              {formatInr(bill.totalAmountInr)}
            </strong>
            <span className={`pos-ab-mode-badge ${modeTone}`}>
              {formatPosPaymentModeLabel(mode)}
            </span>
          </div>
        </div>

        <div
          className="pos-ab-split-bar"
          aria-label={`Wallet ${walletPct} percent, Cash ${cashPct} percent, UPI ${upiPct} percent`}
        >
          {walletPct > 0 && (
            <div className="pos-ab-split-bar-wallet" style={{ width: `${walletPct}%` }} />
          )}
          <div className="pos-ab-split-bar-cash" style={{ width: `${cashPct}%` }} />
          <div className="pos-ab-split-bar-upi" style={{ width: `${upiPct}%` }} />
        </div>

        <div className="pos-bd-primary-actions">
          <button
            type="button"
            className="pos-bd-btn-primary"
            onClick={() => void handleReprint()}
            disabled={printing}
          >
            <Printer size={16} />
            <span>{printing ? 'Printing…' : 'Reprint Bill'}</span>
          </button>

          <button
            type="button"
            className="pos-bd-btn-ghost"
            onClick={() => setReceiptOpen(true)}
          >
            <Eye size={16} />
            <span>View Receipt</span>
          </button>

          <button
            type="button"
            className="pos-bd-btn-ghost"
            onClick={handleDownloadReceipt}
          >
            <Download size={16} />
            <span>Download Receipt</span>
          </button>
        </div>
      </section>

      {feedback && (
        <div
          className={`pos-ab-toast ${feedback.type === 'error' ? 'is-error' : 'is-success'}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
          data-testid="pos-bd-feedback"
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            className="pos-ab-toast-close"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Detail Grid: Customer & Order Info + Payment Breakdown */}
      <div className="pos-bd-info-grid">
        <section className="pos-bd-card" aria-label="Customer and order information">
          <div className="pos-bd-card-head">
            <User size={16} />
            <h2>Customer &amp; Order Info</h2>
          </div>

          <dl className="pos-bd-kv-list">
            <div className="pos-bd-kv-row">
              <dt>Customer</dt>
              <dd>{customerDisplay}</dd>
            </div>
            <div className="pos-bd-kv-row">
              <dt>Mobile</dt>
              <dd>{bill.customerPhone?.trim() || 'Not provided'}</dd>
            </div>
            {bill.memberCode && (
              <div className="pos-bd-kv-row">
                <dt>Digital Wallet</dt>
                <dd>
                  {onOpenWalletProfile ? (
                    <button
                      type="button"
                      className="rd-record-member-badge rd-record-member-link"
                      data-testid="pos-bill-detail-member-code"
                      onClick={() => onOpenWalletProfile(bill.memberId || bill.memberCode!)}
                    >
                      {bill.memberCode}
                    </button>
                  ) : (
                    <span className="rd-record-member-badge" data-testid="pos-bill-detail-member-code">
                      {bill.memberCode}
                    </span>
                  )}
                </dd>
              </div>
            )}
            <div className="pos-bd-kv-row">
              <dt>Items Billed</dt>
              <dd>
                {itemsInfo.totalItemCount} {itemsInfo.totalItemCount === 1 ? 'item' : 'items'}
                {itemsInfo.setupLineCount > 0 && itemsInfo.foodQuantityCount > 0
                  ? ` (${itemsInfo.setupLineCount} gaming, ${itemsInfo.foodQuantityCount} food)`
                  : ''}
              </dd>
            </div>
            <div className="pos-bd-kv-row">
              <dt>Bill Origin</dt>
              <dd>Standalone POS</dd>
            </div>
            <div className="pos-bd-kv-row">
              <dt>Business Date</dt>
              <dd>{formatFullIstDate(bill.businessDate)}</dd>
            </div>
            {bill.createdBy && (
              <div className="pos-bd-kv-row">
                <dt>Counter Staff</dt>
                <dd>{bill.createdBy}</dd>
              </div>
            )}
          </dl>
        </section>

        <section className="pos-bd-card" aria-label="Payment breakdown">
          <div className="pos-bd-card-head">
            {mode === 'FULL_CASH' ? (
              <Banknote size={16} />
            ) : mode === 'FULL_UPI' ? (
              <Smartphone size={16} />
            ) : mode === 'FULL_WALLET' ? (
              <Wallet size={16} />
            ) : (
              <Split size={16} />
            )}
            <h2>Payment Breakdown</h2>
          </div>

          <div className="pos-bd-payment-tiles">
            {(walletAmt > 0 || mode === 'FULL_WALLET' || mode === 'PARTIAL_WALLET') && (
              <div className="pos-bd-pay-tile is-wallet" data-testid="pos-bd-wallet-tile">
                <span>Wallet Debited</span>
                <strong>{formatInr(walletAmt)}</strong>
              </div>
            )}
            <div className="pos-bd-pay-tile is-cash">
              <span>Cash Received</span>
              <strong>{formatInr(bill.cashAmountInr)}</strong>
            </div>
            <div className="pos-bd-pay-tile is-upi">
              <span>UPI Received</span>
              <strong>{formatInr(bill.upiAmountInr)}</strong>
            </div>
          </div>

          <dl className="pos-bd-kv-list">
            <div className="pos-bd-kv-row">
              <dt>Payment Mode</dt>
              <dd>{formatPosPaymentModeLabel(mode)}</dd>
            </div>
            <div className="pos-bd-kv-row">
              <dt>Total Received</dt>
              <dd className="is-strong">{formatInr(totalReceived)}</dd>
            </div>
            <div className="pos-bd-kv-row">
              <dt>Outstanding</dt>
              <dd className={outstanding > 0 ? 'is-warn' : 'is-ok'}>{formatInr(outstanding)}</dd>
            </div>
          </dl>

          {bill.payments.length > 0 && (
            <div className="pos-bd-ledger-block">
              <span className="pos-bd-sublabel">Ledger Entries</span>
              <div className="pos-bd-ledger-list">
                {bill.payments.map((entry) => (
                  <div key={entry.id} className="pos-bd-ledger-row">
                    <span>
                      {entry.method} · {entry.received ? 'Confirmed' : 'Pending'}
                      {entry.entryType === 'CORRECTION_ADJUSTMENT' ? ' (Adjustment)' : ''}
                    </span>
                    <strong>{formatInr(entry.amountInr)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Itemised Products Card */}
      <section className="pos-bd-card" aria-label="Itemised products">
        <div className="pos-bd-card-head">
          <ReceiptText size={16} />
          <h2>Itemised Products</h2>
        </div>

        {bill.items.length > 0 && (
          <div className="pos-bd-items-group">
            <div className="pos-bd-items-group-label">
              <Gamepad2 size={14} />
              <span>
                {bill.items.some(isQuantitySkuBillItem)
                  ? `Gaming Products (${itemsInfo.setupLineCount})`
                  : `Gaming Setups (${bill.items.length})`}
              </span>
            </div>

            <div className="pos-bd-items-list">
              {bill.items.map((item) => {
                const isSku = isQuantitySkuBillItem(item);
                return (
                  <div key={item.id} className="pos-bd-item-row">
                    <div className="pos-bd-item-main">
                      {isSku ? (
                        <>
                          <div className="pos-bd-item-title">
                            <strong>{formatPosBillGamingItemTitle(item)}</strong>
                          </div>
                          <div className="pos-bd-item-breakdown">
                            <span>{formatPosBillGamingItemPricingMeta(item)}</span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="pos-bd-item-title">
                            <strong>{item.setupNameSnapshot}</strong>
                            <span className="pos-bd-item-cat">{item.categoryLabelSnapshot}</span>
                            <span className="pos-bd-item-players">{item.playerCount}P</span>
                          </div>
                          <div className="pos-bd-item-breakdown">
                            <span>
                              Initial {formatPosDurationMinutes(item.initialDurationMinutes)} @ {formatInr(item.hourlyRateSnapshotInr)}/hr = {formatInr(item.initialAmountInr)}
                            </span>
                            {item.extensionCount > 0 && (
                              <span>
                                · Ext {item.extensionCount}×30m (+{item.extensionDurationMinutes}m) @ {formatInr(item.extensionRate30mSnapshotInr)} = {formatInr(item.extensionAmountInr)}
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                    <strong className="pos-bd-item-total">{formatInr(item.lineTotalInr)}</strong>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {foodItems.length > 0 && (
          <div className="pos-bd-items-group">
            <div className="pos-bd-items-group-label">
              <UtensilsCrossed size={14} />
              <span>Food &amp; Add-ons ({itemsInfo.foodQuantityCount})</span>
            </div>

            <div className="pos-bd-items-list">
              {foodItems.map((food) => (
                <div key={food.id} className="pos-bd-item-row">
                  <div className="pos-bd-item-main">
                    <div className="pos-bd-item-title">
                      <strong>{food.foodNameSnapshot}</strong>
                      {food.itemTypeSnapshot === 'ADD_ON' && (
                        <span className="pos-bd-addon-tag">Add-on</span>
                      )}
                      <span className="pos-bd-item-cat">{food.categoryLabelSnapshot}</span>
                    </div>
                    <div className="pos-bd-item-breakdown">
                      <span>
                        Qty {food.quantity} × {formatInr(food.unitPriceSnapshotInr)}
                      </span>
                    </div>
                  </div>
                  <strong className="pos-bd-item-total">{formatInr(food.lineTotalInr)}</strong>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="pos-bd-totals-footer">
          {bill.items.length > 0 && (
            <div className="pos-bd-total-line">
              <span>Gaming Setups Subtotal</span>
              <span>{formatInr(setupSubtotal)}</span>
            </div>
          )}
          {foodItems.length > 0 && (
            <div className="pos-bd-total-line">
              <span>Food &amp; Add-ons Subtotal</span>
              <span>{formatInr(foodSubtotal)}</span>
            </div>
          )}
          <div className="pos-bd-total-line is-grand">
            <span>Final Bill Total</span>
            <strong>{formatInr(bill.totalAmountInr)}</strong>
          </div>
        </div>
      </section>

      {/* Staff Correction Audit History (only when present) */}
      {bill.corrections && bill.corrections.length > 0 && (
        <section className="pos-bd-card" aria-label="Staff correction history">
          <div className="pos-bd-card-head">
            <Edit3 size={16} />
            <h2>Correction Audit Trail ({bill.corrections.length})</h2>
          </div>
          <div className="pos-bd-audit-list">
            {bill.corrections.map((audit, idx) => {
              const prevTotal = Number((audit.beforeSnapshot as Record<string, unknown>)?.totalAmountInr ?? 0);
              const nextTotal = Number((audit.afterSnapshot as Record<string, unknown>)?.totalAmountInr ?? 0);
              const prevCash = Number((audit.beforeSnapshot as Record<string, unknown>)?.cashAmountInr ?? 0);
              const nextCash = Number((audit.afterSnapshot as Record<string, unknown>)?.cashAmountInr ?? 0);
              const prevUpi = Number((audit.beforeSnapshot as Record<string, unknown>)?.upiAmountInr ?? 0);
              const nextUpi = Number((audit.afterSnapshot as Record<string, unknown>)?.upiAmountInr ?? 0);
              const prevWallet = Number((audit.beforeSnapshot as Record<string, unknown>)?.walletAmountInr ?? 0);
              const nextWallet = Number((audit.afterSnapshot as Record<string, unknown>)?.walletAmountInr ?? 0);
              return (
                <div key={audit.id} className="pos-bd-audit-item">
                  <div className="pos-bd-audit-top">
                    <strong>
                      Edit #{idx + 1} · {audit.correctedBy || 'Staff'}
                    </strong>
                    <span>{formatPosBillDateTimeIst(audit.correctedAtIso)}</span>
                  </div>
                  <p className="pos-bd-audit-reason">{audit.correctionReason}</p>
                  {(prevTotal > 0 || nextTotal > 0) && (
                    <div className="pos-bd-audit-delta">
                      Total {formatInr(prevTotal)} → {formatInr(nextTotal)}
                      {(prevWallet > 0 || nextWallet > 0) && ` · Wallet ${formatInr(prevWallet)} → ${formatInr(nextWallet)}`}
                      {' · '}Cash {formatInr(prevCash)} → {formatInr(nextCash)} · UPI {formatInr(prevUpi)} → {formatInr(nextUpi)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Secondary Staff Actions */}
      {(onCorrectBill || onDeleteBill) && (
        <section className="pos-bd-secondary-bar" aria-label="Bill management actions">
          <span className="pos-bd-secondary-copy">Staff Adjustments</span>
          <div className="pos-bd-secondary-btns">
            {onCorrectBill && (
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => onCorrectBill(bill)}
              >
                <Edit3 size={14} />
                <span>Correct Bill</span>
              </button>
            )}
            {onDeleteBill && (
              <button
                type="button"
                className="btn btn-danger compact"
                onClick={() => onDeleteBill(bill)}
              >
                <Trash2 size={14} />
                <span>Delete Permanently</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* 58mm Thermal Receipt Preview Dialog */}
      {receiptOpen && formattedReceipt && (
        <div
          className="pos-bd-receipt-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`58mm thermal receipt preview for ${bill.billNumber}`}
          onClick={() => setReceiptOpen(false)}
        >
          <div className="pos-bd-receipt-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pos-bd-receipt-modal-head">
              <div>
                <span className="pos-bd-receipt-eyebrow">58MM THERMAL RECEIPT</span>
                <h3>{bill.billNumber}</h3>
              </div>
              <button
                type="button"
                className="apple-close-btn"
                onClick={() => setReceiptOpen(false)}
                aria-label="Close receipt preview"
              >
                <X size={16} />
              </button>
            </div>

            <div className="pos-bd-receipt-paper-wrap">
              <div
                className="thermal-preview-paper pos-receipt-preview-paper"
                data-testid="pos-bd-receipt-paper"
                dangerouslySetInnerHTML={{ __html: formattedReceipt.html }}
              />
            </div>

            <div className="pos-bd-receipt-modal-actions">
              <button
                type="button"
                className="btn btn-primary compact"
                onClick={() => void handleReprint()}
                disabled={printing}
              >
                <Printer size={14} />
                <span>{printing ? 'Printing…' : 'Print Receipt'}</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={handleDownloadReceipt}
              >
                <Download size={14} />
                <span>Download</span>
              </button>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => setReceiptOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
