-- RD Dashboard cloud operations
--
-- This migration intentionally follows the base schema instead of editing it.
-- It narrows browser table permissions and moves all operational writes behind
-- one authenticated, idempotent RPC.  The function works with Firebase
-- third-party tokens after Supabase Firebase Auth has been enabled.

begin;

-- ===========================================================================
-- Event and backup queue hardening
-- ===========================================================================

create table if not exists public.operational_events (
  id text primary key,
  mutation_id text,
  entity_type text not null,
  entity_id text not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  actor_uid text not null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists operational_events_entity_idx
  on public.operational_events(entity_type, entity_id, occurred_at desc);
create index if not exists operational_events_mutation_idx
  on public.operational_events(mutation_id);

alter table public.operational_events enable row level security;

create or replace function public.rd_queue_backup_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.backup_events (
    backup_event_id,
    entity_id,
    entity_type,
    event_type,
    event_at,
    event_payload,
    month,
    year
  ) values (
    'bkp_' || replace(gen_random_uuid()::text, '-', ''),
    new.entity_id,
    new.entity_type,
    new.event_type,
    new.occurred_at,
    new.payload,
    extract(month from new.occurred_at at time zone 'Asia/Kolkata')::integer,
    extract(year from new.occurred_at at time zone 'Asia/Kolkata')::integer
  );
  return new;
end;
$$;

drop trigger if exists operational_events_queue_backup on public.operational_events;
create trigger operational_events_queue_backup
after insert on public.operational_events
for each row execute function public.rd_queue_backup_event();

-- The browser only reads staff data.  Mutation receipts, audit events, and the
-- Google Sheets queue are private implementation details of this RPC/Edge
-- Function layer.
revoke all on table public.mutation_receipts, public.backup_events, public.operational_events from anon, authenticated;
revoke insert, update, delete on table
  public.setup_types,
  public.stations,
  public.booking_groups,
  public.bookings,
  public.sessions,
  public.session_extensions,
  public.session_pause_intervals,
  public.session_player_changes,
  public.display_profiles,
  public.sync_conflicts
from authenticated;

grant select on table
  public.setup_types,
  public.stations,
  public.booking_groups,
  public.bookings,
  public.sessions,
  public.session_extensions,
  public.session_pause_intervals,
  public.session_player_changes,
  public.display_profiles,
  public.sync_conflicts
to authenticated;

do $$
declare
  read_table text;
begin
  foreach read_table in array array[
    'setup_types', 'stations', 'booking_groups', 'bookings', 'sessions',
    'session_extensions', 'session_pause_intervals', 'session_player_changes',
    'display_profiles', 'sync_conflicts'
  ]
  loop
    execute format('drop policy if exists rd_firebase_staff_only on public.%I', read_table);
    execute format('drop policy if exists rd_firebase_staff_read_only on public.%I', read_table);
    execute format(
      'create policy rd_firebase_staff_read_only on public.%I for select to authenticated using ((select public.is_rd_firebase_staff()) is true)',
      read_table
    );
  end loop;
end;
$$;

-- No browser policy is installed for these tables.  The Edge Function uses a
-- service role, while this RPC runs as the database owner only after checking
-- the incoming Firebase token.
drop policy if exists rd_firebase_staff_only on public.mutation_receipts;
drop policy if exists rd_firebase_staff_only on public.backup_events;
drop policy if exists rd_firebase_staff_only on public.operational_events;

-- ===========================================================================
-- JSON projections consumed by the existing React application
-- ===========================================================================

create or replace function public.rd_booking_json(p_booking_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id,
    'groupId', b.group_id,
    'groupName', b.group_name,
    'stationId', b.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', b.setup_type_id,
    'setupTitle', b.setup_title,
    'platform', b.platform,
    'playerCount', b.player_count,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'status', b.status,
    'sessionId', b.session_id,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  where b.id = p_booking_id
    and public.is_rd_firebase_staff();
$$;

create or replace function public.rd_session_json(p_session_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', s.id,
    'stationId', s.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', s.setup_type_id,
    'setupTitle', s.setup_title,
    'platform', s.platform,
    'playerCount', s.player_count,
    'initialPlayerCount', s.initial_player_count,
    'actualStartTime', s.actual_start_time,
    'startTime', s.start_time,
    'endTime', coalesce(s.end_time::text, ''),
    'plannedDurationMinutes', s.planned_duration_minutes,
    'durationMinutes', s.planned_duration_minutes,
    'mode', s.mode,
    'currentEndTime', coalesce(s.current_end_time::text, ''),
    'finalEndTime', s.final_end_time,
    'isPaused', s.is_paused,
    'currentPauseStart', s.current_pause_start,
    'totalPauseSeconds', s.total_pause_seconds,
    'status', s.status,
    'customerName', s.customer_name,
    'customerPhone', s.customer_phone,
    'startMethod', s.start_method,
    'bookingId', s.booking_id,
    'groupId', s.group_id,
    'extensions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'sessionId', e.session_id,
        'addedMinutes', e.added_minutes,
        'createdAt', e.created_at
      ) order by e.created_at asc)
      from public.session_extensions e where e.session_id = s.id
    ), '[]'::jsonb),
    'playerChanges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'sessionId', c.session_id,
        'delta', c.delta,
        'newPlayerCount', c.new_player_count,
        'timestamp', c.changed_at,
        'createdAt', c.created_at
      ) order by c.changed_at asc)
      from public.session_player_changes c where c.session_id = s.id
    ), '[]'::jsonb),
    'pauseIntervals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'sessionId', p.session_id,
        'pausedAt', p.paused_at,
        'resumedAt', p.resumed_at,
        'durationSeconds', p.duration_seconds,
        'createdAt', p.created_at
      ) order by p.paused_at asc)
      from public.session_pause_intervals p where p.session_id = s.id
    ), '[]'::jsonb),
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  from public.sessions s
  join public.stations st on st.id = s.station_id
  where s.id = p_session_id
    and public.is_rd_firebase_staff();
