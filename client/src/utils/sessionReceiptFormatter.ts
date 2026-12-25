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

export type SessionReceiptThemeId = 'classic' | 'clean' | 'compact' | 'modern';

export interface SessionReceiptThemeMeta {
  readonly id: SessionReceiptThemeId;
  readonly label: string;
  readonly description: string;
  readonly paperTag: string;
}

export const SESSION_RECEIPT_THEMES: readonly SessionReceiptThemeMeta[] = [
  {
    id: 'classic',
    label: 'Classic Thermal',
    description: 'Compact monospace',
    paperTag: '58mm',
  },
  {
    id: 'clean',
    label: 'Clean Receipt',
    description: 'Modern hierarchy',
    paperTag: '58mm',
  },
  {
    id: 'compact',
    label: 'Compact Mini',
    description: 'Small paper-saver',
    paperTag: '58mm MINI',
  },
  {
    id: 'modern',
    label: 'Modern Dark',
    description: 'Bold header band',
    paperTag: '58mm',
  },
] as const;

export const DEFAULT_SESSION_RECEIPT_THEME: SessionReceiptThemeId = 'classic';

export function resolveSessionReceiptTheme(
  candidate?: string | null,
): SessionReceiptThemeId {
  if (
    candidate === 'classic' ||
    candidate === 'clean' ||
    candidate === 'compact' ||
    candidate === 'modern'
  ) {
    return candidate;
  }
  return DEFAULT_SESSION_RECEIPT_THEME;
}

export interface SessionBillReceiptOptions {
  /** Retained for caller/audit compatibility; never rendered inside receipt content. */
  readonly isReprint?: boolean;
  readonly includeLogo?: boolean;
  readonly printedAtIso?: string;
  /** Visual 58mm receipt layout theme. Defaults to `'classic'`. */
  readonly theme?: SessionReceiptThemeId;
}

