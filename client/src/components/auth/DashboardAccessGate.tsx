import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import { NotFoundView } from '../views/NotFoundView.tsx';
import {
  firebaseAuth,
  firebaseAuthPersistenceReady,
  getFirebaseIdTokenResult,
  signInWithFirebaseEmailPassword,
} from '../../services/firebase.ts';
import { resetSocket } from '../../services/socket.ts';
import { onAuthStateChanged, type User } from 'firebase/auth';

/**
 * Auth state machine:
 *   loading         → Firebase hasn't emitted its first auth event yet
 *   authenticated   → Firebase confirmed a valid, authorized session
 *   unauthenticated → Firebase confirmed no session (or unauthorized)
 *
 * Only render protected content when state === 'authenticated'.
 * While state === 'loading', render the branded loading screen.
 * While state === 'unauthenticated', render the login form.
 *
 * NEVER use `firebaseAuth.currentUser` directly on initial load — it is null
 * during Firebase SDK initialization even for authenticated users. Instead,
 * always wait for the first `onAuthStateChanged` callback.
 */
type AuthState = 'loading' | 'authenticated' | 'unauthenticated';

// Session-storage key used to remember where the user intended to navigate
// before being redirected to /login. Cleared once consumed post-login.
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
    'pos-bills',
    'pos',
    'settings',
    'settings/food-menu',
    'food-menu',
  ];

  if (validSections.includes(clean)) {
    return true;
  }

  return clean === 'session-food' || /^sessions\/[^/]+\/food$/.test(clean);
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

function signInErrorMessage(reason: unknown): string {
  const code =
    typeof reason === 'object' && reason !== null && 'code' in reason
      ? String((reason as { code?: unknown }).code)
      : '';

  if (
    [
      'auth/invalid-credential',
      'auth/wrong-password',
      'auth/user-not-found',
      'auth/invalid-email',
    ].includes(code)
  ) {
    return 'Email or password is incorrect.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many attempts. Please wait a moment before trying again.';
  }
  if (reason instanceof Error && !reason.message.startsWith('Firebase:')) {
    return reason.message;
  }
  return 'Secure sign-in could not be completed. Please try again.';
}

interface DashboardAccessGateProps {
  children: ReactNode;
}

