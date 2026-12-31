export type PosSetupCategory =
  | '32_ps4'
  | '50_ps5'
  | '50_ps4'
  | '65_ps5'
  | 'pro_pc'
  | 'regular_pc';

export type PosFoodCategory = string;

export type PosFoodItemType = 'FOOD' | 'ADD_ON';

export type PosRevenueCategory = PosSetupCategory | PosFoodCategory;

export type PosPlatform = 'PS4' | 'PS5' | 'PC';

export type PosPaymentMethod = 'CASH' | 'UPI' | 'WALLET';

export type PosPaymentMode =
  | 'FULL_CASH'
  | 'FULL_UPI'
  | 'PARTIAL_CASH_UPI'
  | 'FULL_WALLET'
  | 'PARTIAL_WALLET';

export type PosPaymentEntryType = 'INITIAL' | 'CORRECTION_ADJUSTMENT';

export type PosBillPaymentStatus = 'PAID' | 'PARTIAL' | 'PARTIALLY_PAID' | 'UNPAID';

export interface PosPricingDurationOption {
  readonly id: string;
  readonly durationMinutes: number;
  readonly label: string;
  readonly priceInr: number;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface PosPricingRule {
  readonly id: string;
  readonly setupId?: string | null;
  readonly setupCode?: string | null;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly playerCount: number;
  readonly hourlyRateInr: number;
  readonly extensionRate30mInr: number;
  readonly twoHourRateInr?: number;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly isActive?: boolean;
  readonly currency: 'INR';
}

export interface PosSetup {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly platform: PosPlatform;
  readonly maxPlayers: number;
  readonly sortOrder: number;
}

export interface PosBillItem {
  readonly id: string;
  readonly billId: string;
  readonly setupId: string;
  readonly setupCodeSnapshot: string;
  readonly setupNameSnapshot: string;
  readonly categorySnapshot: PosSetupCategory;
  readonly categoryLabelSnapshot: string;
  readonly platformSnapshot: PosPlatform;
  readonly playerCount: number;
  readonly initialHours: number;
  readonly initialDurationMinutes: number;
  readonly extensionCount: number;
  readonly extensionDurationMinutes: number;
  readonly totalDurationMinutes: number;
  readonly hourlyRateSnapshotInr: number;
  readonly extensionRate30mSnapshotInr: number;
  readonly initialAmountInr: number;
  readonly extensionAmountInr: number;
  readonly lineTotalInr: number;
  readonly productSku?: string | null;
  readonly durationMinutes?: number | null;
  readonly quantity?: number;
  readonly unitPriceSnapshotInr?: number | null;
  readonly pricingRuleIdSnapshot?: string;
  readonly pricingVersionSnapshot: string;
  readonly createdAtIso: string;
}

export interface PosBillPayment {
  readonly id: string;
  readonly billId: string;
  readonly paymentGroupId?: string;
  readonly entryType: PosPaymentEntryType;
  readonly method: PosPaymentMethod;
  /** Signed integer delta in INR: positive for initial/increase, negative for downward correction adjustment. */
  readonly amountInr: number;
  readonly received: boolean;
  readonly correctionId?: string | null;
  readonly referenceNote: string | null;
  readonly actorUid?: string | null;
  readonly mutationId?: string | null;
  readonly createdAtIso: string;
}

export interface PosPaymentCalculation {
  readonly mode: PosPaymentMode;
  readonly totalAmountInr: number;
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly walletAmountInr?: number;
  readonly totalReceivedInr: number;
  readonly received: boolean;
  readonly isValid: boolean;
}

export interface PosCategorySubtotal {
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly setupCount: number;
  readonly totalPlayers: number;
  readonly initialAmountInr: number;
  readonly extensionAmountInr: number;
  readonly subtotalInr: number;
}

export interface PosBillCorrectionAudit {
  readonly id: string;
  readonly billId: string;
  readonly billNumber: string;
  readonly correctionReason: string;
  readonly beforeSnapshot: Readonly<Record<string, unknown>>;
  readonly afterSnapshot: Readonly<Record<string, unknown>>;
  readonly correctedBy: string;
  readonly correctedAtIso: string;
}

export interface PosBillDeletionAudit {
  readonly id: string;
  readonly billNumber: string;
  readonly businessDate: string;
  readonly deletedTotalInr: number;
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly walletAmountInr?: number;
  readonly deleteMode?: 'HARD_DELETE' | 'VOID_REVERSAL';
  readonly refundMethod?: string | null;
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly refundWalletInr?: number;
  readonly walletReversalTransactionId?: string | null;
  readonly deletionReason: string;
  readonly deletedBy: string;
  readonly deletedAtIso: string;
}

export interface PosFoodCategoryRecord {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly activeItemCount?: number;
  readonly totalItemCount?: number;
  readonly createdAtIso?: string;
  readonly updatedAtIso?: string;
}

export type FoodImageFocalPosition = 'center' | 'top' | 'bottom' | 'left' | 'right';
export type FoodImageFitMode = 'cover' | 'contain';

export interface PosFoodItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imagePosition?: FoodImageFocalPosition;
  readonly imageFit?: FoodImageFitMode;
  readonly category: PosFoodCategory;
  readonly categoryLabel: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categorySortOrder?: number;
  readonly categoryIsActive?: boolean;
  readonly itemType: PosFoodItemType;
  /** Integer INR unit price when configured, or null when unconfigured/archived. */
  readonly priceInr: number | null;
  readonly sortOrder: number;
  readonly isActive?: boolean;
  readonly stockQuantity?: number | null;
  readonly createdAtIso?: string;
  readonly updatedAtIso?: string;
}

