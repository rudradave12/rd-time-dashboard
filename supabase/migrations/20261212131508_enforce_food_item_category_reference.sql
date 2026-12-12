begin;
alter table public.pos_food_items
  alter column category_id set not null;
alter table public.pos_food_items
  drop constraint if exists pos_food_items_category_id_not_null_check;
notify pgrst, 'reload schema';
commit;
