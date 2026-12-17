import { useState } from 'react';
import type {
  MatrixChartBar,
  MatrixChartModel,
  PaymentSplitSummary,
} from '../../../utils/posFinancialsModel.ts';
import { formatInrAmount } from '../../../utils/posFinancialsModel.ts';

interface PaymentSplitGaugeProps {
  readonly split: PaymentSplitSummary;
}

export function PaymentSplitGauge({ split }: PaymentSplitGaugeProps) {
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const hasCollections = split.totalCashInr + split.totalUpiInr > 0;
  const upiFraction = hasCollections
    ? Math.min(1, Math.max(0, split.upiSharePct / 100))
    : 0;
  const cashFraction = hasCollections
    ? Math.min(1, Math.max(0, split.cashSharePct / 100))
    : 0;

  const upiDash = upiFraction * circumference;
  const cashDash = cashFraction * circumference;

  const dominantLabel = !hasCollections
    ? 'No Pay'
    : split.upiSharePct >= split.cashSharePct
      ? `${split.upiSharePct.toFixed(0)}% UPI`
      : `${split.cashSharePct.toFixed(0)}% Cash`;

  return (
    <div className="rd-posf-gauge-wrap">
      <div className="rd-posf-gauge-ring" role="img" aria-label={`Payment split: ${split.cashSharePct.toFixed(1)}% Cash, ${split.upiSharePct.toFixed(1)}% UPI`}>
        <svg viewBox="0 0 100 100" className="rd-posf-gauge-svg">
          {/* Subtle dotted outer ring echoing Tally fintech dial */}
          <circle
            cx="50"
            cy="50"
            r="46"
            fill="none"
            stroke="#EADFD6"
            strokeWidth="1.5"
            strokeDasharray="2 4.5"
          />
          {/* Track */}
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            stroke="#F4E9DF"
            strokeWidth="8.5"
          />
          {hasCollections && (
            <>
              {/* UPI Arc (RD Primary Orange) */}
              <circle
                cx="50"
                cy="50"
                r={radius}
                fill="none"
                stroke="#F16B36"
                strokeWidth="8.5"
                strokeLinecap="round"
                strokeDasharray={`${upiDash} ${circumference}`}
                transform="rotate(-90 50 50)"
              />
              {/* Cash Arc (Reconciled Emerald Green) */}
              {cashDash > 0 && (
                <circle
                  cx="50"
                  cy="50"
                  r={radius}
                  fill="none"
                  stroke="#15803D"
                  strokeWidth="8.5"
                  strokeLinecap="round"
                  strokeDasharray={`${cashDash} ${circumference}`}
                  strokeDashoffset={-upiDash}
                  transform="rotate(-90 50 50)"
                />
              )}
            </>
          )}
        </svg>
        <div className="rd-posf-gauge-center">
          <strong className="tabular-nums">{dominantLabel}</strong>
          <span>{split.totalSettledBillCount} bills</span>
        </div>
      </div>

      <div className="rd-posf-gauge-legend">
        <div className="rd-posf-legend-row">
          <span className="rd-posf-legend-dot is-cash" aria-hidden="true" />
          <span className="rd-posf-legend-name">Cash Collected</span>
          <strong className="rd-posf-legend-val tabular-nums">
            {formatInrAmount(split.totalCashInr)}
          </strong>
          <span className="rd-posf-legend-pct tabular-nums">
            {split.cashSharePct.toFixed(1)}%
          </span>
        </div>

        <div className="rd-posf-legend-row">
          <span className="rd-posf-legend-dot is-upi" aria-hidden="true" />
          <span className="rd-posf-legend-name">UPI Collected</span>
          <strong className="rd-posf-legend-val tabular-nums">
            {formatInrAmount(split.totalUpiInr)}
          </strong>
          <span className="rd-posf-legend-pct tabular-nums">
            {split.upiSharePct.toFixed(1)}%
          </span>
        </div>

        {/* Proportional horizontal split bar */}
        <div className="rd-posf-split-bar" aria-hidden="true">
          <div
            className="rd-posf-split-bar-cash"
            style={{ width: `${Math.min(100, Math.max(0, split.cashSharePct))}%` }}
          />
          <div
            className="rd-posf-split-bar-upi"
            style={{ width: `${Math.min(100, Math.max(0, split.upiSharePct))}%` }}
          />
        </div>
      </div>
    </div>
  );
}

