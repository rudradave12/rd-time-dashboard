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
    <main className="rd-auth-prod-page" role="main" aria-labelledby="not-found-title">
      <section className="rd-auth-prod-frame">
        <div className="rd-auth-prod-card" style={{ textAlign: 'center', alignItems: 'center' }}>
          <div className="rd-auth-prod-brand-left">
            <div className="rd-auth-prod-logo" style={{ width: 36, height: 36, background: 'transparent' }}>
              <RdBrandIcon size={36} withOuterFrame={false} />
            </div>
            <div style={{ textAlign: 'left' }}>
              <strong style={{ display: 'block', fontFamily: 'var(--rd-font-display)', fontSize: '1rem', color: 'var(--rd-ink)' }}>
                RD Time
              </strong>
              <span style={{ fontSize: '0.75rem', color: 'var(--rd-ink-subtle)' }}>
                Lounge Operations
              </span>
            </div>
          </div>

          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '18px',
              background: 'var(--rd-error-bg)',
              color: 'var(--rd-error)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginTop: '0.5rem',
            }}
          >
            <Compass size={28} />
          </div>

          <span className="badge" style={{ background: 'var(--rd-error-bg)', color: 'var(--rd-error)' }}>
            404 · Page Not Found
          </span>

          <h1 id="not-found-title" style={{ fontSize: '1.45rem', fontWeight: 900, margin: 0 }}>
            Page not found
          </h1>

          <p style={{ fontSize: '0.88rem', color: 'var(--rd-ink-muted)', lineHeight: 1.5, margin: 0 }}>
            The route{' '}
            <code
              style={{
                background: 'rgba(255, 213, 182, 0.45)',
                padding: '2px 7px',
                borderRadius: '6px',
                color: 'var(--rd-primary)',
                fontFamily: 'var(--rd-font-mono)',
                fontSize: '0.82rem',
              }}
            >
              {currentPath}
            </code>{' '}
            does not match any screen in RD Time Dashboard.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', width: '100%', marginTop: '0.4rem' }}>
            <button type="button" className="rd-auth-prod-cta" onClick={handleReturn}>
              <ArrowLeft size={16} />
              <span>{isAuthenticated ? 'Return to Dashboard' : 'Go to Staff Sign-In'}</span>
            </button>

            <a
              href="/display"
              className="btn btn-secondary"
              style={{
                width: '100%',
                minHeight: '46px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                textDecoration: 'none',
              }}
            >
              <Tv size={16} />
              <span>Open Customer Display</span>
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
