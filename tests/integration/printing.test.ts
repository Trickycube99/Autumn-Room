import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import { taxRates, users } from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import { recordPayment } from "@/server/services/billing";
import { createCategory, createProduct } from "@/server/services/menu";
import { createOrder } from "@/server/services/orders";
import { getKitchenTicketPrintData, getReceiptPrintData } from "@/server/services/printing";
import { addTaxRate, createTaxCategory } from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

describe("WP-11 receipt & kitchen ticket print services", () => {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const createdUserIds: string[] = [];
  let owner: AuthenticatedUser;
  let cashier: AuthenticatedUser;
  let kitchen: AuthenticatedUser;
  let dispatch: AuthenticatedUser;
  let financialWithoutContact: AuthenticatedUser;
  let productId = "";
  let rateId = "";

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    async function makeActor(
      label: string,
      roleKey: "owner" | "cashier" | "kitchen" | "dispatch",
    ): Promise<AuthenticatedUser> {
      const id = randomUUID();
      createdUserIds.push(id);
      const email = `wp11-${label}-${tag.toLowerCase()}@autumnroom.local`;
      await db.insert(users).values({
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP11 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
      });
      return {
        id,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: `WP11 ${label} ${tag}`,
        email,
        roleId: seeded.roleIds[roleKey],
        roleKey,
        roleName: roleKey,
        permissions: new Set(DEFAULT_ROLE_PERMISSIONS[roleKey]),
        isActive: true,
        onShift: true,
        lastSeenAt: null,
      };
    }

    owner = await makeActor("owner", "owner");
    cashier = await makeActor("cashier", "cashier");
    kitchen = await makeActor("kitchen", "kitchen");
    dispatch = await makeActor("dispatch", "dispatch");
    // Synthetic actor with order.view_financial but WITHOUT customer.view_contact
    financialWithoutContact = {
      ...cashier,
      permissions: new Set(["order.view_financial"]),
    };

    const taxCat = await createTaxCategory(db, owner, {
      code: `WP11_TAX_${tag}`,
      name: `WP11 Tax ${tag}`,
    });
    const r = await addTaxRate(db, owner, {
      taxCategoryId: taxCat.id,
      component: "CGST",
      rateBps: 500,
      effectiveFrom: "2020-01-01",
      effectiveTo: null,
    });
    rateId = r.id;

    const cat = await createCategory(db, owner, { name: `WP11 Cat ${tag}` });
    const prod = await createProduct(db, owner, {
      name: `WP11 Sandwich ${tag}`,
      sku: `WP11-SW-${tag}`,
      categoryId: cat.id,
      basePricePaise: 20000n, // ₹200 + 5% = ₹210.00 (1000 paise tax)
      taxCategoryId: taxCat.id,
      station: "GRILL",
      isAvailable: true,
    });
    productId = prod.id;
  });

  afterAll(async () => {
    const db = getDb();
    for (const id of createdUserIds) {
      await db
        .update(users)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(eq(users.id, id));
    }
    await closeDatabase();
  });

  it("prints UNPAID with no invoice number, matches stored tax after live rate change, and prints WP-10 invoice when PAID", async () => {
    const db = getDb();

    // Unpaid order
    const { body: unpaid } = await createOrder(
      db,
      {
        channel: "PHONE",
        fulfilment: "DELIVERY",
        customerName: `Print Unpaid ${tag}`,
        customerPhone: "9876543210",
        deliveryAddress: "42 Print Street",
        items: [{ productId, quantity: 1, notes: "No onions" }],
      },
      cashier,
      `wp11-unpaid-${tag}`,
    );

    // Change live tax rate AFTER order creation — receipt must STILL show stored tax (1000 paise)
    await db.update(taxRates).set({ rateBps: 1800 }).where(eq(taxRates.id, rateId));
    try {
      const unpaidReceipt = await getReceiptPrintData(db, cashier, unpaid.id);
      expect(unpaidReceipt.paymentState).toBe("UNPAID");
      expect(unpaidReceipt.invoiceNumber).toBeNull();
      expect(unpaidReceipt.taxPaise).toBe("1000");
      const sumBreakdown = unpaidReceipt.taxBreakdown.reduce(
        (acc, t) => acc + BigInt(t.taxPaise),
        0n,
      );
      expect(sumBreakdown).toBe(1000n);
      expect(unpaidReceipt.customerPhone).toBe("+919876543210");

      // Actor WITHOUT customer.view_contact does NOT see customerPhone on receipt
      const maskedReceipt = await getReceiptPrintData(db, financialWithoutContact, unpaid.id);
      expect(maskedReceipt.customerPhone).toBeNull();
    } finally {
      await db.update(taxRates).set({ rateBps: 500 }).where(eq(taxRates.id, rateId));
    }

    // Paid order with auto-issued WP-10 invoice
    const { body: paid } = await createOrder(
      db,
      {
        channel: "WALK_IN",
        fulfilment: "PICKUP",
        customerName: `Print Paid ${tag}`,
        customerPhone: "9811199988",
        items: [{ productId, quantity: 1 }],
      },
      cashier,
      `wp11-paid-${tag}`,
    );
    const payRes = await recordPayment(
      db,
      cashier,
      { orderId: paid.id, method: "UPI", amountPaise: 21000n },
      `wp11-pay-${tag}`,
    );
    const paidReceipt = await getReceiptPrintData(db, cashier, paid.id);
    expect(paidReceipt.paymentState).toBe("PAID");
    expect(paidReceipt.taxSource).toBe("INVOICE_SNAPSHOT");
    expect(paidReceipt.invoiceNumber).toBe(payRes.body.invoice?.invoiceNumber);
    expect(paidReceipt.payments[0]?.method).toBe("UPI");

    // Kitchen ticket contains ZERO prices, totals, paymentState, phone, or address
    const kt = await getKitchenTicketPrintData(db, kitchen, unpaid.id);
    expect(kt.orderNumber).toBe(unpaid.orderNumber);
    expect("totalPaise" in kt).toBe(false);
    expect("paymentState" in kt).toBe(false);
    expect("customerPhone" in kt).toBe(false);
    expect("deliveryAddress" in kt).toBe(false);
    expect("unitPricePaise" in kt.items[0]!).toBe(false);

    // RBAC 403 checks
    await expect(getReceiptPrintData(db, kitchen, paid.id)).rejects.toMatchObject({ status: 403 });
    await expect(getReceiptPrintData(db, dispatch, paid.id)).rejects.toMatchObject({ status: 403 });
    await expect(getKitchenTicketPrintData(db, cashier, paid.id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(getKitchenTicketPrintData(db, dispatch, paid.id)).rejects.toMatchObject({
      status: 403,
    });
  });
});
