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
}

export const BookingFoodSelector: React.FC<BookingFoodSelectorProps> = ({
  value,
  onChange,
  disabled = false,
  compact = false,
}) => {
  const quantityById = new Map<BookingFoodItemId, number>(
    value.map((entry) => [entry.itemId, entry.quantity]),
  );

  const setItemQuantity = (itemId: BookingFoodItemId, name: string, nextQty: number) => {
    if (disabled) return;
    const updatedMap = new Map(quantityById);
    if (nextQty <= 0) {
      updatedMap.delete(itemId);
    } else {
      updatedMap.set(itemId, Math.min(999, Math.trunc(nextQty)));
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
      <div className="booking-food-menu-grid" role="group" aria-label="Food selection menu">
        {ADVANCE_BOOKING_FOOD_MENU.map((item) => {
          const qty = quantityById.get(item.id) || 0;
          const isSelected = qty > 0;

          return (
            <div
              key={item.id}
              data-food-item-id={item.id}
              className={`booking-food-item-card ${isSelected ? 'is-selected' : ''}`}
            >
              <button
                type="button"
                className="booking-food-item-toggle"
                disabled={disabled}
                aria-pressed={isSelected}
                onClick={() => setItemQuantity(item.id, item.name, isSelected ? 0 : 1)}
              >
                <span className="booking-food-item-name">{item.name}</span>
                <span className="booking-food-item-state">
                  {isSelected ? `Selected (${qty})` : 'Add'}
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
                    disabled={disabled || qty >= 999}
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
