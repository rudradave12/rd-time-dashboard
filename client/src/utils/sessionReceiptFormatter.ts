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
  /** Retained for caller/audit compatibility; never rendered inside receipt content. */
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

function formatInrSignedAscii(amount: number): string {
  return amount < 0 ? `-Rs.${Math.abs(amount)}` : `Rs.${amount}`;
}

function formatInrSignedHtml(amount: number): string {
  return amount < 0 ? `-&#8377;${Math.abs(amount)}` : `&#8377;${amount}`;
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
  const includeLogo = options.includeLogo ?? true;
  const createdParts = formatIstParts(bill.createdAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const tokenText = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '—');
  const customerName = (bill.customerNameSnapshot || '').trim() || 'Walk-in Guest';
  const customerPhone = (bill.customerPhoneSnapshot || '').trim();
  const setupDisplay = bill.playerCountSnapshot > 0
    ? `${bill.setupNameSnapshot} (${bill.playerCountSnapshot}P)`
    : bill.setupNameSnapshot;
  const adjustmentInr = bill.finalTotalInr - (bill.gameplayAmountInr + bill.foodSubtotalInr);

  return `
    <div class="rcpt">
      <div class="rcpt-brand center">
        ${includeLogo ? '<div class="rcpt-logo-wrap"><img src="/logo-256.png" alt="RD Game Zone" class="rcpt-logo" /></div>' : ''}
        <div class="rcpt-brand-name bold large">RD GAME ZONE</div>
        <div class="rcpt-tagline">NO GAMER NO ENTRY</div>
        <div class="rcpt-doc-type bold">SESSION BILL</div>
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="row rcpt-kv"><span class="rcpt-k">Bill ID</span><strong class="rcpt-v">${escapeHtml(bill.billNumber)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Token</span><strong class="rcpt-v">${escapeHtml(tokenText)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Date</span><span class="rcpt-v">${escapeHtml(billDate)}</span></div>
        ${billTime ? `<div class="row rcpt-kv"><span class="rcpt-k">Time</span><span class="rcpt-v">${escapeHtml(billTime)}</span></div>` : ''}
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="rcpt-sec-title bold">SESSION DETAILS</div>
        <div class="row rcpt-kv"><span class="rcpt-k">Customer</span><strong class="rcpt-v">${escapeHtml(customerName)}</strong></div>
        ${customerPhone ? `<div class="row rcpt-kv"><span class="rcpt-k">Phone</span><span class="rcpt-v">${escapeHtml(customerPhone)}</span></div>` : ''}
        <div class="row rcpt-kv"><span class="rcpt-k">Setup</span><strong class="rcpt-v">${escapeHtml(setupDisplay)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Duration</span><strong class="rcpt-v">${escapeHtml(bill.actualDurationDisplay)}</strong></div>
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="rcpt-sec-title bold">FOOD &amp; ADD-ONS</div>
        ${bill.items.length > 0 ? `
          <table class="table rcpt-items-table">
            <thead>
              <tr>
                <th class="rcpt-col-item">Item</th>
                <th class="num rcpt-col-qty">Qty</th>
                <th class="num rcpt-col-amt">Total</th>
              </tr>
            </thead>
            <tbody>
              ${bill.items.map((item) => `
                <tr class="rcpt-item-row">
                  <td class="rcpt-col-item">
                    <div class="rcpt-item-name bold">${escapeHtml(item.foodNameSnapshot)}${item.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}</div>
                    <div class="rcpt-item-sub subtext">${item.quantity} &times; &#8377;${item.unitPriceSnapshotInr}</div>
                  </td>
                  <td class="num rcpt-col-qty">${item.quantity}</td>
                  <td class="num rcpt-col-amt bold">&#8377;${item.lineTotalInr}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : '<div class="subtext rcpt-empty-note">No food items ordered</div>'}
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="rcpt-sec-title bold">BILLING SUMMARY</div>
        <div class="row rcpt-kv"><span class="rcpt-k">Game Charges</span><strong class="rcpt-v">&#8377;${bill.gameplayAmountInr}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Food Subtotal</span><strong class="rcpt-v">&#8377;${bill.foodSubtotalInr}</strong></div>
        ${adjustmentInr !== 0 ? `<div class="row rcpt-kv"><span class="rcpt-k">Adjustment</span><strong class="rcpt-v">${formatInrSignedHtml(adjustmentInr)}</strong></div>` : ''}
      </div>

      <div class="double-divider"></div>

      <div class="row rcpt-total large">
        <span>TOTAL AMOUNT</span>
        <span class="rcpt-v">&#8377;${bill.finalTotalInr}</span>
      </div>

      <div class="double-divider"></div>

      <div class="rcpt-footer center">
        <div class="bold">THANK YOU FOR GAMING!</div>
      </div>
    </div>
  `;
}

export function formatSessionBillEscPos(
  bill: SessionBill,
  _options: SessionBillReceiptOptions = {},
): PrinterTicketLine[] {
  const createdParts = formatIstParts(bill.createdAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const tokenText = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '-');
  const customerName = (bill.customerNameSnapshot || '').trim() || 'Walk-in Guest';
  const customerPhone = (bill.customerPhoneSnapshot || '').trim();
  const setupDisplay = bill.playerCountSnapshot > 0
    ? `${bill.setupNameSnapshot} (${bill.playerCountSnapshot}P)`
    : bill.setupNameSnapshot;
  const adjustmentInr = bill.finalTotalInr - (bill.gameplayAmountInr + bill.foodSubtotalInr);

  const rawLines: PrinterTicketLine[] = [
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
    { text: 'SESSION BILL', align: 'center', bold: true },
    { text: DIVIDER },
    { text: asciiRow('Bill ID:', bill.billNumber), bold: true },
    { text: asciiRow('Token:', tokenText), bold: true },
    { text: asciiRow('Date:', billDate) },
  ];

  if (billTime) {
    rawLines.push({ text: asciiRow('Time:', billTime) });
  }

  rawLines.push(
    { text: DIVIDER },
    { text: 'SESSION DETAILS', bold: true },
    { text: asciiRow('Customer:', customerName) },
  );

  if (customerPhone) {
    rawLines.push({ text: asciiRow('Phone:', customerPhone) });
  }

  rawLines.push(
    { text: asciiRow('Setup:', setupDisplay) },
    { text: asciiRow('Duration:', bill.actualDurationDisplay) },
    { text: DIVIDER },
    { text: 'FOOD & ADD-ONS', bold: true },
  );

  if (bill.items.length > 0) {
    for (const item of bill.items) {
      const label = `${item.foodNameSnapshot}${item.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}`;
      rawLines.push({ text: label, bold: true });
      rawLines.push({
        text: asciiRow(`  ${item.quantity} x Rs.${item.unitPriceSnapshotInr}`, `Rs.${item.lineTotalInr}`),
      });
    }
  } else {
    rawLines.push({ text: 'No food items ordered' });
  }

  rawLines.push(
    { text: DIVIDER },
    { text: 'BILLING SUMMARY', bold: true },
    { text: asciiRow('Game Charges:', `Rs.${bill.gameplayAmountInr}`) },
    { text: asciiRow('Food Subtotal:', `Rs.${bill.foodSubtotalInr}`) },
  );

  if (adjustmentInr !== 0) {
    rawLines.push({ text: asciiRow('Adjustment:', formatInrSignedAscii(adjustmentInr)) });
  }

  rawLines.push(
    { text: DOUBLE_DIVIDER },
    { text: asciiRow('TOTAL AMOUNT', `Rs.${bill.finalTotalInr}`), bold: true },
    { text: DOUBLE_DIVIDER },
    { text: 'THANK YOU FOR GAMING!', align: 'center', bold: true },
  );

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

  return {
    title: `RD GAME ZONE - ${bill.billNumber}`,
    html: formatSessionBillHtml(bill, resolved),
    lines: formatSessionBillEscPos(bill, resolved),
    isReprint,
    printedAtIso,
    printedAtDisplay: printedDisplay,
  };
}
