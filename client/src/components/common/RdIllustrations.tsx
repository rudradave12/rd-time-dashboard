import React from 'react';
import {
  GamingSetupIcon,
  resolveGamingPlatformKind,
  type GamingPlatformKind,
} from '../gaming/GamingPlatformIcons.tsx';

export type StationVisualKind = '65_ps5' | '50_ps5' | '50_ps4' | '32_ps4' | 'pro_pc' | 'pc' | 'generic';

export function resolveStationVisualKind(categoryOrPlatform?: string): StationVisualKind {
  const kind = resolveGamingPlatformKind({
    stationId: categoryOrPlatform,
    category: categoryOrPlatform,
    name: categoryOrPlatform,
    platform: categoryOrPlatform,
  });
  if (kind === 'regular_pc') return 'pc';
  return kind;
}

interface StationIllustrationProps {
  kind: StationVisualKind;
  accent?: 'orange' | 'green' | 'amber' | 'red' | 'muted';
  size?: number;
}

export const StationIllustration: React.FC<StationIllustrationProps> = ({
  kind,
  accent = 'orange',
  size = 48,
}) => {
  const mappedKind: GamingPlatformKind =
    kind === 'pc'
      ? 'regular_pc'
      : kind === 'generic'
        ? '32_ps4'
        : kind;

  return (
    <GamingSetupIcon
      kind={mappedKind}
      variant="badge"
      tone={accent}
      size={size}
    />
  );
};

interface CircularProgressRingProps {
  percent: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
  centerTop?: string;
  centerBottom?: string;
  dark?: boolean;
}

export const CircularProgressRing: React.FC<CircularProgressRingProps> = ({
  percent,
  size = 76,
  strokeWidth = 6,
  color = '#F16B36',
  trackColor = 'rgba(224, 192, 181, 0.42)',
  centerTop,
  centerBottom,
  dark = false,
}) => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div
      className="rd-ring-wrap"
      style={{ width: size, height: size, position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 0.35s cubic-bezier(0.16, 1, 0.3, 1), stroke 0.2s ease' }}
        />
      </svg>
      {(centerTop || centerBottom) && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '4px',
            lineHeight: 1.1,
          }}
        >
          {centerTop && (
            <span
              className="tabular-nums"
              style={{
                fontFamily: 'var(--rd-font-mono)',
                fontSize: size >= 88 ? '0.92rem' : '0.78rem',
                fontWeight: 800,
                color: dark ? '#FFFFFF' : '#24232B',
              }}
            >
              {centerTop}
            </span>
          )}
          {centerBottom && (
            <span
              style={{
                fontSize: '0.58rem',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                color: dark ? 'rgba(255,246,238,0.68)' : '#7B6359',
                marginTop: '2px',
              }}
            >
              {centerBottom}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

interface FoodCategoryIllustrationProps {
  categoryName?: string;
  itemName?: string;
  isAddOn?: boolean;
  size?: number;
}

export const FoodCategoryIllustration: React.FC<FoodCategoryIllustrationProps> = ({
  categoryName = '',
  itemName = '',
  isAddOn = false,
  size = 44,
}) => {
  const hay = `${categoryName} ${itemName}`.toLowerCase();

  if (isAddOn || hay.includes('add') || hay.includes('cheese') || hay.includes('butter') || hay.includes('dip')) {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="44" height="44" rx="14" fill="#FEF3C7" />
        <circle cx="24" cy="24" r="11" fill="#F16B36" opacity="0.2" />
        <path d="M16 26C16 21.5 19.6 18 24 18C28.4 18 32 21.5 32 26V29C32 30.6 30.6 32 29 32H19C17.4 32 16 30.6 16 29V26Z" fill="#F16B36" />
        <path d="M24 13V17M19 15L21 17.5M29 15L27 17.5" stroke="#B45309" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }

  if (hay.includes('drink') || hay.includes('bev') || hay.includes('coffee') || hay.includes('shake') || hay.includes('tea') || hay.includes('cola') || hay.includes('water') || hay.includes('soda')) {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="44" height="44" rx="14" fill="#DEF4FF" />
        <path d="M16 17H32L29.5 36C29.3 37.2 28.3 38 27.1 38H20.9C19.7 38 18.7 37.2 18.5 36L16 17Z" fill="#006780" />
        <path d="M18 22H30L28.7 32H19.3L18 22Z" fill="#FFF6EE" opacity="0.28" />
        <path d="M26 17L29 10H33" stroke="#F16B36" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="14.5" y="15" width="19" height="3.2" rx="1.6" fill="#24232B" />
      </svg>
    );
  }

  if (hay.includes('maggi') || hay.includes('noodle') || hay.includes('pasta') || hay.includes('bowl')) {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="44" height="44" rx="14" fill="#FFD5B6" />
        <path d="M11 24H37C37 31.2 31.2 37 24 37C16.8 37 11 31.2 11 24Z" fill="#A93800" />
        <path d="M15 21C17 18.5 20 18.5 22 21C24 23.5 27 23.5 29 21C31 18.5 33 18.5 34 20" stroke="#F16B36" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M19 14L33 17M21 11L35 14" stroke="#24232B" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  if (hay.includes('sandwich') || hay.includes('burger') || hay.includes('toast') || hay.includes('pizza') || hay.includes('puff') || hay.includes('roll')) {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="44" height="44" rx="14" fill="#FFE6D3" />
        <path d="M12 22C12 16.5 17.4 13 24 13C30.6 13 36 16.5 36 22H12Z" fill="#F16B36" />
        <rect x="11" y="24" width="26" height="3.5" rx="1.75" fill="#15803D" />
        <rect x="12" y="29" width="24" height="5" rx="2.5" fill="#A93800" />
        <circle cx="20" cy="17.5" r="1.2" fill="#FFF6EE" />
        <circle cx="25" cy="16.5" r="1.2" fill="#FFF6EE" />
        <circle cx="29" cy="18.5" r="1.2" fill="#FFF6EE" />
      </svg>
    );
  }

  // Default snacks/fries
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="44" height="44" rx="14" fill="#FFD5B6" />
      <rect x="16" y="12" width="3.5" height="14" rx="1.75" fill="#F16B36" />
      <rect x="22" y="10" width="3.5" height="16" rx="1.75" fill="#D94E18" />
      <rect x="28" y="13" width="3.5" height="13" rx="1.75" fill="#F16B36" />
      <path d="M14 22H34L31.5 36C31.2 37.2 30.2 38 29 38H19C17.8 38 16.8 37.2 16.5 36L14 22Z" fill="#24232B" />
      <circle cx="24" cy="30" r="3.2" fill="#FFAA65" />
    </svg>
  );
};