$$;

create or replace function public.rd_conflict_json(
  p_station_id text,
  p_type text,
  p_entity_a jsonb,
  p_entity_b jsonb,
  p_overlap_minutes integer,
  p_warning text
)
returns jsonb
language sql
volatile
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', 'cf_' || replace(gen_random_uuid()::text, '-', ''),
    'stationId', p_station_id,
    'stationName', s.name,
    'stationLabel', s.label,
    'conflictType', p_type,
    'entityA', p_entity_a,
    'entityB', p_entity_b,
    'overlapMinutes', p_overlap_minutes,
    'warning', p_warning,
    'createdAt', now()
  )
  from public.stations s where s.id = p_station_id;
$$;

create or replace function public.rd_staff_dashboard_snapshot()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when public.is_rd_firebase_staff() then jsonb_build_object(
    'serverTime', now(),
    'sessions', coalesce((
      select jsonb_agg(public.rd_session_json(s.id) order by s.actual_start_time asc)
      from public.sessions s where s.status in ('active', 'paused')
    ), '[]'::jsonb),
    'bookings', coalesce((
      select jsonb_agg(public.rd_booking_json(b.id) order by b.scheduled_start_time asc)
      from public.bookings b where b.status in ('SCHEDULED', 'READY', 'ACTIVE')
    ), '[]'::jsonb),
    'stations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', st.id,
        'setupTypeId', st.setup_type_id,
        'name', st.name,
        'label', st.label,
        'type', st.type,
        'category', st.category,
        'tier', st.tier,
        'status', st.status,
        'hourlyRate', 0,
        'setupTitle', t.title,
        'displaySize', t.display_size,
        'platform', t.platform,
        'allowedPlayerCounts', t.allowed_player_counts
      ) order by st.id)
      from public.stations st join public.setup_types t on t.id = st.setup_type_id
    ), '[]'::jsonb),
    'displayProfile', coalesce((
      select jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', p.show_upcoming,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      ) from public.display_profiles p where p.id = 'default'
    ), '{}'::jsonb)
  ) else null end;
$$;

