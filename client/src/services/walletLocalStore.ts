import type {
  DeductWalletMemberInput,
  DigitalWalletHomeOverviewResponse,
  PosBill,
  ReactivateWalletMemberInput,
  RegisterWalletMemberInput,
  TopupWalletMemberInput,
  UpdateWalletMemberAvatarInput,
  UpdateWalletMemberProfileInput,
  UpdateWalletMemberStatusInput,
  WalletCustomerMatchSummary,
  WalletDeductMutationResult,
  WalletExpiryQueueResponse,
  WalletMemberAuditEntry,
  WalletMemberFilterStatus,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletMemberProfileResponse,
  WalletMembersListResponse,
  WalletMemberStatus,
  WalletPhoneLookupResult,
  WalletStoredStatus,
  WalletTopupMutationResult,
  WalletTransactionRecord,
  WalletTransactionType,
} from '@rd-dashboard/shared';
import {
  assignNextMemberCardTheme,
  computeIstCalendarExpiryPreviewIso,
  computeTwoCalendarMonthGraceMeta,
  createDefaultWalletSettings,
  getIstExpiryTimelineMeta,
  normalizeWalletMemberPass,
  sanitizeWalletAvatarUrl,
  validateMemberRegistrationDraft,
  validateWalletDeductDraft,
  validateWalletMemberEditDraft,
  validateWalletTopupDraft,
} from '../utils/digitalWalletModel.ts';

export const WALLET_LOCAL_STORAGE_KEY = 'rd_digital_wallet_local_v1';

export type WalletPendingCloudOp =
  | {
      readonly opId: string;
      readonly kind: 'REGISTER';
      readonly localMemberId: string;
      readonly input: RegisterWalletMemberInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'TOPUP';
      readonly input: TopupWalletMemberInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'DEDUCT';
      readonly input: DeductWalletMemberInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'UPDATE_PROFILE';
      readonly input: UpdateWalletMemberProfileInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'UPDATE_AVATAR';
      readonly input: UpdateWalletMemberAvatarInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'UPDATE_STATUS';
      readonly input: UpdateWalletMemberStatusInput;
      readonly queuedAtIso: string;
    }
  | {
      readonly opId: string;
      readonly kind: 'REACTIVATE';
      readonly input: ReactivateWalletMemberInput;
      readonly queuedAtIso: string;
    };

export interface WalletKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WalletLocalStoreSnapshot {
  readonly version: 1;
  readonly nextCodeSeq: number;
  readonly members: WalletMemberPass[];
  readonly transactions: WalletTransactionRecord[];
  readonly auditsByMember: Record<string, WalletMemberAuditEntry[]>;
  readonly billsByMember: Record<string, PosBill[]>;
  readonly customers: WalletCustomerMatchSummary[];
  readonly pendingOps: WalletPendingCloudOp[];
  readonly lastCloudSyncIso: string | null;
}

function createEmptySnapshot(): WalletLocalStoreSnapshot {
  return {
    version: 1,
    nextCodeSeq: 1,
    members: [],
    transactions: [],
    auditsByMember: {},
    billsByMember: {},
    customers: [],
    pendingOps: [],
    lastCloudSyncIso: null,
  };
}

function createLocalId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizePhoneDigits(phone?: string | null): string {
  return String(phone || '').replace(/\D/g, '');
}

function resolveIstEffectiveMember(
  rawMember: WalletMemberPass,
  nowMs = Date.now(),
): WalletMemberPass {
  const stored: WalletStoredStatus = rawMember.storedStatus ?? 'ACTIVE';
  if (stored === 'BLOCKED') {
    return {
      ...rawMember,
      status: 'BLOCKED',
      storedStatus: 'BLOCKED',
      isArchived: false,
      inGracePeriod: false,
    };
  }
  if (stored === 'ARCHIVED') {
    return {
      ...rawMember,
      status: 'ARCHIVED',
      storedStatus: 'ARCHIVED',
      isArchived: true,
      inGracePeriod: false,
    };
  }

  const graceMeta = computeTwoCalendarMonthGraceMeta(rawMember.expiresAtIso, stored, nowMs);
  let effectiveStatus: WalletMemberStatus = 'ACTIVE';
  let nextStored: WalletStoredStatus = stored;

  if (graceMeta.isArchived) {
    effectiveStatus = 'ARCHIVED';
    nextStored = 'ARCHIVED';
  } else if (graceMeta.isExpired) {
    effectiveStatus = 'EXPIRED';
    nextStored = 'EXPIRED';
  } else if (rawMember.expiresAtIso) {
    const expMs = new Date(rawMember.expiresAtIso).getTime();
    if (Number.isFinite(expMs)) {
      const daysRemaining = (expMs - nowMs) / 86_400_000;
      effectiveStatus = daysRemaining <= 7 ? 'EXPIRING_SOON' : 'ACTIVE';
    }
  }

  return {
    ...rawMember,
    status: effectiveStatus,
    storedStatus: nextStored,
    graceEndsAtIso: graceMeta.graceEndsAtIso,
    inGracePeriod: graceMeta.inGracePeriod,
    isArchived: effectiveStatus === 'ARCHIVED',
  };
}

