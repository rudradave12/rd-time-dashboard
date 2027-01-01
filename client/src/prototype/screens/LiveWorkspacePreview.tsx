import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Plus, Sparkles } from 'lucide-react';
import {
  INITIAL_STATIONS,
  POS_SETUPS,
  getPublicSetupName,
  type ArchiveFoodCategoryInput,
  type ArchiveFoodItemInput,
  type BookingRecord,
  type ConsolidatedSessionFoodSummary,
  type DashboardSummary,
  type DigitalWalletHomeOverviewResponse,
  type DigitalWalletTab,
  type FoodMenuCatalogResponse,
  type GameSession,
  type HistoryRecord,
  type PosBill,
  type PosBillCreateInput,
  type PosBillHistoryFilter,
  type PosBillPayment,
  type PosFinancialsFilter,
  type PosFinancialsReport,
  type PosFoodCategoryRecord,
  type PosFoodItem,
  type PosPricingMatrixResponse,
  type DeductWalletMemberInput,
  type PosSetupCategory,
  type ReactivateWalletMemberInput,
  type RegisterWalletMemberInput,
  type SaveFoodCategoryInput,
  type SaveFoodItemInput,
  type SessionBill,
  type TopupWalletMemberInput,
  type UpdateWalletMemberAvatarInput,
  type UpdateWalletMemberProfileInput,
  type UpdateWalletMemberStatusInput,
  type WalletDeductMutationResult,
  type WalletMemberMutationResult,
  type WalletMemberPass,
  type WalletMemberProfileResponse,
  type WalletStoredStatus,
  type WalletTopupMutationResult,
  type WalletTransactionRecord,
} from '@rd-dashboard/shared';
import { MainLayout } from '../../components/layout/MainLayout.tsx';
import { DashboardView } from '../../components/views/DashboardView.tsx';
import { ActiveSessionsView } from '../../components/views/ActiveSessionsView.tsx';
import { SessionDetailView } from '../../components/views/SessionDetailView.tsx';
import { SettingsView } from '../../components/views/SettingsView.tsx';
import { HardwareSettingsView } from '../../components/views/HardwareSettingsView.tsx';
import { ProfileView } from '../../components/views/ProfileView.tsx';
import { ProfileEditView } from '../../components/views/ProfileEditView.tsx';
import {
  AboutRdView,
  DeviceLinksSyncView,
  GamingSetupsManageView,
  HelpSupportView,
  NotificationsSettingsView,
  PaymentMethodsView,
  PreferencesSettingsView,
  SecuritySettingsView,
} from '../../components/views/SettingsSubPages.tsx';
import {
  AnalyticsDashboardCanvas,
  type AnalyticsPeriod,
} from '../../components/views/AnalyticsView.tsx';
import { HistoryView } from '../../components/views/HistoryView.tsx';
import { HistorySessionDetailView } from '../../components/views/HistorySessionDetailView.tsx';
import { HistoryFoodOrdersView } from '../../components/views/HistoryFoodOrdersView.tsx';
import { HistoryFoodOrderDetailView } from '../../components/views/HistoryFoodOrderDetailView.tsx';
import { PosFinancialsView } from '../../components/pos/PosFinancialsView.tsx';
import { PosFoodRevenueView } from '../../components/pos/PosFoodRevenueView.tsx';
import { PosSetupRevenueView } from '../../components/pos/PosSetupRevenueView.tsx';
import { PosFinancialExportsView } from '../../components/pos/PosFinancialExportsView.tsx';
import { PosBillBuilder } from '../../components/pos/PosBillBuilder.tsx';
import { PosHistoryTable } from '../../components/pos/PosHistoryTable.tsx';
import { PosHomeView } from '../../components/pos/PosHomeView.tsx';
import { PosTodaysCollectionView } from '../../components/pos/PosTodaysCollectionView.tsx';
import { PosBillDetailView } from '../../components/pos/PosBillDetailView.tsx';
import { PosBillDeleteModal } from '../../components/pos/PosBillDeleteModal.tsx';
import {
  PosFoodCartView,
  PosFoodCatalogueView,
  PosFoodCheckoutView,
} from '../../components/pos/PosFoodOrderingFlow.tsx';
import { calculatePosBillPricing } from '../../utils/posPricing.ts';
import { mergeLiveRatesIntoPosMatrix } from '../../utils/gamingRatesModel.ts';
import { useLiveGamingRates } from '../../services/gamingRatesStore.ts';
import {
  FoodMenuManagementView,
  type FoodMenuManagementPreviewData,
} from '../../components/views/FoodMenuManagementView.tsx';
import { getIstDateIsoFromMs } from '../../utils/posAllBillsModel.ts';
import { BookingsView } from '../../components/views/BookingsView.tsx';
import { BookingDetailView } from '../../components/views/BookingDetailView.tsx';
import { NewBookingView } from '../../components/views/NewBookingView.tsx';
import { NewSessionView } from '../../components/views/NewSessionView.tsx';
import { LiveAvailabilityView } from '../../components/views/LiveAvailabilityView.tsx';
import { OperationsBoardView } from '../../components/views/OperationsBoardView.tsx';
import type { OperationsBookingPrefill } from '../../utils/operationsBoardModel.ts';
import { computeBusinessAnalytics } from '../../utils/analyticsMetrics.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { shouldHideGlobalNavInPos } from '../../utils/posSelectionModel.ts';
import type { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import type { PreviewFoodCatalogData } from '../../hooks/useBookingFoodCatalogWithPrices.ts';
import type { FoodCartQuantities } from '../../utils/foodCatalogModel.ts';
import {
  hydrateFoodItemsWithMedia,
  saveFoodItemMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import { ExtendModal } from '../../components/session/ExtendModal.tsx';
import { PlayerChangeModal } from '../../components/session/PlayerChangeModal.tsx';
import { EditStartTimeModal } from '../../components/session/EditStartTimeModal.tsx';
import { EndConfirmModal } from '../../components/session/EndConfirmModal.tsx';
import { TransferModal } from '../../components/session/TransferModal.tsx';
import { SessionCompletionToast } from '../../components/session/SessionCompletionToast.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from '../../utils/sessionCompletionToast.ts';
import { applyPureSessionGroupTransfer } from '../../utils/transferSplitEngine.ts';
import {
  calculateAuthoritativePlayedSeconds,
  formatSessionPlayedDuration,
} from '../../utils/sessionBilling.ts';
import { DigitalWalletHomeView } from '../../components/views/DigitalWalletHomeView.tsx';
import type { DigitalWalletPreviewAdapter } from '../../hooks/useDigitalWalletHome.ts';
import {
  assignNextMemberCardTheme,
  computeIstCalendarExpiryPreviewIso,
  computeTwoCalendarMonthGraceMeta,
  deriveEffectiveMemberStatus,
  validateMemberRegistrationDraft,
} from '../../utils/digitalWalletModel.ts';
import { cryptoRandomIntInclusive } from '../../utils/cryptoRandom.ts';

function buildPreviewDigitalWalletOverview(baseNowMs: number): DigitalWalletHomeOverviewResponse {
  const m1 = new Date(baseNowMs - 15 * 60_000).toISOString();
  const m2 = new Date(baseNowMs - 55 * 60_000).toISOString();
  const m3 = new Date(baseNowMs - 3 * 3600_000).toISOString();
  const m4 = new Date(baseNowMs - 8 * 3600_000).toISOString();
  const m5 = new Date(baseNowMs - 14 * 3600_000).toISOString();
  const m6 = new Date(baseNowMs - 20 * 3600_000).toISOString();
  const m7 = new Date(baseNowMs - 26 * 3600_000).toISOString();
  const m8 = new Date(baseNowMs - 34 * 3600_000).toISOString();
  const expiringSoonIso = new Date(baseNowMs + 3 * 24 * 3600_000).toISOString();
  const recentExpiredIso = new Date(baseNowMs - 12 * 24 * 3600_000).toISOString();
  const recentGraceMeta = computeTwoCalendarMonthGraceMeta(recentExpiredIso, 'EXPIRED', baseNowMs);
  const archivedExpiredIso = new Date(baseNowMs - 75 * 24 * 3600_000).toISOString();
  const archivedGraceMeta = computeTwoCalendarMonthGraceMeta(archivedExpiredIso, 'ARCHIVED', baseNowMs);

  return {
    pool: {
      totalWalletPoolInr: 17970,
      currency: 'INR',
      eligibleMemberWalletCount: 9,
      registeredMemberCount: 10,
      activeMemberCount: 8,
      expiringSoonMemberCount: 1,
      expiredMemberCount: 1,
      blockedMemberCount: 0,
      archivedMemberCount: 1,
    },
    members: [
      {
        id: 'pw-mem-1',
        customerId: 'cust-aarav-family',
        sharedPhoneCardCount: 2,
        memberCode: 'RD-000001',
        cardLast4: '0001',
        fullName: 'Aarav Sharma',
        phone: '9876543210',
        email: 'aarav@rdlounge.in',
        gamerUsername: 'AaravACE',
        avatarUrl: '/assets/avatars/meta-horizon.jpg',
        cardTheme: 'lavender',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 2450,
        activatedAtIso: '2026-09-01T06:30:00.000Z',
        expiresAtIso: '2027-08-31T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m1,
      },
      {
        id: 'pw-mem-9',
        customerId: 'cust-aarav-family',
        sharedPhoneCardCount: 2,
        memberCode: 'RD-000009',
        cardLast4: '0009',
        fullName: 'Aarya Sharma',
        phone: '9876543210',
        email: 'aarya@rdlounge.in',
        gamerUsername: 'AaryaGG',
        avatarUrl: '/assets/avatars/meta-hoodie.jpg',
        cardTheme: 'soft_mint',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 850,
        activatedAtIso: '2026-10-15T06:30:00.000Z',
        expiresAtIso: '2027-10-14T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m1,
      },
      {
        id: 'pw-mem-2',
        customerId: 'cust-vikram',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000002',
        cardLast4: '0002',
        fullName: 'Vikram Rao',
        phone: '9822011223',
        gamerUsername: 'VikramPS5',
        avatarUrl: '/assets/avatars/ps-pulse.jpg',
        cardTheme: 'sage',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 1850,
        activatedAtIso: '2026-12-01T06:30:00.000Z',
        expiresAtIso: '2027-11-30T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m2,
      },
      {
        id: 'pw-mem-3',
        customerId: 'cust-neha',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000003',
        cardLast4: '0003',
        fullName: 'Neha Kulkarni',
        phone: '9890445566',
        avatarUrl: '/assets/avatars/ps-valkyrie.jpg',
        cardTheme: 'soft_rose',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 1320,
        activatedAtIso: '2026-06-01T06:30:00.000Z',
        expiresAtIso: '2027-05-31T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m3,
      },
      {
        id: 'pw-mem-4',
        customerId: 'cust-rohan',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000004',
        cardLast4: '0004',
        fullName: 'Rohan Mehta',
        phone: '9811122233',
        avatarUrl: '/assets/avatars/xbox-striker.jpg',
        cardTheme: 'powder_blue',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 3100,
        activatedAtIso: '2026-10-01T06:30:00.000Z',
        expiresAtIso: '2027-09-30T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m4,
      },
      {
        id: 'pw-mem-5',
        customerId: 'cust-kabir',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000005',
        cardLast4: '0005',
        fullName: 'Kabir Patel',
        phone: '9833019900',
        avatarUrl: '/assets/avatars/xbox-ranger.jpg',
        cardTheme: 'warm_pearl',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 1580,
        activatedAtIso: '2026-05-01T06:30:00.000Z',
        expiresAtIso: '2027-04-30T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m5,
      },
      {
        id: 'pw-mem-6',
        customerId: 'cust-simran',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000006',
        cardLast4: '0006',
        fullName: 'Simran Kaur',
        phone: '9844028811',
        gamerUsername: 'SimranGG',
        avatarUrl: '/assets/avatars/crimson-ace.jpg',
        cardTheme: 'muted_apricot',
        status: 'EXPIRING_SOON',
        storedStatus: 'ACTIVE',
        balanceInr: 2240,
        activatedAtIso: '2025-12-26T06:30:00.000Z',
        expiresAtIso: expiringSoonIso,
        isActiveWallet: true,
        updatedAtIso: m6,
      },
      {
        id: 'pw-mem-7',
        customerId: 'cust-ananya',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000007',
        cardLast4: '0007',
        fullName: 'Ananya Iyer',
        phone: '9855037722',
        avatarUrl: '/assets/avatars/fluent-pro.jpg',
        cardTheme: 'deep_plum',
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: 3900,
        activatedAtIso: '2027-01-01T06:30:00.000Z',
        expiresAtIso: '2027-12-31T18:29:59.000Z',
        isActiveWallet: true,
        updatedAtIso: m7,
      },
      {
        id: 'pw-mem-8',
        customerId: 'cust-karan',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000008',
        cardLast4: '0008',
        fullName: 'Karan Verma',
        phone: '9871122334',
        gamerUsername: 'KaranV8',
        avatarUrl: '/assets/avatars/pixel-spark.jpg',
        cardTheme: 'lavender',
        status: 'EXPIRED',
        storedStatus: 'EXPIRED',
        balanceInr: 680,
        activatedAtIso: '2025-12-01T06:30:00.000Z',
        expiresAtIso: recentExpiredIso,
        graceEndsAtIso: recentGraceMeta.graceEndsAtIso,
        inGracePeriod: true,
        isArchived: false,
        isActiveWallet: true,
        updatedAtIso: m8,
      },
      {
        id: 'pw-mem-10',
        customerId: 'cust-devansh',
        sharedPhoneCardCount: 1,
        memberCode: 'RD-000010',
        cardLast4: '0010',
        fullName: 'Devansh Kulkarni',
        phone: '9822044556',
        gamerUsername: 'DevanshK',
        avatarUrl: '/assets/avatars/xbox-ranger.jpg',
        cardTheme: 'sage',
        status: 'ARCHIVED',
        storedStatus: 'ARCHIVED',
        balanceInr: 450,
        activatedAtIso: '2025-09-01T06:30:00.000Z',
        expiresAtIso: archivedExpiredIso,
        graceEndsAtIso: archivedGraceMeta.graceEndsAtIso,
        inGracePeriod: false,
        isArchived: true,
        isActiveWallet: true,
        updatedAtIso: m8,
      },
    ],
    totalMembersInFeed: 10,
    recentTransactions: [
      {
        id: 'pw-tx-1',
        memberId: 'pw-mem-1',
        memberName: 'Aarav Sharma',
        memberCode: 'RD-101',
        memberAvatarUrl: null,
        direction: 'CREDIT',
        txType: 'TOPUP_UPI',
        txLabel: 'UPI Top-Up',
        status: 'COMPLETED',
        amountInr: 1000,
        balanceAfterInr: 2450,
        referenceType: 'WALLET_TOPUP',
        referenceId: 'topup-101',
        referenceLabel: 'UPI Top-Up',
        occurredAtIso: m1,
      },
      {
        id: 'pw-tx-2',
        memberId: 'pw-mem-2',
        memberName: 'Vikram Rao',
        memberCode: 'RD-102',
        memberAvatarUrl: null,
        direction: 'DEBIT',
        txType: 'SESSION_FIXED_DEBIT',
        txLabel: '50" PS5 Session',
        status: 'COMPLETED',
        amountInr: 320,
        balanceAfterInr: 1850,
        referenceType: 'SESSION',
        referenceId: 'sess-204',
        referenceLabel: '50" PS5 Session',
        occurredAtIso: m2,
      },
      {
        id: 'pw-tx-3',
        memberId: 'pw-mem-3',
        memberName: 'Neha Kulkarni',
        memberCode: 'RD-103',
        memberAvatarUrl: null,
        direction: 'DEBIT',
        txType: 'POS_BILL_DEBIT',
        txLabel: 'POS Counter',
        status: 'COMPLETED',
        amountInr: 280,
        balanceAfterInr: 1320,
        referenceType: 'POS_BILL',
        referenceId: 'RD-00105',
        referenceLabel: 'POS Counter',
        occurredAtIso: m3,
      },
      {
        id: 'pw-tx-4',
        memberId: 'pw-mem-1',
        memberName: 'Aarav Sharma',
        memberCode: 'RD-101',
        memberAvatarUrl: null,
        direction: 'CREDIT',
        txType: 'REFUND_CREDIT',
        txLabel: 'Slot Adjustment Refund',
        status: 'COMPLETED',
        amountInr: 150,
        balanceAfterInr: 1450,
        referenceType: 'REFUND',
        referenceId: 'ref-44',
        referenceLabel: 'Slot Adjustment Refund',
        occurredAtIso: m4,
      },
    ],
    settings: {
      autoRenewalAlertsEnabled: true,
      expiryReminderDays: 7,
      defaultValidityMonths: 12,
      showTxSourceBadge: true,
      topupBonusConfigured: false,
      topupBonusPercent: 0,
      topupBonusMinInr: null,
      updatedAtIso: m1,
    },
    canEditSettings: true,
  };
}

function buildPreviewSessions(baseNowMs: number): GameSession[] {
  const startA = new Date(baseNowMs - 34 * 60 * 1000).toISOString();
  const endA = new Date(baseNowMs + 26 * 60 * 1000).toISOString();
  const startB = new Date(baseNowMs - 52 * 60 * 1000).toISOString();
  const endB = new Date(baseNowMs + 8 * 60 * 1000).toISOString();
  const startC = new Date(baseNowMs - 41 * 60 * 1000).toISOString();
  const startD = new Date(baseNowMs - 65 * 60 * 1000).toISOString();
  const endD = new Date(baseNowMs - 4 * 60 * 1000).toISOString();

  return [
    {
      id: 'preview-sess-1',
      stationId: '50-ps5-a',
      stationName: '50 A PS5',
      stationLabel: '50 A PS5',
      setupTypeId: '50_ps5',
      setupTitle: '50" PS5',
      platform: 'PS5',
      stationCategory: '50_ps5',
      customerName: 'Aarav Sharma',
      customerPhone: '9876543210',
      playerCount: 2,
      initialPlayerCount: 2,
      durationMinutes: 60,
      plannedDurationMinutes: 60,
      mode: 'FIXED',
      status: 'active',
      isPaused: false,
      startTime: startA,
      actualStartTime: startA,
      endTime: endA,
      currentEndTime: endA,
      totalPauseSeconds: 0,
      tokenDisplay: 'T-014',
      foodOrders: [
        {
          id: 'fo-1',
          sessionId: 'preview-sess-1',
          foodItemId: 'cold-coffee',
          foodName: 'Cold Coffee',
          category: 'beverages',
          categoryLabel: 'Beverages',
          quantity: 2,
          unitPriceInr: 90,
          lineTotalInr: 180,
          source: 'SESSION',
          createdAt: startA,
          updatedAt: startA,
        },
      ],
      billingDraft: {
        gameChargeInr: 300,
        draftVersion: 1,
      },
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      createdAt: startA,
      updatedAt: startA,
    } as unknown as GameSession,
    {
      id: 'preview-sess-2',
      stationId: '65-ps5-a',
      stationName: '65 A PS5',
      stationLabel: '65 A PS5',
      setupTypeId: '65_ps5',
      setupTitle: '65" PS5',
      platform: 'PS5',
      stationCategory: '65_ps5',
      customerName: 'Rohan Patel',
      customerPhone: '9822011223',
      playerCount: 4,
      initialPlayerCount: 4,
      durationMinutes: 60,
      plannedDurationMinutes: 60,
      mode: 'FIXED',
      status: 'active',
      isPaused: false,
      startTime: startB,
      actualStartTime: startB,
      endTime: endB,
      currentEndTime: endB,
      totalPauseSeconds: 0,
      tokenDisplay: 'T-015',
      foodOrders: [],
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      createdAt: startB,
      updatedAt: startB,
    } as unknown as GameSession,
    {
      id: 'preview-sess-3',
      stationId: 'pc-01',
      stationName: 'PRO PC 01',
      stationLabel: 'PRO PC 01',
      setupTypeId: 'pc',
      setupTitle: 'PC Arena',
      platform: 'PC',
      stationCategory: 'pc',
      customerName: 'Kabir Verma',
      playerCount: 1,
      initialPlayerCount: 1,
      durationMinutes: 60,
      plannedDurationMinutes: 60,
      mode: 'OPEN_TIMER',
      status: 'active',
      isPaused: false,
      startTime: startC,
      actualStartTime: startC,
      endTime: startC,
      currentEndTime: startC,
      totalPauseSeconds: 0,
      tokenDisplay: 'T-016',
      foodOrders: [],
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      createdAt: startC,
      updatedAt: startC,
    } as unknown as GameSession,
    {
      id: 'preview-sess-4',
      stationId: '32-ps4-a',
      stationName: '32 A PS4',
      stationLabel: '32 A PS4',
      setupTypeId: '32_ps4',
      setupTitle: '32" PS4',
      platform: 'PS4',
      stationCategory: '32_ps4',
      customerName: 'Siddharth Nair',
      playerCount: 1,
      initialPlayerCount: 1,
      durationMinutes: 60,
      plannedDurationMinutes: 60,
      mode: 'FIXED',
      status: 'active',
      isPaused: false,
      startTime: startD,
      actualStartTime: startD,
      endTime: endD,
      currentEndTime: endD,
      totalPauseSeconds: 0,
      tokenDisplay: 'T-012',
      foodOrders: [],
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      createdAt: startD,
      updatedAt: startD,
    } as unknown as GameSession,
  ];
}

const INITIAL_PREVIEW_FOOD_CATEGORIES: PosFoodCategoryRecord[] = [
  { id: 'cat-snacks', name: 'Snacks', sortOrder: 1, isActive: true },
  { id: 'cat-beverages', name: 'Beverages', sortOrder: 2, isActive: true },
  { id: 'cat-combos', name: 'Combos', sortOrder: 3, isActive: true },
  { id: 'cat-addons', name: 'Add-ons', sortOrder: 4, isActive: true },
];

const INITIAL_PREVIEW_FOOD_ITEMS: PosFoodItem[] = [
  {
    id: 'cold-coffee',
    code: 'BEV-01',
    name: 'Cold Coffee',
    description: 'Rich café-style iced coffee blended with chilled milk and cocoa.',
    categoryId: 'cat-beverages',
    categoryName: 'Beverages',
    categorySortOrder: 2,
    categoryIsActive: true,
    category: 'cat-beverages',
    categoryLabel: 'Beverages',
    itemType: 'FOOD',
    priceInr: 110,
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'peri-fries',
    code: 'SNK-01',
    name: 'Peri Peri Fries',
    description: 'Crispy golden fries tossed in smoky peri-peri lounge spice.',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 140,
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 'cheese-maggi',
    code: 'SNK-02',
    name: 'Cheese Maggi',
    description: 'Hot masala noodles topped with melted cheddar and herbs.',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 90,
    sortOrder: 3,
    isActive: true,
  },
  {
    id: 'red-bull',
    code: 'BEV-02',
    name: 'Red Bull Energy',
    description: 'Chilled 250ml energy drink for long ranked gaming sessions.',
    categoryId: 'cat-beverages',
    categoryName: 'Beverages',
    categorySortOrder: 2,
    categoryIsActive: true,
    category: 'cat-beverages',
    categoryLabel: 'Beverages',
    itemType: 'FOOD',
    priceInr: 135,
    sortOrder: 4,
    isActive: true,
  },
  {
    id: 'gamer-combo',
    code: 'CMB-01',
    name: 'Gamer Burger Combo',
    description: 'Crispy veg burger paired with seasoned fries and chilled soda.',
    categoryId: 'cat-combos',
    categoryName: 'Combos',
    categorySortOrder: 3,
    categoryIsActive: true,
    category: 'cat-combos',
    categoryLabel: 'Combos',
    itemType: 'FOOD',
    priceInr: 220,
    sortOrder: 5,
    isActive: true,
  },
  {
    id: 'masala-khichiya',
    code: 'SNK-03',
    name: 'Masala Khichiya',
    description: 'Crispy roasted rice papad topped with tangy masala, butter and sev.',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 70,
    sortOrder: 4,
    isActive: true,
  },
  {
    id: 'cheese-chilli-toast',
    code: 'SNK-04',
    name: 'Cheese Chilli Toast',
    description: 'Toasted lounge bread loaded with melted cheddar, green chillies and herbs.',
    categoryId: 'cat-snacks',
    categoryName: 'Snacks',
    categorySortOrder: 1,
    categoryIsActive: true,
    category: 'cat-snacks',
    categoryLabel: 'Snacks',
    itemType: 'FOOD',
    priceInr: 120,
    sortOrder: 5,
    isActive: true,
  },
  {
    id: 'strawberry-shake',
    code: 'BEV-03',
    name: 'Strawberry Milkshake',
    description: 'Thick chilled strawberry milkshake finished with cream.',
    categoryId: 'cat-beverages',
    categoryName: 'Beverages',
    categorySortOrder: 2,
    categoryIsActive: true,
    category: 'cat-beverages',
    categoryLabel: 'Beverages',
    itemType: 'FOOD',
    priceInr: 130,
    sortOrder: 6,
    isActive: true,
  },
  {
    id: 'extra-dip',
    code: 'ADD-01',
    name: 'Cheesy Dip Add-on',
    description: 'Creamy warm jalapeño cheese dip served on the side.',
    categoryId: 'cat-addons',
    categoryName: 'Add-ons',
    categorySortOrder: 4,
    categoryIsActive: true,
    category: 'cat-addons',
    categoryLabel: 'Add-ons',
    itemType: 'ADD_ON',
    priceInr: 35,
    sortOrder: 7,
    isActive: true,
  },
];

function buildPreviewBookings(baseNowMs: number): BookingRecord[] {
  const b1Start = new Date(baseNowMs + 25 * 60 * 1000).toISOString();
  const b1End = new Date(baseNowMs + 145 * 60 * 1000).toISOString();
  const b2Start = new Date(baseNowMs + 75 * 60 * 1000).toISOString();
  const b2End = new Date(baseNowMs + 165 * 60 * 1000).toISOString();
  const b3Start = new Date(baseNowMs - 34 * 60 * 1000).toISOString();
  const b3End = new Date(baseNowMs + 26 * 60 * 1000).toISOString();
  const b4Start = new Date(baseNowMs - 180 * 60 * 1000).toISOString();
  const b4End = new Date(baseNowMs - 120 * 60 * 1000).toISOString();
  const todayStr = new Date(baseNowMs + 330 * 60 * 1000).toISOString().slice(0, 10);

  return [
    {
      id: 'preview-bk-1',
      stationId: '65-ps5-b',
      stationName: '65 B PS5',
      stationLabel: 'B',
      setupTypeId: 'tv65_ps5',
      setupTitle: '65" TV · PS5',
      platform: 'PS5',
      customerName: 'Meera Joshi',
      customerPhone: '9811122233',
      playerCount: 4,
      durationMinutes: 120,
      scheduledDate: todayStr,
      scheduledStartTime: b1Start,
      scheduledEndTime: b1End,
      status: 'READY',
      tokenDisplay: 'B-008',
      paymentStatus: 'PAID',
      paidAmountInr: 400,
      foodItems: [
        { itemId: 'cold-coffee', name: 'Cold Coffee', quantity: 2, categoryName: 'Beverages' },
        { itemId: 'peri-fries', name: 'Peri Peri Fries', quantity: 1, categoryName: 'Snacks' },
      ],
      createdAt: new Date(baseNowMs - 120 * 60 * 1000).toISOString(),
      updatedAt: new Date(baseNowMs - 40 * 60 * 1000).toISOString(),
    } as BookingRecord,
    {
      id: 'preview-bk-2',
      stationId: '50-ps5-b',
      stationName: '50 B PS5',
      stationLabel: 'B',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50" TV · PS5',
      platform: 'PS5',
      customerName: 'Devansh Kulkarni',
      customerPhone: '9822044556',
      playerCount: 2,
      durationMinutes: 90,
      scheduledDate: todayStr,
      scheduledStartTime: b2Start,
      scheduledEndTime: b2End,
      status: 'SCHEDULED',
      tokenDisplay: 'B-009',
      paymentStatus: 'UNPAID',
      paidAmountInr: null,
      foodItems: [
        { itemId: 'gamer-combo', name: 'Gamer Burger Combo', quantity: 1, categoryName: 'Combos' },
      ],
      createdAt: new Date(baseNowMs - 90 * 60 * 1000).toISOString(),
      updatedAt: new Date(baseNowMs - 90 * 60 * 1000).toISOString(),
    } as BookingRecord,
    {
      id: 'preview-bk-3',
      stationId: '50-ps5-a',
      stationName: '50 A PS5',
      stationLabel: 'A',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50" TV · PS5',
      platform: 'PS5',
      customerName: 'Aarav Sharma',
      customerPhone: '9876543210',
      playerCount: 2,
      durationMinutes: 60,
      scheduledDate: todayStr,
      scheduledStartTime: b3Start,
      scheduledEndTime: b3End,
      actualStartTime: b3Start,
      sessionId: 'preview-sess-1',
      status: 'ACTIVE',
      tokenDisplay: 'B-007',
      paymentStatus: 'PAID',
      paidAmountInr: 220,
      foodItems: [],
      createdAt: new Date(baseNowMs - 150 * 60 * 1000).toISOString(),
      updatedAt: b3Start,
    } as BookingRecord,
    {
      id: 'preview-bk-4',
      stationId: 'pc-02',
      stationName: 'PRO PC 02',
      stationLabel: '02',
      setupTypeId: 'pc_pro',
      setupTitle: 'Computer · PRO',
      platform: 'PC',
      customerName: 'Rhea Kapoor',
      customerPhone: '9899001122',
      playerCount: 1,
      durationMinutes: 60,
      scheduledDate: todayStr,
      scheduledStartTime: b4Start,
      scheduledEndTime: b4End,
      actualStartTime: b4Start,
      status: 'COMPLETED',
      tokenDisplay: 'B-006',
      paymentStatus: 'PAID',
      paidAmountInr: 120,
      foodItems: [],
      createdAt: new Date(baseNowMs - 240 * 60 * 1000).toISOString(),
      updatedAt: b4End,
    } as BookingRecord,
  ];
}

const PREVIEW_HISTORY: HistoryRecord[] = [
  {
    id: 'ph-1',
    sessionId: 'ps-101',
    stationId: '50-ps5-a',
    stationName: '50 A PS5',
    setupTypeId: '50_ps5',
    setupTitle: '50" PS5',
    platform: 'PS5',
    category: '50_ps5',
    customerName: 'Aarav Sharma',
    customerPhone: '9876543210',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-13T07:30:00.000Z',
    startTime: '2026-12-13T07:30:00.000Z',
    endTime: '2026-12-13T09:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 90,
    mode: 'FIXED',
    finalEndTime: '2026-12-13T09:00:00.000Z',
    totalPlayedSeconds: 5400,
    totalPauseSeconds: 300,
    tokenDisplay: 'T-021',
    businessDate: '2026-12-13',
    status: 'COMPLETED',
    completedAt: '2026-12-13T09:00:00.000Z',
    extensions: [
      {
        id: 'ext-101',
        sessionId: 'ps-101',
        addedMinutes: 30,
        createdAt: '2026-12-13T08:30:00.000Z',
      },
    ],
    playerChanges: [],
    pauseIntervals: [],
    sessionBill: {
      id: 'bill-101',
      billNumber: 'SB-20261213-001',
      sessionId: 'ps-101',
      bookingId: null,
      bookingGroupId: null,
      bookingFoodClaimed: false,
      businessDate: '2026-12-13',
      tokenNumber: 21,
      tokenDisplay: 'T-021',
      stationId: '50-ps5-a',
      setupNameSnapshot: '50 A PS5',
      setupTitleSnapshot: '50" PS5',
      platformSnapshot: 'PS5',
      playerCountSnapshot: 2,
      customerNameSnapshot: 'Aarav Sharma',
      customerPhoneSnapshot: '9876543210',
      actualPlayedSeconds: 5400,
      actualDurationDisplay: '1h 30m',
      totalPauseSecondsSnapshot: 300,
      gameplayAmountInr: 450,
      foodSubtotalInr: 290,
      finalTotalInr: 740,
      currency: 'INR',
      printStatus: 'PRINTED',
      lastPrintJobId: 'pj-101',
      printAttempts: 1,
      printedAtIso: '2026-12-13T09:01:00.000Z',
      lastPrintError: null,
      createdBy: 'counter-staff',
      createdAtIso: '2026-12-13T09:00:25.000Z',
      items: [
        {
          id: 'li-101-1',
          billId: 'bill-101',
          foodItemId: 'cold-coffee',
          foodNameSnapshot: 'Cold Coffee',
          categorySnapshot: 'beverages',
          categoryLabelSnapshot: 'Beverages',
          categoryIdSnapshot: 'beverages',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 90,
          bookingQuantity: 0,
          sessionQuantity: 2,
          quantity: 2,
          lineTotalInr: 180,
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-101-a'],
          sortOrder: 1,
          createdAtIso: '2026-12-13T09:00:25.000Z',
        },
        {
          id: 'li-101-2',
          billId: 'bill-101',
          foodItemId: 'peri-fries',
          foodNameSnapshot: 'Peri-Peri Fries',
          categorySnapshot: 'snacks',
          categoryLabelSnapshot: 'Snacks',
          categoryIdSnapshot: 'snacks',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 110,
          bookingQuantity: 0,
          sessionQuantity: 1,
          quantity: 1,
          lineTotalInr: 110,
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-101-b'],
          sortOrder: 2,
          createdAtIso: '2026-12-13T09:00:25.000Z',
        },
      ],
    },
  },
  {
    id: 'ph-2',
    sessionId: 'ps-102',
    stationId: '65-ps5-a',
    stationName: '65 A PS5',
    setupTypeId: '65_ps5',
    setupTitle: '65" PS5',
    platform: 'PS5',
    category: '65_ps5',
    customerName: 'Simran Kaur',
    customerPhone: '9822011223',
    playerCount: 4,
    initialPlayerCount: 3,
    actualStartTime: '2026-12-13T05:30:00.000Z',
    startTime: '2026-12-13T05:30:00.000Z',
    endTime: '2026-12-13T07:00:00.000Z',
    plannedDurationMinutes: 90,
    durationMinutes: 90,
    mode: 'FIXED',
    finalEndTime: '2026-12-13T07:00:00.000Z',
    totalPlayedSeconds: 5400,
    totalPauseSeconds: 0,
    tokenDisplay: 'T-019',
    businessDate: '2026-12-13',
    status: 'COMPLETED',
    completedAt: '2026-12-13T07:00:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    sessionBill: {
      id: 'bill-102',
      billNumber: 'SB-20261213-002',
      sessionId: 'ps-102',
      bookingId: 'bk-102',
      bookingGroupId: null,
      bookingFoodClaimed: true,
      businessDate: '2026-12-13',
      tokenNumber: 19,
      tokenDisplay: 'T-019',
      stationId: '65-ps5-a',
      setupNameSnapshot: '65 A PS5',
      setupTitleSnapshot: '65" PS5',
      platformSnapshot: 'PS5',
      playerCountSnapshot: 4,
      customerNameSnapshot: 'Simran Kaur',
      customerPhoneSnapshot: '9822011223',
      actualPlayedSeconds: 5400,
      actualDurationDisplay: '1h 30m',
      totalPauseSecondsSnapshot: 0,
      gameplayAmountInr: 720,
      foodSubtotalInr: 350,
      finalTotalInr: 1070,
      currency: 'INR',
      printStatus: 'PRINTED',
      lastPrintJobId: 'pj-102',
      printAttempts: 1,
      printedAtIso: '2026-12-13T07:02:00.000Z',
      lastPrintError: null,
      createdBy: 'counter-staff',
      createdAtIso: '2026-12-13T07:01:10.000Z',
      items: [
        {
          id: 'li-102-1',
          billId: 'bill-102',
          foodItemId: 'club-sandwich',
          foodNameSnapshot: 'Grilled Club Sandwich',
          categorySnapshot: 'snacks',
          categoryLabelSnapshot: 'Snacks',
          categoryIdSnapshot: 'snacks',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 150,
          bookingQuantity: 1,
          sessionQuantity: 1,
          quantity: 2,
          lineTotalInr: 300,
          sourceBookingId: 'bk-102',
          sourceSessionOrderIds: ['sfo-102-a'],
          sortOrder: 1,
          createdAtIso: '2026-12-13T07:01:10.000Z',
        },
        {
          id: 'li-102-2',
          billId: 'bill-102',
          foodItemId: 'cheese-dip',
          foodNameSnapshot: 'Extra Cheese Dip',
          categorySnapshot: 'addons',
          categoryLabelSnapshot: 'Add-ons',
          categoryIdSnapshot: 'addons',
          itemTypeSnapshot: 'ADD_ON',
          unitPriceSnapshotInr: 50,
          bookingQuantity: 0,
          sessionQuantity: 1,
          quantity: 1,
          lineTotalInr: 50,
          sourceBookingId: null,
          sourceSessionOrderIds: ['sfo-102-b'],
          sortOrder: 2,
          createdAtIso: '2026-12-13T07:01:10.000Z',
        },
      ],
    },
  },
  {
    id: 'ph-3',
    sessionId: 'ps-103',
    stationId: 'pc-02',
    stationName: 'PRO PC 02',
    setupTypeId: 'pc',
    setupTitle: 'PC Arena',
    platform: 'PC',
    category: 'pc',
    customerName: 'Pranav Joshi',
    playerCount: 1,
    initialPlayerCount: 1,
    actualStartTime: '2026-12-12T10:30:00.000Z',
    startTime: '2026-12-12T10:30:00.000Z',
    endTime: '2026-12-12T12:00:00.000Z',
    plannedDurationMinutes: 90,
    durationMinutes: 90,
    mode: 'OPEN_TIMER',
    finalEndTime: '2026-12-12T12:00:00.000Z',
    totalPlayedSeconds: 5400,
    totalPauseSeconds: 0,
    tokenDisplay: 'T-015',
    businessDate: '2026-12-12',
    status: 'COMPLETED',
    completedAt: '2026-12-12T12:00:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    sessionBill: {
      id: 'bill-103',
      billNumber: 'SB-20261212-008',
      sessionId: 'ps-103',
      bookingId: null,
      bookingGroupId: null,
      bookingFoodClaimed: false,
      businessDate: '2026-12-12',
      tokenNumber: 15,
      tokenDisplay: 'T-015',
      stationId: 'pc-02',
      setupNameSnapshot: 'PRO PC 02',
      setupTitleSnapshot: 'PC Arena',
      platformSnapshot: 'PC',
      playerCountSnapshot: 1,
      customerNameSnapshot: 'Pranav Joshi',
      customerPhoneSnapshot: null,
      actualPlayedSeconds: 5400,
      actualDurationDisplay: '1h 30m',
      totalPauseSecondsSnapshot: 0,
      gameplayAmountInr: 240,
      foodSubtotalInr: 0,
      finalTotalInr: 240,
      currency: 'INR',
      printStatus: 'NOT_PRINTED',
      lastPrintJobId: null,
      printAttempts: 0,
      printedAtIso: null,
      lastPrintError: null,
      createdBy: 'counter-staff',
      createdAtIso: '2026-12-12T12:00:30.000Z',
      items: [],
    },
  },
  {
    id: 'ph-4',
    sessionId: 'ps-104',
    stationId: '32-ps4-a',
    stationName: '32 A PS4',
    setupTypeId: '32_ps4',
    setupTitle: '32" PS4',
    platform: 'PS4',
    category: '32_ps4',
    customerName: 'Nikhil Rao',
    customerPhone: '9811122233',
    playerCount: 2,
    initialPlayerCount: 2,
    actualStartTime: '2026-12-12T07:00:00.000Z',
    startTime: '2026-12-12T07:00:00.000Z',
    endTime: '2026-12-12T08:00:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    mode: 'FIXED',
    finalEndTime: '2026-12-12T08:00:00.000Z',
    totalPlayedSeconds: 0,
    totalPauseSeconds: 0,
    tokenDisplay: 'B-004',
    businessDate: '2026-12-12',
    status: 'CANCELLED',
    completedAt: '2026-12-12T07:05:00.000Z',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
  },
];

