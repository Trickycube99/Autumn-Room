import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import {
  REAUTH_AT_COOKIE,
  REAUTH_WINDOW_MS,
  sessionCookieOptions,
  signTimestamp,
} from "@/server/auth/cookies";
import { AuthError, toErrorResponse } from "@/server/auth/errors";
import {
  consumeSharedAuthRateLimit,
  getClientIp,
  resetSharedAuthRateLimit,
} from "@/server/auth/rate-limit";
import { requireUser } from "@/server/auth/session";
import { createSupabaseEphemeralClient } from "@/server/auth/supabase";
import { getDb } from "@/server/db";

const reauthSchema = z.object({
  password: z.string().min(1, "Enter your password."),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    if (!user.email) {
      throw new AuthError(403, "REAUTH_UNAVAILABLE", "No email is linked to this account.");
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { code: "INVALID_JSON", message: "Request body must be valid JSON." },
        { status: 400 },
      );
    }

    const parsed = reauthSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Enter your password." },
        { status: 400 },
      );
    }

    const ip = getClientIp(request);
    const db = getDb();
    const rate = await consumeSharedAuthRateLimit(db, `reauth:${user.email}`, ip);
    if (!rate.allowed) {
      logger.warn("auth.reauth.rate_limited", {
        userId: user.id,
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      throw new AuthError(
        429,
        "RATE_LIMITED",
        `Too many password verification attempts. Try again in ${rate.retryAfterSeconds} seconds.`,
        rate.retryAfterSeconds,
      );
    }

    const verifier = createSupabaseEphemeralClient();
    const { data, error } = await verifier.auth.signInWithPassword({
      email: user.email,
      password: parsed.data.password,
    });

    if (error || !data.user || data.user.id !== user.id) {
      logger.warn("auth.reauth.failed", { userId: user.id });
      throw new AuthError(401, "INVALID_CREDENTIALS", "Incorrect password.");
    }

    await resetSharedAuthRateLimit(db, `reauth:${user.email}`, ip);

    const now = Date.now();
    const response = NextResponse.json(
      { ok: true, reauthenticatedAt: new Date(now).toISOString() },
      { status: 200 },
    );

    response.cookies.set(
      REAUTH_AT_COOKIE,
      signTimestamp(now, user.id),
      sessionCookieOptions(Math.floor(REAUTH_WINDOW_MS / 1000), request),
    );

    logger.info("auth.reauth.succeeded", { userId: user.id });
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
