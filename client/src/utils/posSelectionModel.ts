import type { PosBill, PosBillSummary, PosFoodItem, PosSetup, PosSetupCategory } from '@rd-dashboard/shared';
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
  const selectedSetupCount = calculatedPricing.lines.length;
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
    canContinue: hasSelection && calculatedPricing.totalAmountInr > 0,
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
  readonly cashSharePct: number;
  readonly upiSharePct: number;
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

  for (const bill of todayBills) {
    totalSalesInr += bill.totalAmountInr;
    cashCollectedInr += bill.cashAmountInr;
    upiCollectedInr += bill.upiAmountInr;
  }

  if (useServerSummary && serverSummary) {
    billsToday = serverSummary.totalBills;
    totalSalesInr = serverSummary.totalBilledInr;
    cashCollectedInr = serverSummary.totalCashInr;
    upiCollectedInr = serverSummary.totalUpiInr;
  }

  const collected = cashCollectedInr + upiCollectedInr;
  const cashSharePct = collected > 0 ? Math.round((cashCollectedInr / collected) * 100) : 0;
  const upiSharePct = collected > 0 ? 100 - cashSharePct : 0;

  return {
    businessDateIso: todayIstIso,
    billsToday,
    totalSalesInr,
    cashCollectedInr,
    upiCollectedInr,
    cashSharePct,
    upiSharePct,
  };
}
