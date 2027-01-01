# RD TIME DASHBOARD — Pending Database Migrations Validation & Cutover Plan (Part 6)

**Validated At (UTC):** `2027-01-01T15:08:54Z`  
**Production Baseline:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `81` applied migrations, head `20261226172557_rd_wallet_manual_debit`)  
**Validation Target:** Isolated PostgreSQL `17.10` loaded from encrypted Part 4 live snapshot (`roles` + `schema` + `data`, `1,423` sessions, `171` bookings, `5` POS bills, `13` session bills, `1` wallet member, `3` allowlist rows)  
**Overall Replay Status:** **`PASS` (Zero errors, 486ms total replay time across all 6 ordered migrations; production database NOT modified)**

---

## 1. Migration Stack Reconciliation & Checksums

### A. Superseded Pre-Dec-25 Local Files (DO NOT APPLY)
Seven local files predating `20261225050128` (`20261223100000`–`20261224140000`, already present on `main`) correspond to earlier wallet drafts superseded by the reconciled production wallet schema (`20261225050128`–`20261226172557`). They must NOT be executed against production.

### B. Exact 6 Pending Migrations (Ordered Cutover Stack)

| Order | File & Version | SHA-256 | Replay Time | DDL / Lock Profile | Purpose |
|---|---|---|---|---|---|
| 1 | `20261227120000_rd_device_session_postgrest_enforcement.sql` | `f8e1dedb383a8010b6bacba3efca2d4c688387e0978a202b074d21b9adf755ad` | `61ms` | Creates `rd_internal.staff_device_auth_watermarks` + updates auth helpers | Enforces device-session watermarks & version checks inside PostgreSQL PostgREST role/staff helpers |
| 2 | `20261227150000_rd_member_activity_ledger_and_void_integrity.sql` | `3848c5811a9151d7522e295d7b6f9823279cf7cbacb28750c17ccca23e868a07` | `149ms` | Additive `ALTER TABLE` + `CREATE INDEX IF NOT EXISTS` (`pos_bills`, `session_bills`, `bookings`, `sessions`, `wallet_transactions`) + creates `session_deletion_audit` | Unified member activity ledger, void/delete reversal integrity, admin `rd_void_session_bill` & `rd_delete_unbilled_session`, `rd_resolve_member_link_conflict`, `rd_apply_mutation` `search_path=''` |
| 3 | `20270101120000_rd_security_gate_hardening.sql` | `89e05948b35f19724b2948f4587dffdca4304e7a11104d5d2120fefded0e9ffd` | `61ms` | Functions + `REVOKE/GRANT` only | Revokes `authenticated` execute on `rd_session_has_unbilled_food`, adds upfront `require_rd_admin()` in 4 food-menu write RPCs, pins `search_path=''` |
| 4 | `20270101140000_rd_production_security_remediation.sql` | `3726fdc1c12efb329fa4b5e49d58dc255f4cb999dd9238cc09a8fc1c581c66d4` | `74ms` | `ALTER FUNCTION`, deny-all RLS on 17 internal tables, `ALTER DEFAULT PRIVILEGES` | Closes legacy `authenticated` bypass RPCs (`rd_check_or_claim_staff_session`, etc.), rejects Firebase anonymous provider in role lookup, pins remaining `search_path=''` |
| 5 | `20270101160000_rd_rbac_display_and_role_enforcement.sql` | `a900c6d59d9a19cd4d62da2a1c34a6f9374a0d483b06e65a2a1ff54ed78acef1` | `61ms` | Function replacement (`rd_apply_mutation_core`, `rd_require_food_menu_firebase_account`) | Enforces admin-only authorization for `save_display_profile` and restricts deprecated menu role check |
| 6 | `20270101180000_rd_conflict_override_and_storage_rbac.sql` | `52d269ee0d58e67fa659365906c59e73507eaddb59227695e1e355d305aff9c2` | `80ms` | Functions + `storage.objects` DELETE policies (`drafts/` vs admin-only `members/`) | Restricts conflict override flags to Admin across session/booking mutations and narrows `rd-member-avatars` DELETE RLS *(hosted `storage.objects` requires `supabase_storage_admin` or Dashboard policy edit if `postgres` lacks ownership)* |

---

## 2. Safety & Compatibility Verification (`dlswlqfmxmcbqtdzsfjf` Clone Replay)

- **Destructive SQL check:** `0` `TRUNCATE` statements, `0` `DROP TABLE` / `DROP COLUMN` statements, `0` `public.rls_auto_enable()` dependencies; all 6 migrations wrap inside `BEGIN; ... COMMIT;`.
- **Post-replay invariants verified on live clone:**
  - `tables_count`: `50` (`48` existing + `session_deletion_audit` + `staff_device_auth_watermarks`), `migrations_count`: `87`.
  - `rls_no_policy_count`: **`0`** (all `17` internal Category A tables carry explicit deny-all `USING (false)` policies).
  - `secdef_mutable_auth_or_anon`: **`null` / `0`** (`0` `anon`/`authenticated`-callable `SECURITY DEFINER` functions retain mutable or non-empty `search_path`).
  - `secdef_anon_list`: strictly `["public.get_public_display"]`.
  - `storage.objects` `DELETE` policies: `rd_wallet_avatar_staff_draft_delete` (`name ~~ 'drafts/%'`) + `rd_wallet_avatar_admin_delete` (`is_rd_firebase_admin()`).
  - **100% live row preservation:** `sessions=1423`, `bookings=171`, `pos_bills=5`, `session_bills=13`, `wallet_members=1`, `wallet_transactions=2`, `allowlist=3`.
  - **Active RBAC rejection verified on clone:** `save_display_profile` under Staff JWT denied (`42501` / administrator error). Additional RBAC/ledger assertions verified by `tests/pg17/*.mjs` in Part 7.

---

## 3. Approved Cutover & Recovery Procedure (Execute ONLY After Approval)

1. **Pre-Cutover Gate:** Confirm zero active bill checkouts, capture fresh Part 4 encrypted logical backup (`pg_dumpall`/`pg_dump`), verify SHA-256 of each of the 6 migration files.
2. **Apply 6 Migrations In Order (`1` -> `6`)** via `supabase_mcp` `apply_migration` or vetted SQL runner (never blindly re-run `20261223*`–`20261224*`), then verify in Supabase Dashboard -> Storage -> Policies that `rd_wallet_avatar_staff_delete` was replaced by `rd_wallet_avatar_staff_draft_delete` + `rd_wallet_avatar_admin_delete` (if `insufficient_privilege` notice logged on `storage.objects`).
3. **Post-Cutover Smoke Check:** Re-run read-only catalog inspection (`migrations_count = 87`, `rls_enabled_no_policy = 0`, `search_path` advisor warnings = `0`) and immediately deploy updated Supabase Edge Functions + Cloudflare Pages (`functions/` + secrets).
4. **Recovery Plan:** Forward-fix SQL scripts paired with the immediate pre-cutover encrypted logical backup (`rd-time-webapp-*.enc`) stored outside Git.
