import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  EMPTY_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  type StaffAccessPermissions,
  type StaffOperationalModeKey,
  type StaffOperationalPageKey,
} from '@rd-dashboard/shared';
import type { VerifiedAccountRole } from '../services/staffRoleModel.ts';
import {
  hasOperationalModeAccess,
  hasOperationalPageAccess,
} from './staffAccessModel.ts';

export type PrimaryNavRoute =
  | 'dashboard'
  | 'sessions'
  | 'availability'
  | 'bookings'
  | 'operations'
  | 'conflicts'
  | 'pos-bills'
  | 'history'
  | 'analytics'
  | 'tools'
  | 'display'
  | 'settings'
  | 'profile';

export type FullAppRoute =
  | PrimaryNavRoute
  | 'session-detail'
  | 'new-session'
  | 'next-available'
  | 'new-booking'
  | 'booking-detail'
  | 'booking-edit'
  | 'session-food'
  | 'history-session-detail'
  | 'history-food-orders'
  | 'history-food-order-detail'
  | 'pos-new-sale'
  | 'pos-collection'
  | 'pos-all-bills'
  | 'pos-bill-detail'
  | 'pos-food'
  | 'pos-cart'
  | 'pos-checkout'
  | 'pos-financials'
  | 'pos-financials-food'
  | 'pos-financials-setup'
  | 'pos-financials-exports'
  | 'food-menu'
  | 'settings-hardware'
  | 'profile-edit'
  | 'settings-notifications'
  | 'settings-preferences'
  | 'settings-security'
  | 'settings-payments'
  | 'settings-digital-wallet'
  | 'settings-setups'
  | 'settings-staff-access'
  | 'settings-devices'
  | 'settings-help'
  | 'settings-about';

export interface MobileFabAction {
  visible: boolean;
  target: FullAppRoute;
  label: string;
}

const FAB_HIDDEN_ROUTES: ReadonlySet<FullAppRoute> = new Set<FullAppRoute>([
  'dashboard',
  'new-session',
  'next-available',
  'new-booking',
  'booking-detail',
  'booking-edit',
  'session-food',
  'session-detail',
  'history',
  'history-session-detail',
  'history-food-orders',
  'history-food-order-detail',
  'food-menu',
  'pos-bills',
  'pos-new-sale',
  'pos-collection',
  'pos-all-bills',
  'pos-bill-detail',
  'pos-food',
  'pos-cart',
  'pos-checkout',
  'pos-financials',
  'pos-financials-food',
  'pos-financials-setup',
  'pos-financials-exports',
  'settings',
  'tools',
  'profile',
  'profile-edit',
  'settings-hardware',
  'settings-notifications',
  'settings-preferences',
  'settings-security',
  'settings-payments',
  'settings-digital-wallet',
  'settings-setups',
  'settings-devices',
  'settings-help',
  'settings-about',
]);

/**
 * Resolves the context-aware mobile quick-action button behavior.
 * Hidden on form, checkout, detail, and profile/settings routes so controls never overlap.
 */
export function getMobileFabConfig(view: FullAppRoute): MobileFabAction {
  if (FAB_HIDDEN_ROUTES.has(view)) {
    return { visible: false, target: 'new-session', label: 'New Session' };
  }

  if (view === 'bookings') {
    return { visible: true, target: 'new-booking', label: 'New Booking' };
  }

  return { visible: true, target: 'new-session', label: 'New Session' };
}

const GLOBAL_MOBILE_NAV_HIDDEN_ROUTES: ReadonlySet<FullAppRoute> = new Set<FullAppRoute>([
  'new-session',
  'next-available',
  'pos-new-sale',
  'pos-food',
  'pos-cart',
  'pos-checkout',
  'new-booking',
  'booking-edit',
  'session-food',
  'settings-digital-wallet',
]);

const GLOBAL_TOPBAR_HIDDEN_ROUTES: ReadonlySet<FullAppRoute> = new Set<FullAppRoute>([
  'settings-digital-wallet',
]);