const PREVIEW_FINANCIALS: PosFinancialsReport = {
  timeZone: 'Asia/Kolkata',
  dateRange: 'last7days',
  startDate: '2026-12-10',
  endDate: '2026-12-13',
  billCount: 14,
  totalBilledSalesInr: 11850,
  totalSetupSalesInr: 9200,
  totalFoodSalesInr: 2650,
  totalCashInr: 4350,
  totalUpiInr: 7500,
  totalReceivedInr: 11850,
  paymentBreakdown: {
    fullCashCount: 5,
    fullCashTotalInr: 3450,
    fullUpiCount: 7,
    fullUpiTotalInr: 6400,
    partialSplitCount: 2,
    partialCashInr: 900,
    partialUpiInr: 1100,
    partialTotalInr: 2000,
    ledgerCashInr: 4350,
    ledgerUpiInr: 7500,
  },
  setupRevenue: [
    {
      setupId: '32-A',
      setupCode: '32-A',
      setupName: '32-A',
      category: '32_ps4',
      categoryLabel: '32-inch PS4',
      billCount: 2,
      totalPlayers: 2,
      totalHours: 6,
      totalExtensions: 2,
      initialRevenueInr: 600,
      extensionRevenueInr: 100,
      totalRevenueInr: 700,
    },
    {
      setupId: '32-B',
      setupCode: '32-B',
      setupName: '32-B',
      category: '32_ps4',
      categoryLabel: '32-inch PS4',
      billCount: 1,
      totalPlayers: 1,
      totalHours: 5,
      totalExtensions: 0,
      initialRevenueInr: 500,
      extensionRevenueInr: 0,
      totalRevenueInr: 500,
    },
    {
      setupId: '32-C',
      setupCode: '32-C',
      setupName: '32-C',
      category: '32_ps4',
      categoryLabel: '32-inch PS4',
      billCount: 0,
      totalPlayers: 0,
      totalHours: 0,
      totalExtensions: 0,
      initialRevenueInr: 0,
      extensionRevenueInr: 0,
      totalRevenueInr: 0,
    },
    {
      setupId: '50-A',
      setupCode: '50-A',
      setupName: '50-A',
      category: '50_ps5',
      categoryLabel: '50-inch PS5',
      billCount: 3,
      totalPlayers: 6,
      totalHours: 8,
      totalExtensions: 2,
      initialRevenueInr: 2160,
      extensionRevenueInr: 240,
      totalRevenueInr: 2400,
    },
    {
      setupId: '50-B',
      setupCode: '50-B',
      setupName: '50-B',
      category: '50_ps5',
      categoryLabel: '50-inch PS5',
      billCount: 2,
      totalPlayers: 4,
      totalHours: 6,
      totalExtensions: 0,
      initialRevenueInr: 1600,
      extensionRevenueInr: 0,
      totalRevenueInr: 1600,
    },
    {
      setupId: '50-C',
      setupCode: '50-C',
      setupName: '50-C',
      category: '50_ps4',
      categoryLabel: '50-inch PS4',
      billCount: 1,
      totalPlayers: 2,
      totalHours: 3,
      totalExtensions: 0,
      initialRevenueInr: 600,
      extensionRevenueInr: 0,
      totalRevenueInr: 600,
    },
    {
      setupId: '65-A',
      setupCode: '65-A',
      setupName: '65-A',
      category: '65_ps5',
      categoryLabel: '65-inch PS5',
      billCount: 2,
      totalPlayers: 7,
      totalHours: 4,
      totalExtensions: 1,
      initialRevenueInr: 1300,
      extensionRevenueInr: 200,
      totalRevenueInr: 1500,
    },
    {
      setupId: '65-B',
      setupCode: '65-B',
      setupName: '65-B',
      category: '65_ps5',
      categoryLabel: '65-inch PS5',
      billCount: 1,
      totalPlayers: 2,
      totalHours: 2,
      totalExtensions: 0,
      initialRevenueInr: 600,
      extensionRevenueInr: 0,
      totalRevenueInr: 600,
    },
    {
      setupId: 'Pro-01',
      setupCode: 'Pro-01',
      setupName: 'Pro-01',
      category: 'pro_pc',
      categoryLabel: 'Pro PC',
      billCount: 1,
      totalPlayers: 1,
      totalHours: 5,
      totalExtensions: 0,
      initialRevenueInr: 700,
      extensionRevenueInr: 0,
      totalRevenueInr: 700,
    },
    {
      setupId: 'Pro-02',
      setupCode: 'Pro-02',
      setupName: 'Pro-02',
      category: 'pro_pc',
      categoryLabel: 'Pro PC',
      billCount: 1,
      totalPlayers: 1,
      totalHours: 2,
      totalExtensions: 0,
      initialRevenueInr: 300,
      extensionRevenueInr: 0,
      totalRevenueInr: 300,
    },
    {
      setupId: 'PC-01',
      setupCode: 'PC-01',
      setupName: 'PC-01',
      category: 'regular_pc',
      categoryLabel: 'Regular PC',
      billCount: 1,
      totalPlayers: 1,
      totalHours: 3,
      totalExtensions: 0,
      initialRevenueInr: 300,
      extensionRevenueInr: 0,
      totalRevenueInr: 300,
    },
    {
      setupId: 'PC-02',
      setupCode: 'PC-02',
      setupName: 'PC-02',
      category: 'regular_pc',
      categoryLabel: 'Regular PC',
      billCount: 0,
      totalPlayers: 0,
      totalHours: 0,
      totalExtensions: 0,
      initialRevenueInr: 0,
      extensionRevenueInr: 0,
      totalRevenueInr: 0,
    },
  ],
  foodRevenue: [
    {
      foodItemId: 'pos-f-coffee',
      foodName: 'Cold Coffee',
      categoryId: 'cat-beverages',
      category: 'beverages',
      categoryLabel: 'Beverages',
      itemType: 'FOOD',
      billCount: 5,
      totalQuantity: 10,
      totalRevenueInr: 900,
    },
    {
      foodItemId: 'pos-f-tea',
      foodName: 'Iced Lemon Tea',
      categoryId: 'cat-beverages',
      category: 'beverages',
      categoryLabel: 'Beverages',
      itemType: 'FOOD',
      billCount: 3,
      totalQuantity: 5,
      totalRevenueInr: 350,
    },
    {
      foodItemId: 'pos-f-fries',
      foodName: 'Peri Peri Fries',
      categoryId: 'cat-snacks',
      category: 'snacks',
      categoryLabel: 'Snacks',
      itemType: 'FOOD',
      billCount: 4,
      totalQuantity: 6,
      totalRevenueInr: 720,
    },
    {
      foodItemId: 'pos-f-nachos',
      foodName: 'Cheese Nachos',
      categoryId: 'cat-snacks',
      category: 'snacks',
      categoryLabel: 'Snacks',
      itemType: 'FOOD',
      billCount: 3,
      totalQuantity: 4,
      totalRevenueInr: 440,
    },
    {
      foodItemId: 'pos-f-dip',
      foodName: 'Extra Cheese Dip',
      categoryId: 'cat-snacks',
      category: 'snacks',
      categoryLabel: 'Snacks',
      itemType: 'ADD_ON',
      billCount: 4,
      totalQuantity: 8,
      totalRevenueInr: 240,
    },
  ],
  categoryRevenue: [
    { category: '32_ps4', categoryLabel: '32-inch PS4', billCount: 3, totalRevenueInr: 1200 },
    { category: '50_ps5', categoryLabel: '50-inch PS5', billCount: 5, totalRevenueInr: 4000 },
    { category: '50_ps4', categoryLabel: '50-inch PS4', billCount: 1, totalRevenueInr: 600 },
    { category: '65_ps5', categoryLabel: '65-inch PS5', billCount: 3, totalRevenueInr: 2100 },
    { category: 'pro_pc', categoryLabel: 'Pro PC', billCount: 2, totalRevenueInr: 1000 },
    { category: 'regular_pc', categoryLabel: 'Regular PC', billCount: 1, totalRevenueInr: 300 },
    { category: 'beverages', categoryLabel: 'Beverages', billCount: 7, totalRevenueInr: 1250 },
    { category: 'snacks', categoryLabel: 'Snacks', billCount: 8, totalRevenueInr: 1400 },
  ],
  dailyBreakdown: [
    { businessDate: '2026-12-10', billCount: 3, totalBilledSalesInr: 2200, totalSetupSalesInr: 1700, totalFoodSalesInr: 500, totalCashInr: 800, totalUpiInr: 1400, totalReceivedInr: 2200 },
    { businessDate: '2026-12-11', billCount: 3, totalBilledSalesInr: 2850, totalSetupSalesInr: 2200, totalFoodSalesInr: 650, totalCashInr: 1050, totalUpiInr: 1800, totalReceivedInr: 2850 },
    { businessDate: '2026-12-12', billCount: 4, totalBilledSalesInr: 3100, totalSetupSalesInr: 2400, totalFoodSalesInr: 700, totalCashInr: 1150, totalUpiInr: 1950, totalReceivedInr: 3100 },
    { businessDate: '2026-12-13', billCount: 4, totalBilledSalesInr: 3700, totalSetupSalesInr: 2900, totalFoodSalesInr: 800, totalCashInr: 1350, totalUpiInr: 2350, totalReceivedInr: 3700 },
  ],
};

