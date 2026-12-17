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
  FullAppRoute,
  getActiveMobileTab,
  getMobileFabConfig,
} from '../../utils/navigationModel.ts';

interface MobileNavigationProps {
  currentView: FullAppRoute;
  onSelectView: (view: FullAppRoute) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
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
}: MobileNavigationProps) {
  const activeTab = getActiveMobileTab(currentView);
  const fab = getMobileFabConfig(currentView);

  return (
    <div className={`mobile-nav-dock ${fab.visible ? 'has-fab' : 'no-fab'}`}>
      <nav className="mobile-nav-pill" aria-label="Primary mobile navigation">
        {primaryTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          const badge =
            tab.id === 'sessions'
              ? activeSessionsCount
              : tab.id === 'settings'
                ? conflictsCount
                : 0;
          const isDanger = tab.id === 'settings' && conflictsCount > 0;

          return (
            <button
              key={tab.id}
              id={`mobile-nav-${tab.id === 'settings' ? 'more' : tab.id}`}
              type="button"
              className={`mobile-nav-btn ${isActive ? 'active' : ''}`}
              onClick={() => onSelectView(tab.id)}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon size={19} strokeWidth={isActive ? 2.4 : 2} />
              <span>{tab.label}</span>
              {badge > 0 ? (
                <span className={`mobile-nav-badge-dot ${isDanger ? 'is-danger' : ''}`}>
                  {badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {fab.visible && (
        <button
          id="mobile-nav-fab-action"
          type="button"
          className="mobile-nav-fab"
          onClick={() => onSelectView(fab.target)}
          aria-label={fab.label}
          title={fab.label}
        >
          {fab.target === 'new-booking' ? (
            <CalendarPlus size={22} strokeWidth={2.5} />
          ) : (
            <Plus size={24} strokeWidth={2.75} />
          )}
        </button>
      )}
    </div>
  );
}
