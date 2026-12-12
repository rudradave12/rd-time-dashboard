-- ==============================================================================
-- Migration: 20261212213000_rd_session_billing_drafts_and_atomic_finalization.sql
-- RD TIME DASHBOARD â€” Session Billing Draft Persistence, Atomic Finalization &
-- Non-Destructive Advance Booking Food Consolidation
--
-- Additive, forward-only migration:
--   1. Adds `public.session_billing_drafts` to persist Game Charge & non-destructive
--      Advance Booking food draft overrides across refreshes/logouts/reconnects.
--   2. Adds `source_type_snapshot` on `public.session_bill_items` to preserve whether
--      each line originated from ADVANCE_BOOKING, RUNNING_SESSION, or CONSOLIDATED.
--   3. Adds `public.rd_save_session_billing_draft(...)` RPC for draft-only Save
--      (never closes sessions, never creates bills or bill numbers, never enables printing).
--   4. Updates `public.rd_session_consolidate_food_internal`, `rd_session_json`,
--      `rd_session_bill_json`, `rd_session_has_unbilled_food`, and
--      `public.rd_finalize_session_bill(...)` so ALL sessions (with or without food)
--      finalize atomically via `Save & End Session` into immutable `session_bills`.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Persistent Running-Session Billing Drafts
-- ==============================================================================

create table if not exists public.session_billing_drafts (
  session_id text primary key references public.sessions(id) on update restrict on delete cascade,
  game_charge_inr integer null check (
    game_charge_inr is null or (game_charge_inr >= 0 and game_charge_inr <= 10000000)
  ),
  booking_food_overrides jsonb not null default '{}'::jsonb
    check (jsonb_typeof(booking_food_overrides) = 'object'),
  draft_version bigint not null default 1 check (draft_version >= 1),
  last_mutation_id text null,
  created_by text not null,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists session_billing_drafts_updated_idx
  on public.session_billing_drafts(updated_at desc);

drop trigger if exists session_billing_drafts_set_updated_at on public.session_billing_drafts;
create trigger session_billing_drafts_set_updated_at
before update on public.session_billing_drafts
for each row execute function public.set_updated_at();

alter table public.session_billing_drafts enable row level security;

revoke all on table public.session_billing_drafts from public, anon, authenticated;
grant select on table public.session_billing_drafts to authenticated;
grant all on table public.session_billing_drafts to service_role;

drop policy if exists rd_session_billing_staff_select on public.session_billing_drafts;
create policy rd_session_billing_staff_select
  on public.session_billing_drafts
  for select
  to authenticated
  using ((select public.is_rd_firebase_staff()) is true);

do $do$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'session_billing_drafts'
  ) then
    execute 'alter publication supabase_realtime add table public.session_billing_drafts';
  end if;
end;
$do$;

-- ==============================================================================
-- 2. Immutable Source Snapshot Column on Session Bill Line Items
-- ==============================================================================

alter table public.session_bill_items
  add column if not exists source_type_snapshot text not null default 'CONSOLIDATED';

alter table public.session_bill_items
  drop constraint if exists session_bill_items_source_type_snapshot_check;

alter table public.session_bill_items
  add constraint session_bill_items_source_type_snapshot_check
  check (source_type_snapshot in ('ADVANCE_BOOKING', 'RUNNING_SESSION', 'CONSOLIDATED'));

-- ==============================================================================
-- 3. Internal JSON Serializer & Atomic Draft Synchronization Helpers
-- ==============================================================================

