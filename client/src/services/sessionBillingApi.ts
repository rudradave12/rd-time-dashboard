import type {
  CloseSessionPendingFoodPricingInput,
  CloseSessionPendingFoodPricingResult,
  ConsolidatedSessionFoodLine,
  ConsolidatedSessionFoodSummary,
  FinalizeSessionBillInput,
  FinalizeSessionBillResult,
  GameSession,
  RecordSessionBillPrintInput,
  RemovedBookingFoodLine,
  SaveSessionBillingDraftInput,
  SaveSessionBillingDraftResult,
  SaveSessionFoodOrdersInput,
  SessionBill,
  SessionBillItemSourceType,
  SessionBillLineItem,
  SessionBillPrintJob,
  SessionBillPrintJobStatus,
  SessionBillPrintJobType,
  SessionBillPrintStatus,
  SessionBillingDraft,
  SessionFoodCatalogItem,
  SessionFoodCategory,
  SessionFoodItemType,
  SessionFoodOrder,
  SessionPendingFoodBill,
  SessionPendingFoodBillStatus,
  VoidSessionBillInput,
  VoidSessionBillResult,
} from '@rd-dashboard/shared';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import {
  formatSessionBillReceipt,
  type FormattedSessionBillReceipt,
  type SessionReceiptThemeId,
} from '../utils/sessionReceiptFormatter.ts';
import {
  parseGameChargeDraftInput,
  parseSessionGameplayAmountInput,
  validateSessionFoodSaveItems,
} from '../utils/sessionBilling.ts';
import {
  printerService,
  type PrinterConnectionType,
  type PrinterDeviceState,
  type PrinterTicketLine,
} from './printerService.ts';
import { hydrateFoodItemWithMedia } from './foodMediaStore.ts';
import { notifyWalletMembersChanged } from '../utils/walletEvents.ts';

type JsonRecord = Record<string, unknown>;

export interface SessionBillingPrinterAdapter {
  attemptAutoPrintSessionBill: (
    title: string,
    html: string,
    lines: readonly PrinterTicketLine[],
  ) => Promise<{
    status: Exclude<SessionBillPrintJobStatus, 'PENDING'>;
    connectionType: string;
    deviceName: string | null;
    errorMessage: string | null;
  }>;
  printSessionBillManual: (
    title: string,
    html: string,
    lines: readonly PrinterTicketLine[],
  ) => Promise<{
    status: Exclude<SessionBillPrintJobStatus, 'PENDING'>;
    connectionType: string;
    deviceName: string | null;
    dialogOpened: boolean;
    errorMessage: string | null;
  }>;
  getStatus: () => PrinterDeviceState;
}

export interface ExistingPrinterModuleInterface {
  getConnectionType: () => PrinterConnectionType;
  getStatus: () => PrinterDeviceState;
  getLastError: () => string | undefined;
  reconnect: () => Promise<boolean>;
  printEscPos: (lines: PrinterTicketLine[]) => Promise<boolean>;
  printHtml58mm: (ticketTitle: string, htmlContent: string) => void;
}

/**
 * Consumer-side adapter delegating session bill printing exclusively to
 * the unmodified existing printerService module interfaces.
 */
export function createSessionBillingPrinterAdapter(
  printer: ExistingPrinterModuleInterface = printerService,
): SessionBillingPrinterAdapter {
  return {
    getStatus: () => printer.getStatus(),
    attemptAutoPrintSessionBill: async (_title, _html, lines) => {
      const type = printer.getConnectionType();
      const initialStatus = printer.getStatus();

      if (type !== 'BLUETOOTH' && type !== 'USB') {
        return {
          status: 'NOT_PRINTED',
          connectionType: type,
          deviceName: initialStatus.deviceName ?? null,
          errorMessage:
            type === 'NETWORK'
              ? 'Network ESC/POS auto-print is unsupported in the browser. Use Print Bill for manual 58mm output.'
              : 'No direct Bluetooth/USB printer configured for silent auto-print. Use Print Bill for manual 58mm print.',
        };
      }

      if (!initialStatus.isSupported) {
        return {
          status: 'NOT_PRINTED',
          connectionType: type,
          deviceName: initialStatus.deviceName ?? null,
          errorMessage: `${type} direct printing is not supported in this browser.`,
        };
      }

      const ready = await printer.reconnect();
      if (!ready) {
        return {
          status: 'NOT_PRINTED',
          connectionType: type,
          deviceName: printer.getStatus().deviceName ?? null,
          errorMessage: printer.getLastError() || 'No connected Bluetooth/USB thermal printer found.',
        };
      }

      const printed = await printer.printEscPos([...lines]);
      const updatedStatus = printer.getStatus();
      if (printed) {
        return {
          status: 'PRINTED',
          connectionType: type,
          deviceName: updatedStatus.deviceName ?? 'KP206B-UB Thermal Printer',
          errorMessage: null,
        };
      }

      return {
        status: 'PRINT_FAILED',
        connectionType: type,
        deviceName: updatedStatus.deviceName ?? null,
        errorMessage: printer.getLastError() || 'Thermal printer failed to accept receipt bytes.',
      };
    },
    printSessionBillManual: async (title, html, lines) => {
      const type = printer.getConnectionType();
      if (type === 'BLUETOOTH' || type === 'USB') {
        const ok = await printer.printEscPos([...lines]);
        const st = printer.getStatus();
        if (ok) {
          return {
            status: 'PRINTED',
            connectionType: type,
            deviceName: st.deviceName ?? 'KP206B-UB Thermal Printer',
            dialogOpened: false,
            errorMessage: null,
          };
        }
        return {
          status: 'PRINT_FAILED',
          connectionType: type,
          deviceName: st.deviceName ?? null,
          dialogOpened: false,
          errorMessage: printer.getLastError() || 'Direct thermal print failed.',
        };
      }

      printer.printHtml58mm(title, html);
      return {
        status: 'NOT_PRINTED',
        connectionType: type,
        deviceName: printer.getStatus().deviceName ?? 'Universal 58mm System Print',
        dialogOpened: true,
        errorMessage: '58mm browser print dialog opened. Browsers cannot confirm physical paper output automatically.',
      };
    },
  };
}

export interface SessionBillingRpcError {
  message: string;
  code?: string;
  details?: string;
  hint?: string;
}

export interface SessionBillingRpcResponse<T = unknown> {
  data: T | null;
  error: SessionBillingRpcError | null;
}

