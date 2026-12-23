import { config } from "dotenv";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";
import { closeDatabase, getDb } from "@/server/db";
import { seedIdentity } from "@/server/db/seed-identity";
import { seedUnitConversions } from "@/server/db/seed-inventory";
import { loadDemoSeed } from "../../seed/load-demo";
import {
  diffDailyTotals,
  fetchPosDailyTotals,
  parseOwnerCsv,
  reconcileCsvAgainstDb,
} from "../../scripts/reconcile-parallel-run";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

afterAll(async () => {
  await closeDatabase();
});

function paiseToPlainRupees(paise: bigint): string {
  const whole = paise / 100n;
  const frac = (paise % 100n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

describe("WP-20 parallel-run reconciliation script (v_daily_sales_ist)", () => {
  it("reports MATCH for an exact CSV, exact paise diff for a wrong total, and missing day", async () => {
    const db = getDb();
    const idRes = await seedIdentity(db);
    await seedUnitConversions(db);
    await loadDemoSeed(db, idRes.roleIds);

    const demoDate = "2026-12-20";
    const [posRow] = await fetchPosDailyTotals(db, idRes.businessId, [demoDate]);
    expect(posRow).toBeDefined();
    expect(posRow!.orderCount).toBe(56); // 60 demo orders minus 4 cancelled

    // 1. Matching CSV
    const matchingCsv = [
      "date,order_count,gross_sales_rupees",
      `${demoDate},${posRow!.orderCount},${paiseToPlainRupees(posRow!.grossSalesPaise)}`,
    ].join("\n");
    const matchReport = await reconcileCsvAgainstDb(db, matchingCsv, {
      businessId: idRes.businessId,
      limitToCsvDates: true,
    });
    expect(matchReport.hasDifferences).toBe(false);
    expect(matchReport.matchingDays).toHaveLength(1);
    expect(matchReport.matchingDays[0]?.grossDiffPaise).toBe(0n);

    // 2. CSV with one wrong total (+₹12.50 = +1250 paise)
    const wrongTotalPaise = posRow!.grossSalesPaise + 1250n;
    const wrongTotalCsv = [
      "date,order_count,gross_sales_rupees",
      `${demoDate},${posRow!.orderCount},${paiseToPlainRupees(wrongTotalPaise)}`,
    ].join("\n");
    const wrongReport = await reconcileCsvAgainstDb(db, wrongTotalCsv, {
      businessId: idRes.businessId,
      limitToCsvDates: true,
    });
    expect(wrongReport.hasDifferences).toBe(true);
    expect(wrongReport.mismatchedDays).toHaveLength(1);
    expect(wrongReport.mismatchedDays[0]?.grossDiffPaise).toBe(1250n);
    expect(wrongReport.mismatchedDays[0]?.countDiff).toBe(0);

    // 3. CSV with a missing day (owner has 2026-12-21 absent from POS, while POS has 2026-12-20 absent from CSV)
    const missingDayCsv = [
      "date,order_count,gross_sales_rupees",
      `2026-12-21,12,3500.00`,
    ].join("\n");
    const ownerRows = parseOwnerCsv(missingDayCsv);
    const missingReport = diffDailyTotals(ownerRows, [posRow!]);
    expect(missingReport.hasDifferences).toBe(true);
    expect(missingReport.missingInCsv.map((d) => d.date)).toEqual([demoDate]);
    expect(missingReport.missingInPos.map((d) => d.date)).toEqual(["2026-12-21"]);
  });
});
