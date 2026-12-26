# Digital Members Production Migration Review (`20261225180000`)

**Reviewed Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`)  
**Local Validation Status:** **PASSED** (`12/12` PG `17.12`, `283/283` TS unit, `30/30` server, builds & security audit gate)  
**Production Deployment Status:** **NOT YET APPLIED / NOT DEPLOYED** to `dlswlqfmxmcbqtdzsfjf`

---

## 1. Read-Only Production Absence Proof

Executed `node scripts/check-live-supabase-wallet.mjs` (read-only PostgREST RPC probe, zero DDL/DML writes):
- `rd_list_wallet_members`: HTTP `404` (`PGRST202` — not applied in production)
- `rd_get_wallet_expiry_queue`: HTTP `404` (`PGRST202` — not applied in production)
- `rd_deduct_wallet_member`: HTTP `404` (`PGRST202` — not applied in production)
- `rd_update_wallet_member_profile`: HTTP `404` (`PGRST202` — not applied in production)
- `rd_update_wallet_member_status`: HTTP `404` (`PGRST202` — not applied in production)

Migration `20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql` is confirmed **UNAPPLIED** in production.

---

## 2. Migration Inventory & Integrity Checksums

| Migration File | Status | SHA-256 Checksum | Notes |
|---|---|---|---|
| `20261225153010_grant_authenticated_usage_rd_internal.sql` | Applied in prod (Untouched) | `9c4f02e513c1cd63bbf46b33f604edc592d3a866f5508c85dc017537d41497c1` | Byte-for-byte unchanged |
| `20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql` | **Final local candidate (Unapplied)** | `a7ea45f99de13beb5d7e8b37b4ba3ac5756ad969d2df7a9fb99327673798a868` | Updated from `2fe43c9e` (`pg_cron` schedule + 8-input reg fingerprint); originally `9ef326dc` |
| `20261226010000_rd_persistent_device_sessions.sql` | Pending / Staged (Untouched) | `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` | Byte-for-byte unchanged |
| `20261226020000_rd_pos_wallet_split_receivables.sql` | Pending / Staged (Untouched) | `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` | Byte-for-byte unchanged |
| `20261226030000_rd_security_definer_search_path_hardening.sql` | Pending / Staged (Untouched) | `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` | Byte-for-byte unchanged |

### `.env.example` Rollout Safety Flags Verified
- `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`
- `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`
- `FIREBASE_ADMIN_REVOCATION_ENABLED=false`

---

## 3. Compatibility with Pending `20261226*` Migrations

Verified in PostgreSQL `17.12` by replaying `20261226010000` -> `20261226020000` -> `20261226030000` immediately after `20261225180000`:
- Zero DDL or signature conflicts (`to_regprocedure` guard in `20261226030000` skips 6-arg `integer` deduction overload while `20261225180000` already pins `SET search_path = ''` on every `bigint` RPC).
- `rd_pos_create_bill_with_wallet` writes canonical `BILL_DEBIT` / `POS_BILL` / `resulting_balance_inr` + `wallet_member_audit(event_type, before_state, after_state)` rows that `rd_get_wallet_member_profile` and `client/src/utils/digitalWalletModel.ts` read seamlessly.

---

## 4. Pre-Rollout & Post-Rollout Verification Checklist

1. **Before Applying in Production:**
   - Capture logical backup / point-in-time recovery checkpoint on `dlswlqfmxmcbqtdzsfjf`.
   - Confirm no unexpected values exist in `wallet_members.membership_status` (`SELECT DISTINCT membership_status FROM public.wallet_members`) or `wallet_transactions.transaction_type` (`SELECT DISTINCT transaction_type FROM public.wallet_transactions`).
2. **During Rollout:**
   - Apply `supabase/migrations/20261225180000_rd_wallet_status_expiry_deduct_and_opening.sql` (`SHA-256: a7ea45f99de13beb5d7e8b37b4ba3ac5756ad969d2df7a9fb99327673798a868`) in a single transaction.
   - Verify the built-in `pg_cron` schedule exists without duplicates (`SELECT jobid, jobname, schedule, command, active FROM cron.job WHERE jobname = 'rd_wallet_expiry_sweep';`, expected 1 active row on `'*/5 * * * *'`).
3. **After Rollout (Read-Only / Controlled Smoke Checks):**
   - Run `SELECT public.rd_process_due_wallet_expiries(100);` iteratively as `service_role` until `processedCount = 0` to drain any existing backlog ahead of the first 5-minute `pg_cron` tick.
   - Verify `rd_get_wallet_home_overview(8, 8, 7)` and `rd_get_wallet_expiry_queue(50, 0)` return `HTTP 200` for an authenticated staff JWT and `HTTP 401/403` for `anon`, while `rd_process_due_wallet_expiries` remains denied to `anon`/`authenticated`.

**FINAL STATUS:** **LOCAL VALIDATION PASSED — NOT APPLIED TO PRODUCTION**
