import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Edit3,
  FolderPlus,
  ImagePlus,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  ArchiveFoodCategoryInput,
  ArchiveFoodItemInput,
  FoodImageFitMode,
  FoodImageFocalPosition,
  FoodMenuCatalogResponse,
  PosFoodCategoryRecord,
  PosFoodItem,
  PosFoodItemType,
  SaveFoodCategoryInput,
  SaveFoodItemInput,
} from '@rd-dashboard/shared';
import {
  archiveFoodCategory,
  archiveFoodItem,
  fetchFoodMenuCatalog,
  saveFoodCategory,
  saveFoodItem,
} from '../../services/foodMenuAdminApi.ts';
import { subscribeBookingFoodCatalogChanges } from '../../services/api.ts';
import {
  hydrateFoodItemsWithMedia,
  processUploadedFoodImageFile,
  saveFoodItemMedia,
  subscribeFoodCatalogChanged,
} from '../../services/foodMediaStore.ts';
import { EmptyStateIllustration, FoodCategoryIllustration } from '../common/RdIllustrations.tsx';
import { FoodProductThumbnail } from '../food/FoodCategoryArtwork.tsx';
import { FoodProductCard } from '../food/FoodProductCard.tsx';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import '../../styles/food-menu-admin.css';
import '../../styles/food-catalogue.css';

export interface FoodMenuManagementPreviewData {
  readonly categories: readonly PosFoodCategoryRecord[];
  readonly items: readonly PosFoodItem[];
  readonly onSaveItem: (input: SaveFoodItemInput) => FoodMenuCatalogResponse;
  readonly onSaveCategory: (input: SaveFoodCategoryInput) => FoodMenuCatalogResponse;
  readonly onArchiveItem: (input: ArchiveFoodItemInput) => FoodMenuCatalogResponse;
  readonly onArchiveCategory: (input: ArchiveFoodCategoryInput) => FoodMenuCatalogResponse;
}

export interface FoodMenuManagementViewProps {
  readonly onBack: () => void;
  readonly onOpenPos?: () => void;
  readonly previewData?: FoodMenuManagementPreviewData;
}

const FOCAL_POSITION_OPTIONS: readonly { value: FoodImageFocalPosition; label: string }[] = [
  { value: 'center', label: 'Center' },
  { value: 'top', label: 'Top' },
  { value: 'bottom', label: 'Bottom' },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
];

interface CategoryModalState {
  readonly mode: 'create' | 'edit';
  readonly id?: string;
  readonly name: string;
  readonly sortOrderStr: string;
  readonly isActive: boolean;
}

interface ArchiveCategoryDialogState {
  readonly category: PosFoodCategoryRecord;
  readonly activeItemCount: number;
  readonly actionMode: 'reassign' | 'archive_all';
  readonly reassignToCategoryId: string;
}

interface ItemModalState {
  readonly mode: 'create' | 'edit';
  readonly id?: string;
  readonly name: string;
  readonly description: string;
  readonly categoryId: string;
  readonly itemType: PosFoodItemType;
  readonly priceStr: string;
  readonly sortOrderStr: string;
  readonly isActive: boolean;
  readonly imageUrl: string | null;
  readonly imagePosition: FoodImageFocalPosition;
  readonly imageFit: FoodImageFitMode;
  readonly imageError: string | null;
  readonly imageUploading: boolean;
}

