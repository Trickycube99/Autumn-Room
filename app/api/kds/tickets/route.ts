import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getKdsTickets } from "@/server/services/kds";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const data = await getKdsTickets(getDb(), user);
    return NextResponse.json(data);
  } catch (err) {
    return toErrorResponse(err);
  }
}
