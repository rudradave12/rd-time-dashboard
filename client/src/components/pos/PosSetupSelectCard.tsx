import { Check, Minus, Plus } from 'lucide-react';
import type { PosPricingRule, PosSetup } from '@rd-dashboard/shared';
import { formatDurationHumanFriendly } from '../../utils/timeFormat.ts';
import {
  clampPosInitialHours,
  MAX_POS_INITIAL_HOURS,
  MIN_POS_INITIAL_HOURS,
} from '../../utils/posCategoryModel.ts';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';

export interface PosSetupSelectionDraft {
  readonly playerCount: number;
  readonly initialHours: number;
  readonly extensionCount: number;
}

export interface PosSetupSelectCardProps {
  readonly setup: PosSetup;
  readonly draft?: PosSetupSelectionDraft;
  readonly rule?: PosPricingRule;
  readonly disabled: boolean;
  readonly isAvailable?: boolean;
  readonly availabilityLabel?: string;
  readonly surface?: 'dark' | 'light';
  readonly onToggle: (setup: PosSetup) => void;
  readonly onUpdateDraft: (setupId: string, patch: Partial<PosSetupSelectionDraft>) => void;
}

export function PosSetupSelectCard({
  setup,
  draft,
  rule,
  disabled,
  isAvailable = true,
  availabilityLabel,
  surface = 'dark',
  onToggle,
  onUpdateDraft,
}: PosSetupSelectCardProps) {
  const isSelected = Boolean(draft);
  const canSelect = !disabled && (isAvailable || isSelected);
  const platformKind = resolveGamingPlatformKind({
    category: setup.category,
    stationId: setup.id,
    name: setup.code,
  });
  const lineTotalPreview =
    rule && draft
      ? rule.hourlyRateInr * draft.initialHours + rule.extensionRate30mInr * draft.extensionCount
      : null;

  return (
    <article
      data-platform-kind={platformKind}
      data-testid={`pos-setup-card-${setup.id}`}
      className={`rd-pos-station-card ${surface === 'dark' ? 'is-dark' : ''} ${isSelected ? 'is-selected' : ''} ${!isAvailable && !isSelected ? 'is-unavailable' : ''}`}
    >
      <div className="rd-pos-station-head">
        <div className="rd-pos-station-identity">
          <GamingSetupIcon
            kind={platformKind}
            variant="badge"
            size={42}
            tone={isSelected ? 'orange' : 'dark'}
          />
          <div className="rd-pos-station-copy">
            <span className="rd-pos-station-code">{setup.code}</span>
            <span className="rd-pos-station-meta">
              {setup.categoryLabel} · Max {setup.maxPlayers}P
            </span>
          </div>
        </div>

        <div className="rd-pos-station-rate-col">
          <span className={`rd-pos-station-rate tabular-nums ${isSelected ? 'is-selected' : ''}`}>
            {rule ? `₹${rule.hourlyRateInr}/hr` : 'Rate —'}
          </span>
          {!isAvailable && !isSelected && (
            <span className="rd-pos-station-unavail-tag">
              {availabilityLabel || 'Unavailable'}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        className={`rd-pos-station-cta ${isSelected ? 'is-selected' : ''}`}
        disabled={!canSelect}
        onClick={() => onToggle(setup)}
        aria-pressed={isSelected}
        data-testid={`pos-setup-toggle-${setup.id}`}
      >
        {isSelected ? (
          <>
            <span className="rd-pos-station-check-ico" aria-hidden="true">
              <Check size={14} strokeWidth={3} />
            </span>
            <span>Selected</span>
            <span className="rd-pos-station-cta-dot" aria-hidden="true">·</span>
            <strong className="tabular-nums">₹{lineTotalPreview ?? 0}</strong>
          </>
        ) : !isAvailable ? (
          <span>{availabilityLabel || 'Unavailable'}</span>
        ) : (
          <>
            <Plus size={15} strokeWidth={2.6} />
            <span>Add Setup</span>
          </>
        )}
      </button>

      {isSelected && draft && (
        <div className="rd-pos-station-controls" data-testid={`pos-setup-controls-${setup.id}`}>
          <div className="rd-pos-station-ctrl-row">
            <span className="rd-pos-station-ctrl-lbl">Players</span>
            <div className="rd-pos-player-group" role="group" aria-label={`Player count for ${setup.code}`}>
              {Array.from({ length: setup.maxPlayers }, (_, idx) => idx + 1).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  className={`rd-pos-player-chip ${draft.playerCount === cnt ? 'is-active' : ''}`}
                  aria-pressed={draft.playerCount === cnt}
                  onClick={() => onUpdateDraft(setup.id, { playerCount: cnt })}
                >
                  {cnt}P
                </button>
              ))}
            </div>
          </div>

          <div className="rd-pos-station-ctrl-row">
            <span className="rd-pos-station-ctrl-lbl">Initial Hours</span>
            <div className="rd-pos-station-stepper">
              <button
                type="button"
                className="rd-pos-stepper-btn"
                aria-label={`Decrease initial hours for ${setup.code}`}
                disabled={draft.initialHours <= MIN_POS_INITIAL_HOURS}
                onClick={() =>
                  onUpdateDraft(setup.id, {
                    initialHours: clampPosInitialHours(draft.initialHours - 1),
                  })
                }
              >
                <Minus size={13} />
              </button>
              <strong className="rd-pos-stepper-val tabular-nums">{draft.initialHours}h</strong>
              <button
                type="button"
                className="rd-pos-stepper-btn"
                aria-label={`Increase initial hours for ${setup.code}`}
                disabled={draft.initialHours >= MAX_POS_INITIAL_HOURS}
                onClick={() =>
                  onUpdateDraft(setup.id, {
                    initialHours: clampPosInitialHours(draft.initialHours + 1),
                  })
                }
              >
                <Plus size={13} />
              </button>
            </div>
          </div>

          <div className="rd-pos-station-ctrl-row">
            <span className="rd-pos-station-ctrl-lbl">+30m Ext</span>
            <div className="rd-pos-station-stepper">
              <button
                type="button"
                className="rd-pos-stepper-btn"
                aria-label={`Decrease extensions for ${setup.code}`}
                disabled={draft.extensionCount <= 0}
                onClick={() =>
                  onUpdateDraft(setup.id, {
                    extensionCount: Math.max(0, draft.extensionCount - 1),
                  })
                }
              >
                <Minus size={13} />
              </button>
              <strong className="rd-pos-stepper-val tabular-nums">{draft.extensionCount}×</strong>
              <button
                type="button"
                className="rd-pos-stepper-btn"
                aria-label={`Increase extensions for ${setup.code}`}
                disabled={draft.extensionCount >= 12}
                onClick={() =>
                  onUpdateDraft(setup.id, {
                    extensionCount: Math.min(12, draft.extensionCount + 1),
                  })
                }
              >
                <Plus size={13} />
              </button>
            </div>
          </div>

          {rule && (
            <div className="rd-pos-station-foot">
              <span className="tabular-nums">
                Base ₹{rule.hourlyRateInr * draft.initialHours}
                {draft.extensionCount > 0
                  ? ` + Ext ₹${rule.extensionRate30mInr * draft.extensionCount}`
                  : ` · +30m ₹${rule.extensionRate30mInr}`}
              </span>
              <strong className="rd-pos-station-duration">
                {formatDurationHumanFriendly(draft.initialHours * 60 + draft.extensionCount * 30)}
              </strong>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
