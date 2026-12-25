import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, GameSession } from '@rd-dashboard/shared';
import {
  computeEditTimePreview,
  formatDurationCompact,
  getActiveCorrectionPreset,
  indiaParts,
  shiftIsoMinutes,
  to12,
  to24,
  toIndiaIso,
} from './editStartTime.ts';

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  return {
    id: 'sess-1',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    platform: 'PS5',
    setupTitle: '65-Inch PS5',
    customerName: 'Arjun K.',
    playerCount: 4,
    mode: 'FIXED',
    status: 'active',
    isPaused: false,
    startTime: '2026-12-21T07:30:00.000Z', // 01:00 PM IST
    actualStartTime: '2026-12-21T07:30:00.000Z',
    endTime: '2026-12-21T09:30:00.000Z', // 03:00 PM IST
    currentEndTime: '2026-12-21T09:30:00.000Z',
    plannedDurationMinutes: 120,
    durationMinutes: 120,
    totalPauseSeconds: 0,
    tokenDisplay: '#T-104',
    foodOrders: [],
    extensions: [],
    playerChanges: [],
    transfers: [],
    version: 1,
    ...overrides,
  } as GameSession;
}

function makeBooking(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    id: 'bkg-next-1',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    stationLabel: 'B',
    setupTypeId: '65_ps5',
    setupTitle: '65-Inch PS5',
    platform: 'PS5',
    playerCount: 2,
    customerName: 'Meera Joshi',
    scheduledDate: '2026-12-21',
    scheduledStartTime: '2026-12-21T09:15:00.000Z', // 02:45 PM IST
    scheduledEndTime: '2026-12-21T10:15:00.000Z',   // 03:45 PM IST
    durationMinutes: 60,
    status: 'SCHEDULED',
    mode: 'FIXED',
    foodItems: [],
    createdAt: '2026-12-21T06:00:00.000Z',
    updatedAt: '2026-12-21T06:00:00.000Z',
    ...overrides,
  } as BookingRecord;
}

test('IST clock conversion helpers handle noon, midnight, and fixed +05:30 offset', () => {
  assert.deepEqual(to12(0), { hour: 12, period: 'AM' });
  assert.deepEqual(to12(12), { hour: 12, period: 'PM' });
  assert.deepEqual(to12(13), { hour: 1, period: 'PM' });
  assert.equal(to24(12, 'AM'), 0);
  assert.equal(to24(12, 'PM'), 12);
  assert.equal(to24(1, 'PM'), 13);

  const iso = '2026-12-21T07:30:00.000Z'; // 01:00 PM IST
  const parts = indiaParts(iso);
  assert.equal(parts.hour, 13);
  assert.equal(parts.minute, 0);
  assert.equal(toIndiaIso(iso, 1, 0, 'PM'), iso);
  assert.equal(toIndiaIso(iso, 12, 45, 'PM'), '2026-12-21T07:15:00.000Z');
});

test('shiftIsoMinutes and getActiveCorrectionPreset handle -5, -10, -15 across hour boundaries', () => {
  const start = '2026-12-21T06:33:00.000Z'; // 12:03 PM IST
  const minus5 = shiftIsoMinutes(start, -5);
  const minus10 = shiftIsoMinutes(start, -10);
  const minus15 = shiftIsoMinutes(start, -15);
  const minus7 = shiftIsoMinutes(start, -7);

  assert.equal(indiaParts(minus10).hour, 11);
  assert.equal(indiaParts(minus10).minute, 53);
  assert.equal(getActiveCorrectionPreset(start, minus5), -5);
  assert.equal(getActiveCorrectionPreset(start, minus10), -10);
  assert.equal(getActiveCorrectionPreset(start, minus15), -15);
  assert.equal(getActiveCorrectionPreset(start, minus7), null);
});

