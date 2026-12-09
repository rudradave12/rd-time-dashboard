import { createSign } from 'crypto';
import {
  getGoogleSheetsMirrorSnapshotFromDb,
  getGoogleSheetsSyncStatusInDb,
  getNextGoogleSheetsSyncJobInDb,
  markGoogleSheetsSyncFailedInDb,
  markGoogleSheetsSyncSucceededInDb,
  queueGoogleSheetsSyncInDb,
} from '@rd-dashboard/database';
import { config } from '../config/index.js';

const GOOGLE_SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const MIRROR_TABS = ['RD_Overview', 'RD_Stations', 'RD_Bookings', 'RD_Sessions', 'RD_History'] as const;

let activeAccessToken: { value: string; expiresAt: number } | null = null;
let isSyncing = false;
let syncTimer: NodeJS.Timeout | null = null;
let hasWarnedAboutMissingConfiguration = false;

interface GoogleSheetsConfigurationStatus {
  automatic: true;
  configured: boolean;
  missing: string[];
}

function getConfigurationStatus(): GoogleSheetsConfigurationStatus {
  const { googleSheets } = config;
  const missing: string[] = [];
  if (!googleSheets.spreadsheetId) missing.push('GOOGLE_SHEETS_SPREADSHEET_ID');
  if (!googleSheets.serviceAccountEmail) missing.push('GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL');
  if (!googleSheets.serviceAccountPrivateKey) missing.push('GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY');

  return {
    // There is deliberately no manual on/off approval. Once all secure
    // connection details exist on the host, every data change mirrors itself.
    automatic: true,
    configured: missing.length === 0,
    missing,
  };
}

function base64Url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

function createServiceAccountJwt(): string {
  const { serviceAccountEmail, serviceAccountPrivateKey } = config.googleSheets;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const encodedHeader = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const encodedClaim = base64Url(JSON.stringify({
    iss: serviceAccountEmail,
    scope: GOOGLE_SHEETS_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const unsignedToken = `${encodedHeader}.${encodedClaim}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsignedToken);
  signer.end();
  const signature = signer.sign(serviceAccountPrivateKey).toString('base64url');
  return `${unsignedToken}.${signature}`;
}

async function getAccessToken(): Promise<string> {
  if (activeAccessToken && activeAccessToken.expiresAt > Date.now() + 60_000) {
    return activeAccessToken.value;
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: createServiceAccountJwt(),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Google authorization returned HTTP ${response.status}`);
  }

  const result = await response.json() as { access_token?: string; expires_in?: number };
  if (!result.access_token) {
    throw new Error('Google authorization did not return an access token');
  }

  activeAccessToken = {
    value: result.access_token,
    expiresAt: Date.now() + Math.max(60, Number(result.expires_in || 3600)) * 1000,
  };
  return activeAccessToken.value;
}

async function googleRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken();
  const response = await fetch(`${GOOGLE_SHEETS_API}/${config.googleSheets.spreadsheetId}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Google Sheets API returned HTTP ${response.status}`);
  }
  return response;
}

async function ensureMirrorTabs(): Promise<void> {
  const metadataResponse = await googleRequest('?fields=sheets.properties');
  const metadata = await metadataResponse.json() as { sheets?: Array<{ properties?: { title?: string } }> };
  const existingTabs = new Set(
    (metadata.sheets || []).map((sheet) => sheet.properties?.title).filter((title): title is string => Boolean(title))
  );
  const missingTabs = MIRROR_TABS.filter((tab) => !existingTabs.has(tab));
  if (missingTabs.length === 0) return;

  await googleRequest(':batchUpdate', {
    method: 'POST',
    body: JSON.stringify({
      requests: missingTabs.map((title) => ({ addSheet: { properties: { title } } })),
    }),
  });
}

