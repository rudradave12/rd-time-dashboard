-- ==============================================================================
-- Migration: 20261212160000_rd_audit_remediation_and_hardening.sql
-- Purpose: Targeted local audit remediation & database hardening (ADDITIVE ONLY)
--
-- Addresses:
--   1. Audit Finding 05 — Supabase Privilege Hardening:
--      - Revoke excess PUBLIC / anon / authenticated DML privileges on
--        public.session_transfers while preserving SELECT for authenticated staff
--        and ALL for service_role (RLS is_rd_firebase_staff() stays intact).
--      - Re-assert least-privilege grants across POS Food and Session Food /
--        Billing tables, sequences, and RPC functions.
--   2. Audit Finding 02 — Auto-Closure Billing Bypass Protection & Recovery:
--      - Add public.rd_session_has_unbilled_food(text) & public.rd_list_unbilled_food_session_ids(text[]).
--      - Add trigger trg_guard_unbilled_food_session_close on public.sessions so
--        manual/direct end_session calls cannot close active/paused sessions with
--        unbilled consolidated food unless closing through rd_finalize_session_bill
--        (FINALIZE_BILL) or verified overtime / 11:30 PM auto-closure (AUTO_EXPIRED).
--      - Harden rd_apply_mutation('end_session', ...) & rd_auto_end_midnight_sessions()
--        so expired (+10m overtime / 11:30 PM IST) setups still free up cleanly
--        without corrupting 4-mode availability, while preserving unbilled food for
--        post-close Session Bill finalization.
--      - Extend rd_finalize_session_bill(...) to allow finalizing auto-closed
--        'completed' sessions with unbilled food (using their stored final_end_time
--        and preventing duplicate bills via session_bills unique constraint).
--      - Expose hasUnbilledFood inside rd_session_json(text).
--   3. Audit Finding 08 — Session Billing SQL Edge Cases:
--      - Safe string-to-integer casting on legacy bookings.food_items quantities
--        and expectedVersion inside rd_session_consolidate_food_internal / rd_finalize_session_bill.
--      - Safe UUID casting on billId inside rd_record_session_bill_print_result after auth check.
--      - Clamped post-11:30 PM IST pause interval closing in rd_finalize_session_bill
--        (effective end capped at 11:30 PM boundary before computing resume pause).
--      - Malformed JSONB object guards across write RPCs.
--      - Idempotency payload equality verification on mutation_receipts before
--        returning cached receipts in rd_save_session_food_orders & rd_finalize_session_bill.
--   4. Phase 4 Unpriced-Food Safeguards & Non-Stranding Session Closure:
--      - Add public.session_pending_food_bills (table, RLS, grants, realtime) to
--        preserve gameplayAmountInr & actual played snapshot when closing an active
--        session that has pre-existing unpriced food items.
--      - Add public.rd_get_configured_booking_food_ids(),
--        public.rd_enforce_booking_food_pricing_guard(text, jsonb, text),
--        public.rd_close_session_pending_food_pricing(jsonb, text, timestamptz),
--        and public.rd_list_pending_food_bills(text[]).
--      - Block adding/increasing unpriced food in rd_save_session_food_orders and
--        Advanced Booking create/update while keeping legacy items reduceable/removable.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Privilege Hardening on public.session_transfers & POS/Session Objects
-- ==============================================================================

revoke all on table public.session_transfers from public, anon, authenticated;
grant select on table public.session_transfers to authenticated;
grant all on table public.session_transfers to service_role;

revoke all on table public.pos_food_items from public, anon, authenticated;
grant select on table public.pos_food_items to authenticated;
grant all on table public.pos_food_items to service_role;

revoke all on table public.pos_bill_food_items from public, anon, authenticated;
grant select on table public.pos_bill_food_items to authenticated;
grant all on table public.pos_bill_food_items to service_role;

revoke all on table public.session_food_orders from public, anon, authenticated;
grant select on table public.session_food_orders to authenticated;
grant all on table public.session_food_orders to service_role;

revoke all on table public.session_food_order_events from public, anon, authenticated;
grant select on table public.session_food_order_events to authenticated;
grant all on table public.session_food_order_events to service_role;

revoke all on table public.session_bills from public, anon, authenticated;
grant select on table public.session_bills to authenticated;
grant all on table public.session_bills to service_role;

revoke all on table public.session_bill_items from public, anon, authenticated;
grant select on table public.session_bill_items to authenticated;
grant all on table public.session_bill_items to service_role;

revoke all on table public.session_bill_print_jobs from public, anon, authenticated;
grant select on table public.session_bill_print_jobs to authenticated;
grant all on table public.session_bill_print_jobs to service_role;

revoke all on sequence public.session_bill_seq from public, anon, authenticated;
grant usage, select on sequence public.session_bill_seq to service_role;

