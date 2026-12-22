import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getOrderEntryCatalog } from "@/server/services/order-entry";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const catalog = await getOrderEntryCatalog(getDb(), user);
    return NextResponse.json(catalog, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
