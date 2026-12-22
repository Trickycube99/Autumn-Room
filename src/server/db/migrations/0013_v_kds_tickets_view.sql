-- WP-09: Read model view `v_kds_tickets` (04-data-model.md section 10).
-- Intentionally omits all financial totals, payment state, phone, and address columns
-- so Kitchen never receives restricted data even at the view layer.
-- Timers start at `prep_started_at` (PRD 5.4). `security_invoker = true` supports WP-19 RLS.
CREATE OR REPLACE VIEW public.v_kds_tickets
WITH (security_invoker = true) AS
SELECT
  o.id,
  o.business_id,
  o.order_number,
  o.channel,
  COALESCE(ao.aggregator_order_ref, o.external_reference) AS aggregator_ref,
  o.fulfilment,
  o.status,
  o.customer_name_snapshot AS customer_name,
  o.notes,
  o.promised_at,
  o.received_at,
  o.accepted_at,
  o.prep_started_at,
  o.ready_at,
  o.version,
  GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - o.received_at)) / 60))::int AS age_minutes,
  CASE
    WHEN o.prep_started_at IS NOT NULL THEN
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - o.prep_started_at)) / 60))::int
    ELSE 0
  END AS elapsed_minutes,
  COALESCE(target_agg.target_minutes, default_target.target_minutes, 20)::int AS target_minutes,
  (
    o.status = 'PREPARING'
    AND o.prep_started_at IS NOT NULL
    AND GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - o.prep_started_at)) / 60))
      > COALESCE(target_agg.target_minutes, default_target.target_minutes, 20)
  ) AS is_overdue
FROM public.orders o
LEFT JOIN public.aggregator_orders ao
  ON ao.order_id = o.id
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
) default_target ON true
WHERE o.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY');
