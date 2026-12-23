import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getKitchenTicketPrintData } from "@/server/services/printing";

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
    const ticket = await getKitchenTicketPrintData(getDb(), user, parsed.data.orderId);
    return NextResponse.json({ ticket });
  } catch (err) {
    return toErrorResponse(err);
  }
}
