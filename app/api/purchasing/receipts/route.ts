import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getPurchaseHistory, postGoodsReceipt } from "@/server/services/purchasing";

const postSchema = z.object({
  purchaseOrderId: z.string().uuid("Invalid PO ID.").nullable().optional(),
  supplierId: z.string().uuid("Invalid supplier ID."),
  supplierInvoiceRef: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  items: z
    .array(
      z.object({
        ingredientId: z.string().uuid("Invalid ingredient ID."),
        quantity: z.string().trim().min(1),
        unit: z.string().trim().min(1),
        unitCostPaise: z.union([z.string(), z.number().int().nonnegative()]),
        batchCode: z.string().trim().max(80).nullable().optional(),
        expiryDate: z
          .string()
          .trim()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Expiry date must be YYYY-MM-DD.")
          .nullable()
          .optional(),
      }),
    )
    .min(1, "Add at least one receipt line."),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const history = await getPurchaseHistory(getDb(), user);
    return NextResponse.json({ history });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const rawBody = await request.json().catch(() => null);
    const parsed = postSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid goods receipt payload.",
        },
        { status: 400 },
      );
    }

    const idempotencyKey = request.headers.get("Idempotency-Key");
    const result = await postGoodsReceipt(
      getDb(),
      user,
      {
        purchaseOrderId: parsed.data.purchaseOrderId ?? null,
        supplierId: parsed.data.supplierId,
        supplierInvoiceRef: parsed.data.supplierInvoiceRef ?? null,
        notes: parsed.data.notes ?? null,
        items: parsed.data.items.map((i) => ({
          ingredientId: i.ingredientId,
          quantity: i.quantity,
          unit: i.unit,
          unitCostPaise: BigInt(i.unitCostPaise),
          batchCode: i.batchCode ?? null,
          expiryDate: i.expiryDate ?? null,
        })),
      },
      idempotencyKey,
    );

    return NextResponse.json({ receipt: result.body }, { status: result.status });
  } catch (err) {
    return toErrorResponse(err);
  }
}
