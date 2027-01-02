import {
  Activity,
  CalendarPlus,
  LayoutDashboard,
  PlayCircle,
  Plus,
  Receipt,
  Settings,
} from 'lucide-react';
import {
  canRoleAccessRoute,
  FullAppRoute,
  getActiveMobileTab,
  getMobileFabConfig,
} from '../../utils/navigationModel.ts';
import {
  useVerifiedAccountRole,
  type VerifiedAccountRole,
} from '../../services/staffRoleService.ts';

interface MobileNavigationProps {
  currentView: FullAppRoute;
  onSelectView: (view: FullAppRoute) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
  previewRole?: VerifiedAccountRole;
}

const primaryTabs = [
  { id: 'dashboard' as const, label: 'Home', icon: LayoutDashboard },
  { id: 'sessions' as const, label: 'Sessions', icon: PlayCircle },
  { id: 'availability' as const, label: 'Live', icon: Activity },
  { id: 'pos-bills' as const, label: 'POS', icon: Receipt },
  { id: 'settings' as const, label: 'More', icon: Settings },
];

export function MobileNavigation({
  currentView,
  onSelectView,
  activeSessionsCount,
  conflictsCount = 0,
  previewRole,
}: MobileNavigationProps) {
  const { role, permissions } = useVerifiedAccountRole();
  const effectiveRole: VerifiedAccountRole | null = previewRole ?? role;
  const effectivePermissions = previewRole === 'admin' ? null : permissions;
  const activeTab = getActiveMobileTab(currentView);
  const fab = getMobileFabConfig(currentView);
  const visibleTabs = primaryTabs.filter((tab) =>
    canRoleAccessRoute(effectiveRole, tab.id, effectivePermissions),
  );
  const showFab =
    fab.visible && canRoleAccessRoute(effectiveRole, fab.target, effectivePermissions);

  return (
    <div className={`mobile-nav-dock ${showFab ? 'has-fab' : 'no-fab'}`}>
      <nav className="mobile-nav-pill" aria-label="Primary mobile navigation">
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          const badge =
            tab.id === 'sessions'
              ? activeSessionsCount
              : tab.id === 'settings' && effectiveRole === 'admin'
                ? conflictsCount
                : 0;
          const isDanger = tab.id === 'settings' && effectiveRole === 'admin' && conflictsCount > 0;

          return (
            <button
              key={tab.id}
              id={`mobile-nav-${tab.id === 'settings' ? 'more' : tab.id}`}
              type="button"
              className={`mobile-nav-btn ${isActive ? 'active' : ''}`}
              onClick={() => onSelectView(tab.id)}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className="mobile-nav-ico-wrap" aria-hidden="true">
                <Icon size={20} strokeWidth={isActive ? 2.35 : 1.95} />
              </span>
              <span className="mobile-nav-label">{tab.label}</span>
              {badge > 0 ? (
                <span className={`mobile-nav-badge-dot ${isDanger ? 'is-danger' : ''}`}>
                  {badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {showFab && (
        <button
          id="mobile-nav-fab-action"
          type="button"
          className="mobile-nav-fab"
          onClick={() => onSelectView(fab.target)}
          aria-label={fab.label}
          title={fab.label}
        >
          {fab.target === 'new-booking' ? (
            <CalendarPlus size={22} strokeWidth={2.4} />
          ) : (
            <Plus size={24} strokeWidth={2.6} />
          )}
        </button>
      )}

      <div id="rd-mobile-nav-trailing-slot" className="mobile-nav-trailing-slot" />
    </div>
  );
}
