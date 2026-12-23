import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCostValuationReport } from "@/server/services/reporting";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const report = await getCostValuationReport(getDb(), user);
    return NextResponse.json(report);
  } catch (err) {
    return toErrorResponse(err);
  }
}
