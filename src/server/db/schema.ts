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
  pgEnum,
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

/**
 * Shared Postgres rate-limit store replacing the WP-01 in-memory limiter (DEC-04 / WP-19).
 * Keyed by `(bucket, window_start)` for safe atomic increments across processes.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    bucket: text("bucket").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    hits: integer("hits").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: "rate_limits_pkey", columns: [table.bucket, table.windowStart] }),
    index("rate_limits_expires_idx").on(table.expiresAt),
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
    cashPaidOutLimitPaise: bigint("cash_paid_out_limit_paise", { mode: "bigint" })
      .notNull()
      .default(sql`50000`),
    maxDiscountPercent: numeric("max_discount_percent", { precision: 5, scale: 2 })
      .notNull()
      .default("10.00"),
    /**
     * Nullable DB override for the WP-08 AGGREGATOR_API_ENABLED feature flag.
     * When NULL, falls back to `isAggregatorApiEnabled(process.env)` (default false).
     */
    aggregatorApiEnabled: boolean("aggregator_api_enabled"),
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
    check("business_settings_cash_paid_out_limit_check", sql`${table.cashPaidOutLimitPaise} >= 0`),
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

/**
 * Per-till printer settings (WP-17). Replaces WP-11 temporary query param / localStorage width.
 */
export const tillPrinterSettings = pgTable(
  "till_printer_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    tillName: text("till_name").notNull().default("Main"),
    paperWidth: text("paper_width").notNull().default("80mm"),
    printerLabel: text("printer_label"),
    kitchenTicketEnabled: boolean("kitchen_ticket_enabled").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("till_printer_settings_business_till_unique").on(table.businessId, table.tillName),
    check("till_printer_settings_paper_width_check", sql`${table.paperWidth} IN ('58mm','80mm')`),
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

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    invoiceNumber: text("invoice_number").notNull(),
    financialYear: text("financial_year").notNull(),
    sequenceNo: bigint("sequence_no", { mode: "bigint" }).notNull(),
    status: text("status").notNull().default("ISSUED"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    snapshotJson: jsonb("snapshot_json").notNull(),
  },
  (table) => [
    unique("invoices_invoice_number_unique").on(table.invoiceNumber),
    unique("invoices_business_fy_seq_unique").on(
      table.businessId,
      table.financialYear,
      table.sequenceNo,
    ),
    check("invoices_status_check", sql`${table.status} IN ('ISSUED','VOID')`),
    index("invoices_order_idx").on(table.orderId),
  ],
);

// ---------------------------------------------------------------------------
// Section 3 (WP-03): Products, variants, modifier groups, modifiers
// ---------------------------------------------------------------------------

export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    basePricePaise: bigint("base_price_paise", { mode: "bigint" }).notNull(),
    taxCategoryId: uuid("tax_category_id")
      .notNull()
      .references(() => taxCategories.id),
    hsnCode: text("hsn_code"),
    isAvailable: boolean("is_available").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    imageUrl: text("image_url"),
    station: text("station"),
    requiresItemCompletion: boolean("requires_item_completion").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("products_business_sku_unique").on(table.businessId, table.sku),
    check("products_base_price_paise_check", sql`${table.basePricePaise} >= 0`),
    index("products_category_idx").on(table.businessId, table.categoryId),
  ],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    name: text("name").notNull(),
    priceDeltaPaise: bigint("price_delta_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [index("product_variants_product_idx").on(table.productId)],
);

export const modifierGroups = pgTable(
  "modifier_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    name: text("name").notNull(),
    minSelect: integer("min_select").notNull().default(0),
    maxSelect: integer("max_select").notNull().default(1),
  },
  (table) => [
    check("modifier_groups_min_select_check", sql`${table.minSelect} >= 0`),
    check("modifier_groups_max_ge_min_check", sql`${table.maxSelect} >= ${table.minSelect}`),
  ],
);