interface TallyMatrixBarChartProps {
  readonly model: MatrixChartModel;
  readonly onSelectBar?: (bar: MatrixChartBar) => void;
}

const MATRIX_ROWS = 9;
const MATRIX_COLS = 3;

export function TallyMatrixBarChart({ model, onSelectBar }: TallyMatrixBarChartProps) {
  const defaultBar = model.bars.find((b) => b.isPeak) ?? model.bars[0];
  const [activeBarId, setActiveBarId] = useState<string>(defaultBar?.id ?? '');

  const activeBar =
    model.bars.find((b) => b.id === activeBarId) ?? defaultBar ?? model.bars[0];

  const peakBar = model.bars.find((b) => b.isPeak) ?? activeBar;
  const totalShownInr = model.bars.reduce((sum, bar) => sum + bar.valueInr, 0);
  const averageShownInr =
    model.bars.length > 0 ? Math.round(totalShownInr / model.bars.length) : 0;

  return (
    <div className="rd-posf-matrix-card">
      <div className="rd-posf-matrix-head">
        <div>
          <h3>{model.title}</h3>
          <p>{model.subtitle}</p>
        </div>
        {activeBar && (
          <div className="rd-posf-matrix-callout" aria-live="polite">
            <span className="rd-posf-matrix-callout-label">{activeBar.fullLabel}</span>
            <strong className="tabular-nums">{formatInrAmount(activeBar.valueInr)}</strong>
            <span className="rd-posf-matrix-callout-sub">{activeBar.secondaryLabel}</span>
          </div>
        )}
      </div>

      <div
        className="rd-posf-matrix-grid"
        role="list"
        aria-label={model.title}
        style={{
          gridTemplateColumns: `repeat(${model.bars.length}, minmax(0, 1fr))`,
        }}
      >
        {model.bars.map((bar) => {
          const filledRows = bar.valueInr > 0
            ? Math.max(1, Math.round(bar.ratio * MATRIX_ROWS))
            : 0;
          const isSelected = activeBar?.id === bar.id;
          const highlightOrange = isSelected || (!activeBarId && bar.isPeak);

          return (
            <button
              key={bar.id}
              type="button"
              role="listitem"
              className={`rd-posf-matrix-col ${isSelected ? 'is-selected' : ''}`}
              onClick={() => {
                setActiveBarId(bar.id);
                onSelectBar?.(bar);
              }}
              aria-label={`${bar.fullLabel}: ${formatInrAmount(bar.valueInr)} (${bar.secondaryLabel})`}
            >
              <div className="rd-posf-matrix-dots" aria-hidden="true">
                {Array.from({ length: MATRIX_ROWS }).map((_, rowIdx) => {
                  // Row 0 is top, Row MATRIX_ROWS-1 is bottom
                  const rowFromBottom = MATRIX_ROWS - 1 - rowIdx;
                  const isFilled = rowFromBottom < filledRows;
                  return (
                    <div key={rowIdx} className="rd-posf-matrix-dot-row">
                      {Array.from({ length: MATRIX_COLS }).map((__, colIdx) => (
                        <span
                          key={colIdx}
                          className={`rd-posf-matrix-dot ${
                            isFilled
                              ? highlightOrange
                                ? 'is-orange'
                                : 'is-charcoal'
                              : 'is-empty'
                          }`}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
              <span className={`rd-posf-matrix-xlabel ${isSelected ? 'is-selected' : ''}`}>
                {bar.label}
              </span>
            </button>
          );
        })}
      </div>

      {model.bars.length > 0 && (
        <div className="rd-posf-matrix-footer">
          <div className="rd-posf-matrix-stat">
            <span>{model.mode === 'daily' ? 'Peak Day' : 'Top Stream'}</span>
            <strong className="is-accent">{peakBar?.label ?? '—'}</strong>
          </div>
          <div className="rd-posf-matrix-stat">
            <span>{model.mode === 'daily' ? 'Peak Sales' : 'Top Sales'}</span>
            <strong className="tabular-nums">{formatInrAmount(peakBar?.valueInr ?? 0)}</strong>
          </div>
          <div className="rd-posf-matrix-stat">
            <span>{model.mode === 'daily' ? 'Avg / Day' : 'Avg / Stream'}</span>
            <strong className="tabular-nums">{formatInrAmount(averageShownInr)}</strong>
          </div>
        </div>
      )}
    </div>
  );
}
