import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Check, ExternalLink, Monitor, RefreshCw, Save, Tv } from 'lucide-react';
import { DisplayLayoutMode, PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchDisplayProfile, fetchSetupsList, saveDisplayProfileApi } from '../../services/api.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { NavItem } from '../layout/Sidebar.tsx';

interface DisplaySettingsViewProps {
  onNavigate: (view: NavItem) => void;
  previewAllowAdmin?: boolean;
}

const STATION_GROUPS: Array<{ category: PhysicalStationInfo['category']; label: string }> = [
  { category: '32_ps4', label: '32” PS4' },
  { category: '50_ps4', label: '50” PS4' },
  { category: '50_ps5', label: '50” PS5' },
  { category: '65_ps5', label: '65” PS5' },
  { category: 'pc', label: 'PC Arena' },
];

const LAYOUTS: Array<{ id: DisplayLayoutMode; title: string; copy: string }> = [
  { id: 'board', title: 'Station Board', copy: 'Eight clear rows for the main reception screen.' },
  { id: 'spotlight', title: 'Premium Spotlight', copy: 'Two large session cards that rotate every 10 seconds.' },
  { id: 'focus', title: 'Large Timer Board', copy: 'Four oversized timers for long-distance viewing.' },
  { id: 'smart', title: 'Smart Display Panel', copy: 'Adaptive 4-slot high-impact dashboard showing active sessions, upcoming reservations, and live alerts.' },
];

