import React from 'react';
import { Check, Clock, Plus, Users } from 'lucide-react';
import type { SetupCapacityRule } from '../../utils/availabilityEngine.ts';
import type { SetupTimingInfo } from '../common/PhysicalSetupMultiSelect.tsx';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';
import {
  formatStationShortCode,
  resolveAllowedPlayerOptions,
} from '../../utils/newSessionGroupsModel.ts';

export interface NewSessionSetupCardProps {
  setup: SetupCapacityRule;
  isSelected: boolean;
  playerCount: number;
  allowedPlayerCounts?: readonly number[];
  timing?: SetupTimingInfo;
  isBlocked: boolean;
  onToggleSelect: (setup: SetupCapacityRule) => void;
  onSelectPlayerCount: (setup: SetupCapacityRule, nextCount: number) => void;
}

/**
 * Dark charcoal fintech-inspired selection card used strictly on the redesigned
 * Fixed Session & Open Timer screens. Displays NO pricing or hourly rates.
 */
export const NewSessionSetupCard: React.FC<NewSessionSetupCardProps> = ({
  setup,
  isSelected,
  playerCount,
  allowedPlayerCounts,
  timing,
  isBlocked,
  onToggleSelect,
  onSelectPlayerCount,
}) => {
  const isAvailable = !isBlocked;
  const availabilityLabel = timing?.statusBadgeText || (isBlocked ? 'Occupied' : 'Available now');
  const timingText = timing?.secondaryNotice;
  const shortCode = formatStationShortCode(setup);
  const playerOptions = resolveAllowedPlayerOptions(setup.maxPlayers, allowedPlayerCounts);

  const platformKind = resolveGamingPlatformKind({
    stationId: setup.id,
    category: setup.category,
    platform: setup.platform,
    name: setup.name,
  });

  const statusTone = isSelected ? 'is-selected' : isAvailable ? 'is-available' : 'is-busy';
  const statusDisplay = isSelected
    ? `Selected · ${playerCount}P`
    : availabilityLabel;

  return (
    <article
      className={`rd-ns-station-card ${isSelected ? 'is-selected' : ''} ${
        isBlocked && !isSelected ? 'is-blocked' : ''
      }`}
      data-testid={`ns-setup-card-${setup.id}`}
      data-setup-id={setup.id}
      data-selected={isSelected ? 'true' : 'false'}
    >
      <button
        type="button"
        className="rd-ns-station-trigger"
        onClick={() => onToggleSelect(setup)}
        disabled={isBlocked && !isSelected}
        aria-pressed={isSelected}
        aria-label={`${setup.name}, ${setup.platform}, ${availabilityLabel}${
          isSelected ? `, selected for ${playerCount} ${playerCount === 1 ? 'person' : 'persons'}` : ''
        }`}
        data-testid={`ns-setup-toggle-${setup.id}`}
      >
        <div className="rd-ns-station-icon">
          <GamingSetupIcon
            kind={platformKind}
            variant="badge"
            tone={isSelected ? 'orange' : isAvailable ? 'green' : 'muted'}
            size={44}
          />
        </div>

        <div className="rd-ns-station-body">
          <div className="rd-ns-station-title-row">
            <strong className="rd-ns-station-name">{setup.name}</strong>
            <span className="rd-ns-station-code tabular-nums">{shortCode}</span>
          </div>
          <div className="rd-ns-station-meta">
            <span className="rd-ns-station-platform">{setup.platform}</span>
            <span className={`rd-ns-station-status-text ${statusTone}`}>{statusDisplay}</span>
          </div>
          {!isAvailable && timingText && (
            <span className="rd-ns-station-notice">{timingText}</span>
          )}
        </div>

        <span className="rd-ns-check-circle" aria-hidden="true">
          {isSelected ? (
            <Check size={17} strokeWidth={2.8} />
          ) : isAvailable ? (
            <Plus size={17} strokeWidth={2.4} />
          ) : (
            <Clock size={15} strokeWidth={2.2} />
          )}
        </span>
      </button>

      {isSelected && (
        <div
          className="rd-ns-player-row"
          role="group"
          aria-label={`Select persons for ${setup.name}`}
          data-testid={`ns-player-selector-${setup.id}`}
        >
          <span className="rd-ns-player-row-label">
            <Users size={13} aria-hidden="true" />
            <span>Persons</span>
          </span>

          {playerOptions.length === 1 ? (
            <span className="rd-ns-player-fixed tabular-nums">1P · Max capacity</span>
          ) : (
            <div className="rd-ns-player-chips">
              {playerOptions.map((count) => {
                const active = playerCount === count;
                return (
                  <button
                    key={count}
                    type="button"
                    className={`rd-ns-player-chip tabular-nums ${active ? 'is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => onSelectPlayerCount(setup, count)}
                    data-testid={`ns-player-chip-${setup.id}-${count}p`}
                  >
                    {count}P
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </article>
  );
};
