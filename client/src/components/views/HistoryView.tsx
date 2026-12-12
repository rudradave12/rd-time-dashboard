import { ArrowLeft, History, RefreshCw, ShieldCheck } from 'lucide-react';
import { useHistory } from '../../hooks/useHistory.ts';
import { HistoryFilterBar } from '../history/HistoryFilterBar.tsx';
import { HistoryPagination } from '../history/HistoryPagination.tsx';
import { HistorySummaryBar } from '../history/HistorySummaryBar.tsx';
import { HistoryTable } from '../history/HistoryTable.tsx';
import { NavItem } from '../layout/Sidebar.tsx';

interface HistoryViewProps {
  onNavigate: (view: NavItem) => void;
}

export function HistoryView({ onNavigate }: HistoryViewProps) {
  const {
    params,
    data,
    summary,
    loading,
    error,
    updateFilters,
    refreshHistory,
  } = useHistory();

  const recordsShown = data?.total || 0;

  const handleResetFilters = () => {
    updateFilters({
      dateRange: 'today',
      startDate: undefined,
      endDate: undefined,
      stationId: 'ALL',
      mode: 'ALL',
      status: 'ALL',
      customer: '',
      page: 1,
    });
  };

  return (
    <div className="history-page view-container">
      {/* Top Hero Section */}
      <section className="history-hero">
        <div className="history-hero-copy">
          <button
            type="button"
            className="history-back-link"
            onClick={() => onNavigate('dashboard')}
          >
            <ArrowLeft size={15} />
            Back to dashboard
          </button>
          <span className="history-eyebrow">OPERATIONAL ARCHIVE</span>
          <div className="history-title-row">
            <div className="history-title-icon"><History size={22} /></div>
            <h1>Audit &amp; operational history</h1>
          </div>
          <p>Trace completed play, cancelled reservations and the operational decisions behind every finalized record.</p>
        </div>

        <div className="history-hero-actions">
          <div className="history-records-indicator">
            <ShieldCheck size={16} />
            <span><strong>{recordsShown}</strong> matching {recordsShown === 1 ? 'record' : 'records'}</span>
          </div>
          <button
            id="btn-refresh-history"
            type="button"
            className="btn btn-secondary compact"
            onClick={refreshHistory}
            disabled={loading}
          >
            <RefreshCw size={15} className={loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </section>

      {/* Summary KPI Cards */}
      <HistorySummaryBar summary={summary} dateRange={params.dateRange} />

      {/* Dedicated Review Period & Search/Filter Rows */}
      <HistoryFilterBar params={params} onChange={updateFilters} />

      {error && (
        <div className="history-error-banner" role="alert">
          <span>Unable to refresh this archive.</span>
          <small>{error}</small>
        </div>
      )}

      {/* Modern Ledger / Record Cards */}
      <HistoryTable
        groups={data?.groups || []}
        records={data?.records || []}
        onResetFilters={handleResetFilters}
        onBillUpdated={refreshHistory}
      />

      {data && (
        <HistoryPagination
          page={data.page}
          totalPages={data.totalPages}
          totalRecords={data.total}
          limit={data.limit}
          onPageChange={(page) => updateFilters({ page })}
        />
      )}
    </div>
  );
}
