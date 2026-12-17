import type { ReactNode } from 'react';

export type RdBadgeVariant = 'numeric' | 'dot';
export type RdBadgeTone = 'running' | 'paused' | 'expiring' | 'orange' | 'info';

export interface RdBadgeProps {
  variant?: RdBadgeVariant;
  tone?: RdBadgeTone;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}

export function RdBadge({
  variant = 'dot',
  tone = 'orange',
  pulse = false,
  className = '',
  children,
}: RdBadgeProps) {
  const classes = [
    'rd-badge',
    variant === 'numeric' ? 'rd-badge-numeric' : `rd-badge-dot rd-badge-tone-${tone}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes}>
      {variant === 'dot' && (
        <span
          className={`rd-badge-dot-indicator${pulse ? ' is-pulsing' : ''}`}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
