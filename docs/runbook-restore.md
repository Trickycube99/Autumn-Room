# Backup & Restore Runbook — Autumn Room POS

## Recovery Objectives (PRD 9.8 & D9)

| Metric | Target | Notes |
|---|---|---|
| **RPO (Recovery Point Objective)** | **24 hours** (MVP) | Automated daily database backup; post-launch target is 1 hour (PITR). |
| **RTO (Recovery Time Objective)** | **4 hours** (MVP) | Time from incident declaration to verified service restoration. |
| **Minimum Retention** | **7 days** | Keep at least 7 daily backups; keep monthly archive snapshots outside the primary DB host. |

## Responsible Roles

- **Primary operator:** Technical lead / platform owner with Supabase project access.
- **Business approver:** Autumn Room Owner (must confirm cutover window before restoring production).

## Where Backups Are Stored

- **Production (Supabase Pro, Mumbai / `ap-south-1`):** Managed daily automated backups inside Supabase, plus encrypted off-site `pg_dump` exports stored in restricted object storage (never committed to Git).
- **Local / staging drill:** Written temporarily to `backups/` outside version control (or conversation scratch directory) and removed after verification.

## How to Take a Backup (Manual / Off-Site Export)

### Local Supabase Docker Stack

```powershell
$container = docker ps --format "{{.Names}}" | Where-Object { $_ -like "supabase_db_*" } | Select-Object -First 1
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupFile = "backups/autumn-room-$timestamp.sql"
New-Item -ItemType Directory -Force -Path "backups" | Out-Null
docker exec $container pg_dump -U postgres -d postgres --schema=public --schema=drizzle --extension=btree_gist --no-owner --no-privileges --file="/tmp/ar_backup.sql"
docker cp "${container}:/tmp/ar_backup.sql" $backupFile
```

### Staging / Production (Direct Connection String)

```bash
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --schema=public --file="autumn-room-$(date +%Y%m%d-%H%M%S).dump"
```

Verify the backup file is non-empty and encrypted at rest before copying off-site.

## How to Restore a Backup

1. **Declare maintenance window** and confirm the target environment (staging first, never test directly on production).
2. **Preserve evidence** of the current state (snapshot or dump) before overwriting data.
3. **Create a clean target database** (or use Supabase dashboard Point-in-Time / backup restore for production).
4. **Restore schema and data:**
   ```bash
   # Plain SQL backup
   psql "$TARGET_DATABASE_URL" -v ON_ERROR_STOP=1 -f autumn-room-YYYYMMDD-HHMMSS.sql

   # Custom-format dump
   pg_restore --clean --if-exists --no-owner --no-privileges -d "$TARGET_DATABASE_URL" autumn-room-YYYYMMDD-HHMMSS.dump
   ```
5. **Restore Supabase `public` schema grants** if recreating `public`:
   ```sql
   GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
   GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres, anon, authenticated, service_role;
   GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres, anon, authenticated, service_role;
   GRANT ALL ON ALL ROUTINES IN SCHEMA public TO postgres, anon, authenticated, service_role;
   ```
6. **Verify `pg_cron` jobs** (or run `scripts/run-maintenance-jobs.sql` if `pg_cron` is absent):
   - `autumn_room_purge_idempotency_keys`
   - `autumn_room_purge_rate_limits`
   - `autumn_room_customer_retention_d7`
7. **Run smoke verification against the restored database:**
   - Row counts match source for `businesses`, `users`, `roles`, `permissions`, `orders`, `payments`, `refunds`, `audit_logs`, `stock_movements`.
   - RLS is enabled (`relrowsecurity = true`) on all 10 protected tables.
   - Ledger append-only triggers reject UPDATE/DELETE on `audit_logs`, `payments`, `refunds`, `stock_movements`, `cash_movements`, `order_status_events`.
   - Application `/health` endpoint returns HTTP `200` with `db: "up"`.
8. **Resume operations** and record the restore timestamp, backup used, operator, and measured recovery time in `DECISIONS.md`.

## Automated Restore Drill

Run the local drill script to back up the active local database, restore it into a temporary database (`autumn_room_restore_drill`), run all smoke checks, report the measured RTO, and drop the temporary database:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/restore-drill.ps1
```

## Drill Log

Latest measured drill result is recorded in `DECISIONS.md` (`DEC-46`).
