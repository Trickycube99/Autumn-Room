import { describe, expect, it } from "vitest";
import {
  computeReceiptLineCosts,
  computeSuggestedLowStockOrderMillis,
  isManualPoTransitionAllowed,
} from "@/lib/purchasing";
import { formatQtyMillis, parseQtyMillis } from "@/lib/quantity";

describe("WP-13 purchasing helpers", () => {
  it("computes agreeing line total and base-unit paise cost for a 2 kg purchase", () => {
    // 2 kg @ ₹300.00/kg (30000 paise/kg) -> 2000 g @ 30 paise/g = 60000 paise (₹600.00)
    const result = computeReceiptLineCosts({
      quantityEntered: "2",
      quantityBaseMillis: parseQtyMillis("2000.000"),
      unitCostPerEnteredUnitPaise: 30000n,
    });
    expect(result.lineTotalPaise).toBe(60000n);
    expect(result.unitCostBasePaise).toBe(30n);
    expect(result.unitCostBasePaise * 2000n).toBe(result.lineTotalPaise);
  });

  it("computes suggested PO quantity to reach 2× reorder level", () => {
    expect(
      formatQtyMillis(
        computeSuggestedLowStockOrderMillis({
          onHandMillis: parseQtyMillis("0"),
          reorderLevelMillis: parseQtyMillis("500"),
        }),
      ),
    ).toBe("1000.000");
    expect(
      formatQtyMillis(
        computeSuggestedLowStockOrderMillis({
          onHandMillis: parseQtyMillis("200"),
          reorderLevelMillis: parseQtyMillis("500"),
        }),
      ),
    ).toBe("800.000");
    expect(
      formatQtyMillis(
        computeSuggestedLowStockOrderMillis({
          onHandMillis: parseQtyMillis("-50"),
          reorderLevelMillis: parseQtyMillis("500"),
        }),
      ),
    ).toBe("1000.000");
  });

  it("enforces manual PO status transitions", () => {
    expect(isManualPoTransitionAllowed("DRAFT", "SENT")).toBe(true);
    expect(isManualPoTransitionAllowed("DRAFT", "CANCELLED")).toBe(true);
    expect(isManualPoTransitionAllowed("SENT", "CANCELLED")).toBe(true);
    expect(isManualPoTransitionAllowed("DRAFT", "RECEIVED")).toBe(false);
    expect(isManualPoTransitionAllowed("PARTIALLY_RECEIVED", "CANCELLED")).toBe(false);
    expect(isManualPoTransitionAllowed("RECEIVED", "DRAFT")).toBe(false);
  });
});
