# RD GAME ZONE — Supabase `rd_internal` Schema Permission Fix Report

**Date:** 2026-12-25  
**Target Supabase Project:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`)  
**Target Firebase Project:** `rd-time-management-web`  
**Recorded Production Migration:** `20261225153010_grant_authenticated_usage_rd_internal` (`supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql`)  
**Production Application Status:** **ALREADY APPLIED TO PRODUCTION — DO NOT REAPPLY**  
**Final Result:** **`APPLIED IN PRODUCTION, RECORDED IN REPOSITORY & ISOLATED TESTS PASSED`**

---

## 1. Confirmed Production Error Evidence

Production PostgreSQL logs on `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`) confirmed repeated:

```text
ERROR: permission denied for schema rd_internal
SQLSTATE: 42501
```

Failing public wrapper functions (both running as **`SECURITY INVOKER`** in live production):
- `public.rd_get_current_firebase_role()` → calls `rd_internal.current_firebase_account_role()`
- `public.is_rd_firebase_admin()` → calls `rd_internal.is_rd_firebase_admin()`

Confirmed live privilege inventory:

| Permission / Setting | Current Production State |
| --- | --- |
| `authenticated` `USAGE` on `rd_internal` | **Missing** (root cause) |
| `service_role` `USAGE` on `rd_internal` | Present |
| `anon` `USAGE` on `rd_internal` | Missing |
| `authenticated` `SELECT` on `rd_internal.firebase_staff_allowlist` | Missing |
| `anon` `SELECT` on `rd_internal.firebase_staff_allowlist` | Missing |
| `service_role` `SELECT` on `rd_internal.firebase_staff_allowlist` | Missing (documented; unchanged by this fix) |
| `rd_internal.firebase_staff_allowlist` RLS | Enabled |
| `rd_internal.firebase_staff_allowlist` RLS policies | None |
| Internal `rd_internal.*` helpers | `SECURITY DEFINER`, `SET search_path = ''`, `EXECUTE` granted to `authenticated` |

---

## 2. Exact Root Cause & PostgREST Exposure Check

### Root Cause
Because `public.rd_get_current_firebase_role()` and `public.is_rd_firebase_admin()` execute with **`SECURITY INVOKER`** privileges, PostgreSQL evaluates schema `USAGE` on `rd_internal` as the calling role (`authenticated`) *before* entering the `SECURITY DEFINER` internal helper. Because `authenticated` lacks `USAGE` on schema `rd_internal`, every role-verification call fails immediately with `SQLSTATE 42501: permission denied for schema rd_internal`.

### Data API / PostgREST Exposure Verification (Live Read-Only Probe)
Verified directly against `https://dlswlqfmxmcbqtdzsfjf.supabase.co/rest/v1/`:
- `GET /rest/v1/firebase_staff_allowlist` with `Accept-Profile: rd_internal` → HTTP `406 {"code":"PGRST106","hint":"Only the following schemas are exposed: public, graphql_public","message":"Invalid schema: rd_internal"}`
- `POST /rest/v1/rpc/current_firebase_account_role` with `Content-Profile: rd_internal` → HTTP `406 {"code":"PGRST106","hint":"Only the following schemas are exposed: public, graphql_public","message":"Invalid schema: rd_internal"}`
- `POST /rest/v1/rpc/is_rd_firebase_admin` (no auth) → HTTP `401 42501`
- `POST /rest/v1/rpc/is_rd_firebase_staff` (no auth) → HTTP `401 42501`

**Confirmed:** `rd_internal` is **not** exposed through the Supabase Data API.

---

## 3. Codebase Call-Path Audit

