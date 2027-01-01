import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Clock,
  CreditCard,
  Gamepad2,
  IndianRupee,
  RefreshCw,
  TrendingUp,
  UtensilsCrossed,
} from 'lucide-react';
import type { HistoryDateRange, HistoryRecord, PosFinancialsReport, PosHistoryDateRange } from '@rd-dashboard/shared';
import { fetchHistoryBundle } from '../../services/api.ts';
import { fetchPosFinancials } from '../../services/posApi.ts';
import { useVerifiedAccountRole } from '../../services/staffRoleService.ts';
import { useDashboardSummary } from '../../hooks/useDashboardSummary.ts';
import { useLiveSessions } from '../../hooks/useLiveSessions.ts';
import { computeBusinessAnalytics, type BusinessAnalyticsMetrics } from '../../utils/analyticsMetrics.ts';
import type { NavItem } from '../layout/Sidebar.tsx';

export type AnalyticsPeriod = 'today' | 'last7days' | 'thismonth';

const PERIOD_OPTIONS: ReadonlyArray<{ id: AnalyticsPeriod; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'thismonth', label: 'This Month' },
];

export interface AnalyticsDashboardCanvasProps {
  readonly period: AnalyticsPeriod;
  readonly onPeriodChange: (period: AnalyticsPeriod) => void;
  readonly metrics: BusinessAnalyticsMetrics;
  readonly activeSessionsCount: number;
  readonly totalSetupsCount: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRefresh?: () => void;
  readonly onNavigate?: (view: NavItem) => void;
}

