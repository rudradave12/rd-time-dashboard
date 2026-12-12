begin;

create table if not exists public.pos_food_categories (
  id text primary key,
  name text not null check (length(btrim(name)) between 1 and 80),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists pos_food_categories_active_name_uq
  on public.pos_food_categories (lower(btrim(name)))
  where is_active = true;

drop trigger if exists pos_food_categories_set_updated_at on public.pos_food_categories;
create trigger pos_food_categories_set_updated_at
before update on public.pos_food_categories
for each row execute function public.set_updated_at();

alter table public.pos_food_categories enable row level security;
revoke all on table public.pos_food_categories from anon, authenticated, public;
grant select on table public.pos_food_categories to authenticated;
grant all on table public.pos_food_categories to service_role;

drop policy if exists pos_food_categories_staff_select on public.pos_food_categories;
create policy pos_food_categories_staff_select
on public.pos_food_categories
for select
to authenticated
using (public.is_rd_firebase_staff());

insert into public.pos_food_categories (id, name, sort_order, is_active)
values
  ('milkshakes_beverages', 'Milkshakes & Beverages', 1, true),
  ('sandwiches', 'Sandwiches', 2, true),
  ('noodles', 'Noodles', 3, true),
  ('snacks_chaat', 'Snacks & Chaat', 4, true),
  ('extra_add_ons', 'Extra Add-ons', 5, true),
  ('legacy_archived', 'Archived Legacy Items', 99, false)
on conflict (id) do update
set name = excluded.name,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active,
    updated_at = now();

alter table public.pos_food_items
  add column if not exists category_id text;

alter table public.pos_food_items
  add column if not exists item_type text not null default 'FOOD';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.pos_food_items'::regclass
      and conname = 'pos_food_items_item_type_check'
  ) then
    alter table public.pos_food_items
      add constraint pos_food_items_item_type_check
      check (item_type in ('FOOD', 'ADD_ON'));
  end if;
end $$;

update public.pos_food_items
set category_id = case id
  when 'maggi' then 'noodles'
  when 'chinese_bhel' then 'snacks_chaat'
  when 'sweet_corn' then 'snacks_chaat'
  when 'cold_coffee' then 'milkshakes_beverages'
  when 'hot_coffee' then 'milkshakes_beverages'
  when 'milkshakes' then 'milkshakes_beverages'
  else 'legacy_archived'
end,
is_active = case
  when id in ('maggi','chinese_bhel','sweet_corn','cold_coffee','hot_coffee') then true
  else false
end,
item_type = 'FOOD',
updated_at = now();

insert into public.pos_food_items
  (id, code, display_name, category, category_label, price_inr, sort_order, is_active, category_id, item_type)
values
  ('strawberry_shake', 'STRAWBERRY-SHAKE', 'Strawberry Shake', 'beverages', 'Beverages', 80, 1, true, 'milkshakes_beverages', 'FOOD'),
  ('chocolate_shake', 'CHOCOLATE-SHAKE', 'Chocolate Shake', 'beverages', 'Beverages', 80, 2, true, 'milkshakes_beverages', 'FOOD'),
  ('oreo_shake', 'OREO-SHAKE', 'Oreo Shake', 'beverages', 'Beverages', 80, 3, true, 'milkshakes_beverages', 'FOOD'),
  ('kulhad_tea', 'KULHAD-TEA', 'Kulhad Tea', 'beverages', 'Beverages', 50, 6, true, 'milkshakes_beverages', 'FOOD'),
  ('cheese_toast', 'CHEESE-TOAST', 'Cheese Toast', 'quick_bites', 'Quick Bites', 110, 7, true, 'sandwiches', 'FOOD'),
  ('jam_cheese_toast', 'JAM-CHEESE-TOAST', 'Jam Cheese Toast', 'quick_bites', 'Quick Bites', 140, 8, true, 'sandwiches', 'FOOD'),
  ('chocolate_cheese_toast', 'CHOCOLATE-CHEESE-TOAST', 'Chocolate Cheese Toast', 'quick_bites', 'Quick Bites', 140, 9, true, 'sandwiches', 'FOOD'),
  ('chilli_cheese_toast', 'CHILLI-CHEESE-TOAST', 'Chilli Cheese Toast', 'quick_bites', 'Quick Bites', 140, 10, true, 'sandwiches', 'FOOD'),
  ('vegetable_maggi', 'VEGETABLE-MAGGI', 'Vegetable Maggi', 'quick_bites', 'Quick Bites', 100, 12, true, 'noodles', 'FOOD'),
  ('masala_khichiya', 'MASALA-KHICHIYA', 'Masala Khichiya', 'quick_bites', 'Quick Bites', 70, 13, true, 'snacks_chaat', 'FOOD'),
  ('tandoori_sweet_corn', 'TANDOORI-SWEET-CORN', 'Tandoori Sweet Corn', 'quick_bites', 'Quick Bites', 110, 15, true, 'snacks_chaat', 'FOOD'),
  ('butter', 'BUTTER', 'Butter', 'quick_bites', 'Quick Bites', 30, 17, true, 'extra_add_ons', 'ADD_ON'),
  ('crush_cheese', 'CRUSH-CHEESE', 'Crush Cheese', 'quick_bites', 'Quick Bites', 30, 18, true, 'extra_add_ons', 'ADD_ON'),
  ('melted_cheese', 'MELTED-CHEESE', 'Melted Cheese', 'quick_bites', 'Quick Bites', 30, 19, true, 'extra_add_ons', 'ADD_ON')
