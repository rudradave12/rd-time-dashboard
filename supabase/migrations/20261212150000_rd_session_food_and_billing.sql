-- ==============================================================================
-- Migration: 20261212150000_rd_session_food_and_billing.sql
-- RD TIME DASHBOARD — Session Food Management, Consolidated Final Billing & Print Tracking
--
-- Architecture & Protection Guarantees:
--   - Completely separates Booking Food (`bookings.food_items`), Running Session Food
--     (`session_food_orders`), Final Session Bills (`session_bills` + `session_bill_items`),
--     Print Tracking (`session_bill_print_jobs`), and POS Bills (`pos_bills`).
--   - Does NOT modify Fixed Duration, Open Timer, Advanced Booking, Next Available,
--     `stations`, `bookings.payment_status`, `bookings.paid_amount_inr`, or `pos_*` billing.
--   - Reuses existing approved `pos_food_items` price catalogue (`price_inr integer null`)
--     strictly without inventing prices; blocks finalization if any item has null/inactive price.
--   - Atomic transaction for Final Session Bill + Session Closure (`rd_finalize_session_bill`).
-- ==============================================================================

begin;

create extension if not exists pgcrypto;

-- ==============================================================================
-- 1. Sequence for Immutable Session Bill Numbers (`SB-00001`, ...)
-- ==============================================================================

create sequence if not exists public.session_bill_seq
  as bigint
  increment by 1
  minvalue 1
  start with 1
  no cycle;

revoke all on sequence public.session_bill_seq from public, anon, authenticated;

-- ==============================================================================
-- 2. session_food_orders — Active/Running Session Food Orders (Pre-Bill)
-- ==============================================================================

create table if not exists public.session_food_orders (
  id text primary key default ('sfo_' || replace(gen_random_uuid()::text, '-', '')),
  session_id text not null references public.sessions(id) on update restrict on delete cascade,
  food_item_id text not null references public.pos_food_items(id) on update restrict on delete restrict,
  food_name_snapshot text not null,
  category_snapshot text not null check (category_snapshot in ('quick_bites', 'beverages', 'desserts')),
  category_label_snapshot text not null,
  quantity integer not null check (quantity >= 1 and quantity <= 999),
  source text not null default 'SESSION' check (source = 'SESSION'),
  created_by text not null,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, food_item_id)
);

create index if not exists session_food_orders_session_idx
  on public.session_food_orders(session_id, created_at asc);

drop trigger if exists session_food_orders_set_updated_at on public.session_food_orders;
create trigger session_food_orders_set_updated_at
before update on public.session_food_orders
for each row execute function public.set_updated_at();

-- Append-only batch history for auditing repeated additions & saves per mutation_id
create table if not exists public.session_food_order_events (
  id uuid primary key default gen_random_uuid(),
  session_id text not null references public.sessions(id) on update restrict on delete cascade,
  mutation_id text not null unique,
  save_mode text not null check (save_mode in ('SET', 'ADD')),
  submitted_items jsonb not null default '[]'::jsonb,
  resulting_orders jsonb not null default '[]'::jsonb,
  actor_uid text not null,
  created_at timestamptz not null default now()
);

create index if not exists session_food_order_events_session_idx
  on public.session_food_order_events(session_id, created_at desc);

-- ==============================================================================
-- 3. session_bills — Immutable Finalized Session Bills (1 per closed session)
-- ==============================================================================

