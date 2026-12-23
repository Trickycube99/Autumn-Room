import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { recordPaidOut } from "@/server/services/cash";

const paramsSchema = z.object({ id: z.string().uuid("Invalid session ID.") });

const bodySchema = z.object({
  amountPaise: z.union([z.string(), z.number().int().positive()]),
  reason: z.string().trim().min(1, "Reason is required.").max(300),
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
          message: parsed.error.issues[0]?.message ?? "Invalid paid-out payload.",
        },
        { status: 400 },
      );
    }

    const movement = await recordPaidOut(getDb(), user, {
      sessionId: parsedParams.data.id,
      amountPaise: BigInt(parsed.data.amountPaise),
      reason: parsed.data.reason,
    });
    return NextResponse.json({ movement }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