export interface PosBillFoodItem {
  readonly id: string;
  readonly billId: string;
  readonly foodItemId: string;
  readonly foodNameSnapshot: string;
  readonly categorySnapshot: PosFoodCategory;
  readonly categoryLabelSnapshot: string;
  readonly categoryIdSnapshot: string;
  readonly itemTypeSnapshot: PosFoodItemType;
  readonly unitPriceSnapshotInr: number;
  readonly quantity: number;
  readonly lineTotalInr: number;
  readonly sortOrder: number;
  readonly createdAtIso: string;
}

export interface PosBillFoodLineInput {
  readonly foodItemId: string;
  readonly quantity: number;
}

export interface PosFoodCategorySubtotal {
  readonly categoryId: string;
  readonly category: PosFoodCategory;
  readonly categoryLabel: string;
  readonly categorySortOrder?: number;
  readonly itemCount: number;
  readonly totalQuantity: number;
  readonly subtotalInr: number;
}

export interface PosFoodRevenueRow {
  readonly foodItemId: string;
  readonly foodName: string;
  readonly categoryId: string;
  readonly category: PosFoodCategory;
  readonly categoryLabel: string;
  readonly itemType: PosFoodItemType;
  readonly billCount: number;
  readonly totalQuantity: number;
  readonly totalRevenueInr: number;
}

export interface PosBill {
  /** Internal database UUID */
  readonly id: string;
  /** Short globally unique RD Bill ID (e.g. RD-00001), never reused even after delete */
  readonly billNumber: string;
  readonly businessDate: string;
  readonly customerName: string;
  readonly customerPhone: string | null;
  readonly memberId?: string | null;
  readonly memberCode?: string | null;
  readonly items: readonly PosBillItem[];
  readonly foodItems?: readonly PosBillFoodItem[];
  readonly categorySubtotals: readonly PosCategorySubtotal[];
  readonly foodCategorySubtotals?: readonly PosFoodCategorySubtotal[];
  readonly initialSubtotalInr: number;
  readonly extensionSubtotalInr: number;
  readonly setupSubtotalInr?: number;
  readonly foodSubtotalInr?: number;
  readonly totalAmountInr: number;
  readonly paymentMode: PosPaymentMode;
  readonly paymentStatus: PosBillPaymentStatus;
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly walletAmountInr?: number;
  readonly amountDueInr?: number;
  readonly totalReceivedInr: number;
  readonly isVoided?: boolean;
  readonly voidedAtIso?: string | null;
  readonly voidedBy?: string | null;
  readonly voidReason?: string | null;
  readonly refundMethod?: string | null;
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly refundWalletInr?: number;
  readonly walletReversalTransactionId?: string | null;
  readonly payments: readonly PosBillPayment[];
  readonly correctionCount: number;
  readonly corrections?: readonly PosBillCorrectionAudit[];
  readonly currency: 'INR';
  readonly pricingSnapshotAtIso?: string;
  readonly pricingVersion: string;
  readonly version: number;
  readonly createdBy?: string;
  readonly createdAtIso: string;
  readonly updatedBy?: string;
  readonly updatedAtIso: string;
  /** Client-side durable offline sync state (undefined or SYNCED for server-confirmed bills) */
  readonly syncStatus?: 'SYNCED' | 'PENDING_SYNC' | 'SYNC_FAILED';
  /** Original client mutation ID linking an offline bill to its idempotent sync operation */
  readonly offlineMutationId?: string;
}