create table if not exists public.session_pending_food_bills (
  id uuid primary key default gen_random_uuid(),
  session_id text not null unique references public.sessions(id) on delete cascade,
  booking_id text references public.bookings(id) on delete set null,
  booking_group_id text references public.booking_groups(id) on delete set null,
  status text not null default 'PENDING_PRICE_APPROVAL'
    check (status in ('PENDING_PRICE_APPROVAL', 'FINALIZED')),
  gameplay_amount_inr integer not null check (gameplay_amount_inr >= 0),
  actual_played_seconds integer not null check (actual_played_seconds >= 0),
  actual_duration_display text not null,
  total_pause_seconds_snapshot integer not null default 0 check (total_pause_seconds_snapshot >= 0),
  blocking_issues jsonb not null default '[]'::jsonb,
  preserved_food_lines jsonb not null default '[]'::jsonb,
  finalized_bill_id uuid references public.session_bills(id) on delete set null,
  mutation_id text not null unique,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_session_pending_food_bills_status_updated
  on public.session_pending_food_bills (status, updated_at desc);

alter table public.session_pending_food_bills enable row level security;

drop policy if exists rd_session_billing_staff_select on public.session_pending_food_bills;
create policy rd_session_billing_staff_select
  on public.session_pending_food_bills
  for select
  to authenticated
  using ((select public.is_rd_firebase_staff()) is true);

revoke all on table public.session_pending_food_bills from public, anon, authenticated;
grant select on table public.session_pending_food_bills to authenticated;
grant all on table public.session_pending_food_bills to service_role;

create or replace function public.rd_session_pending_food_bill_json(p_pending_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_pending_id is null then null::jsonb
    else (
      select jsonb_build_object(
        'id', sp.id,
        'sessionId', sp.session_id,
        'bookingId', sp.booking_id,
        'bookingGroupId', sp.booking_group_id,
        'status', sp.status,
        'gameplayAmountInr', sp.gameplay_amount_inr,
        'actualPlayedSeconds', sp.actual_played_seconds,
        'actualDurationDisplay', sp.actual_duration_display,
        'totalPauseSecondsSnapshot', sp.total_pause_seconds_snapshot,
        'blockingIssues', coalesce(sp.blocking_issues, '[]'::jsonb),
        'preservedFoodLines', coalesce(sp.preserved_food_lines, '[]'::jsonb),
        'finalizedBillId', sp.finalized_bill_id,
        'createdBy', sp.created_by,
        'createdAtIso', sp.created_at,
        'updatedAtIso', sp.updated_at
      )
      from public.session_pending_food_bills sp
      where sp.id = p_pending_id
    )
  end;
$$;

-- ==============================================================================
-- 2. Unbilled Consolidated Food Detection Helpers & History Recovery Lookup
-- ==============================================================================

create or replace function public.rd_session_has_unbilled_food(p_session_id text)
returns boolean
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_booking public.bookings%rowtype;
  v_elem jsonb;
  v_qty_text text;
  v_item_id text;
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
          return true;
        elsif v_qty_text <> '' and v_qty_text <> '0' then
          -- Preserve corrupted non-zero booking food payload for staff review instead of silently discarding
          return true;
        end if;
      end loop;
    end if;
  end if;

  return false;
end;
$$;

create or replace function public.rd_list_unbilled_food_session_ids(
  p_session_ids text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  if p_session_ids is null or coalesce(array_length(p_session_ids, 1), 0) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(s.id)
    from public.sessions s
    where s.id = any(p_session_ids)
      and s.status = 'completed'
      and public.rd_session_has_unbilled_food(s.id)
  ), '[]'::jsonb);
end;
$$;

-- ==============================================================================
-- 3. Database-Level Guard Against Unbilled Food Manual Closure Bypass
-- ==============================================================================

create or replace function public.rd_guard_unbilled_food_session_close()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_consolidated jsonb;
begin
  if tg_op = 'UPDATE'
     and new.status = 'completed'
     and old.status in ('active', 'paused') then
    if coalesce(current_setting('rd_session_bill.closure_mode', true), '') in ('FINALIZE_BILL', 'PENDING_PRICE_CLOSE', 'AUTO_EXPIRED') then
      return new;
    end if;

    if public.rd_session_has_unbilled_food(new.id) then
      v_consolidated := public.rd_session_consolidate_food_internal(new.id, false);
      if coalesce((v_consolidated->>'canFinalize')::boolean, false) then
        raise exception 'This session has consolidated food items and must be closed through Final Session Billing.'
          using errcode = '22023';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_unbilled_food_session_close on public.sessions;
create trigger trg_guard_unbilled_food_session_close
  before update of status on public.sessions
  for each row
  execute function public.rd_guard_unbilled_food_session_close();

-- ==============================================================================
-- 4. Hardened Food Consolidation (Safe Casting & Validation Issues)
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
  v_category text;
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
      if jsonb_typeof(v_bf_item) <> 'object' then
        continue;
      end if;
      v_food_id := lower(btrim(coalesce(v_bf_item->>'itemId', v_bf_item->>'item_id', '')));
      if v_food_id = '' then
        continue;
      end if;

      v_qty_text := btrim(coalesce(v_bf_item->>'quantity', ''));
      if v_qty_text = '' or v_qty_text = '0' then
        continue;
      end if;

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
        v_bucket := jsonb_set(
          v_bucket,
          '{invalidQtyIssue}',
          to_jsonb(format('Invalid booking food quantity for "%s".', coalesce(nullif(btrim(v_bf_item->>'name'), ''), v_food_id)))
        );
        v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
        continue;
      end if;

      v_qty := v_qty_text::integer;
      v_bucket := jsonb_set(
        v_bucket,
        '{bookingQuantity}',
        to_jsonb(coalesce((v_bucket->>'bookingQuantity')::integer, 0) + v_qty)
      );
      v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
    end loop;
  end if;

  for v_sfo_row in
    select *
    from public.session_food_orders sfo
    where sfo.session_id = v_session.id
    order by sfo.created_at asc, sfo.food_item_id asc
  loop
    v_food_id := v_sfo_row.food_item_id;
    v_bucket := coalesce(
      v_buckets->v_food_id,
      jsonb_build_object(
        'foodItemId', v_food_id,
        'fallbackName', v_sfo_row.food_name_snapshot,
        'fallbackCategory', v_sfo_row.category_snapshot,
        'fallbackCategoryLabel', v_sfo_row.category_label_snapshot,
        'bookingQuantity', 0,
        'sessionQuantity', 0,
        'sourceBookingId', null,
        'sourceSessionOrderIds', '[]'::jsonb,
        'invalidQtyIssue', null
      )
    );
    v_bucket := jsonb_set(
      v_bucket,
      '{sessionQuantity}',
      to_jsonb(coalesce((v_bucket->>'sessionQuantity')::integer, 0) + v_sfo_row.quantity)
    );
    v_bucket := jsonb_set(
      v_bucket,
      '{sourceSessionOrderIds}',
      (v_bucket->'sourceSessionOrderIds') || to_jsonb(v_sfo_row.id)
    );
    v_buckets := jsonb_set(v_buckets, array[v_food_id], v_bucket, true);
  end loop;

  for v_item_key in
    select k
    from jsonb_object_keys(v_buckets) as k
    left join public.pos_food_items pfi on pfi.id = k
    order by coalesce(pfi.sort_order, 9999) asc, k asc
  loop
    v_bucket := v_buckets->v_item_key;
    v_booking_qty := coalesce((v_bucket->>'bookingQuantity')::integer, 0);
    v_session_qty := coalesce((v_bucket->>'sessionQuantity')::integer, 0);
    v_total_qty := v_booking_qty + v_session_qty;

    select * into v_catalog
    from public.pos_food_items pfi
    where pfi.id = v_item_key;

    if nullif(v_bucket->>'invalidQtyIssue', '') is not null then
      v_name := coalesce(v_catalog.display_name, nullif(v_bucket->>'fallbackName', ''), v_item_key);
      v_category := coalesce(v_catalog.category, nullif(v_bucket->>'fallbackCategory', ''), 'quick_bites');
      v_cat_label := coalesce(v_catalog.category_label, nullif(v_bucket->>'fallbackCategoryLabel', ''), 'Quick Bites');
      v_is_price_ok := false;
      v_issue_reason := v_bucket->>'invalidQtyIssue';
    elsif not found then
      v_name := coalesce(nullif(v_bucket->>'fallbackName', ''), v_item_key);
      v_category := coalesce(nullif(v_bucket->>'fallbackCategory', ''), 'quick_bites');
      v_cat_label := coalesce(nullif(v_bucket->>'fallbackCategoryLabel', ''), 'Quick Bites');
      v_is_price_ok := false;
      v_issue_reason := format('Unknown food item "%s" (%s) cannot be resolved in approved menu.', v_name, v_item_key);
    elsif not v_catalog.is_active then
      v_name := v_catalog.display_name;
      v_category := v_catalog.category;
      v_cat_label := v_catalog.category_label;
      v_is_price_ok := false;
      v_issue_reason := format('Food item "%s" is inactive and cannot be finalized.', v_name);
    elsif v_catalog.price_inr is null or v_catalog.price_inr <= 0 then
      v_name := v_catalog.display_name;
      v_category := v_catalog.category;
      v_cat_label := v_catalog.category_label;
      v_is_price_ok := false;
      v_issue_reason := format('Price not configured for "%s". Configure price before ending session.', v_name);
    else
      v_name := v_catalog.display_name;
      v_category := v_catalog.category;
      v_cat_label := v_catalog.category_label;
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
        'category', v_category,
        'categoryLabel', v_cat_label,
        'bookingQuantity', v_booking_qty,
        'sessionQuantity', v_session_qty,
        'quantity', v_total_qty,
        'unitPriceInr', case when v_is_price_ok then v_catalog.price_inr else null end,
        'lineTotalInr', v_line_total,
        'isActive', coalesce(v_catalog.is_active, false),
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

-- ==============================================================================
-- 5. Hardened rd_save_session_food_orders (JSONB Guard + Idempotency Payload Check)
-- ==============================================================================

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

    if not v_food.is_active and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Food item "%" is inactive and cannot be ordered.', v_food.display_name using errcode = '22023';
    end if;

    if (v_food.price_inr is null or v_food.price_inr <= 0)
       and (v_mode = 'ADD' or v_qty > v_existing_qty) then
      raise exception 'Ordering is disabled for "%" until its price is configured.', v_food.display_name
        using errcode = '22023';
    end if;

    if v_mode = 'ADD' then
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_food.category,
        v_food.category_label, v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = least(999, public.session_food_orders.quantity + excluded.quantity),
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
          updated_by = v_actor,
          updated_at = now();
    else
      insert into public.session_food_orders (
        session_id, food_item_id, food_name_snapshot, category_snapshot,
        category_label_snapshot, quantity, source, created_by, updated_by
      ) values (
        v_session.id, v_food.id, v_food.display_name, v_food.category,
        v_food.category_label, v_qty, 'SESSION', v_actor, v_actor
      )
      on conflict (session_id, food_item_id) do update
      set quantity = excluded.quantity,
          food_name_snapshot = excluded.food_name_snapshot,
          category_snapshot = excluded.category_snapshot,
          category_label_snapshot = excluded.category_label_snapshot,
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
      'category', sfo.category_snapshot,
      'categoryLabel', sfo.category_label_snapshot,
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

-- ==============================================================================
-- 6. Hardened rd_finalize_session_bill (Post-Close Recovery + Clamped Pause + Casts)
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

  -- Consolidate booking + session food with row locks held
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

  -- Operating day closing boundary (11:30 PM IST)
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
    -- Auto-closed completed session: preserve exact final_end_time (clamped to 11:30 PM IST)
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
    v_bill_number,
    v_session.id,
    v_session.booking_id,
    v_session.group_id,
    v_booking_food_claimed,
    v_business_date,
    v_session.token_number,
    v_session.token_display,
    v_session.station_id,
    coalesce(v_station.name, v_session.setup_title),
    v_session.setup_title,
    v_session.platform,
    v_session.player_count,
    coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
    v_session.customer_phone,
    v_actual_played_seconds,
    v_duration_display,
    v_total_pause_seconds,
    v_food_subtotal,
    v_gameplay_inr,
    v_final_total,
    'NOT_PRINTED',
    v_mutation_id,
    v_actor,
    v_now
  )
  returning id into v_bill_id;

  for v_line in select value from jsonb_array_elements(v_consolidated->'lines')
  loop
    v_sort_idx := v_sort_idx + 1;
    insert into public.session_bill_items (
      bill_id, food_item_id, food_name_snapshot, category_snapshot, category_label_snapshot,
      unit_price_snapshot_inr, booking_quantity, session_quantity, quantity,
      line_total_inr, source_booking_id, source_session_order_ids, sort_order
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodName',
      v_line->>'category',
      v_line->>'categoryLabel',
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
    v_mutation_id,
    'SESSION',
    v_session.id,
    'finalize_session_bill',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    case when v_is_post_close then 'SESSION_BILL_FINALIZED_POST_CLOSE' else 'SESSION_ENDED' end,
    v_result,
    v_actor
  );

  return v_result;
