import assert from 'node:assert/strict';
import test from 'node:test';
import { getVerifiedRoleLabel, parseVerifiedAccountRole } from './staffRoleModel.ts';

test('parseVerifiedAccountRole accepts only exact trusted admin and staff values', () => {
  assert.equal(parseVerifiedAccountRole('admin'), 'admin');
  assert.equal(parseVerifiedAccountRole('staff'), 'staff');
  assert.equal(parseVerifiedAccountRole(' ADMIN '), 'admin');
  assert.equal(parseVerifiedAccountRole('Staff'), 'staff');
});

test('parseVerifiedAccountRole fails closed on Firebase technical claim or unknown values', () => {
  assert.equal(parseVerifiedAccountRole('authenticated'), null);
  assert.equal(parseVerifiedAccountRole('owner'), null);
  assert.equal(parseVerifiedAccountRole('superadmin'), null);
  assert.equal(parseVerifiedAccountRole(''), null);
  assert.equal(parseVerifiedAccountRole('   '), null);
  assert.equal(parseVerifiedAccountRole(null), null);
  assert.equal(parseVerifiedAccountRole(undefined), null);
  assert.equal(parseVerifiedAccountRole({ role: 'admin' }), null);
  assert.equal(parseVerifiedAccountRole(123), null);
});

test('getVerifiedRoleLabel maps verified roles to clean counter labels', () => {
  assert.equal(getVerifiedRoleLabel('admin'), 'Admin');
  assert.equal(getVerifiedRoleLabel('staff'), 'Staff');
  assert.equal(getVerifiedRoleLabel(null), 'Unauthorized');
});
