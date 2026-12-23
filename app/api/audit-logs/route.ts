import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { queryAuditLogs } from "@/server/services/staff";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const logs = await queryAuditLogs(getDb(), user, {
      actorUserId: url.searchParams.get("actorUserId") || undefined,
      action: url.searchParams.get("action") || undefined,
      entityType: url.searchParams.get("entityType") || undefined,
      entityId: url.searchParams.get("entityId") || undefined,
      fromIst: url.searchParams.get("from") || undefined,
      toIst: url.searchParams.get("to") || undefined,
      limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
    });
    return NextResponse.json({ logs });
  } catch (err) {
    return toErrorResponse(err);
  }
}