end;
$$;

-- ==============================================================================
-- 6B. Phase 4 Pending Food Price Close & Configured Booking Food Guards
-- ==============================================================================

create or replace function public.rd_get_configured_booking_food_ids()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  if to_regclass('public.pos_food_items') is null then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(lower(pfi.id) order by pfi.sort_order asc, pfi.id asc)
    from public.pos_food_items pfi
    where pfi.is_active = true
      and pfi.price_inr is not null
      and pfi.price_inr > 0
  ), '[]'::jsonb);
end;
$$;

create or replace function public.rd_list_pending_food_bills(
  p_session_ids text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();

  if p_session_ids is null or coalesce(array_length(p_session_ids, 1), 0) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(public.rd_session_pending_food_bill_json(sp.id) order by sp.updated_at desc)
    from public.session_pending_food_bills sp
    where sp.session_id = any(p_session_ids)
  ), '[]'::jsonb);
end;
$$;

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
begin
  if p_operation not in ('create_booking', 'update_booking') then
    return;
  end if;

  if v_mutation_id is not null and exists (
    select 1 from public.mutation_receipts where mutation_id = v_mutation_id
  ) then
    return;
  end if;

  if to_regclass('public.pos_food_items') is null then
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
      if jsonb_typeof(v_elem) <> 'object' then
        continue;
      end if;
      v_food_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', v_elem->>'foodItemId', '')));
      if v_food_id = '' then
        continue;
      end if;
      v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
      if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 then
        v_qty := v_qty_text::integer;
        if v_qty > 0 then
          v_existing_map := jsonb_set(
            v_existing_map,
            array[v_food_id],
            to_jsonb(coalesce((v_existing_map->>v_food_id)::integer, 0) + v_qty),
            true
          );
        end if;
      end if;
    end loop;
  end if;

  for v_elem in select value from jsonb_array_elements(v_incoming_food)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      continue;
    end if;
    v_food_id := lower(btrim(coalesce(v_elem->>'itemId', v_elem->>'item_id', v_elem->>'foodItemId', '')));
    if v_food_id = '' then
      continue;
    end if;
    if nullif(btrim(coalesce(v_elem->>'name', '')), '') is not null then
      v_name_map := jsonb_set(v_name_map, array[v_food_id], to_jsonb(btrim(v_elem->>'name')), true);
    end if;
    v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
    if v_qty_text ~ '^[0-9]+$' and length(v_qty_text) <= 4 then
      v_qty := v_qty_text::integer;
      if v_qty > 0 then
        v_incoming_map := jsonb_set(
          v_incoming_map,
          array[v_food_id],
          to_jsonb(coalesce((v_incoming_map->>v_food_id)::integer, 0) + v_qty),
          true
        );
      end if;
    end if;
  end loop;

  for v_key in select jsonb_object_keys(v_incoming_map)
  loop
    v_qty := coalesce((v_incoming_map->>v_key)::integer, 0);
    v_existing_qty := coalesce((v_existing_map->>v_key)::integer, 0);
    if v_qty > v_existing_qty then
      select * into v_food from public.pos_food_items pfi where pfi.id = v_key;
      if not found or not v_food.is_active or v_food.price_inr is null or v_food.price_inr <= 0 then
        raise exception 'Ordering is disabled for "%" until its price is configured.',
          coalesce(v_food.display_name, nullif(v_name_map->>v_key, ''), v_key)
          using errcode = '22023';
      end if;
    end if;
  end loop;