create table if not exists public.session_bills (
  id uuid primary key default gen_random_uuid(),
  bill_number text not null unique check (bill_number ~ '^SB-[0-9]{5,}$'),
  session_id text not null unique references public.sessions(id) on update restrict on delete restrict,
  booking_id text references public.bookings(id) on update restrict on delete set null,
  booking_group_id text references public.booking_groups(id) on update restrict on delete set null,
  booking_food_claimed boolean not null default false,
  business_date date not null,
  token_number integer,
  token_display text,
  station_id text not null,
  setup_name_snapshot text not null,
  setup_title_snapshot text not null,
  platform_snapshot text not null,
  player_count_snapshot smallint not null check (player_count_snapshot > 0),
  customer_name_snapshot text not null default 'Customer',
  customer_phone_snapshot text,
  actual_played_seconds integer not null check (actual_played_seconds >= 0),
  actual_duration_display text not null,
  total_pause_seconds_snapshot integer not null default 0 check (total_pause_seconds_snapshot >= 0),
  food_subtotal_inr integer not null check (food_subtotal_inr >= 0),
  gameplay_amount_inr integer not null check (gameplay_amount_inr >= 0),
  final_total_inr integer not null
    check (final_total_inr = gameplay_amount_inr + food_subtotal_inr),
  print_status text not null default 'NOT_PRINTED'
    check (print_status in ('PRINTED', 'NOT_PRINTED', 'PRINT_FAILED')),
  last_print_job_id uuid,
  print_attempts integer not null default 0 check (print_attempts >= 0),
  printed_at timestamptz,
  last_print_error text,
  mutation_id text unique,
  version bigint not null default 1 check (version >= 1),
  created_by text not null,
  created_at timestamptz not null default now()
);

-- Guarantees shared group booking food can be claimed on at most one session bill per group.
create unique index if not exists session_bills_group_booking_food_uniq
  on public.session_bills(booking_group_id)
  where (booking_food_claimed = true and booking_group_id is not null);

create index if not exists session_bills_business_date_idx
  on public.session_bills(business_date desc, created_at desc);

create index if not exists session_bills_bill_number_idx
  on public.session_bills(bill_number);

-- ==============================================================================
-- 4. session_bill_items — Immutable Rate-Snapshotted Consolidated Line Items
-- ==============================================================================

create table if not exists public.session_bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.session_bills(id) on update restrict on delete restrict,
  food_item_id text not null,
  food_name_snapshot text not null,
  category_snapshot text not null check (category_snapshot in ('quick_bites', 'beverages', 'desserts')),
  category_label_snapshot text not null,
  unit_price_snapshot_inr integer not null check (unit_price_snapshot_inr > 0),
  booking_quantity integer not null default 0 check (booking_quantity >= 0),
  session_quantity integer not null default 0 check (session_quantity >= 0),
  quantity integer not null
    check (quantity >= 1 and quantity = booking_quantity + session_quantity),
  line_total_inr integer not null
    check (line_total_inr = unit_price_snapshot_inr * quantity),
  source_booking_id text references public.bookings(id) on update restrict on delete set null,
  source_session_order_ids jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (bill_id, food_item_id)
);

create index if not exists session_bill_items_bill_idx
  on public.session_bill_items(bill_id, sort_order);

-- ==============================================================================
-- 5. session_bill_print_jobs — Print Status Audit & Auto-Print Deduplication
-- ==============================================================================

