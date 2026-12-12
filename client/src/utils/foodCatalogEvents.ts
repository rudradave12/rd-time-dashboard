export const FOOD_CATALOG_CHANGED_EVENT = 'rd:food-catalog-changed';

export interface FoodCatalogChangedDetail {
  readonly catalogVersion?: string;
  readonly source?: 'admin' | 'realtime';
  readonly updatedAtIso: string;
}

export function notifyFoodCatalogChanged(
  detail: Omit<FoodCatalogChangedDetail, 'updatedAtIso'> = {},
): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent<FoodCatalogChangedDetail>(FOOD_CATALOG_CHANGED_EVENT, {
        detail: {
          ...detail,
          updatedAtIso: new Date().toISOString(),
        },
      }),
    );
  } catch {
    // ignore dispatch failures in non-browser contexts
  }
}

export function subscribeFoodCatalogChanged(
  handler: (detail?: FoodCatalogChangedDetail) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const listener = (event: Event) => {
    const customEvent = event as CustomEvent<FoodCatalogChangedDetail | undefined>;
    handler(customEvent.detail);
  };
  window.addEventListener(FOOD_CATALOG_CHANGED_EVENT, listener);
  return () => window.removeEventListener(FOOD_CATALOG_CHANGED_EVENT, listener);
}
