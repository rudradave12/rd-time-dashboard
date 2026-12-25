-- ==============================================================================
-- Migration: 20261222100000_rd_multi_setup_transfer_and_split.sql
-- RD TIME DASHBOARD — Multi-Setup Transfer, Group Split & Partial Transfer
--
-- Scope (Additive Only; preserves all Phase 1, Phase 2 & prior migrations intact):
--   1. Extends `public.sessions` with continuous lineage & segment tracking:
--      - `origin_session_id`, `parent_session_id`
--      - `segment_start_time`, `segment_pause_seconds`
--      - `assigned_player_slots`
--   2. Extends `public.session_transfers` with split/slot/version/actor audit fields:
--      - `source_session_id`, `target_session_id`
--      - `transferred_player_count`, `transferred_player_slots`
--      - `segment_elapsed_seconds`, `previous_version`, `new_version`, `actor_uid`
--   3. Creates `public.session_pricing_segments` (RLS staff-only SELECT) to track
--      per-station elapsed segments separately without resetting continuous play time.
--   4. Adds BEFORE UPDATE trigger `sessions_track_segment_pause` so pause/resume
--      intervals automatically increment `segment_pause_seconds` while preserving
--      continuous `total_pause_seconds`.
--   5. Adds `public.rd_transfer_session_group(jsonb, text, timestamptz)`:
--      - Supports Full Group Transfer, Solo Transfer, 1-to-Many Group Split,
--        Sub-Group Split (e.g. 4P -> 2P + 1P + 1P), and Partial Group Transfer.
--      - Acquires deadlock-safe sorted station + session `FOR UPDATE` locks.
--      - Enforces `expectedVersion` optimistic concurrency (`40001`), strict capacity,
--        duplicate-slot/duplicate-station rejection, partial OOS rejection, and
--        upcoming booking conflict detection (`TRANSFER_VS_BOOKING`).
--      - Never resets `actual_start_time`, `start_time`, `planned_duration_minutes`,
--        `current_end_time`, `end_time`, `total_pause_seconds`, or `token_*`.
--   6. Updates `public.rd_session_json` & `public.rd_apply_mutation` to emit segment/slot
--      metadata, lock `payload->'destinations'`, and dispatch `transfer_session_group`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Additive Schema Extensions
-- ==============================================================================

alter table public.sessions
  add column if not exists origin_session_id text references public.sessions(id) on delete set null,
  add column if not exists parent_session_id text references public.sessions(id) on delete set null,
  add column if not exists segment_start_time timestamptz,
  add column if not exists segment_pause_seconds integer not null default 0 check (segment_pause_seconds >= 0),
  add column if not exists assigned_player_slots jsonb;

create index if not exists idx_sessions_origin_session
  on public.sessions(origin_session_id)
  where origin_session_id is not null;

create index if not exists idx_sessions_group_id
  on public.sessions(group_id)
  where group_id is not null;

alter table public.session_transfers
  add column if not exists source_session_id text,
  add column if not exists target_session_id text,
  add column if not exists transferred_player_count smallint,
  add column if not exists transferred_player_slots jsonb not null default '[]'::jsonb,
  add column if not exists segment_elapsed_seconds integer,
  add column if not exists previous_version bigint,
  add column if not exists new_version bigint,
  add column if not exists actor_uid text;

create index if not exists idx_session_transfers_source_session
  on public.session_transfers(source_session_id)
  where source_session_id is not null;

create index if not exists idx_session_transfers_target_session
  on public.session_transfers(target_session_id)
  where target_session_id is not null;

