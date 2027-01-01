-- ==============================================================================
-- MIGRATION: 20270101120000_rd_security_gate_hardening.sql
-- Purpose:
--   Forward-only local security hardening identified during Final Release Gate
--   audit (not yet applied to production):
--     1. Close the unguarded `authenticated` execute gap on
--        `public.rd_session_has_unbilled_food(text)` introduced when it was
--        broadened in 20261227150000: enforce fail-closed staff/service_role
--        check inside the function body and revoke direct `authenticated`
--        execute (internal SECURITY DEFINER callers still invoke it cleanly).
--     2. Enforce upfront `rd_internal.require_rd_admin()` before row locking
--        or duplicate-name probing inside the four food-menu admin write RPCs
--        (`rd_food_menu_save_category`, `rd_food_menu_save_item`,
--        `rd_food_menu_archive_category`, `rd_food_menu_archive_item`) while
--        retaining table-level triggers as defense-in-depth, pin
--        `SET search_path = ''`, and replace deprecated `auth.role()`.
--     3. Pin `SET search_path = ''` cleanly on `rd_food_catalog_version()`,
--        `rd_backup_status()`, and `rd_session_billing_require_staff()` with
--        explicit `pg_catalog.` / `public.` qualification and JWT role checks.
-- ==============================================================================

begin;

create or replace function public.rd_food_catalog_version()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'food-cat-' ||
    pg_catalog.md5(
      coalesce((
        select pg_catalog.string_agg(
          c.id || ':' || c.name || ':' || c.sort_order || ':' || c.is_active || ':' || pg_catalog.date_part('epoch', c.updated_at)::text,
          '|' order by c.id
        )
        from public.pos_food_categories c
      ), '') || '::' ||
      coalesce((
        select pg_catalog.string_agg(
          f.id || ':' || f.display_name || ':' || f.category_id || ':' || f.item_type || ':' || coalesce(f.price_inr::text, 'null') || ':' || f.sort_order || ':' || f.is_active || ':' || pg_catalog.date_part('epoch', f.updated_at)::text,
          '|' order by f.id
        )
        from public.pos_food_items f
      ), '')
    );
$$;

revoke all on function public.rd_food_catalog_version() from public, anon, authenticated;
grant execute on function public.rd_food_catalog_version() to service_role;

create or replace function public.rd_food_menu_save_category(p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_actor_role text;
  v_id text;
  v_name text;
  v_sort_order integer;
  v_is_active boolean;
  v_existing public.pos_food_categories%rowtype;
  v_base_slug text;
  v_candidate text;
  v_suffix integer := 1;
  v_before jsonb := null;
  v_after jsonb;
  v_now timestamptz := pg_catalog.now();
begin
  v_actor := rd_internal.require_rd_admin();
  v_actor_role := case
    when coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') = 'service_role'
      then 'SERVICE_ROLE'
    else 'FIREBASE_ACCOUNT'
  end;

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Category payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'id', '')), '');
  v_name := pg_catalog.btrim(coalesce(p_payload ->> 'name', ''));
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 80 then
    raise exception 'Category name must be between 1 and 80 characters.' using errcode = '22023';
  end if;

  v_sort_order := public.rd_pos_parse_json_int(
    coalesce(p_payload -> 'sortOrder', pg_catalog.to_jsonb(1)),
    'sortOrder'
  );
  if v_sort_order < 0 or v_sort_order > 9999 then
    raise exception 'Category sortOrder must be between 0 and 9999.' using errcode = '22023';
  end if;

  v_is_active := coalesce((p_payload ->> 'isActive')::boolean, true);

  if v_id is not null then
    select * into v_existing from public.pos_food_categories where id = v_id for update;
    if not found then
      raise exception 'Food category "%" not found.', v_id using errcode = '22023';
    end if;
    v_before := pg_catalog.row_to_json(v_existing)::jsonb;

    if v_is_active and exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(c.name)) = pg_catalog.lower(v_name)
        and c.id <> v_existing.id
    ) then
      raise exception 'Another active category named "%" already exists.', v_name using errcode = '23505';
    end if;

    update public.pos_food_categories
    set name = v_name,
        sort_order = v_sort_order,
        is_active = v_is_active,
        updated_at = v_now
    where id = v_existing.id
    returning * into v_existing;

    update public.pos_food_items
    set category_label = v_existing.name,
        category = public.rd_food_compat_category(v_existing.id, v_existing.name),
        updated_at = v_now
    where category_id = v_existing.id;
  else
    if v_is_active and exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(c.name)) = pg_catalog.lower(v_name)
    ) then
      raise exception 'An active category named "%" already exists.', v_name using errcode = '23505';
    end if;

    v_base_slug := public.rd_food_slugify(v_name);
    v_candidate := v_base_slug;
    while exists (select 1 from public.pos_food_categories where id = v_candidate) loop
      v_suffix := v_suffix + 1;
      v_candidate := v_base_slug || '_' || v_suffix;
    end loop;

    insert into public.pos_food_categories (id, name, sort_order, is_active)
    values (v_candidate, v_name, v_sort_order, v_is_active)
    returning * into v_existing;
  end if;

  v_after := pg_catalog.row_to_json(v_existing)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_before is null then 'CATEGORY_CREATED' else 'CATEGORY_UPDATED' end,
    'CATEGORY', v_existing.id, v_before, v_after
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'category', pg_catalog.jsonb_build_object(
      'id', v_existing.id,
      'name', v_existing.name,
      'sortOrder', v_existing.sort_order,
      'isActive', v_existing.is_active,
      'createdAtIso', v_existing.created_at,
      'updatedAtIso', v_existing.updated_at
    ),
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

