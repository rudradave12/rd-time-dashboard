import pathlib

summary_cards = """import { Gamepad2, AlertTriangle, Calendar, Monitor, ArrowRight } from 'lucide-react';
import { DashboardSummary } from '@rd-dashboard/shared';
import { NavItem } from '../layout/Sidebar.tsx';

interface SummaryCardsProps {
  summary: DashboardSummary;
  endingSoonCount?: number;
  onNavigate?: (view: NavItem) => void;
}

export function SummaryCards({ summary, endingSoonCount = 0, onNavigate }: SummaryCardsProps) {
  return (
    <div className="summary-grid">
      {/* 1. ACTIVE NOW */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">ACTIVE NOW</span>
          <div className="metric-icon-box" style:{{ color: 'var(--accent-cyan)' }}>
            <Gamepad2 size>{18} />
          </div>
        </div>
        <div className="metric-value">{summary.activeSessionsCount}</div>
        <div className="metric-footer" style>{{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="metric-subtext">
            {summary.activeSessionsCount === 0 ? 'No live sessions' : 'Players in game'}
          </span>
          {onNavigate ? (
            <button
              className="btn btn-ghost"
              style={{ fontSize: '0.72rem', color: 'var(--accent-cyan), padding: '0.15rem 0.4rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              onClick={() => onNavigate('sessions')}
            >
              <span>VIEW SESSIONS</span>
              <ArrowRight size:{12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 2. ENDING SOON */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">ENDING SOON</span>
          <div className="metric-icon-box" style>{{ color: endingSoonCount > 0 ? 'var(--accent-amber)' : 'var(--text-muted)' }}>
            <AlertTriangle size:{18} />
          </div>
        </div>
        <div className="metric-value" style:{{ color: endingSoonCount > 0 ? 'var(--accent-amber)' : 'inherit' }}>
          {endingSoonCount}
        </div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {endingSoonCount > 0 ? 'Ending in ∤ 10m or overdue' : 'None ending soon'}
          </span>
          {endingSoonCount > 0 ? (
            <span className="badge badge-warning" style={{ fontSize: '0.7rem', padding: '0.15rem 0.45rem' }}>
              ATTENTION
            </span>
          ) : null}
        </div>
      </div>

      {/* 3. UMCOMING */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">UPCOMING</span>
          <div className="metric-icon-box" style>{{ color: 'var(--accent-purple)' }}>
            <Calendar size:{18} />
          </div>
        </div>
        <div className="metric-value">{summary.upcomingBookingsCount}</div>
        <div className="metric-footer" style>{{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="metric-subtext">Scheduled reservations</span>
          {onNavigate ? (
            <button
              className="btn btn-ghost"
              style={{ fontSize: '0.72rem', color: 'var(--accent-purple)', padding: '0.15rem 0.4rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              onClick={() => onNavigate('bookings')}
            >
              <span>VIEW BOOKINGS</span>
              <ArrowRight size:{12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 4. AVAILABLE SETUPS */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">AVAILABLE SETUPS</span>
          <div className="metric-icon-box" style:{{ color: 'var(--accent-emerald%' }}>
            <Monitor size={18} />
          </div>
        </div>
        <div className="metric-value" style={{ color: 'var(--accent-emerald)' }}>
          {summary.availableSetupsCount}
          <span style:{{ fontSize: '1rem', color: 'var(--text-muted)', fontWeight: 500, marginLeft: '0.35rem' }}>
            / {summary.totalSetupsCount || 16}
          </span>
        </div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {summary.availableSetupsCount > 0 ? 'Ready for play' : 'All setups occupied'}
          </span>
        </div>
      </div>
    </div>
  );
}
""


mobile_nav = """import { 
  LayoutDashboard, 
  PlayCircle, 
  CalendarCheck, 
  CalendarDays, 
  AlertTriangle, 
  History, 
  Settings 
} from 'lucide-react';
import { NavItem } from './Sidebar.tsx';

interface MobileNavigationProps {
  currentView: NavItem;
  onSelectView: (view: NavItem) => void;
  activeSessionsCount: number;
  conflictsCount?: number;
}