test('fixed session start-time correction from 7 PM to 6 PM recalculates end to 7 PM for 1h session', () => {
  // 07:00 PM IST = 13:30 UTC, 06:00 PM IST = 12:30 UTC, 07:10 PM IST = 13:40 UTC
  const session = makeSession({
    startTime: '2026-12-21T13:30:00.000Z',
    actualStartTime: '2026-12-21T13:30:00.000Z',
    endTime: '2026-12-21T14:30:00.000Z',
    currentEndTime: '2026-12-21T14:30:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
  });
  const nowMs = new Date('2026-12-21T13:40:00.000Z').getTime(); // 07:10 PM IST
  const proposedStartIso = '2026-12-21T12:30:00.000Z'; // 06:00 PM IST

  const preview = computeEditTimePreview({ session, proposedStartIso, nowMs });
  assert.equal(preview.isValid, true);
  assert.equal(preview.deltaMinutes, -60);
  assert.equal(preview.proposedEndIso, '2026-12-21T13:30:00.000Z'); // 07:00 PM IST
  assert.equal(preview.isOverdue, true);
  assert.equal(preview.isAtAutoEndThreshold, true); // 07:10 PM >= 07:00 PM + 10m grace
  assert.equal(preview.autoEndThresholdReason, 'GRACE_EXPIRED');
  assert.equal(preview.tone, 'danger');
});

test('fixed session start-time correction preserves plannedDurationMinutes, extensions, and pause seconds', () => {
  // Base 60m + 30m extension = 90m plannedDurationMinutes, plus 5m pause (300s)
  const session = makeSession({
    plannedDurationMinutes: 90,
    durationMinutes: 90,
    totalPauseSeconds: 300,
    endTime: '2026-12-21T09:05:00.000Z',
    currentEndTime: '2026-12-21T09:05:00.000Z',
    extensions: [{ id: 'ext-1', sessionId: 'sess-1', addedMinutes: 30, createdAt: '2026-12-21T08:00:00.000Z' }],
  });
  const nowMs = new Date('2026-12-21T08:30:00.000Z').getTime(); // 02:00 PM IST
  const proposedStartIso = shiftIsoMinutes(session.actualStartTime!, -10); // 12:50 PM IST

  const preview = computeEditTimePreview({ session, proposedStartIso, nowMs });
  assert.equal(preview.isValid, true);
  assert.equal(preview.isOpenTimer, false);
  assert.equal(preview.deltaMinutes, -10);
  assert.equal(preview.hasChange, true);
  assert.equal(preview.totalDurationMinutes, 90);
  // 12:50 PM + 90m + 5m pause = 02:25 PM IST (08:55:00Z)
  assert.equal(preview.proposedEndIso, '2026-12-21T08:55:00.000Z');
  assert.equal(preview.isAtAutoEndThreshold, false);
  assert.equal(preview.tone, 'normal');
});

test('advance booking keeps locked scheduled end window and permits early start without locked-start error', () => {
  // Scheduled 01:00 PM – 03:00 PM IST, moved earlier to 12:45 PM IST
  const session = makeSession({ bookingId: 'bkg-1' });
  const nowMs = new Date('2026-12-21T08:30:00.000Z').getTime();
  const earlyStart = shiftIsoMinutes(session.actualStartTime!, -15);
  const earlyPreview = computeEditTimePreview({ session, proposedStartIso: earlyStart, nowMs });
  assert.equal(earlyPreview.isAdvance, true);
  assert.equal(earlyPreview.isValid, true);
  assert.equal(earlyPreview.proposedEndIso, session.currentEndTime);
  assert.equal(earlyPreview.tone, 'normal');

  // Later start inside window flags shortened window
  const laterStart = shiftIsoMinutes(session.actualStartTime!, 15);
  const laterPreview = computeEditTimePreview({ session, proposedStartIso: laterStart, nowMs });
  assert.equal(laterPreview.isAdvance, true);
  assert.equal(laterPreview.isValid, true);
  assert.equal(laterPreview.proposedEndIso, session.currentEndTime);
  assert.equal(laterPreview.tone, 'danger');
});