export const modifiers = pgTable(
  "modifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    modifierGroupId: uuid("modifier_group_id")
      .notNull()
      .references(() => modifierGroups.id),
    /** Groups versioned rows of the same logical modifier across price changes (DEC-08 / MEN-03). */
    logicalId: uuid("logical_id").defaultRandom().notNull(),
    version: integer("version").notNull().default(1),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    priceDeltaPaise: bigint("price_delta_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    /** FK to `ingredients.id` attached in WP-12 (DEC-07). */
    ingredientId: uuid("ingredient_id").references(() => ingredients.id),
    qtyDelta: numeric("qty_delta", { precision: 12, scale: 3 }),
    effectiveFrom: date("effective_from", { mode: "string" })
      .notNull()
      .default(sql`CURRENT_DATE`),
    effectiveTo: date("effective_to", { mode: "string" }),
    isActive: boolean("is_active").notNull().default(true),
  },
  (table) => [
    check("modifiers_kind_check", sql`${table.kind} IN ('ADD_ON','REMOVE','PREP_NOTE')`),
    check("modifiers_version_check", sql`${table.version} >= 1`),
    check(
      "modifiers_effective_range_check",
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} > ${table.effectiveFrom}`,
    ),
    index("modifiers_group_idx").on(table.modifierGroupId),
    uniqueIndex("modifiers_logical_version_unique").on(table.logicalId, table.version),
    uniqueIndex("modifiers_active_open_unique")
      .on(table.logicalId)
      .where(sql`${table.effectiveTo} IS NULL`),
  ],
);

export const productModifierGroups = pgTable(
  "product_modifier_groups",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    modifierGroupId: uuid("modifier_group_id")
      .notNull()
      .references(() => modifierGroups.id),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: "product_modifier_groups_pkey",
      columns: [table.productId, table.modifierGroupId],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Section 4 (WP-04): Customers, delivery areas, customer addresses
// ---------------------------------------------------------------------------

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    name: text("name"),
    phoneE164: text("phone_e164"),
    notes: text("notes"),
    isAnonymized: boolean("is_anonymized").notNull().default(false),
    lastOrderAt: timestamp("last_order_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("customers_business_phone_unique").on(table.businessId, table.phoneE164),
    index("customers_name_idx").on(table.businessId, table.name),
  ],
);

export const deliveryAreas = pgTable(
  "delivery_areas",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    name: text("name").notNull(),
    deliveryFeePaise: bigint("delivery_fee_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    isActive: boolean("is_active").notNull().default(true),
  },
  (table) => [check("delivery_areas_fee_paise_check", sql`${table.deliveryFeePaise} >= 0`)],
);

export const customerAddresses = pgTable(
  "customer_addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id),
    line1: text("line1").notNull(),
    line2: text("line2"),
    landmark: text("landmark"),
    deliveryAreaId: uuid("delivery_area_id").references(() => deliveryAreas.id),
    isDefault: boolean("is_default").notNull().default(false),
  },
  (table) => [index("customer_addresses_customer_idx").on(table.customerId)],
);

// ---------------------------------------------------------------------------
// Section 5 & 6 (WP-05): Orders, items, modifiers, status events, aggregators
// ---------------------------------------------------------------------------

export const orderStatusEnum = pgEnum("order_status", [
  "NEW",
  "ACCEPTED",
  "PREPARING",
  "READY",
  "DISPATCHED",
  "COMPLETED",
  "CANCELLED",
]);

export const orderChannelEnum = pgEnum("order_channel", [
  "PHONE",
  "WHATSAPP",
  "WALK_IN",
  "ZOMATO",
  "SWIGGY",
  "OTHER",
]);

export const fulfilmentTypeEnum = pgEnum("fulfilment_type", ["PICKUP", "DELIVERY"]);

export const paymentStateEnum = pgEnum("payment_state", ["UNPAID", "PARTIAL", "PAID"]);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    orderNumber: text("order_number").notNull(),
    channel: orderChannelEnum("channel").notNull(),
    externalReference: text("external_reference"),
    customerId: uuid("customer_id").references(() => customers.id),
    customerNameSnapshot: text("customer_name_snapshot"),
    customerPhoneSnapshot: text("customer_phone_snapshot"),
    fulfilment: fulfilmentTypeEnum("fulfilment").notNull(),
    deliveryAddressSnapshot: text("delivery_address_snapshot"),
    deliveryAreaId: uuid("delivery_area_id").references(() => deliveryAreas.id),
    status: orderStatusEnum("status").notNull().default("NEW"),
    paymentState: paymentStateEnum("payment_state").notNull().default("UNPAID"),
    subtotalPaise: bigint("subtotal_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    discountPaise: bigint("discount_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    deliveryFeePaise: bigint("delivery_fee_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    taxPaise: bigint("tax_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalPaise: bigint("total_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    amountPaidPaise: bigint("amount_paid_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    notes: text("notes"),
    promisedAt: timestamp("promised_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    prepStartedAt: timestamp("prep_started_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    unique("orders_business_order_number_unique").on(table.businessId, table.orderNumber),
    unique("orders_channel_external_ref_unique").on(table.channel, table.externalReference),
    check("orders_subtotal_paise_check", sql`${table.subtotalPaise} >= 0`),
    check("orders_discount_paise_check", sql`${table.discountPaise} >= 0`),
    check("orders_delivery_fee_paise_check", sql`${table.deliveryFeePaise} >= 0`),
    check("orders_tax_paise_check", sql`${table.taxPaise} >= 0`),
    check("orders_total_paise_check", sql`${table.totalPaise} >= 0`),
    check("orders_amount_paid_paise_check", sql`${table.amountPaidPaise} >= 0`),
    check(
      "orders_total_balance_check",
      sql`${table.totalPaise} = ${table.subtotalPaise} - ${table.discountPaise} + ${table.deliveryFeePaise} + ${table.taxPaise}`,
    ),
    check(
      "orders_delivery_location_check",
      sql`${table.fulfilment} <> 'DELIVERY' OR ${table.deliveryAddressSnapshot} IS NOT NULL OR ${table.deliveryAreaId} IS NOT NULL`,
    ),
    index("orders_status_idx").on(table.businessId, table.status, table.receivedAt),
    index("orders_channel_idx").on(table.businessId, table.channel, table.receivedAt),
    index("orders_phone_idx").on(table.businessId, table.customerPhoneSnapshot),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    productId: uuid("product_id").references(() => products.id),
    productNameSnapshot: text("product_name_snapshot").notNull(),
    skuSnapshot: text("sku_snapshot"),
    variantId: uuid("variant_id").references(() => productVariants.id),
    variantNameSnapshot: text("variant_name_snapshot"),
    quantity: integer("quantity").notNull(),
    unitPriceSnapshotPaise: bigint("unit_price_snapshot_paise", { mode: "bigint" }).notNull(),
    lineDiscountPaise: bigint("line_discount_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    taxCategorySnapshot: text("tax_category_snapshot").notNull(),
    taxRateSnapshotBps: integer("tax_rate_snapshot_bps").notNull(),
    lineSubtotalPaise: bigint("line_subtotal_paise", { mode: "bigint" }).notNull(),
    stationSnapshot: text("station_snapshot"),
    requiresItemCompletion: boolean("requires_item_completion").notNull().default(false),
    itemStatus: text("item_status").notNull().default("PENDING"),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
    notes: text("notes"),
    /** FK to `recipes.id` attached in WP-12 (DEC-13). */
    recipeId: uuid("recipe_id").references(() => recipes.id),
    costSnapshotPaise: bigint("cost_snapshot_paise", { mode: "bigint" }),
  },
  (table) => [
    check("order_items_quantity_check", sql`${table.quantity} > 0`),
    check("order_items_unit_price_check", sql`${table.unitPriceSnapshotPaise} >= 0`),
    check("order_items_line_discount_check", sql`${table.lineDiscountPaise} >= 0`),
    check("order_items_line_subtotal_check", sql`${table.lineSubtotalPaise} >= 0`),
    check("order_items_item_status_check", sql`${table.itemStatus} IN ('PENDING','PREPARED')`),
    check(
      "order_items_subtotal_balance_check",
      sql`${table.lineSubtotalPaise} = ${table.unitPriceSnapshotPaise} * ${table.quantity} - ${table.lineDiscountPaise}`,
    ),
    index("order_items_order_idx").on(table.orderId),
  ],
);

export const orderItemModifiers = pgTable(
  "order_item_modifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id),
    modifierId: uuid("modifier_id").references(() => modifiers.id),
    nameSnapshot: text("name_snapshot").notNull(),
    kind: text("kind").notNull(),
    quantity: integer("quantity").notNull().default(1),
    priceDeltaSnapshotPaise: bigint("price_delta_snapshot_paise", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
  },
  (table) => [
    check("order_item_modifiers_kind_check", sql`${table.kind} IN ('ADD_ON','REMOVE','PREP_NOTE')`),
    check("order_item_modifiers_quantity_check", sql`${table.quantity} > 0`),
  ],
);

export const orderStatusEvents = pgTable(
  "order_status_events",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    fromStatus: orderStatusEnum("from_status"),
    toStatus: orderStatusEnum("to_status").notNull(),
    changedBy: uuid("changed_by")
      .notNull()
      .references(() => users.id),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_status_events_order_idx").on(table.orderId, table.createdAt)],
);

/**
 * Aggregator order metadata table only (04-data-model.md §6).
 * Manual entry form belongs to WP-08.
 */
export const aggregatorOrders = pgTable(
  "aggregator_orders",
  {
    orderId: uuid("order_id")
      .primaryKey()
      .references(() => orders.id),
    channel: orderChannelEnum("channel").notNull(),
    aggregatorOrderRef: text("aggregator_order_ref").notNull(),
    aggregatorReportedTotalPaise: bigint("aggregator_reported_total_paise", { mode: "bigint" }),
    commissionPaise: bigint("commission_paise", { mode: "bigint" }),
    commissionBps: integer("commission_bps"),
    settlementStatus: text("settlement_status").notNull().default("PENDING"),
    /** Nullable until aggregator_settlements is added in a later package (DEC-14). */
    settlementId: uuid("settlement_id"),
    createdByManual: boolean("created_by_manual").notNull().default(true),
  },
  (table) => [
    unique("aggregator_orders_channel_ref_unique").on(table.channel, table.aggregatorOrderRef),
    check("aggregator_orders_channel_check", sql`${table.channel} IN ('ZOMATO','SWIGGY')`),
    check(
      "aggregator_orders_reported_total_check",
      sql`${table.aggregatorReportedTotalPaise} IS NULL OR ${table.aggregatorReportedTotalPaise} >= 0`,
    ),
    check(
      "aggregator_orders_commission_paise_check",
      sql`${table.commissionPaise} IS NULL OR ${table.commissionPaise} >= 0`,
    ),
    check(
      "aggregator_orders_commission_bps_check",
      sql`${table.commissionBps} IS NULL OR ${table.commissionBps} >= 0`,
    ),
    check(
      "aggregator_orders_settlement_status_check",
      sql`${table.settlementStatus} IN ('PENDING','SETTLED','DISPUTED')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Section 7 (WP-10): Payments and refunds (append-only ledgers)
// ---------------------------------------------------------------------------

export const paymentMethodEnum = pgEnum("payment_method", [
  "CASH",
  "UPI",
  "CARD",
  "ONLINE_AGGREGATOR",
  "OTHER",
]);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    method: paymentMethodEnum("method").notNull(),
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    reference: text("reference"),
    idempotencyKey: text("idempotency_key"),
    /** FK to `cash_sessions.id` attached in WP-15 (DEC-26 resolved; pre-WP-15 rows remain NULL). */
    cashSessionId: uuid("cash_session_id").references(() => cashSessions.id),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("payments_business_idempotency_unique").on(table.businessId, table.idempotencyKey),
    check("payments_amount_paise_check", sql`${table.amountPaise} > 0`),
    index("payments_order_idx").on(table.orderId, table.createdAt),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    originalPaymentId: uuid("original_payment_id").references(() => payments.id),
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    method: paymentMethodEnum("method").notNull(),
    reason: text("reason").notNull(),
    approvedBy: uuid("approved_by").references(() => users.id),
    /** FK to `cash_sessions.id` attached in WP-15 (DEC-26 resolved; pre-WP-15 rows remain NULL). */
    cashSessionId: uuid("cash_session_id").references(() => cashSessions.id),
    issuedBy: uuid("issued_by")
      .notNull()
      .references(() => users.id),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("refunds_business_idempotency_unique").on(table.businessId, table.idempotencyKey),
    check("refunds_amount_paise_check", sql`${table.amountPaise} > 0`),
    check(
      "refunds_original_payment_or_cash_check",
      sql`${table.originalPaymentId} IS NOT NULL OR ${table.method} = 'CASH'`,
    ),
    index("refunds_order_idx").on(table.orderId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Section 7 (WP-15): Cash sessions, cash movements (append-only), and expenses
// ---------------------------------------------------------------------------

export const cashSessions = pgTable(
  "cash_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    tillName: text("till_name").notNull().default("Main"),
    openedBy: uuid("opened_by")
      .notNull()
      .references(() => users.id),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    openingCashPaise: bigint("opening_cash_paise", { mode: "bigint" }).notNull(),
    closedBy: uuid("closed_by").references(() => users.id),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    countedClosingPaise: bigint("counted_closing_paise", { mode: "bigint" }),
    expectedClosingPaise: bigint("expected_closing_paise", { mode: "bigint" }),
    variancePaise: bigint("variance_paise", { mode: "bigint" }),
    varianceReason: text("variance_reason"),
  },
  (table) => [
    uniqueIndex("cash_sessions_one_open_per_till_unique")
      .on(table.businessId, table.tillName)
      .where(sql`${table.closedAt} IS NULL`),
    check("cash_sessions_opening_cash_check", sql`${table.openingCashPaise} >= 0`),
    check(
      "cash_sessions_counted_closing_check",
      sql`${table.countedClosingPaise} IS NULL OR ${table.countedClosingPaise} >= 0`,
    ),
    index("cash_sessions_business_opened_idx").on(table.businessId, table.openedAt),
  ],
);

export const cashMovements = pgTable(
  "cash_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cashSessionId: uuid("cash_session_id")
      .notNull()
      .references(() => cashSessions.id),
    kind: text("kind").notNull(),
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    referenceId: uuid("reference_id"),
    reason: text("reason"),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "cash_movements_kind_check",
      sql`${table.kind} IN ('SALE','REFUND','PAID_OUT','OPENING')`,
    ),
    index("cash_movements_session_idx").on(table.cashSessionId, table.createdAt),
  ],
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    category: text("category").notNull(),
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    paymentMethod: paymentMethodEnum("payment_method").notNull(),
    vendor: text("vendor"),
    notes: text("notes"),
    expenseDate: date("expense_date", { mode: "string" }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("expenses_amount_paise_check", sql`${table.amountPaise} > 0`),
    index("expenses_business_date_idx").on(table.businessId, table.expenseDate),
  ],
);

