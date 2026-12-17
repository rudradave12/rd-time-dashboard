import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  User,
  UtensilsCrossed,
} from 'lucide-react';
import type {
  PosBill,
  PosBillCreateInput,
  PosFoodCategoryRecord,
  PosFoodItem,
  PosPaymentMode,
} from '@rd-dashboard/shared';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import {
  FoodCategoryTabIcon,
  FoodProductThumbnail,
} from '../food/FoodCategoryArtwork.tsx';
import { PosCartDock } from '../food/PosCartDock.tsx';
import {
  PosPaymentSplitPanel,
  deriveSplitAfterCashChange,
  deriveSplitAfterUpiChange,
  parsePaymentSplitState,
  reconcileSplitStringsOnTotalChange,
} from './PosPaymentSplitPanel.tsx';
import {
  computePosFoodCartSummary,
  decrementFoodCartQuantity,
  formatFoodPriceInr,
  incrementFoodCartQuantity,
  isFoodItemOrderable,
  removeFoodCartItem,
  type FoodCartQuantities,
} from '../../utils/foodCatalogModel.ts';
import '../../styles/food-catalogue.css';

/* ============================================================================
   1. STANDALONE POS FOOD CATALOGUE (/pos/food)
   Reference 2 (left screen) adapted to RD Dark Charcoal + Primary Orange + White
   ============================================================================ */

export interface PosFoodCatalogueViewProps {
  readonly items: readonly PosFoodItem[];
  readonly categories: readonly PosFoodCategoryRecord[];
  readonly cart: FoodCartQuantities;
  readonly onChangeCart: (next: FoodCartQuantities) => void;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRetry?: () => void;
  readonly onBackToPos: () => void;
  readonly onOpenCart: () => void;
  readonly onOpenCheckout: () => void;
  readonly onManageMenu?: () => void;
}

