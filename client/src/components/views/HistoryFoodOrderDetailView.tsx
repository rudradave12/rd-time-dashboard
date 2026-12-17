import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Gamepad2,
  Receipt,
  UtensilsCrossed,
} from 'lucide-react';
import type { HistoryRecord } from '@rd-dashboard/shared';
import { fetchHistoryBundle } from '../../services/api.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import {
  extractSessionFoodOrderFromRecord,
  findSessionFoodOrderById,
  formatBusinessDateHeading,
  formatCurrencyInr,
  type SessionFoodOrderRecord,
} from '../../utils/historyModel.ts';
import { formatClockTime12 } from '../../utils/timeFormat.ts';
import { FoodOrderThumbnail, SessionStationEmblem } from '../history/HistoryFoodArtwork.tsx';

interface HistoryFoodOrderDetailViewProps {
  orderId: string;
  initialOrder?: SessionFoodOrderRecord | null;
  initialRecord?: HistoryRecord | null;
  previewRecords?: HistoryRecord[];
  onNavigate: (view: FullAppRoute | string, entityId?: string) => void;
}

export function HistoryFoodOrderDetailView({
  orderId,
  initialOrder,
  initialRecord,
  previewRecords,
  onNavigate,
}: HistoryFoodOrderDetailViewProps) {
  const isPreview = Array.isArray(previewRecords);

  const resolveInitial = (): { order: SessionFoodOrderRecord | null; record: HistoryRecord | null } => {
    if (isPreview) {
      const match = findSessionFoodOrderById(previewRecords || [], orderId);
      if (match) return match;
      for (const item of previewRecords || []) {
        const extracted = extractSessionFoodOrderFromRecord(item);
        if (extracted) return { order: extracted, record: item };
      }
      return { order: null, record: null };
    }
    if (initialOrder && initialOrder.orderId === orderId) {
      return { order: initialOrder, record: initialRecord || null };
    }
    if (initialRecord) {
      const extracted = extractSessionFoodOrderFromRecord(initialRecord);
      if (extracted && extracted.orderId === orderId) {
        return { order: extracted, record: initialRecord };
      }
    }
    return { order: null, record: null };
  };

  const initial = resolveInitial();
  const [order, setOrder] = useState<SessionFoodOrderRecord | null>(initial.order);
  const [record, setRecord] = useState<HistoryRecord | null>(initial.record);
  const [loading, setLoading] = useState<boolean>(!isPreview && !initial.order);
  const [error, setError] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    if (isPreview) {
      const match = findSessionFoodOrderById(previewRecords || [], orderId);
      if (match) {
        setOrder(match.order);
        setRecord(match.record);
      }
      setLoading(false);
      return;
    }
    if (!orderId) {
      setError('Food order identifier is missing.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const bundle = await fetchHistoryBundle({ dateRange: 'thismonth', limit: 200 });
      const match = findSessionFoodOrderById(bundle.records, orderId);
      if (!match) {
        setError('Session food order was not found in recent history.');
        setOrder(null);
        setRecord(null);
      } else {
        setOrder(match.order);
        setRecord(match.record);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load food order details.');
    } finally {
      setLoading(false);
    }
  }, [isPreview, previewRecords, orderId]);

  useEffect(() => {
    const resolved = resolveInitial();
    if (resolved.order) {
      setOrder(resolved.order);
      setRecord(resolved.record);
      setLoading(false);
      return;
    }
    void loadOrder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  if (loading) {
    return (
      <div className="view-container rd-hist-detail-page">
        <div className="rd-hist-detail-header">
          <button
            type="button"
            className="rd-hist-back-btn"
            onClick={() => onNavigate('history-food-orders')}
          >
            <ArrowLeft size={16} />
            <span>Food Orders</span>
          </button>
        </div>
        <div className="rd-hist-detail-card" aria-busy="true">
          <p className="rd-hist-muted-copy">Loading food order details…</p>
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="view-container rd-hist-detail-page">
        <div className="rd-hist-detail-header">
          <button
            type="button"
            className="rd-hist-back-btn"
            onClick={() => onNavigate('history-food-orders')}
          >
            <ArrowLeft size={16} />
            <span>Food Orders</span>
          </button>
        </div>
        <section className="rd-hist-detail-card rd-hist-notfound">
          <AlertTriangle size={28} color="#A93800" />
          <h2>Food order unavailable</h2>
          <p>{error || 'We could not locate this session food order.'}</p>
          <button
            type="button"
            className="btn btn-action-primary"
            onClick={() => onNavigate('history-food-orders')}
          >
            Return to Food Orders
          </button>
        </section>
      </div>
    );
  }

  const isSettled = order.status === 'FINALIZED';
  const settledAmount = isSettled ? order.foodSubtotalInr : 0;
  const outstandingAmount = isSettled ? 0 : order.foodSubtotalInr;

  return (
    <div className="view-container rd-hist-detail-page">
      <header className="rd-hist-detail-header">
        <button
          type="button"
          className="rd-hist-back-btn"
          onClick={() => onNavigate('history-food-orders')}
        >
          <ArrowLeft size={16} />
          <span>Food Orders</span>
        </button>

        <button
          type="button"
          className="rd-hist-session-jump-btn"
          onClick={() => onNavigate('history-session-detail', order.sessionId)}
        >
          <span>View Session Details</span>
          <ChevronRight size={15} />
        </button>
      </header>

      {/* Food Order Hero Summary */}
      <section className="rd-hist-detail-hero">
        <div className="rd-hist-detail-hero-left">
          <FoodOrderThumbnail
            category={order.primaryCategory}
            name={order.items[0]?.name}
            size="lg"
          />
          <div>
            <div className="rd-hist-detail-kicker">
              <span className="rd-hist-mono">{order.orderReference}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBusinessDateHeading(order.businessDate)}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatClockTime12(order.orderedAtIso)}</span>
            </div>
            <h1>{order.stationName} Food Order</h1>
            <p className="rd-hist-detail-sub">
              <span>{order.customerName}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
              </span>
              <span aria-hidden="true">·</span>
              <span className={`rd-hist-status-text ${isSettled ? 'is-settled' : 'is-pending'}`}>
                {order.statusLabel}
              </span>
            </p>
          </div>
        </div>

        <div className="rd-hist-detail-hero-right">
          <span className="rd-hist-hero-amount-label">Food Order Subtotal</span>
          <strong className="rd-hist-hero-amount tabular-nums">
            {order.foodSubtotalInr !== null ? formatCurrencyInr(order.foodSubtotalInr) : 'Pending'}
          </strong>
        </div>
      </section>

      <div className="rd-hist-detail-grid">
        {/* Left Column: Ordered Items */}
        <div className="rd-hist-detail-col">
          <section className="rd-hist-detail-card" aria-labelledby="sec-ordered-items">
            <h2 id="sec-ordered-items" className="rd-hist-card-title">
              <UtensilsCrossed size={16} aria-hidden="true" />
              <span>Ordered Items ({order.itemCount})</span>
            </h2>

            <div className="rd-hist-food-item-list">
              {order.items.map((item) => (
                <div key={item.id} className="rd-hist-food-item-row">
                  <FoodOrderThumbnail category={item.category} name={item.name} size="sm" />
                  <div className="rd-hist-food-item-copy">
                    <div className="rd-hist-food-item-name">
                      <strong>{item.name}</strong>
                      {item.itemType === 'ADD_ON' && (
                        <span className="rd-hist-addon-label">· Add-on</span>
                      )}
                    </div>
                    <div className="rd-hist-food-item-meta">
                      <span>{item.categoryLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Qty {item.quantity} ×{' '}
                        {item.unitPriceInr !== null ? formatCurrencyInr(item.unitPriceInr) : 'Price pending'}
                      </span>
                      {(item.bookingQuantity > 0 || item.sessionQuantity > 0) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {item.bookingQuantity > 0 ? `Booking ${item.bookingQuantity}` : ''}
                            {item.bookingQuantity > 0 && item.sessionQuantity > 0 ? ', ' : ''}
                            {item.sessionQuantity > 0 ? `Session ${item.sessionQuantity}` : ''}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="rd-hist-food-item-total rd-hist-mono">
                    {item.lineTotalInr !== null ? formatCurrencyInr(item.lineTotalInr) : 'Pending'}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Right Column: Order Info + Linked Session + Financial Summary */}
        <div className="rd-hist-detail-col">
          <section className="rd-hist-detail-card" aria-labelledby="sec-order-info">
            <h2 id="sec-order-info" className="rd-hist-card-title">
              <Gamepad2 size={16} aria-hidden="true" />
              <span>Order Information</span>
            </h2>

            <dl className="rd-hist-kv-list">
              <div className="rd-hist-kv-row">
                <dt>Order ID</dt>
                <dd className="rd-hist-mono">{order.orderReference}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Date &amp; Time</dt>
                <dd className="tabular-nums">
                  {order.businessDate} · {formatClockTime12(order.orderedAtIso)}
                </dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Order Status</dt>
                <dd>{order.statusLabel}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Associated Session</dt>
                <dd className="rd-hist-mono">{order.sessionId}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Station</dt>
                <dd>{order.stationName} · {order.setupTitle}</dd>
              </div>
              <div className="rd-hist-kv-row">
                <dt>Customer</dt>
                <dd>{order.customerName}</dd>
              </div>
              {order.customerPhone && (
                <div className="rd-hist-kv-row">
                  <dt>Phone</dt>
                  <dd className="rd-hist-mono">{order.customerPhone}</dd>
                </div>
              )}
            </dl>

            <button
              type="button"
              className="rd-hist-linked-order-card"
              onClick={() => onNavigate('history-session-detail', order.sessionId)}
            >
              <SessionStationEmblem
                platform={order.platform}
                category={record?.category}
                tone="light"
              />
              <div className="rd-hist-linked-order-copy">
                <strong>{order.stationName} Session</strong>
                <span>
                  {order.customerName}
                  {order.tokenDisplay ? ` · ${order.tokenDisplay}` : ''}
                </span>
                <small>Open full gaming session timeline &amp; bill</small>
              </div>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </section>

          <section className="rd-hist-detail-card is-billing-summary" aria-labelledby="sec-food-financial">
            <h2 id="sec-food-financial" className="rd-hist-card-title">
              <Receipt size={16} aria-hidden="true" />
              <span>Order Financial Summary</span>
            </h2>

            <dl className="rd-hist-billing-lines">
              <div className="rd-hist-billing-row">
                <dt>Food Subtotal</dt>
                <dd className="rd-hist-mono">
                  {order.foodSubtotalInr !== null ? formatCurrencyInr(order.foodSubtotalInr) : 'Pending'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Amount Settled</dt>
                <dd className="rd-hist-mono">
                  {settledAmount !== null ? formatCurrencyInr(settledAmount) : '—'}
                </dd>
              </div>
              <div className="rd-hist-billing-row">
                <dt>Outstanding Balance</dt>
                <dd className="rd-hist-mono">
                  {outstandingAmount !== null ? formatCurrencyInr(outstandingAmount) : 'Pending'}
                </dd>
              </div>
              <div className="rd-hist-billing-row is-total">
                <dt>Payment Status</dt>
                <dd className={`rd-hist-status-text ${isSettled ? 'is-settled' : 'is-pending'}`}>
                  {order.paymentStatusLabel}
                </dd>
              </div>
            </dl>
            <p className="rd-hist-billing-footnote">
              Billed exclusively inside gaming session {order.orderReference}. Separate from standalone POS bills.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
