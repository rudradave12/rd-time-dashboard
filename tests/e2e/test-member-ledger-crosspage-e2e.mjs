#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..');

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium/Edge/Chrome executable found for cross-page browser E2E.');
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description
          || msg.params?.exceptionDetails?.text
          || 'Uncaught exception';
        this.pageErrors.push(desc);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    await this.send('Runtime.addBinding', { name: '__e2ePrintHook' }).catch(() => {});
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async callFn(fn, ...args) {
    const win = await this.send('Runtime.evaluate', {
      expression: 'globalThis',
      returnByValue: false,
    });
    const res = await this.send('Runtime.callFunctionOn', {
      objectId: win.result.objectId,
      functionDeclaration: fn.toString(),
      arguments: args.map((v) => ({ value: v })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP callFn error');
    }
    return res.result?.value;
  }

  async waitForFn(predicateFn, description, timeoutMs = 15000, ...args) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.callFn(predicateFn, ...args).catch(() => false);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, 80));
    }
    const snippet = await this.callFn(() => document.body?.innerText?.slice(0, 600)).catch(() => '');
    throw new Error(`Timed out waiting for ${description}. Body: ${snippet}`);
  }

  async setViewport(width, height, isMobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: isMobile ? 2 : 1,
      mobile: isMobile,
    });
  }

  async click(selector) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `selector ${selector}`, 15000, selector);
    await this.callFn((sel) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error('Missing click target: ' + sel);
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
    }, selector);
  }

  async setInput(selector, value) {
    await this.waitForFn((sel) => Boolean(document.querySelector(sel)), `input ${selector}`, 15000, selector);
    await this.callFn((sel, val) => {
      const el = document.querySelector(sel);
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }

  async reload(timeoutMs = 15000) {
    await this.send('Page.reload', { ignoreCache: true });
    await this.waitForFn(() => Boolean(document.querySelector('[data-testid="e2e-harness-root"]')), 'harness root after reload', timeoutMs);
  }

  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function createInitialState() {
  const nowMs = Date.parse('2027-01-01T14:00:00+05:30');
  const DAY = 86_400_000;
  const MIN = 60_000;
  const todayIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));

  const memberUuid = '77777777-7777-4777-8777-777777777001';
  const memberCode = 'RD-770001';
  const expiresAtIso = new Date(nowMs + 45 * DAY).toISOString();

  const member = {
    id: memberUuid,
    memberId: memberCode,
    memberCode,
    fullName: 'Arjun Mehta',
    gamerTag: 'ArjunPro',
    mobileNumber: '9877001122',
    email: 'arjun.mehta@rd.test',
    avatarSource: 'LIBRARY',
    avatarLibraryKey: 'neon-samurai',
    cardTheme: 'lavender',
    membershipStatus: 'ACTIVE',
    status: 'ACTIVE',
    walletBalanceInr: 2250,
    expiresAtIso,
    validityMonths: 3,
    createdAtIso: new Date(nowMs - 20 * DAY).toISOString(),
    updatedAtIso: new Date(nowMs - 5 * MIN).toISOString(),
    sharedPhoneCardCount: 1,
  };

  const posBills = [
    {
      id: '88888888-8888-4888-8888-888888880001',
      billNumber: 'RD-88001',
      businessDate: todayIso,
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      memberId: memberUuid,
      memberCode,
      initialSubtotalInr: 200,
      extensionSubtotalInr: 0,
      setupSubtotalInr: 200,
      foodSubtotalInr: 190,
      totalAmountInr: 390,
      paymentMode: 'PARTIAL_WALLET',
      paymentStatus: 'PAID',
      cashAmountInr: 100,
      upiAmountInr: 40,
      walletAmountInr: 250,
      totalReceivedInr: 390,
      amountDueInr: 0,
      isVoided: false,
      correctionCount: 0,
      currency: 'INR',
      pricingSnapshotAtIso: new Date(nowMs - 10 * MIN).toISOString(),
      pricingVersion: 1,
      version: 1,
      createdBy: 'e2e_admin_uid',
      createdAtIso: new Date(nowMs - 10 * MIN).toISOString(),
      updatedBy: 'e2e_admin_uid',
      updatedAtIso: new Date(nowMs - 10 * MIN).toISOString(),
      items: [
        {
          id: 'pbi-88001',
          billId: '88888888-8888-4888-8888-888888880001',
          setupId: '32-A',
          setupCodeSnapshot: '32-A',
          setupNameSnapshot: '32 A',
          categorySnapshot: '32_ps4',
          categoryLabelSnapshot: '32 PS4',
          platformSnapshot: 'PS4',
          playerCount: 1,
          initialHours: 2,
          initialDurationMinutes: 120,
          extensionCount: 0,
          extensionDurationMinutes: 0,
          totalDurationMinutes: 120,
          hourlyRateSnapshotInr: 100,
          extensionRate30mSnapshotInr: 50,
          initialAmountInr: 200,
          extensionAmountInr: 0,
          lineTotalInr: 200,
          pricingRuleIdSnapshot: 'rule-32a-1p',
          pricingVersionSnapshot: 1,
          createdAtIso: new Date(nowMs - 10 * MIN).toISOString(),
        },
      ],
      foodItems: [
        {
          id: 'pbf-1',
          billId: '88888888-8888-4888-8888-888888880001',
          foodItemId: 'maggi',
          foodNameSnapshot: 'Maggi',
          categorySnapshot: 'noodles',
          categoryLabelSnapshot: 'Noodles',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 80,
          quantity: 1,
          lineTotalInr: 80,
          sortOrder: 0,
          createdAtIso: new Date(nowMs - 10 * MIN).toISOString(),
        },
        {
          id: 'pbf-2',
          billId: '88888888-8888-4888-8888-888888880001',
          foodItemId: 'chinese_bhel',
          foodNameSnapshot: 'Chinese Bhel',
          categorySnapshot: 'snacks_chaat',
          categoryLabelSnapshot: 'Snacks & Chaat',
          itemTypeSnapshot: 'FOOD',
          unitPriceSnapshotInr: 110,
          quantity: 1,
          lineTotalInr: 110,
          sortOrder: 1,
          createdAtIso: new Date(nowMs - 10 * MIN).toISOString(),
        },
      ],
      payments: [],
      corrections: [],
    },
  ];

  const billedSessionBill = {
    id: '99999999-9999-4999-8999-999999990001',
    billNumber: 'SB-88001',
    sessionId: 'ses-e2e-billed',
    bookingId: null,
    bookingGroupId: null,
    businessDate: todayIso,
    stationId: '32-ps4-a',
    setupNameSnapshot: '32 A PS4',
    platformSnapshot: 'PS4',
    customerNameSnapshot: 'Arjun Mehta',
    customerPhoneSnapshot: '9877001122',
    tokenDisplaySnapshot: '#101',
    playerCountSnapshot: 1,
    actualStartIso: new Date(nowMs - 180 * MIN).toISOString(),
    actualEndIso: new Date(nowMs - 145 * MIN).toISOString(),
    actualPlayedSeconds: 1500,
    gameplayAmountInr: 150,
    foodSubtotalInr: 80,
    finalTotalInr: 230,
    bookingFoodClaimed: false,
    foodItemsCount: 1,
    isVoided: false,
    voidedAtIso: null,
    voidedBy: null,
    voidReason: null,
    refundMethod: null,
    refundCashInr: 0,
    refundUpiInr: 0,
    refundWalletInr: 0,
    walletMemberUuid: memberUuid,
    printStatus: 'PRINTED',
    printAttempts: 1,
    createdBy: 'e2e_admin_uid',
    createdAtIso: new Date(nowMs - 145 * MIN).toISOString(),
    items: [
      {
        id: 'sbi-1',
        billId: '99999999-9999-4999-8999-999999990001',
        foodItemId: 'maggi',
        foodNameSnapshot: 'Maggi',
        categoryLabelSnapshot: 'Noodles',
        itemTypeSnapshot: 'FOOD',
        sourceTypeSnapshot: 'SESSION',
        bookingQuantity: 0,
        sessionQuantity: 1,
        quantity: 1,
        unitPriceSnapshotInr: 80,
        lineTotalInr: 80,
      },
    ],
  };

  const sessions = [
    {
      id: 'ses-e2e-billed',
      stationId: '32-ps4-a',
      setupTypeId: 'tv32_ps4',
      setupTitle: '32 A PS4',
      stationName: '32 A PS4',
      platform: 'PS4',
      playerCount: 1,
      initialPlayerCount: 1,
      mode: 'FIXED',
      plannedDurationMinutes: 60,
      startTime: new Date(nowMs - 180 * MIN).toISOString(),
      endTime: new Date(nowMs - 120 * MIN).toISOString(),
      actualStartTime: new Date(nowMs - 180 * MIN).toISOString(),
      finalEndTime: new Date(nowMs - 145 * MIN).toISOString(),
      completedAt: new Date(nowMs - 145 * MIN).toISOString(),
      isPaused: false,
      totalPauseSeconds: 600,
      totalPlayedSeconds: 1500,
      segmentPlayedSeconds: 1500,
      status: 'completed',
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      businessDate: todayIso,
      tokenDisplay: '#101',
      walletMemberUuid: memberUuid,
      walletMemberId: memberCode,
      activityKind: 'WALKIN_SESSION',
      version: 2,
    },
    {
      id: 'ses-e2e-open',
      stationId: '50-ps5-b',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50 B PS5',
      stationName: '50 B PS5',
      platform: 'PS5',
      playerCount: 1,
      initialPlayerCount: 1,
      mode: 'OPEN_TIMER',
      plannedDurationMinutes: 0,
      startTime: new Date(nowMs - 110 * MIN).toISOString(),
      actualStartTime: new Date(nowMs - 110 * MIN).toISOString(),
      finalEndTime: new Date(nowMs - 65 * MIN).toISOString(),
      completedAt: new Date(nowMs - 65 * MIN).toISOString(),
      isPaused: false,
      totalPauseSeconds: 600,
      totalPlayedSeconds: 2100,
      segmentPlayedSeconds: 2100,
      status: 'completed',
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      businessDate: todayIso,
      tokenDisplay: '#102',
      walletMemberUuid: memberUuid,
      walletMemberId: memberCode,
      activityKind: 'OPEN_TIMER_SESSION',
      version: 1,
    },
    {
      id: 'ses-e2e-split',
      stationId: '50-ps5-a',
      setupTypeId: 'tv50_ps5',
      setupTitle: '50 A PS5',
      stationName: '50 A PS5',
      platform: 'PS5',
      playerCount: 2,
      initialPlayerCount: 2,
      mode: 'FIXED',
      plannedDurationMinutes: 60,
      startTime: new Date(nowMs - 110 * MIN).toISOString(),
      actualStartTime: new Date(nowMs - 110 * MIN).toISOString(),
      segmentStartTime: new Date(nowMs - 75 * MIN).toISOString(),
      finalEndTime: new Date(nowMs - 65 * MIN).toISOString(),
      completedAt: new Date(nowMs - 65 * MIN).toISOString(),
      originSessionId: 'ses-e2e-open',
      parentSessionId: 'ses-e2e-open',
      isPaused: false,
      totalPauseSeconds: 0,
      totalPlayedSeconds: 600,
      segmentPlayedSeconds: 600,
      status: 'completed',
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      businessDate: todayIso,
      tokenDisplay: '#103',
      walletMemberUuid: memberUuid,
      walletMemberId: memberCode,
      activityKind: 'SPLIT_TRANSFER_SEGMENT',
      version: 1,
    },
    {
      id: 'ses-e2e-unbilled',
      stationId: '32-ps4-c',
      setupTypeId: 'tv32_ps4',
      setupTitle: '32 C PS4',
      stationName: '32 C PS4',
      platform: 'PS4',
      playerCount: 1,
      initialPlayerCount: 1,
      mode: 'FIXED',
      plannedDurationMinutes: 60,
      startTime: new Date(nowMs - 15 * MIN).toISOString(),
      endTime: new Date(nowMs + 45 * MIN).toISOString(),
      actualStartTime: new Date(nowMs - 15 * MIN).toISOString(),
      currentEndTime: new Date(nowMs + 45 * MIN).toISOString(),
      isPaused: false,
      totalPauseSeconds: 0,
      totalPlayedSeconds: 900,
      segmentPlayedSeconds: 900,
      status: 'active',
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      businessDate: todayIso,
      tokenDisplay: '#104',
      walletMemberUuid: memberUuid,
      walletMemberId: memberCode,
      activityKind: 'WALKIN_SESSION',
      version: 1,
      foodOrders: [
        { foodItemId: 'cold_coffee', foodName: 'Cold Coffee', quantity: 1, unitPriceInr: 90, lineTotalInr: 90, categoryName: 'Milkshakes & Beverages', itemType: 'FOOD' },
      ],
    },
  ];

  const bookings = [
    {
      id: 'bk-e2e-cancelled',
      stationId: '65-ps5-a',
      setupTypeId: 'tv65_ps5',
      stationName: '65 A PS5',
      setupTitle: '65 A PS5',
      platform: 'PS5',
      playerCount: 2,
      customerName: 'Arjun Mehta',
      customerPhone: '9877001122',
      mode: 'FIXED',
      scheduledDate: todayIso,
      businessDate: todayIso,
      scheduledStartTime: new Date(nowMs + 120 * MIN).toISOString(),
      scheduledEndTime: new Date(nowMs + 180 * MIN).toISOString(),
      durationMinutes: 60,
      status: 'CANCELLED',
      tokenDisplay: '#201',
      paymentStatus: 'PAID',
      paidAmountInr: 150,
      advanceRefundStatus: 'REFUNDED_CASH',
      refundedCashInr: 150,
      refundedUpiInr: 0,
      cancellationReason: 'Customer postponed',
      foodItems: [{ itemId: 'maggi', name: 'Maggi', quantity: 2 }],
      walletMemberUuid: memberUuid,
      walletMemberId: memberCode,
      createdAtIso: new Date(nowMs - 40 * MIN).toISOString(),
    },
  ];

  const transactions = [
    {
      id: 'tx-e2e-open',
      memberUuid,
      transactionType: 'OPENING_CREDIT',
      direction: 'CREDIT',
      sourceType: 'REGISTRATION',
      sourceId: memberUuid,
      amountInr: 2500,
      previousBalanceInr: 0,
      resultingBalanceInr: 2500,
      paymentMethod: 'CASH',
      paymentReference: null,
      notes: 'Initial wallet load',
      createdAt: new Date(nowMs - 20 * DAY).toISOString(),
    },
    {
      id: 'tx-e2e-pos-debit',
      memberUuid,
      transactionType: 'BILL_DEBIT',
      direction: 'DEBIT',
      sourceType: 'POS_BILL',
      sourceId: '88888888-8888-4888-8888-888888880001',
      amountInr: 250,
      previousBalanceInr: 2500,
      resultingBalanceInr: 2250,
      paymentMethod: 'WALLET',
      paymentReference: null,
      notes: 'POS split bill RD-88001',
      createdAt: new Date(nowMs - 10 * MIN).toISOString(),
    },
  ];

  const foodOrderEvents = [
    {
      id: 'fe-e2e-1',
      sessionId: 'ses-e2e-billed',
      stationName: '32 A PS4',
      tokenDisplay: '#101',
      saveMode: 'SET',
      actionKind: 'CREATED',
      submittedItems: [{ foodItemId: 'maggi', foodName: 'Maggi', quantity: 1 }],
      resultingOrders: [{ foodItemId: 'maggi', foodName: 'Maggi', quantity: 1 }],
      actorUid: 'e2e_admin_uid',
      createdAtIso: new Date(nowMs - 170 * MIN).toISOString(),
    },
    {
      id: 'fe-e2e-2',
      sessionId: 'ses-e2e-unbilled',
      stationName: '32 C PS4',
      tokenDisplay: '#104',
      saveMode: 'ADD',
      actionKind: 'ADDED',
      submittedItems: [{ foodItemId: 'cold_coffee', foodName: 'Cold Coffee', quantity: 1 }],
      resultingOrders: [{ foodItemId: 'cold_coffee', foodName: 'Cold Coffee', quantity: 1 }],
      actorUid: 'e2e_admin_uid',
      createdAtIso: new Date(nowMs - 12 * MIN).toISOString(),
    },
  ];

  const audits = [];
  const sessionBills = [billedSessionBill];

  function buildProfile() {
    const activePos = posBills.filter((b) => !b.isVoided);
    const activeSb = sessionBills.filter((sb) => !sb.isVoided);
    const voided = [
      ...posBills.filter((b) => b.isVoided).map((b) => ({ ...b, billKind: 'POS_BILL' })),
      ...sessionBills.filter((sb) => sb.isVoided).map((sb) => ({ ...sb, billKind: 'SESSION_BILL' })),
    ];

    const billedFoodItems = [];
    for (const b of activePos) {
      for (const fi of b.foodItems || []) {
        billedFoodItems.push({
          sourceKind: 'POS_BILL',
          sourceId: b.id,
          sourceLabel: b.billNumber,
          businessDate: b.businessDate,
          stationName: null,
          foodItemId: fi.foodItemId,
          foodName: fi.foodNameSnapshot,
          categoryName: fi.categoryLabelSnapshot,
          itemType: fi.itemTypeSnapshot,
          sourceType: 'POS_COUNTER',
          bookingQuantity: 0,
          sessionQuantity: fi.quantity,
          quantity: fi.quantity,
          unitPriceInr: fi.unitPriceSnapshotInr,
          lineTotalInr: fi.lineTotalInr,
          isBilled: true,
          isPendingPrice: false,
          timestampIso: b.createdAtIso,
        });
      }
    }
    for (const sb of activeSb) {
      for (const sbi of sb.items || []) {
        billedFoodItems.push({
          sourceKind: 'SESSION_BILL',
          sourceId: sb.id,
          sourceLabel: sb.billNumber,
          sessionId: sb.sessionId,
          businessDate: sb.businessDate,
          stationName: sb.setupNameSnapshot,
          foodItemId: sbi.foodItemId,
          foodName: sbi.foodNameSnapshot,
          categoryName: sbi.categoryLabelSnapshot,
          itemType: sbi.itemTypeSnapshot,
          sourceType: sbi.sourceTypeSnapshot,
          bookingQuantity: sbi.bookingQuantity,
          sessionQuantity: sbi.sessionQuantity,
          quantity: sbi.quantity,
          unitPriceInr: sbi.unitPriceSnapshotInr,
          lineTotalInr: sbi.lineTotalInr,
          isBilled: true,
          isPendingPrice: false,
          timestampIso: sb.createdAtIso,
        });
      }
    }

    const pendingFoodItems = [];
    for (const s of sessions) {
      const hasActiveBill = activeSb.some((sb) => sb.sessionId === s.id);
      if (hasActiveBill || s.status === 'cancelled') continue;
      for (const fo of s.foodOrders || []) {
        pendingFoodItems.push({
          sourceKind: 'PENDING_SESSION',
          sourceId: s.id,
          sourceLabel: s.tokenDisplay,
          sessionId: s.id,
          businessDate: s.businessDate,
          stationName: s.stationName,
          foodItemId: fo.foodItemId,
          foodName: fo.foodName,
          categoryName: fo.categoryName,
          itemType: fo.itemType,
          sourceType: 'SESSION',
          bookingQuantity: 0,
          sessionQuantity: fo.quantity,
          quantity: fo.quantity,
          unitPriceInr: fo.unitPriceInr,
          lineTotalInr: fo.lineTotalInr,
          isBilled: false,
          isPendingPrice: false,
          timestampIso: s.startTime,
        });
      }
    }

    const posBilledRevenueInr = activePos.reduce((a, b) => a + b.totalAmountInr, 0);
    const posFoodBilledInr = activePos.reduce((a, b) => a + b.foodSubtotalInr, 0);
    const sessionBilledRevenueInr = activeSb.reduce((a, b) => a + b.finalTotalInr, 0);
    const sessionGameplayBilledInr = activeSb.reduce((a, b) => a + b.gameplayAmountInr, 0);
    const sessionFoodBilledInr = activeSb.reduce((a, b) => a + b.foodSubtotalInr, 0);
    const pendingFoodAmountInr = pendingFoodItems.reduce((a, f) => a + (f.lineTotalInr || 0), 0);
    const pendingFoodUnitsTotal = pendingFoodItems.reduce((a, f) => a + f.quantity, 0);
    const billedFoodUnitsTotal = billedFoodItems.reduce((a, f) => a + f.quantity, 0);
    // Overlap-free actual seconds = 1500 (ses-e2e-billed) + 2100 (ses-e2e-open) + 600 (ses-e2e-split) + (900 if ses-e2e-unbilled exists)
    const unbilledExists = sessions.some((s) => s.id === 'ses-e2e-unbilled');
    const actualPlaySecondsTotal = 1500 + 2100 + 600 + (unbilledExists ? 900 : 0);
    const plannedGameMinutesTotal = sessions.reduce((a, s) => a + (s.plannedDurationMinutes || 0), 0);

    const activeSessionEvents = foodOrderEvents.filter((ev) =>
      sessions.some((s) => s.id === ev.sessionId) || activeSb.some((sb) => sb.sessionId === ev.sessionId) || voided.some((v) => v.sessionId === ev.sessionId),
    );

    const historyItems = [
      ...sessions.map((s) => {
        const sb = sessionBills.find((b) => b.sessionId === s.id) || null;
        return {
          recordType: 'SESSION',
          recordId: s.id,
          referenceCode: s.tokenDisplay,
          billNumber: sb ? sb.billNumber : null,
          bookingId: null,
          sessionId: s.id,
          sessionBillId: sb ? sb.id : null,
          sessionBill: sb,
          businessDate: s.businessDate,
          tokenDisplay: s.tokenDisplay,
          stationLabel: s.stationName,
          setupTitle: s.setupTitle,
          platform: s.platform,
          customerName: s.customerName,
          customerPhone: s.customerPhone,
          playerCount: s.playerCount,
          gameplayAmountInr: sb && !sb.isVoided ? sb.gameplayAmountInr : 0,
          foodSubtotalInr: sb && !sb.isVoided ? sb.foodSubtotalInr : (s.foodOrders || []).reduce((sum, fo) => sum + (fo.lineTotalInr || 0), 0),
          totalAmountInr: sb && !sb.isVoided ? sb.finalTotalInr : 0,
          foodItemsCount: sb && !sb.isVoided ? sb.foodItemsCount : (s.foodOrders || []).length,
          plannedDurationMinutes: s.plannedDurationMinutes,
          actualPlayedSeconds: s.totalPlayedSeconds,
          segmentPlayedSeconds: s.segmentPlayedSeconds,
          pauseSeconds: s.totalPauseSeconds,
          totalPauseSeconds: s.totalPauseSeconds,
          startedAtIso: s.actualStartTime,
          segmentStartAtIso: s.segmentStartTime || null,
          endedAtIso: s.finalEndTime || s.endTime || null,
          status: s.status.toUpperCase(),
          activityKind: s.activityKind,
          paymentStatus: sb ? (sb.isVoided ? 'VOIDED' : 'BILLED') : 'UNBILLED',
          isVoided: Boolean(sb?.isVoided),
          occurredAtIso: s.actualStartTime,
          foodItems: [],
        };
      }),
      ...bookings.map((b) => ({
        recordType: 'BOOKING',
        recordId: b.id,
        referenceCode: b.tokenDisplay,
        billNumber: null,
        bookingId: b.id,
        sessionId: null,
        sessionBillId: null,
        businessDate: b.businessDate,
        tokenDisplay: b.tokenDisplay,
        stationLabel: b.stationName,
        setupTitle: b.setupTitle,
        platform: b.platform,
        customerName: b.customerName,
        customerPhone: b.customerPhone,
        playerCount: b.playerCount,
        gameplayAmountInr: 0,
        foodSubtotalInr: 0,
        totalAmountInr: b.paidAmountInr,
        advancePaidInr: b.paidAmountInr,
        advanceRefundStatus: b.advanceRefundStatus,
        refundCashInr: b.refundedCashInr,
        refundUpiInr: b.refundedUpiInr,
        voidReason: b.cancellationReason,
        scheduledStartTimeIso: b.scheduledStartTime,
        foodItemsCount: (b.foodItems || []).length,
        plannedDurationMinutes: b.durationMinutes,
        actualPlayedSeconds: 0,
        segmentPlayedSeconds: 0,
        status: b.status,
        activityKind: 'CANCELLED_BOOKING',
        paymentStatus: b.paymentStatus,
        isVoided: false,
        occurredAtIso: b.createdAtIso,
        foodItems: [],
      })),
    ];

    const summary = {
      walletBalanceInr: member.walletBalanceInr,
      totalTopupsInr: 2500,
      totalWalletDebitsInr: 250,
      totalWalletReversalsInr: transactions.filter((t) => t.transactionType === 'REVERSAL').reduce((a, t) => a + t.amountInr, 0),
      netWalletDebitsInr: transactions.filter((t) => t.transactionType === 'REVERSAL').length > 0 ? 0 : 250,
      totalCashPaidInr: activePos.reduce((a, b) => a + b.cashAmountInr, 0),
      totalUpiPaidInr: activePos.reduce((a, b) => a + b.upiAmountInr, 0),
      totalWalletPaidOnBillsInr: activePos.reduce((a, b) => a + b.walletAmountInr, 0),
      totalDueOnBillsInr: 0,
      posBilledRevenueInr,
      posSetupBilledInr: activePos.reduce((a, b) => a + b.setupSubtotalInr, 0),
      posFoodBilledInr,
      sessionBilledRevenueInr,
      sessionGameplayBilledInr,
      sessionGameplayInr: sessionGameplayBilledInr,
      sessionFoodBilledInr,
      totalBilledRevenueInr: posBilledRevenueInr + sessionBilledRevenueInr,
      billedFoodAmountInr: posFoodBilledInr + sessionFoodBilledInr,
      pendingFoodAmountInr,
      foodSpentInr: posFoodBilledInr + sessionFoodBilledInr,
      billedFoodUnitsTotal,
      pendingFoodUnitsTotal,
      pendingFoodOrdersCount: pendingFoodItems.length > 0 ? 1 : 0,
      pendingFoodPriceCount: 0,
      foodOrdersCount: activePos.filter((b) => b.foodSubtotalInr > 0).length + activeSb.filter((sb) => sb.foodSubtotalInr > 0).length + (pendingFoodItems.length > 0 ? 1 : 0),
      posBillsCount: activePos.length,
      sessionBillsCount: activeSb.length,
      voidedPosBillsCount: posBills.filter((b) => b.isVoided).length,
      voidedPosAmountInr: posBills.filter((b) => b.isVoided).reduce((a, b) => a + b.totalAmountInr, 0),
      voidedSessionBillsCount: sessionBills.filter((sb) => sb.isVoided).length,
      voidedSessionAmountInr: sessionBills.filter((sb) => sb.isVoided).reduce((a, sb) => a + sb.finalTotalInr, 0),
      sessionsCount: sessions.length,
      completedSessionsCount: sessions.filter((s) => s.status === 'completed').length,
      activeSessionsCount: sessions.filter((s) => s.status === 'active').length,
      bookingsCount: bookings.length,
      lastStationLabel: sessions[sessions.length - 1]?.stationName || '32 A PS4',
      actualPlaySecondsTotal,
      todayActualPlaySeconds: actualPlaySecondsTotal,
      plannedGameMinutesTotal,
      gameMinutesTotal: Math.round(actualPlaySecondsTotal / 60),
      todayGameMinutes: Math.round(actualPlaySecondsTotal / 60),
    };

    return {
      ok: true,
      member,
      summary,
      linkedActivity: summary,
      bills: activePos,
      sessionBills: activeSb,
      voidedBills: voided,
      foodItems: [...billedFoodItems, ...pendingFoodItems],
      foodOrderEvents: activeSessionEvents,
      transactions,
      historyItems,
      audits,
    };
  }

  return {
    todayIso,
    member,
    posBills,
    sessionBills,
    sessions,
    bookings,
    transactions,
    foodOrderEvents,
    audits,
    buildProfile,
  };
}

