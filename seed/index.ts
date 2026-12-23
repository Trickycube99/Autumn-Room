import { config } from "dotenv";
import path from "path";
import { closeDatabase, getDb } from "@/server/db";
import { seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { loadDemoSeed } from "./load-demo";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

/**
 * Idempotent seed entrypoint.
 *
 * Seeds the default business, all PRD 4.2 permissions, the 5 system roles,
 * PRD 4.3 role-to-permission mappings (WP-01), unit conversions (WP-12),
 * and the authoritative demo dataset from `seed/demo-orders.json` (WP-20).
 */
async function main() {
  const db = getDb();
  try {
    const result = await seedIdentity(db);
    const unitConversionCount = await seedUnitConversions(db);
    const demo = await loadDemoSeed(db, result.roleIds);
    console.log(
      JSON.stringify({
        level: "info",
        event: "db.seed.complete",
        businessId: result.businessId,
        permissionCount: result.permissionCount,
        roleCount: Object.keys(result.roleIds).length,
        rolePermissionCount: result.rolePermissionCount,
        unitConversionCount,
        demo,
      }),
    );
  } finally {
    await closeDatabase();
  }
}

main().catch((err: unknown) => {
  console.error(
    JSON.stringify({
      level: "error",
      event: "db.seed.failed",
      message: err instanceof Error ? err.message : "Unknown seed error",
    }),
  );
  process.exit(1);
});
