export const WALLET_NUMPAD_MAX_INR = 50_000;

export interface WalletNumpadQuickPreset {
  readonly id: string;
  readonly label: string;
  readonly deltaInr: number;
}

export const WALLET_NUMPAD_ADD_PRESETS: readonly WalletNumpadQuickPreset[] = [
  { id: 'add-100', label: '+₹100', deltaInr: 100 },
  { id: 'add-200', label: '+₹200', deltaInr: 200 },
  { id: 'add-500', label: '+₹500', deltaInr: 500 },
  { id: 'add-1000', label: '+₹1,000', deltaInr: 1000 },
];

export type WalletNumpadKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '00'
  | 'BACKSPACE'
  | 'CLEAR';

export function sanitizeNumpadAmount(value: unknown, maxInr: number = WALLET_NUMPAD_MAX_INR): number {
  const cap = Math.max(0, Math.trunc(maxInr));
  const rawNum = Number(value);
  if (!Number.isFinite(rawNum) || rawNum <= 0) return 0;
  return Math.min(cap, Math.trunc(rawNum));
}

export function numpadAmountToDigits(value: number, maxInr: number = WALLET_NUMPAD_MAX_INR): string {
  const safe = sanitizeNumpadAmount(value, maxInr);
  return safe === 0 ? '0' : String(safe);
}

export function digitsToNumpadAmount(digits: string, maxInr: number = WALLET_NUMPAD_MAX_INR): number {
  const clean = String(digits || '').replace(/\D/g, '');
  if (!clean) return 0;
  return sanitizeNumpadAmount(Number.parseInt(clean, 10), maxInr);
}

export function applyWalletNumpadKey(
  currentDigits: string,
  key: WalletNumpadKey,
  maxInr: number = WALLET_NUMPAD_MAX_INR,
): { readonly digits: string; readonly amountInr: number; readonly capped: boolean } {
  const cap = Math.max(0, Math.trunc(maxInr));
  const normalizedCurrent = String(currentDigits || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '') || '0';

  if (key === 'CLEAR') {
    return { digits: '0', amountInr: 0, capped: false };
  }

  if (key === 'BACKSPACE') {
    if (normalizedCurrent.length <= 1) {
      return { digits: '0', amountInr: 0, capped: false };
    }
    const nextDigits = normalizedCurrent.slice(0, -1) || '0';
    return {
      digits: nextDigits,
      amountInr: digitsToNumpadAmount(nextDigits, cap),
      capped: false,
    };
  }

  if (normalizedCurrent === '0' && (key === '0' || key === '00')) {
    return { digits: '0', amountInr: 0, capped: false };
  }

  const candidateRaw = normalizedCurrent === '0' ? key : `${normalizedCurrent}${key}`;
  const candidateNum = Number.parseInt(candidateRaw, 10);
  if (!Number.isFinite(candidateNum)) {
    return {
      digits: String(cap),
      amountInr: cap,
      capped: true,
    };
  }

  if (candidateNum > cap) {
    return {
      digits: String(cap),
      amountInr: cap,
      capped: true,
    };
  }

  return {
    digits: String(candidateNum),
    amountInr: candidateNum,
    capped: false,
  };
}

export function applyWalletNumpadPresetDelta(
  currentDigits: string,
  deltaInr: number,
  maxInr: number = WALLET_NUMPAD_MAX_INR,
): { readonly digits: string; readonly amountInr: number; readonly capped: boolean } {
  const cap = Math.max(0, Math.trunc(maxInr));
  const currentAmount = digitsToNumpadAmount(currentDigits, cap);
  const delta = Math.max(0, Math.trunc(Number(deltaInr) || 0));
  const nextRaw = currentAmount + delta;
  const capped = nextRaw > cap;
  const nextAmount = Math.min(cap, nextRaw);
  return {
    digits: String(nextAmount),
    amountInr: nextAmount,
    capped,
  };
}

export function formatNumpadDisplayInr(amountInr: number): string {
  const safe = Math.max(0, Math.trunc(Number(amountInr) || 0));
  return `₹${safe.toLocaleString('en-IN')}`;
}
