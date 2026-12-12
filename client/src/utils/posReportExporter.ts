import type {
  PosBill,
  PosCategoryRevenueRow,
  PosDailyFinancialRow,
  PosFinancialsReport,
  PosSetupRevenueRow,
} from '@rd-dashboard/shared';

const IST_TIME_ZONE = 'Asia/Kolkata';

export type PosExportFormat = 'pdf' | 'excel' | 'csv';

export type PosCsvExportType =
  | 'bill_details'
  | 'cash_transactions'
  | 'upi_transactions'
  | 'setup_revenue';

export interface PosExportValidationResult {
  readonly isConsistent: boolean;
  readonly expectedTotalInr: number;
  readonly receivedTotalInr: number;
  readonly cashTotalInr: number;
  readonly upiTotalInr: number;
  readonly billCount: number;
  readonly suppliedBillCount: number;
  readonly warnings: readonly string[];
}

export class PosExportConsistencyError extends Error {
  readonly validation: PosExportValidationResult;

  constructor(message: string, validation: PosExportValidationResult) {
    super(message);
    this.name = 'PosExportConsistencyError';
    this.validation = validation;
  }
}

export interface PosReportExportOptions {
  readonly financials: PosFinancialsReport;
  readonly bills?: readonly PosBill[];
  readonly generatedAtIso?: string;
  readonly variant?: 'summary' | 'detailed';
  readonly logoDataUrl?: string | null;
  readonly includeBom?: boolean;
  readonly csvType?: PosCsvExportType;
}

export interface PosExportResult {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
  readonly content?: string;
  readonly validation: PosExportValidationResult;
}

interface PaymentLedgerExportRow {
  readonly paymentId: string;
  readonly billId: string;
  readonly billNumber: string;
  readonly businessDate: string;
  readonly recordedAtIso: string;
  readonly entryType: string;
  readonly method: 'CASH' | 'UPI';
  readonly amountInr: number;
  readonly customerName: string;
  readonly actorUid: string;
  readonly mutationId: string;
}

