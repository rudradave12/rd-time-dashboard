# Login Authentication Incident Resolution Report

**Incident:** Staff/Admin sign-in screen displaying `"Could not verify your account role with the server. Please try again."`  
**Date:** 2026-12-25  
**Target Firebase Project:** `rd-time-management-web`  
**Target Supabase Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`)  
**Authoritative Role Source:** `rd_internal.firebase_staff_allowlist` via `public.rd_get_current_firebase_role()`  
**Final Status:** **`CODE FIXED — REAL STAGING VERIFICATION PENDING`**

---

## 1. Original Failure Symptom

After submitting email and password on `/login`, the sign-in screen showed:

> `"Could not verify your account role with the server. Please try again."` (`ROLE_CHECK_FAILED_MESSAGE`)

Users could not enter the dashboard. Note that when `public.rd_get_current_firebase_role()` succeeds and returns `NULL` (an unlisted UID), the UI displays `UNAUTHORIZED_ACCOUNT_MESSAGE` (`"This account is not approved for RD Game Zone dashboard access. Contact an administrator."`), **not** `ROLE_CHECK_FAILED_MESSAGE`. Therefore, the RPC call was either failing with a PostgREST/HTTP error (such as `401 42501`, `401 PGRST301`, `401 PGRST303`, missing schema/RPC, or `5xx`) or throwing a network/timeout exception.

---

## 2. Exact Root Causes Identified

### Root Cause 1 — Concurrent Sign-In Race Condition & Dropped ID Token (Client)
In `client/src/components/auth/DashboardAccessGate.tsx`:
- `handleSignIn()` called `signInWithFirebaseEmailPassword()` (triggering Firebase `onIdTokenChanged`) and then `getFirebaseIdTokenResult(true)` (triggering `onIdTokenChanged` a second time).
- Both `handleUserChange()` and `handleSignIn()` called `resolveVerifiedFirebaseAccountRole()` concurrently while **discarding `tokenResult.token`** instead of forwarding the explicit verified ID token.
- If an overlapping `handleUserChange()` call exited early and triggered `signOutFromFirebase()`, subsequent `supabase.rpc()` calls read `firebaseAuth.currentUser === null` and sent no `Authorization` header. PostgREST returned `401 {"code":"42501","message":"permission denied for function rd_get_current_firebase_role"}`, which mapped directly to `ROLE_CHECK_FAILED_MESSAGE`.

### Root Cause 2 — Opaque Error Swallowing (Client & Server)
- In `client/src/services/staffRoleService.ts`, PostgREST error codes, HTTP status codes, timeouts, and network errors were collapsed into generic `ROLE_CHECK_FAILED_MESSAGE` with no sanitized diagnostic output and no single retry on expired/clock-skewed tokens (`PGRST303`).
- In `server/src/middleware/dashboardAccess.ts`, `resolveVerifiedFirebaseAccountRole()` returned `null` for both allowlist denials and backend/config/network outages, causing `verifyAuthorizedFirebaseUserDetailed()` and `requireDashboardAccess()` to return a misleading `403 ROLE_UNAUTHORIZED` instead of `503 ROLE_VERIFICATION_UNAVAILABLE` during outages.

### Environment & Backend Observation (Device Sessions & Dev Proxy)
- `client/src/services/deviceSessionApi.ts` issues relative `fetch('/api/auth/session/...')` requests.
- `client/vite.config.ts` has no `/api` dev proxy, so `http://localhost:3000/api/health`, `/api/ready`, and `/api/auth/status` return the Vite SPA fallback (`200 text/html`) in standalone Vite dev mode.
- No `VITE_API_BASE_URL` override is currently configured. Persistent device-session enforcement remains strictly enabled and fail-closed.

---

## 3. Files Modified & Summary of Changes

1. **`client/src/services/supabase.ts`**
   - Exported `getSupabaseUrl()` and `getSupabasePublishableKey()` helpers alongside `isSupabaseConfigured()`.
