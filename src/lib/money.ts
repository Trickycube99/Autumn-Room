/**
 * Integer paise arithmetic and INR formatting helpers.
 *
 * Non-negotiable rule (00-START-HERE.md #1):
 * Store and compute all currency as integer paise (`bigint`, 1 INR = 100 paise).
 * Never use floating-point math for money. Format for display only.
 */
export type Paise = bigint;

function formatIndianIntegerGroup(digits: string): string {
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${groupedRest},${lastThree}`;
}

/**
 * Formats integer paise as INR using Indian digit grouping, e.g. 12345600n -> "₹1,23,456.00".
 */
export function formatInr(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = abs / 100n;
  const remainder = abs % 100n;
  const formatted = `${formatIndianIntegerGroup(rupees.toString())}.${remainder
    .toString()
    .padStart(2, "0")}`;
  return negative ? `-₹${formatted}` : `₹${formatted}`;
}

const RUPEE_INPUT_RE = /^\d+(?:\.\d{1,2})?$/;

/**
 * Parses a non-negative rupee string (e.g. "500", "500.5", "500.25") into integer paise
 * using exact string/bigint math (no floating-point multiplication).
 */
export function parseRupeesToPaise(input: string): bigint {
  const cleaned = input.trim().replaceAll(",", "").replace(/^₹\s*/, "");
  if (!RUPEE_INPUT_RE.test(cleaned)) {
    throw new Error("Enter a valid non-negative amount with up to 2 decimal places.");
  }
  const [wholePart = "0", fracPart = ""] = cleaned.split(".");
  const paddedFrac = fracPart.padEnd(2, "0");
  return BigInt(wholePart) * 100n + BigInt(paddedFrac);
}

/**
 * Multiplies integer paise by a rate in basis points (10000 bps = 100.00%)
 * using integer round-half-up arithmetic:
 *
 *   floor((amountPaise * rateBps + 5000) / 10000)   for amountPaise >= 0
 *
 * Ties of exact 0.5 paisa (remainder === 5000) round UP to the next paisa.
 */
export function multiplyPaiseByBpsHalfUp(amountPaise: bigint, rateBps: number): bigint {
  if (amountPaise < 0n) {
    throw new Error("amountPaise must be non-negative");
  }
  if (!Number.isInteger(rateBps) || rateBps < 0) {
    throw new Error("rateBps must be a non-negative integer");
  }
  return (amountPaise * BigInt(rateBps) + 5000n) / 10000n;
}

/**
 * Formats basis points as a percentage string, e.g. 250 -> "2.50%", 500 -> "5.00%".
 */
export function formatBpsPercent(rateBps: number): string {
  const whole = Math.floor(rateBps / 100);
  const frac = Math.abs(rateBps % 100)
    .toString()
    .padStart(2, "0");
  return `${whole}.${frac}%`;
}
