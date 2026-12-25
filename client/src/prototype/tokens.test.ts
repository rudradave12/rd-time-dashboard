import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RD_COLORS,
  RD_MOTION,
  RD_RADII,
  RD_SPACING,
  RD_TYPOGRAPHY,
  formatTabularDuration,
} from './tokens.ts';
import {
  PHASE_0_SCREEN_INVENTORY,
  PRESERVED_PRODUCTION_CONTRACTS,
} from './screenInventory.ts';

test('RD_COLORS matches authoritative Orange Glassmorphism palette verbatim', () => {
  assert.equal(RD_COLORS.brandOrange, '#F16B36');
  assert.equal(RD_COLORS.warmOrange, '#FFAA65');
  assert.equal(RD_COLORS.apricot, '#FFD5B6');
  assert.equal(RD_COLORS.light.primary, '#A93800');
  assert.equal(RD_COLORS.light.surface, '#FFF6EE');
  assert.equal(RD_COLORS.light.onSurface, '#24232B');
  assert.equal(RD_COLORS.light.inverseSurface, '#24232B');
  assert.equal(RD_COLORS.light.inverseOnSurface, '#FFF6EE');
});

test('RD_TYPOGRAPHY, spacing, radii, and motion match rd_time_design_system.md', () => {
  assert.equal(RD_TYPOGRAPHY.scale['display-lg'].fontFamily, 'Mulish');
  assert.equal(RD_TYPOGRAPHY.scale['display-lg'].fontSize, 36);
  assert.equal(RD_TYPOGRAPHY.scale['body-md'].fontFamily, 'Instrument Sans');
  assert.equal(RD_TYPOGRAPHY.scale['mono-md'].fontFamily, 'Source Code Pro');
  assert.equal(RD_SPACING.pageMargin, 16);
  assert.equal(RD_SPACING.navClearance, 96);
  assert.equal(RD_RADII.default, 14);
  assert.equal(RD_RADII.xl, 32);
  assert.equal(RD_MOTION.press.durationMs, 120);
  assert.equal(RD_MOTION.progressFill.durationMs, 500);
});

test('formatTabularDuration outputs zero-padded HH:MM:SS', () => {
  assert.equal(formatTabularDuration(0), '00:00:00');
  assert.equal(formatTabularDuration(65), '00:01:05');
  assert.equal(formatTabularDuration(5025), '01:23:45');
  assert.equal(formatTabularDuration(-12), '00:00:00');
});

test('Phase 0 inventory contains all 24 screens in mobile-first order and all 8 preserved contracts', () => {
  assert.equal(PHASE_0_SCREEN_INVENTORY.length, 24);
  assert.equal(PHASE_0_SCREEN_INVENTORY[0].name, 'Login & Pre-Login Welcome');
  assert.equal(PHASE_0_SCREEN_INVENTORY[1].name, 'Mobile Main Dashboard');
  assert.equal(PHASE_0_SCREEN_INVENTORY[23].name, 'Operations Board & Conflict Mgmt');
  assert.equal(PRESERVED_PRODUCTION_CONTRACTS.length, 8);
});
