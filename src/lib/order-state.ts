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

export const ORDER_CHANNEL_LABELS: Record<OrderChannel, string> = {
  PHONE: "PHONE",
  WHATSAPP: "WHATSAPP",
  WALK_IN: "WALK-IN",
  ZOMATO: "ZOMATO",
  SWIGGY: "SWIGGY",
  OTHER: "OTHER",
};

export interface AllowedOrderAction {
  to: OrderStatus;
  label: string;
  requiresReason: boolean;
  isDestructive: boolean;
}

/**
 * Returns status transitions the actor is permitted to execute from `fromStatus`,
 * reusing the canonical `ALLOWED_ORDER_TRANSITIONS` table and mirroring the exact
 * permission checks enforced server-side in `transitionOrder` (WP-05).
 */
export function getAllowedOrderActions(
  fromStatus: OrderStatus,
  permissions: ReadonlySet<string>,
): AllowedOrderAction[] {
  const targets = ALLOWED_ORDER_TRANSITIONS[fromStatus];
  const actions: AllowedOrderAction[] = [];

  for (const to of targets) {
    const isReopen = fromStatus === "READY" && to === "PREPARING";
    const isCancel = to === "CANCELLED";
    const isPostPrepCancel = isCancel && fromStatus === "PREPARING";
    const isPrePrepCancel = isCancel && (fromStatus === "NEW" || fromStatus === "ACCEPTED");

    if (isReopen) {
      if (permissions.has("order.reopen")) {
        actions.push({
          to,
          label: "Reopen order",
          requiresReason: true,
          isDestructive: false,
        });
      }
    } else if (isPostPrepCancel) {
      if (permissions.has("order.cancel_post_prep")) {
        actions.push({
          to,
          label: "Cancel order",
          requiresReason: true,
          isDestructive: true,
        });
      }
    } else if (isPrePrepCancel) {
      if (permissions.has("order.cancel_pre_prep")) {
        actions.push({
          to,
          label: "Cancel order",
          requiresReason: true,
          isDestructive: true,
        });
      }
    } else if (to === "ACCEPTED") {
      if (permissions.has("kds.operate")) {
        actions.push({ to, label: "Accept", requiresReason: false, isDestructive: false });
      }
    } else if (to === "PREPARING") {
      if (permissions.has("kds.operate")) {
        actions.push({
          to,
          label: "Start preparing",
          requiresReason: false,
          isDestructive: false,
        });
      }
    } else if (to === "READY") {
      if (permissions.has("kds.operate")) {
        actions.push({ to, label: "Mark ready", requiresReason: false, isDestructive: false });
      }
    } else if (to === "DISPATCHED") {
      if (permissions.has("dispatch.operate")) {
        actions.push({
          to,
          label: "Dispatched / Picked up",
          requiresReason: false,
          isDestructive: false,
        });
      }
    } else if (to === "COMPLETED") {
      if (permissions.has("dispatch.operate")) {
        actions.push({
          to,
          label: "Complete order",
          requiresReason: false,
          isDestructive: false,
        });
      }
    }
  }

  return actions;
}

export function isTerminalStatus(status: OrderStatus): boolean {
  return status === "COMPLETED" || status === "CANCELLED";
}
