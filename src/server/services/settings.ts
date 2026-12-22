import { and, asc, eq, isNull } from "drizzle-orm";
import { AppError } from "@/server/auth/errors";
import { assertCanManageSetting, assertCanViewSettings } from "@/server/auth/policies";
import type { AuthenticatedUser } from "@/server/auth/session";
import type { Database } from "@/server/db";
import {
  businesses,
  businessSettings,
  categories,
  operatingHours,
  orderTargets,
  taxCategories,
  taxRates,
} from "@/server/db/schema";
import { writeAudit } from "./audit";

export interface SerializedSettingsSnapshot {
  business: {
    id: string;
    name: string;
    legalName: string | null;
    gstin: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    timezone: string;
    currency: string;
    invoicePrefix: string;
  };
  settings: {
    defaultSource: string;
    kdsSoundEnabled: boolean;
    stockDeductionPoint: string;
    negativeStockPolicy: string;
    managerRefundLimitPaise: string;
    maxDiscountPercent: string;
    customerNoticeText: string | null;
    customerRetentionMonths: number;
  };
  operatingHours: Array<{
    id: string;
    weekday: number;
    opensAt: string;
    closesAt: string;
  }>;
  categories: Array<{
    id: string;
    name: string;
  }>;
  orderTargets: Array<{
    id: string;
    categoryId: string | null;
    targetMinutes: number;
  }>;
  taxCategories: Array<{
    id: string;
    code: string;
    name: string;
    rates: Array<{
      id: string;
      component: string;
      rateBps: number;
      effectiveFrom: string;
      effectiveTo: string | null;
    }>;
  }>;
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

function getPgConstraintName(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const direct = (err as { constraint_name?: unknown; constraint?: unknown }).constraint_name;
  if (typeof direct === "string") return direct;
  const alt = (err as { constraint?: unknown }).constraint;
  if (typeof alt === "string") return alt;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    return getPgConstraintName(cause);
  }
  return undefined;
}

function toMinutes(timeValue: string): number {
  const parts = timeValue.split(":");
  const h = Number(parts[0] ?? 0);
  const m = Number(parts[1] ?? 0);
  return h * 60 + m;
}

export async function getSettingsSnapshot(
  db: Database,
  actor: AuthenticatedUser,
): Promise<SerializedSettingsSnapshot> {
  assertCanViewSettings(actor);

  const [business] = await db
    .select()
    .from(businesses)
    .where(eq(businesses.id, actor.businessId))
    .limit(1);

  if (!business) {
    throw new AppError(404, "BUSINESS_NOT_FOUND", "Business record not found.");
  }

  let [settings] = await db
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, actor.businessId))
    .limit(1);

  if (!settings) {
    const [created] = await db
      .insert(businessSettings)
      .values({ businessId: actor.businessId })
      .onConflictDoNothing()
      .returning();
    if (created) {
      settings = created;
    } else {
      const [refetched] = await db
        .select()
        .from(businessSettings)
        .where(eq(businessSettings.businessId, actor.businessId))
        .limit(1);
      settings = refetched;
    }
  }

  if (!settings) {
    throw new AppError(500, "SETTINGS_UNAVAILABLE", "Could not initialize business settings.");
  }

  const hoursRows = await db
    .select()
    .from(operatingHours)
    .where(eq(operatingHours.businessId, actor.businessId))
    .orderBy(asc(operatingHours.weekday), asc(operatingHours.opensAt));

  const categoryRows = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.businessId, actor.businessId), eq(categories.isActive, true)))
    .orderBy(asc(categories.sortOrder), asc(categories.name));

  const targetRows = await db
    .select()
    .from(orderTargets)
    .where(eq(orderTargets.businessId, actor.businessId));

  const taxCategoryRows = await db
    .select()
    .from(taxCategories)
    .where(eq(taxCategories.businessId, actor.businessId))
    .orderBy(asc(taxCategories.code));

  const rateRows = await db
    .select({
      id: taxRates.id,
      taxCategoryId: taxRates.taxCategoryId,
      component: taxRates.component,
      rateBps: taxRates.rateBps,
      effectiveFrom: taxRates.effectiveFrom,
      effectiveTo: taxRates.effectiveTo,
    })
    .from(taxRates)
    .innerJoin(taxCategories, eq(taxCategories.id, taxRates.taxCategoryId))
    .where(eq(taxCategories.businessId, actor.businessId))
    .orderBy(asc(taxRates.component), asc(taxRates.effectiveFrom));

  const ratesByCat = new Map<string, typeof rateRows>();
  for (const rate of rateRows) {
    const existing = ratesByCat.get(rate.taxCategoryId) ?? [];
    existing.push(rate);
    ratesByCat.set(rate.taxCategoryId, existing);
  }

  return {
    business: {
      id: business.id,
      name: business.name,
      legalName: business.legalName,
      gstin: business.gstin,
      address: business.address,
      phone: business.phone,
      email: business.email,
      timezone: business.timezone,
      currency: business.currency,
      invoicePrefix: business.invoicePrefix,
    },
    settings: {
      defaultSource: settings.defaultSource,
      kdsSoundEnabled: settings.kdsSoundEnabled,
      stockDeductionPoint: settings.stockDeductionPoint,
      negativeStockPolicy: settings.negativeStockPolicy,
      managerRefundLimitPaise: settings.managerRefundLimitPaise.toString(),
      maxDiscountPercent: settings.maxDiscountPercent,
      customerNoticeText: settings.customerNoticeText,
      customerRetentionMonths: settings.customerRetentionMonths,
    },
    operatingHours: hoursRows.map((h) => ({
      id: h.id,
      weekday: h.weekday,
      opensAt: h.opensAt.slice(0, 5),
      closesAt: h.closesAt.slice(0, 5),
    })),
    categories: categoryRows,
    orderTargets: targetRows.map((t) => ({
      id: t.id,
      categoryId: t.categoryId,
      targetMinutes: t.targetMinutes,
    })),
    taxCategories: taxCategoryRows.map((cat) => ({
      id: cat.id,
      code: cat.code,
      name: cat.name,
      rates: (ratesByCat.get(cat.id) ?? []).map((r) => ({
        id: r.id,
        component: r.component,
        rateBps: r.rateBps,
        effectiveFrom: r.effectiveFrom,
        effectiveTo: r.effectiveTo,
      })),
    })),
  };
}

