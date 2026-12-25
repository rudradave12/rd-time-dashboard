-- ==============================================================================
-- Migration: 20261225060001_rd_firebase_staff_uid_allowlist_hardening.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible local record matching production authorization architecture:
--   - Schema: `rd_internal` (non-exposed, revoked from public/anon/authenticated)
--   - Table: `rd_internal.firebase_staff_allowlist`
--   - Active UIDs configured in production:
--       * 2fLjhPl6w4fFrma1g5pSIH3xepD3 (Main Admin)
--       * 6ZLSMy8YlkOLRXQUeXMKpS458Q13 (Admin 2)
--       * WzebEkJzcSWHjTqi1nk48Q7uPN02 (Staff)
--
-- NOTE: Exact live DDL could not be dumped from this workspace container (no
-- psql / supabase CLI / DB credentials). Reconcile with `pg_dump` before any
-- future clean-database replay.
-- ==============================================================================

begin;

create schema if not exists rd_internal;
revoke all on schema rd_internal from public, anon, authenticated;
grant usage on schema rd_internal to service_role;

create table if not exists rd_internal.firebase_staff_allowlist (
  firebase_uid text primary key check (length(btrim(firebase_uid)) between 1 and 128),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  notes text
);

alter table rd_internal.firebase_staff_allowlist enable row level security;
alter table rd_internal.firebase_staff_allowlist force row level security;
revoke all on table rd_internal.firebase_staff_allowlist from public, anon, authenticated;
grant select, insert, update, delete on table rd_internal.firebase_staff_allowlist to service_role;

insert into rd_internal.firebase_staff_allowlist (firebase_uid, active, notes)
values
  ('2fLjhPl6w4fFrma1g5pSIH3xepD3', true, 'Main Admin'),
  ('6ZLSMy8YlkOLRXQUeXMKpS458Q13', true, 'Admin 2'),
  ('WzebEkJzcSWHjTqi1nk48Q7uPN02', true, 'Staff')
on conflict (firebase_uid) do nothing;

create or replace function public.is_rd_firebase_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    auth.role() = 'authenticated'
    and auth.jwt() ->> 'iss' = 'https://securetoken.google.com/rd-time-management-web'
    and auth.jwt() ->> 'aud' = 'rd-time-management-web'
    and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') <> 'anonymous'
    and nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '') is not null
    and exists (
      select 1
      from rd_internal.firebase_staff_allowlist a
      where a.firebase_uid = btrim(auth.jwt() ->> 'sub')
        and a.active is true
    );
$$;

revoke all on function public.is_rd_firebase_staff() from public, anon;
grant execute on function public.is_rd_firebase_staff() to authenticated, service_role;

commit;
