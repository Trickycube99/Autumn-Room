import { NextResponse } from "next/server";
import { z } from "zod";
import { PURCHASE_ORDER_STATUSES } from "@/lib/purchasing";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import {
  getPurchaseOrderDetail,
  updatePurchaseOrderStatus,
} from "@/server/services/purchasing";

const paramsSchema = z.object({ id: z.string().uuid("Invalid PO ID.") });

const patchSchema = z.object({
  status: z.enum(PURCHASE_ORDER_STATUSES),
});

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid PO ID." },
        { status: 400 },
      );
    }
    const purchaseOrder = await getPurchaseOrderDetail(getDb(), user, parsedParams.data.id);
    return NextResponse.json({ purchaseOrder });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsedParams = paramsSchema.safeParse(await context.params);
    if (!parsedParams.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid PO ID." },
        { status: 400 },
      );
    }
    const rawBody = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: "Invalid PO status." },
        { status: 400 },
      );
    }
    const purchaseOrder = await updatePurchaseOrderStatus(
      getDb(),
      user,
      parsedParams.data.id,
      parsed.data.status,
    );
    return NextResponse.json({ purchaseOrder });
  } catch (err) {
    return toErrorResponse(err);
  }
}
