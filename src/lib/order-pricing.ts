import { calculateTax, type TaxCategoryWithRates, type TaxComponentResult } from "./tax";

export interface PricingLineInput {
  unitTotalPaise: bigint;
  quantity: number;
  lineDiscountPaise?: bigint;
  taxCategory: TaxCategoryWithRates;
}

export interface ComputedOrderSummary {
  subtotalPaise: bigint;
  discountPaise: bigint;
  deliveryFeePaise: bigint;
  taxPaise: bigint;
  totalPaise: bigint;
  taxComponents: TaxComponentResult[];
  lines: Array<{
    unitTotalPaise: bigint;
    quantity: number;
    lineDiscountPaise: bigint;
    lineSubtotalPaise: bigint;
    lineTaxPaise: bigint;
    taxRateSnapshotBps: number;
    taxCategoryCode: string;
  }>;
}

/**
 * Pure, client+server shared order pricing engine (WP-06).
 * Uses WP-02 `calculateTax` and integer `bigint` paise only (zero floats).
 * Both the New Order live summary panel and `createOrder` call this function
 * so preview totals match stored totals to the paisa.
 */
export function calculateOrderSummary(params: {
  lines: readonly PricingLineInput[];
  discountPaise: bigint;
  deliveryFeePaise: bigint;
  orderDate: Date | string;
}): ComputedOrderSummary {
  let subtotalPaise = 0n;
  let taxPaise = 0n;
  const componentMap = new Map<string, TaxComponentResult>();
  const computedLines: ComputedOrderSummary["lines"] = [];

  for (const line of params.lines) {
    const lineDiscountPaise = line.lineDiscountPaise ?? 0n;
    const grossLine = line.unitTotalPaise * BigInt(line.quantity);
    const lineSubtotalPaise = grossLine - lineDiscountPaise;
    const taxResult = calculateTax(lineSubtotalPaise, line.taxCategory, params.orderDate);
    const taxRateSnapshotBps = taxResult.components.reduce((acc, c) => acc + c.rateBps, 0);

    for (const comp of taxResult.components) {
      const key = `${comp.component}:${comp.rateBps}`;
      const existing = componentMap.get(key);
      if (existing) {
        existing.taxPaise += comp.taxPaise;
      } else {
        componentMap.set(key, {
          component: comp.component,
          rateBps: comp.rateBps,
          taxPaise: comp.taxPaise,
        });
      }
    }

    subtotalPaise += lineSubtotalPaise;
    taxPaise += taxResult.totalTaxPaise;

    computedLines.push({
      unitTotalPaise: line.unitTotalPaise,
      quantity: line.quantity,
      lineDiscountPaise,
      lineSubtotalPaise,
      lineTaxPaise: taxResult.totalTaxPaise,
      taxRateSnapshotBps,
      taxCategoryCode: line.taxCategory.code,
    });
  }

  const totalPaise = subtotalPaise - params.discountPaise + params.deliveryFeePaise + taxPaise;
  const taxComponents = Array.from(componentMap.values()).sort((a, b) =>
    a.component.localeCompare(b.component),
  );

  return {
    subtotalPaise,
    discountPaise: params.discountPaise,
    deliveryFeePaise: params.deliveryFeePaise,
    taxPaise,
    totalPaise,
    taxComponents,
    lines: computedLines,
  };
}

/**
 * Converts a numeric percent string like "10.00" or "12.5" into integer basis points (1000, 1250)
 * using exact string math (zero floating point).
 */
export function parsePercentStringToBps(percentStr: string): number {
  const cleaned = percentStr.trim();
  const [whole = "0", frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
}
