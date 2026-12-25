-- ==============================================================================
-- RD GAME ZONE — Complete Dynamic Gaming Price Management Upgrade
-- Additive, idempotent migration preserving all existing bills & active sessions.
-- Supports:
--   1. Removal of 2-hour (120m) duration options from all TV/Console setups
--      ('32_ps4', '50_ps4', '50_ps5', '65_ps5') while retaining 2h on PCs.
--   2. Dynamic per-tier duration_options JSONB (custom labels, minutes, prices, active flags).
--   3. Full CRUD for player-count pricing tiers & duration options (respecting max_players).
--   4. Valid ₹0 (zero-price) rates across pricing rules, SKUs, POS bills, and payment split.
-- ==============================================================================

begin;

-- ==============================================================================
-- 1. Relax > 0 Rate & Total Constraints to Allow ₹0 Valid Prices + Add duration_options
-- ==============================================================================

alter table public.pos_pricing_rules
  add column if not exists duration_options jsonb not null default '[]'::jsonb;

do $$
declare
  v_con record;
begin
  for v_con in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.pos_pricing_rules'::regclass
      and contype = 'c'
  loop
    if v_con.def ~ 'hourly_rate_inr\s*>\s*0'
      or v_con.def ~ 'extension_rate_inr\s*>\s*0'
      or v_con.conname in (
        'pos_pricing_rules_two_hour_rate_chk',
        'pos_pricing_rules_hourly_nonneg_chk',
        'pos_pricing_rules_extension_nonneg_chk'
      )
    then
      execute format('alter table public.pos_pricing_rules drop constraint if exists %I', v_con.conname);
    end if;
  end loop;
end;
$$;

alter table public.pos_pricing_rules
  add constraint pos_pricing_rules_hourly_nonneg_chk
  check (hourly_rate_inr >= 0 and hourly_rate_inr <= 50000);

alter table public.pos_pricing_rules
  add constraint pos_pricing_rules_extension_nonneg_chk
  check (extension_rate_inr >= 0 and extension_rate_inr <= 50000);

alter table public.pos_pricing_rules
  add constraint pos_pricing_rules_two_hour_rate_chk
  check (two_hour_rate_inr is null or (two_hour_rate_inr >= 0 and two_hour_rate_inr <= 50000));

-- Strip 2-hour rate & backfill duration_options on existing rows safely
update public.pos_pricing_rules r
set
  two_hour_rate_inr = case
    when s.category in ('regular_pc', 'pro_pc')
      then coalesce(r.two_hour_rate_inr, r.hourly_rate_inr * 2)
    else null
  end,
  duration_options = case
    when s.category in ('regular_pc', 'pro_pc') then
      jsonb_build_array(
        jsonb_build_object(
          'id', 'dur-30m',
          'durationMinutes', 30,
          'label', '30 Minutes',
          'priceInr', r.extension_rate_inr,
          'isActive', true,
          'sortOrder', 1
        ),
        jsonb_build_object(
          'id', 'dur-60m',
          'durationMinutes', 60,
          'label', '1 Hour',
          'priceInr', r.hourly_rate_inr,
          'isActive', true,
          'sortOrder', 2
        ),
        jsonb_build_object(
          'id', 'dur-120m',
          'durationMinutes', 120,
          'label', '2 Hours',
          'priceInr', coalesce(r.two_hour_rate_inr, r.hourly_rate_inr * 2),
          'isActive', true,
          'sortOrder', 3
        )
      )
    else
      jsonb_build_array(
        jsonb_build_object(
          'id', 'dur-30m',
          'durationMinutes', 30,
          'label', '30 Minutes',
          'priceInr', r.extension_rate_inr,
          'isActive', true,
          'sortOrder', 1
        ),
        jsonb_build_object(
          'id', 'dur-60m',
          'durationMinutes', 60,
          'label', '1 Hour',
          'priceInr', r.hourly_rate_inr,
          'isActive', true,
          'sortOrder', 2
        )
      )
  end
from public.pos_setups s
where r.setup_id = s.id;

