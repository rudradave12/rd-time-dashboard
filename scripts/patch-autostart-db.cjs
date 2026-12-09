const fs = require('fs');
let code = fs.readFileSync('database/src/index.ts', 'utf8');

// 1. Migrations in initDatabase
if (!code.includes("sCols.includes('start_method')")) {
  code = code.replace(
    "if (!sCols.includes('group_id')) dbInstance.prepare(\"ALTER TABLE sessions ADD COLUMN group_id TEXT\").run();",
    "if (!sCols.includes('group_id')) dbInstance.prepare(\"ALTER TABLE sessions ADD COLUMN group_id TEXT\").run();\n    if (!sCols.includes('start_method')) dbInstance.prepare(\"ALTER TABLE sessions ADD COLUMN start_method TEXT DEFAULT 'MANUAL'\").run();"
  );
}
if (!code.includes("bCols.includes('start_method')")) {
  code = code.replace(
    "if (!bCols.includes('scheduled_date')) dbInstance.prepare(\"ALTER TABLE bookings ADD COLUMN scheduled_date TEXT\").run();",
    "if (!bCols.includes('scheduled_date')) dbInstance.prepare(\"ALTER TABLE bookings ADD COLUMN scheduled_date TEXT\").run();\n    if (!bCols.includes('start_method')) dbInstance.prepare(\"ALTER TABLE bookings ADD COLUMN start_method TEXT DEFAULT 'MANUAL'\").run();\n    if (!bCols.includes('actual_start_time')) dbInstance.prepare(\"ALTER TABLE bookings ADD COLUMN actual_start_time TEXT\").run();"
  );
}

// 2. buildSessionObject map startMethod
if (!code.includes("startMethod: (row.start_method as any) || 'MANUAL'")) {
  code = code.replace(
    "status: row.status as any,",
    "status: row.status as any,\n    startMethod: (row.start_method as any) || 'MANUAL',"
  );
}

// 3. createSessionInDb insert start_method
if (!code.includes("booking_id, group_id, tier, start_method, created_at, updated_at")) {
  code = code.replace(
    "booking_id, group_id, tier, created_at, updated_at\n    ) VALUES (\n      ?, ?, ?, ?, ?, ?, ?,\n      ?, ?, ?, ?, ?, ?, ?,\n      0, 0, 'active', ?, ?,\n      ?, ?, ?, ?, ?",
    "booking_id, group_id, tier, start_method, created_at, updated_at\n    ) VALUES (\n      ?, ?, ?, ?, ?, ?, ?,\n      ?, ?, ?, ?, ?, ?, ?,\n      0, 0, 'active', ?, ?,\n      ?, ?, ?, 'MANUAL', ?, ?"
  );
}

// 4. mapBookingRecord map actualStartTime & startMethod
if (!code.includes("startMethod: (r.start_method as any) || 'MANUAL'")) {
  code = code.replace(
    "durationMinutes: r.duration_minutes,",
    "durationMinutes: r.duration_minutes,\n    actualStartTime: r.actual_start_time || null,\n    startMethod: (r.start_method as any) || 'MANUAL',"
  );
}

// 5. startScheduledBookingInDb options & insert
if (!code.includes("options: { overrideConflict?: boolean; adjustedDurationMinutes?: number; startMethod?: 'MANUAL' | 'AUTO' } = {}")) {
  code = code.replace(
    "options: { overrideConflict?: boolean; adjustedDurationMinutes?: number } = {}",
    "options: { overrideConflict?: boolean; adjustedDurationMinutes?: number; startMethod?: 'MANUAL' | 'AUTO' } = {}"
  );
}

if (!code.includes("const startMethod = options.startMethod || 'MANUAL';")) {
  code = code.replace(
    "const currentEndTimeIso = new Date(now.getTime() + durationMinutes * 60000).toISOString();",
    "const currentEndTimeIso = new Date(now.getTime() + durationMinutes * 60000).toISOString();\n  const startMethod = options.startMethod || 'MANUAL';"
  );
}

