-- Live-production-matched schema baseline for isolated PG17 verification
-- Matches remote Supabase dlswlqfmxmcbqtdzsfjf at migration 20261225153010 (NO customer/financial PII)
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN BYPASSRLS; END IF;
END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF; END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS rd_internal;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA extensions TO public, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO public, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA rd_internal TO authenticated, service_role;
GRANT USAGE ON SCHEMA storage TO authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb); $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), auth.jwt() ->> 'role'); $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT CASE WHEN coalesce(auth.jwt() ->> 'sub', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (auth.jwt() ->> 'sub')::uuid ELSE NULL END; $$;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text REFERENCES storage.buckets(id), name text NOT NULL, owner uuid, created_at timestamptz DEFAULT now());
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
INSERT INTO storage.buckets (id, name, public) VALUES ('wallet-member-avatars', 'wallet-member-avatars', false) ON CONFLICT (id) DO NOTHING;

-- Sequences
CREATE SEQUENCE IF NOT EXISTS public.session_bill_seq AS bigint START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS public.rd_wallet_member_id_seq AS bigint START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS public.rd_wallet_card_theme_seq AS bigint START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS public.pos_rd_bill_seq AS bigint START WITH 1 INCREMENT BY 1;

-- public.rd_wallet_next_member_id() secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_wallet_next_member_id()
 RETURNS text
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select 'RD-' || lpad(nextval('public.rd_wallet_member_id_seq'::regclass)::text, 6, '0');
$function$;
-- public.rd_wallet_pick_next_card_theme() secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_wallet_pick_next_card_theme()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_n bigint;
  v_themes text[] := array[
    'lavender','sage','soft_rose','powder_blue',
    'warm_pearl','muted_apricot','deep_plum','soft_mint'
  ];
begin
  v_n := nextval('public.rd_wallet_card_theme_seq'::regclass);
  return v_themes[((v_n - 1) % array_length(v_themes, 1))::integer + 1];
end;
$function$;

