import React from 'react';
import { RefreshCw } from 'lucide-react';

interface MobileActionBarProps {
  onCancel: () => void;
  onSubmit?: (e?: any) => void | Promise<void>;
  submitLabel: string; // e.g. "Confirm Booking" or "Launch Session"
  setupsCount: number;
  playersCount: number;
  disabled?: boolean;
  isSubmitting?: boolean;
  submittingLabel?: string;
  cancelLabel?: string;
  icon?: React.ReactNode;
  id?: string;
}

/**
 * MobileActionBar (Unified across Regular Session and Advanced Booking):
 * - Clean two-button compact action footer: [ Cancel ] [ Submit (Title + Sub-count) ]
 * - Standard mobile action height (~46-48px), minimum 44×44px touch targets
 * - Respects env(safe-area-inset-bottom) and avoids covering form content
 */
export const MobileActionBar: React.FC<MobileActionBarProps> = ({
  onCancel,
  onSubmit,
  submitLabel,
  setupsCount,
  playersCount,
  disabled = false,
  isSubmitting = false,
  submittingLabel = 'Processing...',
  cancelLabel = 'Cancel',
  icon,
  id,
}) => {
  return (
    <div className="mobile-action-bar-container">
      <div className="mobile-action-bar-inner">
        <button
          type="button"
          className="btn btn-secondary mobile-action-cancel"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          {cancelLabel}
        </button>

        <button
          type="button"
          id={id}
          className="btn btn-primary mobile-action-submit"
          onClick={onSubmit}
          disabled={disabled || isSubmitting}
        >
          {isSubmitting ? (
            <div className="mobile-action-btn-content">
              <RefreshCw size={15} className="spinning" />
              <span className="mobile-action-title">{submittingLabel}</span>
            </div>
          ) : (
            <div className="mobile-action-btn-content">
              <div className="mobile-action-title-row">
                {icon}
                <span className="mobile-action-title">{submitLabel}</span>
              </div>
              <span className="mobile-action-sub">
                {setupsCount} {setupsCount === 1 ? 'setup' : 'setups'} · {playersCount} {playersCount === 1 ? 'player' : 'players'}
              </span>
            </div>
          )}
        </button>
      </div>
    </div>
  );
};
