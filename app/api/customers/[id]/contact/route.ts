import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getCustomerContactStrict } from "@/server/services/customers";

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

    const contact = await getCustomerContactStrict(
      getDb(),
      user,
      id,
      fulfilment ? { fulfilment } : undefined,
    );
    return NextResponse.json(contact, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
