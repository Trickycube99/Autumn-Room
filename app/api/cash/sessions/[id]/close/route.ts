import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { closeCashSession } from "@/server/services/cash";

const paramsSchema = z.object({ id: z.string().uuid("Invalid session ID.") });

const bodySchema = z.object({
  countedClosingPaise: z.union([z.string(), z.number().int().nonnegative()]),
  varianceReason: z.string().trim().max(400).nullable().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid session ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid close session payload.",
        },
        { status: 400 },
      );
    }

    const session = await closeCashSession(getDb(), user, {
      sessionId: parsedParams.data.id,
      countedClosingPaise: BigInt(parsed.data.countedClosingPaise),
      varianceReason: parsed.data.varianceReason ?? null,
    });
    return NextResponse.json({ session });
  } catch (err) {
    return toErrorResponse(err);
  }
}
