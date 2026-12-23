import { NextResponse } from "next/server";
import { z } from "zod";
import { PURCHASE_ORDER_STATUSES, type PurchaseOrderStatus } from "@/lib/purchasing";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createPurchaseOrder, listPurchaseOrders } from "@/server/services/purchasing";

const createSchema = z.object({
  supplierId: z.string().uuid("Invalid supplier ID."),
  expectedAt: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected date must be YYYY-MM-DD.")
    .nullable()
    .optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["DRAFT", "SENT"]).optional(),
  items: z
    .array(
      z.object({
        ingredientId: z.string().uuid("Invalid ingredient ID."),
        quantity: z.string().trim().min(1),
        unit: z.string().trim().min(1),
        unitCostPaise: z.union([z.string(), z.number().int().nonnegative()]),
      }),
    )
    .min(1, "Add at least one PO line."),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status");
    const status =
      statusParam && (PURCHASE_ORDER_STATUSES as readonly string[]).includes(statusParam)
        ? (statusParam as PurchaseOrderStatus)
        : undefined;
    const supplierId = url.searchParams.get("supplierId") || undefined;

    const purchaseOrders = await listPurchaseOrders(getDb(), user, { status, supplierId });
    return NextResponse.json({ purchaseOrders });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = createSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid purchase order payload.",
        },
        { status: 400 },
      );
    }

    const purchaseOrder = await createPurchaseOrder(getDb(), user, {
      supplierId: parsed.data.supplierId,
      expectedAt: parsed.data.expectedAt ?? null,
      notes: parsed.data.notes ?? null,
      status: parsed.data.status,
      items: parsed.data.items.map((i) => ({
        ingredientId: i.ingredientId,
        quantity: i.quantity,
        unit: i.unit,
        unitCostPaise: BigInt(i.unitCostPaise),
      })),
    });
    return NextResponse.json({ purchaseOrder }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
