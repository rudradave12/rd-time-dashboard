-- ==============================================================================
-- RD TIME DASHBOARD — Independent POS Billing Food Menu & Food Line Items
-- Phase 1 Local Migration (Additive, Idempotent, Strictly Isolated from Time Modes)
--
-- Features:
--   1. `public.pos_food_items`: 10 approved menu items across Quick Bites, Beverages,
--      Desserts with explicit `price_inr integer null` (NULL until owner-configured).
--   2. `public.pos_bill_food_items`: Rate-snapshotted, immutable-guarded food lines
--      bound exclusively to `pos_bills`.
--   3. Safe relaxation of `pos_bills` check constraints to support setup-only,
--      food-only (0 setup charges), and combined bills while enforcing `total > 0`.
--   4. Updated `rd_pos_*` RPCs with Firebase staff auth (`public.is_rd_firebase_staff()`),
--      server-side NULL-price rejection, atomic payment splits, corrections, deletions,
--      and Financials segregation (food NEVER counted under Setup-wise Revenue).
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. pos_food_items Catalog (Nullable INR Price Until Owner-Configured)
-- ==============================================================================

create table if not exists public.pos_food_items (
  id text primary key,
  code text not null unique,
  display_name text not null,
  category text not null check (category in ('quick_bites', 'beverages', 'desserts')),
  category_label text not null,
  price_inr integer null check (price_inr is null or price_inr > 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists pos_food_items_set_updated_at on public.pos_food_items;
create trigger pos_food_items_set_updated_at
before update on public.pos_food_items
for each row execute function public.set_updated_at();

-- Seed all 10 POS food items with explicit NULL unit prices (never invent rates).
-- Existing configured prices are preserved via COALESCE on conflict.
insert into public.pos_food_items (id, code, display_name, category, category_label, price_inr, sort_order, is_active)
values
  ('maggi',          'MAGGI',          'Maggi',          'quick_bites', 'Quick Bites', null, 1,  true),
  ('chinese_bhel',   'CHINESE-BHEL',   'Chinese Bhel',   'quick_bites', 'Quick Bites', null, 2,  true),
  ('sweet_corn',     'SWEET-CORN',     'Sweet Corn',     'quick_bites', 'Quick Bites', null, 3,  true),
  ('kulhad_pizza',   'KULHAD-PIZZA',   'Kulhad Pizza',   'quick_bites', 'Quick Bites', null, 4,  true),
  ('pasta',          'PASTA',          'Pasta',          'quick_bites', 'Quick Bites', null, 5,  true),
  ('masala_khakhra', 'MASALA-KHAKHRA', 'Masala Khakhra', 'quick_bites', 'Quick Bites', null, 6,  true),
  ('cold_coffee',    'COLD-COFFEE',    'Cold Coffee',    'beverages',   'Beverages',   null, 7,  true),
  ('hot_coffee',     'HOT-COFFEE',     'Hot Coffee',     'beverages',   'Beverages',   null, 8,  true),
  ('milkshakes',     'MILKSHAKES',     'Milkshakes',     'beverages',   'Beverages',   null, 9,  true),
  ('cupcake',        'CUPCAKE',        'Cupcake',        'desserts',    'Desserts',    null, 10, true)
on conflict (id) do update
set code = excluded.code,
    display_name = excluded.display_name,
    category = excluded.category,
    category_label = excluded.category_label,
    price_inr = coalesce(public.pos_food_items.price_inr, excluded.price_inr),
    sort_order = excluded.sort_order,
    is_active = excluded.is_active,
    updated_at = now();

-- ==============================================================================
-- 2. Alter pos_bills for Food Subtotals & Food-Only Bills (Zero Data Loss)
-- ==============================================================================

alter table public.pos_bills
  add column if not exists food_subtotal_inr integer not null default 0 check (food_subtotal_inr >= 0);

do $$
declare
  v_con record;
begin
  -- Replace initial_subtotal_inr > 0 with initial_subtotal_inr >= 0 so food-only bills are valid.
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.pos_bills'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ~ 'initial_subtotal_inr\s*>\s*0'
  loop
    execute format('alter table public.pos_bills drop constraint %I', v_con.conname);
  end loop;

  -- Replace total_amount_inr = initial_subtotal_inr + extension_subtotal_inr
  -- with total_amount_inr = initial_subtotal_inr + extension_subtotal_inr + food_subtotal_inr.
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.pos_bills'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%initial_subtotal_inr + extension_subtotal_inr%'
      and pg_get_constraintdef(oid) not like '%food_subtotal_inr%'
  loop
    execute format('alter table public.pos_bills drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.pos_bills
  drop constraint if exists pos_bills_initial_subtotal_nonneg_check;
alter table public.pos_bills
  add constraint pos_bills_initial_subtotal_nonneg_check
  check (initial_subtotal_inr >= 0);

alter table public.pos_bills
  drop constraint if exists pos_bills_total_amount_sum_check;
alter table public.pos_bills
  add constraint pos_bills_total_amount_sum_check
  check (total_amount_inr = initial_subtotal_inr + extension_subtotal_inr + food_subtotal_inr);

alter table public.pos_bills
  drop constraint if exists pos_bills_has_chargeable_subtotal_check;
alter table public.pos_bills
  add constraint pos_bills_has_chargeable_subtotal_check
  check ((initial_subtotal_inr + extension_subtotal_inr + food_subtotal_inr) > 0);

-- ==============================================================================
-- 3. pos_bill_food_items — Immutable Rate-Snapshotted Food Lines
-- ==============================================================================

create table if not exists public.pos_bill_food_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.pos_bills(id) on update restrict on delete restrict,
  food_item_id text not null references public.pos_food_items(id) on update restrict on delete restrict,
  food_name_snapshot text not null,
  category_snapshot text not null check (category_snapshot in ('quick_bites', 'beverages', 'desserts')),
  category_label_snapshot text not null,
  unit_price_snapshot_inr integer not null check (unit_price_snapshot_inr > 0),
  quantity integer not null check (quantity >= 1 and quantity <= 100),
  line_total_inr integer not null check (line_total_inr = unit_price_snapshot_inr * quantity),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (bill_id, food_item_id)
);

create index if not exists pos_bill_food_items_bill_id_idx
  on public.pos_bill_food_items(bill_id, sort_order);

create index if not exists pos_bill_food_items_food_item_idx
  on public.pos_bill_food_items(food_item_id, created_at desc);

create or replace function public.rd_pos_guard_bill_food_item_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_food_items rows cannot be updated directly; use rd_pos_correct_bill().';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_correction_update', true) is distinct from 'on'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Direct DELETE on pos_bill_food_items is forbidden; use rd_pos_* RPCs.';
  end if;

  return old;
end;
$$;

drop trigger if exists pos_bill_food_items_guard on public.pos_bill_food_items;
create trigger pos_bill_food_items_guard
before update or delete on public.pos_bill_food_items
for each row execute function public.rd_pos_guard_bill_food_item_mutation();

-- ==============================================================================
-- 4. RLS & Table Privileges (Firebase Staff Only, Zero Anon Access)
-- ==============================================================================

alter table public.pos_food_items enable row level security;
alter table public.pos_bill_food_items enable row level security;

revoke all on table public.pos_food_items from anon, authenticated, public;
grant select on table public.pos_food_items to authenticated;
grant all on table public.pos_food_items to service_role;

revoke all on table public.pos_bill_food_items from anon, authenticated, public;
grant select on table public.pos_bill_food_items to authenticated;
grant all on table public.pos_bill_food_items to service_role;

drop policy if exists pos_food_items_staff_select on public.pos_food_items;
create policy pos_food_items_staff_select
on public.pos_food_items
for select
to authenticated
using (public.is_rd_firebase_staff());

drop policy if exists pos_bill_food_items_staff_select on public.pos_bill_food_items;
create policy pos_bill_food_items_staff_select
on public.pos_bill_food_items
for select
to authenticated
using (public.is_rd_firebase_staff());

-- ==============================================================================
-- 5. Authoritative Server-Side Food Validation & Updated POS RPCs
-- ==============================================================================

create or replace function public.rd_pos_calculate_validated_food_lines(p_food_lines jsonb)
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
declare
  v_line jsonb;
  v_idx integer := 0;
  v_food_id text;
  v_seen_foods text[] := array[]::text[];
  v_food public.pos_food_items%rowtype;
  v_qty integer;
  v_line_total integer;
  v_food_subtotal integer := 0;
  v_resolved_lines jsonb := '[]'::jsonb;
begin
  if p_food_lines is null or jsonb_typeof(p_food_lines) = 'null' then
    return jsonb_build_object(
      'foodSubtotalInr', 0,
      'foodLines', '[]'::jsonb
    );
  end if;

  if jsonb_typeof(p_food_lines) <> 'array' then
    raise exception 'foodLines must be a JSON array.';
  end if;

  if jsonb_array_length(p_food_lines) = 0 then
    return jsonb_build_object(
      'foodSubtotalInr', 0,
      'foodLines', '[]'::jsonb
    );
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
        'categorySnapshot', v_food.category,
        'categoryLabelSnapshot', v_food.category_label,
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
stable security definer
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
          'categorySnapshot', f.category_snapshot,
          'categoryLabelSnapshot', f.category_label_snapshot,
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
          'category', grp.category_snapshot,
          'categoryLabel', grp.category_label_snapshot,
          'itemCount', grp.item_count,
          'totalQuantity', grp.total_quantity,
          'subtotalInr', grp.subtotal_inr
        )
        order by grp.cat_rank asc
      )
      from (
        select
          f.category_snapshot,
          min(f.category_label_snapshot) as category_label_snapshot,
          count(*)::integer as item_count,
          sum(f.quantity)::integer as total_quantity,
          sum(f.line_total_inr)::integer as subtotal_inr,
          case f.category_snapshot
            when 'quick_bites' then 1
            when 'beverages' then 2
            else 3
          end as cat_rank
        from public.pos_bill_food_items f
        where f.bill_id = b.id
        group by f.category_snapshot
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

create or replace function public.rd_pos_get_pricing_rules()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $$
begin
  perform public.rd_pos_require_staff();

  return jsonb_build_object(
    'pricingVersion', '2026-pos-v1',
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
        )
        order by s.sort_order asc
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
        )
        order by s.sort_order asc, r.player_count asc
      )
      from public.pos_pricing_rules r
      join public.pos_setups s on s.id = r.setup_id
      where r.is_active = true
        and s.is_active = true
    ), '[]'::jsonb),
    'foodItems', coalesce((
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
    ), '[]'::jsonb)
  );
