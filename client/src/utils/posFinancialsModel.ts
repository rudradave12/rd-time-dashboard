import type {
  PosCategoryRevenueRow,
  PosFinancialsFilter,
  PosFinancialsReport,
  PosFoodRevenueRow,
  PosHistoryDateRange,
  PosRevenueCategory,
  PosSetupCategory,
  PosSetupRevenueRow,
} from '@rd-dashboard/shared';

export const SETUP_CATEGORY_ORDER: readonly PosSetupCategory[] = [
  '32_ps4',
  '50_ps5',
  '50_ps4',
  '65_ps5',
  'pro_pc',
  'regular_pc',
];

const SETUP_CATEGORY_SET: ReadonlySet<string> = new Set<string>(SETUP_CATEGORY_ORDER);

export type PosFinancialPeriodPreset = PosHistoryDateRange;

export const POS_FINANCIAL_PERIOD_OPTIONS: readonly {
  readonly id: PosFinancialPeriodPreset;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: 'today', label: 'Today', shortLabel: 'Today' },
  { id: 'yesterday', label: 'Yesterday', shortLabel: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 Days', shortLabel: '7 Days' },
  { id: 'thismonth', label: 'This Month', shortLabel: 'Month' },
  { id: 'thisyear', label: 'This Year', shortLabel: 'Year' },
  { id: 'custom', label: 'Custom Range', shortLabel: 'Custom' },
];

export type ReconciliationStatusKind = 'balanced' | 'difference' | 'unverified';

export interface FinancialReconciliationSummary {
  readonly status: ReconciliationStatusKind;
  readonly salesVsReceivedDiffInr: number;
  readonly cashVsLedgerDiffInr: number;
  readonly upiVsLedgerDiffInr: number;
  readonly setupSumDiffInr: number;
  readonly foodSumDiffInr: number;
  readonly expectedTotalInr: number;
  readonly receivedTotalInr: number;
  readonly isBalanced: boolean;
  readonly warningReasons: readonly string[];
}

export interface PaymentSplitSummary {
  readonly totalReceivedInr: number;
  readonly totalCashInr: number;
  readonly totalUpiInr: number;
  readonly cashSharePct: number;
  readonly upiSharePct: number;
  readonly fullCashCount: number;
  readonly fullCashTotalInr: number;
  readonly fullUpiCount: number;
  readonly fullUpiTotalInr: number;
  readonly partialSplitCount: number;
  readonly partialCashInr: number;
  readonly partialUpiInr: number;
  readonly partialTotalInr: number;
  /** Non-duplicated count of bills across Full Cash + Full UPI + Split */
  readonly totalSettledBillCount: number;
}

export interface CategoryRevenuePresentation {
  readonly category: PosRevenueCategory;
  readonly categoryLabel: string;
  readonly kind: 'setup' | 'food';
  readonly billCount: number;
  readonly totalRevenueInr: number;
  readonly sharePct: number;
  readonly targetRoute: 'pos-financials-setup' | 'pos-financials-food';
}

export interface SetupCategoryGroup {
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly rows: readonly PosSetupRevenueRow[];
  readonly totalRevenueInr: number;
  readonly totalBills: number;
  readonly totalPlayers: number;
  readonly totalHours: number;
  readonly totalExtensions: number;
  readonly shareOfSetupSalesPct: number;
  readonly shareOfTotalSalesPct: number;
  readonly activeSetupCount: number;
}

export interface FoodCategoryGroup {
  readonly categoryId: string;
  readonly category: string;
  readonly categoryLabel: string;
  readonly items: readonly PosFoodRevenueRow[];
  readonly totalRevenueInr: number;
  readonly totalQuantity: number;
  readonly totalBills: number;
  readonly shareOfFoodSalesPct: number;
}

export type FoodRevenueSortBy = 'revenue' | 'quantity';