- **`client/src/services/firebase.ts`**: Initializes Firebase Auth/Firestore (`rd-time-management-web`) and returns the ID token via `getFirebaseIdToken` / `getFirebaseIdTokenResult`. Zero Supabase/Postgres queries.
- **`client/src/components/auth/DashboardAccessGate.tsx`**: Checks `!user.isAnonymous` and `claims.role === 'authenticated'`, suppresses duplicate concurrent `onIdTokenChanged` checks via `signInInProgressRef`, calls `resolveVerifiedFirebaseAccountRole({ idToken, refreshToken })` once per sign-in, then calls `checkOrClaimDeviceSession(idToken)`.
- **`client/src/services/staffRoleService.ts` & `client/src/services/staffRoleModel.ts`**: Calls `POST /rest/v1/rpc/rd_get_current_firebase_role` directly with explicit `Authorization: Bearer <token>` (plus strictly fail-closed fallback to `public.is_rd_firebase_admin()` / `public.is_rd_firebase_staff()` only on `42501`). Zero direct `rd_internal` or `firebase_staff_allowlist` queries.
- **`client/src/services/api.ts`**: Calls only public RPCs (`rd_auto_end_midnight_sessions`, `rd_mark_due_bookings_ready`, `rd_staff_dashboard_snapshot`, `rd_apply_mutation`). Zero direct `rd_internal` queries.
- **`client/src/services/staffProfileService.ts` & `client/src/hooks/useStaffProfile.ts`**: Reads/writes editable profile data in Firestore `/users/{uid}` and displays the already-verified role from `StaffAuthRoleContext`. Zero allowlist queries.
- **`server/src/middleware/auth.ts`**: Reads server-verified `req.userRole` only; never queries `rd_internal`.
- **`server/src/middleware/dashboardAccess.ts`**: Calls public RPC `public.rd_get_current_firebase_role()` (fallback `is_rd_firebase_admin` / `is_rd_firebase_staff` only on `42501`). Zero direct `rd_internal` queries.

**Result:** No frontend or backend path directly queries `rd_internal.firebase_staff_allowlist`. Every role check relies on the public wrapper functions in `public`.

---

## 4. Recorded Production Migration

- **Supabase migration history entry:** `20261225153010_grant_authenticated_usage_rd_internal`
- **Repository source file:** `supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql`
- **Chronological placement:** Sorts cleanly between `20261225102703_rd_food_menu_catalog_empty_search_path_20261225.sql` (applied) and `20261226010000_rd_persistent_device_sessions.sql` (staged).
- **Status:** **ALREADY APPLIED TO PRODUCTION (`rd-time-webapp`, `dlswlqfmxmcbqtdzsfjf`) — DO NOT REAPPLY.**

Exact SQL recorded in `supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql`:

```sql
-- Allow authenticated callers to execute the existing public Firebase role wrappers.
-- This grants schema USAGE only. It does not grant table access or CREATE.
GRANT USAGE ON SCHEMA rd_internal TO authenticated;
```

### Strict Privilege Compliance Check
- `GRANT USAGE` to `anon`? **No**
- `GRANT CREATE` to `authenticated`? **No**
- `GRANT SELECT` on `rd_internal.firebase_staff_allowlist`? **No**
- Public table-access policies added? **No**
- Grants to `PUBLIC`? **No**
- `rd_internal` exposed through Data API? **No** (verified HTTP `406 PGRST106`)
- RLS weakened? **No** (`relrowsecurity = true`, `relforcerowsecurity = true`, `0` policies)
- `SECURITY DEFINER` / `search_path = ''` removed? **No**
- JWT `iss`/`aud`/`sub`/role verification changed? **No**
- `service_role` privileges changed? **No** (note: `service_role` still lacks direct `SELECT` on `firebase_staff_allowlist` in production; intentionally untouched to keep this migration strictly scoped)

---

## 5. Files Modified / Created

- **Created:** `supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql` — exact local migration record matching production Supabase migration history (`20261225153010_grant_authenticated_usage_rd_internal`).
- **Updated:** `scripts/test-rd-internal-schema-usage.mjs` — reads and executes `supabase/migrations/20261225153010_grant_authenticated_usage_rd_internal.sql` directly on a disposable PostgreSQL 17 cluster.
- **Updated:** `docs/login-supabase-schema-permission-fix.md` (this report).
- **Existing historical & staged migrations:** Zero edits to any previously existing migration file.

