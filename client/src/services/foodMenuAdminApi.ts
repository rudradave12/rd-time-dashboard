import type {
  ArchiveFoodCategoryInput,
  ArchiveFoodItemInput,
  FoodMenuAccessContext,
  FoodMenuAdminRecord,
  FoodMenuCatalogResponse,
  FoodMenuRole,
  ManageFoodMenuAdminInput,
  PosFoodCategoryRecord,
  PosFoodItem,
  PosFoodItemType,
  SaveFoodCategoryInput,
  SaveFoodItemInput,
} from '@rd-dashboard/shared';
import { notifyFoodCatalogChanged } from '../utils/foodCatalogEvents.ts';

type JsonRecord = Record<string, unknown>;

export type FoodMenuAdminApiErrorCode =
  | 'AUTH_REQUIRED'
  | 'FORBIDDEN'
  | 'DUPLICATE_NAME'
  | 'VALIDATION_ERROR'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export class FoodMenuAdminApiError extends Error {
  readonly code: FoodMenuAdminApiErrorCode;

  constructor(message: string, code: FoodMenuAdminApiErrorCode = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'FoodMenuAdminApiError';
    this.code = code;
  }
}

export interface FoodMenuRpcResponseShape<T = unknown> {
  readonly data: T | null;
  readonly error: { readonly message: string; readonly code?: string } | null;
}

export interface FoodMenuAdminApiDeps {
  readonly invokeRpc: <T = unknown>(
    fnName: string,
    params?: Record<string, unknown>,
  ) => Promise<FoodMenuRpcResponseShape<T>>;
  readonly getAuthToken: () => Promise<string | null>;
  readonly isOnline: () => boolean;
  readonly invalidateCaches?: () => Promise<void>;
  readonly onCatalogChanged?: (catalogVersion?: string) => void;
}

function asRecord(val: unknown): JsonRecord {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as JsonRecord) : {};
}

function asRecords(val: unknown): JsonRecord[] {
  return Array.isArray(val)
    ? val.filter((v): v is JsonRecord => Boolean(v && typeof v === 'object'))
    : [];
}

function str(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : val == null ? fallback : String(val);
}

