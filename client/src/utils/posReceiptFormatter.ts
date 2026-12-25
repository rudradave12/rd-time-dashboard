import type { PosBill, PosBillItem } from '@rd-dashboard/shared';
import {
  toPrinterText,
  type PrinterTicketLine,
} from '../services/printerService.ts';
import {
  formatPosGamingDurationLabel,
  formatPosGamingPlayerLabel,
  isQuantitySkuBillItem,
  resolvePosBillItemDisplayLabel,
} from './posGamingProducts.ts';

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
  readonly confirmedWalletInr: number;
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
  const confirmedWalletInr = Math.max(0, Math.round(bill.walletAmountInr ?? 0));
  const confirmedTotalInr =
    bill.totalReceivedInr ?? (confirmedCashInr + confirmedUpiInr + confirmedWalletInr);

  const parts: string[] = [];
  if (confirmedWalletInr > 0) parts.push('WALLET');
  if (confirmedCashInr > 0) parts.push('CASH');
  if (confirmedUpiInr > 0) parts.push('UPI');
  const modeLabel = parts.length > 0 ? parts.join(' + ') : 'UPI';

  return {
    modeLabel,
    statusLabel: 'PAID (CONFIRMED)',
    confirmedCashInr,
    confirmedUpiInr,
    confirmedWalletInr,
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
  const includeLogo = options.includeLogo ?? false;
  const payment = deriveReceiptPaymentSummary(bill);
  const businessDateDisplay = formatIstBusinessDate(bill.businessDate);
  const billDateTime = formatIstDateTime(bill.createdAtIso);
  const customerName = resolveEnteredCustomerName(bill.customerName);
  const customerPhone = resolveEnteredCustomerPhone(bill.customerPhone);
  const foodItems = bill.foodItems ?? [];
  const setupSubtotal = bill.setupSubtotalInr ?? bill.items.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const foodSubtotal = bill.foodSubtotalInr ?? foodItems.reduce((acc, item) => acc + item.lineTotalInr, 0);

  return `
    <div class="rcpt rcpt-58mm">
      <div class="rcpt-brand center">
        ${includeLogo ? '<div class="rcpt-logo-wrap"><img src="/logo-256.png" alt="RD Game Zone" class="rcpt-logo" /></div>' : ''}
        <div class="rcpt-brand-name bold">RD GAME ZONE</div>
        <div class="rcpt-tagline">NO GAMER NO ENTRY</div>
        <div class="rcpt-doc-type bold">POS BILL RECEIPT</div>
      </div>
      <div class="divider"></div>

      <div class="rcpt-section rcpt-meta">
        <div class="row rcpt-kv"><span class="rcpt-k">Bill ID</span><strong class="rcpt-v">${escapeHtml(bill.billNumber)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Biz Date</span><span class="rcpt-v">${escapeHtml(businessDateDisplay)}</span></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Date/Time</span><span class="rcpt-v">${escapeHtml(billDateTime)}</span></div>
        ${customerName ? `<div class="row rcpt-kv"><span class="rcpt-k">Customer</span><strong class="rcpt-v">${escapeHtml(customerName)}</strong></div>` : ''}
        ${customerPhone ? `<div class="row rcpt-kv"><span class="rcpt-k">Mobile</span><span class="rcpt-v">${escapeHtml(customerPhone)}</span></div>` : ''}
        ${bill.memberCode ? `<div class="row rcpt-kv"><span class="rcpt-k">Member ID</span><strong class="rcpt-v">${escapeHtml(bill.memberCode)}</strong></div>` : ''}
      </div>
      <div class="divider"></div>

    ${bill.items.length > 0 ? `
      <div class="rcpt-sec-title bold">GAMING PRODUCTS</div>
      ${bill.items.map((item) => {
        if (isQuantitySkuBillItem(item)) {
          const qty = Math.max(1, Math.trunc(item.quantity ?? 1));
          const durLabel = formatPosGamingDurationLabel(item.durationMinutes ?? item.initialDurationMinutes);
          const playerLabel = formatPosGamingPlayerLabel(item.playerCount);
          const unitPrice =
            typeof item.unitPriceSnapshotInr === 'number' &&
            Number.isInteger(item.unitPriceSnapshotInr) &&
            item.unitPriceSnapshotInr >= 0
              ? item.unitPriceSnapshotInr
              : Math.round(item.lineTotalInr / qty);
          return `
        <div class="rcpt-item-block">
          <div class="rcpt-line-name bold">${escapeHtml(resolvePosBillItemDisplayLabel(item))} &middot; ${escapeHtml(durLabel)} &middot; ${escapeHtml(playerLabel)}</div>
          <div class="row rcpt-line-pricing rcpt-line-total-row">
            <span class="rcpt-line-qty">${qty} &times; &#8377;${unitPrice}</span>
            <strong class="rcpt-line-amt">&#8377;${item.lineTotalInr}</strong>
          </div>
        </div>
      `;
        }
        return `
        <div class="rcpt-item-block">
          <div class="rcpt-line-name bold">${escapeHtml(item.setupNameSnapshot)} (${escapeHtml(item.categoryLabelSnapshot)}) &middot; ${item.playerCount}P</div>
          <div class="row rcpt-line-pricing">
            <span class="rcpt-line-qty">${formatDurationMinutes(item.initialDurationMinutes)} &times; &#8377;${item.hourlyRateSnapshotInr}/hr</span>
            <span class="rcpt-line-subamt">&#8377;${item.initialAmountInr}</span>
          </div>
          ${item.extensionCount > 0 ? `
          <div class="row rcpt-line-pricing">
            <span class="rcpt-line-qty">Ext ${item.extensionCount}&times;30m @ &#8377;${item.extensionRate30mSnapshotInr}</span>
            <span class="rcpt-line-subamt">&#8377;${item.extensionAmountInr}</span>
          </div>` : ''}
          <div class="row rcpt-line-pricing rcpt-line-total-row">
            <span class="rcpt-line-qty">Total (${formatDurationMinutes(item.totalDurationMinutes)})</span>
            <strong class="rcpt-line-amt">&#8377;${item.lineTotalInr}</strong>
          </div>
        </div>
      `;
      }).join('')}
      ${foodItems.length > 0 ? '<div class="divider"></div>' : ''}
    ` : ''}

    ${foodItems.length > 0 ? `
      <div class="rcpt-sec-title bold">FOOD &amp; ADD-ONS</div>
      ${foodItems.map((food) => `
        <div class="rcpt-item-block">
          <div class="rcpt-line-name bold">${escapeHtml(food.foodNameSnapshot)}${food.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}</div>
          <div class="row rcpt-line-pricing rcpt-line-total-row">
            <span class="rcpt-line-qty">${food.quantity} &times; &#8377;${food.unitPriceSnapshotInr}</span>
            <strong class="rcpt-line-amt">&#8377;${food.lineTotalInr}</strong>
          </div>
        </div>
      `).join('')}
    ` : ''}

      <div class="divider"></div>
      <div class="rcpt-section rcpt-totals">
        ${bill.items.length > 0 && foodItems.length > 0
          ? `<div class="row rcpt-subtotal-row"><span>Setup Subtotal</span><strong class="rcpt-v">&#8377;${setupSubtotal}</strong></div>
             <div class="row rcpt-subtotal-row"><span>Food Subtotal</span><strong class="rcpt-v">&#8377;${foodSubtotal}</strong></div>`
          : foodItems.length > 0
            ? `<div class="row rcpt-subtotal-row"><span>Food Subtotal</span><strong class="rcpt-v">&#8377;${foodSubtotal}</strong></div>`
            : `<div class="row rcpt-subtotal-row"><span>Setup Subtotal</span><strong class="rcpt-v">&#8377;${setupSubtotal}</strong></div>`}
        <div class="double-divider"></div>
        <div class="row rcpt-grand-total">
          <span>TOTAL BILL</span>
          <strong class="rcpt-v">&#8377;${bill.totalAmountInr}</strong>
        </div>
      </div>
      <div class="double-divider"></div>

      <div class="rcpt-section rcpt-payment">
        <div class="rcpt-sec-title bold">PAYMENT SUMMARY</div>
        <div class="row rcpt-kv"><span class="rcpt-k">Method</span><strong class="rcpt-v">${escapeHtml(payment.modeLabel)}</strong></div>
        ${payment.confirmedWalletInr > 0 ? `<div class="row rcpt-kv"><span class="rcpt-k">Wallet Debited</span><strong class="rcpt-v">&#8377;${payment.confirmedWalletInr}</strong></div>` : ''}
        <div class="row rcpt-kv"><span class="rcpt-k">Cash Received</span><strong class="rcpt-v">&#8377;${payment.confirmedCashInr}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">UPI Received</span><strong class="rcpt-v">&#8377;${payment.confirmedUpiInr}</strong></div>
        <div class="row rcpt-kv bold"><span class="rcpt-k">Total Received</span><strong class="rcpt-v">&#8377;${payment.confirmedTotalInr}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Status</span><strong class="rcpt-v">${escapeHtml(payment.statusLabel)}</strong></div>
      </div>

      <div class="divider"></div>
      <div class="rcpt-footer center bold">THANK YOU FOR GAMING AT RD!</div>
    </div>
  `;
}

/**
 * Generates plain ASCII ESC/POS lines strictly bounded to 32 columns (58mm KP206B-UB)
 * and 16 columns for `large: true`. Never truncates item or setup names: full names
 * wrap cleanly across full 32-column lines with Qty x Rate and Line Total below.
 */
export function formatPosBillEscPos(
  bill: PosBill,
  _options: PosBillReceiptOptions = {},
): PrinterTicketLine[] {
  const payment = deriveReceiptPaymentSummary(bill);
  const billDateTime = formatIstDateTimeCompact(bill.createdAtIso);
  const customerName = resolveEnteredCustomerName(bill.customerName);
  const customerPhone = resolveEnteredCustomerPhone(bill.customerPhone);
  const foodItems = bill.foodItems ?? [];
  const setupSubtotal = bill.setupSubtotalInr ?? bill.items.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const foodSubtotal = bill.foodSubtotalInr ?? foodItems.reduce((acc, item) => acc + item.lineTotalInr, 0);
  const rawLines: PrinterTicketLine[] = [];

  rawLines.push(
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
    { text: 'POS BILL RECEIPT', align: 'center', bold: true },
    { text: POS_DIVIDER },
    { text: asciiRow('Bill ID:', bill.billNumber), bold: true },
    { text: asciiRow('Biz Date:', formatIstBusinessDate(bill.businessDate)) },
    { text: `Date: ${billDateTime}` },
  );

  if (customerName) {
    rawLines.push({ text: `Customer: ${customerName}`, bold: true });
  }
  if (customerPhone) {
    rawLines.push({ text: `Mobile: ${customerPhone}` });
  }
  if (bill.memberCode) {
    rawLines.push({ text: `Member ID: ${bill.memberCode}`, bold: true });
  }

  if (bill.items.length > 0) {
    rawLines.push({ text: POS_DIVIDER });
    rawLines.push({ text: 'GAMING PRODUCTS', bold: true });

    for (const item of bill.items) {
      if (isQuantitySkuBillItem(item)) {
        const qty = Math.max(1, Math.trunc(item.quantity ?? 1));
        const durLabel = formatPosGamingDurationLabel(item.durationMinutes ?? item.initialDurationMinutes);
        const playerLabel = formatPosGamingPlayerLabel(item.playerCount);
        const unitPrice =
          typeof item.unitPriceSnapshotInr === 'number' &&
          Number.isInteger(item.unitPriceSnapshotInr) &&
          item.unitPriceSnapshotInr >= 0
            ? item.unitPriceSnapshotInr
            : Math.round(item.lineTotalInr / qty);
        rawLines.push({
          text: `${resolvePosBillItemDisplayLabel(item)} - ${durLabel} - ${playerLabel}`,
          bold: true,
        });
        rawLines.push({
          text: asciiRow(`${qty} x Rs.${unitPrice}`, `Rs.${item.lineTotalInr}`),
          bold: true,
        });
      } else {
        // Full setup name + category wraps naturally without slicing/truncation
        rawLines.push({
          text: `${item.setupNameSnapshot} (${item.categoryLabelSnapshot}) - ${item.playerCount}P`,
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
          text: asciiRow(`Total (${formatDurationMinutes(item.totalDurationMinutes)})`, `Rs.${item.lineTotalInr}`),
          bold: true,
        });
      }
    }
  }

  if (foodItems.length > 0) {
    rawLines.push({ text: POS_DIVIDER });
    rawLines.push({ text: 'FOOD & ADD-ONS', bold: true });

    for (const food of foodItems) {
      // Full food/add-on name wraps naturally across 32 columns without truncation
      rawLines.push({
        text: `${food.foodNameSnapshot}${food.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''}`,
        bold: true,
      });
      rawLines.push({
        text: asciiRow(`${food.quantity} x Rs.${food.unitPriceSnapshotInr}`, `Rs.${food.lineTotalInr}`),
        bold: true,
      });
    }
  }

  rawLines.push({ text: POS_DIVIDER });
  if (bill.items.length > 0 && foodItems.length > 0) {
    rawLines.push({ text: asciiRow('Setup Subtotal', `Rs.${setupSubtotal}`), bold: true });
    rawLines.push({ text: asciiRow('Food Subtotal', `Rs.${foodSubtotal}`), bold: true });
  } else if (foodItems.length > 0) {
    rawLines.push({ text: asciiRow('Food Subtotal', `Rs.${foodSubtotal}`), bold: true });
  } else {
    rawLines.push({ text: asciiRow('Setup Subtotal', `Rs.${setupSubtotal}`), bold: true });
  }

  const grandTotalLargeText = `TOTAL Rs.${bill.totalAmountInr}`;
  rawLines.push({ text: POS_DOUBLE_DIVIDER });
  if (grandTotalLargeText.length <= POS_LARGE_LINE_WIDTH) {
    rawLines.push({ text: grandTotalLargeText, align: 'center', large: true, bold: true });
  } else {
    rawLines.push({ text: asciiRow('TOTAL BILL', `Rs.${bill.totalAmountInr}`), bold: true });
  }

  rawLines.push(
    { text: POS_DOUBLE_DIVIDER },
    { text: 'PAYMENT SUMMARY', bold: true },
    { text: asciiRow('Method:', payment.modeLabel), bold: true },
    ...(payment.confirmedWalletInr > 0
      ? [{ text: asciiRow('Wallet Paid:', `Rs.${payment.confirmedWalletInr}`), bold: true }]
      : []),
    { text: asciiRow('Cash Received:', `Rs.${payment.confirmedCashInr}`) },
    { text: asciiRow('UPI Received:', `Rs.${payment.confirmedUpiInr}`) },
    { text: asciiRow('Total Received:', `Rs.${payment.confirmedTotalInr}`), bold: true },
    { text: asciiRow('Status:', payment.statusLabel), bold: true },
    { text: POS_DIVIDER },
    { text: 'THANK YOU FOR GAMING AT RD!', align: 'center', bold: true },
  );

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
  return {
    title: `RD GAME ZONE - ${bill.billNumber}`,
    html: formatPosBillHtml(bill, resolvedOptions),
    lines: formatPosBillEscPos(bill, resolvedOptions),
    isReprint,
    printedAtIso,
    printedAtDisplay: formatIstDateTime(printedAtIso),
  };
}

export interface ProvisionalSessionSlipSetup {
  readonly stationName: string;
  readonly stationCode?: string;
  readonly playerCount: number;
  readonly durationMinutes: number;
  readonly estimatedAmountInr: number | null;
}

export interface ProvisionalSessionSlipFoodItem {
  readonly name: string;
  readonly quantity: number;
  readonly unitPriceInr: number;
  readonly lineTotalInr: number;
}

export interface ProvisionalSessionSlipInput {
  readonly customerName?: string | null;
  readonly customerPhone?: string | null;
  readonly memberCode?: string | null;
  readonly tokenDisplay?: string | null;
  readonly setups: readonly ProvisionalSessionSlipSetup[];
  readonly preOrderItems: readonly ProvisionalSessionSlipFoodItem[];
  readonly setupSubtotalInr: number;
  readonly foodSubtotalInr: number;
  readonly estimatedTotalInr: number;
  readonly printedAtIso?: string;
}

/**
 * Formats a provisional fixed-time session slip clearly labeled "SESSION SLIP — NOT FINAL BILL".
 * Never marks payment as collected or prints a final bill number.
 */
export function formatProvisionalSessionSlip(
  input: ProvisionalSessionSlipInput,
): FormattedPosBillReceipt {
  const printedAtIso = resolvePrintedAtIso(input.printedAtIso);
  const printedAtDisplay = formatIstDateTime(printedAtIso);
  const printedAtCompact = formatIstDateTimeCompact(printedAtIso);
  const customerName = resolveEnteredCustomerName(input.customerName);
  const customerPhone = resolveEnteredCustomerPhone(input.customerPhone);
  const rawLines: PrinterTicketLine[] = [
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'SESSION SLIP - NOT FINAL BILL', align: 'center', bold: true },
    { text: POS_DIVIDER },
    { text: `Printed: ${printedAtCompact}` },
  ];

  if (input.tokenDisplay) {
    rawLines.push({ text: asciiRow('Session Token:', input.tokenDisplay), bold: true });
  }
  if (customerName) {
    rawLines.push({ text: `Customer: ${customerName}`, bold: true });
  }
  if (customerPhone) {
    rawLines.push({ text: `Mobile: ${customerPhone}` });
  }
  if (input.memberCode) {
    rawLines.push({ text: `Member ID: ${input.memberCode}`, bold: true });
  }

  rawLines.push({ text: POS_DIVIDER }, { text: 'FIXED-TIME SETUPS', bold: true });
  for (const s of input.setups) {
    const label = s.stationCode ? `${s.stationName} (${s.stationCode})` : s.stationName;
    rawLines.push({ text: label, bold: true });
    rawLines.push({
      text: asciiRow(
        `${formatDurationMinutes(s.durationMinutes)} - ${s.playerCount}P`,
        s.estimatedAmountInr !== null ? `Est Rs.${s.estimatedAmountInr}` : 'At checkout',
      ),
    });
  }

  if (input.preOrderItems.length > 0) {
    rawLines.push({ text: POS_DIVIDER }, { text: 'PRE-ORDER ITEMS', bold: true });
    for (const item of input.preOrderItems) {
      rawLines.push({ text: `${item.name} [Pre-order]`, bold: true });
      rawLines.push({
        text: asciiRow(`${item.quantity} x Rs.${item.unitPriceInr}`, `Rs.${item.lineTotalInr}`),
      });
    }
  }

  rawLines.push({ text: POS_DIVIDER });
  if (input.setups.length > 0 && input.preOrderItems.length > 0) {
    rawLines.push({ text: asciiRow('Setup Est.', `Rs.${input.setupSubtotalInr}`) });
    rawLines.push({ text: asciiRow('Pre-orders', `Rs.${input.foodSubtotalInr}`) });
  }
  rawLines.push(
    { text: POS_DOUBLE_DIVIDER },
    { text: asciiRow('ESTIMATED TOTAL', `Rs.${input.estimatedTotalInr}`), bold: true },
    { text: POS_DOUBLE_DIVIDER },
    { text: 'NO PAYMENT COLLECTED', align: 'center', bold: true },
    { text: 'PROVISIONAL SLIP ONLY', align: 'center' },
  );

  const lines: PrinterTicketLine[] = [];
  for (const entry of rawLines) {
    lines.push(...wrapPrinterLine(entry));
  }

  const html = `
    <div class="rcpt rcpt-58mm">
      <div class="rcpt-brand center">
        <div class="rcpt-brand-name bold">RD GAME ZONE</div>
        <div class="rcpt-doc-type bold">SESSION SLIP &mdash; NOT FINAL BILL</div>
      </div>
      <div class="divider"></div>
      <div class="rcpt-section rcpt-meta">
        <div class="row rcpt-kv"><span class="rcpt-k">Printed</span><span class="rcpt-v">${escapeHtml(printedAtDisplay)}</span></div>
        ${input.tokenDisplay ? `<div class="row rcpt-kv"><span class="rcpt-k">Token</span><strong class="rcpt-v">${escapeHtml(input.tokenDisplay)}</strong></div>` : ''}
        ${customerName ? `<div class="row rcpt-kv"><span class="rcpt-k">Customer</span><strong class="rcpt-v">${escapeHtml(customerName)}</strong></div>` : ''}
        ${customerPhone ? `<div class="row rcpt-kv"><span class="rcpt-k">Mobile</span><span class="rcpt-v">${escapeHtml(customerPhone)}</span></div>` : ''}
        ${input.memberCode ? `<div class="row rcpt-kv"><span class="rcpt-k">Member ID</span><strong class="rcpt-v">${escapeHtml(input.memberCode)}</strong></div>` : ''}
      </div>
      <div class="divider"></div>
      <div class="rcpt-sec-title bold">FIXED-TIME SETUPS</div>
      ${input.setups.map((s) => `
        <div class="rcpt-item-block">
          <div class="rcpt-line-name bold">${escapeHtml(s.stationName)}${s.stationCode ? ` (${escapeHtml(s.stationCode)})` : ''}</div>
          <div class="row rcpt-line-pricing rcpt-line-total-row">
            <span class="rcpt-line-qty">${formatDurationMinutes(s.durationMinutes)} &middot; ${s.playerCount}P</span>
            <strong class="rcpt-line-amt">${s.estimatedAmountInr !== null ? `Est &#8377;${s.estimatedAmountInr}` : 'At checkout'}</strong>
          </div>
        </div>
      `).join('')}
      ${input.preOrderItems.length > 0 ? `
        <div class="divider"></div>
        <div class="rcpt-sec-title bold">PRE-ORDER ITEMS</div>
        ${input.preOrderItems.map((item) => `
          <div class="rcpt-item-block">
            <div class="rcpt-line-name bold">${escapeHtml(item.name)} [Pre-order]</div>
            <div class="row rcpt-line-pricing rcpt-line-total-row">
              <span class="rcpt-line-qty">${item.quantity} &times; &#8377;${item.unitPriceInr}</span>
              <strong class="rcpt-line-amt">&#8377;${item.lineTotalInr}</strong>
            </div>
          </div>
        `).join('')}
      ` : ''}
      <div class="divider"></div>
      <div class="rcpt-section rcpt-totals">
        ${input.setups.length > 0 && input.preOrderItems.length > 0 ? `
          <div class="row rcpt-subtotal-row"><span>Setup Est.</span><strong class="rcpt-v">&#8377;${input.setupSubtotalInr}</strong></div>
          <div class="row rcpt-subtotal-row"><span>Pre-orders</span><strong class="rcpt-v">&#8377;${input.foodSubtotalInr}</strong></div>
        ` : ''}
        <div class="double-divider"></div>
        <div class="row rcpt-grand-total">
          <span>EST. TOTAL</span>
          <strong class="rcpt-v">&#8377;${input.estimatedTotalInr}</strong>
        </div>
      </div>
      <div class="double-divider"></div>
      <div class="rcpt-footer center bold">NO PAYMENT COLLECTED &middot; PROVISIONAL SLIP</div>
    </div>
  `;

  return {
    title: 'RD GAME ZONE - SESSION SLIP',
    html,
    lines,
    isReprint: false,
    printedAtIso,
    printedAtDisplay,
  };
}
