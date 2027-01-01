# RD TIME DASHBOARD — Final Release Gate Report (Parts 0–9)

**Generated At (UTC / IST):** `2027-01-01T16:15Z` (`2027-01-01 21:45 IST`)  
**Repository:** `https://github.com/rudradave12/rd-time-dashboard`  
**Audited Feature Branch:** `fix/tv-display-settings-and-login-release` (merged `origin/main` `dcf8bfd` via `66d51f6`, PR `#3` OPEN against `main`, UNMERGED)  
**Production Supabase:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, **Free plan**)  
**Production Firebase:** `rd-time-management-web` (`Web App: 1:158103083115:web:6c3d11245833952654392e`)  
**Production Cloudflare Pages:** `rd-dashboard-web` (`https://rd-dashboard-web.pages.dev`, GitHub CI/CD **disabled**, manual Wrangler deploy only)

> **Executive Stage 10 Gate Decision:**
> - **Branch / Codebase / Migration Stack Readiness (`fix/tv-display-settings-and-login-release`):** **PASS — Ready pending operator prerequisites** (`0` failing local/PG17/Emulator/Chromium/Functions tests after Stage 10 edits; `0` runtime npm advisories).
> - **Stage 10 Part I Controlled Cutover Gate (Preflight Step 1):** **BLOCKED — Held before PR #3 merge, production SQL DDL, and Cloudflare deploy** due to 3 operator-only prerequisites: **(1) Live Firebase Console interactive re-auth (`Part F`)**, **(2) Missing Firebase Admin SDK service-account JSON (`GOOGLE_SERVICE_ACCOUNT_JSON`) on Cloudflare Pages (`Part G`)**, and **(3) Docker Desktop absent for containerized Decepticon agents (`Part B`)**.
> - **Current Live Production State (`rd-dashboard-web.pages.dev` + `dlswlqfmxmcbqtdzsfjf`):** **FAIL / HELD UNCHANGED** — Live Supabase remains at `81` migrations (`20261226172557`) and Cloudflare `rd-dashboard-web` still serves `a0c70052` (`uses_functions: false`). `main`, live Supabase, and live Cloudflare deployments were **NOT** modified.

---

## 1–11. Evidence-Based Release Gate Matrix

