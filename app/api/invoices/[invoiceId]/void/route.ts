import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { voidInvoice } from "@/server/services/billing";

const paramsSchema = z.object({ invoiceId: z.string().uuid("Invalid invoice ID.") });
const bodySchema = z.object({
  reason: z.string().trim().min(1, "Void reason is required.").max(500),
});

export async function POST(request: Request, context: { params: Promise<{ invoiceId: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid invoice ID." },
        { status: 400 },
      );
    }

    const parsedBody = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsedBody.error.issues[0]?.message ?? "Void reason is required.",
        },
        { status: 400 },
      );
    }

    const invoice = await voidInvoice(
      getDb(),
      user,
      parsedParams.data.invoiceId,
      parsedBody.data.reason,
    );
    return NextResponse.json({ invoice });
  } catch (err) {
    return toErrorResponse(err);
  }
}
