import React from 'react';
import type { NewSessionCategoryId } from '../../utils/newSessionGroupsModel.ts';

export interface StationCategoryFilterOption {
  id: 'ALL' | NewSessionCategoryId;
  label: string;
  count: number;
}

interface StationCategoryFiltersProps {
  options: readonly StationCategoryFilterOption[];
  activeCategory: 'ALL' | NewSessionCategoryId;
  onSelect: (categoryId: 'ALL' | NewSessionCategoryId) => void;
}

export const StationCategoryFilters: React.FC<StationCategoryFiltersProps> = ({
  options,
  activeCategory,
  onSelect,
}) => {
  return (
    <nav aria-label="Station categories" className="rd-stitch-cat-nav">
      <div
        className="rd-stitch-cat-strip"
        role="tablist"
        aria-label="Filter stations by category"
        data-testid="la-category-tabs"
      >
        {options.map((opt) => {
          const isActive = activeCategory === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-pressed={isActive}
              className={`rd-stitch-cat-pill ${isActive ? 'is-active' : ''}`}
              onClick={() => onSelect(opt.id)}
              data-testid={`la-cat-${opt.id}`}
            >
              <span>{opt.label}</span>
              <span className="rd-stitch-cat-count tabular-nums">{opt.count}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