revoke all on function public.rd_booking_json(text), public.rd_session_json(text), public.rd_conflict_json(text, text, jsonb, jsonb, integer, text), public.rd_staff_dashboard_snapshot() from public;
grant execute on function public.rd_booking_json(text), public.rd_session_json(text), public.rd_staff_dashboard_snapshot() to authenticated;

-- Internal helper used by the mutation RPC to make every accepted *or
-- rejected-conflict* mutation idempotent.  It is intentionally not callable
-- by browser roles directly.
create or replace function public.rd_record_mutation_result(
  p_mutation_id text,
  p_entity_type text,
  p_entity_id text,
  p_operation text,
  p_payload jsonb,
  p_result jsonb,
  p_actor_uid text,
  p_client_timestamp timestamptz
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.mutation_receipts (
    mutation_id, entity_type, entity_id, operation, payload, result, actor_uid, client_timestamp
  ) values (
    p_mutation_id, p_entity_type, p_entity_id, p_operation, p_payload, p_result, p_actor_uid, p_client_timestamp
  ) on conflict (mutation_id) do nothing;
$$;

revoke all on function public.rd_record_mutation_result(text, text, text, text, jsonb, jsonb, text, timestamptz) from public;

-- ===========================================================================
-- Single, retry-safe operational mutation entry point
-- ===========================================================================

create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := coalesce(auth.jwt()->>'sub', '');
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_result jsonb;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_booking public.bookings%rowtype;
  v_session public.sessions%rowtype;
  v_now timestamptz := now();
  v_start timestamptz;
  v_end timestamptz;
  v_close timestamptz;
  v_duration integer;
  v_player_count integer;
  v_allowed smallint[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_target_station_id text;
  v_other_booking public.bookings%rowtype;
  v_pause_seconds integer;
  v_added_minutes integer;
  v_new_count integer;
  v_mode text;
  v_customer_name text;
  v_customer_phone text;
  v_conflict jsonb;
  v_item jsonb;
  v_created_bookings jsonb := '[]'::jsonb;
  v_event_type text;
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  if p_operation = 'create_session' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then
      raise exception 'stationId is required.';
    end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Station % is under maintenance.', v_station.name; end if;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
      raise exception 'Station % is already in an active session.', v_station.name;
    end if;
    select * into v_setup from public.setup_types where id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    if not found then raise exception 'Setup type not found.'; end if;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % is not supported for %.', v_player_count, v_station.name;
    end if;
    v_mode := case when upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' then 'OPEN_TIMER' else 'FIXED' end;
    v_duration := case when v_mode = 'OPEN_TIMER' then 0 else coalesce((p_payload->>'plannedDurationMinutes')::integer, 60) end;
    if v_mode = 'FIXED' and (v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0) then
      raise exception 'Initial session duration must be between 30 minutes and 10 hours in 30-minute increments.';
    end if;
    -- A live session always starts at the database timestamp, not a device
    -- clock supplied by a tablet or phone.
    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (12:00 AM Midnight).'; end if;
    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (12:00 AM Midnight).'; end if;
    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < v_end
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Session overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), nullif(p_payload->>'groupId', ''), 'MANUAL'
    );
    if nullif(p_payload->>'bookingId', '') is not null then
      update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 where id = p_payload->>'bookingId';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  elsif p_operation = 'pause_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status = 'paused' then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      if v_session.status <> 'active' then raise exception 'Cannot pause session with status %.', v_session.status; end if;
      insert into public.session_pause_intervals (id, session_id, paused_at)
      values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_now);
      update public.sessions set is_paused = true, current_pause_start = v_now, status = 'paused', version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    end if;

  elsif p_operation = 'resume_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if not v_session.is_paused or v_session.current_pause_start is null then raise exception 'Session is not currently paused.'; end if;
    v_pause_seconds := greatest(1, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    v_end := case when v_session.mode = 'FIXED' then v_session.current_end_time + make_interval(secs => v_pause_seconds) else null end;
    update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
    update public.sessions
      set is_paused = false, current_pause_start = null, total_pause_seconds = total_pause_seconds + v_pause_seconds,
          current_end_time = v_end, end_time = v_end, status = 'active', version = version + 1
      where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_RESUMED';

  elsif p_operation = 'extend_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.mode = 'OPEN_TIMER' then raise exception 'Cannot extend an Open Timer session.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot extend session with status %.', v_session.status; end if;
    v_added_minutes := (p_payload->>'addedMinutes')::integer;
    if v_added_minutes not in (30, 60, 90) then raise exception 'Extensions must be 30, 60, or 90 minutes.'; end if;
    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_end > v_close then raise exception 'Extension cannot extend session beyond closing time (12:00 AM Midnight).'; end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_session.station_id and status in ('SCHEDULED', 'READY') and id is distinct from v_session.booking_id and scheduled_start_time < v_end order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'stationName', (select name from public.stations where id = v_session.station_id), 'startTime', v_session.actual_start_time, 'endTime', v_end, 'playerCount', v_session.player_count, 'status', v_session.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', (select name from public.stations where id = v_other_booking.station_id), 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          'The extension overlaps an upcoming booking.'
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'EXTENSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    insert into public.session_extensions (id, session_id, added_minutes) values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);
    update public.sessions set current_end_time = v_end, end_time = v_end, planned_duration_minutes = planned_duration_minutes + v_added_minutes, version = version + 1 where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  elsif p_operation = 'change_players' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := v_session.player_count + (p_payload->>'delta')::integer;
    if v_new_count < 1 or not v_new_count = any(v_setup.allowed_player_counts) then
      raise exception 'Player count is outside the allowed capacity for this setup.';
    end if;
    insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
    values ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
    update public.sessions set player_count = v_new_count, version = version + 1 where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'PLAYER_COUNT_CHANGED';

  elsif p_operation = 'end_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status <> 'completed' then
      if v_session.is_paused and v_session.current_pause_start is not null then
        v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
        update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
        update public.sessions set total_pause_seconds = total_pause_seconds + v_pause_seconds where id = v_session.id;
      end if;
      update public.sessions set status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 where id = v_session.id;
      if v_session.booking_id is not null then update public.bookings set status = 'COMPLETED', version = version + 1 where id = v_session.booking_id; end if;
      v_event_type := 'SESSION_ENDED';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  elsif p_operation = 'create_booking' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then raise exception 'stationId is required.'; end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;
    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then raise exception 'Booking duration must be 30-minute increments up to 10 hours.'; end if;
    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 12:00 AM operating hours.';
    end if;
    select * into v_other_booking from public.bookings where station_id = v_station.id and status in ('SCHEDULED', 'READY', 'ACTIVE') and scheduled_start_time < v_end and scheduled_end_time > v_start order by scheduled_start_time asc limit 1;
    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer), 'Booking overlaps an existing reservation.');
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', v_conflict);
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
      values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;
    v_group_id := nullif(p_payload->>'groupId', '');
    if v_group_id is not null then
      insert into public.booking_groups (id, name, customer_name, customer_phone)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), '')
      ) on conflict (id) do nothing;
    end if;
    v_booking_id := 'bk_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, group_id, group_name, station_id, setup_type_id, setup_title, platform, player_count,
      customer_name, customer_phone, mode, scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes, status
    ) values (
      v_booking_id, v_group_id, case when v_group_id is null then null else coalesce(nullif(btrim(p_payload->>'groupName'), ''), nullif(btrim(p_payload->>'customerName'), ''), 'Customer') end, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_player_count,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''), 'FIXED',
      (v_start at time zone 'Asia/Kolkata')::date, v_start, v_end, v_duration, 'SCHEDULED'
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') then
    v_booking_id := p_payload->>'bookingId';
    select * into v_booking from public.bookings where id = v_booking_id for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('COMPLETED', 'CANCELLED') then raise exception 'Completed or cancelled bookings cannot be changed.'; end if;
    v_target_station_id := coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id);
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Target station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_start := coalesce(nullif(p_payload->>'scheduledStartTime', '')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce(nullif(p_payload->>'durationMinutes', '')::integer, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_duration);
    v_player_count := coalesce(nullif(p_payload->>'playerCount', '')::integer, v_booking.player_count);
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then raise exception 'Booking must fit within operating hours.'; end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_station.id and id <> v_booking.id and status in ('SCHEDULED', 'READY', 'ACTIVE') and scheduled_start_time < v_end and scheduled_end_time > v_start order by scheduled_start_time asc limit 1;
      if found then
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an existing reservation.', 'conflictData', public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING', public.rd_booking_json(v_booking.id), public.rd_booking_json(v_other_booking.id), 0, 'Booking overlaps an existing reservation.'));
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    update public.bookings set
      station_id = v_station.id, setup_type_id = v_setup.id, setup_title = v_setup.title, platform = v_setup.platform,
      player_count = v_player_count, customer_name = coalesce(nullif(btrim(p_payload->>'customerName'), ''), v_booking.customer_name),
      customer_phone = coalesce(nullif(btrim(p_payload->>'customerPhone'), ''), v_booking.customer_phone),
      scheduled_date = (v_start at time zone 'Asia/Kolkata')::date, scheduled_start_time = v_start, scheduled_end_time = v_end,
      duration_minutes = v_duration, version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case when p_operation = 'transfer_booking' then 'BOOKING_TRANSFERRED' when p_operation = 'reschedule_booking' then 'BOOKING_RESCHEDULED' else 'BOOKING_UPDATED' end;

  elsif p_operation = 'cancel_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    update public.bookings set status = 'CANCELLED', cancelled_at = v_now, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  elsif p_operation = 'start_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot start booking with status %.', v_booking.status; end if;
    select * into v_station from public.stations where id = v_booking.station_id for update;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then raise exception 'Station % is currently occupied.', v_station.name; end if;
    v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
    if v_duration < 30 or v_duration > 600 or mod(v_duration, 30) <> 0 then raise exception 'Adjusted duration must use 30-minute increments.'; end if;
    v_end := v_now + make_interval(mins => v_duration);
    v_close := (((v_now at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_end > v_close then raise exception 'Starting this booking now would extend beyond closing time (12:00 AM Midnight).'; end if;
    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings where station_id = v_booking.station_id and id <> v_booking.id and status in ('SCHEDULED', 'READY') and scheduled_start_time < v_end order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_booking.station_id, 'LATE_START_VS_BOOKING', public.rd_booking_json(v_booking.id), public.rd_booking_json(v_other_booking.id), greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer), 'Starting now overlaps the next reservation.');
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'LATE_START_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Starting now overlaps the next reservation.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;
    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
      'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id,
      case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO' then 'AUTO' else 'MANUAL' end
    );
    update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO' then 'AUTO' else 'MANUAL' end, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case when upper(coalesce(p_payload->>'startMethod', 'MANUAL')) = 'AUTO'
      then 'SESSION_AUTO_STARTED' else 'SESSION_STARTED' end;

  elsif p_operation = 'save_display_profile' then
    insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
    values (
      coalesce(nullif(p_payload->>'id', ''), 'default'),
      coalesce(nullif(btrim(p_payload->>'name'), ''), 'Main Reception Display'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'selectedStationIds', '[]'::jsonb))), '{}'::text[]),
      coalesce((p_payload->>'showUpcoming')::boolean, false),
      case when p_payload->>'layoutMode' in ('board', 'compact', 'focus') then p_payload->>'layoutMode' else 'board' end
    ) on conflict (id) do update set
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode;
    select jsonb_build_object('id', id, 'name', name, 'selectedStationIds', selected_station_ids, 'showUpcoming', show_upcoming, 'layoutMode', layout_mode, 'updatedAt', updated_at)
    into v_result from public.display_profiles where id = coalesce(nullif(p_payload->>'id', ''), 'default');
    v_result := jsonb_build_object('ok', true, 'displayProfile', v_result);
    v_event_type := 'DISPLAY_PROFILE_UPDATED';

  else
    raise exception 'Unsupported dashboard operation: %', p_operation;
  end if;

  perform public.rd_record_mutation_result(
    v_mutation_id,
    case when p_operation like '%session%' then 'SESSION' when p_operation like '%booking%' then 'BOOKING' else 'DISPLAY' end,
    coalesce(v_session_id, v_booking_id, nullif(p_payload->>'sessionId', ''), nullif(p_payload->>'bookingId', ''), 'default'),
    p_operation,
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  if v_event_type is not null then
    insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      v_mutation_id,
      case when p_operation like '%session%' then 'SESSION' when p_operation like '%booking%' then 'BOOKING' else 'DISPLAY' end,
      coalesce(v_session_id, v_booking_id, nullif(p_payload->>'sessionId', ''), nullif(p_payload->>'bookingId', ''), 'default'),
      v_event_type,
      v_result,
      v_actor
    );
  end if;

  return v_result;
