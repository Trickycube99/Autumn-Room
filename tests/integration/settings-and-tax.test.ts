import { config } from "dotenv";
import path from "path";
import { randomUUID } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLE_PERMISSIONS } from "@/lib/permissions";
import { calculateTax } from "@/lib/tax";
import { AuthError } from "@/server/auth/errors";
import type { AuthenticatedUser } from "@/server/auth/session";
import { closeDatabase, getDb } from "@/server/db";
import {
  auditLogs,
  businesses,
  businessSettings,
  taxCategories,
  taxRates,
  users,
} from "@/server/db/schema";
import { DEFAULT_BUSINESS_ID, seedIdentity } from "@/server/db/seed-identity";
import {
  addTaxRate,
  createTaxCategory,
  replaceOperatingHours,
  updateBusinessProfile,
  updateBusinessSettings,
} from "@/server/services/settings";

config({ path: path.resolve(process.cwd(), ".env.local") });
config();

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb("WP-02 DB integration: settings, hours, tax overlap, auditing", () => {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  let ownerActor: AuthenticatedUser;
  let managerActor: AuthenticatedUser;
  const createdTaxCategoryIds: string[] = [];
  const createdUserIds: string[] = [];
  let originalBusiness: typeof businesses.$inferSelect | undefined;
  let originalSettings: typeof businessSettings.$inferSelect | undefined;

  beforeAll(async () => {
    const db = getDb();
    const seeded = await seedIdentity(db);

    [originalBusiness] = await db
      .select()
      .from(businesses)
      .where(eq(businesses.id, DEFAULT_BUSINESS_ID));
    [originalSettings] = await db
      .select()
      .from(businessSettings)
      .where(eq(businessSettings.businessId, DEFAULT_BUSINESS_ID));

    const ownerId = randomUUID();
    const managerId = randomUUID();
    createdUserIds.push(ownerId, managerId);

    await db.insert(users).values([
      {
        id: ownerId,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: "WP02 Owner",
        email: `wp02-owner-${suffix.toLowerCase()}@autumnroom.local`,
        roleId: seeded.roleIds.owner,
      },
      {
        id: managerId,
        businessId: DEFAULT_BUSINESS_ID,
        fullName: "WP02 Manager",
        email: `wp02-manager-${suffix.toLowerCase()}@autumnroom.local`,
        roleId: seeded.roleIds.manager,
      },
    ]);

    ownerActor = {
      id: ownerId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: "WP02 Owner",
      email: `wp02-owner-${suffix.toLowerCase()}@autumnroom.local`,
      roleId: seeded.roleIds.owner,
      roleKey: "owner",
      roleName: "Owner",
      permissions: new Set(DEFAULT_ROLE_PERMISSIONS.owner),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };

    managerActor = {
      id: managerId,
      businessId: DEFAULT_BUSINESS_ID,
      fullName: "WP02 Manager",
      email: `wp02-manager-${suffix.toLowerCase()}@autumnroom.local`,
      roleId: seeded.roleIds.manager,
      roleKey: "manager",
      roleName: "Manager",
      permissions: new Set(DEFAULT_ROLE_PERMISSIONS.manager),
      isActive: true,
      onShift: true,
      lastSeenAt: null,
    };
  });

  afterAll(async () => {
    const db = getDb();
    for (const id of createdTaxCategoryIds) {
      await db.delete(taxRates).where(eq(taxRates.taxCategoryId, id));
      await db.delete(taxCategories).where(eq(taxCategories.id, id));
    }
    if (originalBusiness) {
      await db
        .update(businesses)
        .set({
          name: originalBusiness.name,
          invoicePrefix: originalBusiness.invoicePrefix,
          legalName: originalBusiness.legalName,
          gstin: originalBusiness.gstin,
          address: originalBusiness.address,
          phone: originalBusiness.phone,
          email: originalBusiness.email,
        })
        .where(eq(businesses.id, DEFAULT_BUSINESS_ID));
    }
    if (originalSettings) {
      await db
        .update(businessSettings)
        .set({
          defaultSource: originalSettings.defaultSource,
          kdsSoundEnabled: originalSettings.kdsSoundEnabled,
          maxDiscountPercent: originalSettings.maxDiscountPercent,
          customerNoticeText: originalSettings.customerNoticeText,
          managerRefundLimitPaise: originalSettings.managerRefundLimitPaise,
        })
        .where(eq(businessSettings.businessId, DEFAULT_BUSINESS_ID));
    }
    await closeDatabase();
  });

  it("rejects overlapping effective-dated tax rates and allows adjacent ranges", async () => {
    const db = getDb();
    const cat = await createTaxCategory(db, ownerActor, {
      code: `TEST_TAX_${suffix}`,
      name: "Test Food Tax",
    });
    createdTaxCategoryIds.push(cat.id);

    const r1 = await addTaxRate(db, ownerActor, {
      taxCategoryId: cat.id,
      component: "CGST",
      rateBps: 250,
      effectiveFrom: "2026-04-01",
      effectiveTo: "2026-10-01",
    });
    expect(r1.rateBps).toBe(250);

    // Overlapping rate must be rejected by Postgres EXCLUDE USING gist constraint
    await expect(
      addTaxRate(db, ownerActor, {
        taxCategoryId: cat.id,
        component: "CGST",
        rateBps: 600,
        effectiveFrom: "2026-07-01",
        effectiveTo: null,
      }),
    ).rejects.toMatchObject({ status: 409, code: "TAX_RATE_OVERLAP" });

    // Adjacent non-overlapping rate starting on exact previous effectiveTo succeeds
    const r2 = await addTaxRate(db, ownerActor, {
      taxCategoryId: cat.id,
      component: "CGST",
      rateBps: 600,
      effectiveFrom: "2026-10-01",
      effectiveTo: null,
    });
    expect(r2.rateBps).toBe(600);

    // Past snapshot stays at 2.5%, new date calculates at 6%
    const categorySnapshot = { code: cat.code, rates: [r1, r2] };
    expect(calculateTax(10000n, categorySnapshot, "2026-06-01").totalTaxPaise).toBe(250n);
    expect(calculateTax(10000n, categorySnapshot, "2026-11-01").totalTaxPaise).toBe(600n);
  });

  it("blocks manager from changing tax config and invoice prefix, allows owner with audit", async () => {
    const db = getDb();

    await expect(
      createTaxCategory(db, managerActor, { code: `MGR_TAX_${suffix}`, name: "Blocked" }),
    ).rejects.toThrow(AuthError);

    await expect(
      updateBusinessProfile(db, managerActor, {
        name: "Autumn Room",
        invoicePrefix: "ZZ",
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    await expect(
      updateBusinessSettings(db, managerActor, { managerRefundLimitPaise: 90000n }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    const newPrefix = `AR${suffix.slice(0, 2)}`;
    await updateBusinessProfile(db, ownerActor, {
      name: "Autumn Room",
      invoicePrefix: newPrefix,
    });

    const [auditRow] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorUserId, ownerActor.id),
          eq(auditLogs.action, "settings.invoice_identity_updated"),
        ),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);

    expect(auditRow).toBeDefined();
    expect((auditRow?.afterJson as { invoicePrefix?: string })?.invoicePrefix).toBe(newPrefix);
  });

  it("allows manager to edit operational settings and rejects closes-before-opens hours", async () => {
    const db = getDb();

    await updateBusinessSettings(db, managerActor, { maxDiscountPercent: "12.50" });

    const [auditRow] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorUserId, managerActor.id),
          eq(auditLogs.action, "settings.business_settings_updated"),
        ),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);

    expect(auditRow).toBeDefined();
    expect((auditRow?.afterJson as { maxDiscountPercent?: string })?.maxDiscountPercent).toBe(
      "12.50",
    );

    await expect(
      replaceOperatingHours(db, managerActor, [
        { weekday: 1, opensAt: "22:00", closesAt: "09:00" },
      ]),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_OPERATING_HOURS" });
  });
});
