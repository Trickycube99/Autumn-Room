import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCustomerProfile, updateCustomer } from "@/server/services/customers";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const { id } = await context.params;
    const url = new URL(request.url);
    const fulfilmentRaw = url.searchParams.get("fulfilment");
    const fulfilment =
      fulfilmentRaw === "DELIVERY" || fulfilmentRaw === "PICKUP" ? fulfilmentRaw : undefined;

    const result = await getCustomerProfile(
      getDb(),
      user,
      id,
      fulfilment ? { fulfilment } : undefined,
    );
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const patchSchema = z.object({
  name: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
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

    const customer = await updateCustomer(getDb(), user, id, parsed.data);
    return NextResponse.json({ customer }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