/**
 * Returns true on focused New Session (Fixed Session & Open Timer), POS New Sale,
 * food selection, cart, checkout, booking, and Digital Wallet flows where a context-specific
 * bottom dock replaces the global 5-tab mobile navigation bar.
 * Keeps global navigation visible on Dashboard, Active Sessions, Availability, POS Home,
 * POS Bills (history), POS Financials, Bill Details, Food Menu Manager, Bookings overview,
 * History, and Booking Details.
 */
export function shouldHideGlobalMobileNav(view: FullAppRoute): boolean {
  return GLOBAL_MOBILE_NAV_HIDDEN_ROUTES.has(view);
}

/**
 * Returns true on dedicated module surfaces that own their own top header and
 * should suppress the global dashboard TopBar and duplicate staff header chrome.
 */
export function shouldHideGlobalTopBar(view: FullAppRoute): boolean {
  return GLOBAL_TOPBAR_HIDDEN_ROUTES.has(view);
}

const POS_DARK_SHELL_ROUTES: ReadonlySet<FullAppRoute> = new Set<FullAppRoute>([
  'pos-bills',
  'pos-new-sale',
  'pos-collection',
  'pos-all-bills',
  'pos-bill-detail',
  'pos-food',
  'pos-cart',
  'pos-checkout',
  'pos-financials',
  'pos-financials-food',
  'pos-financials-setup',
  'pos-financials-exports',
]);

/**
 * Returns true for focused POS routes that render on the fixed full-viewport
 * dark charcoal/black (#0B0B0D) POS surface without peach margins.
 * Unrelated Dashboard, Sessions, Bookings, History, Analytics, and Settings routes remain unchanged.
 */
export function isPosDarkRoute(view: FullAppRoute): boolean {
  return POS_DARK_SHELL_ROUTES.has(view);
}

/**
 * Maps any full app route to the corresponding active bottom navigation tab.
 */
export function getActiveMobileTab(
  view: FullAppRoute,
): 'dashboard' | 'sessions' | 'availability' | 'pos-bills' | 'settings' {
  if (view === 'dashboard') return 'dashboard';
  if (
    view === 'sessions' ||
    view === 'session-detail' ||
    view === 'new-session' ||
    view === 'next-available' ||
    view === 'session-food'
  ) {
    return 'sessions';
  }
  if (view === 'availability') return 'availability';
  if (
    view === 'pos-bills' ||
    view === 'pos-new-sale' ||
    view === 'pos-collection' ||
    view === 'pos-bill-detail' ||
    view === 'pos-food' ||
    view === 'pos-cart' ||
    view === 'pos-checkout'
  ) {
    return 'pos-bills';
  }
  return 'settings';
}

/**
 * Computes clean 1-2 character initials from a real display name or email without inventing data.
 */
export function getAccountInitials(displayName?: string | null, email?: string | null): string {
  const cleanName = String(displayName || '').trim();
  if (cleanName) {
    const parts = cleanName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleanName.slice(0, 2).toUpperCase();
  }

  const cleanEmail = String(email || '').trim();
  if (cleanEmail) {
    const local = cleanEmail.split('@')[0] || cleanEmail;
    const chunks = local.split(/[._-]+/).filter(Boolean);
    if (chunks.length >= 2) {
      return `${chunks[0][0]}${chunks[1][0]}`.toUpperCase();
    }
    return local.slice(0, 2).toUpperCase();
  }

  return 'RD';
}

/**
 * Formats an account display label from real Firebase user metadata.
 */
export function getAccountDisplayLabel(displayName?: string | null, email?: string | null): string {
  const cleanName = String(displayName || '').trim();
  if (cleanName) return cleanName;
  const cleanEmail = String(email || '').trim();
  if (cleanEmail) return cleanEmail.split('@')[0] || cleanEmail;
  return 'Staff Counter';
}

