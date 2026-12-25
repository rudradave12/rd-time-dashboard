# Phase 9 — Final Release Readiness & Security Audit Gate

**Executed At (UTC):** `2026-12-25T12:56:48Z`
**Repository State:** Local working tree (not a `.git` repository — `fatal: not a git repository`)
**Production Changes Executed:** **NONE** (no migrations, no DB writes, no deploys, no Firebase config changes, no restores, no Wallet + Split activation)

---

## 1. Staged Migration Integrity (Verified `sha256sum`)

| Migration File | SHA-256 | Modified in Phase 9? |
|---|---|---|
| `supabase/migrations/20261226010000_rd_persistent_device_sessions.sql` | `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` | **NO** |
| `supabase/migrations/20261226020000_rd_pos_wallet_split_receivables.sql` | `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` | **NO** |
| `supabase/migrations/20261226030000_rd_security_definer_search_path_hardening.sql` | `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` | **NO** |

## 2. Safety Flag Verification (`.env.example`)

- `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false` (**Confirmed**)
- `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false` (**Confirmed**)
- `FIREBASE_ADMIN_REVOCATION_ENABLED=false` (**Confirmed**)
- `STAGING_FIREBASE_PROJECT_ID=` (empty; no staging creds configured)

---

## 3. Phase 9 Security Audit Confirmation (Full Scope — No Blind Spots)

