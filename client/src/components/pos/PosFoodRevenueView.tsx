import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Search,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  PosFinancialsFilter,
  PosFinancialsReport,
} from '@rd-dashboard/shared';
import {
  filterAndGroupFoodRevenue,
  formatInrAmount,
  getAuthoritativeFoodSalesInr,
  type FoodRevenueSortBy,
} from '../../utils/posFinancialsModel.ts';
import { FoodOrderThumbnail } from '../history/HistoryFoodArtwork.tsx';
import { PosFinancialsPeriodBar } from './financials/PosFinancialsPeriodBar.tsx';

export interface PosFoodRevenueViewProps {
  readonly financials: PosFinancialsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filter: PosFinancialsFilter;
  readonly initialCategoryFilter?: string;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
}

export function PosFoodRevenueView({
  financials,
  loading,
  error,
  filter,
  initialCategoryFilter,
  onChangeFilter,
  onRefresh,
  onBack,
}: PosFoodRevenueViewProps) {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialCategoryFilter || 'ALL');
  const [sortBy, setSortBy] = useState<FoodRevenueSortBy>('revenue');
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCategoryFilter(initialCategoryFilter || 'ALL');
  }, [initialCategoryFilter]);

  const result = useMemo(
    () =>
      filterAndGroupFoodRevenue(financials?.foodRevenue, {
        searchQuery,
        categoryFilter,
        sortBy,
      }),
    [financials?.foodRevenue, searchQuery, categoryFilter, sortBy],
  );

  const authoritativeFoodSales = financials ? getAuthoritativeFoodSalesInr(financials) : 0;
  const maxItemRevenue = useMemo(
    () => Math.max(...result.filteredItems.map((i) => i.totalRevenueInr), 1),
    [result.filteredItems],
  );

  const toggleCategory = (categoryId: string) => {
    setCollapsedCategories((prev) => ({
      ...prev,
      [categoryId]: !prev[categoryId],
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
          <h1>Food &amp; Add-ons Revenue</h1>
          <p>Standalone POS counter food &amp; add-on item breakdown</p>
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

      {/* Charcoal Summary Strip */}
      <section className="rd-posf-sub-hero" aria-label="Food revenue summary">
        <div className="rd-posf-sub-hero-main">
          <span>
            {categoryFilter === 'ALL' && !searchQuery.trim()
              ? 'Total Food & Add-ons Sales'
              : 'Filtered Food & Add-ons Sales'}
          </span>
          <strong className="tabular-nums">
            {formatInrAmount(
              categoryFilter === 'ALL' && !searchQuery.trim()
                ? authoritativeFoodSales
                : result.totalRevenueInr,
            )}
          </strong>
        </div>
        <div className="rd-posf-sub-hero-metrics">
          <div>
            <span>Items Sold</span>
            <strong className="tabular-nums">{result.totalQuantity}</strong>
          </div>
          <div>
            <span>Menu Items</span>
            <strong className="tabular-nums">{result.filteredItems.length}</strong>
          </div>
          <div>
            <span>Categories</span>
            <strong className="tabular-nums">{result.groups.length}</strong>
          </div>
        </div>
      </section>

      {/* Search, Category Filter & Sort Toolbar */}
      <section className="rd-posf-controls-card" aria-label="Food revenue search and filters">
        <div className="rd-posf-controls-row">
          <label className="rd-posf-search-wrap">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search food item or add-on…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search food or add-on item"
            />
            {searchQuery && (
              <button
                type="button"
                className="rd-posf-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </label>

          <div className="rd-posf-sort-group" role="group" aria-label="Sort food items">
            <span className="rd-posf-sort-icon" aria-hidden="true">
              <ArrowUpDown size={13} />
            </span>
            <button
              type="button"
              className={`rd-posf-sort-btn ${sortBy === 'revenue' ? 'is-active' : ''}`}
              aria-pressed={sortBy === 'revenue'}
              onClick={() => setSortBy('revenue')}
            >
              Revenue
            </button>
            <button
              type="button"
              className={`rd-posf-sort-btn ${sortBy === 'quantity' ? 'is-active' : ''}`}
              aria-pressed={sortBy === 'quantity'}
              onClick={() => setSortBy('quantity')}
            >
              Quantity
            </button>
          </div>
        </div>

        {result.availableCategories.length > 0 && (
          <div className="rd-posf-cat-filter-row" role="group" aria-label="Filter by menu category">
            <button
              type="button"
              className={`rd-posf-cat-chip ${categoryFilter === 'ALL' ? 'is-active' : ''}`}
              aria-pressed={categoryFilter === 'ALL'}
              onClick={() => setCategoryFilter('ALL')}
            >
              All Categories
            </button>
            {result.availableCategories.map((cat) => {
              const isSelected =
                categoryFilter === cat.id ||
                categoryFilter.toLowerCase() === cat.label.toLowerCase();
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`rd-posf-cat-chip ${isSelected ? 'is-active' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => setCategoryFilter(cat.id)}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Grouped Item Cards (Zero HTML Tables) */}
      {loading && !financials ? (
        <div className="rd-posf-skeleton-stack">
          <div className="rd-posf-skeleton is-card" />
          <div className="rd-posf-skeleton is-card" />
        </div>
      ) : result.groups.length === 0 ? (
        <section className="rd-posf-empty-card">
          <UtensilsCrossed size={28} strokeWidth={1.9} />
          <h2>No food revenue items found</h2>
          <p>
            {searchQuery || categoryFilter !== 'ALL'
              ? 'No items matched your current search or category filter.'
              : 'No standalone POS food or add-on sales were recorded for this reporting period.'}
          </p>
          {(searchQuery || categoryFilter !== 'ALL') && (
            <button
              type="button"
              className="rd-posf-secondary-btn"
              onClick={() => {
                setSearchQuery('');
                setCategoryFilter('ALL');
              }}
            >
              Reset Filters
            </button>
          )}
        </section>
      ) : (
        <div className="rd-posf-group-stack">
          {result.groups.map((group) => {
            const isCollapsed = Boolean(collapsedCategories[group.categoryId]);
            return (
              <section key={group.categoryId} className="rd-posf-group-card">
                <button
                  type="button"
                  className="rd-posf-group-head"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleCategory(group.categoryId)}
                >
                  <div className="rd-posf-group-head-left">
                    <h2>{group.categoryLabel}</h2>
                    <span className="tabular-nums">
                      {group.items.length} {group.items.length === 1 ? 'item' : 'items'} ·{' '}
                      {group.totalQuantity} sold · {group.shareOfFoodSalesPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="rd-posf-group-head-right">
                    <strong className="tabular-nums">
                      {formatInrAmount(group.totalRevenueInr)}
                    </strong>
                    {isCollapsed ? <ChevronDown size={17} /> : <ChevronUp size={17} />}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="rd-posf-food-cards-grid">
                    {group.items.map((item) => {
                      const pct = Math.min(
                        100,
                        Math.max(item.totalRevenueInr > 0 ? 5 : 0, (item.totalRevenueInr / maxItemRevenue) * 100),
                      );
                      return (
                        <article key={item.foodItemId} className="rd-posf-food-item-card">
                          <div className="rd-posf-food-item-top">
                            <FoodOrderThumbnail
                              category={item.categoryLabel}
                              name={item.foodName}
                              size="md"
                            />
                            <div className="rd-posf-food-item-copy">
                              <h3>{item.foodName}</h3>
                              <p>
                                {item.categoryLabel}
                                {item.itemType === 'ADD_ON' ? ' · Add-on' : ''}
                              </p>
                            </div>
                            <div className="rd-posf-food-item-amount">
                              <strong className="tabular-nums">
                                {formatInrAmount(item.totalRevenueInr)}
                              </strong>
                              <span className="tabular-nums">{item.totalQuantity} sold</span>
                            </div>
                          </div>

                          <div className="rd-posf-food-item-meta">
                            <span className="tabular-nums">
                              {item.billCount} {item.billCount === 1 ? 'bill' : 'bills'}
                            </span>
                            <div className="rd-posf-light-bar-track is-slim" aria-hidden="true">
                              <div className="rd-posf-light-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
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
