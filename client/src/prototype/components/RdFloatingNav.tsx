import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';

export interface RdFloatingNavItem {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly badgeCount?: number;
}

export interface RdFloatingNavProps {
  items: readonly RdFloatingNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  fabLabel?: string;
  fabIcon?: ReactNode;
  onFabClick?: () => void;
  position?: 'inline' | 'fixed';
  className?: string;
}

export function RdFloatingNav({
  items,
  activeId,
  onSelect,
  fabLabel = 'Quick start session',
  fabIcon,
  onFabClick,
  position = 'inline',
  className = '',
}: RdFloatingNavProps) {
  return (
    <div
      className={[
        'rd-floating-dock-wrap',
        position === 'fixed' ? 'is-fixed' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <nav className="rd-floating-pill-nav" aria-label="Prototype mobile navigation">
        {items.map((item) => {
          const isActive = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              className={`rd-floating-nav-item${isActive ? ' is-active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelect(item.id)}
            >
              <span className="rd-floating-nav-icon">
                {item.icon}
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                  <span className="rd-floating-nav-badge rd-tabular" aria-label={`${item.badgeCount} active`}>
                    {item.badgeCount}
                  </span>
                )}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
      <button
        type="button"
        className="rd-floating-fab"
        aria-label={fabLabel}
        title={fabLabel}
        onClick={onFabClick}
      >
        {fabIcon ?? <Plus size={24} strokeWidth={2.5} />}
      </button>
    </div>
  );
}
