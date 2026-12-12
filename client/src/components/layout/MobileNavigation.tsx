import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarCheck,
  CalendarDays,
  History,
  LayoutDashboard,
  MoreHorizontal,
  PlayCircle,
  Receipt,
  Settings,
  Tv,
  X,
} from 'lucide-react';
import { NavItem } from './Sidebar.tsx';

interface MobileNavigationProps {
  currentView: NavItem;
  onSelectView: (view: NavItem) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
}

type NavigationItem = {
  id: NavItem;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: number;
  isDanger?: boolean;
};

const primaryItems: NavigationItem[] = [
  { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
  { id: 'sessions', label: 'Sessions', icon: PlayCircle },
  { id: 'bookings', label: 'Bookings', icon: CalendarCheck },
  { id: 'operations', label: 'Board', icon: CalendarDays },
];

const secondaryItems: NavigationItem[] = [
  { id: 'availability', label: 'Availability', icon: Activity },
  { id: 'conflicts', label: 'Conflicts', icon: AlertTriangle, isDanger: true },
  { id: 'history', label: 'History', icon: History },
  { id: 'pos-bills', label: 'POS Bills', icon: Receipt },
  { id: 'display', label: 'TV Display', icon: Tv },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function MobileNavigation({
  currentView,
  onSelectView,
  activeSessionsCount,
  conflictsCount = 0,
}: MobileNavigationProps) {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const isSecondaryView = secondaryItems.some((item) => item.id === currentView);

  useEffect(() => {
    setIsMoreOpen(false);
  }, [currentView]);

  const itemBadge = (item: NavigationItem): number | undefined => {
    if (item.id === 'sessions') return activeSessionsCount;
    if (item.id === 'conflicts') return conflictsCount;
    return item.badge;
  };

  const selectItem = (item: NavigationItem) => {
    onSelectView(item.id);
    setIsMoreOpen(false);
  };

  return (
    <>
      {isMoreOpen && (
        <div className="mobile-nav-more-backdrop" data-scroll-lock-overlay="true" onClick={() => setIsMoreOpen(false)}>
          <section id="mobile-nav-more-sheet" className="mobile-nav-more-sheet" aria-label="More navigation" onClick={(event) => event.stopPropagation()} data-scrollable="true">
            <div className="mobile-nav-more-header">
              <div>
                <span>MORE</span>
                <strong>Workspace</strong>
              </div>
              <button type="button" onClick={() => setIsMoreOpen(false)} aria-label="Close more navigation">
                <X size={18} />
              </button>
            </div>
            <div className="mobile-nav-more-list">
              {secondaryItems.map((item) => {
                const Icon = item.icon;
                const badge = itemBadge(item);
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`mobile-nav-more-item ${isActive ? 'active' : ''} ${item.isDanger && (badge || 0) > 0 ? 'attention' : ''}`}
                    onClick={() => selectItem(item)}
                  >
                    <span className="mobile-nav-more-icon"><Icon size={19} /></span>
                    <span>{item.label}</span>
                    {badge && badge > 0 ? <em>{badge}</em> : <i>›</i>}
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}

      <nav className="mobile-nav" aria-label="Primary navigation">
        {primaryItems.map((item) => {
          const Icon = item.icon;
          const badge = itemBadge(item);
          const isActive = currentView === item.id;
          return (
            <button
              key={item.id}
              id={`mobile-nav-${item.id}`}
              type="button"
              className={`mobile-nav-item ${isActive ? 'active' : ''}`}
              onClick={() => selectItem(item)}
              aria-current={isActive ? 'page' : undefined}
            >
              <span className="mobile-nav-icon-wrap">
                <Icon size={19} />
                {badge && badge > 0 ? <span className="mobile-nav-badge">{badge}</span> : null}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
        <button
          id="mobile-nav-more"
          type="button"
          className={`mobile-nav-item ${isSecondaryView ? 'active' : ''}`}
          onClick={() => setIsMoreOpen((open) => !open)}
          aria-expanded={isMoreOpen}
          aria-controls="mobile-nav-more-sheet"
        >
          <span className="mobile-nav-icon-wrap">
            <MoreHorizontal size={20} />
            {conflictsCount > 0 ? <span className="mobile-nav-badge mobile-nav-danger-badge">{conflictsCount}</span> : null}
          </span>
          <span>More</span>
        </button>
      </nav>
    </>
  );
}
