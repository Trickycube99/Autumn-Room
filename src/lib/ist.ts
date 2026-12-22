const IST_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Converts a Date or YYYY-MM-DD string to an IST (Asia/Kolkata) calendar date string.
 * Stored timestamps are always UTC; business day boundaries use IST (PRD 9.9).
 */
export function toIstDateString(input: Date | string): string {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!ISO_DATE_RE.test(trimmed)) {
      throw new Error(`Invalid ISO date string: ${input}`);
    }
    return trimmed;
  }
  if (Number.isNaN(input.getTime())) {
    throw new Error("Invalid Date passed to toIstDateString");
  }
  return IST_DATE_FORMATTER.format(input);
}

const IST_DATETIME_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const IST_TIME_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

/**
 * Formats a UTC Date or ISO string in IST 12-hour format for staff display (PRD 9.9).
 */
export function formatIstDateTime(input: Date | string): string {
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return `${IST_DATETIME_FORMATTER.format(date)} IST`;
}

/**
 * Formats a UTC Date or ISO string as IST 12-hour time with seconds (sync indicator).
 */
export function formatIstTime(input: Date | string): string {
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return `${IST_TIME_FORMATTER.format(date)} IST`;
}

/**
 * Returns the Indian financial year label (April 1 - March 31) for an IST date,
 * e.g. '2026-27' for 2026-12-22 or 2027-03-31, '2027-28' for 2027-04-01.
 */
export function getIndianFinancialYear(input: Date | string): string {
  const dateStr = toIstDateString(input);
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return `${startYear}-${endShort}`;
}