function startStatefulE2EServer(htmlContent) {
  const state = createInitialState();
  const sseClients = new Set();

  function broadcastEvent(table, eventType, record) {
    const payload = `data: ${JSON.stringify({ table, eventType, record })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  function buildHistoryRecordForSession(s) {
    const sb = state.sessionBills.find((b) => b.sessionId === s.id) || null;
    return {
      id: s.id,
      sessionId: s.id,
      stationId: s.stationId,
      stationName: s.stationName,
      setupTitle: s.setupTitle,
      platform: s.platform,
      customerName: s.customerName,
      customerPhone: s.customerPhone,
      playerCount: s.playerCount,
      initialPlayerCount: s.initialPlayerCount,
      mode: s.mode,
      plannedDurationMinutes: s.plannedDurationMinutes,
      durationMinutes: Math.round((s.totalPlayedSeconds || 0) / 60),
      totalPlayedSeconds: s.totalPlayedSeconds,
      totalPauseSeconds: s.totalPauseSeconds,
      startTime: s.startTime,
      actualStartTime: s.actualStartTime,
      endTime: s.finalEndTime || s.endTime,
      completedAt: s.completedAt || s.finalEndTime,
      completedAtIso: s.completedAt || s.finalEndTime,
      businessDate: s.businessDate,
      tokenDisplay: s.tokenDisplay,
      status: s.status.toUpperCase(),
      walletMemberUuid: s.walletMemberUuid,
      walletMemberId: s.walletMemberId,
      sessionBillId: sb ? sb.id : null,
      sessionBill: sb,
      foodOrders: s.foodOrders || [],
      totalAmount: sb && !sb.isVoided ? sb.finalTotalInr : 0,
      version: s.version || 1,
    };
  }

  function handleRpc(fnName, params = {}) {
    if (fnName === 'rd_get_current_firebase_role') {
      return { data: { ok: true, role: 'admin', isAdmin: true } };
    }
    if (fnName === 'rd_auto_end_midnight_sessions' || fnName === 'rd_mark_due_bookings_ready') {
      return { data: { updatedCount: 0, endedCount: 0 } };
    }
    if (fnName === 'rd_staff_dashboard_snapshot') {
      return {
        data: {
          serverTime: new Date().toISOString(),
          sessions: state.sessions,
          bookings: state.bookings,
          stations: [
            { id: '32-ps4-a', setupTypeId: 'tv32_ps4', name: '32 A PS4', label: '32-A', category: 'tv32_ps4', status: 'available', hourlyRate: 100 },
            { id: '32-ps4-c', setupTypeId: 'tv32_ps4', name: '32 C PS4', label: '32-C', category: 'tv32_ps4', status: state.sessions.some((s) => s.stationId === '32-ps4-c' && s.status === 'active') ? 'occupied' : 'available', hourlyRate: 100 },
            { id: '50-ps5-a', setupTypeId: 'tv50_ps5', name: '50 A PS5', label: '50-A', category: 'tv50_ps5', status: 'available', hourlyRate: 150 },
            { id: '50-ps5-b', setupTypeId: 'tv50_ps5', name: '50 B PS5', label: '50-B', category: 'tv50_ps5', status: 'available', hourlyRate: 150 },
          ],
          daySummary: { totalRevenue: 0 },
          activeConflicts: [],
        },
      };
    }
    if (fnName === 'rd_get_wallet_home_overview') {
      const prof = state.buildProfile();
      return {
        data: {
          ok: true,
          summary: {
            walletPoolInr: prof.member.walletBalanceInr,
            registeredCount: 1,
            activeCount: 1,
            expiringSoonCount: 0,
            expiredCount: 0,
            archivedCount: 0,
            blockedCount: 0,
          },
          members: [prof.member],
          transactions: prof.transactions.slice(0, 8),
          generatedAt: new Date().toISOString(),
        },
      };
    }
    if (fnName === 'rd_list_wallet_members' || fnName === 'rd_search_wallet_members') {
      return {
        data: {
          members: [state.member],
          totalCount: 1,
          counts: { all: 1, active: 1, expiringSoon: 0, expired: 0, blocked: 0, archived: 0, walletPoolInr: state.member.walletBalanceInr },
        },
      };
    }
    if (fnName === 'rd_get_wallet_member_profile') {
      return { data: state.buildProfile() };
    }
    if (fnName === 'rd_get_wallet_member_history') {
      const prof = state.buildProfile();
      return { data: { ok: true, items: prof.historyItems, totalCount: prof.historyItems.length } };
    }
    if (fnName === 'rd_pos_get_pricing_rules') {
      return {
        data: {
          pricingVersion: 1,
          foodCategories: [{ id: 'noodles', name: 'Noodles', sortOrder: 0, isActive: true }],
          setups: [{ id: '32-A', code: '32-A', name: '32 A', setupCode: '32-A', displayName: '32 A', category: '32_ps4', categoryLabel: '32 PS4', platform: 'PS4', maxPlayers: 2, isActive: true }],
          rules: [{ id: 'rule-32a-1p', setupId: '32-A', setupCode: '32-A', displayName: '32 A', category: '32_ps4', categoryLabel: '32 PS4', platform: 'PS4', maxPlayers: 2, playerCount: 1, hourlyRateInr: 100, extensionRateInr: 50, isActive: true }],
          foodItems: [
            { id: 'maggi', code: 'maggi', displayName: 'Maggi', categoryId: 'noodles', categoryLabel: 'Noodles', itemType: 'FOOD', priceInr: 80, isActive: true, sortOrder: 0 },
            { id: 'cold_coffee', code: 'cold_coffee', displayName: 'Cold Coffee', categoryId: 'noodles', categoryLabel: 'Noodles', itemType: 'FOOD', priceInr: 90, isActive: true, sortOrder: 1 },
          ],
        },
      };
    }
    if (fnName === 'rd_pos_list_bills') {
      const active = state.posBills.filter((b) => !b.isVoided);
      const totalSalesInr = active.reduce((a, b) => a + b.totalAmountInr, 0);
      return {
        data: {
          items: active,
          totalCount: active.length,
          summary: {
            totalBills: active.length,
            totalSalesInr,
            cashTotalInr: active.reduce((a, b) => a + b.cashAmountInr, 0),
            upiTotalInr: active.reduce((a, b) => a + b.upiAmountInr, 0),
            walletTotalInr: active.reduce((a, b) => a + b.walletAmountInr, 0),
            totalDueInr: 0,
            setupSalesInr: active.reduce((a, b) => a + b.setupSubtotalInr, 0),
            foodSalesInr: active.reduce((a, b) => a + b.foodSubtotalInr, 0),
          },
        },
      };
    }
    if (fnName === 'rd_pos_get_bill') {
      const idOrNum = String(params.p_bill_id || '');
      const b = state.posBills.find((x) => x.id === idOrNum || x.billNumber === idOrNum);
      return b ? { data: b } : { error: { message: 'POS bill not found.' } };
    }
    if (fnName === 'rd_pos_get_financials') {
      const active = state.posBills.filter((b) => !b.isVoided);
      return {
        data: {
          totalBills: active.length,
          totalBilledSalesInr: active.reduce((a, b) => a + b.totalAmountInr, 0),
          totalSalesInr: active.reduce((a, b) => a + b.totalAmountInr, 0),
          cashSalesInr: active.reduce((a, b) => a + b.cashAmountInr, 0),
          upiSalesInr: active.reduce((a, b) => a + b.upiAmountInr, 0),
          walletSalesInr: active.reduce((a, b) => a + b.walletAmountInr, 0),
          categoryBreakdown: [],
          foodCategoryBreakdown: [],
        },
      };
    }
    if (fnName === 'rd_pos_delete_bill') {
      const p = params.p_payload || {};
      const b = state.posBills.find((x) => x.id === p.billId);
      if (!b) return { error: { message: 'POS bill not found.' } };
      if (b.isVoided) return { error: { message: 'Already voided', code: '23505' } };

      b.isVoided = true;
      b.voidedAtIso = new Date().toISOString();
      b.voidedBy = 'e2e_admin_uid';
      b.voidReason = p.deletionReason || 'Admin void';
      b.refundCashInr = b.cashAmountInr;
      b.refundUpiInr = b.upiAmountInr;
      b.refundWalletInr = b.walletAmountInr;
      b.refundMethod = 'WALLET_AND_CASH_UPI';

      let revTxId = null;
      if (b.walletAmountInr > 0) {
        const prev = state.member.walletBalanceInr;
        state.member.walletBalanceInr = prev + b.walletAmountInr;
        revTxId = 'tx-e2e-rev-' + Date.now();
        state.transactions.unshift({
          id: revTxId,
          memberUuid: state.member.id,
          transactionType: 'REVERSAL',
          direction: 'CREDIT',
          sourceType: 'POS_BILL_VOID',
          sourceId: b.id,
          amountInr: b.walletAmountInr,
          previousBalanceInr: prev,
          resultingBalanceInr: state.member.walletBalanceInr,
          paymentMethod: 'WALLET',
          paymentReference: b.billNumber,
          notes: `Void reversal for ${b.billNumber}: ${b.voidReason}`,
          createdAt: new Date().toISOString(),
        });
      }
      state.audits.unshift({
        id: 'aud-pos-void-' + Date.now(),
        actionType: 'POS_BILL_VOIDED',
        actorUid: 'e2e_admin_uid',
        reason: b.voidReason,
        createdAt: new Date().toISOString(),
      });
      broadcastEvent('pos_bills', 'UPDATE', { id: b.id, is_voided: true });
      broadcastEvent('wallet_transactions', 'INSERT', { id: revTxId });
      return {
        data: {
          ok: true,
          deletedBillId: b.id,
          billNumber: b.billNumber,
          deleteMode: 'VOID_REVERSAL',
          refundMethod: b.refundMethod,
          refundCashInr: b.refundCashInr,
          refundUpiInr: b.refundUpiInr,
          refundWalletInr: b.refundWalletInr,
          walletReversalTransactionId: revTxId,
          deletionAudit: {
            id: 'del-e2e-1',
            billNumber: b.billNumber,
            businessDate: b.businessDate,
            deletedTotalInr: b.totalAmountInr,
            cashAmountInr: b.cashAmountInr,
            upiAmountInr: b.upiAmountInr,
            walletAmountInr: b.walletAmountInr,
            deleteMode: 'VOID_REVERSAL',
            refundMethod: b.refundMethod,
            refundCashInr: b.refundCashInr,
            refundUpiInr: b.refundUpiInr,
            refundWalletInr: b.refundWalletInr,
            deletionReason: b.voidReason,
            deletedBy: 'e2e_admin_uid',
            deletedAtIso: b.voidedAtIso,
          },
        },
      };
    }
    if (fnName === 'rd_get_history_detail') {
      const id = String(params.p_id || '');
      const s = state.sessions.find((x) => x.id === id);
      if (!s) return { error: { message: 'History record not found.' } };
      return { data: buildHistoryRecordForSession(s) };
    }
    if (fnName === 'rd_void_session_bill') {
      const sb = state.sessionBills.find((b) => b.id === params.p_bill_id);
      if (!sb) return { error: { message: 'Session bill not found.' } };
      if (sb.isVoided) return { error: { message: 'Already voided', code: '23505' } };
      sb.isVoided = true;
      sb.voidedAtIso = new Date().toISOString();
      sb.voidedBy = 'e2e_admin_uid';
      sb.voidReason = params.p_reason || 'Admin void';
      sb.refundMethod = params.p_refund_method || 'CASH';
      sb.refundCashInr = Number(params.p_refund_cash_inr ?? sb.finalTotalInr);
      sb.refundUpiInr = Number(params.p_refund_upi_inr ?? 0);
      state.audits.unshift({
        id: 'aud-sb-void-' + Date.now(),
        actionType: 'SESSION_BILL_VOIDED',
        actorUid: 'e2e_admin_uid',
        reason: sb.voidReason,
        createdAt: new Date().toISOString(),
      });
      broadcastEvent('session_bills', 'UPDATE', { id: sb.id, is_voided: true });
      return { data: { ok: true, bill: sb } };
    }
    if (fnName === 'rd_delete_unbilled_session') {
      const idx = state.sessions.findIndex((s) => s.id === params.p_session_id);
      if (idx === -1) return { error: { message: 'Session not found.' } };
      const removed = state.sessions.splice(idx, 1)[0];
      state.audits.unshift({
        id: 'aud-ses-del-' + Date.now(),
        actionType: 'SESSION_DELETED',
        actorUid: 'e2e_admin_uid',
        reason: params.p_reason || 'Deleted unbilled session',
        createdAt: new Date().toISOString(),
      });
      broadcastEvent('sessions', 'DELETE', { id: removed.id });
      return {
        data: {
          ok: true,
          deletedSessionId: removed.id,
          stationId: removed.stationId,
          auditId: 'sesdel-aud-1',
          deletionReason: params.p_reason,
        },
      };
    }
    return { data: { ok: true } };
  }

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && reqUrl.pathname === '/clock.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(`(() => {
          const OrigDate = globalThis.Date;
          const bootRealMs = OrigDate.now();
          const targetStartMs = OrigDate.parse('2027-01-01T14:00:00+05:30');
          const fakeNowMs = () => targetStartMs + Math.max(0, OrigDate.now() - bootRealMs);
          class E2eClockDate extends OrigDate {
            constructor(...args) {
              super(...(args.length === 0 ? [fakeNowMs()] : args));
            }
            static now() {
              return fakeNowMs();
            }
          }
          globalThis.Date = E2eClockDate;
        })();`);
        return;
      }
      if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlContent);
        return;
      }
      if (req.method === 'GET' && reqUrl.pathname === '/__e2e_api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('event: connected\ndata: {}\n\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }
      if (req.method === 'POST' && reqUrl.pathname === '/__e2e_api/rpc') {
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}');
            const out = handleRpc(parsed.fnName, parsed.params || {});
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(out));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : 'Server error' } }));
          }
        });
        return;
      }
      if (req.method === 'POST' && reqUrl.pathname === '/__e2e_api/from') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [], error: null }));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function buildCrossPageE2EHtml() {
  const entrySource = `
    import React, { useEffect, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import './client/src/index.css';
    import './client/src/styles/rd-theme.css';
    import './client/src/styles/digital-wallet-home.css';
    import './client/src/styles/pos-bills.css';
    import './client/src/styles/session-billing.css';
    import { StaffAuthRoleContext } from './client/src/services/staffRoleService.ts';
    import { DigitalWalletHomeView } from './client/src/components/views/DigitalWalletHomeView.tsx';
    import { PosBillsView } from './client/src/components/views/PosBillsView.tsx';
    import { HistorySessionDetailView } from './client/src/components/views/HistorySessionDetailView.tsx';
    import { SessionDetailView } from './client/src/components/views/SessionDetailView.tsx';

    window.__e2ePrintCalls = [];
    window.print = function () { window.__e2ePrintCalls.push({ kind: 'window.print', at: Date.now() }); };

    function getHashTab() {
      const raw = (window.location.hash || '').replace(/^#\\/?/, '').trim();
      return raw || 'wallet';
    }

    function CrossPageHarness() {
      const [tab, setTab] = useState(getHashTab);
      const [memberId, setMemberId] = useState(() => window.sessionStorage.getItem('e2e_member_id') || null);
      const [posBillId, setPosBillId] = useState(() => window.sessionStorage.getItem('e2e_pos_bill_id') || '');
      const [posRoute, setPosRoute] = useState(() => window.sessionStorage.getItem('e2e_pos_route') || 'pos-all-bills');

      const switchTab = (next) => {
        window.location.hash = next;
        setTab(next);
      };

      useEffect(() => {
        const onHash = () => setTab(getHashTab());
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, []);

      const roleValue = {
        role: 'admin',
        isAdmin: true,
        isStaff: true,
        roleLabel: 'Admin',
        roleVerified: true,
        uid: 'e2e_admin_uid',
        email: 'admin@rd.test',
      };

      return (
        <StaffAuthRoleContext.Provider value={roleValue}>
          <div data-testid="e2e-harness-root" style={{ minHeight: '100vh', background: 'var(--bg-canvas, #FFF6EE)' }}>
            <nav
              data-testid="e2e-top-nav"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                padding: '10px 14px',
                borderBottom: '1px solid rgba(36, 35, 43, 0.12)',
                background: 'rgba(255,255,255,0.9)',
              }}
            >
              <button type="button" data-testid="e2e-nav-wallet" onClick={() => switchTab('wallet')}>
                Digital Members
              </button>
              <button
                type="button"
                data-testid="e2e-nav-pos"
                onClick={() => {
                  window.sessionStorage.setItem('e2e_pos_route', 'pos-all-bills');
                  setPosRoute('pos-all-bills');
                  switchTab('pos');
                }}
              >
                POS Bills
              </button>
              <button type="button" data-testid="e2e-nav-hist-billed" onClick={() => switchTab('hist-billed')}>
                History Billed (SB-88001)
              </button>
              <button type="button" data-testid="e2e-nav-session-unbilled" onClick={() => switchTab('session-unbilled')}>
                Active Unbilled (#104)
              </button>
            </nav>

            <main style={{ padding: '12px' }}>
              {tab === 'wallet' && (
                <DigitalWalletHomeView
                  onNavigate={(view, id) => {
                    if (view === 'pos-bill-detail' && id) {
                      window.sessionStorage.setItem('e2e_pos_bill_id', id);
                      window.sessionStorage.setItem('e2e_pos_route', 'pos-bill-detail');
                      setPosBillId(id);
                      setPosRoute('pos-bill-detail');
                      switchTab('pos');
                    }
                  }}
                  initialMemberId={memberId}
                  onMemberRouteChange={(id) => {
                    setMemberId(id);
                    if (id) window.sessionStorage.setItem('e2e_member_id', id);
                    else window.sessionStorage.removeItem('e2e_member_id');
                  }}
                />
              )}
              {tab === 'pos' && (
                <PosBillsView
                  activeRoute={posRoute}
                  selectedBillId={posBillId}
                  onNavigate={(view, entityId) => {
                    if (view === 'pos-bill-detail' && entityId) {
                      window.sessionStorage.setItem('e2e_pos_bill_id', entityId);
                      window.sessionStorage.setItem('e2e_pos_route', 'pos-bill-detail');
                      setPosBillId(entityId);
                      setPosRoute('pos-bill-detail');
                      return;
                    }
                    if (view === 'pos-all-bills' || view === 'pos-bills') {
                      window.sessionStorage.setItem('e2e_pos_route', 'pos-all-bills');
                      setPosRoute('pos-all-bills');
                      return;
                    }
                    if (view === 'settings-digital-wallet' && entityId) {
                      window.sessionStorage.setItem('e2e_member_id', entityId);
                      setMemberId(entityId);
                      switchTab('wallet');
                    }
                  }}
                />
              )}
              {tab === 'hist-billed' && (
                <HistorySessionDetailView
                  sessionId="ses-e2e-billed"
                  onNavigate={(view) => {
                    if (view === 'history') switchTab('wallet');
                  }}
                />
              )}
              {tab === 'session-unbilled' && (
                <SessionDetailView
                  sessionId="ses-e2e-unbilled"
                  onBack={() => switchTab('wallet')}
                />
              )}
            </main>
          </div>
        </StaffAuthRoleContext.Provider>
      );
    }

    createRoot(document.getElementById('root')).render(React.createElement(CrossPageHarness));
  `;

  const mockPlugin = {
    name: 'crosspage-e2e-mocks',
    setup(build) {
      build.onResolve({ filter: /[\\/](firebase|supabase)\.ts$/ }, (args) => {
        if (args.path.endsWith('firebase.ts')) return { path: 'mock-firebase', namespace: 'mock-firebase' };
        return { path: 'mock-supabase', namespace: 'mock-supabase' };
      });
      build.onLoad({ filter: /.*/, namespace: 'mock-firebase' }, () => ({
        contents: `
          export const firebaseAuth = {
            currentUser: { uid: 'e2e_admin_uid', email: 'admin@rd.test' },
            onIdTokenChanged: () => () => {},
          };
          export const firebaseAuthPersistenceReady = Promise.resolve();
          export const getFirebaseIdToken = async () => 'e2e_firebase_admin_token';
          export const getFirebaseIdTokenResult = async () => ({ token: 'e2e_firebase_admin_token', claims: { role: 'admin', admin: true } });
          export const signOutFromFirebase = async () => {};
          export default {};
        `,
        loader: 'js',
      }));
      build.onLoad({ filter: /.*/, namespace: 'mock-supabase' }, () => ({
        contents: `
          export function isSupabaseConfigured() { return true; }
          export function getSupabaseUrl() { return window.location.origin; }
          export function getSupabasePublishableKey() { return 'e2e-mock-anon'; }
          export function normalizeSupabaseUrl(u) { return u; }

          const channelListeners = [];
          const sse = new EventSource('/__e2e_api/events');
          sse.onmessage = (ev) => {
            try {
              const msg = JSON.parse(ev.data || '{}');
              for (const l of channelListeners) {
                if (!l.table || l.table === msg.table) {
                  l.cb({ eventType: msg.eventType, new: msg.record, old: msg.record });
                }
              }
            } catch {}
          };

          function makeQuery(table) {
            const p = fetch('/__e2e_api/from', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ table }),
            }).then((r) => r.json());
            const b = {
              then: p.then.bind(p),
              catch: p.catch.bind(p),
              finally: p.finally.bind(p),
              maybeSingle: () => p.then((res) => ({ data: Array.isArray(res.data) ? res.data[0] || null : null, error: res.error })),
              single: () => p.then((res) => ({ data: Array.isArray(res.data) ? res.data[0] || null : null, error: res.error })),
            };
            return new Proxy(b, {
              get(target, prop) {
                if (prop in target) return target[prop];
                return () => b;
              },
            });
          }

          export const supabase = {
            realtime: { setAuth: async () => {} },
            channel() {
              const ch = {
                on(_type, filter, cb) {
                  channelListeners.push({ table: filter?.table || null, cb });
                  return ch;
                },
                subscribe(cb) {
                  setTimeout(() => cb && cb('SUBSCRIBED'), 5);
                  return ch;
                },
                unsubscribe: async () => {},
              };
              return ch;
            },
            removeChannel: async () => {},
            from: (table) => makeQuery(table),
            rpc: async (fnName, params = {}) => {
              const resp = await fetch('/__e2e_api/rpc', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fnName, params }),
              });
              const payload = await resp.json();
              return { data: payload.data ?? null, error: payload.error ?? null };
            },
          };
        `,
        loader: 'js',
      }));
    },
  };

  const result = await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: rootDir,
      sourcefile: 'crosspage-e2e-entry.tsx',
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    outdir: 'e2e-mem-out',
    jsx: 'automatic',
    plugins: [mockPlugin],
    loader: {
      '.png': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
      '.webp': 'dataurl',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
    },
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'import.meta.env.MODE': '"production"',
      'import.meta.env.VITE_SUPABASE_URL': '"http://127.0.0.1"',
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"e2e-mock"',
    },
  });

  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js'));
  const cssFile = result.outputFiles.find((f) => f.path.endsWith('.css'));
  assert.ok(jsFile, 'Expected bundled JS from esbuild');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RD Cross-Page Member Ledger E2E</title>
  <style>${cssFile ? cssFile.text : ''}</style>
</head>
<body class="rd-theme-dark">
  <div id="root"></div>
  <script src="/clock.js"></script>
  <script>${jsFile.text}</script>
</body>
</html>`;
}