test('open timer session never fabricates a fixed end time', () => {
  const session = makeSession({
    mode: 'OPEN_TIMER',
    endTime: null as unknown as string,
    currentEndTime: null as unknown as string,
    plannedDurationMinutes: 0,
  });
  const nowMs = new Date('2026-12-21T08:30:00.000Z').getTime();
  const earlierStart = shiftIsoMinutes(session.actualStartTime!, -15);

  const preview = computeEditTimePreview({ session, proposedStartIso: earlierStart, nowMs });
  assert.equal(preview.isOpenTimer, true);
  assert.equal(preview.currentEndIso, null);
  assert.equal(preview.proposedEndIso, null);
  assert.equal(preview.remainingSeconds, null);
  assert.equal(preview.progressPercent, null);
  assert.equal(preview.isValid, true);
  assert.equal(preview.elapsedSeconds, 75 * 60);
});

test('paused, inactive, malformed, operating hours, closing boundary, and future-start guards block invalid saves', () => {
  const nowMs = new Date('2026-12-21T08:30:00.000Z').getTime(); // 02:00 PM IST

  const pausedPreview = computeEditTimePreview({
    session: makeSession({ status: 'paused', isPaused: true }),
    proposedStartIso: '2026-12-21T07:20:00.000Z',
    nowMs,
  });
  assert.equal(pausedPreview.isValid, false);
  assert.match(pausedPreview.validationMessage || '', /Resume/i);

  const inactivePreview = computeEditTimePreview({
    session: makeSession({ status: 'completed' }),
    proposedStartIso: '2026-12-21T07:20:00.000Z',
    nowMs,
  });
  assert.equal(inactivePreview.isValid, false);
  assert.match(inactivePreview.validationMessage || '', /inactive/i);

  const malformedPreview = computeEditTimePreview({
    session: makeSession(),
    proposedStartIso: 'not-a-timestamp',
    nowMs,
  });
  assert.equal(malformedPreview.isValid, false);
  assert.match(malformedPreview.validationMessage || '', /valid/i);

  const futurePreview = computeEditTimePreview({
    session: makeSession(),
    proposedStartIso: '2026-12-21T09:00:00.000Z',
    nowMs,
  });
  assert.equal(futurePreview.isValid, false);
  assert.match(futurePreview.validationMessage || '', /future/i);

  // Even 1 minute in the future (02:01 PM IST vs 02:00 PM IST) is rejected
  const oneMinFuture = computeEditTimePreview({
    session: makeSession(),
    proposedStartIso: '2026-12-21T08:31:00.000Z',
    nowMs,
  });
  assert.equal(oneMinFuture.isValid, false);
  assert.match(oneMinFuture.validationMessage || '', /future/i);

  // Before 10:00 AM IST (09:45 AM IST = 04:15 UTC)
  const beforeOpenPreview = computeEditTimePreview({
    session: makeSession(),
    proposedStartIso: '2026-12-21T04:15:00.000Z',
    nowMs,
  });
  assert.equal(beforeOpenPreview.isValid, false);
  assert.match(beforeOpenPreview.validationMessage || '', /10:00 AM/i);

  // At or after 11:30 PM IST (11:30 PM IST = 18:00 UTC)
  const atClosePreview = computeEditTimePreview({
    session: makeSession({
      startTime: '2026-12-21T17:00:00.000Z',
      actualStartTime: '2026-12-21T17:00:00.000Z',
      plannedDurationMinutes: 60,
    }),
    proposedStartIso: '2026-12-21T18:00:00.000Z',
    nowMs: new Date('2026-12-21T18:05:00.000Z').getTime(),
  });
  assert.equal(atClosePreview.isValid, false);
  assert.match(atClosePreview.validationMessage || '', /11:30 PM/i);

  // Regular fixed end > 11:30 PM IST (e.g. start 10:45 PM IST + 60m = 11:45 PM IST)
  const exceedsClosePreview = computeEditTimePreview({
    session: makeSession({
      startTime: '2026-12-21T16:30:00.000Z', // 10:00 PM IST
      actualStartTime: '2026-12-21T16:30:00.000Z',
      endTime: '2026-12-21T17:30:00.000Z',
      currentEndTime: '2026-12-21T17:30:00.000Z',
      plannedDurationMinutes: 60,
    }),
    proposedStartIso: '2026-12-21T17:15:00.000Z', // 10:45 PM IST -> end 11:45 PM IST
    nowMs: new Date('2026-12-21T17:20:00.000Z').getTime(),
  });
  assert.equal(exceedsClosePreview.isValid, false);
  assert.match(exceedsClosePreview.validationMessage || '', /11:30 PM/i);

  // Previous IST operating day rejected
  const prevDayPreview = computeEditTimePreview({
    session: makeSession(),
    proposedStartIso: '2026-12-20T07:30:00.000Z',
    nowMs,
  });
  assert.equal(prevDayPreview.isValid, false);
  assert.match(prevDayPreview.validationMessage || '', /same IST operating day/i);

  const pastEndPreview = computeEditTimePreview({
    session: makeSession({ bookingId: 'bkg-99' }),
    proposedStartIso: '2026-12-21T10:00:00.000Z',
    nowMs: new Date('2026-12-21T11:00:00.000Z').getTime(),
  });
  assert.equal(pastEndPreview.isValid, false);
  assert.match(pastEndPreview.validationMessage || '', /before/i);
});

