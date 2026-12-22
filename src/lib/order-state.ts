export const ORDER_STATUSES = [
  "NEW",
  "ACCEPTED",
  "PREPARING",
  "READY",
  "DISPATCHED",
  "COMPLETED",
  "CANCELLED",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_CHANNELS = [
  "PHONE",
  "WHATSAPP",
  "WALK_IN",
  "ZOMATO",
  "SWIGGY",
  "OTHER",
] as const;

export type OrderChannel = (typeof ORDER_CHANNELS)[number];

export const FULFILMENT_TYPES = ["PICKUP", "DELIVERY"] as const;
export type FulfilmentType = (typeof FULFILMENT_TYPES)[number];

export const PAYMENT_STATES = ["UNPAID", "PARTIAL", "PAID"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/**
 * Canonical order state machine from 01-rectified-prd.md section 5.1.
 * Mirrored in PostgreSQL trigger `orders_status_transition_guard`.
 */
export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["PREPARING", "CANCELLED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["DISPATCHED", "PREPARING"], // PREPARING = reopen (requires order.reopen + reason)
  DISPATCHED: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export function isOrderTransitionAllowed(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function isPrePrepStatus(status: OrderStatus): boolean {
  return status === "NEW" || status === "ACCEPTED";
}

export function isPostPrepEditableStatus(status: OrderStatus): boolean {
  return status === "PREPARING" || status === "READY" || status === "DISPATCHED";
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === "COMPLETED" || status === "CANCELLED";
}
