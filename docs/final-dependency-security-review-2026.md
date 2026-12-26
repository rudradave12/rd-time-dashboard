# RD TIME DASHBOARD — Final Dependency Security Review (2026)

**Executed At (UTC):** `2026-12-25T13:40:14Z`
**Lockfile Checksums:**
- `bun.lock`: `6dfba53f7934e99994ed19ed7148e3964ecdd74561ef23d65c2c7716085a574e`
- `package-lock.json`: `1f2f12ba710ffcdcab9223f9a82ac96f032295b5a7c5c134282c17b0ed32b829`

---

## 1. Fresh Audit Summary

| Command / Scope | Info | Low | Moderate | High | Critical | Total | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `npm audit --workspace=@rd-dashboard/server --omit=dev --audit-level=high` (`RC=0`) | 0 | 0 | 0 | 0 | 0 | **0** | **PASS** |
| `npm audit --workspace=@rd-dashboard/server --json` (incl. dev) | 0 | 0 | 0 | 0 | 0 | **0** | **PASS** |
| `npm audit --omit=dev --json` (all workspaces runtime) | 0 | 0 | 1 | 6 | 0 | **7** (3 underlying pkgs) | **PENDING APPROVAL** |
| `npm audit --json` (all workspaces incl. dev) | 0 | 0 | 1 | 6 | 0 | **7** (0 dev advisories) | **PENDING APPROVAL** |
| `bun audit` (active installer lockfile) | 0 | 1 | 1 | 2 | 0 | **4** (same 3 underlying pkgs) | **PENDING APPROVAL** |

Previously remediated packages remain patched (`re2js`: `2.13.0` lockfile / `2.11.0` disk; all 8 Phase 8 server advisories = `0`; all 10 Phase 10 dev-only advisories = `0`).

---

## 2. Outstanding Runtime Advisories (3 Underlying Packages — Zero Server Impact)

| Underlying Package | Installed Version | Advisory ID(s) & Severity | Dependency Path | In Deployed Artifact / Reachability | Compatible Patch Available? | Mitigation / Owner Decision |
|---|---|---|---|---|---|---|
| `@grpc/grpc-js` (propagates to `firebase`, `@firebase/firestore`, `@firebase/firestore-compat`) | `1.9.16` (client tree); server `firebase-admin` uses safe **`1.14.7`** | `GHSA-m9gg-hp2v-232j` (**High**, `<1.13.6`, `getAuthContext`), `GHSA-f596-whhp-79r4` (**Low**, `<1.13.6`, error msg leak) | `client` → `firebase@12.19.0` → `@firebase/firestore@4.17.2` → `@grpc/grpc-js` | **NO** (`grpc-js: 0`, `getAuthContext: 0` in `client/dist/assets/*.js`); Node-only gRPC transport | No patch in `firebase@12.x`; requires **major** `firebase@13.5.1` | Do not blindly jump major version pre-rollout. **PENDING APPROVAL** (Security Owner formal acceptance + post-rollout `firebase@13` upgrade ticket). |
| `unzipper` (propagates to `exceljs`) | `0.10.14` | `GHSA-2756-j7rr-9464` (**High**, `<=0.12.4`, Zip Slip arbitrary file write) | `client` → `exceljs@4.4.0` → `unzipper` | **NO** (`unzipper: 0`, `ParseStream: 0`, `xlsx.load: 0`, `Extract: 0` in `vendor-excel-*.js`); export-only `writeBuffer()` | No safe patch; npm suggests destructive downgrade `exceljs@1.7.0` | Reject downgrade. **PENDING APPROVAL** (Security Owner formal acceptance + long-term XLSX library evaluation). |
| `uuid` (propagates to `exceljs`) | `8.3.2` | `GHSA-w5hq-g745-h8pq` (**Moderate**, `<11.1.1`, `v3`/`v5`/`v6` `buf` bounds check) | `client` → `exceljs@4.4.0` → `uuid` | Internal helper inside `vendor-excel-*.js`; app never passes untrusted buffers to `uuid.v3`/`v5`/`v6` | No safe patch; npm suggests destructive downgrade `exceljs@1.7.0` | Reject downgrade. **PENDING APPROVAL** (Security Owner formal acceptance + track with `exceljs`). |

---

## 3. Verification After Audits

- `node scripts/security-audit-gate.mjs`: **PASS** (`88` files, `0` `.map`, `0` secrets/`service_role`).
- `npm test` (incl. Firebase auth & POS export tests): **PASS** (`NPM_TEST_RC=0`).
- **Governance note:** Formal residual-risk acceptance for the 3 deferred packages above belongs strictly to the **Security Owner** — this report does **not** self-approve them.
