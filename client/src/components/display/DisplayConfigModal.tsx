import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, AlertCircle } from 'lucide-react';
import { DisplayLayoutMode, PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchSetupsList, fetchDisplayProfile, saveDisplayProfileApi } from '../../services/api.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';

interface DisplayConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function DisplayConfigModal({ isOpen, onClose, onSaved }: DisplayConfigModalProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [selectedStationIds, setSelectedStationIds] = useState<string[]>([]);
  const [layoutMode, setLayoutMode] = useState<DisplayLayoutMode>('board');
  const [loading, setLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);

    Promise.all([fetchSetupsList(), fetchDisplayProfile('default')])
      .then(([stationsData, profileData]) => {
        setStations(stationsData);
        setSelectedStationIds(profileData.selectedStationIds || []);
        setLayoutMode(profileData.layoutMode || 'board');
      })
      .catch((err) => setError(err?.message || 'Failed to load display settings'))
      .finally(() => setLoading(false));
  }, [isOpen]);

  if (!isOpen) return null;

  const toggleStation = (stationId: string) => {
    setSelectedStationIds((prev) =>
      prev.includes(stationId) ? prev.filter((id) => id !== stationId) : [...prev, stationId]
    );
  };

  const selectAll = () => {
    setSelectedStationIds(stations.map((s) => s.id));
  };

  const clearAll = () => {
    setSelectedStationIds([]);
  };

  const handleSave = async () => {
    if (!isAdmin) {
      setError("You don't have permission to access this page.");
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await saveDisplayProfileApi({
        id: 'default',
        name: 'Main Reception Display',
        selectedStationIds,
        showUpcoming: false,
        layoutMode,
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save display configuration');
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <div className="apple-sheet-backdrop" onClick={onClose} data-scroll-lock-overlay="true">
      <div className="apple-sheet" style={{ maxWidth: '560px' }} onClick={(e) => e.stopPropagation()}>
        <div className="apple-sheet-header">
          <div>
            <span className="apple-sheet-eyebrow">TV DISPLAY MANAGEMENT</span>
            <h2 className="apple-sheet-title">Customer Display Configuration</h2>
          </div>
          <button className="apple-close-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {loading ? (
          <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
            Loading display settings...
          </div>
        ) : (
          <div className="apple-sheet-body" data-scrollable="true">
            {error && (
              <div className="apple-error-banner">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}

            <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span style={{ fontSize: '0.8125rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  SELECT STATIONS TO DISPLAY ({selectedStationIds.length === 0 ? 'ALL ACTIVE' : `${selectedStationIds.length} Selected`})
                </span>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                  If no stations are selected, the TV displays all active sessions.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button type="button" className="btn btn-secondary compact" onClick={selectAll}>
                  Select All
                </button>
                <button type="button" className="btn btn-secondary compact" onClick={clearAll}>
                  Clear All
                </button>
              </div>
            </div>

            {/* Stations Selection Grid */}
            <div className="display-filter-station-groups">
              {/* 32" PS4 */}
              <div className="filter-group">
                <span className="filter-group-title">32" PS4</span>
                <div className="filter-group-items">
                  {stations.filter((s) => s.category === '32_ps4').map((s) => {
                    const isChecked = selectedStationIds.includes(s.id);
                    return (
                      <label key={s.id} className={`filter-item-label ${isChecked ? 'checked' : ''}`}>
                        <input
                          id={`chk-station-${s.id}`}
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleStation(s.id)}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 50" PS4 */}
              <div className="filter-group">
                <span className="filter-group-title">50" PS4</span>
                <div className="filter-group-items">
                  {stations.filter((s) => s.category === '50_ps4').map((s) => {
                    const isChecked = selectedStationIds.includes(s.id);
                    return (
                      <label key={s.id} className={`filter-item-label ${isChecked ? 'checked' : ''}`}>
                        <input
                          id={`chk-station-${s.id}`}
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleStation(s.id)}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 50" PS5 */}
              <div className="filter-group">
                <span className="filter-group-title">50" PS5</span>
                <div className="filter-group-items">
                  {stations.filter((s) => s.category === '50_ps5').map((s) => {
                    const isChecked = selectedStationIds.includes(s.id);
                    return (
                      <label key={s.id} className={`filter-item-label ${isChecked ? 'checked' : ''}`}>
                        <input
                          id={`chk-station-${s.id}`}
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleStation(s.id)}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 65" PS5 */}
              <div className="filter-group">
                <span className="filter-group-title">65" PS5</span>
                <div className="filter-group-items">
                  {stations.filter((s) => s.category === '65_ps5').map((s) => {
                    const isChecked = selectedStationIds.includes(s.id);
                    return (
                      <label key={s.id} className={`filter-item-label ${isChecked ? 'checked' : ''}`}>
                        <input
                          id={`chk-station-${s.id}`}
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleStation(s.id)}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* PC Arena */}
              <div className="filter-group">
                <span className="filter-group-title">PC Arena (8 Stations)</span>
                <div className="filter-group-items pcs">
                  {stations.filter((s) => s.category === 'pc').map((s) => {
                    const isChecked = selectedStationIds.includes(s.id);
                    return (
                      <label key={s.id} className={`filter-item-label ${isChecked ? 'checked' : ''}`}>
                        <input
                          id={`chk-station-${s.id}`}
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleStation(s.id)}
                        />
                        <span>{s.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Display Options */}
            <div className="display-options-panel">
              <div className="display-options-heading">
                <span>TV PRESENTATION</span>
                <p>Changes go live on every connected TV immediately.</p>
              </div>

              <div className="display-layout-picker" role="radiogroup" aria-label="TV presentation layout">
                <button
                  type="button"
                  role="radio"
                  aria-checked={layoutMode === 'board'}
                  className={`display-layout-option ${layoutMode === 'board' ? 'selected' : ''}`}
                  onClick={() => setLayoutMode('board')}
                >
                  <span className="display-layout-option-title">Station Board</span>
                  <span className="display-layout-option-copy">Eight high-clarity rows. Best default for a reception TV.</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={layoutMode === 'spotlight'}
                  className={`display-layout-option ${layoutMode === 'spotlight' ? 'selected' : ''}`}
                  onClick={() => setLayoutMode('spotlight')}
                >
                  <span className="display-layout-option-title">Premium Spotlight</span>
                  <span className="display-layout-option-copy">Two refined session cards with large timers, start and end times. Rotates every 10 seconds.</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={layoutMode === 'focus'}
                  className={`display-layout-option ${layoutMode === 'focus' ? 'selected' : ''}`}
                  onClick={() => setLayoutMode('focus')}
                >
                  <span className="display-layout-option-title">Large Timer Board</span>
                  <span className="display-layout-option-copy">Four oversized cards with prominent running, start and end times. Rotates every 10 seconds.</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={layoutMode === 'smart'}
                  className={`display-layout-option ${layoutMode === 'smart' ? 'selected' : ''}`}
                  onClick={() => setLayoutMode('smart')}
                >
                  <span className="display-layout-option-title">Smart Display Panel</span>
                  <span className="display-layout-option-copy">Adaptive 4-slot high-impact dashboard showing active sessions, upcoming reservations, and live alerts.</span>
                </button>
              </div>

              <div className="display-up-next-toggle" aria-label="Public TV privacy rule">
                <span>
                  <strong>Live sessions only</strong>
                  <small>The public TV never exposes advance bookings, customer names, phone numbers, or staff data.</small>
                </span>
              </div>
            </div>

            {/* Actions */}
            <div className="apple-sheet-actions" style={{ marginTop: '1.25rem' }}>
              <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={onClose} disabled={isSaving}>
                Cancel
              </button>
              <button
                id="btn-save-display-profile"
                type="button"
                className="btn btn-action-primary"
                style={{ flex: 2 }}
                onClick={handleSave}
                disabled={isSaving}
              >
                <Save size={15} />
                <span>{isSaving ? 'Saving...' : 'Save Display Configuration'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
