import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createDeliveryArea, listDeliveryAreas } from "@/server/services/customers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const areas = await listDeliveryAreas(getDb(), user.businessId);
    return NextResponse.json({ deliveryAreas: areas }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const createSchema = z.object({
  name: z.string().trim().min(1, "Area name is required.").max(100),
  deliveryFeePaise: z
    .string()
    .trim()
    .regex(/^\d+$/, "Delivery fee must be a non-negative integer in paise."),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid data." },
        { status: 400 },
      );
    }

    const area = await createDeliveryArea(getDb(), user, {
      name: parsed.data.name,
      deliveryFeePaise: BigInt(parsed.data.deliveryFeePaise),
    });
    return NextResponse.json({ deliveryArea: area }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
