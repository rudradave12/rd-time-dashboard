import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGamingRateUpdate,
  GAMING_RATE_CATEGORIES,
  getDefaultGamingRates,
  mergeLiveRatesIntoPosMatrix,
  resolveLiveExtensionRate30mInr,
  resolveLiveHourlyRateInr,
  resolveRateCategoryFromStation,
  sanitizePersistedGamingRates,
  validateGamingRateEdit,
} from './gamingRatesModel.ts';
import { createPosBillSnapshot } from './posPricing.ts';

describe('gamingRatesModel — station & category mapping', () => {
  it('strictly distinguishes 50" PS4 (32-ps4-d / 50-C) from 50" PS5 (50-ps5-a/b / 50-A/B)', () => {
    assert.equal(resolveRateCategoryFromStation('32-ps4-d'), '50_ps4');
    assert.equal(resolveRateCategoryFromStation('50-C'), '50_ps4');
    assert.equal(resolveRateCategoryFromStation('50-ps5-a'), '50_ps5');
    assert.equal(resolveRateCategoryFromStation('50-ps5-b'), '50_ps5');
    assert.equal(resolveRateCategoryFromStation('50-A'), '50_ps5');
    assert.equal(resolveRateCategoryFromStation('50-B'), '50_ps5');
    assert.equal(resolveRateCategoryFromStation('32-ps4-a'), '32_ps4');
    assert.equal(resolveRateCategoryFromStation('65-ps5-a'), '65_ps5');
    assert.equal(resolveRateCategoryFromStation('pc-01'), 'pro_pc');
    assert.equal(resolveRateCategoryFromStation('pc-02'), 'pro_pc');
    assert.equal(resolveRateCategoryFromStation('Pro-01'), 'pro_pc');
    assert.equal(resolveRateCategoryFromStation('pc-03'), 'regular_pc');
    assert.equal(resolveRateCategoryFromStation('PC-01'), 'regular_pc');
  });

  it('covers all 16 RD Game Zone setups across the 6 rate categories', () => {
    const totalStations = GAMING_RATE_CATEGORIES.reduce((sum, cat) => sum + cat.stationIds.length, 0);
    assert.equal(totalStations, 16);
    const cat50Ps4 = GAMING_RATE_CATEGORIES.find((c) => c.category === '50_ps4');
    const cat50Ps5 = GAMING_RATE_CATEGORIES.find((c) => c.category === '50_ps5');
    assert.equal(cat50Ps4?.stationIds.length, 1);
    assert.equal(cat50Ps5?.stationIds.length, 2);
  });
});

describe('gamingRatesModel — validation rules', () => {
  it('rejects empty, non-numeric, zero, negative, decimal, and out-of-bounds values', () => {
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: 'abc', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '0', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '-150', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '150.5', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '50000', extensionRate30mStr: '60' }).valid, false);
  });

  it('rejects 30-min extension rate exceeding the 1-hour rate', () => {
    const res = validateGamingRateEdit({ hourlyRateStr: '150', extensionRate30mStr: '180' });
    assert.equal(res.valid, false);
    assert.match(res.extensionError || '', /cannot exceed/i);
  });

  it('accepts valid whole INR rates and flags >=25% changes for confirmation', () => {
    const minor = validateGamingRateEdit({
      hourlyRateStr: '240',
      extensionRate30mStr: '120',
      previousHourlyRateInr: 220,
      previousExtensionRate30mInr: 120,
    });
    assert.equal(minor.valid, true);
    assert.equal(minor.requiresLargeChangeConfirm, false);

    const major = validateGamingRateEdit({
      hourlyRateStr: '300',
      extensionRate30mStr: '150',
      previousHourlyRateInr: 200,
      previousExtensionRate30mInr: 100,
    });
    assert.equal(major.valid, true);
    assert.equal(major.requiresLargeChangeConfirm, true);
    assert.match(major.changeSummary || '', /₹200 → ₹300/);
  });
});