export interface PosBillCreateLineInput {
  readonly setupId: string;
  readonly category?: PosSetupCategory;
  readonly productSku?: string | null;
  readonly playerCount: number;
  readonly initialHours: number;
  readonly durationMinutes?: number;
  readonly quantity?: number;
  readonly extensionCount?: number;
}

export interface PosBillPaymentInput {
  readonly mode?: PosPaymentMode;
  readonly manualCashAmountInr?: number;
  readonly cashAmountInr?: number;
  readonly upiAmountInr?: number;
  readonly walletAmountInr?: number;
  readonly referenceNote?: string | null;
}

export interface PosBillCreateInput {
  readonly billId?: string;
  readonly billNumber?: string;
  readonly customerName?: string;
  readonly customerPhone?: string | null;
  readonly memberId?: string | null;
  readonly memberCode?: string | null;
  readonly lines?: readonly PosBillCreateLineInput[];
  readonly foodLines?: readonly PosBillFoodLineInput[];
  readonly payment: PosBillPaymentInput;
  readonly mutationId?: string;
}

export interface PosBillCorrectInput {
  readonly billId: string;
  readonly expectedVersion?: number;
  readonly correctionReason: string;
  readonly customerName?: string;
  readonly customerPhone?: string | null;
  readonly lines?: readonly PosBillCreateLineInput[];
  readonly foodLines?: readonly PosBillFoodLineInput[];
  readonly cashAmountInr: number;
  readonly upiAmountInr: number;
  readonly walletAmountInr?: number;
  readonly referenceNote?: string | null;
  readonly mutationId?: string;
}

export interface PosBillDeleteInput {
  readonly billId: string;
  readonly expectedVersion?: number;
  readonly acknowledged?: boolean;
  readonly deletionReason?: string;
  readonly refundMethod?: 'CASH' | 'UPI' | 'CASH_UPI' | 'NONE';
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly mutationId?: string;
}

export interface PosBillCreateResult {
  readonly bill: PosBill;
  readonly paymentCalculation: PosPaymentCalculation;
}

export interface PosBillDeleteResult {
  readonly ok: boolean;
  readonly deletedBillId: string;
  readonly billNumber: string;
  readonly deleteMode?: 'HARD_DELETE' | 'VOID_REVERSAL';
  readonly refundMethod?: string;
  readonly refundCashInr?: number;
  readonly refundUpiInr?: number;
  readonly refundWalletInr?: number;
  readonly walletReversalTransactionId?: string | null;
  readonly deletionAudit: PosBillDeletionAudit;
}

export type PosHistoryDateRange =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'thismonth'
  | 'thisyear'
  | 'custom';

export interface PosBillHistoryFilter {
  readonly dateRange?: PosHistoryDateRange | 'all';
  readonly businessDate?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly paymentMode?: PosPaymentMode | 'ALL';
  readonly paymentMethod?: PosPaymentMethod | 'ALL' | 'DUE';
  readonly setupId?: string | 'ALL';
  readonly setupQuery?: string;
  readonly billNumber?: string;
  readonly customerQuery?: string;
  readonly includeVoided?: boolean;
  readonly onlyVoided?: boolean;
  readonly page?: number;
  readonly limit?: number;
}

export interface PosBillSummary {
  readonly totalBills: number;
  readonly totalBilledInr: number;
  readonly totalSetupBilledInr?: number;
  readonly totalFoodBilledInr?: number;
  readonly totalCashInr: number;
  readonly totalUpiInr: number;
  readonly totalWalletInr?: number;
  readonly totalDueInr?: number;
  readonly totalReceivedInr: number;
  readonly fullCashCount: number;
  readonly fullUpiCount: number;
  readonly fullWalletCount?: number;
  readonly partialSplitCount: number;
}

export interface PosFinancialsFilter {
  readonly dateRange?: PosHistoryDateRange | 'all';
  readonly businessDate?: string;
  readonly startDate?: string;
  readonly endDate?: string;
}

export interface PosSetupRevenueRow {
  readonly setupId: string;
  readonly setupCode: string;
  readonly setupName: string;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly billCount: number;
  readonly totalPlayers: number;
  readonly totalHours: number;
  readonly totalExtensions: number;
  readonly initialRevenueInr: number;
  readonly extensionRevenueInr: number;
  readonly totalRevenueInr: number;
}