2. **`client/src/services/staffRoleModel.ts`**
   - Preserved all existing exports (`parseVerifiedAccountRole`, `getVerifiedRoleLabel`, `UNAUTHORIZED_ACCOUNT_MESSAGE`, `ROLE_CHECK_FAILED_MESSAGE`).
   - Added `RoleVerificationErrorCode`, `INACTIVE_ACCOUNT_MESSAGE`, and optional diagnostic metadata (`code`, `httpStatus`, `backendCode`, `retryable`) on `RoleResolutionResult`.
   - Added `classifyRoleVerificationError(error, httpStatus)` mapping `SUPABASE_NOT_CONFIGURED`, `AUTH_TOKEN_MISSING`, `PGRST303` (retryable token expiry/clock skew), `PGRST301` (non-retryable invalid JWT/signature/issuer/audience), `42501` (permission denied), `PGRST202`/`42883`/`42P01`/`42703` (schema/RPC missing), `NETWORK_ERROR`/timeout, `429`/`5xx`/`PGRST000–003` (server unavailable), and fallback `ROLE_CHECK_FAILED`.
   - Added `classifyFirebaseSignInError(reason)` covering `auth/invalid-email`, `auth/invalid-credential`, `auth/wrong-password`, `auth/user-not-found`, `auth/user-disabled`, `auth/too-many-requests`, `auth/network-request-failed`, `auth/user-token-expired`, `auth/id-token-expired`, and `auth/id-token-revoked`.
   - Added pure, runtime-agnostic `resolveVerifiedAccountRoleFromRpc(args)` calling `${supabaseUrl}/rest/v1/rpc/rd_get_current_firebase_role` directly via `fetch` with `apikey` + explicit `Authorization: Bearer ${idToken}`, empty `{}` body, `12s` `AbortController` timeout, fail-closed `{ active: false }` and `null`/unknown role handling, **at most one retry** with a refreshed token on retryable `TOKEN_INVALID_OR_EXPIRED` (`PGRST303`), and sanitized diagnostic logging (never logs tokens, keys, emails, passwords, or UIDs).
3. **`client/src/services/staffRoleService.ts`**
   - Updated `resolveVerifiedFirebaseAccountRole(options?)` to forward an explicit `idToken` (and optional `refreshToken`) to `resolveVerifiedAccountRoleFromRpc()` while preserving the DEV fixture path when `!isSupabaseConfigured()`.
4. **`client/src/components/auth/DashboardAccessGate.tsx`**
   - Added `signInInProgressRef` guard so `onIdTokenChanged` skips overlapping role checks and premature `signOutFromFirebase()` calls while `handleSignIn()` owns the sign-in and force-refresh flow.
   - Forwarded `{ idToken: tokenResult.token, refreshToken: () => getFirebaseIdToken(true) }` in both `handleUserChange()` and `handleSignIn()`.
   - Switched `signInErrorMessage(reason)` to `classifyFirebaseSignInError(reason)`.
   - Preserved `pendingReauthMessageRef` handling, login screen design/branding, and zero references to `app_role`.
5. **`server/src/middleware/dashboardAccess.ts`**
   - Added `resolveVerifiedFirebaseAccountRoleDetailed(firebaseIdToken, deps?)` returning `AUTHORIZED` | `UNAUTHORIZED` | `UNAVAILABLE` with a `10s` timeout and sanitized `[Auth Role Verification]` logging (never logs tokens, keys, emails, or UIDs).
   - Preserved `resolveVerifiedFirebaseAccountRole()` wrapper returning `Promise<UserRole | null>`.
   - Updated `verifyAuthorizedFirebaseUserDetailed()` and `requireDashboardAccess()` to return HTTP `503 ROLE_VERIFICATION_UNAVAILABLE` on backend/config/network outages instead of misleading `403 ROLE_UNAUTHORIZED`, remaining strictly fail-closed.
6. **Unit Tests Updated**
   - `client/src/services/staffRoleService.test.ts`
   - `server/src/middleware/roleAccess.test.ts`

---

## 4. Verification Matrix (Live Read-Only vs. Mocked vs. Not Run)