create table if not exists public.session_bill_print_jobs (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.session_bills(id) on update restrict on delete restrict,
  job_type text not null check (job_type in ('AUTO_CLOSE', 'MANUAL_PRINT', 'MANUAL_REPRINT')),
  idempotency_key text not null unique,
  status text not null check (status in ('PENDING', 'PRINTED', 'NOT_PRINTED', 'PRINT_FAILED')),
  printer_connection_type text,
  printer_device_name text,
  error_message text,
  printed_at_ist text,
  actor_uid text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Hard guarantee: automatic post-closure print can only be recorded once per bill.
create unique index if not exists session_bill_auto_print_once_uniq
  on public.session_bill_print_jobs(bill_id)
  where (job_type = 'AUTO_CLOSE');

create index if not exists session_bill_print_jobs_bill_idx
  on public.session_bill_print_jobs(bill_id, created_at desc);

drop trigger if exists session_bill_print_jobs_set_updated_at on public.session_bill_print_jobs;
create trigger session_bill_print_jobs_set_updated_at
before update on public.session_bill_print_jobs
for each row execute function public.set_updated_at();

-- ==============================================================================
-- 6. Immutability Guard Triggers for Finalized Session Bills & Items
-- ==============================================================================

create or replace function public.rd_guard_session_bill_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'session_bills are permanent immutable accounting records and cannot be deleted.';
  end if;

  if current_setting('rd_session_bill.allow_print_status_update', true) is distinct from 'on' then
    raise exception 'Direct UPDATE on session_bills is forbidden; bill amounts and snapshots are immutable.';
  end if;

  if new.id is distinct from old.id
    or new.bill_number is distinct from old.bill_number
    or new.session_id is distinct from old.session_id
    or new.booking_id is distinct from old.booking_id
    or new.booking_group_id is distinct from old.booking_group_id
    or new.booking_food_claimed is distinct from old.booking_food_claimed
    or new.business_date is distinct from old.business_date
    or new.token_number is distinct from old.token_number
    or new.token_display is distinct from old.token_display
    or new.station_id is distinct from old.station_id
    or new.setup_name_snapshot is distinct from old.setup_name_snapshot
    or new.setup_title_snapshot is distinct from old.setup_title_snapshot
    or new.platform_snapshot is distinct from old.platform_snapshot
    or new.player_count_snapshot is distinct from old.player_count_snapshot
    or new.customer_name_snapshot is distinct from old.customer_name_snapshot
    or new.customer_phone_snapshot is distinct from old.customer_phone_snapshot
    or new.actual_played_seconds is distinct from old.actual_played_seconds
    or new.actual_duration_display is distinct from old.actual_duration_display
    or new.total_pause_seconds_snapshot is distinct from old.total_pause_seconds_snapshot
    or new.food_subtotal_inr is distinct from old.food_subtotal_inr
    or new.gameplay_amount_inr is distinct from old.gameplay_amount_inr
    or new.final_total_inr is distinct from old.final_total_inr
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at then
    raise exception 'Financial and snapshot columns on session_bills are strictly immutable.';
  end if;

  return new;
end;
$$;

drop trigger if exists session_bills_immutable_guard on public.session_bills;
create trigger session_bills_immutable_guard
before update or delete on public.session_bills
for each row execute function public.rd_guard_session_bill_mutation();

create or replace function public.rd_guard_session_bill_item_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'session_bill_items are strictly immutable and cannot be modified or deleted.';
end;
$$;

drop trigger if exists session_bill_items_immutable_guard on public.session_bill_items;
create trigger session_bill_items_immutable_guard
before update or delete on public.session_bill_items
for each row execute function public.rd_guard_session_bill_item_mutation();

-- ==============================================================================
-- 7. RLS & Least-Privilege Table Grants (Firebase Staff Read Only)
-- ==============================================================================

alter table public.session_food_orders enable row level security;
alter table public.session_food_order_events enable row level security;
alter table public.session_bills enable row level security;
alter table public.session_bill_items enable row level security;
alter table public.session_bill_print_jobs enable row level security;

revoke all on table
  public.session_food_orders,
  public.session_food_order_events,
  public.session_bills,
  public.session_bill_items,
  public.session_bill_print_jobs
from public, anon, authenticated;

grant select on table
  public.session_food_orders,
  public.session_food_order_events,
  public.session_bills,
  public.session_bill_items,
  public.session_bill_print_jobs
to authenticated;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'session_food_orders',
    'session_food_order_events',
    'session_bills',
    'session_bill_items',
    'session_bill_print_jobs'
  ]
  loop
    execute format('drop policy if exists rd_session_billing_staff_select on public.%I', tbl);
    execute format(
      'create policy rd_session_billing_staff_select on public.%I for select to authenticated using ((select public.is_rd_firebase_staff()) is true)',
      tbl
    );
  end loop;
end;
$$;

-- ==============================================================================
-- 8. Internal Helpers (Revoked from public/anon/authenticated)
-- ==============================================================================

create or replace function public.rd_session_billing_require_staff()
returns text
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_sub text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
begin
  if auth.role() = 'service_role' then
    return v_sub;
  end if;

  if not public.is_rd_firebase_staff() or v_sub = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  return v_sub;
end;
$$;

create or replace function public.rd_session_format_duration_display(p_seconds integer)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_sec integer := greatest(0, coalesce(p_seconds, 0));
  v_hrs integer := v_sec / 3600;
  v_mins integer := (v_sec % 3600) / 60;
  v_rem integer := v_sec % 60;