| # | Gate Area | Status (Branch vs Live) | Empirical Verification & Honest Gaps |
|---|---|---|---|
| **1** | **Live Supabase Configuration (`dlswlqfmxmcbqtdzsfjf`)** | **PASS (Connectivity/Isolation)** / **FAIL (Live Lag)** | Confirmed `48` tables (`42 public` + `6 rd_internal`), `100%` PK + RLS enabled, `0` anon writes, `rd_internal` isolated (`406 PGRST106`), `rd_internal.firebase_staff_allowlist` clean (`2` admin, `1` staff, `0` duplicates), `get_public_display()` returns `HTTP 200` with anonymized fields. **Live lag:** `81` live migrations (`head: 20261226172557`) vs `6` pending branch migrations; `rd_void_session_bill`, `rd_delete_unbilled_session`, and `rd_resolve_member_link_conflict` are not live yet. See [supabase-live-configuration-audit.md](./supabase-live-configuration-audit.md). |
| **2** | **Supabase Free-Plan Security Settings** | **PASS (Available)** / **ACCEPTED RISK (IP Allow)** / **NOT TESTED (Paid-Only)** | **Available & Enabled:** DB SSL `true` (`TLSv1.2+`), RLS on all `48` tables, PostgREST schema allowlist (`public`, `graphql_public`), pooler/statement timeouts (`15` pool size, `8s`/`3s`). **Available but Permissive (`ACCEPTED RISK`):** Network Restrictions `0.0.0.0/0`, `::/0` (required for dynamic Cloudflare Pages Functions & maintainer ISPs; mitigated by TLS + SCRAM + Firebase JWT + RLS). **Paid-Plan Only (`NOT TESTED / N/A`):** Scheduled Auto-Backups, PITR, Leaked Password Protection, Org MFA, Audit Log Retention. Personal Supabase Dashboard TOTP MFA requires interactive operator check. |
| **3** | **Supabase Security Remediation** | **PASS (Branch / PG17)** / **FAIL (Live Pending Apply)** | Audited all `153` functions (`117` `SECURITY DEFINER`). Pending `20261227120000`–`20270101180000` resolve mutable `search_path=""`, close legacy bypass RPCs, enforce anonymous provider rejection, restrict `save_display_profile` & conflict overrides to Admin, add explicit deny-all `USING (false)` policies to all `17` Category A internal tables, and split `storage.objects` `DELETE` (`drafts/` vs admin-only `members/`). **`pg_net` in `public` (`ACCEPTED RISK`):** `extrelocatable=false`, needed by `cron.job #1`. Edge Functions `auto-start-bookings` v5 & `google-sheets-backup` v7 reject unauthenticated requests live (`401`/`405`) with all `12` Edge secrets configured, while repo adds `constantTimeEquals()` pending redeploy. |
| **4** | **Free-Plan Manual Backup & Restore Validation** | **PASS (Native PG17)** / **BLOCKED (`supabase db dump` Docker)** | Containerized `npx supabase db dump` **BLOCKED** (Docker absent). Native PostgreSQL `17.10` `pg_dumpall --roles-only` (`714 B`) + `pg_dump --schema-only` (`835,022 B`) + `pg_dump --data-only` (`14,577,553 B`) encrypted (`AES-256-GCM` + DPAPI `.key.dpapi`) strictly outside repo (`%LOCALAPPDATA%\rd-time-webapp-backups\rd-time-webapp-20270101.enc`) and restored with `-v ON_ERROR_STOP=1` (`0` errors) into isolated PG `17.10` (`48` tables, `275` constraints, `150` indexes, `153` functions, `57` triggers, `32` policies, `81` migrations, `1,423` sessions, `171` bookings, `5` POS bills, `13` session bills, `1` wallet member, `3` allowlist rows). See [free-plan-backup-restore-validation.md](./free-plan-backup-restore-validation.md). |
| **5** | **Decepticon (`v2.2.2`) & Defensive Security Assessment** | **BLOCKED (Docker Stack)** / **PASS (Static & Contract Scans)** | Containerized `BitterSecurity/Decepticon v2.2.2` agents marked **BLOCKED** (Docker Desktop absent; `install.ps1` requires `docker`). Destructive red modules explicitly **NOT TESTED**. Executed local SAST, secret/dist (`94` files in `client/dist`, `0` secret/map leaks), CSP `_headers`, DOM XSS (`escapeHtml` verified), and supply-chain checks (`DEC-01`..`DEC-06`). See [decepticon-security-assessment.md](./decepticon-security-assessment.md). |
| **6** | **Reconciliation & Validation of 6 Pending Migrations** | **PASS** | Ordered replay of `20261227120000`–`20270101180000` on isolated PG `17.10` live clone completed in **`940ms` with `0` errors** and `100%` row preservation (`50` tables, `87` migrations, `rls_no_policy = 0`, `secdef_mutable_auth = 0`, `staffSaveDisplayDenied42501=true`, `staffConflictOverrideDenied42501=true` raising `Only authorized Owners or Admins can override...`). Superseded pre-Dec-25 drafts (`20261223*`–`20261224*`) excluded (`supabase db push --include-all` must not run blindly). Hosted `storage.objects` policy swap requires verifying `supabase_storage_admin` / Dashboard SQL execution during cutover. See [pending-migrations-validation-20270101.md](./pending-migrations-validation-20270101.md). |
| **7** | **Application Security, CodeQL & Advisory Remediation** | **PASS (`0` Prod Vulns)** / **ACCEPTED RISK (`3` Dev-Only)** | `npm audit fix` resolved moderate advisories (`minimatch`, `@isaacs/nonrecursive-glob-match`). `npm audit --omit=dev --json` = **`0` advisories** (`3` dev-only high remain on `wrangler/miniflare/ws`, **`ACCEPTED RISK`**). Stage 10 closed remaining CodeQL items: `staticRateLimiter` on static catch-all in `server/src/app.ts`; router-level `express-rate-limit` in `server/src/routes/auth.ts`; strict `ALLOWED_EMU_ROUTES` `Map` (`js/request-forgery`), full removal of `evalExpr`/`waitFor` string eval in favor of `callFn`/`waitForFn` (`js/bad-code-sanitization`), `crypto.randomUUID()`, & non-secret catch in `tests/pg17/test-login-role-paths-wrangler-e2e.mjs` & `tests/pg17/test-real-db-35-scenarios-and-browser-e2e.mjs` (`js/clear-text-logging`). `codeql` CLI absent locally & GitHub Actions disabled, so GitHub's remote PR #3 scan alert state awaits re-push/manual CodeQL or code review. |
| **8** | **Firebase Authentication & Allowlist Model** | **PASS (Emulator / Branch Config)** / **BLOCKED (Live Console API)** | Verified `rd-time-management-web` Web App isolation (`firebaseConfigModel.ts`), fail-closed RS256 JWKS verification in `functions/_lib/edgeSession.ts`, real SDK/Admin Emulator suite (`5/5` PASS), and full Wrangler + PG17 multi-account RBAC & stale-session revocation tests. Live `firebase-tools` Console OAuth API returns `401 Unauthenticated` (`BLOCKED` — requires interactive `npx firebase login --reauth` or operator Console verification of authorized domains / providers / Admin SA). Live UI browser login smoke (`smoke-live-auth-browser.mjs`) **NOT TESTED** against prod (awaits operator prerequisites & release deploy). |
| **9** | **Cloudflare Pages, Functions & Env/Secret Readiness** | **PASS (Bundle / 7 Bindings Set)** / **BLOCKED (`GOOGLE_SERVICE_ACCOUNT_JSON`)** / **FAIL (Live Stale)** | Confirmed CI/CD disabled (`sourceType: null`), `client/dist` (`94` files, `_headers` CSP, `_redirects` SPA, `0` violations), and `functions/` compiles cleanly (`npx wrangler pages functions build`) & passes `18/18` runtime tests (`wrangler pages dev`). On Cloudflare `rd-dashboard-web` (`production`), configured **`6` verified `plain_text` bindings** (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_ADMIN_REVOCATION_ENABLED`, `DEVICE_SESSION_TTL_HOURS`, `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED`) plus encrypted secret **`SUPABASE_SECRET_KEY`**. Still **BLOCKED** on **`GOOGLE_SERVICE_ACCOUNT_JSON`** (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY` for Firebase Admin SDK on `rd-time-management-web`), without which `/api/ready` returns `503`. Live deployment remains stale at `a0c70052` (`uses_functions: false`). |
| **10** | **Automated Test, Build & Browser Regression Coverage** | **PASS (`0` Failures)** | Post-Stage-10 edits: `npm run lint`, `npm run build`, `npm run build:legacy`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx wrangler pages functions build` (`Compiled Worker successfully`), `npm test` (`16/16` sub-commands incl. `59/59`, `46/46`, `48/48`, `38/38`, `299/299` TS unit tests, `10/10`, `5/5`, `7/7`, wallet static, `10/10`, `4/4`, `10/10`, `15/15`, `10/10`, security gate, `30/30` server `tsx --test`), `routing` (`17/17`), `CF Functions` (`18/18`), `POS UI` (`9/9`), `Firebase Emulator` (`5/5`), `portrait single-column` (`10/10`), `responsive hardening` (`222/222`), `member cross-page E2E` (`4/4`), and **all `14/14` PG `17.10` suites** (incl. `test-rd-internal-schema-usage` `21/21`, `test-postgres17-validation` `16/16`, `test-postgres17-full-replay` **PASS (`0`)**, `test-digital-wallet-repair-pg17` `12/12`, `test-security-remediation-complete` `6/6`, `test-security-gate-negative` `7/7`, `test-member-activity-accounting-integrity` `5/5`, `test-phase2-3` `5/5`, `test-phase5to7` `6/6`, `test-phase-e` `4/4`, `test-postgrest-privacy` `4/4`, `test-staff-admin-rbac-e2e` `6/6`, `test-login-role-paths-wrangler-e2e` `5/5`, `test-real-db-35-scenarios-and-browser-e2e` `35/35`). |
| **11** | **CI/CD Removal & UI/UX Preservation** | **PASS** | `.github/workflows/` absent; Cloudflare `sourceType: null`; zero Supabase Git integration; zero changes to Stitch layouts, typography, colors, icons, responsive rules, or existing Time Management modes (`Fixed`, `Open`, `Advanced`, `Next Available`). |

---

## 12. Production Connection Spec & Approved Manual Cutover Playbook

*(Do NOT execute until operator explicitly approves PR #3 merge and live rollout.)*

### A. Required Cloudflare Pages Bindings (`rd-dashboard-web` -> Production)

Already set (`plain_text` on `rd-dashboard-web` `production`):
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_SUPABASE_URL` (`https://dlswlqfmxmcbqtdzsfjf.supabase.co`), `VITE_SUPABASE_PUBLISHABLE_KEY`.

