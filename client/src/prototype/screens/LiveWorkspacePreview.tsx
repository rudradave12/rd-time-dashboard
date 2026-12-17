import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, PlayCircle, Plus, Sparkles } from 'lucide-react';
import {
  POS_SETUPS,
  type ArchiveFoodCategoryInput,
  type ArchiveFoodItemInput,
  type BookingRecord,
  type DashboardSummary,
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
  type PosSetupCategory,
  type SaveFoodCategoryInput,
  type SaveFoodItemInput,
} from '@rd-dashboard/shared';
import { MainLayout } from '../../components/layout/MainLayout.tsx';
import { DashboardView } from '../../components/views/DashboardView.tsx';
import { ActiveSessionsView } from '../../components/views/ActiveSessionsView.tsx';
import { SessionDetailView } from '../../components/views/SessionDetailView.tsx';
import { SettingsView } from '../../components/views/SettingsView.tsx';
import { HardwareSettingsView } from '../../components/views/HardwareSettingsView.tsx';
import { ProfileView } from '../../components/views/ProfileView.tsx';
import { ProfileEditView } from '../../components/views/ProfileEditView.tsx';
import { AddCardView } from '../../components/views/AddCardView.tsx';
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
import { PosBillDetailView } from '../../components/pos/PosBillDetailView.tsx';
import {
  PosFoodCartView,
  PosFoodCatalogueView,
  PosFoodCheckoutView,
} from '../../components/pos/PosFoodOrderingFlow.tsx';
import { calculatePosBillPricing } from '../../utils/posPricing.ts';
import { useLiveGamingRates } from '../../services/gamingRatesStore.ts';
import {
  FoodMenuManagementView,
  type FoodMenuManagementPreviewData,
} from '../../components/views/FoodMenuManagementView.tsx';
import { getIstDateIsoFromMs } from '../../utils/posAllBillsModel.ts';
import { BookingsView } from '../../components/views/BookingsView.tsx';
import { BookingDetailView } from '../../components/views/BookingDetailView.tsx';
import { NewBookingView } from '../../components/views/NewBookingView.tsx';
import { SetupCard } from '../../components/common/SetupCard.tsx';
import { computeBusinessAnalytics } from '../../utils/analyticsMetrics.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { shouldHideGlobalNavInPos } from '../../utils/posSelectionModel.ts';
import { SETUP_CAPACITY_REGISTRY, type SetupCapacityRule } from '../../utils/availabilityEngine.ts';
import type { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import type { PreviewFoodCatalogData } from '../../hooks/useBookingFoodCatalogWithPrices.ts';
import type { FoodCartQuantities } from '../../utils/foodCatalogModel.ts';
import {
  hydrateFoodItemsWithMedia,
  saveFoodItemMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';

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
      playerCount: 2,
      initialPlayerCount: 2,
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

const ALL_PREVIEW_SETUPS: SetupCapacityRule[] = Object.values(SETUP_CAPACITY_REGISTRY);

export function LiveWorkspacePreview() {
  const [currentView, setCurrentView] = useState<FullAppRoute>('dashboard');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [sessions, setSessions] = useState<GameSession[]>(() => buildPreviewSessions(Date.now()));
  const [bookings, setBookings] = useState<BookingRecord[]>(() => buildPreviewBookings(Date.now()));
  const [foodCategories, setFoodCategories] = useState<PosFoodCategoryRecord[]>(() => INITIAL_PREVIEW_FOOD_CATEGORIES);
  const [foodItems, setFoodItems] = useState<PosFoodItem[]>(() => hydrateFoodItemsWithMedia(INITIAL_PREVIEW_FOOD_ITEMS));
  const [posBills, setPosBills] = useState<PosBill[]>(() => buildPreviewPosBills(Date.now()));
  const [posBillReturnRoute, setPosBillReturnRoute] = useState<'pos-bills' | 'pos-all-bills'>('pos-bills');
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
  const [detailSessionId, setDetailSessionId] = useState<string>('preview-sess-1');
  const [detailBookingId, setDetailBookingId] = useState<string>('preview-bk-1');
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
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [selectedSetups, setSelectedSetups] = useState<Record<string, number>>({
    '50-ps5-b': 2,
    'pc-02': 1,
  });

  useEffect(() => {
    return subscribeFoodCatalogChanged(() => {
      setFoodItems((prev) => hydrateFoodItemsWithMedia(prev));
    });
  }, []);

  const previewPosPricingMatrix = useMemo<PosPricingMatrixResponse>(() => {
    const hydratedFoods = hydrateFoodItemsWithMedia(foodItems);
    const rulesByCatAndPlayers = new Map(
      liveGamingRates.map((rule) => [`${rule.category}::${rule.playerCount}`, rule]),
    );
    const matrixRules = POS_SETUPS.flatMap((setup) =>
      Array.from({ length: setup.maxPlayers }, (_, idx) => {
        const playerCount = idx + 1;
        const rate = rulesByCatAndPlayers.get(`${setup.category}::${playerCount}`);
        return {
          id: `${setup.id}-${playerCount}p`,
          setupId: setup.id,
          setupCode: setup.code,
          displayName: setup.name,
          category: setup.category,
          categoryLabel: setup.categoryLabel,
          platform: setup.platform,
          maxPlayers: setup.maxPlayers,
          playerCount,
          hourlyRateInr: rate?.hourlyRateInr ?? 100,
          extensionRateInr: rate?.extensionRate30mInr ?? 50,
          isActive: true,
        };
      }),
    );

    return {
      pricingVersion: 'v1',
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
      rules: matrixRules,
      foodCategories: [...foodCategories],
      foodItems: hydratedFoods,
    };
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
    const paymentMode = input.payment.mode ?? 'FULL_UPI';
    const totalAmountInr = pricing.totalAmountInr;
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
      initialSubtotalInr: pricing.initialSubtotalInr,
      extensionSubtotalInr: pricing.extensionSubtotalInr,
      setupSubtotalInr: pricing.setupSubtotalInr,
      foodSubtotalInr: pricing.foodSubtotalInr,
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
          || (bill.customerPhone ?? '').toLowerCase().includes(cq);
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

  const occupiedStationIds = useMemo(
    () => new Set(sessions.map((s) => s.stationId)),
    [sessions],
  );

  const handleToggleSetup = (setup: SetupCapacityRule) => {
    setSelectedSetups((prev) => {
      if (prev[setup.id] !== undefined) {
        const next = { ...prev };
        delete next[setup.id];
        return next;
      }
      return { ...prev, [setup.id]: Math.min(2, setup.maxPlayers) };
    });
  };

  const handleSetupPlayerChange = (setup: SetupCapacityRule, delta: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setSelectedSetups((prev) => {
      const curr = prev[setup.id] ?? 1;
      const nextVal = Math.max(1, Math.min(setup.maxPlayers, curr + delta));
      return { ...prev, [setup.id]: nextVal };
    });
  };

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
      } else {
        setDetailSessionId(entityId);
      }
    }
    setCurrentView(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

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
        forceHideMobileNav={shouldHideGlobalNavInPos(currentView)}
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
              setSelectedSetups((prev) => ({ ...prev, [stationId]: prev[stationId] ?? 1 }));
              handleNavigate('new-session');
            }}
            onBookStation={(stationId) => {
              setStatusNotice(`Booking flow opened for station ${stationId}.`);
              handleNavigate('new-session');
            }}
            onPreviewAction={(action, session) => {
              if (action === 'pause' || action === 'resume') {
                handleTogglePause(session.id);
              }
            }}
          />
        )}

        {currentView === 'new-session' && (
          <div className="view-container rd-setup-preview-page">
            <section className="rd-subpage-hero">
              <div className="rd-subpage-hero-copy">
                <button
                  type="button"
                  className="rd-hero-back-pill"
                  onClick={() => handleNavigate('sessions')}
                >
                  <ArrowLeft size={15} />
                  <span>Active Sessions</span>
                </button>
                <span className="rd-hero-eyebrow">NEW SESSION · FLOOR SELECTION</span>
                <h1>Select Gaming Setups</h1>
                <p>Tap any available console or PC to select it, then adjust player count directly on the card.</p>
              </div>
              <div className="rd-subpage-hero-stats">
                <div className="rd-hero-stat-pill">
                  <strong className="tabular-nums">{Object.keys(selectedSetups).length}</strong>
                  <span>Selected</span>
                </div>
                <div className="rd-hero-stat-pill">
                  <strong className="tabular-nums">{16 - occupiedStationIds.size}</strong>
                  <span>Available</span>
                </div>
              </div>
            </section>

            <div className="rd-setup-selection-grid">
              {ALL_PREVIEW_SETUPS.map((setup: SetupCapacityRule) => {
                const isOccupied = occupiedStationIds.has(setup.id);
                const isSelected = selectedSetups[setup.id] !== undefined;
                const playerCount = selectedSetups[setup.id] ?? 1;

                return (
                  <SetupCard
                    key={setup.id}
                    setup={setup}
                    isSelected={isSelected}
                    playerCount={playerCount}
                    isBlocked={isOccupied}
                    timing={
                      isOccupied
                        ? {
                            statusBadgeText: 'ACTIVE NOW',
                            secondaryNotice: 'Occupied · Free in ~26m',
                          }
                        : {
                            statusBadgeText: 'AVAILABLE NOW',
                          }
                    }
                    onToggleSelect={handleToggleSetup}
                    onPlayerChange={handleSetupPlayerChange}
                  />
                );
              })}
            </div>

            <div className="rd-setup-preview-bar">
              <div>
                <strong>
                  {Object.keys(selectedSetups).length} station{Object.keys(selectedSetups).length === 1 ? '' : 's'} selected
                </strong>
                <span>
                  Total players:{' '}
                  {Object.values(selectedSetups).reduce((acc, count) => acc + count, 0)}P
                </span>
              </div>
              <button
                type="button"
                className="btn btn-action-primary"
                disabled={Object.keys(selectedSetups).length === 0}
                onClick={() => {
                  setStatusNotice(
                    `Ready to start ${Object.keys(selectedSetups).length} selected setup(s) in production workspace.`,
                  );
                  handleNavigate('sessions');
                }}
              >
                <PlayCircle size={16} />
                <span>Start Selected Setups</span>
              </button>
            </div>
          </div>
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

        {currentView === 'settings-add-card' && (
          <AddCardView onNavigate={handleNavigate} defaultHolderName={PREVIEW_USER.displayName} />
        )}

        {currentView === 'settings-setups' && (
          <GamingSetupsManageView onNavigate={handleNavigate} />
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
              onAddSale={() => handleNavigate('pos-new-sale')}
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
              onUnresolvedCreate={() => {}}
              onCreateBillOverride={handlePreviewCreateCombinedPosBill}
              onAutoPrintOverride={async (bill, isReprint) => ({
                printedDirect: true,
                message: isReprint
                  ? `Reprinted 58mm thermal receipt for ${bill.billNumber}.`
                  : `Auto-printed 58mm thermal receipt for ${bill.billNumber} (RD GAME ZONE · NO GAMER NO ENTRY).`,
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
            onNavigate={handleNavigate}
            editBookingId={currentView === 'booking-edit' ? detailBookingId : undefined}
            previewData={{
              bookings,
              sessions,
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
          currentView !== 'settings-add-card' &&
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
                Switch to Dashboard, Active Sessions, Session Details, Setup Selection, POS Financials, Profile &amp; Settings, Edit Profile, Add Card, or Printer to inspect all redesigned flows.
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
    </div>
  );
}
