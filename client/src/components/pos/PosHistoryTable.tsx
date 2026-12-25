import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Banknote,
  ChevronLeft,
  ChevronRight,
  Printer,
  ReceiptText,
  RotateCcw,
  Search,
  Smartphone,
  Split,
  Wallet,
  X,
} from 'lucide-react';
import {
  POS_SETUPS,
  type PosBill,
  type PosBillHistoryFilter,
  type PosBillSummary,
  type PosHistoryDateRange,
  type PosPaymentMode,
} from '@rd-dashboard/shared';
import { fetchPosBillDetails, PosApiError } from '../../services/posApi.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { formatIstReportDate, getIstTodayIso } from '../../utils/posReportExporter.ts';
import {
  buildPosAllBillsChartSeries,
  classifyPosBillPaymentMode,
  computePosAllBillsOverview,
  filterPosBillsByStatus,
  formatPosBillCustomerDisplay,
  formatPosBillTimeIst,
  formatPosPaymentModeLabel,
  formatPosPaymentStatusLabel,
  getPosBillItemsBreakdown,
  groupPosBillsByDate,
  type PosBillStatusFilter,
  type PosChartPoint,
} from '../../utils/posAllBillsModel.ts';
import { formatPosGamingDurationLabel } from '../../utils/posGamingProducts.ts';
import '../../styles/pos-bills.css';

export interface PosHistoryTableProps {
  readonly bills: readonly PosBill[];
  readonly summary?: PosBillSummary | null;
  readonly loading: boolean;
  readonly filter: PosBillHistoryFilter;
  readonly page: number;
  readonly totalCount: number;
  readonly totalPages: number;
  readonly onChangeFilter: (next: Partial<PosBillHistoryFilter>) => void;
  readonly onSelectBill: (bill: PosBill) => void;
  readonly onCorrectBill?: (bill: PosBill) => void;
  readonly onDeleteBill?: (bill: PosBill) => void;
  readonly onStaleBillNotFound?: () => void;
  /** Optional override for direct 58mm receipt printing (used in preview/test environments). */
  readonly onDirectPrintBill?: (bill: PosBill) => Promise<string | void> | string | void;
}

const DATE_TABS: readonly { id: PosHistoryDateRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'thismonth', label: 'This Month' },
  { id: 'thisyear', label: 'This Year' },
  { id: 'custom', label: 'Custom' },
];

const SETUP_CATEGORY_SEARCH_TERMS = [
  'ps4',
  'ps5',
  'pro pc',
  'regular pc',
  '32-inch',
  '50-inch',
  '65-inch',
  '32-',
  '50-',
  '65-',
  'pc-',
  'pro-',
];

export interface ResolvedPosSearchPatch {
  readonly serverFilterPatch: Partial<PosBillHistoryFilter>;
  readonly localSetupQuery: string;
}

export function resolvePosHistorySearchQuery(rawInput: string): ResolvedPosSearchPatch {
  const clean = rawInput.trim();
  if (!clean) {
    return {
      serverFilterPatch: { customerQuery: '', billNumber: '', setupId: 'ALL', setupQuery: '', limit: 50, page: 1 },
      localSetupQuery: '',
    };
  }

  const lower = clean.toLowerCase();
  const normalizedToken = lower.replace(/\s+/g, '-');
  const exactSetup = POS_SETUPS.find(
    (s) =>
      s.code.toLowerCase() === lower
      || s.id.toLowerCase() === lower
      || s.code.toLowerCase() === normalizedToken
      || s.name.toLowerCase() === lower,
  );
  if (exactSetup) {
    return {
      serverFilterPatch: { setupId: exactSetup.id, setupQuery: '', customerQuery: '', billNumber: '', limit: 50, page: 1 },
      localSetupQuery: '',
    };
  }

  const looksLikeSetupCategory = SETUP_CATEGORY_SEARCH_TERMS.some((term) => lower.includes(term));
  if (looksLikeSetupCategory) {
    return {
      serverFilterPatch: { setupId: 'ALL', setupQuery: lower, customerQuery: '', billNumber: '', limit: 50, page: 1 },
      localSetupQuery: '',
    };
  }

  return {
    serverFilterPatch: { customerQuery: clean, billNumber: '', setupId: 'ALL', setupQuery: '', limit: 50, page: 1 },
    localSetupQuery: '',
  };
}

