import { divRoundHalfUp, parseQtyMillis, QTY_FACTOR } from "@/lib/quantity";

export const PURCHASE_ORDER_STATUSES = [
  "DRAFT",
  "SENT",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CANCELLED",
] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/**
 * Allowed manual status transitions on purchase orders.
 * `PARTIALLY_RECEIVED` and `RECEIVED` are set only by posting goods receipts.
 */
const ALLOWED_MANUAL_PO_TRANSITIONS: Record<PurchaseOrderStatus, readonly PurchaseOrderStatus[]> = {
  DRAFT: ["SENT", "CANCELLED"],
  SENT: ["CANCELLED"],
  PARTIALLY_RECEIVED: [],
  RECEIVED: [],
  CANCELLED: [],
};

export function isManualPoTransitionAllowed(
  from: PurchaseOrderStatus,
  to: PurchaseOrderStatus,
): boolean {
  return ALLOWED_MANUAL_PO_TRANSITIONS[from].includes(to);
}

/**
 * Computes exact integer paise receipt line costs from:
 * - `quantityEntered`: decimal string in entered unit (e.g. "2" kg)
 * - `quantityBaseMillis`: scaled millis in ingredient base unit (e.g. 2000000n = 2000.000 g)
 * - `unitCostPerEnteredUnitPaise`: cost per 1 entered unit in integer paise (e.g. 30000n = ₹300/kg)
 *
 * Returns:
 * - `lineTotalPaise`: exact line cost (`quantityEntered × unitCostPerEnteredUnitPaise`, half-up)
 * - `unitCostBasePaise`: cost per 1 base unit (`lineTotalPaise / quantityBase`, half-up)
 */
export function computeReceiptLineCosts(params: {
  quantityEntered: string;
  quantityBaseMillis: bigint;
  unitCostPerEnteredUnitPaise: bigint;
}): { lineTotalPaise: bigint; unitCostBasePaise: bigint } {
  if (params.unitCostPerEnteredUnitPaise < 0n) {
    throw new Error("Unit cost cannot be negative");
  }
  if (params.quantityBaseMillis <= 0n) {
    throw new Error("Base quantity must be positive");
  }

  const enteredMillis = parseQtyMillis(params.quantityEntered);
  if (enteredMillis <= 0n) {
    throw new Error("Entered quantity must be positive");
  }

  const lineTotalPaise = divRoundHalfUp(
    enteredMillis * params.unitCostPerEnteredUnitPaise,
    QTY_FACTOR,
  );
  const unitCostBasePaise = divRoundHalfUp(lineTotalPaise * QTY_FACTOR, params.quantityBaseMillis);

  return { lineTotalPaise, unitCostBasePaise };
}

/**
 * Computes suggested PO order quantity to reach 2× reorder level (WP-13):
 * `suggested = max(0, 2 * reorderLevel - max(0, onHand))`
 * Returned in scaled base-unit millis (`numeric(14,3)`).
 */
export function computeSuggestedLowStockOrderMillis(params: {
  onHandMillis: bigint;
  reorderLevelMillis: bigint;
}): bigint {
  const target = params.reorderLevelMillis * 2n;
  const effectiveOnHand = params.onHandMillis > 0n ? params.onHandMillis : 0n;
  const needed = target - effectiveOnHand;
  return needed > 0n ? needed : 0n;
}
