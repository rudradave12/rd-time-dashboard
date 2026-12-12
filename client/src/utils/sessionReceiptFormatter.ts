import type { SessionBill } from '@rd-dashboard/shared';
import {
  toPrinterText,
  type PrinterTicketLine,
} from '../services/printerService.ts';

const LINE_WIDTH = 32;
const LARGE_LINE_WIDTH = 16;
const DIVIDER = '-'.repeat(LINE_WIDTH);
const DOUBLE_DIVIDER = '='.repeat(LINE_WIDTH);
const IST_TIME_ZONE = 'Asia/Kolkata';

const IST_MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export interface SessionBillReceiptOptions {
  readonly isReprint?: boolean;
  readonly includeLogo?: boolean;
  readonly printedAtIso?: string;
}

export interface FormattedSessionBillReceipt {
  readonly title: string;
  readonly html: string;
  readonly lines: readonly PrinterTicketLine[];
  readonly isReprint: boolean;
  readonly printedAtIso: string;
  readonly printedAtDisplay: string;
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

function resolvePrintedAtIso(candidate?: string): string {
  if (candidate) {
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

function formatIstParts(iso: string): {
  dateDisplay: string;
  timeDisplay: string;
  dateTimeDisplay: string;
  compactDisplay: string;
} | null {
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

  const dateDisplay = `${day} ${month} ${year}`;
  const timeDisplay = `${hour12}:${minute} ${dayPeriod}`;
  return {
    dateDisplay,
    timeDisplay,
    dateTimeDisplay: `${dateDisplay}, ${timeDisplay}`,
    compactDisplay: `${dateDisplay} ${timeDisplay}`,
  };
}

function asciiRow(left: string, right: string, maxWidth = LINE_WIDTH): string {
  const r = toPrinterText(right).slice(0, maxWidth);
  const availableLeft = Math.max(1, maxWidth - r.length - 1);
  const l = toPrinterText(left).slice(0, availableLeft);
  const gap = maxWidth - l.length - r.length;
  return gap > 0 ? l + ' '.repeat(gap) + r : `${l} ${r}`.slice(0, maxWidth);
}

function wrapLine(line: PrinterTicketLine): PrinterTicketLine[] {
  const maxWidth = line.large ? LARGE_LINE_WIDTH : LINE_WIDTH;
  const ascii = toPrinterText(line.text);
  if (ascii.length <= maxWidth) {
    return [{ ...line, text: ascii }];
  }

  const out: PrinterTicketLine[] = [];
  let cursor = ascii.trim();
  while (cursor.length > maxWidth) {
    let breakAt = cursor.lastIndexOf(' ', maxWidth);
    if (breakAt <= 0) breakAt = maxWidth;
    out.push({ ...line, text: cursor.slice(0, breakAt).trimEnd() });
    cursor = cursor.slice(breakAt).trimStart();
  }
  if (cursor.length > 0) {
    out.push({ ...line, text: cursor });
  }
  return out;
}

export function formatSessionBillHtml(
  bill: SessionBill,
  options: SessionBillReceiptOptions = {},
): string {
  const isReprint = Boolean(options.isReprint);
  const includeLogo = options.includeLogo ?? true;
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const createdParts = formatIstParts(bill.createdAtIso);
  const printedParts = formatIstParts(printedAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const printedAtDisplay = printedParts?.dateTimeDisplay ?? printedAtIso;
  const tokenText = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '—');
  const customerName = (bill.customerNameSnapshot || '').trim();
  const customerPhone = (bill.customerPhoneSnapshot || '').trim();
  const printStatusLabel = isReprint
    ? 'REPRINT'
    : bill.printStatus === 'PRINTED'
      ? 'PRINTED'
      : bill.printStatus === 'PRINT_FAILED'
        ? 'RETRY PRINT'
        : 'FINALIZED BILL';

  return `
    ${isReprint ? '<div class="center bold" style="border: 1px dashed #000; padding: 2px 0; margin-bottom: 4px; letter-spacing: 1px;">*** REPRINT ***</div>' : ''}
    ${includeLogo ? '<div class="center" style="margin-bottom: 3px;"><img src="/icon.svg" alt="RD Game Zone" style="width: 30px; height: 30px; object-fit: contain; filter: grayscale(1) contrast(1.2);" /></div>' : ''}
    <div class="center bold large">RD GAME ZONE</div>
    <div class="center bold">SESSION BILL</div>
    <div class="divider"></div>

    <div class="row"><span>Bill ID:</span><strong>${escapeHtml(bill.billNumber)}</strong></div>
    <div class="row"><span>Token:</span><strong>${escapeHtml(tokenText)}</strong></div>
    ${customerName ? `<div class="row"><span>Customer:</span><strong>${escapeHtml(customerName)}</strong></div>` : ''}
    ${customerPhone ? `<div class="row"><span>Phone:</span><span>${escapeHtml(customerPhone)}</span></div>` : ''}
    <div class="row"><span>Setup:</span><strong>${escapeHtml(bill.setupNameSnapshot)}</strong></div>
    <div class="row"><span>Playing Duration:</span><strong>${escapeHtml(bill.actualDurationDisplay)}</strong></div>
    <div class="row"><span>Print Status:</span><strong>${escapeHtml(printStatusLabel)}</strong></div>
    <div class="divider"></div>

    <div class="bold" style="font-size: 10px; margin-bottom: 3px;">FOOD &amp; ADD-ONS</div>
    ${bill.items.length > 0 ? bill.items.map((item) => `
      <div style="margin-bottom: 4px; border-bottom: 1px dotted #999; padding-bottom: 2px;">
        <div class="bold">${escapeHtml(item.foodNameSnapshot)}${item.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''} x ${item.quantity}</div>
        <div class="row subtext">
          <span>${escapeHtml(item.categoryLabelSnapshot)} &middot; &#8377;${item.unitPriceSnapshotInr}</span>
          <span><strong>&#8377;${item.lineTotalInr}</strong></span>
        </div>
      </div>
    `).join('') : '<div class="subtext" style="margin-bottom: 4px;">No food items ordered.</div>'}

    <div class="divider"></div>
    <div class="row"><span>Game Charge:</span><strong>&#8377;${bill.gameplayAmountInr}</strong></div>
    <div class="row"><span>Food Subtotal:</span><strong>&#8377;${bill.foodSubtotalInr}</strong></div>
    <div class="divider"></div>
    <div class="row large">
      <span>Total Amount:</span>
      <span>&#8377;${bill.finalTotalInr}</span>
    </div>
    <div class="divider"></div>

    <div class="row" style="font-size: 9.5px;"><span>Bill Date:</span><span>${escapeHtml(billDate)}</span></div>
    <div class="row" style="font-size: 9.5px;"><span>Bill Time:</span><span>${escapeHtml(billTime)}</span></div>
    <div class="row" style="font-size: 9.5px;"><strong>Printed At:</strong><strong>${escapeHtml(printedAtDisplay)}</strong></div>
    <div class="double-divider"></div>
    <div class="center bold" style="margin-top: 4px;">THANK YOU FOR GAMING!</div>
    ${isReprint ? '<div class="center subtext">*** REPRINT ***</div>' : ''}
  `;
}

export function formatSessionBillEscPos(
  bill: SessionBill,
  options: SessionBillReceiptOptions = {},
): PrinterTicketLine[] {
  const isReprint = Boolean(options.isReprint);
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const createdParts = formatIstParts(bill.createdAtIso);
  const printedParts = formatIstParts(printedAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const printedAtCompact = printedParts?.compactDisplay ?? printedAtIso;
  const tokenText = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '-');
  const customerName = (bill.customerNameSnapshot || '').trim();
  const customerPhone = (bill.customerPhoneSnapshot || '').trim();
  const printStatusLabel = isReprint
    ? 'REPRINT'
    : bill.printStatus === 'PRINTED'
      ? 'PRINTED'
      : bill.printStatus === 'PRINT_FAILED'
        ? 'RETRY PRINT'
        : 'FINALIZED';

  const rawLines: PrinterTicketLine[] = [];

  if (isReprint) {
    rawLines.push({ text: '*** REPRINT ***', align: 'center', bold: true });
  }

  rawLines.push(
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'SESSION BILL', align: 'center', bold: true },
    { text: DIVIDER },
    { text: asciiRow('Bill ID:', bill.billNumber), bold: true },
    { text: asciiRow('Token:', tokenText), bold: true },
  );

  if (customerName) {
    rawLines.push({ text: asciiRow('Customer:', customerName) });
  }
  if (customerPhone) {
    rawLines.push({ text: asciiRow('Phone:', customerPhone) });
  }

  rawLines.push(
    { text: asciiRow('Setup:', bill.setupNameSnapshot) },
    { text: asciiRow('Playing Duration:', bill.actualDurationDisplay) },
    { text: asciiRow('Print Status:', printStatusLabel) },
    { text: DIVIDER },
  );

  if (bill.items.length > 0) {
    rawLines.push({ text: 'FOOD ITEMS', bold: true });
    for (const item of bill.items) {
      rawLines.push({
        text: `${item.foodNameSnapshot}${item.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''} x ${item.quantity}`,
        bold: true,
      });
      rawLines.push({
        text: asciiRow(`Rs.${item.unitPriceSnapshotInr} x ${item.quantity}`, `Rs.${item.lineTotalInr}`),
      });
    }
  } else {
    rawLines.push({ text: 'FOOD ITEMS: None' });
  }

  rawLines.push(
    { text: DIVIDER },
    { text: asciiRow('Game Charge:', `Rs.${bill.gameplayAmountInr}`) },
    { text: asciiRow('Food Subtotal:', `Rs.${bill.foodSubtotalInr}`) },
    { text: DIVIDER },
    { text: asciiRow('Total Amount:', `Rs.${bill.finalTotalInr}`), bold: true },
    { text: DIVIDER },
    { text: asciiRow('Bill Date:', billDate) },
    { text: asciiRow('Bill Time:', billTime) },
    { text: `Printed At: ${printedAtCompact}`, bold: true },
    { text: DOUBLE_DIVIDER },
    { text: 'THANK YOU FOR GAMING!', align: 'center', bold: true },
  );

  if (isReprint) {
    rawLines.push({ text: '*** REPRINT ***', align: 'center', bold: true });
  }

  const bounded: PrinterTicketLine[] = [];
  for (const line of rawLines) {
    bounded.push(...wrapLine(line));
  }
  return bounded;
}

export function formatSessionBillReceipt(
  bill: SessionBill,
  options: SessionBillReceiptOptions = {},
): FormattedSessionBillReceipt {
  const isReprint = Boolean(options.isReprint);
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const resolved: SessionBillReceiptOptions = {
    ...options,
    printedAtIso,
  };
  const printedDisplay = formatIstParts(printedAtIso)?.dateTimeDisplay ?? printedAtIso;
  const prefix = isReprint ? '[REPRINT] ' : '';

  return {
    title: `${prefix}RD GAME ZONE - ${bill.billNumber}`,
    html: formatSessionBillHtml(bill, resolved),
    lines: formatSessionBillEscPos(bill, resolved),
    isReprint,
    printedAtIso,
    printedAtDisplay: printedDisplay,
  };
}
