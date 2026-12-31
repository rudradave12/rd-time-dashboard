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
import { isSupabaseConfigured, supabase } from './supabase.ts';
import {
  mapRegistrationInputToLiveRpcPayload,
  normalizeLiveWalletTopupResult,
  normalizeWalletExpiryQueueResponse,
  normalizeWalletMemberHistoryResponse,
  normalizeWalletMemberMutationResult,
  normalizeWalletMemberProfileResponse,
  normalizeWalletMembersListResponse,
  normalizeWalletOverviewResponse,
  normalizeWalletPhoneLookupResult,
  normalizeWalletTopupMutationResult,
  validateMemberRegistrationDraft,
  validateWalletDeductDraft,
  validateWalletManualDebitDraft,
  validateWalletMemberEditDraft,
  validateWalletTopupDraft,
} from '../utils/digitalWalletModel.ts';
import {
  onWalletMembersChanged,
  notifyWalletMembersChanged,
} from '../utils/walletEvents.ts';

export { onWalletMembersChanged, notifyWalletMembersChanged };

export type WalletApiErrorCode =
  | 'NOT_CONFIGURED'
  | 'NOT_DEPLOYED'
  | 'AUTH_REQUIRED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export class WalletApiError extends Error {
  readonly code: WalletApiErrorCode;

  constructor(code: WalletApiErrorCode, message: string) {
    super(message);
    this.name = 'WalletApiError';
    this.code = code;
  }
}

function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function classifyWalletError(error: unknown, fallbackMessage: string): WalletApiError {
  if (error instanceof WalletApiError) return error;
  const errObj =
    error && typeof error === 'object' ? (error as { code?: unknown; name?: unknown; message?: unknown }) : {};
  const pgCode = String(errObj.code || '').trim();
  const message = String(errObj.message || fallbackMessage || 'Unexpected wallet service error');

  if (errObj.name === 'AbortError' || /aborted/i.test(message)) {
    return new WalletApiError('ABORTED', 'Request cancelled.');
  }

  if (pgCode === 'SUPABASE_NOT_CONFIGURED') {
    return new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing in this environment.',
    );
  }

  if (
    pgCode === 'PGRST202' ||
    pgCode === 'PGRST205' ||
    pgCode === '42883' ||
    pgCode === '42P01'
  ) {
    return new WalletApiError('NOT_DEPLOYED', message);
  }

  if (
    pgCode === '42501' ||
    /staff sign-in|firebase|anonymous|forbidden|blocked member|blocked or archived|cannot deduct/i.test(
      message,
    )
  ) {
    return new WalletApiError(
      /blocked|archived|cannot deduct/i.test(message) ? 'FORBIDDEN' : 'AUTH_REQUIRED',
      message,
    );
  }

  if (pgCode === 'P0002' || /not found/i.test(message)) {
    return new WalletApiError('NOT_FOUND', message);
  }

  if (pgCode === '23505' || /idempotency|already been used|duplicate.*reference|conflict/i.test(message)) {
    return new WalletApiError(
      'CONFLICT',
      message || 'A conflicting record already exists. Refresh and retry.',
    );
  }

  if (
    pgCode === '22023' ||
    /must be between|must be 1, 3, 6, or 12|valid mobile|valid email|invalid avatar|opening wallet|insufficient.*wallet|cannot go negative|cannot exceed|required/i.test(
      message,
    )
  ) {
    return new WalletApiError('VALIDATION_ERROR', message);
  }

  if (/failed to fetch|network|timeout|offline|load failed/i.test(message)) {
    return new WalletApiError(
      'NETWORK_ERROR',
      'Unable to reach Digital Wallet service. Check your connection and retry.',
    );
  }

  return new WalletApiError('SERVER_ERROR', message);
}

export interface FetchWalletOverviewParams {
  readonly memberLimit?: number;
  readonly txLimit?: number;
  readonly expiringDays?: number;
}

