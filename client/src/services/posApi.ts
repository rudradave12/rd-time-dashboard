import {
  POS_PRICING_VERSION,
  type PosBill,
  type PosBillCorrectInput,
  type PosBillCreateInput,
  type PosBillCreateResult,
  type PosBillDeleteInput,
  type PosBillDeleteResult,
  type PosBillFoodItem,
  type PosBillHistoryFilter,
  type PosBillItem,
  type PosBillSummary,
  type PosBillsListResponse,
  type PosCategoryRevenueRow,
  type PosFinancialsFilter,
  type PosFinancialsReport,
  type PosFoodCategoryRecord,
  type PosFoodCategorySubtotal,
  type PosFoodItem,
  type PosFoodItemType,
  type PosFoodRevenueRow,
  type PosPendingOperation,
  type PosPricingMatrixEntry,
  type PosPricingMatrixResponse,
  type PosPricingRule,
  type PosSetupCatalogEntry,
  type PosSyncStatus,
} from '@rd-dashboard/shared';
import {
  calculatePosBillPricing,
  derivePosPaymentMode,
  resolvePosPaymentInput,
} from '../utils/posPricing.ts';
import {
  isTwoHourDurationAllowedForCategory,
  readCurrentLiveGamingRates,
  resolveEffectiveDurationOptions,
  resolveTwoHourRateInr,
} from '../utils/gamingRatesModel.ts';
import {
  posOfflineStore,
  type PosCachedFinancialsEntry,
  type PosOfflineStorageAdapter,
} from './posOfflineStore.ts';
import { hydrateFoodItemWithMedia } from './foodMediaStore.ts';
import {
  normalizeFoodImageFit,
  normalizeFoodImagePosition,
  sanitizePersistentFoodImageUrl,
} from '../utils/foodCatalogModel.ts';
import { getIstDateIsoFromMs } from '../utils/posAllBillsModel.ts';
import {
  migratePosPrintJobAfterSync,
  removePosPrintJob,
} from '../utils/posPrintJobStore.ts';
import { notifyWalletMembersChanged } from '../utils/walletEvents.ts';

type JsonRecord = Record<string, unknown>;

const RD_BILL_ID_REGEX = /^RD-[0-9]{5,}$/i;

export type PosApiErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONCURRENCY_CONFLICT'
  | 'MIGRATION_NOT_APPLIED'
  | 'SESSION_SUPERSEDED'
  | 'PAYMENT_SETTLEMENT_FAILED'
  | 'DB_UNAVAILABLE'
  | 'OFFLINE_PAYMENT_BLOCKED'
  | 'UNCERTAIN_NETWORK_RESULT'
  | 'VALIDATION_ERROR'
  | 'DUPLICATE_MUTATION'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export interface PosFinancialsWithCacheInfo {
  readonly report: PosFinancialsReport;
  readonly fromCache: boolean;
  readonly syncedAtIso: string | null;
}

export interface PosCacheStatus {
  readonly lastSyncedAtIso: string | null;
  readonly pricingVersion: string | null;
  readonly unresolvedOpsCount: number;
}

export interface PosPricingFetchOptions {
  readonly forceRefresh?: boolean;
}

export interface PosFinancialsFetchOptions {
  readonly allowOfflineCache?: boolean;
}

export interface PosApiErrorOptions {
  readonly code: PosApiErrorCode;
  readonly status?: number;
  readonly mutationId?: string;
  readonly isNetworkError?: boolean;
  readonly isUnresolved?: boolean;
  readonly cause?: unknown;
}

export class PosApiError extends Error {
  readonly code: PosApiErrorCode;
  readonly status?: number;
  readonly mutationId?: string;
  readonly isNetworkError: boolean;
  readonly isUnresolved: boolean;

  constructor(message: string, options: PosApiErrorOptions) {
    super(message);
    this.name = 'PosApiError';
    this.code = options.code;
    this.status = options.status;
    this.mutationId = options.mutationId;
    this.isNetworkError = Boolean(options.isNetworkError);
    this.isUnresolved = Boolean(options.isUnresolved);
  }
}

export interface RpcErrorShape {
  readonly message: string;
  readonly code?: string;
  readonly details?: string | null;
  readonly hint?: string | null;
  readonly status?: number;
}

export interface RpcResponseShape<TData = unknown> {
  readonly data: TData | null;
  readonly error: RpcErrorShape | null;
}

export interface PosApiDeps {
  readonly invokeRpc: <TData = unknown>(
    fnName: string,
    params?: Record<string, unknown>,
  ) => Promise<RpcResponseShape<TData>>;
  readonly getAuthToken: () => Promise<string | null>;
  readonly storage: PosOfflineStorageAdapter;
  readonly isOnline: () => boolean;
  readonly nowIso?: () => string;
  readonly generateMutationId?: (prefix: string) => string;
}

export interface PosCreateBillSubmissionResult {
  readonly status: 'CONFIRMED' | 'UNRESOLVED';
  readonly bill?: PosBill;
  readonly localPreview?: PosBillCreateResult;
  readonly mutationId: string;
  readonly syncStatus: PosSyncStatus;
  readonly message?: string;
}

export interface PosReconcileResult {
  readonly resolved: number;
  readonly remaining: number;
  readonly unresolvedPayments: number;
  readonly syncStatus: PosSyncStatus;
}

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function defaultGenerateMutationId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function isNetworkFailureMessage(message: string): boolean {
  return /network|failed to fetch|fetch failed|load failed|timeout|timed out|abort|econnrefused|offline|socket/i.test(
    message,
  );
}

function classifyRpcError(
  error: RpcErrorShape,
  mutationId?: string,
): PosApiError {
  const rawMessage = error.message || 'POS request failed.';
  const code = String(error.code || '').toUpperCase();

  if (isNetworkFailureMessage(rawMessage)) {
    return new PosApiError(rawMessage, {
      code: 'NETWORK_ERROR',
      mutationId,
      isNetworkError: true,
    });
  }

  if (
    code === '42883'
    || code === 'PGRST202'
    || code === 'PGRST205'
    || code === '42P01'
    || /could not find the function|function .* does not exist/i.test(rawMessage)
  ) {
    return new PosApiError(
      'Required POS database function or schema migration is not applied yet.',
      {
        code: 'MIGRATION_NOT_APPLIED',
        status: 503,
        mutationId,
      },
    );
  }

  if (code === 'SESSION_SUPERSEDED' || /signed in on another device|session.*superseded/i.test(rawMessage)) {
    return new PosApiError(rawMessage, {
      code: 'SESSION_SUPERSEDED',
      status: 409,
      mutationId,
    });
  }

  if (code === 'DEVICE_SESSION_DB_UNAVAILABLE' || error.status === 503) {
    return new PosApiError(rawMessage, {
      code: 'DB_UNAVAILABLE',
      status: 503,
      mutationId,
    });
  }

  if (code === '40001' || /concurrency conflict/i.test(rawMessage)) {
    return new PosApiError(rawMessage, {
      code: 'CONCURRENCY_CONFLICT',
      status: 409,
      mutationId,
    });
  }

  if (code === '42501' || /authenticated rd dashboard staff access is required|permission denied|admin/i.test(rawMessage)) {
    const expired = /\bjwt\b|token\s*expired|expired\s*(?:jwt|token)|invalid\s*(?:jwt|token)/i.test(rawMessage);
    return new PosApiError(rawMessage, {
      code: expired ? 'AUTH_EXPIRED' : 'FORBIDDEN',
      status: expired ? 401 : 403,
      mutationId,
    });
  }

  if (
    code === '23514'
    || /insufficient wallet|wallet balance|payment.*mismatch|settlement failed|receivable/i.test(rawMessage)
  ) {
    return new PosApiError(rawMessage, {
      code: 'PAYMENT_SETTLEMENT_FAILED',
      status: error.status ?? 400,
      mutationId,
    });
  }

  if (code === '23505' || /duplicate mutation id|belongs to another user/i.test(rawMessage)) {
    return new PosApiError(rawMessage, {
      code: 'DUPLICATE_MUTATION',
      status: 409,
      mutationId,
    });
  }

  if (/jwt/i.test(rawMessage) && /expired|invalid|missing/i.test(rawMessage)) {
    return new PosApiError('Your authentication session expired. Please sign in again.', {
      code: 'AUTH_EXPIRED',
      status: 401,
      mutationId,
    });
  }

  if (/not found/i.test(rawMessage)) {
    return new PosApiError(rawMessage, {
      code: 'NOT_FOUND',
      status: 404,
      mutationId,
    });
  }

  return new PosApiError(rawMessage, {
    code: 'VALIDATION_ERROR',
    status: error.status ?? 400,
    mutationId,
  });
}

