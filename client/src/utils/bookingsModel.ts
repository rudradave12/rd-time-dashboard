import {
  INITIAL_PRICING_RULES,
  INITIAL_STATIONS,
  getPublicSetupName,
  type BookingFoodMenuItem,
  type BookingFoodSelection,
  type BookingPaymentStatus,
  type BookingRecord,
  type ConsolidatedSessionFoodSummary,
  type GameSession,
  type SessionBill,
} from '@rd-dashboard/shared';
import {
  normalizeBookingFoodSelections,
  selectCanonicalGroupBookingLead,
} from './bookingEnhancements';
import {
  formatClockTime12,
  formatDurationHumanFriendly,
  getOperatingBusinessDateStr,
  validateBookingOperatingHours,
} from './timeFormat';
import {
  checkSlotAvailability,
  getUpcomingBookingGapConstraint,
  SETUP_CAPACITY_REGISTRY,
} from './availabilityEngine';
import {
  formatSessionDuration,
  formatSessionMinutesSeconds,
  getSessionTiming,
} from './sessionTiming';
import {
  readCurrentLiveGamingRates,
  resolveLiveHourlyRateInr,
  type GamingRateRuleRecord,
} from './gamingRatesModel';

export type BookingDashboardFilter =
  | 'ALL'
  | 'UPCOMING'
  | 'READY'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED';

export interface BookingFoodCatalogPricedItem extends BookingFoodMenuItem {
  readonly priceConfigured: boolean;
  readonly priceInr: number | null;
  readonly description?: string | null;
  readonly imageUrl?: string | null;
  readonly imagePosition?: 'center' | 'top' | 'bottom' | 'left' | 'right';
  readonly imageFit?: 'cover' | 'contain';
  readonly stockQuantity?: number | null;
}

export interface BookingFoodLineSummary {
  readonly itemId: string;
  readonly name: string;
  readonly categoryName: string;
  readonly itemType: 'FOOD' | 'ADD_ON';
  readonly quantity: number;
  readonly unitPriceInr: number | null;
  readonly lineTotalInr: number | null;
  readonly isPriced: boolean;
}

export interface BookingFoodSummary {
  readonly lines: readonly BookingFoodLineSummary[];
  readonly itemCount: number;
  readonly totalQuantity: number;
  readonly pricedSubtotalInr: number;
  readonly hasUnpricedItems: boolean;
  readonly allPriced: boolean;
}

export interface BookingBillingSummary {
  readonly gamingChargeInr: number;
  readonly foodSubtotalInr: number;
  readonly hasUnpricedFood: boolean;
  readonly estimatedTotalInr: number;
  readonly advancePaidInr: number;
  readonly remainingBalanceInr: number;
  readonly paymentStatus: BookingPaymentStatus;
  readonly isBilledFinal: boolean;
  readonly billNumber: string | null;
}

export type BookingTimelinePhase =
  | 'UPCOMING'
  | 'READY'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED';

export interface BookingTimeProgressModel {
  readonly phase: BookingTimelinePhase;
  readonly startTimeLabel: string;
  readonly endTimeLabel: string;
  readonly dateLabel: string;
  readonly durationLabel: string;
  readonly statusHeadline: string;
  readonly countdownLabel: string;
  readonly rightMetaLabel: string;
  /** 0 to 100. Strictly derived from real clock / real status—never arbitrary. */
  readonly progressPercent: number;
  readonly isOverdueStart: boolean;
}

export interface BookingMilestoneItem {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly timestampLabel: string | null;
  readonly state: 'completed' | 'current' | 'upcoming' | 'cancelled';
}

export interface BookingFoodOrderStatusInfo {
  readonly label: string;
  readonly detail: string;
  readonly tone: 'neutral' | 'scheduled' | 'active' | 'billed' | 'cancelled';
}

export interface BookingDisplayGroup {
  readonly key: string;
  readonly groupId: string | null;
  readonly primary: BookingRecord;
  readonly bookings: readonly BookingRecord[];
  readonly movableBookings: readonly BookingRecord[];
  readonly totalPlayers: number;
  readonly stationSummary: string;
  readonly primaryStatus: BookingRecord['status'];
  readonly foodItems: readonly BookingFoodSelection[];
  readonly paymentStatus: BookingPaymentStatus;
  readonly paidAmountInr: number | null;
}

export interface BookingsDashboardKpis {
  readonly totalUpcoming: number;
  readonly scheduledCount: number;
  readonly readyCount: number;
  readonly activeCount: number;
  readonly completedCount: number;
  readonly todayCount: number;
  readonly withFoodCount: number;
}

export type BookingSetupCategoryFilter =
  | 'ALL'
  | '32_ps4'
  | '50_ps4'
  | '50_ps5'
  | '65_ps5'
  | 'pc_pro'
  | 'pc_reg';

export interface BookingSetupCategoryTab {
  readonly id: BookingSetupCategoryFilter;
  readonly label: string;
}

export const BOOKING_SETUP_CATEGORY_TABS: readonly BookingSetupCategoryTab[] = [
  { id: 'ALL', label: 'All Setups' },
  { id: '32_ps4', label: '32" PS4' },
  { id: '50_ps4', label: '50" PS4' },
  { id: '50_ps5', label: '50" PS5' },
  { id: '65_ps5', label: '65" PS5' },
  { id: 'pc_pro', label: 'Pro PC' },
  { id: 'pc_reg', label: 'Regular PC' },
];

export function isProPcSetupRule(rule: { id: string; name: string; category: string }): boolean {
  return rule.category === 'pc' && (rule.id === 'pc-01' || rule.id === 'pc-02' || rule.name.toUpperCase().startsWith('PRO PC'));
}

export function matchesBookingSetupCategory(
  rule: { id: string; name: string; category: string },
  filter: BookingSetupCategoryFilter,
): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'pc_pro') return isProPcSetupRule(rule);
  if (filter === 'pc_reg') return rule.category === 'pc' && !isProPcSetupRule(rule);
  return rule.category === filter;
}