-- Trigger enforcing station hardware capacity + strict TV/console 2-hour block
create or replace function public.rd_pos_validate_pricing_rule()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_setup public.pos_setups%rowtype;
  v_opt jsonb;
  v_mins integer;
begin
  select * into v_setup
  from public.pos_setups s
  where s.id = new.setup_id;

  if not found then
    raise exception 'POS setup % does not exist.', new.setup_id;
  end if;

  if new.player_count < 1 or new.player_count > v_setup.max_players then
    raise exception 'Pricing player_count (%) must be between 1 and max_players (%) for setup %.',
      new.player_count, v_setup.max_players, new.setup_id;
  end if;

  if v_setup.category not in ('regular_pc', 'pro_pc') then
    if new.two_hour_rate_inr is not null then
      raise exception '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.';
    end if;

    if new.duration_options is not null and jsonb_typeof(new.duration_options) = 'array' then
      for v_opt in select value from jsonb_array_elements(new.duration_options)
      loop
        v_mins := coalesce(nullif(trim(v_opt->>'durationMinutes'), '')::integer, 0);
        if v_mins = 120 then
          raise exception '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.';
        end if;
      end loop;
    end if;
  end if;

  return new;
end;
$$;

-- ==============================================================================
-- 2. Allow ₹0 Totals & Custom Durations in pos_bills and pos_bill_items
-- ==============================================================================

do $$
declare
  v_con record;
begin
  for v_con in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.pos_bill_items'::regclass
      and contype = 'c'
  loop
    if v_con.def ~ 'hourly_rate_snapshot_inr\s*>\s*0'
      or v_con.def ~ 'extension_rate_snapshot_inr\s*>\s*0'
      or v_con.conname in (
        'pos_bill_items_line_math_chk',
        'pos_bill_items_hourly_nonneg_chk',
        'pos_bill_items_ext_nonneg_chk'
      )
    then
      execute format('alter table public.pos_bill_items drop constraint if exists %I', v_con.conname);
    end if;
  end loop;

  for v_con in
    select conname, pg_get_constraintdef(oid) as def
    from pg_constraint
    where conrelid = 'public.pos_bills'::regclass
      and contype = 'c'
  loop
    if v_con.def ~ 'total_amount_inr\s*>\s*0'
      or v_con.def ~ 'total_received_inr\s*>\s*0'
      or v_con.conname in (
        'pos_bills_has_chargeable_subtotal_check',
        'pos_bills_total_amount_nonneg_chk',
        'pos_bills_total_received_nonneg_chk'
      )
    then
      execute format('alter table public.pos_bills drop constraint if exists %I', v_con.conname);
    end if;
  end loop;
end;
$$;

alter table public.pos_bill_items
  add constraint pos_bill_items_hourly_nonneg_chk
  check (hourly_rate_snapshot_inr >= 0);

alter table public.pos_bill_items
  add constraint pos_bill_items_ext_nonneg_chk
  check (extension_rate_snapshot_inr >= 0);

alter table public.pos_bill_items
  add constraint pos_bill_items_line_math_chk
  check (
    (
      product_sku is null
      and initial_hours >= 1
      and initial_duration_minutes = initial_hours * 60
      and extension_count >= 0
      and extended_minutes = extension_count * 30
      and total_duration_minutes = initial_duration_minutes + extended_minutes
      and base_amount_inr = hourly_rate_snapshot_inr * initial_hours
      and extension_amount_inr = extension_rate_snapshot_inr * extension_count
      and line_total_inr = base_amount_inr + extension_amount_inr
    )
    or
    (
      product_sku is not null
      and duration_minutes is not null
      and duration_minutes > 0
      and unit_price_snapshot_inr is not null
      and unit_price_snapshot_inr >= 0
      and initial_hours >= 0
      and initial_duration_minutes = duration_minutes
      and extension_count = 0
      and extended_minutes = 0
      and total_duration_minutes = duration_minutes * quantity
      and base_amount_inr = unit_price_snapshot_inr * quantity
      and extension_amount_inr = 0
      and line_total_inr = base_amount_inr
    )
  );

alter table public.pos_bills
  add constraint pos_bills_total_amount_nonneg_chk
  check (total_amount_inr >= 0);