export interface SessionBillingDependencies {
  invokeRpc: <T = unknown>(fnName: string, params?: Record<string, unknown>) => Promise<SessionBillingRpcResponse<T>>;
  getAuthToken: () => Promise<string | null>;
  isOnline: () => boolean;
  dispatchEvent?: (event: string, payload?: unknown) => void;
  printer?: SessionBillingPrinterAdapter | ExistingPrinterModuleInterface;
}

export interface SessionBillPrintOutcome {
  readonly bill: SessionBill;
  readonly printStatus: SessionBillPrintStatus;
  readonly connectionType: string;
  readonly deviceName: string | null;
  readonly dialogOpened: boolean;
  readonly deduplicated: boolean;
  readonly printedAtDisplay: string;
  readonly errorMessage: string | null;
  readonly receipt: FormattedSessionBillReceipt;
}

export class SessionBillingApiError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'SessionBillingApiError';
    this.code = code;
  }
}

function asRecord(val: unknown): JsonRecord {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as JsonRecord) : {};
}

function asRecords(val: unknown): JsonRecord[] {
  return Array.isArray(val) ? val.filter((v): v is JsonRecord => Boolean(v && typeof v === 'object')) : [];
}

function str(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : val == null ? fallback : String(val);
}

function nullableStr(val: unknown): string | null {
  return typeof val === 'string' && val.trim() ? val : null;
}

function intNum(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function nullableInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function boolVal(val: unknown, fallback = false): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function normalizeCategory(val: unknown): SessionFoodCategory {
  const s = str(val).trim();
  return s || 'uncategorized';
}

function normalizeFoodItemType(val: unknown): SessionFoodItemType {
  return str(val).trim().toUpperCase() === 'ADD_ON' ? 'ADD_ON' : 'FOOD';
}

function normalizePrintStatus(val: unknown): SessionBillPrintStatus {
  const s = str(val).trim().toUpperCase();
  if (s === 'PRINTED') return 'PRINTED';
  if (s === 'PRINT_FAILED') return 'PRINT_FAILED';
  return 'NOT_PRINTED';
}

function normalizeJobType(val: unknown): SessionBillPrintJobType {
  const s = str(val).trim().toUpperCase();
  if (s === 'AUTO_CLOSE') return 'AUTO_CLOSE';
  if (s === 'MANUAL_REPRINT') return 'MANUAL_REPRINT';
  return 'MANUAL_PRINT';
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function normalizeSessionFoodCatalogItem(raw: JsonRecord): SessionFoodCatalogItem {
  const categoryId = normalizeCategory(raw.categoryId ?? raw.category_id ?? raw.category);
  const categoryName =
    str(raw.categoryName ?? raw.categoryLabel ?? raw.category_label) || categoryId;
  const rawPrice = raw.priceInr ?? raw.price_inr;
  const parsedPrice = nullableInt(rawPrice);
  const priceInr = parsedPrice !== null && parsedPrice > 0 ? parsedPrice : null;

  return hydrateFoodItemWithMedia({
    id: str(raw.id).trim().toLowerCase(),
    code: str(raw.code, str(raw.id).toUpperCase()),
    name: str(raw.name ?? raw.display_name),
    description: nullableStr(raw.description),
    imageUrl: nullableStr(raw.imageUrl ?? raw.image_url),
    imagePosition: (str(raw.imagePosition ?? raw.image_position) as SessionFoodCatalogItem['imagePosition']) || undefined,
    imageFit: (str(raw.imageFit ?? raw.image_fit) as SessionFoodCatalogItem['imageFit']) || undefined,
    category: categoryId,
    categoryLabel: categoryName,
    categoryId,
    categoryName,
    categorySortOrder: raw.categorySortOrder !== undefined ? intNum(raw.categorySortOrder, 0) : undefined,
    itemType: normalizeFoodItemType(raw.itemType ?? raw.item_type),
    priceInr,
    sortOrder: intNum(raw.sortOrder ?? raw.sort_order, 0),
    isActive: raw.isActive !== undefined ? boolVal(raw.isActive, true) : boolVal(raw.is_active, true),
  });
}

export function normalizeSessionFoodOrder(raw: JsonRecord): SessionFoodOrder {
  const categoryIdSnapshot = normalizeCategory(
    raw.categoryId ?? raw.category_id_snapshot ?? raw.category ?? raw.category_snapshot,
  );
  const categoryLabel =
    str(raw.categoryName ?? raw.categoryLabel ?? raw.category_label_snapshot) || categoryIdSnapshot;

  return {
    id: str(raw.id),
    sessionId: str(raw.sessionId ?? raw.session_id),
    foodItemId: str(raw.foodItemId ?? raw.food_item_id).trim().toLowerCase(),
    foodName: str(raw.foodName ?? raw.food_name_snapshot),
    category: categoryIdSnapshot,
    categoryLabel,
    categoryIdSnapshot,
    itemTypeSnapshot: normalizeFoodItemType(raw.itemType ?? raw.itemTypeSnapshot ?? raw.item_type_snapshot),
    quantity: Math.max(1, intNum(raw.quantity, 1)),
    source: 'SESSION',
    createdAt: str(raw.createdAt ?? raw.created_at),
    updatedAt: str(raw.updatedAt ?? raw.updated_at ?? raw.createdAt ?? raw.created_at),
  };
}

function normalizeBookingFoodOverridesMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().toLowerCase();
    const num = Number(v);
    if (key && Number.isInteger(num) && num >= 0 && num <= 999) {
      out[key] = num;
    }
  }
  return out;
}

function normalizeSourceType(val: unknown, fallbackBookingQty = 0, fallbackSessionQty = 0): SessionBillItemSourceType {
  const s = str(val).trim().toUpperCase();
  if (s === 'ADVANCE_BOOKING' || s === 'RUNNING_SESSION' || s === 'CONSOLIDATED') {
    return s;
  }
  if (fallbackBookingQty > 0 && fallbackSessionQty > 0) return 'CONSOLIDATED';
  if (fallbackBookingQty > 0) return 'ADVANCE_BOOKING';
  return 'RUNNING_SESSION';
}

export function normalizeSessionBillingDraft(
  raw: JsonRecord | null | undefined,
): SessionBillingDraft | null {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return null;
  const sessionId = str(raw.sessionId ?? raw.session_id);
  if (!sessionId) return null;
  const rawCharge = raw.gameChargeInr ?? raw.game_charge_inr;
  const parsedCharge = nullableInt(rawCharge);
  return {
    sessionId,
    gameChargeInr: parsedCharge !== null && parsedCharge >= 0 ? parsedCharge : null,
    bookingFoodOverrides: normalizeBookingFoodOverridesMap(raw.bookingFoodOverrides ?? raw.booking_food_overrides),
    draftVersion: Math.max(1, intNum(raw.draftVersion ?? raw.draft_version, 1)),
    lastMutationId: nullableStr(raw.lastMutationId ?? raw.last_mutation_id),
    updatedBy: nullableStr(raw.updatedBy ?? raw.updated_by),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
    updatedAtIso: str(raw.updatedAtIso ?? raw.updated_at ?? raw.createdAtIso ?? raw.created_at),
  };
}