end;
$$;

create or replace function public.rd_close_session_pending_food_pricing(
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
  v_mutation_id text := coalesce(nullif(btrim(p_mutation_id), ''), 'sbpend_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing_rec record;
  v_session_id text;
  v_exp_ver_text text;
  v_expected_ver bigint := null;
  v_gameplay_raw jsonb;
  v_gameplay_text text;
  v_gameplay_inr integer;
  v_session public.sessions%rowtype;
  v_now timestamptz := now();
  v_close_boundary timestamptz;
  v_effective_now timestamptz;
  v_pause_end timestamptz;
  v_pause_seconds integer := 0;
  v_total_pause_seconds integer := 0;
  v_actual_played_seconds integer := 0;
  v_duration_display text;
  v_consolidated jsonb;
  v_pending_id uuid;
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
    if v_existing_rec.operation <> 'close_session_pending_food_pricing'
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

  if v_session.status not in ('active', 'paused') then
    raise exception 'Session % is in status "%" and cannot be closed pending food approval.', v_session.id, v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'A final bill already exists for session %.', v_session.id;
  end if;

  v_consolidated := public.rd_session_consolidate_food_internal(v_session.id, true);

  if not coalesce((v_consolidated->>'hasFood')::boolean, false) then
    raise exception 'No consolidated food items exist on this session; use standard End Session.';
  end if;

  if coalesce((v_consolidated->>'canFinalize')::boolean, false) then
    raise exception 'All consolidated food items have active prices; use Final Session Billing instead.'
      using errcode = '22023';
  end if;

  v_close_boundary := (((((coalesce(v_session.actual_start_time, v_session.start_time)) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata');
  v_effective_now := least(v_now, v_close_boundary);
  v_total_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));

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

  v_actual_played_seconds := greatest(
    0,
    floor(extract(epoch from (v_effective_now - coalesce(v_session.actual_start_time, v_session.start_time))))::integer - v_total_pause_seconds
  );
  v_duration_display := public.rd_session_format_duration_display(v_actual_played_seconds);

  insert into public.session_pending_food_bills (
    session_id, booking_id, booking_group_id, status,
    gameplay_amount_inr, actual_played_seconds, actual_duration_display,
    total_pause_seconds_snapshot, blocking_issues, preserved_food_lines,
    finalized_bill_id, mutation_id, created_by, created_at, updated_at
  ) values (
    v_session.id,
    v_session.booking_id,
    v_session.group_id,
    'PENDING_PRICE_APPROVAL',
    v_gameplay_inr,
    v_actual_played_seconds,
    v_duration_display,
    v_total_pause_seconds,
    coalesce(v_consolidated->'blockingIssues', '[]'::jsonb),
    coalesce(v_consolidated->'lines', '[]'::jsonb),
    null,
    v_mutation_id,
    v_actor,
    v_now,
    v_now
  )
  on conflict (session_id) do update
  set booking_id = excluded.booking_id,
      booking_group_id = excluded.booking_group_id,
      status = 'PENDING_PRICE_APPROVAL',
      gameplay_amount_inr = excluded.gameplay_amount_inr,
      actual_played_seconds = excluded.actual_played_seconds,
      actual_duration_display = excluded.actual_duration_display,
      total_pause_seconds_snapshot = excluded.total_pause_seconds_snapshot,
      blocking_issues = excluded.blocking_issues,
      preserved_food_lines = excluded.preserved_food_lines,
      finalized_bill_id = null,
      mutation_id = excluded.mutation_id,
      updated_at = v_now
  returning id into v_pending_id;

  perform set_config('rd_session_bill.closure_mode', 'PENDING_PRICE_CLOSE', true);
  update public.sessions
  set total_pause_seconds = v_total_pause_seconds,
      status = 'completed',
      is_paused = false,
      current_pause_start = null,
      final_end_time = v_effective_now,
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

  v_result := jsonb_build_object(
    'ok', true,
    'sessionId', v_session.id,
    'session', public.rd_session_json(v_session.id),
    'pendingFoodBill', public.rd_session_pending_food_bill_json(v_pending_id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'close_session_pending_food_pricing',
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (
    id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid
  ) values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_CLOSED_PENDING_FOOD_PRICING',
    v_result,
    v_actor
  );

  return v_result;
exception
  when others then
    perform set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$$;

-- ==============================================================================
-- 7. Hardened rd_record_session_bill_print_result (Safe UUID Cast After Auth)
-- ==============================================================================

create or replace function public.rd_record_session_bill_print_result(
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text;
  v_bill_id_text text;
  v_bill_id uuid;
  v_job_type text;
  v_idemp_key text;
  v_status text;
  v_conn_type text;
  v_device_name text;
  v_error_msg text;
  v_printed_at_ist text;
  v_existing_job public.session_bill_print_jobs%rowtype;
  v_job_id uuid;
  v_bill public.session_bills%rowtype;
begin
  v_actor := public.rd_session_billing_require_staff();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object.' using errcode = '22023';
  end if;

  v_bill_id_text := nullif(btrim(coalesce(p_payload->>'billId', '')), '');
  if v_bill_id_text is null then
    raise exception 'billId is required.' using errcode = '22023';
  end if;
  if v_bill_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'billId must be a valid UUID.' using errcode = '22023';
  end if;
  v_bill_id := v_bill_id_text::uuid;

  v_job_type := upper(btrim(coalesce(p_payload->>'jobType', '')));
  v_idemp_key := nullif(btrim(coalesce(p_payload->>'idempotencyKey', '')), '');
  v_status := upper(btrim(coalesce(p_payload->>'status', '')));
  v_conn_type := nullif(btrim(coalesce(p_payload->>'printerConnectionType', '')), '');
  v_device_name := nullif(btrim(coalesce(p_payload->>'printerDeviceName', '')), '');
  v_error_msg := nullif(btrim(coalesce(p_payload->>'errorMessage', '')), '');
  v_printed_at_ist := nullif(btrim(coalesce(p_payload->>'printedAtIst', '')), '');

  if v_job_type not in ('AUTO_CLOSE', 'MANUAL_PRINT', 'MANUAL_REPRINT') then
    raise exception 'Invalid print jobType "%".', v_job_type using errcode = '22023';
  end if;
  if v_status not in ('PRINTED', 'NOT_PRINTED', 'PRINT_FAILED') then
    raise exception 'Invalid print status "%".', v_status using errcode = '22023';
  end if;
  if v_idemp_key is null then
    v_idemp_key := v_job_type || ':' || v_bill_id::text || ':' || replace(gen_random_uuid()::text, '-', '');
  end if;

  select * into v_bill from public.session_bills where id = v_bill_id for update;
  if not found then
    raise exception 'Session bill % not found.', v_bill_id;
  end if;

  select * into v_existing_job
  from public.session_bill_print_jobs
  where idempotency_key = v_idemp_key
     or (v_job_type = 'AUTO_CLOSE' and bill_id = v_bill.id and job_type = 'AUTO_CLOSE')
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'deduplicated', true,
      'printJobId', v_existing_job.id::text,
      'bill', public.rd_session_bill_json(v_bill.id)
    );
  end if;

  insert into public.session_bill_print_jobs (
    bill_id, job_type, idempotency_key, status,
    printer_connection_type, printer_device_name, error_message, printed_at_ist, actor_uid
  ) values (
    v_bill.id, v_job_type, v_idemp_key, v_status,
    v_conn_type, v_device_name, v_error_msg, v_printed_at_ist, v_actor
  )
  returning id into v_job_id;

  perform set_config('rd_session_bill.allow_print_status_update', 'on', true);
  update public.session_bills
  set print_status = v_status,
      last_print_job_id = v_job_id,
      print_attempts = print_attempts + 1,
      printed_at = case when v_status = 'PRINTED' then now() else printed_at end,
      last_print_error = case when v_status = 'PRINTED' then null else v_error_msg end
  where id = v_bill.id;

  return jsonb_build_object(
    'ok', true,
    'deduplicated', false,
    'printJobId', v_job_id::text,
    'bill', public.rd_session_bill_json(v_bill.id)
  );
end;
$$;

-- ==============================================================================
-- 8. Update rd_session_json(text) to Expose hasUnbilledFood
-- ==============================================================================

create or replace function public.rd_session_json(p_session_id text)
returns jsonb
language sql
stable security definer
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
        'id', e.id,
        'sessionId', e.session_id,
        'addedMinutes', e.added_minutes,
        'createdAt', e.created_at
      ) order by e.created_at asc)
      from public.session_extensions e where e.session_id = s.id
    ), '[]'::jsonb),
    'playerChanges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'sessionId', c.session_id,
        'delta', c.delta,
        'newPlayerCount', c.new_player_count,
        'timestamp', c.changed_at,
        'createdAt', c.created_at
      ) order by c.changed_at asc)
      from public.session_player_changes c where c.session_id = s.id
    ), '[]'::jsonb),
    'pauseIntervals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'sessionId', p.session_id,
        'pausedAt', p.paused_at,
        'resumedAt', p.resumed_at,
        'durationSeconds', p.duration_seconds,
        'createdAt', p.created_at
      ) order by p.paused_at asc)
      from public.session_pause_intervals p where p.session_id = s.id
    ), '[]'::jsonb),
    'transfers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'sessionId', t.session_id,
        'fromStationId', t.from_station_id,
        'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id,
        'toStationName', t.to_station_name,
        'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service,
        'transferredAt', t.transferred_at,
        'createdAt', t.created_at
      ) order by t.transferred_at asc)
      from public.session_transfers t where t.session_id = s.id
    ), '[]'::jsonb),
    'foodOrders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sfo.id,
        'sessionId', sfo.session_id,
        'foodItemId', sfo.food_item_id,
        'foodName', sfo.food_name_snapshot,
        'category', sfo.category_snapshot,
        'categoryLabel', sfo.category_label_snapshot,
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
-- 9. Reconcile rd_apply_mutation & rd_auto_end_midnight_sessions
--    with Unbilled Food Boundary Verification
-- ==============================================================================

