-- ==============================================================================
-- Migration: 20261212193000_rd_dynamic_food_catalog_rpcs_and_admin_guard.sql
-- Purpose:
--   1. Add category_id_snapshot columns (additive, never mutating past bills)
--      & rd_food_menu_audit table + realtime registration for pos_food_categories.
--   2. Implement strict server-side OWNER / ADMIN guard backed by
--      public.rd_food_menu_admins + verified Firebase JWT UID (zero auto-promotion).
--   3. Provide full transactional Menu Management RPCs for Categories,
--      Food / Add-on Items, and OWNER-only Admin role management.
--   4. Update ALL ordering, consolidation, billing, receipt snapshot, and
--      financial reporting RPCs to read authoritative dynamic categories/items/types
--      from Supabase and store dynamic category + item_type snapshots cleanly.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Additive Schema Extensions & Audit Table
-- ==============================================================================

alter table public.session_food_orders
  add column if not exists category_id_snapshot text;

alter table public.pos_bill_food_items
  add column if not exists category_id_snapshot text;

alter table public.session_bill_items
  add column if not exists category_id_snapshot text;

create unique index if not exists pos_food_items_active_name_uq
  on public.pos_food_items (lower(btrim(display_name)))
  where is_active = true;

create index if not exists pos_food_items_type_active_sort_idx
  on public.pos_food_items (item_type, is_active, sort_order, display_name);

create table if not exists public.rd_food_menu_audit (
  id uuid primary key default gen_random_uuid(),
  actor_uid text not null,
  actor_role text not null check (actor_role in ('OWNER', 'ADMIN', 'SERVICE_ROLE')),
  action text not null,
  entity_type text not null check (entity_type in ('CATEGORY', 'ITEM', 'ADMIN')),
  entity_id text not null,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_rd_food_menu_audit_created
  on public.rd_food_menu_audit (created_at desc);

alter table public.rd_food_menu_audit enable row level security;
revoke all on table public.rd_food_menu_audit from public, anon, authenticated;
grant all on table public.rd_food_menu_audit to service_role;

-- Ensure admins table stays strictly unreachable directly by browser/anon/staff
alter table public.rd_food_menu_admins enable row level security;
revoke all on table public.rd_food_menu_admins from public, anon, authenticated;
grant all on table public.rd_food_menu_admins to service_role;

-- ==============================================================================
-- 2. Internal Auth Helpers & Compatibility Helpers (service_role only)
-- ==============================================================================

create or replace function public.rd_current_firebase_uid()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.is_rd_firebase_staff()
      then nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '')
    else null
  end;
$$;

create or replace function public.rd_get_food_menu_role()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text;
  v_role text;
begin
  if auth.role() = 'service_role' then
    return 'OWNER';
  end if;

  if not public.is_rd_firebase_staff() then
    return null;
  end if;

  v_uid := public.rd_current_firebase_uid();
  if v_uid is null then
    return null;
  end if;

  select a.role into v_role
  from public.rd_food_menu_admins a
  where a.firebase_uid = v_uid
    and a.is_active = true
    and a.role in ('OWNER', 'ADMIN')
  limit 1;

  if found then
    return v_role;
  end if;

  return 'STAFF';
end;
$$;

create or replace function public.rd_require_food_menu_admin()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text;
  v_role text;
begin
  if auth.role() = 'service_role' then
    return 'service_role';
  end if;

  if not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard Firebase login is required.' using errcode = '42501';
  end if;

  v_uid := public.rd_current_firebase_uid();
  if v_uid is null then
    raise exception 'Verified Firebase user UID is required.' using errcode = '42501';
  end if;

  v_role := public.rd_get_food_menu_role();
  if v_role not in ('OWNER', 'ADMIN') then
    raise exception 'Only authorized OWNER or ADMIN accounts can modify the food catalogue. Provision UID "%" in public.rd_food_menu_admins.', v_uid
      using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

create or replace function public.rd_require_food_menu_owner()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text;
  v_role text;
begin
  if auth.role() = 'service_role' then
    return 'service_role';
  end if;

  if not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard Firebase login is required.' using errcode = '42501';
  end if;

  v_uid := public.rd_current_firebase_uid();
  if v_uid is null then
    raise exception 'Verified Firebase user UID is required.' using errcode = '42501';
  end if;

  v_role := public.rd_get_food_menu_role();
  if v_role <> 'OWNER' then
    raise exception 'Only an active OWNER account can grant or revoke food menu administrator access.'
      using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

create or replace function public.rd_food_compat_category(
  p_category_id text,
  p_category_name text
)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when lower(coalesce(p_category_id, '') || ' ' || coalesce(p_category_name, '')) ~ '(drink|shake|coffee|tea|beverage|juice|cooler|soda|mocktail)'
      then 'beverages'
    when lower(coalesce(p_category_id, '') || ' ' || coalesce(p_category_name, '')) ~ '(dessert|cake|brownie|pastry|sweet\s*dish|ice\s*cream)'
      then 'desserts'
    else 'quick_bites'
  end;
$$;

create or replace function public.rd_food_slugify(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(
    nullif(trim(both '_' from regexp_replace(lower(coalesce(p_text, '')), '[^a-z0-9]+', '_', 'g')), ''),
    'item'
  );
$$;

create or replace function public.rd_food_catalog_version()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select 'food-cat-' ||
    md5(
      coalesce((
        select string_agg(c.id || ':' || c.name || ':' || c.sort_order || ':' || c.is_active || ':' || extract(epoch from c.updated_at)::text, '|' order by c.id)
        from public.pos_food_categories c
      ), '') || '::' ||
      coalesce((
        select string_agg(f.id || ':' || f.display_name || ':' || f.category_id || ':' || f.item_type || ':' || coalesce(f.price_inr::text, 'null') || ':' || f.sort_order || ':' || f.is_active || ':' || extract(epoch from f.updated_at)::text, '|' order by f.id)
        from public.pos_food_items f
      ), '')
    );
$$;

-- ==============================================================================
-- 3. Staff & Owner Access Inspection RPCs
-- ==============================================================================

create or replace function public.rd_get_food_menu_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text;
  v_role text;
  v_admin_count integer := 0;
  v_owner_count integer := 0;
  v_admins jsonb := '[]'::jsonb;
begin
  if auth.role() <> 'service_role' and not public.is_rd_firebase_staff() then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  v_uid := coalesce(public.rd_current_firebase_uid(), case when auth.role() = 'service_role' then 'service_role' else '' end);
  v_role := coalesce(public.rd_get_food_menu_role(), 'STAFF');

  select
    count(*) filter (where is_active = true)::integer,
    count(*) filter (where is_active = true and role = 'OWNER')::integer
  into v_admin_count, v_owner_count
  from public.rd_food_menu_admins;

  if v_role = 'OWNER' then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'firebaseUid', a.firebase_uid,
        'role', a.role,
        'isActive', a.is_active,
        'createdAtIso', a.created_at,
        'updatedAtIso', a.updated_at
      ) order by case a.role when 'OWNER' then 1 else 2 end, a.created_at asc
    ), '[]'::jsonb)
    into v_admins
    from public.rd_food_menu_admins a;
  end if;

  return jsonb_build_object(
    'uid', v_uid,
    'role', v_role,
    'canManageMenu', (v_role in ('OWNER', 'ADMIN')),
    'canManageAdmins', (v_role = 'OWNER'),
    'provisionedAdminCount', v_admin_count,
    'ownerCount', v_owner_count,
    'admins', v_admins
  );
end;
$$;

create or replace function public.rd_food_menu_list_catalog(
  p_include_inactive boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_access jsonb;
  v_can_manage boolean := false;
  v_include_archived boolean := false;
begin
  perform public.rd_pos_require_staff();
  v_access := public.rd_get_food_menu_access();
  v_can_manage := coalesce((v_access->>'canManageMenu')::boolean, false);
  v_include_archived := coalesce(p_include_inactive, true);

  return jsonb_build_object(
    'catalogVersion', public.rd_food_catalog_version(),
    'access', v_access,
    'categories', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'name', c.name,
          'sortOrder', c.sort_order,
          'isActive', c.is_active,
          'activeItemCount', coalesce(cnt.active_cnt, 0),
          'totalItemCount', coalesce(cnt.total_cnt, 0),
          'createdAtIso', c.created_at,
          'updatedAtIso', c.updated_at
        ) order by c.is_active desc, c.sort_order asc, c.name asc
      )
      from public.pos_food_categories c
      left join (
        select
          f.category_id,
          count(*) filter (where f.is_active = true)::integer as active_cnt,
          count(*)::integer as total_cnt
        from public.pos_food_items f
        group by f.category_id
      ) cnt on cnt.category_id = c.id
      where v_include_archived or c.is_active = true
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'code', f.code,
          'name', f.display_name,
          'category', f.category_id,
          'categoryLabel', c.name,
          'categoryId', f.category_id,
          'categoryName', c.name,
          'categorySortOrder', c.sort_order,
          'categoryIsActive', c.is_active,
          'itemType', f.item_type,
          'priceInr', f.price_inr,
          'sortOrder', f.sort_order,
          'isActive', f.is_active,
          'createdAtIso', f.created_at,
          'updatedAtIso', f.updated_at
        ) order by f.is_active desc, c.sort_order asc, f.sort_order asc, f.display_name asc
      )
      from public.pos_food_items f
      join public.pos_food_categories c on c.id = f.category_id
      where v_include_archived or (f.is_active = true and c.is_active = true)
    ), '[]'::jsonb),
    'canEdit', v_can_manage
  );
end;
$$;

-- ==============================================================================
-- 4. OWNER / ADMIN Menu Mutation RPCs (Strictly Guarded)
-- ==============================================================================

