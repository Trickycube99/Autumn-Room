import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { addCustomerAddress } from "@/server/services/customers";

const schema = z.object({
  line1: z.string().trim().min(1, "Address line 1 is required.").max(200),
  line2: z.string().trim().max(200).nullable().optional(),
  landmark: z.string().trim().max(120).nullable().optional(),
  deliveryAreaId: z.string().uuid().nullable().optional(),
  isDefault: z.boolean().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message ?? "Invalid address.",
        },
        { status: 400 },
      );
    }

    const address = await addCustomerAddress(getDb(), user, id, parsed.data);
    return NextResponse.json({ address }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