create table if not exists public.session_pricing_segments (
  id text primary key,
  session_id text not null references public.sessions(id) on delete cascade,
  origin_session_id text references public.sessions(id) on delete set null,
  station_id text not null references public.stations(id),
  station_name text not null,
  setup_type_id text not null,
  setup_title text not null,
  player_count smallint not null check (player_count > 0),
  player_slots jsonb not null default '[]'::jsonb,
  started_at timestamptz not null,
  ended_at timestamptz,
  elapsed_seconds integer,
  transfer_id text references public.session_transfers(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_session_pricing_segments_session
  on public.session_pricing_segments(session_id, started_at asc);

alter table public.session_pricing_segments enable row level security;

drop policy if exists "Staff can read session pricing segments" on public.session_pricing_segments;
create policy "Staff can read session pricing segments"
  on public.session_pricing_segments
  for select
  to authenticated
  using (public.is_rd_firebase_staff());

revoke all on table public.session_pricing_segments from public, anon, authenticated;
grant select on table public.session_pricing_segments to authenticated;
grant all on table public.session_pricing_segments to service_role;

-- Ensure realtime publication includes session_transfers if present
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.session_transfers;
  end if;
exception
  when duplicate_object then null;
end;
$$;

-- ==============================================================================
-- 2. Automatic Segment Pause Tracking Trigger
-- ==============================================================================

create or replace function public.rd_sessions_track_segment_pause()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pause_delta integer := 0;
begin
  if new.total_pause_seconds > old.total_pause_seconds
     and new.segment_start_time is not null
     and new.segment_start_time is not distinct from old.segment_start_time then
    v_pause_delta := new.total_pause_seconds - old.total_pause_seconds;
    new.segment_pause_seconds := greatest(0, coalesce(old.segment_pause_seconds, 0) + v_pause_delta);
  end if;
  return new;
end;
$$;

drop trigger if exists sessions_track_segment_pause on public.sessions;
create trigger sessions_track_segment_pause
  before update on public.sessions
  for each row
  execute function public.rd_sessions_track_segment_pause();

-- ==============================================================================
-- 3. Authoritative Multi-Setup Transfer & Split RPC
-- ==============================================================================

create or replace function public.rd_transfer_session_group(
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
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_session_id text;
  v_session public.sessions%rowtype;
  v_source_station public.stations%rowtype;
  v_dest_station public.stations%rowtype;
  v_dest_setup public.setup_types%rowtype;
  v_other_booking public.bookings%rowtype;
  v_conflict jsonb;
  v_expected_version bigint;
  v_destinations jsonb;
  v_dest_count integer;
  v_reason text;
  v_mark_oos boolean;
  v_override_conflict boolean;
  v_lock_station_ids text[];
  v_source_station_id text;
  v_lock_attempt integer := 0;

  v_source_player_count integer;
  v_source_slots text[] := array[]::text[];
  v_used_slots text[] := array[]::text[];
  v_remaining_slots text[] := array[]::text[];
  v_total_moving integer := 0;
  v_remaining_players integer := 0;

  -- Normalized validated destination entries (stored in jsonb array)
  v_resolved_dests jsonb := '[]'::jsonb;
  v_seen_station_ids text[] := array[]::text[];
  v_elem jsonb;
  v_dest_station_id text;
  v_dest_player_count integer;
  v_dest_slots text[];
  v_explicit_slots jsonb;
  v_slot_elem text;
  v_slot_idx integer;
  v_pool text[];
  v_pool_idx integer;

  v_session_close timestamptz;
  v_prev_segment_start timestamptz;
  v_prev_segment_pause integer;
  v_seg_effective_now timestamptz;
  v_segment_elapsed_sec integer;
  v_origin_id text;
  v_group_id text;
  v_scenario text;
  v_is_partial boolean;

  v_primary_dest jsonb;
  v_primary_dest_station public.stations%rowtype;
  v_primary_dest_setup public.setup_types%rowtype;
  v_primary_transfer_id text;
  v_child_id text;
  v_child_transfer_id text;
  v_created_ids text[] := array[]::text[];
  v_updated_ids text[] := array[]::text[];
  v_transfer_ids text[] := array[]::text[];
  v_ext record;
  v_pi record;
  v_updated_json jsonb := '[]'::jsonb;
  v_created_json jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  -- Auth check: block anon, anonymous Firebase auth, empty sub, and non-staff
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  -- Idempotency check
  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_destinations := v_payload->'destinations';
  if v_destinations is null or jsonb_typeof(v_destinations) <> 'array' or jsonb_array_length(v_destinations) < 1 then
    raise exception 'At least 1 destination setup is required.' using errcode = '22023';
  end if;
  v_dest_count := jsonb_array_length(v_destinations);

  v_reason := coalesce(nullif(btrim(v_payload->>'reason'), ''), 'Staff Adjustment');
  v_mark_oos := coalesce((v_payload->>'markSourceOutOfService')::boolean, false);
  v_override_conflict := coalesce((v_payload->>'overrideConflict')::boolean, false);

  -- Acquire sorted station locks + session lock cleanly (deadlock-free even if called directly)
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_source_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    with raw_ids as (
      select v_source_station_id as sid
      union all
      select nullif(btrim(coalesce(elem->>'stationId', '')), '') as sid
      from jsonb_array_elements(v_destinations) as elem
    )
    select array_agg(distinct sid order by sid asc)
    into v_lock_station_ids
    from raw_ids
    where sid is not null;

    if array_length(v_lock_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_lock_station_ids)
      order by st.id asc
      for update;
    end if;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_source_station_id or v_lock_attempt >= 2;
  end loop lock_loop;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot transfer session with status %.', v_session.status using errcode = '22023';
  end if;

  v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_now >= v_session_close then
    raise exception 'Cannot transfer a session past the 11:30 PM closing boundary.' using errcode = '22023';
  end if;

  -- Optimistic concurrency lock
  if nullif(v_payload->>'expectedVersion', '') is not null then
    if (v_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (v_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  select * into v_source_station
  from public.stations
  where id = v_session.station_id;
  if not found then
    raise exception 'Source station not found.' using errcode = 'P0002';
  end if;

  -- Build authoritative source player slots list
  v_source_player_count := greatest(1, v_session.player_count);
  if v_session.assigned_player_slots is not null
     and jsonb_typeof(v_session.assigned_player_slots) = 'array'
     and jsonb_array_length(v_session.assigned_player_slots) = v_source_player_count then
    select array_agg(val)
    into v_source_slots
    from jsonb_array_elements_text(v_session.assigned_player_slots) as val;
  end if;
  if array_length(v_source_slots, 1) is distinct from v_source_player_count then
    v_source_slots := array[]::text[];
    for v_slot_idx in 1..v_source_player_count loop
      v_source_slots := array_append(v_source_slots, 'P' || v_slot_idx::text);
    end loop;
  end if;

  -- First pass: validate destinations, stations, occupancy, capacity, conflicts, and explicit slots
  for v_slot_idx in 0..(v_dest_count - 1) loop
    v_elem := v_destinations->v_slot_idx;
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each destination entry must be an object.' using errcode = '22023';
    end if;

    v_dest_station_id := nullif(btrim(coalesce(v_elem->>'stationId', '')), '');
    if v_dest_station_id is null then
      raise exception 'Destination stationId is required.' using errcode = '22023';
    end if;
    if v_dest_station_id = v_session.station_id then
      raise exception 'Target setup cannot be the same as current setup.' using errcode = '22023';
    end if;
    if v_dest_station_id = any(v_seen_station_ids) then
      raise exception 'Duplicate destination station % is not allowed.', v_dest_station_id using errcode = '22023';
    end if;
    v_seen_station_ids := array_append(v_seen_station_ids, v_dest_station_id);

    if nullif(btrim(coalesce(v_elem->>'playerCount', '')), '') is null
       or (v_elem->>'playerCount') !~ '^[0-9]+$' then
      raise exception 'Destination playerCount must be a positive integer.' using errcode = '22023';
    end if;
    v_dest_player_count := (v_elem->>'playerCount')::integer;
    if v_dest_player_count < 1 then
      raise exception 'Destination playerCount must be at least 1.' using errcode = '22023';
    end if;

    select * into v_dest_station from public.stations where id = v_dest_station_id;
    if not found then
      raise exception 'Target station % not found.', v_dest_station_id using errcode = 'P0002';
    end if;
    if v_dest_station.status = 'maintenance' then
      raise exception 'Target station % is under maintenance.', v_dest_station.name using errcode = '22023';
    end if;
    if exists (
      select 1 from public.sessions s
      where s.station_id = v_dest_station.id
        and s.status in ('active', 'paused')
    ) then
      raise exception 'Target station % is already in an active session.', v_dest_station.name using errcode = '22023';
    end if;

    select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;
    if not found then
      raise exception 'Target setup type not found for %.', v_dest_station.name using errcode = 'P0002';
    end if;
    if not (v_dest_player_count = any(v_dest_setup.allowed_player_counts)) then
      raise exception 'Player count % exceeds target setup capacity for %.', v_dest_player_count, v_dest_station.name using errcode = '22023';
    end if;

    -- Upcoming booking conflict check
    if not v_override_conflict then
      if v_session.mode = 'FIXED' and v_session.current_end_time is not null and v_session.current_end_time > v_now then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time < v_session.current_end_time
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      elsif v_session.mode = 'OPEN_TIMER' then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time <= (v_now + interval '15 minutes')
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      end if;

      if found then
        v_conflict := public.rd_conflict_json(
          v_dest_station.id,
          'TRANSFER_VS_BOOKING',
          jsonb_build_object(
            'id', v_session.id,
            'type', 'SESSION',
            'name', v_session.customer_name,
            'stationId', v_dest_station.id,
            'stationName', v_dest_station.name,
            'startTime', v_now,
            'endTime', v_session.current_end_time,
            'playerCount', v_dest_player_count,
            'status', v_session.status
          ),
          jsonb_build_object(
            'id', v_other_booking.id,
            'type', 'BOOKING',
            'name', v_other_booking.customer_name,
            'stationId', v_other_booking.station_id,
            'stationName', v_dest_station.name,
            'startTime', v_other_booking.scheduled_start_time,
            'endTime', v_other_booking.scheduled_end_time,
            'playerCount', v_other_booking.player_count,
            'status', v_other_booking.status
          ),
          case
            when v_session.current_end_time is not null
              then greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer)
            else 0
          end,
          format(
            'Target station %s has a reservation at %s.',
            v_dest_station.name,
            to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM')
          )
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', v_payload, public.rd_booking_json(v_other_booking.id));

        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', format('Transfer overlaps an upcoming booking on %s.', v_dest_station.name),
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'transfer_session_group', v_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_total_moving := v_total_moving + v_dest_player_count;

    -- Validate explicit playerSlots if supplied
    v_explicit_slots := v_elem->'playerSlots';
    v_dest_slots := array[]::text[];
    if v_explicit_slots is not null and jsonb_typeof(v_explicit_slots) = 'array' and jsonb_array_length(v_explicit_slots) > 0 then
      if jsonb_array_length(v_explicit_slots) <> v_dest_player_count then
        raise exception 'Player slots count for % must match % player(s).', v_dest_station.name, v_dest_player_count using errcode = '22023';
      end if;
      for v_slot_elem in select jsonb_array_elements_text(v_explicit_slots) loop
        v_slot_elem := btrim(v_slot_elem);
        if not (v_slot_elem = any(v_source_slots)) then
          raise exception 'Player slot % does not belong to active source session.', v_slot_elem using errcode = '22023';
        end if;
        if v_slot_elem = any(v_used_slots) then
          raise exception 'Player slot % cannot be assigned to multiple setups.', v_slot_elem using errcode = '22023';
        end if;
        v_used_slots := array_append(v_used_slots, v_slot_elem);
        v_dest_slots := array_append(v_dest_slots, v_slot_elem);
      end loop;
    end if;

    v_resolved_dests := v_resolved_dests || jsonb_build_object(
      'stationId', v_dest_station.id,
      'playerCount', v_dest_player_count,
      'slots', to_jsonb(v_dest_slots)
    );
  end loop;

  if v_total_moving <= 0 or v_total_moving > v_source_player_count then
    raise exception 'Total transferred players (%) exceeds active source player count (%).', v_total_moving, v_source_player_count using errcode = '22023';
  end if;

  v_remaining_players := v_source_player_count - v_total_moving;
  v_is_partial := v_remaining_players > 0;

  if v_mark_oos and v_is_partial then
    raise exception 'Cannot mark % Out of Service while % player(s) remain active on it.', v_source_station.name, v_remaining_players using errcode = '22023';
  end if;

  -- Second pass: assign remaining unused slots deterministically to destinations without explicit slots
  select coalesce(array_agg(s), array[]::text[])
  into v_pool
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  v_pool_idx := 1;
  declare
    v_final_dests jsonb := '[]'::jsonb;
  begin
    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      if jsonb_array_length(v_elem->'slots') = 0 then
        v_dest_player_count := (v_elem->>'playerCount')::integer;
        v_dest_slots := array[]::text[];
        for i in 1..v_dest_player_count loop
          if v_pool_idx <= coalesce(array_length(v_pool, 1), 0) then
            v_dest_slots := array_append(v_dest_slots, v_pool[v_pool_idx]);
            v_used_slots := array_append(v_used_slots, v_pool[v_pool_idx]);
            v_pool_idx := v_pool_idx + 1;
          end if;
        end loop;
        v_elem := jsonb_set(v_elem, '{slots}', to_jsonb(v_dest_slots));
      end if;
      v_final_dests := v_final_dests || v_elem;
    end loop;
    v_resolved_dests := v_final_dests;
  end;

  select coalesce(array_agg(s), array[]::text[])
  into v_remaining_slots
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  -- Segment elapsed timing on source setup before transfer
  v_prev_segment_start := coalesce(v_session.segment_start_time, v_session.actual_start_time, v_session.start_time);
  v_prev_segment_pause := greatest(0, coalesce(v_session.segment_pause_seconds, 0));
  v_seg_effective_now := case
    when v_session.is_paused and v_session.current_pause_start is not null
      then least(v_now, v_session.current_pause_start)
    else v_now
  end;
  v_segment_elapsed_sec := greatest(
    0,
    floor(extract(epoch from (greatest(v_prev_segment_start, v_seg_effective_now) - v_prev_segment_start)))::integer - v_prev_segment_pause
  );

  -- Lineage & group linking (create booking_groups record when splitting/partial transfer creates >1 setup)
  v_origin_id := coalesce(v_session.origin_session_id, v_session.id);
  v_group_id := v_session.group_id;
  if v_group_id is null and (v_dest_count > 1 or v_is_partial) then
    v_group_id := 'grp_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
    values (
      v_group_id,
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      v_session.customer_phone,
      v_session.token_number,
      v_session.token_display,
      v_session.business_date
    )
    on conflict (id) do nothing;
  end if;

  if v_is_partial then
    v_scenario := 'PARTIAL_GROUP_TRANSFER';
  elsif v_dest_count = 1 then
    v_scenario := case when v_source_player_count = 1 then 'SOLO_TRANSFER' else 'COMPLETE_GROUP_TRANSFER' end;
  else
    select case when bool_and((d->>'playerCount')::integer = 1) then 'ONE_TO_MANY_SPLIT' else 'SUBGROUP_SPLIT' end
    into v_scenario
    from jsonb_array_elements(v_resolved_dests) as d;
  end if;

  -- Close previous open pricing segment on source session (or backfill initial closed segment)
  update public.session_pricing_segments
  set ended_at = v_now,
      elapsed_seconds = v_segment_elapsed_sec
  where session_id = v_session.id
    and ended_at is null;

  if not found then
    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, ended_at, elapsed_seconds, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_source_player_count,
      to_jsonb(v_source_slots),
      v_prev_segment_start,
      v_now,
      v_segment_elapsed_sec,
      v_now
    );
  end if;

  -- Execute Scenario Branch
  if v_is_partial then
    -- PARTIAL GROUP TRANSFER:
    --   - Source session stays on source station with reduced playerCount & remaining slots
    --   - Each destination spawns a child session inheriting continuous timer & pause state
    insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
    values (
      'spc_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_remaining_players - v_source_player_count,
      v_remaining_players,
      v_now
    );

    update public.sessions
    set player_count = v_remaining_players,
        assigned_player_slots = to_jsonb(v_remaining_slots),
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_remaining_players,
      to_jsonb(v_remaining_slots),
      v_now,
      v_now
    );

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      v_dest_station_id := v_elem->>'stationId';
      v_dest_player_count := (v_elem->>'playerCount')::integer;

      select * into v_dest_station from public.stations where id = v_dest_station_id;
      select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

      v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
      v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

      insert into public.sessions (
        id, station_id, setup_type_id, setup_title, platform, tier,
        player_count, initial_player_count, assigned_player_slots,
        mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
        is_paused, current_pause_start, total_pause_seconds, status,
        customer_name, customer_phone, booking_id, group_id, start_method,
        token_number, token_display, business_date,
        origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
        created_at, updated_at
      ) values (
        v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
        v_dest_player_count, v_dest_player_count, v_elem->'slots',
        v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
        v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
        v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
        v_session.token_number, v_session.token_display, v_session.business_date,
        v_origin_id, v_session.id, v_now, 0,
        v_now, v_now
      );

      -- Clone extensions & pause intervals so child timer stays 100% consistent
      for v_ext in select * from public.session_extensions where session_id = v_session.id loop
        insert into public.session_extensions (id, session_id, added_minutes, created_at)
        values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
      end loop;
      for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
        insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
        values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
      end loop;

      insert into public.session_transfers (
        id, session_id, source_session_id, target_session_id,
        from_station_id, from_station_name, to_station_id, to_station_name,
        transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
        previous_version, new_version, actor_uid,
        reason, mark_source_out_of_service, transferred_at, created_at
      ) values (
        v_child_transfer_id, v_child_id, v_session.id, v_child_id,
        v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
        v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
        v_session.version, 1, v_actor,
        v_reason, false, v_now, v_now
      );

      insert into public.session_pricing_segments (
        id, session_id, origin_session_id, station_id, station_name,
        setup_type_id, setup_title, player_count, player_slots,
        started_at, transfer_id, created_at
      ) values (
        'seg_' || replace(gen_random_uuid()::text, '-', ''),
        v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
        v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
        v_now, v_child_transfer_id, v_now
      );

      update public.stations
      set status = 'active',
          updated_at = v_now
      where id = v_dest_station.id;

      v_created_ids := array_append(v_created_ids, v_child_id);
      v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
    end loop;

  else
    -- COMPLETE GROUP / SOLO / FULL SPLIT:
    --   - Destination #1 updates the existing session row in place (preserving food, drafts, booking FK)
    --   - Destinations #2..N spawn linked sibling child sessions
    v_primary_dest := v_resolved_dests->0;
    select * into v_primary_dest_station from public.stations where id = (v_primary_dest->>'stationId');
    select * into v_primary_dest_setup from public.setup_types where id = v_primary_dest_station.setup_type_id;

    v_primary_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

    insert into public.session_transfers (
      id, session_id, source_session_id, target_session_id,
      from_station_id, from_station_name, to_station_id, to_station_name,
      transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
      previous_version, new_version, actor_uid,
      reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      v_primary_transfer_id, v_session.id, v_session.id, v_session.id,
      v_source_station.id, v_source_station.name, v_primary_dest_station.id, v_primary_dest_station.name,
      (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots', v_segment_elapsed_sec,
      v_session.version, v_session.version + 1, v_actor,
      v_reason, v_mark_oos, v_now, v_now
    );
    v_transfer_ids := array_append(v_transfer_ids, v_primary_transfer_id);

    update public.sessions
    set station_id = v_primary_dest_station.id,
        setup_type_id = v_primary_dest_setup.id,
        setup_title = v_primary_dest_setup.title,
        platform = v_primary_dest_setup.platform,
        tier = v_primary_dest_station.tier,
        player_count = (v_primary_dest->>'playerCount')::integer,
        assigned_player_slots = v_primary_dest->'slots',
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        segment_start_time = v_now,
        segment_pause_seconds = 0,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, transfer_id, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id, v_origin_id, v_primary_dest_station.id, v_primary_dest_station.name,
      v_primary_dest_setup.id, v_primary_dest_setup.title, (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots',
      v_now, v_primary_transfer_id, v_now
    );

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_primary_dest_station.id,
          setup_type_id = v_primary_dest_setup.id,
          setup_title = v_primary_dest_setup.title,
          platform = v_primary_dest_setup.platform,
          version = version + 1,
          updated_at = v_now
      where id = v_session.booking_id;
    end if;

    update public.stations
    set status = case when v_mark_oos then 'maintenance' else 'available' end,
        updated_at = v_now
    where id = v_source_station.id;

    update public.stations
    set status = 'active',
        updated_at = v_now
    where id = v_primary_dest_station.id;

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    -- Spawn sibling child sessions for destinations 2..N
    if v_dest_count > 1 then
      for v_slot_idx in 1..(v_dest_count - 1) loop
        v_elem := v_resolved_dests->v_slot_idx;
        v_dest_station_id := v_elem->>'stationId';
        v_dest_player_count := (v_elem->>'playerCount')::integer;

        select * into v_dest_station from public.stations where id = v_dest_station_id;
        select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

        v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
        v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

        insert into public.sessions (
          id, station_id, setup_type_id, setup_title, platform, tier,
          player_count, initial_player_count, assigned_player_slots,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, current_pause_start, total_pause_seconds, status,
          customer_name, customer_phone, booking_id, group_id, start_method,
          token_number, token_display, business_date,
          origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
          created_at, updated_at
        ) values (
          v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
          v_dest_player_count, v_dest_player_count, v_elem->'slots',
          v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
          v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
          v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
          v_session.token_number, v_session.token_display, v_session.business_date,
          v_origin_id, v_session.id, v_now, 0,
          v_now, v_now
        );

        for v_ext in select * from public.session_extensions where session_id = v_session.id loop
          insert into public.session_extensions (id, session_id, added_minutes, created_at)
          values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
        end loop;
        for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
          insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
          values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
        end loop;

        insert into public.session_transfers (
          id, session_id, source_session_id, target_session_id,
          from_station_id, from_station_name, to_station_id, to_station_name,
          transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
          previous_version, new_version, actor_uid,
          reason, mark_source_out_of_service, transferred_at, created_at
        ) values (
          v_child_transfer_id, v_child_id, v_session.id, v_child_id,
          v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
          v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
          v_session.version, 1, v_actor,
          v_reason, false, v_now, v_now
        );

        insert into public.session_pricing_segments (
          id, session_id, origin_session_id, station_id, station_name,
          setup_type_id, setup_title, player_count, player_slots,
          started_at, transfer_id, created_at
        ) values (
          'seg_' || replace(gen_random_uuid()::text, '-', ''),
          v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
          v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
          v_now, v_child_transfer_id, v_now
        );

        update public.stations
        set status = 'active',
            updated_at = v_now
        where id = v_dest_station.id;

        v_created_ids := array_append(v_created_ids, v_child_id);
        v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
      end loop;
    end if;
  end if;

  -- Build authoritative JSON payload
  select coalesce(jsonb_agg(public.rd_session_json(uid)), '[]'::jsonb)
  into v_updated_json
  from unnest(v_updated_ids) as uid;

  select coalesce(jsonb_agg(public.rd_session_json(cid)), '[]'::jsonb)
  into v_created_json
  from unnest(v_created_ids) as cid;

  v_result := jsonb_build_object(
    'ok', true,
    'scenario', v_scenario,
    'session', public.rd_session_json(v_session.id),
    'updatedSessions', v_updated_json,
    'createdSessions', v_created_json,
    'transferIds', to_jsonb(v_transfer_ids)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'transfer_session_group',
    v_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_TRANSFERRED',
    v_result,
    v_actor
  );

  return v_result;
end;
$$;

revoke all on function public.rd_transfer_session_group(jsonb, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.rd_transfer_session_group(jsonb, text, timestamptz) to service_role;

-- ==============================================================================
-- 4. Update rd_session_json to include slot, segment, and extended transfer audit
-- ==============================================================================

create or replace function public.rd_session_json(p_session_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $billing$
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
    'assignedPlayerSlots', s.assigned_player_slots,
    'originSessionId', s.origin_session_id,
    'parentSessionId', s.parent_session_id,
    'segmentStartTime', s.segment_start_time,
    'segmentPauseSeconds', s.segment_pause_seconds,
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
    'tokenNumber', s.token_number,
    'tokenDisplay', s.token_display,
    'businessDate', s.business_date::text,
    'version', s.version,
    'extensions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'sessionId', e.session_id, 'addedMinutes', e.added_minutes, 'createdAt', e.created_at
      ) order by e.created_at asc)
      from public.session_extensions e where e.session_id = s.id
    ), '[]'::jsonb),
    'playerChanges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'sessionId', c.session_id, 'delta', c.delta, 'newPlayerCount', c.new_player_count,
        'timestamp', c.changed_at, 'createdAt', c.created_at
      ) order by c.changed_at asc)
      from public.session_player_changes c where c.session_id = s.id
    ), '[]'::jsonb),
    'pauseIntervals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'sessionId', p.session_id, 'pausedAt', p.paused_at, 'resumedAt', p.resumed_at,
        'durationSeconds', p.duration_seconds, 'createdAt', p.created_at
      ) order by p.paused_at asc)
      from public.session_pause_intervals p where p.session_id = s.id
    ), '[]'::jsonb),
    'transfers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'sessionId', t.session_id,
        'sourceSessionId', t.source_session_id,
        'targetSessionId', t.target_session_id,
        'fromStationId', t.from_station_id,
        'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id,
        'toStationName', t.to_station_name,
        'transferredPlayerCount', t.transferred_player_count,
        'transferredPlayerSlots', t.transferred_player_slots,
        'segmentElapsedSeconds', t.segment_elapsed_seconds,
        'previousVersion', t.previous_version,
        'newVersion', t.new_version,
        'actorUid', t.actor_uid,
        'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service,
        'transferredAt', t.transferred_at,
        'createdAt', t.created_at
      ) order by t.transferred_at asc, t.created_at asc)
      from public.session_transfers t
      where t.session_id = s.id
         or t.source_session_id = s.id
         or t.target_session_id = s.id
    ), '[]'::jsonb),
    'foodOrders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sfo.id,
        'sessionId', sfo.session_id,
        'foodItemId', sfo.food_item_id,
        'foodName', sfo.food_name_snapshot,
        'category', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
        'categoryLabel', sfo.category_label_snapshot,
        'categoryId', coalesce(nullif(sfo.category_id_snapshot, ''), sfo.category_snapshot),
        'categoryName', sfo.category_label_snapshot,
        'itemType', sfo.item_type_snapshot,
        'quantity', sfo.quantity,
        'source', sfo.source,
        'createdAt', sfo.created_at,
        'updatedAt', sfo.updated_at
      ) order by sfo.created_at asc, sfo.food_item_id asc)
      from public.session_food_orders sfo where sfo.session_id = s.id
    ), '[]'::jsonb),
    'billingDraft', public.rd_session_billing_draft_json(s.id),
    'sessionBill', (
      select public.rd_session_bill_json(sb.id)
      from public.session_bills sb
      where sb.session_id = s.id
      limit 1
    ),
    'pendingFoodBill', (
      select public.rd_session_pending_food_bill_json(sp.id)
      from public.session_pending_food_bills sp
      where sp.session_id = s.id
      limit 1
    ),
    'hasUnbilledFood', public.rd_session_has_unbilled_food(s.id),
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  from public.sessions s
  join public.stations st on st.id = s.station_id
  where s.id = p_session_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$billing$;

