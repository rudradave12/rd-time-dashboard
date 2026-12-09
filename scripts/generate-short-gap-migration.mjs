import fs from 'node:fs';
import path from 'node:path';

const baseFile = path.resolve('supabase/migrations/20260922180000_rd_daily_token_system.sql');
const content = fs.readFileSync(baseFile, 'utf8');

// Find CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core
const startIdx = content.indexOf('CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core');
if (startIdx === -1) {
  throw new Error('Could not find rd_apply_mutation_core in ' + baseFile);
}

// Find the end of this function (ends with $function$; before -- 7. Updated rd_start_booking_locked_window)
const nextFnIdx = content.indexOf('-- 7. Updated rd_start_booking_locked_window', startIdx);
if (nextFnIdx === -1) {
  throw new Error('Could not find end of rd_apply_mutation_core');
}

let funcSql = content.slice(startIdx, nextFnIdx).trim();

// 1. Add v_is_short_gap boolean := false; to DECLARE block
const declareTarget = 'v_business_date date;';
if (!funcSql.includes(declareTarget)) {
  throw new Error('Could not find declareTarget');
}
funcSql = funcSql.replace(declareTarget, `${declareTarget}\n  v_is_short_gap boolean := false;`);

// 2. Replace strict duration check in create_session
const durationTarget = `    -- Strict duration rule: 60-300 minutes, 30m increments (no 30m session, no >5h)
    IF v_mode = 'FIXED' and (v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0) THEN
      RAISE EXCEPTION 'Initial session duration must be between 60 minutes and 5 hours in 30-minute increments.';
    END IF;`;

const shortGapDurationLogic = `    v_start := v_now;
    v_is_short_gap := coalesce((p_payload->>'isShortGap')::boolean, false);

    -- Strict duration rule: 60-300 minutes, 30m increments, OR valid short gap justified by upcoming booking
    IF v_mode = 'FIXED' THEN
      IF (v_duration < 60 or mod(v_duration, 30) <> 0) THEN
        IF v_duration < 10 or v_duration > 300 THEN
          RAISE EXCEPTION 'Session duration must be at least 10 minutes and cannot exceed 5 hours.';
        END IF;

        -- Authoritative verification: Must have an upcoming confirmed booking on this station
        -- and the session must complete at least 5 minutes before that booking starts!
        SELECT * INTO v_other_booking FROM public.bookings
        WHERE station_id = v_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from nullif(p_payload->>'bookingId', '')
          and scheduled_start_time >= v_start
        ORDER BY scheduled_start_time asc LIMIT 1;

        IF not found THEN
          RAISE EXCEPTION 'Session duration (% minutes) below 60m is only permitted when justified by an upcoming confirmed booking.', v_duration;
        END IF;

        IF (v_start + make_interval(mins => v_duration) + interval '5 minutes') > v_other_booking.scheduled_start_time THEN
          RAISE EXCEPTION 'Short-gap session exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        END IF;

        v_is_short_gap := true;
      ELSIF v_duration > 300 THEN
        RAISE EXCEPTION 'Initial session duration cannot exceed 5 hours.';
      END IF;
    END IF;`;

if (!funcSql.includes(durationTarget)) {
  throw new Error('Could not find durationTarget in function SQL');
}
funcSql = funcSql.replace(durationTarget, shortGapDurationLogic);

// 3. Update full-interval conflict check in create_session to protect 5m buffer for short gaps
const conflictCheckTarget = `and scheduled_start_time < (v_end + interval '1 minute')`;
const conflictCheckReplacement = `and scheduled_start_time < (v_end + CASE WHEN v_is_short_gap THEN interval '5 minutes' ELSE interval '1 minute' END)`;

if (!funcSql.includes(conflictCheckTarget)) {
  throw new Error('Could not find conflictCheckTarget in function SQL');
}
funcSql = funcSql.replace(conflictCheckTarget, conflictCheckReplacement);

// Generate migration content
const migrationContent = `-- ==============================================================================
-- Migration: 20260922190000_rd_short_gap_booking.sql
-- TASK 4: Authoritative Smart Regular Short-Gap Booking
-- 
-- Key Rules:
-- 1. Regular short-gap sessions (<60m or non-30m step) require an upcoming confirmed booking.
-- 2. Strictly protects 5-minute preparation buffer before the incoming Advanced Booking.
-- 3. Minimum meaningful duration is 10 minutes; max is 300 minutes (5 hours).
-- 4. Revalidates available interval authoritatively inside rd_apply_mutation_core to prevent race conditions.
-- ==============================================================================

${funcSql}
`;

const targetFile = path.resolve('supabase/migrations/20260922190000_rd_short_gap_booking.sql');
fs.writeFileSync(targetFile, migrationContent, 'utf8');
console.log('Successfully wrote migration to ' + targetFile);
