import type {
  BookingConflictRecord,
  BookingFoodMenuItem,
  BookingFoodSelection,
  BookingPaymentStatus,
  BookingRecord,
  ConflictEntity,
  CreateBookingDTO,
  CreateSessionDTO,
  DashboardSummary,
  DisplayProfile,
  GameSession,
  HealthCheckResponse,
  HistoryFilterParams,
  HistoryGroupItem,
  HistoryRecord,
  HistorySummary,
  PaginatedHistoryResponse,
  PhysicalStationInfo,
  PricingRule,
  RecentActivityItem,
  SessionBill,
  SessionPendingFoodBill,
  SetupTypeOption,
  TimelineItem,
  TransferSessionGroupDTO,
  TransferSessionGroupResult,
  UpdateBookingDTO,
  UpdateDisplayProfileDTO,
} from '@rd-dashboard/shared';
import { SOCKET_EVENTS } from '@rd-dashboard/shared';
import { getFirebaseIdToken } from './firebase.ts';
import {
  cacheDisplayProfile,
  cacheRecords,
  enqueueOfflineMutation,
  getOfflineMetadata,
  readDisplayProfile,
  readOfflineMutations,
  readQueuedMutations,
  readRecords,
  removeOfflineMutation,
  setOfflineMetadata,
  updateOfflineMutation,
  upsertHistoryRecords,
  type OfflineMutation,
} from './offlineStore.ts';
import { isSupabaseConfigured, supabase } from './supabase.ts';
import { linkRecordWalletMember } from './walletApi.ts';
import { notifyWalletMembersChanged } from '../utils/walletEvents.ts';
import { isSessionActiveInOperatingDay } from '../utils/sessionTiming.ts';
import { evaluateMultiSetupTransferOptions } from '../utils/transferEligibility.ts';
import {
  applyPureSessionGroupTransfer,
  validateTransferSplitPlan,
} from '../utils/transferSplitEngine.ts';
import {
  MAX_HISTORY_CHILD_BATCH_SIZE,
  chunkIds,
  filterHistoryRecords,
  paginateHistoryGroups,
  resolveHistoryDateWindowIst,
  type HistoryBundleResult,
} from '../utils/historyData.ts';
import {
  fetchPendingFoodBillsBySessionIds,
  fetchSessionBillsBySessionIds,
  fetchUnbilledFoodSessionIds,
  normalizeSessionBill,
  normalizeSessionBillingDraft,
  normalizeSessionFoodOrder,
  normalizeSessionPendingFoodBill,
} from './sessionBillingApi.ts';
import {
  getOperatingBusinessDateStr,
  isShopClosed,
  validateBookingDurationMinutes,
  validateRegularDurationMinutes,
} from '../utils/timeFormat.ts';
import {
  checkExtensionAvailability,
  checkSlotAvailability,
  getUpcomingBookingGapConstraint,
} from '../utils/availabilityEngine.ts';
import {
  normalizeBookingFoodSelections,
  parseAndValidateBookingAmountInput,
  validateBookingFoodSelections,
} from '../utils/bookingEnhancements.ts';
import { subscribeFoodCatalogChanged } from '../utils/foodCatalogEvents.ts';
import { cryptoRandomHex, cryptoRandomUuid } from '../utils/cryptoRandom.ts';

type JsonRecord = Record<string, unknown>;

interface StaffSnapshot {
  serverTime: string;
  sessions: GameSession[];
  bookings: BookingRecord[];
  stations: PhysicalStationInfo[];
  displayProfile: DisplayProfile;
}

interface OperationResult {
  ok: boolean;
  queued?: boolean;
  session?: GameSession;
  updatedSessions?: GameSession[];
  createdSessions?: GameSession[];
  scenario?: string;
  transferIds?: string[];
  booking?: BookingRecord;
  bookings?: BookingRecord[];
  displayProfile?: DisplayProfile;
  conflictData?: unknown;
  message?: string;
}

export interface DashboardAccessStatus {
  required: boolean;
  authenticated: boolean;
  provider: 'firebase-email-password' | 'legacy-password' | 'none';
}

export interface HealthCheckResult {
  data: HealthCheckResponse | null;
  latencyMs: number;
  error: string | null;
}

export class CloudOperationError extends Error {
  readonly isConflict: boolean;
  readonly conflictData?: unknown;
  readonly queued: boolean;

  constructor(message: string, options: { conflict?: boolean; conflictData?: unknown; queued?: boolean } = {}) {
    super(message);
    this.name = 'CloudOperationError';
    this.isConflict = Boolean(options.conflict);
    this.conflictData = options.conflictData;
    this.queued = Boolean(options.queued);
  }
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}

