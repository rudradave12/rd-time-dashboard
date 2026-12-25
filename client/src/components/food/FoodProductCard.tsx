import React from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import type {
  FoodImageFitMode,
  FoodImageFocalPosition,
  PosFoodItemType,
} from '@rd-dashboard/shared';
import { FoodProductThumbnail } from './FoodCategoryArtwork.tsx';
import { formatFoodPriceInr } from '../../utils/foodCatalogModel.ts';
import '../../styles/food-catalogue.css';

export interface FoodProductCardItem {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imagePosition?: FoodImageFocalPosition;
  readonly imageFit?: FoodImageFitMode;
  readonly categoryName?: string | null;
  readonly itemType?: PosFoodItemType;
  readonly priceInr: number | null;
  readonly isActive?: boolean;
  readonly stockQuantity?: number | null;
}

export interface FoodProductCardProps {
  readonly item: FoodProductCardItem;
  readonly quantity: number;
  readonly onAdd: () => void;
  readonly onIncrement: () => void;
  readonly onDecrement: () => void;
  readonly onRemove: () => void;
  readonly disabled?: boolean;
  readonly unavailableLabel?: string;
  readonly badgeNote?: string | null;
  readonly canIncrement?: boolean;
  readonly priceFallbackLabel?: string;
  readonly actionSlotExtra?: React.ReactNode;
  readonly surface?: 'light' | 'dark';
  readonly compactHorizontal?: boolean;
  readonly hideOrdinaryAvailability?: boolean;
  readonly testIdAttr?: string;
}

/**
 * Shared Swiggy/Blinkit + horizontal card reference component adapted to RD Orange + Charcoal + White.
 * Used across POS Food Catalogue, Advanced Booking Food Selection, and Session Food screens.
 *
 * Touch interaction contract:
 * - Qty 0: single prominent "Add" button (>=44px touch target).
 * - Qty >= 1: orange "- qty +" stepper (>=44px buttons) + separate Trash delete button
 *   that cleanly removes the item without ever triggering Add.
 */