export function getIstTodayIso(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

export function formatIstReportDate(isoDate: string | null | undefined): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return isoDate || 'N/A';
  }
  const date = new Date(`${isoDate}T00:00:00+05:30`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

export function formatIstReportTimestamp(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return isoTimestamp;
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIME_ZONE,
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${formatted} IST`;
}

export function formatIstDateRangeLabel(financials: PosFinancialsReport): string {
  if (financials.startDate && financials.endDate) {
    if (financials.startDate === financials.endDate) {
      return formatIstReportDate(financials.startDate);
    }
    return `${formatIstReportDate(financials.startDate)} to ${formatIstReportDate(financials.endDate)}`;
  }
  if (financials.startDate) {
    return `From ${formatIstReportDate(financials.startDate)}`;
  }
  if (financials.endDate) {
    return `Up to ${formatIstReportDate(financials.endDate)}`;
  }
  return 'All Recorded Dates';
}

export function getPosReportFilename(
  financials: PosFinancialsReport,
  format: PosExportFormat,
  csvType: PosCsvExportType = 'bill_details',
  nowMs: number = Date.now(),
): string {
  const dateSlug = financials.startDate && financials.endDate
    ? financials.startDate === financials.endDate
      ? financials.startDate
      : `${financials.startDate}_to_${financials.endDate}`
    : `All_Dates_${getIstTodayIso(nowMs)}`;

  if (format === 'pdf') {
    return `RD_Game_Zone_POS_Report_${dateSlug}.pdf`;
  }
  if (format === 'excel') {
    return `RD_Game_Zone_POS_Report_${dateSlug}.xlsx`;
  }

  const csvSlugMap: Record<PosCsvExportType, string> = {
    bill_details: 'Bill_Details',
    cash_transactions: 'Cash_Transactions',
    upi_transactions: 'UPI_Transactions',
    setup_revenue: 'Setup_Revenue',
  };
  return `RD_Game_Zone_POS_${csvSlugMap[csvType]}_${dateSlug}.csv`;
}

export function formatInrAscii(amountInr: number): string {
  const safe = Math.trunc(Number(amountInr) || 0);
  return `Rs. ${safe.toLocaleString('en-IN')}`;
}

export function sanitizeSpreadsheetText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.length === 0) return '';
  const firstCode = str.charCodeAt(0);
  const firstChar = str[0];
  const trimmedFirst = str.trimStart()[0];
  if (
    firstCode < 32
    || firstChar === '='
    || firstChar === '+'
    || firstChar === '-'
    || firstChar === '@'
    || trimmedFirst === '='
    || trimmedFirst === '+'
    || trimmedFirst === '-'
    || trimmedFirst === '@'
  ) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(rawValue: string | number | null | undefined, isNumeric = false): string {
  if (rawValue === null || rawValue === undefined) return '';
  if (isNumeric && typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return '0';
    return String(Math.trunc(rawValue));
  }
  const safe = sanitizeSpreadsheetText(rawValue);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function toExcelUtcDate(isoDate: string): Date | string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function validatePosExportConsistency(
  financials: PosFinancialsReport,
  bills?: readonly PosBill[],
  options: { readonly requireCompleteBills?: boolean } = {},
): PosExportValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (financials.startDate && financials.endDate && financials.startDate > financials.endDate) {
    errors.push(
      `Invalid export date range: startDate (${financials.startDate}) cannot be after endDate (${financials.endDate}).`,
    );
  }

  if (financials.totalCashInr + financials.totalUpiInr !== financials.totalReceivedInr) {
    errors.push(
      `Cash (${financials.totalCashInr}) + UPI (${financials.totalUpiInr}) does not equal Total Received (${financials.totalReceivedInr}).`,
    );
  }
  if (financials.totalReceivedInr !== financials.totalBilledSalesInr) {
    errors.push(
      `Total Received (${financials.totalReceivedInr}) does not equal Total Sales (${financials.totalBilledSalesInr}).`,
    );
  }
  if (financials.paymentBreakdown.ledgerCashInr !== financials.totalCashInr) {
    errors.push(
      `Cash ledger total (${financials.paymentBreakdown.ledgerCashInr}) diverges from bill Cash total (${financials.totalCashInr}).`,
    );
  }
  if (financials.paymentBreakdown.ledgerUpiInr !== financials.totalUpiInr) {
    errors.push(
      `UPI ledger total (${financials.paymentBreakdown.ledgerUpiInr}) diverges from bill UPI total (${financials.totalUpiInr}).`,
    );
  }

  const expectedFoodFromRevenue = financials.foodRevenue
    ? financials.foodRevenue.reduce((sum, r) => sum + r.totalRevenueInr, 0)
    : undefined;
  const expectedFoodFromBills = bills
    ? bills.reduce((sum, b) => sum + (b.foodSubtotalInr ?? (b.foodItems ?? []).reduce((s, f) => s + f.lineTotalInr, 0)), 0)
    : undefined;
  const expectedFoodSales =
    financials.totalFoodSalesInr ?? expectedFoodFromRevenue ?? expectedFoodFromBills ?? 0;
  const expectedSetupSales =
    financials.totalSetupSalesInr ?? (financials.totalBilledSalesInr - expectedFoodSales);

  if (expectedSetupSales + expectedFoodSales !== financials.totalBilledSalesInr) {
    errors.push(
      `Setup Sales (${expectedSetupSales}) + Food Sales (${expectedFoodSales}) does not equal Total Sales (${financials.totalBilledSalesInr}).`,
    );
  }

  if (financials.setupRevenue.length > 0) {
    const setupSum = financials.setupRevenue.reduce((sum, r) => sum + r.totalRevenueInr, 0);
    if (setupSum !== expectedSetupSales) {
      errors.push(
        `Setup-wise revenue sum (${setupSum}) does not equal Setup Sales (${expectedSetupSales}).`,
      );
    }
  }

  if (financials.foodRevenue && financials.foodRevenue.length > 0) {
    const foodSum = financials.foodRevenue.reduce((sum, r) => sum + r.totalRevenueInr, 0);
    if (foodSum !== expectedFoodSales) {
      errors.push(
        `Food-wise revenue sum (${foodSum}) does not equal Food Sales (${expectedFoodSales}).`,
      );
    }
  }

  if (financials.categoryRevenue.length > 0) {
    const catSum = financials.categoryRevenue.reduce((sum, r) => sum + r.totalRevenueInr, 0);
    if (catSum !== financials.totalBilledSalesInr) {
      errors.push(
        `Category-wise revenue sum (${catSum}) does not equal Total Sales (${financials.totalBilledSalesInr}).`,
      );
    }
  }

  if (financials.dailyBreakdown.length > 0) {
    const dailySales = financials.dailyBreakdown.reduce((sum, d) => sum + d.totalBilledSalesInr, 0);
    const dailyCash = financials.dailyBreakdown.reduce((sum, d) => sum + d.totalCashInr, 0);
    const dailyUpi = financials.dailyBreakdown.reduce((sum, d) => sum + d.totalUpiInr, 0);
    const dailyBills = financials.dailyBreakdown.reduce((sum, d) => sum + d.billCount, 0);
    if (
      dailySales !== financials.totalBilledSalesInr
      || dailyCash !== financials.totalCashInr
      || dailyUpi !== financials.totalUpiInr
      || dailyBills !== financials.billCount
    ) {
      errors.push('Daily breakdown totals do not reconcile with period totals.');
    }
  }

  const seenIds = new Set<string>();
  const seenNumbers = new Set<string>();
  let suppliedBillSales = 0;
  let suppliedBillCash = 0;
  let suppliedBillUpi = 0;

  if (bills) {
    for (const bill of bills) {
      if (seenIds.has(bill.id) || seenNumbers.has(bill.billNumber)) {
        errors.push(`Duplicate bill record detected in export input: ${bill.billNumber} (${bill.id}).`);
        break;
      }
      seenIds.add(bill.id);
      seenNumbers.add(bill.billNumber);

      if (
        bill.cashAmountInr + bill.upiAmountInr !== bill.totalReceivedInr
        || bill.totalReceivedInr !== bill.totalAmountInr
      ) {
        errors.push(
          `Bill ${bill.billNumber} payment total (${bill.cashAmountInr} Cash + ${bill.upiAmountInr} UPI = ${bill.totalReceivedInr}) does not match Bill Total (${bill.totalAmountInr}).`,
        );
      }
      if (bill.payments.length > 0) {
        const payCash = bill.payments
          .filter((p) => p.method === 'CASH')
          .reduce((acc, p) => acc + p.amountInr, 0);
        const payUpi = bill.payments
          .filter((p) => p.method === 'UPI')
          .reduce((acc, p) => acc + p.amountInr, 0);
        if (payCash !== bill.cashAmountInr || payUpi !== bill.upiAmountInr) {
          errors.push(
            `Payment ledger entries on ${bill.billNumber} (${payCash} Cash / ${payUpi} UPI) diverge from bill header (${bill.cashAmountInr} Cash / ${bill.upiAmountInr} UPI).`,
          );
        }
      }

      suppliedBillSales += bill.totalAmountInr;
      suppliedBillCash += bill.cashAmountInr;
      suppliedBillUpi += bill.upiAmountInr;
    }

    if (options.requireCompleteBills && bills.length !== financials.billCount) {
      errors.push(
        `Incomplete paginated bill list (${bills.length} of ${financials.billCount} bills) cannot be exported against full period Financials.`,
      );
    } else if (bills.length === financials.billCount) {
      if (
        suppliedBillSales !== financials.totalBilledSalesInr
        || suppliedBillCash !== financials.totalCashInr
        || suppliedBillUpi !== financials.totalUpiInr
      ) {
        errors.push(
          `Detailed bills sum (Sales=${suppliedBillSales}, Cash=${suppliedBillCash}, UPI=${suppliedBillUpi}) does not match authoritative Financials (Sales=${financials.totalBilledSalesInr}, Cash=${financials.totalCashInr}, UPI=${financials.totalUpiInr}).`,
        );
      }
    } else if (bills.length > 0 && !options.requireCompleteBills) {
      warnings.push(
        `Supplied bill rows (${bills.length}) differ from period bill count (${financials.billCount}).`,
      );
    }
  } else if (options.requireCompleteBills && financials.billCount > 0) {
    errors.push(
      `Authoritative bill records are required for this export (${financials.billCount} bills expected).`,
    );
  }

  const validation: PosExportValidationResult = {
    isConsistent: errors.length === 0,
    expectedTotalInr: financials.totalBilledSalesInr,
    receivedTotalInr: financials.totalReceivedInr,
    cashTotalInr: financials.totalCashInr,
    upiTotalInr: financials.totalUpiInr,
    billCount: financials.billCount,
    suppliedBillCount: bills?.length ?? 0,
    warnings,
  };

  if (errors.length > 0) {
    throw new PosExportConsistencyError(errors.join(' '), validation);
  }

  return validation;
}

function extractPaymentLedgerRows(
  bills: readonly PosBill[],
  method: 'CASH' | 'UPI',
): PaymentLedgerExportRow[] {
  const rows: PaymentLedgerExportRow[] = [];
  for (const bill of bills) {
    const matched = bill.payments.filter((p) => p.method === method && p.amountInr !== 0);
    if (matched.length > 0) {
      for (const payment of matched) {
        rows.push({
          paymentId: payment.id,
          billId: bill.id,
          billNumber: bill.billNumber,
          businessDate: bill.businessDate,
          recordedAtIso: payment.createdAtIso,
          entryType: payment.entryType,
          method,
          amountInr: payment.amountInr,
          customerName: bill.customerName,
          actorUid: payment.actorUid ?? '',
          mutationId: payment.mutationId ?? '',
        });
      }
      continue;
    }

    const headerAmount = method === 'CASH' ? bill.cashAmountInr : bill.upiAmountInr;
    if (bill.payments.length === 0 && headerAmount !== 0) {
      rows.push({
        paymentId: `${bill.id}-${method.toLowerCase()}`,
        billId: bill.id,
        billNumber: bill.billNumber,
        businessDate: bill.businessDate,
        recordedAtIso: bill.createdAtIso,
        entryType: 'INITIAL_PAYMENT',
        method,
        amountInr: headerAmount,
        customerName: bill.customerName,
        actorUid: bill.createdBy ?? '',
        mutationId: bill.id,
      });
    }
  }
  return rows;
}

function summarizeBillSetups(bill: PosBill): string {
  return bill.items
    .map((item) => {
      const ext = item.extensionCount > 0 ? `+${item.extensionCount * 30}m` : '';
      return `${item.setupNameSnapshot}(${item.playerCount}P,${item.initialHours}h${ext})`;
    })
    .join('; ');
}

function summarizeBillFoodItems(bill: PosBill): string {
  const foodItems = bill.foodItems ?? [];
  return foodItems
    .map((item) => `${item.foodNameSnapshot}${item.itemTypeSnapshot === 'ADD_ON' ? ' [Add-on]' : ''} x${item.quantity}`)
    .join('; ');
}

function getBillSetupSubtotal(bill: PosBill): number {
  return bill.setupSubtotalInr ?? (bill.initialSubtotalInr + bill.extensionSubtotalInr);
}

function getBillFoodSubtotal(bill: PosBill): number {
  if (bill.foodSubtotalInr !== undefined) return bill.foodSubtotalInr;
  return (bill.foodItems ?? []).reduce((sum, item) => sum + item.lineTotalInr, 0);
}

function billTotalsCounts(bill: PosBill): { players: number; hours: number; extensions: number } {
  return bill.items.reduce(
    (acc, item) => ({
      players: acc.players + item.playerCount,
      hours: acc.hours + item.initialHours,
      extensions: acc.extensions + item.extensionCount,
    }),
    { players: 0, hours: 0, extensions: 0 },
  );
}

export function exportPosFinancialsToCsv(
  options: PosReportExportOptions,
): PosExportResult & { readonly content: string } {
  const csvType: PosCsvExportType = options.csvType ?? 'bill_details';
  const includeBom = options.includeBom ?? true;
  const requireCompleteBills = csvType !== 'setup_revenue';
  const validation = validatePosExportConsistency(options.financials, options.bills, {
    requireCompleteBills,
  });

  const bills = options.bills ?? [];
  const lines: string[] = [];

  if (csvType === 'bill_details') {
    lines.push([
      'RD Bill ID',
      'Business Date',
      'Created Timestamp (IST)',
      'Customer Name',
      'Mobile Number',
      'Setups',
      'Players',
      'Initial Hours',
      '+30m Extensions',
      'Bill Total (INR)',
      'Cash Received (INR)',
      'UPI Received (INR)',
      'Total Received (INR)',
      'Payment Mode',
      'Corrections',
      'Food Items',
      'Setup Subtotal (INR)',
      'Food Subtotal (INR)',
    ].map((h) => escapeCsvCell(h)).join(','));

    for (const bill of bills) {
      const counts = billTotalsCounts(bill);
      lines.push([
        escapeCsvCell(bill.billNumber),
        escapeCsvCell(bill.businessDate),
        escapeCsvCell(formatIstReportTimestamp(bill.createdAtIso)),
        escapeCsvCell(bill.customerName),
        escapeCsvCell(bill.customerPhone || ''),
        escapeCsvCell(summarizeBillSetups(bill)),
        escapeCsvCell(counts.players, true),
        escapeCsvCell(counts.hours, true),
        escapeCsvCell(counts.extensions, true),
        escapeCsvCell(bill.totalAmountInr, true),
        escapeCsvCell(bill.cashAmountInr, true),
        escapeCsvCell(bill.upiAmountInr, true),
        escapeCsvCell(bill.totalReceivedInr, true),
        escapeCsvCell(bill.paymentMode),
        escapeCsvCell(bill.correctionCount, true),
        escapeCsvCell(summarizeBillFoodItems(bill)),
        escapeCsvCell(getBillSetupSubtotal(bill), true),
        escapeCsvCell(getBillFoodSubtotal(bill), true),
      ].join(','));
    }
  } else if (csvType === 'cash_transactions' || csvType === 'upi_transactions') {
    const method: 'CASH' | 'UPI' = csvType === 'cash_transactions' ? 'CASH' : 'UPI';
    const ledgerRows = extractPaymentLedgerRows(bills, method);

    lines.push([
      'Payment Entry ID',
      'RD Bill ID',
      'Business Date',
      'Payment Timestamp (IST)',
      'Entry Type',
      'Method',
      `${method} Amount (INR)`,
      'Customer Name',
      'Staff UID',
      'Mutation ID',
    ].map((h) => escapeCsvCell(h)).join(','));

    for (const row of ledgerRows) {
      lines.push([
        escapeCsvCell(row.paymentId),
        escapeCsvCell(row.billNumber),
        escapeCsvCell(row.businessDate),
        escapeCsvCell(formatIstReportTimestamp(row.recordedAtIso)),
        escapeCsvCell(row.entryType),
        escapeCsvCell(row.method),
        escapeCsvCell(row.amountInr, true),
        escapeCsvCell(row.customerName),
        escapeCsvCell(row.actorUid),
        escapeCsvCell(row.mutationId),
      ].join(','));
    }
  } else {
    lines.push([
      'Setup ID',
      'Setup Code',
      'Setup Name',
      'Category',
      'Bill Count',
      'Total Players',
      'Initial Hours',
      '+30m Extensions',
      'Initial Revenue (INR)',
      'Extension Revenue (INR)',
      'Total Revenue (INR)',
    ].map((h) => escapeCsvCell(h)).join(','));

    for (const setup of options.financials.setupRevenue) {
      lines.push([
        escapeCsvCell(setup.setupId),
        escapeCsvCell(setup.setupCode),
        escapeCsvCell(setup.setupName),
        escapeCsvCell(setup.categoryLabel),
        escapeCsvCell(setup.billCount, true),
        escapeCsvCell(setup.totalPlayers, true),
        escapeCsvCell(setup.totalHours, true),
        escapeCsvCell(setup.totalExtensions, true),
        escapeCsvCell(setup.initialRevenueInr, true),
        escapeCsvCell(setup.extensionRevenueInr, true),
        escapeCsvCell(setup.totalRevenueInr, true),
      ].join(','));
    }
  }

  const rawBody = `${lines.join('\r\n')}\r\n`;
  const content = includeBom ? `\uFEFF${rawBody}` : rawBody;
  const encoder = new TextEncoder();

  return {
    bytes: encoder.encode(content),
    filename: getPosReportFilename(options.financials, 'csv', csvType),
    mimeType: 'text/csv;charset=utf-8;',
    content,
    validation,
  };
}

function fitWorksheetColumnWidths(
  worksheet: {
    columns: Array<{ width?: number; eachCell?: (opts: { includeEmpty: boolean }, cb: (cell: { value: unknown }) => void) => void }>;
  },
  minWidths: readonly number[],
): void {
  worksheet.columns.forEach((col, index) => {
    let maxLen = minWidths[index] ?? 12;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const val = cell.value;
      const len = val instanceof Date ? 14 : String(val ?? '').length + 2;
      if (len > maxLen) {
        maxLen = len;
      }
    });
    col.width = Math.min(48, maxLen);
  });
}

function styleExcelHeaderRow(row: {
  height: number;
  eachCell: (cb: (cell: Record<string, unknown>) => void) => void;
}): void {
  row.height = 22;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: false };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF0284C7' } },
    };
  });
}

export async function exportPosFinancialsToExcel(
  options: PosReportExportOptions,
): Promise<PosExportResult> {
  const { financials } = options;
  const bills = options.bills ?? [];
  const generatedAtIso = options.generatedAtIso ?? new Date().toISOString();
  const validation = validatePosExportConsistency(financials, bills, {
    requireCompleteBills: true,
  });

  const excelJsModule = await import('exceljs');
  const WorkbookCtor =
    excelJsModule.Workbook
    ?? (excelJsModule.default as { Workbook?: typeof excelJsModule.Workbook } | undefined)?.Workbook;

  if (!WorkbookCtor) {
    throw new Error('Failed to load ExcelJS Workbook constructor.');
  }

  const workbook = new WorkbookCtor();
  workbook.creator = 'RD GAME ZONE POS';
  workbook.created = new Date(generatedAtIso);
  const periodLabel = formatIstDateRangeLabel(financials);

  // Sheet 1: Daily Summary
  const summarySheet = workbook.addWorksheet('Daily Summary', {
    views: [{ state: 'frozen', ySplit: 12 }],
  });
  summarySheet.columns = [
    { key: 'colA', width: 28 },
    { key: 'colB', width: 22 },
    { key: 'colC', width: 20 },
    { key: 'colD', width: 20 },
    { key: 'colE', width: 20 },
    { key: 'colF', width: 20 },
  ];

  const exportFoodSalesInr =
    financials.totalFoodSalesInr
    ?? financials.foodRevenue?.reduce((s, f) => s + f.totalRevenueInr, 0)
    ?? 0;
  const exportSetupSalesInr =
    financials.totalSetupSalesInr
    ?? (financials.totalBilledSalesInr - exportFoodSalesInr);

  summarySheet.addRow(['RD GAME ZONE — POS Financial Summary']);
  summarySheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
  summarySheet.addRow(['Report Period (IST)', periodLabel]);
  summarySheet.addRow(['Generated Timestamp', formatIstReportTimestamp(generatedAtIso)]);
  summarySheet.addRow(['Total Sales (INR)', financials.totalBilledSalesInr, 'Setup Sales (INR)', exportSetupSalesInr]);
  summarySheet.addRow(['Cash Collections (INR)', financials.totalCashInr, 'Food Sales (INR)', exportFoodSalesInr]);
  summarySheet.addRow(['UPI Collections (INR)', financials.totalUpiInr]);
  summarySheet.addRow(['Total Received (INR)', financials.totalReceivedInr]);
  summarySheet.addRow(['Confirmed Bill Count', financials.billCount]);
  summarySheet.addRow(['Full Cash Bills / Total', `${financials.paymentBreakdown.fullCashCount} bills`, financials.paymentBreakdown.fullCashTotalInr]);
  summarySheet.addRow(['Full UPI Bills / Total', `${financials.paymentBreakdown.fullUpiCount} bills`, financials.paymentBreakdown.fullUpiTotalInr]);
  summarySheet.addRow(['Cash + UPI Split Bills / Total', `${financials.paymentBreakdown.partialSplitCount} bills`, financials.paymentBreakdown.partialTotalInr]);

  for (const rowIdx of [4, 5, 6, 7]) {
    summarySheet.getCell(rowIdx, 2).numFmt = '#,##0';
    summarySheet.getCell(rowIdx, 2).font = { bold: true };
  }
  summarySheet.getCell(4, 4).numFmt = '#,##0';
  summarySheet.getCell(5, 4).numFmt = '#,##0';
  for (const rowIdx of [9, 10, 11]) {
    summarySheet.getCell(rowIdx, 3).numFmt = '#,##0';
  }

  const dailyHeaderRow = summarySheet.addRow([
    'Business Date',
    'Bill Count',
    'Total Sales (INR)',
    'Cash Received (INR)',
    'UPI Received (INR)',
    'Total Received (INR)',
    'Setup Sales (INR)',
    'Food Sales (INR)',
  ]);
  styleExcelHeaderRow(dailyHeaderRow as unknown as Parameters<typeof styleExcelHeaderRow>[0]);

  const dailyRows: readonly PosDailyFinancialRow[] = financials.dailyBreakdown;
  for (const day of dailyRows) {
    const dayFood = day.totalFoodSalesInr ?? 0;
    const daySetup = day.totalSetupSalesInr ?? (day.totalBilledSalesInr - dayFood);
    const r = summarySheet.addRow([
      toExcelUtcDate(day.businessDate),
      day.billCount,
      day.totalBilledSalesInr,
      day.totalCashInr,
      day.totalUpiInr,
      day.totalReceivedInr,
      daySetup,
      dayFood,
    ]);
    r.getCell(1).numFmt = 'dd mmm yyyy';
    r.getCell(2).numFmt = '#,##0';
    r.getCell(3).numFmt = '#,##0';
    r.getCell(4).numFmt = '#,##0';
    r.getCell(5).numFmt = '#,##0';
    r.getCell(6).numFmt = '#,##0';
    r.getCell(7).numFmt = '#,##0';
    r.getCell(8).numFmt = '#,##0';
  }
  summarySheet.autoFilter = `A12:H${12 + dailyRows.length}`;
  fitWorksheetColumnWidths(summarySheet as unknown as Parameters<typeof fitWorksheetColumnWidths>[0], [28, 16, 20, 20, 20, 20, 18, 18]);

  // Sheet 2: Bill Details
  const billsSheet = workbook.addWorksheet('Bill Details', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const billHeader = billsSheet.addRow([
    'RD Bill ID',
    'Business Date',
    'Created Time (IST)',
    'Customer Name',
    'Mobile Number',
    'Setups',
    'Players',
    'Initial Hours',
    '+30m Ext',
    'Bill Total (INR)',
    'Cash (INR)',
    'UPI (INR)',
    'Total Received (INR)',
    'Payment Mode',
    'Food Items',
    'Setup Subtotal (INR)',
    'Food Subtotal (INR)',
  ]);
  styleExcelHeaderRow(billHeader as unknown as Parameters<typeof styleExcelHeaderRow>[0]);

  for (const bill of bills) {
    const counts = billTotalsCounts(bill);
    const r = billsSheet.addRow([
      bill.billNumber,
      toExcelUtcDate(bill.businessDate),
      formatIstReportTimestamp(bill.createdAtIso),
      sanitizeSpreadsheetText(bill.customerName),
      sanitizeSpreadsheetText(bill.customerPhone || ''),
      sanitizeSpreadsheetText(summarizeBillSetups(bill)),
      counts.players,
      counts.hours,
      counts.extensions,
      bill.totalAmountInr,
      bill.cashAmountInr,
      bill.upiAmountInr,
      bill.totalReceivedInr,
      bill.paymentMode,
      sanitizeSpreadsheetText(summarizeBillFoodItems(bill)),
      getBillSetupSubtotal(bill),
      getBillFoodSubtotal(bill),
    ]);
    r.getCell(2).numFmt = 'dd mmm yyyy';
    for (const numCol of [7, 8, 9, 10, 11, 12, 13, 16, 17]) {
      r.getCell(numCol).numFmt = '#,##0';
    }
  }
  billsSheet.autoFilter = `A1:Q${Math.max(1, bills.length + 1)}`;
  fitWorksheetColumnWidths(billsSheet as unknown as Parameters<typeof fitWorksheetColumnWidths>[0], [12, 14, 24, 18, 14, 24, 9, 12, 10, 16, 14, 14, 18, 18, 26, 18, 18]);

  // Sheet 3 & 4: Cash Transactions and UPI Transactions
  const addLedgerSheet = (sheetTitle: string, method: 'CASH' | 'UPI') => {
    const sheet = workbook.addWorksheet(sheetTitle, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    const hdr = sheet.addRow([
      'RD Bill ID',
      'Business Date',
      'Payment Timestamp (IST)',
      'Entry Type',
      'Customer Name',
      `${method} Amount (INR)`,
      'Staff UID',
      'Payment Entry ID',
      'Mutation ID',
    ]);
    styleExcelHeaderRow(hdr as unknown as Parameters<typeof styleExcelHeaderRow>[0]);

    const rows = extractPaymentLedgerRows(bills, method);
    for (const row of rows) {
      const r = sheet.addRow([
        row.billNumber,
        toExcelUtcDate(row.businessDate),
        formatIstReportTimestamp(row.recordedAtIso),
        row.entryType,
        sanitizeSpreadsheetText(row.customerName),
        row.amountInr,
        sanitizeSpreadsheetText(row.actorUid),
        row.paymentId,
        row.mutationId,
      ]);
      r.getCell(2).numFmt = 'dd mmm yyyy';
      r.getCell(6).numFmt = '#,##0';
    }
    sheet.autoFilter = `A1:I${Math.max(1, rows.length + 1)}`;
    fitWorksheetColumnWidths(sheet as unknown as Parameters<typeof fitWorksheetColumnWidths>[0], [12, 14, 24, 18, 20, 18, 18, 22, 22]);
  };

  addLedgerSheet('Cash Transactions', 'CASH');
  addLedgerSheet('UPI Transactions', 'UPI');

  // Sheet 5: Setup-wise Revenue
  const setupSheet = workbook.addWorksheet('Setup-wise Revenue', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const setupHeader = setupSheet.addRow([
    'Setup ID',
    'Setup Code',
    'Setup Name',
    'Category',
    'Bill Count',
    'Total Players',
    'Initial Hours',
    '+30m Extensions',
    'Initial Revenue (INR)',
    'Extension Revenue (INR)',
    'Total Revenue (INR)',
  ]);
  styleExcelHeaderRow(setupHeader as unknown as Parameters<typeof styleExcelHeaderRow>[0]);

  const setupRows: readonly PosSetupRevenueRow[] = financials.setupRevenue;
  for (const s of setupRows) {
    const r = setupSheet.addRow([
      s.setupId,
      s.setupCode,
      s.setupName,
      s.categoryLabel,
      s.billCount,
      s.totalPlayers,
      s.totalHours,
      s.totalExtensions,
      s.initialRevenueInr,
      s.extensionRevenueInr,
      s.totalRevenueInr,
    ]);
    for (const numCol of [5, 6, 7, 8, 9, 10, 11]) {
      r.getCell(numCol).numFmt = '#,##0';
    }
  }
  setupSheet.autoFilter = `A1:K${Math.max(1, setupRows.length + 1)}`;
  fitWorksheetColumnWidths(setupSheet as unknown as Parameters<typeof fitWorksheetColumnWidths>[0], [12, 12, 14, 16, 12, 13, 13, 15, 19, 21, 18]);

  // Sheet 6: Category-wise Revenue
  const categorySheet = workbook.addWorksheet('Category-wise Revenue', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const catHeader = categorySheet.addRow([
    'Category',
    'Category Code',
    'Bill Count',
    'Total Revenue (INR)',
    'Share (%)',
  ]);
  styleExcelHeaderRow(catHeader as unknown as Parameters<typeof styleExcelHeaderRow>[0]);

  const categoryRows: readonly PosCategoryRevenueRow[] = financials.categoryRevenue;
  for (const cat of categoryRows) {
    const pct = financials.totalBilledSalesInr > 0
      ? Number(((cat.totalRevenueInr / financials.totalBilledSalesInr) * 100).toFixed(2))
      : 0;
    const r = categorySheet.addRow([
      cat.categoryLabel,
      cat.category,
      cat.billCount,
      cat.totalRevenueInr,
      pct,
    ]);
    r.getCell(3).numFmt = '#,##0';
    r.getCell(4).numFmt = '#,##0';
    r.getCell(5).numFmt = '0.00';
  }
  categorySheet.autoFilter = `A1:E${Math.max(1, categoryRows.length + 1)}`;

  if (financials.foodRevenue && financials.foodRevenue.length > 0) {
    categorySheet.addRow([]);
    const foodSectionTitle = categorySheet.addRow(['Itemized Food Menu Revenue (Excluded from Setup-wise Revenue)']);
    foodSectionTitle.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
    const foodHdr = categorySheet.addRow([
      'Food Item',
      'Category',
      'Bill Count',
      'Total Revenue (INR)',
      'Quantity Sold',
    ]);
    styleExcelHeaderRow(foodHdr as unknown as Parameters<typeof styleExcelHeaderRow>[0]);
    for (const food of financials.foodRevenue) {
      const fr = categorySheet.addRow([
        `${food.foodName}${food.itemType === 'ADD_ON' ? ' [Add-on]' : ''}`,
        food.categoryLabel,
        food.billCount,
        food.totalRevenueInr,
        food.totalQuantity,
      ]);
      fr.getCell(3).numFmt = '#,##0';
      fr.getCell(4).numFmt = '#,##0';
      fr.getCell(5).numFmt = '#,##0';
    }
  }

  fitWorksheetColumnWidths(categorySheet as unknown as Parameters<typeof fitWorksheetColumnWidths>[0], [24, 16, 12, 20, 14]);

  const rawBuffer = await workbook.xlsx.writeBuffer();
  const bytes = rawBuffer instanceof Uint8Array
    ? rawBuffer
    : new Uint8Array(rawBuffer);

  return {
    bytes,
    filename: getPosReportFilename(financials, 'excel'),
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    validation,
  };
}

async function resolveBrowserBrandLogoDataUrl(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function' || typeof FileReader === 'undefined') {
    return null;
  }
  try {
    const response = await fetch('/logo-256.png');
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function exportPosFinancialsToPdf(
  options: PosReportExportOptions,
): Promise<PosExportResult> {
  const { financials } = options;
  const bills = options.bills;
  const variant = options.variant ?? (bills && bills.length > 0 ? 'detailed' : 'summary');
  const generatedAtIso = options.generatedAtIso ?? new Date().toISOString();

  const validation = validatePosExportConsistency(financials, bills, {
    requireCompleteBills: variant === 'detailed',
  });

  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const autoTable = autoTableMod.default;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;
  const periodLabel = formatIstDateRangeLabel(financials);
  const generatedLabel = formatIstReportTimestamp(generatedAtIso);
  const logoDataUrl = options.logoDataUrl !== undefined
    ? options.logoDataUrl
    : await resolveBrowserBrandLogoDataUrl();

  // Printer-friendly crisp header banner (light surface with dark slate brand bar)
  doc.setFillColor(15, 23, 42);
  doc.rect(marginX, 12, contentWidth, 18, 'F');
  doc.setDrawColor(2, 132, 199);
  doc.setLineWidth(0.6);
  doc.line(marginX, 30.5, pageWidth - marginX, 30.5);

  let titleX = marginX + 5;
  if (logoDataUrl && logoDataUrl.startsWith('data:image/png')) {
    try {
      doc.addImage(logoDataUrl, 'PNG', marginX + 4, 14.5, 13, 13);
      titleX = marginX + 20;
    } catch {
      // Ignore logo decode errors cleanly without blocking export
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('RD GAME ZONE', titleX, 20);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('POS Financial & Billing Reconciliation Report', titleX, 26);

  doc.setTextColor(203, 213, 225);
  doc.setFontSize(8);
  doc.text(`Period (IST): ${periodLabel}`, pageWidth - marginX - 4, 19.5, { align: 'right' });
  doc.text(`Generated: ${generatedLabel}`, pageWidth - marginX - 4, 25.5, { align: 'right' });

  // KPI cards (printer-friendly light tinted cards)
  let cursorY = 36;
  const cards = [
    { label: 'TOTAL SALES', value: formatInrAscii(financials.totalBilledSalesInr) },
    { label: 'CASH COLLECTIONS', value: formatInrAscii(financials.totalCashInr) },
    { label: 'UPI COLLECTIONS', value: formatInrAscii(financials.totalUpiInr) },
    { label: 'TOTAL RECEIVED', value: formatInrAscii(financials.totalReceivedInr) },
    { label: 'CONFIRMED BILLS', value: String(financials.billCount) },
  ];
  const cardGap = 2.5;
  const cardWidth = (contentWidth - cardGap * 4) / 5;
  cards.forEach((card, idx) => {
    const x = marginX + idx * (cardWidth + cardGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.rect(x, cursorY, cardWidth, 16, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(71, 85, 105);
    doc.text(card.label, x + 2.5, cursorY + 5.5);

    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(card.value, x + 2.5, cursorY + 12.5);
  });
  cursorY += 22;

  const getLastY = (): number => {
    const tableState = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable;
    return typeof tableState?.finalY === 'number' ? tableState.finalY : cursorY;
  };

  // Reconciliation Summary Section
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Payment & Reconciliation Summary', marginX, cursorY);

  autoTable(doc, {
    startY: cursorY + 2.5,
    margin: { left: marginX, right: marginX, bottom: 16 },
    head: [['Metric / Settlement Mode', 'Bills', 'Cash (INR)', 'UPI (INR)', 'Total (INR)']],
    body: [
      [
        'Full Cash Settlements',
        String(financials.paymentBreakdown.fullCashCount),
        formatInrAscii(financials.paymentBreakdown.fullCashTotalInr),
        formatInrAscii(0),
        formatInrAscii(financials.paymentBreakdown.fullCashTotalInr),
      ],
      [
        'Full UPI Settlements',
        String(financials.paymentBreakdown.fullUpiCount),
        formatInrAscii(0),
        formatInrAscii(financials.paymentBreakdown.fullUpiTotalInr),
        formatInrAscii(financials.paymentBreakdown.fullUpiTotalInr),
      ],
      [
        'Cash + UPI Split Settlements',
        String(financials.paymentBreakdown.partialSplitCount),
        formatInrAscii(financials.paymentBreakdown.partialCashInr),
        formatInrAscii(financials.paymentBreakdown.partialUpiInr),
        formatInrAscii(financials.paymentBreakdown.partialTotalInr),
      ],
      [
        'Ledger Total (Authoritative)',
        String(financials.billCount),
        formatInrAscii(financials.paymentBreakdown.ledgerCashInr),
        formatInrAscii(financials.paymentBreakdown.ledgerUpiInr),
        formatInrAscii(financials.totalReceivedInr),
      ],
      [
        'Reconciliation Variance',
        '-',
        formatInrAscii(financials.totalCashInr - financials.paymentBreakdown.ledgerCashInr),
        formatInrAscii(financials.totalUpiInr - financials.paymentBreakdown.ledgerUpiInr),
        formatInrAscii(financials.totalBilledSalesInr - financials.totalReceivedInr),
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8, textColor: [15, 23, 42], cellPadding: 2 },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right', fontStyle: 'bold' },
    },
  });
  cursorY = getLastY() + 7;

  // Category-wise Revenue Section
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Category-wise Revenue', marginX, cursorY);

  autoTable(doc, {
    startY: cursorY + 2.5,
    margin: { left: marginX, right: marginX, bottom: 16 },
    head: [['Category', 'Bills', 'Share', 'Total Revenue']],
    body: financials.categoryRevenue.map((cat) => {
      const sharePct = financials.totalBilledSalesInr > 0
        ? `${((cat.totalRevenueInr / financials.totalBilledSalesInr) * 100).toFixed(1)}%`
        : '0.0%';
      return [
        cat.categoryLabel,
        String(cat.billCount),
        sharePct,
        formatInrAscii(cat.totalRevenueInr),
      ];
    }),
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8, textColor: [15, 23, 42], cellPadding: 2 },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right', fontStyle: 'bold' },
    },
  });
  cursorY = getLastY() + 7;

  // Setup-wise Revenue Section
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('Setup-wise Revenue', marginX, cursorY);

  autoTable(doc, {
    startY: cursorY + 2.5,
    margin: { left: marginX, right: marginX, bottom: 16 },
    head: [['Setup', 'Category', 'Bills', 'Players', 'Hrs', '+30m', 'Initial', 'Extension', 'Total']],
    body: financials.setupRevenue.map((s) => [
      s.setupName,
      s.categoryLabel,
      String(s.billCount),
      String(s.totalPlayers),
      String(s.totalHours),
      String(s.totalExtensions),
      formatInrAscii(s.initialRevenueInr),
      formatInrAscii(s.extensionRevenueInr),
      formatInrAscii(s.totalRevenueInr),
    ]),
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 7.5 },
    styles: { fontSize: 7.5, textColor: [15, 23, 42], cellPadding: 1.8 },
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right', fontStyle: 'bold' },
    },
  });
  cursorY = getLastY() + 7;

  if (financials.foodRevenue && financials.foodRevenue.length > 0) {
    if (cursorY > 235) {
      doc.addPage();
      cursorY = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Food & Beverages Revenue (Independent from Setups)', marginX, cursorY);

    autoTable(doc, {
      startY: cursorY + 2.5,
      margin: { left: marginX, right: marginX, bottom: 16 },
      head: [['Food Item', 'Category', 'Bills', 'Qty Sold', 'Total Revenue']],
      body: financials.foodRevenue.map((f) => [
        `${f.foodName}${f.itemType === 'ADD_ON' ? ' [Add-on]' : ''}`,
        f.categoryLabel,
        String(f.billCount),
        String(f.totalQuantity),
        formatInrAscii(f.totalRevenueInr),
      ]),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 7.5 },
      styles: { fontSize: 7.5, textColor: [15, 23, 42], cellPadding: 1.8 },
      columnStyles: {
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
      },
    });
    cursorY = getLastY() + 7;
  }

  // Individual Bill Details Section (for detailed reports or when full bills are supplied)
  if (bills && bills.length > 0) {
    if (cursorY > 245) {
      doc.addPage();
      cursorY = 16;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(`Individual Bill Details (${bills.length} Bills)`, marginX, cursorY);

    autoTable(doc, {
      startY: cursorY + 2.5,
      margin: { left: marginX, right: marginX, bottom: 16 },
      head: [['RD Bill ID', 'Date', 'Customer', 'Setups & Food', 'Cash', 'UPI', 'Total', 'Mode']],
      body: bills.map((bill) => {
        const setupsText = summarizeBillSetups(bill);
        const foodText = summarizeBillFoodItems(bill);
        const lineDesc = setupsText && foodText
          ? `${setupsText} | Food: ${foodText}`
          : setupsText || (foodText ? `Food: ${foodText}` : '-');
        return [
          bill.billNumber,
          formatIstReportDate(bill.businessDate),
          bill.customerName,
          lineDesc,
          formatInrAscii(bill.cashAmountInr),
          formatInrAscii(bill.upiAmountInr),
          formatInrAscii(bill.totalAmountInr),
          bill.paymentMode === 'PARTIAL_CASH_UPI' ? 'CASH+UPI' : bill.paymentMode === 'FULL_CASH' ? 'CASH' : 'UPI',
        ];
      }),
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 7.5 },
      styles: { fontSize: 7.2, textColor: [15, 23, 42], cellPadding: 1.6, overflow: 'linebreak' },
      columnStyles: {
        0: { cellWidth: 20, fontStyle: 'bold' },
        1: { cellWidth: 24 },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right', fontStyle: 'bold' },
        7: { cellWidth: 18 },
      },
    });
  }

  // Page numbers & report date footer on every page
  const pageCount = doc.getNumberOfPages();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let pageIdx = 1; pageIdx <= pageCount; pageIdx++) {
    doc.setPage(pageIdx);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`RD GAME ZONE • Period: ${periodLabel}`, marginX, pageHeight - 7);
    doc.text(`Page ${pageIdx} of ${pageCount}`, pageWidth - marginX, pageHeight - 7, { align: 'right' });
  }

  const arrayBuffer = doc.output('arraybuffer');
  return {
    bytes: new Uint8Array(arrayBuffer),
    filename: getPosReportFilename(financials, 'pdf'),
    mimeType: 'application/pdf',
    validation,
  };
}

export function triggerPosExportDownload(result: PosExportResult): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const copy = new Uint8Array(result.bytes.byteLength);
  copy.set(result.bytes);
  const blob = new Blob([copy.buffer], { type: result.mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = result.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}
