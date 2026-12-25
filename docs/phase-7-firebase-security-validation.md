# RD TIME DASHBOARD — Phase 7 Firebase Session Security Validation

**Date:** 2026-12-25  
**Target Firebase Project:** `rd-time-management-web`  
**Status Legend:** `PASS` (executed with evidence) · `FAIL` (executed and failed) · `NOT RUN` (not executed) · `BLOCKED` (required dependency/authorization unavailable)

---

## 1. Summary of Changes Implemented

1. **Backend `firebase-admin` dependency (`server/package.json` & `package-lock.json`):**
   - Installed `firebase-admin@^14.7.0` inside `@rd-dashboard/server` workspace only (zero frontend bundle inclusion; `security-audit-gate.mjs` verified `0` violations across `88` files in `client/dist`).
   - Note: IAM-backed Admin SDK operations (`revokeRefreshTokens`, `verifyIdToken(..., true)`) require a **user-owned Firebase project** with `roles/firebaseauth.admin` (or `roles/firebaseauth.viewer` for revocation checks only) granted via Application Default Credentials / workload identity. No service-account JSON keys or credentials were added or committed.
2. **Backend-only service (`server/src/services/firebaseAdminService.ts`):**
   - Prefers ADC (`GOOGLE_APPLICATION_CREDENTIALS`) or explicit workload identity opt-in (`FIREBASE_ADMIN_USE_WORKLOAD_IDENTITY=true`).
   - Verifies ADC JSON `project_id` / `quota_project_id` matches `FIREBASE_PROJECT_ID` in memory without logging any file contents, private keys, client emails, or tokens.
   - Keeps `FIREBASE_ADMIN_REVOCATION_ENABLED=false` by default (never auto-enabled).
   - Fails closed with explicit reasons: `ADMIN_SDK_NOT_CONFIGURED`, `CREDENTIALS_UNAVAILABLE`, `PROJECT_MISMATCH`, `INIT_FAILED`, `REVOCATION_FAILED`.
   - Implements both `revokeRefreshTokens(uid)` and `verifyIdTokenWithRevocation(idToken)` calling `verifyIdToken(idToken, true)`.
3. **Revocation-aware ID-token verification (`server/src/middleware/dashboardAccess.ts` & `server/src/routes/auth.ts`):**
   - Added `verifyFirebaseIdTokenDetailed` / `verifyAuthorizedFirebaseUserDetailed`.
   - Performs public RS256 JWKS verification first (signature, issuer, audience, `sub`, `iat`, `auth_time`).
   - When `FIREBASE_ADMIN_REVOCATION_ENABLED=true`, enforces `verifyIdTokenWithRevocation(token)` and returns explicit HTTP errors:
     - `401 FIREBASE_TOKEN_REVOKED`
     - `401 FIREBASE_TOKEN_EXPIRED`
     - `503 FIREBASE_REVOCATION_CHECK_UNAVAILABLE` (fails closed — never bypasses revocation checking)
     - `401 FIREBASE_AUTH_REQUIRED` (including `uid` subject mismatch)
4. **Safe takeover & reauthentication sequence (`server/src/services/deviceSessionService.ts`, `client/src/services/deviceSessionApi.ts`, `client/src/components/auth/DashboardAccessGate.tsx`):**
   - Because Firebase `revokeRefreshTokens(uid)` invalidates **all** pre-revocation tokens for that user—including the requesting device's own ID token—takeover now returns `reauthRequired: true` and `SESSION_TAKEOVER_REAUTH_MESSAGE` whenever refresh tokens were revoked.
   - Previous device is immediately superseded (`409 SESSION_SUPERSEDED`) and its token is revoked (`401 FIREBASE_TOKEN_REVOKED`).
   - On the frontend, `DashboardAccessGate.tsx` checks `outcome.reauthRequired`, calls `signOutFromFirebase()`, **preserves `rd_device_session_id` in `localStorage`**, clears the takeover screen, and prompts the user to sign in once more to receive a fresh post-revocation token (`iat >= tokensValidAfterTime`), which immediately claims `ACTIVE_SAME_DEVICE`.
5. **Diagnostics alignment (`server/src/config/index.ts`):**
   - `getServerSecurityDiagnostics().firebaseAdminRevocationConfigured` now delegates directly to `firebaseAdminService.isRevocationConfigured()`.

---

## 2. Automated Verification Matrix

Command executed:
```bash
npm --workspace=@rd-dashboard/server exec -- tsx --test src/services/deviceSessionService.test.ts src/services/firebaseAdminService.test.ts src/services/supabaseCapabilitiesProbe.test.ts src/middleware/roleAccess.test.ts
```
Result: **`27/27 PASS`** (included in `npm test`, `0` failed, `0` skipped).