test('upcoming booking conflict on same station is surfaced for regular fixed sessions', () => {
  const session = makeSession();
  const nowMs = new Date('2026-12-21T08:30:00.000Z').getTime();
  // Move start slightly later to 01:20 PM IST -> ends at 03:20 PM IST, overlapping 02:45 PM booking
  const conflictingStart = '2026-12-21T07:50:00.000Z';
  const conflictPreview = computeEditTimePreview({
    session,
    proposedStartIso: conflictingStart,
    nowMs,
    upcomingBookings: [makeBooking()],
  });
  assert.equal(conflictPreview.isValid, true);
  assert.equal(conflictPreview.conflictingBooking?.id, 'bkg-next-1');

  // Cancelled or different-station bookings are ignored
  const nonConflictPreview = computeEditTimePreview({
    session,
    proposedStartIso: conflictingStart,
    nowMs,
    upcomingBookings: [
      makeBooking({ id: 'b-other', stationId: '50-ps5-a' }),
      makeBooking({ id: 'b-cancel', status: 'CANCELLED' }),
    ],
  });
  assert.equal(nonConflictPreview.conflictingBooking, null);
});

test('formatDurationCompact formats minutes and hours cleanly', () => {
  assert.equal(formatDurationCompact(0), '0m');
  assert.equal(formatDurationCompact(45), '45m');
  assert.equal(formatDurationCompact(60), '1h 00m');
  assert.equal(formatDurationCompact(125), '2h 05m');
});

