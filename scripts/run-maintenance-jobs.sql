-- Standalone fallback maintenance script (WP-19) when pg_cron is unavailable.
-- Safe to run manually or from an external scheduler (cron / GitHub Actions).
--
-- 1. Purge idempotency keys older than 24 hours.
SELECT public.purge_expired_idempotency_keys() AS purged_idempotency_keys;

-- 2. Purge expired shared rate-limit buckets.
SELECT public.purge_expired_rate_limits() AS purged_rate_limit_buckets;

-- 3. Customer retention anonymization (D7) — change `false` to `true` for dry-run.
SELECT b.id AS business_id, r.*
FROM public.businesses b,
     LATERAL public.anonymize_inactive_customers(b.id, now(), true) r;
