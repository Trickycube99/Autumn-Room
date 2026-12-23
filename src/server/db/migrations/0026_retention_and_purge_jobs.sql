-- WP-19: Idempotency purge (24h retention), rate_limits cleanup, and D7 customer retention anonymization.

CREATE OR REPLACE FUNCTION public.purge_expired_idempotency_keys(
  p_now timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.idempotency_keys
  WHERE created_at < (p_now - interval '24 hours');
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.purge_expired_rate_limits(
  p_now timestamptz DEFAULT now()
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.rate_limits
  WHERE expires_at < p_now;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- D7 customer retention anonymization:
-- Matches WP-04 `findRetentionCandidates` cutoff rule exactly:
--   retention_months = COALESCE(business_settings.customer_retention_months, 24)
--   inactive when is_anonymized = false AND COALESCE(last_order_at, created_at) < cutoff.
-- Preserves order totals, tax, order numbers, and dates; removes name, phone, and address PII;
-- writes one audit_logs row per anonymized customer.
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

      -- Scrub customer PII snapshots on orders while preserving totals, tax, and dates.
      UPDATE public.orders
      SET customer_name_snapshot = 'Anonymized Customer',
          customer_phone_snapshot = NULL,
          delivery_address_snapshot = NULL,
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

-- Schedule via pg_cron where supported (Supabase local/prod). Safe no-op on plain Postgres CI.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS pg_cron;
      IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
        PERFORM cron.unschedule('autumn_room_purge_idempotency_keys')
          WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'autumn_room_purge_idempotency_keys');
        PERFORM cron.schedule(
          'autumn_room_purge_idempotency_keys',
          '15 * * * *',
          $job$SELECT public.purge_expired_idempotency_keys();$job$
        );

        PERFORM cron.unschedule('autumn_room_purge_rate_limits')
          WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'autumn_room_purge_rate_limits');
        PERFORM cron.schedule(
          'autumn_room_purge_rate_limits',
          '30 * * * *',
          $job$SELECT public.purge_expired_rate_limits();$job$
        );

        PERFORM cron.unschedule('autumn_room_customer_retention_d7')
          WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'autumn_room_customer_retention_d7');
        PERFORM cron.schedule(
          'autumn_room_customer_retention_d7',
          '0 3 * * *',
          $job$SELECT b.id, r.* FROM public.businesses b, LATERAL public.anonymize_inactive_customers(b.id, now(), false) r;$job$
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'pg_cron scheduling skipped (%). Run scripts/run-maintenance-jobs.sql as fallback.', SQLERRM;
    END;
  END IF;
END;
$$;