-- ==============================================================================
-- 5. Update rd_apply_mutation to lock `destinations` & dispatch transfer_session_group
-- ==============================================================================

create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamp with time zone default null::timestamp with time zone
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_now timestamptz := now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_duration integer;
  v_session public.sessions%rowtype;
  v_session_close timestamptz;
  v_effective_end timestamptz;
  v_hard_end timestamptz;
  v_lock_station_ids text[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  v_booking_id := nullif(btrim(coalesce(v_payload->>'bookingId', '')), '');
  v_group_id := nullif(btrim(coalesce(v_payload->>'groupId', '')), '');

  -- Canonical sorted station lock acquisition across all involved stations
  -- (including `destinations` for multi-setup split/transfer) preventing lock deadlocks.
  with raw_station_ids as (
    select nullif(btrim(coalesce(v_payload->>'stationId', '')), '') as station_id
    union all
    select nullif(btrim(coalesce(v_payload->>'targetStationId', '')), '') as station_id
    union all
    select s.station_id
    from public.sessions s
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.sessions s
    join public.bookings b on b.id = s.booking_id
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.bookings b
    where v_booking_id is not null and b.id = v_booking_id
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'assignments') = 'array' then v_payload->'assignments'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'destinations') = 'array' then v_payload->'destinations'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select b.station_id
    from public.bookings b
    where p_operation = 'reschedule_booking_group'
      and v_group_id is not null
      and b.group_id = v_group_id
  )
  select array_agg(distinct station_id order by station_id asc)
  into v_lock_station_ids
  from raw_station_ids
  where station_id is not null;

  if array_length(v_lock_station_ids, 1) is not null then
    perform 1
    from public.stations st
    where st.id = any(v_lock_station_ids)
    order by st.id asc
    for update;
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation in ('change_player_count', 'change_players') then
    return public.rd_change_session_player_count(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'transfer_session_group' then
    return public.rd_transfer_session_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(v_payload->>'durationMinutes', '') is not null then
    v_duration := (v_payload->>'durationMinutes')::integer;
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;
  end if;

  if p_operation in ('create_booking', 'update_booking') then
    perform public.rd_enforce_booking_food_pricing_guard(p_operation, v_payload, p_mutation_id);
  end if;

  if p_operation = 'end_session'
     and coalesce((v_payload->>'allowUnbilledFoodAutoClose')::boolean, false) then
    select * into v_session
    from public.sessions
    where id = v_session_id;

    if found and v_session.status in ('active', 'paused') then
      v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_now >= v_session_close then
        perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
      elsif v_session.mode <> 'OPEN_TIMER' then
        if v_session.booking_id is not null and v_session.actual_start_time < v_session.start_time then
          v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
        else
          v_effective_end := coalesce(v_session.current_end_time, v_session.end_time);
        end if;
        if v_effective_end is not null then
          v_hard_end := least(v_effective_end + interval '10 minutes', v_session_close);
          if v_now >= v_hard_end then
            perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
          end if;
        end if;
      end if;
    end if;
  end if;

  v_result := public.rd_apply_mutation_core(
    p_operation,
    v_payload,
    p_mutation_id,
    p_client_timestamp
  );
  perform set_config('rd_session_bill.closure_mode', '', true);
  return v_result;
exception
  when others then
    perform set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$function$;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
