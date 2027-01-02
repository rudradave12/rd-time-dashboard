import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
} from '@rd-dashboard/shared';
import {
  ADMIN_ONLY_ROUTES,
  UNAUTHORIZED_ROUTE_MESSAGE,
  buildPathForRoute,
  canRoleAccessRoute,
  canStaffOperateSessionMode,
  getAccountDisplayLabel,
  getAccountInitials,
  getActiveMobileTab,
  getMobileFabConfig,
  getPermittedLandingRoute,
  isAdminOnlyRoute,
  parseRouteTarget,
  resolveAuthorizedNavigationTarget,
  shouldHideGlobalMobileNav,
  shouldHideGlobalTopBar,
  type FullAppRoute,
} from './navigationModel';

test('parseRouteTarget resolves dedicated Settings, Profile Edit, Add Card, Hardware, and Session Details routes', () => {
  assert.deepEqual(parseRouteTarget('/tools', ''), { view: 'settings' });
  assert.deepEqual(parseRouteTarget('/more', ''), { view: 'settings' });
  assert.deepEqual(parseRouteTarget('/settings', ''), { view: 'settings' });
  assert.deepEqual(parseRouteTarget('/profile', ''), { view: 'profile' });
  assert.deepEqual(parseRouteTarget('/profile/edit', ''), { view: 'profile-edit' });
  assert.deepEqual(parseRouteTarget('/settings/notifications', ''), { view: 'settings-notifications' });
  assert.deepEqual(parseRouteTarget('/settings/preferences', ''), { view: 'settings-preferences' });
  assert.deepEqual(parseRouteTarget('/settings/security', ''), { view: 'settings-security' });
  assert.deepEqual(parseRouteTarget('/settings/payments', ''), { view: 'settings-payments' });
  assert.deepEqual(parseRouteTarget('/settings/payments/add-card', ''), { view: 'settings-payments' });
  assert.deepEqual(parseRouteTarget('/settings/digital-wallet', ''), { view: 'settings-digital-wallet' });
  assert.deepEqual(parseRouteTarget('/digital-wallet', ''), { view: 'settings-digital-wallet' });
  assert.deepEqual(parseRouteTarget('/settings/setups', ''), { view: 'settings-setups' });
  assert.deepEqual(parseRouteTarget('/settings/devices', ''), { view: 'settings-devices' });
  assert.deepEqual(parseRouteTarget('/settings/staff-access', ''), { view: 'settings-staff-access' });
  assert.equal(buildPathForRoute('settings-staff-access'), '/settings/staff-access');
  assert.deepEqual(parseRouteTarget('/settings/help', ''), { view: 'settings-help' });
  assert.deepEqual(parseRouteTarget('/settings/about', ''), { view: 'settings-about' });
  assert.deepEqual(parseRouteTarget('/settings/hardware', ''), { view: 'settings-hardware' });
  assert.deepEqual(parseRouteTarget('/settings/food-menu', ''), { view: 'food-menu' });
  assert.deepEqual(parseRouteTarget('/sessions/sess-42', ''), { view: 'session-detail', sessionId: 'sess-42' });
  assert.deepEqual(parseRouteTarget('/sessions/sess-42/food', ''), { view: 'session-food', sessionId: 'sess-42' });
  assert.deepEqual(parseRouteTarget('/sessions/new', ''), { view: 'new-session' });
  assert.deepEqual(parseRouteTarget('/sessions/next-available', ''), { view: 'next-available' });
  assert.deepEqual(parseRouteTarget('/next-available', ''), { view: 'next-available' });
  assert.deepEqual(parseRouteTarget('/next-free', ''), { view: 'next-available' });
  assert.deepEqual(parseRouteTarget('/history', ''), { view: 'history' });
  assert.deepEqual(parseRouteTarget('/history/sessions/sess-101', ''), {
    view: 'history-session-detail',
    sessionId: 'sess-101',
  });
  assert.deepEqual(parseRouteTarget('/history/food-orders', ''), { view: 'history-food-orders' });
  assert.deepEqual(parseRouteTarget('/history/food-orders/sfo-bill-101', ''), {
    view: 'history-food-order-detail',
    orderId: 'sfo-bill-101',
  });
  assert.deepEqual(parseRouteTarget('/pos', ''), { view: 'pos-bills' });
  assert.deepEqual(parseRouteTarget('/pos/new', ''), { view: 'pos-new-sale' });
  assert.deepEqual(parseRouteTarget('/pos/bills', ''), { view: 'pos-all-bills' });
  assert.deepEqual(parseRouteTarget('/pos/bills/bill-501', ''), { view: 'pos-bill-detail', billId: 'bill-501' });
  assert.deepEqual(parseRouteTarget('/pos/food', ''), { view: 'pos-food' });
  assert.deepEqual(parseRouteTarget('/pos/cart', ''), { view: 'pos-cart' });
  assert.deepEqual(parseRouteTarget('/pos/checkout', ''), { view: 'pos-checkout' });
  assert.deepEqual(parseRouteTarget('/pos/financials', ''), { view: 'pos-financials' });
  assert.deepEqual(parseRouteTarget('/pos/financials/food-revenue', ''), { view: 'pos-financials-food' });
  assert.deepEqual(parseRouteTarget('/pos/financials/setup-revenue', ''), { view: 'pos-financials-setup' });
  assert.deepEqual(parseRouteTarget('/pos/financials/exports', ''), { view: 'pos-financials-exports' });
  assert.deepEqual(parseRouteTarget('/bookings/bk-108', ''), {
    view: 'booking-detail',
    bookingId: 'bk-108',
  });
  assert.deepEqual(parseRouteTarget('/bookings/bk-108/edit', ''), {
    view: 'booking-edit',
    bookingId: 'bk-108',
  });
  assert.deepEqual(parseRouteTarget('/bookings/new', ''), { view: 'new-booking' });
});

