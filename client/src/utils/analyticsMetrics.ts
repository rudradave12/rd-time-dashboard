import type { HistoryRecord, PosFinancialsReport } from '@rd-dashboard/shared';

export interface AnalyticsCategoryBreakdownItem {
  readonly key: string;
  readonly label: string;
  readonly sessionsCount: number;
  readonly revenueInr: number;
  readonly sharePercent: number;
}

export interface AnalyticsDailyPoint {
  readonly date: string;
  readonly label: string;
  readonly revenueInr: number;
  readonly sessionsCount: number;
}

export interface BusinessAnalyticsMetrics {
  readonly totalRevenueInr: number;
  readonly setupSalesInr: number;
  readonly foodSalesInr: number;
  readonly cashTotalInr: number;
  readonly upiTotalInr: number;
  readonly cashPercent: number;
  readonly upiPercent: number;
  readonly posBillCount: number;
  readonly totalSessions: number;
  readonly completedSessions: number;
  readonly cancelledSessions: number;
  readonly avgDurationMinutes: number;
  readonly categoryBreakdown: readonly AnalyticsCategoryBreakdownItem[];
  readonly dailyTrend: readonly AnalyticsDailyPoint[];
  readonly hasAnyData: boolean;
}

const KNOWN_CATEGORY_ORDER: ReadonlyArray<{ key: string; label: string }> = [
  { key: '32_ps4', label: '32" PS4' },
  { key: '50_ps5', label: '50" PS5' },
  { key: '50_ps4', label: '50" PS4' },
  { key: '65_ps5', label: '65" PS5' },
  { key: 'pc', label: 'PC Arena' },
];

export function normalizeSetupCategoryKey(rawCategory?: string | null, stationId?: string | null): string {
  const cleanId = (stationId ?? '').trim().toLowerCase();
  const value = `${rawCategory ?? ''} ${cleanId}`.toLowerCase();
  if (value.includes('65')) return '65_ps5';
  if (
    cleanId === '32-ps4-d' ||
    cleanId === '50-c' ||
    value.includes('50_ps4') ||
    (value.includes('50') && value.includes('ps4'))
  ) {
    return '50_ps4';
  }
  if (value.includes('50')) return '50_ps5';
  if (value.includes('32') || value.includes('ps4')) return '32_ps4';
  if (value.includes('pc') || value.includes('arena')) return 'pc';
  return 'other';
}

export function formatShortDateLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day)) return isoDate;
  return `${day} ${monthNames[monthIdx]}`;
}

