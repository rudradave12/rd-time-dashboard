import { 
  Activity,
  AlertTriangle,
  CalendarCheck, 
  CalendarDays,
  History, 
  LayoutDashboard, 
  PlayCircle,
  Radio,
  Receipt,
  Settings, 
  Tv,
} from 'lucide-react';
import { RdBrandIcon } from '../common/RdBrandIcon.tsx';

export type NavItem = 'dashboard' | 'sessions' | 'bookings' | 'operations' | 'availability' | 'conflicts' | 'history' | 'pos-bills' | 'display' | 'settings';

interface SidebarProps {
  currentView: NavItem;
  onSelectView: (view: NavItem) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
  bookingsCount?: number;
}

export function Sidebar({ 
  currentView, 
  onSelectView, 
  activeSessionsCount,
  conflictsCount = 0,
  bookingsCount
}: SidebarProps) {
  const menuItems: { 
    id: NavItem; 
    label: string; 
    icon: any; 
    badge?: number; 
    badgeVariant?: 'default' | 'danger' 
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'sessions', label: 'Active Sessions', icon: PlayCircle, badge: activeSessionsCount },
    { id: 'bookings', label: 'Bookings', icon: CalendarCheck, badge: bookingsCount },
    { id: 'operations', label: 'Operations Board', icon: CalendarDays },
    { id: 'availability', label: 'Live Availability', icon: Activity },
    { 
      id: 'conflicts', 
      label: 'Conflicts', 
      icon: AlertTriangle, 
      badge: conflictsCount,
      badgeVariant: 'danger'
    },
    { id: 'history', label: 'History', icon: History },
    { id: 'pos-bills', label: 'POS Bills', icon: Receipt },
    { id: 'display', label: 'TV Display', icon: Tv },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <aside className="sidebar">
      {/* Brand Header */}
      <div className="sidebar-brand">
        <div className="sidebar-brand-icon" style={{ background: 'transparent', padding: 0 }}>
          <RdBrandIcon size={32} />
        </div>
        <div className="sidebar-brand-text">
          <span className="brand-title">RD DASHBOARD</span>
        </div>
      </div>

      {/* Navigation List */}
      <nav className="sidebar-nav">
        <div className="sidebar-nav-section-title">MAIN OPERATIONS</div>
        {menuItems.map((item) => {
          const Icon = item.icon;
          const isActive = currentView === item.id;
          const isDangerBadge = item.badgeVariant === 'danger' && item.badge && item.badge > 0;

          return (
            <button
              key={item.id}
              id={`nav-${item.id}`}
              className={`sidebar-nav-item ${isActive ? 'active' : ''}`}
              onClick={() => onSelectView(item.id)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                <Icon 
                  size={18} 
                  className="nav-icon" 
                  color={item.id === 'conflicts' && conflictsCount > 0 ? '#e1a09a' : undefined} 
                />
                <span style={item.id === 'conflicts' && conflictsCount > 0 ? { color: '#e1a09a', fontWeight: 700 } : undefined}>
                  {item.label}
                </span>
              </div>
              {item.badge !== undefined && item.badge > 0 ? (
                <span 
                  className="nav-badge"
                  style={isDangerBadge ? { background: '#d17b76', color: '#fff', fontWeight: 800 } : undefined}
                >
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Sidebar Footer: Mode Badge */}
      <div className="sidebar-footer">
        <div className="sidebar-status-box">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.25rem' }}>
            <Radio size={14} color="var(--accent-emerald)" />
            <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.04em', color: 'var(--text-secondary)' }}>
              LOCAL SERVER
            </span>
          </div>
          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
            Device-Independent Host
          </span>
        </div>
      </div>
    </aside>
  );
}