export interface MatrixChartBar {
  readonly id: string;
  readonly label: string;
  readonly fullLabel: string;
  readonly valueInr: number;
  readonly secondaryLabel: string;
  /** 0..1 normalized ratio relative to max bar in series */
  readonly ratio: number;
  /** True for the single highest bar in the series (highlighted in RD orange) */
  readonly isPeak: boolean;
  readonly businessDate?: string;
}

export interface MatrixChartModel {
  readonly mode: 'daily' | 'category';
  readonly title: string;
  readonly subtitle: string;
  readonly totalInr: number;
  readonly bars: readonly MatrixChartBar[];
}

export function formatInrAmount(amountInr: number): string {
  const safe = Number.isFinite(amountInr) ? Math.trunc(amountInr) : 0;
  const sign = safe < 0 ? '-' : '';
  return `${sign}₹${Math.abs(safe).toLocaleString('en-IN')}`;
}

export function formatSignedInrDiff(diffInr: number): string {
  const safe = Number.isFinite(diffInr) ? Math.trunc(diffInr) : 0;
  if (safe === 0) return '₹0';
  const sign = safe > 0 ? '+' : '-';
  return `${sign}₹${Math.abs(safe).toLocaleString('en-IN')}`;
}

export function isSetupRevenueCategory(category: string): category is PosSetupCategory {
  return SETUP_CATEGORY_SET.has(category);
}

export function hasInvertedCustomDateRange(filter: PosFinancialsFilter): boolean {
  return Boolean(
    filter.dateRange === 'custom'
    && filter.startDate
    && filter.endDate
    && filter.startDate > filter.endDate,
  );
}

export function getAuthoritativeFoodSalesInr(financials: PosFinancialsReport): number {
  if (typeof financials.totalFoodSalesInr === 'number') {
    return financials.totalFoodSalesInr;
  }
  return (financials.foodRevenue ?? []).reduce((sum, item) => sum + item.totalRevenueInr, 0);
}

export function getAuthoritativeSetupSalesInr(financials: PosFinancialsReport): number {
  if (typeof financials.totalSetupSalesInr === 'number') {
    return financials.totalSetupSalesInr;
  }
  const setupSum = financials.setupRevenue.reduce((sum, row) => sum + row.totalRevenueInr, 0);
  if (financials.setupRevenue.length > 0) {
    return setupSum;
  }
  return Math.max(0, financials.totalBilledSalesInr - getAuthoritativeFoodSalesInr(financials));
}

