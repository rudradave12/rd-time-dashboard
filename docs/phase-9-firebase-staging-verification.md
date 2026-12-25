# Phase 9 — Real Staging Firebase Verification

**Executed At (UTC):** `2026-12-25T12:56:48Z`
**Real Staging Verification Status:** **`NOT RUN` / `BLOCKED` — No authorized staging Firebase project ID, ADC credentials, workload identity, or staging test accounts exist in this environment.**
**Local Unit / Mocked Admin SDK Suite:** **`PASS` (`29/29` total workspace server/shared tests pass, including Firebase Admin & takeover tests).**

> **Strict rule complied with:** Production Firebase accounts (`rd-time-management-web`) were **NOT** used to simulate staging.

---

## 1. Staging Credential & Tooling Inspection (Values Redacted)

| Check | Result |
|---|---|
| `STAGING_FIREBASE_PROJECT_ID` in `.env.example` | Empty (`STAGING_FIREBASE_PROJECT_ID=`) |
| `FIREBASE_PROJECT_ID` in `.env.example` | `rd-time-management-web` (production reference) |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` in `.env.example` | `false` (fail-closed) |
| `ALLOW_IN_MEMORY_DEVICE_SESSIONS` in `.env.example` | `false` (fail-closed) |
| `GOOGLE_APPLICATION_CREDENTIALS` env var | Not set |
| `~/.config/gcloud/application_default_credentials.json` | Missing |
| `gcloud` CLI | Missing |
| `firebase` CLI (`/usr/local/bin/firebase`) | Installed (`15.39.0`), but `~/.config/configstore/firebase-tools.json` is empty (`2` bytes) and `firebase projects:list --non-interactive` failed (unauthenticated; `firebase-debug.log` removed) |
| `java` / `javac` (Firebase Auth Emulator) | Missing |
| `chromium` / `google-chrome` (browser E2E) | Missing |

---

## 2. Real Staging Preconditions & Lifecycle Test Matrix

| # | Check / Lifecycle Step | Real Staging Status | Local Mocked / Unit Status |
|---:|---|---|---|
| P1 | Staging project ownership & project ID match | **NOT RUN** | N/A (config check unit-tested: Test #17 `PROJECT_MISMATCH`) |
| P2 | ADC / workload identity configuration | **NOT RUN** | Unit-tested (Tests #16, #20) |
| P3 | Firebase Admin initialization & IAM permissions (`roles/firebaseauth.admin`) | **NOT RUN** | Unit-tested (Tests #14, #15, #18) |
| P4 | Authorized staging test accounts (admin, staff, inactive) | **NOT RUN** | N/A |
| 1 | Admin sign-in | **NOT RUN** | Unit-tested (Tests #2, #3) |
| 2 | Staff sign-in | **NOT RUN** | Unit-tested (Tests #2, #3) |
| 3 | Inactive account rejection | **NOT RUN** | PG17 Scenario 15 + unit tests |
| 4 | Device claim and heartbeat | **NOT RUN** | Unit-tested (Test #5) + PG17 |
| 5 | Conflicting device claim (no silent takeover) | **NOT RUN** | Unit-tested (Test #5) + PG17 |
| 6 | Authorized device takeover | **NOT RUN** | Unit-tested (Tests #5, #6, #7, #22) + PG17 |
| 7 | Live `revokeRefreshTokens(uid)` | **NOT RUN** | Unit-tested (Tests #19, #22) |
| 8 | Old-device token rejection via `verifyIdToken(token, true)` | **NOT RUN** | Unit-tested (Tests #21, #22) |
| 9 | New-device reauthentication (`reauthRequired: true` + prompt kept via `pendingReauthMessageRef`) | **NOT RUN** | Unit-tested (Tests #22, #24) |
| 10 | New-device session claim with retained `rd_device_session_id` | **NOT RUN** | Unit-tested (Test #22) |
| 11 | Repeated takeover and idempotent replay (including multi-hop non-clobber) | **NOT RUN** | Unit-tested (Test #12) + PG17 Scenarios 7–9 |
| 12 | Sign-out and subsequent sign-in | **NOT RUN** | Unit-tested (Test #5) + PG17 Scenarios 10–11 |
| S1 | Retained `rd_device_session_id` cannot bypass Firebase UID or expired session check | **NOT RUN** (live) | **PASS** (Unit Test #23 + SQL PK/allowlist review) |

---

## 3. Non-Blocking Code Observation Carried Forward

- `SupabaseDeviceSessionStore.takeover` checks `checkOrClaim` prior to `rd_backend_takeover_staff_session`, so a *multi-hop* retry after Device 3 superseded Device 2 would invoke `revokeRefreshTokens` before consulting the DB idempotency receipt table. Same-device retries already skip re-revocation, and Device 3 is never overwritten in PostgreSQL. Documented as optional post-Phase-9 hardening.

---

## 4. Operator Execution Requirement

Follow Section 2 of `docs/phase-8-external-verification-runbook.md` using a **dedicated staging Firebase project** (not `rd-time-management-web`) with `FIREBASE_ADMIN_REVOCATION_ENABLED=true`, matching ADC/workload identity (`roles/firebaseauth.admin`), and dedicated staging `admin`, `staff`, and `inactive` test accounts. Record only redacted pass/fail outcomes (never ID tokens, refresh tokens, UIDs if sensitive, or credential files).