if (!code.includes("booking_id, group_id, tier, start_method, created_at, updated_at\n    ) VALUES (\n      ?, ?, ?, ?, ?, ?, ?,\n      'FIXED', ?, ?, ?, ?, ?, ?,\n      0, 0, 'active', ?, ?,\n      ?, ?, ?, startMethod, ?, ?")) {
  code = code.replace(
    "booking_id, group_id, tier, created_at, updated_at\n    ) VALUES (\n      ?, ?, ?, ?, ?, ?, ?,\n      'FIXED', ?, ?, ?, ?, ?, ?,\n      0, 0, 'active', ?, ?,\n      ?, ?, ?, ?, ?",
    "booking_id, group_id, tier, start_method, created_at, updated_at\n    ) VALUES (\n      ?, ?, ?, ?, ?, ?, ?,\n      'FIXED', ?, ?, ?, ?, ?, ?,\n      0, 0, 'active', ?, ?,\n      ?, ?, ?, startMethod, ?, ?"
  );
}

if (!code.includes("actual_start_time = ?, start_method = ?")) {
  code = code.replace(
    "const updateBooking = db.prepare(\"UPDATE bookings SET status = 'ACTIVE', session_id = ?, updated_at = ? WHERE id = ?\");",
    "const updateBooking = db.prepare(\"UPDATE bookings SET status = 'ACTIVE', session_id = ?, actual_start_time = ?, start_method = ?, updated_at = ? WHERE id = ?\");"
  );
  code = code.replace(
    "updateBooking.run(sessionId, actualStartTimeIso, bookingId);",
    "updateBooking.run(sessionId, actualStartTimeIso, startMethod, actualStartTimeIso, bookingId);"
  );
}

// 6. Add checkAndAutoStartDueBookingsInDb
if (!code.includes("export function checkAndAutoStartDueBookingsInDb")) {
  const autoStartFunc = `
export function checkAndAutoStartDueBookingsInDb(now: Date = new Date()): { session: GameSession; booking: BookingRecord }[] {
  const db = getDatabase();
  const nowMs = now.getTime();

  const rows = db.prepare(\`
    SELECT b.*, st.name as station_name, st.status as station_status
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.status IN ('SCHEDULED', 'READY')
  \`).all() as any[];

  const started: { session: GameSession; booking: BookingRecord }[] = [];

  for (const b of rows) {
    const scheduledMs = new Date(b.scheduled_start_time).getTime();
    if (nowMs >= scheduledMs + 6 * 60 * 1000) {
      if (b.station_status === 'available') {
        try {
          const res = startScheduledBookingInDb(b.id, {
            overrideConflict: false,
            startMethod: 'AUTO',
          });
          started.push(res);
          console.log(\`[AutoStart] Booking \${b.id} (\${b.customer_name} on \${b.station_name}) auto-started after 6-minute window.\`);
        } catch (err) {
          console.warn(\`[AutoStart] Cannot auto-start booking \${b.id}:\`, err?.message || err);
        }
      }
    }
  }

  return started;
}
`;
  code = code.replace(
    "export function getUpcomingBookingsFromDb(): BookingRecord[] {",
    autoStartFunc + "\nexport function getUpcomingBookingsFromDb(): BookingRecord[] {"
  );
}

// 7. Map startMethod in getHistoryFromDb and getHistoryDetailFromDb
if (!code.includes("startMethod: (r.start_method as any) || 'MANUAL',")) {
  code = code.replace(
    "status: r.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',",
    "status: r.status === 'cancelled' ? 'CANCELLED' : 'COMPLETED',\n      startMethod: (r.start_method as any) || 'MANUAL',\n      scheduledStartTime: r.booking_id ? r.start_time : undefined,"
  );
}
if (!code.includes("startMethod: (b.start_method as any) || 'MANUAL',\n      completedAt: b.updated_at")) {
  code = code.replace(
    "status: 'CANCELLED',\n      completedAt: b.updated_at || b.created_at,",
    "status: 'CANCELLED',\n      startMethod: (b.start_method as any) || 'MANUAL',\n      completedAt: b.updated_at || b.created_at,"
  );
}
if (!code.includes("startMethod: (sessionRow.start_method as any) || 'MANUAL',\n      scheduledStartTime: sessionRow.booking_id")) {
  code = code.replace(
    "customerPhone: sessionRow.customer_phone || null,",
    "customerPhone: sessionRow.customer_phone || null,\n      startMethod: (sessionRow.start_method as any) || 'MANUAL',\n      scheduledStartTime: sessionRow.booking_id ? sessionRow.start_time : undefined,"
  );
}

fs.writeFileSync('database/src/index.ts', code, 'utf8');
console.log('Successfully patched database/src/index.ts');
