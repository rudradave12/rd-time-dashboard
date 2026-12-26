# RD TIME DASHBOARD — Final Operational Readiness Report (2026)

**Executed At (UTC):** `2026-12-25T13:40:14Z`
**Target Production Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`)
**Production Restores / Changes Initiated:** **NONE**

---

## 1. Backup, Recovery & Governance Status

| Operational Gate | Status | Evidence / Responsible Party |
|---|---|---|
| Supabase backup availability (`rd-time-webapp`) | **BLOCKED** | No Supabase dashboard / Management API access in this environment — **DB / Release Owner** |
| PITR configuration & retention window | **NOT RUN** | Requires Supabase dashboard/API inspection — **DB Owner** |
| Pre-migration backup checkpoint timestamp & snapshot ID | **NOT RUN** | Capture immediately before approved maintenance window — **DB Owner** |
| Isolated restore drill (disposable non-production PG `17.x`) | **NOT RUN** | Never restore over production — **DB Owner** |
| Maintenance-window scheduling & approval | **NOT RUN** | Low-traffic window, no active billing shifts during DDL locks — **Release Owner** |
| Named operator responsibilities (DB, Security, Release / Incident Lead) | **PENDING APPROVAL** | Roles defined in runbook; named sign-offs not yet recorded — **Release Owner** |
| Pre-migration & post-migration verification procedure | **PASS** (documented) | `docs/production-rollout-20261226.md` §§B, D + `scripts/inspect-production-schema-readonly.sql` |
| Forward-repair rollback & incident-handling plan | **PASS** (documented) | `docs/production-rollout-20261226.md` §C (`RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` instant disable; last-resort PITR criteria) |

---

## 2. Complete Operator Rollout Checklist (For Future Approved Window Only)

1. **Pre-migration backup:** Confirm PITR active + record manual logical backup snapshot ID & UTC timestamp.
2. **Recovery readiness:** Confirm recent isolated restore drill succeeded with matching row counts/sums on `pos_bills`, `pos_bill_payments`, `wallet_transactions`.
3. **Maintenance window:** Announce brief low-traffic staff re-login window; confirm DB Owner, Security Owner, and Incident Lead are online.
4. **Checksum check:** Verify `sha256sum supabase/migrations/20261226*.sql` matches `docs/final-project-audit-2026.md`.
5. **Migration order (strictly sequential, `ON_ERROR_STOP=1`):**
   - `20261226010000_rd_persistent_device_sessions.sql`
   - `20261226020000_rd_pos_wallet_split_receivables.sql`
   - `20261226030000_rd_security_definer_search_path_hardening.sql`
6. **Post-migration verification:** Re-run `scripts/inspect-production-schema-readonly.sql` (confirm RLS + FORCE RLS, `search_path=""`, `rd_pos_get_bill(text)` `service_role=true`, `anon` denied); verify `/api/health` (`walletSplitOperatorEnabled: false`, `walletSplitSupported: false`), `/api/ready`, public TV PII-free payloads, and legacy POS smoke checks.
7. **Rollback / incident triggers:** Stop immediately on unexpected `42501`/`42883`, POS bill creation failure, persistent `503` on `/api/ready` or session RPCs, or any row-count/revenue mismatch. Use forward-repair SQL or instant feature-flag disable — never destructive down-migrations.
8. **Separate Wallet + Split gate:** Do **not** flip `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true` during initial rollout; require separate business/finance sign-off after soak testing.

**Remaining risk:** No live backup/PITR verification, restore drill, or human operational sign-off exists yet.