alter table public.pos_bills
  add constraint pos_bills_total_received_nonneg_chk
  check (total_received_inr >= 0);

alter table public.pos_bills
  add constraint pos_bills_has_chargeable_subtotal_check
  check ((initial_subtotal_inr + extension_subtotal_inr + food_subtotal_inr) >= 0);

-- Update payment mode check to permit ₹0 bill totals cleanly
create or replace function public.rd_pos_compute_payment_mode(
  p_cash integer,
  p_upi integer,
  p_total integer
)
returns text
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_total is null or p_total < 0 then
    raise exception 'Bill total must be a non-negative integer INR amount.';
  end if;
  if p_cash < 0 or p_upi < 0 then
    raise exception 'Cash and UPI amounts cannot be negative.';
  end if;
  if (p_cash + p_upi) <> p_total then
    raise exception 'Cash (Rs %) + UPI (Rs %) must strictly equal bill total (Rs %).',
      p_cash, p_upi, p_total;
  end if;

  if p_cash > 0 and p_upi > 0 then
    return 'PARTIAL_CASH_UPI';
  elsif p_cash > 0 then
    return 'FULL_CASH';
  else
    return 'FULL_UPI';
  end if;
end;
$$;

-- ==============================================================================
-- 3. Duration Normalization & Pricing RPCs (Dynamic Tiers, Durations & ₹0)
-- ==============================================================================

create or replace function public.rd_pos_normalize_duration_options(
  p_category text,
  p_options jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_opt jsonb;
  v_mins integer;
  v_price integer;
  v_label text;
  v_id text;
  v_is_active boolean;
  v_seen integer[] := array[]::integer[];
  v_allow_2h boolean := (lower(trim(coalesce(p_category, ''))) in ('regular_pc', 'pro_pc'));
  v_items jsonb := '[]'::jsonb;
  v_idx integer := 0;
begin
  if p_options is null or jsonb_typeof(p_options) <> 'array' then
    raise exception 'durationOptions must be a JSON array.' using errcode = '22023';
  end if;

  for v_opt in
    select value
    from jsonb_array_elements(p_options)
    order by public.rd_pos_parse_json_int(value->'durationMinutes', 'durationMinutes') asc
  loop
    v_mins := public.rd_pos_parse_json_int(v_opt->'durationMinutes', 'durationMinutes');
    if v_mins < 1 or v_mins > 1440 then
      raise exception 'Duration minutes (%) must be between 1 and 1440.', v_mins using errcode = '22023';
    end if;
    if not v_allow_2h and v_mins = 120 then
      raise exception '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.'
        using errcode = '22023';
    end if;
    if v_mins = any(v_seen) then
      raise exception 'Duplicate duration (% minutes) inside the same player tier.', v_mins
        using errcode = '22023';
    end if;
    v_seen := array_append(v_seen, v_mins);

    v_price := public.rd_pos_parse_json_int(v_opt->'priceInr', 'priceInr');
    if v_price < 0 or v_price > 50000 then
      raise exception 'Duration price (Rs %) must be between 0 and 50000.', v_price using errcode = '22023';
    end if;

    v_label := nullif(trim(coalesce(v_opt->>'label', '')), '');
    if v_label is null then
      if v_mins = 30 then v_label := '30 Minutes';
      elsif v_mins = 60 then v_label := '1 Hour';
      elsif v_mins = 120 then v_label := '2 Hours';
      elsif v_mins % 60 = 0 then v_label := (v_mins / 60)::text || ' Hours';
      else v_label := v_mins::text || ' Minutes';
      end if;
    end if;

    v_id := coalesce(nullif(trim(coalesce(v_opt->>'id', '')), ''), 'dur-' || v_mins::text || 'm');
    v_is_active := case
      when v_opt ? 'isActive' and jsonb_typeof(v_opt->'isActive') = 'boolean'
        then (v_opt->>'isActive')::boolean
      else true
    end;
    v_idx := v_idx + 1;

    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'id', v_id,
        'durationMinutes', v_mins,
        'label', v_label,
        'priceInr', v_price,
        'isActive', v_is_active,
        'sortOrder', v_idx
      )
    );
  end loop;

  return v_items;
