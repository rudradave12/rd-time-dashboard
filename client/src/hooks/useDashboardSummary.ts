import { useEffect, useState, useCallback } from 'react';
import { DashboardSummary } from '@rd-dashboard/shared';
import { fetchDashboardSummary } from '../services/api.ts';

export function useDashboardSummary({ disabled = false }: { disabled?: boolean } = {}) {
  const [summary, setSummary] = useState<DashboardSummary>({
    activeSessionsCount: 0,
    upcomingBookingsCount: 0,
    availableSetupsCount: 0,
    totalSetupsCount: 0,
    lastUpdated: new Date().toISOString(),
  });
  const [loading, setLoading] = useState<boolean>(!disabled);
  const [error, setError] = useState<string | null>(null);

  const reloadSummary = useCallback(async () => {
    if (disabled) {
      setLoading(false);
      return;
    }
    try {
      const data = await fetchDashboardSummary();
      setSummary(data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load summary');
    } finally {
      setLoading(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (disabled) {
      setLoading(false);
      return;
    }
    reloadSummary();
    const timer = setInterval(reloadSummary, 10000);
    return () => clearInterval(timer);
  }, [reloadSummary, disabled]);

  return { summary, loading, error, reloadSummary };
}
