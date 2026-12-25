import React from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  CalendarClock,
  Clock,
  Gamepad2,
  Pause,
  Wrench,
  Zap,
} from 'lucide-react';
import type { OperationsStationCardModel } from '../../utils/operationsBoardModel.ts';

interface OperationsStationCardProps {
  card: OperationsStationCardModel;
  onSelect: (stationId: string) => void;
}

function renderStatusBarIcon(card: OperationsStationCardModel) {
  if (card.isMaintenance) return <Wrench size={15} />;
  if (card.isBeforeOpening || card.state === 'closed') return <Clock size={15} />;
  if (card.state === 'paused') return <Pause size={15} />;
  if (card.state === 'live' || card.state === 'overdue') return <Gamepad2 size={15} />;
  if (card.state === 'booked') return <CalendarClock size={15} />;
  return <Zap size={15} />;
}

export const OperationsStationCard: React.FC<OperationsStationCardProps> = ({
  card,
  onSelect,
}) => {
  const clampedWidth = Math.min(100, Math.max(22, Math.round(card.progressPercent)));

  return (
    <button
      type="button"
      id={`ops-station-card-${card.stationId}`}
      data-testid={`ops-station-card-${card.stationId}`}
      data-station-name={card.displayName}
      className={`rd-ops-card theme-${card.themeKey}`}
      onClick={() => onSelect(card.stationId)}
      aria-label={`${card.displayName}. ${card.insetTop}. ${card.insetMid}. View details.`}
    >
      <div className="rd-ops-dot-matrix" aria-hidden="true" />

      <div className="rd-ops-card-top">
        <div className="rd-ops-card-left">
          <div className="rd-ops-card-code-row">
            <span className="rd-ops-card-code">{card.displayName}</span>
            <ArrowRight size={15} color="#F16B36" aria-hidden="true" />
            <span className="rd-ops-card-status-code">{card.statusCode}</span>
          </div>

          <div className="rd-ops-card-times">
            <div>
              <span className="rd-ops-card-time-val">{card.startValue}</span>
              <span className="rd-ops-card-time-lbl">{card.startLabel}</span>
            </div>
            <div>
              <span className="rd-ops-card-time-val">{card.endValue}</span>
              <span className="rd-ops-card-time-lbl">{card.endLabel}</span>
            </div>
          </div>
        </div>

        <div className="rd-ops-card-inset">
          <div className="rd-ops-inset-head">
            <span className="rd-ops-inset-top">{card.insetTop}</span>
            <span className="rd-ops-inset-ico" aria-hidden="true">
              <ArrowLeftRight size={11} />
            </span>
          </div>
          <span className="rd-ops-inset-mid">{card.insetMid}</span>
          <span className={`rd-ops-inset-bot theme-${card.themeKey}`}>{card.insetBot}</span>
        </div>
      </div>

      <div className="rd-ops-track-recess">
        <div
          className={`rd-ops-glow-bar theme-${card.themeKey}`}
          style={{ width: `${clampedWidth}%` }}
        >
          {renderStatusBarIcon(card)}
        </div>
        <span className="rd-ops-track-dur">{card.durationBadge}</span>
      </div>
    </button>
  );
};