create or replace function public.rd_food_menu_save_category(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
begin
  v_actor := public.rd_require_food_menu_admin();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else public.rd_get_food_menu_role() end;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Category payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(btrim(coalesce(p_payload->>'id', '')), '');
  v_name := btrim(coalesce(p_payload->>'name', ''));
  if length(v_name) < 1 or length(v_name) > 80 then
    raise exception 'Category name must be between 1 and 80 characters.' using errcode = '22023';
  end if;

  v_sort_order := public.rd_pos_parse_json_int(
    coalesce(p_payload->'sortOrder', to_jsonb(1)),
    'sortOrder'
  );
  if v_sort_order < 0 or v_sort_order > 9999 then
    raise exception 'Category sortOrder must be between 0 and 9999.' using errcode = '22023';
  end if;

  v_is_active := coalesce((p_payload->>'isActive')::boolean, true);

  if v_id is not null then
    select * into v_existing from public.pos_food_categories where id = v_id for update;
    if not found then
      raise exception 'Food category "%" not found.', v_id using errcode = '22023';
    end if;
    v_before := row_to_json(v_existing)::jsonb;

    if v_is_active and exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and lower(btrim(c.name)) = lower(v_name)
        and c.id <> v_existing.id
    ) then
      raise exception 'Another active category named "%" already exists.', v_name using errcode = '23505';
    end if;

    update public.pos_food_categories
    set name = v_name,
        sort_order = v_sort_order,
        is_active = v_is_active,
        updated_at = now()
    where id = v_existing.id
    returning * into v_existing;

    -- Propagate current category name onto future-order catalog entries only (past bill snapshots stay immutable)
    update public.pos_food_items
    set category_label = v_existing.name,
        category = public.rd_food_compat_category(v_existing.id, v_existing.name),
        updated_at = now()
    where category_id = v_existing.id;
  else
    if v_is_active and exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and lower(btrim(c.name)) = lower(v_name)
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

  v_after := row_to_json(v_existing)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_before is null then 'CATEGORY_CREATED' else 'CATEGORY_UPDATED' end,
    'CATEGORY', v_existing.id, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'category', jsonb_build_object(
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

create or replace function public.rd_food_menu_archive_category(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
begin
  v_actor := public.rd_require_food_menu_admin();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else public.rd_get_food_menu_role() end;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(btrim(coalesce(p_payload->>'id', '')), '');
  if v_id is null then
    raise exception 'Category id is required.' using errcode = '22023';
  end if;

  v_restore := coalesce((p_payload->>'restore')::boolean, false);
  v_reassign_id := nullif(btrim(coalesce(p_payload->>'reassignToCategoryId', '')), '');
  v_archive_items_too := coalesce((p_payload->>'archiveItemsToo')::boolean, false);

  select * into v_cat from public.pos_food_categories where id = v_id for update;
  if not found then
    raise exception 'Food category "%" not found.', v_id using errcode = '22023';
  end if;
  v_before := row_to_json(v_cat)::jsonb;

  if v_restore then
    if exists (
      select 1 from public.pos_food_categories c
      where c.is_active = true
        and lower(btrim(c.name)) = lower(btrim(v_cat.name))
        and c.id <> v_cat.id
    ) then
      raise exception 'Another active category already uses the name "%". Rename before restoring.', v_cat.name
        using errcode = '23505';
    end if;

    update public.pos_food_categories
    set is_active = true, updated_at = now()
    where id = v_cat.id
    returning * into v_cat;
  else
    select count(*)::integer into v_item_count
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
            updated_at = now()
        where category_id = v_cat.id;
      elsif v_archive_items_too then
        update public.pos_food_items
        set is_active = false,
            updated_at = now()
        where category_id = v_cat.id
          and is_active = true;
      else
        raise exception 'Category "%" still has % active item(s). Reassign items to another active category or confirm archiving them together.',
          v_cat.name, v_item_count using errcode = '22023';
      end if;
    end if;

    update public.pos_food_categories
    set is_active = false, updated_at = now()
    where id = v_cat.id
    returning * into v_cat;
  end if;

  v_after := row_to_json(v_cat)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_restore then 'CATEGORY_RESTORED' else 'CATEGORY_ARCHIVED' end,
    'CATEGORY', v_cat.id, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

create or replace function public.rd_food_menu_save_item(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
begin
  v_actor := public.rd_require_food_menu_admin();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else public.rd_get_food_menu_role() end;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Food item payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(btrim(coalesce(p_payload->>'id', '')), '');
  v_name := btrim(coalesce(p_payload->>'name', ''));
  if length(v_name) < 1 or length(v_name) > 100 then
    raise exception 'Item name must be between 1 and 100 characters.' using errcode = '22023';
  end if;

  v_category_id := nullif(btrim(coalesce(p_payload->>'categoryId', '')), '');
  if v_category_id is null then
    raise exception 'A valid category is required.' using errcode = '22023';
  end if;

  select * into v_cat from public.pos_food_categories where id = v_category_id;
  if not found then
    raise exception 'Category "%" does not exist.', v_category_id using errcode = '22023';
  end if;

  v_item_type := upper(btrim(coalesce(p_payload->>'itemType', 'FOOD')));
  if v_item_type not in ('FOOD', 'ADD_ON') then
    raise exception 'Item type must be FOOD or ADD_ON.' using errcode = '22023';
  end if;

  v_is_active := coalesce((p_payload->>'isActive')::boolean, true);
  if v_is_active and not v_cat.is_active then
    raise exception 'Cannot activate "%" under archived category "%". Activate or choose an active category first.',
      v_name, v_cat.name using errcode = '22023';
  end if;

  if p_payload ? 'priceInr' and jsonb_typeof(p_payload->'priceInr') <> 'null' and btrim(coalesce(p_payload->>'priceInr', '')) <> '' then
    v_price_inr := public.rd_pos_parse_json_int(p_payload->'priceInr', 'priceInr');
    if v_price_inr < 1 or v_price_inr > 100000 then
      raise exception 'Price must be a positive whole INR integer between ₹1 and ₹1,00,000.' using errcode = '22023';
    end if;
  elsif v_is_active then
    raise exception 'Active menu items require a positive integer INR price.' using errcode = '22023';
  end if;

  v_sort_order := public.rd_pos_parse_json_int(
    coalesce(p_payload->'sortOrder', to_jsonb(100)),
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
    v_before := row_to_json(v_existing)::jsonb;

    if v_is_active and exists (
      select 1 from public.pos_food_items f
      where f.is_active = true
        and lower(btrim(f.display_name)) = lower(v_name)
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
        updated_at = now()
    where id = v_existing.id
    returning * into v_existing;
  else
    if not v_is_active and v_price_inr is null then
      raise exception 'New items must be active with a valid positive INR price.' using errcode = '22023';
    end if;
    if v_is_active and exists (
      select 1 from public.pos_food_items f
      where f.is_active = true
        and lower(btrim(f.display_name)) = lower(v_name)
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

    v_base_code := upper(replace(v_base_slug, '_', '-'));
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

  v_after := row_to_json(v_existing)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_before is null then 'ITEM_CREATED' else 'ITEM_UPDATED' end,
    'ITEM', v_existing.id, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'itemId', v_existing.id,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

create or replace function public.rd_food_menu_archive_item(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
begin
  v_actor := public.rd_require_food_menu_admin();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else public.rd_get_food_menu_role() end;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_id := nullif(btrim(coalesce(p_payload->>'id', '')), '');
  if v_id is null then
    raise exception 'Food item id is required.' using errcode = '22023';
  end if;
  v_restore := coalesce((p_payload->>'restore')::boolean, false);

  select * into v_item from public.pos_food_items where id = v_id for update;
  if not found then
    raise exception 'Food item "%" not found.', v_id using errcode = '22023';
  end if;
  v_before := row_to_json(v_item)::jsonb;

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
        and lower(btrim(f.display_name)) = lower(btrim(v_item.display_name))
        and f.id <> v_item.id
    ) then
      raise exception 'Another active menu item already uses the name "%". Rename before restoring.',
        v_item.display_name using errcode = '23505';
    end if;

    update public.pos_food_items
    set is_active = true, updated_at = now()
    where id = v_item.id
    returning * into v_item;
  else
    update public.pos_food_items
    set is_active = false, updated_at = now()
    where id = v_item.id
    returning * into v_item;
  end if;

  v_after := row_to_json(v_item)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, v_actor_role,
    case when v_restore then 'ITEM_RESTORED' else 'ITEM_ARCHIVED' end,
    'ITEM', v_item.id, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'catalog', public.rd_food_menu_list_catalog(true)
  );
end;
$$;

create or replace function public.rd_food_menu_upsert_admin(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text;
  v_uid text;
  v_role text;
  v_is_active boolean;
  v_existing public.rd_food_menu_admins%rowtype;
  v_before jsonb := null;
  v_after jsonb;
  v_remaining_owners integer := 0;
begin
  v_actor := public.rd_require_food_menu_owner();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Admin payload must be a JSON object.' using errcode = '22023';
  end if;

  v_uid := nullif(btrim(coalesce(p_payload->>'firebaseUid', '')), '');
  if v_uid is null or length(v_uid) > 160 then
    raise exception 'A valid Firebase UID (1..160 chars) is required.' using errcode = '22023';
  end if;

  v_role := upper(btrim(coalesce(p_payload->>'role', 'ADMIN')));
  if v_role not in ('OWNER', 'ADMIN') then
    raise exception 'Role must be OWNER or ADMIN.' using errcode = '22023';
  end if;

  v_is_active := coalesce((p_payload->>'isActive')::boolean, true);

  select * into v_existing from public.rd_food_menu_admins where firebase_uid = v_uid for update;
  if found then
    v_before := row_to_json(v_existing)::jsonb;
    if v_existing.role = 'OWNER' and v_existing.is_active = true and (v_role <> 'OWNER' or not v_is_active) then
      select count(*)::integer into v_remaining_owners
      from public.rd_food_menu_admins a
      where a.is_active = true and a.role = 'OWNER' and a.firebase_uid <> v_uid;
      if v_remaining_owners = 0 then
        raise exception 'Cannot revoke or demote the last active OWNER account.' using errcode = '22023';
      end if;
    end if;
  end if;

  insert into public.rd_food_menu_admins (firebase_uid, role, is_active)
  values (v_uid, v_role, v_is_active)
  on conflict (firebase_uid) do update
  set role = excluded.role,
      is_active = excluded.is_active,
      updated_at = now()
  returning * into v_existing;

  v_after := row_to_json(v_existing)::jsonb;
  insert into public.rd_food_menu_audit (
    actor_uid, actor_role, action, entity_type, entity_id, before_state, after_state
  ) values (
    v_actor, 'OWNER', 'ADMIN_UPSERTED', 'ADMIN', v_existing.firebase_uid, v_before, v_after
  );

  return jsonb_build_object(
    'ok', true,
    'access', public.rd_get_food_menu_access()
  );
end;
$$;

-- ==============================================================================
-- 5. Synchronize Booking, Session, POS, Bill & Financial RPCs
-- ==============================================================================

create or replace function public.rd_pos_get_pricing_rules()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_food_version text := public.rd_food_catalog_version();
begin
  perform public.rd_pos_require_staff();

  return jsonb_build_object(
    'pricingVersion', '2026-pos-food-catalog-v3:' || v_food_version,
    'foodCatalogVersion', v_food_version,
    'setups', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'setupCode', s.setup_code,
          'displayName', s.display_name,
          'category', s.category,
          'categoryLabel', s.category_label,
          'platform', s.platform,
          'maxPlayers', s.max_players,
          'sortOrder', s.sort_order,
          'isActive', s.is_active
        ) order by s.sort_order asc
      )
      from public.pos_setups s
      where s.is_active = true
    ), '[]'::jsonb),
    'rules', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', r.id,
          'setupId', r.setup_id,
          'setupCode', s.setup_code,
          'displayName', s.display_name,
          'category', s.category,
          'categoryLabel', s.category_label,
          'platform', s.platform,
          'maxPlayers', s.max_players,
          'playerCount', r.player_count,
          'hourlyRateInr', r.hourly_rate_inr,
          'extensionRateInr', r.extension_rate_inr,
          'isActive', r.is_active
        ) order by s.sort_order asc, r.player_count asc
      )
      from public.pos_pricing_rules r
      join public.pos_setups s on s.id = r.setup_id
      where r.is_active = true and s.is_active = true
    ), '[]'::jsonb),
    'foodCategories', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'name', c.name,
          'sortOrder', c.sort_order,
          'isActive', c.is_active
        ) order by c.sort_order asc, c.name asc
      )
      from public.pos_food_categories c
      where c.is_active = true
    ), '[]'::jsonb),
    'foodItems', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'code', f.code,
          'name', f.display_name,
          'category', f.category_id,
          'categoryLabel', c.name,
          'categoryId', f.category_id,
          'categoryName', c.name,
          'categorySortOrder', c.sort_order,
          'itemType', f.item_type,
          'priceInr', f.price_inr,
          'sortOrder', f.sort_order,
          'isActive', f.is_active
        ) order by c.sort_order asc, f.sort_order asc, f.display_name asc
      )
      from public.pos_food_items f
      join public.pos_food_categories c on c.id = f.category_id
      where f.is_active = true and c.is_active = true
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.rd_get_session_food_menu()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'code', f.code,
        'name', f.display_name,
        'category', f.category_id,
        'categoryLabel', c.name,
        'categoryId', f.category_id,
        'categoryName', c.name,
        'categorySortOrder', c.sort_order,
        'itemType', f.item_type,
        'priceInr', f.price_inr,
        'sortOrder', f.sort_order,
        'isActive', f.is_active
      ) order by c.sort_order asc, f.sort_order asc, f.display_name asc
    )
    from public.pos_food_items f
    join public.pos_food_categories c on c.id = f.category_id
    where f.is_active = true and c.is_active = true
  ), '[]'::jsonb);
end;
$$;

create or replace function public.rd_get_configured_booking_food_ids()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  return coalesce((
    select jsonb_agg(lower(f.id) order by c.sort_order asc, f.sort_order asc, f.display_name asc)
    from public.pos_food_items f
    join public.pos_food_categories c on c.id = f.category_id
    where f.is_active = true
      and c.is_active = true
      and f.price_inr is not null
      and f.price_inr > 0
  ), '[]'::jsonb);
end;
$$;

