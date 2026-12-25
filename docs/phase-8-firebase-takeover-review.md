# Phase 8 — Firebase Admin Takeover, Session Ownership & Security Review

**Date:** 2026-12-25
**Firebase Project Reference:** `rd-time-management-web` (`FIREBASE_PROJECT_ID`)
**Backend Admin SDK:** `firebase-admin@^14.7.0` (resolved `14.7.0` in `package-lock.json`)
**Real Staging Firebase Auth / Admin Revocation Status:** **`NOT RUN`** (no staging credentials, ADC, or Java/Firebase Emulator available in this environment)

## 1. Configuration & Default Fail-Closed Flags

Verified in `.env.example` and `server/src/config/index.ts`:

| Variable | Value in `.env.example` | Code Default / Behavior |
|---|---|---|
| `FIREBASE_PROJECT_ID` | `rd-time-management-web` | Required when `FIREBASE_AUTH_ENABLED=true` (`server/src/config/index.ts:137`) |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | `false` | Fail-closed: returns `ADMIN_SDK_NOT_CONFIGURED` and never calls Admin SDK when disabled |
| `ALLOW_IN_MEMORY_DEVICE_SESSIONS` | `false` | Fail-closed in production without Supabase credentials |
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | `false` | Dual-gated; Wallet + Split remains disabled |

## 2. Architecture & Security Checklist

1. **Backend-only Admin SDK initialization (`server/src/services/firebaseAdminService.ts`)**
   - `firebase-admin` lives exclusively in `server/package.json` (`^14.7.0`).
   - Client bundle security gate (`node scripts/security-audit-gate.mjs`) passed across **88 files** in `client/dist` with **0 sourcemaps, 0 `.env`/credential files, and 0 `service_role`/private keys**.
2. **ADC / Workload Identity preference (no committed keys)**
   - Uses Application Default Credentials (`GOOGLE_APPLICATION_CREDENTIALS`) or explicit workload identity mode without reading committed service-account JSON files.
   - Fails closed with `CREDENTIALS_UNAVAILABLE` when ADC is absent and not in workload identity mode.
   - Never logs or returns private keys, tokens, or credentials.
3. **`project_id` match enforcement**
   - Verifies ADC credential `project_id` matches `FIREBASE_PROJECT_ID` before trusting credentials; mismatches fail closed with `PROJECT_MISMATCH`.
   - Initialization failures fail closed with `INIT_FAILED`.
4. **Revocation-aware token verification (`server/src/middleware/dashboardAccess.ts`)**
   - `verifyFirebaseIdTokenDetailed` passes `checkRevoked = true` when `FIREBASE_ADMIN_REVOCATION_ENABLED=true`.
   - Fails closed on revoked tokens, expired tokens, or Admin SDK unavailability.
   - Enforces persistent/unavailable device-session verification even when `x-rd-device-session-id` header is omitted.
5. **Takeover revocation failure handling (`server/src/services/deviceSessionService.ts`)**
   - Multi-device takeover requires successful Firebase Admin `revokeRefreshTokens(uid)` before completing takeover.
   - If revocation is unconfigured or fails, takeover fails closed (`503 TAKEOVER_UNAVAILABLE`) and preserves Device 1's active session.
6. **Reauthentication sequence & `rd_device_session_id` ownership**
   - On successful takeover, the backend returns `reauthRequired: true` (`deviceSessionService.ts:330, 589`; client checks `data.reauthRequired === true` in `deviceSessionApi.ts:267`).
   - The client keeps `rd_device_session_id` in `localStorage` (`DashboardAccessGate.tsx:708`) so the reauthenticating browser can re-claim its own session slot.
   - **Ownership enforcement in SQL (`20261226010000_rd_persistent_device_sessions.sql`):** `rd_backend_check_or_claim_staff_session` and `rd_backend_verify_staff_session` grant `ACTIVE_SAME_DEVICE` **only** when `service_role` calls with an active allowlist row, server-verified `firebase_uid` primary-key match, matching `active_session_id`, and `expires_at > now()`. A retained `rd_device_session_id` alone cannot grant access to a different Firebase UID or an expired session (covered by new unit test #23).
7. **Idempotency & monotonic `sessionVersion`**
   - Simultaneous first-claims and takeovers serialize atomically in PostgreSQL (`FOR UPDATE`) with monotonic `session_version`.
   - Idempotency receipt replay returns prior outcomes without clobbering newer active devices; key reuse with a mismatched payload returns `23505` conflict.

## 3. Phase 8 Bug Found & Fixed: Takeover Reauth Prompt Race Condition

- **Defect:** In `client/src/components/auth/DashboardAccessGate.tsx`, `handleConfirmTakeover()` awaited `signOutFromFirebase()` before setting the reauthentication error banner. Signing out triggered `onIdTokenChanged(null)`, which called `setAuthError(null)` and could wipe out the user's reauthentication prompt.
- **Fix:** Added `pendingReauthMessageRef` (`DashboardAccessGate.tsx:284`). It stores the reauth prompt before sign-out (`line 713`), restores it during `onIdTokenChanged(null)` (`line 352`), and clears it on successful sign-in or explicit cancel (`lines 648, 670`).
- **Regression tests added (`server/src/services/firebaseAdminService.test.ts`):**
  - Test #23: `retained device-session ID cannot grant ACTIVE_SAME_DEVICE to a different Firebase UID or expired session` — **PASS**
  - Test #24: `DashboardAccessGate preserves reauth prompt across onIdTokenChanged(null) after takeover sign-out` — **PASS**

## 4. Minor Optional Hardening Observation (Non-Blocking)

- In `SupabaseDeviceSessionStore.takeover`, the service checks `checkOrClaim` before calling `rd_backend_takeover_staff_session`. Same-device retries already skip re-revocation; however, a *multi-hop* retry arriving after a third device (Device 3) has superseded Device 2 would invoke `revokeTokens` before consulting the DB idempotency receipt table. Because `revokeRefreshTokens` is a security-conservative action (never grants unauthorized access and never clobbers Device 3 in the DB), this does **not** bypass fail-closed invariants, but checking the idempotency receipt table before calling `revokeRefreshTokens` is a clean optional follow-up hardening item.

## 5. Verification Status

- **Unit & integration tests (mocked Admin SDK / in-process HTTP):** **29/29 PASS** (`DATABASE_PATH=/tmp/rd-dashboard-ci-test.db npm test`).
- **PostgreSQL 17.12 device-session SQL & parallel concurrency suite:** **PASS** (included in `16/16 PASS` from `npm run test:postgres17`).
- **Real staging Firebase Auth / Admin SDK `revokeRefreshTokens` & `verifyIdToken(token, true)`:** **`NOT RUN`** — requires operator-run staging verification per `docs/phase-8-external-verification-runbook.md`.
- **Browser E2E / Firebase Auth Emulator:** **`NOT RUN / BLOCKED`** (no Chromium/Chrome or Java runtime in this container).
