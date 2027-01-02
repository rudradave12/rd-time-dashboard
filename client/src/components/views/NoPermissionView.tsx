import React from 'react';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import type { FullAppRoute } from '../../utils/navigationModel.ts';
import { NO_PERMISSION_LABEL } from '../../utils/staffAccessModel.ts';
import '../../styles/staff-access.css';

interface NoPermissionViewProps {
  readonly areaTitle?: string;
  readonly reason?: string;
  readonly onNavigate?: (view: FullAppRoute) => void;
  readonly compact?: boolean;
}

export const NoPermissionView: React.FC<NoPermissionViewProps> = ({
  areaTitle,
  reason,
  onNavigate,
  compact = false,
}) => {
  return (
    <div
      className={compact ? 'rd-no-perm-inline' : 'view-container rd-no-perm-page'}
      data-testid="no-permission-view"
      role="status"
      aria-live="polite"
    >
      <div className="rd-no-perm-card">
        <div className="rd-no-perm-badge-row">
          <span className="rd-no-perm-icon-wrap" aria-hidden="true">
            <ShieldAlert size={22} />
          </span>
          <span className="rd-no-perm-pill" data-testid="no-permission-label">
            {NO_PERMISSION_LABEL}
          </span>
        </div>

        <h1 className="rd-no-perm-title">
          {areaTitle ? `${areaTitle}: ${NO_PERMISSION_LABEL}` : NO_PERMISSION_LABEL}
        </h1>

        <p className="rd-no-perm-copy">
          {reason ||
            'Your Staff account does not have permission to view or operate this section. Restricted financial, collection, history, wallet, and administration records are locked.'}
        </p>

        {onNavigate && (
          <div className="rd-no-perm-actions">
            <button
              type="button"
              className="rd-no-perm-back-btn"
              onClick={() => onNavigate('dashboard')}
              data-testid="no-permission-back-btn"
            >
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Return to Dashboard</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
