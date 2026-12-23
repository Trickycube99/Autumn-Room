import { sql } from "drizzle-orm";
import type { Database } from "@/server/db";

export interface RetentionJobRow {
  customerId: string;
  lastActivityAt: string;
  anonymized: boolean;
}

/**
 * Purges `idempotency_keys` older than 24 hours via the DB function `purge_expired_idempotency_keys`.
 */
export async function purgeExpiredIdempotencyKeys(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const rows = await db.execute<{ deleted_count: number }>(
    sql`SELECT public.purge_expired_idempotency_keys(${now.toISOString()}::timestamptz) AS deleted_count`,
  );
  return Number(rows[0]?.deleted_count ?? 0);
}

/**
 * Purges expired rows from the shared `rate_limits` store.
 */
export async function purgeExpiredRateLimits(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const rows = await db.execute<{ deleted_count: number }>(
    sql`SELECT public.purge_expired_rate_limits(${now.toISOString()}::timestamptz) AS deleted_count`,
  );
  return Number(rows[0]?.deleted_count ?? 0);
}

/**
 * Runs D7 customer retention anonymization via `public.anonymize_inactive_customers`.
 * - `dryRun: true`: lists candidates matching WP-04 `findRetentionCandidates` and writes nothing.
 * - `dryRun: false`: scrubs name/phone/address PII, keeps order totals/tax/dates, and writes
 *   one `audit_logs` row per anonymized customer.
 */
export async function runCustomerRetentionJob(
  db: Database,
  businessId: string,
  options: { asOf?: Date; dryRun?: boolean } = {},
): Promise<RetentionJobRow[]> {
  const asOf = options.asOf ?? new Date();
  const dryRun = options.dryRun ?? true;

  const rows = await db.execute<{
    customer_id: string;
    last_activity_at: Date | string;
    anonymized: boolean;
  }>(
    sql`SELECT customer_id, last_activity_at, anonymized
        FROM public.anonymize_inactive_customers(
          ${businessId}::uuid,
          ${asOf.toISOString()}::timestamptz,
          ${dryRun}::boolean
        )`,
  );

  return rows.map((r) => ({
    customerId: String(r.customer_id),
    lastActivityAt:
      r.last_activity_at instanceof Date
        ? r.last_activity_at.toISOString()
        : new Date(r.last_activity_at).toISOString(),
    anonymized: Boolean(r.anonymized),
  }));
}
