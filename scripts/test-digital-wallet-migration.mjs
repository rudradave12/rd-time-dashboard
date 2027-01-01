import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261223100000_rd_digital_wallet_home_overview.sql',
);
const repairMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261223120000_rd_digital_wallet_themes_and_repair.sql',
);
const membershipMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261223140000_rd_digital_wallet_membership_backend.sql',
);

const fullIntegrationMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261223160000_rd_digital_wallet_full_integration.sql',
);

const customersTopupPosMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261224100000_rd_digital_wallet_customers_topup_pos.sql',
);

const pendingFlowsMigrationPath = path.join(
  rootDir,
  'supabase',
  'migrations',
  '20261224120000_rd_digital_wallet_pending_flows.sql',
);

const migrations = [
  { name: '20261223100000_rd_digital_wallet_home_overview.sql', sql: fs.readFileSync(baseMigrationPath, 'utf8'), kind: 'base' },
  { name: '20261223120000_rd_digital_wallet_themes_and_repair.sql', sql: fs.readFileSync(repairMigrationPath, 'utf8'), kind: 'repair' },
  { name: '20261223140000_rd_digital_wallet_membership_backend.sql', sql: fs.readFileSync(membershipMigrationPath, 'utf8'), kind: 'membership' },
  { name: '20261223160000_rd_digital_wallet_full_integration.sql', sql: fs.readFileSync(fullIntegrationMigrationPath, 'utf8'), kind: 'full_integration' },
  { name: '20261224100000_rd_digital_wallet_customers_topup_pos.sql', sql: fs.readFileSync(customersTopupPosMigrationPath, 'utf8'), kind: 'customers_topup_pos' },
  { name: '20261224120000_rd_digital_wallet_pending_flows.sql', sql: fs.readFileSync(pendingFlowsMigrationPath, 'utf8'), kind: 'pending_flows' },
];

console.log('\n====================================================================');
console.log('  RD DIGITAL WALLET — SQL MIGRATION STATIC SAFETY CHECKS');
console.log('====================================================================\n');