end;
$$;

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
    'pricingVersion', '2026-pos-food-catalog-v5:' || v_food_version,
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
        jsonb_strip_nulls(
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
            'twoHourRateInr', case
              when s.category in ('regular_pc', 'pro_pc')
                then coalesce(r.two_hour_rate_inr, r.hourly_rate_inr * 2)
              else null
            end,
            'durationOptions', coalesce(r.duration_options, '[]'::jsonb),
            'isActive', r.is_active
          )
        ) order by s.sort_order asc, r.player_count asc
      )
      from public.pos_pricing_rules r
      join public.pos_setups s on s.id = r.setup_id
      where s.is_active = true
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

drop function if exists public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean);

create or replace function public.rd_pos_update_pricing_rule(
  p_category text,
  p_player_count integer,
  p_hourly_rate_inr integer,
  p_extension_rate_inr integer,
  p_two_hour_rate_inr integer default null,
  p_setup_id text default null,
  p_is_active boolean default null,
  p_duration_options jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text;
  v_category text;
  v_setup_id text;
  v_allow_2h boolean;
  v_two_hour integer;
  v_duration_options jsonb;
  v_opt jsonb;
  v_eff_hourly integer;
  v_eff_ext integer;
  v_eff_2h integer;
  v_updated_count integer := 0;
begin
  v_actor := public.rd_pos_require_firebase_staff();
  v_category := lower(trim(coalesce(p_category, '')));
  v_setup_id := nullif(trim(coalesce(p_setup_id, '')), '');

  if v_category not in ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') then
    raise exception 'Invalid gaming setup category: %', p_category
      using errcode = '22023';
  end if;

  if p_player_count is null or p_player_count < 1 or p_player_count > 4 then
    raise exception 'Player count must be between 1 and 4.'
      using errcode = '22023';
  end if;

  if p_hourly_rate_inr is null or p_hourly_rate_inr < 0 or p_hourly_rate_inr > 50000 then
    raise exception 'Hourly rate must be a whole INR amount between 0 and 50000.'
      using errcode = '22023';
  end if;

  if p_extension_rate_inr is null or p_extension_rate_inr < 0 or p_extension_rate_inr > 50000 then
    raise exception '30-minute rate must be a whole INR amount between 0 and 50000.'
      using errcode = '22023';
  end if;

  v_allow_2h := v_category in ('regular_pc', 'pro_pc');
  if not v_allow_2h and p_two_hour_rate_inr is not null then
    raise exception '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.'
      using errcode = '22023';
  end if;

  v_two_hour := case
    when v_allow_2h then coalesce(p_two_hour_rate_inr, p_hourly_rate_inr * 2)
    else null
  end;

  if v_two_hour is not null and (v_two_hour < 0 or v_two_hour > 50000) then
    raise exception '2-hour rate must be between 0 and 50000.'
      using errcode = '22023';
  end if;

  if v_setup_id is not null then
    if not exists (
      select 1
      from public.pos_setups s
      where s.id = v_setup_id
        and s.category = v_category
        and s.is_active = true
    ) then
      raise exception 'Setup % does not belong to category %.', v_setup_id, v_category
        using errcode = '22023';
    end if;
  end if;

  if p_duration_options is not null then
    v_duration_options := public.rd_pos_normalize_duration_options(v_category, p_duration_options);
    v_eff_hourly := p_hourly_rate_inr;
    v_eff_ext := p_extension_rate_inr;
    v_eff_2h := v_two_hour;

    for v_opt in select value from jsonb_array_elements(v_duration_options)
    loop
      if (v_opt->>'durationMinutes')::integer = 30 then
        v_eff_ext := (v_opt->>'priceInr')::integer;
      elsif (v_opt->>'durationMinutes')::integer = 60 then
        v_eff_hourly := (v_opt->>'priceInr')::integer;
      elsif v_allow_2h and (v_opt->>'durationMinutes')::integer = 120 then
        v_eff_2h := (v_opt->>'priceInr')::integer;
      end if;
    end loop;

    update public.pos_pricing_rules r
    set
      hourly_rate_inr = v_eff_hourly,
      extension_rate_inr = v_eff_ext,
      two_hour_rate_inr = v_eff_2h,
      duration_options = v_duration_options,
      is_active = coalesce(p_is_active, r.is_active),
      updated_at = now()
    from public.pos_setups s
    where r.setup_id = s.id
      and s.category = v_category
      and r.player_count = p_player_count
      and s.is_active = true
      and (v_setup_id is null or r.setup_id = v_setup_id);
  else
    update public.pos_pricing_rules r
    set
      hourly_rate_inr = p_hourly_rate_inr,
      extension_rate_inr = p_extension_rate_inr,
      two_hour_rate_inr = v_two_hour,
      duration_options = case
        when v_allow_2h then
          jsonb_build_array(
            jsonb_build_object('id', 'dur-30m', 'durationMinutes', 30, 'label', '30 Minutes', 'priceInr', p_extension_rate_inr, 'isActive', true, 'sortOrder', 1),
            jsonb_build_object('id', 'dur-60m', 'durationMinutes', 60, 'label', '1 Hour', 'priceInr', p_hourly_rate_inr, 'isActive', true, 'sortOrder', 2),
            jsonb_build_object('id', 'dur-120m', 'durationMinutes', 120, 'label', '2 Hours', 'priceInr', v_two_hour, 'isActive', true, 'sortOrder', 3)
          )
        else
          jsonb_build_array(
            jsonb_build_object('id', 'dur-30m', 'durationMinutes', 30, 'label', '30 Minutes', 'priceInr', p_extension_rate_inr, 'isActive', true, 'sortOrder', 1),
            jsonb_build_object('id', 'dur-60m', 'durationMinutes', 60, 'label', '1 Hour', 'priceInr', p_hourly_rate_inr, 'isActive', true, 'sortOrder', 2)
          )
      end,
      is_active = coalesce(p_is_active, r.is_active),
      updated_at = now()
    from public.pos_setups s
    where r.setup_id = s.id
      and s.category = v_category
      and r.player_count = p_player_count
      and s.is_active = true
      and (v_setup_id is null or r.setup_id = v_setup_id);
  end if;

  get diagnostics v_updated_count = row_count;

  if v_updated_count = 0 then
    raise exception 'No pricing rules found for % (% players).',
      coalesce(v_setup_id, v_category), p_player_count
      using errcode = 'P0002';
  end if;

  return public.rd_pos_get_pricing_rules();
end;
$$;

revoke all on function public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb) from public;
grant execute on function public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb) to authenticated, service_role;