export interface PosCategoryRevenueRow {
  readonly category: PosRevenueCategory;
  readonly categoryLabel: string;
  readonly categorySortOrder?: number;
  readonly billCount: number;
  readonly totalRevenueInr: number;
}

export interface PosPaymentModeBreakdown {
  readonly fullCashCount: number;
  readonly fullCashTotalInr: number;
  readonly fullUpiCount: number;
  readonly fullUpiTotalInr: number;
  readonly fullWalletCount?: number;
  readonly fullWalletTotalInr?: number;
  readonly partialSplitCount: number;
  readonly partialCashInr: number;
  readonly partialUpiInr: number;
  readonly partialWalletCount?: number;
  readonly partialWalletInr?: number;
  readonly partialTotalInr: number;
  readonly ledgerCashInr: number;
  readonly ledgerUpiInr: number;
  readonly ledgerWalletInr?: number;
}

export interface PosDailyFinancialRow {
  readonly businessDate: string;
  readonly billCount: number;
  readonly totalBilledSalesInr: number;
  readonly totalSetupSalesInr?: number;
  readonly totalFoodSalesInr?: number;
  readonly totalCashInr: number;
  readonly totalUpiInr: number;
  readonly totalWalletInr?: number;
  readonly totalReceivedInr: number;
}

export interface PosFinancialsReport {
  readonly timeZone: 'Asia/Kolkata';
  readonly dateRange: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly billCount: number;
  readonly totalBilledSalesInr: number;
  readonly totalSetupSalesInr?: number;
  readonly totalFoodSalesInr?: number;
  readonly totalCashInr: number;
  readonly totalUpiInr: number;
  readonly totalWalletInr?: number;
  readonly totalReceivedInr: number;
  readonly paymentBreakdown: PosPaymentModeBreakdown;
  readonly setupRevenue: readonly PosSetupRevenueRow[];
  readonly foodRevenue?: readonly PosFoodRevenueRow[];
  readonly categoryRevenue: readonly PosCategoryRevenueRow[];
  readonly dailyBreakdown: readonly PosDailyFinancialRow[];
}

export interface PosPricingMatrixEntry {
  readonly id: string;
  readonly setupId: string;
  readonly setupCode: string;
  readonly displayName: string;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly platform: PosPlatform;
  readonly maxPlayers: number;
  readonly playerCount: number;
  readonly hourlyRateInr: number;
  readonly extensionRateInr: number;
  readonly twoHourRateInr?: number;
  readonly durationOptions?: readonly PosPricingDurationOption[];
  readonly isActive: boolean;
}

export interface PosSetupCatalogEntry {
  readonly id: string;
  readonly setupCode: string;
  readonly displayName: string;
  readonly category: PosSetupCategory;
  readonly categoryLabel: string;
  readonly platform: PosPlatform;
  readonly maxPlayers: number;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface PosPricingMatrixResponse {
  readonly pricingVersion: string;
  readonly foodCatalogVersion?: string;
  readonly setups: readonly PosSetupCatalogEntry[];
  readonly rules: readonly PosPricingMatrixEntry[];
  readonly foodCategories?: readonly PosFoodCategoryRecord[];
  readonly foodItems?: readonly PosFoodItem[];
}

export interface FoodMenuAccessContext {
  readonly uid: string;
  readonly role?: 'admin' | 'staff' | null;
  readonly authProvider: 'FIREBASE';
  readonly authenticated: boolean;
  readonly canManageMenu: boolean;
  readonly canManageAdmins?: boolean;
}

export interface FoodMenuCatalogResponse {
  readonly catalogVersion: string;
  readonly access: FoodMenuAccessContext;
  readonly categories: readonly PosFoodCategoryRecord[];
  readonly items: readonly PosFoodItem[];
  readonly canEdit: boolean;
}

export interface SaveFoodCategoryInput {
  readonly id?: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive?: boolean;
}

export interface ArchiveFoodCategoryInput {
  readonly id: string;
  readonly restore?: boolean;
  readonly reassignToCategoryId?: string;
  readonly archiveItemsToo?: boolean;
}

export interface SaveFoodItemInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imagePosition?: FoodImageFocalPosition;
  readonly imageFit?: FoodImageFitMode;
  readonly categoryId: string;
  readonly itemType: PosFoodItemType;
  readonly priceInr: number | null;
  readonly sortOrder: number;
  readonly isActive?: boolean;
}