for (const { name, sql, kind } of migrations) {
  // 1. Balanced transaction & dollar-quoting boundaries
  assert.match(sql, /^\s*begin\s*;/im, `${name}: Migration must begin with transaction block`);
  assert.match(sql, /\bcommit\s*;\s*$/im, `${name}: Migration must finish with COMMIT;`);
  const dollarCount = (sql.match(/\$\$/g) || []).length;
  assert.equal(dollarCount % 2, 0, `${name}: Unbalanced $$ delimiter count: ${dollarCount}`);

  // 2. Zero anon / public exposure & non-anonymous Firebase staff gate
  assert.equal(/\bgrant\b[^;]*\bto\b[^;]*\banon\b/i.test(sql), false, `${name}: anon must never be granted privileges`);
  assert.match(sql, /security definer\s+set search_path = public/i, `${name}: Missing hardened search_path`);

  // 3. Zero modification to unrelated display tables/RPCs (and earlier wallet phases stay strictly isolated)
  const forbiddenChecks =
    kind === 'full_integration' || kind === 'customers_topup_pos' || kind === 'pending_flows'
      ? [
          /alter\s+table\s+public\.(stations|display_profiles)\b/i,
          /create\s+or\s+replace\s+function\s+public\.get_public_display\b/i,
          /\bdrop\s+(table|column|function)\b/i,
        ]
      : [
          /alter\s+table\s+public\.(sessions|bookings|stations|pos_bills|display_profiles)\b/i,
          /create\s+or\s+replace\s+function\s+public\.get_public_display\b/i,
        ];
  for (const forbidden of forbiddenChecks) {
    assert.equal(forbidden.test(sql), false, `${name}: Must not modify forbidden object matching ${forbidden}`);
  }

  assert.match(sql, /notify pgrst,\s*'reload schema';/i, `${name}: Missing PostgREST schema reload`);

  if (kind === 'base' || kind === 'repair') {
    for (const tbl of [
      'wallet_members',
      'member_wallets',
      'wallet_transactions',
      'wallet_settings',
      'wallet_settings_audit',
    ]) {
      assert.match(sql, new RegExp(`create table if not exists public\\.${tbl}\\b`, 'i'), `${name}: Missing table ${tbl}`);
      assert.match(sql, new RegExp(`alter table public\\.${tbl} enable row level security;`, 'i'), `${name}: Missing RLS enable on ${tbl}`);
      assert.match(sql, new RegExp(`alter table public\\.${tbl} force row level security;`, 'i'), `${name}: Missing FORCE RLS on ${tbl}`);
      assert.match(sql, new RegExp(`revoke all on table public\\.${tbl} from public, anon, authenticated;`, 'i'), `${name}: Missing revoke all on ${tbl}`);
    }
    assert.match(sql, /sign_in_provider.*<>\s*'anonymous'/i, `${name}: Policies/RPC must block anonymous Firebase users`);
    assert.match(sql, /public\.is_rd_firebase_staff\(\)/i, `${name}: Staff gate must call public.is_rd_firebase_staff()`);
    assert.match(sql, /mw\.is_active\s*=\s*true\s+and\s+wm\.status\s+in\s*\('ACTIVE',\s*'EXPIRED'\)/i, `${name}: Missing authoritative pool filter`);
    assert.match(sql, /check\s*\(topup_bonus_configured\s*=\s*false\)/i, `${name}: Top-Up Bonus must stay DB-locked disabled`);
    assert.match(sql, /check\s*\(topup_bonus_percent\s*=\s*0\)/i, `${name}: Top-Up Bonus percent must stay locked at 0`);
    assert.match(sql, /alter publication supabase_realtime add table public\.wallet_members;/i, `${name}: Missing realtime registration`);

    for (const rpc of [
      'rd_get_wallet_home_overview(integer, integer, integer)',
      'rd_update_wallet_settings(jsonb)',
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from public, anon;`, 'i'), `${name}: Missing revoke on ${rpc}`);
      assert.match(sql, new RegExp(`grant execute on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to authenticated, service_role;`, 'i'), `${name}: Missing grant on ${rpc}`);
    }
  }

  if (kind === 'repair') {
    for (const theme of [
      'lavender',
      'sage',
      'soft_rose',
      'powder_blue',
      'warm_pearl',
      'muted_apricot',
      'deep_plum',
      'soft_mint',
    ]) {
      assert.match(sql, new RegExp(`'${theme}'`), `${name}: Missing coordinated theme ${theme}`);
    }
    assert.match(sql, /create or replace function public\.rd_wallet_pick_next_card_theme\(\)/i, `${name}: Missing deterministic card theme helper`);
  }

  if (kind === 'membership') {
    // Sequence & RD-000001 allocation (no MAX(id)+1 pattern)
    assert.match(sql, /create sequence if not exists public\.wallet_member_code_seq/i, `${name}: Missing wallet_member_code_seq`);
    assert.match(sql, /revoke all on sequence public\.wallet_member_code_seq from public, anon, authenticated;/i, `${name}: Sequence must not be exposed to anon/authenticated`);
    assert.match(sql, /'RD-'\s*\|\|\s*lpad\(v_next::text,\s*6,\s*'0'\)/i, `${name}: Missing RD-000001 formatting`);
    assert.match(sql, /create or replace function public\.rd_wallet_allocate_member_code\(\)/i, `${name}: Missing rd_wallet_allocate_member_code()`);

    // Audit table + RLS + append-only guards
    assert.match(sql, /create table if not exists public\.wallet_member_audit\b/i, `${name}: Missing wallet_member_audit`);
    assert.match(sql, /alter table public\.wallet_member_audit enable row level security;/i, `${name}: Missing RLS on wallet_member_audit`);
    assert.match(sql, /alter table public\.wallet_member_audit force row level security;/i, `${name}: Missing FORCE RLS on wallet_member_audit`);
    assert.match(sql, /create trigger wallet_transactions_immutable_guard/i, `${name}: Missing append-only trigger on wallet_transactions`);
    assert.match(sql, /create trigger wallet_member_audit_immutable_guard/i, `${name}: Missing append-only trigger on wallet_member_audit`);

    // Asia/Kolkata calendar math & effective status
    assert.match(sql, /at time zone 'Asia\/Kolkata'/i, `${name}: Missing Asia/Kolkata calendar calculation`);
    assert.match(sql, /create or replace function public\.rd_wallet_effective_status\b/i, `${name}: Missing effective status helper`);
    assert.match(sql, /'EXPIRING_SOON'/, `${name}: Missing EXPIRING_SOON state`);

    // Staff-gated RPCs
    for (const rpc of [
      'rd_get_wallet_home_overview(integer, integer, integer)',
      'rd_list_wallet_members(text, text, integer, integer)',
      'rd_get_wallet_expiry_queue(integer, integer)',
      'rd_register_wallet_member(jsonb)',
      'rd_reactivate_wallet_member(text, integer, text, text)',
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from public, anon;`, 'i'), `${name}: Missing revoke on ${rpc}`);
      assert.match(sql, new RegExp(`grant execute on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to authenticated, service_role;`, 'i'), `${name}: Missing grant on ${rpc}`);
    }
    assert.match(sql, /perform public\.rd_wallet_require_staff\(\);|v_actor_uid := public\.rd_wallet_require_staff\(\);/i, `${name}: RPCs must enforce rd_wallet_require_staff()`);
  }

  if (kind === 'full_integration') {
    // Private storage bucket + RLS policies
    assert.match(sql, /insert into storage\.buckets\b[^;]*'wallet-member-avatars'/i, `${name}: Missing wallet-member-avatars bucket`);
    assert.match(sql, /create policy wallet_member_avatars_staff_select/i, `${name}: Missing storage SELECT policy`);
    assert.match(sql, /create policy wallet_member_avatars_staff_insert/i, `${name}: Missing storage INSERT policy`);
    assert.match(sql, /create policy wallet_member_avatars_staff_update/i, `${name}: Missing storage UPDATE policy`);
    assert.match(sql, /create policy wallet_member_avatars_staff_delete/i, `${name}: Missing storage DELETE policy`);

    // Nullable member foreign keys on core operational tables
    for (const tbl of ['pos_bills', 'sessions', 'bookings']) {
      assert.match(sql, new RegExp(`alter table public\\.${tbl}\\s+add column if not exists member_id text references public\\.wallet_members\\(id\\) on delete set null`, 'i'), `${name}: Missing nullable member_id FK on ${tbl}`);
    }

    // Staff-gated RPCs
    for (const rpc of [
      'rd_register_wallet_member(jsonb)',
      'rd_update_wallet_member_avatar(text, text)',
      'rd_get_wallet_member_profile(text)',
      'rd_get_wallet_expiry_queue(integer, integer)',
      'rd_link_record_wallet_member(text, text, text)',
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from public, anon;`, 'i'), `${name}: Missing revoke on ${rpc}`);
      assert.match(sql, new RegExp(`grant execute on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to authenticated, service_role;`, 'i'), `${name}: Missing grant on ${rpc}`);
    }
    assert.match(sql, /revoke all on function public\.rd_link_record_wallet_member/i, `${name}: Missing revoke on rd_link_record_wallet_member`);
  }

  if (kind === 'customers_topup_pos') {
    assert.match(sql, /create table if not exists public\.wallet_customers\b/i, `${name}: Missing wallet_customers`);
    assert.match(sql, /alter table public\.wallet_customers enable row level security;/i, `${name}: Missing RLS on wallet_customers`);
    assert.match(sql, /alter table public\.wallet_customers force row level security;/i, `${name}: Missing FORCE RLS on wallet_customers`);
    assert.match(sql, /alter table public\.pos_bills\s+add column if not exists wallet_paid_total_inr/i, `${name}: Missing wallet_paid_total_inr`);
    assert.match(sql, /'FULL_WALLET'/, `${name}: Missing FULL_WALLET payment mode`);
    assert.match(sql, /'PARTIAL_WALLET'/, `${name}: Missing PARTIAL_WALLET payment mode`);

    for (const rpc of [
      'rd_lookup_wallet_phone_matches(text)',
      'rd_register_wallet_member(jsonb)',
      'rd_topup_wallet_member(text, integer, text, text, text)',
      'rd_pos_create_bill(jsonb, text, timestamptz)',
      'rd_pos_correct_bill(jsonb, text, timestamptz)',
      'rd_pos_delete_bill(jsonb, text, timestamptz)',
      'rd_pos_list_bills(jsonb)',
      'rd_pos_get_financials(jsonb)',
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from public, anon;`, 'i'), `${name}: Missing revoke on ${rpc}`);
      assert.match(sql, new RegExp(`grant execute on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to authenticated, service_role;`, 'i'), `${name}: Missing grant on ${rpc}`);
    }
  }

  if (kind === 'pending_flows') {
    assert.match(sql, /'ARCHIVED'/, `${name}: Missing ARCHIVED member lifecycle status`);
    assert.match(sql, /'TOPUP_SPLIT'/, `${name}: Missing TOPUP_SPLIT ledger tx_type`);
    assert.match(sql, /'MEMBER_PROFILE_UPDATED'/, `${name}: Missing MEMBER_PROFILE_UPDATED audit action`);
    assert.match(sql, /'CARD_REPLACED'/, `${name}: Missing CARD_REPLACED audit action`);
    assert.match(sql, /rd_wallet_grace_ends_at_ist/i, `${name}: Missing 2-calendar-month IST grace helper`);
    assert.match(sql, /Wallet balance cannot go negative/i, `${name}: Missing zero-negative balance enforcement in rd_deduct_wallet_member`);

    for (const rpc of [
      'rd_get_wallet_home_overview(integer, integer, integer)',
      'rd_list_wallet_members(text, text, integer, integer)',
      'rd_get_wallet_expiry_queue(integer, integer)',
      'rd_topup_wallet_member_split(text, integer, text, integer, integer, text, text)',
      'rd_deduct_wallet_member(text, integer, text, integer, text, text)',
      'rd_update_wallet_member_profile(text, jsonb)',
      'rd_update_wallet_member_status(text, text, text)',
      'rd_get_wallet_member_profile(text)',
    ]) {
      assert.match(sql, new RegExp(`revoke all on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} from public, anon;`, 'i'), `${name}: Missing revoke on ${rpc}`);
      assert.match(sql, new RegExp(`grant execute on function public\\.${rpc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} to authenticated, service_role;`, 'i'), `${name}: Missing grant on ${rpc}`);
    }
  }
}

console.log('[PASS] Digital Wallet migration checks passed cleanly across all 6 migrations (base, repair, membership, full integration, customers/topup/POS, pending flows).\n');
