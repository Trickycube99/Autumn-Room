export const CASH_MOVEMENT_KINDS = ["SALE", "REFUND", "PAID_OUT", "OPENING"] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];

export const DEFAULT_PAID_OUT_LIMIT_PAISE = 50000n; // ₹500.00 (DEC-37)

/**
 * Computes expected closing cash strictly as the sum of signed cash_movements.
 */
export function computeExpectedClosingPaise(signedDeltasPaise: readonly bigint[]): bigint {
  let total = 0n;
  for (const delta of signedDeltasPaise) {
    total += delta;
  }
  return total;
}

export function computeCashVariancePaise(params: {
  countedClosingPaise: bigint;
  expectedClosingPaise: bigint;
}): bigint {
  return params.countedClosingPaise - params.expectedClosingPaise;
}
