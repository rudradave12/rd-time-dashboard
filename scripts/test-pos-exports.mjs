import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clientRequire = createRequire(path.join(rootDir, 'client/package.json'));
const ExcelJS = clientRequire('exceljs');
import {
  createPosBillSnapshot,
} from '../client/src/utils/posPricing.ts';
import {
  exportPosFinancialsToCsv,
  exportPosFinancialsToExcel,
  exportPosFinancialsToPdf,
  formatIstReportDate,
  formatIstReportTimestamp,
  getPosReportFilename,
  PosExportConsistencyError,
  sanitizeSpreadsheetText,
  validatePosExportConsistency,
} from '../client/src/utils/posReportExporter.ts';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function buildExportFixture() {
  const bill1 = createPosBillSnapshot(
    {
      billId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      billNumber: 'RD-00001',
      customerName: 'Aarav Shah',
      customerPhone: '9876543210',
      lines: [
        { setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 1 }, // 440 + 120 = 560
        { setupId: 'PC-01', playerCount: 1, initialHours: 1, extensionCount: 0 }, // 100
      ],
      payment: { mode: 'PARTIAL_CASH_UPI', manualCashAmountInr: 200 },
    },
    '2026-12-11T14:15:00+05:30',
  ).bill;

  const bill2 = createPosBillSnapshot(
    {
      billId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      billNumber: 'RD-00002',
      customerName: 'Priya, "VIP" Patel',
      customerPhone: '',
      lines: [
        { setupId: '65-A', playerCount: 4, initialHours: 1, extensionCount: 1 }, // 400 + 200 = 600
      ],
      payment: { mode: 'FULL_UPI' },
    },
    '2026-12-11T16:40:00+05:30',
  ).bill;

  const bill3 = createPosBillSnapshot(
    {
      billId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      billNumber: 'RD-00003',
      customerName: '=CMD|\' /C calc\'!A0',
      customerPhone: '+91-90000-00001',
      lines: [
        { setupId: 'Pro-01', playerCount: 1, initialHours: 2, extensionCount: 0 }, // 260
      ],
      payment: { mode: 'FULL_CASH' },
    },
    '2026-12-11T19:05:00+05:30',
  ).bill;

  const bills = [
    { ...bill1, pricingSnapshotAtIso: bill1.createdAtIso, createdBy: 'staff_1', updatedBy: 'staff_1' },
    { ...bill2, pricingSnapshotAtIso: bill2.createdAtIso, createdBy: 'staff_1', updatedBy: 'staff_1' },
    { ...bill3, pricingSnapshotAtIso: bill3.createdAtIso, createdBy: 'staff_2', updatedBy: 'staff_2' },
  ];

  // Sales = 660 + 600 + 260 = 1520 | Cash = 200 + 260 = 460 | UPI = 460 + 600 = 1060
  const financials = {
    timeZone: 'Asia/Kolkata',
    dateRange: 'custom',
    startDate: '2026-12-11',
    endDate: '2026-12-11',
    billCount: 3,
    totalBilledSalesInr: 1520,
    totalCashInr: 460,
    totalUpiInr: 1060,
    totalReceivedInr: 1520,
    paymentBreakdown: {
      fullCashCount: 1,
      fullCashTotalInr: 260,
      fullUpiCount: 1,
      fullUpiTotalInr: 600,
      partialSplitCount: 1,
      partialCashInr: 200,
      partialUpiInr: 460,
      partialTotalInr: 660,
      ledgerCashInr: 460,
      ledgerUpiInr: 1060,
    },
    setupRevenue: [
      {
        setupId: '50-A',
        setupCode: '50-A',
        setupName: '50-A',
        category: '50_ps5',
        categoryLabel: '50-inch PS5',
        billCount: 1,
        totalPlayers: 2,
        totalHours: 2,
        totalExtensions: 1,
        initialRevenueInr: 440,
        extensionRevenueInr: 120,
        totalRevenueInr: 560,
      },
      {
        setupId: '65-A',
        setupCode: '65-A',
        setupName: '65-A',
        category: '65_ps5',
        categoryLabel: '65-inch PS5',
        billCount: 1,
        totalPlayers: 4,
        totalHours: 1,
        totalExtensions: 1,
        initialRevenueInr: 400,
        extensionRevenueInr: 200,
        totalRevenueInr: 600,
      },
      {
        setupId: 'Pro-01',
        setupCode: 'Pro-01',
        setupName: 'Pro-01',
        category: 'pro_pc',
        categoryLabel: 'Pro PC',
        billCount: 1,
        totalPlayers: 1,
        totalHours: 2,
        totalExtensions: 0,
        initialRevenueInr: 260,
        extensionRevenueInr: 0,
        totalRevenueInr: 260,
      },
      {
        setupId: 'PC-01',
        setupCode: 'PC-01',
        setupName: 'PC-01',
        category: 'regular_pc',
        categoryLabel: 'Regular PC',
        billCount: 1,
        totalPlayers: 1,
        totalHours: 1,
        totalExtensions: 0,
        initialRevenueInr: 100,
        extensionRevenueInr: 0,
        totalRevenueInr: 100,
      },
    ],
    categoryRevenue: [
      { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 1, totalRevenueInr: 560 },
      { category: '65_ps5', categoryLabel: '65-inch PS5', billCount: 1, totalRevenueInr: 600 },
      { category: 'pro_pc', categoryLabel: 'Pro PC', billCount: 1, totalRevenueInr: 260 },
      { category: 'regular_pc', categoryLabel: 'Regular PC', billCount: 1, totalRevenueInr: 100 },
    ],
    dailyBreakdown: [
      {
        businessDate: '2026-12-11',
        billCount: 3,
        totalBilledSalesInr: 1520,
        totalCashInr: 460,
        totalUpiInr: 1060,
        totalReceivedInr: 1520,
      },
    ],
  };

  return { financials, bills };
}

