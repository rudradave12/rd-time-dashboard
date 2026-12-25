import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CAPABILITIES_EVALUATION,
  evaluateHealthCapabilitiesPayload,
  resolvePosWalletSplitCapability,
} from './capabilitiesService.ts';
import {
  createFoodMenuAdminApi,
  FoodMenuAdminApiError,
  normalizeFoodMenuAccess,
  normalizeFoodMenuCatalogResponse,
} from './foodMenuAdminApi.ts';
import { createPosApi, PosApiError } from './posApi.ts';
import { createInMemoryPosOfflineStore } from './posOfflineStore.ts';

test('capabilitiesService fails closed when backend health is absent or disables wallet split', () => {
  assert.equal(DEFAULT_CAPABILITIES_EVALUATION.walletSplitSupported, false);
  assert.equal(evaluateHealthCapabilitiesPayload(null).walletSplitSupported, false);
  assert.equal(evaluateHealthCapabilitiesPayload({}).walletSplitSupported, false);
  assert.equal(
    evaluateHealthCapabilitiesPayload({
      status: 'ok',
      capabilities: { walletSplitSupported: false, deviceSessionsPersistent: true },
    }).walletSplitSupported,
    false,
  );
  assert.equal(
    evaluateHealthCapabilitiesPayload({
      status: 'ok',
      capabilities: { walletSplitSupported: true, deviceSessionsPersistent: true },
    }).walletSplitSupported,
    true,
  );

  // Never infer wallet settlement from anything except explicit capability or prototype preview opt-in
  assert.equal(resolvePosWalletSplitCapability({}), false);
  assert.equal(
    resolvePosWalletSplitCapability({
      backendCapabilities: {
        walletSplitSupported: false,
        deviceSessionsPersistent: true,
        firebaseAdminRevocationConfigured: true,
        source: 'BACKEND_HEALTH',
      },
      allowPrototypeWalletSplit: false,
    }),
    false,
  );
  assert.equal(
    resolvePosWalletSplitCapability({
      backendCapabilities: {
        walletSplitSupported: true,
        deviceSessionsPersistent: true,
        firebaseAdminRevocationConfigured: true,
        source: 'BACKEND_HEALTH',
      },
    }),
    true,
  );
  assert.equal(resolvePosWalletSplitCapability({ allowPrototypeWalletSplit: true }), true);
});

test('normalizeFoodMenuAccess and normalizeFoodMenuCatalogResponse enforce fail-closed RBAC', () => {
  // Missing canManageMenu must fail closed even if authenticated === true
  const missingFlagAccess = normalizeFoodMenuAccess({
    uid: 'WzebEkJzcSWHjTqi1nk48Q7uPN02',
    authenticated: true,
  });
  assert.equal(missingFlagAccess.canManageMenu, false);
  assert.equal(missingFlagAccess.canManageAdmins, false);
  assert.equal(missingFlagAccess.role, null);

  // Staff access from backend remains strictly read-only
  const staffCatalog = normalizeFoodMenuCatalogResponse({
    catalogVersion: 'v-staff',
    access: {
      uid: 'WzebEkJzcSWHjTqi1nk48Q7uPN02',
      authenticated: true,
      role: 'staff',
      canManageMenu: false,
      canManageAdmins: false,
    },
    categories: [],
    items: [],
    canEdit: true, // even if caller payload tries to flip canEdit, access.canManageMenu=false fails closed
  });
  assert.equal(staffCatalog.access.role, 'staff');
  assert.equal(staffCatalog.access.canManageMenu, false);
  assert.equal(staffCatalog.canEdit, false);

  // Omitting canManageAdmins on an admin payload must still fail closed to false
  const adminDefaultFalse = normalizeFoodMenuAccess({
    uid: '2fLjhPl6w4fFrma1g5pSIH3xepD3',
    authenticated: true,
    role: 'admin',
    canManageMenu: true,
  });
  assert.equal(adminDefaultFalse.canManageMenu, true);
  assert.equal(adminDefaultFalse.canManageAdmins, false);

  // Admin access allows editing cleanly
  const adminCatalog = normalizeFoodMenuCatalogResponse({
    catalogVersion: 'v-admin',
    access: {
      uid: '2fLjhPl6w4fFrma1g5pSIH3xepD3',
      authenticated: true,
      role: 'admin',
      canManageMenu: true,
      canManageAdmins: true,
    },
    categories: [],
    items: [],
    canEdit: true,
  });
  assert.equal(adminCatalog.access.role, 'admin');
  assert.equal(adminCatalog.access.canManageAdmins, true);
  assert.equal(adminCatalog.canEdit, true);
});

test('foodMenuAdminApi classifies 42501 admin trigger rejection and 42883 missing RPC accurately', async () => {
  const api = createFoodMenuAdminApi({
    getAuthToken: async () => 'valid-firebase-token',
    isOnline: () => true,
    invokeRpc: async (fnName) => {
      if (fnName === 'rd_food_menu_save_category') {
        return {
          data: null,
          error: { code: '42501', message: 'Only RD admin accounts can modify food menu items.' },
        };
      }
      return {
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function public.rd_get_food_menu_access' },
      };
    },
  });

  await assert.rejects(
    () => api.saveFoodCategory({ name: 'Test Drinks', sortOrder: 1 }),
    (err: unknown) => err instanceof FoodMenuAdminApiError && err.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => api.fetchFoodMenuAccess(),
    (err: unknown) => err instanceof FoodMenuAdminApiError && err.code === 'MIGRATION_NOT_APPLIED',
  );
});

test('posApi classifies missing wallet-split RPC, admin denial, and session superseded errors', async () => {
  const makeApi = (errorCode: string, message: string, status?: number) =>
    createPosApi({
      getAuthToken: async () => 'valid-firebase-token',
      isOnline: () => true,
      storage: createInMemoryPosOfflineStore(),
      invokeRpc: async () => ({
        data: null,
        error: { code: errorCode, message, status },
      }),
    });

  await assert.rejects(
    () => makeApi('PGRST202', 'Could not find the function public.rd_pos_create_bill_with_wallet').fetchPosBills(),
    (err: unknown) => err instanceof PosApiError && err.code === 'MIGRATION_NOT_APPLIED',
  );
  await assert.rejects(
    () => makeApi('42501', 'Only RD admin accounts can access POS financials.').fetchPosFinancials(),
    (err: unknown) => err instanceof PosApiError && err.code === 'FORBIDDEN',
  );
  await assert.rejects(
    () => makeApi('SESSION_SUPERSEDED', 'Your account was signed in on another device.', 409).fetchPosBills(),
    (err: unknown) => err instanceof PosApiError && err.code === 'SESSION_SUPERSEDED',
  );
  await assert.rejects(
    () =>
      makeApi('23514', 'Insufficient wallet balance for bill settlement.').deletePosBill({
        billId: 'bill-1',
        deletionReason: 'Void test',
        acknowledged: true,
      }),
    (err: unknown) => err instanceof PosApiError && err.code === 'PAYMENT_SETTLEMENT_FAILED',
  );
});
