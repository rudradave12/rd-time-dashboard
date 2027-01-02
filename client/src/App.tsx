import { getSocket, resetSocket } from './services/socket.ts';
import { SOCKET_EVENTS, type HistoryRecord } from '@rd-dashboard/shared';
import { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import type { SessionFoodOrderRecord } from './utils/historyModel.ts';
import { MainLayout } from './components/layout/MainLayout.tsx';
import { DashboardView } from './components/views/DashboardView.tsx';
import { NewSessionView } from './components/views/NewSessionView.tsx';
import { RouteErrorBoundary } from './components/common/RouteErrorBoundary.tsx';
import { lazyWithRetry } from './utils/lazyWithRetry.ts';
import {
  canRoleAccessRoute,
  FullAppRoute,
  getPermittedLandingRoute,
  resolveAuthorizedNavigationTarget,
  UNAUTHORIZED_ROUTE_MESSAGE,
  buildPathForRoute,
  parseRouteTarget,
} from './utils/navigationModel.ts';
import { useVerifiedAccountRole } from './services/staffRoleService.ts';
import { clearProtectedSessionCaches } from './services/sessionCacheCleaner.ts';
import { useSystemStatus } from './hooks/useSystemStatus.ts';
import { useDashboardSummary } from './hooks/useDashboardSummary.ts';
import { useLiveSessions } from './hooks/useLiveSessions.ts';
import { fetchConflictsApi } from './services/api.ts';
import { DashboardAccessGate } from './components/auth/DashboardAccessGate.tsx';
import { firebaseAuth, getFirebaseIdToken, signOutFromFirebase } from './services/firebase.ts';
import { releaseDeviceSession } from './services/deviceSessionApi.ts';
import { useOverlayScrollLock } from './hooks/useOverlayScrollLock.ts';
import { printerService } from './services/printerService.ts';
import { SessionCompletionToast } from './components/session/SessionCompletionToast.tsx';
import type { FinalizedBillOutcome } from './components/session/EndConfirmModal.tsx';
import {
  buildSessionCompletionToast,
  type SessionCompletionToastPayload,
} from './utils/sessionCompletionToast.ts';

const CustomerDisplay = lazyWithRetry(() =>
  import('./components/display/CustomerDisplay.tsx').then((m) => ({ default: m.CustomerDisplay }))
);
const ActiveSessionsView = lazyWithRetry(() =>
  import('./components/views/ActiveSessionsView.tsx').then((m) => ({ default: m.ActiveSessionsView }))
);
const NextAvailableView = lazyWithRetry(() =>
  import('./components/views/NextAvailableView.tsx').then((m) => ({ default: m.NextAvailableView }))
);
const SessionDetailView = lazyWithRetry(() =>
  import('./components/views/SessionDetailView.tsx').then((m) => ({ default: m.SessionDetailView }))
);
const BookingsView = lazyWithRetry(() =>
  import('./components/views/BookingsView.tsx').then((m) => ({ default: m.BookingsView }))
);
const OperationsBoardView = lazyWithRetry(() =>
  import('./components/views/OperationsBoardView.tsx').then((m) => ({ default: m.OperationsBoardView }))
);
const ConflictsView = lazyWithRetry(() =>
  import('./components/views/ConflictsView.tsx').then((m) => ({ default: m.ConflictsView }))
);
const HistoryView = lazyWithRetry(() =>
  import('./components/views/HistoryView.tsx').then((m) => ({ default: m.HistoryView }))
);
const HistorySessionDetailView = lazyWithRetry(() =>
  import('./components/views/HistorySessionDetailView.tsx').then((m) => ({
    default: m.HistorySessionDetailView,
  }))
);
const HistoryFoodOrdersView = lazyWithRetry(() =>
  import('./components/views/HistoryFoodOrdersView.tsx').then((m) => ({
    default: m.HistoryFoodOrdersView,
  }))
);
const HistoryFoodOrderDetailView = lazyWithRetry(() =>
  import('./components/views/HistoryFoodOrderDetailView.tsx').then((m) => ({
    default: m.HistoryFoodOrderDetailView,
  }))
);
const AvailabilityPlanningView = lazyWithRetry(() =>
  import('./components/views/AvailabilityPlanningView.tsx').then((m) => ({ default: m.AvailabilityPlanningView }))
);
const NewBookingView = lazyWithRetry(() =>
  import('./components/views/NewBookingView.tsx').then((m) => ({ default: m.NewBookingView }))
);
const BookingDetailView = lazyWithRetry(() =>
  import('./components/views/BookingDetailView.tsx').then((m) => ({ default: m.BookingDetailView }))
);
const SettingsView = lazyWithRetry(() =>
  import('./components/views/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const HardwareSettingsView = lazyWithRetry(() =>
  import('./components/views/HardwareSettingsView.tsx').then((m) => ({ default: m.HardwareSettingsView }))
);
const ProfileView = lazyWithRetry(() =>
  import('./components/views/ProfileView.tsx').then((m) => ({ default: m.ProfileView }))
);
const ProfileEditView = lazyWithRetry(() =>
  import('./components/views/ProfileEditView.tsx').then((m) => ({ default: m.ProfileEditView }))
);
const NotificationsSettingsView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.NotificationsSettingsView }))
);
const PreferencesSettingsView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.PreferencesSettingsView }))
);
const SecuritySettingsView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.SecuritySettingsView }))
);
const PaymentMethodsView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.PaymentMethodsView }))
);
const DigitalWalletHomeView = lazyWithRetry(() =>
  import('./components/views/DigitalWalletHomeView.tsx').then((m) => ({
    default: m.DigitalWalletHomeView,
  }))
);
const GamingSetupsManageView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.GamingSetupsManageView }))
);
const DeviceLinksSyncView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.DeviceLinksSyncView }))
);
const HelpSupportView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.HelpSupportView }))
);
const AboutRdView = lazyWithRetry(() =>
  import('./components/views/SettingsSubPages.tsx').then((m) => ({ default: m.AboutRdView }))
);
const DisplaySettingsView = lazyWithRetry(() =>
  import('./components/views/DisplaySettingsView.tsx').then((m) => ({ default: m.DisplaySettingsView }))
);
const PosBillsView = lazyWithRetry(() =>
  import('./components/views/PosBillsView.tsx').then((m) => ({ default: m.PosBillsView }))
);
const SessionFoodView = lazyWithRetry(() =>
  import('./components/views/SessionFoodView.tsx').then((m) => ({ default: m.SessionFoodView }))
);
const FoodMenuManagementView = lazyWithRetry(() =>
  import('./components/views/FoodMenuManagementView.tsx').then((m) => ({ default: m.FoodMenuManagementView }))
);
const StaffAccessManagementView = lazyWithRetry(() =>
  import('./components/views/StaffAccessManagementView.tsx').then((m) => ({
    default: m.StaffAccessManagementView,
  }))
);
const NoPermissionView = lazyWithRetry(() =>
  import('./components/views/NoPermissionView.tsx').then((m) => ({
    default: m.NoPermissionView,
  }))
);
const AnalyticsView = lazyWithRetry(() =>
  import('./components/views/AnalyticsView.tsx').then((m) => ({ default: m.AnalyticsView }))
);
const DesignSystemPreview = lazyWithRetry(() =>
  import('./prototype/DesignSystemPreview.tsx').then((m) => ({ default: m.DesignSystemPreview }))
);

