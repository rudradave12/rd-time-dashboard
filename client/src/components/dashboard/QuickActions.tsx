import { PlusCircle, Play, Eye } from 'lucide-react';
import { NavItem } from '../layout/Sidebar.tsx';

interface QuickActionsProps {
  onOpenBooking: () => void;
  onNavigate: (view: NavItem) => void;
}

export function QuickActions({ onOpenBooking, onNavigate }: QuickActionsProps) {
  return (
    <div className="quick-actions-bar">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
        <button
          id="btn-new-booking"
          className="btn btn-action-primary"
          onClick={onOpenBooking}
        >
          <PlusCircle size={18} />
          <span>+ New Booking</span>
        </button>

        <button
          id="btn-start-session"
          className="btn btn-action-secondary"
          onClick={onOpenBooking}
        >
          <Play size={16} />
          <span>Start Session</span>
        </button>

        <button
          id="btn-view-sessions"
          className="btn btn-action-tertiary"
          onClick={() => onNavigate('dashboard')}
        >
          <Eye size={16} />
          <span>View Sessions</span>
        </button>
      </div>
    </div>
  );
}
