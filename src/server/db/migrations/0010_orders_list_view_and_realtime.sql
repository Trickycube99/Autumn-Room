-- Read model view `v_order_list` (04-data-model.md section 10 / WP-07).
-- `security_invoker = true` ensures future RLS policies (WP-19) apply through the view.
CREATE OR REPLACE VIEW public.v_order_list
WITH (security_invoker = true) AS
SELECT
  o.id,
  o.business_id,
  o.order_number,
  o.channel,
  o.external_reference,
  COALESCE(ao.aggregator_order_ref, o.external_reference) AS aggregator_ref,
  o.customer_id,
  o.customer_name_snapshot,
  o.customer_phone_snapshot,
  o.fulfilment,
  o.delivery_address_snapshot,
  o.delivery_area_id,
  da.name AS delivery_area_name,
  o.status,
  o.payment_state,
  o.subtotal_paise,
  o.discount_paise,
  o.delivery_fee_paise,
  o.tax_paise,
  o.total_paise,
  o.amount_paid_paise,
  o.notes,
  o.promised_at,
  o.received_at,
  (o.received_at AT TIME ZONE 'Asia/Kolkata')::date AS received_date_ist,
  o.accepted_at,
  o.prep_started_at,
  o.ready_at,
  o.dispatched_at,
  o.completed_at,
  o.cancelled_at,
  o.created_by,
  o.updated_at,
  o.version,
  COALESCE(item_agg.item_count, 0)::int AS item_count,
  GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - o.received_at)) / 60))::int AS age_minutes,
  COALESCE(target_agg.target_minutes, default_target.target_minutes, 20)::int AS target_minutes,
  (
    o.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY')
    AND GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - o.received_at)) / 60))
      > COALESCE(target_agg.target_minutes, default_target.target_minutes, 20)
  ) AS is_overdue
FROM public.orders o
LEFT JOIN public.aggregator_orders ao
  ON ao.order_id = o.id
LEFT JOIN public.delivery_areas da
  ON da.id = o.delivery_area_id
LEFT JOIN LATERAL (
  SELECT SUM(oi.quantity)::int AS item_count
  FROM public.order_items oi
  WHERE oi.order_id = o.id
) item_agg ON true
LEFT JOIN LATERAL (
  SELECT MAX(ot.target_minutes)::int AS target_minutes
  FROM public.order_items oi
  JOIN public.products p
    ON p.id = oi.product_id
  JOIN public.order_targets ot
    ON ot.business_id = o.business_id
   AND ot.category_id = p.category_id
  WHERE oi.order_id = o.id
) target_agg ON true
LEFT JOIN LATERAL (
  SELECT ot.target_minutes::int AS target_minutes
  FROM public.order_targets ot
  WHERE ot.business_id = o.business_id
    AND ot.category_id IS NULL
  LIMIT 1
) default_target ON true;
--> statement-breakpoint
-- Enable Supabase Realtime postgres_changes on `orders` when the publication exists
-- (safe no-op in plain Postgres CI containers without Supabase Realtime).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'orders'
    )
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
  END IF;
END $$;