export interface AutomaticTodayScheduleResult {
  readonly valid: boolean;
  readonly todayDateStr: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly startIso: string;
  readonly endIso: string;
  readonly startTimeLabel: string;
  readonly endTimeLabel: string;
  readonly dateLabel: string;
  readonly durationMinutes: number;
  readonly durationLabel: string;
  readonly isImmediate: boolean;
  readonly shiftedDueToConflict: boolean;
  readonly scheduleNote: string;
  readonly errorReason: string | null;
}

export interface LiveBookingTimerState {
  readonly isRunning: boolean;
  readonly isPaused: boolean;
  readonly isOverdue: boolean;
  readonly remainingClockText: string;
  readonly elapsedClockText: string;
  readonly overtimeLabel: string | null;
  readonly actualStartLabel: string;
  readonly expectedEndLabel: string;
  readonly totalDurationLabel: string;
  readonly progressPercent: number;
  readonly statusBadgeText: string;
}

const STATION_BY_ID = new Map(INITIAL_STATIONS.map((s) => [s.id, s]));

/**
 * Resolves the authoritative RD hourly rate for a setup + player count using
 * live edited gaming rates (falling back to default RD tariffs when unedited).
 */
export function resolveSetupHourlyRateInr(
  stationId: string,
  playerCount: number,
  setupTypeId?: string | null,
  customRates?: readonly GamingRateRuleRecord[],
): number {
  const station = STATION_BY_ID.get(stationId);
  const resolvedTypeId =
    stationId === '32-ps4-d'
      ? 'tv50_ps4'
      : setupTypeId || station?.setupTypeId || '';
  const activeRates = customRates ?? readCurrentLiveGamingRates();
  if (activeRates.length > 0) {
    return resolveLiveHourlyRateInr(stationId, playerCount, activeRates, resolvedTypeId);
  }

  const clampedPlayers = Math.max(1, Math.trunc(playerCount || 1));
  const exactRule = INITIAL_PRICING_RULES.find(
    (rule) => rule.setupTypeId === resolvedTypeId && rule.playerCount === clampedPlayers,
  );
  if (exactRule) return exactRule.hourlyRate;

  const fallbackTypeRule = INITIAL_PRICING_RULES.find(
    (rule) => rule.setupTypeId === resolvedTypeId,
  );
  if (fallbackTypeRule) return fallbackTypeRule.hourlyRate;

  if (station?.hourlyRate) return station.hourlyRate;
  return 100;
}

/**
 * Computes gaming reservation charge in whole INR for a setup allocation and duration.
 */
export function calculateSetupGamingChargeInr(
  stationId: string,
  playerCount: number,
  durationMinutes: number,
  setupTypeId?: string | null,
  customRates?: readonly GamingRateRuleRecord[],
): number {
  const safeMinutes = Math.max(0, Number.isFinite(durationMinutes) ? durationMinutes : 0);
  if (safeMinutes === 0) return 0;
  const hourlyRate = resolveSetupHourlyRateInr(stationId, playerCount, setupTypeId, customRates);
  return Math.round((hourlyRate * safeMinutes) / 60);
}

/**
 * Formats integer INR currency cleanly in en-IN locale.
 */
