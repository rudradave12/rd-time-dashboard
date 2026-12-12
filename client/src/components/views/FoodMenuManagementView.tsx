import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Edit3,
  FolderPlus,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  FoodMenuCatalogResponse,
  FoodMenuRole,
  PosFoodCategoryRecord,
  PosFoodItem,
  PosFoodItemType,
} from '@rd-dashboard/shared';
import {
  archiveFoodCategory,
  archiveFoodItem,
  fetchFoodMenuCatalog,
  saveFoodCategory,
  saveFoodItem,
  upsertFoodMenuAdmin,
} from '../../services/foodMenuAdminApi.ts';
import { subscribeBookingFoodCatalogChanges } from '../../services/api.ts';
import '../../styles/food-menu-admin.css';

export interface FoodMenuManagementViewProps {
  readonly onBack: () => void;
  readonly onOpenPos?: () => void;
}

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
  readonly categoryId: string;
  readonly itemType: PosFoodItemType;
  readonly priceStr: string;
  readonly sortOrderStr: string;
  readonly isActive: boolean;
}

export function FoodMenuManagementView({
  onBack,
  onOpenPos,
}: FoodMenuManagementViewProps) {
  const [catalogData, setCatalogData] = useState<FoodMenuCatalogResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState<boolean>(false);

  const [itemSearch, setItemSearch] = useState<string>('');
  const [itemCategoryFilter, setItemCategoryFilter] = useState<string>('ALL');
  const [itemTypeFilter, setItemTypeFilter] = useState<'ALL' | PosFoodItemType>('ALL');
  const [showArchived, setShowArchived] = useState<boolean>(true);

  const [categoryModal, setCategoryModal] = useState<CategoryModalState | null>(null);
  const [archiveCategoryDialog, setArchiveCategoryDialog] = useState<ArchiveCategoryDialogState | null>(null);
  const [itemModal, setItemModal] = useState<ItemModalState | null>(null);

  const [newAdminUid, setNewAdminUid] = useState<string>('');
  const [newAdminRole, setNewAdminRole] = useState<Exclude<FoodMenuRole, 'STAFF'>>('ADMIN');

  const loadCatalog = useCallback(async (silent = false) => {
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
  }, []);

  useEffect(() => {
    void loadCatalog(false);
    return subscribeBookingFoodCatalogChanges(() => {
      void loadCatalog(true);
    });
  }, [loadCatalog]);

  const access = catalogData?.access ?? null;
  const canEdit = Boolean(catalogData?.canEdit);
  const canManageAdmins = Boolean(access?.canManageAdmins);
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

  const ownerSqlBootstrap = access?.uid
    ? `INSERT INTO public.rd_food_menu_admins (firebase_uid, role, is_active)\nVALUES ('${access.uid}', 'OWNER', true)\nON CONFLICT (firebase_uid) DO UPDATE SET role = 'OWNER', is_active = true;`
    : '';

  const copyBootstrapSql = async () => {
    if (!ownerSqlBootstrap) return;
    try {
      await navigator.clipboard.writeText(ownerSqlBootstrap);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      setActionStatus({ type: 'error', text: 'Clipboard copy failed. Copy the SQL snippet manually.' });
    }
  };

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
      const updated = await saveFoodCategory({
        id: categoryModal.id,
        name: categoryModal.name,
        sortOrder,
        isActive: categoryModal.isActive,
      });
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
      if (swapTarget && swapTarget.isActive === cat.isActive) {
        await saveFoodCategory({
          id: swapTarget.id,
          name: swapTarget.name,
          sortOrder: cat.sortOrder,
          isActive: swapTarget.isActive,
        });
        updated = await saveFoodCategory({
          id: cat.id,
          name: cat.name,
          sortOrder: targetSort,
          isActive: cat.isActive,
        });
      } else {
        updated = await saveFoodCategory({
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
    if (!cat.isActive) {
      setBusyKey(`cat-restore-${cat.id}`);
      setActionStatus(null);
      try {
        const updated = await archiveFoodCategory({ id: cat.id, restore: true });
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
      const updated = await archiveFoodCategory({ id: cat.id, restore: false });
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
      const updated = await archiveFoodCategory({
        id: archiveCategoryDialog.category.id,
        restore: false,
        ...(archiveCategoryDialog.actionMode === 'reassign'
          ? { reassignToCategoryId: archiveCategoryDialog.reassignToCategoryId }
          : { archiveItemsToo: true }),
      });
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
    setItemModal({
      mode: 'create',
      name: '',
      categoryId: defaultCatId,
      itemType: defaultType,
      priceStr: '',
      sortOrderStr: String(nextSort),
      isActive: true,
    });
  };

  const openEditItemModal = (item: PosFoodItem) => {
    setItemModal({
      mode: 'edit',
      id: item.id,
      name: item.name,
      categoryId: item.categoryId || item.category,
      itemType: item.itemType,
      priceStr: item.priceInr !== null && item.priceInr > 0 ? String(item.priceInr) : '',
      sortOrderStr: String(item.sortOrder),
      isActive: item.isActive !== false,
    });
  };

  const handleSaveItemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemModal || busyKey) return;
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
      const updated = await saveFoodItem({
        id: itemModal.id,
        name: itemModal.name,
        categoryId: itemModal.categoryId,
        itemType: itemModal.itemType,
        priceInr: parsedPrice,
        sortOrder,
        isActive: itemModal.isActive,
      });
      setCatalogData(updated);
      setItemModal(null);
      setActionStatus({
        type: 'success',
        text: `Saved "${itemModal.name.trim()}" (₹${parsedPrice ?? 'Unconfigured'}). New orders now use the updated menu.`,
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
      const updated = await archiveFoodItem({ id: item.id, restore });
      setCatalogData(updated);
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
      const updated = await saveFoodItem({
        id: item.id,
        name: item.name,
        categoryId: item.categoryId || item.category,
        itemType: item.itemType,
        priceInr: item.priceInr,
        sortOrder: Math.max(0, item.sortOrder + delta),
        isActive: item.isActive !== false,
      });
      setCatalogData(updated);
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update item display order.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpsertAdmin = async (
    uid: string,
    role: Exclude<FoodMenuRole, 'STAFF'>,
    isActive: boolean,
  ) => {
    if (!canManageAdmins || busyKey) return;
    setBusyKey(`admin-${uid || 'new'}`);
    setActionStatus(null);
    try {
      const updatedAccess = await upsertFoodMenuAdmin({
        firebaseUid: uid,
        role,
        isActive,
      });
      setCatalogData((prev) =>
        prev
          ? {
              ...prev,
              access: updatedAccess,
              canEdit: updatedAccess.canManageMenu,
            }
          : prev,
      );
      setNewAdminUid('');
      setActionStatus({
        type: 'success',
        text: isActive
          ? `Granted ${role} menu management access to UID ${uid}.`
          : `Revoked active menu management access for UID ${uid}.`,
      });
    } catch (err) {
      setActionStatus({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update admin access.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="food-admin-page view-container" data-testid="food-menu-management-view">
      <header className="food-admin-header">
        <div className="food-admin-header-copy">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary compact"
              onClick={onBack}
            >
              <ArrowLeft size={14} />
              <span>Back to Settings</span>
            </button>
            {onOpenPos && (
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={onOpenPos}
              >
                <Receipt size={14} />
                <span>Open POS Bills</span>
              </button>
            )}
          </div>
          <span className="food-admin-kicker">DYNAMIC MENU &amp; ADD-ONS GOVERNANCE</span>
          <div className="food-admin-title-row">
            <UtensilsCrossed size={20} color="var(--accent-cyan)" />
            <h1 className="food-admin-title">Food Menu &amp; Add-ons Manager</h1>
          </div>
          <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Manage categories, regular items, optional add-ons, prices, and display order across POS Bills, Session Food, and Advance Booking.
          </p>
        </div>

        <div className="food-admin-header-actions">
          {access && (
            <span className={`food-admin-role-pill ${canEdit ? '' : 'is-readonly'}`}>
              {canEdit ? <ShieldCheck size={14} color="var(--accent-emerald)" /> : <Lock size={14} />}
              <span>Role: {access.role}</span>
            </span>
          )}
          <button
            type="button"
            className="btn btn-secondary compact"
            disabled={loading}
            onClick={() => void loadCatalog(false)}
          >
            <RefreshCw size={14} />
            <span>{loading ? 'Refreshing...' : 'Refresh Catalogue'}</span>
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={openCreateCategoryModal}
              >
                <FolderPlus size={14} />
                <span>New Category</span>
              </button>
              <button
                type="button"
                className="btn btn-primary compact"
                onClick={() => openCreateItemModal('FOOD')}
              >
                <Plus size={14} />
                <span>Add Menu Item</span>
              </button>
            </>
          )}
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
            style={{ width: '24px', height: '24px' }}
            onClick={() => setActionStatus(null)}
            aria-label="Dismiss status message"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {access && !canEdit && (
        <section className="food-admin-guard-card" role="note" aria-label="Read-only menu access notice">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, color: 'var(--text-primary)' }}>
            <ShieldAlert size={18} color="var(--accent-cyan)" />
            <span>
              {access.provisionedAdminCount === 0
                ? 'Owner Authorization Required (No Admin Provisioned Yet)'
                : 'Read-Only Mode (Staff Account)'}
            </span>
          </div>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Menu modifications are strictly restricted on the server via <code>public.rd_food_menu_admins</code>. Your signed-in Firebase UID is{' '}
            <code>{access.uid || 'unknown'}</code>.
          </p>
          {access.provisionedAdminCount === 0 ? (
            <>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                To avoid granting staff automatic admin privileges, RD Dashboard does not auto-promote any user. If this is the shop Owner account, run this one-time SQL command in Supabase SQL Editor and click Refresh Catalogue:
              </p>
              <pre className="food-admin-sql-pre">{ownerSqlBootstrap}</pre>
              <div>
                <button type="button" className="btn btn-secondary compact" onClick={() => void copyBootstrapSql()}>
                  {copiedSql ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedSql ? 'SQL Copied' : 'Copy Owner Activation SQL'}</span>
                </button>
              </div>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Ask the shop Owner to grant your UID <code>{access.uid}</code> ADMIN access in the Admin Access panel below.
            </p>
          )}
        </section>
      )}

      <section className="food-admin-kpi-grid" aria-label="Menu summary metrics">
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Active Categories</span>
          <strong className="food-admin-kpi-value">{activeCategories.length}</strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Active Food Items</span>
          <strong className="food-admin-kpi-value" style={{ color: 'var(--accent-cyan)' }}>
            {activeFoodCount}
          </strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Active Extra Add-ons</span>
          <strong className="food-admin-kpi-value" style={{ color: 'var(--accent-emerald)' }}>
            {activeAddOnCount}
          </strong>
        </div>
        <div className="food-admin-kpi-card">
          <span className="food-admin-kpi-label">Archived / Inactive</span>
          <strong className="food-admin-kpi-value" style={{ color: 'var(--text-muted)' }}>
            {archivedItemsCount}
          </strong>
        </div>
      </section>

      {/* Categories Panel */}
      <section className="food-admin-panel" aria-label="Categories manager">
        <div className="food-admin-panel-head">
          <div>
            <h2>1. Dynamic Food Categories</h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              Ordered across POS, Session Food, and Advance Booking tabs by Sort Order
            </span>
          </div>
          {canEdit && (
            <button type="button" className="btn btn-secondary compact" onClick={openCreateCategoryModal}>
              <FolderPlus size={14} />
              <span>Add Category</span>
            </button>
          )}
        </div>

        <div className="food-admin-categories-grid">
          {visibleCategories.map((cat) => (
            <article
              key={cat.id}
              data-food-cat-id={cat.id}
              className={`food-admin-cat-card ${!cat.isActive ? 'is-archived' : ''}`}
            >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.45rem' }}>
                  <strong style={{ fontSize: '0.94rem', color: 'var(--text-primary)' }}>{cat.name}</strong>
                  <span className={`food-admin-type-badge ${!cat.isActive ? 'is-archived' : ''}`}>
                    {cat.isActive ? `Order #${cat.sortOrder}` : 'Archived'}
                  </span>
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                  {cat.activeItemCount ?? 0} active · {cat.totalItemCount ?? 0} total item(s) · <code>{cat.id}</code>
                </div>
              </div>

              {canEdit && (
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    aria-label={`Move category ${cat.name} up`}
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleMoveCategory(cat, -1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    aria-label={`Move category ${cat.name} down`}
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleMoveCategory(cat, 1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    disabled={Boolean(busyKey)}
                    onClick={() => openEditCategoryModal(cat)}
                  >
                    <Edit3 size={13} />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleCategoryArchiveClick(cat)}
                  >
                    {cat.isActive ? <Archive size={13} /> : <ArchiveRestore size={13} />}
                    <span>{cat.isActive ? 'Archive' : 'Restore'}</span>
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      </section>

      {/* Food Items & Add-ons Panel */}
      <section className="food-admin-panel" aria-label="Menu items and add-ons manager">
        <div className="food-admin-panel-head">
          <div>
            <h2>2. Food Items &amp; Extra Add-ons ({visibleItems.length})</h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
              Price changes apply to future orders only; finalized bills keep immutable snapshots
            </span>
          </div>
          {canEdit && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary compact"
                onClick={() => openCreateItemModal('ADD_ON')}
              >
                <Plus size={14} />
                <span>New Add-on</span>
              </button>
              <button
                type="button"
                className="btn btn-primary compact"
                onClick={() => openCreateItemModal('FOOD')}
              >
                <Plus size={14} />
                <span>New Food Item</span>
              </button>
            </div>
          )}
        </div>

        <div className="food-admin-filter-row">
          <div className="food-admin-search-wrap">
            <Search size={14} className="food-admin-search-icon" />
            <input
              type="search"
              className="apple-input food-admin-search-input"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Search items, add-ons, or categories..."
              aria-label="Search menu items"
            />
          </div>

          <select
            className="filter-select"
            value={itemCategoryFilter}
            onChange={(e) => setItemCategoryFilter(e.target.value)}
            aria-label="Filter by category"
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
          >
            <option value="ALL">All Types</option>
            <option value="FOOD">Food Items (FOOD)</option>
            <option value="ADD_ON">Extra Add-ons (ADD_ON)</option>
          </select>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>Show Archived</span>
          </label>
        </div>

        <div className="food-admin-items-list">
          {visibleItems.map((item) => {
            const isArchived = item.isActive === false || item.categoryIsActive === false;
            return (
              <article
                key={item.id}
                data-food-admin-item-id={item.id}
                className={`food-admin-item-row ${isArchived ? 'is-archived' : ''}`}
              >
                <div className="food-admin-item-main">
                  <div className="food-admin-item-title">
                    <span>{item.name}</span>
                    <span className={`food-admin-type-badge ${item.itemType === 'ADD_ON' ? 'is-addon' : ''}`}>
                      {item.itemType === 'ADD_ON' ? 'Add-on' : 'Food'}
                    </span>
                    {isArchived && <span className="food-admin-type-badge is-archived">Archived</span>}
                  </div>
                  <div className="food-admin-item-meta">
                    <span>{item.categoryName || item.categoryLabel}</span>
                    <span>·</span>
                    <span>Order #{item.sortOrder}</span>
                    <span>·</span>
                    <code>{item.id}</code>
                  </div>
                </div>

                <div className="food-admin-item-right">
                  <span className={`food-admin-price-chip ${item.priceInr === null ? 'is-null' : ''}`}>
                    {item.priceInr !== null ? `₹${item.priceInr}` : 'Unpriced'}
                  </span>

                  {canEdit && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        aria-label={`Move ${item.name} earlier`}
                        disabled={Boolean(busyKey)}
                        onClick={() => void handleMoveItemSort(item, -1)}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        aria-label={`Move ${item.name} later`}
                        disabled={Boolean(busyKey)}
                        onClick={() => void handleMoveItemSort(item, 1)}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        disabled={Boolean(busyKey)}
                        onClick={() => openEditItemModal(item)}
                      >
                        <Edit3 size={13} />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary compact"
                        disabled={Boolean(busyKey)}
                        onClick={() => void handleArchiveOrRestoreItem(item)}
                      >
                        {item.isActive === false ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                        <span>{item.isActive === false ? 'Restore' : 'Archive'}</span>
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* OWNER-only Admin Provisioning Panel */}
      {canManageAdmins && access && (
        <section className="food-admin-panel" aria-label="Owner admin access management">
          <div className="food-admin-panel-head">
            <div>
              <h2>3. Menu Admin Access (Owner Only)</h2>
              <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                Grant or revoke ADMIN menu-editing privileges by Firebase User UID
              </span>
            </div>
          </div>

          <div className="food-admin-filter-row">
            <input
              type="text"
              className="apple-input"
              style={{ flex: '1 1 260px' }}
              value={newAdminUid}
              onChange={(e) => setNewAdminUid(e.target.value)}
              placeholder="Paste staff Firebase UID..."
              aria-label="Firebase UID to grant menu admin access"
            />
            <select
              className="filter-select"
              value={newAdminRole}
              onChange={(e) => setNewAdminRole(e.target.value as Exclude<FoodMenuRole, 'STAFF'>)}
              aria-label="Admin role"
            >
              <option value="ADMIN">ADMIN</option>
              <option value="OWNER">OWNER</option>
            </select>
            <button
              type="button"
              className="btn btn-primary compact"
              disabled={!newAdminUid.trim() || Boolean(busyKey)}
              onClick={() => void handleUpsertAdmin(newAdminUid.trim(), newAdminRole, true)}
            >
              <UserCheck size={14} />
              <span>Grant Access</span>
            </button>
          </div>

          <div className="food-admin-items-list">
            {access.admins.map((admin) => (
              <div key={admin.firebaseUid} className="food-admin-item-row">
                <div className="food-admin-item-main">
                  <div className="food-admin-item-title">
                    <code>{admin.firebaseUid}</code>
                    <span className="food-admin-type-badge is-addon">{admin.role}</span>
                    {!admin.isActive && <span className="food-admin-type-badge is-archived">Disabled</span>}
                  </div>
                </div>
                <div className="food-admin-item-right">
                  <button
                    type="button"
                    className="btn btn-secondary compact"
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleUpsertAdmin(admin.firebaseUid, admin.role, !admin.isActive)}
                  >
                    {admin.isActive ? 'Disable' : 'Reactivate'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Category Create/Edit Modal */}
      {categoryModal && createPortal(
        <div className="apple-sheet-backdrop" onClick={() => !busyKey && setCategoryModal(null)}>
          <div className="apple-sheet" style={{ maxWidth: '460px' }} onClick={(e) => e.stopPropagation()}>
            <div className="apple-sheet-header">
              <div>
                <span className="apple-sheet-eyebrow">FOOD CATEGORY</span>
                <h2 className="apple-sheet-title">
                  {categoryModal.mode === 'create' ? 'Create Food Category' : 'Edit Food Category'}
                </h2>
              </div>
              <button type="button" className="apple-close-btn" onClick={() => !busyKey && setCategoryModal(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveCategorySubmit} className="apple-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Category Name</span>
                <input
                  type="text"
                  className="apple-input"
                  required
                  maxLength={80}
                  value={categoryModal.name}
                  onChange={(e) => setCategoryModal({ ...categoryModal, name: e.target.value })}
                  placeholder="e.g., Sandwiches"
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
                />
              </label>

              <div className="apple-sheet-actions">
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setCategoryModal(null)} disabled={Boolean(busyKey)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-action-primary" style={{ flex: 2 }} disabled={Boolean(busyKey)}>
                  {busyKey === 'save-category' ? 'Saving...' : 'Save Category'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      {/* Archive Category Safely Modal */}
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
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                This category currently has <strong>{archiveCategoryDialog.activeItemCount} active item(s)</strong>. Choose whether to reassign those items to another active category or archive them together. Past bills remain untouched.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {activeCategories.filter((c) => c.id !== archiveCategoryDialog.category.id).length > 0 && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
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

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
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
                  {busyKey ? 'Archiving...' : 'Confirm Archive'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Item / Add-on Create/Edit Modal */}
      {itemModal && createPortal(
        <div className="apple-sheet-backdrop" onClick={() => !busyKey && setItemModal(null)}>
          <div className="apple-sheet" style={{ maxWidth: '500px' }} onClick={(e) => e.stopPropagation()}>
            <div className="apple-sheet-header">
              <div>
                <span className="apple-sheet-eyebrow">FOOD / ADD-ON ITEM</span>
                <h2 className="apple-sheet-title">
                  {itemModal.mode === 'create' ? 'Create Menu Item' : 'Edit Menu Item'}
                </h2>
              </div>
              <button type="button" className="apple-close-btn" onClick={() => !busyKey && setItemModal(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSaveItemSubmit} className="apple-sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <label className="booking-field-group" style={{ marginBottom: 0 }}>
                <span className="booking-field-label">Item Name</span>
                <input
                  type="text"
                  className="apple-input"
                  required
                  maxLength={100}
                  value={itemModal.name}
                  onChange={(e) => setItemModal({ ...itemModal, name: e.target.value })}
                  placeholder="e.g., Paneer Cheese Toast or Butter"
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
                  >
                    <option value="FOOD">Regular Food / Drink (FOOD)</option>
                    <option value="ADD_ON">Optional Extra Add-on (ADD_ON)</option>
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
                  />
                </label>
              </div>

              <div className="apple-sheet-actions">
                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setItemModal(null)} disabled={Boolean(busyKey)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-action-primary" style={{ flex: 2 }} disabled={Boolean(busyKey)}>
                  {busyKey === 'save-item' ? 'Saving...' : 'Save Item'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
