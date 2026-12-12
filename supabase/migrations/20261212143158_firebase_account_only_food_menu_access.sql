begin;

-- Firebase Auth is the sole application identity for food-menu management.
-- Supabase's technical Postgres role must still be "authenticated" so that
-- PostgREST maps Firebase JWTs to the authenticated database role.
create or replace function public.rd_require_food_menu_firebase_account()
returns text
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_uid text;
begin
  if auth.role() = 'service_role' then
    return coalesce(nullif(btrim(auth.jwt()->>'sub'), ''), 'service_role');
  end if;

  if auth.role() <> 'authenticated'
     or auth.jwt()->>'iss' <> 'https://securetoken.google.com/rd-time-management-web'
     or auth.jwt()->>'aud' <> 'rd-time-management-web' then
    raise exception 'A valid signed-in Firebase account from the RD Dashboard Firebase project is required.'
      using errcode = '42501';
  end if;

  v_uid := nullif(btrim(auth.jwt()->>'sub'), '');
  if v_uid is null then
    raise exception 'A verified Firebase account UID is required.'
      using errcode = '42501';
  end if;

  return v_uid;
end;
$function$;

revoke all on function public.rd_require_food_menu_firebase_account() from public, anon, authenticated;
grant execute on function public.rd_require_food_menu_firebase_account() to service_role;

-- No Owner/Admin provisioning table or menu roles: authenticated Firebase
-- accounts for this configured Firebase project can manage the catalogue.
create or replace function public.rd_get_food_menu_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_uid text;
begin
  v_uid := public.rd_require_food_menu_firebase_account();

  return jsonb_build_object(
    'uid', v_uid,
    'authProvider', 'FIREBASE',
    'authenticated', true,
    'canManageMenu', true,
    'canManageAdmins', false
  );
end;
$function$;

revoke all on function public.rd_get_food_menu_access() from public, anon;
grant execute on function public.rd_get_food_menu_access() to authenticated, service_role;

-- Ensure the catalog read endpoint uses the same Firebase-project-only check.
do $$
declare
  v_oid oid := to_regprocedure('public.rd_food_menu_list_catalog(boolean)');
  v_def text;
begin
  if v_oid is null then
    raise exception 'Expected rd_food_menu_list_catalog(boolean) function was not found.';
  end if;

  v_def := pg_get_functiondef(v_oid);
  if position('public.rd_pos_require_staff()' in v_def) = 0 then
    raise exception 'Unexpected rd_food_menu_list_catalog definition; refusing to patch blindly.';
  end if;

  v_def := replace(
    v_def,
    'public.rd_pos_require_staff()',
    'public.rd_require_food_menu_firebase_account()'
  );
  execute v_def;
end $$;

-- Remove the role checks from each existing menu mutation RPC without
-- rewriting their validation, transaction, audit, or archival logic.
do $$
declare
  v_oid oid;
  v_def text;
  v_name text;
  v_count integer := 0;
  v_names text[] := array[
    'rd_food_menu_save_category',
    'rd_food_menu_archive_category',
    'rd_food_menu_save_item',
    'rd_food_menu_archive_item'
  ];
begin
  foreach v_name in array v_names loop
    v_oid := case v_name
      when 'rd_food_menu_save_category' then to_regprocedure('public.rd_food_menu_save_category(jsonb)')
      when 'rd_food_menu_archive_category' then to_regprocedure('public.rd_food_menu_archive_category(jsonb)')
      when 'rd_food_menu_save_item' then to_regprocedure('public.rd_food_menu_save_item(jsonb)')
      when 'rd_food_menu_archive_item' then to_regprocedure('public.rd_food_menu_archive_item(jsonb)')
    end;

    if v_oid is null then
      raise exception 'Expected menu mutation RPC % was not found.', v_name;
    end if;

    v_def := pg_get_functiondef(v_oid);

    if position('public.rd_require_food_menu_admin()' in v_def) = 0
       or position('public.rd_get_food_menu_role()' in v_def) = 0 then
      raise exception 'Unexpected authorization code in %; refusing to patch blindly.', v_name;
    end if;

    v_def := replace(
      v_def,
      'public.rd_require_food_menu_admin()',
      'public.rd_require_food_menu_firebase_account()'
    );
    v_def := replace(
      v_def,
      'public.rd_get_food_menu_role()',
      '''FIREBASE_ACCOUNT'''
    );

    execute v_def;
    v_count := v_count + 1;
  end loop;

  if v_count <> 4 then
    raise exception 'Expected to update 4 menu mutation RPCs; updated %.', v_count;
  end if;
end $$;

-- Retain previous audit values for historical compatibility and record future
-- changes as FIREBASE_ACCOUNT rather than an Owner/Admin role.
alter table public.rd_food_menu_audit
  drop constraint if exists rd_food_menu_audit_actor_role_check;

alter table public.rd_food_menu_audit
  add constraint rd_food_menu_audit_actor_role_check
  check (actor_role in ('OWNER', 'ADMIN', 'FIREBASE_ACCOUNT', 'SERVICE_ROLE'));

-- Remove the obsolete role-management RPC and its authorization helpers.
revoke all on function public.rd_food_menu_upsert_admin(jsonb) from public, anon, authenticated;
drop function if exists public.rd_food_menu_upsert_admin(jsonb);
drop function if exists public.rd_require_food_menu_owner();
drop function if exists public.rd_get_food_menu_role();
drop function if exists public.rd_require_food_menu_admin();

-- The table was verified empty. No category, item, price, bill, order,
-- booking, session, or audit data is deleted by this operation.
drop table if exists public.rd_food_menu_admins;

notify pgrst, 'reload schema';
commit;
