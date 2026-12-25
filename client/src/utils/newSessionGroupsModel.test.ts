import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_STATIONS, type PhysicalStationInfo } from '@rd-dashboard/shared';
import {
  NEW_SESSION_CATEGORY_TABS,
  formatPlayerGroupHeading,
  formatStationShortCode,
  getSupportedPlayerOptions,
  groupSetupsByCategory,
  groupSetupsByPlayerCapacity,
  resolveAllowedPlayerOptions,
  resolveNewSessionCategoryId,
  splitFormattedClockTime,
} from './newSessionGroupsModel.ts';
import { SETUP_CAPACITY_REGISTRY, type SetupCapacityRule } from './availabilityEngine.ts';

const SAMPLE_SETUPS: readonly SetupCapacityRule[] = [
  { id: '32-ps4-a', name: '32 A PS4', category: '32_ps4', platform: 'PS4', maxPlayers: 1 },
  { id: '50-ps5-a', name: '50 A PS5', category: '50_ps5', platform: 'PS5', maxPlayers: 2 },
  { id: '32-ps4-d', name: '50 C PS4', category: '50_ps4', platform: 'PS4', maxPlayers: 2 },
  { id: '65-ps5-a', name: '65 A PS5', category: '65_ps5', platform: 'PS5', maxPlayers: 4 },
  { id: 'pc-01', name: 'PRO PC 01', category: 'pc', platform: 'PC', maxPlayers: 1 },
  { id: 'pc-03', name: 'PC 03', category: 'pc', platform: 'PC', maxPlayers: 1 },
];

const INITIAL_META_MAP: Record<string, PhysicalStationInfo> = Object.fromEntries(
  INITIAL_STATIONS.map((station) => [station.id, station]),
);

test('groupSetupsByCategory distributes all 16 authoritative stations exactly once into the 6 required categories in exact order', () => {
  const allRegistrySetups = Object.values(SETUP_CAPACITY_REGISTRY);
  const groups = groupSetupsByCategory(allRegistrySetups, INITIAL_META_MAP);

  assert.deepEqual(
    groups.map((g) => ({
      categoryId: g.categoryId,
      heading: g.heading,
      maxPlayers: g.maxPlayers,
      ids: g.setups.map((s) => s.id),
      names: g.setups.map((s) => s.name),
    })),
    [
      {
        categoryId: '32_ps4',
        heading: '32-inch PS4',
        maxPlayers: 1,
        ids: ['32-ps4-a', '32-ps4-b', '32-ps4-c'],
        names: ['32 A PS4', '32 B PS4', '32 C PS4'],
      },
      {
        categoryId: '50_ps4',
        heading: '50-inch PS4',
        maxPlayers: 2,
        ids: ['32-ps4-d'],
        names: ['50 C PS4'],
      },
      {
        categoryId: '50_ps5',
        heading: '50-inch PS5',
        maxPlayers: 2,
        ids: ['50-ps5-a', '50-ps5-b'],
        names: ['50 A PS5', '50 B PS5'],
      },
      {
        categoryId: '65_ps5',
        heading: '65-inch PS5',
        maxPlayers: 4,
        ids: ['65-ps5-a', '65-ps5-b'],
        names: ['65 A PS5', '65 B PS5'],
      },
      {
        categoryId: 'pc_reg',
        heading: 'Regular PC',
        maxPlayers: 1,
        ids: ['pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08'],
        names: ['PC 03', 'PC 04', 'PC 05', 'PC 06', 'PC 07', 'PC 08'],
      },
      {
        categoryId: 'pc_pro',
        heading: 'Pro PC',
        maxPlayers: 1,
        ids: ['pc-01', 'pc-02'],
        names: ['PRO PC 01', 'PRO PC 02'],
      },
    ],
  );

  // Verify exactly 16 unique physical setups and zero duplicates
  const seenIds = groups.flatMap((g) => g.setups.map((s) => s.id));
  assert.equal(seenIds.length, 16);
  assert.equal(new Set(seenIds).size, 16);

  // Verify category filter tab order matches the exact specification
  assert.deepEqual(
    NEW_SESSION_CATEGORY_TABS.map((t) => t.id),
    ['ALL', '32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pc_reg', 'pc_pro'],
  );
});

