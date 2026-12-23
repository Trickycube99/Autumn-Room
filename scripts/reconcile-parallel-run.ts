import fs from "fs";
import path from "path";
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { formatInr, parseRupeesToPaise } from "@/lib/money";
import { closeDatabase, getDb, type Database } from "@/server/db";
import { DEFAULT_BUSINESS_ID } from "@/server/db/seed-identity";

export interface DailyTotalRow {
  date: string; // YYYY-MM-DD (IST)
  orderCount: number;
  grossSalesPaise: bigint;
}

export interface ReconciliationDayResult {
  date: string;
  status: "MATCH" | "MISMATCH" | "MISSING_IN_CSV" | "MISSING_IN_POS";
  ownerOrderCount: number | null;
  posOrderCount: number | null;
  countDiff: number | null; // owner - pos
  ownerGrossSalesPaise: bigint | null;
  posGrossSalesPaise: bigint | null;
  grossDiffPaise: bigint | null; // owner - pos
}

export interface ReconciliationReport {
  matchingDays: ReconciliationDayResult[];
  mismatchedDays: ReconciliationDayResult[];
  missingInCsv: ReconciliationDayResult[];
  missingInPos: ReconciliationDayResult[];
  hasDifferences: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses an owner CSV file with header `date,order_count,gross_sales_rupees`.
 * Amounts are converted to integer paise using `parseRupeesToPaise` (no floating-point math).
 */
export function parseOwnerCsv(csvText: string): DailyTotalRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new Error("CSV file is empty.");
  }

  const header = lines[0]!.toLowerCase().replaceAll(" ", "");
  if (
    header !== "date,order_count,gross_sales_rupees" &&
    header !== "date,order_count,gross_sales"
  ) {
    throw new Error(
      `Invalid CSV header "${lines[0]}". Expected: date,order_count,gross_sales_rupees`,
    );
  }

  const rows: DailyTotalRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const rawLine = lines[i]!;
    // Support quoted rupee values containing commas, e.g. 2026-12-20,60,"12,345.50"
    const cols: string[] = [];
    let current = "";
    let inQuotes = false;
    for (const ch of rawLine) {
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === "," && !inQuotes) {
        cols.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cols.push(current.trim());

    if (cols.length !== 3) {
      throw new Error(`Row ${i + 1} has ${cols.length} columns; expected 3.`);
    }

    const [date, countRaw, grossRaw] = cols;
    if (!date || !ISO_DATE_RE.test(date)) {
      throw new Error(`Row ${i + 1} has invalid date "${date}". Expected YYYY-MM-DD.`);
    }
    if (!countRaw || !/^\d+$/.test(countRaw)) {
      throw new Error(`Row ${i + 1} has invalid order_count "${countRaw}".`);
    }
    if (!grossRaw) {
      throw new Error(`Row ${i + 1} is missing gross_sales_rupees.`);
    }

    rows.push({
      date,
      orderCount: Number.parseInt(countRaw, 10),
      grossSalesPaise: parseRupeesToPaise(grossRaw),
    });
  }

  return rows;
}

/**
 * Pure comparison between owner CSV daily totals and POS `v_daily_sales_ist` aggregates.
 */
export function diffDailyTotals(
  ownerRows: readonly DailyTotalRow[],
  posRows: readonly DailyTotalRow[],
): ReconciliationReport {
  const ownerByDate = new Map(ownerRows.map((r) => [r.date, r]));
  const posByDate = new Map(posRows.map((r) => [r.date, r]));
  const allDates = Array.from(new Set([...ownerByDate.keys(), ...posByDate.keys()])).sort();

  const matchingDays: ReconciliationDayResult[] = [];
  const mismatchedDays: ReconciliationDayResult[] = [];
  const missingInCsv: ReconciliationDayResult[] = [];
  const missingInPos: ReconciliationDayResult[] = [];

  for (const date of allDates) {
    const owner = ownerByDate.get(date) ?? null;
    const pos = posByDate.get(date) ?? null;

    if (owner && !pos) {
      missingInPos.push({
        date,
        status: "MISSING_IN_POS",
        ownerOrderCount: owner.orderCount,
        posOrderCount: null,
        countDiff: null,
        ownerGrossSalesPaise: owner.grossSalesPaise,
        posGrossSalesPaise: null,
        grossDiffPaise: null,
      });
    } else if (!owner && pos) {
      missingInCsv.push({
        date,
        status: "MISSING_IN_CSV",
        ownerOrderCount: null,
        posOrderCount: pos.orderCount,
        countDiff: null,
        ownerGrossSalesPaise: null,
        posGrossSalesPaise: pos.grossSalesPaise,
        grossDiffPaise: null,
      });
    } else if (owner && pos) {
      const countDiff = owner.orderCount - pos.orderCount;
      const grossDiffPaise = owner.grossSalesPaise - pos.grossSalesPaise;
      const entry: ReconciliationDayResult = {
        date,
        status: countDiff === 0 && grossDiffPaise === 0n ? "MATCH" : "MISMATCH",
        ownerOrderCount: owner.orderCount,
        posOrderCount: pos.orderCount,
        countDiff,
        ownerGrossSalesPaise: owner.grossSalesPaise,
        posGrossSalesPaise: pos.grossSalesPaise,
        grossDiffPaise,
      };
      if (entry.status === "MATCH") {
        matchingDays.push(entry);
      } else {
        mismatchedDays.push(entry);
      }
    }
  }

  return {
    matchingDays,
    mismatchedDays,
    missingInCsv,
    missingInPos,
    hasDifferences:
      mismatchedDays.length > 0 || missingInCsv.length > 0 || missingInPos.length > 0,
  };
}