export async function fetchDigitalWalletHomeOverview(
  params: FetchWalletOverviewParams = {},
): Promise<DigitalWalletHomeOverviewResponse> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_get_wallet_home_overview', {
    p_member_limit: params.memberLimit ?? 8,
    p_transaction_limit: params.txLimit ?? 8,
    p_expiring_days: params.expiringDays ?? 7,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not load Digital Wallet overview.');
  }

  return normalizeWalletOverviewResponse(data);
}

export interface FetchWalletMembersParams {
  readonly search?: string;
  readonly status?: WalletMemberFilterStatus;
  readonly limit?: number;
  readonly offset?: number;
  readonly signal?: AbortSignal;
}

export async function listDigitalWalletMembers(
  params: FetchWalletMembersParams = {},
): Promise<WalletMembersListResponse> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const query = supabase.rpc('rd_list_wallet_members', {
    p_search: params.search?.trim() || '',
    p_status: params.status ?? 'ALL',
    p_limit: params.limit ?? 24,
    p_offset: params.offset ?? 0,
  });

  if (params.signal && typeof (query as unknown as { abortSignal?: unknown }).abortSignal === 'function') {
    (query as unknown as { abortSignal: (s: AbortSignal) => void }).abortSignal(params.signal);
  }

  const { data, error } = await query;

  if (error) {
    throw classifyWalletError(error, 'Could not load registered Digital Wallet members.');
  }

  return normalizeWalletMembersListResponse(data);
}

export async function searchDigitalWalletMembers(
  params: FetchWalletMembersParams = {},
): Promise<WalletMembersListResponse> {
  const statusFilter = params.status ?? 'ALL';
  if (statusFilter !== 'ALL') {
    return listDigitalWalletMembers(params);
  }

  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const query = supabase.rpc('rd_search_wallet_members', {
    p_query: params.search?.trim() || '',
    p_limit: params.limit ?? 20,
    p_offset: params.offset ?? 0,
  });

  if (params.signal && typeof (query as unknown as { abortSignal?: unknown }).abortSignal === 'function') {
    (query as unknown as { abortSignal: (s: AbortSignal) => void }).abortSignal(params.signal);
  }

  const { data, error } = await query;

  if (error) {
    throw classifyWalletError(error, 'Could not search registered Digital Wallet members.');
  }

  return normalizeWalletMembersListResponse(data);
}

export const fetchDigitalWalletMembers = listDigitalWalletMembers;

export async function fetchDigitalWalletMemberHistory(
  memberIdOrCode: string,
  params: {
    readonly limit?: number;
    readonly offset?: number;
    readonly type?: string | null;
    readonly dateRange?: string | null;
  } = {},
): Promise<WalletMemberHistoryResponse> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const hasExtraFilters = params.type !== undefined || params.dateRange !== undefined;
  const baseRpcArgs = {
    p_member_id: memberIdOrCode.trim(),
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  };

  let { data, error } = await supabase.rpc(
    'rd_get_wallet_member_history',
    hasExtraFilters
      ? {
          ...baseRpcArgs,
          p_type: params.type ?? null,
          p_date_range: params.dateRange ?? null,
        }
      : baseRpcArgs,
  );

  if (
    error
    && hasExtraFilters
    && (error.code === 'PGRST202' || String(error.message || '').toLowerCase().includes('rd_get_wallet_member_history'))
  ) {
    const fallback = await supabase.rpc('rd_get_wallet_member_history', baseRpcArgs);
    data = fallback.data;
    error = fallback.error;
  }

  if (error) {
    throw classifyWalletError(error, 'Could not load member activity history.');
  }

  return normalizeWalletMemberHistoryResponse(data);
}

export interface FetchWalletExpiryQueueParams {
  readonly limit?: number;
  readonly offset?: number;
}

