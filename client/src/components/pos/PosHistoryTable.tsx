import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Edit3,
  Eye,
  Printer,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  POS_SETUPS,
  type PosBill,
  type PosBillHistoryFilter,
  type PosHistoryDateRange,
  type PosPaymentMethod,
  type PosPaymentMode,
} from '@rd-dashboard/shared';
import { fetchPosBillDetails, PosApiError } from '../../services/posApi.ts';
import { printerService } from '../../services/printerService.ts';
import { formatPosBillReceipt } from '../../utils/posReceiptFormatter.ts';
import { formatIstReportDate, getIstTodayIso } from '../../utils/posReportExporter.ts';

export interface PosHistoryTableProps {
  readonly bills: readonly PosBill[];
  readonly loading: boolean;
  readonly filter: PosBillHistoryFilter;
  readonly page: number;
  readonly totalCount: number;
  readonly totalPages: number;
  readonly onChangeFilter: (next: Partial<PosBillHistoryFilter>) => void;
  readonly onSelectBill: (bill: PosBill) => void;
  readonly onCorrectBill: (bill: PosBill) => void;
  readonly onDeleteBill: (bill: PosBill) => void;
  readonly onStaleBillNotFound?: () => void;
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
  'quick bites',
  'beverages',
  'desserts',
  'maggi',
  'bhel',
  'corn',
  'kulhad',
  'pasta',
  'khakhra',
  'coffee',
  'cupcake',
  'milkshake',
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
          || item.categoryLabelSnapshot.toLowerCase().includes(q),
      )
      || (bill.foodItems ?? []).some(
        (food) =>
          food.foodNameSnapshot.toLowerCase().includes(q)
          || food.categoryLabelSnapshot.toLowerCase().includes(q),
      ),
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

