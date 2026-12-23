import type { DbTransaction } from "@/server/db";
import { deductStockForAcceptedOrder } from "@/server/services/inventory";

export interface OrderAcceptedEvent {
  orderId: string;
  businessId: string;
  actorUserId: string;
  actorCanNegativeOverride?: boolean;
  allowNegativeOverride?: boolean;
}

/**
 * Hook invoked once inside the `NEW -> ACCEPTED` transaction (WP-05 / WP-12 D1).
 * Executes recipe-based and modifier-based stock deduction inside the same transaction.
 */
export async function onOrderAccepted(
  tx: DbTransaction,
  event: OrderAcceptedEvent,
): Promise<void> {
  await deductStockForAcceptedOrder(tx, {
    orderId: event.orderId,
    businessId: event.businessId,
    actorUserId: event.actorUserId,
    actorCanNegativeOverride: Boolean(event.actorCanNegativeOverride),
    allowNegativeOverride: Boolean(event.allowNegativeOverride),
  });
}

export const orderHooks = {
  onOrderAccepted,
};
