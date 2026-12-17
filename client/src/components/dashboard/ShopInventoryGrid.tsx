import { LayoutGrid, CheckCircle2, PlayCircle, Clock, AlertTriangle } from 'lucide-react';
import { PhysicalStationInfo, GameSession } from '@rd-dashboard/shared';

interface ShopInventoryGridProps {
  stations: PhysicalStationInfo[];
  sessions: GameSession[];
  now: number;
  onSelectStation: (stationId: string) => void;
}

export function ShopInventoryGrid({ stations, sessions, now, onSelectStation }: ShopInventoryGridProps) {
  // Categorize stations
  const categories = [
    { key: '32_ps4', title: '32" PS4', badge: '3 Stations' },
    { key: '50_ps5', title: '50" PS5', badge: '2 Stations' },
    { key: '50_ps4', title: '50" PS4', badge: '1 Station' },
    { key: '65_ps5', title: '65" PS5', badge: '2 Stations' },
    { key: 'pc', title: 'PC Arena', badge: '8 Stations' },
  ];

  const getStationSession = (stationId: string) => {
    return sessions.find(s => s.stationId === stationId);
  };

  return (
    <div className="dashboard-section card" style={{ marginBottom: '1.5rem' }}>
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <LayoutGrid size={18} color="var(--accent-cyan)" />
          <h2 className="section-title">REAL PHYSICAL STATIONS (16 TOTAL)</h2>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <span className="badge badge-success">
            {stations.filter(s => s.status === 'available').length} Available
          </span>
          <span className="badge badge-neutral">
            {sessions.length} Active
          </span>
        </div>
      </div>

      <div className="shop-grid-container">
        {categories.map(cat => {
          const categoryStations = stations.filter(s => s.category === cat.key);
          return (
            <div key={cat.key} className="station-category-group">
              <div className="category-group-header">
                <span className="category-group-title">{cat.title}</span>
                <span className="category-group-badge">{cat.badge}</span>
              </div>

              <div className="station-tiles-row">
                {categoryStations.map(station => {
                  const activeSession = getStationSession(station.id);
                  const isAvailable = station.status === 'available';

                  // Calculate countdown / countup for tile
                  let timeLabel = '';
                  let statusKind = 'available';

                  if (activeSession) {
                    if (activeSession.mode === 'OPEN_TIMER') {
                      statusKind = 'open_timer';
                      const startMs = new Date(activeSession.startTime).getTime();
                      const elapsedSec = Math.max(0, Math.floor((now - startMs) / 1000));
                      const m = Math.floor(elapsedSec / 60);
                      const s = elapsedSec % 60;
                      timeLabel = `${m}m ${s}s (Live)`;
                    } else if (activeSession.endTime) {
                      const endMs = new Date(activeSession.endTime).getTime();
                      const remainSec = Math.max(0, Math.floor((endMs - now) / 1000));
                      if (remainSec <= 0) {
                        statusKind = 'time_up';
                        timeLabel = 'TIME UP';
                      } else if (remainSec <= 300) {
                        statusKind = 'ending_soon';
                        timeLabel = `${Math.ceil(remainSec / 60)}m left`;
                      } else {
                        statusKind = 'active';
                        const h = Math.floor(remainSec / 3600);
                        const m = Math.floor((remainSec % 3600) / 60);
                        timeLabel = `${h > 0 ? `${h}h ` : ''}${m}m left`;
                      }
                    }
                  }

                  return (
                    <button
                      key={station.id}
                      type="button"
                      className={`station-tile ${statusKind}`}
                      onClick={() => onSelectStation(station.id)}
                      title={`${station.name} — ${isAvailable ? 'Click to book' : 'Currently in play'}`}
                    >
                      <div className="station-tile-top">
                        <span className="station-tile-label">{station.label}</span>
                        {isAvailable ? (
                          <CheckCircle2 size={13} color="var(--accent-emerald)" />
                        ) : statusKind === 'open_timer' ? (
                          <PlayCircle size={13} color="var(--accent-purple)" />
                        ) : statusKind === 'time_up' ? (
                          <AlertTriangle size={13} color="var(--accent-rose)" />
                        ) : (
                          <Clock size={13} color="var(--accent-cyan)" />
                        )}
                      </div>

                      <div className="station-tile-body">
                        <span className="station-tile-name">{station.name}</span>
                        {activeSession ? (
                          <span className="station-tile-customer">
                            {activeSession.customerName} ({activeSession.playerCount}P)
                          </span>
                        ) : (
                          <span className="station-tile-rate">
                            {station.tier ? `${station.tier} • ` : ''}{station.platform || 'READY'}
                          </span>
                        )}
                      </div>

                      <div className={`station-tile-status-pill ${statusKind}`}>
                        {isAvailable ? 'AVAILABLE' : timeLabel}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
