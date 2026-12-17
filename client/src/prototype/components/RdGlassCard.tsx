import type { HTMLAttributes, ReactNode } from 'react';

export type RdGlassCardVariant =
  | 'elevated'
  | 'hero-gradient'
  | 'apricot-glass'
  | 'dark-sheet'
  | 'action'
  | 'interactive';

export type RdGlassCardPadding = 'none' | 'sm' | 'md' | 'lg';

export interface RdGlassCardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: RdGlassCardVariant;
  padding?: RdGlassCardPadding;
  children: ReactNode;
}

export function RdGlassCard({
  variant = 'elevated',
  padding = 'md',
  className = '',
  children,
  ...rest
}: RdGlassCardProps) {
  const classes = [
    'rd-card',
    `rd-card-${variant}`,
    `rd-pad-${padding}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} {...rest}>
      {children}
    </div>
  );
}
