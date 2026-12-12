import type { PosBill, PosBillItem } from '@rd-dashboard/shared';
import {
  toPrinterText,
  type PrinterTicketLine,
} from '../services/printerService.ts';

const POS_LINE_WIDTH = 32;
const POS_LARGE_LINE_WIDTH = 16;
const POS_DIVIDER = '-'.repeat(POS_LINE_WIDTH);
const POS_DOUBLE_DIVIDER = '='.repeat(POS_LINE_WIDTH);
const IST_TIME_ZONE = 'Asia/Kolkata';

export interface PosBillReceiptOptions {
  readonly isReprint?: boolean;
  readonly includeLogo?: boolean;
  readonly printedAtIso?: string;
}

export interface FormattedPosBillReceipt {
  readonly title: string;
  readonly html: string;
  readonly lines: readonly PrinterTicketLine[];
  readonly isReprint: boolean;
  readonly printedAtIso: string;
  readonly printedAtDisplay: string;
}

export interface ReceiptPaymentSummary {
  readonly modeLabel: string;
  readonly statusLabel: 'PAID (CONFIRMED)';
  readonly confirmedCashInr: number;
  readonly confirmedUpiInr: number;
  readonly confirmedTotalInr: number;
}

function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatIstBusinessDate(businessDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return businessDate;
  const parsed = new Date(`${businessDate}T00:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return businessDate;
  return parsed.toLocaleDateString('en-IN', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

const IST_MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

interface FormattedIstTimestamp {
  readonly fullDisplay: string;
  readonly compactDisplay: string;
}

function resolvePrintedAtIso(candidate?: string): string {
  if (candidate) {
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

function formatIstDateTimeParts(iso: string): FormattedIstTimestamp | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const day = (byType.get('day') ?? '').padStart(2, '0');
  const monthIdx = Math.max(1, Math.min(12, Number(byType.get('month') ?? '1'))) - 1;
  const month = IST_MONTH_SHORT[monthIdx];
  const year = byType.get('year') ?? '';
  const hour12 = (byType.get('hour') ?? '12').padStart(2, '0');
  const minute = (byType.get('minute') ?? '00').padStart(2, '0');
  const rawPeriod = (byType.get('dayPeriod') ?? 'AM').toUpperCase();
  const dayPeriod: 'AM' | 'PM' = rawPeriod.includes('P') ? 'PM' : 'AM';
  return {
    fullDisplay: `${day} ${month} ${year}, ${hour12}:${minute} ${dayPeriod}`,
    compactDisplay: `${day} ${month} ${year} ${hour12}:${minute} ${dayPeriod}`,
  };
}

function formatIstDateTime(iso: string): string {
  return formatIstDateTimeParts(iso)?.fullDisplay ?? iso;
}

function formatIstDateTimeCompact(iso: string): string {
  return formatIstDateTimeParts(iso)?.compactDisplay ?? iso;
}

function formatDurationMinutes(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

function resolveEnteredCustomerName(name: string | null | undefined): string | null {
  const clean = (name || '').trim();
  if (!clean || clean.toLowerCase() === 'walk-in customer') return null;
  return clean;
}

function resolveEnteredCustomerPhone(phone: string | null | undefined): string | null {
  const clean = (phone || '').trim();
  return clean.length > 0 ? clean : null;
}

function asciiRow(left: string, right: string, maxWidth = POS_LINE_WIDTH): string {
  const r = toPrinterText(right).slice(0, maxWidth);
  const availableLeft = Math.max(1, maxWidth - r.length - 1);
  const l = toPrinterText(left).slice(0, availableLeft);
  const gap = maxWidth - l.length - r.length;
  return gap > 0 ? l + ' '.repeat(gap) + r : `${l} ${r}`.slice(0, maxWidth);
}

function wrapPrinterLine(line: PrinterTicketLine): PrinterTicketLine[] {
  const maxWidth = line.large ? POS_LARGE_LINE_WIDTH : POS_LINE_WIDTH;
  const ascii = toPrinterText(line.text);
  if (ascii.length <= maxWidth) {
    return [{ ...line, text: ascii }];
  }

  const chunks: PrinterTicketLine[] = [];
  let cursor = ascii.trim();
  while (cursor.length > maxWidth) {
    let breakAt = cursor.lastIndexOf(' ', maxWidth);
    if (breakAt <= 0) {
      breakAt = maxWidth;
    }
    chunks.push({
      ...line,
      text: cursor.slice(0, breakAt).trimEnd(),
    });
    cursor = cursor.slice(breakAt).trimStart();
  }
  if (cursor.length > 0) {
    chunks.push({ ...line, text: cursor });
  }
  return chunks;
}

export function deriveReceiptPaymentSummary(bill: PosBill): ReceiptPaymentSummary {
  const confirmedCashInr = bill.cashAmountInr;
  const confirmedUpiInr = bill.upiAmountInr;
  const confirmedTotalInr = bill.totalReceivedInr ?? (confirmedCashInr + confirmedUpiInr);

  const modeLabel =
    confirmedCashInr > 0 && confirmedUpiInr > 0
      ? 'CASH + UPI'
      : confirmedCashInr > 0
        ? 'CASH'
        : 'UPI';

  return {
    modeLabel,
    statusLabel: 'PAID (CONFIRMED)',
    confirmedCashInr,
    confirmedUpiInr,
    confirmedTotalInr,
  };
}

function itemBaseLineText(item: PosBillItem): string {
  return `${formatDurationMinutes(item.initialDurationMinutes)} @ Rs.${item.hourlyRateSnapshotInr}/h`;
}

function itemExtensionLineText(item: PosBillItem): string {
  return `Ext ${item.extensionCount}x30m @ Rs.${item.extensionRate30mSnapshotInr}`;
}

export function formatPosBillHtml(
  bill: PosBill,
  options: PosBillReceiptOptions = {},
): string {
  const isReprint = Boolean(options.isReprint);
  const includeLogo = options.includeLogo ?? true;
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const payment = deriveReceiptPaymentSummary(bill);
  const businessDateDisplay = formatIstBusinessDate(bill.businessDate);
  const billDateTime = formatIstDateTime(bill.createdAtIso);
  const printedAtTime = formatIstDateTime(printedAtIso);
  const customerName = resolveEnteredCustomerName(bill.customerName);
  const customerPhone = resolveEnteredCustomerPhone(bill.customerPhone);
  const foodItems = bill.foodItems ?? [];
  const setupSubtotal = bill.setupSubtotalInr ?? bill.items.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const foodSubtotal = bill.foodSubtotalInr ?? foodItems.reduce((acc, item) => acc + item.lineTotalInr, 0);

  return `
    ${isReprint ? '<div class="center bold" style="border: 1px dashed #000; padding: 2px 0; margin-bottom: 4px; letter-spacing: 1px;">*** REPRINT ***</div>' : ''}
    ${includeLogo ? '<div class="center" style="margin-bottom: 3px;"><img src="/icon.svg" alt="RD Game Zone" style="width: 30px; height: 30px; object-fit: contain; filter: grayscale(1) contrast(1.2);" /></div>' : ''}
    <div class="center bold large">RD GAME ZONE</div>
    <div class="center bold">POS BILL RECEIPT</div>
    <div class="divider"></div>

    <div class="row"><span>RD Bill ID:</span><strong>${escapeHtml(bill.billNumber)}</strong></div>
    <div class="row"><span>Business Date:</span><span>${escapeHtml(businessDateDisplay)}</span></div>
    <div class="row" style="font-size: 9.5px; gap: 4px;"><span>Bill Date:</span><span>${escapeHtml(billDateTime)}</span></div>
    <div class="row" style="font-size: 9.5px; gap: 4px;"><strong>PRINTED AT:</strong><strong>${escapeHtml(printedAtTime)}</strong></div>
    ${customerName ? `<div class="row"><span>Customer:</span><strong>${escapeHtml(customerName)}</strong></div>` : ''}
    ${customerPhone ? `<div class="row"><span>Mobile:</span><span>${escapeHtml(customerPhone)}</span></div>` : ''}
    <div class="divider"></div>

    ${bill.items.length > 0 ? `
    <div class="bold" style="font-size: 10px; margin-bottom: 2px;">SETUPS &amp; BILL DETAILS</div>
    ${bill.items.map((item) => `
      <div style="margin-bottom: 4px; border-bottom: 1px dotted #999; padding-bottom: 3px;">
        <div class="row bold">
          <span>${escapeHtml(item.setupNameSnapshot)} (${escapeHtml(item.categoryLabelSnapshot)})</span>
          <span>${item.playerCount}P</span>
        </div>
        <div class="row subtext">
          <span>Initial ${formatDurationMinutes(item.initialDurationMinutes)} @ &#8377;${item.hourlyRateSnapshotInr}/hr</span>
          <span>&#8377;${item.initialAmountInr}</span>
        </div>
        ${item.extensionCount > 0 ? `
        <div class="row subtext">
          <span>Ext ${item.extensionCount}x30m (+${item.extensionDurationMinutes}m) @ &#8377;${item.extensionRate30mSnapshotInr}</span>
          <span>&#8377;${item.extensionAmountInr}</span>
        </div>` : ''}
        <div class="row bold">
          <span>Line Total (${formatDurationMinutes(item.totalDurationMinutes)})</span>
          <span>&#8377;${item.lineTotalInr}</span>
        </div>
      </div>
    `).join('')}

    ${bill.categorySubtotals.length > 1 ? `
    <div class="bold" style="font-size: 9.5px; margin-top: 2px;">CATEGORY SUBTOTALS</div>
    ${bill.categorySubtotals.map((cat) => `
      <div class="row subtext">
        <span>${escapeHtml(cat.categoryLabel)} (${cat.setupCount})</span>
        <span>&#8377;${cat.subtotalInr}</span>
      </div>
    `).join('')}
    <div class="divider"></div>` : ''}
    ` : ''}

    ${foodItems.length > 0 ? `
    <div class="bold" style="font-size: 10px; margin-bottom: 2px;">FOOD &amp; ADD-ONS</div>
    ${foodItems.map((food) => `
      <div style="margin-bottom: 4px; border-bottom: 1px dotted #999; padding-bottom: 3px;">
        <div class="row bold">
          <span>${escapeHtml(food.foodNameSnapshot)}${food.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''} (${escapeHtml(food.categoryLabelSnapshot)})</span>
          <span>&#8377;${food.lineTotalInr}</span>
        </div>
        <div class="row subtext">
          <span>${food.quantity}x @ &#8377;${food.unitPriceSnapshotInr}</span>
          <span>&#8377;${food.lineTotalInr}</span>
        </div>
      </div>
    `).join('')}
    <div class="divider"></div>` : ''}

    ${bill.items.length > 0 && foodItems.length > 0
      ? `<div class="row"><span>Setup Subtotal:</span><span>&#8377;${setupSubtotal}</span></div>
         <div class="row"><span>Food Subtotal:</span><span>&#8377;${foodSubtotal}</span></div>`
      : foodItems.length > 0
        ? `<div class="row"><span>Food Subtotal:</span><span>&#8377;${foodSubtotal}</span></div>`
        : `<div class="row"><span>Subtotal:</span><span>&#8377;${setupSubtotal}</span></div>`}
    <div class="row large">
      <span>TOTAL BILL</span>
      <span>&#8377;${bill.totalAmountInr}</span>
    </div>
    <div class="double-divider"></div>

    <div class="bold" style="font-size: 10px; margin-bottom: 2px;">PAYMENT SUMMARY</div>
    <div class="row"><span>Payment Mode:</span><strong>${escapeHtml(payment.modeLabel)}</strong></div>
    <div class="row"><span>Cash Received:</span><span>&#8377;${payment.confirmedCashInr}</span></div>
    <div class="row"><span>UPI Received:</span><span>&#8377;${payment.confirmedUpiInr}</span></div>
    <div class="row bold"><span>Total Received:</span><span>&#8377;${payment.confirmedTotalInr}</span></div>
    <div class="row"><span>Payment Status:</span><strong>${escapeHtml(payment.statusLabel)}</strong></div>

    <div class="double-divider"></div>
    <div class="center bold" style="margin-top: 4px;">${bill.items.length === 0 ? 'THANK YOU FOR VISITING RD!' : 'THANK YOU FOR GAMING AT RD!'}</div>
    ${isReprint ? '<div class="center subtext">*** REPRINT ***</div>' : ''}
  `;
}

/**
 * Generates plain ASCII ESC/POS lines strictly bounded to 32 columns (58mm KP206B-UB)
 * and 16 columns for `large: true`. Uses `Rs.` instead of `₹` because ESC/POS
 * single-byte codepage replaces non-ASCII characters via `toPrinterText`.
 */
export function formatPosBillEscPos(
  bill: PosBill,
  options: PosBillReceiptOptions = {},
): PrinterTicketLine[] {
  const isReprint = Boolean(options.isReprint);
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const payment = deriveReceiptPaymentSummary(bill);
  const billDateTime = formatIstDateTime(bill.createdAtIso);
  const printedAtCompact = formatIstDateTimeCompact(printedAtIso);
  const customerName = resolveEnteredCustomerName(bill.customerName);
  const customerPhone = resolveEnteredCustomerPhone(bill.customerPhone);
  const foodItems = bill.foodItems ?? [];
  const setupSubtotal = bill.setupSubtotalInr ?? bill.items.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const foodSubtotal = bill.foodSubtotalInr ?? foodItems.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const rawLines: PrinterTicketLine[] = [];

  if (isReprint) {
    rawLines.push({ text: '*** REPRINT ***', align: 'center', bold: true });
  }

  rawLines.push(
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'POS BILL RECEIPT', align: 'center', bold: true },
    { text: POS_DIVIDER },
    { text: asciiRow('RD Bill ID:', bill.billNumber), bold: true },
    { text: asciiRow('Biz Date:', formatIstBusinessDate(bill.businessDate)) },
    { text: `Bill Date: ${billDateTime}` },
    { text: `PRINTED AT: ${printedAtCompact}`, bold: true },
  );

  if (customerName) {
    rawLines.push({ text: `Customer: ${customerName}` });
  }
  if (customerPhone) {
    rawLines.push({ text: `Mobile: ${customerPhone}` });
  }

  if (bill.items.length > 0) {
    rawLines.push({ text: POS_DIVIDER });
    rawLines.push({ text: asciiRow('SETUP / DETAILS', 'AMT'), bold: true });

    for (const item of bill.items) {
      rawLines.push({
        text: asciiRow(`${item.setupNameSnapshot} (${item.categoryLabelSnapshot})`, `${item.playerCount}P`),
        bold: true,
      });
      rawLines.push({
        text: asciiRow(itemBaseLineText(item), `Rs.${item.initialAmountInr}`),
      });
      if (item.extensionCount > 0) {
        rawLines.push({
          text: asciiRow(itemExtensionLineText(item), `Rs.${item.extensionAmountInr}`),
        });
      }
      rawLines.push({
        text: asciiRow(`Line Total (${formatDurationMinutes(item.totalDurationMinutes)})`, `Rs.${item.lineTotalInr}`),
        bold: true,
      });
    }

    if (bill.categorySubtotals.length > 1) {
      rawLines.push({ text: POS_DIVIDER });
      rawLines.push({ text: 'CATEGORY SUBTOTALS', bold: true });
      for (const cat of bill.categorySubtotals) {
        rawLines.push({
          text: asciiRow(`${cat.categoryLabel} (${cat.setupCount})`, `Rs.${cat.subtotalInr}`),
        });
      }
    }
  }

  if (foodItems.length > 0) {
    rawLines.push({ text: POS_DIVIDER });
    rawLines.push({ text: asciiRow('FOOD & ADD-ONS', 'AMT'), bold: true });

    for (const food of foodItems) {
      rawLines.push({
        text: `${food.foodNameSnapshot}${food.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}`,
        bold: true,
      });
      rawLines.push({
        text: asciiRow(`${food.quantity}x Rs.${food.unitPriceSnapshotInr}`, `Rs.${food.lineTotalInr}`),
      });
    }
  }

  rawLines.push({ text: POS_DIVIDER });
  if (bill.items.length > 0 && foodItems.length > 0) {
    rawLines.push({ text: asciiRow('SETUP SUBTOTAL', `Rs.${setupSubtotal}`) });
    rawLines.push({ text: asciiRow('FOOD SUBTOTAL', `Rs.${foodSubtotal}`) });
  } else if (foodItems.length > 0) {
    rawLines.push({ text: asciiRow('FOOD SUBTOTAL', `Rs.${foodSubtotal}`) });
  } else {
    rawLines.push({ text: asciiRow('Subtotal', `Rs.${setupSubtotal}`) });
  }

  rawLines.push(
    { text: POS_DOUBLE_DIVIDER },
    { text: asciiRow('TOTAL BILL', `Rs.${bill.totalAmountInr}`), bold: true },
    { text: POS_DIVIDER },
    { text: `Payment Mode: ${payment.modeLabel}`, bold: true },
    { text: asciiRow('Cash Received:', `Rs.${payment.confirmedCashInr}`) },
    { text: asciiRow('UPI Received:', `Rs.${payment.confirmedUpiInr}`) },
    { text: asciiRow('Total Received:', `Rs.${payment.confirmedTotalInr}`), bold: true },
    { text: `Status: ${payment.statusLabel}`, bold: true },
    { text: POS_DOUBLE_DIVIDER },
    { text: bill.items.length === 0 ? 'THANK YOU FOR VISITING!' : 'THANK YOU FOR GAMING!', align: 'center', bold: true },
  );

  if (isReprint) {
    rawLines.push({ text: '*** REPRINT ***', align: 'center', bold: true });
  }

  const boundedLines: PrinterTicketLine[] = [];
  for (const entry of rawLines) {
    boundedLines.push(...wrapPrinterLine(entry));
  }
  return boundedLines;
}

export function formatPosBillReceipt(
  bill: PosBill,
  options: PosBillReceiptOptions = {},
): FormattedPosBillReceipt {
  const isReprint = Boolean(options.isReprint);
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const resolvedOptions: PosBillReceiptOptions = {
    ...options,
    printedAtIso,
  };
  const prefix = isReprint ? '[REPRINT] ' : '';
  return {
    title: `${prefix}RD GAME ZONE - ${bill.billNumber}`,
    html: formatPosBillHtml(bill, resolvedOptions),
    lines: formatPosBillEscPos(bill, resolvedOptions),
    isReprint,
    printedAtIso,
    printedAtDisplay: formatIstDateTime(printedAtIso),
  };
}
