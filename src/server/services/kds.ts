import { and, asc, eq, sql } from "drizzle-orm";
import type { FulfilmentType, OrderChannel, OrderStatus } from "@/lib/order-state";
import { AppError } from "@/server/auth/errors";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import { orderItemModifiers, orderItems, orders } from "@/server/db/schema";

export interface KdsModifierDTO {
  id: string;
  name: string;
  kind: string;
  quantity: number;
}

export interface KdsItemDTO {
  id: string;
  productName: string;
  variantName: string | null;
  quantity: number;
  station: string | null;
  requiresItemCompletion: boolean;
  itemStatus: "PENDING" | "PREPARED";
  preparedAt: string | null;
  notes: string | null;
  modifiers: KdsModifierDTO[];
}

export interface KdsTicketDTO {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  aggregatorRef: string | null;
  fulfilment: FulfilmentType;
  status: Extract<OrderStatus, "NEW" | "ACCEPTED" | "PREPARING" | "READY">;
  customerName: string | null;
  notes: string | null;
  promisedAt: string | null;
  receivedAt: string;
  acceptedAt: string | null;
  prepStartedAt: string | null;
  readyAt: string | null;
  version: number;
  ageMinutes: number;
  elapsedMinutes: number;
  targetMinutes: number;
  isOverdue: boolean;
  pendingRequiredCount: number;
  items: KdsItemDTO[];
}

export interface KdsTicketsResponseDTO {
  tickets: KdsTicketDTO[];
  businessId: string;
  syncedAt: string;
}

