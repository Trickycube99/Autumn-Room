import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getMenuSnapshot } from "@/server/services/menu";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const url = new URL(request.url);
    const search = url.searchParams.get("search") ?? undefined;
    const includeInactive = url.searchParams.get("includeInactive") !== "false";

    const snapshot = await getMenuSnapshot(getDb(), user, { search, includeInactive });
    return NextResponse.json(snapshot, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
