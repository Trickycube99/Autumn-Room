import { NextResponse } from "next/server";
import {
  DEVICE_TRUST_COOKIE,
  LAST_ACTIVITY_COOKIE,
  REAUTH_AT_COOKIE,
  sessionCookieOptions,
} from "@/server/auth/cookies";
import { toErrorResponse } from "@/server/auth/errors";
import { createSupabaseServerClient } from "@/server/auth/supabase";

export async function POST(request: Request) {
  try {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();

    const response = NextResponse.json({ ok: true }, { status: 200 });
    response.cookies.set(LAST_ACTIVITY_COOKIE, "", sessionCookieOptions(0, request));
    response.cookies.set(REAUTH_AT_COOKIE, "", sessionCookieOptions(0, request));
    response.cookies.set(DEVICE_TRUST_COOKIE, "", sessionCookieOptions(0, request));
    return response;
  } catch (err) {
    return toErrorResponse(err);
  }
}