// ---------------------------------------------------------------------------
// Section 3 & 8 (WP-12): Ingredients, unit conversions, recipes, stock ledger
// ---------------------------------------------------------------------------

export const movementTypeEnum = pgEnum("movement_type", [
  "OPENING",
  "RECEIPT",
  "RECIPE_CONSUMPTION",
  "RECIPE_RESTORE",
  "WASTAGE",
  "SPOILAGE",
  "EXPIRY_WRITE_OFF",
  "RETURN",
  "ADJUSTMENT",
  "MODIFIER_CONSUMPTION",
  "MODIFIER_RESTORE",
]);

export const ingredients = pgTable(
  "ingredients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    baseUnit: text("base_unit").notNull(),
    reorderLevelBase: numeric("reorder_level_base", { precision: 14, scale: 3 })
      .notNull()
      .default("0"),
    /** FK to `suppliers.id` attached in WP-13 (DEC-29 resolved). */
    preferredSupplierId: uuid("preferred_supplier_id").references(() => suppliers.id),
    /** Fallback unit cost in integer paise per 1 base unit until WP-13 goods receipts (DEC-29). */
    defaultUnitCostPaise: bigint("default_unit_cost_paise", { mode: "bigint" }),
    isPerishable: boolean("is_perishable").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("ingredients_business_sku_unique").on(table.businessId, table.sku),
    check("ingredients_base_unit_check", sql`${table.baseUnit} IN ('g','ml','pcs')`),
    check("ingredients_reorder_level_check", sql`${table.reorderLevelBase} >= 0`),
    check(
      "ingredients_default_unit_cost_check",
      sql`${table.defaultUnitCostPaise} IS NULL OR ${table.defaultUnitCostPaise} >= 0`,
    ),
  ],
);

