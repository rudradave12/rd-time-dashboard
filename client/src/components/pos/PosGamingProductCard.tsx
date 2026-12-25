import React from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import { GamingSetupIcon } from '../gaming/GamingPlatformIcons.tsx';
import type { PosGamingProductSku } from '../../utils/posGamingProducts.ts';

export interface PosGamingProductCardProps {
  readonly product: PosGamingProductSku;
  readonly quantity: number;
  readonly disabled?: boolean;
  readonly canIncrement?: boolean;
  readonly onAdd: () => void;
  readonly onIncrement: () => void;
  readonly onDecrement: () => void;
  readonly onRemove: () => void;
}

/**
 * Single-column horizontal gaming product card for Mobile POS billing.
 * Uses the exact structural row layout, proportions, thumbnail slot, and Add/Stepper
 * interaction of the POS Food Items cards:
 * - Left: Existing RD Gaming category thumbnail/icon inside `.rd-food-card-media`.
 * - Middle: Duration title (`30 Minutes`, `1 Hour`, `2 Hours`) with configured INR price below
 *   (grouped under prominent player-count headings, never repeating setup/player names in rows).
 * - Right: Orange `+ Add` button, switching to `[ − ] qty [ + ]` + Trash delete button when selected.
 */
export const PosGamingProductCard: React.FC<PosGamingProductCardProps> = ({
  product,
  quantity,
  disabled = false,
  canIncrement = true,
  onAdd,
  onIncrement,
  onDecrement,
  onRemove,
}) => {
  const safeQty = Math.max(0, Math.trunc(quantity));
  const isSelected = safeQty > 0;
  const lineTotalInr = product.unitPriceInr * safeQty;
  const accessibleProductName = `${product.modelLabel ?? product.categoryLabel} ${product.durationLabel} ${product.playerLabel}`;

  return (
    <article
      className={`rd-food-card is-dark is-compact-horizontal rd-pos-gaming-row-card is-cat-${product.category} ${isSelected ? 'is-selected' : ''} ${disabled ? 'is-disabled' : ''}`}
      data-gaming-sku={product.sku}
      data-gaming-category={product.category}
      data-testid={`pos-gaming-prod-${product.sku}`}
    >
      <div className="rd-food-card-media">
        <div className="rd-food-thumb is-md rd-gaming-prod-thumb" aria-hidden="true">
          <GamingSetupIcon
            kind={product.category}
            variant="badge"
            tone="orange"
            size={82}
          />
        </div>
      </div>

      <div className="rd-food-card-body">
        <div className="rd-food-card-head">
          <div className="rd-food-card-titles">
            <h3 className="rd-food-card-name">{product.durationLabel}</h3>
          </div>
        </div>

        <div className="rd-food-card-footer">
          <div className="rd-food-card-price-block">
            <span className="rd-food-card-price tabular-nums">
              ₹{product.unitPriceInr}
            </span>
            {isSelected && safeQty > 1 && (
              <span className="rd-food-card-line-total tabular-nums">
                Total ₹{lineTotalInr}
              </span>
            )}
          </div>

          <div className="rd-food-card-actions">
            {isSelected ? (
              <>
                <div
                  className="rd-food-stepper"
                  role="group"
                  aria-label={`Quantity for ${accessibleProductName}`}
                >
                  <button
                    type="button"
                    className="rd-food-step-btn"
                    disabled={disabled}
                    aria-label={`Decrease ${accessibleProductName} quantity`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDecrement();
                    }}
                    data-testid={`pos-gaming-dec-${product.sku}`}
                  >
                    <Minus size={15} strokeWidth={2.6} />
                  </button>
                  <span
                    className="rd-food-step-qty tabular-nums"
                    aria-live="polite"
                    data-testid={`pos-gaming-qty-${product.sku}`}
                  >
                    {safeQty}
                  </span>
                  <button
                    type="button"
                    className="rd-food-step-btn"
                    disabled={disabled || !canIncrement}
                    aria-label={`Increase ${accessibleProductName} quantity`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onIncrement();
                    }}
                    data-testid={`pos-gaming-inc-${product.sku}`}
                  >
                    <Plus size={15} strokeWidth={2.6} />
                  </button>
                </div>

                <button
                  type="button"
                  className="rd-food-delete-btn"
                  disabled={disabled}
                  aria-label={`Remove ${accessibleProductName}`}
                  title={`Remove ${accessibleProductName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove();
                  }}
                  data-testid={`pos-gaming-remove-${product.sku}`}
                >
                  <Trash2 size={16} strokeWidth={2.2} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="rd-food-add-btn"
                disabled={disabled}
                aria-label={`Add ${accessibleProductName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onAdd();
                }}
                data-testid={`pos-gaming-add-${product.sku}`}
              >
                <Plus size={15} strokeWidth={2.7} />
                <span>Add</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
};