export function DisplaySettingsView({
  onNavigate,
  previewAllowAdmin = false,
}: DisplaySettingsViewProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const canEditDisplay = Boolean(previewAllowAdmin || isAdmin);
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [selectedStationIds, setSelectedStationIds] = useState<string[]>([]);
  const [layoutMode, setLayoutMode] = useState<DisplayLayoutMode>('board');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const showingAllSetups = selectedStationIds.length === 0 || selectedStationIds.length === stations.length;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [stationsData, profileData] = await Promise.all([
        fetchSetupsList(),
        fetchDisplayProfile('default'),
      ]);
      setStations(stationsData);
      setSelectedStationIds(profileData.selectedStationIds || []);
      setLayoutMode(profileData.layoutMode || 'board');
    } catch (reason: any) {
      setError(reason?.message || 'Could not load TV display settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleStation = (stationId: string) => {
    if (!canEditDisplay) return;
    setSavedMessage(null);
    setSelectedStationIds((current) => (
      current.includes(stationId)
        ? current.filter((id) => id !== stationId)
        : [...current, stationId]
    ));
  };

  const save = async () => {
    if (!canEditDisplay) return;
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      await saveDisplayProfileApi({
        id: 'default',
        name: 'Main Reception Display',
        selectedStationIds,
        showUpcoming: false,
        layoutMode,
      });
      setSavedMessage('Saved. Connected TV screens will use this presentation.');
    } catch (reason: any) {
      setError(reason?.message || 'Could not save TV display settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="display-settings-page">
      <header className="display-settings-hero">
        <div className="display-settings-hero-titles">
          <div className="display-settings-back-wrap">
            <button type="button" className="display-settings-back" onClick={() => onNavigate('dashboard')}>
              <ArrowLeft size={16} /> Dashboard
            </button>
          </div>
          <span className="dashboard-kicker">PUBLIC SCREEN CONTROL</span>
          <h2>Customer TV Display</h2>
          <p>Choose which live setups appear and the presentation used on every connected public display.</p>
        </div>
        <div className="display-settings-hero-actions">
          <a
            id="btn-open-tv-display-primary"
            href="/display"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-action-primary"
            title="Open Customer TV Display in New Window or TV Browser"
          >
            <ExternalLink size={16} />
            <span>Open TV Display</span>
          </a>
          {canEditDisplay && (
            <button type="button" className="btn btn-secondary" onClick={() => void save()} disabled={loading || saving}>
              <Save size={15} /> {saving ? 'Saving…' : 'Save changes'}
            </button>
          )}
        </div>
      </header>

      {!canEditDisplay && (
        <div className="pos-info-banner" role="status" data-testid="display-settings-readonly-banner">
          <span>Read-only counter view: Only Admin accounts can modify customer TV display configuration.</span>
        </div>
      )}
      {error && <div className="apple-error-banner display-settings-error" role="alert">{error}</div>}
      {savedMessage && <div className="display-settings-saved" role="status"><Check size={16} /> {savedMessage}</div>}

      {loading ? (
        <div className="display-settings-loading"><RefreshCw size={18} /> Loading TV display settings…</div>
      ) : (
        <div className="display-settings-grid">
          <section className="display-settings-panel display-settings-layout-panel" aria-labelledby="display-presentation-heading">
            <div className="display-settings-panel-heading">
              <span>01 · PRESENTATION</span>
              <h3 id="display-presentation-heading">Choose the viewing distance</h3>
              <p>Station Board is the default for eight simultaneous sessions. The other layouts rotate automatically.</p>
            </div>
            <div className="display-settings-layouts" role="radiogroup" aria-label="TV presentation layout">
              {LAYOUTS.map((layout) => {
                const selected = layoutMode === layout.id;
                return (
                  <button
                    key={layout.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!canEditDisplay}
                    className={`display-settings-layout ${selected ? 'is-selected' : ''}`}
                    onClick={() => {
                      if (!canEditDisplay) return;
                      setLayoutMode(layout.id);
                      setSavedMessage(null);
                    }}
                  >
                    <span className="display-settings-layout-icon"><Monitor size={18} /></span>
                    <span>
                      <strong>{layout.title}</strong>
                      <small>{layout.copy}</small>
                    </span>
                    {selected && <Check className="display-settings-layout-check" size={17} />}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="display-settings-panel display-settings-stations-panel" aria-labelledby="display-stations-heading">
            <div className="display-settings-panel-heading display-settings-panel-heading-row">
              <div>
                <span>02 · SETUPS</span>
                <h3 id="display-stations-heading">Choose visible setups</h3>
                <p aria-live="polite">
                  {stations.length === 0
                    ? 'No setups are available right now.'
                    : showingAllSetups
                      ? `All ${stations.length} setups are visible. Select specific setups to customize the TV.`
                      : `${selectedStationIds.length} of ${stations.length} setups selected.`}
                </p>
              </div>
              <div className="display-settings-selection-actions">
                <button
                  type="button"
                  onClick={() => {
                    if (!canEditDisplay) return;
                    setSelectedStationIds([]);
                    setSavedMessage(null);
                  }}
                  disabled={!canEditDisplay || selectedStationIds.length === 0}
                  aria-label="Show all setups on the TV"
                >
                  Show all
                </button>
              </div>
            </div>

            <div className="display-station-groups">
              {STATION_GROUPS.map((group) => {
                const groupStations = stations.filter((station) => station.category === group.category);
                if (groupStations.length === 0) return null;
                return (
                  <fieldset key={group.category} className="display-station-group">
                    <legend>{group.label}</legend>
                    <div className="display-station-options">
                      {groupStations.map((station) => {
                        const selected = selectedStationIds.includes(station.id);
                        return (
                          <label key={station.id} className={`display-station-option ${selected ? 'is-selected' : ''}`}>
                            <input
                              type="checkbox"
                              checked={selected}
                              disabled={!canEditDisplay}
                              onChange={() => toggleStation(station.id)}
                            />
                            <span>{station.name}</span>
                            {selected && <Check size={14} />}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              })}
            </div>
          </section>

          <aside className="display-settings-privacy" aria-label="Public display privacy rule">
            <Tv size={18} />
            <span><strong>Public display rule</strong><small>Only live setup, start/end time, timer, and progress are shown. Customer names, phones, and advance booking details never appear.</small></span>
          </aside>
        </div>
      )}
    </div>
  );
}
