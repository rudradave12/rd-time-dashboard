-- RD Dashboard Google Sheets sync metadata.
--
-- The Edge Function records only safe operational status here so the staff
-- Settings screen can accurately show automatic backup health without ever
-- receiving Google credentials.

begin;

create table public.backup_sync_state (
  id text primary key check (id = 'google-sheets'),
  configured boolean not null default false,
  include_customer_phone boolean not null default false,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table public.backup_sync_state enable row level security;
revoke all on table public.backup_sync_state from anon, authenticated;

create trigger backup_sync_state_set_updated_at
before update on public.backup_sync_state
for each row execute function public.set_updated_at();

create or replace function public.rd_set_backup_sync_state(
  p_configured boolean,
  p_include_customer_phone boolean default false,
  p_last_error text default null,
  p_mark_success boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' then
    raise exception 'Backup status updates are reserved for the service role.' using errcode = '42501';
  end if;

  insert into public.backup_sync_state (
    id, configured, include_customer_phone, last_attempt_at, last_success_at, last_error
  ) values (
    'google-sheets',
    coalesce(p_configured, false),
    coalesce(p_include_customer_phone, false),
    now(),
    case when coalesce(p_mark_success, false) then now() else null end,
    case when coalesce(p_mark_success, false) then null else nullif(left(coalesce(p_last_error, ''), 1000), '') end
  ) on conflict (id) do update set
    configured = excluded.configured,
    include_customer_phone = excluded.include_customer_phone,
    last_attempt_at = excluded.last_attempt_at,
    last_success_at = case when coalesce(p_mark_success, false) then now() else public.backup_sync_state.last_success_at end,
    last_error = case
      when coalesce(p_mark_success, false) then null
      else nullif(left(coalesce(p_last_error, ''), 1000), '')
    end;
end;
$$;

revoke all on function public.rd_set_backup_sync_state(boolean, boolean, text, boolean) from public;
grant execute on function public.rd_set_backup_sync_state(boolean, boolean, text, boolean) to service_role;

create or replace function public.rd_backup_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when public.is_rd_firebase_staff() then jsonb_build_object(
    'pendingCount', (select count(*) from public.backup_events where status in ('PENDING', 'FAILED', 'PROCESSING')),
    'lastSyncedAt', coalesce(
      (select last_success_at from public.backup_sync_state where id = 'google-sheets'),
      (select max(synced_at) from public.backup_events)
    ),
    'lastError', coalesce(
      (select last_error from public.backup_sync_state where id = 'google-sheets'),
      (select (array_agg(last_error order by last_attempt desc) filter (where last_error is not null))[1] from public.backup_events)
    ),
    'retryAttempts', coalesce((select max(attempt_count) from public.backup_events), 0),
    'configured', coalesce((select configured from public.backup_sync_state where id = 'google-sheets'), false),
    'includeCustomerPhone', coalesce((select include_customer_phone from public.backup_sync_state where id = 'google-sheets'), false)
  ) else null end;
$$;

revoke all on function public.rd_backup_status() from public;
grant execute on function public.rd_backup_status() to authenticated;

commit;
