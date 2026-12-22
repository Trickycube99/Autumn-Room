import { and, asc, desc, eq, ilike, isNull, lt, or, sql } from "drizzle-orm";
import { maskAddress, maskPhone, normalizePhoneToE164 } from "@/lib/phone";
import { AppError, AuthError } from "@/server/auth/errors";
import { assertCanManageSetting } from "@/server/auth/policies";
import { requirePermission, type AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  businessSettings,
  customerAddresses,
  customers,
  deliveryAreas,
  orders,
} from "@/server/db/schema";
import { writeAudit } from "./audit";

export type OrderFulfilmentContext = "DELIVERY" | "PICKUP";

export interface ContactVisibilityContext {
  fulfilment?: OrderFulfilmentContext;
}

/**
 * Server-side contact visibility rule (PRD 4.1, 4.3, 9.3 & DEC-11):
 * - Roles without `customer.view_contact` (e.g. Kitchen): NEVER see raw phone/address.
 * - Dispatch: sees raw phone/address ONLY when context is `fulfilment: "DELIVERY"`.
 * - Owner, Manager, Cashier (hold `customer.view_contact`): see raw phone/address.
 */
export function canSeeUnmaskedContact(
  actor: AuthenticatedUser,
  context?: ContactVisibilityContext,
): boolean {
  if (!actor.isActive || !actor.permissions.has("customer.view_contact")) {
    return false;
  }
  if (actor.roleKey === "dispatch") {
    return context?.fulfilment === "DELIVERY";
  }
  return true;
}

export interface SerializedAddress {
  id: string;
  customerId: string;
  line1: string;
  line2: string | null;
  landmark: string | null;
  deliveryAreaId: string | null;
  deliveryAreaName: string | null;
  isDefault: boolean;
}

export interface SerializedCustomer {
  id: string;
  name: string | null;
  phone: string | null;
  phoneMasked: boolean;
  notes: string | null;
  isAnonymized: boolean;
  lastOrderAt: string | null;
  addresses: SerializedAddress[];
}

export interface CustomerOrderHistoryItem {
  orderId: string;
  orderNumber: string;
  channel: string;
  isAggregator: boolean;
  totalPaise: string;
  status: string;
  receivedAt: string;
}

/**
 * Loads a customer's order history from `orders` (resolves DEC-12 from WP-04).
 * Direct and aggregator channels are clearly tagged via `isAggregator`.
 */
