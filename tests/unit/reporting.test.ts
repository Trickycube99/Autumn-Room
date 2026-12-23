import { describe, expect, it } from "vitest";
import { toIstDateString } from "@/lib/ist";
import {
  buildCsv,
  computePercentiles,
  csvEscape,
  istDateRangeToUtcBounds,
  paiseToCsvRupees,
  resolveIstDateRange,
} from "@/lib/reporting";

describe("WP-14 reporting & CSV helpers", () => {
  it("formats 1000 random paise values to exact 2-decimal CSV rupees with zero rounding drift (property test)", () => {
    let seed = 20261224;
    const nextInt = (max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };

    for (let i = 0; i < 1000; i++) {
      const sign = nextInt(5) === 0 ? -1n : 1n;
      const magnitude = BigInt(nextInt(100_000_000)); // up to ₹10,00,000.00
      const paise = sign * magnitude;
      const csvVal = paiseToCsvRupees(paise);

      // Re-parse strictly via string splitting (zero float) and assert exact round-trip!
      const match = /^(-?)(\d+)\.(\d{2})$/.exec(csvVal);
      expect(match).not.toBeNull();
      const reparsed =
        (match![1] === "-" ? -1n : 1n) * (BigInt(match![2]!) * 100n + BigInt(match![3]!));
      expect(reparsed).toBe(paise === 0n ? 0n : paise);
    }

    expect(paiseToCsvRupees(0n)).toBe("0.00");
    expect(paiseToCsvRupees(-5n)).toBe("-0.05");
    expect(paiseToCsvRupees(999999999999n)).toBe("9999999999.99");
  });

  it("escapes CSV fields safely and preserves negative numeric strings", () => {
    expect(csvEscape("-12.50")).toBe("-12.50");
    expect(csvEscape("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvEscape('Bread, "Hot"')).toBe('"Bread, ""Hot"""');
    expect(buildCsv(["A", "B"], [["1", "2.50"]])).toBe("A,B\r\n1,2.50\r\n");
  });

  it("resolves IST date presets and converts UTC midnight boundaries accurately", () => {
    // 2026-12-20T18:30:00Z === 2026-12-21T00:00:00+05:30
    const justAfterIstMidnight = new Date("2026-12-20T18:31:00Z");
    expect(toIstDateString(justAfterIstMidnight)).toBe("2026-12-21");

    // 2026-12-20T23:59:00Z === 2026-12-21T05:29:00+05:30
    expect(toIstDateString(new Date("2026-12-20T23:59:00Z"))).toBe("2026-12-21");

    const today = resolveIstDateRange("today", { now: justAfterIstMidnight });
    expect(today).toEqual({ fromIst: "2026-12-21", toIst: "2026-12-21", preset: "today" });

    const yesterday = resolveIstDateRange("yesterday", { now: justAfterIstMidnight });
    expect(yesterday).toEqual({ fromIst: "2026-12-20", toIst: "2026-12-20", preset: "yesterday" });

    const bounds = istDateRangeToUtcBounds("2026-12-21", "2026-12-21");
    expect(bounds.startUtc.toISOString()).toBe("2026-12-20T18:30:00.000Z");
    expect(bounds.endExclusiveUtc.toISOString()).toBe("2026-12-21T18:30:00.000Z");

    expect(computePercentiles([10, 20, 30, 40])).toEqual({ p50: 20, p75: 30 });
  });
});
