import { AlertTriangle, Laptop, LogOut } from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import { formatDeviceLastActive } from '../../services/deviceSessionApi.ts';

export interface DeviceTakeoverConflict {
  readonly activeDeviceLabel: string;
  readonly lastActiveAtIso: string;
}

interface DeviceTakeoverConfirmProps {
  readonly conflict: DeviceTakeoverConflict;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onContinueHere: () => void;
}

export function DeviceTakeoverConfirm({
  conflict,
  busy,
  error,
  onCancel,
  onContinueHere,
}: DeviceTakeoverConfirmProps) {
  return (
    <main className="rd-auth-prod-page" data-testid="device-takeover-screen">
      <section className="rd-auth-prod-frame" aria-labelledby="rd-takeover-heading">
        <div className="rd-auth-prod-card" style={{ gap: '1.1rem' }}>
          <div className="rd-auth-prod-brand">
            <div className="rd-auth-prod-brand-left">
              <div className="rd-auth-prod-logo" style={{ width: 36, height: 36, borderRadius: 10, background: 'transparent', overflow: 'hidden' }}>
                <RdBrandIcon size={36} withOuterFrame={false} />
              </div>
              <strong style={{ fontFamily: 'var(--rd-font-display)', fontSize: '0.96rem', color: 'var(--rd-ink)' }}>
                RD GAME ZONE
              </strong>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
            <span
              aria-hidden="true"
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                background: 'rgba(245, 158, 11, 0.14)',
                color: '#F59E0B',
              }}
            >
              <AlertTriangle size={20} />
            </span>
            <div>
              <h1 id="rd-takeover-heading" style={{ margin: 0, fontSize: '1.22rem', fontWeight: 900, lineHeight: 1.25 }}>
                This account is already active on another device.
              </h1>
              <p style={{ margin: '0.4rem 0 0', fontSize: '0.88rem', color: 'var(--rd-ink-muted)', lineHeight: 1.45 }}>
                Continue on this device? Continuing will sign out the other device.
              </p>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gap: '0.6rem',
              padding: '0.9rem 1rem',
              borderRadius: 14,
              border: '1px solid var(--rd-outline-soft)',
              background: 'var(--rd-surface-2, rgba(255,255,255,0.03))',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
              <Laptop size={16} aria-hidden="true" />
              <span style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--rd-ink)' }}>
                {conflict.activeDeviceLabel}
              </span>
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--rd-ink-muted)' }}>
              Last active: <strong>{formatDeviceLastActive(conflict.lastActiveAtIso)}</strong>
            </div>
          </div>

          {error && (
            <div className="apple-error-banner" role="alert" style={{ padding: '0.75rem 0.9rem', fontSize: '0.84rem', fontWeight: 600 }}>
              {error}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: '0.65rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ minHeight: '46px' }}
              disabled={busy}
              onClick={onCancel}
              data-testid="device-takeover-cancel-btn"
            >
              <LogOut size={16} />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              className="rd-auth-prod-cta"
              style={{ minHeight: '46px' }}
              disabled={busy}
              onClick={onContinueHere}
              data-testid="device-takeover-continue-btn"
            >
              <span>{busy ? 'Switching…' : 'Continue Here'}</span>
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
