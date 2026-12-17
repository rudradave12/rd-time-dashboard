import React from 'react';

export type GamingPlatformKind =
  | '65_ps5'
  | '50_ps5'
  | '50_ps4'
  | '32_ps4'
  | 'pro_pc'
  | 'regular_pc';

export type GamingIconTone = 'orange' | 'dark' | 'green' | 'amber' | 'red' | 'muted';

export interface GamingPlatformResolveInput {
  readonly stationId?: string | null;
  readonly category?: string | null;
  readonly platform?: string | null;
  readonly name?: string | null;
  readonly setupTypeId?: string | null;
}

/**
 * Authoritatively resolves a station/category/label to its exact RD Game Zone platform visual.
 * Strictly separates 50" PS4 (32-ps4-d / 50-C / 50 C PS4) from 50" PS5 (50-ps5-a / 50-ps5-b / 50-A / 50-B)
 * and Pro PC (pc-01 / pc-02 / Pro-01 / Pro-02) from Regular PC (pc-03..08 / PC-01..06).
 */
export function resolveGamingPlatformKind(input: GamingPlatformResolveInput): GamingPlatformKind {
  const id = String(input.stationId || '').trim().toLowerCase();
  const cat = String(input.category || '').trim().toLowerCase();
  const typeId = String(input.setupTypeId || '').trim().toLowerCase();
  const name = String(input.name || '').trim().toLowerCase();
  const platform = String(input.platform || '').trim().toLowerCase();
  const combined = `${id} ${cat} ${typeId} ${name} ${platform}`;

  // 1. Authoritative explicit category matches (highest priority)
  if (cat === '50_ps4' || typeId === 'tv50_ps4') return '50_ps4';
  if (cat === '65_ps5' || typeId === 'tv65_ps5') return '65_ps5';
  if (cat === '50_ps5' || typeId === 'tv50_ps5') return '50_ps5';
  if (cat === '32_ps4' || typeId === 'tv32_ps4') return '32_ps4';
  if (cat === 'pro_pc' || cat === 'pc_pro' || typeId === 'pc_pro') return 'pro_pc';
  if (cat === 'regular_pc' || cat === 'pc_reg' || typeId === 'pc_reg') return 'regular_pc';

  // 2. Exact station ID overrides
  if (id === '32-ps4-d' || id === '50-c') {
    return '50_ps4';
  }
  if (
    id === '65-ps5-a' ||
    id === '65-ps5-b' ||
    id === '65-a' ||
    id === '65-b' ||
    combined.includes('65')
  ) {
    return '65_ps5';
  }
  if (
    id === '50-ps5-a' ||
    id === '50-ps5-b' ||
    id === '50-a' ||
    id === '50-b'
  ) {
    return '50_ps5';
  }
  if (
    id === 'pc-01' ||
    id === 'pc-02' ||
    id === 'pro-01' ||
    id === 'pro-02' ||
    name.includes('pro pc') ||
    name.startsWith('pro-')
  ) {
    return 'pro_pc';
  }
  if (
    id.startsWith('pc-') ||
    cat === 'pc' ||
    platform === 'pc'
  ) {
    return 'regular_pc';
  }

  // 2. Fuzzy checks (always test 50 + PS4 before 50 + PS5)
  if (combined.includes('50') && combined.includes('ps4')) return '50_ps4';
  if (combined.includes('50') && combined.includes('ps5')) return '50_ps5';
  if (combined.includes('ps5')) return '50_ps5';
  if (combined.includes('ps4') || combined.includes('32')) return '32_ps4';
  if (combined.includes('pc') || combined.includes('computer')) {
    return combined.includes('pro') ? 'pro_pc' : 'regular_pc';
  }

  return '32_ps4';
}

const TONE_PALETTE: Record<
  GamingIconTone,
  { bg: string; primary: string; secondary: string; ink: string; stroke: string }
> = {
  orange: {
    bg: '#FFF1E4',
    primary: '#F16B36',
    secondary: '#FFAA65',
    ink: '#24232B',
    stroke: '#A93800',
  },
  dark: {
    bg: '#201F27',
    primary: '#F16B36',
    secondary: '#FFD5B6',
    ink: '#FFFFFF',
    stroke: '#FFAA65',
  },
  green: {
    bg: '#ECFDF3',
    primary: '#15803D',
    secondary: '#86EFAC',
    ink: '#1E293B',
    stroke: '#14532D',
  },
  amber: {
    bg: '#FEF3C7',
    primary: '#D97706',
    secondary: '#FCD34D',
    ink: '#24232B',
    stroke: '#92400E',
  },
  red: {
    bg: '#FEE2E2',
    primary: '#DC2626',
    secondary: '#FCA5A5',
    ink: '#24232B',
    stroke: '#991B1B',
  },
  muted: {
    bg: '#F4ECE8',
    primary: '#856A5F',
    secondary: '#D8C4BA',
    ink: '#4D3B34',
    stroke: '#6E5950',
  },
};

