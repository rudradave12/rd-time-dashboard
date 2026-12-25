# Phase 10 — Client Security Audit

**Executed At (UTC):** `2026-12-25T13:10:31Z`
**Repository State:** Local working tree (not a `.git` repository — `fatal: not a git repository`)
**Lockfiles Audited:** `package-lock.json` (SHA-256 `1f2f12ba710ffcdcab9223f9a82ac96f032295b5a7c5c134282c17b0ed32b829`) and `bun.lock` (SHA-256 `6dfba53f7934e99994ed19ed7148e3964ecdd74561ef23d65c2c7716085a574e`)
**Production Changes Executed:** **NONE**

---

## 1. Executive Summary

Independent auditing in Phase 10 uncovered an important lockfile finding: the active container runtime installer uses **`bun.lock` (`node_modules/.bun/`)**, while CI/npm workflows read **`package-lock.json`**. At the start of Phase 10, `package-lock.json` lagged behind `bun.lock` on **`re2js`** and all **10 dev-only tooling packages**. Syncing `package-lock.json` via compatible SemVer updates (`npm update --package-lock-only`) eliminated **11 of the 18** `npm audit` entries (**1 runtime High + 10 dev-only**) with **zero major-version upgrades, zero downgrades, zero overrides, and zero `--force` flags**.

| Audit Scope | Before Phase 10 | After Phase 10 |
|---|---:|---:|
| `@rd-dashboard/server` runtime (`--omit=dev --audit-level=high`) | **0** (`0/0/0/0/0`) | **0** (`0/0/0/0/0`) |
| `@rd-dashboard/server` incl. dev | **0** (`0/0/0/0/0`) | **0** (`0/0/0/0/0`) |
| Workspace runtime (`npm audit --omit=dev`) | **8** (1 moderate, 7 high, 0 critical) | **7** (1 moderate, 6 high, 0 critical) |
| Workspace total (`npm audit` incl. dev) | **18** (1 moderate, 13 high, 4 critical) | **7** (1 moderate, 6 high, 0 critical) |
| Active `bun.lock` (`bun audit`) | **4** (1 low, 1 moderate, 2 high, 0 critical) | **4** (1 low, 1 moderate, 2 high, 0 critical) |

*(Note: `npm audit` reports 7 entries for 3 underlying packages because it counts parent packages `firebase`, `@firebase/firestore`, `@firebase/firestore-compat`, and `exceljs` alongside transitive `@grpc/grpc-js`, `unzipper`, and `uuid`.)*

---

## 2. Client Bundle Exposure Analysis (`client/dist`)

Built production bundle audited across **88 files** (`node scripts/security-audit-gate.mjs` → **PASS, 0 violations, 0 sourcemaps, 0 `.env`/credential files, 0 `service_role`/private keys**).

| Direct / Transitive Package | Usage in `client/src` | Present in `client/dist/assets/*.js`? | Actual Browser Exposure |
|---|---|---|---|
| `firebase` (`12.19.0`) | `firebase/app`, `firebase/auth`, `firebase/firestore` (`DashboardAccessGate.tsx`, `firebase.ts`, `staffProfileService.ts`) | Yes (`vendor-firebase-*.js`, 663 KB) | Uses Firebase Auth & Firestore Web SDK (`doc`/`getDoc`/`setDoc`/`updateDoc`). |
| `@grpc/grpc-js` (`1.9.16` in client tree; `1.14.7` in server `firebase-admin` tree) | Never imported directly | **NO** (`grpc-js: 0`, `getAuthContext: 0`) | Node.js-only gRPC transport; tree-shaken out of the browser bundle. Server `firebase-admin` already resolves safe `1.14.7`. |
| `re2js` (`2.13.0` lockfile / `2.11.0` `.bun`) | Transitive via `@firebase/firestore` | Yes (`re2js: 2`, `lookbehind: 7`) | **Remediated** (`2.8.6` → `2.13.0` in `package-lock.json`; already `2.11.0` in `bun.lock`, both `>=2.8.7`). |
| `exceljs` (`4.4.0`) | Dynamic import in `client/src/utils/posReportExporter.ts:644` — calls `workbook.xlsx.writeBuffer()` only | Yes (`vendor-excel-*.js`, 919 KB) | **Export-only.** Zero `xlsx.load` / archive extraction calls in `client/src/`. |
| `unzipper` (`0.10.14`) | Never imported directly | **NO** (`unzipper: 0`, `ParseStream: 0`, `Extract: 0`) | Node.js archive-extraction path not bundled in browser build; app does not parse untrusted ZIP uploads. |
| `uuid` (`8.3.2`) | Never imported directly | Partial (`v35: 4` internal helper inside `vendor-excel-*.js`) | Advisory requires caller-supplied `buf` in `v3`/`v5`/`v6`; RD Time Dashboard passes no untrusted buffers to `uuid`. |

---

## 3. Staged Migration Integrity & Safety Flags (Re-verified)

- `20261226010000_rd_persistent_device_sessions.sql`: `525e4bf5f984c8e8e4b0783c2cd174afe66d054b2dfa0ca548ce6deadae03b15` (unchanged)
- `20261226020000_rd_pos_wallet_split_receivables.sql`: `7f2f63ffd2f9b0fb2cca9f34fb68b9668c9273a784347feae9fef3e761c003a3` (unchanged)
- `20261226030000_rd_security_definer_search_path_hardening.sql`: `aeb5c4e47c4fc2f47cbbe097e4d022c1e85ae3e2600a4a4020d4080ce6c7ee39` (unchanged)
- `.env.example`: `RD_POS_WALLET_SPLIT_MIGRATION_APPLIED=false`, `ALLOW_IN_MEMORY_DEVICE_SESSIONS=false`, `FIREBASE_ADMIN_REVOCATION_ENABLED=false`, `STAGING_FIREBASE_PROJECT_ID=` (empty).
