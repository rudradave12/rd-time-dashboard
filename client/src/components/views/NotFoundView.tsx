import { ArrowLeft, Compass, Tv } from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';

interface NotFoundViewProps {
  onNavigate?: (view: string) => void;
  isAuthenticated?: boolean;
}

export function NotFoundView({ onNavigate, isAuthenticated }: NotFoundViewProps) {
  const currentPath = typeof window !== 'undefined' ? window.location.pathname : '';

  const handleReturn = () => {
    if (onNavigate) {
      onNavigate(isAuthenticated ? 'dashboard' : 'login');
    } else if (typeof window !== 'undefined') {
      const target = isAuthenticated ? '/dashboard' : '/login';
      window.history.pushState(null, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  return (
    <main
      className="dashboard-access-page"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem',
      }}
      role="main"
      aria-labelledby="not-found-title"
    >
      <section
        className="dashboard-access-stage dashboard-access-stage-compact"
        style={{ maxWidth: '440px', width: '100%' }}
      >
        <div className="dashboard-access-panel" style={{ textAlign: 'center' }}>
          <div className="dashboard-access-brandbar" style={{ justifyContent: 'center' }}>
            <div className="dashboard-access-brand-mark">
              <RdBrandIcon size={24} />
            </div>
            <div style={{ textAlign: 'left' }}>
              <strong>RD GAME ZONE</strong>
              <span>Operations Platform</span>
            </div>
          </div>

          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '16px',
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '1.5rem auto 1rem',
              color: '#f87171',
            }}
          >
            <Compass size={28} />
          </div>

          <span
            style={{
              fontSize: '0.72rem',
              fontWeight: 800,
              letterSpacing: '0.08em',
              color: '#f87171',
              textTransform: 'uppercase',
              display: 'inline-block',
              background: 'rgba(239, 68, 68, 0.15)',
              padding: '2px 10px',
              borderRadius: '12px',
              marginBottom: '0.5rem',
            }}
          >
            404 · Page Not Found
          </span>

          <h1
            id="not-found-title"
            style={{
              fontSize: '1.4rem',
              fontWeight: 900,
              color: '#ffffff',
              margin: '0 0 0.5rem',
              letterSpacing: '-0.02em',
            }}
          >
            Unrecognized Route
          </h1>

          <p
            style={{
              fontSize: '0.84rem',
              color: '#94a3b8',
              lineHeight: 1.5,
              margin: '0 0 1.25rem',
            }}
          >
            The requested path{' '}
            <code
              style={{
                background: 'rgba(255, 255, 255, 0.08)',
                padding: '2px 6px',
                borderRadius: '4px',
                color: '#e2e8f0',
                fontFamily: 'monospace',
                fontSize: '0.8rem',
              }}
            >
              {currentPath}
            </code>{' '}
            does not match any active operational view or public screen.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <button
              type="button"
              className="dashboard-access-submit"
              onClick={handleReturn}
              style={{ width: '100%', minHeight: '44px', justifyContent: 'center' }}
            >
              <ArrowLeft size={16} />
              <span>{isAuthenticated ? 'Return to Dashboard' : 'Go to Staff Sign-In'}</span>
            </button>

            <a
              href="/display"
              className="btn btn-secondary"
              style={{
                width: '100%',
                minHeight: '44px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                fontSize: '0.85rem',
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              <Tv size={16} />
              <span>Open Customer Display (/display)</span>
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
