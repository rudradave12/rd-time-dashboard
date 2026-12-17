import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  HelpCircle,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type {
  PosBill,
  PosFinancialsFilter,
  PosFinancialsReport,
} from '@rd-dashboard/shared';
import {
  fetchAllPosBillsForExport,
  fetchPosFinancials,
} from '../../services/posApi.ts';
import {
  exportPosFinancialsToCsv,
  exportPosFinancialsToExcel,
  exportPosFinancialsToPdf,
  getPosReportFilename,
  triggerPosExportDownload,
  type PosCsvExportType,
} from '../../utils/posReportExporter.ts';
import {
  computeFinancialReconciliationSummary,
  formatInrAmount,
  hasInvertedCustomDateRange,
} from '../../utils/posFinancialsModel.ts';
import {
  PosFinancialsPeriodBar,
  resolvePeriodSummaryText,
} from './financials/PosFinancialsPeriodBar.tsx';

export interface PosFinancialExportsViewProps {
  readonly financials: PosFinancialsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: PosFinancialsFilter;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
  /** Optional deterministic bills override used exclusively in design preview mode */
  readonly previewBills?: readonly PosBill[];
}

const CSV_DATASET_OPTIONS: readonly {
  readonly id: PosCsvExportType;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: 'bill_details',
    label: 'Bill Details',
    description: 'Every confirmed POS bill with setups, food, Cash/UPI split, and totals.',
  },
  {
    id: 'cash_transactions',
    label: 'Cash Transactions',
    description: 'Authoritative Cash payment ledger entries with timestamps and staff UID.',
  },
  {
    id: 'upi_transactions',
    label: 'UPI Transactions',
    description: 'Authoritative UPI payment ledger entries matching counter totals.',
  },
  {
    id: 'setup_revenue',
    label: 'Setup-wise Revenue',
    description: 'Per-station revenue, hours, players, and +30m extension totals.',
  },
];

