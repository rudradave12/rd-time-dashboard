import type {
  HistoryDateRange,
  HistoryRecord,
  HistoryRecordStatus,
  SessionBill,
  SessionBillLineItem,
  SessionFoodCategory,
  SessionFoodItemType,
} from '@rd-dashboard/shared';

export type HistoryCategoryTab = 'ALL' | 'COMPLETED' | 'CANCELLED';

export type SessionFoodOrderBillingStatus =
  | 'FINALIZED'
  | 'PENDING_PRICE_APPROVAL'
  | 'UNBILLED_PENDING';

export type FoodOrderStatusFilter = 'ALL' | 'FINALIZED' | 'PENDING';

export interface SessionFoodOrderItemView {
  readonly id: string;
  readonly foodItemId: string;
  readonly name: string;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  readonly itemType: SessionFoodItemType;
  readonly quantity: number;
  readonly bookingQuantity: number;
  readonly sessionQuantity: number;
  readonly unitPriceInr: number | null;
  readonly lineTotalInr: number | null;
  readonly isPriceConfigured: boolean;
  readonly issueReason?: string | null;
}

export interface SessionFoodOrderRecord {
  readonly orderId: string;
  readonly orderReference: string;
  readonly sessionId: string;
  readonly historyRecordId: string;
  readonly billNumber: string | null;
  readonly tokenDisplay: string | null;
  readonly stationId: string;
  readonly stationName: string;
  readonly setupTitle: string;
  readonly platform: string;
  readonly customerName: string;
  readonly customerPhone: string | null;
  readonly businessDate: string;
  readonly orderedAtIso: string;
  readonly status: SessionFoodOrderBillingStatus;
  readonly statusLabel: string;
  readonly paymentStatusLabel: string;
  readonly itemCount: number;
  readonly uniqueItemCount: number;
  readonly foodSubtotalInr: number | null;
  readonly sessionTotalInr: number | null;
  readonly gameplayAmountInr: number | null;
  readonly primaryCategory: SessionFoodCategory;
  readonly items: readonly SessionFoodOrderItemView[];
  readonly printStatus: SessionBill['printStatus'] | null;
}

export interface SessionFinancialSummary {
  readonly hasFinalizedBill: boolean;
  readonly hasPendingFoodBill: boolean;
  readonly hasUnbilledFood: boolean;
  readonly billNumber: string | null;
  readonly baseGamingInr: number | null;
  readonly foodChargesInr: number | null;
  readonly finalTotalInr: number | null;
  readonly settledAmountInr: number | null;
  readonly remainingBalanceInr: number | null;
  readonly paymentStatusLabel: string;
  readonly paymentTone: 'settled' | 'pending' | 'cancelled' | 'legacy';
  readonly extensionMinutesTotal: number;
  readonly extensionCount: number;
  readonly pauseMinutesTotal: number;
}

export interface SessionDateGroup {
  readonly dateKey: string;
  readonly dateLabel: string;
  readonly records: readonly HistoryRecord[];
  readonly groupTotalInr: number;
}

export interface FoodOrderDateGroup {
  readonly dateKey: string;
  readonly dateLabel: string;
  readonly orders: readonly SessionFoodOrderRecord[];
  readonly groupTotalInr: number;
}

export interface HistoryOverviewMetrics {
  readonly totalSessions: number;
  readonly completedCount: number;
  readonly cancelledCount: number;
  readonly billedSessionsCount: number;
  readonly totalBilledInr: number;
  readonly gamingTotalInr: number;
  readonly sessionFoodTotalInr: number;
  readonly foodOrderCount: number;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getBusinessDateKey(record: Pick<HistoryRecord, 'businessDate' | 'completedAt' | 'startTime'>): string {
  if (record.businessDate && /^\d{4}-\d{2}-\d{2}$/.test(record.businessDate)) {
    return record.businessDate;
  }
  const iso = record.completedAt || record.startTime;
  const parsed = iso ? new Date(iso) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return 'Unknown Date';
  }
  const ist = new Date(parsed.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayIstDateKey(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatBusinessDateHeading(dateKey: string, nowMs: number = Date.now()): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return dateKey;
  }
  const todayKey = getTodayIstDateKey(nowMs);
  const yesterdayKey = getTodayIstDateKey(nowMs - 24 * 60 * 60 * 1000);

  const [yStr, mStr, dStr] = dateKey.split('-');
  const utcMidday = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr), 12, 0, 0));
  const formattedShort = utcMidday.toLocaleDateString('en-IN', {
    month: 'short',
    day: 'numeric',
  });
  const formattedFull = utcMidday.toLocaleDateString('en-IN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  if (dateKey === todayKey) {
    return `Today, ${formattedShort}`;
  }
  if (dateKey === yesterdayKey) {
    return `Yesterday, ${formattedShort}`;
  }
  return formattedFull;
}