const PREVIEW_USER = {
  uid: 'preview-staff-desk',
  displayName: 'RD Counter Desk',
  email: 'counter@rdgamezone.in',
  photoURL: null,
  emailVerified: true,
  lastSignInTime: new Date().toISOString(),
  roleLabel: 'Lounge Administrator',
};

const PREVIEW_SYSTEM_STATUS: SystemStatusState = {
  health: null,
  isOnline: true,
  isLoading: false,
  socketConnected: true,
  socketId: 'preview-counter',
  pingLatency: 18,
  connectedClients: 2,
  refreshHealth: async () => {},
  testPing: () => {},
};

function buildPreviewPosBills(baseNowMs: number): PosBill[] {
  const todayIso = getIstDateIsoFromMs(baseNowMs);
  const yesterdayIso = getIstDateIsoFromMs(baseNowMs - 86_400_000);
  const twoDaysAgoIso = getIstDateIsoFromMs(baseNowMs - 2 * 86_400_000);

  const t105 = new Date(baseNowMs - 28 * 60 * 1000).toISOString();
  const t104 = new Date(baseNowMs - 115 * 60 * 1000).toISOString();
  const t103 = new Date(baseNowMs - 195 * 60 * 1000).toISOString();
  const t102 = new Date(baseNowMs - 26 * 60 * 60 * 1000).toISOString();
  const t102Edit = new Date(baseNowMs - 25 * 60 * 60 * 1000).toISOString();
  const t101 = new Date(baseNowMs - 51 * 60 * 60 * 1000).toISOString();

  return [
    {
      id: 'preview-pos-105',
      billNumber: 'RD-00105',
      businessDate: todayIso,
      customerName: 'Aarav Sharma',
      customerPhone: '9876543210',
      initialSubtotalInr: 440,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 440,
      foodSubtotalInr: 220,
      totalAmountInr: 660,
      paymentMode: 'PARTIAL_CASH_UPI',
      paymentStatus: 'PAID',
      cashAmountInr: 260,
      upiAmountInr: 400,
      totalReceivedInr: 660,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: 'Counter Desk',
      createdAtIso: t105,
      updatedAtIso: t105,
      items: [
        {
          id: 'pi-105-1',
          billId: 'preview-pos-105',
          setupId: '50-A',
          setupCodeSnapshot: '50-A',
          setupNameSnapshot: '50-A',
          categorySnapshot: '50_ps5',
          categoryLabelSnapshot: '50-inch PS5',
          platformSnapshot: 'PS5',
          playerCount: 2,
          initialHours: 2,
          initialDurationMinutes: 120,
          extensionCount: 0,
          extensionDurationMinutes: 0,
          totalDurationMinutes: 120,
          hourlyRateSnapshotInr: 220,
          extensionRate30mSnapshotInr: 110,
          initialAmountInr: 440,
          extensionAmountInr: 0,
          lineTotalInr: 440,
          pricingVersionSnapshot: 'v1',
          createdAtIso: t105,
        },
      ],
      foodItems: [
        {
          id: 'pf-105-1',
          billId: 'preview-pos-105',
          foodItemId: 'cold-coffee',
          foodNameSnapshot: 'Cold Coffee',
          categorySnapshot: 'beverages',
          categoryLabelSnapshot: 'Beverages',
          categoryIdSnapshot: 'cat-beverages',
          itemTypeSnapshot: 'FOOD',
          quantity: 2,
          unitPriceSnapshotInr: 110,
          lineTotalInr: 220,
          sortOrder: 1,
          createdAtIso: t105,
        },
      ],
      categorySubtotals: [
        {
          category: '50_ps5',
          categoryLabel: '50-inch PS5',
          setupCount: 1,
          totalPlayers: 2,
          initialAmountInr: 440,
          extensionAmountInr: 0,
          subtotalInr: 440,
        },
      ],
      payments: [
        {
          id: 'pp-105-1',
          billId: 'preview-pos-105',
          entryType: 'INITIAL',
          method: 'CASH',
          amountInr: 260,
          received: true,
          referenceNote: null,
          createdAtIso: t105,
        },
        {
          id: 'pp-105-2',
          billId: 'preview-pos-105',
          entryType: 'INITIAL',
          method: 'UPI',
          amountInr: 400,
          received: true,
          referenceNote: null,
          createdAtIso: t105,
        },
      ],
    },
    {
      id: 'preview-pos-104',
      billNumber: 'RD-00104',
      businessDate: todayIso,
      customerName: 'Walk-in Customer',
      customerPhone: null,
      initialSubtotalInr: 200,
      extensionSubtotalInr: 100,
      setupSubtotalInr: 300,
      foodSubtotalInr: 175,
      totalAmountInr: 475,
      paymentMode: 'FULL_UPI',
      paymentStatus: 'PAID',
      cashAmountInr: 0,
      upiAmountInr: 475,
      totalReceivedInr: 475,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: 'Counter Desk',
      createdAtIso: t104,
      updatedAtIso: t104,
      items: [
        {
          id: 'pi-104-1',
          billId: 'preview-pos-104',
          setupId: '50-C',
          setupCodeSnapshot: '50-C',
          setupNameSnapshot: '50-C',
          categorySnapshot: '50_ps4',
          categoryLabelSnapshot: '50-inch PS4',
          platformSnapshot: 'PS4',
          playerCount: 2,
          initialHours: 1,
          initialDurationMinutes: 60,
          extensionCount: 1,
          extensionDurationMinutes: 30,
          totalDurationMinutes: 90,
          hourlyRateSnapshotInr: 200,
          extensionRate30mSnapshotInr: 100,
          initialAmountInr: 200,
          extensionAmountInr: 100,
          lineTotalInr: 300,
          pricingVersionSnapshot: 'v1',
          createdAtIso: t104,
        },
      ],
      foodItems: [
        {
          id: 'pf-104-1',
          billId: 'preview-pos-104',
          foodItemId: 'peri-fries',
          foodNameSnapshot: 'Double Loaded Peri Peri Cheese Fries (Large)',
          categorySnapshot: 'snacks',
          categoryLabelSnapshot: 'Snacks',
          categoryIdSnapshot: 'cat-snacks',
          itemTypeSnapshot: 'FOOD',
          quantity: 1,
          unitPriceSnapshotInr: 140,
          lineTotalInr: 140,
          sortOrder: 1,
          createdAtIso: t104,
        },
        {
          id: 'pf-104-2',
          billId: 'preview-pos-104',
          foodItemId: 'extra-dip',
          foodNameSnapshot: 'Cheesy Dip',
          categorySnapshot: 'addons',
          categoryLabelSnapshot: 'Add-ons',
          categoryIdSnapshot: 'cat-addons',
          itemTypeSnapshot: 'ADD_ON',
          quantity: 1,
          unitPriceSnapshotInr: 35,
          lineTotalInr: 35,
          sortOrder: 2,
          createdAtIso: t104,
        },
      ],
      categorySubtotals: [
        {
          category: '50_ps4',
          categoryLabel: '50-inch PS4',
          setupCount: 1,
          totalPlayers: 2,
          initialAmountInr: 200,
          extensionAmountInr: 100,
          subtotalInr: 300,
        },
      ],
      payments: [
        {
          id: 'pp-104-1',
          billId: 'preview-pos-104',
          entryType: 'INITIAL',
          method: 'UPI',
          amountInr: 475,
          received: true,
          referenceNote: null,
          createdAtIso: t104,
        },
      ],
    },
    {
      id: 'preview-pos-103',
      billNumber: 'RD-00103',
      businessDate: todayIso,
      customerName: 'Kabir Verma',
      customerPhone: '9820199221',
      initialSubtotalInr: 240,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 240,
      foodSubtotalInr: 0,
      totalAmountInr: 240,
      paymentMode: 'FULL_CASH',
      paymentStatus: 'PAID',
      cashAmountInr: 240,
      upiAmountInr: 0,
      totalReceivedInr: 240,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: 'Counter Desk',
      createdAtIso: t103,
      updatedAtIso: t103,
      items: [
        {
          id: 'pi-103-1',
          billId: 'preview-pos-103',
          setupId: 'PRO-01',
          setupCodeSnapshot: 'PRO-01',
          setupNameSnapshot: 'PRO-01',
          categorySnapshot: 'pro_pc',
          categoryLabelSnapshot: 'PRO PC',
          platformSnapshot: 'PC',
          playerCount: 1,
          initialHours: 2,
          initialDurationMinutes: 120,
          extensionCount: 0,
          extensionDurationMinutes: 0,
          totalDurationMinutes: 120,
          hourlyRateSnapshotInr: 120,
          extensionRate30mSnapshotInr: 60,
          initialAmountInr: 240,
          extensionAmountInr: 0,
          lineTotalInr: 240,
          pricingVersionSnapshot: 'v1',
          createdAtIso: t103,
        },
      ],
      foodItems: [],
      categorySubtotals: [
        {
          category: 'pro_pc',
          categoryLabel: 'PRO PC',
          setupCount: 1,
          totalPlayers: 1,
          initialAmountInr: 240,
          extensionAmountInr: 0,
          subtotalInr: 240,
        },
      ],
      payments: [
        {
          id: 'pp-103-1',
          billId: 'preview-pos-103',
          entryType: 'INITIAL',
          method: 'CASH',
          amountInr: 240,
          received: true,
          referenceNote: null,
          createdAtIso: t103,
        },
      ],
    },
    {
      id: 'preview-pos-102',
      billNumber: 'RD-00102',
      businessDate: yesterdayIso,
      customerName: 'Meera Joshi',
      customerPhone: '9811122233',
      initialSubtotalInr: 800,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 800,
      foodSubtotalInr: 270,
      totalAmountInr: 1070,
      paymentMode: 'FULL_UPI',
      paymentStatus: 'PAID',
      cashAmountInr: 0,
      upiAmountInr: 1070,
      totalReceivedInr: 1070,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 2,
      correctionCount: 1,
      createdBy: 'Counter Desk',
      createdAtIso: t102,
      updatedAtIso: t102Edit,
      items: [
        {
          id: 'pi-102-1',
          billId: 'preview-pos-102',
          setupId: '65-A',
          setupCodeSnapshot: '65-A',
          setupNameSnapshot: '65-A',
          categorySnapshot: '65_ps5',
          categoryLabelSnapshot: '65-inch PS5',
          platformSnapshot: 'PS5',
          playerCount: 4,
          initialHours: 2,
          initialDurationMinutes: 120,
          extensionCount: 0,
          extensionDurationMinutes: 0,
          totalDurationMinutes: 120,
          hourlyRateSnapshotInr: 400,
          extensionRate30mSnapshotInr: 200,
          initialAmountInr: 800,
          extensionAmountInr: 0,
          lineTotalInr: 800,
          pricingVersionSnapshot: 'v1',
          createdAtIso: t102,
        },
      ],
      foodItems: [
        {
          id: 'pf-102-1',
          billId: 'preview-pos-102',
          foodItemId: 'red-bull',
          foodNameSnapshot: 'Red Bull Energy',
          categorySnapshot: 'beverages',
          categoryLabelSnapshot: 'Beverages',
          categoryIdSnapshot: 'cat-beverages',
          itemTypeSnapshot: 'FOOD',
          quantity: 2,
          unitPriceSnapshotInr: 135,
          lineTotalInr: 270,
          sortOrder: 1,
          createdAtIso: t102,
        },
      ],
      categorySubtotals: [
        {
          category: '65_ps5',
          categoryLabel: '65-inch PS5',
          setupCount: 1,
          totalPlayers: 4,
          initialAmountInr: 800,
          extensionAmountInr: 0,
          subtotalInr: 800,
        },
      ],
      payments: [
        {
          id: 'pp-102-1',
          billId: 'preview-pos-102',
          entryType: 'INITIAL',
          method: 'UPI',
          amountInr: 1070,
          received: true,
          referenceNote: null,
          createdAtIso: t102,
        },
      ],
      corrections: [
        {
          id: 'corr-102-1',
          billId: 'preview-pos-102',
          billNumber: 'RD-00102',
          correctionReason: 'Added second Red Bull Energy at counter checkout',
          beforeSnapshot: { totalAmountInr: 935, cashAmountInr: 0, upiAmountInr: 935 },
          afterSnapshot: { totalAmountInr: 1070, cashAmountInr: 0, upiAmountInr: 1070 },
          correctedBy: 'Lounge Administrator',
          correctedAtIso: t102Edit,
        },
      ],
    },
    {
      id: 'preview-pos-101',
      billNumber: 'RD-00101',
      businessDate: twoDaysAgoIso,
      customerName: 'Rohan Patel',
      customerPhone: null,
      initialSubtotalInr: 0,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 0,
      foodSubtotalInr: 310,
      totalAmountInr: 310,
      paymentMode: 'FULL_CASH',
      paymentStatus: 'PAID',
      cashAmountInr: 310,
      upiAmountInr: 0,
      totalReceivedInr: 310,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: 'Counter Desk',
      createdAtIso: t101,
      updatedAtIso: t101,
      items: [],
      foodItems: [
        {
          id: 'pf-101-1',
          billId: 'preview-pos-101',
          foodItemId: 'gamer-combo',
          foodNameSnapshot: 'Gamer Burger Combo',
          categorySnapshot: 'combos',
          categoryLabelSnapshot: 'Combos',
          categoryIdSnapshot: 'cat-combos',
          itemTypeSnapshot: 'FOOD',
          quantity: 1,
          unitPriceSnapshotInr: 220,
          lineTotalInr: 220,
          sortOrder: 1,
          createdAtIso: t101,
        },
        {
          id: 'pf-101-2',
          billId: 'preview-pos-101',
          foodItemId: 'cheese-maggi',
          foodNameSnapshot: 'Cheese Maggi',
          categorySnapshot: 'snacks',
          categoryLabelSnapshot: 'Snacks',
          categoryIdSnapshot: 'cat-snacks',
          itemTypeSnapshot: 'FOOD',
          quantity: 1,
          unitPriceSnapshotInr: 90,
          lineTotalInr: 90,
          sortOrder: 2,
          createdAtIso: t101,
        },
      ],
      categorySubtotals: [],
      payments: [
        {
          id: 'pp-101-1',
          billId: 'preview-pos-101',
          entryType: 'INITIAL',
          method: 'CASH',
          amountInr: 310,
          received: true,
          referenceNote: null,
          createdAtIso: t101,
        },
      ],
    },
  ];
}

