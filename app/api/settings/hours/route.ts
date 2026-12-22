import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { replaceOperatingHours } from "@/server/services/settings";

const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

const hoursSchema = z.object({
  hours: z.array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      opensAt: z.string().regex(timeRe, "Use HH:MM (24-hour) format."),
      closesAt: z.string().regex(timeRe, "Use HH:MM (24-hour) format."),
    }),
  ),
});

export async function PUT(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });

    const rawBody = await request.json().catch(() => null);
    const parsed = hoursSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid operating hours.",
        },
        { status: 400 },
      );
    }

    const updated = await replaceOperatingHours(getDb(), user, parsed.data.hours);
    return NextResponse.json(
      {
        operatingHours: updated.map((h) => ({
          id: h.id,
          weekday: h.weekday,
          opensAt: h.opensAt.slice(0, 5),
          closesAt: h.closesAt.slice(0, 5),
        })),
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