-- Booking-isolated catalog RPC (intentionally omits food prices; strictly qty-only for bookings)
create or replace function public.rd_get_booking_food_catalog()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  return jsonb_build_object(
    'catalogVersion', public.rd_food_catalog_version(),
    'categories', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id,
          'name', c.name,
          'sortOrder', c.sort_order,
          'isActive', c.is_active
        ) order by c.sort_order asc, c.name asc
      )
      from public.pos_food_categories c
      where c.is_active = true
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id,
          'name', f.display_name,
          'categoryId', f.category_id,
          'categoryName', c.name,
          'categorySortOrder', c.sort_order,
          'itemType', f.item_type,
          'sortOrder', f.sort_order,
          'isActive', f.is_active,
          'priceConfigured', (f.price_inr is not null and f.price_inr > 0)
        ) order by c.sort_order asc, f.sort_order asc, f.display_name asc
      )
      from public.pos_food_items f
      join public.pos_food_categories c on c.id = f.category_id
      where f.is_active = true and c.is_active = true
    ), '[]'::jsonb)
  );
end;
$$;

-- Enforce both category active + item active + configured price on booking mutations
create or replace function public.rd_enforce_booking_food_pricing_guard(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mutation_id text := nullif(btrim(coalesce(p_mutation_id, '')), '');
  v_booking_id text;
  v_existing_food jsonb := '[]'::jsonb;
  v_incoming_food jsonb;
  v_existing_map jsonb := '{}'::jsonb;
  v_incoming_map jsonb := '{}'::jsonb;
  v_name_map jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_food_id text;
  v_qty_text text;
  v_qty integer;
  v_key text;
  v_existing_qty integer;
  v_food public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
begin
  if p_operation not in ('create_booking', 'update_booking') then
    return;
  end if;

  if v_mutation_id is not null and exists (
    select 1 from public.mutation_receipts where mutation_id = v_mutation_id
  ) then
    return;
  end if;

  if p_operation = 'update_booking'
     and not (coalesce(p_payload, '{}'::jsonb) ? 'foodItems')
     and not (coalesce(p_payload, '{}'::jsonb) ? 'food_items') then
    return;
  end if;

  v_incoming_food := coalesce(p_payload->'foodItems', p_payload->'food_items');
  if v_incoming_food is null or jsonb_typeof(v_incoming_food) <> 'array' then
    return;
  end if;

  if p_operation = 'update_booking' then
    v_booking_id := nullif(btrim(coalesce(p_payload->>'bookingId', p_payload->>'id', '')), '');
    if v_booking_id is not null then
      select coalesce(b.food_items, '[]'::jsonb) into v_existing_food
      from public.bookings b
      where b.id = v_booking_id;
    end if;
  end if;

  if jsonb_typeof(v_existing_food) = 'array' then
    for v_elem in select value from jsonb_array_elements(v_existing_food)
    loop
      if jsonb_typeof(v_elem) <> 'object' then continue; end if;
      v_food_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', v_elem->>'foodItemId', '')));
      if v_food_id = '' then continue; end if;
      v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
      if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 then
        v_qty := v_qty_text::integer;
        if v_qty > 0 then
          v_existing_map := jsonb_set(v_existing_map, array[v_food_id], to_jsonb(coalesce((v_existing_map->>v_food_id)::integer, 0) + v_qty), true);
        end if;
      end if;
    end loop;
  end if;

  for v_elem in select value from jsonb_array_elements(v_incoming_food)
  loop
    if jsonb_typeof(v_elem) <> 'object' then continue; end if;
    v_food_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', v_elem->>'foodItemId', '')));
    if v_food_id = '' then continue; end if;
    if nullif(btrim(coalesce(v_elem->>'name', '')), '') is not null then
      v_name_map := jsonb_set(v_name_map, array[v_food_id], to_jsonb(btrim(v_elem->>'name')), true);
    end if;
    v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
    if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 then
      v_qty := v_qty_text::integer;
      if v_qty > 0 then
        v_incoming_map := jsonb_set(v_incoming_map, array[v_food_id], to_jsonb(coalesce((v_incoming_map->>v_food_id)::integer, 0) + v_qty), true);
      end if;
    end if;
  end loop;

  for v_key in select jsonb_object_keys(v_incoming_map)
  loop
    v_qty := coalesce((v_incoming_map->>v_key)::integer, 0);
    v_existing_qty := coalesce((v_existing_map->>v_key)::integer, 0);
    if v_qty > v_existing_qty then
      select * into v_food from public.pos_food_items pfi where lower(pfi.id) = v_key;
      if not found then
        raise exception 'Food item "%" was not found in the menu catalogue.',
          coalesce(nullif(v_name_map->>v_key, ''), v_key) using errcode = '22023';
      end if;
      select * into v_cat from public.pos_food_categories c where c.id = v_food.category_id;
      if not v_food.is_active or not coalesce(v_cat.is_active, false) or v_food.price_inr is null or v_food.price_inr <= 0 then
        raise exception 'Ordering is disabled for "%" because it is archived or lacks an approved price.',
          coalesce(v_food.display_name, nullif(v_name_map->>v_key, ''), v_key)
          using errcode = '22023';
      end if;
    end if;
  end loop;
end;
$$;

-- Update booking food validator to resolve against dynamic pos_food_items (not a hardcoded 10-item array)
create or replace function public.rd_validate_booking_food_items(p_items jsonb)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_elem jsonb;
  v_id text;
  v_qty integer;
  v_qty_raw text;
  v_seen text[] := '{}'::text[];
  v_food public.pos_food_items%rowtype;
  v_out jsonb := '[]'::jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) = 'null' then
    return '[]'::jsonb;
  end if;

  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'Booking food selection must be a JSON array.' using errcode = '22023';
  end if;

  for v_elem in select * from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each booking food item must be a JSON object.' using errcode = '22023';
    end if;

    v_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', '')));
    if v_id = '' then
      raise exception 'Food itemId is required.' using errcode = '22023';
    end if;

    select * into v_food from public.pos_food_items f where lower(f.id) = v_id;
    if not found then
      raise exception 'Unknown booking food menu item "%".', v_id using errcode = '22023';
    end if;

    if v_id = any(v_seen) then
      raise exception 'Duplicate food item "%" in booking selection.', v_food.display_name using errcode = '22023';
    end if;
    v_seen := array_append(v_seen, v_id);

    v_qty_raw := v_elem->>'quantity';
    if v_qty_raw is null or btrim(v_qty_raw) !~ '^\d+$' then
      raise exception 'Quantity for "%" must be a positive whole integer.', v_food.display_name using errcode = '22023';
    end if;
    v_qty := btrim(v_qty_raw)::integer;
    if v_qty <= 0 or v_qty > 999 then
      raise exception 'Quantity for "%" must be between 1 and 999.', v_food.display_name using errcode = '22023';
    end if;

    v_out := v_out || jsonb_build_array(
      jsonb_build_object(
        'itemId', v_food.id,
        'name', v_food.display_name,
        'quantity', v_qty
      )
    );
  end loop;

  return v_out;
end;
$$;

-- ==============================================================================
-- 6. Session Food & Session Final Bill RPCs with Dynamic Category & Item Type
-- ==============================================================================

create or replace function public.rd_session_consolidate_food_internal(
  p_session_id text,
  p_lock_for_update boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_claimed_bill_number text := null;
  v_booking_food jsonb := '[]'::jsonb;
  v_bf_item jsonb;
  v_sfo_row record;
  v_food_id text;
  v_qty integer;
  v_qty_text text;
  v_catalog public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_buckets jsonb := '{}'::jsonb;
  v_bucket jsonb;
  v_item_key text;
  v_lines jsonb := '[]'::jsonb;
  v_issues jsonb := '[]'::jsonb;
  v_food_subtotal integer := 0;
  v_booking_qty integer;
  v_session_qty integer;
  v_total_qty integer;
  v_line_total integer;
  v_is_price_ok boolean;
  v_issue_reason text;
  v_cat_label text;
  v_category_id text;
  v_cat_sort integer := 999;
  v_item_type text := 'FOOD';
  v_name text;
begin
  if p_lock_for_update then
    select * into v_session from public.sessions where id = p_session_id for update;
  else
    select * into v_session from public.sessions where id = p_session_id;
  end if;
  if not found then
    raise exception 'Session % not found.', p_session_id;
  end if;

  if v_session.group_id is not null and p_lock_for_update then
    perform 1 from public.booking_groups where id = v_session.group_id for update;
  end if;

  if v_session.booking_id is not null then
    if p_lock_for_update then
      select * into v_booking from public.bookings where id = v_session.booking_id for update;
    else
      select * into v_booking from public.bookings where id = v_session.booking_id;
    end if;

    if found then
      if v_session.group_id is not null then
        select sb.bill_number into v_claimed_bill_number
        from public.session_bills sb
        where sb.booking_group_id = v_session.group_id
          and sb.booking_food_claimed = true
          and sb.session_id <> v_session.id
        limit 1;
      end if;

      if v_claimed_bill_number is null then
        v_booking_food := coalesce(v_booking.food_items, '[]'::jsonb);
      end if;
    end if;
  end if;

  if jsonb_typeof(v_booking_food) = 'array' then
    for v_bf_item in select value from jsonb_array_elements(v_booking_food)
    loop
      if jsonb_typeof(v_bf_item) <> 'object' then continue; end if;
      v_food_id := lower(btrim(coalesce(v_bf_item->>'itemId', v_bf_item->>'item_id', '')));
      if v_food_id = '' then continue; end if;
      v_qty_text := btrim(coalesce(v_bf_item->>'quantity', ''));
      if v_qty_text = '' or v_qty_text = '0' then continue; end if;

      v_bucket := coalesce(
        v_buckets->v_food_id,
        jsonb_build_object(
          'foodItemId', v_food_id,
          'fallbackName', coalesce(nullif(btrim(v_bf_item->>'name'), ''), v_food_id),
          'bookingQuantity', 0,
          'sessionQuantity', 0,
          'sourceBookingId', v_booking.id,
          'sourceSessionOrderIds', '[]'::jsonb,
          'invalidQtyIssue', null
        )
      );

      if v_qty_text !~ '^[0-9]+$' or length(v_qty_text) > 4 or v_qty_text::integer < 1 or v_qty_text::integer > 999 then
        v_bucket := jsonb_set(v_bucket, '{invalidQtyIssue}', to_jsonb(format('Invalid booking food quantity for "%s".', coalesce(nullif(btrim(v_bf_item->>'name'), ''), v_food_id))));
        v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
        continue;
      end if;

      v_qty := v_qty_text::integer;
      v_bucket := jsonb_set(v_bucket, '{bookingQuantity}', to_jsonb(coalesce((v_bucket->>'bookingQuantity')::integer, 0) + v_qty));
      v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
    end loop;
  end if;

  for v_sfo_row in
    select * from public.session_food_orders sfo
    where sfo.session_id = v_session.id
    order by sfo.created_at asc, sfo.food_item_id asc
  loop
    v_food_id := v_sfo_row.food_item_id;
    v_bucket := coalesce(
      v_buckets->v_food_id,
      jsonb_build_object(
        'foodItemId', v_food_id,
        'fallbackName', v_sfo_row.food_name_snapshot,
        'fallbackCategory', coalesce(nullif(v_sfo_row.category_id_snapshot, ''), v_sfo_row.category_snapshot),
        'fallbackCategoryLabel', v_sfo_row.category_label_snapshot,
        'fallbackItemType', v_sfo_row.item_type_snapshot,
        'bookingQuantity', 0,
        'sessionQuantity', 0,
        'sourceBookingId', null,
        'sourceSessionOrderIds', '[]'::jsonb,
        'invalidQtyIssue', null
      )
    );
    v_bucket := jsonb_set(v_bucket, '{sessionQuantity}', to_jsonb(coalesce((v_bucket->>'sessionQuantity')::integer, 0) + v_sfo_row.quantity));
    v_bucket := jsonb_set(v_bucket, '{sourceSessionOrderIds}', (v_bucket->'sourceSessionOrderIds') || to_jsonb(v_sfo_row.id));
    v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
  end loop;

  for v_item_key in
    select k
    from jsonb_object_keys(v_buckets) as k
    left join public.pos_food_items pfi on pfi.id = k
    left join public.pos_food_categories pfc on pfc.id = pfi.category_id
    order by coalesce(pfc.sort_order, 9999) asc, coalesce(pfi.sort_order, 9999) asc, k asc
  loop
    v_bucket := v_buckets->v_item_key;
    v_booking_qty := coalesce((v_bucket->>'bookingQuantity')::integer, 0);
    v_session_qty := coalesce((v_bucket->>'sessionQuantity')::integer, 0);
    v_total_qty := v_booking_qty + v_session_qty;

    select * into v_catalog from public.pos_food_items pfi where pfi.id = v_item_key;
    if found then
      select * into v_cat from public.pos_food_categories c where c.id = v_catalog.category_id;
    end if;

    if nullif(v_bucket->>'invalidQtyIssue', '') is not null then
      v_name := coalesce(v_catalog.display_name, nullif(v_bucket->>'fallbackName', ''), v_item_key);
      v_category_id := coalesce(v_cat.id, v_catalog.category_id, nullif(v_bucket->>'fallbackCategory', ''), 'uncategorized');
      v_cat_label := coalesce(v_cat.name, v_catalog.category_label, nullif(v_bucket->>'fallbackCategoryLabel', ''), 'Menu');
      v_cat_sort := coalesce(v_cat.sort_order, 999);
      v_item_type := coalesce(v_catalog.item_type, nullif(v_bucket->>'fallbackItemType', ''), 'FOOD');
      v_is_price_ok := false;
      v_issue_reason := v_bucket->>'invalidQtyIssue';
    elsif v_catalog.id is null then
      v_name := coalesce(nullif(v_bucket->>'fallbackName', ''), v_item_key);
      v_category_id := coalesce(nullif(v_bucket->>'fallbackCategory', ''), 'uncategorized');
      v_cat_label := coalesce(nullif(v_bucket->>'fallbackCategoryLabel', ''), 'Menu');
      v_cat_sort := 999;
      v_item_type := coalesce(nullif(v_bucket->>'fallbackItemType', ''), 'FOOD');
      v_is_price_ok := false;
      v_issue_reason := format('Unknown food item "%s" (%s) cannot be resolved in approved menu.', v_name, v_item_key);
    elsif not v_catalog.is_active or not coalesce(v_cat.is_active, false) then
      v_name := v_catalog.display_name;
      v_category_id := coalesce(v_cat.id, v_catalog.category_id);
      v_cat_label := coalesce(v_cat.name, v_catalog.category_label);
      v_cat_sort := coalesce(v_cat.sort_order, 999);
      v_item_type := coalesce(v_catalog.item_type, 'FOOD');
      v_is_price_ok := false;
      v_issue_reason := format('Food item "%s" is archived and cannot be finalized.', v_name);
    elsif v_catalog.price_inr is null or v_catalog.price_inr <= 0 then
      v_name := v_catalog.display_name;
      v_category_id := coalesce(v_cat.id, v_catalog.category_id);
      v_cat_label := coalesce(v_cat.name, v_catalog.category_label);
      v_cat_sort := coalesce(v_cat.sort_order, 999);
      v_item_type := coalesce(v_catalog.item_type, 'FOOD');
      v_is_price_ok := false;
      v_issue_reason := format('Price not configured for "%s". Configure price before ending session.', v_name);
    else
      v_name := v_catalog.display_name;
      v_category_id := v_cat.id;
      v_cat_label := v_cat.name;
      v_cat_sort := v_cat.sort_order;
      v_item_type := v_catalog.item_type;
      v_is_price_ok := true;
      v_issue_reason := null;
    end if;

    if v_issue_reason is not null then
      v_issues := v_issues || to_jsonb(v_issue_reason);
      v_line_total := null;
    else
      v_line_total := v_catalog.price_inr * v_total_qty;
      v_food_subtotal := v_food_subtotal + v_line_total;
    end if;

    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object(
        'foodItemId', v_item_key,
        'foodName', v_name,
        'category', v_category_id,
        'categoryLabel', v_cat_label,
        'categoryId', v_category_id,
        'categoryName', v_cat_label,
        'categorySortOrder', v_cat_sort,
        'itemType', v_item_type,
        'bookingQuantity', v_booking_qty,
        'sessionQuantity', v_session_qty,
        'quantity', v_total_qty,
        'unitPriceInr', case when v_is_price_ok then v_catalog.price_inr else null end,
        'lineTotalInr', v_line_total,
        'isActive', (coalesce(v_catalog.is_active, false) and coalesce(v_cat.is_active, false)),
        'isPriceConfigured', v_is_price_ok,
        'issueReason', v_issue_reason,
        'sourceBookingId', v_bucket->'sourceBookingId',
        'sourceSessionOrderIds', coalesce(v_bucket->'sourceSessionOrderIds', '[]'::jsonb),
        'sortOrder', coalesce(v_catalog.sort_order, 999)
      )
    );
  end loop;

  return jsonb_build_object(
    'sessionId', v_session.id,
    'bookingId', v_session.booking_id,
    'bookingGroupId', v_session.group_id,
    'bookingFoodAlreadyClaimedByBillNumber', v_claimed_bill_number,
    'lines', v_lines,
    'hasFood', jsonb_array_length(v_lines) > 0,
    'foodSubtotalInr', v_food_subtotal,
    'canFinalize', (jsonb_array_length(v_lines) > 0 and jsonb_array_length(v_issues) = 0),
    'blockingIssues', v_issues
  );
