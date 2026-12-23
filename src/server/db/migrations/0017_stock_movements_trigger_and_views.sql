-- Append-only ledger guard on `stock_movements` (04-data-model.md section 13 #1).
CREATE TRIGGER stock_movements_append_only
BEFORE UPDATE OR DELETE ON "stock_movements"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint

-- Seed standard unit conversions idempotently (04-data-model.md section 3).
-- No cross-dimension conversions exist.
INSERT INTO "unit_conversions" ("unit_from", "unit_to", "factor")
VALUES
  ('kg', 'g', 1000.000000),
  ('g', 'kg', 0.001000),
  ('litre', 'ml', 1000.000000),
  ('ml', 'litre', 0.001000),
  ('dozen', 'pcs', 12.000000)
ON CONFLICT ("unit_from", "unit_to") DO NOTHING;
--> statement-breakpoint

-- D13 stock status view with exact precedence: OUT -> LOW -> EXPIRING -> HEALTHY.
-- Uses IST calendar day boundary (`Asia/Kolkata`) + 3 days for expiring batch check.
CREATE OR REPLACE VIEW "public"."v_stock_status"
WITH (security_invoker = true) AS
SELECT
  i."id" AS "ingredient_id",
  i."business_id",
  i."sku",
  i."name",
  i."base_unit",
  i."reorder_level_base",
  i."is_perishable",
  i."is_active",
  COALESCE(s."on_hand_base", 0::numeric(14,3)) AS "on_hand_base",
  (
    SELECT MIN(b."expiry_date")
    FROM "public"."ingredient_batches" b
    WHERE b."ingredient_id" = i."id"
      AND b."remaining_qty_base" > 0
      AND b."expiry_date" IS NOT NULL
  ) AS "earliest_expiry_date",
  EXISTS (
    SELECT 1
    FROM "public"."ingredient_batches" b
    WHERE b."ingredient_id" = i."id"
      AND b."remaining_qty_base" > 0
      AND b."expiry_date" IS NOT NULL
      AND b."expiry_date" <= ((now() AT TIME ZONE 'Asia/Kolkata')::date + 3)
  ) AS "has_expiring_batch",
  CASE
    WHEN COALESCE(s."on_hand_base", 0::numeric(14,3)) <= 0 THEN 'OUT'
    WHEN COALESCE(s."on_hand_base", 0::numeric(14,3)) <= i."reorder_level_base" THEN 'LOW'
    WHEN EXISTS (
      SELECT 1
      FROM "public"."ingredient_batches" b
      WHERE b."ingredient_id" = i."id"
        AND b."remaining_qty_base" > 0
        AND b."expiry_date" IS NOT NULL
        AND b."expiry_date" <= ((now() AT TIME ZONE 'Asia/Kolkata')::date + 3)
    ) THEN 'EXPIRING'
    ELSE 'HEALTHY'
  END AS "stock_status"
FROM "public"."ingredients" i
LEFT JOIN "public"."ingredient_stock" s ON s."ingredient_id" = i."id";