function asRecords(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function nullableString(value: unknown): string | null {
  const string = stringValue(value).trim();
  return string || null;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function numberValue(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function booleanValue(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : fallback;
}

function identifier(): string {
  return cryptoRandomUuid();
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isNetworkError(error: unknown): boolean {
  if (isBrowserOffline()) return true;
  const message = error instanceof Error ? error.message : String(error || '');
  return /network|failed to fetch|fetch failed|load failed|timeout|connection/i.test(message);
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) return stringValue((error as JsonRecord).message, fallback);
  return fallback;
}

function parseSessionStatus(value: unknown): GameSession['status'] {
  const status = stringValue(value, 'active');
  return ['active', 'paused', 'ending_soon', 'time_up', 'completed', 'cancelled'].includes(status)
    ? status as GameSession['status']
    : 'active';
}

function parseBookingStatus(value: unknown): BookingRecord['status'] {
  const status = stringValue(value, 'SCHEDULED');
  return ['SCHEDULED', 'READY', 'ACTIVE', 'COMPLETED', 'CANCELLED'].includes(status)
    ? status as BookingRecord['status']
    : 'SCHEDULED';
}

function parseCategory(value: unknown): PhysicalStationInfo['category'] {
  const category = stringValue(value, 'pc');
  return ['32_ps4', '50_ps5', '50_ps4', '65_ps5', 'pc'].includes(category)
    ? category as PhysicalStationInfo['category']
    : 'pc';
}

function mapStation(raw: JsonRecord): PhysicalStationInfo {
  const id = stringValue(raw.id);
  const setupTypeId = stringValue(raw.setupTypeId ?? raw.setup_type_id);
  const isFiftyPs4Unit = id === '32-ps4-d';
  return {
    id,
    setupTypeId: isFiftyPs4Unit ? 'tv50_ps4' : setupTypeId,
    name: isFiftyPs4Unit ? '50 C PS4' : stringValue(raw.name),
    label: stringValue(raw.label),
    type: isFiftyPs4Unit ? '50" TV • PS4' : stringValue(raw.type),
    category: isFiftyPs4Unit ? '50_ps4' : parseCategory(raw.category),
    tier: nullableString(raw.tier) as PhysicalStationInfo['tier'],
    status: ['available', 'active', 'maintenance'].includes(stringValue(raw.status))
      ? stringValue(raw.status) as PhysicalStationInfo['status']
      : 'available',
    // Kept only for backwards-compatible component typing. Cloud storage and
    // the new UI never use a price or billing value.
    hourlyRate: 0,
    setupTitle: isFiftyPs4Unit ? '50" TV • PS4' : stringValue(raw.setupTitle ?? raw.setup_title),
    displaySize: isFiftyPs4Unit ? '50"' : stringValue(raw.displaySize ?? raw.display_size),
    platform: isFiftyPs4Unit ? 'PS4' : stringValue(raw.platform),
    allowedPlayerCounts: asArray(raw.allowedPlayerCounts ?? raw.allowed_player_counts)
      .map((count: unknown) => numberValue(count))
      .filter((count: number) => count > 0),
  };
}

function mapExtension(raw: JsonRecord): GameSession['extensions'][number] {
  return {
    id: stringValue(raw.id),
    sessionId: stringValue(raw.sessionId ?? raw.session_id),
    addedMinutes: numberValue(raw.addedMinutes ?? raw.added_minutes),
    createdAt: stringValue(raw.createdAt ?? raw.created_at),
  };
}

function mapPlayerChange(raw: JsonRecord): GameSession['playerChanges'][number] {
  return {
    id: stringValue(raw.id),
    sessionId: stringValue(raw.sessionId ?? raw.session_id),
    delta: numberValue(raw.delta),
    newPlayerCount: numberValue(raw.newPlayerCount ?? raw.new_player_count),
    timestamp: stringValue(raw.timestamp ?? raw.changedAt ?? raw.changed_at),
    createdAt: stringValue(raw.createdAt ?? raw.created_at),
  };
}

function mapPause(raw: JsonRecord): GameSession['pauseIntervals'][number] {
  return {
    id: stringValue(raw.id),
    sessionId: stringValue(raw.sessionId ?? raw.session_id),
    pausedAt: stringValue(raw.pausedAt ?? raw.paused_at),
    resumedAt: nullableString(raw.resumedAt ?? raw.resumed_at),
    durationSeconds: numberValue(raw.durationSeconds ?? raw.duration_seconds),
    createdAt: stringValue(raw.createdAt ?? raw.created_at),
  };
}

function mapTransfer(raw: JsonRecord): NonNullable<GameSession['transfers']>[number] {
  const rawSlots = raw.transferredPlayerSlots ?? raw.transferred_player_slots;
  const slots = Array.isArray(rawSlots)
    ? rawSlots.map((slot) => stringValue(slot)).filter(Boolean)
    : undefined;
  return {
    id: stringValue(raw.id),
    sessionId: stringValue(raw.sessionId ?? raw.session_id),
    sourceSessionId: nullableString(raw.sourceSessionId ?? raw.source_session_id),
    targetSessionId: nullableString(raw.targetSessionId ?? raw.target_session_id),
    fromStationId: stringValue(raw.fromStationId ?? raw.from_station_id),
    fromStationName: stringValue(raw.fromStationName ?? raw.from_station_name),
    toStationId: stringValue(raw.toStationId ?? raw.to_station_id),
    toStationName: stringValue(raw.toStationName ?? raw.to_station_name),
    transferredPlayerCount: nullableNumber(raw.transferredPlayerCount ?? raw.transferred_player_count) ?? undefined,
    transferredPlayerSlots: slots,
    segmentElapsedSeconds: nullableNumber(raw.segmentElapsedSeconds ?? raw.segment_elapsed_seconds) ?? undefined,
    previousVersion: nullableNumber(raw.previousVersion ?? raw.previous_version),
    newVersion: nullableNumber(raw.newVersion ?? raw.new_version),
    actorUid: nullableString(raw.actorUid ?? raw.actor_uid),
    reason: stringValue(raw.reason, 'Staff Adjustment'),
    markSourceOutOfService: booleanValue(raw.markSourceOutOfService ?? raw.mark_source_out_of_service),
    transferredAt: stringValue(raw.transferredAt ?? raw.transferred_at ?? raw.createdAt ?? raw.created_at),
    createdAt: stringValue(raw.createdAt ?? raw.created_at ?? raw.transferredAt ?? raw.transferred_at),
  };
}

function mapSession(raw: JsonRecord, station?: PhysicalStationInfo): GameSession {
  const stationId = stringValue(raw.stationId ?? raw.station_id);
  const publicDisplayId = `public-${stationId || 'station'}-${stringValue(raw.actualStartTime ?? raw.actual_start_time ?? raw.startTime ?? raw.start_time, 'live')}`;
  const sourceStation = station || {
    id: stationId,
    name: stringValue(raw.stationName ?? raw.station_name),
    label: stringValue(raw.stationLabel ?? raw.station_label),
  };
  const rawAssignedSlots = raw.assignedPlayerSlots ?? raw.assigned_player_slots;
  const assignedPlayerSlots = Array.isArray(rawAssignedSlots)
    ? rawAssignedSlots.map((slot) => stringValue(slot)).filter(Boolean)
    : undefined;
  return {
    // Anonymous display responses intentionally omit internal session IDs.
    // Derive a stable, presentation-only key from visible session fields.
    id: stringValue(raw.id, publicDisplayId),
    stationId,
    stationName: stringValue(raw.stationName ?? raw.station_name, sourceStation.name),
    stationLabel: stringValue(raw.stationLabel ?? raw.station_label, sourceStation.label),
    setupTypeId: stringValue(raw.setupTypeId ?? raw.setup_type_id),
    setupTitle: stringValue(raw.setupTitle ?? raw.setup_title),
    platform: stringValue(raw.platform),
    playerCount: numberValue(raw.playerCount ?? raw.player_count, 1),
    initialPlayerCount: numberValue(raw.initialPlayerCount ?? raw.initial_player_count ?? raw.playerCount ?? raw.player_count, 1),
    assignedPlayerSlots: assignedPlayerSlots?.length ? assignedPlayerSlots : undefined,
    originSessionId: nullableString(raw.originSessionId ?? raw.origin_session_id),
    parentSessionId: nullableString(raw.parentSessionId ?? raw.parent_session_id),
    segmentStartTime: nullableString(raw.segmentStartTime ?? raw.segment_start_time),
    segmentPauseSeconds: nullableNumber(raw.segmentPauseSeconds ?? raw.segment_pause_seconds) ?? undefined,
    actualStartTime: stringValue(raw.actualStartTime ?? raw.actual_start_time ?? raw.startTime ?? raw.start_time),
    startTime: stringValue(raw.startTime ?? raw.start_time ?? raw.actualStartTime ?? raw.actual_start_time),
    endTime: stringValue(raw.endTime ?? raw.end_time),
    plannedDurationMinutes: numberValue(raw.plannedDurationMinutes ?? raw.planned_duration_minutes ?? raw.durationMinutes ?? raw.duration_minutes),
    durationMinutes: numberValue(raw.durationMinutes ?? raw.duration_minutes ?? raw.plannedDurationMinutes ?? raw.planned_duration_minutes),
    mode: stringValue(raw.mode, 'FIXED') === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED',
    currentEndTime: stringValue(raw.currentEndTime ?? raw.current_end_time),
    finalEndTime: nullableString(raw.finalEndTime ?? raw.final_end_time),
    isPaused: booleanValue(raw.isPaused ?? raw.is_paused),
    currentPauseStart: nullableString(raw.currentPauseStart ?? raw.current_pause_start),
    totalPauseSeconds: numberValue(raw.totalPauseSeconds ?? raw.total_pause_seconds),
    status: parseSessionStatus(raw.status),
    customerName: stringValue(raw.customerName ?? raw.customer_name, 'Customer'),
    customerPhone: nullableString(raw.customerPhone ?? raw.customer_phone) || undefined,
    memberId: nullableString(raw.memberId ?? raw.member_id),
    memberCode: nullableString(raw.memberCode ?? raw.member_code),
    startMethod: stringValue(raw.startMethod ?? raw.start_method, 'MANUAL') === 'AUTO' ? 'AUTO' : 'MANUAL',
    // The public TV payload carries only a boolean advance-session marker,
    // never an internal booking ID. Preserve the existing card treatment in
    // memory without making that identifier public.
    bookingId: nullableString(raw.bookingId ?? raw.booking_id) || (booleanValue(raw.isAdvanceBooking) ? 'public-advance-session' : null),
    groupId: nullableString(raw.groupId ?? raw.group_id),
    tokenNumber: nullableNumber(raw.tokenNumber ?? raw.token_number) ?? undefined,
    tokenDisplay: nullableString(raw.tokenDisplay ?? raw.token_display) ?? undefined,
    businessDate: nullableString(raw.businessDate ?? raw.business_date) ?? undefined,
    version: nullableNumber(raw.version) ?? undefined,
    extensions: asRecords(raw.extensions).map(mapExtension),
    playerChanges: asRecords(raw.playerChanges ?? raw.player_changes).map(mapPlayerChange),
    pauseIntervals: asRecords(raw.pauseIntervals ?? raw.pause_intervals).map(mapPause),
    transfers: Array.isArray(raw.transfers)
      ? asRecords(raw.transfers).map(mapTransfer)
      : undefined,
    foodOrders: Array.isArray(raw.foodOrders ?? raw.food_orders)
      ? asRecords(raw.foodOrders ?? raw.food_orders).map(normalizeSessionFoodOrder)
      : undefined,
    billingDraft: raw.billingDraft !== undefined || raw.billing_draft !== undefined
      ? normalizeSessionBillingDraft(asRecord(raw.billingDraft ?? raw.billing_draft))
      : undefined,
    sessionBill: raw.sessionBill !== undefined || raw.session_bill !== undefined
      ? normalizeSessionBill(asRecord(raw.sessionBill ?? raw.session_bill))
      : undefined,
    pendingFoodBill: raw.pendingFoodBill !== undefined || raw.pending_food_bill !== undefined
      ? normalizeSessionPendingFoodBill(asRecord(raw.pendingFoodBill ?? raw.pending_food_bill))
      : undefined,
    hasUnbilledFood: booleanValue(raw.hasUnbilledFood ?? raw.has_unbilled_food),
    createdAt: stringValue(raw.createdAt ?? raw.created_at ?? raw.actualStartTime ?? raw.actual_start_time),
    updatedAt: stringValue(raw.updatedAt ?? raw.updated_at ?? raw.actualStartTime ?? raw.actual_start_time),
  };
}

function mapBooking(raw: JsonRecord, station?: PhysicalStationInfo): BookingRecord {
  const stationId = stringValue(raw.stationId ?? raw.station_id);
  const sourceStation = station || {
    id: stationId,
    name: stringValue(raw.stationName ?? raw.station_name),
    label: stringValue(raw.stationLabel ?? raw.station_label),
  };
  return {
    id: stringValue(raw.id),
    groupId: nullableString(raw.groupId ?? raw.group_id),
    groupName: nullableString(raw.groupName ?? raw.group_name),
    stationId,
    stationName: stringValue(raw.stationName ?? raw.station_name, sourceStation.name),
    stationLabel: stringValue(raw.stationLabel ?? raw.station_label, sourceStation.label),
    setupTypeId: stringValue(raw.setupTypeId ?? raw.setup_type_id),
    setupTitle: stringValue(raw.setupTitle ?? raw.setup_title),
    platform: stringValue(raw.platform),
    playerCount: numberValue(raw.playerCount ?? raw.player_count, 1),
    customerName: stringValue(raw.customerName ?? raw.customer_name, 'Customer').trim() || 'Customer',
    customerPhone: nullableString(raw.customerPhone ?? raw.customer_phone) || undefined,
    memberId: nullableString(raw.memberId ?? raw.member_id),
    memberCode: nullableString(raw.memberCode ?? raw.member_code),
    scheduledDate: stringValue(raw.scheduledDate ?? raw.scheduled_date ?? raw.scheduledStartTime ?? raw.scheduled_start_time).slice(0, 10),
    scheduledStartTime: stringValue(raw.scheduledStartTime ?? raw.scheduled_start_time),
    scheduledEndTime: stringValue(raw.scheduledEndTime ?? raw.scheduled_end_time),
    durationMinutes: numberValue(raw.durationMinutes ?? raw.duration_minutes),
    status: parseBookingStatus(raw.status),
    mode: stringValue(raw.mode, 'FIXED') === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED',
    actualStartTime: nullableString(raw.actualStartTime ?? raw.actual_start_time),
    startMethod: stringValue(raw.startMethod ?? raw.start_method, 'MANUAL') === 'AUTO' ? 'AUTO' : 'MANUAL',
    sessionId: nullableString(raw.sessionId ?? raw.session_id),
    tokenNumber: nullableNumber(raw.tokenNumber ?? raw.token_number) ?? undefined,
    tokenDisplay: nullableString(raw.tokenDisplay ?? raw.token_display) ?? undefined,
    businessDate: nullableString(raw.businessDate ?? raw.business_date) ?? undefined,
    foodItems: normalizeBookingFoodSelections(raw.foodItems ?? raw.food_items),
    paymentStatus: stringValue(raw.paymentStatus ?? raw.payment_status, 'UNPAID').toUpperCase() === 'PAID'
      ? 'PAID'
      : 'UNPAID',
    paidAmountInr: nullableNumber(raw.paidAmountInr ?? raw.paid_amount_inr),
    cancelledAt: nullableString(raw.cancelledAt ?? raw.cancelled_at),
    cancellationReason: nullableString(raw.cancellationReason ?? raw.cancellation_reason),
    advanceRefundStatus: (nullableString(raw.advanceRefundStatus ?? raw.advance_refund_status) as BookingRecord['advanceRefundStatus']) ?? null,
    refundedCashInr: numberValue(raw.refundedCashInr ?? raw.refunded_cash_inr, 0),
    refundedUpiInr: numberValue(raw.refundedUpiInr ?? raw.refunded_upi_inr, 0),
    refundedAtIso: nullableString(raw.refundedAtIso ?? raw.refunded_at),
    refundedBy: nullableString(raw.refundedBy ?? raw.refunded_by),
    refundReferenceNote: nullableString(raw.refundReferenceNote ?? raw.refund_reference_note),
    createdAt: stringValue(raw.createdAt ?? raw.created_at ?? raw.scheduledStartTime ?? raw.scheduled_start_time),
    updatedAt: stringValue(raw.updatedAt ?? raw.updated_at ?? raw.scheduledStartTime ?? raw.scheduled_start_time),
  };
}

function mapDisplayProfile(raw: JsonRecord): DisplayProfile {
  const rawLayoutMode = stringValue(raw.layoutMode ?? raw.layout_mode);
  return {
    id: stringValue(raw.id, 'default'),
    name: stringValue(raw.name, 'Main Reception Display'),
    selectedStationIds: asArray(raw.selectedStationIds ?? raw.selected_station_ids)
      .map((id: unknown) => stringValue(id))
      .filter(Boolean),
    // The public display intentionally has no future-booking strip. Staff can
    // still keep this setting for backwards-compatible configuration records.
    showUpcoming: booleanValue(raw.showUpcoming ?? raw.show_upcoming),
    // `compact` is a legacy persisted value. It is deliberately presented as
    // the new premium Spotlight mode without requiring an unsafe data rewrite
    // on a live display profile.
    layoutMode: rawLayoutMode === 'compact'
      ? 'spotlight'
      : ['board', 'spotlight', 'focus', 'smart'].includes(rawLayoutMode)
        ? rawLayoutMode as DisplayProfile['layoutMode']
        : 'board',
    updatedAt: stringValue(raw.updatedAt ?? raw.updated_at),
  };
}

function snapshotFromRaw(raw: JsonRecord): StaffSnapshot {
  return {
    serverTime: stringValue(raw.serverTime ?? raw.server_time, new Date().toISOString()),
    sessions: asRecords(raw.sessions).map((session) => mapSession(session)),
    bookings: asRecords(raw.bookings).map((booking) => mapBooking(booking)),
    stations: asRecords(raw.stations).map(mapStation),
    displayProfile: mapDisplayProfile(asRecord(raw.displayProfile ?? raw.display_profile)),
  };
}

async function saveSnapshot(snapshot: StaffSnapshot): Promise<void> {
  await Promise.all([
    cacheRecords('sessions', snapshot.sessions as unknown as JsonRecord[]),
    cacheRecords('bookings', snapshot.bookings as unknown as JsonRecord[]),
    cacheRecords('setups', snapshot.stations as unknown as JsonRecord[]),
    cacheDisplayProfile(snapshot.displayProfile as unknown as JsonRecord),
    setOfflineMetadata('staff-snapshot-at', snapshot.serverTime),
  ]);
}

async function cachedSnapshot(): Promise<StaffSnapshot | null> {
  const [rawSessions, rawBookings, rawStations, displayProfile, savedAt] = await Promise.all([
    readRecords<GameSession & JsonRecord>('sessions'),
    readRecords<BookingRecord & JsonRecord>('bookings'),
    readRecords<PhysicalStationInfo & JsonRecord>('setups'),
    readDisplayProfile<DisplayProfile & JsonRecord>(),
    getOfflineMetadata<string>('staff-snapshot-at'),
  ]);
  if (rawStations.length === 0 && rawSessions.length === 0 && rawBookings.length === 0) return null;

  const nowMs = Date.now();
  // Reconcile sessions against current operating day midnight rule
  const sessions = rawSessions.map((item) => {
    const s = mapSession(item);
    if ((s.status === 'active' || s.status === 'paused') && !isSessionActiveInOperatingDay(s, nowMs)) {
      return { ...s, status: 'completed' as const };
    }
    return s;
  });

  const activeStationIds = new Set(
    sessions.filter((s) => isSessionActiveInOperatingDay(s, nowMs)).map((s) => s.stationId)
  );

  // Reconcile station availability against genuinely active sessions
  const stations = rawStations.map((item) => {
    const st = mapStation(item);
    const reconciledStatus: PhysicalStationInfo['status'] = st.status === 'maintenance'
      ? 'maintenance'
      : (activeStationIds.has(st.id) ? 'active' : 'available');
    return {
      ...st,
      status: reconciledStatus,
    };
  });

  return {
    serverTime: savedAt || new Date().toISOString(),
    sessions,
    bookings: rawBookings.map((item) => mapBooking(item)),
    stations,
    displayProfile: displayProfile ? mapDisplayProfile(displayProfile) : mapDisplayProfile({}),
  };
}

let snapshotRequest: Promise<StaffSnapshot> | null = null;

async function fetchCloudSnapshot(): Promise<StaffSnapshot> {
  if (!snapshotRequest) {
    snapshotRequest = (async () => {
      // Auto-end any sessions that reached 12:00 AM Midnight in the cloud database
      const midnightAutoEnd = await supabase.rpc('rd_auto_end_midnight_sessions');
      if (midnightAutoEnd.error) console.warn('Midnight auto-end check:', midnightAutoEnd.error.message);

      // This lightweight RPC changes only overdue SCHEDULED rows to READY. It
      // replaces the old local timer without a continuously running server.
      const readiness = await supabase.rpc('rd_mark_due_bookings_ready');
      if (readiness.error) throw new Error(readiness.error.message);

      const response = await supabase.rpc('rd_staff_dashboard_snapshot');
      if (response.error) throw new Error(response.error.message);
      const raw = asRecord(response.data);
      if (Object.keys(raw).length === 0) {
        throw new Error('Your Firebase account is authenticated, but Supabase did not authorize dashboard access. Check the Firebase third-party auth role claim.');
      }
      const snapshot = snapshotFromRaw(raw);
      await saveSnapshot(snapshot);
      return snapshot;
    })().finally(() => {
      snapshotRequest = null;
    });
  }
  return snapshotRequest;
}

export async function getSnapshot(): Promise<StaffSnapshot> {
  if (isBrowserOffline()) {
    const cached = await cachedSnapshot();
    if (cached) return cached;
    throw new Error('This device is offline and has no saved dashboard data yet. Connect once to initialize it.');
  }
  try {
    return await fetchCloudSnapshot();
  } catch (error) {
    if (isNetworkError(error)) {
      const cached = await cachedSnapshot();
      if (cached) return cached;
    }
    throw error;
  }
}

function dispatchLocalSocketEvent(event: string, data: unknown): void {
  try {
    const dispatcher = (globalThis as any).__rd_socket_dispatch;
    if (typeof dispatcher === 'function') {
      dispatcher(event, data);
    }
  } catch (err) {
    console.warn('[API] Failed to dispatch local socket event:', err);
  }
}

async function persistOperationResult(result: OperationResult): Promise<void> {
  const sessionList: GameSession[] = [];
  const seenSessionIds = new Set<string>();
  for (const cand of [
    ...(result.updatedSessions || []),
    ...(result.createdSessions || []),
    ...(result.session ? [result.session] : []),
  ]) {
    if (cand && cand.id && !seenSessionIds.has(cand.id)) {
      seenSessionIds.add(cand.id);
      sessionList.push(cand);
    }
  }
  if (sessionList.length > 0) {
    const current = await readRecords<GameSession & JsonRecord>('sessions');
    const next = current.filter((item) => !seenSessionIds.has(item.id));
    const historyToUpsert: JsonRecord[] = [];
    for (const ses of sessionList) {
      if (ses.status === 'completed' || ses.status === 'cancelled') {
        historyToUpsert.push(historyRecordFromSession(ses) as unknown as JsonRecord);
      } else {
        next.push(ses as unknown as GameSession & JsonRecord);
      }
    }
    if (historyToUpsert.length > 0) {
      await upsertHistoryRecords(historyToUpsert);
    }
    await cacheRecords('sessions', next as unknown as JsonRecord[]);
  }
  const updatedBookings = result.bookings?.length
    ? result.bookings
    : result.booking
      ? [result.booking]
      : [];
  if (updatedBookings.length > 0) {
    const updatedIds = new Set(updatedBookings.map((item) => item.id));
    const current = await readRecords<BookingRecord & JsonRecord>('bookings');
    const next = current.filter((item) => !updatedIds.has(item.id));
    const cancelledItems = updatedBookings.filter((item) => item.status === 'CANCELLED');
    if (cancelledItems.length > 0) {
      await upsertHistoryRecords(
        cancelledItems.map((cancelled) => historyRecordFromCancelledBooking(cancelled) as unknown as JsonRecord),
      );
    }
    for (const item of updatedBookings) {
      next.push(item as unknown as BookingRecord & JsonRecord);
    }
    await cacheRecords('bookings', next as unknown as JsonRecord[]);
  }
  if (result.displayProfile) await cacheDisplayProfile(result.displayProfile as unknown as JsonRecord);
}

async function removeOptimisticRecords(mutationId: string): Promise<void> {
  const optimisticId = `local-${mutationId}`;
  const [sessions, bookings] = await Promise.all([
    readRecords<GameSession & JsonRecord>('sessions'),
    readRecords<BookingRecord & JsonRecord>('bookings'),
  ]);
  await Promise.all([
    cacheRecords('sessions', sessions.filter((session) => session.id !== optimisticId) as unknown as JsonRecord[]),
    cacheRecords('bookings', bookings.filter((booking) => booking.id !== optimisticId) as unknown as JsonRecord[]),
  ]);
}

function operationEntity(operation: string): OfflineMutation['entityType'] {
  if (operation.includes('booking')) return 'BOOKING';
  if (operation.includes('display')) return 'DISPLAY';
  return 'SESSION';
}

function mapOperationResult(raw: JsonRecord): OperationResult {
  const mappedBookings = Array.isArray(raw.updatedBookings)
    ? asRecords(raw.updatedBookings).map((item) => mapBooking(item))
    : undefined;
  const primaryBooking = raw.booking
    ? mapBooking(asRecord(raw.booking))
    : mappedBookings?.[0];
  const updatedSessions = Array.isArray(raw.updatedSessions)
    ? asRecords(raw.updatedSessions).map((item) => mapSession(item))
    : undefined;
  const createdSessions = Array.isArray(raw.createdSessions)
    ? asRecords(raw.createdSessions).map((item) => mapSession(item))
    : undefined;
  const transferIds = Array.isArray(raw.transferIds)
    ? raw.transferIds.map((id) => stringValue(id)).filter(Boolean)
    : undefined;
  return {
    ok: booleanValue(raw.ok),
    session: raw.session ? mapSession(asRecord(raw.session)) : updatedSessions?.[0],
    updatedSessions,
    createdSessions,
    scenario: nullableString(raw.scenario) || undefined,
    transferIds,
    booking: primaryBooking,
    bookings: mappedBookings?.length ? mappedBookings : primaryBooking ? [primaryBooking] : undefined,
    displayProfile: raw.displayProfile ? mapDisplayProfile(asRecord(raw.displayProfile)) : undefined,
    conflictData: raw.conflictData,
    message: nullableString(raw.message) || undefined,
  };
}

function dispatchOperationEvents(operation: string, result: OperationResult): void {
  if (operation === 'transfer_session_group') {
    for (const updated of result.updatedSessions || []) {
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_TRANSFERRED, updated);
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_UPDATED, updated);
      dispatchLocalSocketEvent(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: updated.stationId, status: 'active' });
    }
    for (const created of result.createdSessions || []) {
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_STARTED, created);
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_TRANSFERRED, created);
      dispatchLocalSocketEvent(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: created.stationId, status: 'active' });
    }
  } else if (result.session) {
    const session = result.session;
    if (operation === 'create_session' || operation === 'start_booking') {
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_STARTED, session);
      dispatchLocalSocketEvent(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: session.stationId, status: 'active' });
    } else if (session.status === 'completed' || session.status === 'cancelled') {
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_ENDED, session);
      dispatchLocalSocketEvent(SOCKET_EVENTS.HISTORY_RECORD_ADDED, historyRecordFromSession(session));
      dispatchLocalSocketEvent(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId: session.stationId, status: 'available' });
    } else {
      dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_UPDATED, session);
      if (operation === 'pause_session') {
        dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_PAUSED, session);
      } else if (operation === 'resume_session') {
        dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_RESUMED, session);
      } else if (operation === 'extend_session') {
        dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_EXTENDED, session);
      } else if (operation === 'change_players' || operation === 'change_player_count') {
        dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_PLAYER_ADDED, session);
      } else if (operation === 'transfer_session') {
        dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_TRANSFERRED, session);
      }
    }
  }

  const bookingEvents = result.bookings?.length
    ? result.bookings
    : result.booking
      ? [result.booking]
      : [];
  for (const booking of bookingEvents) {
    if (operation === 'create_booking') {
      dispatchLocalSocketEvent(SOCKET_EVENTS.BOOKING_CREATED, booking);
    } else if (booking.status === 'CANCELLED') {
      dispatchLocalSocketEvent(SOCKET_EVENTS.BOOKING_CANCELLED, booking);
      dispatchLocalSocketEvent(SOCKET_EVENTS.HISTORY_RECORD_ADDED, historyRecordFromCancelledBooking(booking));
    } else if (booking.status === 'ACTIVE') {
      dispatchLocalSocketEvent(SOCKET_EVENTS.BOOKING_STARTED, booking);
      dispatchLocalSocketEvent(SOCKET_EVENTS.BOOKING_UPDATED, booking);
    } else {
      dispatchLocalSocketEvent(SOCKET_EVENTS.BOOKING_UPDATED, booking);
    }
  }

  dispatchLocalSocketEvent(SOCKET_EVENTS.CONFLICTS_SYNC, null);
}

