import "dotenv/config";

/**
 * Seed command stub for WP-00.
 *
 * Full idempotent demo seed driven by `seed/demo-orders.json` is implemented
 * across WP-01 (roles/permissions), WP-12 (unit conversions), and WP-20.
 */
async function main() {
  console.log(
    JSON.stringify({
      level: "info",
      event: "db.seed.stub",
      message: "No seed data defined in WP-00. Later packages populate this script.",
    }),
  );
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
