import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DeductWalletMemberInput,
  DigitalWalletHomeOverviewResponse,
  ManualDebitWalletMemberInput,
  ReactivateWalletMemberInput,
  RegisterWalletMemberInput,
  TopupWalletMemberInput,
  UpdateWalletMemberAvatarInput,
  UpdateWalletMemberProfileInput,
  UpdateWalletMemberStatusInput,
  WalletDeductMutationResult,
  WalletExpiryQueueResponse,
  WalletMemberFilterStatus,
  WalletMemberHistoryResponse,
  WalletMemberMutationResult,
  WalletMemberPass,
  WalletMemberProfileResponse,
  WalletMembersListResponse,
  WalletPhoneLookupResult,
  WalletTopupMutationResult,
} from '@rd-dashboard/shared';
import { isSupabaseConfigured } from '../services/supabase.ts';
import {
  deductDigitalWalletMember,
  fetchDigitalWalletExpiryQueue,
  fetchDigitalWalletHomeOverview,
  fetchDigitalWalletMemberHistory,
  fetchDigitalWalletMemberProfile,
  listDigitalWalletMembers,
  lookupWalletPhoneMatches,
  manualDebitDigitalWalletMember,
  onWalletMembersChanged,
  reactivateDigitalWalletMember,
  recordDigitalWalletTopUp,
  registerDigitalWalletMember,
  updateDigitalWalletMemberAvatar,
  updateDigitalWalletMemberProfile,
  updateDigitalWalletMemberStatus,
  WalletApiError,
} from '../services/walletApi.ts';
import {
  createEmptyWalletOverview,
  getIstExpiryTimelineMeta,
} from '../utils/digitalWalletModel.ts';

const MEMBERS_PAGE_SIZE = 20;