export function computeFinancialReconciliationSummary(
  financials: PosFinancialsReport | null,
): FinancialReconciliationSummary {
  if (!financials) {
    return {
      status: 'unverified',
      salesVsReceivedDiffInr: 0,
      cashVsLedgerDiffInr: 0,
      upiVsLedgerDiffInr: 0,
      setupSumDiffInr: 0,
      foodSumDiffInr: 0,
      expectedTotalInr: 0,
      receivedTotalInr: 0,
      isBalanced: false,
      warningReasons: ['Financial report data is unavailable to verify reconciliation.'],
    };
  }

  const hasRequiredTotals =
    Number.isFinite(financials.totalBilledSalesInr)
    && Number.isFinite(financials.totalReceivedInr)
    && Number.isFinite(financials.totalCashInr)
    && Number.isFinite(financials.totalUpiInr)
    && Boolean(financials.paymentBreakdown)
    && Number.isFinite(financials.paymentBreakdown.ledgerCashInr)
    && Number.isFinite(financials.paymentBreakdown.ledgerUpiInr);

  if (!hasRequiredTotals) {
    return {
      status: 'unverified',
      salesVsReceivedDiffInr: 0,
      cashVsLedgerDiffInr: 0,
      upiVsLedgerDiffInr: 0,
      setupSumDiffInr: 0,
      foodSumDiffInr: 0,
      expectedTotalInr: Number(financials.totalBilledSalesInr) || 0,
      receivedTotalInr: Number(financials.totalReceivedInr) || 0,
      isBalanced: false,
      warningReasons: ['Incomplete ledger fields returned; unable to verify reconciliation.'],
    };
  }

  const salesVsReceivedDiffInr = financials.totalBilledSalesInr - financials.totalReceivedInr;
  const cashVsLedgerDiffInr = financials.totalCashInr - financials.paymentBreakdown.ledgerCashInr;
  const upiVsLedgerDiffInr = financials.totalUpiInr - financials.paymentBreakdown.ledgerUpiInr;
  const setupTotal = financials.setupRevenue.reduce((sum, s) => sum + s.totalRevenueInr, 0);
  const foodTotal = (financials.foodRevenue ?? []).reduce((sum, f) => sum + f.totalRevenueInr, 0);
  const expectedFoodSales = financials.totalFoodSalesInr ?? foodTotal;
  const expectedSetupSales =
    financials.totalSetupSalesInr ?? (financials.totalBilledSalesInr - expectedFoodSales);
  const setupSumDiffInr = financials.setupRevenue.length > 0 ? expectedSetupSales - setupTotal : 0;
  const foodSumDiffInr =
    financials.foodRevenue && financials.foodRevenue.length > 0
      ? expectedFoodSales - foodTotal
      : 0;

  const warningReasons: string[] = [];
  if (financials.totalCashInr + financials.totalUpiInr !== financials.totalReceivedInr) {
    warningReasons.push(
      `Cash (${formatInrAmount(financials.totalCashInr)}) + UPI (${formatInrAmount(financials.totalUpiInr)}) does not equal Total Received (${formatInrAmount(financials.totalReceivedInr)}).`,
    );
  }
  if (salesVsReceivedDiffInr !== 0) {
    warningReasons.push(
      `Total Sales minus Total Received variance is ${formatSignedInrDiff(salesVsReceivedDiffInr)}.`,
    );
  }
  if (cashVsLedgerDiffInr !== 0) {
    warningReasons.push(
      `Header Cash differs from Cash Ledger sum by ${formatSignedInrDiff(cashVsLedgerDiffInr)}.`,
    );
  }
  if (upiVsLedgerDiffInr !== 0) {
    warningReasons.push(
      `Header UPI differs from UPI Ledger sum by ${formatSignedInrDiff(upiVsLedgerDiffInr)}.`,
    );
  }
  if (setupSumDiffInr !== 0) {
    warningReasons.push(
      `Setup-wise sum differs from Setup Sales by ${formatSignedInrDiff(setupSumDiffInr)}.`,
    );
  }
  if (foodSumDiffInr !== 0) {
    warningReasons.push(
      `Food-wise sum differs from Food Sales by ${formatSignedInrDiff(foodSumDiffInr)}.`,
    );
  }

  const isBalanced = warningReasons.length === 0;
  return {
    status: isBalanced ? 'balanced' : 'difference',
    salesVsReceivedDiffInr,
    cashVsLedgerDiffInr,
    upiVsLedgerDiffInr,
    setupSumDiffInr,
    foodSumDiffInr,
    expectedTotalInr: financials.totalBilledSalesInr,
    receivedTotalInr: financials.totalReceivedInr,
    isBalanced,
    warningReasons,
  };
}

export function buildPaymentSplitSummary(financials: PosFinancialsReport): PaymentSplitSummary {
  const pb = financials.paymentBreakdown;
  const totalReceivedInr = financials.totalReceivedInr;
  const denominator = totalReceivedInr > 0
    ? totalReceivedInr
    : Math.max(0, financials.totalCashInr + financials.totalUpiInr);

  const cashSharePct = denominator > 0
    ? Math.round((financials.totalCashInr / denominator) * 1000) / 10
    : 0;
  const upiSharePct = denominator > 0
    ? Math.round((financials.totalUpiInr / denominator) * 1000) / 10
    : 0;

  return {
    totalReceivedInr,
    totalCashInr: financials.totalCashInr,
    totalUpiInr: financials.totalUpiInr,
    cashSharePct,
    upiSharePct,
    fullCashCount: pb.fullCashCount,
    fullCashTotalInr: pb.fullCashTotalInr,
    fullUpiCount: pb.fullUpiCount,
    fullUpiTotalInr: pb.fullUpiTotalInr,
    partialSplitCount: pb.partialSplitCount,
    partialCashInr: pb.partialCashInr,
    partialUpiInr: pb.partialUpiInr,
    partialTotalInr: pb.partialTotalInr,
    totalSettledBillCount: pb.fullCashCount + pb.fullUpiCount + pb.partialSplitCount,
  };
}