interface VKdsTicketRow {
  [key: string]: unknown;
  id: string;
  business_id: string;
  order_number: string;
  channel: OrderChannel;
  aggregator_ref: string | null;
  fulfilment: FulfilmentType;
  status: Extract<OrderStatus, "NEW" | "ACCEPTED" | "PREPARING" | "READY">;
  customer_name: string | null;
  notes: string | null;
  promised_at: Date | string | null;
  received_at: Date | string;
  accepted_at: Date | string | null;
  prep_started_at: Date | string | null;
  ready_at: Date | string | null;
  version: number;
  age_minutes: number;
  elapsed_minutes: number;
  target_minutes: number;
  is_overdue: boolean;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

/**
 * Loads live kitchen tickets from `public.v_kds_tickets` (04-data-model.md §10).
 * Strictly enforces `kds.operate` and never selects or returns financial totals,
 * payment state, customer phone, or delivery address.
 */
export async function getKdsTickets(
  db: Database,
  actor: AuthenticatedUser,
): Promise<KdsTicketsResponseDTO> {
  requirePermission(actor, "kds.operate");

  // Fetch the most recent active tickets (up to 500), then display oldest-first so fresh
  // orders are never silently hidden behind older accumulated tickets.
  const rows = await db.execute<VKdsTicketRow>(sql`
    SELECT *
    FROM (
      SELECT v.*
      FROM public.v_kds_tickets v
      WHERE v.business_id = ${actor.businessId}::uuid
      ORDER BY v.received_at DESC, v.order_number DESC
      LIMIT 500
    ) latest
    ORDER BY latest.received_at ASC, latest.order_number ASC
  `);

  const orderIds = rows.map((r) => r.id);
  const itemRows =
    orderIds.length > 0
      ? await db
          .select({
            id: orderItems.id,
            orderId: orderItems.orderId,
            productName: orderItems.productNameSnapshot,
            variantName: orderItems.variantNameSnapshot,
            quantity: orderItems.quantity,
            station: orderItems.stationSnapshot,
            requiresItemCompletion: orderItems.requiresItemCompletion,
            itemStatus: orderItems.itemStatus,
            preparedAt: orderItems.preparedAt,
            notes: orderItems.notes,
          })
          .from(orderItems)
          .where(
            sql`${orderItems.orderId} IN (${sql.join(
              orderIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
          .orderBy(asc(orderItems.productNameSnapshot), asc(orderItems.id))
      : [];

  const itemIds = itemRows.map((i) => i.id);
  const modRows =
    itemIds.length > 0
      ? await db
          .select({
            id: orderItemModifiers.id,
            orderItemId: orderItemModifiers.orderItemId,
            name: orderItemModifiers.nameSnapshot,
            kind: orderItemModifiers.kind,
            quantity: orderItemModifiers.quantity,
          })
          .from(orderItemModifiers)
          .where(
            sql`${orderItemModifiers.orderItemId} IN (${sql.join(
              itemIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
          .orderBy(asc(orderItemModifiers.nameSnapshot), asc(orderItemModifiers.id))
      : [];

  const modsByItem = new Map<string, KdsModifierDTO[]>();
  for (const mod of modRows) {
    const list = modsByItem.get(mod.orderItemId) ?? [];
    list.push({ id: mod.id, name: mod.name, kind: mod.kind, quantity: mod.quantity });
    modsByItem.set(mod.orderItemId, list);
  }

  const itemsByOrder = new Map<string, KdsItemDTO[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push({
      id: item.id,
      productName: item.productName,
      variantName: item.variantName,
      quantity: item.quantity,
      station: item.station,
      requiresItemCompletion: item.requiresItemCompletion,
      itemStatus: item.itemStatus === "PREPARED" ? "PREPARED" : "PENDING",
      preparedAt: item.preparedAt ? item.preparedAt.toISOString() : null,
      notes: item.notes,
      modifiers: modsByItem.get(item.id) ?? [],
    });
    itemsByOrder.set(item.orderId, list);
  }

  const tickets: KdsTicketDTO[] = rows.map((r) => {
    const items = itemsByOrder.get(r.id) ?? [];
    const pendingRequiredCount = items.filter(
      (i) => i.requiresItemCompletion && i.itemStatus !== "PREPARED",
    ).length;

    return {
      id: r.id,
      orderNumber: r.order_number,
      channel: r.channel,
      aggregatorRef: r.aggregator_ref,
      fulfilment: r.fulfilment,
      status: r.status,
      customerName: r.customer_name,
      notes: r.notes,
      promisedAt: toIso(r.promised_at),
      receivedAt: toIso(r.received_at) ?? new Date().toISOString(),
      acceptedAt: toIso(r.accepted_at),
      prepStartedAt: toIso(r.prep_started_at),
      readyAt: toIso(r.ready_at),
      version: Number(r.version),
      ageMinutes: Number(r.age_minutes),
      elapsedMinutes: Number(r.elapsed_minutes),
      targetMinutes: Number(r.target_minutes),
      isOverdue: Boolean(r.is_overdue),
      pendingRequiredCount,
      items,
    };
  });

  return {
    tickets,
    businessId: actor.businessId,
    syncedAt: new Date().toISOString(),
  };
}

/**
 * Marks a single order line PREPARED or PENDING for item-level KDS completion (KDS-04).
 */
export async function markOrderItemPrepared(
  db: Database,
  actor: AuthenticatedUser,
  orderId: string,
  itemId: string,
  prepared = true,
): Promise<{
  itemId: string;
  itemStatus: "PENDING" | "PREPARED";
  preparedAt: string | null;
  pendingRequiredCount: number;
  allRequiredItemsPrepared: boolean;
}> {
  requirePermission(actor, "kds.operate");

  return db.transaction(async (tx) => {
    const [orderRow] = await tx
      .select({ id: orders.id, status: orders.status })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.businessId, actor.businessId)))
      .limit(1);

    if (!orderRow) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found.");
    }
    if (orderRow.status !== "ACCEPTED" && orderRow.status !== "PREPARING") {
      throw new AppError(
        409,
        "ORDER_NOT_PREPARABLE",
        `Items can only be updated while order is ACCEPTED or PREPARING (current: ${orderRow.status}).`,
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(orderItems)
      .set({
        itemStatus: prepared ? "PREPARED" : "PENDING",
        preparedAt: prepared ? now : null,
      })
      .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
      .returning({
        id: orderItems.id,
        itemStatus: orderItems.itemStatus,
        preparedAt: orderItems.preparedAt,
      });

    if (!updated) {
      throw new AppError(404, "ORDER_ITEM_NOT_FOUND", "Order item not found.");
    }

    const [pendingRow] = await tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(orderItems)
      .where(
        and(
          eq(orderItems.orderId, orderId),
          eq(orderItems.requiresItemCompletion, true),
          sql`${orderItems.itemStatus} <> 'PREPARED'`,
        ),
      );

    const pendingRequiredCount = Number(pendingRow?.cnt ?? 0);

    return {
      itemId: updated.id,
      itemStatus: updated.itemStatus === "PREPARED" ? "PREPARED" : "PENDING",
      preparedAt: updated.preparedAt ? updated.preparedAt.toISOString() : null,
      pendingRequiredCount,
      allRequiredItemsPrepared: pendingRequiredCount === 0,
    };
  });
}
