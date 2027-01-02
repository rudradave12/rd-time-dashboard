import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BookingRecord, GameSession, PhysicalStationInfo } from '@rd-dashboard/shared';
import {
  buildOperationsBoardSnapshot,
  countSetupNameOccurrencesInCard,
} from './operationsBoardModel.ts';

function istMs(dateTimeLocal: string): number {
  return new Date(`${dateTimeLocal}+05:30`).getTime();
}

function makeSession(overrides: Partial<GameSession>): GameSession {
  return {
    id: 'sess-1',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    stationLabel: 'B',
    setupTypeId: 'tv65_ps5',
    setupTitle: '65" PS5',
    platform: 'PS5',
    playerCount: 4,
    initialPlayerCount: 4,
    customerName: 'Rohan Patel',
    customerPhone: '9822011223',
    startTime: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
    plannedDurationMinutes: 120,
    durationMinutes: 120,
    actualStartTime: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
    endTime: new Date(istMs('2026-12-22T15:00:00')).toISOString(),
    currentEndTime: new Date(istMs('2026-12-22T15:00:00')).toISOString(),
    isPaused: false,
    totalPauseSeconds: 0,
    status: 'active',
    mode: 'FIXED',
    extensions: [],
    playerChanges: [],
    pauseIntervals: [],
    createdAt: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
    updatedAt: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
    ...overrides,
  };
}

function makeBooking(overrides: Partial<BookingRecord>): BookingRecord {
  return {
    id: 'bk-1',
    stationId: '65-ps5-b',
    stationName: '65 B PS5',
    setupTypeId: 'tv65_ps5',
    customerName: 'Rahul K.',
    customerPhone: '9811122233',
    playerCount: 4,
    durationMinutes: 90,
    scheduledDate: '2026-12-22',
    scheduledStartTime: new Date(istMs('2026-12-22T15:05:00')).toISOString(),
    scheduledEndTime: new Date(istMs('2026-12-22T16:35:00')).toISOString(),
    status: 'SCHEDULED',
    paymentStatus: 'UNPAID',
    createdAt: new Date(istMs('2026-12-22T10:00:00')).toISOString(),
    updatedAt: new Date(istMs('2026-12-22T10:00:00')).toISOString(),
    ...overrides,
  } as BookingRecord;
}

