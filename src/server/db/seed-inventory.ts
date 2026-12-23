import { SEEDED_UNIT_CONVERSIONS } from "@/lib/quantity";
import type { Database, DbTransaction } from "@/server/db";
import { unitConversions } from "@/server/db/schema";

/**
 * Idempotently seeds standard unit conversions from 04-data-model.md §3.
 * No cross-dimension conversions exist.
 */
export async function seedUnitConversions(db: Database | DbTransaction): Promise<number> {
  await db
    .insert(unitConversions)
    .values(
      SEEDED_UNIT_CONVERSIONS.map((c) => ({
        unitFrom: c.unitFrom,
        unitTo: c.unitTo,
        factor: c.factor,
      })),
    )
    .onConflictDoNothing();

  return SEEDED_UNIT_CONVERSIONS.length;
}