create or replace function public.rd_pos_upsert_pricing_tier(
  p_category text,
  p_setup_id text default null,
  p_previous_player_count integer default null,
  p_player_count integer default 1,
  p_duration_options jsonb default '[]'::jsonb,
  p_is_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_category text := lower(trim(coalesce(p_category, '')));
  v_setup_id text := nullif(trim(coalesce(p_setup_id, '')), '');
  v_allow_2h boolean := v_category in ('regular_pc', 'pro_pc');
  v_durations jsonb;
  v_opt jsonb;
  v_hourly integer := 0;
  v_ext integer := 0;
  v_2h integer := null;
  v_setup public.pos_setups%rowtype;
  v_rule_id text;
begin
  perform public.rd_pos_require_firebase_staff();

  if v_category not in ('32_ps4', '50_ps4', '50_ps5', '65_ps5', 'pro_pc', 'regular_pc') then
    raise exception 'Invalid gaming setup category: %', p_category using errcode = '22023';
  end if;

  v_durations := public.rd_pos_normalize_duration_options(v_category, coalesce(p_duration_options, '[]'::jsonb));

  for v_opt in select value from jsonb_array_elements(v_durations)
  loop
    if (v_opt->>'durationMinutes')::integer = 30 then
      v_ext := (v_opt->>'priceInr')::integer;
    elsif (v_opt->>'durationMinutes')::integer = 60 then
      v_hourly := (v_opt->>'priceInr')::integer;
    elsif v_allow_2h and (v_opt->>'durationMinutes')::integer = 120 then
      v_2h := (v_opt->>'priceInr')::integer;
    end if;
  end loop;

  for v_setup in
    select *
    from public.pos_setups s
    where s.category = v_category
      and s.is_active = true
      and (v_setup_id is null or s.id = v_setup_id)
  loop
    if p_player_count < 1 or p_player_count > v_setup.max_players then
      raise exception 'Player count % exceeds max capacity (%) for %.',
        p_player_count, v_setup.max_players, v_setup.display_name
        using errcode = '22023';
    end if;

    if p_previous_player_count is not null and p_previous_player_count <> p_player_count then
      delete from public.pos_pricing_rules r
      where r.setup_id = v_setup.id
        and r.player_count = p_previous_player_count;
    end if;

    v_rule_id := 'pos-rule-' || v_setup.id || '-' || p_player_count::text || 'p';

    insert into public.pos_pricing_rules (
      id, setup_id, player_count, hourly_rate_inr, extension_rate_inr,
      two_hour_rate_inr, duration_options, is_active, updated_at
    ) values (
      v_rule_id, v_setup.id, p_player_count, v_hourly, v_ext,
      case when v_allow_2h then v_2h else null end,
      v_durations, coalesce(p_is_active, true), now()
    )
    on conflict (setup_id, player_count) do update set
      hourly_rate_inr = excluded.hourly_rate_inr,
      extension_rate_inr = excluded.extension_rate_inr,
      two_hour_rate_inr = excluded.two_hour_rate_inr,
      duration_options = excluded.duration_options,
      is_active = excluded.is_active,
      updated_at = now();
  end loop;

  return public.rd_pos_get_pricing_rules();
end;
$$;

revoke all on function public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean) from public;
grant execute on function public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean) to authenticated, service_role;