export const unitConversions = pgTable(
  "unit_conversions",
  {
    unitFrom: text("unit_from").notNull(),
    unitTo: text("unit_to").notNull(),
    factor: numeric("factor", { precision: 14, scale: 6 }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "unit_conversions_pkey",
      columns: [table.unitFrom, table.unitTo],
    }),
    check("unit_conversions_factor_check", sql`${table.factor} > 0`),
  ],
);

export const recipes = pgTable(
  "recipes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    version: integer("version").notNull(),
    effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
    effectiveTo: timestamp("effective_to", { withTimezone: true }),
    yieldQuantity: numeric("yield_quantity", { precision: 12, scale: 3 }).notNull().default("1"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("recipes_product_version_unique").on(table.productId, table.version),
    uniqueIndex("recipes_active_per_product_unique")
      .on(table.productId)
      .where(sql`${table.effectiveTo} IS NULL`),
    check("recipes_yield_quantity_check", sql`${table.yieldQuantity} > 0`),
    check(
      "recipes_effective_range_check",
      sql`${table.effectiveTo} IS NULL OR ${table.effectiveTo} >= ${table.effectiveFrom}`,
    ),
  ],
);

export const recipeItems = pgTable(
  "recipe_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    unit: text("unit").notNull(),
    wasteFactorPct: numeric("waste_factor_pct", { precision: 5, scale: 2 }).notNull().default("0"),
  },
  (table) => [
    check("recipe_items_quantity_check", sql`${table.quantity} > 0`),
    check("recipe_items_waste_factor_pct_check", sql`${table.wasteFactorPct} >= 0`),
    index("recipe_items_recipe_idx").on(table.recipeId),
  ],
);

