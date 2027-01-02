import test from 'node:test';
import assert from 'node:assert/strict';
import type { WalletMemberCardTheme, WalletTransactionRecord } from '@rd-dashboard/shared';
import {
  DIGITAL_WALLET_TABS,
  WALLET_CARD_THEME_METADATA,
  WALLET_MEMBER_CARD_THEMES,
  applySearchPresetFilter,
  assignNextMemberCardTheme,
  computeIstCalendarExpiryPreviewIso,
  createEmptyWalletOverview,
  deriveEffectiveMemberStatus,
  extractAvatarPathForLiveRpc,
  formatMaskedMemberCard,
  formatMemberExpiry,
  formatMemberExpiryFull,
  formatWalletCurrencyParts,
  getDigitalWalletTabTitle,
  getIstExpiryTimelineMeta,
  getMemberInitials,
  getMemberStatusMeta,
  getTransactionSignedDisplay,
  mapRegistrationInputToLiveRpcPayload,
  normalizeLiveWalletTopupResult,
  normalizeWalletExpiryQueueResponse,
  normalizeWalletMemberHistoryItem,
  normalizeWalletMemberHistoryResponse,
  normalizeWalletMemberMutationResult,
  normalizeWalletMemberProfileResponse,
  normalizeWalletMembersListResponse,
  normalizeWalletOverviewResponse,
  normalizeWalletPhoneLookupResult,
  normalizeWalletTopupMutationResult,
  parseCardTheme,
  sanitizeWalletAvatarUrl,
  validateMemberRegistrationDraft,
  validateWalletSearchQuery,
  validateWalletTopupDraft,
} from './digitalWalletModel';

test('DIGITAL_WALLET_TABS defines exact 5 navigation tabs and contextual titles', () => {
  assert.deepEqual(DIGITAL_WALLET_TABS, ['home', 'search', 'members', 'registration', 'expiry']);
  assert.equal(getDigitalWalletTabTitle('home', false), 'Digital Wallet');
  assert.equal(getDigitalWalletTabTitle('search', false), 'Search Members');
  assert.equal(getDigitalWalletTabTitle('members', false), 'Registered Members');
  assert.equal(getDigitalWalletTabTitle('registration', false), 'Add Member');
  assert.equal(getDigitalWalletTabTitle('expiry', false), 'Membership Expiry');
  assert.equal(getDigitalWalletTabTitle('members', true), 'Member Profile');
});

test('formatWalletCurrencyParts formats Indian locale rupee whole and fraction parts', () => {
  assert.deepEqual(formatWalletCurrencyParts(84250), {
    wholeText: '₹84,250',
    fractionText: '.00',
    fullText: '₹84,250.00',
  });
  assert.deepEqual(formatWalletCurrencyParts(0), {
    wholeText: '₹0',
    fractionText: '.00',
    fullText: '₹0.00',
  });
});

test('formatMaskedMemberCard and formatMemberExpiry handle RD-000001 codes and expiry dates', () => {
  assert.equal(formatMaskedMemberCard('0001', 'RD-000001'), 'RD-000001');
  assert.equal(formatMaskedMemberCard('4821', 'RDM-001'), '•••• 4821');
  assert.equal(formatMaskedMemberCard(null, 'RDM-9104'), '•••• 9104');
  assert.equal(formatMemberExpiry('2027-03-20T12:00:00.000Z'), '03/27');
  assert.match(formatMemberExpiryFull('2027-03-20T12:00:00.000Z'), /Mar 2027/);
  assert.equal(formatMemberExpiry(null), 'No Expiry');
  assert.equal(getMemberInitials('Ananya Iyer'), 'AI');
  assert.equal(getMemberInitials(''), 'RD');
});

test('IST calendar-month expiry calculation handles leap/month-end clamping accurately', () => {
  const jan31Ist = new Date('2026-01-31T06:30:00.000Z'); // Jan 31, 2026 12:00 PM IST
  const oneMonthLater = computeIstCalendarExpiryPreviewIso(1, jan31Ist);
  assert.equal(formatMemberExpiryFull(oneMonthLater), '28 Feb 2026');

  const twelveMonthsLater = computeIstCalendarExpiryPreviewIso(12, jan31Ist);
  assert.equal(formatMemberExpiryFull(twelveMonthsLater), '31 Jan 2027');
});

test('deriveEffectiveMemberStatus identifies ACTIVE, EXPIRING_SOON, EXPIRED, and BLOCKED cleanly', () => {
  const now = new Date('2026-12-23T12:00:00.000Z').getTime();
  assert.equal(deriveEffectiveMemberStatus('ACTIVE', '2027-03-01T12:00:00.000Z', 7, now), 'ACTIVE');
  assert.equal(
    deriveEffectiveMemberStatus('ACTIVE', '2026-12-26T12:00:00.000Z', 7, now),
    'EXPIRING_SOON',
  );
  assert.equal(deriveEffectiveMemberStatus('ACTIVE', '2026-12-20T12:00:00.000Z', 7, now), 'EXPIRED');
  assert.equal(deriveEffectiveMemberStatus('BLOCKED', '2027-03-01T12:00:00.000Z', 7, now), 'BLOCKED');
  assert.equal(getMemberStatusMeta('EXPIRING_SOON').label, 'EXPIRING SOON');
});

test('sanitizeWalletAvatarUrl validates http/https, /assets, storage refs, and rejects unsafe schemes or traversal', () => {
  assert.equal(
    sanitizeWalletAvatarUrl('https://cdn.rdgamezone.in/avatar.png'),
    'https://cdn.rdgamezone.in/avatar.png',
  );
  assert.equal(sanitizeWalletAvatarUrl('/assets/avatars/xbox-striker.jpg'), '/assets/avatars/xbox-striker.jpg');
  assert.equal(
    sanitizeWalletAvatarUrl('storage:wallet-member-avatars/members/wm-1/avatar_123.webp'),
    'storage:wallet-member-avatars/members/wm-1/avatar_123.webp',
  );
  assert.equal(
    sanitizeWalletAvatarUrl('storage:wallet-member-avatars/drafts/session1/capture.jpg'),
    'storage:wallet-member-avatars/drafts/session1/capture.jpg',
  );
  assert.equal(
    sanitizeWalletAvatarUrl('storage:wallet-member-avatars/members/../secret/avatar.png'),
    null,
  );
  assert.equal(sanitizeWalletAvatarUrl('data:image/png;base64,AAAA'), null);
  assert.equal(sanitizeWalletAvatarUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeWalletAvatarUrl('   '), null);
});

