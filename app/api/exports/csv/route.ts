import { NextResponse } from "next/server";
import { DATE_PRESETS, resolveIstDateRange, type DatePreset } from "@/lib/reporting";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { EXPORT_KINDS, generateCsvExport, type ExportKind } from "@/server/services/reporting";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const url = new URL(request.url);
    const rawKind = url.searchParams.get("kind") ?? "orders";
    if (!(EXPORT_KINDS as readonly string[]).includes(rawKind)) {
      return NextResponse.json(
        {
          code: "INVALID_EXPORT_KIND",
          message: "Export kind must be orders, sales, inventory, or purchases.",
        },
        { status: 400 },
      );
    }
    const rawPreset = url.searchParams.get("preset") ?? "today";
    const preset: DatePreset = (DATE_PRESETS as readonly string[]).includes(rawPreset)
      ? (rawPreset as DatePreset)
      : "today";
    const range = resolveIstDateRange(preset, {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
    });

    const result = await generateCsvExport(getDb(), user, {
      kind: rawKind as ExportKind,
      fromIst: range.fromIst,
      toIst: range.toIst,
    });

    return new NextResponse(result.csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