export const ingredientBatches = pgTable(
  "ingredient_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    batchCode: text("batch_code"),
    receivedQtyBase: numeric("received_qty_base", { precision: 14, scale: 3 }).notNull(),
    remainingQtyBase: numeric("remaining_qty_base", { precision: 14, scale: 3 }).notNull(),
    unitCostPaise: bigint("unit_cost_paise", { mode: "bigint" }),
    expiryDate: date("expiry_date", { mode: "string" }),
    /** FK to `goods_receipt_items.id` attached in WP-13. */
    goodsReceiptItemId: uuid("goods_receipt_item_id").references(() => goodsReceiptItems.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("ingredient_batches_received_qty_check", sql`${table.receivedQtyBase} > 0`),
    check("ingredient_batches_remaining_qty_check", sql`${table.remainingQtyBase} >= 0`),
    check(
      "ingredient_batches_unit_cost_check",
      sql`${table.unitCostPaise} IS NULL OR ${table.unitCostPaise} >= 0`,
    ),
    index("ingredient_batches_fifo_idx").on(table.ingredientId, table.expiryDate, table.createdAt),
  ],
);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    batchId: uuid("batch_id").references(() => ingredientBatches.id),
    movementType: movementTypeEnum("movement_type").notNull(),
    quantityDeltaBase: numeric("quantity_delta_base", { precision: 14, scale: 3 }).notNull(),
    unitCostPaise: bigint("unit_cost_paise", { mode: "bigint" }),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    reason: text("reason"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    overrideBy: uuid("override_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("stock_movements_nonzero_delta_check", sql`${table.quantityDeltaBase} <> 0`),
    check(
      "stock_movements_unit_cost_check",
      sql`${table.unitCostPaise} IS NULL OR ${table.unitCostPaise} >= 0`,
    ),
    index("stock_movements_ingredient_idx").on(table.ingredientId, table.createdAt),
    index("stock_movements_ref_idx").on(table.referenceType, table.referenceId),
    uniqueIndex("stock_movements_consumption_once")
      .on(table.referenceType, table.referenceId, table.ingredientId, table.movementType)
      .where(sql`${table.movementType} = 'RECIPE_CONSUMPTION'`),
  ],
);

