import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Plus,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  PosBill,
  PosBillDeleteResult,
  PosFinancialsFilter,
  PosPricingMatrixResponse,
  PosSetupCategory,
  WalletMemberPass,
} from '@rd-dashboard/shared';
import {
  createPosBill,
  dismissPendingPosOperation,
  fetchPosPricingRules,
  retryUnresolvedOperation,
} from '../../services/posApi.ts';
import { topupDigitalWalletMember } from '../../services/walletApi.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import {
  DEFAULT_CAPABILITIES_EVALUATION,
  fetchBackendCapabilities,
  type CapabilitiesEvaluation,
} from '../../services/capabilitiesService.ts';
import {
  hydrateFoodItemsWithMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import {
  syncGamingRatesFromServerMatrix,
  useLiveGamingRates,
} from '../../services/gamingRatesStore.ts';
import { mergeLiveRatesIntoPosMatrix } from '../../utils/gamingRatesModel.ts';
import { usePosBills } from '../../hooks/usePosBills.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { useBookings } from '../../hooks/useBookings.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import type { FoodCartQuantities } from '../../utils/foodCatalogModel.ts';
import { shouldHideGlobalNavInPos } from '../../utils/posSelectionModel.ts';
import { PosBillBuilder } from '../pos/PosBillBuilder.tsx';
import { PosBillCorrectionModal } from '../pos/PosBillCorrectionModal.tsx';
import { PosBillDeleteModal } from '../pos/PosBillDeleteModal.tsx';
import { PosBillDetailModal } from '../pos/PosBillDetailModal.tsx';
import { PosBillDetailView } from '../pos/PosBillDetailView.tsx';
import { PosFinancialsView } from '../pos/PosFinancialsView.tsx';
import { PosFoodRevenueView } from '../pos/PosFoodRevenueView.tsx';
import { PosSetupRevenueView } from '../pos/PosSetupRevenueView.tsx';
import { PosFinancialExportsView } from '../pos/PosFinancialExportsView.tsx';
import {
  PosFoodCartView,
  PosFoodCatalogueView,
  PosFoodCheckoutView,
} from '../pos/PosFoodOrderingFlow.tsx';
import { PosHistoryTable } from '../pos/PosHistoryTable.tsx';
import { PosHomeView } from '../pos/PosHomeView.tsx';
import { PosTodaysCollectionView } from '../pos/PosTodaysCollectionView.tsx';
import '../../styles/pos-bills.css';

export interface PosBillsViewProps {
  readonly activeRoute?: FullAppRoute;
  readonly selectedBillId?: string;
  readonly onNavigate?: (view: string, entityId?: string) => void;
  readonly onFocusedFlowChange?: (focused: boolean) => void;
}

export function PosBillsView({
  activeRoute = 'pos-bills',
  selectedBillId,
  onNavigate,
  onFocusedFlowChange,
}: PosBillsViewProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const [backendCapabilities, setBackendCapabilities] = useState<CapabilitiesEvaluation>(
    DEFAULT_CAPABILITIES_EVALUATION,
  );
  const isNewSaleRoute = activeRoute === 'pos-new-sale';
  const isCollectionRoute = activeRoute === 'pos-collection';
  const isAllBillsRoute = activeRoute === 'pos-all-bills';
  const isBillDetailRoute = activeRoute === 'pos-bill-detail';
  const isFoodOrderingRoute =
    activeRoute === 'pos-food' ||
    activeRoute === 'pos-cart' ||
    activeRoute === 'pos-checkout';
  const isFinancialsSubRoute =
    activeRoute === 'pos-financials-food' ||
    activeRoute === 'pos-financials-setup' ||
    activeRoute === 'pos-financials-exports';
  const isFinancialsRoute = activeRoute === 'pos-financials' || isFinancialsSubRoute;
  const isPosHomeRoute = activeRoute === 'pos-bills';

  const [posFoodCart, setPosFoodCart] = useState<FoodCartQuantities>({});
  const [billDetailReturnRoute, setBillDetailReturnRoute] = useState<
    'pos-bills' | 'pos-all-bills' | 'pos-collection'
  >('pos-all-bills');
  const [selectedDetailBill, setSelectedDetailBill] = useState<PosBill | null>(null);
  const [activeRouteBillSnapshot, setActiveRouteBillSnapshot] = useState<PosBill | null>(null);
  const [isFreshDetailPreview, setIsFreshDetailPreview] = useState<boolean>(false);
  const [correctingBill, setCorrectingBill] = useState<PosBill | null>(null);
  const [deletingBill, setDeletingBill] = useState<PosBill | null>(null);
  const [preselectedPosMember, setPreselectedPosMember] = useState<WalletMemberPass | null>(null);
  const [actionToast, setActionToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [retryingMutationId, setRetryingMutationId] = useState<string | null>(null);

  const [pricingMatrix, setPricingMatrix] = useState<PosPricingMatrixResponse | null>(null);
  const [pricingLoading, setPricingLoading] = useState<boolean>(true);
  const [pricingError, setPricingError] = useState<string | null>(null);

  const [financialFilter, setFinancialFilter] = useState<PosFinancialsFilter>({ dateRange: 'today' });
  const [selectedFoodCategoryFilter, setSelectedFoodCategoryFilter] = useState<string | undefined>(
    undefined,
  );
  const [selectedSetupCategoryFilter, setSelectedSetupCategoryFilter] = useState<
    PosSetupCategory | undefined
  >(undefined);

  useEffect(() => {
    const isFocused = shouldHideGlobalNavInPos(
      activeRoute,
      isNewSaleRoute ? 'new-bill' : isAllBillsRoute ? 'all-bills' : isFinancialsRoute ? 'financials' : 'home',
    );
    onFocusedFlowChange?.(isFocused);
    return () => {
      onFocusedFlowChange?.(false);
    };
  }, [activeRoute, isNewSaleRoute, isAllBillsRoute, isFinancialsRoute, onFocusedFlowChange]);

  const liveSessionsHook = useLiveSessions({
    enableClockTick: isNewSaleRoute,
    disabled: !isNewSaleRoute,
  });
  const liveBookingsHook = useBookings({
    disabled: !isNewSaleRoute,
  });

  const [foodMediaVersion, setFoodMediaVersion] = useState<number>(0);
  const liveGamingRates = useLiveGamingRates();
  const effectivePricingMatrix = useMemo(() => {
    const merged = mergeLiveRatesIntoPosMatrix(pricingMatrix, liveGamingRates);
    if (!merged) return null;
    return {
      ...merged,
      foodItems: hydrateFoodItemsWithMedia(merged.foodItems ?? []),
    };
  }, [pricingMatrix, liveGamingRates, foodMediaVersion]);

  const loadPricing = useCallback(async (forceRefresh = false) => {
    setPricingLoading(true);
    setPricingError(null);
    try {
      const matrix = await fetchPosPricingRules({ forceRefresh });
      setPricingMatrix(matrix);
      syncGamingRatesFromServerMatrix(matrix);
    } catch (err) {
      setPricingMatrix(null);
      setPricingError(err instanceof Error ? err.message : 'Unable to fetch authoritative POS pricing matrix.');
    } finally {
      setPricingLoading(false);
    }
  }, []);

  const {
    bills,
    summary,
    filter,
    setFilter,
    page,
    totalCount,
    totalPages,
    loading,
    error,
    financials,
    financialsLoading,
    financialsError,
    realtimeConnected,
    fromCache,
    syncStatus,
    pendingOperations,
    refresh,
    refreshFinancials,
    reconcilePending,
  } = usePosBills({
    initialFilter: { dateRange: 'today', page: 1, limit: 50 },
    financialFilter,
    loadFinancialsOnMount: isAdmin,
    disabled: !isAdmin,
    onFoodCatalogChanged: () => {
      void loadPricing(true);
    },
  });

  useEffect(() => {
    void loadPricing(false);
    let cancelled = false;
    void fetchBackendCapabilities().then((caps) => {
      if (!cancelled) setBackendCapabilities(caps);
    });
    const unsubscribeFood = subscribeFoodCatalogChanged(() => {
      setFoodMediaVersion((v) => v + 1);
      void loadPricing(true);
    });
    return () => {
      cancelled = true;
      unsubscribeFood();
    };
  }, [loadPricing]);

  const refreshAllPosViews = useCallback(async () => {
    await Promise.all([
      refresh(true),
      isAdmin ? refreshFinancials(true) : Promise.resolve(),
    ]);
  }, [refresh, refreshFinancials, isAdmin]);

  const handleBillCreated = async (bill: PosBill) => {
    const walletPart = (bill.walletAmountInr ?? 0) > 0 ? `Wallet ₹${bill.walletAmountInr} · ` : '';
    setActionToast({
      type: 'success',
      text: `Created bill ${bill.billNumber} (₹${bill.totalAmountInr} · ${walletPart}Cash ₹${bill.cashAmountInr} / UPI ₹${bill.upiAmountInr}).`,
    });
    await refreshAllPosViews();
  };

  const handleBillCorrected = async (updatedBill: PosBill) => {
    setCorrectingBill(null);
    if (selectedDetailBill?.id === updatedBill.id) {
      setSelectedDetailBill(updatedBill);
    }
    if (activeRouteBillSnapshot?.id === updatedBill.id) {
      setActiveRouteBillSnapshot(updatedBill);
    }
    setActionToast({
      type: 'success',
      text: `Saved correction on ${updatedBill.billNumber} (v${updatedBill.version} · New Total ₹${updatedBill.totalAmountInr}).`,
    });
    await refreshAllPosViews();
  };

  const handleBillDeleted = async (result: PosBillDeleteResult) => {
    setDeletingBill(null);
    if (selectedDetailBill?.id === result.deletedBillId) {
      setSelectedDetailBill(null);
    }
    if (activeRouteBillSnapshot?.id === result.deletedBillId) {
      setActiveRouteBillSnapshot(null);
      if (isBillDetailRoute) {
        onNavigate?.(billDetailReturnRoute);
      }
    }
    if (correctingBill?.id === result.deletedBillId) {
      setCorrectingBill(null);
    }
    setActionToast({
      type: 'success',
      text:
        result.deleteMode === 'VOID_REVERSAL'
          ? `Voided & removed settled bill ${result.billNumber} from active sales, collections, and Financials (audit record retained).`
          : `Permanently deleted ${result.billNumber} and cleared its linked local records.`,
    });
    await refreshAllPosViews();
  };

  const handleDismissPending = async (mutationId: string) => {
    await dismissPendingPosOperation(mutationId);
    await refreshAllPosViews();
  };

  const handleRetryPending = async (mutationId: string) => {
    if (retryingMutationId) return;
    setRetryingMutationId(mutationId);
    setActionToast(null);
    try {
      const res = await retryUnresolvedOperation(mutationId);
      setActionToast({
        type: 'success',
        text: `Confirmed ${res.bill.billNumber} using original mutation ID (${mutationId}).`,
      });
      await refreshAllPosViews();
    } catch (err) {
      setActionToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to confirm pending POS operation yet.',
      });
    } finally {
      setRetryingMutationId(null);
    }
  };

  const handleOpenBillDetailPage = (
    bill: PosBill,
    returnRoute: 'pos-bills' | 'pos-all-bills' | 'pos-collection' = 'pos-all-bills',
  ) => {
    if (!isAdmin) {
      return;
    }
    setActiveRouteBillSnapshot(bill);
    setBillDetailReturnRoute(returnRoute);
    if (onNavigate) {
      onNavigate('pos-bill-detail', bill.id);
    } else {
      setIsFreshDetailPreview(false);
      setSelectedDetailBill(bill);
    }
  };

  const handleBackFromBillDetail = () => {
    onNavigate?.(billDetailReturnRoute);
  };

  const handleInspectDateBills = (businessDate: string) => {
    setFilter((prev) => ({
      ...prev,
      dateRange: 'custom',
      businessDate: undefined,
      startDate: businessDate,
      endDate: businessDate,
      customerQuery: '',
      billNumber: '',
      setupId: 'ALL',
      page: 1,
    }));
    onNavigate?.('pos-all-bills');
  };

  if (activeRoute === 'pos-food') {
    return (
      <PosFoodCatalogueView
        items={effectivePricingMatrix?.foodItems ?? []}
        categories={effectivePricingMatrix?.foodCategories ?? []}
        cart={posFoodCart}
        onChangeCart={setPosFoodCart}
        loading={pricingLoading}
        error={pricingError}
        onRetry={() => void loadPricing(true)}
        onBackToPos={() => onNavigate?.('pos-bills')}
        onOpenCart={() => onNavigate?.('pos-cart')}
        onOpenCheckout={() => onNavigate?.('pos-checkout')}
        onManageMenu={isAdmin && onNavigate ? () => onNavigate('food-menu') : undefined}
      />
    );
  }

  if (activeRoute === 'pos-cart') {
    return (
      <PosFoodCartView
        items={effectivePricingMatrix?.foodItems ?? []}
        cart={posFoodCart}
        onChangeCart={setPosFoodCart}
        onBackToCatalogue={() => onNavigate?.('pos-food')}
        onProceedToCheckout={() => onNavigate?.('pos-checkout')}
      />
    );
  }

  if (activeRoute === 'pos-checkout') {
    return (
      <PosFoodCheckoutView
        items={effectivePricingMatrix?.foodItems ?? []}
        cart={posFoodCart}
        onBackToCart={() => onNavigate?.('pos-cart')}
        onBackToCatalogue={() => onNavigate?.('pos-food')}
        onSubmitPosFoodBill={async (input) => {
          const result = await createPosBill(input);
          if (!result.bill) {
            throw new Error(
              'Unable to confirm POS bill immediately. Please check pending operations.',
            );
          }
          return result.bill;
        }}
        onBillCompleted={(bill) => {
          setPosFoodCart({});
          void handleBillCreated(bill);
          handleOpenBillDetailPage(bill);
        }}
      />
    );
  }

  return (
    <div className="pos-bills-page view-container">
      {isAllBillsRoute && (
        <header className="pos-header-bar">
          <div className="pos-header-copy">
            <span className="pos-kicker">SETTINGS · POS MANAGEMENT</span>
            <h1 className="pos-title">POS Bills</h1>
            <p className="pos-subtitle">
              Standalone POS bill history, search, Cash &amp; UPI filters, and 58mm thermal printing.
            </p>
          </div>

          <div className="pos-header-controls">
            {(!realtimeConnected || fromCache) && (
              <div className="topbar-status-pill" style={{ background: 'rgba(255, 255, 255, 0.76)', border: '1px solid rgba(224, 192, 181, 0.72)' }}>
                {realtimeConnected ? <Wifi size={13} color="var(--accent-emerald)" /> : <WifiOff size={13} color="var(--accent-amber)" />}
                <span>{fromCache ? 'Offline Cache' : `Sync: ${syncStatus}`}</span>
              </div>
            )}
            {onNavigate && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={() => onNavigate('settings')}
                >
                  <ArrowLeft size={14} />
                  <span>Settings</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary compact"
                  onClick={() => onNavigate('pos-new-sale')}
                >
                  <Plus size={14} />
                  <span>Add Sale</span>
                </button>
              </>
            )}
          </div>
        </header>
      )}

      {isFinancialsRoute && !isAdmin && (
        <div className="pos-bills-page view-container" data-testid="pos-financials-admin-only">
          <header className="pos-header-bar">
            <div className="pos-header-copy">
              <span className="pos-kicker">ACCESS RESTRICTED · ADMIN ONLY</span>
              <h1 className="pos-title">POS Financials</h1>
              <p className="pos-subtitle">
                Revenue reconciliation, setup &amp; food breakdowns, and financial exports are restricted to Admin accounts.
              </p>
            </div>
            {onNavigate && (
              <div className="pos-header-controls">
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  onClick={() => onNavigate('pos-bills')}
                >
                  <ArrowLeft size={14} />
                  <span>POS Bills</span>
                </button>
                <button
                  type="button"
                  className="btn btn-primary compact"
                  onClick={() => onNavigate('settings')}
                >
                  <span>Back to Settings</span>
                </button>
              </div>
            )}
          </header>
        </div>
      )}

      {isFinancialsRoute && isAdmin && !isFinancialsSubRoute && (
        <header className="pos-header-bar">
          <div className="pos-header-copy">
            <span className="pos-kicker">SETTINGS · POS MANAGEMENT</span>
            <h1 className="pos-title">POS Financials</h1>
            <p className="pos-subtitle">
              Standalone counter sales, Cash &amp; UPI reconciliation, setup &amp; food breakdowns, and reports.
            </p>
          </div>

          <div className="pos-header-controls">
            {onNavigate && (
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => onNavigate('settings')}
              >
                <ArrowLeft size={14} />
                <span>Settings</span>
              </button>
            )}
          </div>
        </header>
      )}

      {actionToast && (
        <div
          className={actionToast.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
          role={actionToast.type === 'error' ? 'alert' : 'status'}
          style={{ marginBottom: 0, justifyContent: 'space-between' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            {actionToast.type === 'success' && <CheckCircle2 size={15} color="var(--accent-emerald)" />}
            <span>{actionToast.text}</span>
          </div>
          <button
            type="button"
            className="apple-close-btn"
            style={{ width: '24px', height: '24px' }}
            onClick={() => setActionToast(null)}
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {pendingOperations.length > 0 && (
        <div className="pos-sync-banner" role="alert">
          <div style={{ flex: '1 1 320px' }}>
            <strong>Pending Cloud Sync ({pendingOperations.length} waiting)</strong>
            <div style={{ fontSize: '0.76rem', marginTop: '0.2rem', color: 'var(--text-secondary)' }}>
              Interrupted bills are paused safely so they are never double-charged. Check All Bills or retry safely below.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginTop: '0.55rem' }}>
              {pendingOperations.map((op) => (
                <div key={op.mutationId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.74rem' }}>
                  <span>
                    <code>{op.operation}</code> · <code>{op.mutationId}</code> · <strong>{op.state}</strong>
                    {op.lastError ? ` — ${op.lastError}` : ''}
                  </span>
                  <div style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary compact"
                      disabled={retryingMutationId === op.mutationId}
                      onClick={() => void handleRetryPending(op.mutationId)}
                    >
                      <RefreshCw size={12} />
                      <span>{retryingMutationId === op.mutationId ? 'Retrying...' : 'Verify & Retry Safely'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary compact"
                      onClick={() => void handleDismissPending(op.mutationId)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <button type="button" className="btn btn-secondary compact" onClick={() => void reconcilePending()}>
            <RefreshCw size={13} />
            <span>Check Sync</span>
          </button>
        </div>
      )}

      {error && isAllBillsRoute && (
        <div className="apple-error-banner" role="alert" style={{ marginBottom: 0, justifyContent: 'space-between' }}>
          <span>{error}</span>
          <button type="button" className="btn btn-secondary compact" onClick={() => void refresh(false)}>
            Retry
          </button>
        </div>
      )}

      {isBillDetailRoute && (
        <PosBillDetailView
          billId={selectedBillId || activeRouteBillSnapshot?.id || ''}
          initialBill={
            activeRouteBillSnapshot && (!selectedBillId || activeRouteBillSnapshot.id === selectedBillId)
              ? activeRouteBillSnapshot
              : bills.find((b) => b.id === selectedBillId) ?? null
          }
          onBack={handleBackFromBillDetail}
          onCorrectBill={isAdmin ? (b) => setCorrectingBill(b) : undefined}
          onDeleteBill={isAdmin ? (b) => setDeletingBill(b) : undefined}
          onOpenWalletProfile={
            onNavigate ? (memberIdOrCode) => onNavigate('settings-digital-wallet', memberIdOrCode) : undefined
          }
        />
      )}

      {isPosHomeRoute && !isBillDetailRoute && !isFoodOrderingRoute && (
        <PosHomeView
          bills={bills}
          todaySummary={summary}
          useServerTodaySummary={
            isAdmin
            && filter.dateRange === 'today'
            && Boolean(summary)
            && !bills.some((b) => b.syncStatus === 'PENDING_SYNC')
          }
          loading={loading}
          isAdmin={isAdmin}
          pendingOfflineSyncCount={
            isAdmin ? pendingOperations.filter((op) => op.state === 'pending_offline_sync').length : 0
          }
          onSyncOfflineBills={async () => {
            if (!isAdmin) return;
            await reconcilePending();
            await refreshAllPosViews();
          }}
          onAddSale={() => {
            setPreselectedPosMember(null);
            onNavigate?.('pos-new-sale');
          }}
          onOpenTodaysCollection={() => onNavigate?.('pos-collection')}
          onSelectBill={(bill) => handleOpenBillDetailPage(bill, 'pos-bills')}
        />
      )}

      {isCollectionRoute && !isBillDetailRoute && isAdmin && (
        <PosTodaysCollectionView
          bills={bills}
          loading={loading}
          onBackToPosHome={() => onNavigate?.('pos-bills')}
          onSelectBill={(bill) => handleOpenBillDetailPage(bill, 'pos-collection')}
          onRefresh={() => void refreshAllPosViews()}
        />
      )}

      {isNewSaleRoute && !isBillDetailRoute && (
        <PosBillBuilder
          pricingMatrix={effectivePricingMatrix}
          pricingLoading={pricingLoading}
          pricingError={pricingError}
          onRetryPricing={() => void loadPricing(true)}
          onBillCreated={(bill) => void handleBillCreated(bill)}
          onViewBill={isAdmin ? (bill) => {
            setIsFreshDetailPreview(true);
            setSelectedDetailBill(bill);
          } : undefined}
          onOpenAllBills={isAdmin ? () => onNavigate?.('pos-all-bills') : undefined}
          onBackToPosHome={() => onNavigate?.('pos-bills')}
          onOpenFoodCounter={onNavigate ? () => onNavigate('pos-food') : undefined}
          onManageMenu={isAdmin && onNavigate ? () => onNavigate('food-menu') : undefined}
          onManageRates={isAdmin && onNavigate ? () => onNavigate('settings-setups') : undefined}
          walletSplitSupported={isAdmin && backendCapabilities.walletSplitSupported}
          preselectedMember={isAdmin ? preselectedPosMember : null}
          onConsumePreselectedMember={() => setPreselectedPosMember(null)}
          onTopupMember={isAdmin ? topupDigitalWalletMember : undefined}
          onOpenWalletProfile={
            isAdmin && onNavigate
              ? (member) => onNavigate('settings-digital-wallet', member.id)
              : undefined
          }
          onUnresolvedCreate={() => void refresh(true)}
          sessions={liveSessionsHook.sessions}
          bookings={liveBookingsHook.upcomingBookings}
          nowMs={liveSessionsHook.now}
          sessionsLoaded={!liveSessionsHook.loading}
          onViewLiveSessions={
            onNavigate
              ? () => {
                  liveSessionsHook.refreshSessions();
                  onNavigate('live-sessions');
                }
              : undefined
          }
        />
      )}

      {isAllBillsRoute && !isBillDetailRoute && (
        <PosHistoryTable
          bills={bills}
          summary={summary}
          loading={loading}
          filter={filter}
          page={page}
          totalCount={totalCount}
          totalPages={totalPages}
          onChangeFilter={(patch) => setFilter((prev) => ({ ...prev, ...patch }))}
          onSelectBill={(bill) => handleOpenBillDetailPage(bill, 'pos-all-bills')}
          onCorrectBill={isAdmin ? (b) => setCorrectingBill(b) : undefined}
          onDeleteBill={isAdmin ? (b) => setDeletingBill(b) : undefined}
          onStaleBillNotFound={() => void refreshAllPosViews()}
        />
      )}

      {isAdmin && activeRoute === 'pos-financials-food' && (
        <PosFoodRevenueView
          financials={financials}
          loading={financialsLoading}
          error={financialsError}
          filter={financialFilter}
          initialCategoryFilter={selectedFoodCategoryFilter}
          onChangeFilter={(nextFilter) => setFinancialFilter(nextFilter)}
          onRefresh={() => void refreshFinancials(false)}
          onBack={() => onNavigate?.('pos-financials')}
        />
      )}

      {isAdmin && activeRoute === 'pos-financials-setup' && (
        <PosSetupRevenueView
          financials={financials}
          loading={financialsLoading}
          error={financialsError}
          filter={financialFilter}
          initialCategory={selectedSetupCategoryFilter}
          onChangeFilter={(nextFilter) => setFinancialFilter(nextFilter)}
          onRefresh={() => void refreshFinancials(false)}
          onBack={() => onNavigate?.('pos-financials')}
        />
      )}

      {isAdmin && activeRoute === 'pos-financials-exports' && (
        <PosFinancialExportsView
          financials={financials}
          loading={financialsLoading}
          error={financialsError}
          filter={financialFilter}
          onChangeFilter={(nextFilter) => setFinancialFilter(nextFilter)}
          onRefresh={() => void refreshFinancials(false)}
          onBack={() => onNavigate?.('pos-financials')}
        />
      )}

      {isAdmin && activeRoute === 'pos-financials' && (
        <PosFinancialsView
          financials={financials}
          loading={financialsLoading}
          error={financialsError}
          filter={financialFilter}
          onChangeFilter={(nextFilter) => setFinancialFilter(nextFilter)}
          onRefresh={() => void refreshFinancials(false)}
          onInspectDateBills={handleInspectDateBills}
          onOpenFoodRevenue={(catFilter) => {
            setSelectedFoodCategoryFilter(catFilter);
            onNavigate?.('pos-financials-food');
          }}
          onOpenSetupRevenue={(cat) => {
            setSelectedSetupCategoryFilter(cat);
            onNavigate?.('pos-financials-setup');
          }}
          onOpenExports={() => onNavigate?.('pos-financials-exports')}
          onOpenAllBills={() => onNavigate?.('pos-all-bills')}
        />
      )}

      <PosBillDetailModal
        bill={selectedDetailBill}
        isFreshCreation={isFreshDetailPreview}
        onClose={() => setSelectedDetailBill(null)}
        onCorrectBill={
          isAdmin
            ? (target) => {
                setSelectedDetailBill(null);
                setCorrectingBill(target);
              }
            : undefined
        }
        onDeleteBill={
          isAdmin
            ? (target) => {
                setSelectedDetailBill(null);
                setDeletingBill(target);
              }
            : undefined
        }
      />

      {isAdmin && (
        <>
          <PosBillCorrectionModal
            bill={correctingBill}
            pricingMatrix={effectivePricingMatrix}
            onClose={() => setCorrectingBill(null)}
            onCorrected={(updated) => void handleBillCorrected(updated)}
          />

          <PosBillDeleteModal
            bill={deletingBill}
            onClose={() => setDeletingBill(null)}
            onDeleted={(result) => void handleBillDeleted(result)}
          />
        </>
      )}
    </div>
  );
}
