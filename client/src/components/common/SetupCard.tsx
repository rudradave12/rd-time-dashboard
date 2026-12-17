import React from 'react';
import { Check, Clock, Minus, Plus } from 'lucide-react';
import { SetupCapacityRule } from '../../utils/availabilityEngine.ts';
import { SetupTimingInfo } from './PhysicalSetupMultiSelect.tsx';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';
import { useLiveGamingRates } from '../../services/gamingRatesStore.ts';
import { resolveLiveHourlyRateInr } from '../../utils/gamingRatesModel.ts';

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
  const liveGamingRates = useLiveGamingRates();
  const isAvailable = !isBlocked;
  const availabilityLabel = timing?.statusBadgeText || (isBlocked ? 'ACTIVE' : 'AVAILABLE NOW');
  const timingText = timing?.secondaryNotice;
  const cardStatus = isSelected
    ? isAvailable
      ? selectedStatusText || 'SELECTED · READY'
      : `SELECTED · ${availabilityLabel}`
    : availabilityLabel;

  const platformKind = resolveGamingPlatformKind({
    stationId: setup.id,
    category: setup.category,
    platform: setup.platform,
    name: setup.name,
  });
  const illustrationAccent = isSelected
    ? 'orange'
    : isAvailable
      ? 'green'
      : 'muted';
  const liveHourlyRate = resolveLiveHourlyRateInr(
    setup.id,
    isSelected ? playerCount : 1,
    liveGamingRates,
  );

  return (
    <article
      className={`setup-selection-card rd-setup-card ${isSelected ? 'is-selected' : ''} ${
        isBlocked && !isSelected ? 'is-occupied is-blocked' : ''
      } ${className}`.trim()}
      id={`setup-card-${setup.id}`}
      data-setup-id={setup.id}
      data-platform-kind={platformKind}
    >
      <button
        type="button"
        className="setup-card-select rd-setup-card-trigger"
        onClick={() => onToggleSelect(setup)}
        disabled={isBlocked && !isSelected}
        aria-pressed={isSelected}
        aria-label={`${setup.name}, ₹${liveHourlyRate} per hour, ${availabilityLabel}${isSelected ? `, selected, ${playerCount} players` : ''}`}
      >
        <div className="rd-setup-card-top">
          <div className="rd-setup-card-visual">
            <GamingSetupIcon kind={platformKind} variant="badge" tone={illustrationAccent} size={46} />
          </div>

          <div className="setup-card-title-wrap rd-setup-card-copy">
            <strong className="setup-card-title">{setup.name}</strong>
            <span className="setup-card-meta">
              {setup.platform} · Up to {setup.maxPlayers} {setup.maxPlayers === 1 ? 'Player' : 'Players'}
            </span>
          </div>

          <span
            className={`setup-card-select-indicator rd-setup-check ${isSelected ? 'is-selected' : isAvailable ? 'is-available' : 'is-busy'}`}
            aria-hidden="true"
          >
            {isSelected ? (
              <Check size={16} strokeWidth={2.7} />
            ) : isAvailable ? (
              <Plus size={16} strokeWidth={2.3} />
            ) : (
              <Clock size={14} strokeWidth={2.2} />
            )}
          </span>
        </div>

        <div className="rd-setup-card-bottom">
          <span className={`setup-card-status ${isSelected ? 'is-selected' : isAvailable ? 'is-available' : 'is-busy'}`}>
            <span className="setup-card-status-dot" aria-hidden="true" />
            <span>{cardStatus}</span>
          </span>

          <span
            className="rd-setup-live-rate tabular-nums"
            data-testid={`setup-card-rate-${setup.id}`}
            style={{
              marginLeft: 'auto',
              fontSize: '0.78rem',
              fontWeight: 900,
              color: isSelected ? '#A93800' : '#24232B',
              background: isSelected ? '#FFF1E4' : 'rgba(244, 236, 232, 0.85)',
              border: isSelected ? '1px solid rgba(241, 107, 54, 0.35)' : '1px solid rgba(224, 192, 181, 0.55)',
              padding: '0.18rem 0.52rem',
              borderRadius: '999px',
              whiteSpace: 'nowrap',
            }}
          >
            ₹{liveHourlyRate.toLocaleString('en-IN')}/hr
          </span>

          {!isAvailable && timingText && (
            <span className="setup-card-timing">{timingText}</span>
          )}
        </div>
      </button>

      {isSelected && (
        <div className="setup-card-player-stepper rd-setup-stepper" aria-label={`Player count for ${setup.name}`}>
          <div className="rd-setup-stepper-copy">
            <span className="setup-card-player-label">Players</span>
            <small>Max {setup.maxPlayers}P</small>
          </div>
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
            <span className="setup-card-player-count tabular-nums" aria-live="polite">{playerCount}P</span>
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
