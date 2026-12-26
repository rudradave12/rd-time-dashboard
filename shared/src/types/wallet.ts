import type { PosBill } from './posBilling.js';

export type WalletMemberCardTheme =
  | 'lavender'
  | 'sage'
  | 'soft_rose'
  | 'powder_blue'
  | 'warm_pearl'
  | 'muted_apricot'
  | 'deep_plum'
  | 'soft_mint';

export type WalletStoredStatus = 'ACTIVE' | 'EXPIRED' | 'BLOCKED' | 'ARCHIVED';

export type WalletMemberStatus = 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED' | 'BLOCKED' | 'ARCHIVED';

export type WalletMemberFilterStatus = 'ALL' | WalletMemberStatus;

export type DigitalWalletTab = 'home' | 'search' | 'members' | 'registration' | 'expiry';

export type DigitalWalletSubScreen =
  | 'none'
  | 'profile'
  | 'edit_member'
  | 'reg_initial_numpad'
  | 'add_amount_numpad'
  | 'deduct_amount_numpad'
  | 'member_bills'
  | 'member_transactions';

export type WalletSearchFilterPreset = 'ALL' | 'ACTIVE' | 'EXPIRING_SOON' | 'HIGH_BALANCE';

export type WalletValidityMonths = 1 | 3 | 6 | 12;

export type WalletOpeningPaymentMethod = 'CASH' | 'UPI';

export type WalletTopupPaymentMode = 'CASH' | 'UPI' | 'SPLIT';

export type WalletDeductReason = 'SESSION' | 'POS_BILL' | 'FOOD_ORDER';

export type WalletMemberStatusAction =
  | 'BLOCK'
  | 'RESTORE'
  | 'DEACTIVATE'
  | 'EXPIRE'
  | 'ARCHIVE'
  | 'REPLACE_CARD';

export type WalletTransactionDirection = 'CREDIT' | 'DEBIT';

export type WalletTransactionType =
  | 'TOPUP_CASH'
  | 'TOPUP_UPI'
  | 'TOPUP_SPLIT'
  | 'SESSION_FIXED_DEBIT'
  | 'SESSION_OPEN_DEBIT'
  | 'BOOKING_DEBIT'
  | 'POS_BILL_DEBIT'
  | 'REFUND_CREDIT'
  | 'ADJUSTMENT_CREDIT'
  | 'ADJUSTMENT_DEBIT'
  | 'EXPIRY_FORFEITURE';

export type WalletTransactionStatus = 'COMPLETED' | 'PENDING' | 'FAILED' | 'REVERSED';

export interface WalletMemberPass {
  readonly id: string;
  readonly memberUuid?: string;
  readonly memberCode: string;
  readonly cardLast4: string;
  readonly customerId?: string | null;
  readonly sharedPhoneCardCount?: number;
  readonly fullName: string;
  readonly phone: string | null;
  readonly email?: string | null;
  readonly gamerUsername?: string | null;
  readonly avatarUrl: string | null;
  readonly cardTheme: WalletMemberCardTheme;
  readonly status: WalletMemberStatus;
  readonly storedStatus?: WalletStoredStatus;
  readonly balanceInr: number;
  readonly activatedAtIso?: string | null;
  readonly expiresAtIso: string | null;
  readonly expiredAtIso?: string | null;
  readonly expiredLockedAmountInr?: number;
  readonly expiredLockedAtIso?: string | null;
  readonly graceEndsAtIso?: string | null;
  readonly inGracePeriod?: boolean;
  readonly isArchived?: boolean;
  readonly isActiveWallet: boolean;
  readonly updatedAtIso: string;
}

export interface WalletCustomerMatchSummary {
  readonly customerId: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly cardCount: number;
}

export interface WalletPhoneLookupResult {
  readonly phone: string;
  readonly matchingCardsCount: number;
  readonly customers: readonly WalletCustomerMatchSummary[];
  readonly cards: readonly WalletMemberPass[];
}

export interface WalletTransactionRecord {
  readonly id: string;
  readonly memberId: string;
  readonly memberName: string;
  readonly memberCode: string;
  readonly memberAvatarUrl: string | null;
  readonly direction: WalletTransactionDirection;
  readonly txType: WalletTransactionType;
  readonly txLabel: string;
  readonly status: WalletTransactionStatus;
  readonly amountInr: number;
  readonly previousBalanceInr?: number | null;
  readonly balanceAfterInr: number | null;
  readonly paymentMethod?: string | null;
  readonly referenceType: string | null;
  readonly referenceId: string | null;
  readonly referenceLabel: string | null;
  readonly occurredAtIso: string;
}

export interface WalletMemberAuditEntry {
  readonly id: string;
  readonly actionType:
    | 'MEMBER_CREATED'
    | 'MEMBER_REACTIVATED'
    | 'MEMBER_STATUS_CHANGED'
    | 'MEMBER_AVATAR_UPDATED'
    | 'MEMBER_PROFILE_UPDATED'
    | 'CARD_REPLACED'
    | 'MEMBERSHIP_EXPIRED'
    | 'BALANCE_EXPIRED_LOCKED'
    | 'WALLET_TOPUP'
    | 'WALLET_DEDUCTION'
    | 'IDEMPOTENT_REPLAY';
  readonly validityMonths?: number | null;
  readonly previousStatus?: WalletStoredStatus | null;
  readonly newStatus?: WalletStoredStatus | null;
  readonly previousExpiresAtIso?: string | null;
  readonly newExpiresAtIso?: string | null;
  readonly reason?: string | null;
  readonly createdAtIso: string;
}

