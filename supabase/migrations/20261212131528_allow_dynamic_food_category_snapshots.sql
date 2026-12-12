begin;
alter table public.pos_bill_food_items
  drop constraint if exists pos_bill_food_items_category_snapshot_check;
alter table public.session_food_orders
  drop constraint if exists session_food_orders_category_snapshot_check;
alter table public.session_bill_items
  drop constraint if exists session_bill_items_category_snapshot_check;
notify pgrst, 'reload schema';
commit;