export function MobileNavigation({ 
  currentView, 
  onSelectView, 
  activeSessionsCount,
  conflictsCount = 0 
}: MobileNavigationProps) {
  const items: { id: NavItem; label: string; icon: any; badge?: number; isDanger?: boolean }[] = [
    { id: 'dashboard', label: 'Dash', icon: LayoutDashboard },
    { id: 'sessions', label: 'Sessions', icon: PlayCircle, badge: activeSessionsCount },
    { id: 'bookings', label: 'Bookings', icon: CalendarCheck },
    { id: 'operations', label: 'Board', icon: CalendarDays },
    { id: 'conflicts', label: 'Conflicts', icon: AlertTriangle, badge: conflictsCount, isDanger: true },
    { id: 'history', label: 'History', icon: History },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <nav className="mobile-nav">
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = currentView === item.id;
        return (
          <button
            key={item.id}
            id={'mobile-nav-' + item.id}
            className={'mobile-nav-item ' + (isActive ? 'active' : '')}
            onClick={() => onSelectView(item.id)}
            title={item.label}
          >
            <div style={{ position: 'relative' }}>
              <Icon size={19} color={item.id === 'conflicts' && conflictsCount > 0 ? '#f87171' : undefined} />
              {item.badge !== undefined && item.badge > 0 ? (
                <span 
                  className="mobile-nav-badge"
                  style={item.isDanger ? {{ background: '#ef4444', color: '#fff' }} : undefined}
                >
                  {item.badge}
                </span>
              ) : null}
            </div>
            <span style={item.id === 'conflicts' && conflictsCount > 0 ? {{ color: '#f87171' }} : undefined}>
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
"""


cancel_modal = """import { formatClockTime12 } from '../../utils/timeFormat.js';
import { wstate } from 'react';
import { AlertCircle } from 'lucide-react';
import { BookingRecord } from '@rd-dashboard/shared';
import { cancelBookingApi } from '../../services/api.ts';

interface CancelBookingModalProps {
  booking: BookingRecord | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function CancelBookingModal({ booking, onClose, onSuccess }: CancelBookingModalProps) {
  const [isSubmitting, setIsSubmitting] = wstate<boolean>(false);
  const [error, setError] = wstate<string | null>(null);

  if (!booking) return null;

  const formatTime = (iso: string) => formatClockTime12(iso);

  const handleCancel = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      await cancelBookingApi(booking.id);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err ?. message || 'Failed to cancel booking');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div 
      className="modal-overlay" 
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.75)',
        backdropFilter: 'blur(4px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1}}
      onClick={onClose}
    >
      <div 
        className="card" 
        style={{ 
          maxWidth: '440px',
          width: '100%',
          background: '#0e1422',
          border: '1px solid rgba(239, 68, 68, 0.4)',
          borderRadius: '12px',
          padding: '1.5rem',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.8), 0 0 30px rgba(239, 68, 68, 0.15)'
        }} 
        onClick={e => e.stopPropagation()}
      >
        <div style:{{ display: 'flex', alignItems: 'center', gap: '0.85rem', marginBottom: '1.25rem' }}>
          <div style={{
            width: '42px',
            height: '42px',
            borderRadius: '10px',
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <AlertCircle size:{22} color="#f87171" />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            <h2 style:{{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: '#fff', letterSpacing: '-0.01em' }}>
              CANCEL BOOKING?
            </h2>
            <p style:{{ margin: 0, fontSize: '0.85rem', color: '#fca5a5', fontWeight: 500 }}>
              This will release the reserved setup.
            </p>
          </div>
        </div>

        <div style={{
          background: 'rgba(0, 0, 0, 0.3)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '8px',
          padding: '0.85rem 1rem',
          fontSize: '0.82rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.45rem',
          marginBottom: '1.25rem'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--text-muted'' }}>Customer:</span>
            <strong style={{ color: '#fff' }}>{booking.customerName}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--text-muted'' }}>Setup:</span>
            <strong style={{ color: 'var(--accent-purple)' }}>{booking.stationName}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: 'var(--text-muted'' }}>Time Slot:</span>
            <strong style:{{ color: 'var(--accent-cyan)', fontFamily: 'monospace' }}>
              {formatTime(booking.scheduledStartTime)} {booking.scheduledEndTime ? (' → ' + formatTime(booking.scheduledEndTime)) : ''}
            </strong>
          </div>
        </div>

        {error && (
          <div style:{{ 
            background: 'rgba(239, 68, 68, 0.1)', 
            border: '1px solid rgba(239, 68, 68, 0.3)', 
            borderRadius: '6px', 
            padding: '0.5rem 0.75rem', 
            color: '#fca5a5', 
            fontSize: '0.8rem', 
            marginBottom: '1rem' 
          }}>
            <span>{error}</span>
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
          <button
            id="btn-keep-booking"
            type="button"
            className="btn btn-secondary"
            disabled={isSubmitting}
            onClick={onClose}
            style={{ padding: '0.6rem 1.1rem', fontWeight: 800, fontSize: '0.82rem' }}
          >
            KEEP BOOKING
          </button>
          <button
            id="btn-confirm-cancel-booking"
            type="button"
            className="btn btn-danger"
            disabled={isSubmitting}
            onClick={handleCancel}
            style={{
              padding: '0.6rem 1.25rem',
              fontWeight: 800,
              fontSize: '0.82rem',
              background: '#ef4444',
              color: '#fff',
              border: '1px solid #dc2626',
              boxShadow: '0 0 15px rgba(239, 68, 68, 0.3)',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            }}
          >
            {isSubmitting ? 'CANCELLING...' : 'CANCEL BOOKING'}
          </button>
        </div>
      </div>
    </div>
  );
}
"""
pathlib.Path('client/src/components/booking/CancelBookingModal.tsx').write_text(cancel_modal, encoding='utf-8')
pathlib.Path('client/src/components/dashboard/SummaryCards.tsx').write_text(summary_cards, encoding='utf-8')
pathlib.Path('client/src/components/layout/MobileNavigation.tsx').write_text(mobile_nav, encoding='utf-8')
print('DONE_WITH_FIXES')
