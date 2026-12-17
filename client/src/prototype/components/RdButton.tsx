import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type RdButtonVariant = 'primary' | 'gradient' | 'glass' | 'dark' | 'icon';
export type RdButtonSize = 'sm' | 'md';

export interface RdButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: RdButtonVariant;
  size?: RdButtonSize;
  icon?: ReactNode;
  iconPosition?: 'left' | 'right';
  fullWidth?: boolean;
}

export function RdButton({
  variant = 'primary',
  size = 'md',
  icon,
  iconPosition = 'left',
  fullWidth = false,
  type = 'button',
  className = '',
  children,
  ...rest
}: RdButtonProps) {
  const classes = [
    'rd-btn',
    `rd-btn-${variant}`,
    size === 'sm' ? 'rd-btn-sm' : '',
    fullWidth ? 'rd-btn-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {icon && iconPosition === 'left' && <span className="rd-btn-icon-slot" aria-hidden="true">{icon}</span>}
      {children}
      {icon && iconPosition === 'right' && <span className="rd-btn-icon-slot" aria-hidden="true">{icon}</span>}
    </button>
  );
}
