import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRICE_APPLICABILITY,
  PRICE_APPLICABILITY_GROUPS,
  PRICE_APPLICABILITY_OPTIONS,
  countEnabledPriceApplicability,
  sanitizePriceApplicability,
  updatePriceApplicabilityOption,
} from './priceApplicabilityModel.ts';

test('default price applicability leaves Fixed Timer and Open Timer unselected and preserves other flows', () => {
  assert.equal(DEFAULT_PRICE_APPLICABILITY.fixedTimer, false);
  assert.equal(DEFAULT_PRICE_APPLICABILITY.openTimer, false);
  assert.equal(DEFAULT_PRICE_APPLICABILITY.advancedBooking, true);
  assert.equal(DEFAULT_PRICE_APPLICABILITY.nextAvailable, true);
  assert.equal(DEFAULT_PRICE_APPLICABILITY.posBills, true);
  assert.equal(countEnabledPriceApplicability(DEFAULT_PRICE_APPLICABILITY), 3);
});

test('price applicability groups organize all 5 destinations into Time Management and POS Billing', () => {
  assert.equal(PRICE_APPLICABILITY_OPTIONS.length, 5);
  assert.deepEqual(
    PRICE_APPLICABILITY_GROUPS.map((g) => ({ id: g.id, count: g.optionKeys.length })),
    [
      { id: 'time_management', count: 4 },
      { id: 'pos_billing', count: 1 },
    ],
  );
});

test('sanitizePriceApplicability ignores invalid values and updatePriceApplicabilityOption toggles immutably', () => {
  const sanitized = sanitizePriceApplicability({
    fixedTimer: 'yes',
    openTimer: null,
    advancedBooking: false,
    posBills: true,
  });
  assert.equal(sanitized.fixedTimer, false);
  assert.equal(sanitized.openTimer, false);
  assert.equal(sanitized.advancedBooking, false);
  assert.equal(sanitized.nextAvailable, true);
  assert.equal(sanitized.posBills, true);

  const updated = updatePriceApplicabilityOption(
    DEFAULT_PRICE_APPLICABILITY,
    'fixedTimer',
    true,
    '2026-12-20T12:00:00.000Z',
  );
  assert.equal(updated.fixedTimer, true);
  assert.equal(DEFAULT_PRICE_APPLICABILITY.fixedTimer, false);
  assert.equal(updated.updatedAtIso, '2026-12-20T12:00:00.000Z');
  assert.equal(countEnabledPriceApplicability(updated), 4);
});