export function DashboardAccessGate({ children }: DashboardAccessGateProps) {
  const [isDisplayRoute, setIsDisplayRoute] = useState(isPublicDisplayRoute);
  const [authState, setAuthState] = useState<AuthState>('loading');
  const [authError, setAuthError] = useState<string | null>(null);

  // Login form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Track whether we've already saved the intended path this session
  const didSaveIntendedPath = useRef(false);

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
   * Core Firebase auth listener.
   *
   * Waits for `firebaseAuthPersistenceReady` before subscribing so that the
   * IndexedDB-persisted session is fully hydrated first.
   *
   * Uses `onAuthStateChanged` which guarantees one initial callback with the
   * correct User | null — never trusts `firebaseAuth.currentUser` before this.
   */
  useEffect(() => {
    if (isDisplayRoute) return;

    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    const handleUserChange = async (user: User | null) => {
      if (disposed) return;

      if (!user) {
        // Firebase confirmed: no authenticated session
        resetSocket();
        if (!disposed) {
          setAuthState('unauthenticated');
          setAuthError(null);
        }
        return;
      }

      // Firebase confirmed a signed-in user — verify non-anonymous identity & technical Postgres role claim
      try {
        if (user.isAnonymous || !user.uid) {
          resetSocket();
          setAuthState('unauthenticated');
          setAuthError('Anonymous sessions cannot access the RD Game Zone dashboard. Sign in with a Firebase account.');
          return;
        }

        const tokenResult = await user.getIdTokenResult();
        if (disposed) return;

        if (!tokenResult || !hasAuthenticatedFirebaseClaim(tokenResult.claims)) {
          resetSocket();
          setAuthState('unauthenticated');
          setAuthError(
            'This Firebase account is missing the required Supabase authenticated token claim for RD Game Zone Dashboard.'
          );
          return;
        }

        setAuthState('authenticated');
        setAuthError(null);
      } catch (reason) {
        if (disposed) return;
        resetSocket();
        setAuthState('unauthenticated');
        setAuthError(
          reason instanceof Error
            ? reason.message
            : 'Could not verify the secure dashboard session.'
        );
      }
    };

    // Hydrate Firebase persistence before subscribing to auth changes
    void firebaseAuthPersistenceReady
      .then(() => {
        if (disposed) return;
        // onAuthStateChanged fires exactly once on init with the current auth
        // state, then again on every future sign-in / sign-out event.
        unsubscribe = onAuthStateChanged(firebaseAuth, (user) => {
          void handleUserChange(user);
        });
      })
      .catch(() => {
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
    if (!email || !password || submitting) return;

    setSubmitting(true);
    setAuthError(null);

    try {
      const user = await signInWithFirebaseEmailPassword(email.trim(), password);
      if (!user || user.isAnonymous || !user.uid) {
        throw new Error('Anonymous accounts are not permitted. Sign in with a registered Firebase account.');
      }
      // Force-refresh token to ensure technical database claim is present
      const tokenResult = await getFirebaseIdTokenResult(true);
      if (!tokenResult || !hasAuthenticatedFirebaseClaim(tokenResult.claims)) {
        throw new Error(
          'This Firebase account is missing the required Supabase authenticated token claim for RD Game Zone Dashboard.'
        );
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
      setAuthState('authenticated');
      setAuthError(null);
    } catch (reason) {
      setAuthState('unauthenticated');
      setAuthError(signInErrorMessage(reason));
    } finally {
      setPassword('');
      setSubmitting(false);
    }
  };

  // ─── Public display route: bypass all auth ───────────────────────────────
  if (isDisplayRoute) return <>{children}</>;

  // ─── Loading state: Firebase not yet resolved ─────────────────────────────
  // CRITICAL: Never render protected content before auth is resolved.
  if (authState === 'loading') {
    return (
      <div
        className="dashboard-access-page dashboard-access-page-loading"
        aria-live="polite"
        aria-label="Checking authentication"
      >
        <div className="dashboard-access-loading-brand">
          <RdBrandIcon size={32} />
          <strong>RD GAME ZONE</strong>
        </div>
        <div className="dashboard-access-loading-mark">
          <ShieldCheck size={21} />
        </div>
        <span>Checking secure session…</span>
      </div>
    );
  }

  // ─── Unknown route check: render 404 for arbitrary paths ─────────────────
  const currentNormalized = getNormalizedRoutePath();
  if (!isLegitimateAppRoute(currentNormalized)) {
    return <NotFoundView isAuthenticated={authState === 'authenticated'} />;
  }

  // ─── Authenticated: render the protected application ─────────────────────
  if (authState === 'authenticated') return <>{children}</>;

  // ─── Unauthenticated: render login form ───────────────────────────────────
  return (
    <main className="dashboard-access-page">
      <section
        className="dashboard-access-stage dashboard-access-stage-compact"
        aria-labelledby="dashboard-access-title"
      >
        <div className="dashboard-access-panel">
          <div className="dashboard-access-brandbar">
            <div className="dashboard-access-brand-mark">
              <RdBrandIcon size={22} />
            </div>
            <div>
              <strong>RD GAME ZONE</strong>
              <span>Staff workspace</span>
            </div>
            <span className="dashboard-access-brandbar-status">
              <span /> Secure
            </span>
          </div>
          <div className="dashboard-access-emblem">
            <LockKeyhole size={23} />
          </div>
          <p className="dashboard-access-kicker">STAFF SIGN-IN</p>
          <h2 id="dashboard-access-title">Welcome back</h2>
          <p className="dashboard-access-intro">
            Sign in with your authorized staff email to enter the dashboard.
          </p>

          <form onSubmit={handleSignIn} className="dashboard-access-form">
            <div className="dashboard-access-field">
              <label htmlFor="dashboard-access-email">
                <Mail size={15} /> Email address
              </label>
              <div className="dashboard-access-input-shell">
                <Mail size={17} aria-hidden="true" />
                <input
                  id="dashboard-access-email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="staff@example.com"
                  autoFocus
                  required
                />
              </div>
            </div>

            <div className="dashboard-access-field">
              <label htmlFor="dashboard-access-password">
                <KeyRound size={15} /> Password
              </label>
              <div className="dashboard-access-input-shell">
                <LockKeyhole size={17} aria-hidden="true" />
                <input
                  id="dashboard-access-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Enter your password"
                  required
                />
                <button
                  type="button"
                  className="dashboard-access-password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>

            <div
              className="dashboard-access-method"
              aria-label="Active sign-in method: Email and password"
            >
              <ShieldCheck size={17} />
              <span>Email &amp; password</span>
              <small>Secure staff access</small>
            </div>

            {authError && (
              <div className="dashboard-access-error" role="alert">
                {authError}
              </div>
            )}

            <button
              className="dashboard-access-submit"
              type="submit"
              disabled={submitting || !email || !password}
            >
              <span>{submitting ? 'Verifying secure access…' : 'Enter dashboard'}</span>
              <ArrowRight size={17} />
            </button>
          </form>

          <div className="dashboard-access-footnote">
            <ShieldCheck size={15} />
            <span>Secure session remembered on this approved device.</span>
          </div>
        </div>
      </section>
    </main>
  );
}
