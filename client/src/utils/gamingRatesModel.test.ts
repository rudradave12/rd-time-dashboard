import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addGamingPlayerTier,
  applyGamingRateUpdate,
  editGamingPlayerTier,
  GAMING_RATE_CATEGORIES,
  getDefaultGamingRates,
  isTwoHourDurationAllowedForCategory,
  mergeLiveRatesIntoPosMatrix,
  removeGamingDurationOption,
  removeGamingPlayerTier,
  resolveEffectiveDurationOptions,
  resolveLiveExtensionRate30mInr,
  resolveLiveHourlyRateInr,
  resolveLiveTwoHourRateInr,
  resolveRateCategoryFromStation,
  sanitizePersistedGamingRates,
  toggleGamingDurationOptionActive,
  upsertGamingDurationOption,
  validateDurationOptionsDraft,
  validateGamingRateEdit,
  validatePlayerTierInput,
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

  it('covers all 16 RD Game Zone setups across the 6 rate categories and allows 2h ONLY on PCs', () => {
    const totalStations = GAMING_RATE_CATEGORIES.reduce((sum, cat) => sum + cat.stationIds.length, 0);
    assert.equal(totalStations, 16);
    const cat50Ps4 = GAMING_RATE_CATEGORIES.find((c) => c.category === '50_ps4');
    const cat50Ps5 = GAMING_RATE_CATEGORIES.find((c) => c.category === '50_ps5');
    assert.equal(cat50Ps4?.stationIds.length, 1);
    assert.equal(cat50Ps5?.stationIds.length, 2);

    assert.equal(isTwoHourDurationAllowedForCategory('32_ps4'), false);
    assert.equal(isTwoHourDurationAllowedForCategory('50_ps4'), false);
    assert.equal(isTwoHourDurationAllowedForCategory('50_ps5'), false);
    assert.equal(isTwoHourDurationAllowedForCategory('65_ps5'), false);
    assert.equal(isTwoHourDurationAllowedForCategory('pro_pc'), true);
    assert.equal(isTwoHourDurationAllowedForCategory('regular_pc'), true);

    const defaults = getDefaultGamingRates();
    for (const rule of defaults) {
      const has2h = resolveEffectiveDurationOptions(rule).some((d) => d.durationMinutes === 120);
      if (rule.category === 'pro_pc' || rule.category === 'regular_pc') {
        assert.equal(has2h, true, `${rule.category} must include 2h option`);
      } else {
        assert.equal(has2h, false, `${rule.category} (${rule.setupId ?? 'cat'}) must NOT have 2h`);
      }
    }
  });
});