function normalizeRemovedBookingFoodLine(raw: JsonRecord): RemovedBookingFoodLine {
  const categoryId = normalizeCategory(raw.categoryId ?? raw.category_id ?? raw.category);
  const categoryName = str(raw.categoryName ?? raw.categoryLabel) || categoryId;
  return {
    foodItemId: str(raw.foodItemId).trim().toLowerCase(),
    foodName: str(raw.foodName),
    originalBookingQuantity: Math.max(1, intNum(raw.originalBookingQuantity, 1)),
    categoryId,
    categoryName,
    itemType: normalizeFoodItemType(raw.itemType ?? raw.item_type),
    sourceBookingId: nullableStr(raw.sourceBookingId),
  };
}

export function normalizeConsolidatedSessionFoodLine(raw: JsonRecord): ConsolidatedSessionFoodLine {
  const categoryId = normalizeCategory(raw.categoryId ?? raw.category_id ?? raw.category);
  const categoryName = str(raw.categoryName ?? raw.categoryLabel) || categoryId;
  const unitPrice = nullableInt(raw.unitPriceInr);
  const lineTotal = nullableInt(raw.lineTotalInr);
  const bookingQty = Math.max(0, intNum(raw.bookingQuantity, 0));
  const sessionQty = Math.max(0, intNum(raw.sessionQuantity, 0));

  return {
    foodItemId: str(raw.foodItemId).trim().toLowerCase(),
    foodName: str(raw.foodName),
    category: categoryId,
    categoryLabel: categoryName,
    categoryId,
    categoryName,
    categorySortOrder: raw.categorySortOrder !== undefined ? intNum(raw.categorySortOrder, 0) : undefined,
    itemType: normalizeFoodItemType(raw.itemType ?? raw.item_type),
    bookingQuantity: bookingQty,
    originalBookingQuantity: raw.originalBookingQuantity !== undefined
      ? Math.max(0, intNum(raw.originalBookingQuantity, bookingQty))
      : bookingQty,
    sessionQuantity: sessionQty,
    quantity: Math.max(0, intNum(raw.quantity, 0)),
    unitPriceInr: unitPrice !== null && unitPrice > 0 ? unitPrice : null,
    lineTotalInr: lineTotal !== null && lineTotal >= 0 ? lineTotal : null,
    isActive: boolVal(raw.isActive, false),
    isPriceConfigured: boolVal(raw.isPriceConfigured, false),
    issueReason: nullableStr(raw.issueReason),
    sourceBookingId: nullableStr(raw.sourceBookingId),
    sourceSessionOrderIds: Array.isArray(raw.sourceSessionOrderIds)
      ? raw.sourceSessionOrderIds.map((v) => String(v))
      : [],
    sourceType: normalizeSourceType(raw.sourceType, bookingQty, sessionQty),
  };
}

export function normalizeConsolidatedSessionFoodSummary(raw: JsonRecord): ConsolidatedSessionFoodSummary {
  const lines = asRecords(raw.lines).map(normalizeConsolidatedSessionFoodLine);
  const blockingIssues = Array.isArray(raw.blockingIssues)
    ? raw.blockingIssues.map((v) => String(v)).filter(Boolean)
    : [];
  const rawCharge = nullableInt(raw.gameChargeInr ?? raw.game_charge_inr);

  return {
    sessionId: str(raw.sessionId),
    bookingId: nullableStr(raw.bookingId),
    bookingGroupId: nullableStr(raw.bookingGroupId),
    bookingFoodAlreadyClaimedByBillNumber: nullableStr(raw.bookingFoodAlreadyClaimedByBillNumber),
    lines,
    hasFood: boolVal(raw.hasFood, lines.length > 0),
    foodSubtotalInr: Math.max(0, intNum(raw.foodSubtotalInr, 0)),
    canFinalize: boolVal(raw.canFinalize, blockingIssues.length === 0),
    blockingIssues,
    gameChargeInr: rawCharge !== null && rawCharge >= 0 ? rawCharge : null,
    draftVersion: raw.draftVersion !== undefined ? Math.max(0, intNum(raw.draftVersion, 0)) : undefined,
    draftUpdatedAtIso: nullableStr(raw.draftUpdatedAtIso),
    bookingFoodOverrides: normalizeBookingFoodOverridesMap(raw.bookingFoodOverrides),
    removedBookingFoodLines: Array.isArray(raw.removedBookingFoodLines)
      ? asRecords(raw.removedBookingFoodLines).map(normalizeRemovedBookingFoodLine)
      : [],
  };
}

export function normalizeSessionBillLineItem(raw: JsonRecord): SessionBillLineItem {
  const categoryIdSnapshot = normalizeCategory(
    raw.categoryIdSnapshot ?? raw.category_id_snapshot ?? raw.categorySnapshot ?? raw.category_snapshot,
  );
  const rawSourceIds = raw.sourceSessionOrderIds ?? raw.source_session_order_ids;
  const bookingQty = Math.max(0, intNum(raw.bookingQuantity ?? raw.booking_quantity, 0));
  const sessionQty = Math.max(0, intNum(raw.sessionQuantity ?? raw.session_quantity, 0));
  return {
    id: str(raw.id),
    billId: str(raw.billId ?? raw.bill_id),
    foodItemId: str(raw.foodItemId ?? raw.food_item_id).trim().toLowerCase(),
    foodNameSnapshot: str(raw.foodNameSnapshot ?? raw.food_name_snapshot),
    categorySnapshot: categoryIdSnapshot,
    categoryLabelSnapshot: str(raw.categoryLabelSnapshot ?? raw.category_label_snapshot, categoryIdSnapshot),
    categoryIdSnapshot,
    itemTypeSnapshot: normalizeFoodItemType(raw.itemTypeSnapshot ?? raw.item_type_snapshot),
    unitPriceSnapshotInr: intNum(raw.unitPriceSnapshotInr ?? raw.unit_price_snapshot_inr, 0),
    bookingQuantity: bookingQty,
    sessionQuantity: sessionQty,
    quantity: Math.max(1, intNum(raw.quantity, 1)),
    lineTotalInr: Math.max(0, intNum(raw.lineTotalInr ?? raw.line_total_inr, 0)),
    sourceBookingId: nullableStr(raw.sourceBookingId ?? raw.source_booking_id),
    sourceSessionOrderIds: Array.isArray(rawSourceIds) ? rawSourceIds.map((v) => String(v)) : [],
    sourceTypeSnapshot: normalizeSourceType(raw.sourceTypeSnapshot ?? raw.source_type_snapshot, bookingQty, sessionQty),
    sortOrder: intNum(raw.sortOrder ?? raw.sort_order, 0),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
  };
}