test('groupSetupsByCategory deduplicates duplicate entries and separates Regular PC from Pro PC even without stationMeta', () => {
  const all = Object.values(SETUP_CAPACITY_REGISTRY);
  const duplicated = [...all, SETUP_CAPACITY_REGISTRY['32-ps4-d'], SETUP_CAPACITY_REGISTRY['pc-01']];
  const groups = groupSetupsByCategory(duplicated);

  assert.equal(groups.length, 6);
  assert.equal(groups.flatMap((g) => g.setups).length, 16);
  assert.equal(resolveNewSessionCategoryId(SETUP_CAPACITY_REGISTRY['32-ps4-d']), '50_ps4');
  assert.equal(
    resolveNewSessionCategoryId(SETUP_CAPACITY_REGISTRY['32-ps4-d'], {
      setupTypeId: 'tv50_ps5',
      category: '50_ps5',
    }),
    '50_ps4',
  );
  assert.equal(resolveNewSessionCategoryId(SETUP_CAPACITY_REGISTRY['pc-01']), 'pc_pro');
  assert.equal(resolveNewSessionCategoryId(SETUP_CAPACITY_REGISTRY['pc-03']), 'pc_reg');
});

test('resolveAllowedPlayerOptions honors station allowedPlayerCounts strictly and falls back to 1..maxPlayers', () => {
  assert.deepEqual(resolveAllowedPlayerOptions(4, [1, 2, 3, 4]), [1, 2, 3, 4]);
  assert.deepEqual(resolveAllowedPlayerOptions(4, [2, 4, 99, 2]), [2, 4]);
  assert.deepEqual(resolveAllowedPlayerOptions(2, undefined), [1, 2]);
  assert.deepEqual(resolveAllowedPlayerOptions(1, [1]), [1]);
});

test('groupSetupsByPlayerCapacity derives groups dynamically in ascending order with no empty groups', () => {
  const groups = groupSetupsByPlayerCapacity(SAMPLE_SETUPS);
  assert.deepEqual(
    groups.map((g) => ({
      cap: g.playerCapacity,
      heading: g.heading,
      count: g.setups.length,
    })),
    [
      { cap: 1, heading: '1 PERSON', count: 3 },
      { cap: 2, heading: '2 PERSONS', count: 2 },
      { cap: 4, heading: '4 PERSONS', count: 1 },
    ],
  );
  assert.deepEqual(
    groups[0].setups.map((s) => s.id),
    ['32-ps4-a', 'pc-01', 'pc-03'],
  );
});

test('groupSetupsByPlayerCapacity omits unused tiers when filtering a single category', () => {
  const onlyPs5Large = SAMPLE_SETUPS.filter((s) => s.category === '65_ps5');
  const groups = groupSetupsByPlayerCapacity(onlyPs5Large);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].playerCapacity, 4);
  assert.equal(groups[0].heading, '4 PERSONS');
});

test('formatPlayerGroupHeading, getSupportedPlayerOptions, formatStationShortCode and splitFormattedClockTime', () => {
  assert.equal(formatPlayerGroupHeading(1), '1 PERSON');
  assert.equal(formatPlayerGroupHeading(2), '2 PERSONS');
  assert.equal(formatPlayerGroupHeading(4), '4 PERSONS');

  assert.deepEqual(getSupportedPlayerOptions(1), [1]);
  assert.deepEqual(getSupportedPlayerOptions(2), [1, 2]);
  assert.deepEqual(getSupportedPlayerOptions(4), [1, 2, 3, 4]);

  assert.equal(formatStationShortCode({ id: '65-ps5-a', name: '65 A PS5' }), '65-A');
  assert.equal(formatStationShortCode({ id: 'pc-01', name: 'PRO PC 01' }), 'PRO-01');
  assert.equal(formatStationShortCode({ id: 'pc-03', name: 'PC 03' }), 'PC-03');

  assert.deepEqual(splitFormattedClockTime('09:45 AM'), {
    timePart: '09:45',
    periodPart: 'AM',
  });
  assert.deepEqual(splitFormattedClockTime('11:30 pm'), {
    timePart: '11:30',
    periodPart: 'PM',
  });
});
