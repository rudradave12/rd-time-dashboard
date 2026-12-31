import type {
  DeductWalletMemberInput,
  DigitalWalletHomeOverviewResponse,
  DigitalWalletSubScreen,
  DigitalWalletTab,
  ManualDebitWalletMemberInput,
  PosBill,
  RegisterWalletMemberInput,
  TopupWalletMemberInput,
  UpdateWalletMemberProfileInput,
  WalletCustomerMatchSummary,
  WalletDeductReason,
  WalletExpiryQueueResponse,
  WalletMemberAuditEntry,
  WalletMemberCardTheme,
  WalletMemberHistoryItem,
  WalletMemberHistoryRecordType,
  WalletMemberHistoryResponse,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletMemberProfileResponse,
  WalletMemberStatus,
  WalletMembersListResponse,
  WalletOpeningPaymentMethod,
  WalletPhoneLookupResult,
  WalletPoolSummary,
  WalletSearchFilterPreset,
  WalletSettingsConfig,
  WalletStoredStatus,
  WalletTopupMutationResult,
  WalletTopupPaymentMode,
  WalletTransactionDirection,
  WalletTransactionRecord,
  WalletTransactionStatus,
  WalletTransactionType,
  WalletValidityMonths,
} from '@rd-dashboard/shared';

export const DIGITAL_WALLET_TABS: readonly DigitalWalletTab[] = [
  'home',
  'search',
  'members',
  'registration',
  'expiry',
];

export function getDigitalWalletTabTitle(
  tab: DigitalWalletTab,
  subScreen: DigitalWalletSubScreen | boolean = 'none',
): string {
  const screen: DigitalWalletSubScreen =
    typeof subScreen === 'boolean' ? (subScreen ? 'profile' : 'none') : subScreen;
  if (screen === 'profile') return 'Member Profile';
  if (screen === 'edit_member') return 'Edit Member';
  if (screen === 'reg_initial_numpad') return 'Initial Wallet Amount';
  if (screen === 'add_amount_numpad') return 'Add money';
  if (screen === 'deduct_amount_numpad') return 'Deduct money';
  if (screen === 'member_bills') return 'Bill history';
  if (screen === 'member_transactions') return 'Transactions';
  switch (tab) {
    case 'search':
      return 'Search Members';
    case 'members':
      return 'Registered Members';
    case 'registration':
      return 'Add Member';
    case 'expiry':
      return 'Membership Expiry';
    case 'home':
    default:
      return 'Digital Wallet';
  }
}

export const WALLET_VALIDITY_OPTIONS: readonly WalletValidityMonths[] = [1, 3, 6, 12];

export const WALLET_MEMBER_CARD_THEMES: readonly WalletMemberCardTheme[] = [
  'lavender',
  'sage',
  'soft_rose',
  'powder_blue',
  'warm_pearl',
  'muted_apricot',
  'deep_plum',
  'soft_mint',
];

export interface WalletCardThemeSpec {
  readonly id: WalletMemberCardTheme;
  readonly label: string;
  readonly gradientStart: string;
  readonly gradientEnd: string;
  readonly inkColor: string;
  readonly secondaryInkColor: string;
  readonly isDarkSurface: boolean;
}