revoke all on function public.rd_food_menu_save_category(jsonb) from public, anon;
grant execute on function public.rd_food_menu_save_category(jsonb) to authenticated, service_role;

create or replace function public.rd_food_menu_archive_category(p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_actor_role text;
  v_id text;
  v_restore boolean := false;
  v_reassign_id text;
  v_archive_items_too boolean := false;
  v_cat public.pos_food_categories%rowtype;
  v_target public.pos_food_categories%rowtype;
  v_item_count integer := 0;
  v_before jsonb;
  v_after jsonb;
  v_now timestamptz := pg_catalog.now();
begin
  v_actor := rd_internal.require_rd_admin();
  v_actor_role := case
    when coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') = 'service_role'
      then 'SERVICE_ROLE'
    else 'FIREBASE_ACCOUNT'
  end;

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'id', '')), '');
  if v_id is null then
    raise exception 'Category id is required.' using errcode = '22023';
  end if;

  v_restore := coalesce((p_payload ->> 'restore')::boolean, false);
  v_reassign_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'reassignToCategoryId', '')), '');
  v_archive_items_too := coalesce((p_payload ->> 'archiveItemsToo')::boolean, false);

  select * into v_cat from public.pos_food_categories where id = v_id for update;
  if not found then
    raise exception 'Food category "%" not found.', v_id using errcode = '22023';
  end if;
  v_before := pg_catalog.row_to_json(v_cat)::jsonb;

  if v_restore then
    if exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(c.name)) = pg_catalog.lower(pg_catalog.btrim(v_cat.name))
        and c.id <> v_cat.id
    ) then
      raise exception 'Another active category already uses the name "%". Rename before restoring.', v_cat.name
        using errcode = '23505';
    end if;

    update public.pos_food_categories
    set is_active = true, updated_at = v_now
    where id = v_cat.id
    returning * into v_cat;
  else
    select pg_catalog.count(*)::integer into v_item_count
    from public.pos_food_items f
    where f.category_id = v_cat.id
      and f.is_active = true;

    if v_item_count > 0 then
      if v_reassign_id is not null then
        if v_reassign_id = v_cat.id then
          raise exception 'Cannot reassign items back to the category being archived.' using errcode = '22023';
        end if;
        select * into v_target from public.pos_food_categories where id = v_reassign_id and is_active = true;
        if not found then
          raise exception 'Reassignment target category "%" must be active.', v_reassign_id using errcode = '22023';
        end if;

        update public.pos_food_items
        set category_id = v_target.id,
            category_label = v_target.name,
            category = public.rd_food_compat_category(v_target.id, v_target.name),
            updated_at = v_now
        where category_id = v_cat.id;
      elsif v_archive_items_too then
        update public.pos_food_items
        set is_active = false,
            updated_at = v_now
        where category_id = v_cat.id
          and is_active = true;
      else
        raise exception 'Category "%" still has % active item(s). Reassign items to another active category or confirm archiving them together.',
          v_cat.name, v_item_count using errcode = '22023';
      end if;
    end if;

    update public.pos_food_categories
    set is_active = false, updated_at = v_now
    where id = v_cat.id
    returning * into v_cat;
  end if;

  v_after := pg_catalog.row_to_json(v_cat)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_restore then 'CATEGORY_RESTORED' else 'CATEGORY_ARCHIVED' end,
    'CATEGORY', v_cat.id, v_before, v_after
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