end;
$$;

create or replace function public.rd_save_session_food_orders(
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
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sfo_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_mode text;
  v_items jsonb;
  v_session public.sessions%rowtype;
  v_elem jsonb;
  v_food_id text;
  v_qty integer;
  v_qty_text text;
  v_existing_qty integer := 0;
  v_food public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_seen text[] := array[]::text[];
  v_orders jsonb;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  v_mode := upper(coalesce(nullif(btrim(p_payload->>'mode'), ''), 'SET'));
  v_items := coalesce(p_payload->'items', '[]'::jsonb);

  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;
  if v_mode not in ('SET', 'ADD') then
    raise exception 'Food order save mode must be SET or ADD.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_items) <> 'array' then
    raise exception 'items must be a JSON array.' using errcode = '22023';
  end if;

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'save_session_food_orders'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;
  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot modify food items on a session in status "%".', v_session.status;
  end if;
  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'Session already has a finalized bill and food orders cannot be modified.';
  end if;

  for v_elem in select value from jsonb_array_elements(v_items)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each food line must be an object.' using errcode = '22023';
    end if;

    v_food_id := lower(btrim(coalesce(v_elem->>'foodItemId', v_elem->>'itemId', '')));
    if v_food_id = '' then
      raise exception 'foodItemId is required for each food item.' using errcode = '22023';
    end if;

    if v_food_id = any(v_seen) then
      raise exception 'Duplicate foodItemId % in food order submission.', v_food_id using errcode = '22023';
    end if;
    v_seen := array_append(v_seen, v_food_id);

    select * into v_food from public.pos_food_items where id = v_food_id;
    if not found then
      raise exception 'Food item "%" is invalid.', v_food_id using errcode = '22023';
    end if;

    select * into v_cat from public.pos_food_categories where id = v_food.category_id;

    v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
    if v_qty_text !~ '^[0-9]+$' or length(v_qty_text) > 4 then
      raise exception 'Quantity for % must be a whole positive integer.', v_food.display_name using errcode = '22023';
    end if;
    v_qty := v_qty_text::integer;
    if v_qty < 1 or v_qty > 999 then
      raise exception 'Quantity for % must be between 1 and 999.', v_food.display_name using errcode = '22023';
    end if;

    select coalesce(sfo.quantity, 0) into v_existing_qty
    from public.session_food_orders sfo
    where sfo.session_id = v_session.id
      and sfo.food_item_id = v_food.id;
    v_existing_qty := coalesce(v_existing_qty, 0);

    if (not v_food.is_active or not coalesce(v_cat.is_active, false))
       and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Food item "%" is archived and cannot be ordered.', v_food.display_name using errcode = '22023';
    end if;

    if (v_food.price_inr is null or v_food.price_inr <= 0)
       and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Ordering is disabled for "%" until its price is configured.', v_food.display_name
        using errcode = '22023';
    end if;

    if v_mode = 'ADD' then
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, category_id_snapshot, item_type_snapshot,
        quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_cat.id,
        v_cat.name, v_cat.id, v_food.item_type,
        v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = least(999, public.session_food_orders.quantity + excluded.quantity),
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          category_id_snapshot = excluded.category_id_snapshot,
          item_type_snapshot = excluded.item_type_snapshot,
          updated_by = v_actor,
          updated_at = now();
    else
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, category_id_snapshot, item_type_snapshot,
        quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_cat.id,
        v_cat.name, v_cat.id, v_food.item_type,
        v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = excluded.quantity,
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          category_id_snapshot = excluded.category_id_snapshot,
          item_type_snapshot = excluded.item_type_snapshot,
          updated_by = v_actor,
          updated_at = now();
    end if;
  end loop;

  if v_mode = 'SET' then
    delete from public.session_food_orders
    where session_id = v_session.id
      and not (food_item_id = any(v_seen));
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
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
    )
    order by sfo.created_at asc, sfo.food_item_id asc
  ), '[]'::jsonb)
  into v_orders
  from public.session_food_orders sfo
  where sfo.session_id = v_session.id;

  insert into public.session_food_order_events (
    session_id, mutation_id, save_mode, submitted_items, resulting_orders, actor_uid
  ) values (
    v_session.id, v_mutation_id, v_mode, v_items, v_orders, v_actor
  )
  on conflict (mutation_id) do nothing;

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'foodOrders', v_orders,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'save_session_food_orders',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  return v_result;
end;
$$;

create or replace function public.rd_session_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', sb.id::text,
    'billNumber', sb.bill_number,
    'sessionId', sb.session_id,
    'bookingId', sb.booking_id,
    'bookingGroupId', sb.booking_group_id,
    'bookingFoodClaimed', sb.booking_food_claimed,
    'businessDate', sb.business_date::text,
    'tokenNumber', sb.token_number,
    'tokenDisplay', sb.token_display,
    'stationId', sb.station_id,
    'setupNameSnapshot', sb.setup_name_snapshot,
    'setupTitleSnapshot', sb.setup_title_snapshot,
    'platformSnapshot', sb.platform_snapshot,
    'playerCountSnapshot', sb.player_count_snapshot,
    'customerNameSnapshot', sb.customer_name_snapshot,
    'customerPhoneSnapshot', sb.customer_phone_snapshot,
    'actualPlayedSeconds', sb.actual_played_seconds,
    'actualDurationDisplay', sb.actual_duration_display,
    'totalPauseSecondsSnapshot', sb.total_pause_seconds_snapshot,
    'foodSubtotalInr', sb.food_subtotal_inr,
    'gameplayAmountInr', sb.gameplay_amount_inr,
    'finalTotalInr', sb.final_total_inr,
    'currency', 'INR',
    'printStatus', sb.print_status,
    'lastPrintJobId', sb.last_print_job_id::text,
    'printAttempts', sb.print_attempts,
    'printedAtIso', sb.printed_at,
    'lastPrintError', sb.last_print_error,
    'createdBy', sb.created_by,
    'createdAtIso', sb.created_at,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', i.id::text,
          'billId', i.bill_id::text,
          'foodItemId', i.food_item_id,
          'foodNameSnapshot', i.food_name_snapshot,
          'categorySnapshot', coalesce(nullif(i.category_id_snapshot, ''), i.category_snapshot),
          'categoryLabelSnapshot', i.category_label_snapshot,
          'categoryIdSnapshot', coalesce(nullif(i.category_id_snapshot, ''), i.category_snapshot),
          'categoryNameSnapshot', i.category_label_snapshot,
          'itemTypeSnapshot', i.item_type_snapshot,
          'unitPriceSnapshotInr', i.unit_price_snapshot_inr,
          'bookingQuantity', i.booking_quantity,
          'sessionQuantity', i.session_quantity,
          'quantity', i.quantity,
          'lineTotalInr', i.line_total_inr,
          'sourceBookingId', i.source_booking_id,
          'sourceSessionOrderIds', i.source_session_order_ids,
          'sortOrder', i.sort_order,
          'createdAtIso', i.created_at
        )
        order by i.sort_order asc, i.created_at asc
      )
      from public.session_bill_items i
      where i.bill_id = sb.id
    ), '[]'::jsonb),
    'printJobs', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', pj.id::text,
          'billId', pj.bill_id::text,
          'jobType', pj.job_type,
          'idempotencyKey', pj.idempotency_key,
          'status', pj.status,
          'printerConnectionType', pj.printer_connection_type,
          'printerDeviceName', pj.printer_device_name,
          'errorMessage', pj.error_message,
          'printedAtIst', pj.printed_at_ist,
          'actorUid', pj.actor_uid,
          'createdAtIso', pj.created_at,
          'updatedAtIso', pj.updated_at
        )
        order by pj.created_at desc
      )
      from public.session_bill_print_jobs pj
      where pj.bill_id = sb.id
    ), '[]'::jsonb)
  )
  from public.session_bills sb
  where sb.id = p_bill_id;
