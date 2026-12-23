import { NextResponse } from "next/server";
import { DATE_PRESETS, resolveIstDateRange, type DatePreset } from "@/lib/reporting";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOperationalReports } from "@/server/services/reporting";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const rawPreset = url.searchParams.get("preset") ?? "today";
    const preset: DatePreset = (DATE_PRESETS as readonly string[]).includes(rawPreset)
      ? (rawPreset as DatePreset)
      : "today";
    const range = resolveIstDateRange(preset, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
    });
    const report = await getOperationalReports(getDb(), user, range);
    return NextResponse.json(report);
  } catch (err) {
    return toErrorResponse(err);
  }
}
