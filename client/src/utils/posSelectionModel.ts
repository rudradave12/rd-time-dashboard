import type {
  PosBill,
  PosBillSummary,
  PosFoodItem,
  PosPaymentMode,
  PosSetup,
  PosSetupCategory,
} from '@rd-dashboard/shared';
import type { CalculatedPosBillPricing, CalculatedPosFoodLine } from './posPricing.ts';
import type { FullAppRoute } from './navigationModel.ts';
import { getIstDateIsoFromMs } from './posAllBillsModel.ts';

export type PosCatalogTab = 'GAME' | 'FOOD';
export type PosBuilderStage = 'select' | 'payment';
export type PosSectionKind = 'home' | 'new-bill' | 'all-bills' | 'financials';
export type PosGameCategoryFilter = 'ALL' | PosSetupCategory;

export interface PosSelectionDefaults {
  readonly activeTab: PosCatalogTab;
  readonly stage: PosBuilderStage;
}

export function getDefaultPosSelectionState(): PosSelectionDefaults {
  return {
    activeTab: 'GAME',
    stage: 'select',
  };
}

export interface PartitionedPosFoodLines {
  readonly regularFoodLines: readonly CalculatedPosFoodLine[];
  readonly addOnFoodLines: readonly CalculatedPosFoodLine[];
  readonly regularFoodUnits: number;
  readonly addOnUnits: number;
  readonly regularFoodSubtotalInr: number;
  readonly addOnSubtotalInr: number;
  readonly combinedFoodSubtotalInr: number;
}

export function isPosAddOnItem(item: Pick<PosFoodItem, 'itemType'>): boolean {
  return item.itemType === 'ADD_ON';
}

export function partitionPosFoodLines(
  foodLines: readonly CalculatedPosFoodLine[],
): PartitionedPosFoodLines {
  const regularFoodLines: CalculatedPosFoodLine[] = [];
  const addOnFoodLines: CalculatedPosFoodLine[] = [];
  let regularFoodUnits = 0;
  let addOnUnits = 0;
  let regularFoodSubtotalInr = 0;
  let addOnSubtotalInr = 0;

  for (const line of foodLines) {
    if (isPosAddOnItem(line.foodItem)) {
      addOnFoodLines.push(line);
      addOnUnits += line.quantity;
      addOnSubtotalInr += line.lineTotalInr;
    } else {
      regularFoodLines.push(line);
      regularFoodUnits += line.quantity;
      regularFoodSubtotalInr += line.lineTotalInr;
    }
  }

  return {
    regularFoodLines,
    addOnFoodLines,
    regularFoodUnits,
    addOnUnits,
    regularFoodSubtotalInr,
    addOnSubtotalInr,
    combinedFoodSubtotalInr: regularFoodSubtotalInr + addOnSubtotalInr,
  };
}

export interface PosSelectionSummary {
  readonly selectedSetupCount: number;
  readonly selectedRegularFoodCount: number;
  readonly selectedAddOnCount: number;
  readonly totalFoodUnits: number;
  readonly initialSetupSubtotalInr: number;
  readonly extensionSubtotalInr: number;
  readonly gamingSubtotalInr: number;
  readonly regularFoodSubtotalInr: number;
  readonly addOnSubtotalInr: number;
  readonly foodSubtotalInr: number;
  readonly totalBillInr: number;
  readonly hasSelection: boolean;
  readonly canContinue: boolean;
}

export function buildPosSelectionSummary(
  calculatedPricing: CalculatedPosBillPricing | null,
): PosSelectionSummary {
  if (!calculatedPricing) {
    return {
      selectedSetupCount: 0,
      selectedRegularFoodCount: 0,
      selectedAddOnCount: 0,
      totalFoodUnits: 0,
      initialSetupSubtotalInr: 0,
      extensionSubtotalInr: 0,
      gamingSubtotalInr: 0,
      regularFoodSubtotalInr: 0,
      addOnSubtotalInr: 0,
      foodSubtotalInr: 0,
      totalBillInr: 0,
      hasSelection: false,
      canContinue: false,
    };
  }

  const partitioned = partitionPosFoodLines(calculatedPricing.foodLines);
  const selectedSetupCount = calculatedPricing.lines.reduce(
    (sum, line) => sum + Math.max(1, Math.trunc(line.quantity ?? 1)),
    0,
  );
  const totalFoodUnits = partitioned.regularFoodUnits + partitioned.addOnUnits;
  const hasSelection = selectedSetupCount > 0 || totalFoodUnits > 0;

  return {
    selectedSetupCount,
    selectedRegularFoodCount: partitioned.regularFoodUnits,
    selectedAddOnCount: partitioned.addOnUnits,
    totalFoodUnits,
    initialSetupSubtotalInr: calculatedPricing.initialSubtotalInr,
    extensionSubtotalInr: calculatedPricing.extensionSubtotalInr,
    gamingSubtotalInr: calculatedPricing.setupSubtotalInr,
    regularFoodSubtotalInr: partitioned.regularFoodSubtotalInr,
    addOnSubtotalInr: partitioned.addOnSubtotalInr,
    foodSubtotalInr: calculatedPricing.foodSubtotalInr,
    totalBillInr: calculatedPricing.totalAmountInr,
    hasSelection,
    canContinue: hasSelection && calculatedPricing.totalAmountInr >= 0,
  };
}