export interface GamingSetupIconProps {
  readonly kind: GamingPlatformKind;
  readonly variant?: 'badge' | 'glyph';
  readonly tone?: GamingIconTone;
  readonly size?: number;
  readonly className?: string;
}

/**
 * Shared RD Game Zone SVG iconography for all 6 setup tiers.
 * Zero emojis; distinct visual silhouettes for PS4 vs PS5 vs VIP 65" PS5 vs Pro PC vs Regular PC.
 */
export const GamingSetupIcon: React.FC<GamingSetupIconProps> = ({
  kind,
  variant = 'badge',
  tone = 'orange',
  size = variant === 'badge' ? 44 : 18,
  className = '',
}) => {
  const c = TONE_PALETTE[tone];

  if (variant === 'glyph') {
    switch (kind) {
      case '65_ps5':
        // Wide VIP cinema display + PS5 DualSense arc
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <rect x="2.5" y="4" width="19" height="11.5" rx="2.5" stroke="currentColor" strokeWidth="1.9" />
            <path d="M12 7.2L13.4 9.6L12 12L10.6 9.6L12 7.2Z" fill="currentColor" />
            <path d="M8.5 18.2H15.5M6.5 20.5C7.4 18.8 9 18.2 12 18.2C15 18.2 16.6 18.8 17.5 20.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        );
      case '50_ps5':
        // DualSense controller + sleek vertical PS5 tower silhouette
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <path d="M17.8 3.5C19.3 4.8 20 7.2 20 10.2V20H15.8V5.6L17.8 3.5Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            <path d="M3.5 15.8C3.8 13.4 5.1 12 7.2 12H10.5C12.2 12 13.4 13.4 13.7 15.8C13.9 17.5 12.6 18.6 11.4 17.8L9.8 16.7H7.4L5.8 17.8C4.6 18.6 3.3 17.5 3.5 15.8Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
            <circle cx="6.8" cy="14.4" r="0.9" fill="currentColor" />
            <circle cx="10.4" cy="14.4" r="0.9" fill="currentColor" />
          </svg>
        );
      case '50_ps4':
        // Wide 50" screen + angled horizontal PS4 deck
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <rect x="3" y="4" width="18" height="10.5" rx="2.2" stroke="currentColor" strokeWidth="1.9" />
            <path d="M4.5 17.8L6.2 16.2H17.8L19.5 17.8V19.8H4.5V17.8Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
            <path d="M8 18H16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        );
      case '32_ps4':
        // DualShock 4 controller with touchpad
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <path d="M4.2 15.5C4.7 11.4 6.2 8.8 8.4 8.8H15.6C17.8 8.8 19.3 11.4 19.8 15.5C20.1 17.8 18.3 19.2 16.7 18L14.6 16.4H9.4L7.3 18C5.7 19.2 3.9 17.8 4.2 15.5Z" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
            <rect x="10" y="9.8" width="4" height="2.4" rx="0.8" fill="currentColor" />
            <path d="M7.2 12.6H9.2M8.2 11.6V13.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="15.8" cy="12.1" r="0.85" fill="currentColor" />
            <circle cx="16.9" cy="13.5" r="0.85" fill="currentColor" />
          </svg>
        );
      case 'pro_pc':
        // High-refresh monitor + Pro PC tower with power accent
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <rect x="2.5" y="4.5" width="13" height="10.5" rx="2.2" stroke="currentColor" strokeWidth="1.9" />
            <path d="M5.5 11.5L8 9L10 10.6L12.8 7.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M9 15V18.5M6.2 18.5H11.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            <rect x="17.5" y="4.5" width="4.2" height="14" rx="1.4" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="19.6" cy="8.5" r="0.9" fill="currentColor" />
          </svg>
        );
      default:
        // Regular PC monitor + keyboard bar
        return (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
            <rect x="3" y="4.5" width="18" height="12" rx="2.3" stroke="currentColor" strokeWidth="1.9" />
            <path d="M12 16.5V19.5M8 19.5H16" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          </svg>
        );
    }
  }

  // Full rounded RD badge variant
  if (kind === '65_ps5') {
    return (
      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
        <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
        {/* Wide 65" VIP Display */}
        <rect x="7" y="10" width="42" height="22" rx="4.5" fill={c.ink} />
        <rect x="9.5" y="12.5" width="37" height="17" rx="2.5" fill={c.primary} />
        {/* VIP 65" Crown / Diamond graphic */}
        <path d="M28 16L31.5 21L28 26L24.5 21L28 16Z" fill="#FFF6EE" />
        <path d="M14 25.5L20 19.5M42 25.5L36 19.5" stroke="#FFD5B6" strokeWidth="1.8" strokeLinecap="round" opacity="0.8" />
        <rect x="22" y="33.2" width="12" height="2.4" rx="1.2" fill={c.ink} />
        {/* DualSense PS5 Controller */}
        <path
          d="M16.5 38.8C14.3 38.8 12.7 40.6 12.4 42.8C12.1 44.7 13.7 45.9 15.3 45L18.6 43.2H37.4L40.7 45C42.3 45.9 43.9 44.7 43.6 42.8C43.3 40.6 41.7 38.8 39.5 38.8H16.5Z"
          fill={c.ink}
        />
        <rect x="23.5" y="39.8" width="9" height="2.2" rx="1.1" fill="#FFF6EE" opacity="0.9" />
        <circle cx="19" cy="41.4" r="1.3" fill={c.secondary} />
        <circle cx="37" cy="41.4" r="1.3" fill={c.primary} />
      </svg>
    );
  }

  if (kind === '50_ps5') {
    return (
      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
        <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
        {/* 50" Lounge TV */}
        <rect x="8" y="11" width="31" height="21" rx="4" fill={c.ink} />
        <rect x="10.5" y="13.5" width="26" height="16" rx="2.2" fill={c.primary} />
        {/* PS5 Play badge */}
        <circle cx="23.5" cy="21.5" r="4.6" stroke="#FFF6EE" strokeWidth="1.9" />
        <path d="M22.4 19.6L25.9 21.5L22.4 23.4V19.6Z" fill="#FFF6EE" />
        <path d="M17.5 34.5H29.5" stroke={c.ink} strokeWidth="2.4" strokeLinecap="round" />
        {/* Curved Vertical PS5 Console Tower */}
        <path d="M43 11.5C45.3 12.8 46.8 16.2 46.8 20.8V36.5H40.8V14.5L43 11.5Z" fill={c.ink} />
        <rect x="42.7" y="15.2" width="1.8" height="18" rx="0.9" fill="#FFF6EE" />
        <rect x="44.8" y="16.5" width="1" height="15" rx="0.5" fill={c.primary} />
        {/* DualSense Pill */}
        <path
          d="M14.5 39.2C13 39.2 12 40.5 11.8 42C11.6 43.4 12.8 44.3 14 43.7L16.4 42.5H30.6L33 43.7C34.2 44.3 35.4 43.4 35.2 42C35 40.5 34 39.2 32.5 39.2H14.5Z"
          fill={c.stroke}
        />
        <rect x="20" y="40.2" width="7" height="1.6" rx="0.8" fill="#FFF6EE" />
      </svg>
    );
  }

  if (kind === '50_ps4') {
    return (
      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
        <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
        {/* 50" Wide PS4 Display */}
        <rect x="8.5" y="10" width="39" height="21" rx="4" fill={c.ink} />
        <rect x="11" y="12.5" width="34" height="16" rx="2.2" fill={c.primary} />
        {/* DualShock D-pad + Action icons (distinctly PS4) */}
        <path d="M18.5 20.5H24.5M21.5 17.5V23.5" stroke="#FFF6EE" strokeWidth="2.1" strokeLinecap="round" />
        <circle cx="34" cy="18.8" r="1.5" fill="#FFF6EE" />
        <circle cx="37.2" cy="21.8" r="1.5" fill="#FFF6EE" />
        <circle cx="30.8" cy="21.8" r="1.5" fill="#FFD5B6" />
        {/* Angled Horizontal PS4 Dual-Layer Chassis with Orange Lightbar */}
        <path d="M10.5 36.2L13.5 33.8H42.5L45.5 36.2V39.8H10.5V36.2Z" fill={c.ink} />
        <rect x="15" y="36.6" width="26" height="1.6" rx="0.8" fill={c.primary} />
        {/* PS4 DualShock indicator bar */}
        <rect x="19" y="42.2" width="18" height="3.2" rx="1.6" fill={c.stroke} opacity="0.65" />
      </svg>
    );
  }

  if (kind === 'pro_pc') {
    return (
      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
        <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
        {/* High-Refresh Pro Gaming Monitor */}
        <rect x="8" y="12" width="27" height="20" rx="4" fill={c.ink} />
        <rect x="10.5" y="14.5" width="22" height="15" rx="2.2" fill={c.primary} />
        <path d="M13.5 25L18.5 19.5L22.5 23L29 17" stroke="#FFF6EE" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M21.5 32V37.2M15.5 37.2H27.5" stroke={c.ink} strokeWidth="2.4" strokeLinecap="round" />
        {/* Pro Gaming Tower with glowing RD orange fans */}
        <rect x="38" y="12.5" width="10" height="26.5" rx="3" fill={c.ink} />
        <circle cx="43" cy="19.5" r="2.6" fill={c.primary} />
        <circle cx="43" cy="26.5" r="2.6" fill={c.secondary} />
        <rect x="40.5" y="32.5" width="5" height="3.2" rx="1.2" fill="#FFF6EE" opacity="0.8" />
        {/* Mechanical Keyboard bar */}
        <rect x="11" y="40.8" width="22" height="3.4" rx="1.7" fill={c.stroke} opacity="0.6" />
      </svg>
    );
  }

  if (kind === 'regular_pc') {
    return (
      <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
        <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
        {/* Clean Gaming Monitor */}
        <rect x="10" y="12" width="36" height="22" rx="4" fill={c.ink} />
        <rect x="12.5" y="14.5" width="31" height="17" rx="2.2" fill={c.primary} opacity="0.92" />
        <rect x="16.5" y="18.5" width="11" height="2.4" rx="1.2" fill="#FFF6EE" />
        <rect x="16.5" y="23" width="18" height="2.2" rx="1.1" fill="#FFD5B6" opacity="0.85" />
        <path d="M28 34V38.5M21 38.5H35" stroke={c.ink} strokeWidth="2.5" strokeLinecap="round" />
        {/* Keyboard + Mouse */}
        <rect x="13" y="42" width="22" height="3.2" rx="1.6" fill={c.stroke} opacity="0.55" />
        <rect x="38" y="41.2" width="5.5" height="4.8" rx="2.4" fill={c.ink} />
      </svg>
    );
  }

  // 32_ps4 booth
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2" width="52" height="52" rx="16" fill={c.bg} />
      {/* 32" Compact PS4 Monitor */}
      <rect x="12" y="11" width="32" height="20" rx="4" fill={c.ink} />
      <rect x="14.5" y="13.5" width="27" height="15" rx="2" fill={c.primary} />
      <path d="M20.5 21H26.5M23.5 18V24" stroke="#FFF6EE" strokeWidth="2" strokeLinecap="round" />
      <circle cx="33.5" cy="19.5" r="1.4" fill="#FFF6EE" />
      <circle cx="36" cy="22.5" r="1.4" fill="#FFF6EE" />
      {/* Classic PS4 Horizontal Base */}
      <path d="M14.5 35.8L17 33.8H39L41.5 35.8V39H14.5V35.8Z" fill={c.ink} />
      <rect x="19" y="36.2" width="18" height="1.5" rx="0.75" fill={c.primary} />
      <rect x="21" y="41.6" width="14" height="2.8" rx="1.4" fill={c.stroke} opacity="0.55" />
    </svg>
  );
};

/* ============================================================================
   SHARED GAMING UTILITY SVG ICONS (Players, Duration, Activity, Availability)
   ============================================================================ */

export const PlayersCountSvg: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className = '',
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="9" cy="8.5" r="3.2" stroke="currentColor" strokeWidth="1.9" />
    <path d="M3.5 19C3.9 15.8 6.1 14 9 14C11.9 14 14.1 15.8 14.5 19" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <circle cx="16.5" cy="9.5" r="2.4" stroke="currentColor" strokeWidth="1.8" />
    <path d="M15.8 14.4C18 14.7 19.8 16.2 20.3 18.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

export const SessionDurationSvg: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className = '',
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="12" cy="13" r="7.5" stroke="currentColor" strokeWidth="1.9" />
    <path d="M12 9.2V13.2L14.8 14.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M9.5 3.5H14.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);

export const SessionActivitySvg: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className = '',
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M3 12H7L9.8 6.5L14.2 17.5L17 12H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const AvailabilityStatusSvg: React.FC<{ size?: number; className?: string }> = ({
  size = 16,
  className = '',
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.9" />
    <path d="M8.5 12.2L10.9 14.6L15.8 9.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
