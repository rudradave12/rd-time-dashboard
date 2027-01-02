import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PosBill,
  PosBillHistoryFilter,
  PosBillSummary,
  PosFinancialsFilter,
  PosFinancialsReport,
  PosPendingOperation,
  PosSyncStatus,
} from '@rd-dashboard/shared';
import { defaultPosApi, PosApiError } from '../services/posApi.ts';
import { posOfflineStore, type PosOfflineStorageAdapter } from '../services/posOfflineStore.ts';
import { subscribeFoodCatalogChanged } from '../utils/foodCatalogEvents.ts';

export const POS_REALTIME_TABLES = [
  'pos_bills',
  'pos_bill_items',
  'pos_bill_food_items',
  'pos_bill_payments',
  'pos_bill_correction_audit',
  'pos_food_items',
  'pos_food_categories',
] as const;

export type PosRealtimeTable = (typeof POS_REALTIME_TABLES)[number];

export interface PosRealtimeChangePayload {
  readonly eventType?: string;
  readonly new?: Record<string, unknown>;
  readonly old?: Record<string, unknown>;
}

export interface PosRealtimeChannelLike {
  on(
    type: 'postgres_changes',
    filter: { event: '*'; schema: 'public'; table: string },
    callback: (payload: PosRealtimeChangePayload) => void,
  ): PosRealtimeChannelLike;
  subscribe(callback: (status: string) => void): PosRealtimeChannelLike;
  unsubscribe(): Promise<unknown> | unknown;
}

export interface PosRealtimeClientLike {
  channel(name: string): PosRealtimeChannelLike;
  removeChannel?(channel: PosRealtimeChannelLike): Promise<unknown> | unknown;
}

export interface PosRealtimeSubscriptionHandlers {
  readonly onBillAffected: (billId: string, table: PosRealtimeTable, eventType: string) => void;
  readonly onFoodCatalogChanged?: () => void;
  readonly onConnectedOrReconnected: () => void;
  readonly onStatusChange?: (connected: boolean, status: string) => void;
}

export function extractAffectedBillId(
  table: PosRealtimeTable,
  payload: PosRealtimeChangePayload,
): string | null {
  if (table === 'pos_food_items' || table === 'pos_food_categories') {
    return null;
  }
  const newRec = payload.new ?? {};
  const oldRec = payload.old ?? {};
  const raw = table === 'pos_bills'
    ? (newRec.id ?? oldRec.id)
    : (newRec.bill_id ?? oldRec.bill_id);

  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

export function subscribeToPosBillChanges(
  client: PosRealtimeClientLike,
  handlers: PosRealtimeSubscriptionHandlers,
  channelName = 'rd-pos-bills-realtime',
): { cleanup: () => void; channel: PosRealtimeChannelLike } {
  let channel = client.channel(channelName);

  for (const table of POS_REALTIME_TABLES) {
    channel = channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table },
      (payload) => {
        if (table === 'pos_food_items' || table === 'pos_food_categories') {
          void defaultPosApi.invalidatePricingCache().catch(() => {});
          void defaultPosApi.invalidateFinancialsCache().catch(() => {});
          handlers.onFoodCatalogChanged?.();
          return;
        }
        const billId = extractAffectedBillId(table, payload);
        if (billId) {
          handlers.onBillAffected(billId, table, String(payload.eventType || 'UPDATE').toUpperCase());
        }
      },
    );
  }

  let disposed = false;
  channel.subscribe((status) => {
    if (disposed) return;
    if (status === 'SUBSCRIBED') {
      handlers.onStatusChange?.(true, status);
      handlers.onConnectedOrReconnected();
    } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      handlers.onStatusChange?.(false, status);
    }
  });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    try {
      void Promise.resolve(channel.unsubscribe()).catch(() => {});
    } catch {
      // ignore unsubscribe errors
    }
    try {
      if (typeof client.removeChannel === 'function') {
        void Promise.resolve(client.removeChannel(channel)).catch(() => {});
      }
    } catch {
      // ignore removeChannel errors
    }
    handlers.onStatusChange?.(false, 'CLOSED');
  };

  return { cleanup, channel };
}