-- Tables
CREATE TABLE public.backup_events (
  backup_event_id text NOT NULL,
  entity_id text NOT NULL,
  entity_type text NOT NULL,
  event_type text NOT NULL,
  event_at timestamptz NOT NULL,
  event_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  month int2 NOT NULL,
  year int4 NOT NULL,
  status text DEFAULT 'PENDING'::text NOT NULL,
  attempt_count int4 DEFAULT 0 NOT NULL,
  last_attempt timestamptz,
  last_error text,
  synced_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.backup_sync_state (
  id text NOT NULL,
  configured bool DEFAULT false NOT NULL,
  include_customer_phone bool DEFAULT false NOT NULL,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.booking_groups (
  id text NOT NULL,
  name text NOT NULL,
  customer_name text DEFAULT 'Customer'::text NOT NULL,
  customer_phone text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  token_number int4,
  token_display text,
  business_date date
);
CREATE TABLE public.bookings (
  id text NOT NULL,
  group_id text,
  group_name text,
  station_id text NOT NULL,
  setup_type_id text NOT NULL,
  setup_title text NOT NULL,
  platform text NOT NULL,
  player_count int2 NOT NULL,
  customer_name text DEFAULT 'Customer'::text NOT NULL,
  customer_phone text,
  mode text DEFAULT 'FIXED'::text NOT NULL,
  scheduled_date date NOT NULL,
  scheduled_start_time timestamptz NOT NULL,
  scheduled_end_time timestamptz,
  duration_minutes int4 NOT NULL,
  status text DEFAULT 'SCHEDULED'::text NOT NULL,
  actual_start_time timestamptz,
  start_method text,
  session_id text,
  cancelled_at timestamptz,
  version int8 DEFAULT 1 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  tier text,
  token_number int4,
  token_display text,
  business_date date,
  food_items jsonb DEFAULT '[]'::jsonb NOT NULL,
  payment_status text DEFAULT 'UNPAID'::text NOT NULL,
  paid_amount_inr int4
);
CREATE TABLE public.daily_token_sequences (
  business_date date NOT NULL,
  last_token_number int4 DEFAULT 0 NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.display_profiles (
  id text NOT NULL,
  name text NOT NULL,
  selected_station_ids text[] DEFAULT '{}'::text[] NOT NULL,
  show_upcoming bool DEFAULT true NOT NULL,
  layout_mode text DEFAULT 'board'::text NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.member_wallets (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  member_uuid uuid NOT NULL,
  currency_code text DEFAULT 'INR'::text NOT NULL,
  balance_inr int8 DEFAULT 0 NOT NULL,
  wallet_status text DEFAULT 'ACTIVE'::text NOT NULL,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.mutation_receipts (
  mutation_id text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  operation text NOT NULL,
  payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  result jsonb,
  actor_uid text NOT NULL,
  client_timestamp timestamptz,
  applied_at timestamptz DEFAULT now() NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.operational_events (
  id text NOT NULL,
  mutation_id text,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  actor_uid text NOT NULL,
  occurred_at timestamptz DEFAULT now() NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.pos_bill_correction_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  bill_number text NOT NULL,
  correction_reason text NOT NULL,
  before_snapshot jsonb NOT NULL,
  after_snapshot jsonb NOT NULL,
  corrected_by text NOT NULL,
  corrected_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.pos_bill_deletion_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_number text NOT NULL,
  business_date date NOT NULL,
  deleted_total_inr int4 NOT NULL,
  cash_amount_inr int4 NOT NULL,
  upi_amount_inr int4 NOT NULL,
  deletion_reason text NOT NULL,
  deleted_by text NOT NULL,
  deleted_at timestamptz DEFAULT now() NOT NULL,
  delete_mode text DEFAULT 'VOID_REVERSAL'::text NOT NULL,
  payment_status text DEFAULT 'PAID'::text NOT NULL,
  payment_mode text,
  customer_name text,
  acknowledged bool DEFAULT true NOT NULL
);
CREATE TABLE public.pos_bill_food_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  food_item_id text NOT NULL,
  food_name_snapshot text NOT NULL,
  category_snapshot text NOT NULL,
  category_label_snapshot text NOT NULL,
  unit_price_snapshot_inr int4 NOT NULL,
  quantity int4 NOT NULL,
  line_total_inr int4 NOT NULL,
  sort_order int4 DEFAULT 0 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  item_type_snapshot text DEFAULT 'FOOD'::text NOT NULL,
  category_id_snapshot text
);
CREATE TABLE public.pos_bill_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  setup_id text NOT NULL,
  setup_code_snapshot text NOT NULL,
  setup_name_snapshot text NOT NULL,
  category_snapshot text NOT NULL,
  category_label_snapshot text NOT NULL,
  platform_snapshot text NOT NULL,
  player_count int2 NOT NULL,
  initial_hours int4 NOT NULL,
  initial_duration_minutes int4 NOT NULL,
  extension_count int4 DEFAULT 0 NOT NULL,
  extended_minutes int4 DEFAULT 0 NOT NULL,
  total_duration_minutes int4 NOT NULL,
  hourly_rate_snapshot_inr int4 NOT NULL,
  extension_rate_snapshot_inr int4 NOT NULL,
  base_amount_inr int4 NOT NULL,
  extension_amount_inr int4 DEFAULT 0 NOT NULL,
  line_total_inr int4 NOT NULL,
  sort_order int4 DEFAULT 0 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  product_sku text,
  duration_minutes int4,
  quantity int4 DEFAULT 1 NOT NULL,
  unit_price_snapshot_inr int4
);
CREATE TABLE public.pos_bill_payments (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  payment_group_id uuid DEFAULT gen_random_uuid() NOT NULL,
  entry_type text DEFAULT 'INITIAL'::text NOT NULL,
  method text NOT NULL,
  amount_inr int4 NOT NULL,
  correction_id uuid,
  reference_note text,
  recorded_at timestamptz DEFAULT now() NOT NULL,
  actor_uid text NOT NULL,
  mutation_id text NOT NULL
);
CREATE TABLE public.pos_bills (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_number text NOT NULL,
  business_date date NOT NULL,
  customer_name text DEFAULT 'Walk-in Customer'::text NOT NULL,
  customer_phone text,
  initial_subtotal_inr int4 NOT NULL,
  extension_subtotal_inr int4 DEFAULT 0 NOT NULL,
  total_amount_inr int4 NOT NULL,
  cash_paid_total_inr int4 DEFAULT 0 NOT NULL,
  upi_paid_total_inr int4 DEFAULT 0 NOT NULL,
  total_received_inr int4 NOT NULL,
  payment_mode text NOT NULL,
  payment_status text DEFAULT 'PAID'::text NOT NULL,
  correction_count int4 DEFAULT 0 NOT NULL,
  pricing_snapshot_at timestamptz DEFAULT now() NOT NULL,
  pricing_version text DEFAULT '2026-pos-v1'::text NOT NULL,
  mutation_id text,
  version int8 DEFAULT 1 NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  food_subtotal_inr int4 DEFAULT 0 NOT NULL
);
CREATE TABLE public.pos_food_categories (
  id text NOT NULL,
  name text NOT NULL,
  sort_order int4 DEFAULT 0 NOT NULL,
  is_active bool DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.pos_food_items (
  id text NOT NULL,
  code text NOT NULL,
  display_name text NOT NULL,
  category text NOT NULL,
  category_label text NOT NULL,
  price_inr int4,
  sort_order int4 DEFAULT 0 NOT NULL,
  is_active bool DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  category_id text NOT NULL,
  item_type text DEFAULT 'FOOD'::text NOT NULL
);
CREATE TABLE public.pos_mutation_receipts (
  mutation_id text NOT NULL,
  operation text NOT NULL,
  entity_id uuid,
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  actor_uid text NOT NULL,
  client_timestamp timestamptz,
  applied_at timestamptz DEFAULT now() NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.pos_pricing_rules (
  id text NOT NULL,
  setup_id text NOT NULL,
  player_count int2 NOT NULL,
  hourly_rate_inr int4 NOT NULL,
  extension_rate_inr int4 NOT NULL,
  is_active bool DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  two_hour_rate_inr int4,
  duration_options jsonb DEFAULT '[]'::jsonb NOT NULL
);
CREATE TABLE public.pos_setups (
  id text NOT NULL,
  setup_code text NOT NULL,
  display_name text NOT NULL,
  category text NOT NULL,
  category_label text NOT NULL,
  platform text NOT NULL,
  max_players int2 NOT NULL,
  sort_order int2 DEFAULT 0 NOT NULL,
  is_active bool DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.rd_food_menu_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  actor_uid text NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_bill_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  food_item_id text NOT NULL,
  food_name_snapshot text NOT NULL,
  category_snapshot text NOT NULL,
  category_label_snapshot text NOT NULL,
  unit_price_snapshot_inr int4 NOT NULL,
  booking_quantity int4 DEFAULT 0 NOT NULL,
  session_quantity int4 DEFAULT 0 NOT NULL,
  quantity int4 NOT NULL,
  line_total_inr int4 NOT NULL,
  source_booking_id text,
  source_session_order_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
  sort_order int4 DEFAULT 0 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  item_type_snapshot text DEFAULT 'FOOD'::text NOT NULL,
  category_id_snapshot text,
  source_type_snapshot text DEFAULT 'CONSOLIDATED'::text NOT NULL
);
CREATE TABLE public.session_bill_print_jobs (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_id uuid NOT NULL,
  job_type text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL,
  printer_connection_type text,
  printer_device_name text,
  error_message text,
  printed_at_ist text,
  actor_uid text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_billing_drafts (
  session_id text NOT NULL,
  game_charge_inr int4,
  booking_food_overrides jsonb DEFAULT '{}'::jsonb NOT NULL,
  draft_version int8 DEFAULT 1 NOT NULL,
  last_mutation_id text,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_bills (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  bill_number text NOT NULL,
  session_id text NOT NULL,
  booking_id text,
  booking_group_id text,
  booking_food_claimed bool DEFAULT false NOT NULL,
  business_date date NOT NULL,
  token_number int4,
  token_display text,
  station_id text NOT NULL,
  setup_name_snapshot text NOT NULL,
  setup_title_snapshot text NOT NULL,
  platform_snapshot text NOT NULL,
  player_count_snapshot int2 NOT NULL,
  customer_name_snapshot text DEFAULT 'Customer'::text NOT NULL,
  customer_phone_snapshot text,
  actual_played_seconds int4 NOT NULL,
  actual_duration_display text NOT NULL,
  total_pause_seconds_snapshot int4 DEFAULT 0 NOT NULL,
  food_subtotal_inr int4 NOT NULL,
  gameplay_amount_inr int4 NOT NULL,
  final_total_inr int4 NOT NULL,
  print_status text DEFAULT 'NOT_PRINTED'::text NOT NULL,
  last_print_job_id uuid,
  print_attempts int4 DEFAULT 0 NOT NULL,
  printed_at timestamptz,
  last_print_error text,
  mutation_id text,
  version int8 DEFAULT 1 NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_extensions (
  id text NOT NULL,
  session_id text NOT NULL,
  added_minutes int4 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_food_order_events (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  session_id text NOT NULL,
  mutation_id text NOT NULL,
  save_mode text NOT NULL,
  submitted_items jsonb DEFAULT '[]'::jsonb NOT NULL,
  resulting_orders jsonb DEFAULT '[]'::jsonb NOT NULL,
  actor_uid text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_food_orders (
  id text DEFAULT ('sfo_'::text || replace((gen_random_uuid())::text, '-'::text, ''::text)) NOT NULL,
  session_id text NOT NULL,
  food_item_id text NOT NULL,
  food_name_snapshot text NOT NULL,
  category_snapshot text NOT NULL,
  category_label_snapshot text NOT NULL,
  quantity int4 NOT NULL,
  source text DEFAULT 'SESSION'::text NOT NULL,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  item_type_snapshot text DEFAULT 'FOOD'::text NOT NULL,
  category_id_snapshot text
);
CREATE TABLE public.session_pause_intervals (
  id text NOT NULL,
  session_id text NOT NULL,
  paused_at timestamptz NOT NULL,
  resumed_at timestamptz,
  duration_seconds int4 DEFAULT 0 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_pending_food_bills (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  session_id text NOT NULL,
  booking_id text,
  booking_group_id text,
  status text DEFAULT 'PENDING_PRICE_APPROVAL'::text NOT NULL,
  gameplay_amount_inr int4 NOT NULL,
  actual_played_seconds int4 NOT NULL,
  actual_duration_display text NOT NULL,
  total_pause_seconds_snapshot int4 DEFAULT 0 NOT NULL,
  blocking_issues jsonb DEFAULT '[]'::jsonb NOT NULL,
  preserved_food_lines jsonb DEFAULT '[]'::jsonb NOT NULL,
  finalized_bill_id uuid,
  mutation_id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_player_changes (
  id text NOT NULL,
  session_id text NOT NULL,
  delta int2 NOT NULL,
  new_player_count int2 NOT NULL,
  changed_at timestamptz NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_pricing_segments (
  id text NOT NULL,
  session_id text NOT NULL,
  origin_session_id text,
  station_id text NOT NULL,
  station_name text NOT NULL,
  setup_type_id text NOT NULL,
  setup_title text NOT NULL,
  player_count int2 NOT NULL,
  player_slots jsonb DEFAULT '[]'::jsonb NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  elapsed_seconds int4,
  transfer_id text,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.session_transfers (
  id text NOT NULL,
  session_id text NOT NULL,
  from_station_id text NOT NULL,
  from_station_name text NOT NULL,
  to_station_id text NOT NULL,
  to_station_name text NOT NULL,
  reason text DEFAULT 'Staff Adjustment'::text NOT NULL,
  mark_source_out_of_service bool DEFAULT false NOT NULL,
  transferred_at timestamptz DEFAULT now() NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  source_session_id text,
  target_session_id text,
  transferred_player_count int2,
  transferred_player_slots jsonb DEFAULT '[]'::jsonb NOT NULL,
  segment_elapsed_seconds int4,
  previous_version int8,
  new_version int8,
  actor_uid text
);
CREATE TABLE public.sessions (
  id text NOT NULL,
  station_id text NOT NULL,
  setup_type_id text NOT NULL,
  setup_title text NOT NULL,
  platform text NOT NULL,
  tier text,
  player_count int2 NOT NULL,
  initial_player_count int2 NOT NULL,
  mode text DEFAULT 'FIXED'::text NOT NULL,
  planned_duration_minutes int4 DEFAULT 0 NOT NULL,
  start_time timestamptz NOT NULL,
  end_time timestamptz,
  actual_start_time timestamptz NOT NULL,
  current_end_time timestamptz,
  final_end_time timestamptz,
  is_paused bool DEFAULT false NOT NULL,
  current_pause_start timestamptz,
  total_pause_seconds int4 DEFAULT 0 NOT NULL,
  status text DEFAULT 'active'::text NOT NULL,
  customer_name text DEFAULT 'Customer'::text NOT NULL,
  customer_phone text,
  booking_id text,
  group_id text,
  start_method text DEFAULT 'MANUAL'::text NOT NULL,
  completed_at timestamptz,
  version int8 DEFAULT 1 NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  token_number int4,
  token_display text,
  business_date date,
  origin_session_id text,
  parent_session_id text,
  segment_start_time timestamptz,
  segment_pause_seconds int4 DEFAULT 0 NOT NULL,
  assigned_player_slots jsonb
);
CREATE TABLE public.setup_types (
  id text NOT NULL,
  title text NOT NULL,
  platform text NOT NULL,
  display_size text NOT NULL,
  allowed_player_counts int2[] NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.stations (
  id text NOT NULL,
  setup_type_id text NOT NULL,
  name text NOT NULL,
  label text NOT NULL,
  type text NOT NULL,
  category text NOT NULL,
  tier text,
  status text DEFAULT 'available'::text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.sync_conflicts (
  id text DEFAULT ('conf_'::text || replace((gen_random_uuid())::text, '-'::text, ''::text)) NOT NULL,
  mutation_id text,
  entity_type text NOT NULL,
  entity_id text,
  conflict_type text NOT NULL,
  local_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  authoritative_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  status text DEFAULT 'OPEN'::text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  resolved_at timestamptz,
  resolution text
);
CREATE TABLE public.wallet_member_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  member_uuid uuid NOT NULL,
  event_type text NOT NULL,
  actor_uid text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  reason text,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.wallet_members (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  member_id text DEFAULT rd_wallet_next_member_id() NOT NULL,
  full_name text NOT NULL,
  normalized_full_name text GENERATED ALWAYS AS (lower(btrim(full_name))) STORED,
  gamer_tag text,
  normalized_gamer_tag text GENERATED ALWAYS AS (lower(btrim(COALESCE(gamer_tag, ''::text)))) STORED,
  mobile_number text NOT NULL,
  normalized_mobile_number text GENERATED ALWAYS AS (regexp_replace(COALESCE(mobile_number, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) STORED,
  email text,
  avatar_source text DEFAULT 'INITIALS'::text NOT NULL,
  avatar_storage_path text,
  avatar_library_key text,
  membership_start_at timestamptz DEFAULT now() NOT NULL,
  membership_duration_months int4 NOT NULL,
  expires_at timestamptz NOT NULL,
  membership_status text DEFAULT 'ACTIVE'::text NOT NULL,
  card_theme text DEFAULT rd_wallet_pick_next_card_theme() NOT NULL,
  registration_idempotency_key text,
  registration_payload_hash text,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE public.wallet_transactions (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  wallet_id uuid NOT NULL,
  member_uuid uuid NOT NULL,
  transaction_type text NOT NULL,
  direction text NOT NULL,
  amount_inr int8 NOT NULL,
  previous_balance_inr int8 NOT NULL,
  resulting_balance_inr int8 NOT NULL,
  source_type text,
  source_id text,
  payment_method text,
  payment_reference text,
  idempotency_key text,
  actor_uid text NOT NULL,
  notes text,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE rd_internal.firebase_staff_allowlist (
  firebase_uid text NOT NULL,
  active bool DEFAULT true NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  notes text,
  account_role text DEFAULT 'staff'::text NOT NULL
);
CREATE TABLE rd_internal.manager_authorization_audit (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  actor_uid text NOT NULL,
  action text NOT NULL,
  target_firebase_uid text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz DEFAULT now() NOT NULL
);
CREATE TABLE rd_internal.manager_authorizations (
  firebase_uid text NOT NULL,
  role text NOT NULL,
  is_active bool DEFAULT true NOT NULL,
  granted_by text,
  notes text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL
);

-- Constraints (PK/UNIQUE/CHECK first, FK second)
ALTER TABLE backup_events ADD CONSTRAINT backup_events_pkey PRIMARY KEY (backup_event_id);
ALTER TABLE backup_sync_state ADD CONSTRAINT backup_sync_state_pkey PRIMARY KEY (id);
ALTER TABLE booking_groups ADD CONSTRAINT booking_groups_pkey PRIMARY KEY (id);
ALTER TABLE bookings ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);
ALTER TABLE daily_token_sequences ADD CONSTRAINT daily_token_sequences_pkey PRIMARY KEY (business_date);
ALTER TABLE display_profiles ADD CONSTRAINT display_profiles_pkey PRIMARY KEY (id);
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_pkey PRIMARY KEY (id);
ALTER TABLE mutation_receipts ADD CONSTRAINT mutation_receipts_pkey PRIMARY KEY (mutation_id);
ALTER TABLE operational_events ADD CONSTRAINT operational_events_pkey PRIMARY KEY (id);
ALTER TABLE pos_bill_correction_audit ADD CONSTRAINT pos_bill_correction_audit_pkey PRIMARY KEY (id);
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_pkey PRIMARY KEY (id);
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_pkey PRIMARY KEY (id);
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_pkey PRIMARY KEY (id);
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_pkey PRIMARY KEY (id);
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_pkey PRIMARY KEY (id);
ALTER TABLE pos_food_categories ADD CONSTRAINT pos_food_categories_pkey PRIMARY KEY (id);
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_pkey PRIMARY KEY (id);
ALTER TABLE pos_mutation_receipts ADD CONSTRAINT pos_mutation_receipts_pkey PRIMARY KEY (mutation_id);
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_pkey PRIMARY KEY (id);
ALTER TABLE pos_setups ADD CONSTRAINT pos_setups_pkey PRIMARY KEY (id);
ALTER TABLE rd_food_menu_audit ADD CONSTRAINT rd_food_menu_audit_pkey PRIMARY KEY (id);
ALTER TABLE rd_internal.firebase_staff_allowlist ADD CONSTRAINT firebase_staff_allowlist_pkey PRIMARY KEY (firebase_uid);
ALTER TABLE rd_internal.manager_authorization_audit ADD CONSTRAINT manager_authorization_audit_pkey PRIMARY KEY (id);
ALTER TABLE rd_internal.manager_authorizations ADD CONSTRAINT manager_authorizations_pkey PRIMARY KEY (firebase_uid);
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_pkey PRIMARY KEY (id);
ALTER TABLE session_bill_print_jobs ADD CONSTRAINT session_bill_print_jobs_pkey PRIMARY KEY (id);
ALTER TABLE session_billing_drafts ADD CONSTRAINT session_billing_drafts_pkey PRIMARY KEY (session_id);
ALTER TABLE session_bills ADD CONSTRAINT session_bills_pkey PRIMARY KEY (id);
ALTER TABLE session_extensions ADD CONSTRAINT session_extensions_pkey PRIMARY KEY (id);
ALTER TABLE session_food_order_events ADD CONSTRAINT session_food_order_events_pkey PRIMARY KEY (id);
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_pkey PRIMARY KEY (id);
ALTER TABLE session_pause_intervals ADD CONSTRAINT session_pause_intervals_pkey PRIMARY KEY (id);
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_pkey PRIMARY KEY (id);
ALTER TABLE session_player_changes ADD CONSTRAINT session_player_changes_pkey PRIMARY KEY (id);
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_pkey PRIMARY KEY (id);
ALTER TABLE session_transfers ADD CONSTRAINT session_transfers_pkey PRIMARY KEY (id);
ALTER TABLE sessions ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);
ALTER TABLE setup_types ADD CONSTRAINT setup_types_pkey PRIMARY KEY (id);
ALTER TABLE stations ADD CONSTRAINT stations_pkey PRIMARY KEY (id);
ALTER TABLE sync_conflicts ADD CONSTRAINT sync_conflicts_pkey PRIMARY KEY (id);
ALTER TABLE wallet_member_audit ADD CONSTRAINT wallet_member_audit_pkey PRIMARY KEY (id);
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_pkey PRIMARY KEY (id);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_pkey PRIMARY KEY (id);
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_member_uuid_key UNIQUE (member_uuid);
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_bill_number_key UNIQUE (bill_number);
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_bill_id_food_item_id_key UNIQUE (bill_id, food_item_id);
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_mutation_id_method_key UNIQUE (mutation_id, method);
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_bill_number_key UNIQUE (bill_number);
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_mutation_id_key UNIQUE (mutation_id);
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_code_key UNIQUE (code);
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_setup_id_player_count_key UNIQUE (setup_id, player_count);
ALTER TABLE pos_setups ADD CONSTRAINT pos_setups_setup_code_key UNIQUE (setup_code);
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_bill_id_food_item_id_key UNIQUE (bill_id, food_item_id);
ALTER TABLE session_bill_print_jobs ADD CONSTRAINT session_bill_print_jobs_idempotency_key_key UNIQUE (idempotency_key);
ALTER TABLE session_bills ADD CONSTRAINT session_bills_bill_number_key UNIQUE (bill_number);
ALTER TABLE session_bills ADD CONSTRAINT session_bills_mutation_id_key UNIQUE (mutation_id);
ALTER TABLE session_bills ADD CONSTRAINT session_bills_session_id_key UNIQUE (session_id);
ALTER TABLE session_food_order_events ADD CONSTRAINT session_food_order_events_mutation_id_key UNIQUE (mutation_id);
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_session_id_food_item_id_key UNIQUE (session_id, food_item_id);
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_mutation_id_key UNIQUE (mutation_id);
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_session_id_key UNIQUE (session_id);
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_member_id_key UNIQUE (member_id);
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_registration_idempotency_key_key UNIQUE (registration_idempotency_key);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_idempotency_key_key UNIQUE (idempotency_key);
ALTER TABLE backup_events ADD CONSTRAINT backup_events_attempt_count_check CHECK ((attempt_count >= 0));
ALTER TABLE backup_events ADD CONSTRAINT backup_events_month_check CHECK (((month >= 1) AND (month <= 12)));
ALTER TABLE backup_events ADD CONSTRAINT backup_events_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'PROCESSING'::text, 'SYNCED'::text, 'FAILED'::text])));
ALTER TABLE backup_events ADD CONSTRAINT backup_events_year_check CHECK (((year >= 2020) AND (year <= 2200)));
ALTER TABLE backup_sync_state ADD CONSTRAINT backup_sync_state_id_check CHECK ((id = 'google-sheets'::text));
ALTER TABLE bookings ADD CONSTRAINT bookings_check CHECK ((((mode = 'OPEN_TIMER'::text) AND (scheduled_end_time IS NULL)) OR ((mode = 'FIXED'::text) AND (scheduled_end_time IS NOT NULL))));
ALTER TABLE bookings ADD CONSTRAINT bookings_duration_minutes_check CHECK ((duration_minutes >= 0));
ALTER TABLE bookings ADD CONSTRAINT bookings_food_items_is_array_chk CHECK ((jsonb_typeof(food_items) = 'array'::text));
ALTER TABLE bookings ADD CONSTRAINT bookings_mode_check CHECK ((mode = ANY (ARRAY['FIXED'::text, 'OPEN_TIMER'::text])));
ALTER TABLE bookings ADD CONSTRAINT bookings_paid_amount_non_negative_chk CHECK (((paid_amount_inr IS NULL) OR (paid_amount_inr >= 0)));
ALTER TABLE bookings ADD CONSTRAINT bookings_payment_status_chk CHECK ((payment_status = ANY (ARRAY['PAID'::text, 'UNPAID'::text])));
ALTER TABLE bookings ADD CONSTRAINT bookings_player_count_check CHECK ((player_count > 0));
ALTER TABLE bookings ADD CONSTRAINT bookings_start_method_check CHECK ((start_method = ANY (ARRAY['MANUAL'::text, 'AUTO'::text])));
ALTER TABLE bookings ADD CONSTRAINT bookings_status_check CHECK ((status = ANY (ARRAY['SCHEDULED'::text, 'READY'::text, 'ACTIVE'::text, 'COMPLETED'::text, 'CANCELLED'::text])));
ALTER TABLE display_profiles ADD CONSTRAINT display_profiles_layout_mode_check CHECK ((layout_mode = ANY (ARRAY['board'::text, 'compact'::text, 'focus'::text, 'smart'::text])));
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_balance_inr_check CHECK ((balance_inr >= 0));
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_currency_code_check CHECK ((currency_code = 'INR'::text));
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_wallet_status_check CHECK ((wallet_status = ANY (ARRAY['ACTIVE'::text, 'FROZEN'::text, 'CLOSED'::text])));
ALTER TABLE pos_bill_correction_audit ADD CONSTRAINT pos_bill_correction_audit_correction_reason_check CHECK ((length(TRIM(BOTH FROM correction_reason)) >= 2));
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_cash_amount_inr_check CHECK ((cash_amount_inr >= 0));
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_delete_mode_check CHECK ((delete_mode = ANY (ARRAY['HARD_DELETE'::text, 'VOID_REVERSAL'::text])));
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_deleted_total_inr_check CHECK ((deleted_total_inr > 0));
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_deletion_reason_check CHECK ((length(TRIM(BOTH FROM deletion_reason)) >= 2));
ALTER TABLE pos_bill_deletion_audit ADD CONSTRAINT pos_bill_deletion_audit_upi_amount_inr_check CHECK ((upi_amount_inr >= 0));
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_check CHECK ((line_total_inr = (unit_price_snapshot_inr * quantity)));
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_item_type_snapshot_check CHECK ((item_type_snapshot = ANY (ARRAY['FOOD'::text, 'ADD_ON'::text])));
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_quantity_check CHECK (((quantity >= 1) AND (quantity <= 100)));
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_unit_price_snapshot_inr_check CHECK ((unit_price_snapshot_inr > 0));
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_ext_nonneg_chk CHECK ((extension_rate_snapshot_inr >= 0));
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_hourly_nonneg_chk CHECK ((hourly_rate_snapshot_inr >= 0));
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_line_math_chk CHECK ((((product_sku IS NULL) AND (initial_hours >= 1) AND (initial_duration_minutes = (initial_hours * 60)) AND (extension_count >= 0) AND (extended_minutes = (extension_count * 30)) AND (total_duration_minutes = (initial_duration_minutes + extended_minutes)) AND (base_amount_inr = (hourly_rate_snapshot_inr * initial_hours)) AND (extension_amount_inr = (extension_rate_snapshot_inr * extension_count)) AND (line_total_inr = (base_amount_inr + extension_amount_inr))) OR ((product_sku IS NOT NULL) AND (duration_minutes IS NOT NULL) AND (duration_minutes > 0) AND (unit_price_snapshot_inr IS NOT NULL) AND (unit_price_snapshot_inr >= 0) AND (initial_hours >= 0) AND (initial_duration_minutes = duration_minutes) AND (extension_count = 0) AND (extended_minutes = 0) AND (total_duration_minutes = (duration_minutes * quantity)) AND (base_amount_inr = (unit_price_snapshot_inr * quantity)) AND (extension_amount_inr = 0) AND (line_total_inr = base_amount_inr))));
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_player_count_check CHECK ((player_count > 0));
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_quantity_chk CHECK (((quantity >= 1) AND (quantity <= 100)));
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_amount_inr_check CHECK ((amount_inr <> 0));
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_check CHECK ((((entry_type = 'INITIAL'::text) AND (amount_inr > 0) AND (correction_id IS NULL)) OR ((entry_type = 'CORRECTION_ADJUSTMENT'::text) AND (amount_inr <> 0) AND (correction_id IS NOT NULL))));
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_entry_type_check CHECK ((entry_type = ANY (ARRAY['INITIAL'::text, 'CORRECTION_ADJUSTMENT'::text])));
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_method_check CHECK ((method = ANY (ARRAY['CASH'::text, 'UPI'::text])));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_bill_number_check CHECK ((bill_number ~ '^RD-[0-9]{5,}$'::text));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_cash_paid_total_inr_check CHECK ((cash_paid_total_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_check1 CHECK ((total_received_inr = (cash_paid_total_inr + upi_paid_total_inr)));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_check2 CHECK ((total_received_inr = total_amount_inr));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_check3 CHECK ((((payment_mode = 'FULL_CASH'::text) AND (cash_paid_total_inr = total_amount_inr) AND (upi_paid_total_inr = 0)) OR ((payment_mode = 'FULL_UPI'::text) AND (cash_paid_total_inr = 0) AND (upi_paid_total_inr = total_amount_inr)) OR ((payment_mode = 'PARTIAL_CASH_UPI'::text) AND (cash_paid_total_inr > 0) AND (upi_paid_total_inr > 0) AND ((cash_paid_total_inr + upi_paid_total_inr) = total_amount_inr))));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_correction_count_check CHECK ((correction_count >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_extension_subtotal_inr_check CHECK ((extension_subtotal_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_food_subtotal_inr_check CHECK ((food_subtotal_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_has_chargeable_subtotal_check CHECK ((((initial_subtotal_inr + extension_subtotal_inr) + food_subtotal_inr) >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_initial_subtotal_nonneg_check CHECK ((initial_subtotal_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_payment_mode_check CHECK ((payment_mode = ANY (ARRAY['FULL_CASH'::text, 'FULL_UPI'::text, 'PARTIAL_CASH_UPI'::text])));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_payment_status_check CHECK ((payment_status = 'PAID'::text));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_total_amount_nonneg_chk CHECK ((total_amount_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_total_amount_sum_check CHECK ((total_amount_inr = ((initial_subtotal_inr + extension_subtotal_inr) + food_subtotal_inr)));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_total_received_nonneg_chk CHECK ((total_received_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_upi_paid_total_inr_check CHECK ((upi_paid_total_inr >= 0));
ALTER TABLE pos_bills ADD CONSTRAINT pos_bills_version_check CHECK ((version >= 1));
ALTER TABLE pos_food_categories ADD CONSTRAINT pos_food_categories_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80)));
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_category_check CHECK ((category = ANY (ARRAY['quick_bites'::text, 'beverages'::text, 'desserts'::text])));
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_item_type_check CHECK ((item_type = ANY (ARRAY['FOOD'::text, 'ADD_ON'::text])));
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_price_inr_check CHECK (((price_inr IS NULL) OR (price_inr > 0)));
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_extension_nonneg_chk CHECK (((extension_rate_inr >= 0) AND (extension_rate_inr <= 50000)));
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_hourly_nonneg_chk CHECK (((hourly_rate_inr >= 0) AND (hourly_rate_inr <= 50000)));
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_player_count_check CHECK ((player_count > 0));
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_two_hour_rate_chk CHECK (((two_hour_rate_inr IS NULL) OR ((two_hour_rate_inr >= 0) AND (two_hour_rate_inr <= 50000))));
ALTER TABLE pos_setups ADD CONSTRAINT pos_setups_category_check CHECK ((category = ANY (ARRAY['32_ps4'::text, '50_ps5'::text, '50_ps4'::text, '65_ps5'::text, 'pro_pc'::text, 'regular_pc'::text])));
ALTER TABLE pos_setups ADD CONSTRAINT pos_setups_max_players_check CHECK ((max_players > 0));
ALTER TABLE pos_setups ADD CONSTRAINT pos_setups_platform_check CHECK ((platform = ANY (ARRAY['PS4'::text, 'PS5'::text, 'PC'::text])));
ALTER TABLE rd_food_menu_audit ADD CONSTRAINT rd_food_menu_audit_actor_role_check CHECK ((actor_role = ANY (ARRAY['OWNER'::text, 'ADMIN'::text, 'FIREBASE_ACCOUNT'::text, 'SERVICE_ROLE'::text])));
ALTER TABLE rd_food_menu_audit ADD CONSTRAINT rd_food_menu_audit_entity_type_check CHECK ((entity_type = ANY (ARRAY['CATEGORY'::text, 'ITEM'::text, 'ADMIN'::text])));
ALTER TABLE rd_internal.firebase_staff_allowlist ADD CONSTRAINT firebase_staff_allowlist_account_role_check CHECK ((account_role = ANY (ARRAY['admin'::text, 'staff'::text])));
ALTER TABLE rd_internal.firebase_staff_allowlist ADD CONSTRAINT firebase_staff_allowlist_firebase_uid_check CHECK (((firebase_uid = btrim(firebase_uid)) AND ((length(firebase_uid) >= 20) AND (length(firebase_uid) <= 128))));
ALTER TABLE rd_internal.manager_authorization_audit ADD CONSTRAINT manager_authorization_audit_action_check CHECK ((action = ANY (ARRAY['PROVISIONED'::text, 'UPDATED'::text, 'DEACTIVATED'::text])));
ALTER TABLE rd_internal.manager_authorizations ADD CONSTRAINT manager_authorizations_firebase_uid_check CHECK (((length(btrim(firebase_uid)) >= 1) AND (length(btrim(firebase_uid)) <= 160)));
ALTER TABLE rd_internal.manager_authorizations ADD CONSTRAINT manager_authorizations_role_check CHECK ((role = ANY (ARRAY['OWNER'::text, 'ADMIN'::text])));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_booking_quantity_check CHECK ((booking_quantity >= 0));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_check CHECK (((quantity >= 1) AND (quantity = (booking_quantity + session_quantity))));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_check1 CHECK ((line_total_inr = (unit_price_snapshot_inr * quantity)));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_item_type_snapshot_check CHECK ((item_type_snapshot = ANY (ARRAY['FOOD'::text, 'ADD_ON'::text])));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_session_quantity_check CHECK ((session_quantity >= 0));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_source_type_snapshot_check CHECK ((source_type_snapshot = ANY (ARRAY['ADVANCE_BOOKING'::text, 'RUNNING_SESSION'::text, 'CONSOLIDATED'::text])));
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_unit_price_snapshot_inr_check CHECK ((unit_price_snapshot_inr > 0));
ALTER TABLE session_bill_print_jobs ADD CONSTRAINT session_bill_print_jobs_job_type_check CHECK ((job_type = ANY (ARRAY['AUTO_CLOSE'::text, 'MANUAL_PRINT'::text, 'MANUAL_REPRINT'::text])));
ALTER TABLE session_bill_print_jobs ADD CONSTRAINT session_bill_print_jobs_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'PRINTED'::text, 'NOT_PRINTED'::text, 'PRINT_FAILED'::text])));
ALTER TABLE session_billing_drafts ADD CONSTRAINT session_billing_drafts_booking_food_overrides_check CHECK ((jsonb_typeof(booking_food_overrides) = 'object'::text));
ALTER TABLE session_billing_drafts ADD CONSTRAINT session_billing_drafts_draft_version_check CHECK ((draft_version >= 1));
ALTER TABLE session_billing_drafts ADD CONSTRAINT session_billing_drafts_game_charge_inr_check CHECK (((game_charge_inr IS NULL) OR ((game_charge_inr >= 0) AND (game_charge_inr <= 10000000))));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_actual_played_seconds_check CHECK ((actual_played_seconds >= 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_bill_number_check CHECK ((bill_number ~ '^SB-[0-9]{5,}$'::text));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_check CHECK ((final_total_inr = (gameplay_amount_inr + food_subtotal_inr)));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_food_subtotal_inr_check CHECK ((food_subtotal_inr >= 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_gameplay_amount_inr_check CHECK ((gameplay_amount_inr >= 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_player_count_snapshot_check CHECK ((player_count_snapshot > 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_print_attempts_check CHECK ((print_attempts >= 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_print_status_check CHECK ((print_status = ANY (ARRAY['PRINTED'::text, 'NOT_PRINTED'::text, 'PRINT_FAILED'::text])));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_total_pause_seconds_snapshot_check CHECK ((total_pause_seconds_snapshot >= 0));
ALTER TABLE session_bills ADD CONSTRAINT session_bills_version_check CHECK ((version >= 1));
ALTER TABLE session_extensions ADD CONSTRAINT session_extensions_added_minutes_check CHECK ((added_minutes = ANY (ARRAY[30, 60, 90])));
ALTER TABLE session_food_order_events ADD CONSTRAINT session_food_order_events_save_mode_check CHECK ((save_mode = ANY (ARRAY['SET'::text, 'ADD'::text])));
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_item_type_snapshot_check CHECK ((item_type_snapshot = ANY (ARRAY['FOOD'::text, 'ADD_ON'::text])));
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_quantity_check CHECK (((quantity >= 1) AND (quantity <= 999)));
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_source_check CHECK ((source = 'SESSION'::text));
ALTER TABLE session_pause_intervals ADD CONSTRAINT session_pause_intervals_check CHECK (((resumed_at IS NULL) OR (resumed_at >= paused_at)));
ALTER TABLE session_pause_intervals ADD CONSTRAINT session_pause_intervals_duration_seconds_check CHECK ((duration_seconds >= 0));
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_actual_played_seconds_check CHECK ((actual_played_seconds >= 0));
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_gameplay_amount_inr_check CHECK ((gameplay_amount_inr >= 0));
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_status_check CHECK ((status = ANY (ARRAY['PENDING_PRICE_APPROVAL'::text, 'FINALIZED'::text])));
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_total_pause_seconds_snapshot_check CHECK ((total_pause_seconds_snapshot >= 0));
ALTER TABLE session_player_changes ADD CONSTRAINT session_player_changes_delta_check CHECK ((delta <> 0));
ALTER TABLE session_player_changes ADD CONSTRAINT session_player_changes_new_player_count_check CHECK ((new_player_count > 0));
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_player_count_check CHECK ((player_count > 0));
ALTER TABLE sessions ADD CONSTRAINT sessions_check CHECK ((((mode = 'OPEN_TIMER'::text) AND (current_end_time IS NULL)) OR ((mode = 'FIXED'::text) AND (current_end_time IS NOT NULL))));
ALTER TABLE sessions ADD CONSTRAINT sessions_initial_player_count_check CHECK ((initial_player_count > 0));
ALTER TABLE sessions ADD CONSTRAINT sessions_mode_check CHECK ((mode = ANY (ARRAY['FIXED'::text, 'OPEN_TIMER'::text])));
ALTER TABLE sessions ADD CONSTRAINT sessions_planned_duration_minutes_check CHECK ((planned_duration_minutes >= 0));
ALTER TABLE sessions ADD CONSTRAINT sessions_player_count_check CHECK ((player_count > 0));
ALTER TABLE sessions ADD CONSTRAINT sessions_segment_pause_seconds_check CHECK ((segment_pause_seconds >= 0));
ALTER TABLE sessions ADD CONSTRAINT sessions_start_method_check CHECK ((start_method = ANY (ARRAY['MANUAL'::text, 'AUTO'::text])));
ALTER TABLE sessions ADD CONSTRAINT sessions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'completed'::text, 'cancelled'::text])));
ALTER TABLE sessions ADD CONSTRAINT sessions_total_pause_seconds_check CHECK ((total_pause_seconds >= 0));
ALTER TABLE setup_types ADD CONSTRAINT setup_types_allowed_player_counts_check CHECK ((cardinality(allowed_player_counts) > 0));
ALTER TABLE stations ADD CONSTRAINT stations_status_check CHECK ((status = ANY (ARRAY['available'::text, 'active'::text, 'maintenance'::text])));
ALTER TABLE sync_conflicts ADD CONSTRAINT sync_conflicts_status_check CHECK ((status = ANY (ARRAY['OPEN'::text, 'RESOLVED'::text, 'DISMISSED'::text])));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_avatar_source_check CHECK ((avatar_source = ANY (ARRAY['INITIALS'::text, 'UPLOAD'::text, 'LIBRARY'::text])));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_avatar_storage_path_check CHECK (((avatar_storage_path IS NULL) OR ((avatar_storage_path !~ '(^/|(^|/)\.\.?(/|$)|//)'::text) AND (char_length(avatar_storage_path) <= 500))));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_card_theme_check CHECK ((card_theme = ANY (ARRAY['lavender'::text, 'sage'::text, 'soft_rose'::text, 'powder_blue'::text, 'warm_pearl'::text, 'muted_apricot'::text, 'deep_plum'::text, 'soft_mint'::text])));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_check CHECK ((((avatar_source <> 'UPLOAD'::text) OR (avatar_storage_path IS NOT NULL)) AND ((avatar_source <> 'LIBRARY'::text) OR (avatar_library_key IS NOT NULL))));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_full_name_check CHECK (((char_length(btrim(full_name)) >= 2) AND (char_length(btrim(full_name)) <= 100)));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_membership_duration_months_check CHECK ((membership_duration_months = ANY (ARRAY[1, 3, 6, 12])));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_membership_status_check CHECK ((membership_status = ANY (ARRAY['ACTIVE'::text, 'BLOCKED'::text, 'ARCHIVED'::text])));
ALTER TABLE wallet_members ADD CONSTRAINT wallet_members_mobile_number_check CHECK (((char_length(regexp_replace(COALESCE(mobile_number, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) >= 10) AND (char_length(regexp_replace(COALESCE(mobile_number, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) <= 15)));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_amount_inr_check CHECK ((amount_inr > 0));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_check CHECK ((((direction = 'CREDIT'::text) AND (resulting_balance_inr = (previous_balance_inr + amount_inr))) OR ((direction = 'DEBIT'::text) AND (resulting_balance_inr = (previous_balance_inr - amount_inr)))));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_direction_check CHECK ((direction = ANY (ARRAY['CREDIT'::text, 'DEBIT'::text])));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_payment_method_check CHECK (((payment_method IS NULL) OR (payment_method = ANY (ARRAY['CASH'::text, 'UPI'::text, 'WALLET'::text, 'ADJUSTMENT'::text]))));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_previous_balance_inr_check CHECK ((previous_balance_inr >= 0));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_resulting_balance_inr_check CHECK ((resulting_balance_inr >= 0));
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_transaction_type_check CHECK ((transaction_type = ANY (ARRAY['OPENING_CREDIT'::text, 'TOP_UP'::text, 'BILL_DEBIT'::text, 'REFUND'::text, 'REVERSAL'::text, 'MANUAL_ADJUSTMENT'::text])));
ALTER TABLE bookings ADD CONSTRAINT bookings_group_id_fkey FOREIGN KEY (group_id) REFERENCES booking_groups(id) ON DELETE SET NULL;
ALTER TABLE bookings ADD CONSTRAINT bookings_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE bookings ADD CONSTRAINT bookings_setup_type_id_fkey FOREIGN KEY (setup_type_id) REFERENCES setup_types(id);
ALTER TABLE bookings ADD CONSTRAINT bookings_station_id_fkey FOREIGN KEY (station_id) REFERENCES stations(id);
ALTER TABLE member_wallets ADD CONSTRAINT member_wallets_member_uuid_fkey FOREIGN KEY (member_uuid) REFERENCES wallet_members(id) ON DELETE RESTRICT;
ALTER TABLE pos_bill_correction_audit ADD CONSTRAINT pos_bill_correction_audit_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES pos_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES pos_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_food_items ADD CONSTRAINT pos_bill_food_items_food_item_id_fkey FOREIGN KEY (food_item_id) REFERENCES pos_food_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES pos_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_items ADD CONSTRAINT pos_bill_items_setup_id_fkey FOREIGN KEY (setup_id) REFERENCES pos_setups(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES pos_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_bill_payments ADD CONSTRAINT pos_bill_payments_correction_id_fkey FOREIGN KEY (correction_id) REFERENCES pos_bill_correction_audit(id) ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE pos_food_items ADD CONSTRAINT pos_food_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES pos_food_categories(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE pos_pricing_rules ADD CONSTRAINT pos_pricing_rules_setup_id_fkey FOREIGN KEY (setup_id) REFERENCES pos_setups(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES session_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE session_bill_items ADD CONSTRAINT session_bill_items_source_booking_id_fkey FOREIGN KEY (source_booking_id) REFERENCES bookings(id) ON UPDATE RESTRICT ON DELETE SET NULL;
ALTER TABLE session_bill_print_jobs ADD CONSTRAINT session_bill_print_jobs_bill_id_fkey FOREIGN KEY (bill_id) REFERENCES session_bills(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE session_billing_drafts ADD CONSTRAINT session_billing_drafts_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON UPDATE RESTRICT ON DELETE CASCADE;
ALTER TABLE session_bills ADD CONSTRAINT session_bills_booking_group_id_fkey FOREIGN KEY (booking_group_id) REFERENCES booking_groups(id) ON UPDATE RESTRICT ON DELETE SET NULL;
ALTER TABLE session_bills ADD CONSTRAINT session_bills_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON UPDATE RESTRICT ON DELETE SET NULL;
ALTER TABLE session_bills ADD CONSTRAINT session_bills_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE session_extensions ADD CONSTRAINT session_extensions_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_food_order_events ADD CONSTRAINT session_food_order_events_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON UPDATE RESTRICT ON DELETE CASCADE;
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_food_item_id_fkey FOREIGN KEY (food_item_id) REFERENCES pos_food_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE session_food_orders ADD CONSTRAINT session_food_orders_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON UPDATE RESTRICT ON DELETE CASCADE;
ALTER TABLE session_pause_intervals ADD CONSTRAINT session_pause_intervals_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_booking_group_id_fkey FOREIGN KEY (booking_group_id) REFERENCES booking_groups(id) ON DELETE SET NULL;
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE SET NULL;
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_finalized_bill_id_fkey FOREIGN KEY (finalized_bill_id) REFERENCES session_bills(id) ON DELETE SET NULL;
ALTER TABLE session_pending_food_bills ADD CONSTRAINT session_pending_food_bills_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_player_changes ADD CONSTRAINT session_player_changes_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_origin_session_id_fkey FOREIGN KEY (origin_session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_station_id_fkey FOREIGN KEY (station_id) REFERENCES stations(id);
ALTER TABLE session_pricing_segments ADD CONSTRAINT session_pricing_segments_transfer_id_fkey FOREIGN KEY (transfer_id) REFERENCES session_transfers(id) ON DELETE SET NULL;
ALTER TABLE session_transfers ADD CONSTRAINT session_transfers_from_station_id_fkey FOREIGN KEY (from_station_id) REFERENCES stations(id);
ALTER TABLE session_transfers ADD CONSTRAINT session_transfers_session_id_fkey FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE session_transfers ADD CONSTRAINT session_transfers_to_station_id_fkey FOREIGN KEY (to_station_id) REFERENCES stations(id);
ALTER TABLE sessions ADD CONSTRAINT sessions_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT sessions_group_id_fkey FOREIGN KEY (group_id) REFERENCES booking_groups(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT sessions_origin_session_id_fkey FOREIGN KEY (origin_session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT sessions_parent_session_id_fkey FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD CONSTRAINT sessions_setup_type_id_fkey FOREIGN KEY (setup_type_id) REFERENCES setup_types(id);
ALTER TABLE sessions ADD CONSTRAINT sessions_station_id_fkey FOREIGN KEY (station_id) REFERENCES stations(id);
ALTER TABLE stations ADD CONSTRAINT stations_setup_type_id_fkey FOREIGN KEY (setup_type_id) REFERENCES setup_types(id) ON UPDATE CASCADE;
ALTER TABLE sync_conflicts ADD CONSTRAINT sync_conflicts_mutation_id_fkey FOREIGN KEY (mutation_id) REFERENCES mutation_receipts(mutation_id) ON DELETE SET NULL;
ALTER TABLE wallet_member_audit ADD CONSTRAINT wallet_member_audit_member_uuid_fkey FOREIGN KEY (member_uuid) REFERENCES wallet_members(id) ON DELETE RESTRICT;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_member_uuid_fkey FOREIGN KEY (member_uuid) REFERENCES wallet_members(id) ON DELETE RESTRICT;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_wallet_id_fkey FOREIGN KEY (wallet_id) REFERENCES member_wallets(id) ON DELETE RESTRICT;

-- Indexes
CREATE INDEX pos_food_items_category_active_sort_idx ON public.pos_food_items USING btree (category_id, is_active, sort_order);
CREATE UNIQUE INDEX pos_food_categories_active_name_uq ON public.pos_food_categories USING btree (lower(btrim(name))) WHERE (is_active = true);
CREATE INDEX session_billing_drafts_updated_idx ON public.session_billing_drafts USING btree (updated_at DESC);
CREATE INDEX pos_bill_food_items_bill_id_idx ON public.pos_bill_food_items USING btree (bill_id, sort_order);
CREATE INDEX pos_bill_food_items_food_item_idx ON public.pos_bill_food_items USING btree (food_item_id, created_at DESC);
CREATE UNIQUE INDEX pos_food_items_active_name_uq ON public.pos_food_items USING btree (lower(btrim(display_name))) WHERE (is_active = true);
CREATE INDEX pos_food_items_type_active_sort_idx ON public.pos_food_items USING btree (item_type, is_active, sort_order, display_name);
CREATE INDEX idx_rd_food_menu_audit_created ON public.rd_food_menu_audit USING btree (created_at DESC);
CREATE INDEX session_food_orders_session_idx ON public.session_food_orders USING btree (session_id, created_at);
CREATE UNIQUE INDEX session_one_open_pause_interval ON public.session_pause_intervals USING btree (session_id) WHERE (resumed_at IS NULL);
CREATE UNIQUE INDEX pos_bill_items_bill_line_unique_idx ON public.pos_bill_items USING btree (bill_id, setup_id, COALESCE(product_sku, ('__legacy__'::text || setup_id)));
CREATE INDEX session_food_order_events_session_idx ON public.session_food_order_events USING btree (session_id, created_at DESC);
CREATE INDEX idx_session_transfers_session ON public.session_transfers USING btree (session_id, transferred_at);
CREATE INDEX session_bills_business_date_idx ON public.session_bills USING btree (business_date DESC, created_at DESC);
CREATE INDEX bookings_station_time_idx ON public.bookings USING btree (station_id, scheduled_start_time, scheduled_end_time) WHERE (status = ANY (ARRAY['SCHEDULED'::text, 'READY'::text, 'ACTIVE'::text]));
CREATE INDEX bookings_group_idx ON public.bookings USING btree (group_id);
CREATE INDEX bookings_status_start_idx ON public.bookings USING btree (status, scheduled_start_time);
CREATE INDEX sessions_station_status_idx ON public.sessions USING btree (station_id, status);
CREATE INDEX sessions_history_idx ON public.sessions USING btree (status, completed_at DESC NULLS LAST);
CREATE INDEX sessions_booking_idx ON public.sessions USING btree (booking_id);
CREATE INDEX session_extensions_session_idx ON public.session_extensions USING btree (session_id, created_at);
CREATE INDEX session_pause_session_idx ON public.session_pause_intervals USING btree (session_id, paused_at);
CREATE INDEX session_player_changes_session_idx ON public.session_player_changes USING btree (session_id, changed_at);
CREATE INDEX mutation_receipts_entity_idx ON public.mutation_receipts USING btree (entity_type, entity_id, applied_at DESC);
CREATE INDEX sync_conflicts_status_idx ON public.sync_conflicts USING btree (status, created_at DESC);
CREATE INDEX backup_events_ready_idx ON public.backup_events USING btree (status, event_at, created_at);
CREATE INDEX session_bills_bill_number_idx ON public.session_bills USING btree (bill_number);
CREATE UNIQUE INDEX session_bills_group_booking_food_uniq ON public.session_bills USING btree (booking_group_id) WHERE ((booking_food_claimed = true) AND (booking_group_id IS NOT NULL));
CREATE INDEX session_bill_items_bill_idx ON public.session_bill_items USING btree (bill_id, sort_order);
CREATE INDEX operational_events_entity_idx ON public.operational_events USING btree (entity_type, entity_id, occurred_at DESC);
CREATE INDEX operational_events_mutation_idx ON public.operational_events USING btree (mutation_id);
CREATE UNIQUE INDEX session_bill_auto_print_once_uniq ON public.session_bill_print_jobs USING btree (bill_id) WHERE (job_type = 'AUTO_CLOSE'::text);
CREATE INDEX session_bill_print_jobs_bill_idx ON public.session_bill_print_jobs USING btree (bill_id, created_at DESC);
CREATE INDEX idx_booking_groups_date_token ON public.booking_groups USING btree (business_date, token_number);
CREATE INDEX idx_bookings_date_token ON public.bookings USING btree (business_date, token_number);
CREATE INDEX idx_sessions_date_token ON public.sessions USING btree (business_date, token_number);
CREATE INDEX idx_wallet_members_normalized_name ON public.wallet_members USING btree (normalized_full_name);
CREATE INDEX idx_session_pending_food_bills_status_updated ON public.session_pending_food_bills USING btree (status, updated_at DESC);
CREATE INDEX idx_wallet_members_normalized_gamer_tag ON public.wallet_members USING btree (normalized_gamer_tag);
CREATE INDEX idx_wallet_members_member_id_lower ON public.wallet_members USING btree (lower(member_id));
CREATE INDEX idx_wallet_members_normalized_mobile ON public.wallet_members USING btree (normalized_mobile_number);
CREATE INDEX idx_wallet_members_expiry ON public.wallet_members USING btree (expires_at);
CREATE INDEX idx_wallet_members_status_created ON public.wallet_members USING btree (membership_status, created_at DESC);
CREATE INDEX idx_sessions_history_effective_ts ON public.sessions USING btree (COALESCE(final_end_time, completed_at, updated_at, actual_start_time, created_at) DESC, id DESC) WHERE (status = ANY (ARRAY['completed'::text, 'cancelled'::text]));
CREATE INDEX idx_sessions_history_business_date ON public.sessions USING btree (business_date DESC, completed_at DESC NULLS LAST, id DESC) WHERE (status = ANY (ARRAY['completed'::text, 'cancelled'::text]));
CREATE INDEX idx_bookings_cancelled_effective_ts ON public.bookings USING btree (COALESCE(cancelled_at, updated_at, created_at, scheduled_start_time) DESC, id DESC) WHERE (status = 'CANCELLED'::text);
CREATE INDEX idx_bookings_history_cancelled_date ON public.bookings USING btree (business_date DESC, updated_at DESC, id DESC) WHERE (status = 'CANCELLED'::text);
CREATE UNIQUE INDEX idx_operational_events_unique_session_ended ON public.operational_events USING btree (entity_id) WHERE (event_type = 'SESSION_ENDED'::text);
CREATE INDEX idx_member_wallets_status ON public.member_wallets USING btree (wallet_status);
CREATE INDEX idx_wallet_transactions_member_created ON public.wallet_transactions USING btree (member_uuid, created_at DESC);
CREATE INDEX idx_wallet_transactions_wallet_created ON public.wallet_transactions USING btree (wallet_id, created_at DESC);
CREATE INDEX idx_wallet_transactions_source ON public.wallet_transactions USING btree (source_type, source_id);
CREATE INDEX pos_pricing_rules_setup_active_idx ON public.pos_pricing_rules USING btree (setup_id, player_count) WHERE (is_active = true);
CREATE INDEX pos_bills_business_date_created_idx ON public.pos_bills USING btree (business_date DESC, created_at DESC);
CREATE INDEX pos_bills_payment_mode_idx ON public.pos_bills USING btree (payment_mode, business_date DESC);
CREATE INDEX pos_bills_bill_number_idx ON public.pos_bills USING btree (bill_number);
CREATE INDEX idx_wallet_member_audit_member_created ON public.wallet_member_audit USING btree (member_uuid, created_at DESC);
CREATE INDEX idx_rd_internal_manager_audit_created ON rd_internal.manager_authorization_audit USING btree (created_at DESC);
CREATE INDEX pos_bill_items_bill_id_idx ON public.pos_bill_items USING btree (bill_id, sort_order);
CREATE INDEX pos_bill_items_setup_id_idx ON public.pos_bill_items USING btree (setup_id, created_at DESC);
CREATE INDEX pos_bill_payments_bill_idx ON public.pos_bill_payments USING btree (bill_id, recorded_at);
CREATE INDEX pos_bill_payments_method_date_idx ON public.pos_bill_payments USING btree (method, recorded_at DESC);
CREATE INDEX pos_bill_correction_audit_bill_idx ON public.pos_bill_correction_audit USING btree (bill_id, corrected_at DESC);
CREATE INDEX idx_sessions_origin_session ON public.sessions USING btree (origin_session_id) WHERE (origin_session_id IS NOT NULL);
CREATE INDEX idx_sessions_group_id ON public.sessions USING btree (group_id) WHERE (group_id IS NOT NULL);
CREATE INDEX pos_bill_deletion_audit_date_idx ON public.pos_bill_deletion_audit USING btree (deleted_at DESC, business_date DESC);
CREATE INDEX pos_mutation_receipts_entity_idx ON public.pos_mutation_receipts USING btree (entity_id, applied_at DESC);
CREATE INDEX idx_session_transfers_source_session ON public.session_transfers USING btree (source_session_id) WHERE (source_session_id IS NOT NULL);
CREATE INDEX idx_session_transfers_target_session ON public.session_transfers USING btree (target_session_id) WHERE (target_session_id IS NOT NULL);
CREATE INDEX idx_session_pricing_segments_session ON public.session_pricing_segments USING btree (session_id, started_at);
CREATE UNIQUE INDEX uq_wallet_manual_upi_reference ON public.wallet_transactions USING btree (payment_reference) WHERE ((payment_method = 'UPI'::text) AND (source_type = 'MANUAL_TOP_UP'::text) AND (payment_reference IS NOT NULL));

INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('pc_pro', 'PC Arena • Pro', 'PC', '2026-09-15T05:19:12.447729+00:00', '2026-09-15T05:19:12.447729+00:00', '27"', ARRAY[1]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('pc_reg', 'PC Arena • Regular', 'PC', '2026-09-15T05:19:12.447729+00:00', '2026-09-15T05:19:12.447729+00:00', '27"', ARRAY[1]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('tv32_ps4', '32" TV • PS4', 'PS4', '2026-09-15T05:19:12.447729+00:00', '2026-09-15T05:19:12.447729+00:00', '32"', ARRAY[1]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('tv50_ps4', '50" TV • PS4', 'PS4', '2026-12-25T13:35:01.650985+00:00', '2026-12-25T13:35:01.650985+00:00', '50"', ARRAY[1,2]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('tv50_ps5', '50" TV • PS5', 'PS5', '2026-09-15T05:19:12.447729+00:00', '2026-09-15T05:19:12.447729+00:00', '50"', ARRAY[1,2]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.setup_types (id, title, platform, created_at, updated_at, display_size, allowed_player_counts) VALUES ('tv65_ps5', '65" TV • PS5', 'PS5', '2026-09-15T05:19:12.447729+00:00', '2026-09-15T05:19:12.447729+00:00', '65"', ARRAY[1,2,3,4]::int2[]) ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('32-ps4-a', '32 A PS4', NULL, 'CONSOLE', 'A', 'available', '32_ps4', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv32_ps4') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('32-ps4-b', '32 B PS4', NULL, 'CONSOLE', 'B', 'available', '32_ps4', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv32_ps4') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('32-ps4-c', '32 C PS4', NULL, 'CONSOLE', 'C', 'available', '32_ps4', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv32_ps4') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('32-ps4-d', '50 C PS4', NULL, 'CONSOLE', 'C', 'available', '50_ps4', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv50_ps4') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('50-ps5-a', '50 A PS5', NULL, 'CONSOLE', 'A', 'available', '50_ps5', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv50_ps5') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('50-ps5-b', '50 B PS5', NULL, 'CONSOLE', 'B', 'available', '50_ps5', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv50_ps5') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('65-ps5-a', '65 A PS5', NULL, 'CONSOLE', 'A', 'available', '65_ps5', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv65_ps5') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('65-ps5-b', '65 B PS5', NULL, 'CONSOLE', 'B', 'available', '65_ps5', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'tv65_ps5') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-01', 'PRO PC 01', 'PRO', 'PC', '01', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_pro') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-02', 'PRO PC 02', 'PRO', 'PC', '02', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_pro') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-03', 'PC 03', 'REG', 'PC', '03', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-04', 'PC 04', 'REG', 'PC', '04', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-05', 'PC 05', 'REG', 'PC', '05', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-06', 'PC 06', 'REG', 'PC', '06', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-07', 'PC 07', 'REG', 'PC', '07', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.stations (id, name, tier, type, label, status, category, created_at, updated_at, setup_type_id) VALUES ('pc-08', 'PC 08', 'REG', 'PC', '08', 'available', 'pc', '2026-09-15T05:19:12.447729+00:00', '2026-12-26T13:08:28.444269+00:00', 'pc_reg') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('32-A', '32_ps4', 'PS4', TRUE, '2026-12-11T18:49:45.819841+00:00', '32-A', 1, '2026-12-11T18:49:45.819841+00:00', 1, '32-A', '32-inch PS4') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('32-B', '32_ps4', 'PS4', TRUE, '2026-12-11T18:49:45.819841+00:00', '32-B', 2, '2026-12-11T18:49:45.819841+00:00', 1, '32-B', '32-inch PS4') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('32-C', '32_ps4', 'PS4', TRUE, '2026-12-11T18:49:45.819841+00:00', '32-C', 3, '2026-12-11T18:49:45.819841+00:00', 1, '32-C', '32-inch PS4') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('50-A', '50_ps5', 'PS5', TRUE, '2026-12-11T18:49:45.819841+00:00', '50-A', 4, '2026-12-11T18:49:45.819841+00:00', 2, '50-A', '50-inch PS5') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('50-B', '50_ps5', 'PS5', TRUE, '2026-12-11T18:49:45.819841+00:00', '50-B', 5, '2026-12-11T18:49:45.819841+00:00', 2, '50-B', '50-inch PS5') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('50-C', '50_ps4', 'PS4', TRUE, '2026-12-11T18:49:45.819841+00:00', '50-C', 6, '2026-12-11T18:49:45.819841+00:00', 2, '50-C', '50-inch PS4') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('65-A', '65_ps5', 'PS5', TRUE, '2026-12-11T18:49:45.819841+00:00', '65-A', 7, '2026-12-11T18:49:45.819841+00:00', 4, '65-A', '65-inch PS5') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('65-B', '65_ps5', 'PS5', TRUE, '2026-12-11T18:49:45.819841+00:00', '65-B', 8, '2026-12-11T18:49:45.819841+00:00', 4, '65-B', '65-inch PS5') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('Pro-01', 'pro_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'Pro-01', 9, '2026-12-11T18:49:45.819841+00:00', 1, 'Pro-01', 'Pro PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('Pro-02', 'pro_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'Pro-02', 10, '2026-12-11T18:49:45.819841+00:00', 1, 'Pro-02', 'Pro PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-01', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-01', 11, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-01', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-02', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-02', 12, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-02', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-03', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-03', 13, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-03', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-04', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-04', 14, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-04', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-05', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-05', 15, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-05', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_setups (id, category, platform, is_active, created_at, setup_code, sort_order, updated_at, max_players, display_name, category_label) VALUES ('PC-06', 'regular_pc', 'PC', TRUE, '2026-12-11T18:49:45.819841+00:00', 'PC-06', 16, '2026-12-11T18:49:45.819841+00:00', 1, 'PC-06', 'Regular PC') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-32-A-1p', '32-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-32-B-1p', '32-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-32-C-1p', '32-C', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-A-1p', '50-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 130, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":70,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":130,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 70) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-A-2p', '50-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 2, 220, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":120,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":220,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 120) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-B-1p', '50-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 130, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":70,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":130,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 70) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-B-2p', '50-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 2, 220, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":120,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":220,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 120) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-C-1p', '50-C', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 120, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":60,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":120,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 60) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-50-C-2p', '50-C', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 2, 200, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":100,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":200,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 100) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-A-1p', '65-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 200, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":100,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":200,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 100) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-A-2p', '65-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 2, 250, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":130,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":250,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 130) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-A-3p', '65-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 3, 300, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":150,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":300,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 150) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-A-4p', '65-A', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 4, 400, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":200,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":400,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 200) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-B-1p', '65-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 200, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":100,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":200,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 100) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-B-2p', '65-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 2, 250, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":130,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":250,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 130) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-B-3p', '65-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 3, 300, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":150,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":300,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 150) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-65-B-4p', '65-B', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 4, 400, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":200,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":400,"sortOrder":2,"durationMinutes":60}]'::jsonb, NULL, 200) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-01-1p', 'PC-01', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-02-1p', 'PC-02', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-03-1p', 'PC-03', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-04-1p', 'PC-04', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-05-1p', 'PC-05', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-PC-06-1p', 'PC-06', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 100, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":50,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":100,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":200,"sortOrder":3,"durationMinutes":120}]'::jsonb, 200, 50) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-Pro-01-1p', 'Pro-01', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 130, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":70,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":130,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":260,"sortOrder":3,"durationMinutes":120}]'::jsonb, 260, 70) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_pricing_rules (id, setup_id, is_active, created_at, updated_at, player_count, hourly_rate_inr, duration_options, two_hour_rate_inr, extension_rate_inr) VALUES ('pos-rule-Pro-02-1p', 'Pro-02', TRUE, '2026-12-11T18:49:45.819841+00:00', '2026-12-25T13:35:05.184233+00:00', 1, 130, '[{"id":"dur-30m","label":"30 Minutes","isActive":true,"priceInr":70,"sortOrder":1,"durationMinutes":30},{"id":"dur-60m","label":"1 Hour","isActive":true,"priceInr":130,"sortOrder":2,"durationMinutes":60},{"id":"dur-120m","label":"2 Hours","isActive":true,"priceInr":260,"sortOrder":3,"durationMinutes":120}]'::jsonb, 260, 70) ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('sandwiches', 'Sandwiches', TRUE, '2026-12-12T13:15:00.847113+00:00', 1, '2026-12-12T17:04:45.57944+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('milkshakes_beverages', 'Milkshakes & Beverages', TRUE, '2026-12-12T13:15:00.847113+00:00', 2, '2026-12-12T17:04:45.893388+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('noodles', 'Noodles', TRUE, '2026-12-12T13:15:00.847113+00:00', 3, '2026-12-12T13:15:00.847113+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('snacks_chaat', 'Snacks & Chaat', TRUE, '2026-12-12T13:15:00.847113+00:00', 4, '2026-12-12T13:15:00.847113+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('extra_add_ons', 'Extra Add-ons', TRUE, '2026-12-12T13:15:00.847113+00:00', 5, '2026-12-12T13:15:00.847113+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_categories (id, name, is_active, created_at, sort_order, updated_at) VALUES ('legacy_archived', 'Archived Legacy Items', FALSE, '2026-12-12T13:15:00.847113+00:00', 99, '2026-12-12T13:15:00.847113+00:00') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('strawberry_shake', 'STRAWBERRY-SHAKE', 'beverages', TRUE, 'FOOD', 80, '2026-12-12T13:15:00.847113+00:00', 1, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Strawberry Shake', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('chocolate_shake', 'CHOCOLATE-SHAKE', 'beverages', TRUE, 'FOOD', 80, '2026-12-12T13:15:00.847113+00:00', 2, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Chocolate Shake', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('oreo_shake', 'OREO-SHAKE', 'beverages', TRUE, 'FOOD', 80, '2026-12-12T13:15:00.847113+00:00', 3, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Oreo Shake', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('kulhad_pizza', 'KULHAD-PIZZA', 'quick_bites', FALSE, 'FOOD', NULL, '2026-12-12T11:58:59.145211+00:00', 4, '2026-12-12T13:15:00.847113+00:00', 'legacy_archived', 'Kulhad Pizza', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('cold_coffee', 'COLD-COFFEE', 'beverages', TRUE, 'FOOD', 80, '2026-12-12T11:58:59.145211+00:00', 4, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Cold Coffee', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('pasta', 'PASTA', 'quick_bites', FALSE, 'FOOD', NULL, '2026-12-12T11:58:59.145211+00:00', 5, '2026-12-12T13:15:00.847113+00:00', 'legacy_archived', 'Pasta', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('hot_coffee', 'HOT-COFFEE', 'beverages', TRUE, 'FOOD', 50, '2026-12-12T11:58:59.145211+00:00', 5, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Hot Coffee', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('kulhad_tea', 'KULHAD-TEA', 'beverages', TRUE, 'FOOD', 50, '2026-12-12T13:15:00.847113+00:00', 6, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Kulhad Tea', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('masala_khakhra', 'MASALA-KHAKHRA', 'quick_bites', FALSE, 'FOOD', NULL, '2026-12-12T11:58:59.145211+00:00', 6, '2026-12-12T13:15:00.847113+00:00', 'legacy_archived', 'Masala Khakhra', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('cheese_toast', 'CHEESE-TOAST', 'quick_bites', TRUE, 'FOOD', 110, '2026-12-12T13:15:00.847113+00:00', 7, '2026-12-12T17:04:45.57944+00:00', 'sandwiches', 'Cheese Toast', 'Sandwiches') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('jam_cheese_toast', 'JAM-CHEESE-TOAST', 'quick_bites', TRUE, 'FOOD', 140, '2026-12-12T13:15:00.847113+00:00', 8, '2026-12-12T17:04:45.57944+00:00', 'sandwiches', 'Jam Cheese Toast', 'Sandwiches') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('chocolate_cheese_toast', 'CHOCOLATE-CHEESE-TOAST', 'quick_bites', TRUE, 'FOOD', 140, '2026-12-12T13:15:00.847113+00:00', 9, '2026-12-12T17:04:45.57944+00:00', 'sandwiches', 'Chocolate Cheese Toast', 'Sandwiches') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('milkshakes', 'MILKSHAKES', 'beverages', FALSE, 'FOOD', NULL, '2026-12-12T11:58:59.145211+00:00', 9, '2026-12-12T17:04:45.893388+00:00', 'milkshakes_beverages', 'Milkshakes', 'Milkshakes & Beverages') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('cupcake', 'CUPCAKE', 'desserts', FALSE, 'FOOD', NULL, '2026-12-12T11:58:59.145211+00:00', 10, '2026-12-12T13:15:00.847113+00:00', 'legacy_archived', 'Cupcake', 'Desserts') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('chilli_cheese_toast', 'CHILLI-CHEESE-TOAST', 'quick_bites', TRUE, 'FOOD', 140, '2026-12-12T13:15:00.847113+00:00', 10, '2026-12-12T17:04:45.57944+00:00', 'sandwiches', 'Chilli Cheese Toast', 'Sandwiches') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('maggi', 'MAGGI', 'quick_bites', TRUE, 'FOOD', 80, '2026-12-12T11:58:59.145211+00:00', 11, '2026-12-12T13:15:00.847113+00:00', 'noodles', 'Maggi', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('vegetable_maggi', 'VEGETABLE-MAGGI', 'quick_bites', TRUE, 'FOOD', 100, '2026-12-12T13:15:00.847113+00:00', 12, '2026-12-12T13:15:00.847113+00:00', 'noodles', 'Vegetable Maggi', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('masala_khichiya', 'MASALA-KHICHIYA', 'quick_bites', TRUE, 'FOOD', 70, '2026-12-12T13:15:00.847113+00:00', 13, '2026-12-12T13:15:00.847113+00:00', 'snacks_chaat', 'Masala Khichiya', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('sweet_corn', 'SWEET-CORN', 'quick_bites', TRUE, 'FOOD', 80, '2026-12-12T11:58:59.145211+00:00', 14, '2026-12-12T13:15:00.847113+00:00', 'snacks_chaat', 'Sweet Corn', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('tandoori_sweet_corn', 'TANDOORI-SWEET-CORN', 'quick_bites', TRUE, 'FOOD', 110, '2026-12-12T13:15:00.847113+00:00', 15, '2026-12-12T13:15:00.847113+00:00', 'snacks_chaat', 'Tandoori Sweet Corn', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('chinese_bhel', 'CHINESE-BHEL', 'quick_bites', TRUE, 'FOOD', 110, '2026-12-12T11:58:59.145211+00:00', 16, '2026-12-12T13:15:00.847113+00:00', 'snacks_chaat', 'Chinese Bhel', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('butter', 'BUTTER', 'quick_bites', TRUE, 'ADD_ON', 30, '2026-12-12T13:15:00.847113+00:00', 17, '2026-12-12T13:15:00.847113+00:00', 'extra_add_ons', 'Butter', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('crush_cheese', 'CRUSH-CHEESE', 'quick_bites', TRUE, 'ADD_ON', 30, '2026-12-12T13:15:00.847113+00:00', 18, '2026-12-12T13:15:00.847113+00:00', 'extra_add_ons', 'Crush Cheese', 'Quick Bites') ON CONFLICT DO NOTHING;
INSERT INTO public.pos_food_items (id, code, category, is_active, item_type, price_inr, created_at, sort_order, updated_at, category_id, display_name, category_label) VALUES ('melted_cheese', 'MELTED-CHEESE', 'quick_bites', TRUE, 'ADD_ON', 30, '2026-12-12T13:15:00.847113+00:00', 19, '2026-12-12T13:15:00.847113+00:00', 'extra_add_ons', 'Melted Cheese', 'Quick Bites') ON CONFLICT DO NOTHING;

-- Functions
SET LOCAL check_function_bodies = off;
-- public.is_rd_firebase_admin() secdef=false config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION public.is_rd_firebase_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select rd_internal.is_rd_firebase_admin();
$function$;
-- public.is_rd_firebase_staff() secdef=false config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION public.is_rd_firebase_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select rd_internal.is_rd_firebase_staff();
$function$;
-- public.rd_apply_mutation(p_operation text, p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_apply_mutation(p_operation text, p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_now timestamptz := now();
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_duration integer;
  v_session public.sessions%rowtype;
  v_session_close timestamptz;
  v_effective_end timestamptz;
  v_hard_end timestamptz;
  v_lock_station_ids text[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or coalesce(nullif(trim(auth.jwt()->>'sub'), ''), '') = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  v_booking_id := nullif(btrim(coalesce(v_payload->>'bookingId', '')), '');
  v_group_id := nullif(btrim(coalesce(v_payload->>'groupId', '')), '');

  with raw_station_ids as (
    select nullif(btrim(coalesce(v_payload->>'stationId', '')), '') as station_id
    union all
    select nullif(btrim(coalesce(v_payload->>'targetStationId', '')), '') as station_id
    union all
    select nullif(btrim(val), '') as station_id
    from jsonb_array_elements_text(
      case
        when jsonb_typeof(v_payload->'groupStationIds') = 'array' then v_payload->'groupStationIds'
        else '[]'::jsonb
      end
    ) as val
    union all
    select s.station_id
    from public.sessions s
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.sessions s
    join public.bookings b on b.id = s.booking_id
    where v_session_id is not null and s.id = v_session_id
    union all
    select b.station_id
    from public.bookings b
    where v_booking_id is not null and b.id = v_booking_id
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'assignments') = 'array' then v_payload->'assignments'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select nullif(btrim(coalesce(elem->>'stationId', '')), '') as station_id
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_payload->'destinations') = 'array' then v_payload->'destinations'
        else '[]'::jsonb
      end
    ) as elem
    union all
    select b.station_id
    from public.bookings b
    where p_operation = 'reschedule_booking_group'
      and v_group_id is not null
      and b.group_id = v_group_id
  )
  select array_agg(distinct station_id order by station_id asc)
  into v_lock_station_ids
  from raw_station_ids
  where station_id is not null;

  if array_length(v_lock_station_ids, 1) is not null then
    perform 1
    from public.stations st
    where st.id = any(v_lock_station_ids)
    order by st.id asc
    for update;
  end if;

  if p_operation = 'edit_session_start_time' then
    return public.rd_edit_session_start_time(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation in ('change_player_count', 'change_players') then
    return public.rd_change_session_player_count(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'transfer_session_group' then
    return public.rd_transfer_session_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'start_booking' then
    return public.rd_start_booking_locked_window(v_payload, p_mutation_id, p_client_timestamp);
  end if;
  if p_operation = 'reschedule_booking_group' then
    return public.rd_reschedule_booking_group(v_payload, p_mutation_id, p_client_timestamp);
  end if;

  -- Sanity range check [10..300]m; authoritative 30m-step vs short-gap + 5-min buffer
  -- rules are enforced under station locks inside rd_apply_mutation_core.
  if p_operation in ('create_booking', 'update_booking', 'reschedule_booking', 'transfer_booking')
    and nullif(v_payload->>'durationMinutes', '') is not null then
    v_duration := (v_payload->>'durationMinutes')::integer;
    if v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;
  end if;

  if p_operation in ('create_booking', 'update_booking') then
    perform public.rd_enforce_booking_food_pricing_guard(p_operation, v_payload, p_mutation_id);
  end if;

  if p_operation = 'end_session'
     and coalesce((v_payload->>'allowUnbilledFoodAutoClose')::boolean, false) then
    select * into v_session
    from public.sessions
    where id = v_session_id;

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
    v_payload,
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
-- public.rd_apply_mutation_core(p_operation text, p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_apply_mutation_core(p_operation text, p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor text := coalesce(nullif(auth.jwt()->>'sub', ''), case when auth.role() = 'service_role' then 'service_role' else '' end);
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_result jsonb;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_booking public.bookings%rowtype;
  v_session public.sessions%rowtype;
  v_now timestamptz := now();
  v_start timestamptz;
  v_end timestamptz;
  v_close timestamptz;
  v_duration integer;
  v_player_count integer;
  v_allowed smallint[];
  v_session_id text;
  v_booking_id text;
  v_group_id text;
  v_target_station_id text;
  v_other_booking public.bookings%rowtype;
  v_pause_seconds integer;
  v_added_minutes integer;
  v_new_count integer;
  v_mode text;
  v_customer_name text;
  v_customer_phone text;
  v_conflict jsonb;
  v_item jsonb;
  v_created_bookings jsonb := '[]'::jsonb;
  v_event_type text;
  v_token_number integer;
  v_token_display text;
  v_business_date date;
  v_is_short_gap boolean := false;
  v_group_station_ids text[];
  v_food_items jsonb := '[]'::jsonb;
  v_payment_status text := 'UNPAID';
  v_paid_amount_inr integer := null;
  v_schedule_or_station_changed boolean := false;
  v_profile_id text;
  v_layout_mode text;
  v_entity_type text;
  v_entity_id text;
begin
  if auth.role() <> 'service_role' and (not public.is_rd_firebase_staff() or v_actor = '') then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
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

  -- Authoritatively auto-end any sessions that finished their 10-minute grace or reached 11:30 PM
  perform public.rd_auto_end_midnight_sessions();

  if p_operation = 'create_session' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then
      raise exception 'stationId is required.';
    end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Station % is under maintenance.', v_station.name; end if;
    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused')) then
      raise exception 'Station % is already in an active session.', v_station.name;
    end if;
    select * into v_setup from public.setup_types where id = coalesce(nullif(p_payload->>'setupTypeId', ''), v_station.setup_type_id);
    if not found then raise exception 'Setup type not found.'; end if;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % is not supported for %.', v_player_count, v_station.name;
    end if;
    v_mode := case when upper(coalesce(p_payload->>'mode', 'FIXED')) = 'OPEN_TIMER' then 'OPEN_TIMER' else 'FIXED' end;
    v_duration := case when v_mode = 'OPEN_TIMER' then 0 else coalesce((p_payload->>'plannedDurationMinutes')::integer, 60) end;

    v_start := v_now;
    v_is_short_gap := coalesce((p_payload->>'isShortGap')::boolean, false);

    if v_mode = 'FIXED' then
      if (v_duration < 60 or mod(v_duration, 30) <> 0) then
        if v_duration < 10 or v_duration > 300 then
          raise exception 'Session duration must be at least 10 minutes and cannot exceed 5 hours.';
        end if;

        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from nullif(p_payload->>'bookingId', '')
          and scheduled_start_time >= v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Session duration (% minutes) below 60m is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_start + make_interval(mins => v_duration) + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap session exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      elsif v_duration > 300 then
        raise exception 'Initial session duration cannot exceed 5 hours.';
      end if;
    end if;

    v_start := v_now;
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' then
      raise exception 'Session cannot start before operating hours (10:00 AM).';
    end if;
    if v_start >= v_close then raise exception 'Session cannot start at or after closing time (11:30 PM).'; end if;

    if v_mode = 'OPEN_TIMER' and (v_start + interval '10 minutes') > v_close then
      raise exception 'Open Timer cannot be started within 10 minutes of 11:30 PM closing time.';
    end if;

    v_end := case when v_mode = 'FIXED' then v_start + make_interval(mins => v_duration) else null end;
    if v_end is not null and v_end > v_close then raise exception 'Session cannot extend beyond closing time (11:30 PM).'; end if;

    if v_end is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from nullif(p_payload->>'bookingId', '')
        and scheduled_start_time < (v_end + case when v_is_short_gap then interval '5 minutes' else interval '1 minute' end)
        and scheduled_end_time > v_start
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Session overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    if v_mode = 'OPEN_TIMER' and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and scheduled_start_time >= v_start
        and scheduled_start_time <= v_close
      order by scheduled_start_time asc limit 1;

      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'SESSION_VS_BOOKING',
          jsonb_build_object('id', 'pending', 'type', 'SESSION', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'mode', 'OPEN_TIMER', 'playerCount', v_player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_other_booking.scheduled_start_time - v_start)) / 60)::integer),
          format('Station %s has an upcoming booking at %s (%s). Open Timer is not permitted on this setup.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name)
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', null, 'SESSION_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', format('Station %s has an upcoming booking at %s (%s). Open Timer cannot be started.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), v_other_booking.customer_name), 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    v_customer_name := coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer');
    v_customer_phone := nullif(btrim(p_payload->>'customerPhone'), '');
    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if nullif(p_payload->>'bookingId', '') is not null then
      select * into v_other_booking from public.bookings where id = p_payload->>'bookingId';
      if found then
        v_token_number := v_other_booking.token_number;
        v_token_display := v_other_booking.token_display;
        v_business_date := coalesce(v_other_booking.business_date, v_business_date);
      end if;
      if v_token_number is null then
        select token_num, token_disp into v_token_number, v_token_display
        from public.rd_get_or_create_group_token(coalesce(v_group_id, v_other_booking.group_id), v_business_date);
        if v_other_booking.id is not null then
          update public.bookings set token_number = v_token_number, token_display = v_token_display, business_date = v_business_date where id = v_other_booking.id;
        end if;
      end if;
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);
    end if;

    if v_group_id is not null then
      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), v_customer_name),
        v_customer_name,
        v_customer_phone,
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    end if;

    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method,
      token_number, token_display, business_date
    ) values (
      v_session_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count, v_player_count,
      v_mode, v_duration, v_start, v_end, v_start, v_end,
      v_customer_name, v_customer_phone, nullif(p_payload->>'bookingId', ''), v_group_id, 'MANUAL',
      v_token_number, v_token_display, v_business_date
    );
    if nullif(p_payload->>'bookingId', '') is not null then
      update public.bookings set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_start, start_method = 'MANUAL', version = version + 1 where id = p_payload->>'bookingId';
    end if;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id));
    v_event_type := 'SESSION_STARTED';

  elsif p_operation = 'pause_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status = 'paused' then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      if v_session.status <> 'active' then raise exception 'Cannot pause session with status %.', v_session.status; end if;
      insert into public.session_pause_intervals (id, session_id, paused_at)
      values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_now);
      update public.sessions set is_paused = true, current_pause_start = v_now, status = 'paused', version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'SESSION_PAUSED';
    end if;

  elsif p_operation = 'resume_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if not v_session.is_paused or v_session.current_pause_start is null then raise exception 'Session is not currently paused.'; end if;
    v_pause_seconds := greatest(1, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
    v_end := case when v_session.mode = 'FIXED' then v_session.current_end_time + make_interval(secs => v_pause_seconds) else null end;
    update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
    update public.sessions
      set is_paused = false, current_pause_start = null, total_pause_seconds = total_pause_seconds + v_pause_seconds,
          current_end_time = v_end, end_time = v_end, status = 'active', version = version + 1
      where id = v_session.id;
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_RESUMED';

  elsif p_operation = 'extend_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.mode = 'OPEN_TIMER' then raise exception 'Cannot extend an Open Timer session.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot extend session with status %.', v_session.status; end if;
    v_added_minutes := (p_payload->>'addedMinutes')::integer;
    if v_added_minutes not in (30, 60, 90) then raise exception 'Extensions must be 30, 60, or 90 minutes.'; end if;
    if (v_session.planned_duration_minutes + v_added_minutes) > 300 then
      raise exception 'Total session duration cannot exceed 300 minutes (5 hours).';
    end if;

    v_end := v_session.current_end_time + make_interval(mins => v_added_minutes);
    v_close := (((v_session.actual_start_time at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_end > v_close then raise exception 'Extension cannot extend session beyond closing time (11:30 PM).'; end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_session.station_id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_end + interval '1 minute')
        and scheduled_end_time > v_session.current_end_time
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_session.station_id, 'EXTENSION_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_session.station_id, 'startTime', v_session.actual_start_time, 'endTime', v_end),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time),
          greatest(0, floor(extract(epoch from (v_end - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Extension overlaps upcoming booking at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Extension overlaps an upcoming booking.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_extensions (id, session_id, added_minutes)
    values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_added_minutes);

    update public.sessions
    set planned_duration_minutes = planned_duration_minutes + v_added_minutes,
        current_end_time = v_end,
        end_time = v_end,
        version = version + 1
    where id = v_session.id;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_EXTENDED';

  elsif p_operation in ('change_player_count', 'change_players') then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot change player count of inactive session.'; end if;
    select * into v_setup from public.setup_types where id = v_session.setup_type_id;
    v_new_count := coalesce(
      nullif(p_payload->>'newPlayerCount', '')::integer,
      v_session.player_count + coalesce(nullif(p_payload->>'delta', '')::integer, 0)
    );
    if v_new_count is null or not (v_new_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count % not supported for this setup.', coalesce(v_new_count::text, '<null>');
    end if;
    if v_new_count = v_session.player_count then
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    else
      insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
      values ('spc_' || replace(gen_random_uuid()::text, '-', ''), v_session.id, v_new_count - v_session.player_count, v_new_count, v_now);
      update public.sessions set player_count = v_new_count, version = version + 1 where id = v_session.id;
      v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
      v_event_type := 'PLAYER_COUNT_CHANGED';
    end if;

  elsif p_operation = 'transfer_session' then
    select * into v_session from public.sessions where id = p_payload->>'sessionId' for update;
    if not found then raise exception 'Session not found.'; end if;
    if v_session.status not in ('active', 'paused') then raise exception 'Cannot transfer session with status %.', v_session.status; end if;

    v_target_station_id := nullif(p_payload->>'targetStationId', '');
    if v_target_station_id is null then raise exception 'targetStationId is required.'; end if;
    if v_target_station_id = v_session.station_id then raise exception 'Cannot transfer to the same station.'; end if;

    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Target station % not found.', v_target_station_id; end if;
    if v_station.status = 'maintenance' then raise exception 'Target station % is under maintenance.', v_station.name; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_session.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Session player count (% players) exceeds target setup capacity.', v_session.player_count;
    end if;

    if exists (select 1 from public.sessions where station_id = v_station.id and status in ('active', 'paused') and id <> v_session.id) then
      raise exception 'Target station % already has an active session.', v_station.name;
    end if;

    if v_session.mode = 'FIXED' and v_session.current_end_time is not null and not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and status in ('SCHEDULED', 'READY')
        and id is distinct from v_session.booking_id
        and scheduled_start_time < (v_session.current_end_time + interval '1 minute')
        and scheduled_end_time > v_now
      order by scheduled_start_time asc limit 1;
      if found then
        v_conflict := public.rd_conflict_json(v_station.id, 'TRANSFER_VS_BOOKING',
          jsonb_build_object('id', v_session.id, 'type', 'SESSION', 'name', v_session.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_session.actual_start_time, 'endTime', v_session.current_end_time, 'playerCount', v_session.player_count, 'status', 'active'),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer),
          format('Target station %s has a reservation at %s.', v_station.name, to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Transfer collides with an upcoming reservation on target station.', 'conflictData', v_conflict);
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;

    insert into public.session_transfers (
      id, session_id, from_station_id, from_station_name, to_station_id, to_station_name, reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      'st_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_session.station_id,
      coalesce((select name from public.stations where id = v_session.station_id), v_session.station_id),
      v_station.id,
      v_station.name,
      coalesce(nullif(btrim(p_payload->>'reason'), ''), 'Staff Adjustment'),
      coalesce((p_payload->>'markSourceOutOfService')::boolean, false),
      v_now,
      v_now
    );

    update public.sessions
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        version = version + 1
    where id = v_session.id;

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_station.id,
          setup_type_id = v_setup.id,
          setup_title = v_setup.title,
          platform = v_setup.platform,
          version = version + 1
      where id = v_session.booking_id;
    end if;

    if coalesce((p_payload->>'markSourceOutOfService')::boolean, false) then
      update public.stations
      set status = 'maintenance'
      where id = v_session.station_id;
    end if;

    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));
    v_event_type := 'SESSION_TRANSFERRED';

  elsif p_operation = 'end_session' then
    v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
    if v_session_id is null then raise exception 'sessionId is required.'; end if;

    select * into v_session from public.sessions where id = v_session_id for update;
    if not found then raise exception 'Session not found.'; end if;

    if nullif(p_payload->>'expectedVersion', '') is not null then
      if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
        raise exception 'Invalid expectedVersion.' using errcode = '22023';
      end if;
      if v_session.status in ('active', 'paused')
         and v_session.version <> (p_payload->>'expectedVersion')::integer then
        raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
      end if;
    end if;

    if v_session.status in ('completed', 'cancelled') then
      return jsonb_build_object(
        'ok', true,
        'alreadyCompleted', true,
        'session', public.rd_session_json(v_session.id)
      );
    end if;

    if v_session.is_paused and v_session.current_pause_start is not null then
      v_pause_seconds := greatest(0, round(extract(epoch from (v_now - v_session.current_pause_start)))::integer);
      update public.session_pause_intervals set resumed_at = v_now, duration_seconds = v_pause_seconds where session_id = v_session.id and resumed_at is null;
      update public.sessions set total_pause_seconds = total_pause_seconds + v_pause_seconds where id = v_session.id;
    end if;
    update public.sessions set status = 'completed', is_paused = false, current_pause_start = null, final_end_time = v_now, completed_at = v_now, version = version + 1 where id = v_session.id;
    if v_session.booking_id is not null then update public.bookings set status = 'COMPLETED', version = version + 1 where id = v_session.booking_id; end if;
    v_event_type := 'SESSION_ENDED';
    v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session.id));

  elsif p_operation = 'create_booking' then
    v_target_station_id := nullif(p_payload->>'stationId', '');
    if v_target_station_id is null then raise exception 'stationId is required.'; end if;
    select * into v_station from public.stations where id = v_target_station_id for update;
    if not found then raise exception 'Station not found.'; end if;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, 1));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := (p_payload->>'scheduledStartTime')::timestamptz;
    v_duration := (p_payload->>'durationMinutes')::integer;
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
    if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
      raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
    end if;

    -- Collect group stations if this is part of a multi-setup batch; always include v_station.id
    if jsonb_typeof(p_payload->'groupStationIds') = 'array' then
      select coalesce(array_agg(distinct val), '{}'::text[])
      into v_group_station_ids
      from jsonb_array_elements_text(p_payload->'groupStationIds') as val
      where nullif(btrim(val), '') is not null;
    else
      v_group_station_ids := '{}'::text[];
    end if;
    if not (v_station.id = any(v_group_station_ids)) then
      v_group_station_ids := array_append(v_group_station_ids, v_station.id);
    end if;

    -- Short-gap exception (< 60m or non-30m step): requires an upcoming confirmed booking
    -- on at least one selected setup and must finish >= 5 minutes before the earliest
    -- upcoming confirmed booking across all selected setups.
    if v_duration < 60 or mod(v_duration, 30) <> 0 then
      select * into v_other_booking from public.bookings
      where station_id = any(v_group_station_ids)
        and status in ('SCHEDULED', 'READY')
        and scheduled_start_time > v_start
      order by scheduled_start_time asc limit 1;

      if not found then
        raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
      end if;

      if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
        raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
      end if;

      v_is_short_gap := true;
    end if;

    if p_payload ? 'foodItems' then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := '[]'::jsonb;
    end if;

    if p_payload ? 'paymentStatus' then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := 'UNPAID';
    end if;
    v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);

    if exists (
      select 1 from public.sessions
      where station_id = v_station.id
        and status in ('active', 'paused')
        and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
        and actual_start_time < (v_end + interval '1 minute')
    ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Booking overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'BOOKING_VS_SESSION', 'stationId', v_station.id));
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_station.id, 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    -- Conflict protection: 5-minute preparation gap before any upcoming confirmed booking
    -- plus standard 1-minute internal safety buffer for general overlaps.
    select * into v_other_booking from public.bookings
    where station_id = v_station.id
      and status in ('SCHEDULED', 'READY', 'ACTIVE')
      and (
        (
          scheduled_start_time > v_start
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time < (v_end + interval '5 minutes')
          and scheduled_end_time > v_start
        )
        or (
          scheduled_start_time < (v_end + interval '1 minute')
          and scheduled_end_time > (v_start - interval '1 minute')
        )
      )
    order by scheduled_start_time asc limit 1;

    if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
      v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
        jsonb_build_object('id', 'pending', 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), 'Customer'), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', 'SCHEDULED'),
        jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
        greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
        case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end
      );
      insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', null, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', case
          when v_other_booking.scheduled_start_time >= v_end
               and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
          then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
          else 'Booking overlaps an existing reservation.'
        end,
        'conflictData', v_conflict
      );
      perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', null, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
      insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', coalesce(nullif(p_payload->>'stationId', ''), 'pending'), 'CONFLICT_CREATED', v_result, v_actor);
      return v_result;
    end if;

    v_group_id := nullif(p_payload->>'groupId', '');
    v_business_date := (v_start at time zone 'Asia/Kolkata')::date;

    if v_group_id is not null then
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_get_or_create_group_token(v_group_id, v_business_date);

      insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
      values (
        v_group_id,
        coalesce(nullif(btrim(p_payload->>'groupName'), ''), coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Group')),
        coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'),
        nullif(btrim(p_payload->>'customerPhone'), ''),
        v_token_number,
        v_token_display,
        v_business_date
      )
      on conflict (id) do update set
        token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
        token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
        business_date = coalesce(public.booking_groups.business_date, excluded.business_date);
    else
      select token_num, token_disp into v_token_number, v_token_display
      from public.rd_generate_daily_token(v_business_date);
    end if;

    v_booking_id := 'bok_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.bookings (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count,
      scheduled_date, scheduled_start_time, scheduled_end_time, duration_minutes,
      customer_name, customer_phone, group_id, group_name, start_method,
      token_number, token_display, business_date,
      food_items, payment_status, paid_amount_inr
    ) values (
      v_booking_id, v_station.id, v_setup.id, v_setup.title, v_setup.platform, v_station.tier, v_player_count,
      v_business_date, v_start, v_end, v_duration,
      coalesce(nullif(btrim(p_payload->>'customerName'), ''), 'Customer'), nullif(btrim(p_payload->>'customerPhone'), ''),
      v_group_id, nullif(p_payload->>'groupName', ''), 'MANUAL',
      v_token_number, v_token_display, v_business_date,
      v_food_items, v_payment_status, v_paid_amount_inr
    );
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking_id));
    v_event_type := 'BOOKING_CREATED';

  elsif p_operation in ('update_booking', 'reschedule_booking', 'transfer_booking') then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then raise exception 'Cannot modify booking with status %.', v_booking.status; end if;

    select * into v_station
    from public.stations s
    where s.id = coalesce(nullif(p_payload->>'stationId', ''), nullif(p_payload->>'targetStationId', ''), v_booking.station_id);
    if not found then raise exception 'Station not found.'; end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_player_count := greatest(1, coalesce((p_payload->>'playerCount')::integer, v_booking.player_count));
    if not (v_player_count = any(v_setup.allowed_player_counts)) then raise exception 'Player count exceeds setup capacity.'; end if;

    v_start := coalesce((p_payload->>'scheduledStartTime')::timestamptz, v_booking.scheduled_start_time);
    v_duration := coalesce((p_payload->>'durationMinutes')::integer, v_booking.duration_minutes);
    if v_duration is null or v_duration < 10 or v_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'foodItems') then
      v_food_items := public.rd_validate_booking_food_items(p_payload->'foodItems');
    else
      v_food_items := coalesce(v_booking.food_items, '[]'::jsonb);
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paymentStatus') then
      v_payment_status := upper(btrim(coalesce(p_payload->>'paymentStatus', '')));
      if v_payment_status not in ('PAID', 'UNPAID') then
        raise exception 'Booking payment status must be PAID or UNPAID.' using errcode = '22023';
      end if;
    else
      v_payment_status := coalesce(v_booking.payment_status, 'UNPAID');
    end if;

    if p_operation = 'update_booking' and (p_payload ? 'paidAmountInr') then
      v_paid_amount_inr := public.rd_parse_booking_paid_amount(p_payload);
    else
      v_paid_amount_inr := v_booking.paid_amount_inr;
    end if;

    v_end := v_start + make_interval(mins => v_duration);
    v_schedule_or_station_changed :=
      p_operation in ('reschedule_booking', 'transfer_booking')
      or v_station.id is distinct from v_booking.station_id
      or v_start is distinct from v_booking.scheduled_start_time
      or v_duration is distinct from v_booking.duration_minutes
      or v_player_count is distinct from v_booking.player_count;

    if v_schedule_or_station_changed then
      v_close := (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
      if v_start < (((v_start at time zone 'Asia/Kolkata')::date)::timestamp + time '10:00') at time zone 'Asia/Kolkata' or v_end > v_close then
        raise exception 'Booking must fit within 10:00 AM to 11:30 PM operating hours.';
      end if;

      if v_duration < 60 or mod(v_duration, 30) <> 0 then
        select * into v_other_booking from public.bookings
        where station_id = v_station.id
          and id <> v_booking.id
          and status in ('SCHEDULED', 'READY')
          and scheduled_start_time > v_start
        order by scheduled_start_time asc limit 1;

        if not found then
          raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_duration;
        end if;

        if (v_end + interval '5 minutes') > v_other_booking.scheduled_start_time then
          raise exception 'Short-gap booking exceeds available time. Must finish at least 5 minutes before booking at %.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
        end if;

        v_is_short_gap := true;
      end if;

      if exists (
        select 1 from public.sessions
        where station_id = v_station.id
          and status in ('active', 'paused')
          and id is distinct from v_booking.session_id
          and (current_end_time is null or current_end_time > (v_start - interval '1 minute'))
          and actual_start_time < (v_end + interval '1 minute')
      ) and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_result := jsonb_build_object('ok', false, 'conflict', true, 'message', 'Reschedule slot overlaps an active playing session.', 'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station.id));
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;

      select * into v_other_booking from public.bookings
      where station_id = v_station.id
        and id <> v_booking.id
        and status in ('SCHEDULED', 'READY', 'ACTIVE')
        and (
          (
            scheduled_start_time > v_start
            and status in ('SCHEDULED', 'READY')
            and scheduled_start_time < (v_end + interval '5 minutes')
            and scheduled_end_time > v_start
          )
          or (
            scheduled_start_time < (v_end + interval '1 minute')
            and scheduled_end_time > (v_start - interval '1 minute')
          )
        )
      order by scheduled_start_time asc limit 1;

      if found and not coalesce((p_payload->>'allowConflict')::boolean, false) then
        v_conflict := public.rd_conflict_json(v_station.id, 'BOOKING_VS_BOOKING',
          jsonb_build_object('id', v_booking.id, 'type', 'BOOKING', 'name', coalesce(nullif(p_payload->>'customerName', ''), v_booking.customer_name), 'stationId', v_station.id, 'stationName', v_station.name, 'startTime', v_start, 'endTime', v_end, 'playerCount', v_player_count, 'status', v_booking.status),
          jsonb_build_object('id', v_other_booking.id, 'type', 'BOOKING', 'name', v_other_booking.customer_name, 'stationId', v_other_booking.station_id, 'stationName', v_station.name, 'startTime', v_other_booking.scheduled_start_time, 'endTime', v_other_booking.scheduled_end_time, 'playerCount', v_other_booking.player_count, 'status', v_other_booking.status),
          greatest(0, floor(extract(epoch from least(v_end, v_other_booking.scheduled_end_time) - greatest(v_start, v_other_booking.scheduled_start_time)) / 60)::integer),
          case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload) values ('BOOKING', v_booking.id, 'BOOKING_VS_BOOKING', p_payload, public.rd_booking_json(v_other_booking.id));
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', case
            when v_other_booking.scheduled_start_time >= v_end
                 and v_other_booking.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Booking overlaps an existing reservation.'
          end,
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, p_operation, p_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid) values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    update public.bookings set
      station_id = v_station.id,
      setup_type_id = v_setup.id,
      setup_title = v_setup.title,
      platform = v_setup.platform,
      tier = v_station.tier,
      player_count = v_player_count,
      scheduled_date = ((v_start at time zone 'Asia/Kolkata')::date),
      scheduled_start_time = v_start,
      scheduled_end_time = v_end,
      duration_minutes = v_duration,
      customer_name = coalesce(nullif(btrim(p_payload->>'customerName'), ''), customer_name),
      customer_phone = case when p_payload ? 'customerPhone' then nullif(btrim(p_payload->>'customerPhone'), '') else customer_phone end,
      food_items = v_food_items,
      payment_status = v_payment_status,
      paid_amount_inr = v_paid_amount_inr,
      version = version + 1
    where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := case
      when p_operation = 'transfer_booking' then 'BOOKING_TRANSFERRED'
      when p_operation = 'reschedule_booking' then 'BOOKING_RESCHEDULED'
      else 'BOOKING_UPDATED'
    end;

  elsif p_operation = 'cancel_booking' then
    select * into v_booking from public.bookings where id = p_payload->>'bookingId' for update;
    if not found then raise exception 'Booking not found.'; end if;
    if v_booking.status in ('ACTIVE', 'COMPLETED') then raise exception 'Cannot cancel booking in status %.', v_booking.status; end if;
    update public.bookings set status = 'CANCELLED', cancelled_at = v_now, version = version + 1 where id = v_booking.id;
    v_result := jsonb_build_object('ok', true, 'booking', public.rd_booking_json(v_booking.id));
    v_event_type := 'BOOKING_CANCELLED';

  elsif p_operation = 'save_display_profile' then
    v_profile_id := coalesce(nullif(btrim(p_payload->>'id'), ''), 'default');
    v_layout_mode := lower(coalesce(nullif(btrim(p_payload->>'layoutMode'), ''), 'board'));
    if v_layout_mode = 'spotlight' then
      v_layout_mode := 'compact';
    end if;
    if v_layout_mode not in ('board', 'compact', 'focus', 'smart') then
      v_layout_mode := 'board';
    end if;

    insert into public.display_profiles (id, name, selected_station_ids, show_upcoming, layout_mode)
    values (
      v_profile_id,
      coalesce(nullif(btrim(p_payload->>'name'), ''), 'Main Reception Display'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'selectedStationIds', '[]'::jsonb))), '{}'::text[]),
      coalesce((p_payload->>'showUpcoming')::boolean, false),
      v_layout_mode
    )
    on conflict (id) do update set
      name = excluded.name,
      selected_station_ids = excluded.selected_station_ids,
      show_upcoming = excluded.show_upcoming,
      layout_mode = excluded.layout_mode,
      updated_at = now();

    select jsonb_build_object(
      'id', id,
      'name', name,
      'selectedStationIds', selected_station_ids,
      'showUpcoming', show_upcoming,
      'layoutMode', layout_mode,
      'updatedAt', updated_at
    )
    into v_result
    from public.display_profiles
    where id = v_profile_id;

    v_result := jsonb_build_object('ok', true, 'displayProfile', v_result);
    v_event_type := 'DISPLAY_PROFILE_UPDATED';

  else
    raise exception 'Unsupported operation %.', p_operation;
  end if;

  v_entity_type := case
    when p_operation like '%session%' or p_operation in ('change_player_count', 'change_players') then 'SESSION'
    when p_operation = 'save_display_profile' then 'DISPLAY'
    else 'BOOKING'
  end;
  v_entity_id := coalesce(
    v_session_id,
    v_booking_id,
    nullif(p_payload->>'sessionId', ''),
    nullif(p_payload->>'bookingId', ''),
    v_profile_id,
    'default'
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    v_entity_type,
    v_entity_id,
    p_operation,
    p_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  if v_event_type is not null then
    insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      v_mutation_id,
      v_entity_type,
      v_entity_id,
      v_event_type,
      v_result,
      v_actor
    )
    on conflict do nothing;
  end if;

  return v_result;
end;
$function$;
-- public.rd_auto_end_midnight_sessions() secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_auto_end_midnight_sessions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_session RECORD;
  v_now TIMESTAMPTZ := now();
  v_session_close TIMESTAMPTZ;
  v_effective_end TIMESTAMPTZ;
  v_auto_end_limit TIMESTAMPTZ;
  v_pause_end TIMESTAMPTZ;
  v_pause_seconds INTEGER := 0;
  v_ended_count INTEGER := 0;
  v_closed_at TIMESTAMPTZ;
  v_closure_reason TEXT;
  v_auto_mut_id TEXT;
  v_auto_evt_id TEXT;
  v_auto_session_json JSONB;
  v_auto_payload JSONB;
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
    SELECT
      s.id,
      s.station_id,
      COALESCE(st.name, s.station_id) AS station_name,
      st.label AS station_label,
      s.setup_type_id,
      s.setup_title,
      s.platform,
      s.player_count,
      s.initial_player_count,
      s.start_time,
      s.actual_start_time,
      s.current_end_time,
      s.end_time,
      s.mode,
      s.planned_duration_minutes,
      s.customer_name,
      s.customer_phone,
      s.booking_id,
      s.group_id,
      s.start_method,
      s.token_number,
      s.token_display,
      s.business_date,
      s.is_paused,
      s.current_pause_start,
      s.total_pause_seconds,
      s.version,
      s.created_at
    FROM public.sessions s
    LEFT JOIN public.stations st ON st.id = s.station_id
    WHERE s.status IN ('active', 'paused')
    FOR UPDATE OF s
  LOOP
    v_closed_at := NULL;
    v_closure_reason := NULL;

    -- 11:30 PM Hard Close for the operating day of the session
    v_session_close := (((v_session.actual_start_time AT TIME ZONE 'Asia/Kolkata')::date)::timestamp + time '23:30') AT TIME ZONE 'Asia/Kolkata';

    IF v_now >= v_session_close THEN
      v_closed_at := v_session_close;
      v_closure_reason := 'CLOSING_BOUNDARY';
    ELSIF v_session.mode <> 'OPEN_TIMER' THEN
      IF v_session.booking_id IS NOT NULL AND v_session.actual_start_time < v_session.start_time THEN
        v_effective_end := v_session.actual_start_time + make_interval(mins => v_session.planned_duration_minutes);
      ELSE
        v_effective_end := COALESCE(v_session.current_end_time, v_session.end_time);
      END IF;

      IF v_effective_end IS NOT NULL THEN
        v_auto_end_limit := LEAST(v_effective_end + interval '10 minutes', v_session_close);
        IF v_now >= v_auto_end_limit THEN
          v_closed_at := v_auto_end_limit;
          v_closure_reason := 'GRACE_PERIOD_EXPIRED';
        END IF;
      END IF;
    END IF;

    IF v_closed_at IS NOT NULL THEN
      v_pause_seconds := 0;
      IF v_session.is_paused AND v_session.current_pause_start IS NOT NULL THEN
        v_pause_end := GREATEST(v_session.current_pause_start, v_closed_at);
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
          final_end_time = v_closed_at,
          completed_at = v_closed_at,
          version = version + 1
      WHERE id = v_session.id;

      IF v_session.booking_id IS NOT NULL THEN
        UPDATE public.bookings
        SET status = 'COMPLETED',
            version = version + 1
        WHERE id = v_session.booking_id;
      END IF;

      PERFORM public.refresh_station_status(v_session.station_id);

      v_auto_mut_id := 'mut_autoend_' || v_session.id;
      v_auto_evt_id := 'evt_autoend_' || v_session.id;

      -- Build payload cleanly even when invoked from pg_cron (where request.jwt.claims is NULL)
      v_auto_session_json := NULL;
      IF auth.role() = 'service_role' OR public.is_rd_firebase_staff() THEN
        v_auto_session_json := public.rd_session_json(v_session.id);
      END IF;
      IF v_auto_session_json IS NULL THEN
        v_auto_session_json := jsonb_build_object(
          'id', v_session.id,
          'stationId', v_session.station_id,
          'stationName', v_session.station_name,
          'stationLabel', v_session.station_label,
          'setupTypeId', v_session.setup_type_id,
          'setupTitle', v_session.setup_title,
          'platform', v_session.platform,
          'playerCount', v_session.player_count,
          'initialPlayerCount', v_session.initial_player_count,
          'actualStartTime', v_session.actual_start_time,
          'startTime', v_session.start_time,
          'endTime', COALESCE(v_session.end_time::text, ''),
          'plannedDurationMinutes', v_session.planned_duration_minutes,
          'durationMinutes', v_session.planned_duration_minutes,
          'mode', v_session.mode,
          'currentEndTime', COALESCE(v_session.current_end_time::text, ''),
          'finalEndTime', v_closed_at,
          'completedAt', v_closed_at,
          'isPaused', FALSE,
          'currentPauseStart', NULL,
          'totalPauseSeconds', COALESCE(v_session.total_pause_seconds, 0) + v_pause_seconds,
          'status', 'completed',
          'customerName', v_session.customer_name,
          'customerPhone', v_session.customer_phone,
          'startMethod', v_session.start_method,
          'bookingId', v_session.booking_id,
          'groupId', v_session.group_id,
          'tokenNumber', v_session.token_number,
          'tokenDisplay', v_session.token_display,
          'businessDate', v_session.business_date::text,
          'version', v_session.version + 1,
          'createdAt', v_session.created_at,
          'updatedAt', v_now
        );
      END IF;

      v_auto_payload := jsonb_build_object(
        'ok', TRUE,
        'autoEnded', TRUE,
        'closureReason', v_closure_reason,
        'session', v_auto_session_json
      );

      PERFORM public.rd_record_mutation_result(
        v_auto_mut_id,
        'SESSION',
        v_session.id,
        'end_session',
        jsonb_build_object(
          'sessionId', v_session.id,
          'allowUnbilledFoodAutoClose', TRUE,
          'closureReason', v_closure_reason
        ),
        v_auto_payload,
        'system:auto_end',
        v_closed_at
      );

      INSERT INTO public.operational_events (
        id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid, occurred_at
      )
      VALUES (
        v_auto_evt_id,
        v_auto_mut_id,
        'SESSION',
        v_session.id,
        'SESSION_ENDED',
        v_auto_payload,
        'system:auto_end',
        v_closed_at
      )
      ON CONFLICT DO NOTHING;

      v_ended_count := v_ended_count + 1;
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
-- public.rd_auto_start_due_bookings_core() secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_auto_start_due_bookings_core()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_end timestamptz;
  v_close timestamptz;
  v_started jsonb := '[]'::jsonb;
  v_skipped integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'This scheduler operation is reserved for the service role.' using errcode = '42501';
  end if;

  -- Mark due bookings READY first. A staff member can still start any READY
  -- item during the six-minute grace window.
  update public.bookings
  set status = 'READY', version = version + 1
  where status = 'SCHEDULED' and scheduled_start_time <= v_now;

  for v_booking in
    select * from public.bookings
    where status in ('SCHEDULED', 'READY')
      and scheduled_start_time <= v_now - interval '6 minutes'
    order by scheduled_start_time asc
    for update skip locked
  loop
    select * into v_station from public.stations where id = v_booking.station_id for update;
    if not found or v_station.status = 'maintenance'
      or exists (select 1 from public.sessions where station_id = v_booking.station_id and status in ('active', 'paused')) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_end := v_now + make_interval(mins => v_booking.duration_minutes);
    v_close := (((v_now at time zone 'Asia/Kolkata')::date + 1)::timestamp at time zone 'Asia/Kolkata');
    if v_end > v_close or exists (
      select 1 from public.bookings b
      where b.station_id = v_booking.station_id
        and b.id <> v_booking.id
        and b.status in ('SCHEDULED', 'READY')
        and b.scheduled_start_time < v_end
    ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.sessions (
      id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
      mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
      customer_name, customer_phone, booking_id, group_id, start_method
    ) values (
      v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier,
      v_booking.player_count, v_booking.player_count, 'FIXED', v_booking.duration_minutes,
      v_booking.scheduled_start_time, v_end, v_now, v_end,
      v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'AUTO'
    );
    update public.bookings
    set status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'AUTO', version = version + 1
    where id = v_booking.id;
    insert into public.operational_events (id, entity_type, entity_id, event_type, payload, actor_uid)
    values (
      'evt_' || replace(gen_random_uuid()::text, '-', ''),
      'SESSION',
      v_session_id,
      'SESSION_AUTO_STARTED',
      jsonb_build_object(
        'sessionId', v_session_id,
        'bookingId', v_booking.id,
        'stationId', v_booking.station_id,
        'setupTypeId', v_booking.setup_type_id,
        'setupLabel', v_station.label,
        'customerName', v_booking.customer_name,
        'customerPhone', v_booking.customer_phone,
        'playerCount', v_booking.player_count,
        'bookingMode', v_booking.mode,
        'bookingStatus', 'ACTIVE',
        'sessionStatus', 'active',
        'bookedStart', v_booking.scheduled_start_time,
        'actualStart', v_now,
        'bookedEnd', v_booking.scheduled_end_time,
        'actualEnd', v_end,
        'durationMinutes', v_booking.duration_minutes,
        'startMethod', 'AUTO'
      ),
      'scheduler'
    );
    v_started := v_started || jsonb_build_array(jsonb_build_object('sessionId', v_session_id, 'bookingId', v_booking.id));
  end loop;

  return jsonb_build_object('started', v_started, 'count', jsonb_array_length(v_started), 'skipped', v_skipped, 'serverTime', v_now);
end;
$function$;
-- public.rd_booking_json(p_booking_id text) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_booking_json(p_booking_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', b.id,
    'groupId', b.group_id,
    'groupName', b.group_name,
    'stationId', b.station_id,
    'stationName', st.name,
    'stationLabel', st.label,
    'setupTypeId', b.setup_type_id,
    'setupTitle', b.setup_title,
    'platform', b.platform,
    'playerCount', b.player_count,
    'customerName', b.customer_name,
    'customerPhone', b.customer_phone,
    'scheduledDate', b.scheduled_date::text,
    'scheduledStartTime', b.scheduled_start_time,
    'scheduledEndTime', b.scheduled_end_time,
    'durationMinutes', b.duration_minutes,
    'mode', b.mode,
    'actualStartTime', b.actual_start_time,
    'startMethod', b.start_method,
    'status', b.status,
    'sessionId', b.session_id,
    'tokenNumber', b.token_number,
    'tokenDisplay', b.token_display,
    'businessDate', b.business_date::text,
    'foodItems', coalesce(b.food_items, '[]'::jsonb),
    'paymentStatus', coalesce(b.payment_status, 'UNPAID'),
    'paidAmountInr', b.paid_amount_inr,
    'createdAt', b.created_at,
    'updatedAt', b.updated_at
  )
  from public.bookings b
  join public.stations st on st.id = b.station_id
  where b.id = p_booking_id
    and public.is_rd_firebase_staff();
$function$;
-- public.rd_can_override_session_conflict() secdef=true config=["search_path=rd_internal, public"]
CREATE OR REPLACE FUNCTION public.rd_can_override_session_conflict()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'rd_internal', 'public'
AS $function$
begin
  if auth.role() = 'service_role' then
    return true;
  end if;
  return coalesce(public.rd_get_food_menu_role() in ('OWNER', 'ADMIN'), false);
end;
$function$;
-- public.rd_change_session_player_count(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)
CREATE OR REPLACE FUNCTION public.rd_change_session_player_count(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_session_id text;
  v_station_id text;
  v_sorted_station_ids text[];
  v_lock_attempt integer := 0;
  v_session public.sessions%rowtype;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_expected_version bigint;
  v_raw_new_count text;
  v_raw_delta text;
  v_new_count integer;
  v_previous_count integer;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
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

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  -- Canonical sorted station -> session lock acquisition with bounded retry
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    perform 1 from public.stations where id = v_station_id for update;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_station_id;

    select array_agg(distinct s_id order by s_id asc)
    into v_sorted_station_ids
    from unnest(array[v_station_id, v_session.station_id]) as s_id
    where nullif(btrim(s_id), '') is not null;

    if array_length(v_sorted_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_sorted_station_ids)
      order by st.id asc
      for update;
    end if;

    if v_lock_attempt >= 2 then
      select * into v_session
      from public.sessions
      where id = v_session_id
      for update;
      if not found then
        raise exception 'Session not found.' using errcode = 'P0002';
      end if;
      exit lock_loop;
    end if;
  end loop lock_loop;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot change player count of inactive session.' using errcode = '22023';
  end if;

  if nullif(p_payload->>'expectedVersion', '') is not null then
    if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (p_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  select * into v_station
  from public.stations
  where id = v_session.station_id;

  select * into v_setup
  from public.setup_types
  where id = coalesce(v_station.setup_type_id, v_session.setup_type_id);
  if not found then
    raise exception 'Setup capacity definition not found for station %.', v_session.station_id using errcode = 'P0002';
  end if;

  v_raw_new_count := nullif(btrim(coalesce(p_payload->>'newPlayerCount', '')), '');
  v_raw_delta := nullif(btrim(coalesce(p_payload->>'delta', '')), '');

  if v_raw_new_count is not null then
    if v_raw_new_count !~ '^[0-9]+$' then
      raise exception 'Player count must be a positive whole integer.' using errcode = '22023';
    end if;
    v_new_count := v_raw_new_count::integer;
  elsif v_raw_delta is not null then
    if v_raw_delta !~ '^-?[0-9]+$' then
      raise exception 'Player delta must be a whole integer.' using errcode = '22023';
    end if;
    v_new_count := v_session.player_count + v_raw_delta::integer;
  else
    raise exception 'newPlayerCount or delta is required.' using errcode = '22023';
  end if;

  if v_new_count is null or v_new_count < 1 or not (v_new_count = any(v_setup.allowed_player_counts)) then
    raise exception 'Player count % not supported for this setup.', coalesce(v_new_count::text, '<null>')
      using errcode = '22023';
  end if;

  v_previous_count := v_session.player_count;

  if v_new_count = v_previous_count then
    v_result := jsonb_build_object(
      'ok', true,
      'stationId', v_session.station_id,
      'previousPlayerCount', v_previous_count,
      'newPlayerCount', v_new_count,
      'session', public.rd_session_json(v_session.id)
    );
    perform public.rd_record_mutation_result(
      v_mutation_id, 'SESSION', v_session.id, 'change_player_count',
      p_payload, v_result, v_actor, p_client_timestamp
    );
    return v_result;
  end if;

  insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
  values (
    'spc_' || replace(gen_random_uuid()::text, '-', ''),
    v_session.id,
    v_new_count - v_previous_count,
    v_new_count,
    v_now
  );

  update public.sessions
  set player_count = v_new_count,
      version = version + 1,
      updated_at = v_now
  where id = v_session.id;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'previousPlayerCount', v_previous_count,
    'newPlayerCount', v_new_count,
    'session', public.rd_session_json(v_session.id)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'change_player_count',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'PLAYER_COUNT_CHANGED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;
-- public.rd_conflict_json(p_station_id text, p_type text, p_entity_a jsonb, p_entity_b jsonb, p_overlap_minutes integer, p_warning text) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_conflict_json(p_station_id text, p_type text, p_entity_a jsonb, p_entity_b jsonb, p_overlap_minutes integer, p_warning text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', 'cf_' || replace(gen_random_uuid()::text, '-', ''),
    'stationId', p_station_id,
    'stationName', s.name,
    'stationLabel', s.label,
    'conflictType', p_type,
    'entityA', p_entity_a,
    'entityB', p_entity_b,
    'overlapMinutes', p_overlap_minutes,
    'warning', p_warning,
    'createdAt', now()
  )
  from public.stations s where s.id = p_station_id;
$function$;
-- public.rd_edit_session_start_time(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_edit_session_start_time(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_station_id text;
  v_sorted_station_ids text[];
  v_lock_attempt integer := 0;
  v_session public.sessions%rowtype;
  v_other_booking public.bookings%rowtype;
  v_session_id text;
  v_expected_version bigint;
  v_override_conflict boolean := false;
  v_can_override_conflict boolean := false;
  v_override_raw text;
  v_raw_start text;
  v_corrected_start timestamptz;
  v_corrected_end timestamptz;
  v_existing_start timestamptz;
  v_session_day date;
  v_corrected_day date;
  v_open timestamptz;
  v_close timestamptz;
  v_pause_seconds integer := 0;
  v_previous_actual_start timestamptz;
  v_conflict jsonb;
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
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

  v_session_id := nullif(btrim(coalesce(p_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  -- Canonical sorted station -> session lock acquisition with bounded retry
  -- so concurrent station transfers never invert lock order or deadlock.
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    perform 1 from public.stations where id = v_station_id for update;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_station_id;

    select array_agg(distinct s_id order by s_id asc)
    into v_sorted_station_ids
    from unnest(array[v_station_id, v_session.station_id]) as s_id
    where nullif(btrim(s_id), '') is not null;

    if array_length(v_sorted_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_sorted_station_ids)
      order by st.id asc
      for update;
    end if;

    if v_lock_attempt >= 2 then
      select * into v_session
      from public.sessions
      where id = v_session_id
      for update;
      if not found then
        raise exception 'Session not found.' using errcode = 'P0002';
      end if;
      exit lock_loop;
    end if;
  end loop lock_loop;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot edit start time of an inactive session.' using errcode = '22023';
  end if;

  if v_session.is_paused or v_session.status = 'paused' then
    raise exception 'Resume this session before correcting its start time.' using errcode = '22023';
  end if;

  if nullif(p_payload->>'expectedVersion', '') is not null then
    if (p_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (p_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  if p_payload ? 'overrideConflict' and jsonb_typeof(p_payload->'overrideConflict') <> 'null' then
    if jsonb_typeof(p_payload->'overrideConflict') = 'boolean' then
      v_override_conflict := (p_payload->>'overrideConflict')::boolean;
    elsif jsonb_typeof(p_payload->'overrideConflict') = 'string' then
      v_override_raw := lower(btrim(p_payload->>'overrideConflict'));
      if v_override_raw = 'true' then
        v_override_conflict := true;
      elsif v_override_raw = 'false' then
        v_override_conflict := false;
      else
        raise exception 'Invalid overrideConflict flag.' using errcode = '22023';
      end if;
    else
      raise exception 'Invalid overrideConflict flag.' using errcode = '22023';
    end if;
  end if;

  v_can_override_conflict := (auth.role() = 'service_role')
    or (public.rd_get_food_menu_role() in ('OWNER', 'ADMIN'));

  if v_override_conflict and not v_can_override_conflict then
    raise exception 'Only authorized Owners or Admins can override a reservation conflict when editing start time.'
      using errcode = '42501';
  end if;

  v_raw_start := coalesce(
    nullif(btrim(p_payload->>'actualStartTime'), ''),
    nullif(btrim(p_payload->>'newStartTime'), '')
  );
  if v_raw_start is null then
    raise exception 'actualStartTime or newStartTime is required.' using errcode = '22023';
  end if;

  begin
    v_corrected_start := v_raw_start::timestamptz;
  exception when others then
    raise exception 'Invalid start time format.' using errcode = '22023';
  end;

  if v_corrected_start is null then
    raise exception 'Invalid start time format.' using errcode = '22023';
  end if;

  if v_corrected_start > v_now then
    raise exception 'Start time cannot be set in the future.' using errcode = '22023';
  end if;

  v_existing_start := coalesce(v_session.actual_start_time, v_session.start_time);
  v_session_day := (v_existing_start at time zone 'Asia/Kolkata')::date;
  v_corrected_day := (v_corrected_start at time zone 'Asia/Kolkata')::date;
  if v_corrected_day <> v_session_day then
    raise exception 'Corrected start time must belong to the same IST operating day (%).', v_session_day using errcode = '22023';
  end if;

  v_open := (v_session_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (v_session_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_corrected_start < v_open or v_corrected_start >= v_close then
    raise exception 'Start time must be within operating hours (10:00 AM to 11:30 PM IST).' using errcode = '22023';
  end if;

  v_previous_actual_start := v_session.actual_start_time;

  if v_session.booking_id is not null then
    perform 1 from public.bookings where id = v_session.booking_id for update;

    update public.sessions
    set actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    update public.bookings
    set actual_start_time = v_corrected_start,
        version = version + 1,
        updated_at = v_now
    where id = v_session.booking_id;
  elsif v_session.mode = 'FIXED' then
    if v_session.planned_duration_minutes is null or v_session.planned_duration_minutes <= 0 then
      raise exception 'Fixed session has invalid planned duration.' using errcode = '22023';
    end if;

    v_pause_seconds := greatest(0, coalesce(v_session.total_pause_seconds, 0));
    v_corrected_end := v_corrected_start + make_interval(mins => v_session.planned_duration_minutes, secs => v_pause_seconds);
    if v_corrected_end > v_close then
      raise exception 'Adjusted end time exceeds 11:30 PM closing boundary.' using errcode = '22023';
    end if;

    select * into v_other_booking
    from public.bookings
    where station_id = v_session.station_id
      and status in ('SCHEDULED', 'READY')
      and id is distinct from v_session.booking_id
      and scheduled_start_time < v_corrected_end
      and scheduled_end_time > v_corrected_start
    order by scheduled_start_time asc
    limit 1;

    if found and not v_override_conflict then
      v_conflict := public.rd_conflict_json(
        v_session.station_id,
        'SESSION_VS_BOOKING',
        jsonb_build_object(
          'id', v_session.id,
          'type', 'SESSION',
          'name', v_session.customer_name,
          'stationId', v_session.station_id,
          'startTime', v_corrected_start,
          'endTime', v_corrected_end
        ),
        jsonb_build_object(
          'id', v_other_booking.id,
          'type', 'BOOKING',
          'name', v_other_booking.customer_name,
          'stationId', v_other_booking.station_id,
          'startTime', v_other_booking.scheduled_start_time,
          'endTime', v_other_booking.scheduled_end_time
        ),
        greatest(0, floor(extract(epoch from (v_corrected_end - v_other_booking.scheduled_start_time)) / 60)::integer),
        format(
          'Corrected start time overlaps upcoming reservation at %s.',
          to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM')
        )
      ) || jsonb_build_object('allowOverride', v_can_override_conflict);

      v_result := jsonb_build_object(
        'ok', false,
        'conflict', true,
        'message', 'Corrected start time overlaps an upcoming reservation.',
        'conflictData', v_conflict
      );
      perform public.rd_record_mutation_result(
        v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
        p_payload, v_result, v_actor, p_client_timestamp
      );
      return v_result;
    end if;

    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = v_corrected_end,
        end_time = v_corrected_end,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;
  else
    v_corrected_end := null;

    update public.sessions
    set actual_start_time = v_corrected_start,
        start_time = v_corrected_start,
        current_end_time = null,
        end_time = null,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;
  end if;

  v_result := jsonb_build_object(
    'ok', true,
    'stationId', v_session.station_id,
    'overrideConflict', v_override_conflict,
    'previousActualStartTime', v_previous_actual_start,
    'correctedActualStartTime', v_corrected_start,
    'session', public.rd_session_json(v_session.id)
  );

  if v_session.booking_id is not null then
    v_result := v_result || jsonb_build_object('booking', public.rd_booking_json(v_session.booking_id));
  end if;

  perform public.rd_record_mutation_result(
    v_mutation_id, 'SESSION', v_session.id, 'edit_session_start_time',
    p_payload, v_result, v_actor, p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_START_TIME_EDITED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;
-- public.rd_enforce_booking_food_pricing_guard(p_operation text, p_payload jsonb, p_mutation_id text)
CREATE OR REPLACE FUNCTION public.rd_enforce_booking_food_pricing_guard(p_operation text, p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_finalize_session_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)
CREATE OR REPLACE FUNCTION public.rd_finalize_session_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_food_catalog_version() config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_food_catalog_version()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_food_compat_category(p_category_id text, p_category_name text)
CREATE OR REPLACE FUNCTION public.rd_food_compat_category(p_category_id text, p_category_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select case
    when lower(coalesce(p_category_id, '') || ' ' || coalesce(p_category_name, '')) ~ '(drink|shake|coffee|tea|beverage|juice|cooler|soda|mocktail)'
      then 'beverages'
    when lower(coalesce(p_category_id, '') || ' ' || coalesce(p_category_name, '')) ~ '(dessert|cake|brownie|pastry|sweet\s*dish|ice\s*cream)'
      then 'desserts'
    else 'quick_bites'
  end;
$function$;
-- public.rd_food_menu_list_catalog(p_include_inactive boolean) config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION public.rd_food_menu_list_catalog(p_include_inactive boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_access jsonb;
  v_can_manage boolean := false;
  v_include_archived boolean := false;
begin
  perform public.rd_require_food_menu_firebase_account();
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
$function$;
-- public.rd_food_menu_save_category(p_payload jsonb)
CREATE OR REPLACE FUNCTION public.rd_food_menu_save_category(p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_actor := public.rd_require_food_menu_firebase_account();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else 'FIREBASE_ACCOUNT' end;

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
$function$;
-- public.rd_food_menu_save_item(p_payload jsonb)
CREATE OR REPLACE FUNCTION public.rd_food_menu_save_item(p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_actor := public.rd_require_food_menu_firebase_account();
  v_actor_role := case when auth.role() = 'service_role' then 'SERVICE_ROLE' else 'FIREBASE_ACCOUNT' end;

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
$function$;
-- public.rd_food_slugify(p_text text)
CREATE OR REPLACE FUNCTION public.rd_food_slugify(p_text text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select coalesce(
    nullif(trim(both '_' from regexp_replace(lower(coalesce(p_text, '')), '[^a-z0-9]+', '_', 'g')), ''),
    'item'
  );
$function$;
-- public.rd_generate_daily_token(p_business_date date)
CREATE OR REPLACE FUNCTION public.rd_generate_daily_token(p_business_date date)
 RETURNS TABLE(token_num integer, token_disp text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_num integer;
BEGIN
  INSERT INTO public.daily_token_sequences (business_date, last_token_number, updated_at)
  VALUES (p_business_date, 1, now())
  ON CONFLICT (business_date)
  DO UPDATE SET
    last_token_number = public.daily_token_sequences.last_token_number + 1,
    updated_at = now()
  RETURNING last_token_number INTO v_num;

  RETURN QUERY SELECT v_num, 'TOKEN #' || lpad(v_num::text, 3, '0');
END;
$function$;
-- public.rd_get_current_firebase_role() secdef=false config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION public.rd_get_current_firebase_role()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select rd_internal.current_firebase_account_role();
$function$;
-- public.rd_get_food_menu_access() secdef=true config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION public.rd_get_food_menu_access()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid text;
  v_role text;
BEGIN
  IF coalesce(auth.jwt()->>'role', '') = 'service_role' THEN
    RETURN jsonb_build_object(
      'uid', nullif(btrim(auth.jwt()->>'sub'), ''),
      'role', 'service_role',
      'authProvider', 'BACKEND',
      'authenticated', true,
      'canManageMenu', true,
      'canManageAdmins', false
    );
  END IF;

  IF NOT public.is_rd_firebase_staff() THEN
    RETURN jsonb_build_object(
      'uid', null,
      'role', null,
      'authProvider', 'FIREBASE',
      'authenticated', false,
      'canManageMenu', false,
      'canManageAdmins', false
    );
  END IF;

  v_uid := nullif(btrim(auth.jwt()->>'sub'), '');
  v_role := public.rd_get_current_firebase_role();

  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('admin', 'staff') THEN
    RETURN jsonb_build_object(
      'uid', null,
      'role', null,
      'authProvider', 'FIREBASE',
      'authenticated', false,
      'canManageMenu', false,
      'canManageAdmins', false
    );
  END IF;

  RETURN jsonb_build_object(
    'uid', v_uid,
    'role', v_role,
    'authProvider', 'FIREBASE',
    'authenticated', true,
    'canManageMenu', (v_role = 'admin'),
    'canManageAdmins', false
  );
END;
$function$;
-- public.rd_get_food_menu_role() secdef=true config=["search_path=rd_internal, public"]
CREATE OR REPLACE FUNCTION public.rd_get_food_menu_role()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'rd_internal', 'public'
AS $function$
declare
  v_uid text;
  v_sign_in_provider text;
  v_role text;
begin
  if auth.role() = 'service_role' then
    return 'OWNER';
  end if;

  if not public.is_rd_firebase_staff() then
    return null;
  end if;

  v_sign_in_provider := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  if v_sign_in_provider = 'anonymous' then
    return null;
  end if;

  v_uid := nullif(btrim(coalesce(auth.jwt()->>'sub', '')), '');
  if v_uid is null then
    return null;
  end if;

  select a.role
  into v_role
  from rd_internal.manager_authorizations a
  where a.firebase_uid = v_uid
    and a.is_active = true
    and a.role in ('OWNER', 'ADMIN')
  limit 1;

  if found then
    return v_role;
  end if;

  if to_regclass('public.rd_food_menu_admins') is not null then
    execute $legacy$
      select a.role
      from public.rd_food_menu_admins a
      where a.firebase_uid = $1
        and a.is_active = true
        and a.role in ('OWNER', 'ADMIN')
      limit 1
    $legacy$
    into v_role
    using v_uid;

    if v_role in ('OWNER', 'ADMIN') then
      return v_role;
    end if;
  end if;

  -- Deny-by-default for manager-only actions; never auto-promotes staff.
  return 'STAFF';
end;
$function$;
-- public.rd_get_history_data(p_params jsonb) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_get_history_data(p_params jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_params jsonb := coalesce(p_params, '{}'::jsonb);
  v_date_range text := lower(coalesce(nullif(btrim(v_params->>'dateRange'), ''), 'today'));
  v_start_date_text text := nullif(btrim(v_params->>'startDate'), '');
  v_end_date_text text := nullif(btrim(v_params->>'endDate'), '');
  v_station_id text := nullif(btrim(v_params->>'stationId'), '');
  v_mode text := upper(coalesce(nullif(btrim(v_params->>'mode'), ''), 'ALL'));
  v_status text := upper(coalesce(nullif(btrim(v_params->>'status'), ''), 'ALL'));
  v_raw_search text := btrim(coalesce(v_params->>'customer', ''));
  v_escaped_search text;
  v_search_pattern text := null;
  v_page integer := greatest(1, coalesce(nullif(v_params->>'page', '')::integer, 1));
  v_limit integer := greatest(1, least(200, coalesce(nullif(v_params->>'limit', '')::integer, 10)));
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_win_start_date date := null;
  v_win_end_date date := null;
  v_win_start timestamptz := null;
  v_win_end_excl timestamptz := null;
  v_offset integer;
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

  if v_station_id is not null and upper(v_station_id) = 'ALL' then
    v_station_id := null;
  end if;

  if v_start_date_text is not null and v_start_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid startDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;
  if v_end_date_text is not null and v_end_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Invalid endDate format. Expected YYYY-MM-DD.' using errcode = '22023';
  end if;

  if v_start_date_text is not null or v_end_date_text is not null then
    v_win_start_date := case when v_start_date_text is not null then v_start_date_text::date else null end;
    v_win_end_date := case when v_end_date_text is not null then v_end_date_text::date else null end;
  elsif v_date_range = 'today' then
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'yesterday' then
    v_win_start_date := v_today_ist - 1;
    v_win_end_date := v_today_ist - 1;
  elsif v_date_range = 'last7days' then
    v_win_start_date := v_today_ist - 6;
    v_win_end_date := v_today_ist;
  elsif v_date_range = 'thismonth' then
    v_win_start_date := date_trunc('month', v_today_ist)::date;
    v_win_end_date := (date_trunc('month', v_today_ist) + interval '1 month - 1 day')::date;
  elsif v_date_range = 'custom' then
    v_win_start_date := null;
    v_win_end_date := null;
  else
    v_win_start_date := v_today_ist;
    v_win_end_date := v_today_ist;
  end if;

  if v_win_start_date is not null then
    v_win_start := (v_win_start_date::timestamp at time zone 'Asia/Kolkata');
  end if;
  if v_win_end_date is not null then
    v_win_end_excl := ((v_win_end_date + 1)::timestamp at time zone 'Asia/Kolkata');
  end if;

  if v_raw_search <> '' then
    v_escaped_search := replace(replace(replace(v_raw_search, '\', '\\'), '%', '\%'), '_', '\_');
    v_search_pattern := '%' || v_escaped_search || '%';
  end if;

  v_offset := (v_page - 1) * v_limit;

  with raw_records as (
    select
      s.id as rec_id,
      s.id as session_id,
      s.booking_id,
      s.group_id,
      coalesce(nullif(btrim(bg.name), ''), s.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(s.group_id), ''), s.id) as group_key,
      s.station_id,
      coalesce(st.name, s.station_id) as station_name,
      st.label as station_label,
      s.setup_type_id,
      s.setup_title,
      s.platform,
      coalesce(st.category, '') as category,
      coalesce(s.tier, st.tier) as tier,
      coalesce(nullif(btrim(s.customer_name), ''), 'Customer') as customer_name,
      s.customer_phone,
      greatest(1, coalesce(s.player_count, 1)) as player_count,
      greatest(1, coalesce(s.initial_player_count, s.player_count, 1)) as initial_player_count,
      coalesce(s.actual_start_time, s.start_time, s.created_at) as actual_start_time,
      coalesce(s.start_time, s.actual_start_time, s.created_at) as start_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as end_time,
      coalesce(s.planned_duration_minutes, 0) as planned_duration_minutes,
      coalesce(s.planned_duration_minutes, 0) as duration_minutes,
      coalesce(s.mode, 'FIXED') as mode,
      null::timestamptz as scheduled_start_time,
      null::timestamptz as scheduled_end_time,
      coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as final_end_time,
      coalesce(s.start_method, 'MANUAL') as start_method,
      greatest(
        0,
        round(
          extract(
            epoch from (
              coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
              - coalesce(s.actual_start_time, s.start_time, s.created_at)
            )
          )
        )::integer - coalesce(s.total_pause_seconds, 0)
      ) as total_played_seconds,
      coalesce(s.total_pause_seconds, 0) as total_pause_seconds,
      case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end as status,
      s.token_number,
      s.token_display,
      s.business_date::text as business_date,
      coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) as eff_ts,
      true as is_session
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    left join public.booking_groups bg on bg.id = s.group_id
    where s.status in ('completed', 'cancelled')
      and (
        v_win_start is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at) < v_win_end_excl
      )

    union all

    select
      ('booking-' || b.id) as rec_id,
      ''::text as session_id,
      b.id as booking_id,
      b.group_id,
      coalesce(nullif(btrim(b.group_name), ''), nullif(btrim(bg.name), ''), b.customer_name) as group_name_candidate,
      coalesce(nullif(btrim(b.group_id), ''), 'booking-' || b.id) as group_key,
      b.station_id,
      coalesce(st.name, b.station_id) as station_name,
      st.label as station_label,
      b.setup_type_id,
      b.setup_title,
      b.platform,
      coalesce(st.category, '') as category,
      coalesce(b.tier, st.tier) as tier,
      coalesce(nullif(btrim(b.customer_name), ''), 'Customer') as customer_name,
      b.customer_phone,
      greatest(1, coalesce(b.player_count, 1)) as player_count,
      greatest(1, coalesce(b.player_count, 1)) as initial_player_count,
      coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at) as actual_start_time,
      coalesce(b.scheduled_start_time, b.created_at) as start_time,
      coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at) as end_time,
      coalesce(b.duration_minutes, 0) as planned_duration_minutes,
      coalesce(b.duration_minutes, 0) as duration_minutes,
      coalesce(b.mode, 'FIXED') as mode,
      b.scheduled_start_time,
      b.scheduled_end_time,
      coalesce(b.cancelled_at, b.updated_at, b.created_at) as final_end_time,
      coalesce(b.start_method, 'MANUAL') as start_method,
      0 as total_played_seconds,
      0 as total_pause_seconds,
      'CANCELLED'::text as status,
      b.token_number,
      b.token_display,
      b.business_date::text as business_date,
      coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) as eff_ts,
      false as is_session
    from public.bookings b
    left join public.stations st on st.id = b.station_id
    left join public.booking_groups bg on bg.id = b.group_id
    where b.status = 'CANCELLED'
      and not exists (
        select 1
        from public.sessions sx
        where sx.id = b.session_id
          and sx.status in ('completed', 'cancelled')
      )
      and (
        v_win_start is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) >= v_win_start
      )
      and (
        v_win_end_excl is null
        or coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time) < v_win_end_excl
      )
  ),
  filtered_records as (
    select r.*
    from raw_records r
    where (v_station_id is null or r.station_id = v_station_id)
      and (v_mode = 'ALL' or upper(r.mode) = v_mode)
      and (v_status = 'ALL' or r.status = v_status)
      and (
        v_search_pattern is null
        or r.customer_name ilike v_search_pattern escape '\'
        or coalesce(r.customer_phone, '') ilike v_search_pattern escape '\'
        or coalesce(r.token_display, '') ilike v_search_pattern escape '\'
        or (
          r.token_number is not null
          and (
            r.token_number::text ilike v_search_pattern escape '\'
            or ('#' || lpad(r.token_number::text, 3, '0')) ilike v_search_pattern escape '\'
          )
        )
        or coalesce(r.group_id, '') ilike v_search_pattern escape '\'
        or coalesce(r.group_name_candidate, '') ilike v_search_pattern escape '\'
      )
  ),
  summary_totals as (
    select
      count(*)::integer as total_sessions,
      count(*) filter (where status = 'COMPLETED')::integer as completed_count,
      count(*) filter (where status = 'CANCELLED')::integer as cancelled_count
    from filtered_records
  ),
  grouped_meta as (
    select
      f.group_key,
      max(f.eff_ts) as group_sort_ts,
      count(*)::integer as total_setups,
      sum(f.player_count)::integer as total_players,
      case when bool_or(f.status = 'COMPLETED') then 'COMPLETED' else 'CANCELLED' end as group_status,
      (array_agg(f.group_id order by f.eff_ts desc, f.rec_id desc))[1] as group_id,
      (array_agg(f.customer_name order by f.eff_ts desc, f.rec_id desc))[1] as group_name,
      (array_agg(f.customer_phone order by f.eff_ts desc, f.rec_id desc))[1] as customer_phone,
      (array_agg(f.token_number order by f.eff_ts desc, f.rec_id desc))[1] as token_number,
      (array_agg(f.token_display order by f.eff_ts desc, f.rec_id desc))[1] as token_display,
      (array_agg(f.business_date order by f.eff_ts desc, f.rec_id desc))[1] as business_date,
      to_char(((max(f.eff_ts)) at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as group_date_str
    from filtered_records f
    group by f.group_key
  ),
  total_groups_count as (
    select count(*)::integer as total_groups from grouped_meta
  ),
  paged_groups_meta as (
    select gm.*
    from grouped_meta gm
    order by gm.group_sort_ts desc, gm.group_key desc
    limit v_limit
    offset v_offset
  ),
  paged_hydrated_records as (
    select
      f.group_key,
      f.rec_id,
      f.eff_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', f.rec_id,
          'sessionId', f.session_id,
          'bookingId', f.booking_id,
          'groupId', f.group_id,
          'stationId', f.station_id,
          'stationName', f.station_name,
          'stationLabel', f.station_label,
          'setupTypeId', f.setup_type_id,
          'setupTitle', f.setup_title,
          'platform', f.platform,
          'category', f.category,
          'tier', f.tier,
          'customerName', f.customer_name,
          'customerPhone', f.customer_phone,
          'playerCount', f.player_count,
          'initialPlayerCount', f.initial_player_count,
          'actualStartTime', f.actual_start_time,
          'startTime', f.start_time,
          'endTime', f.end_time,
          'plannedDurationMinutes', f.planned_duration_minutes,
          'durationMinutes', f.duration_minutes,
          'mode', f.mode,
          'scheduledStartTime', f.scheduled_start_time,
          'scheduledEndTime', f.scheduled_end_time,
          'finalEndTime', f.final_end_time,
          'startMethod', f.start_method,
          'totalPlayedSeconds', f.total_played_seconds,
          'totalPauseSeconds', f.total_pause_seconds,
          'status', f.status,
          'tokenNumber', f.token_number,
          'tokenDisplay', f.token_display,
          'businessDate', f.business_date,
          'completedAt', f.eff_ts,
          'extensions', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', e.id,
              'sessionId', e.session_id,
              'addedMinutes', e.added_minutes,
              'createdAt', e.created_at
            ) order by e.created_at asc, e.id asc)
            from public.session_extensions e
            where e.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'playerChanges', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', c.id,
              'sessionId', c.session_id,
              'delta', c.delta,
              'newPlayerCount', c.new_player_count,
              'timestamp', c.changed_at,
              'createdAt', c.created_at
            ) order by c.changed_at asc, c.id asc)
            from public.session_player_changes c
            where c.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'pauseIntervals', case when f.is_session then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', p.id,
              'sessionId', p.session_id,
              'pausedAt', p.paused_at,
              'resumedAt', p.resumed_at,
              'durationSeconds', p.duration_seconds,
              'createdAt', p.created_at
            ) order by p.paused_at asc, p.id asc)
            from public.session_pause_intervals p
            where p.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'transfers', case when f.is_session then coalesce((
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
            ) order by t.transferred_at asc, t.id asc)
            from public.session_transfers t
            where t.session_id = f.session_id
          ), '[]'::jsonb) else '[]'::jsonb end,
          'sessionBill', case when f.is_session then (
            select public.rd_session_bill_json(sb.id)
            from public.session_bills sb
            where sb.session_id = f.session_id
            limit 1
          ) else null end,
          'pendingFoodBill', case when f.is_session then (
            select public.rd_session_pending_food_bill_json(sp.id)
            from public.session_pending_food_bills sp
            where sp.session_id = f.session_id
            limit 1
          ) else null end,
          'hasUnbilledFood', case when f.is_session and f.status = 'COMPLETED' then (
            not exists (select 1 from public.session_bills sb where sb.session_id = f.session_id)
            and public.rd_session_has_unbilled_food(f.session_id)
          ) else false end
        )
      ) as record_json
    from paged_groups_meta pgm
    join filtered_records f on f.group_key = pgm.group_key
  ),
  assembled_groups as (
    select
      pgm.group_key,
      pgm.group_sort_ts,
      jsonb_strip_nulls(
        jsonb_build_object(
          'id', pgm.group_key,
          'groupId', pgm.group_id,
          'groupName', pgm.group_name,
          'customerPhone', pgm.customer_phone,
          'date', pgm.group_date_str,
          'totalSetups', pgm.total_setups,
          'totalPlayers', pgm.total_players,
          'status', pgm.group_status,
          'tokenNumber', pgm.token_number,
          'tokenDisplay', pgm.token_display,
          'businessDate', pgm.business_date,
          'completedAt', pgm.group_sort_ts,
          'records', coalesce((
            select jsonb_agg(phr.record_json order by phr.eff_ts desc, phr.rec_id desc)
            from paged_hydrated_records phr
            where phr.group_key = pgm.group_key
          ), '[]'::jsonb)
        )
      ) as group_json
    from paged_groups_meta pgm
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(ag.group_json order by ag.group_sort_ts desc, ag.group_key desc)
      from assembled_groups ag
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(phr.record_json order by pgm.group_sort_ts desc, pgm.group_key desc, phr.eff_ts desc, phr.rec_id desc)
      from paged_groups_meta pgm
      join paged_hydrated_records phr on phr.group_key = pgm.group_key
    ), '[]'::jsonb),
    'total', tg.total_groups,
    'page', v_page,
    'limit', v_limit,
    'totalPages', greatest(1, ceil(tg.total_groups::numeric / v_limit::numeric)::integer),
    'summary', jsonb_build_object(
      'totalSessions', st.total_sessions,
      'completedCount', st.completed_count,
      'cancelledCount', st.cancelled_count
    ),
    'dateWindow', jsonb_build_object(
      'dateRange', v_date_range,
      'startDate', case when v_win_start_date is not null then to_char(v_win_start_date, 'YYYY-MM-DD') else null end,
      'endDate', case when v_win_end_date is not null then to_char(v_win_end_date, 'YYYY-MM-DD') else null end
    ),
    'serverTime', now()
  )
  into v_result
  from summary_totals st
  cross join total_groups_count tg;

  return v_result;
end;
$function$;
-- public.rd_get_history_detail(p_id text) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_get_history_detail(p_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
  v_session_id text := null;
  v_booking_id text := null;
  v_result jsonb := null;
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

  if v_id is null then
    return null;
  end if;

  select s.id into v_session_id
  from public.sessions s
  where s.status in ('completed', 'cancelled')
    and (s.id = v_id or s.booking_id = v_id)
  limit 1;

  if v_session_id is not null then
    select jsonb_strip_nulls(
      jsonb_build_object(
        'id', s.id,
        'sessionId', s.id,
        'bookingId', s.booking_id,
        'groupId', s.group_id,
        'stationId', s.station_id,
        'stationName', coalesce(st.name, s.station_id),
        'stationLabel', st.label,
        'setupTypeId', s.setup_type_id,
        'setupTitle', s.setup_title,
        'platform', s.platform,
        'category', coalesce(st.category, ''),
        'tier', coalesce(s.tier, st.tier),
        'customerName', coalesce(nullif(btrim(s.customer_name), ''), 'Customer'),
        'customerPhone', s.customer_phone,
        'playerCount', greatest(1, coalesce(s.player_count, 1)),
        'initialPlayerCount', greatest(1, coalesce(s.initial_player_count, s.player_count, 1)),
        'actualStartTime', coalesce(s.actual_start_time, s.start_time, s.created_at),
        'startTime', coalesce(s.start_time, s.actual_start_time, s.created_at),
        'endTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'plannedDurationMinutes', coalesce(s.planned_duration_minutes, 0),
        'durationMinutes', coalesce(s.planned_duration_minutes, 0),
        'mode', coalesce(s.mode, 'FIXED'),
        'finalEndTime', coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'startMethod', coalesce(s.start_method, 'MANUAL'),
        'totalPlayedSeconds', greatest(
          0,
          round(
            extract(
              epoch from (
                coalesce(s.final_end_time, s.current_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at)
                - coalesce(s.actual_start_time, s.start_time, s.created_at)
              )
            )
          )::integer - coalesce(s.total_pause_seconds, 0)
        ),
        'totalPauseSeconds', coalesce(s.total_pause_seconds, 0),
        'status', case when lower(s.status) = 'cancelled' then 'CANCELLED' else 'COMPLETED' end,
        'tokenNumber', s.token_number,
        'tokenDisplay', s.token_display,
        'businessDate', s.business_date::text,
        'completedAt', coalesce(s.final_end_time, s.completed_at, s.updated_at, s.actual_start_time, s.created_at),
        'extensions', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', e.id, 'sessionId', e.session_id, 'addedMinutes', e.added_minutes, 'createdAt', e.created_at
          ) order by e.created_at asc, e.id asc)
          from public.session_extensions e where e.session_id = s.id
        ), '[]'::jsonb),
        'playerChanges', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', c.id, 'sessionId', c.session_id, 'delta', c.delta, 'newPlayerCount', c.new_player_count, 'timestamp', c.changed_at, 'createdAt', c.created_at
          ) order by c.changed_at asc, c.id asc)
          from public.session_player_changes c where c.session_id = s.id
        ), '[]'::jsonb),
        'pauseIntervals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', p.id, 'sessionId', p.session_id, 'pausedAt', p.paused_at, 'resumedAt', p.resumed_at, 'durationSeconds', p.duration_seconds, 'createdAt', p.created_at
          ) order by p.paused_at asc, p.id asc)
          from public.session_pause_intervals p where p.session_id = s.id
        ), '[]'::jsonb),
        'transfers', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', t.id, 'sessionId', t.session_id, 'fromStationId', t.from_station_id, 'fromStationName', t.from_station_name,
            'toStationId', t.to_station_id, 'toStationName', t.to_station_name, 'reason', t.reason,
            'markSourceOutOfService', t.mark_source_out_of_service, 'transferredAt', t.transferred_at, 'createdAt', t.created_at
          ) order by t.transferred_at asc, t.id asc)
          from public.session_transfers t where t.session_id = s.id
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
        'hasUnbilledFood', (
          s.status = 'completed'
          and not exists (select 1 from public.session_bills sb where sb.session_id = s.id)
          and public.rd_session_has_unbilled_food(s.id)
        )
      )
    )
    into v_result
    from public.sessions s
    left join public.stations st on st.id = s.station_id
    where s.id = v_session_id;

    return v_result;
  end if;

  v_booking_id := case when v_id like 'booking-%' then substr(v_id, 9) else v_id end;
  select jsonb_strip_nulls(
    jsonb_build_object(
      'id', 'booking-' || b.id,
      'sessionId', ''::text,
      'bookingId', b.id,
      'groupId', b.group_id,
      'stationId', b.station_id,
      'stationName', coalesce(st.name, b.station_id),
      'stationLabel', st.label,
      'setupTypeId', b.setup_type_id,
      'setupTitle', b.setup_title,
      'platform', b.platform,
      'category', coalesce(st.category, ''),
      'tier', coalesce(b.tier, st.tier),
      'customerName', coalesce(nullif(btrim(b.customer_name), ''), 'Customer'),
      'customerPhone', b.customer_phone,
      'playerCount', greatest(1, coalesce(b.player_count, 1)),
      'initialPlayerCount', greatest(1, coalesce(b.player_count, 1)),
      'actualStartTime', coalesce(b.actual_start_time, b.scheduled_start_time, b.created_at),
      'startTime', coalesce(b.scheduled_start_time, b.created_at),
      'endTime', coalesce(b.scheduled_end_time, b.cancelled_at, b.updated_at, b.created_at),
      'plannedDurationMinutes', coalesce(b.duration_minutes, 0),
      'durationMinutes', coalesce(b.duration_minutes, 0),
      'mode', coalesce(b.mode, 'FIXED'),
      'scheduledStartTime', b.scheduled_start_time,
      'scheduledEndTime', b.scheduled_end_time,
      'finalEndTime', coalesce(b.cancelled_at, b.updated_at, b.created_at),
      'startMethod', coalesce(b.start_method, 'MANUAL'),
      'totalPlayedSeconds', 0,
      'totalPauseSeconds', 0,
      'status', 'CANCELLED',
      'tokenNumber', b.token_number,
      'tokenDisplay', b.token_display,
      'businessDate', b.business_date::text,
      'completedAt', coalesce(b.cancelled_at, b.updated_at, b.created_at, b.scheduled_start_time),
      'extensions', '[]'::jsonb,
      'playerChanges', '[]'::jsonb,
      'pauseIntervals', '[]'::jsonb,
      'transfers', '[]'::jsonb
    )
  )
  into v_result
  from public.bookings b
  left join public.stations st on st.id = b.station_id
  where b.id = v_booking_id
    and b.status = 'CANCELLED';

  return v_result;
end;
$function$;
-- public.rd_get_or_create_group_token(p_group_id text, p_business_date date) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_get_or_create_group_token(p_group_id text, p_business_date date)
 RETURNS TABLE(token_num integer, token_disp text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_n integer;
  v_d text;
BEGIN
  IF p_group_id IS NULL OR trim(p_group_id) = '' THEN
    RETURN QUERY SELECT g.token_num, g.token_disp FROM public.rd_generate_daily_token(p_business_date) g;
    RETURN;
  END IF;

  -- Check if already exists on booking_groups
  SELECT bg.token_number, bg.token_display INTO v_n, v_d
  FROM public.booking_groups bg
  WHERE bg.id = p_group_id AND bg.token_number IS NOT NULL;

  IF FOUND AND v_n IS NOT NULL THEN
    RETURN QUERY SELECT v_n, v_d;
    RETURN;
  END IF;

  -- Also check if any existing booking in this group already has a token
  SELECT b.token_number, b.token_display INTO v_n, v_d
  FROM public.bookings b
  WHERE b.group_id = p_group_id AND b.token_number IS NOT NULL
  ORDER BY b.created_at ASC
  LIMIT 1;

  IF FOUND AND v_n IS NOT NULL THEN
    INSERT INTO public.booking_groups (id, name, customer_name, token_number, token_display, business_date, created_at, updated_at)
    VALUES (p_group_id, 'Group ' || p_group_id, 'Group', v_n, v_d, p_business_date, now(), now())
    ON CONFLICT (id) DO UPDATE SET
      token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
      token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
      business_date = coalesce(public.booking_groups.business_date, excluded.business_date),
      updated_at = now();

    RETURN QUERY SELECT v_n, v_d;
    RETURN;
  END IF;

  -- Generate fresh token
  SELECT g.token_num, g.token_disp INTO v_n, v_d
  FROM public.rd_generate_daily_token(p_business_date) g;

  -- Upsert into booking_groups so subsequent allocations immediately find and reuse it
  INSERT INTO public.booking_groups (id, name, customer_name, token_number, token_display, business_date, created_at, updated_at)
  VALUES (p_group_id, 'Group ' || p_group_id, 'Group', v_n, v_d, p_business_date, now(), now())
  ON CONFLICT (id) DO UPDATE SET
    token_number = coalesce(public.booking_groups.token_number, excluded.token_number),
    token_display = coalesce(public.booking_groups.token_display, excluded.token_display),
    business_date = coalesce(public.booking_groups.business_date, excluded.business_date),
    updated_at = now();

  RETURN QUERY SELECT v_n, v_d;
END;
$function$;
-- public.rd_get_wallet_home_overview(p_member_limit integer, p_transaction_limit integer, p_expiring_days integer) secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_get_wallet_home_overview(p_member_limit integer DEFAULT 8, p_transaction_limit integer DEFAULT 8, p_expiring_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor text := public.rd_pos_require_staff();
  v_member_limit integer := least(greatest(coalesce(p_member_limit,8),1),30);
  v_transaction_limit integer := least(greatest(coalesce(p_transaction_limit,8),1),30);
  v_expiring_days integer := least(greatest(coalesce(p_expiring_days,7),1),30);
  v_wallet_pool bigint;
  v_registered bigint;
  v_active bigint;
  v_expiring bigint;
  v_expired bigint;
  v_archived bigint;
  v_blocked bigint;
  v_members jsonb;
  v_transactions jsonb;
begin
  select coalesce(sum(w.balance_inr),0)::bigint
  into v_wallet_pool
  from public.member_wallets w;

  select
    count(*),
    count(*) filter (where m.membership_status = 'ACTIVE' and m.expires_at > now()),
    count(*) filter (where m.membership_status = 'ACTIVE' and m.expires_at > now()
      and m.expires_at <= now() + make_interval(days => v_expiring_days)),
    count(*) filter (where m.membership_status = 'ACTIVE' and m.expires_at <= now()
      and now() <= ((m.expires_at at time zone 'Asia/Kolkata' + interval '2 months') at time zone 'Asia/Kolkata')),
    count(*) filter (where m.membership_status = 'ARCHIVED' or
      (m.membership_status = 'ACTIVE' and now() > ((m.expires_at at time zone 'Asia/Kolkata' + interval '2 months') at time zone 'Asia/Kolkata'))),
    count(*) filter (where m.membership_status = 'BLOCKED')
  into v_registered, v_active, v_expiring, v_expired, v_archived, v_blocked
  from public.wallet_members m;

  select coalesce(jsonb_agg(public.rd_wallet_member_json(x.id) order by x.created_at desc),'[]'::jsonb)
  into v_members
  from (
    select id, created_at
    from public.wallet_members
    order by created_at desc
    limit v_member_limit
  ) x;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'transactionId', t.id,
      'memberUuid', m.id,
      'memberId', m.member_id,
      'memberName', m.full_name,
      'gamerTag', m.gamer_tag,
      'avatarSource', m.avatar_source,
      'avatarPath', m.avatar_storage_path,
      'avatarLibraryKey', m.avatar_library_key,
      'transactionType', t.transaction_type,
      'direction', t.direction,
      'amountInr', t.amount_inr,
      'previousBalanceInr', t.previous_balance_inr,
      'resultingBalanceInr', t.resulting_balance_inr,
      'sourceType', t.source_type,
      'sourceId', t.source_id,
      'paymentMethod', t.payment_method,
      'paymentReference', t.payment_reference,
      'createdAt', t.created_at
    ) order by t.created_at desc
  ),'[]'::jsonb)
  into v_transactions
  from (
    select * from public.wallet_transactions
    order by created_at desc
    limit v_transaction_limit
  ) t
  join public.wallet_members m on m.id = t.member_uuid;

  return jsonb_build_object(
    'ok',true,
    'summary',jsonb_build_object(
      'walletPoolInr',v_wallet_pool,
      'registeredCount',v_registered,
      'activeCount',v_active,
      'expiringSoonCount',v_expiring,
      'expiredCount',v_expired,
      'archivedCount',v_archived,
      'blockedCount',v_blocked
    ),
    'members',v_members,
    'transactions',v_transactions,
    'generatedAt',clock_timestamp()
  );
end;
$function$;
-- public.rd_guard_session_bill_item_mutation()
CREATE OR REPLACE FUNCTION public.rd_guard_session_bill_item_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  raise exception 'session_bill_items are strictly immutable and cannot be modified or deleted.';
end;
$function$;
-- public.rd_guard_session_bill_mutation()
CREATE OR REPLACE FUNCTION public.rd_guard_session_bill_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_guard_unbilled_food_session_close()
CREATE OR REPLACE FUNCTION public.rd_guard_unbilled_food_session_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_parse_booking_paid_amount(p_payload jsonb)
CREATE OR REPLACE FUNCTION public.rd_parse_booking_paid_amount(p_payload jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_raw jsonb;
  v_text text;
  v_parsed integer;
begin
  if p_payload is null or not (p_payload ? 'paidAmountInr') then
    return null;
  end if;

  v_raw := p_payload->'paidAmountInr';
  if v_raw is null or jsonb_typeof(v_raw) = 'null' then
    return null;
  end if;

  if jsonb_typeof(v_raw) not in ('number', 'string') then
    raise exception 'Payment amount must be a whole INR integer.' using errcode = '22023';
  end if;

  v_text := btrim(coalesce(p_payload->>'paidAmountInr', ''));
  if v_text = '' then
    return null;
  end if;

  if v_text like '-%' then
    raise exception 'Payment amount cannot be negative.' using errcode = '22023';
  end if;

  if v_text !~ '^[0-9]+$' or length(v_text) > 8 then
    raise exception 'Payment amount must be a valid non-negative integer INR amount.' using errcode = '22023';
  end if;

  v_parsed := v_text::integer;
  if v_parsed < 0 or v_parsed > 10000000 then
    raise exception 'Payment amount is out of supported range (0 to 10000000).' using errcode = '22023';
  end if;

  return v_parsed;
end;
$function$;
-- public.rd_pos_bill_json(p_bill_id uuid)
CREATE OR REPLACE FUNCTION public.rd_pos_bill_json(p_bill_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
          'productSku', i.product_sku,
          'durationMinutes', i.duration_minutes,
          'quantity', coalesce(i.quantity, 1),
          'unitPriceSnapshotInr', i.unit_price_snapshot_inr,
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
          sum(coalesce(i.quantity, 1))::integer as setup_count,
          sum(i.player_count * coalesce(i.quantity, 1))::integer as total_players,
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
$function$;
-- public.rd_pos_calculate_validated_food_lines(p_food_lines jsonb)
CREATE OR REPLACE FUNCTION public.rd_pos_calculate_validated_food_lines(p_food_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_calculate_validated_lines(p_lines jsonb)
CREATE OR REPLACE FUNCTION public.rd_pos_calculate_validated_lines(p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_compute_payment_mode(p_cash integer, p_upi integer, p_total integer)
CREATE OR REPLACE FUNCTION public.rd_pos_compute_payment_mode(p_cash integer, p_upi integer, p_total integer)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_correct_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_correct_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) values (
      v_bill.id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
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
$function$;
-- public.rd_pos_create_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_create_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      base_amount_inr, extension_amount_inr, line_total_inr,
      product_sku, duration_minutes, quantity, unit_price_snapshot_inr,
      sort_order, created_at
    ) values (
      v_bill_id, v_line->>'setupId', v_line->>'setupCodeSnapshot', v_line->>'setupNameSnapshot',
      v_line->>'categorySnapshot', v_line->>'categoryLabelSnapshot', v_line->>'platformSnapshot',
      (v_line->>'playerCount')::smallint, (v_line->>'initialHours')::integer,
      (v_line->>'initialDurationMinutes')::integer, (v_line->>'extensionCount')::integer,
      (v_line->>'extendedMinutes')::integer, (v_line->>'totalDurationMinutes')::integer,
      (v_line->>'hourlyRateSnapshotInr')::integer, (v_line->>'extensionRateSnapshotInr')::integer,
      (v_line->>'baseAmountInr')::integer, (v_line->>'extensionAmountInr')::integer,
      (v_line->>'lineTotalInr')::integer,
      nullif(trim(v_line->>'productSku'), ''),
      nullif(trim(v_line->>'durationMinutes'), '')::integer,
      coalesce(nullif(trim(v_line->>'quantity'), '')::integer, 1),
      nullif(trim(v_line->>'unitPriceSnapshotInr'), '')::integer,
      (v_line->>'sortOrder')::integer, v_now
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
$function$;
-- public.rd_pos_delete_bill(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_delete_bill(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor text;
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    nullif(trim(p_payload->>'mutationId'), ''),
    'posdel_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_payload_hash text;
  v_existing jsonb;
  v_existing_actor text;
  v_existing_hash text;
  v_bill_id_raw text;
  v_bill_id uuid;
  v_expected_version bigint;
  v_acknowledged boolean;
  v_raw_reason text;
  v_reason text;
  v_delete_mode text;
  v_bill public.pos_bills%rowtype;
  v_audit_id uuid := gen_random_uuid();
  v_now timestamptz := now();
  v_audit_json jsonb;
  v_response jsonb;
begin
  v_actor := public.rd_pos_require_admin();

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Deletion payload must be a JSON object.' using errcode = '22023';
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
    raise exception 'billId is required to permanently delete a POS bill.' using errcode = '22023';
  end if;

  begin
    v_bill_id := v_bill_id_raw::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid billId UUID format: %', v_bill_id_raw using errcode = '22023';
  end;

  v_raw_reason := nullif(trim(coalesce(p_payload->>'deletionReason', '')), '');
  v_acknowledged := case
    when p_payload ? 'acknowledged' then coalesce((p_payload->>'acknowledged')::boolean, false)
    when v_raw_reason is not null and length(v_raw_reason) >= 2 then true
    else false
  end;

  if not v_acknowledged then
    raise exception 'Explicit confirmation acknowledgement is required to delete a POS bill.'
      using errcode = '22023';
  end if;

  select * into v_bill
  from public.pos_bills
  where id = v_bill_id
  for update;

  if not found then
    raise exception 'POS bill % not found or already permanently deleted.', v_bill_id_raw
      using errcode = 'P0002';
  end if;

  if p_payload ? 'expectedVersion' and jsonb_typeof(p_payload->'expectedVersion') <> 'null'
     and nullif(trim(p_payload->>'expectedVersion'), '') is not null then
    v_expected_version := public.rd_pos_parse_json_int(p_payload->'expectedVersion', 'expectedVersion')::bigint;
    if v_bill.version <> v_expected_version then
      raise exception 'POS bill % was modified by another session (expected v%, current v%). Refresh before deleting.',
        v_bill.bill_number, v_expected_version, v_bill.version
        using errcode = '40001';
    end if;
  end if;

  if coalesce(v_bill.payment_status, 'PAID') = 'PAID' then
    v_delete_mode := 'VOID_REVERSAL';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion and void reversal of settled POS bill'
    );
  else
    v_delete_mode := 'HARD_DELETE';
    v_reason := coalesce(
      v_raw_reason,
      'Owner/Admin confirmed permanent deletion of unpaid POS bill'
    );
  end if;

  if length(v_reason) < 2 then
    v_reason := 'Owner/Admin confirmed permanent deletion';
  end if;

  insert into public.pos_bill_deletion_audit (
    id,
    bill_number,
    business_date,
    deleted_total_inr,
    cash_amount_inr,
    upi_amount_inr,
    deletion_reason,
    delete_mode,
    payment_status,
    payment_mode,
    customer_name,
    acknowledged,
    deleted_by,
    deleted_at
  )
  values (
    v_audit_id,
    v_bill.bill_number,
    v_bill.business_date,
    v_bill.total_amount_inr,
    v_bill.cash_paid_total_inr,
    v_bill.upi_paid_total_inr,
    v_reason,
    v_delete_mode,
    coalesce(v_bill.payment_status, 'PAID'),
    v_bill.payment_mode,
    v_bill.customer_name,
    true,
    v_actor,
    v_now
  );

  -- Authorize controlled deletion through immutability triggers inside this transaction only
  perform set_config('rd_pos.allow_permanent_delete', 'on', true);

  -- Remove all linked child records atomically before deleting bill header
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
    'businessDate', to_char(v_bill.business_date, 'YYYY-MM-DD'),
    'deletedTotalInr', v_bill.total_amount_inr,
    'cashAmountInr', v_bill.cash_paid_total_inr,
    'upiAmountInr', v_bill.upi_paid_total_inr,
    'deletionReason', v_reason,
    'deleteMode', v_delete_mode,
    'deletedBy', v_actor,
    'deletedAtIso', v_now
  );

  v_response := jsonb_build_object(
    'ok', true,
    'deletedBillId', v_bill.id::text,
    'billNumber', v_bill.bill_number,
    'deleteMode', v_delete_mode,
    'deletionAudit', v_audit_json
  );

  perform public.rd_pos_record_mutation_result(
    v_mutation_id, 'pos_delete_bill', null, v_payload_hash, v_response, v_actor, p_client_timestamp
  );

  return v_response;
end;
$function$;
-- public.rd_pos_delete_pricing_tier(p_category text, p_setup_id text, p_player_count integer) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_delete_pricing_tier(p_category text, p_setup_id text DEFAULT NULL::text, p_player_count integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_get_bill(p_bill_id text)
CREATE OR REPLACE FUNCTION public.rd_pos_get_bill(p_bill_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_input text;
  v_bill_uuid uuid;
  v_result jsonb;
begin
  perform public.rd_pos_require_staff();

  v_input := nullif(trim(p_bill_id), '');
  if v_input is null then
    raise exception 'billId is required.';
  end if;

  if upper(v_input) ~ '^RD-[0-9]{5,}$' then
    select b.id
    into v_bill_uuid
    from public.pos_bills b
    where b.bill_number = upper(v_input);

    if v_bill_uuid is null then
      raise exception 'POS bill % not found.', upper(v_input);
    end if;
  else
    begin
      v_bill_uuid := v_input::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid billId or RD Bill ID format: %', v_input;
    end;
  end if;

  v_result := public.rd_pos_bill_json(v_bill_uuid);
  if v_result is null then
    raise exception 'POS bill % not found.', v_input;
  end if;

  return v_result;
end;
$function$;
-- public.rd_pos_get_financials(p_filter jsonb) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_get_financials(p_filter jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      coalesce(sum(i.player_count * coalesce(i.quantity, 1)), 0)::integer as total_players,
      coalesce(sum(i.initial_hours * coalesce(i.quantity, 1)), 0)::integer as total_hours,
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
$function$;
-- public.rd_pos_get_pricing_rules()
CREATE OR REPLACE FUNCTION public.rd_pos_get_pricing_rules()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_guard_bill_food_item_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_bill_food_item_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_guard_bill_item_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_bill_item_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_items rows cannot be updated directly; use rd_pos_correct_bill().';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_correction_update', true) is distinct from 'on'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Direct DELETE on pos_bill_items is forbidden; use rd_pos_* RPCs.';
  end if;

  return old;
end;
$function$;
-- public.rd_pos_guard_bill_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_bill_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'DELETE' then
    if current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
      raise exception 'Direct DELETE on pos_bills is forbidden; use rd_pos_delete_bill().';
    end if;
    return old;
  end if;

  if current_setting('rd_pos.allow_correction_update', true) is distinct from 'on' then
    raise exception 'Direct UPDATE on pos_bills is forbidden; use rd_pos_correct_bill().';
  end if;

  if new.id is distinct from old.id
    or new.bill_number is distinct from old.bill_number
    or new.business_date is distinct from old.business_date
    or new.pricing_snapshot_at is distinct from old.pricing_snapshot_at
    or new.pricing_version is distinct from old.pricing_version
    or new.created_at is distinct from old.created_at
    or new.created_by is distinct from old.created_by then
    raise exception 'Identity fields (UUID, RD Bill ID, business_date, creator metadata) cannot be changed.';
  end if;

  return new;
end;
$function$;
-- public.rd_pos_guard_correction_audit_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_correction_audit_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_correction_audit entries are immutable.';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Direct DELETE on pos_bill_correction_audit is forbidden; use rd_pos_delete_bill().';
  end if;

  return old;
end;
$function$;
-- public.rd_pos_guard_deletion_audit_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_deletion_audit_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  raise exception 'pos_bill_deletion_audit records are strictly append-only accountability logs and cannot be %.',
    lower(tg_op);
end;
$function$;
-- public.rd_pos_guard_payment_mutation()
CREATE OR REPLACE FUNCTION public.rd_pos_guard_payment_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if tg_op = 'UPDATE' then
    raise exception 'pos_bill_payments ledger entries are append-only and cannot be updated.';
  end if;

  if tg_op = 'DELETE'
    and current_setting('rd_pos.allow_permanent_delete', true) is distinct from 'on' then
    raise exception 'Payment records cannot be deleted individually; use rd_pos_delete_bill() for permanent bill deletion.';
  end if;

  return old;
end;
$function$;
-- public.rd_pos_list_bills(p_filter jsonb)
CREATE OR REPLACE FUNCTION public.rd_pos_list_bills(p_filter jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
              or lower(coalesce(i.product_sku, '')) like ('%' || v_setup_query || '%')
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
$function$;
-- public.rd_pos_next_rd_bill_id()
CREATE OR REPLACE FUNCTION public.rd_pos_next_rd_bill_id()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_seq bigint;
begin
  v_seq := nextval('public.pos_rd_bill_seq');
  if v_seq < 100000 then
    return 'RD-' || lpad(v_seq::text, 5, '0');
  end if;
  return 'RD-' || v_seq::text;
end;
$function$;
-- public.rd_pos_normalize_duration_options(p_category text, p_options jsonb) secdef=false config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_normalize_duration_options(p_category text, p_options jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_parse_json_int(p_val jsonb, p_field text) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_parse_json_int(p_val jsonb, p_field text)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_num numeric;
begin
  if p_val is null or jsonb_typeof(p_val) = 'null' then
    raise exception '% is required.', p_field;
  end if;

  if jsonb_typeof(p_val) not in ('number', 'string') then
    raise exception '% must be an integer.', p_field;
  end if;

  begin
    v_num := (p_val #>> '{}')::numeric;
  exception when others then
    raise exception '% must be a valid integer.', p_field;
  end;

  if v_num <> floor(v_num) or v_num > 2147483647 or v_num < -2147483648 then
    raise exception '% must be a whole integer.', p_field;
  end if;

  return v_num::integer;
end;
$function$;
-- public.rd_pos_payload_hash(p_payload jsonb) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_payload_hash(p_payload jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  select encode(sha256(convert_to(coalesce(p_payload, '{}'::jsonb)::text, 'UTF8')), 'hex');
$function$;
-- public.rd_pos_record_mutation_result(p_mutation_id text, p_operation text, p_entity_id uuid, p_payload_hash text, p_result jsonb, p_actor_uid text, p_client_timestamp timestamp with time zone)
CREATE OR REPLACE FUNCTION public.rd_pos_record_mutation_result(p_mutation_id text, p_operation text, p_entity_id uuid, p_payload_hash text, p_result jsonb, p_actor_uid text, p_client_timestamp timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  insert into public.pos_mutation_receipts (
    mutation_id, operation, entity_id, payload_hash, result, actor_uid, client_timestamp
  ) values (
    p_mutation_id, p_operation, p_entity_id, p_payload_hash, p_result, p_actor_uid, p_client_timestamp
  )
  on conflict (mutation_id) do nothing;
$function$;
-- public.rd_pos_require_admin() secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_require_admin()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor text;
  v_role text;
begin
  v_actor := public.rd_pos_require_staff();
  v_role := public.rd_get_food_menu_role();

  if v_role not in ('OWNER', 'ADMIN') then
    raise exception 'Only authorized Owners or Admins can permanently delete POS bills.'
      using errcode = '42501';
  end if;

  return v_actor;
end;
$function$;
-- public.rd_pos_require_staff()
CREATE OR REPLACE FUNCTION public.rd_pos_require_staff()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := coalesce(nullif(btrim(auth.jwt()->>'sub'), ''), '');
begin
  if not public.is_rd_firebase_staff() or v_actor = '' then
    raise exception 'Authenticated RD Dashboard staff access is required.'
      using errcode = '42501';
  end if;

  return v_actor;
end;
$function$;
-- public.rd_pos_resolve_payment_split(p_payment jsonb, p_total integer)
CREATE OR REPLACE FUNCTION public.rd_pos_resolve_payment_split(p_payment jsonb, p_total integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
declare
  v_cash integer := 0;
  v_upi integer := 0;
  v_declared_mode text;
  v_derived_mode text;
  v_manual_cash integer;
  v_ref_note text;
begin
  if p_payment is null or jsonb_typeof(p_payment) <> 'object' then
    raise exception 'Payment details are required to create a POS bill.';
  end if;

  v_ref_note := nullif(trim(p_payment->>'referenceNote'), '');
  v_declared_mode := upper(nullif(trim(p_payment->>'mode'), ''));

  if (p_payment ? 'cashAmountInr') or (p_payment ? 'upiAmountInr') then
    v_cash := case
      when p_payment ? 'cashAmountInr' and jsonb_typeof(p_payment->'cashAmountInr') <> 'null'
        then public.rd_pos_parse_json_int(p_payment->'cashAmountInr', 'cashAmountInr')
      else 0
    end;
    v_upi := case
      when p_payment ? 'upiAmountInr' and jsonb_typeof(p_payment->'upiAmountInr') <> 'null'
        then public.rd_pos_parse_json_int(p_payment->'upiAmountInr', 'upiAmountInr')
      else 0
    end;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, p_total);
    if v_declared_mode is not null and v_declared_mode <> v_derived_mode then
      raise exception 'Payment mode (%) does not match Cash (Rs %) + UPI (Rs %).',
        v_declared_mode, v_cash, v_upi;
    end if;
  elsif v_declared_mode is not null then
    if v_declared_mode = 'FULL_CASH' then
      v_cash := p_total;
      v_upi := 0;
    elsif v_declared_mode = 'FULL_UPI' then
      v_cash := 0;
      v_upi := p_total;
    elsif v_declared_mode = 'PARTIAL_CASH_UPI' then
      v_manual_cash := public.rd_pos_parse_json_int(p_payment->'manualCashAmountInr', 'manualCashAmountInr');
      if v_manual_cash < 0 or v_manual_cash > p_total then
        raise exception 'manualCashAmountInr (Rs %) must be between 0 and bill total (Rs %).',
          v_manual_cash, p_total;
      end if;
      v_cash := v_manual_cash;
      v_upi := p_total - v_manual_cash;
    else
      raise exception 'Unsupported payment mode "%". Use FULL_CASH, FULL_UPI, or PARTIAL_CASH_UPI.',
        v_declared_mode;
    end if;

    v_derived_mode := public.rd_pos_compute_payment_mode(v_cash, v_upi, p_total);
  else
    raise exception 'Payment must specify Cash/UPI amounts or a valid mode.';
  end if;

  return jsonb_build_object(
    'paymentMode', v_derived_mode,
    'cashAmountInr', v_cash,
    'upiAmountInr', v_upi,
    'totalReceivedInr', v_cash + v_upi,
    'referenceNote', v_ref_note
  );
end;
$function$;
-- public.rd_pos_update_pricing_rule(p_category text, p_player_count integer, p_hourly_rate_inr integer, p_extension_rate_inr integer, p_two_hour_rate_inr integer, p_setup_id text, p_is_active boolean, p_duration_options jsonb) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_update_pricing_rule(p_category text, p_player_count integer, p_hourly_rate_inr integer, p_extension_rate_inr integer, p_two_hour_rate_inr integer DEFAULT NULL::integer, p_setup_id text DEFAULT NULL::text, p_is_active boolean DEFAULT NULL::boolean, p_duration_options jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_upsert_pricing_tier(p_category text, p_setup_id text, p_previous_player_count integer, p_player_count integer, p_duration_options jsonb, p_is_active boolean) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_upsert_pricing_tier(p_category text, p_setup_id text DEFAULT NULL::text, p_previous_player_count integer DEFAULT NULL::integer, p_player_count integer DEFAULT 1, p_duration_options jsonb DEFAULT '[]'::jsonb, p_is_active boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_pos_validate_pricing_rule() secdef=false config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_pos_validate_pricing_rule()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_queue_backup_event()
CREATE OR REPLACE FUNCTION public.rd_queue_backup_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.backup_events (
    backup_event_id,
    entity_id,
    entity_type,
    event_type,
    event_at,
    event_payload,
    month,
    year
  ) values (
    'bkp_' || replace(gen_random_uuid()::text, '-', ''),
    new.entity_id,
    new.entity_type,
    new.event_type,
    new.occurred_at,
    new.payload,
    extract(month from new.occurred_at at time zone 'Asia/Kolkata')::integer,
    extract(year from new.occurred_at at time zone 'Asia/Kolkata')::integer
  );
  return new;
end;
$function$;
-- public.rd_record_mutation_result(p_mutation_id text, p_entity_type text, p_entity_id text, p_operation text, p_payload jsonb, p_result jsonb, p_actor_uid text, p_client_timestamp timestamp with time zone) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_record_mutation_result(p_mutation_id text, p_entity_type text, p_entity_id text, p_operation text, p_payload jsonb, p_result jsonb, p_actor_uid text, p_client_timestamp timestamp with time zone)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  insert into public.mutation_receipts (
    mutation_id, entity_type, entity_id, operation, payload, result, actor_uid, client_timestamp
  ) values (
    p_mutation_id, p_entity_type, p_entity_id, p_operation, p_payload, p_result, p_actor_uid, p_client_timestamp
  ) on conflict (mutation_id) do nothing;
$function$;
-- public.rd_register_wallet_member(p_payload jsonb, p_idempotency_key text) secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_register_wallet_member(p_payload jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor text := public.rd_pos_require_staff();
  v_key text := nullif(btrim(p_idempotency_key), '');
  v_hash text;
  v_name text;
  v_phone text;
  v_gamer_tag text;
  v_email text;
  v_duration integer;
  v_start timestamptz := clock_timestamp();
  v_expiry timestamptz;
  v_avatar_source text;
  v_avatar_path text;
  v_avatar_key text;
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Registration payload must be a JSON object.' using errcode = '22023';
  end if;
  if v_key is null or char_length(v_key) > 160 then
    raise exception 'A valid registration idempotency key is required.' using errcode = '22023';
  end if;

  v_hash := md5(p_payload::text);
  select * into v_member
  from public.wallet_members
  where registration_idempotency_key = v_key;

  if found then
    if v_member.registration_payload_hash <> v_hash then
      raise exception 'Registration idempotency key was reused with different data.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true,
      'replayed', true,
      'member', public.rd_wallet_member_json(v_member.id),
      'walletId', v_wallet.id
    );
  end if;

  v_name := nullif(btrim(coalesce(p_payload->>'fullName', p_payload->>'name')), '');
  v_phone := nullif(btrim(coalesce(p_payload->>'mobileNumber', p_payload->>'mobile')), '');
  v_gamer_tag := nullif(btrim(coalesce(p_payload->>'gamerTag', p_payload->>'gamerUsername')), '');
  v_email := nullif(lower(btrim(p_payload->>'email')), '');

  begin
    v_duration := coalesce(
      nullif(p_payload->>'membershipDurationMonths','')::integer,
      nullif(p_payload->>'durationMonths','')::integer
    );
  exception when others then
    raise exception 'Membership duration must be 1, 3, 6 or 12 months.' using errcode = '22023';
  end;

  if v_name is null or char_length(v_name) < 2 or char_length(v_name) > 100 then
    raise exception 'Enter a valid member name.' using errcode = '22023';
  end if;
  if v_phone is null or char_length(regexp_replace(v_phone, '[^0-9]', '', 'g')) not between 10 and 15 then
    raise exception 'Enter a valid mobile number.' using errcode = '22023';
  end if;
  if v_gamer_tag is not null and char_length(v_gamer_tag) > 40 then
    raise exception 'Gamer tag must be 40 characters or fewer.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if v_duration is null or v_duration not in (1,3,6,12) then
    raise exception 'Membership duration must be 1, 3, 6 or 12 months.' using errcode = '22023';
  end if;

  v_avatar_source := upper(coalesce(nullif(p_payload->>'avatarSource',''),'INITIALS'));
  v_avatar_path := nullif(btrim(p_payload->>'avatarPath'),'');
  v_avatar_key := nullif(btrim(p_payload->>'avatarLibraryKey'),'');

  if v_avatar_source not in ('INITIALS','UPLOAD','LIBRARY') then
    raise exception 'Invalid avatar source.' using errcode = '22023';
  end if;
  if v_avatar_source = 'UPLOAD' and v_avatar_path is null then
    raise exception 'Uploaded avatar storage path is required.' using errcode = '22023';
  end if;
  if v_avatar_source = 'LIBRARY' and v_avatar_key is null then
    raise exception 'Avatar library key is required.' using errcode = '22023';
  end if;
  if v_avatar_path is not null and
    (v_avatar_path ~ '(^/|(^|/)\.\.?(/|$)|//)' or char_length(v_avatar_path) > 500) then
    raise exception 'Invalid avatar storage path.' using errcode = '22023';
  end if;

  if coalesce(nullif(p_payload->>'initialWalletAmountInr','')::bigint, 0) > 0 then
    raise exception 'Initial wallet credit must be processed through a separately verified top-up payment.'
      using errcode = '22023';
  end if;

  v_expiry := (
    (v_start at time zone 'Asia/Kolkata' + make_interval(months => v_duration))
    at time zone 'Asia/Kolkata'
  );

  insert into public.wallet_members (
    full_name, gamer_tag, mobile_number, email,
    avatar_source, avatar_storage_path, avatar_library_key,
    membership_start_at, membership_duration_months, expires_at,
    membership_status, registration_idempotency_key, registration_payload_hash,
    created_by, updated_by
  ) values (
    v_name, v_gamer_tag, v_phone, v_email,
    v_avatar_source, v_avatar_path, v_avatar_key,
    v_start, v_duration, v_expiry,
    'ACTIVE', v_key, v_hash, v_actor, v_actor
  )
  on conflict (registration_idempotency_key) do nothing
  returning * into v_member;

  if v_member.id is null then
    select * into v_member
    from public.wallet_members
    where registration_idempotency_key = v_key;
    if v_member.registration_payload_hash <> v_hash then
      raise exception 'Registration idempotency key was reused with different data.' using errcode = '23505';
    end if;
    select * into v_wallet from public.member_wallets where member_uuid = v_member.id;
    return jsonb_build_object(
      'ok', true, 'replayed', true,
      'member', public.rd_wallet_member_json(v_member.id),
      'walletId', v_wallet.id
    );
  end if;

  insert into public.member_wallets (
    member_uuid, currency_code, balance_inr, wallet_status, created_by, updated_by
  ) values (
    v_member.id, 'INR', 0, 'ACTIVE', v_actor, v_actor
  ) returning * into v_wallet;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason
  ) values (
    v_member.id, 'MEMBER_REGISTERED', v_actor, null,
    jsonb_build_object(
      'memberId', v_member.member_id,
      'membershipDurationMonths', v_duration,
      'expiresAt', v_expiry,
      'cardTheme', v_member.card_theme
    ),
    'Member registered'
  );

  return jsonb_build_object(
    'ok', true,
    'replayed', false,
    'member', public.rd_wallet_member_json(v_member.id),
    'walletId', v_wallet.id
  );
end;
$function$;
-- public.rd_require_food_menu_firebase_account()
CREATE OR REPLACE FUNCTION public.rd_require_food_menu_firebase_account()
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_uid text;
BEGIN
  IF coalesce(auth.jwt()->>'role', '') = 'service_role' THEN
    RETURN coalesce(nullif(btrim(auth.jwt()->>'sub'), ''), 'service_role');
  END IF;

  IF NOT public.is_rd_firebase_staff() THEN
    RAISE EXCEPTION 'Approved RD Dashboard staff access is required.'
      USING ERRCODE = '42501';
  END IF;

  v_uid := nullif(btrim(auth.jwt()->>'sub'), '');
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'A verified RD Dashboard Firebase UID is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_uid;
END;
$function$;
-- public.rd_reschedule_booking_group(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone)
CREATE OR REPLACE FUNCTION public.rd_reschedule_booking_group(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor text := coalesce(
    nullif(auth.jwt()->>'sub', ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_assignments jsonb := '[]'::jsonb;
  v_item jsonb;
  v_group_id text;
  v_start timestamptz;
  v_req_duration integer;
  v_eff_duration integer;
  v_new_date date;
  v_open timestamptz;
  v_close timestamptz;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_setup public.setup_types%rowtype;
  v_other public.bookings%rowtype;
  v_booking_id text;
  v_station_id text;
  v_booking_ids text[] := '{}'::text[];
  v_station_ids text[] := '{}'::text[];
  v_first_booking_id text;
  v_first_entity_id text;
  v_end timestamptz;
  v_result jsonb;
  v_updated jsonb := '[]'::jsonb;
  v_conflict jsonb;
  i integer;
begin
  if auth.role() <> 'service_role' and (not public.is_rd_firebase_staff() or v_actor = '') then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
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

  v_start := coalesce(
    nullif(p_payload->>'scheduledStartTime', ''),
    nullif(p_payload->>'newStartTime', '')
  )::timestamptz;
  if v_start is null then
    raise exception 'scheduledStartTime or newStartTime is required.';
  end if;

  v_req_duration := nullif(p_payload->>'durationMinutes', '')::integer;
  if v_req_duration is not null and (v_req_duration < 10 or v_req_duration > 300) then
    raise exception 'Booking duration must be between 10 minutes and 5 hours.';
  end if;

  v_new_date := (v_start at time zone 'Asia/Kolkata')::date;
  v_open := (v_new_date::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close := (v_new_date::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_start < v_open or v_start >= v_close then
    raise exception 'Group rescheduled start time must fit within 10:00 AM to 11:30 PM operating hours.';
  end if;

  if jsonb_typeof(p_payload->'assignments') = 'array'
     and jsonb_array_length(p_payload->'assignments') > 0 then
    v_assignments := p_payload->'assignments';
  else
    v_group_id := nullif(trim(coalesce(p_payload->>'groupId', '')), '');
    if v_group_id is null then
      raise exception 'assignments or groupId is required.';
    end if;
    select coalesce(
      jsonb_agg(
        jsonb_build_object('bookingId', b.id, 'stationId', b.station_id)
        order by b.created_at asc
      ),
      '[]'::jsonb
    )
    into v_assignments
    from public.bookings b
    where b.group_id = v_group_id
      and b.status in ('SCHEDULED', 'READY');

    if jsonb_array_length(v_assignments) = 0 then
      raise exception 'No movable bookings found for group %.', v_group_id;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_assignments)
  loop
    v_booking_id := nullif(trim(coalesce(v_item->>'bookingId', '')), '');
    if v_booking_id is null then
      raise exception 'Each reschedule assignment requires bookingId.';
    end if;

    select * into v_booking from public.bookings where id = v_booking_id for update;
    if not found then
      raise exception 'Booking % not found.', v_booking_id;
    end if;
    if v_booking.status not in ('SCHEDULED', 'READY') then
      raise exception 'Only SCHEDULED or READY bookings can be rescheduled (got %).', v_booking.status;
    end if;

    v_station_id := coalesce(nullif(trim(coalesce(v_item->>'stationId', '')), ''), v_booking.station_id);
    if v_booking_id = any(v_booking_ids) or v_station_id = any(v_station_ids) then
      raise exception 'Duplicate booking or setup assignment in group reschedule.';
    end if;

    select * into v_station from public.stations where id = v_station_id for update;
    if not found then
      raise exception 'Target station % not found.', v_station_id;
    end if;
    if v_station.status = 'maintenance' then
      raise exception 'Station % is under maintenance.', v_station.name;
    end if;

    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    if not (v_booking.player_count = any(v_setup.allowed_player_counts)) then
      raise exception 'Player count for booking % is not supported by %.', v_booking_id, v_station.name;
    end if;

    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    if v_eff_duration < 10 or v_eff_duration > 300 then
      raise exception 'Booking duration must be between 10 minutes and 5 hours.';
    end if;
    v_end := v_start + make_interval(mins => v_eff_duration);
    if v_end > v_close then
      raise exception 'Group item on station % extends past 11:30 PM closing boundary.', v_station.name;
    end if;

    v_booking_ids := array_append(v_booking_ids, v_booking_id);
    v_station_ids := array_append(v_station_ids, v_station_id);
    if v_first_booking_id is null then
      v_first_booking_id := v_booking_id;
    end if;
    if v_group_id is null and v_booking.group_id is not null then
      v_group_id := v_booking.group_id;
    end if;
  end loop;

  v_first_entity_id := coalesce(nullif(v_group_id, ''), v_first_booking_id);

  for i in 1 .. coalesce(array_length(v_booking_ids, 1), 0)
  loop
    v_booking_id := v_booking_ids[i];
    v_station_id := v_station_ids[i];
    select * into v_booking from public.bookings where id = v_booking_id;
    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_eff_duration);

    if v_eff_duration < 60 or mod(v_eff_duration, 30) <> 0 then
      select * into v_other
      from public.bookings b
      where b.station_id = any(v_station_ids)
        and b.id <> all(v_booking_ids)
        and b.status in ('SCHEDULED', 'READY')
        and b.scheduled_start_time > v_start
      order by b.scheduled_start_time asc
      limit 1;

      if not found then
        raise exception 'Booking duration (% minutes) outside 60–300m 30-minute increments is only permitted when justified by an upcoming confirmed booking.', v_eff_duration;
      end if;

      if (v_end + interval '5 minutes') > v_other.scheduled_start_time then
        raise exception 'Short-gap group booking must finish at least 5 minutes before the next booking at %.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
      end if;
    end if;

    if not coalesce((p_payload->>'overrideConflict')::boolean, false) then
      if exists (
        select 1 from public.sessions s
        where s.station_id = v_station_id
          and s.status in ('active', 'paused')
          and s.id is distinct from v_booking.session_id
          and (s.current_end_time is null or s.current_end_time > (v_start - interval '1 minute'))
          and s.actual_start_time < (v_end + interval '1 minute')
      ) then
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', 'Reschedule slot overlaps an active playing session.',
          'conflictData', jsonb_build_object('type', 'RESCHEDULE_VS_SESSION', 'stationId', v_station_id)
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;

      select * into v_other
      from public.bookings b
      where b.station_id = v_station_id
        and b.id <> all(v_booking_ids)
        and b.status in ('SCHEDULED', 'READY', 'ACTIVE')
        and (
          (
            b.scheduled_start_time > v_start
            and b.status in ('SCHEDULED', 'READY')
            and b.scheduled_start_time < (v_end + interval '5 minutes')
            and b.scheduled_end_time > v_start
          )
          or (
            b.scheduled_start_time < (v_end + interval '1 minute')
            and b.scheduled_end_time > (v_start - interval '1 minute')
          )
        )
      order by b.scheduled_start_time asc
      limit 1;

      if found then
        v_conflict := public.rd_conflict_json(
          v_station_id,
          'BOOKING_VS_BOOKING',
          public.rd_booking_json(v_booking_id),
          public.rd_booking_json(v_other.id),
          0,
          case
            when v_other.scheduled_start_time >= v_end
                 and v_other.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'Rescheduled group booking overlaps an existing reservation.'
          end
        );
        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', case
            when v_other.scheduled_start_time >= v_end
                 and v_other.scheduled_start_time < (v_end + interval '5 minutes')
            then format('Booking must end at least 5 minutes before upcoming reservation at %s.', to_char(v_other.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM'))
            else 'A selected setup already has an overlapping reservation.'
          end,
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group', p_payload, v_result, v_actor, p_client_timestamp);
        return v_result;
      end if;
    end if;
  end loop;

  for i in 1 .. coalesce(array_length(v_booking_ids, 1), 0)
  loop
    v_booking_id := v_booking_ids[i];
    v_station_id := v_station_ids[i];
    select * into v_booking from public.bookings where id = v_booking_id;
    select * into v_station from public.stations where id = v_station_id;
    select * into v_setup from public.setup_types where id = v_station.setup_type_id;
    v_eff_duration := coalesce(v_req_duration, v_booking.duration_minutes);
    v_end := v_start + make_interval(mins => v_eff_duration);

    update public.bookings
    set station_id = v_station.id,
        setup_type_id = v_setup.id,
        setup_title = v_setup.title,
        platform = v_setup.platform,
        tier = v_station.tier,
        scheduled_date = v_new_date,
        scheduled_start_time = v_start,
        scheduled_end_time = v_end,
        duration_minutes = v_eff_duration,
        version = version + 1
    where id = v_booking_id;

    v_updated := v_updated || public.rd_booking_json(v_booking_id);
  end loop;

  v_result := jsonb_build_object(
    'ok', true,
    'booking', v_updated->0,
    'updatedBookings', v_updated
  );
  perform public.rd_record_mutation_result(
    v_mutation_id, 'BOOKING', v_first_entity_id, 'reschedule_booking_group',
    p_payload, v_result, v_actor, p_client_timestamp
  );
  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'BOOKING',
    v_first_entity_id,
    'BOOKING_GROUP_RESCHEDULED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;
-- public.rd_search_wallet_members(p_query text, p_limit integer, p_offset integer) secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_search_wallet_members(p_query text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor text := public.rd_pos_require_staff();
  v_query text := lower(btrim(coalesce(p_query,'')));
  v_digits text := regexp_replace(coalesce(p_query,''), '[^0-9]', '', 'g');
  v_limit integer := least(greatest(coalesce(p_limit,20),1),50);
  v_offset integer := greatest(coalesce(p_offset,0),0);
  v_results jsonb;
  v_total bigint;
begin
  if v_query = '' then
    return jsonb_build_object('ok',true,'query','', 'total',0,'results','[]'::jsonb);
  end if;

  select count(*) into v_total
  from public.wallet_members m
  where
    position(v_query in m.normalized_full_name) > 0
    or position(v_query in m.normalized_gamer_tag) > 0
    or position(v_query in lower(m.member_id)) > 0
    or (v_digits <> '' and position(v_digits in m.normalized_mobile_number) > 0);

  select coalesce(jsonb_agg(public.rd_wallet_member_json(x.id) order by x.sort_rank, x.created_at desc),'[]'::jsonb)
  into v_results
  from (
    select m.id, m.created_at,
      case
        when lower(m.member_id) = v_query then 0
        when m.normalized_full_name = v_query then 1
        when m.normalized_gamer_tag = v_query then 2
        when m.normalized_full_name like v_query || '%' then 3
        else 4
      end as sort_rank
    from public.wallet_members m
    where
      position(v_query in m.normalized_full_name) > 0
      or position(v_query in m.normalized_gamer_tag) > 0
      or position(v_query in lower(m.member_id)) > 0
      or (v_digits <> '' and position(v_digits in m.normalized_mobile_number) > 0)
    order by sort_rank, m.created_at desc
    limit v_limit offset v_offset
  ) x;

  return jsonb_build_object(
    'ok',true,
    'query',p_query,
    'total',v_total,
    'limit',v_limit,
    'offset',v_offset,
    'results',v_results
  );
end;
$function$;
-- public.rd_session_bill_json(p_bill_id uuid) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_session_bill_json(p_bill_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_billing_draft_json(p_session_id text) config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_session_billing_draft_json(p_session_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_billing_require_staff()
CREATE OR REPLACE FUNCTION public.rd_session_billing_require_staff()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_consolidate_food_internal(p_session_id text, p_lock_for_update boolean)
CREATE OR REPLACE FUNCTION public.rd_session_consolidate_food_internal(p_session_id text, p_lock_for_update boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_format_duration_display(p_seconds integer)
CREATE OR REPLACE FUNCTION public.rd_session_format_duration_display(p_seconds integer)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_has_unbilled_food(p_session_id text)
CREATE OR REPLACE FUNCTION public.rd_session_has_unbilled_food(p_session_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_json(p_session_id text) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_session_json(p_session_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    'assignedPlayerSlots', s.assigned_player_slots,
    'originSessionId', s.origin_session_id,
    'parentSessionId', s.parent_session_id,
    'segmentStartTime', s.segment_start_time,
    'segmentPauseSeconds', s.segment_pause_seconds,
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
        'id', t.id,
        'sessionId', t.session_id,
        'sourceSessionId', t.source_session_id,
        'targetSessionId', t.target_session_id,
        'fromStationId', t.from_station_id,
        'fromStationName', t.from_station_name,
        'toStationId', t.to_station_id,
        'toStationName', t.to_station_name,
        'transferredPlayerCount', t.transferred_player_count,
        'transferredPlayerSlots', t.transferred_player_slots,
        'segmentElapsedSeconds', t.segment_elapsed_seconds,
        'previousVersion', t.previous_version,
        'newVersion', t.new_version,
        'actorUid', t.actor_uid,
        'reason', t.reason,
        'markSourceOutOfService', t.mark_source_out_of_service,
        'transferredAt', t.transferred_at,
        'createdAt', t.created_at
      ) order by t.transferred_at asc, t.created_at asc)
      from public.session_transfers t
      where t.session_id = s.id
         or t.source_session_id = s.id
         or t.target_session_id = s.id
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
$function$;
-- public.rd_session_next_bill_number()
CREATE OR REPLACE FUNCTION public.rd_session_next_bill_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_seq bigint := nextval('public.session_bill_seq');
begin
  if v_seq < 100000 then
    return 'SB-' || lpad(v_seq::text, 5, '0');
  end if;
  return 'SB-' || v_seq::text;
end;
$function$;
-- public.rd_session_pending_food_bill_json(p_pending_id uuid)
CREATE OR REPLACE FUNCTION public.rd_session_pending_food_bill_json(p_pending_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_session_sync_draft_internal(p_session_id text, p_actor text, p_mutation_id text, p_set_game_charge boolean, p_game_charge_inr integer, p_has_session_items boolean, p_session_items jsonb, p_has_overrides boolean, p_overrides jsonb)
CREATE OR REPLACE FUNCTION public.rd_session_sync_draft_internal(p_session_id text, p_actor text, p_mutation_id text, p_set_game_charge boolean, p_game_charge_inr integer, p_has_session_items boolean, p_session_items jsonb, p_has_overrides boolean, p_overrides jsonb)
 RETURNS session_billing_drafts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_sessions_track_segment_pause() secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_sessions_track_segment_pause()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_pause_delta integer := 0;
begin
  if new.total_pause_seconds > old.total_pause_seconds
     and new.segment_start_time is not null
     and new.segment_start_time is not distinct from old.segment_start_time then
    v_pause_delta := new.total_pause_seconds - old.total_pause_seconds;
    new.segment_pause_seconds := greatest(0, coalesce(old.segment_pause_seconds, 0) + v_pause_delta);
  end if;
  return new;
end;
$function$;
-- public.rd_start_booking_locked_window(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_start_booking_locked_window(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor text := coalesce(nullif(auth.jwt()->>'sub', ''), case when auth.role() = 'service_role' then 'service_role' else '' end);
  v_mutation_id text := coalesce(nullif(trim(p_mutation_id), ''), 'mut_' || replace(gen_random_uuid()::text, '-', ''));
  v_existing jsonb;
  v_booking public.bookings%rowtype;
  v_station public.stations%rowtype;
  v_session_id text;
  v_now timestamptz := now();
  v_local_day date := (v_now at time zone 'Asia/Kolkata')::date;
  v_open timestamptz := (v_local_day::timestamp + time '10:00') at time zone 'Asia/Kolkata';
  v_close timestamptz := (v_local_day::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  v_duration integer;
  v_end timestamptz;
  v_result jsonb;
  v_token_number integer;
  v_token_display text;
  v_business_date date;
BEGIN
  IF not public.is_rd_firebase_staff() or v_actor = '' THEN
    RAISE EXCEPTION 'Authenticated RD Dashboard staff access is required.' USING errcode = '42501';
  END IF;

  SELECT result INTO v_existing
  FROM public.mutation_receipts
  WHERE mutation_id = v_mutation_id and actor_uid = v_actor;
  IF found THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_payload->>'bookingId' FOR UPDATE;
  IF not found THEN RAISE EXCEPTION 'Booking not found.'; END IF;
  IF v_booking.status not in ('SCHEDULED', 'READY') THEN RAISE EXCEPTION 'Cannot start booking with status %.', v_booking.status; END IF;

  IF v_now < v_open or v_now >= v_close THEN
    RAISE EXCEPTION 'Bookings can only start between 10:00 AM and 11:30 PM.';
  END IF;

  SELECT * INTO v_station FROM public.stations WHERE id = v_booking.station_id FOR UPDATE;
  IF exists (SELECT 1 FROM public.sessions WHERE station_id = v_station.id and status in ('active', 'paused')) THEN
    RAISE EXCEPTION 'Station % is currently occupied.', v_station.name;
  END IF;

  v_duration := coalesce(nullif(p_payload->>'adjustedDurationMinutes', '')::integer, v_booking.duration_minutes);
  IF v_duration < 60 or v_duration > 300 or mod(v_duration, 30) <> 0 THEN
    RAISE EXCEPTION 'Booking duration must be between 60 minutes and 5 hours in 30-minute increments.';
  END IF;

  -- Early vs Late start authoritative rules (Sections 8 & 28)
  IF v_now < v_booking.scheduled_start_time THEN
    -- Early start: actual start + full duration (preserves booked playtime)
    v_end := v_now + make_interval(mins => v_duration);
  ELSE
    -- On-time or Late start: scheduled end remains strictly authoritative
    v_end := v_booking.scheduled_end_time;
  END IF;

  IF v_end > v_close THEN
    RAISE EXCEPTION 'Booking end time extends past 11:30 PM closing boundary.';
  END IF;

  -- Inherit token from booking; if not set, generate via group token resolver
  v_token_number := v_booking.token_number;
  v_token_display := v_booking.token_display;
  v_business_date := coalesce(v_booking.business_date, v_local_day);
  IF v_token_number is null THEN
    SELECT token_num, token_disp INTO v_token_number, v_token_display
    FROM public.rd_get_or_create_group_token(v_booking.group_id, v_business_date);
    UPDATE public.bookings SET token_number = v_token_number, token_display = v_token_display, business_date = v_business_date WHERE id = v_booking.id;
  END IF;

  v_session_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
  INSERT INTO public.sessions (
    id, station_id, setup_type_id, setup_title, platform, tier, player_count, initial_player_count,
    mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
    customer_name, customer_phone, booking_id, group_id, start_method,
    token_number, token_display, business_date
  ) VALUES (
    v_session_id, v_booking.station_id, v_booking.setup_type_id, v_booking.setup_title, v_booking.platform, v_station.tier, v_booking.player_count, v_booking.player_count,
    'FIXED', v_duration, v_booking.scheduled_start_time, v_end, v_now, v_end,
    v_booking.customer_name, v_booking.customer_phone, v_booking.id, v_booking.group_id, 'MANUAL',
    v_token_number, v_token_display, v_business_date
  );

  UPDATE public.bookings
  SET status = 'ACTIVE', session_id = v_session_id, actual_start_time = v_now, start_method = 'MANUAL', version = version + 1
  WHERE id = v_booking.id;

  v_result := jsonb_build_object('ok', true, 'session', public.rd_session_json(v_session_id), 'booking', public.rd_booking_json(v_booking.id));
  PERFORM public.rd_record_mutation_result(v_mutation_id, 'BOOKING', v_booking.id, 'start_booking', p_payload, v_result, v_actor, p_client_timestamp);
  INSERT INTO public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  VALUES ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'BOOKING', v_booking.id, 'SESSION_STARTED', v_result, v_actor);

  RETURN v_result;
END;
$function$;
-- public.rd_transfer_session_group(p_payload jsonb, p_mutation_id text, p_client_timestamp timestamp with time zone) secdef=true config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.rd_transfer_session_group(p_payload jsonb DEFAULT '{}'::jsonb, p_mutation_id text DEFAULT NULL::text, p_client_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_now timestamptz := now();
  v_actor text := coalesce(
    nullif(trim(auth.jwt()->>'sub'), ''),
    case when auth.role() = 'service_role' then 'service_role' else '' end
  );
  v_sign_in_provider text := coalesce(auth.jwt()->'firebase'->>'sign_in_provider', '');
  v_mutation_id text := coalesce(
    nullif(trim(p_mutation_id), ''),
    'mut_' || replace(gen_random_uuid()::text, '-', '')
  );
  v_existing jsonb;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_session_id text;
  v_session public.sessions%rowtype;
  v_source_station public.stations%rowtype;
  v_dest_station public.stations%rowtype;
  v_dest_setup public.setup_types%rowtype;
  v_other_booking public.bookings%rowtype;
  v_conflict jsonb;
  v_expected_version bigint;
  v_destinations jsonb;
  v_dest_count integer;
  v_reason text;
  v_mark_oos boolean;
  v_override_conflict boolean;
  v_lock_station_ids text[];
  v_source_station_id text;
  v_lock_attempt integer := 0;

  v_source_player_count integer;
  v_source_slots text[] := array[]::text[];
  v_used_slots text[] := array[]::text[];
  v_remaining_slots text[] := array[]::text[];
  v_total_moving integer := 0;
  v_remaining_players integer := 0;

  -- Normalized validated destination entries (stored in jsonb array)
  v_resolved_dests jsonb := '[]'::jsonb;
  v_seen_station_ids text[] := array[]::text[];
  v_elem jsonb;
  v_dest_station_id text;
  v_dest_player_count integer;
  v_dest_slots text[];
  v_explicit_slots jsonb;
  v_slot_elem text;
  v_slot_idx integer;
  v_pool text[];
  v_pool_idx integer;

  v_session_close timestamptz;
  v_prev_segment_start timestamptz;
  v_prev_segment_pause integer;
  v_seg_effective_now timestamptz;
  v_segment_elapsed_sec integer;
  v_origin_id text;
  v_group_id text;
  v_scenario text;
  v_is_partial boolean;

  v_primary_dest jsonb;
  v_primary_dest_station public.stations%rowtype;
  v_primary_dest_setup public.setup_types%rowtype;
  v_primary_transfer_id text;
  v_child_id text;
  v_child_transfer_id text;
  v_created_ids text[] := array[]::text[];
  v_updated_ids text[] := array[]::text[];
  v_transfer_ids text[] := array[]::text[];
  v_ext record;
  v_pi record;
  v_updated_json jsonb := '[]'::jsonb;
  v_created_json jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  -- Auth check: block anon, anonymous Firebase auth, empty sub, and non-staff
  if auth.role() <> 'service_role' and (
    not public.is_rd_firebase_staff()
    or v_actor = ''
    or v_sign_in_provider = 'anonymous'
  ) then
    raise exception 'Authenticated RD Dashboard staff access is required.' using errcode = '42501';
  end if;

  if p_payload is not null and jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Mutation payload must be a JSON object.' using errcode = '22023';
  end if;

  -- Idempotency check
  select result into v_existing
  from public.mutation_receipts
  where mutation_id = v_mutation_id and actor_uid = v_actor;
  if found then
    return v_existing;
  end if;

  if exists (select 1 from public.mutation_receipts where mutation_id = v_mutation_id) then
    raise exception 'Mutation ID belongs to another user.' using errcode = '42501';
  end if;

  v_session_id := nullif(btrim(coalesce(v_payload->>'sessionId', '')), '');
  if v_session_id is null then
    raise exception 'sessionId is required.' using errcode = '22023';
  end if;

  v_destinations := v_payload->'destinations';
  if v_destinations is null or jsonb_typeof(v_destinations) <> 'array' or jsonb_array_length(v_destinations) < 1 then
    raise exception 'At least 1 destination setup is required.' using errcode = '22023';
  end if;
  v_dest_count := jsonb_array_length(v_destinations);

  v_reason := coalesce(nullif(btrim(v_payload->>'reason'), ''), 'Staff Adjustment');
  v_mark_oos := coalesce((v_payload->>'markSourceOutOfService')::boolean, false);
  v_override_conflict := coalesce((v_payload->>'overrideConflict')::boolean, false);

  -- Acquire sorted station locks + session lock cleanly (deadlock-free even if called directly)
  <<lock_loop>>
  loop
    v_lock_attempt := v_lock_attempt + 1;

    select station_id into v_source_station_id
    from public.sessions
    where id = v_session_id;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    with raw_ids as (
      select v_source_station_id as sid
      union all
      select nullif(btrim(coalesce(elem->>'stationId', '')), '') as sid
      from jsonb_array_elements(v_destinations) as elem
    )
    select array_agg(distinct sid order by sid asc)
    into v_lock_station_ids
    from raw_ids
    where sid is not null;

    if array_length(v_lock_station_ids, 1) is not null then
      perform 1
      from public.stations st
      where st.id = any(v_lock_station_ids)
      order by st.id asc
      for update;
    end if;

    select * into v_session
    from public.sessions
    where id = v_session_id
    for update;
    if not found then
      raise exception 'Session not found.' using errcode = 'P0002';
    end if;

    exit lock_loop when v_session.station_id = v_source_station_id or v_lock_attempt >= 2;
  end loop lock_loop;

  if v_session.status not in ('active', 'paused') then
    raise exception 'Cannot transfer session with status %.', v_session.status using errcode = '22023';
  end if;

  v_session_close := (((coalesce(v_session.actual_start_time, v_session.start_time) at time zone 'Asia/Kolkata')::date)::timestamp + time '23:30') at time zone 'Asia/Kolkata';
  if v_now >= v_session_close then
    raise exception 'Cannot transfer a session past the 11:30 PM closing boundary.' using errcode = '22023';
  end if;

  -- Optimistic concurrency lock
  if nullif(v_payload->>'expectedVersion', '') is not null then
    if (v_payload->>'expectedVersion') !~ '^[0-9]+$' then
      raise exception 'Invalid expectedVersion.' using errcode = '22023';
    end if;
    v_expected_version := (v_payload->>'expectedVersion')::bigint;
    if v_session.version <> v_expected_version then
      raise exception 'Session was updated by another operation. Refresh and retry.' using errcode = '40001';
    end if;
  end if;

  select * into v_source_station
  from public.stations
  where id = v_session.station_id;
  if not found then
    raise exception 'Source station not found.' using errcode = 'P0002';
  end if;

  -- Build authoritative source player slots list
  v_source_player_count := greatest(1, v_session.player_count);
  if v_session.assigned_player_slots is not null
     and jsonb_typeof(v_session.assigned_player_slots) = 'array'
     and jsonb_array_length(v_session.assigned_player_slots) = v_source_player_count then
    select array_agg(val)
    into v_source_slots
    from jsonb_array_elements_text(v_session.assigned_player_slots) as val;
  end if;
  if array_length(v_source_slots, 1) is distinct from v_source_player_count then
    v_source_slots := array[]::text[];
    for v_slot_idx in 1..v_source_player_count loop
      v_source_slots := array_append(v_source_slots, 'P' || v_slot_idx::text);
    end loop;
  end if;

  -- First pass: validate destinations, stations, occupancy, capacity, conflicts, and explicit slots
  for v_slot_idx in 0..(v_dest_count - 1) loop
    v_elem := v_destinations->v_slot_idx;
    if jsonb_typeof(v_elem) <> 'object' then
      raise exception 'Each destination entry must be an object.' using errcode = '22023';
    end if;

    v_dest_station_id := nullif(btrim(coalesce(v_elem->>'stationId', '')), '');
    if v_dest_station_id is null then
      raise exception 'Destination stationId is required.' using errcode = '22023';
    end if;
    if v_dest_station_id = v_session.station_id then
      raise exception 'Target setup cannot be the same as current setup.' using errcode = '22023';
    end if;
    if v_dest_station_id = any(v_seen_station_ids) then
      raise exception 'Duplicate destination station % is not allowed.', v_dest_station_id using errcode = '22023';
    end if;
    v_seen_station_ids := array_append(v_seen_station_ids, v_dest_station_id);

    if nullif(btrim(coalesce(v_elem->>'playerCount', '')), '') is null
       or (v_elem->>'playerCount') !~ '^[0-9]+$' then
      raise exception 'Destination playerCount must be a positive integer.' using errcode = '22023';
    end if;
    v_dest_player_count := (v_elem->>'playerCount')::integer;
    if v_dest_player_count < 1 then
      raise exception 'Destination playerCount must be at least 1.' using errcode = '22023';
    end if;

    select * into v_dest_station from public.stations where id = v_dest_station_id;
    if not found then
      raise exception 'Target station % not found.', v_dest_station_id using errcode = 'P0002';
    end if;
    if v_dest_station.status = 'maintenance' then
      raise exception 'Target station % is under maintenance.', v_dest_station.name using errcode = '22023';
    end if;
    if exists (
      select 1 from public.sessions s
      where s.station_id = v_dest_station.id
        and s.status in ('active', 'paused')
    ) then
      raise exception 'Target station % is already in an active session.', v_dest_station.name using errcode = '22023';
    end if;

    select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;
    if not found then
      raise exception 'Target setup type not found for %.', v_dest_station.name using errcode = 'P0002';
    end if;
    if not (v_dest_player_count = any(v_dest_setup.allowed_player_counts)) then
      raise exception 'Player count % exceeds target setup capacity for %.', v_dest_player_count, v_dest_station.name using errcode = '22023';
    end if;

    -- Upcoming booking conflict check
    if not v_override_conflict then
      if v_session.mode = 'FIXED' and v_session.current_end_time is not null and v_session.current_end_time > v_now then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time < v_session.current_end_time
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      elsif v_session.mode = 'OPEN_TIMER' then
        select * into v_other_booking
        from public.bookings
        where station_id = v_dest_station.id
          and status in ('SCHEDULED', 'READY')
          and id is distinct from v_session.booking_id
          and scheduled_start_time <= (v_now + interval '15 minutes')
          and scheduled_end_time > v_now
        order by scheduled_start_time asc
        limit 1;
      end if;

      if found then
        v_conflict := public.rd_conflict_json(
          v_dest_station.id,
          'TRANSFER_VS_BOOKING',
          jsonb_build_object(
            'id', v_session.id,
            'type', 'SESSION',
            'name', v_session.customer_name,
            'stationId', v_dest_station.id,
            'stationName', v_dest_station.name,
            'startTime', v_now,
            'endTime', v_session.current_end_time,
            'playerCount', v_dest_player_count,
            'status', v_session.status
          ),
          jsonb_build_object(
            'id', v_other_booking.id,
            'type', 'BOOKING',
            'name', v_other_booking.customer_name,
            'stationId', v_other_booking.station_id,
            'stationName', v_dest_station.name,
            'startTime', v_other_booking.scheduled_start_time,
            'endTime', v_other_booking.scheduled_end_time,
            'playerCount', v_other_booking.player_count,
            'status', v_other_booking.status
          ),
          case
            when v_session.current_end_time is not null
              then greatest(0, floor(extract(epoch from (v_session.current_end_time - v_other_booking.scheduled_start_time)) / 60)::integer)
            else 0
          end,
          format(
            'Target station %s has a reservation at %s.',
            v_dest_station.name,
            to_char(v_other_booking.scheduled_start_time at time zone 'Asia/Kolkata', 'HH12:MI AM')
          )
        );
        insert into public.sync_conflicts (entity_type, entity_id, conflict_type, local_payload, authoritative_payload)
        values ('SESSION', v_session.id, 'TRANSFER_VS_BOOKING', v_payload, public.rd_booking_json(v_other_booking.id));

        v_result := jsonb_build_object(
          'ok', false,
          'conflict', true,
          'message', format('Transfer overlaps an upcoming booking on %s.', v_dest_station.name),
          'conflictData', v_conflict
        );
        perform public.rd_record_mutation_result(v_mutation_id, 'SESSION', v_session.id, 'transfer_session_group', v_payload, v_result, v_actor, p_client_timestamp);
        insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
        values ('evt_' || replace(gen_random_uuid()::text, '-', ''), v_mutation_id, 'SESSION', v_session.id, 'CONFLICT_CREATED', v_result, v_actor);
        return v_result;
      end if;
    end if;

    v_total_moving := v_total_moving + v_dest_player_count;

    -- Validate explicit playerSlots if supplied
    v_explicit_slots := v_elem->'playerSlots';
    v_dest_slots := array[]::text[];
    if v_explicit_slots is not null and jsonb_typeof(v_explicit_slots) = 'array' and jsonb_array_length(v_explicit_slots) > 0 then
      if jsonb_array_length(v_explicit_slots) <> v_dest_player_count then
        raise exception 'Player slots count for % must match % player(s).', v_dest_station.name, v_dest_player_count using errcode = '22023';
      end if;
      for v_slot_elem in select jsonb_array_elements_text(v_explicit_slots) loop
        v_slot_elem := btrim(v_slot_elem);
        if not (v_slot_elem = any(v_source_slots)) then
          raise exception 'Player slot % does not belong to active source session.', v_slot_elem using errcode = '22023';
        end if;
        if v_slot_elem = any(v_used_slots) then
          raise exception 'Player slot % cannot be assigned to multiple setups.', v_slot_elem using errcode = '22023';
        end if;
        v_used_slots := array_append(v_used_slots, v_slot_elem);
        v_dest_slots := array_append(v_dest_slots, v_slot_elem);
      end loop;
    end if;

    v_resolved_dests := v_resolved_dests || jsonb_build_object(
      'stationId', v_dest_station.id,
      'playerCount', v_dest_player_count,
      'slots', to_jsonb(v_dest_slots)
    );
  end loop;

  if v_total_moving <= 0 or v_total_moving > v_source_player_count then
    raise exception 'Total transferred players (%) exceeds active source player count (%).', v_total_moving, v_source_player_count using errcode = '22023';
  end if;

  v_remaining_players := v_source_player_count - v_total_moving;
  v_is_partial := v_remaining_players > 0;

  if v_mark_oos and v_is_partial then
    raise exception 'Cannot mark % Out of Service while % player(s) remain active on it.', v_source_station.name, v_remaining_players using errcode = '22023';
  end if;

  -- Second pass: assign remaining unused slots deterministically to destinations without explicit slots
  select coalesce(array_agg(s), array[]::text[])
  into v_pool
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  v_pool_idx := 1;
  declare
    v_final_dests jsonb := '[]'::jsonb;
  begin
    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      if jsonb_array_length(v_elem->'slots') = 0 then
        v_dest_player_count := (v_elem->>'playerCount')::integer;
        v_dest_slots := array[]::text[];
        for i in 1..v_dest_player_count loop
          if v_pool_idx <= coalesce(array_length(v_pool, 1), 0) then
            v_dest_slots := array_append(v_dest_slots, v_pool[v_pool_idx]);
            v_used_slots := array_append(v_used_slots, v_pool[v_pool_idx]);
            v_pool_idx := v_pool_idx + 1;
          end if;
        end loop;
        v_elem := jsonb_set(v_elem, '{slots}', to_jsonb(v_dest_slots));
      end if;
      v_final_dests := v_final_dests || v_elem;
    end loop;
    v_resolved_dests := v_final_dests;
  end;

  select coalesce(array_agg(s), array[]::text[])
  into v_remaining_slots
  from unnest(v_source_slots) as s
  where not (s = any(v_used_slots));

  -- Segment elapsed timing on source setup before transfer
  v_prev_segment_start := coalesce(v_session.segment_start_time, v_session.actual_start_time, v_session.start_time);
  v_prev_segment_pause := greatest(0, coalesce(v_session.segment_pause_seconds, 0));
  v_seg_effective_now := case
    when v_session.is_paused and v_session.current_pause_start is not null
      then least(v_now, v_session.current_pause_start)
    else v_now
  end;
  v_segment_elapsed_sec := greatest(
    0,
    floor(extract(epoch from (greatest(v_prev_segment_start, v_seg_effective_now) - v_prev_segment_start)))::integer - v_prev_segment_pause
  );

  -- Lineage & group linking (create booking_groups record when splitting/partial transfer creates >1 setup)
  v_origin_id := coalesce(v_session.origin_session_id, v_session.id);
  v_group_id := v_session.group_id;
  if v_group_id is null and (v_dest_count > 1 or v_is_partial) then
    v_group_id := 'grp_' || replace(gen_random_uuid()::text, '-', '');
    insert into public.booking_groups (id, name, customer_name, customer_phone, token_number, token_display, business_date)
    values (
      v_group_id,
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      coalesce(nullif(btrim(v_session.customer_name), ''), 'Customer'),
      v_session.customer_phone,
      v_session.token_number,
      v_session.token_display,
      v_session.business_date
    )
    on conflict (id) do nothing;
  end if;

  if v_is_partial then
    v_scenario := 'PARTIAL_GROUP_TRANSFER';
  elsif v_dest_count = 1 then
    v_scenario := case when v_source_player_count = 1 then 'SOLO_TRANSFER' else 'COMPLETE_GROUP_TRANSFER' end;
  else
    select case when bool_and((d->>'playerCount')::integer = 1) then 'ONE_TO_MANY_SPLIT' else 'SUBGROUP_SPLIT' end
    into v_scenario
    from jsonb_array_elements(v_resolved_dests) as d;
  end if;

  -- Close previous open pricing segment on source session (or backfill initial closed segment)
  update public.session_pricing_segments
  set ended_at = v_now,
      elapsed_seconds = v_segment_elapsed_sec
  where session_id = v_session.id
    and ended_at is null;

  if not found then
    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, ended_at, elapsed_seconds, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_source_player_count,
      to_jsonb(v_source_slots),
      v_prev_segment_start,
      v_now,
      v_segment_elapsed_sec,
      v_now
    );
  end if;

  -- Execute Scenario Branch
  if v_is_partial then
    -- PARTIAL GROUP TRANSFER:
    --   - Source session stays on source station with reduced playerCount & remaining slots
    --   - Each destination spawns a child session inheriting continuous timer & pause state
    insert into public.session_player_changes (id, session_id, delta, new_player_count, changed_at)
    values (
      'spc_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_remaining_players - v_source_player_count,
      v_remaining_players,
      v_now
    );

    update public.sessions
    set player_count = v_remaining_players,
        assigned_player_slots = to_jsonb(v_remaining_slots),
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id,
      v_origin_id,
      v_source_station.id,
      v_source_station.name,
      v_session.setup_type_id,
      v_session.setup_title,
      v_remaining_players,
      to_jsonb(v_remaining_slots),
      v_now,
      v_now
    );

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    for v_slot_idx in 0..(v_dest_count - 1) loop
      v_elem := v_resolved_dests->v_slot_idx;
      v_dest_station_id := v_elem->>'stationId';
      v_dest_player_count := (v_elem->>'playerCount')::integer;

      select * into v_dest_station from public.stations where id = v_dest_station_id;
      select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

      v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
      v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

      insert into public.sessions (
        id, station_id, setup_type_id, setup_title, platform, tier,
        player_count, initial_player_count, assigned_player_slots,
        mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
        is_paused, current_pause_start, total_pause_seconds, status,
        customer_name, customer_phone, booking_id, group_id, start_method,
        token_number, token_display, business_date,
        origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
        created_at, updated_at
      ) values (
        v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
        v_dest_player_count, v_dest_player_count, v_elem->'slots',
        v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
        v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
        v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
        v_session.token_number, v_session.token_display, v_session.business_date,
        v_origin_id, v_session.id, v_now, 0,
        v_now, v_now
      );

      -- Clone extensions & pause intervals so child timer stays 100% consistent
      for v_ext in select * from public.session_extensions where session_id = v_session.id loop
        insert into public.session_extensions (id, session_id, added_minutes, created_at)
        values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
      end loop;
      for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
        insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
        values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
      end loop;

      insert into public.session_transfers (
        id, session_id, source_session_id, target_session_id,
        from_station_id, from_station_name, to_station_id, to_station_name,
        transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
        previous_version, new_version, actor_uid,
        reason, mark_source_out_of_service, transferred_at, created_at
      ) values (
        v_child_transfer_id, v_child_id, v_session.id, v_child_id,
        v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
        v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
        v_session.version, 1, v_actor,
        v_reason, false, v_now, v_now
      );

      insert into public.session_pricing_segments (
        id, session_id, origin_session_id, station_id, station_name,
        setup_type_id, setup_title, player_count, player_slots,
        started_at, transfer_id, created_at
      ) values (
        'seg_' || replace(gen_random_uuid()::text, '-', ''),
        v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
        v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
        v_now, v_child_transfer_id, v_now
      );

      update public.stations
      set status = 'active',
          updated_at = v_now
      where id = v_dest_station.id;

      v_created_ids := array_append(v_created_ids, v_child_id);
      v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
    end loop;

  else
    -- COMPLETE GROUP / SOLO / FULL SPLIT:
    --   - Destination #1 updates the existing session row in place (preserving food, drafts, booking FK)
    --   - Destinations #2..N spawn linked sibling child sessions
    v_primary_dest := v_resolved_dests->0;
    select * into v_primary_dest_station from public.stations where id = (v_primary_dest->>'stationId');
    select * into v_primary_dest_setup from public.setup_types where id = v_primary_dest_station.setup_type_id;

    v_primary_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

    insert into public.session_transfers (
      id, session_id, source_session_id, target_session_id,
      from_station_id, from_station_name, to_station_id, to_station_name,
      transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
      previous_version, new_version, actor_uid,
      reason, mark_source_out_of_service, transferred_at, created_at
    ) values (
      v_primary_transfer_id, v_session.id, v_session.id, v_session.id,
      v_source_station.id, v_source_station.name, v_primary_dest_station.id, v_primary_dest_station.name,
      (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots', v_segment_elapsed_sec,
      v_session.version, v_session.version + 1, v_actor,
      v_reason, v_mark_oos, v_now, v_now
    );
    v_transfer_ids := array_append(v_transfer_ids, v_primary_transfer_id);

    update public.sessions
    set station_id = v_primary_dest_station.id,
        setup_type_id = v_primary_dest_setup.id,
        setup_title = v_primary_dest_setup.title,
        platform = v_primary_dest_setup.platform,
        tier = v_primary_dest_station.tier,
        player_count = (v_primary_dest->>'playerCount')::integer,
        assigned_player_slots = v_primary_dest->'slots',
        group_id = coalesce(group_id, v_group_id),
        origin_session_id = v_origin_id,
        segment_start_time = v_now,
        segment_pause_seconds = 0,
        version = version + 1,
        updated_at = v_now
    where id = v_session.id;

    insert into public.session_pricing_segments (
      id, session_id, origin_session_id, station_id, station_name,
      setup_type_id, setup_title, player_count, player_slots,
      started_at, transfer_id, created_at
    ) values (
      'seg_' || replace(gen_random_uuid()::text, '-', ''),
      v_session.id, v_origin_id, v_primary_dest_station.id, v_primary_dest_station.name,
      v_primary_dest_setup.id, v_primary_dest_setup.title, (v_primary_dest->>'playerCount')::integer, v_primary_dest->'slots',
      v_now, v_primary_transfer_id, v_now
    );

    if v_session.booking_id is not null then
      update public.bookings
      set station_id = v_primary_dest_station.id,
          setup_type_id = v_primary_dest_setup.id,
          setup_title = v_primary_dest_setup.title,
          platform = v_primary_dest_setup.platform,
          version = version + 1,
          updated_at = v_now
      where id = v_session.booking_id;
    end if;

    update public.stations
    set status = case when v_mark_oos then 'maintenance' else 'available' end,
        updated_at = v_now
    where id = v_source_station.id;

    update public.stations
    set status = 'active',
        updated_at = v_now
    where id = v_primary_dest_station.id;

    v_updated_ids := array_append(v_updated_ids, v_session.id);

    -- Spawn sibling child sessions for destinations 2..N
    if v_dest_count > 1 then
      for v_slot_idx in 1..(v_dest_count - 1) loop
        v_elem := v_resolved_dests->v_slot_idx;
        v_dest_station_id := v_elem->>'stationId';
        v_dest_player_count := (v_elem->>'playerCount')::integer;

        select * into v_dest_station from public.stations where id = v_dest_station_id;
        select * into v_dest_setup from public.setup_types where id = v_dest_station.setup_type_id;

        v_child_id := 'ses_' || replace(gen_random_uuid()::text, '-', '');
        v_child_transfer_id := 'sxf_' || replace(gen_random_uuid()::text, '-', '');

        insert into public.sessions (
          id, station_id, setup_type_id, setup_title, platform, tier,
          player_count, initial_player_count, assigned_player_slots,
          mode, planned_duration_minutes, start_time, end_time, actual_start_time, current_end_time,
          is_paused, current_pause_start, total_pause_seconds, status,
          customer_name, customer_phone, booking_id, group_id, start_method,
          token_number, token_display, business_date,
          origin_session_id, parent_session_id, segment_start_time, segment_pause_seconds,
          created_at, updated_at
        ) values (
          v_child_id, v_dest_station.id, v_dest_setup.id, v_dest_setup.title, v_dest_setup.platform, v_dest_station.tier,
          v_dest_player_count, v_dest_player_count, v_elem->'slots',
          v_session.mode, v_session.planned_duration_minutes, v_session.start_time, v_session.end_time, v_session.actual_start_time, v_session.current_end_time,
          v_session.is_paused, v_session.current_pause_start, v_session.total_pause_seconds, v_session.status,
          v_session.customer_name, v_session.customer_phone, null, v_group_id, v_session.start_method,
          v_session.token_number, v_session.token_display, v_session.business_date,
          v_origin_id, v_session.id, v_now, 0,
          v_now, v_now
        );

        for v_ext in select * from public.session_extensions where session_id = v_session.id loop
          insert into public.session_extensions (id, session_id, added_minutes, created_at)
          values ('ext_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_ext.added_minutes, v_ext.created_at);
        end loop;
        for v_pi in select * from public.session_pause_intervals where session_id = v_session.id loop
          insert into public.session_pause_intervals (id, session_id, paused_at, resumed_at, duration_seconds, created_at)
          values ('psi_' || replace(gen_random_uuid()::text, '-', ''), v_child_id, v_pi.paused_at, v_pi.resumed_at, v_pi.duration_seconds, v_pi.created_at);
        end loop;

        insert into public.session_transfers (
          id, session_id, source_session_id, target_session_id,
          from_station_id, from_station_name, to_station_id, to_station_name,
          transferred_player_count, transferred_player_slots, segment_elapsed_seconds,
          previous_version, new_version, actor_uid,
          reason, mark_source_out_of_service, transferred_at, created_at
        ) values (
          v_child_transfer_id, v_child_id, v_session.id, v_child_id,
          v_source_station.id, v_source_station.name, v_dest_station.id, v_dest_station.name,
          v_dest_player_count, v_elem->'slots', v_segment_elapsed_sec,
          v_session.version, 1, v_actor,
          v_reason, false, v_now, v_now
        );

        insert into public.session_pricing_segments (
          id, session_id, origin_session_id, station_id, station_name,
          setup_type_id, setup_title, player_count, player_slots,
          started_at, transfer_id, created_at
        ) values (
          'seg_' || replace(gen_random_uuid()::text, '-', ''),
          v_child_id, v_origin_id, v_dest_station.id, v_dest_station.name,
          v_dest_setup.id, v_dest_setup.title, v_dest_player_count, v_elem->'slots',
          v_now, v_child_transfer_id, v_now
        );

        update public.stations
        set status = 'active',
            updated_at = v_now
        where id = v_dest_station.id;

        v_created_ids := array_append(v_created_ids, v_child_id);
        v_transfer_ids := array_append(v_transfer_ids, v_child_transfer_id);
      end loop;
    end if;
  end if;

  -- Build authoritative JSON payload
  select coalesce(jsonb_agg(public.rd_session_json(uid)), '[]'::jsonb)
  into v_updated_json
  from unnest(v_updated_ids) as uid;

  select coalesce(jsonb_agg(public.rd_session_json(cid)), '[]'::jsonb)
  into v_created_json
  from unnest(v_created_ids) as cid;

  v_result := jsonb_build_object(
    'ok', true,
    'scenario', v_scenario,
    'session', public.rd_session_json(v_session.id),
    'updatedSessions', v_updated_json,
    'createdSessions', v_created_json,
    'transferIds', to_jsonb(v_transfer_ids)
  );

  perform public.rd_record_mutation_result(
    v_mutation_id,
    'SESSION',
    v_session.id,
    'transfer_session_group',
    v_payload,
    v_result,
    v_actor,
    p_client_timestamp
  );

  insert into public.operational_events (id, mutation_id, entity_type, entity_id, event_type, payload, actor_uid)
  values (
    'evt_' || replace(gen_random_uuid()::text, '-', ''),
    v_mutation_id,
    'SESSION',
    v_session.id,
    'SESSION_TRANSFERRED',
    v_result,
    v_actor
  );

  return v_result;
end;
$function$;
-- public.rd_validate_booking_food_items(p_items jsonb)
CREATE OR REPLACE FUNCTION public.rd_validate_booking_food_items(p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$;
-- public.rd_wallet_guard_member_id()
CREATE OR REPLACE FUNCTION public.rd_wallet_guard_member_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if tg_op = 'UPDATE' and new.member_id is distinct from old.member_id then
    raise exception 'Member ID is immutable.' using errcode = '42501';
  end if;
  return new;
end;
$function$;
-- public.rd_wallet_member_json(p_member_uuid uuid) secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_wallet_member_json(p_member_uuid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object(
    'memberUuid', m.id,
    'memberId', m.member_id,
    'fullName', m.full_name,
    'gamerTag', m.gamer_tag,
    'mobileNumber', m.mobile_number,
    'email', m.email,
    'avatarSource', m.avatar_source,
    'avatarPath', m.avatar_storage_path,
    'avatarLibraryKey', m.avatar_library_key,
    'cardTheme', m.card_theme,
    'membershipStartAt', m.membership_start_at,
    'membershipDurationMonths', m.membership_duration_months,
    'expiresAt', m.expires_at,
    'reactivationDeadlineAt',
      ((m.expires_at at time zone 'Asia/Kolkata' + interval '2 months') at time zone 'Asia/Kolkata'),
    'membershipStatus',
      case
        when m.membership_status = 'BLOCKED' then 'BLOCKED'
        when m.membership_status = 'ARCHIVED' then 'ARCHIVED'
        when now() > ((m.expires_at at time zone 'Asia/Kolkata' + interval '2 months') at time zone 'Asia/Kolkata') then 'ARCHIVED'
        when m.expires_at <= now() then 'EXPIRED'
        when m.expires_at <= now() + interval '7 days' then 'EXPIRING_SOON'
        else 'ACTIVE'
      end,
    'walletBalanceInr', coalesce(w.balance_inr, 0),
    'walletStatus', coalesce(w.wallet_status, 'CLOSED'),
    'createdAt', m.created_at,
    'updatedAt', m.updated_at
  )
  from public.wallet_members m
  left join public.member_wallets w on w.member_uuid = m.id
  where m.id = p_member_uuid;
$function$;
-- public.rd_wallet_record_topup(p_member_uuid uuid, p_amount_inr bigint, p_payment_method text, p_payment_reference text, p_idempotency_key text, p_notes text) secdef=true config=["search_path=pg_catalog, public"]
CREATE OR REPLACE FUNCTION public.rd_wallet_record_topup(p_member_uuid uuid, p_amount_inr bigint, p_payment_method text, p_payment_reference text, p_idempotency_key text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor text := public.rd_pos_require_staff();
  v_method text := upper(btrim(coalesce(p_payment_method,'')));
  v_reference text := nullif(btrim(coalesce(p_payment_reference,'')),'');
  v_key text := nullif(btrim(coalesce(p_idempotency_key,'')),'');
  v_notes text := nullif(btrim(coalesce(p_notes,'')),'');
  v_member public.wallet_members%rowtype;
  v_wallet public.member_wallets%rowtype;
  v_existing public.wallet_transactions%rowtype;
  v_current_balance bigint;
  v_next_balance bigint;
  v_transaction public.wallet_transactions%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if p_member_uuid is null then
    raise exception 'Select a membership card before adding money.' using errcode = '22023';
  end if;
  if p_amount_inr is null or p_amount_inr <= 0 then
    raise exception 'Top-up amount must be greater than zero.' using errcode = '22023';
  end if;
  if p_amount_inr > 1000000 then
    raise exception 'Top-up amount exceeds the permitted single-transaction limit.' using errcode = '22023';
  end if;
  if v_method not in ('CASH','UPI') then
    raise exception 'Top-up method must be CASH or UPI.' using errcode = '22023';
  end if;
  -- UPI reference is optional. The method and confirmed received amount are recorded even
  -- when the counter does not capture a bank/UPI reference in the staff workflow.
  if v_key is null or char_length(v_key) > 160 then
    raise exception 'A valid top-up idempotency key is required.' using errcode = '22023';
  end if;
  if v_reference is not null and char_length(v_reference) > 160 then
    raise exception 'Payment reference is too long.' using errcode = '22023';
  end if;
  if v_notes is not null and char_length(v_notes) > 500 then
    raise exception 'Top-up notes are too long.' using errcode = '22023';
  end if;

  select * into v_member
  from public.wallet_members
  where id = p_member_uuid
  for update;

  if not found then
    raise exception 'Membership card was not found.' using errcode = 'P0002';
  end if;
  if v_member.membership_status <> 'ACTIVE' or v_member.expires_at <= v_now then
    raise exception 'This membership is not active. Wallet top-up is not permitted.' using errcode = '42501';
  end if;

  select * into v_wallet
  from public.member_wallets
  where member_uuid = p_member_uuid
  for update;

  if not found then
    raise exception 'Wallet account was not found for this membership card.' using errcode = 'P0002';
  end if;
  if v_wallet.wallet_status <> 'ACTIVE' then
    raise exception 'This wallet is not active.' using errcode = '42501';
  end if;

  select * into v_existing
  from public.wallet_transactions
  where idempotency_key = v_key;

  if found then
    if v_existing.member_uuid <> p_member_uuid
      or v_existing.transaction_type <> 'TOP_UP'
      or v_existing.amount_inr <> p_amount_inr
      or v_existing.payment_method <> v_method
      or coalesce(v_existing.payment_reference,'') <> coalesce(v_reference,'') then
      raise exception 'Top-up idempotency key was reused with different payment details.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'ok',true,
      'replayed',true,
      'transactionId',v_existing.id,
      'memberUuid',v_existing.member_uuid,
      'amountInr',v_existing.amount_inr,
      'balanceInr',v_existing.resulting_balance_inr,
      'paymentMethod',v_existing.payment_method,
      'paymentReference',v_existing.payment_reference,
      'createdAt',v_existing.created_at
    );
  end if;

  if v_method = 'UPI' and v_reference is not null and exists (
    select 1 from public.wallet_transactions
    where payment_method = 'UPI'
      and source_type = 'MANUAL_TOP_UP'
      and payment_reference = v_reference
  ) then
    raise exception 'This UPI reference has already been used for a wallet top-up.' using errcode = '23505';
  end if;

  v_current_balance := v_wallet.balance_inr;
  v_next_balance := v_current_balance + p_amount_inr;

  if v_next_balance < v_current_balance then
    raise exception 'Wallet balance overflow.' using errcode = '22003';
  end if;

  update public.member_wallets
  set balance_inr = v_next_balance,
      updated_by = v_actor,
      updated_at = v_now
  where id = v_wallet.id;

  insert into public.wallet_transactions (
    wallet_id, member_uuid, transaction_type, direction,
    amount_inr, previous_balance_inr, resulting_balance_inr,
    source_type, source_id, payment_method, payment_reference,
    idempotency_key, actor_uid, notes, created_at
  ) values (
    v_wallet.id, p_member_uuid, 'TOP_UP', 'CREDIT',
    p_amount_inr, v_current_balance, v_next_balance,
    'MANUAL_TOP_UP', v_reference, v_method, v_reference,
    v_key, v_actor, v_notes, v_now
  )
  returning * into v_transaction;

  insert into public.wallet_member_audit (
    member_uuid, event_type, actor_uid, before_state, after_state, reason, created_at
  ) values (
    p_member_uuid, 'WALLET_TOP_UP', v_actor,
    jsonb_build_object('balanceInr',v_current_balance),
    jsonb_build_object(
      'balanceInr',v_next_balance,
      'transactionId',v_transaction.id,
      'amountInr',p_amount_inr,
      'paymentMethod',v_method,
      'paymentReference',v_reference
    ),
    coalesce(v_notes,'Staff-confirmed payment received'),
    v_now
  );

  return jsonb_build_object(
    'ok',true,
    'replayed',false,
    'transactionId',v_transaction.id,
    'memberUuid',p_member_uuid,
    'amountInr',p_amount_inr,
    'previousBalanceInr',v_current_balance,
    'balanceInr',v_next_balance,
    'paymentMethod',v_method,
    'paymentReference',v_reference,
    'createdAt',v_now
  );
end;
$function$;
-- public.rd_wallet_reject_ledger_mutation()
CREATE OR REPLACE FUNCTION public.rd_wallet_reject_ledger_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  raise exception 'Wallet ledger and member audit records are append-only. Insert a reversal or correction event instead.'
    using errcode = '42501';
end;
$function$;
-- public.refresh_station_status(p_station_id text) secdef=false config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.refresh_station_status(p_station_id text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  update public.stations
  set status = case
    when status = 'maintenance' then 'maintenance'
    when exists (
      select 1 from public.sessions
      where station_id = p_station_id and status in ('active', 'paused')
    ) then 'active'
    else 'available'
  end,
  updated_at = now()
  where id = p_station_id;
$function$;
-- public.sessions_refresh_station_status() secdef=false config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.sessions_refresh_station_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  perform public.refresh_station_status(coalesce(new.station_id, old.station_id));
  if tg_op = 'UPDATE' and new.station_id is distinct from old.station_id then
    perform public.refresh_station_status(old.station_id);
  end if;
  return coalesce(new, old);
end;
$function$;
-- public.set_updated_at() secdef=false config=["search_path=public"]
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  -- Normal application updates leave updated_at unchanged and receive the
  -- authoritative database timestamp. The migration utility explicitly
  -- supplies historical timestamps, which must be retained intact.
  if new.updated_at is not distinct from old.updated_at then
    new.updated_at := now();
  end if;
  return new;
end;
$function$;
-- rd_internal.current_firebase_account_role() secdef=true config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION rd_internal.current_firebase_account_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select account.account_role
  from rd_internal.firebase_staff_allowlist as account
  where account.firebase_uid = auth.jwt()->>'sub'
    and account.active is true
    and auth.jwt()->>'role' = 'authenticated'
    and auth.jwt()->>'iss' = 'https://securetoken.google.com/rd-time-management-web'
    and auth.jwt()->>'aud' = 'rd-time-management-web'
  limit 1;
$function$;
-- rd_internal.guard_food_menu_admin_write() secdef=false config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION rd_internal.guard_food_menu_admin_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF coalesce(auth.jwt()->>'role', '') = 'service_role' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF NOT rd_internal.is_rd_firebase_admin() THEN
    RAISE EXCEPTION 'Only an RD Dashboard administrator can change food-menu configuration.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;
-- rd_internal.is_rd_firebase_admin() secdef=true config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION rd_internal.is_rd_firebase_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when coalesce(auth.jwt()->>'role', '') = 'service_role' then true
    when coalesce(auth.jwt()->>'role', '') <> 'authenticated' then false
    when auth.jwt()->>'iss' <> 'https://securetoken.google.com/rd-time-management-web' then false
    when auth.jwt()->>'aud' <> 'rd-time-management-web' then false
    when nullif(auth.jwt()->>'sub', '') is null then false
    else exists (
      select 1
      from rd_internal.firebase_staff_allowlist as account
      where account.firebase_uid = auth.jwt()->>'sub'
        and account.active is true
        and account.account_role = 'admin'
    )
  end;
$function$;
-- rd_internal.is_rd_firebase_staff() secdef=true config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION rd_internal.is_rd_firebase_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when coalesce(auth.jwt()->>'role', '') = 'service_role' then true
    when coalesce(auth.jwt()->>'role', '') <> 'authenticated' then false
    when auth.jwt()->>'iss' <> 'https://securetoken.google.com/rd-time-management-web' then false
    when auth.jwt()->>'aud' <> 'rd-time-management-web' then false
    when nullif(auth.jwt()->>'sub', '') is null then false
    else exists (
      select 1
      from rd_internal.firebase_staff_allowlist as staff
      where staff.firebase_uid = auth.jwt()->>'sub'
        and staff.active is true
    )
  end;
$function$;
-- rd_internal.require_rd_admin() secdef=false config=["search_path=\"\""]
CREATE OR REPLACE FUNCTION rd_internal.require_rd_admin()
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_uid text;
BEGIN
  IF NOT rd_internal.is_rd_firebase_admin() THEN
    RAISE EXCEPTION 'RD Dashboard administrator access is required.'
      USING ERRCODE = '42501';
  END IF;

  v_uid := nullif(btrim(auth.jwt()->>'sub'), '');
  IF coalesce(auth.jwt()->>'role', '') = 'service_role' THEN
    RETURN coalesce(v_uid, 'service_role');
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'A verified RD Dashboard administrator UID is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_uid;
END;
$function$;
SET LOCAL check_function_bodies = on;

-- Triggers
CREATE TRIGGER sessions_update_station_status AFTER INSERT OR DELETE OR UPDATE ON public.sessions FOR EACH ROW EXECUTE FUNCTION sessions_refresh_station_status();
CREATE TRIGGER setup_types_set_updated_at BEFORE UPDATE ON public.setup_types FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER stations_set_updated_at BEFORE UPDATE ON public.stations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER booking_groups_set_updated_at BEFORE UPDATE ON public.booking_groups FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER bookings_set_updated_at BEFORE UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER sessions_set_updated_at BEFORE UPDATE ON public.sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER backup_events_set_updated_at BEFORE UPDATE ON public.backup_events FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER operational_events_queue_backup AFTER INSERT ON public.operational_events FOR EACH ROW EXECUTE FUNCTION rd_queue_backup_event();
CREATE TRIGGER backup_sync_state_set_updated_at BEFORE UPDATE ON public.backup_sync_state FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER pos_pricing_rules_validate_capacity BEFORE INSERT OR UPDATE ON public.pos_pricing_rules FOR EACH ROW EXECUTE FUNCTION rd_pos_validate_pricing_rule();
CREATE TRIGGER pos_setups_set_updated_at BEFORE UPDATE ON public.pos_setups FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER pos_pricing_rules_set_updated_at BEFORE UPDATE ON public.pos_pricing_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER pos_bills_set_updated_at BEFORE UPDATE ON public.pos_bills FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER pos_bills_guard BEFORE DELETE OR UPDATE ON public.pos_bills FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_bill_mutation();
CREATE TRIGGER pos_bill_items_guard BEFORE DELETE OR UPDATE ON public.pos_bill_items FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_bill_item_mutation();
CREATE TRIGGER pos_bill_payments_immutable BEFORE DELETE OR UPDATE ON public.pos_bill_payments FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_payment_mutation();
CREATE TRIGGER pos_bill_correction_audit_immutable BEFORE DELETE OR UPDATE ON public.pos_bill_correction_audit FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_correction_audit_mutation();
CREATE TRIGGER pos_bill_deletion_audit_immutable BEFORE DELETE OR UPDATE ON public.pos_bill_deletion_audit FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_deletion_audit_mutation();
CREATE TRIGGER pos_food_items_set_updated_at BEFORE UPDATE ON public.pos_food_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER pos_bill_food_items_guard BEFORE DELETE OR UPDATE ON public.pos_bill_food_items FOR EACH ROW EXECUTE FUNCTION rd_pos_guard_bill_food_item_mutation();
CREATE TRIGGER session_food_orders_set_updated_at BEFORE UPDATE ON public.session_food_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER session_bill_print_jobs_set_updated_at BEFORE UPDATE ON public.session_bill_print_jobs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER session_bills_immutable_guard BEFORE DELETE OR UPDATE ON public.session_bills FOR EACH ROW EXECUTE FUNCTION rd_guard_session_bill_mutation();
CREATE TRIGGER session_bill_items_immutable_guard BEFORE DELETE OR UPDATE ON public.session_bill_items FOR EACH ROW EXECUTE FUNCTION rd_guard_session_bill_item_mutation();
CREATE TRIGGER trg_guard_unbilled_food_session_close BEFORE UPDATE OF status ON public.sessions FOR EACH ROW EXECUTE FUNCTION rd_guard_unbilled_food_session_close();
CREATE TRIGGER pos_food_categories_set_updated_at BEFORE UPDATE ON public.pos_food_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER session_billing_drafts_set_updated_at BEFORE UPDATE ON public.session_billing_drafts FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER wallet_members_member_id_immutable BEFORE UPDATE ON public.wallet_members FOR EACH ROW EXECUTE FUNCTION rd_wallet_guard_member_id();
CREATE TRIGGER wallet_members_set_updated_at BEFORE UPDATE ON public.wallet_members FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER member_wallets_set_updated_at BEFORE UPDATE ON public.member_wallets FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER wallet_transactions_append_only BEFORE DELETE OR UPDATE ON public.wallet_transactions FOR EACH ROW EXECUTE FUNCTION rd_wallet_reject_ledger_mutation();
CREATE TRIGGER wallet_member_audit_append_only BEFORE DELETE OR UPDATE ON public.wallet_member_audit FOR EACH ROW EXECUTE FUNCTION rd_wallet_reject_ledger_mutation();
CREATE TRIGGER rd_food_menu_admin_write_guard BEFORE INSERT OR DELETE OR UPDATE ON public.pos_food_categories FOR EACH ROW EXECUTE FUNCTION rd_internal.guard_food_menu_admin_write();
CREATE TRIGGER rd_food_menu_admin_write_guard BEFORE INSERT OR DELETE OR UPDATE ON public.pos_food_items FOR EACH ROW EXECUTE FUNCTION rd_internal.guard_food_menu_admin_write();
CREATE TRIGGER rd_internal_manager_authorizations_set_updated_at BEFORE UPDATE ON rd_internal.manager_authorizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER sessions_track_segment_pause BEFORE UPDATE ON public.sessions FOR EACH ROW EXECUTE FUNCTION rd_sessions_track_segment_pause();

-- Realtime tables
ALTER PUBLICATION supabase_realtime ADD TABLE public.bookings;
ALTER PUBLICATION supabase_realtime ADD TABLE public.display_profiles;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_bill_correction_audit;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_bill_food_items;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_bill_items;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_bill_payments;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_bills;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_food_categories;
ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_food_items;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_bill_items;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_bill_print_jobs;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_billing_drafts;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_bills;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_extensions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_food_orders;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_pause_intervals;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_pending_food_bills;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_player_changes;
ALTER PUBLICATION supabase_realtime ADD TABLE public.session_transfers;
ALTER PUBLICATION supabase_realtime ADD TABLE public.sessions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.sync_conflicts;

-- RLS + FORCE RLS + Grants
REVOKE ALL ON TABLE public.backup_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.backup_events TO service_role;
REVOKE ALL ON TABLE public.backup_sync_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.backup_sync_state TO service_role;
REVOKE ALL ON TABLE public.booking_groups FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.booking_groups TO service_role;
REVOKE ALL ON TABLE public.bookings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.bookings TO service_role;
REVOKE ALL ON TABLE public.daily_token_sequences FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.daily_token_sequences TO service_role;
REVOKE ALL ON TABLE public.display_profiles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.display_profiles TO service_role;
REVOKE ALL ON TABLE public.member_wallets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.member_wallets TO service_role;
REVOKE ALL ON TABLE public.mutation_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.mutation_receipts TO service_role;
REVOKE ALL ON TABLE public.operational_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.operational_events TO service_role;
REVOKE ALL ON TABLE public.pos_bill_correction_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bill_correction_audit TO service_role;
REVOKE ALL ON TABLE public.pos_bill_deletion_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bill_deletion_audit TO service_role;
REVOKE ALL ON TABLE public.pos_bill_food_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bill_food_items TO service_role;
REVOKE ALL ON TABLE public.pos_bill_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bill_items TO service_role;
REVOKE ALL ON TABLE public.pos_bill_payments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bill_payments TO service_role;
REVOKE ALL ON TABLE public.pos_bills FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_bills TO service_role;
REVOKE ALL ON TABLE public.pos_food_categories FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_food_categories TO service_role;
REVOKE ALL ON TABLE public.pos_food_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_food_items TO service_role;
REVOKE ALL ON TABLE public.pos_mutation_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_mutation_receipts TO service_role;
REVOKE ALL ON TABLE public.pos_pricing_rules FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_pricing_rules TO service_role;
REVOKE ALL ON TABLE public.pos_setups FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pos_setups TO service_role;
REVOKE ALL ON TABLE public.rd_food_menu_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rd_food_menu_audit TO service_role;
REVOKE ALL ON TABLE public.session_bill_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_bill_items TO service_role;
REVOKE ALL ON TABLE public.session_bill_print_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_bill_print_jobs TO service_role;
REVOKE ALL ON TABLE public.session_billing_drafts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_billing_drafts TO service_role;
REVOKE ALL ON TABLE public.session_bills FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_bills TO service_role;
REVOKE ALL ON TABLE public.session_extensions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_extensions TO service_role;
REVOKE ALL ON TABLE public.session_food_order_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_food_order_events TO service_role;
REVOKE ALL ON TABLE public.session_food_orders FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_food_orders TO service_role;
REVOKE ALL ON TABLE public.session_pause_intervals FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_pause_intervals TO service_role;
REVOKE ALL ON TABLE public.session_pending_food_bills FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_pending_food_bills TO service_role;
REVOKE ALL ON TABLE public.session_player_changes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_player_changes TO service_role;
REVOKE ALL ON TABLE public.session_pricing_segments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_pricing_segments TO service_role;
REVOKE ALL ON TABLE public.session_transfers FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.session_transfers TO service_role;
REVOKE ALL ON TABLE public.sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.sessions TO service_role;
REVOKE ALL ON TABLE public.setup_types FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.setup_types TO service_role;
REVOKE ALL ON TABLE public.stations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.stations TO service_role;
REVOKE ALL ON TABLE public.sync_conflicts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.sync_conflicts TO service_role;
REVOKE ALL ON TABLE public.wallet_member_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.wallet_member_audit TO service_role;
REVOKE ALL ON TABLE public.wallet_members FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.wallet_members TO service_role;
REVOKE ALL ON TABLE public.wallet_transactions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.wallet_transactions TO service_role;
REVOKE ALL ON TABLE rd_internal.firebase_staff_allowlist FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE rd_internal.firebase_staff_allowlist TO service_role;
REVOKE ALL ON TABLE rd_internal.manager_authorization_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE rd_internal.manager_authorization_audit TO service_role;
REVOKE ALL ON TABLE rd_internal.manager_authorizations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE rd_internal.manager_authorizations TO service_role;
GRANT SELECT ON TABLE public.booking_groups TO authenticated;
GRANT SELECT ON TABLE public.bookings TO authenticated;
GRANT SELECT ON TABLE public.daily_token_sequences TO authenticated;
GRANT SELECT ON TABLE public.display_profiles TO authenticated;
GRANT SELECT ON TABLE public.pos_bill_correction_audit TO authenticated;
GRANT SELECT ON TABLE public.pos_bill_deletion_audit TO authenticated;
GRANT SELECT ON TABLE public.pos_bill_food_items TO authenticated;
GRANT SELECT ON TABLE public.pos_bill_items TO authenticated;
GRANT SELECT ON TABLE public.pos_bill_payments TO authenticated;
GRANT SELECT ON TABLE public.pos_bills TO authenticated;
GRANT SELECT ON TABLE public.pos_food_categories TO authenticated;
GRANT SELECT ON TABLE public.pos_food_items TO authenticated;
GRANT SELECT ON TABLE public.pos_pricing_rules TO authenticated;
GRANT SELECT ON TABLE public.pos_setups TO authenticated;
GRANT SELECT ON TABLE public.session_bill_items TO authenticated;
GRANT SELECT ON TABLE public.session_bill_print_jobs TO authenticated;
GRANT SELECT ON TABLE public.session_billing_drafts TO authenticated;
GRANT SELECT ON TABLE public.session_bills TO authenticated;
GRANT SELECT ON TABLE public.session_extensions TO authenticated;
GRANT SELECT ON TABLE public.session_food_order_events TO authenticated;
GRANT SELECT ON TABLE public.session_food_orders TO authenticated;
GRANT SELECT ON TABLE public.session_pause_intervals TO authenticated;
GRANT SELECT ON TABLE public.session_pending_food_bills TO authenticated;
GRANT SELECT ON TABLE public.session_player_changes TO authenticated;
GRANT SELECT ON TABLE public.session_pricing_segments TO authenticated;
GRANT SELECT ON TABLE public.session_transfers TO authenticated;
GRANT SELECT ON TABLE public.sessions TO authenticated;
GRANT SELECT ON TABLE public.setup_types TO authenticated;
GRANT SELECT ON TABLE public.stations TO authenticated;
GRANT SELECT ON TABLE public.sync_conflicts TO authenticated;
ALTER TABLE public.member_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_wallets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_members FORCE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_member_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_member_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE rd_internal.manager_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE rd_internal.manager_authorizations FORCE ROW LEVEL SECURITY;
ALTER TABLE rd_internal.manager_authorization_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE rd_internal.manager_authorization_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE rd_internal.firebase_staff_allowlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rd_internal.firebase_staff_allowlist FROM service_role;
ALTER TABLE public.backup_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_token_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.display_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mutation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_correction_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_deletion_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_food_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bill_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_food_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_food_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_mutation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_pricing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_setups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rd_food_menu_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_bill_print_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_billing_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_food_order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_food_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_pause_intervals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_pending_food_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_player_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_pricing_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.setup_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_conflicts ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "rd_internal_manager_auth_deny_all" ON rd_internal.manager_authorizations FOR ALL TO public USING (false) WITH CHECK (false);
CREATE POLICY "rd_internal_manager_audit_deny_all" ON rd_internal.manager_authorization_audit FOR ALL TO public USING (false) WITH CHECK (false);
CREATE POLICY "Staff can read session pricing segments" ON public.session_pricing_segments FOR SELECT TO authenticated USING (is_rd_firebase_staff());
CREATE POLICY "rd_firebase_staff_read_only" ON public.setup_types FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.stations FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.booking_groups FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.bookings FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.sessions FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.session_extensions FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.session_pause_intervals FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.session_player_changes FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.display_profiles FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_only" ON public.sync_conflicts FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "Staff can read session transfers" ON public.session_transfers FOR SELECT TO authenticated USING (is_rd_firebase_staff());
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_setups FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_pricing_rules FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_bills FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_bill_items FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_bill_correction_audit FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_bill_payments FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_pos_firebase_staff_read" ON public.pos_bill_deletion_audit FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_firebase_staff_read_daily_token_sequences" ON public.daily_token_sequences FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "pos_food_items_staff_select" ON public.pos_food_items FOR SELECT TO authenticated USING (is_rd_firebase_staff());
CREATE POLICY "pos_bill_food_items_staff_select" ON public.pos_bill_food_items FOR SELECT TO authenticated USING (is_rd_firebase_staff());
CREATE POLICY "rd_session_billing_staff_select" ON public.session_food_orders FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_session_billing_staff_select" ON public.session_food_order_events FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_session_billing_staff_select" ON public.session_bills FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_session_billing_staff_select" ON public.session_bill_items FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_session_billing_staff_select" ON public.session_bill_print_jobs FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_session_billing_staff_select" ON public.session_pending_food_bills FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "pos_food_categories_staff_select" ON public.pos_food_categories FOR SELECT TO authenticated USING (is_rd_firebase_staff());
CREATE POLICY "rd_session_billing_staff_select" ON public.session_billing_drafts FOR SELECT TO authenticated USING ((( SELECT is_rd_firebase_staff() AS is_rd_firebase_staff) IS TRUE));
CREATE POLICY "rd_wallet_avatar_staff_read" ON storage.objects FOR SELECT TO authenticated USING (((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff()));
CREATE POLICY "rd_wallet_avatar_staff_insert" ON storage.objects FOR INSERT TO authenticated WITH CHECK (((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff()));
CREATE POLICY "rd_wallet_avatar_staff_update" ON storage.objects FOR UPDATE TO authenticated USING (((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff())) WITH CHECK (((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff()));
CREATE POLICY "rd_wallet_avatar_staff_delete" ON storage.objects FOR DELETE TO authenticated USING (((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff()));

-- Pre-fix insecure grants on gaming pricing RPCs matching live production before our fix
GRANT EXECUTE ON FUNCTION public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rd_pos_delete_pricing_tier(text, text, integer) TO PUBLIC, anon, authenticated, service_role;
COMMIT;
