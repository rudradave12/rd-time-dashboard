import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  Eye,
  EyeOff,
  HelpCircle,
  LockKeyhole,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import { NotFoundView } from '../views/NotFoundView.tsx';
import {
  firebaseAuth,
  firebaseAuthPersistenceReady,
  getFirebaseIdToken,
  getFirebaseIdTokenResult,
  signInWithFirebaseEmailPassword,
  signOutFromFirebase,
} from '../../services/firebase.ts';
import {
  checkOrClaimDeviceSession,
  clearDeviceSessionState,
  SESSION_SUPERSEDED_MESSAGE,
  takeoverDeviceSession,
  verifyDeviceSessionHeartbeat,
} from '../../services/deviceSessionApi.ts';
import { fetchBackendCapabilities } from '../../services/capabilitiesService.ts';
import {
  DeviceTakeoverConfirm,
  type DeviceTakeoverConflict,
} from './DeviceTakeoverConfirm.tsx';
import {
  classifyFirebaseSignInError,
} from '../../services/staffRoleModel.ts';
import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  EMPTY_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  type StaffAccessPermissions,
} from '@rd-dashboard/shared';
import {
  createStaffAuthRoleContextValue,
  getVerifiedRoleLabel,
  resolveVerifiedFirebaseAccountRole,
  StaffAuthRoleContext,
  type VerifiedAccountRole,
} from '../../services/staffRoleService.ts';
import { fetchCurrentStaffAccessProfile } from '../../services/staffAccessApi.ts';
import {
  bindCrossTabDeploymentLogoutListener,
  broadcastCrossTabDeploymentLogout,
  clearProtectedSessionCaches,
  subscribeToDeploymentInvalidation,
} from '../../services/sessionCacheCleaner.ts';
import { DEPLOYMENT_INVALIDATED_MESSAGE, sanitizeStaffPermissions } from '../../utils/staffAccessModel.ts';
import { resetSocket } from '../../services/socket.ts';
import { onIdTokenChanged, type User } from 'firebase/auth';
import { validateLoginCredentials } from '../../prototype/authLogic.ts';

const WELCOME_SLIDES = [
  {
    id: 'timers',
    eyebrow: 'Live Floor Control',
    title: 'Track every console and timer in real time',
    body: 'Monitor active setups, open timers, and upcoming reservations from one clear counter workspace.',
  },
  {
    id: 'pos',
    eyebrow: 'Food & Counter POS',
    title: 'Attach snacks and settle Cash or UPI cleanly',
    body: 'Manage session food orders, counter bills, split payments, and 58mm receipts without friction.',
  },
  {
    id: 'insights',
    eyebrow: 'Bookings & Analytics',
    title: 'Stay ahead of peak hours and daily totals',
    body: 'Check live availability, resolve schedule overlaps, and review real revenue trends in seconds.',
  },
] as const;

type AuthState = 'loading' | 'authenticated' | 'unauthenticated';

const INTENDED_PATH_KEY = 'rd_intended_path';

export function getNormalizedRoutePath(): string {
  if (typeof window === 'undefined') return '/';
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const hash = window.location.hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  if (hash) {
    return `/${hash}`;
  }
  return path;
}

export function isPublicDisplayRoute(): boolean {
  const normalized = getNormalizedRoutePath();
  return normalized === '/display';
}

