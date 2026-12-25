# Phase 9 — Backup, Restore & Operational Readiness

**Executed At (UTC):** `2026-12-25T12:56:48Z`
**Overall Operational Readiness Status:** **`BLOCKED` / `NOT RUN` — No live Supabase dashboard/API, backup metadata, restore-drill artifact, or human sign-off records exist in this workspace.**

> **Honest reporting rule:** No backup success, PITR enablement, restore drill, maintenance window, or human approval is assumed or fabricated. No production restore or destructive action was initiated.

---

## 1. Evidence Check on Disk

A repository-wide search across `docs/` confirms only **unchecked checklist templates** exist (`docs/production-rollout-20261226.md:42–45`, `docs/phase-8-external-verification-runbook.md:68–84`) — zero completed operational evidence artifacts:

| Operational Gate | Status | Evidence Found / Missing |
|---|---|---|
| Current Supabase backup / PITR availability (`rd-time-webapp`) | **NOT RUN / BLOCKED** | No Supabase Management API token or dashboard export present |
| Backup timestamp & retention policy | **NOT RUN / BLOCKED** | Missing snapshot ID, UTC timestamp, and retention window |
| Pre-migration backup checkpoint | **NOT RUN / BLOCKED** | Must be captured immediately before approved maintenance window |
| Isolated restore-drill evidence (non-production target) | **NOT RUN / BLOCKED** | Zero restore-drill logs or timestamps in repository |
| Maintenance-window approval | **NOT RUN / BLOCKED** | Unscheduled; unchecked in `docs/production-rollout-20261226.md:43` |
| Operator responsibilities (DB / Security / Release owners) | **BLOCKED** | Roles defined in runbook templates, but no named sign-offs recorded |
| Rollback / forward-repair steps documented | **PASS (documented)** | `docs/production-rollout-20261226.md` Section C defines forward-repair-only plan, instant feature-flag rollback (`RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`), and last-resort PITR criteria |
| Pre-migration & post-migration checks documented | **PASS (documented)** | `docs/production-rollout-20261226.md` Sections B & D + `scripts/inspect-production-schema-readonly.sql` |

---

## 2. Environment Safety Flags Confirmed (`.env.example`)

| Flag | Value | Confirmed? |
|---|---|---|
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | `false` | **YES** |
| `ALLOW_IN_MEMORY_DEVICE_SESSIONS` | `false` | **YES** |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | `false` | **YES** |

---

## 3. Required Evidence Before Change Approval

1. **Backup / PITR Proof:** Screenshot or redacted Supabase dashboard/API record showing PITR active (or fresh manual logical backup ID + UTC timestamp + retention period) on `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`).
2. **Isolated Restore Drill Proof:** Timestamped log showing successful restore of a recent backup into a **separate non-production** PostgreSQL 17 instance with row-count/sum sanity verification (never restore over production).
3. **Maintenance Window & Staffing:** Approved low-traffic window (no active billing shifts during DDL lock acquisition on `pos_bills`, `pos_bill_payments`, `wallet_transactions`) with named DB Owner, Security Owner, and Release/Incident Lead.
4. **Separate Wallet + Split Gate:** Keep `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` through initial migration soak; authorize enablement only in a subsequent, separately approved change.
