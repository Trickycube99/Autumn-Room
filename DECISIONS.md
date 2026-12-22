# Decisions Log

Records environment deviations and open questions encountered during implementation.

| ID | Package | Topic | Status | Detail |
|---|---|---|---|---|
| ENV-01 | WP-00 | Local Node.js runtime | Noted | `03-tech-stack.md` specifies Node.js 22 LTS. `.nvmrc` is pinned to `22` and CI uses Node `22`, while the local machine currently runs `v24.16.0` (compatible with `engines: ">=22"`). |
| ENV-02 | WP-00 | Local Supabase / Docker status | Resolved | Starting `com.docker.backend.exe` directly as a background daemon brought up Docker Engine `29.5.2`, and `pnpm supabase:start` started the local Supabase stack (Postgres `17.12` on `127.0.0.1:54322`, API on `127.0.0.1:54321`, Studio on `127.0.0.1:54323`, Mailpit on `127.0.0.1:54324`). `com.docker.service` remains Stopped (Manual), and `Docker Desktop.exe` exits after spawning its backend, so interactive local dev should launch Docker Desktop normally from Windows. |
| ENV-03 | WP-00 | Postgres major version alignment | Applied | `supabase init` generated `db.major_version: 17` (satisfies `03-tech-stack.md` "PostgreSQL 16 or later"). CI service container uses `postgres:17-alpine` to match local Supabase. |
| DEC-01 | WP-00 | Baseline migration contents | Applied | `0000_init.sql` only enables `pgcrypto` and `btree_gist` extensions required by `04-data-model.md`. No business tables are created in WP-00; WP-01 creates identity and RBAC tables. |
| DEC-02 | WP-00 | Sentry configuration | Applied | Sentry is wired up for server, edge, and client (`@sentry/nextjs`) with `enabled: Boolean(dsn)`, `tracesSampleRate` (`1.0` non-prod / `0.1` prod), `consoleLoggingIntegration` (`warn`/`error` only), and Session Replay left off to avoid capturing customer PII. DSN is empty locally. |
