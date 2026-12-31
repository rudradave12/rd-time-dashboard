import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Calendar,
  ChevronRight,
  Clock,
  Gamepad2,
  Printer,
  Receipt,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  PosBill,
  SessionBill,
  WalletMemberFoodEventItem,
  WalletMemberFoodItem,
  WalletMemberHistoryItem,
  WalletMemberLinkedActivity,
  WalletMemberPass,
  WalletMemberVoidedBillRecord,
} from '@rd-dashboard/shared';
import { printerService } from '../../services/printerService.ts';
import {
  formatActualPlaySeconds,
  formatWalletAmountWhole,
  formatWalletTransactionTime,
} from '../../utils/digitalWalletModel.ts';
import { escapeReceiptHtml } from '../../utils/walletReceiptFormatter.ts';
import { SessionBillReceiptModal } from '../session/SessionBillReceiptModal.tsx';
import { CompactEmptyState } from './CompactEmptyState.tsx';
import { MemberAvatar } from './MemberAvatar.tsx';

interface DigitalWalletMemberBillsViewProps {
  readonly member: WalletMemberPass;
  readonly bills: readonly PosBill[];
  readonly sessionBills?: readonly SessionBill[];
  readonly voidedBills?: readonly WalletMemberVoidedBillRecord[];
  readonly foodItems?: readonly WalletMemberFoodItem[];
  readonly foodOrderEvents?: readonly WalletMemberFoodEventItem[];
  readonly linkedActivity?: WalletMemberLinkedActivity;
  readonly historyItems?: readonly WalletMemberHistoryItem[];
  readonly onBackToProfile: () => void;
}

type BillDateFilter = 'all' | 'today' | 'yesterday';
type BillServiceFilter = 'all' | 'gaming' | 'food' | 'pos';
type LedgerTab = 'all' | 'sessions' | 'food' | 'pos' | 'bookings_void';

