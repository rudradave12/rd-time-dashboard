import { useEffect, useState } from 'react';
import { CheckCircle2, LogOut, ShieldCheck, Smartphone } from 'lucide-react';
import { PreLoginWelcomeScreen } from './PreLoginWelcomeScreen.tsx';
import { LoginScreen } from './LoginScreen.tsx';
import { RdBadge } from '../components/RdBadge.tsx';
import { RdButton } from '../components/RdButton.tsx';
import { RdGlassCard } from '../components/RdGlassCard.tsx';
import { RdTabs, type RdTabItem } from '../components/RdTabs.tsx';
import { RdTypography } from '../components/RdTypography.tsx';
import type { LoginCredentials, LoginSubmitResult } from '../authLogic.ts';

type Screen1ViewMode = 'welcome' | 'login' | 'pair';
type MobilePreviewWidth = '360' | '390' | '430';

interface PreviewSessionState {
  readonly email: string;
}

const DESKTOP_VIEW_MODE_TABS: readonly RdTabItem<Screen1ViewMode>[] = [
  { id: 'welcome', label: '1A · Welcome' },
  { id: 'login', label: '1B · Login' },
  { id: 'pair', label: 'Side-by-Side' },
];

const MOBILE_VIEW_MODE_TABS: readonly RdTabItem<Screen1ViewMode>[] = [
  { id: 'welcome', label: '1A · Welcome' },
  { id: 'login', label: '1B · Login' },
];

const WIDTH_TABS: readonly RdTabItem<MobilePreviewWidth>[] = [
  { id: '360', label: '360px' },
  { id: '390', label: '390px' },
  { id: '430', label: '430px' },
];

function getInitialScreen1ViewMode(): Screen1ViewMode {
  if (typeof window !== 'undefined' && window.innerWidth >= 960) {
    return 'pair';
  }
  return 'welcome';
}