test('buildPathForRoute produces stable canonical paths for browser history', () => {
  assert.equal(buildPathForRoute('dashboard'), '/');
  assert.equal(buildPathForRoute('tools'), '/settings');
  assert.equal(buildPathForRoute('settings'), '/settings');
  assert.equal(buildPathForRoute('profile'), '/profile');
  assert.equal(buildPathForRoute('profile-edit'), '/profile/edit');
  assert.equal(buildPathForRoute('settings-payments'), '/settings/payments');
  assert.equal(buildPathForRoute('settings-digital-wallet'), '/settings/digital-wallet');
  assert.equal(buildPathForRoute('settings-hardware'), '/settings/hardware');
  assert.equal(buildPathForRoute('food-menu'), '/settings/food-menu');
  assert.equal(buildPathForRoute('session-detail', 'abc-1'), '/sessions/abc-1');
  assert.equal(buildPathForRoute('next-available'), '/sessions/next-available');
  assert.equal(buildPathForRoute('history'), '/history');
  assert.equal(buildPathForRoute('history-session-detail', 'sess-101'), '/history/sessions/sess-101');
  assert.equal(buildPathForRoute('history-food-orders'), '/history/food-orders');
  assert.equal(buildPathForRoute('history-food-order-detail', 'sfo-bill-101'), '/history/food-orders/sfo-bill-101');
  assert.equal(buildPathForRoute('pos-bills'), '/pos');
  assert.equal(buildPathForRoute('pos-new-sale'), '/pos/new');
  assert.equal(buildPathForRoute('pos-all-bills'), '/pos/bills');
  assert.equal(buildPathForRoute('pos-bill-detail', 'bill-501'), '/pos/bills/bill-501');
  assert.equal(buildPathForRoute('pos-food'), '/pos/food');
  assert.equal(buildPathForRoute('pos-cart'), '/pos/cart');
  assert.equal(buildPathForRoute('pos-checkout'), '/pos/checkout');
  assert.equal(buildPathForRoute('pos-financials'), '/pos/financials');
  assert.equal(buildPathForRoute('pos-financials-food'), '/pos/financials/food-revenue');
  assert.equal(buildPathForRoute('pos-financials-setup'), '/pos/financials/setup-revenue');
  assert.equal(buildPathForRoute('pos-financials-exports'), '/pos/financials/exports');
  assert.equal(buildPathForRoute('booking-detail', 'bk-108'), '/bookings/bk-108');
  assert.equal(buildPathForRoute('booking-edit', 'bk-108'), '/bookings/bk-108/edit');
});

