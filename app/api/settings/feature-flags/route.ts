import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db";
import {
  getIntegrationsStatus,
  updateFeatureFlag,
  updateFeatureFlagSchema,
} from "@/server/services/settings-hub";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: false, request });
    const status = await getIntegrationsStatus(getDb(), user);
    return NextResponse.json({ flags: status.flags }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    const json = await request.json();
    const parsed = updateFeatureFlagSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "VALIDATION_ERROR",
          message:
            parsed.error.issues[0]?.message ??
            "Only existing flag AGGREGATOR_API_ENABLED can be changed.",
        },
        { status: 400 },
      );
    }
    const flag = await updateFeatureFlag(getDb(), user, parsed.data);
    return NextResponse.json({ flag }, { status: 200 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
