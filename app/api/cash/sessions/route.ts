import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { listCashSessions, openCashSession } from "@/server/services/cash";

const openSchema = z.object({
  tillName: z.string().trim().min(1).max(60).optional(),
  openingCashPaise: z.union([z.string(), z.number().int().nonnegative()]),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const result = await listCashSessions(getDb(), user);
    return NextResponse.json(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = openSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid open session payload.",
        },
        { status: 400 },
      );
    }

    const session = await openCashSession(getDb(), user, {
      tillName: parsed.data.tillName,
      openingCashPaise: BigInt(parsed.data.openingCashPaise),
    });
    return NextResponse.json({ session }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
