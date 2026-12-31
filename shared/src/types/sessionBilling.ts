import type {
  FoodImageFitMode,
  FoodImageFocalPosition,
  PosFoodCategory,
  PosFoodItemType,
} from './posBilling.js';

export type SessionFoodCategory = PosFoodCategory;
export type SessionFoodItemType = PosFoodItemType;

export type SessionBillPrintStatus = 'PRINTED' | 'NOT_PRINTED' | 'PRINT_FAILED';

export type SessionBillPrintJobType = 'AUTO_CLOSE' | 'MANUAL_PRINT' | 'MANUAL_REPRINT';

export type SessionBillPrintJobStatus = 'PENDING' | 'PRINTED' | 'NOT_PRINTED' | 'PRINT_FAILED';

export type SessionFoodOrderSaveMode = 'SET' | 'ADD';

export type SessionBillItemSourceType = 'ADVANCE_BOOKING' | 'RUNNING_SESSION' | 'CONSOLIDATED';

export interface SessionBillingDraft {
  readonly sessionId: string;
  readonly gameChargeInr: number | null;
  readonly bookingFoodOverrides: Readonly<Record<string, number>>;
  readonly draftVersion: number;
  readonly lastMutationId?: string | null;
  readonly updatedBy?: string | null;
  readonly createdAtIso?: string;
  readonly updatedAtIso?: string;
}

export interface SaveSessionBillingDraftInput {
  readonly sessionId: string;
  readonly expectedVersion?: number;
  readonly gameChargeInr: number | null;
  readonly sessionFoodItems?: readonly SessionFoodOrderLineInput[];
  readonly bookingFoodOverrides?: Readonly<Record<string, number>>;
  readonly mutationId?: string;
}

export interface SaveSessionBillingDraftResult {
  readonly ok: boolean;
  readonly sessionId: string;
  readonly draft: SessionBillingDraft;
  readonly foodOrders: readonly SessionFoodOrder[];
  readonly consolidatedFood: ConsolidatedSessionFoodSummary;
  readonly session?: import('./session.js').GameSession;
}

export interface SessionFoodCatalogItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imagePosition?: FoodImageFocalPosition;
  readonly imageFit?: FoodImageFitMode;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categorySortOrder?: number;
  readonly itemType: SessionFoodItemType;
  /** Authoritative integer INR unit price, or null until configured by the owner. */
  readonly priceInr: number | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly stockQuantity?: number | null;
}

export type SessionOrderKind = 'PRE_ORDER' | 'FOOD_ORDER' | 'POS';
export type SessionOrderPaymentStatus = 'PAID' | 'UNPAID' | 'PARTIALLY_PAID';

