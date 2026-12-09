-- RD Dashboard cloud-first schema.
--
-- This migration is intentionally additive and has no connection to the
-- existing SQLite file. Apply it to Supabase only after a verified SQLite
-- backup exists and the Firebase third-party-auth integration is configured.
--
-- All timestamps are stored as timestamptz and interpreted by the UI in
-- Asia/Kolkata. No pricing, billing, revenue, or payment data is introduced.

begin;

create extension if not exists pgcrypto;

-- ===========================================================================
-- Operational inventory
-- ===========================================================================

create table public.setup_types (
  id text primary key,
  title text not null,
  platform text not null,
  display_size text not null,
  allowed_player_counts smallint[] not null check (cardinality(allowed_player_counts) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.stations (
  id text primary key,
  setup_type_id text not null references public.setup_types(id) on update cascade,
  name text not null,
  label text not null,
  type text not null,
  category text not null,
  tier text,
  status text not null default 'available'
    check (status in ('available', 'active', 'maintenance')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One group can hold multiple advance bookings, one for each selected setup.
create table public.booking_groups (
  id text primary key,
  name text not null,
  customer_name text not null default 'Customer',
  customer_phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.bookings (
  id text primary key,
  group_id text references public.booking_groups(id) on delete set null,
  group_name text,
  station_id text not null references public.stations(id),
  -- These are immutable display snapshots so a historical record remains
  -- readable if inventory metadata is ever renamed in the future.
  setup_type_id text not null references public.setup_types(id),
  setup_title text not null,
  platform text not null,
  player_count smallint not null check (player_count > 0),
  customer_name text not null default 'Customer',
  customer_phone text,
  mode text not null default 'FIXED' check (mode in ('FIXED', 'OPEN_TIMER')),
  scheduled_date date not null,
  scheduled_start_time timestamptz not null,
  scheduled_end_time timestamptz,
  duration_minutes integer not null check (duration_minutes >= 0),
  status text not null default 'SCHEDULED'
    check (status in ('SCHEDULED', 'READY', 'ACTIVE', 'COMPLETED', 'CANCELLED')),
  actual_start_time timestamptz,
  start_method text check (start_method in ('MANUAL', 'AUTO')),
  session_id text,
  cancelled_at timestamptz,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (mode = 'OPEN_TIMER' and scheduled_end_time is null)
    or (mode = 'FIXED' and scheduled_end_time is not null)
  )
);

create table public.sessions (
  id text primary key,
  station_id text not null references public.stations(id),
  setup_type_id text not null references public.setup_types(id),
  setup_title text not null,
  platform text not null,
  tier text,
  player_count smallint not null check (player_count > 0),
  initial_player_count smallint not null check (initial_player_count > 0),
  mode text not null default 'FIXED' check (mode in ('FIXED', 'OPEN_TIMER')),
  planned_duration_minutes integer not null default 0 check (planned_duration_minutes >= 0),
  start_time timestamptz not null,
  end_time timestamptz,
  actual_start_time timestamptz not null,
  current_end_time timestamptz,
  final_end_time timestamptz,
  is_paused boolean not null default false,
  current_pause_start timestamptz,
  total_pause_seconds integer not null default 0 check (total_pause_seconds >= 0),
  status text not null default 'active'
    check (status in ('active', 'paused', 'completed', 'cancelled')),
  customer_name text not null default 'Customer',
  customer_phone text,
  booking_id text references public.bookings(id) on delete set null,
  group_id text references public.booking_groups(id) on delete set null,
  start_method text not null default 'MANUAL' check (start_method in ('MANUAL', 'AUTO')),
  completed_at timestamptz,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (mode = 'OPEN_TIMER' and current_end_time is null)
    or (mode = 'FIXED' and current_end_time is not null)
  )
);

alter table public.bookings
  add constraint bookings_session_id_fkey
  foreign key (session_id) references public.sessions(id) on delete set null
  deferrable initially deferred;

create table public.session_extensions (
  id text primary key,
  session_id text not null references public.sessions(id) on delete cascade,
  added_minutes integer not null check (added_minutes in (30, 60, 90)),
  created_at timestamptz not null default now()
);

create table public.session_pause_intervals (
  id text primary key,
  session_id text not null references public.sessions(id) on delete cascade,
  paused_at timestamptz not null,
  resumed_at timestamptz,
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  created_at timestamptz not null default now(),
  check (resumed_at is null or resumed_at >= paused_at)
);

create unique index session_one_open_pause_interval
  on public.session_pause_intervals(session_id)
  where resumed_at is null;

create table public.session_player_changes (
  id text primary key,
  session_id text not null references public.sessions(id) on delete cascade,
  delta smallint not null check (delta <> 0),
  new_player_count smallint not null check (new_player_count > 0),
  changed_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.display_profiles (
  id text primary key,
  name text not null,
  selected_station_ids text[] not null default '{}'::text[],
  show_upcoming boolean not null default true,
  layout_mode text not null default 'board'
    check (layout_mode in ('board', 'compact', 'focus')),
  updated_at timestamptz not null default now()
);

-- Durable idempotency receipts for queued browser mutations. A repeated
-- mutation_id returns the original result instead of creating a second record.
create table public.mutation_receipts (
  mutation_id text primary key,
  entity_type text not null,
  entity_id text,
  operation text not null,
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  actor_uid text not null,
  client_timestamp timestamptz,
  applied_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Conflicts detected when an offline client reconnects are retained until the
-- existing Conflict page resolves them through reschedule, cancel, or transfer.
create table public.sync_conflicts (
  id text primary key default ('conf_' || replace(gen_random_uuid()::text, '-', '')),
  mutation_id text references public.mutation_receipts(mutation_id) on delete set null,
  entity_type text not null,
  entity_id text,
  conflict_type text not null,
  local_payload jsonb not null default '{}'::jsonb,
  authoritative_payload jsonb not null default '{}'::jsonb,
  status text not null default 'OPEN' check (status in ('OPEN', 'RESOLVED', 'DISMISSED')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text
);

-- Google Sheets is a backup/reporting destination only. This queue is owned by
-- server-side Supabase Edge Functions and is never writable by the browser.
create table public.backup_events (
  backup_event_id text primary key,
  entity_id text not null,
  entity_type text not null,
  event_type text not null,
  event_at timestamptz not null,
  event_payload jsonb not null default '{}'::jsonb,
  month smallint not null check (month between 1 and 12),
  year integer not null check (year between 2020 and 2200),
  status text not null default 'PENDING' check (status in ('PENDING', 'PROCESSING', 'SYNCED', 'FAILED')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempt timestamptz,
  last_error text,
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index bookings_station_time_idx
  on public.bookings(station_id, scheduled_start_time, scheduled_end_time)
  where status in ('SCHEDULED', 'READY', 'ACTIVE');
create index bookings_group_idx on public.bookings(group_id);
create index bookings_status_start_idx on public.bookings(status, scheduled_start_time);
create index sessions_station_status_idx on public.sessions(station_id, status);
create index sessions_history_idx on public.sessions(status, completed_at desc nulls last);
create index sessions_booking_idx on public.sessions(booking_id);
create index session_extensions_session_idx on public.session_extensions(session_id, created_at);
create index session_pause_session_idx on public.session_pause_intervals(session_id, paused_at);
create index session_player_changes_session_idx on public.session_player_changes(session_id, changed_at);
create index mutation_receipts_entity_idx on public.mutation_receipts(entity_type, entity_id, applied_at desc);
create index sync_conflicts_status_idx on public.sync_conflicts(status, created_at desc);
create index backup_events_ready_idx on public.backup_events(status, event_at, created_at);

-- ===========================================================================
-- Fixed shop inventory (no 50-inch PS4 is created)
-- ===========================================================================

insert into public.setup_types (id, title, platform, display_size, allowed_player_counts)
values
  ('tv32_ps4', '32" TV • PS4', 'PS4', '32"', array[1]::smallint[]),
  ('tv50_ps5', '50" TV • PS5', 'PS5', '50"', array[1, 2]::smallint[]),
  ('tv65_ps5', '65" TV • PS5', 'PS5', '65"', array[1, 2, 3, 4]::smallint[]),
  ('pc_reg', 'PC Arena • Regular', 'PC', '27"', array[1]::smallint[]),
  ('pc_pro', 'PC Arena • Pro', 'PC', '27"', array[1]::smallint[])
on conflict (id) do nothing;

insert into public.stations (id, setup_type_id, name, label, type, category, tier)
values
  ('32-ps4-a', 'tv32_ps4', '32 A PS4', 'A', 'CONSOLE', '32_ps4', null),
  ('32-ps4-b', 'tv32_ps4', '32 B PS4', 'B', 'CONSOLE', '32_ps4', null),
  ('32-ps4-c', 'tv32_ps4', '32 C PS4', 'C', 'CONSOLE', '32_ps4', null),
  ('32-ps4-d', 'tv32_ps4', '32 D PS4', 'D', 'CONSOLE', '32_ps4', null),
  ('50-ps5-a', 'tv50_ps5', '50 A PS5', 'A', 'CONSOLE', '50_ps5', null),
  ('50-ps5-b', 'tv50_ps5', '50 B PS5', 'B', 'CONSOLE', '50_ps5', null),
  ('65-ps5-a', 'tv65_ps5', '65 A PS5', 'A', 'CONSOLE', '65_ps5', null),
  ('65-ps5-b', 'tv65_ps5', '65 B PS5', 'B', 'CONSOLE', '65_ps5', null),
  ('pc-01', 'pc_reg', 'PRO PC 01', '01', 'PC', 'pc', 'REG'),
  ('pc-02', 'pc_reg', 'PRO PC 02', '02', 'PC', 'pc', 'REG'),
  ('pc-03', 'pc_reg', 'PC 03', '03', 'PC', 'pc', 'REG'),
  ('pc-04', 'pc_reg', 'PC 04', '04', 'PC', 'pc', 'REG'),
  ('pc-05', 'pc_reg', 'PC 05', '05', 'PC', 'pc', 'REG'),
  ('pc-06', 'pc_reg', 'PC 06', '06', 'PC', 'pc', 'REG'),
  ('pc-07', 'pc_pro', 'PC 07', '07', 'PC', 'pc', 'PRO'),
  ('pc-08', 'pc_pro', 'PC 08', '08', 'PC', 'pc', 'PRO')
on conflict (id) do nothing;

insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
values ('default', 'Main Reception Display', '{}'::text[], true, 'board')
on conflict (id) do nothing;

-- ===========================================================================
-- Database invariants
-- ===========================================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Normal application updates leave updated_at unchanged and receive the
  -- authoritative database timestamp. The migration utility explicitly
  -- supplies historical timestamps, which must be retained intact.
  if new.updated_at is not distinct from old.updated_at then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

create or replace function public.refresh_station_status(p_station_id text)
returns void
language sql
set search_path = public
as $$
  update public.stations
  set status = case
    when status = 'maintenance' then 'maintenance'
    when exists (
      select 1 from public.sessions
      where station_id = p_station_id and status in ('active', 'paused')
    ) then 'active'
    else 'available'
  end,
  updated_at = now()
  where id = p_station_id;
$$;

create or replace function public.sessions_refresh_station_status()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform public.refresh_station_status(coalesce(new.station_id, old.station_id));
  if tg_op = 'UPDATE' and new.station_id is distinct from old.station_id then
    perform public.refresh_station_status(old.station_id);
  end if;
  return coalesce(new, old);
end;
$$;

create trigger sessions_update_station_status
after insert or update or delete on public.sessions
for each row execute function public.sessions_refresh_station_status();

create trigger setup_types_set_updated_at
before update on public.setup_types
for each row execute function public.set_updated_at();
create trigger stations_set_updated_at
before update on public.stations
for each row execute function public.set_updated_at();
create trigger booking_groups_set_updated_at
before update on public.booking_groups
for each row execute function public.set_updated_at();
create trigger bookings_set_updated_at
before update on public.bookings
for each row execute function public.set_updated_at();
create trigger sessions_set_updated_at
before update on public.sessions
for each row execute function public.set_updated_at();
create trigger backup_events_set_updated_at
before update on public.backup_events
for each row execute function public.set_updated_at();

-- ===========================================================================
-- Firebase third-party authentication and RLS
-- ===========================================================================
-- Supabase must be configured with Firebase Third-Party Auth for
-- rd-time-management-web. Firebase ID tokens also need role=authenticated,
-- otherwise Supabase assigns the token to the anon database role.

create or replace function public.is_rd_firebase_staff()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    auth.role() = 'authenticated'
    and auth.jwt()->>'iss' = 'https://securetoken.google.com/rd-time-management-web'
    and auth.jwt()->>'aud' = 'rd-time-management-web',
    false
  );
$$;

revoke all on function public.is_rd_firebase_staff() from public;
grant execute on function public.is_rd_firebase_staff() to authenticated;

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;
grant select, insert, update, delete on table
  public.setup_types,
  public.stations,
  public.booking_groups,
  public.bookings,
  public.sessions,
  public.session_extensions,
  public.session_pause_intervals,
  public.session_player_changes,
  public.display_profiles,
  public.mutation_receipts,
  public.sync_conflicts,
  public.backup_events
to authenticated;

do $$
declare
  protected_table text;
begin
  foreach protected_table in array array[
    'setup_types', 'stations', 'booking_groups', 'bookings', 'sessions',
    'session_extensions', 'session_pause_intervals', 'session_player_changes',
    'display_profiles', 'mutation_receipts', 'sync_conflicts', 'backup_events'
  ]
  loop
    execute format('alter table public.%I enable row level security', protected_table);
    execute format('drop policy if exists rd_firebase_staff_only on public.%I', protected_table);
    execute format(
      'create policy rd_firebase_staff_only on public.%I for all to authenticated using ((select public.is_rd_firebase_staff()) is true) with check ((select public.is_rd_firebase_staff()) is true)',
      protected_table
    );
  end loop;
end;
$$;

-- ==========================================================================
-- Public TV payload. It deliberately contains neither customer phone numbers
-- nor customer/group names. Public clients cannot select directly from any
-- operational table because RLS stays enabled.
-- ==========================================================================

create or replace function public.get_public_display()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'profile', (
      select jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'selectedStationIds', p.selected_station_ids,
        'showUpcoming', p.show_upcoming,
        'layoutMode', p.layout_mode,
        'updatedAt', p.updated_at
      )
      from public.display_profiles p
      where p.id = 'default'
    ),
    'sessions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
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
          'endTime', s.end_time,
          'plannedDurationMinutes', s.planned_duration_minutes,
          'durationMinutes', s.planned_duration_minutes,
          'mode', s.mode,
          'currentEndTime', s.current_end_time,
          'finalEndTime', s.final_end_time,
          'isPaused', s.is_paused,
          'currentPauseStart', s.current_pause_start,
          'totalPauseSeconds', s.total_pause_seconds,
          'status', s.status,
          'customerName', 'Customer',
          'startMethod', s.start_method,
          'bookingId', s.booking_id,
          'groupId', s.group_id,
          'extensions', '[]'::jsonb,
          'playerChanges', '[]'::jsonb,
          'pauseIntervals', '[]'::jsonb,
          'createdAt', s.created_at,
          'updatedAt', s.updated_at
        ) order by s.actual_start_time asc, s.station_id asc
      )
      from public.sessions s
      join public.stations st on st.id = s.station_id
      where s.status in ('active', 'paused')
    ), '[]'::jsonb),
    'upcomingBookings', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'stationId', b.station_id,
          'stationName', st.name,
          'stationLabel', st.label,
          'setupTypeId', b.setup_type_id,
          'setupTitle', b.setup_title,
          'platform', b.platform,
          'playerCount', b.player_count,
          'customerName', 'Booking',
          'scheduledDate', b.scheduled_date,
          'scheduledStartTime', b.scheduled_start_time,
          'scheduledEndTime', b.scheduled_end_time,
          'durationMinutes', b.duration_minutes,
          'status', b.status,
          'startMethod', b.start_method,
          'sessionId', b.session_id,
          'createdAt', b.created_at,
          'updatedAt', b.updated_at
        ) order by b.scheduled_start_time asc
      )
      from public.bookings b
      join public.stations st on st.id = b.station_id
      where b.status in ('SCHEDULED', 'READY')
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_public_display() from public;
grant execute on function public.get_public_display() to anon, authenticated;

-- Realtime emits meaningful table changes only. Timers stay timestamp-based
-- in the browser; no per-second writes or broadcasts are needed.
do $$
declare
  realtime_table text;
begin
  foreach realtime_table in array array[
    'bookings', 'sessions', 'session_extensions', 'session_pause_intervals',
    'session_player_changes', 'display_profiles', 'sync_conflicts'
  ]
  loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', realtime_table);
    exception when duplicate_object then
      null;
    end;
  end loop;
end;
$$;

commit;
