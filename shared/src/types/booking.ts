export type BookingStatus = 'SCHEDULED' | 'READY' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export type BookingPaymentStatus = 'PAID' | 'UNPAID';

export type BookingFoodItemId =
  | 'maggi'
  | 'chinese_bhel'
  | 'sweet_corn'
  | 'kulhad_pizza'
  | 'pasta'
  | 'masala_khakhra'
  | 'cold_coffee'
  | 'hot_coffee'
  | 'cupcake'
  | 'milkshakes';

export interface BookingFoodMenuItem {
  readonly id: BookingFoodItemId;
  readonly name: string;
}

export const ADVANCE_BOOKING_FOOD_MENU: readonly BookingFoodMenuItem[] = [
  { id: 'maggi', name: 'Maggi' },
  { id: 'chinese_bhel', name: 'Chinese Bhel' },
  { id: 'sweet_corn', name: 'Sweet Corn' },
  { id: 'kulhad_pizza', name: 'Kulhad Pizza' },
  { id: 'pasta', name: 'Pasta' },
  { id: 'masala_khakhra', name: 'Masala Khakhra' },
  { id: 'cold_coffee', name: 'Cold Coffee' },
  { id: 'hot_coffee', name: 'Hot Coffee' },
  { id: 'cupcake', name: 'Cupcake' },
  { id: 'milkshakes', name: 'Milkshakes' },
] as const;

export interface BookingFoodSelection {
  itemId: BookingFoodItemId;
  name: string;
  quantity: number;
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