---

## 6. Validation & Regression Test Results

| Suite / Command | Environment | Result | Details |
| --- | --- | --- | --- |
| `node scripts/test-rd-internal-schema-usage.mjs` | **Genuine PostgreSQL 17.12** (disposable local cluster) | **PASS — 21/21** | Reproduced `42501 permission denied for schema rd_internal` on all 3 public wrappers pre-fix; post-fix verified `USAGE=t`, `CREATE=f`, `anon=f`, `PUBLIC=f`, `service_role` unchanged (`USAGE=t`, allowlist `SELECT=f`), direct allowlist `SELECT` denied (`42501`), RLS+FORCE RLS+0 policies, 4 internal helpers `SECURITY DEFINER` + `search_path=""`, and all 10 role/claim checks (admin, staff, unknown, inactive, wrong issuer, wrong audience, missing UID, anonymous provider, invalid role claim, `anon` wrapper denial). |
| `npm run test:postgres17` | **Genuine PostgreSQL 17.12** (disposable local cluster) | **PASS — 16/16** | All 3 staged `20261226*` migrations, historical record preservation, device-session concurrency, Wallet+Split invariants, and security hardening passed. |
| `npm test` | Local test runner | **PASS** (exit `0`) | All client TS unit tests, server tests, security gate, and regression suites passed. |
| `npm run build:legacy` | Local build | **PASS** | Built `shared`, `database`, `server`, and `client`. |
| `compile_applet` & `lint_applet` (`tsc --noEmit`) | Local TypeScript / Vite | **PASS** | Zero errors. |
| `node scripts/security-audit-gate.mjs` | Production bundle audit | **PASS** | 94 files checked, 0 violations. |
| Real staging/production Firebase login with valid ID token | Live Supabase `dlswlqfmxmcbqtdzsfjf` | **NOT RUN** | Migration has not been applied to production; no staging credentials or DB admin connection in this container. |

---

## 7. Preserved Safety Flags & Migration Checksums

- `FIREBASE_ADMIN_REVOCATION_ENABLED=false` (unchanged)
- `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false` (unchanged)
- `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` (unchanged)
- Staged migration SHA-256 checksums (all unchanged):
  - `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` — `20261226010000_rd_persistent_device_sessions.sql`
  - `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` — `20261226020000_rd_pos_wallet_split_receivables.sql`
  - `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` — `20261226030000_rd_security_definer_search_path_hardening.sql`

---

## 8. Production Application & Post-Apply Verification

1. **Recorded as applied:** Migration `20261225153010_grant_authenticated_usage_rd_internal` has already been applied successfully to `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`). Do **not** reapply it or create a duplicate migration.
2. **Post-apply live safety probe (read-only from this workspace):**
   - `rd_internal` remains unexposed via PostgREST Data API (`406 PGRST106`; only `public, graphql_public` exposed).
   - Unauthenticated (`anon`) access to `public.rd_get_current_firebase_role()`, `public.is_rd_firebase_admin()`, and `public.is_rd_firebase_staff()` remains denied (`401 42501`).
   - Isolated PostgreSQL 17.12 verification executed the exact recorded migration file and confirmed: `authenticated` has `USAGE=t` and `CREATE=f`, `anon` and `PUBLIC` have `USAGE=f`/`CREATE=f`, direct `SELECT` on `rd_internal.firebase_staff_allowlist` stays denied (`42501`), RLS + `FORCE RLS` + `0` policies remain intact, and `service_role` privileges are unchanged.
3. **Remaining operator note:** This workspace container has no live production Firebase credentials or PostgreSQL admin connection, so direct operator confirmation of clean production login + absence of new `42501: permission denied for schema rd_internal` log entries in Supabase should be retained alongside the migration record.
4. **Do not apply staged `20261226*` migrations** as part of this record-keeping step; all three checksums remain unchanged.