console.log('\n====================================================================');
console.log('  RD TIME DASHBOARD — PHASE 3 PDF, EXCEL & CSV EXPORT TESTS');
console.log('====================================================================\n');

await runTest('Asia/Kolkata date formatting includes explicit month name and full year + canonical filenames', () => {
  const { financials } = buildExportFixture();
  assert.equal(formatIstReportDate('2026-12-11'), '11 December 2026');
  const istTs = formatIstReportTimestamp('2026-12-11T14:30:00Z');
  assert.match(istTs, /11 December 2026/);
  assert.match(istTs, /IST$/);

  assert.equal(getPosReportFilename(financials, 'pdf'), 'RD_Game_Zone_POS_Report_2026-12-11.pdf');
  assert.equal(getPosReportFilename(financials, 'excel'), 'RD_Game_Zone_POS_Report_2026-12-11.xlsx');
  assert.equal(
    getPosReportFilename({ ...financials, startDate: '2026-12-01', endDate: '2026-12-11' }, 'pdf'),
    'RD_Game_Zone_POS_Report_2026-12-01_to_2026-12-11.pdf',
  );
  assert.equal(
    getPosReportFilename(financials, 'csv', 'cash_transactions'),
    'RD_Game_Zone_POS_Cash_Transactions_2026-12-11.csv',
  );
});

await runTest('Consistency gate blocks imbalanced totals, incomplete paginated history, and duplicate bills', async () => {
  const { financials, bills } = buildExportFixture();

  const valid = validatePosExportConsistency(financials, bills, { requireCompleteBills: true });
  assert.equal(valid.isConsistent, true);
  assert.equal(valid.expectedTotalInr, 1520);

  assert.throws(
    () => validatePosExportConsistency({ ...financials, totalCashInr: 999 }, bills, { requireCompleteBills: true }),
    PosExportConsistencyError,
  );

  // Incomplete paginated subset (2 of 3 bills) must throw before full export
  await assert.rejects(
    () => exportPosFinancialsToExcel({ financials, bills: bills.slice(0, 2) }),
    PosExportConsistencyError,
  );
  await assert.rejects(
    () => exportPosFinancialsToPdf({ financials, bills: bills.slice(0, 2), variant: 'detailed' }),
    PosExportConsistencyError,
  );

  // Duplicate bill detection
  assert.throws(
    () => validatePosExportConsistency(financials, [bills[0], bills[0], bills[1]]),
    PosExportConsistencyError,
  );
  assert.throws(
    () => validatePosExportConsistency({ ...financials, startDate: '2026-12-12', endDate: '2026-12-05' }, bills),
    PosExportConsistencyError,
  );
});

