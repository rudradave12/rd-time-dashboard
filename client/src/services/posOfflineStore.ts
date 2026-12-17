import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  PosBill,
  PosFinancialsReport,
  PosPendingOperation,
  PosPricingMatrixResponse,
} from '@rd-dashboard/shared';

export const POS_OFFLINE_DB_NAME = 'rd-dashboard-pos-cache';
const POS_OFFLINE_DB_VERSION = 3;

interface PosCacheMetadataEntry {
  key: string;
  value: string;
  updatedAtIso: string;
}

export interface PosCachedFinancialsEntry {
  readonly report: PosFinancialsReport;
  readonly cachedAtIso: string;
}

interface RdPosOfflineDbSchema extends DBSchema {
  pos_bills: {
    key: string;
    value: PosBill;
    indexes: {
      'by-businessDate': string;
      'by-billNumber': string;
    };
  };
  pos_pending_ops: {
    key: string;
    value: PosPendingOperation;
    indexes: {
      'by-createdAtIso': string;
    };
  };
  pos_pricing: {
    key: string;
    value: PosPricingMatrixResponse;
  };
  pos_meta: {
    key: string;
    value: PosCacheMetadataEntry;
  };
}

export interface PosOfflineStorageAdapter {
  cacheBills(bills: readonly PosBill[]): Promise<void>;
  upsertBill(bill: PosBill): Promise<void>;
  deleteBill(billId: string): Promise<void>;
  readBills(): Promise<PosBill[]>;
  readBill(billId: string): Promise<PosBill | null>;
  readBillByNumber(billNumber: string): Promise<PosBill | null>;
  reconcileDateWindow(
    startDate: string | null,
    endDate: string | null,
    authoritativeBillIds: ReadonlySet<string>,
  ): Promise<number>;
  cachePricingMatrix(matrix: PosPricingMatrixResponse): Promise<void>;
  readPricingMatrix(): Promise<PosPricingMatrixResponse | null>;
  clearPricingMatrix(): Promise<void>;
  cacheFinancialsSnapshot(cacheKey: string, report: PosFinancialsReport): Promise<void>;
  readFinancialsSnapshot(cacheKey: string): Promise<PosCachedFinancialsEntry | null>;
  clearFinancialsCache(): Promise<void>;
  upsertPendingOp(op: PosPendingOperation): Promise<void>;
  readPendingOps(): Promise<PosPendingOperation[]>;
  removePendingOp(mutationId: string): Promise<void>;
  setMetadata(key: string, value: string): Promise<void>;
  getMetadata(key: string): Promise<string | null>;
}

let dbPromise: Promise<IDBPDatabase<RdPosOfflineDbSchema>> | null = null;

function canUseIndexedDb(): boolean {
  return typeof window !== 'undefined' && typeof indexedDB !== 'undefined';
}

function normalizeBillNumberKey(billNumber: string): string {
  return billNumber.trim().toUpperCase();
}

function isDateWithinWindow(
  businessDate: string,
  startDate: string | null,
  endDate: string | null,
): boolean {
  if (startDate && businessDate < startDate) return false;
  if (endDate && businessDate > endDate) return false;
  return true;
}