function normalizePosSummary(raw: JsonRecord, items: readonly PosBill[]): PosBillSummary {
  const numberField = (key: string): number => {
    const val = Number(raw[key]);
    return Number.isFinite(val) ? val : 0;
  };

  if (Object.keys(raw).length === 0) {
    let totalBilledInr = 0;
    let totalSetupBilledInr = 0;
    let totalFoodBilledInr = 0;
    let totalCashInr = 0;
    let totalUpiInr = 0;
    let totalWalletInr = 0;
    let totalReceivedInr = 0;
    let fullCashCount = 0;
    let fullUpiCount = 0;
    let fullWalletCount = 0;
    let partialSplitCount = 0;

    for (const bill of items) {
      const walletAmt = Number(bill.walletAmountInr ?? 0);
      totalBilledInr += bill.totalAmountInr;
      totalSetupBilledInr += Number(bill.setupSubtotalInr ?? (bill.initialSubtotalInr + bill.extensionSubtotalInr));
      totalFoodBilledInr += Number(bill.foodSubtotalInr ?? 0);
      totalCashInr += bill.cashAmountInr;
      totalUpiInr += bill.upiAmountInr;
      totalWalletInr += walletAmt;
      totalReceivedInr += bill.totalReceivedInr;
      if (bill.paymentMode === 'FULL_CASH') fullCashCount += 1;
      else if (bill.paymentMode === 'FULL_UPI') fullUpiCount += 1;
      else if (bill.paymentMode === 'FULL_WALLET') fullWalletCount += 1;
      else partialSplitCount += 1;
    }

    return {
      totalBills: items.length,
      totalBilledInr,
      totalSetupBilledInr,
      totalFoodBilledInr,
      totalCashInr,
      totalUpiInr,
      totalWalletInr,
      totalReceivedInr,
      fullCashCount,
      fullUpiCount,
      fullWalletCount,
      partialSplitCount,
    };
  }

  return {
    totalBills: numberField('totalBills'),
    totalBilledInr: numberField('totalBilledInr'),
    totalSetupBilledInr: raw.totalSetupBilledInr !== undefined ? numberField('totalSetupBilledInr') : undefined,
    totalFoodBilledInr: raw.totalFoodBilledInr !== undefined ? numberField('totalFoodBilledInr') : undefined,
    totalCashInr: numberField('totalCashInr'),
    totalUpiInr: numberField('totalUpiInr'),
    totalWalletInr: raw.totalWalletInr !== undefined ? numberField('totalWalletInr') : 0,
    totalReceivedInr: numberField('totalReceivedInr'),
    fullCashCount: numberField('fullCashCount'),
    fullUpiCount: numberField('fullUpiCount'),
    fullWalletCount: raw.fullWalletCount !== undefined ? numberField('fullWalletCount') : 0,
    partialSplitCount: numberField('partialSplitCount'),
  };
}

function normalizePosFoodCategoryRecord(raw: unknown): PosFoodCategoryRecord {
  const rec = asRecord(raw);
  const id = String(rec.id ?? '').trim();
  return {
    id,
    name: String(rec.name ?? id),
    sortOrder: Number.isFinite(Number(rec.sortOrder)) ? Math.trunc(Number(rec.sortOrder)) : 0,
    isActive: typeof rec.isActive === 'boolean' ? rec.isActive : true,
  };
}

function normalizePosFoodCatalogItem(raw: unknown): PosFoodItem {
  const rec = asRecord(raw);
  const categoryId = String(rec.categoryId ?? rec.category_id ?? rec.category ?? '').trim();
  const categoryName = String(rec.categoryName ?? rec.categoryLabel ?? rec.category_label ?? categoryId);
  const rawType = String(rec.itemType ?? rec.item_type ?? 'FOOD').trim().toUpperCase();
  const itemType: PosFoodItemType = rawType === 'ADD_ON' ? 'ADD_ON' : 'FOOD';
  const rawPrice = rec.priceInr ?? rec.price_inr;
  const parsedPrice = rawPrice !== null && rawPrice !== undefined && rawPrice !== '' ? Number(rawPrice) : NaN;
  const priceInr = Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.trunc(parsedPrice) : null;

  return hydrateFoodItemWithMedia({
    id: String(rec.id ?? '').trim().toLowerCase(),
    code: String(rec.code ?? String(rec.id ?? '').toUpperCase()),
    name: String(rec.name ?? rec.display_name ?? ''),
    description: typeof rec.description === 'string' && rec.description.trim() ? rec.description.trim() : null,
    imageUrl: sanitizePersistentFoodImageUrl(rec.imageUrl ?? rec.image_url),
    imagePosition: rec.imagePosition ?? rec.image_position
      ? normalizeFoodImagePosition(rec.imagePosition ?? rec.image_position)
      : undefined,
    imageFit: rec.imageFit ?? rec.image_fit
      ? normalizeFoodImageFit(rec.imageFit ?? rec.image_fit)
      : undefined,
    category: categoryId,
    categoryLabel: categoryName,
    categoryId,
    categoryName,
    categorySortOrder: rec.categorySortOrder !== undefined ? Math.trunc(Number(rec.categorySortOrder) || 0) : undefined,
    categoryIsActive: typeof rec.categoryIsActive === 'boolean' ? rec.categoryIsActive : undefined,
    itemType,
    priceInr,
    sortOrder: Number.isFinite(Number(rec.sortOrder ?? rec.sort_order)) ? Math.trunc(Number(rec.sortOrder ?? rec.sort_order)) : 0,
    isActive: typeof rec.isActive === 'boolean' ? rec.isActive : true,
  });
}

function normalizePosBillFoodItem(raw: unknown): PosBillFoodItem {
  const rec = asRecord(raw);
  const categoryIdSnapshot = String(rec.categoryIdSnapshot ?? rec.category_id_snapshot ?? rec.categorySnapshot ?? '').trim();
  const rawType = String(rec.itemTypeSnapshot ?? rec.item_type_snapshot ?? 'FOOD').trim().toUpperCase();
  return {
    id: String(rec.id ?? ''),
    billId: String(rec.billId ?? rec.bill_id ?? ''),
    foodItemId: String(rec.foodItemId ?? rec.food_item_id ?? '').trim().toLowerCase(),
    foodNameSnapshot: String(rec.foodNameSnapshot ?? rec.food_name_snapshot ?? ''),
    categorySnapshot: String(rec.categorySnapshot ?? categoryIdSnapshot),
    categoryLabelSnapshot: String(rec.categoryLabelSnapshot ?? rec.category_label_snapshot ?? categoryIdSnapshot),
    categoryIdSnapshot,
    itemTypeSnapshot: rawType === 'ADD_ON' ? 'ADD_ON' : 'FOOD',
    unitPriceSnapshotInr: Math.trunc(Number(rec.unitPriceSnapshotInr ?? rec.unit_price_snapshot_inr ?? 0) || 0),
    quantity: Math.max(1, Math.trunc(Number(rec.quantity ?? 1) || 1)),
    lineTotalInr: Math.trunc(Number(rec.lineTotalInr ?? rec.line_total_inr ?? 0) || 0),
    sortOrder: Math.trunc(Number(rec.sortOrder ?? rec.sort_order ?? 0) || 0),
    createdAtIso: String(rec.createdAtIso ?? rec.created_at ?? ''),
  };
}

function normalizePosFoodCategorySubtotal(raw: unknown): PosFoodCategorySubtotal {
  const rec = asRecord(raw);
  const categoryId = String(rec.categoryId ?? rec.category ?? '').trim();
  return {
    categoryId,
    category: String(rec.category ?? categoryId),
    categoryLabel: String(rec.categoryLabel ?? categoryId),
    categorySortOrder: rec.categorySortOrder !== undefined ? Math.trunc(Number(rec.categorySortOrder) || 0) : undefined,
    itemCount: Math.trunc(Number(rec.itemCount ?? 0) || 0),
    totalQuantity: Math.trunc(Number(rec.totalQuantity ?? 0) || 0),
    subtotalInr: Math.trunc(Number(rec.subtotalInr ?? 0) || 0),
  };
}

function normalizePosBillItem(raw: unknown): PosBillItem {
  const rec = asRecord(raw);
  const rawDuration = rec.durationMinutes ?? rec.duration_minutes;
  const rawUnitPrice = rec.unitPriceSnapshotInr ?? rec.unit_price_snapshot_inr;
  const rawQuantity = rec.quantity;
  const durationMinutes =
    rawDuration !== null && rawDuration !== undefined && rawDuration !== ''
      ? Math.trunc(Number(rawDuration))
      : null;
  const quantity =
    rawQuantity !== null && rawQuantity !== undefined && rawQuantity !== ''
      ? Math.max(1, Math.trunc(Number(rawQuantity)))
      : 1;
  const unitPriceSnapshotInr =
    rawUnitPrice !== null && rawUnitPrice !== undefined && rawUnitPrice !== ''
      ? Math.trunc(Number(rawUnitPrice))
      : null;
  const productSku =
    typeof (rec.productSku ?? rec.product_sku) === 'string' && String(rec.productSku ?? rec.product_sku).trim()
      ? String(rec.productSku ?? rec.product_sku).trim()
      : null;

  return {
    ...(rec as unknown as PosBillItem),
    productSku,
    durationMinutes: durationMinutes && Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : null,
    quantity: Number.isFinite(quantity) ? quantity : 1,
    unitPriceSnapshotInr:
      unitPriceSnapshotInr !== null && Number.isFinite(unitPriceSnapshotInr) && unitPriceSnapshotInr >= 0
        ? unitPriceSnapshotInr
        : null,
  };
}