export const WALLET_CARD_THEME_METADATA: Record<WalletMemberCardTheme, WalletCardThemeSpec> = {
  lavender: {
    id: 'lavender',
    label: 'Lavender',
    gradientStart: '#C9B8E7',
    gradientEnd: '#9B84C8',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  sage: {
    id: 'sage',
    label: 'Sage',
    gradientStart: '#C7D8CA',
    gradientEnd: '#91B59C',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  soft_rose: {
    id: 'soft_rose',
    label: 'Soft Rose',
    gradientStart: '#EBC6CB',
    gradientEnd: '#D99CA6',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  powder_blue: {
    id: 'powder_blue',
    label: 'Powder Blue',
    gradientStart: '#C2D7E9',
    gradientEnd: '#8EAFD0',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  warm_pearl: {
    id: 'warm_pearl',
    label: 'Warm Pearl',
    gradientStart: '#E9E4DA',
    gradientEnd: '#CFC5B5',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  muted_apricot: {
    id: 'muted_apricot',
    label: 'Muted Apricot',
    gradientStart: '#EBCBB4',
    gradientEnd: '#D8A98B',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
  deep_plum: {
    id: 'deep_plum',
    label: 'Deep Plum',
    gradientStart: '#75618F',
    gradientEnd: '#49385E',
    inkColor: '#FFFFFF',
    secondaryInkColor: 'rgba(255, 255, 255, 0.78)',
    isDarkSurface: true,
  },
  soft_mint: {
    id: 'soft_mint',
    label: 'Soft Mint',
    gradientStart: '#C5E2D9',
    gradientEnd: '#8FC6B6',
    inkColor: '#1B1922',
    secondaryInkColor: 'rgba(27, 25, 34, 0.78)',
    isDarkSurface: false,
  },
};

export function assignNextMemberCardTheme(
  existingMembers: ReadonlyArray<{ readonly cardTheme?: unknown }>,
): WalletMemberCardTheme {
  const existingThemes = existingMembers.map((member) => parseCardTheme(member.cardTheme));
  if (existingThemes.length === 0) {
    return WALLET_MEMBER_CARD_THEMES[0];
  }

  const usageCounts = new Map<WalletMemberCardTheme, number>(
    WALLET_MEMBER_CARD_THEMES.map((theme) => [theme, 0]),
  );
  for (const theme of existingThemes) {
    usageCounts.set(theme, (usageCounts.get(theme) ?? 0) + 1);
  }

  const minCount = Math.min(...WALLET_MEMBER_CARD_THEMES.map((t) => usageCounts.get(t) ?? 0));
  const headTheme = existingThemes[0];
  const tailTheme = existingThemes[existingThemes.length - 1];

  const leastUsed = WALLET_MEMBER_CARD_THEMES.filter(
    (theme) => (usageCounts.get(theme) ?? 0) === minCount,
  );

  const nonAdjacentHeadAndTail = leastUsed.find(
    (theme) => theme !== headTheme && theme !== tailTheme,
  );
  if (nonAdjacentHeadAndTail) {
    return nonAdjacentHeadAndTail;
  }

  const nonAdjacentHead = leastUsed.find((theme) => theme !== headTheme);
  if (nonAdjacentHead) {
    return nonAdjacentHead;
  }

  const anyNonAdjacent = WALLET_MEMBER_CARD_THEMES.find(
    (theme) => theme !== headTheme && theme !== tailTheme,
  );
  return anyNonAdjacent ?? leastUsed[0] ?? WALLET_MEMBER_CARD_THEMES[0];
}

export interface WalletCurrencyParts {
  readonly wholeText: string;
  readonly fractionText: string;
  readonly fullText: string;
}

export function formatWalletCurrencyParts(amountInr: number): WalletCurrencyParts {
  const numeric = Number.isFinite(amountInr) ? Math.round(amountInr) : 0;
  const formattedWhole = Math.abs(numeric).toLocaleString('en-IN');
  const sign = numeric < 0 ? '−' : '';
  return {
    wholeText: `${sign}₹${formattedWhole}`,
    fractionText: '.00',
    fullText: `${sign}₹${formattedWhole}.00`,
  };
}

export function formatWalletAmountWhole(amountInr: number): string {
  const numeric = Number.isFinite(amountInr) ? Math.round(amountInr) : 0;
  const formatted = Math.abs(numeric).toLocaleString('en-IN');
  return numeric < 0 ? `−₹${formatted}` : `₹${formatted}`;
}

export function formatMaskedMemberCard(cardLast4?: string | null, memberCode?: string | null): string {
  const cleanCode = String(memberCode || '').trim().toUpperCase();
  if (/^RD-\d{4,}$/.test(cleanCode)) {
    return cleanCode;
  }
  const cleanLast4 = String(cardLast4 || '').replace(/\D/g, '').slice(-4);
  if (cleanLast4.length === 4) {
    return `•••• ${cleanLast4}`;
  }
  if (cleanCode.length >= 4) {
    return `•••• ${cleanCode.slice(-4)}`;
  }
  return cleanCode || '•••• ----';
}

export function formatMemberExpiry(expiresAtIso?: string | null): string {
  if (!expiresAtIso) return 'No Expiry';
  const date = new Date(expiresAtIso);
  if (Number.isNaN(date.getTime())) return 'No Expiry';

  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: '2-digit',
    year: '2-digit',
  }).formatToParts(date);

  const month = parts.find((p) => p.type === 'month')?.value;
  const year = parts.find((p) => p.type === 'year')?.value;
  if (!month || !year) return 'No Expiry';
  return `${month}/${year}`;
}

export function formatMemberExpiryFull(expiresAtIso?: string | null): string {
  if (!expiresAtIso) return 'No Expiry';
  const date = new Date(expiresAtIso);
  if (Number.isNaN(date.getTime())) return 'No Expiry';
  return date.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Pure IST calendar-month preview calculation matching PostgreSQL `Asia/Kolkata`
 * `make_interval(months => ...)` end-of-month clamping. Authoritative expiry is always
 * persisted by the PostgreSQL RPC; this helper powers live form previews.
 */
export function computeIstCalendarExpiryPreviewIso(
  validityMonths: WalletValidityMonths,
  fromDate: Date = new Date(),
): string {
  const istParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(fromDate);

  const year = Number(istParts.find((p) => p.type === 'year')?.value ?? '2026');
  const month = Number(istParts.find((p) => p.type === 'month')?.value ?? '1');
  const day = Number(istParts.find((p) => p.type === 'day')?.value ?? '1');
  const hour = Number(istParts.find((p) => p.type === 'hour')?.value ?? '12') % 24;
  const minute = Number(istParts.find((p) => p.type === 'minute')?.value ?? '0');
  const second = Number(istParts.find((p) => p.type === 'second')?.value ?? '0');

  const zeroBasedMonth = month - 1 + validityMonths;
  const targetYear = year + Math.floor(zeroBasedMonth / 12);
  const targetMonth = ((zeroBasedMonth % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);

  // Convert IST local wall-clock to UTC by subtracting +05:30 offset (330 minutes)
  const utcMs =
    Date.UTC(targetYear, targetMonth, clampedDay, hour, minute, second) - 330 * 60_000;
  return new Date(utcMs).toISOString();
}

/**
 * 2-calendar-month grace window in Asia/Kolkata from `expiresAtIso`.
 */
export function computeIstGraceEndsAtIso(expiresAtIso?: string | null): string | null {
  if (!expiresAtIso) return null;
  const date = new Date(expiresAtIso);
  if (Number.isNaN(date.getTime())) return null;
  return computeIstCalendarExpiryPreviewIso(2 as WalletValidityMonths, date);
}

export interface TwoMonthGraceMeta {
  readonly graceEndsAtIso: string | null;
  readonly isExpired: boolean;
  readonly inGracePeriod: boolean;
  readonly isArchived: boolean;
  readonly graceDaysLeft: number;
  readonly graceLabel: string;
}

export function computeTwoCalendarMonthGraceMeta(
  expiresAtIso?: string | null,
  storedStatus: WalletStoredStatus | WalletMemberStatus = 'ACTIVE',
  nowMs = Date.now(),
): TwoMonthGraceMeta {
  if (storedStatus === 'ARCHIVED') {
    return {
      graceEndsAtIso: computeIstGraceEndsAtIso(expiresAtIso),
      isExpired: true,
      inGracePeriod: false,
      isArchived: true,
      graceDaysLeft: 0,
      graceLabel: 'Grace period ended · Archived',
    };
  }
  const graceEndsAtIso = computeIstGraceEndsAtIso(expiresAtIso);
  if (!expiresAtIso || !graceEndsAtIso) {
    return {
      graceEndsAtIso: null,
      isExpired: storedStatus === 'EXPIRED',
      inGracePeriod: storedStatus === 'EXPIRED',
      isArchived: false,
      graceDaysLeft: 60,
      graceLabel: 'No expiry set',
    };
  }
  const expMs = new Date(expiresAtIso).getTime();
  const graceMs = new Date(graceEndsAtIso).getTime();
  const isExpired = storedStatus === 'EXPIRED' || (!Number.isNaN(expMs) && expMs <= nowMs);
  if (!isExpired) {
    return {
      graceEndsAtIso,
      isExpired: false,
      inGracePeriod: false,
      isArchived: false,
      graceDaysLeft: 0,
      graceLabel: 'Active pass',
    };
  }
  if (!Number.isNaN(graceMs) && nowMs > graceMs) {
    return {
      graceEndsAtIso,
      isExpired: true,
      inGracePeriod: false,
      isArchived: true,
      graceDaysLeft: 0,
      graceLabel: '2-month grace elapsed · Archived',
    };
  }
  const daysLeft = Math.max(1, Math.ceil((graceMs - nowMs) / 86_400_000));
  return {
    graceEndsAtIso,
    isExpired: true,
    inGracePeriod: true,
    isArchived: false,
    graceDaysLeft: daysLeft,
    graceLabel: `${daysLeft}d left in 2-month grace (until ${formatMemberExpiryFull(graceEndsAtIso)})`,
  };
}

export function deriveEffectiveMemberStatus(
  storedStatus: WalletStoredStatus | WalletMemberStatus,
  expiresAtIso?: string | null,
  reminderDays = 7,
  nowMs = Date.now(),
): WalletMemberStatus {
  if (storedStatus === 'BLOCKED') return 'BLOCKED';
  if (storedStatus === 'ARCHIVED') return 'ARCHIVED';
  const graceEndsAtIso = computeIstGraceEndsAtIso(expiresAtIso);
  if (graceEndsAtIso) {
    const graceMs = new Date(graceEndsAtIso).getTime();
    if (!Number.isNaN(graceMs) && nowMs > graceMs) return 'ARCHIVED';
  }
  if (storedStatus === 'EXPIRED') return 'EXPIRED';
  if (expiresAtIso) {
    const expMs = new Date(expiresAtIso).getTime();
    if (!Number.isNaN(expMs)) {
      if (expMs <= nowMs) return 'EXPIRED';
      const windowMs = Math.max(1, Math.min(60, Math.round(reminderDays))) * 24 * 3600_000;
      if (expMs <= nowMs + windowMs) return 'EXPIRING_SOON';
    }
  }
  return 'ACTIVE';
}

export function getMemberInitials(fullName?: string | null): string {
  const clean = String(fullName || '').trim();
  if (!clean) return 'RD';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function getMemberWatermark(fullName?: string | null, memberCode?: string | null): string {
  const clean = String(fullName || '').trim();
  if (clean) {
    const firstWord = clean.split(/\s+/)[0] || clean;
    return firstWord.slice(0, 9).toUpperCase();
  }
  return String(memberCode || 'RD').slice(0, 9).toUpperCase();
}

export function sanitizeWalletAvatarUrl(url?: string | null): string | null {
  const trimmed = String(url || '').trim();
  if (!trimmed || trimmed.length > 1024) return null;
  if (trimmed.includes('..')) return null;
  if (/^(data:|blob:|javascript:|vbscript:)/i.test(trimmed)) return null;
  if (
    /^storage:(rd-member-avatars|wallet-member-avatars)\/(members|drafts)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  if (/^(members|drafts)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function extractAvatarPathForLiveRpc(avatarRef?: string | null): {
  readonly avatarSource: 'UPLOAD' | 'LIBRARY' | 'INITIALS';
  readonly avatarPath: string | null;
  readonly avatarLibraryKey: string | null;
} {
  const trimmed = String(avatarRef || '').trim();
  if (!trimmed) {
    return { avatarSource: 'INITIALS', avatarPath: null, avatarLibraryKey: null };
  }
  if (
    /^storage:rd-member-avatars\/((members|drafts)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp))$/.test(
      trimmed,
    )
  ) {
    return {
      avatarSource: 'UPLOAD',
      avatarPath: trimmed.replace(/^storage:rd-member-avatars\//, ''),
      avatarLibraryKey: null,
    };
  }
  if (/^(members|drafts)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/.test(trimmed)) {
    return {
      avatarSource: 'UPLOAD',
      avatarPath: trimmed,
      avatarLibraryKey: null,
    };
  }
  if (trimmed.startsWith('/assets/')) {
    return {
      avatarSource: 'LIBRARY',
      avatarPath: null,
      avatarLibraryKey: trimmed.replace(/^\/assets\//, '').replace(/[^A-Za-z0-9_.-]/g, '_'),
    };
  }
  return { avatarSource: 'INITIALS', avatarPath: null, avatarLibraryKey: null };
}

export interface LiveRegisterMemberRpcPayload {
  readonly fullName: string;
  readonly mobileNumber: string;
  readonly gamerTag: string | null;
  readonly email: string | null;
  readonly membershipDurationMonths: WalletValidityMonths;
  readonly avatarSource: 'UPLOAD' | 'LIBRARY' | 'INITIALS';
  readonly avatarPath: string | null;
  readonly avatarLibraryKey: string | null;
  readonly openingBalanceInr?: number;
  readonly openingPaymentMethod?: WalletOpeningPaymentMethod;
}

export function mapRegistrationInputToLiveRpcPayload(
  sanitized: RegisterWalletMemberInput,
): LiveRegisterMemberRpcPayload {
  const avatarMeta = extractAvatarPathForLiveRpc(sanitized.avatarUrl);
  const openingAmount =
    typeof sanitized.openingBalanceInr === 'number' && Number.isFinite(sanitized.openingBalanceInr)
      ? Math.max(0, Math.round(sanitized.openingBalanceInr))
      : 0;
  const base: LiveRegisterMemberRpcPayload = {
    fullName: sanitized.fullName,
    mobileNumber: sanitized.phone,
    gamerTag: sanitized.gamerUsername ?? null,
    email: sanitized.email ?? null,
    membershipDurationMonths: sanitized.validityMonths,
    avatarSource: avatarMeta.avatarSource,
    avatarPath: avatarMeta.avatarPath,
    avatarLibraryKey: avatarMeta.avatarLibraryKey,
  };
  if (openingAmount > 0) {
    return {
      ...base,
      openingBalanceInr: openingAmount,
      openingPaymentMethod: sanitized.openingPaymentMethod === 'UPI' ? 'UPI' : 'CASH',
    };
  }
  return base;
}

export function getMemberStatusMeta(status: WalletMemberStatus): {
  readonly label: string;
  readonly isActive: boolean;
  readonly tone: 'active' | 'expiring_soon' | 'expired' | 'blocked' | 'archived';
} {
  if (status === 'EXPIRING_SOON') {
    return { label: 'EXPIRING SOON', isActive: true, tone: 'expiring_soon' };
  }
  if (status === 'EXPIRED') {
    return { label: 'EXPIRED', isActive: false, tone: 'expired' };
  }
  if (status === 'BLOCKED') {
    return { label: 'BLOCKED', isActive: false, tone: 'blocked' };
  }
  if (status === 'ARCHIVED') {
    return { label: 'ARCHIVED', isActive: false, tone: 'archived' };
  }
  return { label: 'ACTIVE', isActive: true, tone: 'active' };
}

const DEFAULT_TX_LABELS: Record<WalletTransactionType, string> = {
  TOPUP_CASH: 'Wallet Top-up',
  TOPUP_UPI: 'Wallet Top-up',
  TOPUP_SPLIT: 'Wallet Top-up',
  SESSION_FIXED_DEBIT: 'Session Bill Payment',
  SESSION_OPEN_DEBIT: 'Session Bill Payment',
  BOOKING_DEBIT: 'Session Bill Payment',
  POS_BILL_DEBIT: 'POS Bill Payment',
  REFUND_CREDIT: 'Refund',
  ADJUSTMENT_CREDIT: 'Manual Adjustment',
  ADJUSTMENT_DEBIT: 'Manual Adjustment',
  EXPIRY_FORFEITURE: 'Expired Balance Locked',
};

const CANONICAL_TX_LABELS: Record<string, string> = {
  OPENING_CREDIT: 'Opening Balance',
  TOP_UP: 'Wallet Top-up',
  TOPUP_CASH: 'Wallet Top-up',
  TOPUP_UPI: 'Wallet Top-up',
  TOPUP_SPLIT: 'Wallet Top-up',
  BILL_DEBIT: 'POS Bill Payment',
  POS_BILL_DEBIT: 'POS Bill Payment',
  SESSION_FIXED_DEBIT: 'Session Bill Payment',
  SESSION_OPEN_DEBIT: 'Session Bill Payment',
  BOOKING_DEBIT: 'Session Bill Payment',
  REFUND: 'Refund',
  REFUND_CREDIT: 'Refund',
  REVERSAL: 'Reversal',
  MANUAL_ADJUSTMENT: 'Manual Adjustment',
  ADJUSTMENT_CREDIT: 'Manual Adjustment',
  ADJUSTMENT_DEBIT: 'Manual Adjustment',
  EXPIRY_FORFEITURE: 'Expired Balance Locked',
};

/**
 * Maps stable database `tx_type` values to human-friendly ledger labels.
 * Keeps persisted transaction codes unchanged.
 */
export function getWalletLedgerDisplayLabel(
  txType: string,
  sourceHint?: string | null,
): string {
  const normalized = String(txType || '').trim().toUpperCase();
  const normalizedHint = String(sourceHint || '').trim().toUpperCase();
  if (
    normalized === 'BILL_DEBIT'
    && (normalizedHint === 'SESSION' || normalizedHint === 'BOOKING' || normalizedHint === 'SESSION_BILL')
  ) {
    return 'Session Bill Payment';
  }
  return CANONICAL_TX_LABELS[normalized] ?? 'Wallet Entry';
}

export function formatWalletTransactionTime(occurredAtIso: string, nowMs = Date.now()): string {
  const dt = new Date(occurredAtIso);
  if (Number.isNaN(dt.getTime())) return 'Recent';

  const istDateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const txDay = istDateFmt.format(dt);
  const todayDay = istDateFmt.format(new Date(nowMs));

  const timePart = dt.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  if (txDay === todayDay) {
    return timePart;
  }
  const datePart = dt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
  });
  return `${datePart} · ${timePart}`;
}

export function getTransactionSignedDisplay(
  tx: WalletTransactionRecord,
  showSourceBadge = true,
  nowMs = Date.now(),
): {
  readonly amountText: string;
  readonly isCredit: boolean;
  readonly subtitle: string;
  readonly statusNote: string | null;
} {
  const isCredit = tx.direction === 'CREDIT';
  const absFormatted = Math.abs(Math.round(tx.amountInr || 0)).toLocaleString('en-IN');
  const amountText = isCredit ? `+₹${absFormatted}` : `−₹${absFormatted}`;

  const sourceLabel = tx.txLabel?.trim() || DEFAULT_TX_LABELS[tx.txType] || 'Wallet Entry';
  const timeLabel = formatWalletTransactionTime(tx.occurredAtIso, nowMs);
  const subtitle = showSourceBadge ? `${sourceLabel} · ${timeLabel}` : timeLabel;

  let statusNote: string | null = null;
  if (tx.status === 'PENDING') statusNote = 'Pending';
  else if (tx.status === 'REVERSED') statusNote = 'Reversed';
  else if (tx.status === 'FAILED') statusNote = 'Failed';

  return {
    amountText,
    isCredit,
    subtitle,
    statusNote,
  };
}

export interface MemberRegistrationValidationResult {
  readonly valid: boolean;
  readonly errors: {
    readonly fullName?: string;
    readonly phone?: string;
    readonly email?: string;
    readonly gamerUsername?: string;
    readonly avatarUrl?: string;
    readonly validityMonths?: string;
    readonly openingBalanceInr?: string;
    readonly openingPaymentMethod?: string;
  };
  readonly firstError: string | null;
  readonly sanitized: RegisterWalletMemberInput;
}

export function validateMemberRegistrationDraft(
  draft: Partial<RegisterWalletMemberInput>,
): MemberRegistrationValidationResult {
  const fullName = String(draft.fullName || '').trim().replace(/\s+/g, ' ');
  const phoneDigits = String(draft.phone || '').replace(/\D/g, '');
  const emailTrimmed = String(draft.email || '').trim();
  const gamerTrimmed = String(draft.gamerUsername || '').trim().replace(/^@+/, '');
  const rawAvatar = String(draft.avatarUrl || '').trim();
  const avatarUrl = rawAvatar ? sanitizeWalletAvatarUrl(rawAvatar) : null;
  const rawMonths = Number(draft.validityMonths);
  const hasOpeningInput =
    draft.openingBalanceInr !== undefined && draft.openingBalanceInr !== null;
  const openingNum = hasOpeningInput ? Number(draft.openingBalanceInr) : 0;
  const rawMethod = String(draft.openingPaymentMethod || 'CASH').trim().toUpperCase();

  const errors: {
    fullName?: string;
    phone?: string;
    email?: string;
    gamerUsername?: string;
    avatarUrl?: string;
    validityMonths?: string;
    openingBalanceInr?: string;
    openingPaymentMethod?: string;
  } = {};

  if (fullName.length < 2 || fullName.length > 120) {
    errors.fullName = 'Enter the member full name (2 to 120 characters).';
  }

  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    errors.phone = 'Enter a valid mobile number (10 to 15 digits).';
  }

  if (emailTrimmed && (emailTrimmed.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed))) {
    errors.email = 'Enter a valid email address or leave it blank.';
  }

  if (gamerTrimmed && (gamerTrimmed.length < 2 || gamerTrimmed.length > 64)) {
    errors.gamerUsername = 'Gamer username must be 2 to 64 characters.';
  }

  if (rawAvatar && !avatarUrl) {
    errors.avatarUrl = 'Avatar reference must be a valid local /assets path, https URL, or storage path.';
  }

  if (!WALLET_VALIDITY_OPTIONS.includes(rawMonths as WalletValidityMonths)) {
    errors.validityMonths = 'Choose a membership duration of 1, 3, 6, or 12 months.';
  }

  if (!Number.isInteger(openingNum) || openingNum < 0 || openingNum > 50_000) {
    errors.openingBalanceInr = 'Opening wallet top-up must be a whole rupee amount between ₹0 and ₹50,000.';
  }

  if (openingNum > 0 && rawMethod !== 'CASH' && rawMethod !== 'UPI') {
    errors.openingPaymentMethod = 'Choose CASH or UPI for opening wallet top-up.';
  }

  const firstError =
    errors.fullName ??
    errors.phone ??
    errors.email ??
    errors.gamerUsername ??
    errors.avatarUrl ??
    errors.validityMonths ??
    errors.openingBalanceInr ??
    errors.openingPaymentMethod ??
    null;

  return {
    valid: firstError === null,
    errors,
    firstError,
    sanitized: {
      fullName,
      phone: phoneDigits,
      email: emailTrimmed || null,
      gamerUsername: gamerTrimmed || null,
      avatarUrl,
      validityMonths: WALLET_VALIDITY_OPTIONS.includes(rawMonths as WalletValidityMonths)
        ? (rawMonths as WalletValidityMonths)
        : 12,
      openingBalanceInr: Number.isInteger(openingNum) && openingNum >= 0 ? openingNum : 0,
      openingPaymentMethod: (rawMethod === 'UPI' ? 'UPI' : 'CASH') as WalletOpeningPaymentMethod,
      customerId: typeof draft.customerId === 'string' && draft.customerId.trim() ? draft.customerId.trim() : null,
      createSeparateCustomer: Boolean(draft.createSeparateCustomer),
      idempotencyKey: draft.idempotencyKey,
    },
  };
}

export interface WalletTopupValidationResult {
  readonly valid: boolean;
  readonly firstError: string | null;
  readonly sanitized: TopupWalletMemberInput;
}

export function validateWalletTopupDraft(
  draft: Partial<TopupWalletMemberInput>,
  options: { readonly requireUpiReference?: boolean; readonly allowSplit?: boolean } = {},
): WalletTopupValidationResult {
  const memberId = String(draft.memberId || '').trim();
  const amountNum = Number(draft.amountInr);
  const rawMethod = String(draft.paymentMethod || 'CASH').trim().toUpperCase();
  const notesTrimmed = String(draft.notes || '').trim();
  const paymentRefTrimmed = String(draft.paymentReference || '').trim();
  const cashNum = Number(draft.cashAmountInr ?? 0);
  const upiNum = Number(draft.upiAmountInr ?? 0);
  const allowSplit = options.allowSplit ?? true;
  const requireUpiReference = options.requireUpiReference ?? false;

  let firstError: string | null = null;
  if (!memberId) {
    firstError = 'Select a membership card before topping up.';
  } else if (!Number.isInteger(amountNum) || amountNum < 1 || amountNum > 50_000) {
    firstError = 'Top-up amount must be a whole rupee amount between ₹1 and ₹50,000.';
  } else if (rawMethod !== 'CASH' && rawMethod !== 'UPI' && rawMethod !== 'SPLIT') {
    firstError = allowSplit
      ? 'Choose CASH, UPI, or Cash + UPI split for wallet top-up.'
      : 'Choose CASH or UPI for wallet top-up.';
  } else if (rawMethod === 'SPLIT' && !allowSplit) {
    firstError = 'Split wallet top-up is not supported by the live backend yet. Choose CASH or UPI.';
  } else if (rawMethod === 'UPI' && requireUpiReference && paymentRefTrimmed.length < 4) {
    firstError = 'Enter the UPI transaction reference (at least 4 characters) before confirming.';
  } else if (
    paymentRefTrimmed.length > 0 &&
    (paymentRefTrimmed.length < 4 || paymentRefTrimmed.length > 100)
  ) {
    firstError = 'When provided, UPI reference must be between 4 and 100 characters.';
  } else if (rawMethod === 'SPLIT') {
    if (
      !Number.isInteger(cashNum) ||
      !Number.isInteger(upiNum) ||
      cashNum <= 0 ||
      upiNum <= 0 ||
      cashNum + upiNum !== amountNum
    ) {
      firstError = 'For Cash + UPI split, Cash and UPI portions must be positive whole rupees summing to the top-up total.';
    }
  }

  const normalizedMethod: WalletTopupPaymentMode =
    rawMethod === 'SPLIT' ? 'SPLIT' : rawMethod === 'UPI' ? 'UPI' : 'CASH';

  return {
    valid: firstError === null,
    firstError,
    sanitized: {
      memberId,
      amountInr: Number.isInteger(amountNum) && amountNum > 0 ? amountNum : 0,
      paymentMethod: normalizedMethod,
      paymentReference: normalizedMethod === 'UPI' ? (paymentRefTrimmed || null) : (paymentRefTrimmed || null),
      cashAmountInr:
        normalizedMethod === 'SPLIT'
          ? cashNum
          : normalizedMethod === 'CASH'
            ? amountNum
            : 0,
      upiAmountInr:
        normalizedMethod === 'SPLIT'
          ? upiNum
          : normalizedMethod === 'UPI'
            ? amountNum
            : 0,
      idempotencyKey: draft.idempotencyKey,
      notes: notesTrimmed || null,
    },
  };
}

export interface WalletDeductSettlementPreview {
  readonly balanceInr: number;
  readonly enteredAmountInr: number;
  readonly sufficientBalance: boolean;
  readonly walletDeductInr: number;
  readonly splitCashUpiDueInr: number;
  readonly balanceAfterInr: number;
}

/**
 * Strictly prevents negative wallet balance. If entered charge exceeds balance,
 * flags `sufficientBalance: false` and computes exact `splitCashUpiDueInr`
 * required alongside full remaining wallet deduction.
 */
export function computeDeductSettlementPreview(
  balanceInr: number,
  enteredAmountInr: number,
): WalletDeductSettlementPreview {
  const safeBalance = Math.max(0, Math.round(Number(balanceInr) || 0));
  const safeCharge = Math.max(0, Math.round(Number(enteredAmountInr) || 0));
  const sufficientBalance = safeCharge <= safeBalance;
  const walletDeductInr = Math.min(safeBalance, safeCharge);
  const splitCashUpiDueInr = Math.max(0, safeCharge - safeBalance);
  const balanceAfterInr = Math.max(0, safeBalance - walletDeductInr);
  return {
    balanceInr: safeBalance,
    enteredAmountInr: safeCharge,
    sufficientBalance,
    walletDeductInr,
    splitCashUpiDueInr,
    balanceAfterInr,
  };
}

export interface WalletDeductValidationResult {
  readonly valid: boolean;
  readonly firstError: string | null;
  readonly sanitized: DeductWalletMemberInput;
}

export function validateWalletDeductDraft(
  draft: Partial<DeductWalletMemberInput> & { readonly currentBalanceInr?: number },
): WalletDeductValidationResult {
  const memberId = String(draft.memberId || '').trim();
  const amountNum = Number(draft.amountInr);
  const rawReason = String(draft.reason || 'POS_BILL').trim().toUpperCase();
  const reason: WalletDeductReason =
    rawReason === 'SESSION'
      ? 'SESSION'
      : rawReason === 'FOOD_ORDER'
        ? 'FOOD_ORDER'
        : 'POS_BILL';
  const notesTrimmed = String(draft.notes || '').trim();

  let firstError: string | null = null;
  if (!memberId) {
    firstError = 'Select a membership card before deducting.';
  } else if (!Number.isInteger(amountNum) || amountNum < 1 || amountNum > 50_000) {
    firstError = 'Deduction amount must be a whole rupee amount between ₹1 and ₹50,000.';
  } else if (
    typeof draft.currentBalanceInr === 'number' &&
    amountNum > Math.max(0, Math.round(draft.currentBalanceInr))
  ) {
    firstError = 'Entered amount exceeds available wallet balance. Use Split Pay remaining amount or lower the deduction.';
  }

  return {
    valid: firstError === null,
    firstError,
    sanitized: {
      memberId,
      amountInr: Number.isInteger(amountNum) && amountNum > 0 ? amountNum : 0,
      reason,
      billTotalInr:
        typeof draft.billTotalInr === 'number' && draft.billTotalInr >= amountNum
          ? Math.round(draft.billTotalInr)
          : undefined,
      idempotencyKey: draft.idempotencyKey,
      notes: notesTrimmed || null,
    },
  };
}

export const WALLET_MANUAL_DEBIT_REASON_PRESETS = [
  'Counter Adjustment',
  'Damage / Loss Fee',
  'Cash Refund Offset',
] as const;

export interface WalletManualDebitValidationResult {
  readonly valid: boolean;
  readonly firstError: string | null;
  readonly sanitized: ManualDebitWalletMemberInput;
}

export function validateWalletManualDebitDraft(
  draft: Partial<ManualDebitWalletMemberInput> & { readonly currentBalanceInr?: number },
): WalletManualDebitValidationResult {
  const memberId = String(draft.memberId || '').trim();
  const amountNum = Number(draft.amountInr);
  const cleanReason = String(draft.reason || '').trim().replace(/\s+/g, ' ');
  const notesTrimmed = String(draft.notes || '').trim();

  let firstError: string | null = null;
  if (!memberId) {
    firstError = 'Select a membership card before deducting.';
  } else if (!Number.isInteger(amountNum) || amountNum < 1 || amountNum > 50_000) {
    firstError = 'Manual debit amount must be a whole rupee amount between ₹1 and ₹50,000.';
  } else if (
    typeof draft.currentBalanceInr === 'number' &&
    amountNum > Math.max(0, Math.round(draft.currentBalanceInr))
  ) {
    firstError = 'Entered amount exceeds available wallet balance. Lower the amount to continue.';
  } else if (cleanReason.length < 3 || cleanReason.length > 120) {
    firstError = 'Enter a manual adjustment reason (3 to 120 characters).';
  } else if (notesTrimmed.length > 200) {
    firstError = 'Adjustment notes must be 200 characters or fewer.';
  }

  return {
    valid: firstError === null,
    firstError,
    sanitized: {
      memberId,
      amountInr: Number.isInteger(amountNum) && amountNum > 0 ? amountNum : 0,
      reason: cleanReason,
      idempotencyKey: draft.idempotencyKey,
      notes: notesTrimmed || null,
    },
  };
}

export interface WalletMemberEditValidationResult {
  readonly valid: boolean;
  readonly firstError: string | null;
  readonly sanitized: UpdateWalletMemberProfileInput;
}

export function validateWalletMemberEditDraft(
  draft: Partial<UpdateWalletMemberProfileInput>,
): WalletMemberEditValidationResult {
  const memberId = String(draft.memberId || '').trim();
  const fullName = String(draft.fullName || '').trim().replace(/\s+/g, ' ');
  const phoneDigits = String(draft.phone || '').replace(/\D/g, '');
  const emailTrimmed = String(draft.email || '').trim();
  const gamerTrimmed = String(draft.gamerUsername || '').trim().replace(/^@+/, '');
  const rawAvatar = String(draft.avatarUrl || '').trim();
  const avatarUrl = rawAvatar ? sanitizeWalletAvatarUrl(rawAvatar) : null;

  let firstError: string | null = null;
  if (!memberId) {
    firstError = 'Missing member identifier.';
  } else if (fullName.length < 2 || fullName.length > 120) {
    firstError = 'Enter the member full name (2 to 120 characters).';
  } else if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    firstError = 'Enter a valid mobile number (10 to 15 digits).';
  } else if (
    emailTrimmed &&
    (emailTrimmed.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed))
  ) {
    firstError = 'Enter a valid email address or leave it blank.';
  } else if (gamerTrimmed && (gamerTrimmed.length < 2 || gamerTrimmed.length > 64)) {
    firstError = 'Gamer username must be 2 to 64 characters.';
  } else if (rawAvatar && !avatarUrl) {
    firstError = 'Avatar reference must be a valid local path, URL, or storage reference.';
  }

  return {
    valid: firstError === null,
    firstError,
    sanitized: {
      memberId,
      fullName,
      phone: phoneDigits,
      email: emailTrimmed || null,
      gamerUsername: gamerTrimmed || null,
      avatarUrl,
    },
  };
}

export interface RegistrationDraftState {
  readonly fullName: string;
  readonly phone: string;
  readonly email: string;
  readonly gamerUsername: string;
  readonly avatarUrl: string;
  readonly validityMonths: WalletValidityMonths;
  readonly openingBalanceInr: number;
  readonly openingPaymentMethod: WalletOpeningPaymentMethod;
  readonly selectedCustomerId: string | null;
  readonly createSeparateCustomer: boolean;
}

export function createInitialRegistrationDraft(
  defaultAvatarUrl: string,
): RegistrationDraftState {
  return {
    fullName: '',
    phone: '',
    email: '',
    gamerUsername: '',
    avatarUrl: defaultAvatarUrl,
    validityMonths: 12,
    openingBalanceInr: 0,
    openingPaymentMethod: 'CASH',
    selectedCustomerId: null,
    createSeparateCustomer: true,
  };
}

export interface TransactionBreakdownCategory {
  readonly id: 'cash_topup' | 'upi_topup' | 'split_topup' | 'gaming' | 'food_pos';
  readonly label: string;
  readonly amountInr: number;
  readonly count: number;
  readonly percent: number;
  readonly colorHex: string;
}

export function computeMemberTransactionBreakdown(
  transactions: readonly WalletTransactionRecord[],
): {
  readonly totalVolumeInr: number;
  readonly netFlowInr: number;
  readonly creditsInr: number;
  readonly debitsInr: number;
  readonly categories: readonly TransactionBreakdownCategory[];
} {
  let cash = 0;
  let cashCount = 0;
  let upi = 0;
  let upiCount = 0;
  let split = 0;
  let splitCount = 0;
  let gaming = 0;
  let gamingCount = 0;
  let foodPos = 0;
  let foodPosCount = 0;
  let creditsInr = 0;
  let debitsInr = 0;

  for (const tx of transactions) {
    if (tx.status === 'FAILED') continue;
    const amt = Math.max(0, Math.round(tx.amountInr || 0));
    if (tx.direction === 'CREDIT') {
      creditsInr += amt;
    } else {
      debitsInr += amt;
    }
    if (tx.txType === 'TOPUP_CASH') {
      cash += amt;
      cashCount += 1;
    } else if (tx.txType === 'TOPUP_UPI') {
      upi += amt;
      upiCount += 1;
    } else if (tx.txType === 'TOPUP_SPLIT' || tx.txType === 'REFUND_CREDIT' || tx.txType === 'ADJUSTMENT_CREDIT' || tx.txType === 'ADJUSTMENT_DEBIT') {
      split += amt;
      splitCount += 1;
    } else if (
      tx.txType === 'SESSION_FIXED_DEBIT' ||
      tx.txType === 'SESSION_OPEN_DEBIT' ||
      tx.txType === 'BOOKING_DEBIT'
    ) {
      gaming += amt;
      gamingCount += 1;
    } else if (tx.txType === 'EXPIRY_FORFEITURE') {
      // Permanently locked expired balance is tracked in debitsInr/netFlowInr but is not Food/POS spend.
      continue;
    } else {
      foodPos += amt;
      foodPosCount += 1;
    }
  }

  const totalVolumeInr = cash + upi + split + gaming + foodPos;
  const pct = (v: number) => (totalVolumeInr > 0 ? Math.round((v / totalVolumeInr) * 100) : 0);

  return {
    totalVolumeInr,
    netFlowInr: creditsInr - debitsInr,
    creditsInr,
    debitsInr,
    categories: [
      { id: 'cash_topup', label: 'Cash Top-Up', amountInr: cash, count: cashCount, percent: pct(cash), colorHex: '#15803d' },
      { id: 'upi_topup', label: 'UPI Top-Up', amountInr: upi, count: upiCount, percent: pct(upi), colorHex: '#8eafd0' },
      { id: 'split_topup', label: 'Split / Adjustments', amountInr: split, count: splitCount, percent: pct(split), colorHex: '#75618f' },
      { id: 'gaming', label: 'Gaming Sessions', amountInr: gaming, count: gamingCount, percent: pct(gaming), colorHex: '#f16b36' },
      { id: 'food_pos', label: 'Food & POS Bills', amountInr: foodPos, count: foodPosCount, percent: pct(foodPos), colorHex: '#d99ca6' },
    ],
  };
}

export interface WalletSearchValidation {
  readonly valid: boolean;
  readonly query: string;
  readonly error: string | null;
}

export function validateWalletSearchQuery(rawQuery: string): WalletSearchValidation {
  const trimmed = String(rawQuery || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return { valid: true, query: '', error: null };
  }
  if (trimmed.length > 64) {
    return {
      valid: false,
      query: trimmed.slice(0, 64),
      error: 'Search query must be 64 characters or fewer.',
    };
  }
  if (/[<>{};`$\\]/.test(trimmed)) {
    return {
      valid: false,
      query: trimmed,
      error: 'Remove unsupported special characters from search.',
    };
  }
  return { valid: true, query: trimmed, error: null };
}

export function applySearchPresetFilter(
  members: readonly WalletMemberPass[],
  preset: WalletSearchFilterPreset,
): WalletMemberPass[] {
  if (preset === 'ACTIVE') {
    return members.filter((m) => m.status === 'ACTIVE');
  }
  if (preset === 'EXPIRING_SOON') {
    return members.filter((m) => m.status === 'EXPIRING_SOON' || m.status === 'EXPIRED');
  }
  if (preset === 'HIGH_BALANCE') {
    return members.filter((m) => m.balanceInr >= 2000);
  }
  return [...members];
}

const RECENT_SEARCH_STORAGE_KEY = 'rd_dw_recent_searches_v1';

export function loadRecentWalletSearches(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => String(entry || '').trim())
      .filter((entry) => entry.length >= 2 && entry.length <= 48)
      .slice(0, 6);
  } catch {
    return [];
  }
}

export function recordRecentWalletSearch(query: string): string[] {
  const clean = String(query || '').trim();
  if (clean.length < 2 || clean.length > 48) {
    return loadRecentWalletSearches();
  }
  const existing = loadRecentWalletSearches().filter(
    (item) => item.toLowerCase() !== clean.toLowerCase(),
  );
  const next = [clean, ...existing].slice(0, 6);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(RECENT_SEARCH_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota failures cleanly
    }
  }
  return next;
}

export interface IstExpiryTimelineMeta {
  readonly shortDate: string;
  readonly deltaLabel: string;
  readonly dayDelta: number;
  readonly isToday: boolean;
  readonly progressPercent: number;
  readonly statusPillText: string;
  readonly tone: 'crimson' | 'amber' | 'plum' | 'teal' | 'mint' | 'blocked';
}

function getIstDayNumber(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = Number(parts.find((p) => p.type === 'year')?.value ?? '2026');
  const m = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const d = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function getIstExpiryTimelineMeta(
  member: WalletMemberPass,
  nowMs = Date.now(),
): IstExpiryTimelineMeta {
  if (member.status === 'BLOCKED') {
    return {
      shortDate: member.expiresAtIso ? formatMemberExpiryShort(member.expiresAtIso) : 'Blocked',
      deltaLabel: 'Hold',
      dayDelta: -999,
      isToday: false,
      progressPercent: 0,
      statusPillText: 'Blocked',
      tone: 'blocked',
    };
  }
  if (!member.expiresAtIso) {
    return {
      shortDate: 'No Exp',
      deltaLabel: 'Active',
      dayDelta: 30,
      isToday: false,
      progressPercent: 100,
      statusPillText: 'Active',
      tone: 'mint',
    };
  }

  const expDate = new Date(member.expiresAtIso);
  if (Number.isNaN(expDate.getTime())) {
    return {
      shortDate: '—',
      deltaLabel: '—',
      dayDelta: 0,
      isToday: false,
      progressPercent: 10,
      statusPillText: 'Expiring',
      tone: 'amber',
    };
  }

  const dayDelta = getIstDayNumber(expDate) - getIstDayNumber(new Date(nowMs));
  const shortDate = formatMemberExpiryShort(member.expiresAtIso);

  if (member.status === 'EXPIRED' || expDate.getTime() <= nowMs) {
    const overdueDays = Math.abs(Math.min(dayDelta, 0));
    return {
      shortDate,
      deltaLabel: overdueDays === 0 ? 'Expired' : `-${overdueDays}d`,
      dayDelta,
      isToday: dayDelta === 0,
      progressPercent: 6,
      statusPillText: 'Expired',
      tone: 'crimson',
    };
  }

  if (dayDelta === 0) {
    const hoursLeft = Math.max(1, Math.ceil((expDate.getTime() - nowMs) / 3600_000));
    return {
      shortDate,
      deltaLabel: `${hoursLeft}h left`,
      dayDelta: 0,
      isToday: true,
      progressPercent: 14,
      statusPillText: 'Ends Today',
      tone: 'amber',
    };
  }

  if (dayDelta <= 3) {
    return {
      shortDate,
      deltaLabel: `+${dayDelta}d`,
      dayDelta,
      isToday: false,
      progressPercent: 32,
      statusPillText: `${dayDelta}d Left`,
      tone: 'plum',
    };
  }

  if (dayDelta <= 7) {
    return {
      shortDate,
      deltaLabel: `+${dayDelta}d`,
      dayDelta,
      isToday: false,
      progressPercent: 54,
      statusPillText: `${dayDelta}d Left`,
      tone: 'teal',
    };
  }

  return {
    shortDate,
    deltaLabel: `+${dayDelta}d`,
    dayDelta,
    isToday: false,
    progressPercent: 96,
    statusPillText: 'Renewed',
    tone: 'mint',
  };
}

export function formatMemberExpiryShort(expiresAtIso?: string | null): string {
  if (!expiresAtIso) return '—';
  const date = new Date(expiresAtIso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
  });
}

export function createDefaultWalletSettings(): WalletSettingsConfig {
  return {
    autoRenewalAlertsEnabled: true,
    expiryReminderDays: 7,
    defaultValidityMonths: 12,
    showTxSourceBadge: true,
    topupBonusConfigured: false,
    topupBonusPercent: 0,
    topupBonusMinInr: null,
    updatedAtIso: null,
  };
}

export function createEmptyWalletOverview(): DigitalWalletHomeOverviewResponse {
  return {
    pool: {
      totalWalletPoolInr: 0,
      currency: 'INR',
      eligibleMemberWalletCount: 0,
      registeredMemberCount: 0,
      activeMemberCount: 0,
      expiringSoonMemberCount: 0,
      expiredMemberCount: 0,
      blockedMemberCount: 0,
    },
    members: [],
    totalMembersInFeed: 0,
    recentTransactions: [],
    settings: createDefaultWalletSettings(),
    canEditSettings: false,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const LEGACY_CARD_THEME_MAP: Record<string, WalletMemberCardTheme> = {
  sunset: 'muted_apricot',
  obsidian: 'deep_plum',
  ivory: 'warm_pearl',
  mint: 'soft_mint',
};

export function parseCardTheme(value: unknown): WalletMemberCardTheme {
  const key = typeof value === 'string' ? value.trim() : '';
  if ((WALLET_MEMBER_CARD_THEMES as readonly string[]).includes(key)) {
    return key as WalletMemberCardTheme;
  }
  if (key in LEGACY_CARD_THEME_MAP) {
    return LEGACY_CARD_THEME_MAP[key];
  }
  return 'lavender';
}

function parseMemberStatus(value: unknown): WalletMemberStatus {
  if (
    value === 'EXPIRING_SOON' ||
    value === 'EXPIRED' ||
    value === 'BLOCKED' ||
    value === 'ARCHIVED'
  ) {
    return value;
  }
  return 'ACTIVE';
}

function parseStoredStatus(value: unknown, fallback: WalletMemberStatus): WalletStoredStatus {
  if (value === 'EXPIRED' || value === 'BLOCKED' || value === 'ARCHIVED') return value;
  if (value === 'ACTIVE') return 'ACTIVE';
  if (fallback === 'EXPIRED' || fallback === 'BLOCKED' || fallback === 'ARCHIVED') return fallback;
  return 'ACTIVE';
}

function parseDirection(value: unknown): WalletTransactionDirection {
  return value === 'CREDIT' ? 'CREDIT' : 'DEBIT';
}

function parseTxType(
  value: unknown,
  context?: {
    readonly direction?: WalletTransactionDirection;
    readonly paymentMethod?: unknown;
    readonly sourceType?: unknown;
  },
): WalletTransactionType {
  const raw = String(value || '').trim().toUpperCase();
  const allowed: readonly WalletTransactionType[] = [
    'TOPUP_CASH',
    'TOPUP_UPI',
    'TOPUP_SPLIT',
    'SESSION_FIXED_DEBIT',
    'SESSION_OPEN_DEBIT',
    'BOOKING_DEBIT',
    'POS_BILL_DEBIT',
    'REFUND_CREDIT',
    'ADJUSTMENT_CREDIT',
    'ADJUSTMENT_DEBIT',
    'EXPIRY_FORFEITURE',
  ];
  if (allowed.includes(raw as WalletTransactionType)) {
    return raw as WalletTransactionType;
  }
  const method = String(context?.paymentMethod || '').trim().toUpperCase();
  const source = String(context?.sourceType || '').trim().toUpperCase();
  if (raw === 'OPENING_CREDIT' || raw === 'TOP_UP') {
    return method === 'UPI' ? 'TOPUP_UPI' : 'TOPUP_CASH';
  }
  if (raw === 'BILL_DEBIT') {
    if (source === 'SESSION' || source === 'SESSION_OPEN' || source === 'SESSION_FIXED') {
      return 'SESSION_OPEN_DEBIT';
    }
    if (source === 'BOOKING') {
      return 'BOOKING_DEBIT';
    }
    return 'POS_BILL_DEBIT';
  }
  if (raw === 'REFUND' || raw === 'REVERSAL') {
    return context?.direction === 'CREDIT' ? 'REFUND_CREDIT' : 'ADJUSTMENT_DEBIT';
  }
  if (raw === 'MANUAL_ADJUSTMENT') {
    return context?.direction === 'CREDIT' ? 'ADJUSTMENT_CREDIT' : 'ADJUSTMENT_DEBIT';
  }
  return 'POS_BILL_DEBIT';
}

function parseTxStatus(value: unknown): WalletTransactionStatus {
  if (value === 'PENDING' || value === 'FAILED' || value === 'REVERSED') return value;
  return 'COMPLETED';
}

function parseValidityMonths(value: unknown): WalletValidityMonths {
  const num = Number(value);
  return WALLET_VALIDITY_OPTIONS.includes(num as WalletValidityMonths)
    ? (num as WalletValidityMonths)
    : 12;
}

function resolveRawMemberAvatarUrl(item: Record<string, unknown>): string | null {
  if (typeof item.avatarUrl === 'string' && item.avatarUrl.trim()) {
    return sanitizeWalletAvatarUrl(item.avatarUrl);
  }
  const avatarSource = String(item.avatarSource || '').trim().toUpperCase();
  const avatarPath = typeof item.avatarPath === 'string' ? item.avatarPath.trim() : '';
  const avatarLibraryKey =
    typeof item.avatarLibraryKey === 'string' ? item.avatarLibraryKey.trim() : '';
  if (avatarPath && !avatarPath.includes('..')) {
    const normalized = avatarPath.startsWith('storage:')
      ? avatarPath
      : `storage:rd-member-avatars/${avatarPath}`;
    return sanitizeWalletAvatarUrl(normalized);
  }
  if (avatarSource === 'LIBRARY' && avatarLibraryKey && !avatarLibraryKey.includes('..')) {
    return sanitizeWalletAvatarUrl(`/assets/${avatarLibraryKey.replace(/^\/+/, '')}`);
  }
  return null;
}

export function normalizeWalletMemberPass(raw: unknown): WalletMemberPass | null {
  const item = asObject(raw);
  const id = String(item.id || item.memberUuid || '').trim();
  const fullName = String(item.fullName || '').trim();
  if (!id || !fullName) return null;

  const expiresAtIso =
    typeof item.expiresAt === 'string'
      ? item.expiresAt
      : typeof item.expiresAtIso === 'string'
        ? item.expiresAtIso
        : null;
  const rawStatusField = item.membershipStatus ?? item.status;
  const rawStored = parseStoredStatus(item.storedStatus ?? rawStatusField, parseMemberStatus(rawStatusField));
  const rawStatus = parseMemberStatus(rawStatusField);
  const graceMeta = computeTwoCalendarMonthGraceMeta(expiresAtIso, rawStored);
  const status: WalletMemberStatus =
    rawStatus === 'ACTIVE' && graceMeta.isArchived ? 'ARCHIVED' : rawStatus;

  const storedStatus = parseStoredStatus(item.storedStatus ?? rawStatusField, status);
  const memberCode = String(item.memberId || item.memberCode || id).trim();
  const rawLast4 = String(item.cardLast4 || '').replace(/\D/g, '').slice(-4);
  const fallbackDigits = memberCode.replace(/\D/g, '').slice(-4);
  const cardLast4 = (rawLast4 || fallbackDigits || '0000').padStart(4, '0');

  const rawSharedCount = Number(item.sharedPhoneCardCount ?? 1);
  const sharedPhoneCardCount =
    Number.isFinite(rawSharedCount) && rawSharedCount >= 1 ? Math.trunc(rawSharedCount) : 1;

  const rawPhone =
    typeof item.mobileNumber === 'string' && item.mobileNumber.trim()
      ? item.mobileNumber.trim()
      : typeof item.phone === 'string' && item.phone.trim()
        ? item.phone.trim()
        : null;
  const rawGamer =
    typeof item.gamerTag === 'string'
      ? item.gamerTag
      : typeof item.gamerUsername === 'string'
        ? item.gamerUsername
        : '';
  const cleanGamer = rawGamer.trim().replace(/^@+/, '') || null;
  const balanceRaw = item.walletBalanceInr ?? item.balanceInr;
  const walletStatusRaw = String(item.walletStatus || '').trim().toUpperCase();
  const activatedAtIso =
    typeof item.membershipStartAt === 'string'
      ? item.membershipStartAt
      : typeof item.activatedAtIso === 'string'
        ? item.activatedAtIso
        : null;
  const graceEndsAtIso =
    typeof item.reactivationDeadlineAt === 'string'
      ? item.reactivationDeadlineAt
      : typeof item.graceEndsAtIso === 'string'
        ? item.graceEndsAtIso
        : graceMeta.graceEndsAtIso;
  const updatedAtIso =
    typeof item.updatedAt === 'string'
      ? item.updatedAt
      : typeof item.updatedAtIso === 'string'
        ? item.updatedAtIso
        : typeof item.createdAt === 'string'
          ? item.createdAt
          : new Date(0).toISOString();

  return {
    id,
    memberUuid: id,
    memberCode,
    cardLast4,
    customerId: typeof item.customerId === 'string' && item.customerId.trim() ? item.customerId.trim() : null,
    sharedPhoneCardCount,
    fullName,
    phone: rawPhone,
    email: typeof item.email === 'string' && item.email.trim() ? item.email.trim() : null,
    gamerUsername: cleanGamer,
    avatarUrl: resolveRawMemberAvatarUrl(item),
    cardTheme: parseCardTheme(item.cardTheme),
    status,
    storedStatus,
    balanceInr: Math.max(0, Math.round(Number(balanceRaw) || 0)),
    activatedAtIso,
    expiresAtIso,
    expiredAtIso:
      typeof item.expiredAt === 'string'
        ? item.expiredAt
        : typeof item.expiredAtIso === 'string'
          ? item.expiredAtIso
          : null,
    expiredLockedAmountInr: Math.max(
      0,
      Math.round(Number(item.expiredLockedAmountInr ?? item.expired_locked_amount_inr) || 0),
    ),
    expiredLockedAtIso:
      typeof item.expiredLockedAt === 'string'
        ? item.expiredLockedAt
        : typeof item.expiredLockedAtIso === 'string'
          ? item.expiredLockedAtIso
          : null,
    graceEndsAtIso,
    inGracePeriod:
      typeof item.inGracePeriod === 'boolean' ? item.inGracePeriod : graceMeta.inGracePeriod,
    isArchived:
      typeof item.isArchived === 'boolean' ? item.isArchived : status === 'ARCHIVED',
    isActiveWallet:
      walletStatusRaw ? walletStatusRaw === 'ACTIVE' : item.isActiveWallet !== false,
    updatedAtIso,
  };
}

export function normalizeWalletSettings(raw: unknown): WalletSettingsConfig {
  const obj = asObject(raw);
  const reminderDaysRaw = Number(obj.expiryReminderDays);
  const reminderDays =
    Number.isInteger(reminderDaysRaw) && reminderDaysRaw >= 1 && reminderDaysRaw <= 60
      ? reminderDaysRaw
      : 7;

  return {
    autoRenewalAlertsEnabled:
      typeof obj.autoRenewalAlertsEnabled === 'boolean' ? obj.autoRenewalAlertsEnabled : true,
    expiryReminderDays: reminderDays,
    defaultValidityMonths: parseValidityMonths(obj.defaultValidityMonths),
    showTxSourceBadge: typeof obj.showTxSourceBadge === 'boolean' ? obj.showTxSourceBadge : true,
    topupBonusConfigured: false,
    topupBonusPercent: 0,
    topupBonusMinInr: null,
    updatedAtIso: typeof obj.updatedAtIso === 'string' ? obj.updatedAtIso : null,
  };
}

function normalizeWalletTxEntry(entry: unknown): WalletTransactionRecord | null {
  const item = asObject(entry);
  const id = String(item.transactionId || item.id || '').trim();
  const memberId = String(item.memberUuid || item.memberId || '').trim();
  const memberName = String(item.memberName || '').trim();
  if (!id || !memberId || !memberName) return null;
  const direction = parseDirection(item.direction);
  const rawCanonicalType = item.transactionType ?? item.txType;
  const txType = parseTxType(item.txType ?? item.transactionType, {
    direction,
    paymentMethod: item.paymentMethod,
    sourceType: item.sourceType ?? item.referenceType,
  });
  const prevRaw = item.previousBalanceInr;
  const balanceAfterRaw = item.resultingBalanceInr ?? item.balanceAfterInr;
  const memberCode =
    typeof item.memberId === 'string' && /^RD-\d+/i.test(item.memberId.trim())
      ? item.memberId.trim()
      : String(item.memberCode || memberId).trim();
  const memberAvatarUrl =
    typeof item.memberAvatarUrl === 'string' && item.memberAvatarUrl.trim()
      ? sanitizeWalletAvatarUrl(item.memberAvatarUrl)
      : resolveRawMemberAvatarUrl(item);
  const sourceHint =
    typeof item.sourceType === 'string'
      ? item.sourceType
      : typeof item.referenceType === 'string'
        ? item.referenceType
        : null;
  const resolvedLabel =
    typeof item.txLabel === 'string' && item.txLabel.trim()
      ? item.txLabel.trim()
      : rawCanonicalType
        ? getWalletLedgerDisplayLabel(String(rawCanonicalType), sourceHint)
        : DEFAULT_TX_LABELS[txType];
  return {
    id,
    memberId,
    memberName,
    memberCode,
    memberAvatarUrl,
    direction,
    txType,
    txLabel: resolvedLabel,
    status: parseTxStatus(item.status),
    amountInr: Math.max(0, Math.round(Number(item.amountInr) || 0)),
    previousBalanceInr:
      prevRaw === null || prevRaw === undefined || prevRaw === ''
        ? null
        : Math.max(0, Math.round(Number(prevRaw) || 0)),
    balanceAfterInr:
      balanceAfterRaw === null || balanceAfterRaw === undefined || balanceAfterRaw === ''
        ? null
        : Math.max(0, Math.round(Number(balanceAfterRaw) || 0)),
    paymentMethod: typeof item.paymentMethod === 'string' ? item.paymentMethod : null,
    referenceType:
      typeof item.sourceType === 'string'
        ? item.sourceType
        : typeof item.referenceType === 'string'
          ? item.referenceType
          : null,
    referenceId:
      typeof item.sourceId === 'string'
        ? item.sourceId
        : typeof item.referenceId === 'string'
          ? item.referenceId
          : null,
    referenceLabel:
      typeof item.paymentReference === 'string' && item.paymentReference.trim()
        ? item.paymentReference.trim()
        : typeof item.referenceLabel === 'string' && item.referenceLabel.trim()
          ? item.referenceLabel.trim()
          : typeof item.notes === 'string' && item.notes.trim()
            ? item.notes.trim()
            : null,
    occurredAtIso:
      typeof item.createdAt === 'string'
        ? item.createdAt
        : typeof item.occurredAtIso === 'string'
          ? item.occurredAtIso
          : new Date(0).toISOString(),
  };
}

export function normalizeWalletOverviewResponse(raw: unknown): DigitalWalletHomeOverviewResponse {
  const root = asObject(raw);
  const summaryObj = asObject(root.summary);
  const poolObj = Object.keys(summaryObj).length > 0 ? summaryObj : asObject(root.pool);

  const members: WalletMemberPass[] = Array.isArray(root.members)
    ? root.members
        .map((entry) => normalizeWalletMemberPass(entry))
        .filter((item): item is WalletMemberPass => item !== null)
    : [];

  const totalWalletPoolInr = Math.max(
    0,
    Math.round(Number(poolObj.walletPoolInr ?? poolObj.totalWalletPoolInr) || 0),
  );
  const registeredMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.registeredCount ?? poolObj.registeredMemberCount) || 0),
  );
  const activeMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.activeCount ?? poolObj.activeMemberCount) || 0),
  );
  const expiringSoonMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.expiringSoonCount ?? poolObj.expiringSoonMemberCount) || 0),
  );
  const expiredMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.expiredCount ?? poolObj.expiredMemberCount) || 0),
  );
  const blockedMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.blockedCount ?? poolObj.blockedMemberCount) || 0),
  );
  const archivedMemberCount = Math.max(
    0,
    Math.round(Number(poolObj.archivedCount ?? poolObj.archivedMemberCount) || 0),
  );

  const pool: WalletPoolSummary = {
    totalWalletPoolInr,
    currency: 'INR',
    eligibleMemberWalletCount: Math.max(
      0,
      Math.round(Number(poolObj.eligibleMemberWalletCount ?? activeMemberCount) || 0),
    ),
    registeredMemberCount,
    activeMemberCount,
    expiringSoonMemberCount,
    expiredMemberCount,
    blockedMemberCount,
    archivedMemberCount,
  };

  const rawTxList = Array.isArray(root.transactions)
    ? root.transactions
    : Array.isArray(root.recentTransactions)
      ? root.recentTransactions
      : [];

  const recentTransactions: WalletTransactionRecord[] = rawTxList
    .map((entry) => normalizeWalletTxEntry(entry))
    .filter((item): item is WalletTransactionRecord => item !== null);

  return {
    pool,
    members,
    totalMembersInFeed: Math.max(
      members.length,
      Math.round(Number(root.totalMembersInFeed ?? registeredMemberCount) || 0),
    ),
    recentTransactions,
    settings: normalizeWalletSettings(root.settings),
    canEditSettings: false,
  };
}

export function normalizeWalletMembersListResponse(raw: unknown): WalletMembersListResponse {
  const root = asObject(raw);
  const countsObj = asObject(root.counts);
  const rawList = Array.isArray(root.results)
    ? root.results
    : Array.isArray(root.members)
      ? root.members
      : [];
  const members: WalletMemberPass[] = rawList
    .map((entry) => normalizeWalletMemberPass(entry))
    .filter((item): item is WalletMemberPass => item !== null);

  const totalRaw = root.total ?? root.totalCount;
  const totalCount = Math.max(members.length, Math.round(Number(totalRaw) || 0));

  const hasExplicitCounts = Object.keys(countsObj).length > 0;
  return {
    members,
    totalCount,
    counts: hasExplicitCounts
      ? {
          all: Math.max(0, Math.round(Number(countsObj.all) || 0)),
          active: Math.max(0, Math.round(Number(countsObj.active) || 0)),
          expiringSoon: Math.max(0, Math.round(Number(countsObj.expiringSoon) || 0)),
          expired: Math.max(0, Math.round(Number(countsObj.expired) || 0)),
          blocked: Math.max(0, Math.round(Number(countsObj.blocked) || 0)),
          archived: Math.max(0, Math.round(Number(countsObj.archived) || 0)),
        }
      : {
          all: totalCount,
          active: members.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON').length,
          expiringSoon: members.filter((m) => m.status === 'EXPIRING_SOON').length,
          expired: members.filter((m) => m.status === 'EXPIRED').length,
          blocked: members.filter((m) => m.status === 'BLOCKED').length,
          archived: members.filter((m) => m.status === 'ARCHIVED').length,
        },
  };
}

export function normalizeWalletExpiryQueueResponse(raw: unknown): WalletExpiryQueueResponse {
  const root = asObject(raw);
  const items: WalletMemberPass[] = Array.isArray(root.items)
    ? root.items
        .map((entry) => normalizeWalletMemberPass(entry))
        .filter((item): item is WalletMemberPass => item !== null)
    : [];

  const renewedItems: WalletMemberPass[] = Array.isArray(root.renewedItems)
    ? root.renewedItems
        .map((entry) => normalizeWalletMemberPass(entry))
        .filter((item): item is WalletMemberPass => item !== null)
    : [];

  const archivedItems: WalletMemberPass[] = Array.isArray(root.archivedItems)
    ? root.archivedItems
        .map((entry) => normalizeWalletMemberPass(entry))
        .filter((item): item is WalletMemberPass => item !== null)
    : [];

  const expiringSoonCount = Math.max(
    0,
    Math.round(
      Number(root.expiringSoonCount) ||
        items.filter((item) => item.status === 'EXPIRING_SOON').length,
    ),
  );
  const expiredCount = Math.max(
    0,
    Math.round(
      Number(root.expiredCount) || items.filter((item) => item.status === 'EXPIRED').length,
    ),
  );

  return {
    items,
    renewedItems,
    archivedItems,
    totalCount: Math.max(items.length, Math.round(Number(root.totalCount) || 0)),
    expiringSoonCount,
    expiredCount,
    todayCount: Math.max(
      0,
      Math.round(
        Number(root.todayCount) ||
          items.filter((item) => getIstExpiryTimelineMeta(item).isToday).length,
      ),
    ),
    next7dCount: Math.max(0, Math.round(Number(root.next7dCount) || expiringSoonCount)),
    blockedCount: Math.max(0, Math.round(Number(root.blockedCount) || 0)),
    archivedCount: Math.max(0, Math.round(Number(root.archivedCount) || archivedItems.length)),
    renewedCount: Math.max(0, Math.round(Number(root.renewedCount) || renewedItems.length)),
  };
}

export function normalizeWalletMemberMutationResult(raw: unknown): WalletMemberMutationResult {
  const root = asObject(raw);
  const member = normalizeWalletMemberPass(root.member ?? root);
  if (!member) {
    throw new Error('Backend did not return a valid Digital Wallet member record.');
  }
  return {
    member,
    idempotentReplay: Boolean(root.replayed ?? root.idempotentReplay),
  };
}

export function normalizeLiveWalletTopupResult(
  raw: unknown,
  fallbackMember?: WalletMemberPass | null,
): WalletTopupMutationResult {
  const root = asObject(raw);
  const memberUuid = String(root.memberUuid || fallbackMember?.id || '').trim();
  const transactionId =
    typeof root.transactionId === 'string' && root.transactionId.trim()
      ? root.transactionId.trim()
      : null;
  const amountInr = Math.max(0, Math.round(Number(root.amountInr) || 0));
  const previousBalanceInr = Number.isFinite(Number(root.previousBalanceInr))
    ? Math.max(0, Math.round(Number(root.previousBalanceInr)))
    : null;
  const rawBalanceVal = root.resultingBalanceInr ?? root.balanceInr;
  const balanceInr = Number.isFinite(Number(rawBalanceVal))
    ? Math.max(0, Math.round(Number(rawBalanceVal)))
    : Math.max(0, Math.round(fallbackMember?.balanceInr ?? 0));
  const paymentMethod = String(root.paymentMethod || 'CASH').trim().toUpperCase();
  const paymentReference =
    typeof root.paymentReference === 'string' && root.paymentReference.trim()
      ? root.paymentReference.trim()
      : null;
  const createdAtIso =
    typeof root.createdAt === 'string' && root.createdAt.trim()
      ? root.createdAt.trim()
      : new Date().toISOString();
  const idempotentReplay = Boolean(root.replayed ?? root.idempotentReplay);

  const memberFromPayload = root.member ? normalizeWalletMemberPass(root.member) : null;
  const member: WalletMemberPass | null = memberFromPayload
    ? {
        ...memberFromPayload,
        balanceInr,
        updatedAtIso: createdAtIso,
      }
    : fallbackMember && memberUuid
      ? {
          ...fallbackMember,
          id: memberUuid,
          memberUuid,
          balanceInr,
          updatedAtIso: createdAtIso,
        }
      : null;

  if (!member) {
    throw new Error('Backend did not return a member UUID for the recorded wallet top-up.');
  }

  const txFromPayload = root.transaction ? normalizeWalletTxEntry(root.transaction) : null;
  const transaction: WalletTransactionRecord | null = txFromPayload
    ? txFromPayload
    : transactionId
      ? {
          id: transactionId,
          memberId: member.id,
          memberName: member.fullName,
          memberCode: member.memberCode,
          memberAvatarUrl: member.avatarUrl,
          direction: 'CREDIT',
          txType: paymentMethod === 'UPI' ? 'TOPUP_UPI' : 'TOPUP_CASH',
          txLabel: 'Wallet Top-up',
          status: 'COMPLETED',
          amountInr,
          previousBalanceInr,
          balanceAfterInr: balanceInr,
          paymentMethod,
          referenceType: 'MANUAL_TOPUP',
          referenceId: paymentReference,
          referenceLabel: paymentReference,
          occurredAtIso: createdAtIso,
        }
      : null;

  return {
    member,
    transaction,
    idempotentReplay,
    transactionId,
    previousBalanceInr,
    amountInr,
    paymentMethod,
    paymentReference,
    createdAtIso,
  };
}

export function normalizeWalletTopupMutationResult(raw: unknown): WalletTopupMutationResult {
  const root = asObject(raw);
  if ('memberUuid' in root && ('balanceInr' in root || 'transactionId' in root) && !root.member) {
    return normalizeLiveWalletTopupResult(raw);
  }
  const member = normalizeWalletMemberPass(root.member ?? root);
  if (!member) {
    throw new Error('Backend did not return an updated Digital Wallet member record.');
  }
  const transaction = root.transaction ? normalizeWalletTxEntry(root.transaction) : null;
  return {
    member,
    transaction,
    idempotentReplay: Boolean(root.replayed ?? root.idempotentReplay),
    transactionId: transaction?.id ?? null,
    previousBalanceInr: transaction?.previousBalanceInr ?? null,
    amountInr: transaction?.amountInr ?? null,
    paymentMethod: transaction?.paymentMethod ?? null,
    paymentReference: transaction?.referenceLabel ?? null,
    createdAtIso: transaction?.occurredAtIso ?? null,
  };
}

export function normalizeWalletPhoneLookupResult(raw: unknown): WalletPhoneLookupResult {
  const root = asObject(raw);
  const phone = String(root.phone || '').replace(/\D/g, '');
  const cards: WalletMemberPass[] = Array.isArray(root.cards)
    ? root.cards
        .map((entry) => normalizeWalletMemberPass(entry))
        .filter((item): item is WalletMemberPass => item !== null)
    : [];
  const customers: WalletCustomerMatchSummary[] = Array.isArray(root.customers)
    ? root.customers
        .map((entry): WalletCustomerMatchSummary | null => {
          const item = asObject(entry);
          const customerId = String(item.customerId || '').trim();
          const fullName = String(item.fullName || '').trim();
          if (!customerId || !fullName) return null;
          return {
            customerId,
            fullName,
            phone: String(item.phone || phone).replace(/\D/g, ''),
            email: typeof item.email === 'string' && item.email.trim() ? item.email.trim() : null,
            cardCount: Math.max(0, Math.round(Number(item.cardCount) || 0)),
          };
        })
        .filter((item): item is WalletCustomerMatchSummary => item !== null)
    : [];

  return {
    phone,
    matchingCardsCount: Math.max(cards.length, Math.round(Number(root.matchingCardsCount) || 0)),
    customers,
    cards,
  };
}

const AUDIT_ACTIONS = new Set([
  'MEMBER_CREATED',
  'MEMBER_REACTIVATED',
  'MEMBER_STATUS_CHANGED',
  'MEMBER_AVATAR_UPDATED',
  'MEMBER_PROFILE_UPDATED',
  'CARD_REPLACED',
  'MEMBERSHIP_EXPIRED',
  'BALANCE_EXPIRED_LOCKED',
  'WALLET_TOPUP',
  'WALLET_DEDUCTION',
  'IDEMPOTENT_REPLAY',
  'RECORD_LINKED',
  'LINK_CONFLICT_RESOLVED',
  'POS_BILL_VOIDED',
  'SESSION_BILL_VOIDED',
  'SESSION_DELETED',
  'BOOKING_CANCELLED',
  'BILL_DEBIT',
]);

export function formatActualPlaySeconds(seconds: number | null | undefined): string {
  const safe = Math.max(0, Math.round(Number(seconds) || 0));
  if (safe < 60) return `${safe}s`;
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function normalizeFoodItemEntry(raw: unknown): import('@rd-dashboard/shared').WalletMemberFoodItem | null {
  const obj = asObject(raw);
  const foodItemId = String(obj.foodItemId || '').trim();
  const foodName = String(obj.foodName || '').trim();
  if (!foodItemId && !foodName) return null;
  const sourceKindRaw = String(obj.sourceKind || 'POS_BILL').trim().toUpperCase();
  const validKinds = ['POS_BILL', 'SESSION_BILL', 'PENDING_SESSION', 'PENDING_PRICE_APPROVAL', 'BOOKING_PENDING', 'BOOKING_CANCELLED'];
  return {
    sourceKind: (validKinds.includes(sourceKindRaw) ? sourceKindRaw : 'POS_BILL') as import('@rd-dashboard/shared').WalletMemberFoodItem['sourceKind'],
    sourceId: String(obj.sourceId || ''),
    sourceLabel: String(obj.sourceLabel || ''),
    sessionId: typeof obj.sessionId === 'string' && obj.sessionId ? obj.sessionId : null,
    bookingId: typeof obj.bookingId === 'string' && obj.bookingId ? obj.bookingId : null,
    businessDate: typeof obj.businessDate === 'string' && obj.businessDate ? obj.businessDate : null,
    stationName: typeof obj.stationName === 'string' && obj.stationName ? obj.stationName : null,
    foodItemId: foodItemId || foodName,
    foodName: foodName || foodItemId,
    categoryName: String(obj.categoryName || 'Food'),
    itemType: String(obj.itemType || '').toUpperCase() === 'ADD_ON' ? 'ADD_ON' : 'FOOD',
    sourceType: String(obj.sourceType || 'RUNNING_SESSION'),
    bookingQuantity: Math.max(0, Math.round(Number(obj.bookingQuantity) || 0)),
    sessionQuantity: Math.max(0, Math.round(Number(obj.sessionQuantity) || 0)),
    quantity: Math.max(0, Math.round(Number(obj.quantity) || 0)),
    unitPriceInr: Number.isFinite(Number(obj.unitPriceInr)) && obj.unitPriceInr !== null ? Math.round(Number(obj.unitPriceInr)) : null,
    lineTotalInr: Number.isFinite(Number(obj.lineTotalInr)) && obj.lineTotalInr !== null ? Math.round(Number(obj.lineTotalInr)) : null,
    isBilled: obj.isBilled === true,
    isPendingPrice: obj.isPendingPrice === true,
    timestampIso: typeof obj.timestampIso === 'string' && obj.timestampIso ? obj.timestampIso : new Date(0).toISOString(),
  };
}

function normalizeFoodEventEntry(raw: unknown): import('@rd-dashboard/shared').WalletMemberFoodEventItem | null {
  const obj = asObject(raw);
  const id = String(obj.id || '').trim();
  if (!id) return null;
  const actionRaw = String(obj.actionKind || 'UPDATED').trim().toUpperCase();
  const validActions = ['CREATED', 'ADDED', 'REPLACED', 'REMOVED', 'UPDATED'];
  return {
    id,
    sessionId: String(obj.sessionId || ''),
    stationName: typeof obj.stationName === 'string' && obj.stationName ? obj.stationName : null,
    tokenDisplay: typeof obj.tokenDisplay === 'string' && obj.tokenDisplay ? obj.tokenDisplay : null,
    saveMode: String(obj.saveMode || 'SET').toUpperCase() === 'ADD' ? 'ADD' : 'SET',
    actionKind: (validActions.includes(actionRaw) ? actionRaw : 'UPDATED') as import('@rd-dashboard/shared').WalletMemberFoodEventItem['actionKind'],
    submittedItems: Array.isArray(obj.submittedItems) ? (obj.submittedItems as Readonly<Record<string, unknown>>[]) : [],
    resultingOrders: Array.isArray(obj.resultingOrders) ? (obj.resultingOrders as Readonly<Record<string, unknown>>[]) : [],
    actorUid: String(obj.actorUid || ''),
    createdAtIso: typeof obj.createdAtIso === 'string' && obj.createdAtIso ? obj.createdAtIso : new Date(0).toISOString(),
  };
}

export function normalizeWalletMemberProfileResponse(raw: unknown): WalletMemberProfileResponse {
  const root = asObject(raw);
  const member = normalizeWalletMemberPass(root.member);
  if (!member) {
    throw new Error('Backend did not return a valid Digital Wallet member profile.');
  }

  const transactions: WalletTransactionRecord[] = Array.isArray(root.transactions)
    ? root.transactions
        .map((entry) => normalizeWalletTxEntry(entry))
        .filter((item): item is WalletTransactionRecord => item !== null)
    : [];

  const audits: WalletMemberAuditEntry[] = Array.isArray(root.audits)
    ? root.audits
        .map((entry): WalletMemberAuditEntry | null => {
          const item = asObject(entry);
          const id = String(item.id || '').trim();
          const actionRaw = String(item.actionType || item.eventType || '').trim();
          if (!id || !AUDIT_ACTIONS.has(actionRaw)) return null;
          const beforeState = asObject(item.beforeState);
          const afterState = asObject(item.afterState);
          const rawMonths = item.validityMonths ?? afterState.validityMonths;
          const validityMonths =
            typeof rawMonths === 'number' && Number.isFinite(rawMonths)
              ? rawMonths
              : typeof rawMonths === 'string' && /^\d+$/.test(rawMonths)
                ? Number(rawMonths)
                : null;
          const prevStatusRaw = item.previousStatus ?? beforeState.membershipStatus;
          const newStatusRaw = item.newStatus ?? afterState.membershipStatus;
          const prevExpRaw = item.previousExpiresAtIso ?? beforeState.expiresAt;
          const newExpRaw =
            item.newExpiresAtIso ?? afterState.newExpiresAt ?? afterState.expiresAt;
          return {
            id,
            actionType: actionRaw as WalletMemberAuditEntry['actionType'],
            validityMonths,
            previousStatus:
              prevStatusRaw === 'ACTIVE' ||
              prevStatusRaw === 'EXPIRED' ||
              prevStatusRaw === 'BLOCKED' ||
              prevStatusRaw === 'ARCHIVED'
                ? prevStatusRaw
                : null,
            newStatus:
              newStatusRaw === 'ACTIVE' ||
              newStatusRaw === 'EXPIRED' ||
              newStatusRaw === 'BLOCKED' ||
              newStatusRaw === 'ARCHIVED'
                ? newStatusRaw
                : null,
            previousExpiresAtIso:
              typeof prevExpRaw === 'string' && prevExpRaw ? prevExpRaw : null,
            newExpiresAtIso: typeof newExpRaw === 'string' && newExpRaw ? newExpRaw : null,
            reason: typeof item.reason === 'string' ? item.reason : null,
            createdAtIso:
              typeof item.createdAtIso === 'string'
                ? item.createdAtIso
                : typeof item.createdAt === 'string'
                  ? item.createdAt
                  : new Date(0).toISOString(),
          };
        })
        .filter((item): item is WalletMemberAuditEntry => item !== null)
    : [];

  const bills: PosBill[] = Array.isArray(root.bills)
    ? root.bills.filter((entry): entry is PosBill => Boolean(entry && typeof entry === 'object'))
    : [];

  const rawHistoryList = Array.isArray(root.historyItems)
    ? root.historyItems
    : Array.isArray(root.history)
      ? root.history
      : [];

  const historyItems: WalletMemberHistoryItem[] = rawHistoryList
    .map((entry) => normalizeWalletMemberHistoryItem(entry))
    .filter((item): item is WalletMemberHistoryItem => item !== null);

  const sessionBills = Array.isArray(root.sessionBills)
    ? root.sessionBills.filter(
        (entry): entry is import('@rd-dashboard/shared').SessionBill => Boolean(entry && typeof entry === 'object'),
      )
    : [];

  const voidedBills = Array.isArray(root.voidedBills)
    ? root.voidedBills.filter(
        (entry): entry is import('@rd-dashboard/shared').WalletMemberVoidedBillRecord => Boolean(entry && typeof entry === 'object'),
      )
    : [];

  const foodItems = Array.isArray(root.foodItems)
    ? root.foodItems
        .map((entry) => normalizeFoodItemEntry(entry))
        .filter((item): item is import('@rd-dashboard/shared').WalletMemberFoodItem => item !== null)
    : [];

  const foodOrderEvents = Array.isArray(root.foodOrderEvents)
    ? root.foodOrderEvents
        .map((entry) => normalizeFoodEventEntry(entry))
        .filter((item): item is import('@rd-dashboard/shared').WalletMemberFoodEventItem => item !== null)
    : [];

  const linked = asObject(root.linkedActivity && typeof root.linkedActivity === 'object' ? root.linkedActivity : root.summary);
  return {
    member,
    transactions,
    audits,
    bills,
    sessionBills,
    voidedBills,
    foodItems,
    foodOrderEvents,
    historyItems,
    linkedActivity: {
      posBillsCount: Math.max(0, Math.round(Number(linked.posBillsCount) || 0)),
      sessionsCount: Math.max(0, Math.round(Number(linked.sessionsCount) || 0)),
      completedSessionsCount: Math.max(0, Math.round(Number(linked.completedSessionsCount) || 0)),
      activeSessionsCount: Math.max(0, Math.round(Number(linked.activeSessionsCount) || 0)),
      bookingsCount: Math.max(0, Math.round(Number(linked.bookingsCount) || 0)),
      sessionBillsCount: Math.max(0, Math.round(Number(linked.sessionBillsCount) || 0)),
      gameMinutesTotal: Math.max(0, Math.round(Number(linked.gameMinutesTotal) || 0)),
      todayGameMinutes: Math.max(0, Math.round(Number(linked.todayGameMinutes) || 0)),
      actualPlaySecondsTotal: Math.max(0, Math.round(Number(linked.actualPlaySecondsTotal) || 0)),
      todayActualPlaySeconds: Math.max(0, Math.round(Number(linked.todayActualPlaySeconds) || 0)),
      plannedGameMinutesTotal: Math.max(0, Math.round(Number(linked.plannedGameMinutesTotal) || 0)),
      lastStationLabel:
        typeof linked.lastStationLabel === 'string' ? linked.lastStationLabel : null,
      sessionGameplayInr: Math.max(0, Math.round(Number(linked.sessionGameplayInr ?? linked.sessionGameplayBilledInr) || 0)),
      sessionFoodBilledInr: Math.max(0, Math.round(Number(linked.sessionFoodBilledInr) || 0)),
      sessionBilledRevenueInr: Math.max(0, Math.round(Number(linked.sessionBilledRevenueInr) || 0)),
      posBilledRevenueInr: Math.max(0, Math.round(Number(linked.posBilledRevenueInr) || 0)),
      posSetupBilledInr: Math.max(0, Math.round(Number(linked.posSetupBilledInr) || 0)),
      posFoodBilledInr: Math.max(0, Math.round(Number(linked.posFoodBilledInr) || 0)),
      totalBilledRevenueInr: Math.max(0, Math.round(Number(linked.totalBilledRevenueInr) || 0)),
      billedFoodAmountInr: Math.max(0, Math.round(Number(linked.billedFoodAmountInr ?? linked.foodSpentInr) || 0)),
      pendingFoodAmountInr: Math.max(0, Math.round(Number(linked.pendingFoodAmountInr) || 0)),
      billedFoodUnitsTotal: Math.max(0, Math.round(Number(linked.billedFoodUnitsTotal) || 0)),
      pendingFoodUnitsTotal: Math.max(0, Math.round(Number(linked.pendingFoodUnitsTotal) || 0)),
      pendingFoodOrdersCount: Math.max(0, Math.round(Number(linked.pendingFoodOrdersCount) || 0)),
      pendingFoodPriceCount: Math.max(0, Math.round(Number(linked.pendingFoodPriceCount) || 0)),
      foodOrdersCount: Math.max(0, Math.round(Number(linked.foodOrdersCount) || 0)),
      foodSpentInr: Math.max(0, Math.round(Number(linked.foodSpentInr ?? linked.billedFoodAmountInr) || 0)),
      totalCashPaidInr: Math.max(0, Math.round(Number(linked.totalCashPaidInr) || 0)),
      totalUpiPaidInr: Math.max(0, Math.round(Number(linked.totalUpiPaidInr) || 0)),
      totalWalletPaidOnBillsInr: Math.max(0, Math.round(Number(linked.totalWalletPaidOnBillsInr) || 0)),
      totalDueOnBillsInr: Math.max(0, Math.round(Number(linked.totalDueOnBillsInr) || 0)),
      totalTopupsInr: Math.max(0, Math.round(Number(linked.totalTopupsInr) || 0)),
      totalWalletDebitsInr: Math.max(0, Math.round(Number(linked.totalWalletDebitsInr) || 0)),
      totalWalletReversalsInr: Math.max(0, Math.round(Number(linked.totalWalletReversalsInr) || 0)),
      netWalletDebitsInr: Math.max(0, Math.round(Number(linked.netWalletDebitsInr) || 0)),
      voidedPosBillsCount: Math.max(0, Math.round(Number(linked.voidedPosBillsCount) || 0)),
      voidedPosAmountInr: Math.max(0, Math.round(Number(linked.voidedPosAmountInr) || 0)),
      voidedSessionBillsCount: Math.max(0, Math.round(Number(linked.voidedSessionBillsCount) || 0)),
      voidedSessionAmountInr: Math.max(0, Math.round(Number(linked.voidedSessionAmountInr) || 0)),
    },
  };
}

export function normalizeWalletMemberHistoryItem(raw: unknown): WalletMemberHistoryItem | null {
  const item = asObject(raw);
  const recordId = String(item.recordId || '').trim();
  if (!recordId) return null;
  const rawType = String(item.recordType || '').trim().toUpperCase();
  const recordType: WalletMemberHistoryRecordType =
    rawType === 'SESSION'
      ? 'SESSION'
      : rawType === 'BOOKING'
        ? 'BOOKING'
        : rawType === 'VOIDED_POS_BILL'
          ? 'VOIDED_POS_BILL'
          : 'POS_BILL';

  return {
    recordType,
    recordId,
    referenceCode: String(item.referenceCode || item.billNumber || item.tokenDisplay || recordId).trim(),
    billNumber: typeof item.billNumber === 'string' && item.billNumber ? item.billNumber : null,
    bookingId: typeof item.bookingId === 'string' && item.bookingId ? item.bookingId : null,
    sessionId: typeof item.sessionId === 'string' && item.sessionId ? item.sessionId : null,
    sessionBillId:
      typeof item.sessionBillId === 'string' && item.sessionBillId ? item.sessionBillId : null,
    businessDate: typeof item.businessDate === 'string' && item.businessDate ? item.businessDate : null,
    tokenDisplay: typeof item.tokenDisplay === 'string' && item.tokenDisplay ? item.tokenDisplay : null,
    stationLabel: typeof item.stationLabel === 'string' && item.stationLabel
      ? item.stationLabel
      : typeof item.stationName === 'string' && item.stationName
        ? item.stationName
        : null,
    stationName: typeof item.stationName === 'string' && item.stationName ? item.stationName : null,
    setupTitle: typeof item.setupTitle === 'string' && item.setupTitle
      ? item.setupTitle
      : typeof item.setupSummary === 'string' && item.setupSummary
        ? item.setupSummary
        : null,
    customerName: typeof item.customerName === 'string' && item.customerName ? item.customerName : null,
    customerPhone: typeof item.customerPhone === 'string' && item.customerPhone ? item.customerPhone : null,
    playerCount: Number.isFinite(Number(item.playerCount)) && item.playerCount !== null ? Math.round(Number(item.playerCount)) : null,
    activityKind: typeof item.activityKind === 'string' && item.activityKind ? item.activityKind : null,
    gameplayAmountInr: Math.max(0, Math.round(Number(item.gameplayAmountInr) || 0)),
    foodSubtotalInr: Math.max(0, Math.round(Number(item.foodSubtotalInr ?? item.foodAmountInr) || 0)),
    foodAmountInr: Math.max(0, Math.round(Number(item.foodAmountInr ?? item.foodSubtotalInr) || 0)),
    totalAmountInr: Math.max(0, Math.round(Number(item.totalAmountInr) || 0)),
    cashAmountInr: Number.isFinite(Number(item.cashAmountInr)) && item.cashAmountInr !== null ? Math.round(Number(item.cashAmountInr)) : null,
    upiAmountInr: Number.isFinite(Number(item.upiAmountInr)) && item.upiAmountInr !== null ? Math.round(Number(item.upiAmountInr)) : null,
    walletAmountInr: Number.isFinite(Number(item.walletAmountInr)) && item.walletAmountInr !== null ? Math.round(Number(item.walletAmountInr)) : null,
    amountDueInr: Number.isFinite(Number(item.amountDueInr)) && item.amountDueInr !== null ? Math.round(Number(item.amountDueInr)) : null,
    foodItemsCount: Math.max(0, Math.round(Number(item.foodItemsCount) || 0)),
    plannedDurationMinutes: Number.isFinite(Number(item.plannedDurationMinutes)) && item.plannedDurationMinutes !== null
      ? Math.max(0, Math.round(Number(item.plannedDurationMinutes)))
      : null,
    actualPlayedSeconds: Number.isFinite(Number(item.actualPlayedSeconds)) && item.actualPlayedSeconds !== null
      ? Math.max(0, Math.round(Number(item.actualPlayedSeconds)))
      : null,
    segmentPlayedSeconds: Number.isFinite(Number(item.segmentPlayedSeconds)) && item.segmentPlayedSeconds !== null
      ? Math.max(0, Math.round(Number(item.segmentPlayedSeconds)))
      : null,
    totalPauseSeconds: Number.isFinite(Number(item.totalPauseSeconds)) && item.totalPauseSeconds !== null
      ? Math.max(0, Math.round(Number(item.totalPauseSeconds)))
      : null,
    extensionMinutes: Number.isFinite(Number(item.extensionMinutes)) && item.extensionMinutes !== null
      ? Math.max(0, Math.round(Number(item.extensionMinutes)))
      : null,
    transferCount: Number.isFinite(Number(item.transferCount)) && item.transferCount !== null
      ? Math.max(0, Math.round(Number(item.transferCount)))
      : null,
    originSessionId: typeof item.originSessionId === 'string' && item.originSessionId ? item.originSessionId : null,
    parentSessionId: typeof item.parentSessionId === 'string' && item.parentSessionId ? item.parentSessionId : null,
    actualStartTimeIso: typeof item.actualStartTimeIso === 'string' && item.actualStartTimeIso ? item.actualStartTimeIso : null,
    scheduledStartTimeIso: typeof item.scheduledStartTimeIso === 'string' && item.scheduledStartTimeIso ? item.scheduledStartTimeIso : null,
    segmentStartTimeIso: typeof item.segmentStartTimeIso === 'string' && item.segmentStartTimeIso ? item.segmentStartTimeIso : null,
    actualEndTimeIso: typeof item.actualEndTimeIso === 'string' && item.actualEndTimeIso ? item.actualEndTimeIso : null,
    plannedEndTimeIso: typeof item.plannedEndTimeIso === 'string' && item.plannedEndTimeIso ? item.plannedEndTimeIso : null,
    paymentMode: typeof item.paymentMode === 'string' && item.paymentMode ? item.paymentMode : null,
    paymentStatus:
      typeof item.paymentStatus === 'string' && item.paymentStatus ? item.paymentStatus : null,
    status: String(item.status || 'UNKNOWN').trim().toUpperCase(),
    isVoided: item.isVoided === true,
    voidReason: typeof item.voidReason === 'string' && item.voidReason ? item.voidReason : null,
    voidedAtIso: typeof item.voidedAtIso === 'string' && item.voidedAtIso ? item.voidedAtIso : null,
    refundMethod: typeof item.refundMethod === 'string' && item.refundMethod ? item.refundMethod : null,
    refundCashInr: Math.max(0, Math.round(Number(item.refundCashInr) || 0)),
    refundUpiInr: Math.max(0, Math.round(Number(item.refundUpiInr) || 0)),
    refundWalletInr: Math.max(0, Math.round(Number(item.refundWalletInr) || 0)),
    advanceRefundStatus: typeof item.advanceRefundStatus === 'string' && item.advanceRefundStatus ? item.advanceRefundStatus : null,
    advancePaidInr: Number.isFinite(Number(item.advancePaidInr)) && item.advancePaidInr !== null ? Math.round(Number(item.advancePaidInr)) : null,
    foodItems: Array.isArray(item.foodItems)
      ? item.foodItems
          .map((f) => normalizeFoodItemEntry(f))
          .filter((f): f is import('@rd-dashboard/shared').WalletMemberFoodItem => f !== null)
      : [],
    foodOrderEvents: Array.isArray(item.foodOrderEvents)
      ? item.foodOrderEvents
          .map((e) => normalizeFoodEventEntry(e))
          .filter((e): e is import('@rd-dashboard/shared').WalletMemberFoodEventItem => e !== null)
      : [],
    posBill: item.posBill && typeof item.posBill === 'object' ? (item.posBill as PosBill) : null,
    sessionBill: item.sessionBill && typeof item.sessionBill === 'object' ? (item.sessionBill as import('@rd-dashboard/shared').SessionBill) : null,
    pendingFoodBill: item.pendingFoodBill && typeof item.pendingFoodBill === 'object' ? (item.pendingFoodBill as import('@rd-dashboard/shared').SessionPendingFoodBill) : null,
    occurredAtIso:
      typeof item.occurredAtIso === 'string' && item.occurredAtIso
        ? item.occurredAtIso
        : typeof item.occurredAt === 'string' && item.occurredAt
          ? item.occurredAt
          : new Date(0).toISOString(),
  };
}

export function normalizeWalletMemberHistoryResponse(raw: unknown): WalletMemberHistoryResponse {
  const root = asObject(raw);
  const items: WalletMemberHistoryItem[] = Array.isArray(root.items)
    ? root.items
        .map((entry) => normalizeWalletMemberHistoryItem(entry))
        .filter((item): item is WalletMemberHistoryItem => item !== null)
    : [];
  const totalCount = Math.max(items.length, Math.round(Number(root.totalCount) || 0));
  const limit = Math.max(1, Math.round(Number(root.limit) || 50));
  const offset = Math.max(0, Math.round(Number(root.offset) || 0));

  return {
    ok: root.ok !== false,
    memberId: String(root.memberId || '').trim(),
    memberCode: String(root.memberCode || '').trim(),
    totalCount,
    limit,
    offset,
    hasMore:
      typeof root.hasMore === 'boolean' ? root.hasMore : offset + items.length < totalCount,
    items,
  };
}
