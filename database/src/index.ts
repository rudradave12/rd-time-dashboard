import { formatClockTime12, formatSlot12, formatDurationHuman, getOperatingDayLimits, validateBookingOperatingHours, isShopClosed } from '@rd-dashboard/shared';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { 
  GameSession, 
  CreateSessionDTO, 
  PhysicalStationInfo,
  getPublicSetupName, 
  PricingRule, 
  SetupTypeOption,
  BookingRecord,
  CreateBookingDTO,
  CreateBookingGroupDTO,
  UpdateBookingDTO,
  TimelineItem,
  DashboardSummary,
  DisplayProfile,
  DisplayLayoutMode,
  UpdateDisplayProfileDTO,
  HistoryRecord,
  HistorySummary,
  HistoryFilterParams,
  PaginatedHistoryResponse,
  RecentActivityItem,
  SessionPauseIntervalRecord,
  SessionExtensionRecord,
  SessionPlayerChangeRecord,
  BookingConflictRecord,
  ConflictEntity,
  ConflictType
} from '@rd-dashboard/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let dbInstance: Database.Database | null = null;
let currentDbPath: string = '';

export interface DatabaseOptions {
  dbPath?: string;
  seedIfEmpty?: boolean;
}

export interface GoogleSheetsSyncJob {
  id: string;
  destination: 'GOOGLE_SHEETS';
  eventType: string;
  payloadJson: string;
  status: 'PENDING' | 'FAILED' | 'SYNCED';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  nextAttemptAt: string;
  syncedAt: string | null;
}

export interface GoogleSheetsSyncStatus {
  pendingCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  retryAttempts: number;
}

export interface GoogleSheetsMirrorSnapshot {
  generatedAt: string;
  overview: {
    activeSessions: number;
    upcomingBookings: number;
    availableStations: number;
    totalStations: number;
  };
  stations: Array<Record<string, string | number>>;
  bookings: Array<Record<string, string | number>>;
  sessions: Array<Record<string, string | number>>;
  history: Array<Record<string, string | number>>;
}

