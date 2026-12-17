import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchBookingFoodCatalog,
  subscribeBookingFoodCatalogChanges,
  type BookingFoodCatalogCategory,
} from '../services/api.ts';
import { fetchSessionFoodMenu } from '../services/sessionBillingApi.ts';
import { hydrateFoodItemsWithMedia } from '../services/foodMediaStore.ts';
import { subscribeFoodCatalogChanged } from '../utils/foodCatalogEvents.ts';
import type { BookingFoodCatalogPricedItem } from '../utils/bookingsModel.ts';

export interface PreviewFoodCatalogData {
  readonly categories: readonly BookingFoodCatalogCategory[];
  readonly items: readonly BookingFoodCatalogPricedItem[];
}

/**
 * Loads the live RD Food Menu Manager catalog for Advanced Bookings by combining
 * `rd_get_booking_food_catalog` with staff `rd_get_session_food_menu` prices.
 * - Falls back seamlessly to `rd_get_session_food_menu` if the booking RPC returns empty or errors.
 * - Normalizes all item IDs to lowercase so selection & price lookups never silently mismatch.
 */
export function useBookingFoodCatalogWithPrices(previewCatalog?: PreviewFoodCatalogData) {
  const [categories, setCategories] = useState<BookingFoodCatalogCategory[]>(() =>
    previewCatalog ? [...previewCatalog.categories] : [],
  );
  const [items, setItems] = useState<BookingFoodCatalogPricedItem[]>(() =>
    previewCatalog ? hydrateFoodItemsWithMedia(previewCatalog.items) : [],
  );
  const [loading, setLoading] = useState<boolean>(!previewCatalog);
  const [error, setError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    if (previewCatalog) {
      setCategories([...previewCatalog.categories]);
      setItems(hydrateFoodItemsWithMedia(previewCatalog.items));
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const [bookingCatResult, sessionMenuResult] = await Promise.allSettled([
        fetchBookingFoodCatalog(),
        fetchSessionFoodMenu(),
      ]);

      const bookingCat = bookingCatResult.status === 'fulfilled' ? bookingCatResult.value : null;
      const sessionMenu = sessionMenuResult.status === 'fulfilled' ? sessionMenuResult.value : [];

      if (!bookingCat && sessionMenu.length === 0) {
        const firstErr =
          bookingCatResult.status === 'rejected'
            ? bookingCatResult.reason
            : sessionMenuResult.status === 'rejected'
              ? sessionMenuResult.reason
              : null;
        throw firstErr || new Error('Unable to load food menu right now.');
      }

      const priceByKey = new Map<string, number | null>();
      const priceByName = new Map<string, number | null>();
      for (const entry of sessionMenu) {
        const numericPrice =
          entry.priceInr !== null && entry.priceInr !== undefined
            ? Number(entry.priceInr)
            : NaN;
        const validPrice =
          Number.isFinite(numericPrice) && numericPrice > 0 ? Math.trunc(numericPrice) : null;

        const idKey = (entry.id || '').trim().toLowerCase();
        if (idKey) priceByKey.set(idKey, validPrice);
        const codeKey = (entry.code || '').trim().toLowerCase();
        if (codeKey) priceByKey.set(codeKey, validPrice);
        const nameKey = (entry.name || '').trim().toLowerCase();
        if (nameKey && validPrice !== null) priceByName.set(nameKey, validPrice);
      }

      if (bookingCat && bookingCat.items.length > 0) {
        const merged: BookingFoodCatalogPricedItem[] = bookingCat.items.map((item) => {
          const key = item.id.trim().toLowerCase();
          const nameKey = (item.name || '').trim().toLowerCase();
          const priceInr = priceByKey.get(key) ?? priceByName.get(nameKey) ?? null;
          const hasPositivePrice = priceInr !== null && priceInr > 0;
          return {
            ...item,
            id: key,
            priceConfigured: Boolean(item.priceConfigured || hasPositivePrice),
            priceInr,
          };
        });

        setCategories(bookingCat.categories);
        setItems(hydrateFoodItemsWithMedia(merged));
      } else {
        // Fallback: construct active categories + items directly from rd_get_session_food_menu
        const catMap = new Map<string, BookingFoodCatalogCategory>();
        const fallbackItems: BookingFoodCatalogPricedItem[] = [];

        for (const entry of sessionMenu) {
          if (entry.isActive === false) continue;
          const key = (entry.id || '').trim().toLowerCase();
          if (!key) continue;
          const catId = (entry.categoryId || entry.category || 'uncategorized').trim();
          const catName = (entry.categoryName || entry.categoryLabel || 'Menu').trim();
          const catSort = typeof entry.categorySortOrder === 'number' ? entry.categorySortOrder : 999;

          if (!catMap.has(catId)) {
            catMap.set(catId, {
              id: catId,
              name: catName,
              sortOrder: catSort,
              isActive: true,
            });
          }

          const numericPrice =
            entry.priceInr !== null && entry.priceInr !== undefined
              ? Number(entry.priceInr)
              : NaN;
          const priceInr =
            Number.isFinite(numericPrice) && numericPrice > 0 ? Math.trunc(numericPrice) : null;

          fallbackItems.push({
            id: key,
            name: entry.name,
            description: entry.description ?? null,
            imageUrl: entry.imageUrl ?? null,
            imagePosition: entry.imagePosition,
            imageFit: entry.imageFit,
            categoryId: catId,
            categoryName: catName,
            categorySortOrder: catSort,
            itemType: entry.itemType === 'ADD_ON' ? 'ADD_ON' : 'FOOD',
            sortOrder: entry.sortOrder ?? 0,
            priceConfigured: priceInr !== null && priceInr > 0,
            priceInr,
          });
        }

        const sortedCategories = Array.from(catMap.values()).sort(
          (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
        );
        setCategories(sortedCategories);
        setItems(hydrateFoodItemsWithMedia(fallbackItems));
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load food menu right now.');
    } finally {
      setLoading(false);
    }
  }, [previewCatalog]);

  useEffect(() => {
    void loadCatalog();
    const unsubMedia = subscribeFoodCatalogChanged(() => {
      void loadCatalog();
    });
    if (previewCatalog) return unsubMedia;
    const unsubRealtime = subscribeBookingFoodCatalogChanges(() => {
      void loadCatalog();
    });
    return () => {
      unsubMedia();
      unsubRealtime();
    };
  }, [loadCatalog, previewCatalog]);

  const configuredFoodIds = useMemo(() => {
    const enabled = new Set<string>();
    for (const item of items) {
      const hasPrice = item.priceInr !== null && item.priceInr > 0;
      if (item.priceConfigured || hasPrice) {
        enabled.add(item.id.trim().toLowerCase());
      }
    }
    return enabled;
  }, [items]);

  const priceLookup = useMemo(() => {
    const map = new Map<
      string,
      { priceInr: number | null; categoryName?: string; itemType?: 'FOOD' | 'ADD_ON' }
    >();
    for (const item of items) {
      map.set(item.id.trim().toLowerCase(), {
        priceInr: item.priceInr,
        categoryName: item.categoryName,
        itemType: item.itemType,
      });
    }
    return map;
  }, [items]);

  return {
    categories,
    items,
    loading,
    error,
    reload: loadCatalog,
    configuredFoodIds,
    priceLookup,
  };
}
