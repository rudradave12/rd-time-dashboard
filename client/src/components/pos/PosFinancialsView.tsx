import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  RefreshCw,
} from 'lucide-react';
import type {
  PosBill,
  PosFinancialsFilter,
  PosFinancialsReport,
  PosHistoryDateRange,
  PosRevenueCategory,
} from '@rd-dashboard/shared';
import {
  fetchAllPosBillsForExport,
  fetchPosFinancials,
} from '../../services/posApi.ts';
import {
  exportPosFinancialsToCsv,
  exportPosFinancialsToExcel,
  exportPosFinancialsToPdf,
  formatIstDateRangeLabel,
  formatIstReportDate,
  getIstTodayIso,
  triggerPosExportDownload,
  type PosCsvExportType,
} from '../../utils/posReportExporter.ts';

export interface PosFinancialsViewProps {
  readonly financials: PosFinancialsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: PosFinancialsFilter;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
  readonly onInspectDateBills: (businessDate: string) => void;
}

export interface FinancialReconciliationSummary {
  readonly salesVsReceivedDiffInr: number;
  readonly cashVsLedgerDiffInr: number;
  readonly upiVsLedgerDiffInr: number;
  readonly setupSumDiffInr: number;
  readonly foodSumDiffInr: number;
  readonly isBalanced: boolean;
  readonly warningReasons: readonly string[];
}

const DATE_TABS: readonly { id: PosHistoryDateRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'thismonth', label: 'This Month' },
  { id: 'thisyear', label: 'This Year' },
  { id: 'custom', label: 'Custom' },
];

const SETUP_CATEGORY_ORDER: readonly PosRevenueCategory[] = [
  '32_ps4',
  '50_ps5',
  '50_ps4',
  '65_ps5',
  'pro_pc',
  'regular_pc',
];

const CSV_DATASET_LABELS: readonly { id: PosCsvExportType; label: string }[] = [
  { id: 'bill_details', label: 'CSV: Bill Details' },
  { id: 'cash_transactions', label: 'CSV: Cash Transactions' },
  { id: 'upi_transactions', label: 'CSV: UPI Transactions' },
  { id: 'setup_revenue', label: 'CSV: Setup-wise Revenue' },
];

export function computeFinancialReconciliationSummary(
  financials: PosFinancialsReport,
): FinancialReconciliationSummary {
  const salesVsReceivedDiffInr = financials.totalBilledSalesInr - financials.totalReceivedInr;
  const cashVsLedgerDiffInr = financials.totalCashInr - financials.paymentBreakdown.ledgerCashInr;
  const upiVsLedgerDiffInr = financials.totalUpiInr - financials.paymentBreakdown.ledgerUpiInr;
  const setupTotal = financials.setupRevenue.reduce((sum, s) => sum + s.totalRevenueInr, 0);
  const foodTotal = (financials.foodRevenue ?? []).reduce((sum, f) => sum + f.totalRevenueInr, 0);
  const expectedFoodSales = financials.totalFoodSalesInr ?? foodTotal;
  const expectedSetupSales = financials.totalSetupSalesInr ?? (financials.totalBilledSalesInr - expectedFoodSales);
  const setupSumDiffInr = expectedSetupSales - setupTotal;
  const foodSumDiffInr = financials.foodRevenue && financials.foodRevenue.length > 0
    ? expectedFoodSales - foodTotal
    : 0;

  const warningReasons: string[] = [];
  if (financials.totalCashInr + financials.totalUpiInr !== financials.totalReceivedInr) {
    warningReasons.push(
      `Cash (₹${financials.totalCashInr}) + UPI (₹${financials.totalUpiInr}) does not equal Total Received (₹${financials.totalReceivedInr}).`,
    );
  }
  if (salesVsReceivedDiffInr !== 0) {
    warningReasons.push(`Total Sales minus Total Received variance is ₹${salesVsReceivedDiffInr}.`);
  }
  if (cashVsLedgerDiffInr !== 0) {
    warningReasons.push(`Header Cash differs from Cash Ledger sum by ₹${cashVsLedgerDiffInr}.`);
  }
  if (upiVsLedgerDiffInr !== 0) {
    warningReasons.push(`Header UPI differs from UPI Ledger sum by ₹${upiVsLedgerDiffInr}.`);
  }
  if (financials.setupRevenue.length > 0 && setupSumDiffInr !== 0) {
    warningReasons.push(`Setup-wise sum differs from Setup Sales by ₹${setupSumDiffInr}.`);
  }
  if (foodSumDiffInr !== 0) {
    warningReasons.push(`Food-wise sum differs from Food Sales by ₹${foodSumDiffInr}.`);
  }

  return {
    salesVsReceivedDiffInr,
    cashVsLedgerDiffInr,
    upiVsLedgerDiffInr,
    setupSumDiffInr,
    foodSumDiffInr,
    isBalanced: warningReasons.length === 0,
    warningReasons,
  };
}

