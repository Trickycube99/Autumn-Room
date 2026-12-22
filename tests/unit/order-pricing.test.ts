import { describe, expect, it } from "vitest";
import { isDraftExpired, ORDER_DRAFT_MAX_AGE_MS } from "@/lib/order-draft";
import { calculateOrderSummary } from "@/lib/order-pricing";

describe("shared order pricing engine (WP-06)", () => {
  it("computes subtotal, discount, delivery fee, aggregated tax components, and total in paise", () => {
    const foodTax = {
      code: "FOOD_5",
      rates: [
        { component: "CGST", rateBps: 250, effectiveFrom: "2026-01-01", effectiveTo: null },
        { component: "SGST", rateBps: 250, effectiveFrom: "2026-01-01", effectiveTo: null },
      ],
    };

    const summary = calculateOrderSummary({
      lines: [
        { unitTotalPaise: 20000n, quantity: 2, taxCategory: foodTax }, // 40000
        { unitTotalPaise: 15000n, quantity: 1, taxCategory: foodTax }, // 15000
      ],
      discountPaise: 5000n,
      deliveryFeePaise: 4000n,
      orderDate: "2026-06-01",
    });

    expect(summary.subtotalPaise).toBe(55000n);
    expect(summary.discountPaise).toBe(5000n);
    expect(summary.deliveryFeePaise).toBe(4000n);
    expect(summary.taxComponents).toEqual([
      { component: "CGST", rateBps: 250, taxPaise: 1375n }, // 1000 + 375
      { component: "SGST", rateBps: 250, taxPaise: 1375n },
    ]);
    expect(summary.taxPaise).toBe(2750n);
    expect(summary.totalPaise).toBe(56750n); // 55000 - 5000 + 4000 + 2750
  });

  it("expires IndexedDB order drafts strictly after 24 hours", () => {
    const now = 1_750_000_000_000;
    expect(ORDER_DRAFT_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
    expect(isDraftExpired(now - ORDER_DRAFT_MAX_AGE_MS + 1000, now)).toBe(false);
    expect(isDraftExpired(now - ORDER_DRAFT_MAX_AGE_MS - 1, now)).toBe(true);
  });
});