export interface ArchiveFoodItemInput {
  readonly id: string;
  readonly restore?: boolean;
}

export interface PosBillsListResponse {
  readonly items: readonly PosBill[];
  readonly totalCount: number;
  readonly page: number;
  readonly limit: number;
  readonly totalPages: number;
  readonly summary: PosBillSummary;
  readonly fromCache?: boolean;
  readonly syncStatus?: PosSyncStatus;
}

export type PosSyncStatus =
  | 'SYNCED'
  | 'OFFLINE_CACHED'
  | 'PENDING_SYNC'
  | 'UNRESOLVED_PENDING'
  | 'RECONCILING';

export type PosPendingOperationKind =
  | 'pos_create_bill'
  | 'pos_correct_bill'
  | 'pos_delete_bill';

export type PosPendingOperationState =
  | 'pending_offline_sync'
  | 'uncertain_reconciling'
  | 'manual_confirmation_required'
  | 'failed';

export interface PosPendingOperation {
  readonly mutationId: string;
  readonly operation: PosPendingOperationKind;
  readonly billId?: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly state: PosPendingOperationState;
  readonly isFinancialPayment: boolean;
  readonly attempts: number;
  readonly lastError?: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export const POS_PRICING_VERSION = '2026-pos-v1';
export const POS_EXTENSION_INCREMENT_MINUTES = 30;
export const RD_BILL_ID_PREFIX = 'RD-';

export const POS_SETUPS: readonly PosSetup[] = [
  { id: '32-A', code: '32-A', name: '32-A', category: '32_ps4', categoryLabel: '32-inch PS4', platform: 'PS4', maxPlayers: 1, sortOrder: 1 },
  { id: '32-B', code: '32-B', name: '32-B', category: '32_ps4', categoryLabel: '32-inch PS4', platform: 'PS4', maxPlayers: 1, sortOrder: 2 },
  { id: '32-C', code: '32-C', name: '32-C', category: '32_ps4', categoryLabel: '32-inch PS4', platform: 'PS4', maxPlayers: 1, sortOrder: 3 },
  { id: '50-A', code: '50-A', name: '50-A', category: '50_ps5', categoryLabel: '50-inch PS5', platform: 'PS5', maxPlayers: 2, sortOrder: 4 },
  { id: '50-B', code: '50-B', name: '50-B', category: '50_ps5', categoryLabel: '50-inch PS5', platform: 'PS5', maxPlayers: 2, sortOrder: 5 },
  { id: '50-C', code: '50-C', name: '50-C', category: '50_ps4', categoryLabel: '50-inch PS4', platform: 'PS4', maxPlayers: 2, sortOrder: 6 },
  { id: '65-A', code: '65-A', name: '65-A', category: '65_ps5', categoryLabel: '65-inch PS5', platform: 'PS5', maxPlayers: 4, sortOrder: 7 },
  { id: '65-B', code: '65-B', name: '65-B', category: '65_ps5', categoryLabel: '65-inch PS5', platform: 'PS5', maxPlayers: 4, sortOrder: 8 },
  { id: 'Pro-01', code: 'Pro-01', name: 'Pro-01', category: 'pro_pc', categoryLabel: 'Pro PC', platform: 'PC', maxPlayers: 1, sortOrder: 9 },
  { id: 'Pro-02', code: 'Pro-02', name: 'Pro-02', category: 'pro_pc', categoryLabel: 'Pro PC', platform: 'PC', maxPlayers: 1, sortOrder: 10 },
  { id: 'PC-01', code: 'PC-01', name: 'PC-01', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 11 },
  { id: 'PC-02', code: 'PC-02', name: 'PC-02', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 12 },
  { id: 'PC-03', code: 'PC-03', name: 'PC-03', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 13 },
  { id: 'PC-04', code: 'PC-04', name: 'PC-04', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 14 },
  { id: 'PC-05', code: 'PC-05', name: 'PC-05', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 15 },
  { id: 'PC-06', code: 'PC-06', name: 'PC-06', category: 'regular_pc', categoryLabel: 'Regular PC', platform: 'PC', maxPlayers: 1, sortOrder: 16 },
];

export function isTwoHourDurationAllowedForCategory(category: PosSetupCategory): boolean {
  return category === 'regular_pc' || category === 'pro_pc';
}

export function formatStandardDurationLabel(minutes: number): string {
  const safe = Math.max(1, Math.trunc(minutes));
  if (safe === 30) return '30 Minutes';
  if (safe === 60) return '1 Hour';
  if (safe % 60 === 0) {
    const hrs = safe / 60;
    return hrs === 1 ? '1 Hour' : `${hrs} Hours`;
  }
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins} Minutes`;
}

export function buildDefaultDurationOptionsForRule(
  category: PosSetupCategory,
  rates: {
    readonly extensionRate30mInr: number;
    readonly hourlyRateInr: number;
    readonly twoHourRateInr?: number | null;
  },
): PosPricingDurationOption[] {
  const options: PosPricingDurationOption[] = [
    {
      id: 'dur-30m',
      durationMinutes: 30,
      label: '30 Minutes',
      priceInr: rates.extensionRate30mInr,
      isActive: true,
      sortOrder: 1,
    },
    {
      id: 'dur-60m',
      durationMinutes: 60,
      label: '1 Hour',
      priceInr: rates.hourlyRateInr,
      isActive: true,
      sortOrder: 2,
    },
  ];
  if (isTwoHourDurationAllowedForCategory(category)) {
    const twoHourPrice =
      typeof rates.twoHourRateInr === 'number' && Number.isInteger(rates.twoHourRateInr) && rates.twoHourRateInr >= 0
        ? rates.twoHourRateInr
        : rates.hourlyRateInr * 2;
    options.push({
      id: 'dur-120m',
      durationMinutes: 120,
      label: '2 Hours',
      priceInr: twoHourPrice,
      isActive: true,
      sortOrder: 3,
    });
  }
  return options;
}

const BASE_POS_PRICING_RULES: readonly PosPricingRule[] = [
  { id: 'pos-rule-32-ps4-1p', category: '32_ps4', categoryLabel: '32-inch PS4', playerCount: 1, hourlyRateInr: 100, extensionRate30mInr: 50, currency: 'INR' },
  { id: 'pos-rule-50-ps5-1p', category: '50_ps5', categoryLabel: '50-inch PS5', playerCount: 1, hourlyRateInr: 130, extensionRate30mInr: 70, currency: 'INR' },
  { id: 'pos-rule-50-ps5-2p', category: '50_ps5', categoryLabel: '50-inch PS5', playerCount: 2, hourlyRateInr: 220, extensionRate30mInr: 120, currency: 'INR' },
  { id: 'pos-rule-50-ps4-1p', category: '50_ps4', categoryLabel: '50-inch PS4', playerCount: 1, hourlyRateInr: 120, extensionRate30mInr: 60, currency: 'INR' },
  { id: 'pos-rule-50-ps4-2p', category: '50_ps4', categoryLabel: '50-inch PS4', playerCount: 2, hourlyRateInr: 200, extensionRate30mInr: 100, currency: 'INR' },
  { id: 'pos-rule-65-ps5-1p', category: '65_ps5', categoryLabel: '65-inch PS5', playerCount: 1, hourlyRateInr: 200, extensionRate30mInr: 100, currency: 'INR' },
  { id: 'pos-rule-65-ps5-2p', category: '65_ps5', categoryLabel: '65-inch PS5', playerCount: 2, hourlyRateInr: 250, extensionRate30mInr: 130, currency: 'INR' },
  { id: 'pos-rule-65-ps5-3p', category: '65_ps5', categoryLabel: '65-inch PS5', playerCount: 3, hourlyRateInr: 300, extensionRate30mInr: 150, currency: 'INR' },
  { id: 'pos-rule-65-ps5-4p', category: '65_ps5', categoryLabel: '65-inch PS5', playerCount: 4, hourlyRateInr: 400, extensionRate30mInr: 200, currency: 'INR' },
  { id: 'pos-rule-pro-pc-1p', category: 'pro_pc', categoryLabel: 'Pro PC', playerCount: 1, hourlyRateInr: 130, extensionRate30mInr: 70, twoHourRateInr: 260, currency: 'INR' },
  { id: 'pos-rule-regular-pc-1p', category: 'regular_pc', categoryLabel: 'Regular PC', playerCount: 1, hourlyRateInr: 100, extensionRate30mInr: 50, twoHourRateInr: 200, currency: 'INR' },
];

export const POS_PRICING_RULES: readonly PosPricingRule[] = BASE_POS_PRICING_RULES.map((rule) => ({
  ...rule,
  durationOptions: buildDefaultDurationOptionsForRule(rule.category, rule),
}));