/**
 * Parses any browser pathname/hash into a structured route + optional entity ID.
 */
export function parseRouteTarget(pathname: string, hash: string): {
  view: FullAppRoute;
  sessionId?: string;
  orderId?: string;
  bookingId?: string;
  billId?: string;
} {
  const cleanPath = pathname.toLowerCase().replace(/^\//, '').replace(/\/+$/, '');
  const cleanHash = hash.toLowerCase().replace(/^#\/?/, '').replace(/\/+$/, '');
  const rawPath = pathname.replace(/^\//, '').replace(/\/+$/, '');
  const rawHash = hash.replace(/^#\/?/, '').replace(/\/+$/, '');

  const target = cleanHash || cleanPath;
  const rawTarget = rawHash || rawPath;

  if (target === '' || target === 'dashboard' || target === 'login') return { view: 'dashboard' };
  if (target === 'sessions/new' || target === 'new-session') return { view: 'new-session' };
  if (target === 'sessions/next-available' || target === 'next-available' || target === 'next-free') {
    return { view: 'next-available' };
  }
  if (target === 'bookings/new' || target === 'new-booking' || target === 'advanced-booking') return { view: 'new-booking' };
  if (target === 'availability' || target === 'live-availability') return { view: 'availability' };
  if (target === 'sessions' || target === 'active-sessions') return { view: 'sessions' };
  if (target === 'bookings') return { view: 'bookings' };
  if (target === 'operations' || target === 'operations-board') return { view: 'operations' };
  if (target === 'conflicts') return { view: 'conflicts' };
  if (target === 'history') return { view: 'history' };
  if (target === 'history/food-orders') return { view: 'history-food-orders' };
  if (target === 'analytics' || target === 'business-analytics') return { view: 'analytics' };
  if (target === 'pos-bills' || target === 'pos') return { view: 'pos-bills' };
  if (target === 'pos/new' || target === 'pos/new-sale' || target === 'pos-new-sale') {
    return { view: 'pos-new-sale' };
  }
  if (target === 'pos/collection' || target === 'pos-collection') {
    return { view: 'pos-collection' };
  }
  if (target === 'pos/bills' || target === 'pos/all-bills' || target === 'pos-all-bills') {
    return { view: 'pos-all-bills' };
  }
  if (target === 'pos/food' || target === 'pos-food') return { view: 'pos-food' };
  if (target === 'pos/cart' || target === 'pos-cart') return { view: 'pos-cart' };
  if (target === 'pos/checkout' || target === 'pos-checkout') return { view: 'pos-checkout' };
  if (target === 'pos/financials' || target === 'pos-financials') return { view: 'pos-financials' };
  if (target === 'pos/financials/food-revenue' || target === 'pos-financials-food') {
    return { view: 'pos-financials-food' };
  }
  if (target === 'pos/financials/setup-revenue' || target === 'pos-financials-setup') {
    return { view: 'pos-financials-setup' };
  }
  if (target === 'pos/financials/exports' || target === 'pos-financials-exports') {
    return { view: 'pos-financials-exports' };
  }
  if (target === 'tools' || target === 'more' || target === 'settings') return { view: 'settings' };
  if (target === 'profile/edit' || target === 'account/edit' || target === 'profile-edit') {
    return { view: 'profile-edit' };
  }
  if (target === 'profile' || target === 'account') return { view: 'profile' };
  if (target === 'display' || target === 'tv-display') return { view: 'display' };
  if (target === 'settings/food-menu' || target === 'food-menu') return { view: 'food-menu' };
  if (target === 'settings/hardware' || target === 'settings/printer' || target === 'hardware') {
    return { view: 'settings-hardware' };
  }
  if (target === 'settings/notifications') return { view: 'settings-notifications' };
  if (target === 'settings/preferences') return { view: 'settings-preferences' };
  if (target === 'settings/security') return { view: 'settings-security' };
  if (target === 'settings/payments/add-card' || target === 'settings/add-card') {
    return { view: 'settings-payments' };
  }
  if (target === 'settings/payments') return { view: 'settings-payments' };
  if (target === 'settings/digital-wallet' || target === 'digital-wallet') {
    return { view: 'settings-digital-wallet' };
  }
  if (target === 'settings/setups') return { view: 'settings-setups' };
  if (target === 'settings/staff-access' || target === 'staff-access') {
    return { view: 'settings-staff-access' };
  }
  if (target === 'settings/devices') return { view: 'settings-devices' };
  if (target === 'settings/help') return { view: 'settings-help' };
  if (target === 'settings/about') return { view: 'settings-about' };

  const posBillDetailMatch = rawTarget.match(/^pos\/bills\/([^/]+)$/i);
  if (posBillDetailMatch && posBillDetailMatch[1]) {
    try {
      return { view: 'pos-bill-detail', billId: decodeURIComponent(posBillDetailMatch[1]) };
    } catch {
      return { view: 'pos-bill-detail', billId: posBillDetailMatch[1] };
    }
  }

  const historySessionMatch = rawTarget.match(/^history\/sessions\/([^/]+)$/i);
  if (historySessionMatch && historySessionMatch[1]) {
    try {
      return { view: 'history-session-detail', sessionId: decodeURIComponent(historySessionMatch[1]) };
    } catch {
      return { view: 'history-session-detail', sessionId: historySessionMatch[1] };
    }
  }

  const historyFoodOrderMatch = rawTarget.match(/^history\/food-orders\/([^/]+)$/i);
  if (historyFoodOrderMatch && historyFoodOrderMatch[1]) {
    try {
      return { view: 'history-food-order-detail', orderId: decodeURIComponent(historyFoodOrderMatch[1]) };
    } catch {
      return { view: 'history-food-order-detail', orderId: historyFoodOrderMatch[1] };
    }
  }

  const foodMatch = rawTarget.match(/^sessions\/([^/]+)\/food$/i);
  if (foodMatch && foodMatch[1]) {
    try {
      return { view: 'session-food', sessionId: decodeURIComponent(foodMatch[1]) };
    } catch {
      return { view: 'session-food', sessionId: foodMatch[1] };
    }
  }
  if (target === 'session-food') return { view: 'session-food' };

  const bookingEditMatch = rawTarget.match(/^bookings\/([^/]+)\/edit$/i);
  if (bookingEditMatch && bookingEditMatch[1] && bookingEditMatch[1].toLowerCase() !== 'new') {
    try {
      return { view: 'booking-edit', bookingId: decodeURIComponent(bookingEditMatch[1]) };
    } catch {
      return { view: 'booking-edit', bookingId: bookingEditMatch[1] };
    }
  }

  const bookingDetailMatch = rawTarget.match(/^bookings\/([^/]+)$/i);
  if (bookingDetailMatch && bookingDetailMatch[1] && bookingDetailMatch[1].toLowerCase() !== 'new') {
    try {
      return { view: 'booking-detail', bookingId: decodeURIComponent(bookingDetailMatch[1]) };
    } catch {
      return { view: 'booking-detail', bookingId: bookingDetailMatch[1] };
    }
  }

  const detailMatch = rawTarget.match(/^(?:sessions|setups)\/([^/]+)$/i);
  if (detailMatch && detailMatch[1] && detailMatch[1].toLowerCase() !== 'new') {
    try {
      return { view: 'session-detail', sessionId: decodeURIComponent(detailMatch[1]) };
    } catch {
      return { view: 'session-detail', sessionId: detailMatch[1] };
    }
  }

  return { view: 'dashboard' };
}

export function buildPathForRoute(view: FullAppRoute, entityId?: string): string {
  switch (view) {
    case 'dashboard':
      return '/';
    case 'new-session':
      return '/sessions/new';
    case 'next-available':
      return '/sessions/next-available';
    case 'new-booking':
      return '/bookings/new';
    case 'booking-detail':
      return entityId ? `/bookings/${encodeURIComponent(entityId)}` : '/bookings';
    case 'booking-edit':
      return entityId ? `/bookings/${encodeURIComponent(entityId)}/edit` : '/bookings';
    case 'session-detail':
      return entityId ? `/sessions/${encodeURIComponent(entityId)}` : '/sessions';
    case 'session-food':
      return entityId ? `/sessions/${encodeURIComponent(entityId)}/food` : '/session-food';
    case 'history':
      return '/history';
    case 'history-session-detail':
      return entityId ? `/history/sessions/${encodeURIComponent(entityId)}` : '/history';
    case 'history-food-orders':
      return '/history/food-orders';
    case 'history-food-order-detail':
      return entityId ? `/history/food-orders/${encodeURIComponent(entityId)}` : '/history/food-orders';
    case 'pos-bills':
      return '/pos';
    case 'pos-new-sale':
      return '/pos/new';
    case 'pos-collection':
      return '/pos/collection';
    case 'pos-all-bills':
      return '/pos/bills';
    case 'pos-bill-detail':
      return entityId ? `/pos/bills/${encodeURIComponent(entityId)}` : '/pos/bills';
    case 'pos-food':
      return '/pos/food';
    case 'pos-cart':
      return '/pos/cart';
    case 'pos-checkout':
      return '/pos/checkout';
    case 'pos-financials':
      return '/pos/financials';
    case 'pos-financials-food':
      return '/pos/financials/food-revenue';
    case 'pos-financials-setup':
      return '/pos/financials/setup-revenue';
    case 'pos-financials-exports':
      return '/pos/financials/exports';
    case 'display':
      return '/tv-display';
    case 'food-menu':
      return '/settings/food-menu';
    case 'settings-hardware':
      return '/settings/hardware';
    case 'profile-edit':
      return '/profile/edit';
    case 'settings-notifications':
      return '/settings/notifications';
    case 'settings-preferences':
      return '/settings/preferences';
    case 'settings-security':
      return '/settings/security';
    case 'settings-payments':
      return '/settings/payments';
    case 'settings-digital-wallet':
      return '/settings/digital-wallet';
    case 'settings-setups':
      return '/settings/setups';
    case 'settings-staff-access':
      return '/settings/staff-access';
    case 'settings-devices':
      return '/settings/devices';
    case 'settings-help':
      return '/settings/help';
    case 'settings-about':
      return '/settings/about';
    case 'tools':
      return '/settings';
    default:
      return `/${view}`;
  }
}

export const UNAUTHORIZED_ROUTE_MESSAGE = "You don't have permission to access this page.";

export const ADMIN_ONLY_ROUTES: ReadonlySet<FullAppRoute> = new Set<FullAppRoute>([
  'analytics',
  'history',
  'history-session-detail',
  'history-food-orders',
  'history-food-order-detail',
  'pos-collection',
  'pos-all-bills',
  'pos-bill-detail',
  'pos-financials',
  'pos-financials-food',
  'pos-financials-setup',
  'pos-financials-exports',
  'food-menu',
  'settings-setups',
  'settings-digital-wallet',
  'settings-payments',
  'settings-staff-access',
  'display',
]);

export function isAdminOnlyRoute(view: FullAppRoute): boolean {
  return ADMIN_ONLY_ROUTES.has(view);
}

export function canStaffOperateSessionMode(
  role: VerifiedAccountRole | null | undefined,
  permissions: StaffAccessPermissions | null | undefined,
  sessionMode?: string | null,
): boolean {
  if (role === 'admin') return true;
  if (role !== 'staff') return false;
  const effPerms = permissions ?? EMPTY_STAFF_PERMISSIONS;
  const normalized = String(sessionMode || 'FIXED').trim().toUpperCase();
  if (normalized === 'OPEN_TIMER') {
    return hasOperationalModeAccess(role, effPerms, 'openTimer');
  }
  return hasOperationalModeAccess(role, effPerms, 'fixedTimer');
}

/**
 * Authoritative frontend route gate matching database RBAC + granular Staff
 * operational permissions. Fails closed when role is unknown/null or when
 * Staff lacks the required mode/page permission.
 */
export function canRoleAccessRoute(
  role: VerifiedAccountRole | null | undefined,
  view: FullAppRoute,
  permissions?: StaffAccessPermissions | null,
): boolean {
  if (role !== 'admin' && role !== 'staff') return false;
  if (role === 'admin') return true;
  if (ADMIN_ONLY_ROUTES.has(view)) return false;

  const effPerms = permissions ?? DEFAULT_NEW_STAFF_PERMISSIONS;
  switch (view) {
    case 'new-session':
    case 'sessions':
    case 'session-detail':
    case 'session-food':
      return (
        hasOperationalModeAccess(role, effPerms, 'fixedTimer') ||
        hasOperationalModeAccess(role, effPerms, 'openTimer')
      );
    case 'next-available':
      return hasOperationalModeAccess(role, effPerms, 'nextAvailable');
    case 'bookings':
    case 'new-booking':
    case 'booking-detail':
    case 'booking-edit':
      return hasOperationalModeAccess(role, effPerms, 'advancedBooking');
    case 'pos-bills':
    case 'pos-new-sale':
    case 'pos-food':
    case 'pos-cart':
    case 'pos-checkout':
      return hasOperationalModeAccess(role, effPerms, 'posBills');
    case 'operations':
      return hasOperationalPageAccess(role, effPerms, 'operationsBoard');
    case 'availability':
      return hasOperationalPageAccess(role, effPerms, 'livePage');
    case 'settings-hardware':
      return hasOperationalPageAccess(role, effPerms, 'printSettings');
    case 'dashboard':
    case 'tools':
    case 'conflicts':
    case 'settings':
    case 'profile':
    case 'profile-edit':
    case 'settings-notifications':
    case 'settings-preferences':
    case 'settings-security':
    case 'settings-devices':
    case 'settings-help':
    case 'settings-about':
      return true;
    default:
      return false;
  }
}

export function getRequiredPermissionForRoute(view: FullAppRoute): {
  readonly mode?: StaffOperationalModeKey;
  readonly page?: StaffOperationalPageKey;
  readonly adminOnly?: boolean;
} {
  if (ADMIN_ONLY_ROUTES.has(view)) return { adminOnly: true };
  if (view === 'next-available') return { mode: 'nextAvailable' };
  if (view === 'bookings' || view === 'new-booking' || view === 'booking-detail' || view === 'booking-edit') {
    return { mode: 'advancedBooking' };
  }
  if (view === 'pos-bills' || view === 'pos-new-sale' || view === 'pos-food' || view === 'pos-cart' || view === 'pos-checkout') {
    return { mode: 'posBills' };
  }
  if (view === 'operations') return { page: 'operationsBoard' };
  if (view === 'availability') return { page: 'livePage' };
  if (view === 'settings-hardware') return { page: 'printSettings' };
  return {};
}

export function getPermittedLandingRoute(
  _role: VerifiedAccountRole | null | undefined,
): FullAppRoute {
  return 'dashboard';
}

export function resolveAuthorizedNavigationTarget(
  role: VerifiedAccountRole | null | undefined,
  requestedView: FullAppRoute,
  permissions?: StaffAccessPermissions | null,
): {
  readonly allowed: boolean;
  readonly targetView: FullAppRoute;
  readonly deniedView: FullAppRoute | null;
} {
  if (canRoleAccessRoute(role, requestedView, permissions ?? (role === 'admin' ? FULL_ADMIN_STAFF_PERMISSIONS : undefined))) {
    return {
      allowed: true,
      targetView: requestedView,
      deniedView: null,
    };
  }
  return {
    allowed: false,
    targetView: getPermittedLandingRoute(role),
    deniedView: requestedView,
  };
}
