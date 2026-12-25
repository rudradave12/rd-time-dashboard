# Phase 8 — Production Readiness Evidence Matrix

**Date:** 2026-12-25
**Scope:** Local remediation, forensic replay analysis, dependency security audit, takeover race fix, and operator runbook preparation.
**Production changes performed:** **NONE** (no migrations applied, no deployments, no config changes).

> **Honest counting rule:** Skipped, blocked, and `NOT RUN` items are **never** counted as passed.

## 1. Execution Matrix (Exact Counts)

| Track / Verification Suite | Environment | Executed | Passed | Failed | Skipped / Blocked / NOT RUN | Status |
|---|---|---:|---:|---:|---:|---|
| Server & shared unit/integration tests (`npm test`) | Local Node.js (SQLite temp DB) | 29 | 29 | 0 | 0 | **PASS** |
| Legacy full workspace build (`npm run build:legacy`) | Local TypeScript + Vite | 4 workspaces | 4 | 0 | 0 | **PASS** |
| Client build security gate (`scripts/security-audit-gate.mjs`) | Local `client/dist` (88 files) | 88 files | 88 | 0 | 0 | **PASS** |
| Applet build & client lint (`compile_applet` + `lint_applet`) | Local workspace | 2 | 2 | 0 | 0 | **PASS** |
| Server runtime dependency audit (`npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high`) | Local `package-lock.json` | 1 audit | 0 advisories | 0 | 0 | **PASS (`0/0/0/0/0`)** |
| Raw chronological historical replay (`scripts/test-postgres17-full-replay.mjs`) | Isolated PG `17.12` (local socket) | 80 pre-`20261226` | 64 | 16 | 0 | **PARTIAL / FAIL** |
| Staged `20261226*` atop raw broken baseline | Isolated PG `17.12` (local socket) | 3 | 2 | 1 | 0 | **FAIL (`wallet_members.id text` prototype collision)** |
| Read-only inspection SQL dry-run (`scripts/inspect-production-schema-readonly.sql`) | Isolated PG `17.12` (`BEGIN READ ONLY` ... `ROLLBACK`) | 1 | 1 | 0 | 0 | **PASS** |
| Production-schema-matched PG 17 validation (`npm run test:postgres17`) | Isolated PG `17.12` (local socket) | 16 | 16 | 0 | 0 | **PASS** |
| Live read-only production schema inspection (`rd-time-webapp`) | External Supabase prod | 0 | 0 | 0 | 1 (`NOT RUN` — no prod DB creds) | **BLOCKED (external)** |
| Real staging Firebase Auth & Admin `revokeRefreshTokens` verification | External staging Firebase + ADC | 0 | 0 | 0 | 1 (`NOT RUN` — no staging ADC/creds) | **BLOCKED (external)** |
| Firebase Auth Emulator integration suite | Local Java required | 0 | 0 | 0 | 1 (`BLOCKED` — no `java`/`javac`) | **BLOCKED (env)** |
| Browser E2E / responsive visual verification | Local Chromium required | 0 | 0 | 0 | 1 (`BLOCKED` — no Chrome/Chromium) | **BLOCKED (env)** |
| Backup / PITR / restore drill / maintenance window approvals | External ops | 0 | 0 | 0 | 1 (`NOT RUN` — operator-only) | **BLOCKED (external)** |

**Note on PostgreSQL patch version:** Local isolated validation ran on PostgreSQL **`17.12`** (Debian `bookworm-pgdg`), whereas production `rd-time-webapp` is documented at **`17.6.1.166`** (exact `17.6` package unavailable in `bookworm-pgdg`).

## 2. Safety Flag Preservation

| Flag | `.env.example` | Code Default | Preserved? |
|---|---|---|---|
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | `false` | `false` (dual-gated) | **YES** |
| `ALLOW_IN_MEMORY_DEVICE_SESSIONS` | `false` | `false` (fail-closed in prod) | **YES** |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | `false` | `false` (fail-closed) | **YES** |

## 3. Staged Migration Integrity (Unchanged Since Phase 5)

| File | SHA-256 |
|---|---|
| `20261226010000_rd_persistent_device_sessions.sql` | `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` |
| `20261226020000_rd_pos_wallet_split_receivables.sql` | `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` |
| `20261226030000_rd_security_definer_search_path_hardening.sql` | `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` |

## 4. Phase 8 Deliverable Index

- `docs/phase-8-migration-reconciliation.md` — forensic root-cause report + complete 80-row migration reconciliation table.
- `docs/phase-8-dependency-security-audit.md` — all 8 remediated server advisories + verified `0/0/0/0/0` audit result.
- `docs/phase-8-firebase-takeover-review.md` — backend Admin SDK, ownership enforcement, `pendingReauthMessageRef` race fix, and minor optional hardening note.
- `docs/phase-8-external-verification-runbook.md` — operator-only procedures for live read-only schema inspection, staging Firebase revocation test, and operational rollout checklist.
- `docs/phase-8-production-readiness-matrix.md` — this matrix.

## 5. Final Readiness Decision

# `BLOCKED — SPECIFIC REQUIREMENTS REMAIN`

### Remaining External Requirements Before Production Rollout
1. **Live read-only production schema inspection** (`scripts/inspect-production-schema-readonly.sql` against `rd-time-webapp`) confirming `wallet_members.id = uuid`, `rd_pos_get_bill(text)` grants, `rd_edit_session_start_time` signature defaults, and applied migration history.
2. **Real staging Firebase Auth & Admin SDK verification** (ADC/workload identity, `project_id` match/mismatch, live `revokeRefreshTokens`, `verifyIdToken(token, true)`, reauthentication prompt UX, and cross-UID rejection).
3. **Operational release gates** (verified backup/PITR, restore drill, maintenance window, rollback criteria, and owner sign-offs).
