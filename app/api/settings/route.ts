import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getSettingsSnapshot } from "@/server/services/settings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const snapshot = await getSettingsSnapshot(getDb(), user);
    return NextResponse.json(snapshot, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