export function formatCurrencyInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return '—';
  }
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

export function deriveSessionFinancialSummary(record: HistoryRecord): SessionFinancialSummary {
  const extensions = Array.isArray(record.extensions) ? record.extensions : [];
  const extensionMinutesTotal = extensions.reduce(
    (sum, ext) => sum + Math.max(0, Number(ext.addedMinutes) || 0),
    0,
  );
  const pauseMinutesTotal = Math.round(Math.max(0, Number(record.totalPauseSeconds) || 0) / 60);

  if (record.status === 'CANCELLED') {
    return {
      hasFinalizedBill: false,
      hasPendingFoodBill: false,
      hasUnbilledFood: false,
      billNumber: null,
      baseGamingInr: null,
      foodChargesInr: null,
      finalTotalInr: null,
      settledAmountInr: null,
      remainingBalanceInr: null,
      paymentStatusLabel: 'Cancelled',
      paymentTone: 'cancelled',
      extensionMinutesTotal,
      extensionCount: extensions.length,
      pauseMinutesTotal,
    };
  }

  if (record.sessionBill) {
    const bill = record.sessionBill;
    if (bill.isVoided) {
      return {
        hasFinalizedBill: false,
        hasPendingFoodBill: false,
        hasUnbilledFood: false,
        billNumber: bill.billNumber,
        baseGamingInr: null,
        foodChargesInr: null,
        finalTotalInr: null,
        settledAmountInr: 0,
        remainingBalanceInr: null,
        paymentStatusLabel: 'Voided',
        paymentTone: 'cancelled',
        extensionMinutesTotal,
        extensionCount: extensions.length,
        pauseMinutesTotal,
      };
    }
    const baseGamingInr =
      typeof bill.gameplayAmountInr === 'number'
        ? bill.gameplayAmountInr
        : typeof bill.gameChargeInr === 'number'
          ? bill.gameChargeInr
          : 0;
    const foodChargesInr = typeof bill.foodSubtotalInr === 'number' ? bill.foodSubtotalInr : 0;
    const finalTotalInr =
      typeof bill.finalTotalInr === 'number' ? bill.finalTotalInr : baseGamingInr + foodChargesInr;

    return {
      hasFinalizedBill: true,
      hasPendingFoodBill: false,
      hasUnbilledFood: false,
      billNumber: bill.billNumber,
      baseGamingInr,
      foodChargesInr,
      finalTotalInr,
      settledAmountInr: finalTotalInr,
      remainingBalanceInr: 0,
      paymentStatusLabel: 'Finalized',
      paymentTone: 'settled',
      extensionMinutesTotal,
      extensionCount: extensions.length,
      pauseMinutesTotal,
    };
  }

  if (record.pendingFoodBill && record.pendingFoodBill.status === 'PENDING_PRICE_APPROVAL') {
    const preserved = record.pendingFoodBill.preservedFoodLines || [];
    const knownFoodSum = preserved.reduce(
      (sum, line) => sum + (typeof line.lineTotalInr === 'number' ? line.lineTotalInr : 0),
      0,
    );
    const allPriced = preserved.length > 0 && preserved.every((line) => typeof line.lineTotalInr === 'number');
    const gameCharge = record.pendingFoodBill.gameplayAmountInr;

    return {
      hasFinalizedBill: false,
      hasPendingFoodBill: true,
      hasUnbilledFood: true,
      billNumber: null,
      baseGamingInr: gameCharge,
      foodChargesInr: allPriced ? knownFoodSum : null,
      finalTotalInr: allPriced ? gameCharge + knownFoodSum : null,
      settledAmountInr: 0,
      remainingBalanceInr: allPriced ? gameCharge + knownFoodSum : null,
      paymentStatusLabel: 'Awaiting Food Price',
      paymentTone: 'pending',
      extensionMinutesTotal,
      extensionCount: extensions.length,
      pauseMinutesTotal,
    };
  }

  if (record.hasUnbilledFood) {
    return {
      hasFinalizedBill: false,
      hasPendingFoodBill: false,
      hasUnbilledFood: true,
      billNumber: null,
      baseGamingInr: null,
      foodChargesInr: null,
      finalTotalInr: null,
      settledAmountInr: 0,
      remainingBalanceInr: null,
      paymentStatusLabel: 'Bill Pending',
      paymentTone: 'pending',
      extensionMinutesTotal,
      extensionCount: extensions.length,
      pauseMinutesTotal,
    };
  }

  return {
    hasFinalizedBill: false,
    hasPendingFoodBill: false,
    hasUnbilledFood: false,
    billNumber: null,
    baseGamingInr: null,
    foodChargesInr: null,
    finalTotalInr: null,
    settledAmountInr: null,
    remainingBalanceInr: null,
    paymentStatusLabel: 'No Bill Recorded',
    paymentTone: 'legacy',
    extensionMinutesTotal,
    extensionCount: extensions.length,
    pauseMinutesTotal,
  };
}