export interface PosRealtimeCoordinatorDeps {
  readonly fetchBillDetails: (billId: string) => Promise<PosBill>;
  readonly storage: Pick<PosOfflineStorageAdapter, 'deleteBill' | 'clearFinancialsCache'>;
  readonly onBillsUpdate: (updater: (prev: PosBill[]) => PosBill[]) => void;
  readonly onScheduleListRefresh: () => void;
  readonly nowMs?: () => number;
}

export function createPosRealtimeCoordinator(deps: PosRealtimeCoordinatorDeps) {
  const recentlyDeletedIds = new Map<string, number>();
  const inFlightFetches = new Map<string, Promise<void>>();
  const processedEventSignatures = new Map<string, number>();
  const getNowMs = deps.nowMs ?? (() => Date.now());
  const DELETE_TOMBSTONE_TTL_MS = 30_000;
  const EVENT_DEDUP_TTL_MS = 250;

  const pruneStaleMaps = (now: number) => {
    for (const [id, deletedAt] of recentlyDeletedIds.entries()) {
      if (now - deletedAt > DELETE_TOMBSTONE_TTL_MS) {
        recentlyDeletedIds.delete(id);
      }
    }
    for (const [sig, seenAt] of processedEventSignatures.entries()) {
      if (now - seenAt > 5_000) {
        processedEventSignatures.delete(sig);
      }
    }
  };

  const handleBillEvent = async (
    billId: string,
    table: PosRealtimeTable = 'pos_bills',
    eventType: string = 'UPDATE',
  ): Promise<void> => {
    const cleanId = billId.trim();
    if (!cleanId) return;

    const normalizedEvent = eventType.toUpperCase();
    const now = getNowMs();
    pruneStaleMaps(now);

    if (table === 'pos_bills' && normalizedEvent === 'DELETE') {
      recentlyDeletedIds.set(cleanId, now);
      await Promise.all([
        deps.storage.deleteBill(cleanId).catch(() => {}),
        deps.storage.clearFinancialsCache().catch(() => {}),
      ]);
      deps.onBillsUpdate((prev) => prev.filter((item) => item.id !== cleanId));
      deps.onScheduleListRefresh();
      return;
    }

    // Never refetch a bill whose parent DELETE just fired (CASCADE deletes on items/payments/audit emit right after)
    if (recentlyDeletedIds.has(cleanId)) {
      if (normalizedEvent === 'INSERT' && table === 'pos_bills') {
        recentlyDeletedIds.delete(cleanId);
      } else {
        return;
      }
    }

    // Deduplicate same-table burst events within 250ms and share any active fetch
    const eventSig = `${cleanId}:${table}:${normalizedEvent}`;
    const lastSeenAt = processedEventSignatures.get(eventSig);
    if (lastSeenAt !== undefined && now - lastSeenAt < EVENT_DEDUP_TTL_MS) {
      return;
    }
    processedEventSignatures.set(eventSig, now);

    const existingFetch = inFlightFetches.get(cleanId);
    if (existingFetch) {
      await existingFetch;
      return;
    }

    const fetchPromise = (async () => {
      try {
        const updated = await deps.fetchBillDetails(cleanId);
        if (recentlyDeletedIds.has(cleanId)) {
          await deps.storage.deleteBill(cleanId).catch(() => {});
          deps.onBillsUpdate((prev) => prev.filter((item) => item.id !== cleanId));
          return;
        }
        await deps.storage.clearFinancialsCache().catch(() => {});
        if (updated.isVoided) {
          recentlyDeletedIds.set(cleanId, getNowMs());
          await deps.storage.deleteBill(cleanId).catch(() => {});
          deps.onBillsUpdate((prev) => prev.filter((item) => item.id !== cleanId && item.billNumber !== updated.billNumber));
          deps.onScheduleListRefresh();
          return;
        }
        deps.onBillsUpdate((prev) => {
          const withoutDup = prev.filter(
            (item) => item.id !== updated.id && item.billNumber !== updated.billNumber,
          );
          const hadExisting = prev.some((item) => item.id === updated.id);
          if (!hadExisting) {
            return [updated, ...withoutDup];
          }
          return prev.map((item) => (item.id === updated.id ? updated : item));
        });
        deps.onScheduleListRefresh();
      } catch (err) {
        if (err instanceof PosApiError && err.code === 'NOT_FOUND') {
          recentlyDeletedIds.set(cleanId, getNowMs());
          await deps.storage.deleteBill(cleanId).catch(() => {});
          deps.onBillsUpdate((prev) => prev.filter((item) => item.id !== cleanId));
        }
        deps.onScheduleListRefresh();
      } finally {
        inFlightFetches.delete(cleanId);
      }
    })();

    inFlightFetches.set(cleanId, fetchPromise);
    await fetchPromise;
  };

  return {
    handleBillEvent,
    isDeletedTombstone: (billId: string) => recentlyDeletedIds.has(billId.trim()),
  };
}