| Audit Command / Scope | Info | Low | Moderate | High | Critical | Total | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high` (`RC=0`) | 0 | 0 | 0 | 0 | 0 | **0** | **PASS** |
| `npm audit --workspace=@rd-dashboard/server --json` (incl. dev deps) | 0 | 0 | 0 | 0 | 0 | **0** | **PASS** |
| `npm audit --omit=dev --json` (**all workspaces incl. client**) | 0 | 0 | 1 | 7 | 0 | **8** | **OPEN — client/root deps** |
| `npm audit --json` (all workspaces incl. dev tooling) | 0 | 0 | 1 | 13 | 4 | **18** | **OPEN — dev + client deps** |

### Open Non-Server Runtime Advisories Discovered in Phase 9 (`npm audit --omit=dev`, 8 total)

These were **outside** Phase 8's `@rd-dashboard/server`-only audit scope and were **not** auto-remediated via blind major bumps to avoid breaking client behavior:

| Package | Installed | Severity | Advisory / Cause | Parent / Direct | Fix Reported by npm |
|---|---|---|---|---|---|
| `firebase` | `12.19.0` | High | Transitive via `@firebase/firestore`, `@firebase/firestore-compat` | Direct (`@rd-dashboard/client`) | Major: `firebase@13.5.1` |
| `@firebase/firestore` | `4.17.2` | High | Transitive via `@grpc/grpc-js` | Transitive (`firebase`) | Major: `firebase@13.5.1` |
| `@firebase/firestore-compat` | `0.4.14` | High | Transitive via `@firebase/firestore` | Transitive (`firebase`) | Major: `firebase@13.5.1` |
| `@grpc/grpc-js` | `1.9.16` | High (1 high + 1 low) | `GHSA-m9gg-hp2v-232j` (high, `<1.13.6`, `getAuthContext`), `GHSA-f596-whhp-79r4` (low, `<1.13.6`, error msgs) | Transitive (`@firebase/firestore`) | Major: `firebase@13.5.1` |
| `re2js` | `2.8.6` | High | `GHSA-gg6h-894w-4m9c` (`>=2.2.0 <2.8.7`, quadratic lookbehind DoS) | Transitive (`@firebase/firestore@4.17.2`) | Non-breaking (`fixAvailable: true`) |
| `exceljs` | `4.4.0` | High | Transitive via `unzipper`, `uuid` | Direct (`@rd-dashboard/client`) | **Caution:** npm suggests downgrade `exceljs@1.7.0` (`isSemVerMajor: true`) — evaluate separately |
| `unzipper` | `0.10.14` | High | `GHSA-2756-j7rr-9464` (`<=0.12.4`, Zip Slip path validation) | Transitive (`exceljs`) | `exceljs@1.7.0` (do not blindly downgrade) |
| `uuid` | `8.3.2` | Moderate | `GHSA-w5hq-g745-h8pq` (`<11.1.1`, bounds check in v3/v5/v6 when `buf` provided) | Transitive (`exceljs`) | `exceljs@1.7.0` (do not blindly downgrade) |

**Dev-only tooling advisories (10 additional packages, not shipped in runtime bundles):** `concurrently` (critical), `cross-spawn` (critical), `miniflare` (high), `sharp` (high), `shell-quote` (critical), `source-map-js` (high), `undici` (high), `vite` (critical), `wrangler` (high), `ws` (high) — all flagged `fixAvailable: true` in npm audit output.

> **Reachability note:** RD Time Dashboard uses Firebase Auth in the browser (not gRPC server channels), and `exceljs` is used client-side for spreadsheet export. Still, these **18 workspace advisories (8 runtime client, 10 dev tooling)** must be explicitly reviewed/accepted or remediated in a dedicated client/tooling upgrade task prior to production sign-off.

---

## 4. Complete Phase 9 Verification Matrix

| Suite / Gate | Command / Evidence | Executed | Passed | Failed | NOT RUN / BLOCKED | Status |
|---|---|---:|---:|---:|---:|---|
| Server & shared test suite | `DATABASE_PATH=/tmp/rd-p9-test.db npm test` | 29 | 29 | 0 | 0 | **PASS** |
| Legacy full workspace build | `npm run build:legacy` (`shared`, `database`, `server`, `client`) | 4 workspaces | 4 | 0 | 0 | **PASS** |
| Client build security gate | `node scripts/security-audit-gate.mjs` (`client/dist`) | 88 files | 88 | 0 | 0 | **PASS** |
| Applet compile & client lint | `compile_applet` + `lint_applet` (`tsc --noEmit`) | 2 | 2 | 0 | 0 | **PASS** |
| Server runtime & dev audit | `npm audit --workspace=@rd-dashboard/server` | 2 audits | 0 advisories | 0 | 0 | **PASS (`0/0/0/0/0`)** |
| Full workspace runtime audit | `npm audit --omit=dev --json` | 1 audit | — | 8 advisories | 0 | **FAIL / REVIEW REQUIRED** (client `firebase`/`exceljs`/`re2js`) |
| Synthetic PG `17.12` validation (non-clone) | `npm run test:postgres17` | 16 | 16 | 0 | 0 | **PASS (non-clone)** |
| Live read-only prod schema inspection | `scripts/inspect-production-schema-readonly.sql` | 0 | 0 | 0 | 1 | **NOT RUN / BLOCKED** (no prod DB URL) |
| Production schema-only clone validation | `pg_dump --schema-only` + staged migrations | 0 | 0 | 0 | 1 | **NOT RUN / BLOCKED** (no prod DB URL) |
| Real staging Firebase Auth & Admin revocation | Dedicated staging project + ADC | 0 | 0 | 0 | 1 | **NOT RUN / BLOCKED** (no staging creds/ADC) |
| Firebase Auth Emulator / Browser E2E | Java / Chromium required | 0 | 0 | 0 | 2 | **BLOCKED (env)** |
| Backup / PITR / restore drill / approvals | Supabase dashboard / ops sign-off | 0 | 0 | 0 | 1 | **NOT RUN / BLOCKED** |

---

## 5. Phase 9 Deliverables Index

- `docs/phase-9-production-schema-verification.md`
- `docs/phase-9-production-clone-migration-validation.md`
- `docs/phase-9-firebase-staging-verification.md`
- `docs/phase-9-backup-and-operational-readiness.md`
- `docs/phase-9-final-release-readiness.md` (this report)

Also updated in Phase 9:
- `docs/phase-8-external-verification-runbook.md:27` (corrected `public.pos_wallet_transactions.source_id` → `public.wallet_transactions.source_id`).

---

## 6. Final Release Decision

# `BLOCKED — EXTERNAL VERIFICATION REMAINS`

### Mandatory Gates Remaining Before Formal Production Change Approval
1. **Live read-only production schema verification** on `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`).
2. **Faithful production schema-only clone migration validation** (zero PII/data) with pre/post schema & ACL diffs.
3. **Real staging Firebase Auth & Admin SDK revocation lifecycle test** on a dedicated staging Firebase project with ADC/workload identity.
4. **Backup / PITR verification, isolated restore drill, maintenance window, and named owner sign-offs.**
5. **Security triage / acceptance** of the 8 open client/root runtime dependency advisories (`firebase@12.19.0`, `exceljs@4.4.0`, `re2js@2.8.6`) and 10 dev-only tooling advisories identified outside the clean `@rd-dashboard/server` workspace.

Even after those gates clear, a separate, explicit human production change authorization is required before applying any migration, deploying, or enabling Wallet + Split.