export function PosFinancialsView({
  financials,
  loading,
  error,
  filter,
  onChangeFilter,
  onRefresh,
  onInspectDateBills,
}: PosFinancialsViewProps) {
  const [csvType, setCsvType] = useState<PosCsvExportType>('bill_details');
  const [exportBusyFormat, setExportBusyFormat] = useState<'pdf' | 'excel' | 'csv' | null>(null);
  const [exportStatus, setExportStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const hasInvertedCustomDates = Boolean(
    filter.dateRange === 'custom'
    && filter.startDate
    && filter.endDate
    && filter.startDate > filter.endDate,
  );

  const reconciliation = useMemo(
    () => (financials ? computeFinancialReconciliationSummary(financials) : null),
    [financials],
  );

  const periodLabel = useMemo(() => {
    if (financials) return formatIstDateRangeLabel(financials);
    if (filter.dateRange === 'custom') {
      if (filter.startDate && filter.endDate) {
        return filter.startDate === filter.endDate
          ? formatIstReportDate(filter.startDate)
          : `${formatIstReportDate(filter.startDate)} to ${formatIstReportDate(filter.endDate)}`;
      }
      return 'Select Custom Dates';
    }
    return `Today · ${formatIstReportDate(getIstTodayIso())}`;
  }, [financials, filter]);

  const orderedCategories = useMemo(() => {
    if (!financials) return [];
    const setupRank = new Map(SETUP_CATEGORY_ORDER.map((cat, idx) => [cat, idx]));
    return [...financials.categoryRevenue].sort((a, b) => {
      const aSetupIdx = setupRank.get(a.category);
      const bSetupIdx = setupRank.get(b.category);
      if (aSetupIdx !== undefined && bSetupIdx !== undefined) return aSetupIdx - bSetupIdx;
      if (aSetupIdx !== undefined) return -1;
      if (bSetupIdx !== undefined) return 1;
      const sortA = a.categorySortOrder ?? 9999;
      const sortB = b.categorySortOrder ?? 9999;
      if (sortA !== sortB) return sortA - sortB;
      return a.categoryLabel.localeCompare(b.categoryLabel);
    });
  }, [financials]);

  const orderedSetupsByCategory = useMemo(() => {
    if (!financials) return [];
    return SETUP_CATEGORY_ORDER
      .map((category) => {
        const rows = financials.setupRevenue.filter((s) => s.category === category);
        const catTotal = rows.reduce((sum, r) => sum + r.totalRevenueInr, 0);
        return {
          category,
          categoryLabel: rows[0]?.categoryLabel ?? category,
          rows,
          catTotal,
        };
      })
      .filter((group) => group.rows.length > 0);
  }, [financials]);

  const runAuthoritativeExport = async (format: 'pdf' | 'excel' | 'csv') => {
    if (exportBusyFormat) return;
    setExportBusyFormat(format);
    setExportStatus(null);

    try {
      const freshFinancials = await fetchPosFinancials(filter);
      const needsCompleteBills = format !== 'csv' || csvType !== 'setup_revenue';
      const bills: PosBill[] | undefined = needsCompleteBills
        ? await fetchAllPosBillsForExport(filter)
        : undefined;

      const generatedAtIso = new Date().toISOString();
      if (format === 'pdf') {
        const result = await exportPosFinancialsToPdf({
          financials: freshFinancials,
          bills,
          variant: 'detailed',
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({ type: 'success', text: `Downloaded PDF report: ${result.filename}` });
      } else if (format === 'excel') {
        const result = await exportPosFinancialsToExcel({
          financials: freshFinancials,
          bills,
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({ type: 'success', text: `Downloaded 6-sheet Excel workbook: ${result.filename}` });
      } else {
        const result = exportPosFinancialsToCsv({
          financials: freshFinancials,
          bills,
          csvType,
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({ type: 'success', text: `Downloaded CSV report: ${result.filename}` });
      }
    } catch (err) {
      setExportStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Report export blocked or failed.',
      });
    } finally {
      setExportBusyFormat(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.05rem' }}>
      {/* Period Selector & Authoritative Report Downloads */}
      <section className="history-filter-bar" aria-label="Financials filters and downloads" style={{ marginBottom: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
          <div className="filter-pill-group" role="group" aria-label="Financial reporting period">
            {DATE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`filter-tab-pill ${(filter.dateRange ?? 'today') === tab.id ? 'active' : ''}`}
                onClick={() =>
                  onChangeFilter({
                    dateRange: tab.id,
                    businessDate: undefined,
                    startDate: tab.id === 'custom' ? (filter.startDate ?? getIstTodayIso()) : undefined,
                    endDate: tab.id === 'custom' ? (filter.endDate ?? getIstTodayIso()) : undefined,
                  })
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <span className="pos-period-pill">{periodLabel} (IST)</span>
            <button
              type="button"
              className="btn btn-secondary compact"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw size={13} />
              <span>{loading ? 'Refreshing...' : 'Refresh Financials'}</span>
            </button>
          </div>
        </div>

        {filter.dateRange === 'custom' && (
          <div className="custom-date-inputs" style={{ flexWrap: 'wrap' }}>
            <input
              type="date"
              className="filter-input-date"
              value={filter.startDate ?? ''}
              max={filter.endDate ?? undefined}
              onChange={(e) => onChangeFilter({ ...filter, dateRange: 'custom', startDate: e.target.value || undefined })}
              aria-label="Financials start date"
            />
            <span style={{ color: 'var(--text-muted)' }}>to</span>
            <input
              type="date"
              className="filter-input-date"
              value={filter.endDate ?? ''}
              min={filter.startDate ?? undefined}
              onChange={(e) => onChangeFilter({ ...filter, dateRange: 'custom', endDate: e.target.value || undefined })}
              aria-label="Financials end date"
            />
            {hasInvertedCustomDates && (
              <span style={{ fontSize: '0.76rem', color: 'var(--accent-red)', fontWeight: 700 }}>
                Start date cannot be after end date.
              </span>
            )}
          </div>
        )}

        <div className="pos-export-toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <Download size={14} color="var(--accent-cyan)" />
            <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-secondary)', letterSpacing: '0.06em' }}>
              AUTHORITATIVE EXPORTS
            </span>
          </div>

          <div className="pos-export-actions">
            <button
              type="button"
              className="btn btn-primary compact"
              disabled={!financials || loading || hasInvertedCustomDates || exportBusyFormat !== null}
              onClick={() => void runAuthoritativeExport('pdf')}
            >
              <FileText size={14} />
              <span>{exportBusyFormat === 'pdf' ? 'Generating PDF...' : 'Download PDF'}</span>
            </button>

            <button
              type="button"
              className="btn btn-secondary compact"
              disabled={!financials || loading || hasInvertedCustomDates || exportBusyFormat !== null}
              onClick={() => void runAuthoritativeExport('excel')}
            >
              <FileSpreadsheet size={14} />
              <span>{exportBusyFormat === 'excel' ? 'Generating Excel...' : 'Download Excel (.xlsx)'}</span>
            </button>

            <div className="pos-csv-group">
              <select
                className="filter-select"
                aria-label="CSV export dataset"
                value={csvType}
                onChange={(e) => setCsvType(e.target.value as PosCsvExportType)}
              >
                {CSV_DATASET_LABELS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary compact"
                disabled={!financials || loading || hasInvertedCustomDates || exportBusyFormat !== null}
                onClick={() => void runAuthoritativeExport('csv')}
              >
                <Download size={14} />
                <span>{exportBusyFormat === 'csv' ? 'Generating...' : 'Download CSV'}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="apple-error-banner" role="alert" style={{ marginBottom: 0, justifyContent: 'space-between' }}>
          <span>{error}</span>
          <button type="button" className="btn btn-secondary compact" onClick={onRefresh}>
            Retry
          </button>
        </div>
      )}

      {exportStatus && (
        <div
          id="pos-export-status"
          className={exportStatus.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
          role={exportStatus.type === 'error' ? 'alert' : 'status'}
          style={{ marginBottom: 0 }}
        >
          <span>{exportStatus.text}</span>
        </div>
      )}

      {loading && !financials ? (
        <div className="pos-section-card" style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
          Loading authoritative server financials from PostgreSQL...
        </div>
      ) : !financials ? (
        <div className="pos-section-card" style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
          Financial aggregates unavailable. Connect to cloud and press Refresh Financials.
        </div>
      ) : (
        <>
          {reconciliation && !reconciliation.isBalanced && (
            <div className="apple-error-banner" role="alert" style={{ marginBottom: 0, alignItems: 'flex-start' }}>
              <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
              <div>
                <strong>Reconciliation Warning — Discrepancy Detected</strong>
                <div style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
                  {reconciliation.warningReasons.join(' ')}
                </div>
              </div>
            </div>
          )}

          {/* 5 Main KPI Cards */}
          <section className="pos-financials-kpi-grid" aria-label="Financial KPIs">
            <div className="pos-kpi-card">
              <span className="pos-kpi-label">Total Sales</span>
              <strong className="pos-kpi-value">₹{financials.totalBilledSalesInr.toLocaleString('en-IN')}</strong>
            </div>
            <div className="pos-kpi-card">
              <span className="pos-kpi-label">Cash Received</span>
              <strong className="pos-kpi-value" style={{ color: 'var(--accent-emerald)' }}>
                ₹{financials.totalCashInr.toLocaleString('en-IN')}
              </strong>
            </div>
            <div className="pos-kpi-card">
              <span className="pos-kpi-label">UPI Received</span>
              <strong className="pos-kpi-value" style={{ color: 'var(--accent-cyan)' }}>
                ₹{financials.totalUpiInr.toLocaleString('en-IN')}
              </strong>
            </div>
            <div className="pos-kpi-card">
              <span className="pos-kpi-label">Total Received</span>
              <strong className="pos-kpi-value">₹{financials.totalReceivedInr.toLocaleString('en-IN')}</strong>
            </div>
            <div className="pos-kpi-card">
              <span className="pos-kpi-label">Number of Bills</span>
              <strong className="pos-kpi-value">{financials.billCount}</strong>
            </div>
          </section>

          {/* Payment Breakdown + Accounting Reconciliation Side-by-Side */}
          <div className="pos-financials-split-grid">
            <section className="pos-section-card" aria-label="Payment settlement breakdown">
              <div className="pos-section-heading">
                <h2>Payment Mode Breakdown</h2>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Canonical non-duplicated ledger
                </span>
              </div>

              <div className="booking-summary-card">
                <div className="summary-card-row">
                  <span className="summary-card-label">Full Cash Bills ({financials.paymentBreakdown.fullCashCount})</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-emerald)' }}>
                    ₹{financials.paymentBreakdown.fullCashTotalInr.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Full UPI Bills ({financials.paymentBreakdown.fullUpiCount})</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-cyan)' }}>
                    ₹{financials.paymentBreakdown.fullUpiTotalInr.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">
                    Cash + UPI Split ({financials.paymentBreakdown.partialSplitCount} bills: ₹{financials.paymentBreakdown.partialCashInr} Cash / ₹{financials.paymentBreakdown.partialUpiInr} UPI)
                  </span>
                  <span className="summary-card-value">
                    ₹{financials.paymentBreakdown.partialTotalInr.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Total Cash Collected</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-emerald)' }}>
                    ₹{financials.totalCashInr.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Total UPI Collected</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-cyan)' }}>
                    ₹{financials.totalUpiInr.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>
            </section>

            <section className="pos-section-card" aria-label="Financial reconciliation summary">
              <div className="pos-section-heading">
                <h2>Financial Reconciliation</h2>
                {reconciliation?.isBalanced ? (
                  <span className="badge badge-success" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <CheckCircle2 size={12} />
                    <span>Balanced (₹0 Diff)</span>
                  </span>
                ) : (
                  <span className="badge badge-danger">Variance Found</span>
                )}
              </div>

              <div className="booking-summary-card">
                <div className="summary-card-row">
                  <span className="summary-card-label">Total Sales</span>
                  <span className="summary-card-value">₹{financials.totalBilledSalesInr.toLocaleString('en-IN')}</span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Total Cash (Header / Ledger)</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-emerald)' }}>
                    ₹{financials.totalCashInr} / ₹{financials.paymentBreakdown.ledgerCashInr}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Total UPI (Header / Ledger)</span>
                  <span className="summary-card-value" style={{ color: 'var(--accent-cyan)' }}>
                    ₹{financials.totalUpiInr} / ₹{financials.paymentBreakdown.ledgerUpiInr}
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Total Received</span>
                  <span className="summary-card-value">₹{financials.totalReceivedInr.toLocaleString('en-IN')}</span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Setup Sales / Food Sales</span>
                  <span className="summary-card-value">
                    ₹{(financials.totalSetupSalesInr ?? (financials.totalBilledSalesInr - (financials.totalFoodSalesInr ?? 0))).toLocaleString('en-IN')}
                    {' / '}
                    <span style={{ color: 'var(--accent-cyan)' }}>
                      ₹{(financials.totalFoodSalesInr ?? 0).toLocaleString('en-IN')}
                    </span>
                  </span>
                </div>
                <div className="summary-card-row">
                  <span className="summary-card-label">Difference (Total Sales - Total Received)</span>
                  <span
                    className="summary-card-value"
                    style={{
                      color: (reconciliation?.salesVsReceivedDiffInr ?? 0) === 0
                        ? 'var(--accent-emerald)'
                        : 'var(--accent-red)',
                    }}
                  >
                    ₹{reconciliation?.salesVsReceivedDiffInr ?? 0}
                  </span>
                </div>
              </div>
            </section>
          </div>

          {/* Category Totals & Revenue Share */}
          <section className="pos-section-card" aria-label="Category-wise revenue">
            <div className="pos-section-heading">
              <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <BarChart3 size={16} color="var(--accent-cyan)" />
                <span>Category-wise Revenue</span>
              </h2>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {orderedCategories.length} Revenue Categories
              </span>
            </div>

            <div className="pos-cat-revenue-grid">
              {orderedCategories.map((cat) => {
                const sharePct = financials.totalBilledSalesInr > 0
                  ? Math.round((cat.totalRevenueInr / financials.totalBilledSalesInr) * 1000) / 10
                  : 0;

                return (
                  <div key={cat.category} className="pos-cat-revenue-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                      <strong style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>{cat.categoryLabel}</strong>
                      <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                        ₹{cat.totalRevenueInr.toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="pos-cat-progress-track" aria-hidden="true">
                      <div
                        className="pos-cat-progress-fill"
                        style={{ width: `${Math.min(100, Math.max(0, sharePct))}%` }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      <span>{cat.billCount} bill{cat.billCount === 1 ? '' : 's'}</span>
                      <span>{sharePct.toFixed(1)}% of sales</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Setup-wise Revenue (All 16 Setups Organized by Category) */}
          <section className="pos-section-card" aria-label="Setup-wise revenue">
            <div className="pos-section-heading">
              <h2>Setup-wise Revenue (All 16 Setups)</h2>
              <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                Setup Sales: ₹{(financials.totalSetupSalesInr ?? financials.setupRevenue.reduce((s, r) => s + r.totalRevenueInr, 0)).toLocaleString('en-IN')}
              </span>
            </div>

            <div className="compact-table-wrapper">
              <table className="compact-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Setup</th>
                    <th style={{ textAlign: 'right' }}>Bills</th>
                    <th style={{ textAlign: 'right' }}>Players</th>
                    <th style={{ textAlign: 'right' }}>Hours</th>
                    <th style={{ textAlign: 'right' }}>+30m Ext</th>
                    <th style={{ textAlign: 'right' }}>Initial (INR)</th>
                    <th style={{ textAlign: 'right' }}>Extension (INR)</th>
                    <th style={{ textAlign: 'right' }}>Total Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedSetupsByCategory.flatMap((group) => [
                    ...group.rows.map((row) => (
                      <tr key={row.setupId}>
                        <td style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{row.categoryLabel}</td>
                        <td style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{row.setupCode}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{row.billCount}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{row.totalPlayers}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{row.totalHours}h</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{row.totalExtensions}×</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>₹{row.initialRevenueInr}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>₹{row.extensionRevenueInr}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 800, color: row.totalRevenueInr > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                          ₹{row.totalRevenueInr.toLocaleString('en-IN')}
                        </td>
                      </tr>
                    )),
                    <tr key={`${group.category}-subtotal`} className="pos-table-subtotal-row">
                      <td colSpan={8}>{group.categoryLabel} Subtotal</td>
                      <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                        ₹{group.catTotal.toLocaleString('en-IN')}
                      </td>
                    </tr>,
                  ])}
                </tbody>
              </table>
            </div>
          </section>

          {/* Setup-wise Revenue footer followed by Independent Food-wise Revenue */}
          {(financials.foodRevenue?.length ?? 0) > 0 && (
            <section className="pos-section-card" aria-label="Food-wise revenue">
              <div className="pos-section-heading">
                <h2>Food &amp; Add-ons Revenue ({financials.foodRevenue!.length} {financials.foodRevenue!.length === 1 ? 'Item' : 'Items'})</h2>
                <span style={{ fontSize: '0.76rem', color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>
                  Food Sales: ₹{(financials.totalFoodSalesInr ?? financials.foodRevenue!.reduce((s, f) => s + f.totalRevenueInr, 0)).toLocaleString('en-IN')}
                </span>
              </div>

              <div className="compact-table-wrapper">
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Item</th>
                      <th style={{ textAlign: 'right' }}>Bills</th>
                      <th style={{ textAlign: 'right' }}>Qty Sold</th>
                      <th style={{ textAlign: 'right' }}>Total Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {financials.foodRevenue!.map((food) => (
                      <tr key={food.foodItemId}>
                        <td style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{food.categoryLabel}</td>
                        <td style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {food.foodName}
                          {food.itemType === 'ADD_ON' && (
                            <span className="pos-addon-badge" style={{ marginLeft: '0.45rem' }}>Add-on</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{food.billCount}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{food.totalQuantity}×</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 800, color: food.totalRevenueInr > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                          ₹{food.totalRevenueInr.toLocaleString('en-IN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Daily Breakdown with Drilldown into All Bills */}
          <section className="pos-section-card" aria-label="Daily breakdown">
            <div className="pos-section-heading">
              <h2>Daily Breakdown</h2>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                Click Inspect Bills on any date row to view its individual bills
              </span>
            </div>

            {financials.dailyBreakdown.length === 0 ? (
              <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)', padding: '0.75rem 0' }}>
                No confirmed bills recorded for {periodLabel}.
              </div>
            ) : (
              <div className="compact-table-wrapper">
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>Business Date</th>
                      <th style={{ textAlign: 'right' }}>Bills</th>
                      <th style={{ textAlign: 'right' }}>Sales</th>
                      <th style={{ textAlign: 'right' }}>Cash</th>
                      <th style={{ textAlign: 'right' }}>UPI</th>
                      <th style={{ textAlign: 'right' }}>Total Received</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {financials.dailyBreakdown.map((day) => (
                      <tr key={day.businessDate}>
                        <td style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {formatIstReportDate(day.businessDate)}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{day.billCount}</td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--text-primary)' }}>
                          ₹{day.totalBilledSalesInr.toLocaleString('en-IN')}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                          ₹{day.totalCashInr.toLocaleString('en-IN')}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                          ₹{day.totalUpiInr.toLocaleString('en-IN')}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                          ₹{day.totalReceivedInr.toLocaleString('en-IN')}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn btn-secondary compact"
                            onClick={() => onInspectDateBills(day.businessDate)}
                          >
                            <ExternalLink size={13} />
                            <span>Inspect Bills</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
