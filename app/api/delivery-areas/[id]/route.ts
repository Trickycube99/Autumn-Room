import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { updateDeliveryArea } from "@/server/services/customers";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  deliveryFeePaise: z
    .string()
    .trim()
    .regex(/^\d+$/, "Delivery fee must be a non-negative integer in paise.")
    .optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = patchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid data." },
        { status: 400 },
      );
    }

    const area = await updateDeliveryArea(getDb(), user, id, {
      name: parsed.data.name,
      deliveryFeePaise:
        parsed.data.deliveryFeePaise !== undefined
          ? BigInt(parsed.data.deliveryFeePaise)
          : undefined,
      isActive: parsed.data.isActive,
    });
    return NextResponse.json({ deliveryArea: area }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
