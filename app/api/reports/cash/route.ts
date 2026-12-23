import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCashReconciliationReport } from "@/server/services/cash";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const sessionId = new URL(request.url).searchParams.get("sessionId") || undefined;
    const report = await getCashReconciliationReport(getDb(), user, sessionId);
    return NextResponse.json(report);
  } catch (err) {
    return toErrorResponse(err);
  }
}