export function buildCategoryRevenuePresentation(
  financials: PosFinancialsReport,
): readonly CategoryRevenuePresentation[] {
  const setupRank = new Map(SETUP_CATEGORY_ORDER.map((cat, idx) => [cat, idx]));
  const sorted = [...financials.categoryRevenue].sort((a, b) => {
    const aSetupIdx = setupRank.get(a.category as PosSetupCategory);
    const bSetupIdx = setupRank.get(b.category as PosSetupCategory);
    if (aSetupIdx !== undefined && bSetupIdx !== undefined) return aSetupIdx - bSetupIdx;
    if (aSetupIdx !== undefined) return -1;
    if (bSetupIdx !== undefined) return 1;
    const sortA = a.categorySortOrder ?? 9999;
    const sortB = b.categorySortOrder ?? 9999;
    if (sortA !== sortB) return sortA - sortB;
    return a.categoryLabel.localeCompare(b.categoryLabel);
  });

  return sorted.map((cat: PosCategoryRevenueRow) => {
    const isSetup = isSetupRevenueCategory(cat.category);
    const sharePct = financials.totalBilledSalesInr > 0
      ? Math.round((cat.totalRevenueInr / financials.totalBilledSalesInr) * 1000) / 10
      : 0;

    return {
      category: cat.category,
      categoryLabel: cat.categoryLabel,
      kind: isSetup ? 'setup' : 'food',
      billCount: cat.billCount,
      totalRevenueInr: cat.totalRevenueInr,
      sharePct,
      targetRoute: isSetup ? 'pos-financials-setup' : 'pos-financials-food',
    };
  });
}

export function groupSetupRevenueByCategory(
  financials: PosFinancialsReport,
): readonly SetupCategoryGroup[] {
  const totalSetupSales = getAuthoritativeSetupSalesInr(financials);
  const totalSales = financials.totalBilledSalesInr;

  return SETUP_CATEGORY_ORDER
    .map((category): SetupCategoryGroup | null => {
      const rows = financials.setupRevenue.filter((s) => s.category === category);
      if (rows.length === 0) return null;

      const totalRevenueInr = rows.reduce((sum, r) => sum + r.totalRevenueInr, 0);
      const totalBills = rows.reduce((sum, r) => sum + r.billCount, 0);
      const totalPlayers = rows.reduce((sum, r) => sum + r.totalPlayers, 0);
      const totalHours = rows.reduce((sum, r) => sum + r.totalHours, 0);
      const totalExtensions = rows.reduce((sum, r) => sum + r.totalExtensions, 0);
      const activeSetupCount = rows.filter((r) => r.billCount > 0 || r.totalRevenueInr > 0).length;

      return {
        category,
        categoryLabel: rows[0]?.categoryLabel ?? category,
        rows,
        totalRevenueInr,
        totalBills,
        totalPlayers,
        totalHours,
        totalExtensions,
        shareOfSetupSalesPct:
          totalSetupSales > 0 ? Math.round((totalRevenueInr / totalSetupSales) * 1000) / 10 : 0,
        shareOfTotalSalesPct:
          totalSales > 0 ? Math.round((totalRevenueInr / totalSales) * 1000) / 10 : 0,
        activeSetupCount,
      };
    })
    .filter((group): group is SetupCategoryGroup => group !== null);
}

