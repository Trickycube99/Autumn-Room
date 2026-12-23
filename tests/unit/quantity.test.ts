import { describe, expect, it } from "vitest";
import {
  computeCostPaise,
  computeRecipeConsumptionMillis,
  computeStockStatus,
  convertQtyToBaseMillis,
  formatQtyDisplay,
  formatQtyMillis,
  parseQtyMillis,
} from "@/lib/quantity";

describe("WP-12 exact decimal quantity helpers", () => {
  it("converts kg <-> g, litre <-> ml, and dozen <-> pcs without floating-point drift", () => {
    expect(formatQtyMillis(convertQtyToBaseMillis("250", "0.001000"))).toBe("0.250");
    expect(formatQtyMillis(convertQtyToBaseMillis("0.250", "1000.000000"))).toBe("250.000");
    expect(formatQtyMillis(convertQtyToBaseMillis("1.5", "1000.000000"))).toBe("1500.000");
    expect(formatQtyMillis(convertQtyToBaseMillis("500", "0.001000"))).toBe("0.500");
    expect(formatQtyMillis(convertQtyToBaseMillis("1.5", "12.000000"))).toBe("18.000");
  });

  it("computes recipe consumption with waste factor and yield quantity", () => {
    // 100 g * 1.0 * (1 + 10%) * 3 items = 330.000 g
    const g = computeRecipeConsumptionMillis({
      recipeQuantity: "100",
      conversionFactor: "1.000000",
      wasteFactorPct: "10",
      orderItemQuantity: 3,
    });
    expect(formatQtyMillis(g)).toBe("330.000");

    // 250 g in a kg ingredient with 5% waste, qty 2 = 0.525 kg
    const kg = computeRecipeConsumptionMillis({
      recipeQuantity: "250",
      conversionFactor: "0.001000",
      wasteFactorPct: "5",
      orderItemQuantity: 2,
    });
    expect(formatQtyMillis(kg)).toBe("0.525");

    // Yield of 2 divides per-item consumption by 2
    const yielded = computeRecipeConsumptionMillis({
      recipeQuantity: "200",
      conversionFactor: "1.000000",
      wasteFactorPct: "0",
      orderItemQuantity: 1,
      yieldQuantity: "2",
    });
    expect(formatQtyMillis(yielded)).toBe("100.000");
  });

  it("computes integer paise cost with half-up rounding and formats display strings", () => {
    // 250.000 g * 3 paise/g = 750 paise
    expect(computeCostPaise(parseQtyMillis("250.000"), 3n)).toBe(750n);
    // 0.500 * 5 paise = 2.5 -> rounds half-up to 3 paise
    expect(computeCostPaise(parseQtyMillis("0.500"), 5n)).toBe(3n);
    expect(formatQtyDisplay("250.000")).toBe("250");
    expect(formatQtyDisplay("0.250")).toBe("0.25");
    expect(formatQtyDisplay("0.000")).toBe("0");
  });

  it("computes D13 stock status with exact precedence: OUT -> LOW -> EXPIRING -> HEALTHY", () => {
    expect(
      computeStockStatus({
        onHandMillis: 0n,
        reorderLevelMillis: 100000n,
        hasExpiringBatch: true,
      }),
    ).toBe("OUT");
    expect(
      computeStockStatus({
        onHandMillis: -5000n,
        reorderLevelMillis: 100000n,
        hasExpiringBatch: true,
      }),
    ).toBe("OUT");
    expect(
      computeStockStatus({
        onHandMillis: 50000n,
        reorderLevelMillis: 100000n,
        hasExpiringBatch: true,
      }),
    ).toBe("LOW");
    expect(
      computeStockStatus({
        onHandMillis: 150000n,
        reorderLevelMillis: 100000n,
        hasExpiringBatch: true,
      }),
    ).toBe("EXPIRING");
    expect(
      computeStockStatus({
        onHandMillis: 150000n,
        reorderLevelMillis: 100000n,
        hasExpiringBatch: false,
      }),
    ).toBe("HEALTHY");
  });
});