export function normalizeSessionBillPrintJob(raw: JsonRecord): SessionBillPrintJob {
  return {
    id: str(raw.id),
    billId: str(raw.billId ?? raw.bill_id),
    jobType: normalizeJobType(raw.jobType ?? raw.job_type),
    idempotencyKey: str(raw.idempotencyKey ?? raw.idempotency_key),
    status: normalizePrintStatus(raw.status) as SessionBillPrintJob['status'],
    printerConnectionType: nullableStr(raw.printerConnectionType ?? raw.printer_connection_type),
    printerDeviceName: nullableStr(raw.printerDeviceName ?? raw.printer_device_name),
    errorMessage: nullableStr(raw.errorMessage ?? raw.error_message),
    printedAtIst: nullableStr(raw.printedAtIst ?? raw.printed_at_ist),
    actorUid: str(raw.actorUid ?? raw.actor_uid),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
    updatedAtIso: str(raw.updatedAtIso ?? raw.updated_at),
  };
}

export function normalizeSessionBill(raw: JsonRecord | null | undefined): SessionBill | null {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return null;
  const id = str(raw.id);
  const billNumber = str(raw.billNumber ?? raw.bill_number);
  if (!id || !billNumber) return null;

  return {
    id,
    billNumber,
    sessionId: str(raw.sessionId ?? raw.session_id),
    bookingId: nullableStr(raw.bookingId ?? raw.booking_id),
    bookingGroupId: nullableStr(raw.bookingGroupId ?? raw.booking_group_id),
    bookingFoodClaimed: boolVal(raw.bookingFoodClaimed ?? raw.booking_food_claimed, false),
    businessDate: str(raw.businessDate ?? raw.business_date),
    tokenNumber: nullableInt(raw.tokenNumber ?? raw.token_number),
    tokenDisplay: nullableStr(raw.tokenDisplay ?? raw.token_display),
    stationId: str(raw.stationId ?? raw.station_id),
    setupNameSnapshot: str(raw.setupNameSnapshot ?? raw.setup_name_snapshot),
    setupTitleSnapshot: str(raw.setupTitleSnapshot ?? raw.setup_title_snapshot),
    platformSnapshot: str(raw.platformSnapshot ?? raw.platform_snapshot),
    playerCountSnapshot: Math.max(1, intNum(raw.playerCountSnapshot ?? raw.player_count_snapshot, 1)),
    customerNameSnapshot: str(raw.customerNameSnapshot ?? raw.customer_name_snapshot, 'Customer'),
    customerPhoneSnapshot: nullableStr(raw.customerPhoneSnapshot ?? raw.customer_phone_snapshot),
    actualPlayedSeconds: Math.max(0, intNum(raw.actualPlayedSeconds ?? raw.actual_played_seconds, 0)),
    actualDurationDisplay: str(raw.actualDurationDisplay ?? raw.actual_duration_display, '0s'),
    totalPauseSecondsSnapshot: Math.max(0, intNum(raw.totalPauseSecondsSnapshot ?? raw.total_pause_seconds_snapshot, 0)),
    foodSubtotalInr: Math.max(0, intNum(raw.foodSubtotalInr ?? raw.food_subtotal_inr, 0)),
    gameplayAmountInr: Math.max(0, intNum(raw.gameplayAmountInr ?? raw.gameplay_amount_inr ?? raw.gameChargeInr, 0)),
    gameChargeInr: Math.max(0, intNum(raw.gameChargeInr ?? raw.gameplayAmountInr ?? raw.gameplay_amount_inr, 0)),
    finalTotalInr: Math.max(0, intNum(raw.finalTotalInr ?? raw.final_total_inr, 0)),
    currency: 'INR',
    printStatus: normalizePrintStatus(raw.printStatus ?? raw.print_status),
    lastPrintJobId: nullableStr(raw.lastPrintJobId ?? raw.last_print_job_id),
    printAttempts: Math.max(0, intNum(raw.printAttempts ?? raw.print_attempts, 0)),
    printedAtIso: nullableStr(raw.printedAtIso ?? raw.printed_at),
    lastPrintError: nullableStr(raw.lastPrintError ?? raw.last_print_error),
    walletMemberId: nullableStr(raw.walletMemberId ?? raw.wallet_member_uuid),
    walletMemberCode: nullableStr(raw.walletMemberCode ?? raw.wallet_member_code),
    walletMemberName: nullableStr(raw.walletMemberName ?? raw.wallet_member_name),
    isVoided: boolVal(raw.isVoided ?? raw.is_voided, false),
    voidedAtIso: nullableStr(raw.voidedAtIso ?? raw.voided_at),
    voidedBy: nullableStr(raw.voidedBy ?? raw.voided_by),
    voidReason: nullableStr(raw.voidReason ?? raw.void_reason),
    refundMethod: nullableStr(raw.refundMethod ?? raw.refund_method),
    refundCashInr: Math.max(0, intNum(raw.refundCashInr ?? raw.refund_cash_inr, 0)),
    refundUpiInr: Math.max(0, intNum(raw.refundUpiInr ?? raw.refund_upi_inr, 0)),
    refundWalletInr: Math.max(0, intNum(raw.refundWalletInr ?? raw.refund_wallet_inr, 0)),
    createdBy: str(raw.createdBy ?? raw.created_by),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
    items: asRecords(raw.items).map(normalizeSessionBillLineItem),
    printJobs: Array.isArray(raw.printJobs) ? asRecords(raw.printJobs).map(normalizeSessionBillPrintJob) : undefined,
  };
}

