import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { issueInvoice } from "@/server/services/billing";
import { getOrderDetail } from "@/server/services/order-queries";

const paramsSchema = z.object({ id: z.string().uuid("Invalid order ID.") });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid order ID." },
        { status: 400 },
      );
    }

    const db = getDb();
    const res = await issueInvoice(db, user, parsedParams.data.id);
    const order = await getOrderDetail(db, user, parsedParams.data.id);
    return NextResponse.json(
      { invoice: res.invoice, alreadyIssued: res.alreadyIssued, order },
      { status: res.alreadyIssued ? 200 : 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
