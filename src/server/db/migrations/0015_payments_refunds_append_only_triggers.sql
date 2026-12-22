-- Append-only ledger guards on `payments` and `refunds` (04-data-model.md section 13 #1).
CREATE TRIGGER payments_append_only
BEFORE UPDATE OR DELETE ON "payments"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint
CREATE TRIGGER refunds_append_only
BEFORE UPDATE OR DELETE ON "refunds"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
