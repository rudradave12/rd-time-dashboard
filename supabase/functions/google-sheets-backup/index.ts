import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { importPKCS8, SignJWT } from 'npm:jose@5.10.0';

type BackupEvent = {
  backup_event_id: string;
  entity_id: string;
  entity_type: string;
  event_type: string;
  event_at: string;
  event_payload: Record<string, unknown>;
  created_at: string;
};

type DataRow = Record<string, unknown>;
// Edge Functions deliberately use the service-role client.  Keep its type
// broad because the hosted project's generated database types are not part of
// this repository, while retaining the actual public-schema client shape.
type ServiceClient = SupabaseClient<any, 'public', 'public', any, any>;

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const INDIA_TIME_ZONE = 'Asia/Kolkata';
const EVENT_HEADERS = [
  'Date',
  'Record/Event ID',
  'Record Type',
  'Booking ID',
  'Session ID',
  'Setup ID',
  'Setup Type',
  'Setup Label',
  'Customer/Group',
  'Phone',
  'Player Count',
  'Booking Mode',
  'Booking Status',
  'Session Status',
  'Booked Start',
  'Actual Start',
  'Booked End',
  'Actual End',
  'Duration (minutes)',
  'Pause Duration (seconds)',
  'Extension (minutes)',
  'Start Method',
  'Cancellation Status',
  'Cancellation Time',
  'Conflict Status',
  'Created At',
  'Updated At',
  'Event Type',
] as const;

const YEARLY_HEADERS = [
  'Month',
  'Total Events',
  'Total Bookings',
  'Total Sessions',
  'Total Players',
  'Total Duration (minutes)',
  'Total Extension (minutes)',
  'Cancellations',
  'Conflicts',
  'Last Updated',
] as const;

function env(name: string): string {
  return (Deno.env.get(name) || '').trim();
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const len = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function isAuthorizedJob(request: Request): boolean {
  const expected = env('EDGE_JOB_SECRET');
  if (!expected) return false;
  const provided = request.headers.get('x-rd-job-secret') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  return constantTimeEquals(provided, expected);
}

function record(value: unknown): DataRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as DataRow : {};
}

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function numberValue(value: unknown): number | '' {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : '';
}

function valueFrom(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

async function updateBackupSyncState(
  database: ServiceClient,
  options: {
    configured: boolean;
    includeCustomerPhone: boolean;
    lastError?: string | null;
    markSuccess?: boolean;
  },
): Promise<void> {
  // Status telemetry is best-effort only. It must never turn a successful
  // operational backup into a failure merely because the Settings indicator
  // could not be refreshed.
  try {
    await database.rpc('rd_set_backup_sync_state', {
      p_configured: options.configured,
      p_include_customer_phone: options.includeCustomerPhone,
      p_last_error: options.lastError || null,
      p_mark_success: options.markSuccess === true,
    });
  } catch {
    // The queue itself remains authoritative and will be retried separately.
  }
}

function monthlySheetName(timestamp: string): string {
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    month: 'long',
    year: 'numeric',
  }).format(Number.isNaN(date.getTime()) ? new Date() : date);
}

function yearlySheetName(timestamp: string): string {
  const date = new Date(timestamp);
  const year = new Intl.DateTimeFormat('en-US', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
  }).format(Number.isNaN(date.getTime()) ? new Date() : date);
  return `Yearly Summary ${year}`;
}

function eventDate(timestamp: string): string {
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: INDIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Number.isNaN(date.getTime()) ? new Date() : date);
}

async function googleAccessToken(serviceAccountEmail: string, privateKey: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const signingKey = await importPKCS8(privateKey.replace(/\\n/g, '\n'), 'RS256');
  const assertion = await new SignJWT({ scope: GOOGLE_SCOPE })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(serviceAccountEmail)
    .setAudience(GOOGLE_TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(signingKey);
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!response.ok) throw new Error(`Google authorization returned HTTP ${response.status}.`);
  const payload = await response.json() as { access_token?: string };
  if (!payload.access_token) throw new Error('Google authorization did not return an access token.');
  return payload.access_token;
}