export function resolveNextStageOnContinue(
  currentStage: PosBuilderStage,
  canContinue: boolean,
): PosBuilderStage {
  if (!canContinue) return 'select';
  if (currentStage === 'select') return 'payment';
  return 'payment';
}

export function resolvePreviousStageOnBack(currentStage: PosBuilderStage): PosBuilderStage {
  if (currentStage === 'payment') return 'select';
  return 'select';
}

/**
 * Strictly separates global 5-tab mobile nav visibility across POS routes:
 * - HIDDEN on focused New Sale (`pos-new-sale`) and legacy food ordering routes
 * - VISIBLE on POS Home (`pos-bills`), POS Bills history (`pos-all-bills`),
 *   POS Bill Details (`pos-bill-detail`), and POS Financials (`pos-financials*`).
 */
export function shouldHideGlobalNavInPos(
  activeRoute: FullAppRoute,
  posSection: PosSectionKind = 'home',
): boolean {
  if (
    activeRoute === 'pos-new-sale' ||
    activeRoute === 'pos-food' ||
    activeRoute === 'pos-cart' ||
    activeRoute === 'pos-checkout'
  ) {
    return true;
  }
  if (activeRoute === 'pos-bills' && posSection === 'new-bill') {
    return true;
  }
  return false;
}

/**
 * Filters gaming setups by category while strictly preserving physical inventory separation
 * (e.g., 50_ps4 contains only 50-C; 50_ps5 contains only 50-A and 50-B).
 */
export function filterPosSetupsByCategory(
  setups: readonly PosSetup[],
  categoryFilter: PosGameCategoryFilter,
): PosSetup[] {
  if (categoryFilter === 'ALL') return [...setups];
  return setups.filter((setup) => setup.category === categoryFilter);
}

export interface TodayPosCollectionSummary {
  readonly businessDateIso: string;
  readonly billsToday: number;
  readonly totalSalesInr: number;
  readonly cashCollectedInr: number;
  readonly upiCollectedInr: number;
  readonly walletCollectedInr: number;
  readonly cashSharePct: number;
  readonly upiSharePct: number;
  readonly walletSharePct: number;
}

export function computeTodayPosCollection(
  bills: readonly PosBill[],
  serverSummary?: PosBillSummary | null,
  todayIstIso: string = getIstDateIsoFromMs(),
  useServerSummary: boolean = false,
): TodayPosCollectionSummary {
  const todayBills = bills.filter((bill) => {
    if (bill.businessDate) return bill.businessDate === todayIstIso;
    const ms = new Date(bill.createdAtIso).getTime();
    return Number.isFinite(ms) && getIstDateIsoFromMs(ms) === todayIstIso;
  });

  let billsToday = todayBills.length;
  let totalSalesInr = 0;
  let cashCollectedInr = 0;
  let upiCollectedInr = 0;
  let walletCollectedInr = 0;

  for (const bill of todayBills) {
    totalSalesInr += bill.totalAmountInr;
    cashCollectedInr += bill.cashAmountInr;
    upiCollectedInr += bill.upiAmountInr;
    walletCollectedInr += bill.walletAmountInr ?? 0;
  }

  if (useServerSummary && serverSummary) {
    billsToday = serverSummary.totalBills;
    totalSalesInr = serverSummary.totalBilledInr;
    cashCollectedInr = serverSummary.totalCashInr;
    upiCollectedInr = serverSummary.totalUpiInr;
    walletCollectedInr = serverSummary.totalWalletInr ?? walletCollectedInr;
  }

  const collected = cashCollectedInr + upiCollectedInr + walletCollectedInr;
  const cashSharePct = collected > 0 ? Math.round((cashCollectedInr / collected) * 100) : 0;
  const walletSharePct = collected > 0 ? Math.round((walletCollectedInr / collected) * 100) : 0;
  const upiSharePct = collected > 0 ? Math.max(0, 100 - cashSharePct - walletSharePct) : 0;

  return {
    businessDateIso: todayIstIso,
    billsToday,
    totalSalesInr,
    cashCollectedInr,
    upiCollectedInr,
    walletCollectedInr,
    cashSharePct,
    upiSharePct,
    walletSharePct,
  };
}