async function runSuite() {
  console.log('\n=== DIGITAL MEMBERS CROSS-PAGE BROWSER E2E & PERSISTENCE ===');
  const html = await buildCrossPageE2EHtml();
  const { server, url } = await startStatefulE2EServer(html);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-crosspage-e2e-'));
  const chromePath = findBrowserExecutable();
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let wsBase = '';
  let targetBaseUrl = '';
  const startWait = Date.now();
  await new Promise((resolve, reject) => {
    const onData = (buf) => {
      const m = buf.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsBase = m[1];
        const u = new URL(wsBase);
        targetBaseUrl = `http://${u.host}`;
        resolve();
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('exit', (code) => {
      if (!wsBase) reject(new Error(`Browser exited early (${code})`));
    });
    setTimeout(() => {
      if (!wsBase && Date.now() - startWait > 14000) reject(new Error('Timed out starting headless browser'));
    }, 15000);
  });

  const cdpTargets = [];
  let passed = 0;
  let failed = 0;
  async function step(name, fn) {
    try {
      await fn();
      passed += 1;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err instanceof Error ? err.stack || err.message : String(err)}`);
      throw err;
    }
  }

  try {
    const listRes = await fetch(`${targetBaseUrl}/json/list`);
    const list = await listRes.json();
    const firstTarget = list.find((t) => t.type === 'page') || list[0];
    const cdp1 = new CdpClient(firstTarget.webSocketDebuggerUrl);
    await cdp1.connect();
    cdpTargets.push(cdp1);

    await cdp1.setViewport(1440, 900, false);
    await cdp1.send('Page.navigate', { url });
    await cdp1.waitForFn(
      () => Boolean(document.querySelector('[data-testid="e2e-harness-root"]') && document.body.innerText.includes('Arjun Mehta')),
      'initial home load',
    );

    await step('1. Desktop Member Profile + Reconciled Ledger displays split POS, actual vs pause vs planned time & canonical food', async () => {
      await cdp1.callFn(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
        if (!row) throw new Error('Member row not found');
        row.click();
      });
      await cdp1.waitForFn(
        () => Boolean(
          document.querySelector('[data-testid="dw-member-profile-view"]')
          && document.querySelector('[data-testid="dw-profile-billed-food"]')?.textContent?.includes('270')
        ),
        'Arjun Mehta hydrated profile with billed food ₹270',
      );

      const profText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-profile-view"]').innerText);
      assert.ok(profText.includes('2,250'), 'Expected wallet balance ₹2,250');
      assert.ok(profText.includes('270'), 'Expected Billed Food ₹270');
      assert.ok(profText.includes('90'), 'Expected Pending Food ₹90');
      assert.ok(profText.includes('RD-88001'), 'Expected Recent Bills to list POS RD-88001');
      assert.ok(profText.includes('SB-88001'), 'Expected Recent Bills to list Session Bill SB-88001');

      await cdp1.click('[data-testid="dw-profile-view-bills-btn"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-bills-view"]')), 'member activity & bills ledger');
      const stripText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-reconciled-strip"]').innerText);
      assert.ok(
        stripText.includes('620') && stripText.includes('270') && stripText.includes('90') && stripText.includes('250') && stripText.includes('100') && stripText.includes('40'),
        `Unexpected strip: ${stripText}`,
      );

      // Sessions tab shows split transfer segment 10m vs Plan 60m + opens SB-88001 receipt modal
      await cdp1.click('[data-testid="dw-ledger-tab-sessions"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-session-ledger-ses-e2e-split"]')), 'split session ledger item');
      const splitCardText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-session-ledger-ses-e2e-split"]').innerText);
      assert.ok(splitCardText.includes('Split / Transfer Segment') && splitCardText.includes('10m'), `Expected split 10m label: ${splitCardText}`);
      await cdp1.click('[data-testid="dw-open-session-bill-SB-88001"]');
      await cdp1.waitForFn(() => document.body.innerText.includes('SB-88001'), 'session bill modal');
      await cdp1.callFn(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      // Food tab verifies canonical food + audit-only timeline without double counting
      await cdp1.click('[data-testid="dw-ledger-tab-food"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-food-ledger"]')), 'canonical food ledger');
      const foodTabText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-food-ledger"]').innerText);
      assert.ok(foodTabText.includes('Chinese Bhel') && foodTabText.includes('Cold Coffee'));
      const eventsText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-food-events-log"]').innerText);
      assert.ok(eventsText.includes('ADDED') && eventsText.includes('CREATED'), 'Expected audit-only food events log');

      // Bookings & Voided tab shows cancelled booking Cash advance refund ₹150
      await cdp1.click('[data-testid="dw-ledger-tab-bookings_void"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-bookings-list"]')), 'bookings ledger');
      const bkText = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-bookings-list"]').innerText);
      assert.ok(bkText.includes('150') && bkText.includes('CANCELLED'), `Expected cancelled refund info: ${bkText}`);

      const overflow = await cdp1.callFn(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `Desktop overflow ${overflow}px`);
    });

    await step('2. POS Bill Void & Reverse syncs Wallet ₹2,500, Transaction Reversal, Active POS ₹0 & Voided Audit to Member Details', async () => {
      await cdp1.click('[data-testid="e2e-nav-pos"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-bill-card-RD-88001"] .pos-ab-view-btn')), 'POS All Bills showing RD-88001');
      await cdp1.click('[data-testid="pos-bill-card-RD-88001"] .pos-ab-view-btn');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-bill-detail-page"]')), 'POS Bill Detail page');

      await cdp1.callFn(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Delete Permanently'));
        if (!btn) throw new Error('Delete Permanently button missing');
        btn.click();
      });
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="pos-bill-delete-modal"]')), 'POS delete/void modal');
      await cdp1.click('[data-testid="pos-delete-confirm-checkbox"]');
      const btnText = await cdp1.callFn(() => document.querySelector('[data-testid="pos-delete-confirm-btn"]')?.innerText);
      assert.ok(btnText?.includes('Void & Reverse'), `Expected Void & Reverse CTA, got ${btnText}`);
      await cdp1.click('[data-testid="pos-delete-confirm-btn"]');
      await cdp1.waitForFn(() => !document.querySelector('[data-testid="pos-bill-delete-modal"]'), 'modal closed after void');

      await cdp1.click('[data-testid="e2e-nav-pos"]');
      await cdp1.waitForFn(() => !document.querySelector('[data-testid="pos-bill-card-RD-88001"]'), 'RD-88001 removed from active POS All Bills');

      await cdp1.click('[data-testid="e2e-nav-wallet"]');
      await cdp1.waitForFn(() => document.body.innerText.includes('Arjun Mehta') && document.body.innerText.includes('2,500'), 'Wallet shows restored ₹2,500');
      await cdp1.callFn(() => {
        if (!document.querySelector('[data-testid="dw-profile-balance"]')) {
          const btns = Array.from(document.querySelectorAll('button'));
          const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
          if (row) row.click();
        }
      });
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-profile-balance"]')?.textContent?.includes('2,500')), 'Wallet restored to ₹2,500 on Profile');
      await cdp1.click('[data-testid="dw-profile-view-bills-btn"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-reconciled-strip"]')), 'Ledger strip after POS void');
      const stripAfterPosVoid = await cdp1.callFn(() => document.querySelector('[data-testid="dw-member-reconciled-strip"]').innerText);
      assert.ok(
        stripAfterPosVoid.includes('230') && stripAfterPosVoid.includes('250 rev') && stripAfterPosVoid.includes('1 voided'),
        `Unexpected strip after POS void: ${stripAfterPosVoid}`,
      );
      await cdp1.click('[data-testid="dw-ledger-tab-bookings_void"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-member-voided-audit-list"]')?.innerText?.includes('RD-88001')), 'RD-88001 visible in Member Voided Bills audit');
    });

    await step('3. Admin Voids Session Bill SB-88001 & Deletes Active Unbilled Session #104 across views', async () => {
      await cdp1.click('[data-testid="e2e-nav-hist-billed"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="hist-void-session-bill-btn"]')), 'History Void Session Bill CTA');
      await cdp1.click('[data-testid="hist-void-session-bill-btn"]');
      await cdp1.setInput('[data-testid="hist-void-session-bill-reason"]', 'Wrong station billed');
      await cdp1.click('[data-testid="hist-void-session-bill-confirm"]');
      await cdp1.waitForFn(() => document.body.innerText.includes('Voided'), 'History Detail updated to Voided');

      await cdp1.click('[data-testid="e2e-nav-session-unbilled"]');
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="session-detail-delete-unbilled-btn"]')), 'Live Session Delete Unbilled CTA');
      await cdp1.click('[data-testid="session-detail-delete-unbilled-btn"]');
      await cdp1.setInput('[data-testid="session-detail-delete-reason"]', 'Duplicate counter test session');
      await cdp1.click('[data-testid="session-detail-delete-confirm"]');

      await cdp1.click('[data-testid="e2e-nav-wallet"]');
      await cdp1.waitForFn(() => document.body.innerText.includes('Arjun Mehta'), 'Wallet loaded after session actions');
      await cdp1.callFn(() => {
        if (!document.querySelector('[data-testid="dw-member-bills-view"]') && !document.querySelector('[data-testid="dw-profile-view-bills-btn"]')) {
          const btns = Array.from(document.querySelectorAll('button'));
          const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
          if (row) row.click();
        }
      });
      await cdp1.waitForFn(
        () => Boolean(document.querySelector('[data-testid="dw-profile-view-bills-btn"]') || document.querySelector('[data-testid="dw-member-bills-view"]')),
        'Profile or Ledger ready',
      );
      await cdp1.callFn(() => {
        const btn = document.querySelector('[data-testid="dw-profile-view-bills-btn"]');
        if (btn && !document.querySelector('[data-testid="dw-member-bills-view"]')) btn.click();
      });
      await cdp1.waitForFn(
        () => Boolean(
          document.querySelector('[data-testid="dw-member-bills-view"]')
          && document.querySelector('[data-testid="dw-member-reconciled-strip"]')?.innerText?.includes('2 voided')
        ),
        'Wallet view refreshed with 2 voided bills and updated food/revenue',
      );
      await cdp1.waitForFn(() => !document.querySelector('[data-testid="dw-session-ledger-ses-e2e-unbilled"]'), 'Deleted session removed from ledger');
    });

    await step('4. Full Page Reload & Independent Second Browser Tab + Mobile 390x844 preserve identical reconciled state', async () => {
      await cdp1.reload();
      await cdp1.waitForFn(() => document.body.innerText.includes('Arjun Mehta') && document.body.innerText.includes('2,500'), 'Reloaded tab preserves ₹2,500');
      await cdp1.callFn(() => {
        if (!document.querySelector('[data-testid="dw-profile-view-bills-btn"]')) {
          const btns = Array.from(document.querySelectorAll('button'));
          const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
          if (row) row.click();
        }
      });
      await cdp1.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-profile-balance"]')?.textContent?.includes('2,500')), 'Reloaded Profile preserves ₹2,500');
      await cdp1.click('[data-testid="dw-profile-view-bills-btn"]');
      await cdp1.click('[data-testid="dw-ledger-tab-bookings_void"]');
      await cdp1.waitForFn(
        () => {
          const txt = document.querySelector('[data-testid="dw-member-voided-audit-list"]')?.innerText || '';
          return txt.includes('RD-88001') && txt.includes('SB-88001');
        },
        'Reloaded voided audit has both RD-88001 & SB-88001',
      );

      // Mobile viewport 390x844 responsiveness check
      await cdp1.setViewport(390, 844, true);
      await new Promise((r) => setTimeout(r, 150));
      const mobileOverflow = await cdp1.callFn(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(mobileOverflow <= 1, `Expected <=1px horizontal overflow on 390px mobile, got ${mobileOverflow}px`);

      // Second independent browser page (new tab target) reads identical backend state
      const newRes = await fetch(`${targetBaseUrl}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
      const newTarget = await newRes.json();
      const cdp2 = new CdpClient(newTarget.webSocketDebuggerUrl);
      await cdp2.connect();
      cdpTargets.push(cdp2);
      await cdp2.setViewport(1440, 900, false);
      await cdp2.waitForFn(() => document.body.innerText.includes('Arjun Mehta'), 'second tab initial load');
      await cdp2.callFn(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const row = btns.find((b) => b.innerText.includes('Arjun Mehta') && b.innerText.includes('RD-770001'));
        row.click();
      });
      await cdp2.waitForFn(() => Boolean(document.querySelector('[data-testid="dw-profile-balance"]')?.textContent?.includes('2,500')), 'Second tab shows ₹2,500');
      const prof2 = await cdp2.callFn(() => document.querySelector('[data-testid="dw-member-profile-view"]').innerText);
      assert.ok(!prof2.includes('#104'), 'Second tab must not show deleted unbilled session #104');
      assert.equal(cdp1.consoleErrors.length, 0, `Page 1 console errors: ${cdp1.consoleErrors.join('; ')}`);
      assert.equal(cdp1.pageErrors.length, 0, `Page 1 errors: ${cdp1.pageErrors.join('; ')}`);
      assert.equal(cdp2.consoleErrors.length, 0, `Page 2 console errors: ${cdp2.consoleErrors.join('; ')}`);
      assert.equal(cdp2.pageErrors.length, 0, `Page 2 errors: ${cdp2.pageErrors.join('; ')}`);
    });

    console.log(`Summary (CROSS-PAGE E2E): ${passed} passed, ${failed} failed`);
  } finally {
    for (const c of cdpTargets) await c.close();
    server.close();
    try { proc.kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 350));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

runSuite().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