test('getMobileFabConfig hides quick action button on Home, form, checkout, history, settings, and profile routes', () => {
  assert.equal(getMobileFabConfig('dashboard').visible, false);
  assert.equal(getMobileFabConfig('sessions').visible, true);
  assert.equal(getMobileFabConfig('sessions').target, 'new-session');
  assert.equal(getMobileFabConfig('bookings').visible, true);
  assert.equal(getMobileFabConfig('bookings').target, 'new-booking');
  assert.equal(getMobileFabConfig('new-session').visible, false);
  assert.equal(getMobileFabConfig('next-available').visible, false);
  assert.equal(getMobileFabConfig('session-food').visible, false);
  assert.equal(getMobileFabConfig('pos-bills').visible, false);
  assert.equal(getMobileFabConfig('pos-new-sale').visible, false);
  assert.equal(getMobileFabConfig('pos-all-bills').visible, false);
  assert.equal(getMobileFabConfig('pos-bill-detail').visible, false);
  assert.equal(getMobileFabConfig('pos-financials').visible, false);
  assert.equal(getMobileFabConfig('pos-financials-food').visible, false);
  assert.equal(getMobileFabConfig('pos-financials-setup').visible, false);
  assert.equal(getMobileFabConfig('pos-financials-exports').visible, false);
  assert.equal(getMobileFabConfig('session-detail').visible, false);
  assert.equal(getMobileFabConfig('history').visible, false);
  assert.equal(getMobileFabConfig('history-session-detail').visible, false);
  assert.equal(getMobileFabConfig('history-food-orders').visible, false);
  assert.equal(getMobileFabConfig('history-food-order-detail').visible, false);
  assert.equal(getMobileFabConfig('settings').visible, false);
  assert.equal(getMobileFabConfig('profile-edit').visible, false);
  assert.equal(getMobileFabConfig('settings-payments').visible, false);
  assert.equal(getMobileFabConfig('settings-digital-wallet').visible, false);
  assert.equal(getMobileFabConfig('booking-detail').visible, false);
  assert.equal(getMobileFabConfig('booking-edit').visible, false);
});

test('getActiveMobileTab maps sub-routes consistently to the 5 bottom tabs', () => {
  assert.equal(getActiveMobileTab('dashboard'), 'dashboard');
  assert.equal(getActiveMobileTab('session-detail'), 'sessions');
  assert.equal(getActiveMobileTab('new-session'), 'sessions');
  assert.equal(getActiveMobileTab('next-available'), 'sessions');
  assert.equal(getActiveMobileTab('availability'), 'availability');
  assert.equal(getActiveMobileTab('pos-bills'), 'pos-bills');
  assert.equal(getActiveMobileTab('pos-new-sale'), 'pos-bills');
  assert.equal(getActiveMobileTab('pos-all-bills'), 'settings');
  assert.equal(getActiveMobileTab('pos-bill-detail'), 'pos-bills');
  assert.equal(getActiveMobileTab('pos-financials'), 'settings');
  assert.equal(getActiveMobileTab('pos-financials-food'), 'settings');
  assert.equal(getActiveMobileTab('pos-financials-setup'), 'settings');
  assert.equal(getActiveMobileTab('pos-financials-exports'), 'settings');
  assert.equal(getActiveMobileTab('history'), 'settings');
  assert.equal(getActiveMobileTab('history-session-detail'), 'settings');
  assert.equal(getActiveMobileTab('history-food-orders'), 'settings');
  assert.equal(getActiveMobileTab('history-food-order-detail'), 'settings');
  assert.equal(getActiveMobileTab('settings'), 'settings');
  assert.equal(getActiveMobileTab('settings-hardware'), 'settings');
  assert.equal(getActiveMobileTab('settings-payments'), 'settings');
  assert.equal(getActiveMobileTab('settings-digital-wallet'), 'settings');
  assert.equal(getActiveMobileTab('profile-edit'), 'settings');
  assert.equal(getActiveMobileTab('profile'), 'settings');
  assert.equal(getActiveMobileTab('analytics'), 'settings');
});

