import { TVAlertNotification } from '@rd-dashboard/shared';
import { Clock, AlertTriangle } from 'lucide-react';

interface TVAlertOverlayProps {
  alert: TVAlertNotification | null;
}

export function TVAlertOverlay({ alert }: TVAlertOverlayProps) {
  if (!alert) return null;

  const isEnded = alert.stage === 'ended';

  return (
    <div className="tv-alert-overlay-backdrop">
      <div className={`tv-alert-overlay-card ${isEnded ? 'alert-ended' : 'alert-warning'}`}>
        <div className="tv-alert-icon-wrap">
          {isEnded ? (
            <AlertTriangle size={48} color="var(--tv-clay)" />
          ) : (
            <Clock size={48} color="var(--tv-amber)" />
          )}
        </div>

        <div className="tv-alert-eyebrow">
          RD GAME ZONE • {isEnded ? 'SESSION EXPIRED' : 'NOTICE'}
        </div>

        <h1 className="tv-alert-title">{alert.title}</h1>

        <div className="tv-alert-setups-grid">
          {alert.setupNames.map((name) => (
            <div key={name} className="tv-alert-setup-badge">
              {name}
            </div>
          ))}
        </div>

        <div className="tv-alert-meta">
          <span className="tv-alert-meta-label">BOOKED END:</span>
          <span className="tv-alert-meta-val">{alert.bookedEndFormatted}</span>
        </div>

        <div className="tv-alert-instruction">
          {isEnded ? (
            <span className="instruction-urgent">PLEASE CONTACT STAFF</span>
          ) : (
            <span>Please contact the reception desk if you wish to extend.</span>
          )}
        </div>

        <div className="tv-alert-timer-bar">
          <div className="tv-alert-timer-fill" style={{ animationDuration: `${alert.durationMs}ms` }} />
        </div>
      </div>
    </div>
  );
}
