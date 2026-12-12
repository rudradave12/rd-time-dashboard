import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  History,
  PlusCircle,
  RefreshCw,
  UtensilsCrossed,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  PosBill,
  PosBillDeleteResult,
  PosFinancialsFilter,
  PosPricingMatrixResponse,
} from '@rd-dashboard/shared';
import {
  dismissPendingPosOperation,
  fetchPosPricingRules,
  retryUnresolvedOperation,
} from '../../services/posApi.ts';
import { usePosBills } from '../../hooks/usePosBills.ts';
import { PosBillBuilder } from '../pos/PosBillBuilder.tsx';
import { PosBillCorrectionModal } from '../pos/PosBillCorrectionModal.tsx';
import { PosBillDeleteModal } from '../pos/PosBillDeleteModal.tsx';
import { PosBillDetailModal } from '../pos/PosBillDetailModal.tsx';
import { PosFinancialsView } from '../pos/PosFinancialsView.tsx';
import { PosHistoryTable } from '../pos/PosHistoryTable.tsx';
import '../../styles/pos-bills.css';

type PosSectionTab = 'new-bill' | 'all-bills' | 'financials';

export interface PosBillsViewProps {
  readonly onNavigate?: (view: string) => void;
}

export function PosBillsView({ onNavigate: _onNavigate }: PosBillsViewProps) {
  const [section, setSection] = useState<PosSectionTab>('new-bill');
  const [selectedDetailBill, setSelectedDetailBill] = useState<PosBill | null>(null);
  const [isFreshDetailPreview, setIsFreshDetailPreview] = useState<boolean>(false);
  const [correctingBill, setCorrectingBill] = useState<PosBill | null>(null);
  const [deletingBill, setDeletingBill] = useState<PosBill | null>(null);
  const [actionToast, setActionToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [retryingMutationId, setRetryingMutationId] = useState<string | null>(null);

  const [pricingMatrix, setPricingMatrix] = useState<PosPricingMatrixResponse | null>(null);
  const [pricingLoading, setPricingLoading] = useState<boolean>(true);
  const [pricingError, setPricingError] = useState<string | null>(null);

  const [financialFilter, setFinancialFilter] = useState<PosFinancialsFilter>({ dateRange: 'today' });

  const loadPricing = useCallback(async (forceRefresh = false) => {
    setPricingLoading(true);
    setPricingError(null);
    try {
      const matrix = await fetchPosPricingRules({ forceRefresh });
      setPricingMatrix(matrix);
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
    loadFinancialsOnMount: true,
    onFoodCatalogChanged: () => {
      void loadPricing(true);
    },
  });

  useEffect(() => {
    void loadPricing(false);
  }, [loadPricing]);

  const refreshAllPosViews = useCallback(async () => {
    await Promise.all([
      refresh(true),
      refreshFinancials(true),
    ]);
  }, [refresh, refreshFinancials]);

  const handleBillCreated = async (bill: PosBill) => {
    setActionToast({
      type: 'success',
      text: `Created bill ${bill.billNumber} (₹${bill.totalAmountInr} · Cash ₹${bill.cashAmountInr} / UPI ₹${bill.upiAmountInr}).`,
    });
    await refreshAllPosViews();
  };

  const handleBillCorrected = async (updatedBill: PosBill) => {
    setCorrectingBill(null);
    if (selectedDetailBill?.id === updatedBill.id) {
      setSelectedDetailBill(updatedBill);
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
    if (correctingBill?.id === result.deletedBillId) {
      setCorrectingBill(null);
    }
    setActionToast({
      type: 'success',
      text: `Permanently deleted ${result.billNumber} and deducted its Cash/UPI totals from Financials.`,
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
    setSection('all-bills');
  };

  return (
    <div className="pos-bills-page view-container">
      <header className="pos-header-bar">
        <div className="pos-header-copy">
          <span className="pos-kicker">INDEPENDENT POS BILLING &amp; ACCOUNTING</span>
          <h1 className="pos-title">POS Bills &amp; Counter Register</h1>
          <p className="pos-subtitle">
            Multi-setup counter billing, +30m pricing extensions, atomic Cash/UPI splits, 58mm receipts, and financials exports.
          </p>
        </div>

        <div className="pos-header-controls">
          <div className="topbar-status-pill" style={{ background: 'rgba(5,7,10,0.4)' }}>
            {realtimeConnected ? <Wifi size={13} color="var(--accent-emerald)" /> : <WifiOff size={13} color="var(--accent-amber)" />}
            <span>{fromCache ? 'Offline Cache' : realtimeConnected ? 'Live Sync' : `Sync: ${syncStatus}`}</span>
          </div>

          {_onNavigate && (
            <button
              type="button"
              className="btn btn-secondary compact"
              onClick={() => _onNavigate('food-menu')}
              title="Open Dynamic Food Menu & Add-ons Manager"
            >
              <UtensilsCrossed size={14} />
              <span>Manage Menu</span>
            </button>
          )}

          <div className="pos-mode-tabs" role="tablist" aria-label="POS Bills sections">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'new-bill'}
              className={`pos-mode-tab ${section === 'new-bill' ? 'active' : ''}`}
              onClick={() => setSection('new-bill')}
            >
              <PlusCircle size={15} />
              <span>NEW BILL</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'all-bills'}
              className={`pos-mode-tab ${section === 'all-bills' ? 'active' : ''}`}
              onClick={() => setSection('all-bills')}
            >
              <History size={15} />
              <span>ALL BILLS</span>
              <span className="pos-tab-count">{totalCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'financials'}
              className={`pos-mode-tab ${section === 'financials' ? 'active' : ''}`}
              onClick={() => setSection('financials')}
            >
              <BarChart3 size={15} />
              <span>FINANCIALS</span>
            </button>
          </div>
        </div>
      </header>

      {section !== 'financials' && (
        <section className="pos-kpi-row" aria-label="POS billing quick metrics">
          <div className="pos-kpi-card">
            <span className="pos-kpi-label">Bills ({filter.dateRange ?? 'today'})</span>
            <strong className="pos-kpi-value">{summary?.totalBills ?? 0}</strong>
          </div>
          <div className="pos-kpi-card">
            <span className="pos-kpi-label">Total Sales ({filter.dateRange ?? 'today'})</span>
            <strong className="pos-kpi-value">₹{(summary?.totalBilledInr ?? 0).toLocaleString('en-IN')}</strong>
          </div>
          <div className="pos-kpi-card">
            <span className="pos-kpi-label">Cash Collected ({filter.dateRange ?? 'today'})</span>
            <strong className="pos-kpi-value" style={{ color: 'var(--accent-emerald)' }}>
              ₹{(summary?.totalCashInr ?? 0).toLocaleString('en-IN')}
            </strong>
          </div>
          <div className="pos-kpi-card">
            <span className="pos-kpi-label">UPI Collected ({filter.dateRange ?? 'today'})</span>
            <strong className="pos-kpi-value" style={{ color: 'var(--accent-cyan)' }}>
              ₹{(summary?.totalUpiInr ?? 0).toLocaleString('en-IN')}
            </strong>
          </div>
        </section>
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
            <strong>Unresolved Cloud Sync ({pendingOperations.length} pending)</strong>
            <div style={{ fontSize: '0.76rem', marginTop: '0.2rem', color: 'var(--text-secondary)' }}>
              Financial requests interrupted over the network are never re-submitted automatically. Verify All Bills or use safe idempotent retry with original mutation ID.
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

      {error && section === 'all-bills' && (
        <div className="apple-error-banner" role="alert" style={{ marginBottom: 0, justifyContent: 'space-between' }}>
          <span>{error}</span>
          <button type="button" className="btn btn-secondary compact" onClick={() => void refresh(false)}>
            Retry
          </button>
        </div>
      )}

      {section === 'new-bill' && (
        <PosBillBuilder
          pricingMatrix={pricingMatrix}
          pricingLoading={pricingLoading}
          pricingError={pricingError}
          onRetryPricing={() => void loadPricing(true)}
          onBillCreated={(bill) => void handleBillCreated(bill)}
          onViewBill={(bill) => {
            setIsFreshDetailPreview(true);
            setSelectedDetailBill(bill);
          }}
          onOpenAllBills={() => setSection('all-bills')}
          onUnresolvedCreate={() => void refresh(true)}
        />
      )}

      {section === 'all-bills' && (
        <PosHistoryTable
          bills={bills}
          loading={loading}
          filter={filter}
          page={page}
          totalCount={totalCount}
          totalPages={totalPages}
          onChangeFilter={(patch) => setFilter((prev) => ({ ...prev, ...patch }))}
          onSelectBill={(b) => {
            setIsFreshDetailPreview(false);
            setSelectedDetailBill(b);
          }}
          onCorrectBill={(b) => setCorrectingBill(b)}
          onDeleteBill={(b) => setDeletingBill(b)}
          onStaleBillNotFound={() => void refreshAllPosViews()}
        />
      )}

      {section === 'financials' && (
        <PosFinancialsView
          financials={financials}
          loading={financialsLoading}
          error={financialsError}
          filter={financialFilter}
          onChangeFilter={(nextFilter) => setFinancialFilter(nextFilter)}
          onRefresh={() => void refreshFinancials(false)}
          onInspectDateBills={handleInspectDateBills}
        />
      )}

      <PosBillDetailModal
        bill={selectedDetailBill}
        isFreshCreation={isFreshDetailPreview}
        onClose={() => setSelectedDetailBill(null)}
        onCorrectBill={(target) => {
          setSelectedDetailBill(null);
          setCorrectingBill(target);
        }}
        onDeleteBill={(target) => {
          setSelectedDetailBill(null);
          setDeletingBill(target);
        }}
      />

      <PosBillCorrectionModal
        bill={correctingBill}
        pricingMatrix={pricingMatrix}
        onClose={() => setCorrectingBill(null)}
        onCorrected={(updated) => void handleBillCorrected(updated)}
      />

      <PosBillDeleteModal
        bill={deletingBill}
        onClose={() => setDeletingBill(null)}
        onDeleted={(result) => void handleBillDeleted(result)}
      />
    </div>
  );
}