revoke all on function public.rd_food_menu_archive_category(jsonb) from public, anon;
grant execute on function public.rd_food_menu_archive_category(jsonb) to authenticated, service_role;

create or replace function public.rd_food_menu_save_item(p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_actor_role text;
  v_id text;
  v_name text;
  v_category_id text;
  v_item_type text;
  v_is_active boolean;
  v_sort_order integer;
  v_price_inr integer := null;
  v_cat public.pos_food_categories%rowtype;
  v_existing public.pos_food_items%rowtype;
  v_base_slug text;
  v_candidate_id text;
  v_base_code text;
  v_candidate_code text;
  v_suffix integer := 1;
  v_before jsonb := null;
  v_after jsonb;
  v_now timestamptz := pg_catalog.now();
begin
  v_actor := rd_internal.require_rd_admin();
  v_actor_role := case
    when coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') = 'service_role'
      then 'SERVICE_ROLE'
    else 'FIREBASE_ACCOUNT'
  end;

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Food item payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'id', '')), '');
  v_name := pg_catalog.btrim(coalesce(p_payload ->> 'name', ''));
  if pg_catalog.length(v_name) < 1 or pg_catalog.length(v_name) > 100 then
    raise exception 'Item name must be between 1 and 100 characters.' using errcode = '22023';
  end if;

  v_category_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'categoryId', '')), '');
  if v_category_id is null then
    raise exception 'A valid category is required.' using errcode = '22023';
  end if;

  select * into v_cat from public.pos_food_categories where id = v_category_id;
  if not found then
    raise exception 'Category "%" does not exist.', v_category_id using errcode = '22023';
  end if;

  v_item_type := pg_catalog.upper(pg_catalog.btrim(coalesce(p_payload ->> 'itemType', 'FOOD')));
  if v_item_type not in ('FOOD', 'ADD_ON') then
    raise exception 'Item type must be FOOD or ADD_ON.' using errcode = '22023';
  end if;

  v_is_active := coalesce((p_payload ->> 'isActive')::boolean, true);
  if v_is_active and not v_cat.is_active then
    raise exception 'Cannot activate "%" under archived category "%". Activate or choose an active category first.',
      v_name, v_cat.name using errcode = '22023';
  end if;

  if p_payload ? 'priceInr' and pg_catalog.jsonb_typeof(p_payload -> 'priceInr') <> 'null' and pg_catalog.btrim(coalesce(p_payload ->> 'priceInr', '')) <> '' then
    v_price_inr := public.rd_pos_parse_json_int(p_payload -> 'priceInr', 'priceInr');
    if v_price_inr < 1 or v_price_inr > 100000 then
      raise exception 'Price must be a positive whole INR integer between ₹1 and ₹1,00,000.' using errcode = '22023';
    end if;
  elsif v_is_active then
    raise exception 'Active menu items require a positive integer INR price.' using errcode = '22023';
  end if;

  v_sort_order := public.rd_pos_parse_json_int(
    coalesce(p_payload -> 'sortOrder', pg_catalog.to_jsonb(100)),
    'sortOrder'
  );
  if v_sort_order < 0 or v_sort_order > 99999 then
    raise exception 'sortOrder must be between 0 and 99999.' using errcode = '22023';
  end if;

  if v_id is not null then
    select * into v_existing from public.pos_food_items where id = v_id for update;
    if not found then
      raise exception 'Food item "%" not found.', v_id using errcode = '22023';
    end if;
    v_before := pg_catalog.row_to_json(v_existing)::jsonb;

    if v_is_active and exists (
      select 1 from public.pos_food_items f
      where f.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(f.display_name)) = pg_catalog.lower(v_name)
        and f.id <> v_existing.id
    ) then
      raise exception 'Another active menu item named "%" already exists.', v_name using errcode = '23505';
    end if;

    update public.pos_food_items
    set display_name = v_name,
        category_id = v_cat.id,
        category = public.rd_food_compat_category(v_cat.id, v_cat.name),
        category_label = v_cat.name,
        item_type = v_item_type,
        price_inr = v_price_inr,
        sort_order = v_sort_order,
        is_active = v_is_active,
        updated_at = v_now
    where id = v_existing.id
    returning * into v_existing;
  else
    if not v_is_active and v_price_inr is null then
      raise exception 'New items must be active with a valid positive INR price.' using errcode = '22023';
    end if;
    if v_is_active and exists (
      select 1 from public.pos_food_items f
      where f.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(f.display_name)) = pg_catalog.lower(v_name)
    ) then
      raise exception 'An active menu item named "%" already exists.', v_name using errcode = '23505';
    end if;

    v_base_slug := public.rd_food_slugify(v_name);
    v_candidate_id := v_base_slug;
    v_suffix := 1;
    while exists (select 1 from public.pos_food_items where id = v_candidate_id) loop
      v_suffix := v_suffix + 1;
      v_candidate_id := v_base_slug || '_' || v_suffix;
    end loop;

    v_base_code := pg_catalog.upper(pg_catalog.replace(v_base_slug, '_', '-'));
    v_candidate_code := v_base_code;
    v_suffix := 1;
    while exists (select 1 from public.pos_food_items where code = v_candidate_code) loop
      v_suffix := v_suffix + 1;
      v_candidate_code := v_base_code || '-' || v_suffix;
    end loop;

    insert into public.pos_food_items (
      id, code, display_name, category, category_label, category_id, item_type,
      price_inr, sort_order, is_active
    ) values (
      v_candidate_id,
      v_candidate_code,
      v_name,
      public.rd_food_compat_category(v_cat.id, v_cat.name),
      v_cat.name,
      v_cat.id,
      v_item_type,
      v_price_inr,
      v_sort_order,
      v_is_active
    )
    returning * into v_existing;
  end if;

  v_after := pg_catalog.row_to_json(v_existing)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_before is null then 'ITEM_CREATED' else 'ITEM_UPDATED' end,
    'ITEM', v_existing.id, v_before, v_after
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'itemId', v_existing.id,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

