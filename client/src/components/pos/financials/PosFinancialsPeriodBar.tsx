import { Calendar, RefreshCw } from 'lucide-react';
import type { PosFinancialsFilter, PosFinancialsReport } from '@rd-dashboard/shared';
import {
  formatIstDateRangeLabel,
  formatIstReportDate,
  getIstTodayIso,
} from '../../../utils/posReportExporter.ts';
import {
  hasInvertedCustomDateRange,
  POS_FINANCIAL_PERIOD_OPTIONS,
} from '../../../utils/posFinancialsModel.ts';

export interface PosFinancialsPeriodBarProps {
  readonly financials: PosFinancialsReport | null;
  readonly filter: PosFinancialsFilter;
  readonly loading: boolean;
  readonly onChangeFilter: (next: PosFinancialsFilter) => void;
  readonly onRefresh: () => void;
}

export function resolvePeriodSummaryText(
  financials: PosFinancialsReport | null,
  filter: PosFinancialsFilter,
): string {
  if (financials) {
    return formatIstDateRangeLabel(financials);
  }
  if (filter.dateRange === 'custom') {
    if (filter.startDate && filter.endDate) {
      return filter.startDate === filter.endDate
        ? formatIstReportDate(filter.startDate)
        : `${formatIstReportDate(filter.startDate)} to ${formatIstReportDate(filter.endDate)}`;
    }
    return 'Select Custom Dates';
  }
  return formatIstReportDate(getIstTodayIso());
}

export function PosFinancialsPeriodBar({
  financials,
  filter,
  loading,
  onChangeFilter,
  onRefresh,
}: PosFinancialsPeriodBarProps) {
  const activeRange = filter.dateRange ?? 'today';
  const hasInverted = hasInvertedCustomDateRange(filter);
  const periodLabel = resolvePeriodSummaryText(financials, filter);

  return (
    <section className="rd-posf-period-bar" aria-label="Reporting period controls">
      <div className="rd-posf-period-top">
        <div className="rd-posf-period-meta">
          <Calendar size={15} strokeWidth={2.2} aria-hidden="true" />
          <span className="rd-posf-period-dates">{periodLabel}</span>
          <span className="rd-posf-period-sep" aria-hidden="true">·</span>
          <span className="rd-posf-period-tz">IST (Asia/Kolkata)</span>
        </div>

        <button
          type="button"
          className="rd-posf-refresh-btn"
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw size={14} className={loading ? 'rd-posf-spin' : undefined} />
          <span>{loading ? 'Refreshing…' : 'Refresh Financials'}</span>
        </button>
      </div>

      <div className="rd-posf-period-tabs" role="group" aria-label="Select reporting period">
        {POS_FINANCIAL_PERIOD_OPTIONS.map((option) => {
          const isActive = activeRange === option.id;
          return (
            <button
              key={option.id}
              type="button"
              className={`rd-posf-period-tab ${isActive ? 'is-active' : ''}`}
              aria-pressed={isActive}
              onClick={() =>
                onChangeFilter({
                  dateRange: option.id,
                  businessDate: undefined,
                  startDate:
                    option.id === 'custom'
                      ? (filter.startDate ?? getIstTodayIso())
                      : undefined,
                  endDate:
                    option.id === 'custom'
                      ? (filter.endDate ?? getIstTodayIso())
                      : undefined,
                })
              }
            >
              {option.label}
            </button>
          );
        })}
      </div>

      {activeRange === 'custom' && (
        <div className="rd-posf-custom-dates">
          <label className="rd-posf-date-field">
            <span>From</span>
            <input
              type="date"
              value={filter.startDate ?? ''}
              max={filter.endDate ?? undefined}
              onChange={(e) =>
                onChangeFilter({
                  ...filter,
                  dateRange: 'custom',
                  startDate: e.target.value || undefined,
                })
              }
            />
          </label>
          <label className="rd-posf-date-field">
            <span>To</span>
            <input
              type="date"
              value={filter.endDate ?? ''}
              min={filter.startDate ?? undefined}
              onChange={(e) =>
                onChangeFilter({
                  ...filter,
                  dateRange: 'custom',
                  endDate: e.target.value || undefined,
                })
              }
            />
          </label>
          {hasInverted && (
            <p className="rd-posf-date-error" role="alert">
              Start date cannot be after end date.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
