import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import {
  DESKTOP_INACTIVITY_TIMEOUT_MS,
  LAST_ACTIVITY_COOKIE,
  REAUTH_AT_COOKIE,
  REAUTH_WINDOW_MS,
  sessionCookieOptions,
  signTimestamp,
} from "@/server/auth/cookies";
import { AuthError, toErrorResponse } from "@/server/auth/errors";
import {
  consumeAuthRateLimit,
  getClientIp,
  resetAuthRateLimit,
} from "@/server/auth/rate-limit";
import { loadUserWithPermissions, serializeUserSummary } from "@/server/auth/session";
import { createSupabaseServerClient } from "@/server/auth/supabase";
import { getDb } from "@/server/db";
import { users } from "@/server/db/schema";

const signInSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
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
    const rate = consumeAuthRateLimit(email, ip);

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

    resetAuthRateLimit(email, ip);

    const now = Date.now();
    await getDb()
      .update(users)
      .set({ lastSeenAt: new Date(now), updatedAt: new Date(now) })
      .where(eq(users.id, appUser.id));

    const response = NextResponse.json(
      { user: serializeUserSummary(appUser) },
      { status: 200 },
    );

    response.cookies.set(
      LAST_ACTIVITY_COOKIE,
      signTimestamp(now, appUser.id),
      sessionCookieOptions(Math.floor(DESKTOP_INACTIVITY_TIMEOUT_MS / 1000), request),
    );
    response.cookies.set(
      REAUTH_AT_COOKIE,
      signTimestamp(now, appUser.id),
      sessionCookieOptions(Math.floor(REAUTH_WINDOW_MS / 1000), request),
    );

    logger.info("auth.sign_in.succeeded", { userId: appUser.id, roleKey: appUser.roleKey });
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
