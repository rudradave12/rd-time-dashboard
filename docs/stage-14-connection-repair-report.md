# Stage 14 — Integration Connection Audit & Repair Report

**Timestamp (IST / UTC):** `2027-01-02 16:35 IST` (`2027-01-02T11:05Z`)  
**Repository:** `rudradave12/rd-time-dashboard` (`main` @ `5979d43e0d26f6e5bf9a4cf3e301c1d83a40216e49e2431d7ec934b14c7c0994`, merged PR `#5`)  

> **Status Summary:** **Stage C is NOT READY TO RESUME.** All repository repairs (`19` files) are reviewed, merged via PR `#5`, and cross-verified across `main` (`5979d43e`) and all `14/14` isolated PostgreSQL `17.10` suites (`failed=0`). Live services are online and untouched (`81` migrations, `v5`/`v7` Edge Functions, `a0c70052` Pages deploy), while two operator-owned prerequisites remain open: `RD_CUTOVER_PG_URL` and the Supabase Dashboard `storage.objects` `DELETE` policy split for `rd-member-avatars`.

---

## 1. End-to-End Connection Matrix

Allowed states: `CONNECTED AND VERIFIED`, `REPAIRED AND VERIFIED`, `REQUIRES OPERATOR ACTION`, `FAILED`.