on conflict (id) do update
set code = excluded.code,
    display_name = excluded.display_name,
    category = excluded.category,
    category_label = excluded.category_label,
    price_inr = excluded.price_inr,
    sort_order = excluded.sort_order,
    is_active = true,
    category_id = excluded.category_id,
    item_type = excluded.item_type,
    updated_at = now();

update public.pos_food_items
set price_inr = case id
      when 'maggi' then 80
      when 'chinese_bhel' then 110
      when 'sweet_corn' then 80
      when 'cold_coffee' then 80
      when 'hot_coffee' then 50
      else price_inr
    end,
    category_id = case id
      when 'maggi' then 'noodles'
      when 'chinese_bhel' then 'snacks_chaat'
      when 'sweet_corn' then 'snacks_chaat'
      when 'cold_coffee' then 'milkshakes_beverages'
      when 'hot_coffee' then 'milkshakes_beverages'
      else category_id
    end,
    sort_order = case id
      when 'cold_coffee' then 4
      when 'hot_coffee' then 5
      when 'maggi' then 11
      when 'sweet_corn' then 14
      when 'chinese_bhel' then 16
      else sort_order
    end,
    is_active = case
      when id in ('maggi','chinese_bhel','sweet_corn','cold_coffee','hot_coffee') then true
      else false
    end,
    updated_at = now()
where id in ('maggi','chinese_bhel','sweet_corn','cold_coffee','hot_coffee','kulhad_pizza','pasta','masala_khakhra','milkshakes','cupcake');

do $$
begin
  if exists (
    select 1 from public.pos_food_items where category_id is null
  ) then
    raise exception 'Food catalogue migration blocked: category_id missing for one or more catalogue rows.';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.pos_food_items'::regclass
      and conname='pos_food_items_category_id_fkey'
  ) then
    alter table public.pos_food_items
      add constraint pos_food_items_category_id_fkey
      foreign key (category_id) references public.pos_food_categories(id)
      on update restrict on delete restrict;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.pos_food_items'::regclass
      and conname='pos_food_items_category_id_not_null_check'
  ) then
    alter table public.pos_food_items
      add constraint pos_food_items_category_id_not_null_check
      check (category_id is not null) not valid;
  end if;
end $$;

create index if not exists pos_food_items_category_active_sort_idx
  on public.pos_food_items(category_id, is_active, sort_order);

create or replace function public.rd_pos_get_pricing_rules()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
begin
  perform public.rd_pos_require_staff();

  return jsonb_build_object(
    'pricingVersion', '2026-pos-food-catalog-v2',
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
        ) order by c.sort_order, c.name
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
          'category', f.category,
          'categoryLabel', f.category_label,
          'categoryId', f.category_id,
          'categoryName', c.name,
          'itemType', f.item_type,
          'priceInr', f.price_inr,
          'sortOrder', f.sort_order,
          'isActive', f.is_active
        ) order by f.sort_order, f.display_name
      )
      from public.pos_food_items f
      join public.pos_food_categories c on c.id = f.category_id
      where f.is_active = true and c.is_active = true
    ), '[]'::jsonb)
  );
end;
$function$;

revoke all on function public.rd_pos_get_pricing_rules() from public, anon;
grant execute on function public.rd_pos_get_pricing_rules() to authenticated, service_role;

create or replace function public.rd_get_session_food_menu()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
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
        'categoryId', f.category_id,
        'categoryName', c.name,
        'itemType', f.item_type,
        'priceInr', f.price_inr,
        'sortOrder', f.sort_order,
        'isActive', f.is_active
      ) order by f.sort_order, f.display_name
    )
    from public.pos_food_items f
    join public.pos_food_categories c on c.id = f.category_id
    where f.is_active = true and c.is_active = true
  ), '[]'::jsonb);
end;
$function$;

revoke all on function public.rd_get_session_food_menu() from public, anon;
grant execute on function public.rd_get_session_food_menu() to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