export function formatInrAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₹${safe.toLocaleString('en-IN')}`;
}

/**
 * Resolves the customer display/saved name for an Advanced Booking.
 * Never falls back to a staff account name; uses 'Customer' whenever absent or blank.
 */
export function resolveBookingCustomerName(rawName?: string | null): string {
  const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
  return trimmed.length > 0 ? trimmed : 'Customer';
}

/**
 * Builds an itemized food summary by matching saved booking food selections against
 * real catalog prices (when available). Never invents prices for unconfigured items.
 */
export function buildBookingFoodSummary(
  rawFoodItems: readonly BookingFoodSelection[] | undefined,
  catalogPriceMap?: ReadonlyMap<string, { priceInr: number | null; categoryName?: string; itemType?: 'FOOD' | 'ADD_ON' }>,
): BookingFoodSummary {
  const normalized = normalizeBookingFoodSelections(rawFoodItems);
  let totalQuantity = 0;
  let pricedSubtotalInr = 0;
  let hasUnpricedItems = false;

  const lines: BookingFoodLineSummary[] = normalized.map((entry) => {
    const key = entry.itemId.trim().toLowerCase();
    const meta = catalogPriceMap?.get(key);
    const unitPriceInr =
      meta && typeof meta.priceInr === 'number' && Number.isFinite(meta.priceInr) && meta.priceInr > 0
        ? Math.trunc(meta.priceInr)
        : null;
    const isPriced = unitPriceInr !== null;
    const lineTotalInr = isPriced ? unitPriceInr * entry.quantity : null;

    totalQuantity += entry.quantity;
    if (lineTotalInr !== null) {
      pricedSubtotalInr += lineTotalInr;
    } else {
      hasUnpricedItems = true;
    }

    return {
      itemId: entry.itemId,
      name: entry.name,
      categoryName: entry.categoryName || meta?.categoryName || (entry.itemType === 'ADD_ON' ? 'Add-on' : 'Food'),
      itemType: entry.itemType || meta?.itemType || 'FOOD',
      quantity: entry.quantity,
      unitPriceInr,
      lineTotalInr,
      isPriced,
    };
  });

  return {
    lines,
    itemCount: lines.length,
    totalQuantity,
    pricedSubtotalInr,
    hasUnpricedItems,
    allPriced: lines.length > 0 && !hasUnpricedItems,
  };
}

/**
 * Computes itemized gaming + food + advance balance summary for a booking or linked group.
 * If a finalized SessionBill exists, uses the authoritative billed amounts instead of estimates.
 */
export function computeBookingBillingSummary(
  bookingsInGroup: readonly BookingRecord[],
  catalogPriceMap?: ReadonlyMap<string, { priceInr: number | null; categoryName?: string; itemType?: 'FOOD' | 'ADD_ON' }>,
  sessionBill?: SessionBill | null,
): BookingBillingSummary {
  const lead = selectCanonicalGroupBookingLead(bookingsInGroup) ?? bookingsInGroup[0];
  const paymentStatus: BookingPaymentStatus = lead?.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';
  const advancePaidInr =
    lead?.paidAmountInr !== null && lead?.paidAmountInr !== undefined && Number.isFinite(lead.paidAmountInr)
      ? Math.max(0, Math.trunc(lead.paidAmountInr))
      : 0;

  if (sessionBill) {
    const gaming = Math.max(0, Math.trunc(sessionBill.gameplayAmountInr || sessionBill.gameChargeInr || 0));
    const food = Math.max(0, Math.trunc(sessionBill.foodSubtotalInr || 0));
    const total = Math.max(0, Math.trunc(sessionBill.finalTotalInr || gaming + food));
    return {
      gamingChargeInr: gaming,
      foodSubtotalInr: food,
      hasUnpricedFood: false,
      estimatedTotalInr: total,
      advancePaidInr,
      remainingBalanceInr: Math.max(0, total - advancePaidInr),
      paymentStatus,
      isBilledFinal: true,
      billNumber: sessionBill.billNumber || null,
    };
  }

  const gamingChargeInr = bookingsInGroup.reduce(
    (sum, item) =>
      sum +
      calculateSetupGamingChargeInr(
        item.stationId,
        item.playerCount,
        item.durationMinutes,
        item.setupTypeId,
      ),
    0,
  );
  const foodSummary = buildBookingFoodSummary(lead?.foodItems, catalogPriceMap);
  const estimatedTotalInr = gamingChargeInr + foodSummary.pricedSubtotalInr;

  return {
    gamingChargeInr,
    foodSubtotalInr: foodSummary.pricedSubtotalInr,
    hasUnpricedFood: foodSummary.hasUnpricedItems,
    estimatedTotalInr,
    advancePaidInr,
    remainingBalanceInr: Math.max(0, estimatedTotalInr - advancePaidInr),
    paymentStatus,
    isBilledFinal: false,
    billNumber: null,
  };
}

/**
 * Formats a concise human countdown from milliseconds (e.g. "2h 15m", "24m", "< 1m").
 */
export function formatConciseCountdown(deltaMs: number): string {
  const absMins = Math.floor(Math.abs(deltaMs) / 60_000);
  if (absMins < 1) return '< 1m';
  const days = Math.floor(absMins / (24 * 60));
  const hours = Math.floor((absMins % (24 * 60)) / 60);
  const mins = absMins % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

/**
 * Formats a human-friendly booking date in IST (e.g. "Today · Sun, 13 Dec" or "Mon, 14 Dec").
 */
export function formatBookingDateLabel(isoOrDateStr: string | undefined, nowMs: number = Date.now()): string {
  if (!isoOrDateStr) return 'Scheduled date';
  const parsed = new Date(isoOrDateStr.length === 10 ? `${isoOrDateStr}T12:00:00+05:30` : isoOrDateStr);
  if (Number.isNaN(parsed.getTime())) return isoOrDateStr;

  const targetBiz = getOperatingBusinessDateStr(parsed);
  const todayBiz = getOperatingBusinessDateStr(nowMs);
  const tomorrowBiz = getOperatingBusinessDateStr(nowMs + 24 * 60 * 60 * 1000);

  const shortDate = parsed.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

  if (targetBiz === todayBiz) return `Today · ${shortDate}`;
  if (targetBiz === tomorrowBiz) return `Tomorrow · ${shortDate}`;
  return shortDate;
}

/**
 * Formats a short timestamp in IST for real milestone events (e.g. "13 Dec, 4:15 PM").
 */
export function formatMilestoneTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Computes honest schedule progress & countdown indicators for the charcoal Timeline Card.
 * - Future SCHEDULED: progress tracks real approach within the booking window (createdAt -> startTime),
 *   and countdown shows exact "Starts in Xh Ym".
 * - READY: shows "Ready to start" (or "Start overdue by Xm" if past scheduledStartTime).
 * - ACTIVE: shows real elapsed % of the running session (actualStartTime -> scheduledEndTime / currentEndTime).
 * - COMPLETED: 100% completed.
 * - CANCELLED: 0%, cancelled state.
 */
export function computeBookingTimeProgress(
  booking: BookingRecord,
  nowMs: number = Date.now(),
  linkedSession?: GameSession | null,
): BookingTimeProgressModel {
  const startMs = new Date(booking.scheduledStartTime).getTime();
  const endMs = new Date(booking.scheduledEndTime).getTime();
  const createdMs = new Date(booking.createdAt || booking.scheduledStartTime).getTime();

  const startTimeLabel = formatClockTime12(booking.scheduledStartTime);
  const endTimeLabel = formatClockTime12(booking.scheduledEndTime);
  const dateLabel = formatBookingDateLabel(booking.scheduledStartTime || booking.scheduledDate, nowMs);
  const durationLabel = formatDurationHumanFriendly(booking.durationMinutes || 60);

  if (booking.status === 'CANCELLED') {
    return {
      phase: 'CANCELLED',
      startTimeLabel,
      endTimeLabel,
      dateLabel,
      durationLabel,
      statusHeadline: 'Reservation Cancelled',
      countdownLabel: 'Slot released',
      rightMetaLabel: 'Cancelled',
      progressPercent: 0,
      isOverdueStart: false,
    };
  }

  if (booking.status === 'COMPLETED') {
    return {
      phase: 'COMPLETED',
      startTimeLabel,
      endTimeLabel,
      dateLabel,
      durationLabel,
      statusHeadline: 'Session Completed',
      countdownLabel: 'Finished',
      rightMetaLabel: durationLabel,
      progressPercent: 100,
      isOverdueStart: false,
    };
  }

  if (booking.status === 'ACTIVE') {
    const activeStartMs = linkedSession?.actualStartTime
      ? new Date(linkedSession.actualStartTime).getTime()
      : booking.actualStartTime
        ? new Date(booking.actualStartTime).getTime()
        : startMs;
    const activeEndMs = linkedSession?.currentEndTime
      ? new Date(linkedSession.currentEndTime).getTime()
      : endMs;
    const totalSpan = Math.max(60_000, activeEndMs - activeStartMs);
    const elapsed = Math.max(0, nowMs - activeStartMs);
    const remaining = activeEndMs - nowMs;
    const progressPercent = Math.max(4, Math.min(100, Math.round((elapsed / totalSpan) * 100)));
    const isTimeOver = remaining <= 0;

    return {
      phase: 'ACTIVE',
      startTimeLabel,
      endTimeLabel,
      dateLabel,
      durationLabel,
      statusHeadline: linkedSession?.isPaused ? 'Session Paused' : isTimeOver ? 'Time Over' : 'Session In Play',
      countdownLabel: isTimeOver
        ? `Over by ${formatConciseCountdown(remaining)}`
        : `${formatConciseCountdown(remaining)} left`,
      rightMetaLabel: `${progressPercent}% played`,
      progressPercent,
      isOverdueStart: false,
    };
  }

  const msUntilStart = startMs - nowMs;
  const isOverdueStart = Number.isFinite(msUntilStart) && msUntilStart < -60_000;

  if (booking.status === 'READY' || msUntilStart <= 0) {
    return {
      phase: 'READY',
      startTimeLabel,
      endTimeLabel,
      dateLabel,
      durationLabel,
      statusHeadline: isOverdueStart ? 'Check-in Overdue' : 'Ready to Start',
      countdownLabel: isOverdueStart
        ? `Late by ${formatConciseCountdown(msUntilStart)}`
        : msUntilStart > 60_000
          ? `Starts in ${formatConciseCountdown(msUntilStart)}`
          : 'Slot open now',
      rightMetaLabel: 'Awaiting timer',
      progressPercent: 14,
      isOverdueStart,
    };
  }

  // Upcoming future reservation: real progress from creation time to scheduled start time
  const leadWindowMs = Math.max(30 * 60_000, startMs - createdMs);
  const waitedMs = Math.max(0, nowMs - createdMs);
  const approachPercent = Math.max(8, Math.min(96, Math.round((waitedMs / leadWindowMs) * 100)));

  return {
    phase: 'UPCOMING',
    startTimeLabel,
    endTimeLabel,
    dateLabel,
    durationLabel,
    statusHeadline: 'Scheduled Reservation',
    countdownLabel: `Starts in ${formatConciseCountdown(msUntilStart)}`,
    rightMetaLabel: durationLabel,
    progressPercent: approachPercent,
    isOverdueStart: false,
  };
}

/**
 * Builds reservation timeline milestones strictly from real stored fields and state.
 * Never fabricates timestamps for events that have not occurred.
 */
export function buildBookingMilestones(
  booking: BookingRecord,
  linkedSession?: GameSession | null,
  sessionBill?: SessionBill | null,
): BookingMilestoneItem[] {
  const milestones: BookingMilestoneItem[] = [
    {
      id: 'created',
      label: 'Booking Created',
      detail: `${getPublicSetupName(booking.stationId, booking.stationName)} reserved for ${booking.playerCount}P`,
      timestampLabel: formatMilestoneTimestamp(booking.createdAt),
      state: 'completed',
    },
  ];

  const hasAdvance =
    booking.paymentStatus === 'PAID' ||
    (booking.paidAmountInr !== null && booking.paidAmountInr !== undefined && booking.paidAmountInr > 0);
  if (hasAdvance) {
    milestones.push({
      id: 'advance',
      label: booking.paymentStatus === 'PAID' ? 'Advance Marked Paid' : 'Advance Recorded',
      detail:
        booking.paidAmountInr !== null && booking.paidAmountInr !== undefined
          ? `${formatInrAmount(booking.paidAmountInr)} received at counter`
          : 'Marked as paid at booking',
      timestampLabel: formatMilestoneTimestamp(booking.updatedAt),
      state: 'completed',
    });
  }

  if (booking.status === 'CANCELLED') {
    milestones.push({
      id: 'cancelled',
      label: 'Booking Cancelled',
      detail: 'Reservation released from schedule',
      timestampLabel: formatMilestoneTimestamp(booking.updatedAt),
      state: 'cancelled',
    });
    return milestones;
  }

  const reachedReady =
    booking.status === 'READY' || booking.status === 'ACTIVE' || booking.status === 'COMPLETED';
  milestones.push({
    id: 'ready',
    label: 'Ready for Check-in',
    detail: `Slot opens at ${formatClockTime12(booking.scheduledStartTime)}`,
    timestampLabel: reachedReady ? formatClockTime12(booking.scheduledStartTime) : null,
    state: booking.status === 'READY' ? 'current' : reachedReady ? 'completed' : 'upcoming',
  });

  const reachedActive = booking.status === 'ACTIVE' || booking.status === 'COMPLETED';
  const startedAt = linkedSession?.actualStartTime || booking.actualStartTime || null;
  milestones.push({
    id: 'started',
    label: 'Session Started',
    detail: reachedActive
      ? booking.startMethod === 'AUTO'
        ? 'Timer started automatically'
        : 'Timer started by counter staff'
      : 'Waiting for customer check-in',
    timestampLabel: reachedActive ? formatMilestoneTimestamp(startedAt) : null,
    state: booking.status === 'ACTIVE' ? 'current' : reachedActive ? 'completed' : 'upcoming',
  });

  const completedAt = linkedSession?.finalEndTime || sessionBill?.createdAtIso || (booking.status === 'COMPLETED' ? booking.updatedAt : null);
  milestones.push({
    id: 'completed',
    label: 'Session Completed',
    detail:
      booking.status === 'COMPLETED'
        ? sessionBill?.billNumber
          ? `Closed & billed (${sessionBill.billNumber})`
          : 'Playing slot completed'
        : `Scheduled end at ${formatClockTime12(booking.scheduledEndTime)}`,
    timestampLabel: booking.status === 'COMPLETED' ? formatMilestoneTimestamp(completedAt) : null,
    state: booking.status === 'COMPLETED' ? 'completed' : 'upcoming',
  });

  return milestones;
}

/**
 * Derives an honest food pre-order status strictly from actual booking/session/bill state.
 * Never fabricates kitchen preparation steps that the database does not track.
 */
export function resolveBookingFoodOrderStatus(
  booking: BookingRecord,
  foodCount: number,
  consolidatedFood?: ConsolidatedSessionFoodSummary | null,
  sessionBill?: SessionBill | null,
): BookingFoodOrderStatusInfo {
  if (foodCount <= 0) {
    return {
      label: 'No Food Added',
      detail: 'No pre-ordered items linked to this reservation.',
      tone: 'neutral',
    };
  }

  if (booking.status === 'CANCELLED') {
    return {
      label: 'Cancelled with Booking',
      detail: 'Pre-ordered food was cancelled when the reservation was released.',
      tone: 'cancelled',
    };
  }

  if (sessionBill?.billNumber) {
    return {
      label: `Billed · ${sessionBill.billNumber}`,
      detail: 'Consolidated into the finalized Session Bill without duplicate charges.',
      tone: 'billed',
    };
  }

  if (consolidatedFood?.bookingFoodAlreadyClaimedByBillNumber) {
    return {
      label: `Claimed · ${consolidatedFood.bookingFoodAlreadyClaimedByBillNumber}`,
      detail: 'Pre-ordered food has already been claimed on the group Session Bill.',
      tone: 'billed',
    };
  }

  if (booking.status === 'ACTIVE' || booking.sessionId) {
    return {
      label: 'Linked to Active Session',
      detail: 'Carried into the running session food tally for single consolidated billing.',
      tone: 'active',
    };
  }

  return {
    label: 'Scheduled Pre-order',
    detail: 'Saved with this reservation. Transfers automatically once the session timer starts.',
    tone: 'scheduled',
  };
}

const STATUS_PRIORITY: Record<BookingRecord['status'], number> = {
  READY: 0,
  ACTIVE: 1,
  SCHEDULED: 2,
  COMPLETED: 3,
  CANCELLED: 4,
};

/**
 * Groups individual BookingRecords that share a `groupId` into clean display units
 * while keeping single-setup bookings standalone.
 */
export function groupBookingsForDisplay(bookings: readonly BookingRecord[]): BookingDisplayGroup[] {
  const byKey = new Map<string, BookingRecord[]>();
  for (const booking of bookings) {
    const key = booking.groupId ? `group:${booking.groupId}` : `single:${booking.id}`;
    const list = byKey.get(key) || [];
    list.push(booking);
    byKey.set(key, list);
  }

  const groups: BookingDisplayGroup[] = [];
  for (const [key, items] of byKey.entries()) {
    const sortedItems = [...items].sort((a, b) => a.stationName.localeCompare(b.stationName));
    const primary = selectCanonicalGroupBookingLead(sortedItems) ?? sortedItems[0];
    const movableBookings = sortedItems.filter(
      (item) => item.status === 'SCHEDULED' || item.status === 'READY',
    );
    const totalPlayers = sortedItems.reduce((sum, item) => sum + Math.max(1, item.playerCount || 1), 0);
    const stationNames = sortedItems.map((item) => getPublicSetupName(item.stationId, item.stationName));
    const stationSummary =
      stationNames.length <= 2
        ? stationNames.join(' + ')
        : `${stationNames[0]} + ${stationNames.length - 1} more`;

    const primaryStatus = [...sortedItems].sort(
      (a, b) => STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status],
    )[0].status;

    groups.push({
      key,
      groupId: primary.groupId || null,
      primary,
      bookings: sortedItems,
      movableBookings,
      totalPlayers,
      stationSummary,
      primaryStatus,
      foodItems: normalizeBookingFoodSelections(primary.foodItems),
      paymentStatus: primary.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID',
      paidAmountInr: primary.paidAmountInr ?? null,
    });
  }

  return groups.sort((a, b) => {
    const pDiff = STATUS_PRIORITY[a.primaryStatus] - STATUS_PRIORITY[b.primaryStatus];
    if (pDiff !== 0) return pDiff;
    return (
      new Date(a.primary.scheduledStartTime).getTime() -
      new Date(b.primary.scheduledStartTime).getTime()
    );
  });
}

/**
 * Computes honest overview KPIs across grouped reservations.
 */
export function computeBookingsDashboardKpis(
  bookings: readonly BookingRecord[],
  nowMs: number = Date.now(),
): BookingsDashboardKpis {
  const groups = groupBookingsForDisplay(bookings);
  const todayBiz = getOperatingBusinessDateStr(nowMs);

  let scheduledCount = 0;
  let readyCount = 0;
  let activeCount = 0;
  let completedCount = 0;
  let todayCount = 0;
  let withFoodCount = 0;

  for (const group of groups) {
    if (group.primaryStatus === 'SCHEDULED') scheduledCount += 1;
    if (group.primaryStatus === 'READY') readyCount += 1;
    if (group.primaryStatus === 'ACTIVE') activeCount += 1;
    if (group.primaryStatus === 'COMPLETED') completedCount += 1;

    const bizDate =
      group.primary.businessDate ||
      (group.primary.scheduledStartTime
        ? getOperatingBusinessDateStr(group.primary.scheduledStartTime)
        : group.primary.scheduledDate);
    if (bizDate === todayBiz && group.primaryStatus !== 'CANCELLED') {
      todayCount += 1;
    }

    if (group.foodItems.length > 0 && group.primaryStatus !== 'CANCELLED') {
      withFoodCount += 1;
    }
  }

  return {
    totalUpcoming: scheduledCount + readyCount,
    scheduledCount,
    readyCount,
    activeCount,
    completedCount,
    todayCount,
    withFoodCount,
  };
}

/**
 * Filters grouped bookings by status tab, search query, and optional date filter.
 */
export function filterBookingGroups(
  groups: readonly BookingDisplayGroup[],
  options: {
    statusFilter: BookingDashboardFilter;
    searchQuery?: string;
    dateFilter?: string; // '' | 'TODAY' | 'YYYY-MM-DD'
    nowMs?: number;
  },
): BookingDisplayGroup[] {
  const query = (options.searchQuery || '').trim().toLowerCase();
  const dateFilter = (options.dateFilter || '').trim();
  const todayBiz = getOperatingBusinessDateStr(options.nowMs ?? Date.now());

  return groups.filter((group) => {
    if (options.statusFilter === 'UPCOMING') {
      if (group.primaryStatus !== 'SCHEDULED' && group.primaryStatus !== 'READY') return false;
    } else if (options.statusFilter !== 'ALL') {
      if (group.primaryStatus !== options.statusFilter) return false;
    }

    if (dateFilter) {
      const targetDate = dateFilter === 'TODAY' ? todayBiz : dateFilter;
      const bookingBizDate =
        group.primary.businessDate ||
        (group.primary.scheduledStartTime
          ? getOperatingBusinessDateStr(group.primary.scheduledStartTime)
          : group.primary.scheduledDate);
      if (bookingBizDate !== targetDate) return false;
    }

    if (query) {
      const hay = [
        group.primary.customerName,
        group.primary.customerPhone || '',
        group.primary.tokenDisplay || '',
        group.stationSummary,
        ...group.bookings.map((b) => `${b.stationName} ${b.platform} ${b.setupTitle}`),
        ...group.foodItems.map((f) => f.name),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  });
}

/**
 * Generates clean 30-minute time slot options within RD Game Zone operating hours (10:00 AM - 10:30 PM start).
 */
export function getBookingStartTimeOptions(): Array<{ value: string; label: string; hour24: number; minute: number }> {
  const slots: Array<{ value: string; label: string; hour24: number; minute: number }> = [];
  for (let h = 10; h <= 22; h += 1) {
    for (const m of [0, 30]) {
      if (h === 22 && m > 30) continue;
      const h12 = h % 12 || 12;
      const period = h >= 12 ? 'PM' : 'AM';
      const label = `${h12}:${String(m).padStart(2, '0')} ${period}`;
      const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      slots.push({ value, label, hour24: h, minute: m });
    }
  }
  return slots;
}

const IST_OFFSET_MS = 330 * 60_000;
const AUTO_SLOT_STEP_MS = 5 * 60_000;

/**
 * Returns today's calendar YYYY-MM-DD in Asia/Kolkata (IST) for any timestamp.
 */
export function getIstCalendarDateStr(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTodayOperatingBoundsIst(nowMs: number): {
  todayDateStr: string;
  openMs: number;
  closeMs: number;
} {
  const todayDateStr = getIstCalendarDateStr(nowMs);
  const openMs = new Date(`${todayDateStr}T10:00:00+05:30`).getTime();
  const closeMs = new Date(`${todayDateStr}T23:30:00+05:30`).getTime();
  return { todayDateStr, openMs, closeMs };
}

/**
 * Finds the earliest conflict-free start time TODAY (IST 10:00 AM - 11:30 PM)
 * for a single gaming setup + duration, returning null if no slot remains today.
 */
export function findEarliestAvailableStartTodayForSetup(
  stationId: string,
  durationMinutes: number,
  playerCount: number,
  sessions: readonly GameSession[],
  bookings: readonly BookingRecord[],
  nowMs: number = Date.now(),
  ignoreBookingId?: string,
): { startMs: number; isImmediate: boolean } | null {
  const { openMs, closeMs } = getTodayOperatingBoundsIst(nowMs);
  const safeDuration = Math.max(10, Math.min(300, Math.trunc(durationMinutes || 60)));
  const allowShortGap = safeDuration < 60 || safeDuration % 30 !== 0;
  const durationMs = safeDuration * 60_000;
  const earliestBaseMs = Math.max(openMs, Math.ceil(nowMs / 60_000) * 60_000);
  const latestStartMs = closeMs - durationMs;

  if (earliestBaseMs > latestStartMs) {
    return null;
  }

  // First try immediate start time today
  const immediateEndMs = earliestBaseMs + durationMs;
  const immediateHours = validateBookingOperatingHours(new Date(earliestBaseMs).toISOString(), safeDuration);
  if (immediateHours.valid) {
    const check = checkSlotAvailability(
      stationId,
      earliestBaseMs,
      immediateEndMs,
      sessions as GameSession[],
      bookings as BookingRecord[],
      ignoreBookingId,
      playerCount,
      false,
      nowMs,
      allowShortGap,
      { enforceUpcomingFiveMinBuffer: allowShortGap },
    );
    if (check.available) {
      return { startMs: earliestBaseMs, isImmediate: true };
    }
  }

  // Scan forward strictly within today in 5-minute increments
  const firstStepMs = Math.ceil((earliestBaseMs + 1) / AUTO_SLOT_STEP_MS) * AUTO_SLOT_STEP_MS;
  for (let candidateMs = firstStepMs; candidateMs <= latestStartMs; candidateMs += AUTO_SLOT_STEP_MS) {
    const candidateEndMs = candidateMs + durationMs;
    const hoursCheck = validateBookingOperatingHours(new Date(candidateMs).toISOString(), safeDuration);
    if (!hoursCheck.valid) continue;
    const check = checkSlotAvailability(
      stationId,
      candidateMs,
      candidateEndMs,
      sessions as GameSession[],
      bookings as BookingRecord[],
      ignoreBookingId,
      playerCount,
      false,
      nowMs,
      allowShortGap,
      { enforceUpcomingFiveMinBuffer: allowShortGap },
    );
    if (check.available) {
      return { startMs: candidateMs, isImmediate: false };
    }
  }

  return null;
}

/**
 * Automatically calculates today's reservation start & end time in IST (Asia/Kolkata).
 * - Strictly TODAY ONLY (10:00 AM - 11:30 PM IST); never silently rolls into tomorrow.
 * - Uses immediate valid start time when selected setups are free right now.
 * - Auto-shifts to the earliest valid conflict-free window today when a selected setup is busy.
 * - Returns `{ valid: false }` with an explicit message if no valid window remains today.
 */
export function computeAutomaticTodayBookingSchedule(params: {
  selectedSetups: Record<string, number>;
  durationMinutes: number;
  sessions: readonly GameSession[];
  bookings: readonly BookingRecord[];
  nowMs?: number;
  ignoreBookingId?: string;
  /** Optional anchor ISO when editing an existing booking so its saved start slot is respected first. */
  anchorStartIso?: string | null;
}): AutomaticTodayScheduleResult {
  const nowMs = params.nowMs ?? Date.now();
  const requestedMinutes = Math.trunc(params.durationMinutes || 60);
  const durationMinutes = Math.max(10, Math.min(300, requestedMinutes));
  const isCustomShortGapDuration = durationMinutes < 60 || durationMinutes % 30 !== 0;
  const durationMs = durationMinutes * 60_000;
  const { todayDateStr, openMs, closeMs } = getTodayOperatingBoundsIst(nowMs);
  const earliestBaseMs = Math.max(openMs, Math.ceil(nowMs / 60_000) * 60_000);
  const latestStartMs = closeMs - durationMs;

  const selectedList = Object.entries(params.selectedSetups).filter(
    ([stationId]) => Boolean(SETUP_CAPACITY_REGISTRY[stationId]),
  );
  const selectedStationIds = selectedList.map(([stationId]) => stationId);

  const checkWindowAcrossSelected = (candidateStartMs: number): boolean => {
    const candidateEndMs = candidateStartMs + durationMs;
    const hoursCheck = validateBookingOperatingHours(
      new Date(candidateStartMs).toISOString(),
      durationMinutes,
    );
    if (!hoursCheck.valid) return false;
    const gapConstraint = getUpcomingBookingGapConstraint({
      stationIds: selectedStationIds,
      startMs: candidateStartMs,
      bookings: params.bookings,
      ignoreBookingId: params.ignoreBookingId,
      closeMs,
    });
    if (isCustomShortGapDuration && !gapConstraint.hasUpcomingBooking) {
      return false;
    }
    if (gapConstraint.hasUpcomingBooking && candidateEndMs > gapConstraint.latestPermittedEndMs) {
      return false;
    }
    return selectedList.every(([stationId, players]) =>
      checkSlotAvailability(
        stationId,
        candidateStartMs,
        candidateEndMs,
        params.sessions as GameSession[],
        params.bookings as BookingRecord[],
        params.ignoreBookingId,
        players,
        false,
        nowMs,
        isCustomShortGapDuration,
        {
          hasUpcomingGroupBooking: gapConstraint.hasUpcomingBooking,
          enforceUpcomingFiveMinBuffer: true,
        },
      ).available,
    );
  };

  // Edit mode anchor: preserve saved slot if it is still valid for the new duration & selected setups
  if (params.anchorStartIso) {
    const anchorMs = new Date(params.anchorStartIso).getTime();
    if (Number.isFinite(anchorMs) && checkWindowAcrossSelected(anchorMs)) {
      const anchorEndMs = anchorMs + durationMs;
      const startIso = new Date(anchorMs).toISOString();
      const endIso = new Date(anchorEndMs).toISOString();
      return {
        valid: true,
        todayDateStr: getIstCalendarDateStr(anchorMs),
        startMs: anchorMs,
        endMs: anchorEndMs,
        startIso,
        endIso,
        startTimeLabel: formatClockTime12(startIso),
        endTimeLabel: formatClockTime12(endIso),
        dateLabel: formatBookingDateLabel(startIso, nowMs),
        durationMinutes,
        durationLabel: formatDurationHumanFriendly(durationMinutes),
        isImmediate: false,
        shiftedDueToConflict: false,
        scheduleNote: 'Existing reservation schedule preserved',
        errorReason: null,
      };
    }
  }

  // Check if today's operating window can still accommodate the selected duration at all
  if (earliestBaseMs > latestStartMs) {
    const fallbackStartIso = new Date(Math.min(earliestBaseMs, closeMs)).toISOString();
    const fallbackEndIso = new Date(Math.min(earliestBaseMs, closeMs) + durationMs).toISOString();
    return {
      valid: false,
      todayDateStr,
      startMs: earliestBaseMs,
      endMs: earliestBaseMs + durationMs,
      startIso: fallbackStartIso,
      endIso: fallbackEndIso,
      startTimeLabel: formatClockTime12(fallbackStartIso),
      endTimeLabel: formatClockTime12(fallbackEndIso),
      dateLabel: formatBookingDateLabel(fallbackStartIso, nowMs),
      durationMinutes,
      durationLabel: formatDurationHumanFriendly(durationMinutes),
      isImmediate: false,
      shiftedDueToConflict: false,
      scheduleNote: 'Operating hours closed for this duration today',
      errorReason:
        nowMs >= closeMs
          ? 'RD Game Zone bookings are closed for today (operating hours 10:00 AM – 11:30 PM IST). Bookings do not roll into tomorrow.'
          : `A ${formatDurationHumanFriendly(durationMinutes)} booking cannot finish before 11:30 PM IST today. Choose a shorter duration.`,
    };
  }

  // When no setup is selected yet, return today's immediate valid window
  if (selectedList.length === 0) {
    const startIso = new Date(earliestBaseMs).toISOString();
    const endIso = new Date(earliestBaseMs + durationMs).toISOString();
    const isBeforeOpen = nowMs < openMs;
    return {
      valid: true,
      todayDateStr,
      startMs: earliestBaseMs,
      endMs: earliestBaseMs + durationMs,
      startIso,
      endIso,
      startTimeLabel: formatClockTime12(startIso),
      endTimeLabel: formatClockTime12(endIso),
      dateLabel: formatBookingDateLabel(startIso, nowMs),
      durationMinutes,
      durationLabel: formatDurationHumanFriendly(durationMinutes),
      isImmediate: !isBeforeOpen,
      shiftedDueToConflict: false,
      scheduleNote: isBeforeOpen
        ? 'Opens at 10:00 AM IST today'
        : 'Immediate start available today · IST',
      errorReason: null,
    };
  }

  const isAllAvailableAt = checkWindowAcrossSelected;

  // 1. Check immediate valid start time today
  if (isAllAvailableAt(earliestBaseMs)) {
    const startIso = new Date(earliestBaseMs).toISOString();
    const endIso = new Date(earliestBaseMs + durationMs).toISOString();
    const isBeforeOpen = nowMs < openMs;
    return {
      valid: true,
      todayDateStr,
      startMs: earliestBaseMs,
      endMs: earliestBaseMs + durationMs,
      startIso,
      endIso,
      startTimeLabel: formatClockTime12(startIso),
      endTimeLabel: formatClockTime12(endIso),
      dateLabel: formatBookingDateLabel(startIso, nowMs),
      durationMinutes,
      durationLabel: formatDurationHumanFriendly(durationMinutes),
      isImmediate: !isBeforeOpen,
      shiftedDueToConflict: false,
      scheduleNote: isBeforeOpen
        ? 'First available slot today at 10:00 AM IST'
        : 'Available immediately today · IST',
      errorReason: null,
    };
  }

  // 2. Scan forward strictly within today in 5-minute increments for the earliest conflict-free slot
  const firstStepMs = Math.ceil((earliestBaseMs + 1) / AUTO_SLOT_STEP_MS) * AUTO_SLOT_STEP_MS;
  for (let candidateMs = firstStepMs; candidateMs <= latestStartMs; candidateMs += AUTO_SLOT_STEP_MS) {
    if (isAllAvailableAt(candidateMs)) {
      const startIso = new Date(candidateMs).toISOString();
      const endIso = new Date(candidateMs + durationMs).toISOString();
      return {
        valid: true,
        todayDateStr,
        startMs: candidateMs,
        endMs: candidateMs + durationMs,
        startIso,
        endIso,
        startTimeLabel: formatClockTime12(startIso),
        endTimeLabel: formatClockTime12(endIso),
        dateLabel: formatBookingDateLabel(startIso, nowMs),
        durationMinutes,
        durationLabel: formatDurationHumanFriendly(durationMinutes),
        isImmediate: false,
        shiftedDueToConflict: true,
        scheduleNote: `Auto-scheduled to next free slot today (${formatClockTime12(startIso)})`,
        errorReason: null,
      };
    }
  }

  // 3. No valid slot remains today before 11:30 PM IST
  const fallbackStartIso = new Date(earliestBaseMs).toISOString();
  const fallbackEndIso = new Date(earliestBaseMs + durationMs).toISOString();
  return {
    valid: false,
    todayDateStr,
    startMs: earliestBaseMs,
    endMs: earliestBaseMs + durationMs,
    startIso: fallbackStartIso,
    endIso: fallbackEndIso,
    startTimeLabel: formatClockTime12(fallbackStartIso),
    endTimeLabel: formatClockTime12(fallbackEndIso),
    dateLabel: formatBookingDateLabel(fallbackStartIso, nowMs),
    durationMinutes,
    durationLabel: formatDurationHumanFriendly(durationMinutes),
    isImmediate: false,
    shiftedDueToConflict: false,
    scheduleNote: 'No free slot left today for selected setup(s)',
    errorReason:
      'No valid available slot remains today before 11:30 PM IST for the selected setup(s) and duration. Try another setup or shorter duration.',
  };
}

/**
 * Computes the authoritative live 1-second timer state for an ACTIVE booking,
 * anchored to the linked GameSession (or booking actualStartTime/scheduledEndTime)
 * via `getSessionTiming` so the booking ticket, Booking Details, and Active Session stay 1:1 synchronized.
 * Returns `isRunning: false` for all non-ACTIVE bookings so timers NEVER run before Start Timer is triggered.
 */
export function computeLiveBookingTimerState(
  booking: BookingRecord,
  linkedSession?: GameSession | null,
  nowMs: number = Date.now(),
): LiveBookingTimerState {
  const durationMinutes = Math.max(1, booking.durationMinutes || 60);
  const totalDurationLabel = formatDurationHumanFriendly(durationMinutes);
  const scheduledStartLabel = formatClockTime12(booking.scheduledStartTime);
  const scheduledEndLabel = formatClockTime12(booking.scheduledEndTime);

  if (booking.status !== 'ACTIVE') {
    return {
      isRunning: false,
      isPaused: false,
      isOverdue: false,
      remainingClockText: formatSessionDuration(durationMinutes * 60),
      elapsedClockText: '00:00:00',
      overtimeLabel: null,
      actualStartLabel: scheduledStartLabel,
      expectedEndLabel: scheduledEndLabel,
      totalDurationLabel,
      progressPercent: 0,
      statusBadgeText: booking.status === 'READY' ? 'Ready to Start' : booking.status,
    };
  }

  const sessionAnchor: GameSession = linkedSession ?? ({
    id: booking.sessionId || `bk-session-${booking.id}`,
    bookingId: booking.id,
    stationId: booking.stationId,
    stationName: booking.stationName,
    stationLabel: booking.stationLabel,
    setupTypeId: booking.setupTypeId,
    setupTitle: booking.setupTitle,
    platform: booking.platform,
    playerCount: booking.playerCount,
    customerName: booking.customerName,
    mode: 'FIXED',
    status: 'active',
    startTime: booking.scheduledStartTime,
    actualStartTime: booking.actualStartTime || booking.scheduledStartTime,
    endTime: booking.scheduledEndTime,
    currentEndTime: booking.scheduledEndTime,
    durationMinutes,
    extensions: [],
    isPaused: false,
    totalPauseSeconds: 0,
    createdAt: booking.createdAt,
    updatedAt: booking.updatedAt,
  } as unknown as GameSession);

  const timing = getSessionTiming(sessionAnchor, nowMs);
  const remainingSecs = Math.max(0, timing.remainingSeconds ?? 0);
  const progressPercent = Math.max(
    0,
    Math.min(100, Math.round((timing.progressElapsedSeconds / Math.max(1, timing.totalProgressSeconds)) * 100)),
  );
  const overtimeLabel = timing.isOverdue
    ? `+${formatSessionMinutesSeconds(timing.visibleOverdueSeconds)} OT`
    : null;
  const remainingClockText = timing.isOverdue
    ? `+${formatSessionMinutesSeconds(timing.visibleOverdueSeconds)}`
    : formatSessionDuration(remainingSecs);
  const elapsedClockText = formatSessionDuration(timing.elapsedSeconds);
  const actualStartLabel = formatClockTime12(new Date(timing.actualStartMs).toISOString());
  const expectedEndLabel = formatClockTime12(
    new Date(timing.endMs ?? new Date(booking.scheduledEndTime).getTime()).toISOString(),
  );

  const statusBadgeText = timing.isPaused
    ? 'PAUSED'
    : timing.isOverdue
      ? 'OVERTIME'
      : 'RUNNING';

  return {
    isRunning: true,
    isPaused: timing.isPaused,
    isOverdue: timing.isOverdue,
    remainingClockText,
    elapsedClockText,
    overtimeLabel,
    actualStartLabel,
    expectedEndLabel,
    totalDurationLabel,
    progressPercent,
    statusBadgeText,
  };
}
