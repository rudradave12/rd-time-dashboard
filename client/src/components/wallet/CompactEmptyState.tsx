import type { ReactNode } from 'react';

interface CompactEmptyStateProps {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly actionTestId?: string;
  readonly testId?: string;
}

export function CompactEmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionTestId,
  testId,
}: CompactEmptyStateProps) {
  return (
    <div className="rd-dw-empty-box" data-testid={testId}>
      {icon ? <span className="rd-dw-empty-icon">{icon}</span> : null}
      <strong>{title}</strong>
      <span>{description}</span>
      {actionLabel && onAction ? (
        <button
          type="button"
          className="rd-dw-empty-cta-btn"
          data-testid={actionTestId}
          onClick={onAction}
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