export function AnalyticsDashboardCanvas({
  period,
  onPeriodChange,
  metrics,
  activeSessionsCount,
  totalSetupsCount,
  loading,
  error,
  onRefresh,
  onNavigate,
}: AnalyticsDashboardCanvasProps) {
  const occupancyPct =
    totalSetupsCount > 0 ? Math.min(100, Math.round((activeSessionsCount / totalSetupsCount) * 100)) : 0;

  const maxDailyRevenue = useMemo(
    () => Math.max(1, ...metrics.dailyTrend.map((d) => d.revenueInr)),
    [metrics.dailyTrend],
  );
  const maxDailySessions = useMemo(
    () => Math.max(1, ...metrics.dailyTrend.map((d) => d.sessionsCount)),
    [metrics.dailyTrend],
  );

  const periodLabel = PERIOD_OPTIONS.find((p) => p.id === period)?.label ?? 'Today';

  return (
    <div className="view-container" data-testid="business-analytics-view">
      {/* Layered Warm Orange Analytics Hero */}
      <section className="rd-hero-card rd-dash-hero" aria-label="Business Analytics Overview">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0, flex: '1 1 280px' }}>
            {onNavigate && (
              <div style={{ marginBottom: '0.65rem' }}>
                <button
                  type="button"
                  className="rd-hero-btn-glass"
                  onClick={() => onNavigate('dashboard')}
                  style={{ minHeight: '36px', padding: '0.35rem 0.85rem', fontSize: '0.78rem' }}
                >
                  <ArrowLeft size={14} />
                  <span>Back to Dashboard</span>
                </button>
              </div>
            )}
            <span className="rd-hero-eyebrow">
              BUSINESS ANALYTICS · {periodLabel.toUpperCase()}
            </span>
            <h1 className="rd-dash-hero-title" style={{ margin: 0, fontSize: 'clamp(1.35rem, 2.5vw, 1.85rem)', fontWeight: 900, letterSpacing: '-0.02em' }}>
              Performance &amp; Revenue Pulse
            </h1>
            <p className="rd-dash-hero-sub" style={{ margin: '0.35rem 0 0', fontSize: '0.88rem', maxWidth: '58ch' }}>
              Live figures calculated directly from finalized POS bills, completed session history, and active setups.
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <div
              role="tablist"
              aria-label="Analytics time period"
              style={{
                display: 'inline-flex',
                padding: '0.24rem',
                borderRadius: '14px',
                background: 'rgba(36, 35, 43, 0.22)',
                border: '1px solid rgba(255, 255, 255, 0.28)',
                gap: '0.22rem',
              }}
            >
              {PERIOD_OPTIONS.map((opt) => {
                const active = period === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onPeriodChange(opt.id)}
                    style={{
                      minHeight: '36px',
                      padding: '0.35rem 0.78rem',
                      borderRadius: '11px',
                      border: 'none',
                      cursor: 'pointer',
                      fontWeight: 800,
                      fontSize: '0.78rem',
                      background: active ? '#FFFFFF' : 'transparent',
                      color: active ? '#A93800' : '#FFFFFF',
                      transition: 'background 150ms ease, color 150ms ease',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {onRefresh && (
              <button
                type="button"
                className="rd-hero-btn-glass"
                onClick={onRefresh}
                disabled={loading}
                aria-label="Refresh analytics"
                style={{ minHeight: '42px', padding: '0.45rem 0.9rem' }}
              >
                <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="apple-error-banner" role="alert" style={{ marginTop: '1rem' }}>
          <span>{error}</span>
        </div>
      )}

      {/* 4 Core KPI Frosted Glass Cards */}
      <section
        aria-label="Key business metrics"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '0.9rem',
          marginTop: '1rem',
        }}
      >
        <article className="kpi-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="kpi-label">Total Revenue</span>
            <span className="kpi-icon-pill" style={{ background: 'rgba(241, 107, 54, 0.14)', color: '#A93800' }}>
              <IndianRupee size={17} />
            </span>
          </div>
          <strong className="kpi-value" style={{ fontVariantNumeric: 'tabular-nums' }}>
            ₹{metrics.totalRevenueInr.toLocaleString('en-IN')}
          </strong>
          <span className="kpi-subtext">
            {metrics.posBillCount > 0 ? `${metrics.posBillCount} POS bills recorded` : 'From finalized bills'}
          </span>
        </article>

        <article className="kpi-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="kpi-label">Sessions Logged</span>
            <span className="kpi-icon-pill" style={{ background: '#DCFCE7', color: '#15803D' }}>
              <Gamepad2 size={17} />
            </span>
          </div>
          <strong className="kpi-value" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {metrics.completedSessions}
          </strong>
          <span className="kpi-subtext">
            {metrics.cancelledSessions > 0
              ? `${metrics.cancelledSessions} cancelled in ${periodLabel.toLowerCase()}`
              : `${metrics.totalSessions} total history records`}
          </span>
        </article>

        <article className="kpi-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="kpi-label">Avg Session Length</span>
            <span className="kpi-icon-pill" style={{ background: '#DEF4FF', color: '#006780' }}>
              <Clock size={17} />
            </span>
          </div>
          <strong className="kpi-value" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {metrics.avgDurationMinutes > 0 ? `${metrics.avgDurationMinutes}m` : '0m'}
          </strong>
          <span className="kpi-subtext">Net active play per completed session</span>
        </article>

        <article className="kpi-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="kpi-label">Live Occupancy</span>
            <span className="kpi-icon-pill" style={{ background: '#FEF3C7', color: '#B45309' }}>
              <Activity size={17} />
            </span>
          </div>
          <strong className="kpi-value" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {occupancyPct}%
          </strong>
          <span className="kpi-subtext">
            {activeSessionsCount} of {totalSetupsCount} setups active right now
          </span>
        </article>
      </section>

      {/* Main Analytics Charts Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
          gap: '1rem',
          marginTop: '1rem',
        }}
      >
        {/* Daily Revenue & Session Trend */}
        <section className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
            <div>
              <span style={{ fontSize: '0.7rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#A93800' }}>
                DAILY ACTIVITY
              </span>
              <h2 style={{ margin: '0.2rem 0 0', fontSize: '1.08rem', fontWeight: 800, color: '#24232B' }}>
                Revenue &amp; Session Trend
              </h2>
            </div>
            <span className="kpi-icon-pill" style={{ background: 'rgba(241, 107, 54, 0.14)', color: '#A93800' }}>
              <TrendingUp size={17} />
            </span>
          </div>

          {metrics.dailyTrend.length === 0 ? (
            <div className="empty-state-box" style={{ padding: '1.35rem' }}>
              <p className="empty-state-description" style={{ margin: 0 }}>
                No finalized bills or completed sessions recorded for {periodLabel.toLowerCase()} yet.
              </p>
            </div>
          ) : (
            <div
              role="img"
              aria-label={`Daily trend across ${metrics.dailyTrend.length} days`}
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${metrics.dailyTrend.length}, minmax(34px, 1fr))`,
                gap: '0.5rem',
                alignItems: 'end',
                minHeight: '185px',
                padding: '0.85rem 0.5rem 0.25rem',
                borderRadius: '16px',
                background: 'rgba(255, 246, 238, 0.72)',
                border: '1px solid rgba(224, 192, 181, 0.65)',
                overflowX: 'auto',
              }}
            >
              {metrics.dailyTrend.map((point) => {
                const useRevenueScale = metrics.totalRevenueInr > 0;
                const pct = useRevenueScale
                  ? Math.max(8, Math.round((point.revenueInr / maxDailyRevenue) * 100))
                  : Math.max(8, Math.round((point.sessionsCount / maxDailySessions) * 100));
                return (
                  <div
                    key={point.date}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '0.35rem',
                      height: '100%',
                      justifyContent: 'flex-end',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        fontFamily: 'var(--font-mono)',
                        color: '#58423A',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {useRevenueScale ? `₹${point.revenueInr}` : `${point.sessionsCount}`}
                    </span>
                    <div
                      style={{
                        width: '100%',
                        maxWidth: '34px',
                        height: `${Math.max(12, Math.round((pct / 100) * 116))}px`,
                        borderRadius: '10px 10px 4px 4px',
                        background: 'linear-gradient(180deg, #F16B36 0%, #FFAA65 100%)',
                        boxShadow: '0 6px 14px rgba(241, 107, 54, 0.24)',
                        transition: 'height 220ms ease',
                      }}
                      title={`${point.label}: ₹${point.revenueInr.toLocaleString('en-IN')} · ${point.sessionsCount} sessions`}
                    />
                    <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#856A5F', whiteSpace: 'nowrap' }}>
                      {point.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Setup vs Food Revenue Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
            <div
              style={{
                padding: '0.7rem 0.85rem',
                borderRadius: '14px',
                background: 'rgba(255, 255, 255, 0.72)',
                border: '1px solid rgba(224, 192, 181, 0.65)',
              }}
            >
              <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#856A5F', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <Gamepad2 size={13} color="#A93800" />
                Setup Play Sales
              </span>
              <strong style={{ display: 'block', marginTop: '0.2rem', fontSize: '1.08rem', fontFamily: 'var(--font-mono)', color: '#24232B' }}>
                ₹{metrics.setupSalesInr.toLocaleString('en-IN')}
              </strong>
            </div>
            <div
              style={{
                padding: '0.7rem 0.85rem',
                borderRadius: '14px',
                background: 'rgba(255, 255, 255, 0.72)',
                border: '1px solid rgba(224, 192, 181, 0.65)',
              }}
            >
              <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#856A5F', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <UtensilsCrossed size={13} color="#15803D" />
                Food &amp; Add-on Sales
              </span>
              <strong style={{ display: 'block', marginTop: '0.2rem', fontSize: '1.08rem', fontFamily: 'var(--font-mono)', color: '#24232B' }}>
                ₹{metrics.foodSalesInr.toLocaleString('en-IN')}
              </strong>
            </div>
          </div>
        </section>

        {/* Payment Method Split (Cash vs UPI) & Setup Category Mix */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <section className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
              <div>
                <span style={{ fontSize: '0.7rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#A93800' }}>
                  SETTLEMENT MIX
                </span>
                <h2 style={{ margin: '0.2rem 0 0', fontSize: '1.08rem', fontWeight: 800, color: '#24232B' }}>
                  Cash vs UPI Collection
                </h2>
              </div>
              <span className="kpi-icon-pill" style={{ background: '#DCFCE7', color: '#15803D' }}>
                <CreditCard size={17} />
              </span>
            </div>

            {metrics.cashTotalInr + metrics.upiTotalInr === 0 ? (
              <div className="empty-state-box" style={{ padding: '1rem' }}>
                <p className="empty-state-description" style={{ margin: 0 }}>
                  No Cash or UPI settlements recorded in {periodLabel.toLowerCase()}.
                </p>
              </div>
            ) : (
              <>
                <div
                  aria-label={`Cash ${metrics.cashPercent}% and UPI ${metrics.upiPercent}%`}
                  style={{
                    height: '14px',
                    width: '100%',
                    borderRadius: '999px',
                    overflow: 'hidden',
                    display: 'flex',
                    background: 'rgba(224, 192, 181, 0.45)',
                  }}
                >
                  <div
                    style={{
                      width: `${metrics.cashPercent}%`,
                      background: 'linear-gradient(90deg, #15803D, #22C55E)',
                      transition: 'width 240ms ease',
                    }}
                  />
                  <div
                    style={{
                      width: `${metrics.upiPercent}%`,
                      background: 'linear-gradient(90deg, #F16B36, #FFAA65)',
                      transition: 'width 240ms ease',
                    }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                  <div
                    style={{
                      padding: '0.7rem 0.85rem',
                      borderRadius: '14px',
                      background: 'rgba(220, 252, 231, 0.55)',
                      border: '1px solid rgba(21, 128, 61, 0.24)',
                    }}
                  >
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#15803D' }}>
                      CASH · {metrics.cashPercent}%
                    </span>
                    <strong style={{ display: 'block', marginTop: '0.2rem', fontSize: '1.12rem', fontFamily: 'var(--font-mono)', color: '#15803D' }}>
                      ₹{metrics.cashTotalInr.toLocaleString('en-IN')}
                    </strong>
                  </div>
                  <div
                    style={{
                      padding: '0.7rem 0.85rem',
                      borderRadius: '14px',
                      background: 'rgba(255, 213, 182, 0.36)',
                      border: '1px solid rgba(241, 107, 54, 0.28)',
                    }}
                  >
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, color: '#A93800' }}>
                      UPI · {metrics.upiPercent}%
                    </span>
                    <strong style={{ display: 'block', marginTop: '0.2rem', fontSize: '1.12rem', fontFamily: 'var(--font-mono)', color: '#A93800' }}>
                      ₹{metrics.upiTotalInr.toLocaleString('en-IN')}
                    </strong>
                  </div>
                </div>
              </>
            )}
          </section>

          <section className="glass-panel" style={{ padding: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
              <div>
                <span style={{ fontSize: '0.7rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#A93800' }}>
                  SETUP UTILIZATION
                </span>
                <h2 style={{ margin: '0.2rem 0 0', fontSize: '1.08rem', fontWeight: 800, color: '#24232B' }}>
                  Setup Category Mix
                </h2>
              </div>
              <span className="kpi-icon-pill" style={{ background: '#DEF4FF', color: '#006780' }}>
                <BarChart3 size={17} />
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {metrics.categoryBreakdown.map((cat) => (
                <div key={cat.key} style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem' }}>
                    <strong style={{ color: '#24232B' }}>{cat.label}</strong>
                    <span style={{ color: '#58423A', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                      {cat.sessionsCount} {cat.sessionsCount === 1 ? 'session' : 'sessions'}
                      {cat.revenueInr > 0 ? ` · ₹${cat.revenueInr.toLocaleString('en-IN')}` : ''} ({cat.sharePercent}%)
                    </span>
                  </div>
                  <div style={{ height: '8px', borderRadius: '999px', background: 'rgba(224, 192, 181, 0.45)', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${Math.max(cat.sharePercent > 0 ? 4 : 0, cat.sharePercent)}%`,
                        height: '100%',
                        borderRadius: '999px',
                        background: 'linear-gradient(90deg, #F16B36, #FFAA65)',
                        transition: 'width 240ms ease',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Quick Navigation Links */}
      {onNavigate && (
        <section
          className="glass-panel"
          style={{
            marginTop: '1rem',
            padding: '0.95rem 1.15rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ fontSize: '0.84rem', color: '#58423A' }}>
            Need invoice-level exports or individual session receipts?
          </span>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary compact" onClick={() => onNavigate('pos-bills')}>
              Open POS Financials
            </button>
            <button type="button" className="btn btn-secondary compact" onClick={() => onNavigate('history')}>
              Open Session History
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

export interface AnalyticsViewProps {
  readonly onNavigate: (view: NavItem) => void;
}

export function AnalyticsView({ onNavigate }: AnalyticsViewProps) {
  const { isAdmin } = useVerifiedAccountRole();
  const [period, setPeriod] = useState<AnalyticsPeriod>('today');
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [financials, setFinancials] = useState<PosFinancialsReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const { summary } = useDashboardSummary();
  const { sessions } = useLiveSessions({ enableClockTick: false });

  const loadAnalytics = useCallback(async () => {
    if (!isAdmin) {
      setRecords([]);
      setFinancials(null);
      setLoading(false);
      setError("You don't have permission to access this page.");
      return;
    }
    setLoading(true);
    setError(null);
    const historyRange: HistoryDateRange = period;
    const posRange: PosHistoryDateRange = period;

    try {
      const [historyRes, financialsRes] = await Promise.allSettled([
        fetchHistoryBundle({ dateRange: historyRange, page: 1, limit: 250 }),
        fetchPosFinancials({ dateRange: posRange }),
      ]);

      if (historyRes.status === 'fulfilled') {
        setRecords(historyRes.value.records || []);
      } else {
        setRecords([]);
      }

      if (financialsRes.status === 'fulfilled') {
        setFinancials(financialsRes.value);
      } else {
        setFinancials(null);
      }

      if (historyRes.status === 'rejected' && financialsRes.status === 'rejected') {
        setError('Unable to load analytics data right now. Tap Refresh to try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [period, isAdmin]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const metrics = useMemo(() => computeBusinessAnalytics(records, financials), [records, financials]);
  const totalSetupsCount = (summary?.availableSetupsCount ?? 0) + sessions.length || 16;

  return (
    <AnalyticsDashboardCanvas
      period={period}
      onPeriodChange={setPeriod}
      metrics={metrics}
      activeSessionsCount={sessions.length}
      totalSetupsCount={totalSetupsCount}
      loading={loading}
      error={error}
      onRefresh={() => void loadAnalytics()}
      onNavigate={onNavigate}
    />
  );
}
