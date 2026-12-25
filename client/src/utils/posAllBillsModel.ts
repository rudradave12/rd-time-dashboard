import type { PosBill, PosBillSummary, PosPaymentMode } from '@rd-dashboard/shared';
import {
  formatPosGamingDurationCompact,
  formatPosGamingPlayerLabel,
  isQuantitySkuBillItem,
  resolvePosBillItemDisplayLabel,
} from './posGamingProducts.ts';

export type PosBillStatusFilter = 'ALL' | 'PAID';

export interface PosAllBillsOverview {
  readonly totalBills: number;
  readonly paidCount: number;
  readonly fullCashCount: number;
  readonly fullUpiCount: number;
  readonly fullWalletCount: number;
  readonly splitCount: number;
  readonly totalSalesInr: number;
  readonly totalCashInr: number;
  readonly totalUpiInr: number;
  readonly totalWalletInr: number;
  readonly totalReceivedInr: number;
  readonly totalOutstandingInr: number;
  readonly cashSharePct: number;
  readonly upiSharePct: number;
  readonly averageBillInr: number;
}

export interface PosChartPoint {
  readonly key: string;
  readonly label: string;
  readonly totalInr: number;
  readonly cashInr: number;
  readonly upiInr: number;
  readonly billCount: number;
}

export interface PosBillDateGroup {
  readonly businessDate: string;
  readonly label: string;
  readonly totalInr: number;
  readonly billCount: number;
  readonly bills: readonly PosBill[];
}

export interface PosBillItemsBreakdown {
  readonly setupLineCount: number;
  readonly foodQuantityCount: number;
  readonly totalItemCount: number;
  readonly setupSummary: string;
  readonly foodSummary: string;
  readonly combinedSummary: string;
}

