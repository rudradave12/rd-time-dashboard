import { useEffect, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import { FullAppRoute } from '../../utils/navigationModel.ts';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';

interface TopBarProps {
  currentView?: FullAppRoute;
  isOnline: boolean;
  socketConnected: boolean;
  onSelectView?: (view: FullAppRoute) => void;
  onSignOut?: () => Promise<void> | void;
  previewUser?: PreviewUserSeed;
}

const VIEW_TITLES: Record<FullAppRoute, string> = {
  dashboard: 'Dashboard',
  sessions: 'Active Sessions',
  'session-detail': 'Session Details',
  'new-session': 'New Session',
  'next-available': 'Next Free',
  'new-booking': 'New Booking',
  'booking-detail': 'Booking Details',
  'booking-edit': 'Edit Booking',
  'session-food': 'Food & Billing',
  availability: 'Live Availability',
  bookings: 'Advanced Bookings',
  operations: 'Operations Board',
  conflicts: 'Conflicts',
  'pos-bills': 'POS Counter',
  'pos-new-sale': 'New Sale',
  'pos-collection': "Today's Collection",
  'pos-all-bills': 'POS Bills',
  'pos-bill-detail': 'POS Bill Details',
  'pos-food': 'POS Food Order',
  'pos-cart': 'POS Food Cart',
  'pos-checkout': 'POS Checkout',
  'pos-financials': 'POS Financials',
  'pos-financials-food': 'Food & Add-ons Revenue',
  'pos-financials-setup': 'Setup-wise Revenue',
  'pos-financials-exports': 'Export Reports',
  history: 'History',
  'history-session-detail': 'Session Details',
  'history-food-orders': 'Session Food Orders',
  'history-food-order-detail': 'Food Order Details',
  analytics: 'Business Analytics',
  tools: 'Settings',
  display: 'TV Display',
  settings: 'Settings',
  'food-menu': 'Food Menu',
  'settings-hardware': 'Printer & Hardware',
  profile: 'Account Information',
  'profile-edit': 'Edit Profile',
  'settings-notifications': 'Notifications',
  'settings-preferences': 'Preferences',
  'settings-security': 'Security & Sessions',
  'settings-payments': 'Payment Methods',
  'settings-digital-wallet': 'Digital Wallet',
  'settings-staff-access': 'Staff Access & Permissions',
  'settings-setups': 'Gaming Setups',
  'settings-devices': 'Device Links & Sync',
  'settings-help': 'Help & Support',
  'settings-about': 'About RD Time',
};

export function TopBar({
  currentView = 'dashboard',
  isOnline,
  onSelectView,
  previewUser,
}: TopBarProps) {
  const [currentDateTime, setCurrentDateTime] = useState<string>('');
  const { profile, avatarSrc, initials, roleLabel } = useStaffProfile(previewUser);

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentDateTime(
        now.toLocaleDateString('en-IN', {
          timeZone: 'Asia/Kolkata',
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
      );
    };
    updateTime();
    const interval = setInterval(updateTime, 30000);
    return () => clearInterval(interval);
  }, []);

  const displayLabel = profile.displayName || 'Staff Counter';
  const pageTitle = VIEW_TITLES[currentView] || 'Dashboard';
  const isProfileActive =
    currentView === 'settings' ||
    currentView === 'profile' ||
    currentView === 'profile-edit';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="topbar-brand-mobile"
          onClick={() => onSelectView?.('dashboard')}
          aria-label="Go to Dashboard"
        >
          {currentView !== 'dashboard' && (
            <div className="topbar-brand-badge" style={{ background: 'transparent', overflow: 'hidden' }}>
              <RdBrandIcon size={34} withOuterFrame={false} />
            </div>
          )}
          <div className="topbar-brand-copy">
            <span className="topbar-brand-name">RD GAME ZONE</span>
            {currentView !== 'dashboard' && (
              <span className="topbar-brand-sub">{pageTitle}</span>
            )}
          </div>
        </button>

        <div className="topbar-context">
          <span className="topbar-page-title">{pageTitle}</span>
          <span className="topbar-date">{currentDateTime}</span>
        </div>
      </div>

      <div className="topbar-right">
        {!isOnline && (
          <div
            className="topbar-status-pill offline"
            title="Offline mode active. Changes will sync automatically once connected."
          >
            <AlertTriangle size={14} />
            <span>Offline</span>
          </div>
        )}

        {onSelectView && currentView !== 'new-session' && (
          <button
            type="button"
            className="btn btn-primary compact hide-mobile rd-topbar-new-btn"
            onClick={() => onSelectView('new-session')}
          >
            <Plus size={15} strokeWidth={2.5} />
            <span>New Session</span>
          </button>
        )}

        <button
          id="topbar-profile-btn"
          type="button"
          className={`topbar-profile ${isProfileActive ? 'is-active' : ''}`}
          onClick={() => onSelectView?.('settings')}
          aria-label={`Open Profile & Settings (${displayLabel})`}
          aria-current={isProfileActive ? 'page' : undefined}
        >
          <div className="topbar-avatar">
            {avatarSrc ? (
              <img src={avatarSrc} alt="" className="topbar-avatar-img" />
            ) : (
              <span>{initials}</span>
            )}
          </div>
          <div className="hide-mobile topbar-profile-text">
            <strong>{displayLabel}</strong>
            <span>{profile.username ? `@${profile.username}` : roleLabel}</span>
          </div>
        </button>
      </div>
    </header>
  );
}