function getIstDateKey(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'unknown';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

function getIstDisplayDateLabel(dateKey: string, todayKey: string, yesterdayKey: string): string {
  if (dateKey === todayKey) return 'Today';
  if (dateKey === yesterdayKey) return 'Yesterday';
  const parsed = new Date(`${dateKey}T12:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return parsed.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatActivityKindLabel(kind: string | null | undefined): string {
  switch ((kind || '').toUpperCase()) {
    case 'BOOKING_CONVERTED_SESSION':
      return 'From Advance Booking';
    case 'SPLIT_TRANSFER_SEGMENT':
      return 'Split / Transfer Segment';
    case 'OPEN_TIMER_SESSION':
      return 'Open Timer Session';
    case 'CANCELLED_BOOKING':
      return 'Cancelled Booking';
    case 'SCHEDULED_BOOKING':
      return 'Scheduled Booking';
    default:
      return 'Walk-in Session';
  }
}

export function DigitalWalletMemberBillsView({
  member,
  bills,
  sessionBills = [],
  voidedBills = [],
  foodItems = [],
  foodOrderEvents = [],
  linkedActivity,
  historyItems = [],
  onBackToProfile,
}: DigitalWalletMemberBillsViewProps) {
  const [dateFilter, setDateFilter] = useState<BillDateFilter>('all');
  const [serviceFilter, setServiceFilter] = useState<BillServiceFilter>('all');
  const [activeTab, setActiveTab] = useState<LedgerTab>('all');
  const [selectedBill, setSelectedBill] = useState<PosBill | null>(null);
  const [selectedSessionBill, setSelectedSessionBill] = useState<SessionBill | null>(null);

  useEffect(() => {
    if (!selectedBill) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedBill(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBill]);

  const now = new Date();
  const todayKey = getIstDateKey(now.toISOString());
  const yesterdayKey = getIstDateKey(new Date(now.getTime() - 86_400_000).toISOString());

  const matchesDateAndService = (opts: {
    dateKey: string;
    hasGaming: boolean;
    hasFood: boolean;
    hasPos: boolean;
  }) => {
    if (dateFilter === 'today' && opts.dateKey !== todayKey) return false;
    if (dateFilter === 'yesterday' && opts.dateKey !== yesterdayKey) return false;
    if (serviceFilter === 'gaming' && !opts.hasGaming) return false;
    if (serviceFilter === 'food' && !opts.hasFood) return false;
    if (serviceFilter === 'pos' && !opts.hasPos) return false;
    return true;
  };

  const filteredBills = useMemo(() => {
    return bills.filter((bill) => {
      if (bill.isVoided) return false;
      const key = bill.businessDate || getIstDateKey(bill.createdAtIso);
      const hasGaming = (bill.items?.length ?? 0) > 0 || (bill.setupSubtotalInr ?? 0) > 0;
      const hasFood = (bill.foodItems?.length ?? 0) > 0 || (bill.foodSubtotalInr ?? 0) > 0;
      const hasPos = (bill.walletAmountInr ?? 0) > 0 || hasGaming || hasFood;
      return matchesDateAndService({ dateKey: key, hasGaming, hasFood, hasPos });
    });
  }, [bills, dateFilter, serviceFilter, todayKey, yesterdayKey]);

  const filteredSessions = useMemo(() => {
    return historyItems.filter((item) => {
      if (item.recordType !== 'SESSION') return false;
      const key = item.businessDate || getIstDateKey(item.occurredAtIso);
      const hasFood = item.foodItemsCount > 0 || item.foodSubtotalInr > 0;
      return matchesDateAndService({
        dateKey: key,
        hasGaming: true,
        hasFood,
        hasPos: Boolean(item.sessionBillId || item.sessionBill),
      });
    });
  }, [historyItems, dateFilter, serviceFilter, todayKey, yesterdayKey]);

  const filteredBookings = useMemo(() => {
    return historyItems.filter((item) => {
      if (item.recordType !== 'BOOKING') return false;
      const key = item.businessDate || getIstDateKey(item.occurredAtIso);
      const hasFood = item.foodItemsCount > 0 || item.foodSubtotalInr > 0;
      return matchesDateAndService({
        dateKey: key,
        hasGaming: true,
        hasFood,
        hasPos: false,
      });
    });
  }, [historyItems, dateFilter, serviceFilter, todayKey, yesterdayKey]);

  const filteredFoodItems = useMemo(() => {
    return foodItems.filter((f) => {
      const key = f.businessDate || getIstDateKey(f.timestampIso);
      return matchesDateAndService({
        dateKey: key,
        hasGaming: f.sourceKind === 'SESSION_BILL' || f.sourceKind === 'PENDING_SESSION',
        hasFood: true,
        hasPos: f.sourceKind === 'POS_BILL',
      });
    });
  }, [foodItems, dateFilter, serviceFilter, todayKey, yesterdayKey]);

  const grouped = useMemo(() => {
    const map = new Map<string, PosBill[]>();
    for (const bill of filteredBills) {
      const dateKey = bill.businessDate || getIstDateKey(bill.createdAtIso);
      const list = map.get(dateKey) ?? [];
      list.push(bill);
      map.set(dateKey, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredBills]);

  const posRevenueSum = filteredBills.reduce(
    (sum, bill) => sum + Math.max(0, Math.round(bill.totalAmountInr || 0)),
    0,
  );
  const sessionBillSum = sessionBills
    .filter((sb) => !sb.isVoided)
    .filter((sb) => {
      if (dateFilter === 'today' && sb.businessDate !== todayKey) return false;
      if (dateFilter === 'yesterday' && sb.businessDate !== yesterdayKey) return false;
      if (serviceFilter === 'food' && sb.foodSubtotalInr <= 0) return false;
      return true;
    })
    .reduce((sum, sb) => sum + Math.max(0, Math.round(sb.finalTotalInr || 0)), 0);

  const totalSpentInr = posRevenueSum + sessionBillSum;
  const actualPlayLabel = (linkedActivity?.actualPlaySecondsTotal ?? 0) > 0
    ? formatActualPlaySeconds(linkedActivity?.actualPlaySecondsTotal)
    : `${linkedActivity?.gameMinutesTotal ?? 0}m`;

  const hasAnyContent =
    filteredBills.length > 0 ||
    filteredSessions.length > 0 ||
    filteredBookings.length > 0 ||
    filteredFoodItems.length > 0 ||
    voidedBills.length > 0 ||
    foodOrderEvents.length > 0;

  return (
    <section
      className="rd-dw-section rd-dw-tab-panel"
      aria-label="Member Activity & Bill Ledger"
      data-testid="dw-member-bills-view"
    >
      {/* Header Member Summary Card */}
      <div className="rd-dw-profile-dark-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <MemberAvatar name={member.fullName} avatarUrl={member.avatarUrl} size="md" />
            <div>
              <h2 className="rd-dw-section-title">{member.fullName}</h2>
              <p className="rd-dw-tab-sub rd-dw-mono">
                {member.memberCode} · {filteredBills.length} POS · {filteredSessions.length} session(s) ·{' '}
                {formatWalletAmountWhole(totalSpentInr)}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="rd-dw-secondary-btn"
            style={{ width: 'auto', minHeight: 36, padding: '6px 12px', fontSize: 12 }}
            onClick={onBackToProfile}
          >
            Profile
          </button>
        </div>

        {/* Reconciled Summary Strip */}
        {linkedActivity && (
          <dl
            className="rd-dw-details-grid-2x3"
            style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.08)' }}
            data-testid="dw-member-reconciled-strip"
          >
            <div>
              <dt className="rd-dw-detail-label">Actual Play Time</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {actualPlayLabel}
                {(linkedActivity.todayActualPlaySeconds ?? 0) > 0
                  ? ` (Today ${formatActualPlaySeconds(linkedActivity.todayActualPlaySeconds)})`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Total Billed (POS + Sessions)</dt>
              <dd className="rd-dw-detail-val rd-dw-mono" style={{ color: '#ffaa65' }}>
                {formatWalletAmountWhole(linkedActivity.totalBilledRevenueInr ?? totalSpentInr)}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Billed vs Pending Food</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {formatWalletAmountWhole(linkedActivity.billedFoodAmountInr ?? linkedActivity.foodSpentInr ?? 0)} billed
                {(linkedActivity.pendingFoodAmountInr ?? 0) > 0
                  ? ` · ${formatWalletAmountWhole(linkedActivity.pendingFoodAmountInr ?? 0)} pending`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Wallet Debits / Reversals</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {formatWalletAmountWhole(linkedActivity.netWalletDebitsInr ?? 0)} net
                {(linkedActivity.totalWalletReversalsInr ?? 0) > 0
                  ? ` (${formatWalletAmountWhole(linkedActivity.totalWalletReversalsInr ?? 0)} rev)`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Cash / UPI / Due</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                C:{formatWalletAmountWhole(linkedActivity.totalCashPaidInr ?? 0)} · U:
                {formatWalletAmountWhole(linkedActivity.totalUpiPaidInr ?? 0)}
                {(linkedActivity.totalDueOnBillsInr ?? 0) > 0
                  ? ` · Due:${formatWalletAmountWhole(linkedActivity.totalDueOnBillsInr ?? 0)}`
                  : ''}
              </dd>
            </div>
            <div>
              <dt className="rd-dw-detail-label">Voided Audit</dt>
              <dd className="rd-dw-detail-val rd-dw-mono">
                {(linkedActivity.voidedPosBillsCount ?? 0) + (linkedActivity.voidedSessionBillsCount ?? 0)} voided
              </dd>
            </div>
          </dl>
        )}

        {/* Section Tabs */}
        <div className="rd-dw-filter-row" role="tablist" aria-label="Ledger Sections" data-testid="dw-member-section-tabs">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'sessions', label: `Sessions (${filteredSessions.length})` },
              { id: 'food', label: `Food (${filteredFoodItems.length})` },
              { id: 'pos', label: `POS Bills (${filteredBills.length})` },
              { id: 'bookings_void', label: `Bookings & Voided (${filteredBookings.length + voidedBills.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              data-testid={`dw-ledger-tab-${tab.id}`}
              className={`rd-dw-filter-btn ${activeTab === tab.id ? 'is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Date Filter Pills */}
        <div className="rd-dw-filter-row" role="tablist" aria-label="Bill Date Filter">
          {(
            [
              { id: 'all', label: 'All Dates' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={dateFilter === item.id}
              data-testid={`dw-bills-date-${item.id}`}
              className={`rd-dw-filter-btn ${dateFilter === item.id ? 'is-active' : ''}`}
              onClick={() => setDateFilter(item.id)}
            >
              <Calendar size={12} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Service Filter Pills */}
        <div className="rd-dw-filter-row" role="tablist" aria-label="Bill Service Filter">
          {(
            [
              { id: 'all', label: 'All Services' },
              { id: 'gaming', label: 'Gaming' },
              { id: 'food', label: 'Food & Cafe' },
              { id: 'pos', label: 'POS' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={serviceFilter === item.id}
              data-testid={`dw-bills-service-${item.id}`}
              className={`rd-dw-filter-btn ${serviceFilter === item.id ? 'is-active' : ''}`}
              onClick={() => setServiceFilter(item.id)}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Content Sections */}
      {!hasAnyContent ? (
        <CompactEmptyState
          icon={<Receipt size={20} />}
          title="No orders or bills available yet."
          description="POS counter gaming bills, sessions, bookings, and cafe orders linked to this member will appear here."
          testId="dw-member-bills-empty"
        />
      ) : (
        <div className="rd-dw-expiry-section-block" data-testid="dw-member-bills-list">
          {/* 1. POS Bills Section */}
          {(activeTab === 'all' || activeTab === 'pos') && grouped.map(([dateKey, dayBills]) => (
            <div key={dateKey} className="rd-dw-expiry-section-block">
              <div className="rd-dw-expiry-section-heading">
                <span>POS · {getIstDisplayDateLabel(dateKey, todayKey, yesterdayKey)}</span>
                <span className="rd-dw-mono">{dayBills.length}</span>
              </div>

              {dayBills.map((bill) => {
                const firstSetup = bill.items?.[0];
                const foodCount = bill.foodItems?.reduce((acc, f) => acc + f.quantity, 0) ?? 0;
                const setupLabel = firstSetup
                  ? `${firstSetup.setupNameSnapshot || firstSetup.setupCodeSnapshot} · ${firstSetup.totalDurationMinutes}m`
                  : 'Counter POS Bill';

                return (
                  <button
                    key={bill.id}
                    type="button"
                    className="rd-dw-bill-card"
                    data-testid={`dw-bill-card-${bill.billNumber}`}
                    onClick={() => setSelectedBill(bill)}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span className="rd-dw-balance-pill-icon is-initial">
                          {firstSetup ? <Gamepad2 size={15} /> : <UtensilsCrossed size={15} />}
                        </span>
                        <div>
                          <strong style={{ fontSize: 14, display: 'block' }}>{setupLabel}</strong>
                          <span className="rd-dw-tab-sub rd-dw-mono" style={{ fontSize: 11 }}>
                            {bill.billNumber} · {formatWalletTransactionTime(bill.createdAtIso)}
                          </span>
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        <strong className="rd-dw-mono" style={{ fontSize: 15, color: '#ffaa65' }}>
                          {formatWalletAmountWhole(bill.totalAmountInr)}
                        </strong>
                        <span className="rd-dw-tab-sub" style={{ display: 'block', fontSize: 11 }}>
                          {bill.paymentMode.replace(/_/g, ' ')}
                        </span>
                      </div>
                    </div>

                    <div className="rd-dw-bill-card-foot">
                      <span>
                        {(bill.setupSubtotalInr ?? 0) > 0
                          ? `Gaming ${formatWalletAmountWhole(bill.setupSubtotalInr ?? 0)}`
                          : 'No setup charge'}
                        {foodCount > 0 ? ` · ${foodCount} food ${foodCount === 1 ? 'item' : 'items'}` : ''}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#ffaa65' }}>
                        View Receipt <ChevronRight size={14} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ))}

          {/* 2. Linked Gaming Sessions & Session Bills */}
          {(activeTab === 'all' || activeTab === 'sessions') && filteredSessions.length > 0 && (
            <div className="rd-dw-expiry-section-block" data-testid="dw-member-linked-sessions-list">
              <div className="rd-dw-expiry-section-heading">
                <span>Gaming Sessions &amp; Session Bills</span>
                <span className="rd-dw-mono">{filteredSessions.length}</span>
              </div>
              {filteredSessions.map((item) => {
                const sb = item.sessionBill ?? null;
                const actualStr = formatActualPlaySeconds(item.actualPlayedSeconds ?? 0);
                const pauseStr = (item.totalPauseSeconds ?? 0) > 0
                  ? formatActualPlaySeconds(item.totalPauseSeconds)
                  : '0m';
                const hasSplitSeg = Boolean(item.parentSessionId || item.originSessionId);

                return (
                  <div
                    key={`${item.recordType}-${item.recordId}`}
                    className="rd-dw-bill-card"
                    data-testid={`dw-session-ledger-${item.recordId}`}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                        <span className="rd-dw-balance-pill-icon is-initial">
                          <Gamepad2 size={15} />
                        </span>
                        <div>
                          <strong style={{ fontSize: 14, display: 'block' }}>
                            {item.setupTitle || item.stationLabel || 'Gaming Session'}
                            {item.tokenDisplay ? ` · ${item.tokenDisplay}` : ''}
                          </strong>
                          <span className="rd-dw-tab-sub" style={{ fontSize: 11, display: 'block' }}>
                            {formatActivityKindLabel(item.activityKind)}
                            {item.playerCount ? ` · ${item.playerCount}P` : ''}
                            {(item.extensionMinutes ?? 0) > 0 ? ` · +${item.extensionMinutes}m ext` : ''}
                            {(item.transferCount ?? 0) > 0 ? ` · ${item.transferCount} transfer(s)` : ''}
                          </span>
                          <span className="rd-dw-tab-sub rd-dw-mono" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
                            <Clock size={10} style={{ display: 'inline', marginRight: 4 }} />
                            Actual {actualStr}
                            {hasSplitSeg && item.segmentPlayedSeconds !== null && item.segmentPlayedSeconds !== undefined
                              ? ` (Seg ${formatActualPlaySeconds(item.segmentPlayedSeconds)})`
                              : ''}
                            {` · Pause ${pauseStr}`}
                            {item.plannedDurationMinutes ? ` · Plan ${item.plannedDurationMinutes}m` : ''}
                          </span>
                          <span className="rd-dw-tab-sub" style={{ fontSize: 11, display: 'block' }}>
                            Started {formatWalletTransactionTime(item.actualStartTimeIso || item.occurredAtIso)}
                            {item.actualEndTimeIso ? ` → Ended ${formatWalletTransactionTime(item.actualEndTimeIso)}` : ''}
                          </span>
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        <strong className="rd-dw-mono" style={{ fontSize: 15, color: item.isVoided ? '#fda4af' : '#ffaa65' }}>
                          {sb && !sb.isVoided
                            ? formatWalletAmountWhole(sb.finalTotalInr)
                            : formatWalletAmountWhole(item.totalAmountInr)}
                        </strong>
                        <span className="rd-dw-tab-sub rd-dw-mono" style={{ display: 'block', fontSize: 11 }}>
                          {sb ? `${sb.billNumber}${sb.isVoided ? ' (VOIDED)' : ''}` : item.status}
                        </span>
                      </div>
                    </div>

                    {/* Itemized consolidated food snapshot on session */}
                    {(item.foodItems?.length ?? 0) > 0 && (
                      <div
                        style={{
                          marginTop: 8,
                          paddingTop: 6,
                          borderTop: '1px dashed rgba(255,255,255,0.08)',
                          fontSize: 12,
                        }}
                      >
                        {item.foodItems?.map((f, idx) => (
                          <div
                            key={`${f.foodItemId}-${idx}`}
                            style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.9 }}
                          >
                            <span>
                              {f.foodName} ×{f.quantity}
                              {f.bookingQuantity > 0 && f.sessionQuantity > 0
                                ? ` (${f.bookingQuantity} bk + ${f.sessionQuantity} ses)`
                                : f.bookingQuantity > 0
                                  ? ' (Booking)'
                                  : ' (Session)'}
                              {f.isPendingPrice ? ' · Pending Price' : ''}
                            </span>
                            <span className="rd-dw-mono">
                              {f.lineTotalInr !== null ? formatWalletAmountWhole(f.lineTotalInr) : 'Pending'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {sb && !sb.isVoided && (
                      <div className="rd-dw-bill-card-foot" style={{ marginTop: 8 }}>
                        <span className="rd-dw-tab-sub rd-dw-mono">
                          Game {formatWalletAmountWhole(sb.gameplayAmountInr)} · Food {formatWalletAmountWhole(sb.foodSubtotalInr)}
                        </span>
                        <button
                          type="button"
                          className="rd-dw-inline-link-btn"
                          data-testid={`dw-open-session-bill-${sb.billNumber}`}
                          onClick={() => setSelectedSessionBill(sb)}
                        >
                          View Session Bill <ChevronRight size={13} style={{ display: 'inline' }} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 3. Canonical Anti-Double-Counted Food Ledger + Order Change Log */}
          {(activeTab === 'all' || activeTab === 'food') && (
            <>
              {filteredFoodItems.length > 0 && (
                <div className="rd-dw-expiry-section-block" data-testid="dw-member-food-ledger">
                  <div className="rd-dw-expiry-section-heading">
                    <span>Canonical Food Ledger (Billed &amp; Pending)</span>
                    <span className="rd-dw-mono">{filteredFoodItems.length} lines</span>
                  </div>
                  {filteredFoodItems.map((f, idx) => (
                    <div
                      key={`${f.sourceKind}-${f.sourceId}-${f.foodItemId}-${idx}`}
                      className="rd-dw-bill-card"
                      data-testid={`dw-food-line-${f.sourceKind}-${f.foodItemId}`}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div>
                          <strong style={{ fontSize: 13 }}>
                            {f.foodName} ×{f.quantity}
                          </strong>
                          <span className="rd-dw-tab-sub" style={{ display: 'block', fontSize: 11 }}>
                            {f.categoryName} · {f.sourceLabel} ({f.isBilled ? 'Billed' : 'Unbilled / Pending'})
                            {f.stationName ? ` · ${f.stationName}` : ''}
                            {f.bookingQuantity > 0 && f.sessionQuantity > 0
                              ? ` · ${f.bookingQuantity} bk + ${f.sessionQuantity} ses`
                              : ''}
                          </span>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <strong className="rd-dw-mono" style={{ fontSize: 14, color: f.isBilled ? '#ffaa65' : '#93c5fd' }}>
                            {f.lineTotalInr !== null ? formatWalletAmountWhole(f.lineTotalInr) : 'Pending Price'}
                          </strong>
                          <span className="rd-dw-tab-sub rd-dw-mono" style={{ display: 'block', fontSize: 10 }}>
                            {f.unitPriceInr !== null ? `₹${f.unitPriceInr} ea` : 'Rate unconfigured'} ·{' '}
                            {formatWalletTransactionTime(f.timestampIso)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {foodOrderEvents.length > 0 && (
                <div className="rd-dw-expiry-section-block" data-testid="dw-member-food-events-log">
                  <div className="rd-dw-expiry-section-heading">
                    <span>Food Order Modification Timeline (Audit Only)</span>
                    <span className="rd-dw-mono">{foodOrderEvents.length}</span>
                  </div>
                  {foodOrderEvents.map((ev) => (
                    <div key={ev.id} className="rd-dw-bill-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12 }}>
                          {ev.actionKind} ({ev.saveMode}) · {ev.stationName || ev.sessionId}
                          {ev.tokenDisplay ? ` ${ev.tokenDisplay}` : ''}
                        </strong>
                        <span className="rd-dw-tab-sub rd-dw-mono" style={{ fontSize: 11 }}>
                          {formatWalletTransactionTime(ev.createdAtIso)}
                        </span>
                      </div>
                      <p className="rd-dw-tab-sub" style={{ fontSize: 11, marginTop: 4 }}>
                        Submitted: {ev.submittedItems.map((i) => `${String(i.foodName ?? i.foodItemId ?? 'Item')} ×${String(i.quantity ?? 0)}`).join(', ') || 'Cleared'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* 4. Standalone / Cancelled Bookings & Voided Bills Audit */}
          {(activeTab === 'all' || activeTab === 'bookings_void') && (
            <>
              {filteredBookings.length > 0 && (
                <div className="rd-dw-expiry-section-block" data-testid="dw-member-bookings-list">
                  <div className="rd-dw-expiry-section-heading">
                    <span>Advance Bookings (Pending &amp; Cancelled)</span>
                    <span className="rd-dw-mono">{filteredBookings.length}</span>
                  </div>
                  {filteredBookings.map((item) => (
                    <div key={`bk-${item.recordId}`} className="rd-dw-bill-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                        <div>
                          <strong style={{ fontSize: 14 }}>
                            {item.setupTitle || item.stationLabel || 'Booking'}
                            {item.plannedDurationMinutes ? ` · ${item.plannedDurationMinutes}m` : ''}
                          </strong>
                          <span className="rd-dw-tab-sub" style={{ display: 'block', fontSize: 11 }}>
                            {item.referenceCode} · {item.status} · Scheduled{' '}
                            {formatWalletTransactionTime(item.scheduledStartTimeIso || item.occurredAtIso)}
                          </span>
                          {item.voidReason && (
                            <span className="rd-dw-tab-sub" style={{ display: 'block', fontSize: 11, color: '#fda4af' }}>
                              Reason: {item.voidReason}
                            </span>
                          )}
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <strong className="rd-dw-mono" style={{ fontSize: 14, color: '#ffaa65' }}>
                            {(item.advancePaidInr ?? 0) > 0
                              ? `Adv ${formatWalletAmountWhole(item.advancePaidInr ?? 0)}`
                              : 'Unpaid'}
                          </strong>
                          {item.advanceRefundStatus && item.advanceRefundStatus !== 'NOT_APPLICABLE' && (
                            <span className="rd-dw-tab-sub rd-dw-mono" style={{ display: 'block', fontSize: 11 }}>
                              {item.advanceRefundStatus.replace(/_/g, ' ')}
                              {(item.refundCashInr || item.refundUpiInr)
                                ? ` (C:${formatWalletAmountWhole(item.refundCashInr ?? 0)} U:${formatWalletAmountWhole(item.refundUpiInr ?? 0)})`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {voidedBills.length > 0 && (
                <div className="rd-dw-expiry-section-block" data-testid="dw-member-voided-audit-list">
                  <div className="rd-dw-expiry-section-heading">
                    <span>
                      <Ban size={12} style={{ display: 'inline', marginRight: 5 }} />
                      Voided / Reversed Bills Audit
                    </span>
                    <span className="rd-dw-mono">{voidedBills.length}</span>
                  </div>
                  {voidedBills.map((vb) => (
                    <div key={`${vb.billKind}-${vb.id}`} className="rd-dw-bill-card" data-testid={`dw-voided-bill-${vb.billNumber}`}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                        <div>
                          <strong className="rd-dw-mono" style={{ fontSize: 13, color: '#fda4af' }}>
                            {vb.billNumber} · VOIDED ({vb.billKind === 'POS_BILL' ? 'POS' : 'Session'})
                          </strong>
                          <span className="rd-dw-tab-sub" style={{ display: 'block', fontSize: 11 }}>
                            {vb.voidReason || 'Admin voided'}
                            {vb.voidedAtIso ? ` · ${formatWalletTransactionTime(vb.voidedAtIso)}` : ''}
                          </span>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <strong className="rd-dw-mono" style={{ fontSize: 14, textDecoration: 'line-through', opacity: 0.75 }}>
                            {formatWalletAmountWhole(vb.totalAmountInr ?? vb.finalTotalInr ?? 0)}
                          </strong>
                          <span className="rd-dw-tab-sub rd-dw-mono" style={{ display: 'block', fontSize: 11 }}>
                            {vb.refundMethod ? vb.refundMethod.replace(/_/g, ' ') : 'VOID'}
                            {(vb.refundWalletInr ?? 0) > 0 ? ` · Wallet +${formatWalletAmountWhole(vb.refundWalletInr ?? 0)}` : ''}
                            {(vb.refundCashInr ?? 0) > 0 ? ` · Cash ${formatWalletAmountWhole(vb.refundCashInr ?? 0)}` : ''}
                            {(vb.refundUpiInr ?? 0) > 0 ? ` · UPI ${formatWalletAmountWhole(vb.refundUpiInr ?? 0)}` : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* POS Bill Receipt Modal */}
      {selectedBill ? (
        <div
          className="rd-dw-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dw-bill-modal-title"
          data-testid="dw-bill-receipt-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedBill(null);
          }}
        >
          <div className="rd-dw-modal-card">
            <div className="rd-dw-modal-head">
              <div>
                <h3 id="dw-bill-modal-title" className="rd-dw-modal-title rd-dw-mono">
                  {selectedBill.billNumber}
                </h3>
                <p className="rd-dw-tab-sub">
                  {selectedBill.customerName} · {formatWalletTransactionTime(selectedBill.createdAtIso)}
                </p>
              </div>
              <button
                type="button"
                className="rd-dw-modal-close"
                onClick={() => setSelectedBill(null)}
                aria-label="Close bill receipt"
              >
                <X size={16} />
              </button>
            </div>

            <div className="rd-dw-profile-dark-subcard" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {selectedBill.items.map((item) => (
                <div
                  key={item.id}
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>
                    {item.setupNameSnapshot} ({item.totalDurationMinutes}m · {item.playerCount}P)
                  </span>
                  <strong className="rd-dw-mono">
                    {formatWalletAmountWhole(item.lineTotalInr)}
                  </strong>
                </div>
              ))}

              {(selectedBill.foodItems ?? []).map((food) => (
                <div
                  key={food.id}
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}
                >
                  <span>
                    {food.foodNameSnapshot} × {food.quantity}
                  </span>
                  <strong className="rd-dw-mono">
                    {formatWalletAmountWhole(food.lineTotalInr)}
                  </strong>
                </div>
              ))}
            </div>

            <dl className="rd-dw-details-grid-2x3">
              <div>
                <dt className="rd-dw-detail-label">Setup Subtotal</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  {formatWalletAmountWhole(selectedBill.setupSubtotalInr ?? selectedBill.initialSubtotalInr)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Food Subtotal</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  {formatWalletAmountWhole(selectedBill.foodSubtotalInr ?? 0)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Wallet / Cash / UPI</dt>
                <dd className="rd-dw-detail-val rd-dw-mono">
                  W:{formatWalletAmountWhole(selectedBill.walletAmountInr ?? 0)} · C:
                  {formatWalletAmountWhole(selectedBill.cashAmountInr)} · U:
                  {formatWalletAmountWhole(selectedBill.upiAmountInr)}
                </dd>
              </div>
              <div>
                <dt className="rd-dw-detail-label">Total Billed</dt>
                <dd className="rd-dw-detail-val rd-dw-mono" style={{ color: '#ffaa65' }}>
                  {formatWalletAmountWhole(selectedBill.totalAmountInr)}
                </dd>
              </div>
            </dl>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                className="rd-dw-secondary-btn"
                style={{ flex: 1 }}
                onClick={() => setSelectedBill(null)}
              >
                Close
              </button>
              <button
                type="button"
                className="rd-dw-save-btn"
                style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                data-testid="dw-bill-modal-print-btn"
                onClick={() => {
                  const esc = escapeReceiptHtml;
                  const lines = [
                    ...selectedBill.items.map(
                      (item) =>
                        `<tr><td style="font-size:11px;padding:2px 0;">${esc(item.setupNameSnapshot)} (${item.totalDurationMinutes}m)</td><td style="font-size:11px;text-align:right;padding:2px 0;">₹${item.lineTotalInr}</td></tr>`,
                    ),
                    ...(selectedBill.foodItems ?? []).map(
                      (food) =>
                        `<tr><td style="font-size:11px;padding:2px 0;">${esc(food.foodNameSnapshot)} ×${food.quantity}</td><td style="font-size:11px;text-align:right;padding:2px 0;">₹${food.lineTotalInr}</td></tr>`,
                    ),
                  ].join('');
                  const html = `<div style="font-family:monospace;color:#000;max-width:210px;margin:0 auto;padding:6px 4px;"><div style="text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px;"><div style="font-size:14px;font-weight:700;">RD GAME ZONE</div><div style="font-size:10px;">Bill ${esc(selectedBill.billNumber)}</div></div><div style="font-size:10px;margin-bottom:6px;">Member: ${esc(selectedBill.customerName)}</div><table style="width:100%;border-collapse:collapse;">${lines}</table><div style="border-top:1px dashed #000;margin:6px 0;padding-top:4px;display:flex;justify-content:space-between;font-size:12px;font-weight:700;"><span>Total Paid</span><span>₹${selectedBill.totalAmountInr}</span></div><div style="font-size:10px;">Wallet ₹${selectedBill.walletAmountInr ?? 0} · Cash ₹${selectedBill.cashAmountInr} · UPI ₹${selectedBill.upiAmountInr}</div></div>`;
                  printerService.printHtml58mm(`Bill ${selectedBill.billNumber}`, html);
                }}
              >
                <Printer size={15} />
                <span>Print Receipt</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Session Bill Receipt Modal */}
      <SessionBillReceiptModal
        bill={selectedSessionBill}
        mode="HISTORY_VIEW"
        onClose={() => setSelectedSessionBill(null)}
        onBillUpdated={(updated) => setSelectedSessionBill(updated)}
      />
    </section>
  );
}
