import type { DbTransaction } from "@/server/db";

export interface OrderAcceptedEvent {
  orderId: string;
  businessId: string;
  actorUserId: string;
}

/**
 * No-op hook invoked once inside the `NEW -> ACCEPTED` transaction (WP-05).
 * WP-12 replaces/extends this hook to run recipe-based stock deduction (D1).
 */
export async function onOrderAccepted(
  _tx: DbTransaction,
  _event: OrderAcceptedEvent,
): Promise<void> {
  // Intentionally no-op in WP-05; no stock movements are written here.
}

export const orderHooks = {
  onOrderAccepted,
};