export const FoodProductCard: React.FC<FoodProductCardProps> = ({
  item,
  quantity,
  onAdd,
  onIncrement,
  onDecrement,
  onRemove,
  disabled = false,
  unavailableLabel,
  badgeNote,
  canIncrement = true,
  priceFallbackLabel = 'Price not set',
  actionSlotExtra,
  surface = 'light',
  compactHorizontal = false,
  hideOrdinaryAvailability = false,
  testIdAttr,
}) => {
  const safeQty = Math.max(0, Math.trunc(quantity));
  const isSelected = safeQty > 0;
  const hasPrice = typeof item.priceInr === 'number' && Number.isFinite(item.priceInr) && item.priceInr > 0;
  const hasRealStock =
    typeof item.stockQuantity === 'number' && Number.isFinite(item.stockQuantity) && item.stockQuantity >= 0;
  const isOutOfStock = hasRealStock && item.stockQuantity === 0;
  const isAvailable = item.isActive !== false && !unavailableLabel && !isOutOfStock;
  const canAdd = !disabled && isAvailable && (hasPrice || priceFallbackLabel === 'Priced at billing');
  const lineTotal = hasPrice && isSelected ? item.priceInr! * safeQty : null;
  const isLowStock = hasRealStock && item.stockQuantity! > 0 && item.stockQuantity! <= 10;
  const showAvailabilityTag = !hideOrdinaryAvailability || isOutOfStock || isLowStock || !isAvailable || !hasPrice;

  return (
    <article
      className={`rd-food-card ${surface === 'dark' ? 'is-dark' : ''} ${compactHorizontal ? 'is-compact-horizontal' : ''} ${isSelected ? 'is-selected' : ''} ${!canAdd && !isSelected ? 'is-unavailable' : ''} ${item.itemType === 'ADD_ON' ? 'is-addon' : ''}`}
      data-food-product-id={item.id}
      data-testid={testIdAttr}
    >
      <div className="rd-food-card-media">
        <FoodProductThumbnail
          imageUrl={item.imageUrl}
          imagePosition={item.imagePosition}
          imageFit={item.imageFit}
          categoryName={item.categoryName}
          itemName={item.name}
          itemType={item.itemType ?? 'FOOD'}
          alt={item.name}
          size="md"
        />
        <span className="rd-food-veg-mark" title="Vegetarian" aria-hidden="true">
          <span className="rd-food-veg-dot" />
        </span>
      </div>

      <div className="rd-food-card-body">
        <div className="rd-food-card-head">
          <div className="rd-food-card-titles">
            <h3 className="rd-food-card-name">{item.name}</h3>
            <p className="rd-food-card-sub">
              {item.description?.trim()
                ? item.description.trim()
                : `${item.categoryName || 'Lounge Menu'}${item.itemType === 'ADD_ON' ? ' · Add-on' : ''}`}
            </p>
          </div>

          {(showAvailabilityTag || actionSlotExtra) && (
            <div className="rd-food-card-status-col">
              {showAvailabilityTag && (
                hasRealStock ? (
                  <span
                    className={`rd-food-avail-tag ${
                      isOutOfStock ? 'is-out' : isLowStock ? 'is-low' : 'is-ok'
                    }`}
                  >
                    {isOutOfStock
                      ? 'Out of Stock'
                      : isLowStock
                        ? `Low Stock · ${item.stockQuantity}`
                        : `In Stock · ${item.stockQuantity}`}
                  </span>
                ) : (
                  <span className={`rd-food-avail-tag ${isAvailable && hasPrice ? 'is-ok' : 'is-out'}`}>
                    {unavailableLabel || (!isAvailable ? 'Unavailable' : hasPrice ? 'Available' : 'Unpriced')}
                  </span>
                )
              )}
              {actionSlotExtra}
            </div>
          )}
        </div>

        {badgeNote && <div className="rd-food-card-note">{badgeNote}</div>}

        <div className="rd-food-card-footer">
          <div className="rd-food-card-price-block">
            <span className="rd-food-card-price tabular-nums">
              {hasPrice ? formatFoodPriceInr(item.priceInr!) : priceFallbackLabel}
            </span>
            {lineTotal !== null && safeQty > 1 && (
              <span className="rd-food-card-line-total tabular-nums">
                Total {formatFoodPriceInr(lineTotal)}
              </span>
            )}
          </div>

          <div className="rd-food-card-actions">
            {isSelected ? (
              <>
                <div className="rd-food-stepper" role="group" aria-label={`Quantity for ${item.name}`}>
                  <button
                    type="button"
                    className="rd-food-step-btn"
                    disabled={disabled}
                    aria-label={`Decrease ${item.name} quantity`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDecrement();
                    }}
                  >
                    <Minus size={15} strokeWidth={2.6} />
                  </button>
                  <span className="rd-food-step-qty tabular-nums" aria-live="polite">
                    {safeQty}
                  </span>
                  <button
                    type="button"
                    className="rd-food-step-btn"
                    disabled={disabled || !canIncrement}
                    aria-label={`Increase ${item.name} quantity`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onIncrement();
                    }}
                  >
                    <Plus size={15} strokeWidth={2.6} />
                  </button>
                </div>

                <button
                  type="button"
                  className="rd-food-delete-btn"
                  disabled={disabled}
                  aria-label={`Remove ${item.name}`}
                  title={`Remove ${item.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove();
                  }}
                >
                  <Trash2 size={16} strokeWidth={2.2} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="rd-food-add-btn"
                disabled={!canAdd}
                aria-label={canAdd ? `Add ${item.name}` : `${item.name} unavailable`}
                onClick={(e) => {
                  e.stopPropagation();
                  onAdd();
                }}
              >
                <Plus size={15} strokeWidth={2.7} />
                <span>{canAdd ? 'Add' : 'Unavailable'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
};
