import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  Search,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { HistoryDateRange, HistoryRecord } from '@rd-dashboard/shared';
import { useHistory } from '../../hooks/useHistory.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  extractSessionFoodOrders,
  filterSessionFoodOrders,
  formatCurrencyInr,
  getDateRangeLabel,
  groupFoodOrdersByBusinessDate,
  type FoodOrderStatusFilter,
  type SessionFoodOrderRecord,
} from '../../utils/historyModel.ts';
import { formatClockTime12 } from '../../utils/timeFormat.ts';
import { FoodOrderThumbnail } from '../history/HistoryFoodArtwork.tsx';

interface HistoryFoodOrdersViewProps {
  onNavigate: (view: FullAppRoute | string, entityId?: string) => void;
  onSelectOrder?: (order: SessionFoodOrderRecord, record: HistoryRecord | null) => void;
  previewRecords?: HistoryRecord[];
}

const DATE_RANGE_OPTIONS: { id: HistoryDateRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: '7 Days' },
  { id: 'thismonth', label: 'This Month' },
];

const STATUS_OPTIONS: { id: FoodOrderStatusFilter; label: string }[] = [
  { id: 'ALL', label: 'All Orders' },
  { id: 'FINALIZED', label: 'Finalized' },
  { id: 'PENDING', label: 'Pending Price' },
];