export interface TodayPosMethodBucket {
  readonly count: number;
  readonly amountInr: number;
  readonly sharePct: number;
}

export interface TodayPosSplitBucket {
  readonly count: number;
  readonly totalBillAmountInr: number;
  readonly cashPortionInr: number;
  readonly upiPortionInr: number;
  readonly walletPortionInr: number;
  readonly totalReceivedInr: number;
  readonly sharePct: number;
}

export interface TodayPosCollectionActivityRow {
  readonly bill: PosBill;
  readonly mode: PosPaymentMode;
  readonly cashReceivedInr: number;
  readonly upiReceivedInr: number;
  readonly walletReceivedInr: number;
  readonly totalReceivedInr: number;
  readonly isSettled: boolean;
}

export interface TodayPosCollectionDetail {
  readonly businessDateIso: string;
  readonly totalBillsCount: number;
  readonly settledBillsCount: number;
  readonly pendingBillsCount: number;
  readonly totalPosSalesInr: number;
  readonly totalReceivedInr: number;
  readonly outstandingInr: number;
  readonly fullCash: TodayPosMethodBucket;
  readonly fullUpi: TodayPosMethodBucket;
  readonly fullWallet: TodayPosMethodBucket;
  readonly split: TodayPosSplitBucket;
  readonly totalCashCollectedInr: number;
  readonly totalUpiCollectedInr: number;
  readonly totalWalletCollectedInr: number;
  readonly cashCollectedSharePct: number;
  readonly upiCollectedSharePct: number;
  readonly walletCollectedSharePct: number;
  readonly recentActivity: readonly TodayPosCollectionActivityRow[];
}

function resolveBillModeStrict(bill: PosBill): PosPaymentMode {
  const wallet = bill.walletAmountInr ?? 0;
  if (bill.paymentMode === 'FULL_WALLET') return 'FULL_WALLET';
  if (bill.paymentMode === 'PARTIAL_WALLET') return 'PARTIAL_WALLET';
  if (wallet > 0 && bill.cashAmountInr === 0 && bill.upiAmountInr === 0) return 'FULL_WALLET';
  if (wallet > 0) return 'PARTIAL_WALLET';
  if (bill.cashAmountInr > 0 && bill.upiAmountInr > 0) return 'PARTIAL_CASH_UPI';
  if (bill.paymentMode === 'PARTIAL_CASH_UPI') return 'PARTIAL_CASH_UPI';
  if (bill.cashAmountInr > 0 && bill.upiAmountInr === 0) return 'FULL_CASH';
  if (bill.upiAmountInr > 0 && bill.cashAmountInr === 0) return 'FULL_UPI';
  return bill.paymentMode === 'FULL_CASH' ? 'FULL_CASH' : 'FULL_UPI';
}

/**
 * Computes the complete daily POS collection report for the current IST business date.
 * Rules enforced:
 * - Strictly today's IST standalone POS bills only (deduplicated by bill ID).
 * - Never counts a split bill twice in bill counts or total sales.
 * - Never treats unpaid / unverified bills (paymentStatus !== 'PAID') as received money.
 * - Never treats unverified offline UPI as collected.
 */