describe('gamingRatesModel — independent propagation & historical bill immutability', () => {
  it('updates 50" PS5 2P rate without altering 50" PS4 or 32" PS4 rates', () => {
    const base = getDefaultGamingRates();
    const updated = applyGamingRateUpdate(base, {
      category: '50_ps5',
      playerCount: 2,
      hourlyRateInr: 260,
      extensionRate30mInr: 130,
    });

    // 50" PS5 stations reflect new 2P rate
    assert.equal(resolveLiveHourlyRateInr('50-ps5-a', 2, updated), 260);
    assert.equal(resolveLiveHourlyRateInr('50-ps5-b', 2, updated), 260);
    assert.equal(resolveLiveHourlyRateInr('50-A', 2, updated), 260);
    assert.equal(resolveLiveExtensionRate30mInr('50-ps5-a', 2, updated), 130);

    // 50" PS5 1P remains unchanged
    assert.equal(resolveLiveHourlyRateInr('50-ps5-a', 1, updated), 130);

    // 50" PS4 (32-ps4-d / 50-C) remains completely independent
    assert.equal(resolveLiveHourlyRateInr('32-ps4-d', 2, updated), 200);
    assert.equal(resolveLiveHourlyRateInr('50-C', 2, updated), 200);
    assert.equal(resolveLiveExtensionRate30mInr('32-ps4-d', 2, updated), 100);
  });

  it('never alters previously finalized POS bill snapshots when future rates change', () => {
    const originalRules = getDefaultGamingRates();
    const finalizedBill = createPosBillSnapshot(
      {
        customerName: 'Aarav',
        lines: [{ setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 0 }],
        payment: { mode: 'FULL_UPI', upiAmountInr: 440, cashAmountInr: 0 },
      },
      '2026-12-14T10:00:00.000Z',
      originalRules,
    ).bill;

    assert.equal(finalizedBill.totalAmountInr, 440);
    assert.equal(finalizedBill.items[0].hourlyRateSnapshotInr, 220);

    // Now staff updates 50" PS5 2P rate to ₹260/hr
    const updatedRules = applyGamingRateUpdate(originalRules, {
      category: '50_ps5',
      playerCount: 2,
      hourlyRateInr: 260,
      extensionRate30mInr: 130,
    });

    // Finalized bill stays 100% immutable
    assert.equal(finalizedBill.totalAmountInr, 440);
    assert.equal(finalizedBill.items[0].hourlyRateSnapshotInr, 220);

    // New POS bill created afterwards uses the new ₹260/hr rate
    const newBill = createPosBillSnapshot(
      {
        customerName: 'Kabir',
        lines: [{ setupId: '50-A', playerCount: 2, initialHours: 2, extensionCount: 0 }],
        payment: { mode: 'FULL_UPI', upiAmountInr: 520, cashAmountInr: 0 },
      },
      '2026-12-14T11:00:00.000Z',
      updatedRules,
    ).bill;
    assert.equal(newBill.totalAmountInr, 520);
    assert.equal(newBill.items[0].hourlyRateSnapshotInr, 260);
  });

  it('sanitizes malformed localStorage entries safely and merges into POS matrix', () => {
    const sanitized = sanitizePersistedGamingRates([
      { category: 'pro_pc', playerCount: 1, hourlyRateInr: 160, extensionRate30mInr: 80 },
      { category: '50_ps4', playerCount: 1, hourlyRateInr: -50, extensionRate30mInr: 40 }, // invalid -> ignored
      { category: 'bogus', playerCount: 1, hourlyRateInr: 999, extensionRate30mInr: 100 }, // invalid -> ignored
    ]);

    assert.equal(resolveLiveHourlyRateInr('pc-01', 1, sanitized), 160);
    assert.equal(resolveLiveHourlyRateInr('32-ps4-d', 1, sanitized), 120); // default preserved

    const merged = mergeLiveRatesIntoPosMatrix(
      {
        pricingVersion: 'test',
        setups: [],
        rules: [
          {
            id: 'r1',
            setupId: 'Pro-01',
            setupCode: 'Pro-01',
            displayName: 'Pro-01',
            category: 'pro_pc',
            categoryLabel: 'Pro PC',
            platform: 'PC',
            maxPlayers: 1,
            playerCount: 1,
            hourlyRateInr: 130,
            extensionRateInr: 70,
            isActive: true,
          },
        ],
      },
      sanitized,
    );
    assert.equal(merged?.rules[0].hourlyRateInr, 160);
    assert.equal(merged?.rules[0].extensionRateInr, 80);
  });
});