export async function getCustomerOrderHistory(
  db: Database,
  customerId: string,
  businessId: string,
): Promise<CustomerOrderHistoryItem[]> {
  const rows = await db
    .select({
      orderId: orders.id,
      orderNumber: orders.orderNumber,
      channel: orders.channel,
      totalPaise: orders.totalPaise,
      status: orders.status,
      receivedAt: orders.receivedAt,
    })
    .from(orders)
    .where(and(eq(orders.customerId, customerId), eq(orders.businessId, businessId)))
    .orderBy(desc(orders.receivedAt))
    .limit(50);

  return rows.map((row) => ({
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    channel: row.channel,
    isAggregator: row.channel === "ZOMATO" || row.channel === "SWIGGY",
    totalPaise: row.totalPaise.toString(),
    status: row.status,
    receivedAt: row.receivedAt.toISOString(),
  }));
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

export function serializeCustomerForActor(
  actor: AuthenticatedUser,
  row: {
    id: string;
    name: string | null;
    phoneE164: string | null;
    notes: string | null;
    isAnonymized: boolean;
    lastOrderAt: Date | null;
  },
  addresses: SerializedAddress[],
  context?: ContactVisibilityContext,
): SerializedCustomer {
  const showRaw = canSeeUnmaskedContact(actor, context);

  return {
    id: row.id,
    name: row.name,
    phone: showRaw ? row.phoneE164 : maskPhone(row.phoneE164),
    phoneMasked: !showRaw && row.phoneE164 !== null,
    notes: row.notes,
    isAnonymized: row.isAnonymized,
    lastOrderAt: row.lastOrderAt ? row.lastOrderAt.toISOString() : null,
    addresses: showRaw ? addresses : addresses.map((addr) => maskAddress(addr)),
  };
}

async function loadAddressesByCustomerIds(
  db: Database,
  customerIds: string[],
): Promise<Map<string, SerializedAddress[]>> {
  const map = new Map<string, SerializedAddress[]>();
  if (customerIds.length === 0) return map;

  const rows = await db
    .select({
      id: customerAddresses.id,
      customerId: customerAddresses.customerId,
      line1: customerAddresses.line1,
      line2: customerAddresses.line2,
      landmark: customerAddresses.landmark,
      deliveryAreaId: customerAddresses.deliveryAreaId,
      deliveryAreaName: deliveryAreas.name,
      isDefault: customerAddresses.isDefault,
    })
    .from(customerAddresses)
    .leftJoin(deliveryAreas, eq(deliveryAreas.id, customerAddresses.deliveryAreaId))
    .where(
      sql`${customerAddresses.customerId} IN (${sql.join(
        customerIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    )
    .orderBy(desc(customerAddresses.isDefault), asc(customerAddresses.id));

  for (const row of rows) {
    const list = map.get(row.customerId) ?? [];
    list.push(row);
    map.set(row.customerId, list);
  }
  return map;
}

export async function lookupCustomers(
  db: Database,
  actor: AuthenticatedUser,
  options?: { query?: string; phone?: string; limit?: number; context?: ContactVisibilityContext },
): Promise<SerializedCustomer[]> {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const canSearchByPhone = canSeeUnmaskedContact(actor, options?.context);

  let normalizedPhone: string | null = null;
  if (options?.phone?.trim()) {
    if (!canSearchByPhone) {
      throw new AuthError(403, "FORBIDDEN", "Missing permission to search by customer phone.");
    }
    try {
      normalizedPhone = normalizePhoneToE164(options.phone);
    } catch (err) {
      throw new AppError(
        400,
        "INVALID_PHONE",
        err instanceof Error ? err.message : "Invalid phone number.",
      );
    }
  } else if (options?.query?.trim() && canSearchByPhone) {
    try {
      normalizedPhone = normalizePhoneToE164(options.query);
    } catch {
      normalizedPhone = null;
    }
  }

  let rows;
  if (normalizedPhone) {
    rows = await db
      .select()
      .from(customers)
      .where(
        and(eq(customers.businessId, actor.businessId), eq(customers.phoneE164, normalizedPhone)),
      )
      .limit(limit);
  } else if (options?.query?.trim()) {
    const pattern = `%${options.query.trim()}%`;
    rows = await db
      .select()
      .from(customers)
      .where(and(eq(customers.businessId, actor.businessId), ilike(customers.name, pattern)))
      .orderBy(asc(customers.name))
      .limit(limit);
  } else {
    rows = await db
      .select()
      .from(customers)
      .where(eq(customers.businessId, actor.businessId))
      .orderBy(desc(customers.updatedAt))
      .limit(limit);
  }

  const addressMap = await loadAddressesByCustomerIds(
    db,
    rows.map((r) => r.id),
  );

  return rows.map((row) =>
    serializeCustomerForActor(actor, row, addressMap.get(row.id) ?? [], options?.context),
  );
}

export async function getCustomerProfile(
  db: Database,
  actor: AuthenticatedUser,
  customerId: string,
  context?: ContactVisibilityContext,
) {
  const [row] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.businessId, actor.businessId)))
    .limit(1);

  if (!row) {
    throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
  }

  const addressMap = await loadAddressesByCustomerIds(db, [row.id]);
  const customer = serializeCustomerForActor(actor, row, addressMap.get(row.id) ?? [], context);
  const orderHistory = await getCustomerOrderHistory(db, row.id, actor.businessId);

  const [settingsRow] = await db
    .select({ customerNoticeText: businessSettings.customerNoticeText })
    .from(businessSettings)
    .where(eq(businessSettings.businessId, actor.businessId))
    .limit(1);

  return {
    customer,
    orderHistory,
    customerNoticeText: settingsRow?.customerNoticeText ?? null,
  };
}

/**
 * Strict 403 contact endpoint helper: rejects any caller not authorized to see
 * raw phone/address (e.g. Kitchen always; Dispatch unless fulfilment is DELIVERY).
 */
export async function getCustomerContactStrict(
  db: Database,
  actor: AuthenticatedUser,
  customerId: string,
  context?: ContactVisibilityContext,
) {
  if (!canSeeUnmaskedContact(actor, context)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "You do not have permission to view this customer's contact details.",
    );
  }

  const [row] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), eq(customers.businessId, actor.businessId)))
    .limit(1);

  if (!row) {
    throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
  }

  const addressMap = await loadAddressesByCustomerIds(db, [row.id]);
  return {
    customerId: row.id,
    phoneE164: row.phoneE164,
    addresses: addressMap.get(row.id) ?? [],
  };
}

export async function createCustomer(
  db: Database,
  actor: AuthenticatedUser,
  input: { name?: string | null; phone?: string | null; notes?: string | null },
) {
  requirePermission(actor, "customer.edit");

  let phoneE164: string | null = null;
  if (input.phone?.trim()) {
    try {
      phoneE164 = normalizePhoneToE164(input.phone);
    } catch (err) {
      throw new AppError(
        400,
        "INVALID_PHONE",
        err instanceof Error ? err.message : "Invalid phone number.",
      );
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(customers)
        .values({
          businessId: actor.businessId,
          name: input.name?.trim() || null,
          phoneE164,
          notes: input.notes?.trim() || null,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "CUSTOMER_CREATE_FAILED", "Could not create customer.");
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "customer.created",
        entityType: "customer",
        entityId: created.id,
        before: null,
        after: {
          name: created.name,
          phoneE164: created.phoneE164,
          notes: created.notes,
        },
      });

      return serializeCustomerForActor(actor, created, []);
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "CUSTOMER_DUPLICATE_PHONE",
        "A customer with this phone number already exists.",
      );
    }
    throw err;
  }
}

export async function updateCustomer(
  db: Database,
  actor: AuthenticatedUser,
  customerId: string,
  input: { name?: string | null; phone?: string | null; notes?: string | null },
) {
  requirePermission(actor, "customer.edit");

  let nextPhone: string | null | undefined;
  if (input.phone !== undefined) {
    if (!input.phone?.trim()) {
      nextPhone = null;
    } else {
      try {
        nextPhone = normalizePhoneToE164(input.phone);
      } catch (err) {
        throw new AppError(
          400,
          "INVALID_PHONE",
          err instanceof Error ? err.message : "Invalid phone number.",
        );
      }
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.businessId, actor.businessId)))
        .limit(1);

      if (!before) {
        throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
      }

      const [updated] = await tx
        .update(customers)
        .set({
          name: input.name !== undefined ? input.name?.trim() || null : before.name,
          phoneE164: nextPhone !== undefined ? nextPhone : before.phoneE164,
          notes: input.notes !== undefined ? input.notes?.trim() || null : before.notes,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, customerId))
        .returning();

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "customer.updated",
        entityType: "customer",
        entityId: customerId,
        before: {
          name: before.name,
          phoneE164: before.phoneE164,
          notes: before.notes,
        },
        after: {
          name: updated?.name,
          phoneE164: updated?.phoneE164,
          notes: updated?.notes,
        },
      });

      if (!updated) {
        throw new AppError(500, "CUSTOMER_UPDATE_FAILED", "Could not update customer.");
      }

      const addressMap = await loadAddressesByCustomerIds(db, [updated.id]);
      return serializeCustomerForActor(actor, updated, addressMap.get(updated.id) ?? []);
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "CUSTOMER_DUPLICATE_PHONE",
        "Another customer already uses this phone number.",
      );
    }
    throw err;
  }
}

export async function addCustomerAddress(
  db: Database,
  actor: AuthenticatedUser,
  customerId: string,
  input: {
    line1: string;
    line2?: string | null;
    landmark?: string | null;
    deliveryAreaId?: string | null;
    isDefault?: boolean;
  },
) {
  requirePermission(actor, "customer.edit");

  return db.transaction(async (tx) => {
    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.businessId, actor.businessId)))
      .limit(1);

    if (!customer) {
      throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
    }

    if (input.deliveryAreaId) {
      const [area] = await tx
        .select({ id: deliveryAreas.id })
        .from(deliveryAreas)
        .where(
          and(
            eq(deliveryAreas.id, input.deliveryAreaId),
            eq(deliveryAreas.businessId, actor.businessId),
          ),
        )
        .limit(1);
      if (!area) {
        throw new AppError(404, "DELIVERY_AREA_NOT_FOUND", "Delivery area not found.");
      }
    }

    if (input.isDefault) {
      await tx
        .update(customerAddresses)
        .set({ isDefault: false })
        .where(eq(customerAddresses.customerId, customerId));
    }

    const [created] = await tx
      .insert(customerAddresses)
      .values({
        customerId,
        line1: input.line1.trim(),
        line2: input.line2?.trim() || null,
        landmark: input.landmark?.trim() || null,
        deliveryAreaId: input.deliveryAreaId ?? null,
        isDefault: input.isDefault ?? false,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "ADDRESS_CREATE_FAILED", "Could not add address.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "customer.address_added",
      entityType: "customer_address",
      entityId: created.id,
      before: null,
      after: {
        customerId: created.customerId,
        deliveryAreaId: created.deliveryAreaId,
        isDefault: created.isDefault,
      },
    });

    return created;
  });
}

// ---------------------------------------------------------------------------
// Delivery areas (Owner and Manager only; deactivate, never delete)
// ---------------------------------------------------------------------------

export async function listDeliveryAreas(db: Database, businessId: string) {
  const rows = await db
    .select()
    .from(deliveryAreas)
    .where(eq(deliveryAreas.businessId, businessId))
    .orderBy(asc(deliveryAreas.name));

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    deliveryFeePaise: r.deliveryFeePaise.toString(),
    isActive: r.isActive,
  }));
}

export async function createDeliveryArea(
  db: Database,
  actor: AuthenticatedUser,
  input: { name: string; deliveryFeePaise: bigint },
) {
  assertCanManageSetting(actor, "operational");

  if (input.deliveryFeePaise < 0n) {
    throw new AppError(400, "INVALID_DELIVERY_FEE", "Delivery fee cannot be negative.");
  }

  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(deliveryAreas)
      .values({
        businessId: actor.businessId,
        name: input.name.trim(),
        deliveryFeePaise: input.deliveryFeePaise,
        isActive: true,
      })
      .returning();

    if (!created) {
      throw new AppError(500, "DELIVERY_AREA_CREATE_FAILED", "Could not create delivery area.");
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "delivery_area.created",
      entityType: "delivery_area",
      entityId: created.id,
      before: null,
      after: {
        name: created.name,
        deliveryFeePaise: created.deliveryFeePaise.toString(),
        isActive: created.isActive,
      },
    });

    return {
      ...created,
      deliveryFeePaise: created.deliveryFeePaise.toString(),
    };
  });
}

export async function updateDeliveryArea(
  db: Database,
  actor: AuthenticatedUser,
  areaId: string,
  input: { name?: string; deliveryFeePaise?: bigint; isActive?: boolean },
) {
  assertCanManageSetting(actor, "operational");

  if (input.deliveryFeePaise !== undefined && input.deliveryFeePaise < 0n) {
    throw new AppError(400, "INVALID_DELIVERY_FEE", "Delivery fee cannot be negative.");
  }

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(deliveryAreas)
      .where(and(eq(deliveryAreas.id, areaId), eq(deliveryAreas.businessId, actor.businessId)))
      .limit(1);

    if (!before) {
      throw new AppError(404, "DELIVERY_AREA_NOT_FOUND", "Delivery area not found.");
    }

    const [updated] = await tx
      .update(deliveryAreas)
      .set({
        name: input.name !== undefined ? input.name.trim() : before.name,
        deliveryFeePaise: input.deliveryFeePaise ?? before.deliveryFeePaise,
        isActive: input.isActive ?? before.isActive,
      })
      .where(eq(deliveryAreas.id, areaId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "delivery_area.updated",
      entityType: "delivery_area",
      entityId: areaId,
      before: {
        name: before.name,
        deliveryFeePaise: before.deliveryFeePaise.toString(),
        isActive: before.isActive,
      },
      after: {
        name: updated?.name,
        deliveryFeePaise: updated?.deliveryFeePaise.toString(),
        isActive: updated?.isActive,
      },
    });

    return updated ? { ...updated, deliveryFeePaise: updated.deliveryFeePaise.toString() } : null;
  });
}

// ---------------------------------------------------------------------------
// Retention dry-run (D7) — read-only; scheduling & anonymization live in WP-19
// ---------------------------------------------------------------------------

export interface RetentionDryRunResult {
  retentionMonths: number;
  cutoffIso: string;
  candidates: Array<{
    customerId: string;
    lastActivityAt: string;
  }>;
}

/**
 * Dry-run retention check (D7). Lists non-anonymized customers with no activity
 * for more than `business_settings.customer_retention_months`. Writes nothing.
 */
export async function findRetentionCandidates(
  db: Database,
  businessId: string,
  asOf: Date = new Date(),
): Promise<RetentionDryRunResult> {
  const [settings] = await db
    .select({ customerRetentionMonths: businessSettings.customerRetentionMonths })
    .from(businessSettings)
    .where(eq(businessSettings.businessId, businessId))
    .limit(1);

  const retentionMonths = settings?.customerRetentionMonths ?? 24;
  const cutoff = new Date(asOf.getTime());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - retentionMonths);

  const rows = await db
    .select({
      id: customers.id,
      lastOrderAt: customers.lastOrderAt,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(
      and(
        eq(customers.businessId, businessId),
        eq(customers.isAnonymized, false),
        or(
          lt(customers.lastOrderAt, cutoff),
          and(isNull(customers.lastOrderAt), lt(customers.createdAt, cutoff)),
        ),
      ),
    );

  return {
    retentionMonths,
    cutoffIso: cutoff.toISOString(),
    candidates: rows.map((r) => ({
      customerId: r.id,
      lastActivityAt: (r.lastOrderAt ?? r.createdAt).toISOString(),
    })),
  };
}
