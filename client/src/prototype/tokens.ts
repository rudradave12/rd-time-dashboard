/**
 * RD Time — Orange Glassmorphism Design System Tokens
 * Authoritative TypeScript mirror of `rd_time_design_system.md`.
 * Strictly isolated from production services and legacy CSS.
 */

export const RD_COLORS = {
  brandOrange: '#F16B36',
  warmOrange: '#FFAA65',
  apricot: '#FFD5B6',
  success: '#15803D',
  onSuccess: '#FFFFFF',
  successContainer: '#DCFCE7',
  onSuccessContainer: '#14532D',
  warning: '#B45309',
  onWarning: '#FFFFFF',
  warningContainer: '#FEF3C7',
  onWarningContainer: '#78350F',
  light: {
    primary: '#A93800',
    onPrimary: '#FFFFFF',
    primaryContainer: '#F16B36',
    onPrimaryContainer: '#24232B',
    secondary: '#8D4D36',
    onSecondary: '#FFFFFF',
    secondaryContainer: '#FFD5B6',
    onSecondaryContainer: '#24232B',
    tertiary: '#006780',
    onTertiary: '#FFFFFF',
    tertiaryContainer: '#DEF4FF',
    onTertiaryContainer: '#00313F',
    error: '#BA1A1A',
    onError: '#FFFFFF',
    errorContainer: '#FFDAD6',
    onErrorContainer: '#93000A',
    background: '#FFF6EE',
    onBackground: '#24232B',
    surface: '#FFF6EE',
    surfaceDim: '#F5DED6',
    surfaceBright: '#FFFFFF',
    surfaceContainerLowest: '#FFFFFF',
    surfaceContainerLow: '#FFF1EC',
    surfaceContainer: '#FFE9E3',
    surfaceContainerHigh: '#FBE3DC',
    surfaceContainerHighest: '#F5DED6',
    onSurface: '#24232B',
    surfaceVariant: '#FDDBD0',
    onSurfaceVariant: '#58423A',
    outline: '#8C7168',
    outlineVariant: '#E0C0B5',
    inverseSurface: '#24232B',
    inverseOnSurface: '#FFF6EE',
    inversePrimary: '#FFAA65',
  },
  glass: {
    cardBg: 'rgba(255, 255, 255, 0.75)',
    cardBgStrong: 'rgba(255, 255, 255, 0.86)',
    cardBorder: 'rgba(255, 255, 255, 0.72)',
    apricotBorder: 'rgba(255, 213, 182, 0.75)',
    darkSheetBg: '#24232B',
    darkRowBg: 'rgba(255, 246, 238, 0.08)',
    darkRowBorder: 'rgba(255, 213, 182, 0.14)',
    navDockBg: 'rgba(255, 255, 255, 0.82)',
    ambientShadow: '0 10px 30px -8px rgba(241, 107, 54, 0.12)',
    elevatedShadow: '0 18px 40px -12px rgba(241, 107, 54, 0.18)',
  },
} as const;

export const RD_TYPOGRAPHY = {
  families: {
    display: '"Mulish", ui-sans-serif, system-ui, sans-serif',
    body: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif',
    mono: '"Source Code Pro", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  scale: {
    'display-lg': { fontFamily: 'Mulish', fontSize: 36, fontWeight: 800, lineHeight: 42, letterSpacing: -0.5 },
    'display-lg-mobile': { fontFamily: 'Mulish', fontSize: 28, fontWeight: 800, lineHeight: 34, letterSpacing: -0.4 },
    'headline-lg': { fontFamily: 'Mulish', fontSize: 28, fontWeight: 700, lineHeight: 34, letterSpacing: -0.3 },
    'headline-lg-mobile': { fontFamily: 'Mulish', fontSize: 22, fontWeight: 700, lineHeight: 28, letterSpacing: -0.2 },
    'headline-md': { fontFamily: 'Mulish', fontSize: 20, fontWeight: 700, lineHeight: 26, letterSpacing: -0.1 },
    'title-lg': { fontFamily: 'Mulish', fontSize: 18, fontWeight: 700, lineHeight: 24, letterSpacing: 0 },
    'title-md': { fontFamily: 'Instrument Sans', fontSize: 16, fontWeight: 600, lineHeight: 22, letterSpacing: 0 },
    'body-md': { fontFamily: 'Instrument Sans', fontSize: 14, fontWeight: 400, lineHeight: 20, letterSpacing: 0 },
    'body-sm': { fontFamily: 'Instrument Sans', fontSize: 12, fontWeight: 400, lineHeight: 16, letterSpacing: 0.1 },
    'label-lg': { fontFamily: 'Instrument Sans', fontSize: 14, fontWeight: 600, lineHeight: 18, letterSpacing: 0 },
    'label-sm': { fontFamily: 'Instrument Sans', fontSize: 12, fontWeight: 600, lineHeight: 16, letterSpacing: 0.2 },
    'mono-md': { fontFamily: 'Source Code Pro', fontSize: 13, fontWeight: 600, lineHeight: 18, letterSpacing: 0 },
  },
} as const;

export const RD_SPACING = {
  gutterXs: 4,
  gutterSm: 8,
  gutterMd: 12,
  gutterLg: 16,
  gutterXl: 24,
  section: 24,
  pageMargin: 16,
  navClearance: 96,
} as const;

export const RD_RADII = {
  sm: 8,
  default: 14,
  md: 18,
  lg: 24,
  xl: 32,
  full: 9999,
} as const;

export const RD_MOTION = {
  press: { durationMs: 120, timingFunction: 'ease-out' },
  surfaceEnter: { durationMs: 240, timingFunction: 'cubic-bezier(0.2, 0, 0, 1)' },
  progressFill: { durationMs: 500, timingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' },
} as const;

export type RdTypographyVariant = keyof typeof RD_TYPOGRAPHY.scale;

/**
 * Formats seconds into HH:MM:SS strictly for tabular timer displays.
 */
export function formatTabularDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
}
