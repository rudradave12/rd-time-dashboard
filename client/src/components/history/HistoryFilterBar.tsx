import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  CalendarDays,
  Search,
  SlidersHorizontal,
  X,
  RotateCcw,
  Check,
  CheckCircle2,
  Ban,
  Clock,
  Play,
  Monitor,
  Gamepad2,
  Tv,
} from 'lucide-react';
import { HistoryDateRange, HistoryFilterParams, PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchSetupsList } from '../../services/api.ts';

interface HistoryFilterBarProps {
  params: HistoryFilterParams;
  onChange: (updated: Partial<HistoryFilterParams>) => void;
}

type StationCategoryKey = 'ALL' | '32_ps4' | '50_ps4' | '50_ps5' | '65_ps5' | 'pc';

export function HistoryFilterBar({ params, onChange }: HistoryFilterBarProps) {
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [searchInput, setSearchInput] = useState<string>(params.customer || '');
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<StationCategoryKey>('ALL');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Sync search input if params change externally
  useEffect(() => {
    setSearchInput(params.customer || '');
  }, [params.customer]);

  // Debounced search query update
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (searchInput !== (params.customer || '')) {
        onChange({ customer: searchInput, page: 1 });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, params.customer, onChange]);

  // Load physical stations for station filtering
  useEffect(() => {
    fetchSetupsList().then(setStations).catch(console.error);
  }, []);

  // Sync selected category if stationId is set
  useEffect(() => {
    if (params.stationId && params.stationId !== 'ALL') {
      const station = stations.find((s) => s.id === params.stationId);
      if (station) {
        setSelectedCategory(station.category);
      }
    } else {
      setSelectedCategory('ALL');
    }
  }, [params.stationId, stations]);

  const dateRanges: { id: HistoryDateRange; label: string }[] = [
    { id: 'today', label: 'Today' },
    { id: 'yesterday', label: 'Yesterday' },
    { id: 'last7days', label: '7 Days' },
    { id: 'thismonth', label: 'This Month' },
    { id: 'custom', label: 'Custom Range' },
  ];

  const activeFilterCount = [
    params.stationId && params.stationId !== 'ALL',
    params.mode && params.mode !== 'ALL',
    params.status && params.status !== 'ALL',
    Boolean(params.customer?.trim()),
    params.dateRange === 'custom' && Boolean(params.startDate || params.endDate),
  ].filter(Boolean).length;

  const handleResetAll = () => {
    setSearchInput('');
    setSelectedCategory('ALL');
    onChange({
      dateRange: 'today',
      startDate: undefined,
      endDate: undefined,
      stationId: 'ALL',
      mode: 'ALL',
      status: 'ALL',
      customer: '',
      page: 1,
    });
  };

  const handleClearSearch = () => {
    setSearchInput('');
    onChange({ customer: '', page: 1 });
    searchInputRef.current?.focus();
  };

  const selectedStation = stations.find((s) => s.id === params.stationId);

  const filteredStationsByCategory = stations.filter((station) => {
    if (selectedCategory === 'ALL') return true;
    return station.category === selectedCategory;
  });

  return (
    <section className="history-filter-section" aria-label="History filters">
      {/* TIER 1: Clean Review Period Segmented Bar */}
      <div className="history-period-card">
        <div className="history-period-header">
          <CalendarDays size={14} className="history-period-icon" />
          <span>Review Period</span>
        </div>
        <div className="history-date-pills-row" role="tablist" aria-label="History date range">
          {dateRanges.map((range) => {
            const isActive = (params.dateRange || 'today') === range.id;
            return (
              <button
                type="button"
                key={range.id}
                id={'filter-date-' + range.id}
                role="tab"
                aria-selected={isActive}
                className={`history-date-pill ${isActive ? 'is-active' : ''}`}
                onClick={() => {
                  onChange({ dateRange: range.id, page: 1 });
                  if (range.id === 'custom') {
                    setIsFilterModalOpen(true);
                  }
                }}
              >
                {range.label}
              </button>
            );
          })}
        </div>

        {params.dateRange === 'custom' && (params.startDate || params.endDate) && (
          <div className="history-custom-range-badge">
            <span>Range:</span>
            <strong>{params.startDate || 'Start'}</strong>
            <span>to</span>
            <strong>{params.endDate || 'End'}</strong>
            <button
              type="button"
              className="history-custom-range-edit"
              onClick={() => setIsFilterModalOpen(true)}
            >
              Edit dates
            </button>
          </div>
        )}
      </div>

      {/* TIER 2: Dedicated Separate Bar Row for Search & Filters */}
      <div className="history-search-filter-row">
        <div className="history-search-bar">
          <Search size={16} className="history-search-lead-icon" />
          <input
            ref={searchInputRef}
            id="filter-customer-search"
            type="search"
            className="history-search-input"
            placeholder="Search customer, phone, or group..."
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            aria-label="Search historical records"
          />
          {searchInput && (
            <button
              type="button"
              className="history-search-clear-btn"
              onClick={handleClearSearch}
              aria-label="Clear customer search"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="history-actions-bar">
          <button
            type="button"
            id="btn-history-filters"
            className={`history-filters-trigger-btn ${activeFilterCount > 0 ? 'is-filtered' : ''}`}
            onClick={() => setIsFilterModalOpen(true)}
            aria-expanded={isFilterModalOpen}
            aria-haspopup="dialog"
          >
            <SlidersHorizontal size={15} />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="history-filter-count-badge">{activeFilterCount}</span>
            )}
          </button>

          {activeFilterCount > 0 && (
            <button
              type="button"
              className="history-quick-reset-btn"
              onClick={handleResetAll}
              title="Reset all filters to defaults"
              aria-label="Reset all filters"
            >
              <RotateCcw size={14} />
              <span className="hide-on-compact">Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* TIER 3: Active Filter Chips Strip (Instant feedback & 1-tap removal) */}
      {activeFilterCount > 0 && (
        <div className="history-active-chips-strip" aria-label="Active filters">
          <span className="history-chips-label">Active:</span>

          {Boolean(params.customer?.trim()) && (
            <span className="history-filter-chip">
              <span>Query: &ldquo;{params.customer}&rdquo;</span>
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label="Remove search filter"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {params.stationId && params.stationId !== 'ALL' && (
            <span className="history-filter-chip">
              <span>Station: {selectedStation?.name || params.stationId}</span>
              <button
                type="button"
                onClick={() => onChange({ stationId: 'ALL', page: 1 })}
                aria-label="Remove station filter"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {params.mode && params.mode !== 'ALL' && (
            <span className="history-filter-chip">
              <span>Mode: {params.mode === 'FIXED' ? 'Fixed Timer' : 'Open Timer'}</span>
              <button
                type="button"
                onClick={() => onChange({ mode: 'ALL', page: 1 })}
                aria-label="Remove mode filter"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {params.status && params.status !== 'ALL' && (
            <span className="history-filter-chip">
              <span>Status: {params.status}</span>
              <button
                type="button"
                onClick={() => onChange({ status: 'ALL', page: 1 })}
                aria-label="Remove status filter"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {params.dateRange === 'custom' && (params.startDate || params.endDate) && (
            <span className="history-filter-chip">
              <span>Custom dates</span>
              <button
                type="button"
                onClick={() => onChange({ startDate: undefined, endDate: undefined, dateRange: 'today', page: 1 })}
                aria-label="Remove custom date filter"
              >
                <X size={12} />
              </button>
            </span>
          )}

          <button
            type="button"
            className="history-chips-clear-all"
            onClick={handleResetAll}
          >
            Clear all
          </button>
        </div>
      )}

      {/* TIER 4: Top-Brand Filter Bottom Sheet / Modal */}
      {isFilterModalOpen &&
        createPortal(
          <div
            className="history-modal-backdrop"
            data-scroll-lock-overlay="true"
            onClick={() => setIsFilterModalOpen(false)}
          >
          <div
            className="history-modal-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-modal-title"
            onClick={(event) => event.stopPropagation()}
            data-scrollable="true"
          >
            <div className="history-modal-header">
              <div className="history-modal-title-wrap">
                <SlidersHorizontal size={18} className="history-modal-icon" />
                <div>
                  <h2 id="history-modal-title">Filter Records</h2>
                  <p>Fine-tune operational history and audit data</p>
                </div>
              </div>
              <button
                type="button"
                className="history-modal-close-btn"
                onClick={() => setIsFilterModalOpen(false)}
                aria-label="Close filters"
              >
                <X size={18} />
              </button>
            </div>

            <div className="history-modal-body">
              {/* SECTION: Custom Date Pickers (if custom date selected) */}
              {params.dateRange === 'custom' && (
                <div className="history-filter-group">
                  <label className="history-group-label">Custom Date Range</label>
                  <div className="history-custom-date-inputs">
                    <div className="history-date-field">
                      <span>From</span>
                      <input
                        type="date"
                        className="history-date-input"
                        value={params.startDate || ''}
                        onChange={(event) => onChange({ startDate: event.target.value, page: 1 })}
                      />
                    </div>
                    <div className="history-date-field">
                      <span>Until</span>
                      <input
                        type="date"
                        className="history-date-input"
                        value={params.endDate || ''}
                        onChange={(event) => onChange({ endDate: event.target.value, page: 1 })}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION: Station Category & Specific Station */}
              <div className="history-filter-group">
                <label className="history-group-label">
                  <Gamepad2 size={14} /> Station Category
                </label>
                <div className="history-segmented-chips">
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === 'ALL' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('ALL');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <span>All Stations</span>
                    {selectedCategory === 'ALL' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === '32_ps4' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('32_ps4');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <Tv size={13} />
                    <span>32&quot; PS4</span>
                    {selectedCategory === '32_ps4' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === '50_ps4' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('50_ps4');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <Tv size={13} />
                    <span>50&quot; PS4</span>
                    {selectedCategory === '50_ps4' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === '50_ps5' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('50_ps5');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <Tv size={13} />
                    <span>50&quot; PS5</span>
                    {selectedCategory === '50_ps5' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === '65_ps5' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('65_ps5');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <Tv size={13} />
                    <span>65&quot; PS5</span>
                    {selectedCategory === '65_ps5' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${selectedCategory === 'pc' ? 'is-selected' : ''}`}
                    onClick={() => {
                      setSelectedCategory('pc');
                      onChange({ stationId: 'ALL', page: 1 });
                    }}
                  >
                    <Monitor size={13} />
                    <span>PC Arena</span>
                    {selectedCategory === 'pc' && <Check size={13} />}
                  </button>
                </div>

                {/* Specific Station Pills */}
                {filteredStationsByCategory.length > 0 && (
                  <div className="history-station-picker">
                    <label className="history-sub-label">Specific Setup</label>
                    <div className="history-station-pill-list">
                      <button
                        type="button"
                        className={`history-station-pill ${(!params.stationId || params.stationId === 'ALL') ? 'is-active' : ''}`}
                        onClick={() => onChange({ stationId: 'ALL', page: 1 })}
                      >
                        All in Category ({filteredStationsByCategory.length})
                      </button>
                      {filteredStationsByCategory.map((station) => {
                        const isStationActive = params.stationId === station.id;
                        return (
                          <button
                            type="button"
                            key={station.id}
                            className={`history-station-pill ${isStationActive ? 'is-active' : ''}`}
                            onClick={() => onChange({ stationId: station.id, page: 1 })}
                          >
                            <span>{station.name}</span>
                            {station.tier && <small className="history-station-tier">{station.tier}</small>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* SECTION: Timer Mode */}
              <div className="history-filter-group">
                <label className="history-group-label">
                  <Clock size={14} /> Timer Mode
                </label>
                <div className="history-segmented-chips">
                  <button
                    type="button"
                    className={`history-segmented-chip ${(!params.mode || params.mode === 'ALL') ? 'is-selected' : ''}`}
                    onClick={() => onChange({ mode: 'ALL', page: 1 })}
                  >
                    <span>All Modes</span>
                    {(!params.mode || params.mode === 'ALL') && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${params.mode === 'FIXED' ? 'is-selected' : ''}`}
                    onClick={() => onChange({ mode: 'FIXED', page: 1 })}
                  >
                    <Clock size={13} />
                    <span>Fixed Timer</span>
                    {params.mode === 'FIXED' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip ${params.mode === 'OPEN_TIMER' ? 'is-selected' : ''}`}
                    onClick={() => onChange({ mode: 'OPEN_TIMER', page: 1 })}
                  >
                    <Play size={13} />
                    <span>Open Timer</span>
                    {params.mode === 'OPEN_TIMER' && <Check size={13} />}
                  </button>
                </div>
              </div>

              {/* SECTION: Status */}
              <div className="history-filter-group">
                <label className="history-group-label">
                  <CheckCircle2 size={14} /> Record Status
                </label>
                <div className="history-segmented-chips">
                  <button
                    type="button"
                    className={`history-segmented-chip ${(!params.status || params.status === 'ALL') ? 'is-selected' : ''}`}
                    onClick={() => onChange({ status: 'ALL', page: 1 })}
                  >
                    <span>All Records</span>
                    {(!params.status || params.status === 'ALL') && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip is-completed-option ${params.status === 'COMPLETED' ? 'is-selected' : ''}`}
                    onClick={() => onChange({ status: 'COMPLETED', page: 1 })}
                  >
                    <CheckCircle2 size={13} className="text-emerald" />
                    <span>Completed</span>
                    {params.status === 'COMPLETED' && <Check size={13} />}
                  </button>
                  <button
                    type="button"
                    className={`history-segmented-chip is-cancelled-option ${params.status === 'CANCELLED' ? 'is-selected' : ''}`}
                    onClick={() => onChange({ status: 'CANCELLED', page: 1 })}
                  >
                    <Ban size={13} className="text-rose" />
                    <span>Cancelled</span>
                    {params.status === 'CANCELLED' && <Check size={13} />}
                  </button>
                </div>
              </div>
            </div>

            <div className="history-modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleResetAll}
                disabled={activeFilterCount === 0}
              >
                Reset All
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setIsFilterModalOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </section>
  );
}
