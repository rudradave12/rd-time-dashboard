import { formatClockTime12 } from '../../utils/timeFormat.js';
import { useEffect, useState } from 'react';
import { Calendar, Clock } from 'lucide-react';
import { TimelineItem } from '@rd-dashboard/shared';
import { fetchTodayTimeline } from '../../services/api.ts';

interface TodayTimelineProps {
  now: number;
}

export function TodayTimeline({ now }: TodayTimelineProps) {
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    fetchTodayTimeline()
      .then(data => setTimeline(data))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [now]);

  const formatTime = (iso: string) => formatClockTime12(iso);

  return (
    <div className="dashboard-section card" style={{ marginBottom: '1.5rem' }}>
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <Calendar size={18} color="var(--accent-purple)" />
          <h2 className="section-title">TODAY'S OPERATIONAL TIMELINE</h2>
        </div>
        <span className="badge badge-neutral">
          {timeline.length} Scheduled & Active
        </span>
      </div>

      {loading ? (
        <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
          Loading today's schedule...
        </div>
      ) : timeline.length === 0 ? (
        <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
          No scheduled reservations or active sessions recorded for today yet.
        </div>
      ) : (
        <div className="timeline-horizontal-track">
          {timeline.map((item) => {
            const isSession = item.type === 'SESSION';
            return (
              <div key={item.id} className={`timeline-card ${isSession ? 'session' : 'booking'}`}>
                <div className="timeline-card-header">
                  <span className="timeline-time-badge">
                    {formatTime(item.startTime)}
                  </span>
                  <span className={`badge ${isSession ? 'badge-success' : 'badge-neutral'}`} style={{ fontSize: '0.65rem' }}>
                    {isSession ? 'ACTIVE' : item.status}
                  </span>
                </div>

                <div className="timeline-card-body">
                  <h4 className="timeline-station">{item.stationName}</h4>
                  <span className="timeline-customer">
                    {item.customerName} ({item.playerCount}P)
                  </span>
                  <div className="timeline-window">
                    <Clock size={11} />
                    <span>
                      {formatTime(item.startTime)} {item.endTime ? `→ ${formatTime(item.endTime)}` : '(Open)'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