$$;

create or replace function public.rd_finalize_session_bill(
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
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sb_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_gameplay_raw jsonb;
  v_gameplay_text text;
  v_gameplay_inr integer;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_now timestamptz := now();
  v_close_boundary timestamptz;
  v_effective_now timestamptz;
  v_effective_end timestamptz;
  v_pause_end timestamptz;
  v_pause_seconds integer := 0;
  v_total_pause_seconds integer := 0;
  v_actual_played_seconds integer := 0;
  v_duration_display text;
  v_consolidated jsonb;
  v_line jsonb;
  v_food_subtotal integer := 0;
  v_final_total integer := 0;
  v_booking_food_claimed boolean := false;
  v_bill_id uuid;
  v_bill_number text;
  v_business_date date;
  v_sort_idx integer := 0;
  v_is_post_close boolean := false;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_exp_ver_text := btrim(coalesce(p_payload->>'expectedVersion', ''));
  if v_exp_ver_text <> '' then
    if v_exp_ver_text !~ '^[0-9]+$' or length(v_exp_ver_text) > 18 then
      raise exception 'expectedVersion must be a valid non-negative integer.' using errcode = '22023';
    end if;
    v_expected_ver := v_exp_ver_text::bigint;
  end if;

  v_gameplay_raw := p_payload->'gameplayAmountInr';
  if v_gameplay_raw is null or jsonb_typeof(v_gameplay_raw) not in ('number', 'string') then
    raise exception 'Gameplay amount is required and cannot be blank.' using errcode = '22023';
  end if;

  v_gameplay_text := btrim(coalesce(p_payload->>'gameplayAmountInr', ''));
  if v_gameplay_text !~ '^[0-9]+$' or length(v_gameplay_text) > 8 then
    raise exception 'Gameplay amount must be a whole non-negative INR integer.' using errcode = '22023';
  end if;
  v_gameplay_inr := v_gameplay_text::integer;
  if v_gameplay_inr < 0 or v_gameplay_inr > 10000000 then
    raise exception 'Gameplay amount out of valid bounds (0..10000000).' using errcode = '22023';
  end if;

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'finalize_session_bill'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('session_finalize:' || v_session_id));

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;

  if v_expected_ver is not null and v_session.version <> v_expected_ver then
    raise exception 'Session state changed concurrently (expected v%, actual v%). Refresh and review before ending.',
      v_expected_ver, v_session.version;
  end if;

  if v_session.status not in ('active', 'paused', 'completed') then
    raise exception 'Session % is in status "%" and cannot be billed.', v_session.id, v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'A final bill already exists for session %.', v_session.id;
  end if;

  v_is_post_close := (v_session.status = 'completed');

  select * into v_station from public.stations where id = v_session.station_id;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, true);

  if not coalesce((v_consolidated->>'hasFood')::boolean, false) then
    raise exception 'No consolidated food items exist on this session; use standard End Session.';
  end if;

  if not coalesce((v_consolidated->>'canFinalize')::boolean, false) then
    raise exception '%', coalesce(
      (v_consolidated->'blockingIssues'->>0),
      'One or more food items lack an active approved price.'
    );
  end if;

  v_food_subtotal := (v_consolidated->>'foodSubtotalInr')::integer;
  v_final_total := v_gameplay_inr + v_food_subtotal;

  v_close_boundary := (((((coalesce(v_session.actual_start_time, v_session.start_time)) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata');
  v_effective_now := least(v_now, v_close_boundary);
  v_total_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));

  if not v_is_post_close then
    if v_session.is_paused and v_session.current_pause_start is not null then
      v_pause_end := greatest(v_session.current_pause_start, v_effective_now);
      v_pause_seconds := greatest(0, round(extract(epoch from (v_pause_end - v_session.current_pause_start)))::integer);
      update public.session_pause_intervals
      set resumed_at = v_pause_end,
          duration_seconds = v_pause_seconds
      where session_id = v_session.id
        and resumed_at is null;
      v_total_pause_seconds := v_total_pause_seconds + v_pause_seconds;
    end if;
    v_effective_end := v_effective_now;
  else
    v_effective_end := least(coalesce(v_session.final_end_time, v_session.completed_at, v_effective_now), v_close_boundary);
  end if;

  v_actual_played_seconds := greatest(
    0,
    floor(extract(epoch from (v_effective_end - coalesce(v_session.actual_start_time, v_session.start_time))))::integer - v_total_pause_seconds
  );
  v_duration_display := public.rd_session_format_duration_display(v_actual_played_seconds);

  for v_line in select value from jsonb_array_elements(v_consolidated->'lines')
  loop
    if coalesce((v_line->>'bookingQuantity')::integer, 0) > 0 then
      v_booking_food_claimed := true;
    end if;
  end loop;

  v_bill_number := public.rd_session_next_bill_number();
  v_business_date := coalesce(v_session.business_date, (v_now at time zone 'Asia/Kolkata')::date);

  insert into public.session_bills (
    bill_number, session_id, booking_id, booking_group_id, booking_food_claimed,
    business_date, token_number, token_display, station_id, setup_name_snapshot,
    setup_title_snapshot, platform_snapshot, player_count_snapshot,
    customer_name_snapshot, customer_phone_snapshot,
    actual_played_seconds, actual_duration_display, total_pause_seconds_snapshot,
    food_subtotal_inr, gameplay_amount_inr, final_total_inr,
    print_status, mutation_id, created_by, created_at
  ) values (
    v_bill_number, v_session.id, v_session.booking_id, v_session.group_id, v_booking_food_claimed,
    v_business_date, v_session.token_number, v_session.token_display, v_session.station_id,
    coalesce(v_station.name, v_session.setup_title), v_session.setup_title, v_session.platform,
    v_session.player_count, coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
    v_session.customer_phone, v_actual_played_seconds, v_duration_display, v_total_pause_seconds,
    v_food_subtotal, v_gameplay_inr, v_final_total, 'NOT_PRINTED', v_mutation_id, v_actor, v_now
  )
  returning id into v_bill_id;

  for v_line in select value from jsonb_array_elements(v_consolidated->'lines')
  loop
    v_sort_idx := v_sort_idx + 1;
    insert into public.session_bill_items (
      bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
      category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, booking_quantity, session_quantity, quantity,
      line_total_inr, source_booking_id, source_session_order_ids, sort_order
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodName',
      coalesce(nullif(v_line->>'categoryId', ''), v_line->>'category'),
      coalesce(nullif(v_line->>'categoryName', ''), v_line->>'categoryLabel'),
      coalesce(nullif(v_line->>'categoryId', ''), v_line->>'category'),
      coalesce(nullif(v_line->>'itemType', ''), 'FOOD'),
      (v_line->>'unitPriceInr')::integer,
      (v_line->>'bookingQuantity')::integer,
      (v_line->>'sessionQuantity')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(v_line->>'sourceBookingId', ''),
      coalesce(v_line->'sourceSessionOrderIds', '[]'::jsonb),
      v_sort_idx
    );
  end loop;

  update public.session_pending_food_bills
  set status = 'FINALIZED',
      finalized_bill_id = v_bill_id,
      updated_at = v_now
  where session_id = v_session.id
    and status <> 'FINALIZED';

  if not v_is_post_close then
    perform set_config('rd_session_bill.closure_mode', 'FINALIZE_BILL', true);
    update public.sessions
    set total_pause_seconds = v_total_pause_seconds,
        status = 'completed',
        is_paused = false,
        current_pause_start = null,
        final_end_time = v_effective_end,
        completed_at = v_now,
        version = version + 1
    where id = v_session.id;
    perform set_config('rd_session_bill.closure_mode', '', true);

    if v_session.booking_id is not null then
      update public.bookings
      set status = 'COMPLETED',
          version = version + 1
      where id = v_session.booking_id;
    end if;

    perform public.refresh_station_status(v_session.station_id);
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'session', public.rd_session_json(v_session.id),
    'bill', public.rd_session_bill_json(v_bill_id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'finalize_session_bill',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id,
    case when v_is_post_close then 'SESSION_BILL_FINALIZED_POST_CLOSE' else 'SESSION_ENDED' end,
    v_result, v_actor
  );

  return v_result;
end;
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
        'id', t.id, 'sessionId', t.session_id, 'fromStationId', t.from_station_id, 'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id, 'toStationName', t.to_station_name, 'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service, 'transferredAt', t.transferred_at, 'createdAt', t.created_at
      ) order by t.transferred_at asc)
      from public.session_transfers t where t.session_id = s.id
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
$$;

-- ==============================================================================
-- 7. POS Validation, Bill Snapshots & Dynamic Financial Reporting RPCs
-- ==============================================================================

