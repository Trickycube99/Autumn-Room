import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getLowStockIngredients } from "@/server/services/purchasing";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const items = await getLowStockIngredients(getDb(), user);
    return NextResponse.json({ items });
  } catch (err) {
    return toErrorResponse(err);
  }
}
