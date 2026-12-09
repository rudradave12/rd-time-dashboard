import { Ban, CheckCircle2, History } from 'lucide-react';
import { HistoryDateRange, HistorySummary } from '@rd-dashboard/shared';

interface HistorySummaryBarProps {
  summary: HistorySummary | null;
  dateRange?: HistoryDateRange;
}

function formatRangeLabel(range: HistoryDateRange): string {
  switch (range) {
    case 'today': return 'Today’s operations';
    case 'yesterday': return 'Yesterday’s operations';
    case 'last7days': return 'Last 7 days';
    case 'thismonth': return 'This month';
    case 'custom': return 'Selected custom range';
    default: return 'Selected period';
  }
}

export function HistorySummaryBar({ summary, dateRange = 'today' }: HistorySummaryBarProps) {
  if (!summary) return null;

  return (
    <section className="history-summary-grid" aria-label="History summary metrics">
      <article className="history-stat-card is-total">
        <div className="history-stat-top">
          <div className="history-stat-icon"><History size={16} /></div>
          <span className="history-stat-tag">Audit</span>
        </div>
        <span className="history-stat-label">Total Records</span>
        <strong className="history-stat-val">{summary.totalSessions}</strong>
        <small className="history-stat-sub">{formatRangeLabel(dateRange)}</small>
      </article>

      <article className="history-stat-card is-completed">
        <div className="history-stat-top">
          <div className="history-stat-icon"><CheckCircle2 size={16} /></div>
          <span className="history-stat-tag text-emerald">Played</span>
        </div>
        <span className="history-stat-label">Completed</span>
        <strong className="history-stat-val text-emerald">{summary.completedCount}</strong>
        <small className="history-stat-sub">Finalized play sessions</small>
      </article>

      <article className="history-stat-card is-cancelled">
        <div className="history-stat-top">
          <div className="history-stat-icon"><Ban size={16} /></div>
          <span className="history-stat-tag text-rose">Voided</span>
        </div>
        <span className="history-stat-label">Cancelled</span>
        <strong className="history-stat-val text-rose">{summary.cancelledCount}</strong>
        <small className="history-stat-sub">Released reservations</small>
      </article>
    </section>
  );
}
