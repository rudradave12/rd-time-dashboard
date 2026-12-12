import { getSocket } from './services/socket.ts';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import { resetSocket } from './services/socket.ts';
import { useState, useEffect, lazy, Suspense } from 'react';
import { MainLayout } from './components/layout/MainLayout.tsx';
import { NavItem } from './components/layout/Sidebar.tsx';
import { DashboardView } from './components/views/DashboardView.tsx';
import { NewSessionView } from './components/views/NewSessionView.tsx';

const CustomerDisplay = lazy(() =>
  import('./components/display/CustomerDisplay.tsx').then((m) => ({ default: m.CustomerDisplay }))
);
const ActiveSessionsView = lazy(() =>
  import('./components/views/ActiveSessionsView.tsx').then((m) => ({ default: m.ActiveSessionsView }))
);
const BookingsView = lazy(() =>
  import('./components/views/BookingsView.tsx').then((m) => ({ default: m.BookingsView }))
);
const OperationsBoardView = lazy(() =>
  import('./components/views/OperationsBoardView.tsx').then((m) => ({ default: m.OperationsBoardView }))
);
const ConflictsView = lazy(() =>
  import('./components/views/ConflictsView.tsx').then((m) => ({ default: m.ConflictsView }))
);
const HistoryView = lazy(() =>
  import('./components/views/HistoryView.tsx').then((m) => ({ default: m.HistoryView }))
);
const AvailabilityPlanningView = lazy(() =>
  import('./components/views/AvailabilityPlanningView.tsx').then((m) => ({ default: m.AvailabilityPlanningView }))
);
const NewBookingView = lazy(() =>
  import('./components/views/NewBookingView.tsx').then((m) => ({ default: m.NewBookingView }))
);
const SettingsView = lazy(() =>
  import('./components/views/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const DisplaySettingsView = lazy(() =>
  import('./components/views/DisplaySettingsView.tsx').then((m) => ({ default: m.DisplaySettingsView }))
);
const PosBillsView = lazy(() =>
  import('./components/views/PosBillsView.tsx').then((m) => ({ default: m.PosBillsView }))
);
const SessionFoodView = lazy(() =>
  import('./components/views/SessionFoodView.tsx').then((m) => ({ default: m.SessionFoodView }))
);
const FoodMenuManagementView = lazy(() =>
  import('./components/views/FoodMenuManagementView.tsx').then((m) => ({ default: m.FoodMenuManagementView }))
);
import { useSystemStatus } from './hooks/useSystemStatus.ts';
import { useDashboardSummary } from './hooks/useDashboardSummary.ts';
import { useLiveSessions } from './hooks/useLiveSessions.ts';
import { fetchConflictsApi } from './services/api.ts';
import { DashboardAccessGate } from './components/auth/DashboardAccessGate.tsx';
import { signOutFromFirebase } from './services/firebase.ts';
import { useOverlayScrollLock } from './hooks/useOverlayScrollLock.ts';
import { printerService } from './services/printerService.ts';

export type AppView = NavItem | 'new-session' | 'new-booking' | 'session-food' | 'food-menu';

export default function App() {
  return (
    <DashboardAccessGate>
      <DashboardApplication />
    </DashboardAccessGate>
  );
}

function DashboardApplication() {
  const [isDisplayRoute, setIsDisplayRoute] = useState<boolean>(isCustomerDisplayRoute);

  // Check this before mounting dashboard hooks. The public TV must not create
  // authenticated Supabase requests simply because it shares the same bundle.
  useEffect(() => {
    const checkRoute = () => setIsDisplayRoute(isCustomerDisplayRoute());
    checkRoute();
    window.addEventListener('popstate', checkRoute);
    window.addEventListener('hashchange', checkRoute);
    return () => {
      window.removeEventListener('popstate', checkRoute);
      window.removeEventListener('hashchange', checkRoute);
    };
  }, []);

  if (isDisplayRoute) {
    return (
      <Suspense fallback={<div className="dashboard-access-page dashboard-access-page-loading" style={{ minHeight: '100vh' }}><span>Loading display…</span></div>}>
        <CustomerDisplay />
      </Suspense>
    );
  }

  return <DashboardWorkspace />;
}

function isCustomerDisplayRoute(): boolean {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  return path === '/display' || hash === 'display';
}

function getViewFromLocation(): AppView {
  const path = window.location.pathname.toLowerCase().replace(/^\//, '').replace(/\/+$/, '');
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  const target = hash || path;

  if (target === '' || target === 'dashboard' || target === 'login') return 'dashboard';
  if (target === 'sessions/new' || target === 'new-session') return 'new-session';
  if (target === 'bookings/new' || target === 'new-booking' || target === 'advanced-booking') return 'new-booking';
  if (target === 'availability' || target === 'live-availability') return 'availability';
  if (target === 'sessions' || target === 'active-sessions') return 'sessions';
  if (target === 'bookings') return 'bookings';
  if (target === 'operations' || target === 'operations-board') return 'operations';
  if (target === 'conflicts') return 'conflicts';
  if (target === 'history') return 'history';
  if (target === 'pos-bills' || target === 'pos') return 'pos-bills';
  if (target === 'display' || target === 'tv-display') return 'display';
  if (target === 'settings/food-menu' || target === 'food-menu') return 'food-menu';
  if (target === 'settings') return 'settings';
  if (target === 'session-food' || /^sessions\/[^/]+\/food$/.test(target)) return 'session-food';
  return 'dashboard';
}

function getSessionFoodIdFromLocation(): string {
  const path = window.location.pathname.replace(/^\//, '').replace(/\/+$/, '');
  const hash = window.location.hash.replace(/^#\/?/, '').replace(/\/+$/, '');
  const target = hash || path;
  const match = target.match(/^sessions\/([^/]+)\/food$/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('sessionId') || '';
}

function updateBrowserUrl(view: AppView, sessionId?: string) {
  let targetPath = '/';
  if (view === 'new-session') targetPath = '/sessions/new';
  else if (view === 'new-booking') targetPath = '/bookings/new';
  else if (view === 'session-food') {
    targetPath = sessionId ? `/sessions/${encodeURIComponent(sessionId)}/food` : '/session-food';
  }
  else if (view === 'display') targetPath = '/tv-display';
  else if (view === 'food-menu') targetPath = '/settings/food-menu';
  else if (view !== 'dashboard') targetPath = `/${view}`;

  if (window.location.pathname !== targetPath && (window.location.pathname + window.location.hash) !== targetPath) {
    try {
      window.history.pushState({ view }, '', targetPath);
    } catch {
      window.location.hash = `#/${targetPath.replace(/^\//, '')}`;
    }
  }
}

function DashboardWorkspace() {
  const [currentView, setCurrentView] = useState<AppView>(() => getViewFromLocation());
  const [selectedSessionIdForFood, setSelectedSessionIdForFood] = useState<string>(() => getSessionFoodIdFromLocation());
  const [selectedStationForBooking, setSelectedStationForBooking] = useState<string | undefined>(undefined);
  const [conflictsCount, setConflictsCount] = useState<number>(0);
  const [bookingPrefill, setBookingPrefill] = useState<{
    stationId?: string;
    dateStr?: string;
    startIso?: string;
    durationMinutes?: number;
    players?: number;
    selectedSetups?: Record<string, number>;
  } | null>(null);

  const systemStatus = useSystemStatus();
  const { reloadSummary } = useDashboardSummary();
  const { sessions, refreshSessions } = useLiveSessions();
  useOverlayScrollLock();

  // URL sync on back/forward
  useEffect(() => {
    const handleUrlChange = () => {
      setCurrentView(getViewFromLocation());
      const nextFoodId = getSessionFoodIdFromLocation();
      if (nextFoodId) setSelectedSessionIdForFood(nextFoodId);
    };
    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);
    return () => {
      window.removeEventListener('popstate', handleUrlChange);
      window.removeEventListener('hashchange', handleUrlChange);
    };
  }, []);

  const navigateTo = (view: AppView | string, sessionId?: string) => {
    const target = view as AppView;
    const resolvedSessionId = sessionId ?? selectedSessionIdForFood;
    if (sessionId) {
      setSelectedSessionIdForFood(sessionId);
    }
    setCurrentView(target);
    updateBrowserUrl(target, target === 'session-food' ? resolvedSessionId : undefined);
  };

  // Supabase Realtime sync for the conflict count.
  useEffect(() => {
    const syncConflicts = async () => {
      try {
        const list = await fetchConflictsApi();
        setConflictsCount(list.length);
      } catch (err) {
        // silent fail
      }
    };

    syncConflicts();
    const socket = getSocket();
    const onConflictsSync = (list: any[]) => {
      if (Array.isArray(list)) {
        setConflictsCount(list.length);
      } else {
        syncConflicts();
      }
    };

    socket.on(SOCKET_EVENTS.CONFLICTS_SYNC, onConflictsSync);
    socket.on(SOCKET_EVENTS.BOOKINGS_SYNC, syncConflicts);
    socket.on(SOCKET_EVENTS.SESSIONS_SYNC, syncConflicts);
    return () => {
      socket.off(SOCKET_EVENTS.CONFLICTS_SYNC, onConflictsSync);
      socket.off(SOCKET_EVENTS.BOOKINGS_SYNC, syncConflicts);
      socket.off(SOCKET_EVENTS.SESSIONS_SYNC, syncConflicts);
    };
  }, []);

  const handleOpenBooking = (stationId?: string) => {
    setSelectedStationForBooking(stationId);
    navigateTo('new-session');
  };

  const handleSessionStarted = () => {
    refreshSessions();
    reloadSummary();
  };

  const handleSignOut = async () => {
    try {
      sessionStorage.setItem('rd_explicit_signout', '1');
      sessionStorage.removeItem('rd_intended_path');
    } catch {
      // ignore storage access errors
    }
    resetSocket();
    await signOutFromFirebase();
  };

  const activeNavItem: NavItem = (
    currentView === 'new-session' || currentView === 'session-food'
      ? 'sessions'
      : currentView === 'new-booking'
      ? 'bookings'
      : currentView === 'food-menu'
      ? 'settings'
      : (currentView as NavItem)
  );

  return (
    <>
      <MainLayout
        currentView={activeNavItem}
        onSelectView={navigateTo}
        isOnline={systemStatus.isOnline}
        socketConnected={systemStatus.socketConnected}
        activeSessionsCount={sessions.length}
        conflictsCount={conflictsCount}
        onSignOut={handleSignOut}
      >
        <Suspense fallback={<div className="view-loading-shell" style={{ minHeight: '50vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}><span>Loading…</span></div>}>
          {currentView === 'dashboard' && (
            <DashboardView
              systemStatus={systemStatus}
              onNavigate={navigateTo}
              onOpenBooking={handleOpenBooking}
            />
          )}
          {currentView === 'sessions' && (
            <ActiveSessionsView
              onNavigate={navigateTo}
              onOpenBooking={handleOpenBooking}
              onOpenFoodItems={(session) => navigateTo('session-food', session.id)}
            />
          )}
          {currentView === 'session-food' && (
            <SessionFoodView
              sessionId={selectedSessionIdForFood}
              sessions={sessions}
              onBackToSessions={() => navigateTo('sessions')}
              onSessionFoodSaved={() => refreshSessions()}
              onSessionFinalized={() => refreshSessions()}
            />
          )}
          {currentView === 'new-session' && (
            <NewSessionView
              onNavigate={navigateTo}
              preselectedStationId={selectedStationForBooking}
              onSessionCreated={handleSessionStarted}
            />
          )}
          {currentView === 'operations' && (
            <OperationsBoardView onNavigate={navigateTo} />
          )}
          {currentView === 'availability' && (
            <AvailabilityPlanningView
              onNavigate={(view, prefill) => {
                if (prefill?.stationId) {
                  setSelectedStationForBooking(prefill.stationId);
                }
                if (prefill) {
                  setBookingPrefill(prefill);
                }
                navigateTo(view);
              }}
              onSelectSetupForBooking={(stId, dStr, sIso, dur, pCount) => {
                setBookingPrefill({
                  stationId: stId,
                  dateStr: dStr,
                  startIso: sIso,
                  durationMinutes: dur,
                  players: pCount,
                });
                navigateTo('new-booking');
              }}
            />
          )}
          {currentView === 'bookings' && (
            <BookingsView onNavigate={navigateTo} />
          )}
          {currentView === 'new-booking' && (
            <NewBookingView
              onNavigate={(view) => {
                if (view !== 'new-booking') {
                  setBookingPrefill(null);
                }
                navigateTo(view);
              }}
              initialStationId={bookingPrefill?.stationId}
              initialDate={bookingPrefill?.dateStr}
              initialStartIso={bookingPrefill?.startIso}
              initialDuration={bookingPrefill?.durationMinutes}
              initialPlayers={bookingPrefill?.players}
              initialSelectedSetups={bookingPrefill?.selectedSetups}
              onBookingCreated={() => reloadSummary()}
              onPrintBooking={(b) => printerService.printBookingTicket(b)}
            />
          )}
          {currentView === 'conflicts' && (
            <ConflictsView onNavigate={navigateTo} onOpenBookingModal={() => handleOpenBooking()} />
          )}
          {currentView === 'history' && (
            <HistoryView onNavigate={navigateTo} />
          )}
          {currentView === 'pos-bills' && (
            <PosBillsView onNavigate={navigateTo} />
          )}
          {currentView === 'display' && (
            <DisplaySettingsView onNavigate={navigateTo} />
          )}
          {currentView === 'settings' && (
            <SettingsView onNavigate={navigateTo} systemStatus={systemStatus} />
          )}
          {currentView === 'food-menu' && (
            <FoodMenuManagementView
              onBack={() => navigateTo('settings')}
              onOpenPos={() => navigateTo('pos-bills')}
            />
          )}
        </Suspense>
      </MainLayout>

    </>
  );
}