test('8-theme member card colour system assigns deterministic unique non-adjacent themes and maps legacy keys', () => {
  assert.equal(WALLET_MEMBER_CARD_THEMES.length, 8);
  assert.equal(parseCardTheme('lavender'), 'lavender');
  assert.equal(parseCardTheme('deep_plum'), 'deep_plum');
  assert.equal(parseCardTheme('sunset'), 'muted_apricot');
  assert.equal(parseCardTheme('obsidian'), 'deep_plum');
  assert.equal(parseCardTheme('ivory'), 'warm_pearl');
  assert.equal(parseCardTheme('mint'), 'soft_mint');
  assert.equal(parseCardTheme('unknown_theme'), 'lavender');

  assert.equal(WALLET_CARD_THEME_METADATA.deep_plum.isDarkSurface, true);
  assert.equal(WALLET_CARD_THEME_METADATA.deep_plum.inkColor, '#FFFFFF');
  for (const theme of WALLET_MEMBER_CARD_THEMES) {
    if (theme !== 'deep_plum') {
      assert.equal(WALLET_CARD_THEME_METADATA[theme].isDarkSurface, false);
      assert.equal(WALLET_CARD_THEME_METADATA[theme].inkColor, '#1B1922');
    }
  }

  const assignedSequence: WalletMemberCardTheme[] = [];
  for (let i = 0; i < 8; i += 1) {
    const next = assignNextMemberCardTheme(
      assignedSequence.map((cardTheme) => ({ cardTheme })),
    );
    assignedSequence.push(next);
  }
  assert.equal(new Set(assignedSequence).size, 8);
  assert.deepEqual(assignedSequence, [...WALLET_MEMBER_CARD_THEMES]);

  const ninth = assignNextMemberCardTheme(
    assignedSequence.map((cardTheme) => ({ cardTheme })),
  );
  assert.notEqual(ninth, assignedSequence[0]);
  assert.notEqual(ninth, assignedSequence[assignedSequence.length - 1]);
});

