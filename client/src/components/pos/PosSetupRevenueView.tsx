import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Gamepad2,
  RefreshCw,
} from 'lucide-react';
import { GamingSetupIcon } from '../gaming/GamingPlatformIcons.tsx';
import type {
  PosFinancialsFilter,
  PosFinancialsReport,
  PosSetupCategory,
} from '@rd-dashboard/shared';
import {
  formatInrAmount,
  getAuthoritativeSetupSalesInr,
  groupSetupRevenueByCategory,
} from '../../utils/posFinancialsModel.ts';
import { PosFinancialsPeriodBar } from './financials/PosFinancialsPeriodBar.tsx';

export interface PosSetupRevenueViewProps {
  readonly financials: PosFinancialsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: PosFinancialsFilter;
  readonly initialCategory?: PosSetupCategory;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
}

function renderCategoryIcon(category: PosSetupCategory) {
  return <GamingSetupIcon kind={category} variant="glyph" size={18} />;
}

export function PosSetupRevenueView({
  financials,
  loading,
  error,
  filter,
  initialCategory,
  onChangeFilter,
  onRefresh,
  onBack,
}: PosSetupRevenueViewProps) {
  const groups = useMemo(
    () => (financials ? groupSetupRevenueByCategory(financials) : []),
    [financials],
  );

  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [selectedCategory, setSelectedCategory] = useState<PosSetupCategory | 'ALL'>(
    initialCategory ?? 'ALL',
  );

  useEffect(() => {
    setSelectedCategory(initialCategory ?? 'ALL');
    if (initialCategory) {
      setExpandedMap((prev) => ({ ...prev, [initialCategory]: true }));
    }
  }, [initialCategory]);

  const visibleGroups = useMemo(
    () =>
      selectedCategory === 'ALL'
        ? groups
        : groups.filter((g) => g.category === selectedCategory),
    [groups, selectedCategory],
  );

  const authoritativeSetupSales = financials ? getAuthoritativeSetupSalesInr(financials) : 0;
  const totalBills = groups.reduce((sum, g) => sum + g.totalBills, 0);
  const totalHours = groups.reduce((sum, g) => sum + g.totalHours, 0);
  const activeSetups = groups.reduce((sum, g) => sum + g.activeSetupCount, 0);

  const isGroupExpanded = (category: PosSetupCategory): boolean => {
    if (selectedCategory === category) return true;
    if (expandedMap[category] !== undefined) return expandedMap[category];
    return true;
  };

  const toggleGroup = (category: PosSetupCategory) => {
    setExpandedMap((prev) => ({
      ...prev,
      [category]: !isGroupExpanded(category),
    }));
  };

  return (
    <div className="rd-posf-page">
      {/* Sub-page Navigation Header */}
      <header className="rd-posf-sub-header">
        <button type="button" className="rd-posf-back-btn" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>POS Financials</span>
        </button>
        <div className="rd-posf-sub-title">
          <h1>Setup-wise Revenue</h1>
          <p>Gaming station earnings grouped by console &amp; PC category</p>
        </div>
      </header>

      {/* Shared Reporting Period Selector */}
      <PosFinancialsPeriodBar
        financials={financials}
        filter={filter}
        loading={loading}
        onChangeFilter={onChangeFilter}
        onRefresh={onRefresh}
      />

      {error && (
        <div className="rd-posf-alert is-error" role="alert">
          <div className="rd-posf-alert-copy">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
          <button type="button" className="rd-posf-alert-btn" onClick={onRefresh}>
            <RefreshCw size={13} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Charcoal Summary Banner */}
      <section className="rd-posf-sub-hero" aria-label="Setup revenue summary">
        <div className="rd-posf-sub-hero-main">
          <span>Total Setup Sales</span>
          <strong className="tabular-nums">{formatInrAmount(authoritativeSetupSales)}</strong>
        </div>
        <div className="rd-posf-sub-hero-metrics">
          <div>
            <span>Setup Bills</span>
            <strong className="tabular-nums">{totalBills}</strong>
          </div>
          <div>
            <span>Hours Billed</span>
            <strong className="tabular-nums">{totalHours}h</strong>
          </div>
          <div>
            <span>Active Setups</span>
            <strong className="tabular-nums">{activeSetups}</strong>
          </div>
        </div>
      </section>

      {/* Gaming Category Filter Chips */}
      {groups.length > 1 && (
        <section className="rd-posf-controls-card" aria-label="Filter by gaming category">
          <div className="rd-posf-cat-filter-row" role="group" aria-label="Gaming setup categories">
            <button
              type="button"
              className={`rd-posf-cat-chip ${selectedCategory === 'ALL' ? 'is-active' : ''}`}
              aria-pressed={selectedCategory === 'ALL'}
              onClick={() => setSelectedCategory('ALL')}
            >
              All Categories ({groups.length})
            </button>
            {groups.map((group) => (
              <button
                key={group.category}
                type="button"
                className={`rd-posf-cat-chip ${selectedCategory === group.category ? 'is-active' : ''}`}
                aria-pressed={selectedCategory === group.category}
                onClick={() => setSelectedCategory(group.category)}
              >
                {group.categoryLabel}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Expandable Category Summary Cards + Individual Setup Cards (Zero Wide Tables) */}
      {loading && !financials ? (
        <div className="rd-posf-skeleton-stack">
          <div className="rd-posf-skeleton is-card" />
          <div className="rd-posf-skeleton is-card" />
        </div>
      ) : visibleGroups.length === 0 ? (
        <section className="rd-posf-empty-card">
          <Gamepad2 size={28} strokeWidth={1.9} />
          <h2>No setup revenue recorded</h2>
          <p>
            No gaming setup billing was recorded for the selected reporting period.
          </p>
        </section>
      ) : (
        <div className="rd-posf-group-stack">
          {visibleGroups.map((group) => {
            const expanded = isGroupExpanded(group.category);
            const maxRowRevenue = Math.max(...group.rows.map((r) => r.totalRevenueInr), 1);

            return (
              <section key={group.category} className="rd-posf-group-card">
                <button
                  type="button"
                  className="rd-posf-group-head"
                  aria-expanded={expanded}
                  onClick={() => toggleGroup(group.category)}
                >
                  <div className="rd-posf-group-head-left">
                    <div className="rd-posf-setup-cat-title">
                      <span className="rd-posf-setup-cat-icon" aria-hidden="true">
                        {renderCategoryIcon(group.category)}
                      </span>
                      <div>
                        <h2>{group.categoryLabel}</h2>
                        <span className="tabular-nums">
                          {group.totalBills} {group.totalBills === 1 ? 'bill' : 'bills'} ·{' '}
                          {group.totalPlayers} {group.totalPlayers === 1 ? 'player' : 'players'} ·{' '}
                          {group.totalHours}h · {group.shareOfSetupSalesPct.toFixed(1)}% of setup sales
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="rd-posf-group-head-right">
                    <div className="rd-posf-subtotal-copy">
                      <span>Subtotal</span>
                      <strong className="tabular-nums">
                        {formatInrAmount(group.totalRevenueInr)}
                      </strong>
                    </div>
                    {expanded ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
                  </div>
                </button>

                <div className="rd-posf-group-progress-wrap" aria-hidden="true">
                  <div className="rd-posf-light-bar-track">
                    <div
                      className="rd-posf-light-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.max(group.totalRevenueInr > 0 ? 4 : 0, group.shareOfSetupSalesPct))}%`,
                      }}
                    />
                  </div>
                </div>

                {expanded && (
                  <div className="rd-posf-setup-cards-grid">
                    {group.rows.map((row) => {
                      const pct =
                        row.totalRevenueInr > 0
                          ? Math.min(100, Math.max(5, (row.totalRevenueInr / maxRowRevenue) * 100))
                          : 0;
                      const isIdle = row.totalRevenueInr === 0 && row.billCount === 0;

                      return (
                        <article
                          key={row.setupId}
                          className={`rd-posf-setup-item-card ${isIdle ? 'is-idle' : ''}`}
                        >
                          <div className="rd-posf-setup-item-top">
                            <div>
                              <h3>{row.setupCode}</h3>
                              <p className="tabular-nums">
                                {row.billCount} {row.billCount === 1 ? 'bill' : 'bills'} ·{' '}
                                {row.totalHours}h
                                {row.totalPlayers > 0 ? ` · ${row.totalPlayers}P` : ''}
                              </p>
                            </div>
                            <strong className="rd-posf-setup-item-rev tabular-nums">
                              {formatInrAmount(row.totalRevenueInr)}
                            </strong>
                          </div>

                          {row.totalExtensions > 0 && (
                            <div className="rd-posf-setup-ext-line tabular-nums">
                              <span>Initial {formatInrAmount(row.initialRevenueInr)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                +{row.totalExtensions * 30}m Ext{' '}
                                {formatInrAmount(row.extensionRevenueInr)}
                              </span>
                            </div>
                          )}

                          <div className="rd-posf-light-bar-track is-slim" aria-hidden="true">
                            <div className="rd-posf-light-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
