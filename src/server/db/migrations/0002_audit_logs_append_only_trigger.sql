-- Reusable append-only ledger guard (04-data-model.md section 13 #1).
-- Applied to audit_logs in WP-01; later packages attach it to stock_movements,
-- payments, refunds, cash_movements, order_status_events, and goods_receipt_items.
CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only and cannot be %d', TG_TABLE_NAME, lower(TG_OP)
    USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
