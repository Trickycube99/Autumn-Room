import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getPurchaseHistory } from "@/server/services/purchasing";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const url = new URL(request.url);
    const supplierId = url.searchParams.get("supplierId") || undefined;
    const ingredientId = url.searchParams.get("ingredientId") || undefined;
    const history = await getPurchaseHistory(getDb(), user, { supplierId, ingredientId });
    return NextResponse.json({ history });
  } catch (err) {
    return toErrorResponse(err);
  }
}