export interface SessionFoodOrder {
  readonly id: string;
  readonly sessionId: string;
  readonly foodItemId: string;
  readonly foodName: string;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  readonly categoryIdSnapshot: string;
  readonly itemTypeSnapshot: SessionFoodItemType;
  readonly quantity: number;
  readonly source: 'SESSION';
  readonly orderKind?: SessionOrderKind;
  readonly unitPriceInr?: number | null;
  readonly lineTotalInr?: number | null;
  readonly paymentStatus?: SessionOrderPaymentStatus;
  readonly paidAmountInr?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SessionFoodOrderLineInput {
  readonly foodItemId: string;
  readonly quantity: number;
}

export interface SaveSessionFoodOrdersInput {
  readonly sessionId: string;
  readonly items: readonly SessionFoodOrderLineInput[];
  readonly mode?: SessionFoodOrderSaveMode;
  readonly mutationId?: string;
}

export interface ConsolidatedSessionFoodLine {
  readonly foodItemId: string;
  readonly foodName: string;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categorySortOrder?: number;
  readonly itemType: SessionFoodItemType;
  readonly bookingQuantity: number;
  readonly originalBookingQuantity?: number;
  readonly sessionQuantity: number;
  readonly quantity: number;
  readonly unitPriceInr: number | null;
  readonly lineTotalInr: number | null;
  readonly isActive: boolean;
  readonly isPriceConfigured: boolean;
  readonly issueReason: string | null;
  readonly sourceBookingId: string | null;
  readonly sourceSessionOrderIds: readonly string[];
  readonly sourceType?: SessionBillItemSourceType;
}

export interface RemovedBookingFoodLine {
  readonly foodItemId: string;
  readonly foodName: string;
  readonly originalBookingQuantity: number;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly itemType: SessionFoodItemType;
  readonly sourceBookingId: string | null;
}

export interface ConsolidatedSessionFoodSummary {
  readonly sessionId: string;
  readonly bookingId: string | null;
  readonly bookingGroupId: string | null;
  readonly bookingFoodAlreadyClaimedByBillNumber: string | null;
  readonly lines: readonly ConsolidatedSessionFoodLine[];
  readonly hasFood: boolean;
  readonly foodSubtotalInr: number;
  readonly canFinalize: boolean;
  readonly blockingIssues: readonly string[];
  readonly gameChargeInr?: number | null;
  readonly draftVersion?: number;
  readonly draftUpdatedAtIso?: string | null;
  readonly bookingFoodOverrides?: Readonly<Record<string, number>>;
  readonly removedBookingFoodLines?: readonly RemovedBookingFoodLine[];
}

export interface SessionBillLineItem {
  readonly id: string;
  readonly billId: string;
  readonly foodItemId: string;
  readonly foodNameSnapshot: string;
  readonly categorySnapshot: SessionFoodCategory;
  readonly categoryLabelSnapshot: string;
  readonly categoryIdSnapshot: string;
  readonly itemTypeSnapshot: SessionFoodItemType;
  readonly unitPriceSnapshotInr: number;
  readonly bookingQuantity: number;
  readonly sessionQuantity: number;
  readonly quantity: number;
  readonly lineTotalInr: number;
  readonly sourceBookingId: string | null;
  readonly sourceSessionOrderIds: readonly string[];
  readonly sourceTypeSnapshot?: SessionBillItemSourceType;
  readonly sortOrder: number;
  readonly createdAtIso: string;
}

export interface SessionBillPrintJob {
  readonly id: string;
  readonly billId: string;
  readonly jobType: SessionBillPrintJobType;
  readonly idempotencyKey: string;
  readonly status: SessionBillPrintJobStatus;
  readonly printerConnectionType: string | null;
  readonly printerDeviceName: string | null;
  readonly errorMessage: string | null;
  readonly printedAtIst: string | null;
  readonly actorUid: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface SessionBill {
  readonly id: string;
  readonly billNumber: string;
  readonly sessionId: string;
  readonly bookingId: string | null;
  readonly bookingGroupId: string | null;
  readonly bookingFoodClaimed: boolean;
  readonly businessDate: string;
  readonly tokenNumber: number | null;
  readonly tokenDisplay: string | null;
  readonly stationId: string;
  readonly setupNameSnapshot: string;
  readonly setupTitleSnapshot: string;
  readonly platformSnapshot: string;
  readonly playerCountSnapshot: number;
  readonly customerNameSnapshot: string;
  readonly customerPhoneSnapshot: string | null;
  readonly actualPlayedSeconds: number;
  readonly actualDurationDisplay: string;
  readonly totalPauseSecondsSnapshot: number;
  readonly foodSubtotalInr: number;
  readonly gameplayAmountInr: number;
  readonly gameChargeInr?: number;
  readonly finalTotalInr: number;
  readonly currency: 'INR';
  readonly printStatus: SessionBillPrintStatus;
  readonly lastPrintJobId: string | null;
  readonly printAttempts: number;
  readonly printedAtIso: string | null;
  readonly lastPrintError: string | null;
  readonly walletMemberId?: string | null;
  readonly walletMemberCode?: string | null;
  readonly walletMemberName?: string | null;
  readonly isVoided?: boolean;
  readonly voidedAtIso?: string | null;
  readonly voidedBy?: string | null;
  readonly voidReason?: string | null;
  readonly refundMethod?: string | null;
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly refundWalletInr?: number;
  readonly createdBy: string;
  readonly createdAtIso: string;
  readonly items: readonly SessionBillLineItem[];
  readonly printJobs?: readonly SessionBillPrintJob[];
}

export interface VoidSessionBillInput {
  readonly billId: string;
  readonly reason: string;
  readonly refundMethod?: 'NONE' | 'CASH' | 'UPI' | 'CASH_UPI' | 'WALLET_REVERSAL';
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly mutationId?: string;
}

export interface VoidSessionBillResult {
  readonly ok: boolean;
  readonly billId: string;
  readonly billNumber: string;
  readonly sessionId: string;
  readonly bill: SessionBill | null;
}

export interface FinalizeSessionBillInput {
  readonly sessionId: string;
  readonly expectedVersion?: number;
  readonly gameplayAmountInr?: number | null;
  readonly gameChargeInr?: number | null;
  readonly sessionFoodItems?: readonly SessionFoodOrderLineInput[];
  readonly bookingFoodOverrides?: Readonly<Record<string, number>>;
  readonly mutationId?: string;
}

export interface FinalizeSessionBillResult {
  readonly ok: boolean;
  readonly sessionId: string;
  readonly bill: SessionBill;
  readonly session: import('./session.js').GameSession;
}

export interface RecordSessionBillPrintInput {
  readonly billId: string;
  readonly jobType: SessionBillPrintJobType;
  readonly idempotencyKey: string;
  readonly status: Exclude<SessionBillPrintJobStatus, 'PENDING'>;
  readonly printerConnectionType?: string | null;
  readonly printerDeviceName?: string | null;
  readonly errorMessage?: string | null;
  readonly printedAtIst?: string | null;
}

export type SessionPendingFoodBillStatus = 'PENDING_PRICE_APPROVAL' | 'FINALIZED';

export interface SessionPendingFoodBill {
  readonly id: string;
  readonly sessionId: string;
  readonly bookingId: string | null;
  readonly bookingGroupId: string | null;
  readonly status: SessionPendingFoodBillStatus;
  readonly gameplayAmountInr: number;
  readonly actualPlayedSeconds: number;
  readonly actualDurationDisplay: string;
  readonly totalPauseSecondsSnapshot: number;
  readonly blockingIssues: readonly string[];
  readonly preservedFoodLines: readonly ConsolidatedSessionFoodLine[];
  readonly finalizedBillId: string | null;
  readonly createdBy: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface CloseSessionPendingFoodPricingInput {
  readonly sessionId: string;
  readonly expectedVersion?: number;
  readonly gameplayAmountInr: number;
  readonly mutationId?: string;
}

export interface CloseSessionPendingFoodPricingResult {
  readonly ok: boolean;
  readonly sessionId: string;
  readonly pendingFoodBill: SessionPendingFoodBill;
  readonly session: import('./session.js').GameSession;
}
