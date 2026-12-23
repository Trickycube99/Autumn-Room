/**
 * Exact decimal quantity arithmetic for inventory (00-START-HERE.md rule 1 / WP-12).
 *
 * Quantities are stored in PostgreSQL as `numeric(14,3)` (3 decimal places).
 * In TypeScript, we represent quantities as scaled `bigint` millis (1 unit = 1000n),
 * and conversion factors (`numeric(14,6)`) as scaled `bigint` micros (1 = 1_000_000n).
 * Zero IEEE-754 floating point arithmetic is used anywhere in stock or cost math.
 */

export const QTY_SCALE = 3;
export const QTY_FACTOR = 1000n;
export const CONVERSION_SCALE = 6;
export const CONVERSION_FACTOR = 1_000_000n;
export const PCT_SCALE = 2;
export const PCT_FACTOR = 100n;

export const BASE_UNITS = ["g", "ml", "pcs"] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];

export const ENTRY_UNITS = ["g", "kg", "ml", "litre", "pcs", "dozen"] as const;
export type EntryUnit = (typeof ENTRY_UNITS)[number];

export const MOVEMENT_TYPES = [
  "OPENING",
  "RECEIPT",
  "RECIPE_CONSUMPTION",
  "RECIPE_RESTORE",
  "WASTAGE",
  "SPOILAGE",
  "EXPIRY_WRITE_OFF",
  "RETURN",
  "ADJUSTMENT",
  "MODIFIER_CONSUMPTION",
  "MODIFIER_RESTORE",
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MANUAL_MOVEMENT_TYPES = [
  "WASTAGE",
  "SPOILAGE",
  "EXPIRY_WRITE_OFF",
  "ADJUSTMENT",
  "RETURN",
] as const;
export type ManualMovementType = (typeof MANUAL_MOVEMENT_TYPES)[number];

export const STOCK_STATUSES = ["OUT", "LOW", "EXPIRING", "HEALTHY"] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

export const SEEDED_UNIT_CONVERSIONS: ReadonlyArray<{
  unitFrom: EntryUnit;
  unitTo: EntryUnit;
  factor: string;
}> = [
  { unitFrom: "kg", unitTo: "g", factor: "1000.000000" },
  { unitFrom: "g", unitTo: "kg", factor: "0.001000" },
  { unitFrom: "litre", unitTo: "ml", factor: "1000.000000" },
  { unitFrom: "ml", unitTo: "litre", factor: "0.001000" },
  { unitFrom: "dozen", unitTo: "pcs", factor: "12.000000" },
];

/**
 * Half-up integer division for BigInt `numerator / denominator` (denominator > 0).
 * Supports both positive and negative numerators symmetrically away from zero.
 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new Error("Denominator must be positive");
  }
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const quotient = (absNum * 2n + denominator) / (denominator * 2n);
  return negative ? -quotient : quotient;
}

/**
 * Parses a decimal string into a scaled `bigint` with exactly `scale` fractional digits.
 * Rounds half-up if extra fractional digits exist; rejects malformed strings.
 */
export function parseDecimalToScaled(raw: string | number, scale: number): bigint {
  const str = String(raw).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(str);
  if (!match) {
    throw new Error(`Invalid decimal value: "${raw}"`);
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = match[2] ?? "0";
  const fracRaw = match[3] ?? "";

  if (fracRaw.length <= scale) {
    const padded = fracRaw.padEnd(scale, "0");
    return sign * BigInt(whole + padded);
  }

  const kept = fracRaw.slice(0, scale);
  const nextDigit = Number(fracRaw[scale] ?? "0");
  let value = BigInt(whole + kept);
  if (nextDigit >= 5) {
    value += 1n;
  }
  return sign * value;
}

export function parseQtyMillis(raw: string | number): bigint {
  return parseDecimalToScaled(raw, QTY_SCALE);
}

export function parseFactorMicros(raw: string | number): bigint {
  return parseDecimalToScaled(raw, CONVERSION_SCALE);
}

export function parsePctBps(raw: string | number): bigint {
  return parseDecimalToScaled(raw, PCT_SCALE);
}

export function formatScaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const divisor = 10n ** BigInt(scale);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(scale, "0");
  const prefix = negative && abs !== 0n ? "-" : "";
  return `${prefix}${whole.toString()}.${frac}`;
}

export function formatQtyMillis(millis: bigint): string {
  return formatScaled(millis, QTY_SCALE);
}

/**
 * Formats a `numeric(14,3)` string cleanly for display (strips trailing zeros).
 */
export function formatQtyDisplay(raw: string | bigint): string {
  const str = typeof raw === "bigint" ? formatQtyMillis(raw) : raw.trim();
  if (!str.includes(".")) return str;
  return str.replace(/\.?0+$/, "") || "0";
}

/**
 * Converts a quantity (`numeric(14,3)`) using a conversion factor (`numeric(14,6)`).
 * Returns scaled millis (`numeric(14,3)`), rounded half-up.
 */
export function convertQtyToBaseMillis(
  qtyRaw: string | number,
  factorRaw: string | number,
): bigint {
  const qtyMillis = parseQtyMillis(qtyRaw);
  const factorMicros = parseFactorMicros(factorRaw);
  return divRoundHalfUp(qtyMillis * factorMicros, CONVERSION_FACTOR);
}

/**
 * Computes total base-unit consumption millis for a recipe line in an order item:
 *   recipeQuantity × factor × (1 + wasteFactorPct / 100) × orderItemQuantity
 * Rounded half-up once at the end to `numeric(14,3)`.
 */
export function computeRecipeConsumptionMillis(params: {
  recipeQuantity: string | number;
  conversionFactor: string | number;
  wasteFactorPct: string | number;
  orderItemQuantity: number;
  yieldQuantity?: string | number;
}): bigint {
  if (params.orderItemQuantity <= 0 || !Number.isInteger(params.orderItemQuantity)) {
    throw new Error("Order item quantity must be a positive integer");
  }
  const qtyMillis = parseQtyMillis(params.recipeQuantity);
  const factorMicros = parseFactorMicros(params.conversionFactor);
  const wasteHundredths = parsePctBps(params.wasteFactorPct); // 10.50% -> 1050n
  const yieldMillis = parseQtyMillis(params.yieldQuantity ?? "1");
  if (yieldMillis <= 0n) {
    throw new Error("Recipe yield quantity must be positive");
  }

  // Numerator scaled by: QTY_FACTOR (qty) * CONVERSION_FACTOR (factor) * 10000 (100% in hundredths) * QTY_FACTOR (cancel yieldMillis)
  const numerator =
    qtyMillis *
    factorMicros *
    (10_000n + wasteHundredths) *
    BigInt(params.orderItemQuantity) *
    QTY_FACTOR;
  const denominator = CONVERSION_FACTOR * 10_000n * yieldMillis;
  return divRoundHalfUp(numerator, denominator);
}

/**
 * Computes integer paise cost for a quantity in base-unit millis (`1 unit = 1000n`)
 * multiplied by `unitCostPaise` (paise per 1 base unit). Half-up rounded.
 */
export function computeCostPaise(qtyMillis: bigint, unitCostPaise: bigint): bigint {
  if (qtyMillis === 0n || unitCostPaise === 0n) return 0n;
  const absQty = qtyMillis < 0n ? -qtyMillis : qtyMillis;
  return divRoundHalfUp(absQty * unitCostPaise, QTY_FACTOR);
}

/**
 * Computes D13 stock status with exact precedence: OUT -> LOW -> EXPIRING -> HEALTHY.
 */
export function computeStockStatus(params: {
  onHandMillis: bigint;
  reorderLevelMillis: bigint;
  hasExpiringBatch: boolean;
}): StockStatus {
  if (params.onHandMillis <= 0n) return "OUT";
  if (params.onHandMillis <= params.reorderLevelMillis) return "LOW";
  if (params.hasExpiringBatch) return "EXPIRING";
  return "HEALTHY";
}