function computeSharedPhoneCounts(members: readonly WalletMemberPass[]): WalletMemberPass[] {
  const counts = new Map<string, number>();
  for (const member of members) {
    const digits = normalizePhoneDigits(member.phone);
    if (digits.length >= 10) {
      counts.set(digits, (counts.get(digits) ?? 0) + 1);
    }
  }
  return members.map((member) => {
    const digits = normalizePhoneDigits(member.phone);
    const sharedCount = digits.length >= 10 ? (counts.get(digits) ?? 1) : 1;
    return {
      ...member,
      sharedPhoneCardCount: sharedCount,
    };
  });
}

function parseMaxCodeSeq(members: readonly WalletMemberPass[], storedSeq: number): number {
  let maxSeq = Math.max(1, Math.trunc(storedSeq || 1));
  for (const member of members) {
    const match = String(member.memberCode || '').match(/^RD-(\d+)$/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed >= maxSeq) {
        maxSeq = parsed + 1;
      }
    }
  }
  return maxSeq;
}

function resolveDefaultStorage(): WalletKeyValueStorage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function addMonthsToAnchorIso(anchorIso: string, validityMonths: 1 | 3 | 6 | 12): string {
  const anchorMs = new Date(anchorIso).getTime();
  const baseMs = Number.isFinite(anchorMs) ? Math.max(anchorMs, Date.now()) : Date.now();
  return computeIstCalendarExpiryPreviewIso(validityMonths, new Date(baseMs));
}

export interface WalletLocalStore {
  getOverview(params?: { memberLimit?: number; txLimit?: number }): DigitalWalletHomeOverviewResponse;
  listMembers(params?: {
    search?: string;
    status?: WalletMemberFilterStatus;
    limit?: number;
    offset?: number;
  }): WalletMembersListResponse;
  getExpiryQueue(params?: { limit?: number; offset?: number }): WalletExpiryQueueResponse;
  getMemberProfile(memberIdOrCode: string): WalletMemberProfileResponse | null;
  lookupPhoneMatches(phone: string): WalletPhoneLookupResult;
  registerMember(
    input: RegisterWalletMemberInput,
    options?: { queueForCloud?: boolean },
  ): WalletMemberMutationResult;
  topupMember(
    input: TopupWalletMemberInput,
    options?: { queueForCloud?: boolean },
  ): WalletTopupMutationResult;
  deductMember(
    input: DeductWalletMemberInput,
    options?: { queueForCloud?: boolean },
  ): WalletDeductMutationResult;
  updateMemberProfile(
    input: UpdateWalletMemberProfileInput,
    options?: { queueForCloud?: boolean },
  ): WalletMemberMutationResult;
  updateMemberAvatar(
    input: UpdateWalletMemberAvatarInput,
    options?: { queueForCloud?: boolean },
  ): WalletMemberMutationResult;
  updateMemberStatus(
    input: UpdateWalletMemberStatusInput,
    options?: { queueForCloud?: boolean },
  ): WalletMemberMutationResult;
  reactivateMember(
    input: ReactivateWalletMemberInput,
    options?: { queueForCloud?: boolean },
  ): WalletMemberMutationResult;
  getPendingOps(): readonly WalletPendingCloudOp[];
  removePendingOp(opId: string): void;
  remapLocalMemberId(localMemberId: string, cloudMember: WalletMemberPass): void;
  mergeCloudOverview(overview: DigitalWalletHomeOverviewResponse): void;
  mergeCloudMembers(list: WalletMembersListResponse): void;
  mergeCloudProfile(profile: WalletMemberProfileResponse): void;
  snapshot(): WalletLocalStoreSnapshot;
}

