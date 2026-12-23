-- Preserve orders_delivery_location_check while scrubbing 100% of address PII on D7 anonymization.
CREATE OR REPLACE FUNCTION public.anonymize_inactive_customers(
  p_business_id uuid,
  p_as_of timestamptz DEFAULT now(),
  p_dry_run boolean DEFAULT true
)
RETURNS TABLE (
  customer_id uuid,
  last_activity_at timestamptz,
  anonymized boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_months int;
  v_cutoff timestamptz;
  v_rec record;
BEGIN
  SELECT COALESCE(bs.customer_retention_months, 24)
    INTO v_months
  FROM public.business_settings bs
  WHERE bs.business_id = p_business_id;

  IF v_months IS NULL THEN
    v_months := 24;
  END IF;

  v_cutoff := p_as_of - make_interval(months => v_months);

  FOR v_rec IN
    SELECT c.id, c.name, c.phone_e164, COALESCE(c.last_order_at, c.created_at) AS last_activity
    FROM public.customers c
    WHERE c.business_id = p_business_id
      AND c.is_anonymized = false
      AND COALESCE(c.last_order_at, c.created_at) < v_cutoff
    ORDER BY c.id
  LOOP
    IF p_dry_run THEN
      customer_id := v_rec.id;
      last_activity_at := v_rec.last_activity;
      anonymized := false;
      RETURN NEXT;
    ELSE
      UPDATE public.customers
      SET name = 'Anonymized Customer',
          phone_e164 = NULL,
          notes = NULL,
          is_anonymized = true,
          updated_at = p_as_of
      WHERE id = v_rec.id;

      -- Scrub address PII without hard-deleting rows (build rule #4).
      UPDATE public.customer_addresses
      SET line1 = '[REMOVED]',
          line2 = NULL,
          landmark = NULL
      WHERE customer_addresses.customer_id = v_rec.id;

      -- Scrub customer PII snapshots on orders while keeping totals, tax, dates, and
      -- satisfying orders_delivery_location_check for DELIVERY orders without delivery_area_id.
      UPDATE public.orders
      SET customer_name_snapshot = 'Anonymized Customer',
          customer_phone_snapshot = NULL,
          delivery_address_snapshot = CASE
            WHEN orders.fulfilment = 'DELIVERY' AND orders.delivery_area_id IS NULL THEN '[REMOVED]'
            ELSE NULL
          END,
          updated_at = p_as_of
      WHERE orders.customer_id = v_rec.id
        AND orders.business_id = p_business_id;

      INSERT INTO public.audit_logs (
        business_id,
        actor_user_id,
        action,
        entity_type,
        entity_id,
        before_json,
        after_json,
        reason
      ) VALUES (
        p_business_id,
        NULL,
        'customer.anonymized_retention',
        'customer',
        v_rec.id::text,
        jsonb_build_object(
          'isAnonymized', false,
          'hadName', v_rec.name IS NOT NULL,
          'hadPhone', v_rec.phone_e164 IS NOT NULL,
          'lastActivityAt', v_rec.last_activity
        ),
        jsonb_build_object(
          'isAnonymized', true,
          'retentionMonths', v_months,
          'cutoff', v_cutoff
        ),
        'D7 customer retention anonymization'
      );

      customer_id := v_rec.id;
      last_activity_at := v_rec.last_activity;
      anonymized := true;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;
