-- Append-only ledger guard on `cash_movements` (04-data-model.md section 13 #1).
CREATE TRIGGER cash_movements_append_only
BEFORE UPDATE OR DELETE ON "cash_movements"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint

-- Reject inserting new `cash_movements` against a closed cash session (WP-15 / DEC-39).
CREATE OR REPLACE FUNCTION public.prevent_closed_cash_session_movement()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_closed_at timestamptz;
BEGIN
  SELECT closed_at INTO v_closed_at
  FROM public.cash_sessions
  WHERE id = NEW.cash_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cash session % does not exist', NEW.cash_session_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot post cash movement to closed cash session %', NEW.cash_session_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cash_movements_block_closed_session
BEFORE INSERT ON "cash_movements"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_closed_cash_session_movement();
--> statement-breakpoint

-- Live read model `v_cash_session_summary` (04-data-model.md section 10 / replaces WP-14 placeholder).
-- Note: `cash_refunds_paise` and `paid_outs_paise` are exposed as positive magnitudes for display;
-- `expected_closing_paise` is strictly the sum of signed `cash_movements.amount_paise`.
CREATE OR REPLACE VIEW "public"."v_cash_session_summary"
WITH (security_invoker = true) AS
SELECT
  cs."id" AS "session_id",
  cs."business_id",
  cs."till_name",
  cs."opening_cash_paise",
  COALESCE(SUM(cm."amount_paise") FILTER (WHERE cm."kind" = 'SALE'), 0)::bigint AS "cash_sales_paise",
  COALESCE(-SUM(cm."amount_paise") FILTER (WHERE cm."kind" = 'REFUND'), 0)::bigint AS "cash_refunds_paise",
  COALESCE(-SUM(cm."amount_paise") FILTER (WHERE cm."kind" = 'PAID_OUT'), 0)::bigint AS "paid_outs_paise",
  COALESCE(SUM(cm."amount_paise"), 0)::bigint AS "expected_closing_paise",
  cs."counted_closing_paise",
  cs."variance_paise"
FROM "public"."cash_sessions" cs
LEFT JOIN "public"."cash_movements" cm ON cm."cash_session_id" = cs."id"
GROUP BY
  cs."id",
  cs."business_id",
  cs."till_name",
  cs."opening_cash_paise",
  cs."counted_closing_paise",
  cs."variance_paise";
