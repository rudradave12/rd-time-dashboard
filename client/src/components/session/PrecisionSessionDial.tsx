import React from 'react';
import type { SetupDetailStatusKind } from '../../utils/sessionDetailModel.ts';

export interface PrecisionSessionDialProps {
  /** 0–100 derived strictly from authoritative server-anchored session timing */
  progressPercent: number;
  /** Primary center readout (e.g. "00:25:24", "+04:12", "READY") */
  primaryDisplay: string;
  /** Concise status caption below the primary readout */
  subLabel: string;
  /** Secondary helper caption (e.g. "57% elapsed" or "Up to 2 Players") */
  metaLabel?: string;
  /** Visual semantic state of the setup/session */
  statusKind: SetupDetailStatusKind;
  /** Outer SVG pixel diameter (scales cleanly across mobile, landscape, tablet, desktop) */
  size?: number;
}

const DIAL_NUMERALS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

export const PrecisionSessionDial: React.FC<PrecisionSessionDialProps> = ({
  progressPercent,
  primaryDisplay,
  subLabel,
  metaLabel,
  statusKind,
  size = 276,
}) => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(progressPercent) ? progressPercent : 0));
  const viewBoxSize = 300;
  const cx = 150;
  const cy = 150;

  // Outer progress sweep ring sits cleanly over the 12-numeral band like the locked reference
  const outerRingRadius = 114;
  const outerCircumference = 2 * Math.PI * outerRingRadius;
  const outerDashOffset = outerCircumference * (1 - clamped / 100);

  // Inner luminous white/cream precision ring with radial ticks
  const innerTrackRadius = 90;
  const tickOuterR = 85;
  const majorTickInnerR = 76;
  const minorTickInnerR = 80;

  // Active sweep tip coordinates (clockwise from 12 o'clock)
  const tipAngleRad = ((clamped / 100) * 360 - 90) * (Math.PI / 180);
  const tipX = cx + outerRingRadius * Math.cos(tipAngleRad);
  const tipY = cy + outerRingRadius * Math.sin(tipAngleRad);

  const arcColor =
    statusKind === 'overdue'
      ? '#450A0A'
      : statusKind === 'paused'
        ? '#3B2314'
        : statusKind === 'open'
          ? '#0E2433'
          : statusKind === 'available'
            ? '#14532D'
            : '#14131A';

  const tipAccent =
    statusKind === 'overdue'
      ? '#FCA5A5'
      : statusKind === 'paused'
        ? '#FCD34D'
        : statusKind === 'nearing-end'
          ? '#FDE68A'
          : statusKind === 'open'
            ? '#7DD3FC'
            : statusKind === 'available'
              ? '#86EFAC'
              : '#FFAA65';

  const isRunning =
    statusKind === 'running' ||
    statusKind === 'nearing-end' ||
    statusKind === 'open' ||
    statusKind === 'overdue';

  return (
    <div
      className={`rd-precision-dial status-${statusKind}`}
      style={{ width: size, maxWidth: '100%' }}
      role="img"
      aria-label={`${primaryDisplay}, ${subLabel}${metaLabel ? `, ${metaLabel}` : ''}`}
    >
      <svg
        viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
        className="rd-precision-dial-svg"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="rdDialHalo" cx="50%" cy="40%" r="60%">
            <stop offset="0%" stopColor="rgba(255, 255, 255, 0.24)" />
            <stop offset="68%" stopColor="rgba(255, 224, 198, 0.12)" />
            <stop offset="100%" stopColor="rgba(255, 213, 182, 0.04)" />
          </radialGradient>
          <radialGradient id="rdDialCore" cx="50%" cy="35%" r="65%">
            <stop offset="0%" stopColor="rgba(241, 107, 54, 0.28)" />
            <stop offset="100%" stopColor="rgba(61, 16, 8, 0.34)" />
          </radialGradient>
          <filter id="rdDialShadow" x="-15%" y="-15%" width="130%" height="130%">
            <feDropShadow dx="0" dy="8" stdDeviation="10" floodColor="#2B0A02" floodOpacity="0.26" />
          </filter>
        </defs>

        {/* Outer translucent bezel halo */}
        <circle
          cx={cx}
          cy={cy}
          r={134}
          fill="url(#rdDialHalo)"
          stroke="rgba(255, 246, 238, 0.2)"
          strokeWidth="1.25"
        />

        {/* Subtle outer progress track groove */}
        <circle
          cx={cx}
          cy={cy}
          r={outerRingRadius}
          fill="none"
          stroke="rgba(255, 246, 238, 0.14)"
          strokeWidth="22"
        />

        {/* 12 dial numerals around outer track */}
        {DIAL_NUMERALS.map((num, idx) => {
          const deg = idx * 30 - 90;
          const rad = (deg * Math.PI) / 180;
          const r = 114;
          const x = cx + r * Math.cos(rad);
          const y = cy + r * Math.sin(rad);
          return (
            <text
              key={num}
              x={x}
              y={y}
              textAnchor="middle"
              dominantBaseline="central"
              fill="rgba(255, 246, 238, 0.82)"
              fontSize="10.5"
              fontWeight="700"
              fontFamily="var(--rd-font-mono, monospace)"
            >
              {num}
            </text>
          );
        })}

        {/* Bold dark obsidian progress arc matching locked right reference */}
        {clamped > 0 && (
          <circle
            cx={cx}
            cy={cy}
            r={outerRingRadius}
            fill="none"
            stroke={arcColor}
            strokeWidth="22"
            strokeLinecap="round"
            strokeDasharray={outerCircumference}
            strokeDashoffset={outerDashOffset}
            transform={`rotate(-90 ${cx} ${cy})`}
            className="rd-precision-dial-arc"
            filter="url(#rdDialShadow)"
          />
        )}

        {/* Active sweep indicator dot on the dark progress cap */}
        {clamped > 1 && (
          <g className={isRunning ? 'rd-precision-dial-tip is-live' : 'rd-precision-dial-tip'}>
            <circle cx={tipX} cy={tipY} r="5.5" fill={tipAccent} />
            <circle cx={tipX} cy={tipY} r="2.2" fill="#FFFFFF" />
          </g>
        )}

        {/* Luminous thick cream/white inner ring (iconic visual anchor from reference) */}
        <circle
          cx={cx}
          cy={cy}
          r={innerTrackRadius}
          fill="url(#rdDialCore)"
          stroke="#FFFDFB"
          strokeWidth="13"
          filter="url(#rdDialShadow)"
        />

        {/* 48 precision inner radial ticks */}
        {Array.from({ length: 48 }).map((_, i) => {
          const isMajor = i % 4 === 0;
          const deg = i * 7.5 - 90;
          const rad = (deg * Math.PI) / 180;
          const r1 = isMajor ? majorTickInnerR : minorTickInnerR;
          const r2 = tickOuterR;
          return (
            <line
              key={i}
              x1={cx + r1 * Math.cos(rad)}
              y1={cy + r1 * Math.sin(rad)}
              x2={cx + r2 * Math.cos(rad)}
              y2={cy + r2 * Math.sin(rad)}
              stroke={isMajor ? 'rgba(36, 35, 43, 0.72)' : 'rgba(36, 35, 43, 0.28)'}
              strokeWidth={isMajor ? '2' : '1.15'}
              strokeLinecap="round"
            />
          );
        })}

        {/* Inner subtle rim framing the center readout */}
        <circle
          cx={cx}
          cy={cy}
          r={70}
          fill="none"
          stroke="rgba(255, 255, 255, 0.16)"
          strokeWidth="1"
        />
      </svg>

      {/* Center Tabular Readout */}
      <div className="rd-precision-dial-center">
        <span className="rd-precision-dial-value tabular-nums">{primaryDisplay}</span>
        <span className="rd-precision-dial-sub">{subLabel}</span>
        {metaLabel && <span className="rd-precision-dial-meta tabular-nums">{metaLabel}</span>}
      </div>
    </div>
  );
};
