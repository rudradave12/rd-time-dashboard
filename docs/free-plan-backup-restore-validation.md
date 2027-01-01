# RD TIME DASHBOARD — Free-Plan Manual Backup & Restore Validation (Part 4)

**Executed At (UTC):** `2027-01-01T15:06:16Z`  
**Supabase Target:** `rd-time-webapp` (`dlswlqfmxmcbqtdzsfjf`, `ap-south-1`, PostgreSQL `17.6.1.166`, Plan: **Free**)  
**Backup Status:** **PASS** *(Native PostgreSQL `17.10` logical export + AES-256-GCM encryption outside repo)*  
**Isolated Restore Drill Status:** **PASS** *(Full restore into isolated PostgreSQL `17.10` on `127.0.0.1:55439`, zero errors, 1:1 object/row parity)*

---

## 1. Environment Tooling & Constraint Assessment

| Tool / Prerequisite | Available? | Role in Backup Workflow |
|---|---|---|
| Docker / Docker Compose | **No** | Prevents `npx supabase db dump` containerized execution directly. Replaced cleanly by native PostgreSQL `17.10` client tools using Supabase CLI's official `--dry-run` short-lived role flags over TLS. |
| Supabase CLI (`npx supabase`) | **Yes (`3.8.0`)** | Used via `--dry-run` inside memory only to provision ephemeral `cli_login_postgres` credentials (never persisted or printed). |
| PostgreSQL `pg_dump` / `pg_dumpall` | **Yes (`17.10`)** | Executed directly against `db.dlswlqfmxmcbqtdzsfjf.supabase.co:5432` over IPv6 TLS (`sslmode=require`). |
| PostgreSQL `initdb` / `postgres` / `psql` | **Yes (`17.10`)** | Executed isolated restore drill in disposable `%TEMP%\rd-pg17-part4-restore-*` cluster, then torn down completely. |

---

## 2. Captured Backup Artifacts (Stored Outside Repository)

- **Location:** `%LOCALAPPDATA%\rd-time-webapp-backups\` *(strictly outside `E:\RD DASHBOARD WEB APP`, excluded from Git)*
- **Encrypted Archive:** `rd-time-webapp-20270101.enc` (`16,789,089` bytes, `AES-256-GCM`)
- **Key Protection:** `rd-time-webapp-20270101.key.dpapi` (Windows DPAPI `CurrentUser` scope; never in Git or repo)
- **Plaintext SQL Cleanup:** `roles.sql`, `schema_app.sql`, and `data_app.sql` wiped immediately after encryption and restore validation.
- **Logical Dump Component Digests (Before Encryption):**
  - `roles.sql` (`714 B`): `sha256:c379f5cc2748d58b98a249ff2de279b6a6aa1bede5e480dc76a3697376ce2592`
  - `schema_app.sql` (`835,022 B`): `sha256:4e73315a2c5d934049fe748511241b9ece3e78d3069506fad0db4a80664567d5`
  - `data_app.sql` (`14,577,553 B`): `sha256:e7f5633c0926d027a33417fb43dc63d54b45bc6711b084f05674249e44627ca9`
- **Platform Manifest Snapshot (`platform_manifest.json`):** Captures extension versions (`pg_cron`, `pg_net`, `pgcrypto`, `uuid-ossp`, `pg_stat_statements`, `supabase_vault`), `storage.buckets` (`rd-member-avatars`), custom `storage.objects` & `cron.job` RLS policies, sanitized `cron.job` schedules (`rd-dashboard-edge-jobs`, `rd_wallet_expiry_sweep`), `vault.secrets` count (`1`, secret values never queried), `supabase_realtime` publication tables (`21`), deployed Edge Function slugs, Firebase Project ID (`rd-time-management-web`), and Cloudflare Pages project reference (`rd-dashboard-web`).

---

## 3. Isolated PostgreSQL 17.10 Restore Verification Matrix

Restored `roles` + `schema` (`public`, `rd_internal`, `supabase_migrations`) + `data` with `-v ON_ERROR_STOP=1` (0 errors):

| Metric / Object Class | Production Live (`dlswlqfmxmcbqtdzsfjf`) | Restored PG `17.10` (`127.0.0.1:55439`) | Status |
|---|---|---|---|
| Application Tables (`public` + `rd_internal`) | `48` | `48` | **PASS** |
| Primary Keys | `48` | `48` | **PASS** |
| Table Constraints (`PK`/`FK`/`UNIQUE`/`CHECK`) | `275` | `275` | **PASS** |
| Indexes | `150` | `150` | **PASS** |
| Custom Functions (`public` + `rd_internal`) | `153` | `153` | **PASS** |
| Triggers | `57` | `57` | **PASS** |
| RLS Policies (`public` + `rd_internal`) | `32` | `32` | **PASS** |
| Recorded `supabase_migrations.schema_migrations` | `81` (`head: 20261226172557`) | `81` (`head: 20261226172557`) | **PASS** |
| `rd_internal.firebase_staff_allowlist` rows | `3` | `3` | **PASS** |
| `public.wallet_members` / `wallet_transactions` rows | `1` / `2` | `1` / `2` | **PASS** |
| `public.sessions` / `public.bookings` rows | `1,423` / `171` | `1,423` / `171` | **PASS** |
| `public.pos_bills` / `public.session_bills` rows | `5` / `13` | `5` / `13` | **PASS** |
| `public.daily_token_sequences` rows | `84` | `84` | **PASS** |
| `public.operational_events` / `backup_events` rows | `2,746` / `2,748` | `2,746` / `2,748` | **PASS** |
| `SET ROLE anon; public.get_public_display()` | `200`, keys `profile`, `sessions`, `upcomingBookings` | Returns `object` with exact 3 keys | **PASS** |
| `SET ROLE anon; SELECT FROM public.wallet_members` | Denied (`42501`) | Denied (`permission denied`) | **PASS** |

---

## 4. Scope Boundaries (What Is vs. Is Not Recoverable From This Procedure)

- **Recoverable from encrypted logical archive:** All `public` and `rd_internal` tables, relational data, constraints, indexes, PL/pgSQL RPCs, triggers, RLS policies, custom roles/settings, and `supabase_migrations.schema_migrations` history (`81` records).
- **NOT automatically restored by `pg_dump` alone (Free-plan architectural boundary):**
  1. `auth.*` / `storage.objects` binary files (note `auth.users = 0` for Firebase Auth and `storage.objects = 0` live currently; future avatar binaries require Storage bucket sync before changes).
  2. Supabase Edge Function deployed bundles (`supabase/functions/` kept in Git).
  3. Supabase Secret values (`EDGE_JOB_SECRET`, `GOOGLE_SHEETS_*`, `SUPABASE_SERVICE_ROLE_KEY`), Vault secret plaintext (`rd_dashboard_edge_job_secret`), and Cloudflare Pages secret values (stored safely in platform Vault/Secrets; only names documented).
  4. Scheduled automatic daily snapshots and second-precision PITR (**Paid Pro+ plan only** on Supabase; operator must run manual pre-cutover dump right before any production migration).