const IST_TIME_ZONE = 'Asia/Kolkata';

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export function getIstDateIsoFromMs(ms: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const read = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${read('year')}-${read('month')}-${read('day')}`;
}

export function formatShortIstDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [, monthStr, dayStr] = isoDate.split('-');
  const monthIdx = Math.max(0, Math.min(11, Number(monthStr) - 1));
  return `${Number(dayStr)} ${MONTHS_SHORT[monthIdx]}`;
}

export function formatFullIstDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [yearStr, monthStr, dayStr] = isoDate.split('-');
  const monthIdx = Math.max(0, Math.min(11, Number(monthStr) - 1));
  return `${Number(dayStr)} ${MONTHS_SHORT[monthIdx]} ${yearStr}`;
}

export function formatPosBillDateTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatPosBillTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: IST_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatPosBillCustomerDisplay(bill: Pick<PosBill, 'customerName'>): string {
  const clean = (bill.customerName ?? '').trim();
  if (!clean || clean.toLowerCase() === 'walk-in customer' || clean.toLowerCase() === 'walk-in') {
    return 'Walk-in';
  }
  return clean;
}

export function formatPosPaymentModeLabel(mode: PosPaymentMode): string {
  if (mode === 'FULL_CASH') return 'Cash';
  if (mode === 'FULL_UPI') return 'UPI';
  if (mode === 'FULL_WALLET') return 'Wallet';
  if (mode === 'PARTIAL_WALLET') return 'Wallet + Split';
  return 'Split (Cash + UPI)';
}

export function formatPosPaymentStatusLabel(status: PosBill['paymentStatus'] | string): string {
  const normalized = String(status ?? 'PAID').trim().toUpperCase();
  if (normalized === 'PAID') return 'Paid';
  if (normalized === 'PARTIAL') return 'Partial';
  if (normalized === 'PENDING' || normalized === 'UNPAID') return 'Pending';
  return normalized.charAt(0) + normalized.slice(1).toLowerCase();
}

export function formatPosDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

export function getPosBillItemsBreakdown(bill: PosBill): PosBillItemsBreakdown {
  const setupLineCount = bill.items.reduce(
    (sum, item) => sum + Math.max(1, Math.trunc(item.quantity ?? 1)),
    0,
  );
  const foodItems = bill.foodItems ?? [];
  const foodQuantityCount = foodItems.reduce((sum, item) => sum + Math.max(1, item.quantity), 0);
  const totalItemCount = setupLineCount + foodQuantityCount;

  const setupSummary = bill.items
    .map((item) => {
      if (isQuantitySkuBillItem(item)) {
        const qty = Math.max(1, Math.trunc(item.quantity ?? 1));
        const dur = formatPosGamingDurationCompact(item.durationMinutes ?? item.initialDurationMinutes);
        const player = formatPosGamingPlayerLabel(item.playerCount);
        return `${resolvePosBillItemDisplayLabel(item)} · ${dur} · ${player} ×${qty}`;
      }
      const ext = item.extensionCount > 0 ? `+${item.extensionCount * 30}m` : '';
      return `${item.setupNameSnapshot} (${item.playerCount}P · ${item.initialHours}h${ext})`;
    })
    .join(', ');

  const foodSummary = foodItems
    .map((food) => `${food.foodNameSnapshot} ×${food.quantity}`)
    .join(', ');

  const parts: string[] = [];
  if (setupSummary) parts.push(setupSummary);
  if (foodSummary) parts.push(foodSummary);

  return {
    setupLineCount,
    foodQuantityCount,
    totalItemCount,
    setupSummary,
    foodSummary,
    combinedSummary: parts.join(' · ') || 'Counter bill',
  };
}

/**
 * Classifies a standalone POS bill's payment mode strictly once so Split Payment bills
 * are never double-counted into Cash or UPI bill counts.
 */
export function classifyPosBillPaymentMode(
  bill: Pick<PosBill, 'paymentMode' | 'cashAmountInr' | 'upiAmountInr' | 'walletAmountInr'>,
): PosPaymentMode {
  const wallet = bill.walletAmountInr ?? 0;
  if (bill.paymentMode === 'FULL_WALLET') return 'FULL_WALLET';
  if (bill.paymentMode === 'PARTIAL_WALLET') return 'PARTIAL_WALLET';
  if (bill.paymentMode === 'PARTIAL_CASH_UPI') return 'PARTIAL_CASH_UPI';
  if (bill.paymentMode === 'FULL_CASH') return 'FULL_CASH';
  if (bill.paymentMode === 'FULL_UPI') return 'FULL_UPI';
  if (wallet > 0 && bill.cashAmountInr === 0 && bill.upiAmountInr === 0) return 'FULL_WALLET';
  if (wallet > 0) return 'PARTIAL_WALLET';
  if (bill.cashAmountInr > 0 && bill.upiAmountInr > 0) return 'PARTIAL_CASH_UPI';
  if (bill.cashAmountInr > 0) return 'FULL_CASH';
  return 'FULL_UPI';
}

export function computePosAllBillsOverview(
  bills: readonly PosBill[],
  serverSummary?: PosBillSummary | null,
  useServerTotals: boolean = false,
): PosAllBillsOverview {
  let fullCashCount = 0;
  let fullUpiCount = 0;
  let fullWalletCount = 0;
  let splitCount = 0;
  let paidCount = 0;
  let sumSales = 0;
  let sumCash = 0;
  let sumUpi = 0;
  let sumWallet = 0;
  let sumReceived = 0;

  for (const bill of bills) {
    const mode = classifyPosBillPaymentMode(bill);
    if (mode === 'FULL_CASH') fullCashCount += 1;
    else if (mode === 'FULL_UPI') fullUpiCount += 1;
    else if (mode === 'FULL_WALLET') fullWalletCount += 1;
    else splitCount += 1;

    if (String(bill.paymentStatus ?? 'PAID').toUpperCase() === 'PAID') {
      paidCount += 1;
    }

    const walletPortion = bill.walletAmountInr ?? 0;
    sumSales += bill.totalAmountInr;
    sumCash += bill.cashAmountInr;
    sumUpi += bill.upiAmountInr;
    sumWallet += walletPortion;
    sumReceived += bill.totalReceivedInr ?? (bill.cashAmountInr + bill.upiAmountInr + walletPortion);
  }

  const totalBills = useServerTotals && serverSummary ? serverSummary.totalBills : bills.length;
  const totalSalesInr = useServerTotals && serverSummary ? serverSummary.totalBilledInr : sumSales;
  const totalCashInr = useServerTotals && serverSummary ? serverSummary.totalCashInr : sumCash;
  const totalUpiInr = useServerTotals && serverSummary ? serverSummary.totalUpiInr : sumUpi;
  const totalWalletInr = useServerTotals && serverSummary ? (serverSummary.totalWalletInr ?? sumWallet) : sumWallet;
  const totalReceivedInr = useServerTotals && serverSummary ? serverSummary.totalReceivedInr : sumReceived;
  const totalOutstandingInr = Math.max(0, totalSalesInr - totalReceivedInr);

  const splitDenominator = totalCashInr + totalUpiInr;
  const cashSharePct = splitDenominator > 0 ? Math.round((totalCashInr / splitDenominator) * 100) : 0;
  const upiSharePct = splitDenominator > 0 ? 100 - cashSharePct : 0;
  const averageBillInr = totalBills > 0 ? Math.round(totalSalesInr / totalBills) : 0;

  return {
    totalBills,
    paidCount: useServerTotals && serverSummary && bills.length === 0 ? serverSummary.totalBills : paidCount,
    fullCashCount,
    fullUpiCount,
    fullWalletCount,
    splitCount,
    totalSalesInr,
    totalCashInr,
    totalUpiInr,
    totalWalletInr,
    totalReceivedInr,
    totalOutstandingInr,
    cashSharePct,
    upiSharePct,
    averageBillInr,
  };
}

function getIstHourFromIso(iso: string): number {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 0;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: IST_TIME_ZONE,
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const raw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  return raw === 24 ? 0 : Math.max(0, Math.min(23, raw));
}

function formatHourShort(hour24: number): string {
  const normalized = ((hour24 % 24) + 24) % 24;
  if (normalized === 0) return '12 AM';
  if (normalized === 12) return '12 PM';
  return normalized < 12 ? `${normalized} AM` : `${normalized - 12} PM`;
}

/**
 * Builds a truthful visual breakdown series strictly from actual standalone POS bills.
 * Uses daily points when bills span multiple business dates, or real IST hourly points
 * when inspecting a single day. Returns [] when there are no bills.
 */
export function buildPosAllBillsChartSeries(bills: readonly PosBill[]): PosChartPoint[] {
  if (bills.length === 0) return [];

  const uniqueDates = Array.from(new Set(bills.map((b) => b.businessDate).filter(Boolean))).sort();

  if (uniqueDates.length > 1) {
    const byDate = new Map<string, { total: number; cash: number; upi: number; count: number }>();
    for (const dateKey of uniqueDates) {
      byDate.set(dateKey, { total: 0, cash: 0, upi: 0, count: 0 });
    }
    for (const bill of bills) {
      const bucket = byDate.get(bill.businessDate);
      if (!bucket) continue;
      bucket.total += bill.totalAmountInr;
      bucket.cash += bill.cashAmountInr;
      bucket.upi += bill.upiAmountInr;
      bucket.count += 1;
    }
    return uniqueDates.map((dateKey) => {
      const bucket = byDate.get(dateKey)!;
      return {
        key: dateKey,
        label: formatShortIstDate(dateKey),
        totalInr: bucket.total,
        cashInr: bucket.cash,
        upiInr: bucket.upi,
        billCount: bucket.count,
      };
    });
  }

  // Single business date: group by real IST hour buckets
  const byHour = new Map<number, { total: number; cash: number; upi: number; count: number }>();
  for (const bill of bills) {
    const hr = getIstHourFromIso(bill.createdAtIso);
    const existing = byHour.get(hr) ?? { total: 0, cash: 0, upi: 0, count: 0 };
    existing.total += bill.totalAmountInr;
    existing.cash += bill.cashAmountInr;
    existing.upi += bill.upiAmountInr;
    existing.count += 1;
    byHour.set(hr, existing);
  }

  const hours = Array.from(byHour.keys()).sort((a, b) => a - b);
  return hours.map((hr) => {
    const bucket = byHour.get(hr)!;
    return {
      key: `hr-${hr}`,
      label: formatHourShort(hr),
      totalInr: bucket.total,
      cashInr: bucket.cash,
      upiInr: bucket.upi,
      billCount: bucket.count,
    };
  });
}

function getPreviousIsoDate(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return '';
  return getIstDateIsoFromMs(parsed.getTime() - 86_400_000);
}

/**
 * Groups standalone POS bills newest-first under Today / Yesterday / Formatted IST Date.
 */
export function groupPosBillsByDate(
  bills: readonly PosBill[],
  todayIstIso: string = getIstDateIsoFromMs(),
): PosBillDateGroup[] {
  const yesterdayIso = getPreviousIsoDate(todayIstIso);
  const sorted = [...bills].sort(
    (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime(),
  );

  const grouped = new Map<string, PosBill[]>();
  for (const bill of sorted) {
    const key = bill.businessDate || getIstDateIsoFromMs(new Date(bill.createdAtIso).getTime());
    const list = grouped.get(key) ?? [];
    list.push(bill);
    grouped.set(key, list);
  }

  const orderedDates = Array.from(grouped.keys()).sort((a, b) => b.localeCompare(a));
  return orderedDates.map((dateKey) => {
    const dayBills = grouped.get(dateKey) ?? [];
    const label =
      dateKey === todayIstIso
        ? `Today · ${formatShortIstDate(dateKey)}`
        : dateKey === yesterdayIso
          ? `Yesterday · ${formatShortIstDate(dateKey)}`
          : formatFullIstDate(dateKey);
    return {
      businessDate: dateKey,
      label,
      totalInr: dayBills.reduce((sum, b) => sum + b.totalAmountInr, 0),
      billCount: dayBills.length,
      bills: dayBills,
    };
  });
}

export function filterPosBillsByStatus(
  bills: readonly PosBill[],
  statusFilter: PosBillStatusFilter,
): PosBill[] {
  if (statusFilter === 'ALL') return [...bills];
  return bills.filter((bill) => String(bill.paymentStatus ?? 'PAID').toUpperCase() === statusFilter);
}

export function buildDownloadablePosReceiptDocument(bill: PosBill, innerReceiptHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>RD GAME ZONE - ${bill.billNumber}</title>
  <style>
    @page { size: 58mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 12px;
      background: #FFF6EE;
      font-family: 'Courier New', Courier, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #000000;
      display: flex;
      justify-content: center;
    }
    .rcpt {
      width: 58mm;
      background: #FFFFFF;
      color: #000000;
      padding: 2.5mm 2.5mm;
      font-size: 11px;
      line-height: 1.32;
    }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .rcpt-brand { padding-bottom: 2px; }
    .rcpt-brand-name { font-size: 14.5px; font-weight: 900; letter-spacing: 0.04em; line-height: 1.15; }
    .rcpt-tagline { font-size: 9px; font-weight: 700; letter-spacing: 0.08em; margin-top: 2px; }
    .rcpt-doc-type { font-size: 10px; font-weight: 800; letter-spacing: 0.06em; margin-top: 3px; }
    .rcpt-sec-title { font-size: 10px; font-weight: 800; letter-spacing: 0.05em; margin-bottom: 3px; }
    .divider { border-top: 1px dashed #000000; margin: 5px 0; }
    .double-divider { border-top: 2px solid #000000; margin: 5px 0; }
    .row { display: flex; justify-content: space-between; gap: 6px; align-items: baseline; margin: 1.5px 0; }
    .rcpt-kv { font-size: 10.5px; }
    .rcpt-k { flex-shrink: 0; }
    .rcpt-v { text-align: right; font-variant-numeric: tabular-nums; word-break: break-word; overflow-wrap: anywhere; }
    .rcpt-item-block { padding: 3px 0; border-bottom: 1px dotted #666666; }
    .rcpt-item-block:last-child { border-bottom: none; padding-bottom: 1px; }
    .rcpt-line-name { font-size: 11px; font-weight: 700; line-height: 1.25; white-space: normal; word-break: break-word; overflow-wrap: anywhere; }
    .rcpt-line-pricing { margin-top: 1.5px; align-items: baseline; }
    .rcpt-line-qty { font-size: 10.5px; font-variant-numeric: tabular-nums; }
    .rcpt-line-subamt { font-size: 11px; font-weight: 700; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
    .rcpt-line-amt { font-size: 12.5px; font-weight: 800; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
    .rcpt-subtotal-row { font-size: 11.5px; font-weight: 700; margin: 2px 0; }
    .rcpt-grand-total { font-size: 15px; font-weight: 900; padding: 2px 0; letter-spacing: 0.02em; }
    .rcpt-footer { margin-top: 4px; font-size: 10.5px; font-weight: 800; letter-spacing: 0.03em; }
    @media print {
      body { padding: 0; background: #FFFFFF; display: block; width: 58mm; }
      .rcpt { width: 58mm; padding: 2mm 2.5mm; box-shadow: none; border: none; }
    }
  </style>
</head>
<body>
${innerReceiptHtml}
</body>
</html>`;
}
