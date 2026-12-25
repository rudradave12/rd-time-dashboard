-- ==============================================================================
-- Migration: 20261225083228_rd_firebase_current_account_role_rpc.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible local record adding `public.rd_get_current_firebase_role()`,
-- which returns the calling verified Firebase user's own `account_role`
-- ('admin' | 'staff') or NULL if unapproved/inactive. Accepts NO caller-supplied
-- UID or role argument.
-- ==============================================================================

begin;

create or replace function public.rd_get_current_firebase_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select a.account_role
  from rd_internal.firebase_staff_allowlist a
  where a.firebase_uid = rd_internal.current_verified_firebase_uid()
    and a.active is true
  limit 1;
$$;

revoke all on function public.rd_get_current_firebase_role() from public, anon;
grant execute on function public.rd_get_current_firebase_role() to authenticated, service_role;

commit;
