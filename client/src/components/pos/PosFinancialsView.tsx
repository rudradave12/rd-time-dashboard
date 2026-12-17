import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Gamepad2,
  HelpCircle,
  Monitor,
  Receipt,
  RefreshCw,
  UtensilsCrossed,
} from 'lucide-react';
import type {
  PosFinancialsFilter,
  PosFinancialsReport,
  PosSetupCategory,
} from '@rd-dashboard/shared';
import {
  buildCategoryRevenuePresentation,
  buildMatrixChartModel,
  buildPaymentSplitSummary,
  computeFinancialReconciliationSummary,
  filterAndGroupFoodRevenue,
  formatInrAmount,
  formatSignedInrDiff,
  getAuthoritativeFoodSalesInr,
  getAuthoritativeSetupSalesInr,
  groupSetupRevenueByCategory,
  type FinancialReconciliationSummary,
} from '../../utils/posFinancialsModel.ts';
import { formatIstReportDate } from '../../utils/posReportExporter.ts';
import { FoodOrderThumbnail } from '../history/HistoryFoodArtwork.tsx';
import { PosFinancialsPeriodBar } from './financials/PosFinancialsPeriodBar.tsx';
import { PaymentSplitGauge, TallyMatrixBarChart } from './financials/PosFinancialsCharts.tsx';

export { computeFinancialReconciliationSummary };
export type { FinancialReconciliationSummary };

export interface PosFinancialsViewProps {
  readonly financials: PosFinancialsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: PosFinancialsFilter;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
  readonly onInspectDateBills: (businessDate: string) => void;
  readonly onOpenFoodRevenue?: (categoryFilter?: string) => void;
  readonly onOpenSetupRevenue?: (category?: PosSetupCategory) => void;
  readonly onOpenExports?: () => void;
  readonly onOpenAllBills?: () => void;
}