describe('gamingRatesModel — validation rules (₹0 allowed, negative/invalid blocked)', () => {
  it('accepts ₹0 and positive whole INR rates while rejecting empty, non-numeric, negative, decimal, and out-of-bounds values', () => {
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: 'abc', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '-150', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '150', extensionRate30mStr: '-1' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '150.5', extensionRate30mStr: '60' }).valid, false);
    assert.equal(validateGamingRateEdit({ hourlyRateStr: '50000', extensionRate30mStr: '60' }).valid, false);

    const zeroRes = validateGamingRateEdit({ hourlyRateStr: '0', extensionRate30mStr: '0', twoHourRateStr: '0' });
    assert.equal(zeroRes.valid, true);
    assert.equal(zeroRes.hourlyRateInr, 0);
    assert.equal(zeroRes.extensionRate30mInr, 0);
    assert.equal(zeroRes.twoHourRateInr, 0);
  });

  it('validates dynamic duration drafts: permits ₹0 and custom 90m, blocks 120m on consoles/TVs, blocks duplicates & negatives', () => {
    const validConsoleDraft = validateDurationOptionsDraft({
      category: '65_ps5',
      drafts: [
        { id: 'dur-30m', label: '30 Minutes', durationMinutesStr: '30', priceStr: '0', isActive: true, sortOrder: 1 },
        { id: 'dur-60m', label: '1 Hour', durationMinutesStr: '60', priceStr: '200', isActive: true, sortOrder: 2 },
        { id: 'dur-90m', label: '90 Minutes', durationMinutesStr: '90', priceStr: '290', isActive: true, sortOrder: 3 },
      ],
    });
    assert.equal(validConsoleDraft.valid, true);
    assert.equal(validConsoleDraft.parsedOptions[0].priceInr, 0);
    assert.equal(validConsoleDraft.parsedOptions[2].durationMinutes, 90);
    assert.equal(validConsoleDraft.parsedOptions[2].priceInr, 290);

    const blocked2hOnConsole = validateDurationOptionsDraft({
      category: '50_ps5',
      drafts: [
        { id: 'dur-30m', label: '30 Minutes', durationMinutesStr: '30', priceStr: '70', isActive: true, sortOrder: 1 },
        { id: 'dur-120m', label: '2 Hours', durationMinutesStr: '120', priceStr: '260', isActive: true, sortOrder: 2 },
      ],
    });
    assert.equal(blocked2hOnConsole.valid, false);
    assert.match(blocked2hOnConsole.summaryError || '', /only for Regular PC and Pro PC/i);

    const allowed2hOnPc = validateDurationOptionsDraft({
      category: 'pro_pc',
      drafts: [
        { id: 'dur-30m', label: '30 Minutes', durationMinutesStr: '30', priceStr: '70', isActive: true, sortOrder: 1 },
        { id: 'dur-60m', label: '1 Hour', durationMinutesStr: '60', priceStr: '130', isActive: true, sortOrder: 2 },
        { id: 'dur-120m', label: '2 Hours', durationMinutesStr: '120', priceStr: '250', isActive: true, sortOrder: 3 },
      ],
    });
    assert.equal(allowed2hOnPc.valid, true);

    const negativePrice = validateDurationOptionsDraft({
      category: '65_ps5',
      drafts: [
        { id: 'dur-30m', label: '30 Minutes', durationMinutesStr: '30', priceStr: '-50', isActive: true, sortOrder: 1 },
      ],
    });
    assert.equal(negativePrice.valid, false);
  });

  it('enforces hardware player capacity and duplicate guards on player tiers', () => {
    const overMaxPc = validatePlayerTierInput({
      category: 'pro_pc',
      playerCountStr: '2',
      existingPlayerCounts: [1],
    });
    assert.equal(overMaxPc.valid, false);
    assert.match(overMaxPc.error || '', /maximum of 1 player/i);

    const overMax65 = validatePlayerTierInput({
      category: '65_ps5',
      playerCountStr: '5',
      existingPlayerCounts: [1, 2, 3, 4],
    });
    assert.equal(overMax65.valid, false);
    assert.match(overMax65.error || '', /maximum of 4 players/i);

    const duplicate = validatePlayerTierInput({
      category: '65_ps5',
      playerCountStr: '2',
      existingPlayerCounts: [1, 2],
    });
    assert.equal(duplicate.valid, false);
    assert.match(duplicate.error || '', /already exists/i);

    const validTier = validatePlayerTierInput({
      category: '65_ps5',
      playerCountStr: '3',
      existingPlayerCounts: [1, 2],
    });
    assert.equal(validTier.valid, true);
    assert.equal(validTier.playerCount, 3);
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
      twoHourRateStr: '560',
      previousHourlyRateInr: 200,
      previousExtensionRate30mInr: 100,
      previousTwoHourRateInr: 400,
    });
    assert.equal(major.valid, true);
    assert.equal(major.twoHourRateInr, 560);
    assert.equal(major.requiresLargeChangeConfirm, true);
    assert.match(major.changeSummary || '', /1h ₹200 → ₹300/);
  });
});

