import { useState, useEffect } from 'react';
import { RefreshCw, Plus } from 'lucide-react';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';
import { PhysicalStationInfo } from '@rd-dashboard/shared';
import { fetchSetupsList } from '../../services/api.ts';

import { NavItem } from '../layout/Sidebar.tsx';

interface SetupsViewProps {
  onNavigate?: (view: NavItem) => void;
  onStartBookingForStation?: (stationId: string) => void;
}

export function SetupsView({ onStartBookingForStation }: SetupsViewProps) {
  const [stations, setStations] = useState<PhysicalStationInfo[]>([]);
  const [_loading, setLoading] = useState<boolean>(true);
  const [filter, setFilter] = useState<'all' | 'available' | 'active'>('all');

  const loadStations = () => {
    setLoading(true);
    fetchSetupsList()
      .then((data) => setStations(data))
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadStations();
  }, []);

  const filteredStations = stations.filter((s) => {
    if (filter === 'available') return s.status === 'available';
    if (filter === 'active') return s.status === 'active';
    return true;
  });

  const categories = [
    { key: '32_ps4', title: '32" PS4 Stations', subtitle: '3 physical units (A, B, C) • 1 player per setup' },
    { key: '50_ps5', title: '50" PS5 Stations', subtitle: '2 physical units (A, B) • up to 2 players per setup' },
    { key: '50_ps4', title: '50" PS4 Station', subtitle: '1 physical unit (C) • up to 2 players per setup' },
    { key: '65_ps5', title: '65" PS5 Stations', subtitle: '2 physical units (A, B) • up to 4 players per setup' },
    { key: 'pc', title: 'PC Arena', subtitle: '8 physical units (01 to 08) • regular and pro stations' },
  ];

  return (
    <div className="dashboard-content">
      {/* Header */}
      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ fontSize: '1.3rem', fontWeight: 800 }}>Physical Floor Setups (16 Total)</h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.2rem' }}>
              Manage availability, view live allocations, and quick-book stations.
            </p>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <div className="filter-pills">
              <button
                className={`filter-pill ${filter === 'all' ? 'active' : ''}`}
                onClick={() => setFilter('all')}
              >
                All ({stations.length})
              </button>
              <button
                className={`filter-pill ${filter === 'available' ? 'active' : ''}`}
                onClick={() => setFilter('available')}
              >
                Available ({stations.filter((s) => s.status === 'available').length})
              </button>
              <button
                className={`filter-pill ${filter === 'active' ? 'active' : ''}`}
                onClick={() => setFilter('active')}
              >
                Active ({stations.filter((s) => s.status === 'active').length})
              </button>
            </div>

            <button className="btn btn-secondary compact" onClick={loadStations} title="Refresh Setups">
              <RefreshCw size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* Inventory Groups */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        {categories.map((cat) => {
          const groupStations = filteredStations.filter((s) => s.category === cat.key);
          if (groupStations.length === 0) return null;

          return (
            <div key={cat.key} className="card">
              <div className="section-header" style={{ marginBottom: '0.85rem' }}>
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 800 }}>{cat.title}</h3>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{cat.subtitle}</span>
                </div>
                <span className="badge badge-neutral">{groupStations.length} Units</span>
              </div>

              <div className="compact-table-wrapper">
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>UNIT</th>
                      <th>STATION NAME</th>
                      <th>CATEGORY</th>
                      <th>PLAYER LIMIT</th>
                      <th>STATUS</th>
                      <th style={{ textAlign: 'right' }}>ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupStations.map((st) => {
                      const isAvail = st.status === 'available';
                      return (
                        <tr key={st.id} className="compact-table-row">
                          <td>
                            <span className="table-station-badge" style={{ fontSize: '0.85rem' }}>
                              {st.label}
                            </span>
                          </td>

                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                              <GamingSetupIcon
                                kind={resolveGamingPlatformKind({ stationId: st.id, category: st.category, name: st.name, setupTypeId: st.setupTypeId })}
                                variant="glyph"
                                size={17}
                                className="rd-setup-row-ico"
                              />
                              <span style={{ fontWeight: 700 }}>{st.name}</span>
                              {st.tier && <span className="badge badge-neutral" style={{ fontSize: '0.65rem' }}>{st.tier}</span>}
                            </div>
                          </td>

                          <td>
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{st.type}</span>
                          </td>

                          <td>
                            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--accent-emerald)' }}>
                              {Math.max(...(st.allowedPlayerCounts || [1]))} PLAYER{Math.max(...(st.allowedPlayerCounts || [1])) === 1 ? '' : 'S'}
                            </span>
                          </td>

                          <td>
                            <span className={`badge ${isAvail ? 'badge-success' : 'badge-purple'}`}>
                              <span className="pulse-dot" />
                              {st.status.toUpperCase()}
                            </span>
                          </td>

                          <td style={{ textAlign: 'right' }}>
                            {isAvail ? (
                              <button
                                className="btn btn-action-primary compact"
                                onClick={() => onStartBookingForStation && onStartBookingForStation(st.id)}
                              >
                                <Plus size={12} />
                                <span>Book Now</span>
                              </button>
                            ) : (
                              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Occupied</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