begin
  if v_hrs > 0 and v_mins > 0 then
    return v_hrs || 'h ' || v_mins || 'm';
  elsif v_hrs > 0 then
    return v_hrs || 'h';
  elsif v_mins > 0 then
    return v_mins || 'm';
  end if;
  return v_rem || 's';
end;
$$;

create or replace function public.rd_session_next_bill_number()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seq bigint := nextval('public.session_bill_seq');
begin
  if v_seq < 100000 then
    return 'SB-' || lpad(v_seq::text, 5, '0');
  end if;
  return 'SB-' || v_seq::text;
end;
$$;

create or replace function public.rd_session_bill_json(p_bill_id uuid)
returns jsonb
language sql
stable security definer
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
          'categorySnapshot', i.category_snapshot,
          'categoryLabelSnapshot', i.category_label_snapshot,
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

-- Consolidates originating booking food (unless claimed by sibling group session)
-- + running session_food_orders by stable food_item_id.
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
      v_food_id := lower(btrim(coalesce(v_bf_item->>'itemId', v_bf_item->>'item_id', '')));
      if v_food_id = '' then
        continue;
      end if;
      v_qty := coalesce((v_bf_item->>'quantity')::integer, 0);
      if v_qty <= 0 then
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
          'sourceSessionOrderIds', '[]'::jsonb
        )
      );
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
        'sourceSessionOrderIds', '[]'::jsonb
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

    if not found then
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
-- 9. Staff-Facing Session Food & Billing RPCs
-- ==============================================================================

create or replace function public.rd_get_session_food_menu()
returns jsonb
language plpgsql
stable security definer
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
        'category', f.category,
        'categoryLabel', f.category_label,
        'priceInr', f.price_inr,
        'sortOrder', f.sort_order,
        'isActive', f.is_active
      )
      order by f.sort_order asc
    )
    from public.pos_food_items f
    where f.is_active = true
  ), '[]'::jsonb);
end;
$$;

create or replace function public.rd_get_session_consolidated_food(p_session_id text)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();
  if nullif(btrim(coalesce(p_session_id, '')), '') is null then
    raise exception 'p_session_id is required.';
  end if;

  return public.rd_session_consolidate_food_internal(btrim(p_session_id), false);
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
  v_existing jsonb;
  v_session_id text := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  v_mode text := upper(coalesce(nullif(btrim(p_payload->>'mode'), ''), 'SET'));
  v_items jsonb := coalesce(p_payload->'items', '[]'::jsonb);
  v_session public.sessions%rowtype;
  v_elem jsonb;
  v_food_id text;
  v_qty integer;
  v_qty_text text;
  v_food public.pos_food_items%rowtype;
  v_seen text[] := array[]::text[];
  v_orders jsonb;
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if v_session_id is null then
    raise exception 'sessionId is required.';
  end if;
  if v_mode not in ('SET', 'ADD') then
    raise exception 'Food order save mode must be SET or ADD.';
  end if;
  if jsonb_typeof(v_items) <> 'array' then
    raise exception 'items must be a JSON array.';
  end if;

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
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
      raise exception 'Each food line must be an object.';
    end if;

    v_food_id := lower(btrim(coalesce(v_elem->>'foodItemId', v_elem->>'itemId', '')));
    if v_food_id = '' then
      raise exception 'foodItemId is required for each food item.';
    end if;

    if v_food_id = any(v_seen) then
      raise exception 'Duplicate foodItemId % in food order submission.', v_food_id;
    end if;
    v_seen := array_append(v_seen, v_food_id);

    select * into v_food from public.pos_food_items where id = v_food_id and is_active = true;
    if not found then
      raise exception 'Food item "%" is invalid or inactive.', v_food_id;
    end if;

    v_qty_text := btrim(coalesce(v_elem->>'quantity', ''));
    if v_qty_text !~ '^[0-9]+$' or length(v_qty_text) > 4 then
      raise exception 'Quantity for % must be a whole positive integer.', v_food.display_name;
    end if;
    v_qty := v_qty_text::integer;
    if v_qty < 1 or v_qty > 999 then
      raise exception 'Quantity for % must be between 1 and 999.', v_food.display_name;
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
-- 10. Atomic Session Bill Finalization & Session Closure RPC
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
  v_existing jsonb;
  v_session_id text := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  v_expected_ver bigint := null;
  v_gameplay_raw jsonb := p_payload->'gameplayAmountInr';
  v_gameplay_text text;
  v_gameplay_inr integer;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_now timestamptz := now();
  v_close_boundary timestamptz;
  v_effective_end timestamptz;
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
  v_result jsonb;