test('IST operating day open (10:00 AM) and closing (11:29 PM / 11:30 PM) boundaries are enforced cleanly', () => {
  // 10:00 AM IST = 04:30 UTC, 09:59 AM IST = 04:29 UTC, 11:29 PM IST = 17:59 UTC
  const exactOpenSession = makeSession({
    startTime: '2026-12-21T05:30:00.000Z', // 11:00 AM IST
    actualStartTime: '2026-12-21T05:30:00.000Z',
    endTime: '2026-12-21T06:30:00.000Z',
    currentEndTime: '2026-12-21T06:30:00.000Z',
    plannedDurationMinutes: 60,
  });
  const noonNowMs = new Date('2026-12-21T06:30:00.000Z').getTime();

  const exactOpenPreview = computeEditTimePreview({
    session: exactOpenSession,
    proposedStartIso: '2026-12-21T04:30:00.000Z', // exact 10:00 AM IST
    nowMs: noonNowMs,
  });
  assert.equal(exactOpenPreview.isValid, true);
  assert.equal(exactOpenPreview.proposedEndIso, '2026-12-21T05:30:00.000Z');

  const justBeforeOpenPreview = computeEditTimePreview({
    session: exactOpenSession,
    proposedStartIso: '2026-12-21T04:29:00.000Z', // 09:59 AM IST
    nowMs: noonNowMs,
  });
  assert.equal(justBeforeOpenPreview.isValid, false);
  assert.match(justBeforeOpenPreview.validationMessage || '', /10:00 AM/i);

  // Open timer edited to 11:29 PM IST is valid when now = 11:29 PM IST, invalid at 11:30 PM IST
  const openTimerNight = makeSession({
    mode: 'OPEN_TIMER',
    startTime: '2026-12-21T17:00:00.000Z', // 10:30 PM IST
    actualStartTime: '2026-12-21T17:00:00.000Z',
    endTime: null as unknown as string,
    currentEndTime: null as unknown as string,
    plannedDurationMinutes: 0,
  });
  const at1129Ist = computeEditTimePreview({
    session: openTimerNight,
    proposedStartIso: '2026-12-21T17:59:00.000Z', // 11:29 PM IST
    nowMs: new Date('2026-12-21T17:59:30.000Z').getTime(),
  });
  assert.equal(at1129Ist.isValid, true);
  assert.equal(at1129Ist.isAtAutoEndThreshold, false);

  // Open timer closing boundary warning at 11:30 PM IST
  const at1130Ist = computeEditTimePreview({
    session: openTimerNight,
    proposedStartIso: '2026-12-21T17:59:00.000Z',
    nowMs: new Date('2026-12-21T18:00:00.000Z').getTime(),
  });
  assert.equal(at1130Ist.isValid, true);
  assert.equal(at1130Ist.isAtAutoEndThreshold, true);
  assert.equal(at1130Ist.autoEndThresholdReason, 'CLOSING_BOUNDARY');
});

test('early-start advance booking autoEndThreshold parity matches isSessionEndedAtClosing even with accumulated pauses', async () => {
  const { isSessionEndedAtClosing } = await import('./sessionTiming.ts');
  // Booked 02:00 PM -> 03:00 PM IST (08:30 -> 09:30 UTC), 60m duration, 15m prior pause.
  // Staff corrects start earlier to 01:30 PM IST (08:00 UTC).
  // Both PostgreSQL rd_auto_end_midnight_sessions and isSessionEndedAtClosing compute:
  //   effectiveEnd = 01:30 PM + 60m = 02:30 PM IST (09:00 UTC), plus 10m grace -> 02:40 PM IST (09:10 UTC).
  const proposedStartIso = '2026-12-21T08:00:00.000Z';
  const baseSession = makeSession({
    bookingId: 'bkg-early-1',
    startTime: '2026-12-21T08:30:00.000Z',
    actualStartTime: '2026-12-21T08:30:00.000Z',
    endTime: '2026-12-21T09:30:00.000Z',
    currentEndTime: '2026-12-21T09:30:00.000Z',
    plannedDurationMinutes: 60,
    durationMinutes: 60,
    totalPauseSeconds: 900,
  });

  const updatedSession: GameSession = {
    ...baseSession,
    actualStartTime: proposedStartIso,
  };

  // At 02:42 PM IST (09:12 UTC), session exceeds 02:30 PM + 10m grace -> both agree auto-end triggers!
  const nowAfterGraceMs = new Date('2026-12-21T09:12:00.000Z').getTime();
  const preview = computeEditTimePreview({
    session: baseSession,
    proposedStartIso,
    nowMs: nowAfterGraceMs,
  });
  assert.equal(preview.isAtAutoEndThreshold, true);
  assert.equal(preview.autoEndThresholdIso, '2026-12-21T09:10:00.000Z');
  assert.equal(isSessionEndedAtClosing(updatedSession, nowAfterGraceMs), true);

  // At 02:39 PM IST (09:09 UTC), 1m before threshold -> both agree still within grace!
  const nowInsideGraceMs = new Date('2026-12-21T09:09:00.000Z').getTime();
  const previewBefore = computeEditTimePreview({
    session: baseSession,
    proposedStartIso,
    nowMs: nowInsideGraceMs,
  });
  assert.equal(previewBefore.isAtAutoEndThreshold, false);
  assert.equal(isSessionEndedAtClosing(updatedSession, nowInsideGraceMs), false);
});

