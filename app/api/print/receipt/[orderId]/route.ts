import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getReceiptPrintData } from "@/server/services/printing";

const paramsSchema = z.object({ orderId: z.string().uuid("Invalid order ID.") });

export async function GET(request: Request, context: { params: Promise<{ orderId: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const parsed = paramsSchema.safeParse(await context.params);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid order ID." },
        { status: 400 },
      );
    }
    const receipt = await getReceiptPrintData(getDb(), user, parsed.data.orderId);
    return NextResponse.json({ receipt });
  } catch (err) {
    return toErrorResponse(err);
  }
}
