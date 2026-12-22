import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { auditLogs, customerAddresses, customers, deliveryAreas, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import {
  addCustomerAddress,
  createCustomer,
  createDeliveryArea,
  findRetentionCandidates,
  getCustomerContactStrict,
  getCustomerProfile,
  lookupCustomers,
  updateCustomer,
} from "@/server/services/customers";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("WP-04 DB integration: customers, normalization, privacy, retention", () => {
  const suffix = randomUUID().slice(0, 6);
  const randTail = String(Math.floor(10000000 + Math.random() * 89999999));
  const rawPhoneBase = `98${randTail}`; // valid 10-digit Indian mobile starting with 98
  let owner: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  const createdCustomerIds: string[] = [];
  const createdAreaIds: string[] = [];

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    const makeActor = async (roleKey: "owner" | "cashier" | "kitchen" | "dispatch") => {
      const id = randomUUID();
      const email = `wp04-${roleKey}-${suffix}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP04 ${roleKey}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP04 ${roleKey}`,
        email,
        roleId: seeded.roleIds[roleKey],
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      } satisfies AuthenticatedUser;
    };

    owner = await makeActor("owner");
    cashier = await makeActor("cashier");
    kitchen = await makeActor("kitchen");
    dispatch = await makeActor("dispatch");
  });

  afterAll(async () => {
    const db = getDb();
    for (const cid of createdCustomerIds) {
      await db.delete(customerAddresses).where(eq(customerAddresses.customerId, cid));
      await db.delete(customers).where(eq(customers.id, cid));
    }
    for (const aid of createdAreaIds) {
      await db.delete(deliveryAreas).where(eq(deliveryAreas.id, aid));
    }
    await closeDatabase();
  });

  it("normalizes 98765 43210, +91 98765 43210, and 09876543210 to the same customer", async () => {
    const db = getDb();
    const spaced = `${rawPhoneBase.slice(0, 5)} ${rawPhoneBase.slice(5)}`;
    const plus91 = `+91 ${spaced}`;
    const zeroPrefixed = `0${rawPhoneBase}`;

    const created = await createCustomer(db, cashier, {
      name: `Asha ${suffix}`,
      phone: spaced,
    });
    createdCustomerIds.push(created.id);
    expect(created.phone).toBe(`+91${rawPhoneBase}`);

    const [byPlus91] = await lookupCustomers(db, cashier, { phone: plus91 });
    const [byZero] = await lookupCustomers(db, cashier, { phone: zeroPrefixed });

    expect(byPlus91?.id).toBe(created.id);
    expect(byZero?.id).toBe(created.id);

    await expect(
      createCustomer(db, cashier, { name: "Duplicate", phone: zeroPrefixed }),
    ).rejects.toMatchObject({ status: 409, code: "CUSTOMER_DUPLICATE_PHONE" });
  });

  it("blocks kitchen from phone/address on both masked and strict 403 paths", async () => {
    const db = getDb();
    const phoneDigits = `97${String(Math.floor(10000000 + Math.random() * 89999999))}`;
    const cust = await createCustomer(db, cashier, {
      name: `Priya ${suffix}`,
      phone: phoneDigits,
    });
    createdCustomerIds.push(cust.id);
    await addCustomerAddress(db, cashier, cust.id, {
      line1: "42 Park Avenue",
      line2: "Apt 4B",
      landmark: "Clock Tower",
      isDefault: true,
    });

    // Masked path
    const profile = await getCustomerProfile(db, kitchen, cust.id);
    expect(profile.customer.phone).toBe(`+91 XXXXXX${phoneDigits.slice(-4)}`);
    expect(profile.customer.phoneMasked).toBe(true);
    expect(profile.customer.addresses[0]?.line1).toBe("Address hidden");
    expect(profile.customer.addresses[0]?.line2).toBeNull();
    expect(profile.customer.addresses[0]?.landmark).toBeNull();

    // Strict 403 path
    await expect(getCustomerContactStrict(db, kitchen, cust.id)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    await expect(lookupCustomers(db, kitchen, { phone: phoneDigits })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    await expect(updateCustomer(db, kitchen, cust.id, { name: "Hacked" })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("allows dispatch to view phone and address only on delivery orders", async () => {
    const db = getDb();
    const phoneDigits = `96${String(Math.floor(10000000 + Math.random() * 89999999))}`;
    const cust = await createCustomer(db, cashier, {
      name: `Rohan ${suffix}`,
      phone: phoneDigits,
    });
    createdCustomerIds.push(cust.id);
    await addCustomerAddress(db, cashier, cust.id, {
      line1: "18 Residency Road",
      isDefault: true,
    });

    // Delivery context -> visible
    const deliveryProfile = await getCustomerProfile(db, dispatch, cust.id, {
      fulfilment: "DELIVERY",
    });
    expect(deliveryProfile.customer.phone).toBe(`+91${phoneDigits}`);
    expect(deliveryProfile.customer.addresses[0]?.line1).toBe("18 Residency Road");

    const deliveryStrict = await getCustomerContactStrict(db, dispatch, cust.id, {
      fulfilment: "DELIVERY",
    });
    expect(deliveryStrict.phoneE164).toBe(`+91${phoneDigits}`);

    // Pickup context -> masked / 403
    const pickupProfile = await getCustomerProfile(db, dispatch, cust.id, {
      fulfilment: "PICKUP",
    });
    expect(pickupProfile.customer.phone).toBe(`+91 XXXXXX${phoneDigits.slice(-4)}`);
    expect(pickupProfile.customer.addresses[0]?.line1).toBe("Address hidden");

    await expect(
      getCustomerContactStrict(db, dispatch, cust.id, { fulfilment: "PICKUP" }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // No order context (general directory) -> masked / 403
    const dirProfile = await getCustomerProfile(db, dispatch, cust.id);
    expect(dirProfile.customer.phoneMasked).toBe(true);
    await expect(getCustomerContactStrict(db, dispatch, cust.id)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("audits customer edits, restricts delivery areas to owner/manager, and runs retention dry-run", async () => {
    const db = getDb();
    const cust = await createCustomer(db, cashier, {
      name: `AuditBefore ${suffix}`,
      notes: "No peanuts",
    });
    createdCustomerIds.push(cust.id);

    await updateCustomer(db, cashier, cust.id, {
      name: `AuditAfter ${suffix}`,
      notes: "Extra napkins",
    });

    const [auditRow] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, cust.id), eq(auditLogs.action, "customer.updated")))
      .orderBy(desc(auditLogs.id))
      .limit(1);
    expect((auditRow?.beforeJson as { name?: string })?.name).toBe(`AuditBefore ${suffix}`);
    expect((auditRow?.afterJson as { name?: string })?.name).toBe(`AuditAfter ${suffix}`);

    // Delivery area RBAC
    await expect(
      createDeliveryArea(db, cashier, { name: "Blocked Area", deliveryFeePaise: 3000n }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    const area = await createDeliveryArea(db, owner, {
      name: `Zone ${suffix}`,
      deliveryFeePaise: 4500n,
    });
    createdAreaIds.push(area.id);
    expect(area.deliveryFeePaise).toBe("4500");

    // Retention dry-run: read-only, lists only inactive > customer_retention_months
    const staleDate = new Date("2023-01-01T00:00:00Z");
    const [staleCustomer] = await db
      .insert(customers)
      .values({
        businessId: DEFAULT_BUSINESS_ID,
        name: `Stale ${suffix}`,
        lastOrderAt: staleDate,
      })
      .returning();
    if (!staleCustomer) throw new Error("Failed to insert stale customer");
    createdCustomerIds.push(staleCustomer.id);

    const dryRun = await findRetentionCandidates(
      db,
      DEFAULT_BUSINESS_ID,
      new Date("2026-12-22T00:00:00Z"),
    );
    expect(dryRun.candidates.some((c) => c.customerId === staleCustomer.id)).toBe(true);
    expect(dryRun.candidates.some((c) => c.customerId === cust.id)).toBe(false);

    // Must not modify DB rows
    const [stillNotAnon] = await db
      .select({ isAnonymized: customers.isAnonymized })
      .from(customers)
      .where(eq(customers.id, staleCustomer.id));
    expect(stillNotAnon?.isAnonymized).toBe(false);
  });
});
