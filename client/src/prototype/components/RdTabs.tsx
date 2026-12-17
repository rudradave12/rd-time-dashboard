import type { KeyboardEvent, ReactNode } from 'react';

export interface RdTabItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly count?: number;
}

export interface RdTabsProps<T extends string> {
  items: readonly RdTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}

export function RdTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className = '',
}: RdTabsProps<T>) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (items.length <= 1) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(items[(index + 1) % items.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(items[(index - 1 + items.length) % items.length].id);
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={['rd-tabs', className].filter(Boolean).join(' ')}
    >
      {items.map((item, idx) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className="rd-tab-btn"
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {item.icon && <span className="rd-btn-icon-slot" aria-hidden="true">{item.icon}</span>}
            <span>{item.label}</span>
            {typeof item.count === 'number' && (
              <span className="rd-tab-count rd-tabular">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