export function computeTodayPosCollectionDetail(
  bills: readonly PosBill[],
  todayIstIso: string = getIstDateIsoFromMs(),
): TodayPosCollectionDetail {
  const seenIds = new Set<string>();
  const todayBills: PosBill[] = [];

  for (const bill of bills) {
    if (seenIds.has(bill.id)) continue;
    const billDate = bill.businessDate
      ? bill.businessDate
      : (() => {
          const ms = Date.parse(bill.createdAtIso);
          return Number.isFinite(ms) ? getIstDateIsoFromMs(ms) : '';
        })();
    if (billDate !== todayIstIso) continue;
    seenIds.add(bill.id);
    todayBills.push(bill);
  }

  todayBills.sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());

  let totalPosSalesInr = 0;
  let settledBillsCount = 0;
  let pendingBillsCount = 0;

  let fullCashCount = 0;
  let fullCashAmountInr = 0;

  let fullUpiCount = 0;
  let fullUpiAmountInr = 0;

  let fullWalletCount = 0;
  let fullWalletAmountInr = 0;

  let splitCount = 0;
  let splitBillAmountInr = 0;
  let splitCashPortionInr = 0;
  let splitUpiPortionInr = 0;
  let splitWalletPortionInr = 0;

  let totalCashCollectedInr = 0;
  let totalUpiCollectedInr = 0;
  let totalWalletCollectedInr = 0;

  const recentActivity: TodayPosCollectionActivityRow[] = [];

  for (const bill of todayBills) {
    const mode = resolveBillModeStrict(bill);
    const billTotal = Math.max(0, Math.round(bill.totalAmountInr || 0));
    totalPosSalesInr += billTotal;

    const isSettled = bill.paymentStatus === 'PAID';
    const isOfflinePendingUpi =
      bill.syncStatus === 'PENDING_SYNC' && (mode === 'FULL_UPI' || bill.upiAmountInr > 0);

    const cashReceivedInr = isSettled ? Math.max(0, Math.round(bill.cashAmountInr || 0)) : 0;
    const upiReceivedInr =
      isSettled && !isOfflinePendingUpi ? Math.max(0, Math.round(bill.upiAmountInr || 0)) : 0;
    const walletReceivedInr = isSettled ? Math.max(0, Math.round(bill.walletAmountInr || 0)) : 0;
    const billReceivedInr = cashReceivedInr + upiReceivedInr + walletReceivedInr;

    if (isSettled && billReceivedInr >= billTotal && billTotal > 0) {
      settledBillsCount += 1;
    } else {
      pendingBillsCount += 1;
    }

    totalCashCollectedInr += cashReceivedInr;
    totalUpiCollectedInr += upiReceivedInr;
    totalWalletCollectedInr += walletReceivedInr;

    if (mode === 'FULL_CASH') {
      fullCashCount += 1;
      fullCashAmountInr += cashReceivedInr;
    } else if (mode === 'FULL_UPI') {
      fullUpiCount += 1;
      fullUpiAmountInr += upiReceivedInr;
    } else if (mode === 'FULL_WALLET') {
      fullWalletCount += 1;
      fullWalletAmountInr += walletReceivedInr;
    } else {
      splitCount += 1;
      splitBillAmountInr += billTotal;
      splitCashPortionInr += cashReceivedInr;
      splitUpiPortionInr += upiReceivedInr;
      splitWalletPortionInr += walletReceivedInr;
    }

    recentActivity.push({
      bill,
      mode,
      cashReceivedInr,
      upiReceivedInr,
      walletReceivedInr,
      totalReceivedInr: billReceivedInr,
      isSettled: isSettled && billReceivedInr >= billTotal && billTotal > 0,
    });
  }

  const totalReceivedInr = totalCashCollectedInr + totalUpiCollectedInr + totalWalletCollectedInr;
  const outstandingInr = Math.max(0, totalPosSalesInr - totalReceivedInr);
  const splitReceivedInr = splitCashPortionInr + splitUpiPortionInr + splitWalletPortionInr;

  const pct = (part: number, whole: number): number =>
    whole > 0 ? Math.round((part / whole) * 100) : 0;

  const cashCollectedSharePct = totalReceivedInr > 0 ? pct(totalCashCollectedInr, totalReceivedInr) : 0;
  const walletCollectedSharePct =
    totalReceivedInr > 0 ? pct(totalWalletCollectedInr, totalReceivedInr) : 0;
  const upiCollectedSharePct =
    totalReceivedInr > 0
      ? Math.max(0, 100 - cashCollectedSharePct - walletCollectedSharePct)
      : 0;

  return {
    businessDateIso: todayIstIso,
    totalBillsCount: todayBills.length,
    settledBillsCount,
    pendingBillsCount,
    totalPosSalesInr,
    totalReceivedInr,
    outstandingInr,
    fullCash: {
      count: fullCashCount,
      amountInr: fullCashAmountInr,
      sharePct: pct(fullCashAmountInr, totalReceivedInr),
    },
    fullUpi: {
      count: fullUpiCount,
      amountInr: fullUpiAmountInr,
      sharePct: pct(fullUpiAmountInr, totalReceivedInr),
    },
    fullWallet: {
      count: fullWalletCount,
      amountInr: fullWalletAmountInr,
      sharePct: pct(fullWalletAmountInr, totalReceivedInr),
    },
    split: {
      count: splitCount,
      totalBillAmountInr: splitBillAmountInr,
      cashPortionInr: splitCashPortionInr,
      upiPortionInr: splitUpiPortionInr,
      walletPortionInr: splitWalletPortionInr,
      totalReceivedInr: splitReceivedInr,
      sharePct: pct(splitReceivedInr, totalReceivedInr),
    },
    totalCashCollectedInr,
    totalUpiCollectedInr,
    totalWalletCollectedInr,
    cashCollectedSharePct,
    upiCollectedSharePct,
    walletCollectedSharePct,
    recentActivity,
  };
}


