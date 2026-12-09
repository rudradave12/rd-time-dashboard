import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import {
  SETUP_CAPACITY_REGISTRY,
  SetupCapacityRule,
} from '../../utils/availabilityEngine.ts';
import { SetupCard } from './SetupCard.tsx';

export interface SetupTimingInfo {
  statusKind?: 'AVAILABLE' | 'ACTIVE' | 'PAUSED' | 'BOOKED' | 'TIME_OVER' | 'UNAVAILABLE' | 'UNAVAILABLE_FOR_REQUEST';
  statusBadgeText?: string;
  nextAvailableFormatted?: string;
  durationWindowFormatted?: string;
  occupiedCustomer?: string;
  remainingOrElapsed?: string;
  isOpenTimer?: boolean;
  isPhysicallyFreeNow?: boolean;
  isEligibleForRequestedWindow?: boolean;
  secondaryNotice?: string;
  activeEndFormatted?: string;
}

export interface PhysicalSetupMultiSelectProps {
  /**
   * Mapping of stationId -> allocated player count on that physical setup
   */
  selectedSetups: Record<string, number>;
  onChange: (selectedSetups: Record<string, number>) => void;
  /**
   * Set of stationIds that are currently occupied or unavailable for the requested window
   */
  occupiedStationIds?: Set<string>;
  /**
   * Optional timing & schedule metadata per stationId
   */
  setupTimings?: Record<string, SetupTimingInfo>;
  /**
   * Target players count (for Auto-Assign workflow)
   */
  targetPlayers?: number;
  onTargetPlayersChange?: (players: number) => void;
  showScheduleDetails?: boolean;
  /**
   * Optional category filter ID: 'ALL' | '32_ps4' | '50_ps5' | '65_ps5' | 'pc'
   */
  initialCategory?: string;
  /**
   * If true, restricts selection to only 1 setup at a time (e.g. standard 1-station flow)
   */
  singleSelect?: boolean;
}

// Deprecated export kept for backwards-compatibility
export const MobileSetupSelectorTrigger: React.FC<{
  totalSetupsSelected: number;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}> = () => null;