export function HistoryFoodOrdersView({
  onNavigate,
  onSelectOrder,
  previewRecords,
}: HistoryFoodOrdersViewProps) {
  const isPreview = Array.isArray(previewRecords);
  const {
    params,
    data,
    loading: liveLoading,
    error: liveError,
    updateFilters,
    refreshHistory,
  } = useHistory(
    {
      dateRange: 'last7days',
      limit: 100,
    },
    { enabled: !isPreview },
  );

  const [previewDateRange, setPreviewDateRange] = useState<HistoryDateRange>('last7days');
  const [statusFilter, setStatusFilter] = useState<FoodOrderStatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const activeDateRange = isPreview ? previewDateRange : params.dateRange || 'last7days';
  const loading = isPreview ? false : liveLoading;
  const error = isPreview ? null : liveError;

  const baseRecords = useMemo(
    () => (isPreview ? previewRecords || [] : data?.records || []),
    [isPreview, previewRecords, data?.records],
  );

  const allSessionFoodOrders = useMemo(
    () => extractSessionFoodOrders(baseRecords),
    [baseRecords],
  );

  const filteredOrders = useMemo(
    () =>
      filterSessionFoodOrders(allSessionFoodOrders, {
        status: statusFilter,
        query: searchQuery,
      }),
    [allSessionFoodOrders, statusFilter, searchQuery],
  );

  const groupedOrders = useMemo(
    () => groupFoodOrdersByBusinessDate(filteredOrders),
    [filteredOrders],
  );

  const totalFoodRevenue = useMemo(
    () => filteredOrders.reduce((sum, order) => sum + (order.foodSubtotalInr ?? 0), 0),
    [filteredOrders],
  );
  const totalItemsServed = useMemo(
    () => filteredOrders.reduce((sum, order) => sum + order.itemCount, 0),
    [filteredOrders],
  );

  const handleOpenOrder = (order: SessionFoodOrderRecord) => {
    const matched = baseRecords.find(
      (r) => r.sessionId === order.sessionId || r.id === order.historyRecordId,
    ) || null;
    onSelectOrder?.(order, matched);
    onNavigate('history-food-order-detail', order.orderId);
  };

  return (
    <div className="view-container rd-hist-page">
      <div className="rd-hist-shell">
        {/* LEFT / TOP WARM LIGHT CONTROLS */}
        <section className="rd-hist-top-panel" aria-label="Session food orders filters">
          <header className="rd-hist-header">
            <button
              type="button"
              className="rd-hist-icon-btn"
              onClick={() => onNavigate('history')}
              aria-label="Back to History"
            >
              <ArrowLeft size={18} />
            </button>

            <div className="rd-hist-header-title-wrap">
              <h1>Session Food Orders</h1>
              <p>Linked to gaming sessions</p>
            </div>

            <button
              type="button"
              className="rd-hist-icon-btn"
              onClick={() => {
                if (!isPreview) void refreshHistory();
              }}
              disabled={loading}
              aria-label="Refresh session food orders"
            >
              <RefreshCw size={16} className={loading ? 'spin' : ''} />
            </button>
          </header>

          {/* Warm Compact Summary Banner */}
          <div className="rd-hist-summary-banner">
            <div className="rd-hist-summary-emblem" aria-hidden="true">
              <UtensilsCrossed size={18} />
            </div>
            <div className="rd-hist-summary-copy">
              <p className="rd-hist-summary-headline">
                <strong className="tabular-nums">{formatCurrencyInr(totalFoodRevenue)}</strong>{' '}
                across{' '}
                <strong className="tabular-nums">{filteredOrders.length}</strong>{' '}
                session food {filteredOrders.length === 1 ? 'order' : 'orders'} ({getDateRangeLabel(activeDateRange)})
              </p>
              <div className="rd-hist-summary-meta">
                <span className="tabular-nums">{totalItemsServed} items ordered</span>
                <span aria-hidden="true">·</span>
                <span>Standalone walk-in bills remain in POS</span>
              </div>
            </div>
          </div>

          {/* Status & Date Range Filters + Search */}
          <div className="rd-hist-controls">
            <div className="rd-hist-status-tabs" role="tablist" aria-label="Food order status">
              {STATUS_OPTIONS.map((opt) => {
                const isSelected = statusFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`rd-hist-status-tab ${isSelected ? 'is-active' : ''}`}
                    onClick={() => setStatusFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="rd-hist-date-strip" role="group" aria-label="Food orders date range">
              {DATE_RANGE_OPTIONS.map((opt) => {
                const isSelected = activeDateRange === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`rd-hist-date-btn ${isSelected ? 'is-active' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (isPreview) setPreviewDateRange(opt.id);
                      else updateFilters({ dateRange: opt.id, page: 1 });
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="rd-hist-search-wrap">
              <Search size={16} className="rd-hist-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="rd-hist-search-input"
                placeholder="Search order ref, station, customer or item…"
                aria-label="Search session food orders"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="rd-hist-search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear food order search"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT / LOWER CONTRASTING DARK ORDER SHEET */}
        <section className="rd-hist-ledger-sheet" aria-label="Session food orders list">
          <div className="rd-hist-sheet-head">
            <div>
              <h2>Food Orders</h2>
              <p className="rd-hist-sheet-sub tabular-nums">
                {filteredOrders.length} {filteredOrders.length === 1 ? 'order' : 'orders'} · Linked to gaming setups
              </p>
            </div>
            {(statusFilter !== 'ALL' || searchQuery.trim().length > 0) && (
              <button
                type="button"
                className="rd-hist-sheet-action"
                onClick={() => {
                  setStatusFilter('ALL');
                  setSearchQuery('');
                }}
              >
                Reset
              </button>
            )}
          </div>

          {error && (
            <div className="rd-hist-sheet-alert" role="alert">
              <div>
                <strong>Unable to load session food orders</strong>
                <p>{error}</p>
              </div>
              <button type="button" className="rd-hist-retry-btn" onClick={() => void refreshHistory()}>
                Retry
              </button>
            </div>
          )}

          {loading ? (
            <div className="rd-hist-skeleton-list" aria-busy="true">
              {[0, 1, 2].map((idx) => (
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
          ) : groupedOrders.length === 0 ? (
            <div className="rd-hist-empty-sheet">
              <span className="rd-hist-empty-icon" aria-hidden="true">
                <UtensilsCrossed size={26} />
              </span>
              <h3>No session food orders found</h3>
              <p>
                Food and beverages ordered during gaming sessions for {getDateRangeLabel(activeDateRange)} will appear here. Standalone walk-in orders stay in POS Bills.
              </p>
              <button
                type="button"
                className="rd-hist-empty-cta"
                onClick={() => onNavigate('history')}
              >
                Back to Session History
              </button>
            </div>
          ) : (
            <div className="rd-hist-groups">
              {groupedOrders.map((group) => (
                <div key={group.dateKey} className="rd-hist-date-group">
                  <div className="rd-hist-date-group-head">
                    <span>{group.dateLabel}</span>
                    <span className="tabular-nums">{formatCurrencyInr(group.groupTotalInr)}</span>
                  </div>

                  <div className="rd-hist-rows">
                    {group.orders.map((order) => {
                      const itemsPreview = order.items
                        .slice(0, 2)
                        .map((item) => `${item.quantity}× ${item.name}`)
                        .join(', ');

                      return (
                        <button
                          key={order.orderId}
                          type="button"
                          className="rd-hist-row"
                          onClick={() => handleOpenOrder(order)}
                          aria-label={`Open food order ${order.orderReference} for ${order.stationName}`}
                        >
                          <FoodOrderThumbnail
                            category={order.primaryCategory}
                            name={order.items[0]?.name}
                            size="md"
                          />

                          <div className="rd-hist-row-main">
                            <div className="rd-hist-row-title-line">
                              <strong className="rd-hist-row-station">{order.stationName}</strong>
                              <span className="rd-hist-row-sep" aria-hidden="true">·</span>
                              <span className="rd-hist-row-customer">{order.customerName}</span>
                            </div>

                            <div className="rd-hist-row-meta">
                              <span className="rd-hist-mono">{order.orderReference}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{formatClockTime12(order.orderedAtIso)}</span>
                            </div>

                            <div className="rd-hist-row-breakdown">
                              <span>
                                {itemsPreview}
                                {order.items.length > 2 ? ` +${order.items.length - 2} more` : ''}
                              </span>
                            </div>
                          </div>

                          <div className="rd-hist-row-right">
                            <strong
                              className={`rd-hist-row-amount tabular-nums ${
                                order.status === 'FINALIZED' ? '' : 'is-pending'
                              }`}
                            >
                              {order.foodSubtotalInr !== null
                                ? formatCurrencyInr(order.foodSubtotalInr)
                                : 'Pending'}
                            </strong>
                            <span
                              className={`rd-hist-row-status ${
                                order.status === 'FINALIZED' ? 'is-settled' : 'is-pending'
                              }`}
                            >
                              {order.status === 'FINALIZED' ? 'Finalized' : 'Pending'}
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
        </section>
      </div>
    </div>
  );
}
