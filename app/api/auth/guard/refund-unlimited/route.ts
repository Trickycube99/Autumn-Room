import { NextResponse } from "next/server";
import { toErrorResponse } from "@/server/auth/errors";
import { requirePermission, requireUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

/**
 * WP-01 server-side authorization guard endpoint for verifying `refund.issue_unlimited`.
 * Does not issue refunds (WP-10 implements billing and refunds).
 */
export async function GET(request: Request) {
  try {
    const user = await requireUser({ touchActivity: true, request });
    requirePermission(user, "refund.issue_unlimited");

    return NextResponse.json(
      {
        ok: true,
        permission: "refund.issue_unlimited",
        roleKey: user.roleKey,
      },
      { status: 200 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
