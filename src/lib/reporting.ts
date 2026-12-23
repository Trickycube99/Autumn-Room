import { toIstDateString } from "@/lib/ist";

export const DATE_PRESETS = ["today", "yesterday", "this_week", "this_month", "custom"] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

export const REPORT_GRANULARITIES = ["daily", "weekly", "monthly"] as const;
export type ReportGranularity = (typeof REPORT_GRANULARITIES)[number];

export const DIRECT_CHANNELS = ["PHONE", "WHATSAPP", "WALK_IN", "OTHER"] as const;
export const AGGREGATOR_CHANNELS = ["ZOMATO", "SWIGGY"] as const;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Formats integer paise to exact rupees string with 2 decimals and NO commas or floats.
 * Used for CSV exports (RPT-05).
 *
 * Examples:
 * - 0n -> "0.00"
 * - 12345n -> "123.45"
 * - -50n -> "-0.50"
 * - 999999999999n -> "9999999999.99"
 */
export function paiseToCsvRupees(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, "0");
  return `${negative && abs !== 0n ? "-" : ""}${rupees.toString()}.${rem}`;
}

/**
 * RFC 4180 CSV field escaping with spreadsheet formula-injection guard.
 * Preserves negative numeric strings (e.g. "-12.50").
 */
export function csvEscape(value: string | number | bigint | null | undefined): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (/^[=+@\t\r]/.test(str)) {
    str = `'${str}`;
  } else if (str.startsWith("-") && !/^-\d+(\.\d+)?$/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function buildCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | bigint | null | undefined>>,
): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

function shiftIstDate(dateStr: string, deltaDays: number): string {
  const utcMidnight = Date.parse(`${dateStr}T00:00:00Z`);
  const shifted = new Date(utcMidnight + deltaDays * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Resolves a preset or custom date range strictly using IST (Asia/Kolkata) calendar days.
 */
export function resolveIstDateRange(
  preset: DatePreset,
  options?: { from?: string | null; to?: string | null; now?: Date },
): { fromIst: string; toIst: string; preset: DatePreset } {
  const todayIst = toIstDateString(options?.now ?? new Date());

  if (preset === "today") {
    return { fromIst: todayIst, toIst: todayIst, preset };
  }
  if (preset === "yesterday") {
    const y = shiftIstDate(todayIst, -1);
    return { fromIst: y, toIst: y, preset };
  }
  if (preset === "this_week") {
    const d = new Date(`${todayIst}T00:00:00Z`);
    // Monday-based week: Sun(0) -> 6, Mon(1) -> 0, ...
    const offset = (d.getUTCDay() + 6) % 7;
    return { fromIst: shiftIstDate(todayIst, -offset), toIst: todayIst, preset };
  }
  if (preset === "this_month") {
    return { fromIst: `${todayIst.slice(0, 7)}-01`, toIst: todayIst, preset };
  }

  // custom
  const fromIst = options?.from ? toIstDateString(options.from) : todayIst;
  const toIst = options?.to ? toIstDateString(options.to) : fromIst;
  if (fromIst > toIst) {
    throw new Error("Start date must be on or before end date.");
  }
  return { fromIst, toIst, preset: "custom" };
}

/**
 * Converts an inclusive IST date range `[fromIst, toIst]` into a half-open UTC range
 * `[startUtc, endExclusiveUtc)` suitable for index scans on `timestamptz` columns.
 */
export function istDateRangeToUtcBounds(
  fromIst: string,
  toIst: string,
): { startUtc: Date; endExclusiveUtc: Date } {
  const startMs = Date.parse(`${fromIst}T00:00:00Z`) - IST_OFFSET_MS;
  const endNextDay = shiftIstDate(toIst, 1);
  const endExclusiveMs = Date.parse(`${endNextDay}T00:00:00Z`) - IST_OFFSET_MS;
  return {
    startUtc: new Date(startMs),
    endExclusiveUtc: new Date(endExclusiveMs),
  };
}

/**
 * Computes p50 and p75 percentiles from a non-empty array of numeric durations (ms).
 */
export function computePercentiles(samples: number[]): { p50: number; p75: number } {
  if (samples.length === 0) return { p50: 0, p75: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
  return { p50: at(50), p75: at(75) };
}