create or replace function public.rd_pos_calculate_validated_food_lines(
  p_food_lines jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_line jsonb;
  v_idx integer := 0;
  v_food_id text;
  v_seen_foods text[] := array[]::text[];
  v_food public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_qty integer;
  v_line_total integer;
  v_food_subtotal integer := 0;
  v_resolved_lines jsonb := '[]'::jsonb;
begin
  if p_food_lines is null or jsonb_typeof(p_food_lines) = 'null' then
    return jsonb_build_object('foodSubtotalInr', 0, 'foodLines', '[]'::jsonb);
  end if;

  if jsonb_typeof(p_food_lines) <> 'array' then
    raise exception 'foodLines must be a JSON array.';
  end if;

  if jsonb_array_length(p_food_lines) = 0 then
    return jsonb_build_object('foodSubtotalInr', 0, 'foodLines', '[]'::jsonb);
  end if;

  for v_line in select value from jsonb_array_elements(p_food_lines)
  loop
    v_idx := v_idx + 1;
    v_food_id := nullif(trim(v_line->>'foodItemId'), '');
    if v_food_id is null then
      raise exception 'Each food line item requires foodItemId.';
    end if;

    if v_food_id = any(v_seen_foods) then
      raise exception 'Duplicate food item % in the same POS bill is not allowed.', v_food_id;
    end if;
    v_seen_foods := array_append(v_seen_foods, v_food_id);

    select * into v_food
    from public.pos_food_items f
    where f.id = v_food_id and f.is_active = true;

    if not found then
      raise exception 'Invalid or inactive POS food item "%".', v_food_id;
    end if;

    select * into v_cat
    from public.pos_food_categories c
    where c.id = v_food.category_id and c.is_active = true;

    if not found then
      raise exception 'Category for POS food item "%" is archived.', v_food.display_name;
    end if;

    if v_food.price_inr is null or v_food.price_inr <= 0 then
      raise exception 'Price not configured for POS food item "%". Bill rejected.', v_food.display_name;
    end if;

    v_qty := public.rd_pos_parse_json_int(v_line->'quantity', 'quantity');
    if v_qty < 1 or v_qty > 100 then
      raise exception 'Quantity % is out of bounds (1..100) for food item %.', v_qty, v_food.display_name;
    end if;

    v_line_total := v_food.price_inr * v_qty;
    v_food_subtotal := v_food_subtotal + v_line_total;

    v_resolved_lines := v_resolved_lines || jsonb_build_array(
      jsonb_build_object(
        'foodItemId', v_food.id,
        'foodNameSnapshot', v_food.display_name,
        'categorySnapshot', v_cat.id,
        'categoryLabelSnapshot', v_cat.name,
        'categoryIdSnapshot', v_cat.id,
        'categoryNameSnapshot', v_cat.name,
        'itemTypeSnapshot', v_food.item_type,
        'unitPriceSnapshotInr', v_food.price_inr,
        'quantity', v_qty,
        'lineTotalInr', v_line_total,
        'sortOrder', v_idx
      )
    );
  end loop;

  return jsonb_build_object(
    'foodSubtotalInr', v_food_subtotal,
    'foodLines', v_resolved_lines
  );
end;
$$;

create or replace function public.rd_pos_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', b.id::text,
    'billNumber', b.bill_number,
    'businessDate', b.business_date::text,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'initialSubtotalInr', b.initial_subtotal_inr,
    'extensionSubtotalInr', b.extension_subtotal_inr,
    'setupSubtotalInr', (b.initial_subtotal_inr + b.extension_subtotal_inr),
    'foodSubtotalInr', b.food_subtotal_inr,
    'totalAmountInr', b.total_amount_inr,
    'paymentMode', b.payment_mode,
    'paymentStatus', b.payment_status,
    'cashAmountInr', b.cash_paid_total_inr,
    'upiAmountInr', b.upi_paid_total_inr,
    'totalReceivedInr', b.total_received_inr,
    'correctionCount', b.correction_count,
    'currency', 'INR',
    'pricingSnapshotAtIso', b.pricing_snapshot_at,
    'pricingVersion', b.pricing_version,
    'version', b.version,
    'createdBy', b.created_by,
    'createdAtIso', b.created_at,
    'updatedBy', b.updated_by,
    'updatedAtIso', b.updated_at,
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', i.id::text,
          'billId', i.bill_id::text,
          'setupId', i.setup_id,
          'setupCodeSnapshot', i.setup_code_snapshot,
          'setupNameSnapshot', i.setup_name_snapshot,
          'categorySnapshot', i.category_snapshot,
          'categoryLabelSnapshot', i.category_label_snapshot,
          'platformSnapshot', i.platform_snapshot,
          'playerCount', i.player_count,
          'initialHours', i.initial_hours,
          'initialDurationMinutes', i.initial_duration_minutes,
          'extensionCount', i.extension_count,
          'extensionDurationMinutes', i.extended_minutes,
          'totalDurationMinutes', i.total_duration_minutes,
          'hourlyRateSnapshotInr', i.hourly_rate_snapshot_inr,
          'extensionRate30mSnapshotInr', i.extension_rate_snapshot_inr,
          'initialAmountInr', i.base_amount_inr,
          'extensionAmountInr', i.extension_amount_inr,
          'lineTotalInr', i.line_total_inr,
          'pricingVersionSnapshot', b.pricing_version,
          'createdAtIso', i.created_at
        )
        order by i.sort_order asc, i.created_at asc
      )
      from public.pos_bill_items i
      where i.bill_id = b.id
    ), '[]'::jsonb),
    'foodItems', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', f.id::text,
          'billId', f.bill_id::text,
          'foodItemId', f.food_item_id,
          'foodNameSnapshot', f.food_name_snapshot,
          'categorySnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryLabelSnapshot', f.category_label_snapshot,
          'categoryIdSnapshot', coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot),
          'categoryNameSnapshot', f.category_label_snapshot,
          'itemTypeSnapshot', f.item_type_snapshot,
          'unitPriceSnapshotInr', f.unit_price_snapshot_inr,
          'quantity', f.quantity,
          'lineTotalInr', f.line_total_inr,
          'sortOrder', f.sort_order,
          'createdAtIso', f.created_at
        )
        order by f.sort_order asc, f.created_at asc
      )
      from public.pos_bill_food_items f
      where f.bill_id = b.id
    ), '[]'::jsonb),
    'categorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'category', grp.category_snapshot,
          'categoryLabel', grp.category_label_snapshot,
          'setupCount', grp.setup_count,
          'totalPlayers', grp.total_players,
          'initialAmountInr', grp.initial_amount_inr,
          'extensionAmountInr', grp.extension_amount_inr,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc
      )
      from (
        select
          i.category_snapshot,
          min(i.category_label_snapshot) as category_label_snapshot,
          count(*)::integer as setup_count,
          sum(i.player_count)::integer as total_players,
          sum(i.base_amount_inr)::integer as initial_amount_inr,
          sum(i.extension_amount_inr)::integer as extension_amount_inr,
          sum(i.line_total_inr)::integer as subtotal_inr,
          case i.category_snapshot
            when '32_ps4' then 1
            when '50_ps5' then 2
            when '50_ps4' then 3
            when '65_ps5' then 4
            when 'pro_pc' then 5
            else 6
          end as cat_rank
        from public.pos_bill_items i
        where i.bill_id = b.id
        group by i.category_snapshot
      ) grp
    ), '[]'::jsonb),
    'foodCategorySubtotals', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'categoryId', grp.cat_key,
          'category', grp.cat_key,
          'categoryLabel', grp.cat_label,
          'categorySortOrder', grp.cat_rank,
          'itemCount', grp.item_count,
          'totalQuantity', grp.total_quantity,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc, grp.cat_label asc
      )
      from (
        select
          coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot) as cat_key,
          min(f.category_label_snapshot) as cat_label,
          count(*)::integer as item_count,
          sum(f.quantity)::integer as total_quantity,
          sum(f.line_total_inr)::integer as subtotal_inr,
          coalesce(min(c.sort_order), 9999) as cat_rank
        from public.pos_bill_food_items f
        left join public.pos_food_categories c
          on c.id = coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
        where f.bill_id = b.id
        group by coalesce(nullif(f.category_id_snapshot, ''), f.category_snapshot)
      ) grp
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id::text,
          'billId', p.bill_id::text,
          'paymentGroupId', p.payment_group_id::text,
          'entryType', p.entry_type,
          'method', p.method,
          'amountInr', p.amount_inr,
          'received', true,
          'correctionId', p.correction_id::text,
          'referenceNote', p.reference_note,
          'actorUid', p.actor_uid,
          'mutationId', p.mutation_id,
          'createdAtIso', p.recorded_at
        )
        order by p.recorded_at asc, p.id asc
      )
      from public.pos_bill_payments p
      where p.bill_id = b.id
    ), '[]'::jsonb),
    'corrections', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id::text,
          'billId', c.bill_id::text,
          'billNumber', c.bill_number,
          'correctionReason', c.correction_reason,
          'beforeSnapshot', c.before_snapshot,
          'afterSnapshot', c.after_snapshot,
          'correctedBy', c.corrected_by,
          'correctedAtIso', c.corrected_at
        )
        order by c.corrected_at desc, c.id desc
      )
      from public.pos_bill_correction_audit c
      where c.bill_id = b.id
    ), '[]'::jsonb)
  )
  from public.pos_bills b
  where b.id = p_bill_id
    and public.is_rd_firebase_staff();
$$;