export function createWalletLocalStore(
  storage: WalletKeyValueStorage | null = resolveDefaultStorage(),
  storageKey = WALLET_LOCAL_STORAGE_KEY,
): WalletLocalStore {
  let memoryRaw: string | null = null;

  const readSnapshot = (): WalletLocalStoreSnapshot => {
    try {
      const raw = storage ? storage.getItem(storageKey) : memoryRaw;
      if (!raw) return createEmptySnapshot();
      const parsed = JSON.parse(raw) as Partial<WalletLocalStoreSnapshot>;
      if (!parsed || typeof parsed !== 'object') return createEmptySnapshot();
      const rawMembers = Array.isArray(parsed.members)
        ? parsed.members
            .map((m) => normalizeWalletMemberPass(m))
            .filter((m): m is WalletMemberPass => m !== null)
            .map((m) => resolveIstEffectiveMember(m))
        : [];
      const members = computeSharedPhoneCounts(rawMembers);
      return {
        version: 1,
        nextCodeSeq: parseMaxCodeSeq(members, Number(parsed.nextCodeSeq || 1)),
        members,
        transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
        auditsByMember:
          parsed.auditsByMember && typeof parsed.auditsByMember === 'object'
            ? parsed.auditsByMember
            : {},
        billsByMember:
          parsed.billsByMember && typeof parsed.billsByMember === 'object'
            ? parsed.billsByMember
            : {},
        customers: Array.isArray(parsed.customers) ? parsed.customers : [],
        pendingOps: Array.isArray(parsed.pendingOps) ? parsed.pendingOps : [],
        lastCloudSyncIso:
          typeof parsed.lastCloudSyncIso === 'string' ? parsed.lastCloudSyncIso : null,
      };
    } catch {
      return createEmptySnapshot();
    }
  };

  const writeSnapshot = (next: WalletLocalStoreSnapshot) => {
    const hydratedMembers = computeSharedPhoneCounts(
      next.members.map((m) => resolveIstEffectiveMember(m)),
    );
    const cleanSnapshot: WalletLocalStoreSnapshot = {
      ...next,
      nextCodeSeq: parseMaxCodeSeq(hydratedMembers, next.nextCodeSeq),
      members: hydratedMembers,
    };
    const serialized = JSON.stringify(cleanSnapshot);
    memoryRaw = serialized;
    if (storage) {
      try {
        storage.setItem(storageKey, serialized);
      } catch {
        // Keep in-memory fallback intact if storage quota is full
      }
    }
  };

  const findMemberIndex = (members: readonly WalletMemberPass[], idOrCode: string): number => {
    const needle = idOrCode.trim().toLowerCase();
    return members.findIndex(
      (m) => m.id.toLowerCase() === needle || m.memberCode.toLowerCase() === needle,
    );
  };

  return {
    getOverview(params = {}) {
      const snap = readSnapshot();
      const memberLimit = params.memberLimit ?? 24;
      const txLimit = params.txLimit ?? 8;
      const sortedMembers = [...snap.members].sort((a, b) =>
        b.updatedAtIso.localeCompare(a.updatedAtIso),
      );
      const sortedTx = [...snap.transactions].sort((a, b) =>
        b.occurredAtIso.localeCompare(a.occurredAtIso),
      );

      let totalPool = 0;
      let eligibleCount = 0;
      let activeCount = 0;
      let expiringSoonCount = 0;
      let expiredCount = 0;
      let blockedCount = 0;
      let archivedCount = 0;

      for (const m of snap.members) {
        if (m.status !== 'BLOCKED') {
          totalPool += m.balanceInr;
          eligibleCount += 1;
        }
        if (m.status === 'ACTIVE') activeCount += 1;
        else if (m.status === 'EXPIRING_SOON') expiringSoonCount += 1;
        else if (m.status === 'EXPIRED') expiredCount += 1;
        else if (m.status === 'BLOCKED') blockedCount += 1;
        else if (m.status === 'ARCHIVED') archivedCount += 1;
      }

      return {
        pool: {
          totalWalletPoolInr: totalPool,
          currency: 'INR',
          eligibleMemberWalletCount: eligibleCount,
          registeredMemberCount: snap.members.length,
          activeMemberCount: activeCount + expiringSoonCount,
          expiringSoonMemberCount: expiringSoonCount,
          expiredMemberCount: expiredCount,
          blockedMemberCount: blockedCount,
          archivedMemberCount: archivedCount,
        },
        members: sortedMembers.slice(0, memberLimit),
        totalMembersInFeed: sortedMembers.length,
        recentTransactions: sortedTx.slice(0, txLimit),
        settings: createDefaultWalletSettings(),
        canEditSettings: false,
      };
    },

    listMembers(params = {}) {
      const snap = readSnapshot();
      const cleanSearch = String(params.search || '').trim().toLowerCase();
      const status = params.status ?? 'ALL';
      const limit = params.limit ?? 50;
      const offset = params.offset ?? 0;

      const counts = {
        all: snap.members.length,
        active: snap.members.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON')
          .length,
        expiringSoon: snap.members.filter((m) => m.status === 'EXPIRING_SOON').length,
        expired: snap.members.filter((m) => m.status === 'EXPIRED').length,
        blocked: snap.members.filter((m) => m.status === 'BLOCKED').length,
        archived: snap.members.filter((m) => m.status === 'ARCHIVED').length,
      };

      const filtered = snap.members
        .filter((member) => {
          const matchesSearch =
            !cleanSearch ||
            member.fullName.toLowerCase().includes(cleanSearch) ||
            member.memberCode.toLowerCase().includes(cleanSearch) ||
            (member.phone || '').toLowerCase().includes(cleanSearch) ||
            (member.email || '').toLowerCase().includes(cleanSearch) ||
            (member.gamerUsername || '').toLowerCase().includes(cleanSearch);
          const matchesStatus =
            status === 'ALL' ||
            (status === 'ACTIVE'
              ? member.status === 'ACTIVE' || member.status === 'EXPIRING_SOON'
              : member.status === status);
          return matchesSearch && matchesStatus;
        })
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));

      return {
        members: filtered.slice(offset, offset + limit),
        totalCount: filtered.length,
        counts,
      };
    },

    getExpiryQueue(params = {}) {
      const snap = readSnapshot();
      const limit = params.limit ?? 100;
      const offset = params.offset ?? 0;
      const items = snap.members
        .filter((m) => m.status === 'EXPIRING_SOON' || m.status === 'EXPIRED')
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === 'EXPIRED' ? -1 : 1;
          return (a.expiresAtIso || '').localeCompare(b.expiresAtIso || '');
        });

      const renewedItems = snap.members.filter((m) => {
        if (m.status !== 'ACTIVE') return false;
        const audits = snap.auditsByMember[m.id] ?? [];
        const recentRenewal = audits.find(
          (a) =>
            a.actionType === 'MEMBER_REACTIVATED' &&
            Date.now() - new Date(a.createdAtIso).getTime() <= 14 * 86_400_000,
        );
        return Boolean(recentRenewal);
      });

      const archivedItems = snap.members.filter((m) => m.status === 'ARCHIVED');

      const todayCount = items.filter((m) => getIstExpiryTimelineMeta(m).isToday).length;
      const expiringSoonCount = items.filter((m) => m.status === 'EXPIRING_SOON').length;
      const expiredCount = items.filter((m) => m.status === 'EXPIRED').length;
      const blockedCount = snap.members.filter((m) => m.status === 'BLOCKED').length;

      return {
        items: items.slice(offset, offset + limit),
        renewedItems,
        archivedItems,
        totalCount: items.length,
        expiringSoonCount,
        expiredCount,
        todayCount,
        next7dCount: expiringSoonCount,
        blockedCount,
        archivedCount: archivedItems.length,
        renewedCount: renewedItems.length,
      };
    },

    getMemberProfile(memberIdOrCode) {
      const snap = readSnapshot();
      const idx = findMemberIndex(snap.members, memberIdOrCode);
      if (idx < 0) return null;
      const member = snap.members[idx];
      const transactions = snap.transactions
        .filter((t) => t.memberId === member.id || t.memberCode === member.memberCode)
        .sort((a, b) => b.occurredAtIso.localeCompare(a.occurredAtIso));
      const audits = [...(snap.auditsByMember[member.id] ?? [])].sort((a, b) =>
        b.createdAtIso.localeCompare(a.createdAtIso),
      );
      const bills = [...(snap.billsByMember[member.id] ?? [])];

      return {
        member,
        transactions,
        audits,
        bills,
        linkedActivity: {
          posBillsCount: bills.length + transactions.filter((t) => t.referenceType === 'POS_BILL').length,
          sessionsCount: transactions.filter((t) => t.referenceType === 'SESSION').length,
          bookingsCount: transactions.filter((t) => t.referenceType === 'BOOKING').length,
          gameMinutesTotal: 0,
          todayGameMinutes: 0,
          lastStationLabel: null,
          foodOrdersCount: transactions.filter((t) => t.referenceType === 'FOOD_ORDER').length,
          foodSpentInr: transactions
            .filter((t) => t.referenceType === 'FOOD_ORDER' && t.direction === 'DEBIT')
            .reduce((sum, t) => sum + t.amountInr, 0),
        },
      };
    },

    lookupPhoneMatches(phone) {
      const snap = readSnapshot();
      const digits = normalizePhoneDigits(phone);
      if (digits.length < 10) {
        return { phone: digits, matchingCardsCount: 0, customers: [], cards: [] };
      }
      const cards = snap.members.filter((m) => normalizePhoneDigits(m.phone) === digits);
      const customerMap = new Map<string, WalletCustomerMatchSummary>();
      for (const card of cards) {
        const cid = card.customerId || card.id;
        const existing = customerMap.get(cid);
        if (existing) {
          customerMap.set(cid, { ...existing, cardCount: existing.cardCount + 1 });
        } else {
          customerMap.set(cid, {
            customerId: cid,
            fullName: card.fullName,
            phone: digits,
            email: card.email ?? null,
            cardCount: 1,
          });
        }
      }
      return {
        phone: digits,
        matchingCardsCount: cards.length,
        customers: Array.from(customerMap.values()),
        cards,
      };
    },

    registerMember(input, options = {}) {
      const validation = validateMemberRegistrationDraft(input);
      if (!validation.valid) {
        throw new Error(validation.firstError || 'Invalid member registration details.');
      }

      const snap = readSnapshot();
      const { sanitized } = validation;
      const nowIso = new Date().toISOString();
      const codeNum = parseMaxCodeSeq(snap.members, snap.nextCodeSeq);
      const memberCode = `RD-${String(codeNum).padStart(6, '0')}`;
      const memberId = createLocalId('mem');
      const customerId =
        !sanitized.createSeparateCustomer && sanitized.customerId
          ? sanitized.customerId
          : createLocalId('cust');
      const expiresAtIso = computeIstCalendarExpiryPreviewIso(sanitized.validityMonths);
      const graceMeta = computeTwoCalendarMonthGraceMeta(expiresAtIso, 'ACTIVE');
      const openingBalance = Math.max(0, Math.round(sanitized.openingBalanceInr ?? 0));
      const openingMethod = sanitized.openingPaymentMethod ?? 'CASH';
      const theme = assignNextMemberCardTheme(snap.members);

      const createdMember = resolveIstEffectiveMember({
        id: memberId,
        memberCode,
        cardLast4: memberCode.slice(-4),
        customerId,
        sharedPhoneCardCount: 1,
        fullName: sanitized.fullName,
        phone: sanitized.phone,
        email: sanitized.email ?? null,
        gamerUsername: sanitized.gamerUsername ?? null,
        avatarUrl: sanitizeWalletAvatarUrl(sanitized.avatarUrl ?? null),
        cardTheme: theme,
        status: 'ACTIVE',
        storedStatus: 'ACTIVE',
        balanceInr: openingBalance,
        activatedAtIso: nowIso,
        expiresAtIso,
        graceEndsAtIso: graceMeta.graceEndsAtIso,
        inGracePeriod: false,
        isArchived: false,
        isActiveWallet: true,
        updatedAtIso: nowIso,
      });

      const nextTransactions = [...snap.transactions];
      if (openingBalance > 0) {
        nextTransactions.unshift({
          id: createLocalId('tx'),
          memberId: createdMember.id,
          memberName: createdMember.fullName,
          memberCode: createdMember.memberCode,
          memberAvatarUrl: createdMember.avatarUrl,
          direction: 'CREDIT',
          txType: openingMethod === 'UPI' ? 'TOPUP_UPI' : 'TOPUP_CASH',
          txLabel: 'Opening Wallet Top-Up',
          status: 'COMPLETED',
          amountInr: openingBalance,
          previousBalanceInr: 0,
          balanceAfterInr: openingBalance,
          paymentMethod: openingMethod,
          referenceType: 'REGISTRATION',
          referenceId: createdMember.id,
          referenceLabel: `Opening Deposit (${openingMethod})`,
          occurredAtIso: nowIso,
        });
      }

      const nextAudits = {
        ...snap.auditsByMember,
        [createdMember.id]: [
          {
            id: createLocalId('audit'),
            actionType: 'MEMBER_CREATED' as const,
            validityMonths: sanitized.validityMonths,
            previousStatus: null,
            newStatus: 'ACTIVE' as const,
            previousExpiresAtIso: null,
            newExpiresAtIso: expiresAtIso,
            reason: `Pass created (${sanitized.validityMonths} months)`,
            createdAtIso: nowIso,
          },
        ],
      };

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'REGISTER' as const,
                localMemberId: createdMember.id,
                input: {
                  ...sanitized,
                  idempotencyKey: sanitized.idempotencyKey || createLocalId('reg'),
                },
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        nextCodeSeq: codeNum + 1,
        members: [createdMember, ...snap.members],
        transactions: nextTransactions,
        auditsByMember: nextAudits,
        pendingOps: nextPending,
      });

      const refreshed = this.getMemberProfile(createdMember.id)?.member ?? createdMember;
      return { member: refreshed, idempotentReplay: false };
    },

    topupMember(input, options = {}) {
      const validation = validateWalletTopupDraft(input);
      if (!validation.valid) {
        throw new Error(validation.firstError || 'Invalid wallet top-up input.');
      }
      const snap = readSnapshot();
      const { sanitized } = validation;
      const idx = findMemberIndex(snap.members, sanitized.memberId);
      if (idx < 0) throw new Error('Member pass not found.');

      const existing = snap.members[idx];
      if (existing.status === 'BLOCKED' || existing.status === 'ARCHIVED') {
        throw new Error('Cannot add funds to a blocked or archived membership pass.');
      }

      const nowIso = new Date().toISOString();
      const prevBal = existing.balanceInr;
      const nextBal = prevBal + sanitized.amountInr;
      const updatedMember: WalletMemberPass = {
        ...existing,
        balanceInr: nextBal,
        updatedAtIso: nowIso,
      };

      const txType: WalletTransactionType =
        sanitized.paymentMethod === 'SPLIT'
          ? 'TOPUP_SPLIT'
          : sanitized.paymentMethod === 'UPI'
            ? 'TOPUP_UPI'
            : 'TOPUP_CASH';

      const tx: WalletTransactionRecord = {
        id: createLocalId('tx'),
        memberId: existing.id,
        memberName: existing.fullName,
        memberCode: existing.memberCode,
        memberAvatarUrl: existing.avatarUrl,
        direction: 'CREDIT',
        txType,
        txLabel:
          sanitized.paymentMethod === 'SPLIT'
            ? `Split Top-Up (Cash ₹${sanitized.cashAmountInr ?? 0} + UPI ₹${sanitized.upiAmountInr ?? 0})`
            : `${sanitized.paymentMethod} Wallet Top-Up`,
        status: 'COMPLETED',
        amountInr: sanitized.amountInr,
        previousBalanceInr: prevBal,
        balanceAfterInr: nextBal,
        paymentMethod: sanitized.paymentMethod,
        referenceType: 'WALLET_TOPUP',
        referenceId: existing.id,
        referenceLabel: sanitized.notes ?? `Counter ${sanitized.paymentMethod} Top-Up`,
        occurredAtIso: nowIso,
      };

      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'TOPUP' as const,
                input: {
                  ...sanitized,
                  idempotencyKey: sanitized.idempotencyKey || createLocalId('topup'),
                },
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: [tx, ...snap.transactions],
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        transaction: tx,
        idempotentReplay: false,
      };
    },

    deductMember(input, options = {}) {
      const validation = validateWalletDeductDraft(input);
      if (!validation.valid) {
        throw new Error(validation.firstError || 'Invalid deduction amount.');
      }
      const snap = readSnapshot();
      const { sanitized } = validation;
      const idx = findMemberIndex(snap.members, sanitized.memberId);
      if (idx < 0) throw new Error('Member pass not found.');

      const existing = snap.members[idx];
      if (existing.status !== 'ACTIVE' && existing.status !== 'EXPIRING_SOON') {
        throw new Error('Cannot deduct from an expired, blocked, or archived membership pass.');
      }
      if (sanitized.amountInr > existing.balanceInr) {
        throw new Error(
          `Insufficient wallet balance (${existing.balanceInr} INR available, ${sanitized.amountInr} INR requested).`,
        );
      }

      const nowIso = new Date().toISOString();
      const prevBal = existing.balanceInr;
      const nextBal = Math.max(0, prevBal - sanitized.amountInr);
      const updatedMember: WalletMemberPass = {
        ...existing,
        balanceInr: nextBal,
        updatedAtIso: nowIso,
      };

      const txType: WalletTransactionType =
        sanitized.reason === 'SESSION'
          ? 'SESSION_OPEN_DEBIT'
          : sanitized.reason === 'FOOD_ORDER'
            ? 'POS_BILL_DEBIT'
            : 'POS_BILL_DEBIT';

      const refType =
        sanitized.reason === 'SESSION'
          ? 'SESSION'
          : sanitized.reason === 'FOOD_ORDER'
            ? 'FOOD_ORDER'
            : 'POS_BILL';

      const tx: WalletTransactionRecord = {
        id: createLocalId('tx'),
        memberId: existing.id,
        memberName: existing.fullName,
        memberCode: existing.memberCode,
        memberAvatarUrl: existing.avatarUrl,
        direction: 'DEBIT',
        txType,
        txLabel:
          sanitized.reason === 'SESSION'
            ? 'Gaming Session Wallet Debit'
            : sanitized.reason === 'FOOD_ORDER'
              ? 'Food Order Wallet Debit'
              : 'POS Bill Wallet Settlement',
        status: 'COMPLETED',
        amountInr: sanitized.amountInr,
        previousBalanceInr: prevBal,
        balanceAfterInr: nextBal,
        paymentMethod: 'WALLET',
        referenceType: refType,
        referenceId: existing.id,
        referenceLabel: sanitized.notes ?? sanitized.reason.replace(/_/g, ' '),
        occurredAtIso: nowIso,
      };

      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'DEDUCT' as const,
                input: {
                  ...sanitized,
                  idempotencyKey: sanitized.idempotencyKey || createLocalId('deduct'),
                },
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: [tx, ...snap.transactions],
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        transaction: tx,
        idempotentReplay: false,
      };
    },

    updateMemberProfile(input, options = {}) {
      const validation = validateWalletMemberEditDraft(input);
      if (!validation.valid) {
        throw new Error(validation.firstError || 'Invalid member details.');
      }
      const snap = readSnapshot();
      const { sanitized } = validation;
      const idx = findMemberIndex(snap.members, sanitized.memberId);
      if (idx < 0) throw new Error('Member pass not found.');

      const existing = snap.members[idx];
      const nowIso = new Date().toISOString();
      const nextAvatar =
        sanitized.avatarUrl !== undefined
          ? sanitizeWalletAvatarUrl(sanitized.avatarUrl)
          : existing.avatarUrl;

      const updatedMember: WalletMemberPass = {
        ...existing,
        fullName: sanitized.fullName,
        phone: sanitized.phone,
        email: sanitized.email ?? null,
        gamerUsername: sanitized.gamerUsername ?? null,
        avatarUrl: nextAvatar,
        updatedAtIso: nowIso,
      };

      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextTransactions = snap.transactions.map((t) =>
        t.memberId === existing.id
          ? { ...t, memberName: updatedMember.fullName, memberAvatarUrl: updatedMember.avatarUrl }
          : t,
      );

      const nextAudits = {
        ...snap.auditsByMember,
        [existing.id]: [
          {
            id: createLocalId('audit'),
            actionType: 'MEMBER_PROFILE_UPDATED' as const,
            reason: 'Member profile details updated',
            createdAtIso: nowIso,
          },
          ...(snap.auditsByMember[existing.id] ?? []),
        ],
      };

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'UPDATE_PROFILE' as const,
                input: sanitized,
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: nextTransactions,
        auditsByMember: nextAudits,
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        idempotentReplay: false,
      };
    },

    updateMemberAvatar(input, options = {}) {
      const snap = readSnapshot();
      const idx = findMemberIndex(snap.members, input.memberId);
      if (idx < 0) throw new Error('Member pass not found.');
      const existing = snap.members[idx];
      const nowIso = new Date().toISOString();
      const nextAvatar = sanitizeWalletAvatarUrl(input.avatarUrl);
      const updatedMember: WalletMemberPass = {
        ...existing,
        avatarUrl: nextAvatar,
        updatedAtIso: nowIso,
      };
      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextTransactions = snap.transactions.map((t) =>
        t.memberId === existing.id ? { ...t, memberAvatarUrl: nextAvatar } : t,
      );

      const nextAudits = {
        ...snap.auditsByMember,
        [existing.id]: [
          {
            id: createLocalId('audit'),
            actionType: 'MEMBER_AVATAR_UPDATED' as const,
            reason: 'Gamer avatar updated',
            createdAtIso: nowIso,
          },
          ...(snap.auditsByMember[existing.id] ?? []),
        ],
      };

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'UPDATE_AVATAR' as const,
                input,
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: nextTransactions,
        auditsByMember: nextAudits,
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        idempotentReplay: false,
      };
    },

    updateMemberStatus(input, options = {}) {
      const snap = readSnapshot();
      const idx = findMemberIndex(snap.members, input.memberId);
      if (idx < 0) throw new Error('Member pass not found.');
      const existing = snap.members[idx];
      const nowIso = new Date().toISOString();
      const prevStored = existing.storedStatus ?? 'ACTIVE';
      let nextStored: WalletStoredStatus = prevStored;
      let nextMemberCode = existing.memberCode;
      let nextCardLast4 = existing.cardLast4;

      if (input.action === 'BLOCK') nextStored = 'BLOCKED';
      else if (input.action === 'ARCHIVE') nextStored = 'ARCHIVED';
      else if (input.action === 'DEACTIVATE') nextStored = 'EXPIRED';
      else if (input.action === 'RESTORE') {
        const graceMeta = computeTwoCalendarMonthGraceMeta(existing.expiresAtIso, 'ACTIVE');
        nextStored = graceMeta.isArchived ? 'ARCHIVED' : graceMeta.isExpired ? 'EXPIRED' : 'ACTIVE';
      } else if (input.action === 'REPLACE_CARD') {
        const nextSeq = parseMaxCodeSeq(snap.members, snap.nextCodeSeq);
        nextMemberCode = `RD-${String(nextSeq).padStart(6, '0')}`;
        nextCardLast4 = nextMemberCode.slice(-4);
      }

      const updatedMember = resolveIstEffectiveMember({
        ...existing,
        memberCode: nextMemberCode,
        cardLast4: nextCardLast4,
        storedStatus: nextStored,
        status: nextStored === 'BLOCKED' ? 'BLOCKED' : existing.status,
        updatedAtIso: nowIso,
      });

      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextAudits = {
        ...snap.auditsByMember,
        [existing.id]: [
          {
            id: createLocalId('audit'),
            actionType:
              input.action === 'REPLACE_CARD'
                ? ('CARD_REPLACED' as const)
                : ('MEMBER_STATUS_CHANGED' as const),
            previousStatus: prevStored,
            newStatus: updatedMember.storedStatus ?? nextStored,
            reason: input.reason ?? `Status action: ${input.action}`,
            createdAtIso: nowIso,
          },
          ...(snap.auditsByMember[existing.id] ?? []),
        ],
      };

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'UPDATE_STATUS' as const,
                input,
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        auditsByMember: nextAudits,
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        idempotentReplay: false,
      };
    },

    reactivateMember(input, options = {}) {
      const snap = readSnapshot();
      const idx = findMemberIndex(snap.members, input.memberId);
      if (idx < 0) throw new Error('Member pass not found.');
      const existing = snap.members[idx];
      if (existing.status === 'BLOCKED') {
        throw new Error('Unblock this member pass before renewing.');
      }

      const nowIso = new Date().toISOString();
      const newExpiresAtIso = addMonthsToAnchorIso(
        existing.expiresAtIso || nowIso,
        input.validityMonths,
      );

      const updatedMember = resolveIstEffectiveMember({
        ...existing,
        storedStatus: 'ACTIVE',
        status: 'ACTIVE',
        expiresAtIso: newExpiresAtIso,
        updatedAtIso: nowIso,
      });

      const nextMembers = [...snap.members];
      nextMembers[idx] = updatedMember;

      const nextAudits = {
        ...snap.auditsByMember,
        [existing.id]: [
          {
            id: createLocalId('audit'),
            actionType: 'MEMBER_REACTIVATED' as const,
            validityMonths: input.validityMonths,
            previousStatus: existing.storedStatus ?? 'EXPIRED',
            newStatus: 'ACTIVE' as const,
            previousExpiresAtIso: existing.expiresAtIso,
            newExpiresAtIso,
            reason: input.reason ?? `Renewed (+${input.validityMonths} months)`,
            createdAtIso: nowIso,
          },
          ...(snap.auditsByMember[existing.id] ?? []),
        ],
      };

      const nextPending =
        options.queueForCloud === false
          ? snap.pendingOps
          : [
              ...snap.pendingOps,
              {
                opId: createLocalId('op'),
                kind: 'REACTIVATE' as const,
                input: {
                  ...input,
                  idempotencyKey: input.idempotencyKey || createLocalId('react'),
                },
                queuedAtIso: nowIso,
              },
            ];

      writeSnapshot({
        ...snap,
        members: nextMembers,
        auditsByMember: nextAudits,
        pendingOps: nextPending,
      });

      return {
        member: this.getMemberProfile(existing.id)?.member ?? updatedMember,
        idempotentReplay: false,
      };
    },

    getPendingOps() {
      return readSnapshot().pendingOps;
    },

    removePendingOp(opId) {
      const snap = readSnapshot();
      writeSnapshot({
        ...snap,
        pendingOps: snap.pendingOps.filter((op) => op.opId !== opId),
        lastCloudSyncIso: new Date().toISOString(),
      });
    },

    remapLocalMemberId(localMemberId, cloudMember) {
      const snap = readSnapshot();
      const nextMembers = snap.members.map((m) =>
        m.id === localMemberId ? { ...cloudMember, memberUuid: cloudMember.id } : m,
      );
      const nextTransactions = snap.transactions.map((t) =>
        t.memberId === localMemberId
          ? {
              ...t,
              memberId: cloudMember.id,
              memberCode: cloudMember.memberCode,
              memberName: cloudMember.fullName,
              memberAvatarUrl: cloudMember.avatarUrl,
            }
          : t,
      );
      const nextAudits = { ...snap.auditsByMember };
      if (nextAudits[localMemberId]) {
        nextAudits[cloudMember.id] = nextAudits[localMemberId];
        delete nextAudits[localMemberId];
      }
      const nextBills = { ...snap.billsByMember };
      if (nextBills[localMemberId]) {
        nextBills[cloudMember.id] = nextBills[localMemberId];
        delete nextBills[localMemberId];
      }
      const nextPending = snap.pendingOps.map((op) => {
        if (op.kind !== 'REGISTER' && op.input.memberId === localMemberId) {
          return {
            ...op,
            input: {
              ...op.input,
              memberId: cloudMember.id,
            },
          } as WalletPendingCloudOp;
        }
        return op;
      });
      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: nextTransactions,
        auditsByMember: nextAudits,
        billsByMember: nextBills,
        pendingOps: nextPending,
        lastCloudSyncIso: new Date().toISOString(),
      });
    },

    mergeCloudOverview(overview) {
      const snap = readSnapshot();
      const byId = new Map<string, WalletMemberPass>();
      for (const m of snap.members) byId.set(m.id, m);
      for (const m of overview.members) byId.set(m.id, m);

      const txById = new Map<string, WalletTransactionRecord>();
      for (const t of snap.transactions) txById.set(t.id, t);
      for (const t of overview.recentTransactions) txById.set(t.id, t);

      writeSnapshot({
        ...snap,
        members: Array.from(byId.values()),
        transactions: Array.from(txById.values()),
        lastCloudSyncIso: new Date().toISOString(),
      });
    },

    mergeCloudMembers(list) {
      const snap = readSnapshot();
      const byId = new Map<string, WalletMemberPass>();
      for (const m of snap.members) byId.set(m.id, m);
      for (const m of list.members) byId.set(m.id, m);

      writeSnapshot({
        ...snap,
        members: Array.from(byId.values()),
        lastCloudSyncIso: new Date().toISOString(),
      });
    },

    mergeCloudProfile(profile) {
      const snap = readSnapshot();
      const idx = findMemberIndex(snap.members, profile.member.id);
      const nextMembers = [...snap.members];
      if (idx >= 0) nextMembers[idx] = profile.member;
      else nextMembers.unshift(profile.member);

      const txById = new Map<string, WalletTransactionRecord>();
      for (const t of snap.transactions) txById.set(t.id, t);
      for (const t of profile.transactions) txById.set(t.id, t);

      writeSnapshot({
        ...snap,
        members: nextMembers,
        transactions: Array.from(txById.values()),
        auditsByMember: {
          ...snap.auditsByMember,
          [profile.member.id]: [...profile.audits],
        },
        billsByMember: {
          ...snap.billsByMember,
          [profile.member.id]: [...(profile.bills ?? [])],
        },
        lastCloudSyncIso: new Date().toISOString(),
      });
    },

    snapshot() {
      return readSnapshot();
    },
  };
}

export const walletLocalStore = createWalletLocalStore();
