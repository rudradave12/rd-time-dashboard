-- RD Dashboard Web App Schema — Phase 4 (Bookings, Queue, Timeline)

CREATE TABLE IF NOT EXISTS system_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS setup_types (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    platform TEXT NOT NULL,
    display_size TEXT NOT NULL,
    allowed_player_counts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pricing_rules (
    id TEXT PRIMARY KEY,
    setup_type_id TEXT NOT NULL,
    player_count INTEGER NOT NULL,
    hourly_rate REAL NOT NULL,
    FOREIGN KEY(setup_type_id) REFERENCES setup_types(id)
);

CREATE TABLE IF NOT EXISTS stations (
    id TEXT PRIMARY KEY,
    setup_type_id TEXT NOT NULL,
    name TEXT NOT NULL,
    label TEXT NOT NULL,
    type TEXT NOT NULL,
    category TEXT NOT NULL,
    tier TEXT, -- 'REG' or 'PRO' for computers
    status TEXT NOT NULL DEFAULT 'available', -- 'available', 'active', 'maintenance'
    hourly_rate REAL NOT NULL DEFAULT 100.0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(setup_type_id) REFERENCES setup_types(id)
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    setup_type_id TEXT NOT NULL,
    setup_title TEXT NOT NULL,
    platform TEXT NOT NULL,
    tier TEXT,
    player_count INTEGER NOT NULL,
    mode TEXT NOT NULL DEFAULT 'FIXED', -- 'FIXED' or 'OPEN_TIMER'
    start_time TEXT NOT NULL, -- ISO 8601
    end_time TEXT,            -- ISO 8601, null for OPEN_TIMER until completed
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    base_price REAL NOT NULL DEFAULT 0.0,
    extension_amount REAL NOT NULL DEFAULT 0.0,
    final_price REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'active', -- 'active', 'completed', 'cancelled'
    customer_name TEXT NOT NULL DEFAULT 'Customer',
    customer_phone TEXT,
    booking_id TEXT,
    group_id TEXT,
    planned_duration_minutes INTEGER DEFAULT 60,
    actual_start_time TEXT,
    current_end_time TEXT,
    final_end_time TEXT,
    completed_at TEXT,
    is_paused INTEGER DEFAULT 0,
    current_pause_start TEXT,
    total_pause_seconds INTEGER DEFAULT 0,
    initial_player_count INTEGER DEFAULT 1,
    start_method TEXT DEFAULT 'MANUAL',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY(station_id) REFERENCES stations(id)
);

CREATE TABLE IF NOT EXISTS session_extensions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    added_minutes INTEGER NOT NULL,
    added_amount REAL NOT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY(session_id) REFERENCES sessions(id)
);

-- Phase 4 Bookings Table
CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    station_id TEXT NOT NULL,
    setup_type_id TEXT NOT NULL,
    setup_title TEXT NOT NULL,
    platform TEXT NOT NULL,
    player_count INTEGER NOT NULL,
    customer_name TEXT NOT NULL DEFAULT 'Customer',
    customer_phone TEXT,
    mode TEXT NOT NULL DEFAULT 'FIXED', -- 'FIXED' or 'OPEN_TIMER'
    scheduled_start_time TEXT NOT NULL, -- ISO 8601
    scheduled_end_time TEXT,            -- ISO 8601, null for OPEN_TIMER
    duration_minutes INTEGER NOT NULL DEFAULT 60,
    price REAL NOT NULL DEFAULT 0.0,
    hourly_rate_snapshot REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED', -- 'SCHEDULED', 'READY', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'NO_SHOW'
    session_id TEXT,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY(station_id) REFERENCES stations(id),
    FOREIGN KEY(session_id) REFERENCES sessions(id)
);

INSERT OR IGNORE INTO system_metadata (key, value) VALUES ('initialized_at', CURRENT_TIMESTAMP);
INSERT OR IGNORE INTO system_metadata (key, value) VALUES ('app_version', '0.3.0');
INSERT OR IGNORE INTO system_metadata (key, value) VALUES ('system_name', 'RD Game Zone Dashboard');

-- Phase 4.5 Display Profiles Table
CREATE TABLE IF NOT EXISTS display_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    selected_station_ids TEXT NOT NULL,
    show_upcoming INTEGER NOT NULL DEFAULT 1,
    layout_mode TEXT NOT NULL DEFAULT 'board',
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

INSERT OR IGNORE INTO display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
VALUES ('default', 'Main Reception Display', '[]', 1, 'board');

-- Optional remote mirrors use an outbox.  SQLite remains the operational
-- source of truth, so a temporary loss of internet can never block a booking
-- or create a conflicting second database.
CREATE TABLE IF NOT EXISTS sync_outbox (
    id TEXT PRIMARY KEY,
    destination TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING, FAILED, SYNCED
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL,
    next_attempt_at TEXT NOT NULL,
    synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_ready
ON sync_outbox(destination, status, next_attempt_at);
