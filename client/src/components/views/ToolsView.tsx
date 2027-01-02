import React from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarCheck,
  CalendarDays,
  ChevronRight,
  History,
  PlayCircle,
  Plus,
  Printer,
  Receipt,
  Settings,
  Tv,
  UserCircle2,
  UtensilsCrossed,
} from 'lucide-react';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { canRoleAccessRoute } from '../../utils/navigationModel.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';

interface ToolsViewProps {
  onNavigate: (view: FullAppRoute) => void;
  activeSessionsCount: number;
  conflictsCount: number;
  isOnline: boolean;
}

interface ToolDestination {
  id: FullAppRoute;
  title: string;
  subtitle: string;
  icon: typeof CalendarCheck;
  tone: 'orange' | 'green' | 'info' | 'amber' | 'danger';
  badge?: string | number;
}

export const ToolsView: React.FC<ToolsViewProps> = ({
  onNavigate,
  activeSessionsCount,
  conflictsCount,
  isOnline,
}) => {
  const { role, permissions } = useVerifiedAccountRole();
  const sections: { title: string; subtitle: string; items: ToolDestination[] }[] = [
    {
      title: 'Floor & Reservations',
      subtitle: 'Manage active play, bookings, scheduling timelines, and overlap resolution.',
      items: [
        {
          id: 'bookings',
          title: 'Bookings',
          subtitle: 'Advance reservations, arrivals & check-ins',
          icon: CalendarCheck,
          tone: 'info',
        },
        {
          id: 'operations',
          title: 'Operations Board',
          subtitle: 'Full-day timeline across all 16 setups',
          icon: CalendarDays,
          tone: 'orange',
        },
        {
          id: 'conflicts',
          title: 'Conflicts',
          subtitle: conflictsCount > 0 ? 'Resolve overlapping schedules now' : 'No active schedule overlaps',
          icon: AlertTriangle,
          tone: conflictsCount > 0 ? 'danger' : 'green',
          badge: conflictsCount > 0 ? conflictsCount : undefined,
        },
        {
          id: 'availability',
          title: 'Live Availability',
          subtitle: 'Real-time station map & slot lookup',
          icon: Activity,
          tone: 'green',
        },
      ],
    },
    {
      title: 'Revenue, POS & History',
      subtitle: 'Counter bills, completed session records, and performance insights.',
      items: [
        {
          id: 'analytics',
          title: 'Business Analytics',
          subtitle: 'Revenue trends, Cash vs UPI split & setup mix',
          icon: BarChart3,
          tone: 'orange',
        },
        {
          id: 'history',
          title: 'Session History',
          subtitle: 'Completed & cancelled sessions with receipts',
          icon: History,
          tone: 'info',
        },
        {
          id: 'pos-bills',
          title: 'POS Bills',
          subtitle: 'Counter snacks, bills & payment ledger',
          icon: Receipt,
          tone: 'amber',
        },
        {
          id: 'sessions',
          title: 'Active Sessions',
          subtitle: activeSessionsCount > 0 ? `${activeSessionsCount} running right now` : 'Floor timers & live control',
          icon: PlayCircle,
          tone: 'orange',
          badge: activeSessionsCount > 0 ? activeSessionsCount : undefined,
        },
      ],
    },
    {
      title: 'Configuration & Hardware',
      subtitle: 'Menus, thermal receipt printer, lobby TV screen, and account settings.',
      items: [
        {
          id: 'food-menu',
          title: 'Food Menu Manager',
          subtitle: 'Categories, items, add-ons & display order',
          icon: UtensilsCrossed,
          tone: 'orange',
        },
        {
          id: 'settings-hardware',
          title: 'Printer & Hardware',
          subtitle: 'KP206B-UB 58mm thermal connection & test print',
          icon: Printer,
          tone: 'info',
        },
        {
          id: 'display',
          title: 'TV Display',
          subtitle: 'Configure public lobby TV board layout',
          icon: Tv,
          tone: 'amber',
        },
        {
          id: 'settings',
          title: 'Settings Hub',
          subtitle: isOnline ? 'Cloud sync, device links & preferences' : 'Offline cache & device preferences',
          icon: Settings,
          tone: 'green',
        },
        {
          id: 'profile',
          title: 'Profile & Account',
          subtitle: 'Signed-in staff details & sign out',
          icon: UserCircle2,
          tone: 'orange',
        },
      ],
    },
  ];

  return (
    <div className="rd-tools-page view-container" data-testid="tools-page">
      <section className="rd-hero-card rd-subpage-hero">
        <div className="rd-subpage-hero-copy">
          <span className="rd-hero-eyebrow">RD Time Workspace Directory</span>
          <h1 className="rd-dash-hero-title">All Tools &amp; Management</h1>
          <p className="rd-dash-hero-sub">
            Jump directly to allowed operational modes, floor views, and account settings.
          </p>
        </div>
        <div className="rd-dash-hero-actions">
          {canRoleAccessRoute(role, 'new-session', permissions) && (
            <button
              type="button"
              className="rd-hero-btn-primary"
              onClick={() => onNavigate('new-session')}
            >
              <Plus size={16} strokeWidth={2.5} />
              <span>New Session</span>
            </button>
          )}
          {canRoleAccessRoute(role, 'new-booking', permissions) && (
            <button
              type="button"
              className="rd-hero-btn-glass"
              onClick={() => onNavigate('new-booking')}
            >
              <CalendarCheck size={15} />
              <span>New Booking</span>
            </button>
          )}
        </div>
      </section>

      <div className="rd-tools-sections">
        {sections
          .map((section) => ({
            ...section,
            items: section.items.filter((item) =>
              canRoleAccessRoute(role, item.id, permissions),
            ),
          }))
          .filter((section) => section.items.length > 0)
          .map((section) => (
          <section key={section.title} className="rd-tools-group" aria-label={section.title}>
            <div className="rd-tools-group-head">
              <h2>{section.title}</h2>
              <p>{section.subtitle}</p>
            </div>
            <div className="rd-tools-grid">
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    id={`tool-card-${item.id}`}
                    className={`rd-tool-card tone-${item.tone}`}
                    onClick={() => onNavigate(item.id)}
                  >
                    <span className={`rd-tool-icon tone-${item.tone}`}>
                      <Icon size={20} />
                    </span>
                    <span className="rd-tool-copy">
                      <span className="rd-tool-title-row">
                        <strong>{item.title}</strong>
                        {item.badge !== undefined && (
                          <span className={`rd-tool-badge ${item.tone === 'danger' ? 'is-danger' : ''}`}>
                            {item.badge}
                          </span>
                        )}
                      </span>
                      <span className="rd-tool-sub">{item.subtitle}</span>
                    </span>
                    <ChevronRight size={17} className="rd-tool-chevron" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
