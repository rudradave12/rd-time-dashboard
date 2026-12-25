import type { WalletMemberPass } from '@rd-dashboard/shared';

/**
 * Normalizes a phone string to digits only and strips a leading Indian `91`
 * country code when 12 digits are present so formatted numbers match reliably.
 */
export function normalizeWalletPhoneDigits(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D+/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

/**
 * Normalizes a gamer tag / username for case-insensitive comparison while
 * stripping any leading `@` symbols and surrounding whitespace.
 */
export function normalizeWalletGamerTag(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

export function formatWalletGamerTagDisplay(raw: string | null | undefined): string | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^@+/, '');
  return cleaned ? `@${cleaned}` : null;
}

/**
 * Case-insensitive member match mirroring the PostgreSQL search RPC
 * (`rd_list_wallet_members` / `rd_search_wallet_members`):
 * - Full member name (case-insensitive substring)
 * - Gamer tag / username (case-insensitive, `@`-normalized — never matched against name)
 * - Public Member ID (case-insensitive exact/prefix/substring)
 * - Normalized mobile number (digits only; handles `+91`, spaces, dashes)
 * - Email (case-insensitive substring)
 * Returns individual cards without ever merging balances across shared phone numbers.
 */
export function matchesWalletMemberSearch(member: WalletMemberPass, rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;

  const lower = trimmed.toLowerCase();
  const gamerQuery = normalizeWalletGamerTag(trimmed);
  const phoneDigits = normalizeWalletPhoneDigits(trimmed);

  if (member.fullName.toLowerCase().includes(lower)) return true;
  if (member.memberCode.toLowerCase().includes(lower)) return true;

  if (gamerQuery && member.gamerUsername) {
    if (normalizeWalletGamerTag(member.gamerUsername).includes(gamerQuery)) return true;
  }

  if (phoneDigits.length >= 3 && member.phone) {
    if (normalizeWalletPhoneDigits(member.phone).includes(phoneDigits)) return true;
  }

  if (member.email && member.email.toLowerCase().includes(lower)) return true;

  return false;
}

export function filterAndRankWalletMembers(
  members: readonly WalletMemberPass[],
  rawQuery: string,
  limit: number = 16,
): WalletMemberPass[] {
  const trimmed = rawQuery.trim();
  const lower = trimmed.toLowerCase();
  const gamerQuery = normalizeWalletGamerTag(trimmed);
  const phoneDigits = normalizeWalletPhoneDigits(trimmed);

  const rankOf = (member: WalletMemberPass): number => {
    if (!trimmed) return 10;
    const codeLower = member.memberCode.toLowerCase();
    const nameLower = member.fullName.toLowerCase();
    const gamerNorm = normalizeWalletGamerTag(member.gamerUsername);
    const memberPhoneDigits = normalizeWalletPhoneDigits(member.phone);

    if (codeLower === lower) return 0;
    if (gamerQuery && gamerNorm && gamerNorm === gamerQuery) return 1;
    if (phoneDigits.length >= 7 && memberPhoneDigits === phoneDigits) return 2;
    if (codeLower.startsWith(lower)) return 3;
    if (nameLower.startsWith(lower)) return 4;
    if (gamerQuery && gamerNorm && gamerNorm.startsWith(gamerQuery)) return 5;
    return 6;
  };

  return members
    .filter((m) => matchesWalletMemberSearch(m, trimmed))
    .slice()
    .sort((a, b) => rankOf(a) - rankOf(b) || a.memberCode.localeCompare(b.memberCode))
    .slice(0, Math.max(1, limit));
}