function intNum(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function nullablePrice(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function boolVal(val: unknown, fallback = true): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function classifyError(message: string, code?: string): FoodMenuAdminApiError {
  const upperCode = String(code || '').toUpperCase();
  if (/network|failed to fetch|fetch failed|load failed|offline|timeout|timed out/i.test(message)) {
    return new FoodMenuAdminApiError(message, 'NETWORK_ERROR');
  }
  if (upperCode === '42501' || /only authorized owner|only an active owner|permission denied|authenticated rd dashboard/i.test(message)) {
    return new FoodMenuAdminApiError(message, 'FORBIDDEN');
  }
  if (upperCode === '23505' || /already exists|already uses the name/i.test(message)) {
    return new FoodMenuAdminApiError(message, 'DUPLICATE_NAME');
  }
  if (upperCode === '22023') {
    return new FoodMenuAdminApiError(message, 'VALIDATION_ERROR');
  }
  return new FoodMenuAdminApiError(message || 'Food menu operation failed.', 'SERVER_ERROR');
}

export function normalizeFoodMenuRole(val: unknown): FoodMenuRole {
  const upper = str(val).trim().toUpperCase();
  if (upper === 'OWNER') return 'OWNER';
  if (upper === 'ADMIN') return 'ADMIN';
  return 'STAFF';
}

export function normalizeFoodMenuAdminRecord(raw: JsonRecord): FoodMenuAdminRecord {
  const role = str(raw.role).trim().toUpperCase() === 'OWNER' ? 'OWNER' : 'ADMIN';
  return {
    firebaseUid: str(raw.firebaseUid ?? raw.firebase_uid),
    role,
    isActive: boolVal(raw.isActive ?? raw.is_active, true),
    createdAtIso: str(raw.createdAtIso ?? raw.created_at),
    updatedAtIso: str(raw.updatedAtIso ?? raw.updated_at),
  };
}

export function normalizeFoodMenuAccess(raw: unknown): FoodMenuAccessContext {
  const rec = asRecord(raw);
  const role = normalizeFoodMenuRole(rec.role);
  return {
    uid: str(rec.uid),
    role,
    canManageMenu: typeof rec.canManageMenu === 'boolean'
      ? rec.canManageMenu
      : role === 'OWNER' || role === 'ADMIN',
    canManageAdmins: typeof rec.canManageAdmins === 'boolean'
      ? rec.canManageAdmins
      : role === 'OWNER',
    provisionedAdminCount: Math.max(0, intNum(rec.provisionedAdminCount, 0)),
    ownerCount: Math.max(0, intNum(rec.ownerCount, 0)),
    admins: asRecords(rec.admins).map(normalizeFoodMenuAdminRecord),
  };
}

export function normalizeFoodMenuCategory(raw: JsonRecord): PosFoodCategoryRecord {
  return {
    id: str(raw.id).trim(),
    name: str(raw.name),
    sortOrder: intNum(raw.sortOrder ?? raw.sort_order, 0),
    isActive: boolVal(raw.isActive ?? raw.is_active, true),
    activeItemCount: raw.activeItemCount !== undefined ? Math.max(0, intNum(raw.activeItemCount, 0)) : undefined,
    totalItemCount: raw.totalItemCount !== undefined ? Math.max(0, intNum(raw.totalItemCount, 0)) : undefined,
    createdAtIso: typeof raw.createdAtIso === 'string' ? raw.createdAtIso : undefined,
    updatedAtIso: typeof raw.updatedAtIso === 'string' ? raw.updatedAtIso : undefined,
  };
}

export function normalizeFoodMenuItem(raw: JsonRecord): PosFoodItem {
  const categoryId = str(raw.categoryId ?? raw.category_id ?? raw.category).trim();
  const categoryName = str(raw.categoryName ?? raw.categoryLabel ?? raw.category_label, categoryId);
  const itemType: PosFoodItemType =
    str(raw.itemType ?? raw.item_type).trim().toUpperCase() === 'ADD_ON' ? 'ADD_ON' : 'FOOD';

  return {
    id: str(raw.id).trim().toLowerCase(),
    code: str(raw.code, str(raw.id).toUpperCase()),
    name: str(raw.name ?? raw.display_name),
    category: categoryId,
    categoryLabel: categoryName,
    categoryId,
    categoryName,
    categorySortOrder: raw.categorySortOrder !== undefined ? intNum(raw.categorySortOrder, 0) : undefined,
    categoryIsActive: raw.categoryIsActive !== undefined ? boolVal(raw.categoryIsActive, true) : undefined,
    itemType,
    priceInr: nullablePrice(raw.priceInr ?? raw.price_inr),
    sortOrder: intNum(raw.sortOrder ?? raw.sort_order, 0),
    isActive: boolVal(raw.isActive ?? raw.is_active, true),
    createdAtIso: typeof raw.createdAtIso === 'string' ? raw.createdAtIso : undefined,
    updatedAtIso: typeof raw.updatedAtIso === 'string' ? raw.updatedAtIso : undefined,
  };
}

export function normalizeFoodMenuCatalogResponse(raw: unknown): FoodMenuCatalogResponse {
  const rec = asRecord(raw);
  const access = normalizeFoodMenuAccess(rec.access);
  return {
    catalogVersion: str(rec.catalogVersion, 'food-cat-unknown'),
    access,
    categories: asRecords(rec.categories).map(normalizeFoodMenuCategory),
    items: asRecords(rec.items).map(normalizeFoodMenuItem),
    canEdit: typeof rec.canEdit === 'boolean' ? rec.canEdit : access.canManageMenu,
  };
}

export function createFoodMenuAdminApi(deps: FoodMenuAdminApiDeps) {
  const ensureOnlineStaff = async (): Promise<void> => {
    if (!deps.isOnline()) {
      throw new FoodMenuAdminApiError(
        'Food menu administration requires an active internet connection.',
        'NETWORK_ERROR',
      );
    }
    const token = await deps.getAuthToken();
    if (!token || !token.trim()) {
      throw new FoodMenuAdminApiError(
        'Staff authentication is required. Please sign in again.',
        'AUTH_REQUIRED',
      );
    }
  };

  const callAdminRpc = async <T = unknown>(
    fnName: string,
    params?: Record<string, unknown>,
  ): Promise<T> => {
    await ensureOnlineStaff();
    let response: FoodMenuRpcResponseShape<T>;
    try {
      response = await deps.invokeRpc<T>(fnName, params);
    } catch (thrown) {
      const msg = thrown instanceof Error ? thrown.message : String(thrown || 'Network request failed.');
      throw classifyError(msg);
    }
    if (response.error) {
      throw classifyError(response.error.message, response.error.code);
    }
    return response.data as T;
  };

  const broadcastChange = async (catalogVersion?: string): Promise<void> => {
    if (deps.invalidateCaches) {
      await deps.invalidateCaches().catch(() => {});
    }
    deps.onCatalogChanged?.(catalogVersion);
  };

  const fetchFoodMenuAccess = async (): Promise<FoodMenuAccessContext> => {
    const raw = await callAdminRpc<unknown>('rd_get_food_menu_access', {});
    return normalizeFoodMenuAccess(raw);
  };

  const fetchFoodMenuCatalog = async (includeInactive = true): Promise<FoodMenuCatalogResponse> => {
    const raw = await callAdminRpc<unknown>('rd_food_menu_list_catalog', {
      p_include_inactive: includeInactive,
    });
    return normalizeFoodMenuCatalogResponse(raw);
  };

  const saveFoodCategory = async (input: SaveFoodCategoryInput): Promise<FoodMenuCatalogResponse> => {
    const cleanName = input.name.trim();
    if (cleanName.length < 1 || cleanName.length > 80) {
      throw new FoodMenuAdminApiError('Category name must be between 1 and 80 characters.', 'VALIDATION_ERROR');
    }
    const raw = await callAdminRpc<unknown>('rd_food_menu_save_category', {
      p_payload: {
        id: input.id ?? null,
        name: cleanName,
        sortOrder: Math.max(0, Math.trunc(input.sortOrder)),
        isActive: input.isActive ?? true,
      },
    });
    const rec = asRecord(raw);
    const catalog = normalizeFoodMenuCatalogResponse(rec.catalog);
    await broadcastChange(catalog.catalogVersion);
    return catalog;
  };

  const archiveFoodCategory = async (input: ArchiveFoodCategoryInput): Promise<FoodMenuCatalogResponse> => {
    if (!input.id?.trim()) {
      throw new FoodMenuAdminApiError('Category ID is required.', 'VALIDATION_ERROR');
    }
    const raw = await callAdminRpc<unknown>('rd_food_menu_archive_category', {
      p_payload: {
        id: input.id.trim(),
        restore: Boolean(input.restore),
        reassignToCategoryId: input.reassignToCategoryId?.trim() || null,
        archiveItemsToo: Boolean(input.archiveItemsToo),
      },
    });
    const rec = asRecord(raw);
    const catalog = normalizeFoodMenuCatalogResponse(rec.catalog);
    await broadcastChange(catalog.catalogVersion);
    return catalog;
  };

  const saveFoodItem = async (input: SaveFoodItemInput): Promise<FoodMenuCatalogResponse> => {
    const cleanName = input.name.trim();
    if (cleanName.length < 1 || cleanName.length > 100) {
      throw new FoodMenuAdminApiError('Item name must be between 1 and 100 characters.', 'VALIDATION_ERROR');
    }
    if (!input.categoryId?.trim()) {
      throw new FoodMenuAdminApiError('Please select a category for this item.', 'VALIDATION_ERROR');
    }
    const isActive = input.isActive ?? true;
    const price = input.priceInr;
    if (isActive && (price === null || !Number.isSafeInteger(price) || price < 1 || price > 100000)) {
      throw new FoodMenuAdminApiError('Active menu items require a whole INR price between ₹1 and ₹1,00,000.', 'VALIDATION_ERROR');
    }
    if (!isActive && price !== null && (!Number.isSafeInteger(price) || price < 1 || price > 100000)) {
      throw new FoodMenuAdminApiError('Price must be empty or a whole INR integer between ₹1 and ₹1,00,000.', 'VALIDATION_ERROR');
    }

    const raw = await callAdminRpc<unknown>('rd_food_menu_save_item', {
      p_payload: {
        id: input.id ?? null,
        name: cleanName,
        categoryId: input.categoryId.trim(),
        itemType: input.itemType,
        priceInr: price,
        sortOrder: Math.max(0, Math.trunc(input.sortOrder)),
        isActive,
      },
    });
    const rec = asRecord(raw);
    const catalog = normalizeFoodMenuCatalogResponse(rec.catalog);
    await broadcastChange(catalog.catalogVersion);
    return catalog;
  };

  const archiveFoodItem = async (input: ArchiveFoodItemInput): Promise<FoodMenuCatalogResponse> => {
    if (!input.id?.trim()) {
      throw new FoodMenuAdminApiError('Item ID is required.', 'VALIDATION_ERROR');
    }
    const raw = await callAdminRpc<unknown>('rd_food_menu_archive_item', {
      p_payload: {
        id: input.id.trim(),
        restore: Boolean(input.restore),
      },
    });
    const rec = asRecord(raw);
    const catalog = normalizeFoodMenuCatalogResponse(rec.catalog);
    await broadcastChange(catalog.catalogVersion);
    return catalog;
  };

  const upsertFoodMenuAdmin = async (
    input: ManageFoodMenuAdminInput,
  ): Promise<FoodMenuAccessContext> => {
    if (!input.firebaseUid?.trim()) {
      throw new FoodMenuAdminApiError('Firebase UID is required.', 'VALIDATION_ERROR');
    }
    const raw = await callAdminRpc<unknown>('rd_food_menu_upsert_admin', {
      p_payload: {
        firebaseUid: input.firebaseUid.trim(),
        role: input.role,
        isActive: Boolean(input.isActive),
      },
    });
    const rec = asRecord(raw);
    return normalizeFoodMenuAccess(rec.access);
  };

  return {
    fetchFoodMenuAccess,
    fetchFoodMenuCatalog,
    saveFoodCategory,
    archiveFoodCategory,
    saveFoodItem,
    archiveFoodItem,
    upsertFoodMenuAdmin,
  };
}

async function defaultInvokeAdminRpc<T = unknown>(
  fnName: string,
  params?: Record<string, unknown>,
): Promise<FoodMenuRpcResponseShape<T>> {
  const { supabase } = await import('./supabase.ts');
  const { data, error } = await supabase.rpc(fnName, params ?? {});
  return {
    data: (data ?? null) as T | null,
    error: error ? { message: error.message, code: error.code } : null,
  };
}

export const defaultFoodMenuAdminApi = createFoodMenuAdminApi({
  invokeRpc: defaultInvokeAdminRpc,
  getAuthToken: async () => {
    const { getFirebaseIdToken } = await import('./firebase.ts');
    return getFirebaseIdToken();
  },
  isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true),
  invalidateCaches: async () => {
    const [{ invalidatePricingCache, invalidateFinancialsCache }] = await Promise.all([
      import('./posApi.ts'),
    ]);
    await Promise.all([invalidatePricingCache(), invalidateFinancialsCache()]);
  },
  onCatalogChanged: (catalogVersion) => {
    notifyFoodCatalogChanged({ catalogVersion, source: 'admin' });
  },
});

export const fetchFoodMenuAccess = () => defaultFoodMenuAdminApi.fetchFoodMenuAccess();
export const fetchFoodMenuCatalog = (includeInactive = true) =>
  defaultFoodMenuAdminApi.fetchFoodMenuCatalog(includeInactive);
export const saveFoodCategory = (input: SaveFoodCategoryInput) =>
  defaultFoodMenuAdminApi.saveFoodCategory(input);
export const archiveFoodCategory = (input: ArchiveFoodCategoryInput) =>
  defaultFoodMenuAdminApi.archiveFoodCategory(input);
export const saveFoodItem = (input: SaveFoodItemInput) =>
  defaultFoodMenuAdminApi.saveFoodItem(input);
export const archiveFoodItem = (input: ArchiveFoodItemInput) =>
  defaultFoodMenuAdminApi.archiveFoodItem(input);
export const upsertFoodMenuAdmin = (input: ManageFoodMenuAdminInput) =>
  defaultFoodMenuAdminApi.upsertFoodMenuAdmin(input);
