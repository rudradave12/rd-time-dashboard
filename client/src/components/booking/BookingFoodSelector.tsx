import React from 'react';
import { Minus, Plus, Trash2, Utensils } from 'lucide-react';
import {
  ADVANCE_BOOKING_FOOD_MENU,
  type BookingFoodItemId,
  type BookingFoodSelection,
} from '@rd-dashboard/shared';

export interface BookingFoodSelectorProps {
  value: BookingFoodSelection[];
  onChange: (next: BookingFoodSelection[]) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Configured food item IDs allowed for new selection; unpriced items remain disabled for adding/increasing. */
  enabledItemIds?: ReadonlySet<BookingFoodItemId> | null;
  /** Existing saved quantities (e.g. legacy bookings) preserved read/reduce/remove even while unpriced. */
  initialLockedQuantities?: ReadonlyMap<BookingFoodItemId, number> | null;
}

export const BookingFoodSelector: React.FC<BookingFoodSelectorProps> = ({
  value,
  onChange,
  disabled = false,
  compact = false,
  enabledItemIds = null,
  initialLockedQuantities = null,
}) => {
  const quantityById = new Map<BookingFoodItemId, number>(
    value.map((entry) => [entry.itemId, entry.quantity]),
  );

  const hasDisabledItems = Boolean(
    enabledItemIds && ADVANCE_BOOKING_FOOD_MENU.some((item) => !enabledItemIds.has(item.id)),
  );

  const setItemQuantity = (itemId: BookingFoodItemId, name: string, nextQty: number) => {
    if (disabled) return;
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
      updatedMap.set(itemId, !isItemEnabled ? Math.min(clampedTarget, Math.max(preservedMaxQty, currentQty)) : clampedTarget);
    }

    const ordered: BookingFoodSelection[] = [];
    for (const menuItem of ADVANCE_BOOKING_FOOD_MENU) {
      const q = updatedMap.get(menuItem.id);
      if (q && q > 0) {
        ordered.push({
          itemId: menuItem.id,
          name: menuItem.id === itemId ? name : menuItem.name,
          quantity: q,
        });
      }
    }
    onChange(ordered);
  };

  return (
    <div className={`booking-food-section ${compact ? 'is-compact' : ''}`}>
      {hasDisabledItems && (
        <p className="booking-payment-hint" role="note" style={{ marginBottom: '0.6rem' }}>
          Food items without approved prices cannot be added to new bookings yet. Existing booking items remain preserved.
        </p>
      )}
      <div className="booking-food-menu-grid" role="group" aria-label="Food selection menu">
        {ADVANCE_BOOKING_FOOD_MENU.map((item) => {
          const qty = quantityById.get(item.id) || 0;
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
                <span className="booking-food-item-name">{item.name}</span>
                <span className="booking-food-item-state">
                  {isSelected ? `Selected (${qty})` : isItemEnabled ? 'Add' : 'Price Pending'}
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
        })}
      </div>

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
