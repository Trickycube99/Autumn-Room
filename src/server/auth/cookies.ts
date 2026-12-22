import { createHmac, timingSafeEqual } from "crypto";
import { getSessionSigningSecret } from "@/lib/env";

export const LAST_ACTIVITY_COOKIE = "ar_last_activity";
export const REAUTH_AT_COOKIE = "ar_reauth_at";

/** PRD 9.5: 12 hours inactivity timeout on desktop. */
export const DESKTOP_INACTIVITY_TIMEOUT_MS = 12 * 60 * 60 * 1000;

/** Recent re-auth window for sensitive actions. */
export const REAUTH_WINDOW_MS = 5 * 60 * 1000;

export function signTimestamp(timestampMs: number, userId: string): string {
  const payload = `${userId}.${timestampMs}`;
  const sig = createHmac("sha256", getSessionSigningSecret()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifySignedTimestamp(
  cookieValue: string | undefined,
  expectedUserId: string,
): number | null {
  if (!cookieValue) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return null;
  const [userId, tsRaw, sigHex] = parts;
  if (!userId || !tsRaw || !sigHex) return null;
  if (userId !== expectedUserId) return null;

  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || ts <= 0) return null;

  const expectedSig = createHmac("sha256", getSessionSigningSecret())
    .update(`${userId}.${tsRaw}`)
    .digest("hex");

  const actualBuf = Buffer.from(sigHex, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(actualBuf, expectedBuf)) return null;

  return ts;
}

export function isRequestSecure(request?: Request): boolean {
  if (request) {
    const proto = request.headers.get("x-forwarded-proto");
    if (proto) {
      return proto.split(",")[0]?.trim() === "https";
    }
    return request.url.startsWith("https://");
  }
  return process.env.NEXT_PUBLIC_APP_URL?.startsWith("https://") ?? false;
}

export function sessionCookieOptions(maxAgeSeconds: number, request?: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: isRequestSecure(request),
    maxAge: maxAgeSeconds,
  };
}
