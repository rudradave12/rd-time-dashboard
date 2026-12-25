# Isolated PostgreSQL 17 Migration Validation

This guide documents how to run the repeatable PostgreSQL 17 validation harness (`scripts/test-postgres17-validation.mjs`) against an isolated local PostgreSQL 17 instance or a dedicated non-production staging server.

## Safety Guarantees

- Refuses to target any host containing `dlswlqfmxmcbqtdzsfjf`, `.supabase.co`, or `pooler.supabase.com`.
- Refuses non-local hosts unless `RD_PG17_ALLOW_REMOTE_STAGING=true` is explicitly set.
- Verifies `SHOW server_version_num` is major version `17` (`17xxxx`) before running any DDL.
- Creates a unique disposable database (`rd_pg17_val_<timestamp>_<pid>`) and always drops only that disposable database on exit.
- Uses synthetic test identities and records only; never copies or reads production customer data.
- Never prints connection strings, passwords, or service credentials.

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `RD_PG17_HOST` | `/tmp/pg17/sock` | Unix socket directory or hostname (`127.0.0.1`) |
| `RD_PG17_PORT` | `55432` | PostgreSQL port |
| `RD_PG17_USER` | `postgres` | Admin role used to create/drop the disposable test database |
| `RD_PG17_ADMIN_DB` | `postgres` | Maintenance database for `CREATE DATABASE` / `DROP DATABASE` |
| `RD_PG17_BIN_DIR` | `/tmp/pg17/root/usr/lib/postgresql/17/bin` | Directory containing `psql` (falls back to `psql` on `PATH`) |
| `RD_PG17_LD_LIBRARY_PATH` | `/tmp/pg17/root/usr/lib/x86_64-linux-gnu` | Shared library directory when running extracted Debian PGDG binaries |
| `RD_PG17_ALLOW_REMOTE_STAGING` | `false` | Must be `true` to target a non-local staging host |

## What It Validates

1. Production-equivalent baseline reconstruction through `20261225102703` (including minimal documented `auth`/`storage` compatibility objects and the live-production `wallet_transactions` / `wallet_member_audit` column layout).
2. Exact execution of all three staged migrations in chronological order with `psql -v ON_ERROR_STOP=1`:
   - `20261226010000_rd_persistent_device_sessions.sql`
   - `20261226020000_rd_pos_wallet_split_receivables.sql`
   - `20261226030000_rd_security_definer_search_path_hardening.sql`
3. Before/after historical preservation snapshot of synthetic `PAID` POS bills (`FULL_CASH`, `FULL_UPI`, `PARTIAL_CASH_UPI`) and `pos_bill_payments` rows.
4. All 19 single-active-device scenarios including **true parallel PostgreSQL concurrency** using independent `psql` connections synchronized with advisory locks.
5. Wallet + Split payment modes, accounting equations, `PAID` / `PARTIALLY_PAID` / `UNPAID`, Cash-to-UPI / UPI-to-Cash transitions, multiple subsequent receivable collections, wallet protections, **parallel debit / duplicate bill / receivable collection concurrency**, and admin-only `rd_pos_get_financial_reconciliation` with `Asia/Kolkata` boundaries.
6. Function catalog inspection reporting `NOT_PRESENT` explicitly for any missing overload (never falsely marking skipped targets as passed) and real access-denial tests for `anon`, `authenticated` staff, `authenticated` admin, and `service_role`.

## Running

```bash
# Using a local PostgreSQL 17 server on 127.0.0.1:5432:
RD_PG17_HOST=127.0.0.1 RD_PG17_PORT=5432 RD_PG17_USER=postgres npm run test:postgres17

# Using an isolated user-space Debian PGDG PostgreSQL 17 socket in /tmp/pg17/sock:
npm run test:postgres17
```

This command is intentionally kept separate from `npm test` so standard unit/CI runs without a PostgreSQL 17 server continue to pass cleanly.
