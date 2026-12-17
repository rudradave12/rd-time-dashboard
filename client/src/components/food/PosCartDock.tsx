import React from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ShoppingBag } from 'lucide-react';
import { formatFoodPriceInr } from '../../utils/foodCatalogModel.ts';
import '../../styles/food-catalogue.css';

export interface PosCartDockProps {
  readonly totalQuantity: number;
  readonly distinctItemCount: number;
  readonly totalAmountInr: number;
  readonly onViewCart: () => void;
  readonly primaryLabel?: string;
  readonly mobileOnly?: boolean;
}

/**
 * Persistent bottom POS cart dock shown ONLY on Standalone POS Food Catalogue (/pos/food).
 * Rendered via portal to document.body so fixed positioning stays pinned to the true viewport
 * bottom even when parent views use CSS entrance animations.
 */
export const PosCartDock: React.FC<PosCartDockProps> = ({
  totalQuantity,
  distinctItemCount,
  totalAmountInr,
  onViewCart,
  primaryLabel = 'View Cart',
  mobileOnly = true,
}) => {
  const isEmpty = totalQuantity <= 0;

  const dockNode = (
    <div
      className={`rd-pos-cart-dock-wrap ${isEmpty ? 'is-empty' : 'has-items'} ${mobileOnly ? 'is-mobile-only' : ''}`}
      data-testid="pos-cart-dock"
      role="region"
      aria-label="POS food cart summary"
    >
      {isEmpty ? (
        <div className="rd-pos-cart-dock is-empty">
          <div className="rd-pos-cart-dock-lead">
            <span className="rd-pos-cart-icon-badge is-muted" aria-hidden="true">
              <ShoppingBag size={18} />
            </span>
            <div className="rd-pos-cart-dock-copy">
              <span className="rd-pos-cart-dock-eyebrow">STANDALONE POS CART</span>
              <strong className="rd-pos-cart-dock-empty-text">
                Your cart is empty · Tap Add on any item
              </strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="rd-pos-cart-dock">
          <div className="rd-pos-cart-dock-lead">
            <span className="rd-pos-cart-icon-badge" aria-hidden="true">
              <ShoppingBag size={18} />
              <span className="rd-pos-cart-count-pill tabular-nums">{totalQuantity}</span>
            </span>
            <div className="rd-pos-cart-dock-copy">
              <span className="rd-pos-cart-dock-eyebrow tabular-nums">
                {totalQuantity} {totalQuantity === 1 ? 'ITEM' : 'ITEMS'}
                {distinctItemCount > 1 ? ` · ${distinctItemCount} TYPES` : ''}
              </span>
              <strong className="rd-pos-cart-dock-total tabular-nums">
                {formatFoodPriceInr(totalAmountInr)}
              </strong>
            </div>
          </div>

          <button
            type="button"
            className="rd-pos-cart-dock-cta"
            onClick={onViewCart}
            data-testid="pos-cart-dock-cta"
          >
            <span>{primaryLabel}</span>
            <ArrowRight size={16} strokeWidth={2.5} />
          </button>
        </div>
      )}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(dockNode, document.body);
  }
  return dockNode;
};