export function normalizeSessionPendingFoodBill(
  raw: JsonRecord | null | undefined,
): SessionPendingFoodBill | null {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return null;
  const id = str(raw.id);
  const sessionId = str(raw.sessionId ?? raw.session_id);
  if (!id || !sessionId) return null;
  const rawStatus = str(raw.status, 'PENDING_PRICE_APPROVAL').trim().toUpperCase();
  const status: SessionPendingFoodBillStatus =
    rawStatus === 'FINALIZED' ? 'FINALIZED' : 'PENDING_PRICE_APPROVAL';
  const rawIssues = raw.blockingIssues ?? raw.blocking_issues;
  const rawLines = raw.preservedFoodLines ?? raw.preserved_food_lines ?? raw.preserved_food_snapshot;

  return {
    id,
    sessionId,
    bookingId: nullableStr(raw.bookingId ?? raw.booking_id),
    bookingGroupId: nullableStr(raw.bookingGroupId ?? raw.booking_group_id),
    status,
    gameplayAmountInr: Math.max(0, intNum(raw.gameplayAmountInr ?? raw.gameplay_amount_inr, 0)),
    actualPlayedSeconds: Math.max(0, intNum(raw.actualPlayedSeconds ?? raw.actual_played_seconds, 0)),
    actualDurationDisplay: str(raw.actualDurationDisplay ?? raw.actual_duration_display, '0s'),
    totalPauseSecondsSnapshot: Math.max(0, intNum(raw.totalPauseSecondsSnapshot ?? raw.total_pause_seconds_snapshot, 0)),
    blockingIssues: Array.isArray(rawIssues) ? rawIssues.map((v) => String(v)) : [],
    preservedFoodLines: Array.isArray(rawLines)
      ? asRecords(rawLines).map(normalizeConsolidatedSessionFoodLine)
      : [],
    finalizedBillId: nullableStr(raw.finalizedBillId ?? raw.finalized_bill_id),
    createdBy: str(raw.createdBy ?? raw.created_by),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
    updatedAtIso: str(raw.updatedAtIso ?? raw.updated_at ?? raw.createdAtIso ?? raw.created_at),
  };
}

