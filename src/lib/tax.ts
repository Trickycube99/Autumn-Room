import { toIstDateString } from "./ist";
import { multiplyPaiseByBpsHalfUp } from "./money";

export interface TaxRateEntry {
  component: string;
  rateBps: number;
  /** Inclusive start date (YYYY-MM-DD, IST). */
  effectiveFrom: string;
  /** Exclusive end date (YYYY-MM-DD, IST). Null means open-ended. */
  effectiveTo: string | null;
}

export interface TaxCategoryWithRates {
  code: string;
  name?: string;
  rates: readonly TaxRateEntry[];
}

export interface TaxComponentResult {
  component: string;
  rateBps: number;
  taxPaise: bigint;
}

export interface TaxCalculationResult {
  lineSubtotalPaise: bigint;
  taxDate: string;
  taxCategoryCode: string;
  components: TaxComponentResult[];
  totalTaxPaise: bigint;
}

/**
 * Calculates per-component tax in integer paise for a given line subtotal,
 * tax category with effective-dated rates, and business date (evaluated in IST).
 *
 * Effective-date rule: matches PostgreSQL half-open range `[effectiveFrom, effectiveTo)`:
 *   effectiveFrom <= taxDate && (effectiveTo === null || taxDate < effectiveTo)
 *
 * Rounding rule (documented in 03-tech-stack.md §4):
 * - Each tax component is calculated independently on `lineSubtotalPaise`.
 * - Each component uses integer round-half-up: `floor((subtotal * rateBps + 5000) / 10000)`.
 * - Exact half-paisa ties (remainder === 5000) round UP.
 * - `totalTaxPaise` is the exact sum of the rounded per-component paise amounts.
 */
export function calculateTax(
  lineSubtotalPaise: bigint,
  taxCategory: TaxCategoryWithRates,
  date: Date | string,
): TaxCalculationResult {
  if (lineSubtotalPaise < 0n) {
    throw new Error("lineSubtotalPaise must be non-negative");
  }

  const taxDate = toIstDateString(date);

  const activeByComponent = new Map<string, TaxRateEntry>();
  for (const rate of taxCategory.rates) {
    const isActive =
      rate.effectiveFrom <= taxDate && (rate.effectiveTo === null || taxDate < rate.effectiveTo);
    if (!isActive) continue;

    if (activeByComponent.has(rate.component)) {
      throw new Error(
        `Overlapping active tax rates found for ${taxCategory.code}/${rate.component} on ${taxDate}`,
      );
    }
    activeByComponent.set(rate.component, rate);
  }

  const components: TaxComponentResult[] = Array.from(activeByComponent.values())
    .sort((a, b) => a.component.localeCompare(b.component))
    .map((entry) => ({
      component: entry.component,
      rateBps: entry.rateBps,
      taxPaise: multiplyPaiseByBpsHalfUp(lineSubtotalPaise, entry.rateBps),
    }));

  const totalTaxPaise = components.reduce((sum, item) => sum + item.taxPaise, 0n);

  return {
    lineSubtotalPaise,
    taxDate,
    taxCategoryCode: taxCategory.code,
    components,
    totalTaxPaise,
  };
}