async function sendOperation(
  operation: string,
  payload: JsonRecord,
  mutationId: string,
  clientTimestamp: string,
): Promise<OperationResult> {
  const response = await supabase.rpc('rd_apply_mutation', {
    p_operation: operation,
    p_payload: payload,
    p_mutation_id: mutationId,
    p_client_timestamp: clientTimestamp,
  });
  if (response.error) throw new Error(response.error.message);
  const rawResponse = asRecord(response.data);
  const result = mapOperationResult(rawResponse);
  if (!result.ok) {
    let cleanMsg = result.message || 'SETUP NO LONGER AVAILABLE';
    const lower = cleanMsg.toLowerCase();
    if (lower.includes('mutation failed') || lower.includes('rpc') || lower.includes('safety buffer') || lower.includes('post-end') || lower.includes('null effective_end')) {
      cleanMsg = 'SETUP NO LONGER AVAILABLE';
    }
    throw new CloudOperationError(cleanMsg, {
      conflict: booleanValue(rawResponse.conflict, Boolean(result.conflictData)),
      conflictData: result.conflictData,
    });
  }
  snapshotRequest = null;
  await removeOptimisticRecords(mutationId);
  await persistOperationResult(result);
  dispatchOperationEvents(operation, result);
  notifyWalletMembersChanged({
    memberId: result.session?.memberId ?? result.booking?.memberId ?? null,
    reason: operation === 'cancel_booking' ? 'BOOKING_CANCELLED' : 'SESSION_UPDATED',
  });
  return result;
}

async function optimisticOperation(
  operation: string,
  payload: JsonRecord,
  mutationId: string,
): Promise<OperationResult> {
  const snapshot = await cachedSnapshot();
  const now = new Date().toISOString();
  const stations = snapshot?.stations || [];
  const sessions = snapshot?.sessions || [];
  const bookings = snapshot?.bookings || [];
  const stationById = new Map(stations.map((station) => [station.id, station]));

  let result: OperationResult = { ok: true, queued: true };
  if (operation === 'create_session') {
    const stationId = stringValue(payload.stationId);
    const station = stationById.get(stationId);
    if (!station) throw new CloudOperationError('This device has no saved details for the selected station. Connect once before working offline.');
    const duration = numberValue(payload.plannedDurationMinutes, 60);
    const mode = stringValue(payload.mode, 'FIXED') === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED';
    const start = stringValue(payload.startTime, now);
    const end = mode === 'FIXED' ? new Date(new Date(start).getTime() + duration * 60_000).toISOString() : '';
    const busDate = (start || now).slice(0, 10);
    const existingTokens = [
      ...sessions.filter((s) => (s as any).businessDate === busDate || (s.actualStartTime || s.startTime || '').startsWith(busDate)).map((s) => s.tokenNumber || 0),
      ...bookings.filter((b) => (b as any).businessDate === busDate || (b.scheduledStartTime || '').startsWith(busDate)).map((b) => b.tokenNumber || 0),
    ];
    const nextTokNum = existingTokens.length > 0 ? Math.max(...existingTokens) + 1 : 1;
    const nextTokDisp = '#' + String(nextTokNum).padStart(3, '0');

    result.session = {
      id: `local-${mutationId}`,
      stationId,
      stationName: station.name,
      stationLabel: station.label,
      setupTypeId: station.setupTypeId,
      setupTitle: station.setupTitle || station.name,
      platform: station.platform || '',
      playerCount: numberValue(payload.playerCount, 1),
      initialPlayerCount: numberValue(payload.playerCount, 1),
      actualStartTime: start,
      startTime: start,
      endTime: end,
      plannedDurationMinutes: mode === 'OPEN_TIMER' ? 0 : duration,
      durationMinutes: mode === 'OPEN_TIMER' ? 0 : duration,
      mode,
      currentEndTime: end,
      finalEndTime: null,
      isPaused: false,
      currentPauseStart: null,
      totalPauseSeconds: 0,
      status: 'active',
      customerName: stringValue(payload.customerName, 'Customer'),
      customerPhone: nullableString(payload.customerPhone) || undefined,
      startMethod: 'MANUAL',
      bookingId: nullableString(payload.bookingId),
      groupId: nullableString(payload.groupId),
      tokenNumber: nextTokNum,
      tokenDisplay: nextTokDisp,
      businessDate: busDate,
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
      createdAt: now,
      updatedAt: now,
    };
  } else if (operation === 'create_booking') {
    const stationId = stringValue(payload.stationId);
    const station = stationById.get(stationId);
    if (!station) throw new CloudOperationError('This device has no saved details for the selected station. Connect once before working offline.');
    const start = stringValue(payload.scheduledStartTime);
    const duration = numberValue(payload.durationMinutes);
    result.booking = {
      id: `local-${mutationId}`,
      groupId: nullableString(payload.groupId),
      groupName: nullableString(payload.groupName),
      stationId,
      stationName: station.name,
      stationLabel: station.label,
      setupTypeId: station.setupTypeId,
      setupTitle: station.setupTitle || station.name,
      platform: station.platform || '',
      playerCount: numberValue(payload.playerCount, 1),
      customerName: stringValue(payload.customerName, 'Customer'),
      customerPhone: nullableString(payload.customerPhone) || undefined,
      scheduledDate: start.slice(0, 10),
      scheduledStartTime: start,
      scheduledEndTime: new Date(new Date(start).getTime() + duration * 60_000).toISOString(),
      durationMinutes: duration,
      status: 'SCHEDULED',
      mode: 'FIXED',
      foodItems: normalizeBookingFoodSelections(payload.foodItems),
      paymentStatus: stringValue(payload.paymentStatus, 'UNPAID').toUpperCase() === 'PAID' ? 'PAID' : 'UNPAID',
      paidAmountInr: nullableNumber(payload.paidAmountInr),
      createdAt: now,
      updatedAt: now,
    };
  } else if (operation === 'save_display_profile') {
    result.displayProfile = mapDisplayProfile({ ...payload, updatedAt: now });
  } else if (operation === 'start_booking') {
    const current = bookings.find((booking) => booking.id === stringValue(payload.bookingId));
    const station = current ? stationById.get(current.stationId) : undefined;
    if (current && station) {
      const duration = current.durationMinutes;
      const sessionId = `local-${mutationId}`;
      // Authoritative early vs late start rules:
      // Early start: preserves full booked playtime from actual start (actual start + duration)
      // On-time or Late start: locked scheduled end remains strictly authoritative
      const isEarly = new Date(now).getTime() < new Date(current.scheduledStartTime).getTime();
      const end = isEarly
        ? new Date(new Date(now).getTime() + duration * 60_000).toISOString()
        : (current.scheduledEndTime || new Date(new Date(now).getTime() + duration * 60_000).toISOString());
      result.session = {
        id: sessionId,
        stationId: current.stationId,
        stationName: current.stationName,
        stationLabel: current.stationLabel,
        setupTypeId: current.setupTypeId,
        setupTitle: current.setupTitle,
        platform: current.platform,
        playerCount: current.playerCount,
        initialPlayerCount: current.playerCount,
        actualStartTime: now,
        startTime: current.scheduledStartTime,
        endTime: end,
        plannedDurationMinutes: duration,
        durationMinutes: duration,
        mode: 'FIXED',
        currentEndTime: end,
        finalEndTime: null,
        isPaused: false,
        currentPauseStart: null,
        totalPauseSeconds: 0,
        status: 'active',
        customerName: current.customerName,
        customerPhone: current.customerPhone,
        startMethod: 'MANUAL',
        bookingId: current.id,
        groupId: current.groupId,
        tokenNumber: current.tokenNumber,
        tokenDisplay: current.tokenDisplay,
        businessDate: current.businessDate,
        extensions: [],
        playerChanges: [],
        pauseIntervals: [],
        createdAt: now,
        updatedAt: now,
      };
      result.booking = {
        ...current,
        status: 'ACTIVE',
        sessionId,
        actualStartTime: now,
        startMethod: 'MANUAL',
        updatedAt: now,
      };
    }
  } else if (operation.includes('session') || operation === 'change_player_count' || operation === 'change_players') {
    const current = sessions.find((session) => session.id === stringValue(payload.sessionId));
    if (current) {
      const next: GameSession = { ...current, updatedAt: now };
      if (operation === 'pause_session') {
        next.status = 'paused';
        next.isPaused = true;
        next.currentPauseStart = now;
      } else if (operation === 'resume_session') {
        next.status = 'active';
        next.isPaused = false;
        next.currentPauseStart = null;
      } else if (operation === 'extend_session') {
        const minutes = numberValue(payload.addedMinutes);
        next.plannedDurationMinutes += minutes;
        next.durationMinutes += minutes;
        if (next.currentEndTime) next.currentEndTime = new Date(new Date(next.currentEndTime).getTime() + minutes * 60_000).toISOString();
        next.endTime = next.currentEndTime;
      } else if (operation === 'edit_session_start_time') {
        const editedStart = stringValue(payload.actualStartTime, next.actualStartTime || now);
        next.actualStartTime = editedStart;
        const linkedBooking = next.bookingId ? bookings.find((booking) => booking.id === next.bookingId) : undefined;
        if (linkedBooking) {
          // Advance bookings always retain their locked booked end. Only the
          // actual start is corrected.
          next.startTime = linkedBooking.scheduledStartTime;
          next.currentEndTime = linkedBooking.scheduledEndTime;
          next.endTime = linkedBooking.scheduledEndTime;
          result.booking = { ...linkedBooking, actualStartTime: editedStart, updatedAt: now };
        } else if (next.mode === 'FIXED') {
          next.startTime = editedStart;
          const endMs = new Date(editedStart).getTime()
            + (next.plannedDurationMinutes * 60_000)
            + ((next.totalPauseSeconds || 0) * 1000);
          next.currentEndTime = new Date(endMs).toISOString();
          next.endTime = next.currentEndTime;
        } else {
          next.startTime = editedStart;
        }
      } else if (operation === 'change_player_count' || operation === 'change_players') {
        const prevCount = next.playerCount;
        const targetCount = operation === 'change_player_count'
          ? Math.max(1, numberValue(payload.newPlayerCount, prevCount))
          : Math.max(1, prevCount + numberValue(payload.delta));
        const delta = targetCount - prevCount;
        next.playerCount = targetCount;
        if (delta !== 0) {
          next.playerChanges = [
            ...(next.playerChanges || []),
            {
              id: `local-spc-${mutationId}`,
              sessionId: next.id,
              delta,
              newPlayerCount: targetCount,
              timestamp: now,
              createdAt: now,
            },
          ];
        }
      } else if (operation === 'transfer_session') {
        const targetStationId = stringValue(payload.targetStationId);
        const targetStation = stationById.get(targetStationId);
        if (targetStation) {
          const reason = stringValue(payload.reason, 'Staff Adjustment');
          const markOutOfService = Boolean(payload.markSourceOutOfService);
          const transferRecord = {
            id: `local-sxf-${mutationId}`,
            sessionId: next.id,
            fromStationId: next.stationId,
            fromStationName: next.stationName,
            toStationId: targetStation.id,
            toStationName: targetStation.name,
            reason,
            markSourceOutOfService: markOutOfService,
            transferredAt: now,
            createdAt: now,
          };
          next.transfers = [...(next.transfers || []), transferRecord];
          next.stationId = targetStation.id;
          next.stationName = targetStation.name;
          next.stationLabel = targetStation.label;
          next.setupTypeId = targetStation.setupTypeId;
          next.setupTitle = targetStation.setupTitle || targetStation.name;
          next.platform = targetStation.platform || next.platform;
          if (next.bookingId) {
            const linkedBooking = bookings.find((b) => b.id === next.bookingId);
            if (linkedBooking) {
              result.booking = {
                ...linkedBooking,
                stationId: targetStation.id,
                stationName: targetStation.name,
                stationLabel: targetStation.label,
                setupTypeId: targetStation.setupTypeId,
                setupTitle: targetStation.setupTitle || targetStation.name,
                platform: targetStation.platform || linkedBooking.platform,
                updatedAt: now,
              };
            }
          }
        }
      } else if (operation === 'transfer_session_group') {
        const destRecords = asRecords(payload.destinations);
        const allocations: Record<string, number> = {};
        const explicitSlotsByStation: Record<string, string[]> = {};
        for (const d of destRecords) {
          const stId = stringValue(d.stationId);
          const count = numberValue(d.playerCount, 0);
          if (stId && count > 0) {
            allocations[stId] = count;
            if (Array.isArray(d.playerSlots)) {
              explicitSlotsByStation[stId] = d.playerSlots.map((s) => stringValue(s)).filter(Boolean);
            }
          }
        }
        const options = evaluateMultiSetupTransferOptions(
          current,
          stations,
          sessions,
          bookings,
          Date.now(),
        );
        const plan = validateTransferSplitPlan({
          session: current,
          options,
          allocations,
          explicitSlotsByStation,
          markSourceOutOfService: Boolean(payload.markSourceOutOfService),
        });
        if (!plan.valid) {
          throw new CloudOperationError(plan.errors[0] || 'Transfer plan is invalid.');
        }
        const applied = applyPureSessionGroupTransfer({
          sessions,
          sourceSessionId: current.id,
          plan,
          reason: stringValue(payload.reason, 'Staff Adjustment'),
          markSourceOutOfService: Boolean(payload.markSourceOutOfService),
          nowIso: now,
          idPrefix: `local-${mutationId}`,
        });
        const updated = applied.nextSessions.filter((s) => s.id === current.id);
        const created = applied.nextSessions.filter((s) => applied.createdSessionIds.includes(s.id));
        result.session = updated[0] || current;
        result.updatedSessions = updated;
        result.createdSessions = created;
        result.scenario = plan.scenario;
        result.transferIds = [`local-sxf-${mutationId}`];
        return (async () => {
          await persistOperationResult(result);
          dispatchOperationEvents(operation, result);
          return result;
        })();
      } else if (operation === 'end_session') {
        const allowAutoClose = booleanValue(payload.allowUnbilledFoodAutoClose);
        const hasOfflineFood = Boolean((next.foodOrders && next.foodOrders.length > 0) || next.hasUnbilledFood);
        if (hasOfflineFood && !next.sessionBill && !allowAutoClose) {
          throw new CloudOperationError('This session has unbilled food items. Finalize the Session Bill online before closing.');
        }
        next.status = 'completed';
        next.isPaused = false;
        next.finalEndTime = now;
        if (hasOfflineFood && !next.sessionBill) {
          next.hasUnbilledFood = true;
        }
      }
      result.session = next;
    }
  } else if (operation === 'reschedule_booking_group') {
    const assignments = asRecords(payload.assignments);
    const scheduledStartTime = stringValue(payload.scheduledStartTime);
    const durationMinutes = numberValue(payload.durationMinutes);
    const assignmentByBooking = new Map(assignments.map((assignment) => [
      stringValue(assignment.bookingId),
      stringValue(assignment.stationId),
    ]));
    const changed = bookings
      .filter((booking) => assignmentByBooking.has(booking.id))
      .map((booking) => {
        const stationId = assignmentByBooking.get(booking.id) || booking.stationId;
        const station = stationById.get(stationId);
        return {
          ...booking,
          stationId,
          stationName: station?.name || booking.stationName,
          stationLabel: station?.label || booking.stationLabel,
          setupTypeId: station?.setupTypeId || booking.setupTypeId,
          setupTitle: station?.setupTitle || booking.setupTitle,
          platform: station?.platform || booking.platform,
          scheduledDate: scheduledStartTime.slice(0, 10) || booking.scheduledDate,
          scheduledStartTime: scheduledStartTime || booking.scheduledStartTime,
          scheduledEndTime: new Date(new Date(scheduledStartTime || booking.scheduledStartTime).getTime() + durationMinutes * 60_000).toISOString(),
          durationMinutes: durationMinutes || booking.durationMinutes,
          updatedAt: now,
        };
      });
    for (const booking of changed) {
      await persistOperationResult({ ok: true, booking });
    }
    result.booking = changed[0];
    result.bookings = changed;
  } else if (operation.includes('booking')) {
    const current = bookings.find((booking) => booking.id === stringValue(payload.bookingId));
    if (current) {
      const next: BookingRecord = { ...current, updatedAt: now };
      if (operation === 'cancel_booking') next.status = 'CANCELLED';
      if (operation === 'update_booking' || operation === 'reschedule_booking' || operation === 'transfer_booking') {
        next.stationId = stringValue(payload.stationId ?? payload.targetStationId, next.stationId);
        const nextStation = stationById.get(next.stationId);
        if (nextStation) {
          next.stationName = nextStation.name;
          next.stationLabel = nextStation.label;
          next.setupTypeId = nextStation.setupTypeId;
          next.setupTitle = nextStation.setupTitle || nextStation.name;
          next.platform = nextStation.platform || '';
        }
        if (typeof payload.customerName === 'string' && payload.customerName.trim()) {
          next.customerName = payload.customerName.trim();
        }
        if ('customerPhone' in payload) {
          next.customerPhone = nullableString(payload.customerPhone) || undefined;
        }
        if (typeof payload.playerCount === 'number' && Number.isFinite(payload.playerCount)) {
          next.playerCount = payload.playerCount;
        }
        if (operation === 'update_booking' && 'foodItems' in payload) {
          next.foodItems = normalizeBookingFoodSelections(payload.foodItems);
        }
        if (operation === 'update_booking' && 'paymentStatus' in payload) {
          next.paymentStatus = stringValue(payload.paymentStatus, 'UNPAID').toUpperCase() === 'PAID' ? 'PAID' : 'UNPAID';
        }
        if (operation === 'update_booking' && 'paidAmountInr' in payload) {
          next.paidAmountInr = nullableNumber(payload.paidAmountInr);
        }
        if (payload.scheduledStartTime) next.scheduledStartTime = stringValue(payload.scheduledStartTime);
        if (payload.durationMinutes) next.durationMinutes = numberValue(payload.durationMinutes);
        next.scheduledEndTime = new Date(new Date(next.scheduledStartTime).getTime() + next.durationMinutes * 60_000).toISOString();
      }
      result.booking = next;
    }
  }

  await persistOperationResult(result);
  dispatchOperationEvents(operation, result);
  return result;
}

