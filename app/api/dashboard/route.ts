import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getDashboardOverview } from "@/server/services/reporting";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const dashboard = await getDashboardOverview(getDb(), user);
    return NextResponse.json(dashboard);
  } catch (err) {
    return toErrorResponse(err);
  }
}
