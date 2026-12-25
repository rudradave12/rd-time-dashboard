import { CalendarClock, Home, Search, UserPlus, Users } from 'lucide-react';
import type { DigitalWalletTab } from '@rd-dashboard/shared';

interface DigitalWalletBottomNavigationProps {
  readonly activeTab: DigitalWalletTab;
  readonly expiryBadgeCount: number;
  readonly onSelectTab: (tab: DigitalWalletTab) => void;
}

const NAV_ITEMS: ReadonlyArray<{
  readonly id: DigitalWalletTab;
  readonly label: string;
  readonly testId: string;
}> = [
  { id: 'home', label: 'Home', testId: 'dw-nav-home' },
  { id: 'search', label: 'Search', testId: 'dw-nav-search' },
  { id: 'members', label: 'Members', testId: 'dw-nav-members' },
  { id: 'registration', label: 'Registration', testId: 'dw-nav-registration' },
  { id: 'expiry', label: 'Expiry', testId: 'dw-nav-expiry' },
];

export function DigitalWalletBottomNavigation({
  activeTab,
  expiryBadgeCount,
  onSelectTab,
}: DigitalWalletBottomNavigationProps) {
  const renderIcon = (id: DigitalWalletTab, active: boolean) => {
    const strokeWidth = active ? 2.25 : 1.95;
    switch (id) {
      case 'home':
        return <Home size={19} strokeWidth={strokeWidth} />;
      case 'search':
        return <Search size={19} strokeWidth={strokeWidth} />;
      case 'members':
        return <Users size={19} strokeWidth={strokeWidth} />;
      case 'registration':
        return <UserPlus size={19} strokeWidth={strokeWidth} />;
      case 'expiry':
      default:
        return <CalendarClock size={19} strokeWidth={strokeWidth} />;
    }
  };

  return (
    <div className="rd-dw-bottom-nav-dock" data-testid="dw-bottom-nav-dock">
      <nav
        className="rd-dw-bottom-nav"
        aria-label="Digital Wallet Navigation"
        data-testid="dw-bottom-nav"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              id={item.testId}
              data-testid={item.testId}
              className={`rd-dw-bottom-nav-btn ${isActive ? 'is-active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelectTab(item.id)}
            >
              <span className="rd-dw-nav-icon-wrap">
                {renderIcon(item.id, isActive)}
                {item.id === 'expiry' && expiryBadgeCount > 0 ? (
                  <span
                    className="rd-dw-nav-badge"
                    aria-label={`${expiryBadgeCount} needing renewal`}
                  >
                    {expiryBadgeCount > 99 ? '99+' : expiryBadgeCount}
                  </span>
                ) : null}
              </span>
              <span className="rd-dw-bottom-nav-label">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