begin
  v_actor := public.rd_session_billing_require_staff();

  if v_session_id is null then
    raise exception 'sessionId is required.';
  end if;

  if p_payload ? 'expectedVersion' and nullif(btrim(coalesce(p_payload->>'expectedVersion', '')), '') is not null then
    v_expected_ver := (p_payload->>'expectedVersion')::bigint;
  end if;

  if v_gameplay_raw is null or jsonb_typeof(v_gameplay_raw) = 'null' then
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

  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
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
    raise exception 'Session % is already % and cannot be finalized again.', v_session.id, v_session.status;
  end if;

  if exists (select 1 from public.session_bills sb where sb.session_id = v_session.id) then
    raise exception 'A final bill already exists for session %.', v_session.id;
  end if;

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

  -- Close any active pause interval consistently with existing end_session lifecycle
  v_total_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));
  if v_session.is_paused and v_session.current_pause_start is not null then
    v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    update public.session_pause_intervals
    set resumed_at = v_now,
        duration_seconds = v_pause_seconds
    where session_id = v_session.id
      and resumed_at is null;
    v_total_pause_seconds := v_total_pause_seconds + v_pause_seconds;
  end if;

  -- Clamp final_end_time to 11:30 PM IST closing boundary if reached
  v_close_boundary := (((((coalesce(v_session.actual_start_time, v_session.start_time)) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata');
  v_effective_end := least(v_now, v_close_boundary);
  v_actual_played_seconds := greatest(
    0,
    floor(extract(epoch from (v_effective_end - coalesce(v_session.actual_start_time, v_session.start_time))))::integer - v_total_pause_seconds
  );
  v_duration_display := public.rd_session_format_duration_display(v_actual_played_seconds);

  -- Check if booking food is claimed on this bill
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

  -- Close the session atomically within the exact same transaction
  update public.sessions
  set total_pause_seconds = v_total_pause_seconds,
      status = 'completed',
      is_paused = false,
      current_pause_start = null,
      final_end_time = v_effective_end,
      completed_at = v_now,
      version = version + 1
  where id = v_session.id;

  if v_session.booking_id is not null then
    update public.bookings
    set status = 'COMPLETED',
        version = version + 1
    where id = v_session.booking_id;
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
    'SESSION_ENDED',
    v_result,
    v_actor
  );

  return v_result;
end;
$$;

-- ==============================================================================
-- 11. Print Job & Status Recording RPC + Queries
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
  v_bill_id uuid := (p_payload->>'billId')::uuid;
  v_job_type text := upper(btrim(coalesce(p_payload->>'jobType', '')));
  v_idemp_key text := nullif(btrim(coalesce(p_payload->>'idempotencyKey', '')), '');
  v_status text := upper(btrim(coalesce(p_payload->>'status', '')));
  v_conn_type text := nullif(btrim(coalesce(p_payload->>'printerConnectionType', '')), '');
  v_device_name text := nullif(btrim(coalesce(p_payload->>'printerDeviceName', '')), '');
  v_error_msg text := nullif(btrim(coalesce(p_payload->>'errorMessage', '')), '');
  v_printed_at_ist text := nullif(btrim(coalesce(p_payload->>'printedAtIst', '')), '');
  v_existing_job public.session_bill_print_jobs%rowtype;
  v_job_id uuid;
  v_bill public.session_bills%rowtype;
begin
  v_actor := public.rd_session_billing_require_staff();

  if v_bill_id is null then
    raise exception 'billId is required.';
  end if;
  if v_job_type not in ('AUTO_CLOSE', 'MANUAL_PRINT', 'MANUAL_REPRINT') then
    raise exception 'Invalid print jobType "%".', v_job_type;
  end if;
  if v_status not in ('PRINTED', 'NOT_PRINTED', 'PRINT_FAILED') then
    raise exception 'Invalid print status "%".', v_status;
  end if;
  if v_idemp_key is null then
    v_idemp_key := v_job_type || ':' || v_bill_id::text || ':' || replace(gen_random_uuid()::text, '-', '');
  end if;

  select * into v_bill from public.session_bills where id = v_bill_id for update;
  if not found then
    raise exception 'Session bill % not found.', v_bill_id;
  end if;

  -- Check idempotency key or duplicate AUTO_CLOSE execution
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

create or replace function public.rd_get_session_bill(p_session_id text)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_bill_id uuid;
begin
  perform public.rd_session_billing_require_staff();
  select sb.id into v_bill_id
  from public.session_bills sb
  where sb.session_id = p_session_id;
  if not found then
    return null;
  end if;
  return public.rd_session_bill_json(v_bill_id);
end;
$$;

create or replace function public.rd_list_session_bills(p_session_ids text[])
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
begin
  perform public.rd_session_billing_require_staff();
  if p_session_ids is null or cardinality(p_session_ids) = 0 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(public.rd_session_bill_json(sb.id) order by sb.created_at desc)
    from public.session_bills sb
    where sb.session_id = any(p_session_ids)
  ), '[]'::jsonb);
end;
$$;

-- ==============================================================================
-- 12. Update rd_session_json(text) to Embed version, foodOrders, & sessionBill
-- Preserves every existing key and 4-mode lifecycle contract identically.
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
    'createdAt', s.created_at,
    'updatedAt', s.updated_at
  )
  from public.sessions s
  join public.stations st on st.id = s.station_id
  where s.id = p_session_id
    and (auth.role() = 'service_role' or public.is_rd_firebase_staff());
