import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface RdIconButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
}

export function RdIconButton({
  label,
  type = 'button',
  className = '',
  children,
  ...rest
}: RdIconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={['rd-glass-icon-btn', className].filter(Boolean).join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
}