function mapBillLineToOrderItem(line: SessionBillLineItem): SessionFoodOrderItemView {
  return {
    id: line.id,
    foodItemId: line.foodItemId,
    name: line.foodNameSnapshot,
    category: line.categorySnapshot,
    categoryLabel: line.categoryLabelSnapshot || 'Refreshments',
    itemType: line.itemTypeSnapshot,
    quantity: line.quantity,
    bookingQuantity: line.bookingQuantity,
    sessionQuantity: line.sessionQuantity,
    unitPriceInr: line.unitPriceSnapshotInr,
    lineTotalInr: line.lineTotalInr,
    isPriceConfigured: true,
    issueReason: null,
  };
}

/**
 * Extracts ONLY gaming-session-associated food orders from Time Management history records.
 * Standalone POS walk-in orders never enter this pipeline.
 */
export function extractSessionFoodOrderFromRecord(
  record: HistoryRecord,
): SessionFoodOrderRecord | null {
  const sessionKey = record.sessionId || record.id;
  const businessDate = getBusinessDateKey(record);

  if (record.sessionBill && record.sessionBill.items.length > 0) {
    const bill = record.sessionBill;
    const items = bill.items.map(mapBillLineToOrderItem);
    const totalQty = items.reduce((sum, item) => sum + item.quantity, 0);

    return {
      orderId: `sfo-${bill.id}`,
      orderReference: bill.billNumber,
      sessionId: sessionKey,
      historyRecordId: record.id,
      billNumber: bill.billNumber,
      tokenDisplay: bill.tokenDisplay || record.tokenDisplay || null,
      stationId: record.stationId,
      stationName: record.stationName || bill.setupNameSnapshot,
      setupTitle: record.setupTitle || bill.setupTitleSnapshot || record.platform,
      platform: record.platform || bill.platformSnapshot || 'Gaming',
      customerName: record.customerName || bill.customerNameSnapshot || 'Walk-in Guest',
      customerPhone: record.customerPhone || bill.customerPhoneSnapshot || null,
      businessDate: bill.businessDate || businessDate,
      orderedAtIso: bill.createdAtIso || record.completedAt || record.endTime,
      status: 'FINALIZED',
      statusLabel: 'Served & Finalized',
      paymentStatusLabel: 'Settled with Session',
      itemCount: totalQty,
      uniqueItemCount: items.length,
      foodSubtotalInr: bill.foodSubtotalInr,
      sessionTotalInr: bill.finalTotalInr,
      gameplayAmountInr: bill.gameplayAmountInr,
      primaryCategory: items[0]?.category || 'snacks',
      items,
      printStatus: bill.printStatus,
    };
  }

  if (record.pendingFoodBill && record.pendingFoodBill.preservedFoodLines.length > 0) {
    const pending = record.pendingFoodBill;
    const items: SessionFoodOrderItemView[] = pending.preservedFoodLines.map((line, index) => ({
      id: `${pending.id}-line-${index}`,
      foodItemId: line.foodItemId,
      name: line.foodName,
      category: line.category,
      categoryLabel: line.categoryLabel || line.categoryName || 'Refreshments',
      itemType: line.itemType,
      quantity: line.quantity,
      bookingQuantity: line.bookingQuantity,
      sessionQuantity: line.sessionQuantity,
      unitPriceInr: line.unitPriceInr,
      lineTotalInr: line.lineTotalInr,
      isPriceConfigured: line.isPriceConfigured,
      issueReason: line.issueReason,
    }));
    const totalQty = items.reduce((sum, item) => sum + item.quantity, 0);
    const allPriced = items.every((item) => typeof item.lineTotalInr === 'number');
    const subtotal = allPriced
      ? items.reduce((sum, item) => sum + (item.lineTotalInr || 0), 0)
      : null;

    return {
      orderId: `pfo-${pending.id}`,
      orderReference: record.tokenDisplay ? `FO-${record.tokenDisplay}` : `FO-${sessionKey.slice(-6).toUpperCase()}`,
      sessionId: sessionKey,
      historyRecordId: record.id,
      billNumber: null,
      tokenDisplay: record.tokenDisplay || null,
      stationId: record.stationId,
      stationName: record.stationName,
      setupTitle: record.setupTitle || record.platform,
      platform: record.platform || 'Gaming',
      customerName: record.customerName || 'Walk-in Guest',
      customerPhone: record.customerPhone || null,
      businessDate,
      orderedAtIso: pending.createdAtIso || record.completedAt,
      status: 'PENDING_PRICE_APPROVAL',
      statusLabel: 'Awaiting Price Approval',
      paymentStatusLabel: 'Pending Settlement',
      itemCount: totalQty,
      uniqueItemCount: items.length,
      foodSubtotalInr: subtotal,
      sessionTotalInr: subtotal !== null ? pending.gameplayAmountInr + subtotal : null,
      gameplayAmountInr: pending.gameplayAmountInr,
      primaryCategory: items[0]?.category || 'snacks',
      items,
      printStatus: null,
    };
  }

  return null;
}