export const PosFoodCatalogueView: React.FC<PosFoodCatalogueViewProps> = ({
  items,
  categories,
  cart,
  onChangeCart,
  loading = false,
  error = null,
  onRetry,
  onBackToPos,
  onOpenCart,
  onOpenCheckout,
  onManageMenu,
}) => {
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');

  const activeItems = useMemo(
    () => items.filter((item) => item.isActive !== false && item.categoryIsActive !== false),
    [items],
  );

  const activeCategories = useMemo(() => {
    const base = categories
      .filter((cat) => cat.isActive !== false)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    if (base.length > 0) return base;

    const map = new Map<string, PosFoodCategoryRecord>();
    for (const item of activeItems) {
      const catId = item.categoryId || item.category;
      if (!catId || map.has(catId)) continue;
      map.set(catId, {
        id: catId,
        name: item.categoryName || item.categoryLabel || catId,
        sortOrder: item.categorySortOrder ?? 999,
        isActive: true,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
  }, [categories, activeItems]);

  useEffect(() => {
    if (selectedCategoryId !== 'ALL' && !activeCategories.some((c) => c.id === selectedCategoryId)) {
      setSelectedCategoryId('ALL');
    }
  }, [selectedCategoryId, activeCategories]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredItems = useMemo(
    () =>
      activeItems.filter((item) => {
        const catId = item.categoryId || item.category;
        if (selectedCategoryId !== 'ALL' && catId !== selectedCategoryId) return false;
        if (!normalizedQuery) return true;
        const hay = `${item.name} ${item.description || ''} ${item.categoryName || item.categoryLabel} ${item.itemType === 'ADD_ON' ? 'add-on addon extra' : ''}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [activeItems, selectedCategoryId, normalizedQuery],
  );

  const regularItems = useMemo(
    () => filteredItems.filter((item) => item.itemType !== 'ADD_ON'),
    [filteredItems],
  );
  const addOnItems = useMemo(
    () => filteredItems.filter((item) => item.itemType === 'ADD_ON'),
    [filteredItems],
  );

  const cartSummary = useMemo(
    () => computePosFoodCartSummary(cart, activeItems),
    [cart, activeItems],
  );

  const activeCategoryLabel =
    selectedCategoryId === 'ALL'
      ? 'All Menu Items'
      : activeCategories.find((c) => c.id === selectedCategoryId)?.name || 'Menu Items';

  return (
    <div className="rd-pos-food-page is-dark-commerce view-container" data-testid="pos-food-catalogue-view">
      {/* Dark Charcoal Commerce Surface */}
      <div className="rd-pos-dark-shell">
        <header className="rd-pos-dark-topbar">
          <div className="rd-pos-dark-topbar-left">
            <button
              type="button"
              className="rd-pos-dark-icon-btn"
              onClick={onBackToPos}
              aria-label="Back to POS Bills"
              title="Back to POS Bills"
            >
              <ArrowLeft size={18} />
            </button>
            <div className="rd-pos-dark-title-group">
              <span className="rd-pos-dark-eyebrow">RD GAME ZONE · COUNTER POS</span>
              <h1>Food &amp; Drinks</h1>
            </div>
          </div>

          <div className="rd-pos-dark-topbar-actions">
            {onManageMenu && (
              <button
                type="button"
                className="rd-pos-dark-ghost-btn"
                onClick={onManageMenu}
              >
                <UtensilsCrossed size={14} />
                <span>Manage Menu</span>
              </button>
            )}
            <button
              type="button"
              className="rd-pos-dark-order-pill"
              onClick={onOpenCart}
              data-testid="pos-header-my-order-btn"
            >
              <ShoppingBag size={15} />
              <span>My Order</span>
              <span className="rd-pos-dark-order-count tabular-nums">{cartSummary.totalQuantity}</span>
            </button>
          </div>
        </header>

        {error && (
          <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
            <span>{error}</span>
            {onRetry && (
              <button type="button" className="btn btn-secondary compact" onClick={onRetry}>
                <RefreshCw size={13} />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        <div className="rd-pos-food-workspace">
          <section className="rd-pos-food-catalog-col" aria-label="POS food catalogue">
            {/* RD Game Zone Promotional Highlight Card */}
            <div className="rd-pos-promo-banner">
              <div className="rd-pos-promo-copy">
                <span className="rd-pos-promo-tag">STANDALONE COUNTER MENU</span>
                <h2>Fresh Lounge Snacks &amp; Chilled Drinks</h2>
                <p>
                  {activeItems.length} active vegetarian dishes ready for instant walk-in counter billing — completely separate from running gaming sessions.
                </p>
              </div>
              <div className="rd-pos-promo-stat" aria-hidden="true">
                <span className="rd-pos-promo-stat-val tabular-nums">{activeCategories.length}</span>
                <span className="rd-pos-promo-stat-lbl">Categories</span>
              </div>
            </div>

            {/* Search + Icon-Equipped Category Selector */}
            <div className="rd-pos-dark-toolbar">
              <label className="rd-pos-dark-search">
                <Search size={17} className="rd-pos-dark-search-ico" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search cold coffee, maggi, fries, combos…"
                  aria-label="Search POS food menu"
                />
              </label>

              {activeCategories.length > 0 && (
                <div className="rd-pos-dark-cat-strip" role="tablist" aria-label="Food categories">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedCategoryId === 'ALL'}
                    className={`rd-pos-dark-cat-card ${selectedCategoryId === 'ALL' ? 'is-active' : ''}`}
                    onClick={() => setSelectedCategoryId('ALL')}
                  >
                    <span className="rd-pos-dark-cat-ico">
                      <FoodCategoryTabIcon isAll size={18} />
                    </span>
                    <span className="rd-pos-dark-cat-name">All</span>
                  </button>
                  {activeCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      role="tab"
                      aria-selected={selectedCategoryId === cat.id}
                      className={`rd-pos-dark-cat-card ${selectedCategoryId === cat.id ? 'is-active' : ''}`}
                      onClick={() => setSelectedCategoryId(cat.id)}
                    >
                      <span className="rd-pos-dark-cat-ico">
                        <FoodCategoryTabIcon categoryName={cat.name} size={18} />
                      </span>
                      <span className="rd-pos-dark-cat-name">{cat.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {loading && activeItems.length === 0 ? (
              <div className="rd-pos-dark-empty">
                <UtensilsCrossed size={28} color="#F16B36" />
                <strong>Loading POS Food Catalogue…</strong>
                <span>Fetching active dishes, images, and counter prices.</span>
              </div>
            ) : regularItems.length === 0 && addOnItems.length === 0 ? (
              <div className="rd-pos-dark-empty">
                <UtensilsCrossed size={28} color="#F16B36" />
                <strong>No matching food items</strong>
                <span>Try another search term or switch back to All categories.</span>
              </div>
            ) : (
              <>
                {regularItems.length > 0 && (
                  <>
                    <div className="rd-pos-dark-section-head">
                      <h2>{activeCategoryLabel}</h2>
                      <span>{regularItems.length} {regularItems.length === 1 ? 'item' : 'items'}</span>
                    </div>
                    <div className="rd-food-catalogue-grid" role="group" aria-label="POS food items">
                      {regularItems.map((item) => {
                        const qty = cart[item.id] ?? 0;
                        const orderable = isFoodItemOrderable(item);
                        return (
                          <FoodProductCard
                            key={item.id}
                            item={item}
                            quantity={qty}
                            surface="dark"
                            unavailableLabel={!orderable ? 'Unavailable' : undefined}
                            onAdd={() => onChangeCart(incrementFoodCartQuantity(cart, item.id))}
                            onIncrement={() => onChangeCart(incrementFoodCartQuantity(cart, item.id))}
                            onDecrement={() => onChangeCart(decrementFoodCartQuantity(cart, item.id))}
                            onRemove={() => onChangeCart(removeFoodCartItem(cart, item.id))}
                            testIdAttr={`pos-food-card-${item.id}`}
                          />
                        );
                      })}
                    </div>
                  </>
                )}

                {addOnItems.length > 0 && (
                  <>
                    <div className="rd-pos-dark-section-head">
                      <h2>Extra Add-ons</h2>
                      <span>{addOnItems.length} optional</span>
                    </div>
                    <div className="rd-food-catalogue-grid" role="group" aria-label="POS food add-ons">
                      {addOnItems.map((item) => {
                        const qty = cart[item.id] ?? 0;
                        const orderable = isFoodItemOrderable(item);
                        return (
                          <FoodProductCard
                            key={item.id}
                            item={item}
                            quantity={qty}
                            surface="dark"
                            unavailableLabel={!orderable ? 'Unavailable' : undefined}
                            onAdd={() => onChangeCart(incrementFoodCartQuantity(cart, item.id))}
                            onIncrement={() => onChangeCart(incrementFoodCartQuantity(cart, item.id))}
                            onDecrement={() => onChangeCart(decrementFoodCartQuantity(cart, item.id))}
                            onRemove={() => onChangeCart(removeFoodCartItem(cart, item.id))}
                            testIdAttr={`pos-food-card-${item.id}`}
                          />
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}
          </section>

          {/* Desktop Clean White "My Order" Side Panel (Reference 2 Dark Catalogue + White My Order) */}
          <aside className="rd-pos-side-cart is-my-order" aria-label="My Order summary" data-testid="pos-desktop-cart">
            <div className="rd-pos-side-cart-head">
              <div>
                <span className="rd-pos-myorder-eyebrow">COUNTER CART</span>
                <h2>My Order</h2>
              </div>
              {cartSummary.totalQuantity > 0 ? (
                <button
                  type="button"
                  className="rd-pos-clear-link"
                  onClick={() => onChangeCart({})}
                >
                  Clear ({cartSummary.totalQuantity})
                </button>
              ) : (
                <span className="rd-food-avail-tag is-out tabular-nums">0 Items</span>
              )}
            </div>

            {cartSummary.lines.length === 0 ? (
              <div className="rd-pos-side-cart-empty">
                <ShoppingBag size={28} color="#F16B36" />
                <strong>Your order is empty</strong>
                <p>Tap Add on any dish or drink on the left to start building a standalone counter order.</p>
              </div>
            ) : (
              <>
                <div className="rd-pos-side-cart-list">
                  {cartSummary.lines.map((line) => (
                    <div key={line.item.id} className="rd-pos-myorder-mini-row">
                      <FoodProductThumbnail
                        imageUrl={line.item.imageUrl}
                        imagePosition={line.item.imagePosition}
                        imageFit={line.item.imageFit}
                        categoryName={line.item.categoryName || line.item.categoryLabel}
                        itemName={line.item.name}
                        itemType={line.item.itemType}
                        alt={line.item.name}
                        size="sm"
                      />
                      <div className="rd-pos-myorder-mini-body">
                        <div className="rd-pos-myorder-mini-top">
                          <strong>{line.item.name}</strong>
                          <span className="rd-pos-myorder-mini-price tabular-nums">
                            {formatFoodPriceInr(line.lineTotalInr)}
                          </span>
                        </div>
                        <div className="rd-pos-myorder-mini-controls">
                          <div className="rd-myorder-pill-stepper">
                            <button
                              type="button"
                              aria-label={`Decrease ${line.item.name} in cart`}
                              onClick={() => onChangeCart(decrementFoodCartQuantity(cart, line.item.id))}
                            >
                              <Minus size={13} strokeWidth={2.6} />
                            </button>
                            <span className="tabular-nums">{line.quantity}</span>
                            <button
                              type="button"
                              aria-label={`Increase ${line.item.name} in cart`}
                              onClick={() => onChangeCart(incrementFoodCartQuantity(cart, line.item.id))}
                            >
                              <Plus size={13} strokeWidth={2.6} />
                            </button>
                          </div>
                          <button
                            type="button"
                            className="rd-myorder-circle-del is-sm"
                            aria-label={`Remove ${line.item.name} from cart`}
                            title={`Remove ${line.item.name}`}
                            onClick={() => onChangeCart(removeFoodCartItem(cart, line.item.id))}
                          >
                            <Trash2 size={14} strokeWidth={2.2} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rd-pos-side-cart-summary-box">
                  <div className="rd-pos-side-sum-row">
                    <span>Items ({cartSummary.totalQuantity})</span>
                    <strong className="tabular-nums">{formatFoodPriceInr(cartSummary.subtotalInr)}</strong>
                  </div>
                  <div className="rd-pos-side-sum-row is-total">
                    <span>Total Payable</span>
                    <strong className="tabular-nums">{formatFoodPriceInr(cartSummary.totalAmountInr)}</strong>
                  </div>
                  <div className="rd-pos-side-sum-actions">
                    <button
                      type="button"
                      className="rd-pos-orange-cta"
                      onClick={onOpenCart}
                    >
                      <span>Review My Order</span>
                      <ArrowRight size={15} />
                    </button>
                    <button
                      type="button"
                      className="rd-pos-dark-outline-cta"
                      onClick={onOpenCheckout}
                    >
                      <span>Proceed to Payment</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </aside>
        </div>
      </div>

      {/* Persistent Mobile POS Bottom Cart Dock (hidden >= 1080px where desktop side cart shows) */}
      <PosCartDock
        totalQuantity={cartSummary.totalQuantity}
        distinctItemCount={cartSummary.distinctItemCount}
        totalAmountInr={cartSummary.totalAmountInr}
        onViewCart={onOpenCart}
        primaryLabel="My Order"
      />
    </div>
  );
};

/* ============================================================================
   2. STANDALONE POS "MY ORDER" CART PAGE (/pos/cart)
   Reference 2 (right screen): Clean white surface, rounded food thumbnails,
   - qty + controls, circular RD orange remove buttons, charcoal/orange bottom summary
   ============================================================================ */

export interface PosFoodCartViewProps {
  readonly items: readonly PosFoodItem[];
  readonly cart: FoodCartQuantities;
  readonly onChangeCart: (next: FoodCartQuantities) => void;
  readonly onBackToCatalogue: () => void;
  readonly onProceedToCheckout: () => void;
}

export const PosFoodCartView: React.FC<PosFoodCartViewProps> = ({
  items,
  cart,
  onChangeCart,
  onBackToCatalogue,
  onProceedToCheckout,
}) => {
  const cartSummary = useMemo(
    () => computePosFoodCartSummary(cart, items),
    [cart, items],
  );

  return (
    <div className="rd-pos-flow-page rd-myorder-page view-container" data-testid="pos-food-cart-view">
      {/* Clean White Header (Reference 2 Right Screen) */}
      <header className="rd-myorder-header">
        <button
          type="button"
          className="rd-myorder-back-btn"
          onClick={onBackToCatalogue}
          aria-label="Back to Food Catalogue"
        >
          <ArrowLeft size={18} />
          <span>Menu</span>
        </button>

        <div className="rd-myorder-header-center">
          <h1>My Order</h1>
          <span className="rd-myorder-header-sub">
            {cartSummary.totalQuantity > 0
              ? `${cartSummary.totalQuantity} ${cartSummary.totalQuantity === 1 ? 'item' : 'items'} selected`
              : 'Standalone Counter Order'}
          </span>
        </div>

        <div className="rd-myorder-header-right">
          {cartSummary.totalQuantity > 0 ? (
            <button
              type="button"
              className="rd-pos-clear-link"
              onClick={() => onChangeCart({})}
              data-testid="pos-cart-clear-btn"
            >
              Clear ({cartSummary.totalQuantity})
            </button>
          ) : (
            <span style={{ width: '56px', display: 'inline-block' }} />
          )}
        </div>
      </header>

      {cartSummary.lines.length === 0 ? (
        <section className="rd-myorder-empty-card">
          <div className="rd-myorder-empty-ico" aria-hidden="true">
            <ShoppingBag size={32} color="#F16B36" />
          </div>
          <h2>Your Order is Empty</h2>
          <p>
            Add snacks, chilled drinks, or combos from the RD Game Zone food catalogue to prepare a standalone counter bill.
          </p>
          <button
            type="button"
            className="rd-pos-orange-cta"
            style={{ maxWidth: '280px' }}
            onClick={onBackToCatalogue}
          >
            <UtensilsCrossed size={16} />
            <span>Browse Food Menu</span>
          </button>
        </section>
      ) : (
        <>
          {/* Clean White Order Items List */}
          <section className="rd-myorder-list-card" aria-label="Selected order items">
            <div className="rd-myorder-list-rows">
              {cartSummary.lines.map((line) => (
                <article
                  key={line.item.id}
                  className="rd-myorder-item-row"
                  data-testid={`pos-cart-item-${line.item.id}`}
                >
                  <div className="rd-myorder-item-thumb">
                    <FoodProductThumbnail
                      imageUrl={line.item.imageUrl}
                      imagePosition={line.item.imagePosition}
                      imageFit={line.item.imageFit}
                      categoryName={line.item.categoryName || line.item.categoryLabel}
                      itemName={line.item.name}
                      itemType={line.item.itemType}
                      alt={line.item.name}
                      size="md"
                    />
                  </div>

                  <div className="rd-myorder-item-main">
                    <div className="rd-myorder-item-top">
                      <div className="rd-myorder-item-copy">
                        <span className="rd-myorder-item-cat">
                          {line.item.categoryName || line.item.categoryLabel || 'Lounge Menu'}
                        </span>
                        <h3 className="rd-myorder-item-name">{line.item.name}</h3>
                        <span className="rd-myorder-item-unit tabular-nums">
                          {formatFoodPriceInr(line.unitPriceInr)} each
                        </span>
                      </div>
                      <strong className="rd-myorder-item-line-total tabular-nums">
                        {formatFoodPriceInr(line.lineTotalInr)}
                      </strong>
                    </div>

                    <div className="rd-myorder-item-controls">
                      <div className="rd-myorder-pill-stepper is-lg" role="group" aria-label={`Quantity for ${line.item.name}`}>
                        <button
                          type="button"
                          aria-label={`Decrease ${line.item.name} quantity`}
                          onClick={() => onChangeCart(decrementFoodCartQuantity(cart, line.item.id))}
                        >
                          <Minus size={15} strokeWidth={2.6} />
                        </button>
                        <span className="tabular-nums" aria-live="polite">
                          {line.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase ${line.item.name} quantity`}
                          onClick={() => onChangeCart(incrementFoodCartQuantity(cart, line.item.id))}
                        >
                          <Plus size={15} strokeWidth={2.6} />
                        </button>
                      </div>

                      <button
                        type="button"
                        className="rd-myorder-circle-del"
                        aria-label={`Remove ${line.item.name}`}
                        title={`Remove ${line.item.name}`}
                        onClick={() => onChangeCart(removeFoodCartItem(cart, line.item.id))}
                      >
                        <Trash2 size={17} strokeWidth={2.2} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>

            <div className="rd-myorder-addmore-row">
              <button
                type="button"
                className="rd-myorder-addmore-btn"
                onClick={onBackToCatalogue}
              >
                <Plus size={16} strokeWidth={2.5} />
                <span>Add More Items</span>
              </button>
            </div>
          </section>

          {/* Exact Order Breakdown (Zero fabricated taxes, discounts, or delivery fees) */}
          <section className="rd-myorder-summary-card" aria-label="Order bill summary">
            <h2>Order Summary</h2>
            <div className="rd-myorder-summary-row">
              <span>Total Items</span>
              <strong className="tabular-nums">{cartSummary.totalQuantity}</strong>
            </div>
            <div className="rd-myorder-summary-row">
              <span>Subtotal</span>
              <strong className="tabular-nums">{formatFoodPriceInr(cartSummary.subtotalInr)}</strong>
            </div>
            <div className="rd-myorder-summary-row is-final">
              <span>Final Total</span>
              <strong className="tabular-nums">{formatFoodPriceInr(cartSummary.totalAmountInr)}</strong>
            </div>
          </section>

          {/* Prominent Charcoal & Orange Sticky Bottom Summary Dock */}
          {(() => {
            const cartFooterNode = (
              <div className="rd-pos-cart-dock-wrap has-items" data-testid="pos-cart-footer">
                <div className="rd-pos-cart-dock is-myorder-dock">
                  <div className="rd-pos-cart-dock-lead">
                    <span className="rd-pos-cart-icon-badge" aria-hidden="true">
                      <ShoppingBag size={18} />
                      <span className="rd-pos-cart-count-pill tabular-nums">{cartSummary.totalQuantity}</span>
                    </span>
                    <div className="rd-pos-cart-dock-copy">
                      <span className="rd-pos-cart-dock-eyebrow tabular-nums">
                        {cartSummary.totalQuantity} {cartSummary.totalQuantity === 1 ? 'ITEM' : 'ITEMS'} · FINAL TOTAL
                      </span>
                      <strong className="rd-pos-cart-dock-total tabular-nums">
                        {formatFoodPriceInr(cartSummary.totalAmountInr)}
                      </strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="rd-pos-cart-dock-cta"
                    onClick={onProceedToCheckout}
                    data-testid="pos-proceed-to-payment-btn"
                  >
                    <span>Proceed to Payment</span>
                    <ArrowRight size={16} strokeWidth={2.5} />
                  </button>
                </div>
              </div>
            );
            return typeof document !== 'undefined' && document.body
              ? createPortal(cartFooterNode, document.body)
              : cartFooterNode;
          })()}
        </>
      )}
    </div>
  );
};

/* ============================================================================
   3. STANDALONE POS CHECKOUT / PAYMENT PAGE (/pos/checkout)
   ============================================================================ */

export interface PosFoodCheckoutViewProps {
  readonly items: readonly PosFoodItem[];
  readonly cart: FoodCartQuantities;
  readonly onBackToCart: () => void;
  readonly onBackToCatalogue: () => void;
  readonly onSubmitPosFoodBill: (input: PosBillCreateInput) => Promise<PosBill>;
  readonly onBillCompleted: (bill: PosBill) => void;
}

export const PosFoodCheckoutView: React.FC<PosFoodCheckoutViewProps> = ({
  items,
  cart,
  onBackToCart,
  onBackToCatalogue,
  onSubmitPosFoodBill,
  onBillCompleted,
}) => {
  const cartSummary = useMemo(
    () => computePosFoodCartSummary(cart, items),
    [cart, items],
  );

  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<PosPaymentMode>('FULL_UPI');
  const [cashAmountStr, setCashAmountStr] = useState<string>('0');
  const [upiAmountStr, setUpiAmountStr] = useState<string>(() => String(cartSummary.totalAmountInr));
  const [referenceNote, setReferenceNote] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const next = reconcileSplitStringsOnTotalChange(
      cartSummary.totalAmountInr,
      paymentMode,
      cashAmountStr,
    );
    setCashAmountStr(next.cashStr);
    setUpiAmountStr(next.upiStr);
  }, [cartSummary.totalAmountInr, paymentMode]);

  const parsedPayment = useMemo(
    () =>
      parsePaymentSplitState(
        cartSummary.totalAmountInr,
        paymentMode,
        cashAmountStr,
        upiAmountStr,
      ),
    [cartSummary.totalAmountInr, paymentMode, cashAmountStr, upiAmountStr],
  );

  const paymentModeLabel =
    paymentMode === 'FULL_CASH'
      ? 'Full Cash'
      : paymentMode === 'PARTIAL_CASH_UPI'
        ? `Cash ₹${parsedPayment.cashAmountInr} + UPI ₹${parsedPayment.upiAmountInr}`
        : 'Full UPI';

  const handleConfirmPayment = async () => {
    if (submitting || cartSummary.lines.length === 0 || !parsedPayment.isValid) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload: PosBillCreateInput = {
        customerName: customerName.trim() || 'Walk-in Customer',
        customerPhone: customerPhone.trim() || undefined,
        lines: [],
        foodLines: cartSummary.lines.map((line) => ({
          foodItemId: line.item.id,
          quantity: line.quantity,
        })),
        payment: {
          mode: parsedPayment.mode,
          cashAmountInr: parsedPayment.cashAmountInr,
          upiAmountInr: parsedPayment.upiAmountInr,
          referenceNote: referenceNote.trim() || undefined,
        },
      };
      const bill = await onSubmitPosFoodBill(payload);
      onBillCompleted(bill);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to complete POS food payment. Please retry.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (cartSummary.lines.length === 0) {
    return (
      <div className="rd-pos-flow-page view-container" data-testid="pos-food-checkout-view">
        <section className="rd-pos-flow-card" style={{ alignItems: 'center', textAlign: 'center', padding: '2.25rem 1.4rem' }}>
          <ShoppingBag size={36} color="#F16B36" />
          <h2>No items ready for checkout</h2>
          <p style={{ margin: 0, fontSize: '0.86rem', color: '#6E5950' }}>
            Return to the POS Food Catalogue and add items before collecting payment.
          </p>
          <button
            type="button"
            className="btn btn-action-primary"
            style={{ minHeight: '46px' }}
            onClick={onBackToCatalogue}
          >
            <UtensilsCrossed size={15} />
            <span>Back to Food Catalogue</span>
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="rd-pos-flow-page view-container" data-testid="pos-food-checkout-view">
      <header className="rd-pos-food-hero">
        <div className="rd-pos-food-hero-copy">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.15rem' }}>
            <button
              type="button"
              className="rd-hero-btn-glass"
              disabled={submitting}
              onClick={onBackToCart}
              style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
            >
              <ArrowLeft size={15} />
              <span>Back to Cart</span>
            </button>
          </div>
          <span className="rd-pos-food-eyebrow">STEP 2 OF 2 · POS PAYMENT</span>
          <h1>Checkout &amp; Payment</h1>
          <p>
            Select Cash, UPI, or Split payment to generate the standalone POS food bill and receipt.
          </p>
        </div>
      </header>

      {submitError && (
        <div className="apple-error-banner" role="alert" style={{ marginBottom: 0 }}>
          <span>{submitError}</span>
        </div>
      )}

      <div className="rd-pos-checkout-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <section className="rd-pos-flow-card" aria-label="Optional customer details">
            <h2>Customer Details (Optional)</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                  <User size={13} />
                  <span>Customer Name</span>
                </span>
                <input
                  type="text"
                  className="apple-input"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Walk-in Customer"
                  maxLength={80}
                  disabled={submitting}
                  style={{ minHeight: '46px' }}
                />
              </label>

              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                  <Phone size={13} />
                  <span>Mobile Number</span>
                </span>
                <input
                  type="tel"
                  inputMode="numeric"
                  className="apple-input"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value.replace(/[^\d+\s-]/g, ''))}
                  placeholder="Optional"
                  maxLength={16}
                  disabled={submitting}
                  style={{ minHeight: '46px' }}
                />
              </label>
            </div>
          </section>

          <section className="rd-pos-flow-card" aria-label="Payment method">
            <h2>Payment Mode</h2>
            <PosPaymentSplitPanel
              totalAmountInr={cartSummary.totalAmountInr}
              mode={paymentMode}
              cashAmountStr={cashAmountStr}
              upiAmountStr={upiAmountStr}
              referenceNote={referenceNote}
              disabled={submitting}
              idPrefix="pos-food-checkout"
              onChangeMode={(nextMode) => {
                setPaymentMode(nextMode);
                const next = reconcileSplitStringsOnTotalChange(
                  cartSummary.totalAmountInr,
                  nextMode,
                  cashAmountStr,
                );
                setCashAmountStr(next.cashStr);
                setUpiAmountStr(next.upiStr);
              }}
              onChangeCash={(val) => {
                const next = deriveSplitAfterCashChange(
                  cartSummary.totalAmountInr,
                  val,
                  upiAmountStr,
                );
                setCashAmountStr(next.cashStr);
                setUpiAmountStr(next.upiStr);
              }}
              onChangeUpi={(val) => {
                const next = deriveSplitAfterUpiChange(
                  cartSummary.totalAmountInr,
                  val,
                  cashAmountStr,
                );
                setCashAmountStr(next.cashStr);
                setUpiAmountStr(next.upiStr);
              }}
              onChangeReferenceNote={setReferenceNote}
            />
          </section>
        </div>

        <aside className="rd-pos-flow-card" aria-label="POS order summary">
          <h2>Order Summary ({cartSummary.totalQuantity} qty)</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {cartSummary.lines.map((line) => (
              <div
                key={line.item.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                  <FoodProductThumbnail
                    imageUrl={line.item.imageUrl}
                    imagePosition={line.item.imagePosition}
                    imageFit={line.item.imageFit}
                    categoryName={line.item.categoryName || line.item.categoryLabel}
                    itemName={line.item.name}
                    itemType={line.item.itemType}
                    alt={line.item.name}
                    size="sm"
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#151515' }}>
                      {line.item.name}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: '0.74rem', color: '#6E5950' }}>
                      {line.quantity} × {formatFoodPriceInr(line.unitPriceInr)}
                    </div>
                  </div>
                </div>
                <strong className="tabular-nums" style={{ fontSize: '0.9rem', color: '#151515', flexShrink: 0 }}>
                  {formatFoodPriceInr(line.lineTotalInr)}
                </strong>
              </div>
            ))}
          </div>

          <div className="rd-pos-side-cart-totals">
            <div className="rd-pos-total-row is-grand">
              <span>Amount Payable</span>
              <strong className="tabular-nums" style={{ color: '#A93800' }}>
                {formatFoodPriceInr(cartSummary.totalAmountInr)}
              </strong>
            </div>
          </div>
        </aside>
      </div>

      {/* Dedicated Sticky Payment Action Bar */}
      {(() => {
        const checkoutFooterNode = (
          <div className="rd-pos-cart-dock-wrap has-items" data-testid="pos-checkout-footer">
            <div className="rd-pos-cart-dock">
              <div className="rd-pos-cart-dock-lead">
                <div className="rd-pos-cart-dock-copy">
                  <span className="rd-pos-cart-dock-eyebrow">{paymentModeLabel}</span>
                  <strong className="rd-pos-cart-dock-total tabular-nums">
                    {formatFoodPriceInr(cartSummary.totalAmountInr)}
                  </strong>
                </div>
              </div>
              <button
                type="button"
                className="rd-pos-cart-dock-cta"
                disabled={submitting || !parsedPayment.isValid}
                onClick={() => void handleConfirmPayment()}
                data-testid="pos-confirm-payment-btn"
              >
                <CheckCircle2 size={16} strokeWidth={2.5} />
                <span>{submitting ? 'Processing…' : 'Confirm Payment'}</span>
              </button>
            </div>
          </div>
        );
        return typeof document !== 'undefined' && document.body
          ? createPortal(checkoutFooterNode, document.body)
          : checkoutFooterNode;
      })()}
    </div>
  );
};