export interface UsePosBillsOptions {
  readonly initialFilter?: PosBillHistoryFilter;
  readonly financialFilter?: PosFinancialsFilter;
  readonly loadFinancialsOnMount?: boolean;
  readonly disabled?: boolean;
  readonly onFoodCatalogChanged?: () => void;
}

export interface UsePosBillsResult {
  readonly bills: readonly PosBill[];
  readonly summary: PosBillSummary | null;
  readonly filter: PosBillHistoryFilter;
  readonly setFilter: (next: PosBillHistoryFilter | ((prev: PosBillHistoryFilter) => PosBillHistoryFilter)) => void;
  readonly page: number;
  readonly totalCount: number;
  readonly totalPages: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly financials: PosFinancialsReport | null;
  readonly financialsLoading: boolean;
  readonly financialsError: string | null;
  readonly realtimeConnected: boolean;
  readonly fromCache: boolean;
  readonly syncStatus: PosSyncStatus;
  readonly lastSyncedAtIso: string | null;
  readonly pendingOperations: readonly PosPendingOperation[];
  readonly refresh: (silent?: boolean) => Promise<void>;
  readonly refreshFinancials: (silent?: boolean, overrideFilter?: PosFinancialsFilter) => Promise<PosFinancialsReport | null>;
  readonly refreshAffectedBill: (billId: string, table?: PosRealtimeTable, eventType?: string) => Promise<void>;
  readonly reconcilePending: () => Promise<void>;
}

