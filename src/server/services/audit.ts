import type { DbOrTx } from "@/server/db";
import { auditLogs, type AuditLog } from "@/server/db/schema";

const REDACTED_KEYS = new Set([
  "password",
  "token",
  "access_token",
  "refresh_token",
  "secret",
  "authorization",
  "api_key",
  "apikey",
]);

function redactSensitive(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactSensitive);
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = REDACTED_KEYS.has(key.toLowerCase()) ? "[REDACTED]" : redactSensitive(val);
  }
  return out;
}

export interface WriteAuditInput {
  businessId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Writes an append-only audit log row inside the caller's database transaction.
 * If the caller's transaction rolls back, the audit row rolls back with it.
 */
export async function writeAudit(tx: DbOrTx, input: WriteAuditInput): Promise<AuditLog> {
  const [row] = await tx
    .insert(auditLogs)
    .values({
      businessId: input.businessId,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      beforeJson: input.before !== undefined ? redactSensitive(input.before) : null,
      afterJson: input.after !== undefined ? redactSensitive(input.after) : null,
      reason: input.reason ?? null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    })
    .returning();

  if (!row) {
    throw new Error("Failed to insert audit_logs entry");
  }

  return row;
}