export interface FormattedSessionBillReceipt {
  readonly title: string;
  readonly html: string;
  readonly lines: readonly PrinterTicketLine[];
  readonly isReprint: boolean;
  readonly theme: SessionReceiptThemeId;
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

function extractBillPresentation(bill: SessionBill) {
  const createdParts = formatIstParts(bill.createdAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const tokenText = bill.tokenDisplay
    ? (bill.tokenDisplay.startsWith('#') ? bill.tokenDisplay : `#${bill.tokenDisplay}`)
    : bill.tokenNumber
      ? `#${String(bill.tokenNumber).padStart(3, '0')}`
      : '—';
  const rawTokenText = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '—');
  const customerName = (bill.customerNameSnapshot || '').trim() || 'Walk-in Guest';
  const customerPhone = (bill.customerPhoneSnapshot || '').trim();
  const setupDisplay = bill.playerCountSnapshot > 0
    ? `${bill.setupNameSnapshot} (${bill.playerCountSnapshot}P)`
    : bill.setupNameSnapshot;
  const adjustmentInr = bill.finalTotalInr - (bill.gameplayAmountInr + bill.foodSubtotalInr);
  const isDraftPreview = bill.billNumber === 'PREVIEW' || !bill.billNumber.trim();
  const billNumberDisplay = isDraftPreview ? 'RECEIPT PREVIEW' : bill.billNumber;

  return {
    billDate,
    billTime,
    tokenText,
    rawTokenText,
    customerName,
    customerPhone,
    setupDisplay,
    adjustmentInr,
    isDraftPreview,
    billNumberDisplay,
  };
}

function renderClassicThermalHtml(bill: SessionBill, includeLogo: boolean): string {
  const p = extractBillPresentation(bill);
  return `
    <div class="rcpt rcpt-theme-classic" data-receipt-theme="classic">
      <div class="rcpt-brand center">
        ${includeLogo ? '<div class="rcpt-logo-wrap"><img src="/logo-256.png" alt="RD Game Zone" class="rcpt-logo" /></div>' : ''}
        <div class="rcpt-brand-name bold large">RD GAME ZONE</div>
        <div class="rcpt-tagline">NO GAMER NO ENTRY</div>
        <div class="rcpt-doc-type bold">SESSION BILL</div>
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="row rcpt-kv"><span class="rcpt-k">Bill ID</span><strong class="rcpt-v">${escapeHtml(p.billNumberDisplay)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Token</span><strong class="rcpt-v">${escapeHtml(p.rawTokenText)}</strong></div>
        <div class="row rcpt-kv"><span class="rcpt-k">Date</span><span class="rcpt-v">${escapeHtml(p.billDate)}</span></div>
        ${p.billTime ? `<div class="row rcpt-kv"><span class="rcpt-k">Time</span><span class="rcpt-v">${escapeHtml(p.billTime)}</span></div>` : ''}
      </div>

      <div class="divider"></div>

      <div class="rcpt-section">
        <div class="rcpt-sec-title bold">SESSION DETAILS</div>
        <div class="row rcpt-kv"><span class="rcpt-k">Customer</span><strong class="rcpt-v">${escapeHtml(p.customerName)}</strong></div>
        ${p.customerPhone ? `<div class="row rcpt-kv"><span class="rcpt-k">Phone</span><span class="rcpt-v">${escapeHtml(p.customerPhone)}</span></div>` : ''}
        <div class="row rcpt-kv"><span class="rcpt-k">Setup</span><strong class="rcpt-v">${escapeHtml(p.setupDisplay)}</strong></div>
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
        ${p.adjustmentInr !== 0 ? `<div class="row rcpt-kv"><span class="rcpt-k">Adjustment</span><strong class="rcpt-v">${formatInrSignedHtml(p.adjustmentInr)}</strong></div>` : ''}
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

function renderCleanReceiptHtml(bill: SessionBill): string {
  const p = extractBillPresentation(bill);
  return `
    <div class="rcpt rcpt-theme-clean" data-receipt-theme="clean">
      <div class="rcpt-clean-header">
        <div>
          <div class="rcpt-clean-brand">RD GAME ZONE</div>
          <div class="rcpt-clean-tagline">NO GAMER NO ENTRY</div>
        </div>
        <span class="rcpt-clean-badge">RECEIPT</span>
      </div>

      <div class="rcpt-clean-meta-grid">
        <div>
          <div class="rcpt-clean-meta-label">Station</div>
          <div class="rcpt-clean-meta-strong">${escapeHtml(bill.setupNameSnapshot)}</div>
        </div>
        <div class="right">
          <div class="rcpt-clean-meta-label">Token</div>
          <div class="rcpt-clean-meta-mono">${escapeHtml(p.tokenText)}</div>
        </div>
        <div>
          <div class="rcpt-clean-meta-label">Player</div>
          <div class="rcpt-clean-meta-val">${escapeHtml(p.customerName)}</div>
        </div>
        <div class="right">
          <div class="rcpt-clean-meta-label">Duration</div>
          <div class="rcpt-clean-meta-mono">${escapeHtml(bill.actualDurationDisplay)}</div>
        </div>
        ${!p.isDraftPreview ? `
        <div class="rcpt-clean-meta-span">
          <div class="rcpt-clean-meta-label">Bill ID</div>
          <div class="rcpt-clean-meta-mono">${escapeHtml(p.billNumberDisplay)}</div>
        </div>` : ''}
      </div>

      ${bill.items.length > 0 ? `
      <div class="rcpt-clean-items">
        ${bill.items.map((item) => `
          <div class="rcpt-clean-item-row">
            <span>${item.quantity}&times; ${escapeHtml(item.foodNameSnapshot)}${item.itemTypeSnapshot === 'ADD_ON' ? ' (Add-on)' : ''}</span>
            <span class="rcpt-clean-amt">&#8377;${item.lineTotalInr}</span>
          </div>
        `).join('')}
      </div>` : `
      <div class="rcpt-clean-items">
        <div class="rcpt-clean-empty">No food items ordered</div>
      </div>`}

      <div class="rcpt-clean-totals">
        <div class="rcpt-clean-sum-row">
          <span>Game Charge</span>
          <span class="rcpt-clean-amt">&#8377;${bill.gameplayAmountInr}</span>
        </div>
        <div class="rcpt-clean-sum-row">
          <span>Food Subtotal</span>
          <span class="rcpt-clean-amt">&#8377;${bill.foodSubtotalInr}</span>
        </div>
        ${p.adjustmentInr !== 0 ? `
        <div class="rcpt-clean-sum-row">
          <span>Adjustment</span>
          <span class="rcpt-clean-amt">${formatInrSignedHtml(p.adjustmentInr)}</span>
        </div>` : ''}
        <div class="rcpt-clean-grand-pill">
          <span class="rcpt-clean-grand-label">TOTAL PAID</span>
          <span class="rcpt-clean-grand-val">&#8377;${bill.finalTotalInr}</span>
        </div>
      </div>

      <div class="rcpt-clean-footer">
        ${escapeHtml(p.billDate)}${p.billTime ? ` · ${escapeHtml(p.billTime)}` : ''} · Thank you for playing
      </div>
    </div>
  `;
}

function renderCompactMiniHtml(bill: SessionBill): string {
  const p = extractBillPresentation(bill);
  const inlineItems = bill.items.length > 0
    ? bill.items.map((item) => `${item.quantity}x ${item.foodNameSnapshot}`).join(' · ')
    : '';

  return `
    <div class="rcpt rcpt-theme-compact" data-receipt-theme="compact">
      <div class="rcpt-mini-header">
        <div>
          <div class="rcpt-mini-brand">RD GAME ZONE</div>
          <div class="rcpt-mini-tagline">NO GAMER NO ENTRY</div>
        </div>
        <span class="rcpt-mini-badge">RECEIPT</span>
      </div>

      <div class="rcpt-mini-meta">
        <span>${escapeHtml(p.tokenText)} · ${escapeHtml(bill.setupNameSnapshot)}</span>
        <span>${escapeHtml(bill.actualDurationDisplay)}</span>
      </div>

      <div class="rcpt-mini-lines">
        ${!p.isDraftPreview ? `
        <div class="rcpt-mini-row">
          <span>${escapeHtml(p.billNumberDisplay)}</span>
          <span>${escapeHtml(p.billDate)}</span>
        </div>` : ''}
        ${bill.items.length > 0 ? `
        <div class="rcpt-mini-row">
          <span class="rcpt-mini-item-summary">${escapeHtml(inlineItems)}</span>
          <span class="rcpt-mini-amt">&#8377;${bill.foodSubtotalInr}</span>
        </div>` : ''}
        <div class="rcpt-mini-row">
          <span>Game Charge</span>
          <span class="rcpt-mini-amt">&#8377;${bill.gameplayAmountInr}</span>
        </div>
        ${p.adjustmentInr !== 0 ? `
        <div class="rcpt-mini-row">
          <span>Adjustment</span>
          <span class="rcpt-mini-amt">${formatInrSignedHtml(p.adjustmentInr)}</span>
        </div>` : ''}
      </div>

      <div class="rcpt-mini-total">
        <span>TOTAL</span>
        <span class="rcpt-mini-total-amt">&#8377;${bill.finalTotalInr}</span>
      </div>
    </div>
  `;
}

function renderModernDarkHtml(bill: SessionBill): string {
  const p = extractBillPresentation(bill);
  const pillText = p.isDraftPreview
    ? `RECEIPT · ${p.tokenText}`
    : `${p.billNumberDisplay} · ${p.tokenText}`;

  return `
    <div class="rcpt rcpt-theme-modern" data-receipt-theme="modern">
      <div class="rcpt-modern-hero">
        <div class="rcpt-modern-brand">RD GAME ZONE</div>
        <div class="rcpt-modern-tagline">NO GAMER NO ENTRY</div>
        <span class="rcpt-modern-pill">${escapeHtml(pillText)}</span>
      </div>

      <div class="rcpt-modern-body">
        <div class="rcpt-modern-section">
          <div class="rcpt-modern-kv"><span>Station</span><strong>${escapeHtml(bill.setupNameSnapshot)}</strong></div>
          <div class="rcpt-modern-kv"><span>Customer</span><span>${escapeHtml(p.customerName)}</span></div>
          <div class="rcpt-modern-kv"><span>Play Time</span><span class="rcpt-modern-mono">${escapeHtml(bill.actualDurationDisplay)}</span></div>
        </div>

        ${bill.items.length > 0 ? `
        <div class="rcpt-modern-section">
          ${bill.items.map((item) => `
            <div class="rcpt-modern-kv">
              <span>${item.quantity}&times; ${escapeHtml(item.foodNameSnapshot)}${item.itemTypeSnapshot === 'ADD_ON' ? ' (Add-on)' : ''}</span>
              <span class="rcpt-modern-mono">&#8377;${item.lineTotalInr}</span>
            </div>
          `).join('')}
        </div>` : `
        <div class="rcpt-modern-section">
          <div class="rcpt-modern-empty">No food items ordered</div>
        </div>`}

        <div class="rcpt-modern-sums">
          <div class="rcpt-modern-kv"><span>Game Charge</span><span class="rcpt-modern-mono">&#8377;${bill.gameplayAmountInr}</span></div>
          <div class="rcpt-modern-kv"><span>Food Subtotal</span><span class="rcpt-modern-mono">&#8377;${bill.foodSubtotalInr}</span></div>
          ${p.adjustmentInr !== 0 ? `<div class="rcpt-modern-kv"><span>Adjustment</span><span class="rcpt-modern-mono">${formatInrSignedHtml(p.adjustmentInr)}</span></div>` : ''}
        </div>

        <div class="rcpt-modern-total-bar">
          <span class="rcpt-modern-total-label">TOTAL</span>
          <span class="rcpt-modern-total-amt">&#8377;${bill.finalTotalInr}</span>
        </div>

        <div class="rcpt-modern-footer">
          ${escapeHtml(p.billDate)} · THANK YOU
        </div>
      </div>
    </div>
  `;
}

export function formatSessionBillHtml(
  bill: SessionBill,
  options: SessionBillReceiptOptions = {},
): string {
  const theme = resolveSessionReceiptTheme(options.theme);
  const includeLogo = options.includeLogo ?? true;
  if (theme === 'clean') {
    return renderCleanReceiptHtml(bill);
  }
  if (theme === 'compact') {
    return renderCompactMiniHtml(bill);
  }
  if (theme === 'modern') {
    return renderModernDarkHtml(bill);
  }
  return renderClassicThermalHtml(bill, includeLogo);
}

export function formatSessionBillEscPos(
  bill: SessionBill,
  options: SessionBillReceiptOptions = {},
): PrinterTicketLine[] {
  const theme = resolveSessionReceiptTheme(options.theme);
  const p = extractBillPresentation(bill);
  const createdParts = formatIstParts(bill.createdAtIso);
  const billDate = createdParts?.dateDisplay ?? bill.businessDate;
  const billTime = createdParts?.timeDisplay ?? '';
  const tokenRaw = bill.tokenDisplay || (bill.tokenNumber ? `#${String(bill.tokenNumber).padStart(3, '0')}` : '-');
  const rawLines: PrinterTicketLine[] = [];

  if (theme === 'compact') {
    rawLines.push(
      { text: 'RD GAME ZONE', align: 'center', bold: true },
      { text: 'NO GAMER NO ENTRY', align: 'center' },
      { text: DIVIDER },
      { text: asciiRow(`${tokenRaw} ${bill.setupNameSnapshot}`, bill.actualDurationDisplay), bold: true },
    );
    if (!p.isDraftPreview) {
      rawLines.push({ text: asciiRow(bill.billNumber, billDate) });
    }
    rawLines.push({ text: DIVIDER });
    if (bill.items.length > 0) {
      const compactFood = bill.items.map((i) => `${i.quantity}x ${i.foodNameSnapshot}`).join(', ');
      rawLines.push({ text: compactFood });
      rawLines.push({ text: asciiRow('Food Subtotal', `Rs.${bill.foodSubtotalInr}`) });
    }
    rawLines.push({ text: asciiRow('Game Charge', `Rs.${bill.gameplayAmountInr}`) });
    if (p.adjustmentInr !== 0) {
      rawLines.push({ text: asciiRow('Adjustment', formatInrSignedAscii(p.adjustmentInr)) });
    }
    rawLines.push(
      { text: DOUBLE_DIVIDER },
      { text: asciiRow('TOTAL', `Rs.${bill.finalTotalInr}`), bold: true },
      { text: 'THANK YOU!', align: 'center' },
    );
  } else {
    rawLines.push(
      ...(theme === 'modern' ? [{ text: DOUBLE_DIVIDER }] : []),
      { text: 'RD GAME ZONE', align: 'center', large: true },
      { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
      { text: theme === 'clean' ? 'RECEIPT' : 'SESSION BILL', align: 'center', bold: true },
      { text: theme === 'modern' ? DOUBLE_DIVIDER : DIVIDER },
      { text: asciiRow('Bill ID:', bill.billNumber), bold: true },
      { text: asciiRow('Token:', tokenRaw), bold: true },
      { text: asciiRow('Date:', billDate) },
    );

    if (billTime) {
      rawLines.push({ text: asciiRow('Time:', billTime) });
    }

    rawLines.push(
      { text: DIVIDER },
      { text: 'SESSION DETAILS', bold: true },
      { text: asciiRow('Customer:', p.customerName) },
    );

    if (p.customerPhone) {
      rawLines.push({ text: asciiRow('Phone:', p.customerPhone) });
    }

    rawLines.push(
      { text: asciiRow('Setup:', p.setupDisplay) },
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

    if (p.adjustmentInr !== 0) {
      rawLines.push({ text: asciiRow('Adjustment:', formatInrSignedAscii(p.adjustmentInr)) });
    }

    rawLines.push(
      { text: DOUBLE_DIVIDER },
      { text: asciiRow(theme === 'clean' ? 'TOTAL PAID' : 'TOTAL AMOUNT', `Rs.${bill.finalTotalInr}`), bold: true },
      { text: DOUBLE_DIVIDER },
      { text: 'THANK YOU FOR GAMING!', align: 'center', bold: true },
    );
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
  const theme = resolveSessionReceiptTheme(options.theme);
  const printedAtIso = resolvePrintedAtIso(options.printedAtIso);
  const resolved: SessionBillReceiptOptions = {
    ...options,
    theme,
    printedAtIso,
  };
  const printedDisplay = formatIstParts(printedAtIso)?.dateTimeDisplay ?? printedAtIso;

  return {
    title: `RD GAME ZONE - ${bill.billNumber}`,
    html: formatSessionBillHtml(bill, resolved),
    lines: formatSessionBillEscPos(bill, resolved),
    isReprint,
    theme,
    printedAtIso,
    printedAtDisplay: printedDisplay,
  };
}

/**
 * Pure helper to construct a non-persisted SessionBill preview model from live checkout state.
 * Uses `PREVIEW` instead of generating a fake SB- bill ID.
 */
export function buildPreviewSessionBill(params: {
  sessionId: string;
  stationId: string;
  setupName: string;
  setupTitle?: string;
  platform?: string;
  playerCount: number;
  customerName?: string | null;
  customerPhone?: string | null;
  tokenDisplay?: string | null;
  actualPlayedSeconds: number;
  actualDurationDisplay: string;
  totalPauseSeconds: number;
  gameplayAmountInr: number;
  foodSubtotalInr: number;
  createdAtIso: string;
  items: ReadonlyArray<{
    foodItemId: string;
    foodName: string;
    categoryLabel?: string | null;
    itemType?: string | null;
    unitPriceInr: number;
    bookingQuantity: number;
    sessionQuantity: number;
    quantity: number;
    lineTotalInr: number;
  }>;
}): SessionBill {
  const createdAtIso = resolvePrintedAtIso(params.createdAtIso);
  const businessDate = createdAtIso.slice(0, 10);
  const finalTotalInr = params.gameplayAmountInr + params.foodSubtotalInr;

  return {
    id: `preview-${params.sessionId}`,
    billNumber: 'PREVIEW',
    sessionId: params.sessionId,
    bookingId: null,
    bookingGroupId: null,
    bookingFoodClaimed: false,
    businessDate,
    tokenNumber: null,
    tokenDisplay: params.tokenDisplay ?? null,
    stationId: params.stationId,
    setupNameSnapshot: params.setupName,
    setupTitleSnapshot: params.setupTitle ?? params.setupName,
    platformSnapshot: params.platform ?? '',
    playerCountSnapshot: params.playerCount,
    customerNameSnapshot: params.customerName?.trim() || 'Walk-in Guest',
    customerPhoneSnapshot: params.customerPhone?.trim() || null,
    actualPlayedSeconds: params.actualPlayedSeconds,
    actualDurationDisplay: params.actualDurationDisplay,
    totalPauseSecondsSnapshot: params.totalPauseSeconds,
    foodSubtotalInr: params.foodSubtotalInr,
    gameplayAmountInr: params.gameplayAmountInr,
    finalTotalInr,
    currency: 'INR',
    printStatus: 'NOT_PRINTED',
    lastPrintJobId: null,
    printAttempts: 0,
    printedAtIso: null,
    lastPrintError: null,
    createdBy: '',
    createdAtIso,
    items: params.items.map((item, idx) => ({
      id: `preview-item-${item.foodItemId}-${idx}`,
      billId: `preview-${params.sessionId}`,
      foodItemId: item.foodItemId,
      foodNameSnapshot: item.foodName,
      categorySnapshot: 'SNACKS',
      categoryLabelSnapshot: item.categoryLabel || 'Food',
      categoryIdSnapshot: '',
      itemTypeSnapshot: item.itemType === 'ADD_ON' ? 'ADD_ON' : 'FOOD',
      unitPriceSnapshotInr: item.unitPriceInr,
      bookingQuantity: item.bookingQuantity,
      sessionQuantity: item.sessionQuantity,
      quantity: item.quantity,
      lineTotalInr: item.lineTotalInr,
      sourceBookingId: null,
      sourceSessionOrderIds: [],
      sortOrder: idx + 1,
      createdAtIso,
    })),
  };
}