export function computeBusinessAnalytics(
  records: readonly HistoryRecord[],
  financials: PosFinancialsReport | null,
): BusinessAnalyticsMetrics {
  const safeRecords = Array.isArray(records) ? records : [];
  const completedRecords = safeRecords.filter((r) => r.status === 'COMPLETED');
  const cancelledRecords = safeRecords.filter((r) => r.status === 'CANCELLED');

  const totalPlayedMinutes = completedRecords.reduce((sum, rec) => {
    const playedMins =
      typeof rec.totalPlayedSeconds === 'number' && rec.totalPlayedSeconds > 0
        ? rec.totalPlayedSeconds / 60
        : Math.max(0, rec.durationMinutes || 0);
    return sum + playedMins;
  }, 0);

  const avgDurationMinutes =
    completedRecords.length > 0 ? Math.round(totalPlayedMinutes / completedRecords.length) : 0;

  const sessionBillsRevenue = completedRecords.reduce(
    (sum, rec) => sum + Math.max(0, rec.sessionBill?.totalAmountInr ?? 0),
    0,
  );
  const sessionBillsFood = completedRecords.reduce(
    (sum, rec) => sum + Math.max(0, rec.sessionBill?.foodSubtotalInr ?? 0),
    0,
  );
  const sessionBillsGame = completedRecords.reduce(
    (sum, rec) => sum + Math.max(0, rec.sessionBill?.gameplayAmountInr ?? 0),
    0,
  );

  const posTotalRevenue = Math.max(0, financials?.totalBilledSalesInr ?? 0);
  const posSetupSales = Math.max(0, financials?.totalSetupSalesInr ?? 0);
  const posFoodSales = Math.max(0, financials?.totalFoodSalesInr ?? 0);
  const cashTotalInr = Math.max(0, financials?.totalCashInr ?? 0);
  const upiTotalInr = Math.max(0, financials?.totalUpiInr ?? 0);

  // Prefer authoritative POS financials ledger when present; fall back to session bills only if POS total is zero.
  const totalRevenueInr = posTotalRevenue > 0 ? posTotalRevenue : sessionBillsRevenue;
  const setupSalesInr = posTotalRevenue > 0 ? posSetupSales : sessionBillsGame;
  const foodSalesInr = posTotalRevenue > 0 ? posFoodSales : sessionBillsFood;

  const paymentTrackedTotal = cashTotalInr + upiTotalInr;
  const cashPercent =
    paymentTrackedTotal > 0 ? Math.round((cashTotalInr / paymentTrackedTotal) * 100) : 0;
  const upiPercent = paymentTrackedTotal > 0 ? Math.max(0, 100 - cashPercent) : 0;

  // Category aggregation from history records + POS category revenue
  const categoryMap = new Map<string, { label: string; sessionsCount: number; revenueInr: number }>();
  for (const known of KNOWN_CATEGORY_ORDER) {
    categoryMap.set(known.key, { label: known.label, sessionsCount: 0, revenueInr: 0 });
  }

  for (const rec of completedRecords) {
    const key = normalizeSetupCategoryKey(rec.category, rec.stationId);
    const existing = categoryMap.get(key) ?? { label: 'Other Setups', sessionsCount: 0, revenueInr: 0 };
    existing.sessionsCount += 1;
    if (posTotalRevenue === 0) {
      existing.revenueInr += Math.max(0, rec.sessionBill?.totalAmountInr ?? 0);
    }
    categoryMap.set(key, existing);
  }

  if (financials?.categoryRevenue?.length) {
    for (const row of financials.categoryRevenue) {
      const key = normalizeSetupCategoryKey(row.category, row.categoryLabel);
      const existing = categoryMap.get(key) ?? {
        label: row.categoryLabel || 'Other Setups',
        sessionsCount: 0,
        revenueInr: 0,
      };
      existing.revenueInr += Math.max(0, row.totalRevenueInr ?? 0);
      categoryMap.set(key, existing);
    }
  }

  const totalCatSessions = Array.from(categoryMap.values()).reduce((sum, item) => sum + item.sessionsCount, 0);
  const totalCatRevenue = Array.from(categoryMap.values()).reduce((sum, item) => sum + item.revenueInr, 0);

  const categoryBreakdown: AnalyticsCategoryBreakdownItem[] = Array.from(categoryMap.entries())
    .map(([key, item]) => {
      const shareBase = totalCatSessions > 0 ? item.sessionsCount / totalCatSessions : totalCatRevenue > 0 ? item.revenueInr / totalCatRevenue : 0;
      return {
        key,
        label: item.label,
        sessionsCount: item.sessionsCount,
        revenueInr: item.revenueInr,
        sharePercent: Math.round(shareBase * 100),
      };
    })
    .filter((item) => KNOWN_CATEGORY_ORDER.some((k) => k.key === item.key) || item.sessionsCount > 0 || item.revenueInr > 0);

  // Daily trend merging POS daily breakdown and completed history records
  const dailyMap = new Map<string, { revenueInr: number; sessionsCount: number }>();

  if (financials?.dailyBreakdown?.length) {
    for (const row of financials.dailyBreakdown) {
      if (!row.businessDate) continue;
      const existing = dailyMap.get(row.businessDate) ?? { revenueInr: 0, sessionsCount: 0 };
      existing.revenueInr += Math.max(0, row.totalBilledSalesInr ?? 0);
      dailyMap.set(row.businessDate, existing);
    }
  }

  for (const rec of completedRecords) {
    const day =
      rec.businessDate
      || (rec.completedAt ? rec.completedAt.slice(0, 10) : '')
      || (rec.startTime ? rec.startTime.slice(0, 10) : '');
    if (!day) continue;
    const existing = dailyMap.get(day) ?? { revenueInr: 0, sessionsCount: 0 };
    existing.sessionsCount += 1;
    if (!financials?.dailyBreakdown?.length) {
      existing.revenueInr += Math.max(0, rec.sessionBill?.totalAmountInr ?? 0);
    }
    dailyMap.set(day, existing);
  }

  const dailyTrend: AnalyticsDailyPoint[] = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, stats]) => ({
      date,
      label: formatShortDateLabel(date),
      revenueInr: stats.revenueInr,
      sessionsCount: stats.sessionsCount,
    }));

  const posBillCount = Math.max(0, financials?.billCount ?? 0);
  const hasAnyData =
    totalRevenueInr > 0 ||
    safeRecords.length > 0 ||
    posBillCount > 0 ||
    dailyTrend.length > 0;

  return {
    totalRevenueInr,
    setupSalesInr,
    foodSalesInr,
    cashTotalInr,
    upiTotalInr,
    cashPercent,
    upiPercent,
    posBillCount,
    totalSessions: safeRecords.length,
    completedSessions: completedRecords.length,
    cancelledSessions: cancelledRecords.length,
    avgDurationMinutes,
    categoryBreakdown,
    dailyTrend,
    hasAnyData,
  };
}
