import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "@/server/db";
import { rateLimits } from "@/server/db/schema";
import { AuthError } from "./errors";

interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS_PER_EMAIL = 5;
const MAX_ATTEMPTS_PER_IP = 20;

export const WRITE_RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const WRITE_RATE_LIMIT_MAX_PER_USER = 30;

const buckets = new Map<string, Bucket>();

function pruneExpired(now: number) {
  if (buckets.size < 500) return;
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

function getOrCreateBucket(key: string, now: number): Bucket {
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    const fresh: Bucket = { count: 0, resetAt: now + WINDOW_MS };
    buckets.set(key, fresh);
    return fresh;
  }
  return existing;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * Pure in-memory window limiter retained for unit testing window math.
 * Route handlers use `consumeSharedAuthRateLimit` / `consumeWriteRateLimit`
 * backed by Postgres `rate_limits` (DEC-04 resolved in WP-19).
 */
export function consumeAuthRateLimit(email: string, ip: string, now = Date.now()): RateLimitResult {
  pruneExpired(now);

  const emailKey = `email:${email.trim().toLowerCase()}`;
  const ipKey = `ip:${ip.trim() || "unknown"}`;

  const emailBucket = getOrCreateBucket(emailKey, now);
  const ipBucket = getOrCreateBucket(ipKey, now);

  if (emailBucket.count >= MAX_ATTEMPTS_PER_EMAIL || ipBucket.count >= MAX_ATTEMPTS_PER_IP) {
    const retryMs = Math.max(emailBucket.resetAt, ipBucket.resetAt) - now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)),
      remaining: 0,
    };
  }

  emailBucket.count += 1;
  ipBucket.count += 1;

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(
      0,
      Math.min(MAX_ATTEMPTS_PER_EMAIL - emailBucket.count, MAX_ATTEMPTS_PER_IP - ipBucket.count),
    ),
  };
}

export function resetAuthRateLimit(email: string, ip: string): void {
  buckets.delete(`email:${email.trim().toLowerCase()}`);
  buckets.delete(`ip:${ip.trim() || "unknown"}`);
}

export function clearAllAuthRateLimits(): void {
  buckets.clear();
}

// ---------------------------------------------------------------------------
// Shared Postgres rate limiter (DEC-04 resolved in WP-19; works across processes)
// ---------------------------------------------------------------------------

function computeWindowStart(nowMs: number, windowMs: number): { start: Date; expires: Date } {
  const startMs = Math.floor(nowMs / windowMs) * windowMs;
  return { start: new Date(startMs), expires: new Date(startMs + windowMs) };
}

export async function consumeSharedRateLimit(
  db: Database,
  params: { bucket: string; limit: number; windowMs: number; now?: number },
): Promise<RateLimitResult> {
  const nowMs = params.now ?? Date.now();
  const { start, expires } = computeWindowStart(nowMs, params.windowMs);

  // Best-effort cleanup of very old buckets (keeps table small without blocking callers)
  if (Math.random() < 0.02) {
    await db
      .delete(rateLimits)
      .where(lt(rateLimits.expiresAt, new Date(nowMs)))
      .catch(() => undefined);
  }

  const [row] = await db
    .insert(rateLimits)
    .values({
      bucket: params.bucket,
      windowStart: start,
      hits: 1,
      expiresAt: expires,
    })
    .onConflictDoUpdate({
      target: [rateLimits.bucket, rateLimits.windowStart],
      set: { hits: sql`${rateLimits.hits} + 1` },
    })
    .returning({ hits: rateLimits.hits, expiresAt: rateLimits.expiresAt });

  const hits = row?.hits ?? 1;
  const expiresAtMs = row?.expiresAt ? row.expiresAt.getTime() : expires.getTime();
  if (hits > params.limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000)),
      remaining: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, params.limit - hits),
  };
}

export async function consumeSharedAuthRateLimit(
  db: Database,
  email: string,
  ip: string,
  now = Date.now(),
): Promise<RateLimitResult> {
  const emailBucket = `auth:email:${email.trim().toLowerCase()}`;
  const ipBucket = `auth:ip:${ip.trim() || "unknown"}`;

  const [emailRes, ipRes] = await Promise.all([
    consumeSharedRateLimit(db, {
      bucket: emailBucket,
      limit: MAX_ATTEMPTS_PER_EMAIL,
      windowMs: WINDOW_MS,
      now,
    }),
    consumeSharedRateLimit(db, {
      bucket: ipBucket,
      limit: MAX_ATTEMPTS_PER_IP,
      windowMs: WINDOW_MS,
      now,
    }),
  ]);

  if (!emailRes.allowed || !ipRes.allowed) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(emailRes.retryAfterSeconds, ipRes.retryAfterSeconds),
      remaining: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.min(emailRes.remaining, ipRes.remaining),
  };
}

export async function resetSharedAuthRateLimit(
  db: Database,
  email: string,
  ip: string,
  now = Date.now(),
): Promise<void> {
  const { start } = computeWindowStart(now, WINDOW_MS);
  const emailBucket = `auth:email:${email.trim().toLowerCase()}`;
  const ipBucket = `auth:ip:${ip.trim() || "unknown"}`;
  await db
    .delete(rateLimits)
    .where(and(eq(rateLimits.bucket, emailBucket), eq(rateLimits.windowStart, start)));
  await db
    .delete(rateLimits)
    .where(and(eq(rateLimits.bucket, ipBucket), eq(rateLimits.windowStart, start)));
}

/**
 * Enforces 30 writes per minute per user using the shared Postgres `rate_limits` store.
 * Throws HTTP 429 on the 31st write in the current 1-minute window.
 */
export async function consumeWriteRateLimit(
  db: Database,
  userId: string,
  now = Date.now(),
): Promise<RateLimitResult> {
  const result = await consumeSharedRateLimit(db, {
    bucket: `write:user:${userId}`,
    limit: WRITE_RATE_LIMIT_MAX_PER_USER,
    windowMs: WRITE_RATE_LIMIT_WINDOW_MS,
    now,
  });
  if (!result.allowed) {
    throw new AuthError(
      429,
      "RATE_LIMITED",
      `Too many write requests. Try again in ${result.retryAfterSeconds} seconds.`,
      result.retryAfterSeconds,
    );
  }
  return result;
}

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}
