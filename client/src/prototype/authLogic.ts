/**
 * Pure client-side validation & presentation helpers for Screen 1
 * (Pre-Login Welcome & Staff Login).
 *
 * Production Firebase Auth (`DashboardAccessGate.tsx` & `services/firebase.ts`)
 * remains 100% untouched. Mock credentials and mock claim fixtures live
 * exclusively in `authLogic.test.ts` and are never bundled into runtime code.
 */

export interface WelcomeSlide {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly subtitle: string;
  readonly highlightTag: string;
}

export const WELCOME_SLIDES: readonly WelcomeSlide[] = [
  {
    id: 'overview',
    label: 'Slide 1: Overview',
    title: 'Welcome to RD Time Dashboard',
    subtitle:
      'Run live station timers, manage bookings, and settle food & POS bills in one calm workspace.',
    highlightTag: 'All-in-One Lounge Control',
  },
  {
    id: 'timers',
    label: 'Slide 2: Timers',
    title: 'Accurate Fixed & Open Timers',
    subtitle:
      'Track every PS5 lounge, PC arena, and VIP booth with instant +30m extensions and alerts.',
    highlightTag: 'Server-Anchored Precision',
  },
  {
    id: 'food-pos',
    label: 'Slide 3: Food & POS',
    title: 'Integrated Food & POS Billing',
    subtitle:
      'Attach kitchen orders to active stations or check out walk-in guests in seconds.',
    highlightTag: 'Instant Thermal Receipts',
  },
] as const;

export interface LoginCredentials {
  readonly email: string;
  readonly password: string;
}

export interface LoginValidationResult {
  readonly valid: boolean;
  readonly emailError: string | null;
  readonly passwordError: string | null;
}

export interface LoginSubmitResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface LoginHelpTopic {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
}

export const LOGIN_HELP_TOPICS: readonly LoginHelpTopic[] = [
  {
    id: 'staff-account',
    title: 'Authorized Staff Email & Password',
    summary:
      'Sign in using your registered RD Game Zone Firebase email and password. Your account must carry the verified database access claim; anonymous sessions are blocked.',
  },
  {
    id: 'device-session',
    title: 'Trusted Counter Sessions',
    summary:
      'Your authenticated session stays active on this browser until you explicitly sign out, keeping live shift timers uninterrupted.',
  },
  {
    id: 'lobby-display',
    title: 'Public Lobby TV (/display)',
    summary:
      'Customer-facing lobby screens on /display remain publicly accessible without requiring a staff login.',
  },
] as const;

export const LOGIN_TROUBLESHOOTING_STEPS: readonly string[] = [
  'Check that your staff email matches the exact address provisioned in Firebase Auth.',
  'Confirm Caps Lock is off and use the password visibility button to inspect your entry.',
  'If you see a missing token claim error, ask your Floor Manager to verify the Supabase authenticated role claim on your account.',
] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

export function validateLoginCredentials(
  email: string,
  password: string
): LoginValidationResult {
  const trimmedEmail = email.trim();

  let emailError: string | null = null;
  if (!trimmedEmail) {
    emailError = 'Enter your authorized staff email address.';
  } else if (!isValidEmailFormat(trimmedEmail)) {
    emailError = 'Enter a valid email address (e.g. staff@rdgamezone.com).';
  }

  let passwordError: string | null = null;
  if (!password) {
    passwordError = 'Enter your password to continue.';
  } else if (password.length < 6) {
    passwordError = 'Password must be at least 6 characters.';
  }

  return {
    valid: emailError === null && passwordError === null,
    emailError,
    passwordError,
  };
}

export function stepSlideIndex(
  current: number,
  delta: -1 | 1,
  total: number = WELCOME_SLIDES.length
): number {
  if (total <= 0) return 0;
  return (current + delta + total) % total;
}
