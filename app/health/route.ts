import { NextResponse } from "next/server";
import { getAppVersion } from "@/lib/env";
import { logger } from "@/lib/logger";
import { pingDatabase } from "@/server/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const version = getAppVersion();
  const timestamp = new Date().toISOString();
  const db = await pingDatabase();

  if (db.status === "down") {
    logger.warn("health.db_unavailable", {
      code: "DB_UNAVAILABLE",
      latencyMs: db.latencyMs,
    });

    return NextResponse.json(
      {
        status: "error",
        version,
        timestamp,
        db: {
          status: "down",
          latencyMs: db.latencyMs,
        },
      },
      { status: 503 },
    );
  }

  return NextResponse.json(
    {
      status: "ok",
      version,
      timestamp,
      db: {
        status: "up",
        latencyMs: db.latencyMs,
      },
    },
    { status: 200 },
  );
}
