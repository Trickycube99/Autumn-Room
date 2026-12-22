# Decisions Log

Records environment deviations and open questions encountered during implementation.

| ID | Package | Topic | Status | Detail |
|---|---|---|---|---|
| ENV-01 | WP-00 | Local Node.js runtime | Noted | `03-tech-stack.md` specifies Node.js 22 LTS. `.nvmrc` is pinned to `22` and CI uses Node `22`, while the local machine currently runs `v24.16.0` (compatible with `engines: ">=22"`). |
| ENV-02 | WP-00 | Local Supabase / Docker status | Blocked (host) | Docker CLI `29.5.2` and `Docker Desktop.exe` are installed, and `supabase` CLI `3.7.0` is installed as a devDependency (`supabase init` succeeded and generated `supabase/config.jsonc`). However, `com.docker.service` is stopped (Manual) and the Docker daemon pipe (`//./pipe/dockerDesktopLinuxEngine`) was unavailable in this session, so `supabase start` failed with `DockerLifecycleInspectError`. Live `/health` returned `503` (`db.status: "down"`) and `pnpm db:migrate` could not be verified against a live database. A separate Windows service `postgresql-x64-18` is running, but credentials were not guessed or probed. |
| ENV-03 | WP-00 | Postgres major version alignment | Applied | `supabase init` generated `db.major_version: 17` (satisfies `03-tech-stack.md` "PostgreSQL 16 or later"). CI service container uses `postgres:17-alpine` to match local Supabase. |
| DEC-01 | WP-00 | Baseline migration contents | Applied | `0000_init.sql` only enables `pgcrypto` and `btree_gist` extensions required by `04-data-model.md`. No business tables are created in WP-00; WP-01 creates identity and RBAC tables. |
| DEC-02 | WP-00 | Sentry configuration | Applied | Sentry is wired up for server, edge, and client (`@sentry/nextjs`) with `enabled: Boolean(dsn)`, `tracesSampleRate` (`1.0` non-prod / `0.1` prod), `consoleLoggingIntegration` (`warn`/`error` only), and Session Replay left off to avoid capturing customer PII. DSN is empty locally. |