export function createSessionBillingApi(deps: SessionBillingDependencies) {
  const attemptedAutoPrints = new Set<string>();
  const activeAutoPrintRequests = new Map<string, Promise<SessionBillPrintOutcome>>();
  const activeManualPrintRequests = new Map<string, Promise<SessionBillPrintOutcome>>();

  const requireStaffOnline = async (offlineMessage: string) => {
    if (!deps.isOnline()) {
      throw new SessionBillingApiError(offlineMessage);
    }
    const token = await deps.getAuthToken();
    if (!token) {
      throw new SessionBillingApiError('Staff authentication required. Please sign in again.', '42501');
    }
  };

  const emit = (event: string, payload?: unknown) => {
    try {
      deps.dispatchEvent?.(event, payload);
    } catch {
      // ignore socket listener errors
    }
  };

  const resolvePrinter = (): SessionBillingPrinterAdapter => {
    const injected = deps.printer;
    if (injected && 'attemptAutoPrintSessionBill' in injected && 'printSessionBillManual' in injected) {
      return injected;
    }
    return createSessionBillingPrinterAdapter(injected ?? printerService);
  };

  const fetchSessionFoodMenu = async (): Promise<SessionFoodCatalogItem[]> => {
    await requireStaffOnline('Connect to the internet to load the current food menu and prices.');
    const res = await deps.invokeRpc<unknown>('rd_get_session_food_menu', {});
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }
    return asRecords(res.data).map(normalizeSessionFoodCatalogItem);
  };

  const fetchSessionConsolidatedFood = async (
    sessionId: string,
  ): Promise<ConsolidatedSessionFoodSummary> => {
    if (!sessionId.trim()) {
      throw new SessionBillingApiError('Session ID is required.');
    }
    await requireStaffOnline('Connect to the internet to review session food and prices before closing.');
    const res = await deps.invokeRpc<unknown>('rd_get_session_consolidated_food', {
      p_session_id: sessionId.trim(),
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }
    return normalizeConsolidatedSessionFoodSummary(asRecord(res.data));
  };

  const saveSessionFoodOrders = async (
    input: SaveSessionFoodOrdersInput,
  ): Promise<{ sessionId: string; foodOrders: SessionFoodOrder[]; session?: GameSession }> => {
    if (!input.sessionId?.trim()) {
      throw new SessionBillingApiError('Session ID is required.');
    }
    const mode = input.mode ?? 'SET';
    const validatedItems = validateSessionFoodSaveItems(input.items);

    await requireStaffOnline('Saving session food items requires an active internet connection.');

    const mutationId = input.mutationId?.trim() || `sfo_${createUuid()}`;
    const res = await deps.invokeRpc<JsonRecord>('rd_save_session_food_orders', {
      p_payload: {
        sessionId: input.sessionId.trim(),
        mode,
        items: validatedItems,
      },
      p_mutation_id: mutationId,
      p_client_timestamp: new Date().toISOString(),
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }

    const raw = asRecord(res.data);
    const foodOrders = asRecords(raw.foodOrders).map(normalizeSessionFoodOrder);
    const session = raw.session && typeof raw.session === 'object' ? (raw.session as GameSession) : undefined;
    if (session) {
      emit(SOCKET_EVENTS.SESSION_UPDATED, session);
    }
    notifyWalletMembersChanged({ memberId: session?.memberId ?? null, reason: 'SESSION_FOOD_UPDATED' });

    return {
      sessionId: str(raw.sessionId, input.sessionId.trim()),
      foodOrders,
      session,
    };
  };

  const saveSessionBillingDraft = async (
    input: SaveSessionBillingDraftInput,
  ): Promise<SaveSessionBillingDraftResult> => {
    if (!input.sessionId?.trim()) {
      throw new SessionBillingApiError('Session ID is required.');
    }

    const parsedDraftCharge = parseGameChargeDraftInput(input.gameChargeInr);
    if (!parsedDraftCharge.valid) {
      throw new SessionBillingApiError(parsedDraftCharge.error);
    }

    const payload: JsonRecord = {
      sessionId: input.sessionId.trim(),
      gameChargeInr: parsedDraftCharge.amountInr,
    };
    if (input.expectedVersion !== undefined) {
      payload.expectedVersion = input.expectedVersion;
    }
    if (input.sessionFoodItems !== undefined) {
      payload.sessionFoodItems = validateSessionFoodSaveItems(input.sessionFoodItems);
    }
    if (input.bookingFoodOverrides !== undefined) {
      payload.bookingFoodOverrides = normalizeBookingFoodOverridesMap(input.bookingFoodOverrides);
    }

    await requireStaffOnline('Saving session billing draft requires an active internet connection.');

    const mutationId = input.mutationId?.trim() || `sbd_${createUuid()}`;
    const res = await deps.invokeRpc<JsonRecord>('rd_save_session_billing_draft', {
      p_payload: payload,
      p_mutation_id: mutationId,
      p_client_timestamp: new Date().toISOString(),
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }

    const raw = asRecord(res.data);
    const draft = normalizeSessionBillingDraft(asRecord(raw.draft));
    const foodOrders = asRecords(raw.foodOrders).map(normalizeSessionFoodOrder);
    const consolidatedFood = normalizeConsolidatedSessionFoodSummary(asRecord(raw.consolidatedFood));
    const session = raw.session && typeof raw.session === 'object' ? (raw.session as GameSession) : undefined;
    if (!draft) {
      throw new SessionBillingApiError('Invalid server response while saving session billing draft.');
    }
    if (session) {
      emit(SOCKET_EVENTS.SESSION_UPDATED, session);
    }

    return {
      ok: true,
      sessionId: draft.sessionId,
      draft,
      foodOrders,
      consolidatedFood,
      session,
    };
  };

  const finalizeSessionBill = async (
    input: FinalizeSessionBillInput,
  ): Promise<FinalizeSessionBillResult> => {
    if (!input.sessionId?.trim()) {
      throw new SessionBillingApiError('Session ID is required.');
    }
    const chargeCandidate = input.gameChargeInr !== undefined ? input.gameChargeInr : input.gameplayAmountInr;
    const parsedGameplay = parseSessionGameplayAmountInput(chargeCandidate);
    if (!parsedGameplay.valid) {
      throw new SessionBillingApiError(parsedGameplay.error);
    }

    const payload: JsonRecord = {
      sessionId: input.sessionId.trim(),
      expectedVersion: input.expectedVersion ?? null,
      gameplayAmountInr: parsedGameplay.amountInr,
    };
    if (input.gameChargeInr !== undefined) {
      payload.gameChargeInr = parsedGameplay.amountInr;
    }
    if (input.sessionFoodItems !== undefined) {
      payload.sessionFoodItems = validateSessionFoodSaveItems(input.sessionFoodItems);
    }
    if (input.bookingFoodOverrides !== undefined) {
      payload.bookingFoodOverrides = normalizeBookingFoodOverridesMap(input.bookingFoodOverrides);
    }

    await requireStaffOnline('Ending a session with a final bill requires an active internet connection.');

    const mutationId = input.mutationId?.trim() || `sbf_${createUuid()}`;
    const res = await deps.invokeRpc<JsonRecord>('rd_finalize_session_bill', {
      p_payload: payload,
      p_mutation_id: mutationId,
      p_client_timestamp: new Date().toISOString(),
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }

    const raw = asRecord(res.data);
    const bill = normalizeSessionBill(asRecord(raw.bill));
    const session = raw.session && typeof raw.session === 'object' ? (raw.session as GameSession) : null;
    if (!bill || !session) {
      throw new SessionBillingApiError('Invalid server response while finalizing session bill.');
    }

    emit(SOCKET_EVENTS.SESSION_ENDED, session);
    emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, {
      ...session,
      sessionBill: bill,
    });
    emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, {
      stationId: session.stationId,
      status: 'available',
    });
    notifyWalletMembersChanged({ memberId: bill.walletMemberId ?? session.memberId ?? null, reason: 'SESSION_BILL_FINALIZED' });

    return {
      ok: true,
      sessionId: bill.sessionId,
      bill,
      session,
    };
  };

  const closeSessionPendingFoodPricing = async (
    input: CloseSessionPendingFoodPricingInput,
  ): Promise<CloseSessionPendingFoodPricingResult> => {
    if (!input.sessionId.trim()) {
      throw new SessionBillingApiError('Session ID is required.');
    }
    const parsedGameplay = parseSessionGameplayAmountInput(input.gameplayAmountInr);
    if (!parsedGameplay.valid) {
      throw new SessionBillingApiError(parsedGameplay.error);
    }

    await requireStaffOnline('Closing a session with pending food pricing requires an active internet connection.');

    const mutationId = input.mutationId?.trim() || `sbpend_${createUuid()}`;
    const res = await deps.invokeRpc<JsonRecord>('rd_close_session_pending_food_pricing', {
      p_payload: {
        sessionId: input.sessionId.trim(),
        expectedVersion: input.expectedVersion ?? null,
        gameplayAmountInr: parsedGameplay.amountInr,
      },
      p_mutation_id: mutationId,
      p_client_timestamp: new Date().toISOString(),
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }

    const raw = asRecord(res.data);
    const pendingFoodBill = normalizeSessionPendingFoodBill(asRecord(raw.pendingFoodBill));
    const session = raw.session && typeof raw.session === 'object' ? (raw.session as GameSession) : null;
    if (!pendingFoodBill || !session) {
      throw new SessionBillingApiError('Invalid server response while recording pending food billing close.');
    }

    emit(SOCKET_EVENTS.SESSION_ENDED, session);
    emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, {
      ...session,
      pendingFoodBill,
      hasUnbilledFood: pendingFoodBill.status === 'PENDING_PRICE_APPROVAL',
    });
    emit(SOCKET_EVENTS.STATION_STATUS_CHANGED, {
      stationId: session.stationId,
      status: 'available',
    });
    notifyWalletMembersChanged({ memberId: session.memberId ?? null, reason: 'SESSION_UPDATED' });

    return {
      ok: true,
      sessionId: pendingFoodBill.sessionId,
      pendingFoodBill,
      session,
    };
  };

  const recordPrintResult = async (input: RecordSessionBillPrintInput): Promise<{
    deduplicated: boolean;
    printJobId: string;
    bill: SessionBill;
  }> => {
    await requireStaffOnline('Connect to the internet to update bill print status.');
    const res = await deps.invokeRpc<JsonRecord>('rd_record_session_bill_print_result', {
      p_payload: {
        billId: input.billId,
        jobType: input.jobType,
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        printerConnectionType: input.printerConnectionType ?? null,
        printerDeviceName: input.printerDeviceName ?? null,
        errorMessage: input.errorMessage ?? null,
        printedAtIst: input.printedAtIst ?? null,
      },
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }
    const raw = asRecord(res.data);
    const updatedBill = normalizeSessionBill(asRecord(raw.bill));
    if (!updatedBill) {
      throw new SessionBillingApiError('Failed to decode updated session bill after print logging.');
    }

    emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, {
      id: updatedBill.sessionId,
      sessionId: updatedBill.sessionId,
      sessionBill: updatedBill,
    });

    return {
      deduplicated: boolVal(raw.deduplicated, false),
      printJobId: str(raw.printJobId),
      bill: updatedBill,
    };
  };

  const attemptAutoPrintSessionBill = async (
    bill: SessionBill,
    options: { theme?: SessionReceiptThemeId } = {},
  ): Promise<SessionBillPrintOutcome> => {
    const existingAutoJob = bill.printJobs?.find((j) => j.jobType === 'AUTO_CLOSE');
    if (attemptedAutoPrints.has(bill.id) || existingAutoJob) {
      const receipt = formatSessionBillReceipt(bill, { isReprint: false, theme: options.theme });
      return {
        bill,
        printStatus: bill.printStatus,
        connectionType: existingAutoJob?.printerConnectionType ?? 'UNKNOWN',
        deviceName: existingAutoJob?.printerDeviceName ?? null,
        dialogOpened: false,
        deduplicated: true,
        printedAtDisplay: existingAutoJob?.printedAtIst ?? receipt.printedAtDisplay,
        errorMessage: bill.lastPrintError,
        receipt,
      };
    }

    const pending = activeAutoPrintRequests.get(bill.id);
    if (pending) {
      return pending;
    }

    const run = (async (): Promise<SessionBillPrintOutcome> => {
      attemptedAutoPrints.add(bill.id);
      const receipt = formatSessionBillReceipt(bill, { isReprint: false, theme: options.theme });
      const printer = resolvePrinter();
      const autoOutcome = await printer.attemptAutoPrintSessionBill(receipt.title, receipt.html, receipt.lines);

      let updatedBill = bill;
      let deduplicated = false;
      try {
        const recorded = await recordPrintResult({
          billId: bill.id,
          jobType: 'AUTO_CLOSE',
          idempotencyKey: `AUTO_CLOSE:${bill.id}`,
          status: autoOutcome.status,
          printerConnectionType: autoOutcome.connectionType,
          printerDeviceName: autoOutcome.deviceName,
          errorMessage: autoOutcome.errorMessage,
          printedAtIst: receipt.printedAtDisplay,
        });
        updatedBill = recorded.bill;
        deduplicated = recorded.deduplicated;
      } catch {
        // Printing is strictly outside the closure transaction; never throw out of auto-print bookkeeping.
        updatedBill = {
          ...bill,
          printStatus: autoOutcome.status,
          lastPrintError: autoOutcome.errorMessage,
        };
      }

      return {
        bill: updatedBill,
        printStatus: updatedBill.printStatus,
        connectionType: autoOutcome.connectionType,
        deviceName: autoOutcome.deviceName,
        dialogOpened: false,
        deduplicated,
        printedAtDisplay: receipt.printedAtDisplay,
        errorMessage: autoOutcome.errorMessage,
        receipt,
      };
    })().finally(() => {
      activeAutoPrintRequests.delete(bill.id);
    });

    activeAutoPrintRequests.set(bill.id, run);
    return run;
  };

  const manualPrintSessionBill = async (
    bill: SessionBill,
    options: { isReprint?: boolean; printedAtIso?: string; theme?: SessionReceiptThemeId } = {},
  ): Promise<SessionBillPrintOutcome> => {
    const existingPending = activeManualPrintRequests.get(bill.id);
    if (existingPending) {
      return existingPending;
    }

    const isReprint = Boolean(options.isReprint ?? (bill.printStatus === 'PRINTED' || bill.printAttempts > 0));
    const run = (async (): Promise<SessionBillPrintOutcome> => {
      const receipt = formatSessionBillReceipt(bill, {
        isReprint,
        printedAtIso: options.printedAtIso,
        theme: options.theme,
      });
      const printer = resolvePrinter();
      const manualOutcome = await printer.printSessionBillManual(receipt.title, receipt.html, receipt.lines);

      let updatedBill = bill;
      let deduplicated = false;
      try {
        const recorded = await recordPrintResult({
          billId: bill.id,
          jobType: isReprint ? 'MANUAL_REPRINT' : 'MANUAL_PRINT',
          idempotencyKey: `${isReprint ? 'MANUAL_REPRINT' : 'MANUAL_PRINT'}:${bill.id}:${createUuid()}`,
          status: manualOutcome.status,
          printerConnectionType: manualOutcome.connectionType,
          printerDeviceName: manualOutcome.deviceName,
          errorMessage: manualOutcome.errorMessage,
          printedAtIst: receipt.printedAtDisplay,
        });
        updatedBill = recorded.bill;
        deduplicated = recorded.deduplicated;
      } catch (err) {
        if (manualOutcome.status === 'PRINTED') {
          throw err instanceof Error ? err : new SessionBillingApiError('Printed receipt, but failed to log status.');
        }
      }

      return {
        bill: updatedBill,
        printStatus: updatedBill.printStatus,
        connectionType: manualOutcome.connectionType,
        deviceName: manualOutcome.deviceName,
        dialogOpened: manualOutcome.dialogOpened,
        deduplicated,
        printedAtDisplay: receipt.printedAtDisplay,
        errorMessage: manualOutcome.errorMessage,
        receipt,
      };
    })().finally(() => {
      activeManualPrintRequests.delete(bill.id);
    });

    activeManualPrintRequests.set(bill.id, run);
    return run;
  };

  const fetchSessionBill = async (sessionId: string): Promise<SessionBill | null> => {
    if (!sessionId.trim()) return null;
    await requireStaffOnline('Connect to the internet to fetch session bill details.');
    const res = await deps.invokeRpc<unknown>('rd_get_session_bill', { p_session_id: sessionId.trim() });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }
    return normalizeSessionBill(asRecord(res.data));
  };

  const invokeIdBatchRpc = async <TItem>(
    fnName: string,
    sessionIds: readonly string[],
    mapItems: (rawData: unknown) => TItem[],
  ): Promise<TItem[]> => {
    const cleanIds = sessionIds.map((id) => id.trim()).filter(Boolean);
    if (cleanIds.length === 0 || !deps.isOnline()) return [];
    const out: TItem[] = [];
    for (let i = 0; i < cleanIds.length; i += 100) {
      const batch = cleanIds.slice(i, i + 100);
      const res = await deps.invokeRpc<unknown>(fnName, { p_session_ids: batch });
      if (res.error) {
        const msg = (res.error.message || '').toLowerCase();
        if (res.error.code === 'PGRST202' || msg.includes('could not find the function') || msg.includes('does not exist')) {
          return [];
        }
        throw new SessionBillingApiError(res.error.message, res.error.code);
      }
      out.push(...mapItems(res.data));
    }
    return out;
  };

  const fetchSessionBillsBySessionIds = async (sessionIds: readonly string[]): Promise<SessionBill[]> =>
    invokeIdBatchRpc('rd_list_session_bills', sessionIds, (rawData) =>
      asRecords(rawData)
        .map((item) => normalizeSessionBill(item))
        .filter((item): item is SessionBill => Boolean(item)),
    );

  const fetchUnbilledFoodSessionIds = async (sessionIds: readonly string[]): Promise<string[]> =>
    invokeIdBatchRpc('rd_list_unbilled_food_session_ids', sessionIds, (rawData) =>
      Array.isArray(rawData)
        ? rawData.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
        : [],
    );

  const fetchPendingFoodBillsBySessionIds = async (
    sessionIds: readonly string[],
  ): Promise<SessionPendingFoodBill[]> =>
    invokeIdBatchRpc('rd_list_pending_food_bills', sessionIds, (rawData) =>
      asRecords(rawData)
        .map((item) => normalizeSessionPendingFoodBill(item))
        .filter((item): item is SessionPendingFoodBill => Boolean(item)),
    );

  const voidSessionBill = async (
    input: VoidSessionBillInput,
  ): Promise<VoidSessionBillResult> => {
    if (!input.billId?.trim()) {
      throw new SessionBillingApiError('Session bill ID is required.');
    }
    const reason = input.reason?.trim() || '';
    if (reason.length < 3) {
      throw new SessionBillingApiError('Void reason must be at least 3 characters.');
    }

    await requireStaffOnline('Voiding a session bill requires an active internet connection.');

    const mutationId = input.mutationId?.trim() || `sbvoid_${createUuid()}`;
    const res = await deps.invokeRpc<JsonRecord>('rd_void_session_bill', {
      p_bill_id: input.billId.trim(),
      p_reason: reason,
      p_refund_method: input.refundMethod ?? 'NONE',
      p_refund_cash_inr: Math.max(0, Math.round(input.refundCashInr ?? 0)),
      p_refund_upi_inr: Math.max(0, Math.round(input.refundUpiInr ?? 0)),
      p_mutation_id: mutationId,
    });
    if (res.error) {
      throw new SessionBillingApiError(res.error.message, res.error.code);
    }
    const raw = asRecord(res.data);
    const bill = normalizeSessionBill(asRecord(raw.bill));
    const sessionId = str(raw.sessionId);
    if (sessionId) {
      emit(SOCKET_EVENTS.HISTORY_RECORD_ADDED, {
        id: sessionId,
        sessionId,
        sessionBill: bill,
      });
    }
    notifyWalletMembersChanged({ memberId: bill?.walletMemberId ?? null, reason: 'SESSION_BILL_VOIDED' });
    return {
      ok: raw.ok !== false,
      billId: str(raw.billId, input.billId.trim()),
      billNumber: str(raw.billNumber, bill?.billNumber ?? ''),
      sessionId,
      bill,
    };
  };

  return {
    fetchSessionFoodMenu,
    fetchSessionConsolidatedFood,
    saveSessionFoodOrders,
    saveSessionBillingDraft,
    finalizeSessionBill,
    closeSessionPendingFoodPricing,
    voidSessionBill,
    attemptAutoPrintSessionBill,
    manualPrintSessionBill,
    recordPrintResult,
    fetchSessionBill,
    fetchSessionBillsBySessionIds,
    fetchPendingFoodBillsBySessionIds,
    fetchUnbilledFoodSessionIds,
  };
}

