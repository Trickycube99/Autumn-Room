import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import {
  listTillPrinterSettings,
  upsertTillPrinterSchema,
  upsertTillPrinterSetting,
} from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const printers = await listTillPrinterSettings(getDb(), user);
    return NextResponse.json({ printers }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const json = await request.json();
    const parsed = upsertTillPrinterSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid printer settings.",
        },
        { status: 400 },
      );
    }
    const printer = await upsertTillPrinterSetting(getDb(), user, parsed.data);
    return NextResponse.json({ printer }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
