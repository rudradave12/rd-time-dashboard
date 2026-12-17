import React, { useMemo, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Plus,
  Minus,
  X,
  Layers,
} from 'lucide-react';
import {
  SETUP_CAPACITY_REGISTRY,
  SetupCapacityRule,
} from '../../utils/availabilityEngine.ts';
import { SetupTimingInfo } from './PhysicalSetupMultiSelect.tsx';

export interface MobileSetupSelectorProps {
  /**
   * Mapping of stationId -> allocated player count on that physical setup
   */
  selectedSetups: Record<string, number>;
  onChange: (selectedSetups: Record<string, number>) => void;
  /**
   * Optional target player count for hints
   */
  targetPlayers?: number;
  onTargetPlayersChange?: (targetPlayers: number) => void;
  /**
   * Set of stationIds that are currently occupied or unavailable for the requested window
   */
  occupiedStationIds: Set<string>;
  /**
   * Timing & schedule information for each physical setup
   */
  setupTimings?: Record<string, SetupTimingInfo>;
  showScheduleDetails?: boolean;
  className?: string;
}

const CATEGORY_TABS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All 16' },
  { id: '32_ps4', label: '32" PS4' },
  { id: '50_ps5', label: '50" PS5' },
  { id: '50_ps4', label: '50" PS4' },
  { id: '65_ps5', label: '65" PS5' },
  { id: 'pc', label: 'PC Arena' },
];

function renderTimeRangeText(str: string) {
  if (str.includes('→')) {
    const parts = str.split('→').map((s) => s.trim());
    return (
      <span className="time-range-wrap">
        <span>{parts[0]}</span>
        <span className="time-range-arrow">→</span>
        <span>{parts[1]}</span>
      </span>
    );
  }
  return <span>{str}</span>;
}

export interface MobileSetupSelectorTriggerProps {
  totalSetupsSelected: number;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}

export const MobileSetupSelectorTrigger: React.FC<MobileSetupSelectorTriggerProps> = ({
  totalSetupsSelected,
  onClick,
  className = '',
  disabled = false,
}) => {
  const isSelected = totalSetupsSelected > 0;
  return (
    <button
      type="button"
      className={`mobile-setup-selector-trigger ${isSelected ? 'is-selected' : ''} ${className}`}
      onClick={onClick}
      disabled={disabled}
      id="mobile-setup-selector-trigger"
      aria-label={isSelected ? 'Change Setup Selection' : 'Select Physical Setups'}
    >
      <div className="mobile-trigger-inner-left">
        <Layers size={15} className="mobile-trigger-icon" />
        <span className="mobile-trigger-text">
          {isSelected ? 'Change Setup Selection' : 'Select Physical Setups'}
        </span>
      </div>
      <span className="mobile-trigger-badge">
        {isSelected ? `${totalSetupsSelected} selected` : '0 selected'}
      </span>
    </button>
  );
};

