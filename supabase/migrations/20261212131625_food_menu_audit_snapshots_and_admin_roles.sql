begin;

alter table public.session_food_orders
  add column if not exists item_type_snapshot text not null default 'FOOD';
alter table public.pos_bill_food_items
  add column if not exists item_type_snapshot text not null default 'FOOD';
alter table public.session_bill_items
  add column if not exists item_type_snapshot text not null default 'FOOD';

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid='public.session_food_orders'::regclass and conname='session_food_orders_item_type_snapshot_check') then
    alter table public.session_food_orders
      add constraint session_food_orders_item_type_snapshot_check check (item_type_snapshot in ('FOOD','ADD_ON'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.pos_bill_food_items'::regclass and conname='pos_bill_food_items_item_type_snapshot_check') then
    alter table public.pos_bill_food_items
      add constraint pos_bill_food_items_item_type_snapshot_check check (item_type_snapshot in ('FOOD','ADD_ON'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid='public.session_bill_items'::regclass and conname='session_bill_items_item_type_snapshot_check') then
    alter table public.session_bill_items
      add constraint session_bill_items_item_type_snapshot_check check (item_type_snapshot in ('FOOD','ADD_ON'));
  end if;
end $$;

create table if not exists public.rd_food_menu_admins (
  firebase_uid text primary key check (length(btrim(firebase_uid)) between 1 and 160),
  role text not null check (role in ('OWNER','ADMIN')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists rd_food_menu_admins_set_updated_at on public.rd_food_menu_admins;
create trigger rd_food_menu_admins_set_updated_at
before update on public.rd_food_menu_admins
for each row execute function public.set_updated_at();

alter table public.rd_food_menu_admins enable row level security;
revoke all on table public.rd_food_menu_admins from anon, authenticated, public;
grant all on table public.rd_food_menu_admins to service_role;

notify pgrst, 'reload schema';
commit;