$$;

-- ==============================================================================
-- 13. Function Execution Grants (Least-Privilege Advisor Compliant)
-- ==============================================================================

revoke all on function public.rd_guard_session_bill_mutation() from public, anon, authenticated;
revoke all on function public.rd_guard_session_bill_item_mutation() from public, anon, authenticated;

revoke all on function public.rd_session_billing_require_staff() from public, anon, authenticated;
grant execute on function public.rd_session_billing_require_staff() to service_role;

revoke all on function public.rd_session_format_duration_display(integer) from public, anon, authenticated;
grant execute on function public.rd_session_format_duration_display(integer) to service_role;

revoke all on function public.rd_session_next_bill_number() from public, anon, authenticated;
grant execute on function public.rd_session_next_bill_number() to service_role;

revoke all on function public.rd_session_bill_json(uuid) from public, anon, authenticated;
grant execute on function public.rd_session_bill_json(uuid) to service_role;

revoke all on function public.rd_session_consolidate_food_internal(text, boolean) from public, anon, authenticated;
grant execute on function public.rd_session_consolidate_food_internal(text, boolean) to service_role;

revoke all on function public.rd_get_session_food_menu() from public, anon;
grant execute on function public.rd_get_session_food_menu() to authenticated, service_role;

revoke all on function public.rd_get_session_consolidated_food(text) from public, anon;
grant execute on function public.rd_get_session_consolidated_food(text) to authenticated, service_role;

revoke all on function public.rd_save_session_food_orders(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_save_session_food_orders(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_finalize_session_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_finalize_session_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_record_session_bill_print_result(jsonb) from public, anon;
grant execute on function public.rd_record_session_bill_print_result(jsonb) to authenticated, service_role;

revoke all on function public.rd_get_session_bill(text) from public, anon;
grant execute on function public.rd_get_session_bill(text) to authenticated, service_role;

revoke all on function public.rd_list_session_bills(text[]) from public, anon;
grant execute on function public.rd_list_session_bills(text[]) to authenticated, service_role;

revoke all on function public.rd_session_json(text) from public, anon;
grant execute on function public.rd_session_json(text) to authenticated, service_role;

-- ==============================================================================
-- 14. Supabase Realtime Registration & Schema Reload
-- ==============================================================================

do $$
declare
  rt_tbl text;
begin
  foreach rt_tbl in array array[
    'session_food_orders',
    'session_bills',
    'session_bill_items',
    'session_bill_print_jobs'
  ]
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