revoke all on function public.rd_food_menu_save_item(jsonb) from public, anon;
grant execute on function public.rd_food_menu_save_item(jsonb) to authenticated, service_role;

create or replace function public.rd_food_menu_archive_item(p_payload jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_actor_role text;
  v_id text;
  v_restore boolean := false;
  v_item public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_now timestamptz := pg_catalog.now();
begin
  v_actor := rd_internal.require_rd_admin();
  v_actor_role := case
    when coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') = 'service_role'
      then 'SERVICE_ROLE'
    else 'FIREBASE_ACCOUNT'
  end;

  if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(pg_catalog.btrim(coalesce(p_payload ->> 'id', '')), '');
  if v_id is null then
    raise exception 'Food item id is required.' using errcode = '22023';
  end if;
  v_restore := coalesce((p_payload ->> 'restore')::boolean, false);

  select * into v_item from public.pos_food_items where id = v_id for update;
  if not found then
    raise exception 'Food item "%" not found.', v_id using errcode = '22023';
  end if;
  v_before := pg_catalog.row_to_json(v_item)::jsonb;

  if v_restore then
    select * into v_cat from public.pos_food_categories where id = v_item.category_id;
    if not found or not v_cat.is_active then
      raise exception 'Restore or change category for "%" first because its category is archived.',
        v_item.display_name using errcode = '22023';
    end if;
    if v_item.price_inr is null or v_item.price_inr <= 0 then
      raise exception 'Configure a valid positive INR price before restoring "%".', v_item.display_name
        using errcode = '22023';
    end if;
    if exists (
      select 1 from public.pos_food_items f
      where f.is_active = true
        and pg_catalog.lower(pg_catalog.btrim(f.display_name)) = pg_catalog.lower(pg_catalog.btrim(v_item.display_name))
        and f.id <> v_item.id
    ) then
      raise exception 'Another active menu item already uses the name "%". Rename before restoring.',
        v_item.display_name using errcode = '23505';
    end if;

    update public.pos_food_items
    set is_active = true, updated_at = v_now
    where id = v_item.id
    returning * into v_item;
  else
    update public.pos_food_items
    set is_active = false, updated_at = v_now
    where id = v_item.id
    returning * into v_item;
  end if;

  v_after := pg_catalog.row_to_json(v_item)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_restore then 'ITEM_RESTORED' else 'ITEM_ARCHIVED' end,
    'ITEM', v_item.id, v_before, v_after
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

revoke all on function public.rd_food_menu_archive_item(jsonb) from public, anon;
grant execute on function public.rd_food_menu_archive_item(jsonb) to authenticated, service_role;

create or replace function public.rd_backup_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.is_rd_firebase_staff() then pg_catalog.jsonb_build_object(
    'pendingCount', (select pg_catalog.count(*) from public.backup_events where status in ('PENDING', 'FAILED', 'PROCESSING')),
    'lastSyncedAt', coalesce(
      (select last_success_at from public.backup_sync_state where id = 'google-sheets'),
      (select pg_catalog.max(synced_at) from public.backup_events)
    ),
    'lastError', coalesce(
      (select last_error from public.backup_sync_state where id = 'google-sheets'),
      (select (pg_catalog.array_agg(last_error order by last_attempt desc) filter (where last_error is not null))[1] from public.backup_events)
    ),
    'retryAttempts', coalesce((select pg_catalog.max(attempt_count) from public.backup_events), 0),
    'configured', coalesce((select configured from public.backup_sync_state where id = 'google-sheets'), false),
    'includeCustomerPhone', coalesce((select include_customer_phone from public.backup_sync_state where id = 'google-sheets'), false)
  ) else null::jsonb end;
$$;

revoke all on function public.rd_backup_status() from public, anon;
grant execute on function public.rd_backup_status() to authenticated, service_role;

create or replace function public.rd_session_billing_require_staff()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role text := coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '');
  v_sub text := coalesce(
    nullif(pg_catalog.btrim(auth.jwt() ->> 'sub'), ''),
    case when v_role = 'service_role' then 'service_role' else '' end
  );
