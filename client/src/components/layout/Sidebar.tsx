import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarCheck,
  CalendarDays,
  History,
  LayoutDashboard,
  PlayCircle,
  Plus,
  Printer,
  Receipt,
  Settings,
  Tv,
  UtensilsCrossed,
} from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';
import {
  canRoleAccessRoute,
  FullAppRoute,
  PrimaryNavRoute,
} from '../../utils/navigationModel.ts';
import {
  useVerifiedAccountRole,
  type VerifiedAccountRole,
} from '../../services/staffRoleService.ts';

export type NavItem = PrimaryNavRoute;

interface SidebarProps {
  currentView: FullAppRoute;
  onSelectView: (view: FullAppRoute) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
  bookingsCount?: number;
  previewRole?: VerifiedAccountRole;
}

interface SidebarSection {
  title: string;
  items: {
    id: FullAppRoute;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    badgeVariant?: 'default' | 'danger';
    matchViews?: FullAppRoute[];
  }[];
}

const SETTINGS_GROUP_ROUTES: FullAppRoute[] = [
  'settings',
  'tools',
  'profile',
  'profile-edit',
  'settings-notifications',
  'settings-preferences',
  'settings-security',
  'settings-payments',
  'settings-digital-wallet',
  'settings-setups',
  'settings-staff-access',
  'settings-devices',
  'settings-help',
  'settings-about',
];

export function Sidebar({
  currentView,
  onSelectView,
  activeSessionsCount,
  conflictsCount = 0,
  bookingsCount,
  previewRole,
}: SidebarProps) {
  const { role, permissions } = useVerifiedAccountRole();
  const effectiveRole: VerifiedAccountRole | null = previewRole ?? role;
  const effectivePermissions = previewRole === 'admin' ? null : permissions;

  const sections: SidebarSection[] = [
    {
      title: 'Operations',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        {
          id: 'sessions',
          label: 'Active Sessions',
          icon: PlayCircle,
          badge: activeSessionsCount,
          matchViews: ['sessions', 'session-detail', 'session-food', 'new-session'],
        },
        { id: 'availability', label: 'Live Availability', icon: Activity },
        {
          id: 'bookings',
          label: 'Bookings',
          icon: CalendarCheck,
          badge: bookingsCount,
          matchViews: ['bookings', 'new-booking', 'booking-detail', 'booking-edit'],
        },
        { id: 'operations', label: 'Operations Board', icon: CalendarDays },
        {
          id: 'conflicts',
          label: 'Conflicts',
          icon: AlertTriangle,
          badge: conflictsCount,
          badgeVariant: 'danger',
        },
      ],
    },
    {
      title: 'Billing & Insights',
      items: [
        {
          id: 'pos-bills',
          label: 'POS Counter',
          icon: Receipt,
          matchViews: [
            'pos-bills',
            'pos-new-sale',
            'pos-collection',
            'pos-all-bills',
            'pos-bill-detail',
            'pos-food',
            'pos-cart',
            'pos-checkout',
            'pos-financials',
            'pos-financials-food',
            'pos-financials-setup',
            'pos-financials-exports',
          ],
        },
        {
          id: 'history',
          label: 'Session History',
          icon: History,
          matchViews: [
            'history',
            'history-session-detail',
            'history-food-orders',
            'history-food-order-detail',
          ],
        },
        { id: 'analytics', label: 'Business Analytics', icon: BarChart3 },
      ],
    },
    {
      title: 'Management',
      items: [
        { id: 'food-menu', label: 'Food Menu', icon: UtensilsCrossed },
        { id: 'settings-hardware', label: 'Printer & Hardware', icon: Printer },
        { id: 'settings-staff-access', label: 'Staff Access', icon: Settings },
        { id: 'display', label: 'TV Display', icon: Tv },
        {
          id: 'settings',
          label: 'Profile & Settings',
          icon: Settings,
          matchViews: SETTINGS_GROUP_ROUTES,
        },
      ],
    },
  ];

  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) =>
        canRoleAccessRoute(effectiveRole, item.id, effectivePermissions),
      ),
    }))
    .filter((section) => section.items.length > 0);

  return (
    <aside className="sidebar" aria-label="Workspace navigation">
      <div className="sidebar-brand">
        <div className="sidebar-brand-icon" style={{ background: 'transparent', overflow: 'hidden' }}>
          <RdBrandIcon size={40} withOuterFrame={false} />
        </div>
        <div className="sidebar-brand-text">
          <span className="brand-title">RD GAME ZONE</span>
          <span className="brand-subtitle">Lounge Operations</span>
        </div>
      </div>

      {canRoleAccessRoute(effectiveRole, 'new-session', effectivePermissions) && (
        <button
          type="button"
          id="sidebar-quick-new-session"
          className="sidebar-quick-cta"
          onClick={() => onSelectView('new-session')}
        >
          <Plus size={17} strokeWidth={2.5} />
          <span>New Session</span>
        </button>
      )}

      <nav className="sidebar-nav" aria-label="Main sections">
        {visibleSections.map((section) => (
          <div key={section.title}>
            <div className="sidebar-nav-section-title">{section.title}</div>
            {section.items.map((item) => {
              const Icon = item.icon;
              const isActive = item.matchViews
                ? item.matchViews.includes(currentView)
                : currentView === item.id;
              const isDangerBadge = item.badgeVariant === 'danger' && Boolean(item.badge && item.badge > 0);

              return (
                <button
                  key={item.id}
                  id={`nav-${item.id}`}
                  type="button"
                  className={`sidebar-nav-item ${isActive ? 'active' : ''} ${isDangerBadge ? 'has-alert' : ''}`}
                  onClick={() => onSelectView(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', minWidth: 0 }}>
                    <Icon size={18} className="nav-icon" />
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {item.label}
                    </span>
                  </span>
                  {item.badge !== undefined && item.badge > 0 ? (
                    <span className={`nav-badge ${isDangerBadge ? 'is-danger' : ''}`}>
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-status-box">
          <span style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--rd-primary)' }}>
            RD Game Zone
          </span>
          <span style={{ fontSize: '0.74rem', color: 'var(--rd-ink-muted)' }}>
            10:00 AM – 11:30 PM · 16 Setups
          </span>
        </div>
      </div>
    </aside>
  );
}
