import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { createCustomer, lookupCustomers } from "@/server/services/customers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? undefined;
    const phone = url.searchParams.get("phone") ?? undefined;
    const fulfilmentRaw = url.searchParams.get("fulfilment");
    const fulfilment =
      fulfilmentRaw === "DELIVERY" || fulfilmentRaw === "PICKUP" ? fulfilmentRaw : undefined;

    const list = await lookupCustomers(getDb(), user, {
      query,
      phone,
      context: fulfilment ? { fulfilment } : undefined,
    });
    return NextResponse.json({ customers: list }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const createSchema = z.object({
  name: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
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

    const customer = await createCustomer(getDb(), user, parsed.data);
    return NextResponse.json({ customer }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