create or replace function public.rd_pos_create_bill(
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
  v_actor text := public.rd_pos_require_staff();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posmut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_business_date date := (v_now at time zone 'Asia/Kolkata')::date;
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_payment_input jsonb;
  v_resolved_pay jsonb;
  v_init_subtotal integer := 0;
  v_ext_subtotal integer := 0;
  v_food_subtotal integer := 0;
  v_bill_total integer := 0;
  v_cash_amt integer;
  v_upi_amt integer;
  v_pay_mode text;
  v_ref_note text;
  v_bill_id uuid := gen_random_uuid();
  v_bill_number text;
  v_pay_group_id uuid := gen_random_uuid();
  v_customer_name text;
  v_customer_phone text;
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item is required.';
  end if;

  if v_has_setup_lines then
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_init_subtotal := (v_pricing->>'initialSubtotalInr')::integer;
    v_ext_subtotal := (v_pricing->>'extensionSubtotalInr')::integer;
  else
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  end if;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_food_subtotal := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_bill_total := v_init_subtotal + v_ext_subtotal + v_food_subtotal;

  v_payment_input := case
    when p_payload ? 'payment' and jsonb_typeof(p_payload->'payment') = 'object'
      then p_payload->'payment'
    else jsonb_build_object(
      'mode', p_payload->>'paymentMode',
      'manualCashAmountInr', p_payload->>'manualCashAmountInr',
      'cashAmountInr', p_payload->>'cashAmountInr',
      'upiAmountInr', p_payload->>'upiAmountInr',
      'referenceNote', p_payload->>'referenceNote'
    )
  end;

  v_resolved_pay := public.rd_pos_resolve_payment_split(v_payment_input, v_bill_total);
  v_pay_mode := v_resolved_pay->>'paymentMode';
  v_cash_amt := (v_resolved_pay->>'cashAmountInr')::integer;
  v_upi_amt := (v_resolved_pay->>'upiAmountInr')::integer;
  v_ref_note := nullif(trim(v_resolved_pay->>'referenceNote'), '');

  v_bill_number := public.rd_pos_next_rd_bill_id();
  v_customer_name := coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer');
  v_customer_phone := nullif(trim(p_payload->>'customerPhone'), '');

  insert into public.pos_bills (
    id, bill_number, business_date, customer_name, customer_phone,
    initial_subtotal_inr, extension_subtotal_inr, food_subtotal_inr, total_amount_inr,
    cash_paid_total_inr, upi_paid_total_inr, total_received_inr,
    payment_mode, payment_status, correction_count,
    pricing_snapshot_at, pricing_version, mutation_id, version,
    created_by, created_at, updated_by, updated_at
  ) values (
    v_bill_id, v_bill_number, v_business_date, v_customer_name, v_customer_phone,
    v_init_subtotal, v_ext_subtotal, v_food_subtotal, v_bill_total,
    v_cash_amt, v_upi_amt, v_cash_amt + v_upi_amt,
    v_pay_mode, 'PAID', 0,
    v_now, '2026-pos-food-catalog-v3:' || public.rd_food_catalog_version(), v_mutation_id, 1,
    v_actor, v_now, v_actor, v_now
  );

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr, sort_order, created_at
    ) values (
      v_bill_id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer, (v_line->>'sortOrder')::integer, v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  if v_cash_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'CASH', v_cash_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  if v_upi_amt > 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill_id, v_pay_group_id, 'INITIAL', 'UPI', v_upi_amt,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'paymentGroupId', v_pay_group_id::text,
    'bill', public.rd_pos_bill_json(v_bill_id)
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_create_bill', v_bill_id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

create or replace function public.rd_pos_correct_bill(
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
  v_actor text := public.rd_pos_require_staff();
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'poscorr_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_now timestamptz := now();
  v_bill_id_raw text;
  v_bill_uuid uuid;
  v_expected_version bigint;
  v_reason text;
  v_bill public.pos_bills%rowtype;
  v_before_snapshot jsonb;
  v_after_snapshot jsonb;
  v_lines_raw jsonb;
  v_food_lines_raw jsonb;
  v_has_setup_lines boolean := false;
  v_has_food_lines boolean := false;
  v_pricing jsonb;
  v_food_pricing jsonb;
  v_new_init integer := 0;
  v_new_ext integer := 0;
  v_new_food integer := 0;
  v_new_total integer := 0;
  v_new_cash integer;
  v_new_upi integer;
  v_new_mode text;
  v_delta_cash integer;
  v_delta_upi integer;
  v_customer_name text;
  v_customer_phone text;
  v_ref_note text;
  v_corr_id uuid := gen_random_uuid();
  v_pay_group_id uuid := gen_random_uuid();
  v_line jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Correction payload must be a JSON object.';
  end if;

  v_payload_hash := public.rd_pos_payload_hash(p_payload);
  perform pg_advisory_xact_lock(hashtext('pos_mut:' || v_mutation_id));

  select r.result, r.actor_uid, r.payload_hash
  into v_existing, v_existing_actor, v_existing_hash
  from public.pos_mutation_receipts r
  where r.mutation_id = v_mutation_id;

  if found then
    if v_existing_actor <> v_actor then
      raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
    end if;
    if v_existing_hash <> v_payload_hash then
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different correction payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  if v_bill_id_raw is null then
    raise exception 'billId is required to correct a POS bill.';
  end if;

  begin
    v_bill_uuid := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw;
  end;

  v_reason := trim(coalesce(p_payload->>'correctionReason', ''));
  if length(v_reason) < 2 then
    raise exception 'A correction reason (at least 2 characters) is required.';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_uuid
  for update;

  if not found then
    raise exception 'POS bill % not found (it may have been permanently deleted).', v_bill_id_raw;
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null' then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'Concurrency conflict: bill % was updated by another staff member (expected v%, actual v%). Refresh and try again.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  v_before_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  v_lines_raw := p_payload->'lines';
  v_food_lines_raw := p_payload->'foodLines';

  if v_lines_raw is not null and jsonb_typeof(v_lines_raw) <> 'null' then
    if jsonb_typeof(v_lines_raw) <> 'array' then
      raise exception 'lines must be a JSON array.';
    end if;
    v_has_setup_lines := jsonb_array_length(v_lines_raw) > 0;
  end if;

  if v_food_lines_raw is not null and jsonb_typeof(v_food_lines_raw) <> 'null' then
    if jsonb_typeof(v_food_lines_raw) <> 'array' then
      raise exception 'foodLines must be a JSON array.';
    end if;
    v_has_food_lines := jsonb_array_length(v_food_lines_raw) > 0;
  end if;

  if not v_has_setup_lines and not v_has_food_lines then
    raise exception 'At least one POS setup or food item must remain on the bill.';
  end if;

  if v_has_setup_lines then
    v_pricing := public.rd_pos_calculate_validated_lines(v_lines_raw);
    v_new_init := (v_pricing->>'initialSubtotalInr')::integer;
    v_new_ext := (v_pricing->>'extensionSubtotalInr')::integer;
  else
    v_pricing := jsonb_build_object('initialSubtotalInr', 0, 'extensionSubtotalInr', 0, 'totalAmountInr', 0, 'lines', '[]'::jsonb);
  end if;

  v_food_pricing := public.rd_pos_calculate_validated_food_lines(v_food_lines_raw);
  v_new_food := (v_food_pricing->>'foodSubtotalInr')::integer;
  v_new_total := v_new_init + v_new_ext + v_new_food;

  v_new_cash := public.rd_pos_parse_json_int(p_payload->'cashAmountInr', 'cashAmountInr');
  v_new_upi := public.rd_pos_parse_json_int(p_payload->'upiAmountInr', 'upiAmountInr');
  v_new_mode := public.rd_pos_compute_payment_mode(v_new_cash, v_new_upi, v_new_total);

  v_delta_cash := v_new_cash - v_bill.cash_paid_total_inr;
  v_delta_upi := v_new_upi - v_bill.upi_paid_total_inr;

  v_customer_name := case
    when p_payload ? 'customerName' then coalesce(nullif(trim(p_payload->>'customerName'), ''), 'Walk-in Customer')
    else v_bill.customer_name
  end;
  v_customer_phone := case
    when p_payload ? 'customerPhone' then nullif(trim(p_payload->>'customerPhone'), '')
    else v_bill.customer_phone
  end;
  v_ref_note := coalesce(nullif(trim(p_payload->>'referenceNote'), ''), 'Correction: ' || v_reason);

  perform set_config('rd_pos.allow_correction_update', 'on', true);

  delete from public.pos_bill_items where bill_id = v_bill.id;
  delete from public.pos_bill_food_items where bill_id = v_bill.id;

  for v_line in select value from jsonb_array_elements(v_pricing->'lines')
  loop
    insert into public.pos_bill_items (
      bill_id, setup_id, setup_code_snapshot, setup_name_snapshot,
      category_snapshot, category_label_snapshot, platform_snapshot, player_count,
      initial_hours, initial_duration_minutes, extension_count, extended_minutes,
      total_duration_minutes, hourly_rate_snapshot_inr, extension_rate_snapshot_inr,
      base_amount_inr, extension_amount_inr, line_total_inr, sort_order, created_at
    ) values (
      v_bill.id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer, (v_line->>'sortOrder')::integer, v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot, category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill.id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'categoryIdSnapshot',
      coalesce(nullif(v_line->>'itemTypeSnapshot', ''), 'FOOD'),
      (v_line->>'unitPriceSnapshotInr')::integer,
      (v_line->>'quantity')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  update public.pos_bills
  set customer_name = v_customer_name,
      customer_phone = v_customer_phone,
      initial_subtotal_inr = v_new_init,
      extension_subtotal_inr = v_new_ext,
      food_subtotal_inr = v_new_food,
      total_amount_inr = v_new_total,
      cash_paid_total_inr = v_new_cash,
      upi_paid_total_inr = v_new_upi,
      total_received_inr = v_new_cash + v_new_upi,
      payment_mode = v_new_mode,
      payment_status = 'PAID',
      correction_count = correction_count + 1,
      version = version + 1,
      updated_by = v_actor,
      updated_at = v_now
  where id = v_bill.id;

  if v_delta_cash <> 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'CASH', v_delta_cash, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  if v_delta_upi <> 0 then
    insert into public.pos_bill_payments (
      bill_id, payment_group_id, entry_type, method, amount_inr, correction_id,
      reference_note, recorded_at, actor_uid, mutation_id
    ) values (
      v_bill.id, v_pay_group_id, 'CORRECTION_ADJUSTMENT', 'UPI', v_delta_upi, v_corr_id,
      v_ref_note, v_now, v_actor, v_mutation_id
    );
  end if;

  perform set_config('rd_pos.allow_correction_update', 'off', true);

  v_after_snapshot := public.rd_pos_bill_json(v_bill.id) - 'corrections';

  insert into public.pos_bill_correction_audit (
    id, bill_id, bill_number, correction_reason,
    before_snapshot, after_snapshot, corrected_by, corrected_at
  ) values (
    v_corr_id, v_bill.id, v_bill.bill_number, v_reason,
    v_before_snapshot, v_after_snapshot, v_actor, v_now
  );

  v_result := jsonb_build_object(
    'ok', true,
    'correctionId', v_corr_id::text,
    'bill', public.rd_pos_bill_json(v_bill.id)
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_correct_bill', v_bill.id, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

create or replace function public.rd_pos_list_bills(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_pay_mode text := upper(coalesce(nullif(trim(p_filter->>'paymentMode'), ''), 'ALL'));
  v_pay_method text := upper(coalesce(nullif(trim(p_filter->>'paymentMethod'), ''), 'ALL'));
  v_setup_id text := coalesce(nullif(trim(p_filter->>'setupId'), ''), 'ALL');
  v_setup_query text := lower(trim(coalesce(p_filter->>'setupQuery', '')));
  v_bill_num text := lower(trim(coalesce(p_filter->>'billNumber', '')));
  v_query text := lower(trim(coalesce(p_filter->>'customerQuery', p_filter->>'customer', '')));
  v_page integer := greatest(1, coalesce(nullif(trim(p_filter->>'page'), '')::integer, 1));
  v_limit integer := least(100, greatest(1, coalesce(nullif(trim(p_filter->>'limit'), '')::integer, 20)));
  v_offset integer := (v_page - 1) * v_limit;
  v_total_count integer := 0;
  v_items jsonb;
  v_summary jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_explicit_biz_date is not null then
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  elsif v_date_range = 'today' then
    v_start_date := v_today;
    v_end_date := v_today;
  elsif v_date_range = 'yesterday' then
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
    v_end_date := v_today;
  elsif v_date_range = 'thismonth' then
    v_start_date := date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := date_trunc('year', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'custom' then
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    if v_start_date is not null and v_end_date is not null and v_start_date > v_end_date then
      raise exception 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    end if;
  elsif v_date_range = 'all' then
    v_start_date := null;
    v_end_date := null;
  else
    v_start_date := v_today;
    v_end_date := v_today;
  end if;

  with filtered as (
    select b.*
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
      and (v_pay_mode = 'ALL' or b.payment_mode = v_pay_mode)
      and (
        v_pay_method = 'ALL'
        or exists (
          select 1 from public.pos_bill_payments p
          where p.bill_id = b.id and p.method = v_pay_method
          group by p.bill_id
          having sum(p.amount_inr) > 0
        )
      )
      and (
        v_setup_id = 'ALL'
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id and i.setup_id = v_setup_id
        )
      )
      and (
        v_setup_query = ''
        or exists (
          select 1 from public.pos_bill_items i
          where i.bill_id = b.id
            and (
              lower(i.setup_id) like ('%' || v_setup_query || '%')
              or lower(i.setup_code_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.setup_name_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.category_snapshot) like ('%' || v_setup_query || '%')
              or lower(i.category_label_snapshot) like ('%' || v_setup_query || '%')
            )
        )
        or exists (
          select 1 from public.pos_bill_food_items f
          where f.bill_id = b.id
            and (
              lower(f.food_item_id) like ('%' || v_setup_query || '%')
              or lower(f.food_name_snapshot) like ('%' || v_setup_query || '%')
              or lower(coalesce(f.category_id_snapshot, f.category_snapshot)) like ('%' || v_setup_query || '%')
              or lower(f.category_snapshot) like ('%' || v_setup_query || '%')
              or lower(f.category_label_snapshot) like ('%' || v_setup_query || '%')
              or lower(coalesce(f.item_type_snapshot, 'FOOD')) like ('%' || v_setup_query || '%')
            )
        )
      )
      and (
        v_bill_num = ''
        or lower(b.bill_number) like ('%' || v_bill_num || '%')
      )
      and (
        v_query = ''
        or lower(b.customer_name) like ('%' || v_query || '%')
        or lower(coalesce(b.customer_phone, '')) like ('%' || v_query || '%')
        or lower(b.bill_number) like ('%' || v_query || '%')
        or exists (
          select 1 from public.pos_bill_food_items f
          where f.bill_id = b.id
            and (
              lower(f.food_name_snapshot) like ('%' || v_query || '%')
              or lower(f.category_label_snapshot) like ('%' || v_query || '%')
            )
        )
      )
  ),
  paged as (
    select id, created_at, bill_number
    from filtered
    order by created_at desc, bill_number desc
    limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from filtered),
    coalesce((
      select jsonb_agg(public.rd_pos_bill_json(p.id) order by p.created_at desc, p.bill_number desc)
      from paged p
    ), '[]'::jsonb),
    (
      select jsonb_build_object(
        'totalBills', count(*)::integer,
        'totalBilledInr', coalesce(sum(total_amount_inr), 0)::integer,
        'totalSetupBilledInr', coalesce(sum(initial_subtotal_inr + extension_subtotal_inr), 0)::integer,
        'totalFoodBilledInr', coalesce(sum(food_subtotal_inr), 0)::integer,
        'totalCashInr', coalesce(sum(cash_paid_total_inr), 0)::integer,
        'totalUpiInr', coalesce(sum(upi_paid_total_inr), 0)::integer,
        'totalReceivedInr', coalesce(sum(total_received_inr), 0)::integer,
        'fullCashCount', count(*) filter (where payment_mode = 'FULL_CASH')::integer,
        'fullUpiCount', count(*) filter (where payment_mode = 'FULL_UPI')::integer,
        'partialSplitCount', count(*) filter (where payment_mode = 'PARTIAL_CASH_UPI')::integer
      )
      from filtered
    )
  into v_total_count, v_items, v_summary;

  return jsonb_build_object(
    'items', v_items,
    'totalCount', v_total_count,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(v_total_count::numeric / v_limit)::integer),
    'summary', v_summary
  );
end;
$$;

create or replace function public.rd_pos_get_financials(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date_range text := lower(coalesce(nullif(trim(p_filter->>'dateRange'), ''), 'today'));
  v_explicit_biz_date text := nullif(trim(p_filter->>'businessDate'), '');
  v_start_date date;
  v_end_date date;
  v_totals jsonb;
  v_payment_breakdown jsonb;
  v_setup_revenue jsonb;
  v_food_revenue jsonb;
  v_category_revenue jsonb;
  v_daily_breakdown jsonb;
begin
  perform public.rd_pos_require_staff();

  if v_explicit_biz_date is not null then
    v_start_date := v_explicit_biz_date::date;
    v_end_date := v_start_date;
  elsif v_date_range = 'today' then
    v_start_date := v_today;
    v_end_date := v_today;
  elsif v_date_range = 'yesterday' then
    v_start_date := v_today - 1;
    v_end_date := v_today - 1;
  elsif v_date_range = 'last7days' then
    v_start_date := v_today - 6;
    v_end_date := v_today;
  elsif v_date_range = 'thismonth' then
    v_start_date := date_trunc('month', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'thisyear' then
    v_start_date := date_trunc('year', v_today)::date;
    v_end_date := v_today;
  elsif v_date_range = 'custom' then
    v_start_date := nullif(trim(p_filter->>'startDate'), '')::date;
    v_end_date := nullif(trim(p_filter->>'endDate'), '')::date;
    if v_start_date is not null and v_end_date is not null and v_start_date > v_end_date then
      raise exception 'Custom startDate (%) cannot be after endDate (%).', v_start_date, v_end_date;
    end if;
  elsif v_date_range = 'all' then
    v_start_date := null;
    v_end_date := null;
  else
    v_start_date := v_today;
    v_end_date := v_today;
  end if;

  with matched_bills as (
    select b.*
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
  ),
  ledger_totals as (
    select
      coalesce(sum(p.amount_inr) filter (where p.method = 'CASH'), 0)::integer as ledger_cash_inr,
      coalesce(sum(p.amount_inr) filter (where p.method = 'UPI'), 0)::integer as ledger_upi_inr
    from public.pos_bill_payments p
    join matched_bills b on b.id = p.bill_id
  )
  select
    jsonb_build_object(
      'billCount', count(*)::integer,
      'totalBilledSalesInr', coalesce(sum(b.total_amount_inr), 0)::integer,
      'totalSetupSalesInr', coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer,
      'totalFoodSalesInr', coalesce(sum(b.food_subtotal_inr), 0)::integer,
      'totalCashInr', coalesce(sum(b.cash_paid_total_inr), 0)::integer,
      'totalUpiInr', coalesce(sum(b.upi_paid_total_inr), 0)::integer,
      'totalReceivedInr', coalesce(sum(b.total_received_inr), 0)::integer
    ),
    jsonb_build_object(
      'fullCashCount', count(*) filter (where b.payment_mode = 'FULL_CASH')::integer,
      'fullCashTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_CASH'), 0)::integer,
      'fullUpiCount', count(*) filter (where b.payment_mode = 'FULL_UPI')::integer,
      'fullUpiTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'FULL_UPI'), 0)::integer,
      'partialSplitCount', count(*) filter (where b.payment_mode = 'PARTIAL_CASH_UPI')::integer,
      'partialCashInr', coalesce(sum(b.cash_paid_total_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialUpiInr', coalesce(sum(b.upi_paid_total_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'partialTotalInr', coalesce(sum(b.total_amount_inr) filter (where b.payment_mode = 'PARTIAL_CASH_UPI'), 0)::integer,
      'ledgerCashInr', coalesce((select ledger_cash_inr from ledger_totals), 0),
      'ledgerUpiInr', coalesce((select ledger_upi_inr from ledger_totals), 0)
    )
  into v_totals, v_payment_breakdown
  from matched_bills b;

  -- Setup-wise Revenue: ONLY the 16 gaming setups
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'setupId', s.id,
      'setupCode', s.setup_code,
      'setupName', s.display_name,
      'category', s.category,
      'categoryLabel', s.category_label,
      'billCount', coalesce(agg.bill_count, 0),
      'totalPlayers', coalesce(agg.total_players, 0),
      'totalHours', coalesce(agg.total_hours, 0),
      'totalExtensions', coalesce(agg.total_extensions, 0),
      'initialRevenueInr', coalesce(agg.initial_revenue_inr, 0),
      'extensionRevenueInr', coalesce(agg.extension_revenue_inr, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    order by s.sort_order asc
  ), '[]'::jsonb)
  into v_setup_revenue
  from public.pos_setups s
  left join (
    select
      i.setup_id,
      count(distinct i.bill_id)::integer as bill_count,
      coalesce(sum(i.player_count), 0)::integer as total_players,
      coalesce(sum(i.initial_hours), 0)::integer as total_hours,
      coalesce(sum(i.extension_count), 0)::integer as total_extensions,
      coalesce(sum(i.base_amount_inr), 0)::integer as initial_revenue_inr,
      coalesce(sum(i.extension_amount_inr), 0)::integer as extension_revenue_inr,
      coalesce(sum(i.line_total_inr), 0)::integer as total_revenue_inr
    from public.pos_bill_items i
    join public.pos_bills b on b.id = i.bill_id
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by i.setup_id
  ) agg on agg.setup_id = s.id
  where s.is_active = true;

  -- Food & Add-on Itemized Revenue: active catalog + any archived item with sales in period
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'foodItemId', f.id,
      'foodName', f.display_name,
      'category', c.id,
      'categoryLabel', c.name,
      'categoryId', c.id,
      'categoryName', c.name,
      'itemType', f.item_type,
      'billCount', coalesce(agg.bill_count, 0),
      'totalQuantity', coalesce(agg.total_quantity, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    order by c.sort_order asc, f.sort_order asc, f.display_name asc
  ), '[]'::jsonb)
  into v_food_revenue
  from public.pos_food_items f
  join public.pos_food_categories c on c.id = f.category_id
  left join (
    select
      fi.food_item_id,
      count(distinct fi.bill_id)::integer as bill_count,
      coalesce(sum(fi.quantity), 0)::integer as total_quantity,
      coalesce(sum(fi.line_total_inr), 0)::integer as total_revenue_inr
    from public.pos_bill_food_items fi
    join public.pos_bills b on b.id = fi.bill_id
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by fi.food_item_id
  ) agg on agg.food_item_id = f.id
  where (f.is_active = true and c.is_active = true)
     or coalesce(agg.total_quantity, 0) > 0;

  -- Category-wise Revenue: setup categories + ALL active & historical-sales dynamic food categories
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'category', grp.category,
      'categoryLabel', grp.category_label,
      'categorySortOrder', grp.cat_rank,
      'billCount', grp.bill_count,
      'totalRevenueInr', grp.total_revenue_inr
    )
    order by grp.cat_rank asc, grp.category_label asc
  ), '[]'::jsonb)
  into v_category_revenue
  from (
    select
      s.category,
      min(s.category_label) as category_label,
      count(distinct agg.bill_id)::integer as bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer as total_revenue_inr,
      min(s.sort_order) as cat_rank
    from public.pos_setups s
    left join (
      select i.setup_id, i.bill_id, i.line_total_inr
      from public.pos_bill_items i
      join public.pos_bills b on b.id = i.bill_id
      where (v_start_date is null or b.business_date >= v_start_date)
        and (v_end_date is null or b.business_date <= v_end_date)
    ) agg on agg.setup_id = s.id
    where s.is_active = true
    group by s.category

    union all

    select
      c.id as category,
      c.name as category_label,
      count(distinct agg.bill_id)::integer as bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer as total_revenue_inr,
      100 + c.sort_order as cat_rank
    from public.pos_food_categories c
    left join (
      select
        coalesce(nullif(fi.category_id_snapshot, ''), f_ref.category_id, fi.category_snapshot) as resolved_cat_id,
        fi.bill_id,
        fi.line_total_inr
      from public.pos_bill_food_items fi
      join public.pos_bills b on b.id = fi.bill_id
      left join public.pos_food_items f_ref on f_ref.id = fi.food_item_id
      where (v_start_date is null or b.business_date >= v_start_date)
        and (v_end_date is null or b.business_date <= v_end_date)
    ) agg on agg.resolved_cat_id = c.id
    where c.is_active = true or agg.resolved_cat_id is not null
    group by c.id, c.name, c.sort_order
  ) grp;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'businessDate', d.business_date::text,
      'billCount', d.bill_count,
      'totalBilledSalesInr', d.total_billed_sales_inr,
      'totalSetupSalesInr', d.total_setup_sales_inr,
      'totalFoodSalesInr', d.total_food_sales_inr,
      'totalCashInr', d.total_cash_inr,
      'totalUpiInr', d.total_upi_inr,
      'totalReceivedInr', d.total_received_inr
    )
    order by d.business_date desc
  ), '[]'::jsonb)
  into v_daily_breakdown
  from (
    select
      b.business_date,
      count(*)::integer as bill_count,
      coalesce(sum(b.total_amount_inr), 0)::integer as total_billed_sales_inr,
      coalesce(sum(b.initial_subtotal_inr + b.extension_subtotal_inr), 0)::integer as total_setup_sales_inr,
      coalesce(sum(b.food_subtotal_inr), 0)::integer as total_food_sales_inr,
      coalesce(sum(b.cash_paid_total_inr), 0)::integer as total_cash_inr,
      coalesce(sum(b.upi_paid_total_inr), 0)::integer as total_upi_inr,
      coalesce(sum(b.total_received_inr), 0)::integer as total_received_inr
    from public.pos_bills b
    where (v_start_date is null or b.business_date >= v_start_date)
      and (v_end_date is null or b.business_date <= v_end_date)
    group by b.business_date
  ) d;

  return jsonb_build_object(
    'timeZone', 'Asia/Kolkata',
    'dateRange', case when v_explicit_biz_date is not null then 'custom' else v_date_range end,
    'startDate', case when v_start_date is not null then v_start_date::text else null end,
    'endDate', case when v_end_date is not null then v_end_date::text else null end,
    'billCount', (v_totals->>'billCount')::integer,
    'totalBilledSalesInr', (v_totals->>'totalBilledSalesInr')::integer,
    'totalSetupSalesInr', (v_totals->>'totalSetupSalesInr')::integer,
    'totalFoodSalesInr', (v_totals->>'totalFoodSalesInr')::integer,
    'totalCashInr', (v_totals->>'totalCashInr')::integer,
    'totalUpiInr', (v_totals->>'totalUpiInr')::integer,
    'totalReceivedInr', (v_totals->>'totalReceivedInr')::integer,
    'paymentBreakdown', v_payment_breakdown,
    'setupRevenue', v_setup_revenue,
    'foodRevenue', v_food_revenue,
    'categoryRevenue', v_category_revenue,
    'dailyBreakdown', v_daily_breakdown
  );
