import { AlertTriangle, ArrowUpRight, Gamepad2, Monitor } from 'lucide-react';
import type { DashboardSummary } from '@rd-dashboard/shared';
import type { FullAppRoute } from '../../utils/navigationModel.ts';

interface SummaryCardsProps {
  summary: DashboardSummary;
  attentionCount?: number;
  conflictsCount?: number;
  onNavigate?: (view: FullAppRoute) => void;
  canNavigateSessions?: boolean;
  canNavigateAvailability?: boolean;
}

export function SummaryCards({
  summary,
  attentionCount = 0,
  conflictsCount = 0,
  onNavigate,
  canNavigateSessions = true,
  canNavigateAvailability = true,
}: SummaryCardsProps) {
  const totalSetups = summary.totalSetupsCount || 16;
  const totalAlerts = conflictsCount > 0 ? conflictsCount : attentionCount;
  const showAttentionCard = totalAlerts > 0;

  return (
    <div
      className={`rd-hd-kpi-row ${showAttentionCard ? 'has-three' : 'has-two'}`}
      aria-label="Operational overview metrics"
    >
      {/* 1. Active Sessions */}
      <button
        type="button"
        className="rd-hd-kpi-card"
        disabled={!canNavigateSessions}
        onClick={() => canNavigateSessions && onNavigate?.('sessions')}
        aria-label={`Active Sessions: ${summary.activeSessionsCount}`}
      >
        <div className="rd-hd-kpi-top">
          <span className="rd-hd-kpi-icon is-orange" aria-hidden="true">
            <Gamepad2 size={18} />
          </span>
          <ArrowUpRight size={16} className="rd-hd-kpi-arrow" aria-hidden="true" />
        </div>
        <div className="rd-hd-kpi-body">
          <strong className="rd-hd-kpi-value tabular-nums">{summary.activeSessionsCount}</strong>
          <span className="rd-hd-kpi-label">Active Sessions</span>
        </div>
      </button>

      {/* 2. Available Setups */}
      <button
        type="button"
        className="rd-hd-kpi-card"
        disabled={!canNavigateAvailability}
        onClick={() => canNavigateAvailability && onNavigate?.('availability')}
        aria-label={`Available Setups: ${summary.availableSetupsCount} of ${totalSetups}`}
      >
        <div className="rd-hd-kpi-top">
          <span className="rd-hd-kpi-icon is-emerald" aria-hidden="true">
            <Monitor size={18} />
          </span>
          <ArrowUpRight size={16} className="rd-hd-kpi-arrow" aria-hidden="true" />
        </div>
        <div className="rd-hd-kpi-body">
          <strong className="rd-hd-kpi-value tabular-nums">
            {summary.availableSetupsCount}
            <small className="rd-hd-kpi-denom">/{totalSetups}</small>
          </strong>
          <span className="rd-hd-kpi-label">Available Setups</span>
        </div>
      </button>

      {/* 3. Conditional Attention Card (only shown when stations need check-in or conflicts exist) */}
      {showAttentionCard && (
        <button
          type="button"
          className={`rd-hd-kpi-card ${conflictsCount > 0 ? 'is-danger' : 'is-warning'}`}
          onClick={() => onNavigate?.(conflictsCount > 0 ? 'conflicts' : 'sessions')}
          aria-label={
            conflictsCount > 0
              ? `Booking Conflicts: ${conflictsCount}`
              : `Stations needing attention: ${attentionCount}`
          }
        >
          <div className="rd-hd-kpi-top">
            <span
              className={`rd-hd-kpi-icon ${conflictsCount > 0 ? 'is-danger' : 'is-amber'}`}
              aria-hidden="true"
            >
              <AlertTriangle size={18} />
            </span>
            <ArrowUpRight size={16} className="rd-hd-kpi-arrow" aria-hidden="true" />
          </div>
          <div className="rd-hd-kpi-body">
            <strong className="rd-hd-kpi-value tabular-nums">{totalAlerts}</strong>
            <span className="rd-hd-kpi-label">
              {conflictsCount > 0 ? 'Conflicts' : 'Check-in Soon'}
            </span>
          </div>
        </button>
      )}
    </div>
  );
}