export function PosFinancialsView({
  financials,
  loading,
  error,
  filter,
  onChangeFilter,
  onRefresh,
  onInspectDateBills,
  onOpenFoodRevenue,
  onOpenSetupRevenue,
  onOpenExports,
  onOpenAllBills,
}: PosFinancialsViewProps) {
  const reconciliation = useMemo(
    () => computeFinancialReconciliationSummary(financials),
    [financials],
  );

  const paymentSplit = useMemo(
    () => (financials ? buildPaymentSplitSummary(financials) : null),
    [financials],
  );

  const categories = useMemo(
    () => (financials ? buildCategoryRevenuePresentation(financials) : []),
    [financials],
  );

  const setupGroups = useMemo(
    () => (financials ? groupSetupRevenueByCategory(financials) : []),
    [financials],
  );

  const foodSummary = useMemo(
    () => filterAndGroupFoodRevenue(financials?.foodRevenue, { sortBy: 'revenue' }),
    [financials?.foodRevenue],
  );

  const matrixChart = useMemo(
    () => (financials ? buildMatrixChartModel(financials) : null),
    [financials],
  );

  const setupSalesInr = financials ? getAuthoritativeSetupSalesInr(financials) : 0;
  const foodSalesInr = financials ? getAuthoritativeFoodSalesInr(financials) : 0;
  const topFoodItems = foodSummary.filteredItems.slice(0, 5);

  return (
    <div className="rd-posf-page">
      {/* Unified Reporting Period Selector */}
      <PosFinancialsPeriodBar
        financials={financials}
        filter={filter}
        loading={loading}
        onChangeFilter={onChangeFilter}
        onRefresh={onRefresh}
      />

      {error && (
        <div className="rd-posf-alert is-error" role="alert">
          <div className="rd-posf-alert-copy">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
          <button type="button" className="rd-posf-alert-btn" onClick={onRefresh}>
            <RefreshCw size={13} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {loading && !financials ? (
        <section className="rd-posf-skeleton-stack" aria-label="Loading POS financials">
          <div className="rd-posf-skeleton is-hero" />
          <div className="rd-posf-kpi-grid">
            <div className="rd-posf-skeleton is-kpi" />
            <div className="rd-posf-skeleton is-kpi" />
            <div className="rd-posf-skeleton is-kpi" />
            <div className="rd-posf-skeleton is-kpi" />
          </div>
          <div className="rd-posf-skeleton is-card" />
        </section>
      ) : !financials ? (
        <section className="rd-posf-empty-card" aria-label="Financials unavailable">
          <Receipt size={28} strokeWidth={1.9} />
          <h2>Financial report unavailable</h2>
          <p>
            Connect to the cloud ledger and refresh to load standalone POS sales, payment splits, and reconciliation totals.
          </p>
          <button type="button" className="rd-posf-primary-btn" onClick={onRefresh}>
            <RefreshCw size={14} />
            <span>Refresh Financials</span>
          </button>
        </section>
      ) : (
        <>
          {/* Reconciliation Discrepancy Banner (Never Suppressed) */}
          {reconciliation.status === 'difference' && (
            <div className="rd-posf-alert is-error" role="alert">
              <div className="rd-posf-alert-copy">
                <AlertTriangle size={17} />
                <div>
                  <strong>Reconciliation Difference Detected</strong>
                  <p>{reconciliation.warningReasons.join(' ')}</p>
                </div>
              </div>
            </div>
          )}

          {/* 1. HERO FINANCIAL OVERVIEW + QUICK DRILL-DOWN TILES + 2-COL SUPPORTING KPIs */}
          <section className="rd-posf-overview-grid" aria-label="POS financial overview">
            <div className="rd-posf-hero-stack">
              {/* Tally-inspired Charcoal Balance Card adapted to RD */}
              <div className="rd-posf-hero-card">
                <div className="rd-posf-hero-top">
                  <span className="rd-posf-hero-label">Total POS Sales</span>
                  <span className="rd-posf-hero-currency">INR · Counter POS</span>
                </div>

                <div className="rd-posf-hero-amount tabular-nums">
                  {formatInrAmount(financials.totalBilledSalesInr)}
                </div>

                <div className="rd-posf-hero-split-line">
                  <span>
                    Setup Sales <strong className="tabular-nums">{formatInrAmount(setupSalesInr)}</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Food &amp; Add-ons <strong className="tabular-nums">{formatInrAmount(foodSalesInr)}</strong>
                  </span>
                </div>

                <div className="rd-posf-hero-bottom">
                  <span className="rd-posf-hero-bills tabular-nums">
                    {financials.billCount} confirmed {financials.billCount === 1 ? 'bill' : 'bills'}
                  </span>
                  <span className="rd-posf-hero-emblem" aria-hidden="true">
                    <span className="rd-posf-emblem-dot is-orange" />
                    <span className="rd-posf-emblem-dot is-white" />
                  </span>
                </div>
              </div>

              {/* 4 Tactile Quick Destination Tiles (Tally middle-screen rhythm) */}
              <div className="rd-posf-quick-grid" role="navigation" aria-label="Financial breakdown shortcuts">
                <button
                  type="button"
                  className="rd-posf-quick-tile is-accent"
                  onClick={() => onOpenExports?.()}
                >
                  <span className="rd-posf-quick-icon is-orange">
                    <Download size={17} strokeWidth={2.2} />
                  </span>
                  <span className="rd-posf-quick-label">Exports</span>
                </button>

                <button
                  type="button"
                  className="rd-posf-quick-tile"
                  onClick={() => onOpenSetupRevenue?.()}
                >
                  <span className="rd-posf-quick-icon">
                    <Gamepad2 size={17} strokeWidth={2.1} />
                  </span>
                  <span className="rd-posf-quick-label">Setups</span>
                </button>

                <button
                  type="button"
                  className="rd-posf-quick-tile"
                  onClick={() => onOpenFoodRevenue?.()}
                >
                  <span className="rd-posf-quick-icon">
                    <UtensilsCrossed size={17} strokeWidth={2.1} />
                  </span>
                  <span className="rd-posf-quick-label">Food</span>
                </button>

                <button
                  type="button"
                  className="rd-posf-quick-tile"
                  onClick={() => onOpenAllBills?.()}
                >
                  <span className="rd-posf-quick-icon">
                    <Receipt size={17} strokeWidth={2.1} />
                  </span>
                  <span className="rd-posf-quick-label">All Bills</span>
                </button>
              </div>
            </div>

            {/* 2-Column Supporting KPI Grid */}
            <div className="rd-posf-kpi-grid" aria-label="Key financial metrics">
              <div className="rd-posf-kpi-card">
                <span className="rd-posf-kpi-label">Cash Received</span>
                <strong className="rd-posf-kpi-value is-cash tabular-nums">
                  {formatInrAmount(financials.totalCashInr)}
                </strong>
                <span className="rd-posf-kpi-sub tabular-nums">
                  {paymentSplit ? `${paymentSplit.cashSharePct.toFixed(1)}% of received` : '—'}
                </span>
              </div>

              <div className="rd-posf-kpi-card">
                <span className="rd-posf-kpi-label">UPI Received</span>
                <strong className="rd-posf-kpi-value is-upi tabular-nums">
                  {formatInrAmount(financials.totalUpiInr)}
                </strong>
                <span className="rd-posf-kpi-sub tabular-nums">
                  {paymentSplit ? `${paymentSplit.upiSharePct.toFixed(1)}% of received` : '—'}
                </span>
              </div>

              <div className="rd-posf-kpi-card">
                <span className="rd-posf-kpi-label">Total Received</span>
                <strong className="rd-posf-kpi-value tabular-nums">
                  {formatInrAmount(financials.totalReceivedInr)}
                </strong>
                <span className="rd-posf-kpi-sub">
                  {reconciliation.status === 'balanced'
                    ? 'Matches billed sales'
                    : `Diff ${formatSignedInrDiff(reconciliation.salesVsReceivedDiffInr)}`}
                </span>
              </div>

              <div className="rd-posf-kpi-card">
                <span className="rd-posf-kpi-label">Confirmed Bills</span>
                <strong className="rd-posf-kpi-value tabular-nums">
                  {financials.billCount}
                </strong>
                <span className="rd-posf-kpi-sub tabular-nums">
                  {financials.paymentBreakdown.partialSplitCount > 0
                    ? `${financials.paymentBreakdown.partialSplitCount} Cash + UPI split`
                    : 'Standalone POS only'}
                </span>
              </div>
            </div>
          </section>

          {/* 2. PAYMENT MODE BREAKDOWN + 3. FINANCIAL RECONCILIATION */}
          <div className="rd-posf-two-col">
            {paymentSplit && (
              <section className="rd-posf-card" aria-label="Payment mode breakdown">
                <div className="rd-posf-card-head">
                  <div>
                    <h2>Payment Mode Breakdown</h2>
                    <p>Canonical non-duplicated counter ledger</p>
                  </div>
                </div>

                <PaymentSplitGauge split={paymentSplit} />

                <div className="rd-posf-ledger-list">
                  <div className="rd-posf-ledger-row">
                    <div className="rd-posf-ledger-copy">
                      <strong>Full Cash Bills</strong>
                      <span>
                        {paymentSplit.fullCashCount} {paymentSplit.fullCashCount === 1 ? 'bill' : 'bills'}
                      </span>
                    </div>
                    <strong className="rd-posf-ledger-amt is-cash tabular-nums">
                      {formatInrAmount(paymentSplit.fullCashTotalInr)}
                    </strong>
                  </div>

                  <div className="rd-posf-ledger-row">
                    <div className="rd-posf-ledger-copy">
                      <strong>Full UPI Bills</strong>
                      <span>
                        {paymentSplit.fullUpiCount} {paymentSplit.fullUpiCount === 1 ? 'bill' : 'bills'}
                      </span>
                    </div>
                    <strong className="rd-posf-ledger-amt is-upi tabular-nums">
                      {formatInrAmount(paymentSplit.fullUpiTotalInr)}
                    </strong>
                  </div>

                  <div className="rd-posf-ledger-row">
                    <div className="rd-posf-ledger-copy">
                      <strong>Cash + UPI Split Bills</strong>
                      <span className="tabular-nums">
                        {paymentSplit.partialSplitCount}{' '}
                        {paymentSplit.partialSplitCount === 1 ? 'bill' : 'bills'} ·{' '}
                        {formatInrAmount(paymentSplit.partialCashInr)} Cash /{' '}
                        {formatInrAmount(paymentSplit.partialUpiInr)} UPI
                      </span>
                    </div>
                    <strong className="rd-posf-ledger-amt tabular-nums">
                      {formatInrAmount(paymentSplit.partialTotalInr)}
                    </strong>
                  </div>
                </div>
              </section>
            )}

            <section className="rd-posf-card" aria-label="Financial reconciliation">
              <div className="rd-posf-card-head">
                <div>
                  <h2>Financial Reconciliation</h2>
                  <p>Header totals verified against payment ledger</p>
                </div>
                <span
                  className={`rd-posf-recon-status is-${reconciliation.status}`}
                  aria-label={`Reconciliation status: ${
                    reconciliation.status === 'balanced'
                      ? 'Balanced'
                      : reconciliation.status === 'difference'
                        ? 'Difference detected'
                        : 'Unable to verify'
                  }`}
                >
                  {reconciliation.status === 'balanced' ? (
                    <>
                      <CheckCircle2 size={15} />
                      <span>Balanced</span>
                    </>
                  ) : reconciliation.status === 'difference' ? (
                    <>
                      <AlertTriangle size={15} />
                      <span>Difference</span>
                    </>
                  ) : (
                    <>
                      <HelpCircle size={15} />
                      <span>Unverified</span>
                    </>
                  )}
                </span>
              </div>

              {/* Expected vs Received vs Difference */}
              <div className="rd-posf-recon-compare">
                <div className="rd-posf-recon-cell">
                  <span>Expected Sales</span>
                  <strong className="tabular-nums">
                    {formatInrAmount(reconciliation.expectedTotalInr)}
                  </strong>
                </div>
                <div className="rd-posf-recon-cell">
                  <span>Received</span>
                  <strong className="tabular-nums">
                    {formatInrAmount(reconciliation.receivedTotalInr)}
                  </strong>
                </div>
                <div className="rd-posf-recon-cell">
                  <span>Difference</span>
                  <strong
                    className={`tabular-nums ${
                      reconciliation.salesVsReceivedDiffInr === 0 ? 'is-cash' : 'is-danger'
                    }`}
                  >
                    {formatSignedInrDiff(reconciliation.salesVsReceivedDiffInr)}
                  </strong>
                </div>
              </div>

              <div className="rd-posf-ledger-list">
                <div className="rd-posf-ledger-row">
                  <div className="rd-posf-ledger-copy">
                    <strong>Cash Header vs Ledger</strong>
                    <span>
                      {reconciliation.cashVsLedgerDiffInr === 0 ? 'Matched' : 'Variance found'}
                    </span>
                  </div>
                  <strong className="rd-posf-ledger-amt is-cash tabular-nums">
                    {formatInrAmount(financials.totalCashInr)} /{' '}
                    {formatInrAmount(financials.paymentBreakdown.ledgerCashInr)}
                  </strong>
                </div>

                <div className="rd-posf-ledger-row">
                  <div className="rd-posf-ledger-copy">
                    <strong>UPI Header vs Ledger</strong>
                    <span>
                      {reconciliation.upiVsLedgerDiffInr === 0 ? 'Matched' : 'Variance found'}
                    </span>
                  </div>
                  <strong className="rd-posf-ledger-amt is-upi tabular-nums">
                    {formatInrAmount(financials.totalUpiInr)} /{' '}
                    {formatInrAmount(financials.paymentBreakdown.ledgerUpiInr)}
                  </strong>
                </div>

                <div className="rd-posf-ledger-row">
                  <div className="rd-posf-ledger-copy">
                    <strong>Setup Sales / Food Sales</strong>
                    <span>Independent gaming &amp; counter food totals</span>
                  </div>
                  <strong className="rd-posf-ledger-amt tabular-nums">
                    {formatInrAmount(setupSalesInr)} / {formatInrAmount(foodSalesInr)}
                  </strong>
                </div>
              </div>
            </section>
          </div>

          {/* 4. VISUAL CHART + DARK CHARCOAL CATEGORY-WISE REVENUE PANEL */}
          <section className="rd-posf-analytics-band" aria-label="Category-wise revenue and distribution">
            {matrixChart && (
              <TallyMatrixBarChart
                model={matrixChart}
                onSelectBar={(bar) => {
                  if (matrixChart.mode === 'daily' && bar.businessDate) {
                    // Selection highlights bar; user can inspect bills from Daily Breakdown below
                    return;
                  }
                }}
              />
            )}

            {/* Tally-inspired Charcoal Top Categories Panel */}
            <div className="rd-posf-dark-panel">
              <div className="rd-posf-dark-panel-head">
                <div>
                  <h2>Category-wise Revenue</h2>
                  <p>
                    {categories.length} active {categories.length === 1 ? 'stream' : 'streams'} · Tap to inspect
                  </p>
                </div>
              </div>

              {categories.length === 0 ? (
                <p className="rd-posf-dark-empty">
                  No confirmed sales recorded in this reporting period.
                </p>
              ) : (
                <div className="rd-posf-dark-cat-list">
                  {categories.map((cat) => (
                    <button
                      key={cat.category}
                      type="button"
                      className="rd-posf-dark-cat-item"
                      onClick={() => {
                        if (cat.kind === 'setup') {
                          onOpenSetupRevenue?.(cat.category as PosSetupCategory);
                        } else {
                          onOpenFoodRevenue?.(String(cat.category));
                        }
                      }}
                    >
                      <div className="rd-posf-dark-cat-top">
                        <div className="rd-posf-dark-cat-title">
                          <strong>{cat.categoryLabel}</strong>
                          <span>
                            {cat.billCount} {cat.billCount === 1 ? 'bill' : 'bills'} ·{' '}
                            {cat.sharePct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="rd-posf-dark-cat-right">
                          <strong className="tabular-nums">
                            {formatInrAmount(cat.totalRevenueInr)}
                          </strong>
                          <ChevronRight size={15} />
                        </div>
                      </div>
                      <div className="rd-posf-dark-bar-track" aria-hidden="true">
                        <div
                          className={`rd-posf-dark-bar-fill ${cat.kind === 'food' ? 'is-warm' : 'is-orange'}`}
                          style={{ width: `${Math.min(100, Math.max(cat.totalRevenueInr > 0 ? 4 : 0, cat.sharePct))}%` }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 5. FOOD & ADD-ONS REVENUE SUMMARY + 6. SETUP-WISE REVENUE SUMMARY */}
          <div className="rd-posf-two-col">
            {/* 5. Food & Add-ons Revenue Summary */}
            <section className="rd-posf-card" aria-label="Food and add-ons revenue summary">
              <div className="rd-posf-card-head">
                <div>
                  <h2>Food &amp; Add-ons Revenue</h2>
                  <p>
                    {foodSummary.filteredItems.length} menu{' '}
                    {foodSummary.filteredItems.length === 1 ? 'item' : 'items'} ·{' '}
                    {foodSummary.totalQuantity} sold
                  </p>
                </div>
                <strong className="rd-posf-head-total is-upi tabular-nums">
                  {formatInrAmount(foodSalesInr)}
                </strong>
              </div>

              {topFoodItems.length === 0 ? (
                <div className="rd-posf-inline-empty">
                  <UtensilsCrossed size={18} />
                  <span>No standalone POS food or add-on sales recorded in this period.</span>
                </div>
              ) : (
                <div className="rd-posf-compact-list">
                  {topFoodItems.map((item) => (
                    <div key={item.foodItemId} className="rd-posf-food-preview-row">
                      <FoodOrderThumbnail
                        category={item.categoryLabel}
                        name={item.foodName}
                        size="sm"
                      />
                      <div className="rd-posf-food-preview-copy">
                        <strong>
                          {item.foodName}
                          {item.itemType === 'ADD_ON' ? ' · Add-on' : ''}
                        </strong>
                        <span>
                          {item.categoryLabel} · {item.billCount}{' '}
                          {item.billCount === 1 ? 'bill' : 'bills'} · {item.totalQuantity}×
                        </span>
                      </div>
                      <strong className="rd-posf-row-amount tabular-nums">
                        {formatInrAmount(item.totalRevenueInr)}
                      </strong>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="rd-posf-section-cta"
                onClick={() => onOpenFoodRevenue?.()}
              >
                <span>View All Food Revenue</span>
                <ArrowUpRight size={15} />
              </button>
            </section>

            {/* 6. Setup-wise Revenue Summary */}
            <section className="rd-posf-card" aria-label="Setup-wise revenue summary">
              <div className="rd-posf-card-head">
                <div>
                  <h2>Setup-wise Revenue</h2>
                  <p>
                    {setupGroups.length} gaming{' '}
                    {setupGroups.length === 1 ? 'category' : 'categories'} ·{' '}
                    {financials.setupRevenue.length} setups
                  </p>
                </div>
                <strong className="rd-posf-head-total tabular-nums">
                  {formatInrAmount(setupSalesInr)}
                </strong>
              </div>

              {setupGroups.length === 0 ? (
                <div className="rd-posf-inline-empty">
                  <Monitor size={18} />
                  <span>No setup billing recorded in this period.</span>
                </div>
              ) : (
                <div className="rd-posf-compact-list">
                  {setupGroups.map((group) => (
                    <button
                      key={group.category}
                      type="button"
                      className="rd-posf-setup-summary-row"
                      onClick={() => onOpenSetupRevenue?.(group.category)}
                    >
                      <div className="rd-posf-setup-summary-top">
                        <div>
                          <strong>{group.categoryLabel}</strong>
                          <span>
                            {group.totalBills} {group.totalBills === 1 ? 'bill' : 'bills'} ·{' '}
                            {group.totalHours}h · {group.shareOfSetupSalesPct.toFixed(1)}%
                          </span>
                        </div>
                        <div className="rd-posf-setup-summary-right">
                          <strong className="tabular-nums">
                            {formatInrAmount(group.totalRevenueInr)}
                          </strong>
                          <ChevronRight size={15} />
                        </div>
                      </div>
                      <div className="rd-posf-light-bar-track" aria-hidden="true">
                        <div
                          className="rd-posf-light-bar-fill"
                          style={{
                            width: `${Math.min(100, Math.max(group.totalRevenueInr > 0 ? 4 : 0, group.shareOfSetupSalesPct))}%`,
                          }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="rd-posf-section-cta"
                onClick={() => onOpenSetupRevenue?.()}
              >
                <span>View All Setup Revenue</span>
                <ArrowUpRight size={15} />
              </button>
            </section>
          </div>

          {/* 7. EXPORT REPORTS ENTRY + DAILY BREAKDOWN DRILL-DOWN */}
          <div className="rd-posf-two-col">
            <section className="rd-posf-export-entry" aria-label="Export reports">
              <div className="rd-posf-export-entry-copy">
                <span className="rd-posf-eyebrow">AUTHORITATIVE REPORTS</span>
                <h2>Export POS Financial Reports</h2>
                <p>
                  Download verified PDF summaries, 6-sheet Excel workbooks (.xlsx), or individual CSV ledgers for the selected reporting period.
                </p>
                <div className="rd-posf-export-formats" aria-hidden="true">
                  <span>
                    <FileText size={14} /> PDF Report
                  </span>
                  <span>
                    <FileSpreadsheet size={14} /> Excel (.xlsx)
                  </span>
                  <span>
                    <Download size={14} /> CSV Datasets
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="rd-posf-primary-btn"
                onClick={() => onOpenExports?.()}
              >
                <Download size={15} />
                <span>Open Export Workspace</span>
              </button>
            </section>

            {/* Compact Daily Breakdown List (Zero Horizontal Tables) */}
            <section className="rd-posf-card" aria-label="Daily breakdown">
              <div className="rd-posf-card-head">
                <div>
                  <h2>Daily Breakdown</h2>
                  <p>Tap Inspect Bills on any day to open its POS bills</p>
                </div>
              </div>

              {financials.dailyBreakdown.length === 0 ? (
                <div className="rd-posf-inline-empty">
                  <Receipt size={18} />
                  <span>No confirmed POS bills recorded for this period.</span>
                </div>
              ) : (
                <div className="rd-posf-daily-list">
                  {financials.dailyBreakdown.map((day) => (
                    <div key={day.businessDate} className="rd-posf-daily-row">
                      <div className="rd-posf-daily-copy">
                        <strong>{formatIstReportDate(day.businessDate)}</strong>
                        <span className="tabular-nums">
                          {day.billCount} {day.billCount === 1 ? 'bill' : 'bills'} · Cash{' '}
                          {formatInrAmount(day.totalCashInr)} · UPI{' '}
                          {formatInrAmount(day.totalUpiInr)}
                        </span>
                      </div>
                      <div className="rd-posf-daily-right">
                        <strong className="tabular-nums">
                          {formatInrAmount(day.totalBilledSalesInr)}
                        </strong>
                        <button
                          type="button"
                          className="rd-posf-inspect-btn"
                          onClick={() => onInspectDateBills(day.businessDate)}
                        >
                          <ExternalLink size={12} />
                          <span>Inspect Bills</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