export function LiveWorkspacePreview() {
  const [currentView, setCurrentView] = useState<FullAppRoute>('dashboard');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [sessions, setSessions] = useState<GameSession[]>(() => buildPreviewSessions(Date.now()));
  const [bookings, setBookings] = useState<BookingRecord[]>(() => buildPreviewBookings(Date.now()));
  const [foodCategories, setFoodCategories] = useState<PosFoodCategoryRecord[]>(() => INITIAL_PREVIEW_FOOD_CATEGORIES);
  const [foodItems, setFoodItems] = useState<PosFoodItem[]>(() => hydrateFoodItemsWithMedia(INITIAL_PREVIEW_FOOD_ITEMS));
  const [posBills, setPosBills] = useState<PosBill[]>(() => buildPreviewPosBills(Date.now()));
  const [posBillReturnRoute, setPosBillReturnRoute] = useState<
    'pos-bills' | 'pos-all-bills' | 'pos-collection'
  >('pos-bills');
  const [posFoodCart, setPosFoodCart] = useState<FoodCartQuantities>({});
  const liveGamingRates = useLiveGamingRates();
  const [posBillsFilter, setPosBillsFilter] = useState<PosBillHistoryFilter>({
    dateRange: 'last7days',
    paymentMode: 'ALL',
    setupId: 'ALL',
    page: 1,
    limit: 50,
  });
  const [selectedPosBillId, setSelectedPosBillId] = useState<string>('preview-pos-105');
  const [deletingPosBill, setDeletingPosBill] = useState<PosBill | null>(null);
  const [previewExtendSession, setPreviewExtendSession] = useState<GameSession | null>(null);
  const [previewPlayerSession, setPreviewPlayerSession] = useState<GameSession | null>(null);
  const [previewEditStartSession, setPreviewEditStartSession] = useState<GameSession | null>(null);
  const [previewTransferSession, setPreviewTransferSession] = useState<GameSession | null>(null);
  const [previewEndSession, setPreviewEndSession] = useState<GameSession | null>(null);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);
  const [detailSessionId, setDetailSessionId] = useState<string>('preview-sess-1');
  const [detailBookingId, setDetailBookingId] = useState<string>('preview-bk-1');
  const [preselectedSessionStationId, setPreselectedSessionStationId] = useState<string | undefined>(undefined);
  const [previewBookingPrefill, setPreviewBookingPrefill] = useState<OperationsBookingPrefill | null>(null);
  const [historySessionId, setHistorySessionId] = useState<string>('ps-101');
  const [historyOrderId, setHistoryOrderId] = useState<string>('sfo-bill-101');
  const [analyticsPeriod, setAnalyticsPeriod] = useState<AnalyticsPeriod>('last7days');
  const [posFinancialFilter, setPosFinancialFilter] = useState<PosFinancialsFilter>({
    dateRange: 'last7days',
  });
  const [posFoodCategoryFilter, setPosFoodCategoryFilter] = useState<string | undefined>(undefined);
  const [posSetupCategoryFilter, setPosSetupCategoryFilter] = useState<PosSetupCategory | undefined>(
    undefined,
  );
  const [isOpsDetailOpen, setIsOpsDetailOpen] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [walletReturnRoute, setWalletReturnRoute] = useState<FullAppRoute>('settings');
  const [walletInitialTab, setWalletInitialTab] = useState<DigitalWalletTab>('home');
  const [walletInitialMemberId, setWalletInitialMemberId] = useState<string | null>(null);
  const [preselectedPosMember, setPreselectedPosMember] = useState<WalletMemberPass | null>(null);
  const [previewWalletOverview, setPreviewWalletOverview] = useState<DigitalWalletHomeOverviewResponse>(() =>
    buildPreviewDigitalWalletOverview(Date.now()),
  );

  const handlePreviewTopupMember = async (
    input: TopupWalletMemberInput,
  ): Promise<WalletTopupMutationResult> => {
    const amountInr = Math.max(1, Math.round(input.amountInr));
    const target = previewWalletOverview.members.find(
      (m) => m.id === input.memberId || m.memberCode === input.memberId,
    );
    if (!target) {
      throw new Error('Member not found.');
    }
    if (target.status === 'BLOCKED' || target.status === 'ARCHIVED') {
      throw new Error(`Member ${target.memberCode} is ${target.status.toLowerCase()} and cannot be topped up.`);
    }
    const nowIso = new Date().toISOString();
    const prevBal = Math.max(0, target.balanceInr);
    const nextBal = prevBal + amountInr;
    const updatedMember: WalletMemberPass = {
      ...target,
      balanceInr: nextBal,
      updatedAtIso: nowIso,
    };
    const isSplit = input.paymentMethod === 'SPLIT';
    const txType = isSplit
      ? 'TOPUP_SPLIT'
      : input.paymentMethod === 'UPI'
        ? 'TOPUP_UPI'
        : 'TOPUP_CASH';
    const defaultLabel = isSplit
      ? `Cash ₹${Math.max(0, Math.round(input.cashAmountInr ?? 0)).toLocaleString('en-IN')} + UPI ₹${Math.max(0, Math.round(input.upiAmountInr ?? 0)).toLocaleString('en-IN')} Top-Up`
      : `${input.paymentMethod} Counter Top-Up`;

    const topupTx: WalletTransactionRecord = {
      id: `pw-tx-topup-${Date.now()}`,
      memberId: updatedMember.id,
      memberName: updatedMember.fullName,
      memberCode: updatedMember.memberCode,
      memberAvatarUrl: updatedMember.avatarUrl,
      direction: 'CREDIT',
      txType,
      txLabel: input.notes?.trim() || defaultLabel,
      status: 'COMPLETED',
      amountInr,
      previousBalanceInr: prevBal,
      balanceAfterInr: nextBal,
      paymentMethod: input.paymentMethod,
      referenceType: 'WALLET_TOPUP',
      referenceId: updatedMember.id,
      referenceLabel: updatedMember.memberCode,
      occurredAtIso: nowIso,
    };

    setPreviewWalletOverview((prev) => ({
      ...prev,
      members: prev.members.map((m) => (m.id === updatedMember.id ? updatedMember : m)),
      recentTransactions: [topupTx, ...prev.recentTransactions].slice(0, 20),
      pool: {
        ...prev.pool,
        totalWalletPoolInr: prev.pool.totalWalletPoolInr + amountInr,
      },
    }));

    return {
      member: updatedMember,
      transaction: topupTx,
      idempotentReplay: false,
    };
  };

  const previewWalletAdapter = useMemo<DigitalWalletPreviewAdapter>(
    () => ({
      data: previewWalletOverview,
      onRefresh: () => {
        setStatusNotice('Digital Wallet overview refreshed.');
      },
      onLookupPhoneMatches: async (phone: string) => {
        const digits = phone.replace(/\D+/g, '').slice(-10);
        const matches = digits.length >= 6
          ? previewWalletOverview.members.filter((m) => (m.phone ?? '').includes(digits))
          : [];
        const uniqueCustomers = new Map<string, { customerId: string; fullName: string; phone: string; email?: string | null; cardCount: number }>();
        for (const card of matches) {
          const cid = card.customerId || card.id;
          const existing = uniqueCustomers.get(cid);
          if (existing) {
            existing.cardCount += 1;
          } else {
            uniqueCustomers.set(cid, {
              customerId: cid,
              fullName: card.fullName,
              phone: card.phone ?? digits,
              email: card.email ?? null,
              cardCount: 1,
            });
          }
        }
        return {
          phone: digits,
          matchingCardsCount: matches.length,
          customers: [...uniqueCustomers.values()],
          cards: matches,
        };
      },
      onRegisterMember: async (
        input: RegisterWalletMemberInput,
      ): Promise<WalletMemberMutationResult> => {
        const validation = validateMemberRegistrationDraft(input);
        if (!validation.valid) {
          throw new Error(validation.firstError ?? 'Invalid registration details.');
        }

        const nextSeq = previewWalletOverview.members.length + 1;
        const memberCode = `RD-${String(nextSeq).padStart(6, '0')}`;
        const nowIso = new Date().toISOString();
        const expiresAtIso = computeIstCalendarExpiryPreviewIso(validation.sanitized.validityMonths);
        const cardTheme = assignNextMemberCardTheme(previewWalletOverview.members);
        const openingBalanceInr = validation.sanitized.openingBalanceInr ?? 0;
        const openingPaymentMethod = validation.sanitized.openingPaymentMethod ?? 'CASH';
        const customerId = validation.sanitized.customerId || `cust-pw-${nextSeq}`;
        const samePhoneCount =
          previewWalletOverview.members.filter((m) => m.phone === validation.sanitized.phone).length + 1;

        const newMember: WalletMemberPass = {
          id: `pw-mem-${nextSeq}`,
          customerId,
          sharedPhoneCardCount: samePhoneCount,
          memberCode,
          cardLast4: memberCode.slice(-4),
          fullName: validation.sanitized.fullName,
          phone: validation.sanitized.phone,
          email: validation.sanitized.email ?? null,
          gamerUsername: validation.sanitized.gamerUsername ?? null,
          avatarUrl: validation.sanitized.avatarUrl ?? null,
          cardTheme,
          status: 'ACTIVE',
          storedStatus: 'ACTIVE',
          balanceInr: openingBalanceInr,
          activatedAtIso: nowIso,
          expiresAtIso,
          isActiveWallet: true,
          updatedAtIso: nowIso,
        };

        const openingTx: WalletTransactionRecord | null =
          openingBalanceInr > 0
            ? {
                id: `pw-tx-open-${nextSeq}`,
                memberId: newMember.id,
                memberName: newMember.fullName,
                memberCode: newMember.memberCode,
                memberAvatarUrl: newMember.avatarUrl,
                direction: 'CREDIT',
                txType: openingPaymentMethod === 'UPI' ? 'TOPUP_UPI' : 'TOPUP_CASH',
                txLabel: `Opening ${openingPaymentMethod} Top-Up`,
                status: 'COMPLETED',
                amountInr: openingBalanceInr,
                previousBalanceInr: 0,
                balanceAfterInr: openingBalanceInr,
                paymentMethod: openingPaymentMethod,
                referenceType: 'TOPUP',
                referenceId: newMember.id,
                referenceLabel: newMember.memberCode,
                occurredAtIso: nowIso,
              }
            : null;

        setPreviewWalletOverview((prev) => {
          const updatedExisting = prev.members.map((m) =>
            m.phone === newMember.phone ? { ...m, sharedPhoneCardCount: samePhoneCount } : m,
          );
          const nextMembers = [newMember, ...updatedExisting];
          const nextRecent = openingTx
            ? [openingTx, ...prev.recentTransactions].slice(0, 14)
            : prev.recentTransactions;
          return {
            ...prev,
            members: nextMembers,
            totalMembersInFeed: nextMembers.length,
            recentTransactions: nextRecent,
            pool: {
              ...prev.pool,
              totalWalletPoolInr: prev.pool.totalWalletPoolInr + openingBalanceInr,
              eligibleMemberWalletCount: nextMembers.filter(
                (m) => m.isActiveWallet && (m.storedStatus ?? m.status) !== 'BLOCKED',
              ).length,
              registeredMemberCount: nextMembers.length,
              activeMemberCount: nextMembers.filter(
                (m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON',
              ).length,
              expiringSoonMemberCount: nextMembers.filter((m) => m.status === 'EXPIRING_SOON').length,
              expiredMemberCount: nextMembers.filter((m) => m.status === 'EXPIRED').length,
              blockedMemberCount: nextMembers.filter((m) => m.status === 'BLOCKED').length,
            },
          };
        });

        return {
          member: newMember,
          idempotentReplay: false,
        };
      },
      onTopupMember: handlePreviewTopupMember,
      onDeductMember: async (
        input: DeductWalletMemberInput,
      ): Promise<WalletDeductMutationResult> => {
        const amountInr = Math.max(1, Math.round(input.amountInr));
        const target = previewWalletOverview.members.find(
          (m) => m.id === input.memberId || m.memberCode === input.memberId,
        );
        if (!target) {
          throw new Error('Member not found.');
        }
        if (target.status === 'BLOCKED' || target.status === 'EXPIRED' || target.status === 'ARCHIVED') {
          throw new Error(`Member ${target.memberCode} is ${target.status.toLowerCase()} and cannot deduct wallet funds.`);
        }
        const prevBal = Math.max(0, target.balanceInr);
        if (prevBal < amountInr) {
          throw new Error(`Insufficient wallet balance (available ₹${prevBal}, requested ₹${amountInr}). Wallet balance cannot go negative.`);
        }
        const nowIso = new Date().toISOString();
        const nextBal = prevBal - amountInr;
        const updatedMember: WalletMemberPass = {
          ...target,
          balanceInr: nextBal,
          updatedAtIso: nowIso,
        };
        const txType = input.reason === 'SESSION' ? 'SESSION_FIXED_DEBIT' : 'POS_BILL_DEBIT';
        const defaultLabel =
          input.reason === 'SESSION'
            ? 'Gaming Session Charge'
            : input.reason === 'FOOD_ORDER'
              ? 'Food & Drinks Order'
              : 'POS Counter Charge';
        const deductTx: WalletTransactionRecord = {
          id: `pw-tx-deduct-${Date.now()}`,
          memberId: updatedMember.id,
          memberName: updatedMember.fullName,
          memberCode: updatedMember.memberCode,
          memberAvatarUrl: updatedMember.avatarUrl,
          direction: 'DEBIT',
          txType,
          txLabel: input.notes?.trim() || defaultLabel,
          status: 'COMPLETED',
          amountInr,
          previousBalanceInr: prevBal,
          balanceAfterInr: nextBal,
          paymentMethod: 'WALLET',
          referenceType: input.reason,
          referenceId: updatedMember.id,
          referenceLabel: input.notes?.trim() || defaultLabel,
          occurredAtIso: nowIso,
        };
        setPreviewWalletOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === updatedMember.id ? updatedMember : m)),
          recentTransactions: [deductTx, ...prev.recentTransactions].slice(0, 20),
          pool: {
            ...prev.pool,
            totalWalletPoolInr: Math.max(0, prev.pool.totalWalletPoolInr - amountInr),
          },
        }));
        return {
          member: updatedMember,
          transaction: deductTx,
          idempotentReplay: false,
        };
      },
      onFetchMemberProfile: async (memberId: string): Promise<WalletMemberProfileResponse> => {
        const clean = memberId.trim().toLowerCase();
        const found = previewWalletOverview.members.find(
          (m) => m.id.toLowerCase() === clean || m.memberCode.toLowerCase() === clean,
        );
        if (!found) {
          throw new Error('Selected member record could not be found.');
        }
        const memberTxs = previewWalletOverview.recentTransactions.filter(
          (t) => t.memberId === found.id,
        );
        const memberBills = posBills.filter(
          (b) =>
            b.memberId === found.id ||
            (Boolean(found.phone) &&
              Boolean(b.customerPhone) &&
              b.customerPhone?.replace(/\D/g, '').slice(-10) === found.phone?.replace(/\D/g, '').slice(-10)),
        );
        const memberSessions = sessions.filter(
          (s) =>
            s.memberId === found.id ||
            (Boolean(found.phone) &&
              Boolean(s.customerPhone) &&
              s.customerPhone?.replace(/\D/g, '').slice(-10) === found.phone?.replace(/\D/g, '').slice(-10)),
        );
        const memberBookings = bookings.filter(
          (b) =>
            b.memberId === found.id ||
            (Boolean(found.phone) &&
              Boolean(b.customerPhone) &&
              b.customerPhone?.replace(/\D/g, '').slice(-10) === found.phone?.replace(/\D/g, '').slice(-10)),
        );
        const billMinutes = memberBills.reduce(
          (acc, bill) => acc + bill.items.reduce((sAcc, item) => sAcc + (item.totalDurationMinutes || 0), 0),
          0,
        );
        const sessionMinutes = memberSessions.reduce(
          (acc, sess) => acc + (sess.durationMinutes || 0),
          0,
        );
        const foodOrdersCount = memberBills.filter((b) => (b.foodItems?.length ?? 0) > 0).length;
        const foodSpentInr = memberBills.reduce((acc, b) => acc + (b.foodSubtotalInr || 0), 0);

        return {
          member: found,
          transactions: memberTxs,
          bills: memberBills,
          audits: [
            {
              id: `pw-audit-create-${found.id}`,
              actionType: 'MEMBER_CREATED',
              validityMonths: 12,
              previousStatus: null,
              newStatus: found.storedStatus ?? 'ACTIVE',
              previousExpiresAtIso: null,
              newExpiresAtIso: found.expiresAtIso,
              reason: 'Digital Wallet member registration',
              createdAtIso: found.activatedAtIso || found.updatedAtIso,
            },
          ],
          linkedActivity: {
            posBillsCount: memberBills.length,
            sessionsCount: memberSessions.length,
            bookingsCount: memberBookings.length,
            gameMinutesTotal: billMinutes + sessionMinutes,
            todayGameMinutes: sessionMinutes,
            lastStationLabel: memberSessions[0]?.stationName ?? memberBills[0]?.items[0]?.setupNameSnapshot ?? null,
            foodOrdersCount,
            foodSpentInr,
          },
        };
      },
      onUpdateMemberAvatar: async (
        input: UpdateWalletMemberAvatarInput,
      ): Promise<WalletMemberMutationResult> => {
        const target = previewWalletOverview.members.find((m) => m.id === input.memberId);
        if (!target) {
          throw new Error('Member not found.');
        }
        const updatedMember: WalletMemberPass = {
          ...target,
          avatarUrl: input.avatarUrl,
          updatedAtIso: new Date().toISOString(),
        };
        setPreviewWalletOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === updatedMember.id ? updatedMember : m)),
          recentTransactions: prev.recentTransactions.map((tx) =>
            tx.memberId === updatedMember.id
              ? { ...tx, memberAvatarUrl: updatedMember.avatarUrl }
              : tx,
          ),
        }));
        return {
          member: updatedMember,
          idempotentReplay: false,
        };
      },
      onUpdateMemberProfile: async (
        input: UpdateWalletMemberProfileInput,
      ): Promise<WalletMemberMutationResult> => {
        const target = previewWalletOverview.members.find((m) => m.id === input.memberId);
        if (!target) {
          throw new Error('Member not found.');
        }
        const nowIso = new Date().toISOString();
        const updatedMember: WalletMemberPass = {
          ...target,
          fullName: input.fullName.trim(),
          phone: input.phone.replace(/\D/g, ''),
          email: input.email ? input.email.trim() : null,
          gamerUsername: input.gamerUsername
            ? input.gamerUsername.trim().replace(/^@+/, '') || null
            : null,
          avatarUrl: input.avatarUrl !== undefined ? input.avatarUrl : target.avatarUrl,
          updatedAtIso: nowIso,
        };
        setPreviewWalletOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === updatedMember.id ? updatedMember : m)),
          recentTransactions: prev.recentTransactions.map((tx) =>
            tx.memberId === updatedMember.id
              ? { ...tx, memberName: updatedMember.fullName, memberAvatarUrl: updatedMember.avatarUrl }
              : tx,
          ),
        }));
        return {
          member: updatedMember,
          idempotentReplay: false,
        };
      },
      onUpdateMemberStatus: async (
        input: UpdateWalletMemberStatusInput,
      ): Promise<WalletMemberMutationResult> => {
        const target = previewWalletOverview.members.find((m) => m.id === input.memberId);
        if (!target) {
          throw new Error('Member not found.');
        }
        const nowIso = new Date().toISOString();
        const nowMs = Date.now();
        let nextStored: WalletStoredStatus = target.storedStatus ?? 'ACTIVE';
        let nextExpiresAt = target.expiresAtIso ?? null;
        let nextLast4 = target.cardLast4;

        if (input.action === 'BLOCK') {
          nextStored = 'BLOCKED';
        } else if (input.action === 'DEACTIVATE') {
          nextStored = 'EXPIRED';
          if (!nextExpiresAt || new Date(nextExpiresAt).getTime() > nowMs) {
            nextExpiresAt = nowIso;
          }
        } else if (input.action === 'ARCHIVE') {
          nextStored = 'ARCHIVED';
        } else if (input.action === 'RESTORE') {
          const isExpiredTime = nextExpiresAt ? new Date(nextExpiresAt).getTime() <= nowMs : false;
          nextStored = isExpiredTime ? 'EXPIRED' : 'ACTIVE';
        } else if (input.action === 'REPLACE_CARD') {
          nextLast4 = String(cryptoRandomIntInclusive(1000, 9999));
        }

        const nextEffective = deriveEffectiveMemberStatus(nextStored, nextExpiresAt, 7, nowMs);
        const graceMeta = computeTwoCalendarMonthGraceMeta(nextExpiresAt, nextStored, nowMs);

        const updatedMember: WalletMemberPass = {
          ...target,
          cardLast4: nextLast4,
          status: nextEffective,
          storedStatus: nextStored,
          expiresAtIso: nextExpiresAt,
          graceEndsAtIso: graceMeta.graceEndsAtIso,
          inGracePeriod: graceMeta.inGracePeriod,
          isArchived: nextEffective === 'ARCHIVED',
          updatedAtIso: nowIso,
        };

        setPreviewWalletOverview((prev) => {
          const nextMembers = prev.members.map((m) =>
            m.id === updatedMember.id ? updatedMember : m,
          );
          return {
            ...prev,
            members: nextMembers,
            pool: {
              ...prev.pool,
              totalWalletPoolInr: nextMembers
                .filter((m) => m.isActiveWallet && m.status !== 'BLOCKED' && m.status !== 'ARCHIVED')
                .reduce((sum, m) => sum + m.balanceInr, 0),
              eligibleMemberWalletCount: nextMembers.filter(
                (m) => m.isActiveWallet && m.status !== 'BLOCKED' && m.status !== 'ARCHIVED',
              ).length,
              activeMemberCount: nextMembers.filter(
                (m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON',
              ).length,
              expiringSoonMemberCount: nextMembers.filter((m) => m.status === 'EXPIRING_SOON').length,
              expiredMemberCount: nextMembers.filter((m) => m.status === 'EXPIRED').length,
              blockedMemberCount: nextMembers.filter((m) => m.status === 'BLOCKED').length,
              archivedMemberCount: nextMembers.filter((m) => m.status === 'ARCHIVED').length,
            },
          };
        });

        return {
          member: updatedMember,
          idempotentReplay: false,
        };
      },
      onReactivateMember: async (
        input: ReactivateWalletMemberInput,
      ): Promise<WalletMemberMutationResult> => {
        const target = previewWalletOverview.members.find((m) => m.id === input.memberId);
        if (!target) {
          throw new Error('Member not found.');
        }
        if (target.status === 'BLOCKED') {
          throw new Error('Blocked member accounts cannot be reactivated.');
        }

        const nowDate = new Date();
        const anchorDate =
          target.storedStatus === 'ACTIVE' &&
          target.expiresAtIso &&
          new Date(target.expiresAtIso).getTime() > nowDate.getTime()
            ? new Date(target.expiresAtIso)
            : nowDate;
        const nextExpiresAt = computeIstCalendarExpiryPreviewIso(input.validityMonths, anchorDate);
        const nowIso = nowDate.toISOString();
        const nextEffective = deriveEffectiveMemberStatus('ACTIVE', nextExpiresAt, 7, nowDate.getTime());
        const graceMeta = computeTwoCalendarMonthGraceMeta(nextExpiresAt, 'ACTIVE', nowDate.getTime());

        const updatedMember: WalletMemberPass = {
          ...target,
          status: nextEffective,
          storedStatus: 'ACTIVE',
          expiresAtIso: nextExpiresAt,
          graceEndsAtIso: graceMeta.graceEndsAtIso,
          inGracePeriod: false,
          isArchived: false,
          updatedAtIso: nowIso,
        };

        setPreviewWalletOverview((prev) => {
          const nextMembers = prev.members.map((m) =>
            m.id === updatedMember.id ? updatedMember : m,
          );
          return {
            ...prev,
            members: nextMembers,
            pool: {
              ...prev.pool,
              totalWalletPoolInr: nextMembers
                .filter((m) => m.isActiveWallet && m.status !== 'BLOCKED' && m.status !== 'ARCHIVED')
                .reduce((sum, m) => sum + m.balanceInr, 0),
              eligibleMemberWalletCount: nextMembers.filter(
                (m) => m.isActiveWallet && m.status !== 'BLOCKED' && m.status !== 'ARCHIVED',
              ).length,
              activeMemberCount: nextMembers.filter(
                (m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON',
              ).length,
              expiringSoonMemberCount: nextMembers.filter((m) => m.status === 'EXPIRING_SOON').length,
              expiredMemberCount: nextMembers.filter((m) => m.status === 'EXPIRED').length,
              blockedMemberCount: nextMembers.filter((m) => m.status === 'BLOCKED').length,
              archivedMemberCount: nextMembers.filter((m) => m.status === 'ARCHIVED').length,
            },
          };
        });

        return {
          member: updatedMember,
          idempotentReplay: false,
        };
      },
    }),
    [previewWalletOverview, posBills, sessions, bookings],
  );

  useEffect(() => {
    return subscribeFoodCatalogChanged(() => {
      setFoodItems((prev) => hydrateFoodItemsWithMedia(prev));
    });
  }, []);

  const previewPosPricingMatrix = useMemo<PosPricingMatrixResponse>(() => {
    const hydratedFoods = hydrateFoodItemsWithMedia(foodItems);
    const seedMatrix: PosPricingMatrixResponse = {
      pricingVersion: 'v2-dynamic',
      setups: POS_SETUPS.map((s) => ({
        id: s.id,
        setupCode: s.code,
        displayName: s.name,
        category: s.category,
        categoryLabel: s.categoryLabel,
        platform: s.platform,
        maxPlayers: s.maxPlayers,
        sortOrder: s.sortOrder,
        isActive: true,
      })),
      rules: [],
      foodCategories: [...foodCategories],
      foodItems: hydratedFoods,
    };

    const merged = mergeLiveRatesIntoPosMatrix(seedMatrix, liveGamingRates);
    return merged ?? seedMatrix;
  }, [liveGamingRates, foodCategories, foodItems]);

  const previewBookingFoodCatalog = useMemo<PreviewFoodCatalogData>(
    () => ({
      categories: foodCategories
        .filter((cat) => cat.isActive)
        .map((cat) => ({
          id: cat.id,
          name: cat.name,
          sortOrder: cat.sortOrder,
          isActive: cat.isActive,
        })),
      items: foodItems
        .filter((item) => item.isActive && item.categoryIsActive !== false)
        .map((item) => ({
          id: item.id,
          name: item.name,
          description: item.description ?? null,
          imageUrl: item.imageUrl ?? null,
          imagePosition: item.imagePosition,
          imageFit: item.imageFit,
          stockQuantity: item.stockQuantity ?? null,
          categoryId: item.categoryId,
          categoryName: item.categoryName,
          itemType: item.itemType,
          sortOrder: item.sortOrder,
          priceConfigured: typeof item.priceInr === 'number' && item.priceInr > 0,
          priceInr: item.priceInr,
        })),
    }),
    [foodCategories, foodItems],
  );

  const previewFoodAdminData = useMemo<FoodMenuManagementPreviewData>(() => {
    const buildResponse = (
      nextCategories: PosFoodCategoryRecord[],
      nextItems: PosFoodItem[],
    ): FoodMenuCatalogResponse => ({
      catalogVersion: `preview-${Date.now().toString(36)}`,
      categories: nextCategories,
      items: hydrateFoodItemsWithMedia(nextItems),
      canEdit: true,
      access: {
        uid: PREVIEW_USER.uid,
        authProvider: 'FIREBASE',
        authenticated: true,
        canManageMenu: true,
      },
    });

    return {
      categories: foodCategories,
      items: foodItems,
      onSaveItem: (input: SaveFoodItemInput) => {
        const cat = foodCategories.find((c) => c.id === input.categoryId);
        const itemId =
          input.id?.trim()
          || `food-${input.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
        saveFoodItemMedia(itemId, {
          description: input.description ?? null,
          imageUrl: input.imageUrl ?? null,
          imagePosition: input.imagePosition ?? 'center',
          imageFit: input.imageFit ?? 'cover',
        });

        const existingItem = foodItems.find((item) => item.id === itemId);
        const nextRecord: PosFoodItem = {
          id: itemId,
          code: existingItem?.code ?? `FD-${String(foodItems.length + 1).padStart(2, '0')}`,
          name: input.name.trim(),
          description: input.description ?? null,
          imageUrl: input.imageUrl ?? null,
          imagePosition: input.imagePosition ?? 'center',
          imageFit: input.imageFit ?? 'cover',
          categoryId: input.categoryId,
          categoryName: cat?.name ?? 'Menu',
          categorySortOrder: cat?.sortOrder ?? 99,
          categoryIsActive: cat?.isActive ?? true,
          category: input.categoryId,
          categoryLabel: cat?.name ?? 'Menu',
          itemType: input.itemType ?? 'FOOD',
          priceInr: input.priceInr,
          sortOrder: input.sortOrder ?? foodItems.length + 1,
          isActive: input.isActive ?? true,
          updatedAtIso: new Date().toISOString(),
        };

        const exists = Boolean(existingItem);
        const nextItems = exists
          ? foodItems.map((item) => (item.id === itemId ? nextRecord : item))
          : [...foodItems, nextRecord];
        setFoodItems(nextItems);
        return buildResponse(foodCategories, nextItems);
      },
      onSaveCategory: (input: SaveFoodCategoryInput) => {
        const catId =
          input.id?.trim()
          || `cat-${input.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
        const nextCat: PosFoodCategoryRecord = {
          id: catId,
          name: input.name.trim(),
          sortOrder: input.sortOrder ?? foodCategories.length + 1,
          isActive: input.isActive ?? true,
          updatedAtIso: new Date().toISOString(),
        };
        const exists = foodCategories.some((c) => c.id === catId);
        const nextCategories = exists
          ? foodCategories.map((c) => (c.id === catId ? nextCat : c))
          : [...foodCategories, nextCat];
        const nextItems = foodItems.map((item) =>
          item.categoryId === catId
            ? {
                ...item,
                categoryName: nextCat.name,
                categoryLabel: nextCat.name,
                categorySortOrder: nextCat.sortOrder,
                categoryIsActive: nextCat.isActive,
              }
            : item,
        );
        setFoodCategories(nextCategories);
        setFoodItems(nextItems);
        return buildResponse(nextCategories, nextItems);
      },
      onArchiveItem: (input: ArchiveFoodItemInput) => {
        const nextActive = Boolean(input.restore);
        const nextItems = foodItems.map((item) =>
          item.id === input.id ? { ...item, isActive: nextActive } : item,
        );
        setFoodItems(nextItems);
        return buildResponse(foodCategories, nextItems);
      },
      onArchiveCategory: (input: ArchiveFoodCategoryInput) => {
        const nextActive = Boolean(input.restore);
        const nextCategories = foodCategories.map((c) =>
          c.id === input.id ? { ...c, isActive: nextActive } : c,
        );
        const targetReassign = input.reassignToCategoryId
          ? nextCategories.find((c) => c.id === input.reassignToCategoryId)
          : undefined;
        const nextItems = foodItems.map((item) => {
          if (item.categoryId !== input.id) return item;
          if (!nextActive && targetReassign) {
            return {
              ...item,
              categoryId: targetReassign.id,
              categoryName: targetReassign.name,
              categoryLabel: targetReassign.name,
              categorySortOrder: targetReassign.sortOrder,
              categoryIsActive: targetReassign.isActive,
            };
          }
          if (!nextActive && input.archiveItemsToo) {
            return { ...item, isActive: false, categoryIsActive: false };
          }
          return { ...item, categoryIsActive: nextActive };
        });
        setFoodCategories(nextCategories);
        setFoodItems(nextItems);
        return buildResponse(nextCategories, nextItems);
      },
    };
  }, [foodCategories, foodItems]);

  const handlePreviewCreatePosFoodBill = async (input: PosBillCreateInput): Promise<PosBill> => {
    const nowIso = new Date().toISOString();
    const todayIso = getIstDateIsoFromMs(Date.now());
    const nextNum = 101 + posBills.length;
    const billId = `preview-pos-${nextNum}`;
    const billNumber = `RD-${String(nextNum).padStart(5, '0')}`;
    const itemsById = new Map(foodItems.map((item) => [item.id, item]));

    const billFoodItems = (input.foodLines ?? []).map((entry, idx) => {
      const meta = itemsById.get(entry.foodItemId);
      const unitPrice = meta?.priceInr ?? 0;
      return {
        id: `pf-${nextNum}-${idx + 1}`,
        billId,
        foodItemId: entry.foodItemId,
        foodNameSnapshot: meta?.name ?? entry.foodItemId,
        categorySnapshot: meta?.category ?? 'snacks',
        categoryLabelSnapshot: meta?.categoryName ?? 'Menu',
        categoryIdSnapshot: meta?.categoryId ?? 'cat-snacks',
        itemTypeSnapshot: meta?.itemType ?? 'FOOD',
        quantity: entry.quantity,
        unitPriceSnapshotInr: unitPrice,
        lineTotalInr: unitPrice * entry.quantity,
        sortOrder: idx + 1,
        createdAtIso: nowIso,
      };
    });

    const foodSubtotalInr = billFoodItems.reduce((sum, line) => sum + line.lineTotalInr, 0);
    const totalAmountInr = foodSubtotalInr;
    const paymentMode = input.payment.mode ?? 'FULL_UPI';
    const cashAmountInr =
      paymentMode === 'FULL_CASH'
        ? totalAmountInr
        : paymentMode === 'PARTIAL_CASH_UPI'
          ? Math.max(0, Math.min(totalAmountInr, input.payment.cashAmountInr ?? 0))
          : 0;
    const upiAmountInr =
      paymentMode === 'FULL_UPI'
        ? totalAmountInr
        : paymentMode === 'PARTIAL_CASH_UPI'
          ? Math.max(0, totalAmountInr - cashAmountInr)
          : 0;

    const payments: PosBillPayment[] = [];
    if (cashAmountInr > 0) {
      payments.push({
        id: `pp-${nextNum}-cash`,
        billId,
        entryType: 'INITIAL',
        method: 'CASH',
        amountInr: cashAmountInr,
        received: true,
        referenceNote: input.payment.referenceNote ?? null,
        createdAtIso: nowIso,
      });
    }
    if (upiAmountInr > 0) {
      payments.push({
        id: `pp-${nextNum}-upi`,
        billId,
        entryType: 'INITIAL',
        method: 'UPI',
        amountInr: upiAmountInr,
        received: true,
        referenceNote: input.payment.referenceNote ?? null,
        createdAtIso: nowIso,
      });
    }

    const createdBill: PosBill = {
      id: billId,
      billNumber,
      businessDate: todayIso,
      customerName: input.customerName?.trim() || 'Walk-in Customer',
      customerPhone: input.customerPhone?.trim() || null,
      initialSubtotalInr: 0,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 0,
      foodSubtotalInr,
      totalAmountInr,
      paymentMode,
      paymentStatus: 'PAID',
      cashAmountInr,
      upiAmountInr,
      totalReceivedInr: totalAmountInr,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: PREVIEW_USER.displayName,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      items: [],
      foodItems: billFoodItems,
      categorySubtotals: [],
      payments,
    };

    setPosBills((prev) => [createdBill, ...prev]);
    setPosFoodCart({});
    return createdBill;
  };

  const handlePreviewCreateCombinedPosBill = async (input: PosBillCreateInput): Promise<PosBill> => {
    const pricing = calculatePosBillPricing(
      input.lines ?? [],
      liveGamingRates,
      POS_SETUPS,
      input.foodLines ?? [],
      previewPosPricingMatrix.foodItems ?? [],
    );

    const nowIso = new Date().toISOString();
    const todayIso = getIstDateIsoFromMs(Date.now());
    const nextNum = 101 + posBills.length;
    const billId = `preview-pos-${nextNum}`;
    const billNumber = `RD-${String(nextNum).padStart(5, '0')}`;
    const totalAmountInr = pricing.totalAmountInr;
    const paymentMode = input.payment.mode ?? 'FULL_UPI';
    const walletAmountInr =
      paymentMode === 'FULL_WALLET'
        ? totalAmountInr
        : paymentMode === 'PARTIAL_WALLET'
          ? Math.max(0, Math.min(totalAmountInr, Math.round(input.payment.walletAmountInr ?? 0)))
          : 0;
    const cashAmountInr =
      paymentMode === 'FULL_CASH'
        ? totalAmountInr
        : paymentMode === 'PARTIAL_CASH_UPI'
          ? Math.max(0, Math.min(totalAmountInr, input.payment.cashAmountInr ?? 0))
          : paymentMode === 'PARTIAL_WALLET'
            ? Math.max(0, Math.min(totalAmountInr - walletAmountInr, input.payment.cashAmountInr ?? 0))
            : 0;
    const upiAmountInr =
      paymentMode === 'FULL_UPI'
        ? totalAmountInr
        : paymentMode === 'PARTIAL_CASH_UPI'
          ? Math.max(0, totalAmountInr - cashAmountInr)
          : paymentMode === 'PARTIAL_WALLET'
            ? Math.max(0, totalAmountInr - walletAmountInr - cashAmountInr)
            : 0;

    let debitedMember: WalletMemberPass | null = null;
    if (walletAmountInr > 0) {
      const memberLookupId = (input.memberId || input.memberCode || '').trim().toLowerCase();
      debitedMember =
        previewWalletOverview.members.find(
          (m) => m.id.toLowerCase() === memberLookupId || m.memberCode.toLowerCase() === memberLookupId,
        ) ?? null;
      if (!debitedMember) {
        throw new Error('Select a valid Digital Wallet member card to settle via Wallet.');
      }
      if (debitedMember.status === 'BLOCKED' || debitedMember.status === 'EXPIRED') {
        throw new Error(`Member ${debitedMember.memberCode} is ${debitedMember.status} and cannot pay via Wallet.`);
      }
      if (debitedMember.balanceInr < walletAmountInr) {
        throw new Error(
          `Insufficient wallet balance for ${debitedMember.memberCode}: available ₹${debitedMember.balanceInr}, required ₹${walletAmountInr}.`,
        );
      }
    }

    const payments: PosBillPayment[] = [];
    if (walletAmountInr > 0) {
      payments.push({
        id: `pp-${nextNum}-wallet`,
        billId,
        entryType: 'INITIAL',
        method: 'WALLET',
        amountInr: walletAmountInr,
        received: true,
        referenceNote: debitedMember ? `Wallet ${debitedMember.memberCode}` : null,
        createdAtIso: nowIso,
      });
    }
    if (cashAmountInr > 0) {
      payments.push({
        id: `pp-${nextNum}-cash`,
        billId,
        entryType: 'INITIAL',
        method: 'CASH',
        amountInr: cashAmountInr,
        received: true,
        referenceNote: input.payment.referenceNote ?? null,
        createdAtIso: nowIso,
      });
    }
    if (upiAmountInr > 0) {
      payments.push({
        id: `pp-${nextNum}-upi`,
        billId,
        entryType: 'INITIAL',
        method: 'UPI',
        amountInr: upiAmountInr,
        received: true,
        referenceNote: input.payment.referenceNote ?? null,
        createdAtIso: nowIso,
      });
    }

    const createdBill: PosBill = {
      id: billId,
      billNumber,
      businessDate: todayIso,
      customerName: input.customerName?.trim() || 'Walk-in Customer',
      customerPhone: input.customerPhone?.trim() || null,
      memberId: input.memberId ?? null,
      memberCode: input.memberCode ?? null,
      initialSubtotalInr: pricing.initialSubtotalInr,
      extensionSubtotalInr: pricing.extensionSubtotalInr,
      setupSubtotalInr: pricing.setupSubtotalInr,
      foodSubtotalInr: pricing.foodSubtotalInr,
      totalAmountInr,
      paymentMode,
      paymentStatus: 'PAID',
      cashAmountInr,
      upiAmountInr,
      walletAmountInr,
      totalReceivedInr: totalAmountInr,
      currency: 'INR',
      pricingVersion: 'v1',
      version: 1,
      correctionCount: 0,
      createdBy: PREVIEW_USER.displayName,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      items: pricing.lines.map((line, idx) => ({
        id: `pi-${nextNum}-${idx + 1}`,
        billId,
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
        pricingVersionSnapshot: 'v1',
        createdAtIso: nowIso,
      })),
      foodItems: pricing.foodLines.map((line, idx) => ({
        id: `pf-${nextNum}-${idx + 1}`,
        billId,
        foodItemId: line.foodItem.id,
        foodNameSnapshot: line.foodItem.name,
        categorySnapshot: line.foodItem.category ?? 'snacks',
        categoryLabelSnapshot: line.foodItem.categoryName || line.foodItem.categoryLabel || 'Menu',
        categoryIdSnapshot: line.foodItem.categoryId ?? 'cat-snacks',
        itemTypeSnapshot: line.foodItem.itemType ?? 'FOOD',
        quantity: line.quantity,
        unitPriceSnapshotInr: line.unitPriceInr,
        lineTotalInr: line.lineTotalInr,
        sortOrder: idx + 1,
        createdAtIso: nowIso,
      })),
      categorySubtotals: pricing.categorySubtotals,
      payments,
    };

    if (debitedMember && walletAmountInr > 0) {
      const prevBal = debitedMember.balanceInr;
      const nextBal = Math.max(0, prevBal - walletAmountInr);
      const debitTx: WalletTransactionRecord = {
        id: `pw-tx-pos-${Date.now()}`,
        memberId: debitedMember.id,
        memberName: debitedMember.fullName,
        memberCode: debitedMember.memberCode,
        memberAvatarUrl: debitedMember.avatarUrl,
        direction: 'DEBIT',
        txType: 'POS_BILL_DEBIT',
        txLabel: `POS Bill ${billNumber}`,
        status: 'COMPLETED',
        amountInr: walletAmountInr,
        previousBalanceInr: prevBal,
        balanceAfterInr: nextBal,
        paymentMethod: 'WALLET',
        referenceType: 'POS_BILL',
        referenceId: billId,
        referenceLabel: billNumber,
        occurredAtIso: nowIso,
      };
      setPreviewWalletOverview((prev) => ({
        ...prev,
        members: prev.members.map((m) =>
          m.id === debitedMember!.id ? { ...m, balanceInr: nextBal, updatedAtIso: nowIso } : m,
        ),
        recentTransactions: [debitTx, ...prev.recentTransactions].slice(0, 14),
        pool: {
          ...prev.pool,
          totalWalletPoolInr: Math.max(0, prev.pool.totalWalletPoolInr - walletAmountInr),
        },
      }));
    }

    setPosBills((prev) => [createdBill, ...prev]);
    return createdBill;
  };

  const filteredPreviewPosBills = useMemo(() => {
    const todayIso = getIstDateIsoFromMs(nowMs);
    const yesterdayIso = getIstDateIsoFromMs(nowMs - 86_400_000);
    return posBills.filter((bill) => {
      const range = posBillsFilter.dateRange ?? 'last7days';
      if (range === 'today' && bill.businessDate !== todayIso) return false;
      if (range === 'yesterday' && bill.businessDate !== yesterdayIso) return false;
      if (range === 'custom') {
        if (posBillsFilter.startDate && bill.businessDate < posBillsFilter.startDate) return false;
        if (posBillsFilter.endDate && bill.businessDate > posBillsFilter.endDate) return false;
      }
      if (posBillsFilter.paymentMode && posBillsFilter.paymentMode !== 'ALL' && bill.paymentMode !== posBillsFilter.paymentMode) {
        return false;
      }
      if (posBillsFilter.setupId && posBillsFilter.setupId !== 'ALL') {
        if (!bill.items.some((i) => i.setupId === posBillsFilter.setupId)) return false;
      }
      const sq = (posBillsFilter.setupQuery ?? '').trim().toLowerCase();
      if (sq) {
        const matchedSetup = bill.items.some(
          (i) =>
            i.setupNameSnapshot.toLowerCase().includes(sq)
            || i.categoryLabelSnapshot.toLowerCase().includes(sq),
        );
        if (!matchedSetup) return false;
      }
      const cq = (posBillsFilter.customerQuery ?? '').trim().toLowerCase();
      if (cq) {
        const hit =
          bill.billNumber.toLowerCase().includes(cq)
          || bill.customerName.toLowerCase().includes(cq)
          || (bill.customerPhone ?? '').toLowerCase().includes(cq)
          || (bill.memberCode ?? '').toLowerCase().includes(cq);
        if (!hit) return false;
      }
      return true;
    });
  }, [posBills, posBillsFilter, nowMs]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const summary: DashboardSummary = useMemo(
    () => ({
      activeSessionsCount: sessions.length,
      endingSoonCount: 1,
      upcomingBookingsCount: bookings.length,
      availableSetupsCount: Math.max(0, 16 - sessions.length),
      totalSetupsCount: 16,
      conflictsCount: 0,
      lastUpdated: new Date(nowMs).toISOString(),
    }),
    [sessions.length, bookings.length, nowMs],
  );

  const analyticsMetrics = useMemo(
    () => computeBusinessAnalytics(PREVIEW_HISTORY, PREVIEW_FINANCIALS),
    [],
  );

  const handleTogglePause = (sessionId: string) => {
    setSessions((prev) =>
      prev.map((item) =>
        item.id === sessionId
          ? {
              ...item,
              isPaused: !item.isPaused,
              status: item.status === 'paused' ? 'active' : 'paused',
            }
          : item,
      ),
    );
  };

  const handlePreviewStartBooking = (bookingId: string) => {
    const startMs = Date.now();
    const startIso = new Date(startMs).toISOString();
    const target = bookings.find((b) => b.id === bookingId);
    if (!target) return;

    const groupTargets = target.groupId
      ? bookings.filter((b) => b.groupId === target.groupId)
      : [target];

    const createdSessions: GameSession[] = [];
    const sessionIdByBooking = new Map<string, string>();
    const endIsoByBooking = new Map<string, string>();

    groupTargets.forEach((bk) => {
      const durationMin = Math.max(15, Number(bk.durationMinutes || 60));
      const endIso = new Date(startMs + durationMin * 60_000).toISOString();
      const newSessionId = `preview-sess-bk-${bk.id}`;
      sessionIdByBooking.set(bk.id, newSessionId);
      endIsoByBooking.set(bk.id, endIso);

      createdSessions.push({
        id: newSessionId,
        stationId: bk.stationId,
        stationName: bk.stationName,
        stationLabel: bk.stationName,
        setupTypeId: bk.setupTypeId,
        setupTitle: bk.setupTitle,
        platform: bk.platform,
        stationCategory: bk.setupTypeId,
        customerName: bk.customerName || 'Customer',
        customerPhone: bk.customerPhone ?? undefined,
        playerCount: Math.max(1, Number(bk.playerCount || 1)),
        initialPlayerCount: Math.max(1, Number(bk.playerCount || 1)),
        durationMinutes: durationMin,
        plannedDurationMinutes: durationMin,
        mode: 'FIXED',
        status: 'active',
        isPaused: false,
        startTime: startIso,
        actualStartTime: startIso,
        endTime: endIso,
        currentEndTime: endIso,
        totalPauseSeconds: 0,
        tokenDisplay: bk.tokenDisplay ?? 'T-020',
        foodOrders: [],
        extensions: [],
        playerChanges: [],
        pauseIntervals: [],
        createdAt: startIso,
        updatedAt: startIso,
      } as unknown as GameSession);
    });

    const replacedStationIds = new Set(createdSessions.map((s) => s.stationId));
    setSessions((prev) => [
      ...createdSessions,
      ...prev.filter((s) => !replacedStationIds.has(s.stationId)),
    ]);

    setBookings((prev) =>
      prev.map((item) => {
        const linkedSessionId = sessionIdByBooking.get(item.id);
        if (!linkedSessionId) return item;
        return {
          ...item,
          status: 'ACTIVE',
          sessionId: linkedSessionId,
          actualStartTime: startIso,
          scheduledEndTime: endIsoByBooking.get(item.id) ?? item.scheduledEndTime,
          updatedAt: startIso,
        };
      }),
    );

    setStatusNotice(`Live session timer started for ${target.customerName || 'Customer'}.`);
  };

  const handleNavigate = (view: FullAppRoute | string, entityId?: string) => {
    setStatusNotice(null);
    const next = view as FullAppRoute;
    if (entityId) {
      if (next === 'history-session-detail') {
        setHistorySessionId(entityId);
      } else if (next === 'history-food-order-detail') {
        setHistoryOrderId(entityId);
      } else if (next === 'booking-detail' || next === 'booking-edit') {
        setDetailBookingId(entityId);
      } else if (next === 'pos-bill-detail') {
        setSelectedPosBillId(entityId);
      } else if (next === 'settings-digital-wallet') {
        setWalletInitialMemberId(entityId);
      } else {
        setDetailSessionId(entityId);
      }
    } else if (next === 'settings-digital-wallet') {
      setWalletInitialMemberId(null);
    }
    if (next === 'settings-digital-wallet' && currentView !== 'settings-digital-wallet') {
      setWalletReturnRoute(currentView);
    } else if (next !== 'settings-digital-wallet') {
      setWalletInitialTab('home');
      setWalletInitialMemberId(null);
    }
    setCurrentView(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const previewConsolidatedFood = useMemo<ConsolidatedSessionFoodSummary | undefined>(() => {
    if (!previewEndSession) return undefined;
    return {
      sessionId: previewEndSession.id,
      bookingId: previewEndSession.bookingId ?? null,
      bookingGroupId: null,
      bookingFoodAlreadyClaimedByBillNumber: null,
      hasFood: true,
      foodSubtotalInr: 510,
      canFinalize: true,
      blockingIssues: [],
      gameChargeInr: 400,
      lines: [
        {
          foodItemId: 'preview-food-fries',
          foodName: 'Peri-Peri Fries',
          category: 'SNACKS',
          categoryLabel: 'Snacks',
          categoryId: 'cat-snacks',
          categoryName: 'Snacks',
          itemType: 'FOOD',
          bookingQuantity: 1,
          sessionQuantity: 0,
          quantity: 1,
          unitPriceInr: 180,
          lineTotalInr: 180,
          isActive: true,
          isPriceConfigured: true,
          issueReason: null,
          sourceBookingId: null,
          sourceSessionOrderIds: [],
        },
        {
          foodItemId: 'preview-food-coffee',
          foodName: 'Cold Coffee',
          category: 'BEVERAGES',
          categoryLabel: 'Beverages',
          categoryId: 'cat-beverages',
          categoryName: 'Beverages',
          itemType: 'FOOD',
          bookingQuantity: 0,
          sessionQuantity: 2,
          quantity: 2,
          unitPriceInr: 120,
          lineTotalInr: 240,
          isActive: true,
          isPriceConfigured: true,
          issueReason: null,
          sourceBookingId: null,
          sourceSessionOrderIds: ['preview-order-1'],
        },
        {
          foodItemId: 'preview-addon-grips',
          foodName: 'Controller Grips',
          category: 'ADD_ONS',
          categoryLabel: 'Add-Ons',
          categoryId: 'cat-addons',
          categoryName: 'Add-Ons',
          itemType: 'ADD_ON',
          bookingQuantity: 0,
          sessionQuantity: 1,
          quantity: 1,
          unitPriceInr: 90,
          lineTotalInr: 90,
          isActive: true,
          isPriceConfigured: true,
          issueReason: null,
          sourceBookingId: null,
          sourceSessionOrderIds: ['preview-order-2'],
        },
      ],
    };
  }, [previewEndSession]);

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-primary)' }}>
      <MainLayout
        currentView={currentView}
        onSelectView={(view) => handleNavigate(view)}
        isOnline={true}
        socketConnected={true}
        activeSessionsCount={sessions.length}
        conflictsCount={0}
        previewUser={PREVIEW_USER}
        forceHideMobileNav={
          shouldHideGlobalNavInPos(currentView) || (currentView === 'operations' && isOpsDetailOpen)
        }
        onSignOut={() => {
          window.location.href = '/';
        }}
      >
        {statusNotice && (
          <div className="pos-info-banner" role="status" style={{ marginBottom: '0.9rem' }}>
            <span>{statusNotice}</span>
          </div>
        )}

        {currentView === 'dashboard' && (
          <DashboardView
            systemStatus={PREVIEW_SYSTEM_STATUS}
            onNavigate={handleNavigate}
            previewUser={PREVIEW_USER}
            previewData={{
              summary,
              sessions,
              bookings,
              financials: PREVIEW_FINANCIALS,
              conflictsCount: 0,
              now: nowMs,
            }}
          />
        )}

        {currentView === 'sessions' && (
          <ActiveSessionsView
            onNavigate={handleNavigate}
            onOpenBooking={() => handleNavigate('new-session')}
            onSelectSessionDetail={(id) => handleNavigate('session-detail', id)}
            onOpenFoodItems={(session) =>
              setStatusNotice(`Food & Billing opened for ${session.stationName} (${session.tokenDisplay || 'Live'}).`)
            }
            previewSessions={sessions}
            previewNow={nowMs}
            previewBookings={bookings}
            onPreviewPauseToggle={handleTogglePause}
          />
        )}

        {currentView === 'session-detail' && (
          <SessionDetailView
            sessionId={detailSessionId}
            onBack={() => handleNavigate('sessions')}
            previewSessions={sessions}
            previewNow={nowMs}
            previewBookings={bookings}
            onStartSessionForStation={(stationId) => {
              setStatusNotice(`New session opened for station ${stationId}.`);
              handleNavigate('new-session');
            }}
            onBookStation={(stationId) => {
              setStatusNotice(`Booking flow opened for station ${stationId}.`);
              handleNavigate('new-session');
            }}
            onPreviewAction={(action, session) => {
              if (action === 'pause' || action === 'resume') {
                handleTogglePause(session.id);
              } else if (action === 'extend') {
                setPreviewExtendSession(session);
              } else if (action === 'players') {
                setPreviewPlayerSession(session);
              } else if (action === 'transfer') {
                setPreviewTransferSession(session);
              } else if (action === 'edit-time') {
                setPreviewEditStartSession(session);
              } else if (action === 'end') {
                setPreviewEndSession(session);
              }
            }}
          />
        )}

        {currentView === 'new-session' && (
          <NewSessionView
            onNavigate={(view) => {
              setPreselectedSessionStationId(undefined);
              handleNavigate(view as FullAppRoute);
            }}
            preselectedStationId={preselectedSessionStationId}
            previewData={{
              sessions,
              bookings,
              members: previewWalletOverview.members,
              nowMs,
              onPreviewStart: (payload) => {
                const startIso = new Date(nowMs).toISOString();
                const endIso =
                  payload.mode === 'OPEN_TIMER'
                    ? ''
                    : new Date(nowMs + payload.plannedDurationMinutes * 60_000).toISOString();
                const tokenDisplay = `RD-${cryptoRandomIntInclusive(100, 999)}`;
                const createdSessions: GameSession[] = payload.stations.map((st, idx) => {
                  const stInfo = INITIAL_STATIONS.find((s) => s.id === st.stationId);
                  return {
                    id: `preview-sess-${nowMs}-${idx + 1}`,
                    stationId: st.stationId,
                    stationName: stInfo?.name || st.stationId,
                    stationLabel: stInfo?.label || st.stationId,
                    setupTypeId: stInfo?.setupTypeId || 'tv50_ps5',
                    setupTitle: stInfo?.type || 'Console Setup',
                    platform: stInfo?.platform || 'Console',
                    playerCount: st.playerCount,
                    initialPlayerCount: st.playerCount,
                    actualStartTime: startIso,
                    startTime: startIso,
                    endTime: endIso,
                    plannedDurationMinutes: payload.plannedDurationMinutes,
                    durationMinutes: payload.plannedDurationMinutes,
                    mode: payload.mode,
                    currentEndTime: endIso,
                    finalEndTime: null,
                    isPaused: false,
                    currentPauseStart: null,
                    totalPauseSeconds: 0,
                    status: 'active',
                    customerName: payload.customerName || 'Customer',
                    customerPhone: payload.customerPhone || undefined,
                    memberId: payload.memberId ?? null,
                    memberCode: payload.memberCode ?? null,
                    startMethod: 'MANUAL',
                    bookingId: null,
                    groupId: payload.stations.length > 1 ? `grp_preview_sess_${nowMs}` : null,
                    extensions: [],
                    playerChanges: [],
                    pauseIntervals: [],
                    tokenDisplay,
                    createdAt: startIso,
                    updatedAt: startIso,
                  };
                });
                setSessions((prev) => [...createdSessions, ...prev]);
                setStatusNotice(
                  `Started ${payload.mode === 'OPEN_TIMER' ? 'Open Timer' : 'Fixed Session'} on ${payload.stations.length} setup(s).`,
                );
                return { tokenDisplay };
              },
            }}
          />
        )}

        {currentView === 'operations' && (
          <OperationsBoardView
            onNavigate={(view, entityOrPrefill) => {
              if (view === 'session-detail' && typeof entityOrPrefill === 'string') {
                handleNavigate('session-detail', entityOrPrefill);
                return;
              }
              if (view === 'booking-detail' && typeof entityOrPrefill === 'string') {
                handleNavigate('booking-detail', entityOrPrefill);
                return;
              }
              if (view === 'new-session') {
                setPreselectedSessionStationId(
                  entityOrPrefill && typeof entityOrPrefill === 'object' ? entityOrPrefill.stationId : undefined,
                );
                handleNavigate('new-session');
                return;
              }
              if (view === 'new-booking') {
                if (entityOrPrefill && typeof entityOrPrefill === 'object') {
                  setPreviewBookingPrefill(entityOrPrefill as OperationsBookingPrefill);
                }
                handleNavigate('new-booking');
                return;
              }
              handleNavigate(view as FullAppRoute);
            }}
            onOpenNewSession={(stationId) => {
              setPreselectedSessionStationId(stationId);
              handleNavigate('new-session');
            }}
            onOpenNewBooking={(prefill) => {
              setPreviewBookingPrefill(prefill);
              handleNavigate('new-booking');
            }}
            onDetailOpenChange={setIsOpsDetailOpen}
            previewData={{
              sessions,
              bookings,
              nowMs,
              onRefresh: () => setStatusNotice('Operations Board refreshed from live counters.'),
              onTogglePause: handleTogglePause,
              onSessionAction: (action, session) => {
                if (action === 'extend') {
                  setPreviewExtendSession(session);
                } else if (action === 'players') {
                  setPreviewPlayerSession(session);
                } else if (action === 'transfer') {
                  setPreviewTransferSession(session);
                } else if (action === 'edit-time') {
                  setPreviewEditStartSession(session);
                } else if (action === 'end') {
                  setPreviewEndSession(session);
                } else if (action === 'food') {
                  setStatusNotice(
                    `Food Orders & Bill opened for ${getPublicSetupName(session.stationId, session.stationName)} (${session.tokenDisplay || 'Live'}).`,
                  );
                }
              },
              onPreviewStartSession: (payload) => {
                const startMs = Date.now();
                const startIso = new Date(startMs).toISOString();
                const endIso = new Date(startMs + payload.durationMinutes * 60_000).toISOString();
                const setupMeta = POS_SETUPS.find((s) => s.id === payload.stationId);
                const tokenDisplay = `T-${cryptoRandomIntInclusive(100, 998)}`;
                const createdSession: GameSession = {
                  id: `preview-sess-${startMs}`,
                  stationId: payload.stationId,
                  stationName: payload.stationName,
                  stationLabel: payload.stationName,
                  setupTypeId: setupMeta?.category ?? '50_ps5',
                  setupTitle: setupMeta?.categoryLabel ?? 'Gaming Setup',
                  platform: setupMeta?.platform ?? 'PS5',
                  stationCategory: setupMeta?.category ?? '50_ps5',
                  customerName: payload.customerName || 'Walk-in Guest',
                  customerPhone: payload.customerPhone || undefined,
                  playerCount: Math.max(1, payload.playerCount),
                  initialPlayerCount: Math.max(1, payload.playerCount),
                  durationMinutes: payload.durationMinutes,
                  plannedDurationMinutes: payload.durationMinutes,
                  mode: 'FIXED',
                  status: 'active',
                  isPaused: false,
                  startTime: startIso,
                  actualStartTime: startIso,
                  endTime: endIso,
                  currentEndTime: endIso,
                  totalPauseSeconds: 0,
                  tokenDisplay,
                  foodOrders: [],
                  extensions: [],
                  playerChanges: [],
                  pauseIntervals: [],
                  createdAt: startIso,
                  updatedAt: startIso,
                } as unknown as GameSession;
                setSessions((prev) => [
                  createdSession,
                  ...prev.filter((s) => s.stationId !== payload.stationId),
                ]);
                setStatusNotice(
                  `Started session on ${getPublicSetupName(payload.stationId, payload.stationName)} (${tokenDisplay}).`,
                );
                return { session: createdSession, tokenDisplay };
              },
              onPreviewReserveSlot: (payload) => {
                const startMs = new Date(payload.scheduledStartTime).getTime();
                const endIso = new Date(startMs + payload.durationMinutes * 60_000).toISOString();
                const setupMeta = POS_SETUPS.find((s) => s.id === payload.stationId);
                const tokenDisplay = `BK-${cryptoRandomIntInclusive(100, 998)}`;
                const nowIso = new Date(nowMs).toISOString();
                const createdBooking: BookingRecord = {
                  id: `preview-bk-${Date.now()}`,
                  stationId: payload.stationId,
                  stationName: payload.stationName,
                  stationLabel: payload.stationName,
                  setupTypeId: payload.setupTypeId || setupMeta?.category || '50_ps5',
                  setupTitle: setupMeta?.categoryLabel ?? 'Gaming Setup',
                  platform: setupMeta?.platform ?? 'PS5',
                  playerCount: Math.max(1, payload.playerCount),
                  customerName: payload.customerName || 'Guest',
                  customerPhone: payload.customerPhone || undefined,
                  scheduledDate: getIstDateIsoFromMs(startMs),
                  scheduledStartTime: payload.scheduledStartTime,
                  scheduledEndTime: endIso,
                  durationMinutes: payload.durationMinutes,
                  status: 'SCHEDULED',
                  mode: 'FIXED',
                  tokenDisplay,
                  foodItems: [],
                  paymentStatus: 'UNPAID',
                  createdAt: nowIso,
                  updatedAt: nowIso,
                };
                setBookings((prev) => [createdBooking, ...prev]);
                setStatusNotice(
                  `Reserved ${getPublicSetupName(payload.stationId, payload.stationName)} (${tokenDisplay}).`,
                );
                return { booking: createdBooking, tokenDisplay };
              },
            }}
          />
        )}

        {currentView === 'availability' && (
          <LiveAvailabilityView
            onNavigate={(view, prefill) => {
              if (view === 'session-detail' && typeof prefill === 'string') {
                setDetailSessionId(prefill);
                handleNavigate('session-detail', prefill);
                return;
              }
              if (view === 'booking-detail' && typeof prefill === 'string') {
                setDetailBookingId(prefill);
                handleNavigate('booking-detail', prefill);
                return;
              }
              if (view === 'new-session') {
                handleNavigate('new-session');
                return;
              }
              handleNavigate(view as FullAppRoute);
            }}
            previewData={{
              sessions,
              bookings,
              nowMs,
              onRefresh: () => setStatusNotice('Live availability refreshed.'),
            }}
          />
        )}

        {(currentView === 'settings' || currentView === 'tools') && (
          <SettingsView
            onNavigate={handleNavigate}
            systemStatus={PREVIEW_SYSTEM_STATUS}
            conflictsCount={0}
            previewUser={PREVIEW_USER}
            onSignOut={() => {
              window.location.href = '/';
            }}
          />
        )}

        {currentView === 'settings-hardware' && (
          <HardwareSettingsView onNavigate={handleNavigate} />
        )}

        {currentView === 'profile' && (
          <ProfileView
            onNavigate={handleNavigate}
            onSignOut={() => {
              window.location.href = '/';
            }}
            isOnline={true}
            previewUser={PREVIEW_USER}
          />
        )}

        {currentView === 'profile-edit' && (
          <ProfileEditView onNavigate={handleNavigate} previewUser={PREVIEW_USER} />
        )}

        {currentView === 'settings-notifications' && (
          <NotificationsSettingsView onNavigate={handleNavigate} previewUser={PREVIEW_USER} />
        )}

        {currentView === 'settings-preferences' && (
          <PreferencesSettingsView onNavigate={handleNavigate} previewUser={PREVIEW_USER} />
        )}

        {currentView === 'settings-security' && (
          <SecuritySettingsView
            onNavigate={handleNavigate}
            previewUser={PREVIEW_USER}
            onSignOut={() => {
              window.location.href = '/';
            }}
          />
        )}

        {currentView === 'settings-payments' && (
          <PaymentMethodsView onNavigate={handleNavigate} />
        )}

        {currentView === 'settings-digital-wallet' && (
          <DigitalWalletHomeView
            onNavigate={handleNavigate}
            onBack={() => {
              setWalletInitialMemberId(null);
              setWalletInitialTab('home');
              handleNavigate(walletReturnRoute);
            }}
            previewAdapter={previewWalletAdapter}
            staffUid={PREVIEW_USER.uid}
            initialTab={walletInitialTab}
            initialMemberId={walletInitialMemberId}
          />
        )}

        {currentView === 'settings-setups' && (
          <GamingSetupsManageView onNavigate={handleNavigate} previewAllowAdmin={true} />
        )}

        {currentView === 'settings-devices' && (
          <DeviceLinksSyncView onNavigate={handleNavigate} systemStatus={PREVIEW_SYSTEM_STATUS} />
        )}

        {currentView === 'settings-help' && (
          <HelpSupportView onNavigate={handleNavigate} />
        )}

        {currentView === 'settings-about' && (
          <AboutRdView onNavigate={handleNavigate} />
        )}

        {currentView === 'history' && (
          <HistoryView
            onNavigate={handleNavigate}
            previewRecords={PREVIEW_HISTORY}
          />
        )}

        {currentView === 'history-session-detail' && (
          <HistorySessionDetailView
            sessionId={historySessionId}
            previewRecords={PREVIEW_HISTORY}
            onNavigate={handleNavigate}
          />
        )}

        {currentView === 'history-food-orders' && (
          <HistoryFoodOrdersView
            onNavigate={handleNavigate}
            previewRecords={PREVIEW_HISTORY}
          />
        )}

        {currentView === 'history-food-order-detail' && (
          <HistoryFoodOrderDetailView
            orderId={historyOrderId}
            previewRecords={PREVIEW_HISTORY}
            onNavigate={handleNavigate}
          />
        )}

        {currentView === 'analytics' && (
          <AnalyticsDashboardCanvas
            period={analyticsPeriod}
            onPeriodChange={setAnalyticsPeriod}
            metrics={analyticsMetrics}
            activeSessionsCount={sessions.length}
            totalSetupsCount={16}
            loading={false}
            error={null}
            onRefresh={() => setStatusNotice('Analytics refreshed from live counters.')}
            onNavigate={(view) => handleNavigate(view)}
          />
        )}

        {currentView === 'pos-bills' && (
          <div className="pos-bills-page view-container">
            <PosHomeView
              bills={posBills}
              loading={false}
              onAddSale={() => {
                setPreselectedPosMember(null);
                handleNavigate('pos-new-sale');
              }}
              onOpenTodaysCollection={() => handleNavigate('pos-collection')}
              onSelectBill={(bill) => {
                setPosBillReturnRoute('pos-bills');
                handleNavigate('pos-bill-detail', bill.id);
              }}
              onDirectPrintBill={(bill) =>
                `Sent 58mm thermal receipt for ${bill.billNumber} (RD GAME ZONE · NO GAMER NO ENTRY).`
              }
            />
          </div>
        )}

        {currentView === 'pos-collection' && (
          <div className="pos-bills-page view-container">
            <PosTodaysCollectionView
              bills={posBills}
              loading={false}
              onBackToPosHome={() => handleNavigate('pos-bills')}
              onSelectBill={(bill) => {
                setPosBillReturnRoute('pos-collection');
                handleNavigate('pos-bill-detail', bill.id);
              }}
              onRefresh={() => setStatusNotice("Today's POS collection refreshed.")}
            />
          </div>
        )}

        {currentView === 'pos-new-sale' && (
          <div className="pos-bills-page view-container">
            <PosBillBuilder
              pricingMatrix={previewPosPricingMatrix}
              pricingLoading={false}
              pricingError={null}
              onRetryPricing={() => setStatusNotice('POS pricing matrix synced.')}
              onBillCreated={(bill) => {
                setSelectedPosBillId(bill.id);
                setStatusNotice(`Created bill ${bill.billNumber} (₹${bill.totalAmountInr}).`);
              }}
              onViewBill={(bill) => {
                setPosBillReturnRoute('pos-bills');
                handleNavigate('pos-bill-detail', bill.id);
              }}
              onOpenAllBills={() => handleNavigate('pos-all-bills')}
              onBackToPosHome={() => handleNavigate('pos-bills')}
              onOpenFoodCounter={() => handleNavigate('pos-food')}
              onManageMenu={() => handleNavigate('food-menu')}
              onManageRates={() => handleNavigate('settings-setups')}
              previewMembers={previewWalletOverview.members}
              previewMemberTransactions={previewWalletOverview.recentTransactions}
              walletSplitSupported={true}
              preselectedMember={preselectedPosMember}
              onConsumePreselectedMember={() => setPreselectedPosMember(null)}
              onTopupMember={handlePreviewTopupMember}
              onOpenWalletProfile={(member) => handleNavigate('settings-digital-wallet', member.id)}
              onUnresolvedCreate={() => {}}
              sessions={sessions}
              bookings={bookings}
              nowMs={nowMs}
              sessionsLoaded={true}
              onViewLiveSessions={() => handleNavigate('live-sessions')}
              onStartSessionOverride={async (payload) => {
                const startIso = new Date(nowMs).toISOString();
                const endIso = new Date(nowMs + payload.durationMinutes * 60_000).toISOString();
                const tokenDisplay = `RD-${cryptoRandomIntInclusive(100, 999)}`;
                const createdSessions: GameSession[] = payload.setups.map((st, idx) => {
                  const stInfo = INITIAL_STATIONS.find((s) => s.id === st.stationId);
                  const sessionId = `preview-sess-${nowMs}-${idx + 1}`;
                  const foodOrders =
                    idx === 0
                      ? payload.preOrderFoodItems.map((entry, foodIdx) => {
                          const unitPrice = entry.foodItem.priceInr ?? 0;
                          return {
                            id: `preview-preorder-${nowMs}-${foodIdx + 1}`,
                            sessionId,
                            foodItemId: entry.foodItem.id,
                            foodName: entry.foodItem.name,
                            category: entry.foodItem.category,
                            categoryLabel: entry.foodItem.categoryLabel,
                            categoryIdSnapshot: entry.foodItem.categoryId || entry.foodItem.category,
                            itemTypeSnapshot: entry.foodItem.itemType,
                            quantity: entry.quantity,
                            source: 'SESSION' as const,
                            orderKind: 'PRE_ORDER' as const,
                            unitPriceInr: unitPrice,
                            lineTotalInr: Math.round(unitPrice * entry.quantity),
                            paymentStatus: 'UNPAID' as const,
                            paidAmountInr: 0,
                            createdAt: startIso,
                            updatedAt: startIso,
                          };
                        })
                      : [];
                  return {
                    id: sessionId,
                    stationId: st.stationId,
                    stationName: stInfo?.name || st.stationName,
                    stationLabel: stInfo?.label || st.stationCode,
                    setupTypeId: stInfo?.setupTypeId || 'tv50_ps5',
                    setupTitle: stInfo?.type || 'Console Setup',
                    platform: stInfo?.platform || 'Console',
                    playerCount: st.playerCount,
                    initialPlayerCount: st.playerCount,
                    actualStartTime: startIso,
                    startTime: startIso,
                    endTime: endIso,
                    plannedDurationMinutes: payload.durationMinutes,
                    durationMinutes: payload.durationMinutes,
                    mode: 'FIXED',
                    currentEndTime: endIso,
                    finalEndTime: null,
                    isPaused: false,
                    currentPauseStart: null,
                    totalPauseSeconds: 0,
                    status: 'active',
                    customerName: payload.customerName || 'Walk-in Customer',
                    customerPhone: payload.customerPhone || undefined,
                    memberId: payload.memberId ?? null,
                    memberCode: payload.memberCode ?? null,
                    startMethod: 'MANUAL',
                    bookingId: null,
                    groupId: payload.setups.length > 1 ? `grp_preview_pos_${nowMs}` : null,
                    extensions: [],
                    playerChanges: [],
                    pauseIntervals: [],
                    foodOrders,
                    hasUnbilledFood: foodOrders.length > 0,
                    tokenDisplay,
                    createdAt: startIso,
                    updatedAt: startIso,
                  };
                });
                setSessions((prev) => [...createdSessions, ...prev]);
                setStatusNotice(
                  `Started Fixed-Time session ${tokenDisplay} on ${createdSessions.length} setup(s). No final bill created.`,
                );
                return { tokenDisplay, sessionCount: createdSessions.length };
              }}
              onCreateBillOverride={handlePreviewCreateCombinedPosBill}
              onAutoPrintOverride={async (bill, isReprint) => ({
                printedDirect: true,
                message: isReprint
                  ? `Reprinted 58mm thermal receipt for ${bill.billNumber}.`
                  : `Printed 58mm thermal receipt for ${bill.billNumber} (RD GAME ZONE · NO GAMER NO ENTRY).`,
              })}
            />
          </div>
        )}

        {currentView === 'pos-all-bills' && (
          <div className="pos-bills-page view-container">
            <header className="pos-header-bar">
              <div className="pos-header-copy">
                <span className="pos-kicker">SETTINGS · POS MANAGEMENT</span>
                <h1 className="pos-title">POS Bills</h1>
                <p className="pos-subtitle">
                  Standalone POS bill history, search, Cash &amp; UPI filters, and 58mm thermal printing.
                </p>
              </div>
              <div className="pos-header-controls">
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={() => handleNavigate('settings')}
                >
                  <ArrowLeft size={14} />
                  <span>Settings</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary compact"
                  onClick={() => handleNavigate('pos-new-sale')}
                >
                  <Plus size={14} />
                  <span>Add Sale</span>
                </button>
              </div>
            </header>

            <PosHistoryTable
              bills={filteredPreviewPosBills}
              loading={false}
              filter={posBillsFilter}
              page={1}
              totalCount={filteredPreviewPosBills.length}
              totalPages={1}
              onChangeFilter={(patch) => setPosBillsFilter((prev) => ({ ...prev, ...patch }))}
              onSelectBill={(bill) => {
                setPosBillReturnRoute('pos-all-bills');
                handleNavigate('pos-bill-detail', bill.id);
              }}
              onDirectPrintBill={(bill) =>
                `Sent 58mm thermal receipt for ${bill.billNumber} (RD GAME ZONE · NO GAMER NO ENTRY).`
              }
            />
          </div>
        )}

        {currentView === 'pos-food' && (
          <PosFoodCatalogueView
            items={foodItems}
            categories={foodCategories}
            cart={posFoodCart}
            onChangeCart={setPosFoodCart}
            onBackToPos={() => handleNavigate('pos-bills')}
            onOpenCart={() => handleNavigate('pos-cart')}
            onOpenCheckout={() => handleNavigate('pos-checkout')}
            onManageMenu={() => handleNavigate('food-menu')}
          />
        )}

        {currentView === 'pos-cart' && (
          <PosFoodCartView
            items={foodItems}
            cart={posFoodCart}
            onChangeCart={setPosFoodCart}
            onBackToCatalogue={() => handleNavigate('pos-food')}
            onProceedToCheckout={() => handleNavigate('pos-checkout')}
          />
        )}

        {currentView === 'pos-checkout' && (
          <PosFoodCheckoutView
            items={foodItems}
            cart={posFoodCart}
            onBackToCart={() => handleNavigate('pos-cart')}
            onBackToCatalogue={() => handleNavigate('pos-food')}
            onSubmitPosFoodBill={handlePreviewCreatePosFoodBill}
            onBillCompleted={(bill) => {
              setSelectedPosBillId(bill.id);
              setStatusNotice(`POS Food Bill ${bill.billNumber} created (₹${bill.totalAmountInr}).`);
              handleNavigate('pos-bill-detail', bill.id);
            }}
          />
        )}

        {currentView === 'food-menu' && (
          <FoodMenuManagementView
            onBack={() => handleNavigate('dashboard')}
            onOpenPos={() => handleNavigate('pos-food')}
            previewData={previewFoodAdminData}
          />
        )}

        {currentView === 'pos-bill-detail' && (
          <div className="pos-bills-page view-container">
            <PosBillDetailView
              billId={selectedPosBillId}
              initialBill={posBills.find((b) => b.id === selectedPosBillId) ?? posBills[0]}
              onBack={() => handleNavigate(posBillReturnRoute)}
              onPrintBill={(bill) =>
                `Sent 58mm thermal receipt for ${bill.billNumber} (RD GAME ZONE · NO GAMER NO ENTRY).`
              }
              onDeleteBill={(bill) => setDeletingPosBill(bill)}
              onOpenWalletProfile={(memberIdOrCode) =>
                handleNavigate('settings-digital-wallet', memberIdOrCode)
              }
            />
          </div>
        )}

        {currentView === 'pos-financials' && (
          <div className="pos-bills-page view-container">
            <header className="pos-header-bar">
              <div className="pos-header-copy">
                <span className="pos-kicker">SETTINGS · POS MANAGEMENT</span>
                <h1 className="pos-title">POS Financials</h1>
                <p className="pos-subtitle">
                  Standalone counter sales, Cash &amp; UPI reconciliation, setup &amp; food breakdowns, and reports.
                </p>
              </div>
              <div className="pos-header-controls">
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={() => handleNavigate('settings')}
                >
                  <ArrowLeft size={14} />
                  <span>Settings</span>
                </button>
              </div>
            </header>
            <PosFinancialsView
              financials={PREVIEW_FINANCIALS}
              loading={false}
              error={null}
              filter={posFinancialFilter}
              onChangeFilter={setPosFinancialFilter}
              onRefresh={() => setStatusNotice('POS Financials refreshed from live counter ledger.')}
              onInspectDateBills={(dateStr) => {
                setPosBillsFilter((prev) => ({
                  ...prev,
                  dateRange: 'custom',
                  startDate: dateStr,
                  endDate: dateStr,
                  page: 1,
                }));
                handleNavigate('pos-all-bills');
              }}
              onOpenFoodRevenue={(cat) => {
                setPosFoodCategoryFilter(cat);
                handleNavigate('pos-financials-food');
              }}
              onOpenSetupRevenue={(cat) => {
                setPosSetupCategoryFilter(cat);
                handleNavigate('pos-financials-setup');
              }}
              onOpenExports={() => handleNavigate('pos-financials-exports')}
              onOpenAllBills={() => handleNavigate('pos-all-bills')}
            />
          </div>
        )}

        {currentView === 'pos-financials-food' && (
          <div className="view-container">
            <PosFoodRevenueView
              financials={PREVIEW_FINANCIALS}
              loading={false}
              error={null}
              filter={posFinancialFilter}
              initialCategoryFilter={posFoodCategoryFilter}
              onChangeFilter={setPosFinancialFilter}
              onRefresh={() => setStatusNotice('Food & Add-ons Revenue refreshed.')}
              onBack={() => handleNavigate('pos-financials')}
            />
          </div>
        )}

        {currentView === 'pos-financials-setup' && (
          <div className="view-container">
            <PosSetupRevenueView
              financials={PREVIEW_FINANCIALS}
              loading={false}
              error={null}
              filter={posFinancialFilter}
              initialCategory={posSetupCategoryFilter}
              onChangeFilter={setPosFinancialFilter}
              onRefresh={() => setStatusNotice('Setup-wise Revenue refreshed.')}
              onBack={() => handleNavigate('pos-financials')}
            />
          </div>
        )}

        {currentView === 'pos-financials-exports' && (
          <div className="view-container">
            <PosFinancialExportsView
              financials={PREVIEW_FINANCIALS}
              loading={false}
              error={null}
              filter={posFinancialFilter}
              onChangeFilter={setPosFinancialFilter}
              onRefresh={() => setStatusNotice('Export scope refreshed.')}
              onBack={() => handleNavigate('pos-financials')}
              previewBills={[]}
            />
          </div>
        )}

        {currentView === 'bookings' && (
          <BookingsView
            onNavigate={handleNavigate}
            previewData={{
              bookings,
              sessions,
              foodCatalog: previewBookingFoodCatalog,
              nowMs,
              onPreviewStartBooking: handlePreviewStartBooking,
            }}
          />
        )}

        {currentView === 'booking-detail' && (
          <BookingDetailView
            bookingId={detailBookingId}
            onNavigate={handleNavigate}
            previewData={{
              bookings,
              sessions,
              foodCatalog: previewBookingFoodCatalog,
              nowMs,
              onPreviewStartBooking: handlePreviewStartBooking,
              onPreviewCancelBookings: (ids) => {
                const idSet = new Set(ids);
                setBookings((prev) =>
                  prev.map((item) =>
                    idSet.has(item.id)
                      ? { ...item, status: 'CANCELLED', updatedAt: new Date(nowMs).toISOString() }
                      : item,
                  ),
                );
              },
            }}
          />
        )}

        {(currentView === 'new-booking' || currentView === 'booking-edit') && (
          <NewBookingView
            onNavigate={(view, entityId) => {
              if (view !== 'new-booking') {
                setPreviewBookingPrefill(null);
              }
              handleNavigate(view, entityId);
            }}
            editBookingId={currentView === 'booking-edit' ? detailBookingId : undefined}
            initialStationId={currentView === 'new-booking' ? previewBookingPrefill?.stationId : undefined}
            initialDate={currentView === 'new-booking' ? previewBookingPrefill?.dateStr : undefined}
            initialStartIso={currentView === 'new-booking' ? previewBookingPrefill?.startIso : undefined}
            initialDuration={currentView === 'new-booking' ? previewBookingPrefill?.durationMinutes : undefined}
            previewData={{
              bookings,
              sessions,
              members: previewWalletOverview.members,
              foodCatalog: previewBookingFoodCatalog,
              nowMs,
              onPreviewCreateBooking: (created) => {
                setBookings((prev) => [...created, ...prev]);
              },
              onPreviewUpdateBooking: (updated) => {
                const byId = new Map(updated.map((u) => [u.id, u]));
                setBookings((prev) => prev.map((item) => byId.get(item.id) ?? item));
              },
            }}
          />
        )}

        {currentView !== 'dashboard' &&
          currentView !== 'sessions' &&
          currentView !== 'session-detail' &&
          currentView !== 'new-session' &&
          currentView !== 'availability' &&
          currentView !== 'operations' &&
          currentView !== 'bookings' &&
          currentView !== 'booking-detail' &&
          currentView !== 'new-booking' &&
          currentView !== 'booking-edit' &&
          currentView !== 'history' &&
          currentView !== 'history-session-detail' &&
          currentView !== 'history-food-orders' &&
          currentView !== 'history-food-order-detail' &&
          currentView !== 'pos-bills' &&
          currentView !== 'pos-new-sale' &&
          currentView !== 'pos-collection' &&
          currentView !== 'pos-all-bills' &&
          currentView !== 'pos-bill-detail' &&
          currentView !== 'pos-food' &&
          currentView !== 'pos-cart' &&
          currentView !== 'pos-checkout' &&
          currentView !== 'food-menu' &&
          currentView !== 'pos-financials' &&
          currentView !== 'pos-financials-food' &&
          currentView !== 'pos-financials-setup' &&
          currentView !== 'pos-financials-exports' &&
          currentView !== 'tools' &&
          currentView !== 'settings' &&
          currentView !== 'settings-hardware' &&
          currentView !== 'profile' &&
          currentView !== 'profile-edit' &&
          currentView !== 'settings-notifications' &&
          currentView !== 'settings-preferences' &&
          currentView !== 'settings-security' &&
          currentView !== 'settings-payments' &&
          currentView !== 'settings-digital-wallet' &&
          currentView !== 'settings-setups' &&
          currentView !== 'settings-devices' &&
          currentView !== 'settings-help' &&
          currentView !== 'settings-about' &&
          currentView !== 'analytics' && (
            <section className="rd-empty-illustrated">
              <Sparkles size={34} color="#F16B36" />
              <h3>Production screen active in authenticated workspace</h3>
              <p>
                This destination ({currentView}) connects directly to live counter data once signed in.
                Switch to Dashboard, Active Sessions, Session Details, Setup Selection, POS Financials, Profile &amp; Settings, Edit Profile, or Printer to inspect all redesigned flows.
              </p>
              <div className="rd-empty-actions">
                <button type="button" className="btn btn-action-primary" onClick={() => handleNavigate('dashboard')}>
                  <CheckCircle2 size={15} />
                  <span>Back to Dashboard</span>
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => handleNavigate('settings')}>
                  <span>Open Settings Hub</span>
                </button>
              </div>
            </section>
          )}
      </MainLayout>

      <PosBillDeleteModal
        bill={deletingPosBill}
        onClose={() => setDeletingPosBill(null)}
        onDeleteOverride={async (input) => {
          const target = posBills.find((b) => b.id === input.billId);
          if (!target) {
            throw new Error('POS bill not found or already deleted.');
          }
          const isSettled = target.paymentStatus === 'PAID' && target.syncStatus !== 'PENDING_SYNC';
          return {
            ok: true,
            deletedBillId: target.id,
            billNumber: target.billNumber,
            deleteMode: isSettled ? 'VOID_REVERSAL' : 'HARD_DELETE',
            deletionAudit: {
              id: `preview_del_${Date.now()}`,
              billNumber: target.billNumber,
              businessDate: target.businessDate,
              deletedTotalInr: target.totalAmountInr,
              cashAmountInr: target.cashAmountInr,
              upiAmountInr: target.upiAmountInr,
              deletionReason: isSettled
                ? 'Owner/Admin confirmed permanent deletion and void reversal of settled POS bill'
                : 'Owner/Admin confirmed permanent deletion of unpaid POS bill',
              deletedBy: 'preview-owner',
              deletedAtIso: new Date().toISOString(),
            },
          };
        }}
        onDeleted={(result) => {
          setDeletingPosBill(null);
          setPosBills((prev) => prev.filter((b) => b.id !== result.deletedBillId));
          setStatusNotice(
            result.deleteMode === 'VOID_REVERSAL'
              ? `Voided & removed settled bill ${result.billNumber} from active sales, collections, and Financials (audit record retained).`
              : `Permanently deleted ${result.billNumber}.`,
          );
          handleNavigate(posBillReturnRoute);
        }}
      />

      <ExtendModal
        session={previewExtendSession}
        onClose={() => setPreviewExtendSession(null)}
        onSuccess={() => setPreviewExtendSession(null)}
        previewSessions={sessions}
        previewBookings={bookings}
        previewNow={nowMs}
        onPreviewConfirm={(addedMinutes, newEndIso) => {
          if (!previewExtendSession) return;
          setSessions((prev) =>
            prev.map((item) =>
              item.id === previewExtendSession.id
                ? {
                    ...item,
                    endTime: newEndIso,
                    currentEndTime: newEndIso,
                    plannedDurationMinutes: (item.plannedDurationMinutes || 60) + addedMinutes,
                    durationMinutes: (item.durationMinutes || 60) + addedMinutes,
                  }
                : item,
            ),
          );
          setStatusNotice(
            `Extended ${getPublicSetupName(previewExtendSession.stationId, previewExtendSession.stationName)} by +${addedMinutes} min.`,
          );
        }}
      />

      <PlayerChangeModal
        session={previewPlayerSession}
        onClose={() => setPreviewPlayerSession(null)}
        onSuccess={() => setPreviewPlayerSession(null)}
        onPreviewSave={(newPlayerCount) => {
          if (!previewPlayerSession) return;
          const nowIso = new Date(nowMs).toISOString();
          const delta = newPlayerCount - previewPlayerSession.playerCount;
          setSessions((prev) =>
            prev.map((item) =>
              item.id === previewPlayerSession.id
                ? {
                    ...item,
                    playerCount: newPlayerCount,
                    version: (item.version ?? 1) + 1,
                    updatedAt: nowIso,
                    playerChanges:
                      delta === 0
                        ? item.playerChanges
                        : [
                            ...(item.playerChanges || []),
                            {
                              id: `preview-spc-${Date.now()}`,
                              sessionId: item.id,
                              delta,
                              newPlayerCount,
                              timestamp: nowIso,
                              createdAt: nowIso,
                            },
                          ],
                  }
                : item,
            ),
          );
          setStatusNotice(
            `Updated ${getPublicSetupName(
              previewPlayerSession.stationId,
              previewPlayerSession.stationName,
            )} to ${newPlayerCount} ${newPlayerCount === 1 ? 'Player' : 'Players'}.`,
          );
        }}
      />

      <EditStartTimeModal
        session={previewEditStartSession}
        previewNow={nowMs}
        upcomingBookings={bookings}
        onClose={() => setPreviewEditStartSession(null)}
        onSuccess={() => setPreviewEditStartSession(null)}
        onPreviewSave={(newStartIso) => {
          if (!previewEditStartSession) return;
          const nowIso = new Date(nowMs).toISOString();
          setSessions((prev) =>
            prev.map((item) => {
              if (item.id !== previewEditStartSession.id) return item;
              const next: GameSession = {
                ...item,
                actualStartTime: newStartIso,
                version: (item.version ?? 1) + 1,
                updatedAt: nowIso,
              };
              if (item.bookingId) {
                // Advance booking retains locked scheduled end.
                return next;
              }
              if (item.mode === 'FIXED') {
                const pauseMs = Math.max(0, (item.totalPauseSeconds || 0) * 1000);
                const endMs =
                  new Date(newStartIso).getTime() +
                  (item.plannedDurationMinutes || 60) * 60_000 +
                  pauseMs;
                const nextEndIso = new Date(endMs).toISOString();
                next.startTime = newStartIso;
                next.currentEndTime = nextEndIso;
                next.endTime = nextEndIso;
                return next;
              }
              next.startTime = newStartIso;
              return next;
            }),
          );
          if (previewEditStartSession.bookingId) {
            const linkedId = previewEditStartSession.bookingId;
            setBookings((prev) =>
              prev.map((bk) =>
                bk.id === linkedId
                  ? { ...bk, actualStartTime: newStartIso, updatedAt: nowIso }
                  : bk,
              ),
            );
          }
          setStatusNotice(
            `Updated start time for ${getPublicSetupName(
              previewEditStartSession.stationId,
              previewEditStartSession.stationName,
            )}.`,
          );
        }}
      />

      <TransferModal
        session={previewTransferSession}
        onClose={() => setPreviewTransferSession(null)}
        onSuccess={() => setPreviewTransferSession(null)}
        previewSessions={sessions}
        previewBookings={bookings}
        previewNow={nowMs}
        onPreviewTransfer={({ plan, reason, markSourceOutOfService }) => {
          if (!previewTransferSession) return undefined;
          const nowIso = new Date(nowMs).toISOString();
          const res = applyPureSessionGroupTransfer({
            sessions,
            sourceSessionId: previewTransferSession.id,
            plan,
            reason,
            markSourceOutOfService,
            nowIso,
            idPrefix: `preview-${Math.floor(nowMs / 1000)}`,
          });
          setSessions(res.nextSessions);
          setDetailSessionId(res.movedPrimarySessionId);
          setStatusNotice(res.summaryText);
          return res;
        }}
      />

      <EndConfirmModal
        session={previewEndSession}
        now={nowMs}
        onClose={() => setPreviewEndSession(null)}
        onSuccess={() => setPreviewEndSession(null)}
        onOpenFoodItems={(session) => {
          setPreviewEndSession(null);
          setStatusNotice(`Food & Billing opened for ${session.stationName}.`);
        }}
        previewConsolidatedFood={previewConsolidatedFood}
        onPreviewFinalize={({ gameChargeInr, theme }) => {
          const target = previewEndSession!;
          const netSec = calculateAuthoritativePlayedSeconds(target, nowMs);
          const billNumber = `RD-2026-0142`;
          const bill: SessionBill = {
            id: `preview-bill-${target.id}`,
            billNumber,
            sessionId: target.id,
            bookingId: target.bookingId ?? null,
            bookingGroupId: null,
            bookingFoodClaimed: false,
            businessDate: getIstDateIsoFromMs(nowMs),
            tokenNumber: 14,
            tokenDisplay: target.tokenDisplay ?? '#RD-014',
            stationId: target.stationId,
            setupNameSnapshot: getPublicSetupName(target.stationId, target.stationName),
            setupTitleSnapshot: target.setupTitle || target.platform || 'Gaming Setup',
            platformSnapshot: target.platform || 'PS5',
            playerCountSnapshot: target.playerCount,
            customerNameSnapshot: target.customerName || 'Walk-in Guest',
            customerPhoneSnapshot: target.customerPhone ?? null,
            actualPlayedSeconds: netSec,
            actualDurationDisplay: formatSessionPlayedDuration(netSec),
            totalPauseSecondsSnapshot: target.totalPauseSeconds || 0,
            foodSubtotalInr: 510,
            gameplayAmountInr: gameChargeInr,
            gameChargeInr,
            finalTotalInr: gameChargeInr + 510,
            currency: 'INR',
            printStatus: 'NOT_PRINTED',
            lastPrintJobId: null,
            printAttempts: 0,
            printedAtIso: null,
            lastPrintError: null,
            createdBy: 'preview-staff',
            createdAtIso: new Date(nowMs).toISOString(),
            items: [
              {
                id: 'pbi-1',
                billId: `preview-bill-${target.id}`,
                foodItemId: 'preview-food-fries',
                foodNameSnapshot: 'Peri-Peri Fries',
                categorySnapshot: 'SNACKS',
                categoryLabelSnapshot: 'Snacks',
                categoryIdSnapshot: 'cat-snacks',
                itemTypeSnapshot: 'FOOD',
                unitPriceSnapshotInr: 180,
                bookingQuantity: 1,
                sessionQuantity: 0,
                quantity: 1,
                lineTotalInr: 180,
                sourceBookingId: null,
                sourceSessionOrderIds: [],
                sortOrder: 0,
                createdAtIso: new Date(nowMs).toISOString(),
              },
              {
                id: 'pbi-2',
                billId: `preview-bill-${target.id}`,
                foodItemId: 'preview-food-coffee',
                foodNameSnapshot: 'Cold Coffee',
                categorySnapshot: 'BEVERAGES',
                categoryLabelSnapshot: 'Beverages',
                categoryIdSnapshot: 'cat-beverages',
                itemTypeSnapshot: 'FOOD',
                unitPriceSnapshotInr: 120,
                bookingQuantity: 0,
                sessionQuantity: 2,
                quantity: 2,
                lineTotalInr: 240,
                sourceBookingId: null,
                sourceSessionOrderIds: ['preview-order-1'],
                sortOrder: 1,
                createdAtIso: new Date(nowMs).toISOString(),
              },
              {
                id: 'pbi-3',
                billId: `preview-bill-${target.id}`,
                foodItemId: 'preview-addon-grips',
                foodNameSnapshot: 'Controller Grips',
                categorySnapshot: 'ADD_ONS',
                categoryLabelSnapshot: 'Add-Ons',
                categoryIdSnapshot: 'cat-addons',
                itemTypeSnapshot: 'ADD_ON',
                unitPriceSnapshotInr: 90,
                bookingQuantity: 0,
                sessionQuantity: 1,
                quantity: 1,
                lineTotalInr: 90,
                sourceBookingId: null,
                sourceSessionOrderIds: ['preview-order-2'],
                sortOrder: 2,
                createdAtIso: new Date(nowMs).toISOString(),
              },
            ],
          };
          setSessions((prev) => prev.filter((item) => item.id !== target.id));
          return {
            bill,
            theme,
            printStatus: 'NOT_PRINTED',
            errorMessage: null,
          };
        }}
        onFinalizedBill={(outcome) => {
          setCompletionToast(
            buildSessionCompletionToast({
              bill: outcome.bill,
              printStatus: outcome.printStatus,
              errorMessage: outcome.errorMessage,
            }),
          );
          handleNavigate('dashboard');
        }}
      />

      <SessionCompletionToast
        toast={completionToast}
        onDismiss={() => setCompletionToast(null)}
      />
    </div>
  );
}
