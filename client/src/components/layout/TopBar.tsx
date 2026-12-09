import { useEffect, useState } from 'react';
import { AlertTriangle, LogOut, ShieldCheck, Wifi } from 'lucide-react';
import { NavItem } from './Sidebar.tsx';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';

interface TopBarProps {
  currentView?: NavItem;
  isOnline: boolean;
  socketConnected: boolean;
  onSignOut?: () => Promise<void> | void;
}

export function TopBar({ isOnline, socketConnected, onSignOut }: TopBarProps) {
  const [currentDateTime, setCurrentDateTime] = useState<string>('');
  const [showProfileMenu, setShowProfileMenu] = useState<boolean>(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentDateTime(now.toLocaleDateString('en-US', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit',
      }));
    };
    updateTime();
    const interval = setInterval(updateTime, 30000);
    return () => clearInterval(interval);
  }, []);

  const handleSignOut = async () => {
    if (!onSignOut || signingOut) return;
    setSigningOut(true);
    setShowProfileMenu(false);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="topbar-brand-mobile">
          <RdBrandIcon size={26} />
          <span style={{ fontWeight: 800, fontSize: '0.86rem', color: '#fff', letterSpacing: '0.04em' }}>RD DASHBOARD</span>
        </div>
        <div className="topbar-date">{currentDateTime}</div>
      </div>

      <div className="topbar-right">
        {!isOnline ? (
          <div className="topbar-status-pill offline" title="Cloud connection is unavailable. Queued changes will retry automatically.">
            <AlertTriangle size={14} />
            <span>Cloud offline</span>
          </div>
        ) : (
          <div className="topbar-status-pill online">
            <span className="pulse-dot" />
            <span>Cloud online</span>
          </div>
        )}

        <div className="topbar-status-pill lan topbar-realtime-pill" title="Supabase Realtime status">
          <Wifi size={14} color="var(--accent-cyan)" />
          <span className="hide-mobile">Cloud realtime</span>
          {socketConnected ? <span style={{ fontSize: '0.7rem', color: 'var(--accent-emerald)', fontWeight: 700 }}>● LIVE</span> : null}
        </div>

        <div className="topbar-account-menu" style={{ position: 'relative' }}>
          <button
            type="button"
            className="topbar-profile"
            onClick={() => setShowProfileMenu((visible) => !visible)}
            style={{
              cursor: 'pointer', border: '1px solid rgba(159, 181, 201, 0.32)', background: 'rgba(159, 181, 201, 0.06)',
              borderRadius: '8px', padding: '0.35rem 0.6rem', display: 'flex', alignItems: 'center', gap: '0.5rem',
            }}
            title="Open staff account menu"
          >
            <div className="topbar-avatar" style={{ background: 'rgba(159, 181, 201, 0.16)' }}>
              <ShieldCheck size={15} color="var(--accent-cyan)" />
            </div>
            <div className="topbar-profile-info hide-mobile" style={{ textAlign: 'left' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-primary)' }}>Authorized staff</div>
              <span style={{ fontSize: '0.65rem', fontWeight: 700, color: 'var(--accent-cyan)' }}>FIREBASE SECURED</span>
            </div>
          </button>

          {showProfileMenu && (
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 999 }}
                onClick={() => setShowProfileMenu(false)}
              />
              <div style={{
                position: 'absolute', top: 'calc(100% + 6px)', right: 0, background: 'var(--bg-card)',
                border: '1px solid rgba(255, 255, 255, 0.12)', borderRadius: '8px', padding: '0.4rem', minWidth: '190px',
                zIndex: 1000, boxShadow: '0 8px 24px rgba(0, 0, 0, 0.6)', display: 'flex', flexDirection: 'column', gap: '0.25rem',
              }}>
              <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)', padding: '0.35rem 0.5rem', lineHeight: 1.4 }}>
                Your Firebase session controls cloud access.
              </div>
              {onSignOut && (
                <button
                  type="button" onClick={() => void handleSignOut()} disabled={signingOut}
                  style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.45rem 0.6rem', fontSize: '0.8rem', fontWeight: 700,
                    color: 'var(--text-secondary)', background: 'transparent', border: 'none', borderRadius: '5px', cursor: signingOut ? 'wait' : 'pointer', textAlign: 'left' }}
                >
                  <LogOut size={14} />
                  <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
                </button>
              )}
            </div>
          </>
          )}
        </div>
      </div>
    </header>
  );
}