end;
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
      'manualCashAmountInr', p_payload->'manualCashAmountInr',
      'cashAmountInr', p_payload->'cashAmountInr',
      'upiAmountInr', p_payload->'upiAmountInr',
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
    v_now, '2026-pos-v1', v_mutation_id, 1,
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
      v_bill_id,
      v_line->>'setupId',
      v_line->>'setupCodeSnapshot',
      v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint,
      (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer,
      (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer,
      (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer,
      (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer,
      (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill_id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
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
      v_bill.id,
      v_line->>'setupId',
      v_line->>'setupCodeSnapshot',
      v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
      v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint,
      (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer,
      (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer,
      (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer,
      (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer,
      (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      (v_line->>'sortOrder')::integer,
      v_now
    );
  end loop;

  for v_line in select value from jsonb_array_elements(v_food_pricing->'foodLines')
  loop
    insert into public.pos_bill_food_items (
      bill_id, food_item_id, food_name_snapshot,
      category_snapshot, category_label_snapshot,
      unit_price_snapshot_inr, quantity, line_total_inr,
      sort_order, created_at
    ) values (
      v_bill.id,
      v_line->>'foodItemId',
      v_line->>'foodNameSnapshot',
      v_line->>'categorySnapshot',
      v_line->>'categoryLabelSnapshot',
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

create or replace function public.rd_pos_delete_bill(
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
    'posdel_' || replace(gen_random_uuid()::text, '-', '')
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
  v_audit_id uuid := gen_random_uuid();
  v_audit_json jsonb;
  v_result jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Deletion payload must be a JSON object.';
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
      raise exception 'Duplicate mutation ID (%) cannot be reused with a different deletion payload.',
        v_mutation_id using errcode = '23505';
    end if;
    return v_existing;
  end if;

  v_bill_id_raw := nullif(trim(p_payload->>'billId'), '');
  if v_bill_id_raw is null then
    raise exception 'billId is required to permanently delete a POS bill.';
  end if;

  begin
    v_bill_uuid := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw;
  end;

  v_reason := trim(coalesce(p_payload->>'deletionReason', ''));
  if length(v_reason) < 2 then
    raise exception 'A deletion reason (at least 2 characters) is required for accountability.';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_uuid
  for update;

  if not found then
    raise exception 'POS bill % not found or already deleted.', v_bill_id_raw;
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null' then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'Concurrency conflict: bill % was modified before deletion (expected v%, actual v%). Refresh and confirm.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  insert into public.pos_bill_deletion_audit (
    id, bill_number, business_date, deleted_total_inr,
    cash_amount_inr, upi_amount_inr, deletion_reason,
    deleted_by, deleted_at
  ) values (
    v_audit_id, v_bill.bill_number, v_bill.business_date, v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr, v_bill.upi_paid_total_inr, v_reason,
    v_actor, v_now
  );

  perform set_config('rd_pos.allow_permanent_delete', 'on', true);

  delete from public.pos_bill_payments where bill_id = v_bill.id;
  delete from public.pos_bill_correction_audit where bill_id = v_bill.id;
  delete from public.pos_bill_items where bill_id = v_bill.id;
  delete from public.pos_bill_food_items where bill_id = v_bill.id;
  delete from public.pos_bills where id = v_bill.id;

  delete from public.pos_mutation_receipts where entity_id = v_bill.id;

  perform set_config('rd_pos.allow_permanent_delete', 'off', true);

  v_audit_json := jsonb_build_object(
    'id', v_audit_id::text,
    'billNumber', v_bill.bill_number,
    'businessDate', v_bill.business_date::text,
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'deletionReason', v_reason,
    'deletedBy', v_actor,
    'deletedAtIso', v_now
  );

  v_result := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deletionAudit', v_audit_json
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_delete_bill', null, v_payload_hash, v_result, v_actor, p_client_timestamp
  );

  return v_result;
end;
$$;

create or replace function public.rd_pos_list_bills(p_filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable security definer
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
              or lower(f.category_snapshot) like ('%' || v_setup_query || '%')
              or lower(f.category_label_snapshot) like ('%' || v_setup_query || '%')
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
            and lower(f.food_name_snapshot) like ('%' || v_query || '%')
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
stable security definer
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

  -- Setup-wise Revenue: ONLY the 16 gaming setups (never includes food revenue)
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

  -- Food-wise Revenue: ONLY POS food items
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'foodItemId', f.id,
      'foodName', f.display_name,
      'category', f.category,
      'categoryLabel', f.category_label,
      'billCount', coalesce(agg.bill_count, 0),
      'totalQuantity', coalesce(agg.total_quantity, 0),
      'totalRevenueInr', coalesce(agg.total_revenue_inr, 0)
    )
    order by f.sort_order asc
  ), '[]'::jsonb)
  into v_food_revenue
  from public.pos_food_items f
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
  where f.is_active = true;

  -- Category-wise Revenue: 6 setup categories + 3 food categories (sums to totalBilledSalesInr)
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'category', grp.category,
      'categoryLabel', grp.category_label,
      'billCount', grp.bill_count,
      'totalRevenueInr', grp.total_revenue_inr
    )
    order by grp.cat_rank asc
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
      f.category,
      min(f.category_label) as category_label,
      count(distinct agg.bill_id)::integer as bill_count,
      coalesce(sum(agg.line_total_inr), 0)::integer as total_revenue_inr,
      100 + min(f.sort_order) as cat_rank
    from public.pos_food_items f
    left join (
      select fi.food_item_id, fi.bill_id, fi.line_total_inr
      from public.pos_bill_food_items fi
      join public.pos_bills b on b.id = fi.bill_id
      where (v_start_date is null or b.business_date >= v_start_date)
        and (v_end_date is null or b.business_date <= v_end_date)
    ) agg on agg.food_item_id = f.id
    where f.is_active = true
    group by f.category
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
-- 6. Least-Privilege Function Grants (Advisor Compliant)
-- ==============================================================================

revoke all on function public.rd_pos_calculate_validated_food_lines(jsonb) from public, anon, authenticated;
grant execute on function public.rd_pos_calculate_validated_food_lines(jsonb) to service_role;

revoke all on function public.rd_pos_guard_bill_food_item_mutation() from public, anon, authenticated;

revoke all on function public.rd_pos_bill_json(uuid) from public, anon, authenticated;
grant execute on function public.rd_pos_bill_json(uuid) to service_role;

revoke all on function public.rd_pos_get_pricing_rules() from public, anon;
grant execute on function public.rd_pos_get_pricing_rules() to authenticated, service_role;

revoke all on function public.rd_pos_create_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_create_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_correct_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_correct_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_delete_bill(jsonb, text, timestamptz) from public, anon;
grant execute on function public.rd_pos_delete_bill(jsonb, text, timestamptz) to authenticated, service_role;

revoke all on function public.rd_pos_list_bills(jsonb) from public, anon;
grant execute on function public.rd_pos_list_bills(jsonb) to authenticated, service_role;

revoke all on function public.rd_pos_get_financials(jsonb) from public, anon;
grant execute on function public.rd_pos_get_financials(jsonb) to authenticated, service_role;

-- ==============================================================================
-- 7. Realtime Publication Registration & Schema Cache Reload
-- ==============================================================================

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pos_food_items'
  ) then
    execute 'alter publication supabase_realtime add table public.pos_food_items';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pos_bill_food_items'
  ) then
    execute 'alter publication supabase_realtime add table public.pos_bill_food_items';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