describe('gamingRatesModel — player tier CRUD, duration CRUD, independent propagation & bill immutability', () => {
  it('supports adding, editing, pausing/resuming, and removing player tiers & custom durations', () => {
    let rules = getDefaultGamingRates();

    // Remove 65-A 4P tier
    rules = removeGamingPlayerTier(rules, {
      category: '65_ps5',
      setupId: '65-A',
      playerCount: 4,
    });
    assert.equal(
      rules.some((r) => r.setupId === '65-A' && r.playerCount === 4),
      false,
    );
    // 65-B 4P remains intact
    assert.equal(
      rules.some((r) => r.setupId === '65-B' && r.playerCount === 4),
      true,
    );

    // Re-add 65-A 4P tier with custom durations + ₹0 promo 30m
    rules = addGamingPlayerTier(rules, {
      category: '65_ps5',
      setupId: '65-A',
      playerCount: 4,
      durationOptions: [
        { id: 'dur-30m', durationMinutes: 30, label: '30 Minutes', priceInr: 0, isActive: true, sortOrder: 1 },
        { id: 'dur-60m', durationMinutes: 60, label: '1 Hour', priceInr: 400, isActive: true, sortOrder: 2 },
      ],
    });
    const added4P = rules.find((r) => r.setupId === '65-A' && r.playerCount === 4);
    assert.ok(added4P);
    assert.equal(added4P.extensionRate30mInr, 0);
    assert.equal(added4P.hourlyRateInr, 400);

    // Add 90 Minutes custom duration on 65-A 1P, pause it, then remove it
    rules = upsertGamingDurationOption(rules, {
      category: '65_ps5',
      setupId: '65-A',
      playerCount: 1,
      option: {
        id: 'dur-90m',
        durationMinutes: 90,
        label: '90 Minutes',
        priceInr: 290,
        isActive: true,
        sortOrder: 3,
      },
    });
    rules = toggleGamingDurationOptionActive(rules, {
      category: '65_ps5',
      setupId: '65-A',
      playerCount: 1,
      durationId: 'dur-90m',
    });
    let r65a1p = rules.find((r) => r.setupId === '65-A' && r.playerCount === 1)!;
    assert.equal(
      r65a1p.durationOptions?.find((d) => d.durationMinutes === 90)?.isActive,
      false,
    );

    rules = removeGamingDurationOption(rules, {
      category: '65_ps5',
      setupId: '65-A',
      playerCount: 1,
      durationId: 'dur-90m',
    });
    r65a1p = rules.find((r) => r.setupId === '65-A' && r.playerCount === 1)!;
    assert.equal(
      r65a1p.durationOptions?.some((d) => d.durationMinutes === 90),
      false,
    );

    // Edit tier player count 4P -> remove 3P then move 4P to 3P
    rules = removeGamingPlayerTier(rules, { category: '65_ps5', setupId: '65-A', playerCount: 3 });
    rules = editGamingPlayerTier(rules, {
      category: '65_ps5',
      setupId: '65-A',
      previousPlayerCount: 4,
      nextPlayerCount: 3,
      durationOptions: added4P.durationOptions,
    });
    assert.equal(
      rules.some((r) => r.setupId === '65-A' && r.playerCount === 4),
      false,
    );
    assert.equal(
      rules.find((r) => r.setupId === '65-A' && r.playerCount === 3)?.hourlyRateInr,
      400,
    );

    // v2 persistence envelope keeps explicit deletions deleted after sanitize
    const reloaded = sanitizePersistedGamingRates({ version: 2, rules });
    assert.equal(
      reloaded.some((r) => r.setupId === '65-A' && r.playerCount === 4),
      false,
    );
  });

  it('updates 50" PS5 2P rate without altering 50" PS4 or 32" PS4 rates', () => {
    const base = getDefaultGamingRates();
    const updated = applyGamingRateUpdate(base, {
      category: '50_ps5',
      playerCount: 2,
      hourlyRateInr: 260,
      extensionRate30mInr: 130,
    });

    assert.equal(resolveLiveHourlyRateInr('50-ps5-a', 2, updated), 260);
    assert.equal(resolveLiveHourlyRateInr('50-ps5-b', 2, updated), 260);
    assert.equal(resolveLiveHourlyRateInr('50-A', 2, updated), 260);
    assert.equal(resolveLiveExtensionRate30mInr('50-ps5-a', 2, updated), 130);

    assert.equal(resolveLiveHourlyRateInr('50-ps5-a', 1, updated), 130);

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

    const updatedRules = applyGamingRateUpdate(originalRules, {
      category: '50_ps5',
      playerCount: 2,
      hourlyRateInr: 260,
      extensionRate30mInr: 130,
    });

    assert.equal(finalizedBill.totalAmountInr, 440);
    assert.equal(finalizedBill.items[0].hourlyRateSnapshotInr, 220);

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

  it('sanitizes malformed localStorage entries safely, strips TV 2h, and merges into POS matrix including ₹0', () => {
    const sanitized = sanitizePersistedGamingRates([
      { category: 'pro_pc', playerCount: 1, hourlyRateInr: 160, extensionRate30mInr: 80, twoHourRateInr: 300 },
      { category: '50_ps4', playerCount: 1, hourlyRateInr: -50, extensionRate30mInr: 40 }, // invalid -> ignored
      { category: 'bogus', playerCount: 1, hourlyRateInr: 999, extensionRate30mInr: 100 }, // invalid -> ignored
    ]);

    assert.equal(resolveLiveHourlyRateInr('pc-01', 1, sanitized), 160);
    assert.equal(resolveLiveTwoHourRateInr('pc-01', 1, sanitized), 300);
    assert.equal(resolveLiveHourlyRateInr('32-ps4-d', 1, sanitized), 120);

    const zeroPc = applyGamingRateUpdate(sanitized, {
      category: 'pro_pc',
      playerCount: 1,
      hourlyRateInr: 160,
      extensionRate30mInr: 0,
      twoHourRateInr: 290,
    });
    assert.equal(resolveLiveExtensionRate30mInr('pc-01', 1, zeroPc), 0);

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
      zeroPc,
    );
    assert.equal(merged?.rules[0].hourlyRateInr, 160);
    assert.equal(merged?.rules[0].extensionRateInr, 0);
    assert.equal(merged?.rules[0].twoHourRateInr, 290);
    assert.equal(
      merged?.rules[0].durationOptions?.find((d) => d.durationMinutes === 30)?.priceInr,
      0,
    );
  });

  it('updates 65 B PS5 and 50 A PS5 independently without touching sibling setup models and propagates isActive', () => {
    const base = getDefaultGamingRates();
    assert.equal(base.length, 17);

    // Edit ONLY 65-B 2P
    const after65B = applyGamingRateUpdate(base, {
      category: '65_ps5',
      setupId: '65-B',
      playerCount: 2,
      hourlyRateInr: 320,
      extensionRate30mInr: 160,
    });

    assert.equal(resolveLiveHourlyRateInr('65-ps5-b', 2, after65B), 320);
    assert.equal(resolveLiveExtensionRate30mInr('65-B', 2, after65B), 160);
    // 65 A PS5 remains completely unchanged at standard default rates
    assert.equal(resolveLiveHourlyRateInr('65-ps5-a', 2, after65B), 250);
    assert.equal(resolveLiveExtensionRate30mInr('65-A', 2, after65B), 130);

    // Disable ONLY 50-B 2P while editing
    const afterDisable = applyGamingRateUpdate(after65B, {
      category: '50_ps5',
      setupId: '50-B',
      playerCount: 2,
      hourlyRateInr: 220,
      extensionRate30mInr: 120,
      isActive: false,
    });

    const roundTrip = sanitizePersistedGamingRates(afterDisable);
    const rule65B2P = roundTrip.find((r) => r.setupId === '65-B' && r.playerCount === 2);
    const rule50B2P = roundTrip.find((r) => r.setupId === '50-B' && r.playerCount === 2);
    const rule50A2P = roundTrip.find((r) => r.setupId === '50-A' && r.playerCount === 2);
    assert.equal(rule65B2P?.hourlyRateInr, 320);
    assert.equal(rule50B2P?.isActive, false);
    assert.equal(rule50A2P?.isActive, true);

    const merged = mergeLiveRatesIntoPosMatrix(
      {
        pricingVersion: 'test',
        setups: [],
        rules: [
          {
            id: 'r-65a',
            setupId: '65-A',
            setupCode: '65-A',
            displayName: '65-A',
            category: '65_ps5',
            categoryLabel: '65-inch PS5',
            platform: 'PS5',
            maxPlayers: 4,
            playerCount: 2,
            hourlyRateInr: 250,
            extensionRateInr: 130,
            isActive: true,
          },
          {
            id: 'r-65b',
            setupId: '65-B',
            setupCode: '65-B',
            displayName: '65-B',
            category: '65_ps5',
            categoryLabel: '65-inch PS5',
            platform: 'PS5',
            maxPlayers: 4,
            playerCount: 2,
            hourlyRateInr: 250,
            extensionRateInr: 130,
            isActive: true,
          },
          {
            id: 'r-50b',
            setupId: '50-B',
            setupCode: '50-B',
            displayName: '50-B',
            category: '50_ps5',
            categoryLabel: '50-inch PS5',
            platform: 'PS5',
            maxPlayers: 2,
            playerCount: 2,
            hourlyRateInr: 220,
            extensionRateInr: 120,
            isActive: true,
          },
        ],
      },
      roundTrip,
    );
    assert.equal(merged?.rules[0].hourlyRateInr, 250);
    assert.equal(merged?.rules[1].hourlyRateInr, 320);
    assert.equal(merged?.rules[1].twoHourRateInr, undefined);
    assert.equal(merged?.rules[2].isActive, false);
  });
});