begin
  if v_role = 'service_role' then
    return v_sub;
  end if;

  if not public.is_rd_firebase_staff() or v_sub = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  return v_sub;
end;
$$;

revoke all on function public.rd_session_billing_require_staff() from public, anon, authenticated;
grant execute on function public.rd_session_billing_require_staff() to service_role;

create or replace function public.rd_session_has_unbilled_food(p_session_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role text := coalesce(nullif(auth.jwt() ->> 'role', ''), nullif(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '');
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_overrides jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_qty_text text;
  v_item_id text;
  v_effective_qty integer;
begin
  if v_role <> 'service_role' and not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if nullif(pg_catalog.btrim(coalesce(p_session_id, '')), '') is null then
    return false;
  end if;

  select * into v_session from public.sessions where id = pg_catalog.btrim(p_session_id);
  if not found or v_session.status = 'cancelled' then
    return false;
  end if;

  if exists (
    select 1 from public.session_bills sb
    where sb.session_id = v_session.id
      and sb.is_voided = false
  ) then
    return false;
  end if;

  if exists (
    select 1
    from public.session_food_orders sfo
    where sfo.session_id = v_session.id
      and sfo.quantity > 0
  ) then
    return true;
  end if;

  if v_session.booking_id is not null then
    if v_session.group_id is not null and exists (
      select 1
      from public.session_bills sb2
      where sb2.booking_group_id = v_session.group_id
        and sb2.booking_food_claimed = true
        and sb2.is_voided = false
        and sb2.session_id <> v_session.id
    ) then
      return false;
    end if;

    select coalesce(d.booking_food_overrides, '{}'::jsonb)
    into v_overrides
    from public.session_billing_drafts d
    where d.session_id = v_session.id;
    v_overrides := coalesce(v_overrides, '{}'::jsonb);

    select * into v_booking from public.bookings where id = v_session.booking_id;
    if found and v_booking.status <> 'CANCELLED'
       and pg_catalog.jsonb_typeof(coalesce(v_booking.food_items, '[]'::jsonb)) = 'array' then
      for v_elem in select value from pg_catalog.jsonb_array_elements(v_booking.food_items)
      loop
        if pg_catalog.jsonb_typeof(v_elem) <> 'object' then
          continue;
        end if;
        v_item_id := pg_catalog.lower(pg_catalog.btrim(coalesce(v_elem ->> 'itemId', v_elem ->> 'item_id', '')));
        if v_item_id = '' then
          continue;
        end if;
        v_qty_text := pg_catalog.btrim(coalesce(v_elem ->> 'quantity', ''));
        if v_qty_text ~ '^[0-9]+$' and pg_catalog.length(v_qty_text) <= 4 and v_qty_text::integer > 0 then
          v_effective_qty := v_qty_text::integer;
          if v_overrides ? v_item_id and pg_catalog.btrim(coalesce(v_overrides ->> v_item_id, '')) ~ '^[0-9]+$' then
            v_effective_qty := (v_overrides ->> v_item_id)::integer;
          end if;
          if v_effective_qty > 0 then
            return true;
          end if;
        elsif v_qty_text <> '' and v_qty_text <> '0' then
          return true;
        end if;
      end loop;
    end if;
  end if;

  return false;
end;
$$;

revoke all on function public.rd_session_has_unbilled_food(text) from public, anon, authenticated;
grant execute on function public.rd_session_has_unbilled_food(text) to service_role;

-- Restore strict Admin-only RBAC enforcement on rd_pos_get_financial_reconciliation
-- (fixing the staff-level regression introduced in 20261227150000) while preserving
-- all voided/wallet reconciliation fields.
create or replace function public.rd_pos_get_financial_reconciliation(
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cash_inr bigint := 0;
  v_upi_inr bigint := 0;
  v_wallet_applied_inr bigint := 0;
  v_due_inr bigint := 0;
  v_total_billed_inr bigint := 0;
  v_bill_count integer := 0;
  v_open_due_count integer := 0;
  v_voided_count integer := 0;
  v_voided_billed_inr bigint := 0;
  v_voided_cash_refunded_inr bigint := 0;
  v_voided_upi_refunded_inr bigint := 0;
  v_voided_wallet_reversed_inr bigint := 0;
  v_topup_inr bigint := 0;
  v_opening_inr bigint := 0;
  v_reversal_credit_inr bigint := 0;
  v_wallet_liability bigint := 0;
begin
  perform rd_internal.require_rd_admin();

  if p_start_date is null or p_end_date is null then
    raise exception 'start and end dates are required.' using errcode = '22023';
  end if;

  select
    count(*)::integer,
    count(*) filter (where b.amount_due_inr > 0)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.cash_paid_total_inr), 0),
    coalesce(sum(b.upi_paid_total_inr), 0),
    coalesce(sum(b.wallet_paid_total_inr), 0),
    coalesce(sum(b.amount_due_inr), 0)
  into
    v_bill_count,
    v_open_due_count,
    v_total_billed_inr,
    v_cash_inr,
    v_upi_inr,
    v_wallet_applied_inr,
    v_due_inr
  from public.pos_bills b
  where b.is_voided = false
    and b.business_date >= p_start_date
    and b.business_date <= p_end_date;

  select
    count(*)::integer,
    coalesce(sum(b.total_amount_inr), 0),
    coalesce(sum(b.refund_cash_inr), 0),
    coalesce(sum(b.refund_upi_inr), 0),
    coalesce(sum(b.refund_wallet_inr), 0)
  into
    v_voided_count,
    v_voided_billed_inr,
    v_voided_cash_refunded_inr,
    v_voided_upi_refunded_inr,
    v_voided_wallet_reversed_inr
  from public.pos_bills b
  where b.is_voided = true
    and b.business_date >= p_start_date
    and b.business_date <= p_end_date;

  select
    coalesce(sum(amount_inr) filter (where transaction_type = 'TOP_UP'), 0),
    coalesce(sum(amount_inr) filter (where transaction_type = 'OPENING_CREDIT'), 0),
    coalesce(sum(amount_inr) filter (where transaction_type in ('REVERSAL', 'REFUND') and direction = 'CREDIT'), 0)
  into v_topup_inr, v_opening_inr, v_reversal_credit_inr
  from public.wallet_transactions
  where (created_at at time zone 'Asia/Kolkata')::date >= p_start_date
    and (created_at at time zone 'Asia/Kolkata')::date <= p_end_date;

  select coalesce(sum(mw.balance_inr), 0)
  into v_wallet_liability
  from public.member_wallets mw
  join public.wallet_members wm on wm.id = mw.member_uuid
  where wm.membership_status in ('ACTIVE', 'BLOCKED')
    and wm.expires_at > pg_catalog.now();

  return pg_catalog.jsonb_build_object(
    'startDate', p_start_date::text,
    'endDate', p_end_date::text,
    'billCount', v_bill_count,
    'openDueBillsCount', v_open_due_count,
    'billedSalesInr', v_total_billed_inr,
    'cashInr', v_cash_inr,
    'upiInr', v_upi_inr,
    'walletAppliedInr', v_wallet_applied_inr,
    'receivableDueInr', v_due_inr,
    'voidedBillsCount', v_voided_count,
    'voidedBilledInr', v_voided_billed_inr,
    'voidedCashRefundedInr', v_voided_cash_refunded_inr,
    'voidedUpiRefundedInr', v_voided_upi_refunded_inr,
    'voidedWalletReversedInr', v_voided_wallet_reversed_inr,
    'walletTopupsInr', v_topup_inr,
    'walletOpeningCreditsInr', v_opening_inr,
    'walletReversalCreditsInr', v_reversal_credit_inr,
    'walletBalanceLiabilityInr', v_wallet_liability
  );
end;
$$;

revoke all on function public.rd_pos_get_financial_reconciliation(date, date) from public, anon;
grant execute on function public.rd_pos_get_financial_reconciliation(date, date) to authenticated, service_role;

-- Restore authenticated EXECUTE on rd_internal.is_rd_firebase_staff() and
-- rd_internal.is_rd_firebase_admin() (revoked by 20261227120000), required by
-- SECURITY INVOKER wrappers `public.is_rd_firebase_staff()` /
-- `public.is_rd_firebase_admin()`, `/api/auth/role` fallbacks, and all
-- direct PostgREST RLS SELECT policies while keeping PUBLIC and anon revoked.
revoke all on function rd_internal.is_rd_firebase_staff() from public, anon;
grant execute on function rd_internal.is_rd_firebase_staff() to authenticated, service_role;
revoke all on function rd_internal.is_rd_firebase_admin() from public, anon;
grant execute on function rd_internal.is_rd_firebase_admin() to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