async function googleRequest(
  spreadsheetId: string,
  accessToken: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(`${GOOGLE_SHEETS_API}/${spreadsheetId}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  if (!response.ok) throw new Error(`Google Sheets API returned HTTP ${response.status}.`);
  return response;
}

async function isSheetEmpty(spreadsheetId: string, accessToken: string, title: string): Promise<boolean> {
  try {
    const range = encodeURIComponent(`'${title}'!A1:B2`);
    const res = await googleRequest(spreadsheetId, accessToken, `/values/${range}`);
    const data = await res.json() as { values?: unknown[][] };
    return !data.values || data.values.length === 0;
  } catch {
    return false;
  }
}

async function ensureYearlySummarySheet(
  spreadsheetId: string,
  accessToken: string,
  yearlyName: string,
  monthlyName: string,
): Promise<void> {
  const metadataResponse = await googleRequest(spreadsheetId, accessToken, '?fields=sheets.properties');
  const metadata = await metadataResponse.json() as { sheets?: Array<{ properties?: { title?: string; sheetId?: number } }> };
  const sheets = metadata.sheets || [];
  let yearlySheet = sheets.find((s) => s.properties?.title === yearlyName);
  const sheet1 = sheets.find((s) => s.properties?.title === 'Sheet1');

  if (!yearlySheet) {
    if (sheet1 && (await isSheetEmpty(spreadsheetId, accessToken, 'Sheet1'))) {
      // Cleanly repurpose default blank Sheet1 as Yearly Summary tab
      await googleRequest(spreadsheetId, accessToken, ':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [{
            updateSheetProperties: {
              properties: { sheetId: sheet1.properties?.sheetId, title: yearlyName, index: 0 },
              fields: 'title,index',
            },
          }],
        }),
      });
      yearlySheet = sheet1;
    } else {
      await googleRequest(spreadsheetId, accessToken, ':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: yearlyName, index: 0 } } }],
        }),
      });
    }
  }

  // Ensure header row in Yearly Summary
  const headerRange = encodeURIComponent(`'${yearlyName}'!A1:J1`);
  const headerResponse = await googleRequest(spreadsheetId, accessToken, `/values/${headerRange}`);
  const existingHeader = await headerResponse.json() as { values?: unknown[][] };
  if (existingHeader.values?.[0]?.[0] !== 'Month') {
    await googleRequest(spreadsheetId, accessToken, `/values/${headerRange}?valueInputOption=RAW`, {
      method: 'PUT',
      body: JSON.stringify({ values: [YEARLY_HEADERS] }),
    });
  }

  // Ensure row for monthlyName exists
  const range = encodeURIComponent(`'${yearlyName}'!A:A`);
  const response = await googleRequest(spreadsheetId, accessToken, `/values/${range}`);
  const values = await response.json() as { values?: unknown[][] };
  const rows = values.values || [];
  const exists = rows.some((row) => text(row[0]) === monthlyName);
  if (!exists) {
    const summaryRow = [
      monthlyName,
      `=IFERROR(COUNTA(INDIRECT("'${monthlyName}'!B2:B")), 0)`,
      `=IFERROR(COUNTIF(INDIRECT("'${monthlyName}'!C2:C"), "BOOKING"), 0)`,
      `=IFERROR(COUNTIF(INDIRECT("'${monthlyName}'!C2:C"), "SESSION"), 0)`,
      `=IFERROR(SUM(INDIRECT("'${monthlyName}'!K2:K")), 0)`,
      `=IFERROR(SUM(INDIRECT("'${monthlyName}'!S2:S")), 0)`,
      `=IFERROR(SUM(INDIRECT("'${monthlyName}'!U2:U")), 0)`,
      `=IFERROR(COUNTIF(INDIRECT("'${monthlyName}'!W2:W"), "CANCELLED"), 0)`,
      `=IFERROR(COUNTIF(INDIRECT("'${monthlyName}'!Y2:Y"), "OPEN"), 0)`,
      `=NOW()`,
    ];
    const appendRange = encodeURIComponent(`'${yearlyName}'!A:J`);
    await googleRequest(spreadsheetId, accessToken, `/values/${appendRange}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
      method: 'POST',
      body: JSON.stringify({ values: [summaryRow] }),
    });
  }
}