describe('Operations Board & Setup Timeline Model', () => {
  it('groups all 16 physical setups across the 6 authoritative categories and isolates 50 C PS4', () => {
    const nowMs = istMs('2026-12-22T14:00:00');
    const snapshot = buildOperationsBoardSnapshot({
      sessions: [],
      bookings: [],
      nowMs,
    });

    assert.equal(snapshot.stations.length, 16);
    assert.deepEqual(
      snapshot.categoryTabs.map((t) => ({ id: t.id, count: t.count })),
      [
        { id: 'ALL', count: 16 },
        { id: '32_ps4', count: 3 },
        { id: '50_ps4', count: 1 },
        { id: '50_ps5', count: 2 },
        { id: '65_ps5', count: 2 },
        { id: 'pc_pro', count: 2 },
        { id: 'pc_reg', count: 6 },
      ],
    );

    const ps450Group = snapshot.groups.find((g) => g.categoryId === '50_ps4');
    assert.ok(ps450Group);
    assert.equal(ps450Group.stations.length, 1);
    assert.equal(ps450Group.stations[0].stationId, '32-ps4-d');
    assert.equal(ps450Group.stations[0].displayName, '50 C PS4');
  });

  it('enforces single setup name per card across all 16 stations and all operational states', () => {
    const nowMs = istMs('2026-12-22T14:00:00');
    const sessions: GameSession[] = [
      makeSession({ id: 's-live', stationId: '65-ps5-b', status: 'active', mode: 'FIXED' }),
      makeSession({
        id: 's-open',
        stationId: 'pc-01',
        setupTypeId: 'pc_pro',
        playerCount: 1,
        mode: 'OPEN_TIMER',
        currentEndTime: undefined,
      }),
      makeSession({
        id: 's-paused',
        stationId: '50-ps5-a',
        setupTypeId: 'tv50_ps5',
        playerCount: 2,
        status: 'paused',
        isPaused: true,
        currentPauseStart: new Date(nowMs - 60_000).toISOString(),
      }),
      makeSession({
        id: 's-over',
        stationId: '32-ps4-a',
        setupTypeId: 'tv32_ps4',
        playerCount: 1,
        currentEndTime: new Date(nowMs - 180_000).toISOString(),
      }),
    ];
    const bookings: BookingRecord[] = [
      makeBooking({
        id: 'b-next',
        stationId: '65-ps5-a',
        scheduledStartTime: new Date(istMs('2026-12-22T15:00:00')).toISOString(),
        scheduledEndTime: new Date(istMs('2026-12-22T17:00:00')).toISOString(),
      }),
    ];
    const stationMetaById: Record<string, PhysicalStationInfo> = {
      'pc-03': {
        id: 'pc-03',
        setupTypeId: 'pc_reg',
        name: 'PC 03',
        label: '03',
        type: 'Computer • REG',
        category: 'pc',
        status: 'maintenance',
        hourlyRate: 100,
      },
    };

    for (const boardMode of ['live', 'before-open'] as const) {
      const snapshot = buildOperationsBoardSnapshot({
        sessions,
        bookings,
        stationMetaById,
        nowMs,
        boardMode,
      });

      for (const card of snapshot.stations) {
        assert.equal(
          countSetupNameOccurrencesInCard(card),
          1,
          `Expected setup name "${card.displayName}" to appear exactly ONCE on card in mode=${boardMode}`,
        );
        assert.equal(
          card.timelineScreen.heroTitle.toLowerCase().includes(card.displayName.toLowerCase()),
          false,
          `Timeline heroTitle must not duplicate setup name "${card.displayName}"`,
        );
      }
    }
  });

  it('generates vertical spine timeline with 5-minute prep turnaround buffer and bookable short gaps', () => {
    const nowMs = istMs('2026-12-22T14:00:00');
    const sessions = [
      makeSession({
        id: 's-65b',
        stationId: '65-ps5-b',
        startTime: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
        actualStartTime: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
        currentEndTime: new Date(istMs('2026-12-22T15:00:00')).toISOString(),
      }),
    ];
    const bookings = [
      // 5m turnaround directly after 3:00 PM session
      makeBooking({
        id: 'b-1',
        stationId: '65-ps5-b',
        customerName: 'Rahul K.',
        scheduledStartTime: new Date(istMs('2026-12-22T15:05:00')).toISOString(),
        scheduledEndTime: new Date(istMs('2026-12-22T16:35:00')).toISOString(),
      }),
      // 20m gap (15m bookable + 5m prep buffer) before 4:55 PM booking
      makeBooking({
        id: 'b-2',
        stationId: '65-ps5-b',
        customerName: 'Squad Alpha',
        scheduledStartTime: new Date(istMs('2026-12-22T16:55:00')).toISOString(),
        scheduledEndTime: new Date(istMs('2026-12-22T18:25:00')).toISOString(),
      }),
    ];

    const snapshot = buildOperationsBoardSnapshot({ sessions, bookings, nowMs });
    const card65b = snapshot.stations.find((s) => s.stationId === '65-ps5-b')!;
    const nodes = card65b.timelineScreen.spineNodes;

    assert.equal(nodes[0]?.title, 'Shop Opens');
    assert.equal(nodes[0]?.time, 'From 10:00 AM');
    assert.equal(nodes[nodes.length - 1]?.title, 'Shop Closes');
    assert.equal(nodes[nodes.length - 1]?.time, 'Until 11:30 PM');
    assert.ok(nodes.length >= 8, 'Full-day timeline should expand clearly from 10:00 AM to 11:30 PM');
    assert.ok(nodes.some((n) => n.state === 'now' && n.badge === 'Live' && n.time.startsWith('From ')));
    assert.ok(nodes.some((n) => n.state === 'gap-tiny' && n.badge === '5m Break' && n.sub.startsWith('From ')));
    assert.ok(nodes.some((n) => n.state === 'gap-short' && n.badge === '15m Gap' && n.sub.startsWith('From ')));
    assert.ok(nodes.some((n) => n.state === 'booked' && n.title === 'Rahul K.'));
    assert.ok(nodes.some((n) => n.state === 'booked' && n.title === 'Squad Alpha'));
    assert.equal(card65b.timelineScreen.statBookings, '02 Slots');
    assert.ok(card65b.timelineScreen.bookableSlots.some((s) => s.isShortGap && s.durationMinutes === 15));
    // Trailing slot after 6:25 PM -> 11:30 PM
    assert.ok(card65b.timelineScreen.bookableSlots.some((s) => !s.isShortGap && s.durationMinutes === 305));

    // Completely open setup also expands down across the full 10:00 AM - 11:30 PM day
    const cardFree = snapshot.stations.find((s) => s.stationId === '50-ps5-a')!;
    assert.equal(cardFree.timelineScreen.spineNodes[0]?.time, 'From 10:00 AM');
    assert.equal(cardFree.timelineScreen.spineNodes[cardFree.timelineScreen.spineNodes.length - 1]?.time, 'Until 11:30 PM');
    assert.ok(cardFree.timelineScreen.spineNodes.length >= 6);
  });

  it('tracks live, maintenance, booked, and before-open floor summary counts accurately', () => {
    const preOpenNow = istMs('2026-12-22T09:15:00');
    const preOpen = buildOperationsBoardSnapshot({
      sessions: [],
      bookings: [
        makeBooking({
          id: 'b-morning',
          stationId: '50-ps5-a',
          scheduledStartTime: new Date(istMs('2026-12-22T11:00:00')).toISOString(),
          scheduledEndTime: new Date(istMs('2026-12-22T13:00:00')).toISOString(),
        }),
      ],
      nowMs: preOpenNow,
    });
    assert.equal(preOpen.summary.isActuallyClosed, true);
    assert.equal(preOpen.summary.effectiveMode, 'before-open');
    assert.equal(preOpen.summary.freeCount, 16);
    assert.equal(preOpen.summary.liveCount, 0);
    assert.equal(preOpen.summary.bookedCount, 1);

    const openNow = istMs('2026-12-22T14:00:00');
    const liveSnapshot = buildOperationsBoardSnapshot({
      sessions: [makeSession({ stationId: '65-ps5-b' })],
      bookings: [
        makeBooking({
          id: 'b-65a',
          stationId: '65-ps5-a',
          scheduledStartTime: new Date(istMs('2026-12-22T16:00:00')).toISOString(),
          scheduledEndTime: new Date(istMs('2026-12-22T18:00:00')).toISOString(),
        }),
      ],
      stationMetaById: {
        'pc-08': {
          id: 'pc-08',
          setupTypeId: 'pc_reg',
          name: 'PC 08',
          label: '08',
          type: 'Computer • REG',
          category: 'pc',
          status: 'maintenance',
          hourlyRate: 100,
        },
      },
      nowMs: openNow,
    });
    assert.equal(liveSnapshot.summary.isActuallyClosed, false);
    assert.equal(liveSnapshot.summary.liveCount, 1);
    assert.equal(liveSnapshot.summary.maintenanceCount, 1);
    assert.equal(liveSnapshot.summary.freeCount, 14);
    assert.equal(liveSnapshot.summary.bookedCount, 1);
  });

  it('exposes only required controls per setup state on timelineScreen', () => {
    const nowMs = istMs('2026-12-22T14:00:00');
    const sessions: GameSession[] = [
      makeSession({
        id: 's-fixed',
        stationId: '50-ps5-a',
        setupTypeId: 'tv50_ps5',
        playerCount: 2,
        mode: 'FIXED',
        foodOrders: [
          {
            id: 'fo-1',
            sessionId: 's-fixed',
            foodItemId: 'f1',
            foodName: 'Fries',
            category: 'SNACKS',
            unitPriceInr: 120,
            quantity: 2,
            lineTotalInr: 240,
            createdAt: new Date(nowMs).toISOString(),
          },
        ] as GameSession['foodOrders'],
      }),
      makeSession({
        id: 's-open',
        stationId: 'pc-01',
        setupTypeId: 'pc_pro',
        playerCount: 1,
        mode: 'OPEN_TIMER',
        currentEndTime: undefined,
      }),
    ];
    const bookings: BookingRecord[] = [
      makeBooking({
        id: 'b-upcoming',
        stationId: '65-ps5-a',
        scheduledStartTime: new Date(istMs('2026-12-22T15:00:00')).toISOString(),
        scheduledEndTime: new Date(istMs('2026-12-22T17:00:00')).toISOString(),
      }),
    ];
    const stationMetaById: Record<string, PhysicalStationInfo> = {
      'pc-03': {
        id: 'pc-03',
        setupTypeId: 'pc_reg',
        name: 'PC 03',
        label: '03',
        type: 'Computer • REG',
        category: 'pc',
        status: 'maintenance',
        hourlyRate: 100,
      },
    };

    const snapshot = buildOperationsBoardSnapshot({
      sessions,
      bookings,
      stationMetaById,
      nowMs,
      boardMode: 'live',
    });

    const fixedTl = snapshot.stations.find((s) => s.stationId === '50-ps5-a')!.timelineScreen;
    assert.equal(fixedTl.hasLiveSession, true);
    assert.equal(fixedTl.canExtend, true);
    assert.equal(fixedTl.canTogglePause, true);
    assert.equal(fixedTl.canEditFood, true);
    assert.equal(fixedTl.foodCount, 2);
    assert.equal(fixedTl.canEditPlayers, true);
    assert.equal(fixedTl.canTransfer, true);
    assert.equal(fixedTl.canEditStartTime, true);
    assert.equal(fixedTl.canEndSession, true);
    assert.equal(fixedTl.canStartSession, false);
    assert.equal(fixedTl.canBookSlot, true);

    const openTimerTl = snapshot.stations.find((s) => s.stationId === 'pc-01')!.timelineScreen;
    assert.equal(openTimerTl.hasLiveSession, true);
    assert.equal(openTimerTl.isOpenTimer, true);
    assert.equal(openTimerTl.canExtend, false);
    assert.equal(openTimerTl.canEndSession, true);

    const bookedIdleTl = snapshot.stations.find((s) => s.stationId === '65-ps5-a')!.timelineScreen;
    assert.equal(bookedIdleTl.hasLiveSession, false);
    assert.equal(bookedIdleTl.canExtend, false);
    assert.equal(bookedIdleTl.canEndSession, false);
    assert.equal(bookedIdleTl.canStartSession, true);
    assert.equal(bookedIdleTl.canBookSlot, true);
    assert.equal(bookedIdleTl.nextBookingId, 'b-upcoming');

    const maintTl = snapshot.stations.find((s) => s.stationId === 'pc-03')!.timelineScreen;
    assert.equal(maintTl.hasLiveSession, false);
    assert.equal(maintTl.canStartSession, false);
    assert.equal(maintTl.canBookSlot, false);
    assert.equal(maintTl.canEndSession, false);
  });
});
