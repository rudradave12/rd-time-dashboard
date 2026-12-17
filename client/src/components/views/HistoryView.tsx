import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Layers,
  RefreshCw,
  Search,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { HistoryDateRange, HistoryRecord } from '@rd-dashboard/shared';
import { useHistory } from '../../hooks/useHistory.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  computeHistoryOverviewMetrics,
  deriveSessionFinancialSummary,
  extractSessionFoodOrderFromRecord,
  filterHistoryRecordsClient,
  formatCurrencyInr,
  getDateRangeLabel,
  groupSessionsByBusinessDate,
  type HistoryCategoryTab,
} from '../../utils/historyModel.ts';
import { formatClockTime12, formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import { SessionStationEmblem } from '../history/HistoryFoodArtwork.tsx';

interface HistoryViewProps {
  onNavigate: (view: FullAppRoute | string, entityId?: string) => void;
  onSelectSession?: (record: HistoryRecord) => void;
  previewRecords?: HistoryRecord[];
}

const DATE_RANGE_OPTIONS: { id: HistoryDateRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: '7 Days' },
  { id: 'thismonth', label: 'This Month' },
  { id: 'custom', label: 'Custom' },
];

export function HistoryView({
  onNavigate,
  onSelectSession,
  previewRecords,
}: HistoryViewProps) {
  const isPreview = Array.isArray(previewRecords);
  const {
    params,
    data,
    summary,
    loading: liveLoading,
    error: liveError,
    updateFilters,
    refreshHistory,
  } = useHistory(
    {
      dateRange: 'today',
      limit: 50,
    },
    { enabled: !isPreview },
  );

  const [previewDateRange, setPreviewDateRange] = useState<HistoryDateRange>('last7days');
  const [previewStartDate, setPreviewStartDate] = useState<string>('');
  const [previewEndDate, setPreviewEndDate] = useState<string>('');
  const [activeCategory, setActiveCategory] = useState<HistoryCategoryTab>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const activeDateRange: HistoryDateRange = isPreview
    ? previewDateRange
    : params.dateRange || 'today';
  const loading = isPreview ? false : liveLoading;
  const error = isPreview ? null : liveError;

  const baseRecords: readonly HistoryRecord[] = useMemo(() => {
    if (isPreview) return previewRecords || [];
    return data?.records || [];
  }, [isPreview, previewRecords, data?.records]);

  const overviewMetrics = useMemo(
    () => computeHistoryOverviewMetrics(baseRecords),
    [baseRecords],
  );

  const visibleRecords = useMemo(
    () =>
      filterHistoryRecordsClient(baseRecords, {
        status: activeCategory,
        query: searchQuery,
      }),
    [baseRecords, activeCategory, searchQuery],
  );

  const groupedSessions = useMemo(
    () => groupSessionsByBusinessDate(visibleRecords),
    [visibleRecords],
  );

  const handleCategoryChange = (next: HistoryCategoryTab) => {
    setActiveCategory(next);
    if (!isPreview) {
      updateFilters({ status: next, page: 1 });
    }
  };

  const handleDateRangeChange = (range: HistoryDateRange) => {
    if (isPreview) {
      setPreviewDateRange(range);
      return;
    }
    updateFilters({
      dateRange: range,
      startDate: range === 'custom' ? params.startDate : undefined,
      endDate: range === 'custom' ? params.endDate : undefined,
      page: 1,
    });
  };

  const handleResetFilters = () => {
    setActiveCategory('ALL');
    setSearchQuery('');
    if (isPreview) {
      setPreviewDateRange('last7days');
      setPreviewStartDate('');
      setPreviewEndDate('');
      return;
    }
    updateFilters({
      dateRange: 'today',
      startDate: undefined,
      endDate: undefined,
      status: 'ALL',
      stationId: 'ALL',
      mode: 'ALL',
      customer: '',
      page: 1,
    });
  };

  const handleOpenSession = (record: HistoryRecord) => {
    onSelectSession?.(record);
    onNavigate('history-session-detail', record.sessionId || record.id);
  };

  const completedTotal = isPreview
    ? overviewMetrics.completedCount
    : summary?.completedCount ?? overviewMetrics.completedCount;
  const cancelledTotal = isPreview
    ? overviewMetrics.cancelledCount
    : summary?.cancelledCount ?? overviewMetrics.cancelledCount;
  const allSessionsTotal = isPreview
    ? overviewMetrics.totalSessions
    : summary?.totalSessions ?? overviewMetrics.totalSessions;

  return (
    <div className="view-container rd-hist-page">
      <div className="rd-hist-shell">
        {/* LEFT / TOP LIGHT WARM CONTROL & SUMMARY COLUMN */}
        <section className="rd-hist-top-panel" aria-label="Time management history controls">
          <header className="rd-hist-header">
            <button
              type="button"
              className="rd-hist-icon-btn"
              onClick={() => onNavigate('dashboard')}
              aria-label="Back to Home"
            >
              <ArrowLeft size={18} />
            </button>

            <div className="rd-hist-header-title-wrap">
              <h1>History</h1>
              <p>Gaming sessions &amp; linked food</p>
            </div>

            <button
              type="button"
              className="rd-hist-icon-btn"
              onClick={() => {
                if (!isPreview) void refreshHistory();
              }}
              disabled={loading}
              aria-label="Refresh session history"
            >
              <RefreshCw size={16} className={loading ? 'spin' : ''} />
            </button>
          </header>

          {/* Category Selector Tiles — inspired by Payment History reference, adapted to RD Orange */}
          <div className="rd-hist-category-section">
            <div className="rd-hist-section-row">
              <h2>Categories</h2>
              <button
                type="button"
                className="rd-hist-inline-link"
                onClick={() => onNavigate('history-food-orders')}
              >
                <span>Food Orders</span>
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="rd-hist-category-grid" role="tablist" aria-label="Session history categories">
              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === 'ALL'}
                className={`rd-hist-cat-tile ${activeCategory === 'ALL' ? 'is-active' : ''}`}
                onClick={() => handleCategoryChange('ALL')}
              >
                <span className="rd-hist-cat-icon" aria-hidden="true">
                  <Layers size={18} />
                </span>
                <span className="rd-hist-cat-label">All Sessions</span>
                <span className="rd-hist-cat-count tabular-nums">{allSessionsTotal}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === 'COMPLETED'}
                className={`rd-hist-cat-tile ${activeCategory === 'COMPLETED' ? 'is-active' : ''}`}
                onClick={() => handleCategoryChange('COMPLETED')}
              >
                <span className="rd-hist-cat-icon" aria-hidden="true">
                  <CheckCircle2 size={18} />
                </span>
                <span className="rd-hist-cat-label">Completed</span>
                <span className="rd-hist-cat-count tabular-nums">{completedTotal}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === 'CANCELLED'}
                className={`rd-hist-cat-tile ${activeCategory === 'CANCELLED' ? 'is-active' : ''}`}
                onClick={() => handleCategoryChange('CANCELLED')}
              >
                <span className="rd-hist-cat-icon" aria-hidden="true">
                  <Ban size={18} />
                </span>
                <span className="rd-hist-cat-label">Cancelled</span>
                <span className="rd-hist-cat-count tabular-nums">{cancelledTotal}</span>
              </button>

              <button
                type="button"
                className="rd-hist-cat-tile is-food-entry"
                onClick={() => onNavigate('history-food-orders')}
              >
                <span className="rd-hist-cat-icon" aria-hidden="true">
                  <UtensilsCrossed size={18} />
                </span>
                <span className="rd-hist-cat-label">Food Orders</span>
                <span className="rd-hist-cat-count tabular-nums">{overviewMetrics.foodOrderCount}</span>
              </button>
            </div>
          </div>

          {/* Warm Compact Summary Banner — mirrors reference highlight card in RD palette */}
          <div className="rd-hist-summary-banner">
            <div className="rd-hist-summary-emblem" aria-hidden="true">
              <Clock size={18} />
            </div>
            <div className="rd-hist-summary-copy">
              <p className="rd-hist-summary-headline">
                <strong className="tabular-nums">{formatCurrencyInr(overviewMetrics.totalBilledInr)}</strong>{' '}
                finalized across{' '}
                <strong className="tabular-nums">{overviewMetrics.completedCount}</strong>{' '}
                {overviewMetrics.completedCount === 1 ? 'completed session' : 'completed sessions'} ({getDateRangeLabel(activeDateRange)})
              </p>
              <div className="rd-hist-summary-meta">
                <span className="tabular-nums">Gaming {formatCurrencyInr(overviewMetrics.gamingTotalInr)}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Session Food {formatCurrencyInr(overviewMetrics.sessionFoodTotalInr)}</span>
              </div>
              <button
                type="button"
                className="rd-hist-summary-cta"
                onClick={() => onNavigate('history-food-orders')}
              >
                <span>Open session food orders</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>

          {/* Date Range Filter Bar + Search */}
          <div className="rd-hist-controls">
            <div className="rd-hist-date-strip" role="group" aria-label="Date range">
              {DATE_RANGE_OPTIONS.map((opt) => {
                const isSelected = activeDateRange === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`rd-hist-date-btn ${isSelected ? 'is-active' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => handleDateRangeChange(opt.id)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {activeDateRange === 'custom' && (
              <div className="rd-hist-custom-dates">
                <label className="rd-hist-date-field">
                  <span>From</span>
                  <input
                    type="date"
                    value={isPreview ? previewStartDate : params.startDate || ''}
                    onChange={(e) => {
                      if (isPreview) setPreviewStartDate(e.target.value);
                      else updateFilters({ startDate: e.target.value, page: 1 });
                    }}
                  />
                </label>
                <label className="rd-hist-date-field">
                  <span>Until</span>
                  <input
                    type="date"
                    value={isPreview ? previewEndDate : params.endDate || ''}
                    onChange={(e) => {
                      if (isPreview) setPreviewEndDate(e.target.value);
                      else updateFilters({ endDate: e.target.value, page: 1 });
                    }}
                  />
                </label>
              </div>
            )}

            <div className="rd-hist-search-wrap">
              <Search size={16} className="rd-hist-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="rd-hist-search-input"
                placeholder="Search customer, station, bill or token…"
                aria-label="Search session history"
                value={searchQuery}
                onChange={(e) => {
                  const next = e.target.value;
                  setSearchQuery(next);
                  if (!isPreview) {
                    updateFilters({ customer: next, page: 1 });
                  }
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="rd-hist-search-clear"
                  onClick={() => {
                    setSearchQuery('');
                    if (!isPreview) updateFilters({ customer: '', page: 1 });
                  }}
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT / LOWER CONTRASTING DARK TRANSACTION SHEET */}
        <section className="rd-hist-ledger-sheet" aria-label="Session history ledger">
          <div className="rd-hist-sheet-head">
            <div>
              <h2>Session History</h2>
              <p className="rd-hist-sheet-sub tabular-nums">
                {visibleRecords.length} {visibleRecords.length === 1 ? 'session' : 'sessions'} · Gaming &amp; session-linked food only
              </p>
            </div>
            {(activeCategory !== 'ALL' || searchQuery.trim().length > 0) && (
              <button
                type="button"
                className="rd-hist-sheet-action"
                onClick={handleResetFilters}
              >
                Reset
              </button>
            )}
          </div>

          {error && (
            <div className="rd-hist-sheet-alert" role="alert">
              <div>
                <strong>Unable to load session history</strong>
                <p>{error}</p>
              </div>
              <button type="button" className="rd-hist-retry-btn" onClick={() => void refreshHistory()}>
                Retry
              </button>
            </div>
          )}

          {loading ? (
            <div className="rd-hist-skeleton-list" aria-busy="true" aria-label="Loading sessions">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="rd-hist-skeleton-row">
                  <span className="rd-hist-skeleton-circle" />
                  <div className="rd-hist-skeleton-lines">
                    <span className="rd-hist-skeleton-line is-wide" />
                    <span className="rd-hist-skeleton-line is-mid" />
                  </div>
                  <span className="rd-hist-skeleton-amt" />
                </div>
              ))}
            </div>
          ) : groupedSessions.length === 0 ? (
            <div className="rd-hist-empty-sheet">
              <span className="rd-hist-empty-icon" aria-hidden="true">
                <Calendar size={26} />
              </span>
              <h3>No sessions match this view</h3>
              <p>
                Completed and cancelled gaming sessions for {getDateRangeLabel(activeDateRange)} will appear here once recorded.
              </p>
              <button type="button" className="rd-hist-empty-cta" onClick={handleResetFilters}>
                Reset filters
              </button>
            </div>
          ) : (
            <div className="rd-hist-groups">
              {groupedSessions.map((group) => (
                <div key={group.dateKey} className="rd-hist-date-group">
                  <div className="rd-hist-date-group-head">
                    <span>{group.dateLabel}</span>
                    <span className="tabular-nums">{formatCurrencyInr(group.groupTotalInr)}</span>
                  </div>

                  <div className="rd-hist-rows">
                    {group.records.map((record) => {
                      const fin = deriveSessionFinancialSummary(record);
                      const foodOrder = extractSessionFoodOrderFromRecord(record);
                      const durationMins = record.totalPlayedSeconds
                        ? Math.round(record.totalPlayedSeconds / 60)
                        : record.durationMinutes;
                      const startLabel = formatClockTime12(record.actualStartTime || record.startTime);
                      const endLabel =
                        record.status === 'CANCELLED'
                          ? 'Cancelled'
                          : formatClockTime12(record.finalEndTime || record.endTime);

                      return (
                        <button
                          key={record.id}
                          type="button"
                          className="rd-hist-row"
                          onClick={() => handleOpenSession(record)}
                          aria-label={`Open session details for ${record.stationName}, ${record.customerName || 'Walk-in Guest'}`}
                        >
                          <SessionStationEmblem
                            platform={record.platform}
                            category={record.category}
                            tone="dark"
                          />

                          <div className="rd-hist-row-main">
                            <div className="rd-hist-row-title-line">
                              <strong className="rd-hist-row-station">{record.stationName}</strong>
                              <span className="rd-hist-row-sep" aria-hidden="true">·</span>
                              <span className="rd-hist-row-customer">
                                {record.customerName || 'Walk-in Guest'}
                              </span>
                            </div>

                            <div className="rd-hist-row-meta">
                              <span>{record.setupTitle || record.platform}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{record.playerCount}P</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {startLabel} – {endLabel}
                              </span>
                              {record.status === 'COMPLETED' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="tabular-nums">
                                    {formatDurationHumanFriendly(durationMins)}
                                  </span>
                                </>
                              )}
                            </div>

                            <div className="rd-hist-row-breakdown">
                              {fin.hasFinalizedBill ? (
                                <>
                                  <span className="tabular-nums">
                                    Game {formatCurrencyInr(fin.baseGamingInr)}
                                  </span>
                                  {fin.foodChargesInr !== null && fin.foodChargesInr > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="rd-hist-row-food-accent tabular-nums">
                                        Food {formatCurrencyInr(fin.foodChargesInr)}
                                      </span>
                                    </>
                                  )}
                                  {record.tokenDisplay && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="rd-hist-mono">{record.tokenDisplay}</span>
                                    </>
                                  )}
                                </>
                              ) : foodOrder ? (
                                <span className="rd-hist-row-food-accent">
                                  {foodOrder.itemCount} food {foodOrder.itemCount === 1 ? 'item' : 'items'} · {fin.paymentStatusLabel}
                                </span>
                              ) : (
                                <span>{fin.paymentStatusLabel}</span>
                              )}
                            </div>
                          </div>

                          <div className="rd-hist-row-right">
                            <strong
                              className={`rd-hist-row-amount tabular-nums ${
                                fin.paymentTone === 'cancelled'
                                  ? 'is-muted'
                                  : fin.paymentTone === 'pending'
                                    ? 'is-pending'
                                    : ''
                              }`}
                            >
                              {fin.finalTotalInr !== null ? formatCurrencyInr(fin.finalTotalInr) : '—'}
                            </strong>
                            <span className={`rd-hist-row-status is-${fin.paymentTone}`}>
                              {fin.paymentStatusLabel}
                            </span>
                          </div>

                          <ChevronRight size={16} className="rd-hist-row-chevron" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {!isPreview && data && data.totalPages > 1 && (
            <div className="rd-hist-sheet-pagination">
              <span className="tabular-nums">
                Page {data.page} of {data.totalPages}
              </span>
              <div className="rd-hist-page-btns">
                <button
                  type="button"
                  disabled={data.page <= 1}
                  onClick={() => updateFilters({ page: data.page - 1 })}
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={data.page >= data.totalPages}
                  onClick={() => updateFilters({ page: data.page + 1 })}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