test('mergeRealtimeSessionUpdate enforces monotonic version precedence and ignores stale payloads', async () => {
  const { mergeRealtimeSessionUpdate } = await import('./sessionTiming.ts');
  const current = makeSession({
    id: 'sess-rt-1',
    version: 3,
    actualStartTime: '2026-12-21T07:30:00.000Z',
    updatedAt: '2026-12-21T08:00:00.000Z', // slightly skewed ahead
  });

  // Stale lower version rejected even with newer timestamp
  const staleVersion = {
    ...current,
    version: 2,
    actualStartTime: '2026-12-21T07:45:00.000Z',
    updatedAt: '2026-12-21T08:05:00.000Z',
  };
  assert.equal(mergeRealtimeSessionUpdate([current], staleVersion)[0].version, 3);

  // Newer authoritative version accepted even if timestamp looks earlier due to clock skew
  const newerVersion = {
    ...current,
    version: 4,
    actualStartTime: '2026-12-21T07:15:00.000Z',
    updatedAt: '2026-12-21T07:59:50.000Z',
  };
  const merged = mergeRealtimeSessionUpdate([current], newerVersion)[0];
  assert.equal(merged.version, 4);
  assert.equal(merged.actualStartTime, '2026-12-21T07:15:00.000Z');

  // Same version falls back to updatedAt ordering
  const olderSameVersion = {
    ...current,
    version: 3,
    updatedAt: '2026-12-21T07:55:00.000Z',
  };
  assert.equal(
    mergeRealtimeSessionUpdate([current], olderSameVersion)[0].updatedAt,
    '2026-12-21T08:00:00.000Z',
  );

  // Equal session version still rejects stale billingDraft.draftVersion regression
  const withDraft = {
    ...current,
    billingDraft: {
      sessionId: 'sess-rt-1',
      selectedTier: 'STANDARD' as const,
      timeChargeInr: 400,
      foodTotalInr: 0,
      manualDiscountInr: 0,
      finalAmountInr: 400,
      draftVersion: 5,
      updatedAt: '2026-12-21T08:00:00.000Z',
    },
  };
  const olderDraftSameVersion = {
    ...withDraft,
    updatedAt: '2026-12-21T08:01:00.000Z',
    billingDraft: {
      ...withDraft.billingDraft,
      draftVersion: 4,
    },
  };
  assert.equal(
    mergeRealtimeSessionUpdate([withDraft], olderDraftSameVersion)[0].billingDraft?.draftVersion,
    5,
  );
});

test('early-start sessionTiming prioritizes plannedDurationMinutes over stale zero durationMinutes', async () => {
  const { getSessionTiming, isSessionEndedAtClosing } = await import('./sessionTiming.ts');
  const session = makeSession({
    bookingId: 'bkg-planned-1',
    startTime: '2026-12-21T08:30:00.000Z', // 02:00 PM IST
    actualStartTime: '2026-12-21T08:15:00.000Z', // 01:45 PM IST (early)
    endTime: '2026-12-21T09:30:00.000Z', // 03:00 PM IST
    currentEndTime: '2026-12-21T09:30:00.000Z',
    plannedDurationMinutes: 90, // 01:45 PM + 90m = 03:15 PM IST (09:45 UTC)
    durationMinutes: 0,
  });

  const nowInsideMs = new Date('2026-12-21T09:50:00.000Z').getTime(); // 03:20 PM IST (< 03:25 PM auto-end)
  const timing = getSessionTiming(session, nowInsideMs);
  assert.equal(timing.endMs, new Date('2026-12-21T09:45:00.000Z').getTime());
  assert.equal(timing.isAutoEndDue, false);
  assert.equal(isSessionEndedAtClosing(session, nowInsideMs), false);

  const nowPastMs = new Date('2026-12-21T09:56:00.000Z').getTime(); // 03:26 PM IST (> 03:25 PM auto-end)
  assert.equal(isSessionEndedAtClosing(session, nowPastMs), true);
});