export async function fetchDigitalWalletExpiryQueue(
  params: FetchWalletExpiryQueueParams = {},
): Promise<WalletExpiryQueueResponse> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_get_wallet_expiry_queue', {
    p_limit: params.limit ?? 100,
    p_offset: params.offset ?? 0,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not load Digital Wallet expiry queue.');
  }

  return normalizeWalletExpiryQueueResponse(data);
}

export async function fetchDigitalWalletMemberProfile(
  memberIdOrCode: string,
): Promise<WalletMemberProfileResponse> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_get_wallet_member_profile', {
    p_member_id: memberIdOrCode.trim(),
  });

  if (error) {
    throw classifyWalletError(error, 'Could not load member profile.');
  }

  return normalizeWalletMemberProfileResponse(data);
}

export async function lookupWalletPhoneMatches(
  phone: string,
): Promise<WalletPhoneLookupResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_lookup_wallet_phone_matches', {
    p_phone: phone.trim(),
  });

  if (error) {
    throw classifyWalletError(error, 'Could not check existing phone records.');
  }

  return normalizeWalletPhoneLookupResult(data);
}

export async function registerDigitalWalletMember(
  input: RegisterWalletMemberInput,
): Promise<WalletMemberMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const validation = validateMemberRegistrationDraft({
    ...input,
    openingBalanceInr: input.openingBalanceInr ?? 0,
  });
  if (!validation.valid) {
    throw new WalletApiError('VALIDATION_ERROR', validation.firstError || 'Invalid member details.');
  }

  const { sanitized } = validation;
  const idempotencyKey = sanitized.idempotencyKey || generateIdempotencyKey('reg');
  const livePayload = mapRegistrationInputToLiveRpcPayload(sanitized);

  const { data, error } = await supabase.rpc('rd_register_wallet_member', {
    p_payload: livePayload,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not register member pass.');
  }

  const result = normalizeWalletMemberMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export interface RecordDigitalWalletTopUpInput extends TopupWalletMemberInput {
  readonly memberSnapshot?: WalletMemberPass | null;
}

/**
 * Records a staff-confirmed manual wallet top-up via the live atomic RPC:
 * public.rd_wallet_record_topup(
 *   p_member_uuid,
 *   p_amount_inr,
 *   p_payment_method,      -- 'CASH' | 'UPI'
 *   p_payment_reference,   -- optional; saved only when a real reference is provided
 *   p_idempotency_key,
 *   p_notes
 * )
 */
export async function recordDigitalWalletTopUp(
  input: RecordDigitalWalletTopUpInput,
): Promise<WalletTopupMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const validation = validateWalletTopupDraft(input, {
    allowSplit: false,
    requireUpiReference: false,
  });
  if (!validation.valid) {
    throw new WalletApiError('VALIDATION_ERROR', validation.firstError || 'Invalid top-up details.');
  }

  const { sanitized } = validation;
  const idempotencyKey = sanitized.idempotencyKey?.trim() || generateIdempotencyKey('topup');
  const paymentReference = sanitized.paymentReference?.trim() || null;

  const { data, error } = await supabase.rpc('rd_wallet_record_topup', {
    p_member_uuid: sanitized.memberId,
    p_amount_inr: sanitized.amountInr,
    p_payment_method: sanitized.paymentMethod,
    p_payment_reference: paymentReference,
    p_idempotency_key: idempotencyKey,
    p_notes: sanitized.notes ?? null,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not record wallet top-up.');
  }

  const result = normalizeLiveWalletTopupResult(data, input.memberSnapshot ?? null);
  notifyWalletMembersChanged();
  return result;
}

export async function topupDigitalWalletMember(
  input: TopupWalletMemberInput,
): Promise<WalletTopupMutationResult> {
  return recordDigitalWalletTopUp(input);
}

export async function deductDigitalWalletMember(
  input: DeductWalletMemberInput,
): Promise<WalletDeductMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const validation = validateWalletDeductDraft(input);
  if (!validation.valid) {
    throw new WalletApiError('VALIDATION_ERROR', validation.firstError || 'Invalid deduction amount.');
  }

  const { sanitized } = validation;
  const idempotencyKey = sanitized.idempotencyKey || generateIdempotencyKey('deduct');

  const { data, error } = await supabase.rpc('rd_deduct_wallet_member', {
    p_member_id: sanitized.memberId,
    p_amount_inr: sanitized.amountInr,
    p_reason: sanitized.reason,
    p_bill_total_inr: sanitized.billTotalInr ?? null,
    p_idempotency_key: idempotencyKey,
    p_notes: sanitized.notes ?? null,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not deduct amount from member wallet.');
  }

  const result = normalizeWalletTopupMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

/**
 * Records a standalone counter manual debit via canonical `public.rd_wallet_manual_debit`
 * (`transaction_type = 'MANUAL_ADJUSTMENT'`, `direction = 'DEBIT'`, `payment_method = 'ADJUSTMENT'`).
 * Never creates synthetic POS, session, or food bills.
 */
export async function manualDebitDigitalWalletMember(
  input: ManualDebitWalletMemberInput,
): Promise<WalletDeductMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const validation = validateWalletManualDebitDraft(input);
  if (!validation.valid) {
    throw new WalletApiError('VALIDATION_ERROR', validation.firstError || 'Invalid manual debit details.');
  }

  const { sanitized } = validation;
  const idempotencyKey = sanitized.idempotencyKey?.trim() || generateIdempotencyKey('md');

  const { data, error } = await supabase.rpc('rd_wallet_manual_debit', {
    p_member_id: sanitized.memberId,
    p_amount_inr: sanitized.amountInr,
    p_reason: sanitized.reason,
    p_idempotency_key: idempotencyKey,
    p_notes: sanitized.notes ?? null,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not complete manual wallet deduction.');
  }

  const result = normalizeWalletTopupMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export async function updateDigitalWalletMemberProfile(
  input: UpdateWalletMemberProfileInput,
): Promise<WalletMemberMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const validation = validateWalletMemberEditDraft(input);
  if (!validation.valid) {
    throw new WalletApiError('VALIDATION_ERROR', validation.firstError || 'Invalid member details.');
  }

  const { sanitized } = validation;
  const { data, error } = await supabase.rpc('rd_update_wallet_member_profile', {
    p_member_id: sanitized.memberId,
    p_payload: {
      fullName: sanitized.fullName,
      phone: sanitized.phone,
      email: sanitized.email ?? null,
      gamerUsername: sanitized.gamerUsername ?? null,
      avatarUrl: sanitized.avatarUrl ?? null,
    },
  });

  if (error) {
    throw classifyWalletError(error, 'Could not update member profile.');
  }

  const result = normalizeWalletMemberMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export async function updateDigitalWalletMemberStatus(
  input: UpdateWalletMemberStatusInput,
): Promise<WalletMemberMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_update_wallet_member_status', {
    p_member_id: input.memberId.trim(),
    p_action: input.action,
    p_reason: input.reason ?? null,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not update membership status.');
  }

  const result = normalizeWalletMemberMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export async function updateDigitalWalletMemberAvatar(
  input: UpdateWalletMemberAvatarInput,
): Promise<WalletMemberMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const { data, error } = await supabase.rpc('rd_update_wallet_member_avatar', {
    p_member_id: input.memberId,
    p_avatar_url: input.avatarUrl,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not update member avatar.');
  }

  const result = normalizeWalletMemberMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export async function reactivateDigitalWalletMember(
  input: ReactivateWalletMemberInput,
): Promise<WalletMemberMutationResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const idempotencyKey = input.idempotencyKey || generateIdempotencyKey('react');

  const { data, error } = await supabase.rpc('rd_reactivate_wallet_member', {
    p_member_id: input.memberId,
    p_validity_months: input.validityMonths,
    p_idempotency_key: idempotencyKey,
    p_reason: input.reason ?? 'Staff membership reactivation',
  });

  if (error) {
    throw classifyWalletError(error, 'Could not reactivate membership.');
  }

  const result = normalizeWalletMemberMutationResult(data);
  notifyWalletMembersChanged();
  return result;
}

export type WalletLinkedRecordType = 'SESSION' | 'BOOKING' | 'POS_BILL';

export interface WalletRecordLinkResult {
  readonly ok: boolean;
  readonly recordType: WalletLinkedRecordType;
  readonly recordId: string;
  readonly memberId: string;
  readonly memberCode: string;
}

export async function linkRecordWalletMember(input: {
  readonly recordType: WalletLinkedRecordType;
  readonly recordId: string;
  readonly memberId: string;
}): Promise<WalletRecordLinkResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const recordId = input.recordId.trim();
  const memberId = input.memberId.trim();
  if (!recordId || !memberId) {
    throw new WalletApiError('VALIDATION_ERROR', 'Record ID and Member ID are required.');
  }

  const { data, error } = await supabase.rpc('rd_link_record_wallet_member', {
    p_record_type: input.recordType,
    p_record_id: recordId,
    p_member_id: memberId,
  });

  if (error) {
    throw classifyWalletError(error, 'Could not link Digital Wallet member to this record.');
  }

  const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const linkedMember = rec.member && typeof rec.member === 'object' ? (rec.member as Record<string, unknown>) : {};
  const resolvedMemberId =
    typeof rec.memberId === 'string' && rec.memberId
      ? rec.memberId
      : typeof linkedMember.id === 'string' && linkedMember.id
        ? linkedMember.id
        : memberId;
  const resolvedMemberCode =
    typeof rec.memberCode === 'string' && rec.memberCode
      ? rec.memberCode
      : typeof linkedMember.memberId === 'string'
        ? linkedMember.memberId
        : '';
  notifyWalletMembersChanged({ memberId: resolvedMemberId, reason: 'RECORD_LINKED' });
  return {
    ok: rec.ok !== false,
    recordType: input.recordType,
    recordId: typeof rec.recordId === 'string' && rec.recordId ? rec.recordId : recordId,
    memberId: resolvedMemberId,
    memberCode: resolvedMemberCode,
  };
}

export async function resolveMemberLinkConflict(input: {
  readonly recordType: WalletLinkedRecordType;
  readonly recordId: string;
  readonly targetMemberId: string;
  readonly reason: string;
}): Promise<WalletRecordLinkResult> {
  if (!isSupabaseConfigured()) {
    throw new WalletApiError(
      'NOT_CONFIGURED',
      'Supabase cloud configuration is missing. Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.',
    );
  }
  const recordId = input.recordId.trim();
  const targetMemberId = input.targetMemberId.trim();
  const reason = input.reason.trim();
  if (!recordId || !targetMemberId || reason.length < 3) {
    throw new WalletApiError('VALIDATION_ERROR', 'Record ID, target member, and resolution reason (min 3 chars) are required.');
  }
  const { data, error } = await supabase.rpc('rd_resolve_member_link_conflict', {
    p_record_type: input.recordType,
    p_record_id: recordId,
    p_target_member_id: targetMemberId,
    p_reason: reason,
  });
  if (error) {
    throw classifyWalletError(error, 'Could not resolve member link conflict.');
  }
  const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const member = rec.member && typeof rec.member === 'object' ? (rec.member as Record<string, unknown>) : {};
  const resolvedId = typeof member.id === 'string' ? member.id : targetMemberId;
  const resolvedCode = typeof member.memberId === 'string' ? member.memberId : '';
  notifyWalletMembersChanged({ memberId: resolvedId, reason: 'LINK_CONFLICT_RESOLVED' });
  return {
    ok: rec.ok !== false,
    recordType: input.recordType,
    recordId: typeof rec.recordId === 'string' && rec.recordId ? rec.recordId : recordId,
    memberId: resolvedId,
    memberCode: resolvedCode,
  };
}