export function FoodMenuManagementView({
  onBack,
  onOpenPos,
  previewData,
}: FoodMenuManagementViewProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const [catalogData, setCatalogData] = useState<FoodMenuCatalogResponse | null>(() =>
    previewData
      ? {
          catalogVersion: 'preview-v1',
          categories: [...previewData.categories],
          items: hydrateFoodItemsWithMedia(previewData.items),
          canEdit: true,
          access: {
            uid: 'preview-staff-desk',
            authProvider: 'FIREBASE',
            authenticated: true,
            canManageMenu: true,
            role: 'admin',
            canManageAdmins: true,
          },
        }
      : null,
  );
  const [loading, setLoading] = useState<boolean>(!previewData);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [itemSearch, setItemSearch] = useState<string>('');
  const [itemCategoryFilter, setItemCategoryFilter] = useState<string>('ALL');
  const [itemTypeFilter, setItemTypeFilter] = useState<'ALL' | PosFoodItemType>('ALL');
  const [showArchived, setShowArchived] = useState<boolean>(true);
  const [previewCardQty, setPreviewCardQty] = useState<number>(0);

  const [categoryModal, setCategoryModal] = useState<CategoryModalState | null>(null);
  const [archiveCategoryDialog, setArchiveCategoryDialog] = useState<ArchiveCategoryDialogState | null>(null);
  const [itemModal, setItemModal] = useState<ItemModalState | null>(null);

  useEffect(() => {
    if (!previewData) return;
    setCatalogData({
      catalogVersion: 'preview-v1',
      categories: [...previewData.categories],
      items: hydrateFoodItemsWithMedia(previewData.items),
      canEdit: true,
      access: {
        uid: 'preview-staff-desk',
        authProvider: 'FIREBASE',
        authenticated: true,
        canManageMenu: true,
      },
    });
    setLoading(false);
    setLoadError(null);
  }, [previewData]);

  const loadCatalog = useCallback(async (silent = false) => {
    if (previewData) {
      setCatalogData({
        catalogVersion: 'preview-v1',
        categories: [...previewData.categories],
        items: hydrateFoodItemsWithMedia(previewData.items),
        canEdit: true,
        access: {
          uid: 'preview-staff-desk',
          authProvider: 'FIREBASE',
          authenticated: true,
          canManageMenu: true,
        },
      });
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchFoodMenuCatalog(true);
      setCatalogData(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load food menu catalogue.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [previewData]);

  useEffect(() => {
    if (previewData) {
      return subscribeFoodCatalogChanged(() => {
        setCatalogData((prev) =>
          prev
            ? { ...prev, items: hydrateFoodItemsWithMedia(prev.items) }
            : prev,
        );
      });
    }
    void loadCatalog(false);
    const unsub1 = subscribeBookingFoodCatalogChanges(() => {
      void loadCatalog(true);
    });
    const unsub2 = subscribeFoodCatalogChanged(() => {
      void loadCatalog(true);
    });
    return () => {
      unsub1();
      unsub2();
    };
  }, [loadCatalog, previewData]);

  const access = catalogData?.access ?? null;
  const canEdit = Boolean(
    !loadError
    && catalogData
    && catalogData.canEdit
    && catalogData.access?.canManageMenu
    && (Boolean(previewData) || isAdmin),
  );
  const categories = catalogData?.categories ?? [];
  const items = catalogData?.items ?? [];

  const activeCategories = useMemo(
    () =>
      categories
        .filter((c) => c.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [categories],
  );

  const visibleCategories = useMemo(
    () =>
      categories
        .filter((c) => showArchived || c.isActive)
        .sort((a, b) => {
          if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
          if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
          return a.name.localeCompare(b.name);
        }),
    [categories, showArchived],
  );

  const normalizedQuery = itemSearch.trim().toLowerCase();
  const visibleItems = useMemo(
    () =>
      items.filter((item) => {
        if (!showArchived && (!item.isActive || item.categoryIsActive === false)) return false;
        if (itemCategoryFilter !== 'ALL' && (item.categoryId || item.category) !== itemCategoryFilter) return false;
        if (itemTypeFilter !== 'ALL' && item.itemType !== itemTypeFilter) return false;
        if (!normalizedQuery) return true;
        const hay = `${item.name} ${item.categoryName || item.categoryLabel} ${item.code} ${item.itemType}`.toLowerCase();
        return hay.includes(normalizedQuery);
      }),
    [items, showArchived, itemCategoryFilter, itemTypeFilter, normalizedQuery],
  );

  const activeFoodCount = useMemo(
    () => items.filter((i) => i.isActive !== false && i.categoryIsActive !== false && i.itemType !== 'ADD_ON').length,
    [items],
  );
  const activeAddOnCount = useMemo(
    () => items.filter((i) => i.isActive !== false && i.categoryIsActive !== false && i.itemType === 'ADD_ON').length,
    [items],
  );
  const archivedItemsCount = useMemo(
    () => items.filter((i) => i.isActive === false || i.categoryIsActive === false).length,
    [items],
  );

  const openCreateCategoryModal = () => {
    const nextSort =
      activeCategories.reduce((max, c) => Math.max(max, c.sortOrder), 0) + 1;
    setCategoryModal({
      mode: 'create',
      name: '',
      sortOrderStr: String(nextSort),
      isActive: true,
    });
  };

  const openEditCategoryModal = (cat: PosFoodCategoryRecord) => {
    setCategoryModal({
      mode: 'edit',
      id: cat.id,
      name: cat.name,
      sortOrderStr: String(cat.sortOrder),
      isActive: cat.isActive,
    });
  };

  const handleSaveCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryModal || busyKey) return;
    const sortOrder = Number(categoryModal.sortOrderStr);
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      setActionStatus({ type: 'error', text: 'Sort order must be a whole non-negative integer.' });
      return;
    }

    setBusyKey('save-category');
    setActionStatus(null);
    try {
      const payload: SaveFoodCategoryInput = {
        id: categoryModal.id,
        name: categoryModal.name,
        sortOrder,
        isActive: categoryModal.isActive,
      };
      const updated = previewData
        ? previewData.onSaveCategory(payload)
        : await saveFoodCategory(payload);
      setCatalogData(updated);
      setCategoryModal(null);
      setActionStatus({
        type: 'success',
        text: `Category "${categoryModal.name.trim()}" saved and synced to all booking, session, and POS screens.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save category.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMoveCategory = async (cat: PosFoodCategoryRecord, delta: -1 | 1) => {
    if (!canEdit || busyKey) return;
    const idx = visibleCategories.findIndex((c) => c.id === cat.id);
    const swapTarget = idx >= 0 ? visibleCategories[idx + delta] : undefined;
    const targetSort = swapTarget ? swapTarget.sortOrder : Math.max(0, cat.sortOrder + delta);

    setBusyKey(`cat-sort-${cat.id}`);
    setActionStatus(null);
    try {
      let updated: FoodMenuCatalogResponse;
      const runSaveCat = (inp: SaveFoodCategoryInput) =>
        previewData ? Promise.resolve(previewData.onSaveCategory(inp)) : saveFoodCategory(inp);
      if (swapTarget && swapTarget.isActive === cat.isActive) {
        await runSaveCat({
          id: swapTarget.id,
          name: swapTarget.name,
          sortOrder: cat.sortOrder,
          isActive: swapTarget.isActive,
        });
        updated = await runSaveCat({
          id: cat.id,
          name: cat.name,
          sortOrder: targetSort,
          isActive: cat.isActive,
        });
      } else {
        updated = await runSaveCat({
          id: cat.id,
          name: cat.name,
          sortOrder: Math.max(0, cat.sortOrder + delta),
          isActive: cat.isActive,
        });
      }
      setCatalogData(updated);
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to reorder category.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCategoryArchiveClick = async (cat: PosFoodCategoryRecord) => {
    if (!canEdit || busyKey) return;
    const runArchiveCat = (inp: ArchiveFoodCategoryInput) =>
      previewData ? Promise.resolve(previewData.onArchiveCategory(inp)) : archiveFoodCategory(inp);

    if (!cat.isActive) {
      setBusyKey(`cat-restore-${cat.id}`);
      setActionStatus(null);
      try {
        const updated = await runArchiveCat({ id: cat.id, restore: true });
        setCatalogData(updated);
        setActionStatus({ type: 'success', text: `Restored category "${cat.name}".` });
      } catch (err) {
        setActionStatus({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to restore category.',
        });
      } finally {
        setBusyKey(null);
      }
      return;
    }

    const activeCount = items.filter((i) => i.categoryId === cat.id && i.isActive !== false).length;
    if (activeCount > 0) {
      const alternatives = activeCategories.filter((c) => c.id !== cat.id);
      setArchiveCategoryDialog({
        category: cat,
        activeItemCount: activeCount,
        actionMode: alternatives.length > 0 ? 'reassign' : 'archive_all',
        reassignToCategoryId: alternatives[0]?.id ?? '',
      });
      return;
    }

    setBusyKey(`cat-archive-${cat.id}`);
    setActionStatus(null);
    try {
      const updated = await runArchiveCat({ id: cat.id, restore: false });
      setCatalogData(updated);
      setActionStatus({ type: 'success', text: `Archived category "${cat.name}".` });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to archive category.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmArchiveCategoryDialog = async () => {
    if (!archiveCategoryDialog || busyKey) return;
    setBusyKey(`cat-archive-${archiveCategoryDialog.category.id}`);
    setActionStatus(null);
    try {
      const payload: ArchiveFoodCategoryInput = {
        id: archiveCategoryDialog.category.id,
        restore: false,
        ...(archiveCategoryDialog.actionMode === 'reassign'
          ? { reassignToCategoryId: archiveCategoryDialog.reassignToCategoryId }
          : { archiveItemsToo: true }),
      };
      const updated = previewData
        ? previewData.onArchiveCategory(payload)
        : await archiveFoodCategory(payload);
      setCatalogData(updated);
      setActionStatus({
        type: 'success',
        text: `Archived category "${archiveCategoryDialog.category.name}".`,
      });
      setArchiveCategoryDialog(null);
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to archive category.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openCreateItemModal = (defaultType: PosFoodItemType = 'FOOD') => {
    const addOnCat = activeCategories.find((c) => /add.?on|extra/i.test(c.id + c.name));
    const defaultCatId =
      defaultType === 'ADD_ON' && addOnCat
        ? addOnCat.id
        : activeCategories[0]?.id ?? '';
    const nextSort = items.reduce((max, i) => Math.max(max, i.sortOrder), 0) + 1;
    setPreviewCardQty(0);
    setItemModal({
      mode: 'create',
      name: '',
      description: '',
      categoryId: defaultCatId,
      itemType: defaultType,
      priceStr: '',
      sortOrderStr: String(nextSort),
      isActive: true,
      imageUrl: null,
      imagePosition: 'center',
      imageFit: 'cover',
      imageError: null,
      imageUploading: false,
    });
  };

  const openEditItemModal = (item: PosFoodItem) => {
    setPreviewCardQty(0);
    setItemModal({
      mode: 'edit',
      id: item.id,
      name: item.name,
      description: item.description ?? '',
      categoryId: item.categoryId || item.category,
      itemType: item.itemType,
      priceStr: item.priceInr !== null && item.priceInr > 0 ? String(item.priceInr) : '',
      sortOrderStr: String(item.sortOrder),
      isActive: item.isActive !== false,
      imageUrl: item.imageUrl ?? null,
      imagePosition: item.imagePosition ?? 'center',
      imageFit: item.imageFit ?? 'cover',
      imageError: null,
      imageUploading: false,
    });
  };

  const handleImageFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    if (!file) return;

    setItemModal((prev) =>
      prev ? { ...prev, imageUploading: true, imageError: null } : prev,
    );
    try {
      const processed = await processUploadedFoodImageFile(file);
      setItemModal((prev) =>
        prev
          ? {
              ...prev,
              imageUrl: processed.dataUrl,
              imageError: null,
              imageUploading: false,
            }
          : prev,
      );
    } catch (err) {
      setItemModal((prev) =>
        prev
          ? {
              ...prev,
              imageError:
                err instanceof Error ? err.message : 'Unable to process image file.',
              imageUploading: false,
            }
          : prev,
      );
    } finally {
      // Only clear input value AFTER async file reading finishes so mobile WebViews keep the file handle alive
      inputEl.value = '';
    }
  };

  const handleSaveItemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemModal || busyKey || itemModal.imageUploading) return;
    const priceTrimmed = itemModal.priceStr.trim();
    const parsedPrice = priceTrimmed ? Number(priceTrimmed) : null;
    if (priceTrimmed && (!Number.isInteger(parsedPrice) || (parsedPrice ?? 0) <= 0)) {
      setActionStatus({ type: 'error', text: 'Price must be a whole positive INR integer (e.g., 80).' });
      return;
    }
    const sortOrder = Number(itemModal.sortOrderStr);
    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      setActionStatus({ type: 'error', text: 'Sort order must be a whole non-negative integer.' });
      return;
    }

    setBusyKey('save-item');
    setActionStatus(null);
    try {
      const trimmedDesc = itemModal.description.trim();
      const payload: SaveFoodItemInput = {
        id: itemModal.id,
        name: itemModal.name,
        description: trimmedDesc || null,
        imageUrl: itemModal.imageUrl,
        imagePosition: itemModal.imagePosition,
        imageFit: itemModal.imageFit,
        categoryId: itemModal.categoryId,
        itemType: itemModal.itemType,
        priceInr: parsedPrice,
        sortOrder,
        isActive: itemModal.isActive,
      };
      const updated = previewData
        ? previewData.onSaveItem(payload)
        : await saveFoodItem(payload);

      // Ensure durable shared media sync for both create and edit
      const savedMatch =
        (itemModal.id && updated.items.find((i) => i.id === itemModal.id)) ||
        updated.items.find(
          (i) => i.name.trim().toLowerCase() === itemModal.name.trim().toLowerCase(),
        );
      if (savedMatch) {
        saveFoodItemMedia(savedMatch.id, {
          imageUrl: itemModal.imageUrl,
          imagePosition: itemModal.imagePosition,
          imageFit: itemModal.imageFit,
          description: trimmedDesc || null,
        });
      }

      setCatalogData({
        ...updated,
        items: hydrateFoodItemsWithMedia(updated.items),
      });
      setItemModal(null);
      setActionStatus({
        type: 'success',
        text: `Saved "${itemModal.name.trim()}" (₹${parsedPrice ?? 'Unconfigured'}). Updated image and pricing are live across POS, Bookings, and Sessions.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save menu item.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleArchiveOrRestoreItem = async (item: PosFoodItem) => {
    if (!canEdit || busyKey) return;
    const restore = item.isActive === false;
    setBusyKey(`item-toggle-${item.id}`);
    setActionStatus(null);
    try {
      const payload: ArchiveFoodItemInput = { id: item.id, restore };
      const updated = previewData
        ? previewData.onArchiveItem(payload)
        : await archiveFoodItem(payload);
      setCatalogData({
        ...updated,
        items: hydrateFoodItemsWithMedia(updated.items),
      });
      setActionStatus({
        type: 'success',
        text: restore
          ? `Restored "${item.name}" to active ordering menus.`
          : `Archived "${item.name}". Past bills keep their original snapshot.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update item status.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleMoveItemSort = async (item: PosFoodItem, delta: -1 | 1) => {
    if (!canEdit || busyKey) return;
    setBusyKey(`item-sort-${item.id}`);
    setActionStatus(null);
    try {
      const payload: SaveFoodItemInput = {
        id: item.id,
        name: item.name,
        description: item.description ?? null,
        imageUrl: item.imageUrl ?? null,
        imagePosition: item.imagePosition ?? 'center',
        imageFit: item.imageFit ?? 'cover',
        categoryId: item.categoryId || item.category,
        itemType: item.itemType,
        priceInr: item.priceInr,
        sortOrder: Math.max(0, item.sortOrder + delta),
        isActive: item.isActive !== false,
      };
      const updated = previewData
        ? previewData.onSaveItem(payload)
        : await saveFoodItem(payload);
      setCatalogData({
        ...updated,
        items: hydrateFoodItemsWithMedia(updated.items),
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update item display order.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  // Dedicated Category Editor Workspace Screen (no popup modal)
  if (categoryModal) {
    return (
      <div className="food-admin-page view-container" data-testid="food-category-editor-view">
        <header className="food-admin-header">
          <div className="food-admin-header-copy">
            <div style={{ marginBottom: '0.25rem' }}>
              <button
                type="button"
                className="rd-hero-btn-glass"
                disabled={Boolean(busyKey)}
                onClick={() => setCategoryModal(null)}
                style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
              >
                <ArrowLeft size={15} />
                <span>Back to Menu Catalogue</span>
              </button>
            </div>
            <span className="food-admin-kicker">FOOD CATEGORY EDITOR</span>
            <h1 className="food-admin-title">
              {categoryModal.mode === 'create' ? 'Create Food Category' : `Edit “${categoryModal.name || 'Category'}”`}
            </h1>
            <p>Categories automatically sync across POS Bills, Session Food, and Advance Booking screens.</p>
          </div>
        </header>

        {actionStatus && (
          <div
            className={actionStatus.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
            role={actionStatus.type === 'error' ? 'alert' : 'status'}
          >
            <span>{actionStatus.text}</span>
          </div>
        )}

        <div className="food-admin-editor-shell">
          <form onSubmit={handleSaveCategorySubmit} className="food-admin-editor-card">
            <label className="booking-field-group" style={{ marginBottom: 0 }}>
              <span className="booking-field-label">Category Name</span>
              <input
                type="text"
                className="apple-input"
                required
                maxLength={80}
                value={categoryModal.name}
                onChange={(e) => setCategoryModal({ ...categoryModal, name: e.target.value })}
                placeholder="e.g., Sandwiches, Beverages, Snacks"
                style={{ minHeight: '46px' }}
              />
            </label>

            <label className="booking-field-group" style={{ marginBottom: 0 }}>
              <span className="booking-field-label">Display Sort Order</span>
              <input
                type="number"
                className="apple-input"
                min={0}
                max={9999}
                required
                value={categoryModal.sortOrderStr}
                onChange={(e) => setCategoryModal({ ...categoryModal, sortOrderStr: e.target.value })}
                style={{ minHeight: '46px' }}
              />
            </label>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1, minHeight: '46px' }}
                onClick={() => setCategoryModal(null)}
                disabled={Boolean(busyKey)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-action-primary"
                style={{ flex: 2, minHeight: '46px' }}
                disabled={Boolean(busyKey)}
              >
                {busyKey === 'save-category' ? 'Saving…' : 'Save Category'}
              </button>
            </div>
          </form>

          <aside className="food-admin-preview-card" aria-label="Live category preview">
            <span className="rd-kicker">LIVE CARD PREVIEW</span>
            <div className="food-admin-cat-card" style={{ margin: 0 }}>
              <div className="food-admin-cat-top">
                <FoodCategoryIllustration categoryName={categoryModal.name} size={46} />
                <div>
                  <strong style={{ fontSize: '1rem', color: 'var(--rd-ink)', display: 'block' }}>
                    {categoryModal.name.trim() || 'New Category'}
                  </strong>
                  <span style={{ fontSize: '0.78rem', color: 'var(--rd-ink-subtle)' }}>
                    Display Order #{categoryModal.sortOrderStr || '0'}
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // Dedicated Menu Item / Add-on Editor Workspace Screen (no popup modal)
  if (itemModal) {
    const selectedCategoryObj = categories.find((c) => c.id === itemModal.categoryId);
    const parsedPreviewPrice = itemModal.priceStr.trim() ? Number(itemModal.priceStr.trim()) : null;
    const safePreviewPrice =
      parsedPreviewPrice !== null && Number.isFinite(parsedPreviewPrice) && parsedPreviewPrice > 0
        ? Math.trunc(parsedPreviewPrice)
        : null;

    return (
      <div className="food-admin-page view-container" data-testid="food-item-editor-view">
        <header className="food-admin-header">
          <div className="food-admin-header-copy">
            <div style={{ marginBottom: '0.25rem' }}>
              <button
                type="button"
                className="rd-hero-btn-glass"
                disabled={Boolean(busyKey)}
                onClick={() => setItemModal(null)}
                style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
              >
                <ArrowLeft size={15} />
                <span>Back to Menu Catalogue</span>
              </button>
            </div>
            <span className="food-admin-kicker">MENU ITEM &amp; PRODUCT IMAGE EDITOR</span>
            <h1 className="food-admin-title">
              {itemModal.mode === 'create' ? 'Create Menu Item' : `Edit “${itemModal.name || 'Item'}”`}
            </h1>
            <p>
              Uploaded photos and updated pricing sync across POS Food, Advance Bookings, and Session Food while preserving past finalized bills.
            </p>
          </div>
        </header>

        {actionStatus && (
          <div
            className={actionStatus.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
            role={actionStatus.type === 'error' ? 'alert' : 'status'}
          >
            <span>{actionStatus.text}</span>
          </div>
        )}

        <div className="food-admin-editor-shell">
          <form onSubmit={handleSaveItemSubmit} className="food-admin-editor-card">
            {/* Product Image Upload & Framing Manager */}
            <div className="food-img-manager-box" data-testid="food-image-manager">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <span className="booking-field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', margin: 0 }}>
                  <ImagePlus size={14} color="#F16B36" />
                  <span>Product Image</span>
                </span>
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#7B6359' }}>
                  JPG, PNG, WebP · Max 5 MB
                </span>
              </div>

              <div className="food-img-manager-top">
                <FoodProductThumbnail
                  imageUrl={itemModal.imageUrl}
                  imagePosition={itemModal.imagePosition}
                  imageFit={itemModal.imageFit}
                  categoryName={selectedCategoryObj?.name}
                  itemName={itemModal.name || 'Menu Item'}
                  itemType={itemModal.itemType}
                  alt={itemModal.name || 'Product image preview'}
                  size="lg"
                />

                <div className="food-img-manager-actions">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    aria-label="Upload product image"
                    data-testid="food-image-file-input"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImageFileSelected(e)}
                  />

                  <div className="food-img-btn-row">
                    <button
                      type="button"
                      className="btn btn-primary compact"
                      style={{ minHeight: '44px' }}
                      disabled={Boolean(busyKey) || itemModal.imageUploading}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={14} />
                      <span>
                        {itemModal.imageUploading
                          ? 'Processing…'
                          : itemModal.imageUrl
                            ? 'Replace Image'
                            : 'Upload Image'}
                      </span>
                    </button>

                    {itemModal.imageUrl && (
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        style={{ minHeight: '44px', color: '#C2410C' }}
                        disabled={Boolean(busyKey) || itemModal.imageUploading}
                        onClick={() =>
                          setItemModal({
                            ...itemModal,
                            imageUrl: null,
                            imagePosition: 'center',
                            imageFit: 'cover',
                            imageError: null,
                          })
                        }
                      >
                        <Trash2 size={14} />
                        <span>Remove Image</span>
                      </button>
                    )}
                  </div>

                  <p style={{ margin: 0, fontSize: '0.75rem', color: '#6E5950', lineHeight: 1.38 }}>
                    {itemModal.imageUrl
                      ? 'Product photo ready. Adjust focal alignment or fit below to frame the dish cleanly.'
                      : 'Upload a clear product photo, or keep the default RD food category illustration.'}
                  </p>
                </div>
              </div>

              {itemModal.imageError && (
                <div className="apple-error-banner" role="alert" style={{ margin: 0 }}>
                  <span>{itemModal.imageError}</span>
                </div>
              )}

              {itemModal.imageUrl && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#4D3B34' }}>
                      Focal Position
                    </span>
                    <div className="food-img-focal-row" role="group" aria-label="Image focal position">
                      {FOCAL_POSITION_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`food-img-focal-chip ${itemModal.imagePosition === opt.value ? 'is-active' : ''}`}
                          onClick={() => setItemModal({ ...itemModal, imagePosition: opt.value })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#4D3B34' }}>
                      Image Fit
                    </span>
                    <div className="food-img-focal-row" role="group" aria-label="Image fit mode">
                      <button
                        type="button"
                        className={`food-img-focal-chip ${itemModal.imageFit === 'cover' ? 'is-active' : ''}`}
                        onClick={() => setItemModal({ ...itemModal, imageFit: 'cover' })}
                      >
                        Cover Crop
                      </button>
                      <button
                        type="button"
                        className={`food-img-focal-chip ${itemModal.imageFit === 'contain' ? 'is-active' : ''}`}
                        onClick={() => setItemModal({ ...itemModal, imageFit: 'contain' })}
                      >
                        Fit Inside
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <label className="booking-field-group" style={{ marginBottom: 0 }}>
              <span className="booking-field-label">Item Name</span>
              <input
                type="text"
                className="apple-input"
                required
                maxLength={100}
                value={itemModal.name}
                onChange={(e) => setItemModal({ ...itemModal, name: e.target.value })}
                placeholder="e.g., Paneer Cheese Toast, Cold Coffee, Extra Butter"
                style={{ minHeight: '46px' }}
              />
            </label>

            <label className="booking-field-group" style={{ marginBottom: 0 }}>
              <span className="booking-field-label">Short Description (Optional)</span>
              <input
                type="text"
                className="apple-input"
                maxLength={120}
                value={itemModal.description}
                onChange={(e) => setItemModal({ ...itemModal, description: e.target.value })}
                placeholder="e.g., Chilled espresso blend topped with cocoa dust"
                style={{ minHeight: '46px' }}
              />
            </label>

            <div className="food-admin-form-grid">
              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Category</span>
                <select
                  className="filter-select"
                  required
                  value={itemModal.categoryId}
                  onChange={(e) => setItemModal({ ...itemModal, categoryId: e.target.value })}
                  style={{ minHeight: '46px' }}
                >
                  {categories
                    .filter((c) => c.isActive || c.id === itemModal.categoryId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}{!c.isActive ? ' (Archived)' : ''}
                      </option>
                    ))}
                </select>
              </label>

              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Item Type</span>
                <select
                  className="filter-select"
                  value={itemModal.itemType}
                  onChange={(e) => setItemModal({ ...itemModal, itemType: e.target.value as PosFoodItemType })}
                  style={{ minHeight: '46px' }}
                >
                  <option value="FOOD">Regular Food / Beverage</option>
                  <option value="ADD_ON">Optional Extra Add-on</option>
                </select>
              </label>
            </div>

            <div className="food-admin-form-grid">
              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Unit Price (INR)</span>
                <input
                  type="number"
                  className="apple-input"
                  min={1}
                  max={100000}
                  step={1}
                  required={itemModal.isActive}
                  value={itemModal.priceStr}
                  onChange={(e) => setItemModal({ ...itemModal, priceStr: e.target.value })}
                  placeholder="e.g., 80"
                  style={{ minHeight: '46px' }}
                />
              </label>

              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Sort Order</span>
                <input
                  type="number"
                  className="apple-input"
                  min={0}
                  max={99999}
                  step={1}
                  required
                  value={itemModal.sortOrderStr}
                  onChange={(e) => setItemModal({ ...itemModal, sortOrderStr: e.target.value })}
                  style={{ minHeight: '46px' }}
                />
              </label>
            </div>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.55rem',
                fontSize: '0.84rem',
                fontWeight: 700,
                color: '#24232B',
                minHeight: '44px',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={itemModal.isActive}
                onChange={(e) => setItemModal({ ...itemModal, isActive: e.target.checked })}
              />
              <span>Available for ordering across POS, Bookings &amp; Sessions</span>
            </label>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.35rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1, minHeight: '46px' }}
                onClick={() => setItemModal(null)}
                disabled={Boolean(busyKey)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-action-primary"
                style={{ flex: 2, minHeight: '46px' }}
                disabled={Boolean(busyKey) || itemModal.imageUploading}
              >
                {busyKey === 'save-item' ? 'Saving…' : 'Save Menu Item'}
              </button>
            </div>
          </form>

          <aside className="food-admin-preview-card" aria-label="Live menu item preview">
            <span className="rd-kicker">LIVE POS &amp; BOOKING CARD PREVIEW</span>
            <p style={{ margin: '0.2rem 0 0.7rem', fontSize: '0.78rem', color: '#6E5950' }}>
              Tap Add or adjust quantity to preview how staff select this item on mobile and desktop.
            </p>
            <FoodProductCard
              item={{
                id: itemModal.id || 'preview-item',
                name: itemModal.name.trim() || 'Untitled Item',
                description: itemModal.description.trim() || null,
                imageUrl: itemModal.imageUrl,
                imagePosition: itemModal.imagePosition,
                imageFit: itemModal.imageFit,
                categoryName: selectedCategoryObj?.name || 'Lounge Menu',
                itemType: itemModal.itemType,
                priceInr: safePreviewPrice,
                isActive: itemModal.isActive,
              }}
              quantity={previewCardQty}
              onAdd={() => setPreviewCardQty(1)}
              onIncrement={() => setPreviewCardQty((q) => Math.min(99, q + 1))}
              onDecrement={() => setPreviewCardQty((q) => Math.max(0, q - 1))}
              onRemove={() => setPreviewCardQty(0)}
            />
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="food-admin-page view-container" data-testid="food-menu-management-view">
      <header className="food-admin-header">
        <div className="food-admin-header-copy">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.2rem' }}>
            <button
              type="button"
              className="rd-hero-btn-glass"
              onClick={onBack}
              style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
            >
              <ArrowLeft size={14} />
              <span>Back to Settings</span>
            </button>
            {onOpenPos && (
              <button
                type="button"
                className="rd-hero-btn-glass"
                onClick={onOpenPos}
                style={{ minHeight: '40px', padding: '0.45rem 0.9rem' }}
              >
                <Receipt size={14} />
                <span>Open POS Bills</span>
              </button>
            )}
          </div>
          <span className="food-admin-kicker">DYNAMIC MENU &amp; ADD-ONS</span>
          <div className="food-admin-title-row">
            <UtensilsCrossed size={22} color="#FFF6EE" />
            <h1 className="food-admin-title">Food Menu &amp; Add-ons Manager</h1>
          </div>
          <p>
            Manage categories, regular food &amp; beverages, optional add-ons, prices, and display order across POS Bills, Session Food, and Advance Booking.
          </p>
        </div>

        <div className="food-admin-header-actions">
          {access?.authenticated && (
            <span className="rd-hero-status-pill" data-testid="firebase-account-status">
              <Check size={14} />
              <span>Synced Catalogue</span>
            </span>
          )}
          <button
            type="button"
            className="rd-hero-btn-glass"
            disabled={loading}
            onClick={() => void loadCatalog(false)}
          >
            <RefreshCw size={14} />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            className="rd-hero-btn-glass"
            disabled={!canEdit}
            onClick={openCreateCategoryModal}
          >
            <FolderPlus size={14} />
            <span>New Category</span>
          </button>
          <button
            type="button"
            className="rd-hero-btn-primary"
            disabled={!canEdit}
            onClick={() => openCreateItemModal('FOOD')}
          >
            <Plus size={15} />
            <span>Add Menu Item</span>
          </button>
        </div>
      </header>

      {loadError && (
        <div className="apple-error-banner" role="alert" style={{ justifyContent: 'space-between', marginBottom: 0 }}>
          <span>{loadError}</span>
          <button type="button" className="btn btn-secondary compact" onClick={() => void loadCatalog(false)}>
            <RefreshCw size={13} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {!previewData && !loading && !loadError && !canEdit && (
        <div className="pos-info-banner" role="status" data-testid="food-menu-readonly-banner" style={{ marginBottom: 0 }}>
          <span>
            Read-only counter view: Food menu categories, items, and prices can only be modified by Admin accounts.
          </span>
        </div>
      )}

      {actionStatus && (
        <div
          className={actionStatus.type === 'error' ? 'apple-error-banner' : 'pos-info-banner'}
          role={actionStatus.type === 'error' ? 'alert' : 'status'}
          style={{ justifyContent: 'space-between', marginBottom: 0 }}
        >
          <span>{actionStatus.text}</span>
          <button
            type="button"
            className="apple-close-btn"
            style={{ width: '28px', height: '28px' }}
            onClick={() => setActionStatus(null)}
            aria-label="Dismiss status message"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <section className="food-admin-kpi-grid" aria-label="Menu summary metrics">
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Active Categories</span>
          <strong className="food-admin-kpi-value">{activeCategories.length}</strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Food &amp; Drinks</span>
          <strong className="food-admin-kpi-value" style={{ color: '#A93800' }}>
            {activeFoodCount}
          </strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Extra Add-ons</span>
          <strong className="food-admin-kpi-value" style={{ color: '#006780' }}>
            {activeAddOnCount}
          </strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Archived Items</span>
          <strong className="food-admin-kpi-value" style={{ color: '#7B6359' }}>
            {archivedItemsCount}
          </strong>
        </div>
      </section>

      {/* Categories Panel */}
      <section className="food-admin-panel" aria-label="Categories manager">
        <div className="food-admin-panel-head">
          <div>
            <h2>Menu Categories</h2>
            <span style={{ fontSize: '0.78rem', color: 'var(--rd-ink-subtle)' }}>
              Controls category tab ordering across POS Bills, Session Food, and Advance Booking
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary compact"
            disabled={!canEdit}
            onClick={openCreateCategoryModal}
            style={{ minHeight: '40px' }}
          >
            <FolderPlus size={14} />
            <span>Add Category</span>
          </button>
        </div>

        <div className="food-admin-categories-grid">
          {visibleCategories.map((cat) => (
            <article
              key={cat.id}
              data-food-cat-id={cat.id}
              className={`food-admin-cat-card ${!cat.isActive ? 'is-archived' : ''}`}
            >
              <div className="food-admin-cat-top">
                <FoodCategoryIllustration categoryName={cat.name} size={44} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem' }}>
                    <strong style={{ fontSize: '0.96rem', color: 'var(--rd-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cat.name}
                    </strong>
                    <span className={`food-admin-type-badge ${!cat.isActive ? 'is-archived' : ''}`}>
                      {cat.isActive ? `#${cat.sortOrder}` : 'Archived'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--rd-ink-subtle)', marginTop: '0.2rem' }}>
                    {cat.activeItemCount ?? 0} active · {cat.totalItemCount ?? 0} total
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.38rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  aria-label={`Move category ${cat.name} up`}
                  disabled={!canEdit || Boolean(busyKey)}
                  onClick={() => void handleMoveCategory(cat, -1)}
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  aria-label={`Move category ${cat.name} down`}
                  disabled={!canEdit || Boolean(busyKey)}
                  onClick={() => void handleMoveCategory(cat, 1)}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  disabled={!canEdit || Boolean(busyKey)}
                  onClick={() => openEditCategoryModal(cat)}
                  style={{ flex: 1 }}
                >
                  <Edit3 size={13} />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  className="btn btn-secondary compact"
                  disabled={!canEdit || Boolean(busyKey)}
                  onClick={() => void handleCategoryArchiveClick(cat)}
                >
                  {cat.isActive ? <Archive size={13} /> : <ArchiveRestore size={13} />}
                  <span>{cat.isActive ? 'Archive' : 'Restore'}</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Food Items & Add-ons Panel */}
      <section className="food-admin-panel" aria-label="Menu items and add-ons manager">
        <div className="food-admin-panel-head">
          <div>
            <h2>Menu Items &amp; Add-ons ({visibleItems.length})</h2>
            <span style={{ fontSize: '0.78rem', color: 'var(--rd-ink-subtle)' }}>
              Price edits apply to future orders while past finalized bills preserve their exact snapshot
            </span>
          </div>
          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary compact"
              disabled={!canEdit}
              onClick={() => openCreateItemModal('ADD_ON')}
              style={{ minHeight: '40px' }}
            >
              <Plus size={14} />
              <span>New Add-on</span>
            </button>
            <button
              type="button"
              className="btn btn-primary compact"
              disabled={!canEdit}
              onClick={() => openCreateItemModal('FOOD')}
              style={{ minHeight: '40px' }}
            >
              <Plus size={14} />
              <span>New Food Item</span>
            </button>
          </div>
        </div>

        <div className="food-admin-filter-row">
          <div className="food-admin-search-wrap">
            <Search size={15} className="food-admin-search-icon" />
            <input
              type="search"
              className="apple-input food-admin-search-input"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Search food, drinks, add-ons, or categories…"
              aria-label="Search menu items"
            />
          </div>

          <select
            className="filter-select"
            value={itemCategoryFilter}
            onChange={(e) => setItemCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            style={{ minHeight: '44px' }}
          >
            <option value="ALL">All Categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}{!cat.isActive ? ' (Archived)' : ''}
              </option>
            ))}
          </select>

          <select
            className="filter-select"
            value={itemTypeFilter}
            onChange={(e) => setItemTypeFilter(e.target.value as 'ALL' | PosFoodItemType)}
            aria-label="Filter by item type"
            style={{ minHeight: '44px' }}
          >
            <option value="ALL">All Types</option>
            <option value="FOOD">Food &amp; Beverages</option>
            <option value="ADD_ON">Extra Add-ons</option>
          </select>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', fontWeight: 700, color: 'var(--rd-ink-muted)', cursor: 'pointer', minHeight: '44px', padding: '0 0.25rem' }}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>Show Archived</span>
          </label>
        </div>

        {visibleItems.length === 0 ? (
          <div className="rd-empty-illustrated">
            <EmptyStateIllustration variant="food" />
            <h3>No matching menu items</h3>
            <p>Adjust your search filters or add a new snack, drink, or extra add-on to the catalogue.</p>
            {canEdit && (
              <button
                type="button"
                className="btn btn-primary compact"
                onClick={() => openCreateItemModal('FOOD')}
              >
                <Plus size={14} />
                <span>Add Menu Item</span>
              </button>
            )}
          </div>
        ) : (
          <div className="food-admin-items-list food-admin-ref1-grid">
            {visibleItems.map((item) => {
              const isArchived = item.isActive === false || item.categoryIsActive === false;
              const hasRealStock =
                typeof item.stockQuantity === 'number' && Number.isFinite(item.stockQuantity) && item.stockQuantity >= 0;
              const isLowStock = hasRealStock && item.stockQuantity! > 0 && item.stockQuantity! <= 10;
              const statusText = isArchived
                ? 'Archived'
                : hasRealStock
                  ? item.stockQuantity === 0
                    ? 'Out of Stock'
                    : isLowStock
                      ? `Low Stock : ${item.stockQuantity}`
                      : `In Stock : ${item.stockQuantity}`
                  : item.priceInr !== null
                    ? 'Available'
                    : 'Unpriced';
              const statusTone = isArchived
                ? 'is-archived'
                : hasRealStock
                  ? item.stockQuantity === 0
                    ? 'is-archived'
                    : isLowStock
                      ? 'is-low'
                      : 'is-ok'
                  : item.priceInr !== null
                    ? 'is-ok'
                    : 'is-low';

              return (
                <article
                  key={item.id}
                  data-food-admin-item-id={item.id}
                  className={`food-admin-ref1-card ${isArchived ? 'is-archived' : ''}`}
                >
                  <div className="food-admin-ref1-media">
                    <FoodProductThumbnail
                      imageUrl={item.imageUrl}
                      imagePosition={item.imagePosition}
                      imageFit={item.imageFit}
                      categoryName={item.categoryName || item.categoryLabel}
                      itemName={item.name}
                      itemType={item.itemType}
                      alt={item.name}
                      size="lg"
                      className="food-admin-ref1-thumb"
                    />
                    <span className="rd-food-veg-mark" title="Vegetarian" aria-hidden="true">
                      <span className="rd-food-veg-dot" />
                    </span>
                  </div>

                  <div className="food-admin-ref1-body">
                    <div className="food-admin-ref1-head">
                      <div className="food-admin-ref1-title-block">
                        <h3 className="food-admin-ref1-title">{item.name}</h3>
                        <p className="food-admin-ref1-desc">
                          {item.description?.trim()
                            ? item.description.trim()
                            : `${item.categoryName || item.categoryLabel}${item.itemType === 'ADD_ON' ? ' · Optional add-on' : ' · Lounge menu item'}`}
                        </p>
                      </div>
                      <span className={`food-admin-ref1-status ${statusTone}`}>
                        {statusText}
                      </span>
                    </div>

                    <div className="food-admin-ref1-meta-line">
                      <span>{item.categoryName || item.categoryLabel}</span>
                      <span>·</span>
                      <span>{item.itemType === 'ADD_ON' ? 'Add-on' : 'Food'}</span>
                      <span>·</span>
                      <span>#{item.sortOrder}</span>
                      {item.imageUrl && (
                        <>
                          <span>·</span>
                          <span className="food-admin-ref1-photo-flag">Photo uploaded</span>
                        </>
                      )}
                    </div>

                    <div className="food-admin-ref1-footer">
                      <strong className={`food-admin-ref1-price tabular-nums ${item.priceInr === null ? 'is-null' : ''}`}>
                        {item.priceInr !== null ? `₹${item.priceInr}` : 'Price not set'}
                      </strong>

                      <div className="food-admin-ref1-actions">
                        <button
                          type="button"
                          className="food-admin-ref1-icon-btn"
                          aria-label={`Move ${item.name} earlier`}
                          title="Move earlier"
                          disabled={!canEdit || Boolean(busyKey)}
                          onClick={() => void handleMoveItemSort(item, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="food-admin-ref1-icon-btn"
                          aria-label={`Move ${item.name} later`}
                          title="Move later"
                          disabled={!canEdit || Boolean(busyKey)}
                          onClick={() => void handleMoveItemSort(item, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          className="food-admin-ref1-icon-btn"
                          aria-label={`${item.isActive === false ? 'Restore' : 'Archive'} ${item.name}`}
                          title={item.isActive === false ? 'Restore item' : 'Archive item'}
                          disabled={!canEdit || Boolean(busyKey)}
                          onClick={() => void handleArchiveOrRestoreItem(item)}
                        >
                          {item.isActive === false ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                        </button>
                        <button
                          type="button"
                          className="food-admin-ref1-edit-circle"
                          aria-label={`Edit ${item.name}`}
                          title={`Edit ${item.name}`}
                          disabled={!canEdit || Boolean(busyKey)}
                          onClick={() => openEditItemModal(item)}
                        >
                          <Edit3 size={16} strokeWidth={2.2} />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Safe Category Archive Confirmation Dialog */}
      {archiveCategoryDialog && createPortal(
        <div className="apple-sheet-backdrop" onClick={() => !busyKey && setArchiveCategoryDialog(null)}>
          <div className="apple-sheet" style={{ maxWidth: '480px' }} onClick={(e) => e.stopPropagation()}>
            <div className="apple-sheet-header">
              <div>
                <span className="apple-sheet-eyebrow">SAFE CATEGORY ARCHIVE</span>
                <h2 className="apple-sheet-title">Archive “{archiveCategoryDialog.category.name}”</h2>
              </div>
              <button type="button" className="apple-close-btn" onClick={() => !busyKey && setArchiveCategoryDialog(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="apple-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--rd-ink-muted)' }}>
                This category currently has <strong>{archiveCategoryDialog.activeItemCount} active item(s)</strong>. Choose whether to reassign those items to another active category or archive them together. Past bills remain untouched.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {activeCategories.filter((c) => c.id !== archiveCategoryDialog.category.id).length > 0 && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.82rem', color: 'var(--rd-ink)' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <input
                        type="radio"
                        checked={archiveCategoryDialog.actionMode === 'reassign'}
                        onChange={() => setArchiveCategoryDialog({ ...archiveCategoryDialog, actionMode: 'reassign' })}
                      />
                      <strong>Reassign active items to another active category</strong>
                    </span>
                    {archiveCategoryDialog.actionMode === 'reassign' && (
                      <select
                        className="filter-select"
                        value={archiveCategoryDialog.reassignToCategoryId}
                        onChange={(e) => setArchiveCategoryDialog({ ...archiveCategoryDialog, reassignToCategoryId: e.target.value })}
                      >
                        {activeCategories
                          .filter((c) => c.id !== archiveCategoryDialog.category.id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                      </select>
                    )}
                  </label>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', color: 'var(--rd-ink)' }}>
                  <input
                    type="radio"
                    checked={archiveCategoryDialog.actionMode === 'archive_all'}
                    onChange={() => setArchiveCategoryDialog({ ...archiveCategoryDialog, actionMode: 'archive_all' })}
                  />
                  <strong>Archive category AND all {archiveCategoryDialog.activeItemCount} active item(s) inside it</strong>
                </label>
              </div>

              <div className="apple-sheet-actions">
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setArchiveCategoryDialog(null)} disabled={Boolean(busyKey)}>
                  Cancel
                </button>
                <button type="button" className="btn btn-danger" style={{ flex: 2 }} onClick={() => void handleConfirmArchiveCategoryDialog()} disabled={Boolean(busyKey)}>
                  {busyKey ? 'Archiving…' : 'Confirm Archive'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