export function filterAndGroupFoodRevenue(
  foodRows: readonly PosFoodRevenueRow[] | undefined,
  options: {
    readonly searchQuery?: string;
    readonly categoryFilter?: string;
    readonly sortBy?: FoodRevenueSortBy;
  } = {},
): {
  readonly groups: readonly FoodCategoryGroup[];
  readonly filteredItems: readonly PosFoodRevenueRow[];
  readonly availableCategories: readonly { readonly id: string; readonly label: string }[];
  readonly totalRevenueInr: number;
  readonly totalQuantity: number;
  readonly totalBills: number;
} {
  const rows = foodRows ?? [];
  const categoryMap = new Map<string, string>();
  for (const row of rows) {
    const key = row.categoryId || row.category;
    if (!categoryMap.has(key)) {
      categoryMap.set(key, row.categoryLabel);
    }
  }
  const availableCategories = Array.from(categoryMap.entries()).map(([id, label]) => ({
    id,
    label,
  }));

  const normalizedQuery = (options.searchQuery ?? '').trim().toLowerCase();
  const activeCat = options.categoryFilter && options.categoryFilter !== 'ALL'
    ? options.categoryFilter
    : null;
  const sortBy: FoodRevenueSortBy = options.sortBy ?? 'revenue';

  const filtered = rows.filter((item) => {
    if (activeCat) {
      const matchesCat =
        item.categoryId === activeCat
        || item.category === activeCat
        || item.categoryLabel.toLowerCase() === activeCat.toLowerCase();
      if (!matchesCat) return false;
    }
    if (normalizedQuery) {
      const hay = `${item.foodName} ${item.categoryLabel} ${item.itemType}`.toLowerCase();
      if (!hay.includes(normalizedQuery)) return false;
    }
    return true;
  });

  const sortedItems = [...filtered].sort((a, b) => {
    if (sortBy === 'quantity') {
      if (b.totalQuantity !== a.totalQuantity) return b.totalQuantity - a.totalQuantity;
      if (b.totalRevenueInr !== a.totalRevenueInr) return b.totalRevenueInr - a.totalRevenueInr;
      return a.foodName.localeCompare(b.foodName);
    }
    if (b.totalRevenueInr !== a.totalRevenueInr) return b.totalRevenueInr - a.totalRevenueInr;
    if (b.totalQuantity !== a.totalQuantity) return b.totalQuantity - a.totalQuantity;
    return a.foodName.localeCompare(b.foodName);
  });

  const totalRevenueInr = sortedItems.reduce((sum, item) => sum + item.totalRevenueInr, 0);
  const totalQuantity = sortedItems.reduce((sum, item) => sum + item.totalQuantity, 0);
  const totalBills = sortedItems.reduce((sum, item) => sum + item.billCount, 0);

  const groupedMap = new Map<string, PosFoodRevenueRow[]>();
  for (const item of sortedItems) {
    const key = item.categoryId || item.category;
    const list = groupedMap.get(key) ?? [];
    list.push(item);
    groupedMap.set(key, list);
  }

  const groups: FoodCategoryGroup[] = Array.from(groupedMap.entries())
    .map(([categoryId, items]) => {
      const groupRev = items.reduce((sum, i) => sum + i.totalRevenueInr, 0);
      const groupQty = items.reduce((sum, i) => sum + i.totalQuantity, 0);
      const groupBills = items.reduce((sum, i) => sum + i.billCount, 0);
      return {
        categoryId,
        category: items[0]?.category ?? categoryId,
        categoryLabel: items[0]?.categoryLabel ?? categoryId,
        items,
        totalRevenueInr: groupRev,
        totalQuantity: groupQty,
        totalBills: groupBills,
        shareOfFoodSalesPct:
          totalRevenueInr > 0 ? Math.round((groupRev / totalRevenueInr) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => {
      if (sortBy === 'quantity') {
        if (b.totalQuantity !== a.totalQuantity) return b.totalQuantity - a.totalQuantity;
        return b.totalRevenueInr - a.totalRevenueInr;
      }
      if (b.totalRevenueInr !== a.totalRevenueInr) return b.totalRevenueInr - a.totalRevenueInr;
      return b.totalQuantity - a.totalQuantity;
    });

  return {
    groups,
    filteredItems: sortedItems,
    availableCategories,
    totalRevenueInr,
    totalQuantity,
    totalBills,
  };
}

function formatShortDayLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(`${isoDate}T00:00:00+05:30`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
  }).format(date);
}

function abbreviateCategoryLabel(label: string): string {
  const clean = label.trim();
  if (clean.length <= 8) return clean;
  if (/32.*ps4/i.test(clean)) return '32" PS4';
  if (/50.*ps5/i.test(clean)) return '50" PS5';
  if (/50.*ps4/i.test(clean)) return '50" PS4';
  if (/65.*ps5/i.test(clean)) return '65" PS5';
  if (/pro.*pc/i.test(clean)) return 'Pro PC';
  if (/regular.*pc/i.test(clean)) return 'Reg PC';
  if (/beverage|drink/i.test(clean)) return 'Drinks';
  if (/snack|fries/i.test(clean)) return 'Snacks';
  return clean.slice(0, 7);
}

/**
 * Derives a Tally-inspired dotted matrix bar chart strictly from real reporting rows.
 * Uses dailyBreakdown when 2+ days exist in the period; otherwise uses categoryRevenue.
 * Never fabricates trends or placeholder values.
 */
export function buildMatrixChartModel(financials: PosFinancialsReport): MatrixChartModel | null {
  if (financials.dailyBreakdown.length >= 2) {
    const slice = financials.dailyBreakdown.slice(-7);
    const maxVal = Math.max(...slice.map((d) => d.totalBilledSalesInr), 0);
    if (maxVal <= 0) return null;
    const peakIndex = slice.findIndex((d) => d.totalBilledSalesInr === maxVal);

    return {
      mode: 'daily',
      title: 'Daily Sales Distribution',
      subtitle: `Last ${slice.length} active days in period`,
      totalInr: slice.reduce((sum, d) => sum + d.totalBilledSalesInr, 0),
      bars: slice.map((d, idx) => ({
        id: d.businessDate,
        label: formatShortDayLabel(d.businessDate),
        fullLabel: d.businessDate,
        valueInr: d.totalBilledSalesInr,
        secondaryLabel: `${d.billCount} bill${d.billCount === 1 ? '' : 's'}`,
        ratio: maxVal > 0 ? d.totalBilledSalesInr / maxVal : 0,
        isPeak: idx === peakIndex && d.totalBilledSalesInr > 0,
        businessDate: d.businessDate,
      })),
    };
  }

  const nonZeroCats = buildCategoryRevenuePresentation(financials).filter(
    (c) => c.totalRevenueInr > 0,
  );
  if (nonZeroCats.length === 0) return null;

  const topCats = [...nonZeroCats]
    .sort((a, b) => b.totalRevenueInr - a.totalRevenueInr)
    .slice(0, 7);
  const maxVal = Math.max(...topCats.map((c) => c.totalRevenueInr), 0);
  const peakIndex = topCats.findIndex((c) => c.totalRevenueInr === maxVal);

  return {
    mode: 'category',
    title: 'Revenue by Category',
    subtitle: `${topCats.length} active revenue ${topCats.length === 1 ? 'stream' : 'streams'}`,
    totalInr: topCats.reduce((sum, c) => sum + c.totalRevenueInr, 0),
    bars: topCats.map((cat, idx) => ({
      id: String(cat.category),
      label: abbreviateCategoryLabel(cat.categoryLabel),
      fullLabel: cat.categoryLabel,
      valueInr: cat.totalRevenueInr,
      secondaryLabel: `${cat.sharePct.toFixed(1)}% · ${cat.billCount} bill${cat.billCount === 1 ? '' : 's'}`,
      ratio: maxVal > 0 ? cat.totalRevenueInr / maxVal : 0,
      isPeak: idx === peakIndex && cat.totalRevenueInr > 0,
    })),
  };
}