export function extractSessionFoodOrders(
  records: readonly HistoryRecord[],
): SessionFoodOrderRecord[] {
  const seen = new Set<string>();
  const orders: SessionFoodOrderRecord[] = [];

  for (const record of records) {
    const order = extractSessionFoodOrderFromRecord(record);
    if (!order || seen.has(order.orderId)) continue;
    seen.add(order.orderId);
    orders.push(order);
  }

  return orders.sort(
    (a, b) => new Date(b.orderedAtIso).getTime() - new Date(a.orderedAtIso).getTime(),
  );
}

export function filterHistoryRecordsClient(
  records: readonly HistoryRecord[],
  options: {
    status?: HistoryRecordStatus | 'ALL';
    query?: string;
  },
): HistoryRecord[] {
  const normalizedQuery = (options.query || '').trim().toLowerCase();
  const targetStatus = options.status || 'ALL';

  return records.filter((record) => {
    if (targetStatus !== 'ALL' && record.status !== targetStatus) {
      return false;
    }
    if (!normalizedQuery) return true;

    const haystack = [
      record.customerName,
      record.customerPhone || '',
      record.stationName,
      record.setupTitle,
      record.platform,
      record.sessionId,
      record.id,
      record.tokenDisplay || '',
      record.sessionBill?.billNumber || '',
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });
}

export function filterSessionFoodOrders(
  orders: readonly SessionFoodOrderRecord[],
  options: {
    status?: FoodOrderStatusFilter;
    query?: string;
  },
): SessionFoodOrderRecord[] {
  const normalizedQuery = (options.query || '').trim().toLowerCase();
  const targetStatus = options.status || 'ALL';

  return orders.filter((order) => {
    if (targetStatus === 'FINALIZED' && order.status !== 'FINALIZED') return false;
    if (targetStatus === 'PENDING' && order.status === 'FINALIZED') return false;

    if (!normalizedQuery) return true;
    const itemNames = order.items.map((item) => item.name).join(' ');
    const haystack = [
      order.orderReference,
      order.orderId,
      order.sessionId,
      order.stationName,
      order.setupTitle,
      order.customerName,
      order.customerPhone || '',
      order.tokenDisplay || '',
      itemNames,
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalizedQuery);
  });
}

export function groupSessionsByBusinessDate(
  records: readonly HistoryRecord[],
  nowMs: number = Date.now(),
): SessionDateGroup[] {
  const sorted = [...records].sort(
    (a, b) => new Date(b.completedAt || b.endTime).getTime() - new Date(a.completedAt || a.endTime).getTime(),
  );
  const bucketMap = new Map<string, HistoryRecord[]>();

  for (const record of sorted) {
    const key = getBusinessDateKey(record);
    const list = bucketMap.get(key);
    if (list) {
      list.push(record);
    } else {
      bucketMap.set(key, [record]);
    }
  }

  return Array.from(bucketMap.entries()).map(([dateKey, groupRecords]) => {
    const groupTotalInr = groupRecords.reduce((sum, item) => {
      const fin = deriveSessionFinancialSummary(item);
      return sum + (fin.finalTotalInr ?? 0);
    }, 0);

    return {
      dateKey,
      dateLabel: formatBusinessDateHeading(dateKey, nowMs),
      records: groupRecords,
      groupTotalInr,
    };
  });
}

export function groupFoodOrdersByBusinessDate(
  orders: readonly SessionFoodOrderRecord[],
  nowMs: number = Date.now(),
): FoodOrderDateGroup[] {
  const sorted = [...orders].sort(
    (a, b) => new Date(b.orderedAtIso).getTime() - new Date(a.orderedAtIso).getTime(),
  );
  const bucketMap = new Map<string, SessionFoodOrderRecord[]>();

  for (const order of sorted) {
    const key = order.businessDate || 'Unknown Date';
    const list = bucketMap.get(key);
    if (list) {
      list.push(order);
    } else {
      bucketMap.set(key, [order]);
    }
  }

  return Array.from(bucketMap.entries()).map(([dateKey, groupOrders]) => ({
    dateKey,
    dateLabel: formatBusinessDateHeading(dateKey, nowMs),
    orders: groupOrders,
    groupTotalInr: groupOrders.reduce((sum, item) => sum + (item.foodSubtotalInr ?? 0), 0),
  }));
}

export function computeHistoryOverviewMetrics(
  records: readonly HistoryRecord[],
): HistoryOverviewMetrics {
  let completedCount = 0;
  let cancelledCount = 0;
  let billedSessionsCount = 0;
  let totalBilledInr = 0;
  let gamingTotalInr = 0;
  let sessionFoodTotalInr = 0;
  let foodOrderCount = 0;

  for (const record of records) {
    if (record.status === 'COMPLETED') completedCount += 1;
    if (record.status === 'CANCELLED') cancelledCount += 1;

    const fin = deriveSessionFinancialSummary(record);
    if (fin.hasFinalizedBill && fin.finalTotalInr !== null) {
      billedSessionsCount += 1;
      totalBilledInr += fin.finalTotalInr;
      gamingTotalInr += fin.baseGamingInr ?? 0;
      sessionFoodTotalInr += fin.foodChargesInr ?? 0;
    }

    if (extractSessionFoodOrderFromRecord(record)) {
      foodOrderCount += 1;
    }
  }

  return {
    totalSessions: records.length,
    completedCount,
    cancelledCount,
    billedSessionsCount,
    totalBilledInr,
    gamingTotalInr,
    sessionFoodTotalInr,
    foodOrderCount,
  };
}

export function getDateRangeLabel(range?: HistoryDateRange): string {
  switch (range) {
    case 'today':
      return 'Today';
    case 'yesterday':
      return 'Yesterday';
    case 'last7days':
      return 'Last 7 Days';
    case 'thismonth':
      return 'This Month';
    case 'custom':
      return 'Custom Range';
    default:
      return 'Today';
  }
}

export function findHistoryRecordById(
  records: readonly HistoryRecord[],
  sessionOrRecordId: string,
): HistoryRecord | null {
  const needle = sessionOrRecordId.trim();
  if (!needle) return null;
  return (
    records.find(
      (record) =>
        record.sessionId === needle ||
        record.id === needle ||
        record.sessionBill?.id === needle ||
        record.sessionBill?.billNumber === needle,
    ) || null
  );
}

export function findSessionFoodOrderById(
  records: readonly HistoryRecord[],
  orderId: string,
): { order: SessionFoodOrderRecord; record: HistoryRecord } | null {
  const needle = orderId.trim();
  if (!needle) return null;

  for (const record of records) {
    const order = extractSessionFoodOrderFromRecord(record);
    if (!order) continue;
    if (
      order.orderId === needle ||
      order.orderReference === needle ||
      order.sessionId === needle ||
      order.historyRecordId === needle
    ) {
      return { order, record };
    }
  }
  return null;
}
