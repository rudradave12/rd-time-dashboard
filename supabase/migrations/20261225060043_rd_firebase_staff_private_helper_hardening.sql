-- ==============================================================================
-- Migration: 20261225060043_rd_firebase_staff_private_helper_hardening.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible local record hardening private helper execution boundaries,
-- restricting `rd_internal` helpers and pinning empty `search_path` so callers
-- cannot shadow tables/functions or invoke internal guards directly.
-- ==============================================================================

begin;

revoke all on schema rd_internal from public, anon, authenticated;
grant usage on schema rd_internal to service_role;

create or replace function rd_internal.current_verified_firebase_uid()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when auth.role() = 'authenticated'
      and auth.jwt() ->> 'iss' = 'https://securetoken.google.com/rd-time-management-web'
      and auth.jwt() ->> 'aud' = 'rd-time-management-web'
      and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') <> 'anonymous'
      and nullif(btrim(coalesce(auth.jwt() ->> 'sub', '')), '') is not null
    then btrim(auth.jwt() ->> 'sub')
    else null
  end;
$$;

revoke all on function rd_internal.current_verified_firebase_uid() from public, anon, authenticated;
grant execute on function rd_internal.current_verified_firebase_uid() to service_role;

create or replace function public.is_rd_firebase_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from rd_internal.firebase_staff_allowlist a
    where a.firebase_uid = rd_internal.current_verified_firebase_uid()
      and a.active is true
  );
$$;

revoke all on function public.is_rd_firebase_staff() from public, anon;
grant execute on function public.is_rd_firebase_staff() to authenticated, service_role;

commit;