end;
$$;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated;

-- Staff dashboard callers can promote due bookings to READY without needing a
-- local server.  Automatic starts are handled by the scheduled Edge Function.
create or replace function public.rd_mark_due_bookings_ready()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;
  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED' and scheduled_start_time <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.rd_mark_due_bookings_ready() from public;
grant execute on function public.rd_mark_due_bookings_ready() to authenticated;

-- Runs only from the scheduled Edge Function using a Supabase service-role
-- credential.  It implements the six-minute advance-booking rule without a
-- browser tab or local Node process polling the database.
create or replace function public.rd_auto_start_due_bookings()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_end timestamptz;
  v_close timestamptz;
  v_started jsonb := '[]'::jsonb;
  v_skipped integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'This scheduler operation is reserved for the service role.' using errcode = '42501';
  end if;

  -- Mark due bookings READY first. A staff member can still start any READY
  -- item during the six-minute grace window.
  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED' and scheduled_start_time <= v_now;

  for v_booking in
    select * from public.bookings
    where status in ('SCHEDULED', 'READY')
      and scheduled_start_time <= v_now - interval '6 minutes'
    order by scheduled_start_time asc
    for update skip locked
  loop
    select * into v_station from public.stations where id = v_booking.station_id for update;
    if not found or v_station.status = 'maintenance'
      or exists (select 1 from public.sessions where station_id = v_booking.station_id and status in ('active', 'paused')) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_end := v_now + make_interval(mins => v_booking.duration_minutes);
    v_close := (((v_now at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_end > v_close or exists (
      select 1 from public.bookings b
      where b.station_id = v_booking.station_id
        and b.id <> v_booking.id
        and b.status in ('SCHEDULED', 'READY')
        and b.scheduled_start_time < v_end
    ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier,
      v_booking.player_count, v_booking.player_count, 'FIXED', v_booking.duration_minutes,
      v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO'
    );
    update public.bookings
    set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'AUTO', version = version + 1
    where id = v_booking.id;
    insert into public.operational_events (id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      'SESSION',
      v_session_id,
      'SESSION_AUTO_STARTED',
      jsonb_build_object(
        'sessionId', v_session_id,
        'bookingId', v_booking.id,
        'stationId', v_booking.station_id,
        'setupTypeId', v_booking.setup_type_id,
        'setupLabel', v_station.label,
        'customerName', v_booking.customer_name,
        'customerPhone', v_booking.customer_phone,
        'playerCount', v_booking.player_count,
        'bookingMode', v_booking.mode,
        'bookingStatus', 'ACTIVE',
        'sessionStatus', 'active',
        'bookedStart', v_booking.scheduled_start_time,
        'actualStart', v_now,
        'bookedEnd', v_booking.scheduled_end_time,
        'actualEnd', v_end,
        'durationMinutes', v_booking.duration_minutes,
        'startMethod', 'AUTO'
      ),
      'scheduler'
    );
    v_started := v_started || jsonb_build_array(jsonb_build_object('sessionId', v_session_id, 'bookingId', v_booking.id));
  end loop;

  return jsonb_build_object('started', v_started, 'count', jsonb_array_length(v_started), 'skipped', v_skipped, 'serverTime', v_now);
end;
$$;

revoke all on function public.rd_auto_start_due_bookings() from public;
grant execute on function public.rd_auto_start_due_bookings() to service_role;

-- Atomically claims only a small batch of pending backup events. This lets a
-- scheduled Edge Function retry safely without browser access or duplicate
-- Google Sheets rows.
create or replace function public.rd_claim_backup_events(p_limit integer default 25)
returns setof public.backup_events
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Backup queue access is reserved for the service role.' using errcode = '42501';
  end if;
  return query
  with candidates as (
    select backup_event_id
    from public.backup_events
    where status in ('PENDING', 'FAILED')
       or (status = 'PROCESSING' and last_attempt < now() - interval '10 minutes')
    order by event_at asc, created_at asc
    limit least(greatest(coalesce(p_limit, 25), 1), 100)
    for update skip locked
  )
  update public.backup_events b
  set status = 'PROCESSING', attempt_count = b.attempt_count + 1, last_attempt = now(), last_error = null
  from candidates c
  where b.backup_event_id = c.backup_event_id
  returning b.*;
end;
$$;

create or replace function public.rd_complete_backup_event(
  p_backup_event_id text,
  p_succeeded boolean,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Backup queue access is reserved for the service role.' using errcode = '42501';
  end if;
  update public.backup_events
  set status = case when p_succeeded then 'SYNCED' else 'FAILED' end,
      synced_at = case when p_succeeded then now() else null end,
      last_error = case when p_succeeded then null else left(coalesce(p_error, 'Google Sheets backup failed'), 1000) end
  where backup_event_id = p_backup_event_id;
end;
$$;

create or replace function public.rd_backup_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when public.is_rd_firebase_staff() then jsonb_build_object(
    'pendingCount', count(*) filter (where status in ('PENDING', 'FAILED', 'PROCESSING')),
    'lastSyncedAt', max(synced_at),
    'lastError', (array_agg(last_error order by last_attempt desc) filter (where last_error is not null))[1],
    'retryAttempts', coalesce(max(attempt_count), 0)
  ) else null end
  from public.backup_events;
$$;

revoke all on function public.rd_claim_backup_events(integer), public.rd_complete_backup_event(text, boolean, text), public.rd_backup_status() from public;
grant execute on function public.rd_claim_backup_events(integer), public.rd_complete_backup_event(text, boolean, text) to service_role;
grant execute on function public.rd_backup_status() to authenticated;

-- Public TV output is deliberately minimal: only live started sessions and
-- display configuration.  There are no customer names, phones, bookings, or
-- staff-only records in this payload.
create or replace function public.get_public_display()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'profile', coalesce((
      select jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', false,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      ) from public.display_profiles p where p.id = 'default'
    ), '{}'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'stationId', s.station_id,
        'stationName', st.name,
        'stationLabel', st.label,
        'setupTypeId', s.setup_type_id,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'playerCount', s.player_count,
        'initialPlayerCount', s.initial_player_count,
        'actualStartTime', s.actual_start_time,
        'startTime', s.start_time,
        'endTime', coalesce(s.end_time::text, ''),
        'plannedDurationMinutes', s.planned_duration_minutes,
        'durationMinutes', s.planned_duration_minutes,
        'mode', s.mode,
        'currentEndTime', coalesce(s.current_end_time::text, ''),
        'finalEndTime', s.final_end_time,
        'isPaused', s.is_paused,
        'currentPauseStart', s.current_pause_start,
        'totalPauseSeconds', s.total_pause_seconds,
        'status', s.status,
        'customerName', 'Customer',
        'startMethod', s.start_method,
        'extensions', '[]'::jsonb,
        'playerChanges', '[]'::jsonb,
        'pauseIntervals', '[]'::jsonb,
        'createdAt', s.created_at,
        'updatedAt', s.updated_at
      ) order by s.actual_start_time asc, s.station_id asc)
      from public.sessions s
      join public.stations st on st.id = s.station_id
      where s.status in ('active', 'paused')
    ), '[]'::jsonb),
    'upcomingBookings', '[]'::jsonb
  );
$$;

commit;