test('validateMemberRegistrationDraft enforces name, mobile, email, duration, and opening wallet', () => {
  const valid = validateMemberRegistrationDraft({
    fullName: '  Aarav   Sharma ',
    phone: '+91 98765-43210',
    email: 'aarav@rdlounge.in',
    gamerUsername: 'AaravACE',
    avatarUrl: 'storage:wallet-member-avatars/drafts/d1/pic.jpg',
    validityMonths: 6,
    openingBalanceInr: 1500,
    openingPaymentMethod: 'UPI',
    customerId: 'cust-1',
    createSeparateCustomer: false,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.sanitized.fullName, 'Aarav Sharma');
  assert.equal(valid.sanitized.phone, '919876543210');
  assert.equal(valid.sanitized.validityMonths, 6);
  assert.equal(valid.sanitized.openingBalanceInr, 1500);
  assert.equal(valid.sanitized.openingPaymentMethod, 'UPI');
  assert.equal(valid.sanitized.customerId, 'cust-1');
  assert.equal(valid.sanitized.createSeparateCustomer, false);

  const badPhone = validateMemberRegistrationDraft({
    fullName: 'Test Player',
    phone: '1234',
    validityMonths: 12,
  });
  assert.equal(badPhone.valid, false);
  assert.match(badPhone.errors.phone || '', /mobile number/i);

  const badEmail = validateMemberRegistrationDraft({
    fullName: 'Test Player',
    phone: '9876543210',
    email: 'not-an-email',
    validityMonths: 12,
  });
  assert.equal(badEmail.valid, false);
  assert.match(badEmail.errors.email || '', /email/i);

  const badOpening = validateMemberRegistrationDraft({
    fullName: 'Test Player',
    phone: '9876543210',
    validityMonths: 12,
    openingBalanceInr: 75000,
  });
  assert.equal(badOpening.valid, false);
  assert.match(badOpening.errors.openingBalanceInr || '', /50,000/);

  const fractionalOpening = validateMemberRegistrationDraft({
    fullName: 'Test Player',
    phone: '9876543210',
    validityMonths: 12,
    openingBalanceInr: 100.5,
  });
  assert.equal(fractionalOpening.valid, false);
});

test('validateWalletSearchQuery and applySearchPresetFilter enforce safe search and presets', () => {
  assert.deepEqual(validateWalletSearchQuery('  Aarav   RD-000001 '), {
    valid: true,
    query: 'Aarav RD-000001',
    error: null,
  });
  assert.equal(validateWalletSearchQuery('drop table;').valid, false);
  assert.equal(validateWalletSearchQuery('x'.repeat(65)).valid, false);

  const sampleList = normalizeWalletMembersListResponse({
    members: [
      { id: '1', memberCode: 'RD-000001', fullName: 'Aarav', status: 'ACTIVE', balanceInr: 2500 },
      { id: '2', memberCode: 'RD-000002', fullName: 'Diya', status: 'EXPIRING_SOON', balanceInr: 600 },
      { id: '3', memberCode: 'RD-000003', fullName: 'Kabir', status: 'EXPIRED', balanceInr: 3200 },
    ],
    totalCount: 3,
  }).members;

  assert.deepEqual(applySearchPresetFilter(sampleList, 'ALL').map((m) => m.id), ['1', '2', '3']);
  assert.deepEqual(applySearchPresetFilter(sampleList, 'ACTIVE').map((m) => m.id), ['1']);
  assert.deepEqual(applySearchPresetFilter(sampleList, 'EXPIRING_SOON').map((m) => m.id), ['2', '3']);
  assert.deepEqual(applySearchPresetFilter(sampleList, 'HIGH_BALANCE').map((m) => m.id), ['1', '3']);
});

test('getIstExpiryTimelineMeta maps expired, today, 1-3d, 4-7d, renewed, and blocked accurately', () => {
  const nowMs = new Date('2026-12-23T09:00:00.000Z').getTime(); // 2:30 PM IST on Dec 23
  const base = normalizeWalletMembersListResponse({
    members: [
      { id: '1', memberCode: 'RD-000001', fullName: 'Blocked', status: 'BLOCKED', balanceInr: 0, expiresAtIso: '2026-12-20T12:00:00.000Z' },
      { id: '2', memberCode: 'RD-000002', fullName: 'Expired', status: 'EXPIRED', balanceInr: 100, expiresAtIso: '2026-12-20T12:00:00.000Z' },
      { id: '3', memberCode: 'RD-000003', fullName: 'Ends Today', status: 'EXPIRING_SOON', balanceInr: 100, expiresAtIso: '2026-12-23T15:00:00.000Z' },
      { id: '4', memberCode: 'RD-000004', fullName: 'Two Days', status: 'EXPIRING_SOON', balanceInr: 100, expiresAtIso: '2026-12-25T12:00:00.000Z' },
      { id: '5', memberCode: 'RD-000005', fullName: 'Six Days', status: 'EXPIRING_SOON', balanceInr: 100, expiresAtIso: '2026-12-29T12:00:00.000Z' },
      { id: '6', memberCode: 'RD-000006', fullName: 'Renewed', status: 'ACTIVE', balanceInr: 100, expiresAtIso: '2027-03-23T12:00:00.000Z' },
    ],
  }).members;

  assert.equal(getIstExpiryTimelineMeta(base[0], nowMs).tone, 'blocked');
  assert.equal(getIstExpiryTimelineMeta(base[1], nowMs).tone, 'crimson');
  assert.equal(getIstExpiryTimelineMeta(base[2], nowMs).tone, 'amber');
  assert.equal(getIstExpiryTimelineMeta(base[2], nowMs).isToday, true);
  assert.equal(getIstExpiryTimelineMeta(base[3], nowMs).tone, 'plum');
  assert.equal(getIstExpiryTimelineMeta(base[4], nowMs).tone, 'teal');
  assert.equal(getIstExpiryTimelineMeta(base[5], nowMs).tone, 'mint');
});

test('getTransactionSignedDisplay formats credits and debits clearly with single member focus', () => {
  const creditTx: WalletTransactionRecord = {
    id: 'wt-1',
    memberId: 'wm-1',
    memberName: 'Ananya Iyer',
    memberCode: 'RD-000002',
    memberAvatarUrl: null,
    direction: 'CREDIT',
    txType: 'TOPUP_UPI',
    txLabel: 'UPI Top-Up',
    status: 'COMPLETED',
    amountInr: 2000,
    balanceAfterInr: 4820,
    referenceType: null,
    referenceId: null,
    referenceLabel: null,
    occurredAtIso: '2026-12-23T05:12:00.000Z',
  };
  const nowSameDay = new Date('2026-12-23T08:00:00.000Z').getTime();
  const creditDisplay = getTransactionSignedDisplay(creditTx, true, nowSameDay);
  assert.equal(creditDisplay.amountText, '+₹2,000');
  assert.equal(creditDisplay.isCredit, true);
  assert.match(creditDisplay.subtitle, /^UPI Top-Up · /);
  assert.equal(creditDisplay.statusNote, null);

  const debitTx: WalletTransactionRecord = {
    ...creditTx,
    id: 'wt-2',
    direction: 'DEBIT',
    txType: 'SESSION_FIXED_DEBIT',
    txLabel: 'PS5-02 Session',
    amountInr: 150,
    status: 'REVERSED',
  };
  const debitDisplay = getTransactionSignedDisplay(debitTx, false, nowSameDay);
  assert.equal(debitDisplay.amountText, '−₹150');
  assert.equal(debitDisplay.isCredit, false);
  assert.equal(debitDisplay.statusNote, 'Reversed');
});

test('normalizers preserve backend pool, directory, expiry queue, profile, and mutation truth', () => {
  const normalized = normalizeWalletOverviewResponse({
    pool: {
      totalWalletPoolInr: 12500,
      eligibleMemberWalletCount: 3,
      registeredMemberCount: 4,
      activeMemberCount: 2,
      expiringSoonMemberCount: 1,
      expiredMemberCount: 1,
      blockedMemberCount: 1,
    },
    members: [
      {
        id: 'wm-1',
        memberCode: 'RD-000001',
        cardLast4: '0001',
        customerId: 'cust-1',
        sharedPhoneCardCount: 2,
        fullName: 'Aarav Sharma',
        cardTheme: 'sunset',
        status: 'ACTIVE',
        balanceInr: 2450,
        expiresAtIso: '2027-03-31T18:29:59.000Z',
        isActiveWallet: true,
      },
      {
        id: 'wm-2',
        memberCode: 'RD-000002',
        cardLast4: '0002',
        fullName: 'Ananya Iyer',
        cardTheme: 'powder_blue',
        status: 'EXPIRING_SOON',
        balanceInr: 4820,
        expiresAtIso: '2026-12-26T18:29:59.000Z',
        isActiveWallet: true,
      },
    ],
    totalMembersInFeed: 4,
    recentTransactions: [],
  });

  assert.equal(normalized.pool.totalWalletPoolInr, 12500);
  assert.equal(normalized.pool.expiringSoonMemberCount, 1);
  assert.equal(normalized.members.length, 2);
  assert.equal(normalized.members[0].cardTheme, 'muted_apricot');
  assert.equal(normalized.members[0].customerId, 'cust-1');
  assert.equal(normalized.members[0].sharedPhoneCardCount, 2);
  assert.equal(normalized.members[1].status, 'EXPIRING_SOON');
  assert.equal(normalized.canEditSettings, false);

  const list = normalizeWalletMembersListResponse({
    members: normalized.members,
    totalCount: 2,
    counts: { all: 4, active: 2, expiringSoon: 1, expired: 1, blocked: 0 },
  });
  assert.equal(list.counts.expiringSoon, 1);
  assert.equal(list.members[0].memberCode, 'RD-000001');

  const queue = normalizeWalletExpiryQueueResponse({
    items: [normalized.members[1]],
    renewedItems: [normalized.members[0]],
    totalCount: 1,
    expiringSoonCount: 1,
    expiredCount: 0,
    todayCount: 0,
    next7dCount: 1,
    blockedCount: 0,
    renewedCount: 1,
  });
  assert.equal(queue.expiringSoonCount, 1);
  assert.equal(queue.renewedCount, 1);
  assert.ok(queue.renewedItems);
  assert.equal(queue.renewedItems.length, 1);
  assert.equal(queue.items.length, 1);

  const profile = normalizeWalletMemberProfileResponse({
    member: normalized.members[0],
    transactions: [],
    audits: [
      {
        id: 'aud-1',
        actionType: 'MEMBER_CREATED',
        validityMonths: 12,
        newStatus: 'ACTIVE',
        reason: 'Counter registration',
        createdAtIso: '2026-12-23T08:00:00.000Z',
      },
    ],
    linkedActivity: {
      posBillsCount: 3,
      sessionsCount: 5,
      bookingsCount: 2,
    },
  });
  assert.equal(profile.member.memberCode, 'RD-000001');
  assert.equal(profile.audits.length, 1);
  assert.equal(profile.linkedActivity.posBillsCount, 3);
  assert.equal(profile.linkedActivity.sessionsCount, 5);
  assert.equal(profile.linkedActivity.bookingsCount, 2);

  const mutation = normalizeWalletMemberMutationResult({
    member: normalized.members[0],
    idempotentReplay: true,
  });
  assert.equal(mutation.idempotentReplay, true);
  assert.equal(mutation.member.memberCode, 'RD-000001');

  const empty = createEmptyWalletOverview();
  assert.equal(empty.pool.totalWalletPoolInr, 0);
  assert.equal(empty.members.length, 0);
  assert.equal(getMemberStatusMeta('BLOCKED').label, 'BLOCKED');
});

test('phone lookup normalizer and top-up validation enforce multi-card accuracy', () => {
  const lookup = normalizeWalletPhoneLookupResult({
    phone: '+91 98765 00001',
    matchingCardsCount: 2,
    customers: [
      { customerId: 'cust-1', fullName: 'Aarav', phone: '9876500001', cardCount: 2 },
    ],
    cards: [
      {
        id: 'wm-1',
        memberCode: 'RD-001025',
        customerId: 'cust-1',
        sharedPhoneCardCount: 2,
        fullName: 'Aarav',
        phone: '9876500001',
        balanceInr: 2000,
        status: 'ACTIVE',
      },
      {
        id: 'wm-2',
        memberCode: 'RD-001026',
        customerId: 'cust-1',
        sharedPhoneCardCount: 2,
        fullName: 'Aarya',
        phone: '9876500001',
        balanceInr: 850,
        status: 'ACTIVE',
      },
    ],
  });
  assert.equal(lookup.phone, '919876500001');
  assert.equal(lookup.matchingCardsCount, 2);
  assert.equal(lookup.customers[0].cardCount, 2);
  assert.equal(lookup.cards[1].memberCode, 'RD-001026');

  const badTopup = validateWalletTopupDraft({
    memberId: 'wm-1',
    amountInr: 0,
    paymentMethod: 'CASH',
  });
  assert.equal(badTopup.valid, false);
  assert.match(badTopup.firstError || '', /₹1 and ₹50,000/);

  const okTopup = validateWalletTopupDraft({
    memberId: 'wm-1',
    amountInr: 500,
    paymentMethod: 'UPI',
    notes: 'Counter top-up',
  });
  assert.equal(okTopup.valid, true);
  assert.equal(okTopup.sanitized.amountInr, 500);
  assert.equal(okTopup.sanitized.paymentMethod, 'UPI');

  const topupRes = normalizeWalletTopupMutationResult({
    member: {
      id: 'wm-1',
      memberCode: 'RD-001025',
      fullName: 'Aarav',
      balanceInr: 2500,
      status: 'ACTIVE',
    },
    transaction: {
      id: 'tx-1',
      memberId: 'wm-1',
      memberName: 'Aarav',
      memberCode: 'RD-001025',
      direction: 'CREDIT',
      txType: 'TOPUP_UPI',
      txLabel: 'UPI Top-Up',
      status: 'COMPLETED',
      amountInr: 500,
      balanceAfterInr: 2500,
      occurredAtIso: '2026-12-24T10:00:00.000Z',
    },
    idempotentReplay: false,
  });
  assert.equal(topupRes.member.balanceInr, 2500);
  assert.equal(topupRes.transaction?.amountInr, 500);
});

test('live RPC normalizers handle rd_get_wallet_home_overview, rd_search_wallet_members, and rd_register_wallet_member shapes', () => {
  const overview = normalizeWalletOverviewResponse({
    ok: true,
    summary: {
      walletPoolInr: 7250,
      registeredCount: 2,
      activeCount: 1,
      expiringSoonCount: 1,
      expiredCount: 0,
      archivedCount: 0,
      blockedCount: 0,
    },
    members: [
      {
        memberUuid: '11111111-1111-4111-8111-111111111111',
        memberId: 'RD-000101',
        fullName: 'Vikram Rao',
        gamerTag: 'VikramOP',
        mobileNumber: '9876543210',
        avatarSource: 'UPLOAD',
        avatarPath: 'members/11111111-1111-4111-8111-111111111111/avatar.webp',
        membershipStatus: 'ACTIVE',
        walletBalanceInr: 5000,
        expiresAt: '2027-06-30T18:29:59.000Z',
      },
      {
        memberUuid: '22222222-2222-4222-8222-222222222222',
        memberId: 'RD-000102',
        fullName: 'Riya Rao',
        gamerTag: 'RiyaGG',
        mobileNumber: '9876543210',
        avatarSource: 'INITIALS',
        membershipStatus: 'EXPIRING_SOON',
        walletBalanceInr: 2250,
        expiresAt: '2026-12-28T18:29:59.000Z',
      },
    ],
    transactions: [],
    generatedAt: '2026-12-25T05:10:00.000Z',
  });

  assert.equal(overview.pool.totalWalletPoolInr, 7250);
  assert.equal(overview.pool.registeredMemberCount, 2);
  assert.equal(overview.pool.activeMemberCount, 1);
  assert.equal(overview.pool.expiringSoonMemberCount, 1);
  assert.equal(overview.members[0].id, '11111111-1111-4111-8111-111111111111');
  assert.equal(overview.members[0].memberCode, 'RD-000101');
  assert.equal(overview.members[0].gamerUsername, 'VikramOP');
  assert.equal(overview.members[0].phone, '9876543210');
  assert.equal(overview.members[0].balanceInr, 5000);
  assert.equal(
    overview.members[0].avatarUrl,
    'storage:rd-member-avatars/members/11111111-1111-4111-8111-111111111111/avatar.webp',
  );

  // Multi-card shared phone preserved individually by UUID
  const search = normalizeWalletMembersListResponse({
    ok: true,
    query: '9876543210',
    total: 2,
    limit: 20,
    offset: 0,
    results: [
      {
        memberUuid: '11111111-1111-4111-8111-111111111111',
        memberId: 'RD-000101',
        fullName: 'Vikram Rao',
        mobileNumber: '9876543210',
        membershipStatus: 'ACTIVE',
        walletBalanceInr: 5000,
      },
      {
        memberUuid: '22222222-2222-4222-8222-222222222222',
        memberId: 'RD-000102',
        fullName: 'Riya Rao',
        mobileNumber: '9876543210',
        membershipStatus: 'EXPIRING_SOON',
        walletBalanceInr: 2250,
      },
    ],
  });
  assert.equal(search.totalCount, 2);
  assert.equal(search.members.length, 2);
  assert.notEqual(search.members[0].id, search.members[1].id);

  // Registration mutation replay flag
  const regResult = normalizeWalletMemberMutationResult({
    ok: true,
    replayed: true,
    walletId: 'w-uuid-1',
    member: {
      memberUuid: '11111111-1111-4111-8111-111111111111',
      memberId: 'RD-000101',
      fullName: 'Vikram Rao',
      mobileNumber: '9876543210',
      membershipStatus: 'ACTIVE',
      walletBalanceInr: 0,
    },
  });
  assert.equal(regResult.idempotentReplay, true);
  assert.equal(regResult.member.balanceInr, 0);
});

test('live registration payload omits opening balance and handles rd-member-avatars private paths safely', () => {
  const payload = mapRegistrationInputToLiveRpcPayload({
    fullName: 'Vikram Rao',
    phone: '9876543210',
    gamerUsername: 'VikramOP',
    email: 'vikram@rdgamezone.in',
    validityMonths: 6,
    avatarUrl: 'storage:rd-member-avatars/drafts/staff1/photo_123.webp',
    openingBalanceInr: 0,
  });

  assert.deepEqual(payload, {
    fullName: 'Vikram Rao',
    mobileNumber: '9876543210',
    gamerTag: 'VikramOP',
    email: 'vikram@rdgamezone.in',
    membershipDurationMonths: 6,
    avatarSource: 'UPLOAD',
    avatarPath: 'drafts/staff1/photo_123.webp',
    avatarLibraryKey: null,
  });
  assert.equal('openingBalanceInr' in payload, false);
  assert.equal('initialWalletAmountInr' in payload, false);

  assert.equal(
    sanitizeWalletAvatarUrl('members/abc-1/pic.webp'),
    'members/abc-1/pic.webp',
  );
  assert.equal(sanitizeWalletAvatarUrl('blob:https://example.com/123'), null);
  assert.equal(sanitizeWalletAvatarUrl('members/../secret/pic.webp'), null);
  assert.deepEqual(extractAvatarPathForLiveRpc('drafts/staff1/cap.png'), {
    avatarSource: 'UPLOAD',
    avatarPath: 'drafts/staff1/cap.png',
    avatarLibraryKey: null,
  });
  assert.deepEqual(extractAvatarPathForLiveRpc('blob:http://localhost/tmp'), {
    avatarSource: 'INITIALS',
    avatarPath: null,
    avatarLibraryKey: null,
  });
});

test('normalizeLiveWalletTopupResult handles rd_wallet_record_topup response, replay flag, and preserves memberUuid', () => {
  const memberStub = normalizeWalletMembersListResponse({
    results: [
      {
        memberUuid: '11111111-1111-4111-8111-111111111111',
        memberId: 'RD-000101',
        fullName: 'Vikram Rao',
        mobileNumber: '9876543210',
        membershipStatus: 'ACTIVE',
        walletBalanceInr: 500,
      },
    ],
    total: 1,
  }).members[0];

  assert.equal(memberStub.id, '11111111-1111-4111-8111-111111111111');
  assert.equal(memberStub.memberUuid, '11111111-1111-4111-8111-111111111111');

  const upiRes = normalizeLiveWalletTopupResult(
    {
      ok: true,
      replayed: true,
      transactionId: '99999999-9999-4999-8999-999999999999',
      memberUuid: '11111111-1111-4111-8111-111111111111',
      amountInr: 1000,
      previousBalanceInr: 500,
      balanceInr: 1500,
      paymentMethod: 'UPI',
      paymentReference: 'UTR435912345678',
      createdAt: '2026-12-25T05:30:00.000Z',
    },
    memberStub,
  );

  assert.equal(upiRes.idempotentReplay, true);
  assert.equal(upiRes.transactionId, '99999999-9999-4999-8999-999999999999');
  assert.equal(upiRes.previousBalanceInr, 500);
  assert.equal(upiRes.member.balanceInr, 1500);
  assert.equal(upiRes.member.memberUuid, '11111111-1111-4111-8111-111111111111');
  assert.equal(upiRes.paymentMethod, 'UPI');
  assert.equal(upiRes.paymentReference, 'UTR435912345678');
  assert.equal(upiRes.transaction?.txType, 'TOPUP_UPI');
  assert.equal(upiRes.transaction?.balanceAfterInr, 1500);

  const missingUpiRef = validateWalletTopupDraft(
    {
      memberId: '11111111-1111-4111-8111-111111111111',
      amountInr: 500,
      paymentMethod: 'UPI',
      paymentReference: '',
    },
    { allowSplit: false, requireUpiReference: true },
  );
  assert.equal(missingUpiRef.valid, false);
  assert.match(missingUpiRef.firstError || '', /UPI transaction reference/i);

  const liveSplitRejected = validateWalletTopupDraft(
    {
      memberId: '11111111-1111-4111-8111-111111111111',
      amountInr: 500,
      paymentMethod: 'SPLIT',
      cashAmountInr: 200,
      upiAmountInr: 300,
    },
    { allowSplit: false, requireUpiReference: false },
  );
  assert.equal(liveSplitRejected.valid, false);
  assert.match(liveSplitRejected.firstError || '', /CASH or UPI/i);
});

test('UPI top-up permits NULL payment reference when requireUpiReference is false (migration 20261225053651)', () => {
  const nullRefTopup = validateWalletTopupDraft(
    {
      memberId: '11111111-1111-4111-8111-111111111111',
      amountInr: 500,
      paymentMethod: 'UPI',
      paymentReference: null,
    },
    { allowSplit: false, requireUpiReference: false },
  );
  assert.equal(nullRefTopup.valid, true);
  assert.equal(nullRefTopup.sanitized.paymentReference, null);
  assert.equal(nullRefTopup.sanitized.paymentMethod, 'UPI');
  assert.equal(nullRefTopup.sanitized.amountInr, 500);
});

test('ledger display names map stable DB tx_type values cleanly without altering stored codes', async () => {
  const { getWalletLedgerDisplayLabel } = await import('./digitalWalletModel.ts');
  assert.equal(getWalletLedgerDisplayLabel('OPENING_CREDIT'), 'Opening Balance');
  assert.equal(getWalletLedgerDisplayLabel('TOP_UP'), 'Wallet Top-up');
  assert.equal(getWalletLedgerDisplayLabel('TOPUP_CASH'), 'Wallet Top-up');
  assert.equal(getWalletLedgerDisplayLabel('TOPUP_UPI'), 'Wallet Top-up');
  assert.equal(getWalletLedgerDisplayLabel('TOPUP_SPLIT'), 'Wallet Top-up');
  assert.equal(getWalletLedgerDisplayLabel('BILL_DEBIT', 'POS'), 'POS Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('BILL_DEBIT', 'SESSION'), 'Session Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('POS_BILL_DEBIT'), 'POS Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('SESSION_FIXED_DEBIT'), 'Session Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('SESSION_OPEN_DEBIT'), 'Session Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('BOOKING_DEBIT'), 'Session Bill Payment');
  assert.equal(getWalletLedgerDisplayLabel('REFUND'), 'Refund');
  assert.equal(getWalletLedgerDisplayLabel('REFUND_CREDIT'), 'Refund');
  assert.equal(getWalletLedgerDisplayLabel('REVERSAL'), 'Reversal');
  assert.equal(getWalletLedgerDisplayLabel('MANUAL_ADJUSTMENT'), 'Manual Adjustment');
  assert.equal(getWalletLedgerDisplayLabel('ADJUSTMENT_CREDIT'), 'Manual Adjustment');
  assert.equal(getWalletLedgerDisplayLabel('ADJUSTMENT_DEBIT'), 'Manual Adjustment');
  assert.equal(getWalletLedgerDisplayLabel('EXPIRY_FORFEITURE'), 'Expired Balance Locked');
});

test('live registration payload includes optional opening balance and payment method when > 0', () => {
  const payload = mapRegistrationInputToLiveRpcPayload({
    fullName: 'Karan Mehta',
    phone: '9876543211',
    gamerUsername: 'KaranX',
    email: null,
    validityMonths: 3,
    avatarUrl: null,
    openingBalanceInr: 750,
    openingPaymentMethod: 'UPI',
  });
  assert.equal(payload.openingBalanceInr, 750);
  assert.equal(payload.openingPaymentMethod, 'UPI');
});

test('EXPIRY_FORFEITURE transactions normalize cleanly and exclude Food/POS category inflation', async () => {
  const { normalizeWalletMemberProfileResponse, computeMemberTransactionBreakdown } = await import(
    './digitalWalletModel.ts'
  );
  const res = normalizeWalletMemberProfileResponse({
    member: {
      id: '11111111-1111-1111-1111-111111111111',
      memberId: 'RD-000042',
      fullName: 'Expired Member',
      membershipStatus: 'EXPIRED',
      walletBalanceInr: 0,
      expiredLockedAmountInr: 550,
      expiresAt: '2026-12-01T00:00:00.000Z',
    },
    transactions: [
      {
        id: 'tx-exp-1',
        memberUuid: '11111111-1111-1111-1111-111111111111',
        memberId: 'RD-000042',
        memberName: 'Expired Member',
        direction: 'DEBIT',
        txType: 'EXPIRY_FORFEITURE',
        status: 'COMPLETED',
        amountInr: 550,
        previousBalanceInr: 550,
        balanceAfterInr: 0,
        paymentMethod: 'ADJUSTMENT',
        createdAt: '2026-12-01T00:00:01.000Z',
      },
    ],
    audits: [
      {
        id: 'aud-1',
        actionType: 'BALANCE_EXPIRED_LOCKED',
        reason: 'Permanent lock on expiry',
        createdAt: '2026-12-01T00:00:01.000Z',
      },
    ],
  });

  assert.equal(res.member.status, 'EXPIRED');
  assert.equal(res.member.balanceInr, 0);
  assert.equal(res.member.expiredLockedAmountInr, 550);
  assert.equal(res.transactions[0]?.txType, 'EXPIRY_FORFEITURE');
  assert.equal(res.audits[0]?.actionType, 'BALANCE_EXPIRED_LOCKED');

  const breakdown = computeMemberTransactionBreakdown(res.transactions);
  assert.equal(breakdown.debitsInr, 550);
  assert.equal(breakdown.categories.find((c) => c.id === 'food_pos')?.amountInr, 0);
});

test('normalizeWalletMemberProfileResponse preserves notes into referenceLabel when paymentReference and referenceLabel are absent', () => {
  const profile = normalizeWalletMemberProfileResponse({
    member: {
      id: '11111111-1111-1111-1111-111111111111',
      memberId: 'RD-000042',
      fullName: 'Karan Mehta',
      membershipStatus: 'ACTIVE',
      walletBalanceInr: 750,
    },
    transactions: [
      {
        id: 'tx-note-1',
        memberUuid: '11111111-1111-1111-1111-111111111111',
        memberId: 'RD-000042',
        memberName: 'Karan Mehta',
        direction: 'DEBIT',
        txType: 'BILL_DEBIT',
        status: 'COMPLETED',
        amountInr: 250,
        balanceAfterInr: 750,
        paymentMethod: 'WALLET',
        notes: 'Counter session 2 hours PS5-01',
        createdAt: '2026-12-25T12:00:00.000Z',
      },
    ],
  });
  assert.equal(profile.transactions[0]?.referenceLabel, 'Counter session 2 hours PS5-01');
  assert.equal(profile.transactions[0]?.memberCode, 'RD-000042');
});

test('canonical live wallet_transactions and wallet_member_audit payloads normalize cleanly', async () => {
  const { normalizeWalletMemberProfileResponse, computeMemberTransactionBreakdown } = await import(
    './digitalWalletModel.ts'
  );
  const profile = normalizeWalletMemberProfileResponse({
    member: {
      id: '22222222-2222-4222-8222-222222222222',
      memberId: 'RD-000110',
      fullName: 'Aarav Sharma',
      membershipStatus: 'ACTIVE',
      walletBalanceInr: 650,
    },
    transactions: [
      {
        id: 'tx-open-1',
        memberUuid: '22222222-2222-4222-8222-222222222222',
        memberId: 'RD-000110',
        memberName: 'Aarav Sharma',
        direction: 'CREDIT',
        transactionType: 'OPENING_CREDIT',
        amountInr: 500,
        previousBalanceInr: 0,
        resultingBalanceInr: 500,
        sourceType: 'REGISTRATION',
        paymentMethod: 'CASH',
        createdAt: '2026-12-25T09:00:00.000Z',
      },
      {
        id: 'tx-topup-1',
        memberUuid: '22222222-2222-4222-8222-222222222222',
        memberId: 'RD-000110',
        memberName: 'Aarav Sharma',
        direction: 'CREDIT',
        transactionType: 'TOP_UP',
        amountInr: 300,
        previousBalanceInr: 500,
        resultingBalanceInr: 800,
        sourceType: 'MANUAL_TOP_UP',
        paymentMethod: 'UPI',
        paymentReference: 'UTR999888777',
        createdAt: '2026-12-25T10:00:00.000Z',
      },
      {
        id: 'tx-sess-1',
        memberUuid: '22222222-2222-4222-8222-222222222222',
        memberId: 'RD-000110',
        memberName: 'Aarav Sharma',
        direction: 'DEBIT',
        transactionType: 'BILL_DEBIT',
        amountInr: 150,
        previousBalanceInr: 800,
        resultingBalanceInr: 650,
        sourceType: 'SESSION',
        paymentMethod: 'WALLET',
        createdAt: '2026-12-25T11:00:00.000Z',
      },
    ],
    audits: [
      {
        id: 'aud-ren-1',
        eventType: 'MEMBER_REACTIVATED',
        beforeState: { membershipStatus: 'EXPIRED', expiresAt: '2026-12-01T00:00:00.000Z' },
        afterState: { membershipStatus: 'ACTIVE', validityMonths: 3, newExpiresAt: '2027-03-01T00:00:00.000Z' },
        reason: 'Counter renewal',
        createdAt: '2026-12-25T11:30:00.000Z',
      },
    ],
  });

  assert.equal(profile.transactions[0]?.txLabel, 'Opening Balance');
  assert.equal(profile.transactions[0]?.txType, 'TOPUP_CASH');
  assert.equal(profile.transactions[0]?.balanceAfterInr, 500);

  assert.equal(profile.transactions[1]?.txLabel, 'Wallet Top-up');
  assert.equal(profile.transactions[1]?.txType, 'TOPUP_UPI');
  assert.equal(profile.transactions[1]?.balanceAfterInr, 800);

  assert.equal(profile.transactions[2]?.txLabel, 'Session Bill Payment');
  assert.equal(profile.transactions[2]?.txType, 'SESSION_OPEN_DEBIT');
  assert.equal(profile.transactions[2]?.balanceAfterInr, 650);

  assert.equal(profile.audits[0]?.actionType, 'MEMBER_REACTIVATED');
  assert.equal(profile.audits[0]?.previousStatus, 'EXPIRED');
  assert.equal(profile.audits[0]?.newStatus, 'ACTIVE');
  assert.equal(profile.audits[0]?.validityMonths, 3);
  assert.equal(profile.audits[0]?.newExpiresAtIso, '2027-03-01T00:00:00.000Z');

  const breakdown = computeMemberTransactionBreakdown(profile.transactions);
  assert.equal(breakdown.creditsInr, 800);
  assert.equal(breakdown.debitsInr, 150);
  assert.equal(breakdown.categories.find((c) => c.id === 'upi_topup')?.amountInr, 300);
  assert.equal(breakdown.categories.find((c) => c.id === 'gaming')?.amountInr, 150);
});

test('optional UPI reference validation allows blank and 4-100 chars while rejecting 1-3 chars', () => {
  const blankUpi = validateWalletTopupDraft(
    {
      memberId: 'mem-1',
      amountInr: 500,
      paymentMethod: 'UPI',
      paymentReference: '   ',
    },
    { allowSplit: false, requireUpiReference: false },
  );
  assert.equal(blankUpi.valid, true);
  assert.equal(blankUpi.sanitized.paymentReference, null);

  const shortUpi = validateWalletTopupDraft(
    {
      memberId: 'mem-1',
      amountInr: 500,
      paymentMethod: 'UPI',
      paymentReference: '123',
    },
    { allowSplit: false, requireUpiReference: false },
  );
  assert.equal(shortUpi.valid, false);
  assert.match(shortUpi.firstError || '', /4 and 100/);

  const validUpi = validateWalletTopupDraft(
    {
      memberId: 'mem-1',
      amountInr: 500,
      paymentMethod: 'UPI',
      paymentReference: 'UTR445566',
    },
    { allowSplit: false, requireUpiReference: false },
  );
  assert.equal(validUpi.valid, true);
  assert.equal(validUpi.sanitized.paymentReference, 'UTR445566');
});

test('rd_get_wallet_member_history and profile historyItems normalize linked POS/session/booking activity', () => {
  const item = normalizeWalletMemberHistoryItem({
    recordType: 'SESSION',
    recordId: 'sess-99',
    referenceCode: 'TKN-09',
    sessionId: 'sess-99',
    stationLabel: '50-C',
    setupTitle: '50" TV · PS5',
    gameplayAmountInr: 220,
    foodSubtotalInr: 80,
    totalAmountInr: 300,
    foodItemsCount: 2,
    plannedDurationMinutes: 60,
    status: 'COMPLETED',
    occurredAtIso: '2026-12-26T10:00:00.000Z',
  });
  assert.ok(item);
  assert.equal(item.recordType, 'SESSION');
  assert.equal(item.setupTitle, '50" TV · PS5');
  assert.equal(item.totalAmountInr, 300);

  const history = normalizeWalletMemberHistoryResponse({
    ok: true,
    memberId: '11111111-1111-4111-8111-111111111111',
    memberCode: 'RD-000101',
    totalCount: 1,
    limit: 50,
    offset: 0,
    hasMore: false,
    items: [item],
  });
  assert.equal(history.totalCount, 1);
  assert.equal(history.hasMore, false);
  assert.equal(history.items[0]?.recordId, 'sess-99');

  const profile = normalizeWalletMemberProfileResponse({
    member: {
      memberUuid: '11111111-1111-4111-8111-111111111111',
      memberId: 'RD-000101',
      fullName: 'Vikram Rao',
      membershipStatus: 'ACTIVE',
      walletBalanceInr: 500,
      expiresAt: '2027-06-30T18:29:59.000Z',
    },
    transactions: [],
    audits: [],
    bills: [],
    historyItems: [item],
    linkedActivity: {
      posBillsCount: 1,
      sessionsCount: 1,
      bookingsCount: 0,
      sessionBillsCount: 1,
      gameMinutesTotal: 60,
      todayGameMinutes: 60,
      lastStationLabel: '50-C',
      sessionGameplayInr: 220,
      foodOrdersCount: 1,
      foodSpentInr: 80,
    },
  });
  assert.equal(profile.historyItems?.length, 1);
  assert.equal(profile.linkedActivity.sessionBillsCount, 1);
  assert.equal(profile.linkedActivity.sessionGameplayInr, 220);
});

test('validateWalletManualDebitDraft validates standalone manual adjustment inputs strictly and avoids food/POS inflation', async () => {
  const { validateWalletManualDebitDraft, computeMemberTransactionBreakdown, normalizeWalletMemberProfileResponse } =
    await import('./digitalWalletModel.ts');

  const okDraft = validateWalletManualDebitDraft({
    memberId: 'RD-000001',
    amountInr: 250,
    reason: '  Counter   Adjustment ',
    notes: 'Desk correction',
    currentBalanceInr: 1000,
  });
  assert.equal(okDraft.valid, true);
  assert.equal(okDraft.sanitized.reason, 'Counter Adjustment');
  assert.equal(okDraft.sanitized.amountInr, 250);

  const shortReason = validateWalletManualDebitDraft({
    memberId: 'RD-000001',
    amountInr: 100,
    reason: 'x',
    currentBalanceInr: 1000,
  });
  assert.equal(shortReason.valid, false);
  assert.match(shortReason.firstError || '', /reason/i);

  const overBalance = validateWalletManualDebitDraft({
    memberId: 'RD-000001',
    amountInr: 1500,
    reason: 'Valid reason',
    currentBalanceInr: 1000,
  });
  assert.equal(overBalance.valid, false);
  assert.match(overBalance.firstError || '', /exceeds available wallet balance/i);

  const adjProfile = normalizeWalletMemberProfileResponse({
    member: {
      id: '33333333-3333-4333-8333-333333333333',
      memberId: 'RD-000201',
      fullName: 'Manual Debit Check',
      membershipStatus: 'ACTIVE',
      walletBalanceInr: 750,
    },
    transactions: [
      {
        id: 'tx-md-1',
        memberUuid: '33333333-3333-4333-8333-333333333333',
        memberId: 'RD-000201',
        memberName: 'Manual Debit Check',
        direction: 'DEBIT',
        transactionType: 'MANUAL_ADJUSTMENT',
        paymentMethod: 'ADJUSTMENT',
        sourceType: 'MANUAL_ADJUSTMENT',
        amountInr: 250,
        previousBalanceInr: 1000,
        resultingBalanceInr: 750,
        createdAt: '2026-12-26T12:00:00.000Z',
      },
    ],
  });
  assert.equal(adjProfile.transactions[0]?.txType, 'ADJUSTMENT_DEBIT');
  assert.equal(adjProfile.transactions[0]?.paymentMethod, 'ADJUSTMENT');
  const bd = computeMemberTransactionBreakdown(adjProfile.transactions);
  assert.equal(bd.debitsInr, 250);
  assert.equal(bd.categories.find((c) => c.id === 'food_pos')?.amountInr, 0);
  assert.equal(bd.categories.find((c) => c.id === 'split_topup')?.amountInr, 250);

  // Exact Phase 1B boundary enforcement (amount 1..50000, reason 3..120, notes <= 200)
  assert.equal(validateWalletManualDebitDraft({ memberId: 'RD-1', amountInr: 0, reason: 'Valid', currentBalanceInr: 1000 }).valid, false);
  assert.equal(validateWalletManualDebitDraft({ memberId: 'RD-1', amountInr: 50001, reason: 'Valid', currentBalanceInr: 60000 }).valid, false);
  assert.equal(validateWalletManualDebitDraft({ memberId: 'RD-1', amountInr: 50000, reason: 'R'.repeat(120), notes: 'N'.repeat(200), currentBalanceInr: 50000 }).valid, true);
  assert.equal(validateWalletManualDebitDraft({ memberId: 'RD-1', amountInr: 100, reason: 'R'.repeat(121), currentBalanceInr: 1000 }).valid, false);
  assert.equal(validateWalletManualDebitDraft({ memberId: 'RD-1', amountInr: 100, reason: 'Valid reason', notes: 'N'.repeat(201), currentBalanceInr: 1000 }).valid, false);
});
