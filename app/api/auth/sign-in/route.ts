import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isTrustedDeviceSessionEnabled } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  DEVICE_TRUST_COOKIE,
  LAST_ACTIVITY_COOKIE,
  REAUTH_AT_COOKIE,
  REAUTH_WINDOW_MS,
  getSessionTimeoutMs,
  sessionCookieOptions,
  signDeviceTrust,
  signTimestamp,
} from "@/server/auth/cookies";
import { AuthError, toErrorResponse } from "@/server/auth/errors";
import {
  consumeSharedAuthRateLimit,
  getClientIp,
  resetSharedAuthRateLimit,
} from "@/server/auth/rate-limit";
import { loadUserWithPermissions, serializeUserSummary } from "@/server/auth/session";
import { createSupabaseServerClient } from "@/server/auth/supabase";
import { getDb } from "@/server/db";
import { users } from "@/server/db/schema";

const signInSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
  trustDevice: z.boolean().optional(),
});

export async function POST(request: Request) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { code: "INVALID_JSON", message: "Request body must be valid JSON." },
        { status: 400 },
      );
    }

    const parsed = signInSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Enter a valid email and password." },
        { status: 400 },
      );
    }

    const email = parsed.data.email.toLowerCase();
    const ip = getClientIp(request);
    const db = getDb();
    const rate = await consumeSharedAuthRateLimit(db, email, ip);

    if (!rate.allowed) {
      logger.warn("auth.sign_in.rate_limited", {
        code: "RATE_LIMITED",
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      throw new AuthError(
        429,
        "RATE_LIMITED",
        `Too many sign-in attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        rate.retryAfterSeconds,
      );
    }

    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password: parsed.data.password,
    });

    if (error || !data.user) {
      logger.warn("auth.sign_in.failed", { code: "INVALID_CREDENTIALS" });
      throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }

    const appUser = await loadUserWithPermissions(data.user.id);
    if (!appUser || !appUser.isActive) {
      await supabase.auth.signOut();
      const code = appUser && !appUser.isActive ? "ACCOUNT_DEACTIVATED" : "ACCOUNT_NOT_PROVISIONED";
      logger.warn("auth.sign_in.rejected", { code });
      throw new AuthError(
        401,
        code,
        code === "ACCOUNT_DEACTIVATED"
          ? "This account has been deactivated."
          : "This account is not configured for Autumn Room POS.",
      );
    }

    await resetSharedAuthRateLimit(db, email, ip);

    const now = Date.now();
    await db
      .update(users)
      .set({ lastSeenAt: new Date(now), updatedAt: new Date(now) })
      .where(eq(users.id, appUser.id));

    const trustedFlagEnabled = isTrustedDeviceSessionEnabled();
    const trustDevice = trustedFlagEnabled && parsed.data.trustDevice === true;
    const timeoutMs = getSessionTimeoutMs(trustDevice, trustedFlagEnabled);
    const timeoutSeconds = Math.floor(timeoutMs / 1000);

    const response = NextResponse.json(
      { user: serializeUserSummary(appUser), trustedDevice: trustDevice },
      { status: 200 },
    );

    response.cookies.set(
      LAST_ACTIVITY_COOKIE,
      signTimestamp(now, appUser.id),
      sessionCookieOptions(timeoutSeconds, request),
    );
    response.cookies.set(
      DEVICE_TRUST_COOKIE,
      trustDevice ? signDeviceTrust(appUser.id) : "",
      sessionCookieOptions(trustDevice ? timeoutSeconds : 0, request),
    );
    // Re-auth window is always 5 minutes, even on trusted devices (PRD 9.5 / DEC-05).
    response.cookies.set(
      REAUTH_AT_COOKIE,
      signTimestamp(now, appUser.id),
      sessionCookieOptions(Math.floor(REAUTH_WINDOW_MS / 1000), request),
    );

    logger.info("auth.sign_in.succeeded", {
      userId: appUser.id,
      roleKey: appUser.roleKey,
      trustedDevice: trustDevice,
    });
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
