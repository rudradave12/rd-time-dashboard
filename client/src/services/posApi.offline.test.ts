import test from 'node:test';
import assert from 'node:assert/strict';
import { POS_PRICING_RULES, POS_SETUPS, type PosPricingMatrixResponse } from '@rd-dashboard/shared';
import { createPosApi, PosApiError, type RpcResponseShape } from './posApi.ts';
import { createInMemoryPosOfflineStore } from './posOfflineStore.ts';

function buildCachedMatrix(): PosPricingMatrixResponse {
  return {
    pricingVersion: 'v1',
    setups: POS_SETUPS.map((s) => ({
      id: s.id,
      setupCode: s.code,
      displayName: s.name,
      category: s.category,
      categoryLabel: s.categoryLabel,
      platform: s.platform,
      maxPlayers: s.maxPlayers,
      sortOrder: s.sortOrder,
      isActive: true,
    })),
    rules: POS_SETUPS.flatMap((setup) =>
      POS_PRICING_RULES.filter((r) => r.category === setup.category).map((r) => ({
        id: `${setup.id}-${r.playerCount}p`,
        setupId: setup.id,
        setupCode: setup.code,
        displayName: setup.name,
        category: setup.category,
        categoryLabel: setup.categoryLabel,
        platform: setup.platform,
        maxPlayers: setup.maxPlayers,
        playerCount: r.playerCount,
        hourlyRateInr: r.hourlyRateInr,
        extensionRateInr: r.extensionRate30mInr,
        isActive: true,
      })),
    ),
    foodCategories: [],
    foodItems: [],
  };
}

test('offline Full Cash bill saves durably with PENDING_SYNC and reconciles cleanly on reconnect without duplicates', async () => {
  const storage = createInMemoryPosOfflineStore();
  await storage.cachePricingMatrix(buildCachedMatrix());

  let online = false;
  const rpcCalls: Array<{ fnName: string; mutationId: string }> = [];

  const api = createPosApi({
    storage,
    isOnline: () => online,
    getAuthToken: async () => 'test-token',
    nowIso: () => '2026-12-15T10:30:00.000Z',
    generateMutationId: () => 'mut_offline_cash_01',
    invokeRpc: async <TData = unknown>(
      fnName: string,
      params?: Record<string, unknown>,
    ): Promise<RpcResponseShape<TData>> => {
      const mutationId = String(params?.p_mutation_id ?? '');
      rpcCalls.push({ fnName, mutationId });
      return {
        data: {
          bill: {
            id: 'srv-uuid-501',
            billNumber: 'RD-00501',
            businessDate: '2026-12-15',
            customerName: 'Offline Gamer',
            customerPhone: null,
            items: [],
            foodItems: [],
            categorySubtotals: [],
            initialSubtotalInr: 220,
            extensionSubtotalInr: 0,
            setupSubtotalInr: 220,
            foodSubtotalInr: 0,
            totalAmountInr: 220,
            paymentMode: 'FULL_CASH',
            paymentStatus: 'PAID',
            cashAmountInr: 220,
            upiAmountInr: 0,
            totalReceivedInr: 220,
            payments: [],
            correctionCount: 0,
            currency: 'INR',
            pricingVersion: 'v1',
            version: 1,
            createdAtIso: '2026-12-15T10:30:00.000Z',
            updatedAtIso: '2026-12-15T10:30:00.000Z',
          },
        } as unknown as TData,
        error: null,
      };
    },
  });

  // 1. Offline UPI must be blocked honestly (never falsely marked paid offline)
  await assert.rejects(
    () =>
      api.createPosBill({
        customerName: 'UPI Guest',
        lines: [{ setupId: '50-A', playerCount: 2, initialHours: 1, extensionCount: 0 }],
        payment: { mode: 'FULL_UPI', cashAmountInr: 0, upiAmountInr: 220 },
      }),
    (err: unknown) => err instanceof PosApiError && err.code === 'OFFLINE_PAYMENT_BLOCKED',
  );

  // 2. Offline Full Cash saves durably in local store + pending queue
  const offlineRes = await api.createPosBill({
    customerName: 'Offline Gamer',
    lines: [{ setupId: '50-A', playerCount: 2, initialHours: 1, extensionCount: 0 }],
    payment: { mode: 'FULL_CASH', cashAmountInr: 220, upiAmountInr: 0 },
  });

  assert.equal(offlineRes.status, 'CONFIRMED');
  assert.equal(offlineRes.syncStatus, 'PENDING_SYNC');
  assert.ok(offlineRes.bill);
  assert.equal(offlineRes.bill.syncStatus, 'PENDING_SYNC');
  assert.equal(offlineRes.bill.totalAmountInr, 220);
  assert.equal(offlineRes.bill.cashAmountInr, 220);
  assert.equal(rpcCalls.length, 0);

  const pendingBefore = await storage.readPendingOps();
  assert.equal(pendingBefore.length, 1);
  assert.equal(pendingBefore[0].state, 'pending_offline_sync');

  // 3. Reconnect -> reconcilePendingPosOperations syncs with original mutationId and replaces provisional local record
  online = true;
  const syncRes = await api.reconcilePendingPosOperations();
  assert.equal(syncRes.resolved, 1);
  assert.equal(syncRes.remaining, 0);
  assert.equal(syncRes.syncStatus, 'SYNCED');
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].mutationId, 'mut_offline_cash_01');

  const storedBills = await storage.readBills();
  assert.equal(storedBills.length, 1);
  assert.equal(storedBills[0].id, 'srv-uuid-501');
  assert.equal(storedBills[0].billNumber, 'RD-00501');
  assert.equal(storedBills[0].syncStatus, 'SYNCED');
});
