import {
  bigint,
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const inet = customType<{ data: string }>({
  dataType() {
    return "inet";
  },
});

export const businesses = pgTable("businesses", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  legalName: text("legal_name"),
  gstin: text("gstin"),
  address: text("address"),
  phone: text("phone"),
  email: text("email"),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  currency: text("currency").notNull().default("INR"),
  invoicePrefix: text("invoice_prefix").notNull().default("AR"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const roles = pgTable(
  "roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
  },
  (table) => [unique("roles_business_id_key_unique").on(table.businessId, table.key)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    fullName: text("full_name").notNull(),
    email: text("email").unique("users_email_unique"),
    phone: text("phone"),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    isActive: boolean("is_active").notNull().default(true),
    onShift: boolean("on_shift").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("users_email_lower_unique")
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL`),
  ],
);

export const permissions = pgTable("permissions", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique("permissions_key_unique"),
  description: text("description").notNull(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ name: "role_permissions_pkey", columns: [table.roleId, table.permissionId] }),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    beforeJson: jsonb("before_json"),
    afterJson: jsonb("after_json"),
    reason: text("reason"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_logs_entity_idx").on(table.entityType, table.entityId),
    index("audit_logs_actor_idx").on(table.actorUserId, table.createdAt),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    key: text("key").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    route: text("route").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "idempotency_keys_pkey",
      columns: [table.key, table.userId, table.route],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Section 2 & 3 (minimal FK target): Settings, tax, invoicing, categories
// ---------------------------------------------------------------------------

/**
 * Minimal categories table from 04-data-model.md §3 so order_targets.category_id
 * enforces a real foreign key. Menu/category CRUD screens belong to WP-03.
 */
export const categories = pgTable("categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  businessId: uuid("business_id")
    .notNull()
    .references(() => businesses.id),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const businessSettings = pgTable(
  "business_settings",
  {
    businessId: uuid("business_id")
      .primaryKey()
      .references(() => businesses.id),
    defaultSource: text("default_source").notNull().default("WALK_IN"),
    kdsSoundEnabled: boolean("kds_sound_enabled").notNull().default(false),
    stockDeductionPoint: text("stock_deduction_point").notNull().default("ACCEPTED"),
    negativeStockPolicy: text("negative_stock_policy").notNull().default("WARN_OVERRIDE"),
    managerRefundLimitPaise: bigint("manager_refund_limit_paise", { mode: "bigint" })
      .notNull()
      .default(sql`50000`),
    maxDiscountPercent: numeric("max_discount_percent", { precision: 5, scale: 2 })
      .notNull()
      .default("10.00"),
    customerNoticeText: text("customer_notice_text"),
    customerRetentionMonths: integer("customer_retention_months").notNull().default(24),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "business_settings_stock_deduction_point_check",
      sql`${table.stockDeductionPoint} IN ('ACCEPTED','PREPARING')`,
    ),
    check(
      "business_settings_negative_stock_policy_check",
      sql`${table.negativeStockPolicy} IN ('WARN_OVERRIDE','BLOCK')`,
    ),
    check(
      "business_settings_manager_refund_limit_check",
      sql`${table.managerRefundLimitPaise} >= 0`,
    ),
    check(
      "business_settings_max_discount_percent_check",
      sql`${table.maxDiscountPercent} >= 0 AND ${table.maxDiscountPercent} <= 100`,
    ),
    check(
      "business_settings_customer_retention_months_check",
      sql`${table.customerRetentionMonths} > 0`,
    ),
  ],
);

export const operatingHours = pgTable(
  "operating_hours",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    weekday: smallint("weekday").notNull(),
    opensAt: time("opens_at").notNull(),
    closesAt: time("closes_at").notNull(),
  },
  (table) => [
    unique("operating_hours_business_weekday_opens_unique").on(
      table.businessId,
      table.weekday,
      table.opensAt,
    ),
    check("operating_hours_weekday_check", sql`${table.weekday} BETWEEN 0 AND 6`),
    check("operating_hours_closes_after_opens_check", sql`${table.closesAt} > ${table.opensAt}`),
  ],
);

export const orderTargets = pgTable(
  "order_targets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    categoryId: uuid("category_id").references(() => categories.id),
    targetMinutes: integer("target_minutes").notNull(),
  },
  (table) => [
    unique("order_targets_business_category_unique").on(table.businessId, table.categoryId),
    uniqueIndex("order_targets_business_default_unique")
      .on(table.businessId)
      .where(sql`${table.categoryId} IS NULL`),
    check("order_targets_target_minutes_check", sql`${table.targetMinutes} > 0`),
  ],
);

export const taxCategories = pgTable(
  "tax_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
  },
  (table) => [unique("tax_categories_business_code_unique").on(table.businessId, table.code)],
);

export const taxRates = pgTable(
  "tax_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taxCategoryId: uuid("tax_category_id")
      .notNull()
      .references(() => taxCategories.id),
    component: text("component").notNull(),
    rateBps: integer("rate_bps").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
  },
  (table) => [
    check("tax_rates_rate_bps_check", sql`${table.rateBps} >= 0`),
    check(
      "tax_rates_effective_range_check",
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} > ${table.effectiveFrom}`,
    ),
  ],
);

export const invoiceSequences = pgTable(
  "invoice_sequences",
  {
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    financialYear: text("financial_year").notNull(),
    lastNumber: bigint("last_number", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    primaryKey({
      name: "invoice_sequences_pkey",
      columns: [table.businessId, table.financialYear],
    }),
  ],
);

export type Business = typeof businesses.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type User = typeof users.$inferSelect;
export type Permission = typeof permissions.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type BusinessSettings = typeof businessSettings.$inferSelect;
export type OperatingHoursRow = typeof operatingHours.$inferSelect;
export type OrderTarget = typeof orderTargets.$inferSelect;
export type TaxCategory = typeof taxCategories.$inferSelect;
export type TaxRate = typeof taxRates.$inferSelect;
export type InvoiceSequence = typeof invoiceSequences.$inferSelect;
