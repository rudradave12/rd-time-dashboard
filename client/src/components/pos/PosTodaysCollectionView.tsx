import { useMemo } from 'react';
import {
  ArrowLeft,
  Banknote,
  CheckCircle2,
  ChevronRight,
  Clock,
  ReceiptText,
  RefreshCw,
  Smartphone,
  Split,
  Wallet,
} from 'lucide-react';
import type { PosBill } from '@rd-dashboard/shared';
import {
  formatFullIstDate,
  formatPosBillCustomerDisplay,
  formatPosBillTimeIst,
  formatPosPaymentModeLabel,
  getIstDateIsoFromMs,
} from '../../utils/posAllBillsModel.ts';
import { computeTodayPosCollectionDetail } from '../../utils/posSelectionModel.ts';

export interface PosTodaysCollectionViewProps {
  readonly bills: readonly PosBill[];
  readonly loading?: boolean;
  readonly onBackToPosHome: () => void;
  readonly onSelectBill: (bill: PosBill) => void;
  readonly onRefresh?: () => void;
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

/**
 * Dedicated full dark POS page for Today's Collection (`/pos/collection`).
 * Replaces the former white popup modal with a real counter register overview
 * covering Cash, UPI, Cash + UPI Split, Cash vs UPI visual distribution,
 * and clickable recent collection activity for today's IST business date.
 */
export function PosTodaysCollectionView({
  bills,
  loading = false,
  onBackToPosHome,
  onSelectBill,
  onRefresh,
}: PosTodaysCollectionViewProps) {
  const todayIso = useMemo(() => getIstDateIsoFromMs(), []);
  const report = useMemo(
    () => computeTodayPosCollectionDetail(bills, todayIso),
    [bills, todayIso],
  );

  // Donut SVG geometry (circumference for r=46 -> ~289.03)
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  const hasCollected = report.totalReceivedInr > 0;
  const cashDash = hasCollected ? (report.cashCollectedSharePct / 100) * circumference : 0;
  const walletDash = hasCollected ? (report.walletCollectedSharePct / 100) * circumference : 0;
  const upiDash = hasCollected ? Math.max(0, circumference - cashDash - walletDash) : 0;

  return (
    <div className="rd-pos-collection-page" data-testid="pos-collection-page">
      {/* Dedicated Dark POS Header */}
      <header className="rd-pos-collection-page-header">
        <div className="rd-pos-collection-page-head-left">
          <button
            type="button"
            className="rd-pos-newsale-back-btn"
            onClick={onBackToPosHome}
            data-testid="pos-collection-back-btn"
          >
            <ArrowLeft size={16} />
            <span>POS Home</span>
          </button>

          <div className="rd-pos-collection-page-title-wrap">
            <span className="rd-pos-home-eyebrow">RD POS COUNTER · DAILY REGISTER</span>
            <h1 className="rd-pos-collection-page-title">Today&apos;s Collection</h1>
            <p className="rd-pos-collection-page-date">
              {formatFullIstDate(report.businessDateIso)} · IST Business Day
            </p>
          </div>
        </div>

        {onRefresh && (
          <button
            type="button"
            className="rd-pos-dark-ghost-btn"
            onClick={onRefresh}
            aria-label="Refresh today's collection"
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>
        )}
      </header>

      {/* A. Financial Overview Hero */}
      <section
        className="rd-pos-col-hero"
        aria-label="Today's POS financial overview"
        data-testid="pos-collection-hero"
      >
        <div className="rd-pos-col-hero-top">
          <div className="rd-pos-col-hero-main">
            <span className="rd-pos-col-kicker">TODAY&apos;S POS SALES</span>
            <strong className="rd-pos-col-hero-amount tabular-nums" data-testid="pos-collection-total-sales">
              {formatInr(report.totalPosSalesInr)}
            </strong>
            <div className="rd-pos-col-hero-pills">
              <span className="rd-pos-col-pill is-settled tabular-nums">
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>
                  {report.settledBillsCount} {report.settledBillsCount === 1 ? 'Settled Bill' : 'Settled Bills'}
                </span>
              </span>
              <span className="rd-pos-col-pill tabular-nums">
                <ReceiptText size={13} aria-hidden="true" />
                <span>
                  {report.totalBillsCount} {report.totalBillsCount === 1 ? 'Total Bill' : 'Total Bills'}
                </span>
              </span>
              {report.pendingBillsCount > 0 && (
                <span className="rd-pos-col-pill is-warn tabular-nums">
                  <Clock size={13} aria-hidden="true" />
                  <span>{report.pendingBillsCount} Pending / Unpaid</span>
                </span>
              )}
            </div>
          </div>

          <div className="rd-pos-col-hero-received-box">
            <span className="rd-pos-col-received-lbl">TOTAL RECEIVED</span>
            <strong className="rd-pos-col-received-val tabular-nums" data-testid="pos-collection-total-received">
              {formatInr(report.totalReceivedInr)}
            </strong>
            {report.outstandingInr > 0 ? (
              <span className="rd-pos-col-outstanding-note tabular-nums">
                Outstanding {formatInr(report.outstandingInr)}
              </span>
            ) : (
              <span className="rd-pos-col-settled-note">All today&apos;s bills settled</span>
            )}
          </div>
        </div>
      </section>

      {/* B. Payment Method Breakdown (3 Distinct Cards: Cash, UPI, Cash + UPI Split) */}
      <section className="rd-pos-col-section" aria-label="Payment method breakdown">
        <div className="rd-pos-col-section-head">
          <h2>PAYMENT METHOD BREAKDOWN</h2>
          <span className="rd-pos-col-section-sub">
            Each bill counted once in its payment mode
          </span>
        </div>

        <div className="rd-pos-col-method-grid">
          {/* 1. Cash */}
          <article className="rd-pos-col-method-card is-cash" data-testid="pos-collection-card-cash">
            <div className="rd-pos-col-method-head">
              <span className="rd-pos-col-method-ico is-cash" aria-hidden="true">
                <Banknote size={19} />
              </span>
              <div>
                <h3>Cash</h3>
                <span className="rd-pos-col-method-count tabular-nums">
                  {report.fullCash.count} {report.fullCash.count === 1 ? 'bill' : 'bills'}
                </span>
              </div>
              <span className="rd-pos-col-method-share tabular-nums">
                {report.fullCash.sharePct}%
              </span>
            </div>
            <strong className="rd-pos-col-method-amount tabular-nums">
              {formatInr(report.fullCash.amountInr)}
            </strong>
            <span className="rd-pos-col-method-foot">Cash collected from cash bills</span>
          </article>

          {/* 2. UPI */}
          <article className="rd-pos-col-method-card is-upi" data-testid="pos-collection-card-upi">
            <div className="rd-pos-col-method-head">
              <span className="rd-pos-col-method-ico is-upi" aria-hidden="true">
                <Smartphone size={19} />
              </span>
              <div>
                <h3>UPI</h3>
                <span className="rd-pos-col-method-count tabular-nums">
                  {report.fullUpi.count} {report.fullUpi.count === 1 ? 'bill' : 'bills'}
                </span>
              </div>
              <span className="rd-pos-col-method-share tabular-nums">
                {report.fullUpi.sharePct}%
              </span>
            </div>
            <strong className="rd-pos-col-method-amount tabular-nums">
              {formatInr(report.fullUpi.amountInr)}
            </strong>
            <span className="rd-pos-col-method-foot">UPI collected from UPI bills</span>
          </article>

          {/* 3. Full Digital Wallet */}
          <article className="rd-pos-col-method-card is-wallet" data-testid="pos-collection-card-wallet">
            <div className="rd-pos-col-method-head">
              <span className="rd-pos-col-method-ico is-wallet" aria-hidden="true">
                <Wallet size={19} />
              </span>
              <div>
                <h3>Wallet</h3>
                <span className="rd-pos-col-method-count tabular-nums">
                  {report.fullWallet.count} {report.fullWallet.count === 1 ? 'bill' : 'bills'}
                </span>
              </div>
              <span className="rd-pos-col-method-share tabular-nums">
                {report.fullWallet.sharePct}%
              </span>
            </div>
            <strong className="rd-pos-col-method-amount tabular-nums">
              {formatInr(report.fullWallet.amountInr)}
            </strong>
            <span className="rd-pos-col-method-foot">Settled from member Digital Wallets</span>
          </article>

          {/* 4. Split Payments */}
          <article className="rd-pos-col-method-card is-split" data-testid="pos-collection-card-split">
            <div className="rd-pos-col-method-head">
              <span className="rd-pos-col-method-ico is-split" aria-hidden="true">
                <Split size={19} />
              </span>
              <div>
                <h3>Split Payments</h3>
                <span className="rd-pos-col-method-count tabular-nums">
                  {report.split.count} {report.split.count === 1 ? 'split bill' : 'split bills'}
                </span>
              </div>
              <span className="rd-pos-col-method-share is-split tabular-nums">
                {report.split.sharePct}%
              </span>
            </div>

            <div className="rd-pos-col-split-totals">
              <div>
                <span className="rd-pos-col-split-lbl">Split Received</span>
                <strong className="rd-pos-col-method-amount tabular-nums">
                  {formatInr(report.split.totalReceivedInr)}
                </strong>
              </div>
              <div className="rd-pos-col-split-billed">
                <span className="rd-pos-col-split-lbl">Split Bill Total</span>
                <strong className="tabular-nums">{formatInr(report.split.totalBillAmountInr)}</strong>
              </div>
            </div>

            <div className="rd-pos-col-split-breakdown">
              <div className="rd-pos-col-split-chip is-cash">
                <span>Cash Portion</span>
                <strong className="tabular-nums">{formatInr(report.split.cashPortionInr)}</strong>
              </div>
              <div className="rd-pos-col-split-chip is-upi">
                <span>UPI Portion</span>
                <strong className="tabular-nums">{formatInr(report.split.upiPortionInr)}</strong>
              </div>
              {report.split.walletPortionInr > 0 && (
                <div className="rd-pos-col-split-chip is-wallet">
                  <span>Wallet Portion</span>
                  <strong className="tabular-nums">{formatInr(report.split.walletPortionInr)}</strong>
                </div>
              )}
            </div>
          </article>
        </div>
      </section>

      {/* C. Collection Overview + Cash vs UPI Distribution Visual */}
      <section className="rd-pos-col-overview-grid" aria-label="Cash and UPI collection distribution">
        <div className="rd-pos-col-panel">
          <div className="rd-pos-col-panel-head">
            <span className="rd-pos-col-kicker">COLLECTION TOTALS</span>
            <h3>Cash &amp; UPI Combined Register</h3>
          </div>

          <div className="rd-pos-col-summary-rows">
            <div className="rd-pos-col-summary-row">
              <span className="rd-pos-col-row-dot is-cash" aria-hidden="true" />
              <span className="rd-pos-col-row-lbl">Total Cash Collected (Full + Split)</span>
              <strong className="rd-pos-col-row-val is-cash tabular-nums" data-testid="pos-collection-total-cash">
                {formatInr(report.totalCashCollectedInr)}
              </strong>
            </div>
            <div className="rd-pos-col-summary-row">
              <span className="rd-pos-col-row-dot is-upi" aria-hidden="true" />
              <span className="rd-pos-col-row-lbl">Total UPI Collected (Full + Split)</span>
              <strong className="rd-pos-col-row-val is-upi tabular-nums" data-testid="pos-collection-total-upi">
                {formatInr(report.totalUpiCollectedInr)}
              </strong>
            </div>
            <div className="rd-pos-col-summary-row">
              <span className="rd-pos-col-row-dot is-wallet" aria-hidden="true" />
              <span className="rd-pos-col-row-lbl">Total Digital Wallet (Full + Split)</span>
              <strong className="rd-pos-col-row-val is-wallet tabular-nums" data-testid="pos-collection-total-wallet">
                {formatInr(report.totalWalletCollectedInr)}
              </strong>
            </div>
            <div className="rd-pos-col-summary-row is-emphasis">
              <span className="rd-pos-col-row-lbl">Total Received Today</span>
              <strong className="rd-pos-col-row-val tabular-nums">
                {formatInr(report.totalReceivedInr)}
              </strong>
            </div>
            <div className="rd-pos-col-summary-row">
              <span className="rd-pos-col-row-lbl">Total POS Sales Billed</span>
              <strong className="rd-pos-col-row-val tabular-nums">
                {formatInr(report.totalPosSalesInr)}
              </strong>
            </div>
            {report.outstandingInr > 0 && (
              <div className="rd-pos-col-summary-row is-warn">
                <span className="rd-pos-col-row-lbl">Outstanding / Unpaid</span>
                <strong className="rd-pos-col-row-val tabular-nums">
                  {formatInr(report.outstandingInr)}
                </strong>
              </div>
            )}
          </div>
        </div>

        {/* Graphical Cash vs UPI Donut + Share Bar */}
        <div className="rd-pos-col-panel rd-pos-col-chart-panel" data-testid="pos-collection-chart">
          <div className="rd-pos-col-panel-head">
            <span className="rd-pos-col-kicker">COLLECTION MIX</span>
            <h3>Cash vs UPI Distribution</h3>
          </div>

          <div className="rd-pos-col-donut-wrap">
            <svg
              className="rd-pos-col-donut-svg"
              viewBox="0 0 120 120"
              role="img"
              aria-label={`Cash ${report.cashCollectedSharePct} percent, Wallet ${report.walletCollectedSharePct} percent, UPI ${report.upiCollectedSharePct} percent`}
            >
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="#28272D"
                strokeWidth="14"
              />
              {hasCollected && upiDash > 0 && (
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke="#F16B36"
                  strokeWidth="14"
                  strokeDasharray={`${upiDash} ${circumference}`}
                  strokeDashoffset={-(cashDash + walletDash)}
                  transform="rotate(-90 60 60)"
                />
              )}
              {hasCollected && walletDash > 0 && (
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke="#A855F7"
                  strokeWidth="14"
                  strokeDasharray={`${walletDash} ${circumference}`}
                  strokeDashoffset={-cashDash}
                  transform="rotate(-90 60 60)"
                />
              )}
              {hasCollected && cashDash > 0 && (
                <circle
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke="#22C55E"
                  strokeWidth="14"
                  strokeDasharray={`${cashDash} ${circumference}`}
                  strokeDashoffset="0"
                  transform="rotate(-90 60 60)"
                />
              )}
              <text x="60" y="55" textAnchor="middle" className="rd-pos-col-donut-lbl">
                RECEIVED
              </text>
              <text x="60" y="72" textAnchor="middle" className="rd-pos-col-donut-val">
                {formatInr(report.totalReceivedInr)}
              </text>
            </svg>

            <div className="rd-pos-col-chart-legend">
              <div className="rd-pos-col-legend-item">
                <div className="rd-pos-col-legend-top">
                  <span className="rd-pos-col-row-dot is-cash" aria-hidden="true" />
                  <span>Cash</span>
                  <strong className="tabular-nums">{report.cashCollectedSharePct}%</strong>
                </div>
                <div className="rd-pos-col-legend-amount tabular-nums">
                  {formatInr(report.totalCashCollectedInr)}
                </div>
              </div>

              <div className="rd-pos-col-legend-item">
                <div className="rd-pos-col-legend-top">
                  <span className="rd-pos-col-row-dot is-upi" aria-hidden="true" />
                  <span>UPI</span>
                  <strong className="tabular-nums">{report.upiCollectedSharePct}%</strong>
                </div>
                <div className="rd-pos-col-legend-amount tabular-nums">
                  {formatInr(report.totalUpiCollectedInr)}
                </div>
              </div>

              <div className="rd-pos-col-legend-item">
                <div className="rd-pos-col-legend-top">
                  <span className="rd-pos-col-row-dot is-wallet" aria-hidden="true" />
                  <span>Wallet</span>
                  <strong className="tabular-nums">{report.walletCollectedSharePct}%</strong>
                </div>
                <div className="rd-pos-col-legend-amount tabular-nums">
                  {formatInr(report.totalWalletCollectedInr)}
                </div>
              </div>
            </div>
          </div>

          <div
            className="rd-pos-col-bar-track"
            aria-hidden="true"
          >
            <div
              className="rd-pos-col-bar-cash"
              style={{ width: `${report.cashCollectedSharePct}%` }}
            />
            {report.walletCollectedSharePct > 0 && (
              <div
                className="rd-pos-col-bar-wallet"
                style={{ width: `${report.walletCollectedSharePct}%` }}
              />
            )}
            <div
              className="rd-pos-col-bar-upi"
              style={{ width: `${report.upiCollectedSharePct}%` }}
            />
          </div>
        </div>
      </section>

      {/* D. Recent Collection Activity */}
      <section className="rd-pos-col-section" aria-label="Recent collection activity">
        <div className="rd-pos-col-section-head">
          <h2>RECENT COLLECTION ACTIVITY</h2>
          <span className="rd-pos-col-section-sub tabular-nums">
            {report.recentActivity.length} {report.recentActivity.length === 1 ? 'payment' : 'payments'} today
          </span>
        </div>

        {loading && report.recentActivity.length === 0 ? (
          <div className="rd-pos-col-empty" role="status">
            <span>Loading today&apos;s POS collection activity…</span>
          </div>
        ) : report.recentActivity.length === 0 ? (
          <div className="rd-pos-col-empty" data-testid="pos-collection-empty">
            <Wallet size={28} color="#F16B36" />
            <strong>No POS collections recorded today yet</strong>
            <span>Completed Cash, UPI, and Cash + UPI Split counter bills will appear here automatically.</span>
          </div>
        ) : (
          <div className="rd-pos-col-activity-list" data-testid="pos-collection-activity-list">
            {report.recentActivity.map((row) => {
              const modeClass =
                row.mode === 'FULL_CASH'
                  ? 'is-cash'
                  : row.mode === 'FULL_UPI'
                    ? 'is-upi'
                    : row.mode === 'FULL_WALLET'
                      ? 'is-wallet'
                      : 'is-split';
              const customer = formatPosBillCustomerDisplay(row.bill);

              return (
                <button
                  key={row.bill.id}
                  type="button"
                  className="rd-pos-col-activity-row"
                  onClick={() => onSelectBill(row.bill)}
                  data-testid={`pos-collection-row-${row.bill.id}`}
                >
                  <div className="rd-pos-col-activity-left">
                    <div className="rd-pos-col-activity-top">
                      <span className="rd-pos-col-activity-id">{row.bill.billNumber}</span>
                      <span className="rd-pos-col-activity-time tabular-nums">
                        <Clock size={11} aria-hidden="true" />
                        <span>{formatPosBillTimeIst(row.bill.createdAtIso)}</span>
                      </span>
                      <span className={`rd-pos-col-mode-badge ${modeClass}`}>
                        {formatPosPaymentModeLabel(row.mode)}
                      </span>
                    </div>

                    <div className="rd-pos-col-activity-meta">
                      <span className="rd-pos-col-activity-cust">{customer}</span>
                      {row.walletReceivedInr > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">Wallet {formatInr(row.walletReceivedInr)}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">Cash {formatInr(row.cashReceivedInr)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">UPI {formatInr(row.upiReceivedInr)}</span>
                    </div>
                  </div>

                  <div className="rd-pos-col-activity-right">
                    <div className="rd-pos-col-activity-amt-col">
                      <strong className="tabular-nums">{formatInr(row.totalReceivedInr)}</strong>
                      <span className={`rd-pos-col-status-text ${row.isSettled ? 'is-paid' : 'is-pending'}`}>
                        {row.isSettled ? 'Paid' : row.bill.paymentStatus || 'Pending'}
                      </span>
                    </div>
                    <ChevronRight size={17} className="rd-pos-col-row-arrow" aria-hidden="true" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
