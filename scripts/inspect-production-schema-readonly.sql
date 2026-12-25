-- ==============================================================================
-- RD TIME DASHBOARD — PHASE 6 READ-ONLY PRODUCTION SCHEMA INSPECTION SCRIPT
-- Target: Supabase project `rd-time-webapp` (ref: dlswlqfmxmcbqtdzsfjf, ap-south-1)
--
-- SAFETY GUARANTEES:
--   - Strictly read-only metadata queries inside `BEGIN READ ONLY; ... ROLLBACK;`.
--   - Reads ZERO customer, wallet, POS bill, payment, booking, or session row data.
--   - Prints ZERO secrets, credentials, passwords, or connection strings.
--   - Does NOT execute INSERT, UPDATE, DELETE, ALTER, DROP, CREATE, or migrations.
--
-- Usage (operator with read-only production DB access):
--   psql "$READONLY_PROD_DB_URL" -v ON_ERROR_STOP=1 -f scripts/inspect-production-schema-readonly.sql
-- ==============================================================================

begin read only;

-- 1. PostgreSQL server version and runtime identity (no secrets)
select
  current_database() as database_name,
  current_setting('server_version') as server_version,
  current_setting('server_version_num') as server_version_num,
  current_setting('TimeZone') as server_timezone,
  now() as inspected_at_utc;

-- 2. Applied migration history (versions & names only)
select
  version,
  name
from supabase_migrations.schema_migrations
where version >= '20260914000000'
order by version;

-- 3. Required schemas and Supabase compatibility objects
select
  nspname as schema_name,
  pg_get_userbyid(nspowner) as owner
from pg_namespace
where nspname in ('public', 'rd_internal', 'auth', 'storage', 'extensions', 'supabase_migrations')
order by nspname;

-- 4. Table inventory: RLS, FORCE RLS, owner, row-level privileges (no table data read)
select
  n.nspname as schema_name,
  c.relname as table_name,
  pg_get_userbyid(c.relowner) as owner,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as force_rls_enabled,
  has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
  has_table_privilege('anon', c.oid, 'INSERT') as anon_insert,
  has_table_privilege('anon', c.oid, 'UPDATE') as anon_update,
  has_table_privilege('anon', c.oid, 'DELETE') as anon_delete,
  has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
  has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_insert,
  has_table_privilege('authenticated', c.oid, 'UPDATE') as authenticated_update,
  has_table_privilege('authenticated', c.oid, 'DELETE') as authenticated_delete,
  has_table_privilege('service_role', c.oid, 'SELECT') as service_role_select,
  has_table_privilege('service_role', c.oid, 'INSERT') as service_role_insert,
  has_table_privilege('service_role', c.oid, 'UPDATE') as service_role_update,
  has_table_privilege('service_role', c.oid, 'DELETE') as service_role_delete
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and (
    (n.nspname = 'public' and c.relname in (
      'pos_bills',
      'pos_bill_payments',
      'pos_bill_items',
      'pos_pricing_rules',
      'pos_food_items',
      'pos_food_categories',
      'wallet_members',
      'member_wallets',
      'wallet_transactions',
      'wallet_member_audit'
    ))
    or (n.nspname = 'rd_internal' and c.relname in (
      'firebase_staff_allowlist',
      'staff_device_sessions',
      'staff_device_session_audit',
      'staff_device_takeover_receipts'
    ))
  )
order by n.nspname, c.relname;

-- 5. Column layout, exact types, nullability, and defaults
select
  table_schema,
  table_name,
  ordinal_position,
  column_name,
  data_type,
  udt_name,
  is_nullable,
  column_default
from information_schema.columns
where (
  (table_schema = 'public' and table_name in (
    'pos_bills',
    'pos_bill_payments',
    'pos_bill_items',
    'wallet_members',
    'member_wallets',
    'wallet_transactions',
    'wallet_member_audit'
  ))
  or (table_schema = 'rd_internal' and table_name in (
    'firebase_staff_allowlist',
    'staff_device_sessions',
    'staff_device_session_audit',
    'staff_device_takeover_receipts'
  ))
)
order by table_schema, table_name, ordinal_position;

-- 6. Constraints (PK, FK, UNIQUE, CHECK)
select
  n.nspname as schema_name,
  c.relname as table_name,
  con.conname as constraint_name,
  con.contype as constraint_type,
  pg_get_constraintdef(con.oid, true) as definition
from pg_constraint con
join pg_class c on c.oid = con.conrelid
join pg_namespace n on n.oid = c.relnamespace
where (
  (n.nspname = 'public' and c.relname in (
    'pos_bills',
    'pos_bill_payments',
    'pos_bill_items',
    'wallet_members',
    'member_wallets',
    'wallet_transactions',
    'wallet_member_audit'
  ))
  or (n.nspname = 'rd_internal' and c.relname in (
    'firebase_staff_allowlist',
    'staff_device_sessions',
    'staff_device_session_audit',
    'staff_device_takeover_receipts'
  ))
)
order by n.nspname, c.relname, con.contype, con.conname;