export interface WalletMemberLinkedActivity {
  readonly posBillsCount: number;
  readonly sessionsCount: number;
  readonly bookingsCount: number;
  readonly gameMinutesTotal?: number;
  readonly todayGameMinutes?: number;
  readonly lastStationLabel?: string | null;
  readonly foodOrdersCount?: number;
  readonly foodSpentInr?: number;
}

export interface WalletMemberProfileResponse {
  readonly member: WalletMemberPass;
  readonly transactions: readonly WalletTransactionRecord[];
  readonly audits: readonly WalletMemberAuditEntry[];
  readonly bills?: readonly PosBill[];
  readonly linkedActivity: WalletMemberLinkedActivity;
}

export interface WalletSettingsConfig {
  readonly autoRenewalAlertsEnabled: boolean;
  readonly expiryReminderDays: number;
  readonly defaultValidityMonths: WalletValidityMonths;
  readonly showTxSourceBadge: boolean;
  readonly topupBonusConfigured: boolean;
  readonly topupBonusPercent: number;
  readonly topupBonusMinInr: number | null;
  readonly updatedAtIso: string | null;
}

export interface WalletPoolSummary {
  readonly totalWalletPoolInr: number;
  readonly currency: 'INR';
  readonly eligibleMemberWalletCount: number;
  readonly registeredMemberCount: number;
  readonly activeMemberCount: number;
  readonly expiringSoonMemberCount: number;
  readonly expiredMemberCount: number;
  readonly blockedMemberCount: number;
  readonly archivedMemberCount?: number;
}

export interface DigitalWalletHomeOverviewResponse {
  readonly pool: WalletPoolSummary;
  readonly members: readonly WalletMemberPass[];
  readonly totalMembersInFeed: number;
  readonly recentTransactions: readonly WalletTransactionRecord[];
  readonly settings: WalletSettingsConfig;
  readonly canEditSettings: boolean;
}

export interface WalletMembersListCounts {
  readonly all: number;
  readonly active: number;
  readonly expiringSoon: number;
  readonly expired: number;
  readonly blocked: number;
  readonly archived?: number;
}

export interface WalletMembersListResponse {
  readonly members: readonly WalletMemberPass[];
  readonly totalCount: number;
  readonly counts: WalletMembersListCounts;
}

export interface WalletExpiryQueueResponse {
  readonly items: readonly WalletMemberPass[];
  readonly renewedItems?: readonly WalletMemberPass[];
  readonly archivedItems?: readonly WalletMemberPass[];
  readonly totalCount: number;
  readonly expiringSoonCount: number;
  readonly expiredCount: number;
  readonly todayCount?: number;
  readonly next7dCount?: number;
  readonly blockedCount?: number;
  readonly archivedCount?: number;
  readonly renewedCount?: number;
}

export interface RegisterWalletMemberInput {
  readonly fullName: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly gamerUsername?: string | null;
  readonly avatarUrl?: string | null;
  readonly validityMonths: WalletValidityMonths;
  readonly openingBalanceInr?: number;
  readonly openingPaymentMethod?: WalletOpeningPaymentMethod;
  readonly customerId?: string | null;
  readonly createSeparateCustomer?: boolean;
  readonly idempotencyKey?: string;
}

export interface WalletMemberMutationResult {
  readonly member: WalletMemberPass;
  readonly idempotentReplay: boolean;
}

export interface TopupWalletMemberInput {
  readonly memberId: string;
  readonly amountInr: number;
  readonly paymentMethod: WalletTopupPaymentMode;
  readonly paymentReference?: string | null;
  readonly cashAmountInr?: number;
  readonly upiAmountInr?: number;
  readonly idempotencyKey?: string;
  readonly notes?: string | null;
}

export interface WalletTopupMutationResult {
  readonly member: WalletMemberPass;
  readonly transaction: WalletTransactionRecord | null;
  readonly idempotentReplay: boolean;
  readonly transactionId?: string | null;
  readonly previousBalanceInr?: number | null;
  readonly amountInr?: number | null;
  readonly paymentMethod?: string | null;
  readonly paymentReference?: string | null;
  readonly createdAtIso?: string | null;
}

export interface DeductWalletMemberInput {
  readonly memberId: string;
  readonly amountInr: number;
  readonly reason: WalletDeductReason;
  readonly billTotalInr?: number;
  readonly idempotencyKey?: string;
  readonly notes?: string | null;
}

export interface WalletDeductMutationResult {
  readonly member: WalletMemberPass;
  readonly transaction: WalletTransactionRecord | null;
  readonly idempotentReplay: boolean;
}

export interface UpdateWalletMemberProfileInput {
  readonly memberId: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email?: string | null;
  readonly gamerUsername?: string | null;
  readonly avatarUrl?: string | null;
}

export interface UpdateWalletMemberStatusInput {
  readonly memberId: string;
  readonly action: WalletMemberStatusAction;
  readonly reason?: string | null;
}

export interface ReactivateWalletMemberInput {
  readonly memberId: string;
  readonly validityMonths: WalletValidityMonths;
  readonly idempotencyKey?: string;
  readonly reason?: string | null;
}

export interface UpdateWalletMemberAvatarInput {
  readonly memberId: string;
  readonly avatarUrl: string | null;
}