test('shouldHideGlobalMobileNav and shouldHideGlobalTopBar suppress global shell chrome on Digital Wallet and focused flows', () => {
  assert.equal(shouldHideGlobalMobileNav('new-session'), true);
  assert.equal(shouldHideGlobalMobileNav('next-available'), true);
  assert.equal(shouldHideGlobalMobileNav('pos-new-sale'), true);
  assert.equal(shouldHideGlobalMobileNav('pos-food'), true);
  assert.equal(shouldHideGlobalMobileNav('pos-cart'), true);
  assert.equal(shouldHideGlobalMobileNav('pos-checkout'), true);
  assert.equal(shouldHideGlobalMobileNav('new-booking'), true);
  assert.equal(shouldHideGlobalMobileNav('booking-edit'), true);
  assert.equal(shouldHideGlobalMobileNav('session-food'), true);
  assert.equal(shouldHideGlobalMobileNav('settings-digital-wallet'), true);

  assert.equal(shouldHideGlobalMobileNav('dashboard'), false);
  assert.equal(shouldHideGlobalMobileNav('sessions'), false);
  assert.equal(shouldHideGlobalMobileNav('availability'), false);
  assert.equal(shouldHideGlobalMobileNav('bookings'), false);
  assert.equal(shouldHideGlobalMobileNav('booking-detail'), false);
  assert.equal(shouldHideGlobalMobileNav('food-menu'), false);
  assert.equal(shouldHideGlobalMobileNav('pos-bills'), false);
  assert.equal(shouldHideGlobalMobileNav('pos-all-bills'), false);
  assert.equal(shouldHideGlobalMobileNav('pos-bill-detail'), false);
  assert.equal(shouldHideGlobalMobileNav('pos-financials'), false);
  assert.equal(shouldHideGlobalMobileNav('history'), false);
  assert.equal(shouldHideGlobalMobileNav('history-food-orders'), false);

  assert.equal(shouldHideGlobalTopBar('settings-digital-wallet'), true);
  assert.equal(shouldHideGlobalTopBar('settings'), false);
  assert.equal(shouldHideGlobalTopBar('dashboard'), false);
});

test('account initials and display label derive cleanly from real user info', () => {
  assert.equal(getAccountInitials('Aarav Sharma', 'aarav@rdtime.in'), 'AS');
  assert.equal(getAccountInitials('', 'counter.desk@rdtime.in'), 'CD');
  assert.equal(getAccountInitials(null, null), 'RD');
  assert.equal(getAccountDisplayLabel('', 'staff@rdtime.in'), 'staff');
  assert.equal(getAccountDisplayLabel(null, null), 'Staff Counter');
});

