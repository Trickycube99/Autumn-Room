import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import { getIntegrationsStatus } from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const status = await getIntegrationsStatus(getDb(), user);
    return NextResponse.json(status, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
