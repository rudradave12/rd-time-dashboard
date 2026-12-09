import { Gamepad2, AlertTriangle, Calendar, Monitor, ArrowRight } from 'lucide-react';
import { DashboardSummary } from '@rd-dashboard/shared';
import { NavItem } from '../layout/Sidebar.tsx';
import { isShopClosed } from '../../utils/timeFormat.js';

interface SummaryCardsProps {
  summary: DashboardSummary;
  endingSoonCount?: number;
  onNavigate?: (view: NavItem) => void;
}

export function SummaryCards({ summary, endingSoonCount = 0, onNavigate }: SummaryCardsProps) {
  const closed = isShopClosed();

  return (
    <div className="summary-grid">
      {/* 1. ACTIVE NOW */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">ACTIVE NOW</span>
          <div className="metric-icon-box" style={{ color: 'var(--neon-cyan)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Gamepad2 size={18} />
          </div>
        </div>
        <div className="metric-value">{summary.activeSessionsCount}</div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {summary.activeSessionsCount === 0 ? 'No live sessions' : 'Players in game'}
          </span>
          {onNavigate ? (
            <button
              className="btn btn-ghost"
              style={{ fontSize: '0.72rem', color: 'var(--neon-cyan)', padding: '0.15rem 0.4rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              onClick={() => onNavigate('sessions')}
            >
              <span>VIEW SESSIONS</span>
              <ArrowRight size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 2. ENDING SOON */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">ENDING SOON</span>
          <div className="metric-icon-box" style={{ color: endingSoonCount > 0 ? 'var(--neon-yellow)' : 'var(--text-muted)' }}>
            <AlertTriangle size={18} />
          </div>
        </div>
        <div className="metric-value" style={{ color: endingSoonCount > 0 ? 'var(--neon-yellow)' : 'inherit' }}>
          {endingSoonCount}
        </div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {endingSoonCount > 0 ? 'Ending soon' : 'Nothing ending soon'}
          </span>
          {endingSoonCount > 0 ? (
            <span className="badge badge-warning" style={{ fontSize: '0.7rem', padding: '0.15rem 0.45rem', background: 'rgba(210, 174, 117, 0.15)', color: 'var(--neon-yellow)', border: '1px solid rgba(210, 174, 117, 0.3)' }}>
              ATTENTION
            </span>
          ) : null}
        </div>
      </div>

      {/* 3. UPCOMING */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">UPCOMING</span>
          <div className="metric-icon-box" style={{ color: 'var(--electric-purple)' }}>
            <Calendar size={18} />
          </div>
        </div>
        <div className="metric-value">{summary.upcomingBookingsCount}</div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {summary.upcomingBookingsCount === 0 ? 'No scheduled bookings' : 'Scheduled reservations'}
          </span>
          {onNavigate ? (
            <button
              className="btn btn-ghost"
              style={{ fontSize: '0.72rem', color: 'var(--electric-purple)', padding: '0.15rem 0.4rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              onClick={() => onNavigate('bookings')}
            >
              <span>VIEW BOOKINGS</span>
              <ArrowRight size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 4. AVAILABLE SETUPS */}
      <div className="metric-card">
        <div className="metric-header">
          <span className="metric-title">AVAILABLE SETUPS</span>
          <div className="metric-icon-box" style={{ color: 'var(--neon-green)' }}>
            <Monitor size={18} />
          </div>
        </div>
        <div className="metric-value" style={{ color: 'var(--neon-green)' }}>
          {summary.availableSetupsCount}
          <span style={{ fontSize: '1rem', color: 'var(--text-muted)', fontWeight: 500, marginLeft: '0.35rem' }}>
            / {summary.totalSetupsCount || 16}
          </span>
        </div>
        <div className="metric-footer">
          <span className="metric-subtext">
            {closed ? 'Shop closed' : summary.availableSetupsCount > 0 ? 'Ready for play' : 'All setups occupied'}
          </span>
        </div>
      </div>
    </div>
  );
}