function formatDateTimeWithYear(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function formatPaymentModeBadge(mode: PosPaymentMode): string {
  if (mode === 'FULL_CASH') return 'FULL CASH';
  if (mode === 'FULL_UPI') return 'FULL UPI';
  return 'CASH + UPI';
}

export function PosHistoryTable({
  bills,
  loading,
  filter,
  page,
  totalCount,
  totalPages,
  onChangeFilter,
  onSelectBill,
  onCorrectBill,
  onDeleteBill,
  onStaleBillNotFound,
}: PosHistoryTableProps) {
  const [searchInput, setSearchInput] = useState(filter.customerQuery ?? '');
  const [localSetupQuery, setLocalSetupQuery] = useState('');
  const [reprintingBillId, setReprintingBillId] = useState<string | null>(null);
  const [printMessage, setPrintMessage] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!filter.customerQuery && !filter.setupQuery && !localSetupQuery && filter.setupId === 'ALL') {
      setSearchInput('');
    }
  }, [filter.customerQuery, filter.setupId, filter.setupQuery, localSetupQuery]);

  const visibleBills = useMemo(
    () => filterVisibleHistoryBillsBySetupQuery(bills, localSetupQuery),
    [bills, localSetupQuery],
  );

  const periodLabel = useMemo(
    () => formatPosHistoryFilterPeriodLabel(filter),
    [filter],
  );

  const handleSearchSubmit = () => {
    const resolved = resolvePosHistorySearchQuery(searchInput);
    setLocalSetupQuery(resolved.localSetupQuery);
    onChangeFilter(resolved.serverFilterPatch);
  };

  const handleReset = () => {
    setSearchInput('');
    setLocalSetupQuery('');
    setPrintMessage(null);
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

  const handleReprint = async (billId: string) => {
    if (reprintingBillId) return;
    setReprintingBillId(billId);
    setPrintMessage(null);
    try {
      const fullBill = await fetchPosBillDetails(billId);
      const formatted = formatPosBillReceipt(fullBill, { isReprint: true });
      const printedDirect = await printerService.printPosBillTicket(
        formatted.title,
        formatted.html,
        [...formatted.lines],
      );
      if (printedDirect) {
        setPrintMessage({
          type: 'info',
          text: `Reprint *** REPRINT *** for ${fullBill.billNumber} sent directly to KP206B-UB 58mm printer.`,
        });
      } else {
        const directErr = printerService.getLastError();
        setPrintMessage({
          type: 'info',
          text: directErr
            ? `${directErr} Opened 58mm browser reprint dialog for ${fullBill.billNumber}.`
            : `Opened 58mm browser reprint dialog for ${fullBill.billNumber}.`,
        });
      }
    } catch (err) {
      if (err instanceof PosApiError && err.code === 'NOT_FOUND') {
        onStaleBillNotFound?.();
      }
      setPrintMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to fetch bill snapshot for reprint.',
      });
    } finally {
      setReprintingBillId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <section className="history-filter-bar" aria-label="POS Bills filters" style={{ marginBottom: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
          <div className="filter-pill-group" role="group" aria-label="Date range presets">
            {DATE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`filter-tab-pill ${(filter.dateRange ?? 'today') === tab.id && !filter.businessDate ? 'active' : ''}`}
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
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
            <span className="pos-period-pill" title="Active business date window (Asia/Kolkata)">
              {periodLabel}
            </span>
            <button type="button" className="btn btn-secondary compact" onClick={handleReset}>
              <RotateCcw size={13} />
              <span>Reset Filters</span>
            </button>
          </div>
        </div>

        {(filter.dateRange === 'custom' || Boolean(filter.businessDate)) && (
          <div className="custom-date-inputs" style={{ flexWrap: 'wrap' }}>
            <input
              type="date"
              className="filter-input-date"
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
            <span style={{ color: 'var(--text-muted)' }}>to</span>
            <input
              type="date"
              className="filter-input-date"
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
              <span style={{ fontSize: '0.76rem', color: 'var(--accent-red)', fontWeight: 700 }}>
                Start date cannot be after end date.
              </span>
            )}
          </div>
        )}

        <div className="pos-filter-row" style={{ width: '100%' }}>
          <div className="filter-search-box" style={{ minWidth: '220px', flex: '1 1 250px' }}>
            <Search size={15} color="var(--text-muted)" />
            <input
              type="text"
              className="filter-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchSubmit();
              }}
              aria-label="Search bills by RD Bill ID, customer name, mobile number, or setup name"
              placeholder="Search RD Bill ID (RD-00001), Customer, Mobile, or Setup (50-A, PS5)"
            />
            <button type="button" className="btn btn-secondary compact" onClick={handleSearchSubmit}>
              Search
            </button>
          </div>

          <select
            className="filter-select"
            aria-label="Filter by payment mode"
            value={filter.paymentMode ?? 'ALL'}
            onChange={(e) => onChangeFilter({ paymentMode: e.target.value as PosPaymentMode | 'ALL', page: 1 })}
          >
            <option value="ALL">Pay Mode: All</option>
            <option value="FULL_CASH">Full Cash</option>
            <option value="FULL_UPI">Full UPI</option>
            <option value="PARTIAL_CASH_UPI">Cash + UPI</option>
          </select>

          <select
            className="filter-select"
            aria-label="Filter by payment method entry"
            value={filter.paymentMethod ?? 'ALL'}
            onChange={(e) => onChangeFilter({ paymentMethod: e.target.value as PosPaymentMethod | 'ALL', page: 1 })}
          >
            <option value="ALL">Method: Cash &amp; UPI</option>
            <option value="CASH">Includes CASH</option>
            <option value="UPI">Includes UPI</option>
          </select>

          <select
            className="filter-select"
            aria-label="Filter by setup"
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

      {printMessage && (
        <div
          className={printMessage.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
          role={printMessage.type === 'error' ? 'alert' : 'status'}
          style={{ marginBottom: 0 }}
        >
          <span>{printMessage.text}</span>
        </div>
      )}

      {/* Desktop & Tablet Data Table */}
      <div className="compact-table-wrapper pos-desktop-bill-table">
        <table className="compact-table">
          <thead>
            <tr>
              <th>RD Bill ID</th>
              <th>Date / Time</th>
              <th>Customer</th>
              <th>Setups / Food</th>
              <th>Total</th>
              <th>Cash</th>
              <th>UPI</th>
              <th>Received</th>
              <th>Mode</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                  Loading POS bills...
                </td>
              </tr>
            ) : visibleBills.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                  No POS bills found for {periodLabel}.
                </td>
              </tr>
            ) : (
              visibleBills.map((bill) => (
                <tr key={bill.id}>
                  <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                    <button
                      type="button"
                      className="pos-link-button"
                      onClick={() => onSelectBill(bill)}
                    >
                      {bill.billNumber}
                    </button>
                    {bill.correctionCount > 0 && (
                      <div style={{ fontSize: '0.67rem', color: 'var(--accent-amber)', marginTop: '0.15rem' }}>
                        {bill.correctionCount} edit{bill.correctionCount === 1 ? '' : 's'} · v{bill.version}
                      </div>
                    )}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', fontSize: '0.78rem' }}>
                    {formatDateTimeWithYear(bill.createdAtIso)}
                  </td>
                  <td>
                    <div style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{bill.customerName}</div>
                    {bill.customerPhone && (
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{bill.customerPhone}</div>
                    )}
                  </td>
                  <td style={{ fontSize: '0.78rem' }}>
                    {(() => {
                      const setupSummary = bill.items
                        .map((item) => {
                          const ext = item.extensionCount > 0 ? `+${item.extensionCount * 30}m` : '';
                          return `${item.setupNameSnapshot} (${item.playerCount}P, ${item.initialHours}h${ext})`;
                        })
                        .join(', ');
                      const foodSummary = (bill.foodItems ?? [])
                        .map((food) => `${food.foodNameSnapshot} ×${food.quantity}`)
                        .join(', ');
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                          {setupSummary && <span>{setupSummary}</span>}
                          {foodSummary && (
                            <span style={{ color: 'var(--accent-cyan)', fontSize: '0.73rem' }}>
                              Food: {foodSummary}
                            </span>
                          )}
                          {!setupSummary && !foodSummary && <span>—</span>}
                        </div>
                      );
                    })()}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, color: 'var(--text-primary)' }}>
                    ₹{bill.totalAmountInr}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-emerald)' }}>
                    ₹{bill.cashAmountInr}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                    ₹{bill.upiAmountInr}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                    ₹{bill.totalReceivedInr}
                  </td>
                  <td>
                    <span className="badge badge-success">{formatPaymentModeBadge(bill.paymentMode)}</span>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div className="pos-row-actions">
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => onSelectBill(bill)}
                        title="View bill details"
                        aria-label={`View details for ${bill.billNumber}`}
                      >
                        <Eye size={13} />
                        <span>View</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => void handleReprint(bill.id)}
                        disabled={reprintingBillId === bill.id}
                        title="Reprint 58mm thermal receipt"
                        aria-label={`Reprint receipt for ${bill.billNumber}`}
                      >
                        <Printer size={13} />
                        <span>{reprintingBillId === bill.id ? '...' : 'Reprint'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        onClick={() => onCorrectBill(bill)}
                        title="Correct setups, hours, or Cash/UPI split"
                        aria-label={`Correct bill ${bill.billNumber}`}
                      >
                        <Edit3 size={13} />
                        <span>Correct</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger compact"
                        onClick={() => onDeleteBill(bill)}
                        title="Permanently delete bill"
                        aria-label={`Delete bill ${bill.billNumber}`}
                      >
                        <Trash2 size={13} />
                        <span>Delete</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Responsive Mobile Cards (<820px) — keeps all 4 actions accessible without overflow */}
      <div className="pos-mobile-bill-list" aria-label="POS bills list (mobile)">
        {loading ? (
          <div className="pos-section-card" style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            Loading POS bills...
          </div>
        ) : visibleBills.length === 0 ? (
          <div className="pos-section-card" style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            No POS bills found for {periodLabel}.
          </div>
        ) : (
          visibleBills.map((bill) => (
            <article key={bill.id} className="pos-bill-card">
              <div className="pos-bill-mobile-head">
                <div>
                  <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                    {bill.billNumber}
                  </strong>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                    {formatDateTimeWithYear(bill.createdAtIso)}
                  </div>
                </div>
                <span className="badge badge-success">{formatPaymentModeBadge(bill.paymentMode)}</span>
              </div>

              <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                {bill.customerName}
                {bill.customerPhone ? ` · ${bill.customerPhone}` : ''}
              </div>

              <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                {[
                  bill.items
                    .map((item) => `${item.setupNameSnapshot} (${item.playerCount}P, ${item.initialHours}h${item.extensionCount > 0 ? `+${item.extensionCount * 30}m` : ''})`)
                    .join(', '),
                  (bill.foodItems ?? []).length > 0
                    ? `Food: ${(bill.foodItems ?? []).map((f) => `${f.foodNameSnapshot} ×${f.quantity}`).join(', ')}`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>

              <div className="pos-payment-split-preview" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                <div>
                  <span style={{ display: 'block', fontSize: '0.65rem', color: 'var(--text-muted)' }}>TOTAL</span>
                  <strong style={{ color: 'var(--text-primary)' }}>₹{bill.totalAmountInr}</strong>
                </div>
                <div>
                  <span style={{ display: 'block', fontSize: '0.65rem', color: 'var(--text-muted)' }}>CASH</span>
                  <strong style={{ color: 'var(--accent-emerald)' }}>₹{bill.cashAmountInr}</strong>
                </div>
                <div>
                  <span style={{ display: 'block', fontSize: '0.65rem', color: 'var(--text-muted)' }}>UPI</span>
                  <strong style={{ color: 'var(--accent-cyan)' }}>₹{bill.upiAmountInr}</strong>
                </div>
              </div>

              <div className="pos-mobile-bill-actions">
                <button type="button" className="btn btn-secondary compact" onClick={() => onSelectBill(bill)}>
                  <Eye size={13} />
                  <span>View</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  disabled={reprintingBillId === bill.id}
                  onClick={() => void handleReprint(bill.id)}
                >
                  <Printer size={13} />
                  <span>{reprintingBillId === bill.id ? '...' : 'Reprint'}</span>
                </button>
                <button type="button" className="btn btn-secondary compact" onClick={() => onCorrectBill(bill)}>
                  <Edit3 size={13} />
                  <span>Correct</span>
                </button>
                <button type="button" className="btn btn-danger compact" onClick={() => onDeleteBill(bill)}>
                  <Trash2 size={13} />
                  <span>Delete</span>
                </button>
              </div>
            </article>
          ))
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.5rem' }}>
        <span>Showing {visibleBills.length} of {totalCount} bills</span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
          <button
            type="button"
            className="btn btn-secondary compact"
            disabled={page <= 1}
            onClick={() => onChangeFilter({ page: Math.max(1, page - 1) })}
          >
            <ChevronLeft size={14} />
            <span>Prev</span>
          </button>
          <span style={{ fontFamily: 'var(--font-mono)' }}>Page {page} / {totalPages}</span>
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
    </div>
  );
}