function normalizeCell(value: unknown): string | number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function tabValues(
  columns: Array<{ label: string; key: string }>,
  rows: Array<Record<string, string | number>>
): Array<Array<string | number>> {
  return [
    columns.map((column) => column.label),
    ...rows.map((row) => columns.map((column) => normalizeCell(row[column.key]))),
  ];
}

async function writeLatestSnapshot(): Promise<void> {
  const snapshot = getGoogleSheetsMirrorSnapshotFromDb(config.googleSheets.includeCustomerPhone);
  const phoneColumn = config.googleSheets.includeCustomerPhone
    ? [{ label: 'Customer phone', key: 'customerPhone' }]
    : [];

  const overviewValues: Array<Array<string | number>> = [
    ['RD Game Zone — Local Mirror', 'Value'],
    ['Generated at', snapshot.generatedAt],
    ['Active sessions', snapshot.overview.activeSessions],
    ['Upcoming bookings', snapshot.overview.upcomingBookings],
    ['Available stations', snapshot.overview.availableStations],
    ['Total stations', snapshot.overview.totalStations],
    ['Source of truth', 'Local SQLite host (Google Sheets is a mirror)'],
  ];

  const stationValues = tabValues([
    { label: 'Station ID', key: 'id' },
    { label: 'Station', key: 'name' },
    { label: 'Label', key: 'label' },
    { label: 'Setup', key: 'setup' },
    { label: 'Platform', key: 'platform' },
    { label: 'Display size', key: 'displaySize' },
    { label: 'Type', key: 'type' },
    { label: 'Category', key: 'category' },
    { label: 'Tier', key: 'tier' },
    { label: 'Status', key: 'status' },
    { label: 'Hourly rate', key: 'hourlyRate' },
  ], snapshot.stations);

  const bookingValues = tabValues([
    { label: 'Booking ID', key: 'id' },
    { label: 'Group ID', key: 'groupId' },
    { label: 'Group name', key: 'groupName' },
    { label: 'Customer', key: 'customerName' },
    ...phoneColumn,
    { label: 'Station', key: 'station' },
    { label: 'Setup', key: 'setup' },
    { label: 'Platform', key: 'platform' },
    { label: 'Players', key: 'players' },
    { label: 'Mode', key: 'mode' },
    { label: 'Scheduled start', key: 'scheduledStart' },
    { label: 'Scheduled end', key: 'scheduledEnd' },
    { label: 'Duration (minutes)', key: 'durationMinutes' },
    { label: 'Price', key: 'price' },
    { label: 'Status', key: 'status' },
    { label: 'Created at', key: 'createdAt' },
    { label: 'Updated at', key: 'updatedAt' },
  ], snapshot.bookings);

  const sessionValues = tabValues([
    { label: 'Session ID', key: 'id' },
    { label: 'Booking ID', key: 'bookingId' },
    { label: 'Group ID', key: 'groupId' },
    { label: 'Customer', key: 'customerName' },
    ...phoneColumn,
    { label: 'Station', key: 'station' },
    { label: 'Setup', key: 'setup' },
    { label: 'Platform', key: 'platform' },
    { label: 'Players', key: 'players' },
    { label: 'Mode', key: 'mode' },
    { label: 'Actual start', key: 'actualStart' },
    { label: 'Current end', key: 'currentEnd' },
    { label: 'Final end', key: 'finalEnd' },
    { label: 'Planned duration (minutes)', key: 'plannedDurationMinutes' },
    { label: 'Paused (seconds)', key: 'totalPauseSeconds' },
    { label: 'Final price', key: 'finalPrice' },
    { label: 'Status', key: 'status' },
    { label: 'Created at', key: 'createdAt' },
    { label: 'Updated at', key: 'updatedAt' },
  ], snapshot.sessions);

  const historyValues = tabValues([
    { label: 'Record type', key: 'type' },
    { label: 'Record ID', key: 'id' },
    { label: 'Customer', key: 'customerName' },
    ...phoneColumn,
    { label: 'Station', key: 'station' },
    { label: 'Setup', key: 'setup' },
    { label: 'Players', key: 'players' },
    { label: 'Started / scheduled at', key: 'startedAt' },
    { label: 'Finished / updated at', key: 'finishedAt' },
    { label: 'Duration (minutes)', key: 'durationMinutes' },
    { label: 'Final price', key: 'finalPrice' },
    { label: 'Status', key: 'status' },
  ], snapshot.history);

  await ensureMirrorTabs();
  await googleRequest('/values:batchClear', {
    method: 'POST',
    body: JSON.stringify({ ranges: MIRROR_TABS.map((tab) => `${tab}!A:Z`) }),
  });
  await googleRequest('/values:batchUpdate', {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: [
        { range: 'RD_Overview!A1', majorDimension: 'ROWS', values: overviewValues },
        { range: 'RD_Stations!A1', majorDimension: 'ROWS', values: stationValues },
        { range: 'RD_Bookings!A1', majorDimension: 'ROWS', values: bookingValues },
        { range: 'RD_Sessions!A1', majorDimension: 'ROWS', values: sessionValues },
        { range: 'RD_History!A1', majorDimension: 'ROWS', values: historyValues },
      ],
    }),
  });
}

