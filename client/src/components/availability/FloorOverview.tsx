import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { LiveAvailabilityFloorSummary } from '../../utils/liveAvailabilityTicketModel.ts';

interface FloorOverviewProps {
  summary: LiveAvailabilityFloorSummary;
  refreshing: boolean;
  onRefresh: () => void;
}

export const FloorOverview: React.FC<FloorOverviewProps> = ({
  summary,
  refreshing,
  onRefresh,
}) => {
  const total = Math.max(1, summary.total);
  const activePct = (summary.active / total) * 100;
  const reservedPct = (summary.reserved / total) * 100;
  const availablePct = (summary.available / total) * 100;
  const maintPct = (summary.maintenance / total) * 100;

  return (
    <>
      {/* Compact utility row (avoids duplicating MainLayout's global Live Availability heading) */}
      <div className="rd-stitch-subhead">
        <div className="rd-stitch-subhead-kicker">
          <span>RD GAME ZONE</span>
          <span aria-hidden="true">/</span>
          <span style={{ fontFamily: 'var(--st-font-mono)' }}>RD TIME</span>
        </div>

        <div className="rd-stitch-subhead-actions">
          {!summary.isClosed && (
            <span className="rd-stitch-live-badge">
              <span className="rd-stitch-live-badge-dot" aria-hidden="true" />
              <span>LIVE FLOOR</span>
            </span>
          )}
          <button
            type="button"
            className="rd-stitch-refresh-btn"
            onClick={onRefresh}
            disabled={refreshing}
            title="Refresh live floor status"
            aria-label="Refresh live floor status"
            data-testid="la-refresh-btn"
          >
            <RefreshCw size={14} className={refreshing ? 'is-spinning' : ''} aria-hidden="true" />
            <span>{refreshing ? 'Syncing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Stitch Glossy Floor Overview Shell + Dark Occupancy Indicator */}
      <section
        aria-label="Floor Overview"
        className="rd-glossy-overview"
        data-testid="la-floor-summary"
      >
        <div className="rd-stitch-overview-head">
          <div>
            <div className="rd-stitch-overview-kicker">
              <span
                className={`rd-stitch-overview-dot ${summary.isClosed ? 'is-closed' : 'live-dot'}`}
                aria-hidden="true"
              />
              <h2 className="rd-stitch-overview-title">Floor Overview</h2>
            </div>
            <p className="rd-stitch-overview-sub tabular-nums">
              {summary.isClosed
                ? `${summary.total} physical gaming stations · Closed`
                : `${summary.total} physical gaming stations`}
            </p>
          </div>

          <div className="widget-dark-shell widget-dot-matrix widget-glow-active rd-stitch-occ-widget">
            <div className="rd-stitch-occ-inner">
              <span className="rd-stitch-occ-value tabular-nums">
                {summary.isClosed ? 'CLOSED' : `${summary.occupancyPct}%`}
              </span>
              <span className="rd-stitch-occ-label">
                {summary.isClosed ? 'Opens 10 AM' : 'Occupancy'}
              </span>
            </div>
          </div>
        </div>

        {/* Luminous 4-Segment Glossy Occupancy Progress Bar */}
        <div
          className="rd-stitch-occ-track"
          role="img"
          aria-label={
            summary.isClosed
              ? 'Lounge currently closed'
              : `Floor occupancy: ${summary.active} active, ${summary.reserved} reserved, ${summary.available} available, ${summary.maintenance} maintenance`
          }
        >
          {summary.isClosed ? (
            <div
              className="rd-glossy-seg rd-stitch-seg-closed"
              style={{ width: '100%' }}
              title="Lounge closed"
            />
          ) : (
            <>
              {summary.active > 0 && (
                <div
                  className="rd-glossy-seg glow-bar-active"
                  style={{ width: `${activePct}%` }}
                  title={`Active: ${summary.active}`}
                />
              )}
              {summary.reserved > 0 && (
                <div
                  className="rd-glossy-seg rd-stitch-seg-reserved"
                  style={{ width: `${reservedPct}%` }}
                  title={`Reserved: ${summary.reserved}`}
                />
              )}
              {summary.available > 0 && (
                <div
                  className="rd-glossy-seg glow-bar-available"
                  style={{ width: `${availablePct}%` }}
                  title={`Available: ${summary.available}`}
                />
              )}
              {summary.maintenance > 0 && (
                <div
                  className="rd-glossy-seg rd-stitch-seg-maint"
                  style={{ width: `${maintPct}%` }}
                  title={`Maintenance: ${summary.maintenance}`}
                />
              )}
            </>
          )}
        </div>

        {/* 5 Glossy Summary Micro-Cards */}
        <div className="rd-stitch-tile-grid">
          <div className="rd-glossy-tile rd-stitch-tile-total">
            <span className="rd-stitch-tile-dot" aria-hidden="true" />
            <span className="rd-stitch-tile-num tabular-nums">{summary.total}</span>
            <span className="rd-stitch-tile-lbl">Total</span>
          </div>
          <div className="rd-glossy-tile rd-stitch-tile-open">
            <span className="rd-stitch-tile-dot" aria-hidden="true" />
            <span className="rd-stitch-tile-num tabular-nums">{summary.available}</span>
            <span className="rd-stitch-tile-lbl">Open</span>
          </div>
          <div className="rd-glossy-tile rd-stitch-tile-active">
            <span className="rd-stitch-tile-dot" aria-hidden="true" />
            <span className="rd-stitch-tile-num tabular-nums">{summary.active}</span>
            <span className="rd-stitch-tile-lbl">Active</span>
          </div>
          <div className="rd-glossy-tile rd-stitch-tile-hold">
            <span className="rd-stitch-tile-dot" aria-hidden="true" />
            <span className="rd-stitch-tile-num tabular-nums">{summary.reserved}</span>
            <span className="rd-stitch-tile-lbl">Hold</span>
          </div>
          <div className="rd-glossy-tile rd-stitch-tile-maint">
            <span className="rd-stitch-tile-dot" aria-hidden="true" />
            <span className="rd-stitch-tile-num tabular-nums">{summary.maintenance}</span>
            <span className="rd-stitch-tile-lbl">Maint</span>
          </div>
        </div>
      </section>
    </>
  );
};