export const ingredientStock = pgTable("ingredient_stock", {
  ingredientId: uuid("ingredient_id")
    .primaryKey()
    .references(() => ingredients.id),
  onHandBase: numeric("on_hand_base", { precision: 14, scale: 3 }).notNull().default("0"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Section 9 (WP-13): Suppliers, purchase orders, goods receipts
// ---------------------------------------------------------------------------

export const suppliers = pgTable("suppliers", {
  id: uuid("id").defaultRandom().primaryKey(),
  businessId: uuid("business_id")
    .notNull()
    .references(() => businesses.id),
  name: text("name").notNull(),
  contactName: text("contact_name"),
  phone: text("phone"),
  email: text("email"),
  gstin: text("gstin"),
  address: text("address"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    poNumber: text("po_number").notNull(),
    status: text("status").notNull().default("DRAFT"),
    orderedAt: timestamp("ordered_at", { withTimezone: true }),
    expectedAt: date("expected_at", { mode: "string" }),
    notes: text("notes"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("purchase_orders_business_po_number_unique").on(table.businessId, table.poNumber),
    check(
      "purchase_orders_status_check",
      sql`${table.status} IN ('DRAFT','SENT','PARTIALLY_RECEIVED','RECEIVED','CANCELLED')`,
    ),
    index("purchase_orders_business_status_idx").on(table.businessId, table.status),
  ],
);

export const purchaseOrderItems = pgTable(
  "purchase_order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: text("unit").notNull(),
    unitCostPaise: bigint("unit_cost_paise", { mode: "bigint" }).notNull(),
  },
  (table) => [
    check("purchase_order_items_quantity_check", sql`${table.quantity} > 0`),
    check("purchase_order_items_unit_cost_check", sql`${table.unitCostPaise} >= 0`),
    index("purchase_order_items_po_idx").on(table.purchaseOrderId),
  ],
);

export const goodsReceipts = pgTable(
  "goods_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    supplierInvoiceRef: text("supplier_invoice_ref"),
    idempotencyKey: text("idempotency_key"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    receivedBy: uuid("received_by")
      .notNull()
      .references(() => users.id),
    notes: text("notes"),
  },
  (table) => [
    unique("goods_receipts_business_idempotency_unique").on(table.businessId, table.idempotencyKey),
    index("goods_receipts_supplier_idx").on(table.businessId, table.supplierId, table.receivedAt),
    index("goods_receipts_po_idx").on(table.purchaseOrderId),
  ],
);

export const goodsReceiptItems = pgTable(
  "goods_receipt_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    goodsReceiptId: uuid("goods_receipt_id")
      .notNull()
      .references(() => goodsReceipts.id),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: text("unit").notNull(),
    quantityBase: numeric("quantity_base", { precision: 14, scale: 3 }).notNull(),
    /** Cost per 1 entered unit in integer paise (DEC-32). */
    unitCostPaise: bigint("unit_cost_paise", { mode: "bigint" }).notNull(),
    /** Derived cost per 1 base unit in integer paise (DEC-32). */
    unitCostBasePaise: bigint("unit_cost_base_paise", { mode: "bigint" }).notNull(),
    /** Derived total cost for the receipt line in integer paise (DEC-32). */
    lineTotalPaise: bigint("line_total_paise", { mode: "bigint" }).notNull(),
    batchCode: text("batch_code"),
    expiryDate: date("expiry_date", { mode: "string" }),
  },
  (table) => [
    check("goods_receipt_items_quantity_check", sql`${table.quantity} > 0`),
    check("goods_receipt_items_quantity_base_check", sql`${table.quantityBase} > 0`),
    check("goods_receipt_items_unit_cost_check", sql`${table.unitCostPaise} >= 0`),
    check("goods_receipt_items_unit_cost_base_check", sql`${table.unitCostBasePaise} >= 0`),
    check("goods_receipt_items_line_total_check", sql`${table.lineTotalPaise} >= 0`),
    index("goods_receipt_items_receipt_idx").on(table.goodsReceiptId),
    index("goods_receipt_items_ingredient_idx").on(table.ingredientId),
  ],
);

export type Business = typeof businesses.$inferSelect;
export type Supplier = typeof suppliers.$inferSelect;
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type PurchaseOrderItem = typeof purchaseOrderItems.$inferSelect;
export type GoodsReceipt = typeof goodsReceipts.$inferSelect;
export type GoodsReceiptItem = typeof goodsReceiptItems.$inferSelect;
export type Ingredient = typeof ingredients.$inferSelect;
export type UnitConversion = typeof unitConversions.$inferSelect;
export type Recipe = typeof recipes.$inferSelect;
export type RecipeItem = typeof recipeItems.$inferSelect;
export type IngredientBatch = typeof ingredientBatches.$inferSelect;
export type StockMovement = typeof stockMovements.$inferSelect;
export type IngredientStock = typeof ingredientStock.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type Refund = typeof refunds.$inferSelect;
export type CashSession = typeof cashSessions.$inferSelect;
export type CashMovement = typeof cashMovements.$inferSelect;
export type Expense = typeof expenses.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type User = typeof users.$inferSelect;
export type Permission = typeof permissions.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect;
export type RateLimitRow = typeof rateLimits.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type BusinessSettings = typeof businessSettings.$inferSelect;
export type TillPrinterSetting = typeof tillPrinterSettings.$inferSelect;
export type OperatingHoursRow = typeof operatingHours.$inferSelect;
export type OrderTarget = typeof orderTargets.$inferSelect;
export type TaxCategory = typeof taxCategories.$inferSelect;
export type TaxRate = typeof taxRates.$inferSelect;
export type InvoiceSequence = typeof invoiceSequences.$inferSelect;
export type Product = typeof products.$inferSelect;
export type ProductVariant = typeof productVariants.$inferSelect;
export type ModifierGroup = typeof modifierGroups.$inferSelect;
export type Modifier = typeof modifiers.$inferSelect;
export type ProductModifierGroup = typeof productModifierGroups.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type DeliveryArea = typeof deliveryAreas.$inferSelect;
export type CustomerAddress = typeof customerAddresses.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type OrderItemModifier = typeof orderItemModifiers.$inferSelect;
export type OrderStatusEvent = typeof orderStatusEvents.$inferSelect;
export type AggregatorOrder = typeof aggregatorOrders.$inferSelect;