function logMissingConfigurationOnce(missing: string[]): void {
  if (hasWarnedAboutMissingConfiguration) return;
  hasWarnedAboutMissingConfiguration = true;
  console.warn(`[Google Sheets] Automatic mirror is standing by for: ${missing.join(', ')}`);
}

export function getGoogleSheetsMirrorStatus(): GoogleSheetsConfigurationStatus & {
  syncing: boolean;
  includeCustomerPhone: boolean;
  queue: ReturnType<typeof getGoogleSheetsSyncStatusInDb>;
} {
  const configuration = getConfigurationStatus();
  return {
    ...configuration,
    syncing: isSyncing,
    includeCustomerPhone: config.googleSheets.includeCustomerPhone,
    queue: getGoogleSheetsSyncStatusInDb(),
  };
}

export async function runGoogleSheetsMirror(): Promise<void> {
  const configuration = getConfigurationStatus();
  if (!configuration.configured || isSyncing) return;

  const job = getNextGoogleSheetsSyncJobInDb();
  if (!job) return;

  isSyncing = true;
  try {
    await writeLatestSnapshot();
    markGoogleSheetsSyncSucceededInDb(job.id);
    console.log('[Google Sheets] Latest local snapshot mirrored successfully.');
  } catch (error: any) {
    const message = error?.message || 'Google Sheets sync failed';
    markGoogleSheetsSyncFailedInDb(job.id, message);
    console.warn(`[Google Sheets] Mirror will retry automatically: ${message}`);
  } finally {
    isSyncing = false;
    // A change may have been queued while the current snapshot was uploading.
    if (getNextGoogleSheetsSyncJobInDb()) {
      void runGoogleSheetsMirror();
    }
  }
}

export function scheduleGoogleSheetsMirror(reason: string): void {
  const configuration = getConfigurationStatus();
  if (!configuration.configured) {
    logMissingConfigurationOnce(configuration.missing);
    return;
  }

  queueGoogleSheetsSyncInDb(reason);
  void runGoogleSheetsMirror();
}

export function startGoogleSheetsMirrorWorker(): void {
  const configuration = getConfigurationStatus();
  if (!configuration.configured) {
    logMissingConfigurationOnce(configuration.missing);
    return;
  }

  queueGoogleSheetsSyncInDb('server_start');
  void runGoogleSheetsMirror();
  syncTimer = setInterval(() => void runGoogleSheetsMirror(), config.googleSheets.syncIntervalMs);
  syncTimer.unref();
  console.log(`[Google Sheets] Automatic snapshot mirror is active (every ${Math.round(config.googleSheets.syncIntervalMs / 1000)}s).`);
}

export function stopGoogleSheetsMirrorWorker(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}
