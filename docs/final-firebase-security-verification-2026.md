# RD TIME DASHBOARD — Final Firebase & Device Security Verification (2026)

**Executed At (UTC):** `2026-12-25T13:40:14Z`
**Production Firebase Reference (NOT TOUCHED):** `rd-time-management-web`
**Backend Admin SDK:** `firebase-admin@^14.7.0` (backend-only; 0 leakage into `client/dist`)
**Production Safety Defaults:** `FIREBASE_ADMIN_REVOCATION_ENABLED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`

---

## 1. Local Automated vs Real Staging Verification Matrix

| Check | Local Automated Status | Real Staging Status | Evidence / Owner |
|---|---|---|---|
| `firebase-admin` installed in backend workspace only | **PASS** | **NOT RUN** | `server/package.json` + `security-audit-gate` (`88` files, `0` violations) |
| Fail-closed when `FIREBASE_ADMIN_REVOCATION_ENABLED=false` | **PASS** | **NOT RUN** | `firebaseAdminService.test.ts` (`ADMIN_SDK_NOT_CONFIGURED`) |
| ADC / workload identity initialization & missing-ADC fail-closed | **PASS** | **BLOCKED** | Missing `~/.config/gcloud/application_default_credentials.json` & `gcloud` CLI — Security Owner |
| `project_id` mismatch rejection (`PROJECT_MISMATCH`) | **PASS** | **NOT RUN** | Unit-tested in `firebaseAdminService.test.ts` |
| IAM `roles/firebaseauth.admin` permission verification | **NOT RUN** | **BLOCKED** | Requires separate staging Firebase project (`STAGING_FIREBASE_PROJECT_ID` is empty) — Security Owner |
| ID-token verification with revocation checking (`verifyIdToken(token, true)`) | **PASS** (mocked) | **NOT RUN** | Unit-tested (`401`/`503` fail-closed) — Security Owner |
| Live refresh-token revocation (`revokeRefreshTokens`) | **PASS** (mocked) | **NOT RUN** | Unit-tested — Security Owner |
| Takeover reauthentication prompt preserved (`pendingReauthMessageRef`) | **PASS** | **NOT RUN** | Fixed in Phase 8 (`DashboardAccessGate.tsx`), regression-tested — Security Owner |
| Previous-device rejection (`409` / `401`) | **PASS** (mocked + PG 17.12) | **NOT RUN** | Unit + PG 17.12 tests — Security Owner |
| Persistent session ownership (`rd_device_session_id` cannot bypass UID or expiry) | **PASS** | **NOT RUN** | Unit Test #23 + SQL PK/allowlist review — Security Owner |
| Monotonic `session_version` validation & parallel takeover serialization | **PASS** | **NOT RUN** | Unit + PG 17.12 parallel connections — Security Owner |
| Idempotent takeover & delayed multi-hop non-clobber | **PASS** | **NOT RUN** | Unit + PG 17.12 Scenarios 7–9 — Security Owner |
| Sign-out & fresh login re-claim | **PASS** | **NOT RUN** | Unit + PG 17.12 Scenarios 10–11 — Security Owner |
| Firebase Auth Emulator | **BLOCKED** | N/A | `java`/`javac` absent in container |
| Browser E2E auth flow | **BLOCKED** | N/A | Chromium/Chrome absent in container |

*(Total server/shared unit & integration test suite inside `npm test`: **`29 passed, 0 failed, 0 cancelled, 0 skipped`**.)*

---

## 2. Staging Environment Precondition Check (Values Redacted)

- `STAGING_FIREBASE_PROJECT_ID=` empty in `.env.example` (must be **separate** from `rd-time-management-web`).
- `firebase-tools.json` (`316` bytes) has no `tokens` key (unauthenticated).
- Production accounts were **never** used to simulate staging.

## 3. Minor Non-Blocking Note

- `SupabaseDeviceSessionStore.takeover` runs `checkOrClaim` prior to `rd_backend_takeover_staff_session`, so a multi-hop retry arriving after Device 3 superseded Device 2 would invoke `revokeRefreshTokens` before checking the DB idempotency receipt table. Same-device retries skip re-revocation and Device 3 is never clobbered.

## 4. Operator Procedure

Follow **Activity C** in `docs/phase-10-external-verification-handoff.md` using a dedicated staging Firebase project (`STAGING_FIREBASE_PROJECT_ID != rd-time-management-web`), ADC/workload identity with `roles/firebaseauth.admin`, and dedicated staging `admin`, `staff`, and `inactive` accounts. Return redacted HTTP status/timestamp evidence only (zero tokens/credentials).

**Remaining risk:** Live IAM permissions, real Firebase Auth token revocation latency, and end-to-end browser reauthentication UX remain unverified until Activity C completes.
