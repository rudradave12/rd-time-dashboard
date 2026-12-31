export type BookingStatus = 'SCHEDULED' | 'READY' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export type BookingPaymentStatus = 'PAID' | 'UNPAID';

export type BookingFoodItemId = string;

export type BookingFoodItemType = 'FOOD' | 'ADD_ON';

export interface BookingFoodMenuItem {
  readonly id: BookingFoodItemId;
  readonly name: string;
  readonly categoryId?: string;
  readonly categoryName?: string;
  readonly categorySortOrder?: number;
  readonly itemType?: BookingFoodItemType;
  readonly sortOrder?: number;
}

export interface BookingFoodSelection {
  itemId: BookingFoodItemId;
  name: string;
  quantity: number;
  categoryId?: string;
  categoryName?: string;
  itemType?: BookingFoodItemType;
}

export interface BookingStationItem {
  stationId: string;
  stationName: string;
  stationLabel: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  playerCount: number;
}

export interface BookingRecord {
  id: string;
  groupId?: string | null;
  groupName?: string | null;
  stationId: string;
  stationName: string;
  stationLabel: string;
  setupTypeId: string;
  setupTitle: string;
  platform: string;
  playerCount: number;
  customerName: string;
  customerPhone?: string;
  memberId?: string | null;
  memberCode?: string | null;
  scheduledDate: string;        // YYYY-MM-DD
  scheduledStartTime: string;   // ISO 8601
  scheduledEndTime: string;     // ISO 8601
  durationMinutes: number;      // 60, 90, 120, 150, 180, 210, 240, 270, 300
  status: BookingStatus;
  mode?: 'FIXED' | 'OPEN_TIMER';
  actualStartTime?: string | null;
  startMethod?: 'MANUAL' | 'AUTO';
  sessionId?: string | null;
  tokenNumber?: number;
  tokenDisplay?: string;
  businessDate?: string;
  foodItems?: BookingFoodSelection[];
  paymentStatus?: BookingPaymentStatus;
  paidAmountInr?: number | null;
  cancelledAt?: string | null;
  cancellationReason?: string | null;
  advanceRefundStatus?: 'NOT_APPLICABLE' | 'PENDING_REFUND' | 'REFUNDED_CASH' | 'REFUNDED_UPI' | 'REFUNDED_SPLIT' | 'RETAINED' | null;
  refundedCashInr?: number;
  refundedUpiInr?: number;
  refundedAtIso?: string | null;
  refundedBy?: string | null;
  refundReferenceNote?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBookingStationDTO {
  stationId: string;
  playerCount: number;
}

export interface CreateBookingGroupDTO {
  customerName: string;
  customerPhone?: string;
  memberId?: string | null;
  memberCode?: string | null;
  scheduledDate: string;        // YYYY-MM-DD
  scheduledStartTime: string;   // ISO 8601 or HH:mm
  durationMinutes: number;      // 60, 90, 120, 150, 180, 210, 240, 270, 300
  stations: CreateBookingStationDTO[];
  allowConflict?: boolean;
  foodItems?: BookingFoodSelection[];
  paymentStatus?: BookingPaymentStatus;
  paidAmountInr?: number | null;
}

export interface CreateBookingDTO {
  stationId: string;
  setupTypeId: string;
  playerCount: number;
  customerName: string;
  customerPhone?: string;
  memberId?: string | null;
  memberCode?: string | null;
  scheduledStartTime: string;
  durationMinutes: number;
  groupId?: string;
  foodItems?: BookingFoodSelection[];
  paymentStatus?: BookingPaymentStatus;
  paidAmountInr?: number | null;
}

export interface UpdateBookingDTO {
  stationId?: string;
  scheduledStartTime?: string;
  durationMinutes?: number;
  customerName?: string;
  customerPhone?: string;
  playerCount?: number;
  foodItems?: BookingFoodSelection[];
  paymentStatus?: BookingPaymentStatus;
  paidAmountInr?: number | null;
}

export interface TransferBookingDTO {
  targetStationId: string;
  overrideConflict?: boolean;
}

export interface TimelineItem {
  id: string;
  type: 'SESSION' | 'BOOKING';
  stationId: string;
  stationName: string;
  customerName: string;
  startTime: string;
  endTime: string;
  status: string;
  playerCount: number;
}