async function ensureMonthlySheet(
  spreadsheetId: string,
  accessToken: string,
  sheetName: string,
): Promise<void> {
  const metadataResponse = await googleRequest(spreadsheetId, accessToken, '?fields=sheets.properties');
  const metadata = await metadataResponse.json() as { sheets?: Array<{ properties?: { title?: string; sheetId?: number } }> };
  const sheets = metadata.sheets || [];
  const exists = sheets.some((sheet) => sheet.properties?.title === sheetName);
  if (exists) return;
  await googleRequest(spreadsheetId, accessToken, ':batchUpdate', {
    method: 'POST',
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: sheetName } } }] }),
  });
}

async function hasEventId(
  spreadsheetId: string,
  accessToken: string,
  sheetName: string,
  eventId: string,
): Promise<boolean> {
  const range = encodeURIComponent(`'${sheetName}'!B:B`);
  const response = await googleRequest(spreadsheetId, accessToken, `/values/${range}`);
  const values = await response.json() as { values?: unknown[][] };
  return (values.values || []).some((row) => text(row[0]) === eventId);
}

async function appendEventRow(
  spreadsheetId: string,
  accessToken: string,
  sheetName: string,
  row: unknown[],
): Promise<void> {
  const range = encodeURIComponent(`'${sheetName}'!A:AB`);
  await googleRequest(spreadsheetId, accessToken, `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST',
    body: JSON.stringify({ values: [row] }),
  });
}

async function ensureHeader(
  spreadsheetId: string,
  accessToken: string,
  sheetName: string,
): Promise<void> {
  const range = encodeURIComponent(`'${sheetName}'!A1:AB1`);
  const response = await googleRequest(spreadsheetId, accessToken, `/values/${range}`);
  const existing = await response.json() as { values?: unknown[][] };
  if (existing.values?.[0]?.[1] === 'Record/Event ID') return;
  await googleRequest(spreadsheetId, accessToken, `/values/${range}?valueInputOption=RAW`, {
    method: 'PUT',
    body: JSON.stringify({ values: [EVENT_HEADERS] }),
  });
}

async function loadEventContext(
  database: ServiceClient,
  event: BackupEvent,
): Promise<{ booking: DataRow; session: DataRow; station: DataRow; payload: DataRow }> {
  const payload = record(event.event_payload);
  const payloadSession = record(payload.session);
  const payloadBooking = record(payload.booking);
  const bookingId = text(valueFrom(payloadBooking.id, payload.bookingId, payloadSession.bookingId));
  const sessionId = text(valueFrom(payloadSession.id, payload.sessionId));

  const [bookingResponse, sessionResponse] = await Promise.all([
    bookingId ? database.from('bookings').select('*').eq('id', bookingId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    sessionId ? database.from('sessions').select('*').eq('id', sessionId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (bookingResponse.error) throw new Error(`Could not load booking context: ${bookingResponse.error.message}`);
  if (sessionResponse.error) throw new Error(`Could not load session context: ${sessionResponse.error.message}`);
  const booking = { ...payloadBooking, ...record(bookingResponse.data) };
  const session = { ...payloadSession, ...record(sessionResponse.data) };
  const stationId = text(valueFrom(session.station_id, session.stationId, booking.station_id, booking.stationId, payload.stationId));
  const stationResponse = stationId
    ? await database.from('stations').select('*').eq('id', stationId).maybeSingle()
    : { data: null, error: null };
  if (stationResponse.error) throw new Error(`Could not load station context: ${stationResponse.error.message}`);
  return { booking, session, station: record(stationResponse.data), payload };
}

function buildEventRow(
  event: BackupEvent,
  context: { booking: DataRow; session: DataRow; station: DataRow; payload: DataRow },
  includePhone: boolean,
): unknown[] {
  const { booking, session, station, payload } = context;
  const bookingId = text(valueFrom(booking.id, booking.bookingId, payload.bookingId));
  const sessionId = text(valueFrom(session.id, session.sessionId, payload.sessionId));
  const extensions = Array.isArray(session.extensions) ? session.extensions : [];
  const extensionMinutes = extensions.reduce((total, item) => total + Number(record(item).addedMinutes ?? record(item).added_minutes ?? 0), 0);
  const phone = valueFrom(session.customer_phone, session.customerPhone, booking.customer_phone, booking.customerPhone, payload.customerPhone);
  return [
    eventDate(event.event_at),
    event.backup_event_id,
    event.entity_type,
    bookingId,
    sessionId,
    text(valueFrom(station.id, session.station_id, session.stationId, booking.station_id, booking.stationId, payload.stationId)),
    text(valueFrom(session.setup_type_id, session.setupTypeId, booking.setup_type_id, booking.setupTypeId, payload.setupTypeId)),
    text(valueFrom(station.label, session.stationLabel, booking.stationLabel, payload.setupLabel)),
    text(valueFrom(session.customer_name, session.customerName, booking.customer_name, booking.customerName, payload.customerName, 'Customer')),
    includePhone ? text(phone) : '',
    numberValue(valueFrom(session.player_count, session.playerCount, booking.player_count, booking.playerCount, payload.playerCount)),
    text(valueFrom(booking.mode, booking.bookingMode, payload.bookingMode)),
    text(valueFrom(booking.status, booking.bookingStatus, payload.bookingStatus)),
    text(valueFrom(session.status, session.sessionStatus, payload.sessionStatus)),
    text(valueFrom(booking.scheduled_start_time, booking.scheduledStartTime, payload.bookedStart)),
    text(valueFrom(session.actual_start_time, session.actualStartTime, payload.actualStart)),
    text(valueFrom(booking.scheduled_end_time, booking.scheduledEndTime, payload.bookedEnd)),
    text(valueFrom(session.final_end_time, session.finalEndTime, session.current_end_time, session.currentEndTime, payload.actualEnd)),
    numberValue(valueFrom(session.planned_duration_minutes, session.plannedDurationMinutes, booking.duration_minutes, booking.durationMinutes, payload.durationMinutes)),
    numberValue(valueFrom(session.total_pause_seconds, session.totalPauseSeconds, payload.pauseDurationSeconds)),
    Number.isFinite(extensionMinutes) ? extensionMinutes : '',
    text(valueFrom(session.start_method, session.startMethod, booking.start_method, booking.startMethod, payload.startMethod)),
    text(valueFrom(booking.status) === 'CANCELLED' ? 'CANCELLED' : ''),
    text(valueFrom(booking.cancelled_at, booking.cancelledAt, payload.cancellationTime)),
    event.event_type === 'CONFLICT_CREATED' ? 'OPEN' : text(valueFrom(payload.conflictStatus)),
    text(valueFrom(session.created_at, session.createdAt, booking.created_at, booking.createdAt, event.created_at)),
    text(valueFrom(session.updated_at, session.updatedAt, booking.updated_at, booking.updatedAt, event.event_at)),
    event.event_type,
  ];
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (!isAuthorizedJob(request)) return json({ error: 'Unauthorized scheduler request.' }, 401);

  const supabaseUrl = env('SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY');
  const spreadsheetId = env('GOOGLE_SHEETS_SPREADSHEET_ID');
  const serviceAccountEmail = env('GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL');
  const privateKey = env('GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY');
  const includePhone = env('GOOGLE_SHEETS_INCLUDE_CUSTOMER_PHONE').toLowerCase() === 'true';

  if (!supabaseUrl || !serviceKey) return json({ error: 'Supabase service configuration is missing.' }, 503);
  if (!spreadsheetId || !serviceAccountEmail || !privateKey) {
    // The durable queue remains untouched so backups automatically begin once
    // secure Edge Function secrets are supplied. Operational writes never wait.
    const database = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    await updateBackupSyncState(database, { configured: false, includeCustomerPhone: false });
    return json({ ok: true, configured: false, processed: 0, message: 'Google Sheets credentials are not configured yet; events remain queued.' });
  }

  const database = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const claim = await database.rpc('rd_claim_backup_events', { p_limit: 25 });
  if (claim.error) {
    await updateBackupSyncState(database, {
      configured: true,
      includeCustomerPhone: includePhone,
      lastError: 'Could not claim queued backup events.',
    });
    return json({ error: `Could not claim backup events: ${claim.error.message}` }, 500);
  }
  const events = (Array.isArray(claim.data) ? claim.data : []) as BackupEvent[];
  if (events.length === 0) {
    await updateBackupSyncState(database, { configured: true, includeCustomerPhone: includePhone, markSuccess: true });
    return json({ ok: true, configured: true, processed: 0, synced: 0, failed: 0 });
  }

  let accessToken: string;
  try {
    accessToken = await googleAccessToken(serviceAccountEmail, privateKey);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Google authorization failed.';
    await Promise.all(events.map((event) => database.rpc('rd_complete_backup_event', {
      p_backup_event_id: event.backup_event_id,
      p_succeeded: false,
      p_error: message,
    })));
    await updateBackupSyncState(database, {
      configured: true,
      includeCustomerPhone: includePhone,
      lastError: 'Google authorization failed; queued events will retry automatically.',
    });
    return json({ ok: false, configured: true, processed: events.length, synced: 0, failed: events.length }, 502);
  }

  let synced = 0;
  let failed = 0;
  const ensuredMonthly = new Set<string>();
  const ensuredYearly = new Set<string>();

  for (const event of events) {
    try {
      const sheetName = monthlySheetName(event.event_at);
      const yearlyName = yearlySheetName(event.event_at);

      if (!ensuredMonthly.has(sheetName)) {
        await ensureMonthlySheet(spreadsheetId, accessToken, sheetName);
        await ensureHeader(spreadsheetId, accessToken, sheetName);
        ensuredMonthly.add(sheetName);
      }

      const yearlyKey = `${yearlyName}:${sheetName}`;
      if (!ensuredYearly.has(yearlyKey)) {
        await ensureYearlySummarySheet(spreadsheetId, accessToken, yearlyName, sheetName);
        ensuredYearly.add(yearlyKey);
      }

      if (!await hasEventId(spreadsheetId, accessToken, sheetName, event.backup_event_id)) {
        const context = await loadEventContext(database, event);
        await appendEventRow(spreadsheetId, accessToken, sheetName, buildEventRow(event, context, includePhone));
      }
      const completed = await database.rpc('rd_complete_backup_event', {
        p_backup_event_id: event.backup_event_id,
        p_succeeded: true,
        p_error: null,
      });
      if (completed.error) throw new Error(completed.error.message);
      synced += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Google Sheets backup failed.';
      await database.rpc('rd_complete_backup_event', {
        p_backup_event_id: event.backup_event_id,
        p_succeeded: false,
        p_error: message,
      });
      failed += 1;
    }
  }

  await updateBackupSyncState(database, {
    configured: true,
    includeCustomerPhone: includePhone,
    lastError: failed > 0 ? 'One or more backup events will retry automatically.' : null,
    markSuccess: failed === 0,
  });

  return json({ ok: failed === 0, configured: true, processed: events.length, synced, failed });
});
