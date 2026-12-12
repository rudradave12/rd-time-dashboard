import React, { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, RefreshCw, Search, Trash2, Utensils } from 'lucide-react';
import type {
  BookingFoodItemId,
  BookingFoodMenuItem,
  BookingFoodSelection,
} from '@rd-dashboard/shared';

export interface BookingFoodCategoryOption {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
}

export interface BookingFoodSelectorProps {
  value: BookingFoodSelection[];
  onChange: (next: BookingFoodSelection[]) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Live active booking food menu items loaded from Supabase (strictly quantity-only, no prices). */
  menuItems?: readonly (BookingFoodMenuItem & { priceConfigured?: boolean })[];
  /** Live active categories loaded from Supabase. */
  categories?: readonly BookingFoodCategoryOption[];
  loading?: boolean;
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  /** Configured food item IDs allowed for new selection; unpriced items remain disabled for adding/increasing. */
  enabledItemIds?: ReadonlySet<BookingFoodItemId> | null;
  /** Existing saved quantities (e.g. legacy bookings) preserved read/reduce/remove even while unpriced/archived. */
  initialLockedQuantities?: ReadonlyMap<BookingFoodItemId, number> | null;
}

export const BookingFoodSelector: React.FC<BookingFoodSelectorProps> = ({
  value,
  onChange,
  disabled = false,
  compact = false,
  menuItems = [],
  categories = [],
  loading = false,
  catalogError = null,
  onRetryCatalog,
  enabledItemIds = null,
  initialLockedQuantities = null,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const quantityById = new Map<BookingFoodItemId, number>(
    value.map((entry) => [entry.itemId.trim().toLowerCase(), entry.quantity]),
  );

  const dynamicCategories = useMemo(() => {
    if (categories.length > 0) {
      return [...categories].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }
    const map = new Map<string, BookingFoodCategoryOption>();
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
    if (
      categoryFilter !== 'ALL'
      && !dynamicCategories.some((cat) => cat.id === categoryFilter)
    ) {
      setCategoryFilter('ALL');
    }
  }, [categoryFilter, dynamicCategories]);

  const hasDisabledItems = Boolean(
    enabledItemIds && menuItems.some((item) => !enabledItemIds.has(item.id)),
  );

  // Saved selections not present in the active catalog (e.g., archived items on legacy bookings)
  const legacySavedEntries = useMemo(() => {
    const activeIds = new Set(menuItems.map((m) => m.id.trim().toLowerCase()));
    return value.filter((entry) => !activeIds.has(entry.itemId.trim().toLowerCase()));
  }, [menuItems, value]);

  const setItemQuantity = (itemIdRaw: BookingFoodItemId, name: string, nextQty: number) => {
    if (disabled) return;
    const itemId = itemIdRaw.trim().toLowerCase();
    const isItemEnabled = !enabledItemIds || enabledItemIds.has(itemId);
    const preservedMaxQty = initialLockedQuantities?.get(itemId) ?? 0;
    const currentQty = quantityById.get(itemId) ?? 0;
    const clampedTarget = Math.min(999, Math.trunc(nextQty));
    if (!isItemEnabled && clampedTarget > Math.max(preservedMaxQty, currentQty)) {
      return;
    }

    const updatedMap = new Map(quantityById);
    if (nextQty <= 0) {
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
  const matchesFilter = (item: BookingFoodMenuItem): boolean => {
    if (categoryFilter !== 'ALL' && item.categoryId !== categoryFilter) return false;
    if (!normalizedQuery) return true;
    const hay = `${item.name} ${item.categoryName || ''} ${item.itemType === 'ADD_ON' ? 'add-on addon extra' : ''}`.toLowerCase();
    return hay.includes(normalizedQuery);
  };

  const filteredRegularItems = menuItems.filter(
    (item) => item.itemType !== 'ADD_ON' && matchesFilter(item),
  );
  const filteredAddOnItems = menuItems.filter(
    (item) => item.itemType === 'ADD_ON' && matchesFilter(item),
  );

  const renderMenuCard = (item: BookingFoodMenuItem) => {
    const qty = quantityById.get(item.id.trim().toLowerCase()) || 0;
    const isSelected = qty > 0;
    const isItemEnabled = !enabledItemIds || enabledItemIds.has(item.id);
    const lockedMaxQty = initialLockedQuantities?.get(item.id) ?? 0;
    const canSelect = isSelected || isItemEnabled;
    const canIncrease = isItemEnabled ? qty < 999 : qty < lockedMaxQty;

    return (
      <div
        key={item.id}
        data-food-item-id={item.id}
        className={`booking-food-item-card ${isSelected ? 'is-selected' : ''}`}
      >
        <button
          type="button"
          className="booking-food-item-toggle"
          disabled={disabled || !canSelect}
          aria-pressed={isSelected}
          onClick={() => {
            if (isSelected) {
              setItemQuantity(item.id, item.name, 0);
            } else if (isItemEnabled) {
              setItemQuantity(item.id, item.name, 1);
            }
          }}
        >
          <span className="booking-food-item-name">
            {item.name}
            {item.categoryName && (
              <span className="booking-food-item-cat">{item.categoryName}</span>
            )}
          </span>
          <span className="booking-food-item-state">
            {isSelected ? `Selected (${qty})` : isItemEnabled ? 'Add' : 'Unavailable'}
          </span>
        </button>

        {isSelected && (
          <div className="booking-food-qty-bar">
            <button
              type="button"
              className="booking-food-qty-btn"
              disabled={disabled}
              aria-label={`Decrease ${item.name} quantity`}
              onClick={() => setItemQuantity(item.id, item.name, qty - 1)}
            >
              <Minus size={14} />
            </button>
            <span className="booking-food-qty-value" aria-live="polite">
              {qty}
            </span>
            <button
              type="button"
              className="booking-food-qty-btn"
              disabled={disabled || !canIncrease}
              aria-label={`Increase ${item.name} quantity`}
              onClick={() => setItemQuantity(item.id, item.name, qty + 1)}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="booking-food-remove-btn"
              disabled={disabled}
              aria-label={`Remove ${item.name}`}
              onClick={() => setItemQuantity(item.id, item.name, 0)}
              title={`Remove ${item.name}`}
            >
              <Trash2 size={14} />
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`booking-food-section ${compact ? 'is-compact' : ''}`}>
      {catalogError && (
        <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
          <span>{catalogError}</span>
          {onRetryCatalog && (
            <button type="button" className="btn btn-secondary compact" onClick={onRetryCatalog}>
              <RefreshCw size={13} />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {hasDisabledItems && (
        <p className="booking-payment-hint" role="note" style={{ marginBottom: '0.2rem' }}>
          Food items without approved prices cannot be added yet. Existing booking items remain preserved.
        </p>
      )}

      {loading && menuItems.length === 0 ? (
        <p className="booking-payment-hint" role="status" style={{ margin: 0 }}>
          Loading live food menu from database...
        </p>
      ) : menuItems.length > 0 && (
        <>
          <div className="booking-food-toolbar">
            <div className="booking-food-search-wrap">
              <Search size={13} className="booking-food-search-icon" />
              <input
                type="search"
                className="apple-input booking-food-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search food or add-ons..."
                aria-label="Search booking food menu"
              />
            </div>
            {dynamicCategories.length > 1 && (
              <div className="booking-food-cat-pills" role="tablist" aria-label="Booking food categories">
                <button
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === 'ALL'}
                  className={`booking-food-cat-pill ${categoryFilter === 'ALL' ? 'is-active' : ''}`}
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
                    className={`booking-food-cat-pill ${categoryFilter === cat.id ? 'is-active' : ''}`}
                    onClick={() => setCategoryFilter(cat.id)}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {filteredRegularItems.length > 0 && (
            <div className="booking-food-menu-grid" role="group" aria-label="Food selection menu">
              {filteredRegularItems.map(renderMenuCard)}
            </div>
          )}

          {filteredAddOnItems.length > 0 && (
            <div className="booking-food-addons-block" role="group" aria-label="Extra Add-ons">
              <div className="booking-food-addons-label">Optional Extra Add-ons (Quantity Only)</div>
              <div className="booking-food-menu-grid">
                {filteredAddOnItems.map(renderMenuCard)}
              </div>
            </div>
          )}

          {filteredRegularItems.length === 0 && filteredAddOnItems.length === 0 && (
            <p className="booking-food-summary-empty" style={{ margin: 0 }}>
              No food items or add-ons match your filter.
            </p>
          )}
        </>
      )}

      {legacySavedEntries.length > 0 && (
        <div className="booking-food-addons-block" aria-label="Previously saved archived food items">
          <div className="booking-food-addons-label">Saved Legacy Items (Reduce or Remove Only)</div>
          <div className="booking-food-menu-grid">
            {legacySavedEntries.map((entry) => (
              <div key={entry.itemId} data-food-item-id={entry.itemId} className="booking-food-item-card is-selected">
                <div className="booking-food-item-toggle" style={{ cursor: 'default' }}>
                  <span className="booking-food-item-name">
                    {entry.name}
                    <span className="booking-food-item-cat">Archived item · Preserved</span>
                  </span>
                  <span className="booking-food-item-state">Qty {entry.quantity}</span>
                </div>
                <div className="booking-food-qty-bar">
                  <button
                    type="button"
                    className="booking-food-qty-btn"
                    disabled={disabled}
                    aria-label={`Decrease ${entry.name} quantity`}
                    onClick={() => setItemQuantity(entry.itemId, entry.name, entry.quantity - 1)}
                  >
                    <Minus size={14} />
                  </button>
                  <span className="booking-food-qty-value">{entry.quantity}</span>
                  <button
                    type="button"
                    className="booking-food-remove-btn"
                    disabled={disabled}
                    aria-label={`Remove ${entry.name}`}
                    onClick={() => setItemQuantity(entry.itemId, entry.name, 0)}
                    title={`Remove ${entry.name}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="booking-food-summary">
        <div className="booking-food-summary-header">
          <span className="booking-food-summary-title">
            <Utensils size={14} />
            <span>Selected Food Order</span>
          </span>
          <span className="booking-food-summary-count">
            {value.length} {value.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        {value.length > 0 ? (
          <table className="booking-food-summary-table" aria-label="Selected food summary">
            <thead>
              <tr>
                <th>Food item</th>
                <th className="is-qty">Quantity</th>
              </tr>
            </thead>
            <tbody>
              {value.map((entry) => (
                <tr key={entry.itemId}>
                  <td>{entry.name}</td>
                  <td className="is-qty">{entry.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="booking-food-summary-empty">
            No food items selected. Tap any item above to include it with this booking.
          </p>
        )}
      </div>
    </div>
  );
};