export interface UpdateBusinessProfileInput {
  name: string;
  legalName?: string | null;
  gstin?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  invoicePrefix: string;
}

export async function updateBusinessProfile(
  db: Database,
  actor: AuthenticatedUser,
  input: UpdateBusinessProfileInput,
) {
  assertCanManageSetting(actor, "business_profile");

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(businesses)
      .where(eq(businesses.id, actor.businessId))
      .limit(1);

    if (!before) {
      throw new AppError(404, "BUSINESS_NOT_FOUND", "Business record not found.");
    }

    if (input.invoicePrefix !== before.invoicePrefix) {
      assertCanManageSetting(actor, "invoice_identity");
    }

    const [updated] = await tx
      .update(businesses)
      .set({
        name: input.name,
        legalName: input.legalName ?? null,
        gstin: input.gstin ?? null,
        address: input.address ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        invoicePrefix: input.invoicePrefix,
        updatedAt: new Date(),
      })
      .where(eq(businesses.id, actor.businessId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action:
        input.invoicePrefix !== before.invoicePrefix
          ? "settings.invoice_identity_updated"
          : "settings.business_profile_updated",
      entityType: "business",
      entityId: actor.businessId,
      before: {
        name: before.name,
        legalName: before.legalName,
        gstin: before.gstin,
        address: before.address,
        phone: before.phone,
        email: before.email,
        invoicePrefix: before.invoicePrefix,
      },
      after: {
        name: updated?.name,
        legalName: updated?.legalName,
        gstin: updated?.gstin,
        address: updated?.address,
        phone: updated?.phone,
        email: updated?.email,
        invoicePrefix: updated?.invoicePrefix,
      },
    });

    return updated;
  });
}

export interface UpdateOperationalSettingsInput {
  defaultSource?: string;
  kdsSoundEnabled?: boolean;
  maxDiscountPercent?: string;
  customerNoticeText?: string | null;
  managerRefundLimitPaise?: bigint;
  customerRetentionMonths?: number;
}

