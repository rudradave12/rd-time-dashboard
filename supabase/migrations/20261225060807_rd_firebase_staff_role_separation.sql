-- ==============================================================================
-- Migration: 20261225060807_rd_firebase_staff_role_separation.sql
-- STATUS: ALREADY APPLIED REMOTELY ON rd-time-webapp (dlswlqfmxmcbqtdzsfjf).
-- DO NOT REAPPLY TO PRODUCTION.
--
-- Reproducible local record adding `account_role` ('admin' | 'staff') to
-- `rd_internal.firebase_staff_allowlist` and exposing `public.is_rd_firebase_admin()`.
-- Application roles stay separate from Firebase's technical JWT claim
-- (`role: 'authenticated'`), which must never be overwritten with admin/staff.
-- ==============================================================================

begin;

alter table rd_internal.firebase_staff_allowlist
  add column if not exists account_role text not null default 'staff';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'rd_internal.firebase_staff_allowlist'::regclass
      and conname = 'firebase_staff_allowlist_account_role_check'
  ) then
    alter table rd_internal.firebase_staff_allowlist
      add constraint firebase_staff_allowlist_account_role_check
      check (account_role in ('admin', 'staff'));
  end if;
end $$;

update rd_internal.firebase_staff_allowlist
set account_role = 'admin'
where firebase_uid in (
  '2fLjhPl6w4fFrma1g5pSIH3xepD3', -- Main Admin
  '6ZLSMy8YlkOLRXQUeXMKpS458Q13'  -- Admin 2
);

update rd_internal.firebase_staff_allowlist
set account_role = 'staff'
where firebase_uid = 'WzebEkJzcSWHjTqi1nk48Q7uPN02'; -- Staff

create or replace function public.is_rd_firebase_admin()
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
      and a.account_role = 'admin'
  );
$$;

revoke all on function public.is_rd_firebase_admin() from public, anon;
grant execute on function public.is_rd_firebase_admin() to authenticated, service_role;

commit;
