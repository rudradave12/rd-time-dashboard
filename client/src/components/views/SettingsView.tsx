import { useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarCheck,
  CalendarDays,
  ChevronRight,
  CreditCard,
  Gamepad2,
  HelpCircle,
  History,
  Info,
  LogOut,
  Pencil,
  Printer,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Tv,
  UserCircle2,
  UserCog,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import { SystemStatusState } from '../../hooks/useSystemStatus.ts';
import { useStaffProfile, type PreviewUserSeed } from '../../hooks/useStaffProfile.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { canRoleAccessRoute, type FullAppRoute } from '../../utils/navigationModel.ts';

interface SettingsViewProps {
  onNavigate: (view: FullAppRoute) => void;
  systemStatus: SystemStatusState;
  onSignOut?: () => Promise<void> | void;
  conflictsCount?: number;
  previewUser?: PreviewUserSeed;
}

interface SettingsMenuRow {
  id: string;
  label: string;
  subtitle?: string;
  icon: typeof UserCog;
  route: FullAppRoute;
  badgeText?: string;
  badgeTone?: 'orange' | 'danger';
  adminOnly?: boolean;
}

interface SettingsMenuGroup {
  id: string;
  title: string;
  rows: SettingsMenuRow[];
}

export function SettingsView({
  onNavigate,
  systemStatus,
  onSignOut,
  conflictsCount = 0,
  previewUser,
}: SettingsViewProps) {
  const [signingOut, setSigningOut] = useState(false);
  const { profile, avatarSrc, initials, email, roleLabel } = useStaffProfile(previewUser);
  const { role, isAdmin, permissions } = useVerifiedAccountRole();
  const showAdminRows = Boolean(previewUser) || isAdmin;
  const effectiveRole = previewUser ? ('admin' as const) : role;
  const effectivePermissions = previewUser ? null : permissions;

  const handleSignOut = async () => {
    if (!onSignOut || signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  const groups: SettingsMenuGroup[] = [
    {
      id: 'my-account',
      title: 'My Account',
      rows: [
        {
          id: 'settings-row-edit-profile',
          label: 'Edit Profile',
          subtitle: 'Avatar studio, display name & username',
          icon: UserCog,
          route: 'profile-edit',
        },
        {
          id: 'settings-row-profile',
          label: 'Account Information',
          subtitle: email || 'Verified staff credentials & role',
          icon: UserCircle2,
          route: 'profile',
        },
        {
          id: 'settings-row-notifications',
          label: 'Notifications',
          subtitle: profile.notificationsEnabled ? 'Shift & session alerts on' : 'Alerts muted',
          icon: Bell,
          route: 'settings-notifications',
        },
        {
          id: 'settings-row-preferences',
          label: 'Preferences',
          subtitle: 'Motion, billing defaults & regional format',
          icon: SlidersHorizontal,
          route: 'settings-preferences',
        },
        {
          id: 'settings-row-security',
          label: 'Security & Sessions',
          subtitle: 'Sign-in status, role lock & privacy boundary',
          icon: ShieldCheck,
          route: 'settings-security',
        },
      ],
    },
    {
      id: 'pos-management',
      title: 'POS Management',
      rows: [
        {
          id: 'settings-row-pos-all-bills',
          label: 'POS Bills',
          subtitle: 'Standalone POS bill history, search, filters & 58mm receipts',
          icon: Receipt,
          route: 'pos-all-bills',
        },
        {
          id: 'settings-row-pos-financials',
          label: 'POS Financials',
          subtitle: 'POS revenue overview, Cash/UPI reconciliation & reports',
          icon: BarChart3,
          route: 'pos-financials',
          badgeText: roleLabel,
          badgeTone: 'orange',
          adminOnly: true,
        },
      ],
    },
    {
      id: 'payments-methods',
      title: 'Payments & Account Methods',
      rows: [
        {
          id: 'settings-row-payments',
          label: 'Payment Methods',
          subtitle: 'Cash, UPI / QR & counter split settlement',
          icon: CreditCard,
          route: 'settings-payments',
          adminOnly: true,
        },
        {
          id: 'settings-row-digital-wallet',
          label: 'Digital Wallet',
          subtitle: 'Total wallet pool, member passes & membership settings',
          icon: Wallet,
          route: 'settings-digital-wallet',
          adminOnly: true,
        },
      ],
    },
    {
      id: 'workspace-operations',
      title: 'Workspace & Operations',
      rows: [
        {
          id: 'settings-row-bookings',
          label: 'Bookings',
          subtitle: 'Upcoming reservations & check-ins',
          icon: CalendarCheck,
          route: 'bookings',
        },
        {
          id: 'settings-row-history',
          label: 'Session History',
          subtitle: 'Completed sessions & played time log',
          icon: History,
          route: 'history',
          adminOnly: true,
        },
        {
          id: 'settings-row-analytics',
          label: 'Business Analytics',
          subtitle: 'Revenue mix, occupancy & daily trends',
          icon: BarChart3,
          route: 'analytics',
          adminOnly: true,
        },
        {
          id: 'settings-row-operations',
          label: 'Operations Board',
          subtitle: 'Floor schedule across all 16 stations',
          icon: CalendarDays,
          route: 'operations',
        },
        {
          id: 'settings-row-conflicts',
          label: 'Conflict Management',
          subtitle: conflictsCount > 0 ? `${conflictsCount} schedule overlap(s) to review` : 'No active scheduling conflicts',
          icon: AlertTriangle,
          route: 'conflicts',
          badgeText: conflictsCount > 0 ? String(conflictsCount) : undefined,
          badgeTone: conflictsCount > 0 ? 'danger' : undefined,
          adminOnly: true,
        },
        {
          id: 'btn-open-tv-settings',
          label: 'TV Display',
          subtitle: 'Public customer lobby board controls',
          icon: Tv,
          route: 'display',
          adminOnly: true,
        },
        {
          id: 'btn-open-food-menu-manager',
          label: 'Food Menu Manager',
          subtitle: 'Snacks, beverages, add-ons & pricing',
          icon: UtensilsCrossed,
          route: 'food-menu',
          adminOnly: true,
        },
        {
          id: 'settings-row-setups',
          label: 'Gaming Setup Management',
          subtitle: '16 PS5, PS4 & PC Arena setups',
          icon: Gamepad2,
          route: 'settings-setups',
          adminOnly: true,
        },
        {
          id: 'btn-open-staff-access',
          label: 'Staff Access Management',
          subtitle: 'Register staff logins & assign operational mode/page permissions',
          icon: ShieldCheck,
          route: 'settings-staff-access',
          adminOnly: true,
        },
        {
          id: 'btn-open-hardware-settings',
          label: 'Printer & Hardware Settings',
          subtitle: '58mm receipt printer & test print',
          icon: Printer,
          route: 'settings-hardware',
        },
      ],
    },
    {
      id: 'application',
      title: 'Application',
      rows: [
        {
          id: 'settings-row-devices',
          label: 'Device Links & Cloud Sync',
          subtitle: systemStatus.isOnline ? 'Cloud synced · Staff & TV URLs' : 'Offline queue active',
          icon: Smartphone,
          route: 'settings-devices',
        },
        {
          id: 'settings-row-help',
          label: 'Help & Support',
          subtitle: 'Counter troubleshooting & printer guide',
          icon: HelpCircle,
          route: 'settings-help',
        },
        {
          id: 'settings-row-about',
          label: 'About RD Time',
          subtitle: 'Lounge schedule & data privacy',
          icon: Info,
          route: 'settings-about',
        },
      ],
    },
  ];

  // UX filtering only — real authorization is enforced by Supabase RPCs/RLS and Node API middleware.
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter(
        (row) =>
          (!row.adminOnly || showAdminRows) &&
          canRoleAccessRoute(effectiveRole, row.route, effectivePermissions),
      ),
    }))
    .filter((group) => group.rows.length > 0);

  return (
    <div className="rd-ps-page view-container" data-testid="settings-hub-view">
      <div className="rd-ps-shell">
        {/* Left / Top Profile Hero (Reference A composition in RD Light Orange & White Glass) */}
        <aside className="rd-ps-profile-column" aria-label="Staff profile header">
          <section className="rd-ps-profile-card">
            <div className="rd-ps-header-bar">
              <h1 className="rd-ps-screen-title">Settings</h1>
              <span className="rd-ps-role-label">{roleLabel}</span>
            </div>

            <div className="rd-ps-avatar-stage">
              <div className="rd-ps-avatar-ring">
                {avatarSrc ? (
                  <img
                    src={avatarSrc}
                    alt={profile.displayName}
                    className="rd-ps-avatar-img"
                  />
                ) : (
                  <span className="rd-ps-avatar-initials">{initials}</span>
                )}
              </div>

              <button
                type="button"
                id="settings-avatar-edit-btn"
                className="rd-ps-avatar-edit-btn"
                onClick={() => onNavigate('profile-edit')}
                aria-label="Edit profile photo and identity"
                title="Edit Profile"
              >
                <Pencil size={14} strokeWidth={2.3} />
              </button>
            </div>

            <div className="rd-ps-identity-block">
              <h2 className="rd-ps-display-name" data-testid="settings-display-name">
                {profile.displayName}
              </h2>
              <p className="rd-ps-email-line">
                {profile.username ? `@${profile.username}` : null}
                {profile.username && email ? ' · ' : null}
                {email || 'Authorized counter session'}
              </p>
              {profile.statusTag ? (
                <span className="rd-ps-status-note">{profile.statusTag}</span>
              ) : null}
            </div>

            <div className="rd-ps-profile-actions">
              <button
                type="button"
                id="settings-edit-profile-cta"
                className="rd-ps-primary-btn"
                onClick={() => onNavigate('profile-edit')}
              >
                <Pencil size={15} />
                <span>Edit Profile</span>
              </button>

              <button
                type="button"
                className="rd-ps-ghost-btn"
                onClick={() => onNavigate('profile')}
              >
                <UserCircle2 size={15} />
                <span>Account Info</span>
              </button>
            </div>

            <div className="rd-ps-desktop-summary">
              <div className="rd-ps-summary-item">
                <span>Workspace Sync</span>
                <strong>{systemStatus.isOnline ? 'Connected' : 'Offline Cache'}</strong>
              </div>
              <div className="rd-ps-summary-item">
                <span>Active Lounge</span>
                <strong>16 Gaming Setups</strong>
              </div>
            </div>
          </section>
        </aside>

        {/* Right / Main Grouped Settings Categories (Clean white rounded panels) */}
        <div className="rd-ps-groups-column">
          {visibleGroups.map((group) => (
            <section
              key={group.id}
              className="rd-ps-group"
              aria-labelledby={`settings-group-${group.id}`}
            >
              <h2 id={`settings-group-${group.id}`} className="rd-ps-group-title">
                {group.title}
              </h2>

              <div className="rd-ps-group-card">
                {group.rows.map((row) => {
                  const Icon = row.icon;
                  return (
                    <button
                      key={row.id}
                      id={row.id}
                      type="button"
                      className="rd-ps-row"
                      onClick={() => onNavigate(row.route)}
                    >
                      <span className="rd-ps-row-icon" aria-hidden="true">
                        <Icon size={18} strokeWidth={1.9} />
                      </span>
                      <span className="rd-ps-row-copy">
                        <span className="rd-ps-row-label">{row.label}</span>
                        {row.subtitle ? (
                          <span className="rd-ps-row-sub">{row.subtitle}</span>
                        ) : null}
                      </span>
                      {row.badgeText ? (
                        <span
                          className={`rd-ps-row-badge ${row.badgeTone === 'danger' ? 'is-danger' : ''}`}
                        >
                          {row.badgeText}
                        </span>
                      ) : null}
                      <ChevronRight size={17} className="rd-ps-row-chevron" aria-hidden="true" />
                    </button>
                  );
                })}

                {group.id === 'application' && onSignOut ? (
                  <button
                    type="button"
                    id="settings-row-signout"
                    className="rd-ps-row is-danger"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                  >
                    <span className="rd-ps-row-icon is-danger" aria-hidden="true">
                      <LogOut size={18} strokeWidth={1.9} />
                    </span>
                    <span className="rd-ps-row-copy">
                      <span className="rd-ps-row-label">
                        {signingOut ? 'Signing out…' : 'Sign Out'}
                      </span>
                      <span className="rd-ps-row-sub">
                        End the active staff session on this device
                      </span>
                    </span>
                    <ChevronRight size={17} className="rd-ps-row-chevron" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
