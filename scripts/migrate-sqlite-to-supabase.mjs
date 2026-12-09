#!/usr/bin/env node
/**
 * Safe, one-way RD Dashboard migration utility.
 *
 * Default mode is read-only preflight. `--apply --confirm` is required before
 * it creates a SQLite backup or sends anything to Supabase. It never deletes
 * SQLite data and it deliberately does not migrate legacy price fields.
 *
 * Required only for --apply:
 *   SUPABASE_URL (or VITE_SUPABASE_URL)
 *   SUPABASE_SECRET_KEY
 *
 * Usage:
 *   node scripts/migrate-sqlite-to-supabase.mjs
 *   node scripts/migrate-sqlite-to-supabase.mjs --apply --confirm
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env') });

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const CONFIRM = args.has('--confirm');
const ALLOW_EXISTING = args.has('--allow-existing');
const sourceOption = process.argv.find((argument) => argument.startsWith('--source='));
const sourcePath = path.resolve(
  sourceOption ? sourceOption.slice('--source='.length) : path.join(projectRoot, 'database', 'data', 'rd_dashboard.db')
);

if (args.has('--help') || args.has('-h')) {
  console.log(`
RD Dashboard SQLite → Supabase migration

Default mode performs a read-only preflight and prints source counts.

  node scripts/migrate-sqlite-to-supabase.mjs
  node scripts/migrate-sqlite-to-supabase.mjs --apply --confirm

Options:
  --source=<path>       Use a different SQLite database file
  --allow-existing      Allow an already-populated Supabase target (dangerous)
  --apply --confirm     Back up SQLite and perform idempotent upserts
`);
  process.exit(0);
}

function fail(message) {
  throw new Error(message);
}

function tableExists(db, table) {
  return Boolean(
    db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(table)
  );
}

function rows(db, table) {
  return tableExists(db, table) ? db.prepare(`select * from "${table}"`).all() : [];
}

function asString(value, fallback = '') {
  return value === undefined || value === null ? fallback : String(value);
}

// Supabase's SDK expects the project root. Accept a copied REST endpoint too,
// because older project settings exposed URLs ending in /rest/v1/.
function normalizeSupabaseUrl(value) {
  return asString(value)
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

function asPositiveInteger(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function asPositiveSmallInteger(value, fallback = 1) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 32767 ? parsed : fallback;
}

function parseAllowedCounts(value) {
  try {
    const parsed = JSON.parse(asString(value, '[]'));
    if (Array.isArray(parsed)) {
      const normalized = parsed
        .map((item) => asPositiveSmallInteger(item, 0))
        .filter(Boolean);
      if (normalized.length) return [...new Set(normalized)].sort((a, b) => a - b);
    }
  } catch {
    // The preflight below reports malformed source data with the affected row.
  }
  return [1];
}

/**
 * Legacy SQLite defaults used `datetime('now', 'localtime')`, which has no
 * offset. Those values came from the existing Asia/Kolkata application, so
 * attach +05:30 instead of allowing the machine running this script to change
 * their meaning.
 */
