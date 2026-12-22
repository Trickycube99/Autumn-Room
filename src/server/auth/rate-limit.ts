interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS_PER_EMAIL = 5;
const MAX_ATTEMPTS_PER_IP = 20;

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
 * Consumes one sign-in/re-auth attempt against both per-email and per-IP windows.
 * Note (DEC-04): in-memory store for single-instance local/pilot deployment.
 */
export function consumeAuthRateLimit(
  email: string,
  ip: string,
  now = Date.now(),
): RateLimitResult {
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