-- 7. Indexes
select
  schemaname as schema_name,
  tablename as table_name,
  indexname as index_name,
  indexdef as definition
from pg_indexes
where (
  (schemaname = 'public' and tablename in (
    'pos_bills',
    'pos_bill_payments',
    'pos_bill_items',
    'wallet_members',
    'member_wallets',
    'wallet_transactions',
    'wallet_member_audit'
  ))
  or (schemaname = 'rd_internal' and tablename in (
    'firebase_staff_allowlist',
    'staff_device_sessions',
    'staff_device_session_audit',
    'staff_device_takeover_receipts'
  ))
)
order by schemaname, tablename, indexname;

-- 8. Row Level Security policies
select
  schemaname as schema_name,
  tablename as table_name,
  policyname as policy_name,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where (
  (schemaname = 'public' and tablename in (
    'pos_bills',
    'pos_bill_payments',
    'pos_bill_items',
    'wallet_members',
    'member_wallets',
    'wallet_transactions',
    'wallet_member_audit'
  ))
  or (schemaname = 'rd_internal' and tablename in (
    'firebase_staff_allowlist',
    'staff_device_sessions',
    'staff_device_session_audit',
    'staff_device_takeover_receipts'
  ))
)
order by schemaname, tablename, policyname;

-- 9. Triggers (immutability guards, food menu admin guard, audit triggers)
select
  n.nspname as schema_name,
  c.relname as table_name,
  t.tgname as trigger_name,
  t.tgenabled as enabled_state,
  pg_get_triggerdef(t.oid, true) as definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal
  and n.nspname in ('public', 'rd_internal')
order by n.nspname, c.relname, t.tgname;

-- 10. Functions, exact signatures, SECURITY DEFINER, search_path, and role ACLs
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as identity_args,
  pg_get_function_result(p.oid) as return_type,
  l.lanname as language,
  pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer,
  coalesce(array_to_string(p.proconfig, ', '), '(none)') as config_settings,
  has_function_privilege('public', p.oid, 'EXECUTE') as public_execute,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_language l on l.oid = p.prolang
where (n.nspname = 'rd_internal')
   or (n.nspname = 'public' and (
        p.proname like 'rd_%'
        or p.proname = 'rls_auto_enable'
      ))
   or (n.nspname = 'auth' and p.proname in ('jwt', 'role', 'uid'))
order by n.nspname, p.proname, pg_get_function_identity_arguments(p.oid);

