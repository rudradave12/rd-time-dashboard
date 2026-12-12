import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type OfflineMutationStatus = 'queued' | 'syncing' | 'conflict' | 'failed';

export interface OfflineMutation {
  id: string;
  operation: string;
  payload: Record<string, unknown>;
  entityType: 'SESSION' | 'BOOKING' | 'DISPLAY';
  entityId?: string;
  clientTimestamp: string;
  status: OfflineMutationStatus;
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

interface RdOfflineDb extends DBSchema {
  setups: { key: string; value: Record<string, unknown> };
  bookings: { key: string; value: Record<string, unknown> };
  sessions: { key: string; value: Record<string, unknown> };
  conflicts: { key: string; value: Record<string, unknown> };
  history: { key: string; value: Record<string, unknown> };
  display: { key: string; value: Record<string, unknown> };
  metadata: { key: string; value: unknown };
  mutation_queue: {
    key: string;
    value: OfflineMutation;
    indexes: { 'by-status': OfflineMutationStatus; 'by-created-at': string };
  };
}

const DB_NAME = 'rd-dashboard-cloud-cache';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<RdOfflineDb>> | null = null;

function db(): Promise<IDBPDatabase<RdOfflineDb>> {
  if (!dbPromise) {
    dbPromise = openDB<RdOfflineDb>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        database.createObjectStore('setups');
        database.createObjectStore('bookings');
        database.createObjectStore('sessions');
        database.createObjectStore('conflicts');
        database.createObjectStore('history');
        database.createObjectStore('display');
        database.createObjectStore('metadata');
        const queue = database.createObjectStore('mutation_queue', { keyPath: 'id' });
        queue.createIndex('by-status', 'status');
        queue.createIndex('by-created-at', 'createdAt');
      },
    });
  }
  return dbPromise;
}

export async function cacheRecords(
  store: 'setups' | 'bookings' | 'sessions' | 'conflicts' | 'history',
  records: Array<Record<string, unknown>>,
): Promise<void> {
  const database = await db();
  const transaction = database.transaction(store, 'readwrite');
  await transaction.store.clear();
  for (const record of records) {
    const id = String(record.id || '');
    if (id) await transaction.store.put(record, id);
  }
  await transaction.done;
}

/**
 * Merges newly fetched or completed History records into the IndexedDB `history`
 * store without wiping cached entries from other date ranges or pages.
 */
export async function upsertHistoryRecords(records: Array<Record<string, unknown>>): Promise<void> {
  if (records.length === 0) return;
  const database = await db();
  const transaction = database.transaction('history', 'readwrite');
  for (const record of records) {
    const id = String(record.id || '');
    if (id) await transaction.store.put(record, id);
  }
  await transaction.done;
}

export async function readRecords<T extends Record<string, unknown>>(
  store: 'setups' | 'bookings' | 'sessions' | 'conflicts' | 'history',
): Promise<T[]> {
  return (await (await db()).getAll(store)) as T[];
}

export async function cacheDisplayProfile(profile: Record<string, unknown>): Promise<void> {
  const profileId = String(profile.id || 'default');
  await (await db()).put('display', profile, profileId);
}

export async function readDisplayProfile<T extends Record<string, unknown>>(id = 'default'): Promise<T | null> {
  return ((await (await db()).get('display', id)) as T | undefined) || null;
}

export async function setOfflineMetadata(key: string, value: unknown): Promise<void> {
  await (await db()).put('metadata', value, key);
}

export async function getOfflineMetadata<T>(key: string): Promise<T | null> {
  return ((await (await db()).get('metadata', key)) as T | undefined) ?? null;
}

export async function enqueueOfflineMutation(mutation: OfflineMutation): Promise<void> {
  await (await db()).put('mutation_queue', mutation);
}

export async function readQueuedMutations(): Promise<OfflineMutation[]> {
  const database = await db();
  const queued = await database.getAllFromIndex('mutation_queue', 'by-status', 'queued');
  const syncing = await database.getAllFromIndex('mutation_queue', 'by-status', 'syncing');
  return [...queued, ...syncing].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function readOfflineMutations(status?: OfflineMutationStatus): Promise<OfflineMutation[]> {
  const database = await db();
  const records = status
    ? await database.getAllFromIndex('mutation_queue', 'by-status', status)
    : await database.getAll('mutation_queue');
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updateOfflineMutation(
  id: string,
  patch: Partial<Pick<OfflineMutation, 'status' | 'attempts' | 'lastError'>>,
): Promise<void> {
  const database = await db();
  const existing = await database.get('mutation_queue', id);
  if (!existing) return;
  await database.put('mutation_queue', {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  });
}

export async function removeOfflineMutation(id: string): Promise<void> {
  await (await db()).delete('mutation_queue', id);
}

export async function queuedMutationCount(): Promise<number> {
  return (await readQueuedMutations()).length;
}

export async function clearOfflineCache(): Promise<void> {
  const database = await db();
  const transaction = database.transaction(
    ['setups', 'bookings', 'sessions', 'conflicts', 'history', 'display', 'metadata', 'mutation_queue'],
    'readwrite',
  );
  await Promise.all([
    transaction.objectStore('setups').clear(),
    transaction.objectStore('bookings').clear(),
    transaction.objectStore('sessions').clear(),
    transaction.objectStore('conflicts').clear(),
    transaction.objectStore('history').clear(),
    transaction.objectStore('display').clear(),
    transaction.objectStore('metadata').clear(),
    transaction.objectStore('mutation_queue').clear(),
  ]);
  await transaction.done;
}
