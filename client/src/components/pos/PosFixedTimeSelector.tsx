import { useMemo } from 'react';
import { Clock, Gamepad2, Minus, Plus, Trash2, Users } from 'lucide-react';
import type {
  BookingRecord,
  GameSession,
  PosPricingRule,
  PosSetup,
  PosSetupCategory,
} from '@rd-dashboard/shared';
import {
  SETUP_CAPACITY_REGISTRY,
  evaluateStationOperationalState,
  type SetupCapacityRule,
} from '../../utils/availabilityEngine.ts';
import { resolvePosGamingVariantLabel } from '../../utils/posGamingProducts.ts';

export interface FixedTimeSelectedSetup {
  readonly stationId: string;
  readonly stationName: string;
  readonly stationCode: string;
  readonly category: PosSetupCategory;
  readonly setupIdForPricing: string;
  readonly playerCount: number;
  readonly maxPlayers: number;
  readonly durationMinutes: number;
  readonly estimatedAmountInr: number | null;
}

export const FIXED_TIME_DURATION_PRESETS = [
  { minutes: 60, label: '1h' },
  { minutes: 120, label: '2h' },
  { minutes: 180, label: '3h' },
  { minutes: 240, label: '4h' },
  { minutes: 300, label: '5h' },
] as const;

const SETUP_RULES_LIST: readonly SetupCapacityRule[] = Object.values(SETUP_CAPACITY_REGISTRY);

function mapStationToPosCategory(rule: SetupCapacityRule): PosSetupCategory {
  if (rule.category === '65_ps5') return '65_ps5';
  if (rule.category === '50_ps5') return '50_ps5';
  if (rule.category === '50_ps4') return '50_ps4';
  if (rule.category === '32_ps4') return '32_ps4';
  if (rule.id === 'pc-01' || rule.id === 'pc-02') return 'pro_pc';
  return 'regular_pc';
}

function resolveStationEstimatedAmount(
  rule: SetupCapacityRule,
  playerCount: number,
  durationMinutes: number,
  setups: readonly PosSetup[],
  rulesBySetupAndPlayers: ReadonlyMap<string, PosPricingRule>,
  rulesByCategoryAndPlayers: ReadonlyMap<string, PosPricingRule>,
): { amountInr: number | null; setupIdForPricing: string; category: PosSetupCategory } {
  const category = mapStationToPosCategory(rule);
  const matchingPosSetup =
    setups.find((s) => s.code.toLowerCase() === rule.id.toLowerCase())
    ?? setups.find((s) => s.id.toLowerCase() === rule.id.toLowerCase())
    ?? setups.find((s) => s.category === category);

  const setupIdForPricing = matchingPosSetup?.id ?? rule.id;
  const pricingRule =
    rulesBySetupAndPlayers.get(`${setupIdForPricing}::${playerCount}`)
    ?? rulesByCategoryAndPlayers.get(`${category}::${playerCount}`);

  if (!pricingRule) {
    return { amountInr: null, setupIdForPricing, category };
  }

  const hours = durationMinutes / 60;
  const hourlyRate = Number(pricingRule.hourlyRateInr);
  if (!Number.isFinite(hourlyRate) || hourlyRate <= 0) {
    return { amountInr: null, setupIdForPricing, category };
  }
  return {
    amountInr: Math.round(hourlyRate * hours),
    setupIdForPricing,
    category,
  };
}

export interface PosFixedTimeSelectorProps {
  readonly sessions: readonly GameSession[];
  readonly bookings: readonly BookingRecord[];
  readonly nowMs: number;
  readonly durationMinutes: number;
  readonly onChangeDuration: (minutes: number) => void;
  readonly selectedSetups: readonly FixedTimeSelectedSetup[];
  readonly onChangeSelectedSetups: (next: FixedTimeSelectedSetup[]) => void;
  readonly setups: readonly PosSetup[];
  readonly rulesBySetupAndPlayers: ReadonlyMap<string, PosPricingRule>;
  readonly rulesByCategoryAndPlayers: ReadonlyMap<string, PosPricingRule>;
  readonly dataLoaded?: boolean;
}