async function defaultInvokeRpc<T = unknown>(
  fnName: string,
  params?: Record<string, unknown>,
): Promise<SessionBillingRpcResponse<T>> {
  const { supabase } = await import('./supabase.ts');
  const { data, error } = await supabase.rpc(fnName, params ?? {});
  return {
    data: (data ?? null) as T | null,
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

function defaultDispatchEvent(event: string, payload?: unknown): void {
  const dispatcher = (globalThis as { __rd_socket_dispatch?: (ev: string, data?: unknown) => void }).__rd_socket_dispatch;
  if (typeof dispatcher === 'function') {
    dispatcher(event, payload);
  }
}

export const defaultSessionBillingApi = createSessionBillingApi({
  invokeRpc: defaultInvokeRpc,
  getAuthToken: defaultGetAuthToken,
  isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true),
  dispatchEvent: defaultDispatchEvent,
  printer: printerService,
});

export const fetchSessionFoodMenu = () => defaultSessionBillingApi.fetchSessionFoodMenu();
export const fetchSessionConsolidatedFood = (sessionId: string) =>
  defaultSessionBillingApi.fetchSessionConsolidatedFood(sessionId);
export const saveSessionFoodOrders = (input: SaveSessionFoodOrdersInput) =>
  defaultSessionBillingApi.saveSessionFoodOrders(input);
export const saveSessionBillingDraft = (input: SaveSessionBillingDraftInput) =>
  defaultSessionBillingApi.saveSessionBillingDraft(input);
export const finalizeSessionBill = (input: FinalizeSessionBillInput) =>
  defaultSessionBillingApi.finalizeSessionBill(input);
export const closeSessionPendingFoodPricing = (input: CloseSessionPendingFoodPricingInput) =>
  defaultSessionBillingApi.closeSessionPendingFoodPricing(input);
export const voidSessionBill = (input: VoidSessionBillInput) =>
  defaultSessionBillingApi.voidSessionBill(input);
export const attemptAutoPrintSessionBill = (
  bill: SessionBill,
  options?: { theme?: SessionReceiptThemeId },
) => defaultSessionBillingApi.attemptAutoPrintSessionBill(bill, options);
export const manualPrintSessionBill = (
  bill: SessionBill,
  options?: { isReprint?: boolean; printedAtIso?: string; theme?: SessionReceiptThemeId },
) => defaultSessionBillingApi.manualPrintSessionBill(bill, options);
export const fetchSessionBill = (sessionId: string) => defaultSessionBillingApi.fetchSessionBill(sessionId);
export const fetchSessionBillsBySessionIds = (sessionIds: readonly string[]) =>
  defaultSessionBillingApi.fetchSessionBillsBySessionIds(sessionIds);
export const fetchPendingFoodBillsBySessionIds = (sessionIds: readonly string[]) =>
  defaultSessionBillingApi.fetchPendingFoodBillsBySessionIds(sessionIds);
export const fetchUnbilledFoodSessionIds = (sessionIds: readonly string[]) =>
  defaultSessionBillingApi.fetchUnbilledFoodSessionIds(sessionIds);
