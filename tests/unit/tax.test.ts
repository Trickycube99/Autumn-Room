import { describe, expect, it } from "vitest";
import { getIndianFinancialYear, toIstDateString } from "@/lib/ist";
import {
  formatBpsPercent,
  formatInr,
  multiplyPaiseByBpsHalfUp,
  parseRupeesToPaise,
} from "@/lib/money";
import { calculateTax, type TaxCategoryWithRates } from "@/lib/tax";

describe("money & IST helpers", () => {
  it("formats INR paise with Indian digit grouping", () => {
    expect(formatInr(0n)).toBe("₹0.00");
    expect(formatInr(50000n)).toBe("₹500.00");
    expect(formatInr(12345600n)).toBe("₹1,23,456.00");
    expect(formatInr(-25050n)).toBe("-₹250.50");
  });

  it("parses rupee strings into exact integer paise without floats", () => {
    expect(parseRupeesToPaise("500")).toBe(50000n);
    expect(parseRupeesToPaise("500.5")).toBe(50050n);
    expect(parseRupeesToPaise("₹1,234.56")).toBe(123456n);
    expect(() => parseRupeesToPaise("12.345")).toThrow();
    expect(() => parseRupeesToPaise("-10")).toThrow();
  });

  it("formats basis points and Indian financial year boundaries in IST", () => {
    expect(formatBpsPercent(250)).toBe("2.50%");
    expect(formatBpsPercent(1800)).toBe("18.00%");
    // 2026-03-31 18:30:00Z == 2026-04-01 00:00:00 IST
    expect(toIstDateString(new Date("2026-03-31T18:30:00Z"))).toBe("2026-04-01");
    expect(getIndianFinancialYear("2027-03-31")).toBe("2026-27");
    expect(getIndianFinancialYear("2027-04-01")).toBe("2027-28");
  });
});

describe("calculateTax (WP-02)", () => {
  it("computes CGST/SGST split accurately in paise", () => {
    const foodStd: TaxCategoryWithRates = {
      code: "FOOD_STD",
      rates: [
        { component: "CGST", rateBps: 250, effectiveFrom: "2026-04-01", effectiveTo: null },
        { component: "SGST", rateBps: 250, effectiveFrom: "2026-04-01", effectiveTo: null },
      ],
    };

    const result = calculateTax(10000n, foodStd, "2026-05-01");
    expect(result.components).toEqual([
      { component: "CGST", rateBps: 250, taxPaise: 250n },
      { component: "SGST", rateBps: 250, taxPaise: 250n },
    ]);
    expect(result.totalTaxPaise).toBe(500n);
  });

  it("computes single-component IGST accurately", () => {
    const igst18: TaxCategoryWithRates = {
      code: "IGST_18",
      rates: [{ component: "IGST", rateBps: 1800, effectiveFrom: "2026-04-01", effectiveTo: null }],
    };

    const result = calculateTax(42000n, igst18, "2026-06-15");
    expect(result.components).toEqual([{ component: "IGST", rateBps: 1800, taxPaise: 7560n }]);
    expect(result.totalTaxPaise).toBe(7560n);
  });

  it("handles zero tax rate", () => {
    const exempt: TaxCategoryWithRates = {
      code: "EXEMPT",
      rates: [{ component: "GST", rateBps: 0, effectiveFrom: "2026-04-01", effectiveTo: null }],
    };

    const result = calculateTax(25999n, exempt, "2026-06-15");
    expect(result.totalTaxPaise).toBe(0n);
  });

  it("rounds odd paise and exact half-paisa ties half-up per component", () => {
    // Exact half-paisa tie: 20 * 250 / 10000 = 0.5 -> 1 paisa (round half up)
    expect(multiplyPaiseByBpsHalfUp(20n, 250)).toBe(1n);
    // Exact half-paisa tie: 1 * 5000 / 10000 = 0.5 -> 1 paisa
    expect(multiplyPaiseByBpsHalfUp(1n, 5000)).toBe(1n);

    const foodStd: TaxCategoryWithRates = {
      code: "FOOD_STD",
      rates: [
        { component: "CGST", rateBps: 250, effectiveFrom: "2026-04-01", effectiveTo: null },
        { component: "SGST", rateBps: 250, effectiveFrom: "2026-04-01", effectiveTo: null },
      ],
    };

    // 99 * 250 / 10000 = 2.475 -> 2 each -> total 4
    expect(calculateTax(99n, foodStd, "2026-05-01").totalTaxPaise).toBe(4n);
    // 101 * 250 / 10000 = 2.525 -> 3 each -> total 6
    expect(calculateTax(101n, foodStd, "2026-05-01").totalTaxPaise).toBe(6n);
  });

  it("selects rates by half-open effective dates [effectiveFrom, effectiveTo) in IST", () => {
    const versioned: TaxCategoryWithRates = {
      code: "FOOD_V",
      rates: [
        {
          component: "GST",
          rateBps: 500,
          effectiveFrom: "2026-04-01",
          effectiveTo: "2026-10-01",
        },
        {
          component: "GST",
          rateBps: 1200,
          effectiveFrom: "2026-10-01",
          effectiveTo: null,
        },
      ],
    };

    // 2026-09-30 18:29:59Z is 2026-09-30 23:59:59 IST -> 5%
    expect(calculateTax(10000n, versioned, new Date("2026-09-30T18:29:59Z")).totalTaxPaise).toBe(
      500n,
    );
    // 2026-09-30 18:30:00Z is 2026-10-01 00:00:00 IST -> 12%
    expect(calculateTax(10000n, versioned, new Date("2026-09-30T18:30:00Z")).totalTaxPaise).toBe(
      1200n,
    );
  });
});
