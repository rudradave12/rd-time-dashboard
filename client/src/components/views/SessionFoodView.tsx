import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Minus,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Utensils,
} from 'lucide-react';
import {
  getPublicSetupName,
  type GameSession,
  type SessionFoodCatalogItem,
  type SessionFoodCategory,
  type SessionFoodOrder,
} from '@rd-dashboard/shared';
import {
  fetchSessionConsolidatedFood,
  fetchSessionFoodMenu,
  saveSessionFoodOrders,
} from '../../services/sessionBillingApi.ts';
import { fetchRealtimeSession, subscribeBookingFoodCatalogChanges } from '../../services/api.ts';
import {
  calculateAuthoritativePlayedSeconds,
  formatSessionPlayedDuration,
} from '../../utils/sessionBilling.ts';
import { formatHHMMSS } from '../../utils/timeFormat.js';
import '../../styles/session-billing.css';

export interface SessionFoodViewProps {
  sessionId: string;
  sessions: readonly GameSession[];
  onBackToSessions: () => void;
  onSessionFoodSaved?: (sessionId: string, updatedOrders: SessionFoodOrder[]) => void;
}

type CategoryFilter = 'all' | SessionFoodCategory;

export function SessionFoodView({
  sessionId,
  sessions,
  onBackToSessions,
  onSessionFoodSaved,
}: SessionFoodViewProps) {
  const liveMatch = useMemo(
    () => sessions.find((item) => item.id === sessionId) ?? null,
    [sessions, sessionId],
  );

  const [fetchedSession, setFetchedSession] = useState<GameSession | null>(liveMatch);
  const [catalog, setCatalog] = useState<SessionFoodCatalogItem[]>([]);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [initialDbQuantities, setInitialDbQuantities] = useState<Record<string, number>>({});
  const [bookingFoodLines, setBookingFoodLines] = useState<Array<{ foodItemId: string; foodName: string; bookingQuantity: number }>>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pendingMutation, setPendingMutation] = useState<{ signature: string; mutationId: string } | null>(null);

  const session = liveMatch ?? fetchedSession;

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshLiveMenuOnly = useCallback(async () => {
    try {
      const menuRes = await fetchSessionFoodMenu();
      setCatalog(menuRes);
      setMenuError(null);
    } catch (err: any) {
      setMenuError(err?.message || 'Unable to load live food menu from Supabase.');
    }
  }, []);

  useEffect(() => {
    return subscribeBookingFoodCatalogChanges(() => {
      void refreshLiveMenuOnly();
    });
  }, [refreshLiveMenuOnly]);

  const loadInitialSessionFood = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMenuError(null);
    try {
      const [menuResult, sessionRes] = await Promise.all([
        fetchSessionFoodMenu()
          .then((items) => ({ ok: true as const, items }))
          .catch((err: any) => ({
            ok: false as const,
            message: err?.message || 'Unable to load live food menu and prices.',
          })),
        fetchRealtimeSession(sessionId).catch(() => null),
      ]);

      if (menuResult.ok) {
        setCatalog(menuResult.items);
      } else {
        setCatalog([]);
        setMenuError(menuResult.message);
      }

      const resolvedSession = sessionRes ?? liveMatch ?? null;
      if (sessionRes) {
        setFetchedSession(sessionRes);
      }

      const initialQty: Record<string, number> = {};
      if (resolvedSession?.foodOrders?.length) {
        for (const order of resolvedSession.foodOrders) {
          initialQty[order.foodItemId] = order.quantity;
        }
      }
      setQuantities(initialQty);
      setInitialDbQuantities(initialQty);

      if (resolvedSession) {
        const consolidated = await fetchSessionConsolidatedFood(resolvedSession.id).catch(() => null);
        if (consolidated) {
          setBookingFoodLines(
            consolidated.lines
              .filter((line) => line.bookingQuantity > 0)
              .map((line) => ({
                foodItemId: line.foodItemId,
                foodName: line.foodName,
                bookingQuantity: line.bookingQuantity,
              })),
          );
          const dbSessionQty: Record<string, number> = {};
          for (const line of consolidated.lines) {
            if (line.sessionQuantity > 0) {
              dbSessionQty[line.foodItemId] = line.sessionQuantity;
            }
          }
          if (Object.keys(dbSessionQty).length > 0 || (resolvedSession.foodOrders?.length ?? 0) === 0) {
            setQuantities(dbSessionQty);
            setInitialDbQuantities(dbSessionQty);
          }
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load session food data.');
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadInitialSessionFood();
  }, [loadInitialSessionFood]);

  const dynamicCategories = useMemo(() => {
    const map = new Map<string, { id: string; label: string; sortOrder: number }>();
    for (const item of catalog) {
      const id = item.categoryId || item.category;
      if (!id || map.has(id)) continue;
      map.set(id, {
        id,
        label: item.categoryName || item.categoryLabel || id,
        sortOrder: item.categorySortOrder ?? 999,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label),
    );
  }, [catalog]);

  useEffect(() => {
    if (
      categoryFilter !== 'all'
      && !dynamicCategories.some((c) => c.id === categoryFilter)
    ) {
      setCategoryFilter('all');
    }
  }, [categoryFilter, dynamicCategories]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCatalog = useMemo(
    () =>
      catalog.filter((item) => {
        const catId = item.categoryId || item.category;
        if (categoryFilter !== 'all' && catId !== categoryFilter) return false;
        if (!normalizedQuery) return true;
        const hay = `${item.name} ${item.categoryName || item.categoryLabel} ${item.itemType === 'ADD_ON' ? 'add-on addon extra' : ''}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [catalog, categoryFilter, normalizedQuery],
  );

  const regularFilteredItems = useMemo(
    () => filteredCatalog.filter((item) => item.itemType !== 'ADD_ON'),
    [filteredCatalog],
  );

  const addOnFilteredItems = useMemo(
    () => filteredCatalog.filter((item) => item.itemType === 'ADD_ON'),
    [filteredCatalog],
  );

  const setItemQuantity = (foodItemId: string, nextQty: number) => {
    setSaveNotice(null);
    setError(null);
    setPendingMutation(null);
    const meta = catalog.find((c) => c.id === foodItemId);
    const hasPrice = Boolean(meta && meta.priceInr !== null && meta.priceInr > 0);
    const maxUnpricedQty = initialDbQuantities[foodItemId] ?? 0;
    const requestedQty = Math.trunc(nextQty);
    if (!hasPrice && requestedQty > maxUnpricedQty) {
      setError(`Cannot order "${meta?.name || foodItemId}" until an approved price is configured.`);
      return;
    }
    setQuantities((prev) => {
      const updated = { ...prev };
      if (nextQty <= 0) {
        delete updated[foodItemId];
      } else {
        updated[foodItemId] = Math.min(999, Math.trunc(nextQty));
      }
      return updated;
    });
  };

  const filteredCatalogCheck = filteredCatalog;
  void filteredCatalogCheck;

  const selectedEntries = useMemo(() => {
    const byId = new Map(catalog.map((item) => [item.id, item]));
    return Object.entries(quantities)
      .filter(([, qty]) => qty > 0)
      .map(([foodItemId, quantity]) => {
        const meta = byId.get(foodItemId);
        const unitPriceInr =
          meta?.priceInr !== null && meta?.priceInr !== undefined && meta.priceInr > 0
            ? meta.priceInr
            : null;
        return {
          foodItemId,
          name: meta?.name || foodItemId,
          categoryLabel: meta?.categoryName || meta?.categoryLabel || 'Menu',
          itemType: meta?.itemType ?? 'FOOD',
          quantity,
          unitPriceInr,
          lineTotalInr: unitPriceInr !== null ? unitPriceInr * quantity : null,
        };
      });
  }, [catalog, quantities]);

  const unconfiguredSelectedNames = useMemo(
    () => selectedEntries.filter((e) => e.unitPriceInr === null).map((e) => e.name),
    [selectedEntries],
  );

  const configuredSubtotalInr = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + (entry.lineTotalInr ?? 0), 0),
    [selectedEntries],
  );

  const handleSaveFood = async () => {
    if (!session || saving) return;
    const unpricedNewEntry = selectedEntries.find(
      (entry) => entry.unitPriceInr === null && entry.quantity > (initialDbQuantities[entry.foodItemId] ?? 0),
    );
    if (unpricedNewEntry) {
      setError(`Cannot save "${unpricedNewEntry.name}" without an approved configured price.`);
      return;
    }

    setSaving(true);
    setError(null);
    setSaveNotice(null);

    const itemsPayload = selectedEntries.map((entry) => ({
      foodItemId: entry.foodItemId,
      quantity: entry.quantity,
    }));
    const signature = JSON.stringify({ sessionId: session.id, items: itemsPayload });
    const mutationId =
      pendingMutation && pendingMutation.signature === signature
        ? pendingMutation.mutationId
        : `sfo_${session.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (!pendingMutation || pendingMutation.signature !== signature) {
      setPendingMutation({ signature, mutationId });
    }

    try {
      const saved = await saveSessionFoodOrders({
        sessionId: session.id,
        mode: 'SET',
        items: itemsPayload,
        mutationId,
      });
      setPendingMutation(null);
      if (saved.session) {
        setFetchedSession(saved.session);
      }
      const nextInitial: Record<string, number> = {};
      for (const ord of saved.foodOrders) {
        nextInitial[ord.foodItemId] = ord.quantity;
      }
      setInitialDbQuantities(nextInitial);
      onSessionFoodSaved?.(session.id, saved.foodOrders);
      setSaveNotice(
        saved.foodOrders.length > 0
          ? `Saved ${saved.foodOrders.length} food ${saved.foodOrders.length === 1 ? 'item' : 'items'} against ${session.tokenDisplay || getPublicSetupName(session.stationId, session.stationName)}. Session timer continues running.`
          : 'Cleared additional session food items. Session remains running.',
      );
    } catch (err: any) {
      setError(err?.message || 'Could not save session food items. Click SAVE FOOD ITEMS to retry safely.');
    } finally {
      setSaving(false);
    }
  };

  if (!loading && !session) {
    return (
      <div className="session-food-page view-container">
        <div className="session-food-hero">
          <div className="session-food-hero-copy">
            <button
              id="btn-back-to-session"
              type="button"
              className="session-food-back-btn"
              onClick={onBackToSessions}
            >
              <ArrowLeft size={16} />
              <span>Back to Session</span>
            </button>
            <span className="session-food-eyebrow">SESSION FOOD ORDERING</span>
            <div className="session-food-title-row">
              <h1>Session Not Active</h1>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', margin: 0 }}>
              This running session could not be found or has already been closed.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const playedSeconds = session ? calculateAuthoritativePlayedSeconds(session, nowMs) : 0;
  const setupName = session ? getPublicSetupName(session.stationId, session.stationName) : '—';
  const isPaused = Boolean(session && (session.isPaused || session.status === 'paused'));
  const sessionClosed = Boolean(session && session.status !== 'active' && session.status !== 'paused');

  return (
    <div className="session-food-page view-container" data-testid="session-food-page">
      <section className="session-food-hero">
        <div className="session-food-hero-copy">
          <button
            id="btn-back-to-session"
            type="button"
            className="session-food-back-btn"
            onClick={onBackToSessions}
          >
            <ArrowLeft size={16} />
            <span>Back to Session</span>
          </button>
          <span className="session-food-eyebrow">DEDICATED SESSION FOOD ORDER</span>
          <div className="session-food-title-row">
            <Utensils size={20} color="var(--accent-cyan)" />
            <h1>Session Food Items</h1>
            {session?.tokenDisplay && (
              <span className="session-source-chip" style={{ fontSize: '0.78rem', padding: '2px 8px' }}>
                {session.tokenDisplay}
              </span>
            )}
          </div>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: 0 }}>
            Add or update food items consumed during this running session. Saving food never closes or pauses the timer.
          </p>
        </div>
      </section>

      {session && (
        <section className="session-food-context-strip" aria-label="Session Information">
          <div className="session-food-context-card">
            <span className="session-food-context-label">Token Number</span>
            <strong className="session-food-context-value" style={{ color: 'var(--accent-cyan)' }}>
              {session.tokenDisplay || 'No Token'}
            </strong>
            <span className="session-food-context-sub">{session.customerName || 'Walk-in Guest'}</span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Setup Name</span>
            <strong className="session-food-context-value">{setupName}</strong>
            <span className="session-food-context-sub">
              {session.playerCount} {session.playerCount === 1 ? 'Player' : 'Players'} • {session.mode === 'OPEN_TIMER' ? 'Open Timer' : 'Fixed'}
            </span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Session Status</span>
            <strong className="session-food-context-value" style={{ color: isPaused ? 'var(--accent-amber)' : 'var(--accent-emerald)' }}>
              {sessionClosed ? session.status.toUpperCase() : isPaused ? 'PAUSED' : 'RUNNING'}
            </strong>
            <span className="session-food-context-sub">
              {session.bookingId ? 'Origin: Advance Booking' : 'Direct Walk-in Session'}
            </span>
          </div>

          <div className="session-food-context-card">
            <span className="session-food-context-label">Actual Elapsed Duration</span>
            <strong className="session-food-context-value" style={{ fontFamily: 'var(--font-mono)' }}>
              {formatHHMMSS(playedSeconds)}
            </strong>
            <span className="session-food-context-sub">
              {formatSessionPlayedDuration(playedSeconds)} net active
            </span>
          </div>
        </section>
      )}

      {bookingFoodLines.length > 0 && (
        <div className="session-food-notice-banner">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Originating Advanced Booking Food: </strong>
            <span>
              {bookingFoodLines.map((b) => `${b.foodName} x ${b.bookingQuantity}`).join(', ')}.{' '}
              Additional items saved here will automatically consolidate with booking food on the final bill.
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="apple-error-banner" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {saveNotice && (
        <div className="session-food-success-banner" role="status">
          <CheckCircle2 size={16} />
          <span>{saveNotice}</span>
        </div>
      )}

      <div className="session-food-workspace">
        {/* Menu Catalog */}
        <section className="session-food-catalog-panel" aria-label="Food menu">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>Food &amp; Add-ons Menu</h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              {loading ? 'Loading menu...' : `${filteredCatalog.length} items`}
            </span>
          </div>

          {menuError && (
            <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between' }}>
              <span>{menuError}</span>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => void refreshLiveMenuOnly()}
              >
                <RefreshCw size={13} />
                <span>Retry Menu</span>
              </button>
            </div>
          )}

          {!loading && !menuError && catalog.some((item) => item.priceInr === null || item.priceInr <= 0) && (
            <div className="session-food-notice-banner" role="note">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                Items marked <strong>Price not configured</strong> are disabled for new orders until owner-approved prices are saved. Any previously recorded items stay preserved.
              </span>
            </div>
          )}

          <div className="session-food-search-bar">
            <Search size={14} className="session-food-search-icon" />
            <input
              type="search"
              className="apple-input session-food-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search food items, categories, or add-ons..."
              aria-label="Search session food menu"
            />
          </div>

          <div className="session-food-category-tabs" role="tablist" aria-label="Food categories">
            <button
              type="button"
              role="tab"
              aria-selected={categoryFilter === 'all'}
              className={`session-food-cat-tab ${categoryFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setCategoryFilter('all')}
            >
              All Items ({catalog.length})
            </button>
            {dynamicCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={categoryFilter === cat.id}
                className={`session-food-cat-tab ${categoryFilter === cat.id ? 'is-active' : ''}`}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {!loading && catalog.length === 0 && !menuError ? (
            <div className="empty-state-box" style={{ padding: '1.2rem' }}>
              <p className="empty-state-description" style={{ marginBottom: 0 }}>
                No active food or add-on items are currently configured in the menu catalogue.
              </p>
            </div>
          ) : (
            <>
              {regularFilteredItems.length > 0 && (
                <div className="session-food-grid">
                  {regularFilteredItems.map((item) => {
                    const qty = quantities[item.id] ?? 0;
                    const isSelected = qty > 0;
                    const hasPrice = item.priceInr !== null && item.priceInr > 0;

                    return (
                      <article
                        key={item.id}
                        data-session-food-id={item.id}
                        className={`session-food-card ${isSelected ? 'is-selected' : ''}`}
                      >
                        <div className="session-food-card-head">
                          <div>
                            <div className="session-food-card-name">{item.name}</div>
                            <div className="session-food-card-cat">{item.categoryName || item.categoryLabel}</div>
                          </div>
                          {hasPrice ? (
                            <span className="session-food-card-price">₹{item.priceInr}</span>
                          ) : (
                            <span className="session-food-price-pending">Price not configured</span>
                          )}
                        </div>

                        <div className="session-food-card-controls">
                          {isSelected ? (
                            <>
                              <div className="session-food-qty-stepper">
                                <button
                                  type="button"
                                  className="session-food-qty-btn"
                                  disabled={loading || sessionClosed || saving}
                                  aria-label={`Decrease ${item.name} quantity`}
                                  onClick={() => setItemQuantity(item.id, qty - 1)}
                                >
                                  <Minus size={15} />
                                </button>
                                <span className="session-food-qty-num" aria-live="polite">{qty}</span>
                                <button
                                  type="button"
                                  className="session-food-qty-btn"
                                  disabled={loading || sessionClosed || saving || !hasPrice || qty >= 999}
                                  aria-label={`Increase ${item.name} quantity`}
                                  onClick={() => setItemQuantity(item.id, qty + 1)}
                                >
                                  <Plus size={15} />
                                </button>
                              </div>
                              <button
                                type="button"
                                className="session-food-qty-btn"
                                disabled={loading || sessionClosed || saving}
                                aria-label={`Remove ${item.name}`}
                                onClick={() => setItemQuantity(item.id, 0)}
                                title={`Remove ${item.name}`}
                              >
                                <Trash2 size={15} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-secondary compact"
                              style={{ width: '100%', minHeight: '40px' }}
                              disabled={loading || sessionClosed || saving || !hasPrice}
                              onClick={() => setItemQuantity(item.id, 1)}
                            >
                              <Plus size={14} />
                              <span>{hasPrice ? 'Add Item' : 'Ordering Disabled (Unpriced)'}</span>
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}

              {addOnFilteredItems.length > 0 && (
                <div className="session-addons-section" aria-label="Optional extra add-ons">
                  <div className="session-addons-header">
                    <span>Optional Extra Add-ons</span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {addOnFilteredItems.length} add-on{addOnFilteredItems.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="session-food-grid">
                    {addOnFilteredItems.map((item) => {
                      const qty = quantities[item.id] ?? 0;
                      const isSelected = qty > 0;
                      const hasPrice = item.priceInr !== null && item.priceInr > 0;

                      return (
                        <article
                          key={item.id}
                          data-session-food-id={item.id}
                          className={`session-food-card is-addon ${isSelected ? 'is-selected' : ''}`}
                        >
                          <div className="session-food-card-head">
                            <div>
                              <div className="session-food-card-name">
                                {item.name} <span className="pos-addon-badge">Add-on</span>
                              </div>
                              <div className="session-food-card-cat">{item.categoryName || item.categoryLabel}</div>
                            </div>
                            {hasPrice ? (
                              <span className="session-food-card-price">₹{item.priceInr}</span>
                            ) : (
                              <span className="session-food-price-pending">Price not configured</span>
                            )}
                          </div>

                          <div className="session-food-card-controls">
                            {isSelected ? (
                              <>
                                <div className="session-food-qty-stepper">
                                  <button
                                    type="button"
                                    className="session-food-qty-btn"
                                    disabled={loading || sessionClosed || saving}
                                    aria-label={`Decrease ${item.name} quantity`}
                                    onClick={() => setItemQuantity(item.id, qty - 1)}
                                  >
                                    <Minus size={15} />
                                  </button>
                                  <span className="session-food-qty-num" aria-live="polite">{qty}</span>
                                  <button
                                    type="button"
                                    className="session-food-qty-btn"
                                    disabled={loading || sessionClosed || saving || !hasPrice || qty >= 999}
                                    aria-label={`Increase ${item.name} quantity`}
                                    onClick={() => setItemQuantity(item.id, qty + 1)}
                                  >
                                    <Plus size={15} />
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  className="session-food-qty-btn"
                                  disabled={loading || sessionClosed || saving}
                                  aria-label={`Remove ${item.name}`}
                                  onClick={() => setItemQuantity(item.id, 0)}
                                  title={`Remove ${item.name}`}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-secondary compact"
                                style={{ width: '100%', minHeight: '40px' }}
                                disabled={loading || sessionClosed || saving || !hasPrice}
                                onClick={() => setItemQuantity(item.id, 1)}
                              >
                                <Plus size={14} />
                                <span>{hasPrice ? 'Add Extra' : 'Ordering Disabled (Unpriced)'}</span>
                              </button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}

              {regularFilteredItems.length === 0 && addOnFilteredItems.length === 0 && catalog.length > 0 && (
                <div className="empty-state-box" style={{ padding: '1.2rem' }}>
                  <p className="empty-state-description" style={{ marginBottom: 0 }}>
                    No food items match your search or selected category.
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        {/* Order Summary */}
        <aside className="session-food-summary-panel" aria-label="Order summary">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>Order Summary</h2>
            <span className="session-food-context-sub">
              {selectedEntries.length} {selectedEntries.length === 1 ? 'item' : 'items'}
            </span>
          </div>

          {unconfiguredSelectedNames.length > 0 && (
            <div className="session-food-notice-banner">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                Price not configured for <strong>{unconfiguredSelectedNames.join(', ')}</strong>. You can save the food order now,
                but final billing at session close requires approved prices.
              </span>
            </div>
          )}

          {selectedEntries.length === 0 ? (
            <div style={{ padding: '1rem 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              No additional session food items selected yet. Choose items from the menu to attach to this session.
            </div>
          ) : (
            <div className="session-food-summary-list">
              {selectedEntries.map((entry) => (
                <div key={entry.foodItemId} className="session-food-summary-row">
                  <div>
                    <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                      {entry.name}
                      {entry.itemType === 'ADD_ON' ? ' [Add-on]' : ''} x {entry.quantity}
                    </div>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                      {entry.unitPriceInr !== null ? `₹${entry.unitPriceInr} each` : 'Price pending configuration'}
                    </div>
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 800 }}>
                    {entry.lineTotalInr !== null ? `₹${entry.lineTotalInr}` : '—'}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="session-final-total-card">
            <div className="session-final-total-row">
              <span>Configured Session Food Subtotal</span>
              <strong style={{ fontFamily: 'var(--font-mono)' }}>
                {unconfiguredSelectedNames.length > 0 ? 'Pending Prices' : `₹${configuredSubtotalInr}`}
              </strong>
            </div>
          </div>

          <div className="session-food-summary-actions" style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <button
              id="btn-save-session-food"
              type="button"
              className="btn btn-action-primary"
              style={{ width: '100%', minHeight: '44px' }}
              disabled={loading || sessionClosed || saving}
              onClick={handleSaveFood}
            >
              <Save size={16} />
              <span>{saving ? 'Saving Food Items...' : 'SAVE FOOD ITEMS'}</span>
            </button>

            <button
              id="btn-summary-back-to-session"
              type="button"
              className="btn btn-secondary"
              style={{ width: '100%', minHeight: '44px' }}
              onClick={onBackToSessions}
            >
              <ArrowLeft size={16} />
              <span>Back to Session</span>
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
