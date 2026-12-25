import { AlertTriangle, RotateCw } from 'lucide-react';

interface DigitalWalletErrorBannerProps {
  readonly message: string;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
  readonly testId?: string;
}

export function DigitalWalletErrorBanner({
  message,
  onRetry,
  retrying = false,
  testId = 'dw-error-banner',
}: DigitalWalletErrorBannerProps) {
  return (
    <div className="rd-dw-error-banner" role="alert" data-testid={testId}>
      <div className="rd-dw-error-copy">
        <AlertTriangle size={17} className="rd-dw-error-icon" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry ? (
        <button
          type="button"
          className="rd-dw-retry-btn"
          disabled={retrying}
          onClick={onRetry}
        >
          <RotateCw size={13} className={retrying ? 'rd-dw-spin' : undefined} />
          <span>{retrying ? 'Retrying…' : 'Retry'}</span>
        </button>
      ) : null}
    </div>
  );
}