interface EmptyStateIllustrationProps {
  variant: 'sessions' | 'bookings' | 'food' | 'history' | 'printer';
}

export const EmptyStateIllustration: React.FC<EmptyStateIllustrationProps> = ({ variant }) => {
  if (variant === 'bookings') {
    return (
      <svg width="88" height="72" viewBox="0 0 88 72" fill="none" aria-hidden="true">
        <rect x="10" y="14" width="68" height="48" rx="14" fill="#FFFBF7" stroke="#E0C0B5" strokeWidth="2" />
        <path d="M10 26H78" stroke="#E0C0B5" strokeWidth="2" />
        <rect x="24" y="8" width="6" height="12" rx="3" fill="#F16B36" />
        <rect x="58" y="8" width="6" height="12" rx="3" fill="#F16B36" />
        <rect x="22" y="34" width="18" height="8" rx="4" fill="#FFD5B6" />
        <rect x="46" y="34" width="20" height="8" rx="4" fill="#F3E5DC" />
        <rect x="22" y="47" width="30" height="7" rx="3.5" fill="#F3E5DC" />
        <circle cx="63" cy="50" r="9" fill="#DCFCE7" stroke="#15803D" strokeWidth="2" />
        <path d="M59.5 50L62 52.5L66.8 47.5" stroke="#15803D" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (variant === 'food') {
    return (
      <svg width="88" height="72" viewBox="0 0 88 72" fill="none" aria-hidden="true">
        <ellipse cx="44" cy="54" rx="28" ry="6" fill="#FFD5B6" opacity="0.65" />
        <path d="M22 46C22 33.8 31.8 24 44 24C56.2 24 66 33.8 66 46H22Z" fill="#FFFBF7" stroke="#F16B36" strokeWidth="2.2" />
        <circle cx="44" cy="19" r="4" fill="#F16B36" />
        <rect x="18" y="46" width="52" height="5" rx="2.5" fill="#24232B" />
      </svg>
    );
  }

  if (variant === 'printer') {
    return (
      <svg width="88" height="72" viewBox="0 0 88 72" fill="none" aria-hidden="true">
        <rect x="26" y="8" width="36" height="16" rx="4" fill="#FFFBF7" stroke="#E0C0B5" strokeWidth="2" />
        <rect x="14" y="22" width="60" height="28" rx="10" fill="#24232B" />
        <circle cx="62" cy="31" r="3" fill="#22C55E" />
        <rect x="24" y="39" width="40" height="25" rx="3" fill="#FFFBF7" stroke="#E0C0B5" strokeWidth="2" />
        <path d="M31 46H57M31 52H52M31 58H46" stroke="#F16B36" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }

  // Default: sessions / floor ready
  return (
    <svg width="92" height="72" viewBox="0 0 92 72" fill="none" aria-hidden="true">
      <rect x="12" y="10" width="68" height="40" rx="12" fill="#FFFBF7" stroke="#E0C0B5" strokeWidth="2" />
      <rect x="18" y="16" width="56" height="28" rx="7" fill="url(#rdEmptyGrad)" />
      <circle cx="46" cy="30" r="9" fill="rgba(255,255,255,0.22)" />
      <path d="M43.5 26.2L50.5 30L43.5 33.8V26.2Z" fill="#FFFFFF" />
      <path d="M35 58H57M46 50V58" stroke="#24232B" strokeWidth="3" strokeLinecap="round" />
      <defs>
        <linearGradient id="rdEmptyGrad" x1="18" y1="16" x2="74" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F16B36" />
          <stop offset="1" stopColor="#FFAA65" />
        </linearGradient>
      </defs>
    </svg>
  );
};
