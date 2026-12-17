import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ChevronRight,
  Clock,
  Eye,
  Gamepad2,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  Smartphone,
  Split,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import type { PosBill, PosBillSummary } from '@rd-dashboard/shared';
import {
  classifyPosBillPaymentMode,
  formatFullIstDate,
  formatPosBillCustomerDisplay,
  formatPosBillTimeIst,
  formatPosPaymentModeLabel,
  getIstDateIsoFromMs,
} from '../../utils/posAllBillsModel.ts';
import { filterTodayIstBills } from '../../utils/posCategoryModel.ts';
import { computeTodayPosCollection } from '../../utils/posSelectionModel.ts';
import {
  getAllPosPrintJobs,
  recordPosPrintAttempt,
  type PosPrintJobRecord,
} from '../../utils/posPrintJobStore.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { printerService } from '../../services/printerService.ts';

export interface PosHomeViewProps {
  readonly bills: readonly PosBill[];
  readonly todaySummary?: PosBillSummary | null;
  readonly useServerTodaySummary?: boolean;
  readonly loading?: boolean;
  readonly pendingOfflineSyncCount?: number;
  readonly onSyncOfflineBills?: () => Promise<void> | void;
  readonly onAddSale: () => void;
  readonly onSelectBill: (bill: PosBill) => void;
  readonly onDirectPrintBill?: (bill: PosBill) => Promise<string | void> | string | void;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

function PosCounterHeroIllustration() {
  return (
    <svg
      className="rd-pos-home-hero-svg"
      viewBox="0 0 180 132"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="rdPosHeroGlow" x1="12" y1="8" x2="168" y2="124" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F16B36" stopOpacity="0.34" />
          <stop offset="55%" stopColor="#FFAA65" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#F16B36" stopOpacity="0.04" />
        </linearGradient>
        <linearGradient id="rdPosOrangeFill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFAA65" />
          <stop offset="100%" stopColor="#F16B36" />
        </linearGradient>
      </defs>

      <rect x="6" y="6" width="168" height="120" rx="26" fill="url(#rdPosHeroGlow)" stroke="rgba(255,170,101,0.28)" strokeWidth="1.2" />

      <rect x="20" y="24" width="84" height="58" rx="16" fill="#201F24" stroke="rgba(255,213,182,0.22)" strokeWidth="1.2" />
      <path
        d="M36 62C37.2 49.8 42.2 42 50 42H74C81.8 42 86.8 49.8 88 62C88.9 69.2 83.2 73.2 78.2 69.5L71.2 64.2H52.8L45.8 69.5C40.8 73.2 35.1 69.2 36 62Z"
        fill="#151515"
        stroke="url(#rdPosOrangeFill)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path d="M46.5 53H53.5M50 49.5V56.5" stroke="#FFF6EE" strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="71.5" cy="51.2" r="2.1" fill="#FFAA65" />
      <circle cx="76" cy="55.2" r="2.1" fill="#F16B36" />
      <rect x="57.5" y="46.2" width="9" height="3.2" rx="1.6" fill="#FFD5B6" opacity="0.85" />

      <rect x="92" y="48" width="68" height="62" rx="16" fill="#201F24" stroke="rgba(241,107,54,0.42)" strokeWidth="1.4" />
      <path d="M111 71H127L125 96H113L111 71Z" fill="url(#rdPosOrangeFill)" />
      <path d="M108.5 71H129.5" stroke="#FFF6EE" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M119 71L122 61H127" stroke="#FFD5B6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M133 83C133 78.5 137.2 75.5 142.5 75.5C147.8 75.5 152 78.5 152 83H133Z" fill="#FFAA65" />
      <rect x="132" y="85.2" width="21" height="3.4" rx="1.7" fill="#F16B36" />
      <rect x="133" y="90.5" width="19" height="4.8" rx="2.4" fill="#FFD5B6" />

      <rect x="26" y="92" width="54" height="18" rx="9" fill="#151515" stroke="rgba(255,170,101,0.34)" strokeWidth="1.2" />
      <circle cx="37" cy="101" r="3" fill="#F16B36" />
      <rect x="44" y="99.2" width="27" height="3.6" rx="1.8" fill="#FFD5B6" opacity="0.85" />
    </svg>
  );
}

export function PosHomeView({
  bills,
  todaySummary,
  useServerTodaySummary = false,
  loading = false,
  pendingOfflineSyncCount = 0,
  onSyncOfflineBills,
  onAddSale,
  onSelectBill,
  onDirectPrintBill,
}: PosHomeViewProps) {
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [printingBillId, setPrintingBillId] = useState<string | null>(null);
  const [printFeedback, setPrintFeedback] = useState<string | null>(null);
  const [printJobsVersion, setPrintJobsVersion] = useState(0);
  const [syncingNow, setSyncingNow] = useState(false);

  const todayIso = useMemo(() => getIstDateIsoFromMs(), []);
  const todayCollection = useMemo(
    () => computeTodayPosCollection(bills, todaySummary, todayIso, useServerTodaySummary),
    [bills, todaySummary, todayIso, useServerTodaySummary],
  );

  const todaysBills = useMemo(
    () => filterTodayIstBills(bills, todayIso),
    [bills, todayIso],
  );

  const printJobsMap = useMemo<Record<string, PosPrintJobRecord>>(
    () => getAllPosPrintJobs(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [printJobsVersion, bills],
  );

  useEffect(() => {
    if (!collectionOpen || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCollectionOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [collectionOpen]);

  const handleQuickPrint = async (bill: PosBill) => {
    if (printingBillId) return;
    setPrintingBillId(bill.id);
    setPrintFeedback(null);
    const existingJob = printJobsMap[bill.id];
    const isReprint = existingJob?.status === 'PRINTED';
    try {
      if (onDirectPrintBill) {
        const msg = await onDirectPrintBill(bill);
        recordPosPrintAttempt({
          billId: bill.id,
          billNumber: bill.billNumber,
          mutationId: bill.offlineMutationId,
          status: 'PRINTED',
          printedDirect: true,
          isAutoPrint: false,
        });
        setPrintJobsVersion((v) => v + 1);
        setPrintFeedback(msg || `Prepared 58mm receipt for ${bill.billNumber}.`);
        return;
      }
      const formatted = formatPosBillReceipt(bill, { isReprint });
      const printedDirect = await printerService.printPosBillTicket(
        formatted.title,
        formatted.html,
        [...formatted.lines],
      );
      recordPosPrintAttempt({
        billId: bill.id,
        billNumber: bill.billNumber,
        mutationId: bill.offlineMutationId,
        status: 'PRINTED',
        printedDirect,
        isAutoPrint: false,
      });
      setPrintJobsVersion((v) => v + 1);
      setPrintFeedback(
        printedDirect
          ? `Printed 58mm receipt for ${bill.billNumber}.`
          : `Opened 58mm print dialog for ${bill.billNumber}.`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Could not print receipt.';
      recordPosPrintAttempt({
        billId: bill.id,
        billNumber: bill.billNumber,
        mutationId: bill.offlineMutationId,
        status: 'PRINT_PENDING',
        printedDirect: false,
        isAutoPrint: false,
        errorMessage: errMsg,
      });
      setPrintJobsVersion((v) => v + 1);
      setPrintFeedback(`Print Pending (${bill.billNumber}): ${errMsg}`);
    } finally {
      setPrintingBillId(null);
    }
  };

  const handleSyncClick = async () => {
    if (!onSyncOfflineBills || syncingNow) return;
    setSyncingNow(true);
    try {
      await onSyncOfflineBills();
    } finally {
      setSyncingNow(false);
    }
  };

  const collectionModal = collectionOpen ? (
    <div
      className="rd-pos-collection-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rd-pos-collection-title"
      data-testid="pos-todays-collection-modal"
      onClick={() => setCollectionOpen(false)}
    >
      <div className="rd-pos-collection-modal" onClick={(e) => e.stopPropagation()}>
        <div className="rd-pos-collection-head">
          <div>
            <span className="rd-pos-collection-eyebrow">RD POS COUNTER · DAILY REGISTER</span>
            <h2 id="rd-pos-collection-title">Today&apos;s Collection</h2>
            <p className="rd-pos-collection-date">{formatFullIstDate(todayCollection.businessDateIso)}</p>
          </div>
          <button
            type="button"
            className="apple-close-btn"
            onClick={() => setCollectionOpen(false)}
            aria-label="Close Today's Collection"
          >
            <X size={16} />
          </button>
        </div>

        <div className="rd-pos-collection-hero-total">
          <span>Total POS Sales Today</span>
          <strong className="tabular-nums" data-testid="pos-collection-total">
            {formatInr(todayCollection.totalSalesInr)}
          </strong>
          <small className="tabular-nums">
            {todayCollection.billsToday} {todayCollection.billsToday === 1 ? 'bill' : 'bills'} settled today
          </small>
        </div>

        <div className="rd-pos-collection-grid">
          <div className="rd-pos-collection-metric is-cash">
            <div className="rd-pos-collection-metric-head">
              <Banknote size={15} />
              <span>Cash Collected</span>
            </div>
            <strong className="tabular-nums">{formatInr(todayCollection.cashCollectedInr)}</strong>
            <span className="rd-pos-collection-pct tabular-nums">{todayCollection.cashSharePct}% share</span>
          </div>

          <div className="rd-pos-collection-metric is-upi">
            <div className="rd-pos-collection-metric-head">
              <Smartphone size={15} />
              <span>UPI Collected</span>
            </div>
            <strong className="tabular-nums">{formatInr(todayCollection.upiCollectedInr)}</strong>
            <span className="rd-pos-collection-pct tabular-nums">{todayCollection.upiSharePct}% share</span>
          </div>
        </div>

        <div
          className="rd-pos-collection-split-bar"
          aria-label={`Cash ${todayCollection.cashSharePct} percent, UPI ${todayCollection.upiSharePct} percent`}
        >
          <div
            className="rd-pos-collection-split-cash"
            style={{ width: `${todayCollection.cashSharePct}%` }}
          />
          <div
            className="rd-pos-collection-split-upi"
            style={{ width: `${todayCollection.upiSharePct}%` }}
          />
        </div>

        <div className="rd-pos-collection-foot">
          <button
            type="button"
            className="rd-pos-collection-close-btn"
            onClick={() => setCollectionOpen(false)}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="rd-pos-home" data-testid="pos-home-view">
      {/* Main Counter Hero Card */}
      <section className="rd-pos-home-hero" aria-label="POS Counter action">
        <div className="rd-pos-home-hero-grid">
          <div className="rd-pos-home-hero-copy">
            <span className="rd-pos-home-eyebrow">RD GAME ZONE · COUNTER POS</span>
            <h1 className="rd-pos-home-title">POS COUNTER</h1>
            <p className="rd-pos-home-sub">Create a new gaming or food sale.</p>

            <button
              type="button"
              className="rd-pos-home-add-cta"
              onClick={onAddSale}
              data-testid="pos-home-add-sale-btn"
            >
              <span className="rd-pos-home-add-icon" aria-hidden="true">
                <Plus size={20} strokeWidth={3} />
              </span>
              <span>ADD SALE</span>
            </button>
          </div>

          <div className="rd-pos-home-hero-art">
            <PosCounterHeroIllustration />
          </div>
        </div>
      </section>

      {/* Secondary Quick Access — Today's Collection */}
      <section className="rd-pos-home-secondary" aria-label="Counter quick access">
        <button
          type="button"
          className="rd-pos-home-quick-card"
          onClick={() => setCollectionOpen(true)}
          data-testid="pos-home-todays-collection-btn"
        >
          <span className="rd-pos-home-quick-ico" aria-hidden="true">
            <Wallet size={20} />
          </span>
          <span className="rd-pos-home-quick-copy">
            <strong>Today&apos;s Collection</strong>
            <span>Tap to inspect today&apos;s Cash, UPI &amp; bill totals</span>
          </span>
          <ChevronRight size={18} className="rd-pos-home-quick-arrow" aria-hidden="true" />
        </button>
      </section>

      {pendingOfflineSyncCount > 0 && (
        <div className="rd-pos-today-sync-strip" role="status">
          <div className="rd-pos-today-sync-copy">
            <Clock size={16} />
            <span>
              <strong>{pendingOfflineSyncCount} offline {pendingOfflineSyncCount === 1 ? 'bill' : 'bills'}</strong> waiting to sync with cloud.
            </span>
          </div>
          {onSyncOfflineBills && (
            <button
              type="button"
              className="rd-pos-today-sync-btn"
              disabled={syncingNow}
              onClick={() => void handleSyncClick()}
            >
              <RefreshCw size={13} />
              <span>{syncingNow ? 'Syncing...' : 'Sync Now'}</span>
            </button>
          )}
        </div>
      )}

      {printFeedback && (
        <div className="pos-info-banner" role="status" style={{ justifyContent: 'space-between' }}>
          <span>{printFeedback}</span>
          <button
            type="button"
            className="apple-close-btn"
            style={{ width: '24px', height: '24px' }}
            onClick={() => setPrintFeedback(null)}
            aria-label="Dismiss print status"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* TODAY'S BILLS (Current India Business Date ONLY, Newest First) */}
      <section
        className="rd-pos-todays-bills"
        aria-label="Today's POS bills"
        data-testid="pos-todays-bills-section"
      >
        <div className="rd-pos-todays-head">
          <div className="rd-pos-todays-title-group">
            <span className="rd-pos-todays-ico" aria-hidden="true">
              <ReceiptText size={17} />
            </span>
            <div>
              <h2>TODAY&apos;S BILLS</h2>
              <p className="rd-pos-todays-date">{formatFullIstDate(todayIso)}</p>
            </div>
          </div>

          <span className="rd-pos-todays-count-pill tabular-nums" data-testid="pos-todays-bills-count">
            {todaysBills.length} {todaysBills.length === 1 ? 'Bill' : 'Bills'}
          </span>
        </div>

        {loading && todaysBills.length === 0 ? (
          <div className="rd-pos-todays-empty" role="status">
            <span>Loading today&apos;s counter bills…</span>
          </div>
        ) : todaysBills.length === 0 ? (
          <div className="rd-pos-todays-empty" data-testid="pos-todays-bills-empty">
            <span className="rd-pos-todays-empty-ico" aria-hidden="true">
              <ReceiptText size={26} />
            </span>
            <strong>No bills created today yet</strong>
            <span>Tap ADD SALE to create today&apos;s first gaming or lounge food bill.</span>
            <button
              type="button"
              className="rd-pos-todays-empty-cta"
              onClick={onAddSale}
            >
              <Plus size={15} />
              <span>Create First Bill</span>
            </button>
          </div>
        ) : (
          <div className="rd-pos-todays-grid" data-testid="pos-todays-bills-list">
            {todaysBills.map((bill) => {
              const mode = classifyPosBillPaymentMode(bill);
              const customer = formatPosBillCustomerDisplay(bill);
              const modeClass =
                mode === 'FULL_CASH' ? 'is-cash' : mode === 'FULL_UPI' ? 'is-upi' : 'is-split';
              const setupNames = (bill.items ?? []).map((i) => i.setupCodeSnapshot || i.setupNameSnapshot);
              const foodUnits = (bill.foodItems ?? []).reduce((sum, f) => sum + f.quantity, 0);
              const printJob = printJobsMap[bill.id];
              const isPrintPending =
                printJob?.status === 'PRINT_PENDING' || printJob?.status === 'PRINT_FAILED';
              const isPendingSync = bill.syncStatus === 'PENDING_SYNC';
              const isSyncFailed = bill.syncStatus === 'SYNC_FAILED';
              const isPaid = bill.paymentStatus === 'PAID';

              return (
                <article
                  key={bill.id}
                  className={`rd-pos-bill-card ${isPendingSync ? 'is-pending-sync' : ''} ${isSyncFailed ? 'is-sync-failed' : ''}`}
                  data-testid={`pos-today-bill-${bill.id}`}
                >
                  {/* Compact Charcoal Header Strip: Bill ID + IST Time */}
                  <div className="rd-pos-bill-card-header">
                    <div className="rd-pos-bill-card-id-wrap">
                      <span className="rd-pos-bill-card-id">{bill.billNumber}</span>
                      <span className="rd-pos-bill-card-time tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        <span>{formatPosBillTimeIst(bill.createdAtIso)}</span>
                      </span>
                    </div>

                    <div className="rd-pos-bill-card-header-badges">
                      {isPendingSync && (
                        <span className="rd-pos-status-pill is-pending-sync">
                          <Clock size={11} />
                          <span>Pending Sync</span>
                        </span>
                      )}
                      {isSyncFailed && (
                        <span className="rd-pos-status-pill is-failed">
                          <AlertTriangle size={11} />
                          <span>Sync Failed</span>
                        </span>
                      )}
                      {isPrintPending && (
                        <span className="rd-pos-status-pill is-print-pending">
                          <Printer size={11} />
                          <span>Print Pending</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Middle Semantic Content Block: Customer + Setups/Food + Prominent Total */}
                  <div className="rd-pos-bill-card-body">
                    <div className="rd-pos-bill-card-info">
                      <strong className="rd-pos-bill-card-customer">{customer}</strong>

                      <div className="rd-pos-bill-card-contents">
                        {setupNames.length > 0 && (
                          <span className="rd-pos-bill-card-line">
                            <Gamepad2 size={13} aria-hidden="true" />
                            <span>
                              {setupNames.length <= 3
                                ? setupNames.join(', ')
                                : `${setupNames.slice(0, 2).join(', ')} +${setupNames.length - 2} more`}
                            </span>
                          </span>
                        )}
                        {foodUnits > 0 && (
                          <span className="rd-pos-bill-card-line">
                            <UtensilsCrossed size={13} aria-hidden="true" />
                            <span>
                              {foodUnits} {foodUnits === 1 ? 'food item' : 'food items'}
                            </span>
                          </span>
                        )}
                      </div>

                      <div className="rd-pos-bill-card-pills">
                        <span className={`rd-pos-status-pill ${isPaid ? 'is-paid' : 'is-unpaid'}`}>
                          {isPaid && <CheckCircle2 size={11} aria-hidden="true" />}
                          <span>{isPaid ? 'Paid' : bill.paymentStatus || 'Pending'}</span>
                        </span>
                        <span className={`rd-pos-status-pill ${modeClass}`}>
                          {mode === 'FULL_CASH' ? (
                            <Banknote size={11} aria-hidden="true" />
                          ) : mode === 'FULL_UPI' ? (
                            <Smartphone size={11} aria-hidden="true" />
                          ) : (
                            <Split size={11} aria-hidden="true" />
                          )}
                          <span>{formatPosPaymentModeLabel(mode)}</span>
                        </span>
                      </div>
                    </div>

                    <div className="rd-pos-bill-card-total-box">
                      <span className="rd-pos-bill-card-total-lbl">Total</span>
                      <strong className="rd-pos-bill-card-total-val tabular-nums">
                        {formatInr(bill.totalAmountInr)}
                      </strong>
                      {mode === 'PARTIAL_CASH_UPI' && (
                        <span className="rd-pos-bill-card-split-note tabular-nums">
                          C ₹{bill.cashAmountInr} · U ₹{bill.upiAmountInr}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Explicit Card Footer Actions: View Details + Print / Reprint */}
                  <div className="rd-pos-bill-card-actions">
                    <button
                      type="button"
                      className="rd-pos-bill-action-view"
                      onClick={() => onSelectBill(bill)}
                      aria-label={`View details for bill ${bill.billNumber}`}
                      data-testid={`pos-today-view-${bill.id}`}
                    >
                      <Eye size={14} />
                      <span>View Details</span>
                    </button>

                    <button
                      type="button"
                      className={`rd-pos-bill-action-print ${isPrintPending ? 'is-retry' : ''}`}
                      disabled={printingBillId === bill.id}
                      onClick={() => void handleQuickPrint(bill)}
                      aria-label={`Print 58mm receipt for ${bill.billNumber}`}
                      data-testid={`pos-today-print-${bill.id}`}
                    >
                      <Printer size={14} />
                      <span>
                        {printingBillId === bill.id
                          ? 'Printing...'
                          : isPrintPending
                            ? 'Retry Print'
                            : printJob?.status === 'PRINTED'
                              ? 'Reprint'
                              : 'Print'}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {collectionModal && typeof document !== 'undefined' && document.body
        ? createPortal(collectionModal, document.body)
        : collectionModal}
    </div>
  );
}