export async function updateBusinessSettings(
  db: Database,
  actor: AuthenticatedUser,
  input: UpdateOperationalSettingsInput,
) {
  if (input.managerRefundLimitPaise !== undefined) {
    assertCanManageSetting(actor, "refund_limit_edit");
  }
  if (input.customerRetentionMonths !== undefined) {
    assertCanManageSetting(actor, "security");
  }
  if (
    input.defaultSource !== undefined ||
    input.kdsSoundEnabled !== undefined ||
    input.customerNoticeText !== undefined
  ) {
    assertCanManageSetting(actor, "operational");
  }
  if (input.maxDiscountPercent !== undefined) {
    assertCanManageSetting(actor, "discount_max");
  }

  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(businessSettings)
      .where(eq(businessSettings.businessId, actor.businessId))
      .limit(1);

    if (!before) {
      throw new AppError(404, "SETTINGS_NOT_FOUND", "Business settings not found.");
    }

    const patch: Partial<typeof businessSettings.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.defaultSource !== undefined) patch.defaultSource = input.defaultSource;
    if (input.kdsSoundEnabled !== undefined) patch.kdsSoundEnabled = input.kdsSoundEnabled;
    if (input.maxDiscountPercent !== undefined) {
      patch.maxDiscountPercent = input.maxDiscountPercent;
    }
    if (input.customerNoticeText !== undefined) {
      patch.customerNoticeText = input.customerNoticeText;
    }
    if (input.managerRefundLimitPaise !== undefined) {
      patch.managerRefundLimitPaise = input.managerRefundLimitPaise;
    }
    if (input.customerRetentionMonths !== undefined) {
      patch.customerRetentionMonths = input.customerRetentionMonths;
    }

    const [updated] = await tx
      .update(businessSettings)
      .set(patch)
      .where(eq(businessSettings.businessId, actor.businessId))
      .returning();

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "settings.business_settings_updated",
      entityType: "business_settings",
      entityId: actor.businessId,
      before: {
        defaultSource: before.defaultSource,
        kdsSoundEnabled: before.kdsSoundEnabled,
        maxDiscountPercent: before.maxDiscountPercent,
        customerNoticeText: before.customerNoticeText,
        managerRefundLimitPaise: before.managerRefundLimitPaise.toString(),
        customerRetentionMonths: before.customerRetentionMonths,
      },
      after: {
        defaultSource: updated?.defaultSource,
        kdsSoundEnabled: updated?.kdsSoundEnabled,
        maxDiscountPercent: updated?.maxDiscountPercent,
        customerNoticeText: updated?.customerNoticeText,
        managerRefundLimitPaise: updated?.managerRefundLimitPaise.toString(),
        customerRetentionMonths: updated?.customerRetentionMonths,
      },
    });

    return updated;
  });
}

export interface OperatingHourInput {
  weekday: number;
  opensAt: string;
  closesAt: string;
}

export async function replaceOperatingHours(
  db: Database,
  actor: AuthenticatedUser,
  hours: OperatingHourInput[],
) {
  assertCanManageSetting(actor, "operating_hours");

  for (const row of hours) {
    if (toMinutes(row.closesAt) <= toMinutes(row.opensAt)) {
      throw new AppError(
        400,
        "INVALID_OPERATING_HOURS",
        "Closing time must be later than opening time.",
      );
    }
  }

  return db.transaction(async (tx) => {
    const before = await tx
      .select()
      .from(operatingHours)
      .where(eq(operatingHours.businessId, actor.businessId))
      .orderBy(asc(operatingHours.weekday), asc(operatingHours.opensAt));

    await tx.delete(operatingHours).where(eq(operatingHours.businessId, actor.businessId));

    const inserted =
      hours.length > 0
        ? await tx
            .insert(operatingHours)
            .values(
              hours.map((h) => ({
                businessId: actor.businessId,
                weekday: h.weekday,
                opensAt: h.opensAt,
                closesAt: h.closesAt,
              })),
            )
            .returning()
        : [];

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "settings.operating_hours_updated",
      entityType: "operating_hours",
      entityId: actor.businessId,
      before: before.map((h) => ({
        weekday: h.weekday,
        opensAt: h.opensAt.slice(0, 5),
        closesAt: h.closesAt.slice(0, 5),
      })),
      after: inserted.map((h) => ({
        weekday: h.weekday,
        opensAt: h.opensAt.slice(0, 5),
        closesAt: h.closesAt.slice(0, 5),
      })),
    });

    return inserted;
  });
}

export interface UpsertOrderTargetInput {
  categoryId: string | null;
  targetMinutes: number;
}