export function PosFixedTimeSelector({
  sessions,
  bookings,
  nowMs,
  durationMinutes,
  onChangeDuration,
  selectedSetups,
  onChangeSelectedSetups,
  setups,
  rulesBySetupAndPlayers,
  rulesByCategoryAndPlayers,
  dataLoaded = true,
}: PosFixedTimeSelectorProps) {
  const stationEntries = useMemo(() => {
    return SETUP_RULES_LIST.map((rule) => {
      const opState = evaluateStationOperationalState(
        rule.id,
        nowMs,
        durationMinutes,
        sessions as GameSession[],
        bookings as BookingRecord[],
        nowMs,
        nowMs,
        { bookingMode: 'REGULAR' },
      );
      const selected = selectedSetups.find((s) => s.stationId === rule.id) ?? null;
      const isAvailable = opState.isPhysicallyFreeNow && opState.isEligibleForRequestedWindow;
      const unavailableReason = !opState.isPhysicallyFreeNow
        ? opState.physicalStatusBadgeText
        : opState.windowStatusBadgeText;
      const defaultPlayers = selected?.playerCount ?? 1;
      const estimate = resolveStationEstimatedAmount(
        rule,
        defaultPlayers,
        durationMinutes,
        setups,
        rulesBySetupAndPlayers,
        rulesByCategoryAndPlayers,
      );
      const friendlyLabel =
        resolvePosGamingVariantLabel(rule.id, estimate.category)
        ?? rule.name;
      return {
        rule,
        friendlyLabel,
        isAvailable,
        unavailableReason,
        maxPlayers: rule.maxPlayers,
        selected,
        estimate,
      };
    });
  }, [
    sessions,
    bookings,
    nowMs,
    durationMinutes,
    selectedSetups,
    setups,
    rulesBySetupAndPlayers,
    rulesByCategoryAndPlayers,
  ]);

  const handleToggleStation = (entry: (typeof stationEntries)[number]) => {
    if (entry.selected) {
      onChangeSelectedSetups(selectedSetups.filter((s) => s.stationId !== entry.rule.id));
      return;
    }
    if (!entry.isAvailable) return;
    const added: FixedTimeSelectedSetup = {
      stationId: entry.rule.id,
      stationName: entry.friendlyLabel,
      stationCode: entry.rule.id.toUpperCase(),
      category: entry.estimate.category,
      setupIdForPricing: entry.estimate.setupIdForPricing,
      playerCount: 1,
      maxPlayers: entry.maxPlayers,
      durationMinutes,
      estimatedAmountInr: entry.estimate.amountInr,
    };
    onChangeSelectedSetups([...selectedSetups, added]);
  };

  const handleChangePlayers = (stationId: string, delta: number) => {
    const rule = SETUP_CAPACITY_REGISTRY[stationId];
    if (!rule) return;
    onChangeSelectedSetups(
      selectedSetups.map((item) => {
        if (item.stationId !== stationId) return item;
        const nextPlayers = Math.max(1, Math.min(item.maxPlayers, item.playerCount + delta));
        const estimate = resolveStationEstimatedAmount(
          rule,
          nextPlayers,
          durationMinutes,
          setups,
          rulesBySetupAndPlayers,
          rulesByCategoryAndPlayers,
        );
        return {
          ...item,
          playerCount: nextPlayers,
          estimatedAmountInr: estimate.amountInr,
        };
      }),
    );
  };

  const handleDurationSelect = (nextMinutes: number) => {
    onChangeDuration(nextMinutes);
    onChangeSelectedSetups(
      selectedSetups.map((item) => {
        const rule = SETUP_CAPACITY_REGISTRY[item.stationId];
        if (!rule) return { ...item, durationMinutes: nextMinutes };
        const estimate = resolveStationEstimatedAmount(
          rule,
          item.playerCount,
          nextMinutes,
          setups,
          rulesBySetupAndPlayers,
          rulesByCategoryAndPlayers,
        );
        return {
          ...item,
          durationMinutes: nextMinutes,
          estimatedAmountInr: estimate.amountInr,
        };
      }),
    );
  };

  return (
    <section
      className="rd-pos-fixed-timer-panel"
      aria-label="Fixed-time session setup selector"
      data-testid="pos-fixed-timer-panel"
    >
      <div className="rd-pos-fixed-timer-head">
        <div className="rd-pos-fixed-timer-title">
          <Clock size={15} aria-hidden="true" />
          <h3>Fixed-Time Session Setup</h3>
          <span className="rd-pos-fixed-timer-note">
            Creates a running session — no final bill yet
          </span>
        </div>

        <div className="rd-pos-fixed-dur-row" role="group" aria-label="Session duration">
          {FIXED_TIME_DURATION_PRESETS.map((preset) => {
            const active = durationMinutes === preset.minutes;
            return (
              <button
                key={preset.minutes}
                type="button"
                className={`rd-pos-fixed-dur-btn ${active ? 'is-active' : ''}`}
                onClick={() => handleDurationSelect(preset.minutes)}
                data-testid={`pos-fixed-dur-${preset.minutes}`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {!dataLoaded && (
        <div className="rd-pos-fixed-timer-warn" role="status">
          Live setup status unavailable — verify occupied setups before starting.
        </div>
      )}

      <div className="rd-pos-fixed-grid" role="group" aria-label="Available physical setups">
        {stationEntries.map((entry) => {
          const isSelected = Boolean(entry.selected);
          const blocked = !entry.isAvailable && !isSelected;
          return (
            <button
              key={entry.rule.id}
              type="button"
              disabled={blocked}
              className={`rd-pos-fixed-setup-btn ${isSelected ? 'is-selected' : ''} ${blocked ? 'is-unavailable' : ''}`}
              onClick={() => handleToggleStation(entry)}
              data-testid={`pos-fixed-setup-${entry.rule.id}`}
            >
              <span className="rd-pos-fixed-setup-top">
                <strong>{entry.friendlyLabel}</strong>
                {isSelected && <span className="rd-pos-fixed-check">Added</span>}
                {blocked && <span className="rd-pos-fixed-busy">{entry.unavailableReason}</span>}
              </span>
              <span className="rd-pos-fixed-setup-sub tabular-nums">
                <Gamepad2 size={11} aria-hidden="true" />
                <span>
                  {isSelected
                    ? `${entry.selected!.playerCount}P · ${durationMinutes / 60}h`
                    : `Up to ${entry.rule.maxPlayers}P`}
                </span>
                {entry.estimate.amountInr !== null && (
                  <span className="rd-pos-fixed-rate">Est ₹{entry.estimate.amountInr}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {selectedSetups.length > 0 && (
        <div className="rd-pos-fixed-selected-list" data-testid="pos-fixed-selected-list">
          {selectedSetups.map((item) => (
            <div key={item.stationId} className="rd-pos-fixed-selected-row">
              <div className="rd-pos-fixed-selected-info">
                <strong>{item.stationName}</strong>
                <span className="tabular-nums">
                  {item.durationMinutes / 60}h · {item.playerCount}P
                  {item.estimatedAmountInr !== null ? ` · Est ₹${item.estimatedAmountInr}` : ''}
                </span>
              </div>

              <div className="rd-pos-fixed-selected-controls">
                <div className="rd-pos-fixed-stepper" aria-label={`Player count for ${item.stationName}`}>
                  <button
                    type="button"
                    disabled={item.playerCount <= 1}
                    onClick={() => handleChangePlayers(item.stationId, -1)}
                    aria-label="Decrease players"
                  >
                    <Minus size={12} />
                  </button>
                  <span className="tabular-nums">
                    <Users size={11} aria-hidden="true" />
                    {item.playerCount}P
                  </span>
                  <button
                    type="button"
                    disabled={item.playerCount >= item.maxPlayers}
                    onClick={() => handleChangePlayers(item.stationId, 1)}
                    aria-label="Increase players"
                  >
                    <Plus size={12} />
                  </button>
                </div>

                <button
                  type="button"
                  className="rd-pos-fixed-remove-btn"
                  onClick={() =>
                    onChangeSelectedSetups(
                      selectedSetups.filter((s) => s.stationId !== item.stationId),
                    )
                  }
                  aria-label={`Remove ${item.stationName}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