end;
$$;

-- ==============================================================================
-- 8. Least-Privilege Grants, Realtime Registration & Schema Reload
-- ==============================================================================

revoke all on function public.rd_current_firebase_uid() from public, anon, authenticated;
grant execute on function public.rd_current_firebase_uid() to service_role;

revoke all on function public.rd_get_food_menu_role() from public, anon, authenticated;
grant execute on function public.rd_get_food_menu_role() to service_role;

revoke all on function public.rd_require_food_menu_admin() from public, anon, authenticated;
grant execute on function public.rd_require_food_menu_admin() to service_role;

revoke all on function public.rd_require_food_menu_owner() from public, anon, authenticated;
grant execute on function public.rd_require_food_menu_owner() to service_role;

revoke all on function public.rd_food_compat_category(text, text) from public, anon, authenticated;
grant execute on function public.rd_food_compat_category(text, text) to service_role;

revoke all on function public.rd_food_slugify(text) from public, anon, authenticated;
grant execute on function public.rd_food_slugify(text) to service_role;

revoke all on function public.rd_food_catalog_version() from public, anon, authenticated;
grant execute on function public.rd_food_catalog_version() to service_role;

revoke all on function public.rd_get_food_menu_access() from public, anon;
grant execute on function public.rd_get_food_menu_access() to authenticated, service_role;

revoke all on function public.rd_food_menu_list_catalog(boolean) from public, anon;
grant execute on function public.rd_food_menu_list_catalog(boolean) to authenticated, service_role;

revoke all on function public.rd_food_menu_save_category(jsonb) from public, anon;
grant execute on function public.rd_food_menu_save_category(jsonb) to authenticated, service_role;

revoke all on function public.rd_food_menu_archive_category(jsonb) from public, anon;
grant execute on function public.rd_food_menu_archive_category(jsonb) to authenticated, service_role;

revoke all on function public.rd_food_menu_save_item(jsonb) from public, anon;
grant execute on function public.rd_food_menu_save_item(jsonb) to authenticated, service_role;

revoke all on function public.rd_food_menu_archive_item(jsonb) from public, anon;
grant execute on function public.rd_food_menu_archive_item(jsonb) to authenticated, service_role;

revoke all on function public.rd_food_menu_upsert_admin(jsonb) from public, anon;
grant execute on function public.rd_food_menu_upsert_admin(jsonb) to authenticated, service_role;

revoke all on function public.rd_get_booking_food_catalog() from public, anon;
grant execute on function public.rd_get_booking_food_catalog() to authenticated, service_role;

revoke all on function public.rd_validate_booking_food_items(jsonb) from public, anon;
grant execute on function public.rd_validate_booking_food_items(jsonb) to authenticated, service_role;

revoke all on function public.rd_pos_list_bills(jsonb) from public, anon;
grant execute on function public.rd_pos_list_bills(jsonb) to authenticated, service_role;

do $$
declare
  rt_tbl text;
begin
  foreach rt_tbl in array array['pos_food_categories', 'pos_food_items']
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = rt_tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', rt_tbl);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
