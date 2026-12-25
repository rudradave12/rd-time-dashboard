# RD TIME DASHBOARD — Consolidated External Operator Verification Report

**Executed At (UTC):** `2026-12-25T13:18:55Z`
**Environment:** Isolated local container (no production DB credentials, no staging Firebase ADC/accounts, no Supabase Management API / dashboard access)
**Reference Runbook:** `docs/phase-10-external-verification-handoff.md`
**Production Changes Executed:** **NONE** (no production migrations, no DB writes, no deployments, no production Firebase changes, no Wallet + Split activation)

### Preserved Safety Flags & Staged Migration Checksums (Verified)
- `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`
- `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`
- `FIREBASE_ADMIN_REVOCATION_ENABLED=false`
- `STAGING_FIREBASE_PROJECT_ID=` (empty)
- `20261226010000_rd_persistent_device_sessions.sql`: `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15`
- `20261226020000_rd_pos_wallet_split_receivables.sql`: `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3`
- `20261226030000_rd_security_definer_search_path_hardening.sql`: `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39`

---

## Executive Status Summary

| Activity | Description | Status | Executed Here? |
|---|---|---|---|
| **A** | Production Supabase read-only schema inspection (`rd-time-webapp`) | **`BLOCKED` / `NOT RUN`** | No authorized read-only production DB URL or Supabase credentials |
| **B** | Faithful production schema-only clone & staged migration validation | **`BLOCKED` / `NOT RUN`** | Depends on Activity A read-only export (`pg_dump --schema-only`) |
| **C** | Real staging Firebase Auth, ADC, revocation & session lifecycle | **`BLOCKED` / `NOT RUN`** | No `STAGING_FIREBASE_PROJECT_ID`, ADC, Firebase auth token, or staging test accounts |
| **D** | Supabase PITR/backups, isolated restore drill, window & sign-offs | **`BLOCKED` / `NOT RUN`** | No Supabase admin/backup access or human operational sign-offs |
| **E** | Dependency risk disposition & reachability verification | **`PASS` (technical review complete; formal Security Owner sign-off pending)** | Executed live in this environment |

---

## Activity A — Production Supabase Read-Only Schema Inspection