export function isLegitimateAppRoute(rawPath?: string): boolean {
  const path = rawPath ? (rawPath.toLowerCase().replace(/\/+$/, '') || '/') : getNormalizedRoutePath();
  const clean = path.replace(/^\//, '');

  if (path === '/' || path === '/login' || path === '/display' || path === '/tv-display') {
    return true;
  }

  const validSections = [
    'dashboard',
    'sessions',
    'active-sessions',
    'sessions/new',
    'new-session',
    'sessions/next-available',
    'next-available',
    'next-free',
    'bookings',
    'bookings/new',
    'new-booking',
    'advanced-booking',
    'availability',
    'live-availability',
    'operations',
    'operations-board',
    'conflicts',
    'history',
    'history/food-orders',
    'analytics',
    'business-analytics',
    'pos-bills',
    'pos',
    'pos/new',
    'pos/new-sale',
    'pos-new-sale',
    'pos/collection',
    'pos-collection',
    'pos/bills',
    'pos/all-bills',
    'pos-all-bills',
    'pos/food',
    'pos-food',
    'pos/cart',
    'pos-cart',
    'pos/checkout',
    'pos-checkout',
    'pos/financials',
    'pos-financials',
    'pos/financials/food-revenue',
    'pos-financials-food',
    'pos/financials/setup-revenue',
    'pos-financials-setup',
    'pos/financials/exports',
    'pos-financials-exports',
    'tools',
    'more',
    'profile',
    'profile/edit',
    'profile-edit',
    'account',
    'account/edit',
    'settings',
    'settings/food-menu',
    'food-menu',
    'settings/hardware',
    'settings/printer',
    'hardware',
    'settings/notifications',
    'settings/preferences',
    'settings/security',
    'settings/payments',
    'settings/payments/add-card',
    'settings/add-card',
    'settings/digital-wallet',
    'digital-wallet',
    'settings/setups',
    'settings/staff-access',
    'staff-access',
    'settings/devices',
    'settings/help',
    'settings/about',
  ];

  if (validSections.includes(clean)) {
    return true;
  }

  return (
    clean === 'session-food' ||
    /^sessions\/[^/]+\/food$/.test(clean) ||
    /^sessions\/[^/]+$/.test(clean) ||
    /^setups\/[^/]+$/.test(clean) ||
    /^bookings\/[^/]+\/edit$/.test(clean) ||
    /^bookings\/[^/]+$/.test(clean) ||
    /^history\/sessions\/[^/]+$/.test(clean) ||
    /^history\/food-orders\/[^/]+$/.test(clean) ||
    /^pos\/bills\/[^/]+$/.test(clean)
  );
}

/**
 * Save the current path as the intended deep-link destination so we can
 * redirect back after a successful login.
 */
function saveIntendedPath(): void {
  try {
    if (sessionStorage.getItem('rd_explicit_signout') === '1') {
      sessionStorage.removeItem('rd_explicit_signout');
      sessionStorage.removeItem(INTENDED_PATH_KEY);
      return;
    }
  } catch {
    // sessionStorage may be blocked in some contexts; fail silently
  }

  const path = window.location.pathname + window.location.search + window.location.hash;
  const clean = getNormalizedRoutePath();
  if (
    clean !== '/' &&
    clean !== '/login' &&
    !isPublicDisplayRoute() &&
    isLegitimateAppRoute(clean)
  ) {
    try {
      sessionStorage.setItem(INTENDED_PATH_KEY, path);
    } catch {
      // sessionStorage may be blocked in some contexts; fail silently
    }
  }
}

function consumeIntendedPath(): string {
  try {
    const saved = sessionStorage.getItem(INTENDED_PATH_KEY);
    sessionStorage.removeItem(INTENDED_PATH_KEY);
    return saved || '/';
  } catch {
    return '/';
  }
}

/**
 * Verify that the Firebase token carries the technical Supabase database role
 * claim (`role: 'authenticated'`) needed by PostgREST. No application-level
 * staff/admin/owner roles are required.
 */
function hasAuthenticatedFirebaseClaim(claims: Record<string, unknown>): boolean {
  return claims.role === 'authenticated';
}

async function shouldFailClosedOnUnavailableDeviceSession(): Promise<boolean> {
  if (String(import.meta.env.VITE_REQUIRE_PERSISTENT_DEVICE_SESSIONS || '').trim().toLowerCase() === 'true') {
    return true;
  }
  const caps = await fetchBackendCapabilities({ forceRefresh: false }).catch(() => null);
  return Boolean(caps?.deviceSessionsPersistent);
}

function signInErrorMessage(reason: unknown): string {
  return classifyFirebaseSignInError(reason);
}

interface DashboardAccessGateProps {
  children: ReactNode;
}

export function DashboardAccessGate({ children }: DashboardAccessGateProps) {
  const [isDisplayRoute, setIsDisplayRoute] = useState(isPublicDisplayRoute);
  const [authState, setAuthState] = useState<AuthState>('loading');
  const [authError, setAuthError] = useState<string | null>(null);

  // Welcome & Login form state
  const [authStep, setAuthStep] = useState<'welcome' | 'login'>(() =>
    getNormalizedRoutePath() === '/login' ? 'login' : 'welcome',
  );
  const [slideIndex, setSlideIndex] = useState(0);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [helpOpen, setHelpOpen] = useState(false);
  const [takeoverConflict, setTakeoverConflict] = useState<DeviceTakeoverConflict | null>(null);
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [takeoverError, setTakeoverError] = useState<string | null>(null);
  const [verifiedRole, setVerifiedRole] = useState<VerifiedAccountRole | null>(null);
  const [verifiedPermissions, setVerifiedPermissions] = useState<StaffAccessPermissions>(EMPTY_STAFF_PERMISSIONS);
  const [globalDeploymentGeneration, setGlobalDeploymentGeneration] = useState<number>(0);

  // Track whether we've already saved the intended path this session
  const didSaveIntendedPath = useRef(false);
  const takeoverPendingRef = useRef(false);
  const signInInProgressRef = useRef(false);
  const lastVerifiedTokenRef = useRef<string | null>(null);
  const pendingReauthMessageRef = useRef<string | null>(null);
  const logoutInProgressRef = useRef(false);

  const performForcedReauthLogout = async (
    reasonMessage: string,
    options: { readonly broadcast?: boolean } = {},
  ) => {
    if (logoutInProgressRef.current) return;
    logoutInProgressRef.current = true;
    const message = reasonMessage.trim() || DEPLOYMENT_INVALIDATED_MESSAGE;
    pendingReauthMessageRef.current = message;
    try {
      lastVerifiedTokenRef.current = null;
      takeoverPendingRef.current = false;
      clearDeviceSessionState();
      resetSocket();
      await clearProtectedSessionCaches().catch(() => undefined);
      if (options.broadcast) {
        broadcastCrossTabDeploymentLogout(message);
      }
      await signOutFromFirebase().catch(() => undefined);
      setVerifiedRole(null);
      setVerifiedPermissions(EMPTY_STAFF_PERMISSIONS);
      setTakeoverConflict(null);
      setAuthState('unauthenticated');
      setAuthStep('login');
      setAuthError(message);
    } finally {
      logoutInProgressRef.current = false;
    }
  };

  useEffect(() => {
    if (isDisplayRoute) return;
    const handleInvalidated = (message: string) => {
      void performForcedReauthLogout(message, { broadcast: true });
    };
    const handleCrossTab = (message: string) => {
      void performForcedReauthLogout(message, { broadcast: false });
    };
    const unsubLocal = subscribeToDeploymentInvalidation(handleInvalidated);
    const unsubCross = bindCrossTabDeploymentLogoutListener(handleCrossTab);
    return () => {
      unsubLocal();
      unsubCross();
    };
  }, [isDisplayRoute]);

  // Track URL changes to respond to navigation to/from /display
  useEffect(() => {
    const updateRoute = () => setIsDisplayRoute(isPublicDisplayRoute());
    updateRoute();
    window.addEventListener('popstate', updateRoute);
    window.addEventListener('hashchange', updateRoute);
    return () => {
      window.removeEventListener('popstate', updateRoute);
      window.removeEventListener('hashchange', updateRoute);
    };
  }, []);

  /**
   * Core Firebase auth listener (`onIdTokenChanged`).
   *
   * Waits for `firebaseAuthPersistenceReady` before subscribing so that the
   * IndexedDB-persisted session is fully hydrated first, and re-runs
   * verification whenever ID tokens or custom claims refresh.
   */
  useEffect(() => {
    if (isDisplayRoute) return;

    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    const initAuthGate = async () => {
      if (import.meta.env.DEV) {
        const { getActiveDevAuthFixture } = await import('../../services/devAuthFixture.ts');
        if (disposed) return;
        const fixture = getActiveDevAuthFixture();
        if (fixture) {
          if (fixture.unknownUid || !fixture.role) {
            lastVerifiedTokenRef.current = null;
            resetSocket();
            setVerifiedRole(null);
            setVerifiedPermissions(EMPTY_STAFF_PERMISSIONS);
            setAuthState('unauthenticated');
            setAuthStep('login');
            setAuthError('This account is not approved for dashboard access.');
            return;
          }
          setVerifiedRole(fixture.role);
          setVerifiedPermissions(
            fixture.role === 'admin'
              ? FULL_ADMIN_STAFF_PERMISSIONS
              : fixture.permissions
                ? sanitizeStaffPermissions(fixture.permissions, EMPTY_STAFF_PERMISSIONS)
                : DEFAULT_NEW_STAFF_PERMISSIONS,
          );
          if (fixture.deviceConflict) {
            takeoverPendingRef.current = true;
            setTakeoverConflict(fixture.deviceConflict);
            setTakeoverError(null);
            setAuthState('unauthenticated');
            return;
          }
          takeoverPendingRef.current = false;
          setTakeoverConflict(null);
          setAuthState('authenticated');
          setAuthError(null);
          return;
        }
      }

      const handleUserChange = async (user: User | null) => {
        if (disposed) return;

        // Avoid overlapping role checks or premature signOut while handleSignIn
        // owns the explicit sign-in and force-refresh flow.
        if (signInInProgressRef.current) {
          return;
        }

        if (!user) {
          // Firebase confirmed: no authenticated session
          lastVerifiedTokenRef.current = null;
          resetSocket();
          if (!disposed) {
            setVerifiedRole(null);
            setAuthState('unauthenticated');
            if (pendingReauthMessageRef.current) {
              setAuthStep('login');
            }
            setAuthError(pendingReauthMessageRef.current);
          }
          return;
        }

        // Firebase confirmed a signed-in user — verify non-anonymous identity & technical Postgres role claim
        try {
          if (user.isAnonymous || !user.uid) {
            resetSocket();
            await signOutFromFirebase().catch(() => undefined);
            setVerifiedRole(null);
            setAuthState('unauthenticated');
            setAuthError('Anonymous sessions cannot access the RD Game Zone dashboard. Sign in with a Firebase account.');
            return;
          }

          const tokenResult = await user.getIdTokenResult();
          if (disposed) return;

          if (!tokenResult || !hasAuthenticatedFirebaseClaim(tokenResult.claims)) {
            lastVerifiedTokenRef.current = null;
            resetSocket();
            clearDeviceSessionState();
            await signOutFromFirebase().catch(() => undefined);
            setVerifiedRole(null);
            setAuthState('unauthenticated');
            setAuthError(
              'This Firebase account is missing the required Supabase authenticated token claim for RD Game Zone Dashboard.'
            );
            return;
          }

          const tokenKey = `${user.uid}:${tokenResult.token}`;
          const alreadyVerifiedSameToken = lastVerifiedTokenRef.current === tokenKey;

          // Verify allowlisted application role via `public.rd_get_current_firebase_role()`
          const roleResult = await resolveVerifiedFirebaseAccountRole({
            idToken: tokenResult.token,
            refreshToken: () => getFirebaseIdToken(true),
          });
          if (disposed) return;
          if (!roleResult.allowed || !roleResult.role) {
            lastVerifiedTokenRef.current = null;
            resetSocket();
            clearDeviceSessionState();
            const resolvedMessage =
              roleResult.code === 'DEPLOYMENT_INVALIDATED'
                ? DEPLOYMENT_INVALIDATED_MESSAGE
                : (roleResult.error || 'This account is not approved for dashboard access.');
            if (roleResult.code === 'DEPLOYMENT_INVALIDATED') {
              pendingReauthMessageRef.current = DEPLOYMENT_INVALIDATED_MESSAGE;
              await clearProtectedSessionCaches().catch(() => undefined);
              broadcastCrossTabDeploymentLogout(DEPLOYMENT_INVALIDATED_MESSAGE);
            }
            await signOutFromFirebase().catch(() => undefined);
            setVerifiedRole(null);
            setVerifiedPermissions(EMPTY_STAFF_PERMISSIONS);
            setAuthState('unauthenticated');
            setAuthStep('login');
            setAuthError(resolvedMessage);
            return;
          }

          if (roleResult.role === 'staff') {
            await clearProtectedSessionCaches().catch(() => undefined);
          }

          const accessProfile = await fetchCurrentStaffAccessProfile().catch(() => null);
          if (disposed) return;

          setVerifiedRole(roleResult.role);
          setVerifiedPermissions(
            roleResult.role === 'admin'
              ? FULL_ADMIN_STAFF_PERMISSIONS
              : accessProfile
                ? sanitizeStaffPermissions(accessProfile, EMPTY_STAFF_PERMISSIONS)
                : EMPTY_STAFF_PERMISSIONS,
          );
          if (accessProfile) {
            setGlobalDeploymentGeneration(accessProfile.globalDeploymentGeneration || 0);
          }

          if (takeoverPendingRef.current) {
            return;
          }

          if (!alreadyVerifiedSameToken) {
            const check = await checkOrClaimDeviceSession(tokenResult.token);
            if (disposed) return;

            if (check.status === 'UNAUTHORIZED') {
              lastVerifiedTokenRef.current = null;
              resetSocket();
              clearDeviceSessionState();
              const resolvedMessage =
                check.code === 'DEPLOYMENT_INVALIDATED'
                  ? DEPLOYMENT_INVALIDATED_MESSAGE
                  : (check.reason || 'This account is not authorized for dashboard access.');
              if (check.code === 'DEPLOYMENT_INVALIDATED') {
                pendingReauthMessageRef.current = DEPLOYMENT_INVALIDATED_MESSAGE;
                await clearProtectedSessionCaches().catch(() => undefined);
                broadcastCrossTabDeploymentLogout(resolvedMessage);
              }
              await signOutFromFirebase().catch(() => undefined);
              setVerifiedRole(null);
              setVerifiedPermissions(EMPTY_STAFF_PERMISSIONS);
              setAuthState('unauthenticated');
              setAuthStep('login');
              setAuthError(resolvedMessage);
              return;
            }

            if (check.status === 'UNAVAILABLE' && (await shouldFailClosedOnUnavailableDeviceSession())) {
              lastVerifiedTokenRef.current = null;
              resetSocket();
              clearDeviceSessionState();
              await signOutFromFirebase().catch(() => undefined);
              setVerifiedRole(null);
              setAuthState('unauthenticated');
              setAuthStep('login');
              setAuthError('Single-active-device session verification is temporarily unavailable. Please try again.');
              return;
            }

            if (check.status === 'CONFLICT') {
              lastVerifiedTokenRef.current = null;
              resetSocket();
              takeoverPendingRef.current = true;
              setTakeoverConflict({
                activeDeviceLabel: check.activeDeviceLabel,
                lastActiveAtIso: check.lastActiveAtIso,
              });
              setTakeoverError(null);
              setAuthState('unauthenticated');
              return;
            }
            if ((check.status === 'CLAIMED' || check.status === 'ACTIVE_SAME_DEVICE') && check.refreshIdToken) {
              const refreshedToken = await getFirebaseIdToken(true).catch(() => null);
              lastVerifiedTokenRef.current = refreshedToken ? `${user.uid}:${refreshedToken}` : tokenKey;
            } else {
              lastVerifiedTokenRef.current = tokenKey;
            }
          }

          setTakeoverConflict(null);
          setAuthState('authenticated');
          setAuthError(null);
        } catch (reason) {
          if (disposed) return;
          lastVerifiedTokenRef.current = null;
          resetSocket();
          setAuthState('unauthenticated');
          setAuthError(
            reason instanceof Error
              ? reason.message
              : 'Could not verify the secure dashboard session.'
          );
        }
      };

      // If Firebase is not configured in this environment, resolve cleanly to the
      // unauthenticated sign-in screen with an actionable setup notice.
      if (!firebaseAuth) {
        setAuthError('Cloud sign-in is not configured yet. Add VITE_FIREBASE_* and VITE_SUPABASE_* environment variables to enable staff login.');
        setAuthState('unauthenticated');
        return;
      }

      const activeFirebaseAuth = firebaseAuth;

      // Hydrate Firebase persistence before subscribing to auth & ID token changes
      await firebaseAuthPersistenceReady;
      if (disposed) return;
      unsubscribe = onIdTokenChanged(activeFirebaseAuth, (user) => {
        void handleUserChange(user);
      });
    };

    void initAuthGate().catch(() => {
      if (!disposed) {
        setAuthError('Secure browser session storage is unavailable on this device.');
        setAuthState('unauthenticated');
      }
    });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [isDisplayRoute]);

  // Periodically verify this device still owns the active session & has not been invalidated by a deploy.
  useEffect(() => {
    if (isDisplayRoute || authState !== 'authenticated') return;

    let cancelled = false;
    const checkActiveSession = async () => {
      const token = await getFirebaseIdToken(false);
      if (!token || cancelled) return;
      const status = await verifyDeviceSessionHeartbeat(token);
      if (cancelled) return;

      if (status.superseded || status.deploymentInvalidated) {
        const msg = status.deploymentInvalidated
          ? (status.message || DEPLOYMENT_INVALIDATED_MESSAGE)
          : (status.message || SESSION_SUPERSEDED_MESSAGE);
        await performForcedReauthLogout(msg, { broadcast: Boolean(status.deploymentInvalidated) });
        return;
      }

      if (verifiedRole === 'staff') {
        const latestProfile = await fetchCurrentStaffAccessProfile().catch(() => null);
        if (!cancelled && latestProfile) {
          if (
            globalDeploymentGeneration > 0 &&
            latestProfile.globalDeploymentGeneration > globalDeploymentGeneration
          ) {
            await performForcedReauthLogout(DEPLOYMENT_INVALIDATED_MESSAGE, { broadcast: true });
            return;
          }
          setVerifiedPermissions(sanitizeStaffPermissions(latestProfile, EMPTY_STAFF_PERMISSIONS));
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void checkActiveSession();
    }, 30_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkActiveSession();
      }
    };
    const onFocus = () => {
      void checkActiveSession();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [isDisplayRoute, authState, verifiedRole, globalDeploymentGeneration]);

  // Handle route transitions for unauthenticated / authenticated states
  useEffect(() => {
    const cleanPath = getNormalizedRoutePath();

    if (authState === 'unauthenticated') {
      // If user is on an unknown path (e.g. /random-test-route), let 404 render
      if (!isLegitimateAppRoute(cleanPath)) {
        return;
      }

      // If user is on root '/' or '/login' or public display, do NOT redirect away!
      if (cleanPath === '/' || cleanPath === '/login' || isPublicDisplayRoute()) {
        return;
      }

      // If on a protected legitimate route (/dashboard, /active-sessions, /tv-display, etc.):
      if (!didSaveIntendedPath.current) {
        didSaveIntendedPath.current = true;
        saveIntendedPath();
      }
      try {
        window.history.replaceState(null, '', '/login');
      } catch {
        // fallback
      }
    }

    if (authState === 'authenticated') {
      didSaveIntendedPath.current = false;
      // If user is logged in and navigates to /login, redirect to intended path or /dashboard
      if (cleanPath === '/login') {
        const destination = consumeIntendedPath();
        const target = (destination && destination !== '/' && destination !== '/login') ? destination : '/dashboard';
        try {
          window.history.replaceState(null, '', target);
        } catch {
          // fallback
        }
      }
    }
  }, [authState]);

  const handleSignIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const validation = validateLoginCredentials(email, password);
    if (!validation.valid) {
      setFieldErrors({
        ...(validation.emailError ? { email: validation.emailError } : {}),
        ...(validation.passwordError ? { password: validation.passwordError } : {}),
      });
      return;
    }

    signInInProgressRef.current = true;
    setFieldErrors({});
    setSubmitting(true);
    setAuthError(null);

    try {
      const user = await signInWithFirebaseEmailPassword(email.trim(), password);
      if (!user || user.isAnonymous || !user.uid) {
        throw new Error('Anonymous accounts are not permitted. Sign in with a registered staff account.');
      }
      // Force-refresh token to ensure technical database claim is present
      const tokenResult = await getFirebaseIdTokenResult(true);
      if (!tokenResult || !hasAuthenticatedFirebaseClaim(tokenResult.claims)) {
        await signOutFromFirebase().catch(() => undefined);
        throw new Error(
          'This account does not have dashboard access enabled. Contact your manager to verify staff permissions.',
        );
      }

      // Verify allowlisted application role (`admin` | `staff`) from Supabase
      // using the exact verified Firebase ID token.
      const roleResult = await resolveVerifiedFirebaseAccountRole({
        idToken: tokenResult.token,
        refreshToken: () => getFirebaseIdToken(true),
      });
      if (!roleResult.allowed || !roleResult.role) {
        resetSocket();
        clearDeviceSessionState();
        await signOutFromFirebase().catch(() => undefined);
        setVerifiedRole(null);
        setVerifiedPermissions(EMPTY_STAFF_PERMISSIONS);
        throw new Error(
          roleResult.error || 'This account is not approved for RD Game Zone dashboard access.',
        );
      }
      if (roleResult.role === 'staff') {
        await clearProtectedSessionCaches().catch(() => undefined);
      }
      const accessProfile = await fetchCurrentStaffAccessProfile().catch(() => null);
      setVerifiedRole(roleResult.role);
      setVerifiedPermissions(
        roleResult.role === 'admin'
          ? FULL_ADMIN_STAFF_PERMISSIONS
          : accessProfile
            ? sanitizeStaffPermissions(accessProfile, EMPTY_STAFF_PERMISSIONS)
            : EMPTY_STAFF_PERMISSIONS,
      );
      if (accessProfile) {
        setGlobalDeploymentGeneration(accessProfile.globalDeploymentGeneration || 0);
      }

      const sessionCheck = await checkOrClaimDeviceSession(tokenResult.token);
      if (sessionCheck.status === 'UNAUTHORIZED') {
        lastVerifiedTokenRef.current = null;
        resetSocket();
        clearDeviceSessionState();
        await signOutFromFirebase().catch(() => undefined);
        setVerifiedRole(null);
        throw new Error(sessionCheck.reason || 'This account is not approved for dashboard access.');
      }
      if (sessionCheck.status === 'UNAVAILABLE' && (await shouldFailClosedOnUnavailableDeviceSession())) {
        lastVerifiedTokenRef.current = null;
        resetSocket();
        clearDeviceSessionState();
        await signOutFromFirebase().catch(() => undefined);
        setVerifiedRole(null);
        throw new Error('Single-active-device session verification is temporarily unavailable. Please try again.');
      }
      if (sessionCheck.status === 'CONFLICT') {
        lastVerifiedTokenRef.current = null;
        resetSocket();
        takeoverPendingRef.current = true;
        setTakeoverConflict({
          activeDeviceLabel: sessionCheck.activeDeviceLabel,
          lastActiveAtIso: sessionCheck.lastActiveAtIso,
        });
        setTakeoverError(null);
        setAuthError(null);
        setAuthState('unauthenticated');
        return;
      }
      if ((sessionCheck.status === 'CLAIMED' || sessionCheck.status === 'ACTIVE_SAME_DEVICE') && sessionCheck.refreshIdToken) {
        const refreshedToken = await getFirebaseIdToken(true).catch(() => null);
        lastVerifiedTokenRef.current = refreshedToken ? `${user.uid}:${refreshedToken}` : `${user.uid}:${tokenResult.token}`;
      } else {
        lastVerifiedTokenRef.current = `${user.uid}:${tokenResult.token}`;
      }

      // Auth successful — redirect to originally intended path (or /dashboard)
      const destination = consumeIntendedPath();
      const target = (destination && destination !== '/' && destination !== '/login') ? destination : '/dashboard';
      try {
        window.history.replaceState(null, '', target);
      } catch {
        // fallback — leave at current URL
      }
      resetSocket();
      pendingReauthMessageRef.current = null;
      setTakeoverConflict(null);
      setAuthState('authenticated');
      setAuthError(null);
    } catch (reason) {
      setAuthState('unauthenticated');
      setAuthError(signInErrorMessage(reason));
    } finally {
      signInInProgressRef.current = false;
      setPassword('');
      setSubmitting(false);
    }
  };

  const handleCancelTakeover = async () => {
    setTakeoverBusy(true);
    setTakeoverError(null);
    try {
      clearDeviceSessionState();
      resetSocket();
      await signOutFromFirebase().catch(() => undefined);
    } finally {
      takeoverPendingRef.current = false;
      pendingReauthMessageRef.current = null;
      setTakeoverConflict(null);
      setTakeoverBusy(false);
      setAuthState('unauthenticated');
      setAuthStep('login');
      setAuthError(null);
    }
  };

  const handleConfirmTakeover = async () => {
    setTakeoverBusy(true);
    setTakeoverError(null);
    try {
      if (import.meta.env.DEV) {
        const { getActiveDevAuthFixture, clearDevAuthFixtureConflict } = await import('../../services/devAuthFixture.ts');
        const fixture = getActiveDevAuthFixture();
        if (fixture) {
          clearDevAuthFixtureConflict();
          takeoverPendingRef.current = false;
          setTakeoverConflict(null);
          setAuthState('authenticated');
          setAuthError(null);
          return;
        }
      }
      const token = await getFirebaseIdToken(true);
      if (!token) {
        setTakeoverError('Your sign-in session expired. Please sign in again.');
        return;
      }
      const outcome = await takeoverDeviceSession(token);
      if (outcome.status === 'ERROR') {
        setTakeoverError(outcome.error);
        return;
      }

      if (outcome.reauthRequired) {
        // Refresh-token revocation invalidates pre-takeover tokens on all devices,
        // including this one. Keep `rd_device_session_id` in localStorage so the
        // fresh sign-in immediately claims `ACTIVE_SAME_DEVICE`.
        const reauthMsg =
          outcome.message
          || 'Previous device signed out and tokens were revoked. Please sign in again on this device to complete the switch.';
        pendingReauthMessageRef.current = reauthMsg;
        lastVerifiedTokenRef.current = null;
        resetSocket();
        await signOutFromFirebase().catch(() => undefined);
        takeoverPendingRef.current = false;
        setTakeoverConflict(null);
        setVerifiedRole(null);
        setAuthState('unauthenticated');
        setAuthStep('login');
        setAuthError(reauthMsg);
        return;
      }

      const destination = consumeIntendedPath();
      const target = (destination && destination !== '/' && destination !== '/login') ? destination : '/dashboard';
      try {
        window.history.replaceState(null, '', target);
      } catch {
        // fallback
      }
      takeoverPendingRef.current = false;
      setTakeoverConflict(null);
      resetSocket();
      setAuthState('authenticated');
      setAuthError(null);
    } finally {
      setTakeoverBusy(false);
    }
  };

  // ─── Public display route: bypass all auth ───────────────────────────────
  if (isDisplayRoute) return <>{children}</>;

  // ─── Loading state: Firebase not yet resolved ─────────────────────────────
  // CRITICAL: Never render protected content before auth is resolved.
  if (authState === 'loading') {
    return (
      <main
        className="rd-auth-prod-page"
        aria-live="polite"
        aria-label="Checking authentication"
      >
        <section className="rd-auth-prod-frame">
          <div className="rd-auth-prod-card" style={{ alignItems: 'center', textAlign: 'center', padding: '2.25rem 1.5rem' }}>
            <div className="rd-auth-prod-logo" style={{ width: 52, height: 52, borderRadius: 14, background: 'transparent', overflow: 'hidden' }}>
              <RdBrandIcon size={52} withOuterFrame={false} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 900 }}>RD GAME ZONE</h1>
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.88rem', color: 'var(--rd-ink-muted)' }}>
                Checking your staff session…
              </p>
            </div>
          </div>
        </section>
      </main>
    );
  }

  // ─── Unknown route check: render 404 for arbitrary paths ─────────────────
  const currentNormalized = getNormalizedRoutePath();
  if (!isLegitimateAppRoute(currentNormalized)) {
    return <NotFoundView isAuthenticated={authState === 'authenticated'} />;
  }

  // ─── Second-device active session confirmation ───────────────────────────
  if (takeoverConflict) {
    return (
      <DeviceTakeoverConfirm
        conflict={takeoverConflict}
        busy={takeoverBusy}
        error={takeoverError}
        onCancel={() => {
          void handleCancelTakeover();
        }}
        onContinueHere={() => {
          void handleConfirmTakeover();
        }}
      />
    );
  }

  // ─── Authenticated: render the protected application ─────────────────────
  if (authState === 'authenticated' && verifiedRole) {
    return (
      <StaffAuthRoleContext.Provider
        value={createStaffAuthRoleContextValue({
          role: verifiedRole,
          roleLabel: getVerifiedRoleLabel(verifiedRole),
          permissions: verifiedPermissions,
          globalDeploymentGeneration,
          forceDeploymentLogout: (msg) =>
            performForcedReauthLogout(msg || DEPLOYMENT_INVALIDATED_MESSAGE, { broadcast: true }),
        })}
      >
        {children}
      </StaffAuthRoleContext.Provider>
    );
  }

  const activeSlide = WELCOME_SLIDES[slideIndex] || WELCOME_SLIDES[0];

  // ─── Unauthenticated: Pre-Login Welcome & Staff Login ────────────────────
  return (
    <main className="rd-auth-prod-page">
      <section className="rd-auth-prod-frame" aria-labelledby="rd-auth-heading">
        {authStep === 'welcome' ? (
          <div className="rd-auth-prod-card">
            <div className="rd-auth-prod-brand">
              <div className="rd-auth-prod-brand-left">
                <div className="rd-auth-prod-logo" style={{ background: 'transparent', overflow: 'hidden' }}>
                  <RdBrandIcon size={40} withOuterFrame={false} />
                </div>
                <div>
                  <strong style={{ display: 'block', fontFamily: 'var(--rd-font-display)', fontSize: '1.02rem', color: 'var(--rd-ink)' }}>
                    RD GAME ZONE
                  </strong>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--rd-ink-subtle)' }}>
                    Gaming Lounge Workspace
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="rd-auth-prod-link"
                onClick={() => setAuthStep('login')}
              >
                Skip
              </button>
            </div>

            <div className="rd-auth-prod-emblem rd-auth-prod-hero">
              <img
                src="/assets/rd-signin-gaming-lounge.webp"
                alt="Modern matte-charcoal wireless gaming controller on a warm cream lounge desk"
                referrerPolicy="no-referrer"
              />
            </div>

            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              <span className="dashboard-kicker" style={{ fontSize: '0.72rem' }}>
                {activeSlide.eyebrow}
              </span>
              <h1 id="rd-auth-heading" style={{ margin: 0, fontSize: '1.48rem', fontWeight: 900, lineHeight: 1.2 }}>
                {activeSlide.title}
              </h1>
              <p style={{ margin: 0, fontSize: '0.89rem', color: 'var(--rd-ink-muted)', lineHeight: 1.5 }}>
                {activeSlide.body}
              </p>
            </div>

            <div className="rd-auth-prod-dots" role="tablist" aria-label="Welcome highlights">
              {WELCOME_SLIDES.map((slide, index) => (
                <button
                  key={slide.id}
                  type="button"
                  role="tab"
                  aria-selected={slideIndex === index}
                  aria-label={`Slide ${index + 1}: ${slide.eyebrow}`}
                  className={`rd-auth-prod-dot ${slideIndex === index ? 'is-active' : ''}`}
                  onClick={() => setSlideIndex(index)}
                />
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.25rem' }}>
              {slideIndex < WELCOME_SLIDES.length - 1 ? (
                <button
                  type="button"
                  className="rd-auth-prod-cta"
                  onClick={() => setSlideIndex((i) => Math.min(WELCOME_SLIDES.length - 1, i + 1))}
                >
                  <span>Next</span>
                  <ArrowRight size={18} />
                </button>
              ) : (
                <button
                  type="button"
                  className="rd-auth-prod-cta"
                  onClick={() => setAuthStep('login')}
                >
                  <span>Continue to Staff Sign-In</span>
                  <ArrowRight size={18} />
                </button>
              )}

              {slideIndex < WELCOME_SLIDES.length - 1 && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: '100%', minHeight: '46px' }}
                  onClick={() => setAuthStep('login')}
                >
                  Sign In
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="rd-auth-prod-card">
            <div className="rd-auth-prod-brand">
              <button
                type="button"
                className="rd-auth-prod-link"
                style={{ paddingLeft: 0 }}
                onClick={() => {
                  setAuthStep('welcome');
                  setFieldErrors({});
                }}
              >
                <ChevronLeft size={18} />
                <span>Welcome</span>
              </button>
              <div className="rd-auth-prod-brand-left">
                <div className="rd-auth-prod-logo" style={{ width: 34, height: 34, borderRadius: 10, background: 'transparent', overflow: 'hidden' }}>
                  <RdBrandIcon size={34} withOuterFrame={false} />
                </div>
                <strong style={{ fontFamily: 'var(--rd-font-display)', fontSize: '0.96rem', color: 'var(--rd-ink)' }}>
                  RD GAME ZONE
                </strong>
              </div>
            </div>

            <div>
              <span className="dashboard-kicker" style={{ fontSize: '0.72rem' }}>
                STAFF SIGN-IN
              </span>
              <h1 id="rd-auth-heading" style={{ margin: '0.2rem 0 0.3rem', fontSize: '1.55rem', fontWeight: 900 }}>
                Welcome back
              </h1>
              <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--rd-ink-muted)', lineHeight: 1.45 }}>
                Sign in with your authorized staff email and password.
              </p>
            </div>

            <form onSubmit={handleSignIn} noValidate style={{ display: 'flex', flexDirection: 'column', gap: '0.95rem' }}>
              <div className="rd-auth-prod-field">
                <label className="rd-auth-prod-label" htmlFor="dashboard-access-email">
                  Email
                </label>
                <div className="rd-auth-prod-input-wrap">
                  <span className="rd-auth-prod-input-icon" aria-hidden="true">
                    <Mail size={17} />
                  </span>
                  <input
                    id="dashboard-access-email"
                    className="rd-auth-prod-input"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                    placeholder="Enter your email"
                    aria-invalid={Boolean(fieldErrors.email)}
                    required
                  />
                </div>
                {fieldErrors.email && (
                  <span role="alert" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--rd-error)' }}>
                    {fieldErrors.email}
                  </span>
                )}
              </div>

              <div className="rd-auth-prod-field">
                <label className="rd-auth-prod-label" htmlFor="dashboard-access-password">
                  Password
                </label>
                <div className="rd-auth-prod-input-wrap">
                  <span className="rd-auth-prod-input-icon" aria-hidden="true">
                    <LockKeyhole size={17} />
                  </span>
                  <input
                    id="dashboard-access-password"
                    className="rd-auth-prod-input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
                    }}
                    placeholder="Enter your password"
                    aria-invalid={Boolean(fieldErrors.password)}
                    required
                  />
                  <button
                    type="button"
                    className="rd-auth-prod-eye"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <span role="alert" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--rd-error)' }}>
                    {fieldErrors.password}
                  </span>
                )}
              </div>

              {authError && (
                <div className="apple-error-banner" role="alert" style={{ padding: '0.75rem 0.9rem', fontSize: '0.84rem', fontWeight: 600 }}>
                  {authError}
                </div>
              )}

              <button
                className="rd-auth-prod-cta"
                type="submit"
                disabled={submitting}
              >
                <span>{submitting ? 'Signing in…' : 'Sign In'}</span>
                <ArrowRight size={18} />
              </button>
            </form>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '0.35rem', borderTop: '1px solid var(--rd-outline-soft)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.76rem', fontWeight: 600, color: 'var(--rd-ink-subtle)' }}>
                <ShieldCheck size={14} color="var(--rd-success)" />
                <span>Authorized counter access</span>
              </span>
              <button
                type="button"
                className="rd-auth-prod-link"
                onClick={() => setHelpOpen(true)}
              >
                <HelpCircle size={15} />
                <span>Login Help</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {helpOpen && (
        <div
          className="apple-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rd-login-help-title"
          onClick={() => setHelpOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
        >
          <div
            className="apple-sheet"
            style={{ width: '100%', maxWidth: '420px', padding: '1.35rem' }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.85rem' }}>
              <div>
                <span className="dashboard-kicker" style={{ fontSize: '0.7rem' }}>STAFF SUPPORT</span>
                <h2 id="rd-login-help-title" style={{ margin: '0.15rem 0 0', fontSize: '1.2rem', fontWeight: 900 }}>
                  Login Help
                </h2>
              </div>
              <button
                type="button"
                className="apple-close-btn"
                style={{ width: 38, height: 38, borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
                onClick={() => setHelpOpen(false)}
                aria-label="Close login help"
              >
                <X size={18} />
              </button>
            </div>
            <ul style={{ margin: 0, paddingLeft: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.55rem', fontSize: '0.86rem', color: 'var(--rd-ink-muted)', lineHeight: 1.5 }}>
              <li>Use the staff email and password registered by your lounge manager.</li>
              <li>Check Caps Lock and use the eye button to verify your password before signing in.</li>
              <li>If your account needs a password reset or dashboard access enabled, contact the lounge owner.</li>
              <li>Customer lobby TVs should open <strong>/display</strong> directly — no staff login is needed.</li>
            </ul>
            <button
              type="button"
              className="rd-auth-prod-cta"
              style={{ marginTop: '1.1rem', minHeight: '44px' }}
              onClick={() => setHelpOpen(false)}
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
