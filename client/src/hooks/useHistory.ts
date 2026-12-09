import { useState, useEffect, useCallback } from 'react';
import { 
  HistoryFilterParams, 
  PaginatedHistoryResponse, 
  HistorySummary, 
  HistoryRecord, 
  SOCKET_EVENTS 
} from '@rd-dashboard/shared';
import { fetchHistoryList, fetchHistorySummary } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';

export function useHistory(initialParams: HistoryFilterParams = {}) {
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
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [historyRes, summaryRes] = await Promise.all([
        fetchHistoryList(params),
        fetchHistorySummary(params),
      ]);
      setData(historyRes);
      setSummary(summaryRes);
    } catch (err: any) {
      setError(err?.message || 'Failed to load historical records');
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Realtime update listener on session completion and cancellation
  useEffect(() => {
    const socket = getSocket();
    const handleRecordAdded = () => {
      loadHistory();
    };

    socket.on(SOCKET_EVENTS.HISTORY_RECORD_ADDED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.BOOKING_CANCELLED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, handleRecordAdded);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, handleRecordAdded);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, handleRecordAdded);

    return () => {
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
