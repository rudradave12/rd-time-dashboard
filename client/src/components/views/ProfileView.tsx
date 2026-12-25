import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  LogOut,
  Mail,
  Pencil,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import type { FullAppRoute } from '../../utils/navigationModel.ts';

interface ProfileViewProps {
  onNavigate: (view: FullAppRoute) => void;
  onSignOut?: () => Promise<void> | void;
  isOnline: boolean;
  previewUser?: PreviewUserSeed;
}

function formatSignInDate(raw?: string | null): string {
  if (!raw) return 'Active counter session';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  onNavigate,
  onSignOut,
  isOnline,
  previewUser,
}) => {
  const [signingOut, setSigningOut] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const {
    profile,
    avatarSrc,
    initials,
    email,
    emailVerified,
    roleLabel,
    lastSignInTime,
  } = useStaffProfile(previewUser);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const listener = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener?.('change', listener);
    return () => mq.removeEventListener?.('change', listener);
  }, []);

  const handleSignOutClick = async () => {
    if (!onSignOut || signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="rd-pe-page view-container" data-testid="profile-view">
      <header className="rd-subpage-topbar">
        <button
          type="button"
          className="rd-subpage-back-btn"
          onClick={() => onNavigate('settings')}
        >
          <ArrowLeft size={17} />
          <span>Settings</span>
        </button>

        <h1 className="rd-subpage-bar-title">Account Information</h1>

        <button
          type="button"
          id="profile-open-edit-btn"
          className="rd-subpage-link-btn"
          onClick={() => onNavigate('profile-edit')}
        >
          <Pencil size={14} />
          <span>Edit</span>
        </button>
      </header>

      {/* Clean Light Orange-Glass Identity Banner */}
      <section className="rd-pe-hero">
        <div className="rd-pe-hero-inner">
          <div className="rd-pe-avatar-frame">
            <div className="rd-pe-avatar-circle">
              {avatarSrc ? (
                <img src={avatarSrc} alt={profile.displayName} className="rd-pe-avatar-img" />
              ) : (
                <span className="rd-pe-avatar-initials">{initials}</span>
              )}
            </div>
          </div>

          <div className="rd-pe-hero-copy">
            <span className="rd-pe-role-kicker">{roleLabel}</span>
            <h2 className="rd-pe-hero-name">{profile.displayName}</h2>
            <p className="rd-pe-hero-meta">
              {profile.username ? `@${profile.username} · ` : ''}
              {email || 'Authorized lounge counter session'} · {isOnline ? 'Connected' : 'Offline cache'}
            </p>
            <div style={{ marginTop: '0.65rem' }}>
              <button
                type="button"
                className="rd-ps-primary-btn"
                onClick={() => onNavigate('profile-edit')}
              >
                <Pencil size={14} />
                <span>Edit Profile &amp; Avatar</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="rd-pe-workspace">
        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">VERIFIED CREDENTIALS</span>
              <h3>Staff Account Details</h3>
            </div>
            <span className="rd-pe-icon-badge" aria-hidden="true">
              <ShieldCheck size={17} />
            </span>
          </div>

          <dl className="rd-kv-list">
            <div className="rd-kv-row">
              <dt>Display Name</dt>
              <dd>{profile.displayName}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Username</dt>
              <dd>{profile.username ? `@${profile.username}` : 'Not set'}</dd>
            </div>
            {email && (
              <div className="rd-kv-row">
                <dt>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                    <Mail size={14} /> Email
                  </span>
                </dt>
                <dd className="rd-mono">{email}</dd>
              </div>
            )}
            <div className="rd-kv-row">
              <dt>Access Role</dt>
              <dd>{roleLabel}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Authentication</dt>
              <dd>
                <span className="rd-status-inline is-success">
                  <CheckCircle2 size={14} />
                  <span>{emailVerified ? 'Verified Staff Email' : 'Email & Password Sign-in'}</span>
                </span>
              </dd>
            </div>
            <div className="rd-kv-row">
              <dt>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Clock size={14} /> Last Sign-in
                </span>
              </dt>
              <dd>{formatSignInDate(lastSignInTime)}</dd>
            </div>
            <div className="rd-kv-row">
              <dt>Motion Setting</dt>
              <dd>
                {reducedMotion || profile.compactMotion
                  ? 'Reduced / calm motion active'
                  : 'Standard smooth transitions'}
              </dd>
            </div>
          </dl>
        </article>

        <article className="rd-pe-card">
          <div className="rd-pe-card-header">
            <div>
              <span className="rd-pe-kicker">ACCOUNT CONTROLS</span>
              <h3>Quick Account Settings</h3>
            </div>
          </div>

          <div className="rd-ps-group-card is-embedded">
            <button
              type="button"
              className="rd-ps-row"
              onClick={() => onNavigate('profile-edit')}
            >
              <span className="rd-ps-row-icon"><Pencil size={17} /></span>
              <span className="rd-ps-row-copy">
                <span className="rd-ps-row-label">Edit Profile &amp; Avatar</span>
                <span className="rd-ps-row-sub">Switch emblem, upload photo or edit name</span>
              </span>
              <ChevronRight size={16} className="rd-ps-row-chevron" />
            </button>

            <button
              type="button"
              className="rd-ps-row"
              onClick={() => onNavigate('settings-notifications')}
            >
              <span className="rd-ps-row-icon"><Bell size={17} /></span>
              <span className="rd-ps-row-copy">
                <span className="rd-ps-row-label">Notifications</span>
                <span className="rd-ps-row-sub">
                  {profile.notificationsEnabled ? 'Enabled for shift alerts' : 'Currently muted'}
                </span>
              </span>
              <ChevronRight size={16} className="rd-ps-row-chevron" />
            </button>

            <button
              type="button"
              className="rd-ps-row"
              onClick={() => onNavigate('settings-preferences')}
            >
              <span className="rd-ps-row-icon"><SlidersHorizontal size={17} /></span>
              <span className="rd-ps-row-copy">
                <span className="rd-ps-row-label">Preferences</span>
                <span className="rd-ps-row-sub">Default settlement &amp; interface motion</span>
              </span>
              <ChevronRight size={16} className="rd-ps-row-chevron" />
            </button>

            <button
              type="button"
              className="rd-ps-row"
              onClick={() => onNavigate('settings-payments')}
            >
              <span className="rd-ps-row-icon"><CreditCard size={17} /></span>
              <span className="rd-ps-row-copy">
                <span className="rd-ps-row-label">Payment Methods</span>
                <span className="rd-ps-row-sub">Cash, UPI / QR &amp; counter split settlement</span>
              </span>
              <ChevronRight size={16} className="rd-ps-row-chevron" />
            </button>
          </div>

          {onSignOut && (
            <div style={{ marginTop: '1rem' }}>
              <button
                type="button"
                className="rd-ps-danger-btn"
                onClick={() => void handleSignOutClick()}
                disabled={signingOut}
              >
                <LogOut size={16} />
                <span>{signingOut ? 'Signing out…' : 'Sign Out of Counter Device'}</span>
              </button>
            </div>
          )}
        </article>
      </div>
    </div>
  );
};