await runTest('CSV exports generate all 4 datasets with RFC-4180 escaping, formula neutralization, and exact Cash/UPI sums', () => {
  const { financials, bills } = buildExportFixture();

  assert.equal(sanitizeSpreadsheetText('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(sanitizeSpreadsheetText('+123'), "'+123");
  assert.equal(sanitizeSpreadsheetText('-cmd'), "'-cmd");
  assert.equal(sanitizeSpreadsheetText('@import'), "'@import");
  assert.equal(sanitizeSpreadsheetText('\t=cmd'), "'\t=cmd");

  const billCsv = exportPosFinancialsToCsv({ financials, bills, csvType: 'bill_details' });
  assert.ok(billCsv.content.startsWith('\uFEFF'), 'UTF-8 BOM present for Excel');
  assert.match(billCsv.content, /RD-00001/);
  assert.match(billCsv.content, /"Priya, ""VIP"" Patel"/, 'Quotes and commas cleanly escaped');
  assert.match(billCsv.content, /,'=CMD\|' \/C calc'!A0,/, 'Formula payload neutralized');
  assert.match(billCsv.content, /,'\+91-90000-00001,/, 'Plus-prefixed phone neutralized');

  const cashCsv = exportPosFinancialsToCsv({ financials, bills, csvType: 'cash_transactions', includeBom: false });
  const cashDataLines = cashCsv.content.trim().split(/\r?\n/).slice(1);
  assert.equal(cashDataLines.length, 2, 'Two confirmed CASH ledger entries (RD-00001 split Rs.200 + RD-00003 full Rs.260)');
  const cashSum = cashDataLines.reduce((acc, line) => acc + Number(line.split(',')[6]), 0);
  assert.equal(cashSum, financials.totalCashInr);

  const upiCsv = exportPosFinancialsToCsv({ financials, bills, csvType: 'upi_transactions', includeBom: false });
  const upiDataLines = upiCsv.content.trim().split(/\r?\n/).slice(1);
  assert.equal(upiDataLines.length, 2, 'Two confirmed UPI ledger entries (RD-00001 split Rs.460 + RD-00002 full Rs.600)');
  const upiSum = upiDataLines.reduce((acc, line) => acc + Number(line.split(',')[6]), 0);
  assert.equal(upiSum, financials.totalUpiInr);

  const setupCsv = exportPosFinancialsToCsv({ financials, csvType: 'setup_revenue', includeBom: false });
  const setupLines = setupCsv.content.trim().split(/\r?\n/).slice(1);
  assert.equal(setupLines.length, 4);
  const setupSum = setupLines.reduce((acc, line) => acc + Number(line.split(',')[10]), 0);
  assert.equal(setupSum, financials.totalBilledSalesInr);
});

await runTest('Excel workbook builds valid .xlsx with 6 sheets, frozen headers, filters, numeric INR and real Dates', async () => {
  const { financials, bills } = buildExportFixture();
  const res = await exportPosFinancialsToExcel({
    financials,
    bills,
    generatedAtIso: '2026-12-11T15:30:00Z',
  });

  assert.equal(res.filename, 'RD_Game_Zone_POS_Report_2026-12-11.xlsx');
  assert.ok(res.bytes.byteLength > 5000, 'Expected substantial binary xlsx output');

  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(Buffer.from(res.bytes));

  assert.deepEqual(
    loaded.worksheets.map((ws) => ws.name),
    [
      'Daily Summary',
      'Bill Details',
      'Cash Transactions',
      'UPI Transactions',
      'Setup-wise Revenue',
      'Category-wise Revenue',
    ],
  );

  const summarySheet = loaded.getWorksheet('Daily Summary');
  assert.equal(summarySheet.getCell('B4').value, 1520);
  assert.equal(summarySheet.getCell('B5').value, 460);
  assert.equal(summarySheet.getCell('B6').value, 1060);
  assert.equal(summarySheet.views[0].state, 'frozen');
  assert.equal(summarySheet.views[0].ySplit, 12);

  const billSheet = loaded.getWorksheet('Bill Details');
  assert.equal(billSheet.rowCount, 4, 'Header + 3 distinct bills');
  assert.equal(billSheet.views[0].ySplit, 1);
  assert.ok(billSheet.getCell('B2').value instanceof Date, 'Business Date stored as real Excel Date');
  assert.equal(billSheet.getCell('D4').value, "'=CMD|' /C calc'!A0");
  assert.equal(typeof billSheet.getCell('J2').value, 'number');

  const cashSheet = loaded.getWorksheet('Cash Transactions');
  assert.equal(cashSheet.rowCount, 3, 'Header + 2 CASH ledger rows');
  const cashWorkbookSum = Number(cashSheet.getCell('F2').value) + Number(cashSheet.getCell('F3').value);
  assert.equal(cashWorkbookSum, 460);

  const upiSheet = loaded.getWorksheet('UPI Transactions');
  assert.equal(upiSheet.rowCount, 3, 'Header + 2 UPI ledger rows');
  const upiWorkbookSum = Number(upiSheet.getCell('F2').value) + Number(upiSheet.getCell('F3').value);
  assert.equal(upiWorkbookSum, 1060);
});

await runTest('PDF report produces printer-friendly A4 PDF binary with header, sections, logo support & page numbers', async () => {
  const { financials, bills } = buildExportFixture();
  const tinyPngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const pdfRes = await exportPosFinancialsToPdf({
    financials,
    bills,
    variant: 'detailed',
    generatedAtIso: '2026-12-11T15:30:00Z',
    logoDataUrl: tinyPngDataUrl,
  });

  assert.equal(pdfRes.filename, 'RD_Game_Zone_POS_Report_2026-12-11.pdf');
  assert.equal(pdfRes.mimeType, 'application/pdf');
  assert.ok(pdfRes.bytes.byteLength > 2500);
  const headerAscii = new TextDecoder().decode(pdfRes.bytes.slice(0, 8));
  assert.match(headerAscii, /^%PDF-1\./, 'Valid PDF magic header required');
});

console.log('\n--------------------------------------------------------------------');
console.log(`POS Financial Export Tests: ${passed} passed, ${failed} failed`);
console.log('--------------------------------------------------------------------\n');

if (failed > 0) {
  process.exit(1);
}
