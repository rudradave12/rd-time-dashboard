import { useState, useEffect } from 'react';
import { History, ArrowRight } from 'lucide-react';
import { RecentActivityItem, SOCKET_EVENTS } from '@rd-dashboard/shared';
import { fetchRecentActivity } from '../../services/api.ts';
import { getSocket } from '../../services/socket.ts';
import { NavItem } from '../layout/Sidebar.tsx';

interface RecentActivityProps {
  onNavigate: (view: NavItem) => void;
}

export function RecentActivity({ onNavigate }: RecentActivityProps) {
  const [items, setItems] = useState<RecentActivityItem[]>([]);

  const loadRecent = () => {
    fetchRecentActivity(4)
      .then(setItems)
      .catch(console.error);
  };

  useEffect(() => {
    loadRecent();
  }, []);

  // Realtime update when session ends
  useEffect(() => {
    const socket = getSocket();
    const handleUpdate = () => {
      loadRecent();
    };

    socket.on(SOCKET_EVENTS.HISTORY_RECORD_ADDED, handleUpdate);
    socket.on(SOCKET_EVENTS.SESSION_ENDED, handleUpdate);

    return () => {
      socket.off(SOCKET_EVENTS.HISTORY_RECORD_ADDED, handleUpdate);
      socket.off(SOCKET_EVENTS.SESSION_ENDED, handleUpdate);
    };
  }, []);

  return (
    <div className="dashboard-section card" style={{ marginTop: '1.25rem' }}>
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <History size={17} color="var(--accent-amber)" />
          <h2 className="section-title">RECENT ACTIVITY</h2>
        </div>
        <button
          id="btn-view-history-dashboard"
          className="btn btn-secondary compact"
          onClick={() => onNavigate('history')}
          style={{ fontSize: '0.8rem', padding: '0.35rem 0.75rem' }}
        >
          <span>View History</span>
          <ArrowRight size={13} />
        </button>
      </div>

      {items.length === 0 ? (
        <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
          No recent finalized sessions today yet.
        </div>
      ) : (
        <div className="recent-activity-list">
          {items.map((item) => (
            <div key={item.id} className="recent-activity-item">
              <div className="activity-left">
                <span className="activity-time">{item.timeFormatted}</span>
                <span className="activity-customer">{item.customerName}</span>
                <span className="table-station-badge">{item.stationName}</span>
              </div>
              <div className="activity-right">
                <span className="badge badge-neutral" style={{ fontSize: '0.75rem' }}>
                  {item.mode === 'OPEN_TIMER' ? 'OPEN' : 'FIXED'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