export function seedPricingAndStations(db: Database.Database): void {
  const setupCount = db.prepare('SELECT COUNT(*) as count FROM setup_types').get() as { count: number };
  if (setupCount.count > 0) return;

  const insertSetup = db.prepare('INSERT INTO setup_types (id, title, platform, display_size, allowed_player_counts) VALUES (?, ?, ?, ?, ?)');
  const insertRule = db.prepare('INSERT INTO pricing_rules (id, setup_type_id, player_count, hourly_rate) VALUES (?, ?, ?, ?)');
  const insertStation = db.prepare('INSERT INTO stations (id, setup_type_id, name, label, type, category, tier, status, hourly_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');

  const setupTypes = [
    { id: 'tv32_ps4', title: '32" TV • PS4', platform: 'PS4', display_size: '32"', allowed: [1] },
    { id: 'tv50_ps5', title: '50" TV • PS5', platform: 'PS5', display_size: '50"', allowed: [1, 2] },
    { id: 'tv50_ps4', title: '50" TV • PS4', platform: 'PS4', display_size: '50"', allowed: [1, 2] },
    { id: 'tv65_ps5', title: '65" TV • PS5', platform: 'PS5', display_size: '65"', allowed: [1, 2, 3, 4] },
    { id: 'pc_reg', title: 'PC Arena • Regular', platform: 'PC', display_size: '27"', allowed: [1] },
    { id: 'pc_pro', title: 'PC Arena • Pro', platform: 'PC', display_size: '27"', allowed: [1] }
  ];

  const pricingRules = [
    { id: 'pr_ps4_1p', setup_id: 'tv32_ps4', count: 1, rate: 100.0 },
    { id: 'pr_ps5_50_1p', setup_id: 'tv50_ps5', count: 1, rate: 130.0 },
    { id: 'pr_ps5_50_2p', setup_id: 'tv50_ps5', count: 2, rate: 220.0 },
    { id: 'pr_ps4_50_1p', setup_id: 'tv50_ps4', count: 1, rate: 120.0 },
    { id: 'pr_ps4_50_2p', setup_id: 'tv50_ps4', count: 2, rate: 200.0 },
    { id: 'pr_ps5_65_1p', setup_id: 'tv65_ps5', count: 1, rate: 200.0 },
    { id: 'pr_ps5_65_2p', setup_id: 'tv65_ps5', count: 2, rate: 250.0 },
    { id: 'pr_ps5_65_3p', setup_id: 'tv65_ps5', count: 3, rate: 300.0 },
    { id: 'pr_ps5_65_4p', setup_id: 'tv65_ps5', count: 4, rate: 400.0 },
    { id: 'pr_pc_reg_1p', setup_id: 'pc_reg', count: 1, rate: 100.0 },
    { id: 'pr_pc_pro_1p', setup_id: 'pc_pro', count: 1, rate: 130.0 }
  ];

  const physicalStations = [
    { id: '32-ps4-a', setup_type_id: 'tv32_ps4', name: '32 A PS4', label: 'A', type: 'CONSOLE', category: '32_ps4', tier: null, rate: 100.0 },
    { id: '32-ps4-b', setup_type_id: 'tv32_ps4', name: '32 B PS4', label: 'B', type: 'CONSOLE', category: '32_ps4', tier: null, rate: 100.0 },
    { id: '32-ps4-c', setup_type_id: 'tv32_ps4', name: '32 C PS4', label: 'C', type: 'CONSOLE', category: '32_ps4', tier: null, rate: 100.0 },
    { id: '50-ps5-a', setup_type_id: 'tv50_ps5', name: '50 A PS5', label: 'A', type: 'CONSOLE', category: '50_ps5', tier: null, rate: 130.0 },
    { id: '50-ps5-b', setup_type_id: 'tv50_ps5', name: '50 B PS5', label: 'B', type: 'CONSOLE', category: '50_ps5', tier: null, rate: 130.0 },
    { id: '32-ps4-d', setup_type_id: 'tv50_ps4', name: '50 C PS4', label: 'C', type: 'CONSOLE', category: '50_ps4', tier: null, rate: 120.0 },

    { id: '65-ps5-a', setup_type_id: 'tv65_ps5', name: '65 A PS5', label: 'A', type: 'CONSOLE', category: '65_ps5', tier: null, rate: 180.0 },
    { id: '65-ps5-b', setup_type_id: 'tv65_ps5', name: '65 B PS5', label: 'B', type: 'CONSOLE', category: '65_ps5', tier: null, rate: 180.0 },

    { id: 'pc-01', setup_type_id: 'pc_pro', name: 'PRO PC 01', label: '01', type: 'PC', category: 'pc', tier: 'PRO', rate: 130.0 },
    { id: 'pc-02', setup_type_id: 'pc_pro', name: 'PRO PC 02', label: '02', type: 'PC', category: 'pc', tier: 'PRO', rate: 130.0 },
    { id: 'pc-03', setup_type_id: 'pc_reg', name: 'PC 03', label: '03', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
    { id: 'pc-04', setup_type_id: 'pc_reg', name: 'PC 04', label: '04', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
    { id: 'pc-05', setup_type_id: 'pc_reg', name: 'PC 05', label: '05', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
    { id: 'pc-06', setup_type_id: 'pc_reg', name: 'PC 06', label: '06', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
    { id: 'pc-07', setup_type_id: 'pc_reg', name: 'PC 07', label: '07', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
    { id: 'pc-08', setup_type_id: 'pc_reg', name: 'PC 08', label: '08', type: 'PC', category: 'pc', tier: 'REG', rate: 100.0 },
  ];

  const seedTxn = db.transaction(() => {
    for (const st of setupTypes) {
      insertSetup.run(st.id, st.title, st.platform, st.display_size, JSON.stringify(st.allowed));
    }
    for (const pr of pricingRules) {
      insertRule.run(pr.id, pr.setup_id, pr.count, pr.rate);
    }
    for (const s of physicalStations) {
      insertStation.run(s.id, s.setup_type_id, s.name, s.label, s.type, s.category, s.tier, 'available', s.rate);
    }
  });

  seedTxn();
}

export function initDatabase(options: DatabaseOptions = {}): Database.Database {
  if (dbInstance) return dbInstance;

  const defaultDbPath = path.resolve(__dirname, '../../database/data/rd_dashboard.db');
  currentDbPath = options.dbPath || process.env.DATABASE_PATH || defaultDbPath;

  const dbDir = path.dirname(currentDbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  dbInstance = new Database(currentDbPath);
  dbInstance.pragma('journal_mode = WAL');

  // Schema initialization
  const schemaPath = path.resolve(__dirname, '../schema.sql');
  if (fs.existsSync(schemaPath)) {
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    dbInstance.exec(schemaSql);
  }

  // Phase 2 Migrations & Table Creation
  dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS session_pause_intervals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      paused_at TEXT NOT NULL,
      resumed_at TEXT,
      duration_seconds INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY(session_id) REFERENCES sessions(id)
    );

    CREATE TABLE IF NOT EXISTS session_player_changes (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      new_player_count INTEGER NOT NULL,
      timestamp TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY(session_id) REFERENCES sessions(id)
    );

    CREATE TABLE IF NOT EXISTS session_transfers (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      from_station_id TEXT NOT NULL,
      from_station_name TEXT NOT NULL,
      to_station_id TEXT NOT NULL,
      to_station_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      mark_source_out_of_service INTEGER DEFAULT 0,
      transferred_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY(session_id) REFERENCES sessions(id)
    );
  `);

  // Seed core setup types, pricing rules, and 16 physical stations on fresh DBs
  // BEFORE incremental migrations insert individual setup_types rows (e.g. tv50_ps4).
  seedPricingAndStations(dbInstance);

  try {
    const sCols = dbInstance.prepare("PRAGMA table_info(sessions)").all().map((c: any) => c.name);
    if (!sCols.includes('planned_duration_minutes')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN planned_duration_minutes INTEGER DEFAULT 60").run();
    if (!sCols.includes('actual_start_time')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN actual_start_time TEXT").run();
    if (!sCols.includes('current_end_time')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN current_end_time TEXT").run();
    if (!sCols.includes('final_end_time')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN final_end_time TEXT").run();
    if (!sCols.includes('completed_at')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN completed_at TEXT").run();
    if (!sCols.includes('is_paused')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN is_paused INTEGER DEFAULT 0").run();
    if (!sCols.includes('current_pause_start')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN current_pause_start TEXT").run();
    if (!sCols.includes('total_pause_seconds')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN total_pause_seconds INTEGER DEFAULT 0").run();
    if (!sCols.includes('initial_player_count')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN initial_player_count INTEGER DEFAULT 1").run();
    if (!sCols.includes('group_id')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN group_id TEXT").run();
    if (!sCols.includes('start_method')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN start_method TEXT DEFAULT 'MANUAL'").run();
    if (!sCols.includes('booking_id')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN booking_id TEXT").run();
    if (!sCols.includes('tier')) dbInstance.prepare("ALTER TABLE sessions ADD COLUMN tier TEXT").run();

    const bCols = dbInstance.prepare("PRAGMA table_info(bookings)").all().map((c: any) => c.name);
    if (!bCols.includes('group_id')) dbInstance.prepare("ALTER TABLE bookings ADD COLUMN group_id TEXT").run();
    if (!bCols.includes('group_name')) dbInstance.prepare("ALTER TABLE bookings ADD COLUMN group_name TEXT").run();
    if (!bCols.includes('scheduled_date')) dbInstance.prepare("ALTER TABLE bookings ADD COLUMN scheduled_date TEXT").run();
    if (!bCols.includes('start_method')) dbInstance.prepare("ALTER TABLE bookings ADD COLUMN start_method TEXT DEFAULT 'MANUAL'").run();
    if (!bCols.includes('actual_start_time')) dbInstance.prepare("ALTER TABLE bookings ADD COLUMN actual_start_time TEXT").run();

    // Enforce 32" PS4 1P capacity, separate 50" PS4 (1 setup) vs 50" PS5 (2 setups), and clean station names
    dbInstance.prepare("UPDATE setup_types SET allowed_player_counts = '[1]' WHERE id = 'tv32_ps4'").run();
    dbInstance.prepare("INSERT OR IGNORE INTO setup_types (id, title, platform, display_size, allowed_player_counts) VALUES ('tv50_ps4', '50\" TV • PS4', 'PS4', '50\"', '[1,2]')").run();
    dbInstance.prepare("INSERT OR IGNORE INTO pricing_rules (id, setup_type_id, player_count, hourly_rate) VALUES ('pr_ps4_50_1p', 'tv50_ps4', 1, 120.0)").run();
    dbInstance.prepare("INSERT OR IGNORE INTO pricing_rules (id, setup_type_id, player_count, hourly_rate) VALUES ('pr_ps4_50_2p', 'tv50_ps4', 2, 200.0)").run();
    dbInstance.prepare("DELETE FROM pricing_rules WHERE setup_type_id = 'tv32_ps4' AND player_count > 1").run();
    const nameUpdates = {
      '32-ps4-a': '32 A PS4',
      '32-ps4-b': '32 B PS4',
      '32-ps4-c': '32 C PS4',
      '32-ps4-d': '50 C PS4',
      '50-ps5-a': '50 A PS5',
      '50-ps5-b': '50 B PS5',
      '65-ps5-a': '65 A PS5',
      '65-ps5-b': '65 B PS5',
      'pc-01': 'PRO PC 01',
      'pc-02': 'PRO PC 02',
      'pc-03': 'PC 03',
      'pc-04': 'PC 04',
      'pc-05': 'PC 05',
      'pc-06': 'PC 06',
      'pc-07': 'PC 07',
      'pc-08': 'PC 08',
    };
    for (const [sId, sName] of Object.entries(nameUpdates)) {
      dbInstance.prepare('UPDATE stations SET name = ? WHERE id = ?').run(sName, sId);
    }
    dbInstance.prepare("UPDATE stations SET setup_type_id = 'tv50_ps4', label = 'C', type = 'CONSOLE', category = '50_ps4', hourly_rate = 120.0 WHERE id = '32-ps4-d'").run();
    dbInstance.prepare("UPDATE stations SET setup_type_id = 'pc_pro', tier = 'PRO' WHERE id IN ('pc-01', 'pc-02')").run();
    dbInstance.prepare("UPDATE stations SET setup_type_id = 'pc_reg', tier = 'REG' WHERE id IN ('pc-03', 'pc-04', 'pc-05', 'pc-06', 'pc-07', 'pc-08')").run();
  } catch (err: any) {
    console.error('Migration error:', err);
  }

  return dbInstance;
}

export function getDatabase(): Database.Database {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

export function getPricingMatrix(): { setupTypes: SetupTypeOption[]; pricingRules: PricingRule[] } {
  const db = getDatabase();
  const setupTypesRaw = db.prepare('SELECT * FROM setup_types').all() as any[];
  const rulesRaw = db.prepare('SELECT * FROM pricing_rules').all() as any[];

  return {
    setupTypes: setupTypesRaw.map(st => ({
      id: st.id,
      title: st.title,
      platform: st.platform,
      displaySize: st.display_size,
      allowedPlayerCounts: JSON.parse(st.allowed_player_counts)
    })),
    pricingRules: rulesRaw.map(r => ({
      id: r.id,
      setupTypeId: r.setup_type_id,
      playerCount: r.player_count,
      hourlyRate: r.hourly_rate
    }))
  };
}

export function getAllStationsFromDb(): PhysicalStationInfo[] {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT 
      s.id, s.setup_type_id, s.name, s.label, s.type, s.category, s.tier, s.status, s.hourly_rate,
      t.display_size, t.platform, t.title as setup_title, t.allowed_player_counts
    FROM stations s
    JOIN setup_types t ON s.setup_type_id = t.id
    ORDER BY s.id ASC
  `).all() as any[];

  return rows.map(r => ({
    id: r.id,
    setupTypeId: r.setup_type_id,
    name: r.name,
    label: r.label,
    type: r.type,
    category: r.category,
    tier: r.tier || undefined,
    status: r.status,
    hourlyRate: r.hourly_rate,
    displaySize: r.display_size,
    platform: r.platform,
    setupTitle: r.setup_title,
    allowedPlayerCounts: JSON.parse(r.allowed_player_counts),
    publicName: getPublicSetupName(r.id, r.name)
  }));
}

// ====================================================
// SESSIONS ENGINE (PHASE 2 - TIME ONLY)
// ====================================================

function buildSessionObject(row: any, db: Database.Database): GameSession {
  const extRows = db.prepare("SELECT * FROM session_extensions WHERE session_id = ? ORDER BY created_at ASC").all(row.id) as any[];
  const changeRows = db.prepare("SELECT * FROM session_player_changes WHERE session_id = ? ORDER BY timestamp ASC").all(row.id) as any[];
  const pauseRows = db.prepare("SELECT * FROM session_pause_intervals WHERE session_id = ? ORDER BY paused_at ASC").all(row.id) as any[];
  const transferRows = db.prepare("SELECT * FROM session_transfers WHERE session_id = ? ORDER BY transferred_at ASC").all(row.id) as any[];

  return {
    id: row.id,
    stationId: row.station_id,
    stationName: row.station_name || row.current_station_name || row.station_id,
    stationLabel: row.station_label || row.current_station_label || '',
    setupTypeId: row.setup_type_id,
    setupTitle: row.setup_title,
    platform: row.platform,
    playerCount: row.player_count,
    initialPlayerCount: row.initial_player_count || row.player_count,
    plannedDurationMinutes: row.planned_duration_minutes || row.duration_minutes || 60,
    actualStartTime: row.actual_start_time || row.start_time,
    startTime: row.start_time,
    endTime: row.current_end_time || row.end_time,
    durationMinutes: row.planned_duration_minutes || row.duration_minutes || 60,
    mode: (row.mode === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED'),
    currentEndTime: row.current_end_time || row.end_time,
    finalEndTime: row.final_end_time || row.completed_at || null,
    isPaused: Boolean(row.is_paused),
    currentPauseStart: row.current_pause_start || null,
    totalPauseSeconds: Number(row.total_pause_seconds || 0),
    status: row.status as any,
    startMethod: (row.start_method as any) || 'MANUAL',
    customerName: row.customer_name,
    customerPhone: row.customer_phone || undefined,
    bookingId: row.booking_id || null,
    groupId: row.group_id || null,
    extensions: extRows.map(e => ({
      id: e.id,
      sessionId: e.session_id,
      addedMinutes: e.added_minutes,
      createdAt: e.created_at,
    })),
    playerChanges: changeRows.map(c => ({
      id: c.id,
      sessionId: c.session_id,
      delta: c.delta,
      newPlayerCount: c.new_player_count,
      timestamp: c.timestamp,
      createdAt: c.created_at,
    })),
    pauseIntervals: pauseRows.map(p => ({
      id: p.id,
      sessionId: p.session_id,
      pausedAt: p.paused_at,
      resumedAt: p.resumed_at || null,
      durationSeconds: p.duration_seconds,
      createdAt: p.created_at,
    })),
    transfers: transferRows.map(t => ({
      id: t.id,
      sessionId: t.session_id,
      fromStationId: t.from_station_id,
      fromStationName: t.from_station_name,
      toStationId: t.to_station_id,
      toStationName: t.to_station_name,
      reason: t.reason,
      markSourceOutOfService: Boolean(t.mark_source_out_of_service),
      transferredAt: t.transferred_at,
      createdAt: t.created_at,
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function startSessionInDb(dto: CreateSessionDTO): GameSession {
  const db = getDatabase();

  const sessionStart = dto.startTime ? new Date(dto.startTime) : new Date();
  const { openTime, closeMidnight } = getOperatingDayLimits(sessionStart);

  if (isShopClosed(sessionStart)) {
    throw new Error('Gaming zone is currently closed. Sessions cannot be started outside operating hours (10:00 AM – 11:30 PM IST).');
  }

  if (sessionStart < openTime) {
    throw new Error('Session cannot start before operating hours (10:00 AM).');
  }
  if (sessionStart >= closeMidnight) {
    throw new Error('Session cannot start at or after closing time (11:30 PM). Latest start is 11:00 PM.');
  }

  if (!dto.stationId) throw new Error('stationId is required');
  autoEndMidnightSessionsInDb(sessionStart.getTime());
  const station = db.prepare('SELECT * FROM stations WHERE id = ?').get(dto.stationId) as any;
  if (!station) throw new Error(`Station ${dto.stationId} not found.`);
  if (station.status === 'active') throw new Error(`Station ${station.name} is already in an active session.`);

  const setupTypeId = dto.setupTypeId || station.setup_type_id;
  const setupType = db.prepare('SELECT * FROM setup_types WHERE id = ?').get(setupTypeId) as any;
  if (!setupType) throw new Error(`Setup ${setupTypeId} not found.`);

  const playerCount = dto.playerCount || 1;
  const allowedCounts: number[] = JSON.parse(setupType.allowed_player_counts || '[1]');
  if (!allowedCounts.includes(playerCount)) {
    throw new Error(`Player count ${playerCount} is not supported for ${station.name} (Max: ${Math.max(...allowedCounts)}).`);
  }

  const isOpenTimer = dto.mode === 'OPEN_TIMER';
  const mode = isOpenTimer ? 'OPEN_TIMER' : 'FIXED';
  const durationMinutes = isOpenTimer ? 0 : Number(dto.plannedDurationMinutes || 60);

  const customerName = (dto.customerName && dto.customerName.trim().length > 0) ? dto.customerName.trim() : 'Customer';
  const actualStartTimeIso = sessionStart.toISOString();
  const plannedEndMs = isOpenTimer ? closeMidnight.getTime() : sessionStart.getTime() + durationMinutes * 60000;
  // Hard boundary: session allowed end cannot exceed 11:30 PM (Asia/Kolkata)
  const allowedEndMs = Math.min(plannedEndMs, closeMidnight.getTime());
  const currentEndTimeIso = isOpenTimer ? '' : new Date(allowedEndMs).toISOString();

  if (isOpenTimer) {
    if (sessionStart.getTime() + 10 * 60000 > closeMidnight.getTime()) {
      throw new Error('Open Timer cannot be started within 10 minutes of 11:30 PM closing time.');
    }
    // Strict conflict check for OPEN_TIMER: Any upcoming booking today strictly blocks Open Timer on this physical setup!
    if (!dto.overrideConflict) {
      const upcoming = db.prepare(`
        SELECT * FROM bookings 
        WHERE station_id = ? 
          AND status IN ('SCHEDULED', 'READY', 'ACTIVE')
          AND scheduled_start_time >= ?
          AND scheduled_start_time <= ?
        ORDER BY scheduled_start_time ASC LIMIT 1
      `).get(dto.stationId, actualStartTimeIso, closeMidnight.toISOString()) as any;
      if (upcoming) {
        const timeStr = formatClockTime12(upcoming.scheduled_start_time);
        throw new Error(`Station ${station.name} has an upcoming booking at ${timeStr} (${upcoming.customer_name}). Open Timer cannot be started.`);
      }
    }
  } else {
    // FIXED session: enforce clean 1h–5h durations in 30-minute increments
    if (durationMinutes < 60 || durationMinutes > 300 || durationMinutes % 30 !== 0) {
      throw new Error('Session duration must be between 1 hour and 5 hours in 30-minute increments (60 to 300 minutes).');
    }

    if (!dto.overrideConflict) {
      const conflictCheck = checkUpcomingBookingConflict(dto.stationId, currentEndTimeIso, dto.bookingId, actualStartTimeIso);
      if (conflictCheck.conflict && conflictCheck.upcomingBooking) {
        throw new Error(conflictCheck.warning || `Cannot start session: overlaps with an upcoming reservation for ${conflictCheck.upcomingBooking.customerName} on ${station.name}.`);
      }
    }
  }

  const sessionId = `ses_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  const insert = db.prepare(`
    INSERT INTO sessions (
      id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, duration_minutes, actual_start_time, current_end_time,
      is_paused, total_pause_seconds, status, customer_name, customer_phone,
      booking_id, group_id, tier, start_method, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      0, 0, 'active', ?, ?,
      ?, ?, ?, ?, ?, ?
    )
  `);

  const updateStation = db.prepare("UPDATE stations SET status = 'active' WHERE id = ?");

  const txn = db.transaction(() => {
    insert.run(
      sessionId,
      dto.stationId,
      setupTypeId,
      setupType.title,
      setupType.platform,
      playerCount,
      playerCount,
      mode,
      durationMinutes,
      actualStartTimeIso,
      currentEndTimeIso,
      durationMinutes,
      actualStartTimeIso,
      currentEndTimeIso,
      customerName,
      dto.customerPhone || null,
      dto.bookingId || null,
      dto.groupId || null,
      station.tier || null,
      'MANUAL',
      actualStartTimeIso,
      actualStartTimeIso
    );
    updateStation.run(dto.stationId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function pauseSessionInDb(sessionId: string): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);
  if (session.status !== 'active') throw new Error(`Cannot pause session with status ${session.status}.`);
  if (session.is_paused === 1) return buildSessionObject(session, db);

  const nowIso = new Date().toISOString();
  const intervalId = `psi_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  const insertInterval = db.prepare(`
    INSERT INTO session_pause_intervals (id, session_id, paused_at, created_at)
    VALUES (?, ?, ?, ?)
  `);

  const updateSession = db.prepare(`
    UPDATE sessions
    SET is_paused = 1, current_pause_start = ?, status = 'paused', updated_at = ?
    WHERE id = ?
  `);

  const txn = db.transaction(() => {
    insertInterval.run(intervalId, sessionId, nowIso, nowIso);
    updateSession.run(nowIso, nowIso, sessionId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function resumeSessionInDb(sessionId: string): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);
  if (session.is_paused !== 1 || !session.current_pause_start) {
    throw new Error('Session is not currently paused.');
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const pauseStartMs = new Date(session.current_pause_start).getTime();
  const pauseSeconds = Math.max(1, Math.round((now.getTime() - pauseStartMs) / 1000));

  const isOpenTimer = session.mode === 'OPEN_TIMER';
  let newEndTimeIso = null;
  if (!isOpenTimer && (session.current_end_time || session.end_time)) {
    const currentEndMs = new Date(session.current_end_time || session.end_time).getTime();
    newEndTimeIso = new Date(currentEndMs + pauseSeconds * 1000).toISOString();
  }
  const newTotalPause = (session.total_pause_seconds || 0) + pauseSeconds;

  const updateInterval = db.prepare(`
    UPDATE session_pause_intervals
    SET resumed_at = ?, duration_seconds = ?
    WHERE session_id = ? AND resumed_at IS NULL
  `);

  const updateSession = db.prepare(`
    UPDATE sessions
    SET is_paused = 0, current_pause_start = NULL, total_pause_seconds = ?,
        current_end_time = ?, end_time = ?, status = 'active', updated_at = ?
    WHERE id = ?
  `);

  const txn = db.transaction(() => {
    updateInterval.run(nowIso, pauseSeconds, sessionId);
    updateSession.run(newTotalPause, newEndTimeIso, newEndTimeIso, nowIso, sessionId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function extendSessionInDb(sessionId: string, addedMinutes: number, overrideConflict: boolean = false): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);
  if (session.mode === 'OPEN_TIMER') {
    throw new Error('Cannot extend an Open Timer session.');
  }
  if (session.status !== 'active' && session.status !== 'paused') {
    throw new Error(`Cannot extend session with status ${session.status}.`);
  }

  if (![30, 60, 90].includes(addedMinutes)) {
    throw new Error('Extensions must be +30 MIN, +1 HOUR, or +1 HOUR 30 MIN.');
  }

  const currentEndMs = new Date(session.current_end_time || session.end_time).getTime();
  const newEndMs = currentEndMs + addedMinutes * 60000;
  if (isShopClosed(newEndMs)) {
    throw new Error('Extension cannot extend session beyond closing time (11:30 PM).');
  }
  const sessionStart = new Date(session.actual_start_time || session.start_time);
  const { closeMidnight } = getOperatingDayLimits(sessionStart);

  if (newEndMs > closeMidnight.getTime()) {
    throw new Error('Extension cannot extend session beyond closing time (11:30 PM).');
  }

  const newEndTimeIso = new Date(newEndMs).toISOString();

  // Check upcoming booking conflict
  if (!overrideConflict) {
    const conflictCheck = checkUpcomingBookingConflict(session.station_id, newEndTimeIso, session.booking_id);
    if (conflictCheck.conflict) {
      throw new Error(conflictCheck.warning || 'Extension overlaps with an upcoming booking.');
    }
  }

  const nowIso = new Date().toISOString();
  const extId = `ext_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const newDuration = (session.planned_duration_minutes || session.duration_minutes || 60) + addedMinutes;

  const insertExt = db.prepare(`
    INSERT INTO session_extensions (id, session_id, added_minutes, added_amount, created_at)
    VALUES (?, ?, ?, 0.0, ?)
  `);

  const updateSession = db.prepare(`
    UPDATE sessions
    SET current_end_time = ?, end_time = ?, planned_duration_minutes = ?, duration_minutes = ?, updated_at = ?
    WHERE id = ?
  `);

  const txn = db.transaction(() => {
    insertExt.run(extId, sessionId, addedMinutes, nowIso);
    updateSession.run(newEndTimeIso, newEndTimeIso, newDuration, newDuration, nowIso, sessionId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function addPlayerToSessionInDb(sessionId: string, countToAdd: number): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT s.*, st.setup_type_id FROM sessions s JOIN stations st ON s.station_id = st.id WHERE s.id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);

  const setupType = db.prepare('SELECT * FROM setup_types WHERE id = ?').get(session.setup_type_id) as any;
  const allowed: number[] = JSON.parse(setupType?.allowed_player_counts || '[1]');
  const maxAllowed = Math.max(...allowed);

  const newCount = session.player_count + countToAdd;
  if (newCount > maxAllowed) {
    throw new Error(`Cannot add players: Maximum capacity for ${setupType.title} is ${maxAllowed} players.`);
  }

  const nowIso = new Date().toISOString();
  const changeId = `spc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  const insertChange = db.prepare(`
    INSERT INTO session_player_changes (id, session_id, delta, new_player_count, timestamp, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const updateSession = db.prepare("UPDATE sessions SET player_count = ?, updated_at = ? WHERE id = ?");

  const txn = db.transaction(() => {
    insertChange.run(changeId, sessionId, countToAdd, newCount, nowIso, nowIso);
    updateSession.run(newCount, nowIso, sessionId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function removePlayerFromSessionInDb(sessionId: string, countToRemove: number): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);

  const newCount = Math.max(1, session.player_count - countToRemove);
  if (newCount === session.player_count) {
    throw new Error('Minimum player count is 1.');
  }

  const actualDelta = newCount - session.player_count;
  const nowIso = new Date().toISOString();
  const changeId = `spc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

  const insertChange = db.prepare(`
    INSERT INTO session_player_changes (id, session_id, delta, new_player_count, timestamp, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const updateSession = db.prepare("UPDATE sessions SET player_count = ?, updated_at = ? WHERE id = ?");

  const txn = db.transaction(() => {
    insertChange.run(changeId, sessionId, actualDelta, newCount, nowIso, nowIso);
    updateSession.run(newCount, nowIso, sessionId);
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function transferSessionInDb(
  sessionId: string,
  targetStationId: string,
  reason: string,
  markSourceOutOfService: boolean = false,
  overrideConflict: boolean = false
): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);
  if (session.status !== 'active' && session.status !== 'paused') {
    throw new Error(`Cannot transfer session with status ${session.status}.`);
  }

  if (!targetStationId) throw new Error('targetStationId is required.');
  if (targetStationId === session.station_id) {
    throw new Error('Target setup cannot be the same as current setup.');
  }

  const targetStation = db.prepare(`
    SELECT s.*, t.title as setup_title, t.platform, t.allowed_player_counts
    FROM stations s
    JOIN setup_types t ON s.setup_type_id = t.id
    WHERE s.id = ?
  `).get(targetStationId) as any;

  if (!targetStation) throw new Error(`Target station ${targetStationId} not found.`);
  if (targetStation.status === 'maintenance') {
    throw new Error(`Target station ${targetStation.name} is currently out of service (maintenance).`);
  }

  // Check if target has an active/paused session
  const targetActive = db.prepare(`
    SELECT id, customer_name, mode, current_end_time, end_time
    FROM sessions
    WHERE station_id = ? AND status IN ('active', 'paused')
  `).get(targetStationId) as any;

  if (targetActive) {
    throw new Error(`Target station ${targetStation.name} is currently occupied by ${targetActive.customer_name}.`);
  }

  // Capacity check
  const allowedCounts: number[] = JSON.parse(targetStation.allowed_player_counts || '[]');
  if (!allowedCounts.includes(session.player_count)) {
    throw new Error(`Player count ${session.player_count} exceeds target setup capacity for ${targetStation.name} (Max ${Math.max(...allowedCounts)}P).`);
  }

  // Booking conflict check on target station if Fixed Time
  if (session.mode !== 'OPEN_TIMER' && !overrideConflict) {
    const remainingEndTime = session.current_end_time || session.end_time;
    if (remainingEndTime) {
      const conflictCheck = checkUpcomingBookingConflict(targetStationId, remainingEndTime, session.booking_id);
      if (conflictCheck.conflict) {
        throw new Error(conflictCheck.warning || `Transfer overlaps an upcoming booking on ${targetStation.name}.`);
      }
    }
  }

  const nowIso = new Date().toISOString();
  const transferId = `sxf_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const currentStation = db.prepare('SELECT name FROM stations WHERE id = ?').get(session.station_id) as any;
  const fromStationName = currentStation?.name || session.station_id;

  const insertTransfer = db.prepare(`
    INSERT INTO session_transfers (
      id, session_id, from_station_id, from_station_name, to_station_id, to_station_name,
      reason, mark_source_out_of_service, transferred_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateSession = db.prepare(`
    UPDATE sessions
    SET station_id = ?, setup_type_id = ?, setup_title = ?, platform = ?, tier = ?, updated_at = ?
    WHERE id = ?
  `);

  const updateBooking = db.prepare(`
    UPDATE bookings
    SET station_id = ?, setup_type_id = ?, setup_title = ?, platform = ?, updated_at = ?
    WHERE id = ?
  `);

  const updateSourceStation = db.prepare(`
    UPDATE stations
    SET status = 'maintenance'
    WHERE id = ?
  `);

  const txn = db.transaction(() => {
    insertTransfer.run(
      transferId,
      sessionId,
      session.station_id,
      fromStationName,
      targetStation.id,
      targetStation.name,
      reason || 'Staff Adjustment',
      markSourceOutOfService ? 1 : 0,
      nowIso,
      nowIso
    );

    updateSession.run(
      targetStation.id,
      targetStation.setup_type_id,
      targetStation.setup_title,
      targetStation.platform,
      targetStation.tier || null,
      nowIso,
      sessionId
    );

    if (session.booking_id) {
      updateBooking.run(
        targetStation.id,
        targetStation.setup_type_id,
        targetStation.setup_title,
        targetStation.platform,
        nowIso,
        session.booking_id
      );
    }

    if (markSourceOutOfService) {
      updateSourceStation.run(session.station_id);
    }
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

export function endSessionInDb(sessionId: string): GameSession {
  const db = getDatabase();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any;
  if (!session) throw new Error(`Session ${sessionId} not found.`);
  if (session.status === 'completed') {
    const r = db.prepare(`
      SELECT s.*, st.name as station_name, st.label as station_label
      FROM sessions s
      JOIN stations st ON s.station_id = st.id
      WHERE s.id = ?
    `).get(sessionId) as any;
    return buildSessionObject(r, db);
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // If session was currently paused, close open interval
  if (session.is_paused === 1 && session.current_pause_start) {
    const pauseStartMs = new Date(session.current_pause_start).getTime();
    const pauseSec = Math.max(0, Math.round((now.getTime() - pauseStartMs) / 1000));
    db.prepare(`
      UPDATE session_pause_intervals
      SET resumed_at = ?, duration_seconds = ?
      WHERE session_id = ? AND resumed_at IS NULL
    `).run(nowIso, pauseSec, sessionId);
  }

  const updateSession = db.prepare(`
    UPDATE sessions
    SET status = 'completed', is_paused = 0, current_pause_start = NULL,
        final_end_time = ?, completed_at = ?, updated_at = ?
    WHERE id = ?
  `);

  const updateStation = db.prepare("UPDATE stations SET status = 'available' WHERE id = ?");

  const txn = db.transaction(() => {
    updateSession.run(nowIso, nowIso, nowIso, sessionId);
    updateStation.run(session.station_id);
    if (session.booking_id) {
      db.prepare("UPDATE bookings SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(nowIso, session.booking_id);
    }
  });

  txn();

  const row = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  return buildSessionObject(row, db);
}

/**
 * Automatically terminates any currently active or paused session that has reached
 * or passed 12:00 AM Midnight (Asia/Kolkata) closing boundary.
 * 
 * Rules:
 * 1. Hard boundary at 12:00 AM Midnight when shop operating day closes.
 * 2. Deterministically completes session: final_end_time = midnight, status = 'completed'.
 * 3. Frees station to 'available'.
 * 4. Completes linked booking if any.
 * 5. Returns all auto-ended sessions for socket broadcast.
 */
export function autoEndMidnightSessionsInDb(nowMs: number = Date.now()): GameSession[] {
  const db = getDatabase();
  const activeRows = db.prepare(`
    SELECT * FROM sessions WHERE status IN ('active', 'paused')
  `).all() as any[];

  if (activeRows.length === 0) return [];

  const endedSessions: GameSession[] = [];

  for (const session of activeRows) {
    const startMs = new Date(session.actual_start_time || session.start_time).getTime();
    const { closeMidnight } = getOperatingDayLimits(startMs);
    const closeMidnightMs = closeMidnight.getTime();

    const isOpenTimer = session.mode === 'OPEN_TIMER';
    let rawEndMs = (!isOpenTimer && (session.current_end_time || session.end_time))
      ? new Date(session.current_end_time || session.end_time).getTime()
      : closeMidnightMs;

    // Anchor early-start booking end time to actualStart + duration
    if (!isOpenTimer && session.booking_id && session.actual_start_time && session.start_time) {
      const actualStart = new Date(session.actual_start_time).getTime();
      const schedStart = new Date(session.start_time).getTime();
      if (actualStart < schedStart && session.duration_minutes) {
        rawEndMs = actualStart + session.duration_minutes * 60000;
      }
    }
    const scheduledEndMs = Math.min(rawEndMs, closeMidnightMs);

    const isPastClosing = nowMs >= closeMidnightMs;
    // 10-minute free bonus/grace period auto-end rule for all fixed-duration sessions:
    // Scheduled End + 10 minutes (600,000 ms) = Automatic End.
    // Open Timer has NO auto-end (manual end only), unless hard closing boundary (11:30 PM) is reached.
    const AUTO_END_GRACE_MS = 10 * 60 * 1000; // 600,000 ms (exactly 10 minutes)
    const isOvertimeExceeded = !isOpenTimer && (nowMs >= scheduledEndMs + AUTO_END_GRACE_MS);

    if (isPastClosing || isOvertimeExceeded) {
      // Determine final end timestamp (strictly clamped at 11:30 PM closing)
      const finalEndMs = Math.min(
        isPastClosing ? closeMidnightMs : Math.min(scheduledEndMs + AUTO_END_GRACE_MS, nowMs),
        closeMidnightMs
      );
      const finalEndIso = new Date(finalEndMs).toISOString();

      // If session was paused, close open interval
      if (session.is_paused === 1 && session.current_pause_start) {
        const pauseStartMs = new Date(session.current_pause_start).getTime();
        const pauseSec = Math.max(0, Math.round((Math.min(nowMs, finalEndMs) - pauseStartMs) / 1000));
        db.prepare(`
          UPDATE session_pause_intervals
          SET resumed_at = ?, duration_seconds = ?
          WHERE session_id = ? AND resumed_at IS NULL
        `).run(finalEndIso, pauseSec, session.id);
      }

      const updateSession = db.prepare(`
        UPDATE sessions
        SET status = 'completed', is_paused = 0, current_pause_start = NULL,
            final_end_time = ?, completed_at = ?, updated_at = ?
        WHERE id = ?
      `);

      const updateStation = db.prepare("UPDATE stations SET status = 'available' WHERE id = ?");

      const txn = db.transaction(() => {
        updateSession.run(finalEndIso, finalEndIso, finalEndIso, session.id);
        updateStation.run(session.station_id);
        if (session.booking_id) {
          db.prepare("UPDATE bookings SET status = 'COMPLETED', updated_at = ? WHERE id = ?").run(finalEndIso, session.booking_id);
        }
      });

      txn();

      const row = db.prepare(`
        SELECT s.*, st.name as station_name, st.label as station_label
        FROM sessions s
        JOIN stations st ON s.station_id = st.id
        WHERE s.id = ?
      `).get(session.id) as any;

      endedSessions.push(buildSessionObject(row, db));
    }
  }

  return endedSessions;
}

export const autoEndOverdueSessionsInDb = autoEndMidnightSessionsInDb;

export function getActiveSessionsFromDb(nowMs: number = Date.now()): GameSession[] {
  // Always clean up any midnight-expired sessions first
  autoEndMidnightSessionsInDb(nowMs);

  const db = getDatabase();
  const rows = db.prepare(`
    SELECT s.*, st.name as current_station_name, st.label as current_station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.status IN ('active', 'paused')
    ORDER BY s.actual_start_time DESC
  `).all() as any[];

  return rows.map(r => buildSessionObject(r, db));
}

// ====================================================
// BOOKINGS & CONFLICT ENGINE
// ====================================================

export function checkStationAvailability(
  stationId: string, 
  proposedStartIso: string, 
  proposedDurationMinutes: number,
  excludeBookingId?: string
): { available: boolean; conflictReason?: string } {
  const db = getDatabase();
  const validation = validateBookingOperatingHours(proposedStartIso, proposedDurationMinutes);
  if (!validation.valid) {
    return { available: false, conflictReason: validation.error };
  }

  const proposedStart = new Date(proposedStartIso).getTime();
  const proposedEnd = proposedStart + proposedDurationMinutes * 60000;

  // Active session on this station
  const active = db.prepare("SELECT * FROM sessions WHERE station_id = ? AND status IN ('active', 'paused')").get(stationId) as any;
  if (active) {
    if (active.mode === 'OPEN_TIMER') {
      return {
        available: false,
        conflictReason: `Station currently occupied by Open Timer (${active.customer_name}) with unknown end time.`
      };
    }
    const activeStart = new Date(active.actual_start_time || active.start_time).getTime();
    const activeEnd = new Date(active.current_end_time || active.end_time).getTime();
    if (proposedStart < (activeEnd + 60000) && proposedEnd > activeStart) {
      return { 
        available: false, 
        conflictReason: `Station currently in active play until ${new Date(activeEnd).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` 
      };
    }
  }

  // Future scheduled bookings
  let query = "SELECT * FROM bookings WHERE station_id = ? AND status IN ('SCHEDULED', 'READY', 'ACTIVE')";
  const params: any[] = [stationId];
  if (excludeBookingId) {
    query += " AND id != ?";
    params.push(excludeBookingId);
  }

  const existingBookings = db.prepare(query).all(...params) as any[];
  for (const b of existingBookings) {
    const bStart = new Date(b.scheduled_start_time).getTime();
    const bEnd = new Date(b.scheduled_end_time).getTime();
    if (proposedStart < (bEnd + 60000) && (proposedEnd + 60000) > bStart) {
      return { 
        available: false, 
        conflictReason: `Overlaps with upcoming booking for ${b.customer_name} (${new Date(bStart).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} – ${new Date(bEnd).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}).` 
      };
    }
  }

  return { available: true };
}

export function checkUpcomingBookingConflict(
  stationId: string,
  proposedEndTimeIso: string,
  excludeBookingId?: string,
  proposedStartTimeIso?: string
): { conflict: boolean; upcomingBooking?: BookingRecord; warning?: string } {
  const db = getDatabase();
  const proposedEndMs = new Date(proposedEndTimeIso).getTime();
  const proposedStartMs = proposedStartTimeIso ? new Date(proposedStartTimeIso).getTime() : Date.now();

  let query = "SELECT b.*, st.name as station_name, st.label as station_label FROM bookings b JOIN stations st ON b.station_id = st.id WHERE b.station_id = ? AND b.status IN ('SCHEDULED', 'READY')";
  const params: any[] = [stationId];
  if (excludeBookingId) {
    query += " AND b.id != ?";
    params.push(excludeBookingId);
  }
  query += " ORDER BY b.scheduled_start_time ASC";

  const bookings = db.prepare(query).all(...params) as any[];
  for (const b of bookings) {
    const bStartMs = new Date(b.scheduled_start_time).getTime();
    const bEndMs = new Date(b.scheduled_end_time).getTime();
    // Full interval overlap check
    if (proposedEndMs > bStartMs && proposedStartMs < bEndMs) {
      const formattedStart = new Date(bStartMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const formattedEnd = new Date(bEndMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return {
        conflict: true,
        upcomingBooking: mapBookingRecord(b),
        warning: `UPCOMING BOOKING ${formattedStart} → ${formattedEnd} (${b.customer_name}) — EXTENSION UNAVAILABLE.`
      };
    }
  }

  return { conflict: false };
}

function mapBookingRecord(r: any): BookingRecord {
  return {
    id: r.id,
    groupId: r.group_id || null,
    groupName: r.group_name || null,
    stationId: r.station_id,
    stationName: r.station_name,
    stationLabel: r.station_label,
    setupTypeId: r.setup_type_id,
    setupTitle: r.setup_title,
    platform: r.platform,
    playerCount: r.player_count,
    customerName: r.customer_name,
    customerPhone: r.customer_phone || undefined,
    scheduledDate: r.scheduled_date || r.scheduled_start_time.split('T')[0],
    scheduledStartTime: r.scheduled_start_time,
    scheduledEndTime: r.scheduled_end_time,
    durationMinutes: r.duration_minutes,
    actualStartTime: r.actual_start_time || null,
    startMethod: (r.start_method as any) || 'MANUAL',
    status: r.status,
    sessionId: r.session_id || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createBookingGroupInDb(dto: CreateBookingGroupDTO): BookingRecord[] {
  const db = getDatabase();
  const customerName = dto.customerName.trim() || 'Customer';
  const groupId = `grp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const startTime = new Date(dto.scheduledStartTime);
  const endTime = new Date(startTime.getTime() + dto.durationMinutes * 60000);
  const nowIso = new Date().toISOString();

  const validation = validateBookingOperatingHours(dto.scheduledStartTime, dto.durationMinutes);
  if (!validation.valid) {
    throw new Error(validation.error || 'Booking exceeds operating hours or crosses midnight.');
  }
  if (dto.durationMinutes < 60 || dto.durationMinutes > 300 || dto.durationMinutes % 30 !== 0) {
    throw new Error('Booking duration must be between 1 hour and 5 hours in 30-minute increments (60 to 300 minutes).');
  }

  if (isShopClosed(dto.scheduledStartTime)) {
    throw new Error('Booking cannot start outside operating hours (10:00 AM – 11:30 PM IST).');
  }

  // Validate all stations first
  for (const item of dto.stations) {
    const station = db.prepare('SELECT s.*, t.allowed_player_counts FROM stations s JOIN setup_types t ON s.setup_type_id = t.id WHERE s.id = ?').get(item.stationId) as any;
    if (!station) throw new Error(`Station ${item.stationId} not found.`);
    const allowed = JSON.parse(station.allowed_player_counts || '[1]');
    if (!allowed.includes(item.playerCount)) {
      throw new Error(`Player count ${item.playerCount} exceeds capacity for ${station.name} (Max: ${Math.max(...allowed)}).`);
    }

    if (!dto.allowConflict) {
      const availability = checkStationAvailability(item.stationId, dto.scheduledStartTime, dto.durationMinutes);
      if (!availability.available) {
        throw new Error(availability.conflictReason || `Station ${station.name} is not available.`);
      }
    }
  }

  const insert = db.prepare(`
    INSERT INTO bookings (
      id, group_id, group_name, station_id, setup_type_id, setup_title, platform, player_count,
      customer_name, customer_phone, scheduled_date, scheduled_start_time, scheduled_end_time,
      duration_minutes, price, hourly_rate_snapshot, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.0, 0.0, 'SCHEDULED', ?, ?)
  `);

  const createdIds: string[] = [];

  const txn = db.transaction(() => {
    for (const item of dto.stations) {
      const station = db.prepare('SELECT s.*, t.platform, t.title as setup_title FROM stations s JOIN setup_types t ON s.setup_type_id = t.id WHERE s.id = ?').get(item.stationId) as any;
      const bId = `bk_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      insert.run(
        bId,
        groupId,
        dto.stations.length > 1 ? customerName : null,
        item.stationId,
        station.setup_type_id,
        station.setup_title,
        station.platform,
        item.playerCount,
        customerName,
        dto.customerPhone || null,
        dto.scheduledDate,
        startTime.toISOString(),
        endTime.toISOString(),
        dto.durationMinutes,
        nowIso,
        nowIso
      );
      createdIds.push(bId);
    }
  });

  txn();

  const rows = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id IN (${createdIds.map(() => '?').join(',')})
  `).all(...createdIds) as any[];

  return rows.map(mapBookingRecord);
}

export function startScheduledBookingInDb(
  bookingId: string,
  options: { overrideConflict?: boolean; adjustedDurationMinutes?: number; startMethod?: 'MANUAL' | 'AUTO'; now?: Date } = {}
): { session: GameSession; booking: BookingRecord } {
  const db = getDatabase();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as any;
  if (!booking) throw new Error(`Booking ${bookingId} not found.`);
  if (booking.status !== 'SCHEDULED' && booking.status !== 'READY') {
    throw new Error(`Cannot start booking with status ${booking.status}.`);
  }

  // Exact current moment staff presses START TIMER or worker triggers auto-start
  const now = options.now || new Date();
  const actualStartTimeIso = now.toISOString();
  const durationMinutes = options.adjustedDurationMinutes || booking.duration_minutes;
  const startMethod = options.startMethod || 'MANUAL';

  const scheduledStartMs = booking.scheduled_start_time ? new Date(booking.scheduled_start_time).getTime() : 0;
  // Early start: customer starts before the scheduled time window
  const isEarlyStart = scheduledStartMs > 0 && now.getTime() < scheduledStartMs;

  // For EARLY starts: end time shifts forward to give full duration from arrival: actualStart + duration.
  // For ON-TIME or LATE starts: scheduled end time remains authoritative (Section 8 & 28).
  const currentEndTimeIso = isEarlyStart
    ? new Date(now.getTime() + durationMinutes * 60000).toISOString()
    : (booking.scheduled_end_time && !options.adjustedDurationMinutes)
      ? booking.scheduled_end_time
      : new Date(now.getTime() + durationMinutes * 60000).toISOString();

  // Check upcoming booking conflict if not overridden
  if (!options.overrideConflict) {
    const conflictCheck = checkUpcomingBookingConflict(booking.station_id, currentEndTimeIso, booking.id);
    if (conflictCheck.conflict && conflictCheck.upcomingBooking) {
      const nextStartMs = new Date(conflictCheck.upcomingBooking.scheduledStartTime).getTime();
      const maxAvailableMin = Math.max(15, Math.floor((nextStartMs - now.getTime()) / 60000));
      const err: any = new Error(
        `START TIME CONFLICT: Starting now for full ${durationMinutes} min will overlap next reservation for ${conflictCheck.upcomingBooking.customerName} at ${new Date(nextStartMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
      );
      err.isConflict = true;
      err.conflictData = {
        stationId: booking.station_id,
        stationName: booking.station_name,
        plannedDurationMinutes: booking.duration_minutes,
        maxAvailableMinutes: maxAvailableMin,
        nextBooking: conflictCheck.upcomingBooking
      };
      throw err;
    }
  }

  autoEndMidnightSessionsInDb(now.getTime());
  const station = db.prepare('SELECT * FROM stations WHERE id = ?').get(booking.station_id) as any;
  if (station.status === 'active') {
    throw new Error(`Station ${station.name} is currently occupied by an active session.`);
  }

  const sessionId = `ses_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  const insertSession = db.prepare(`
    INSERT INTO sessions (
      id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, duration_minutes, actual_start_time, current_end_time,
      is_paused, total_pause_seconds, status, customer_name, customer_phone,
      booking_id, group_id, tier, start_method, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      'FIXED', ?, ?, ?, ?, ?, ?,
      0, 0, 'active', ?, ?,
      ?, ?, ?, ?, ?, ?
    )
  `);

  const updateStation = db.prepare("UPDATE stations SET status = 'active' WHERE id = ?");
  const updateBooking = db.prepare("UPDATE bookings SET status = 'ACTIVE', session_id = ?, actual_start_time = ?, start_method = ?, updated_at = ? WHERE id = ?");

  const txn = db.transaction(() => {
    insertSession.run(
      sessionId,
      booking.station_id,
      booking.setup_type_id,
      booking.setup_title,
      booking.platform,
      booking.player_count,
      booking.player_count,
      durationMinutes,
      booking.scheduled_start_time || actualStartTimeIso,
      currentEndTimeIso,
      durationMinutes,
      actualStartTimeIso,
      currentEndTimeIso,
      booking.customer_name,
      booking.customer_phone || null,
      booking.id,
      booking.group_id || null,
      station.tier || null,
      startMethod,
      actualStartTimeIso,
      actualStartTimeIso
    );
    updateStation.run(booking.station_id);
    updateBooking.run(sessionId, actualStartTimeIso, startMethod, actualStartTimeIso, bookingId);
  });

  txn();

  const sessionRow = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(sessionId) as any;

  const bookingRow = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  `).get(bookingId) as any;

  return {
    session: buildSessionObject(sessionRow, db),
    booking: mapBookingRecord(bookingRow),
  };
}


// ====================================================
// BOOKINGS MANAGEMENT & TIMELINE
// ====================================================

export function cancelBookingInDb(bookingId: string): BookingRecord {
  const db = getDatabase();
  const existing = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as any;
  if (!existing) throw new Error(`Booking ${bookingId} not found.`);

  const nowIso = new Date().toISOString();
  db.prepare("UPDATE bookings SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(nowIso, bookingId);

  const updated = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  `).get(bookingId) as any;

  return mapBookingRecord(updated);
}


export function checkAndAutoStartDueBookingsInDb(now: Date = new Date()): { session: GameSession; booking: BookingRecord }[] {
  const db = getDatabase();
  const nowMs = now.getTime();

  const rows = db.prepare(`
    SELECT b.*, st.name as station_name, st.status as station_status
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.status IN ('SCHEDULED', 'READY')
  `).all() as any[];

  const started: { session: GameSession; booking: BookingRecord }[] = [];

  for (const b of rows) {
    const scheduledMs = new Date(b.scheduled_start_time).getTime();
    // Exactly 5 minutes auto-start tolerance for Advanced Bookings
    if (nowMs >= scheduledMs + 5 * 60 * 1000) {
      if (b.station_status === 'available') {
        try {
          const res = startScheduledBookingInDb(b.id, {
            overrideConflict: false,
            startMethod: 'AUTO',
            now,
          });
          started.push(res);
          console.log(`[AutoStart] Booking ${b.id} (${b.customer_name} on ${b.station_name}) auto-started after 5-minute window.`);
        } catch (err: any) {
          console.warn(`[AutoStart] Cannot auto-start booking ${b.id}:`, err?.message || err);
        }
      }
    }
  }

  return started;
}

export function getUpcomingBookingsFromDb(): BookingRecord[] {
  const db = getDatabase();
  const now = new Date();
  const nowIso = now.toISOString();

  // Dynamic status update: If scheduled_start_time <= now, update to 'READY' if still 'SCHEDULED'
  db.prepare("UPDATE bookings SET status = 'READY', updated_at = ? WHERE status = 'SCHEDULED' AND scheduled_start_time <= ?").run(nowIso, nowIso);

  const rows = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.status IN ('SCHEDULED', 'READY')
    ORDER BY b.scheduled_start_time ASC
  `).all() as any[];

  return rows.map(mapBookingRecord);
}

export function getAllBookingsFromDb(statusFilter?: string): BookingRecord[] {
  const db = getDatabase();
  let query = `
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
  `;
  const params: any[] = [];
  if (statusFilter && statusFilter.trim().length > 0 && statusFilter !== 'ALL') {
    query += ' WHERE b.status = ?';
    params.push(statusFilter.toUpperCase());
  } else {
    // Advance Bookings: NEVER return CANCELLED or COMPLETED
    query += " WHERE b.status IN ('SCHEDULED', 'READY', 'ACTIVE')";
  }
  query += ' ORDER BY b.scheduled_start_time ASC';

  const rows = db.prepare(query).all(...params) as any[];
  return rows.map(mapBookingRecord);
}

export function getTodayTimelineFromDb(): TimelineItem[] {
  const db = getDatabase();
  const today = new Date().toISOString().split('T')[0];

  const sessions = db.prepare(`
    SELECT s.*, st.name as station_name
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.start_time LIKE ? OR s.status IN ('active', 'paused')
    ORDER BY s.start_time ASC
  `).all(`${today}%`) as any[];

  const bookings = db.prepare(`
    SELECT b.*, st.name as station_name
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.scheduled_date = ? AND b.status IN ('SCHEDULED', 'READY')
    ORDER BY b.scheduled_start_time ASC
  `).all(today) as any[];

  const items: TimelineItem[] = [];

  for (const s of sessions) {
    items.push({
      id: s.id,
      type: 'SESSION',
      stationId: s.station_id,
      stationName: s.station_name,
      customerName: s.customer_name,
      startTime: s.actual_start_time || s.start_time,
      endTime: s.current_end_time || s.end_time,
      status: s.status,
      playerCount: s.player_count,
    });
  }

  for (const b of bookings) {
    items.push({
      id: b.id,
      type: 'BOOKING',
      stationId: b.station_id,
      stationName: b.station_name,
      customerName: b.customer_name,
      startTime: b.scheduled_start_time,
      endTime: b.scheduled_end_time,
      status: b.status,
      playerCount: b.player_count,
    });
  }

  return items;
}

// ====================================================
// DASHBOARD & SYSTEM METRICS
// ====================================================

export function getDashboardSummaryFromDb(): DashboardSummary {
  const db = getDatabase();

  const activeSessionsRow = db
    .prepare("SELECT COUNT(*) as count FROM sessions WHERE status IN ('active', 'paused')")
    .get() as { count: number };
  const activeSessionsCount = activeSessionsRow?.count || 0;

  const totalSetupsRow = db.prepare('SELECT COUNT(*) as count FROM stations').get() as { count: number };
  const totalSetupsCount = totalSetupsRow?.count || 0;

  const availableSetupsRow = db
    .prepare("SELECT COUNT(*) as count FROM stations WHERE status = 'available'")
    .get() as { count: number };
  const availableSetupsCount = availableSetupsRow?.count || 0;

  // Active players
  const activePlayersRow = db
    .prepare("SELECT COALESCE(SUM(player_count), 0) as total FROM sessions WHERE status IN ('active', 'paused')")
    .get() as { total: number };
  const activePlayersCount = activePlayersRow?.total || 0;

  // Ending soon (< 10 min)
  const now = Date.now();
  const activeSessions = db.prepare("SELECT * FROM sessions WHERE status IN ('active', 'paused')").all() as any[];
  let endingSoonCount = 0;
  for (const s of activeSessions) {
    const endMs = new Date(s.current_end_time || s.end_time).getTime();
    if (endMs - now <= 10 * 60000) {
      endingSoonCount++;
    }
  }

  // Upcoming bookings count
  const upcomingRow = db
    .prepare("SELECT COUNT(*) as count FROM bookings WHERE status IN ('SCHEDULED', 'READY')")
    .get() as { count: number };
  const upcomingBookingsCount = upcomingRow?.count || 0;

  return {
    activeSessionsCount,
    upcomingBookingsCount,
    availableSetupsCount,
    totalSetupsCount,
    lastUpdated: new Date().toISOString(),
  };
}

export function isDatabaseHealthy(): { healthy: boolean; engine: string; walMode: boolean; path: string } {
  try {
    const db = getDatabase();
    const pragma = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    return {
      healthy: true,
      engine: 'better-sqlite3',
      walMode: pragma?.journal_mode?.toLowerCase() === 'wal',
      path: currentDbPath || ':memory:',
    };
  } catch {
    return {
      healthy: false,
      engine: 'better-sqlite3',
      walMode: false,
      path: currentDbPath || ':memory:',
    };
  }
}

// ====================================================
// OPTIONAL GOOGLE SHEETS MIRROR OUTBOX
// ====================================================
//
// The queue intentionally stores only a request to mirror the *latest*
// database snapshot.  It does not make Google Sheets part of booking writes;
// this keeps the shop operational during an internet outage and avoids remote
// spreadsheet conflicts between staff devices.

function buildGoogleSheetsSyncJob(row: any): GoogleSheetsSyncJob {
  return {
    id: row.id,
    destination: 'GOOGLE_SHEETS',
    eventType: row.event_type,
    payloadJson: row.payload_json,
    status: row.status,
    attempts: Number(row.attempts || 0),
    lastError: row.last_error || null,
    createdAt: row.created_at,
    nextAttemptAt: row.next_attempt_at,
    syncedAt: row.synced_at || null,
  };
}

export function queueGoogleSheetsSyncInDb(reason: string): GoogleSheetsSyncJob {
  const db = getDatabase();
  const now = new Date().toISOString();
  const id = `sync_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const payload = JSON.stringify({ reason: reason.slice(0, 120), queuedAt: now });

  const enqueue = db.transaction(() => {
    // A newer full snapshot supersedes an older failed/pending snapshot.
    db.prepare(`
      DELETE FROM sync_outbox
      WHERE destination = 'GOOGLE_SHEETS' AND status IN ('PENDING', 'FAILED')
    `).run();

    db.prepare(`
      INSERT INTO sync_outbox (
        id, destination, event_type, payload_json, status, attempts,
        created_at, next_attempt_at
      ) VALUES (?, 'GOOGLE_SHEETS', 'SNAPSHOT', ?, 'PENDING', 0, ?, ?)
    `).run(id, payload, now, now);

    // Retain a small local audit trail while keeping the database compact.
    db.prepare(`
      DELETE FROM sync_outbox
      WHERE id IN (
        SELECT id FROM sync_outbox
        WHERE destination = 'GOOGLE_SHEETS' AND status = 'SYNCED'
        ORDER BY synced_at DESC
        LIMIT -1 OFFSET 25
      )
    `).run();
  });

  enqueue();
  return buildGoogleSheetsSyncJob(
    db.prepare('SELECT * FROM sync_outbox WHERE id = ?').get(id)
  );
}

export function getNextGoogleSheetsSyncJobInDb(nowIso: string = new Date().toISOString()): GoogleSheetsSyncJob | null {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT * FROM sync_outbox
    WHERE destination = 'GOOGLE_SHEETS'
      AND status IN ('PENDING', 'FAILED')
      AND next_attempt_at <= ?
    ORDER BY created_at ASC
    LIMIT 1
  `).get(nowIso) as any;
  return row ? buildGoogleSheetsSyncJob(row) : null;
}

export function markGoogleSheetsSyncSucceededInDb(jobId: string): void {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE sync_outbox
    SET status = 'SYNCED', synced_at = ?, last_error = NULL, next_attempt_at = ?
    WHERE id = ?
  `).run(now, now, jobId);
}

export function markGoogleSheetsSyncFailedInDb(jobId: string, message: string): void {
  const db = getDatabase();
  const existing = db.prepare('SELECT attempts FROM sync_outbox WHERE id = ?').get(jobId) as { attempts?: number } | undefined;
  if (!existing) return;

  const attempts = Number(existing.attempts || 0) + 1;
  const retryDelayMs = Math.min(5 * 60 * 1000, 10 * 1000 * (2 ** Math.min(attempts - 1, 5)));
  const nextAttemptAt = new Date(Date.now() + retryDelayMs).toISOString();
  db.prepare(`
    UPDATE sync_outbox
    SET status = 'FAILED', attempts = ?, last_error = ?, next_attempt_at = ?
    WHERE id = ?
  `).run(attempts, message.slice(0, 800), nextAttemptAt, jobId);
}

export function getGoogleSheetsSyncStatusInDb(): GoogleSheetsSyncStatus {
  const db = getDatabase();
  const pending = db.prepare(`
    SELECT COUNT(*) AS count
    FROM sync_outbox
    WHERE destination = 'GOOGLE_SHEETS' AND status IN ('PENDING', 'FAILED')
  `).get() as { count: number };
  const lastSuccess = db.prepare(`
    SELECT synced_at FROM sync_outbox
    WHERE destination = 'GOOGLE_SHEETS' AND status = 'SYNCED'
    ORDER BY synced_at DESC
    LIMIT 1
  `).get() as { synced_at?: string } | undefined;
  const lastFailure = db.prepare(`
    SELECT last_error, attempts FROM sync_outbox
    WHERE destination = 'GOOGLE_SHEETS' AND status = 'FAILED'
    ORDER BY created_at DESC
    LIMIT 1
  `).get() as { last_error?: string; attempts?: number } | undefined;

  return {
    pendingCount: Number(pending?.count || 0),
    lastSyncedAt: lastSuccess?.synced_at || null,
    lastError: lastFailure?.last_error || null,
    retryAttempts: Number(lastFailure?.attempts || 0),
  };
}

export function getGoogleSheetsMirrorSnapshotFromDb(includeCustomerPhone: boolean = false): GoogleSheetsMirrorSnapshot {
  const db = getDatabase();
  const phone = (value: unknown): string => includeCustomerPhone && value ? String(value) : '';

  const stationRows = db.prepare(`
    SELECT s.id, s.name, s.label, s.type, s.category, s.tier, s.status, s.hourly_rate,
           t.title AS setup_title, t.platform, t.display_size
    FROM stations s
    JOIN setup_types t ON t.id = s.setup_type_id
    ORDER BY s.id ASC
  `).all() as any[];
  const bookingRows = db.prepare(`
    SELECT b.*, st.name AS station_name
    FROM bookings b
    JOIN stations st ON st.id = b.station_id
    ORDER BY b.created_at ASC
  `).all() as any[];
  const sessionRows = db.prepare(`
    SELECT s.*, st.name AS station_name
    FROM sessions s
    JOIN stations st ON st.id = s.station_id
    ORDER BY s.actual_start_time ASC
  `).all() as any[];
  const historicalSessionRows = sessionRows.filter((row) => ['completed', 'cancelled'].includes(String(row.status).toLowerCase()));
  const cancelledBookingRows = bookingRows.filter((row) => String(row.status).toUpperCase() === 'CANCELLED' && !row.session_id);

  const count = (sql: string): number => Number((db.prepare(sql).get() as { count?: number })?.count || 0);

  return {
    generatedAt: new Date().toISOString(),
    overview: {
      activeSessions: count("SELECT COUNT(*) AS count FROM sessions WHERE status IN ('active', 'paused')"),
      upcomingBookings: count("SELECT COUNT(*) AS count FROM bookings WHERE status IN ('SCHEDULED', 'READY')"),
      availableStations: count("SELECT COUNT(*) AS count FROM stations WHERE status = 'available'"),
      totalStations: count('SELECT COUNT(*) AS count FROM stations'),
    },
    stations: stationRows.map((row) => ({
      id: row.id,
      name: row.name,
      label: row.label || '',
      setup: row.setup_title,
      platform: row.platform,
      displaySize: row.display_size,
      type: row.type,
      category: row.category,
      tier: row.tier || '',
      status: row.status,
      hourlyRate: Number(row.hourly_rate || 0),
    })),
    bookings: bookingRows.map((row) => ({
      id: row.id,
      groupId: row.group_id || '',
      groupName: row.group_name || '',
      customerName: row.customer_name || 'Customer',
      customerPhone: phone(row.customer_phone),
      station: row.station_name,
      setup: row.setup_title,
      platform: row.platform,
      players: Number(row.player_count || 0),
      mode: row.mode || 'FIXED',
      scheduledStart: row.scheduled_start_time,
      scheduledEnd: row.scheduled_end_time || '',
      durationMinutes: Number(row.duration_minutes || 0),
      price: Number(row.price || 0),
      status: row.status,
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || '',
    })),
    sessions: sessionRows.map((row) => ({
      id: row.id,
      bookingId: row.booking_id || '',
      groupId: row.group_id || '',
      customerName: row.customer_name || 'Customer',
      customerPhone: phone(row.customer_phone),
      station: row.station_name,
      setup: row.setup_title,
      platform: row.platform,
      players: Number(row.player_count || 0),
      mode: row.mode || 'FIXED',
      actualStart: row.actual_start_time || row.start_time || '',
      currentEnd: row.current_end_time || row.end_time || '',
      finalEnd: row.final_end_time || row.completed_at || '',
      plannedDurationMinutes: Number(row.planned_duration_minutes || row.duration_minutes || 0),
      totalPauseSeconds: Number(row.total_pause_seconds || 0),
      finalPrice: Number(row.final_price || 0),
      status: row.status,
      createdAt: row.created_at || '',
      updatedAt: row.updated_at || '',
    })),
    history: [
      ...historicalSessionRows.map((row) => ({
        type: 'SESSION',
        id: row.id,
        customerName: row.customer_name || 'Customer',
        customerPhone: phone(row.customer_phone),
        station: row.station_name,
        setup: row.setup_title,
        players: Number(row.player_count || 0),
        startedAt: row.actual_start_time || row.start_time || '',
        finishedAt: row.final_end_time || row.completed_at || row.updated_at || '',
        durationMinutes: Number(row.planned_duration_minutes || row.duration_minutes || 0),
        finalPrice: Number(row.final_price || 0),
        status: String(row.status).toUpperCase(),
      })),
      ...cancelledBookingRows.map((row) => ({
        type: 'CANCELLED_BOOKING',
        id: row.id,
        customerName: row.customer_name || 'Customer',
        customerPhone: phone(row.customer_phone),
        station: row.station_name,
        setup: row.setup_title,
        players: Number(row.player_count || 0),
        startedAt: row.scheduled_start_time || '',
        finishedAt: row.updated_at || row.created_at || '',
        durationMinutes: Number(row.duration_minutes || 0),
        finalPrice: Number(row.price || 0),
        status: 'CANCELLED',
      })),
    ],
  };
}

export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

// ====================================================
// DISPLAY PROFILES
// ====================================================

function normalizeDisplayLayoutMode(value: unknown): DisplayLayoutMode {
  if (value === 'spotlight' || value === 'focus' || value === 'smart') return value;
  if (value === 'compact') return 'spotlight';
  // "list" was the original persisted value. It is equivalent to the new
  // eight-row station board, so existing configurations remain compatible.
  return 'board';
}

export function getDisplayProfileFromDb(profileId: string = 'default'): DisplayProfile {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM display_profiles WHERE id = ?').get(profileId) as any;

  if (row) {
    let ids: string[] = [];
    try { ids = JSON.parse(row.selected_station_ids); } catch {}
    return {
      id: row.id,
      name: row.name,
      selectedStationIds: ids,
      showUpcoming: Boolean(row.show_upcoming),
      layoutMode: normalizeDisplayLayoutMode(row.layout_mode),
      updatedAt: row.updated_at,
    };
  }

  const allStations = db.prepare('SELECT id FROM stations').all() as { id: string }[];
  return {
    id: 'default',
    name: 'Main Reception Display',
    selectedStationIds: allStations.map(s => s.id),
    showUpcoming: false,
    layoutMode: 'board',
    updatedAt: new Date().toISOString(),
  };
}

export function saveDisplayProfileInDb(dto: UpdateDisplayProfileDTO): DisplayProfile {
  const db = getDatabase();
  const profileId = dto.id || 'default';
  const name = dto.name || 'Main Reception Display';
  const stationIdsJson = JSON.stringify(dto.selectedStationIds || []);
  const showUpcoming = dto.showUpcoming ? 1 : 0;
  const layoutMode = normalizeDisplayLayoutMode(dto.layoutMode);
  const nowIso = new Date().toISOString();

  db.prepare(`
    INSERT INTO display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode,
      updated_at = excluded.updated_at
  `).run(profileId, name, stationIdsJson, showUpcoming, layoutMode, nowIso);

  return getDisplayProfileFromDb(profileId);
}

// ====================================================
// HISTORY (OPERATIONAL AUDIT)
// ====================================================

export function getHistoryFromDb(params: HistoryFilterParams = {}): PaginatedHistoryResponse {
  const db = getDatabase();

  // 1. Fetch completed and cancelled sessions
  const sessionRows = db.prepare(`
    SELECT 
      s.*,
      st.name as station_name,
      st.label as station_label,
      st.category as station_category,
      COALESCE(s.tier, st.tier) as station_tier
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.status IN ('completed', 'cancelled')
    ORDER BY COALESCE(s.final_end_time, s.completed_at, s.end_time, s.actual_start_time) DESC
  `).all() as any[];

  // 2. Fetch cancelled standalone bookings (not linked to a completed session)
  const cancelledBookingRows = db.prepare(`
    SELECT 
      b.*,
      st.name as station_name,
      st.label as station_label,
      st.category as station_category,
      st.tier as station_tier
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.status = 'CANCELLED'
      AND (b.session_id IS NULL OR b.session_id NOT IN (SELECT id FROM sessions WHERE status IN ('completed', 'cancelled')))
    ORDER BY b.updated_at DESC
  `).all() as any[];

  const extStmt = db.prepare("SELECT * FROM session_extensions WHERE session_id = ? ORDER BY created_at ASC");
  const changeStmt = db.prepare("SELECT * FROM session_player_changes WHERE session_id = ? ORDER BY timestamp ASC");
  const pauseStmt = db.prepare("SELECT * FROM session_pause_intervals WHERE session_id = ? ORDER BY paused_at ASC");

  const allRecords: HistoryRecord[] = [];

  // Map sessions
  for (const r of sessionRows) {
    const extRows = extStmt.all(r.id) as any[];
    const changeRows = changeStmt.all(r.id) as any[];
    const pauseRows = pauseStmt.all(r.id) as any[];

    const startMs = new Date(r.actual_start_time || r.start_time).getTime();
    const endMs = new Date(r.final_end_time || r.completed_at || r.end_time || r.actual_start_time).getTime();
    const totalDurationSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
    const pauseSec = Number(r.total_pause_seconds || 0);
    const playedSec = Math.max(0, totalDurationSeconds - pauseSec);

    allRecords.push({
      id: r.id,
      sessionId: r.id,
      bookingId: r.booking_id || null,
      groupId: r.group_id || null,
      stationId: r.station_id,
      stationName: r.station_name,
      stationLabel: r.station_label,
      setupTypeId: r.setup_type_id,
      setupTitle: r.setup_title,
      platform: r.platform,
      category: r.station_category,
      tier: r.station_tier || null,
      customerName: r.customer_name,
      customerPhone: r.customer_phone || null,
      playerCount: r.player_count,
      initialPlayerCount: r.initial_player_count || r.player_count,
      plannedDurationMinutes: r.planned_duration_minutes || r.duration_minutes || 60,
      actualStartTime: r.actual_start_time || r.start_time,
      startTime: r.actual_start_time || r.start_time,
      endTime: r.final_end_time || r.completed_at || r.end_time,
      durationMinutes: r.planned_duration_minutes || r.duration_minutes || 60,
      mode: r.mode || 'FIXED',
      finalEndTime: r.final_end_time || r.completed_at || r.end_time,
      totalPlayedSeconds: playedSec,
      totalPauseSeconds: pauseSec,
      status: r.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',
      startMethod: (r.start_method as any) || 'MANUAL',
      scheduledStartTime: r.booking_id ? r.start_time : undefined,
      completedAt: r.completed_at || r.final_end_time || r.updated_at || r.created_at,
      extensions: extRows.map(e => ({
        id: e.id,
        sessionId: e.session_id,
        addedMinutes: e.added_minutes,
        createdAt: e.created_at,
      })),
      playerChanges: changeRows.map(c => ({
        id: c.id,
        sessionId: c.session_id,
        delta: c.delta,
        newPlayerCount: c.new_player_count,
        timestamp: c.timestamp,
        createdAt: c.created_at,
      })),
      pauseIntervals: pauseRows.map(p => ({
        id: p.id,
        sessionId: p.session_id,
        pausedAt: p.paused_at,
        resumedAt: p.resumed_at || null,
        durationSeconds: p.duration_seconds,
        createdAt: p.created_at,
      })),
    });
  }

  // Map cancelled bookings
  for (const b of cancelledBookingRows) {
    allRecords.push({
      id: b.id,
      sessionId: b.id,
      bookingId: b.id,
      groupId: b.group_id || null,
      stationId: b.station_id,
      stationName: b.station_name,
      stationLabel: b.station_label,
      setupTypeId: b.setup_type_id,
      setupTitle: b.setup_title,
      platform: b.platform,
      category: b.station_category,
      tier: b.station_tier || null,
      customerName: b.customer_name,
      customerPhone: b.customer_phone || null,
      playerCount: b.player_count,
      initialPlayerCount: b.player_count,
      plannedDurationMinutes: b.duration_minutes || 60,
      actualStartTime: b.scheduled_start_time,
      startTime: b.scheduled_start_time,
      endTime: b.scheduled_end_time,
      durationMinutes: b.duration_minutes || 60,
      mode: b.mode || 'FIXED',
      scheduledStartTime: b.scheduled_start_time,
      scheduledEndTime: b.scheduled_end_time,
      finalEndTime: b.scheduled_end_time,
      totalPlayedSeconds: 0,
      totalPauseSeconds: 0,
      status: 'CANCELLED',
      startMethod: (b.start_method as any) || 'MANUAL',
      completedAt: b.updated_at || b.created_at,
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
    });
  }

  // Filter records
  let filtered = allRecords;

  // Station filter
  if (params.stationId && params.stationId.trim() !== '' && params.stationId !== 'ALL') {
    filtered = filtered.filter(r => r.stationId === params.stationId);
  }

  // Customer search
  if (params.customer && params.customer.trim().length > 0) {
    const q = params.customer.trim().toLowerCase();
    filtered = filtered.filter(r => (r.customerName || '').toLowerCase().includes(q));
  }

  // Status filter
  if (params.status && params.status !== 'ALL') {
    filtered = filtered.filter(r => r.status === params.status);
  }

  // Date range filter using Asia/Kolkata business day
  const range = params.dateRange || 'today';
  const now = new Date();
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

  const getKolkataDateStr = (value: string | Date | number): string => {
    const t = typeof value === 'object' ? value.getTime() : new Date(value).getTime();
    if (isNaN(t)) return '';
    const ist = new Date(t + IST_OFFSET_MS);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;
  };

  const todayStr = getKolkataDateStr(now);

  // Each record belongs to the business day on which it operated/was scheduled
  const getRecordBusinessDate = (r: HistoryRecord): string => {
    return getKolkataDateStr(r.actualStartTime || r.startTime || r.completedAt);
  };

  if (range === 'today') {
    filtered = filtered.filter(r => getRecordBusinessDate(r) === todayStr);
  } else if (range === 'yesterday') {
    const yestStr = getKolkataDateStr(now.getTime() - 86400000);
    filtered = filtered.filter(r => getRecordBusinessDate(r) === yestStr);
  } else if (range === 'last7days') {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);
    filtered = filtered.filter(r => new Date(r.completedAt) >= sevenDaysAgo);
  } else if (range === 'thismonth') {
    const ym = todayStr.substring(0, 7);
    filtered = filtered.filter(r => getRecordBusinessDate(r).startsWith(ym));
  } else if (range === 'custom') {
    if (params.startDate) {
      filtered = filtered.filter(r => getRecordBusinessDate(r) >= params.startDate!);
    }
    if (params.endDate) {
      filtered = filtered.filter(r => getRecordBusinessDate(r) <= params.endDate!);
    }
  }

  // Sort latest first
  filtered.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

  // Group records into HistoryGroupItem
  const groupMap = new Map();
  for (const r of filtered) {
    const key = r.groupId ? `grp_${r.groupId}` : `single_${r.id}`;
    if (!groupMap.has(key)) {
      const d = new Date(r.actualStartTime || r.startTime || r.completedAt);
      const dateFormatted = d.toLocaleDateString('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      }).toUpperCase();
      groupMap.set(key, {
        id: key,
        groupId: r.groupId || null,
        groupName: r.customerName || 'Customer',
        customerPhone: r.customerPhone || null,
        date: dateFormatted,
        totalSetups: 1,
        totalPlayers: r.playerCount,
        status: r.status,
        completedAt: r.completedAt,
        records: [r],
      });
    } else {
      const ex = groupMap.get(key);
      ex.totalSetups += 1;
      ex.totalPlayers += r.playerCount;
      ex.records.push(r);
      if (r.status === 'COMPLETED') {
        ex.status = 'COMPLETED';
      }
      if (new Date(r.completedAt).getTime() > new Date(ex.completedAt).getTime()) {
        ex.completedAt = r.completedAt;
      }
    }
  }

  const groups = Array.from(groupMap.values());
  const total = groups.length;
  const limit = Math.max(1, Number(params.limit || 10));
  const page = Math.max(1, Number(params.page || 1));
  const offset = (page - 1) * limit;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const pagedGroups = groups.slice(offset, offset + limit);
  const pagedRecords = pagedGroups.flatMap(g => g.records);

  return {
    groups: pagedGroups,
    records: pagedRecords,
    total,
    page,
    limit,
    totalPages,
  };
}

export function getHistorySummaryFromDb(params: HistoryFilterParams = {}): HistorySummary {
  const { records } = getHistoryFromDb({ ...params, limit: 100000, page: 1 });
  let completedCount = 0;
  let cancelledCount = 0;
  for (const r of records) {
    if (r.status === 'COMPLETED') completedCount++;
    else if (r.status === 'CANCELLED') cancelledCount++;
  }
  return {
    totalSessions: records.length,
    completedCount,
    cancelledCount,
  };
}

export function getHistoryDetailFromDb(id: string): HistoryRecord {
  const db = getDatabase();

  const sessionRow = db.prepare(`
    SELECT 
      s.*,
      st.name as station_name,
      st.label as station_label,
      st.category as station_category,
      COALESCE(s.tier, st.tier) as station_tier
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  `).get(id) as any;

  if (sessionRow) {
    const extRows = db.prepare("SELECT * FROM session_extensions WHERE session_id = ? ORDER BY created_at ASC").all(id) as any[];
    const changeRows = db.prepare("SELECT * FROM session_player_changes WHERE session_id = ? ORDER BY timestamp ASC").all(id) as any[];
    const pauseRows = db.prepare("SELECT * FROM session_pause_intervals WHERE session_id = ? ORDER BY paused_at ASC").all(id) as any[];
    const transferRows = db.prepare("SELECT * FROM session_transfers WHERE session_id = ? ORDER BY transferred_at ASC").all(id) as any[];

    const startMs = new Date(sessionRow.actual_start_time || sessionRow.start_time).getTime();
    const endMs = new Date(sessionRow.final_end_time || sessionRow.completed_at || sessionRow.end_time || sessionRow.actual_start_time).getTime();
    const totalDurationSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
    const pauseSec = Number(sessionRow.total_pause_seconds || 0);
    const playedSec = Math.max(0, totalDurationSeconds - pauseSec);

    return {
      id: sessionRow.id,
      sessionId: sessionRow.id,
      bookingId: sessionRow.booking_id || null,
      groupId: sessionRow.group_id || null,
      stationId: sessionRow.station_id,
      stationName: sessionRow.station_name,
      stationLabel: sessionRow.station_label,
      setupTypeId: sessionRow.setup_type_id,
      setupTitle: sessionRow.setup_title,
      platform: sessionRow.platform,
      category: sessionRow.station_category,
      tier: sessionRow.station_tier || null,
      customerName: sessionRow.customer_name,
      customerPhone: sessionRow.customer_phone || null,
      startMethod: (sessionRow.start_method as any) || 'MANUAL',
      scheduledStartTime: sessionRow.booking_id ? sessionRow.start_time : undefined,
      playerCount: sessionRow.player_count,
      initialPlayerCount: sessionRow.initial_player_count || sessionRow.player_count,
      plannedDurationMinutes: sessionRow.planned_duration_minutes || sessionRow.duration_minutes || 60,
      durationMinutes: sessionRow.planned_duration_minutes || sessionRow.duration_minutes || 60,
      actualStartTime: sessionRow.actual_start_time || sessionRow.start_time,
      startTime: sessionRow.actual_start_time || sessionRow.start_time,
      endTime: sessionRow.final_end_time || sessionRow.completed_at || sessionRow.end_time || sessionRow.actual_start_time,
      mode: (sessionRow.mode === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED'),
      finalEndTime: sessionRow.final_end_time || sessionRow.completed_at || sessionRow.end_time,
      totalPlayedSeconds: playedSec,
      totalPauseSeconds: pauseSec,
      status: sessionRow.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',
      completedAt: sessionRow.completed_at || sessionRow.final_end_time || sessionRow.updated_at,
      extensions: extRows.map(e => ({
        id: e.id,
        sessionId: e.session_id,
        addedMinutes: e.added_minutes,
        createdAt: e.created_at,
      })),
      playerChanges: changeRows.map(c => ({
        id: c.id,
        sessionId: c.session_id,
        delta: c.delta,
        newPlayerCount: c.new_player_count,
        timestamp: c.timestamp,
        createdAt: c.created_at,
      })),
      pauseIntervals: pauseRows.map(p => ({
        id: p.id,
        sessionId: p.session_id,
        pausedAt: p.paused_at,
        resumedAt: p.resumed_at || null,
        durationSeconds: p.duration_seconds,
        createdAt: p.created_at,
      })),
      transfers: transferRows.map(t => ({
        id: t.id,
        sessionId: t.session_id,
        fromStationId: t.from_station_id,
        fromStationName: t.from_station_name,
        toStationId: t.to_station_id,
        toStationName: t.to_station_name,
        reason: t.reason,
        markSourceOutOfService: Boolean(t.mark_source_out_of_service),
        transferredAt: t.transferred_at,
        createdAt: t.created_at,
      })),
    };
  }

  // Check cancelled booking
  const bookingRow = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label, st.category as station_category, st.tier as station_tier
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  `).get(id) as any;

  if (bookingRow) {
    return {
      id: bookingRow.id,
      sessionId: bookingRow.id,
      bookingId: bookingRow.id,
      groupId: bookingRow.group_id || null,
      stationId: bookingRow.station_id,
      stationName: bookingRow.station_name,
      stationLabel: bookingRow.station_label,
      setupTypeId: bookingRow.setup_type_id,
      setupTitle: bookingRow.setup_title,
      platform: bookingRow.platform,
      category: bookingRow.station_category,
      tier: bookingRow.station_tier || null,
      customerName: bookingRow.customer_name,
      customerPhone: bookingRow.customer_phone || null,
      playerCount: bookingRow.player_count,
      initialPlayerCount: bookingRow.player_count,
      plannedDurationMinutes: bookingRow.duration_minutes || 60,
      actualStartTime: bookingRow.scheduled_start_time,
      startTime: bookingRow.scheduled_start_time,
      endTime: bookingRow.scheduled_end_time,
      durationMinutes: bookingRow.duration_minutes || 60,
      mode: bookingRow.mode || 'FIXED',
      scheduledStartTime: bookingRow.scheduled_start_time,
      scheduledEndTime: bookingRow.scheduled_end_time,
      finalEndTime: bookingRow.scheduled_end_time,
      totalPlayedSeconds: 0,
      totalPauseSeconds: 0,
      status: 'CANCELLED',
      completedAt: bookingRow.updated_at || bookingRow.created_at,
      extensions: [],
      playerChanges: [],
      pauseIntervals: [],
    };
  }

  throw new Error(`History record ${id} not found.`);
}

export function getRecentActivityFromDb(limit: number = 5): RecentActivityItem[] {
  const db = getDatabase();
  const maxLimit = Math.max(1, Math.min(20, limit));

  const rows = db.prepare(`
    SELECT 
      s.id,
      s.customer_name,
      s.planned_duration_minutes,
      s.duration_minutes,
      COALESCE(s.final_end_time, s.completed_at, s.end_time, s.updated_at) as completed_at,
      st.name as station_name
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.status = 'completed'
    ORDER BY COALESCE(s.final_end_time, s.completed_at, s.end_time, s.updated_at) DESC
    LIMIT ?
  `).all(maxLimit) as any[];

  return rows.map(r => {
    let timeFormatted = '';
    try {
      const d = new Date(r.completed_at);
      const hours = d.getHours();
      const mins = String(d.getMinutes()).padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      const h12 = hours % 12 || 12;
      timeFormatted = `${h12}:${mins} ${ampm}`;
    } catch {
      timeFormatted = r.completed_at;
    }

    return {
      id: r.id,
      completedAt: r.completed_at,
      timeFormatted,
      customerName: r.customer_name,
      stationName: r.station_name,
      durationMinutes: r.planned_duration_minutes || r.duration_minutes || 60,
    };
  });
}


// ====================================================
// CONFLICT DETECTION & RESOLUTION
// ====================================================

export function getAllConflictsFromDb(): BookingConflictRecord[] {
  const db = getDatabase();
  const conflicts: BookingConflictRecord[] = [];

  const formatTimeStr = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  };

  // 1. Fetch upcoming scheduled & ready bookings
  const bookings = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.status IN ('SCHEDULED', 'READY')
    ORDER BY b.scheduled_start_time ASC
  `).all() as any[];

  // 2. Fetch active and paused sessions
  const sessions = db.prepare(`
    SELECT s.*, st.name as station_name, st.label as station_label
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.status IN ('active', 'paused')
    ORDER BY s.created_at ASC
  `).all() as any[];

  const getStationLabel = (sId: string) => {
    const st = db.prepare('SELECT label FROM stations WHERE id = ?').get(sId) as any;
    return st ? st.label : sId;
  };

  // A) Check BOOKING vs BOOKING conflicts
  for (let i = 0; i < bookings.length; i++) {
    for (let j = i + 1; j < bookings.length; j++) {
      const bA = bookings[i];
      const bB = bookings[j];
      if (bA.station_id === bB.station_id) {
        const startA = new Date(bA.scheduled_start_time).getTime();
        const endA = new Date(bA.scheduled_end_time).getTime();
        const startB = new Date(bB.scheduled_start_time).getTime();
        const endB = new Date(bB.scheduled_end_time).getTime();

        if (startA < endB && startB < endA) {
          const overlapMinutes = Math.floor((Math.min(endA, endB) - Math.max(startA, startB)) / 60000);
          if (overlapMinutes > 0) {
            conflicts.push({
              id: `cfl_b_${bA.id}_${bB.id}`,
              stationId: bA.station_id,
              stationName: bA.station_name,
              stationLabel: bA.station_label || getStationLabel(bA.station_id),
              conflictType: 'BOOKING_VS_BOOKING',
              entityA: {
                id: bA.id,
                type: 'BOOKING',
                name: bA.customer_name,
                phone: bA.customer_phone || undefined,
                stationId: bA.station_id,
                stationName: bA.station_name,
                timeRange: `${formatTimeStr(bA.scheduled_start_time)} → ${formatTimeStr(bA.scheduled_end_time)}`,
                startTime: bA.scheduled_start_time,
                endTime: bA.scheduled_end_time,
                playerCount: bA.player_count,
                status: bA.status,
              },
              entityB: {
                id: bB.id,
                type: 'BOOKING',
                name: bB.customer_name,
                phone: bB.customer_phone || undefined,
                stationId: bB.station_id,
                stationName: bB.station_name,
                timeRange: `${formatTimeStr(bB.scheduled_start_time)} → ${formatTimeStr(bB.scheduled_end_time)}`,
                startTime: bB.scheduled_start_time,
                endTime: bB.scheduled_end_time,
                playerCount: bB.player_count,
                status: bB.status,
              },
              overlapMinutes,
              warning: `${overlapMinutes} MIN OVERLAP on ${bA.station_name}: ${bA.customer_name} (${formatTimeStr(bA.scheduled_start_time)}–${formatTimeStr(bA.scheduled_end_time)}) overlaps with ${bB.customer_name} (${formatTimeStr(bB.scheduled_start_time)}–${formatTimeStr(bB.scheduled_end_time)}).`,
              createdAt: new Date().toISOString()
            });
          }
        }
      }
    }
  }

  // B) Check ACTIVE SESSION vs UPCOMING BOOKING conflicts
  for (const s of sessions) {
    const sStart = new Date(s.actual_start_time || s.start_time).getTime();
    const sEnd = new Date(s.current_end_time || s.end_time).getTime();

    for (const b of bookings) {
      if (s.station_id === b.station_id && s.booking_id !== b.id) {
        const bStart = new Date(b.scheduled_start_time).getTime();
        const bEnd = new Date(b.scheduled_end_time).getTime();

        if (sStart < bEnd && bStart < sEnd) {
          const overlapMinutes = Math.floor((Math.min(sEnd, bEnd) - Math.max(sStart, bStart)) / 60000);
          if (overlapMinutes > 0) {
            conflicts.push({
              id: `cfl_s_${s.id}_${b.id}`,
              stationId: s.station_id,
              stationName: s.station_name,
              stationLabel: s.station_label || getStationLabel(s.station_id),
              conflictType: 'SESSION_VS_BOOKING',
              entityA: {
                id: s.id,
                type: 'SESSION',
                name: s.customer_name,
                phone: s.customer_phone || undefined,
                stationId: s.station_id,
                stationName: s.station_name,
                timeRange: `${formatTimeStr(s.actual_start_time || s.start_time)} → ${formatTimeStr(s.current_end_time || s.end_time)}`,
                startTime: s.actual_start_time || s.start_time,
                endTime: s.current_end_time || s.end_time,
                playerCount: s.player_count,
                status: s.status,
              },
              entityB: {
                id: b.id,
                type: 'BOOKING',
                name: b.customer_name,
                phone: b.customer_phone || undefined,
                stationId: b.station_id,
                stationName: b.station_name,
                timeRange: `${formatTimeStr(b.scheduled_start_time)} → ${formatTimeStr(b.scheduled_end_time)}`,
                startTime: b.scheduled_start_time,
                endTime: b.scheduled_end_time,
                playerCount: b.player_count,
                status: b.status,
              },
              overlapMinutes,
              warning: `${overlapMinutes} MIN OVERLAP on ${s.station_name}: Running session for ${s.customer_name} ends at ${formatTimeStr(s.current_end_time || s.end_time)}, overlapping upcoming reservation for ${b.customer_name} at ${formatTimeStr(b.scheduled_start_time)}.`,
              createdAt: new Date().toISOString()
            });
          }
        }
      }
    }
  }

  // C) Check LATE START vs UPCOMING BOOKING conflicts
  const nowMs = Date.now();
  for (const b of bookings) {
    const bStart = new Date(b.scheduled_start_time).getTime();
    if (nowMs > bStart + 10 * 60000) {
      const nextBooking = bookings.find(
        other => other.station_id === b.station_id && other.id !== b.id && new Date(other.scheduled_start_time).getTime() > bStart
      );
      if (nextBooking) {
        const nextStart = new Date(nextBooking.scheduled_start_time).getTime();
        const projectedEnd = nowMs + b.duration_minutes * 60000;
        if (projectedEnd > nextStart) {
          const overlapMinutes = Math.floor((projectedEnd - nextStart) / 60000);
          const exists = conflicts.some(c => c.entityA.id === b.id && c.entityB.id === nextBooking.id);
          if (!exists && overlapMinutes > 0) {
            conflicts.push({
              id: `cfl_late_${b.id}_${nextBooking.id}`,
              stationId: b.station_id,
              stationName: b.station_name,
              stationLabel: b.station_label || getStationLabel(b.station_id),
              conflictType: 'LATE_START_VS_BOOKING',
              entityA: {
                id: b.id,
                type: 'BOOKING',
                name: b.customer_name,
                phone: b.customer_phone || undefined,
                stationId: b.station_id,
                stationName: b.station_name,
                timeRange: `${formatTimeStr(b.scheduled_start_time)} → ${formatTimeStr(b.scheduled_end_time)}`,
                startTime: b.scheduled_start_time,
                endTime: b.scheduled_end_time,
                playerCount: b.player_count,
                status: b.status,
                isLate: true
              },
              entityB: {
                id: nextBooking.id,
                type: 'BOOKING',
                name: nextBooking.customer_name,
                phone: nextBooking.customer_phone || undefined,
                stationId: nextBooking.station_id,
                stationName: nextBooking.station_name,
                timeRange: `${formatTimeStr(nextBooking.scheduled_start_time)} → ${formatTimeStr(nextBooking.scheduled_end_time)}`,
                startTime: nextBooking.scheduled_start_time,
                endTime: nextBooking.scheduled_end_time,
                playerCount: nextBooking.player_count,
                status: nextBooking.status
              },
              overlapMinutes,
              warning: `LATE ARRIVAL CONFLICT on ${b.station_name}: ${b.customer_name} arrived late. Running full ${b.duration_minutes} min would overlap next booking for ${nextBooking.customer_name} at ${formatTimeStr(nextBooking.scheduled_start_time)} by ${overlapMinutes} min.`,
              createdAt: new Date().toISOString()
            });
          }
        }
      }
    }
  }

  return conflicts;
}


export function transferBookingInDb(
  bookingId: string, 
  dto: { targetStationId: string; overrideConflict?: boolean }
): BookingRecord {
  const db = getDatabase();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as any;
  if (!booking) throw new Error(`Booking ${bookingId} not found.`);
  if (booking.status !== 'SCHEDULED' && booking.status !== 'READY') {
    throw new Error(`Cannot transfer booking with status ${booking.status}.`);
  }

  const targetStation = db.prepare(`
    SELECT s.*, t.platform, t.title as setup_title, t.allowed_player_counts
    FROM stations s 
    JOIN setup_types t ON s.setup_type_id = t.id 
    WHERE s.id = ?
  `).get(dto.targetStationId) as any;
  if (!targetStation) throw new Error(`Target station ${dto.targetStationId} not found.`);

  // Capacity check
  const allowedCounts = JSON.parse(targetStation.allowed_player_counts || '[1]');
  if (!allowedCounts.includes(booking.player_count) && booking.player_count > Math.max(...allowedCounts)) {
    throw new Error(`Target setup ${targetStation.name} cannot accommodate ${booking.player_count} players (Max: ${Math.max(...allowedCounts)}).`);
  }

  // Conflict check
  if (!dto.overrideConflict) {
    const availability = checkStationAvailability(dto.targetStationId, booking.scheduled_start_time, booking.duration_minutes, bookingId);
    if (!availability.available) {
      throw new Error(availability.conflictReason || `Target setup ${targetStation.name} is not available for that time slot.`);
    }
  }

  const nowIso = new Date().toISOString();
  db.prepare(`
    UPDATE bookings
    SET station_id = ?, setup_type_id = ?, setup_title = ?, platform = ?, updated_at = ?
    WHERE id = ?
  `).run(
    dto.targetStationId,
    targetStation.setup_type_id,
    targetStation.setup_title,
    targetStation.platform,
    nowIso,
    bookingId
  );

  const updated = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  `).get(bookingId) as any;

  return mapBookingRecord(updated);
}

export function rescheduleBookingInDb(
  bookingId: string, 
  dto: { scheduledStartTime: string; durationMinutes?: number; stationId?: string; overrideConflict?: boolean }
): BookingRecord {
  const db = getDatabase();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as any;
  if (!booking) throw new Error(`Booking ${bookingId} not found.`);
  if (booking.status !== 'SCHEDULED' && booking.status !== 'READY') {
    throw new Error(`Cannot reschedule booking with status ${booking.status}.`);
  }

  const targetStationId = dto.stationId || booking.station_id;
  const durationMinutes = dto.durationMinutes || booking.duration_minutes;
  const startTime = new Date(dto.scheduledStartTime);
  const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
  const nowIso = new Date().toISOString();

  const validation = validateBookingOperatingHours(dto.scheduledStartTime, durationMinutes);
  if (!validation.valid) {
    throw new Error(validation.error || 'Rescheduled booking exceeds operating hours or crosses midnight.');
  }
  if (durationMinutes < 60 || durationMinutes > 300 || durationMinutes % 30 !== 0) {
    throw new Error('Booking duration must be between 1 hour and 5 hours in 30-minute increments (60 to 300 minutes).');
  }

  const station = db.prepare('SELECT s.*, t.platform, t.title as setup_title FROM stations s JOIN setup_types t ON s.setup_type_id = t.id WHERE s.id = ?').get(targetStationId) as any;
  if (!station) throw new Error(`Station ${targetStationId} not found.`);

  if (!dto.overrideConflict) {
    const availability = checkStationAvailability(targetStationId, startTime.toISOString(), durationMinutes, bookingId);
    if (!availability.available) {
      throw new Error(availability.conflictReason || `Station ${station.name} is not available for that time slot.`);
    }
  }

  const scheduledDate = dto.scheduledStartTime.split('T')[0];

  db.prepare(`
    UPDATE bookings
    SET station_id = ?, setup_type_id = ?, setup_title = ?, platform = ?,
        scheduled_date = ?, scheduled_start_time = ?, scheduled_end_time = ?,
        duration_minutes = ?, updated_at = ?
    WHERE id = ?
  `).run(
    targetStationId,
    station.setup_type_id,
    station.setup_title,
    station.platform,
    scheduledDate,
    startTime.toISOString(),
    endTime.toISOString(),
    durationMinutes,
    nowIso,
    bookingId
  );

  const updatedRow = db.prepare(`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  `).get(bookingId) as any;

  return mapBookingRecord(updatedRow);
}