export function filterVisibleHistoryBillsBySetupQuery(
  bills: readonly PosBill[],
  localSetupQuery: string,
): PosBill[] {
  const q = localSetupQuery.trim().toLowerCase();
  if (!q) return [...bills];
  return bills.filter(
    (bill) =>
      bill.items.some(
        (item) =>
          item.setupNameSnapshot.toLowerCase().includes(q)
          || item.setupCodeSnapshot.toLowerCase().includes(q)
          || item.categoryLabelSnapshot.toLowerCase().includes(q)
          || (item.productSku ?? '').toLowerCase().includes(q)
          || (item.durationMinutes ? formatPosGamingDurationLabel(item.durationMinutes).toLowerCase().includes(q) : false),
      )
      || (bill.foodItems ?? []).some(
        (food) =>
          food.foodNameSnapshot.toLowerCase().includes(q)
          || food.categoryLabelSnapshot.toLowerCase().includes(q),
      )
      || (bill.memberCode ?? '').toLowerCase().includes(q),
  );
}

function getIstOffsetDateIso(offsetDays: number, nowMs: number = Date.now()): string {
  return getIstTodayIso(nowMs + offsetDays * 86_400_000);
}

export function formatPosHistoryFilterPeriodLabel(filter: PosBillHistoryFilter): string {
  const todayIso = getIstTodayIso();
  if (filter.businessDate) {
    return formatIstReportDate(filter.businessDate);
  }
  const range = filter.dateRange ?? 'today';
  if (range === 'today') return `Today · ${formatIstReportDate(todayIso)}`;
  if (range === 'yesterday') return `Yesterday · ${formatIstReportDate(getIstOffsetDateIso(-1))}`;
  if (range === 'last7days') {
    return `${formatIstReportDate(getIstOffsetDateIso(-6))} to ${formatIstReportDate(todayIso)}`;
  }
  if (range === 'thismonth') {
    return `${formatIstReportDate(`${todayIso.slice(0, 7)}-01`)} to ${formatIstReportDate(todayIso)}`;
  }
  if (range === 'thisyear') {
    return `${formatIstReportDate(`${todayIso.slice(0, 4)}-01-01`)} to ${formatIstReportDate(todayIso)}`;
  }
  if (range === 'custom') {
    if (filter.startDate && filter.endDate) {
      return filter.startDate === filter.endDate
        ? formatIstReportDate(filter.startDate)
        : `${formatIstReportDate(filter.startDate)} to ${formatIstReportDate(filter.endDate)}`;
    }
    if (filter.startDate) return `From ${formatIstReportDate(filter.startDate)}`;
    if (filter.endDate) return `Up to ${formatIstReportDate(filter.endDate)}`;
    return 'Select Custom Dates';
  }
  return 'All Recorded Dates';
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

function buildSmoothSplinePath(coords: readonly { x: number; y: number }[]): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
  let d = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function HeroBreakdownChart({ points }: { readonly points: readonly PosChartPoint[] }) {
  const [activeIndex, setActiveIndex] = useState<number>(Math.max(0, points.length - 1));

  useEffect(() => {
    setActiveIndex(Math.max(0, points.length - 1));
  }, [points.length]);

  if (points.length === 0) {
    return (
      <div className="pos-ab-chart-empty" aria-label="Sales activity chart empty">
        <span>No standalone POS bill activity in this window yet.</span>
      </div>
    );
  }

  const width = 560;
  const height = 104;
  const padX = 14;
  const padTop = 16;
  const padBottom = 16;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const maxVal = Math.max(100, ...points.map((p) => p.totalInr));

  const coords = points.map((point, idx) => {
    const x = points.length === 1 ? width / 2 : padX + (idx / (points.length - 1)) * innerW;
    const ratio = Math.max(0, Math.min(1, point.totalInr / maxVal));
    const y = padTop + (1 - ratio) * innerH;
    return { x, y, point };
  });

  const safeIdx = Math.max(0, Math.min(coords.length - 1, activeIndex));
  const focused = coords[safeIdx];
  const linePath = buildSmoothSplinePath(coords);
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(height - padBottom).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(height - padBottom).toFixed(1)} Z`
      : '';

  return (
    <div className="pos-ab-chart-wrap" aria-label="POS sales visual breakdown">
      <div className="pos-ab-chart-callout">
        <span className="pos-ab-chart-callout-label">{focused.point.label}</span>
        <strong className="pos-ab-chart-callout-value">{formatInr(focused.point.totalInr)}</strong>
        <span className="pos-ab-chart-callout-meta">
          {focused.point.billCount} {focused.point.billCount === 1 ? 'bill' : 'bills'}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="pos-ab-chart-svg"
        role="img"
        aria-label={`POS sales trend across ${points.length} ${points.length === 1 ? 'interval' : 'intervals'}`}
      >
        <defs>
          <linearGradient id="rdPosAllBillsArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#F16B36" stopOpacity="0.42" />
            <stop offset="65%" stopColor="#FFAA65" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#151515" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="rdPosAllBillsStroke" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#FFAA65" />
            <stop offset="55%" stopColor="#F16B36" />
            <stop offset="100%" stopColor="#FFD5B6" />
          </linearGradient>
        </defs>

        <line x1={padX} y1={padTop} x2={width - padX} y2={padTop} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" />
        <line x1={padX} y1={padTop + innerH / 2} x2={width - padX} y2={padTop + innerH / 2} stroke="rgba(255,255,255,0.08)" strokeDasharray="3 4" />
        <line x1={padX} y1={height - padBottom} x2={width - padX} y2={height - padBottom} stroke="rgba(255,255,255,0.12)" />

        {areaPath && <path d={areaPath} fill="url(#rdPosAllBillsArea)" />}
        {coords.length > 1 && (
          <path
            d={linePath}
            fill="none"
            stroke="url(#rdPosAllBillsStroke)"
            strokeWidth="2.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        <line
          x1={focused.x}
          y1={focused.y}
          x2={focused.x}
          y2={height - padBottom}
          stroke="rgba(255, 170, 101, 0.45)"
          strokeWidth="1.25"
          strokeDasharray="2 3"
        />

        {coords.map((c, idx) => {
          const isFocused = idx === safeIdx;
          return (
            <g key={c.point.key} onClick={() => setActiveIndex(idx)} style={{ cursor: 'pointer' }}>
              <circle cx={c.x} cy={c.y} r={isFocused ? 9 : 6} fill="transparent" />
              {isFocused && (
                <circle cx={c.x} cy={c.y} r="7.5" fill="rgba(241, 107, 54, 0.28)" />
              )}
              <circle
                cx={c.x}
                cy={c.y}
                r={isFocused ? 4.2 : 2.6}
                fill={isFocused ? '#FFFFFF' : '#FFAA65'}
                stroke={isFocused ? '#F16B36' : 'none'}
                strokeWidth={isFocused ? 2.2 : 0}
              />
            </g>
          );
        })}
      </svg>

      <div className="pos-ab-chart-axis">
        {points.slice(0, 7).map((pt, idx) => (
          <button
            key={pt.key}
            type="button"
            className={`pos-ab-chart-tick ${idx === safeIdx ? 'is-active' : ''}`}
            onClick={() => setActiveIndex(idx)}
          >
            {pt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PosHistoryTable({
  bills,
  summary,
  loading,
  filter,
  page,
  totalCount,
  totalPages,
  onChangeFilter,
  onSelectBill,
  onStaleBillNotFound,
  onDirectPrintBill,
}: PosHistoryTableProps) {
  const [searchInput, setSearchInput] = useState(filter.customerQuery ?? '');
  const [localSetupQuery, setLocalSetupQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<PosBillStatusFilter>('ALL');
  const [printingBillId, setPrintingBillId] = useState<string | null>(null);
  const [printFeedback, setPrintFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!filter.customerQuery && !filter.setupQuery && !localSetupQuery && (filter.setupId ?? 'ALL') === 'ALL') {
      setSearchInput('');
    }
  }, [filter.customerQuery, filter.setupId, filter.setupQuery, localSetupQuery]);

  const visibleBills = useMemo(() => {
    const setupFiltered = filterVisibleHistoryBillsBySetupQuery(bills, localSetupQuery);
    return filterPosBillsByStatus(setupFiltered, statusFilter);
  }, [bills, localSetupQuery, statusFilter]);

  const hasLocalRefinement = Boolean(localSetupQuery.trim()) || statusFilter !== 'ALL';
  const overview = useMemo(
    () => computePosAllBillsOverview(visibleBills, summary, !hasLocalRefinement && Boolean(summary) && totalCount > visibleBills.length),
    [visibleBills, summary, hasLocalRefinement, totalCount],
  );

  // Payment mode chip counts computed strictly from the current bill ledger without double-counting split bills
  const modeCounts = useMemo(() => {
    const baseOverview = computePosAllBillsOverview(visibleBills);
    return {
      all: baseOverview.totalBills,
      cash: baseOverview.fullCashCount,
      upi: baseOverview.fullUpiCount,
      wallet: baseOverview.fullWalletCount,
      split: baseOverview.splitCount,
    };
  }, [visibleBills]);

  const chartSeries = useMemo(() => buildPosAllBillsChartSeries(visibleBills), [visibleBills]);
  const groupedBills = useMemo(() => groupPosBillsByDate(visibleBills), [visibleBills]);
  const periodLabel = useMemo(() => formatPosHistoryFilterPeriodLabel(filter), [filter]);

  const activePaymentMode = filter.paymentMode ?? 'ALL';
  const hasActiveFilters =
    (filter.dateRange ?? 'today') !== 'today'
    || Boolean(filter.businessDate)
    || activePaymentMode !== 'ALL'
    || (filter.setupId ?? 'ALL') !== 'ALL'
    || Boolean(filter.customerQuery?.trim())
    || Boolean(filter.setupQuery?.trim())
    || Boolean(localSetupQuery.trim())
    || statusFilter !== 'ALL';

  const handleSearchSubmit = () => {
    const resolved = resolvePosHistorySearchQuery(searchInput);
    setLocalSetupQuery(resolved.localSetupQuery);
    onChangeFilter(resolved.serverFilterPatch);
  };

  const handleReset = () => {
    setSearchInput('');
    setLocalSetupQuery('');
    setStatusFilter('ALL');
    setPrintFeedback(null);
    onChangeFilter({
      dateRange: 'today',
      businessDate: undefined,
      startDate: undefined,
      endDate: undefined,
      paymentMode: 'ALL',
      paymentMethod: 'ALL',
      setupId: 'ALL',
      setupQuery: '',
      billNumber: '',
      customerQuery: '',
      limit: 50,
      page: 1,
    });
  };

  const handleDirectPrint = async (bill: PosBill) => {
    if (printingBillId) return;
    setPrintingBillId(bill.id);
    setPrintFeedback(null);
    try {
      if (onDirectPrintBill) {
        const customMessage = await onDirectPrintBill(bill);
        setPrintFeedback({
          type: 'success',
          text: customMessage || `58mm thermal receipt ready for ${bill.billNumber}.`,
        });
        return;
      }

      let targetBill = bill;
      try {
        targetBill = await fetchPosBillDetails(bill.id);
      } catch (err) {
        if (err instanceof PosApiError && err.code === 'NOT_FOUND') {
          onStaleBillNotFound?.();
          throw err;
        }
        // Fallback to current bill snapshot if detail endpoint is momentarily unavailable
      }

      const formatted = formatPosBillReceipt(targetBill, { isReprint: false });
      const printedDirect = await printerService.printPosBillTicket(
        formatted.title,
        formatted.html,
        [...formatted.lines],
      );
      if (printedDirect) {
        setPrintFeedback({
          type: 'success',
          text: `Printed 58mm receipt for ${targetBill.billNumber} on thermal printer.`,
        });
      } else {
        const directErr = printerService.getLastError();
        setPrintFeedback({
          type: 'success',
          text: directErr
            ? `${directErr} Opened 58mm print dialog for ${targetBill.billNumber}.`
            : `Opened 58mm print dialog for ${targetBill.billNumber}.`,
        });
      }
    } catch (err) {
      setPrintFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `Unable to print receipt for ${bill.billNumber}.`,
      });
    } finally {
      setPrintingBillId(null);
    }
  };

  const paymentChips: readonly { id: PosPaymentMode | 'ALL'; label: string; count?: number }[] = [
    { id: 'ALL', label: 'All', count: activePaymentMode === 'ALL' ? modeCounts.all : undefined },
    { id: 'FULL_CASH', label: 'Cash', count: activePaymentMode === 'ALL' || activePaymentMode === 'FULL_CASH' ? modeCounts.cash : undefined },
    { id: 'FULL_UPI', label: 'UPI', count: activePaymentMode === 'ALL' || activePaymentMode === 'FULL_UPI' ? modeCounts.upi : undefined },
    { id: 'FULL_WALLET', label: 'Wallet', count: activePaymentMode === 'ALL' || activePaymentMode === 'FULL_WALLET' ? modeCounts.wallet : undefined },
    { id: 'PARTIAL_CASH_UPI', label: 'Split Payment', count: activePaymentMode === 'ALL' || activePaymentMode === 'PARTIAL_CASH_UPI' ? modeCounts.split : undefined },
    { id: 'PARTIAL_WALLET', label: 'Wallet + Split' },
  ];

  return (
    <div className="pos-ab-root" data-testid="pos-all-bills-screen">
      {/* Financial Overview: Charcoal Hero (Reference 1) + Clean White Cash/UPI Cards (Reference 2) */}
      <section className="pos-ab-overview-grid" aria-label="POS sales overview">
        <div className="pos-ab-hero-card">
          <div className="pos-ab-hero-top">
            <div className="pos-ab-hero-eyebrow-row">
              <span className="pos-ab-hero-kicker">STANDALONE POS SALES</span>
              <span className="pos-ab-hero-period">{periodLabel}</span>
            </div>
            <div className="pos-ab-hero-count-pill" data-testid="pos-ab-total-bills-count">
              <ReceiptText size={13} />
              <span>
                {overview.totalBills} {overview.totalBills === 1 ? 'Bill' : 'Bills'}
              </span>
            </div>
          </div>

          <div className="pos-ab-hero-figure-row">
            <div>
              <strong className="pos-ab-hero-amount" data-testid="pos-ab-total-sales">
                {formatInr(overview.totalSalesInr)}
              </strong>
              <div className="pos-ab-hero-submeta">
                <span>Avg {formatInr(overview.averageBillInr)} / bill</span>
                <span aria-hidden="true">·</span>
                <span>
                  {overview.cashSharePct}% Cash / {overview.upiSharePct}% UPI
                  {overview.totalWalletInr > 0 && ` · Wallet ${formatInr(overview.totalWalletInr)}`}
                </span>
              </div>
            </div>
          </div>

          {(() => {
            const receivedDenom = Math.max(
              1,
              overview.totalCashInr + overview.totalUpiInr + overview.totalWalletInr,
            );
            const walletBarPct =
              overview.totalWalletInr > 0
                ? Math.round((overview.totalWalletInr / receivedDenom) * 100)
                : 0;
            const cashBarPct =
              overview.totalSalesInr > 0
                ? Math.round((overview.totalCashInr / receivedDenom) * 100)
                : 0;
            const upiBarPct =
              overview.totalSalesInr > 0
                ? Math.max(0, 100 - cashBarPct - walletBarPct)
                : 0;
            return (
              <div
                className="pos-ab-split-bar"
                aria-label={`Cash ${cashBarPct} percent, UPI ${upiBarPct} percent${walletBarPct > 0 ? `, Wallet ${walletBarPct} percent` : ''}`}
              >
                {walletBarPct > 0 && (
                  <div className="pos-ab-split-bar-wallet" style={{ width: `${walletBarPct}%` }} />
                )}
                <div className="pos-ab-split-bar-cash" style={{ width: `${cashBarPct}%` }} />
                <div className="pos-ab-split-bar-upi" style={{ width: `${upiBarPct}%` }} />
              </div>
            );
          })()}

          <HeroBreakdownChart points={chartSeries} />
        </div>

        <div className="pos-ab-wallet-stack">
          <article className="pos-ab-wallet-card is-cash" data-testid="pos-ab-cash-card">
            <div className="pos-ab-wallet-head">
              <span className="pos-ab-wallet-icon is-cash" aria-hidden="true">
                <Banknote size={18} />
              </span>
              <div className="pos-ab-wallet-meta">
                <span className="pos-ab-wallet-label">Cash Received</span>
                <span className="pos-ab-wallet-share">{overview.cashSharePct}% of Cash/UPI</span>
              </div>
            </div>
            <strong className="pos-ab-wallet-amount">{formatInr(overview.totalCashInr)}</strong>
            <div className="pos-ab-wallet-foot">
              <span>{modeCounts.cash} Cash</span>
              {modeCounts.split > 0 && <span>+ {modeCounts.split} Split</span>}
            </div>
          </article>

          <article className="pos-ab-wallet-card is-upi" data-testid="pos-ab-upi-card">
            <div className="pos-ab-wallet-head">
              <span className="pos-ab-wallet-icon is-upi" aria-hidden="true">
                <Smartphone size={18} />
              </span>
              <div className="pos-ab-wallet-meta">
                <span className="pos-ab-wallet-label">UPI Received</span>
                <span className="pos-ab-wallet-share">{overview.upiSharePct}% of Cash/UPI</span>
              </div>
            </div>
            <strong className="pos-ab-wallet-amount">{formatInr(overview.totalUpiInr)}</strong>
            <div className="pos-ab-wallet-foot">
              <span>{modeCounts.upi} UPI</span>
              {modeCounts.split > 0 && <span>+ {modeCounts.split} Split</span>}
            </div>
          </article>

          {(overview.totalWalletInr > 0 || modeCounts.wallet > 0) && (
            <article className="pos-ab-wallet-card is-wallet" data-testid="pos-ab-wallet-card">
              <div className="pos-ab-wallet-head">
                <span className="pos-ab-wallet-icon is-wallet" aria-hidden="true">
                  <Wallet size={18} />
                </span>
                <div className="pos-ab-wallet-meta">
                  <span className="pos-ab-wallet-label">Wallet Debited</span>
                  <span className="pos-ab-wallet-share">Digital Wallet POS</span>
                </div>
              </div>
              <strong className="pos-ab-wallet-amount">{formatInr(overview.totalWalletInr)}</strong>
              <div className="pos-ab-wallet-foot">
                <span>{modeCounts.wallet} Wallet</span>
                {modeCounts.split > 0 && <span>+ Split</span>}
              </div>
            </article>
          )}
        </div>
      </section>

      {/* Compact Working Filters Panel */}
      <section className="pos-ab-filters-card" aria-label="Filter POS bills">
        <div className="pos-ab-filter-top-row">
          <div className="pos-ab-date-chips" role="group" aria-label="Date range">
            {DATE_TABS.map((tab) => {
              const isSelected = (filter.dateRange ?? 'today') === tab.id && !filter.businessDate;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`pos-ab-chip ${isSelected ? 'is-active' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() =>
                    onChangeFilter({
                      dateRange: tab.id,
                      businessDate: undefined,
                      startDate: tab.id === 'custom' ? (filter.startDate ?? getIstTodayIso()) : undefined,
                      endDate: tab.id === 'custom' ? (filter.endDate ?? getIstTodayIso()) : undefined,
                      page: 1,
                    })
                  }
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {hasActiveFilters && (
            <button type="button" className="pos-ab-reset-btn" onClick={handleReset}>
              <RotateCcw size={13} />
              <span>Reset</span>
            </button>
          )}
        </div>

        {(filter.dateRange === 'custom' || Boolean(filter.businessDate)) && (
          <div className="pos-ab-custom-dates">
            <input
              type="date"
              className="pos-ab-date-input"
              value={filter.businessDate ?? filter.startDate ?? ''}
              max={filter.endDate ?? undefined}
              onChange={(e) =>
                onChangeFilter({
                  dateRange: 'custom',
                  businessDate: undefined,
                  startDate: e.target.value || undefined,
                  page: 1,
                })
              }
              aria-label="Custom start date"
            />
            <span className="pos-ab-date-sep">to</span>
            <input
              type="date"
              className="pos-ab-date-input"
              value={filter.businessDate ?? filter.endDate ?? ''}
              min={filter.startDate ?? undefined}
              onChange={(e) =>
                onChangeFilter({
                  dateRange: 'custom',
                  businessDate: undefined,
                  endDate: e.target.value || undefined,
                  page: 1,
                })
              }
              aria-label="Custom end date"
            />
            {filter.startDate && filter.endDate && filter.startDate > filter.endDate && (
              <span className="pos-ab-date-error">Start date cannot be after end date.</span>
            )}
          </div>
        )}

        <div className="pos-ab-mode-row" role="group" aria-label="Payment mode filter">
          {paymentChips.map((chip) => {
            const isSelected = activePaymentMode === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                className={`pos-ab-mode-chip ${isSelected ? 'is-active' : ''}`}
                aria-pressed={isSelected}
                onClick={() =>
                  onChangeFilter({
                    paymentMode: chip.id,
                    paymentMethod: 'ALL',
                    page: 1,
                  })
                }
              >
                <span>{chip.label}</span>
                {chip.count !== undefined && (
                  <span className="pos-ab-mode-count">{chip.count}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="pos-ab-search-row">
          <div className="pos-ab-search-box">
            <Search size={15} className="pos-ab-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="pos-ab-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchSubmit();
              }}
              aria-label="Search POS bills by bill ID, customer, mobile, or setup"
              placeholder="Search RD-00001, customer, mobile, or setup..."
            />
            {searchInput && (
              <button
                type="button"
                className="pos-ab-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearchInput('');
                  setLocalSetupQuery('');
                  onChangeFilter({ customerQuery: '', billNumber: '', setupQuery: '', page: 1 });
                }}
              >
                <X size={13} />
              </button>
            )}
            <button type="button" className="pos-ab-search-go" onClick={handleSearchSubmit}>
              Search
            </button>
          </div>

          <select
            className="pos-ab-select"
            aria-label="Filter by bill status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as PosBillStatusFilter)}
          >
            <option value="ALL">Status: All</option>
            <option value="PAID">Paid ({overview.paidCount})</option>
          </select>

          <select
            className="pos-ab-select"
            aria-label="Filter by gaming setup"
            value={filter.setupId ?? 'ALL'}
            onChange={(e) => {
              setLocalSetupQuery('');
              setSearchInput('');
              onChangeFilter({ setupId: e.target.value, setupQuery: '', customerQuery: '', limit: 50, page: 1 });
            }}
          >
            <option value="ALL">Setup: All 16</option>
            {POS_SETUPS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} ({s.categoryLabel})
              </option>
            ))}
          </select>
        </div>
      </section>

      {printFeedback && (
        <div
          className={`pos-ab-toast ${printFeedback.type === 'error' ? 'is-error' : 'is-success'}`}
          role={printFeedback.type === 'error' ? 'alert' : 'status'}
          data-testid="pos-ab-print-feedback"
        >
          <span>{printFeedback.text}</span>
          <button
            type="button"
            className="pos-ab-toast-close"
            onClick={() => setPrintFeedback(null)}
            aria-label="Dismiss print notification"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Date-Grouped Transaction Cards List */}
      <section className="pos-ab-list-section" aria-label="Standalone POS bills list">
        {loading ? (
          <div className="pos-ab-empty-card" role="status">
            <div className="pos-ab-empty-title">Loading POS bills…</div>
            <p className="pos-ab-empty-sub">Fetching standalone counter receipts for {periodLabel}.</p>
          </div>
        ) : groupedBills.length === 0 ? (
          <div className="pos-ab-empty-card" data-testid="pos-ab-empty-state">
            <div className="pos-ab-empty-icon" aria-hidden="true">
              <ReceiptText size={24} />
            </div>
            <div className="pos-ab-empty-title">No POS bills found</div>
            <p className="pos-ab-empty-sub">
              No standalone POS bills match {periodLabel} with your current filters.
            </p>
            {hasActiveFilters && (
              <button type="button" className="btn btn-secondary compact" onClick={handleReset}>
                <RotateCcw size={13} />
                <span>Reset Filters</span>
              </button>
            )}
          </div>
        ) : (
          <div className="pos-ab-groups">
            {groupedBills.map((group) => (
              <div key={group.businessDate} className="pos-ab-date-group">
                <div className="pos-ab-date-group-head">
                  <h2 className="pos-ab-date-group-title">{group.label}</h2>
                  <span className="pos-ab-date-group-total">
                    {group.billCount} {group.billCount === 1 ? 'bill' : 'bills'} · {formatInr(group.totalInr)}
                  </span>
                </div>

                <div className="pos-ab-cards-stack">
                  {group.bills.map((bill) => {
                    const mode = classifyPosBillPaymentMode(bill);
                    const itemsInfo = getPosBillItemsBreakdown(bill);
                    const customerDisplay = formatPosBillCustomerDisplay(bill);
                    const isPrinting = printingBillId === bill.id;
                    const walletAmt = bill.walletAmountInr ?? 0;
                    const modeTone =
                      mode === 'FULL_CASH'
                        ? 'is-cash'
                        : mode === 'FULL_UPI'
                          ? 'is-upi'
                          : mode === 'FULL_WALLET'
                            ? 'is-wallet'
                            : 'is-split';

                    return (
                      <article
                        key={bill.id}
                        className="pos-ab-bill-card"
                        data-testid={`pos-bill-card-${bill.billNumber}`}
                      >
                        <div className="pos-ab-bill-main">
                          <div className={`pos-ab-bill-icon ${modeTone}`} aria-hidden="true">
                            {mode === 'FULL_CASH' ? (
                              <Banknote size={18} />
                            ) : mode === 'FULL_UPI' ? (
                              <Smartphone size={18} />
                            ) : mode === 'FULL_WALLET' ? (
                              <Wallet size={18} />
                            ) : (
                              <Split size={18} />
                            )}
                          </div>

                          <div className="pos-ab-bill-info">
                            <div className="pos-ab-bill-id-row">
                              <span className="pos-ab-bill-number">{bill.billNumber}</span>
                              {bill.correctionCount > 0 && (
                                <span className="pos-ab-bill-version">v{bill.version}</span>
                              )}
                              <span className={`pos-ab-mode-badge ${modeTone}`}>
                                {formatPosPaymentModeLabel(mode)}
                              </span>
                              {bill.memberCode && (
                                <span className="rd-record-member-badge">{bill.memberCode}</span>
                              )}
                            </div>

                            <div className="pos-ab-bill-customer-row">
                              <strong className="pos-ab-bill-customer">{customerDisplay}</strong>
                              <span className="pos-ab-bill-time">{formatPosBillTimeIst(bill.createdAtIso)}</span>
                            </div>

                            <p className="pos-ab-bill-items-line">
                              <strong>
                                {itemsInfo.totalItemCount} {itemsInfo.totalItemCount === 1 ? 'item' : 'items'}
                              </strong>
                              {' · '}
                              <span>{itemsInfo.combinedSummary}</span>
                            </p>
                          </div>

                          <div className="pos-ab-bill-amount-col">
                            <strong className="pos-ab-bill-amount">{formatInr(bill.totalAmountInr)}</strong>
                            <span className="pos-ab-status-badge is-paid">
                              {formatPosPaymentStatusLabel(bill.paymentStatus)}
                            </span>
                            {(mode === 'PARTIAL_CASH_UPI' || mode === 'PARTIAL_WALLET') && (
                              <span className="pos-ab-bill-split-sub">
                                {walletAmt > 0 ? `Wallet ${formatInr(walletAmt)} · ` : ''}
                                Cash {formatInr(bill.cashAmountInr)} · UPI {formatInr(bill.upiAmountInr)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="pos-ab-bill-actions">
                          <button
                            type="button"
                            className="pos-ab-view-btn"
                            onClick={() => onSelectBill(bill)}
                            aria-label={`View details for ${bill.billNumber}`}
                          >
                            <span>View Details</span>
                            <ArrowRight size={14} />
                          </button>

                          <button
                            type="button"
                            className="pos-ab-print-btn"
                            disabled={isPrinting}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDirectPrint(bill);
                            }}
                            aria-label={`Print bill ${bill.billNumber}`}
                            title={`Print 58mm receipt for ${bill.billNumber}`}
                          >
                            <Printer size={16} />
                            <span className="pos-ab-print-btn-text">{isPrinting ? 'Printing…' : 'Print'}</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {totalPages > 1 && (
        <div className="pos-ab-pagination" aria-label="POS bills pagination">
          <span className="pos-ab-pagination-meta">
            Showing {visibleBills.length} of {totalCount} standalone POS bills
          </span>
          <div className="pos-ab-pagination-controls">
            <button
              type="button"
              className="btn btn-secondary compact"
              disabled={page <= 1}
              onClick={() => onChangeFilter({ page: Math.max(1, page - 1) })}
            >
              <ChevronLeft size={14} />
              <span>Prev</span>
            </button>
            <span className="pos-ab-pagination-page">
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary compact"
              disabled={page >= totalPages}
              onClick={() => onChangeFilter({ page: Math.min(totalPages, page + 1) })}
            >
              <span>Next</span>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
