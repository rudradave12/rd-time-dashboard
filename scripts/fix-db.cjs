const fs = require('fs');
const path = require('path');

const dbPath = path.resolve(__dirname, '../database/src/index.ts');
let code = fs.readFileSync(dbPath, 'utf8');

// Fix typing in getHistoryFromDb
code = code.replace(
  "const getLocalDateStr = (d) => {",
  "const getLocalDateStr = (d: Date): string => {"
);
code = code.replace(
  "const pad = (n) => String(n).padStart(2, '0');",
  "const pad = (n: number) => String(n).padStart(2, '0');"
);
code = code.replace(
  "filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) >= params.startDate);",
  "filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) >= params.startDate!);"
);
code = code.replace(
  "filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) <= params.endDate);",
  "filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) <= params.endDate!);"
);

// Replace from getHistoryDetailFromDb to getRecentActivityFromDb
const targetRegex = /export function getHistoryDetailFromDb[\s\S]+?export function getRecentActivityFromDb/;

const newDetailAndRecent = `export function getHistoryDetailFromDb(id: string): HistoryRecord {
  const db = getDatabase();

  const sessionRow = db.prepare(\`
    SELECT 
      s.*,
      st.name as station_name,
      st.label as station_label,
      st.category as station_category,
      COALESCE(s.tier, st.tier) as station_tier
    FROM sessions s
    JOIN stations st ON s.station_id = st.id
    WHERE s.id = ?
  \`).get(id) as any;

  if (sessionRow) {
    const extRows = db.prepare("SELECT * FROM session_extensions WHERE session_id = ? ORDER BY created_at ASC").all(id) as any[];
    const changeRows = db.prepare("SELECT * FROM session_player_changes WHERE session_id = ? ORDER BY timestamp ASC").all(id) as any[];
    const pauseRows = db.prepare("SELECT * FROM session_pause_intervals WHERE session_id = ? ORDER BY paused_at ASC").all(id) as any[];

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
    };
  }

  // Check cancelled booking
  const bookingRow = db.prepare(\`
    SELECT b.*, st.name as station_name, st.label as station_label, st.category as station_category, st.tier as station_tier
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  \`).get(id) as any;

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

  throw new Error(\`History record \${id} not found.\`);
}

export function getRecentActivityFromDb`;

code = code.replace(targetRegex, newDetailAndRecent);
fs.writeFileSync(dbPath, code, 'utf8');
console.log('Fixed TypeScript errors and duplicates in database/src/index.ts');