/**
 * Fetches POS daily totals from `v_daily_sales_ist` aggregated across channels per IST date.
 */
export async function fetchPosDailyTotals(
  db: Database,
  businessId: string = DEFAULT_BUSINESS_ID,
  dates?: readonly string[],
): Promise<DailyTotalRow[]> {
  if (dates) {
    for (const d of dates) {
      if (!ISO_DATE_RE.test(d)) {
        throw new Error(`Invalid date filter "${d}". Expected YYYY-MM-DD.`);
      }
    }
  }
  const rows = await db.execute<{
    ist_date: string;
    order_count: number;
    gross_sales_paise: string;
  }>(
    dates && dates.length > 0
      ? sql`
          SELECT
            "ist_date"::text AS "ist_date",
            COALESCE(SUM("order_count"), 0)::int AS "order_count",
            COALESCE(SUM("gross_sales_paise"), 0)::text AS "gross_sales_paise"
          FROM "public"."v_daily_sales_ist"
          WHERE "business_id" = ${businessId}::uuid
            AND "ist_date" = ANY(${sql.raw(`ARRAY[${dates.map((d) => `'${d}'::date`).join(",")}]`)})
          GROUP BY "ist_date"
          ORDER BY "ist_date" ASC
        `
      : sql`
          SELECT
            "ist_date"::text AS "ist_date",
            COALESCE(SUM("order_count"), 0)::int AS "order_count",
            COALESCE(SUM("gross_sales_paise"), 0)::text AS "gross_sales_paise"
          FROM "public"."v_daily_sales_ist"
          WHERE "business_id" = ${businessId}::uuid
          GROUP BY "ist_date"
          ORDER BY "ist_date" ASC
        `,
  );

  return rows.map((r) => ({
    date: r.ist_date,
    orderCount: Number(r.order_count),
    grossSalesPaise: BigInt(r.gross_sales_paise),
  }));
}

export async function reconcileCsvAgainstDb(
  db: Database,
  csvText: string,
  options?: { businessId?: string; limitToCsvDates?: boolean },
): Promise<ReconciliationReport> {
  const ownerRows = parseOwnerCsv(csvText);
  const businessId = options?.businessId ?? DEFAULT_BUSINESS_ID;
  const posRows = await fetchPosDailyTotals(
    db,
    businessId,
    options?.limitToCsvDates ? ownerRows.map((r) => r.date) : undefined,
  );
  return diffDailyTotals(ownerRows, posRows);
}

export function formatReconciliationReport(report: ReconciliationReport): string {
  const lines: string[] = [];
  lines.push("Parallel-Run Reconciliation Summary (Owner CSV vs v_daily_sales_ist)");
  lines.push(
    `Matching: ${report.matchingDays.length} | Mismatched: ${report.mismatchedDays.length} | Missing in CSV: ${report.missingInCsv.length} | Missing in POS: ${report.missingInPos.length}`,
  );

  for (const d of report.matchingDays) {
    lines.push(
      `  [MATCH] ${d.date}: orders=${d.posOrderCount}, gross=${formatInr(d.posGrossSalesPaise ?? 0n)} (${d.posGrossSalesPaise} paise)`,
    );
  }
  for (const d of report.mismatchedDays) {
    lines.push(
      `  [MISMATCH] ${d.date}: ownerOrders=${d.ownerOrderCount} posOrders=${d.posOrderCount} (countDiff=${d.countDiff}), ownerGross=${d.ownerGrossSalesPaise}p posGross=${d.posGrossSalesPaise}p (grossDiffPaise=${d.grossDiffPaise})`,
    );
  }
  for (const d of report.missingInCsv) {
    lines.push(
      `  [MISSING_IN_CSV] ${d.date}: posOrders=${d.posOrderCount}, posGross=${d.posGrossSalesPaise}p`,
    );
  }
  for (const d of report.missingInPos) {
    lines.push(
      `  [MISSING_IN_POS] ${d.date}: ownerOrders=${d.ownerOrderCount}, ownerGross=${d.ownerGrossSalesPaise}p`,
    );
  }

  return lines.join("\n");
}

async function runCli() {
  config({ path: path.resolve(process.cwd(), ".env.local") });
  config();

  const csvArg = process.argv[2];
  if (!csvArg) {
    console.error("Usage: tsx scripts/reconcile-parallel-run.ts <path-to-owner-totals.csv>");
    process.exit(2);
  }

  const csvPath = path.resolve(process.cwd(), csvArg);
  const csvText = fs.readFileSync(csvPath, "utf8");
  const db = getDb();
  try {
    const report = await reconcileCsvAgainstDb(db, csvText, {
      businessId: process.env.BUSINESS_ID ?? DEFAULT_BUSINESS_ID,
      limitToCsvDates: false,
    });
    console.log(formatReconciliationReport(report));
    if (report.hasDifferences) {
      process.exitCode = 1;
    }
  } finally {
    await closeDatabase();
  }
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.basename(process.argv[1]).startsWith("reconcile-parallel-run");

if (isDirectRun) {
  runCli().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