function normalizePosBill(raw: unknown): PosBill {
  const rec = asRecord(raw);
  if (typeof rec.id !== 'string' || typeof rec.billNumber !== 'string') {
    throw new PosApiError('Malformed POS bill payload received from server.', {
      code: 'SERVER_ERROR',
      status: 500,
    });
  }
  const bill = rec as unknown as PosBill;
  const cashAmountInr = Number(bill.cashAmountInr ?? 0);
  const upiAmountInr = Number(bill.upiAmountInr ?? 0);
  const walletAmountInr = Number(bill.walletAmountInr ?? 0);
  const amountDueInr = Number(bill.amountDueInr ?? 0);
  const initialSubtotalInr = Number(bill.initialSubtotalInr ?? 0);
  const extensionSubtotalInr = Number(bill.extensionSubtotalInr ?? 0);
  const items = Array.isArray(bill.items) ? bill.items.map(normalizePosBillItem) : [];
  const foodItems = Array.isArray(bill.foodItems)
    ? bill.foodItems.map(normalizePosBillFoodItem)
    : [];
  const foodCategorySubtotals = Array.isArray(bill.foodCategorySubtotals)
    ? bill.foodCategorySubtotals.map(normalizePosFoodCategorySubtotal)
    : [];
  const foodSubtotalInr = bill.foodSubtotalInr !== undefined
    ? Number(bill.foodSubtotalInr)
    : foodItems.reduce((sum, f) => sum + Number(f.lineTotalInr ?? 0), 0);
  const setupSubtotalInr = bill.setupSubtotalInr !== undefined
    ? Number(bill.setupSubtotalInr)
    : initialSubtotalInr + extensionSubtotalInr;
  const rawStatus = typeof bill.paymentStatus === 'string' ? bill.paymentStatus.trim().toUpperCase() : 'PAID';

  return {
    ...bill,
    memberId: typeof bill.memberId === 'string' && bill.memberId.trim() ? bill.memberId.trim() : null,
    memberCode: typeof bill.memberCode === 'string' && bill.memberCode.trim() ? bill.memberCode.trim() : null,
    initialSubtotalInr,
    extensionSubtotalInr,
    setupSubtotalInr,
    foodSubtotalInr,
    cashAmountInr,
    upiAmountInr,
    walletAmountInr,
    amountDueInr,
    totalReceivedInr: Number(bill.totalReceivedInr ?? cashAmountInr + upiAmountInr + walletAmountInr),
    paymentStatus: (rawStatus === 'PARTIAL' || rawStatus === 'PARTIALLY_PAID' || rawStatus === 'UNPAID' ? rawStatus : 'PAID') as PosBill['paymentStatus'],
    isVoided: bill.isVoided === true,
    voidedAtIso: typeof bill.voidedAtIso === 'string' && bill.voidedAtIso ? bill.voidedAtIso : null,
    voidedBy: typeof bill.voidedBy === 'string' && bill.voidedBy ? bill.voidedBy : null,
    voidReason: typeof bill.voidReason === 'string' && bill.voidReason ? bill.voidReason : null,
    refundMethod: typeof bill.refundMethod === 'string' && bill.refundMethod ? bill.refundMethod : null,
    refundCashInr: Number(bill.refundCashInr ?? 0),
    refundUpiInr: Number(bill.refundUpiInr ?? 0),
    refundWalletInr: Number(bill.refundWalletInr ?? 0),
    walletReversalTransactionId:
      typeof bill.walletReversalTransactionId === 'string' && bill.walletReversalTransactionId
        ? bill.walletReversalTransactionId
        : null,
    correctionCount: Number(bill.correctionCount ?? 0),
    version: Number(bill.version ?? 1),
    items,
    foodItems,
    categorySubtotals: Array.isArray(bill.categorySubtotals) ? bill.categorySubtotals : [],
    foodCategorySubtotals,
    payments: Array.isArray(bill.payments) ? bill.payments : [],
    corrections: Array.isArray(bill.corrections) ? bill.corrections : [],
  };
}

function getPosIstDateKey(offsetDays = 0, nowMs: number = Date.now()): string {
  const targetMs = nowMs + offsetDays * 86_400_000;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(targetMs));
}

export function resolvePosFilterDateWindow(
  filter: Pick<PosBillHistoryFilter, 'dateRange' | 'businessDate' | 'startDate' | 'endDate'>,
  nowMs: number = Date.now(),
): { startDate: string | null; endDate: string | null } {
  const dateRange = filter.dateRange ?? 'today';
  const todayKey = getPosIstDateKey(0, nowMs);

  if (filter.businessDate) {
    return { startDate: filter.businessDate, endDate: filter.businessDate };
  }
  if (dateRange === 'today') {
    return { startDate: todayKey, endDate: todayKey };
  }
  if (dateRange === 'yesterday') {
    const yesterdayKey = getPosIstDateKey(-1, nowMs);
    return { startDate: yesterdayKey, endDate: yesterdayKey };
  }
  if (dateRange === 'last7days') {
    return { startDate: getPosIstDateKey(-6, nowMs), endDate: todayKey };
  }
  if (dateRange === 'thismonth') {
    return { startDate: `${todayKey.slice(0, 7)}-01`, endDate: todayKey };
  }
  if (dateRange === 'thisyear') {
    return { startDate: `${todayKey.slice(0, 4)}-01-01`, endDate: todayKey };
  }
  if (dateRange === 'custom') {
    return { startDate: filter.startDate ?? null, endDate: filter.endDate ?? null };
  }
  return { startDate: null, endDate: null };
}

function buildFinancialsCacheKey(filter: PosFinancialsFilter): string {
  return JSON.stringify({
    dateRange: filter.dateRange ?? 'today',
    businessDate: filter.businessDate ?? null,
    startDate: filter.startDate ?? null,
    endDate: filter.endDate ?? null,
  });
}