export type AppView = FullAppRoute;

function isPrototypeRoute(): boolean {
  if (!import.meta.env.DEV) return false;
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  return (
    path === '/prototype' ||
    path.startsWith('/prototype/') ||
    hash === 'prototype' ||
    hash.startsWith('prototype/')
  );
}

export default function App() {
  const [isPrototype, setIsPrototype] = useState<boolean>(isPrototypeRoute);

  useEffect(() => {
    const syncPrototypeRoute = () => setIsPrototype(isPrototypeRoute());
    window.addEventListener('popstate', syncPrototypeRoute);
    window.addEventListener('hashchange', syncPrototypeRoute);
    return () => {
      window.removeEventListener('popstate', syncPrototypeRoute);
      window.removeEventListener('hashchange', syncPrototypeRoute);
    };
  }, []);

  if (isPrototype) {
    return (
      <RouteErrorBoundary resetKey="prototype">
        <Suspense fallback={<div style={{ minHeight: '100dvh', background: '#FFF6EE', color: '#24232B', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui, sans-serif' }}>Loading RD GAME ZONE…</div>}>
          <DesignSystemPreview />
        </Suspense>
      </RouteErrorBoundary>
    );
  }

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
      <RouteErrorBoundary resetKey="customer-display">
        <Suspense fallback={<div className="dashboard-access-page dashboard-access-page-loading" style={{ minHeight: '100vh' }}><span>Loading display…</span></div>}>
          <CustomerDisplay />
        </Suspense>
      </RouteErrorBoundary>
    );
  }

  return <DashboardWorkspace />;
}

function isCustomerDisplayRoute(): boolean {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  return path === '/display' || hash === 'display';
}

function getInitialLocationState(): {
  view: FullAppRoute;
  sessionId: string;
  orderId: string;
  bookingId: string;
  billId: string;
} {
  const parsed = parseRouteTarget(window.location.pathname, window.location.hash);
  const querySessionId = new URLSearchParams(window.location.search).get('sessionId') || '';
  return {
    view: parsed.view,
    sessionId: parsed.sessionId || querySessionId,
    orderId: parsed.orderId || '',
    bookingId: parsed.bookingId || '',
    billId: parsed.billId || '',
  };
}

function updateBrowserUrl(view: FullAppRoute, entityId?: string) {
  const targetPath = buildPathForRoute(view, entityId);
  if (
    window.location.pathname !== targetPath &&
    window.location.pathname + window.location.hash !== targetPath
  ) {
    try {
      window.history.pushState({ view, entityId }, '', targetPath);
    } catch {
      window.location.hash = `#/${targetPath.replace(/^\//, '')}`;
    }
  }
}

function DashboardWorkspace() {
  const { role, permissions } = useVerifiedAccountRole();
  const [initialState] = useState(getInitialLocationState);
  const initialResolution = resolveAuthorizedNavigationTarget(role, initialState.view, permissions);
  const [currentView, setCurrentView] = useState<FullAppRoute>(initialResolution.targetView);
  const [deniedRouteView, setDeniedRouteView] = useState<FullAppRoute | null>(
    initialResolution.deniedView,
  );
  const [permissionNotice, setPermissionNotice] = useState<{ id: number; text: string } | null>(() =>
    initialResolution.allowed ? null : { id: 1, text: UNAUTHORIZED_ROUTE_MESSAGE },
  );
  const permissionToastTimerRef = useRef<number | null>(null);
  const [walletReturnRoute, setWalletReturnRoute] = useState<FullAppRoute>('settings');
  const [nextAvailableReturnRoute, setNextAvailableReturnRoute] = useState<FullAppRoute>('sessions');
  const [walletInitialMemberId, setWalletInitialMemberId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string>(initialState.sessionId);
  const [selectedHistoryOrderId, setSelectedHistoryOrderId] = useState<string>(initialState.orderId);
  const [selectedBookingId, setSelectedBookingId] = useState<string>(initialState.bookingId);
  const [selectedPosBillId, setSelectedPosBillId] = useState<string>(initialState.billId);
  const [selectedHistoryRecord, setSelectedHistoryRecord] = useState<HistoryRecord | null>(null);
  const [selectedFoodOrder, setSelectedFoodOrder] = useState<SessionFoodOrderRecord | null>(null);
  const [selectedStationForBooking, setSelectedStationForBooking] = useState<string | undefined>(undefined);
  const [conflictsCount, setConflictsCount] = useState<number>(0);
  const [isPosFocusedFlow, setIsPosFocusedFlow] = useState<boolean>(false);
  const [isOpsDetailOpen, setIsOpsDetailOpen] = useState<boolean>(false);
  const [completionToast, setCompletionToast] = useState<SessionCompletionToastPayload | null>(null);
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

  const showPermissionDeniedNotice = useCallback(() => {
    if (permissionToastTimerRef.current !== null) {
      window.clearTimeout(permissionToastTimerRef.current);
    }
    setPermissionNotice({ id: Date.now(), text: UNAUTHORIZED_ROUTE_MESSAGE });
    permissionToastTimerRef.current = window.setTimeout(() => {
      setPermissionNotice(null);
      permissionToastTimerRef.current = null;
    }, 4200);
  }, []);

  useEffect(() => {
    return () => {
      if (permissionToastTimerRef.current !== null) {
        window.clearTimeout(permissionToastTimerRef.current);
      }
    };
  }, []);

  // Block unauthorized direct URLs immediately without wiping direct route feedback
  useEffect(() => {
    const parsed = parseRouteTarget(window.location.pathname, window.location.hash);
    const resolution = resolveAuthorizedNavigationTarget(role, parsed.view, permissions);
    if (!resolution.allowed) {
      setDeniedRouteView(resolution.deniedView);
      setCurrentView(resolution.targetView);
      showPermissionDeniedNotice();
    } else {
      setDeniedRouteView(null);
    }
  }, [role, permissions, showPermissionDeniedNotice]);

  // URL sync & role enforcement on browser back/forward
  useEffect(() => {
    const handleUrlChange = () => {
      const next = getInitialLocationState();
      const resolution = resolveAuthorizedNavigationTarget(role, next.view, permissions);
      if (!resolution.allowed) {
        setDeniedRouteView(resolution.deniedView);
        setCurrentView(resolution.targetView);
        showPermissionDeniedNotice();
        return;
      }
      setDeniedRouteView(null);
      setCurrentView(next.view);
      if (next.sessionId) {
        setSelectedSessionId(next.sessionId);
      }
      if (next.orderId) {
        setSelectedHistoryOrderId(next.orderId);
      }
      if (next.bookingId) {
        setSelectedBookingId(next.bookingId);
      }
      if (next.billId) {
        setSelectedPosBillId(next.billId);
      }
    };
    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);
    return () => {
      window.removeEventListener('popstate', handleUrlChange);
      window.removeEventListener('hashchange', handleUrlChange);
    };
  }, [role, permissions, showPermissionDeniedNotice]);

  const navigateTo = (view: FullAppRoute | string, entityId?: string) => {
    const target = view as FullAppRoute;
    const resolution = resolveAuthorizedNavigationTarget(role, target, permissions);
    if (!resolution.allowed) {
      setDeniedRouteView(resolution.deniedView);
      setCurrentView(resolution.targetView);
      updateBrowserUrl(resolution.targetView);
      showPermissionDeniedNotice();
      window.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    setDeniedRouteView(null);
    const isOrderRoute = target === 'history-food-order-detail';
    const isBookingRoute = target === 'booking-detail' || target === 'booking-edit';
    const isPosBillRoute = target === 'pos-bill-detail';
    const isSessionRoute =
      target === 'session-food' ||
      target === 'session-detail' ||
      target === 'history-session-detail';

    if (entityId) {
      if (isOrderRoute) {
        setSelectedHistoryOrderId(entityId);
      } else if (isBookingRoute) {
        setSelectedBookingId(entityId);
      } else if (isPosBillRoute) {
        setSelectedPosBillId(entityId);
      } else {
        setSelectedSessionId(entityId);
      }
    }

    const urlEntity = isOrderRoute
      ? entityId ?? selectedHistoryOrderId
      : isBookingRoute
        ? entityId ?? selectedBookingId
        : isPosBillRoute
          ? entityId ?? selectedPosBillId
          : isSessionRoute
            ? entityId ?? selectedSessionId
            : undefined;

    if (target === 'settings-digital-wallet') {
      if (currentView !== 'settings-digital-wallet') {
        setWalletReturnRoute(currentView);
      }
      setWalletInitialMemberId(entityId ?? null);
    } else {
      setWalletInitialMemberId(null);
    }

    if (target === 'next-available' && currentView !== 'next-available') {
      setNextAvailableReturnRoute(currentView);
    }

    setCurrentView(target);
    updateBrowserUrl(target, urlEntity);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  // Supabase Realtime sync for Admin conflict count only.
  useEffect(() => {
    if (role !== 'admin') {
      setConflictsCount(0);
      return;
    }
    const syncConflicts = async () => {
      try {
        const list = await fetchConflictsApi();
        setConflictsCount(list.length);
      } catch {
        // silent fail
      }
    };

    void syncConflicts();
    const socket = getSocket();
    const onConflictsSync = (list: any[]) => {
      if (Array.isArray(list)) {
        setConflictsCount(list.length);
      } else {
        void syncConflicts();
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
  }, [role]);

  const handleOpenBooking = (stationId?: string) => {
    setSelectedStationForBooking(stationId);
    navigateTo('new-session');
  };

  const handleSessionStarted = () => {
    refreshSessions();
    reloadSummary();
  };

  const handleSessionBillFinalized = (outcome: FinalizedBillOutcome) => {
    setCompletionToast(
      buildSessionCompletionToast({
        bill: outcome.bill,
        printStatus: outcome.printStatus,
        errorMessage: outcome.errorMessage,
      }),
    );
    refreshSessions();
    reloadSummary();
    navigateTo('dashboard');
  };

  const handleSignOut = async () => {
    try {
      sessionStorage.setItem('rd_explicit_signout', '1');
      sessionStorage.removeItem('rd_intended_path');
    } catch {
      // ignore storage access errors
    }
    const token = await getFirebaseIdToken(false).catch(() => null);
    await releaseDeviceSession(token).catch(() => undefined);
    await clearProtectedSessionCaches().catch(() => undefined);
    resetSocket();
    await signOutFromFirebase();
  };

  const effectiveView = canRoleAccessRoute(role, currentView, permissions)
    ? currentView
    : getPermittedLandingRoute(role);

  return (
    <MainLayout
      currentView={effectiveView}
      onSelectView={(view) => navigateTo(view)}
      isOnline={systemStatus.isOnline}
      socketConnected={systemStatus.socketConnected}
      activeSessionsCount={sessions.length}
      conflictsCount={role === 'admin' ? conflictsCount : 0}
      onSignOut={handleSignOut}
      forceHideMobileNav={isPosFocusedFlow || (effectiveView === 'operations' && isOpsDetailOpen)}
    >
      <RouteErrorBoundary
        resetKey={`${effectiveView}:${selectedSessionId}:${selectedBookingId}:${selectedPosBillId}:${selectedHistoryOrderId}`}
        onGoHome={() => navigateTo('dashboard')}
      >
        <Suspense fallback={<div className="view-loading-shell" style={{ minHeight: '50vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#856A5F' }}><span>Loading…</span></div>}>
        {deniedRouteView ? (
          <NoPermissionView
            areaTitle="Restricted Section"
            onNavigate={(view) => {
              setDeniedRouteView(null);
              navigateTo(view);
            }}
          />
        ) : (
        <>
        {effectiveView === 'dashboard' && (
          <DashboardView
            systemStatus={systemStatus}
            onNavigate={navigateTo}
            onOpenBooking={handleOpenBooking}
          />
        )}
        {effectiveView === 'sessions' && (
          <ActiveSessionsView
            onNavigate={navigateTo}
            onOpenBooking={handleOpenBooking}
            onOpenFoodItems={(session) => navigateTo('session-food', session.id)}
            onSelectSessionDetail={(id) => navigateTo('session-detail', id)}
            onSessionBillFinalized={handleSessionBillFinalized}
          />
        )}
        {effectiveView === 'session-detail' && (
          <SessionDetailView
            sessionId={selectedSessionId}
            onBack={() => navigateTo('sessions')}
            onOpenFoodItems={(session) => navigateTo('session-food', session.id)}
            onStartSessionForStation={(stationId) => handleOpenBooking(stationId)}
            onBookStation={(stationId) => {
              setBookingPrefill({ stationId });
              navigateTo('new-booking');
            }}
            onSessionBillFinalized={handleSessionBillFinalized}
          />
        )}
        {effectiveView === 'session-food' && (
          <SessionFoodView
            sessionId={selectedSessionId}
            sessions={sessions}
            onBackToSessions={() => navigateTo('sessions')}
            onSessionFoodSaved={() => refreshSessions()}
            onSessionFinalized={() => refreshSessions()}
          />
        )}
        {effectiveView === 'new-session' && (
          <NewSessionView
            onNavigate={navigateTo}
            preselectedStationId={selectedStationForBooking}
            onSessionCreated={handleSessionStarted}
          />
        )}
        {effectiveView === 'next-available' && (
          <NextAvailableView
            onBack={() => navigateTo(nextAvailableReturnRoute)}
            onSessionStarted={() => {
              refreshSessions();
              reloadSummary();
            }}
            onBookingConfirmed={() => {
              refreshSessions();
              reloadSummary();
            }}
          />
        )}
        {effectiveView === 'operations' && (
          <OperationsBoardView
            onNavigate={(view, entityOrPrefill) => {
              if (entityOrPrefill && typeof entityOrPrefill === 'object') {
                if (view === 'new-session') {
                  handleOpenBooking(entityOrPrefill.stationId);
                  return;
                }
                if (view === 'new-booking') {
                  setBookingPrefill(entityOrPrefill);
                  navigateTo('new-booking');
                  return;
                }
              }
              navigateTo(view, typeof entityOrPrefill === 'string' ? entityOrPrefill : undefined);
            }}
            onOpenNewSession={(stationId) => handleOpenBooking(stationId)}
            onOpenNewBooking={(prefill) => {
              setBookingPrefill(prefill);
              navigateTo('new-booking');
            }}
            onSessionChanged={() => {
              refreshSessions();
              reloadSummary();
            }}
            onSessionBillFinalized={handleSessionBillFinalized}
            onDetailOpenChange={setIsOpsDetailOpen}
          />
        )}
        {effectiveView === 'availability' && (
          <AvailabilityPlanningView
            onNavigate={(view, prefill) => {
              if (prefill && typeof prefill === 'object' && prefill.stationId) {
                setSelectedStationForBooking(prefill.stationId);
              }
              if (prefill && typeof prefill === 'object') {
                setBookingPrefill(prefill);
              }
              navigateTo(view, typeof prefill === 'string' ? prefill : undefined);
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
        {effectiveView === 'bookings' && (
          <BookingsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'booking-detail' && (
          <BookingDetailView bookingId={selectedBookingId} onNavigate={navigateTo} />
        )}
        {(effectiveView === 'new-booking' || effectiveView === 'booking-edit') && (
          <NewBookingView
            onNavigate={(view, entityId) => {
              if (view !== 'new-booking') {
                setBookingPrefill(null);
              }
              navigateTo(view, entityId);
            }}
            editBookingId={effectiveView === 'booking-edit' ? selectedBookingId : undefined}
            initialStationId={effectiveView === 'new-booking' ? bookingPrefill?.stationId : undefined}
            initialDate={effectiveView === 'new-booking' ? bookingPrefill?.dateStr : undefined}
            initialStartIso={effectiveView === 'new-booking' ? bookingPrefill?.startIso : undefined}
            initialDuration={effectiveView === 'new-booking' ? bookingPrefill?.durationMinutes : undefined}
            initialPlayers={effectiveView === 'new-booking' ? bookingPrefill?.players : undefined}
            initialSelectedSetups={effectiveView === 'new-booking' ? bookingPrefill?.selectedSetups : undefined}
            onBookingCreated={() => reloadSummary()}
            onPrintBooking={(b) => printerService.printBookingTicket(b)}
          />
        )}
        {effectiveView === 'conflicts' && role === 'admin' && (
          <ConflictsView onNavigate={navigateTo} onOpenBookingModal={() => handleOpenBooking()} />
        )}
        {effectiveView === 'history' && role === 'admin' && (
          <HistoryView
            onNavigate={navigateTo}
            onSelectSession={(record) => setSelectedHistoryRecord(record)}
          />
        )}
        {effectiveView === 'history-session-detail' && role === 'admin' && (
          <HistorySessionDetailView
            sessionId={selectedSessionId}
            initialRecord={selectedHistoryRecord}
            onNavigate={navigateTo}
          />
        )}
        {effectiveView === 'history-food-orders' && role === 'admin' && (
          <HistoryFoodOrdersView
            onNavigate={navigateTo}
            onSelectOrder={(order, record) => {
              setSelectedFoodOrder(order);
              if (record) setSelectedHistoryRecord(record);
            }}
          />
        )}
        {effectiveView === 'history-food-order-detail' && role === 'admin' && (
          <HistoryFoodOrderDetailView
            orderId={selectedHistoryOrderId}
            initialOrder={selectedFoodOrder}
            initialRecord={selectedHistoryRecord}
            onNavigate={navigateTo}
          />
        )}
        {effectiveView === 'analytics' && role === 'admin' && (
          <AnalyticsView onNavigate={navigateTo} />
        )}
        {(effectiveView === 'pos-bills' ||
          effectiveView === 'pos-new-sale' ||
          effectiveView === 'pos-food' ||
          effectiveView === 'pos-cart' ||
          effectiveView === 'pos-checkout' ||
          (role === 'admin' && (
            effectiveView === 'pos-collection' ||
            effectiveView === 'pos-all-bills' ||
            effectiveView === 'pos-bill-detail' ||
            effectiveView === 'pos-financials' ||
            effectiveView === 'pos-financials-food' ||
            effectiveView === 'pos-financials-setup' ||
            effectiveView === 'pos-financials-exports'))) && (
          <PosBillsView
            activeRoute={effectiveView}
            selectedBillId={selectedPosBillId}
            onNavigate={navigateTo}
            onFocusedFlowChange={setIsPosFocusedFlow}
          />
        )}
        {(effectiveView === 'settings' || (effectiveView === 'tools' && role === 'admin')) && (
          <SettingsView
            onNavigate={navigateTo}
            systemStatus={systemStatus}
            onSignOut={handleSignOut}
            conflictsCount={role === 'admin' ? conflictsCount : 0}
          />
        )}
        {effectiveView === 'profile' && (
          <ProfileView
            onNavigate={navigateTo}
            onSignOut={handleSignOut}
            isOnline={systemStatus.isOnline}
          />
        )}
        {effectiveView === 'profile-edit' && (
          <ProfileEditView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-notifications' && (
          <NotificationsSettingsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-preferences' && (
          <PreferencesSettingsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-security' && (
          <SecuritySettingsView onNavigate={navigateTo} onSignOut={handleSignOut} />
        )}
        {effectiveView === 'settings-payments' && role === 'admin' && (
          <PaymentMethodsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-digital-wallet' && role === 'admin' && (
          <DigitalWalletHomeView
            onNavigate={navigateTo}
            onBack={() => {
              setWalletInitialMemberId(null);
              navigateTo(walletReturnRoute);
            }}
            staffUid={firebaseAuth?.currentUser?.uid ?? null}
            initialMemberId={walletInitialMemberId}
          />
        )}
        {effectiveView === 'settings-staff-access' && role === 'admin' && (
          <StaffAccessManagementView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-setups' && role === 'admin' && (
          <GamingSetupsManageView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-devices' && (
          <DeviceLinksSyncView onNavigate={navigateTo} systemStatus={systemStatus} />
        )}
        {effectiveView === 'settings-help' && (
          <HelpSupportView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-about' && (
          <AboutRdView onNavigate={navigateTo} />
        )}
        {effectiveView === 'display' && role === 'admin' && (
          <DisplaySettingsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'settings-hardware' && (
          <HardwareSettingsView onNavigate={navigateTo} />
        )}
        {effectiveView === 'food-menu' && role === 'admin' && (
          <FoodMenuManagementView
            onBack={() => navigateTo('settings')}
            onOpenPos={() => navigateTo('pos-bills')}
          />
        )}
        </>
        )}
      </Suspense>
      </RouteErrorBoundary>
      <SessionCompletionToast
        toast={completionToast}
        onDismiss={() => setCompletionToast(null)}
      />
      {permissionNotice && typeof document !== 'undefined' && createPortal(
        <div
          key={permissionNotice.id}
          role="alert"
          aria-live="assertive"
          data-testid="permission-denied-toast"
          className="rd-stitch-toast is-warning"
          onClick={() => setPermissionNotice(null)}
        >
          <div className="rd-stitch-toast-left">
            <AlertTriangle size={17} color="#FFAA65" aria-hidden="true" />
            <span className="rd-stitch-toast-msg">{permissionNotice.text}</span>
          </div>
        </div>,
        document.body,
      )}
    </MainLayout>
  );
}