| Check | Mode | Result | Notes |
| --- | --- | --- | --- |
| Firebase Auth Email/Password endpoint reachability | **Live read-only** | PASS | `accounts:signInWithPassword` with invalid test email returned HTTP `400 INVALID_LOGIN_CREDENTIALS` |
| Live `/login` UI render & invalid submit in Chromium | **Live browser** | PASS | Zero console errors on load; invalid credentials showed `"Incorrect email or password."` alert |
| Supabase `rd_get_current_firebase_role` (no auth) | **Live read-only** | PASS | HTTP `401 {"code":"42501","message":"permission denied for function rd_get_current_firebase_role"}` — exists & revoked from `anon` |
| Supabase `rd_get_current_firebase_role` (malformed JWT) | **Live read-only** | PASS | HTTP `401 {"code":"PGRST301","message":"JWT cryptographic operation failed"}` — JWT verification active |
| Supabase `is_rd_firebase_staff` / `is_rd_firebase_admin` (no auth) | **Live read-only** | PASS | HTTP `401 42501` — revoked from `anon` |
| `supabase/config.toml` third-party Firebase config | **Repo config** | Verified | `project_id = "dlswlqfmxmcbqtdzsfjf"`, `[auth.third_party.firebase] enabled = true, project_id = "rd-time-management-web"` |
| `compile_applet` & `lint_applet` (`tsc --noEmit`) | **Local build** | PASS | Zero TypeScript or bundler errors |
| `npm run build:legacy` (`shared`, `database`, `server`, `client`) | **Local build** | PASS | All 4 workspaces built cleanly (`client/dist` built in 21.32s) |
| `node scripts/security-audit-gate.mjs` | **Security gate** | PASS | 94 files scanned, 0 violations, 0 sourcemaps, 0 private/service keys |
| Client TS unit tests (`scripts/run-ts-unit-tests.mjs`) | **Mocked / unit** | PASS | **269 / 269 passed**, 0 failed |
| Server unit tests (`roleAccess`, `deviceSessionService`, `firebaseAdminService`, `supabaseCapabilitiesProbe`) | **Mocked / unit** | PASS | **30 / 30 passed**, 0 failed |
| Full `npm test` suite | **Local test** | PASS | Exit code `0` |
| Staged migration SHA-256 & `.env.example` safety flags | **Integrity check** | PASS | All 3 checksums & 3 `=false` safety flags unchanged |
| `scripts/test-routing-and-auth-architecture.mjs` | **Static check** | 14/17 | Auth integrity check **PASS** (zero `app_role`); 3 pre-existing unrelated assertions (`sw.js` v8 string, `/tv-display`, `/settings/food-menu`) |
| Real Firebase Admin/Staff login with valid ID token against `dlswlqfmxmcbqtdzsfjf` | **Live staging** | **NOT RUN** | No staging credentials, `DATABASE_URL`, `SUPABASE_SECRET_KEY`, or ADC available in this container |
| Persistent device-session claim/takeover/revocation against live staging | **Live staging** | **NOT RUN** | Requires authorized backend + staging Supabase + Firebase Admin ADC |

---

## 5. Preserved Security Invariants & Checksums

- **Zero weakening/bypasses:** Firebase Auth, allowlist role checks (`admin`/`staff` only), RLS, and persistent device-session enforcement remain fail-closed. No hardcoded admin emails, no auto-created admins, no secret/token/UID logging.
- **Unchanged `.env.example` safety flags:**
  - `FIREBASE_ADMIN_REVOCATION_ENABLED=false`
  - `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`
  - `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`
- **Unchanged staged migration SHA-256 checksums:**
  - `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` — `20261226010000_rd_persistent_device_sessions.sql`
  - `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` — `20261226020000_rd_pos_wallet_split_receivables.sql`
  - `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` — `20261226030000_rd_security_definer_search_path_hardening.sql`

---

## 6. Remaining Operator Verification Steps (Live Supabase & Staging)

Before changing status to `FIXED AND VERIFIED — REAL STAGING LOGIN SUCCESSFUL`, an authorized operator must confirm on live Supabase (`dlswlqfmxmcbqtdzsfjf`) and staging:

