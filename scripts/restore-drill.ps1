param(
  [string]$BackupDir = "$env:TEMP\autumn-room-backups"
)

$ErrorActionPreference = "Stop"

$container = docker ps --format "{{.Names}}" | Where-Object { $_ -like "supabase_db_*" } | Select-Object -First 1
if (-not $container) {
  throw "Local Supabase Postgres container not found. Start local Supabase first."
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dumpFile = Join-Path $BackupDir "autumn-room-drill-$timestamp.sql"
$tempDb = "autumn_room_restore_drill"

Write-Output "[1/5] Taking pg_dump backup from $container ..."
docker exec $container pg_dump -U postgres -d postgres --schema=public --schema=drizzle --extension=btree_gist --no-owner --no-privileges --file="/tmp/ar_drill.sql"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
docker cp "${container}:/tmp/ar_drill.sql" $dumpFile
if ($LASTEXITCODE -ne 0) { throw "docker cp out failed" }
$sizeBytes = (Get-Item $dumpFile).Length
Write-Output "BACKUP_FILE=$dumpFile"
Write-Output "BACKUP_SIZE_BYTES=$sizeBytes"

Write-Output "[2/5] Recording source row counts ..."
$sourceCounts = docker exec $container psql -U postgres -d postgres -Atc @"
SELECT
  (SELECT count(*) FROM public.businesses) || ',' ||
  (SELECT count(*) FROM public.users) || ',' ||
  (SELECT count(*) FROM public.roles) || ',' ||
  (SELECT count(*) FROM public.permissions) || ',' ||
  (SELECT count(*) FROM public.orders) || ',' ||
  (SELECT count(*) FROM public.payments) || ',' ||
  (SELECT count(*) FROM public.audit_logs);
"@
Write-Output "SOURCE_COUNTS=$sourceCounts"

Write-Output "[3/5] Recreating temporary restore database '$tempDb' ..."
docker exec $container psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $tempDb;" -c "CREATE DATABASE $tempDb;"
if ($LASTEXITCODE -ne 0) { throw "Failed to create $tempDb" }
docker exec $container psql -U postgres -d $tempDb -v ON_ERROR_STOP=1 -c "CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; DROP SCHEMA IF EXISTS public CASCADE;" > $null
if ($LASTEXITCODE -ne 0) { throw "Failed to enable extensions in $tempDb" }
# Create Supabase role stubs only if missing (needed for service_role RLS policy in dump)
docker exec $container psql -U postgres -d $tempDb -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF; END `$`$;" > $null

$restoreStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
try {
  Write-Output "[4/5] Restoring backup into '$tempDb' and timing recovery ..."
  docker exec $container psql -U postgres -d $tempDb -v ON_ERROR_STOP=1 -f "/tmp/ar_drill.sql" > $null
  if ($LASTEXITCODE -ne 0) { throw "psql restore failed" }
  $restoreStopwatch.Stop()
  $restoreMs = $restoreStopwatch.ElapsedMilliseconds
  Write-Output "RESTORE_TIME_MS=$restoreMs"

  Write-Output "[5/5] Running smoke verification against '$tempDb' ..."
  $restoredCounts = docker exec $container psql -U postgres -d $tempDb -Atc @"
SELECT
  (SELECT count(*) FROM public.businesses) || ',' ||
  (SELECT count(*) FROM public.users) || ',' ||
  (SELECT count(*) FROM public.roles) || ',' ||
  (SELECT count(*) FROM public.permissions) || ',' ||
  (SELECT count(*) FROM public.orders) || ',' ||
  (SELECT count(*) FROM public.payments) || ',' ||
  (SELECT count(*) FROM public.audit_logs);
"@
  Write-Output "RESTORED_COUNTS=$restoredCounts"
  if ($restoredCounts.Trim() -ne $sourceCounts.Trim()) {
    throw "Row count mismatch! source=$sourceCounts restored=$restoredCounts"
  }

  $rlsCount = docker exec $container psql -U postgres -d $tempDb -Atc @"
SELECT count(*) FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'customers','customer_addresses','payments','refunds',
    'cash_sessions','cash_movements','audit_logs','orders','order_items','stock_movements'
  )
  AND c.relrowsecurity = true;
"@
  Write-Output "RLS_ENABLED_TABLES=$($rlsCount.Trim())"
  if ([int]$rlsCount.Trim() -ne 10) {
    throw "Expected 10 RLS-enabled tables, found $rlsCount"
  }

  $triggerCount = docker exec $container psql -U postgres -d $tempDb -Atc @"
SELECT count(*) FROM pg_trigger
WHERE tgname IN (
  'audit_logs_append_only',
  'payments_append_only',
  'refunds_append_only',
  'stock_movements_append_only',
  'cash_movements_append_only',
  'order_status_events_append_only'
);
"@
  Write-Output "APPEND_ONLY_TRIGGERS=$($triggerCount.Trim())"
  if ([int]$triggerCount.Trim() -lt 6) {
    throw "Expected at least 6 append-only triggers, found $triggerCount"
  }

  Write-Output "RESTORE_DRILL_PASSED=true"
} finally {
  docker exec $container psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS $tempDb;" > $null 2>&1
  docker exec $container rm -f "/tmp/ar_drill.sql" > $null 2>&1
}
