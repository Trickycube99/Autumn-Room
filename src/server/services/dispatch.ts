import { sql } from "drizzle-orm";
import type { FulfilmentType, OrderChannel, OrderStatus, PaymentState } from "@/lib/order-state";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import { canSeeUnmaskedContact } from "./customers";

export interface DispatchOrderDTO {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  fulfilment: FulfilmentType;
  status: Extract<OrderStatus, "READY" | "DISPATCHED">;
  customerName: string | null;
  // Strictly omitted for PICKUP orders per PRD 4.1 (enforced in SQL query too).
  customerPhone?: string | null;
  deliveryAddress?: string | null;
  deliveryAreaName: string | null;
  paymentState: PaymentState;
  itemCount: number;
  ageMinutes: number;
  readyAt: string | null;
  dispatchedAt: string | null;
  version: number;
}

export interface DispatchOrdersResponseDTO {
  orders: DispatchOrderDTO[];
  canOverrideUnpaidCompletion: boolean;
  businessId: string;
  syncedAt: string;
}

interface DispatchRow {
  [key: string]: unknown;
  id: string;
  order_number: string;
  channel: OrderChannel;
  aggregator_ref: string | null;
  fulfilment: FulfilmentType;
  status: Extract<OrderStatus, "READY" | "DISPATCHED">;
  customer_name_snapshot: string | null;
  delivery_phone: string | null;
  delivery_address: string | null;
  delivery_area_name: string | null;
  payment_state: PaymentState;
  item_count: number;
  age_minutes: number;
  ready_at: Date | string | null;
  dispatched_at: Date | string | null;
  version: number;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

/**
 * Loads READY and DISPATCHED orders for the mobile-first Dispatch screen (WP-09).
 * Enforces PRD 4.1 directly inside SQL: customer phone & delivery address are
 * returned ONLY for `fulfilment = 'DELIVERY'`, never for `PICKUP`.
 * Financial totals are never selected or returned.
 */
export async function getDispatchOrders(
  db: Database,
  actor: AuthenticatedUser,
): Promise<DispatchOrdersResponseDTO> {
  requirePermission(actor, "dispatch.operate");

  // Fetch the most recent READY/DISPATCHED orders (up to 500), displayed oldest-ready-first.
  const rows = await db.execute<DispatchRow>(sql`
    SELECT *
    FROM (
      SELECT
        v.id,
        v.order_number,
        v.channel,
        v.aggregator_ref,
        v.fulfilment,
        v.status,
        v.customer_name_snapshot,
        CASE WHEN v.fulfilment = 'DELIVERY' THEN v.customer_phone_snapshot ELSE NULL END AS delivery_phone,
        CASE WHEN v.fulfilment = 'DELIVERY' THEN v.delivery_address_snapshot ELSE NULL END AS delivery_address,
        CASE WHEN v.fulfilment = 'DELIVERY' THEN v.delivery_area_name ELSE NULL END AS delivery_area_name,
        v.payment_state,
        v.item_count,
        v.age_minutes,
        v.ready_at,
        v.dispatched_at,
        v.received_at,
        v.version
      FROM public.v_order_list v
      WHERE v.business_id = ${actor.businessId}::uuid
        AND v.status IN ('READY', 'DISPATCHED')
      ORDER BY v.ready_at DESC NULLS LAST, v.received_at DESC
      LIMIT 500
    ) latest
    ORDER BY latest.ready_at ASC NULLS LAST, latest.received_at ASC
  `);

  const orders: DispatchOrderDTO[] = rows.map((row) => {
    const dto: DispatchOrderDTO = {
      id: row.id,
      orderNumber: row.order_number,
      channel: row.channel,
      aggregatorRef: row.aggregator_ref,
      fulfilment: row.fulfilment,
      status: row.status,
      customerName: row.customer_name_snapshot,
      deliveryAreaName: row.delivery_area_name,
      paymentState: row.payment_state,
      itemCount: Number(row.item_count),
      ageMinutes: Number(row.age_minutes),
      readyAt: toIso(row.ready_at),
      dispatchedAt: toIso(row.dispatched_at),
      version: Number(row.version),
    };

    if (row.fulfilment === "DELIVERY" && canSeeUnmaskedContact(actor, { fulfilment: "DELIVERY" })) {
      dto.customerPhone = row.delivery_phone;
      dto.deliveryAddress = row.delivery_address;
    }

    return dto;
  });

  return {
    orders,
    canOverrideUnpaidCompletion: actor.permissions.has("order.cancel_post_prep"),
    businessId: actor.businessId,
    syncedAt: new Date().toISOString(),
  };
}