export async function upsertOrderTarget(
  db: Database,
  actor: AuthenticatedUser,
  input: UpsertOrderTargetInput,
) {
  assertCanManageSetting(actor, "order_targets");

  if (!Number.isInteger(input.targetMinutes) || input.targetMinutes <= 0) {
    throw new AppError(400, "INVALID_TARGET_MINUTES", "Target minutes must be a positive integer.");
  }

  return db.transaction(async (tx) => {
    const condition =
      input.categoryId === null
        ? and(eq(orderTargets.businessId, actor.businessId), isNull(orderTargets.categoryId))
        : and(
            eq(orderTargets.businessId, actor.businessId),
            eq(orderTargets.categoryId, input.categoryId),
          );

    const [before] = await tx.select().from(orderTargets).where(condition).limit(1);

    let updated;
    if (before) {
      [updated] = await tx
        .update(orderTargets)
        .set({ targetMinutes: input.targetMinutes })
        .where(eq(orderTargets.id, before.id))
        .returning();
    } else {
      [updated] = await tx
        .insert(orderTargets)
        .values({
          businessId: actor.businessId,
          categoryId: input.categoryId,
          targetMinutes: input.targetMinutes,
        })
        .returning();
    }

    await writeAudit(tx, {
      businessId: actor.businessId,
      actorUserId: actor.id,
      action: "settings.order_target_updated",
      entityType: "order_target",
      entityId: updated?.id ?? actor.businessId,
      before: before
        ? { categoryId: before.categoryId, targetMinutes: before.targetMinutes }
        : null,
      after: updated
        ? { categoryId: updated.categoryId, targetMinutes: updated.targetMinutes }
        : null,
    });

    return updated;
  });
}

export async function createTaxCategory(
  db: Database,
  actor: AuthenticatedUser,
  input: { code: string; name: string },
) {
  assertCanManageSetting(actor, "tax_config");

  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(taxCategories)
        .values({
          businessId: actor.businessId,
          code,
          name,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "TAX_CATEGORY_CREATE_FAILED", "Could not create tax category.");
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "tax.category_created",
        entityType: "tax_category",
        entityId: created.id,
        before: null,
        after: { code: created.code, name: created.name },
      });

      return created;
    });
  } catch (err) {
    if (getPgErrorCode(err) === "23505") {
      throw new AppError(
        409,
        "TAX_CATEGORY_DUPLICATE",
        `A tax category with code "${code}" already exists.`,
      );
    }
    throw err;
  }
}

export interface AddTaxRateInput {
  taxCategoryId: string;
  component: string;
  rateBps: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export async function addTaxRate(
  db: Database,
  actor: AuthenticatedUser,
  input: AddTaxRateInput,
) {
  assertCanManageSetting(actor, "tax_config");

  const component = input.component.trim().toUpperCase();
  const effectiveTo = input.effectiveTo?.trim() || null;

  if (effectiveTo && effectiveTo <= input.effectiveFrom) {
    throw new AppError(
      400,
      "INVALID_DATE_RANGE",
      "Effective end date must be after the effective start date.",
    );
  }

  try {
    return await db.transaction(async (tx) => {
      const [category] = await tx
        .select()
        .from(taxCategories)
        .where(
          and(
            eq(taxCategories.id, input.taxCategoryId),
            eq(taxCategories.businessId, actor.businessId),
          ),
        )
        .limit(1);

      if (!category) {
        throw new AppError(404, "TAX_CATEGORY_NOT_FOUND", "Tax category not found.");
      }

      const [created] = await tx
        .insert(taxRates)
        .values({
          taxCategoryId: category.id,
          component,
          rateBps: input.rateBps,
          effectiveFrom: input.effectiveFrom,
          effectiveTo,
        })
        .returning();

      if (!created) {
        throw new AppError(500, "TAX_RATE_CREATE_FAILED", "Could not create tax rate.");
      }

      await writeAudit(tx, {
        businessId: actor.businessId,
        actorUserId: actor.id,
        action: "tax.rate_added",
        entityType: "tax_rate",
        entityId: created.id,
        before: null,
        after: {
          taxCategoryId: created.taxCategoryId,
          taxCategoryCode: category.code,
          component: created.component,
          rateBps: created.rateBps,
          effectiveFrom: created.effectiveFrom,
          effectiveTo: created.effectiveTo,
        },
      });

      return created;
    });
  } catch (err) {
    const code = getPgErrorCode(err);
    const constraint = getPgConstraintName(err);
    if (code === "23P01" || constraint === "tax_rates_no_overlap") {
      throw new AppError(
        409,
        "TAX_RATE_OVERLAP",
        `Tax rate overlaps an existing ${component} rate for this category. Use non-overlapping effective dates.`,
      );
    }
    throw err;
  }
}