export interface DigitalWalletPreviewAdapter {
  readonly data: DigitalWalletHomeOverviewResponse;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRefresh?: () => Promise<void> | void;
  readonly onListMembers?: (params: {
    search?: string;
    status?: WalletMemberFilterStatus;
    limit?: number;
    offset?: number;
  }) => Promise<WalletMembersListResponse> | WalletMembersListResponse;
  readonly onFetchExpiryQueue?: () => Promise<WalletExpiryQueueResponse> | WalletExpiryQueueResponse;
  readonly onFetchMemberProfile?: (
    memberId: string,
  ) => Promise<WalletMemberProfileResponse> | WalletMemberProfileResponse;
  readonly onRegisterMember?: (
    input: RegisterWalletMemberInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onReactivateMember?: (
    input: ReactivateWalletMemberInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onUpdateMemberAvatar?: (
    input: UpdateWalletMemberAvatarInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onLookupPhoneMatches?: (phone: string) => Promise<WalletPhoneLookupResult>;
  readonly onTopupMember?: (input: TopupWalletMemberInput) => Promise<WalletTopupMutationResult>;
  readonly onDeductMember?: (input: DeductWalletMemberInput) => Promise<WalletDeductMutationResult>;
  readonly onManualDebitMember?: (
    input: ManualDebitWalletMemberInput,
  ) => Promise<WalletDeductMutationResult>;
  readonly onUpdateMemberProfile?: (
    input: UpdateWalletMemberProfileInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly onUpdateMemberStatus?: (
    input: UpdateWalletMemberStatusInput,
  ) => Promise<WalletMemberMutationResult>;
}

export interface UseDigitalWalletHomeResult {
  readonly overview: DigitalWalletHomeOverviewResponse;
  readonly membersList: WalletMembersListResponse;
  readonly membersHasMore: boolean;
  readonly loadingMoreMembers: boolean;
  readonly expiryQueue: WalletExpiryQueueResponse;
  readonly blockedMembers: readonly WalletMemberPass[];
  readonly searchResults: WalletMembersListResponse;
  readonly searchLoading: boolean;
  readonly searchError: string | null;
  readonly memberProfile: WalletMemberProfileResponse | null;
  readonly profileLoading: boolean;
  readonly profileError: string | null;
  readonly loading: boolean;
  readonly membersLoading: boolean;
  readonly expiryLoading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly errorCode: WalletApiError['code'] | null;
  readonly membersError: string | null;
  readonly expiryError: string | null;
  readonly submittingRegistration: boolean;
  readonly reactivatingMemberId: string | null;
  readonly updatingAvatarMemberId: string | null;
  readonly toppingUpMemberId: string | null;
  readonly deductingMemberId: string | null;
  readonly updatingProfileMemberId: string | null;
  readonly updatingStatusMemberId: string | null;
  readonly isPreviewMode: boolean;
  readonly refresh: () => Promise<void>;
  readonly loadMembers: (params?: {
    search?: string;
    status?: WalletMemberFilterStatus;
    append?: boolean;
  }) => Promise<void>;
  readonly loadMoreMembers: () => Promise<void>;
  readonly searchMembers: (params?: {
    search?: string;
    status?: WalletMemberFilterStatus;
  }) => Promise<WalletMembersListResponse | null>;
  readonly loadExpiryQueue: () => Promise<void>;
  readonly loadMemberProfile: (memberId: string) => Promise<WalletMemberProfileResponse | null>;
  readonly loadMemberHistory: (
    memberId: string,
    params?: { readonly limit?: number; readonly offset?: number },
  ) => Promise<WalletMemberHistoryResponse | null>;
  readonly clearMemberProfile: () => void;
  readonly lookupPhoneMatches: (phone: string) => Promise<WalletPhoneLookupResult>;
  readonly registerMember: (input: RegisterWalletMemberInput) => Promise<WalletMemberMutationResult>;
  readonly reactivateMember: (
    input: ReactivateWalletMemberInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly updateMemberAvatar: (
    input: UpdateWalletMemberAvatarInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly topupMember: (input: TopupWalletMemberInput) => Promise<WalletTopupMutationResult>;
  readonly deductMember: (input: DeductWalletMemberInput) => Promise<WalletDeductMutationResult>;
  readonly manualDebitMember: (
    input: ManualDebitWalletMemberInput,
  ) => Promise<WalletDeductMutationResult>;
  readonly updateMemberProfile: (
    input: UpdateWalletMemberProfileInput,
  ) => Promise<WalletMemberMutationResult>;
  readonly updateMemberStatus: (
    input: UpdateWalletMemberStatusInput,
  ) => Promise<WalletMemberMutationResult>;
}

function createEmptyMembersList(): WalletMembersListResponse {
  return {
    members: [],
    totalCount: 0,
    counts: {
      all: 0,
      active: 0,
      expiringSoon: 0,
      expired: 0,
      blocked: 0,
    },
  };
}

function createEmptyExpiryQueue(): WalletExpiryQueueResponse {
  return {
    items: [],
    renewedItems: [],
    totalCount: 0,
    expiringSoonCount: 0,
    expiredCount: 0,
    todayCount: 0,
    next7dCount: 0,
    blockedCount: 0,
    renewedCount: 0,
  };
}

function deriveMembersListFromOverview(
  overview: DigitalWalletHomeOverviewResponse,
  search = '',
  status: WalletMemberFilterStatus = 'ALL',
  limit = 100,
): WalletMembersListResponse {
  const cleanSearch = search.trim().toLowerCase();
  const counts = {
    all: overview.members.length,
    active: overview.members.filter(
      (m) => m.status === 'ACTIVE' || m.status === 'EXPIRING_SOON',
    ).length,
    expiringSoon: overview.members.filter((m) => m.status === 'EXPIRING_SOON').length,
    expired: overview.members.filter((m) => m.status === 'EXPIRED').length,
    blocked: overview.members.filter((m) => m.status === 'BLOCKED').length,
    archived: overview.members.filter((m) => m.status === 'ARCHIVED').length,
  };

  const filtered = overview.members.filter((member) => {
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
  });

  return {
    members: filtered.slice(0, limit),
    totalCount: filtered.length,
    counts,
  };
}

function deriveExpiryQueueFromOverview(
  overview: DigitalWalletHomeOverviewResponse,
): WalletExpiryQueueResponse {
  const items = overview.members
    .filter((m) => m.status === 'EXPIRING_SOON' || m.status === 'EXPIRED')
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'EXPIRED' ? -1 : 1;
      }
      return (a.expiresAtIso || '').localeCompare(b.expiresAtIso || '');
    });

  const renewedItems = overview.members.filter((m) => {
    if (m.status !== 'ACTIVE' || !m.activatedAtIso) return false;
    const updatedMs = new Date(m.updatedAtIso).getTime();
    return Number.isFinite(updatedMs) && updatedMs > Date.now() - 14 * 86_400_000;
  });

  const archivedItems = overview.members.filter((m) => m.status === 'ARCHIVED');

  const todayCount = items.filter((m) => getIstExpiryTimelineMeta(m).isToday).length;
  const expiringSoonCount = items.filter((m) => m.status === 'EXPIRING_SOON').length;
  const expiredCount = items.filter((m) => m.status === 'EXPIRED').length;
  const blockedCount = overview.members.filter((m) => m.status === 'BLOCKED').length;

  return {
    items,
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
}

function deriveMemberProfileFromOverview(
  overview: DigitalWalletHomeOverviewResponse,
  memberIdOrCode: string,
): WalletMemberProfileResponse | null {
  const clean = memberIdOrCode.trim().toLowerCase();
  const member = overview.members.find(
    (m) => m.id.toLowerCase() === clean || m.memberCode.toLowerCase() === clean,
  );
  if (!member) return null;

  const transactions = overview.recentTransactions.filter(
    (tx) => tx.memberId === member.id,
  );
  const audits: WalletMemberProfileResponse['audits'] = [
    {
      id: `audit-${member.id}-created`,
      actionType: 'MEMBER_CREATED',
      validityMonths: 12,
      previousStatus: null,
      newStatus: member.storedStatus ?? 'ACTIVE',
      previousExpiresAtIso: null,
      newExpiresAtIso: member.expiresAtIso,
      reason: 'Digital Wallet pass registration',
      createdAtIso: member.activatedAtIso || member.updatedAtIso,
    },
  ];
  return {
    member,
    transactions,
    audits,
    bills: [],
    linkedActivity: {
      posBillsCount: transactions.filter((t) => t.referenceType === 'POS_BILL').length,
      sessionsCount: transactions.filter((t) => t.referenceType === 'SESSION').length,
      bookingsCount: transactions.filter((t) => t.referenceType === 'BOOKING').length,
      gameMinutesTotal: 0,
      todayGameMinutes: 0,
      lastStationLabel: null,
      foodOrdersCount: transactions.filter((t) => t.referenceType === 'FOOD_ORDER').length,
      foodSpentInr: 0,
    },
  };
}

function toWalletErrorMessage(err: unknown, fallback: string): {
  readonly code: WalletApiError['code'];
  readonly message: string;
} {
  if (err instanceof WalletApiError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'SERVER_ERROR',
    message: err instanceof Error && err.message ? err.message : fallback,
  };
}

export function useDigitalWalletHome(
  previewAdapter?: DigitalWalletPreviewAdapter,
): UseDigitalWalletHomeResult {
  const isPreview = Boolean(previewAdapter);
  const [liveOverview, setLiveOverview] = useState<DigitalWalletHomeOverviewResponse>(() =>
    createEmptyWalletOverview(),
  );
  const [liveMembersList, setLiveMembersList] = useState<WalletMembersListResponse>(() =>
    createEmptyMembersList(),
  );
  const [liveExpiryQueue, setLiveExpiryQueue] = useState<WalletExpiryQueueResponse>(() =>
    createEmptyExpiryQueue(),
  );
  const [liveBlockedMembers, setLiveBlockedMembers] = useState<readonly WalletMemberPass[]>([]);
  const [liveSearchResults, setLiveSearchResults] = useState<WalletMembersListResponse>(() =>
    createEmptyMembersList(),
  );
  const [memberProfile, setMemberProfile] = useState<WalletMemberProfileResponse | null>(null);

  const [loading, setLoading] = useState<boolean>(!isPreview);
  const [membersLoading, setMembersLoading] = useState<boolean>(false);
  const [loadingMoreMembers, setLoadingMoreMembers] = useState<boolean>(false);
  const [expiryLoading, setExpiryLoading] = useState<boolean>(false);
  const [searchLoading, setSearchLoading] = useState<boolean>(false);
  const [profileLoading, setProfileLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<WalletApiError['code'] | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [expiryError, setExpiryError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [submittingRegistration, setSubmittingRegistration] = useState<boolean>(false);
  const [reactivatingMemberId, setReactivatingMemberId] = useState<string | null>(null);
  const [updatingAvatarMemberId, setUpdatingAvatarMemberId] = useState<string | null>(null);
  const [toppingUpMemberId, setToppingUpMemberId] = useState<string | null>(null);
  const [deductingMemberId, setDeductingMemberId] = useState<string | null>(null);
  const [updatingProfileMemberId, setUpdatingProfileMemberId] = useState<string | null>(null);
  const [updatingStatusMemberId, setUpdatingStatusMemberId] = useState<string | null>(null);

  const [previewSearch, setPreviewSearch] = useState<string>('');
  const [previewFilterStatus, setPreviewFilterStatus] =
    useState<WalletMemberFilterStatus>('ALL');
  const [previewMembersLimit, setPreviewMembersLimit] = useState<number>(6);
  const [previewSearchQuery, setPreviewSearchQuery] = useState<string>('');
  const [previewSearchStatus, setPreviewSearchStatus] =
    useState<WalletMemberFilterStatus>('ALL');

  const inFlightRef = useRef(false);
  const debounceTimerRef = useRef<number | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);
  const profileSeqRef = useRef<number>(0);
  const lastMemberQueryRef = useRef<{ search?: string; status?: WalletMemberFilterStatus }>({
    search: '',
    status: 'ALL',
  });

  const loadLiveOverview = useCallback(
    async (isInitial: boolean) => {
      if (isPreview) return;
      if (inFlightRef.current && !isInitial) return;
      inFlightRef.current = true;
      if (isInitial) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }

      try {
        if (!isSupabaseConfigured()) {
          setErrorCode('NOT_CONFIGURED');
          setError(
            'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
          );
          setLiveOverview(createEmptyWalletOverview());
          return;
        }

        const overviewRes = await fetchDigitalWalletHomeOverview({
          memberLimit: 8,
          txLimit: 8,
          expiringDays: 7,
        });
        setLiveOverview(overviewRes);
        setLiveExpiryQueue(deriveExpiryQueueFromOverview(overviewRes));
        setError(null);
        setErrorCode(null);
      } catch (err) {
        const mapped = toWalletErrorMessage(err, 'Could not load Digital Wallet overview.');
        setErrorCode(mapped.code);
        setError(mapped.message);
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isPreview],
  );

  useEffect(() => {
    if (isPreview) return;
    void loadLiveOverview(true);
  }, [isPreview, loadLiveOverview]);

  const activeProfileIdRef = useRef<string | null>(null);
  const walletEventTimerRef = useRef<number | null>(null);
  const loadMemberProfileRef = useRef<(memberId: string) => Promise<WalletMemberProfileResponse | null>>(async () => null);
  activeProfileIdRef.current = memberProfile?.member.id ?? null;

  useEffect(() => {
    if (isPreview) return;

    const handleOnline = () => {
      void loadLiveOverview(false);
      if (activeProfileIdRef.current) {
        void loadMemberProfileRef.current(activeProfileIdRef.current);
      }
    };
    window.addEventListener('online', handleOnline);

    const unsubscribeWalletEvents = onWalletMembersChanged((detail) => {
      if (walletEventTimerRef.current !== null) {
        window.clearTimeout(walletEventTimerRef.current);
      }
      walletEventTimerRef.current = window.setTimeout(() => {
        walletEventTimerRef.current = null;
        void loadLiveOverview(false);
        const currentId = activeProfileIdRef.current;
        if (currentId && (!detail?.memberId || detail.memberId === currentId)) {
          void loadMemberProfileRef.current(currentId);
        }
      }, 120);
    });

    return () => {
      window.removeEventListener('online', handleOnline);
      unsubscribeWalletEvents();
      if (walletEventTimerRef.current !== null) {
        window.clearTimeout(walletEventTimerRef.current);
        walletEventTimerRef.current = null;
      }
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      searchAbortRef.current?.abort();
    };
  }, [isPreview, loadLiveOverview]);

  const loadMembers = useCallback(
    async (
      params: { search?: string; status?: WalletMemberFilterStatus; append?: boolean } = {},
    ) => {
      const nextSearch = params.search ?? lastMemberQueryRef.current.search ?? '';
      const nextStatus = params.status ?? lastMemberQueryRef.current.status ?? 'ALL';
      lastMemberQueryRef.current = { search: nextSearch, status: nextStatus };

      if (previewAdapter) {
        setPreviewSearch(nextSearch);
        setPreviewFilterStatus(nextStatus);
        if (!params.append) {
          setPreviewMembersLimit(6);
        }
        return;
      }

      const offset = params.append ? liveMembersList.members.length : 0;
      if (params.append) {
        setLoadingMoreMembers(true);
      } else {
        setMembersLoading(true);
      }
      setMembersError(null);

      try {
        if (!isSupabaseConfigured()) {
          setMembersError(
            'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
          );
          return;
        }
        const res = await listDigitalWalletMembers({
          search: nextSearch,
          status: nextStatus,
          limit: MEMBERS_PAGE_SIZE,
          offset,
        });
        if (params.append) {
          setLiveMembersList((prev) => {
            const seenIds = new Set(prev.members.map((m) => m.id));
            return {
              members: [...prev.members, ...res.members.filter((m) => !seenIds.has(m.id))],
              totalCount: res.totalCount,
              counts: res.counts,
            };
          });
        } else {
          setLiveMembersList(res);
        }
        setMembersError(null);
      } catch (err) {
        const mapped = toWalletErrorMessage(err, 'Could not load registered Digital Wallet members.');
        setMembersError(mapped.message);
        if (!params.append) {
          setLiveMembersList(createEmptyMembersList());
        }
      } finally {
        setMembersLoading(false);
        setLoadingMoreMembers(false);
      }
    },
    [previewAdapter, liveMembersList.members.length],
  );

  const loadMoreMembers = useCallback(async () => {
    if (previewAdapter) {
      setPreviewMembersLimit((prev) => prev + 6);
      return;
    }
    await loadMembers({
      search: lastMemberQueryRef.current.search,
      status: lastMemberQueryRef.current.status,
      append: true,
    });
  }, [previewAdapter, loadMembers]);

  const searchMembers = useCallback(
    async (
      params: { search?: string; status?: WalletMemberFilterStatus } = {},
    ): Promise<WalletMembersListResponse | null> => {
      const q = params.search ?? '';
      const status = params.status ?? 'ALL';

      if (previewAdapter) {
        setPreviewSearchQuery(q);
        setPreviewSearchStatus(status);
        return deriveMembersListFromOverview(previewAdapter.data, q, status, 30);
      }

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const reqSeq = ++searchSeqRef.current;

      setSearchLoading(true);
      setSearchError(null);

      try {
        if (!isSupabaseConfigured()) {
          const msg =
            'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.';
          setSearchError(msg);
          setLiveSearchResults(createEmptyMembersList());
          return null;
        }
        const res = await listDigitalWalletMembers({
          search: q,
          status,
          limit: 30,
          offset: 0,
          signal: controller.signal,
        });
        if (reqSeq !== searchSeqRef.current) {
          return null;
        }
        setLiveSearchResults(res);
        setSearchError(null);
        return res;
      } catch (err) {
        if (err instanceof WalletApiError && err.code === 'ABORTED') {
          return null;
        }
        if (reqSeq !== searchSeqRef.current) {
          return null;
        }
        const mapped = toWalletErrorMessage(err, 'Could not search registered Digital Wallet members.');
        setSearchError(mapped.message);
        setLiveSearchResults(createEmptyMembersList());
        return null;
      } finally {
        if (reqSeq === searchSeqRef.current) {
          setSearchLoading(false);
        }
      }
    },
    [previewAdapter],
  );

  const loadExpiryQueue = useCallback(async () => {
    if (previewAdapter) return;
    setExpiryLoading(true);
    setExpiryError(null);
    try {
      if (!isSupabaseConfigured()) {
        setExpiryError(
          'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
        );
        return;
      }
      const [queueRes, blockedRes] = await Promise.all([
        fetchDigitalWalletExpiryQueue({ limit: 100, offset: 0 }),
        listDigitalWalletMembers({ status: 'BLOCKED', limit: 50, offset: 0 }).catch(() => null),
      ]);
      setLiveExpiryQueue(queueRes);
      if (blockedRes) {
        setLiveBlockedMembers(blockedRes.members);
      }
      setExpiryError(null);
    } catch (err) {
      try {
        const overviewRes = await fetchDigitalWalletHomeOverview({
          memberLimit: 50,
          txLimit: 8,
          expiringDays: 7,
        });
        setLiveOverview(overviewRes);
        setLiveExpiryQueue(deriveExpiryQueueFromOverview(overviewRes));
        setLiveBlockedMembers(overviewRes.members.filter((m) => m.status === 'BLOCKED'));
        setExpiryError(null);
      } catch {
        const mapped = toWalletErrorMessage(err, 'Could not load Digital Wallet expiry queue.');
        setExpiryError(mapped.message);
      }
    } finally {
      setExpiryLoading(false);
    }
  }, [previewAdapter]);

  const loadMemberProfile = useCallback(
    async (memberId: string): Promise<WalletMemberProfileResponse | null> => {
      const reqSeq = ++profileSeqRef.current;
      setProfileError(null);
      setProfileLoading(true);
      try {
        if (previewAdapter) {
          const result = previewAdapter.onFetchMemberProfile
            ? await previewAdapter.onFetchMemberProfile(memberId)
            : deriveMemberProfileFromOverview(previewAdapter.data, memberId);
          if (reqSeq !== profileSeqRef.current) return null;
          setMemberProfile(result ?? null);
          return result ?? null;
        }

        if (!isSupabaseConfigured()) {
          setProfileError(
            'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
          );
          return null;
        }

        const profile = await fetchDigitalWalletMemberProfile(memberId);
        if (reqSeq !== profileSeqRef.current) return null;
        setMemberProfile(profile);
        setProfileError(null);
        return profile;
      } catch (err) {
        if (reqSeq !== profileSeqRef.current) return null;
        const mapped = toWalletErrorMessage(err, 'Could not load member profile.');
        setProfileError(mapped.message);
        return null;
      } finally {
        if (reqSeq === profileSeqRef.current) {
          setProfileLoading(false);
        }
      }
    },
    [previewAdapter],
  );
  loadMemberProfileRef.current = loadMemberProfile;

  const loadMemberHistory = useCallback(
    async (
      memberId: string,
      params: { readonly limit?: number; readonly offset?: number } = {},
    ): Promise<WalletMemberHistoryResponse | null> => {
      if (previewAdapter) {
        const profile = deriveMemberProfileFromOverview(previewAdapter.data, memberId);
        return {
          ok: true,
          memberId: profile?.member.id ?? memberId,
          memberCode: profile?.member.memberCode ?? memberId,
          totalCount: profile?.historyItems?.length ?? 0,
          limit: params.limit ?? 50,
          offset: params.offset ?? 0,
          hasMore: false,
          items: profile?.historyItems ?? [],
        };
      }
      if (!isSupabaseConfigured()) return null;
      const history = await fetchDigitalWalletMemberHistory(memberId, params);
      setMemberProfile((prev) => {
        if (!prev || (prev.member.id !== history.memberId && prev.member.id !== memberId)) {
          return prev;
        }
        const existing = prev.historyItems ?? [];
        const nextItems =
          (params.offset ?? 0) > 0
            ? [
                ...existing,
                ...history.items.filter(
                  (item) =>
                    !existing.some(
                      (e) => e.recordType === item.recordType && e.recordId === item.recordId,
                    ),
                ),
              ]
            : history.items;
        return {
          ...prev,
          historyItems: nextItems,
        };
      });
      return history;
    },
    [previewAdapter],
  );

  const clearMemberProfile = useCallback(() => {
    profileSeqRef.current += 1;
    setMemberProfile(null);
    setProfileError(null);
    setProfileLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    if (previewAdapter) {
      setRefreshing(true);
      try {
        await previewAdapter.onRefresh?.();
      } finally {
        setRefreshing(false);
      }
      return;
    }
    await loadLiveOverview(false);
  }, [previewAdapter, loadLiveOverview]);

  const registerMember = useCallback(
    async (input: RegisterWalletMemberInput): Promise<WalletMemberMutationResult> => {
      setSubmittingRegistration(true);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onRegisterMember) {
            throw new WalletApiError('SERVER_ERROR', 'Registration handler is unavailable.');
          }
          return await previewAdapter.onRegisterMember(input);
        }
        const result = await registerDigitalWalletMember(input);
        await loadLiveOverview(false);
        return result;
      } finally {
        setSubmittingRegistration(false);
      }
    },
    [previewAdapter, loadLiveOverview],
  );

  const reactivateMember = useCallback(
    async (input: ReactivateWalletMemberInput): Promise<WalletMemberMutationResult> => {
      setReactivatingMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onReactivateMember) {
            throw new WalletApiError('SERVER_ERROR', 'Reactivation handler is unavailable.');
          }
          const result = await previewAdapter.onReactivateMember(input);
          if (memberProfile?.member.id === result.member.id) {
            const refreshed = await loadMemberProfile(result.member.id);
            if (refreshed) setMemberProfile(refreshed);
          }
          return result;
        }
        const result = await reactivateDigitalWalletMember(input);
        setMemberProfile((prev) =>
          prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
        );
        setLiveOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        await loadLiveOverview(false);
        if (memberProfile?.member.id === result.member.id) {
          await loadMemberProfile(result.member.id);
        }
        return result;
      } finally {
        setReactivatingMemberId(null);
      }
    },
    [previewAdapter, loadLiveOverview, memberProfile?.member.id, loadMemberProfile],
  );

  const updateMemberAvatar = useCallback(
    async (input: UpdateWalletMemberAvatarInput): Promise<WalletMemberMutationResult> => {
      setUpdatingAvatarMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onUpdateMemberAvatar) {
            throw new WalletApiError('SERVER_ERROR', 'Avatar update handler is unavailable.');
          }
          const result = await previewAdapter.onUpdateMemberAvatar(input);
          setMemberProfile((prev) =>
            prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
          );
          return result;
        }
        const result = await updateDigitalWalletMemberAvatar(input);
        setMemberProfile((prev) =>
          prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
        );
        setLiveOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        await loadLiveOverview(false);
        if (memberProfile?.member.id === result.member.id) {
          await loadMemberProfile(result.member.id);
        }
        return result;
      } finally {
        setUpdatingAvatarMemberId(null);
      }
    },
    [previewAdapter, loadLiveOverview, memberProfile?.member.id, loadMemberProfile],
  );

  const lookupPhoneMatches = useCallback(
    async (phone: string): Promise<WalletPhoneLookupResult> => {
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 10) {
        return { phone: digits, matchingCardsCount: 0, customers: [], cards: [] };
      }
      if (previewAdapter) {
        if (previewAdapter.onLookupPhoneMatches) {
          return await previewAdapter.onLookupPhoneMatches(digits);
        }
        const matchingCards = previewAdapter.data.members.filter(
          (m) => (m.phone || '').replace(/\D/g, '') === digits,
        );
        const customerMap = new Map<
          string,
          { customerId: string; fullName: string; phone: string; email?: string | null; cardCount: number }
        >();
        for (const card of matchingCards) {
          const cid = card.customerId || card.id;
          const prev = customerMap.get(cid);
          if (prev) {
            prev.cardCount += 1;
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
          matchingCardsCount: matchingCards.length,
          customers: Array.from(customerMap.values()),
          cards: matchingCards,
        };
      }
      try {
        return await lookupWalletPhoneMatches(digits);
      } catch {
        const res = await listDigitalWalletMembers({
          search: digits,
          status: 'ALL',
          limit: 20,
          offset: 0,
        });
        const cards = res.members;
        const customerMap = new Map<
          string,
          { customerId: string; fullName: string; phone: string; email?: string | null; cardCount: number }
        >();
        for (const card of cards) {
          const cid = card.customerId || card.id;
          const prev = customerMap.get(cid);
          if (prev) {
            prev.cardCount += 1;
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
      }
    },
    [previewAdapter],
  );

  const topupMember = useCallback(
    async (input: TopupWalletMemberInput): Promise<WalletTopupMutationResult> => {
      setToppingUpMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onTopupMember) {
            throw new WalletApiError('SERVER_ERROR', 'Wallet top-up handler is unavailable.');
          }
          const result = await previewAdapter.onTopupMember(input);
          setMemberProfile((prev) => {
            if (!prev || prev.member.id !== result.member.id) return prev;
            const nextTransactions = result.transaction
              ? [result.transaction, ...prev.transactions.filter((t) => t.id !== result.transaction?.id)]
              : prev.transactions;
            return {
              ...prev,
              member: result.member,
              transactions: nextTransactions,
            };
          });
          return result;
        }
        const memberSnapshot =
          (memberProfile?.member.id === input.memberId ? memberProfile.member : null) ??
          liveOverview.members.find((m) => m.id === input.memberId) ??
          liveMembersList.members.find((m) => m.id === input.memberId) ??
          null;
        const result = await recordDigitalWalletTopUp({
          ...input,
          memberSnapshot,
        });
        setMemberProfile((prev) => {
          if (!prev || prev.member.id !== result.member.id) return prev;
          const nextTransactions = result.transaction
            ? [result.transaction, ...prev.transactions.filter((t) => t.id !== result.transaction?.id)]
            : prev.transactions;
          return {
            ...prev,
            member: result.member,
            transactions: nextTransactions,
          };
        });
        setLiveOverview((prev) => {
          const updatedMembers = prev.members.map((m) =>
            m.id === result.member.id ? { ...m, balanceInr: result.member.balanceInr } : m,
          );
          const nextTx = result.transaction
            ? [
                result.transaction,
                ...prev.recentTransactions.filter((t) => t.id !== result.transaction?.id),
              ].slice(0, 8)
            : prev.recentTransactions;
          return {
            ...prev,
            members: updatedMembers,
            recentTransactions: nextTx,
          };
        });
        setLiveMembersList((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        await loadLiveOverview(false);
        if (memberProfile?.member.id === result.member.id) {
          await loadMemberProfile(result.member.id);
        }
        return result;
      } finally {
        setToppingUpMemberId(null);
      }
    },
    [
      previewAdapter,
      loadLiveOverview,
      memberProfile?.member,
      liveOverview.members,
      liveMembersList.members,
      loadMemberProfile,
    ],
  );

  const syncMutationResult = useCallback(
    async (result: { readonly member: WalletMemberPass; readonly transaction?: WalletTopupMutationResult['transaction'] }) => {
      setMemberProfile((prev) => {
        if (!prev || prev.member.id !== result.member.id) return prev;
        const nextTransactions = result.transaction
          ? [result.transaction, ...prev.transactions.filter((t) => t.id !== result.transaction?.id)]
          : prev.transactions;
        return {
          ...prev,
          member: result.member,
          transactions: nextTransactions,
        };
      });
      setLiveOverview((prev) => {
        const updatedMembers = prev.members.map((m) =>
          m.id === result.member.id ? { ...m, balanceInr: result.member.balanceInr } : m,
        );
        const nextTx = result.transaction
          ? [
              result.transaction,
              ...prev.recentTransactions.filter((t) => t.id !== result.transaction?.id),
            ].slice(0, 8)
          : prev.recentTransactions;
        return {
          ...prev,
          members: updatedMembers,
          recentTransactions: nextTx,
        };
      });
      setLiveMembersList((prev) => ({
        ...prev,
        members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
      }));
      await loadLiveOverview(false);
      if (memberProfile?.member.id === result.member.id) {
        await loadMemberProfile(result.member.id);
      }
    },
    [loadLiveOverview, memberProfile?.member.id, loadMemberProfile],
  );

  const deductMember = useCallback(
    async (input: DeductWalletMemberInput): Promise<WalletDeductMutationResult> => {
      setDeductingMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onDeductMember) {
            throw new WalletApiError('SERVER_ERROR', 'Wallet deduction handler is unavailable.');
          }
          const result = await previewAdapter.onDeductMember(input);
          setMemberProfile((prev) =>
            prev && prev.member.id === result.member.id
              ? {
                  ...prev,
                  member: result.member,
                  transactions: result.transaction
                    ? [result.transaction, ...prev.transactions.filter((t) => t.id !== result.transaction?.id)]
                    : prev.transactions,
                }
              : prev,
          );
          return result;
        }
        const result = await deductDigitalWalletMember(input);
        await syncMutationResult(result);
        return result;
      } finally {
        setDeductingMemberId(null);
      }
    },
    [previewAdapter, syncMutationResult],
  );

  const manualDebitMember = useCallback(
    async (input: ManualDebitWalletMemberInput): Promise<WalletDeductMutationResult> => {
      setDeductingMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (previewAdapter.onManualDebitMember) {
            return await previewAdapter.onManualDebitMember(input);
          }
          if (!previewAdapter.onDeductMember) {
            throw new WalletApiError('SERVER_ERROR', 'Manual debit handler is unavailable.');
          }
          return await previewAdapter.onDeductMember({
            memberId: input.memberId,
            amountInr: input.amountInr,
            reason: 'POS_BILL',
            idempotencyKey: input.idempotencyKey,
            notes: input.notes ? `${input.reason} — ${input.notes}` : input.reason,
          });
        }
        const result = await manualDebitDigitalWalletMember(input);
        await syncMutationResult(result);
        return result;
      } finally {
        setDeductingMemberId(null);
      }
    },
    [previewAdapter, syncMutationResult],
  );

  const updateMemberProfile = useCallback(
    async (input: UpdateWalletMemberProfileInput): Promise<WalletMemberMutationResult> => {
      setUpdatingProfileMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onUpdateMemberProfile) {
            throw new WalletApiError('SERVER_ERROR', 'Member profile update handler is unavailable.');
          }
          const result = await previewAdapter.onUpdateMemberProfile(input);
          setMemberProfile((prev) =>
            prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
          );
          return result;
        }
        const result = await updateDigitalWalletMemberProfile(input);
        setMemberProfile((prev) =>
          prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
        );
        setLiveOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        await loadLiveOverview(false);
        if (memberProfile?.member.id === result.member.id) {
          await loadMemberProfile(result.member.id);
        }
        return result;
      } finally {
        setUpdatingProfileMemberId(null);
      }
    },
    [previewAdapter, loadLiveOverview, memberProfile?.member.id, loadMemberProfile],
  );

  const updateMemberStatus = useCallback(
    async (input: UpdateWalletMemberStatusInput): Promise<WalletMemberMutationResult> => {
      setUpdatingStatusMemberId(input.memberId);
      try {
        if (previewAdapter) {
          if (!previewAdapter.onUpdateMemberStatus) {
            throw new WalletApiError('SERVER_ERROR', 'Membership status update handler is unavailable.');
          }
          const result = await previewAdapter.onUpdateMemberStatus(input);
          setMemberProfile((prev) =>
            prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
          );
          return result;
        }
        const result = await updateDigitalWalletMemberStatus(input);
        setMemberProfile((prev) =>
          prev && prev.member.id === result.member.id ? { ...prev, member: result.member } : prev,
        );
        setLiveOverview((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        setLiveMembersList((prev) => ({
          ...prev,
          members: prev.members.map((m) => (m.id === result.member.id ? result.member : m)),
        }));
        await loadLiveOverview(false);
        if (memberProfile?.member.id === result.member.id) {
          await loadMemberProfile(result.member.id);
        }
        return result;
      } finally {
        setUpdatingStatusMemberId(null);
      }
    },
    [previewAdapter, loadLiveOverview, memberProfile?.member.id, loadMemberProfile],
  );

  if (previewAdapter) {
    const derivedMembers = deriveMembersListFromOverview(
      previewAdapter.data,
      previewSearch,
      previewFilterStatus,
      previewMembersLimit,
    );
    const derivedSearch = deriveMembersListFromOverview(
      previewAdapter.data,
      previewSearchQuery,
      previewSearchStatus,
      30,
    );
    const derivedExpiry = deriveExpiryQueueFromOverview(previewAdapter.data);

    return {
      overview: previewAdapter.data,
      membersList: derivedMembers,
      membersHasMore: derivedMembers.members.length < derivedMembers.totalCount,
      loadingMoreMembers: false,
      expiryQueue: derivedExpiry,
      blockedMembers: previewAdapter.data.members.filter((m) => m.status === 'BLOCKED'),
      searchResults: derivedSearch,
      searchLoading: false,
      searchError: previewAdapter.error ?? null,
      memberProfile,
      profileLoading,
      profileError,
      loading: Boolean(previewAdapter.loading),
      membersLoading: false,
      expiryLoading: false,
      refreshing,
      error: previewAdapter.error ?? null,
      errorCode: null,
      membersError: null,
      expiryError: null,
      submittingRegistration,
      reactivatingMemberId,
      updatingAvatarMemberId,
      toppingUpMemberId,
      deductingMemberId,
      updatingProfileMemberId,
      updatingStatusMemberId,
      isPreviewMode: true,
      refresh,
      loadMembers,
      loadMoreMembers,
      searchMembers,
      loadExpiryQueue,
      loadMemberProfile,
      loadMemberHistory,
      clearMemberProfile,
      lookupPhoneMatches,
      registerMember,
      reactivateMember,
      updateMemberAvatar,
      topupMember,
      deductMember,
      manualDebitMember,
      updateMemberProfile,
      updateMemberStatus,
    };
  }

  return {
    overview: liveOverview,
    membersList: liveMembersList,
    membersHasMore: liveMembersList.members.length < liveMembersList.totalCount,
    loadingMoreMembers,
    expiryQueue: liveExpiryQueue,
    blockedMembers:
      liveBlockedMembers.length > 0
        ? liveBlockedMembers
        : liveOverview.members.filter((m) => m.status === 'BLOCKED'),
    searchResults: liveSearchResults,
    searchLoading,
    searchError,
    memberProfile,
    profileLoading,
    profileError,
    loading,
    membersLoading,
    expiryLoading,
    refreshing,
    error,
    errorCode,
    membersError,
    expiryError,
    submittingRegistration,
    reactivatingMemberId,
    updatingAvatarMemberId,
    toppingUpMemberId,
    deductingMemberId,
    updatingProfileMemberId,
    updatingStatusMemberId,
    isPreviewMode: false,
    refresh,
    loadMembers,
    loadMoreMembers,
    searchMembers,
    loadExpiryQueue,
    loadMemberProfile,
    loadMemberHistory,
    clearMemberProfile,
    lookupPhoneMatches,
    registerMember,
    reactivateMember,
    updateMemberAvatar,
    topupMember,
    deductMember,
    manualDebitMember,
    updateMemberProfile,
    updateMemberStatus,
  };
}
