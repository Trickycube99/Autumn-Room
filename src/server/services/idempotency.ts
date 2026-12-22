import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import type { Database, DbTransaction } from "@/server/db";
import { idempotencyKeys } from "@/server/db/schema";

const MAX_KEY_LENGTH = 255;

export class IdempotencyError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "IdempotencyError";
  }
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
  }
  return sorted;
}

export function hashRequestBody(body: unknown): string {
  const serialized = JSON.stringify(canonicalize(body ?? null));
  return createHash("sha256").update(serialized).digest("hex");
}

export function extractIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("Idempotency-Key")?.trim();
  if (!raw) {
    return null;
  }
  if (raw.length > MAX_KEY_LENGTH) {
    throw new IdempotencyError(
      400,
      "INVALID_IDEMPOTENCY_KEY",
      `Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters.`,
    );
  }
  return raw;
}

export interface IdempotentResult<T> {
  replayed: boolean;
  status: number;
  body: T;
}

export interface RunIdempotentInput<T> {
  db: Database;
  key: string;
  userId: string;
  route: string;
  requestBody: unknown;
  execute: (tx: DbTransaction) => Promise<{ status: number; body: T }>;
}

/**
 * Executes a mutation at most once per `(key, userId, route)` within a single
 * database transaction. Replays the stored response for duplicate requests with
 * the same payload hash, and rejects reused keys with a different payload.
 *
 * If `execute` throws, the transaction rolls back including the idempotency row.
 */
export async function runIdempotent<T>(
  input: RunIdempotentInput<T>,
): Promise<IdempotentResult<T>> {
  const trimmedKey = input.key.trim();
  if (!trimmedKey || trimmedKey.length > MAX_KEY_LENGTH) {
    throw new IdempotencyError(
      400,
      "INVALID_IDEMPOTENCY_KEY",
      "A valid Idempotency-Key header is required.",
    );
  }

  const requestHash = hashRequestBody(input.requestBody);

  return input.db.transaction(async (tx) => {
    const inserted = await tx
      .insert(idempotencyKeys)
      .values({
        key: trimmedKey,
        userId: input.userId,
        route: input.route,
        requestHash,
      })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });

    if (inserted.length === 0) {
      const [existing] = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.key, trimmedKey),
            eq(idempotencyKeys.userId, input.userId),
            eq(idempotencyKeys.route, input.route),
          ),
        )
        .for("update")
        .limit(1);

      if (!existing) {
        throw new IdempotencyError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Could not resolve idempotency record.",
        );
      }

      if (existing.requestHash !== requestHash) {
        throw new IdempotencyError(
          409,
          "IDEMPOTENCY_KEY_REUSED",
          "Idempotency-Key was already used with a different request payload.",
        );
      }

      if (existing.responseStatus === null) {
        throw new IdempotencyError(
          409,
          "IDEMPOTENCY_IN_PROGRESS",
          "A request with this Idempotency-Key is already in progress.",
        );
      }

      return {
        replayed: true,
        status: existing.responseStatus,
        body: existing.responseBody as T,
      };
    }

    const result = await input.execute(tx);

    await tx
      .update(idempotencyKeys)
      .set({
        responseStatus: result.status,
        responseBody: result.body as unknown,
      })
      .where(
        and(
          eq(idempotencyKeys.key, trimmedKey),
          eq(idempotencyKeys.userId, input.userId),
          eq(idempotencyKeys.route, input.route),
        ),
      );

    return {
      replayed: false,
      status: result.status,
      body: result.body,
    };
  });
}