| Check | Status | Evidence |
| --- | --- | --- |
| `firebase-admin` installed & resolvable in `@rd-dashboard/server` | `PASS` | `server/package.json` `^14.7.0`, `package-lock.json` `14.7.0`, unit test #14 |
| Revocation disabled by default fails closed (`ADMIN_SDK_NOT_CONFIGURED`) | `PASS` | `firebaseAdminService.test.ts` #15 (SDK loader never invoked) |
| Missing ADC / no credential source fails closed (`CREDENTIALS_UNAVAILABLE`) | `PASS` | `firebaseAdminService.test.ts` #16 |
| Credential `project_id` mismatch fails closed (`PROJECT_MISMATCH`) | `PASS` | `firebaseAdminService.test.ts` #17 |
| Firebase Admin initialization failure fails closed (`INIT_FAILED`) | `PASS` | `firebaseAdminService.test.ts` #18 |
| Successful revocation & revocation error fail-closed behavior | `PASS` | `firebaseAdminService.test.ts` #19 |
| Explicit workload-identity opt-in mode | `PASS` | `firebaseAdminService.test.ts` #20 |
| `checkRevoked=true` rejects revoked (`401`), expired (`401`), mismatch (`401`), unavailable (`503`) | `PASS` | `firebaseAdminService.test.ts` #21 |
| End-to-end takeover → revocation → old device rejected → new device pre-takeover token rejected → fresh sign-in re-claims `ACTIVE_SAME_DEVICE` | `PASS` | `firebaseAdminService.test.ts` #22 |
| Immediate & delayed multi-hop takeover idempotency (in-memory registry) | `PASS` | `deviceSessionService.test.ts` #6, #12; `firebaseAdminService.test.ts` #22 |
| Fail-closed production store (no silent in-memory fallback) | `PASS` | `deviceSessionService.test.ts` #10, #13; `firebaseAdminService.test.ts` #22 |
| `SupabaseDeviceSessionStore` restart persistence & `503` error mapping | `PASS` | `deviceSessionService.test.ts` #9, #11 |
| No secrets/service-role keys leaked into `client/dist` | `PASS` | `node scripts/security-audit-gate.mjs` (`88` files, `0` violations) |

---

## 3. Staging & Live Firebase Verification Matrix

| Check | Status | Reason / Evidence |
| --- | --- | --- |
| Firebase Auth Emulator execution | `BLOCKED` | `firebase` CLI `15.39.0` is present, but `java` / `javac` are not installed in this container |
| Real staging admin sign-in & role enforcement | `NOT RUN` | No authorized staging Firebase test credentials configured in workspace |
| Real staging staff sign-in & role enforcement | `NOT RUN` | No authorized staging Firebase test credentials configured in workspace |
| Inactive / unlisted account rejection (live Auth) | `NOT RUN` | No authorized staging Firebase test credentials configured in workspace |
| Real staging single-device claim, heartbeat, conflict | `NOT RUN` | No staging backend + Supabase + Firebase Auth runtime available |
| Real staging approved takeover + `revokeRefreshTokens()` | `NOT RUN` | No ADC / `roles/firebaseauth.admin` credentials configured |
| Real staging previous-device revoked token rejection | `NOT RUN` | Requires real staging takeover + revocation test |
| Real staging new-device reauthentication & claim | `NOT RUN` | Requires real staging Firebase Auth account |
| Real staging sign-out and subsequent login | `NOT RUN` | Requires real staging Firebase Auth account |

---

## 4. Known Limitations & Notes

1. **Multi-hop idempotency on `SupabaseDeviceSessionStore`:** When a device retries an identical `idempotencyKey` while still active, `checkOrClaim` returns `ACTIVE_SAME_DEVICE` and skips re-revocation. If a *third* device has already superseded it, `checkOrClaim` returns `CONFLICT` before reaching `rd_backend_takeover_staff_session`, so a future tiny optimization can add a read-only receipt check RPC if multi-hop retries under network loss become frequent.
2. **Pre-existing server transitive dependency advisories:** `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high` reported `8` pre-existing advisories in `body-parser`, `engine.io`, `proxy-addr`, `qs`, `semver`, `websocket-driver`, `ws`, and `socket.io-adapter` (`0` flagged directly on `firebase-admin`). Deliberately left untouched in Phase 7 to avoid unrequested breaking upgrades.
3. **Production safety preserved:** `FIREBASE_ADMIN_REVOCATION_ENABLED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, and `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` remain unchanged.