export function usePosBills(options: UsePosBillsOptions = {}): UsePosBillsResult {
  const {
    initialFilter = { dateRange: 'today', page: 1, limit: 50 },
    financialFilter,
    loadFinancialsOnMount = false,
    disabled = false,
    onFoodCatalogChanged,
  } = options;

  const [bills, setBills] = useState<PosBill[]>([]);
  const [summary, setSummary] = useState<PosBillSummary | null>(null);
  const [filter, setFilter] = useState<PosBillHistoryFilter>(initialFilter);
  const [page, setPage] = useState<number>(initialFilter.page ?? 1);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(!disabled);
  const [error, setError] = useState<string | null>(null);
  const [financials, setFinancials] = useState<PosFinancialsReport | null>(null);
  const [financialsLoading, setFinancialsLoading] = useState<boolean>(false);
  const [financialsError, setFinancialsError] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState<boolean>(false);
  const [fromCache, setFromCache] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<PosSyncStatus>('SYNCED');
  const [lastSyncedAtIso, setLastSyncedAtIso] = useState<string | null>(null);
  const [pendingOperations, setPendingOperations] = useState<PosPendingOperation[]>([]);

  const activeFilterRef = useRef<PosBillHistoryFilter>(filter);
  activeFilterRef.current = filter;

  const activeFinancialFilterRef = useRef<PosFinancialsFilter | undefined>(financialFilter);
  activeFinancialFilterRef.current = financialFilter;

  const onFoodCatalogChangedRef = useRef(onFoodCatalogChanged);
  onFoodCatalogChangedRef.current = onFoodCatalogChanged;

  const scheduledRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef<boolean>(true);
  const hasConnectedRealtimeOnceRef = useRef<boolean>(false);
  const hasLoadedFinancialsRef = useRef<boolean>(loadFinancialsOnMount);
  if (loadFinancialsOnMount) {
    hasLoadedFinancialsRef.current = true;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (scheduledRefreshTimerRef.current !== null) {
        clearTimeout(scheduledRefreshTimerRef.current);
        scheduledRefreshTimerRef.current = null;
      }
    };
  }, []);

  const loadPendingOps = useCallback(async () => {
    try {
      const [pending, cacheStatus] = await Promise.all([
        defaultPosApi.getPendingPosOperations(),
        defaultPosApi.getPosCacheStatus(),
      ]);
      if (!mountedRef.current) return;
      setPendingOperations(pending);
      setLastSyncedAtIso(cacheStatus.lastSyncedAtIso);
      if (pending.length > 0) {
        setSyncStatus('UNRESOLVED_PENDING');
      }
    } catch {
      // ignore storage read errors
    }
  }, []);

  const refreshFinancials = useCallback(async (
    silent = false,
    overrideFilter?: PosFinancialsFilter,
  ): Promise<PosFinancialsReport | null> => {
    if (disabled) {
      setFinancials(null);
      setFinancialsLoading(false);
      return null;
    }
    hasLoadedFinancialsRef.current = true;
    if (!silent) setFinancialsLoading(true);
    setFinancialsError(null);
    const effectiveFilter: PosFinancialsFilter = overrideFilter ?? activeFinancialFilterRef.current ?? {
      dateRange: activeFilterRef.current.dateRange ?? 'today',
      businessDate: activeFilterRef.current.businessDate,
      startDate: activeFilterRef.current.startDate,
      endDate: activeFilterRef.current.endDate,
    };

    try {
      const report = await defaultPosApi.fetchPosFinancials(effectiveFilter);
      if (!mountedRef.current) return report;
      setFinancials(report);
      return report;
    } catch (err) {
      if (!mountedRef.current) return null;
      setFinancialsError(err instanceof Error ? err.message : 'Failed to load POS financials.');
      return null;
    } finally {
      if (mountedRef.current) {
        setFinancialsLoading(false);
      }
    }
  }, [disabled, loadPendingOps]);

  const refresh = useCallback(async (silent = false) => {
    if (disabled) {
      setBills([]);
      setSummary(null);
      setTotalCount(0);
      setTotalPages(1);
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await defaultPosApi.fetchPosBills(activeFilterRef.current);
      if (!mountedRef.current) return;
      setBills([...res.items]);
      setSummary(res.summary);
      setPage(res.page);
      setTotalCount(res.totalCount);
      setTotalPages(res.totalPages);
      setFromCache(Boolean(res.fromCache));
      setSyncStatus(res.syncStatus ?? (res.fromCache ? 'OFFLINE_CACHED' : 'SYNCED'));
      await loadPendingOps();
      if (silent && hasLoadedFinancialsRef.current) {
        void refreshFinancials(true);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : 'Failed to load POS bills.';
      setError(message);
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [disabled, loadPendingOps, refreshFinancials]);

  const scheduleCoalescedRefresh = useCallback(() => {
    if (scheduledRefreshTimerRef.current !== null) {
      clearTimeout(scheduledRefreshTimerRef.current);
    }
    scheduledRefreshTimerRef.current = setTimeout(() => {
      scheduledRefreshTimerRef.current = null;
      void refresh(true);
      if (hasLoadedFinancialsRef.current) {
        void refreshFinancials(true);
      }
    }, 60);
  }, [refresh, refreshFinancials]);

  const coordinatorRef = useRef<ReturnType<typeof createPosRealtimeCoordinator> | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = createPosRealtimeCoordinator({
      fetchBillDetails: (id) => defaultPosApi.fetchPosBillDetails(id),
      storage: posOfflineStore,
      onBillsUpdate: (updater) => {
        if (mountedRef.current) {
          setBills(updater);
        }
      },
      onScheduleListRefresh: () => {
        scheduleCoalescedRefresh();
      },
    });
  }

  const refreshAffectedBill = useCallback(async (
    billId: string,
    table: PosRealtimeTable = 'pos_bills',
    eventType: string = 'UPDATE',
  ) => {
    await coordinatorRef.current?.handleBillEvent(billId, table, eventType);
  }, []);

  const reconcilePending = useCallback(async () => {
    if (disabled) return;
    setSyncStatus('RECONCILING');
    try {
      const res = await defaultPosApi.reconcilePendingPosOperations();
      if (!mountedRef.current) return;
      setSyncStatus(res.syncStatus);
      await loadPendingOps();
    } catch {
      await loadPendingOps();
    }
  }, [disabled, loadPendingOps]);

  useEffect(() => {
    if (disabled) {
      setBills([]);
      setSummary(null);
      setLoading(false);
      return;
    }
    void refresh(false);
  }, [disabled, filter, refresh]);

  useEffect(() => {
    if (!disabled && loadFinancialsOnMount) {
      void refreshFinancials(false);
    }
  }, [disabled, financialFilter, loadFinancialsOnMount, refreshFinancials]);

  useEffect(() => {
    if (disabled) {
      setRealtimeConnected(false);
      return;
    }
    let cleanupRealtime: (() => void) | null = null;
    let authUnsub: (() => void) | null = null;
    let cancelled = false;

    const connectRealtime = async () => {
      try {
        const [{ supabase }, { firebaseAuth, getFirebaseIdToken }] = await Promise.all([
          import('../services/supabase.ts'),
          import('../services/firebase.ts'),
        ]);
        if (cancelled) return;

        const attachChannel = async (token: string | null) => {
          if (cancelled || !token) {
            setRealtimeConnected(false);
            return;
          }
          try {
            const rt = supabase.realtime as { setAuth?: (jwt: string) => Promise<unknown> | void };
            if (typeof rt?.setAuth === 'function') {
              await rt.setAuth(token);
            }
          } catch {
            // ignore setAuth warning
          }

          cleanupRealtime?.();
          const { cleanup } = subscribeToPosBillChanges(
            supabase as unknown as PosRealtimeClientLike,
            {
              onBillAffected: (billId, table, eventType) => {
                void refreshAffectedBill(billId, table, eventType);
              },
              onFoodCatalogChanged: () => {
                onFoodCatalogChangedRef.current?.();
              },
              onConnectedOrReconnected: () => {
                if (hasConnectedRealtimeOnceRef.current) {
                  void reconcilePending();
                  void refresh(true);
                } else {
                  hasConnectedRealtimeOnceRef.current = true;
                  void reconcilePending();
                }
              },
              onStatusChange: (connected) => {
                if (mountedRef.current) {
                  setRealtimeConnected(connected);
                }
              },
            },
          );
          cleanupRealtime = cleanup;
        };

        const initialToken = await getFirebaseIdToken();
        if (initialToken) {
          await attachChannel(initialToken);
        }

        if (firebaseAuth) {
          authUnsub = firebaseAuth.onIdTokenChanged((user) => {
            if (!user) {
              cleanupRealtime?.();
              cleanupRealtime = null;
              if (mountedRef.current) setRealtimeConnected(false);
              return;
            }
            void user.getIdToken().then((freshToken) => attachChannel(freshToken));
          });
        }
      } catch {
        if (mountedRef.current) setRealtimeConnected(false);
      }
    };

    void connectRealtime();

    const handleOnline = () => {
      void reconcilePending();
      void refresh(true);
    };
    const unsubscribeCatalogEvent = subscribeFoodCatalogChanged(() => {
      void defaultPosApi.invalidatePricingCache().catch(() => {});
      void defaultPosApi.invalidateFinancialsCache().catch(() => {});
      onFoodCatalogChangedRef.current?.();
      if (hasLoadedFinancialsRef.current) {
        void refreshFinancials(true);
      }
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
    }

    return () => {
      cancelled = true;
      cleanupRealtime?.();
      authUnsub?.();
      unsubscribeCatalogEvent();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
    };
  }, [disabled, reconcilePending, refresh, refreshAffectedBill]);

  return {
    bills,
    summary,
    filter,
    setFilter,
    page,
    totalCount,
    totalPages,
    loading,
    error,
    financials,
    financialsLoading,
    financialsError,
    realtimeConnected,
    fromCache,
    syncStatus,
    lastSyncedAtIso,
    pendingOperations,
    refresh,
    refreshFinancials,
    refreshAffectedBill,
    reconcilePending,
  };
}
