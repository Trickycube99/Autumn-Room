-- Performance indexes for IST dashboard and reporting queries (WP-14).
CREATE INDEX IF NOT EXISTS "orders_business_received_at_idx"
  ON "public"."orders" ("business_id", "received_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refunds_business_created_at_idx"
  ON "public"."refunds" ("business_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_business_created_at_idx"
  ON "public"."stock_movements" ("business_id", "created_at" DESC);
--> statement-breakpoint

-- Read model `v_daily_sales_ist` (04-data-model.md section 10 / DEC-36).
-- Grouped by (business_id, ist_date, channel) strictly using Asia/Kolkata day boundary.
-- Cancelled orders are excluded from gross_sales_paise and reported separately.
-- Refunds are aggregated independently by refund IST date and order channel to avoid row multiplication.
CREATE OR REPLACE VIEW "public"."v_daily_sales_ist"
WITH (security_invoker = true) AS
WITH order_agg AS (
  SELECT
    o."business_id",
    (o."received_at" AT TIME ZONE 'Asia/Kolkata')::date AS "ist_date",
    o."channel",
    COUNT(*) FILTER (WHERE o."status" <> 'CANCELLED')::int AS "order_count",
    COUNT(*) FILTER (WHERE o."status" = 'CANCELLED')::int AS "cancelled_count",
    COALESCE(SUM(o."total_paise") FILTER (WHERE o."status" = 'CANCELLED'), 0)::bigint AS "cancelled_total_paise",
    COALESCE(SUM(o."total_paise") FILTER (WHERE o."status" <> 'CANCELLED'), 0)::bigint AS "gross_sales_paise",
    COALESCE(SUM(o."subtotal_paise") FILTER (WHERE o."status" <> 'CANCELLED'), 0)::bigint AS "subtotal_paise",
    COALESCE(SUM(o."discount_paise") FILTER (WHERE o."status" <> 'CANCELLED'), 0)::bigint AS "discount_paise",
    COALESCE(SUM(o."delivery_fee_paise") FILTER (WHERE o."status" <> 'CANCELLED'), 0)::bigint AS "delivery_fee_paise",
    COALESCE(SUM(o."tax_paise") FILTER (WHERE o."status" <> 'CANCELLED'), 0)::bigint AS "tax_paise",
    COALESCE(
      SUM(ao."commission_paise") FILTER (WHERE o."status" <> 'CANCELLED' AND o."channel" IN ('ZOMATO', 'SWIGGY')),
      0
    )::bigint AS "aggregator_commission_paise"
  FROM "public"."orders" o
  LEFT JOIN "public"."aggregator_orders" ao ON ao."order_id" = o."id"
  GROUP BY o."business_id", (o."received_at" AT TIME ZONE 'Asia/Kolkata')::date, o."channel"
),
refund_agg AS (
  SELECT
    r."business_id",
    (r."created_at" AT TIME ZONE 'Asia/Kolkata')::date AS "ist_date",
    o."channel",
    COUNT(*)::int AS "refund_count",
    COALESCE(SUM(r."amount_paise"), 0)::bigint AS "refunds_paise"
  FROM "public"."refunds" r
  JOIN "public"."orders" o ON o."id" = r."order_id"
  GROUP BY r."business_id", (r."created_at" AT TIME ZONE 'Asia/Kolkata')::date, o."channel"
)
SELECT
  COALESCE(oa."business_id", ra."business_id") AS "business_id",
  COALESCE(oa."ist_date", ra."ist_date") AS "ist_date",
  COALESCE(oa."channel", ra."channel") AS "channel",
  COALESCE(oa."order_count", 0)::int AS "order_count",
  COALESCE(oa."cancelled_count", 0)::int AS "cancelled_count",
  COALESCE(oa."cancelled_total_paise", 0)::bigint AS "cancelled_total_paise",
  COALESCE(oa."gross_sales_paise", 0)::bigint AS "gross_sales_paise",
  COALESCE(oa."subtotal_paise", 0)::bigint AS "subtotal_paise",
  COALESCE(oa."discount_paise", 0)::bigint AS "discount_paise",
  COALESCE(oa."delivery_fee_paise", 0)::bigint AS "delivery_fee_paise",
  COALESCE(oa."tax_paise", 0)::bigint AS "tax_paise",
  COALESCE(oa."aggregator_commission_paise", 0)::bigint AS "aggregator_commission_paise",
  COALESCE(ra."refund_count", 0)::int AS "refund_count",
  COALESCE(ra."refunds_paise", 0)::bigint AS "refunds_paise",
  (COALESCE(oa."gross_sales_paise", 0) - COALESCE(ra."refunds_paise", 0))::bigint AS "net_sales_paise"
FROM order_agg oa
FULL OUTER JOIN refund_agg ra
  ON ra."business_id" = oa."business_id"
  AND ra."ist_date" = oa."ist_date"
  AND ra."channel" = oa."channel";
--> statement-breakpoint

-- Placeholder view `v_cash_session_summary` (04-data-model.md section 10 / DEC-36).
-- WP-15 replaces this with the real query over `cash_sessions` and `cash_movements`.
CREATE OR REPLACE VIEW "public"."v_cash_session_summary"
WITH (security_invoker = true) AS
SELECT
  NULL::uuid AS "session_id",
  NULL::uuid AS "business_id",
  NULL::text AS "till_name",
  0::bigint AS "opening_cash_paise",
  0::bigint AS "cash_sales_paise",
  0::bigint AS "cash_refunds_paise",
  0::bigint AS "paid_outs_paise",
  0::bigint AS "expected_closing_paise",
  NULL::bigint AS "counted_closing_paise",
  NULL::bigint AS "variance_paise"
WHERE false;