async function queueOperation(operation: string, payload: JsonRecord, mutationId: string, clientTimestamp: string): Promise<OperationResult> {
  const now = new Date().toISOString();
  await enqueueOfflineMutation({
    id: mutationId,
    operation,
    payload,
    entityType: operationEntity(operation),
    entityId: stringValue(payload.sessionId ?? payload.bookingId) || undefined,
    clientTimestamp,
    status: 'queued',
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  });
  return optimisticOperation(operation, payload, mutationId);
}

const NON_QUEUEABLE_OPERATIONS = new Set(['edit_session_start_time']);

async function applyOperation(
  operation: string,
  payload: JsonRecord,
  explicitMutationId?: string,
): Promise<OperationResult> {
  const mutationId = explicitMutationId?.trim() || `mut_${identifier()}`;
  const clientTimestamp = new Date().toISOString();
  if (NON_QUEUEABLE_OPERATIONS.has(operation)) {
    if (isBrowserOffline()) {
      throw new CloudOperationError(
        'An active server connection is required to edit session start time. Reconnect and try again.',
      );
    }
    try {
      return await sendOperation(operation, payload, mutationId, clientTimestamp);
    } catch (error) {
      if (isNetworkError(error)) {
        throw new CloudOperationError(
          'Unable to reach the server to save the corrected start time. Reconnect and try again.',
        );
      }
      throw error;
    }
  }
  if (isBrowserOffline()) return queueOperation(operation, payload, mutationId, clientTimestamp);
  try {
    return await sendOperation(operation, payload, mutationId, clientTimestamp);
  } catch (error) {
    if (isNetworkError(error)) return queueOperation(operation, payload, mutationId, clientTimestamp);
    throw error;
  }
}

export async function syncQueuedMutations(): Promise<{ synced: number; remaining: number }> {
  if (isBrowserOffline()) {
    const queued = await readQueuedMutations();
    return { synced: 0, remaining: queued.length };
  }
  let synced = 0;
  for (const mutation of await readQueuedMutations()) {
    if (mutation.operation === 'edit_session_start_time') {
      await updateOfflineMutation(mutation.id, {
        status: 'failed',
        lastError: 'Stale offline start-time correction discarded; edit online from live session.',
      });
      continue;
    }
    await updateOfflineMutation(mutation.id, { status: 'syncing', attempts: mutation.attempts + 1, lastError: undefined });
    try {
      await sendOperation(mutation.operation, mutation.payload, mutation.id, mutation.clientTimestamp);
      await removeOfflineMutation(mutation.id);
      synced += 1;
    } catch (error) {
      if (error instanceof CloudOperationError && error.isConflict) {
        await updateOfflineMutation(mutation.id, { status: 'conflict', lastError: 'BOOKING CONFLICT · SETUP NO LONGER AVAILABLE' });
        continue;
      }
      if (isNetworkError(error)) {
        await updateOfflineMutation(mutation.id, { status: 'queued', lastError: errorMessage(error, 'Connection interrupted during sync.') });
        break;
      }
      await updateOfflineMutation(mutation.id, { status: 'failed', lastError: errorMessage(error, 'Could not apply queued change.') });
    }
  }
  const remaining = (await readQueuedMutations()).length;
  return { synced, remaining };
}

let offlineSyncInitialized = false;

export function initializeOfflineSync(): void {
  if (offlineSyncInitialized || typeof window === 'undefined') return;
  offlineSyncInitialized = true;
  window.addEventListener('online', () => { void syncQueuedMutations(); });
  void syncQueuedMutations();
}

export async function fetchDashboardAccessStatus(): Promise<DashboardAccessStatus> {
  const accessToken = await getFirebaseIdToken();
  return {
    required: true,
    authenticated: Boolean(accessToken),
    provider: 'firebase-email-password',
  };
}

export async function fetchHealthCheck(): Promise<HealthCheckResult> {
  const started = performance.now();
  try {
    const [, backupStatusResponse] = await Promise.all([
      getSnapshot(),
      supabase.rpc('rd_backup_status'),
    ]);
    const backupStatus = backupStatusResponse.error ? {} : asRecord(backupStatusResponse.data);
    const latencyMs = Math.round(performance.now() - started);
    return {
      latencyMs,
      error: null,
      data: {
        status: 'ok',
        serverName: 'RD Dashboard Cloud',
        version: 'cloud',
        uptimeSeconds: 0,
        timestamp: new Date().toISOString(),
        environment: 'cloudflare-pages + supabase',
        database: { status: 'connected', engine: 'Supabase PostgreSQL', walMode: false },
        network: { host: 'Supabase', port: 443, localIps: [], protocol: 'https', secure: true },
        realtime: { connectedClients: 0 },
        googleSheets: {
          automatic: true,
          configured: booleanValue(backupStatus.configured),
          syncing: false,
          includeCustomerPhone: booleanValue(backupStatus.includeCustomerPhone),
          pendingCount: numberValue(backupStatus.pendingCount),
          lastSyncedAt: nullableString(backupStatus.lastSyncedAt),
          lastError: nullableString(backupStatus.lastError),
          retryAttempts: numberValue(backupStatus.retryAttempts),
        },
      },
    };
  } catch (error) {
    return { data: null, latencyMs: Math.round(performance.now() - started), error: errorMessage(error, 'Could not connect to cloud data.') };
  }
}

export async function fetchDashboardSummary(): Promise<DashboardSummary> {
  const snapshot = await getSnapshot();
  const nowMs = Date.now();
  const activeSessions = snapshot.sessions.filter((session) => isSessionActiveInOperatingDay(session, nowMs));
  const activeStationIds = new Set(activeSessions.map((s) => s.stationId));
  const availableSetupsCount = snapshot.stations.filter(
    (station) => station.status !== 'maintenance' && !activeStationIds.has(station.id)
  ).length;

  return {
    activeSessionsCount: activeSessions.length,
    upcomingBookingsCount: snapshot.bookings.filter((booking) => ['SCHEDULED', 'READY'].includes(booking.status)).length,
    availableSetupsCount,
    totalSetupsCount: snapshot.stations.length,
    lastUpdated: snapshot.serverTime,
  };
}

export async function fetchSetupsList(): Promise<PhysicalStationInfo[]> {
  const snapshot = await getSnapshot();
  const nowMs = Date.now();
  const activeSessions = snapshot.sessions.filter((session) => isSessionActiveInOperatingDay(session, nowMs));
  const activeStationIds = new Set(activeSessions.map((s) => s.stationId));

  return snapshot.stations.map((station) => {
    const reconciledStatus: PhysicalStationInfo['status'] = station.status === 'maintenance'
      ? 'maintenance'
      : (activeStationIds.has(station.id) ? 'active' : 'available');
    return {
      ...station,
      status: reconciledStatus,
    };
  });
}

export async function fetchPricingMatrix(): Promise<{ setupTypes: SetupTypeOption[]; pricingRules: PricingRule[] }> {
  const stations = await fetchSetupsList();
  const setupTypes = Array.from(new Map(stations.map((station) => [station.setupTypeId, {
    id: station.setupTypeId,
    title: station.setupTitle || station.name,
    platform: station.platform as SetupTypeOption['platform'],
    displaySize: station.displaySize || '',
    allowedPlayerCounts: station.allowedPlayerCounts || [1],
  }])).values());
  return { setupTypes, pricingRules: [] };
}

export async function fetchActiveSessions(): Promise<GameSession[]> {
  const nowMs = Date.now();
  return (await getSnapshot()).sessions.filter((session) => isSessionActiveInOperatingDay(session, nowMs));
}

export async function createSessionApi(dto: CreateSessionDTO): Promise<GameSession | GameSession[]> {
  const isRegular = (dto.mode || 'FIXED') !== 'OPEN_TIMER';
  const duration = dto.plannedDurationMinutes || 60;
  const allocations = dto.stations?.length
    ? dto.stations
    : dto.stationId ? [{ stationId: dto.stationId, playerCount: dto.playerCount || 1, setupTypeId: dto.setupTypeId }] : [];
  if (allocations.length === 0) throw new CloudOperationError('Please select at least one setup.');

  let isShortGapQualified = false;
  if (!dto.overrideConflict || (isRegular && !validateRegularDurationMinutes(duration).valid)) {
    const snapshot = await getSnapshot();
    const nowMs = Date.now();
    const activeSessions = snapshot.sessions.filter((session) => isSessionActiveInOperatingDay(session, nowMs));
    const startMs = dto.startTime ? new Date(dto.startTime).getTime() : nowMs;
    const endMs = isRegular ? (startMs + duration * 60_000) : (startMs + 60_000);
    const stationIds = allocations.map((a) => a.stationId);
    const gapConstraint = isRegular
      ? getUpcomingBookingGapConstraint({
          stationIds,
          startMs,
          bookings: snapshot.bookings,
          ignoreBookingId: dto.bookingId || undefined,
        })
      : null;

    if (isRegular) {
      const standardCheck = validateRegularDurationMinutes(duration);
      if (!standardCheck.valid) {
        isShortGapQualified = Boolean(
          gapConstraint?.hasUpcomingBooking &&
            duration >= 10 &&
            duration <= 300 &&
            endMs <= gapConstraint.latestPermittedEndMs,
        );
        if (!dto.overrideConflict && !isShortGapQualified) {
          const shortGapErr =
            gapConstraint?.hasUpcomingBooking &&
            duration >= 10 &&
            duration <= 300 &&
            endMs > gapConstraint.latestPermittedEndMs
              ? `Short-gap session must finish by ${gapConstraint.latestPermittedEndLabel} (5-minute preparation gap before ${gapConstraint.nextBookingStartLabel} booking).`
              : standardCheck.error || 'Regular session duration must be strictly 1, 2, 3, 4, or 5 hours.';
          throw new CloudOperationError(shortGapErr);
        }
        const boundsCheck = validateRegularDurationMinutes(duration, true);
        if (!boundsCheck.valid) {
          throw new CloudOperationError(boundsCheck.error || 'Session duration must be between 10 minutes and 5 hours.');
        }
      }
    }

    if (!dto.overrideConflict) {
      for (const allocation of allocations) {
        const check = checkSlotAvailability(
          allocation.stationId,
          startMs,
          endMs,
          activeSessions,
          snapshot.bookings,
          dto.bookingId || undefined,
          allocation.playerCount,
          !isRegular,
          nowMs,
          isShortGapQualified,
          {
            hasUpcomingGroupBooking: Boolean(gapConstraint?.hasUpcomingBooking),
            enforceUpcomingFiveMinBuffer: isShortGapQualified,
          },
        );
        if (!check.available) {
          throw new CloudOperationError(check.reason || 'This setup is currently unavailable.');
        }
      }
    }
  }

  const created: GameSession[] = [];
  try {
    for (const allocation of allocations) {
      const result = await applyOperation('create_session', {
        stationId: allocation.stationId,
        setupTypeId: allocation.setupTypeId || dto.setupTypeId || '',
        playerCount: allocation.playerCount,
        mode: dto.mode || 'FIXED',
        plannedDurationMinutes: isRegular ? duration : 0,
        startTime: dto.startTime || '',
        customerName: dto.customerName || 'Customer',
        customerPhone: dto.customerPhone || '',
        bookingId: dto.bookingId || '',
        groupId: dto.groupId || '',
        overrideConflict: Boolean(dto.overrideConflict),
        isShortGap: isShortGapQualified,
      });
      if (result.session) created.push(result.session);
    }
  } catch (error) {
    if (created.length > 0) {
      for (const orphan of created) {
        try {
          await endSessionApi(orphan.id);
        } catch {
          // ignore cleanup errors
        }
      }
    }
    throw error;
  }
  const selectedMemberId = dto.memberId?.trim() || null;
  if (selectedMemberId && created.length > 0) {
    for (const session of created) {
      try {
        const linked = await linkRecordWalletMember({
          recordType: 'SESSION',
          recordId: session.id,
          memberId: selectedMemberId,
        });
        session.memberId = linked.memberId;
        session.memberCode = linked.memberCode || dto.memberCode || null;
      } catch (linkError) {
        console.warn('[DigitalWallet] Unable to link member to newly created session:', linkError);
      }
    }
  }
  return allocations.length === 1 ? created[0] : created;
}