create or replace function public.rd_apply_mutation(
  p_operation text,
  p_payload jsonb default '{}'::jsonb,
  p_mutation_id text default null::text,
  p_client_timestamp timestamp with time zone default null::timestamp with time zone
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz;
  v_close timestamptz;
  v_duration integer;
  v_session public.sessions%rowtype;
  v_session_close timestamptz;
  v_effective_end timestamptz;
  v_hard_end timestamptz;
  v_result jsonb;
begin
  if not (
    public.is_rd_firebase_staff()
    and (
      auth.role() = 'service_role'
      or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') <> ''
    )
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(coalesce(p_payload, '{}'::jsonb), p_mutation_id, p_client_timestamp);
  end if;

  if p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(p_payload->>'durationMinutes', '') is not null then
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 then
      raise exception 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
    end if;
  end if;

  if p_operation in ('create_booking', 'update_booking') then
    perform public.rd_enforce_booking_food_pricing_guard(p_operation, coalesce(p_payload, '{}'::jsonb), p_mutation_id);
  end if;

  if p_operation = 'end_session'
     and coalesce((coalesce(p_payload, '{}'::jsonb)->>'allowUnbilledFoodAutoClose')::boolean, false) then
    select * into v_session
    from public.sessions
    where id = nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');

    if found and v_session.status in ('active', 'paused') then
      v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_now >= v_session_close then
        perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
      elsif v_session.mode <> 'OPEN_TIMER' then
        if v_session.booking_id is not null and v_session.actual_start_time < v_session.start_time then
          v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
        else
          v_effective_end := coalesce(v_session.current_end_time, v_session.end_time);
        end if;
        if v_effective_end is not null then
          v_hard_end := least(v_effective_end + interval '10 minutes', v_session_close);
          if v_now >= v_hard_end then
            perform set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);
          end if;
        end if;
      end if;
    end if;
  end if;

  v_result := public.rd_apply_mutation_core(
    p_operation,
    coalesce(p_payload, '{}'::jsonb),
    p_mutation_id,
    p_client_timestamp
  );
  perform set_config('rd_session_bill.closure_mode', '', true);
  return v_result;
exception
  when others then
    perform set_config('rd_session_bill.closure_mode', '', true);
    raise;
end;
$function$;

create or replace function public.rd_auto_end_midnight_sessions()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
DECLARE
  v_session RECORD;
  v_now TIMESTAMPTZ := now();
  v_session_close TIMESTAMPTZ;
  v_effective_end TIMESTAMPTZ;
  v_auto_end_limit TIMESTAMPTZ;
  v_pause_end TIMESTAMPTZ;
  v_pause_seconds INTEGER := 0;
  v_ended_count INTEGER := 0;
BEGIN
  IF NOT (
    (
      public.is_rd_firebase_staff()
      AND (
        auth.role() = 'service_role'
        OR COALESCE(NULLIF(trim(auth.jwt()->>'sub'), ''), '') <> ''
      )
    )
    OR (
      NULLIF(current_setting('request.jwt.claims', true), '') IS NULL
      AND session_user IN ('postgres', 'supabase_admin')
    )
  ) THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING errcode = '42501';
  END IF;

  PERFORM set_config('rd_session_bill.closure_mode', 'AUTO_EXPIRED', true);

  FOR v_session IN
    SELECT id, station_id, start_time, actual_start_time, current_end_time, end_time, mode, planned_duration_minutes, booking_id, is_paused, current_pause_start, total_pause_seconds
    FROM public.sessions
    WHERE status IN ('active', 'paused')
    FOR UPDATE
  LOOP
    -- 11:30 PM Hard Close for the operating day of the session
    v_session_close := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';

    IF v_now >= v_session_close THEN
      v_pause_seconds := 0;
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        v_pause_end := GREATEST(v_session.current_pause_start, v_session_close);
        v_pause_seconds := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_pause_end - v_session.current_pause_start)))::integer);
        UPDATE public.session_pause_intervals
        SET resumed_at = v_pause_end,
            duration_seconds = v_pause_seconds
        WHERE session_id = v_session.id AND resumed_at IS NULL;
      END IF;

      UPDATE public.sessions
      SET total_pause_seconds = COALESCE(total_pause_seconds, 0) + v_pause_seconds,
          status = 'completed',
          is_paused = FALSE,
          current_pause_start = NULL,
          final_end_time = v_session_close,
          completed_at = v_session_close,
          version = version + 1
      WHERE id = v_session.id;

      IF v_session.booking_id IS NOT NULL THEN
        UPDATE public.bookings
        SET status = 'COMPLETED',
            version = version + 1
        WHERE id = v_session.booking_id;
      END IF;

      PERFORM public.refresh_station_status(v_session.station_id);
      v_ended_count := v_ended_count + 1;

    ELSIF v_session.mode <> 'OPEN_TIMER' THEN
      IF v_session.booking_id IS NOT NULL AND v_session.actual_start_time < v_session.start_time THEN
        v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
      ELSE
        v_effective_end := COALESCE(v_session.current_end_time, v_session.end_time);
      END IF;

      IF v_effective_end IS NOT NULL THEN
        v_auto_end_limit := LEAST(v_effective_end + interval '10 minutes', v_session_close);
        IF v_now >= v_auto_end_limit THEN
          v_pause_seconds := 0;
          IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
            v_pause_end := GREATEST(v_session.current_pause_start, v_auto_end_limit);
            v_pause_seconds := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_pause_end - v_session.current_pause_start)))::integer);
            UPDATE public.session_pause_intervals
            SET resumed_at = v_pause_end,
                duration_seconds = v_pause_seconds
            WHERE session_id = v_session.id AND resumed_at IS NULL;
          END IF;

          UPDATE public.sessions
          SET total_pause_seconds = COALESCE(total_pause_seconds, 0) + v_pause_seconds,
              status = 'completed',
              is_paused = FALSE,
              current_pause_start = NULL,
              final_end_time = v_auto_end_limit,
              completed_at = v_auto_end_limit,
              version = version + 1
          WHERE id = v_session.id;

          IF v_session.booking_id IS NOT NULL THEN
            UPDATE public.bookings
            SET status = 'COMPLETED',
                version = version + 1
            WHERE id = v_session.booking_id;
          END IF;

          PERFORM public.refresh_station_status(v_session.station_id);
          v_ended_count := v_ended_count + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('rd_session_bill.closure_mode', '', true);

  UPDATE public.stations
  SET status = 'available',
      updated_at = v_now
  WHERE status <> 'maintenance'
    AND NOT EXISTS (
      SELECT 1 FROM public.sessions
      WHERE station_id = public.stations.id
        AND status IN ('active', 'paused')
    );

  RETURN v_ended_count;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('rd_session_bill.closure_mode', '', true);
    RAISE;