| Integration | Required Configuration | Previous Status | Problem Identified | Repair Performed | Cross-Verified Live Result | Final Connection State |
|---|---|---|---|---|---|---|
| **Supabase (`dlswlqfmxmcbqtdzsfjf` — REST / Auth / DB / Schemas)** | Root URL `https://dlswlqfmxmcbqtdzsfjf.supabase.co`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `rd_internal` `USAGE` grant | Broken locally for direct `.env` REST calls (`404`) & local `server/` (`UNCONFIGURED`) | `.env` pointed `VITE_SUPABASE_URL` to `/rest/v1/` and omitted `SUPABASE_URL` & `SUPABASE_PUBLISHABLE_KEY`; `server/` lacked `/rest/v1/` stripping. | Normalized `.env` locally (gitignored/unstaged, keeping `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` unset locally so `roleAccess.test.ts` stays hermetic); normalized `/rest/v1/` in `server/src/config/index.ts`, `deviceSessionService.ts`, and `supabaseCapabilitiesProbe.ts` (merged via PR `#5`). | `POST /rest/v1/rpc/get_public_display` -> `HTTP 200`; `GET /auth/v1/settings` -> `HTTP 200`; server probe `DEVICE_READY: READY` (`WALLET_SPLIT_READY: DISABLED_BY_FLAG` expected locally while Cloudflare prod has `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=true`); SQL checks: `auth_has_rd_internal_usage=true`, `anon_has_rd_internal_usage=false`, `auth_has_allowlist_select=false`. | **`REPAIRED AND VERIFIED`** |
| **PostgreSQL Admin Cutover Connection (`RD_CUTOVER_PG_URL`)** | Privileged `postgres://`/`postgresql://` Direct (`5432`) or Session (`5432`) URI with SSL and `supabase_migrations` + DDL privileges | Missing (`False` across Process, User, Machine) | No privileged DB credential exists locally; ephemeral `cli_login_postgres_*` dump role lacks `supabase_migrations` privileges. | Not invented, reset, or substituted. | Re-checked `PROCESS_HAS_RD_CUTOVER_PG_URL=False`, `USER_HAS_RD_CUTOVER_PG_URL=False`, `MACHINE_HAS_RD_CUTOVER_PG_URL=False`. Live DB untouched (`81` migrations, head `20261226172557`). | **`REQUIRES OPERATOR ACTION`** |
| **Firebase (`rd-time-management-web`)** | Active Web App `1:158103083115:web:6c3d11245833952654392e`, Auth API key, `authorizedDomains` (`rd-dashboard-web.pages.dev`), existing Admin SDK SA | Configured | Validated `.env`, `firebase-applet-config.json` fallback, Firebase CLI app list, and Cloudflare Admin SDK config. | None needed. | `npx firebase apps:list` returned `2` web apps (`rd-time-web` `1:158103083115:web:6c3d11245833952654392e` active in `.env`, plus fallback `29976e590fc07c6e54392e`); `accounts:createAuthUri` for `rd-dashboard-web.pages.dev` -> `HTTP 200`; Cloudflare binds `FIREBASE_PROJECT_ID=rd-time-management-web`, `FIREBASE_ADMIN_REVOCATION_ENABLED=true`, and `GOOGLE_SERVICE_ACCOUNT_JSON` (`secret_text`). | **`CONNECTED AND VERIFIED`** |
| **Cloudflare Pages (`rd-dashboard-web`)** | Disconnected Git (`source: null`), encrypted secrets (`GOOGLE_SERVICE_ACCOUNT_JSON`, `SUPABASE_SECRET_KEY`), plain-text Supabase/Firebase/session vars, local Functions build | Project configured; live deploy `a0c70052` predates `functions/` (`uses_functions: false`) | Live `/api/ready` serves `200 text/html` (SPA fallback) until post-Stage-C Wrangler deploy. | Read-only MCP & Wrangler bundle verification; held live deploy behind Stage C/D gate. | Cloudflare MCP: `17` prod env vars (`15` `plain_text` + `2` `secret_text`), `9` preview vars, `source: null`, active deploy `a0c70052` (`2026-12-19`); `GET /` -> `200`, `GET /api/ready` -> `200 (text/html)`; local `functions/` `tsc` `0` & `test-ci-workflow-and-functions-bundle.mjs` `4/4 PASS`. | **`CONNECTED AND VERIFIED`** *(prod bindings & local Functions verified; live deploy gated behind Stage C/D)* |
| **Supabase Edge Functions (`auto-start-bookings`, `google-sheets-backup`) & `pg_cron`** | `EDGE_JOB_SECRET`, `vault.secrets`, active `pg_cron` jobs (`#1`, `#2`) | Active (`v5`, `v7`) | None broken; redeploy gated behind Stage C. | Live auth/method probe + local Edge security tests (`4/4 PASS`). | `auto-start-bookings` (`v5`, `ACTIVE`) & `google-sheets-backup` (`v7`, `ACTIVE`): `GET -> 405`, unauth `POST -> 401`; `cron.job` `#1` (`* * * * *`) & `#2` (`*/5 * * * *`) `active: true`; latest `net._http_response` `status_code=200` (`2027-01-02T11:01:00Z`). | **`CONNECTED AND VERIFIED`** *(Stage D redeploy gated behind Stage C)* |
| **Supabase Storage (`rd-member-avatars`)** | Private bucket (`public: false`), `SELECT`/`INSERT`/`UPDATE` policies, split `DELETE` (`rd_wallet_avatar_staff_draft_delete` + `rd_wallet_avatar_admin_delete`) | Bucket reachable; broad `rd_wallet_avatar_staff_delete` active | `storage.objects` is owned by `supabase_storage_admin` (`postgres_has_storage_admin=false`); re-checked browser Dashboard automation (`657c3f29`) at `11:01Z` and received `CHROME_CONNECTION_UNAVAILABLE` (`DevToolsActivePort` missing). | Verified bucket REST & live `pg_policies` vs `20270101180000_rd_conflict_override_and_storage_rbac.sql` (`L2285-2303`). | `GET /storage/v1/bucket/rd-member-avatars` -> `HTTP 200` (`public: false`). Live `pg_policies` shows `SELECT`/`INSERT`/`UPDATE` intact (`rd_wallet_avatar_staff_read/insert/update`), while `DELETE` still has ONLY `rd_wallet_avatar_staff_delete` (`((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff())`); split policies remain absent. | **`REQUIRES OPERATOR ACTION`** *(Supabase Dashboard Storage Policies UI)* |

---

## 2. Storage Policy Comparison vs `20270101180000_rd_conflict_override_and_storage_rbac.sql`

- **Target Migration Spec (`L2285-2303`):**
  - Drop `rd_wallet_avatar_staff_delete` and `rd_member_avatars_staff_delete` on `storage.objects`.
  - Create `rd_wallet_avatar_staff_draft_delete` (`FOR DELETE TO authenticated`): `bucket_id = 'rd-member-avatars' and public.is_rd_firebase_staff() and name like 'drafts/%'`
  - Create `rd_wallet_avatar_admin_delete` (`FOR DELETE TO authenticated`): `bucket_id = 'rd-member-avatars' and public.is_rd_firebase_admin()`
