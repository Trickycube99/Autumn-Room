import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { upsertOrderTarget } from "@/server/services/settings";

const targetSchema = z.object({
  categoryId: z.string().uuid().nullable(),
  targetMinutes: z.number().int().min(1).max(240),
});

export async function PUT(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = targetSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid target minutes.",
        },
        { status: 400 },
      );
    }

    const updated = await upsertOrderTarget(getDb(), user, parsed.data);
    return NextResponse.json({ orderTarget: updated }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