-- 11. Explicit presence check for staged-migration dependencies & targets
with expected(signature, category) as (
  values
    ('rd_internal.current_verified_firebase_uid()', 'DEPENDENCY_20261226010000_020000'),
    ('rd_internal.require_rd_admin()', 'DEPENDENCY_20261226020000_030000'),
    ('rd_internal.require_rd_staff()', 'DEPENDENCY_20261225_RBAC'),
    ('public.rd_get_current_firebase_role()', 'DEPENDENCY_BACKEND_AUTH'),
    ('public.rd_pos_require_staff()', 'TARGET_20261226030000'),
    ('public.rd_pos_require_admin()', 'TARGET_20261226030000'),
    ('public.rd_pos_get_bill(text)', 'TARGET_20261226030000_ACL_DIFF'),
    ('public.rd_pos_create_bill(jsonb, text, timestamptz)', 'TARGET_20261226030000'),
    ('public.rd_pos_correct_bill(jsonb, text, timestamptz)', 'TARGET_20261226030000'),
    ('public.rd_pos_delete_bill(jsonb, text, timestamptz)', 'TARGET_20261226030000'),
    ('public.rd_pos_list_bills(jsonb)', 'TARGET_20261226030000'),
    ('public.rd_pos_get_financials(jsonb)', 'TARGET_20261226030000'),
    ('public.rd_pos_next_rd_bill_id()', 'TARGET_20261226030000'),
    ('public.rd_pos_bill_json(uuid)', 'TARGET_20261226030000'),
    ('public.rd_pos_payload_hash(jsonb)', 'TARGET_20261226030000'),
    ('public.rd_pos_get_pricing_rules()', 'TARGET_20261226030000'),
    ('public.rd_pos_normalize_duration_options(text, jsonb)', 'TARGET_20261226030000'),
    ('public.rd_pos_update_pricing_rule(text, integer, integer, integer)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_pos_update_pricing_rule(text, integer, integer, integer, integer, text, boolean, jsonb)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_pos_upsert_pricing_tier(text, text, integer, integer, jsonb, boolean)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_pos_delete_pricing_tier(text, text, integer)', 'PRICING_MUTATION_AUDIT'),
    ('public.rd_food_menu_list_catalog(boolean)', 'APPLIED_20261225102703'),
    ('public.rd_wallet_member_to_json(public.wallet_members, public.member_wallets, integer)', 'TARGET_20261226030000'),
    ('public.rd_get_wallet_home_overview(integer, integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_get_wallet_home_overview(integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_search_wallet_members(text, integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_search_wallet_members(text, text, integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_register_wallet_member(jsonb, text)', 'TARGET_20261226030000'),
    ('public.rd_register_wallet_member(jsonb)', 'TARGET_20261226030000'),
    ('public.rd_wallet_record_topup(uuid, bigint, text, text, text, text)', 'TARGET_20261226030000'),
    ('public.rd_lookup_wallet_phone_matches(text)', 'TARGET_20261226030000'),
    ('public.rd_topup_wallet_member(text, integer, text, text, text)', 'TARGET_20261226030000'),
    ('public.rd_topup_wallet_member_split(text, integer, text, integer, integer, text, text)', 'TARGET_20261226030000'),
    ('public.rd_update_wallet_member_profile(text, jsonb)', 'TARGET_20261226030000'),
    ('public.rd_update_wallet_member_status(text, text, text)', 'TARGET_20261226030000'),
    ('public.rd_deduct_wallet_member(text, integer, text, integer, text, text)', 'TARGET_20261226030000'),
    ('public.rd_get_wallet_member_profile(text)', 'TARGET_20261226030000'),
    ('public.rd_get_wallet_expiry_queue(integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_list_wallet_members(text, text, integer, integer)', 'TARGET_20261226030000'),
    ('public.rd_check_or_claim_staff_session(text, text, text, integer)', 'STAGED_20261226010000'),
    ('public.rd_takeover_staff_session(text, text, text, text, integer)', 'STAGED_20261226010000'),
    ('public.rd_verify_staff_session(text, bigint, integer)', 'STAGED_20261226010000'),
    ('public.rd_release_staff_session(text)', 'STAGED_20261226010000'),
    ('rd_internal.current_device_session_version_valid()', 'STAGED_20261226010000'),
    ('public.rd_backend_check_or_claim_staff_session(text, text, text, text, integer)', 'STAGED_20261226010000'),
    ('public.rd_backend_takeover_staff_session(text, text, text, text, text, integer)', 'STAGED_20261226010000'),
    ('public.rd_backend_verify_staff_session(text, text, bigint, integer)', 'STAGED_20261226010000'),
    ('public.rd_backend_release_staff_session(text, text)', 'STAGED_20261226010000'),
    ('public.rd_pos_create_bill_with_wallet(date, text, text, integer, integer, integer, integer, bigint, uuid, text, text, boolean, text, integer)', 'STAGED_20261226020000'),
    ('public.rd_pos_resolve_payment_split(uuid, integer, integer, bigint, text, text)', 'STAGED_20261226020000'),
    ('public.rd_pos_get_financial_reconciliation(date, date)', 'STAGED_20261226020000')
)
select
  e.category,
  e.signature,
  case when to_regprocedure(e.signature) is not null then 'PRESENT' else 'NOT_PRESENT' end as status,
  coalesce(array_to_string(p.proconfig, ', '), '(none)') as config_settings,
  case when p.oid is not null then has_function_privilege('anon', p.oid, 'EXECUTE') end as anon_execute,
  case when p.oid is not null then has_function_privilege('authenticated', p.oid, 'EXECUTE') end as authenticated_execute,
  case when p.oid is not null then has_function_privilege('service_role', p.oid, 'EXECUTE') end as service_role_execute
from expected e
left join pg_proc p on p.oid = to_regprocedure(e.signature)
order by e.category, e.signature;

-- 12. Key internal dependency links (pg_depend) for RD functions
select
  dn.nspname || '.' || dp.proname || '(' || pg_get_function_identity_arguments(dp.oid) || ')' as dependent_function,
  rn.nspname || '.' || rc.relname as referenced_table
from pg_depend d
join pg_proc dp on dp.oid = d.objid
join pg_namespace dn on dn.oid = dp.pronamespace
join pg_class rc on rc.oid = d.refobjid
join pg_namespace rn on rn.oid = rc.relnamespace
where d.classid = 'pg_proc'::regclass
  and d.refclassid = 'pg_class'::regclass
  and dn.nspname in ('public', 'rd_internal')
  and (dn.nspname = 'rd_internal' or dp.proname like 'rd_%')
order by dependent_function, referenced_table;

-- 13. Non-PII allowlist summary (counts by role and active flag only; zero UIDs/emails)
select
  account_role,
  active,
  count(*) as account_count
from rd_internal.firebase_staff_allowlist
group by account_role, active
order by account_role, active;

rollback;