- **Actual Live Policy State (`pg_policies`):**
  - `rd_wallet_avatar_staff_delete` (`DELETE`, `authenticated`): `((bucket_id = 'rd-member-avatars'::text) AND is_rd_firebase_staff())` — **STILL PRESENT**
  - `rd_wallet_avatar_staff_draft_delete` — **ABSENT**
  - `rd_wallet_avatar_admin_delete` — **ABSENT**
  - Preserved non-delete policies: `rd_wallet_avatar_staff_read` (`SELECT`), `rd_wallet_avatar_staff_insert` (`INSERT`), `rd_wallet_avatar_staff_update` (`UPDATE`) — all intact.

---

## 3. PR #5 Diff Review, Validation & Production Non-Mutation Confirmation

- **PR #5 (`https://github.com/rudradave12/rd-time-dashboard/pull/5`) -> `main` (`5979d43e0d26f6e5bf9a4cf3e301c1d83a40216e49e2431d7ec934b14c7c0994`):** Exact `19` approved files (`3` server URL fixes, `1` patch script escape fix, `15` test fixture/type fixes), `git diff --check` exit `0`, zero UI/CSS/business-logic/migration/dependency/secret edits, no duplicate commits or PRs (`PR #5` merged once; automated GitHub CI not configured).
- **Post-Merge Validation on `main` (`5979d43e`):** `npm run lint`, `npx eslint .`, `npm test` (`17/17` suite commands incl. server `30/30`), `npm run build`, `npm run build:legacy`, `npx tsc -p functions/tsconfig.json --noEmit`, `production-cutover-migrations.mjs --verify` (`6/6`), `node --check scripts/patch-operations-board.js`, strict client test TS (`CLIENT_TESTS_REAL_TSC=0`), `SPEC46_TS_TSC=0`, `test-ci-workflow-and-functions-bundle.mjs` (`4/4`), `test-edge-functions-security.mjs` (`4/4`), and T-0 backup verify (`06dbaae9...`) — all **PASS**. Earlier on `fae47e4` lockfile `npm ci` exited `0`, and on the identical `e64fbb77` commit tree all **`14/14` isolated PostgreSQL `17.10` suites PASSED (`failed=0`)**.
- **Production Safety Confirmed:** Live DB (`81` migrations, `20261226172557`, `48` tables, `153` functions, `1,423` sessions, `171` bookings, `5` pos_bills, `13` session_bills, `1` wallet_member, `2` wallet_transactions, `1,884` expiry_job_runs, `84` daily_tokens, `2,746` operational_events, `2,748` backup_events), Edge Functions (`v5`/`v7`), `cron.job`, Cloudflare (`a0c70052`), and T-0 backup `rd-time-webapp-cutover-20270102-1000.enc` remain **100% untouched**.

---

## 4. Exact Remaining Operator Actions Before Stage C

1. **Configure `RD_CUTOVER_PG_URL` in Windows User scope** from Supabase Dashboard -> `dlswlqfmxmcbqtdzsfjf` -> **Connect** using the Direct (`5432`) or Session pooler (`5432`) privileged `postgres` PostgreSQL URI (never `cli_login_postgres_*`, and never print/commit it):
   ```powershell
   [Environment]::SetEnvironmentVariable('RD_CUTOVER_PG_URL', 'postgresql://<USER>:<URL_ENCODED_PASSWORD>@<HOST>:5432/postgres?sslmode=require', 'User')
   ```
   Restart Antigravity after setting it so the running process picks up the variable.
2. **Apply the `storage.objects` `DELETE` policy split in Supabase Dashboard -> `dlswlqfmxmcbqtdzsfjf` -> Storage -> Policies (`rd-member-avatars`):**
   - Remove `rd_wallet_avatar_staff_delete`.
   - Create `rd_wallet_avatar_staff_draft_delete` (`FOR DELETE`, role `authenticated`, USING `bucket_id = 'rd-member-avatars' AND public.is_rd_firebase_staff() AND name LIKE 'drafts/%'`).
   - Create `rd_wallet_avatar_admin_delete` (`FOR DELETE`, role `authenticated`, USING `bucket_id = 'rd-member-avatars' AND public.is_rd_firebase_admin()`).
   - Keep `SELECT`/`INSERT`/`UPDATE` policies intact.
