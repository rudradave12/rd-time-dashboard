import { useState, useEffect, useCallback, useRef } from 'react';
import {
  HistoryFilterParams,
  PaginatedHistoryResponse,
  HistorySummary,
  HistoryRecord,
  SOCKET_EVENTS,
} from '@rd-dashboard/shared';
import { fetchHistoryBundle } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';

export function useHistory(
  initialParams: HistoryFilterParams = {},
  options: { enabled?: boolean } = {},
) {
  const enabled = options.enabled !== false;
  const [params, setParams] = useState<HistoryFilterParams>({
    dateRange: 'today',
    mode: 'ALL',
    status: 'ALL',
    stationId: 'ALL',
    page: 1,
    limit: 10,
    customer: '',
    ...initialParams,
  });

  const [data, setData] = useState<PaginatedHistoryResponse | null>(null);
  const [summary, setSummary] = useState<HistorySummary | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<HistoryRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const requestGenRef = useRef(0);
  const realtimeTimerRef = useRef<number | null>(null);

  const loadHistory = useCallback(async () => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const currentGen = ++requestGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const bundle = await fetchHistoryBundle(params);
      if (currentGen !== requestGenRef.current) return;
      setData({
        groups: bundle.groups,
        records: bundle.records,
        total: bundle.total,
        page: bundle.page,
        limit: bundle.limit,
        totalPages: bundle.totalPages,
      });
      setSummary(bundle.summary);
    } catch (err: any) {
      if (currentGen !== requestGenRef.current) return;
      setError(err?.message || 'Failed to load historical records');
    } finally {
      if (currentGen === requestGenRef.current) {
        setLoading(false);
      }
    }
  }, [params, enabled]);

  useEffect(() => {
    if (!enabled) return;
    void loadHistory();
  }, [loadHistory, enabled]);

  // Coalesced realtime update listener on session completion, billing, and cancellation
  useEffect(() => {
    if (!enabled) return;
    const socket = getSocket();
    const handleRecordAdded = () => {
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = window.setTimeout(() => {
        realtimeTimerRef.current = null;
        void loadHistory();
      }, 150);
    };

    socket.on(SOCKET_EVENTS.HISTORY_RECORD_ADDED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleRecordAdded);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleRecordAdded);

    return () => {
      if (realtimeTimerRef.current !== null) {
        window.clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      socket.off(SOCKET_EVENTS.HISTORY_RECORD_ADDED, handleRecordAdded);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleRecordAdded);
      socket.off(SOCKET_EVENTS.BOOKING_CANCELLED, handleRecordAdded);
      socket.off(SOCKET_EVENTS.SESSION_UPDATED, handleRecordAdded);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, handleRecordAdded);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, handleRecordAdded);
    };
  }, [loadHistory]);

  const updateFilters = (newParams: Partial<HistoryFilterParams>) => {
    setParams((prev) => ({
      ...prev,
      ...newParams,
      page: newParams.page !== undefined ? newParams.page : 1, // Reset page on filter changes unless page explicitly given
    }));
  };

  return {
    params,
    data,
    summary,
    selectedRecord,
    setSelectedRecord,
    loading,
    error,
    updateFilters,
    refreshHistory: loadHistory,
  };
}