export const MobileSetupSelector: React.FC<MobileSetupSelectorProps> = ({
  selectedSetups,
  onChange,
  targetPlayers,
  onTargetPlayersChange,
  occupiedStationIds,
  setupTimings = {},
  showScheduleDetails: _showScheduleDetails = true,
  className = '',
}) => {
  const [isSheetOpen, setIsSheetOpen] = useState<boolean>(false);
  const [activeCategory, setActiveCategory] = useState<string>('ALL');

  // Prevent background scroll when bottom sheet is open
  useEffect(() => {
    if (isSheetOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isSheetOpen]);

  // All 16 physical setups from authoritative registry
  const allSetups = useMemo(() => Object.values(SETUP_CAPACITY_REGISTRY), []);

  const filteredSetups = useMemo(() => {
    if (activeCategory === 'ALL') return allSetups;
    return allSetups.filter((s) => s.category === activeCategory);
  }, [allSetups, activeCategory]);

  const selectedEntries = Object.entries(selectedSetups);
  const totalSetupsSelected = selectedEntries.length;
  const totalPlayersAllocated = selectedEntries.reduce((sum, [, p]) => sum + p, 0);

  // Player stepper handler:
  // - If not selected & delta > 0: selects with 1 player
  // - If selected & delta > 0: increments up to setup.maxPlayers
  // - If selected & delta < 0: decrements; if count reaches 0, deselects automatically!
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

  const handleClearAll = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    onChange({});
    if (onTargetPlayersChange) onTargetPlayersChange(0);
  };

  // Render a single vertical setup row
  const renderSetupRow = (setup: SetupCapacityRule) => {
    const isSelected = setup.id in selectedSetups;
    const assignedP = selectedSetups[setup.id] || 0;
    const timing = setupTimings[setup.id];
    const isPhysicallyFree = timing?.isPhysicallyFreeNow !== false && !timing?.isOpenTimer && (timing?.statusKind === 'AVAILABLE' || timing?.statusBadgeText === 'AVAILABLE NOW' || (!timing?.occupiedCustomer && timing?.statusKind !== 'ACTIVE' && timing?.statusKind !== 'PAUSED' && timing?.statusKind !== 'TIME_OVER'));
    const isUnavailableForRequest = occupiedStationIds.has(setup.id);

    // Determine status display text & styling
    let primaryStatusText = timing?.statusBadgeText || 'AVAILABLE NOW';
    let statusClass = 'status-available';
    let secondaryNotice: string | undefined = timing?.secondaryNotice;

    if (timing?.statusBadgeText === 'OPEN TIMER' || timing?.isOpenTimer) {
      primaryStatusText = 'OPEN TIMER';
      statusClass = 'status-open-timer';
      secondaryNotice = timing?.secondaryNotice || 'END UNKNOWN';
    } else if (timing?.statusBadgeText === 'TIME OVER' || timing?.statusKind === 'TIME_OVER') {
      primaryStatusText = 'TIME OVER';
      statusClass = 'status-time-over';
      secondaryNotice = timing?.secondaryNotice || (timing?.nextAvailableFormatted ? `Available after ${timing.nextAvailableFormatted}` : undefined);
    } else if (timing?.statusBadgeText === 'BOOKED' || timing?.statusKind === 'BOOKED') {
      primaryStatusText = 'BOOKED';
      statusClass = 'status-booked';
      secondaryNotice = timing?.secondaryNotice || timing?.remainingOrElapsed;
    } else if (timing?.statusBadgeText === 'ACTIVE' || timing?.statusBadgeText === 'PAUSED' || !isPhysicallyFree) {
      primaryStatusText = timing?.statusBadgeText || 'ACTIVE';
      statusClass = 'status-occupied';
      const ends = (timing?.activeEndFormatted || timing?.remainingOrElapsed || '').replace(/^(Ends|Automatic end)\s*/, '');
      const nextAvail = timing?.nextAvailableFormatted || '';
      secondaryNotice = timing?.secondaryNotice || (ends && nextAvail ? `Ends ${ends} · ${nextAvail}` : ends ? `Ends ${ends}` : nextAvail);
    } else if (isUnavailableForRequest) {
      primaryStatusText = timing?.statusBadgeText || 'UNAVAILABLE';
      statusClass = 'status-occupied';
      secondaryNotice = timing?.secondaryNotice || 'Not available for requested window';
    } else {
      primaryStatusText = timing?.statusBadgeText || 'AVAILABLE NOW';
      statusClass = 'status-available';
      secondaryNotice = timing?.secondaryNotice;
    }

    return (
      <div
        key={setup.id}
        className={`mobile-setup-row-item ${isSelected ? 'is-selected' : ''} ${isUnavailableForRequest ? 'is-unavailable' : ''}`}
        onClick={() => {
          if (!isUnavailableForRequest && !isSelected) {
            handlePlayerStep(setup, 1);
          }
        }}
      >
        {/* Left Stacked Info (Never horizontally compressed!) */}
        <div className="mobile-setup-info-stack">
          <div className="mobile-setup-title-line">
            {isSelected && <span className="mobile-setup-check-icon">✓</span>}
            <strong className="mobile-setup-name">{setup.name}</strong>
          </div>

          <div className="mobile-setup-sub-line">
            <span>{setup.platform} · Max {setup.maxPlayers} Player{setup.maxPlayers > 1 ? 's' : ''}</span>
          </div>

          <div className="mobile-setup-status-line">
            <span className={`mobile-status-tag ${statusClass}`}>
              {isSelected ? 'SELECTED' : primaryStatusText}
            </span>
            {secondaryNotice && !isSelected && (
              <span className="mobile-secondary-notice">{renderTimeRangeText(secondaryNotice)}</span>
            )}
          </div>
        </div>

        {/* Right Action Control (Touch Target >= 44x44px) */}
        <div className="mobile-setup-action-stack" onClick={(e) => e.stopPropagation()}>
          {isSelected ? (
            <div className="mobile-stepper-interactive-box">
              <span className="mobile-stepper-label">Players</span>
              <div className="mobile-stepper-row">
                <button
                  type="button"
                  className="mobile-stepper-btn minus"
                  onClick={(e) => handlePlayerStep(setup, -1, e)}
                  aria-label={assignedP === 1 ? `Deselect ${setup.name}` : `Decrease players for ${setup.name}`}
                  title={assignedP === 1 ? 'Deselect setup' : 'Decrease player'}
                >
                  <Minus size={18} />
                </button>
                <span className="mobile-stepper-count">{assignedP}</span>
                {setup.maxPlayers > 1 ? (
                  <button
                    type="button"
                    className="mobile-stepper-btn plus"
                    onClick={(e) => handlePlayerStep(setup, 1, e)}
                    disabled={assignedP >= setup.maxPlayers}
                    aria-label={`Increase players for ${setup.name}`}
                    title={assignedP >= setup.maxPlayers ? `Max capacity ${setup.maxPlayers}P reached` : 'Add player'}
                  >
                    <Plus size={18} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mobile-stepper-btn remove-chip-btn"
                    onClick={(e) => handleDeselect(setup.id, e)}
                    aria-label={`Deselect ${setup.name}`}
                    title="Deselect setup"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
          ) : isUnavailableForRequest ? (
            <span className="mobile-unavail-badge">
              UNAVAILABLE
            </span>
          ) : (
            <button
              type="button"
              className="mobile-add-setup-btn"
              onClick={(e) => handlePlayerStep(setup, 1, e)}
              aria-label={`Select ${setup.name} with 1 player`}
            >
              + 1
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={`mobile-setup-selector-wrap ${className}`}>
      {/* ─── ON-PAGE COMPACT TRIGGER CARD ─── */}
      <div className="mobile-setup-trigger-card">
        {totalSetupsSelected > 0 && (
          <div className="mobile-trigger-header">
            <div className="mobile-trigger-copy">
              <span className="mobile-trigger-kicker">PHYSICAL SETUPS &amp; PLAYERS</span>
              <div className="mobile-trigger-stats">
                <strong>{totalSetupsSelected} {totalSetupsSelected === 1 ? 'setup' : 'setups'}</strong>
                <span className="mobile-stat-dot">•</span>
                <strong className="text-cyan">{totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'player' : 'players'}</strong>
                {targetPlayers !== undefined && targetPlayers > 0 && targetPlayers !== totalPlayersAllocated && (
                  <span className="mobile-target-diff">(Target: {targetPlayers}P)</span>
                )}
              </div>
            </div>

            <button
              type="button"
              className="mobile-fast-clear-btn"
              onClick={handleClearAll}
              title="Clear all selections"
            >
              <X size={14} />
              <span>Clear</span>
            </button>
          </div>
        )}

        {/* Selected Preview Chips */}
        {totalSetupsSelected > 0 && (
          <div className="mobile-trigger-selected-chips">
            {selectedEntries.map(([stationId, players]) => {
              const rule = SETUP_CAPACITY_REGISTRY[stationId];
              if (!rule) return null;
              return (
                <div key={stationId} className="mobile-setup-preview-chip">
                  <span className="chip-tick">✓</span>
                  <span className="chip-name">{rule.name}</span>
                  <span className="chip-badge">{players}P</span>
                  <button
                    type="button"
                    className="chip-del"
                    onClick={(e) => handleDeselect(stationId, e)}
                    aria-label={`Deselect ${rule.name}`}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Compact Form Control Trigger Button */}
        <MobileSetupSelectorTrigger
          totalSetupsSelected={totalSetupsSelected}
          onClick={() => setIsSheetOpen(true)}
        />
      </div>

      {/* ─── FULL-HEIGHT MOBILE BOTTOM SHEET DRAWER ─── */}
      {isSheetOpen && typeof document !== 'undefined' && createPortal(
        <div
          className="mobile-setup-sheet-backdrop"
          onClick={() => setIsSheetOpen(false)}
        >
          <div
            className="mobile-setup-sheet-modal"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sheet Handle */}
            <div className="mobile-sheet-drag-pill" />

            {/* Sheet Header */}
            <div className="mobile-sheet-head">
              <div className="mobile-sheet-head-copy">
                <h3 className="mobile-sheet-title">Select Physical Setups</h3>
                <span className="mobile-sheet-sub">
                  {totalSetupsSelected} selected • {totalPlayersAllocated} players
                </span>
              </div>
              <button
                type="button"
                className="mobile-sheet-close-btn"
                onClick={() => setIsSheetOpen(false)}
                aria-label="Close setup selection sheet"
              >
                <X size={20} />
              </button>
            </div>

            {/* Horizontally Scrollable Category Filter Ribbon */}
            <div className="mobile-category-scroll-ribbon">
              {CATEGORY_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={`mobile-cat-pill ${activeCategory === tab.id ? 'is-active' : ''}`}
                  onClick={() => setActiveCategory(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Scrollable Setup List (One Setup Per Row) */}
            <div className="mobile-sheet-scrollable-list">
              {filteredSetups.map(renderSetupRow)}
            </div>

            {/* Sticky Sheet Footer with Safe Area Clearance */}
            <div className="mobile-sheet-sticky-footer">
              <div className="sheet-footer-stats">
                <strong>{totalSetupsSelected} {totalSetupsSelected === 1 ? 'setup' : 'setups'}</strong>
                <span className="mobile-stat-dot">•</span>
                <strong className="text-cyan">{totalPlayersAllocated} {totalPlayersAllocated === 1 ? 'player' : 'players'}</strong>
              </div>

              <button
                type="button"
                className="btn btn-primary sheet-done-cta"
                onClick={() => setIsSheetOpen(false)}
              >
                <Check size={18} />
                <span>Done</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
