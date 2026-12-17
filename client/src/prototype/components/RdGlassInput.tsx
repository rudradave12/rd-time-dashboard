import type { InputHTMLAttributes, ReactNode } from 'react';

export interface RdGlassInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  id: string;
  label: string;
  hideLabel?: boolean;
  leadingIcon?: ReactNode;
  trailingSlot?: ReactNode;
  highlighted?: boolean;
  error?: string | null;
}

export function RdGlassInput({
  id,
  label,
  hideLabel = false,
  leadingIcon,
  trailingSlot,
  highlighted = false,
  error = null,
  className = '',
  ...rest
}: RdGlassInputProps) {
  const shellClasses = [
    'rd-glass-input-shell',
    highlighted ? 'is-highlighted' : '',
    error ? 'has-error' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="rd-glass-input-field">
      <label
        htmlFor={id}
        className={hideLabel ? 'rd-sr-only' : 'rd-glass-input-label'}
      >
        {label}
      </label>
      <div className={shellClasses}>
        {leadingIcon && (
          <span className="rd-glass-input-leading" aria-hidden="true">
            {leadingIcon}
          </span>
        )}
        <input
          id={id}
          className="rd-glass-input-control"
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={error ? `${id}-error` : undefined}
          {...rest}
        />
        {trailingSlot && (
          <div className="rd-glass-input-trailing">{trailingSlot}</div>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} className="rd-glass-input-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
