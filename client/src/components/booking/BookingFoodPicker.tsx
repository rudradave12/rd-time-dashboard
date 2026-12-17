import React, { useEffect, useMemo, useState } from 'react';
import { Minus, RefreshCw, Search, Trash2, UtensilsCrossed } from 'lucide-react';
import type {
  BookingFoodItemId,
  BookingFoodSelection,
} from '@rd-dashboard/shared';
import type { BookingFoodCatalogCategory } from '../../services/api.ts';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import { FoodProductThumbnail } from '../food/FoodCategoryArtwork.tsx';
import {
  buildBookingFoodSummary,
  formatInrAmount,
  type BookingFoodCatalogPricedItem,
} from '../../utils/bookingsModel.ts';

export interface BookingFoodPickerProps {
  value: BookingFoodSelection[];
  onChange: (next: BookingFoodSelection[]) => void;
  menuItems: readonly BookingFoodCatalogPricedItem[];
  categories: readonly BookingFoodCatalogCategory[];
  loading?: boolean;
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  enabledItemIds?: ReadonlySet<BookingFoodItemId> | null;
  initialLockedQuantities?: ReadonlyMap<BookingFoodItemId, number> | null;
  disabled?: boolean;
}

export const BookingFoodPicker: React.FC<BookingFoodPickerProps> = ({
  value,
  onChange,
  menuItems,
  categories,
  loading = false,
  catalogError = null,
  onRetryCatalog,
  enabledItemIds = null,
  initialLockedQuantities = null,
  disabled = false,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const quantityById = useMemo(
    () => new Map<string, number>(value.map((entry) => [entry.itemId.trim().toLowerCase(), entry.quantity])),
    [value],
  );

  const priceLookup = useMemo(() => {
    const map = new Map<string, { priceInr: number | null; categoryName?: string; itemType?: 'FOOD' | 'ADD_ON' }>();
    for (const item of menuItems) {
      map.set(item.id.trim().toLowerCase(), {
        priceInr: item.priceInr,
        categoryName: item.categoryName,
        itemType: item.itemType,
      });
    }
    return map;
  }, [menuItems]);

  const dynamicCategories = useMemo(() => {
    if (categories.length > 0) {
      return [...categories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }
    const map = new Map<string, { id: string; name: string; sortOrder: number }>();
    for (const item of menuItems) {
      if (!item.categoryId || map.has(item.categoryId)) continue;
      map.set(item.categoryId, {
        id: item.categoryId,
        name: item.categoryName || item.categoryId,
        sortOrder: item.categorySortOrder ?? 999,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  }, [categories, menuItems]);

  useEffect(() => {
    if (categoryFilter !== 'ALL' && !dynamicCategories.some((c) => c.id === categoryFilter)) {
      setCategoryFilter('ALL');
    }
  }, [categoryFilter, dynamicCategories]);

  const normalizedEnabledIds = useMemo(() => {
    if (!enabledItemIds || enabledItemIds.size === 0) return null;
    const set = new Set<string>();
    for (const id of enabledItemIds) {
      const normalized = String(id || '').trim().toLowerCase();
      if (normalized) set.add(normalized);
    }
    return set.size > 0 ? set : null;
  }, [enabledItemIds]);

  const normalizedLockedQuantities = useMemo(() => {
    if (!initialLockedQuantities) return null;
    const map = new Map<string, number>();
    for (const [id, qty] of initialLockedQuantities.entries()) {
      const normalized = String(id || '').trim().toLowerCase();
      if (normalized && qty > 0) map.set(normalized, qty);
    }
    return map;
  }, [initialLockedQuantities]);

  const isMenuItemSelectable = (item: BookingFoodCatalogPricedItem): boolean => {
    const normalizedId = item.id.trim().toLowerCase();
    const hasPositivePrice = item.priceInr !== null && item.priceInr > 0;
    if (hasPositivePrice) return true;
    if (!normalizedEnabledIds) return item.priceConfigured !== false;
    return normalizedEnabledIds.has(normalizedId) || item.priceConfigured;
  };

  const setItemQuantity = (
    itemIdRaw: string,
    name: string,
    nextQty: number,
    menuItemOverride?: BookingFoodCatalogPricedItem,
  ) => {
    if (disabled) return;
    const itemId = itemIdRaw.trim().toLowerCase();
    const matchedItem =
      menuItemOverride ?? menuItems.find((entry) => entry.id.trim().toLowerCase() === itemId);
    const isItemEnabled = matchedItem
      ? isMenuItemSelectable(matchedItem)
      : !normalizedEnabledIds || normalizedEnabledIds.has(itemId);
    const preservedMaxQty = normalizedLockedQuantities?.get(itemId) ?? 0;
    const currentQty = quantityById.get(itemId) ?? 0;
    const clampedTarget = Math.min(999, Math.trunc(nextQty));

    if (!isItemEnabled && clampedTarget > Math.max(preservedMaxQty, currentQty)) {
      return;
    }

    const updatedMap = new Map(quantityById);
    if (clampedTarget <= 0) {
      updatedMap.delete(itemId);
    } else {
      updatedMap.set(
        itemId,
        !isItemEnabled ? Math.min(clampedTarget, Math.max(preservedMaxQty, currentQty)) : clampedTarget,
      );
    }

    const existingNameById = new Map(
      value.map((entry) => [entry.itemId.trim().toLowerCase(), entry.name]),
    );
    const ordered: BookingFoodSelection[] = [];
    const seen = new Set<string>();

    for (const menuItem of menuItems) {
      const mid = menuItem.id.trim().toLowerCase();
      const q = updatedMap.get(mid);
      if (q && q > 0) {
        ordered.push({
          itemId: menuItem.id,
          name: mid === itemId ? name : menuItem.name,
          quantity: q,
          categoryId: menuItem.categoryId,
          categoryName: menuItem.categoryName,
          itemType: menuItem.itemType,
        });
        seen.add(mid);
      }
    }

    for (const [id, q] of updatedMap.entries()) {
      if (!seen.has(id) && q > 0) {
        ordered.push({
          itemId: id,
          name: id === itemId ? name : existingNameById.get(id) || id,
          quantity: q,
        });
      }
    }

    onChange(ordered);
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchesFilter = (item: BookingFoodCatalogPricedItem): boolean => {
    if (categoryFilter !== 'ALL' && item.categoryId !== categoryFilter) return false;
    if (!normalizedQuery) return true;
    const hay = `${item.name} ${item.categoryName || ''} ${item.itemType === 'ADD_ON' ? 'add-on addon extra' : ''}`.toLowerCase();
    return hay.includes(normalizedQuery);
  };

  const filteredRegular = menuItems.filter((item) => item.itemType !== 'ADD_ON' && matchesFilter(item));
  const filteredAddOns = menuItems.filter((item) => item.itemType === 'ADD_ON' && matchesFilter(item));

  const legacySavedEntries = useMemo(() => {
    const activeIds = new Set(menuItems.map((m) => m.id.trim().toLowerCase()));
    return value.filter((entry) => !activeIds.has(entry.itemId.trim().toLowerCase()));
  }, [menuItems, value]);

  const summary = useMemo(
    () => buildBookingFoodSummary(value, priceLookup),
    [value, priceLookup],
  );

  const renderCard = (item: BookingFoodCatalogPricedItem) => {
    const normalizedId = item.id.trim().toLowerCase();
    const qty = quantityById.get(normalizedId) || 0;
    const isSelected = qty > 0;
    const isItemEnabled = isMenuItemSelectable(item);
    const lockedMaxQty = normalizedLockedQuantities?.get(normalizedId) ?? 0;
    const canSelect = isSelected || isItemEnabled;
    const canIncrease = isItemEnabled ? qty < 999 : qty < lockedMaxQty;

    return (
      <FoodProductCard
        key={item.id}
        item={{
          id: item.id,
          name: item.name,
          description: item.description,
          imageUrl: item.imageUrl,
          imagePosition: item.imagePosition,
          imageFit: item.imageFit,
          categoryName: item.categoryName || (item.itemType === 'ADD_ON' ? 'Add-ons' : 'Food'),
          itemType: item.itemType,
          priceInr: item.priceInr,
          isActive: canSelect,
          stockQuantity: item.stockQuantity,
        }}
        quantity={qty}
        disabled={disabled}
        unavailableLabel={!canSelect ? 'Price not set' : undefined}
        canIncrement={canIncrease}
        priceFallbackLabel={item.priceConfigured ? 'Priced at billing' : 'Set price in Menu Manager'}
        onAdd={() => setItemQuantity(item.id, item.name, 1, item)}
        onIncrement={() => setItemQuantity(item.id, item.name, qty + 1, item)}
        onDecrement={() => setItemQuantity(item.id, item.name, qty - 1, item)}
        onRemove={() => setItemQuantity(item.id, item.name, 0, item)}
        testIdAttr={`booking-food-card-${item.id}`}
      />
    );
  };

  return (
    <div className="rd-bk-food-picker">
      {catalogError && (
        <div className="rd-bk-inline-alert is-danger" role="alert">
          <span>{catalogError}</span>
          {onRetryCatalog && (
            <button type="button" className="rd-bk-ghost-btn" onClick={onRetryCatalog}>
              <RefreshCw size={14} />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {loading && menuItems.length === 0 ? (
        <div className="rd-bk-empty-panel">
          <UtensilsCrossed size={24} />
          <strong>Loading RD food menu...</strong>
          <p>Fetching active items and categories from the lounge catalog.</p>
        </div>
      ) : menuItems.length === 0 ? (
        <div className="rd-bk-empty-panel">
          <UtensilsCrossed size={24} />
          <strong>No food items available right now</strong>
          <p>You can still confirm this reservation without adding food items.</p>
        </div>
      ) : (
        <>
          <div className="rd-bk-food-toolbar">
            <label className="rd-bk-search-field">
              <Search size={15} className="rd-bk-search-icon" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search snacks, drinks, or add-ons..."
                aria-label="Search booking food menu"
              />
            </label>

            {dynamicCategories.length > 1 && (
              <div className="rd-bk-filter-strip" role="tablist" aria-label="Food categories">
                <button
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === 'ALL'}
                  className={`rd-bk-filter-chip ${categoryFilter === 'ALL' ? 'is-active' : ''}`}
                  onClick={() => setCategoryFilter('ALL')}
                >
                  All ({menuItems.length})
                </button>
                {dynamicCategories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={categoryFilter === cat.id}
                    className={`rd-bk-filter-chip ${categoryFilter === cat.id ? 'is-active' : ''}`}
                    onClick={() => setCategoryFilter(cat.id)}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {filteredRegular.length > 0 && (
            <div className="rd-food-catalogue-grid" role="group" aria-label="Food menu items">
              {filteredRegular.map(renderCard)}
            </div>
          )}

          {filteredAddOns.length > 0 && (
            <div className="rd-bk-food-subgroup">
              <h4 className="rd-bk-subgroup-title">Extra Add-ons</h4>
              <div className="rd-food-catalogue-grid" role="group" aria-label="Extra add-ons">
                {filteredAddOns.map(renderCard)}
              </div>
            </div>
          )}

          {filteredRegular.length === 0 && filteredAddOns.length === 0 && (
            <div className="rd-bk-empty-panel is-compact">
              <strong>No matching items</strong>
              <p>Try a different food name or switch back to All categories.</p>
            </div>
          )}
        </>
      )}

      {legacySavedEntries.length > 0 && (
        <div className="rd-bk-food-subgroup">
          <h4 className="rd-bk-subgroup-title">Preserved Legacy Items</h4>
          <div className="rd-food-catalogue-grid">
            {legacySavedEntries.map((entry) => (
              <div key={entry.itemId} className="rd-bk-food-card is-selected">
                <div className="rd-bk-food-card-main">
                  <FoodProductThumbnail categoryName="Food" itemName={entry.name} alt={entry.name} size="sm" />
                  <div className="rd-bk-food-card-copy">
                    <strong className="rd-bk-food-card-name">{entry.name}</strong>
                    <span className="rd-bk-food-card-cat">Archived item · Reduce or remove</span>
                  </div>
                </div>
                <div className="rd-bk-food-card-controls">
                  <div className="rd-bk-qty-stepper">
                    <button
                      type="button"
                      className="rd-bk-qty-btn"
                      disabled={disabled}
                      aria-label={`Decrease ${entry.name} quantity`}
                      onClick={() => setItemQuantity(entry.itemId, entry.name, entry.quantity - 1)}
                    >
                      <Minus size={14} />
                    </button>
                    <span className="rd-bk-qty-count tabular-nums">{entry.quantity}</span>
                    <button
                      type="button"
                      className="rd-bk-qty-remove"
                      disabled={disabled}
                      aria-label={`Remove ${entry.name}`}
                      onClick={() => setItemQuantity(entry.itemId, entry.name, 0)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rd-bk-food-summary-box">
        <div className="rd-bk-food-summary-head">
          <div>
            <strong>Selected Pre-order Food</strong>
            <span>
              {summary.itemCount === 0
                ? 'Optional — skip if customer has not pre-ordered food'
                : `${summary.itemCount} ${summary.itemCount === 1 ? 'item' : 'items'} · ${summary.totalQuantity} qty total`}
            </span>
          </div>
          {summary.itemCount > 0 && (
            <div className="rd-bk-food-summary-total">
              <span>Food Subtotal</span>
              <strong className="tabular-nums">
                {summary.pricedSubtotalInr > 0
                  ? `${formatInrAmount(summary.pricedSubtotalInr)}${summary.hasUnpricedItems ? '+' : ''}`
                  : 'Priced at session billing'}
              </strong>
            </div>
          )}
        </div>

        {summary.lines.length > 0 && (
          <div className="rd-bk-food-summary-rows">
            {summary.lines.map((line) => (
              <div key={line.itemId} className="rd-bk-food-summary-row">
                <div className="rd-bk-food-summary-row-copy">
                  <span className="rd-bk-food-summary-row-name">
                    {line.name}
                    {line.itemType === 'ADD_ON' && (
                      <span className="rd-bk-food-addon-tag">Add-on</span>
                    )}
                  </span>
                  <span className="rd-bk-food-summary-row-sub tabular-nums">
                    Qty {line.quantity}
                    {line.unitPriceInr !== null ? ` × ${formatInrAmount(line.unitPriceInr)}` : ''}
                  </span>
                </div>
                <span className="rd-bk-food-summary-row-amt tabular-nums">
                  {line.lineTotalInr !== null ? formatInrAmount(line.lineTotalInr) : 'At billing'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
