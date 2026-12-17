import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXACT_16_PUBLIC_SETUPS,
  INITIAL_STATIONS,
  POS_SETUPS,
  PUBLIC_SETUP_NAME_MAP,
  getPublicSetupName,
} from '@rd-dashboard/shared';
import { SETUP_CAPACITY_REGISTRY, SETUP_GROUPS } from './availabilityEngine';
import { computeFloorAvailabilitySummary } from './dashboardModel';
import { RD_PHYSICAL_SETUPS, getSetupCategoryLabel } from './sessionDetailModel';
import { normalizeSetupCategoryKey } from './analyticsMetrics';
import { resolveSetupHourlyRateInr } from './bookingsModel';

test('RD physical inventory keeps 50-inch PS4 (1 setup) strictly separate from 50-inch PS5 (2 setups)', () => {
  assert.equal(INITIAL_STATIONS.length, 16);
  assert.equal(EXACT_16_PUBLIC_SETUPS.length, 16);

  const ps4_50 = INITIAL_STATIONS.filter((s) => s.category === '50_ps4');
  const ps5_50 = INITIAL_STATIONS.filter((s) => s.category === '50_ps5');
  const ps4_32 = INITIAL_STATIONS.filter((s) => s.category === '32_ps4');
  const ps5_65 = INITIAL_STATIONS.filter((s) => s.category === '65_ps5');
  const pcs = INITIAL_STATIONS.filter((s) => s.category === 'pc');

  assert.equal(ps4_50.length, 1);
  assert.equal(ps5_50.length, 2);
  assert.equal(ps4_32.length, 3);
  assert.equal(ps5_65.length, 2);
  assert.equal(pcs.length, 8);

  assert.equal(ps4_50[0].id, '32-ps4-d');
  assert.equal(ps4_50[0].name, '50 C PS4');
  assert.equal(ps4_50[0].type, '50" TV • PS4');
  assert.equal(ps4_50[0].setupTypeId, 'tv50_ps4');

  const pub50c = EXACT_16_PUBLIC_SETUPS.find((s) => s.id === '32-ps4-d');
  assert.equal(pub50c?.name, '50 C PS4');
  assert.equal(pub50c?.category, '50_ps4');
  assert.equal(pub50c?.platform, 'PS4');

  assert.deepEqual(
    ps5_50.map((s) => s.id),
    ['50-ps5-a', '50-ps5-b'],
  );

  assert.equal(PUBLIC_SETUP_NAME_MAP['32-ps4-d'], '50 C PS4');
  assert.equal(getPublicSetupName('32-ps4-d'), '50 C PS4');
});

test('Availability engine, floor summary, session detail, and POS setups agree on 50" PS4 vs 50" PS5 counts', () => {
  const cap50c = SETUP_CAPACITY_REGISTRY['32-ps4-d'];
  assert.equal(cap50c.name, '50 C PS4');
  assert.equal(cap50c.category, '50_ps4');
  assert.equal(cap50c.platform, 'PS4');
  assert.equal(cap50c.maxPlayers, 2);

  const group50Ps5 = SETUP_GROUPS.find((g) => g.category === '50_ps5');
  const group50Ps4 = SETUP_GROUPS.find((g) => g.category === '50_ps4');
  assert.deepEqual(group50Ps5?.setupIds, ['50-ps5-a', '50-ps5-b']);
  assert.deepEqual(group50Ps4?.setupIds, ['32-ps4-d']);

  const floor = computeFloorAvailabilitySummary([], 16);
  const zone50Ps5 = floor.zones.find((z) => z.id === '50_ps5');
  const zone50Ps4 = floor.zones.find((z) => z.id === '50_ps4');
  assert.equal(zone50Ps5?.total, 2);
  assert.equal(zone50Ps4?.total, 1);

  assert.equal(RD_PHYSICAL_SETUPS.filter((s) => s.category === '50_ps5').length, 2);
  assert.equal(RD_PHYSICAL_SETUPS.filter((s) => s.category === '50_ps4').length, 1);
  assert.equal(getSetupCategoryLabel('50_ps4'), '50" PS4 Console');

  assert.equal(normalizeSetupCategoryKey('50_ps5', '32-ps4-d'), '50_ps4');
  assert.equal(normalizeSetupCategoryKey('50_ps5', '50-ps5-a'), '50_ps5');

  // Existing shop pricing rules: 50" PS4 = ₹120 (1P) / ₹200 (2P), 50" PS5 = ₹130 (1P) / ₹220 (2P)
  assert.equal(resolveSetupHourlyRateInr('32-ps4-d', 1, 'tv50_ps4'), 120);
  assert.equal(resolveSetupHourlyRateInr('32-ps4-d', 2, 'tv50_ps4'), 200);
  assert.equal(resolveSetupHourlyRateInr('32-ps4-d', 1, 'tv50_ps5'), 120);
  assert.equal(resolveSetupHourlyRateInr('50-ps5-a', 1, 'tv50_ps5'), 130);
  assert.equal(resolveSetupHourlyRateInr('50-ps5-a', 2, 'tv50_ps5'), 220);

  // POS standalone setup catalog also matches
  assert.equal(POS_SETUPS.filter((s) => s.category === '50_ps5').length, 2);
  assert.equal(POS_SETUPS.filter((s) => s.category === '50_ps4').length, 1);
});