- **Status:** **`BLOCKED` / `NOT RUN`**
- **Timestamp (UTC):** `2026-12-25T13:18:55Z`
- **Checks executed (values redacted):**
  - Environment variable names checked: only `GOOGLE_RUNTIME` present (no `READONLY_PROD_DB_URL`, `DATABASE_URL`, or Supabase secret key).
  - `.env` key names checked: only public client keys `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
  - Credential files checked: `~/.pgpass` missing, `~/.supabase/access-token` missing, `supabase` CLI missing.
- **Evidence returned:** None from production (zero queries sent to `dlswlqfmxmcbqtdzsfjf`).
- **Required external action:** Authorized DBA/DB Owner runs `docs/phase-10-external-verification-handoff.md` §A (`scripts/inspect-production-schema-readonly.sql` inside `BEGIN READ ONLY ... ROLLBACK`) and returns sanitized metadata output.

---

## Activity B — Production-Schema Clone Validation

- **Status:** **`BLOCKED` / `NOT RUN`**
- **Timestamp (UTC):** `2026-12-25T13:18:55Z`
- **Reason:** Cannot export a faithful production schema-only clone (`pg_dump --schema-only`) without the authorized read-only production DB connection from Activity A.
- **Note:** Previously verified synthetic PG `17.12` checks (`16/16 PASS`) are **not** counted as a faithful production schema clone.
- **Required external action:** After Activity A passes, execute `docs/phase-10-external-verification-handoff.md` §B on a fresh disposable PostgreSQL `17.x` database (zero PII/data), diff pre/post snapshots, and run regression/security checks.

---

## Activity C — Real Staging Firebase Verification

- **Status:** **`BLOCKED` / `NOT RUN`**
- **Timestamp (UTC):** `2026-12-25T13:18:55Z`
- **Checks executed (values redacted):**
  - `STAGING_FIREBASE_PROJECT_ID=` empty in `.env.example`.
  - `~/.config/gcloud/application_default_credentials.json` missing; `gcloud` CLI missing.
  - `~/.config/configstore/firebase-tools.json` (`316` bytes) has `tokens` key: `false` (unauthenticated).
  - `java`/`javac` (Auth Emulator) and Chromium (browser E2E) missing.
- **Safety compliance:** Production Firebase accounts (`rd-time-management-web`) were **not** used to simulate staging.
- **Required external action:** Execute the 12-step lifecycle + negative fail-closed tests on a dedicated staging Firebase project with ADC/`roles/firebaseauth.admin` per `docs/phase-10-external-verification-handoff.md` §C.

---

## Activity D — Backup and Operational Readiness

- **Status:** **`BLOCKED` / `NOT RUN`**
- **Timestamp (UTC):** `2026-12-25T13:18:55Z`
- **Reason:** No Supabase dashboard/API access exists to verify PITR or backup retention, no isolated restore drill could be performed against a production backup, and no human maintenance-window or named owner approvals exist on disk.
- **Documented (unchecked) baseline:** Forward-repair-only rollback plan and pre/post checks are ready in `docs/production-rollout-20261226.md` and `docs/phase-10-external-verification-handoff.md` §D.
- **Required external action:** Release Manager & DB Owner capture PITR/backup checkpoint evidence, run a non-production restore drill, approve a low-traffic maintenance window, and sign off operator responsibilities and rollback criteria.

---

## Activity E — Dependency Risk Disposition

- **Status:** **`PASS` (technical review complete — formal Security Owner sign-off pending)**
- **Timestamp (UTC):** `2026-12-25T13:18:55Z`
- **Commands executed & exact outputs:**
  1. `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high` → **`found 0 vulnerabilities` (`SERVER_RC=0`)**
  2. `npm audit --omit=dev --json` → **`{"info":0,"low":0,"moderate":1,"high":6,"critical":0,"total":7}`** (3 underlying packages; 0 dev advisories; `re2js` already patched)
  3. `bun audit` → **`4 vulnerabilities (2 high, 1 moderate, 1 low)`** (same 3 underlying packages: `@grpc/grpc-js@1.9.16`, `unzipper@0.10.14`, `uuid@8.3.2`)
  4. Client bundle symbol check on `client/dist/assets/*.js`:
     - `grpc-js`: **`0` matches**
     - `getAuthContext`: **`0` matches**
     - `unzipper`: **`0` matches**
     - `ParseStream`: **`0` matches**
     - `xlsx.load`: **`0` matches**
     - `Extract`: `3` matches verified as non-`exceljs` symbols (`timestampExtract` in Firebase and `traceContextExtractor` in Supabase — **`0` matches in `vendor-excel-*.js`**)
  5. `node scripts/test-pos-exports.mjs` → **`POS Financial Export Tests: 5 passed, 0 failed`**

### Risk Disposition Table (Remaining 3 Underlying Packages)

| Underlying Package | Installed | Severity / Advisory | Actual Bundle Reachability & Exposure | Patch Option | Release Disposition |
|---|---|---|---|---|---|
| `@grpc/grpc-js` (via `firebase@12.19.0` → `@firebase/firestore@4.17.2`) | `1.9.16` (client tree); server `firebase-admin` already uses safe **`1.14.7`** | High (`GHSA-m9gg-hp2v-232j`), Low (`GHSA-f596-whhp-79r4`) | **Not bundled** in `client/dist` (`0` matches); Node-only gRPC transport. | Major `firebase@13.5.1` | **ACCEPTABLE FOR SHORT-TERM RELEASE (subject to Security Owner sign-off)** — schedule isolated `firebase@13` upgrade cycle. |
| `unzipper` (via `exceljs@4.4.0`) | `0.10.14` | High (`GHSA-2756-j7rr-9464`, Zip Slip) | **Not bundled** in `client/dist` (`0` matches); `posReportExporter.ts` only calls `writeBuffer()` (export-only). | Destructive downgrade `exceljs@1.7.0` (rejected) | **ACCEPTABLE FOR SHORT-TERM RELEASE (subject to Security Owner sign-off)** — never downgrade `exceljs` to `1.7.0`; evaluate maintained XLSX writer long-term. |
| `uuid` (via `exceljs@4.4.0`) | `8.3.2` | Moderate (`GHSA-w5hq-g745-h8pq`, `v3`/`v5`/`v6` `buf` bounds check) | Internal helper in `vendor-excel-*.js`; app never passes untrusted buffers to `uuid.v3`/`v5`/`v6`. | Destructive downgrade `exceljs@1.7.0` (rejected) | **ACCEPTABLE FOR SHORT-TERM RELEASE (subject to Security Owner sign-off)** — track alongside `exceljs` review. |

---

## Final Recommendation

# **AGAINST FORMAL PRODUCTION CHANGE APPROVAL (PENDING ACTIVITIES A–D + SECURITY SIGN-OFF)**

Activities **A, B, C, and D** could not be executed in this container because no authorized production read-only DB credentials, staging Firebase project/ADC credentials, Supabase backup/PITR access, or human operational sign-offs are available here. **Activity E** passed technical review (backend = `0` vulnerabilities, dev = `0` vulnerabilities, remaining 3 client transitive packages are unreachable for the flagged Node/ZIP/buffer paths and recommended as acceptable short-term risks pending Security Owner sign-off).

Do **not** approve production migration execution, deployment, Firebase configuration changes, or Wallet + Split activation until an authorized operator completes Activities **A–D**, attaches redacted evidence, and secures named DB, Security, and Release owner sign-offs.