export function PosFinancialExportsView({
  financials,
  loading,
  error,
  filter,
  onChangeFilter,
  onRefresh,
  onBack,
  previewBills,
}: PosFinancialExportsViewProps) {
  const [csvType, setCsvType] = useState<PosCsvExportType>('bill_details');
  const [busyFormat, setBusyFormat] = useState<'pdf' | 'excel' | 'csv' | null>(null);
  const [exportStatus, setExportStatus] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const hasInvertedDates = hasInvertedCustomDateRange(filter);
  const reconciliation = useMemo(
    () => computeFinancialReconciliationSummary(financials),
    [financials],
  );
  const periodSummary = resolvePeriodSummaryText(financials, filter);
  const selectedCsvMeta =
    CSV_DATASET_OPTIONS.find((item) => item.id === csvType) ?? CSV_DATASET_OPTIONS[0];

  const isExportDisabled = !financials || loading || hasInvertedDates || busyFormat !== null;

  const runAuthoritativeExport = async (format: 'pdf' | 'excel' | 'csv') => {
    if (busyFormat || !financials) return;
    setBusyFormat(format);
    setExportStatus(null);

    try {
      const isPreviewMode = Array.isArray(previewBills);
      const freshFinancials = isPreviewMode ? financials : await fetchPosFinancials(filter);
      const needsCompleteBills = format !== 'csv' || csvType !== 'setup_revenue';
      const bills: readonly PosBill[] | undefined = needsCompleteBills
        ? isPreviewMode
          ? previewBills
          : await fetchAllPosBillsForExport(filter)
        : undefined;

      const generatedAtIso = new Date().toISOString();

      if (format === 'pdf') {
        const result = await exportPosFinancialsToPdf({
          financials: freshFinancials,
          bills,
          variant: bills && bills.length === freshFinancials.billCount ? 'detailed' : 'summary',
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({
          type: 'success',
          text: `Downloaded PDF report: ${result.filename}`,
        });
      } else if (format === 'excel') {
        const result = await exportPosFinancialsToExcel({
          financials: freshFinancials,
          bills,
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({
          type: 'success',
          text: `Downloaded 6-sheet Excel workbook: ${result.filename}`,
        });
      } else {
        const result = exportPosFinancialsToCsv({
          financials: freshFinancials,
          bills,
          csvType,
          generatedAtIso,
        });
        triggerPosExportDownload(result);
        setExportStatus({
          type: 'success',
          text: `Downloaded CSV export: ${result.filename}`,
        });
      }
    } catch (err) {
      setExportStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Report export blocked or failed.',
      });
    } finally {
      setBusyFormat(null);
    }
  };

  return (
    <div className="rd-posf-page">
      {/* Sub-page Navigation Header */}
      <header className="rd-posf-sub-header">
        <button type="button" className="rd-posf-back-btn" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>POS Financials</span>
        </button>
        <div className="rd-posf-sub-title">
          <h1>Export POS Reports</h1>
          <p>Download reconciled PDF, Excel workbook, and CSV files for the selected period</p>
        </div>
      </header>

      {/* Shared Reporting Period Selector */}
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

      {exportStatus && (
        <div
          id="pos-export-status"
          className={`rd-posf-alert ${exportStatus.type === 'error' ? 'is-error' : 'is-success'}`}
          role={exportStatus.type === 'error' ? 'alert' : 'status'}
        >
          <div className="rd-posf-alert-copy">
            {exportStatus.type === 'error' ? (
              <AlertTriangle size={16} />
            ) : (
              <CheckCircle2 size={16} />
            )}
            <span>{exportStatus.text}</span>
          </div>
        </div>
      )}

      {/* Compact Reporting Scope & Verification Summary */}
      <section className="rd-posf-sub-hero" aria-label="Selected export scope">
        <div className="rd-posf-sub-hero-main">
          <span>Selected Reporting Period (IST)</span>
          <strong className="rd-posf-export-scope-period">{periodSummary}</strong>
        </div>
        <div className="rd-posf-sub-hero-metrics">
          <div>
            <span>Total Sales</span>
            <strong className="tabular-nums">
              {financials ? formatInrAmount(financials.totalBilledSalesInr) : '—'}
            </strong>
          </div>
          <div>
            <span>Bills</span>
            <strong className="tabular-nums">{financials?.billCount ?? 0}</strong>
          </div>
          <div>
            <span>Reconciliation</span>
            <strong
              className={
                reconciliation.status === 'balanced'
                  ? 'rd-posf-dark-status is-ok'
                  : reconciliation.status === 'difference'
                    ? 'rd-posf-dark-status is-err'
                    : 'rd-posf-dark-status'
              }
            >
              {reconciliation.status === 'balanced' ? (
                <>
                  <CheckCircle2 size={14} /> Balanced
                </>
              ) : reconciliation.status === 'difference' ? (
                <>
                  <AlertTriangle size={14} /> Variance
                </>
              ) : (
                <>
                  <HelpCircle size={14} /> Unverified
                </>
              )}
            </strong>
          </div>
        </div>
      </section>

      {/* Three Separate Premium Format Cards */}
      <section className="rd-posf-export-grid" aria-label="Export report formats">
        {/* 1. PDF Report Card */}
        <article className="rd-posf-export-card">
          <div className="rd-posf-export-card-head">
            <span className="rd-posf-export-icon is-pdf" aria-hidden="true">
              <FileText size={20} strokeWidth={2.1} />
            </span>
            <div>
              <h2>PDF Report</h2>
              <span>A4 Print-Ready Financial Summary</span>
            </div>
          </div>

          <p className="rd-posf-export-desc">
            Includes RD Game Zone branding, KPI totals, payment &amp; reconciliation breakdown, category/setup/food summaries, and individual POS bills.
          </p>

          {financials && (
            <div className="rd-posf-export-file-meta">
              <span>File</span>
              <code>{getPosReportFilename(financials, 'pdf')}</code>
            </div>
          )}

          <button
            type="button"
            className="rd-posf-primary-btn is-full"
            disabled={isExportDisabled}
            onClick={() => void runAuthoritativeExport('pdf')}
          >
            {busyFormat === 'pdf' ? (
              <>
                <Loader2 size={15} className="rd-posf-spin" />
                <span>Generating PDF…</span>
              </>
            ) : (
              <>
                <FileText size={15} />
                <span>Download PDF Report</span>
              </>
            )}
          </button>
        </article>

        {/* 2. Excel Workbook (.xlsx) Card */}
        <article className="rd-posf-export-card">
          <div className="rd-posf-export-card-head">
            <span className="rd-posf-export-icon is-excel" aria-hidden="true">
              <FileSpreadsheet size={20} strokeWidth={2.1} />
            </span>
            <div>
              <h2>Excel Workbook (.xlsx)</h2>
              <span>6-Sheet Accounting Workbook</span>
            </div>
          </div>

          <p className="rd-posf-export-desc">
            Structured sheets for Daily Summary, Bill Details, Cash Transactions, UPI Transactions, Setup-wise Revenue, and Category &amp; Food Revenue.
          </p>

          {financials && (
            <div className="rd-posf-export-file-meta">
              <span>File</span>
              <code>{getPosReportFilename(financials, 'excel')}</code>
            </div>
          )}

          <button
            type="button"
            className="rd-posf-dark-btn is-full"
            disabled={isExportDisabled}
            onClick={() => void runAuthoritativeExport('excel')}
          >
            {busyFormat === 'excel' ? (
              <>
                <Loader2 size={15} className="rd-posf-spin" />
                <span>Generating Excel…</span>
              </>
            ) : (
              <>
                <FileSpreadsheet size={15} />
                <span>Download Excel (.xlsx)</span>
              </>
            )}
          </button>
        </article>

        {/* 3. CSV Export Card with Dataset Selector */}
        <article className="rd-posf-export-card">
          <div className="rd-posf-export-card-head">
            <span className="rd-posf-export-icon is-csv" aria-hidden="true">
              <Download size={20} strokeWidth={2.1} />
            </span>
            <div>
              <h2>CSV Export</h2>
              <span>UTF-8 Spreadsheet Dataset</span>
            </div>
          </div>

          <label className="rd-posf-csv-label">
            <span>Select dataset</span>
            <select
              className="rd-posf-csv-select"
              value={csvType}
              onChange={(e) => setCsvType(e.target.value as PosCsvExportType)}
              aria-label="CSV export dataset"
            >
              {CSV_DATASET_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <p className="rd-posf-export-desc">{selectedCsvMeta.description}</p>

          {financials && (
            <div className="rd-posf-export-file-meta">
              <span>File</span>
              <code>{getPosReportFilename(financials, 'csv', csvType)}</code>
            </div>
          )}

          <button
            type="button"
            className="rd-posf-secondary-btn is-full"
            disabled={isExportDisabled}
            onClick={() => void runAuthoritativeExport('csv')}
          >
            {busyFormat === 'csv' ? (
              <>
                <Loader2 size={15} className="rd-posf-spin" />
                <span>Generating CSV…</span>
              </>
            ) : (
              <>
                <Download size={15} />
                <span>Download {selectedCsvMeta.label} CSV</span>
              </>
            )}
          </button>
        </article>
      </section>
    </div>
  );
}