export function Screen1AuthFlow() {
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );
  const [viewMode, setViewMode] = useState<Screen1ViewMode>(getInitialScreen1ViewMode);
  const [previewWidth, setPreviewWidth] = useState<MobilePreviewWidth>('390');
  const [previewSession, setPreviewSession] = useState<PreviewSessionState | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth < 900) {
        setViewMode((current) => (current === 'pair' ? 'welcome' : current));
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isCompactMobile = viewportWidth < 900;
  const viewModeTabs = isCompactMobile ? MOBILE_VIEW_MODE_TABS : DESKTOP_VIEW_MODE_TABS;
  const effectiveViewMode: Screen1ViewMode =
    isCompactMobile && viewMode === 'pair' ? 'welcome' : viewMode;

  const openLogin = () => {
    setPreviewSession(null);
    setViewMode('login');
  };

  /**
   * Prototype-only visual handoff handler. Contains zero hardcoded demo passwords;
   * in production integration, LoginScreen connects directly to Firebase Email/Password
   * auth inside DashboardAccessGate.tsx.
   */
  const handlePrototypeSubmit = (
    credentials: LoginCredentials
  ): Promise<LoginSubmitResult> => {
    return new Promise((resolve) => {
      window.setTimeout(() => {
        setPreviewSession({ email: credentials.email });
        resolve({ ok: true });
      }, 220);
    });
  };

  const renderPreviewHandoffCard = () => {
    if (!previewSession) return null;
    return (
      <section
        className="rd-auth-screen rd-auth-success-screen"
        aria-label="Prototype sign-in preview"
      >
        <div className="rd-auth-backdrop-wash" aria-hidden="true" />
        <div className="rd-auth-orb rd-auth-orb-top-right" aria-hidden="true" />
        <div className="rd-auth-orb rd-auth-orb-bottom-left" aria-hidden="true" />

        <div className="rd-auth-success-inner">
          <div className="rd-auth-success-icon">
            <CheckCircle2 size={32} />
          </div>
          <RdBadge variant="dot" tone="running">
            Visual Prototype Handoff
          </RdBadge>
          <RdTypography variant="headline-lg-mobile" as="h1" className="rd-text-balance">
            Credentials validated
          </RdTypography>
          <RdTypography variant="body-md" tone="muted" className="rd-text-pretty">
            {previewSession.email}
          </RdTypography>

          <RdGlassCard variant="elevated" padding="md" className="rd-auth-success-meta">
            <div className="rd-wb-row-between">
              <RdTypography variant="body-sm" tone="muted">Auth Method</RdTypography>
              <RdTypography variant="label-sm">Email &amp; Password</RdTypography>
            </div>
            <div className="rd-wb-row-between">
              <RdTypography variant="body-sm" tone="muted">Production Gate</RdTypography>
              <RdTypography variant="label-sm">Firebase + Role Claim</RdTypography>
            </div>
            <div className="rd-wb-row-between">
              <RdTypography variant="body-sm" tone="muted">Next Route</RdTypography>
              <RdTypography variant="mono-md" tone="accent">/dashboard</RdTypography>
            </div>
          </RdGlassCard>

          <RdTypography variant="body-sm" tone="muted" className="rd-text-pretty">
            Screen 2 (Mobile Main Dashboard) connects here once Screen 1 is approved.
          </RdTypography>

          <div className="rd-auth-success-actions">
            <RdButton
              variant="primary"
              fullWidth
              icon={<LogOut size={16} />}
              onClick={() => {
                setPreviewSession(null);
                setViewMode('welcome');
              }}
            >
              Return to Welcome
            </RdButton>
            <RdButton
              variant="glass"
              fullWidth
              onClick={() => {
                setPreviewSession(null);
                setViewMode('login');
              }}
            >
              Back to Log in
            </RdButton>
          </div>
        </div>
      </section>
    );
  };

  const phoneWidthClass = `rd-phone-w-${previewWidth}`;

  return (
    <div className="rd-screen1-stage">
      {/* Compact Review Strip */}
      <div className="rd-screen1-toolbar">
        <div className="rd-screen1-toolbar-title">
          <RdBadge variant="numeric">01</RdBadge>
          <div>
            <RdTypography variant="title-md" as="h2">
              Screen 1 · Pre-Login Welcome &amp; Staff Login
            </RdTypography>
            <RdTypography variant="body-sm" tone="muted">
              Mobile-first 360px / 390px / 430px · Routes: auth/welcome, auth/login
            </RdTypography>
          </div>
        </div>

        <div className="rd-screen1-toolbar-controls">
          {!isCompactMobile && (
            <RdTabs
              items={WIDTH_TABS}
              value={previewWidth}
              onChange={setPreviewWidth}
              ariaLabel="Mobile preview width"
            />
          )}
          <RdTabs
            items={viewModeTabs}
            value={effectiveViewMode}
            onChange={(next) => {
              setPreviewSession(null);
              setViewMode(next);
            }}
            ariaLabel="Screen 1 preview mode"
          />
        </div>
      </div>

      {/* Interactive Mobile Portrait Preview Stage */}
      {effectiveViewMode === 'pair' ? (
        <div className={`rd-screen1-pair-grid ${phoneWidthClass}`}>
          <div className="rd-phone-column">
            <div className="rd-phone-caption">
              <Smartphone size={14} className="rd-tone-accent" />
              <RdTypography variant="label-sm">
                1A · Pre-Login Welcome ({previewWidth}px)
              </RdTypography>
            </div>
            <div
              className={`rd-phone-shell ${phoneWidthClass}`}
              data-testid="screen1-welcome-frame"
            >
              <PreLoginWelcomeScreen onSelectSignIn={openLogin} />
            </div>
          </div>

          <div className="rd-phone-column">
            <div className="rd-phone-caption">
              <ShieldCheck size={14} className="rd-tone-accent" />
              <RdTypography variant="label-sm">
                1B · Staff Login ({previewWidth}px)
              </RdTypography>
            </div>
            <div
              className={`rd-phone-shell ${phoneWidthClass}`}
              data-testid="screen1-login-frame"
            >
              {previewSession ? (
                renderPreviewHandoffCard()
              ) : (
                <LoginScreen
                  idPrefix="rd-pair-login"
                  onBack={() => setViewMode('welcome')}
                  onSubmitCredentials={handlePrototypeSubmit}
                />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="rd-screen1-single-stage">
          <div
            className={`rd-phone-shell rd-phone-shell-edge-mobile ${phoneWidthClass}`}
            data-testid="screen1-active-frame"
          >
            {previewSession ? (
              renderPreviewHandoffCard()
            ) : effectiveViewMode === 'welcome' ? (
              <PreLoginWelcomeScreen onSelectSignIn={openLogin} />
            ) : (
              <LoginScreen
                idPrefix="rd-single-login"
                onBack={() => setViewMode('welcome')}
                onSubmitCredentials={handlePrototypeSubmit}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
