const fs = require('fs');
const path = require('path');

const dbIndexPath = path.resolve(__dirname, '../database/src/index.ts');
let code = fs.readFileSync(dbIndexPath, 'utf8');

// 1. In buildSessionObject, ensure mode is dynamic and currentEndTime empty for OPEN_TIMER
code = code.replace(
  /mode:\s*'FIXED',/g,
  "mode: (row.mode === 'OPEN_TIMER' ? 'OPEN_TIMER' : 'FIXED'),"
);

// 2. In startSessionInDb, support OPEN_TIMER mode and 10 durations
const oldStartSessionRegex = /const durationMinutes = Number\(dto\.plannedDurationMinutes \|\| 60\);[\s\S]+?insert\.run\([\s\S]+?updateStation\.run\(dto\.stationId\);/;

const newStartSessionCode = `const isOpenTimer = dto.mode === 'OPEN_TIMER';
  const mode = isOpenTimer ? 'OPEN_TIMER' : 'FIXED';
  const durationMinutes = isOpenTimer ? 0 : Number(dto.plannedDurationMinutes || 60);
  if (!isOpenTimer && ![30, 60, 90, 120, 150, 180, 210, 240, 270, 300].includes(durationMinutes)) {
    throw new Error('Initial session duration must be between 30 Min and 5 Hours in 30-min increments.');
  }

  const customerName = (dto.customerName && dto.customerName.trim().length > 0) ? dto.customerName.trim() : 'Customer';
  const now = new Date();
  const actualStartTimeIso = now.toISOString();
  const currentEndTimeIso = isOpenTimer ? '' : new Date(now.getTime() + durationMinutes * 60000).toISOString();
  const sessionId = \`ses_\${Date.now()}_\${Math.random().toString(36).substring(2, 7)}\`;

  const insert = db.prepare(\`
    INSERT INTO sessions (
      id, station_id, setup_type_id, setup_title, platform, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, duration_minutes, actual_start_time, current_end_time,
      is_paused, total_pause_seconds, status, customer_name, customer_phone,
      booking_id, group_id, tier, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      0, 0, 'active', ?, ?,
      ?, ?, ?, ?, ?
    )
  \`);

  const updateStation = db.prepare("UPDATE stations SET status = 'active' WHERE id = ?");

  const txn = db.transaction(() => {
    insert.run(
      sessionId,
      dto.stationId,
      dto.setupTypeId,
      setupType.title,
      setupType.platform,
      dto.playerCount,
      dto.playerCount,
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
      actualStartTimeIso,
      actualStartTimeIso
    );
    updateStation.run(dto.stationId);`;

if (oldStartSessionRegex.test(code)) {
  code = code.replace(oldStartSessionRegex, newStartSessionCode);
  console.log('startSessionInDb updated');
} else {
  console.warn('oldStartSessionRegex not matched');
}

// 3. In resumeSessionInDb, handle open timer without setting end time
code = code.replace(
  /\/\/ Push the current_end_time by the exact pauseSeconds so the customer gets full active play time[\s\S]+?const newTotalPause = \(session\.total_pause_seconds \|\| 0\) \+ pauseSeconds;/,
  `const isOpenTimer = session.mode === 'OPEN_TIMER';
  let newEndTimeIso = null;
  if (!isOpenTimer && (session.current_end_time || session.end_time)) {
    const currentEndMs = new Date(session.current_end_time || session.end_time).getTime();
    newEndTimeIso = new Date(currentEndMs + pauseSeconds * 1000).toISOString();
  }
  const newTotalPause = (session.total_pause_seconds || 0) + pauseSeconds;`
);

// 4. In extendSessionInDb, block open timer extension
code = code.replace(
  /if \(session\.status !== 'active' && session\.status !== 'paused'\) \{/,
  `if (session.mode === 'OPEN_TIMER') {
    throw new Error('Cannot extend an Open Timer session.');
  }
  if (session.status !== 'active' && session.status !== 'paused') {`
);

// 5. In getAllBookingsFromDb, default to ONLY SCHEDULED, READY, ACTIVE
code = code.replace(
  /if \(statusFilter && statusFilter\.trim\(\)\.length > 0 && statusFilter !== 'ALL'\) \{\s*query \+= ' WHERE b\.status = \?';\s*params\.push\(statusFilter\.toUpperCase\(\)\);\s*\}\s*query \+= ' ORDER BY b\.scheduled_start_time DESC';/g,
  `if (statusFilter && statusFilter.trim().length > 0 && statusFilter !== 'ALL') {
    query += ' WHERE b.status = ?';
    params.push(statusFilter.toUpperCase());
  } else {
    // Advance Bookings: NEVER return CANCELLED or COMPLETED
    query += " WHERE b.status IN ('SCHEDULED', 'READY', 'ACTIVE')";
  }
  query += ' ORDER BY b.scheduled_start_time ASC';`
);

// 6. Add transferBookingInDb if not present
if (!code.includes('export function transferBookingInDb')) {
  const transferFunction = `
export function transferBookingInDb(
  bookingId: string, 
  dto: { targetStationId: string; overrideConflict?: boolean }
): BookingRecord {
  const db = getDatabase();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as any;
  if (!booking) throw new Error(\`Booking \${bookingId} not found.\`);
  if (booking.status !== 'SCHEDULED' && booking.status !== 'READY') {
    throw new Error(\`Cannot transfer booking with status \${booking.status}.\`);
  }

  const targetStation = db.prepare(\`
    SELECT s.*, t.platform, t.title as setup_title, t.allowed_player_counts
    FROM stations s 
    JOIN setup_types t ON s.setup_type_id = t.id 
    WHERE s.id = ?
  \`).get(dto.targetStationId) as any;
  if (!targetStation) throw new Error(\`Target station \${dto.targetStationId} not found.\`);

  // Capacity check
  const allowedCounts = JSON.parse(targetStation.allowed_player_counts || '[1]');
  if (!allowedCounts.includes(booking.player_count) && booking.player_count > Math.max(...allowedCounts)) {
    throw new Error(\`Target setup \${targetStation.name} cannot accommodate \${booking.player_count} players (Max: \${Math.max(...allowedCounts)}).\`);
  }

  // Conflict check
  if (!dto.overrideConflict) {
    const availability = checkStationAvailability(dto.targetStationId, booking.scheduled_start_time, booking.duration_minutes, bookingId);
    if (!availability.available) {
      throw new Error(availability.conflictReason || \`Target setup \${targetStation.name} is not available for that time slot.\`);
    }
  }

  const nowIso = new Date().toISOString();
  db.prepare(\`
    UPDATE bookings
    SET station_id = ?, setup_type_id = ?, setup_title = ?, platform = ?, updated_at = ?
    WHERE id = ?
  \`).run(
    dto.targetStationId,
    targetStation.setup_type_id,
    targetStation.setup_title,
    targetStation.platform,
    nowIso,
    bookingId
  );

  const updated = db.prepare(\`
    SELECT b.*, st.name as station_name, st.label as station_label
    FROM bookings b
    JOIN stations st ON b.station_id = st.id
    WHERE b.id = ?
  \`).get(bookingId) as any;

  return mapBookingRecord(updated);
}
`;
  code = code.replace(
    'export function rescheduleBookingInDb(',
    transferFunction + '\nexport function rescheduleBookingInDb('
  );
  console.log('transferBookingInDb added');
}

// 7. Redesign getHistoryFromDb and getHistorySummaryFromDb to include cancelled bookings & sessions, grouping into HistoryGroupItem, 10 per page
const oldHistoryBlockRegex = /\/\/ HISTORY \(OPERATIONAL AUDIT\)[\s\S]+?export function getHistoryDetailFromDb/;

const newHistoryBlock = `// HISTORY (OPERATIONAL AUDIT)
// ====================================================

export function getHistoryFromDb(params: HistoryFilterParams = {}): PaginatedHistoryResponse {
  const db = getDatabase();

  // 1. Fetch completed and cancelled sessions
  const sessionRows = db.prepare(\`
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
  \`).all() as any[];

  // 2. Fetch cancelled standalone bookings (not linked to a completed session)
  const cancelledBookingRows = db.prepare(\`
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
  \`).all() as any[];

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

  // Date range filter
  const range = params.dateRange || 'today';
  const now = new Date();
  const getLocalDateStr = (d) => {
    const pad = (n) => String(n).padStart(2, '0');
    return \`\${d.getFullYear()}-\${pad(d.getMonth() + 1)}-\${pad(d.getDate())}\`;
  };
  const todayStr = getLocalDateStr(now);

  if (range === 'today') {
    filtered = filtered.filter(r => {
      const recDate = getLocalDateStr(new Date(r.completedAt));
      return recDate === todayStr;
    });
  } else if (range === 'yesterday') {
    const yest = new Date(now.getTime() - 86400000);
    const yestStr = getLocalDateStr(yest);
    filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) === yestStr);
  } else if (range === 'last7days') {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);
    filtered = filtered.filter(r => new Date(r.completedAt) >= sevenDaysAgo);
  } else if (range === 'thismonth') {
    const ym = todayStr.substring(0, 7);
    filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)).startsWith(ym));
  } else if (range === 'custom') {
    if (params.startDate) {
      filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) >= params.startDate);
    }
    if (params.endDate) {
      filtered = filtered.filter(r => getLocalDateStr(new Date(r.completedAt)) <= params.endDate);
    }
  }

  // Sort latest first
  filtered.sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

  // Group records into HistoryGroupItem
  const groupMap = new Map();
  for (const r of filtered) {
    const key = r.groupId ? \`grp_\${r.groupId}\` : \`single_\${r.id}\`;
    if (!groupMap.has(key)) {
      const d = new Date(r.completedAt);
      const dateFormatted = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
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

export function getHistoryDetailFromDb`;

code = code.replace(oldHistoryBlockRegex, newHistoryBlock);

fs.writeFileSync(dbIndexPath, code, 'utf8');
console.log('database/src/index.ts successfully patched with all logic');
