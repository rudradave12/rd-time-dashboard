import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_NEW_STAFF_PERMISSIONS,
  EMPTY_STAFF_PERMISSIONS,
  FULL_ADMIN_STAFF_PERMISSIONS,
  STAFF_OPERATIONAL_MODE_KEYS,
  STAFF_OPERATIONAL_PAGE_KEYS,
} from '@rd-dashboard/shared';
import {
  DEPLOYMENT_INVALIDATED_MESSAGE,
  extractRestrictedPermissionKeys,
  getEffectivePermissionsForRole,
  hasOperationalModeAccess,
  hasOperationalPageAccess,
  NO_PERMISSION_LABEL,
  sanitizeStaffPermissions,
} from './staffAccessModel.ts';

test('Staff allowlists contain exact 5 operating modes and 3 operational pages without restricted areas', () => {
  assert.deepEqual([...STAFF_OPERATIONAL_MODE_KEYS], [
    'fixedTimer',
    'openTimer',
    'advancedBooking',
    'nextAvailable',
    'posBills',
  ]);
  assert.deepEqual([...STAFF_OPERATIONAL_PAGE_KEYS], [
    'operationsBoard',
    'livePage',
    'printSettings',
  ]);
  assert.deepEqual(DEFAULT_NEW_STAFF_PERMISSIONS, {
    allowedModes: ['fixedTimer'],
    allowedPages: ['livePage'],
  });
  assert.equal(NO_PERMISSION_LABEL, 'No Permission');
  assert.equal(
    DEPLOYMENT_INVALIDATED_MESSAGE,
    'A new application version has been deployed. Please sign in again to continue.',
  );
});

test('sanitizeStaffPermissions strips disallowed modes/pages and prevents escalation', () => {
  const sanitized = sanitizeStaffPermissions({
    allowedModes: ['fixedTimer', 'history', 'digitalWallet', 'admin', 'posBills', 'fixedTimer'],
    allowedPages: ['livePage', 'posAllBills', 'analytics', 'staffAccess', 'printSettings'],
  });

  assert.deepEqual(sanitized, {
    allowedModes: ['fixedTimer', 'posBills'],
    allowedPages: ['livePage', 'printSettings'],
  });

  const restricted = extractRestrictedPermissionKeys(
    ['fixedTimer', 'history', 'posFinancials'],
    ['livePage', 'digitalWallet', 'staffAccess'],
  );
  assert.deepEqual(restricted, {
    rejectedModes: ['history', 'posFinancials'],
    rejectedPages: ['digitalWallet', 'staffAccess'],
  });

  assert.deepEqual(sanitizeStaffPermissions(null, EMPTY_STAFF_PERMISSIONS), EMPTY_STAFF_PERMISSIONS);
});

test('getEffectivePermissionsForRole & mode/page helpers preserve full Admin access and granular Staff isolation', () => {
  assert.deepEqual(getEffectivePermissionsForRole('admin', EMPTY_STAFF_PERMISSIONS), FULL_ADMIN_STAFF_PERMISSIONS);
  assert.deepEqual(getEffectivePermissionsForRole(null, FULL_ADMIN_STAFF_PERMISSIONS), EMPTY_STAFF_PERMISSIONS);

  assert.equal(hasOperationalModeAccess('admin', EMPTY_STAFF_PERMISSIONS, 'posBills'), true);
  assert.equal(hasOperationalPageAccess('admin', EMPTY_STAFF_PERMISSIONS, 'operationsBoard'), true);

  assert.equal(hasOperationalModeAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'fixedTimer'), true);
  assert.equal(hasOperationalModeAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'openTimer'), false);
  assert.equal(hasOperationalModeAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'posBills'), false);
  assert.equal(hasOperationalPageAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'livePage'), true);
  assert.equal(hasOperationalPageAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'operationsBoard'), false);
  assert.equal(hasOperationalPageAccess('staff', DEFAULT_NEW_STAFF_PERMISSIONS, 'printSettings'), false);
  assert.equal(hasOperationalModeAccess(null, FULL_ADMIN_STAFF_PERMISSIONS, 'fixedTimer'), false);
});