function filterCachedBills(
  bills: readonly PosBill[],
  filter: PosBillHistoryFilter,
  nowMs: number = Date.now(),
): PosBill[] {
  const paymentMode = filter.paymentMode && filter.paymentMode !== 'ALL' ? filter.paymentMode : null;
  const paymentMethod = filter.paymentMethod && filter.paymentMethod !== 'ALL' ? filter.paymentMethod : null;
  const setupId = filter.setupId && filter.setupId !== 'ALL' ? filter.setupId : null;
  const setupQuery = filter.setupQuery?.trim().toLowerCase() || '';
  const billNumberQuery = filter.billNumber?.trim().toLowerCase() || '';
  const customerQuery = filter.customerQuery?.trim().toLowerCase() || '';
  const { startDate, endDate } = resolvePosFilterDateWindow(filter, nowMs);

  return bills
    .filter((bill) => {
      if (filter.onlyVoided) {
        if (!bill.isVoided) return false;
      } else if (!filter.includeVoided && bill.isVoided) {
        return false;
      }
      if (startDate && bill.businessDate < startDate) return false;
      if (endDate && bill.businessDate > endDate) return false;
      if (paymentMode && bill.paymentMode !== paymentMode) return false;
      if (paymentMethod) {
        const net = bill.payments
          .filter((p) => p.method === paymentMethod)
          .reduce((acc, p) => acc + p.amountInr, 0);
        if (net <= 0) return false;
      }
      if (setupId && !bill.items.some((i) => i.setupId === setupId)) return false;
      if (
        setupQuery
        && !bill.items.some(
          (i) =>
            i.setupId.toLowerCase().includes(setupQuery)
            || i.setupCodeSnapshot.toLowerCase().includes(setupQuery)
            || i.setupNameSnapshot.toLowerCase().includes(setupQuery)
            || i.categorySnapshot.toLowerCase().includes(setupQuery)
            || i.categoryLabelSnapshot.toLowerCase().includes(setupQuery)
            || (i.productSku ?? '').toLowerCase().includes(setupQuery),
        )
        && !(bill.foodItems ?? []).some(
          (f) =>
            f.foodItemId.toLowerCase().includes(setupQuery)
            || f.foodNameSnapshot.toLowerCase().includes(setupQuery)
            || f.categorySnapshot.toLowerCase().includes(setupQuery)
            || f.categoryLabelSnapshot.toLowerCase().includes(setupQuery),
        )
      ) {
        return false;
      }
      if (billNumberQuery && !bill.billNumber.toLowerCase().includes(billNumberQuery)) return false;
      if (
        customerQuery
        && !bill.customerName.toLowerCase().includes(customerQuery)
        && !(bill.customerPhone || '').toLowerCase().includes(customerQuery)
        && !bill.billNumber.toLowerCase().includes(customerQuery)
        && !(bill.foodItems ?? []).some((f) => f.foodNameSnapshot.toLowerCase().includes(customerQuery))
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
}

function buildCreateBillPayload(
  input: PosBillCreateInput,
  foodCatalog: readonly PosFoodItem[] = [],
  pricingRules: readonly PosPricingRule[] = readCurrentLiveGamingRates(),
): JsonRecord {
  const setupLines = input.lines ?? [];
  const foodLines = input.foodLines ?? [];
  const pricing = calculatePosBillPricing(
    setupLines,
    pricingRules,
    undefined,
    foodLines,
    foodCatalog,
  );
  const payment = resolvePosPaymentInput(pricing.totalAmountInr, input.payment);

  return {
    customerName: input.customerName?.trim() || 'Walk-in Customer',
    customerPhone: input.customerPhone?.trim() || null,
    ...(input.memberId?.trim() ? { memberId: input.memberId.trim() } : {}),
    ...(input.memberCode?.trim() ? { memberCode: input.memberCode.trim() } : {}),
    lines: setupLines.map((line) => ({
      setupId: line.setupId,
      ...(line.category ? { category: line.category } : {}),
      ...(line.productSku ? { productSku: line.productSku } : {}),
      playerCount: line.playerCount,
      initialHours: line.initialHours,
      ...(typeof line.durationMinutes === 'number' ? { durationMinutes: line.durationMinutes } : {}),
      ...(typeof line.quantity === 'number' ? { quantity: line.quantity } : {}),
      extensionCount: line.extensionCount ?? 0,
    })),
    foodLines: foodLines.map((line) => ({
      foodItemId: line.foodItemId,
      quantity: line.quantity,
    })),
    payment: {
      mode: payment.mode,
      cashAmountInr: payment.cashAmountInr,
      upiAmountInr: payment.upiAmountInr,
      walletAmountInr: payment.walletAmountInr ?? 0,
      referenceNote: input.payment.referenceNote?.trim() || null,
    },
  };
}

function buildCorrectBillPayload(
  input: PosBillCorrectInput,
  foodCatalog: readonly PosFoodItem[] = [],
  pricingRules: readonly PosPricingRule[] = readCurrentLiveGamingRates(),
): JsonRecord {
  const billId = input.billId?.trim();
  if (!billId) {
    throw new PosApiError('billId is required to correct a POS bill.', {
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  }
  const reason = input.correctionReason?.trim() || '';
  if (reason.length < 2) {
    throw new PosApiError('A correction reason (at least 2 characters) is required.', {
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  }
  const setupLines = input.lines ?? [];
  const foodLines = input.foodLines ?? [];
  const pricing = calculatePosBillPricing(
    setupLines,
    pricingRules,
    undefined,
    foodLines,
    foodCatalog,
  );
  const walletAmt = Math.max(0, Math.round(input.walletAmountInr ?? 0));
  derivePosPaymentMode(pricing.totalAmountInr, input.cashAmountInr, input.upiAmountInr, walletAmt);

  return {
    billId,
    expectedVersion: input.expectedVersion ?? null,
    correctionReason: reason,
    customerName: input.customerName?.trim() || 'Walk-in Customer',
    customerPhone: input.customerPhone?.trim() || null,
    lines: setupLines.map((line) => ({
      setupId: line.setupId,
      ...(line.category ? { category: line.category } : {}),
      ...(line.productSku ? { productSku: line.productSku } : {}),
      playerCount: line.playerCount,
      initialHours: line.initialHours,
      ...(typeof line.durationMinutes === 'number' ? { durationMinutes: line.durationMinutes } : {}),
      ...(typeof line.quantity === 'number' ? { quantity: line.quantity } : {}),
      extensionCount: line.extensionCount ?? 0,
    })),
    foodLines: foodLines.map((line) => ({
      foodItemId: line.foodItemId,
      quantity: line.quantity,
    })),
    cashAmountInr: input.cashAmountInr,
    upiAmountInr: input.upiAmountInr,
    walletAmountInr: walletAmt,
    referenceNote: input.referenceNote?.trim() || null,
  };
}

export function createPosApi(deps: PosApiDeps) {
  const genId = deps.generateMutationId ?? defaultGenerateMutationId;
  const getNowIso = deps.nowIso ?? (() => new Date().toISOString());

  async function requireAuth(): Promise<void> {
    const token = await deps.getAuthToken();
    if (!token || token.trim().length === 0) {
      throw new PosApiError('Staff authentication required. Please sign in to access POS Billing.', {
        code: 'AUTH_REQUIRED',
        status: 401,
      });
    }
  }

  async function callRpc<TData = unknown>(
    fnName: string,
    params?: Record<string, unknown>,
    mutationId?: string,
  ): Promise<TData> {
    await requireAuth();
    let response: RpcResponseShape<TData>;
    try {
      response = await deps.invokeRpc<TData>(fnName, params);
    } catch (thrown) {
      const msg = thrown instanceof Error ? thrown.message : String(thrown || 'Network request failed.');
      throw new PosApiError(msg, {
        code: isNetworkFailureMessage(msg) ? 'NETWORK_ERROR' : 'SERVER_ERROR',
        mutationId,
        isNetworkError: isNetworkFailureMessage(msg),
        cause: thrown,
      });
    }

    if (response.error) {
      throw classifyRpcError(response.error, mutationId);
    }
    return response.data as TData;
  }

  async function invalidatePricingCache(): Promise<void> {
    await deps.storage.clearPricingMatrix();
  }

  async function invalidateFinancialsCache(): Promise<void> {
    await deps.storage.clearFinancialsCache();
  }

  async function fetchPosPricingRules(
    options: PosPricingFetchOptions = {},
  ): Promise<PosPricingMatrixResponse> {
    if (options.forceRefresh && deps.isOnline()) {
      await deps.storage.clearPricingMatrix();
    }

    if (!deps.isOnline()) {
      const cached = await deps.storage.readPricingMatrix();
      if (cached) return cached;
      throw new PosApiError('Offline and no cached POS pricing matrix is available.', {
        code: 'NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    try {
      const previousCached = await deps.storage.readPricingMatrix();
      const data = await callRpc<unknown>('rd_pos_get_pricing_rules');
      const rec = asRecord(data);
      const rawFoodCategories = Array.isArray(rec.foodCategories) ? rec.foodCategories : [];
      const rawFoodItems = Array.isArray(rec.foodItems) ? rec.foodItems : [];
      const foodItems = rawFoodItems.map(normalizePosFoodCatalogItem);
      const foodCategories: PosFoodCategoryRecord[] = rawFoodCategories.length > 0
        ? rawFoodCategories.map(normalizePosFoodCategoryRecord)
        : Array.from(
            new Map(
              foodItems.map((item) => [
                item.categoryId,
                {
                  id: item.categoryId,
                  name: item.categoryName || item.categoryLabel,
                  sortOrder: item.categorySortOrder ?? 0,
                  isActive: true,
                },
              ]),
            ).values(),
          );
      const matrix: PosPricingMatrixResponse = {
        pricingVersion: String(rec.pricingVersion || POS_PRICING_VERSION),
        foodCatalogVersion: typeof rec.foodCatalogVersion === 'string' ? rec.foodCatalogVersion : undefined,
        setups: (Array.isArray(rec.setups) ? rec.setups : []) as PosSetupCatalogEntry[],
        rules: (Array.isArray(rec.rules) ? rec.rules : []) as PosPricingMatrixEntry[],
        foodCategories,
        foodItems,
      };

      const rulesChanged =
        !previousCached
        || previousCached.pricingVersion !== matrix.pricingVersion
        || previousCached.foodCatalogVersion !== matrix.foodCatalogVersion
        || JSON.stringify(previousCached.rules) !== JSON.stringify(matrix.rules)
        || JSON.stringify(previousCached.foodCategories ?? []) !== JSON.stringify(matrix.foodCategories ?? [])
        || JSON.stringify(previousCached.foodItems ?? []) !== JSON.stringify(matrix.foodItems ?? []);

      if (rulesChanged) {
        await deps.storage.clearPricingMatrix();
        await deps.storage.setMetadata('pricingUpdatedAtIso', getNowIso());
      }
      await deps.storage.cachePricingMatrix(matrix);
      return matrix;
    } catch (error) {
      if (error instanceof PosApiError && error.isNetworkError) {
        const cached = await deps.storage.readPricingMatrix();
        if (cached) return cached;
      }
      throw error;
    }
  }

  async function resolveActiveFoodCatalog(): Promise<readonly PosFoodItem[]> {
    const cached = await deps.storage.readPricingMatrix().catch(() => null);
    if (cached?.foodItems && cached.foodItems.length > 0) {
      return cached.foodItems;
    }
    if (!deps.isOnline()) {
      throw new PosApiError(
        'Live POS food catalogue is unavailable offline. Reconnect to load the latest food menu.',
        {
          code: 'NETWORK_ERROR',
          isNetworkError: true,
        },
      );
    }
    const fresh = await fetchPosPricingRules({ forceRefresh: false });
    return fresh.foodItems ?? [];
  }

  async function createPosBill(input: PosBillCreateInput): Promise<PosCreateBillSubmissionResult> {
    const foodCatalog = (input.foodLines?.length ?? 0) > 0
      ? await resolveActiveFoodCatalog()
      : [];
    const payload = buildCreateBillPayload(input, foodCatalog);
    const mutationId = input.mutationId?.trim() || genId('posmut');
    const nowIso = getNowIso();

    if (!deps.isOnline()) {
      const requestedMode = input.payment.mode ?? 'FULL_UPI';
      const requestedUpi = input.payment.upiAmountInr ?? 0;
      const isCashOnlyOffline = requestedMode === 'FULL_CASH' && requestedUpi <= 0;

      if (!isCashOnlyOffline) {
        throw new PosApiError(
          'UPI payments cannot be verified offline. Switch to Cash to save and print offline, or reconnect to verify UPI.',
          {
            code: 'OFFLINE_PAYMENT_BLOCKED',
            mutationId,
            isNetworkError: true,
            isUnresolved: false,
          },
        );
      }

      const cachedMatrix = await deps.storage.readPricingMatrix();
      if (
        !cachedMatrix
        || !Array.isArray(cachedMatrix.setups)
        || cachedMatrix.setups.length === 0
        || !Array.isArray(cachedMatrix.rules)
        || cachedMatrix.rules.length === 0
      ) {
        throw new PosApiError(
          'Offline Cash billing requires a synced setup rate matrix. Connect once online to cache pricing before billing offline.',
          {
            code: 'OFFLINE_PAYMENT_BLOCKED',
            mutationId,
            isNetworkError: true,
            isUnresolved: false,
          },
        );
      }

      const matrixSetups = cachedMatrix.setups
        .filter((s) => s.isActive)
        .map((s) => ({
          id: s.id,
          code: s.setupCode,
          name: s.displayName,
          category: s.category,
          categoryLabel: s.categoryLabel,
          platform: s.platform,
          maxPlayers: s.maxPlayers,
          sortOrder: s.sortOrder,
        }));
      const matrixRules = (cachedMatrix?.rules ?? [])
        .filter((r) => r.isActive)
        .map((r) => {
          const allow2h = isTwoHourDurationAllowedForCategory(r.category);
          const durationOptions = resolveEffectiveDurationOptions({
            category: r.category,
            hourlyRateInr: r.hourlyRateInr,
            extensionRate30mInr: r.extensionRateInr,
            twoHourRateInr: allow2h ? r.twoHourRateInr : undefined,
            durationOptions: r.durationOptions,
          });
          return {
            id: r.id,
            category: r.category,
            categoryLabel: r.categoryLabel,
            setupId: r.setupId ?? null,
            setupCode: r.setupCode ?? null,
            isActive: r.isActive,
            playerCount: r.playerCount,
            hourlyRateInr: r.hourlyRateInr,
            extensionRate30mInr: r.extensionRateInr,
            ...(allow2h
              ? {
                  twoHourRateInr: resolveTwoHourRateInr({
                    hourlyRateInr: r.hourlyRateInr,
                    twoHourRateInr: r.twoHourRateInr,
                    durationOptions,
                  }),
                }
              : {}),
            durationOptions,
            currency: 'INR' as const,
          };
        });

      const calculated = calculatePosBillPricing(
        input.lines ?? [],
        matrixRules,
        matrixSetups,
        input.foodLines ?? [],
        cachedMatrix?.foodItems ?? foodCatalog,
      );

      const nowMs = Date.parse(nowIso);
      const businessDate = getIstDateIsoFromMs(Number.isFinite(nowMs) ? nowMs : Date.now());
      const offlineBillId = `offline_${mutationId}`;
      const suffix = mutationId.replace(/[^a-zA-Z0-9]/g, '').slice(-5).toUpperCase().padStart(5, '0');
      const provisionalBillNumber = `OFF-${suffix}`;

      const offlineBill: PosBill = {
        id: offlineBillId,
        billNumber: provisionalBillNumber,
        businessDate,
        customerName: input.customerName?.trim() || 'Walk-in Customer',
        customerPhone: input.customerPhone?.trim() || null,
        memberId: input.memberId?.trim() || null,
        memberCode: input.memberCode?.trim() || null,
        items: calculated.lines.map((line, idx) => ({
          id: `${offlineBillId}_i_${idx + 1}`,
          billId: offlineBillId,
          setupId: line.setup.id,
          setupCodeSnapshot: line.setup.code,
          setupNameSnapshot: line.setup.name,
          categorySnapshot: line.setup.category,
          categoryLabelSnapshot: line.setup.categoryLabel,
          platformSnapshot: line.setup.platform,
          playerCount: line.playerCount,
          initialHours: line.initialHours,
          initialDurationMinutes: line.initialDurationMinutes,
          extensionCount: line.extensionCount,
          extensionDurationMinutes: line.extensionDurationMinutes,
          totalDurationMinutes: line.totalDurationMinutes,
          hourlyRateSnapshotInr: line.hourlyRateInr,
          extensionRate30mSnapshotInr: line.extensionRate30mInr,
          initialAmountInr: line.initialAmountInr,
          extensionAmountInr: line.extensionAmountInr,
          lineTotalInr: line.lineTotalInr,
          productSku: line.productSku ?? null,
          durationMinutes: line.durationMinutes ?? null,
          quantity: line.quantity,
          unitPriceSnapshotInr: line.unitPriceSnapshotInr ?? null,
          pricingVersionSnapshot: cachedMatrix?.pricingVersion || POS_PRICING_VERSION,
          createdAtIso: nowIso,
        })),
        foodItems: calculated.foodLines.map((line, idx) => ({
          id: `${offlineBillId}_f_${idx + 1}`,
          billId: offlineBillId,
          foodItemId: line.foodItem.id,
          foodNameSnapshot: line.foodItem.name,
          categorySnapshot: line.foodItem.category,
          categoryLabelSnapshot: line.foodItem.categoryName || line.foodItem.categoryLabel,
          categoryIdSnapshot: line.foodItem.categoryId,
          itemTypeSnapshot: line.foodItem.itemType,
          quantity: line.quantity,
          unitPriceSnapshotInr: line.unitPriceInr,
          lineTotalInr: line.lineTotalInr,
          sortOrder: idx + 1,
          createdAtIso: nowIso,
        })),
        categorySubtotals: calculated.categorySubtotals,
        foodCategorySubtotals: calculated.foodCategorySubtotals,
        initialSubtotalInr: calculated.initialSubtotalInr,
        extensionSubtotalInr: calculated.extensionSubtotalInr,
        setupSubtotalInr: calculated.setupSubtotalInr,
        foodSubtotalInr: calculated.foodSubtotalInr,
        totalAmountInr: calculated.totalAmountInr,
        paymentMode: 'FULL_CASH',
        paymentStatus: 'PAID',
        cashAmountInr: calculated.totalAmountInr,
        upiAmountInr: 0,
        totalReceivedInr: calculated.totalAmountInr,
        payments: [
          {
            id: `${offlineBillId}_p_cash`,
            billId: offlineBillId,
            entryType: 'INITIAL',
            method: 'CASH',
            amountInr: calculated.totalAmountInr,
            received: true,
            referenceNote: input.payment.referenceNote?.trim() || null,
            createdAtIso: nowIso,
          },
        ],
        correctionCount: 0,
        currency: 'INR',
        pricingVersion: cachedMatrix?.pricingVersion || POS_PRICING_VERSION,
        version: 1,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        syncStatus: 'PENDING_SYNC',
        offlineMutationId: mutationId,
      };

      const op: PosPendingOperation = {
        mutationId,
        operation: 'pos_create_bill',
        billId: offlineBillId,
        payload,
        state: 'pending_offline_sync',
        isFinancialPayment: true,
        attempts: 0,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      };

      await deps.storage.upsertBill(offlineBill);
      await deps.storage.upsertPendingOp(op);
      await deps.storage.clearFinancialsCache();

      return {
        status: 'CONFIRMED',
        bill: offlineBill,
        mutationId,
        syncStatus: 'PENDING_SYNC',
        message: 'Saved offline locally (Cash). Will sync automatically when connection returns.',
      };
    }

    try {
      const raw = await callRpc<unknown>(
        'rd_pos_create_bill',
        {
          p_payload: payload,
          p_mutation_id: mutationId,
          p_client_timestamp: nowIso,
        },
        mutationId,
      );
      const rec = asRecord(raw);
      const bill = normalizePosBill(rec.bill);
      await deps.storage.upsertBill(bill);
      await deps.storage.clearFinancialsCache();
      await deps.storage.removePendingOp(mutationId);
      await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
      notifyWalletMembersChanged({ memberId: bill.memberId ?? null, reason: 'POS_BILL_CREATED' });
      return {
        status: 'CONFIRMED',
        bill,
        mutationId,
        syncStatus: 'SYNCED',
      };
    } catch (error) {
      if (error instanceof PosApiError && error.isNetworkError) {
        const op: PosPendingOperation = {
          mutationId,
          operation: 'pos_create_bill',
          payload,
          state: 'manual_confirmation_required',
          isFinancialPayment: true,
          attempts: 1,
          lastError: error.message,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        };
        await deps.storage.upsertPendingOp(op);
        return {
          status: 'UNRESOLVED',
          mutationId,
          syncStatus: 'UNRESOLVED_PENDING',
          message: 'Connection interrupted during bill and payment creation. Verify bill history before retrying with the original mutation ID.',
        };
      }
      throw error;
    }
  }

  async function correctPosBill(input: PosBillCorrectInput): Promise<PosBill> {
    const foodCatalog = (input.foodLines?.length ?? 0) > 0
      ? await resolveActiveFoodCatalog()
      : [];
    const payload = buildCorrectBillPayload(input, foodCatalog);
    const mutationId = input.mutationId?.trim() || genId('poscorr');
    const nowIso = getNowIso();

    if (!deps.isOnline()) {
      throw new PosApiError(
        'Bill corrections require an active cloud connection.',
        {
          code: 'OFFLINE_PAYMENT_BLOCKED',
          mutationId,
          isNetworkError: true,
        },
      );
    }

    try {
      const raw = await callRpc<unknown>(
        'rd_pos_correct_bill',
        {
          p_payload: payload,
          p_mutation_id: mutationId,
          p_client_timestamp: nowIso,
        },
        mutationId,
      );
      const rec = asRecord(raw);
      const bill = normalizePosBill(rec.bill);
      await deps.storage.upsertBill(bill);
      await deps.storage.clearFinancialsCache();
      await deps.storage.removePendingOp(mutationId);
      await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
      notifyWalletMembersChanged({ memberId: bill.memberId ?? null, reason: 'POS_BILL_CORRECTED' });
      return bill;
    } catch (error) {
      if (error instanceof PosApiError && error.isNetworkError) {
        const op: PosPendingOperation = {
          mutationId,
          operation: 'pos_correct_bill',
          billId: input.billId,
          payload,
          state: 'manual_confirmation_required',
          isFinancialPayment: true,
          attempts: 1,
          lastError: error.message,
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
        };
        await deps.storage.upsertPendingOp(op);
        throw new PosApiError(
          'Connection interrupted during bill correction. Verify the bill before retrying with the original mutation ID.',
          {
            code: 'UNCERTAIN_NETWORK_RESULT',
            mutationId,
            isNetworkError: true,
            isUnresolved: true,
            cause: error,
          },
        );
      }
      throw error;
    }
  }

  async function purgeLinkedLocalDataForDeletedBill(params: {
    billId: string;
    billNumber?: string | null;
    offlineMutationId?: string | null;
  }): Promise<void> {
    const targetBillNumber = params.billNumber?.trim().toUpperCase() || null;

    await deps.storage.deleteBill(params.billId);

    // Also remove any duplicate cached copy sharing the same billNumber or offlineMutationId
    const cachedBills = await deps.storage.readBills();
    for (const cached of cachedBills) {
      const sameNumber = Boolean(
        targetBillNumber && cached.billNumber.trim().toUpperCase() === targetBillNumber,
      );
      const sameMutation = Boolean(
        params.offlineMutationId && cached.offlineMutationId === params.offlineMutationId,
      );
      if (cached.id === params.billId || sameNumber || sameMutation) {
        await deps.storage.deleteBill(cached.id);
      }
    }

    // Purge any queued offline sync operations referencing this bill so background sync
    // can never recreate or mutate a permanently deleted bill.
    const pendingOps = await deps.storage.readPendingOps();
    for (const op of pendingOps) {
      const payloadRec = asRecord(op.payload);
      const payloadBillId = typeof payloadRec.billId === 'string' ? payloadRec.billId.trim() : '';
      const payloadBillNum =
        typeof payloadRec.billNumber === 'string' ? payloadRec.billNumber.trim().toUpperCase() : '';
      const matchesBill =
        op.billId === params.billId
        || payloadBillId === params.billId
        || Boolean(params.offlineMutationId && op.mutationId === params.offlineMutationId)
        || Boolean(targetBillNumber && payloadBillNum === targetBillNumber);
      if (matchesBill) {
        await deps.storage.removePendingOp(op.mutationId);
      }
    }

    removePosPrintJob(
      params.billId,
      params.offlineMutationId ?? undefined,
      params.billNumber ?? undefined,
    );

    await deps.storage.clearFinancialsCache();
  }

  async function deletePosBill(input: PosBillDeleteInput): Promise<PosBillDeleteResult> {
    const billId = input.billId?.trim();
    const deletionReason = input.deletionReason?.trim() || '';
    if (!billId) {
      throw new PosApiError('billId is required for permanent deletion.', {
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }
    if (input.acknowledged === false || (input.acknowledged !== true && !deletionReason)) {
      throw new PosApiError('Explicit confirmation acknowledgement is required to delete a POS bill.', {
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }

    const mutationId = input.mutationId?.trim() || genId('posdel');
    const nowIso = getNowIso();
    const localBill = await deps.storage.readBill(billId);

    // Unsynced local offline draft bill: remove locally and cancel its queued sync op
    if (localBill && (localBill.syncStatus === 'PENDING_SYNC' || billId.startsWith('offline_'))) {
      await purgeLinkedLocalDataForDeletedBill({
        billId,
        billNumber: localBill.billNumber,
        offlineMutationId: localBill.offlineMutationId ?? null,
      });
      return {
        ok: true,
        deletedBillId: billId,
        billNumber: localBill.billNumber,
        deleteMode: 'HARD_DELETE',
        deletionAudit: {
          id: `local_audit_${mutationId}`,
          billNumber: localBill.billNumber,
          businessDate: localBill.businessDate,
          deletedTotalInr: localBill.totalAmountInr,
          cashAmountInr: localBill.cashAmountInr,
          upiAmountInr: localBill.upiAmountInr,
          deletionReason: deletionReason || 'Owner/Admin confirmed permanent deletion of unsynced offline POS bill',
          deletedBy: 'local_admin',
          deletedAtIso: nowIso,
        },
      };
    }

    if (!deps.isOnline()) {
      throw new PosApiError('Permanent bill deletion requires an active cloud connection.', {
        code: 'NETWORK_ERROR',
        mutationId,
        isNetworkError: true,
      });
    }

    const raw = await callRpc<unknown>(
      'rd_pos_delete_bill',
      {
        p_payload: {
          billId,
          expectedVersion: input.expectedVersion ?? null,
          acknowledged: true,
          ...(deletionReason ? { deletionReason } : {}),
          ...(input.refundMethod ? { refundMethod: input.refundMethod } : {}),
          ...(input.refundCashInr !== undefined ? { refundCashInr: input.refundCashInr } : {}),
          ...(input.refundUpiInr !== undefined ? { refundUpiInr: input.refundUpiInr } : {}),
        },
        p_mutation_id: mutationId,
        p_client_timestamp: nowIso,
      },
      mutationId,
    );
    const rec = asRecord(raw);
    const deletedBillNumber =
      typeof rec.billNumber === 'string' && rec.billNumber.trim()
        ? rec.billNumber.trim()
        : (localBill?.billNumber ?? null);

    await purgeLinkedLocalDataForDeletedBill({
      billId,
      billNumber: deletedBillNumber,
      offlineMutationId: localBill?.offlineMutationId ?? null,
    });
    await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
    notifyWalletMembersChanged({ memberId: localBill?.memberId ?? null, reason: 'POS_BILL_VOIDED' });
    return rec as unknown as PosBillDeleteResult;
  }

  async function fetchPosBills(filter: PosBillHistoryFilter = {}): Promise<PosBillsListResponse> {
    const normalizedFilter: JsonRecord = {
      dateRange: filter.dateRange ?? 'today',
      businessDate: filter.businessDate ?? null,
      startDate: filter.startDate ?? null,
      endDate: filter.endDate ?? null,
      paymentMode: filter.paymentMode ?? 'ALL',
      paymentMethod: filter.paymentMethod ?? 'ALL',
      setupId: filter.setupId ?? 'ALL',
      setupQuery: filter.setupQuery ?? '',
      billNumber: filter.billNumber ?? '',
      customerQuery: filter.customerQuery ?? '',
      includeVoided: filter.includeVoided ?? false,
      onlyVoided: filter.onlyVoided ?? false,
      page: filter.page ?? 1,
      limit: filter.limit ?? 20,
    };

    if (!deps.isOnline()) {
      const cachedAll = await deps.storage.readBills();
      const nowMs = Date.parse(getNowIso());
      const filtered = filterCachedBills(
        cachedAll,
        filter,
        Number.isFinite(nowMs) ? nowMs : Date.now(),
      );
      const pendingOps = await deps.storage.readPendingOps();
      const page = Math.max(1, filter.page ?? 1);
      const limit = Math.max(1, filter.limit ?? 20);
      const paged = filtered.slice((page - 1) * limit, page * limit);
      return {
        items: paged,
        totalCount: filtered.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
        summary: normalizePosSummary({}, filtered),
        fromCache: true,
        syncStatus: pendingOps.length > 0 ? 'UNRESOLVED_PENDING' : 'OFFLINE_CACHED',
      };
    }

    try {
      const raw = await callRpc<unknown>('rd_pos_list_bills', { p_filter: normalizedFilter });
      const rec = asRecord(raw);
      const items = (Array.isArray(rec.items) ? rec.items : []).map(normalizePosBill);
      const totalCount = Number(rec.totalCount ?? items.length);
      const page = Number(rec.page ?? filter.page ?? 1);

      const hasNarrowingFilter = Boolean(
        (filter.paymentMode && filter.paymentMode !== 'ALL')
        || (filter.paymentMethod && filter.paymentMethod !== 'ALL')
        || (filter.setupId && filter.setupId !== 'ALL')
        || Boolean(filter.setupQuery?.trim())
        || filter.billNumber?.trim()
        || filter.customerQuery?.trim(),
      );

      if (!hasNarrowingFilter && page === 1 && totalCount <= items.length) {
        const nowMs = Date.parse(getNowIso());
        const { startDate, endDate } = resolvePosFilterDateWindow(
          filter,
          Number.isFinite(nowMs) ? nowMs : Date.now(),
        );
        await deps.storage.reconcileDateWindow(
          startDate,
          endDate,
          new Set(items.map((bill) => bill.id)),
        );
      }

      await deps.storage.cacheBills(items);
      await deps.storage.setMetadata('lastSyncedAtIso', getNowIso());
      const pendingOps = await deps.storage.readPendingOps();
      const cachedAllAfter = await deps.storage.readBills();
      const pendingOfflineBills = cachedAllAfter.filter((b) => b.syncStatus === 'PENDING_SYNC');
      const nowMsMerge = Date.parse(getNowIso());
      const matchingPendingOffline = pendingOfflineBills.length > 0
        ? filterCachedBills(
            pendingOfflineBills,
            filter,
            Number.isFinite(nowMsMerge) ? nowMsMerge : Date.now(),
          )
        : [];
      const mergedItems = matchingPendingOffline.length > 0
        ? [...matchingPendingOffline, ...items.filter((b) => !matchingPendingOffline.some((p) => p.id === b.id))]
        : items;

      return {
        items: mergedItems,
        totalCount: totalCount + matchingPendingOffline.length,
        page,
        limit: Number(rec.limit ?? filter.limit ?? 20),
        totalPages: Math.max(1, Number(rec.totalPages ?? 1)),
        summary: matchingPendingOffline.length > 0
          ? normalizePosSummary({}, mergedItems)
          : normalizePosSummary(asRecord(rec.summary), items),
        fromCache: false,
        syncStatus: pendingOps.some((o) => o.state === 'pending_offline_sync')
          ? 'PENDING_SYNC'
          : pendingOps.length > 0
            ? 'UNRESOLVED_PENDING'
            : 'SYNCED',
      };
    } catch (error) {
      if (error instanceof PosApiError && error.isNetworkError) {
        const cachedAll = await deps.storage.readBills();
        const nowMs = Date.parse(getNowIso());
        const filtered = filterCachedBills(
          cachedAll,
          filter,
          Number.isFinite(nowMs) ? nowMs : Date.now(),
        );
        const page = Math.max(1, filter.page ?? 1);
        const limit = Math.max(1, filter.limit ?? 20);
        const paged = filtered.slice((page - 1) * limit, page * limit);
        return {
          items: paged,
          totalCount: filtered.length,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
          summary: normalizePosSummary({}, filtered),
          fromCache: true,
          syncStatus: 'OFFLINE_CACHED',
        };
      }
      throw error;
    }
  }

  async function readCachedBillByIdOrNumber(cleanIdentifier: string): Promise<PosBill | null> {
    if (RD_BILL_ID_REGEX.test(cleanIdentifier)) {
      return deps.storage.readBillByNumber(cleanIdentifier);
    }
    return (await deps.storage.readBill(cleanIdentifier)) ?? deps.storage.readBillByNumber(cleanIdentifier);
  }

  async function evictStaleBillByIdOrNumber(cleanIdentifier: string): Promise<void> {
    if (RD_BILL_ID_REGEX.test(cleanIdentifier)) {
      const cached = await deps.storage.readBillByNumber(cleanIdentifier);
      if (cached) await deps.storage.deleteBill(cached.id);
      return;
    }
    await deps.storage.deleteBill(cleanIdentifier);
  }

  async function fetchPosBillDetails(billIdOrNumber: string): Promise<PosBill> {
    const cleanId = billIdOrNumber.trim();
    if (!cleanId) {
      throw new PosApiError('billId or RD Bill ID is required.', {
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }

    const rpcParam = RD_BILL_ID_REGEX.test(cleanId) ? cleanId.toUpperCase() : cleanId;

    if (!deps.isOnline()) {
      const cached = await readCachedBillByIdOrNumber(rpcParam);
      if (cached) return cached;
      throw new PosApiError('Offline and this bill is not in local read-only cache.', {
        code: 'NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    try {
      const raw = await callRpc<unknown>('rd_pos_get_bill', { p_bill_id: rpcParam });
      const bill = normalizePosBill(raw);
      await deps.storage.upsertBill(bill);
      return bill;
    } catch (error) {
      if (error instanceof PosApiError && error.code === 'NOT_FOUND') {
        await evictStaleBillByIdOrNumber(rpcParam);
      } else if (error instanceof PosApiError && error.isNetworkError) {
        const cached = await readCachedBillByIdOrNumber(rpcParam);
        if (cached) return cached;
      }
      throw error;
    }
  }

  async function fetchPosBillByNumber(billNumber: string): Promise<PosBill> {
    const normalized = billNumber.trim().toUpperCase();
    if (!RD_BILL_ID_REGEX.test(normalized)) {
      throw new PosApiError(`Invalid RD Bill ID format (${billNumber}). Expected format like RD-00001.`, {
        code: 'VALIDATION_ERROR',
        status: 400,
      });
    }
    return fetchPosBillDetails(normalized);
  }

  async function fetchAllPosBillsForExport(filter: PosFinancialsFilter = {}): Promise<PosBill[]> {
    if (!deps.isOnline()) {
      throw new PosApiError('Exporting detailed POS bills requires an active server connection.', {
        code: 'NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    const allBills: PosBill[] = [];
    const seenIds = new Set<string>();
    const pageLimit = 100;
    let currentPage = 1;
    let totalPages = 1;

    do {
      const response = await fetchPosBills({
        dateRange: filter.dateRange ?? 'today',
        businessDate: filter.businessDate,
        startDate: filter.startDate,
        endDate: filter.endDate,
        page: currentPage,
        limit: pageLimit,
      });
      if (response.fromCache) {
        throw new PosApiError('Unable to fetch complete authoritative bills for export while offline.', {
          code: 'NETWORK_ERROR',
          isNetworkError: true,
        });
      }
      for (const bill of response.items) {
        if (!seenIds.has(bill.id)) {
          seenIds.add(bill.id);
          allBills.push(bill);
        }
      }
      totalPages = Math.max(1, response.totalPages);
      currentPage += 1;
    } while (currentPage <= totalPages && currentPage <= 100);

    return allBills;
  }

  async function fetchPosFinancialsWithCacheInfo(
    filter: PosFinancialsFilter = {},
    options: PosFinancialsFetchOptions = {},
  ): Promise<PosFinancialsWithCacheInfo> {
    const cacheKey = buildFinancialsCacheKey(filter);
    const readCachedOrThrow = async (causeError?: PosApiError): Promise<PosFinancialsWithCacheInfo> => {
      if (options.allowOfflineCache) {
        const cached: PosCachedFinancialsEntry | null = await deps.storage.readFinancialsSnapshot(cacheKey);
        if (cached) {
          return {
            report: cached.report,
            fromCache: true,
            syncedAtIso: cached.cachedAtIso,
          };
        }
      }
      if (causeError) throw causeError;
      throw new PosApiError('Financial reports require an active server connection.', {
        code: 'NETWORK_ERROR',
        isNetworkError: true,
      });
    };

    if (!deps.isOnline()) {
      return readCachedOrThrow();
    }

    try {
      const raw = await callRpc<unknown>('rd_pos_get_financials', {
        p_filter: {
          dateRange: filter.dateRange ?? 'today',
          businessDate: filter.businessDate ?? null,
          startDate: filter.startDate ?? null,
          endDate: filter.endDate ?? null,
        },
      });
      const rawReport = raw as PosFinancialsReport;
      const report: PosFinancialsReport = {
        ...rawReport,
        foodRevenue: Array.isArray(rawReport.foodRevenue)
          ? rawReport.foodRevenue.map((row): PosFoodRevenueRow => {
              const rowRec = asRecord(row);
              const categoryId = String(rowRec.categoryId ?? rowRec.category ?? '').trim();
              const itemType: PosFoodItemType =
                String(rowRec.itemType ?? 'FOOD').trim().toUpperCase() === 'ADD_ON' ? 'ADD_ON' : 'FOOD';
              return {
                ...row,
                categoryId,
                category: String(rowRec.category ?? categoryId),
                categoryLabel: String(rowRec.categoryLabel ?? rowRec.categoryName ?? categoryId),
                itemType,
              };
            })
          : [],
        categoryRevenue: Array.isArray(rawReport.categoryRevenue)
          ? rawReport.categoryRevenue.map((cat): PosCategoryRevenueRow => {
              const catRec = asRecord(cat);
              return {
                ...cat,
                categorySortOrder: catRec.categorySortOrder !== undefined
                  ? Math.trunc(Number(catRec.categorySortOrder) || 0)
                  : undefined,
              };
            })
          : [],
      };
      const nowIso = getNowIso();
      await deps.storage.cacheFinancialsSnapshot(cacheKey, report);
      await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
      return {
        report,
        fromCache: false,
        syncedAtIso: nowIso,
      };
    } catch (error) {
      if (error instanceof PosApiError && error.isNetworkError) {
        return readCachedOrThrow(error);
      }
      throw error;
    }
  }

  async function fetchPosFinancials(filter: PosFinancialsFilter = {}): Promise<PosFinancialsReport> {
    const result = await fetchPosFinancialsWithCacheInfo(filter, { allowOfflineCache: false });
    return result.report;
  }

  async function reconcilePendingPosOperations(): Promise<PosReconcileResult> {
    const pending = await deps.storage.readPendingOps();
    if (pending.length === 0) {
      return { resolved: 0, remaining: 0, unresolvedPayments: 0, syncStatus: 'SYNCED' };
    }
    if (!deps.isOnline()) {
      const unresolvedPayments = pending.filter((op) => op.isFinancialPayment).length;
      const hasOfflineQueued = pending.some((op) => op.state === 'pending_offline_sync');
      return {
        resolved: 0,
        remaining: pending.length,
        unresolvedPayments,
        syncStatus: hasOfflineQueued ? 'PENDING_SYNC' : 'UNRESOLVED_PENDING',
      };
    }

    let resolvedCount = 0;

    for (const op of pending) {
      if (op.state === 'pending_offline_sync' && op.operation === 'pos_create_bill') {
        const nowIso = getNowIso();
        try {
          const raw = await callRpc<unknown>(
            'rd_pos_create_bill',
            {
              p_payload: op.payload,
              p_mutation_id: op.mutationId,
              p_client_timestamp: op.createdAtIso || nowIso,
            },
            op.mutationId,
          );
          const rec = asRecord(raw);
          const confirmedBill: PosBill = {
            ...normalizePosBill(rec.bill),
            syncStatus: 'SYNCED',
          };
          const offlineId = op.billId || `offline_${op.mutationId}`;
          await deps.storage.deleteBill(offlineId);
          await deps.storage.upsertBill(confirmedBill);
          await deps.storage.removePendingOp(op.mutationId);
          await deps.storage.clearFinancialsCache();
          await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
          migratePosPrintJobAfterSync(
            offlineId,
            confirmedBill.id,
            confirmedBill.billNumber,
            op.mutationId,
          );
          notifyWalletMembersChanged({ memberId: confirmedBill.memberId ?? null, reason: 'POS_BILL_CREATED' });
          resolvedCount += 1;
        } catch (error) {
          const isNet = error instanceof PosApiError && error.isNetworkError;
          await deps.storage.upsertPendingOp({
            ...op,
            state: isNet ? 'pending_offline_sync' : 'failed',
            attempts: op.attempts + 1,
            lastError: error instanceof Error ? error.message : String(error),
            updatedAtIso: nowIso,
          });
          if (!isNet && op.billId) {
            const existingOffline = await deps.storage.readBill(op.billId);
            if (existingOffline) {
              await deps.storage.upsertBill({ ...existingOffline, syncStatus: 'SYNC_FAILED' });
            }
          }
        }
        continue;
      }

      // Never auto-replay uncertain mid-flight timeout mutations without explicit staff confirmation.
      if (op.state !== 'manual_confirmation_required' && op.state !== 'failed') {
        await deps.storage.upsertPendingOp({
          ...op,
          state: 'manual_confirmation_required',
          updatedAtIso: getNowIso(),
        });
      }
    }

    const remainingOps = await deps.storage.readPendingOps();
    const hasOfflineQueued = remainingOps.some((op) => op.state === 'pending_offline_sync');
    return {
      resolved: resolvedCount,
      remaining: remainingOps.length,
      unresolvedPayments: remainingOps.filter((op) => op.isFinancialPayment).length,
      syncStatus: remainingOps.length === 0
        ? 'SYNCED'
        : hasOfflineQueued
          ? 'PENDING_SYNC'
          : 'UNRESOLVED_PENDING',
    };
  }

  async function retryUnresolvedOperation(mutationId: string): Promise<{ ok: true; bill: PosBill; mutationId: string }> {
    const cleanMutationId = mutationId.trim();
    const ops = await deps.storage.readPendingOps();
    const target = ops.find((op) => op.mutationId === cleanMutationId);
    if (!target) {
      throw new PosApiError(`No pending POS operation found for mutation ID ${cleanMutationId}.`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    if (!deps.isOnline()) {
      throw new PosApiError('Retrying an unresolved bill mutation requires an active server connection.', {
        code: 'OFFLINE_PAYMENT_BLOCKED',
        mutationId: cleanMutationId,
        isNetworkError: true,
        isUnresolved: true,
      });
    }

    const nowIso = getNowIso();
    const rpcName = target.operation === 'pos_correct_bill' ? 'rd_pos_correct_bill' : 'rd_pos_create_bill';
    try {
      const raw = await callRpc<unknown>(
        rpcName,
        {
          p_payload: target.payload,
          p_mutation_id: target.mutationId,
          p_client_timestamp: nowIso,
        },
        target.mutationId,
      );
      const rec = asRecord(raw);
      const bill: PosBill = {
        ...normalizePosBill(rec.bill),
        syncStatus: 'SYNCED',
      };
      if (target.billId && target.billId.startsWith('offline_')) {
        await deps.storage.deleteBill(target.billId);
        migratePosPrintJobAfterSync(target.billId, bill.id, bill.billNumber, target.mutationId);
      }
      await deps.storage.upsertBill(bill);
      await deps.storage.clearFinancialsCache();
      await deps.storage.removePendingOp(target.mutationId);
      await deps.storage.setMetadata('lastSyncedAtIso', nowIso);
      return { ok: true, bill, mutationId: target.mutationId };
    } catch (error) {
      await deps.storage.upsertPendingOp({
        ...target,
        attempts: target.attempts + 1,
        lastError: error instanceof Error ? error.message : String(error),
        updatedAtIso: nowIso,
      });
      throw error;
    }
  }

  async function getPendingPosOperations(): Promise<PosPendingOperation[]> {
    return deps.storage.readPendingOps();
  }

  async function dismissPendingPosOperation(mutationId: string): Promise<void> {
    await deps.storage.removePendingOp(mutationId);
  }

  async function getPosCacheStatus(): Promise<PosCacheStatus> {
    const [lastSyncedAtIso, pricing, pending] = await Promise.all([
      deps.storage.getMetadata('lastSyncedAtIso'),
      deps.storage.readPricingMatrix(),
      deps.storage.readPendingOps(),
    ]);
    return {
      lastSyncedAtIso,
      pricingVersion: pricing?.pricingVersion ?? null,
      unresolvedOpsCount: pending.length,
    };
  }

  return {
    fetchPosPricingRules,
    invalidatePricingCache,
    invalidateFinancialsCache,
    createPosBill,
    correctPosBill,
    deletePosBill,
    fetchPosBills,
    fetchPosBillDetails,
    fetchPosBillByNumber,
    fetchAllPosBillsForExport,
    fetchPosFinancials,
    fetchPosFinancialsWithCacheInfo,
    reconcilePendingPosOperations,
    retryUnresolvedOperation,
    getPendingPosOperations,
    dismissPendingPosOperation,
    getPosCacheStatus,
  };
}

async function defaultInvokeRpc<TData = unknown>(
  fnName: string,
  params?: Record<string, unknown>,
): Promise<RpcResponseShape<TData>> {
  const { supabase } = await import('./supabase.ts');
  const { data, error } = await supabase.rpc(fnName, params ?? {});
  return {
    data: (data ?? null) as TData | null,
    error: error
      ? {
          message: error.message,
          code: error.code,
          details: error.details,
          hint: error.hint,
        }
      : null,
  };
}

async function defaultGetAuthToken(): Promise<string | null> {
  const { getFirebaseIdToken } = await import('./firebase.ts');
  return getFirebaseIdToken();
}

export const defaultPosApi = createPosApi({
  invokeRpc: defaultInvokeRpc,
  getAuthToken: defaultGetAuthToken,
  storage: posOfflineStore,
  isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true),
});

export const fetchPosPricingRules = (options?: PosPricingFetchOptions) =>
  defaultPosApi.fetchPosPricingRules(options);
export const invalidatePricingCache = () => defaultPosApi.invalidatePricingCache();
export const invalidateFinancialsCache = () => defaultPosApi.invalidateFinancialsCache();
export const createPosBill = (input: PosBillCreateInput) => defaultPosApi.createPosBill(input);
export const correctPosBill = (input: PosBillCorrectInput) => defaultPosApi.correctPosBill(input);
export const deletePosBill = (input: PosBillDeleteInput) => defaultPosApi.deletePosBill(input);
export const fetchPosBills = (filter?: PosBillHistoryFilter) => defaultPosApi.fetchPosBills(filter);
export const fetchPosBillDetails = (billIdOrNumber: string) =>
  defaultPosApi.fetchPosBillDetails(billIdOrNumber);
export const fetchPosBillByNumber = (billNumber: string) =>
  defaultPosApi.fetchPosBillByNumber(billNumber);
export const fetchAllPosBillsForExport = (filter?: PosFinancialsFilter) =>
  defaultPosApi.fetchAllPosBillsForExport(filter);
export const fetchPosFinancials = (filter?: PosFinancialsFilter) =>
  defaultPosApi.fetchPosFinancials(filter);
export const fetchPosFinancialsWithCacheInfo = (
  filter?: PosFinancialsFilter,
  options?: PosFinancialsFetchOptions,
) => defaultPosApi.fetchPosFinancialsWithCacheInfo(filter, options);
export const reconcilePendingPosOperations = () => defaultPosApi.reconcilePendingPosOperations();
export const retryUnresolvedOperation = (mutationId: string) =>
  defaultPosApi.retryUnresolvedOperation(mutationId);
export const getPendingPosOperations = () => defaultPosApi.getPendingPosOperations();
export const dismissPendingPosOperation = (mutationId: string) =>
  defaultPosApi.dismissPendingPosOperation(mutationId);
export const getPosCacheStatus = () => defaultPosApi.getPosCacheStatus();