create or replace function public.rd_pos_delete_pricing_tier(
  p_category text,
  p_setup_id text default null,
  p_player_count integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_category text := lower(trim(coalesce(p_category, '')));
  v_setup_id text := nullif(trim(coalesce(p_setup_id, '')), '');
begin
  perform public.rd_pos_require_firebase_staff();

  delete from public.pos_pricing_rules r
  using public.pos_setups s
  where r.setup_id = s.id
    and s.category = v_category
    and r.player_count = p_player_count
    and (v_setup_id is null or r.setup_id = v_setup_id);

  return public.rd_pos_get_pricing_rules();
end;
$$;

revoke all on function public.rd_pos_delete_pricing_tier(text, text, integer) from public;
grant execute on function public.rd_pos_delete_pricing_tier(text, text, integer) to authenticated, service_role;

-- ==============================================================================
-- 4. Updated Gaming Line Validator (Dynamic duration_options, ₹0, TV 2h Guard)
-- ==============================================================================

create or replace function public.rd_pos_calculate_validated_lines(p_lines jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_line jsonb;
  v_idx integer := 0;
  v_setup_id text;
  v_category text;
  v_product_sku text;
  v_dedupe_key text;
  v_seen_keys text[] := array[]::text[];
  v_setup public.pos_setups%rowtype;
  v_rule public.pos_pricing_rules%rowtype;
  v_player_count integer;
  v_initial_hours integer;
  v_ext_count integer;
  v_duration_minutes integer;
  v_quantity integer;
  v_unit_price integer;
  v_matched_opt jsonb;
  v_init_mins integer;
  v_ext_mins integer;
  v_tot_mins integer;
  v_base_amt integer;
  v_ext_amt integer;
  v_line_total integer;
  v_is_sku boolean := false;
  v_initial_subtotal integer := 0;
  v_extension_subtotal integer := 0;
  v_bill_total integer := 0;
  v_resolved_lines jsonb := '[]'::jsonb;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one POS setup line item is required.';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_idx := v_idx + 1;
    v_setup_id := nullif(trim(v_line->>'setupId'), '');
    v_category := nullif(trim(v_line->>'category'), '');
    v_product_sku := nullif(trim(v_line->>'productSku'), '');

    if v_setup_id is not null then
      select * into v_setup
      from public.pos_setups s
      where s.id = v_setup_id and s.is_active = true;
    elsif v_category is not null then
      select * into v_setup
      from public.pos_setups s
      where s.category = v_category and s.is_active = true
      order by s.sort_order asc, s.setup_code asc
      limit 1;
    else
      raise exception 'Each gaming line item requires setupId or category.';
    end if;

    if not found then
      raise exception 'Invalid or inactive POS setup "%".', coalesce(v_setup_id, v_category);
    end if;

    v_player_count := public.rd_pos_parse_json_int(v_line->'playerCount', 'playerCount');
    if v_player_count < 1 or v_player_count > v_setup.max_players then
      raise exception 'Player count % is out of bounds (1..%) for %.',
        v_player_count, v_setup.max_players, v_setup.category_label;
    end if;

    select * into v_rule
    from public.pos_pricing_rules r
    where r.setup_id = v_setup.id
      and r.player_count = v_player_count
      and r.is_active = true;

    if not found then
      raise exception 'No active pricing rule for % (%s) with % player(s).',
        v_setup.category_label, v_setup.id, v_player_count;
    end if;

    v_is_sku := (v_product_sku is not null)
      or (v_line ? 'durationMinutes' and jsonb_typeof(v_line->'durationMinutes') <> 'null')
      or (v_line ? 'quantity' and jsonb_typeof(v_line->'quantity') <> 'null');

    if v_is_sku then
      if v_line ? 'durationMinutes' and jsonb_typeof(v_line->'durationMinutes') <> 'null' then
        v_duration_minutes := public.rd_pos_parse_json_int(v_line->'durationMinutes', 'durationMinutes');
      else
        v_initial_hours := public.rd_pos_parse_json_int(v_line->'initialHours', 'initialHours');
        v_duration_minutes := v_initial_hours * 60;
      end if;

      if v_duration_minutes < 1 or v_duration_minutes > 1440 then
        raise exception 'Invalid gaming product duration (% minutes) for %.',
          v_duration_minutes, v_setup.category_label;
      end if;

      if v_duration_minutes = 120 and v_setup.category not in ('regular_pc', 'pro_pc') then
        raise exception '2-hour (120-minute) pricing is permitted only for Regular PC and Pro PC setups.';
      end if;

      if v_line ? 'quantity' and jsonb_typeof(v_line->'quantity') <> 'null' then
        v_quantity := public.rd_pos_parse_json_int(v_line->'quantity', 'quantity');
      else
        v_quantity := 1;
      end if;

      if v_quantity < 1 or v_quantity > 100 then
        raise exception 'Gaming product quantity (%) must be between 1 and 100.', v_quantity;
      end if;

      v_product_sku := coalesce(
        v_product_sku,
        case
          when v_setup.category in ('50_ps4', '50_ps5', '65_ps5')
            then v_setup.category || '::' || lower(v_setup.id) || '::' || v_player_count::text || 'p::' || v_duration_minutes::text || 'm'
          else
            v_setup.category || '::' || v_player_count::text || 'p::' || v_duration_minutes::text || 'm'
        end
      );
      v_dedupe_key := 'sku:' || v_product_sku;
      if v_dedupe_key = any(v_seen_keys) then
        raise exception 'Duplicate gaming product % in the same POS bill is not allowed.', v_product_sku;
      end if;
      v_seen_keys := array_append(v_seen_keys, v_dedupe_key);

      if v_rule.duration_options is not null
        and jsonb_typeof(v_rule.duration_options) = 'array'
        and jsonb_array_length(v_rule.duration_options) > 0
      then
        select opt into v_matched_opt
        from jsonb_array_elements(v_rule.duration_options) opt
        where (opt->>'durationMinutes')::integer = v_duration_minutes
          and coalesce((opt->>'isActive')::boolean, true) = true
        limit 1;

        if v_matched_opt is null then
          raise exception 'Duration (% minutes) is not currently active for % (% player(s)).',
            v_duration_minutes, v_setup.category_label, v_player_count;
        end if;

        v_unit_price := (v_matched_opt->>'priceInr')::integer;
        v_initial_hours := case when v_duration_minutes < 60 then 0 else v_duration_minutes / 60 end;
      elsif v_duration_minutes = 30 then
        v_unit_price := v_rule.extension_rate_inr;
        v_initial_hours := 0;
      elsif v_duration_minutes = 120 then
        v_initial_hours := 2;
        v_unit_price := coalesce(v_rule.two_hour_rate_inr, v_rule.hourly_rate_inr * 2);
      elsif v_duration_minutes >= 60 and v_duration_minutes % 60 = 0 then
        v_initial_hours := v_duration_minutes / 60;
        v_unit_price := v_rule.hourly_rate_inr * v_initial_hours;
      else
        raise exception 'Custom duration (% minutes) is not configured for %.',
          v_duration_minutes, v_setup.category_label;
      end if;

      v_ext_count := 0;
      v_init_mins := v_duration_minutes;
      v_ext_mins := 0;
      v_tot_mins := v_duration_minutes * v_quantity;
      v_base_amt := v_unit_price * v_quantity;
      v_ext_amt := 0;
      v_line_total := v_base_amt;
    else
      v_dedupe_key := 'setup:' || v_setup.id;
      if v_dedupe_key = any(v_seen_keys) then
        raise exception 'Duplicate setup % in the same POS bill is not allowed.', v_setup.id;
      end if;
      v_seen_keys := array_append(v_seen_keys, v_dedupe_key);

      v_initial_hours := public.rd_pos_parse_json_int(v_line->'initialHours', 'initialHours');
      if v_initial_hours < 1 then
        raise exception 'initialHours must be at least 1 hour.';
      end if;

      if v_line ? 'extensionCount' and jsonb_typeof(v_line->'extensionCount') <> 'null' then
        v_ext_count := public.rd_pos_parse_json_int(v_line->'extensionCount', 'extensionCount');
        if v_ext_count < 0 then
          raise exception 'extensionCount cannot be negative.';
        end if;
      else
        v_ext_count := 0;
      end if;

      v_quantity := 1;
      v_duration_minutes := null;
      v_unit_price := null;
      v_init_mins := v_initial_hours * 60;
      v_ext_mins := v_ext_count * 30;
      v_tot_mins := v_init_mins + v_ext_mins;
      v_base_amt := v_rule.hourly_rate_inr * v_initial_hours;
      v_ext_amt := v_rule.extension_rate_inr * v_ext_count;
      v_line_total := v_base_amt + v_ext_amt;
    end if;

    v_initial_subtotal := v_initial_subtotal + v_base_amt;
    v_extension_subtotal := v_extension_subtotal + v_ext_amt;
    v_bill_total := v_bill_total + v_line_total;

    v_resolved_lines := v_resolved_lines || jsonb_build_array(
      jsonb_build_object(
        'setupId', v_setup.id,
        'setupCodeSnapshot', v_setup.setup_code,
        'setupNameSnapshot', v_setup.display_name,
        'categorySnapshot', v_setup.category,
        'categoryLabelSnapshot', v_setup.category_label,
        'platformSnapshot', v_setup.platform,
        'playerCount', v_player_count,
        'initialHours', v_initial_hours,
        'initialDurationMinutes', v_init_mins,
        'extensionCount', v_ext_count,
        'extendedMinutes', v_ext_mins,
        'totalDurationMinutes', v_tot_mins,
        'hourlyRateSnapshotInr', v_rule.hourly_rate_inr,
        'extensionRateSnapshotInr', v_rule.extension_rate_inr,
        'baseAmountInr', v_base_amt,
        'extensionAmountInr', v_ext_amt,
        'lineTotalInr', v_line_total,
        'productSku', v_product_sku,
        'durationMinutes', v_duration_minutes,
        'quantity', v_quantity,
        'unitPriceSnapshotInr', v_unit_price,
        'sortOrder', v_idx
      )
    );
  end loop;

  return jsonb_build_object(
    'initialSubtotalInr', v_initial_subtotal,
    'extensionSubtotalInr', v_extension_subtotal,
    'totalAmountInr', v_bill_total,
    'lines', v_resolved_lines
  );
end;
$$;

commit;