export async function pauseSessionApi(sessionId: string): Promise<GameSession> {
  const result = await applyOperation('pause_session', { sessionId });
  if (!result.session) throw new CloudOperationError('Session was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

export async function resumeSessionApi(sessionId: string): Promise<GameSession> {
  const result = await applyOperation('resume_session', { sessionId });
  if (!result.session) throw new CloudOperationError('Session was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

/** @deprecated Use checkExtensionAvailability from availabilityEngine.ts instead. Kept for backward compat. */
export async function checkExtensionConflictApi(sessionId: string, addedMinutes: number): Promise<{ conflict: boolean; upcomingBooking?: BookingRecord; warning?: string }> {
  const snapshot = await getSnapshot();
  const session = snapshot.sessions.find((item) => item.id === sessionId);
  if (!session || session.mode === 'OPEN_TIMER' || !session.currentEndTime) return { conflict: false };
  const nextEnd = new Date(new Date(session.currentEndTime).getTime() + addedMinutes * 60_000).getTime();
  const booking = snapshot.bookings
    .filter((item) => item.stationId === session.stationId && item.id !== session.bookingId && ['SCHEDULED', 'READY'].includes(item.status))
    .sort((left, right) => left.scheduledStartTime.localeCompare(right.scheduledStartTime))
    .find((item) => new Date(item.scheduledStartTime).getTime() < nextEnd);
  return booking ? { conflict: true, upcomingBooking: booking, warning: `Extension would overlap the ${booking.stationName} reservation.` } : { conflict: false };
}

export async function extendSessionWithConflictApi(sessionId: string, addedMinutes: number, overrideConflict = false): Promise<GameSession> {
  return extendSessionApi(sessionId, addedMinutes, overrideConflict);
}

export async function extendSessionApi(sessionId: string, addedMinutes: number, overrideConflict = false): Promise<GameSession> {
  if (!overrideConflict) {
    const snapshot = await getSnapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (session) {
      const check = checkExtensionAvailability(session, addedMinutes, snapshot.sessions, snapshot.bookings);
      if (!check.canExtend) {
        throw new CloudOperationError(check.reason || 'Session extension is unavailable due to an upcoming booking or closing time.');
      }
    }
  }
  const result = await applyOperation('extend_session', { sessionId, addedMinutes, overrideConflict });
  if (!result.session) throw new CloudOperationError('Session extension was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

/** Correct an already-running session's real start time without changing its mode. */
export async function editSessionStartTimeApi(
  sessionId: string,
  actualStartTime: string,
  options?: { expectedVersion?: number; overrideConflict?: boolean },
): Promise<GameSession> {
  const payload: JsonRecord = { sessionId, actualStartTime };
  if (typeof options?.expectedVersion === 'number' && Number.isFinite(options.expectedVersion)) {
    payload.expectedVersion = options.expectedVersion;
  }
  if (options?.overrideConflict) {
    payload.overrideConflict = true;
  }
  const result = await applyOperation('edit_session_start_time', payload);
  if (!result.session) {
    throw new CloudOperationError('Server did not return the updated session. Refresh and verify.');
  }
  return result.session;
}

export async function updateSessionPlayerCountApi(
  sessionId: string,
  newPlayerCount: number,
  options?: { expectedVersion?: number },
): Promise<GameSession> {
  const targetCount = Math.trunc(newPlayerCount);
  if (!Number.isFinite(targetCount) || targetCount < 1) {
    throw new CloudOperationError('Player count must be at least 1.');
  }
  const snapshot = await getSnapshot();
  const current = snapshot.sessions.find((item) => item.id === sessionId);
  if (!current) {
    throw new CloudOperationError('Active session not found.');
  }
  const station = snapshot.stations.find((item) => item.id === current.stationId);
  const setupAllowed = station?.allowedPlayerCounts?.length
    ? station.allowedPlayerCounts
    : current.setupTypeId === 'tv65_ps5' || current.stationId.startsWith('65-ps5')
      ? [1, 2, 3, 4]
      : current.setupTypeId === 'tv50_ps5' ||
          current.setupTypeId === 'tv50_ps4' ||
          current.stationId.startsWith('50-ps5') ||
          current.stationId === '32-ps4-d'
        ? [1, 2]
        : [1];
  if (!setupAllowed.includes(targetCount)) {
    throw new CloudOperationError(
      `Player count ${targetCount} exceeds setup capacity for ${station?.name || current.stationName}.`,
    );
  }
  const payload: JsonRecord = { sessionId, newPlayerCount: targetCount };
  if (typeof options?.expectedVersion === 'number' && Number.isFinite(options.expectedVersion)) {
    payload.expectedVersion = options.expectedVersion;
  }
  const result = await applyOperation('change_player_count', payload);
  if (!result.session) {
    throw new CloudOperationError('Player change was queued but no local copy is available yet.', {
      queued: true,
    });
  }
  return result.session;
}

export async function addPlayersApi(sessionId: string, count: number): Promise<GameSession> {
  const snapshot = await getSnapshot();
  const current = snapshot.sessions.find((item) => item.id === sessionId);
  if (!current) {
    throw new CloudOperationError('Active session not found.');
  }
  const station = snapshot.stations.find((item) => item.id === current.stationId);
  const newPlayerCount = Math.max(1, current.playerCount + Math.abs(Math.trunc(count || 1)));
  if (station?.allowedPlayerCounts?.length && !station.allowedPlayerCounts.includes(newPlayerCount)) {
    throw new CloudOperationError(`Player count ${newPlayerCount} exceeds setup capacity for ${station.name}.`);
  }
  const result = await applyOperation('change_player_count', { sessionId, newPlayerCount });
  if (!result.session) throw new CloudOperationError('Player change was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

export async function removePlayersApi(sessionId: string, count: number): Promise<GameSession> {
  const snapshot = await getSnapshot();
  const current = snapshot.sessions.find((item) => item.id === sessionId);
  if (!current) {
    throw new CloudOperationError('Active session not found.');
  }
  const newPlayerCount = Math.max(1, current.playerCount - Math.abs(Math.trunc(count || 1)));
  const result = await applyOperation('change_player_count', { sessionId, newPlayerCount });
  if (!result.session) throw new CloudOperationError('Player change was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

export async function transferSessionApi(
  sessionId: string,
  targetStationId: string,
  reason: string,
  markSourceOutOfService: boolean = false,
  overrideConflict: boolean = false
): Promise<GameSession> {
  const result = await applyOperation('transfer_session', {
    sessionId,
    targetStationId,
    reason,
    markSourceOutOfService,
    overrideConflict,
  });
  if (!result.session) throw new CloudOperationError('Session transfer was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

export async function transferSessionGroupApi(
  dto: TransferSessionGroupDTO,
): Promise<TransferSessionGroupResult> {
  const payload: JsonRecord = {
    sessionId: dto.sessionId,
    destinations: dto.destinations.map((dest) => ({
      stationId: dest.stationId,
      playerCount: dest.playerCount,
      ...(dest.playerSlots?.length ? { playerSlots: dest.playerSlots } : {}),
    })),
    reason: dto.reason || 'Customer Requested Change',
    markSourceOutOfService: Boolean(dto.markSourceOutOfService),
    overrideConflict: Boolean(dto.overrideConflict),
  };
  if (typeof dto.expectedVersion === 'number' && Number.isFinite(dto.expectedVersion)) {
    payload.expectedVersion = dto.expectedVersion;
  }

  const result = await applyOperation('transfer_session_group', payload, dto.mutationId);
  const updatedSessions = result.updatedSessions?.length
    ? result.updatedSessions
    : result.session
      ? [result.session]
      : [];
  const createdSessions = result.createdSessions || [];
  const primary = result.session || updatedSessions[0] || createdSessions[0];
  if (!primary) {
    throw new CloudOperationError('Session transfer was queued but no local copy is available yet.', {
      queued: true,
    });
  }
  return {
    session: primary,
    updatedSessions,
    createdSessions,
    scenario: result.scenario || 'COMPLETE_GROUP_TRANSFER',
    transferIds: result.transferIds || [],
  };
}

export async function endSessionApi(
  sessionId: string,
  options?: { allowUnbilledFoodAutoClose?: boolean },
): Promise<GameSession> {
  const payload: JsonRecord = { sessionId };
  if (options?.allowUnbilledFoodAutoClose) {
    payload.allowUnbilledFoodAutoClose = true;
  }
  const result = await applyOperation('end_session', payload);
  if (!result.session) throw new CloudOperationError('Session completion was queued but no local copy is available yet.', { queued: true });
  return result.session;
}

/** @deprecated Use checkSlotAvailability from availabilityEngine.ts instead. Kept for backward compat. */
export async function checkStationAvailabilityApi(stationId: string, startTime: string, durationMinutes: number): Promise<{ available: boolean; conflictReason?: string }> {
  const snapshot = await getSnapshot();
  const start = new Date(startTime).getTime();
  const end = start + durationMinutes * 60_000;
  const active = snapshot.sessions.find((session) => session.stationId === stationId && ['active', 'paused'].includes(session.status) && session.currentEndTime && start < new Date(session.currentEndTime).getTime() && end > new Date(session.actualStartTime).getTime());
  if (active) return { available: false, conflictReason: `Station is active until ${new Date(active.currentEndTime).toLocaleTimeString()}.` };
  const booking = snapshot.bookings.find((item) => item.stationId === stationId && ['SCHEDULED', 'READY', 'ACTIVE'].includes(item.status) && start < new Date(item.scheduledEndTime).getTime() && end > new Date(item.scheduledStartTime).getTime());
  return booking ? { available: false, conflictReason: `Overlaps an existing booking for ${booking.stationName}.` } : { available: true };
}

export interface BookingFoodCatalogCategory {
  readonly id: string;
  readonly name: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface BookingFoodCatalogResult {
  readonly catalogVersion: string;
  readonly categories: BookingFoodCatalogCategory[];
  readonly items: Array<BookingFoodMenuItem & { priceConfigured: boolean }>;
}

/**
 * Loads the live price-free Advanced Booking food catalog (categories, items, and add-ons)
 * via Supabase without importing POS pricing or revenue modules.
 */
export async function fetchBookingFoodCatalog(): Promise<BookingFoodCatalogResult> {
  if (isBrowserOffline()) {
    throw new CloudOperationError('Connect to the internet to load the food menu.');
  }
  const response = await supabase.rpc('rd_get_booking_food_catalog');
  if (response.error) {
    throw new CloudOperationError(response.error.message || 'Failed to load food menu.');
  }
  const rec = (response.data && typeof response.data === 'object' ? response.data : {}) as JsonRecord;
  const rawCategories = asRecords(rec.categories);
  const rawItems = asRecords(rec.items);

  return {
    catalogVersion: stringValue(rec.catalogVersion ?? rec.catalog_version, 'booking-food-catalog'),
    categories: rawCategories.map((c) => ({
      id: stringValue(c.id).trim(),
      name: stringValue(c.name ?? c.display_name),
      sortOrder: Math.trunc(numberValue(c.sortOrder ?? c.sort_order, 0)),
      isActive: booleanValue(c.isActive ?? c.is_active, true),
    })),
    items: rawItems.map((item) => {
      const rawPriceInr = item.priceInr ?? item.price_inr;
      const parsedPrice =
        rawPriceInr !== null && rawPriceInr !== undefined && rawPriceInr !== ''
          ? Number(rawPriceInr)
          : NaN;
      const hasPositivePrice = Number.isFinite(parsedPrice) && parsedPrice > 0;
      const rawConfigured = item.priceConfigured ?? item.price_configured;
      const explicitConfigured =
        typeof rawConfigured === 'boolean'
          ? rawConfigured
          : hasPositivePrice
            ? true
            : true;
      return {
        id: stringValue(item.id).trim().toLowerCase(),
        name: stringValue(item.name ?? item.display_name),
        categoryId: stringValue(item.categoryId ?? item.category_id).trim(),
        categoryName: stringValue(item.categoryName ?? item.category_name),
        categorySortOrder: Math.trunc(numberValue(item.categorySortOrder ?? item.category_sort_order, 0)),
        itemType:
          stringValue(item.itemType ?? item.item_type, 'FOOD').toUpperCase() === 'ADD_ON'
            ? 'ADD_ON'
            : 'FOOD',
        sortOrder: Math.trunc(numberValue(item.sortOrder ?? item.sort_order, 0)),
        priceConfigured: explicitConfigured || hasPositivePrice,
      };
    }),
  };
}

export function subscribeBookingFoodCatalogChanges(
  onChanged: () => void,
): () => void {
  let cleaned = false;
  const unsubLocal = subscribeFoodCatalogChanged(onChanged);
  let channel: ReturnType<typeof supabase.channel> | null = null;
  try {
    channel = supabase
      .channel(`rd-booking-food-${cryptoRandomHex(4)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_food_categories' }, () => {
        if (!cleaned) onChanged();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_food_items' }, () => {
        if (!cleaned) onChanged();
      })
      .subscribe();
  } catch {
    channel = null;
  }

  return () => {
    cleaned = true;
    unsubLocal();
    if (channel) {
      void supabase.removeChannel(channel).catch(() => {});
    }
  };
}

export async function fetchAvailableBookingFoodIds(): Promise<string[]> {
  if (isBrowserOffline()) return [];
  try {
    const response = await supabase.rpc('rd_get_configured_booking_food_ids');
    if (response.error || !Array.isArray(response.data)) {
      return [];
    }
    return response.data
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function fetchUpcomingBookings(): Promise<BookingRecord[]> {
  return (await getSnapshot()).bookings.filter((booking) => ['SCHEDULED', 'READY'].includes(booking.status));
}

export async function fetchAllBookings(status?: string): Promise<BookingRecord[]> {
  const bookings = (await getSnapshot()).bookings;
  if (status && status !== 'ALL') return bookings.filter((booking) => booking.status === status);
  return bookings.filter((booking) => ['SCHEDULED', 'READY', 'ACTIVE'].includes(booking.status));
}

export type MultiStationBookingDto = CreateBookingDTO & {
  stations?: Array<{ stationId: string; playerCount: number }>;
  scheduledDate?: string;
  allowConflict?: boolean;
  foodItems?: BookingFoodSelection[];
  paymentStatus?: BookingPaymentStatus;
  paidAmountInr?: number | null;
};

export async function createBookingBatchApi(
  dto: CreateBookingDTO | MultiStationBookingDto,
): Promise<{ primary: BookingRecord; bookings: BookingRecord[] }> {
  const source = dto as MultiStationBookingDto;
  if (isShopClosed(source.scheduledStartTime)) {
    throw new CloudOperationError('Booking cannot start outside operating hours (10:00 AM – 11:30 PM IST).');
  }

  const boundsValidation = validateBookingDurationMinutes(source.durationMinutes, true);
  if (!boundsValidation.valid) {
    throw new CloudOperationError(boundsValidation.error || 'Booking duration must be between 10 minutes and 5 hours.');
  }

  const foodValidation = validateBookingFoodSelections(source.foodItems);
  if (!foodValidation.valid) {
    throw new CloudOperationError(foodValidation.error);
  }

  if (source.paymentStatus !== undefined && source.paymentStatus !== 'PAID' && source.paymentStatus !== 'UNPAID') {
    throw new CloudOperationError('Booking payment status must be Paid or Unpaid.');
  }

  const amountValidation = parseAndValidateBookingAmountInput(source.paidAmountInr);
  if (!amountValidation.valid) {
    throw new CloudOperationError(amountValidation.error);
  }

  const allocations = source.stations?.length
    ? source.stations
    : source.stationId ? [{ stationId: source.stationId, playerCount: source.playerCount }] : [];
  if (allocations.length === 0) throw new CloudOperationError('Please select at least one setup.');

  const isCustomDuration = source.durationMinutes < 60 || source.durationMinutes % 30 !== 0;
  const stationIds = allocations.map((a) => a.stationId);

  if (!source.allowConflict || isCustomDuration) {
    const snapshot = await getSnapshot();
    const startMs = new Date(source.scheduledStartTime).getTime();
    const endMs = startMs + source.durationMinutes * 60_000;
    const gapConstraint = getUpcomingBookingGapConstraint({
      stationIds,
      startMs,
      bookings: snapshot.bookings,
    });

    if (!source.allowConflict) {
      const durationCheck = validateBookingDurationMinutes(
        source.durationMinutes,
        isCustomDuration && gapConstraint.hasUpcomingBooking,
      );
      if (!durationCheck.valid) {
        throw new CloudOperationError(
          durationCheck.error ||
            'Booking duration must be between 1 hour and 5 hours in 30-minute increments.',
        );
      }

      if (
        gapConstraint.hasUpcomingBooking &&
        endMs > gapConstraint.latestPermittedEndMs &&
        endMs <= (gapConstraint.nextBookingStartMs ?? Infinity)
      ) {
        throw new CloudOperationError(
          `Must finish by ${gapConstraint.latestPermittedEndLabel} (5-minute preparation gap before upcoming booking at ${gapConstraint.nextBookingStartLabel} on ${gapConstraint.earliestBookingStationName || 'selected setup'}).`,
        );
      }

      for (const allocation of allocations) {
        const check = checkSlotAvailability(
          allocation.stationId,
          startMs,
          endMs,
          snapshot.sessions,
          snapshot.bookings,
          undefined,
          allocation.playerCount,
          false,
          Date.now(),
          isCustomDuration,
          {
            hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
            enforceUpcomingFiveMinBuffer: true,
          },
        );
        if (!check.available) {
          throw new CloudOperationError(check.reason || 'Requested setup or time slot is unavailable.');
        }
      }
    }
  }

  const groupId = allocations.length > 1 ? `grp_${identifier()}` : undefined;
  const created: BookingRecord[] = [];
  try {
    for (const allocation of allocations) {
      const mutationPayload: JsonRecord = {
        stationId: allocation.stationId,
        playerCount: allocation.playerCount,
        customerName: (source.customerName || '').trim() || 'Customer',
        customerPhone: (source.customerPhone || '').trim(),
        scheduledStartTime: source.scheduledStartTime,
        durationMinutes: source.durationMinutes,
        allowConflict: Boolean(source.allowConflict),
        groupId: groupId || '',
        groupName: groupId ? ((source.customerName || '').trim() || 'Customer') : '',
        foodItems: foodValidation.items,
      };
      if (allocations.length > 1) {
        mutationPayload.groupStationIds = stationIds;
      }
      if (source.paymentStatus !== undefined) {
        mutationPayload.paymentStatus = source.paymentStatus;
      }
      if ('paidAmountInr' in source) {
        mutationPayload.paidAmountInr = amountValidation.amountInr;
      }

      const result = await applyOperation('create_booking', mutationPayload);
      if (result.booking) created.push(result.booking);
    }
  } catch (error) {
    if (created.length > 0) {
      for (const orphan of created) {
        try {
          await cancelBookingApi(orphan.id);
        } catch {
          // ignore cleanup errors
        }
      }
    }
    throw error;
  }
  if (!created[0]) throw new CloudOperationError('Booking was queued but no local copy is available yet.', { queued: true });
  const selectedMemberId = source.memberId?.trim() || null;
  if (selectedMemberId) {
    for (const booking of created) {
      try {
        const linked = await linkRecordWalletMember({
          recordType: 'BOOKING',
          recordId: booking.id,
          memberId: selectedMemberId,
        });
        booking.memberId = linked.memberId;
        booking.memberCode = linked.memberCode || source.memberCode || null;
      } catch (linkError) {
        console.warn('[DigitalWallet] Unable to link member to newly created booking:', linkError);
      }
    }
  }
  return { primary: created[0], bookings: created };
}

export async function createBookingApi(dto: CreateBookingDTO | MultiStationBookingDto): Promise<BookingRecord> {
  const batch = await createBookingBatchApi(dto);
  return batch.primary;
}

export async function updateBookingApi(bookingId: string, dto: UpdateBookingDTO): Promise<BookingRecord> {
  const payload: JsonRecord = { bookingId };
  if (dto.stationId !== undefined) payload.stationId = dto.stationId;
  if (dto.scheduledStartTime !== undefined) payload.scheduledStartTime = dto.scheduledStartTime;
  if (dto.durationMinutes !== undefined) payload.durationMinutes = dto.durationMinutes;
  if (dto.customerName !== undefined) payload.customerName = dto.customerName.trim() || 'Customer';
  if (dto.customerPhone !== undefined) payload.customerPhone = dto.customerPhone;
  if (dto.playerCount !== undefined) payload.playerCount = dto.playerCount;

  if (
    dto.stationId !== undefined ||
    dto.scheduledStartTime !== undefined ||
    dto.durationMinutes !== undefined
  ) {
    const snapshot = await getSnapshot();
    const current = snapshot.bookings.find((b) => b.id === bookingId);
    const targetStationId = dto.stationId ?? current?.stationId;
    const targetStartIso = dto.scheduledStartTime ?? current?.scheduledStartTime;
    const targetDuration = dto.durationMinutes ?? current?.durationMinutes;
    if (targetStationId && targetStartIso && typeof targetDuration === 'number') {
      const boundsCheck = validateBookingDurationMinutes(targetDuration, true);
      if (!boundsCheck.valid) {
        throw new CloudOperationError(boundsCheck.error || 'Invalid booking duration.');
      }
      const startMs = new Date(targetStartIso).getTime();
      const endMs = startMs + targetDuration * 60_000;
      const isCustomDuration = targetDuration < 60 || targetDuration % 30 !== 0;
      const gapConstraint = getUpcomingBookingGapConstraint({
        stationIds: [targetStationId],
        startMs,
        bookings: snapshot.bookings,
        ignoreBookingId: bookingId,
      });
      const durationCheck = validateBookingDurationMinutes(
        targetDuration,
        isCustomDuration && gapConstraint.hasUpcomingBooking,
      );
      if (!durationCheck.valid) {
        throw new CloudOperationError(
          durationCheck.error ||
            'Booking duration must be between 1 hour and 5 hours in 30-minute increments.',
        );
      }
      const check = checkSlotAvailability(
        targetStationId,
        startMs,
        endMs,
        snapshot.sessions,
        snapshot.bookings,
        bookingId,
        dto.playerCount ?? current?.playerCount ?? 1,
        false,
        Date.now(),
        isCustomDuration,
        {
          hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
          enforceUpcomingFiveMinBuffer: true,
        },
      );
      if (!check.available) {
        throw new CloudOperationError(check.reason || 'Requested booking slot is unavailable.');
      }
    }
  }

  if ('foodItems' in dto) {
    const foodValidation = validateBookingFoodSelections(dto.foodItems);
    if (!foodValidation.valid) throw new CloudOperationError(foodValidation.error);
    payload.foodItems = foodValidation.items;
  }

  if ('paymentStatus' in dto && dto.paymentStatus !== undefined) {
    if (dto.paymentStatus !== 'PAID' && dto.paymentStatus !== 'UNPAID') {
      throw new CloudOperationError('Booking payment status must be Paid or Unpaid.');
    }
    payload.paymentStatus = dto.paymentStatus;
  }

  if ('paidAmountInr' in dto) {
    const amountValidation = parseAndValidateBookingAmountInput(dto.paidAmountInr);
    if (!amountValidation.valid) throw new CloudOperationError(amountValidation.error);
    payload.paidAmountInr = amountValidation.amountInr;
  }

  const result = await applyOperation('update_booking', payload);
  if (!result.booking) throw new CloudOperationError('Booking update was queued but no local copy is available yet.', { queued: true });
  return result.booking;
}

export async function updateBookingGroupDetailsApi(
  bookingIds: string[],
  dto: Pick<UpdateBookingDTO, 'customerName' | 'customerPhone' | 'foodItems' | 'paymentStatus' | 'paidAmountInr'>,
): Promise<BookingRecord[]> {
  const updated: BookingRecord[] = [];
  for (const id of bookingIds) {
    updated.push(await updateBookingApi(id, dto));
  }
  return updated;
}

export async function cancelBookingApi(
  bookingId: string,
  options?: {
    cancellationReason?: string;
    advanceRefundStatus?: BookingRecord['advanceRefundStatus'];
    refundedCashInr?: number;
    refundedUpiInr?: number;
    refundReferenceNote?: string;
  },
): Promise<BookingRecord> {
  const payload: JsonRecord = { bookingId };
  if (options?.cancellationReason) payload.cancellationReason = options.cancellationReason;
  if (options?.advanceRefundStatus) payload.advanceRefundStatus = options.advanceRefundStatus;
  if (options?.refundedCashInr !== undefined) payload.refundedCashInr = options.refundedCashInr;
  if (options?.refundedUpiInr !== undefined) payload.refundedUpiInr = options.refundedUpiInr;
  if (options?.refundReferenceNote) payload.refundReferenceNote = options.refundReferenceNote;
  const result = await applyOperation('cancel_booking', payload);
  if (!result.booking) throw new CloudOperationError('Booking cancellation was queued but no local copy is available yet.', { queued: true });
  return result.booking;
}

export async function deleteUnbilledSessionApi(input: {
  sessionId: string;
  reason: string;
  expectedVersion?: number;
}): Promise<{ ok: boolean; deletedSessionId: string; stationId: string; auditId: string; deletionReason: string }> {
  if (isBrowserOffline()) {
    throw new CloudOperationError('Connect to the internet before deleting an unbilled session.');
  }
  const sessionId = input.sessionId.trim();
  const reason = input.reason.trim();
  if (!sessionId) throw new CloudOperationError('Session ID is required.');
  if (reason.length < 3) throw new CloudOperationError('Deletion reason must be at least 3 characters.');

  const mutationId = `sesdel_${identifier()}`;
  const { data, error } = await supabase.rpc('rd_delete_unbilled_session', {
    p_session_id: sessionId,
    p_reason: reason,
    p_expected_version: input.expectedVersion ?? null,
    p_mutation_id: mutationId,
  });
  if (error) {
    throw new CloudOperationError(error.message || 'Failed to delete unbilled session.');
  }
  snapshotRequest = null;

  const [sessions, history] = await Promise.all([
    readRecords<GameSession & JsonRecord>('sessions'),
    readRecords<HistoryRecord & JsonRecord>('history'),
  ]);
  await Promise.all([
    cacheRecords('sessions', sessions.filter((s) => s.id !== sessionId) as unknown as JsonRecord[]),
    cacheRecords('history', history.filter((h) => h.sessionId !== sessionId && h.id !== sessionId) as unknown as JsonRecord[]),
  ]);

  const raw = asRecord(data);
  const stationId = stringValue(raw.stationId);
  dispatchLocalSocketEvent(SOCKET_EVENTS.SESSION_ENDED, { id: sessionId, stationId, deleted: true });
  if (stationId) {
    dispatchLocalSocketEvent(SOCKET_EVENTS.STATION_STATUS_CHANGED, { stationId, status: 'available' });
  }
  notifyWalletMembersChanged({ reason: 'SESSION_DELETED' });
  return {
    ok: raw.ok !== false,
    deletedSessionId: stringValue(raw.deletedSessionId, sessionId),
    stationId,
    auditId: stringValue(raw.auditId),
    deletionReason: stringValue(raw.deletionReason, reason),
  };
}

export async function startScheduledBookingApi(
  bookingId: string,
  options: { overrideConflict?: boolean; adjustedDurationMinutes?: number } = {},
): Promise<{ session: GameSession; booking: BookingRecord }> {
  const result = await applyOperation('start_booking', { bookingId, ...options, startMethod: 'MANUAL' });
  if (!result.session || !result.booking) throw new CloudOperationError('Booking start was queued but no local copy is available yet.', { queued: true });
  return { session: result.session, booking: result.booking };
}

/** @deprecated Transfer functionality has been removed from the UI. Kept only for backward compat with queued offline mutations. */
export async function transferBookingApi(
  bookingId: string,
  dto: { targetStationId: string; overrideConflict?: boolean },
): Promise<BookingRecord> {
  const result = await applyOperation('transfer_booking', { bookingId, ...dto });
  if (!result.booking) throw new CloudOperationError('Booking transfer was queued but no local copy is available yet.', { queued: true });
  return result.booking;
}

export async function rescheduleBookingApi(
  bookingId: string,
  dto: { scheduledStartTime: string; durationMinutes?: number; stationId?: string },
): Promise<BookingRecord> {
  const snapshot = await getSnapshot();
  const current = snapshot.bookings.find((b) => b.id === bookingId);
  const targetStationId = dto.stationId || current?.stationId;
  const duration = dto.durationMinutes || current?.durationMinutes || 60;
  const boundsCheck = validateBookingDurationMinutes(duration, true);
  if (!boundsCheck.valid) {
    throw new CloudOperationError(boundsCheck.error || 'Invalid booking duration.');
  }
  if (targetStationId) {
    const startMs = new Date(dto.scheduledStartTime).getTime();
    const endMs = startMs + duration * 60_000;
    const isCustomDuration = duration < 60 || duration % 30 !== 0;
    const gapConstraint = getUpcomingBookingGapConstraint({
      stationIds: [targetStationId],
      startMs,
      bookings: snapshot.bookings,
      ignoreBookingId: bookingId,
    });
    const durationCheck = validateBookingDurationMinutes(
      duration,
      isCustomDuration && gapConstraint.hasUpcomingBooking,
    );
    if (!durationCheck.valid) {
      throw new CloudOperationError(
        durationCheck.error ||
          'Booking duration must be between 1 hour and 5 hours in 30-minute increments.',
      );
    }
    const check = checkSlotAvailability(
      targetStationId,
      startMs,
      endMs,
      snapshot.sessions,
      snapshot.bookings,
      bookingId,
      current?.playerCount || 1,
      false,
      Date.now(),
      isCustomDuration,
      {
        hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
        enforceUpcomingFiveMinBuffer: true,
      },
    );
    if (!check.available) {
      throw new CloudOperationError(check.reason || 'RESCHEDULE NOT AVAILABLE', {
        conflict: true,
        conflictData: check.conflicts,
      });
    }
  }

  const result = await applyOperation('reschedule_booking', { bookingId, ...dto });
  if (!result.booking) throw new CloudOperationError('Booking reschedule was queued but no local copy is available yet.', { queued: true });
  return result.booking;
}

export async function rescheduleBookingGroupApi(
  assignments: Array<{ bookingId: string; stationId: string }>,
  dto: { scheduledStartTime: string; durationMinutes: number },
): Promise<BookingRecord> {
  const boundsCheck = validateBookingDurationMinutes(dto.durationMinutes, true);
  if (!boundsCheck.valid) {
    throw new CloudOperationError(boundsCheck.error || 'Invalid booking duration.');
  }
  const snapshot = await getSnapshot();
  const startMs = new Date(dto.scheduledStartTime).getTime();
  const endMs = startMs + dto.durationMinutes * 60_000;
  const ignoreBookingIds = assignments.map((a) => a.bookingId);
  const stationIds = assignments.map((a) => a.stationId);
  const isCustomDuration = dto.durationMinutes < 60 || dto.durationMinutes % 30 !== 0;
  const gapConstraint = getUpcomingBookingGapConstraint({
    stationIds,
    startMs,
    bookings: snapshot.bookings,
    ignoreBookingIds,
  });

  const durationCheck = validateBookingDurationMinutes(
    dto.durationMinutes,
    isCustomDuration && gapConstraint.hasUpcomingBooking,
  );
  if (!durationCheck.valid) {
    throw new CloudOperationError(
      durationCheck.error ||
        'Booking duration must be between 1 hour and 5 hours in 30-minute increments.',
    );
  }

  for (const assignment of assignments) {
    const current = snapshot.bookings.find((b) => b.id === assignment.bookingId);
    const check = checkSlotAvailability(
      assignment.stationId,
      startMs,
      endMs,
      snapshot.sessions,
      snapshot.bookings,
      assignment.bookingId,
      current?.playerCount || 1,
      false,
      Date.now(),
      isCustomDuration,
      {
        hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
        ignoreBookingIds,
        enforceUpcomingFiveMinBuffer: true,
      },
    );
    if (!check.available) {
      throw new CloudOperationError(check.reason || 'RESCHEDULE NOT AVAILABLE', {
        conflict: true,
        conflictData: check.conflicts,
      });
    }
  }

  const groupId = assignments
    .map((assignment) => snapshot.bookings.find((b) => b.id === assignment.bookingId)?.groupId)
    .find((id): id is string => Boolean(id)) || '';

  const result = await applyOperation('reschedule_booking_group', {
    groupId,
    assignments,
    scheduledStartTime: dto.scheduledStartTime,
    newStartTime: dto.scheduledStartTime,
    durationMinutes: dto.durationMinutes,
  });
  const primary = result.bookings?.[0] ?? result.booking;
  if (!primary) throw new CloudOperationError('Group reschedule was queued but no local copy is available yet.', { queued: true });
  return primary;
}

export async function fetchDisplayProfile(profileId = 'default'): Promise<DisplayProfile> {
  const profile = (await getSnapshot()).displayProfile;
  return profile.id === profileId ? profile : profile;
}

/** Targeted realtime refreshes avoid reloading the full dashboard for one row. */
export async function fetchRealtimeSession(sessionId: string): Promise<GameSession | null> {
  const response = await supabase.rpc('rd_session_json', { p_session_id: sessionId });
  if (response.error) throw new Error(response.error.message);
  const raw = asRecord(response.data);
  if (Object.keys(raw).length === 0) return null;
  const session = mapSession(raw);
  await persistOperationResult({ ok: true, session });
  return session;
}

export async function fetchRealtimeBooking(bookingId: string): Promise<BookingRecord | null> {
  const response = await supabase.rpc('rd_booking_json', { p_booking_id: bookingId });
  if (response.error) throw new Error(response.error.message);
  const raw = asRecord(response.data);
  if (Object.keys(raw).length === 0) return null;
  const booking = mapBooking(raw);
  await persistOperationResult({ ok: true, booking });
  return booking;
}

export async function fetchRealtimeDisplayProfile(profileId = 'default'): Promise<DisplayProfile | null> {
  const response = await supabase.from('display_profiles').select('*').eq('id', profileId).maybeSingle();
  if (response.error) throw new Error(response.error.message);
  if (!response.data) return null;
  const displayProfile = mapDisplayProfile(asRecord(response.data));
  await persistOperationResult({ ok: true, displayProfile });
  return displayProfile;
}

export async function saveDisplayProfileApi(dto: UpdateDisplayProfileDTO): Promise<DisplayProfile> {
  const result = await applyOperation('save_display_profile', {
    id: dto.id || 'default',
    name: dto.name || 'Main Reception Display',
    selectedStationIds: dto.selectedStationIds || [],
    showUpcoming: false,
    // The server intentionally retains `compact` as a backwards-compatible
    // storage value. The public/client mapper exposes it as Spotlight.
    layoutMode: dto.layoutMode === 'spotlight' ? 'compact' : (dto.layoutMode || 'board'),
  });
  if (!result.displayProfile) throw new CloudOperationError('Display settings were queued but no local copy is available yet.', { queued: true });
  return result.displayProfile;
}

type PublicDisplayData = { profile: DisplayProfile; sessions: GameSession[] };
let publicDisplayRequest: Promise<PublicDisplayData> | null = null;

async function fetchFreshPublicDisplayData(): Promise<PublicDisplayData> {
  if (!publicDisplayRequest) {
    publicDisplayRequest = (async () => {
      const response = await supabase.rpc('get_public_display');
      if (response.error) throw new Error(response.error.message);
      const raw = asRecord(response.data);
      const data = {
        profile: mapDisplayProfile(asRecord(raw.profile)),
        sessions: asRecords(raw.sessions).map((session) => mapSession(session)),
      };
      await setOfflineMetadata('public-display', { profile: data.profile, sessions: data.sessions });
      return data;
    })().finally(() => {
      publicDisplayRequest = null;
    });
  }
  return publicDisplayRequest;
}

export async function fetchPublicDisplayData(): Promise<PublicDisplayData> {
  const loadCached = async (): Promise<{ profile: DisplayProfile; sessions: GameSession[] } | null> => {
    const cached = await getOfflineMetadata<JsonRecord>('public-display');
    if (!cached) return null;
    return { profile: mapDisplayProfile(asRecord(cached.profile)), sessions: asRecords(cached.sessions).map((session) => mapSession(session)) };
  };
  if (isBrowserOffline()) {
    const cached = await loadCached();
    if (cached) return cached;
    throw new Error('The display has not been initialized on this device yet. Connect once to load its public board.');
  }
  try {
    return await fetchFreshPublicDisplayData();
  } catch (error) {
    if (isNetworkError(error)) {
      const cached = await loadCached();
      if (cached) return cached;
    }
    throw error;
  }
}

export async function fetchPublicLiveSessions(): Promise<GameSession[]> {
  const nowMs = Date.now();
  return (await fetchPublicDisplayData()).sessions.filter((session) => isSessionActiveInOperatingDay(session, nowMs));
}

export async function fetchPublicDisplayProfile(): Promise<DisplayProfile> {
  return (await fetchPublicDisplayData()).profile;
}

export async function fetchPublicUpcomingBookings(): Promise<BookingRecord[]> {
  return [];
}

function getBusinessDateForRecord(record: HistoryRecord): string {
  const dateStr = record.completedAt || record.finalEndTime || record.actualStartTime || record.startTime;
  return getOperatingBusinessDateStr(dateStr);
}

function historyRecordFromSession(session: GameSession, station?: PhysicalStationInfo): HistoryRecord {
  const completedAt = session.finalEndTime || session.updatedAt || session.actualStartTime;
  const finalEndTime = session.finalEndTime || session.currentEndTime || completedAt;
  const playedSeconds = Math.max(0, Math.round((new Date(finalEndTime).getTime() - new Date(session.actualStartTime).getTime()) / 1000) - session.totalPauseSeconds);
  return {
    id: session.id,
    sessionId: session.id,
    bookingId: session.bookingId,
    groupId: session.groupId,
    stationId: session.stationId,
    stationName: session.stationName,
    stationLabel: session.stationLabel,
    setupTypeId: session.setupTypeId,
    setupTitle: session.setupTitle,
    platform: session.platform,
    category: station?.category || '',
    tier: station?.tier || null,
    customerName: session.customerName,
    customerPhone: session.customerPhone || null,
    playerCount: session.playerCount,
    initialPlayerCount: session.initialPlayerCount,
    actualStartTime: session.actualStartTime,
    startTime: session.startTime,
    endTime: session.endTime,
    plannedDurationMinutes: session.plannedDurationMinutes,
    durationMinutes: session.durationMinutes,
    mode: session.mode,
    finalEndTime,
    startMethod: session.startMethod,
    totalPlayedSeconds: playedSeconds,
    totalPauseSeconds: session.totalPauseSeconds,
    status: session.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',
    tokenNumber: session.tokenNumber,
    tokenDisplay: session.tokenDisplay,
    businessDate: session.businessDate,
    completedAt,
    extensions: session.extensions,
    playerChanges: session.playerChanges,
    pauseIntervals: session.pauseIntervals,
    transfers: session.transfers || [],
    sessionBill: session.sessionBill ?? null,
    pendingFoodBill: session.pendingFoodBill ?? null,
    hasUnbilledFood: Boolean(
      !session.sessionBill
      && (session.hasUnbilledFood
        || session.pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL'
        || (session.foodOrders && session.foodOrders.length > 0)),
    ),
  };
}

function historyRecordFromCancelledBooking(booking: BookingRecord, station?: PhysicalStationInfo): HistoryRecord {
  const completedAt = booking.updatedAt || booking.createdAt;
  return {
    id: `booking-${booking.id}`,
    sessionId: '',
    bookingId: booking.id,
    groupId: booking.groupId,
    stationId: booking.stationId,
    stationName: booking.stationName,
    stationLabel: booking.stationLabel,
    setupTypeId: booking.setupTypeId,
    setupTitle: booking.setupTitle,
    platform: booking.platform,
    category: station?.category || '',
    tier: station?.tier || null,
    customerName: booking.customerName,
    customerPhone: booking.customerPhone || null,
    playerCount: booking.playerCount,
    initialPlayerCount: booking.playerCount,
    actualStartTime: booking.actualStartTime || booking.scheduledStartTime,
    startTime: booking.scheduledStartTime,
    endTime: booking.scheduledEndTime,
    plannedDurationMinutes: booking.durationMinutes,
    durationMinutes: booking.durationMinutes,
    mode: booking.mode || 'FIXED',
    scheduledStartTime: booking.scheduledStartTime,
    scheduledEndTime: booking.scheduledEndTime,
    finalEndTime: completedAt,
    startMethod: booking.startMethod,
    totalPlayedSeconds: 0,
    totalPauseSeconds: 0,
    status: 'CANCELLED',
    tokenNumber: booking.tokenNumber,
    tokenDisplay: booking.tokenDisplay,
    businessDate: booking.businessDate,
    completedAt,
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
  };
}

function normalizeHistoryRecord(raw: JsonRecord): HistoryRecord {
  const sessionBillRaw = raw.sessionBill ?? raw.session_bill;
  const pendingBillRaw = raw.pendingFoodBill ?? raw.pending_food_bill;
  const sessionBill = sessionBillRaw && typeof sessionBillRaw === 'object'
    ? normalizeSessionBill(asRecord(sessionBillRaw))
    : null;
  const pendingFoodBill = sessionBill
    ? null
    : pendingBillRaw && typeof pendingBillRaw === 'object'
      ? normalizeSessionPendingFoodBill(asRecord(pendingBillRaw))
      : null;
  const actualStartTime = stringValue(raw.actualStartTime ?? raw.actual_start_time ?? raw.startTime ?? raw.start_time);
  const completedAt = stringValue(raw.completedAt ?? raw.completed_at ?? raw.finalEndTime ?? raw.final_end_time ?? actualStartTime);

  return {
    id: stringValue(raw.id),
    sessionId: stringValue(raw.sessionId ?? raw.session_id),
    bookingId: nullableString(raw.bookingId ?? raw.booking_id),
    groupId: nullableString(raw.groupId ?? raw.group_id),
    stationId: stringValue(raw.stationId ?? raw.station_id),
    stationName: stringValue(raw.stationName ?? raw.station_name),
    stationLabel: nullableString(raw.stationLabel ?? raw.station_label) || undefined,
    setupTypeId: stringValue(raw.setupTypeId ?? raw.setup_type_id),
    setupTitle: stringValue(raw.setupTitle ?? raw.setup_title),
    platform: stringValue(raw.platform),
    category: stringValue(raw.category),
    tier: nullableString(raw.tier),
    customerName: stringValue(raw.customerName ?? raw.customer_name, 'Customer'),
    customerPhone: nullableString(raw.customerPhone ?? raw.customer_phone),
    playerCount: Math.max(1, numberValue(raw.playerCount ?? raw.player_count, 1)),
    initialPlayerCount: Math.max(1, numberValue(raw.initialPlayerCount ?? raw.initial_player_count ?? raw.playerCount ?? raw.player_count, 1)),
    actualStartTime,
    startTime: stringValue(raw.startTime ?? raw.start_time ?? actualStartTime),
    endTime: stringValue(raw.endTime ?? raw.end_time ?? completedAt),
    plannedDurationMinutes: numberValue(raw.plannedDurationMinutes ?? raw.planned_duration_minutes ?? raw.durationMinutes ?? raw.duration_minutes),
    durationMinutes: numberValue(raw.durationMinutes ?? raw.duration_minutes ?? raw.plannedDurationMinutes ?? raw.planned_duration_minutes),
    mode: stringValue(raw.mode, 'FIXED'),
    scheduledStartTime: nullableString(raw.scheduledStartTime ?? raw.scheduled_start_time) || undefined,
    scheduledEndTime: nullableString(raw.scheduledEndTime ?? raw.scheduled_end_time) || undefined,
    finalEndTime: stringValue(raw.finalEndTime ?? raw.final_end_time ?? completedAt),
    startMethod: (stringValue(raw.startMethod ?? raw.start_method, 'MANUAL').toUpperCase() === 'AUTO' ? 'AUTO' : 'MANUAL'),
    totalPlayedSeconds: Math.max(0, numberValue(raw.totalPlayedSeconds ?? raw.total_played_seconds)),
    totalPauseSeconds: Math.max(0, numberValue(raw.totalPauseSeconds ?? raw.total_pause_seconds)),
    tokenNumber: nullableNumber(raw.tokenNumber ?? raw.token_number) ?? undefined,
    tokenDisplay: nullableString(raw.tokenDisplay ?? raw.token_display) || undefined,
    businessDate: nullableString(raw.businessDate ?? raw.business_date) || undefined,
    status: stringValue(raw.status, 'COMPLETED').toUpperCase() === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED',
    completedAt,
    extensions: asRecords(raw.extensions).map(mapExtension),
    playerChanges: asRecords(raw.playerChanges ?? raw.player_changes).map(mapPlayerChange),
    pauseIntervals: asRecords(raw.pauseIntervals ?? raw.pause_intervals).map(mapPause),
    transfers: asRecords(raw.transfers).map(mapTransfer),
    sessionBill,
    pendingFoodBill,
    hasUnbilledFood: Boolean(
      !sessionBill
      && (booleanValue(raw.hasUnbilledFood ?? raw.has_unbilled_food)
        || pendingFoodBill?.status === 'PENDING_PRICE_APPROVAL'),
    ),
  };
}

function normalizeHistoryGroup(raw: JsonRecord): HistoryGroupItem {
  const records = asRecords(raw.records).map(normalizeHistoryRecord);
  const first = records[0];
  return {
    id: stringValue(raw.id, first?.groupId || first?.id || ''),
    groupId: nullableString(raw.groupId ?? raw.group_id) ?? first?.groupId ?? null,
    groupName: stringValue(raw.groupName ?? raw.group_name, first?.customerName || 'Customer'),
    customerPhone: nullableString(raw.customerPhone ?? raw.customer_phone) ?? first?.customerPhone ?? null,
    tokenNumber: nullableNumber(raw.tokenNumber ?? raw.token_number) ?? first?.tokenNumber,
    tokenDisplay: nullableString(raw.tokenDisplay ?? raw.token_display) || first?.tokenDisplay,
    businessDate: nullableString(raw.businessDate ?? raw.business_date) || first?.businessDate,
    date: stringValue(raw.date, first ? getBusinessDateForRecord(first) : ''),
    totalSetups: Math.max(records.length, numberValue(raw.totalSetups ?? raw.total_setups, records.length)),
    totalPlayers: numberValue(
      raw.totalPlayers ?? raw.total_players,
      records.reduce((sum, item) => sum + item.playerCount, 0),
    ),
    status: stringValue(raw.status, 'COMPLETED').toUpperCase() === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED',
    completedAt: stringValue(raw.completedAt ?? raw.completed_at, first?.completedAt || ''),
    records,
  };
}

const HISTORY_POSTGREST_PAGE_SIZE = 500;

async function fetchPaginatedPostgrestRows(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  pageSize = HISTORY_POSTGREST_PAGE_SIZE,
): Promise<JsonRecord[]> {
  const allRows: JsonRecord[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    const pageRows = asRecords(data);
    allRows.push(...pageRows);
    if (pageRows.length < pageSize) break;
    offset += pageSize;
  }

  return allRows;
}

async function fetchChildRowsInChunks(
  table: 'session_extensions' | 'session_player_changes' | 'session_pause_intervals' | 'session_transfers',
  sessionIds: readonly string[],
): Promise<JsonRecord[]> {
  if (sessionIds.length === 0) return [];
  const batches = chunkIds(sessionIds, MAX_HISTORY_CHILD_BATCH_SIZE);
  const allRows: JsonRecord[] = [];

  for (const batch of batches) {
    const rows = await fetchPaginatedPostgrestRows((from, to) =>
      supabase
        .from(table)
        .select('*')
        .in('session_id', batch)
        .order('id', { ascending: true })
        .range(from, to),
    );
    allRows.push(...rows);
  }

  return allRows;
}

async function fetchBoundedPostgrestHistoryRecords(params: HistoryFilterParams = {}): Promise<HistoryRecord[]> {
  const window = resolveHistoryDateWindowIst(params);

  const [sessionRows, cancelledBookingRows, stations] = await Promise.all([
    fetchPaginatedPostgrestRows((from, to) => {
      let query = supabase
        .from('sessions')
        .select('*')
        .in('status', ['completed', 'cancelled'])
        .order('completed_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: false })
        .range(from, to);

      if (window.startIso && window.endExclusiveIso) {
        query = query.or(
          `and(completed_at.gte.${window.startIso},completed_at.lt.${window.endExclusiveIso}),completed_at.is.null`,
        );
      } else if (window.startIso) {
        query = query.or(`completed_at.gte.${window.startIso},completed_at.is.null`);
      } else if (window.endExclusiveIso) {
        query = query.or(`completed_at.lt.${window.endExclusiveIso},completed_at.is.null`);
      }

      return query;
    }),
    fetchPaginatedPostgrestRows((from, to) => {
      let query = supabase
        .from('bookings')
        .select('*')
        .eq('status', 'CANCELLED')
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to);

      if (window.startIso) {
        query = query.gte('updated_at', window.startIso);
      }
      if (window.endExclusiveIso) {
        query = query.lt('updated_at', window.endExclusiveIso);
      }

      return query;
    }),
    fetchSetupsList(),
  ]);

  const stationById = new Map(stations.map((station) => [station.id, station]));
  const sessionIds = sessionRows.map((row) => stringValue(row.id)).filter(Boolean);
  const completedSessionIds = sessionRows
    .filter((row) => stringValue(row.status) === 'completed')
    .map((row) => stringValue(row.id))
    .filter(Boolean);

  const [extensions, changes, pauses, transfers, sessionBills, pendingFoodBills, unbilledFoodSessionIds] = await Promise.all([
    fetchChildRowsInChunks('session_extensions', sessionIds),
    fetchChildRowsInChunks('session_player_changes', sessionIds),
    fetchChildRowsInChunks('session_pause_intervals', sessionIds),
    fetchChildRowsInChunks('session_transfers', sessionIds),
    sessionIds.length ? fetchSessionBillsBySessionIds(sessionIds) : Promise.resolve([] as SessionBill[]),
    completedSessionIds.length ? fetchPendingFoodBillsBySessionIds(completedSessionIds) : Promise.resolve([] as SessionPendingFoodBill[]),
    completedSessionIds.length ? fetchUnbilledFoodSessionIds(completedSessionIds) : Promise.resolve([] as string[]),
  ]);

  const extBySession = new Map<string, JsonRecord[]>();
  for (const item of extensions) {
    const sid = stringValue(item.session_id);
    if (sid) extBySession.set(sid, [...(extBySession.get(sid) || []), item]);
  }
  const changesBySession = new Map<string, JsonRecord[]>();
  for (const item of changes) {
    const sid = stringValue(item.session_id);
    if (sid) changesBySession.set(sid, [...(changesBySession.get(sid) || []), item]);
  }
  const pausesBySession = new Map<string, JsonRecord[]>();
  for (const item of pauses) {
    const sid = stringValue(item.session_id);
    if (sid) pausesBySession.set(sid, [...(pausesBySession.get(sid) || []), item]);
  }
  const transfersBySession = new Map<string, JsonRecord[]>();
  for (const item of transfers) {
    const sid = stringValue(item.session_id);
    if (sid) transfersBySession.set(sid, [...(transfersBySession.get(sid) || []), item]);
  }

  const billBySessionId = new Map<string, SessionBill>(sessionBills.map((bill) => [bill.sessionId, bill]));
  const pendingBySessionId = new Map<string, SessionPendingFoodBill>(
    pendingFoodBills.map((pending) => [pending.sessionId, pending]),
  );
  const unbilledFoodSet = new Set(unbilledFoodSessionIds);
  const completedSessionIdSet = new Set(sessionIds);

  const mappedSessions = sessionRows.map((row) => {
    const id = stringValue(row.id);
    const bill = billBySessionId.get(id) ?? null;
    const pending = bill ? null : (pendingBySessionId.get(id) ?? null);
    const hydrated: JsonRecord = {
      ...row,
      extensions: extBySession.get(id) || [],
      playerChanges: changesBySession.get(id) || [],
      pauseIntervals: pausesBySession.get(id) || [],
      transfers: transfersBySession.get(id) || [],
      sessionBill: bill,
      pendingFoodBill: pending,
      hasUnbilledFood: !bill && (unbilledFoodSet.has(id) || pending?.status === 'PENDING_PRICE_APPROVAL'),
    };
    const session = mapSession(hydrated, stationById.get(stringValue(row.station_id)));
    return historyRecordFromSession(session, stationById.get(session.stationId));
  });

  const mappedCancelledBookings = cancelledBookingRows
    .filter((row) => {
      const linkedSessionId = nullableString(row.session_id);
      return !linkedSessionId || !completedSessionIdSet.has(linkedSessionId);
    })
    .map((row) => {
      const booking = mapBooking(row, stationById.get(stringValue(row.station_id)));
      return historyRecordFromCancelledBooking(booking, stationById.get(booking.stationId));
    });

  const records = [...mappedSessions, ...mappedCancelledBookings];
  await upsertHistoryRecords(records as unknown as JsonRecord[]);
  return records;
}

function normalizeHistoryParams(params: HistoryFilterParams = {}): Required<Pick<HistoryFilterParams, 'dateRange' | 'stationId' | 'mode' | 'status' | 'customer' | 'page' | 'limit'>> & Pick<HistoryFilterParams, 'startDate' | 'endDate'> {
  return {
    dateRange: params.dateRange || 'today',
    startDate: params.startDate?.trim() || undefined,
    endDate: params.endDate?.trim() || undefined,
    stationId: params.stationId?.trim() || 'ALL',
    mode: params.mode?.trim() || 'ALL',
    status: params.status || 'ALL',
    customer: params.customer || '',
    page: Math.max(1, Math.floor(params.page || 1)),
    limit: Math.max(1, Math.min(200, Math.floor(params.limit || 10))),
  };
}

const historyBundleRequests = new Map<string, Promise<HistoryBundleResult>>();

async function loadOfflineHistoryBundle(params: HistoryFilterParams): Promise<HistoryBundleResult> {
  const cachedRaw = await readRecords<HistoryRecord & JsonRecord>('history');
  const cachedRecords = cachedRaw.map((item) => normalizeHistoryRecord(item as JsonRecord));
  return paginateHistoryGroups(filterHistoryRecords(cachedRecords, params), params);
}

export async function fetchHistoryBundle(params: HistoryFilterParams = {}): Promise<HistoryBundleResult> {
  const normalized = normalizeHistoryParams(params);
  if (isBrowserOffline()) {
    return loadOfflineHistoryBundle(normalized);
  }

  const key = JSON.stringify(normalized);
  const existing = historyBundleRequests.get(key);
  if (existing) return existing;

  const request = (async (): Promise<HistoryBundleResult> => {
    try {
      const rpcRes = await supabase.rpc('rd_get_history_data', { p_params: normalized });
      if (rpcRes.error) {
        const msg = (rpcRes.error.message || '').toLowerCase();
        const isMissingRpc = rpcRes.error.code === 'PGRST202' || msg.includes('could not find the function') || msg.includes('does not exist');
        if (!isMissingRpc) {
          throw new Error(rpcRes.error.message);
        }
        const fallbackRecords = await fetchBoundedPostgrestHistoryRecords(normalized);
        return paginateHistoryGroups(filterHistoryRecords(fallbackRecords, normalized), normalized);
      }

      const raw = asRecord(rpcRes.data);
      const groups = asRecords(raw.groups).map(normalizeHistoryGroup);
      const records = groups.flatMap((group) => group.records);
      const summaryRaw = asRecord(raw.summary);
      const completedCount = numberValue(summaryRaw.completedCount);
      const cancelledCount = numberValue(summaryRaw.cancelledCount);
      const totalSessions = numberValue(summaryRaw.totalSessions, completedCount + cancelledCount);
      const limit = Math.max(1, numberValue(raw.limit, normalized.limit));
      const page = Math.max(1, numberValue(raw.page, normalized.page));
      const total = Math.max(0, numberValue(raw.total, groups.length));
      const totalPages = Math.max(1, numberValue(raw.totalPages, Math.ceil(total / limit)));

      await upsertHistoryRecords(records as unknown as JsonRecord[]);

      return {
        groups,
        records,
        total,
        page,
        limit,
        totalPages,
        summary: {
          totalSessions,
          completedCount,
          cancelledCount,
        },
      };
    } catch (error) {
      if (isNetworkError(error)) {
        return loadOfflineHistoryBundle(normalized);
      }
      throw error;
    }
  })().finally(() => {
    historyBundleRequests.delete(key);
  });

  historyBundleRequests.set(key, request);
  return request;
}

export async function fetchHistoryList(params: HistoryFilterParams = {}): Promise<PaginatedHistoryResponse> {
  const { groups, records, total, page, limit, totalPages } = await fetchHistoryBundle(params);
  return { groups, records, total, page, limit, totalPages };
}

export async function fetchHistorySummary(params: HistoryFilterParams = {}): Promise<HistorySummary> {
  const { summary } = await fetchHistoryBundle(params);
  return summary;
}

export async function fetchHistoryDetail(id: string): Promise<HistoryRecord> {
  const trimmed = id.trim();
  if (!trimmed) throw new CloudOperationError('History record not found.');
  if (isBrowserOffline()) {
    const cachedRaw = await readRecords<HistoryRecord & JsonRecord>('history');
    const cached = cachedRaw.map((item) => normalizeHistoryRecord(item as JsonRecord));
    const found = cached.find((item) => item.id === trimmed || item.sessionId === trimmed || item.bookingId === trimmed);
    if (!found) throw new CloudOperationError('History record not found.');
    return found;
  }

  try {
    const rpcRes = await supabase.rpc('rd_get_history_detail', { p_id: trimmed });
    if (rpcRes.error) {
      const msg = (rpcRes.error.message || '').toLowerCase();
      const isMissingRpc = rpcRes.error.code === 'PGRST202' || msg.includes('could not find the function') || msg.includes('does not exist');
      if (!isMissingRpc) {
        throw new Error(rpcRes.error.message);
      }
      const records = await fetchBoundedPostgrestHistoryRecords({ dateRange: 'thismonth' });
      const found = records.find((item) => item.id === trimmed || item.sessionId === trimmed || item.bookingId === trimmed);
      if (!found) throw new CloudOperationError('History record not found.');
      return found;
    }

    const raw = asRecord(rpcRes.data);
    if (Object.keys(raw).length === 0) {
      throw new CloudOperationError('History record not found.');
    }
    const detail = normalizeHistoryRecord(raw);
    await upsertHistoryRecords([detail as unknown as JsonRecord]);
    return detail;
  } catch (error) {
    if (isNetworkError(error)) {
      const cachedRaw = await readRecords<HistoryRecord & JsonRecord>('history');
      const cached = cachedRaw.map((item) => normalizeHistoryRecord(item as JsonRecord));
      const found = cached.find((item) => item.id === trimmed || item.sessionId === trimmed || item.bookingId === trimmed);
      if (found) return found;
    }
    throw error;
  }
}

export async function fetchRecentActivity(limit = 5): Promise<RecentActivityItem[]> {
  const safeLimit = Math.max(1, Math.floor(limit));
  const { records } = await fetchHistoryBundle({
    dateRange: 'last7days',
    page: 1,
    limit: safeLimit,
  });
  return records.slice(0, safeLimit).map((record) => ({
    id: record.id,
    completedAt: record.completedAt,
    timeFormatted: new Date(record.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    customerName: record.customerName,
    stationName: record.stationName,
    durationMinutes: record.durationMinutes,
    mode: record.mode,
  }));
}

function conflictEntityFromBooking(booking: BookingRecord): ConflictEntity {
  return {
    id: booking.id,
    type: 'BOOKING',
    name: booking.customerName,
    phone: booking.customerPhone,
    stationId: booking.stationId,
    stationName: booking.stationName,
    timeRange: `${new Date(booking.scheduledStartTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${new Date(booking.scheduledEndTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    startTime: booking.scheduledStartTime,
    endTime: booking.scheduledEndTime,
    playerCount: booking.playerCount,
    status: booking.status,
  };
}

function conflictEntityFromSession(session: GameSession): ConflictEntity {
  return {
    id: session.id,
    type: 'SESSION',
    name: session.customerName,
    phone: session.customerPhone,
    stationId: session.stationId,
    stationName: session.stationName,
    timeRange: `${new Date(session.actualStartTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${session.currentEndTime ? new Date(session.currentEndTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Open'}`,
    startTime: session.actualStartTime,
    endTime: session.currentEndTime,
    playerCount: session.playerCount,
    status: session.status,
  };
}

function overlapMinutes(aStart: string, aEnd: string, bStart: string, bEnd: string): number {
  const start = Math.max(new Date(aStart).getTime(), new Date(bStart).getTime());
  const end = Math.min(new Date(aEnd).getTime(), new Date(bEnd).getTime());
  return Math.max(0, Math.floor((end - start) / 60_000));
}

export async function fetchConflictsApi(): Promise<BookingConflictRecord[]> {
  const snapshot = await getSnapshot();
  const conflicts: BookingConflictRecord[] = [];
  const bookings = snapshot.bookings.filter((booking) => ['SCHEDULED', 'READY', 'ACTIVE'].includes(booking.status));
  for (let index = 0; index < bookings.length; index += 1) {
    for (let otherIndex = index + 1; otherIndex < bookings.length; otherIndex += 1) {
      const left = bookings[index];
      const right = bookings[otherIndex];
      const overlap = left.stationId === right.stationId ? overlapMinutes(left.scheduledStartTime, left.scheduledEndTime, right.scheduledStartTime, right.scheduledEndTime) : 0;
      if (overlap <= 0) continue;
      conflicts.push({
        id: `booking-${left.id}-${right.id}`,
        stationId: left.stationId,
        stationName: left.stationName,
        stationLabel: left.stationLabel,
        conflictType: 'BOOKING_VS_BOOKING',
        entityA: conflictEntityFromBooking(left),
        entityB: conflictEntityFromBooking(right),
        overlapMinutes: overlap,
        warning: 'Bookings overlap on the same setup.',
        createdAt: left.updatedAt,
      });
    }
  }
  for (const session of snapshot.sessions.filter((item) => ['active', 'paused'].includes(item.status) && item.currentEndTime)) {
    for (const booking of bookings.filter((item) => item.stationId === session.stationId && item.id !== session.bookingId)) {
      const overlap = overlapMinutes(session.actualStartTime, session.currentEndTime, booking.scheduledStartTime, booking.scheduledEndTime);
      if (overlap <= 0) continue;
      conflicts.push({
        id: `session-${session.id}-${booking.id}`,
        stationId: session.stationId,
        stationName: session.stationName,
        stationLabel: session.stationLabel,
        conflictType: 'SESSION_VS_BOOKING',
        entityA: conflictEntityFromSession(session),
        entityB: conflictEntityFromBooking(booking),
        overlapMinutes: overlap,
        warning: 'Live session overlaps an upcoming booking.',
        createdAt: session.updatedAt,
      });
    }
  }
  await cacheRecords('conflicts', conflicts as unknown as JsonRecord[]);
  return conflicts;
}

export async function fetchTodayTimeline(): Promise<TimelineItem[]> {
  const snapshot = await getSnapshot();
  const day = getOperatingBusinessDateStr();
  return [
    ...snapshot.sessions.filter((session) => getOperatingBusinessDateStr(session.startTime || session.actualStartTime) === day || ['active', 'paused'].includes(session.status)).map((session) => ({
      id: session.id,
      type: 'SESSION' as const,
      stationId: session.stationId,
      stationName: session.stationName,
      customerName: session.customerName,
      startTime: session.actualStartTime,
      endTime: session.currentEndTime || session.endTime,
      status: session.status,
      playerCount: session.playerCount,
    })),
    ...snapshot.bookings.filter((booking) => (booking.scheduledDate === day || getOperatingBusinessDateStr(booking.scheduledStartTime) === day) && ['SCHEDULED', 'READY'].includes(booking.status)).map((booking) => ({
      id: booking.id,
      type: 'BOOKING' as const,
      stationId: booking.stationId,
      stationName: booking.stationName,
      customerName: booking.customerName,
      startTime: booking.scheduledStartTime,
      endTime: booking.scheduledEndTime,
      status: booking.status,
      playerCount: booking.playerCount,
    })),
  ].sort((left, right) => left.startTime.localeCompare(right.startTime));
}

export async function getOfflineQueueState(): Promise<OfflineMutation[]> {
  return readOfflineMutations();
}

export interface SyncConflictLogRecord {
  readonly id: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly conflictType: string;
  readonly status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
  readonly localPayload: Record<string, unknown>;
  readonly authoritativePayload: Record<string, unknown>;
}

export async function fetchSyncConflictLogsApi(): Promise<SyncConflictLogRecord[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await supabase
    .from('sync_conflicts')
    .select(
      'id, entity_type, entity_id, conflict_type, status, created_at, resolved_at, resolution, local_payload, authoritative_payload',
    )
    .order('created_at', { ascending: false })
    .limit(50);

  if (error || !Array.isArray(data)) {
    throw new Error(error?.message || 'Unable to load conflict history log.');
  }

  return data.map((row) => {
    const rec = row as Record<string, unknown>;
    const rawStatus = String(rec.status || 'OPEN').toUpperCase();
    const status: SyncConflictLogRecord['status'] =
      rawStatus === 'RESOLVED' || rawStatus === 'DISMISSED' ? rawStatus : 'OPEN';
    return {
      id: String(rec.id || ''),
      entityType: String(rec.entity_type || 'BOOKING'),
      entityId: rec.entity_id ? String(rec.entity_id) : null,
      conflictType: String(rec.conflict_type || 'BOOKING_VS_BOOKING'),
      status,
      createdAt: String(rec.created_at || ''),
      resolvedAt: rec.resolved_at ? String(rec.resolved_at) : null,
      resolution: rec.resolution ? String(rec.resolution) : null,
      localPayload:
        rec.local_payload && typeof rec.local_payload === 'object'
          ? (rec.local_payload as Record<string, unknown>)
          : {},
      authoritativePayload:
        rec.authoritative_payload && typeof rec.authoritative_payload === 'object'
          ? (rec.authoritative_payload as Record<string, unknown>)
          : {},
    };
  });
}

export async function resolveSyncConflictApi(params: {
  readonly conflictId: string;
  readonly status: 'RESOLVED' | 'DISMISSED';
  readonly resolution?: string;
}): Promise<SyncConflictLogRecord> {
  const { data, error } = await supabase.rpc('rd_resolve_sync_conflict', {
    p_conflict_id: params.conflictId,
    p_status: params.status,
    p_resolution: params.resolution ?? null,
  });
  if (error) {
    throw new Error(error.message || 'Unable to update conflict status.');
  }
  const obj = (data || {}) as Record<string, unknown>;
  const conflict = (obj.conflict || {}) as Record<string, unknown>;
  const rawStatus = String(conflict.status || params.status).toUpperCase();
  return {
    id: String(conflict.id || params.conflictId),
    entityType: String(conflict.entityType || 'BOOKING'),
    entityId: conflict.entityId ? String(conflict.entityId) : null,
    conflictType: String(conflict.conflictType || 'BOOKING_VS_BOOKING'),
    status: rawStatus === 'DISMISSED' ? 'DISMISSED' : 'RESOLVED',
    createdAt: String(conflict.createdAt || ''),
    resolvedAt: conflict.resolvedAt ? String(conflict.resolvedAt) : null,
    resolution: conflict.resolution ? String(conflict.resolution) : null,
    localPayload: {},
    authoritativePayload: {},
  };
}