function toIsoOrNull(value) {
  const text = asString(value).trim();
  if (!text) return null;
  const localSqliteTimestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const candidate = localSqliteTimestamp
    ? `${text.replace(' ', 'T')}+05:30`
    : dateOnly
      ? `${text}T00:00:00+05:30`
      : text;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toDate(value, fallbackTimestamp) {
  const text = asString(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const timestamp = toIsoOrNull(text || fallbackTimestamp);
  return timestamp ? timestamp.slice(0, 10) : null;
}

function mapDisplayProfile(row) {
  let selectedStationIds = [];
  try {
    const parsed = JSON.parse(asString(row.selected_station_ids, '[]'));
    if (Array.isArray(parsed)) selectedStationIds = parsed.map((item) => asString(item)).filter(Boolean);
  } catch {
    selectedStationIds = [];
  }
  const rawLayout = asString(row.layout_mode, 'board');
  const layoutMode = ['board', 'compact', 'focus'].includes(rawLayout) ? rawLayout : 'board';
  return {
    id: asString(row.id, 'default'),
    name: asString(row.name, 'Main Reception Display'),
    selected_station_ids: selectedStationIds,
    show_upcoming: Boolean(row.show_upcoming),
    layout_mode: layoutMode,
    updated_at: toIsoOrNull(row.updated_at) ?? new Date().toISOString(),
  };
}

function getSourceData(db) {
  const setupTypes = rows(db, 'setup_types');
  const stations = rows(db, 'stations');
  const bookings = rows(db, 'bookings');
  const sessions = rows(db, 'sessions');
  const extensions = rows(db, 'session_extensions');
  const pauses = rows(db, 'session_pause_intervals');
  const playerChanges = rows(db, 'session_player_changes');
  const displayProfiles = rows(db, 'display_profiles');

  const setupTypeIds = new Set(setupTypes.map((row) => asString(row.id)));
  const stationIds = new Set(stations.map((row) => asString(row.id)));
  const bookingIds = new Set(bookings.map((row) => asString(row.id)));
  const sessionIds = new Set(sessions.map((row) => asString(row.id)));
  const relationshipErrors = [];

  for (const row of stations) {
    if (!setupTypeIds.has(asString(row.setup_type_id))) {
      relationshipErrors.push(`station ${asString(row.id)} references missing setup type ${asString(row.setup_type_id)}`);
    }
  }
  for (const row of bookings) {
    if (!stationIds.has(asString(row.station_id))) relationshipErrors.push(`booking ${asString(row.id)} references missing station`);
    if (!setupTypeIds.has(asString(row.setup_type_id))) relationshipErrors.push(`booking ${asString(row.id)} references missing setup type`);
    if (row.session_id && !sessionIds.has(asString(row.session_id))) relationshipErrors.push(`booking ${asString(row.id)} references missing session`);
  }
  for (const row of sessions) {
    if (!stationIds.has(asString(row.station_id))) relationshipErrors.push(`session ${asString(row.id)} references missing station`);
    if (!setupTypeIds.has(asString(row.setup_type_id))) relationshipErrors.push(`session ${asString(row.id)} references missing setup type`);
    if (row.booking_id && !bookingIds.has(asString(row.booking_id))) relationshipErrors.push(`session ${asString(row.id)} references missing booking`);
  }
  for (const row of extensions) {
    if (!sessionIds.has(asString(row.session_id))) relationshipErrors.push(`extension ${asString(row.id)} references missing session`);
  }
  for (const row of pauses) {
    if (!sessionIds.has(asString(row.session_id))) relationshipErrors.push(`pause interval ${asString(row.id)} references missing session`);
  }
  for (const row of playerChanges) {
    if (!sessionIds.has(asString(row.session_id))) relationshipErrors.push(`player change ${asString(row.id)} references missing session`);
  }

  const bookingGroups = new Map();
  for (const booking of bookings) {
    const id = asString(booking.group_id).trim();
    if (!id) continue;
    const existing = bookingGroups.get(id);
    const createdAt = toIsoOrNull(booking.created_at) ?? new Date().toISOString();
    const updatedAt = toIsoOrNull(booking.updated_at) ?? createdAt;
    bookingGroups.set(id, {
      id,
      name: asString(booking.group_name || booking.customer_name, 'Customer'),
      customer_name: asString(booking.customer_name, 'Customer'),
      customer_phone: asString(booking.customer_phone).trim() || null,
      created_at: existing?.created_at && existing.created_at < createdAt ? existing.created_at : createdAt,
      updated_at: existing?.updated_at && existing.updated_at > updatedAt ? existing.updated_at : updatedAt,
    });
  }

  const mappedSetupTypes = setupTypes.map((row) => ({
    id: asString(row.id),
    title: asString(row.title),
    platform: asString(row.platform),
    display_size: asString(row.display_size),
    allowed_player_counts: parseAllowedCounts(row.allowed_player_counts),
  }));

  const mappedStations = stations.map((row) => ({
    id: asString(row.id),
    setup_type_id: asString(row.setup_type_id),
    name: asString(row.name),
    label: asString(row.label),
    type: asString(row.type),
    category: asString(row.category),
    tier: asString(row.tier).trim() || null,
    status: ['available', 'active', 'maintenance'].includes(asString(row.status)) ? asString(row.status) : 'available',
    created_at: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
  }));

  const mappedBookings = bookings.map((row) => {
    const mode = asString(row.mode, 'FIXED') === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED';
    const start = toIsoOrNull(row.scheduled_start_time);
    const end = toIsoOrNull(row.scheduled_end_time);
    const createdAt = toIsoOrNull(row.created_at) ?? new Date().toISOString();
    const updatedAt = toIsoOrNull(row.updated_at) ?? createdAt;
    if (!start) fail(`Booking ${asString(row.id)} has an invalid scheduled start time.`);
    if (mode === 'FIXED' && !end) fail(`Fixed booking ${asString(row.id)} has no valid scheduled end time.`);
    return {
      id: asString(row.id),
      group_id: asString(row.group_id).trim() || null,
      group_name: asString(row.group_name).trim() || null,
      station_id: asString(row.station_id),
      setup_type_id: asString(row.setup_type_id),
      setup_title: asString(row.setup_title),
      platform: asString(row.platform),
      player_count: asPositiveSmallInteger(row.player_count),
      customer_name: asString(row.customer_name, 'Customer'),
      customer_phone: asString(row.customer_phone).trim() || null,
      mode,
      scheduled_date: toDate(row.scheduled_date, start),
      scheduled_start_time: start,
      scheduled_end_time: mode === 'OPEN_TIMER' ? null : end,
      duration_minutes: asPositiveInteger(row.duration_minutes, mode === 'OPEN_TIMER' ? 0 : 60),
      status: ['SCHEDULED', 'READY', 'ACTIVE', 'COMPLETED', 'CANCELLED'].includes(asString(row.status))
        ? asString(row.status)
        : 'SCHEDULED',
      actual_start_time: toIsoOrNull(row.actual_start_time),
      start_method: ['MANUAL', 'AUTO'].includes(asString(row.start_method)) ? asString(row.start_method) : null,
      cancelled_at: asString(row.status) === 'CANCELLED' ? updatedAt : null,
      version: 1,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  });

  const mappedSessions = sessions.map((row) => {
    const mode = asString(row.mode, 'FIXED') === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED';
    const start = toIsoOrNull(row.start_time);
    const actualStart = toIsoOrNull(row.actual_start_time) ?? start;
    const currentEnd = mode === 'OPEN_TIMER' ? null : toIsoOrNull(row.current_end_time || row.end_time);
    const createdAt = toIsoOrNull(row.created_at) ?? actualStart ?? new Date().toISOString();
    const updatedAt = toIsoOrNull(row.updated_at) ?? createdAt;
    if (!start || !actualStart) fail(`Session ${asString(row.id)} has an invalid start time.`);
    if (mode === 'FIXED' && !currentEnd) fail(`Fixed session ${asString(row.id)} has no valid end time.`);
    return {
      id: asString(row.id),
      station_id: asString(row.station_id),
      setup_type_id: asString(row.setup_type_id),
      setup_title: asString(row.setup_title),
      platform: asString(row.platform),
      tier: asString(row.tier).trim() || null,
      player_count: asPositiveSmallInteger(row.player_count),
      initial_player_count: asPositiveSmallInteger(row.initial_player_count, asPositiveSmallInteger(row.player_count)),
      mode,
      planned_duration_minutes: asPositiveInteger(row.planned_duration_minutes ?? row.duration_minutes, mode === 'OPEN_TIMER' ? 0 : 60),
      start_time: start,
      end_time: mode === 'OPEN_TIMER' ? null : currentEnd,
      actual_start_time: actualStart,
      current_end_time: currentEnd,
      final_end_time: toIsoOrNull(row.final_end_time),
      is_paused: Boolean(row.is_paused),
      current_pause_start: toIsoOrNull(row.current_pause_start),
      total_pause_seconds: asPositiveInteger(row.total_pause_seconds),
      status: ['active', 'paused', 'completed', 'cancelled'].includes(asString(row.status))
        ? asString(row.status)
        : 'active',
      customer_name: asString(row.customer_name, 'Customer'),
      customer_phone: asString(row.customer_phone).trim() || null,
      booking_id: asString(row.booking_id).trim() || null,
      group_id: asString(row.group_id).trim() || null,
      start_method: asString(row.start_method) === 'AUTO' ? 'AUTO' : 'MANUAL',
      completed_at: toIsoOrNull(row.completed_at),
      version: 1,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  });

  return {
    relationshipErrors,
    rows: {
      setup_types: mappedSetupTypes,
      stations: mappedStations,
      booking_groups: [...bookingGroups.values()],
      bookings: mappedBookings,
      sessions: mappedSessions,
      session_extensions: extensions.map((row) => ({
        id: asString(row.id),
        session_id: asString(row.session_id),
        added_minutes: [30, 60, 90].includes(asPositiveInteger(row.added_minutes)) ? asPositiveInteger(row.added_minutes) : 30,
        created_at: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
      })),
      session_pause_intervals: pauses.map((row) => ({
        id: asString(row.id),
        session_id: asString(row.session_id),
        paused_at: toIsoOrNull(row.paused_at),
        resumed_at: toIsoOrNull(row.resumed_at),
        duration_seconds: asPositiveInteger(row.duration_seconds),
        created_at: toIsoOrNull(row.created_at) ?? toIsoOrNull(row.paused_at) ?? new Date().toISOString(),
      })),
      session_player_changes: playerChanges.map((row) => ({
        id: asString(row.id),
        session_id: asString(row.session_id),
        delta: Number(row.delta),
        new_player_count: asPositiveSmallInteger(row.new_player_count),
        changed_at: toIsoOrNull(row.timestamp) ?? toIsoOrNull(row.created_at) ?? new Date().toISOString(),
        created_at: toIsoOrNull(row.created_at) ?? toIsoOrNull(row.timestamp) ?? new Date().toISOString(),
      })),
      display_profiles: displayProfiles.map(mapDisplayProfile),
    },
    bookingSessionLinks: bookings
      .filter((booking) => asString(booking.session_id).trim())
      .map((booking) => ({ id: asString(booking.id), session_id: asString(booking.session_id) })),
  };
}

function printPreflight(data) {
  console.log('SQLite source: present');
  console.log('Mode:', APPLY ? 'apply requested' : 'read-only preflight');
  console.log('Rows to migrate:');
  for (const [table, records] of Object.entries(data.rows)) {
    console.log(`  ${table}: ${records.length}`);
  }
  if (data.relationshipErrors.length) {
    console.log('Relationship validation: FAILED');
    for (const error of data.relationshipErrors.slice(0, 20)) console.log(`  - ${error}`);
    if (data.relationshipErrors.length > 20) console.log(`  - … ${data.relationshipErrors.length - 20} more`);
  } else {
    console.log('Relationship validation: passed');
  }
}

function chunk(items, size = 200) {
  const batches = [];
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size));
  return batches;
}

async function targetCount(client, table) {
  const { count, error } = await client.from(table).select('*', { count: 'exact', head: true });
  if (error) throw new Error(`Could not count Supabase table ${table}: ${error.message}`);
  return count ?? 0;
}

async function assertTargetIsSafe(client) {
  const expectedSeedCounts = {
    setup_types: 5,
    stations: 16,
    display_profiles: 1,
    booking_groups: 0,
    bookings: 0,
    sessions: 0,
    session_extensions: 0,
    session_pause_intervals: 0,
    session_player_changes: 0,
  };
  const populated = [];
  for (const [table, expected] of Object.entries(expectedSeedCounts)) {
    const count = await targetCount(client, table);
    if (count !== expected) populated.push(`${table} has ${count} rows (expected ${expected})`);
  }
  if (populated.length && !ALLOW_EXISTING) {
    fail(`Supabase target is not a fresh schema. Refusing to overwrite data. ${populated.join('; ')}. Use --allow-existing only after an explicit backup and review.`);
  }
}

async function upsertBatches(client, table, records) {
  for (const batch of chunk(records)) {
    if (!batch.length) continue;
    const { error } = await client.from(table).upsert(batch, { onConflict: 'id' });
    if (error) throw new Error(`Supabase upsert failed for ${table}: ${error.message}`);
  }
}

function createSqliteBackup() {
  const backupDir = path.join(projectRoot, 'database', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `rd_dashboard.before-supabase-${timestamp}.db`);
  fs.copyFileSync(sourcePath, backupPath, fs.constants.COPYFILE_EXCL);
  return backupPath;
}

async function verifyTargetCounts(client, data) {
  const mismatches = [];
  for (const [table, records] of Object.entries(data.rows)) {
    const actual = await targetCount(client, table);
    if (actual !== records.length) mismatches.push(`${table}: source ${records.length}, Supabase ${actual}`);
  }
  if (mismatches.length) fail(`Row-count verification failed: ${mismatches.join('; ')}`);
}

async function main() {
  if (!fs.existsSync(sourcePath)) fail(`SQLite source file is missing: ${sourcePath}`);
  const db = new Database(sourcePath, { readonly: true, fileMustExist: true });
  let data;
  try {
    data = getSourceData(db);
  } finally {
    db.close();
  }

  printPreflight(data);
  if (data.relationshipErrors.length) fail('SQLite relationship validation failed. No migration was attempted.');
  if (!APPLY) {
    console.log('No files or cloud data were changed. Re-run with --apply --confirm after Supabase schema deployment.');
    return;
  }
  if (!CONFIRM) fail('Refusing to migrate without --confirm. Read-only preflight completed; no data was changed.');

  const supabaseUrl = normalizeSupabaseUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const secretKey = asString(process.env.SUPABASE_SECRET_KEY).trim();
  if (!supabaseUrl || !secretKey) {
    fail('SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SECRET_KEY are required for --apply. Values were not printed.');
  }

  const backupPath = createSqliteBackup();
  console.log(`SQLite backup created: ${backupPath}`);

  const client = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  await assertTargetIsSafe(client);
  await upsertBatches(client, 'setup_types', data.rows.setup_types);
  await upsertBatches(client, 'stations', data.rows.stations);
  await upsertBatches(client, 'booking_groups', data.rows.booking_groups);
  await upsertBatches(client, 'bookings', data.rows.bookings);
  await upsertBatches(client, 'sessions', data.rows.sessions);
  await upsertBatches(client, 'session_extensions', data.rows.session_extensions);
  await upsertBatches(client, 'session_pause_intervals', data.rows.session_pause_intervals);
  await upsertBatches(client, 'session_player_changes', data.rows.session_player_changes);
  await upsertBatches(client, 'display_profiles', data.rows.display_profiles);

  await upsertBatches(client, 'bookings', data.bookingSessionLinks);

  await verifyTargetCounts(client, data);
  console.log('Migration completed. Source SQLite remains unchanged and its backup was retained.');
}

main().catch((error) => {
  console.error(`Migration stopped safely: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