function getPosDb(): Promise<IDBPDatabase<RdPosOfflineDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<RdPosOfflineDbSchema>(POS_OFFLINE_DB_NAME, POS_OFFLINE_DB_VERSION, {
      upgrade(db) {
        if (db.objectStoreNames.contains('pos_bills')) {
          db.deleteObjectStore('pos_bills');
        }
        const billStore = db.createObjectStore('pos_bills', { keyPath: 'id' });
        billStore.createIndex('by-businessDate', 'businessDate');
        billStore.createIndex('by-billNumber', 'billNumber');

        if (!db.objectStoreNames.contains('pos_pending_ops')) {
          const pendingStore = db.createObjectStore('pos_pending_ops', { keyPath: 'mutationId' });
          pendingStore.createIndex('by-createdAtIso', 'createdAtIso');
        }
        if (!db.objectStoreNames.contains('pos_pricing')) {
          db.createObjectStore('pos_pricing');
        }
        if (!db.objectStoreNames.contains('pos_meta')) {
          db.createObjectStore('pos_meta', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export function createInMemoryPosOfflineStore(): PosOfflineStorageAdapter {
  const bills = new Map<string, PosBill>();
  const pendingOps = new Map<string, PosPendingOperation>();
  const meta = new Map<string, string>();
  let pricing: PosPricingMatrixResponse | null = null;

  const deduplicateByBillNumber = (incoming: PosBill) => {
    const key = normalizeBillNumberKey(incoming.billNumber);
    for (const [existingId, existingBill] of bills.entries()) {
      if (existingId !== incoming.id && normalizeBillNumberKey(existingBill.billNumber) === key) {
        bills.delete(existingId);
      }
    }
  };

  return {
    async cacheBills(list) {
      for (const bill of list) {
        deduplicateByBillNumber(bill);
        bills.set(bill.id, bill);
      }
    },
    async upsertBill(bill) {
      deduplicateByBillNumber(bill);
      bills.set(bill.id, bill);
    },
    async deleteBill(billId) {
      bills.delete(billId);
    },
    async readBills() {
      return [...bills.values()].sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
    },
    async readBill(billId) {
      return bills.get(billId) ?? null;
    },
    async readBillByNumber(billNumber) {
      const target = normalizeBillNumberKey(billNumber);
      for (const bill of bills.values()) {
        if (normalizeBillNumberKey(bill.billNumber) === target) {
          return bill;
        }
      }
      return null;
    },
    async reconcileDateWindow(startDate, endDate, authoritativeBillIds) {
      let removed = 0;
      for (const [id, bill] of bills.entries()) {
        if (bill.syncStatus === 'PENDING_SYNC') continue;
        if (isDateWithinWindow(bill.businessDate, startDate, endDate) && !authoritativeBillIds.has(id)) {
          bills.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async cachePricingMatrix(matrix) {
      pricing = matrix;
    },
    async readPricingMatrix() {
      return pricing;
    },
    async clearPricingMatrix() {
      pricing = null;
    },
    async cacheFinancialsSnapshot(cacheKey, report) {
      const entry: PosCachedFinancialsEntry = {
        report,
        cachedAtIso: new Date().toISOString(),
      };
      meta.set(`fin:${cacheKey}`, JSON.stringify(entry));
    },
    async readFinancialsSnapshot(cacheKey) {
      const raw = meta.get(`fin:${cacheKey}`);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as PosCachedFinancialsEntry;
      } catch {
        return null;
      }
    },
    async clearFinancialsCache() {
      for (const k of [...meta.keys()]) {
        if (k.startsWith('fin:')) {
          meta.delete(k);
        }
      }
    },
    async upsertPendingOp(op) {
      pendingOps.set(op.mutationId, op);
    },
    async readPendingOps() {
      return [...pendingOps.values()].sort((a, b) => a.createdAtIso.localeCompare(b.createdAtIso));
    },
    async removePendingOp(mutationId) {
      pendingOps.delete(mutationId);
    },
    async setMetadata(key, value) {
      meta.set(key, value);
    },
    async getMetadata(key) {
      return meta.get(key) ?? null;
    },
  };
}

const memoryFallback = createInMemoryPosOfflineStore();

async function deduplicateBillNumberInTx(
  store: {
    index: (name: 'by-billNumber') => { getAllKeys: (query: string) => Promise<string[]> };
    delete: (key: string) => Promise<void>;
  },
  bill: PosBill,
): Promise<void> {
  const existingKeys = await store.index('by-billNumber').getAllKeys(bill.billNumber);
  for (const existingKey of existingKeys) {
    if (existingKey !== bill.id) {
      await store.delete(existingKey);
    }
  }
}

export const posOfflineStore: PosOfflineStorageAdapter = {
  async cacheBills(list) {
    if (!canUseIndexedDb()) {
      await memoryFallback.cacheBills(list);
      return;
    }
    const db = await getPosDb();
    const tx = db.transaction('pos_bills', 'readwrite');
    for (const bill of list) {
      await deduplicateBillNumberInTx(tx.store, bill);
      await tx.store.put(bill);
    }
    await tx.done;
  },

  async upsertBill(bill) {
    if (!canUseIndexedDb()) {
      await memoryFallback.upsertBill(bill);
      return;
    }
    const db = await getPosDb();
    const tx = db.transaction('pos_bills', 'readwrite');
    await deduplicateBillNumberInTx(tx.store, bill);
    await tx.store.put(bill);
    await tx.done;
  },

  async deleteBill(billId) {
    if (!canUseIndexedDb()) {
      await memoryFallback.deleteBill(billId);
      return;
    }
    const db = await getPosDb();
    await db.delete('pos_bills', billId);
  },

  async readBills() {
    if (!canUseIndexedDb()) {
      return memoryFallback.readBills();
    }
    const db = await getPosDb();
    const all = await db.getAll('pos_bills');
    return all.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  },

  async readBill(billId) {
    if (!canUseIndexedDb()) {
      return memoryFallback.readBill(billId);
    }
    const db = await getPosDb();
    return (await db.get('pos_bills', billId)) ?? null;
  },

  async readBillByNumber(billNumber) {
    if (!canUseIndexedDb()) {
      return memoryFallback.readBillByNumber(billNumber);
    }
    const normalized = normalizeBillNumberKey(billNumber);
    const db = await getPosDb();
    const direct = await db.getFromIndex('pos_bills', 'by-billNumber', normalized);
    if (direct) return direct;
    const all = await db.getAll('pos_bills');
    return all.find((item) => normalizeBillNumberKey(item.billNumber) === normalized) ?? null;
  },

  async reconcileDateWindow(startDate, endDate, authoritativeBillIds) {
    if (!canUseIndexedDb()) {
      return memoryFallback.reconcileDateWindow(startDate, endDate, authoritativeBillIds);
    }
    const db = await getPosDb();
    const tx = db.transaction('pos_bills', 'readwrite');
    const existing = await tx.store.getAll();
    let removed = 0;
    for (const bill of existing) {
      if (bill.syncStatus === 'PENDING_SYNC') continue;
      if (isDateWithinWindow(bill.businessDate, startDate, endDate) && !authoritativeBillIds.has(bill.id)) {
        await tx.store.delete(bill.id);
        removed += 1;
      }
    }
    await tx.done;
    return removed;
  },

  async cachePricingMatrix(matrix) {
    if (!canUseIndexedDb()) {
      await memoryFallback.cachePricingMatrix(matrix);
      return;
    }
    const db = await getPosDb();
    await db.put('pos_pricing', matrix, 'active-matrix');
  },

  async readPricingMatrix() {
    if (!canUseIndexedDb()) {
      return memoryFallback.readPricingMatrix();
    }
    const db = await getPosDb();
    return (await db.get('pos_pricing', 'active-matrix')) ?? null;
  },

  async clearPricingMatrix() {
    if (!canUseIndexedDb()) {
      await memoryFallback.clearPricingMatrix();
      return;
    }
    const db = await getPosDb();
    await db.delete('pos_pricing', 'active-matrix');
  },

  async cacheFinancialsSnapshot(cacheKey, report) {
    if (!canUseIndexedDb()) {
      await memoryFallback.cacheFinancialsSnapshot(cacheKey, report);
      return;
    }
    const entry: PosCachedFinancialsEntry = {
      report,
      cachedAtIso: new Date().toISOString(),
    };
    const db = await getPosDb();
    await db.put('pos_meta', {
      key: `fin:${cacheKey}`,
      value: JSON.stringify(entry),
      updatedAtIso: entry.cachedAtIso,
    });
  },

  async readFinancialsSnapshot(cacheKey) {
    if (!canUseIndexedDb()) {
      return memoryFallback.readFinancialsSnapshot(cacheKey);
    }
    const db = await getPosDb();
    const row = await db.get('pos_meta', `fin:${cacheKey}`);
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value) as PosCachedFinancialsEntry;
    } catch {
      return null;
    }
  },

  async clearFinancialsCache() {
    if (!canUseIndexedDb()) {
      await memoryFallback.clearFinancialsCache();
      return;
    }
    const db = await getPosDb();
    const tx = db.transaction('pos_meta', 'readwrite');
    const keys = await tx.store.getAllKeys();
    for (const key of keys) {
      if (String(key).startsWith('fin:')) {
        await tx.store.delete(key);
      }
    }
    await tx.done;
  },

  async upsertPendingOp(op) {
    if (!canUseIndexedDb()) {
      await memoryFallback.upsertPendingOp(op);
      return;
    }
    const db = await getPosDb();
    await db.put('pos_pending_ops', op);
  },

  async readPendingOps() {
    if (!canUseIndexedDb()) {
      return memoryFallback.readPendingOps();
    }
    const db = await getPosDb();
    const all = await db.getAllFromIndex('pos_pending_ops', 'by-createdAtIso');
    return all;
  },

  async removePendingOp(mutationId) {
    if (!canUseIndexedDb()) {
      await memoryFallback.removePendingOp(mutationId);
      return;
    }
    const db = await getPosDb();
    await db.delete('pos_pending_ops', mutationId);
  },

  async setMetadata(key, value) {
    if (!canUseIndexedDb()) {
      await memoryFallback.setMetadata(key, value);
      return;
    }
    const db = await getPosDb();
    await db.put('pos_meta', { key, value, updatedAtIso: new Date().toISOString() });
  },

  async getMetadata(key) {
    if (!canUseIndexedDb()) {
      return memoryFallback.getMetadata(key);
    }
    const db = await getPosDb();
    const row = await db.get('pos_meta', key);
    return row?.value ?? null;
  },
};