END;
$function$;

-- ==============================================================================
-- 10. Least-Privilege Function Grants
-- ==============================================================================

revoke all on function public.rd_session_has_unbilled_food(text) from public, anon, authenticated;
grant execute on function public.rd_session_has_unbilled_food(text) to service_role;

revoke all on function public.rd_guard_unbilled_food_session_close() from public, anon, authenticated;

revoke all on function public.rd_session_consolidate_food_internal(text, boolean) from public, anon, authenticated;
grant execute on function public.rd_session_consolidate_food_internal(text, boolean) to service_role;

revoke all on function public.rd_list_unbilled_food_session_ids(text[]) from public, anon;
grant execute on function public.rd_list_unbilled_food_session_ids(text[]) to authenticated, service_role;

revoke all on function public.rd_save_session_food_orders(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_save_session_food_orders(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_finalize_session_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_finalize_session_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_record_session_bill_print_result(jsonb) from public, anon;
grant execute on function public.rd_record_session_bill_print_result(jsonb) to authenticated, service_role;

revoke all on function public.rd_session_json(text) from public, anon;
grant execute on function public.rd_session_json(text) to authenticated, service_role;

revoke all on function public.rd_apply_mutation(text, jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_apply_mutation(text, jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_auto_end_midnight_sessions() from public, anon;
grant execute on function public.rd_auto_end_midnight_sessions() to authenticated, service_role;

revoke all on function public.rd_session_pending_food_bill_json(uuid) from public, anon, authenticated;
grant execute on function public.rd_session_pending_food_bill_json(uuid) to service_role;

revoke all on function public.rd_enforce_booking_food_pricing_guard(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.rd_enforce_booking_food_pricing_guard(text, jsonb, text) to service_role;

revoke all on function public.rd_get_configured_booking_food_ids() from public, anon;
grant execute on function public.rd_get_configured_booking_food_ids() to authenticated, service_role;

revoke all on function public.rd_list_pending_food_bills(text[]) from public, anon;
grant execute on function public.rd_list_pending_food_bills(text[]) to authenticated, service_role;

revoke all on function public.rd_close_session_pending_food_pricing(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_close_session_pending_food_pricing(jsonb, text, timestamptz) to authenticated, service_role;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'session_pending_food_bills'
  ) then
    execute 'alter publication supabase_realtime add table public.session_pending_food_bills';
  end if;
end;
$$;

notify pgrst, 'reload schema';

commit;