1. **Third-Party Firebase Auth settings:** Confirm in the live Supabase dashboard that Third-Party Auth for Firebase is enabled with exact project ID `rd-time-management-web` (matching `iss`/`aud` claims in issued ID tokens).
2. **Allowlist contents & schema:** Confirm `rd_internal.firebase_staff_allowlist` contains active rows for the authorized admin/staff Firebase UIDs with exact roles `'admin'` or `'staff'`.
3. **RPC definition & ACLs:** Inspect `public.rd_get_current_firebase_role()` body, `SECURITY DEFINER`, `search_path`, owner privileges, `GRANT EXECUTE` to `authenticated`, and `REVOKE` from `anon`/`PUBLIC`.
4. **End-to-end staging sign-in:** Sign in with real staging admin and staff accounts (no credentials pasted into chat) and confirm:
   - Role resolves cleanly to `admin` / `staff`.
   - Unlisted/inactive accounts are denied cleanly without bypass.
   - If the browser still reports an error, check the sanitized `[Auth Role Check]` console warning (`category`, `httpStatus`, `backendCode`, `attempt`) to pinpoint the exact live server response without logging tokens.
5. **Local dev `/api` proxy (optional):** If testing persistent device sessions against a local Express server via Vite dev (`localhost:3000`), configure a `server.proxy` rule for `/api` in `client/vite.config.ts` or run behind the production reverse proxy.

---

## 7. Follow-Up Investigation — Screenshot Confirmed Exact `42501` Permission Denied

A follow-up login attempt screenshot showed:

> `"Account role verification was denied by the server. Please sign in again or contact an administrator."`

Because this exact message only fires when `classifyRoleVerificationError()` matches PostgreSQL `42501` / `"permission denied"`, this confirms:
1. Firebase email/password authentication **succeeded**.
2. The Firebase token passed `hasAuthenticatedFirebaseClaim(tokenResult.claims)` (`claims.role === 'authenticated'`).
3. Live Supabase (`dlswlqfmxmcbqtdzsfjf.supabase.co`) **returned HTTP `401`/`403` with `code: "42501"`** on `POST /rest/v1/rpc/rd_get_current_firebase_role`.
   - Typical live causes: missing `GRANT EXECUTE ON FUNCTION public.rd_get_current_firebase_role() TO authenticated`, missing `SECURITY DEFINER` / `owner` access to `rd_internal`, or PostgREST executing the call without the `authenticated` role mapping.

### Additional Code Remediation Applied
- **Safe allowlist-backed fallback (`client/src/services/staffRoleModel.ts`, `server/src/middleware/dashboardAccess.ts`):** Strictly when `public.rd_get_current_firebase_role()` returns `42501`, the resolver now checks the two other authoritative allowlist-backed RPCs (`public.is_rd_firebase_admin()` → `'admin'`, then `public.is_rd_firebase_staff()` → `'staff'`). If both succeed and return `false`, access is denied as `ACCOUNT_NOT_AUTHORIZED`. If they also fail with `42501`, access fails closed with `PERMISSION_DENIED`.
- **Non-sensitive diagnostic tag (`Ref: 42501 · ...`):** Identifies the failing privilege layer (`role_rpc`, `admin_rpc`, `staff_rpc`, `schema`, `table`, `uid_helper`, `rpc`, or `auth`) without exposing SQL, table names, UIDs, or tokens.
- **Supabase SQL Inspection & Forward-Repair Guide:** Added `docs/supabase-fix-role-rpc-42501.sql` containing:
  - Section 1 (read-only): checks `prosecdef`, `proconfig`, `owner_role`, `anon`/`authenticated`/`service_role` execute grants, `rd_internal` schema grants, and aggregate allowlist counts.
  - Section 2 (commented least-privilege repair): restores `SECURITY DEFINER`, `SET search_path = ''`, `REVOKE ... FROM PUBLIC, anon`, `GRANT EXECUTE ... TO authenticated, service_role`, and `NOTIFY pgrst, 'reload schema'`.

**Note:** Live Supabase database execution (`dlswlqfmxmcbqtdzsfjf`) cannot be performed from this container because no database URL, Supabase CLI session, or `service_role` key exists here. Run Section 1 of `docs/supabase-fix-role-rpc-42501.sql` in the Supabase SQL Editor to confirm and repair any privilege gap directly.