create or replace function public.rd_session_billing_draft_json(p_session_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $billing$
  select jsonb_build_object(
    'sessionId', d.session_id,
    'gameChargeInr', d.game_charge_inr,
    'bookingFoodOverrides', coalesce(d.booking_food_overrides, '{}'::jsonb),
    'draftVersion', d.draft_version,
    'lastMutationId', d.last_mutation_id,
    'updatedBy', d.updated_by,
    'createdAtIso', d.created_at,
    'updatedAtIso', d.updated_at
  )
  from public.session_billing_drafts d
  where d.session_id = p_session_id;
$billing$;

create or replace function public.rd_session_sync_draft_internal(
  p_session_id text,
  p_actor text,
  p_mutation_id text,
  p_set_game_charge boolean,
  p_game_charge_inr integer,
  p_has_session_items boolean,
  p_session_items jsonb,
  p_has_overrides boolean,
  p_overrides jsonb
)
returns public.session_billing_drafts
language plpgsql
security definer
set search_path = public
as $billing$
declare
  v_existing public.session_billing_drafts%rowtype;
  v_has_existing boolean := false;
  v_elem jsonb;
  v_food_id text;
  v_qty integer;
  v_qty_text text;
  v_existing_qty integer := 0;
  v_food public.pos_food_items%rowtype;
  v_cat public.pos_food_categories%rowtype;
  v_seen text[] := array[]::text[];
  v_orders jsonb;
  v_next_game_charge integer;
  v_next_overrides jsonb := '{}'::jsonb;
  v_ov_key text;
  v_ov_val_text text;
  v_ov_qty integer;
  v_result_draft public.session_billing_drafts%rowtype;
begin
  select * into v_existing
  from public.session_billing_drafts
  where session_id = p_session_id
  for update;
  v_has_existing := found;

  -- Sync running session food orders when provided
  if p_has_session_items then
    if p_session_items is null or jsonb_typeof(p_session_items) <> 'array' then
      raise exception 'sessionFoodItems must be a JSON array.' using errcode = '22023';
    end if;

    for v_elem in select value from jsonb_array_elements(p_session_items)
    loop
      if jsonb_typeof(v_elem) <> 'object' then
        raise exception 'Each session food line must be an object.' using errcode = '22023';
      end if;

      v_food_id := lower(btrim(coalesce(v_elem->>'foodItemId', v_elem->>'itemId', '')));
      if v_food_id = '' then
        raise exception 'foodItemId is required for each food item.' using errcode = '22023';
      end if;

      if v_food_id = any(v_seen) then
        raise exception 'Duplicate foodItemId "%" in food draft.', v_food_id using errcode = '22023';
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
      where sfo.session_id = p_session_id
        and sfo.food_item_id = v_food.id;
      v_existing_qty := coalesce(v_existing_qty, 0);

      if (not v_food.is_active or not coalesce(v_cat.is_active, false))
         and v_qty > v_existing_qty then
        raise exception 'Food item "%" is archived and cannot be added.', v_food.display_name using errcode = '22023';
      end if;

      if (v_food.price_inr is null or v_food.price_inr <= 0)
         and v_qty > v_existing_qty then
        raise exception 'Ordering is disabled for "%" until its price is configured.', v_food.display_name
          using errcode = '22023';
      end if;

      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, category_id_snapshot, item_type_snapshot,
        quantity, source, created_by, updated_by
      ) values (
        p_session_id, v_food.id, v_food.display_name, v_cat.id,
        v_cat.name, v_cat.id, v_food.item_type,
        v_qty, 'SESSION', p_actor, p_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = excluded.quantity,
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          category_id_snapshot = excluded.category_id_snapshot,
          item_type_snapshot = excluded.item_type_snapshot,
          updated_by = p_actor,
          updated_at = now();
    end loop;

    delete from public.session_food_orders
    where session_id = p_session_id
      and not (food_item_id = any(v_seen));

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
    where sfo.session_id = p_session_id;

    insert into public.session_food_order_events (
      session_id, mutation_id, save_mode, submitted_items, resulting_orders, actor_uid
    ) values (
      p_session_id, p_mutation_id || '_food', 'SET', p_session_items, v_orders, p_actor
    )
    on conflict (mutation_id) do nothing;
  end if;

  if p_set_game_charge then
    v_next_game_charge := p_game_charge_inr;
  elsif v_has_existing then
    v_next_game_charge := v_existing.game_charge_inr;
  else
    v_next_game_charge := null;
  end if;

  if p_has_overrides then
    if p_overrides is null or jsonb_typeof(p_overrides) <> 'object' then
      raise exception 'bookingFoodOverrides must be a JSON object.' using errcode = '22023';
    end if;

    for v_ov_key, v_ov_val_text in
      select lower(btrim(key)), btrim(coalesce(value #>> '{}', ''))
      from jsonb_each(p_overrides)
    loop
      if v_ov_key = '' then
        continue;
      end if;
      if v_ov_val_text = '' then
        continue;
      end if;
      if v_ov_val_text !~ '^[0-9]+$' or length(v_ov_val_text) > 4 then
        raise exception 'Booking food override quantity for "%" must be between 0 and 999.', v_ov_key
          using errcode = '22023';
      end if;
      v_ov_qty := v_ov_val_text::integer;
      if v_ov_qty < 0 or v_ov_qty > 999 then
        raise exception 'Booking food override quantity for "%" must be between 0 and 999.', v_ov_key
          using errcode = '22023';
      end if;
      v_next_overrides := jsonb_set(v_next_overrides, array[v_ov_key], to_jsonb(v_ov_qty), true);
    end loop;
  elsif v_has_existing then
    v_next_overrides := coalesce(v_existing.booking_food_overrides, '{}'::jsonb);
  else
    v_next_overrides := '{}'::jsonb;
  end if;

  insert into public.session_billing_drafts (
    session_id, game_charge_inr, booking_food_overrides,
    draft_version, last_mutation_id, created_by, updated_by
  ) values (
    p_session_id, v_next_game_charge, coalesce(v_next_overrides, '{}'::jsonb),
    1, p_mutation_id, p_actor, p_actor
  )
  on conflict (session_id) do update
  set game_charge_inr = excluded.game_charge_inr,
      booking_food_overrides = excluded.booking_food_overrides,
      draft_version = public.session_billing_drafts.draft_version + 1,
      last_mutation_id = excluded.last_mutation_id,
      updated_by = excluded.updated_by,
      updated_at = now()
  returning * into v_result_draft;

  return v_result_draft;
end;
$billing$;

-- ==============================================================================
-- 4. Updated Food Consolidation With Non-Destructive Booking Draft Overrides
--    & Zero-Food Finalization Eligibility
-- ==============================================================================

create or replace function public.rd_session_consolidate_food_internal(
  p_session_id text,
  p_lock_for_update boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $billing$
declare
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_draft public.session_billing_drafts%rowtype;
  v_has_draft boolean := false;
  v_overrides jsonb := '{}'::jsonb;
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
  v_removed_booking_lines jsonb := '[]'::jsonb;
  v_issues jsonb := '[]'::jsonb;
  v_food_subtotal integer := 0;
  v_orig_booking_qty integer;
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
  v_source_type text;
  v_override_text text;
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

  select * into v_draft
  from public.session_billing_drafts d
  where d.session_id = v_session.id;
  v_has_draft := found;
  if v_has_draft then
    v_overrides := coalesce(v_draft.booking_food_overrides, '{}'::jsonb);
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
          'fallbackCategory', coalesce(nullif(btrim(v_bf_item->>'categoryId'), ''), 'uncategorized'),
          'fallbackCategoryLabel', coalesce(nullif(btrim(v_bf_item->>'categoryName'), ''), 'Menu'),
          'fallbackItemType', case when upper(coalesce(v_bf_item->>'itemType', '')) = 'ADD_ON' then 'ADD_ON' else 'FOOD' end,
          'originalBookingQuantity', 0,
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
      v_bucket := jsonb_set(
        v_bucket,
        '{originalBookingQuantity}',
        to_jsonb(coalesce((v_bucket->>'originalBookingQuantity')::integer, 0) + v_qty)
      );
      v_bucket := jsonb_set(
        v_bucket,
        '{bookingQuantity}',
        to_jsonb(coalesce((v_bucket->>'bookingQuantity')::integer, 0) + v_qty)
      );
      v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
    end loop;

    -- Apply non-destructive booking draft overrides if present
    for v_item_key in select k from jsonb_object_keys(v_buckets) as k
    loop
      if v_overrides ? v_item_key then
        v_override_text := btrim(coalesce(v_overrides->>v_item_key, ''));
        if v_override_text ~ '^[0-9]+$' and length(v_override_text) <= 4 then
          v_qty := v_override_text::integer;
          if v_qty >= 0 and v_qty <= 999 then
            v_bucket := jsonb_set(v_buckets->v_item_key, '{bookingQuantity}', to_jsonb(v_qty));
            v_buckets := jsonb_set(v_buckets, array[v_item_key], v_bucket, true);
          end if;
        end if;
      end if;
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
        'originalBookingQuantity', 0,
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
    v_orig_booking_qty := coalesce((v_bucket->>'originalBookingQuantity')::integer, 0);
    v_booking_qty := coalesce((v_bucket->>'bookingQuantity')::integer, 0);
    v_session_qty := coalesce((v_bucket->>'sessionQuantity')::integer, 0);
    v_total_qty := v_booking_qty + v_session_qty;

    select * into v_catalog from public.pos_food_items pfi where pfi.id = v_item_key;
    if found then
      select * into v_cat from public.pos_food_categories c where c.id = v_catalog.category_id;
    end if;

    if v_total_qty <= 0 and nullif(v_bucket->>'invalidQtyIssue', '') is null then
      if v_orig_booking_qty > 0 then
        v_removed_booking_lines := v_removed_booking_lines || jsonb_build_array(
          jsonb_build_object(
            'foodItemId', v_item_key,
            'foodName', coalesce(v_catalog.display_name, nullif(v_bucket->>'fallbackName', ''), v_item_key),
            'originalBookingQuantity', v_orig_booking_qty,
            'categoryId', coalesce(v_cat.id, v_catalog.category_id, nullif(v_bucket->>'fallbackCategory', ''), 'uncategorized'),
            'categoryName', coalesce(v_cat.name, v_catalog.category_label, nullif(v_bucket->>'fallbackCategoryLabel', ''), 'Menu'),
            'itemType', coalesce(v_catalog.item_type, nullif(v_bucket->>'fallbackItemType', ''), 'FOOD'),
            'sourceBookingId', v_bucket->'sourceBookingId'
          )
        );
      end if;
      continue;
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

    v_source_type := case
      when v_booking_qty > 0 and v_session_qty > 0 then 'CONSOLIDATED'
      when v_booking_qty > 0 then 'ADVANCE_BOOKING'
      else 'RUNNING_SESSION'
    end;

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
        'originalBookingQuantity', v_orig_booking_qty,
        'sessionQuantity', v_session_qty,
        'quantity', v_total_qty,
        'unitPriceInr', case when v_is_price_ok then v_catalog.price_inr else null end,
        'lineTotalInr', v_line_total,
        'isActive', (coalesce(v_catalog.is_active, false) and coalesce(v_cat.is_active, false)),
        'isPriceConfigured', v_is_price_ok,
        'issueReason', v_issue_reason,
        'sourceBookingId', v_bucket->'sourceBookingId',
        'sourceSessionOrderIds', coalesce(v_bucket->'sourceSessionOrderIds', '[]'::jsonb),
        'sourceType', v_source_type,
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
    'canFinalize', (jsonb_array_length(v_issues) = 0),
    'blockingIssues', v_issues,
    'gameChargeInr', case when v_has_draft then v_draft.game_charge_inr else null end,
    'draftVersion', case when v_has_draft then v_draft.draft_version else 0 end,
    'draftUpdatedAtIso', case when v_has_draft then v_draft.updated_at else null end,
    'bookingFoodOverrides', v_overrides,
    'removedBookingFoodLines', v_removed_booking_lines
  );
end;
$billing$;

-- ==============================================================================
-- 5. Respect Draft Removals in rd_session_has_unbilled_food
-- ==============================================================================

create or replace function public.rd_session_has_unbilled_food(p_session_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $billing$
declare
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_overrides jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_qty_text text;
  v_item_id text;
  v_effective_qty integer;
begin
  if nullif(btrim(coalesce(p_session_id, '')), '') is null then
    return false;
  end if;

  select * into v_session from public.sessions where id = btrim(p_session_id);
  if not found or v_session.status = 'cancelled' then
    return false;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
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
    if found and jsonb_typeof(coalesce(v_booking.food_items, '[]'::jsonb)) = 'array' then
      for v_elem in select value from jsonb_array_elements(v_booking.food_items)
      loop
        if jsonb_typeof(v_elem) <> 'object' then
          continue;
        end if;
        v_item_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', '')));
        if v_item_id = '' then
          continue;
        end if;
        v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
        if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 and v_qty_text::integer > 0 then
          v_effective_qty := v_qty_text::integer;
          if v_overrides ? v_item_id and btrim(coalesce(v_overrides->>v_item_id, '')) ~ '^[0-9]+$' then
            v_effective_qty := (v_overrides->>v_item_id)::integer;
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
$billing$;

-- ==============================================================================
-- 6. Draft-Only Save RPC (`Save` button â€” NEVER completes session or prints)
-- ==============================================================================

create or replace function public.rd_save_session_billing_draft(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $billing$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sbd_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_set_game_charge boolean := false;
  v_raw_game jsonb;
  v_game_text text;
  v_game_charge_inr integer := null;
  v_has_session_items boolean := false;
  v_has_overrides boolean := false;
  v_session public.sessions%rowtype;
  v_draft public.session_billing_drafts%rowtype;
  v_orders jsonb;
  v_consolidated jsonb;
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

  if (p_payload ? 'gameChargeInr') or (p_payload ? 'gameplayAmountInr') then
    v_set_game_charge := true;
    v_raw_game := coalesce(p_payload->'gameChargeInr', p_payload->'gameplayAmountInr');
    if v_raw_game is null or jsonb_typeof(v_raw_game) = 'null' then
      v_game_charge_inr := null;
    elsif jsonb_typeof(v_raw_game) in ('number', 'string') then
      v_game_text := btrim(coalesce(p_payload->>'gameChargeInr', p_payload->>'gameplayAmountInr', ''));
      if v_game_text = '' then
        v_game_charge_inr := null;
      elsif v_game_text !~ '^[0-9]+$' or length(v_game_text) > 8 then
        raise exception 'Game Charge must be a whole non-negative INR integer.' using errcode = '22023';
      else
        v_game_charge_inr := v_game_text::integer;
        if v_game_charge_inr < 0 or v_game_charge_inr > 10000000 then
          raise exception 'Game Charge out of valid bounds (0..10000000).' using errcode = '22023';
        end if;
      end if;
    else
      raise exception 'Game Charge must be a whole non-negative INR integer or null.' using errcode = '22023';
    end if;
  end if;

  v_has_session_items := (p_payload ? 'sessionFoodItems');
  v_has_overrides := (p_payload ? 'bookingFoodOverrides');

  select operation, payload, result into v_existing_rec
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    if v_existing_rec.operation <> 'save_session_billing_draft'
       or coalesce(v_existing_rec.payload, '{}'::jsonb) is distinct from p_payload then
      raise exception 'Idempotency conflict: mutation ID "%" was already used with a different payload.', v_mutation_id
        using errcode = '22023';
    end if;
    return v_existing_rec.result;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('session_draft:' || v_session_id));

  select * into v_session from public.sessions where id = v_session_id for update;
  if not found then
    raise exception 'Session % not found.', v_session_id;
  end if;

  if v_expected_ver is not null and v_session.version <> v_expected_ver then
    raise exception 'Session state changed concurrently (expected v%, actual v%). Refresh before saving draft.',
      v_expected_ver, v_session.version;
  end if;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot save billing draft on a session in status "%".', v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'Session % already has a finalized bill and its billing draft cannot be modified.', v_session.id;
  end if;

  v_draft := public.rd_session_sync_draft_internal(
    v_session.id,
    v_actor,
    v_mutation_id,
    v_set_game_charge,
    v_game_charge_inr,
    v_has_session_items,
    p_payload->'sessionFoodItems',
    v_has_overrides,
    p_payload->'bookingFoodOverrides'
  );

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

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, false);

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'draft', public.rd_session_billing_draft_json(v_session.id),
    'foodOrders', v_orders,
    'consolidatedFood', v_consolidated,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'save_session_billing_draft',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  return v_result;
end;
$billing$;

-- ==============================================================================
-- 7. Updated JSON Serializers (Session + Immutable Final Bill)
-- ==============================================================================

create or replace function public.rd_session_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $billing$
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
    'gameChargeInr', sb.gameplay_amount_inr,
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
          'sourceTypeSnapshot', coalesce(i.source_type_snapshot, 'CONSOLIDATED'),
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
$billing$;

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
-- 8. Atomic `Save & End Session` RPC (`rd_finalize_session_bill`)
--    - Supports BOTH gameplay-only sessions (`hasFood = false`) and
--      gameplay + consolidated food sessions (`hasFood = true`).
--    - Optionally syncs draft Game Charge / Food Items / Booking Overrides in
--      the same ACID transaction (full rollback preserves saved draft intact).
-- ==============================================================================

create or replace function public.rd_finalize_session_bill(
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null,
  p_client_timestamp timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $billing$
declare
  v_actor text;
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sb_mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_has_game_key boolean := false;
  v_gameplay_raw jsonb;
  v_gameplay_text text;
  v_gameplay_inr integer := null;
  v_has_session_items boolean := false;
  v_has_overrides boolean := false;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_saved_draft public.session_billing_drafts%rowtype;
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

  v_has_game_key := (p_payload ? 'gameChargeInr') or (p_payload ? 'gameplayAmountInr');
  if v_has_game_key then
    v_gameplay_raw := coalesce(p_payload->'gameChargeInr', p_payload->'gameplayAmountInr');
    if v_gameplay_raw is null or jsonb_typeof(v_gameplay_raw) not in ('number', 'string') then
      raise exception 'Game Charge is required and cannot be blank.' using errcode = '22023';
    end if;

    v_gameplay_text := btrim(coalesce(p_payload->>'gameChargeInr', p_payload->>'gameplayAmountInr', ''));
    if v_gameplay_text !~ '^[0-9]+$' or length(v_gameplay_text) > 8 then
      raise exception 'Game Charge must be a whole non-negative INR integer.' using errcode = '22023';
    end if;
    v_gameplay_inr := v_gameplay_text::integer;
    if v_gameplay_inr < 0 or v_gameplay_inr > 10000000 then
      raise exception 'Game Charge out of valid bounds (0..10000000).' using errcode = '22023';
    end if;
  end if;

  v_has_session_items := (p_payload ? 'sessionFoodItems');
  v_has_overrides := (p_payload ? 'bookingFoodOverrides');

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

  select * into v_saved_draft
  from public.session_billing_drafts d
  where d.session_id = v_session.id;

  if v_gameplay_inr is null and found then
    v_gameplay_inr := v_saved_draft.game_charge_inr;
  end if;

  if v_gameplay_inr is null then
    raise exception 'Game Charge is required. Enter a whole non-negative INR amount (or 0 explicitly).'
      using errcode = '22023';
  end if;

  -- Sync any uncommitted UI draft inside the SAME atomic transaction.
  -- If downstream food validation or session completion raises, PostgreSQL rolls
  -- back the entire transaction so the previously saved draft remains untouched.
  if not v_is_post_close and (v_has_game_key or v_has_session_items or v_has_overrides) then
    perform public.rd_session_sync_draft_internal(
      v_session.id,
      v_actor,
      v_mutation_id,
      v_has_game_key,
      v_gameplay_inr,
      v_has_session_items,
      p_payload->'sessionFoodItems',
      v_has_overrides,
      p_payload->'bookingFoodOverrides'
    );
  end if;

  select * into v_station from public.stations where id = v_session.station_id;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, true);

  if not coalesce((v_consolidated->>'canFinalize')::boolean, false) then
    raise exception '%', coalesce(
      (v_consolidated->'blockingIssues'->>0),
      'One or more food items lack an active approved price.'
    );
  end if;

  v_food_subtotal := coalesce((v_consolidated->>'foodSubtotalInr')::integer, 0);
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

  for v_line in select value from jsonb_array_elements(coalesce(v_consolidated->'lines', '[]'::jsonb))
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

  for v_line in select value from jsonb_array_elements(coalesce(v_consolidated->'lines', '[]'::jsonb))
  loop
    v_sort_idx := v_sort_idx + 1;
    insert into public.session_bill_items (
      bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
      category_id_snapshot, item_type_snapshot,
      unit_price_snapshot_inr, booking_quantity, session_quantity, quantity,
      line_total_inr, source_booking_id, source_session_order_ids, source_type_snapshot, sort_order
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
      coalesce(nullif(v_line->>'sourceType', ''), 'CONSOLIDATED'),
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
$billing$;

-- ==============================================================================
-- 9. Least-Privilege Function Grants
-- ==============================================================================

revoke all on function public.rd_session_billing_draft_json(text) from public, anon, authenticated;
grant execute on function public.rd_session_billing_draft_json(text) to service_role;

revoke all on function public.rd_session_sync_draft_internal(text, text, text, boolean, integer, boolean, jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.rd_session_sync_draft_internal(text, text, text, boolean, integer, boolean, jsonb, boolean, jsonb) to service_role;

revoke all on function public.rd_save_session_billing_draft(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_save_session_billing_draft(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_session_consolidate_food_internal(text, boolean) from public, anon, authenticated;
grant execute on function public.rd_session_consolidate_food_internal(text, boolean) to service_role;

revoke all on function public.rd_session_has_unbilled_food(text) from public, anon, authenticated;
grant execute on function public.rd_session_has_unbilled_food(text) to service_role;

revoke all on function public.rd_session_bill_json(uuid) from public, anon, authenticated;
grant execute on function public.rd_session_bill_json(uuid) to service_role;

revoke all on function public.rd_session_json(text) from public, anon, authenticated;
grant execute on function public.rd_session_json(text) to service_role;

revoke all on function public.rd_finalize_session_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_finalize_session_bill(jsonb, text, timestamptz) to authenticated, service_role;

commit;