Server-side bindings status on `rd-dashboard-web` (`production`):

| Name | Type | Status on `rd-dashboard-web` | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Plain text | **PASS (Configured)** | `https://dlswlqfmxmcbqtdzsfjf.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Plain text | **PASS (Configured)** | Public publishable key (`apikey` header for `/api/auth/role`) |
| `SUPABASE_SECRET_KEY` | **Secret** (`wrangler pages secret`) | **PASS (Configured — Value Encrypted)** | Server secret for `rd_backend_*` device-session RPCs & capability probe |
| `FIREBASE_PROJECT_ID` | Plain text | **PASS (Configured)** | `rd-time-management-web` |
| `FIREBASE_ADMIN_REVOCATION_ENABLED` | Plain text | **PASS (Configured)** | `true` (enables token revocation on multi-device takeover) |
| `DEVICE_SESSION_TTL_HOURS` | Plain text | **PASS (Configured)** | `12` |
| `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED` | Plain text | **PASS (Configured)** | `true` (paired with live migration `20261226162237`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** (`wrangler pages secret`) | **BLOCKED — Operator Secret Required** | Firebase Admin SDK service-account JSON for `rd-time-management-web` (or `FIREBASE_SERVICE_ACCOUNT_CLIENT_EMAIL` + `FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY`; do NOT substitute Sheets SA unless Firebase Auth Admin IAM role is verified) |
| *(Optional)* `VITE_REQUIRE_PERSISTENT_DEVICE_SESSIONS` | Build-time Env | **NOT TESTED** | Enable only after `/api/ready` returns `200` cleanly |

### B. Operator Actions Required Before Part I Cutover Can Proceed

1. **Firebase Console & CLI Re-Authentication (`Part F`):**
   - Run `npx firebase login --reauth` interactively (or inspect Firebase Console for `rd-time-management-web`) and verify Web App (`1:158103083115:web:6c3d11245833952654392e`), Email/Password provider enabled, Anonymous provider disabled, Authorized domains include `rd-dashboard-web.pages.dev`, and Firebase Admin SDK service account + Identity Toolkit API active.
2. **Upload Firebase Admin SDK Credential to Cloudflare Pages (`Part G`):**
   - Set `GOOGLE_SERVICE_ACCOUNT_JSON` in Cloudflare Dashboard -> Workers & Pages -> `rd-dashboard-web` -> Settings -> Environment variables -> Production (Encrypted), OR via `npx wrangler pages secret put GOOGLE_SERVICE_ACCOUNT_JSON --project-name=rd-dashboard-web`.
3. **Optional Containerized Decepticon Prerequisite (`Part B`):**
   - Install Docker Desktop + Compose v2 if containerized Decepticon `v2.2.2` agents must run before cutover; otherwise confirm explicit operator acceptance of the `BLOCKED` container gate alongside the executed static/SAST/contract scans.

### C. Exact Approved Release Sequence (Blocked at Preflight Step 1 Until Actions 1–3 Complete)

1. **GitHub PR #3 & Code Merge (Operator Approved):**
   - Review PR #3 on `fix/tv-display-settings-and-login-release` (note CodeQL checks once pushed), merge to `main`, sync local `main`.
2. **Fresh Pre-Cutover Free-Plan Backup:**
   - Capture an encrypted `pg_dumpall`/`pg_dump` backup (`%LOCALAPPDATA%\rd-time-webapp-backups\`) right before touching production `dlswlqfmxmcbqtdzsfjf`.
3. **Apply the 6 Pending Supabase Migrations in Strict Order (`1` -> `6`):**
   - `20261227120000_rd_device_session_postgrest_enforcement.sql`
   - `20261227150000_rd_member_activity_ledger_and_void_integrity.sql`
   - `20270101120000_rd_security_gate_hardening.sql`
   - `20270101140000_rd_production_security_remediation.sql`
   - `20270101160000_rd_rbac_display_and_role_enforcement.sql`
   - `20270101180000_rd_conflict_override_and_storage_rbac.sql`
   - *(Verify in Supabase Dashboard -> Storage -> `rd-member-avatars` Policies that `rd_wallet_avatar_staff_draft_delete` (`drafts/%`) + `rd_wallet_avatar_admin_delete` replaced `rd_wallet_avatar_staff_delete`; if `postgres` hit permission notice on `storage.objects`, apply those two DELETE policies in Dashboard UI / SQL with owner role).*
4. **Deploy Synced Supabase Edge Functions:**
   - `npx supabase functions deploy auto-start-bookings --project-ref dlswlqfmxmcbqtdzsfjf`
   - `npx supabase functions deploy google-sheets-backup --project-ref dlswlqfmxmcbqtdzsfjf`
5. **Configure Cloudflare Pages Secrets & Deploy Manually with Wrangler:**
   - Set the required server secrets via `npx wrangler pages secret put <NAME> --project-name=rd-dashboard-web`.
   - Build locally & deploy manually:
     - `npm ci` (or `npm install`)
     - `npm run build`
     - `npx wrangler pages deploy client/dist --project-name=rd-dashboard-web`
6. **Post-Deploy Live Smoke Verification:**
   - Verify `GET https://rd-dashboard-web.pages.dev/api/health` (`200`, `uses_functions: true`) and `GET https://rd-dashboard-web.pages.dev/api/ready` (`200`, `ready: true`, `walletSplitSupported: true`).
   - Run `node scripts/smoke-live-auth-browser.mjs` interactively with staff/admin credentials and verify Admin vs Staff UI/RBAC + `/display` public TV privacy (`0` PII).
   - Keep pre-cutover encrypted logical backup archived offline for forward-fix/restore safety.
