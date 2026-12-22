import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser, serializeUserSummary } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    return NextResponse.json({ user: serializeUserSummary(user) }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
