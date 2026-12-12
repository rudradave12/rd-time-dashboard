import type { PosFoodCategory } from './posBilling.js';

export type SessionFoodCategory = PosFoodCategory;

export type SessionBillPrintStatus = 'PRINTED' | 'NOT_PRINTED' | 'PRINT_FAILED';

export type SessionBillPrintJobType = 'AUTO_CLOSE' | 'MANUAL_PRINT' | 'MANUAL_REPRINT';

export type SessionBillPrintJobStatus = 'PENDING' | 'PRINTED' | 'NOT_PRINTED' | 'PRINT_FAILED';

export type SessionFoodOrderSaveMode = 'SET' | 'ADD';

export interface SessionFoodCatalogItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  /** Authoritative integer INR unit price, or null until configured by the owner. */
  readonly priceInr: number | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export const SESSION_FOOD_CATEGORY_LABELS: Readonly<Record<SessionFoodCategory, string>> = {
  quick_bites: 'Quick Bites',
  beverages: 'Beverages',
  desserts: 'Desserts',
} as const;

export const SESSION_FOOD_MENU: readonly SessionFoodCatalogItem[] = [
  { id: 'maggi', code: 'MAGGI', name: 'Maggi', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 1, isActive: true },
  { id: 'chinese_bhel', code: 'CHINESE-BHEL', name: 'Chinese Bhel', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 2, isActive: true },
  { id: 'sweet_corn', code: 'SWEET-CORN', name: 'Sweet Corn', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 3, isActive: true },
  { id: 'kulhad_pizza', code: 'KULHAD-PIZZA', name: 'Kulhad Pizza', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 4, isActive: true },
  { id: 'pasta', code: 'PASTA', name: 'Pasta', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 5, isActive: true },
  { id: 'masala_khakhra', code: 'MASALA-KHAKHRA', name: 'Masala Khakhra', category: 'quick_bites', categoryLabel: 'Quick Bites', priceInr: null, sortOrder: 6, isActive: true },
  { id: 'cold_coffee', code: 'COLD-COFFEE', name: 'Cold Coffee', category: 'beverages', categoryLabel: 'Beverages', priceInr: null, sortOrder: 7, isActive: true },
  { id: 'hot_coffee', code: 'HOT-COFFEE', name: 'Hot Coffee', category: 'beverages', categoryLabel: 'Beverages', priceInr: null, sortOrder: 8, isActive: true },
  { id: 'milkshakes', code: 'MILKSHAKES', name: 'Milkshakes', category: 'beverages', categoryLabel: 'Beverages', priceInr: null, sortOrder: 9, isActive: true },
  { id: 'cupcake', code: 'CUPCAKE', name: 'Cupcake', category: 'desserts', categoryLabel: 'Desserts', priceInr: null, sortOrder: 10, isActive: true },
] as const;

export interface SessionFoodOrder {
  readonly id: string;
  readonly sessionId: string;
  readonly foodItemId: string;
  readonly foodName: string;
  readonly category: SessionFoodCategory;
  readonly categoryLabel: string;
  readonly quantity: number;
  readonly source: 'SESSION';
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
  readonly bookingQuantity: number;
  readonly sessionQuantity: number;
  readonly quantity: number;
  readonly unitPriceInr: number | null;
  readonly lineTotalInr: number | null;
  readonly isActive: boolean;
  readonly isPriceConfigured: boolean;
  readonly issueReason: string | null;
  readonly sourceBookingId: string | null;
  readonly sourceSessionOrderIds: readonly string[];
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
}

export interface SessionBillLineItem {
  readonly id: string;
  readonly billId: string;
  readonly foodItemId: string;
  readonly foodNameSnapshot: string;
  readonly categorySnapshot: SessionFoodCategory;
  readonly categoryLabelSnapshot: string;
  readonly unitPriceSnapshotInr: number;
  readonly bookingQuantity: number;
  readonly sessionQuantity: number;
  readonly quantity: number;
  readonly lineTotalInr: number;
  readonly sourceBookingId: string | null;
  readonly sourceSessionOrderIds: readonly string[];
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
  readonly finalTotalInr: number;
  readonly currency: 'INR';
  readonly printStatus: SessionBillPrintStatus;
  readonly lastPrintJobId: string | null;
  readonly printAttempts: number;
  readonly printedAtIso: string | null;
  readonly lastPrintError: string | null;
  readonly createdBy: string;
  readonly createdAtIso: string;
  readonly items: readonly SessionBillLineItem[];
  readonly printJobs?: readonly SessionBillPrintJob[];
}

export interface FinalizeSessionBillInput {
  readonly sessionId: string;
  readonly expectedVersion?: number;
  readonly gameplayAmountInr: number;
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
