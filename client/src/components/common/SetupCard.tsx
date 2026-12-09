import React from 'react';
import { Check, Minus, Plus } from 'lucide-react';
import { SetupCapacityRule } from '../../utils/availabilityEngine.ts';
import { SetupTimingInfo } from './PhysicalSetupMultiSelect.tsx';

export interface SetupCardProps {
  setup: SetupCapacityRule;
  isSelected: boolean;
  playerCount: number;
  timing?: SetupTimingInfo;
  isBlocked: boolean;
  onToggleSelect: (setup: SetupCapacityRule) => void;
  onPlayerChange: (setup: SetupCapacityRule, delta: number, e?: React.MouseEvent) => void;
  className?: string;
  selectedStatusText?: string;
  mode?: 'REGULAR' | 'OPEN_TIMER';
}

export const SetupCard: React.FC<SetupCardProps> = ({
  setup,
  isSelected,
  playerCount,
  timing,
  isBlocked,
  onToggleSelect,
  onPlayerChange,
  className = '',
  selectedStatusText,
}) => {
  const isAvailable = !isBlocked;
  const availabilityLabel = timing?.statusBadgeText || (isBlocked ? 'ACTIVE' : 'AVAILABLE NOW');
  const timingText = timing?.secondaryNotice;
  const cardStatus = isSelected
    ? isAvailable
      ? selectedStatusText || 'SELECTED · AVAILABLE NOW'
      : `SELECTED · ${availabilityLabel}`
    : availabilityLabel;

  return (
    <article
      className={`setup-selection-card ${isSelected ? 'is-selected' : ''} ${
        isBlocked && !isSelected ? 'is-occupied is-blocked' : ''
      } ${className}`.trim()}
      id={`setup-card-${setup.id}`}
    >
      <button
        type="button"
        className="setup-card-select"
        onClick={() => onToggleSelect(setup)}
        disabled={isBlocked && !isSelected}
        aria-pressed={isSelected}
        aria-label={`${setup.name}, ${availabilityLabel}${isSelected ? `, selected, ${playerCount} players` : ''}`}
      >
        <span className="setup-card-main">
          <span className="setup-card-heading">
            <span className="setup-card-title-wrap">
              <strong className="setup-card-title">{setup.name}</strong>
              <span className="setup-card-meta">{setup.platform} · Up to {setup.maxPlayers}P</span>
            </span>
            <span className="setup-card-select-indicator" aria-hidden="true">
              {isSelected ? <Check size={16} strokeWidth={2.5} /> : <Plus size={16} />}
            </span>
          </span>

          <span className={`setup-card-status ${isAvailable ? 'is-available' : 'is-busy'}`}>
            <span className="setup-card-status-dot" aria-hidden="true" />
            <span>{cardStatus}</span>
          </span>

          {!isAvailable && timingText && (
            <span className="setup-card-timing">{timingText}</span>
          )}
        </span>
      </button>

      {isSelected && (
        <div className="setup-card-player-stepper" aria-label={`Player count for ${setup.name}`}>
          <span className="setup-card-player-label">Players</span>
          <div className="setup-card-player-controls">
            <button
              type="button"
              className="setup-card-player-button"
              disabled={playerCount <= 1}
              onClick={(event) => onPlayerChange(setup, -1, event)}
              aria-label={`Decrease players for ${setup.name}`}
            >
              <Minus size={15} />
            </button>
            <span className="setup-card-player-count" aria-live="polite">{playerCount}P</span>
            <button
              type="button"
              className="setup-card-player-button"
              disabled={playerCount >= setup.maxPlayers}
              onClick={(event) => onPlayerChange(setup, 1, event)}
              aria-label={`Increase players for ${setup.name}`}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
      )}
    </article>
  );
};
