import { describe, expect, it } from "vitest";
import {
  computeCashVariancePaise,
  computeExpectedClosingPaise,
  DEFAULT_PAID_OUT_LIMIT_PAISE,
} from "@/lib/cash";

describe("WP-15 cash drawer helpers", () => {
  it("computes expected closing cash from signed movements and variance", () => {
    expect(DEFAULT_PAID_OUT_LIMIT_PAISE).toBe(50000n);
    const expected = computeExpectedClosingPaise([
      100000n, // opening ₹1,000
      50000n, // sale ₹500
      25000n, // sale ₹250
      -10000n, // refund ₹100
      -15000n, // paid-out ₹150
    ]);
    expect(expected).toBe(150000n);
    expect(
      computeCashVariancePaise({
        countedClosingPaise: 148000n,
        expectedClosingPaise: expected,
      }),
    ).toBe(-2000n);
    expect(
      computeCashVariancePaise({
        countedClosingPaise: 150000n,
        expectedClosingPaise: expected,
      }),
    ).toBe(0n);
  });
});