test('role route gating fails closed when role is unknown/null and enforces Stage 15 Admin vs granular Staff routes cleanly', () => {
  const adminRoutes: FullAppRoute[] = [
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
  ];
  const coreStaffRoutes: FullAppRoute[] = [
    'dashboard',
    'conflicts',
    'settings',
    'tools',
    'profile',
    'profile-edit',
    'settings-notifications',
    'settings-preferences',
    'settings-security',
    'settings-devices',
    'settings-help',
    'settings-about',
  ];
  const modeAndPageStaffRoutes: FullAppRoute[] = [
    'sessions',
    'session-detail',
    'new-session',
    'next-available',
    'session-food',
    'availability',
    'bookings',
    'new-booking',
    'booking-detail',
    'booking-edit',
    'operations',
    'pos-bills',
    'pos-new-sale',
    'pos-food',
    'pos-cart',
    'pos-checkout',
    'settings-hardware',
  ];

  assert.equal(UNAUTHORIZED_ROUTE_MESSAGE, "You don't have permission to access this page.");
  assert.equal(getPermittedLandingRoute('staff'), 'dashboard');
  assert.equal(getPermittedLandingRoute(null), 'dashboard');

  for (const route of adminRoutes) {
    assert.equal(ADMIN_ONLY_ROUTES.has(route), true, `Expected ADMIN_ONLY_ROUTES to include ${route}`);
    assert.equal(isAdminOnlyRoute(route), true);
    assert.equal(canRoleAccessRoute('admin', route), true);
    assert.equal(canRoleAccessRoute('staff', route, FULL_ADMIN_STAFF_PERMISSIONS), false, `Staff must NEVER access restricted route ${route}`);
    assert.equal(canRoleAccessRoute(null, route), false, `Unknown/null role must fail closed on ${route}`);

    assert.deepEqual(resolveAuthorizedNavigationTarget('staff', route, FULL_ADMIN_STAFF_PERMISSIONS), {
      allowed: false,
      targetView: 'dashboard',
      deniedView: route,
    });
    assert.deepEqual(resolveAuthorizedNavigationTarget('admin', route), {
      allowed: true,
      targetView: route,
      deniedView: null,
    });
  }

  for (const route of coreStaffRoutes) {
    assert.equal(isAdminOnlyRoute(route), false);
    assert.equal(canRoleAccessRoute('staff', route), true, `Staff must be permitted on core route ${route}`);
    assert.equal(canRoleAccessRoute('admin', route), true, `Admin must be permitted on ${route}`);
    assert.equal(canRoleAccessRoute(null, route), false, `Unverified/null role must fail closed on ${route}`);
  }

  assert.equal(canRoleAccessRoute('staff', 'sessions', DEFAULT_NEW_STAFF_PERMISSIONS), true);
  assert.equal(canRoleAccessRoute('staff', 'availability', DEFAULT_NEW_STAFF_PERMISSIONS), true);
  assert.equal(canRoleAccessRoute('staff', 'next-available', DEFAULT_NEW_STAFF_PERMISSIONS), false);
  assert.equal(canRoleAccessRoute('staff', 'bookings', DEFAULT_NEW_STAFF_PERMISSIONS), false);
  assert.equal(canRoleAccessRoute('staff', 'pos-bills', DEFAULT_NEW_STAFF_PERMISSIONS), false);
  assert.equal(canRoleAccessRoute('staff', 'operations', DEFAULT_NEW_STAFF_PERMISSIONS), false);
  assert.equal(canRoleAccessRoute('staff', 'settings-hardware', DEFAULT_NEW_STAFF_PERMISSIONS), false);

  for (const route of modeAndPageStaffRoutes) {
    assert.equal(isAdminOnlyRoute(route), false);
    assert.equal(canRoleAccessRoute('staff', route, FULL_ADMIN_STAFF_PERMISSIONS), true, `Staff with explicit grants must be permitted on ${route}`);
    assert.equal(canRoleAccessRoute('admin', route), true, `Admin must be permitted on ${route}`);
    assert.equal(canRoleAccessRoute(null, route), false, `Unverified/null role must fail closed on ${route}`);
  }

  assert.equal(canStaffOperateSessionMode('staff', { allowedModes: ['fixedTimer'], allowedPages: [] }, 'FIXED'), true);
  assert.equal(canStaffOperateSessionMode('staff', { allowedModes: ['fixedTimer'], allowedPages: [] }, 'OPEN_TIMER'), false);
  assert.equal(canStaffOperateSessionMode('staff', { allowedModes: ['openTimer'], allowedPages: [] }, 'OPEN_TIMER'), true);
  assert.equal(canStaffOperateSessionMode('admin', null, 'OPEN_TIMER'), true);
});