export const PhysicalSetupMultiSelect: React.FC<PhysicalSetupMultiSelectProps> = ({
  selectedSetups,
  onChange,
  occupiedStationIds = new Set(),
  setupTimings = {},
  targetPlayers,
  onTargetPlayersChange,
  initialCategory = 'ALL',
  singleSelect = false,
}) => {
  const [activeCategory, setActiveCategory] = useState<string>(initialCategory);

  // All 16 physical setups as ordered list from authoritative registry
  const allSetups = useMemo(() => Object.values(SETUP_CAPACITY_REGISTRY), []);

  // Filter setups by category tab
  const filteredSetups = useMemo(() => {
    if (activeCategory === 'ALL') return allSetups;
    return allSetups.filter((s) => s.category === activeCategory);
  }, [allSetups, activeCategory]);

  // Derived totals
  const selectedEntries = Object.entries(selectedSetups);
  const totalSetupsSelected = selectedEntries.length;
  const totalPlayersAllocated = selectedEntries.reduce((sum, [, p]) => sum + p, 0);

  // Toggle selection of a physical setup
  const handleToggleSelect = (setup: SetupCapacityRule) => {
    const isSelected = setup.id in selectedSetups;

    if (singleSelect) {
      if (isSelected) {
        onChange({});
        if (onTargetPlayersChange) onTargetPlayersChange(0);
      } else {
        const initialP = targetPlayers && targetPlayers > 0
          ? Math.min(setup.maxPlayers, targetPlayers)
          : 1;
        onChange({ [setup.id]: initialP });
        if (onTargetPlayersChange) onTargetPlayersChange(initialP);
      }
      return;
    }

    const updated = { ...selectedSetups };
    if (isSelected) {
      delete updated[setup.id];
    } else {
      let initialP = 1;
      if (targetPlayers && targetPlayers > totalPlayersAllocated) {
        initialP = Math.min(setup.maxPlayers, targetPlayers - totalPlayersAllocated);
      }
      updated[setup.id] = Math.max(1, Math.min(setup.maxPlayers, initialP));
    }

    onChange(updated);
    if (onTargetPlayersChange) {
      const newTotal = Object.values(updated).reduce((a, b) => a + b, 0);
      onTargetPlayersChange(newTotal);
    }
  };

  // Adjust player count on a specific physical setup
  const handlePlayerStep = (setup: SetupCapacityRule, delta: number, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const currentP = selectedSetups[setup.id] || 0;
    const nextP = currentP + delta;

    const updated = { ...selectedSetups };
    if (nextP <= 0) {
      delete updated[setup.id];
    } else {
      updated[setup.id] = Math.min(setup.maxPlayers, nextP);
    }

    onChange(updated);
    if (onTargetPlayersChange) {
      const newTotal = Object.values(updated).reduce((a, b) => a + b, 0);
      onTargetPlayersChange(newTotal);
    }
  };

  const handleDeselect = (stationId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const updated = { ...selectedSetups };
    delete updated[stationId];
    onChange(updated);
    if (onTargetPlayersChange) {
      const newTotal = Object.values(updated).reduce((a, b) => a + b, 0);
      onTargetPlayersChange(newTotal);
    }
  };

  const handleClearAll = () => {
    onChange({});
    if (onTargetPlayersChange) {
      onTargetPlayersChange(0);
    }
  };

  return (
    <div className="physical-setup-selector-container" style={{ width: '100%' }}>
      {/* ─── SUMMARY BAR (Only shown when items are selected or in multi-select) ─── */}
      {totalSetupsSelected > 0 && (
        <div
          className="setup-selection-header-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0.5rem 0.75rem',
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: '10px',
            marginBottom: '0.75rem',
            flexWrap: 'wrap',
            gap: '0.5rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.72rem', letterSpacing: '0.06em', color: '#94a3b8', fontWeight: 700 }}>
              SELECTED:
            </span>
            <strong style={{ fontSize: '0.85rem', color: '#fff' }}>
              {totalSetupsSelected} {totalSetupsSelected === 1 ? 'Setup' : 'Setups'}
            </strong>
            <span style={{ color: '#64748b' }}>•</span>
            <strong style={{ fontSize: '0.85rem', color: '#38bdf8' }}>
              {totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'Player' : 'Players'}
            </strong>
          </div>

          <button
            type="button"
            className="btn btn-secondary compact clear-btn"
            onClick={handleClearAll}
            style={{
              padding: '3px 8px',
              fontSize: '0.75rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              minHeight: '32px',
            }}
          >
            <X size={12} />
            <span>Clear</span>
          </button>
        </div>
      )}

      {/* ─── CHIPS OF SELECTED PHYSICAL SETUPS ─── */}
      {totalSetupsSelected > 0 && (
        <div
          className="selected-chips-ribbon"
          style={{
            display: 'flex',
            gap: '0.4rem',
            flexWrap: 'wrap',
            marginBottom: '0.75rem',
          }}
        >
          {selectedEntries.map(([stationId, players]) => {
            const rule = SETUP_CAPACITY_REGISTRY[stationId];
            if (!rule) return null;
            return (
              <div
                key={stationId}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'rgba(56, 189, 248, 0.15)',
                  border: '1px solid #38bdf8',
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '0.78rem',
                  color: '#fff',
                }}
              >
                <span style={{ color: '#38bdf8', fontWeight: 800 }}>✓</span>
                <strong style={{ fontWeight: 700 }}>{rule.name}</strong>
                <span style={{ color: '#38bdf8', fontWeight: 800 }}>({players}P)</span>
                <button
                  type="button"
                  onClick={(e) => handleDeselect(stationId, e)}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '2px',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                  aria-label={`Deselect ${rule.name}`}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* ─── CATEGORY FILTER TABS ─── */}
      <div
        className="setup-category-tabs-bar"
        style={{
          display: 'flex',
          gap: '0.35rem',
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          paddingBottom: '0.5rem',
          marginBottom: '0.75rem',
          scrollbarWidth: 'none',
        }}
      >
        {[
          { id: 'ALL', label: 'All 16' },
          { id: '32_ps4', label: '32" PS4' },
          { id: '50_ps5', label: '50" PS5' },
          { id: '65_ps5', label: '65" PS5' },
          { id: 'pc', label: 'PC Arena' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`category-pill-tab ${activeCategory === tab.id ? 'is-active' : ''}`}
            onClick={() => setActiveCategory(tab.id)}
            style={{
              padding: '6px 12px',
              fontSize: '0.78rem',
              fontWeight: 700,
              borderRadius: '20px',
              border: activeCategory === tab.id ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
              background: activeCategory === tab.id ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.04)',
              color: activeCategory === tab.id ? '#38bdf8' : '#94a3b8',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              minHeight: '38px',
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ─── PHYSICAL SETUP CARDS RESPONSIVE INLINE GRID ─── */}
      <div
        className="physical-setups-cards-grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 150px), 1fr))',
          gap: '0.65rem',
          width: '100%',
        }}
      >
        {filteredSetups.map((setup) => {
          const isSelected = setup.id in selectedSetups;
          const assignedP = selectedSetups[setup.id] || 1;
          const isBlocked = occupiedStationIds.has(setup.id);
          const timing = setupTimings[setup.id];

          return (
            <SetupCard
              key={setup.id}
              setup={setup}
              isSelected={isSelected}
              playerCount={assignedP}
              timing={timing}
              isBlocked={isBlocked}
              onToggleSelect={handleToggleSelect}
              onPlayerChange={handlePlayerStep}
            />
          );
        })}
      </div>
    </div>
  );
};
