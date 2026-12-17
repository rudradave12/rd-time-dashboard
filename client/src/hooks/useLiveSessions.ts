import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { GameSession, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchActiveSessions, fetchPublicLiveSessions, endSessionApi } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';
import { isSessionEndedAtClosing } from '../utils/sessionTiming.ts';

interface UseLiveSessionsOptions {
  /**
   * The customer TV is intentionally public. It refreshes through the
   * public RPC instead of joining a staff Realtime channel, whose events can
   * include private operational fields.
   */
  publicDisplay?: boolean;
  /**
   * Enable a local one-second clock on screens that render elapsed/remaining time.
   * Defaults to false so non-timer screens avoid unnecessary renders and network polling.
   */
  enableClockTick?: boolean;
  /**
   * Skip live backend fetches and realtime subscriptions (used only in non-production design previews).
   */
  disabled?: boolean;
}

const PUBLIC_DISPLAY_REFRESH_MS = 5000;
// Realtime is the fast path. A small reconciliation pass makes a staff board
// self-healing after a temporary mobile-network or browser channel hiccup.
const STAFF_RECONCILE_MS = 15000;

export function useLiveSessions({ publicDisplay = false, enableClockTick = false, disabled = false }: UseLiveSessionsOptions = {}) {
  const [sessions, setSessions] = useState<GameSession[]>([]);
  const [loading, setLoading] = useState<boolean>(!disabled);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const endingSessionIds = useRef<Set<string>>(new Set());
  const shouldTick = !disabled && (publicDisplay || enableClockTick);

  const refreshSessions = useCallback(async () => {
    if (disabled) {
      setLoading(false);
      return;
    }
    try {
      const data = publicDisplay ? await fetchPublicLiveSessions() : await fetchActiveSessions();
      setSessions(data);
      setError(null);
    } catch (err) {
      console.error('Failed to load active sessions:', err);
      setError(publicDisplay
        ? 'The public live board could not refresh.'
        : 'Live sessions could not refresh.');
    } finally {
      setLoading(false);
    }
  }, [publicDisplay, disabled]);

  // 1s client-side clock tick ONLY on timer screens; this does not issue network requests.
  useEffect(() => {
    if (!shouldTick) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [shouldTick]);

  // Supabase Realtime synchronization and safe reconnect refresh.
  useEffect(() => {
    if (disabled) {
      setLoading(false);
      return;
    }
    if (publicDisplay) {
      void refreshSessions();
      const refreshTimer = window.setInterval(() => {
        void refreshSessions();
      }, PUBLIC_DISPLAY_REFRESH_MS);

      return () => window.clearInterval(refreshTimer);
    }

    const socket = getSocket();

    const onSessionStarted = (newSession: GameSession) => {
      if (!newSession?.id) return;
      setSessions(prev => {
        const list = prev ?? [];
        if (list.find(s => s.id === newSession.id)) {
          return list.map(s => s.id === newSession.id ? newSession : s);
        }
        return [...list, newSession];
      });
    };

    const onSessionUpdated = (updatedSession: GameSession) => {
      if (!updatedSession?.id) return;
      setSessions(prev =>
        (prev ?? []).map(s => {
          if (s.id !== updatedSession.id) return s;
          if (
            typeof s.version === 'number'
            && typeof updatedSession.version === 'number'
            && updatedSession.version < s.version
          ) {
            return s;
          }
          if (
            s.billingDraft
            && updatedSession.billingDraft
            && updatedSession.billingDraft.draftVersion < s.billingDraft.draftVersion
          ) {
            return s;
          }
          const prevTime = new Date((s as any).updatedAt || s.actualStartTime || 0).getTime();
          const nextTime = new Date((updatedSession as any).updatedAt || updatedSession.actualStartTime || 0).getTime();
          if (nextTime < prevTime) {
            return s; // Ignore stale event
          }
          return updatedSession;
        })
      );
    };

    const onSessionEnded = (endedSession: GameSession) => {
      if (!endedSession?.id) return;
      setSessions(prev => (prev ?? []).filter(s => s.id !== endedSession.id));
    };

    const onSessionsSync = (syncedSessions: GameSession[] | null) => {
      if (syncedSessions == null) {
        // null payload = reconnect signal; re-fetch from source of truth
        void refreshSessions();
        return;
      }
      if (Array.isArray(syncedSessions)) {
        setSessions(syncedSessions);
      }
    };

    const onSocketReconnect = () => {
      refreshSessions();
    };

    socket.on(SOCKET_EVENTS.SESSION_STARTED, onSessionStarted);
    socket.on(SOCKET_EVENTS.SESSION_PAUSED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_RESUMED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_EXTENDED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_PLAYER_ADDED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_PLAYER_REMOVED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_TRANSFERRED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_UPDATED, onSessionUpdated);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, onSessionEnded);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, onSessionsSync);
    socket.on('connect', onSocketReconnect);
    socket.on('reconnect', onSocketReconnect);

    void refreshSessions();
    const reconciliationTimer = window.setInterval(() => {
      void refreshSessions();
    }, STAFF_RECONCILE_MS);

    return () => {
      window.clearInterval(reconciliationTimer);
      socket.off(SOCKET_EVENTS.SESSION_STARTED, onSessionStarted);
      socket.off(SOCKET_EVENTS.SESSION_PAUSED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_RESUMED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_EXTENDED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_PLAYER_ADDED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_PLAYER_REMOVED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_TRANSFERRED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_UPDATED, onSessionUpdated);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, onSessionEnded);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, onSessionsSync);
      socket.off('connect', onSocketReconnect);
      socket.off('reconnect', onSocketReconnect);
    };
  }, [publicDisplay, refreshSessions]);

  // Filter out any active sessions that have reached the 11:30 PM closing boundary or exceeded +12:00 overtime
  const liveSessions = useMemo(() => {
    const currentNow = shouldTick ? now : Date.now();
    return (sessions ?? []).filter((s) => !isSessionEndedAtClosing(s, currentNow));
  }, [sessions, shouldTick ? now : undefined]);

  // Authoritative automatic background ending: if an active session in local state
  // has expired (reached 11:30 PM or +12:00 overtime), automatically trigger endSessionApi
  // Checks on a calm 5-second interval without forcing React state updates on every hook caller.
  useEffect(() => {
    if (publicDisplay || disabled) return;
    const checkExpired = () => {
      const currentNow = Date.now();
      const expired = (sessions ?? []).filter(
        (s) => ['active', 'paused'].includes(s.status) && isSessionEndedAtClosing(s, currentNow),
      );
      for (const exp of expired) {
        if (!endingSessionIds.current.has(exp.id)) {
          endingSessionIds.current.add(exp.id);
          void endSessionApi(exp.id, { allowUnbilledFoodAutoClose: true }).catch((err) => {
            console.debug('Background auto-end call:', err);
            endingSessionIds.current.delete(exp.id);
          });
        }
      }
    };
    checkExpired();
    const interval = setInterval(checkExpired, 5000);
    return () => clearInterval(interval);
  }, [sessions, publicDisplay]);

  return { sessions: liveSessions, loading, error, now, refreshSessions };
}
